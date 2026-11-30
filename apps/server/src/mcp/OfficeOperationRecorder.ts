import {
  CommandId,
  type OfficeAutomationConnectedHostSummary,
  type OfficeAutomationOperation,
  type ProviderInstanceId,
  type ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";

const OMITTED_BINARY_KEYS = new Set(["base64File", "imageBase64", "base64", "dataUrl"]);
const MAX_STORED_BINARY_CHARS = 4_096;
const MAX_STORED_STRING_CHARS = 32_768;
const MAX_SANITIZE_DEPTH = 10;

export function officeToolNameForOperation(operation: OfficeAutomationOperation): string {
  switch (operation) {
    case "status":
      return "t3-work.office_status";
    case "navigate":
      return "t3-work.office_navigate";
    case "save":
      return "t3-work.office_save";
    default:
      return `t3-work.${operation}`;
  }
}

export function officeTurnItemIdForRequest(requestId: string): TurnItemId {
  return TurnItemId.make(`turn-item:office:${requestId}`);
}

/**
 * Strip multi-megabyte binary blobs (e.g. `base64File` for PPTX import) and
 * bound huge individual strings before persisting broker payloads in SQLite,
 * while retaining full structured `operations` / `results` arrays for on-demand
 * step expansion across all clients.
 */
export function sanitizeOfficePayloadForStorage(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return value.length > MAX_STORED_STRING_CHARS
      ? `${value.slice(0, MAX_STORED_STRING_CHARS - 1)}…`
      : value;
  }
  if (typeof value !== "object") return value;
  if (depth >= MAX_SANITIZE_DEPTH) return "[truncated]";

  if (Array.isArray(value)) {
    return value.map((entry) => sanitizeOfficePayloadForStorage(entry, depth + 1));
  }

  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (
      OMITTED_BINARY_KEYS.has(key) &&
      typeof entry === "string" &&
      entry.length > MAX_STORED_BINARY_CHARS
    ) {
      out[key] = `[omitted binary payload (${entry.length} chars)]`;
      continue;
    }
    out[key] = sanitizeOfficePayloadForStorage(entry, depth + 1);
  }
  return out;
}

export function enrichOfficeOutputWithHostMetadata(
  output: unknown,
  host:
    | Pick<OfficeAutomationConnectedHostSummary, "documentTitle" | "documentUrl">
    | null
    | undefined,
): unknown {
  if (!host) return output;
  const title = host.documentTitle?.trim() || undefined;
  const url = host.documentUrl?.trim() || undefined;
  if (!title && !url) return output;

  if (output !== null && typeof output === "object" && !Array.isArray(output)) {
    const rec = output as Record<string, unknown>;
    const hasTitle =
      typeof rec.documentTitle === "string" ||
      typeof rec.workbookName === "string" ||
      typeof rec.presentationTitle === "string";
    const hasUrl = typeof rec.documentUrl === "string";
    if (hasTitle && hasUrl) return output;
    return {
      ...rec,
      ...(!hasTitle && title ? { documentTitle: title } : {}),
      ...(!hasUrl && url ? { documentUrl: url } : {}),
    };
  }
  return output;
}

export interface RecordOfficeOperationInput {
  readonly threadId: ThreadId;
  readonly providerInstanceId?: ProviderInstanceId | undefined;
  readonly requestId: string;
  readonly operation: OfficeAutomationOperation;
  readonly status: "running" | "completed" | "failed" | "cancelled";
  readonly input: unknown;
  readonly output?: unknown;
  readonly host?:
    | Pick<OfficeAutomationConnectedHostSummary, "documentTitle" | "documentUrl">
    | null
    | undefined;
}

export interface RecordOfficeOperationDeps {
  readonly threads: Pick<
    ThreadManagement.ThreadManagementService["Service"],
    "getThreadRecords" | "dispatch"
  >;
}

/**
 * Persist a broker-executed Office operation directly into the thread's
 * event-sourced timeline via `office_operation.record`, independent of whether
 * or how the external provider CLI reports or folds `dynamic_tool` items.
 */
export const recordOfficeOperation = Effect.fn("OfficeOperationRecorder.recordOfficeOperation")(
  function* (
    input: RecordOfficeOperationInput,
    deps: RecordOfficeOperationDeps,
  ): Effect.fn.Return<boolean> {
    const records = yield* deps.threads
      .getThreadRecords(input.threadId, ["runs"], { turnItemTypes: [], messageRoles: [] })
      .pipe(Effect.orElseSucceed(() => null));
    if (records === null || records.thread.deletedAt !== null) {
      return false;
    }

    const activeRun =
      (input.providerInstanceId === undefined
        ? undefined
        : records.runs.findLast(
            (run) =>
              !ThreadManagement.isTerminalRunStatus(run.status) &&
              run.providerInstanceId === input.providerInstanceId,
          )) ?? ThreadManagement.latestActiveRun(records);

    const toolName = officeToolNameForOperation(input.operation);
    const sanitizedInput = sanitizeOfficePayloadForStorage(input.input);
    const enrichedOutput =
      input.output === undefined
        ? undefined
        : sanitizeOfficePayloadForStorage(
            enrichOfficeOutputWithHostMetadata(input.output, input.host),
          );

    const dispatched = yield* deps.threads
      .dispatch({
        type: "office_operation.record",
        commandId: CommandId.make(`office-op:${input.requestId}:${input.status}`),
        threadId: input.threadId,
        runId: activeRun?.id ?? null,
        nodeId: activeRun?.rootNodeId ?? null,
        turnItemId: officeTurnItemIdForRequest(input.requestId),
        officeRequestId: input.requestId,
        toolName,
        title: input.host?.documentTitle?.trim() || toolName,
        status: input.status,
        input: sanitizedInput,
        ...(enrichedOutput === undefined ? {} : { output: enrichedOutput }),
      })
      .pipe(
        Effect.as(true),
        Effect.catchCause((cause) =>
          Effect.logWarning("Failed to record broker Office operation on thread", {
            threadId: input.threadId,
            requestId: input.requestId,
            operation: input.operation,
            status: input.status,
            cause,
          }).pipe(Effect.as(false)),
        ),
      );

    return dispatched;
  },
);

/** Convenience wrapper that resolves ThreadManagementService optionally from context. */
export const recordOfficeOperationFromContext = Effect.fn(
  "OfficeOperationRecorder.recordOfficeOperationFromContext",
)(function* (input: RecordOfficeOperationInput): Effect.fn.Return<boolean> {
  const threadsOpt = yield* Effect.serviceOption(ThreadManagement.ThreadManagementService);
  if (Option.isNone(threadsOpt)) return false;
  return yield* recordOfficeOperation(input, { threads: threadsOpt.value });
});
