import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { isTerminalRunStatus } from "../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../serverActivation.ts";
import * as ComputerAutomationBroker from "./ComputerAutomationBroker.ts";

const run = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const broker = yield* ComputerAutomationBroker.ComputerAutomationBroker;

  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) => {
      if (event.type === "thread.deleted" || event.type === "thread.archived") {
        return broker.releaseThreadResources(event.threadId);
      }
      if (event.type === "run.updated" && isTerminalRunStatus(event.payload.status)) {
        return broker.releaseLease(event.threadId).pipe(Effect.asVoid);
      }
      return Effect.void;
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logWarning("Computer Use thread lifecycle listener stopped unexpectedly", {
              cause: String(cause),
            }),
      ),
    ),
  );
}).pipe(Effect.withSpan("ComputerThreadLifecycle.run"));

export const layer = Layer.effectDiscard(run);
