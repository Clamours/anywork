import {
  type ExcelEditResult,
  type ExcelExecuteScriptResult,
  type ExcelReadResult,
  type ExcelReviewResult,
  OFFICE_AUTOMATION_APPROVAL_TIMEOUT_MS,
  OFFICE_AUTOMATION_MAX_EXCEL_EDIT_OPS,
  OFFICE_AUTOMATION_MAX_PPT_BASE64_CHARS,
  OFFICE_AUTOMATION_MAX_PPT_EDIT_OPS,
  OFFICE_AUTOMATION_MAX_PPT_FILE_BYTES,
  OFFICE_AUTOMATION_MAX_PPT_TABLE_CELL_EDITS,
  OFFICE_AUTOMATION_MAX_SCRIPT_CHARS,
  OFFICE_AUTOMATION_MAX_WORD_EDIT_OPS,
  OFFICE_AUTOMATION_MAX_WORD_RICH_CONTENT_CHARS,
  OFFICE_AUTOMATION_MAX_WORD_TABLE_CELL_EDITS,
  OFFICE_AUTOMATION_MAX_WRITE_CELLS,
  type OfficeAutomationClientId,
  type OfficeAutomationOperation,
  OfficeAutomationPayloadTooLargeError,
  type OfficeHostApp,
  type OfficeNavigateResult,
  type OfficeSaveResult,
  type OfficeStatusResult,
  OrchestratorMcpFailure,
  type PptEditOperation,
  type PptEditResult,
  type PptExecuteScriptResult,
  type PptReadResult,
  type WordEditResult,
  type WordExecuteScriptResult,
  type WordReadResult,
  type WordReviewResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";

import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as OfficeAutomationBroker from "../../OfficeAutomationBroker.ts";
import { recordOfficeOperationFromContext } from "../../OfficeOperationRecorder.ts";
import { persistOfficeDocumentForThreadFromContext } from "../../OfficeThreadBinding.ts";
import { loadCaller } from "../../threadAccess.ts";
import { OfficeToolkit } from "./tools.ts";

const PPTX_ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04] as const;

const readWorkspacePptxAsBase64 = Effect.fn("OfficeToolkit.readWorkspacePptxAsBase64")(function* (
  pptxFilePath: string,
) {
  const fsOption = yield* Effect.serviceOption(FileSystem.FileSystem);
  const pathOption = yield* Effect.serviceOption(Path.Path);
  if (Option.isNone(fsOption) || Option.isNone(pathOption)) {
    return yield* new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: "Server filesystem services are unavailable. Pass `base64File` instead.",
    });
  }
  const fs = fsOption.value;
  const pathApi = pathOption.value;
  const { caller } = yield* loadCaller();

  let workspaceRoot: string | null = caller?.worktreePath ?? null;
  if (workspaceRoot === null && caller !== undefined) {
    const projectService = yield* Effect.serviceOption(ProjectService.ProjectService);
    if (Option.isSome(projectService)) {
      const project = yield* projectService.value
        .getById(caller.projectId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isSome(project)) {
        workspaceRoot = project.value.workspaceRoot;
      }
    }
  }
  if (workspaceRoot === null) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        "No workspace root is available for this thread to resolve `pptxFilePath`. Pass `base64File` instead.",
    });
  }

  const trimmed = pptxFilePath.trim();
  if (!trimmed.toLowerCase().endsWith(".pptx")) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "`pptxFilePath` must point to a `.pptx` file.",
    });
  }

  const realRoot = yield* fs.realPath(workspaceRoot).pipe(
    Effect.mapError(
      () =>
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Unable to resolve thread workspace root.",
        }),
    ),
  );
  const candidate = pathApi.isAbsolute(trimmed)
    ? pathApi.resolve(trimmed)
    : pathApi.resolve(realRoot, trimmed);
  const realTarget = yield* fs.realPath(candidate).pipe(
    Effect.mapError(
      () =>
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `PPTX file not found: ${trimmed}`,
        }),
    ),
  );

  const rel = pathApi.relative(realRoot, realTarget);
  if (rel === "" || rel.startsWith("..") || pathApi.isAbsolute(rel)) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "`pptxFilePath` must resolve strictly inside the active project workspace.",
    });
  }

  const stat = yield* fs.stat(realTarget).pipe(
    Effect.mapError(
      () =>
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Unable to inspect PPTX file: ${trimmed}`,
        }),
    ),
  );
  if (stat.type !== "File") {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "`pptxFilePath` must reference a regular file.",
    });
  }
  const sizeBytes = Number(stat.size);
  if (sizeBytes === 0) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "`pptxFilePath` is empty.",
    });
  }
  if (sizeBytes > OFFICE_AUTOMATION_MAX_PPT_FILE_BYTES) {
    return yield* new OfficeAutomationPayloadTooLargeError({
      operation: "ppt_edit",
      detail: `PPTX file (${sizeBytes} bytes) exceeds the ${OFFICE_AUTOMATION_MAX_PPT_FILE_BYTES}-byte limit.`,
    });
  }

  const bytes = yield* fs.readFile(realTarget).pipe(
    Effect.mapError(
      () =>
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Unable to read PPTX file: ${trimmed}`,
        }),
    ),
  );
  const hasZipHeader =
    bytes.length >= 4 && PPTX_ZIP_MAGIC.every((magicByte, index) => bytes[index] === magicByte);
  if (!hasZipHeader) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "`pptxFilePath` is not a valid .pptx archive (missing ZIP header).",
    });
  }
  return Buffer.from(bytes).toString("base64");
});

const invokeHost = Effect.fn("OfficeToolkit.invokeHost")(function* <A>(input: {
  readonly operation: OfficeAutomationOperation;
  readonly hostApp?: OfficeHostApp;
  readonly clientId?: OfficeAutomationClientId;
  readonly payload: unknown;
  readonly requiresApproval?: boolean;
  readonly timeoutMs?: number;
}) {
  const scope = yield* McpInvocationContext.requireThreadMcpCapability("office");
  const broker = yield* OfficeAutomationBroker.OfficeAutomationBroker;
  const dispatchedRef = yield* Ref.make<{
    readonly requestId: string;
    readonly host: {
      readonly hostApp: OfficeHostApp;
      readonly documentTitle: string | null;
      readonly documentUrl: string | null;
    };
  } | null>(null);

  const result = yield* broker
    .invoke<A>({
      scope,
      operation: input.operation,
      ...(input.hostApp === undefined ? {} : { hostApp: input.hostApp }),
      ...(input.clientId === undefined ? {} : { clientId: input.clientId }),
      input: input.payload,
      ...(input.requiresApproval === undefined ? {} : { requiresApproval: input.requiresApproval }),
      ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
      onDispatched: Effect.fn("office.onDispatched")(function* ({ requestId, host }) {
        yield* Ref.set(dispatchedRef, {
          requestId,
          host: {
            hostApp: host.hostApp,
            documentTitle: host.documentTitle,
            documentUrl: host.documentUrl,
          },
        });
        yield* recordOfficeOperationFromContext({
          threadId: scope.thread.threadId,
          providerInstanceId: scope.thread.providerInstanceId,
          requestId,
          operation: input.operation,
          status: "running",
          input: input.payload,
          host,
        });
      }),
    })
    .pipe(
      Effect.tapError((error) =>
        Effect.gen(function* () {
          const dispatched = yield* Ref.get(dispatchedRef);
          if (dispatched === null) return;
          yield* recordOfficeOperationFromContext({
            threadId: scope.thread.threadId,
            providerInstanceId: scope.thread.providerInstanceId,
            requestId: dispatched.requestId,
            operation: input.operation,
            status: "failed",
            input: input.payload,
            output: {
              isError: true,
              error: { message: error.message },
            },
            host: dispatched.host,
          });
        }),
      ),
      Effect.onInterrupt(() =>
        Effect.gen(function* () {
          const dispatched = yield* Ref.get(dispatchedRef);
          if (dispatched === null) return;
          yield* recordOfficeOperationFromContext({
            threadId: scope.thread.threadId,
            providerInstanceId: scope.thread.providerInstanceId,
            requestId: dispatched.requestId,
            operation: input.operation,
            status: "cancelled",
            input: input.payload,
            host: dispatched.host,
          });
        }),
      ),
    );

  const dispatched = yield* Ref.get(dispatchedRef);
  if (dispatched !== null) {
    yield* recordOfficeOperationFromContext({
      threadId: scope.thread.threadId,
      providerInstanceId: scope.thread.providerInstanceId,
      requestId: dispatched.requestId,
      operation: input.operation,
      status: "completed",
      input: input.payload,
      output: result,
      host: dispatched.host,
    });
    if (dispatched.host.documentTitle) {
      yield* persistOfficeDocumentForThreadFromContext({
        threadId: scope.thread.threadId,
        hostApp: dispatched.host.hostApp,
        documentTitle: dispatched.host.documentTitle,
        documentUrl: dispatched.host.documentUrl,
      });
    }
  }
  return result;
});

function validateMatrix(
  matrix: ReadonlyArray<ReadonlyArray<unknown>> | undefined,
  label: string,
): { readonly rows: number; readonly cols: number } | { readonly error: string } | null {
  if (matrix === undefined) return null;
  if (matrix.length === 0) return { rows: 0, cols: 0 };
  const cols = matrix[0]?.length ?? 0;
  for (const row of matrix) {
    if (row.length !== cols) {
      return { error: `${label} rows must all have the same column length.` };
    }
  }
  return { rows: matrix.length, cols };
}

function validateExcelWritePayload(payload: {
  readonly values?: ReadonlyArray<ReadonlyArray<unknown>> | undefined;
  readonly formulas?: ReadonlyArray<ReadonlyArray<unknown>> | undefined;
  readonly numberFormats?: ReadonlyArray<ReadonlyArray<string>> | undefined;
}): { readonly totalCells: number } | { readonly error: string } {
  if (payload.values === undefined && payload.formulas === undefined) {
    return { error: "Provide either `values` or `formulas` for `write_range`." };
  }
  const valueDims = validateMatrix(payload.values, "values");
  if (valueDims && "error" in valueDims) return valueDims;
  const formulaDims = validateMatrix(payload.formulas, "formulas");
  if (formulaDims && "error" in formulaDims) return formulaDims;
  const formatDims = validateMatrix(payload.numberFormats, "numberFormats");
  if (formatDims && "error" in formatDims) return formatDims;
  const dims = formulaDims ?? valueDims;
  if (
    valueDims &&
    formulaDims &&
    (valueDims.rows !== formulaDims.rows || valueDims.cols !== formulaDims.cols)
  ) {
    return { error: "`values` and `formulas` must have identical dimensions." };
  }
  if (formatDims && dims && (formatDims.rows !== dims.rows || formatDims.cols !== dims.cols)) {
    return { error: "`numberFormats` must match the target matrix dimensions." };
  }
  const totalCells = dims ? dims.rows * dims.cols : 0;
  if (totalCells === 0) {
    return { error: "Target matrix must contain at least one cell." };
  }
  return { totalCells };
}

export const layer = McpToolAccess.toLayer(OfficeToolkit, {
  office_status: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.requireThreadMcpCapability("office");
      const broker = yield* OfficeAutomationBroker.OfficeAutomationBroker;
      const hosts = yield* broker.listHosts(scope.environmentId);
      const filtered =
        input.clientId === undefined
          ? hosts
          : hosts.filter((host) => host.clientId === input.clientId);
      const activeHost =
        filtered.find((host) => host.boundThreadId === scope.thread.threadId) ??
        filtered[0] ??
        null;
      const result: OfficeStatusResult = {
        connected: filtered.length > 0,
        activeHost,
        hosts: [...filtered],
      };
      if (
        activeHost?.documentTitle &&
        (activeHost.boundThreadId === scope.thread.threadId || filtered.length === 1)
      ) {
        yield* persistOfficeDocumentForThreadFromContext({
          threadId: scope.thread.threadId,
          hostApp: activeHost.hostApp,
          documentTitle: activeHost.documentTitle,
          documentUrl: activeHost.documentUrl,
        });
      }
      return result;
    }),
  ),

  office_navigate: McpToolAccess.actsAsCaller((input) => {
    const { clientId, ...payload } = input;
    return invokeHost<OfficeNavigateResult>({
      operation: "navigate",
      ...(clientId === undefined ? {} : { clientId }),
      payload,
    });
  }),

  office_save: McpToolAccess.actsAsCaller((input) => {
    const { clientId } = input;
    return invokeHost<OfficeSaveResult>({
      operation: "save",
      ...(clientId === undefined ? {} : { clientId }),
      payload: {},
    });
  }),

  excel_read: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { clientId, ...payload } = input;
      if (payload.mode === "search" && !payload.query) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "`query` is required when `excel_read` uses `mode: 'search'`.",
        });
      }
      return yield* invokeHost<ExcelReadResult>({
        operation: "excel_read",
        hostApp: "excel",
        ...(clientId === undefined ? {} : { clientId }),
        payload,
      });
    }),
  ),

  excel_edit: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { clientId, ...payload } = input;
      if (payload.operations.length === 0) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "`operations` must contain at least one Excel edit operation.",
        });
      }
      if (payload.operations.length > OFFICE_AUTOMATION_MAX_EXCEL_EDIT_OPS) {
        return yield* new OfficeAutomationPayloadTooLargeError({
          operation: "excel_edit",
          detail: `${payload.operations.length} operations exceeds the ${OFFICE_AUTOMATION_MAX_EXCEL_EDIT_OPS}-operation per-call limit.`,
        });
      }

      let totalWriteCells = 0;
      let requiresApproval = false;

      for (const op of payload.operations) {
        switch (op.op) {
          case "write_range": {
            const checked = validateExcelWritePayload(op);
            if ("error" in checked) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: checked.error,
              });
            }
            totalWriteCells += checked.totalCells;
            if (totalWriteCells > OFFICE_AUTOMATION_MAX_WRITE_CELLS) {
              return yield* new OfficeAutomationPayloadTooLargeError({
                operation: "excel_edit",
                detail: `${totalWriteCells} cells exceeds the ${OFFICE_AUTOMATION_MAX_WRITE_CELLS}-cell per-call limit. Split large writes into smaller batches.`,
              });
            }
            break;
          }
          case "manage_sheet": {
            if (op.action === "rename" && !op.newName) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "`newName` is required when renaming a worksheet.",
              });
            }
            if (
              op.action === "freeze" &&
              (op.freezeRows ?? 0) === 0 &&
              (op.freezeColumns ?? 0) === 0
            ) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "`freezeRows` > 0 or `freezeColumns` > 0 is required when freezing panes.",
              });
            }
            if (op.action === "delete") {
              requiresApproval = true;
            }
            break;
          }
          case "delete_rows_columns": {
            requiresApproval = true;
            break;
          }
          case "manage_table": {
            if (op.action === "create" && !op.sourceAddress) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "`sourceAddress` is required when creating an Excel Table.",
              });
            }
            if (op.action === "add_rows") {
              if (!op.tableName) {
                return yield* new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: "`tableName` is required for `manage_table` action `add_rows`.",
                });
              }
              const dims = validateMatrix(op.values, "values");
              if (!dims || "error" in dims || dims.rows === 0 || dims.cols === 0) {
                return yield* new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message:
                    dims && "error" in dims
                      ? dims.error
                      : "`values` with at least one row is required for `manage_table` action `add_rows`.",
                });
              }
            }
            if (op.action === "delete") {
              if (!op.tableName) {
                return yield* new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: "`tableName` is required when deleting an Excel Table.",
                });
              }
              requiresApproval = true;
            }
            break;
          }
          case "manage_chart": {
            if (op.action === "create" && !op.sourceAddress) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "`sourceAddress` is required when creating an Excel Chart.",
              });
            }
            if ((op.action === "update" || op.action === "delete") && !op.chartName) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: `\`chartName\` is required for \`manage_chart\` action \`${op.action}\`.`,
              });
            }
            if (op.action === "delete") {
              requiresApproval = true;
            }
            break;
          }
          case "sort_range": {
            if (op.fields.length === 0) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "`fields` must contain at least one sort column for `sort_range`.",
              });
            }
            break;
          }
          case "filter_range": {
            if (op.action === "apply" && !op.address) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "`address` is required when applying a filter.",
              });
            }
            break;
          }
          case "clear_range":
          case "format_range":
          case "insert_rows_columns":
          case "conditional_format":
          case "data_validation":
          case "find_replace":
            break;
        }
      }

      return yield* invokeHost<ExcelEditResult>({
        operation: "excel_edit",
        hostApp: "excel",
        ...(clientId === undefined ? {} : { clientId }),
        payload,
        ...(requiresApproval ? { requiresApproval: true } : {}),
        timeoutMs: OFFICE_AUTOMATION_APPROVAL_TIMEOUT_MS,
      });
    }),
  ),

  excel_review: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { clientId, ...payload } = input;
      if (payload.action === "add_comment") {
        if (!payload.cellAddress || !payload.content) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "`cellAddress` and `content` are required when action is `add_comment`.",
          });
        }
      } else {
        if (!payload.commentId) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `\`commentId\` is required when action is \`${payload.action}\`.`,
          });
        }
        if (payload.action === "reply_comment" && !payload.content) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "`content` is required when action is `reply_comment`.",
          });
        }
      }
      const needsApproval = payload.action === "delete_comment";
      return yield* invokeHost<ExcelReviewResult>({
        operation: "excel_review",
        hostApp: "excel",
        ...(clientId === undefined ? {} : { clientId }),
        payload,
        ...(needsApproval ? { requiresApproval: true } : {}),
        timeoutMs: OFFICE_AUTOMATION_APPROVAL_TIMEOUT_MS,
      });
    }),
  ),

  excel_execute_script: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { clientId, ...payload } = input;
      if (payload.script.length > OFFICE_AUTOMATION_MAX_SCRIPT_CHARS) {
        return yield* new OfficeAutomationPayloadTooLargeError({
          operation: "excel_execute_script",
          detail: `Script (${payload.script.length} chars) exceeds the ${OFFICE_AUTOMATION_MAX_SCRIPT_CHARS}-character per-call limit.`,
        });
      }
      return yield* invokeHost<ExcelExecuteScriptResult>({
        operation: "excel_execute_script",
        hostApp: "excel",
        ...(clientId === undefined ? {} : { clientId }),
        payload,
        requiresApproval: true,
        timeoutMs: OFFICE_AUTOMATION_APPROVAL_TIMEOUT_MS,
      });
    }),
  ),

  word_read: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { clientId, ...payload } = input;
      if (payload.mode === "search" && !payload.query) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "`query` is required when `mode` is `search`.",
        });
      }
      return yield* invokeHost<WordReadResult>({
        operation: "word_read",
        hostApp: "word",
        ...(clientId === undefined ? {} : { clientId }),
        payload,
      });
    }),
  ),

  word_edit: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { clientId, ...payload } = input;
      if (payload.operations.length === 0) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "`operations` must contain at least one edit operation.",
        });
      }
      if (payload.operations.length > OFFICE_AUTOMATION_MAX_WORD_EDIT_OPS) {
        return yield* new OfficeAutomationPayloadTooLargeError({
          operation: "word_edit",
          detail: `${payload.operations.length} operations exceeds the ${OFFICE_AUTOMATION_MAX_WORD_EDIT_OPS}-operation per-call limit.`,
        });
      }

      let totalTableCellEdits = 0;
      let requiresApproval = false;

      for (const op of payload.operations) {
        switch (op.op) {
          case "replace_paragraph":
          case "replace_body":
          case "replace_comment_anchor": {
            if (op.text.length > OFFICE_AUTOMATION_MAX_WORD_RICH_CONTENT_CHARS) {
              return yield* new OfficeAutomationPayloadTooLargeError({
                operation: "word_edit",
                detail: `Content (${op.text.length} chars) exceeds the ${OFFICE_AUTOMATION_MAX_WORD_RICH_CONTENT_CHARS}-character per-call limit.`,
              });
            }
            if (op.op === "replace_body") {
              requiresApproval = true;
            }
            break;
          }
          case "insert_paragraph": {
            if (op.text.length > OFFICE_AUTOMATION_MAX_WORD_RICH_CONTENT_CHARS) {
              return yield* new OfficeAutomationPayloadTooLargeError({
                operation: "word_edit",
                detail: `Content (${op.text.length} chars) exceeds the ${OFFICE_AUTOMATION_MAX_WORD_RICH_CONTENT_CHARS}-character per-call limit.`,
              });
            }
            if (
              (op.position === "before" || op.position === "after") &&
              op.paragraphIndex === undefined
            ) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: `\`paragraphIndex\` is required when \`insert_paragraph\` uses position \`${op.position}\`.`,
              });
            }
            if (
              (op.position === "before_table" || op.position === "after_table") &&
              op.tableIndex === undefined
            ) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: `\`tableIndex\` is required when \`insert_paragraph\` uses position \`${op.position}\`.`,
              });
            }
            break;
          }
          case "update_table_cells": {
            if (op.cells.length === 0) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "`cells` must contain at least one cell edit for `update_table_cells`.",
              });
            }
            totalTableCellEdits += op.cells.length;
            if (totalTableCellEdits > OFFICE_AUTOMATION_MAX_WORD_TABLE_CELL_EDITS) {
              return yield* new OfficeAutomationPayloadTooLargeError({
                operation: "word_edit",
                detail: `${totalTableCellEdits} cell edits exceeds the ${OFFICE_AUTOMATION_MAX_WORD_TABLE_CELL_EDITS}-cell per-call limit.`,
              });
            }
            break;
          }
          case "add_table_rows": {
            if (op.values.length === 0) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "`values` with at least one row is required for `add_table_rows`.",
              });
            }
            if (
              (op.insertLocation === "before_row" || op.insertLocation === "after_row") &&
              op.rowIndex === undefined
            ) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: `\`rowIndex\` is required when \`add_table_rows\` uses \`${op.insertLocation}\`.`,
              });
            }
            break;
          }
          case "delete_table_rows": {
            if (op.rowIndices.length === 0) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message:
                  "`rowIndices` with at least one row index is required for `delete_table_rows`.",
              });
            }
            break;
          }
          case "insert_table": {
            if (op.values.length === 0) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "`values` with at least one row is required for `insert_table`.",
              });
            }
            const maxCols = op.values.reduce((max, row) => Math.max(max, row.length), 0);
            if (maxCols === 0) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "`values` rows must contain at least one cell for `insert_table`.",
              });
            }
            if (op.values.length * maxCols > 2_000) {
              return yield* new OfficeAutomationPayloadTooLargeError({
                operation: "word_edit",
                detail: `Table size (${op.values.length}×${maxCols}) exceeds the 2,000-cell per-call limit.`,
              });
            }
            if (
              (op.insertLocation === "before_paragraph" ||
                op.insertLocation === "after_paragraph") &&
              op.paragraphIndex === undefined
            ) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: `\`paragraphIndex\` is required when \`insert_table\` uses \`${op.insertLocation}\`.`,
              });
            }
            break;
          }
          case "delete_paragraph":
          case "find_replace":
          case "format_paragraph":
            break;
        }
      }

      return yield* invokeHost<WordEditResult>({
        operation: "word_edit",
        hostApp: "word",
        ...(clientId === undefined ? {} : { clientId }),
        payload,
        ...(requiresApproval ? { requiresApproval: true } : {}),
        timeoutMs: OFFICE_AUTOMATION_APPROVAL_TIMEOUT_MS,
      });
    }),
  ),

  word_review: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { clientId, ...payload } = input;
      if (payload.action === "add_comment" && !payload.content) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "`content` is required when action is `add_comment`.",
        });
      }
      const needsCommentId =
        payload.action === "reply_comment" ||
        payload.action === "resolve_comment" ||
        payload.action === "reopen_comment" ||
        payload.action === "delete_comment";
      if (needsCommentId && !payload.commentId) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `\`commentId\` is required when action is \`${payload.action}\`.`,
        });
      }
      if (payload.action === "reply_comment" && !payload.content) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "`content` is required when action is `reply_comment`.",
        });
      }
      if (
        (payload.action === "accept_change" || payload.action === "reject_change") &&
        payload.changeIndex === undefined
      ) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `\`changeIndex\` is required when action is \`${payload.action}\`.`,
        });
      }
      const needsApproval =
        payload.action === "delete_comment" ||
        payload.action === "accept_all_changes" ||
        payload.action === "reject_all_changes";
      return yield* invokeHost<WordReviewResult>({
        operation: "word_review",
        hostApp: "word",
        ...(clientId === undefined ? {} : { clientId }),
        payload,
        ...(needsApproval ? { requiresApproval: true } : {}),
        timeoutMs: OFFICE_AUTOMATION_APPROVAL_TIMEOUT_MS,
      });
    }),
  ),

  word_execute_script: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { clientId, ...payload } = input;
      if (payload.script.length > OFFICE_AUTOMATION_MAX_SCRIPT_CHARS) {
        return yield* new OfficeAutomationPayloadTooLargeError({
          operation: "word_execute_script",
          detail: `Script (${payload.script.length} chars) exceeds the ${OFFICE_AUTOMATION_MAX_SCRIPT_CHARS}-character per-call limit.`,
        });
      }
      return yield* invokeHost<WordExecuteScriptResult>({
        operation: "word_execute_script",
        hostApp: "word",
        ...(clientId === undefined ? {} : { clientId }),
        payload,
        requiresApproval: true,
        timeoutMs: OFFICE_AUTOMATION_APPROVAL_TIMEOUT_MS,
      });
    }),
  ),

  ppt_read: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { clientId, ...payload } = input;
      if (payload.mode === "search" && !payload.query) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "`query` is required when `ppt_read` uses `mode: 'search'`.",
        });
      }
      return yield* invokeHost<PptReadResult>({
        operation: "ppt_read",
        hostApp: "powerpoint",
        ...(clientId === undefined ? {} : { clientId }),
        payload,
      });
    }),
  ),

  ppt_edit: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { clientId, ...payload } = input;
      if (payload.operations.length === 0) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "`operations` must contain at least one PowerPoint edit operation.",
        });
      }
      if (payload.operations.length > OFFICE_AUTOMATION_MAX_PPT_EDIT_OPS) {
        return yield* new OfficeAutomationPayloadTooLargeError({
          operation: "ppt_edit",
          detail: `${payload.operations.length} operations exceeds the ${OFFICE_AUTOMATION_MAX_PPT_EDIT_OPS}-operation per-call limit.`,
        });
      }

      let requiresApproval = false;
      let totalTableCellEdits = 0;
      const resolvedOps: Array<PptEditOperation> = [];

      for (const op of payload.operations) {
        switch (op.op) {
          case "delete_slide": {
            requiresApproval = true;
            resolvedOps.push(op);
            break;
          }
          case "add_table": {
            const dims = validateMatrix(op.values, "values");
            if (!dims || "error" in dims || dims.rows === 0 || dims.cols === 0) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message:
                  dims && "error" in dims
                    ? dims.error
                    : "`values` with at least one non-empty row is required for `add_table`.",
              });
            }
            resolvedOps.push(op);
            break;
          }
          case "update_table_cells": {
            if (op.cells.length === 0) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "`cells` must contain at least one cell edit for `update_table_cells`.",
              });
            }
            totalTableCellEdits += op.cells.length;
            if (totalTableCellEdits > OFFICE_AUTOMATION_MAX_PPT_TABLE_CELL_EDITS) {
              return yield* new OfficeAutomationPayloadTooLargeError({
                operation: "ppt_edit",
                detail: `${totalTableCellEdits} table cell edits exceeds the ${OFFICE_AUTOMATION_MAX_PPT_TABLE_CELL_EDITS}-cell per-call limit.`,
              });
            }
            resolvedOps.push(op);
            break;
          }
          case "insert_slides_from_base64": {
            const { pptxFilePath, base64File, ...rest } = op;
            if ((pptxFilePath === undefined) === (base64File === undefined)) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message:
                  "Pass exactly one of `pptxFilePath` or `base64File` for `insert_slides_from_base64`.",
              });
            }
            if (rest.replaceTargetSlide === true && rest.targetSlideIndex === undefined) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "`targetSlideIndex` is required when `replaceTargetSlide` is true.",
              });
            }
            const encodedPptx =
              pptxFilePath !== undefined
                ? yield* readWorkspacePptxAsBase64(pptxFilePath)
                : base64File!;
            if (encodedPptx.length > OFFICE_AUTOMATION_MAX_PPT_BASE64_CHARS) {
              return yield* new OfficeAutomationPayloadTooLargeError({
                operation: "ppt_edit",
                detail: `Encoded PPTX payload (${encodedPptx.length} chars) exceeds the ${OFFICE_AUTOMATION_MAX_PPT_BASE64_CHARS}-character limit.`,
              });
            }
            if (rest.replaceTargetSlide === true) {
              requiresApproval = true;
            }
            resolvedOps.push({ ...rest, base64File: encodedPptx });
            break;
          }
          case "add_textbox": {
            if (op.text === undefined && (!op.paragraphs || op.paragraphs.length === 0)) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "`add_textbox` requires `text` or non-empty `paragraphs`.",
              });
            }
            resolvedOps.push(op);
            break;
          }
          case "update_shape":
          case "add_shape":
          case "delete_shape":
          case "edit_notes":
          case "find_replace":
          case "add_slide":
          case "duplicate_slide":
          case "move_slide":
            resolvedOps.push(op);
            break;
        }
      }

      return yield* invokeHost<PptEditResult>({
        operation: "ppt_edit",
        hostApp: "powerpoint",
        ...(clientId === undefined ? {} : { clientId }),
        payload: { ...payload, operations: resolvedOps },
        ...(requiresApproval ? { requiresApproval: true } : {}),
        timeoutMs: OFFICE_AUTOMATION_APPROVAL_TIMEOUT_MS,
      });
    }),
  ),

  ppt_execute_script: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { clientId, ...payload } = input;
      if (payload.script.length > OFFICE_AUTOMATION_MAX_SCRIPT_CHARS) {
        return yield* new OfficeAutomationPayloadTooLargeError({
          operation: "ppt_execute_script",
          detail: `Script (${payload.script.length} chars) exceeds the ${OFFICE_AUTOMATION_MAX_SCRIPT_CHARS}-character per-call limit.`,
        });
      }
      return yield* invokeHost<PptExecuteScriptResult>({
        operation: "ppt_execute_script",
        hostApp: "powerpoint",
        ...(clientId === undefined ? {} : { clientId }),
        payload,
        requiresApproval: true,
        timeoutMs: OFFICE_AUTOMATION_APPROVAL_TIMEOUT_MS,
      });
    }),
  ),
});
