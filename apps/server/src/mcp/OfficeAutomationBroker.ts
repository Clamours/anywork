import * as NodeURL from "node:url";

import {
  defaultOfficeAutomationOperationsForHost,
  type EnvironmentId,
  OFFICE_AUTOMATION_DEFAULT_TIMEOUT_MS,
  OfficeAutomationApprovalRejectedError,
  type OfficeAutomationCancelReason,
  type OfficeAutomationClientId,
  OfficeAutomationConflictError,
  type OfficeAutomationConnectedHostSummary,
  type OfficeAutomationConnectionId,
  type OfficeAutomationDisconnectInput,
  type OfficeAutomationError,
  OfficeAutomationExecutionError,
  type OfficeAutomationHeartbeatInput,
  type OfficeAutomationHost,
  OfficeAutomationHostDisconnectedError,
  type OfficeAutomationHostState,
  OfficeAutomationMalformedResponseError,
  OfficeAutomationNoAvailableHostError,
  type OfficeAutomationOperation,
  OfficeAutomationPayloadTooLargeError,
  type OfficeAutomationRequest,
  type OfficeAutomationResponse,
  type OfficeAutomationStreamEvent,
  OfficeAutomationTimeoutError,
  OfficeAutomationUnsupportedOperationError,
  type OfficeDocumentId,
  type OfficeHostApp,
  type OfficeHostPlatform,
  OfficeSaveResult,
  type OfficeSelectionContext,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import type * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SynchronizedRef from "effect/SynchronizedRef";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectService from "../project/ProjectService.ts";
import type * as McpInvocationContext from "./McpInvocationContext.ts";

const HOST_RESPONSE_GRACE_MS = 1_000;
const HOST_HEARTBEAT_CHECK_INTERVAL_MS = 15_000;
const HOST_HEARTBEAT_TIMEOUT_MS = 45_000;

export interface OfficeAutomationInvokeInput {
  readonly scope: McpInvocationContext.McpThreadInvocationScope;
  readonly operation: OfficeAutomationOperation;
  readonly hostApp?: OfficeHostApp;
  readonly clientId?: OfficeAutomationClientId;
  readonly input: unknown;
  readonly requiresApproval?: boolean;
  readonly timeoutMs?: number;
  readonly onDispatched?: (info: {
    readonly requestId: string;
    readonly host: OfficeAutomationConnectedHostSummary;
  }) => Effect.Effect<void>;
}

export class OfficeAutomationBroker extends Context.Service<
  OfficeAutomationBroker,
  {
    readonly connect: (
      host: OfficeAutomationHost,
    ) => Effect.Effect<Stream.Stream<OfficeAutomationStreamEvent>>;
    readonly disconnectHost: (input: OfficeAutomationDisconnectInput) => Effect.Effect<void>;
    readonly heartbeat: (input: OfficeAutomationHeartbeatInput) => Effect.Effect<void>;
    readonly updateState: (state: OfficeAutomationHostState) => Effect.Effect<void>;
    readonly respond: (
      response: OfficeAutomationResponse,
    ) => Effect.Effect<void, OfficeAutomationError>;
    readonly listHosts: (
      environmentId?: EnvironmentId,
    ) => Effect.Effect<ReadonlyArray<OfficeAutomationConnectedHostSummary>>;
    readonly subscribeHosts: (
      environmentId?: EnvironmentId,
    ) => Effect.Effect<Stream.Stream<ReadonlyArray<OfficeAutomationConnectedHostSummary>>>;
    readonly getHost: (
      clientId: OfficeAutomationClientId,
    ) => Effect.Effect<OfficeAutomationConnectedHostSummary | null>;
    readonly resolveTargetHost: (input: {
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
      readonly hostApp?: OfficeHostApp;
      readonly clientId?: OfficeAutomationClientId;
    }) => Effect.Effect<OfficeAutomationConnectedHostSummary | null>;
    readonly promptContextForThread: (threadId: ThreadId) => Effect.Effect<string | null>;
    readonly invoke: <A = unknown>(
      request: OfficeAutomationInvokeInput,
    ) => Effect.Effect<A, OfficeAutomationError>;
    readonly saveHost: (input: {
      readonly environmentId: EnvironmentId;
      readonly clientId: OfficeAutomationClientId;
      readonly timeoutMs?: number;
    }) => Effect.Effect<OfficeSaveResult, OfficeAutomationError>;
  }
>()("t3/mcp/OfficeAutomationBroker") {}

interface ConnectedHost {
  readonly clientId: OfficeAutomationClientId;
  readonly connectionId: OfficeAutomationConnectionId;
  readonly environmentId: EnvironmentId;
  readonly hostApp: OfficeHostApp;
  readonly hostPlatform: OfficeHostPlatform;
  readonly hostVersion: string | null;
  readonly documentId: OfficeDocumentId | null;
  readonly documentTitle: string | null;
  readonly documentUrl: string | null;
  readonly matchedProjectId: ProjectId | null;
  readonly boundThreadId: ThreadId | null;
  readonly focused: boolean;
  readonly focusOrder: number;
  readonly shareSelection: boolean;
  readonly trackChangesDefault: boolean;
  readonly selection: OfficeSelectionContext | null;
  readonly supportedOperations: ReadonlySet<OfficeAutomationOperation>;
  readonly hostCapabilities: ReadonlyArray<string> | undefined;
  readonly connectedAt: string;
  readonly lastHeartbeatAtMs: number | null;
  readonly queue: Queue.Queue<OfficeAutomationStreamEvent, Cause.Done>;
}

interface HostSubscriber {
  readonly environmentId: EnvironmentId | undefined;
  readonly queue: Queue.Queue<ReadonlyArray<OfficeAutomationConnectedHostSummary>, Cause.Done>;
}

interface PendingRequest {
  readonly clientId: OfficeAutomationClientId;
  readonly connectionId: OfficeAutomationConnectionId;
  readonly operation: OfficeAutomationOperation;
  readonly queue: ConnectedHost["queue"];
  readonly deferred: Deferred.Deferred<unknown, OfficeAutomationError>;
}

interface BrokerState {
  readonly hosts: ReadonlyMap<OfficeAutomationClientId, ConnectedHost>;
  readonly pending: ReadonlyMap<string, PendingRequest>;
  readonly subscribers: ReadonlySet<HostSubscriber>;
  readonly requestSequence: number;
  readonly focusSequence: number;
}

type InvokeRegistration =
  | {
      readonly _tag: "error";
      readonly error: OfficeAutomationError;
    }
  | {
      readonly _tag: "ok";
      readonly requestId: string;
      readonly target: ConnectedHost;
    };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const readStringField = (value: unknown, key: string): string | undefined =>
  isRecord(value) && typeof value[key] === "string" ? value[key] : undefined;

const readNumberField = (value: unknown, key: string): number | undefined =>
  isRecord(value) && typeof value[key] === "number" && Number.isFinite(value[key])
    ? value[key]
    : undefined;

function toLocalFilePath(
  pathApi: Path.Path,
  documentUrl: string | null | undefined,
): string | null {
  if (!documentUrl) return null;
  const trimmed = documentUrl.trim();
  if (trimmed.length === 0) return null;
  if (/^file:\/\//i.test(trimmed)) {
    try {
      return pathApi.resolve(NodeURL.fileURLToPath(trimmed));
    } catch {
      return null;
    }
  }
  if (pathApi.isAbsolute(trimmed)) {
    return pathApi.resolve(trimmed);
  }
  return null;
}

function isPathContainedWithin(pathApi: Path.Path, targetPath: string, rootPath: string): boolean {
  const resolvedRoot = pathApi.resolve(rootPath);
  const resolvedTarget = pathApi.resolve(targetPath);
  const rel = pathApi.relative(resolvedRoot, resolvedTarget);
  return rel === "" || (!rel.startsWith("..") && !pathApi.isAbsolute(rel));
}

function toSummary(host: ConnectedHost): OfficeAutomationConnectedHostSummary {
  return {
    clientId: host.clientId,
    connectionId: host.connectionId,
    environmentId: host.environmentId,
    hostApp: host.hostApp,
    hostPlatform: host.hostPlatform,
    hostVersion: host.hostVersion,
    documentId: host.documentId,
    documentTitle: host.documentTitle,
    documentUrl: host.documentUrl,
    matchedProjectId: host.matchedProjectId,
    boundThreadId: host.boundThreadId,
    focused: host.focused,
    selection: host.selection,
    ...(host.hostApp === "word" ? { trackChangesDefault: host.trackChangesDefault } : {}),
    supportedOperations: [...host.supportedOperations],
    ...(host.hostCapabilities && host.hostCapabilities.length > 0
      ? { hostCapabilities: [...host.hostCapabilities] }
      : {}),
    connectedAt: host.connectedAt,
  };
}

function classifyRemoteError(
  operation: OfficeAutomationOperation,
  hostApp: OfficeHostApp,
  error: NonNullable<OfficeAutomationResponse["error"]>,
): OfficeAutomationError {
  switch (error._tag) {
    case "OfficeAutomationConflictError": {
      const address = readStringField(error.detail, "address");
      const expectedChecksum = readStringField(error.detail, "expectedChecksum");
      const actualChecksum = readStringField(error.detail, "actualChecksum");
      return new OfficeAutomationConflictError({
        operation,
        ...(address === undefined ? {} : { address }),
        ...(expectedChecksum === undefined ? {} : { expectedChecksum }),
        ...(actualChecksum === undefined ? {} : { actualChecksum }),
        detail: error.message,
      });
    }
    case "OfficeAutomationApprovalRejectedError":
      return new OfficeAutomationApprovalRejectedError({
        operation,
        ...(error.message.length > 0 ? { reason: error.message } : {}),
      });
    case "OfficeAutomationUnsupportedOperationError": {
      const detail = error.message.trim();
      return new OfficeAutomationUnsupportedOperationError({
        operation,
        hostApp,
        ...(detail.length > 0 ? { detail } : {}),
      });
    }
    case "OfficeAutomationPayloadTooLargeError":
      return new OfficeAutomationPayloadTooLargeError({
        operation,
        detail: error.message,
      });
    case "OfficeAutomationMalformedResponseError":
      return new OfficeAutomationMalformedResponseError({
        operation,
        detail: error.message,
      });
    case "OfficeAutomationTimeoutError":
      return new OfficeAutomationTimeoutError({
        operation,
        timeoutMs: Math.round(
          readNumberField(error.detail, "timeoutMs") ?? OFFICE_AUTOMATION_DEFAULT_TIMEOUT_MS,
        ),
      });
    default:
      return new OfficeAutomationExecutionError({
        operation,
        detail: error.message,
      });
  }
}

function snapshotHosts(
  hosts: ReadonlyMap<OfficeAutomationClientId, ConnectedHost>,
  environmentId?: EnvironmentId,
): ReadonlyArray<OfficeAutomationConnectedHostSummary> {
  return [...hosts.values()]
    .filter((host) => environmentId === undefined || host.environmentId === environmentId)
    .sort((a, b) => {
      if (a.focused !== b.focused) return a.focused ? -1 : 1;
      return b.focusOrder - a.focusOrder;
    })
    .map(toSummary);
}

function removeHostFromState(
  current: BrokerState,
  clientId: OfficeAutomationClientId,
  queue: ConnectedHost["queue"],
): {
  readonly state: BrokerState;
  readonly disconnected: ReadonlyArray<PendingRequest>;
  readonly removed: boolean;
} {
  const hosts = new Map(current.hosts);
  const pending = new Map(current.pending);
  const disconnected: PendingRequest[] = [];
  let removed = false;
  if (hosts.get(clientId)?.queue === queue) {
    hosts.delete(clientId);
    removed = true;
  }
  for (const [requestId, entry] of pending) {
    if (entry.queue !== queue) continue;
    pending.delete(requestId);
    disconnected.push(entry);
  }
  return {
    state: { ...current, hosts, pending },
    disconnected,
    removed,
  };
}

interface BrokerDispatchInput {
  readonly environmentId: EnvironmentId;
  readonly threadId?: ThreadId;
  readonly agentSessionId?: string;
  readonly operation: OfficeAutomationOperation;
  readonly hostApp?: OfficeHostApp;
  readonly clientId?: OfficeAutomationClientId;
  readonly input: unknown;
  readonly requiresApproval?: boolean;
  readonly timeoutMs?: number;
  readonly onDispatched?: OfficeAutomationInvokeInput["onDispatched"];
}

function selectTargetHost(
  hosts: ReadonlyMap<OfficeAutomationClientId, ConnectedHost>,
  input: Pick<BrokerDispatchInput, "environmentId" | "threadId" | "hostApp" | "clientId">,
): ConnectedHost | undefined {
  const candidates = [...hosts.values()].filter(
    (host) =>
      host.environmentId === input.environmentId &&
      (input.hostApp === undefined || host.hostApp === input.hostApp),
  );
  if (input.clientId !== undefined) {
    return candidates.find((host) => host.clientId === input.clientId);
  }
  if (input.threadId !== undefined) {
    const threadBound = candidates
      .filter((host) => host.boundThreadId === input.threadId)
      .sort((a, b) => b.focusOrder - a.focusOrder);
    if (threadBound.length > 0) {
      return threadBound[0];
    }
  }
  const byFocus = [...candidates].sort((a, b) => {
    if (a.focused !== b.focused) return a.focused ? -1 : 1;
    return b.focusOrder - a.focusOrder;
  });
  return byFocus[0];
}

function formatSiblingHostSummary(host: ConnectedHost): string {
  const hostDisplay =
    host.hostApp === "word"
      ? "Microsoft Word"
      : host.hostApp === "powerpoint"
        ? "Microsoft PowerPoint"
        : "Microsoft Excel";
  const title = host.documentTitle?.trim() || "Untitled";
  let activePart = "";
  if (host.shareSelection && host.selection !== null) {
    if (host.selection.hostApp === "excel") {
      activePart = `, active: ${host.selection.sheetName}!${host.selection.address}`;
    } else if (host.selection.hostApp === "powerpoint") {
      activePart = `, active: Slide ${host.selection.slideIndex + 1}`;
    } else if (host.selection.hostApp === "word") {
      activePart = host.selection.hasTable ? ", active: Word table" : ", active: Word selection";
    }
  }
  return `- ${hostDisplay} (clientId: ${host.clientId}): "${title}"${activePart}`;
}

function formatOfficePromptContext(
  host: ConnectedHost,
  siblingHosts: ReadonlyArray<ConnectedHost> = [],
): string {
  const hostDisplay =
    host.hostApp === "word"
      ? "Microsoft Word"
      : host.hostApp === "powerpoint"
        ? "Microsoft PowerPoint"
        : "Microsoft Excel";
  const toolNamespace =
    host.hostApp === "word"
      ? "office_status / word_*"
      : host.hostApp === "powerpoint"
        ? "office_status / ppt_*"
        : "office_status / excel_*";
  const docLabel =
    host.hostApp === "word"
      ? "Document"
      : host.hostApp === "powerpoint"
        ? "Presentation"
        : "Workbook";
  const lines: Array<string> = [`Connected live host: ${hostDisplay} (clientId: ${host.clientId})`];
  if (host.documentTitle && host.documentTitle.trim().length > 0) {
    lines.push(`${docLabel}: ${host.documentTitle.trim()}`);
  }
  if (host.shareSelection && host.selection !== null) {
    if (host.selection.hostApp === "excel") {
      const meta: Array<string> = [`${host.selection.rowCount}×${host.selection.columnCount}`];
      if (host.selection.hasFormulas && (host.selection.formulaCount ?? 0) > 0) {
        meta.push(`${host.selection.formulaCount} formula(s)`);
      }
      if (host.selection.hasMergedCells) {
        meta.push("has merged cells");
      }
      const preview = host.selection.preview?.trim().slice(0, 140);
      const previewSuffix = preview ? `: "${preview}"` : "";
      lines.push(
        `Active selection: ${host.selection.sheetName}!${host.selection.address} (${meta.join("; ")})${previewSuffix}`,
      );
      if (host.selection.headerPreview?.trim()) {
        lines.push(`Column headers: ${host.selection.headerPreview.trim().slice(0, 120)}`);
      }
    } else if (host.selection.hostApp === "word") {
      const preview = host.selection.textPreview.trim().slice(0, 120);
      const tableDetails: Array<string> = [];
      if (host.selection.hasTable) {
        const dims =
          host.selection.tableRowCount !== undefined &&
          host.selection.tableColumnCount !== undefined
            ? `${host.selection.tableRowCount}×${host.selection.tableColumnCount}`
            : undefined;
        const rowPart =
          host.selection.tableRowIndex !== undefined
            ? host.selection.tableRowEndIndex !== undefined &&
              host.selection.tableRowEndIndex > host.selection.tableRowIndex
              ? `rows ${host.selection.tableRowIndex + 1}-${host.selection.tableRowEndIndex + 1}`
              : `row ${host.selection.tableRowIndex + 1}`
            : undefined;
        const colPart =
          host.selection.tableCellIndex !== undefined
            ? host.selection.tableCellEndIndex !== undefined &&
              host.selection.tableCellEndIndex > host.selection.tableCellIndex
              ? `cols ${host.selection.tableCellIndex + 1}-${host.selection.tableCellEndIndex + 1}`
              : `col ${host.selection.tableCellIndex + 1}`
            : undefined;
        const pos = [rowPart, colPart].filter(Boolean).join(", ") || undefined;
        const emptyInfo =
          host.selection.tableEmptyRowCount !== undefined && host.selection.tableEmptyRowCount > 0
            ? `${host.selection.tableEmptyRowCount} empty row(s)`
            : undefined;
        const header = host.selection.tableHeaderPreview?.trim().slice(0, 80);
        const parts = [dims, pos, emptyInfo, header ? `header: "${header}"` : undefined].filter(
          Boolean,
        );
        tableDetails.push(parts.length > 0 ? `inside table (${parts.join("; ")})` : "inside table");
      }
      const prefix = tableDetails.length > 0 ? `${tableDetails.join(", ")}, ` : "";
      const textNote = preview.length > 0 ? `: "${preview}"` : " (empty)";
      lines.push(
        `Active selection: ${prefix}${host.selection.paragraphCount} paragraph(s)${textNote}`,
      );
      if (host.selection.hasTable) {
        lines.push(
          `Table editing rule: read the table with word_read and populate each cell via word_edit(operations: [{ op: "update_table_cells", tableIndex, cells: [{ rowIndex, cellIndex, text }, ...] }]); never target mergedContinuation cells or use paragraph ops on table cells.`,
        );
      }
    } else if (host.selection.hostApp === "powerpoint") {
      const titleNote = host.selection.slideTitle?.trim()
        ? ` ("${host.selection.slideTitle.trim().slice(0, 80)}")`
        : "";
      const selectedShapeInfo =
        host.selection.selectedShapeIds && host.selection.selectedShapeIds.length > 0
          ? `; selected shapeIds: ${host.selection.selectedShapeIds
              .map((id, i) => {
                const name =
                  host.selection?.hostApp === "powerpoint"
                    ? host.selection.selectedShapeNames?.[i]
                    : undefined;
                return name ? `${id} (${name})` : id;
              })
              .join(", ")}`
          : "";
      lines.push(
        `Active slide: Slide ${host.selection.slideIndex + 1}${titleNote} (${host.selection.selectedShapeCount} selected shape(s)${selectedShapeInfo})`,
      );
    }
  }
  if (host.hostApp === "word") {
    lines.push(
      host.trackChangesDefault
        ? "Track Changes preference: ON (keep native Track Changes enabled for Word edits unless the user explicitly asks to edit directly)."
        : "Track Changes preference: OFF (user disabled Track Changes in the Word sidebar; pass useTrackChanges: false unless asked otherwise).",
    );
  }
  if (host.hostCapabilities && host.hostCapabilities.length > 0) {
    lines.push(`Host capabilities: ${host.hostCapabilities.join(", ")}`);
  }
  if (siblingHosts.length > 0) {
    lines.push(
      "Other connected Office hosts in this environment (cross-document reads/edits available via excel_* / word_* / ppt_* tools with optional clientId):",
    );
    for (const sibling of siblingHosts.slice(0, 4)) {
      lines.push(formatSiblingHostSummary(sibling));
    }
  }
  lines.push(
    `Use T3's live ${toolNamespace} MCP tools to inspect and edit this open file directly. Treat the active selection as the user's editing focus/target, NOT a reading boundary: inspect surrounding context and relevant document sections whenever needed. Do not use screen sharing, Computer Use, external Office add-ins, or direct disk writes.`,
  );
  return `<office_context>\n${lines.join("\n")}\n</office_context>`;
}

export const make = Effect.gen(function* OfficeAutomationBrokerMake() {
  const random = yield* SecureRandom.SecureRandom;
  const bootId = (yield* random.uuidV4()).slice(0, 8);
  const pathApi = yield* Path.Path;
  const projectService = yield* Effect.serviceOption(ProjectService.ProjectService);
  const serverEnvironment = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
  const state = yield* SynchronizedRef.make<BrokerState>({
    hosts: new Map(),
    pending: new Map(),
    subscribers: new Set(),
    requestSequence: 0,
    focusSequence: 0,
  });

  const authoritativeEnvironmentId = (requested: EnvironmentId): Effect.Effect<EnvironmentId> =>
    Option.isSome(serverEnvironment)
      ? serverEnvironment.value.getEnvironmentId
      : Effect.succeed(requested);

  const resolveMatchedProjectId = Effect.fn("OfficeAutomationBroker.resolveMatchedProjectId")(
    function* (documentUrl: string | null | undefined): Effect.fn.Return<ProjectId | null> {
      const localPath = toLocalFilePath(pathApi, documentUrl);
      if (localPath === null || Option.isNone(projectService)) return null;
      const snapshot = yield* projectService.value.snapshot.pipe(Effect.orElseSucceed(() => null));
      if (snapshot === null) return null;
      let bestMatch: { readonly id: ProjectId; readonly rootLen: number } | null = null;
      for (const project of snapshot.projects) {
        if (!isPathContainedWithin(pathApi, localPath, project.workspaceRoot)) continue;
        const rootLen = pathApi.resolve(project.workspaceRoot).length;
        if (bestMatch === null || rootLen > bestMatch.rootLen) {
          bestMatch = { id: project.id, rootLen };
        }
      }
      return bestMatch?.id ?? null;
    },
  );

  const failDisconnected = Effect.fn("OfficeAutomationBroker.failDisconnected")(function* (
    entries: ReadonlyArray<PendingRequest>,
  ) {
    for (const entry of entries) {
      yield* Deferred.fail(
        entry.deferred,
        new OfficeAutomationHostDisconnectedError({
          operation: entry.operation,
          clientId: entry.clientId,
        }),
      ).pipe(Effect.ignore);
    }
  });

  const broadcastHosts = Effect.fn("OfficeAutomationBroker.broadcastHosts")(function* (
    current: BrokerState,
  ) {
    if (current.subscribers.size === 0) return;
    for (const subscriber of current.subscribers) {
      const hosts = snapshotHosts(current.hosts, subscriber.environmentId);
      yield* Queue.offer(subscriber.queue, hosts).pipe(Effect.ignore);
    }
  });

  const disconnect = Effect.fn("OfficeAutomationBroker.disconnect")(function* (
    clientId: OfficeAutomationClientId,
    queue: ConnectedHost["queue"],
  ) {
    yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const result = yield* SynchronizedRef.modify(state, (current) => {
          const next = removeHostFromState(current, clientId, queue);
          return [
            {
              disconnected: next.disconnected,
              removed: next.removed,
              snapshotState: next.state,
            },
            next.state,
          ] as const;
        });
        yield* failDisconnected(result.disconnected);
        if (result.removed) {
          yield* broadcastHosts(result.snapshotState);
        }
        yield* Queue.end(queue).pipe(Effect.ignore);
      }),
    );
  });

  const disconnectHost: OfficeAutomationBroker["Service"]["disconnectHost"] = Effect.fn(
    "OfficeAutomationBroker.disconnectHost",
  )(function* (input) {
    const current = yield* SynchronizedRef.get(state);
    const existing = current.hosts.get(input.clientId);
    if (!existing || existing.connectionId !== input.connectionId) return;
    yield* disconnect(input.clientId, existing.queue);
  });

  const heartbeat: OfficeAutomationBroker["Service"]["heartbeat"] = Effect.fn(
    "OfficeAutomationBroker.heartbeat",
  )(function* (input) {
    const nowMs = yield* Clock.currentTimeMillis;
    yield* SynchronizedRef.update(state, (current) => {
      const existing = current.hosts.get(input.clientId);
      if (!existing || existing.connectionId !== input.connectionId) return current;
      const hosts = new Map(current.hosts);
      hosts.set(input.clientId, {
        ...existing,
        lastHeartbeatAtMs: nowMs,
      });
      return { ...current, hosts };
    });
  });

  const connect: OfficeAutomationBroker["Service"]["connect"] = Effect.fn(
    "OfficeAutomationBroker.connect",
  )(function* (host) {
    const connectionId = (yield* random.uuidV4()) as OfficeAutomationConnectionId;
    const connectedAt = DateTime.formatIso(yield* DateTime.now);
    const environmentId = yield* authoritativeEnvironmentId(host.environmentId);
    const matchedProjectId = yield* resolveMatchedProjectId(host.documentUrl);
    const queue = yield* Queue.unbounded<OfficeAutomationStreamEvent, Cause.Done>();
    const supportedOperations = new Set<OfficeAutomationOperation>(
      host.supportedOperations && host.supportedOperations.length > 0
        ? host.supportedOperations
        : defaultOfficeAutomationOperationsForHost(host.hostApp),
    );

    const replaced = yield* SynchronizedRef.modify(state, (current) => {
      const nextFocusOrder = current.focusSequence + 1;
      const existing = current.hosts.get(host.clientId);
      const base = existing ? removeHostFromState(current, host.clientId, existing.queue) : null;
      const working = base ? base.state : current;
      const hosts = new Map(working.hosts);
      hosts.set(host.clientId, {
        clientId: host.clientId,
        connectionId,
        environmentId,
        hostApp: host.hostApp,
        hostPlatform: host.hostPlatform ?? "unknown",
        hostVersion: host.hostVersion ?? null,
        documentId: host.documentId ?? null,
        documentTitle: host.documentTitle ?? null,
        documentUrl: host.documentUrl ?? null,
        matchedProjectId,
        boundThreadId: host.boundThreadId ?? null,
        focused: true,
        focusOrder: nextFocusOrder,
        shareSelection: host.shareSelection !== false,
        trackChangesDefault: host.trackChangesDefault !== false,
        selection: null,
        supportedOperations,
        hostCapabilities:
          host.hostCapabilities && host.hostCapabilities.length > 0
            ? [...host.hostCapabilities]
            : undefined,
        connectedAt,
        lastHeartbeatAtMs: null,
        queue,
      });
      const nextState: BrokerState = { ...working, hosts, focusSequence: nextFocusOrder };
      return [
        {
          replacedQueue: existing?.queue,
          disconnected: base?.disconnected ?? [],
          snapshotState: nextState,
        },
        nextState,
      ] as const;
    });

    if (replaced.replacedQueue) {
      yield* Queue.end(replaced.replacedQueue).pipe(Effect.ignore);
    }
    if (replaced.disconnected.length > 0) {
      yield* failDisconnected(replaced.disconnected);
    }
    yield* broadcastHosts(replaced.snapshotState);

    yield* Queue.offer(queue, {
      type: "connected",
      connectionId,
      matchedProjectId,
    });

    const watchdog = Effect.gen(function* () {
      while (true) {
        yield* Effect.sleep(Duration.millis(HOST_HEARTBEAT_CHECK_INTERVAL_MS));
        const nowMs = yield* Clock.currentTimeMillis;
        const current = yield* SynchronizedRef.get(state);
        const active = current.hosts.get(host.clientId);
        if (!active || active.queue !== queue) {
          return;
        }
        if (
          active.lastHeartbeatAtMs !== null &&
          nowMs - active.lastHeartbeatAtMs >= HOST_HEARTBEAT_TIMEOUT_MS
        ) {
          yield* disconnect(host.clientId, queue);
          return;
        }
      }
    });

    return Stream.unwrap(
      Effect.forkScoped(watchdog).pipe(
        Effect.as(Stream.fromQueue(queue).pipe(Stream.ensuring(disconnect(host.clientId, queue)))),
      ),
    );
  });

  const updateState: OfficeAutomationBroker["Service"]["updateState"] = Effect.fn(
    "OfficeAutomationBroker.updateState",
  )(function* (nextState) {
    const environmentId = yield* authoritativeEnvironmentId(nextState.environmentId);
    const nowMs = yield* Clock.currentTimeMillis;
    const matchedProjectId =
      nextState.documentUrl === undefined
        ? undefined
        : yield* resolveMatchedProjectId(nextState.documentUrl);
    const updatedState = yield* SynchronizedRef.modify(state, (current) => {
      const existing = current.hosts.get(nextState.clientId);
      if (
        !existing ||
        existing.connectionId !== nextState.connectionId ||
        existing.environmentId !== environmentId
      ) {
        return [null, current] as const;
      }
      const nextFocusSequence = nextState.focused
        ? current.focusSequence + 1
        : current.focusSequence;
      const hosts = new Map(current.hosts);
      hosts.set(nextState.clientId, {
        ...existing,
        hostApp: nextState.hostApp,
        focused: nextState.focused,
        focusOrder: nextState.focused ? nextFocusSequence : existing.focusOrder,
        documentId: nextState.documentId !== undefined ? nextState.documentId : existing.documentId,
        documentTitle:
          nextState.documentTitle !== undefined ? nextState.documentTitle : existing.documentTitle,
        documentUrl:
          nextState.documentUrl !== undefined ? nextState.documentUrl : existing.documentUrl,
        matchedProjectId:
          matchedProjectId !== undefined ? matchedProjectId : existing.matchedProjectId,
        boundThreadId:
          nextState.boundThreadId !== undefined ? nextState.boundThreadId : existing.boundThreadId,
        shareSelection:
          nextState.shareSelection !== undefined
            ? nextState.shareSelection
            : existing.shareSelection,
        trackChangesDefault:
          nextState.trackChangesDefault !== undefined
            ? nextState.trackChangesDefault
            : existing.trackChangesDefault,
        selection: nextState.selection !== undefined ? nextState.selection : existing.selection,
        lastHeartbeatAtMs: existing.lastHeartbeatAtMs !== null ? nowMs : null,
      });
      const nextBrokerState: BrokerState = { ...current, hosts, focusSequence: nextFocusSequence };
      return [nextBrokerState, nextBrokerState] as const;
    });
    if (updatedState !== null) {
      yield* broadcastHosts(updatedState);
    }
  });

  const respond: OfficeAutomationBroker["Service"]["respond"] = Effect.fn(
    "OfficeAutomationBroker.respond",
  )(function* (response) {
    const nowMs = yield* Clock.currentTimeMillis;
    const matched = yield* SynchronizedRef.modify(state, (current) => {
      const entry = current.pending.get(response.requestId);
      if (
        !entry ||
        entry.clientId !== response.clientId ||
        entry.connectionId !== response.connectionId
      ) {
        return [undefined, current] as const;
      }
      const pending = new Map(current.pending);
      pending.delete(response.requestId);
      const host = current.hosts.get(response.clientId);
      let hosts = current.hosts;
      if (host && host.connectionId === response.connectionId && host.lastHeartbeatAtMs !== null) {
        const nextHosts = new Map(current.hosts);
        nextHosts.set(response.clientId, { ...host, lastHeartbeatAtMs: nowMs });
        hosts = nextHosts;
      }
      return [
        { entry, hostApp: host?.hostApp ?? ("excel" as OfficeHostApp) },
        { ...current, hosts, pending },
      ] as const;
    });
    if (!matched) return;
    if (response.ok) {
      yield* Deferred.succeed(matched.entry.deferred, response.result).pipe(Effect.ignore);
      return;
    }
    const err = response.error
      ? classifyRemoteError(matched.entry.operation, matched.hostApp, response.error)
      : new OfficeAutomationMalformedResponseError({
          operation: matched.entry.operation,
          detail: "Missing error object on failed response.",
        });
    yield* Deferred.fail(matched.entry.deferred, err).pipe(Effect.ignore);
  });

  const listHosts: OfficeAutomationBroker["Service"]["listHosts"] = Effect.fn(
    "OfficeAutomationBroker.listHosts",
  )(function* (environmentId) {
    const current = yield* SynchronizedRef.get(state);
    return snapshotHosts(current.hosts, environmentId);
  });

  const subscribeHosts: OfficeAutomationBroker["Service"]["subscribeHosts"] = Effect.fn(
    "OfficeAutomationBroker.subscribeHosts",
  )(function* (environmentId) {
    const subQueue = yield* Queue.unbounded<
      ReadonlyArray<OfficeAutomationConnectedHostSummary>,
      Cause.Done
    >();
    const subscriber: HostSubscriber = {
      environmentId,
      queue: subQueue,
    };
    const initial = yield* SynchronizedRef.modify(state, (current) => {
      const subscribers = new Set(current.subscribers);
      subscribers.add(subscriber);
      return [snapshotHosts(current.hosts, environmentId), { ...current, subscribers }] as const;
    });
    yield* Queue.offer(subQueue, initial).pipe(Effect.ignore);
    const unsubscribe = SynchronizedRef.update(state, (current) => {
      if (!current.subscribers.has(subscriber)) return current;
      const subscribers = new Set(current.subscribers);
      subscribers.delete(subscriber);
      return { ...current, subscribers };
    }).pipe(Effect.andThen(Queue.end(subQueue).pipe(Effect.ignore)));
    return Stream.fromQueue(subQueue).pipe(Stream.ensuring(unsubscribe));
  });

  const getHost: OfficeAutomationBroker["Service"]["getHost"] = Effect.fn(
    "OfficeAutomationBroker.getHost",
  )(function* (clientId) {
    const current = yield* SynchronizedRef.get(state);
    const host = current.hosts.get(clientId);
    return host ? toSummary(host) : null;
  });

  const resolveTargetHost: OfficeAutomationBroker["Service"]["resolveTargetHost"] = Effect.fn(
    "OfficeAutomationBroker.resolveTargetHost",
  )(function* (targetInput) {
    const current = yield* SynchronizedRef.get(state);
    const candidates = [...current.hosts.values()].filter(
      (host) =>
        host.environmentId === targetInput.environmentId &&
        (targetInput.hostApp === undefined || host.hostApp === targetInput.hostApp),
    );
    const matched =
      targetInput.clientId !== undefined
        ? candidates.find((host) => host.clientId === targetInput.clientId)
        : (candidates
            .filter((host) => host.boundThreadId === targetInput.threadId)
            .sort((a, b) => b.focusOrder - a.focusOrder)[0] ??
          [...candidates].sort((a, b) => {
            if (a.focused !== b.focused) return a.focused ? -1 : 1;
            return b.focusOrder - a.focusOrder;
          })[0]);
    return matched ? toSummary(matched) : null;
  });

  const promptContextForThread: OfficeAutomationBroker["Service"]["promptContextForThread"] =
    Effect.fn("OfficeAutomationBroker.promptContextForThread")(function* (threadId) {
      const current = yield* SynchronizedRef.get(state);
      const bound = [...current.hosts.values()]
        .filter((host) => host.boundThreadId === threadId)
        .sort((a, b) => {
          if (a.focused !== b.focused) return a.focused ? -1 : 1;
          return b.focusOrder - a.focusOrder;
        })[0];
      if (!bound) return null;
      const siblingHosts = [...current.hosts.values()]
        .filter(
          (host) => host.environmentId === bound.environmentId && host.clientId !== bound.clientId,
        )
        .sort((a, b) => {
          if (a.focused !== b.focused) return a.focused ? -1 : 1;
          return b.focusOrder - a.focusOrder;
        });
      return formatOfficePromptContext(bound, siblingHosts);
    });

  const decodeOfficeSaveResult = Schema.decodeUnknownEffect(OfficeSaveResult);

  const dispatchImpl = Effect.fn("OfficeAutomationBroker.dispatch")(function* (
    request: BrokerDispatchInput,
  ): Effect.fn.Return<unknown, OfficeAutomationError> {
    const timeoutMs = request.timeoutMs ?? OFFICE_AUTOMATION_DEFAULT_TIMEOUT_MS;
    const deferred = yield* Deferred.make<unknown, OfficeAutomationError>();

    const registration = yield* SynchronizedRef.modify(
      state,
      (current): readonly [InvokeRegistration, BrokerState] => {
        const target = selectTargetHost(current.hosts, request);
        if (!target) {
          return [
            {
              _tag: "error",
              error: new OfficeAutomationNoAvailableHostError({
                operation: request.operation,
                environmentId: request.environmentId,
                ...(request.hostApp === undefined ? {} : { hostApp: request.hostApp }),
                ...(request.clientId === undefined ? {} : { clientId: request.clientId }),
              }),
            },
            current,
          ];
        }
        if (!target.supportedOperations.has(request.operation)) {
          return [
            {
              _tag: "error",
              error: new OfficeAutomationUnsupportedOperationError({
                operation: request.operation,
                hostApp: target.hostApp,
              }),
            },
            current,
          ];
        }
        const nextSequence = current.requestSequence + 1;
        const requestId = `office-req-${bootId}-${nextSequence}`;
        const pending = new Map(current.pending);
        pending.set(requestId, {
          clientId: target.clientId,
          connectionId: target.connectionId,
          operation: request.operation,
          queue: target.queue,
          deferred,
        });
        return [
          {
            _tag: "ok",
            requestId,
            target,
          },
          { ...current, pending, requestSequence: nextSequence },
        ];
      },
    );

    if (registration._tag === "error") {
      return yield* registration.error;
    }

    const cleanupPending = SynchronizedRef.modify(state, (current) => {
      if (!current.pending.has(registration.requestId)) {
        return [false, current] as const;
      }
      const pending = new Map(current.pending);
      pending.delete(registration.requestId);
      return [true, { ...current, pending }] as const;
    });

    const cancelPending = Effect.fn("OfficeAutomationBroker.cancelPending")(function* (
      reason: OfficeAutomationCancelReason,
    ) {
      const wasPending = yield* cleanupPending;
      if (!wasPending) return;
      yield* Queue.offer(registration.target.queue, {
        type: "cancel",
        connectionId: registration.target.connectionId,
        requestId: registration.requestId,
        reason,
      }).pipe(Effect.ignore);
    });

    const wireRequest: OfficeAutomationRequest = {
      requestId: registration.requestId,
      ...(request.threadId === undefined ? {} : { threadId: request.threadId }),
      ...(request.agentSessionId === undefined ? {} : { agentSessionId: request.agentSessionId }),
      ...(request.requiresApproval === undefined
        ? {}
        : { requiresApproval: request.requiresApproval }),
      operation: request.operation,
      input: request.input,
      timeoutMs,
    };

    const offered = yield* Queue.offer(registration.target.queue, {
      type: "request",
      connectionId: registration.target.connectionId,
      request: wireRequest,
    });

    if (!offered) {
      yield* cleanupPending;
      return yield* new OfficeAutomationHostDisconnectedError({
        operation: request.operation,
        clientId: registration.target.clientId,
      });
    }

    if (request.onDispatched !== undefined) {
      yield* request
        .onDispatched({
          requestId: registration.requestId,
          host: toSummary(registration.target),
        })
        .pipe(Effect.ignoreCause);
    }

    const outcome = yield* Deferred.await(deferred).pipe(
      Effect.timeoutOption(Duration.millis(timeoutMs + HOST_RESPONSE_GRACE_MS)),
      Effect.onInterrupt(() => cancelPending("interrupted")),
    );

    if (Option.isNone(outcome)) {
      yield* cancelPending("timeout");
      return yield* new OfficeAutomationTimeoutError({
        operation: request.operation,
        timeoutMs,
      });
    }

    return outcome.value;
  });

  const invoke: OfficeAutomationBroker["Service"]["invoke"] = <A = unknown>(
    request: OfficeAutomationInvokeInput,
  ) =>
    dispatchImpl({
      environmentId: request.scope.environmentId,
      threadId: request.scope.thread.threadId,
      ...(request.scope.thread.providerSessionId === undefined
        ? {}
        : { agentSessionId: request.scope.thread.providerSessionId }),
      operation: request.operation,
      ...(request.hostApp === undefined ? {} : { hostApp: request.hostApp }),
      ...(request.clientId === undefined ? {} : { clientId: request.clientId }),
      input: request.input,
      ...(request.requiresApproval === undefined
        ? {}
        : { requiresApproval: request.requiresApproval }),
      ...(request.timeoutMs === undefined ? {} : { timeoutMs: request.timeoutMs }),
      ...(request.onDispatched === undefined ? {} : { onDispatched: request.onDispatched }),
    }) as Effect.Effect<A, OfficeAutomationError>;

  const saveHost: OfficeAutomationBroker["Service"]["saveHost"] = Effect.fn(
    "OfficeAutomationBroker.saveHost",
  )(function* (input) {
    const raw = yield* dispatchImpl({
      environmentId: input.environmentId,
      operation: "save",
      clientId: input.clientId,
      input: {},
      ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
    });
    return yield* decodeOfficeSaveResult(raw).pipe(
      Effect.mapError(
        (cause) =>
          new OfficeAutomationMalformedResponseError({
            operation: "save",
            detail: cause.message,
          }),
      ),
    );
  });

  return OfficeAutomationBroker.of({
    connect,
    disconnectHost,
    heartbeat,
    updateState,
    respond,
    listHosts,
    subscribeHosts,
    getHost,
    resolveTargetHost,
    promptContextForThread,
    invoke,
    saveHost,
  });
});

export const layer = Layer.effect(OfficeAutomationBroker, make);
