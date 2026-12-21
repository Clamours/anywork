import {
  CommandId,
  type GitManagerServiceError,
  ProjectId,
  type ThreadId,
  VcsProcessSpawnError,
} from "@t3tools/contracts";
import { foldLatinDiacritics, newProjectFolderName } from "@t3tools/shared/path";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";
import * as ProjectService from "./ProjectService.ts";

export class ScratchUnavailableError extends Schema.TaggedError<ScratchUnavailableError>()(
  "ScratchUnavailableError",
  {
    baseDir: Schema.String,
    repositoryRoot: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    if (this.repositoryRoot === undefined) {
      return "Threads without a project are not available on this environment.";
    }
    return `Threads without a project are off because the AnyWork home ${this.baseDir} is inside the Git repository ${this.repositoryRoot}. If that repository was created by mistake, move ${this.repositoryRoot}/.git out of the way; otherwise point ANYWORK_HOME (or --base-dir) at a folder outside it. Then restart AnyWork.`;
  }
}

export class ScratchFolderError extends Schema.TaggedError<ScratchFolderError>()(
  "ScratchFolderError",
  {
    folder: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to create the folder for threads without a project.";
  }
}

export class ScratchProjectError extends Schema.TaggedError<ScratchProjectError>()(
  "ScratchProjectError",
  {
    workspaceRoot: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to create the project for threads without a project.";
  }
}

/** Where No project threads keep their folders, whether or not this T3 home allows them. */
export const scratchFolderRoot = (baseDir: string, path: Path.Path) =>
  path.resolve(baseDir, "scratch");

export type ScratchError = ScratchUnavailableError | ScratchFolderError | ScratchProjectError;

export class NamedProjectFolderError extends Schema.TaggedError<NamedProjectFolderError>()(
  "NamedProjectFolderError",
  {
    folder: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to create the project folder.";
  }
}

export class NamedProjectCreateError extends Schema.TaggedError<NamedProjectCreateError>()(
  "NamedProjectCreateError",
  {
    workspaceRoot: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to create the project.";
  }
}

export type NamedProjectError = NamedProjectFolderError | NamedProjectCreateError;

export class ManagedProjectFolders extends Context.Service<
  ManagedProjectFolders,
  {
    readonly scratchRoot: Effect.Effect<Option.Option<string>>;
    readonly ensureScratchProject: Effect.Effect<{ readonly projectId: ProjectId }, ScratchError>;
    readonly isScratchProject: (projectId: ProjectId) => Effect.Effect<boolean>;
    readonly folderForThread: (input: {
      readonly projectId: ProjectId;
      readonly threadId: ThreadId;
      readonly text: string;
    }) => Effect.Effect<Option.Option<string>, ScratchFolderError>;
    readonly forkFolderForThread: (input: {
      readonly projectId: ProjectId;
      readonly threadId: ThreadId;
      readonly text: string;
      readonly sourceWorktreePath: string | null;
    }) => Effect.Effect<
      Option.Option<{
        readonly folder: string;
        readonly remove: Effect.Effect<void>;
      }>,
      ScratchFolderError
    >;
    readonly namedProjectsRoot: string;
    readonly botWorkspacesRoot?: string;
    /** Removes failed/cancelled creations' folders only while no project owns them. */
    readonly createNamedProject: (input: { readonly name: string }) => Effect.Effect<
      {
        readonly projectId: ProjectId;
        readonly workspaceRoot: string;
        readonly commitError?: string;
      },
      NamedProjectError
    >;
    /** Creates a private Bot-owned workspace under `botWorkspacesRoot`, isolated from user projects. */
    readonly createBotWorkspace: (input: { readonly name: string }) => Effect.Effect<
      {
        readonly projectId: ProjectId;
        readonly workspaceRoot: string;
        readonly commitError?: string;
      },
      NamedProjectError
    >;
  }
>()("t3/project/ManagedProjectFolders") {}

const folderWords = (text: string) =>
  foldLatinDiacritics(text)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .slice(0, 5)
    .join("-")
    .slice(0, 48)
    .replace(/-+$/, "");

const MAX_NAMED_FOLDER_ATTEMPTS = 100;

const FORK_COPY_IGNORED_NAMES = new Set([
  ".git",
  ".anywork",
  ".anywork",
  ".work-tmp",
  ".DS_Store",
  "Thumbs.db",
]);

function namedProjectReadme(name: string): string {
  return [`# ${name}`, "", "Created in AnyWork.", ""].join("\n");
}

const isVcsProcessSpawnError = Schema.is(VcsProcessSpawnError);

const isGitMissing = (error: GitManagerServiceError) =>
  error._tag === "GitManagerError" &&
  isVcsProcessSpawnError(error.cause) &&
  PlatformError.isPlatformError(error.cause.cause) &&
  error.cause.cause.reason._tag === "NotFound";

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const gitWorkflow = yield* GitWorkflow.GitWorkflowService;
  const projects = yield* ProjectService.ProjectService;
  const random = yield* SecureRandom.SecureRandom;

  // Non-recursive mkdir atomically claims a name; racers move on after AlreadyExists.
  const claimFreeFolder = Effect.fnUntraced(function* <E>(
    folderFor: (attempt: number) => Effect.Effect<Option.Option<string>, E>,
    onError: (folder: string, cause: PlatformError.PlatformError) => E,
  ) {
    for (let attempt = 1; ; attempt++) {
      const folder = yield* folderFor(attempt);
      if (Option.isNone(folder)) return folder;
      const claimed = yield* fileSystem.makeDirectory(folder.value).pipe(
        Effect.as(true),
        Effect.catchIf(
          (error) => error.reason._tag === "AlreadyExists",
          () => Effect.succeed(false),
        ),
        Effect.mapError((cause) => onError(folder.value, cause)),
      );
      if (claimed) return folder;
    }
  });

  // Scratch inside a checkout would inherit its git status and checkpoints; require a data dir outside work trees.
  const [probe, invalidate] = yield* Effect.cachedInvalidateWithTTL(
    gitWorkflow.repositoryRoot(config.baseDir).pipe(
      Effect.catchIf(isGitMissing, () => Effect.succeed(null)),
      Effect.flatMap(
        (repositoryRoot): Effect.Effect<Result.Result<string, ScratchUnavailableError>> => {
          if (repositoryRoot === null) {
            return Effect.succeed(Result.succeed(scratchFolderRoot(config.baseDir, path)));
          }
          const unavailable = new ScratchUnavailableError({
            baseDir: config.baseDir,
            repositoryRoot,
          });
          return Effect.logWarning(unavailable.message).pipe(Effect.as(Result.fail(unavailable)));
        },
      ),
    ),
    // A failed git check (say, a timeout on a busy machine) is not an answer; ask again next time.
    Exit.match({ onSuccess: () => Duration.infinity, onFailure: () => Duration.zero }),
  );
  const scratchProbe = probe.pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterrupts(cause)
        ? Effect.interrupt
        : Effect.succeed(Result.fail(new ScratchUnavailableError({ baseDir: config.baseDir }))),
    ),
    Effect.onInterrupt(() => invalidate),
  );
  // A symlinked scratch folder lets the No project live at either the link or its target.
  const scratchProjectRoot = (root: string) =>
    fileSystem.realPath(root).pipe(
      Effect.flatMap((target) =>
        target === root
          ? Effect.succeed(root)
          : projects
              .getByWorkspaceRoot(target)
              .pipe(Effect.map((project) => (Option.isSome(project) ? target : root))),
      ),
      Effect.orElseSucceed(() => root),
    );
  const scratchRoot = scratchProbe.pipe(
    Effect.flatMap((probed) =>
      Result.isSuccess(probed)
        ? scratchProjectRoot(probed.success).pipe(Effect.asSome)
        : Effect.succeedNone,
    ),
  );

  const makeScratchFolder = (folder: string) =>
    fileSystem
      .makeDirectory(folder, { recursive: true })
      .pipe(Effect.mapError((cause) => new ScratchFolderError({ folder, cause })));

  const ensureScratchProject: ManagedProjectFolders["Service"]["ensureScratchProject"] = Effect.gen(
    function* () {
      const probedRoot = yield* scratchProbe.pipe(Effect.flatMap(Effect.fromResult));
      yield* makeScratchFolder(probedRoot);
      const workspaceRoot = yield* scratchProjectRoot(probedRoot);
      const id = yield* random
        .uuidV4()
        .pipe(Effect.mapError((cause) => new ScratchProjectError({ workspaceRoot, cause })));
      const bootstrapped = yield* projects
        .bootstrap({
          commandId: CommandId.make(`scratch-project:${id}`),
          projectId: ProjectId.make(id),
          title: "No project",
          workspaceRoot,
        })
        .pipe(
          // bootstrap reads before locking; racing creates return the winner in a conflict.
          Effect.catchTags({
            ProjectConflictError: (conflict) =>
              Effect.succeed({
                project: { id: conflict.conflictingProjectId },
                created: false,
              }),
          }),
          Effect.mapError((cause) => new ScratchProjectError({ workspaceRoot, cause })),
        );
      if (bootstrapped.created) {
        // Set once at create, so a user's own icon choice is never overwritten.
        yield* projects
          .update({
            commandId: CommandId.make(`scratch-project-icon:${id}`),
            projectId: bootstrapped.project.id,
            projectIcon: { kind: "lucide", name: "message-square-dashed", color: "gray" },
          })
          .pipe(Effect.mapError((cause) => new ScratchProjectError({ workspaceRoot, cause })));
      }
      return { projectId: bootstrapped.project.id };
    },
  );

  const samePath = (left: string, right: string) =>
    path.resolve(left) === path.resolve(right)
      ? Effect.succeed(true)
      : Effect.all([
          fileSystem.realPath(left).pipe(Effect.orElseSucceed(() => path.resolve(left))),
          fileSystem.realPath(right).pipe(Effect.orElseSucceed(() => path.resolve(right))),
        ]).pipe(Effect.map(([realLeft, realRight]) => realLeft === realRight));

  const isScratchRoot = (projectId: ProjectId, root: string) =>
    projects.getById(projectId).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeed(false),
          onSome: (project) => samePath(project.workspaceRoot, root),
        }),
      ),
      Effect.orElseSucceed(() => false),
    );

  const isScratchProject: ManagedProjectFolders["Service"]["isScratchProject"] = (projectId) =>
    scratchRoot.pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeed(false),
          onSome: (root) => isScratchRoot(projectId, root),
        }),
      ),
    );

  const folderForThread: ManagedProjectFolders["Service"]["folderForThread"] = Effect.fn(
    "ManagedProjectFolders.folderForThread",
  )(function* (input) {
    const root = yield* scratchRoot;
    if (Option.isNone(root)) return Option.none();
    if (!(yield* isScratchRoot(input.projectId, root.value))) return Option.none();
    const date = DateTime.formatIso(yield* DateTime.now).slice(0, 10);
    const words = folderWords(input.text);
    const id = input.threadId.toLowerCase().replace(/[^a-z0-9]/g, "");
    const folderFor = (idPart: string) =>
      path.join(root.value, [date, words, idPart].filter(Boolean).join("-"));
    yield* makeScratchFolder(root.value);
    const fullFolder = folderFor(id);
    return yield* claimFreeFolder(
      (attempt) =>
        attempt === 1
          ? Effect.succeedSome(folderFor(id.slice(-8)))
          : attempt === 2
            ? Effect.succeedSome(fullFolder)
            : random.uuidV4().pipe(
                Effect.map((uuid) => Option.some(`${fullFolder}-${uuid.slice(0, 8)}`)),
                Effect.mapError((cause) => new ScratchFolderError({ folder: fullFolder, cause })),
              ),
      (folder, cause) => new ScratchFolderError({ folder, cause }),
    );
  });

  // Runs inside forkFolderForThread's span; per-entry recursion stays untraced to avoid noisy spans.
  const copyScratchTree = Effect.fnUntraced(function* (input: {
    readonly realSourceRoot: string;
    readonly realTargetRoot: string;
    readonly sourceDir: string;
    readonly targetDir: string;
  }): Effect.fn.Return<void, PlatformError.PlatformError> {
    const entries = yield* fileSystem.readDirectory(input.sourceDir).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed([] as ReadonlyArray<string>),
      ),
    );
    for (const entryName of entries) {
      if (FORK_COPY_IGNORED_NAMES.has(entryName)) continue;
      const sourceEntry = path.join(input.sourceDir, entryName);
      const targetEntry = path.join(input.targetDir, entryName);
      // Never follow symlinks when duplicating a scratch folder.
      const isSymlink = yield* fileSystem.readLink(sourceEntry).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (isSymlink) continue;

      const info = yield* fileSystem.stat(sourceEntry).pipe(
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.succeed(null),
        ),
      );
      if (info === null) continue;

      const realEntry = yield* fileSystem
        .realPath(sourceEntry)
        .pipe(Effect.orElseSucceed(() => null));
      if (realEntry === null || !isWithinRoot(path, realEntry, input.realSourceRoot)) continue;
      const resolvedTarget = path.resolve(targetEntry);
      if (!isWithinRoot(path, resolvedTarget, input.realTargetRoot)) continue;

      if (info.type === "Directory") {
        yield* fileSystem.makeDirectory(resolvedTarget, { recursive: true });
        yield* copyScratchTree({
          realSourceRoot: input.realSourceRoot,
          realTargetRoot: input.realTargetRoot,
          sourceDir: sourceEntry,
          targetDir: resolvedTarget,
        });
      } else if (info.type === "File") {
        yield* fileSystem.copyFile(sourceEntry, resolvedTarget).pipe(
          Effect.catchIf(
            (error) => error.reason._tag === "NotFound",
            () => Effect.void,
          ),
        );
        if (info.mode > 0) {
          yield* fileSystem.chmod(resolvedTarget, info.mode & 0o777).pipe(Effect.ignore);
        }
      }
    }
  });

  const forkFolderForThread: ManagedProjectFolders["Service"]["forkFolderForThread"] = Effect.fn(
    "ManagedProjectFolders.forkFolderForThread",
  )(function* (input) {
    const root = yield* scratchRoot;
    if (Option.isNone(root)) return Option.none();
    const allocated = yield* folderForThread({
      projectId: input.projectId,
      threadId: input.threadId,
      text: input.text,
    });
    if (Option.isNone(allocated)) return Option.none();

    const targetFolder = allocated.value;
    const realRoot = yield* fileSystem
      .realPath(root.value)
      .pipe(Effect.orElseSucceed(() => path.resolve(root.value)));
    const realTarget = yield* fileSystem
      .realPath(targetFolder)
      .pipe(Effect.orElseSucceed(() => path.resolve(targetFolder)));

    const removeFolder = Effect.gen(function* () {
      const currentReal = yield* fileSystem
        .realPath(targetFolder)
        .pipe(Effect.orElseSucceed(() => path.resolve(targetFolder)));
      if (path.dirname(currentReal) !== realRoot) return;
      yield* fileSystem.remove(targetFolder, { recursive: true });
    }).pipe(Effect.ignore);

    const populate = Effect.gen(function* () {
      if (input.sourceWorktreePath === null) return;
      const sourceInfo = yield* fileSystem
        .stat(input.sourceWorktreePath)
        .pipe(Effect.orElseSucceed(() => null));
      if (sourceInfo === null || sourceInfo.type !== "Directory") return;

      const realSource = yield* fileSystem
        .realPath(input.sourceWorktreePath)
        .pipe(Effect.orElseSucceed(() => null));
      // Only copy from a direct per-thread scratch folder, never scratchRoot itself or outside it.
      if (
        realSource === null ||
        path.dirname(realSource) !== realRoot ||
        realSource === realTarget
      ) {
        return;
      }

      yield* copyScratchTree({
        realSourceRoot: realSource,
        realTargetRoot: realTarget,
        sourceDir: realSource,
        targetDir: realTarget,
      }).pipe(Effect.mapError((cause) => new ScratchFolderError({ folder: targetFolder, cause })));
    });

    yield* populate.pipe(
      Effect.onExit((exit) => (Exit.isSuccess(exit) ? Effect.void : removeFolder)),
    );

    return Option.some({
      folder: targetFolder,
      remove: removeFolder,
    });
  });

  const namedProjectsRoot = path.resolve(config.baseDir, "projects");
  const botWorkspacesRoot = path.resolve(config.stateDir, "bots", "workspaces");

  const claimFolderUnder = Effect.fn("ManagedProjectFolders.claimFolderUnder")(function* (
    rootDir: string,
    name: string,
  ) {
    yield* fileSystem
      .makeDirectory(rootDir, { recursive: true })
      .pipe(Effect.mapError((cause) => new NamedProjectFolderError({ folder: rootDir, cause })));
    const folderName = newProjectFolderName(name);
    const claimed = yield* claimFreeFolder(
      (attempt) =>
        Effect.succeed(
          attempt > MAX_NAMED_FOLDER_ATTEMPTS
            ? Option.none()
            : Option.some(
                path.join(rootDir, attempt === 1 ? folderName : `${folderName}-${attempt}`),
              ),
        ),
      (folder, cause) => new NamedProjectFolderError({ folder, cause }),
    );
    if (Option.isSome(claimed)) return claimed.value;
    return yield* new NamedProjectFolderError({
      folder: path.join(rootDir, folderName),
      cause: `Every folder name for "${folderName}" is taken.`,
    });
  });

  // Create a plain local workspace folder without requiring Git.
  const scaffoldWorkspaceFolder = Effect.fn("ManagedProjectFolders.scaffoldWorkspaceFolder")(
    function* (cwd: string, name: string) {
      yield* fileSystem.writeFileString(path.join(cwd, "README.md"), namedProjectReadme(name));
      return undefined as string | undefined;
    },
  );

  const createWorkspaceUnder = Effect.fn("ManagedProjectFolders.createWorkspaceUnder")(function* (
    rootDir: string,
    commandPrefix: string,
    input: { readonly name: string },
  ) {
    const workspaceRoot = yield* claimFolderUnder(rootDir, input.name);
    const removeFolder = fileSystem.remove(workspaceRoot, { recursive: true }).pipe(Effect.ignore);
    const prepared = yield* Effect.all([
      scaffoldWorkspaceFolder(workspaceRoot, input.name).pipe(
        Effect.mapError((cause) => new NamedProjectFolderError({ folder: workspaceRoot, cause })),
      ),
      random
        .uuidV4()
        .pipe(Effect.mapError((cause) => new NamedProjectCreateError({ workspaceRoot, cause }))),
    ]).pipe(Effect.onExit((exit) => (Exit.isSuccess(exit) ? Effect.void : removeFolder)));
    const [commitError, id] = prepared;
    const project = yield* projects
      .create({
        commandId: CommandId.make(`${commandPrefix}:${id}`),
        projectId: ProjectId.make(id),
        title: input.name,
        workspaceRoot,
      })
      .pipe(
        // Re-check ownership before deleting rejected creations; interruption after commit or conflicts can leave an owner.
        Effect.tapError((error) =>
          error._tag === "ProjectConflictError"
            ? Effect.void
            : projects.getByWorkspaceRoot(workspaceRoot).pipe(
                Effect.flatMap((owner) => (Option.isNone(owner) ? removeFolder : Effect.void)),
                Effect.ignore,
              ),
        ),
        Effect.mapError((cause) => new NamedProjectCreateError({ workspaceRoot, cause })),
      );
    return {
      projectId: project.id,
      workspaceRoot,
      ...(commitError === undefined ? {} : { commitError }),
    };
  });

  const createNamedProject: ManagedProjectFolders["Service"]["createNamedProject"] = (input) =>
    createWorkspaceUnder(namedProjectsRoot, "named-project", input);

  const createBotWorkspace: ManagedProjectFolders["Service"]["createBotWorkspace"] = (input) =>
    createWorkspaceUnder(botWorkspacesRoot, "bot-workspace", input);

  return ManagedProjectFolders.of({
    scratchRoot,
    ensureScratchProject,
    isScratchProject,
    folderForThread,
    forkFolderForThread,
    namedProjectsRoot,
    botWorkspacesRoot,
    createNamedProject,
    createBotWorkspace,
  });
});

export const layer = Layer.effect(ManagedProjectFolders, make);
