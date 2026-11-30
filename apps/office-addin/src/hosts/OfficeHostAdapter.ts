import type {
  OfficeAutomationOperation,
  OfficeHostApp,
  OfficeHostPlatform,
  OfficeSelectionContext,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import type { OfficeRequirementSetSupport } from "./officeGlobal.d.ts";

export class OfficeAdapterError extends Schema.TaggedError<OfficeAdapterError>()(
  "OfficeAdapterError",
  {
    errorTag: Schema.String,
    message: Schema.String,
    detail: Schema.optional(Schema.Unknown),
  },
) {}

const MAX_OFFICE_ERROR_MESSAGE_CHARS = 600;
const MAX_OFFICE_DEBUG_STATEMENT_CHARS = 240;
const MAX_OFFICE_SURROUNDING_STATEMENTS = 6;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readTrimmedString(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen - 1)}…` : trimmed;
}

function formatInnerOfficeError(inner: unknown): string | undefined {
  if (typeof inner === "string") return readTrimmedString(inner, 180);
  if (!isRecord(inner)) return undefined;
  const code = readTrimmedString(inner.code, 80);
  const message = readTrimmedString(inner.message, 180);
  if (code && message && code !== message) return `${code}: ${message}`;
  return message ?? code;
}

/**
 * Extract structured diagnostics from Office.js `OfficeExtension.Error` (RichApi.Error)
 * so host failures include `code`, `debugInfo.errorLocation`, and `debugInfo.statement`
 * instead of an opaque `"GeneralException"`.
 */
export function formatOfficeHostError(error: unknown): {
  readonly message: string;
  readonly detail?: Record<string, unknown>;
} {
  const baseMessage =
    error instanceof Error
      ? error.message.trim()
      : isRecord(error) && typeof error.message === "string"
        ? error.message.trim()
        : String(error).trim();

  if (!isRecord(error)) {
    return {
      message: readTrimmedString(
        baseMessage || "Unknown Office host error",
        MAX_OFFICE_ERROR_MESSAGE_CHARS,
      )!,
    };
  }

  const debugInfo = isRecord(error.debugInfo) ? error.debugInfo : undefined;
  const code = readTrimmedString(error.code, 80) ?? readTrimmedString(debugInfo?.code, 80);
  const debugMessage = readTrimmedString(debugInfo?.message, 240);
  const errorLocation = readTrimmedString(debugInfo?.errorLocation, 160);
  const statement = readTrimmedString(debugInfo?.statement, MAX_OFFICE_DEBUG_STATEMENT_CHARS);
  const surroundingRaw = Array.isArray(debugInfo?.surroundingStatements)
    ? debugInfo.surroundingStatements
    : undefined;
  const surroundingStatements = surroundingRaw
    ? surroundingRaw
        .map((line) => readTrimmedString(line, MAX_OFFICE_DEBUG_STATEMENT_CHARS))
        .filter((line): line is string => line !== undefined)
        .slice(0, MAX_OFFICE_SURROUNDING_STATEMENTS)
    : undefined;
  const innerError =
    formatInnerOfficeError(error.innerError) ?? formatInnerOfficeError(debugInfo?.innerError);

  const primary = baseMessage || debugMessage || code || "Unknown Office host error";
  const parts: Array<string> = [];
  if (code && !primary.includes(code)) {
    parts.push(`${code}: ${primary}`);
  } else {
    parts.push(primary);
  }
  if (debugMessage && !parts[0]!.includes(debugMessage)) {
    parts.push(`(${debugMessage})`);
  }
  if (errorLocation) {
    parts.push(`at ${errorLocation}`);
  }
  if (statement) {
    parts.push(`[${statement}]`);
  }
  if (innerError) {
    parts.push(`cause: ${innerError}`);
  }

  const detail: Record<string, unknown> = {};
  if (code) detail.officeErrorCode = code;
  if (errorLocation) detail.errorLocation = errorLocation;
  if (statement) detail.statement = statement;
  if (surroundingStatements && surroundingStatements.length > 0) {
    detail.surroundingStatements = surroundingStatements;
  }
  if (innerError) detail.innerError = innerError;

  const formattedMessage = readTrimmedString(parts.join(" "), MAX_OFFICE_ERROR_MESSAGE_CHARS)!;
  return Object.keys(detail).length > 0
    ? { message: formattedMessage, detail }
    : { message: formattedMessage };
}

export function createOfficeAbortError(reason?: unknown): OfficeAdapterError {
  if (isRecord(reason) && reason.kind === "timeout") {
    const timeoutMs =
      typeof reason.timeoutMs === "number" && Number.isFinite(reason.timeoutMs)
        ? Math.round(reason.timeoutMs)
        : undefined;
    return new OfficeAdapterError({
      errorTag: "OfficeAutomationTimeoutError",
      message:
        timeoutMs !== undefined
          ? `Office request timed out after ${timeoutMs}ms.`
          : "Office request timed out.",
      ...(timeoutMs !== undefined
        ? { detail: { timeoutMs, cancelled: true, reason: "timeout" } }
        : {}),
    });
  }
  if (reason === "timeout") {
    return new OfficeAdapterError({
      errorTag: "OfficeAutomationTimeoutError",
      message: "Office request timed out on the server.",
      detail: { cancelled: true, reason: "timeout" },
    });
  }
  if (reason === "interrupted") {
    return new OfficeAdapterError({
      errorTag: "OfficeAutomationExecutionError",
      message: "Office request was cancelled because the agent run was stopped.",
      detail: { cancelled: true, reason: "interrupted" },
    });
  }
  if (reason === "disconnected") {
    return new OfficeAdapterError({
      errorTag: "OfficeAutomationExecutionError",
      message: "Office request was cancelled because the connection to the T3 server closed.",
      detail: { cancelled: true, reason: "disconnected" },
    });
  }
  return new OfficeAdapterError({
    errorTag: "OfficeAutomationExecutionError",
    message: "Office request was cancelled.",
    detail: { cancelled: true },
  });
}

export function throwIfOfficeAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createOfficeAbortError(signal.reason);
  }
}

export function mapOfficePlatform(
  raw: string | Office.PlatformType | null | undefined,
): OfficeHostPlatform {
  const normalized = String(raw ?? "").toLowerCase();
  if (normalized.includes("mac")) return "macos";
  if (normalized.includes("pc") || normalized.includes("win")) return "windows";
  if (normalized.includes("officeonline") || normalized.includes("web")) return "web";
  return "unknown";
}

export function deriveDocumentTitle(
  url: string | undefined,
  fallbackName: string | undefined,
): string | undefined {
  let urlFilename: string | undefined;
  if (url) {
    try {
      const parsed = new URL(url);
      const segment = parsed.pathname.split("/").filter(Boolean).pop();
      urlFilename = segment ? decodeURIComponent(segment).trim() || undefined : undefined;
    } catch {
      const segment = url.split(/[\\/]/).filter(Boolean).pop()?.trim();
      urlFilename = segment || undefined;
    }
  }
  if (urlFilename && /\.(?:docx?|xlsx?|xlsm|csv|pptx?|pptm)$/i.test(urlFilename)) {
    return urlFilename;
  }
  if (fallbackName && fallbackName.trim().length > 0) return fallbackName.trim();
  return urlFilename;
}

export interface OfficeApprovalPreviewRow {
  readonly label: string;
  readonly before: string;
  readonly after: string;
}

export interface OfficeApprovalPrompt {
  readonly operation: OfficeAutomationOperation;
  readonly summary: string;
  readonly target: string;
  readonly affectedCells?: number;
  readonly reason: string;
  readonly previewRows?: ReadonlyArray<OfficeApprovalPreviewRow>;
  readonly codePreview?: string;
}

export type OfficeApprovalRequester = (
  prompt: OfficeApprovalPrompt,
  options?: { readonly signal?: AbortSignal },
) => Promise<boolean>;

export interface OfficeHostDocumentInfo {
  readonly documentTitle?: string;
  readonly documentUrl?: string;
  readonly selection?: OfficeSelectionContext | null;
}

export function isOfficeRequirementSetSupported(
  requirements: OfficeRequirementSetSupport | undefined,
  name: string,
  minVersion?: string,
): boolean {
  if (!requirements || typeof requirements.isSetSupported !== "function") {
    return false;
  }
  try {
    return minVersion !== undefined
      ? requirements.isSetSupported(name, minVersion) === true
      : requirements.isSetSupported(name) === true;
  } catch {
    return false;
  }
}

export function highestSupportedRequirementVersion(
  requirements: OfficeRequirementSetSupport | undefined,
  name: string,
  versionsDescending: ReadonlyArray<string>,
): string | undefined {
  for (const version of versionsDescending) {
    if (isOfficeRequirementSetSupported(requirements, name, version)) {
      return version;
    }
  }
  return undefined;
}

export interface OfficeHostAdapter {
  readonly hostApp: OfficeHostApp;
  readonly hostPlatform: OfficeHostPlatform;
  readonly supportedOperations: ReadonlyArray<OfficeAutomationOperation>;
  readonly hostCapabilities?: ReadonlyArray<string>;
  readonly isLiveHost: boolean;
  getDocumentInfo(): Promise<OfficeHostDocumentInfo>;
  getSelection(): Promise<OfficeSelectionContext | null>;
  navigate(input: {
    readonly sheetName?: string;
    readonly address?: string;
    readonly namedRange?: string;
    readonly tableName?: string;
    readonly paragraphIndex?: number;
    readonly tableIndex?: number;
    readonly rowIndex?: number;
    readonly commentId?: string;
    readonly headingText?: string;
    readonly slideIndex?: number;
    readonly shapeId?: string;
  }): Promise<{
    readonly navigated: boolean;
    readonly selection: OfficeSelectionContext | null;
  }>;
  subscribeSelectionChanged(
    listener: (selection: OfficeSelectionContext | null) => void,
  ): Promise<() => void>;
  executeOperation(
    operation: OfficeAutomationOperation,
    input: unknown,
    options: {
      readonly requiresApproval?: boolean;
      readonly defaultTrackChanges?: boolean;
      readonly requestApproval: OfficeApprovalRequester;
      readonly signal?: AbortSignal;
    },
  ): Promise<unknown>;
}
