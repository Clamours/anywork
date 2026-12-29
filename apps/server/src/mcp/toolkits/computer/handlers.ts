import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ComputerAutomationBroker from "../../../computer/ComputerAutomationBroker.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ComputerSnapshotToolkit, ComputerStandardToolkit, ComputerToolkit } from "./tools.ts";

const resolveCallerContext = Effect.fn("ComputerToolkit.resolveCallerContext")(function* () {
  const scope = yield* McpInvocationContext.requireThreadMcpCapability("computer");
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const shell = yield* threadManagement.getThreadShell(scope.thread.threadId).pipe(
    Effect.mapError(
      (cause) =>
        new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: `Unable to load caller thread for Computer Use: ${cause.message}`,
        }),
    ),
  );
  if (shell === null) {
    return yield* new OrchestratorMcpFailure({
      code: "thread_not_found",
      message: "Unable to run Computer Use: caller thread not found.",
    });
  }
  return {
    scope,
    runtimeMode: shell.runtimeMode,
    interactionMode: shell.interactionMode,
    projectId: shell.projectId,
  } satisfies ComputerAutomationBroker.ComputerCallerContext;
});

const handlers = {
  computer_status: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* resolveCallerContext();
      const broker = yield* ComputerAutomationBroker.ComputerAutomationBroker;
      return yield* broker.status(caller, { refresh: input?.refresh });
    }),
  ),
  computer_list_windows: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* resolveCallerContext();
      const broker = yield* ComputerAutomationBroker.ComputerAutomationBroker;
      return yield* broker.listWindows(caller, input ?? {});
    }),
  ),
  computer_snapshot: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* resolveCallerContext();
      const broker = yield* ComputerAutomationBroker.ComputerAutomationBroker;
      return yield* broker.snapshot(caller, input ?? {});
    }),
  ),
  computer_act: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* resolveCallerContext();
      const broker = yield* ComputerAutomationBroker.ComputerAutomationBroker;
      return yield* broker.act(caller, input);
    }),
  ),
  computer_batch: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* resolveCallerContext();
      const broker = yield* ComputerAutomationBroker.ComputerAutomationBroker;
      return yield* broker.batch(caller, input);
    }),
  ),
  computer_wait: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* resolveCallerContext();
      const broker = yield* ComputerAutomationBroker.ComputerAutomationBroker;
      return yield* broker.wait(caller, input ?? {});
    }),
  ),
  computer_app: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* resolveCallerContext();
      const broker = yield* ComputerAutomationBroker.ComputerAutomationBroker;
      return yield* broker.manageApp(caller, input);
    }),
  ),
  computer_release: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* resolveCallerContext();
      const broker = yield* ComputerAutomationBroker.ComputerAutomationBroker;
      return yield* broker.releaseLease(caller.scope.thread.threadId, {
        revokeSessionGrants: input?.revokeSessionGrants,
      });
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof ComputerToolkit.tools>;

const { computer_snapshot, ...standardHandlers } = handlers;

export const layerStandard = McpToolAccess.toLayer(ComputerStandardToolkit, standardHandlers);

export const layerSnapshot = McpToolAccess.toLayer(ComputerSnapshotToolkit, {
  computer_snapshot,
});
