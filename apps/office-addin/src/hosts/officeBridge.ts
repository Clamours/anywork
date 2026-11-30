import {
  applyServerProviderDeltas,
  ChatAttachmentId,
  CommandId,
  MessageId,
  ORCHESTRATION_V2_WS_METHODS,
  OfficeAutomationClientId,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
  WS_METHODS,
  WsRpcGroup,
  type ChatAttachment,
  type EnvironmentId,
  type ManagedPolicySummary,
  type ModelSelection,
  type OfficeAutomationConnectionId,
  type OfficeAutomationRequest,
  type OfficeAutomationResponse,
  type OfficeHostApp,
  type OfficeSelectionContext,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
  type ProjectId,
  type ProviderApprovalDecision,
  type ProviderApprovalOption,
  type RuntimeMode,
  type RuntimeRequestId,
  type ServerProvider,
  type ServerSettings,
  type ThreadOfficeDocument,
} from "@t3tools/contracts";
import {
  extractAllOfficeOperationSteps,
  type CompactOfficeOperationStep,
} from "@t3tools/shared/officeToolSummary";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";

import {
  OfficeAdapterError,
  createOfficeAbortError,
  formatOfficeHostError,
  type OfficeApprovalPrompt,
  type OfficeApprovalRequester,
  type OfficeHostAdapter,
  type OfficeHostDocumentInfo,
} from "./OfficeHostAdapter.ts";
import {
  buildAvailableOfficeModelOptions,
  deriveOfficeProviderEntries,
  parseStoredOfficeFavorites,
  parseStoredOfficeModelSelection,
  parseStoredOfficeRuntimeMode,
  resolveCompatibleOfficeRuntimeMode,
  resolveInitialOfficeModelSelection,
  serializeStoredOfficeFavorites,
  serializeStoredOfficeModelSelection,
  type OfficeModelFavorite,
  type OfficeModelOption,
} from "./officeModelOptions.logic.ts";
import {
  buildDocumentThreadStorageKey,
  findAutoResumeThread,
  matchProjectForDocument,
  projectThreadHistoryToTaskPane,
} from "./officeThreadSync.logic.ts";
import type { BridgeConnectionStatus } from "../components/ConnectionBar.tsx";
import type { OfficeCitationTarget } from "../components/markdownParser.logic.ts";
import {
  resolveOperationAnchor,
  type OfficeOperationRecord,
} from "../components/OperationTimeline.tsx";
import type { TaskPaneMessage } from "../components/TaskPaneChat.tsx";
import { classifyOfficeUploadFile } from "../components/taskPaneComposer.logic.ts";

export type { OfficeModelOption } from "./officeModelOptions.logic.ts";

const makeProtocolClient = RpcClient.make(WsRpcGroup);
type OfficeWsClient = Effect.Success<typeof makeProtocolClient>;

class OfficeBridgeError extends Schema.TaggedError<OfficeBridgeError>()("OfficeBridgeError", {
  message: Schema.String,
  nonRetryable: Schema.optional(Schema.Boolean),
}) {}

export interface OfficeProjectOption {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
}

export interface OfficeThreadSummary {
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly updatedAt: string;
  readonly officeDocuments?: ReadonlyArray<ThreadOfficeDocument>;
}

export interface OfficeRuntimeApprovalRequest {
  readonly requestId: RuntimeRequestId;
  readonly requestKind: string;
  readonly prompt: string;
  readonly reason?: string;
  readonly appName?: string;
  readonly options: ReadonlyArray<ProviderApprovalOption>;
}

export interface OfficeBridgeSnapshot {
  readonly status: BridgeConnectionStatus;
  readonly environmentLabel: string;
  readonly errorMessage: string | null;
  readonly reconnectErrorDetail: string | null;
  readonly documentTitle?: string;
  readonly documentUrl?: string;
  readonly projects: ReadonlyArray<OfficeProjectOption>;
  readonly boundProjectId: ProjectId | null;
  readonly recentThreads: ReadonlyArray<OfficeThreadSummary>;
  readonly activeThreadId: ThreadId | null;
  readonly selection: OfficeSelectionContext | null;
  readonly operations: ReadonlyArray<OfficeOperationRecord>;
  readonly pendingApproval: OfficeApprovalPrompt | null;
  readonly pendingRuntimeApproval: OfficeRuntimeApprovalRequest | null;
  readonly messages: ReadonlyArray<TaskPaneMessage>;
  readonly isRunning: boolean;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly serverSettings: ServerSettings | null;
  readonly managedPolicy: ManagedPolicySummary | null;
  readonly modelFavorites: ReadonlyArray<OfficeModelFavorite>;
  readonly runtimeMode: RuntimeMode;
  readonly defaultRuntimeMode: RuntimeMode | null;
  readonly availableModels: ReadonlyArray<OfficeModelOption>;
  readonly selectedModel: ModelSelection | null;
  readonly serverDefaultModelSelection?: ModelSelection | null;
}

export interface OfficeBridgeController {
  readonly sendMessage: (
    text: string,
    includeSelection: boolean,
    attachments?: ReadonlyArray<ChatAttachment>,
  ) => Promise<void>;
  readonly setShareSelection: (enabled: boolean) => void;
  readonly setTrackChangesDefault: (enabled: boolean) => void;
  readonly uploadAttachment: (file: File) => Promise<ChatAttachment>;
  readonly deleteAttachment: (attachmentId: string) => Promise<void>;
  readonly stopRun: () => Promise<void>;
  readonly resetThread: () => void;
  readonly openThread: (threadId: ThreadId) => void;
  readonly selectProject: (projectId: ProjectId) => void;
  readonly selectModel: (selection: ModelSelection) => void;
  readonly toggleFavoriteModel: (instanceId: ProviderInstanceId, model: string) => Promise<void>;
  readonly selectRuntimeMode: (mode: RuntimeMode) => void;
  readonly refreshModelCatalog: () => void;
  readonly navigate: (target: OfficeCitationTarget) => Promise<void>;
  readonly loadOperationSteps: (
    entry: Pick<OfficeOperationRecord, "turnItemId" | "sourceThreadId">,
  ) => Promise<void>;
  readonly resolveApproval: (approved: boolean) => void;
  readonly respondToRuntimeApproval: (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
  ) => Promise<void>;
  readonly dispose: () => void;
}

const MODEL_STORAGE_KEY = "anywork.officeAddin.modelSelection";
const FAVORITES_STORAGE_KEY = "anywork.officeAddin.modelFavorites";
const RUNTIME_MODE_STORAGE_KEY = "anywork.officeAddin.runtimeMode";
const PROJECT_STORAGE_KEY = "anywork.officeAddin.boundProjectId";
const MAX_OPERATION_HISTORY = 100;
const OFFICE_HEARTBEAT_INTERVAL_MS = 15_000;

function loadStoredModelSelection(): ModelSelection | null {
  try {
    return parseStoredOfficeModelSelection(window.localStorage.getItem(MODEL_STORAGE_KEY));
  } catch {
    // Ignore storage errors in sandboxed webviews.
    return null;
  }
}

function saveStoredModelSelection(selection: ModelSelection): void {
  try {
    window.localStorage.setItem(MODEL_STORAGE_KEY, serializeStoredOfficeModelSelection(selection));
  } catch {
    // Ignore storage errors in sandboxed webviews.
  }
}

function loadStoredFavorites(): ReadonlyArray<OfficeModelFavorite> {
  try {
    return parseStoredOfficeFavorites(window.localStorage.getItem(FAVORITES_STORAGE_KEY));
  } catch {
    return [];
  }
}

function saveStoredFavorites(favorites: ReadonlyArray<OfficeModelFavorite>): void {
  try {
    window.localStorage.setItem(FAVORITES_STORAGE_KEY, serializeStoredOfficeFavorites(favorites));
  } catch {
    // Ignore storage errors in sandboxed webviews.
  }
}

function loadStoredRuntimeMode(): RuntimeMode | null {
  try {
    return parseStoredOfficeRuntimeMode(window.localStorage.getItem(RUNTIME_MODE_STORAGE_KEY));
  } catch {
    return null;
  }
}

function saveStoredRuntimeMode(mode: RuntimeMode): void {
  try {
    window.localStorage.setItem(RUNTIME_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage errors in sandboxed webviews.
  }
}

function loadStoredProjectId(): string | null {
  try {
    const raw = window.localStorage.getItem(PROJECT_STORAGE_KEY);
    return raw && raw.trim().length > 0 ? raw.trim() : null;
  } catch {
    return null;
  }
}

function saveStoredProjectId(projectId: ProjectId): void {
  try {
    window.localStorage.setItem(PROJECT_STORAGE_KEY, projectId);
  } catch {
    // Ignore storage errors in sandboxed webviews.
  }
}

function hostDisplayName(hostApp: OfficeHostApp): string {
  if (hostApp === "word") return "Word";
  if (hostApp === "powerpoint") return "PowerPoint";
  return "Excel";
}

function randomId(prefix: string): string {
  const bytes = new Uint8Array(8);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${prefix}-${hex}`;
}

export function buildOfficeBridgeSocketUrl(input: {
  readonly serverOrigin: string;
  readonly wsTicket?: string;
}): string {
  const baseOrigin =
    input.serverOrigin.trim() ||
    (typeof window !== "undefined" ? window.location.origin : "https://localhost:3775");
  const url = new URL(baseOrigin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/ws";
  url.searchParams.set("orchestrationProtocol", "2");
  url.searchParams.set("clientSurface", "web");
  url.searchParams.set("clientDeviceType", "desktop");
  if (input.wsTicket) {
    url.searchParams.set("wsTicket", input.wsTicket);
  }
  return url.toString();
}

export async function authenticateOfficeBridgeOrigin(input: {
  readonly serverOrigin: string;
  readonly pairingToken: string;
}): Promise<{ readonly wsTicket?: string }> {
  const token = input.pairingToken.trim();
  if (token.length === 0) {
    return {};
  }
  const baseOrigin =
    input.serverOrigin.trim() ||
    (typeof window !== "undefined" ? window.location.origin : "https://localhost:3775");
  const normalizedBase = baseOrigin.replace(/\/+$/, "");

  try {
    const ticketRes = await fetch(`${normalizedBase}/api/auth/websocket-ticket/rpc`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
      },
      credentials: "include",
    });
    if (ticketRes.ok) {
      const payload = (await ticketRes.json()) as { readonly ticket?: unknown };
      if (typeof payload.ticket === "string" && payload.ticket.length > 0) {
        return { wsTicket: payload.ticket };
      }
    }
  } catch {
    // Fall through to browser session credential exchange.
  }

  const sessionRes = await fetch(`${normalizedBase}/api/auth/browser-session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ credential: token }),
    credentials: "include",
  });
  if (!sessionRes.ok) {
    throw new OfficeBridgeError({
      message: `Authentication failed (${sessionRes.status}). Check your pairing token.`,
      nonRetryable: sessionRes.status === 401 || sessionRes.status === 403,
    });
  }
  return {};
}

function extractRequestTarget(request: OfficeAutomationRequest): {
  readonly targetLabel?: string;
  readonly targetNavigate?: OfficeCitationTarget;
} {
  const input =
    typeof request.input === "object" && request.input !== null
      ? (request.input as Record<string, unknown>)
      : null;
  if (!input) return {};
  const sheetName = typeof input.sheetName === "string" ? input.sheetName : undefined;
  const address =
    typeof input.address === "string"
      ? input.address
      : typeof input.cellAddress === "string"
        ? input.cellAddress
        : typeof input.sourceAddress === "string"
          ? input.sourceAddress
          : undefined;
  if (address) {
    const label = sheetName && !address.includes("!") ? `${sheetName}!${address}` : address;
    return {
      targetLabel: label,
      targetNavigate: { label, ...(sheetName ? { sheetName } : {}), address },
    };
  }
  if (typeof input.namedRange === "string" && input.namedRange.trim().length > 0) {
    const namedRange = input.namedRange.trim();
    return {
      targetLabel: namedRange,
      targetNavigate: { label: namedRange, namedRange },
    };
  }
  if (typeof input.tableName === "string" && input.tableName.trim().length > 0) {
    const tableName = input.tableName.trim();
    return {
      targetLabel: tableName,
      targetNavigate: { label: tableName, ...(sheetName ? { sheetName } : {}), tableName },
    };
  }
  if (typeof input.slideIndex === "number" && Number.isInteger(input.slideIndex)) {
    const shapeId =
      typeof input.shapeId === "string" && input.shapeId.trim().length > 0
        ? input.shapeId.trim()
        : undefined;
    const label = `Slide ${input.slideIndex + 1}`;
    return {
      targetLabel: label,
      targetNavigate: { label, slideIndex: input.slideIndex, ...(shapeId ? { shapeId } : {}) },
    };
  }
  if (typeof input.startSlide === "number" && Number.isInteger(input.startSlide)) {
    const label = `Slide ${input.startSlide + 1}`;
    return {
      targetLabel: label,
      targetNavigate: { label, slideIndex: input.startSlide },
    };
  }
  if (typeof input.targetSlideIndex === "number" && Number.isInteger(input.targetSlideIndex)) {
    const label = `Slide ${input.targetSlideIndex + 1}`;
    return {
      targetLabel: label,
      targetNavigate: { label, slideIndex: input.targetSlideIndex },
    };
  }
  if (typeof input.paragraphIndex === "number" && Number.isInteger(input.paragraphIndex)) {
    const label = `Paragraph ${input.paragraphIndex + 1}`;
    return {
      targetLabel: label,
      targetNavigate: { label, paragraphIndex: input.paragraphIndex },
    };
  }
  if (typeof input.tableIndex === "number" && Number.isInteger(input.tableIndex)) {
    const rowIndex =
      typeof input.rowIndex === "number" && Number.isInteger(input.rowIndex)
        ? input.rowIndex
        : undefined;
    const label =
      rowIndex !== undefined
        ? `Table ${input.tableIndex + 1} Row ${rowIndex + 1}`
        : `Table ${input.tableIndex + 1}`;
    return {
      targetLabel: label,
      targetNavigate: {
        label,
        tableIndex: input.tableIndex,
        ...(rowIndex !== undefined ? { rowIndex } : {}),
      },
    };
  }
  if (typeof input.commentId === "string" && input.commentId.trim().length > 0) {
    const commentId = input.commentId.trim();
    const label = `Comment ${commentId}`;
    return {
      targetLabel: label,
      targetNavigate: { label, commentId },
    };
  }
  if (request.operation === "excel_edit" && Array.isArray(input.operations)) {
    const first = input.operations[0] as Record<string, unknown> | undefined;
    if (first && typeof first === "object") {
      const firstSheet = typeof first.sheetName === "string" ? first.sheetName : undefined;
      const firstAddr =
        typeof first.address === "string"
          ? first.address
          : typeof first.sourceAddress === "string"
            ? first.sourceAddress
            : undefined;
      if (firstAddr) {
        const label =
          firstSheet && !firstAddr.includes("!") ? `${firstSheet}!${firstAddr}` : firstAddr;
        return {
          targetLabel: label,
          targetNavigate: {
            label,
            ...(firstSheet ? { sheetName: firstSheet } : {}),
            address: firstAddr,
          },
        };
      }
      if (firstSheet) {
        return {
          targetLabel: firstSheet,
          targetNavigate: { label: firstSheet, sheetName: firstSheet },
        };
      }
    }
  }
  if (request.operation === "ppt_edit" && Array.isArray(input.operations)) {
    const first = input.operations[0] as Record<string, unknown> | undefined;
    if (first && typeof first === "object") {
      const idx =
        typeof first.slideIndex === "number" && Number.isInteger(first.slideIndex)
          ? first.slideIndex
          : typeof first.targetIndex === "number" && Number.isInteger(first.targetIndex)
            ? first.targetIndex
            : typeof first.targetSlideIndex === "number" && Number.isInteger(first.targetSlideIndex)
              ? first.targetSlideIndex
              : undefined;
      const shapeId =
        typeof first.shapeId === "string" && first.shapeId.trim().length > 0
          ? first.shapeId.trim()
          : undefined;
      if (idx !== undefined) {
        const label = `Slide ${idx + 1}`;
        return {
          targetLabel: label,
          targetNavigate: { label, slideIndex: idx, ...(shapeId ? { shapeId } : {}) },
        };
      }
    }
  }
  if (request.operation === "word_edit" && Array.isArray(input.operations)) {
    const first = input.operations[0] as Record<string, unknown> | undefined;
    if (first && typeof first === "object") {
      if (typeof first.paragraphIndex === "number" && Number.isInteger(first.paragraphIndex)) {
        const label = `Paragraph ${first.paragraphIndex + 1}`;
        return {
          targetLabel: label,
          targetNavigate: { label, paragraphIndex: first.paragraphIndex },
        };
      }
      if (typeof first.tableIndex === "number" && Number.isInteger(first.tableIndex)) {
        const label = `Table ${first.tableIndex + 1}`;
        return {
          targetLabel: label,
          targetNavigate: { label, tableIndex: first.tableIndex },
        };
      }
      if (typeof first.commentId === "string" && first.commentId.trim().length > 0) {
        const commentId = first.commentId.trim();
        const label = `Comment ${commentId}`;
        return {
          targetLabel: label,
          targetNavigate: { label, commentId },
        };
      }
    }
  }
  if (
    (request.operation === "word_execute_script" ||
      request.operation === "excel_execute_script" ||
      request.operation === "ppt_execute_script") &&
    typeof input.summary === "string"
  ) {
    const summary = input.summary.trim();
    if (summary.length > 0) {
      return { targetLabel: summary.slice(0, 48) };
    }
  }
  if (sheetName) {
    return { targetLabel: sheetName };
  }
  return {};
}

function summarizeOperationResult(
  operation: OfficeAutomationRequest["operation"],
  result: unknown,
): {
  readonly targetLabel?: string;
  readonly targetNavigate?: OfficeCitationTarget;
  readonly detail?: string;
} {
  if (typeof result !== "object" || result === null) return {};
  const record = result as Record<string, unknown>;
  const sheetName = typeof record.sheetName === "string" ? record.sheetName : undefined;
  const address =
    typeof record.address === "string"
      ? record.address
      : typeof record.cellAddress === "string"
        ? record.cellAddress
        : typeof record.scannedAddress === "string"
          ? record.scannedAddress
          : undefined;

  const target =
    sheetName && address
      ? {
          targetLabel: `${sheetName}!${address}`,
          targetNavigate: { label: `${sheetName}!${address}`, sheetName, address },
        }
      : {};

  if (operation === "excel_read") {
    const mode = typeof record.mode === "string" ? record.mode : "read";
    if (mode === "outline") {
      const outline =
        typeof record.outline === "object" && record.outline !== null
          ? (record.outline as Record<string, unknown>)
          : null;
      const sheets = Array.isArray(outline?.sheets) ? outline.sheets.length : 0;
      return { ...target, detail: `${sheets} sheet${sheets === 1 ? "" : "s"}` };
    }
    if (mode === "search") {
      const search =
        typeof record.search === "object" && record.search !== null
          ? (record.search as Record<string, unknown>)
          : null;
      const total = typeof search?.totalMatches === "number" ? search.totalMatches : 0;
      return { ...target, detail: `${total} match${total === 1 ? "" : "es"}` };
    }
    if (mode === "audit") {
      const audit =
        typeof record.audit === "object" && record.audit !== null
          ? (record.audit as Record<string, unknown>)
          : null;
      const findings = Array.isArray(audit?.findings) ? audit.findings.length : 0;
      const auditSheet = typeof audit?.sheetName === "string" ? audit.sheetName : undefined;
      const auditAddr =
        typeof audit?.scannedAddress === "string" ? audit.scannedAddress : undefined;
      const auditTarget =
        auditSheet && auditAddr
          ? {
              targetLabel: `${auditSheet}!${auditAddr}`,
              targetNavigate: {
                label: `${auditSheet}!${auditAddr}`,
                sheetName: auditSheet,
                address: auditAddr,
              },
            }
          : target;
      return { ...auditTarget, detail: `${findings} finding${findings === 1 ? "" : "s"}` };
    }
    if (mode === "comments") {
      const comments =
        typeof record.comments === "object" && record.comments !== null
          ? (record.comments as Record<string, unknown>)
          : null;
      const total = typeof comments?.totalComments === "number" ? comments.totalComments : 0;
      return { ...target, detail: `${total} comment${total === 1 ? "" : "s"}` };
    }
    if (mode === "trace") {
      const trace =
        typeof record.trace === "object" && record.trace !== null
          ? (record.trace as Record<string, unknown>)
          : null;
      const precs = Array.isArray(trace?.precedents) ? trace.precedents.length : 0;
      const deps = Array.isArray(trace?.dependents) ? trace.dependents.length : 0;
      const tSheet = typeof trace?.targetSheet === "string" ? trace.targetSheet : undefined;
      const tAddr = typeof trace?.targetAddress === "string" ? trace.targetAddress : undefined;
      const traceTarget =
        tSheet && tAddr
          ? {
              targetLabel: `${tSheet}!${tAddr}`,
              targetNavigate: { label: `${tSheet}!${tAddr}`, sheetName: tSheet, address: tAddr },
            }
          : target;
      return { ...traceTarget, detail: `${precs} precedents · ${deps} dependents` };
    }
    const range =
      typeof record.range === "object" && record.range !== null
        ? (record.range as Record<string, unknown>)
        : null;
    if (range) {
      const rSheet = typeof range.sheetName === "string" ? range.sheetName : undefined;
      const rAddr = typeof range.address === "string" ? range.address : undefined;
      const rows = typeof range.rowCount === "number" ? range.rowCount : 0;
      const cols = typeof range.columnCount === "number" ? range.columnCount : 0;
      const rangeTarget =
        rSheet && rAddr
          ? {
              targetLabel: `${rSheet}!${rAddr}`,
              targetNavigate: { label: `${rSheet}!${rAddr}`, sheetName: rSheet, address: rAddr },
            }
          : target;
      return { ...rangeTarget, ...(rows * cols > 0 ? { detail: `${rows}×${cols}` } : {}) };
    }
    return { ...target, detail: mode };
  }
  if (operation === "excel_edit") {
    const applied = typeof record.appliedOperations === "number" ? record.appliedOperations : 0;
    const errors = Array.isArray(record.formulaErrors) ? record.formulaErrors.length : 0;
    const errNote = errors > 0 ? ` · ${errors} formula error${errors === 1 ? "" : "s"}` : "";
    const firstOutcome = Array.isArray(record.results)
      ? (record.results[0] as Record<string, unknown> | undefined)
      : undefined;
    const outSheet =
      typeof firstOutcome?.sheetName === "string" ? firstOutcome.sheetName : undefined;
    const outAddr = typeof firstOutcome?.address === "string" ? firstOutcome.address : undefined;
    const editTarget =
      outSheet && outAddr
        ? {
            targetLabel: `${outSheet}!${outAddr}`,
            targetNavigate: {
              label: `${outSheet}!${outAddr}`,
              sheetName: outSheet,
              address: outAddr,
            },
          }
        : target;
    return {
      ...editTarget,
      detail: `${applied} edit${applied === 1 ? "" : "s"}${errNote}`,
    };
  }
  if (operation === "excel_review") {
    const actionLabel =
      typeof record.action === "string" ? record.action.replace(/_/g, " ") : "review";
    return { ...target, detail: actionLabel };
  }
  if (operation === "word_read") {
    const mode = typeof record.mode === "string" ? record.mode : "read";
    if (mode === "search") {
      const search =
        typeof record.search === "object" && record.search !== null
          ? (record.search as Record<string, unknown>)
          : null;
      const total = typeof search?.totalMatches === "number" ? search.totalMatches : 0;
      return { ...target, detail: `${total} match${total === 1 ? "" : "es"}` };
    }
    if (mode === "review") {
      const review =
        typeof record.review === "object" && record.review !== null
          ? (record.review as Record<string, unknown>)
          : null;
      const comments = typeof review?.totalComments === "number" ? review.totalComments : 0;
      const changes =
        typeof review?.totalTrackedChanges === "number" ? review.totalTrackedChanges : 0;
      return { ...target, detail: `${comments} comments · ${changes} changes` };
    }
    const blocks = Array.isArray(record.blocks) ? record.blocks.length : 0;
    const tables = typeof record.totalTables === "number" ? record.totalTables : 0;
    if (mode === "outline") {
      const headings = Array.isArray(record.headings) ? record.headings.length : 0;
      return { ...target, detail: `${headings} headings · ${tables} tables` };
    }
    return {
      ...target,
      detail: blocks > 0 ? `${mode} · ${blocks} block${blocks === 1 ? "" : "s"}` : mode,
    };
  }
  if (operation === "word_edit") {
    const applied = typeof record.appliedOperations === "number" ? record.appliedOperations : 0;
    const tracked = record.trackChangesApplied === true ? " · Track Changes" : "";
    return {
      ...target,
      detail: `${applied} edit${applied === 1 ? "" : "s"}${tracked}`,
    };
  }
  if (operation === "word_review") {
    const affected = typeof record.affectedChanges === "number" ? record.affectedChanges : 0;
    const actionLabel =
      typeof record.action === "string" ? record.action.replace(/_/g, " ") : "review";
    return { ...target, detail: affected > 0 ? `${actionLabel} (${affected})` : actionLabel };
  }
  if (operation === "word_execute_script") {
    const tracked = record.trackChangesApplied === true ? "Track Changes" : "Word.run";
    return { ...target, detail: tracked };
  }
  if (operation === "excel_execute_script") {
    return { ...target, detail: "Excel.run" };
  }
  if (operation === "ppt_execute_script") {
    return { ...target, detail: "PowerPoint.run" };
  }
  if (operation === "ppt_read") {
    const mode = typeof record.mode === "string" ? record.mode : "slide";
    if (mode === "outline") {
      const count = typeof record.slideCount === "number" ? record.slideCount : 0;
      return { detail: `${count} slide${count === 1 ? "" : "s"}` };
    }
    if (mode === "search") {
      const search =
        typeof record.search === "object" && record.search !== null
          ? (record.search as Record<string, unknown>)
          : null;
      const total = typeof search?.totalMatches === "number" ? search.totalMatches : 0;
      return { detail: `${total} match${total === 1 ? "" : "es"}` };
    }
    const slides = Array.isArray(record.slides)
      ? (record.slides as Array<Record<string, unknown>>)
      : [];
    const firstSlide = slides[0];
    const firstIndex =
      typeof firstSlide?.slideIndex === "number" ? firstSlide.slideIndex : undefined;
    const label = firstIndex !== undefined ? `Slide ${firstIndex + 1}` : undefined;
    const shapeCount = Array.isArray(firstSlide?.shapes) ? firstSlide.shapes.length : 0;
    const detail =
      slides.length > 1
        ? `${slides.length} slides`
        : `${shapeCount} shape${shapeCount === 1 ? "" : "s"}`;
    return {
      ...(label && firstIndex !== undefined
        ? { targetLabel: label, targetNavigate: { label, slideIndex: firstIndex } }
        : {}),
      detail,
    };
  }
  if (operation === "ppt_edit") {
    const applied = typeof record.appliedOperations === "number" ? record.appliedOperations : 0;
    const warnings = Array.isArray(record.layoutWarnings) ? record.layoutWarnings.length : 0;
    const warnNote =
      warnings > 0 ? ` · ${warnings} layout warning${warnings === 1 ? "" : "s"}` : "";
    const activeIdx =
      typeof record.activeSlideIndex === "number" ? record.activeSlideIndex : undefined;
    const label = activeIdx !== undefined ? `Slide ${activeIdx + 1}` : undefined;
    return {
      ...(label && activeIdx !== undefined
        ? { targetLabel: label, targetNavigate: { label, slideIndex: activeIdx } }
        : {}),
      detail: `${applied} edit${applied === 1 ? "" : "s"}${warnNote}`,
    };
  }
  return target;
}

const isOfficeAdapterError = Schema.is(OfficeAdapterError);
const isOfficeBridgeError = Schema.is(OfficeBridgeError);

export function resolveOfficeServerBaseOrigin(serverOrigin: string): string {
  const baseOrigin =
    serverOrigin.trim() ||
    (typeof window !== "undefined" ? window.location.origin : "https://localhost:3775");
  return baseOrigin.replace(/\/+$/, "");
}

export interface OfficeApprovalManager {
  readonly request: (
    requestId: string,
    prompt: OfficeApprovalPrompt,
    signal?: AbortSignal,
  ) => Promise<boolean>;
  readonly resolveCurrent: (approved: boolean) => void;
  readonly cancelByRequestId: (requestId: string, reason?: unknown) => boolean;
  readonly cancelAll: (reason?: unknown) => void;
  readonly size: () => number;
}

export function createOfficeApprovalManager(
  onPendingChange: (prompt: OfficeApprovalPrompt | null) => void,
): OfficeApprovalManager {
  const queue: Array<{
    readonly requestId: string;
    readonly prompt: OfficeApprovalPrompt;
    readonly resolve: (approved: boolean) => void;
    readonly reject: (error: OfficeAdapterError) => void;
    readonly detachAbort: () => void;
  }> = [];

  const emitHead = () => {
    onPendingChange(queue[0]?.prompt ?? null);
  };

  const cancelByRequestId = (requestId: string, reason?: unknown): boolean => {
    const removed: Array<(typeof queue)[number]> = [];
    for (let i = queue.length - 1; i >= 0; i -= 1) {
      if (queue[i]!.requestId === requestId) {
        removed.push(queue.splice(i, 1)[0]!);
      }
    }
    if (removed.length === 0) return false;
    emitHead();
    const abortError = createOfficeAbortError(reason);
    for (const entry of removed) {
      entry.detachAbort();
      entry.reject(abortError);
    }
    return true;
  };

  return {
    request(requestId, prompt, signal) {
      if (signal?.aborted) {
        return Promise.reject(createOfficeAbortError(signal.reason));
      }
      return new Promise<boolean>((resolve, reject) => {
        let detachAbort = () => {};
        if (signal) {
          const onAbort = () => {
            cancelByRequestId(requestId, signal.reason);
          };
          signal.addEventListener("abort", onAbort, { once: true });
          detachAbort = () => {
            signal.removeEventListener("abort", onAbort);
          };
        }
        queue.push({ requestId, prompt, resolve, reject, detachAbort });
        if (queue.length === 1) {
          emitHead();
        }
      });
    },
    resolveCurrent(approved) {
      const current = queue.shift();
      if (!current) return;
      current.detachAbort();
      emitHead();
      current.resolve(approved);
    },
    cancelByRequestId,
    cancelAll(reason) {
      if (queue.length === 0) {
        onPendingChange(null);
        return;
      }
      const drained = queue.splice(0, queue.length);
      onPendingChange(null);
      const abortError = createOfficeAbortError(reason);
      for (const entry of drained) {
        entry.detachAbort();
        entry.reject(abortError);
      }
    },
    size: () => queue.length,
  };
}

export async function handleOfficeAutomationRequest(
  adapter: OfficeHostAdapter,
  request: OfficeAutomationRequest,
  requestApproval: OfficeApprovalRequester,
  requestOptions?: {
    readonly defaultTrackChanges?: boolean;
    readonly signal?: AbortSignal;
    readonly enforceTimeout?: boolean;
  },
): Promise<Omit<OfficeAutomationResponse, "clientId" | "connectionId">> {
  const controller = new AbortController();
  const externalSignal = requestOptions?.signal;
  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
  if (requestOptions?.enforceTimeout !== false && request.timeoutMs > 0) {
    timeoutHandle = setTimeout(() => {
      controller.abort({ kind: "timeout", timeoutMs: request.timeoutMs });
    }, request.timeoutMs);
  }

  let onRaceAbort: (() => void) | null = null;

  try {
    if (controller.signal.aborted) {
      throw createOfficeAbortError(controller.signal.reason);
    }

    const guardedRequestApproval: OfficeApprovalRequester = (prompt, opts) => {
      const effectiveSignal = opts?.signal ?? controller.signal;
      if (effectiveSignal.aborted) {
        return Promise.reject(createOfficeAbortError(effectiveSignal.reason));
      }
      return new Promise<boolean>((resolve, reject) => {
        const onAbort = () => reject(createOfficeAbortError(effectiveSignal.reason));
        effectiveSignal.addEventListener("abort", onAbort, { once: true });
        requestApproval(prompt, { signal: effectiveSignal }).then(
          (approved) => {
            effectiveSignal.removeEventListener("abort", onAbort);
            if (effectiveSignal.aborted) {
              reject(createOfficeAbortError(effectiveSignal.reason));
            } else {
              resolve(approved);
            }
          },
          (err) => {
            effectiveSignal.removeEventListener("abort", onAbort);
            reject(err);
          },
        );
      });
    };

    const executionPromise = adapter.executeOperation(request.operation, request.input, {
      ...(request.requiresApproval !== undefined
        ? { requiresApproval: request.requiresApproval }
        : {}),
      ...(requestOptions?.defaultTrackChanges !== undefined
        ? { defaultTrackChanges: requestOptions.defaultTrackChanges }
        : {}),
      requestApproval: guardedRequestApproval,
      signal: controller.signal,
    });
    // Avoid unhandled rejection noise if the request aborts before the underlying host call settles.
    void executionPromise.catch(() => {});

    const abortPromise = new Promise<never>((_resolve, reject) => {
      if (controller.signal.aborted) {
        reject(createOfficeAbortError(controller.signal.reason));
        return;
      }
      onRaceAbort = () => reject(createOfficeAbortError(controller.signal.reason));
      controller.signal.addEventListener("abort", onRaceAbort, { once: true });
    });

    const result = await Promise.race([executionPromise, abortPromise]);
    return {
      requestId: request.requestId,
      ok: true,
      result,
    };
  } catch (error) {
    if (isOfficeAdapterError(error)) {
      return {
        requestId: request.requestId,
        ok: false,
        error: {
          _tag: error.errorTag,
          message: error.message,
          ...(error.detail !== undefined ? { detail: error.detail } : {}),
        },
      };
    }
    const formatted = formatOfficeHostError(error);
    return {
      requestId: request.requestId,
      ok: false,
      error: {
        _tag: "OfficeAutomationExecutionError",
        message: formatted.message,
        ...(formatted.detail !== undefined ? { detail: formatted.detail } : {}),
      },
    };
  } finally {
    if (timeoutHandle !== null) {
      clearTimeout(timeoutHandle);
      timeoutHandle = null;
    }
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
    if (onRaceAbort) {
      controller.signal.removeEventListener("abort", onRaceAbort);
      onRaceAbort = null;
    }
  }
}

function loadStoredDocumentThreadId(storageKey: string | null): string | null {
  if (!storageKey) return null;
  try {
    const raw = window.localStorage.getItem(storageKey);
    return raw && raw.trim().length > 0 ? raw.trim() : null;
  } catch {
    return null;
  }
}

function saveStoredDocumentThreadId(storageKey: string | null, threadId: string): void {
  if (!storageKey) return;
  try {
    window.localStorage.setItem(storageKey, threadId);
  } catch {
    // Ignore storage errors in sandboxed webviews.
  }
}

function clearStoredDocumentThreadId(storageKey: string | null): void {
  if (!storageKey) return;
  try {
    window.localStorage.removeItem(storageKey);
  } catch {
    // Ignore storage errors in sandboxed webviews.
  }
}

const DEFAULT_RUNTIME_APPROVAL_OPTIONS: ReadonlyArray<ProviderApprovalOption> = [
  { decision: "accept", label: "Approve" },
  { decision: "acceptForSession", label: "Always allow this session" },
  { decision: "decline", label: "Decline" },
];

function toRuntimeApprovalRequest(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "approval_request" }>,
): OfficeRuntimeApprovalRequest {
  return {
    requestId: item.requestId,
    requestKind: item.requestKind,
    prompt: item.prompt?.trim() || "Approve agent action?",
    ...(item.reason ? { reason: item.reason } : {}),
    ...(item.appName ? { appName: item.appName } : {}),
    options:
      item.options && item.options.length > 0 ? item.options : DEFAULT_RUNTIME_APPROVAL_OPTIONS,
  };
}

export function extractPendingRuntimeApprovals(
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
  runtimeRequests: ReadonlyArray<OrchestrationV2RuntimeRequest>,
): Array<OfficeRuntimeApprovalRequest> {
  const requestById = new Map(runtimeRequests.map((req) => [req.id, req]));
  const result: Array<OfficeRuntimeApprovalRequest> = [];
  for (const item of turnItems) {
    if (item.type !== "approval_request" || item.status !== "waiting") continue;
    const runtimeReq = requestById.get(item.requestId);
    if (
      runtimeReq !== undefined &&
      (runtimeReq.status !== "pending" || runtimeReq.responseCapability.type !== "live")
    ) {
      continue;
    }
    result.push(toRuntimeApprovalRequest(item));
  }
  return result;
}

export const makeScopedOfficeRpcClient = Effect.fn("officeBridge.makeScopedOfficeRpcClient")(
  function* <E>(protocolLayer: Layer.Layer<RpcClient.Protocol, E>) {
    // Keep the protocol layer scoped to the caller's Effect.scoped lifetime;
    // Effect.provide(protocolLayer) would finalize the socket as soon as makeProtocolClient returns.
    const protocolContext = yield* Layer.build(protocolLayer);
    return yield* makeProtocolClient.pipe(Effect.provide(protocolContext));
  },
);

export function startOfficeBridge(options: {
  readonly adapter: OfficeHostAdapter;
  readonly serverOrigin: string;
  readonly pairingToken: string;
  readonly initialTrackChangesDefault?: boolean;
  readonly onSnapshot: (snapshot: OfficeBridgeSnapshot) => void;
}): OfficeBridgeController {
  const clientId = OfficeAutomationClientId.make(randomId("office-addin"));
  let disposed = false;
  const inFlightRequests = new Map<
    string,
    {
      fiber: Fiber.Fiber<void, never> | null;
      serverCancelled: boolean;
    }
  >();
  let runtimeApprovals: Array<OfficeRuntimeApprovalRequest> = [];
  let activeFiber: Fiber.Fiber<void, never> | null = null;
  let unsubscribeSelection: (() => void) | null = null;

  let activeClient: OfficeWsClient | null = null;
  let activeConnectionId: OfficeAutomationConnectionId | null = null;
  let activeEnvironmentId: EnvironmentId | null = null;
  let activeDocumentUrl: string | undefined;
  let shareSelectionEnabled = true;
  let trackChangesDefaultEnabled = options.initialTrackChangesDefault ?? true;
  let allShellThreads: ReadonlyArray<OfficeThreadSummary> = [];
  let boundProjectId: ProjectId | null = null;
  let activeThreadId: ThreadId | null = null;
  let userRequestedBlankThread = false;
  let threadMessages: Array<OrchestrationV2ConversationMessage> = [];
  let threadTurnItems: Array<OrchestrationV2TurnItem> = [];
  let threadVisibleTurnItems: Array<OrchestrationV2ProjectedTurnItem> = [];
  let liveOperations: Array<OfficeOperationRecord> = [];
  let optimisticUserMessages: Array<TaskPaneMessage> = [];
  const expandedStepsByItemId = new Map<string, ReadonlyArray<CompactOfficeOperationStep>>();
  const loadingStepItemIds = new Set<string>();
  let defaultModelSelection: ModelSelection = {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    model: "claude-sonnet-4-6",
  };
  let currentProviders: ReadonlyArray<ServerProvider> = [];
  let currentServerSettings: ServerSettings | null = null;
  let currentManagedPolicy: ManagedPolicySummary | null = null;
  let canRefreshModelCatalog = false;
  let storedRuntimeMode = loadStoredRuntimeMode();
  let activeRuntimeMode: RuntimeMode = storedRuntimeMode ?? "auto-accept-edits";
  let localFavorites: ReadonlyArray<OfficeModelFavorite> = loadStoredFavorites();
  let threadSubscriptionFiber: Fiber.Fiber<void, never> | null = null;

  const currentDocThreadStorageKey = () =>
    buildDocumentThreadStorageKey({
      hostApp: options.adapter.hostApp,
      ...(snapshot.documentTitle ? { documentTitle: snapshot.documentTitle } : {}),
      ...(activeDocumentUrl ? { documentUrl: activeDocumentUrl } : {}),
    });

  const deriveProjectedState = () => {
    const projected = projectThreadHistoryToTaskPane({
      messages: threadMessages,
      turnItems: threadTurnItems,
      visibleTurnItems: threadVisibleTurnItems,
      liveOperations,
      expandedStepsByItemId,
      loadingStepItemIds,
      maxOperations: MAX_OPERATION_HISTORY,
    });
    if (optimisticUserMessages.length === 0) {
      return projected;
    }
    const existingIds = new Set(projected.messages.map((m) => m.id));
    const remainingOptimistic = optimisticUserMessages.filter((m) => !existingIds.has(m.id));
    optimisticUserMessages = remainingOptimistic;
    return remainingOptimistic.length === 0
      ? projected
      : {
          messages: [...projected.messages, ...remainingOptimistic],
          operations: projected.operations,
        };
  };

  const resetThreadLocalState = () => {
    threadMessages = [];
    threadTurnItems = [];
    threadVisibleTurnItems = [];
    liveOperations = [];
    optimisticUserMessages = [];
    runtimeApprovals = [];
    expandedStepsByItemId.clear();
    loadingStepItemIds.clear();
  };

  let snapshot: OfficeBridgeSnapshot = {
    status: "connecting",
    environmentLabel: "Local T3",
    errorMessage: null,
    reconnectErrorDetail: null,
    projects: [],
    boundProjectId: null,
    recentThreads: [],
    activeThreadId: null,
    selection: null,
    operations: [],
    pendingApproval: null,
    pendingRuntimeApproval: null,
    messages: [],
    isRunning: false,
    providers: [],
    serverSettings: null,
    managedPolicy: null,
    modelFavorites: localFavorites,
    runtimeMode: activeRuntimeMode,
    defaultRuntimeMode: null,
    availableModels: [],
    selectedModel: null,
  };

  const emit = (patch: Partial<OfficeBridgeSnapshot>) => {
    snapshot = { ...snapshot, ...patch };
    if (!disposed) {
      options.onSnapshot(snapshot);
    }
  };

  const resolveEffectiveFavorites = (
    settings: ServerSettings | null,
  ): ReadonlyArray<OfficeModelFavorite> =>
    settings?.favorites !== null && settings?.favorites !== undefined
      ? settings.favorites
      : localFavorites;

  const emitProviderCatalogState = (extra?: Partial<OfficeBridgeSnapshot>) => {
    const entries = deriveOfficeProviderEntries(
      currentProviders,
      currentServerSettings,
      boundProjectId,
    );
    const availableModels = buildAvailableOfficeModelOptions(
      entries,
      currentServerSettings?.providerModelPreferences,
    );
    const activeProvider = currentProviders.find(
      (provider) => provider.instanceId === defaultModelSelection.instanceId,
    );
    const compatible = resolveCompatibleOfficeRuntimeMode({
      runtimeMode: activeRuntimeMode,
      supportedRuntimeModes: activeProvider?.supportedRuntimeModes,
      managedPolicy: currentManagedPolicy,
    });
    activeRuntimeMode = compatible.mode;
    emit({
      providers: currentProviders,
      serverSettings: currentServerSettings,
      managedPolicy: currentManagedPolicy,
      modelFavorites: resolveEffectiveFavorites(currentServerSettings),
      runtimeMode: activeRuntimeMode,
      defaultRuntimeMode: currentServerSettings?.defaultRuntimeMode ?? null,
      availableModels,
      serverDefaultModelSelection: currentServerSettings?.defaultModelSelection ?? null,
      ...extra,
    });
  };

  const computeRecentThreads = (
    projectId: ProjectId | null,
  ): ReadonlyArray<OfficeThreadSummary> => {
    const filtered = projectId
      ? allShellThreads.filter((thread) => thread.projectId === projectId)
      : allShellThreads;
    return filtered.slice(0, 15);
  };

  const approvalManager = createOfficeApprovalManager((pendingApproval) => {
    emit({ pendingApproval });
  });

  const clearPendingInFlightRequests = (reason: unknown) => {
    inFlightRequests.clear();
    approvalManager.cancelAll(reason);
  };

  const syncHostState = async (overrides?: {
    readonly boundThreadId?: ThreadId | null;
    readonly selection?: OfficeSelectionContext | null;
    readonly shareSelection?: boolean;
    readonly trackChangesDefault?: boolean;
  }): Promise<void> => {
    if (!activeClient || !activeConnectionId || !activeEnvironmentId) return;
    const bound =
      overrides && "boundThreadId" in overrides ? overrides.boundThreadId : activeThreadId;
    const selection =
      overrides && "selection" in overrides ? overrides.selection : snapshot.selection;
    const shareSelection =
      overrides && overrides.shareSelection !== undefined
        ? overrides.shareSelection
        : shareSelectionEnabled;
    const trackChangesDefault =
      overrides && overrides.trackChangesDefault !== undefined
        ? overrides.trackChangesDefault
        : trackChangesDefaultEnabled;
    await Effect.runPromise(
      activeClient[WS_METHODS.officeAutomationUpdateState]({
        clientId,
        connectionId: activeConnectionId,
        environmentId: activeEnvironmentId,
        focused: true,
        hostApp: options.adapter.hostApp,
        ...(snapshot.documentTitle ? { documentTitle: snapshot.documentTitle } : {}),
        ...(activeDocumentUrl ? { documentUrl: activeDocumentUrl } : {}),
        boundThreadId: bound ?? null,
        selection: selection ?? null,
        shareSelection,
        ...(options.adapter.hostApp === "word" ? { trackChangesDefault } : {}),
      }).pipe(Effect.ignore),
    );
  };

  const toMessageAttachmentSummaries = (
    attachments: ReadonlyArray<ChatAttachment> | undefined,
  ): TaskPaneMessage["attachments"] =>
    attachments && attachments.length > 0
      ? attachments.map((att) => ({
          id: att.id,
          type: att.type === "image" ? "image" : "file",
          name: att.name,
          sizeBytes: att.sizeBytes,
        }))
      : undefined;

  const subscribeToThread = (client: OfficeWsClient, threadId: ThreadId) => {
    if (threadSubscriptionFiber) {
      void Effect.runPromise(Fiber.interrupt(threadSubscriptionFiber));
      threadSubscriptionFiber = null;
    }
    const stream = client[ORCHESTRATION_V2_WS_METHODS.subscribeThread]({ threadId });
    threadSubscriptionFiber = Effect.runFork(
      Stream.runForEach(stream, (item) =>
        Effect.sync(() => {
          if (item.kind === "snapshot") {
            const projection = item.projection;
            const running = projection.runs.some(
              (run) =>
                run.status === "queued" ||
                run.status === "starting" ||
                run.status === "running" ||
                run.status === "waiting",
            );
            threadMessages = [...projection.messages];
            threadTurnItems = [...projection.turnItems];
            threadVisibleTurnItems = [...projection.visibleTurnItems];
            const projected = deriveProjectedState();
            runtimeApprovals = extractPendingRuntimeApprovals(
              projection.turnItems,
              projection.runtimeRequests,
            );
            const threadModelSelection = projection.thread.modelSelection;
            if (threadModelSelection) {
              defaultModelSelection = threadModelSelection;
            }
            activeRuntimeMode = projection.thread.runtimeMode;
            allShellThreads = allShellThreads.map((entry) =>
              entry.id === projection.thread.id
                ? {
                    ...entry,
                    title: projection.thread.title,
                    ...(projection.thread.officeDocuments?.length
                      ? { officeDocuments: projection.thread.officeDocuments }
                      : {}),
                  }
                : entry,
            );
            emit({
              messages: projected.messages,
              operations: projected.operations,
              isRunning: running,
              pendingRuntimeApproval: runtimeApprovals[0] ?? null,
              recentThreads: computeRecentThreads(boundProjectId),
              runtimeMode: activeRuntimeMode,
              ...(threadModelSelection ? { selectedModel: threadModelSelection } : {}),
            });
          } else if (item.kind === "event") {
            const domainEvent = item.event;
            if (domainEvent.type === "message.updated") {
              const message = domainEvent.payload;
              if (message.role !== "user" && message.role !== "assistant") return;
              const existingIndex = threadMessages.findIndex((m) => m.id === message.id);
              if (existingIndex >= 0) {
                threadMessages[existingIndex] = message;
              } else {
                threadMessages.push(message);
              }
              const projected = deriveProjectedState();
              emit({ messages: projected.messages, operations: projected.operations });
            } else if (domainEvent.type === "turn-item.updated") {
              const turnItem = domainEvent.payload;
              const existingIndex = threadTurnItems.findIndex((entry) => entry.id === turnItem.id);
              if (existingIndex >= 0) {
                threadTurnItems[existingIndex] = turnItem;
              } else {
                threadTurnItems.push(turnItem);
              }
              const visibleIndex = threadVisibleTurnItems.findIndex(
                (entry) => entry.item.id === turnItem.id,
              );
              if (visibleIndex >= 0) {
                threadVisibleTurnItems[visibleIndex] = {
                  ...threadVisibleTurnItems[visibleIndex]!,
                  item: turnItem,
                };
              }
              if (turnItem.type === "approval_request") {
                if (turnItem.status === "waiting") {
                  const next = toRuntimeApprovalRequest(turnItem);
                  const idx = runtimeApprovals.findIndex(
                    (entry) => entry.requestId === next.requestId,
                  );
                  runtimeApprovals =
                    idx >= 0
                      ? runtimeApprovals.map((entry, i) => (i === idx ? next : entry))
                      : [...runtimeApprovals, next];
                } else {
                  runtimeApprovals = runtimeApprovals.filter(
                    (entry) => entry.requestId !== turnItem.requestId,
                  );
                }
              }
              const projected = deriveProjectedState();
              emit({
                messages: projected.messages,
                operations: projected.operations,
                pendingRuntimeApproval: runtimeApprovals[0] ?? null,
              });
            } else if (domainEvent.type === "thread.runtime-mode-updated") {
              activeRuntimeMode = domainEvent.payload.runtimeMode;
              emit({ runtimeMode: activeRuntimeMode });
            } else if (
              domainEvent.type === "thread.model-selection-updated" ||
              domainEvent.type === "thread.provider-switched"
            ) {
              const nextSelection = domainEvent.payload.modelSelection;
              if (nextSelection) {
                defaultModelSelection = nextSelection;
                emit({ selectedModel: nextSelection });
              }
            } else if (domainEvent.type === "thread.metadata-updated") {
              const updated = domainEvent.payload;
              allShellThreads = allShellThreads.map((entry) =>
                entry.id === updated.id
                  ? {
                      ...entry,
                      title: updated.title,
                      ...(updated.officeDocuments?.length
                        ? { officeDocuments: updated.officeDocuments }
                        : {}),
                    }
                  : entry,
              );
              emit({ recentThreads: computeRecentThreads(boundProjectId) });
            } else if (domainEvent.type === "runtime-request.updated") {
              const req = domainEvent.payload;
              if (req.status !== "pending" || req.responseCapability.type !== "live") {
                runtimeApprovals = runtimeApprovals.filter((entry) => entry.requestId !== req.id);
                emit({ pendingRuntimeApproval: runtimeApprovals[0] ?? null });
              }
            } else if (domainEvent.type === "run.created" || domainEvent.type === "run.updated") {
              const status = domainEvent.payload.status;
              const running =
                status === "queued" ||
                status === "starting" ||
                status === "running" ||
                status === "waiting";
              emit({ isRunning: running });
            }
          }
        }),
      ).pipe(
        Effect.catchCause((cause) => {
          if (Cause.hasInterruptsOnly(cause)) {
            return Effect.void;
          }
          return Effect.sync(() => {
            emit({
              isRunning: false,
              errorMessage: `Thread stream error: ${Cause.pretty(cause)}`,
            });
          });
        }),
      ),
    );
  };

  const runBridgeSession = Effect.fn("officeBridge.runBridgeSession")(function* (
    onConnected: () => void,
  ) {
    const emptyDocInfo: OfficeHostDocumentInfo = {};
    const docInfo = yield* Effect.tryPromise({
      try: () => options.adapter.getDocumentInfo(),
      catch: () => new OfficeBridgeError({ message: "Could not read document info." }),
    }).pipe(Effect.orElseSucceed(() => emptyDocInfo));

    activeDocumentUrl = docInfo.documentUrl;
    emit({
      ...(docInfo.documentTitle ? { documentTitle: docInfo.documentTitle } : {}),
      ...(docInfo.documentUrl ? { documentUrl: docInfo.documentUrl } : {}),
      selection: docInfo.selection ?? null,
    });

    const auth = yield* Effect.tryPromise({
      try: () =>
        authenticateOfficeBridgeOrigin({
          serverOrigin: options.serverOrigin,
          pairingToken: options.pairingToken,
        }),
      catch: (cause) =>
        isOfficeBridgeError(cause)
          ? cause
          : new OfficeBridgeError({
              message: cause instanceof Error ? cause.message : String(cause),
            }),
    });

    const socketUrl = buildOfficeBridgeSocketUrl({
      serverOrigin: options.serverOrigin,
      ...(auth.wsTicket ? { wsTicket: auth.wsTicket } : {}),
    });

    const protocolLayer = RpcClient.layerProtocolSocket({
      retryTransientErrors: true,
    }).pipe(
      Layer.provide(Socket.layerWebSocket(socketUrl)),
      Layer.provide(Socket.layerWebSocketConstructorGlobal),
      Layer.provide(RpcSerialization.layerJson),
    );

    yield* Effect.scoped(
      Effect.gen(function* () {
        const client = yield* makeScopedOfficeRpcClient(protocolLayer);
        activeClient = client;

        const config = yield* client[WS_METHODS.serverGetConfig]({});
        const environmentId: EnvironmentId = config.environment.environmentId;
        activeEnvironmentId = environmentId;
        currentProviders = config.providers;
        currentServerSettings = config.settings;
        currentManagedPolicy = config.managedPolicy ?? null;
        canRefreshModelCatalog = config.environment.capabilities.modelCatalogRefresh === true;
        if (storedRuntimeMode === null) {
          activeRuntimeMode = config.settings.defaultRuntimeMode ?? "auto-accept-edits";
        }
        const initialEntries = deriveOfficeProviderEntries(
          currentProviders,
          currentServerSettings,
          boundProjectId,
        );
        const availableModels = buildAvailableOfficeModelOptions(
          initialEntries,
          currentServerSettings.providerModelPreferences,
        );
        const serverDefaultModelSelection = config.settings?.defaultModelSelection ?? null;
        const resolvedInitial = resolveInitialOfficeModelSelection({
          availableModels,
          storedSelection: loadStoredModelSelection(),
          serverDefault: serverDefaultModelSelection,
        });
        if (resolvedInitial) {
          defaultModelSelection = resolvedInitial;
        }

        emitProviderCatalogState({
          environmentLabel: config.environment.label || "AnyWork Server",
          selectedModel: defaultModelSelection,
        });

        yield* Effect.forkChild(
          Stream.runForEach(
            client[WS_METHODS.subscribeServerConfig]({ providerStatusDeltas: true }),
            (configEvent) =>
              Effect.sync(() => {
                if (configEvent.type === "snapshot") {
                  currentProviders = configEvent.config.providers;
                  currentServerSettings = configEvent.config.settings;
                  currentManagedPolicy = configEvent.config.managedPolicy ?? null;
                  canRefreshModelCatalog =
                    configEvent.config.environment.capabilities.modelCatalogRefresh === true;
                  emitProviderCatalogState({
                    environmentLabel: configEvent.config.environment.label || "AnyWork Server",
                  });
                } else if (configEvent.type === "providerStatuses") {
                  currentProviders = configEvent.payload.providers;
                  emitProviderCatalogState();
                } else if (configEvent.type === "providerStatusDeltas") {
                  currentProviders = applyServerProviderDeltas(
                    currentProviders,
                    configEvent.payload.providers,
                  );
                  emitProviderCatalogState();
                } else if (configEvent.type === "settingsUpdated") {
                  currentServerSettings = configEvent.payload.settings;
                  emitProviderCatalogState();
                }
              }),
          ).pipe(Effect.ignore),
        );

        const shellEvent = yield* client[ORCHESTRATION_V2_WS_METHODS.subscribeShell]({}).pipe(
          Stream.take(1),
          Stream.runHead,
          Effect.orElseSucceed(() => null),
        );
        if (shellEvent && shellEvent._tag === "Some" && shellEvent.value.kind === "snapshot") {
          const projects: Array<OfficeProjectOption> = shellEvent.value.snapshot.projects.map(
            (project) => ({
              id: project.id,
              title: project.title,
              workspaceRoot: project.workspaceRoot,
            }),
          );
          allShellThreads = shellEvent.value.snapshot.threads
            .filter(
              (thread) => thread.archivedAt === null && thread.lineage.parentThreadId === null,
            )
            .map((thread) => ({
              id: thread.id,
              projectId: thread.projectId,
              title: thread.title,
              updatedAt: String(thread.updatedAt),
              ...(thread.officeDocuments?.length
                ? { officeDocuments: thread.officeDocuments }
                : {}),
            }))
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

          const matchedProject = matchProjectForDocument(
            docInfo.documentUrl,
            projects,
            loadStoredProjectId(),
          );
          boundProjectId = matchedProject?.id ?? null;
          emit({
            projects,
            boundProjectId,
            recentThreads: computeRecentThreads(boundProjectId),
          });
        }

        const selectionQueue = yield* Queue.unbounded<OfficeSelectionContext | null>();

        const hostCapabilities = options.adapter.hostCapabilities;
        const officeStream = client[WS_METHODS.officeAutomationConnect]({
          clientId,
          environmentId,
          hostApp: options.adapter.hostApp,
          hostPlatform: options.adapter.hostPlatform,
          ...(docInfo.documentTitle ? { documentTitle: docInfo.documentTitle } : {}),
          ...(docInfo.documentUrl ? { documentUrl: docInfo.documentUrl } : {}),
          ...(activeThreadId ? { boundThreadId: activeThreadId } : {}),
          shareSelection: shareSelectionEnabled,
          ...(options.adapter.hostApp === "word"
            ? { trackChangesDefault: trackChangesDefaultEnabled }
            : {}),
          supportedOperations: [...options.adapter.supportedOperations],
          ...(hostCapabilities && hostCapabilities.length > 0
            ? { hostCapabilities: [...hostCapabilities] }
            : {}),
        });

        yield* Stream.runForEach(officeStream, (event) =>
          Effect.gen(function* () {
            if (event.type === "connected") {
              activeConnectionId = event.connectionId;
              onConnected();
              const matchedProject = matchProjectForDocument(
                docInfo.documentUrl,
                snapshot.projects,
                loadStoredProjectId(),
                event.matchedProjectId,
              );
              if (matchedProject && matchedProject.id !== boundProjectId) {
                boundProjectId = matchedProject.id;
              }
              if (activeThreadId === null && !userRequestedBlankThread) {
                const resumed = findAutoResumeThread({
                  threads: allShellThreads,
                  hostApp: options.adapter.hostApp,
                  ...(snapshot.documentTitle ? { documentTitle: snapshot.documentTitle } : {}),
                  ...(activeDocumentUrl ? { documentUrl: activeDocumentUrl } : {}),
                  storedThreadId: loadStoredDocumentThreadId(currentDocThreadStorageKey()),
                });
                if (resumed) {
                  activeThreadId = resumed.id;
                  saveStoredDocumentThreadId(currentDocThreadStorageKey(), resumed.id);
                  if (snapshot.projects.some((project) => project.id === resumed.projectId)) {
                    boundProjectId = resumed.projectId;
                  }
                }
              }
              emit({
                status: "connected",
                errorMessage: null,
                reconnectErrorDetail: null,
                boundProjectId,
                activeThreadId,
                recentThreads: computeRecentThreads(boundProjectId),
              });
              const connectionId = event.connectionId;

              yield* client[WS_METHODS.officeAutomationUpdateState]({
                clientId,
                connectionId,
                environmentId,
                focused: true,
                hostApp: options.adapter.hostApp,
                ...(snapshot.documentTitle ? { documentTitle: snapshot.documentTitle } : {}),
                ...(docInfo.documentUrl ? { documentUrl: docInfo.documentUrl } : {}),
                boundThreadId: activeThreadId,
                selection: snapshot.selection,
                shareSelection: shareSelectionEnabled,
                ...(options.adapter.hostApp === "word"
                  ? { trackChangesDefault: trackChangesDefaultEnabled }
                  : {}),
              }).pipe(Effect.ignore);

              yield* client[WS_METHODS.officeAutomationHeartbeat]({
                clientId,
                connectionId,
              }).pipe(Effect.ignore);

              yield* Effect.forkChild(
                Effect.forever(
                  Effect.sleep(Duration.millis(OFFICE_HEARTBEAT_INTERVAL_MS)).pipe(
                    Effect.andThen(
                      client[WS_METHODS.officeAutomationHeartbeat]({
                        clientId,
                        connectionId,
                      }).pipe(Effect.ignore),
                    ),
                  ),
                ),
              );

              if (activeThreadId) {
                subscribeToThread(client, activeThreadId);
              }

              unsubscribeSelection?.();
              const unsub = yield* Effect.tryPromise({
                try: () =>
                  options.adapter.subscribeSelectionChanged((nextSelection) => {
                    emit({ selection: nextSelection });
                    Queue.offerUnsafe(selectionQueue, nextSelection);
                  }),
                catch: () => new OfficeBridgeError({ message: "Selection subscription failed." }),
              }).pipe(Effect.orElseSucceed(() => () => {}));
              unsubscribeSelection = unsub;

              yield* Effect.forkChild(
                Effect.forever(
                  Queue.take(selectionQueue).pipe(
                    Effect.flatMap((nextSelection) =>
                      client[WS_METHODS.officeAutomationUpdateState]({
                        clientId,
                        connectionId,
                        environmentId,
                        focused: true,
                        hostApp: options.adapter.hostApp,
                        ...(snapshot.documentTitle
                          ? { documentTitle: snapshot.documentTitle }
                          : {}),
                        ...(docInfo.documentUrl ? { documentUrl: docInfo.documentUrl } : {}),
                        boundThreadId: activeThreadId,
                        selection: nextSelection,
                        shareSelection: shareSelectionEnabled,
                        ...(options.adapter.hostApp === "word"
                          ? { trackChangesDefault: trackChangesDefaultEnabled }
                          : {}),
                      }).pipe(Effect.ignore),
                    ),
                  ),
                ),
              );
              return;
            }

            if (event.type === "cancel") {
              const active = inFlightRequests.get(event.requestId);
              if (active) {
                active.serverCancelled = true;
                if (active.fiber) {
                  yield* Effect.forkChild(Fiber.interrupt(active.fiber));
                }
              }
              approvalManager.cancelByRequestId(event.requestId, event.reason);
              const cancelErrorMessage = createOfficeAbortError(event.reason).message;
              liveOperations = liveOperations.map((entry) =>
                entry.id === event.requestId && entry.status === "running"
                  ? {
                      ...entry,
                      status: "error",
                      errorMessage: cancelErrorMessage,
                    }
                  : entry,
              );
              emit({
                operations: deriveProjectedState().operations,
              });
              return;
            }

            if (event.type === "request") {
              const opId = event.request.requestId;
              const initialTarget = extractRequestTarget(event.request);
              const anchor = resolveOperationAnchor(snapshot.messages);
              const pendingRecord: OfficeOperationRecord = {
                id: opId,
                operation: event.request.operation,
                status: "running",
                ...anchor,
                ...initialTarget,
              };
              liveOperations = [
                ...liveOperations.slice(-(MAX_OPERATION_HISTORY - 1)),
                pendingRecord,
              ];
              emit({
                operations: deriveProjectedState().operations,
              });

              // Fork request execution so the event stream keeps consuming subsequent
              // `cancel` events and non-blocking reads while an approval card is pending.
              let completed = false;
              const requestEntry: {
                fiber: Fiber.Fiber<void, never> | null;
                serverCancelled: boolean;
              } = {
                fiber: null,
                serverCancelled: false,
              };
              inFlightRequests.set(opId, requestEntry);

              requestEntry.fiber = yield* Effect.forkChild(
                Effect.gen(function* () {
                  const responsePayload = yield* Effect.promise((signal) =>
                    handleOfficeAutomationRequest(
                      options.adapter,
                      event.request,
                      (prompt, reqOpts) =>
                        approvalManager.request(opId, prompt, reqOpts?.signal ?? signal),
                      {
                        ...(options.adapter.hostApp === "word"
                          ? { defaultTrackChanges: trackChangesDefaultEnabled }
                          : {}),
                        signal,
                      },
                    ),
                  );
                  completed = true;

                  const resultMeta = responsePayload.ok
                    ? summarizeOperationResult(event.request.operation, responsePayload.result)
                    : {};
                  liveOperations = liveOperations.map((entry) =>
                    entry.id === opId
                      ? {
                          ...entry,
                          ...resultMeta,
                          status: responsePayload.ok ? "done" : "error",
                          ...(responsePayload.error
                            ? { errorMessage: responsePayload.error.message }
                            : {}),
                        }
                      : entry,
                  );
                  emit({
                    operations: deriveProjectedState().operations,
                  });

                  if (!requestEntry.serverCancelled) {
                    yield* client[WS_METHODS.officeAutomationRespond]({
                      clientId,
                      connectionId: event.connectionId,
                      ...responsePayload,
                    }).pipe(Effect.ignore);
                  }
                }).pipe(
                  Effect.ensuring(
                    Effect.sync(() => {
                      inFlightRequests.delete(opId);
                      if (!completed) {
                        approvalManager.cancelByRequestId(opId, "interrupted");
                      }
                    }),
                  ),
                ),
              );
            }
          }),
        );
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            clearPendingInFlightRequests("disconnected");
            activeClient = null;
            activeConnectionId = null;
            unsubscribeSelection?.();
            unsubscribeSelection = null;
          }),
        ),
      ),
    );
  });

  const isDisposed = () => disposed;

  const runBridge: Effect.Effect<void, never> = Effect.gen(function* () {
    let backoffMs = 1_000;
    while (!isDisposed()) {
      const outcome = yield* Effect.exit(
        runBridgeSession(() => {
          backoffMs = 1_000;
        }),
      );
      if (isDisposed()) return;
      if (outcome._tag === "Failure") {
        if (Cause.hasInterruptsOnly(outcome.cause)) {
          return;
        }
        const failure = Cause.squash(outcome.cause);
        if (isOfficeBridgeError(failure) && failure.nonRetryable) {
          emit({ status: "error", errorMessage: failure.message, reconnectErrorDetail: null });
          return;
        }
        const message = failure instanceof Error ? failure.message : Cause.pretty(outcome.cause);
        emit({ status: "connecting", errorMessage: null, reconnectErrorDetail: message });
      } else {
        emit({ status: "connecting", errorMessage: null, reconnectErrorDetail: null });
      }
      yield* Effect.sleep(Duration.millis(backoffMs));
      backoffMs = Math.min(backoffMs * 2, 15_000);
    }
  });

  let disconnectSentForConnectionId: OfficeAutomationConnectionId | null = null;
  const notifyDisconnect = () => {
    const client = activeClient;
    const connectionId = activeConnectionId;
    if (!client || !connectionId || disconnectSentForConnectionId === connectionId) return;
    disconnectSentForConnectionId = connectionId;
    void Effect.runPromise(
      client[WS_METHODS.officeAutomationDisconnect]({
        clientId,
        connectionId,
      }).pipe(Effect.ignore),
    );
  };

  const handleWindowUnload = () => {
    notifyDisconnect();
  };
  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", handleWindowUnload);
    window.addEventListener("beforeunload", handleWindowUnload);
  }

  activeFiber = Effect.runFork(runBridge);

  return {
    async sendMessage(text, includeSelection, attachments = []) {
      if (!activeClient) {
        emit({ errorMessage: "Not connected to T3 server." });
        return;
      }
      shareSelectionEnabled = includeSelection;
      userRequestedBlankThread = false;
      const messageId = MessageId.make(randomId("msg"));
      const commandId = CommandId.make(randomId("cmd"));
      const attachmentList = [...attachments];
      const attachmentSummaries = toMessageAttachmentSummaries(attachmentList);
      const optimisticMessage: TaskPaneMessage = {
        id: messageId,
        role: "user",
        text,
        ...(attachmentSummaries ? { attachments: attachmentSummaries } : {}),
      };
      optimisticUserMessages = [...optimisticUserMessages, optimisticMessage];

      emit({
        messages: deriveProjectedState().messages,
        isRunning: true,
        errorMessage: null,
      });

      try {
        if (!activeThreadId) {
          if (!boundProjectId) {
            emit({
              isRunning: false,
              errorMessage: "Create or open a Project in AnyWork before starting a thread.",
            });
            return;
          }
          const newThreadId = ThreadId.make(randomId("office-thread"));
          const hostName = hostDisplayName(options.adapter.hostApp);
          const title = snapshot.documentTitle
            ? `${hostName}: ${snapshot.documentTitle}`
            : `${hostName} Assistant`;
          const officeDocument = snapshot.documentTitle?.trim()
            ? {
                hostApp: options.adapter.hostApp,
                documentTitle: snapshot.documentTitle.trim(),
                ...(activeDocumentUrl ? { documentUrl: activeDocumentUrl } : {}),
              }
            : undefined;
          // Bind the new threadId to the broker BEFORE launching so turn 1 immediately injects server-side <office_context>.
          await syncHostState({ boundThreadId: newThreadId, shareSelection: includeSelection });
          try {
            // Create the thread BEFORE subscribing so subscribeThread never races with thread creation.
            await Effect.runPromise(
              activeClient[ORCHESTRATION_V2_WS_METHODS.launchThread]({
                commandId,
                creationSource: "web",
                threadId: newThreadId,
                projectId: boundProjectId,
                title,
                generateTitle: true,
                modelSelection: defaultModelSelection,
                runtimeMode: resolveCompatibleOfficeRuntimeMode({
                  runtimeMode: activeRuntimeMode,
                  supportedRuntimeModes: currentProviders.find(
                    (provider) => provider.instanceId === defaultModelSelection.instanceId,
                  )?.supportedRuntimeModes,
                  managedPolicy: currentManagedPolicy,
                }).mode,
                interactionMode: "default",
                workspaceStrategy: { type: "root" },
                ...(officeDocument ? { officeDocument } : {}),
                initialMessage: {
                  messageId,
                  text,
                  attachments: attachmentList,
                },
              }),
            );
          } catch (launchError) {
            await syncHostState({ boundThreadId: null });
            throw launchError;
          }
          activeThreadId = newThreadId;
          saveStoredDocumentThreadId(currentDocThreadStorageKey(), newThreadId);
          const nowIso = new Date().toISOString();
          allShellThreads = [
            {
              id: newThreadId,
              projectId: boundProjectId,
              title,
              updatedAt: nowIso,
              ...(officeDocument
                ? {
                    officeDocuments: [
                      {
                        hostApp: officeDocument.hostApp,
                        documentTitle: officeDocument.documentTitle,
                        documentUrl: officeDocument.documentUrl ?? null,
                        workspaceRelativePath: null,
                        lastActiveAt: nowIso,
                      },
                    ],
                  }
                : {}),
            },
            ...allShellThreads.filter((thread) => thread.id !== newThreadId),
          ];
          emit({
            activeThreadId: newThreadId,
            recentThreads: computeRecentThreads(boundProjectId),
          });
          subscribeToThread(activeClient, newThreadId);
          return;
        }

        await syncHostState({ boundThreadId: activeThreadId, shareSelection: includeSelection });
        await Effect.runPromise(
          activeClient[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
            type: "message.dispatch",
            commandId,
            createdBy: "user",
            creationSource: "web",
            threadId: activeThreadId,
            messageId,
            text,
            attachments: attachmentList,
            dispatchMode: { type: "start_immediately" },
          }),
        );
      } catch (error) {
        emit({
          isRunning: false,
          errorMessage: error instanceof Error ? error.message : String(error),
        });
      }
    },
    setShareSelection(enabled) {
      shareSelectionEnabled = enabled;
      void syncHostState({ shareSelection: enabled });
    },
    setTrackChangesDefault(enabled) {
      trackChangesDefaultEnabled = enabled;
      void syncHostState({ trackChangesDefault: enabled });
    },
    async uploadAttachment(file) {
      if (!activeClient) {
        throw new Error("Not connected to T3 server.");
      }
      const classified = classifyOfficeUploadFile(file);
      if (!classified.ok) {
        throw new Error(
          classified.reason === "empty"
            ? "Cannot upload an empty file."
            : `${file.name} exceeds the attachment size limit.`,
        );
      }
      const name = file.name.trim() || "attachment";
      const minted = await Effect.runPromise(
        activeClient[WS_METHODS.attachmentsCreateUploadUrl](
          classified.kind === "image"
            ? {
                type: "image",
                name,
                mimeType: classified.mimeType as
                  | "image/gif"
                  | "image/jpeg"
                  | "image/png"
                  | "image/webp",
                sizeBytes: file.size,
              }
            : {
                type: "file",
                name,
                mimeType: classified.mimeType,
                sizeBytes: file.size,
              },
        ),
      );

      const uploadUrl = `${resolveOfficeServerBaseOrigin(options.serverOrigin)}${minted.relativeUrl}`;
      const uploadRes = await fetch(uploadUrl, {
        method: "POST",
        headers: {
          "Content-Type": classified.mimeType,
        },
        body: file,
        credentials: "include",
      });
      if (!uploadRes.ok) {
        await Effect.runPromise(
          activeClient[WS_METHODS.attachmentsDelete]({
            attachmentId: minted.attachmentId,
          }).pipe(Effect.ignore),
        );
        const detail = await uploadRes.text().catch(() => "");
        throw new Error(detail.trim() || `Attachment upload failed (${uploadRes.status}).`);
      }

      if (classified.kind === "image") {
        return {
          type: "image",
          id: ChatAttachmentId.make(minted.attachmentId),
          name,
          mimeType: classified.mimeType,
          sizeBytes: file.size,
        };
      }
      return {
        type: "file",
        id: ChatAttachmentId.make(minted.attachmentId),
        name,
        mimeType: classified.mimeType,
        sizeBytes: file.size,
      };
    },
    async deleteAttachment(attachmentId) {
      if (!activeClient) return;
      await Effect.runPromise(
        activeClient[WS_METHODS.attachmentsDelete]({ attachmentId }).pipe(Effect.ignore),
      );
    },
    async stopRun() {
      if (!activeClient || !activeThreadId) return;
      await Effect.runPromise(
        activeClient[ORCHESTRATION_V2_WS_METHODS.forceStopThread]({
          threadId: activeThreadId,
        }).pipe(Effect.ignore),
      );
      emit({ isRunning: false });
    },
    resetThread() {
      if (threadSubscriptionFiber) {
        void Effect.runPromise(Fiber.interrupt(threadSubscriptionFiber));
        threadSubscriptionFiber = null;
      }
      userRequestedBlankThread = true;
      clearStoredDocumentThreadId(currentDocThreadStorageKey());
      activeThreadId = null;
      resetThreadLocalState();
      const defaultProvider = currentProviders.find(
        (provider) => provider.instanceId === defaultModelSelection.instanceId,
      );
      activeRuntimeMode = resolveCompatibleOfficeRuntimeMode({
        runtimeMode:
          storedRuntimeMode ?? currentServerSettings?.defaultRuntimeMode ?? "auto-accept-edits",
        supportedRuntimeModes: defaultProvider?.supportedRuntimeModes,
        managedPolicy: currentManagedPolicy,
      }).mode;
      void syncHostState({ boundThreadId: null });
      emit({
        activeThreadId: null,
        messages: [],
        operations: [],
        pendingRuntimeApproval: null,
        runtimeMode: activeRuntimeMode,
        isRunning: false,
        errorMessage: null,
      });
    },
    openThread(threadId) {
      if (!activeClient) return;
      userRequestedBlankThread = false;
      activeThreadId = threadId;
      saveStoredDocumentThreadId(currentDocThreadStorageKey(), threadId);
      resetThreadLocalState();
      void syncHostState({ boundThreadId: threadId });
      emit({
        activeThreadId: threadId,
        messages: [],
        operations: [],
        pendingRuntimeApproval: null,
        isRunning: false,
        errorMessage: null,
      });
      subscribeToThread(activeClient, threadId);
    },
    selectProject(projectId) {
      boundProjectId = projectId;
      saveStoredProjectId(projectId);
      emitProviderCatalogState({
        boundProjectId: projectId,
        recentThreads: computeRecentThreads(projectId),
      });
    },
    selectModel(selection) {
      const previousInstanceId = defaultModelSelection.instanceId;
      defaultModelSelection = selection;
      saveStoredModelSelection(selection);
      const nextProvider = currentProviders.find(
        (provider) => provider.instanceId === selection.instanceId,
      );
      const compatible = resolveCompatibleOfficeRuntimeMode({
        runtimeMode: activeRuntimeMode,
        supportedRuntimeModes: nextProvider?.supportedRuntimeModes,
        managedPolicy: currentManagedPolicy,
      });
      activeRuntimeMode = compatible.mode;
      emit({ selectedModel: selection, runtimeMode: activeRuntimeMode });
      if (activeClient && activeThreadId) {
        const commandType =
          previousInstanceId === selection.instanceId
            ? ("thread.model-selection.set" as const)
            : ("provider.switch" as const);
        void Effect.runPromise(
          activeClient[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
            type: commandType,
            commandId: CommandId.make(randomId("cmd")),
            threadId: activeThreadId,
            modelSelection: selection,
          }).pipe(Effect.ignore),
        );
      }
    },
    async toggleFavoriteModel(instanceId, model) {
      const current = resolveEffectiveFavorites(currentServerSettings);
      const exists = current.some(
        (entry) => entry.provider === instanceId && entry.model === model,
      );
      const nextFavorite = !exists;
      const optimistic: ReadonlyArray<OfficeModelFavorite> = nextFavorite
        ? [...current, { provider: instanceId, model }]
        : current.filter((entry) => entry.provider !== instanceId || entry.model !== model);
      localFavorites = optimistic;
      saveStoredFavorites(optimistic);
      if (currentServerSettings) {
        currentServerSettings = {
          ...currentServerSettings,
          favorites: [...optimistic],
        };
      }
      emit({ modelFavorites: optimistic });
      if (!activeClient) return;
      const updated = await Effect.runPromise(
        activeClient[WS_METHODS.serverUpdateSettings]({
          patch: {
            setModelFavorites: [{ provider: instanceId, model, favorite: nextFavorite }],
          },
        }).pipe(Effect.orElseSucceed(() => null)),
      );
      if (updated) {
        currentServerSettings = updated;
        const resolved = resolveEffectiveFavorites(updated);
        localFavorites = resolved;
        saveStoredFavorites(resolved);
        emitProviderCatalogState();
      }
    },
    selectRuntimeMode(mode) {
      const activeProvider = currentProviders.find(
        (provider) => provider.instanceId === defaultModelSelection.instanceId,
      );
      const compatible = resolveCompatibleOfficeRuntimeMode({
        runtimeMode: mode,
        supportedRuntimeModes: activeProvider?.supportedRuntimeModes,
        managedPolicy: currentManagedPolicy,
      });
      if (compatible.isModeDenied(mode)) return;
      activeRuntimeMode = compatible.mode;
      storedRuntimeMode = compatible.mode;
      saveStoredRuntimeMode(compatible.mode);
      emit({ runtimeMode: activeRuntimeMode });
      if (activeClient && activeThreadId) {
        void Effect.runPromise(
          activeClient[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
            type: "thread.runtime-mode.set",
            commandId: CommandId.make(randomId("cmd")),
            threadId: activeThreadId,
            runtimeMode: activeRuntimeMode,
          }).pipe(Effect.ignore),
        );
      }
    },
    refreshModelCatalog() {
      if (!activeClient || !canRefreshModelCatalog) return;
      void Effect.runPromise(
        activeClient[WS_METHODS.serverRefreshProviders]({
          modelCatalogOnly: true,
        }).pipe(Effect.ignore),
      );
    },
    async navigate(target) {
      await options.adapter.navigate({
        ...(target.sheetName ? { sheetName: target.sheetName } : {}),
        ...(target.address ? { address: target.address } : {}),
        ...(target.namedRange ? { namedRange: target.namedRange } : {}),
        ...(target.tableName ? { tableName: target.tableName } : {}),
        ...(target.paragraphIndex !== undefined ? { paragraphIndex: target.paragraphIndex } : {}),
        ...(target.tableIndex !== undefined ? { tableIndex: target.tableIndex } : {}),
        ...(target.rowIndex !== undefined ? { rowIndex: target.rowIndex } : {}),
        ...(target.commentId ? { commentId: target.commentId } : {}),
        ...(target.headingText ? { headingText: target.headingText } : {}),
        ...(target.slideIndex !== undefined ? { slideIndex: target.slideIndex } : {}),
        ...(target.shapeId ? { shapeId: target.shapeId } : {}),
      });
      const nextSelection = await options.adapter.getSelection().catch(() => snapshot.selection);
      emit({ selection: nextSelection });
      void syncHostState({ selection: nextSelection });
    },
    async loadOperationSteps(entry) {
      if (!activeClient || !entry.turnItemId) return;
      const itemId = entry.turnItemId;
      if (expandedStepsByItemId.has(itemId) || loadingStepItemIds.has(itemId)) return;
      const targetThreadId = entry.sourceThreadId
        ? ThreadId.make(entry.sourceThreadId)
        : activeThreadId;
      if (!targetThreadId) return;
      const requestThreadId = activeThreadId;
      loadingStepItemIds.add(itemId);
      emit({ operations: deriveProjectedState().operations });
      try {
        const res = await Effect.runPromise(
          activeClient[ORCHESTRATION_V2_WS_METHODS.getTurnItem]({
            threadId: targetThreadId,
            itemId: TurnItemId.make(itemId),
          }),
        );
        if (disposed || activeThreadId !== requestThreadId) return;
        if (res.item?.type === "dynamic_tool") {
          const extracted = extractAllOfficeOperationSteps({
            toolName: res.item.toolName,
            input: res.item.input,
            output: res.item.output,
          });
          if (extracted && extracted.steps.length > 0) {
            expandedStepsByItemId.set(itemId, extracted.steps);
          }
        }
      } catch {
        // Keep the compact steps visible if detail fetch fails or item was pruned.
      } finally {
        loadingStepItemIds.delete(itemId);
        if (!disposed && activeThreadId === requestThreadId) {
          emit({ operations: deriveProjectedState().operations });
        }
      }
    },
    resolveApproval(approved) {
      approvalManager.resolveCurrent(approved);
    },
    async respondToRuntimeApproval(requestId, decision) {
      if (!activeClient || !activeThreadId) return;
      const previous = runtimeApprovals;
      runtimeApprovals = runtimeApprovals.filter((entry) => entry.requestId !== requestId);
      emit({ pendingRuntimeApproval: runtimeApprovals[0] ?? null });
      try {
        await Effect.runPromise(
          activeClient[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
            type: "runtime-request.respond",
            commandId: CommandId.make(randomId("cmd")),
            threadId: activeThreadId,
            requestId,
            decision,
          }),
        );
      } catch (error) {
        runtimeApprovals = previous;
        emit({
          pendingRuntimeApproval: runtimeApprovals[0] ?? null,
          errorMessage: error instanceof Error ? error.message : String(error),
        });
      }
    },
    dispose() {
      disposed = true;
      if (typeof window !== "undefined") {
        window.removeEventListener("pagehide", handleWindowUnload);
        window.removeEventListener("beforeunload", handleWindowUnload);
      }
      notifyDisconnect();
      clearPendingInFlightRequests("disconnected");
      unsubscribeSelection?.();
      unsubscribeSelection = null;
      if (threadSubscriptionFiber) {
        void Effect.runPromise(Fiber.interrupt(threadSubscriptionFiber));
        threadSubscriptionFiber = null;
      }
      if (activeFiber) {
        void Effect.runPromise(Fiber.interrupt(activeFiber));
        activeFiber = null;
      }
      activeClient = null;
      activeConnectionId = null;
    },
  };
}
