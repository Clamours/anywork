// @effect-diagnostics-next-line nodeBuiltinImport:off -- Hardlink with copy fallback for workspace input staging.
import * as NodeFSP from "node:fs/promises";
import type { ChatAttachment } from "@t3tools/contracts";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { resolveAttachmentPath } from "../attachmentStore.ts";
import { isInsideDirectory } from "../plugins/SkillDirectoryAssets.ts";

export const ANYWORK_WORKSPACE_INPUTS_RELATIVE_PATH = ".anywork/inputs";

const STAGED_MANIFEST_FILENAME = ".manifest.json";

const StagedAttachmentsManifest = Schema.Record(Schema.String, Schema.String);
const decodeManifest = Schema.decodeUnknownOption(fromJsonStringPretty(StagedAttachmentsManifest));
const encodeManifest = Schema.encodeEffect(fromJsonStringPretty(StagedAttachmentsManifest));

/**
 * Sanitizes a user attachment display name into a safe single-segment filename
 * while preserving Unicode/CJK names and extension.
 */
export function sanitizeWorkspaceAttachmentFilename(
  rawName: string,
  fallbackExtension?: string,
): string {
  const normalized = rawName.replace(/\\/g, "/");
  const baseSegment = normalized.split("/").filter(Boolean).at(-1) ?? "";
  // Strip control characters and Windows-forbidden path characters while preserving CJK/Unicode.
  const cleaned = baseSegment
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, "_")
    .replace(/^[.\s]+|[.\s]+$/g, "");

  let candidate = cleaned || "attachment";
  const ext = fallbackExtension?.trim().toLowerCase();
  if (ext && ext.startsWith(".") && !candidate.toLowerCase().endsWith(ext)) {
    candidate = `${candidate}${ext}`;
  }
  return candidate.slice(0, 180);
}

function splitStemAndExt(filename: string): { readonly stem: string; readonly ext: string } {
  const lastDot = filename.lastIndexOf(".");
  if (lastDot <= 0 || lastDot === filename.length - 1) {
    return { stem: filename, ext: "" };
  }
  return {
    stem: filename.slice(0, lastDot),
    ext: filename.slice(lastDot),
  };
}

function shortAttachmentTag(attachmentId: string): string {
  const compact = attachmentId.replace(/[^a-zA-Z0-9]/g, "");
  return compact.slice(-8) || "copy";
}

const linkOrCopyFile = Effect.fn("OrchestrationV2.stageWorkspaceAttachments.linkOrCopyFile")(
  function* (sourcePath: string, destinationPath: string) {
    const fileSystem = yield* FileSystem.FileSystem;
    const linked = yield* Effect.tryPromise({
      try: () => NodeFSP.link(sourcePath, destinationPath),
      catch: () => "link_failed" as const,
    }).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (!linked) {
      yield* fileSystem.copyFile(sourcePath, destinationPath);
    }
  },
);

/**
 * Stages thread attachments into `<workspace>/.anywork/inputs/<original-name>` for
 * non-Git document workspaces so MCP tools, scripts, and OS sandboxes share one
 * workspace-contained view of uploaded inputs without weakening path boundaries.
 */
export const stageWorkspaceInputAttachments = Effect.fn(
  "OrchestrationV2.stageWorkspaceInputAttachments",
)(function* (input: {
  readonly workspaceRoot: string | null;
  readonly isGitRepository: boolean | undefined;
  readonly attachmentsDir: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
}): Effect.fn.Return<Record<string, string>, never, FileSystem.FileSystem | Path.Path> {
  if (
    input.isGitRepository !== false ||
    input.workspaceRoot === null ||
    input.workspaceRoot.trim().length === 0 ||
    input.attachments.length === 0
  ) {
    return {};
  }

  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const realRoot = yield* fileSystem
    .realPath(path.resolve(input.workspaceRoot))
    .pipe(Effect.orElseSucceed(() => null));
  if (realRoot === null) {
    return {};
  }

  const inputsDir = path.join(realRoot, ".anywork", "inputs");
  const created = yield* fileSystem.makeDirectory(inputsDir, { recursive: true }).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
  if (!created) {
    return {};
  }

  const manifestPath = path.join(inputsDir, STAGED_MANIFEST_FILENAME);
  const existingManifestRaw = yield* fileSystem
    .readFileString(manifestPath)
    .pipe(Effect.orElseSucceed(() => undefined));
  const manifest: Record<string, string> =
    existingManifestRaw !== undefined
      ? { ...Option.getOrUndefined(decodeManifest(existingManifestRaw)) }
      : {};
  let manifestDirty = false;
  const claimedFilenames = new Set(Object.values(manifest));
  const stagedById: Record<string, string> = {};

  for (const attachment of input.attachments) {
    const storedPath = resolveAttachmentPath({
      attachmentsDir: input.attachmentsDir,
      attachment,
    });
    if (storedPath === null) continue;
    const storedStat = yield* fileSystem
      .stat(storedPath)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (storedStat?.type !== "File") continue;

    // Idempotently reuse previously staged file for this exact attachment id.
    const previouslyStagedName = manifest[attachment.id];
    if (previouslyStagedName && previouslyStagedName !== STAGED_MANIFEST_FILENAME) {
      const existingPath = path.join(inputsDir, previouslyStagedName);
      if (
        isInsideDirectory(path, inputsDir, existingPath) &&
        (yield* fileSystem.exists(existingPath).pipe(Effect.orElseSucceed(() => false)))
      ) {
        stagedById[attachment.id] = existingPath;
        continue;
      }
    }

    const baseName = sanitizeWorkspaceAttachmentFilename(attachment.name, path.extname(storedPath));
    const { stem, ext } = splitStemAndExt(baseName);
    const tag = shortAttachmentTag(attachment.id);
    let chosenName = baseName;
    for (let attempt = 0; attempt < 16; attempt++) {
      const candidate =
        attempt === 0
          ? baseName
          : attempt === 1
            ? `${stem}-${tag}${ext}`
            : `${stem}-${tag}-${attempt}${ext}`;
      const taken =
        candidate === STAGED_MANIFEST_FILENAME ||
        claimedFilenames.has(candidate) ||
        (yield* fileSystem
          .exists(path.join(inputsDir, candidate))
          .pipe(Effect.orElseSucceed(() => false)));
      if (!taken) {
        chosenName = candidate;
        break;
      }
    }

    const destinationPath = path.join(inputsDir, chosenName);
    if (!isInsideDirectory(path, inputsDir, destinationPath)) continue;

    const ok = yield* linkOrCopyFile(storedPath, destinationPath).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (!ok) continue;

    manifest[attachment.id] = chosenName;
    claimedFilenames.add(chosenName);
    manifestDirty = true;
    stagedById[attachment.id] = destinationPath;
  }

  if (manifestDirty) {
    yield* encodeManifest(manifest).pipe(
      Effect.flatMap((json) => fileSystem.writeFileString(manifestPath, json)),
      Effect.ignore,
    );
  }

  return stagedById;
});
