import {
  DATA_MIGRATION_FILE_EXTENSION,
  DEFAULT_MIGRATION_MERGE_CATEGORIES,
  MigrationConflictStrategy,
  type MigrationMergeCategories,
  type MigrationPathMapping,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import { Argument, Command, Flag, GlobalFlag, Prompt } from "effect/cli";
import * as CliError from "effect/cli/CliError";

import * as BotMemoryService from "../bots/BotMemoryService.ts";
import * as BotStore from "../bots/BotStore.ts";
import * as ServerConfig from "../config.ts";
import * as DataMigrationService from "../migration/DataMigrationService.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import { authLocationFlags, resolveCliAuthConfig } from "./config.ts";

const formatBytes = (bytes: number): string =>
  bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(2)} GiB`
    : bytes >= 1024 ** 2
      ? `${(bytes / 1024 ** 2).toFixed(1)} MiB`
      : bytes >= 1024
        ? `${Math.ceil(bytes / 1024)} KiB`
        : `${bytes} B`;

function parsePathMappings(
  rawMappings: ReadonlyArray<string>,
): Effect.Effect<ReadonlyArray<MigrationPathMapping>, CliError.UserError> {
  const parsed: MigrationPathMapping[] = [];
  for (const item of rawMappings) {
    const eqIndex = item.indexOf("=");
    if (eqIndex <= 0 || eqIndex === item.length - 1) {
      return Effect.fail(
        new CliError.UserError({
          cause: item,
          userMessage: `Invalid --map-path value '${item}'. Expected format: old-path=new-path`,
        }),
      );
    }
    const from = item.slice(0, eqIndex).trim();
    const to = item.slice(eqIndex + 1).trim();
    if (!from || !to) {
      return Effect.fail(
        new CliError.UserError({
          cause: item,
          userMessage: `Invalid --map-path value '${item}'. Both source and target paths must be non-empty.`,
        }),
      );
    }
    parsed.push({ from, to });
  }
  return Effect.succeed(parsed);
}

function parseMergeCategories(
  raw: Option.Option<string>,
): Effect.Effect<MigrationMergeCategories, CliError.UserError> {
  if (Option.isNone(raw)) {
    return Effect.succeed(DEFAULT_MIGRATION_MERGE_CATEGORIES);
  }
  const tokens = raw.value
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.length === 0) {
    return Effect.fail(
      new CliError.UserError({
        cause: raw.value,
        userMessage:
          "Invalid --categories list. Allowed values: projects, threads, workspaces, tasks, settings, keybindings, themes, skills, plugins, mcp, bots.",
      }),
    );
  }
  const selected: {
    projectsAndThreads: boolean;
    scheduledTasks: boolean;
    settings: boolean;
    keybindings: boolean;
    themes: boolean;
    skillsAndPlugins: boolean;
    mcpConnectors: boolean;
    bots: boolean;
  } = {
    projectsAndThreads: false,
    scheduledTasks: false,
    settings: false,
    keybindings: false,
    themes: false,
    skillsAndPlugins: false,
    mcpConnectors: false,
    bots: false,
  };
  for (const token of tokens) {
    switch (token) {
      case "projects":
      case "threads":
      case "projectsandthreads":
      case "workspaces":
        selected.projectsAndThreads = true;
        break;
      case "tasks":
      case "scheduledtasks":
        selected.scheduledTasks = true;
        break;
      case "settings":
        selected.settings = true;
        break;
      case "keybindings":
        selected.keybindings = true;
        break;
      case "themes":
        selected.themes = true;
        break;
      case "skills":
      case "plugins":
      case "skillsandplugins":
        selected.skillsAndPlugins = true;
        break;
      case "mcp":
      case "mcpconnectors":
      case "connectors":
        selected.mcpConnectors = true;
        break;
      case "bots":
        selected.bots = true;
        break;
      default:
        return Effect.fail(
          new CliError.UserError({
            cause: token,
            userMessage: `Unknown category '${token}'. Allowed: projects, threads, workspaces, tasks, settings, keybindings, themes, skills, plugins, mcp, bots.`,
          }),
        );
    }
  }
  return Effect.succeed(selected);
}

const resolvePassphrase = Effect.fn("cli.migration.resolvePassphrase")(function* (input: {
  readonly flag: Option.Option<string>;
  readonly promptMessage: string;
  readonly confirm?: boolean;
}) {
  if (Option.isSome(input.flag) && input.flag.value.length > 0) {
    return input.flag.value;
  }
  const envPassphrase = (yield* HostProcess.Environment).ANYWORK_MIGRATION_PASSPHRASE;
  if (envPassphrase && envPassphrase.length > 0) {
    return envPassphrase;
  }
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  if (!interactive) {
    return yield* new CliError.UserError({
      cause: "passphrase-missing",
      userMessage:
        "Passphrase is required in non-interactive mode. Provide --passphrase or set ANYWORK_MIGRATION_PASSPHRASE.",
    });
  }
  const first = Redacted.value(
    yield* Prompt.run(Prompt.Password({ message: input.promptMessage })),
  );
  if (!first) {
    return yield* new CliError.UserError({
      cause: "passphrase-empty",
      userMessage: "Passphrase cannot be empty.",
    });
  }
  if (input.confirm) {
    const second = Redacted.value(
      yield* Prompt.run(Prompt.Password({ message: "Confirm backup passphrase:" })),
    );
    if (first !== second) {
      return yield* new CliError.UserError({
        cause: "passphrase-mismatch",
        userMessage: "Passphrases did not match.",
      });
    }
  }
  return first;
});

const makeExportLayer = (config: ServerConfig.ServerConfig["Service"]) =>
  DataMigrationService.layer.pipe(
    Layer.provide(ManagedPolicy.layer),
    Layer.provide(RepositoryIdentityResolver.layer),
    Layer.provide(ServerConfig.layer(config)),
  );

const makeImportLayer = (config: ServerConfig.ServerConfig["Service"]) => {
  const configLayer = ServerConfig.layer(config);
  const baseLayer = Layer.mergeAll(
    configLayer,
    ManagedPolicy.layer,
    RepositoryIdentityResolver.layer,
  );
  const dbLayer = SqlitePersistence.layerConfig.pipe(Layer.provide(configLayer));
  const dataLayers = Layer.mergeAll(
    ProjectStore.layer,
    OrchestrationEventStore.layer,
    BotMemoryService.layer.pipe(Layer.provideMerge(BotStore.layer)),
  ).pipe(Layer.provideMerge(dbLayer), Layer.provide(configLayer));
  return DataMigrationService.layer.pipe(Layer.provide(dataLayers), Layer.provide(baseLayer));
};

export const exportCommand = Command.make("export", {
  ...authLocationFlags,
  output: Flag.String("output").pipe(
    Flag.withAlias("o"),
    Flag.withDescription(
      "Destination archive path (default: ./anywork-backup-<timestamp>.anywork-backup).",
    ),
    Flag.optional,
  ),
  withCredentials: Flag.Boolean("with-credentials").pipe(
    Flag.withDescription(
      "Encrypt and include portable provider, MCP, and bot credentials (requires a passphrase).",
    ),
    Flag.withDefault(false),
  ),
  passphrase: Flag.String("passphrase").pipe(
    Flag.withDescription(
      "Passphrase used to encrypt secrets.enc (or set ANYWORK_MIGRATION_PASSPHRASE).",
    ),
    Flag.optional,
  ),
  noAttachments: Flag.Boolean("no-attachments").pipe(
    Flag.withDescription("Exclude chat attachments and MCP app snapshots."),
    Flag.withDefault(false),
  ),
  noWorkspaces: Flag.Boolean("no-workspaces").pipe(
    Flag.withDescription("Exclude managed projects/, scratch/, and bot workspaces."),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withShortDescription("Pack AnyWork user data into a portable .anywork-backup archive."),
  Command.withDescription(
    "Export database, settings, keybindings, themes, skills, plugins, MCP connectors, bots, and optionally attachments, managed workspaces, and encrypted credentials into a portable .anywork-backup archive.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const logLevel = yield* GlobalFlag.LogLevel;
      const config = yield* resolveCliAuthConfig(flags, logLevel);
      const path = yield* Path.Path;
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const defaultName = `anywork-backup-${nowIso.slice(0, 19).replace(/[:T]/g, "-")}${DATA_MIGRATION_FILE_EXTENSION}`;
      const outputPath = path.resolve(Option.getOrElse(flags.output, () => defaultName));

      const passphrase = flags.withCredentials
        ? yield* resolvePassphrase({
            flag: flags.passphrase,
            promptMessage: "Enter passphrase to encrypt exported credentials:",
            confirm: true,
          })
        : undefined;

      yield* Console.log(`Exporting AnyWork data from ${config.baseDir}...`);
      const result = yield* Effect.gen(function* () {
        const migration = yield* DataMigrationService.DataMigrationService;
        return yield* migration.exportToFile({
          outputPath,
          includeAttachments: !flags.noAttachments,
          includeManagedWorkspaces: !flags.noWorkspaces,
          includeCredentials: flags.withCredentials,
          ...(passphrase !== undefined ? { passphrase } : {}),
        });
      }).pipe(Effect.provide(makeExportLayer(config)));

      yield* Console.log(`\nExport complete:`);
      yield* Console.log(`  File:    ${result.hostPath ?? outputPath}`);
      yield* Console.log(`  Size:    ${formatBytes(result.bytes)}`);
      yield* Console.log(`  SHA-256: ${result.sha256}`);
      yield* Console.log(
        `  Items:   ${result.manifest.files.length} files, ${result.manifest.repositories.length} external repos recorded`,
      );
      if (!flags.withCredentials) {
        yield* Console.log(
          `  Note:    Credentials excluded; sensitive slots in settings.json were cleared.`,
        );
      }
      yield* Console.log(`\nTo restore on another machine:\n  ${result.importCommandHint}`);
    }),
  ),
);

export const importCommand = Command.make("import", {
  ...authLocationFlags,
  archive: Argument.String("archive").pipe(
    Argument.withDescription("Path to a .anywork-backup archive file."),
  ),
  conflict: Flag.Literals("conflict", MigrationConflictStrategy.literals).pipe(
    Flag.withDescription(
      "Conflict resolution for matching items: skip (keep local) or overwrite (prefer archive).",
    ),
    Flag.withDefault("skip" as const),
  ),
  dryRun: Flag.Boolean("dry-run").pipe(
    Flag.withDescription(
      "Verify archive integrity and print preflight report without modifying anything.",
    ),
    Flag.withDefault(false),
  ),
  mapPath: Flag.String("map-path").pipe(
    Flag.withDescription(
      "Rewrite external repository paths (repeatable, format: old-path=new-path).",
    ),
    Flag.atLeast(0),
  ),
  keepEnabled: Flag.Boolean("keep-enabled").pipe(
    Flag.withDescription(
      "Keep scheduled tasks and bot IM channels enabled instead of pausing them on import.",
    ),
    Flag.withDefault(false),
  ),
  passphrase: Flag.String("passphrase").pipe(
    Flag.withDescription(
      "Passphrase to decrypt secrets.enc (or set ANYWORK_MIGRATION_PASSPHRASE).",
    ),
    Flag.optional,
  ),
  noCredentials: Flag.Boolean("no-credentials").pipe(
    Flag.withDescription(
      "Skip importing encrypted credentials even if secrets.enc is present in the archive.",
    ),
    Flag.withDefault(false),
  ),
  categories: Flag.String("categories").pipe(
    Flag.withDescription(
      "Comma-separated categories to import (projects,tasks,settings,keybindings,themes,skills,plugins,mcp,bots). Defaults to all.",
    ),
    Flag.optional,
  ),
}).pipe(
  Command.withShortDescription("Import an AnyWork .anywork-backup archive."),
  Command.withDescription(
    "Verify and import projects, threads, workspaces, scheduled tasks, settings, themes, skills, plugins, MCP connectors, and bots from an AnyWork .anywork-backup archive.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const logLevel = yield* GlobalFlag.LogLevel;
      const config = yield* resolveCliAuthConfig(flags, logLevel);
      const pathMappings = yield* parsePathMappings(flags.mapPath);
      const categories = yield* parseMergeCategories(flags.categories);
      const path = yield* Path.Path;
      const archivePath = path.resolve(flags.archive);

      const initialPassphrase =
        Option.getOrUndefined(flags.passphrase) ??
        (yield* HostProcess.Environment).ANYWORK_MIGRATION_PASSPHRASE;

      const report = yield* Effect.gen(function* () {
        const migration = yield* DataMigrationService.DataMigrationService;
        return yield* migration.preflightArchiveFile({
          archivePath,
          ...(!flags.noCredentials && initialPassphrase ? { passphrase: initialPassphrase } : {}),
        });
      }).pipe(Effect.provide(makeImportLayer(config)));

      yield* Console.log(`Preflight report for ${archivePath}:`);
      yield* Console.log(
        `  Source:     ${report.manifest.source.platform}/${report.manifest.source.arch} (AnyWork ${report.manifest.appVersion}, schema v${report.manifest.databaseMigrationHead})`,
      );
      yield* Console.log(
        `  Contents:   ${report.counts.projects} projects, ${report.counts.threads} threads, ${report.counts.bots} bots, ${report.counts.skills} skills, ${report.counts.plugins} plugins, ${report.counts.mcpConnectors} MCP connectors, ${report.counts.scheduledTasks} tasks`,
      );
      yield* Console.log(
        `  Credentials: ${report.requiresPassphrase ? "Encrypted (secrets.enc present)" : "Not included"}`,
      );
      yield* Console.log(
        `  Disk space: needed ~${formatBytes(report.estimatedDiskBytesNeeded)}${
          report.availableDiskBytes !== null
            ? `, available ${formatBytes(report.availableDiskBytes)}`
            : ""
        }`,
      );
      if (report.maxRuntimeModeWarning) {
        yield* Console.log(`  Policy:     ${report.maxRuntimeModeWarning}`);
      }
      if (report.conflicts.length > 0) {
        yield* Console.log(`  Conflicts:  ${report.conflicts.length} item(s)`);
      }
      if (report.missingRepositories.length > 0) {
        yield* Console.log(`  Missing external repos (${report.missingRepositories.length}):`);
        for (const repo of report.missingRepositories) {
          const hint = repo.suggestedLocalPath
            ? ` (suggested: --map-path ${repo.sourceWorkspaceRoot}=${repo.suggestedLocalPath})`
            : "";
          yield* Console.log(`    - ${repo.title}: ${repo.sourceWorkspaceRoot}${hint}`);
        }
      }

      if (!report.compatible) {
        return yield* new CliError.UserError({
          cause: "incompatible-version",
          userMessage: report.incompatibilityReason ?? "Archive version is not compatible.",
        });
      }
      if (!report.hasEnoughDiskSpace) {
        return yield* new CliError.UserError({
          cause: "insufficient-space",
          userMessage: "Not enough free disk space on this machine to complete the import.",
        });
      }

      if (flags.dryRun) {
        yield* Console.log("\nDry run complete: archive verified and nothing was changed.");
        return;
      }

      const includeCredentials = report.requiresPassphrase && !flags.noCredentials;
      const passphrase = includeCredentials
        ? yield* resolvePassphrase({
            flag: flags.passphrase,
            promptMessage: "Enter archive passphrase to decrypt credentials:",
          })
        : undefined;

      const result = yield* Effect.gen(function* () {
        const migration = yield* DataMigrationService.DataMigrationService;
        return yield* migration.executeArchiveImport({
          archivePath,
          conflictStrategy: flags.conflict,
          categories,
          includeCredentials,
          ...(passphrase !== undefined ? { passphrase } : {}),
          pathMappings,
          keepTasksAndChannelsEnabled: flags.keepEnabled,
        });
      }).pipe(Effect.provide(makeImportLayer(config)));

      yield* Console.log("\nImport complete:");
      if (result.backupDir) {
        yield* Console.log(`  Backup: ${result.backupDir}`);
      }
      for (const item of result.mergeSummary) {
        yield* Console.log(
          `  - ${item.category}: +${item.imported} imported, ~${item.overwritten} overwritten, =${item.skipped} skipped${
            item.skippedByPolicy.length > 0
              ? ` (${item.skippedByPolicy.length} locked by policy)`
              : ""
          }`,
        );
      }
      for (const warning of result.warnings) {
        yield* Console.log(`  Warning: ${warning}`);
      }
    }),
  ),
);
