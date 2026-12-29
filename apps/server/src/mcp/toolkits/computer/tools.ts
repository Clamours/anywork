import {
  ComputerActInput,
  ComputerActResult,
  ComputerAppInput,
  ComputerAppResult,
  ComputerAutomationError,
  ComputerBatchInput,
  ComputerBatchResult,
  ComputerListWindowsInput,
  ComputerListWindowsResult,
  ComputerReleaseInput,
  ComputerReleaseResult,
  ComputerSnapshotInput,
  ComputerSnapshotResult,
  ComputerStatusToolInput,
  ComputerStatusToolResult,
  ComputerWaitInput,
  ComputerWaitResult,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ComputerAutomationBroker from "../../../computer/ComputerAutomationBroker.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  ComputerAutomationBroker.ComputerAutomationBroker,
];

const ComputerToolFailure = Schema.Union([ComputerAutomationError, OrchestratorMcpFailure]);

const computerWriteTool = <T extends Tool.Any>(tool: T): T =>
  tool
    .annotate(Tool.OpenWorld, true)
    .annotate(Tool.Destructive, true)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients) as T;

const computerSafeTool = <T extends Tool.Any>(tool: T): T =>
  tool
    .annotate(Tool.OpenWorld, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients) as T;

const computerReadonlyTool = <T extends Tool.Any>(tool: T): T =>
  computerSafeTool(tool).annotate(Tool.Readonly, true).annotate(Tool.Idempotent, true) as T;

const ComputerStatusTool = computerReadonlyTool(
  Tool.make("computer_status", {
    description:
      "Inspect native desktop Computer Use status: whether enabled, paused, driver/permission readiness, effective delivery mode (background or foreground), active desktop lease, and session-approved apps. Prefer `preview_*` for web pages, `office_*` for Word/Excel/PowerPoint, and shell/file tools for code; use `computer_*` only for native desktop apps.",
    parameters: ComputerStatusToolInput,
    success: ComputerStatusToolResult,
    failure: ComputerToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Get desktop automation status"),
);

const ComputerListWindowsTool = computerReadonlyTool(
  Tool.make("computer_list_windows", {
    description:
      "List open native desktop windows with `windowId`, `pid`, `appName`, `appKey`, `title`, and bounds. Built-in protected security/password apps are automatically hidden. Call this before targeting a window with `computer_snapshot` or `computer_act`.",
    parameters: ComputerListWindowsInput,
    success: ComputerListWindowsResult,
    failure: ComputerToolFailure,
    dependencies,
  }).annotate(Tool.Title, "List desktop windows"),
);

// Not read-only: save=true writes the screenshot PNG to disk.
export const ComputerSnapshotTool = computerSafeTool(
  Tool.make("computer_snapshot", {
    description:
      'Inspect a native desktop window (or desktop) via its Accessibility Tree and optional screenshot. `includeImage` defaults to false; keep it false unless visual inspection is needed. Returns `snapshotId` (address tree row `[N]` via `elementToken="<snapshotId>:N"`), `captureId`, and screenshot dimensions. Screenshot `(x, y)` coordinates for a targeted window are window-local PNG pixels from the top-left of the returned image (NOT global screen coordinates). Pass `since="latest"` for compact diff reads after acting, `region` for a native-resolution crop, or `save=true` to write a PNG and receive `screenshotPath`.',
    parameters: ComputerSnapshotInput,
    success: ComputerSnapshotResult,
    failure: ComputerToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Inspect desktop window"),
);

const ComputerActTool = computerWriteTool(
  Tool.make("computer_act", {
    description:
      "Perform a desktop input action (`click`, `double_click`, `right_click`, `move`, `drag`, `scroll`, `type`, `press`, `hotkey`) against a target window. Prefer `elementToken` (`<snapshotId>:<row>` from `computer_snapshot`) over pixel `(x, y)`. When `windowId` is set, `(x, y)` MUST be window-local pixel coordinates in the `computer_snapshot` PNG (origin top-left, 0..screenshot.width x 0..screenshot.height; never add `window.bounds.x/y`); pass `coordinateSpace` if you rescaled the image. For multi-step sequences, prefer `computer_batch`. For `type`, pass literal `text` or one-use `secretRef` from `request_secret`. Runs in background delivery when supported; if an app ignores background input or `recommendedDeliveryMode='foreground'` is returned, retry with `deliveryMode='foreground'`.",
    parameters: ComputerActInput,
    success: ComputerActResult,
    failure: ComputerToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Act on desktop window"),
);

const ComputerBatchTool = computerWriteTool(
  Tool.make("computer_batch", {
    description:
      "Run up to 32 ordered desktop input actions in a single call against one target window (stopping on the first failure), with an optional post-batch accessibility diff observation (`observe=true` by default). Prefer this over repeated single `computer_act` calls for known sequences like clicking a search box, typing text, and pressing Return. Set `foregroundFallback=true` to let the driver retry in foreground if a background action is refused. Enforces the same app policy, session approval, and `secretRef` handling as `computer_act`.",
    parameters: ComputerBatchInput,
    success: ComputerBatchResult,
    failure: ComputerToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Run desktop action batch"),
);

const ComputerWaitTool = computerReadonlyTool(
  Tool.make("computer_wait", {
    description:
      "Wait up to 30s for a desktop window, title substring, or accessibility query match (or sleep briefly with `waitMs`) instead of polling repeatedly.",
    parameters: ComputerWaitInput,
    success: ComputerWaitResult,
    failure: ComputerToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Wait for desktop state"),
);

const ComputerAppTool = computerWriteTool(
  Tool.make("computer_app", {
    description:
      "Launch, focus, hide, or quit a native desktop application by `appName`, `bundleId`, `windowId`, or `pid`. Enforces AnyWork's app policy and per-app session approval.",
    parameters: ComputerAppInput,
    success: ComputerAppResult,
    failure: ComputerToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Control desktop application"),
);

const ComputerReleaseTool = computerSafeTool(
  Tool.make("computer_release", {
    description:
      "Release this thread's exclusive desktop control lease when finished so other threads or the user are unblocked.",
    parameters: ComputerReleaseInput,
    success: ComputerReleaseResult,
    failure: ComputerToolFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Release desktop control lease")
    .annotate(Tool.Idempotent, true),
);

export const ComputerToolkit = Toolkit.make(
  ComputerStatusTool,
  ComputerListWindowsTool,
  ComputerSnapshotTool,
  ComputerActTool,
  ComputerBatchTool,
  ComputerWaitTool,
  ComputerAppTool,
  ComputerReleaseTool,
);

export const ComputerStandardToolkit = Toolkit.make(
  ComputerStatusTool,
  ComputerListWindowsTool,
  ComputerActTool,
  ComputerBatchTool,
  ComputerWaitTool,
  ComputerAppTool,
  ComputerReleaseTool,
);

export const ComputerSnapshotToolkit = Toolkit.make(ComputerSnapshotTool);
