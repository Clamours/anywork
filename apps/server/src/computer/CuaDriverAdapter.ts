import {
  type ComputerActAction,
  type ComputerAppAction,
  type ComputerDeliveryMode,
  ComputerAutomationDriverError,
  type ComputerUseSettings,
  type ComputerWindowInfo,
  DEFAULT_SERVER_SETTINGS,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SynchronizedRef from "effect/SynchronizedRef";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import {
  connectStdioUpstreamMcp,
  type UpstreamCallToolResult,
  type UpstreamMcpSession,
} from "../plugins/McpUpstreamClient.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ComputerRuntimeService from "./ComputerRuntimeService.ts";
import { buildBoundedCapabilityManifestYaml, normalizeAppIdentityKey } from "./sensitiveApps.ts";

export interface DriverWindowState {
  readonly window: ComputerWindowInfo | null;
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
  readonly sessionLabel: string;
}

export interface DriverAppRequest {
  readonly action: ComputerAppAction;
  readonly appName?: string | undefined;
  readonly bundleId?: string | undefined;
  readonly windowId?: string | undefined;
  readonly pid?: number | undefined;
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
    }) => Effect.Effect<DriverWindowState, ComputerAutomationDriverError>;
    readonly act: (
      input: DriverActRequest,
    ) => Effect.Effect<{ readonly summary: string }, ComputerAutomationDriverError>;
    readonly manageApp: (
      input: DriverAppRequest,
    ) => Effect.Effect<
      { readonly appName: string; readonly appKey: string },
      ComputerAutomationDriverError
    >;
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

function parseDriverWindowInfo(raw: unknown): ComputerWindowInfo | null {
  if (!isRecord(raw)) return null;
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
  const appKey = normalizeAppIdentityKey({ bundleId, appName, executablePath });
  return {
    windowId,
    pid: Math.trunc(pid),
    appName,
    appKey,
    bundleId,
    title,
    ...(bounds ? { bounds } : {}),
    ...(isFrontmost !== undefined ? { isFrontmost } : {}),
    ...(isMinimized !== undefined ? { isMinimized } : {}),
  };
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

function assertToolSucceeded(
  toolName: string,
  result: UpstreamCallToolResult,
): Effect.Effect<UpstreamCallToolResult, ComputerAutomationDriverError> {
  if (result.isError !== true) return Effect.succeed(result);
  const message = extractTextBlocks(result) || `cua-driver tool '${toolName}' returned an error.`;
  const permissionDenied =
    /permission|accessibility|screen recording|tcc|denied|not trusted/iu.test(message);
  return Effect.fail(
    new ComputerAutomationDriverError({
      code: permissionDenied ? "permission_denied" : "execution_failed",
      detail: message,
    }),
  );
}

function buildTargetParam(window: ComputerWindowInfo | null): Record<string, unknown> {
  if (window) {
    return {
      kind: "window",
      pid: window.pid,
      window_id: /^\d+$/u.test(window.windowId) ? Number(window.windowId) : window.windowId,
    };
  }
  return { kind: "desktop", display_id: "primary" };
}

function buildActionCall(input: DriverActRequest): {
  readonly toolName: string;
  readonly args: Record<string, unknown>;
  readonly summary: string;
} {
  const target = buildTargetParam(input.window);
  const appLabel = input.window?.appName ?? "desktop";
  const baseArgs: Record<string, unknown> = {
    target,
    delivery_mode: input.deliveryMode,
    session: input.sessionLabel,
  };

  switch (input.action) {
    case "click":
    case "double_click":
    case "right_click": {
      const toolName =
        input.action === "double_click"
          ? "double_click"
          : input.action === "right_click"
            ? "right_click"
            : "click";
      const args: Record<string, unknown> = {
        ...baseArgs,
        ...(input.elementToken ? { element_token: input.elementToken } : {}),
        ...(input.x !== undefined && input.y !== undefined ? { x: input.x, y: input.y } : {}),
      };
      const where = input.elementToken
        ? `element ${input.elementToken}`
        : `(${input.x ?? 0}, ${input.y ?? 0})`;
      return {
        toolName,
        args,
        summary: `${input.action.replace("_", " ")} ${where} in ${appLabel}`,
      };
    }
    case "move": {
      return {
        toolName: "move_cursor",
        args: {
          ...baseArgs,
          ...(input.elementToken ? { element_token: input.elementToken } : {}),
          ...(input.x !== undefined && input.y !== undefined ? { x: input.x, y: input.y } : {}),
        },
        summary: `move cursor in ${appLabel}`,
      };
    }
    case "drag": {
      return {
        toolName: "drag",
        args: {
          ...baseArgs,
          x: input.x,
          y: input.y,
          to_x: input.toX,
          to_y: input.toY,
        },
        summary: `drag from (${input.x ?? 0}, ${input.y ?? 0}) to (${input.toX ?? 0}, ${input.toY ?? 0}) in ${appLabel}`,
      };
    }
    case "scroll": {
      return {
        toolName: "scroll",
        args: {
          ...baseArgs,
          ...(input.elementToken ? { element_token: input.elementToken } : {}),
          ...(input.x !== undefined && input.y !== undefined ? { x: input.x, y: input.y } : {}),
          delta_x: input.deltaX ?? 0,
          delta_y: input.deltaY ?? 0,
        },
        summary: `scroll (${input.deltaX ?? 0}, ${input.deltaY ?? 0}) in ${appLabel}`,
      };
    }
    case "type": {
      return {
        toolName: "type_text",
        args: {
          ...baseArgs,
          text: input.text ?? "",
          ...(input.elementToken ? { element_token: input.elementToken } : {}),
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
        },
        summary: `press key ${input.key ?? ""} in ${appLabel}`,
      };
    }
    case "hotkey": {
      return {
        toolName: "hotkey",
        args: {
          ...baseArgs,
          keys: [...(input.keys ?? [])],
        },
        summary: `press hotkey ${(input.keys ?? []).join("+")} in ${appLabel}`,
      };
    }
  }
}

interface ActiveDriverSession {
  readonly session: UpstreamMcpSession;
  readonly scope: Scope.Closeable;
  readonly binaryPath: string;
  readonly manifestYaml: string;
}

const make = Effect.fn("CuaDriverAdapter.make")(function* () {
  const runtime = yield* ComputerRuntimeService.ComputerRuntimeService;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hostPlatform = yield* HostProcess.Platform;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const sessionRef = yield* SynchronizedRef.make<ActiveDriverSession | null>(null);

  const closeCurrentSession = Effect.fn("CuaDriverAdapter.closeCurrentSession")(function* () {
    const existing = yield* SynchronizedRef.getAndSet(sessionRef, null);
    if (existing !== null) {
      yield* Scope.close(existing.scope, Exit.void).pipe(Effect.ignore);
    }
  });

  yield* Effect.addFinalizer(() => closeCurrentSession());

  const writeCapabilityManifest = Effect.fn("CuaDriverAdapter.writeCapabilityManifest")(function* (
    settings: ComputerUseSettings,
  ) {
    const yaml = buildBoundedCapabilityManifestYaml(settings);
    const manifestDir = path.join(serverConfig.stateDir, "computer");
    const manifestPath = path.join(manifestDir, "capability-manifest.yaml");
    yield* fileSystem.makeDirectory(manifestDir, { recursive: true }).pipe(
      Effect.andThen(
        writeFileStringAtomically({ filePath: manifestPath, contents: yaml }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.provideService(HostProcess.Platform, hostPlatform),
        ),
      ),
      Effect.mapError(
        (cause) =>
          new ComputerAutomationDriverError({
            code: "spawn_failed",
            detail: "Failed to write Computer Use capability manifest.",
            cause,
          }),
      ),
    );
    return { manifestPath, manifestYaml: yaml };
  });

  const openSession = Effect.fn("CuaDriverAdapter.openSession")(function* (
    binaryPath: string,
    manifestPath: string,
    manifestYaml: string,
  ): Effect.fn.Return<ActiveDriverSession, ComputerAutomationDriverError> {
    const attemptConnect = Effect.fn("CuaDriverAdapter.attemptConnect")(function* (
      args: ReadonlyArray<string>,
    ) {
      const sessionScope = yield* Scope.make();
      const connected = yield* connectStdioUpstreamMcp({
        command: binaryPath,
        args,
        env: {},
        onClosed: () =>
          SynchronizedRef.update(sessionRef, (current) =>
            current?.scope === sessionScope ? null : current,
          ),
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(Scope.Scope, sessionScope),
        Effect.tapError(() => Scope.close(sessionScope, Exit.void).pipe(Effect.ignore)),
      );
      return {
        session: connected,
        scope: sessionScope,
        binaryPath,
        manifestYaml,
      } satisfies ActiveDriverSession;
    });

    return yield* attemptConnect([
      "mcp",
      "--permission-mode",
      "bounded",
      "--capability-manifest",
      manifestPath,
    ]).pipe(
      Effect.catch((boundedError) =>
        Effect.logWarning(
          "cua-driver did not accept bounded manifest flags; falling back to broker-enforced stdio mode",
          { reason: boundedError.message },
        ).pipe(
          Effect.andThen(attemptConnect(["mcp"])),
          Effect.mapError(
            (cause) =>
              new ComputerAutomationDriverError({
                code: "spawn_failed",
                detail: `Failed to start cua-driver MCP server: ${cause.message}`,
                cause,
              }),
          ),
        ),
      ),
    );
  });

  const ensureSession = Effect.fn("CuaDriverAdapter.ensureSession")(function* () {
    const binary = yield* runtime.resolveBinary;
    if (binary.source === "missing" || binary.path === null) {
      return yield* new ComputerAutomationDriverError({
        code: "binary_missing",
        detail:
          "Bundled cua-driver binary was not found. Use AnyWork Desktop or install cua-driver on PATH.",
      });
    }
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.orElseSucceed(() => DEFAULT_SERVER_SETTINGS),
    );
    const { manifestPath, manifestYaml } = yield* writeCapabilityManifest(settings.computerUse);

    return yield* SynchronizedRef.modifyEffect(sessionRef, (current) => {
      if (
        current !== null &&
        current.binaryPath === binary.path &&
        current.manifestYaml === manifestYaml
      ) {
        return Effect.succeed([current.session, current] as const);
      }
      return Effect.gen(function* () {
        if (current !== null) {
          yield* Scope.close(current.scope, Exit.void).pipe(Effect.ignore);
        }
        const opened = yield* openSession(binary.path!, manifestPath, manifestYaml);
        return [opened.session, opened] as const;
      });
    });
  });

  const callDriverTool = Effect.fn("CuaDriverAdapter.callDriverTool")(function* (
    toolName: string,
    args: Readonly<Record<string, unknown>>,
  ) {
    const session = yield* ensureSession();
    const rawResult = yield* session.callTool(toolName, args).pipe(
      Effect.mapError(
        (cause) =>
          new ComputerAutomationDriverError({
            code: /timed out/iu.test(cause.message) ? "timeout" : "protocol_error",
            detail: cause.message,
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
    const windows: Array<ComputerWindowInfo> = [];
    for (const entry of rawList) {
      const parsed = parseDriverWindowInfo(entry);
      if (parsed !== null) windows.push(parsed);
    }
    return windows;
  });

  const getWindowState: CuaDriverAdapter["Service"]["getWindowState"] = Effect.fn(
    "CuaDriverAdapter.getWindowState",
  )(function* (input) {
    const hasWindowTarget = input.windowId !== undefined && input.pid !== undefined;
    const toolName = hasWindowTarget ? "get_window_state" : "screenshot";
    const args: Record<string, unknown> = hasWindowTarget
      ? {
          pid: input.pid,
          window_id: /^\d+$/u.test(input.windowId!) ? Number(input.windowId) : input.windowId,
          include_screenshot: input.includeScreenshot,
          ...(input.query ? { query: input.query } : {}),
          ...(input.maxElements !== undefined ? { max_elements: input.maxElements } : {}),
        }
      : {
          include_screenshot: input.includeScreenshot,
        };
    const result = yield* callDriverTool(toolName, args);
    const payload = parseJsonPayload(result);
    const parsedWindow =
      isRecord(payload) && isRecord(payload.window)
        ? parseDriverWindowInfo(payload.window)
        : parseDriverWindowInfo(payload);
    const treeFromPayload = isRecord(payload)
      ? readString(payload, ["accessibility_tree", "accessibilityTree", "tree", "markdown"])
      : undefined;
    const accessibilityTree = treeFromPayload ?? extractTextBlocks(result);
    const screenshot = input.includeScreenshot ? extractImageBlock(result) : undefined;
    return {
      window: parsedWindow,
      accessibilityTree,
      ...(screenshot ? { screenshot } : {}),
    };
  });

  const act: CuaDriverAdapter["Service"]["act"] = Effect.fn("CuaDriverAdapter.act")(
    function* (input) {
      const call = buildActionCall(input);
      yield* callDriverTool(call.toolName, call.args);
      return { summary: call.summary };
    },
  );

  const manageApp: CuaDriverAdapter["Service"]["manageApp"] = Effect.fn(
    "CuaDriverAdapter.manageApp",
  )(function* (input) {
    const toolName =
      input.action === "launch"
        ? "launch_app"
        : input.action === "focus"
          ? "focus_window"
          : input.action === "hide"
            ? "hide_app"
            : "quit_app";
    const args: Record<string, unknown> = {
      ...(input.appName ? { app_name: input.appName, name: input.appName } : {}),
      ...(input.bundleId ? { bundle_id: input.bundleId } : {}),
      ...(input.pid !== undefined ? { pid: input.pid } : {}),
      ...(input.windowId
        ? {
            window_id: /^\d+$/u.test(input.windowId) ? Number(input.windowId) : input.windowId,
          }
        : {}),
    };
    yield* callDriverTool(toolName, args);
    const appName = input.appName ?? input.bundleId ?? "Application";
    const appKey = normalizeAppIdentityKey({
      bundleId: input.bundleId,
      appName: input.appName,
    });
    return { appName, appKey };
  });

  return CuaDriverAdapter.of({
    listWindows,
    getWindowState,
    act,
    manageApp,
    shutdown: closeCurrentSession(),
  });
});

export const layer = Layer.effect(CuaDriverAdapter, make());
