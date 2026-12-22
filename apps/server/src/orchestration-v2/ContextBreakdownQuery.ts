import {
  type ContextBreakdown,
  OrchestrationV2GetContextBreakdownError,
  type OrchestrationV2GetContextBreakdownInput,
  type OrchestrationV2GetContextBreakdownResult,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

const BREAKDOWN_SUPPORTED_DRIVERS = new Set(["claudeAgent", "cursor", "kiro"]);
const LIVE_BREAKDOWN_TIMEOUT = Duration.seconds(5);

function cachedBreakdownForThread(
  providerThread: OrchestrationV2ProviderThread,
  turns: ReadonlyArray<OrchestrationV2ProviderTurn>,
): ContextBreakdown | null {
  let latestTurnBreakdown: ContextBreakdown | null = null;
  let latestUpdatedAtMs = Number.NEGATIVE_INFINITY;
  for (const turn of turns) {
    if (turn.providerThreadId !== providerThread.id) continue;
    const breakdown = turn.tokenUsage?.contextBreakdown;
    if (breakdown === undefined) continue;
    const ts = Date.parse(turn.tokenUsage?.updatedAt ?? breakdown.capturedAt);
    const rank = Number.isFinite(ts) ? ts : 0;
    if (latestTurnBreakdown === null || rank >= latestUpdatedAtMs) {
      latestTurnBreakdown = breakdown;
      latestUpdatedAtMs = rank;
    }
  }
  const threadBreakdown = providerThread.contextUsage?.contextBreakdown ?? null;
  if (latestTurnBreakdown === null) return threadBreakdown;
  if (threadBreakdown === null) return latestTurnBreakdown;
  const threadTs = DateTime.toEpochMillis(providerThread.updatedAt);
  return threadTs > latestUpdatedAtMs ? threadBreakdown : latestTurnBreakdown;
}

/** Reads per-category context window breakdown on demand so active turns stay fast. */
export class ContextBreakdownQuery extends Context.Service<
  ContextBreakdownQuery,
  {
    readonly getContextBreakdown: (
      input: OrchestrationV2GetContextBreakdownInput,
    ) => Effect.Effect<
      OrchestrationV2GetContextBreakdownResult,
      OrchestrationV2GetContextBreakdownError
    >;
  }
>()("t3/orchestration-v2/ContextBreakdownQuery") {}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;

  const getContextBreakdown = Effect.fn("ContextBreakdownQuery.getContextBreakdown")(
    function* (input: OrchestrationV2GetContextBreakdownInput) {
      const { thread, providerThreads, providerTurns } = yield* threads.getThreadRecords(
        input.threadId,
        ["providerThreads", "providerTurns"],
      );
      const targetId = input.providerThreadId ?? thread.activeProviderThreadId;
      const providerThread =
        (targetId === null
          ? undefined
          : providerThreads.find((candidate) => candidate.id === targetId)) ??
        providerThreads.at(-1);
      if (providerThread === undefined) {
        return {
          supported: false,
          breakdown: null,
          reason: "unavailable",
        } satisfies OrchestrationV2GetContextBreakdownResult;
      }

      const cached = cachedBreakdownForThread(providerThread, providerTurns);
      const supportedByDriver = BREAKDOWN_SUPPORTED_DRIVERS.has(providerThread.driver);
      const liveRuntime =
        providerThread.providerSessionId === null
          ? Option.none()
          : yield* sessions
              .get(providerThread.providerSessionId)
              .pipe(Effect.orElseSucceed(() => Option.none()));

      if (Option.isSome(liveRuntime) && liveRuntime.value.getContextBreakdown !== undefined) {
        const live = yield* liveRuntime.value.getContextBreakdown({ providerThread }).pipe(
          Effect.timeoutOption(LIVE_BREAKDOWN_TIMEOUT),
          Effect.map(Option.getOrNull),
          Effect.catchCause(() => Effect.succeed(null)),
        );
        if (live !== null) {
          return {
            supported: true,
            breakdown: live,
          } satisfies OrchestrationV2GetContextBreakdownResult;
        }
        return {
          supported: true,
          breakdown: cached,
          ...(cached === null ? { reason: "unavailable" as const } : {}),
        } satisfies OrchestrationV2GetContextBreakdownResult;
      }

      if (cached !== null) {
        return {
          supported: true,
          breakdown: cached,
        } satisfies OrchestrationV2GetContextBreakdownResult;
      }

      if (!supportedByDriver) {
        return {
          supported: false,
          breakdown: null,
          reason: "provider_unsupported",
        } satisfies OrchestrationV2GetContextBreakdownResult;
      }

      return {
        supported: true,
        breakdown: null,
        reason: Option.isSome(liveRuntime) ? "unavailable" : "session_inactive",
      } satisfies OrchestrationV2GetContextBreakdownResult;
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationV2GetContextBreakdownError({ threadId: input.threadId, cause }),
        ),
      ),
  );

  return ContextBreakdownQuery.of({ getContextBreakdown });
});

export const layer = Layer.effect(ContextBreakdownQuery, make);
