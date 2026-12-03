import {
  BOT_SLUG_PATTERN,
  type BotAvatar,
  BotAvatarShape,
  type BotAvatarTone,
  type BotDeleteInput,
  type BotDetail,
  BotError,
  type BotGetInput,
  BotId,
  type BotListInput,
  type BotListResult,
  type BotMarkReadInput,
  type BotMarkReadResult,
  type BotMemoryDeleteInput,
  type BotMemoryDeleteResult,
  type BotMemoryListInput,
  type BotMemoryListResult,
  type BotMemoryWriteInput,
  type BotMemoryWriteResult,
  type BotOpenPrimaryThreadInput,
  type BotOpenPrimaryThreadResult,
  type BotRecord,
  type BotSetStatusInput,
  BotSlug,
  type BotUpsertInput,
  CommandId,
  DEFAULT_BOT_CONNECTOR_POLICY,
  DEFAULT_BOT_TOOLKIT_POLICY,
  DEFAULT_MODEL,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  IsoDateTime,
  type ModelSelection,
  type ProjectId,
  ProviderInstanceId,
  type ThreadWatchCancelInput,
  type ThreadWatchCancelResult,
  type ThreadWatchListInput,
  type ThreadWatchListResult,
  defaultBotBrowserProfileId,
  isBotBrowserProfileId,
  managedRuntimeModeDenial,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerBrowser from "../preview/ServerBrowser.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BotContextService from "./BotContextService.ts";
import * as BotMemoryService from "./BotMemoryService.ts";
import * as BotNotificationService from "./BotNotificationService.ts";
import * as BotStore from "./BotStore.ts";
import * as ThreadWatchStore from "./ThreadWatchStore.ts";
import { defaultBotSoulTemplate } from "./botMemoryFormat.ts";

function slugifyBotName(name: string, fallbackSuffix: string): BotSlug {
  const ascii = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+$/, "")
    .slice(0, 40);
  const candidate =
    ascii.length > 0 && BOT_SLUG_PATTERN.test(ascii) ? ascii : `bot-${fallbackSuffix}`;
  return BotSlug.make(candidate);
}

const AUTO_BOT_AVATAR_TONES: ReadonlyArray<BotAvatarTone> = [
  "blue",
  "emerald",
  "amber",
  "violet",
  "rose",
  "cyan",
  "orange",
];

function defaultAvatarForSlug(slug: string): BotAvatar {
  let hash = 2166136261;
  for (let index = 0; index < slug.length; index += 1) {
    hash ^= slug.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  const unsigned = hash >>> 0;
  const shapes = BotAvatarShape.literals;
  const shape = shapes[unsigned % shapes.length] ?? "squircle";
  const tone = AUTO_BOT_AVATAR_TONES[(unsigned >>> 4) % AUTO_BOT_AVATAR_TONES.length] ?? "blue";
  return { shape, tone };
}

function sameModelSelection(a: ModelSelection | null, b: ModelSelection | null): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return a.instanceId === b.instanceId && a.model === b.model;
}

export class BotService extends Context.Service<
  BotService,
  {
    readonly list: (input: BotListInput) => Effect.Effect<BotListResult, BotError>;
    readonly subscribeList: (input: BotListInput) => Stream.Stream<BotListResult, BotError>;
    readonly notifyChanged: (botId?: BotId) => Effect.Effect<void>;
    readonly get: (input: BotGetInput) => Effect.Effect<BotDetail, BotError>;
    readonly upsert: (input: BotUpsertInput) => Effect.Effect<BotDetail, BotError>;
    readonly setStatus: (input: BotSetStatusInput) => Effect.Effect<BotRecord, BotError>;
    readonly markRead: (input: BotMarkReadInput) => Effect.Effect<BotMarkReadResult, BotError>;
    readonly delete: (input: BotDeleteInput) => Effect.Effect<void, BotError>;
    readonly openPrimaryThread: (
      input: BotOpenPrimaryThreadInput,
    ) => Effect.Effect<BotOpenPrimaryThreadResult, BotError>;
    readonly listMemory: (
      input: BotMemoryListInput,
    ) => Effect.Effect<BotMemoryListResult, BotError>;
    readonly writeMemory: (
      input: BotMemoryWriteInput,
    ) => Effect.Effect<BotMemoryWriteResult, BotError>;
    readonly deleteMemory: (
      input: BotMemoryDeleteInput,
    ) => Effect.Effect<BotMemoryDeleteResult, BotError>;
    readonly listWatches: (
      input: ThreadWatchListInput,
    ) => Effect.Effect<ThreadWatchListResult, BotError>;
    readonly cancelWatch: (
      input: ThreadWatchCancelInput,
    ) => Effect.Effect<ThreadWatchCancelResult, BotError>;
  }
>()("t3/bots/BotService") {}

export const layer = Layer.effect(
  BotService,
  Effect.gen(function* () {
    const store = yield* BotStore.BotStore;
    const memory = yield* BotMemoryService.BotMemoryService;
    const watches = yield* ThreadWatchStore.ThreadWatchStore;
    const projects = yield* ProjectService.ProjectService;
    const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
    const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    const managedPolicy = yield* ManagedPolicy.ManagedPolicy;
    const providerRegistryOpt = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
    const serverBrowserOpt = yield* Effect.serviceOption(ServerBrowser.ServerBrowser);
    const scheduledTasksOpt = yield* Effect.serviceOption(
      ScheduledTaskService.ScheduledTaskService,
    );
    const botNotificationsOpt = yield* Effect.serviceOption(
      BotNotificationService.BotNotificationService,
    );
    const botContextOpt = yield* Effect.serviceOption(BotContextService.BotContextService);
    const random = yield* SecureRandom.SecureRandom;
    const randomUUID = random.uuidV4();
    const changesPubSub = yield* PubSub.sliding<void>(1);
    const publishChanged = PubSub.publish(changesPubSub, undefined).pipe(Effect.asVoid);

    const notifyChanged: BotService["Service"]["notifyChanged"] = Effect.fn(
      "BotService.notifyChanged",
    )(function* (botId) {
      if (botId !== undefined) {
        yield* store.touch(botId).pipe(Effect.ignore);
      }
      yield* publishChanged;
    });

    const loadDetail = Effect.fn("BotService.loadDetail")(function* (bot: BotRecord) {
      const [soulSnapshot, memoryCounts] = yield* Effect.all([
        memory.readSoul(bot.id),
        memory.getCounts(bot.id),
      ]);
      return {
        bot,
        soul: soulSnapshot.soul,
        soulUpdatedAt: soulSnapshot.updatedAt,
        memoryCounts,
      } satisfies BotDetail;
    });

    const requireBot = Effect.fn("BotService.requireBot")(function* (id: BotId) {
      const botOpt = yield* store.getById(id);
      if (Option.isNone(botOpt)) {
        return yield* new BotError({
          code: "not_found",
          message: `Bot '${id}' was not found.`,
        });
      }
      return botOpt.value;
    });

    const allocateUniqueSlug = Effect.fn("BotService.allocateUniqueSlug")(function* (
      requestedSlug: BotSlug | undefined,
      name: string,
      existingBotId: BotId | undefined,
    ) {
      if (requestedSlug !== undefined) {
        const conflict = yield* store.getBySlug(requestedSlug);
        if (Option.isSome(conflict) && conflict.value.id !== existingBotId) {
          return yield* new BotError({
            code: "conflict",
            message: `Bot slug '${requestedSlug}' is already in use.`,
          });
        }
        return requestedSlug;
      }

      const fallbackSuffix = (yield* randomUUID).replace(/-/g, "").slice(0, 6);
      const base = slugifyBotName(name, fallbackSuffix);
      const firstConflict = yield* store.getBySlug(base);
      if (Option.isNone(firstConflict) || firstConflict.value.id === existingBotId) {
        return base;
      }
      for (let attempt = 2; attempt <= 50; attempt += 1) {
        const candidate = BotSlug.make(`${base.slice(0, 42)}-${attempt}`);
        const conflict = yield* store.getBySlug(candidate);
        if (Option.isNone(conflict) || conflict.value.id === existingBotId) {
          return candidate;
        }
      }
      return BotSlug.make(`bot-${(yield* randomUUID).replace(/-/g, "").slice(0, 8)}`);
    });

    const resolveFallbackModelSelection = Effect.fn("BotService.resolveFallbackModelSelection")(
      function* (projectId: ProjectId): Effect.fn.Return<ModelSelection> {
        const settings = yield* serverSettings.getSettings.pipe(Effect.orDie);
        const projectOpt = yield* projects
          .getById(projectId)
          .pipe(Effect.orElseSucceed(() => Option.none()));
        if (Option.isSome(projectOpt)) {
          const projectDefault = resolveProjectSettings(settings, projectId, projectOpt.value)
            .settings.defaultModelSelection;
          if (projectDefault !== null) return projectDefault;
        }
        if (settings.defaultModelSelection !== null) {
          return settings.defaultModelSelection;
        }
        if (Option.isSome(providerRegistryOpt)) {
          const providers = yield* providerRegistryOpt.value.getProviders.pipe(
            Effect.orElseSucceed(() => []),
          );
          const ready =
            providers.find((provider) => provider.enabled && provider.status === "ready") ??
            providers.find((provider) => provider.enabled);
          if (ready !== undefined && ready.models[0] !== undefined) {
            return {
              instanceId: ready.instanceId,
              model: ready.models[0].slug,
            };
          }
        }
        return {
          instanceId: ProviderInstanceId.make("codex"),
          model: DEFAULT_MODEL,
        };
      },
    );

    const ensureHomeProject = Effect.fn("BotService.ensureHomeProject")(function* (
      botName: string,
      preferredProjectId: ProjectId | null,
    ) {
      if (preferredProjectId !== null) {
        const projectOpt = yield* projects.getById(preferredProjectId).pipe(
          Effect.mapError(
            (cause) =>
              new BotError({
                code: "storage_error",
                message: `Failed to verify project '${preferredProjectId}': ${cause.message}`,
              }),
          ),
        );
        if (Option.isSome(projectOpt)) {
          return { projectId: projectOpt.value.id, provisioned: false };
        }
      }

      const created = yield* managedFolders.createBotWorkspace({ name: `Bot ${botName}` }).pipe(
        Effect.mapError(
          (cause) =>
            new BotError({
              code: "storage_error",
              message: `Failed to provision home workspace for bot '${botName}': ${cause.message}`,
            }),
        ),
      );
      return { projectId: created.projectId, provisioned: true };
    });

    const list: BotService["Service"]["list"] = Effect.fn("BotService.list")(function* (input) {
      const bots = yield* store.list({
        includeArchived: input.includeArchived === true,
      });
      return { bots } satisfies BotListResult;
    });

    const subscribeList: BotService["Service"]["subscribeList"] = (input) =>
      Stream.unwrap(
        Effect.gen(function* () {
          // Subscribe before reading so concurrent mutations are never dropped.
          const subscription = yield* PubSub.subscribe(changesPubSub);
          return Stream.concat(
            Stream.fromEffect(list(input)),
            Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => list(input))),
          );
        }),
      );

    const get: BotService["Service"]["get"] = Effect.fn("BotService.get")(function* (input) {
      const bot = yield* requireBot(input.id);
      return yield* loadDetail(bot);
    });

    const launchPrimaryThreadForBot = Effect.fn("BotService.launchPrimaryThreadForBot")(function* (
      bot: BotRecord,
    ) {
      if (bot.primaryThreadId !== null) {
        const shell = yield* threadManagement
          .getThreadShell(bot.primaryThreadId)
          .pipe(Effect.orElseSucceed(() => null));
        if (shell !== null && shell.deletedAt === null) {
          yield* store.bindThread({
            threadId: shell.id,
            botId: bot.id,
            role: "primary",
          });
          return {
            botId: bot.id,
            projectId: shell.projectId,
            threadId: shell.id,
          } satisfies BotOpenPrimaryThreadResult;
        }
      }

      const ensured = yield* ensureHomeProject(bot.name, bot.homeProjectId);
      if (
        ensured.projectId !== bot.homeProjectId ||
        (ensured.provisioned && bot.managedWorkspaceProjectId === null)
      ) {
        yield* store.upsert({
          ...bot,
          homeProjectId: ensured.projectId,
          managedWorkspaceProjectId: ensured.provisioned
            ? ensured.projectId
            : bot.managedWorkspaceProjectId,
          updatedAt: IsoDateTime.make(DateTime.formatIso(yield* DateTime.now)),
        });
      }

      const modelSelection =
        bot.modelSelection ?? (yield* resolveFallbackModelSelection(ensured.projectId));
      const launched = yield* threadLaunch
        .launch({
          commandId: CommandId.make(yield* randomUUID),
          projectId: ensured.projectId,
          title: bot.name,
          modelSelection,
          runtimeMode: bot.runtimeMode,
          interactionMode: bot.interactionMode,
          workspaceStrategy: { type: "root" },
          botOwnership: { botId: bot.id, role: "primary" },
          createdBy: "user",
          creationSource: "server",
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new BotError({
                code: "storage_error",
                message: `Failed to launch primary thread for bot '${bot.name}': ${cause.message}`,
              }),
          ),
        );

      yield* store.setPrimaryThread(bot.id, launched.threadId);
      yield* store.bindThread({
        threadId: launched.threadId,
        botId: bot.id,
        role: "primary",
      });

      return {
        botId: bot.id,
        projectId: ensured.projectId,
        threadId: launched.threadId,
      } satisfies BotOpenPrimaryThreadResult;
    });

    const upsert: BotService["Service"]["upsert"] = Effect.fn("BotService.upsert")(
      function* (input) {
        const existingOpt =
          input.id !== undefined ? yield* store.getById(input.id) : Option.none<BotRecord>();
        const existing = Option.isSome(existingOpt) ? existingOpt.value : null;

        const runtimeMode = input.runtimeMode ?? existing?.runtimeMode ?? "approval-required";
        const runtimeDenial = managedRuntimeModeDenial(managedPolicy.summary, runtimeMode);
        if (runtimeDenial !== undefined) {
          return yield* new BotError({
            code: "policy_denied",
            message: runtimeDenial,
          });
        }

        const now = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
        const id =
          existing?.id ??
          input.id ??
          BotId.make(`bot_${(yield* randomUUID).replace(/-/g, "").slice(0, 12)}`);
        const slug = yield* allocateUniqueSlug(
          input.slug ?? existing?.slug,
          input.name,
          existing?.id,
        );

        let homeProjectId: ProjectId | null =
          input.defaultProjectId !== undefined
            ? input.defaultProjectId
            : (existing?.homeProjectId ?? null);
        let managedWorkspaceProjectId: ProjectId | null =
          existing?.managedWorkspaceProjectId ?? null;

        if (homeProjectId !== null) {
          const projectOpt = yield* projects.getById(homeProjectId).pipe(
            Effect.mapError(
              (cause) =>
                new BotError({
                  code: "storage_error",
                  message: `Could not verify project '${homeProjectId}': ${cause.message}`,
                }),
            ),
          );
          if (Option.isNone(projectOpt)) {
            return yield* new BotError({
              code: "not_found",
              message: `Project '${homeProjectId}' was not found.`,
            });
          }
        } else {
          // Provision or reuse an isolated managed workspace folder so the Bot never runs in process.cwd().
          const ensured = yield* ensureHomeProject(input.name, managedWorkspaceProjectId);
          homeProjectId = ensured.projectId;
          if (ensured.provisioned) {
            managedWorkspaceProjectId = ensured.projectId;
          }
        }

        const description = input.description ?? existing?.description ?? "";
        const avatar = input.avatar ?? existing?.avatar ?? defaultAvatarForSlug(slug);
        let record: BotRecord = {
          id,
          slug,
          name: input.name,
          description,
          avatar,
          status: existing?.status ?? "active",
          homeProjectId,
          managedWorkspaceProjectId,
          primaryThreadId: existing?.primaryThreadId ?? null,
          lastReadAt: existing?.lastReadAt ?? now,
          modelSelection:
            input.modelSelection !== undefined
              ? input.modelSelection
              : (existing?.modelSelection ?? null),
          runtimeMode,
          interactionMode:
            input.interactionMode ?? existing?.interactionMode ?? DEFAULT_PROVIDER_INTERACTION_MODE,
          connectorPolicy:
            input.connectorPolicy ?? existing?.connectorPolicy ?? DEFAULT_BOT_CONNECTOR_POLICY,
          toolkitPolicy:
            input.toolkitPolicy ?? existing?.toolkitPolicy ?? DEFAULT_BOT_TOOLKIT_POLICY,
          isolateNativeMcp: input.isolateNativeMcp ?? existing?.isolateNativeMcp ?? true,
          autoMemory: input.autoMemory ?? existing?.autoMemory ?? true,
          browserProfileId:
            input.browserProfileId !== undefined
              ? input.browserProfileId
              : existing !== null
                ? existing.browserProfileId
                : defaultBotBrowserProfileId(id),
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        };

        yield* store.upsert(record);

        if (input.soul !== undefined) {
          yield* memory.writeSoul(record.id, input.soul);
        } else if (existing === null) {
          yield* memory.writeSoul(
            record.id,
            defaultBotSoulTemplate(record.name, record.description),
          );
        }

        if (existing === null && record.primaryThreadId === null) {
          const opened = yield* launchPrimaryThreadForBot(record).pipe(
            Effect.orElseSucceed(() => null),
          );
          if (opened !== null) {
            record = {
              ...record,
              homeProjectId: opened.projectId,
              primaryThreadId: opened.threadId,
            };
          }
        } else if (existing !== null && record.primaryThreadId !== null) {
          const primaryThreadId = record.primaryThreadId;
          if (record.name !== existing.name) {
            yield* threadManagement
              .dispatch({
                type: "thread.metadata.update",
                commandId: CommandId.make(yield* randomUUID),
                threadId: primaryThreadId,
                title: record.name,
              })
              .pipe(Effect.ignore);
          }
          if (record.runtimeMode !== existing.runtimeMode) {
            yield* threadManagement
              .dispatch({
                type: "thread.runtime-mode.set",
                commandId: CommandId.make(yield* randomUUID),
                threadId: primaryThreadId,
                runtimeMode: record.runtimeMode,
              })
              .pipe(Effect.ignore);
          }
          if (record.interactionMode !== existing.interactionMode) {
            yield* threadManagement
              .dispatch({
                type: "thread.interaction-mode.set",
                commandId: CommandId.make(yield* randomUUID),
                threadId: primaryThreadId,
                interactionMode: record.interactionMode,
              })
              .pipe(Effect.ignore);
          }
          if (!sameModelSelection(record.modelSelection, existing.modelSelection)) {
            const targetModel =
              record.modelSelection ??
              (record.homeProjectId !== null
                ? yield* resolveFallbackModelSelection(record.homeProjectId)
                : null);
            if (targetModel !== null) {
              yield* threadManagement
                .dispatch({
                  type: "thread.model-selection.set",
                  commandId: CommandId.make(yield* randomUUID),
                  threadId: primaryThreadId,
                  modelSelection: targetModel,
                })
                .pipe(Effect.ignore);
              if (Option.isSome(scheduledTasksOpt)) {
                yield* scheduledTasksOpt.value
                  .syncBotModelSelection({
                    botId: record.id,
                    previousModelSelection: existing.modelSelection,
                    nextModelSelection: targetModel,
                  })
                  .pipe(Effect.ignore);
              }
            }
          }
        }

        yield* publishChanged;
        return yield* loadDetail(record);
      },
    );

    const setStatus: BotService["Service"]["setStatus"] = Effect.fn("BotService.setStatus")(
      function* (input) {
        const updatedOpt = yield* store.setStatus(input.id, input.status);
        if (Option.isNone(updatedOpt)) {
          return yield* new BotError({
            code: "not_found",
            message: `Bot '${input.id}' was not found.`,
          });
        }
        if (Option.isSome(botNotificationsOpt)) {
          yield* botNotificationsOpt.value.notifyChannelsChanged().pipe(Effect.ignore);
        }
        yield* publishChanged;
        return updatedOpt.value;
      },
    );

    const markRead: BotService["Service"]["markRead"] = Effect.fn("BotService.markRead")(
      function* (input) {
        const readAtOpt = yield* store.markRead(input.id, input.readAt);
        if (Option.isNone(readAtOpt)) {
          return yield* new BotError({
            code: "not_found",
            message: `Bot '${input.id}' was not found.`,
          });
        }
        yield* publishChanged;
        return {
          id: input.id,
          lastReadAt: readAtOpt.value,
        } satisfies BotMarkReadResult;
      },
    );

    const del: BotService["Service"]["delete"] = Effect.fn("BotService.delete")(function* (input) {
      const existingOpt = yield* store.getById(input.id);
      if (Option.isNone(existingOpt)) {
        return yield* new BotError({
          code: "not_found",
          message: `Bot '${input.id}' was not found.`,
        });
      }
      const existing = existingOpt.value;
      const boundThreadIds = yield* store.listThreadIdsForBot(input.id);
      const ownedThreadIds = Array.from(
        new Set([
          ...boundThreadIds,
          ...(existing.primaryThreadId !== null ? [existing.primaryThreadId] : []),
        ]),
      );

      // 1. Delete scheduled routines & run history through ScheduledTaskService so live
      //    subscribers and webhook caches clear cleanly (never leaving orphan enabled tasks).
      if (Option.isSome(scheduledTasksOpt)) {
        yield* scheduledTasksOpt.value.deleteForBot(input.id).pipe(Effect.ignore);
      }

      // 2. Delete notification channel secrets from ServerSecretStore before removing the bot row.
      if (Option.isSome(botNotificationsOpt)) {
        yield* botNotificationsOpt.value.deleteChannelsForBot(input.id).pipe(Effect.ignore);
      }

      // 3. Cancel active thread watches initiated by or targeting any of the bot's threads.
      if (ownedThreadIds.length > 0) {
        const activeWatches = yield* watches.list({ watcherThreadIds: ownedThreadIds });
        for (const watch of activeWatches) {
          yield* watches.cancel(watch.id).pipe(Effect.ignore);
        }
        for (const threadId of ownedThreadIds) {
          const targeting = yield* watches
            .listActiveByWatchedThread(threadId)
            .pipe(Effect.orElseSucceed(() => []));
          for (const watch of targeting) {
            yield* watches.cancel(watch.id).pipe(Effect.ignore);
          }
        }
      }

      // 4. Soft-delete all Bot-owned threads (primary DM + scheduled background threads) so
      //    deleting a Bot never strands ghost threads in a user's project thread list.
      for (const threadId of ownedThreadIds) {
        yield* threadManagement
          .dispatch({
            type: "thread.delete",
            commandId: CommandId.make(`bot-delete-thread:${input.id}:${threadId}`),
            threadId,
          })
          .pipe(Effect.ignore);
        if (Option.isSome(botContextOpt)) {
          yield* botContextOpt.value.resetEpoch(threadId).pipe(Effect.ignore);
        }
      }

      // 5. Remove the Bot record (cascades bot_threads, notification channel rows, and
      //    fallback-deletes any remaining scheduled tasks if ScheduledTaskService was absent).
      const removed = yield* store.delete(input.id);
      if (!removed) {
        return yield* new BotError({
          code: "not_found",
          message: `Bot '${input.id}' was not found.`,
        });
      }

      // 6. Remove bot-specific SOUL.md & agent memory (preserving cross-bot shared user memory).
      yield* memory.deleteBotFiles(input.id);

      if (
        Option.isSome(serverBrowserOpt) &&
        existing.browserProfileId !== null &&
        isBotBrowserProfileId(existing.browserProfileId)
      ) {
        yield* serverBrowserOpt.value.clearProfile(existing.browserProfileId).pipe(Effect.ignore);
      }
      if (existing.managedWorkspaceProjectId !== null) {
        // Soft-delete the Bot's private auto-provisioned folder so it never leaks back into Projects.
        yield* projects
          .delete({
            commandId: CommandId.make(`bot-delete-workspace:${input.id}`),
            projectId: existing.managedWorkspaceProjectId,
            force: true,
          })
          .pipe(Effect.ignore);
      }
      yield* publishChanged;
    });

    const openPrimaryThread: BotService["Service"]["openPrimaryThread"] = Effect.fn(
      "BotService.openPrimaryThread",
    )(function* (input) {
      const bot = yield* requireBot(input.id);
      if (bot.status === "archived") {
        return yield* new BotError({
          code: "invalid_input",
          message: `Bot '${bot.name}' is archived. Restore it before starting a chat.`,
        });
      }
      const opened = yield* launchPrimaryThreadForBot(bot);
      yield* publishChanged;
      return opened;
    });

    const listMemory: BotService["Service"]["listMemory"] = Effect.fn("BotService.listMemory")(
      function* (input) {
        yield* requireBot(input.botId);
        return yield* memory.list(input);
      },
    );

    const writeMemory: BotService["Service"]["writeMemory"] = Effect.fn("BotService.writeMemory")(
      function* (input) {
        yield* requireBot(input.botId);
        const result = yield* memory.writeFact(input);
        yield* notifyChanged(input.botId);
        return result;
      },
    );

    const deleteMemory: BotService["Service"]["deleteMemory"] = Effect.fn(
      "BotService.deleteMemory",
    )(function* (input) {
      yield* requireBot(input.botId);
      const result = yield* memory.deleteFact(input);
      yield* notifyChanged(input.botId);
      return result;
    });

    const listWatches: BotService["Service"]["listWatches"] = Effect.fn("BotService.listWatches")(
      function* (input) {
        if (input.botId !== undefined) {
          yield* requireBot(input.botId);
          const threadIds = yield* store.listThreadIdsForBot(input.botId);
          const list = yield* watches.list({
            watcherThreadIds: threadIds,
            ...(input.includeInactive !== undefined
              ? { includeInactive: input.includeInactive }
              : {}),
          });
          return { watches: list } satisfies ThreadWatchListResult;
        }
        const list = yield* watches.list({
          ...(input.watcherThreadId !== undefined
            ? { watcherThreadId: input.watcherThreadId }
            : {}),
          ...(input.includeInactive !== undefined
            ? { includeInactive: input.includeInactive }
            : {}),
        });
        return { watches: list } satisfies ThreadWatchListResult;
      },
    );

    const cancelWatch: BotService["Service"]["cancelWatch"] = Effect.fn("BotService.cancelWatch")(
      function* (input) {
        const cancelled = yield* watches.cancel(input.watchId);
        if (cancelled) {
          yield* publishChanged;
        }
        return { cancelled } satisfies ThreadWatchCancelResult;
      },
    );

    return BotService.of({
      list,
      subscribeList,
      notifyChanged,
      get,
      upsert,
      setStatus,
      markRead,
      delete: del,
      openPrimaryThread,
      listMemory,
      writeMemory,
      deleteMemory,
      listWatches,
      cancelWatch,
    });
  }),
);
