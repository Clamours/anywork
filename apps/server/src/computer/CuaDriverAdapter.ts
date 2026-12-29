import {
  CUA_DRIVER_RELEASE_VERSION,
  type ComputerActAction,
  type ComputerAppAction,
  type ComputerCaptureRegion,
  type ComputerCoordinateSpace,
  type ComputerDeliveryMode,
  ComputerAutomationDriverError,
  type ComputerWindowInfo,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  connectStdioUpstreamMcp,
  type UpstreamCallToolResult,
  type UpstreamMcpSession,
} from "../plugins/McpUpstreamClient.ts";
import * as ComputerRuntimeService from "./ComputerRuntimeService.ts";
import { normalizeAppIdentityKey } from "./sensitiveApps.ts";

export interface DriverWindowState {
  readonly window: ComputerWindowInfo | null;
  readonly snapshotId: string | null;
  readonly captureId: string | null;
  readonly sinceStatus: string | null;
  readonly accessibilityTree: string;
  readonly screenshot?: {
    readonly mimeType: "image/png";
    readonly data: string;
    readonly width: number;
    readonly height: number;
  };
}

export interface DriverActRequest {
  readonly action: ComputerActAction;
  readonly window: ComputerWindowInfo | null;
  readonly elementToken?: string | undefined;
  readonly x?: number | undefined;
  readonly y?: number | undefined;
  readonly toX?: number | undefined;
  readonly toY?: number | undefined;
  readonly deltaX?: number | undefined;
  readonly deltaY?: number | undefined;
  readonly text?: string | undefined;
  readonly redactText?: boolean | undefined;
  readonly key?: string | undefined;
  readonly keys?: ReadonlyArray<string> | undefined;
  readonly deliveryMode: ComputerDeliveryMode;
  readonly captureId?: string | undefined;
  readonly coordinateSpace?: ComputerCoordinateSpace | undefined;
  readonly sessionLabel: string;
  readonly timeoutMs?: number | undefined;
}

export interface DriverActOutcome {
  readonly summary: string;
  readonly effect?: string | undefined;
  readonly recommendedDeliveryMode?: ComputerDeliveryMode | undefined;
  readonly note?: string | undefined;
}

export interface DriverBatchRequest {
  readonly window: ComputerWindowInfo | null;
  readonly steps: ReadonlyArray<DriverActRequest>;
  readonly deliveryMode: ComputerDeliveryMode;
  readonly foregroundFallback?: boolean | undefined;
  readonly delayMs?: number | undefined;
  readonly observe: boolean;
  readonly sessionLabel: string;
  readonly timeoutMs?: number | undefined;
}

export interface DriverBatchOutcome {
  readonly completedSteps: number;
  readonly summary: string;
  readonly observation?: {
    readonly snapshotId: string | null;
    readonly accessibilityTree: string;
  };
  readonly note?: string | undefined;
}

export interface DriverAppRequest {
  readonly action: ComputerAppAction;
  readonly appName?: string | undefined;
  readonly bundleId?: string | undefined;
  readonly windowId?: string | undefined;
  readonly pid?: number | undefined;
  readonly sessionLabel?: string | undefined;
}

export class CuaDriverAdapter extends Context.Service<
  CuaDriverAdapter,
  {
    readonly listWindows: (input?: {
      readonly pid?: number | undefined;
    }) => Effect.Effect<ReadonlyArray<ComputerWindowInfo>, ComputerAutomationDriverError>;
    readonly getWindowState: (input: {
      readonly windowId?: string | undefined;
      readonly pid?: number | undefined;
      readonly query?: string | undefined;
      readonly maxElements?: number | undefined;
      readonly includeScreenshot: boolean;
      readonly since?: string | undefined;
      readonly region?: ComputerCaptureRegion | undefined;
      readonly captureId?: string | undefined;
      readonly coordinateSpace?: ComputerCoordinateSpace | undefined;
      readonly sessionLabel?: string | undefined;
    }) => Effect.Effect<DriverWindowState, ComputerAutomationDriverError>;
    readonly act: (
      input: DriverActRequest,
    ) => Effect.Effect<DriverActOutcome, ComputerAutomationDriverError>;
    readonly runSteps: (
      input: DriverBatchRequest,
    ) => Effect.Effect<DriverBatchOutcome, ComputerAutomationDriverError>;
    readonly manageApp: (
      input: DriverAppRequest,
    ) => Effect.Effect<
      { readonly appName: string; readonly appKey: string },
      ComputerAutomationDriverError
    >;
    readonly endSession: (sessionLabel: string) => Effect.Effect<void>;
    readonly shutdown: Effect.Effect<void>;
  }
>()("t3/computer/CuaDriverAdapter") {}

const decodeUnknownJsonOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(
  record: Readonly<Record<string, unknown>>,
  keys: ReadonlyArray<string>,
): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return undefined;
}

function readNumber(
  record: Readonly<Record<string, unknown>>,
  keys: ReadonlyArray<string>,
): number | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim().length > 0) {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return undefined;
}

function readBoolean(
  record: Readonly<Record<string, unknown>>,
  keys: ReadonlyArray<string>,
): boolean | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "boolean") return value;
  }
  return undefined;
}

function parseBounds(raw: unknown): ComputerWindowInfo["bounds"] | undefined {
  if (!isRecord(raw)) return undefined;
  const x = readNumber(raw, ["x", "left"]);
  const y = readNumber(raw, ["y", "top"]);
  const width = readNumber(raw, ["width", "w"]);
  const height = readNumber(raw, ["height", "h"]);
  if (x === undefined || y === undefined || width === undefined || height === undefined) {
    return undefined;
  }
  return { x, y, width, height };
}

function parseDriverWindowId(windowId: string): number | string {
  return /^\d+$/u.test(windowId) ? Number(windowId) : windowId;
}

interface ParsedDriverWindowEntry {
  readonly info: ComputerWindowInfo;
  readonly zIndex: number | undefined;
  readonly layer: number | undefined;
}

function parseDriverWindowEntry(raw: unknown): ParsedDriverWindowEntry | null {
  if (!isRecord(raw)) return null;
  if (raw.kind === "window_sharing_indicator") return null;
  const windowId = readString(raw, ["window_id", "windowId", "id"]);
  const pid = readNumber(raw, ["pid", "process_id", "processId"]);
  if (!windowId || pid === undefined) return null;
  const appName =
    readString(raw, [
      "app_name",
      "appName",
      "owner_name",
      "ownerName",
      "application",
      "process_name",
    ]) ?? "Unknown";
  const bundleId = readString(raw, ["bundle_id", "bundleId", "app_id", "appId"]) ?? null;
  const executablePath = readString(raw, ["executable_path", "executablePath", "exe"]);
  const title = readString(raw, ["title", "window_title", "name"]) ?? "";
  const bounds = parseBounds(raw.bounds ?? raw.frame ?? raw.rect);
  const isFrontmost = readBoolean(raw, ["is_frontmost", "isFrontmost", "focused", "active"]);
  const isMinimized = readBoolean(raw, ["is_minimized", "isMinimized", "minimized"]);
  const zIndex = readNumber(raw, ["z_index", "zIndex"]);
  const layer = readNumber(raw, ["layer"]);
  const appKey = normalizeAppIdentityKey({ bundleId, appName, executablePath });
  return {
    info: {
      windowId,
      pid: Math.trunc(pid),
      appName,
      appKey,
      bundleId,
      title,
      ...(bounds ? { bounds } : {}),
      ...(isFrontmost !== undefined ? { isFrontmost } : {}),
      ...(isMinimized !== undefined ? { isMinimized } : {}),
    },
    zIndex,
    layer,
  };
}

function parseDriverWindowInfo(raw: unknown): ComputerWindowInfo | null {
  return parseDriverWindowEntry(raw)?.info ?? null;
}

function parseDriverWindowList(rawList: ReadonlyArray<unknown>): ReadonlyArray<ComputerWindowInfo> {
  const entries: Array<ParsedDriverWindowEntry> = [];
  for (const raw of rawList) {
    const parsed = parseDriverWindowEntry(raw);
    if (parsed !== null) entries.push(parsed);
  }
  const hasExplicitFrontmost = entries.some((entry) => entry.info.isFrontmost !== undefined);
  if (hasExplicitFrontmost) {
    return entries.map((entry) => entry.info);
  }
  // cua-driver reports stacking via `z_index` (maximum integer z_index is frontmost; null means unavailable).
  let maxOrdinaryZIndex: number | undefined;
  for (const entry of entries) {
    if (entry.zIndex === undefined) continue;
    if (entry.layer !== undefined && entry.layer !== 0) continue;
    if (maxOrdinaryZIndex === undefined || entry.zIndex > maxOrdinaryZIndex) {
      maxOrdinaryZIndex = entry.zIndex;
    }
  }
  if (maxOrdinaryZIndex === undefined) {
    return entries.map((entry) => entry.info);
  }
  return entries.map((entry) =>
    entry.zIndex === undefined
      ? entry.info
      : {
          ...entry.info,
          isFrontmost:
            (entry.layer === undefined || entry.layer === 0) && entry.zIndex === maxOrdinaryZIndex,
        },
  );
}

function extractTextBlocks(result: UpstreamCallToolResult): string {
  const parts: Array<string> = [];
  for (const block of result.content) {
    if (isRecord(block) && block.type === "text" && typeof block.text === "string") {
      parts.push(block.text);
    }
  }
  return parts.join("\n").trim();
}

function readPngDimensions(base64Data: string): {
  readonly width: number;
  readonly height: number;
} {
  const buffer = Buffer.from(base64Data, "base64");
  // PNG signature (8 bytes) + IHDR length (4) + "IHDR" (4) + width (4) + height (4) = 24 bytes.
  if (
    buffer.length >= 24 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return {
      width: buffer.readUInt32BE(16),
      height: buffer.readUInt32BE(20),
    };
  }
  return { width: 0, height: 0 };
}

function extractImageBlock(
  result: UpstreamCallToolResult,
): DriverWindowState["screenshot"] | undefined {
  for (const block of result.content) {
    if (
      isRecord(block) &&
      block.type === "image" &&
      typeof block.data === "string" &&
      block.data.length > 0
    ) {
      const rawMime =
        typeof block.mimeType === "string" ? block.mimeType.trim().toLowerCase() : "image/png";
      if (rawMime !== "image/png") {
        continue;
      }
      const dims = readPngDimensions(block.data);
      return {
        mimeType: "image/png",
        data: block.data,
        width: readNumber(block, ["width"]) ?? dims.width,
        height: readNumber(block, ["height"]) ?? dims.height,
      };
    }
  }
  return undefined;
}

function parseJsonPayload(result: UpstreamCallToolResult): unknown {
  if (result.structuredContent !== undefined) return result.structuredContent;
  const text = extractTextBlocks(result);
  if (!text) return undefined;
  const decoded = decodeUnknownJsonOption(text);
  return decoded._tag === "Some" ? decoded.value : undefined;
}

function appendUnknownToolUpgradeHint(message: string): string {
  if (/unknown tool|tool .* not found/iu.test(message)) {
    return `${message} Upgrade cua-driver to ${CUA_DRIVER_RELEASE_VERSION}+ or reinstall the driver from Settings -> Computer Use.`;
  }
  return message;
}

function assertToolSucceeded(
  toolName: string,
  result: UpstreamCallToolResult,
): Effect.Effect<UpstreamCallToolResult, ComputerAutomationDriverError> {
  if (result.isError !== true) return Effect.succeed(result);
  let message = extractTextBlocks(result) || `cua-driver tool '${toolName}' returned an error.`;
  if (
    toolName === "hover" &&
    /macos_cursor_overlay|agent cursor overlay is unavailable/iu.test(message)
  ) {
    message = `${message} Note: click, type, press, drag, and scroll do not depend on the cursor overlay; use click(x, y) directly or pass deliveryMode='foreground' with a target window to move the real pointer.`;
  } else {
    message = appendUnknownToolUpgradeHint(message);
  }
  const permissionDenied =
    /permission|accessibility|screen recording|tcc|denied|not trusted|shareable content/iu.test(
      message,
    );
  return Effect.fail(
    new ComputerAutomationDriverError({
      code: permissionDenied ? "permission_denied" : "execution_failed",
      detail: message,
    }),
  );
}

function extractActionFeedback(result: UpstreamCallToolResult): {
  readonly effect?: string | undefined;
  readonly recommendedDeliveryMode?: ComputerDeliveryMode | undefined;
  readonly note?: string | undefined;
} {
  const payload = parseJsonPayload(result);
  if (!isRecord(payload)) return {};
  const rawEffect = readString(payload, ["effect"]);
  const escalation = isRecord(payload.escalation) ? payload.escalation : undefined;
  const rawRecommended = escalation ? readString(escalation, ["recommended"]) : undefined;
  const recommendedDeliveryMode: ComputerDeliveryMode | undefined =
    rawRecommended === "foreground" || rawRecommended === "background" ? rawRecommended : undefined;
  const noteParts: Array<string> = [];
  const directNote = readString(payload, ["_note", "note", "warning"]);
  if (directNote) noteParts.push(directNote);
  const escalationReason = escalation ? readString(escalation, ["reason", "detail"]) : undefined;
  if (escalationReason && !noteParts.includes(escalationReason)) {
    noteParts.push(escalationReason);
  }
  const refusal = isRecord(payload.refusal) ? payload.refusal : undefined;
  const refusalMessage = refusal ? readString(refusal, ["message", "reason"]) : undefined;
  if (refusalMessage && !noteParts.includes(refusalMessage)) {
    noteParts.push(refusalMessage);
  }
  const note = noteParts.length > 0 ? noteParts.join(" ") : undefined;
  return {
    ...(rawEffect ? { effect: rawEffect } : {}),
    ...(recommendedDeliveryMode ? { recommendedDeliveryMode } : {}),
    ...(note ? { note } : {}),
  };
}

function buildTargetParam(window: ComputerWindowInfo | null): Record<string, unknown> {
  if (window) {
    return {
      kind: "window",
      pid: window.pid,
      window_id: parseDriverWindowId(window.windowId),
    };
  }
  return { kind: "desktop", display_id: "primary" };
}

function resolveScrollDirectionAndAmount(
  deltaX: number | undefined,
  deltaY: number | undefined,
): { readonly direction: "up" | "down" | "left" | "right"; readonly amount: number } {
  const dx = deltaX ?? 0;
  const dy = deltaY ?? 0;
  const vertical = Math.abs(dy) >= Math.abs(dx);
  const direction = vertical ? (dy < 0 ? "up" : "down") : dx < 0 ? "left" : "right";
  const rawMagnitude = vertical ? Math.abs(dy) : Math.abs(dx);
  const amount =
    rawMagnitude === 0
      ? 3
      : rawMagnitude <= 20
        ? Math.max(1, Math.round(rawMagnitude))
        : Math.max(1, Math.min(20, Math.round(rawMagnitude / 40)));
  return { direction, amount };
}

function optionalCoordProps(
  input: Pick<DriverActRequest, "captureId" | "coordinateSpace">,
): Record<string, unknown> {
  return {
    ...(input.captureId !== undefined ? { capture_id: input.captureId } : {}),
    ...(input.coordinateSpace !== undefined
      ? {
          coordinate_space: {
            width: input.coordinateSpace.width,
            height: input.coordinateSpace.height,
          },
        }
      : {}),
  };
}

function buildActionCall(input: DriverActRequest): {
  readonly toolName: string;
  readonly args: Record<string, unknown>;
  readonly summary: string;
} {
  const isDesktop = input.window === null;
  const target = buildTargetParam(input.window);
  const appLabel = input.window?.appName ?? "desktop";
  // Desktop-scoped actions use the real pointer and reject delivery_mode="background".
  const effectiveDeliveryMode: ComputerDeliveryMode = isDesktop ? "foreground" : input.deliveryMode;
  const baseArgs: Record<string, unknown> = {
    target,
    ...(isDesktop ? { scope: "desktop" } : {}),
    delivery_mode: effectiveDeliveryMode,
    session: input.sessionLabel,
    ...optionalCoordProps(input),
  };

  switch (input.action) {
    case "click": {
      const where = input.elementToken
        ? `element ${input.elementToken}`
        : `(${input.x ?? 0}, ${input.y ?? 0})`;
      return {
        toolName: "click",
        args: {
          ...baseArgs,
          ...(input.elementToken ? { element_token: input.elementToken } : {}),
          ...(input.x !== undefined && input.y !== undefined ? { x: input.x, y: input.y } : {}),
        },
        summary: `click ${where} in ${appLabel}`,
      };
    }
    case "double_click":
    case "right_click": {
      const where = input.elementToken
        ? `element ${input.elementToken}`
        : `(${input.x ?? 0}, ${input.y ?? 0})`;
      return {
        toolName: "click",
        args: {
          ...baseArgs,
          ...(input.action === "double_click" ? { count: 2 } : { button: "right" }),
          ...(input.elementToken ? { element_token: input.elementToken } : {}),
          ...(input.x !== undefined && input.y !== undefined ? { x: input.x, y: input.y } : {}),
        },
        summary: `${input.action.replace("_", " ")} ${where} in ${appLabel}`,
      };
    }
    case "move": {
      return {
        toolName: "hover",
        args: {
          ...baseArgs,
          x: input.x ?? 0,
          y: input.y ?? 0,
        },
        summary: `move cursor to (${input.x ?? 0}, ${input.y ?? 0}) in ${appLabel}`,
      };
    }
    case "drag": {
      return {
        toolName: "drag",
        args: {
          ...baseArgs,
          from_x: input.x,
          from_y: input.y,
          to_x: input.toX,
          to_y: input.toY,
        },
        summary: `drag from (${input.x ?? 0}, ${input.y ?? 0}) to (${input.toX ?? 0}, ${input.toY ?? 0}) in ${appLabel}`,
      };
    }
    case "scroll": {
      const { direction, amount } = resolveScrollDirectionAndAmount(input.deltaX, input.deltaY);
      return {
        toolName: "scroll",
        args: {
          ...baseArgs,
          direction,
          amount,
          ...(input.elementToken ? { element_token: input.elementToken } : {}),
          ...(input.x !== undefined && input.y !== undefined ? { x: input.x, y: input.y } : {}),
        },
        summary: `scroll ${direction} (${amount}) in ${appLabel}`,
      };
    }
    case "type": {
      return {
        toolName: "type_text",
        args: {
          ...baseArgs,
          text: input.text ?? "",
          ...(input.elementToken ? { element_token: input.elementToken } : {}),
          ...(input.x !== undefined && input.y !== undefined ? { x: input.x, y: input.y } : {}),
        },
        summary: input.redactText
          ? `type redacted secret in ${appLabel}`
          : `type text (${(input.text ?? "").length} chars) in ${appLabel}`,
      };
    }
    case "press": {
      return {
        toolName: "press_key",
        args: {
          ...baseArgs,
          key: input.key ?? "",
          ...(input.elementToken ? { element_token: input.elementToken } : {}),
          ...(input.x !== undefined && input.y !== undefined ? { x: input.x, y: input.y } : {}),
        },
        summary: `press key ${input.key ?? ""} in ${appLabel}`,
      };
    }
    case "hotkey": {
      const keys = [...(input.keys ?? [])];
      const primaryKey = keys[keys.length - 1] ?? "";
      const modifiers = keys.slice(0, -1);
      return {
        toolName: "press_key",
        args: {
          ...baseArgs,
          key: primaryKey,
          ...(modifiers.length > 0 ? { modifiers } : {}),
          ...(input.elementToken ? { element_token: input.elementToken } : {}),
          ...(input.x !== undefined && input.y !== undefined ? { x: input.x, y: input.y } : {}),
        },
        summary: `press hotkey ${keys.join("+")} in ${appLabel}`,
      };
    }
  }
}

const CUA_DRIVER_MCP_ENV: Readonly<Record<string, string>> = {
  CUA_DRIVER_PERMISSION_MODE: "standard",
  CUA_DRIVER_RS_UPDATE_CHECK: "0",
  CUA_DRIVER_RS_TELEMETRY_ENABLED: "0",
};

const END_SESSION_TIMEOUT = Duration.seconds(5);

interface ActiveDriverSession {
  readonly session: UpstreamMcpSession;
  readonly scope: Scope.Closeable;
  readonly binaryPath: string;
}

type DriverSessionState =
  | { readonly _tag: "Idle" }
  | {
      readonly _tag: "Connecting";
      readonly binaryPath: string;
      readonly scope: Scope.Closeable;
      readonly ready: Deferred.Deferred<ActiveDriverSession, ComputerAutomationDriverError>;
    }
  | {
      readonly _tag: "Ready";
      readonly active: ActiveDriverSession;
    };

type EnsureSessionDecision =
  | { readonly _tag: "Reuse"; readonly active: ActiveDriverSession }
  | {
      readonly _tag: "Await";
      readonly ready: Deferred.Deferred<ActiveDriverSession, ComputerAutomationDriverError>;
    }
  | {
      readonly _tag: "Connect";
      readonly previousScope: Scope.Closeable | null;
      readonly previousReady: Deferred.Deferred<
        ActiveDriverSession,
        ComputerAutomationDriverError
      > | null;
    };

const IDLE_DRIVER_SESSION_STATE: DriverSessionState = { _tag: "Idle" };

const make = Effect.fn("CuaDriverAdapter.make")(function* () {
  const runtime = yield* ComputerRuntimeService.ComputerRuntimeService;
  const hostPlatform = yield* HostProcess.Platform;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const stateRef = yield* Ref.make<DriverSessionState>({ _tag: "Idle" });

  // Lock-free shutdown: immediately tears down either a ready session or an in-flight
  // connecting subprocess without waiting for MCP initialize timeouts.
  const closeCurrentSession = Effect.fn("CuaDriverAdapter.closeCurrentSession")(function* () {
    const previous = yield* Ref.getAndSet(stateRef, { _tag: "Idle" });
    if (previous._tag === "Ready") {
      yield* Scope.close(previous.active.scope, Exit.void).pipe(Effect.ignore);
      return;
    }
    if (previous._tag === "Connecting") {
      yield* Deferred.fail(
        previous.ready,
        new ComputerAutomationDriverError({
          code: "execution_failed",
          detail: "cua-driver session was shut down.",
        }),
      ).pipe(Effect.ignore);
      yield* Scope.close(previous.scope, Exit.void).pipe(Effect.ignore);
    }
  });

  yield* Effect.addFinalizer(() => closeCurrentSession());

  const openSession = Effect.fn("CuaDriverAdapter.openSession")(function* (
    binaryPath: string,
    parentScope: Scope.Closeable,
  ): Effect.fn.Return<ActiveDriverSession, ComputerAutomationDriverError> {
    const attemptConnect = Effect.fn("CuaDriverAdapter.attemptConnect")(function* (
      args: ReadonlyArray<string>,
    ) {
      // Child scope links to parentScope so closeCurrentSession() kills an in-flight spawn immediately,
      // while a failed --direct attempt cleans up only its own child scope before falling back.
      const attemptScope = yield* Scope.fork(parentScope);
      const connected = yield* connectStdioUpstreamMcp({
        command: binaryPath,
        args,
        env: CUA_DRIVER_MCP_ENV,
        onClosed: () =>
          Ref.update(stateRef, (current) =>
            current._tag === "Ready" && current.active.scope === parentScope
              ? IDLE_DRIVER_SESSION_STATE
              : current,
          ),
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(Scope.Scope, attemptScope),
        Effect.tapError(() => Scope.close(attemptScope, Exit.void).pipe(Effect.ignore)),
      );
      return {
        session: connected,
        scope: parentScope,
        binaryPath,
      } satisfies ActiveDriverSession;
    });

    // `--direct --embedded` keeps the runtime inside this process so macOS TCC permissions
    // are attributed to the host app/terminal instead of proxying to a standalone CuaDriver.app.
    return yield* attemptConnect(["mcp", "--direct", "--embedded"]).pipe(
      Effect.catch((directError) =>
        Effect.gen(function* () {
          // If closeCurrentSession() already aborted this connection, do not fall back and respawn.
          const current = yield* Ref.get(stateRef);
          if (current._tag !== "Connecting" || current.scope !== parentScope) {
            return yield* new ComputerAutomationDriverError({
              code: "execution_failed",
              detail: "cua-driver session was shut down.",
            });
          }
          yield* Effect.logWarning(
            "cua-driver did not accept --direct --embedded flags; falling back to plain `mcp` mode",
            { reason: directError.message },
          );
          return yield* attemptConnect(["mcp"]).pipe(
            Effect.mapError(
              (cause) =>
                new ComputerAutomationDriverError({
                  code: "spawn_failed",
                  detail: `Failed to start cua-driver MCP server: ${cause.message}`,
                  cause,
                }),
            ),
          );
        }),
      ),
    );
  });

  const ensureSession = Effect.fn("CuaDriverAdapter.ensureSession")(function* () {
    const binary = yield* runtime.ensureBinary;
    const candidateScope = yield* Scope.make();
    const candidateReady = yield* Deferred.make<
      ActiveDriverSession,
      ComputerAutomationDriverError
    >();

    const decision = yield* Ref.modify<DriverSessionState, EnsureSessionDecision>(
      stateRef,
      (current) => {
        if (current._tag === "Ready" && current.active.binaryPath === binary.path) {
          return [{ _tag: "Reuse", active: current.active }, current];
        }
        if (current._tag === "Connecting" && current.binaryPath === binary.path) {
          return [{ _tag: "Await", ready: current.ready }, current];
        }
        const previousScope =
          current._tag === "Ready"
            ? current.active.scope
            : current._tag === "Connecting"
              ? current.scope
              : null;
        const previousReady = current._tag === "Connecting" ? current.ready : null;
        return [
          { _tag: "Connect", previousScope, previousReady },
          {
            _tag: "Connecting",
            binaryPath: binary.path,
            scope: candidateScope,
            ready: candidateReady,
          },
        ];
      },
    );

    if (decision._tag === "Reuse") {
      yield* Scope.close(candidateScope, Exit.void).pipe(Effect.ignore);
      return decision.active;
    }

    if (decision._tag === "Await") {
      yield* Scope.close(candidateScope, Exit.void).pipe(Effect.ignore);
      return yield* Deferred.await(decision.ready);
    }

    if (decision.previousReady !== null) {
      yield* Deferred.fail(
        decision.previousReady,
        new ComputerAutomationDriverError({
          code: "execution_failed",
          detail: "cua-driver session was replaced by an updated driver binary.",
        }),
      ).pipe(Effect.ignore);
    }
    if (decision.previousScope !== null) {
      yield* Scope.close(decision.previousScope, Exit.void).pipe(Effect.ignore);
    }

    const result = yield* openSession(binary.path, candidateScope).pipe(
      Effect.onInterrupt(() =>
        Ref.update(stateRef, (current) =>
          current._tag === "Connecting" && current.scope === candidateScope
            ? IDLE_DRIVER_SESSION_STATE
            : current,
        ).pipe(
          Effect.andThen(
            Deferred.fail(
              candidateReady,
              new ComputerAutomationDriverError({
                code: "execution_failed",
                detail: "cua-driver startup was interrupted.",
              }),
            ).pipe(Effect.ignore),
          ),
          Effect.andThen(Scope.close(candidateScope, Exit.void).pipe(Effect.ignore)),
        ),
      ),
      Effect.result,
    );

    if (result._tag === "Failure") {
      yield* Ref.update(stateRef, (current) =>
        current._tag === "Connecting" && current.scope === candidateScope
          ? IDLE_DRIVER_SESSION_STATE
          : current,
      );
      yield* Deferred.fail(candidateReady, result.failure).pipe(Effect.ignore);
      yield* Scope.close(candidateScope, Exit.void).pipe(Effect.ignore);
      return yield* result.failure;
    }

    const active = result.success;
    const committed = yield* Ref.modify<DriverSessionState, boolean>(stateRef, (current) => {
      if (current._tag === "Connecting" && current.scope === candidateScope) {
        return [true, { _tag: "Ready", active }];
      }
      return [false, current];
    });

    if (!committed) {
      const shutdownError = new ComputerAutomationDriverError({
        code: "execution_failed",
        detail: "cua-driver session was shut down during startup.",
      });
      yield* Deferred.fail(candidateReady, shutdownError).pipe(Effect.ignore);
      yield* Scope.close(candidateScope, Exit.void).pipe(Effect.ignore);
      return yield* shutdownError;
    }

    yield* Deferred.succeed(candidateReady, active).pipe(Effect.ignore);
    return active;
  });

  const callDriverTool = Effect.fn("CuaDriverAdapter.callDriverTool")(function* (
    toolName: string,
    args: Readonly<Record<string, unknown>>,
    options?: { readonly timeoutMs?: number | undefined },
  ) {
    const active = yield* ensureSession();
    const rawResult = yield* active.session
      .callTool(
        toolName,
        args,
        options?.timeoutMs !== undefined
          ? { timeout: Duration.millis(options.timeoutMs) }
          : undefined,
      )
      .pipe(
        Effect.tapError((cause) =>
          cause._tag === "PluginError" && /exited unexpectedly|closed/iu.test(cause.message)
            ? Ref.update(stateRef, (current) =>
                current._tag === "Ready" && current.active.session === active.session
                  ? IDLE_DRIVER_SESSION_STATE
                  : current,
              )
            : Effect.void,
        ),
        Effect.mapError(
          (cause) =>
            new ComputerAutomationDriverError({
              code: /timed out/iu.test(cause.message) ? "timeout" : "protocol_error",
              detail: appendUnknownToolUpgradeHint(cause.message),
              cause,
            }),
        ),
      );
    return yield* assertToolSucceeded(toolName, rawResult);
  });

  const listWindows: CuaDriverAdapter["Service"]["listWindows"] = Effect.fn(
    "CuaDriverAdapter.listWindows",
  )(function* (input) {
    const result = yield* callDriverTool(
      "list_windows",
      input?.pid !== undefined ? { pid: input.pid } : {},
    );
    const payload = parseJsonPayload(result);
    const rawList = Array.isArray(payload)
      ? payload
      : isRecord(payload) && Array.isArray(payload.windows)
        ? payload.windows
        : [];
    return parseDriverWindowList(rawList);
  });

  const getWindowState: CuaDriverAdapter["Service"]["getWindowState"] = Effect.fn(
    "CuaDriverAdapter.getWindowState",
  )(function* (input) {
    const hasWindowTarget = input.windowId !== undefined && input.pid !== undefined;
    const toolName = hasWindowTarget ? "get_window_state" : "get_desktop_state";
    const optionalCaptureArgs: Record<string, unknown> = {
      ...(input.sessionLabel ? { session: input.sessionLabel } : {}),
      ...(input.region !== undefined
        ? {
            region: {
              x: input.region.x,
              y: input.region.y,
              width: input.region.width,
              height: input.region.height,
            },
          }
        : {}),
      ...(input.captureId !== undefined ? { capture_id: input.captureId } : {}),
      ...(input.coordinateSpace !== undefined
        ? {
            coordinate_space: {
              width: input.coordinateSpace.width,
              height: input.coordinateSpace.height,
            },
          }
        : {}),
    };
    const args: Record<string, unknown> = hasWindowTarget
      ? {
          pid: input.pid,
          window_id: parseDriverWindowId(input.windowId!),
          include_screenshot: input.includeScreenshot,
          ...(input.includeScreenshot ? { screenshot_format: "png" } : {}),
          ...(input.query ? { query: input.query } : {}),
          ...(input.maxElements !== undefined ? { max_elements: input.maxElements } : {}),
          ...(input.since ? { since: input.since } : {}),
          ...optionalCaptureArgs,
        }
      : {
          screenshot_format: "png",
          ...optionalCaptureArgs,
        };
    const result = yield* callDriverTool(toolName, args);
    const payload = parseJsonPayload(result);
    const parsedWindow =
      isRecord(payload) && isRecord(payload.window)
        ? parseDriverWindowInfo(payload.window)
        : parseDriverWindowInfo(payload);
    const snapshotId = isRecord(payload)
      ? (readString(payload, ["snapshot_id", "snapshotId"]) ?? null)
      : null;
    const captureId = isRecord(payload)
      ? (readString(payload, ["capture_id", "captureId"]) ?? null)
      : null;
    const sinceStatus = isRecord(payload)
      ? (readString(payload, ["since_status", "sinceStatus"]) ?? null)
      : null;
    const treeFromPayload = isRecord(payload)
      ? readString(payload, [
          "tree_markdown",
          "accessibility_tree",
          "accessibilityTree",
          "tree",
          "markdown",
        ])
      : undefined;
    const accessibilityTree = treeFromPayload ?? extractTextBlocks(result);
    const screenshot = input.includeScreenshot ? extractImageBlock(result) : undefined;
    return {
      window: parsedWindow,
      snapshotId,
      captureId,
      sinceStatus,
      accessibilityTree,
      ...(screenshot ? { screenshot } : {}),
    };
  });

  const act: CuaDriverAdapter["Service"]["act"] = Effect.fn("CuaDriverAdapter.act")(
    function* (input) {
      const call = buildActionCall(input);
      const raw = yield* callDriverTool(call.toolName, call.args, {
        timeoutMs: input.timeoutMs,
      });
      const feedback = extractActionFeedback(raw);
      return {
        summary: call.summary,
        ...feedback,
      };
    },
  );

  const runSteps: CuaDriverAdapter["Service"]["runSteps"] = Effect.fn("CuaDriverAdapter.runSteps")(
    function* (input) {
      const appLabel = input.window?.appName ?? "desktop";
      if (input.window === null) {
        let completedSteps = 0;
        let lastNote: string | undefined;
        for (const step of input.steps) {
          const outcome = yield* act(step);
          completedSteps += 1;
          if (outcome.note) lastNote = outcome.note;
          if (input.delayMs && input.delayMs > 0 && completedSteps < input.steps.length) {
            yield* Effect.sleep(Duration.millis(input.delayMs));
          }
        }
        return {
          completedSteps,
          summary: `ran ${completedSteps} actions in ${appLabel}`,
          ...(lastNote ? { note: lastNote } : {}),
        };
      }

      const mapped = input.steps.map((step) => buildActionCall(step));
      const raw = yield* callDriverTool(
        "run_steps",
        {
          pid: input.window.pid,
          window_id: parseDriverWindowId(input.window.windowId),
          delivery_mode: input.deliveryMode,
          ...(input.foregroundFallback !== undefined
            ? { foreground_fallback: input.foregroundFallback }
            : {}),
          ...(input.delayMs !== undefined ? { delay_ms: input.delayMs } : {}),
          session: input.sessionLabel,
          steps: mapped.map((item) => ({
            tool: item.toolName,
            args: item.args,
          })),
          ...(input.observe ? { observe: {} } : {}),
        },
        { timeoutMs: input.timeoutMs },
      );

      const payload = parseJsonPayload(raw);
      const completedSteps = isRecord(payload)
        ? (readNumber(payload, ["completed_steps", "completedSteps", "steps_completed"]) ??
          (Array.isArray(payload.results) ? payload.results.length : input.steps.length))
        : input.steps.length;
      const obsNode = isRecord(payload)
        ? isRecord(payload.observation)
          ? payload.observation
          : isRecord(payload.window_state)
            ? payload.window_state
            : isRecord(payload.observe)
              ? payload.observe
              : payload
        : undefined;
      const obsTree = obsNode
        ? readString(obsNode, [
            "tree_markdown",
            "accessibility_tree",
            "accessibilityTree",
            "diff",
            "tree",
            "markdown",
          ])
        : undefined;
      const obsSnapshotId = obsNode
        ? (readString(obsNode, ["snapshot_id", "snapshotId"]) ?? null)
        : null;
      const feedback = extractActionFeedback(raw);
      return {
        completedSteps,
        summary: `ran ${completedSteps} actions in ${appLabel}`,
        ...(obsTree !== undefined
          ? {
              observation: {
                snapshotId: obsSnapshotId,
                accessibilityTree: obsTree,
              },
            }
          : {}),
        ...(feedback.note ? { note: feedback.note } : {}),
      };
    },
  );

  const findMatchingWindow = Effect.fn("CuaDriverAdapter.findMatchingWindow")(function* (
    input: DriverAppRequest,
  ) {
    const windows = yield* listWindows(input.pid !== undefined ? { pid: input.pid } : undefined);
    if (input.windowId !== undefined) {
      const byWindowId = windows.find(
        (win) =>
          win.windowId === input.windowId && (input.pid === undefined || win.pid === input.pid),
      );
      if (byWindowId !== undefined) return byWindowId;
    }
    if (input.pid !== undefined) {
      const byPid = windows.find((win) => win.pid === input.pid);
      if (byPid !== undefined) return byPid;
    }
    const bundleNeedle = input.bundleId?.trim().toLowerCase();
    const appNeedle = input.appName?.trim().toLowerCase();
    const normalizedKey = normalizeAppIdentityKey({
      bundleId: input.bundleId,
      appName: input.appName,
    });
    return (
      windows.find((win) => {
        if (bundleNeedle && win.bundleId?.toLowerCase() === bundleNeedle) return true;
        if (normalizedKey !== "unknown" && win.appKey === normalizedKey) return true;
        if (appNeedle && win.appName.toLowerCase().includes(appNeedle)) return true;
        return false;
      }) ?? null
    );
  });

  const manageApp: CuaDriverAdapter["Service"]["manageApp"] = Effect.fn(
    "CuaDriverAdapter.manageApp",
  )(function* (input) {
    const appName = input.appName ?? input.bundleId ?? "Application";
    const appKey = normalizeAppIdentityKey({
      bundleId: input.bundleId,
      appName: input.appName,
    });

    if (input.action === "launch") {
      yield* callDriverTool("launch_app", {
        ...(input.bundleId ? { bundle_id: input.bundleId } : {}),
        ...(input.appName ? { name: input.appName } : {}),
        ...(input.sessionLabel ? { session: input.sessionLabel } : {}),
      });
      return { appName, appKey };
    }

    const directWindow: ComputerWindowInfo | null =
      input.pid !== undefined && input.windowId !== undefined
        ? {
            windowId: input.windowId,
            pid: input.pid,
            appName,
            appKey,
            bundleId: input.bundleId ?? null,
            title: "",
          }
        : null;
    const resolvedWindow = directWindow ?? (yield* findMatchingWindow(input));
    const resolvedPid = input.pid ?? resolvedWindow?.pid;
    const resolvedWindowId = input.windowId ?? resolvedWindow?.windowId;

    if (input.action === "focus") {
      if (resolvedPid === undefined) {
        return yield* new ComputerAutomationDriverError({
          code: "execution_failed",
          detail: `Could not find a running window for ${appName} to focus. Call computer_list_windows or launch the app first.`,
        });
      }
      yield* callDriverTool("bring_to_front", {
        pid: resolvedPid,
        ...(resolvedWindowId !== undefined
          ? { window_id: parseDriverWindowId(resolvedWindowId) }
          : {}),
        ...(input.sessionLabel ? { session: input.sessionLabel } : {}),
      });
      return {
        appName: resolvedWindow?.appName ?? appName,
        appKey: resolvedWindow?.appKey ?? appKey,
      };
    }

    if (input.action === "hide") {
      if (hostPlatform !== "darwin" || resolvedWindow === null) {
        return yield* new ComputerAutomationDriverError({
          code: "execution_failed",
          detail: `Cannot hide ${appName}: cua-driver does not expose a standalone hide_app tool${hostPlatform === "darwin" ? " and no open window was found for Cmd+H" : " on this platform"}.`,
        });
      }
      yield* callDriverTool("press_key", {
        target: buildTargetParam(resolvedWindow),
        delivery_mode: "foreground",
        key: "h",
        modifiers: ["cmd"],
        ...(input.sessionLabel ? { session: input.sessionLabel } : {}),
      });
      return { appName: resolvedWindow.appName, appKey: resolvedWindow.appKey };
    }

    // Cooperative quit via standard shortcut when a window is open (works for any app and preserves
    // unsaved-state prompts); fall back to kill_app only when a pid has no window.
    if (resolvedWindow !== null) {
      yield* callDriverTool("press_key", {
        target: buildTargetParam(resolvedWindow),
        delivery_mode: "foreground",
        key: hostPlatform === "darwin" ? "q" : "f4",
        modifiers: [hostPlatform === "darwin" ? "cmd" : "alt"],
        ...(input.sessionLabel ? { session: input.sessionLabel } : {}),
      });
      return { appName: resolvedWindow.appName, appKey: resolvedWindow.appKey };
    }
    if (resolvedPid === undefined) {
      return yield* new ComputerAutomationDriverError({
        code: "execution_failed",
        detail: `Could not find a running process or window for ${appName} to quit.`,
      });
    }
    yield* callDriverTool("kill_app", {
      pid: resolvedPid,
      ...(input.sessionLabel ? { session: input.sessionLabel } : {}),
    });
    return { appName, appKey };
  });

  // Best-effort cleanup of per-session cursor overlay / lifecycle hooks on an already-running
  // driver subprocess. Never cold-spawns cua-driver just to end a session.
  const endSession: CuaDriverAdapter["Service"]["endSession"] = Effect.fn(
    "CuaDriverAdapter.endSession",
  )(function* (sessionLabel) {
    const current = yield* Ref.get(stateRef);
    if (current._tag !== "Ready") return;
    yield* current.active.session
      .callTool("end_session", { session: sessionLabel }, { timeout: END_SESSION_TIMEOUT })
      .pipe(Effect.ignore);
  });

  return CuaDriverAdapter.of({
    listWindows,
    getWindowState,
    act,
    runSteps,
    manageApp,
    endSession,
    shutdown: closeCurrentSession(),
  });
});

export const layer = Layer.effect(CuaDriverAdapter, make());
