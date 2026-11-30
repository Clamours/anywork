import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

export const OFFICE_AUTOMATION_DEFAULT_TIMEOUT_MS = 15_000;
export const OFFICE_AUTOMATION_APPROVAL_TIMEOUT_MS = 120_000;
export const OFFICE_AUTOMATION_MAX_READ_CELLS = 5_000;
export const OFFICE_AUTOMATION_MAX_WRITE_CELLS = 5_000;
export const OFFICE_AUTOMATION_MAX_EXCEL_EDIT_OPS = 50;
export const OFFICE_AUTOMATION_MAX_WORD_BLOCKS = 150;
export const OFFICE_AUTOMATION_MAX_WORD_EDIT_OPS = 50;
export const OFFICE_AUTOMATION_MAX_WORD_RICH_CONTENT_CHARS = 250_000;
export const OFFICE_AUTOMATION_MAX_WORD_TABLE_ROWS = 100;
export const OFFICE_AUTOMATION_MAX_WORD_TABLE_CELL_EDITS = 200;
export const OFFICE_AUTOMATION_MAX_PPT_EDIT_OPS = 40;
export const OFFICE_AUTOMATION_MAX_PPT_TABLE_CELL_EDITS = 200;
export const OFFICE_AUTOMATION_MAX_SCRIPT_CHARS = 32_000;
export const OFFICE_AUTOMATION_MAX_SCRIPT_RESULT_CHARS = 100_000;
export const OFFICE_AUTOMATION_MAX_WORD_SCRIPT_CHARS = OFFICE_AUTOMATION_MAX_SCRIPT_CHARS;
export const OFFICE_AUTOMATION_MAX_WORD_SCRIPT_RESULT_CHARS =
  OFFICE_AUTOMATION_MAX_SCRIPT_RESULT_CHARS;
export const OFFICE_AUTOMATION_MAX_PPT_FILE_BYTES = 10 * 1024 * 1024;
export const OFFICE_AUTOMATION_MAX_PPT_BASE64_CHARS = 14_000_000;

export const OfficeHostApp = Schema.Literals(["excel", "word", "powerpoint"]);
export type OfficeHostApp = typeof OfficeHostApp.Type;

export const OfficeHostPlatform = Schema.Literals([
  "macos",
  "windows",
  "web",
  "ios",
  "android",
  "unknown",
]);
export type OfficeHostPlatform = typeof OfficeHostPlatform.Type;

export const OfficeAutomationClientId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
export type OfficeAutomationClientId = typeof OfficeAutomationClientId.Type;

export const OfficeAutomationConnectionId = TrimmedNonEmptyString.check(Schema.isMaxLength(64));
export type OfficeAutomationConnectionId = typeof OfficeAutomationConnectionId.Type;

export const OfficeDocumentId = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
export type OfficeDocumentId = typeof OfficeDocumentId.Type;

export const ThreadOfficeDocument = Schema.Struct({
  hostApp: OfficeHostApp,
  documentTitle: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  documentUrl: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(4096)))),
  workspaceRelativePath: Schema.optional(
    Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(2048))),
  ),
  lastActiveAt: IsoDateTime,
});
export type ThreadOfficeDocument = typeof ThreadOfficeDocument.Type;

export const ThreadOfficeDocumentInput = Schema.Struct({
  hostApp: OfficeHostApp,
  documentTitle: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  documentUrl: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(4096)))),
  workspaceRelativePath: Schema.optional(
    Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(2048))),
  ),
  lastActiveAt: Schema.optional(IsoDateTime),
});
export type ThreadOfficeDocumentInput = typeof ThreadOfficeDocumentInput.Type;

export const OfficeAutomationOperation = Schema.Literals([
  "status",
  "navigate",
  "save",
  "excel_read",
  "excel_edit",
  "excel_review",
  "excel_execute_script",
  "word_read",
  "word_edit",
  "word_review",
  "word_execute_script",
  "ppt_read",
  "ppt_edit",
  "ppt_execute_script",
]);
export type OfficeAutomationOperation = typeof OfficeAutomationOperation.Type;

export const OFFICE_AUTOMATION_EXCEL_V1_OPERATIONS: ReadonlyArray<OfficeAutomationOperation> = [
  "status",
  "navigate",
  "save",
  "excel_read",
  "excel_edit",
  "excel_review",
  "excel_execute_script",
];

export const OFFICE_AUTOMATION_WORD_V1_OPERATIONS: ReadonlyArray<OfficeAutomationOperation> = [
  "status",
  "navigate",
  "save",
  "word_read",
  "word_edit",
  "word_review",
  "word_execute_script",
];

export const OFFICE_AUTOMATION_PPT_V1_OPERATIONS: ReadonlyArray<OfficeAutomationOperation> = [
  "status",
  "navigate",
  "ppt_read",
  "ppt_edit",
  "ppt_execute_script",
];

export function defaultOfficeAutomationOperationsForHost(
  hostApp: OfficeHostApp,
): ReadonlyArray<OfficeAutomationOperation> {
  switch (hostApp) {
    case "word":
      return OFFICE_AUTOMATION_WORD_V1_OPERATIONS;
    case "powerpoint":
      return OFFICE_AUTOMATION_PPT_V1_OPERATIONS;
    case "excel":
      return OFFICE_AUTOMATION_EXCEL_V1_OPERATIONS;
  }
}

export const OfficeSelectionContext = Schema.Union([
  Schema.Struct({
    hostApp: Schema.Literal("excel"),
    sheetName: Schema.String,
    address: Schema.String,
    rowCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    columnCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    preview: Schema.optional(Schema.String),
    headerPreview: Schema.optional(Schema.String),
    hasFormulas: Schema.optional(Schema.Boolean),
    formulaCount: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    hasMergedCells: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    hostApp: Schema.Literal("word"),
    textPreview: Schema.String,
    paragraphCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    hasTable: Schema.Boolean,
    tableRowCount: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    tableColumnCount: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    tableRowIndex: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    tableRowEndIndex: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    tableCellIndex: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    tableCellEndIndex: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    tableEmptyRowCount: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    tableHeaderPreview: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    hostApp: Schema.Literal("powerpoint"),
    slideIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    slideId: Schema.optional(Schema.String),
    slideTitle: Schema.optional(Schema.String),
    selectedShapeCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    selectedShapeIds: Schema.optional(Schema.Array(Schema.String)),
    selectedShapeNames: Schema.optional(Schema.Array(Schema.String)),
  }),
]);
export type OfficeSelectionContext = typeof OfficeSelectionContext.Type;

export const OfficeAutomationHost = Schema.Struct({
  clientId: OfficeAutomationClientId,
  environmentId: EnvironmentId,
  hostApp: OfficeHostApp,
  hostPlatform: Schema.optional(OfficeHostPlatform),
  hostVersion: Schema.optional(Schema.String),
  documentId: Schema.optional(OfficeDocumentId),
  documentTitle: Schema.optional(Schema.String),
  documentUrl: Schema.optional(Schema.String),
  boundThreadId: Schema.optional(ThreadId),
  shareSelection: Schema.optional(Schema.Boolean),
  trackChangesDefault: Schema.optional(Schema.Boolean),
  supportedOperations: Schema.optional(Schema.Array(OfficeAutomationOperation)),
  hostCapabilities: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
});
export type OfficeAutomationHost = typeof OfficeAutomationHost.Type;

export const OfficeAutomationHostState = Schema.Struct({
  clientId: OfficeAutomationClientId,
  connectionId: OfficeAutomationConnectionId,
  environmentId: EnvironmentId,
  focused: Schema.Boolean,
  hostApp: OfficeHostApp,
  documentId: Schema.optional(OfficeDocumentId),
  documentTitle: Schema.optional(Schema.String),
  documentUrl: Schema.optional(Schema.String),
  boundThreadId: Schema.optional(Schema.NullOr(ThreadId)),
  selection: Schema.optional(Schema.NullOr(OfficeSelectionContext)),
  shareSelection: Schema.optional(Schema.Boolean),
  trackChangesDefault: Schema.optional(Schema.Boolean),
});
export type OfficeAutomationHostState = typeof OfficeAutomationHostState.Type;

export const OfficeAutomationConnectedHostSummary = Schema.Struct({
  clientId: OfficeAutomationClientId,
  connectionId: OfficeAutomationConnectionId,
  environmentId: EnvironmentId,
  hostApp: OfficeHostApp,
  hostPlatform: OfficeHostPlatform,
  hostVersion: Schema.NullOr(Schema.String),
  documentId: Schema.NullOr(OfficeDocumentId),
  documentTitle: Schema.NullOr(Schema.String),
  documentUrl: Schema.NullOr(Schema.String),
  matchedProjectId: Schema.NullOr(ProjectId),
  boundThreadId: Schema.NullOr(ThreadId),
  focused: Schema.Boolean,
  selection: Schema.NullOr(OfficeSelectionContext),
  trackChangesDefault: Schema.optional(Schema.Boolean),
  supportedOperations: Schema.Array(OfficeAutomationOperation),
  hostCapabilities: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  connectedAt: Schema.String,
});
export type OfficeAutomationConnectedHostSummary = typeof OfficeAutomationConnectedHostSummary.Type;

export const OfficeAutomationListHostsInput = Schema.Struct({
  environmentId: Schema.optional(EnvironmentId),
});
export type OfficeAutomationListHostsInput = typeof OfficeAutomationListHostsInput.Type;

export const OfficeAutomationListHostsResult = Schema.Struct({
  hosts: Schema.Array(OfficeAutomationConnectedHostSummary),
});
export type OfficeAutomationListHostsResult = typeof OfficeAutomationListHostsResult.Type;

export const OfficeAutomationDisconnectInput = Schema.Struct({
  clientId: OfficeAutomationClientId,
  connectionId: OfficeAutomationConnectionId,
});
export type OfficeAutomationDisconnectInput = typeof OfficeAutomationDisconnectInput.Type;

export const OfficeAutomationHeartbeatInput = Schema.Struct({
  clientId: OfficeAutomationClientId,
  connectionId: OfficeAutomationConnectionId,
});
export type OfficeAutomationHeartbeatInput = typeof OfficeAutomationHeartbeatInput.Type;

export const OfficeAutomationRequest = Schema.Struct({
  requestId: TrimmedNonEmptyString,
  threadId: Schema.optional(ThreadId),
  /** Supplied by the broker from authenticated scope, never from tool input. */
  agentSessionId: Schema.optional(Schema.String),
  requiresApproval: Schema.optional(Schema.Boolean),
  operation: OfficeAutomationOperation,
  input: Schema.Unknown,
  timeoutMs: Schema.Int.check(Schema.isGreaterThan(0)),
});
export type OfficeAutomationRequest = typeof OfficeAutomationRequest.Type;

export const OfficeAutomationCancelReason = Schema.Literals(["timeout", "interrupted"]);
export type OfficeAutomationCancelReason = typeof OfficeAutomationCancelReason.Type;

export const OfficeAutomationStreamEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("connected"),
    connectionId: OfficeAutomationConnectionId,
    matchedProjectId: Schema.NullOr(ProjectId),
  }),
  Schema.Struct({
    type: Schema.Literal("request"),
    connectionId: OfficeAutomationConnectionId,
    request: OfficeAutomationRequest,
  }),
  Schema.Struct({
    type: Schema.Literal("cancel"),
    connectionId: OfficeAutomationConnectionId,
    requestId: TrimmedNonEmptyString,
    reason: OfficeAutomationCancelReason,
  }),
]);
export type OfficeAutomationStreamEvent = typeof OfficeAutomationStreamEvent.Type;

export const OfficeAutomationResponse = Schema.Struct({
  clientId: OfficeAutomationClientId,
  connectionId: OfficeAutomationConnectionId,
  requestId: TrimmedNonEmptyString,
  ok: Schema.Boolean,
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(
    Schema.Struct({
      _tag: TrimmedNonEmptyString,
      message: Schema.String,
      detail: Schema.optional(Schema.Unknown),
    }),
  ),
});
export type OfficeAutomationResponse = typeof OfficeAutomationResponse.Type;

export const OfficeCellScalar = Schema.NullOr(
  Schema.Union([Schema.String, Schema.Number, Schema.Boolean]),
);
export type OfficeCellScalar = typeof OfficeCellScalar.Type;

export const OfficeHostTargetInput = Schema.Struct({
  clientId: Schema.optional(
    OfficeAutomationClientId.annotate({
      description: "Target a specific connected Office host from office_status.",
    }),
  ),
});
export type OfficeHostTargetInput = typeof OfficeHostTargetInput.Type;

export const OfficeStatusResult = Schema.Struct({
  connected: Schema.Boolean,
  activeHost: Schema.NullOr(OfficeAutomationConnectedHostSummary),
  hosts: Schema.Array(OfficeAutomationConnectedHostSummary),
});
export type OfficeStatusResult = typeof OfficeStatusResult.Type;

export const OfficeNavigateInput = Schema.Struct({
  ...OfficeHostTargetInput.fields,
  sheetName: Schema.optional(
    TrimmedNonEmptyString.annotate({ description: "Worksheet name for Excel navigation." }),
  ),
  address: Schema.optional(
    TrimmedNonEmptyString.annotate({ description: "A1 range address (e.g. Sheet1!B2:D10)." }),
  ),
  namedRange: Schema.optional(
    TrimmedNonEmptyString.annotate({ description: "Named range to select in Excel." }),
  ),
  tableName: Schema.optional(
    TrimmedNonEmptyString.annotate({ description: "Excel Table name to select." }),
  ),
  paragraphIndex: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description: "0-based paragraph index for Word navigation.",
    }),
  ),
  tableIndex: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description: "0-based table index for Word navigation.",
    }),
  ),
  rowIndex: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description: "Optional 0-based row index inside `tableIndex` for Word navigation.",
    }),
  ),
  commentId: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description: "Comment ID to jump to its anchored range in Word.",
    }),
  ),
  headingText: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description: "Heading text prefix/substring to jump to in Word.",
    }),
  ),
  slideIndex: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description: "0-based slide index for PowerPoint navigation.",
    }),
  ),
  shapeId: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description: "Optional shape ID to select inside `slideIndex` in PowerPoint.",
    }),
  ),
});
export type OfficeNavigateInput = typeof OfficeNavigateInput.Type;

export const OfficeNavigateResult = Schema.Struct({
  navigated: Schema.Boolean,
  selection: Schema.NullOr(OfficeSelectionContext),
});
export type OfficeNavigateResult = typeof OfficeNavigateResult.Type;

export const OfficeSaveInput = Schema.Struct({
  ...OfficeHostTargetInput.fields,
});
export type OfficeSaveInput = typeof OfficeSaveInput.Type;

export const OfficeAutomationSaveHostInput = Schema.Struct({
  clientId: OfficeAutomationClientId,
});
export type OfficeAutomationSaveHostInput = typeof OfficeAutomationSaveHostInput.Type;

export const OfficeSaveResult = Schema.Struct({
  saved: Schema.Boolean,
  hostApp: OfficeHostApp,
  documentTitle: Schema.optional(Schema.NullOr(Schema.String)),
  documentUrl: Schema.optional(Schema.NullOr(Schema.String)),
});
export type OfficeSaveResult = typeof OfficeSaveResult.Type;

export const ExcelReadMode = Schema.Literals([
  "selection",
  "outline",
  "range",
  "search",
  "audit",
  "comments",
  "trace",
]);
export type ExcelReadMode = typeof ExcelReadMode.Type;

export const ExcelTableSummary = Schema.Struct({
  name: Schema.String,
  address: Schema.optional(Schema.String),
  rowCount: Schema.optional(Schema.Int),
  columnCount: Schema.optional(Schema.Int),
  headers: Schema.optional(Schema.Array(Schema.String)),
});
export type ExcelTableSummary = typeof ExcelTableSummary.Type;

export const ExcelChartSummary = Schema.Struct({
  name: Schema.String,
  chartType: Schema.optional(Schema.String),
  title: Schema.optional(Schema.NullOr(Schema.String)),
});
export type ExcelChartSummary = typeof ExcelChartSummary.Type;

export const ExcelPivotTableSummary = Schema.Struct({
  name: Schema.String,
  locationAddress: Schema.optional(Schema.String),
  rowFields: Schema.optional(Schema.Array(Schema.String)),
  columnFields: Schema.optional(Schema.Array(Schema.String)),
  dataFields: Schema.optional(Schema.Array(Schema.String)),
});
export type ExcelPivotTableSummary = typeof ExcelPivotTableSummary.Type;

export const ExcelSheetSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  position: Schema.Int,
  visibility: Schema.String,
  usedRangeAddress: Schema.NullOr(Schema.String),
  rowCount: Schema.Int,
  columnCount: Schema.Int,
  frozenRows: Schema.optional(Schema.Int),
  frozenColumns: Schema.optional(Schema.Int),
  tables: Schema.Array(ExcelTableSummary),
  charts: Schema.Array(ExcelChartSummary),
  pivotTableNames: Schema.optional(Schema.Array(Schema.String)),
  pivotTables: Schema.optional(Schema.Array(ExcelPivotTableSummary)),
});
export type ExcelSheetSummary = typeof ExcelSheetSummary.Type;

export const ExcelCellStyleEntry = Schema.Struct({
  address: Schema.String,
  fillColor: Schema.optional(Schema.String),
  fontColor: Schema.optional(Schema.String),
  bold: Schema.optional(Schema.Boolean),
  italic: Schema.optional(Schema.Boolean),
  fontSize: Schema.optional(Schema.Number),
  horizontalAlignment: Schema.optional(Schema.String),
  numberFormat: Schema.optional(Schema.String),
});
export type ExcelCellStyleEntry = typeof ExcelCellStyleEntry.Type;

export const ExcelRangeSnapshot = Schema.Struct({
  sheetName: Schema.String,
  address: Schema.String,
  rowCount: Schema.Int,
  columnCount: Schema.Int,
  truncated: Schema.Boolean,
  rangeChecksum: Schema.String,
  values: Schema.Array(Schema.Array(OfficeCellScalar)),
  formulas: Schema.optional(Schema.Array(Schema.Array(OfficeCellScalar))),
  displayTexts: Schema.optional(Schema.Array(Schema.Array(Schema.String))),
  numberFormats: Schema.optional(Schema.Array(Schema.Array(Schema.String))),
  mergedRanges: Schema.optional(Schema.Array(Schema.String)),
  cellStyles: Schema.optional(Schema.Array(ExcelCellStyleEntry)),
  cellStylesTruncated: Schema.optional(Schema.Boolean),
  tableName: Schema.optional(Schema.String),
});
export type ExcelRangeSnapshot = typeof ExcelRangeSnapshot.Type;

export const ExcelTraceRef = Schema.Struct({
  sheetName: Schema.String,
  address: Schema.String,
  value: Schema.optional(OfficeCellScalar),
  formula: Schema.optional(OfficeCellScalar),
  depth: Schema.Int,
  via: Schema.optional(Schema.String),
});
export type ExcelTraceRef = typeof ExcelTraceRef.Type;

export const ExcelTraceSummary = Schema.Struct({
  targetSheet: Schema.String,
  targetAddress: Schema.String,
  targetValue: OfficeCellScalar,
  targetFormula: OfficeCellScalar,
  precedents: Schema.Array(ExcelTraceRef),
  dependents: Schema.Array(ExcelTraceRef),
  circularReferences: Schema.Array(Schema.String),
  truncated: Schema.Boolean,
});
export type ExcelTraceSummary = typeof ExcelTraceSummary.Type;

export const ExcelSearchMatch = Schema.Struct({
  sheetName: Schema.String,
  address: Schema.String,
  value: OfficeCellScalar,
  formula: OfficeCellScalar,
  displayText: Schema.optional(Schema.String),
  headerContext: Schema.optional(Schema.String),
});
export type ExcelSearchMatch = typeof ExcelSearchMatch.Type;

export const ExcelFormulaAuditFinding = Schema.Struct({
  address: Schema.String,
  kind: Schema.Literals(["error_value", "hardcoded_in_formula_column", "inconsistent_formula"]),
  value: OfficeCellScalar,
  formula: OfficeCellScalar,
  detail: Schema.String,
});
export type ExcelFormulaAuditFinding = typeof ExcelFormulaAuditFinding.Type;

export const ExcelCommentReply = Schema.Struct({
  id: Schema.String,
  authorName: Schema.String,
  authorEmail: Schema.NullOr(Schema.String),
  creationDate: Schema.NullOr(Schema.String),
  content: Schema.String,
});
export type ExcelCommentReply = typeof ExcelCommentReply.Type;

export const ExcelCommentInfo = Schema.Struct({
  id: Schema.String,
  sheetName: Schema.String,
  cellAddress: Schema.String,
  authorName: Schema.String,
  authorEmail: Schema.NullOr(Schema.String),
  creationDate: Schema.NullOr(Schema.String),
  resolved: Schema.Boolean,
  content: Schema.String,
  replies: Schema.Array(ExcelCommentReply),
});
export type ExcelCommentInfo = typeof ExcelCommentInfo.Type;

export const ExcelReadInput = Schema.Struct({
  ...OfficeHostTargetInput.fields,
  mode: Schema.optional(ExcelReadMode),
  sheetName: Schema.optional(TrimmedNonEmptyString),
  address: Schema.optional(TrimmedNonEmptyString),
  tableName: Schema.optional(TrimmedNonEmptyString),
  includeFormulas: Schema.optional(Schema.Boolean),
  includeDisplayText: Schema.optional(Schema.Boolean),
  includeNumberFormats: Schema.optional(Schema.Boolean),
  includeMergedAreas: Schema.optional(Schema.Boolean),
  includeFormatting: Schema.optional(Schema.Boolean),
  maxCells: Schema.optional(
    Schema.Int.check(
      Schema.isGreaterThan(0),
      Schema.isLessThanOrEqualTo(OFFICE_AUTOMATION_MAX_READ_CELLS),
    ),
  ),
  query: Schema.optional(TrimmedNonEmptyString),
  matchCase: Schema.optional(Schema.Boolean),
  searchFormulas: Schema.optional(Schema.Boolean),
  allSheets: Schema.optional(Schema.Boolean),
  maxResults: Schema.optional(
    Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(100)),
  ),
  includeResolvedComments: Schema.optional(Schema.Boolean),
  traceDirection: Schema.optional(Schema.Literals(["precedents", "dependents", "both"])),
  traceDepth: Schema.optional(
    Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(5)),
  ),
});
export type ExcelReadInput = typeof ExcelReadInput.Type;

export const ExcelReadResult = Schema.Struct({
  mode: ExcelReadMode,
  workbookName: Schema.String,
  activeSheetName: Schema.String,
  selection: Schema.NullOr(OfficeSelectionContext),
  range: Schema.optional(ExcelRangeSnapshot),
  outline: Schema.optional(
    Schema.Struct({
      sheets: Schema.Array(ExcelSheetSummary),
      namedRanges: Schema.Array(
        Schema.Struct({
          name: Schema.String,
          formula: Schema.NullOr(Schema.String),
          comment: Schema.NullOr(Schema.String),
        }),
      ),
    }),
  ),
  search: Schema.optional(
    Schema.Struct({
      query: Schema.String,
      totalMatches: Schema.Int,
      truncated: Schema.Boolean,
      matches: Schema.Array(ExcelSearchMatch),
    }),
  ),
  audit: Schema.optional(
    Schema.Struct({
      sheetName: Schema.String,
      scannedAddress: Schema.String,
      scannedCells: Schema.Int,
      formulaCount: Schema.Int,
      findings: Schema.Array(ExcelFormulaAuditFinding),
      truncated: Schema.Boolean,
    }),
  ),
  comments: Schema.optional(
    Schema.Struct({
      supported: Schema.Boolean,
      totalComments: Schema.Int,
      truncated: Schema.Boolean,
      items: Schema.Array(ExcelCommentInfo),
    }),
  ),
  trace: Schema.optional(ExcelTraceSummary),
});
export type ExcelReadResult = typeof ExcelReadResult.Type;

export const ExcelSheetAction = Schema.Literals([
  "create",
  "rename",
  "activate",
  "delete",
  "copy",
  "freeze",
  "unfreeze",
]);
export type ExcelSheetAction = typeof ExcelSheetAction.Type;

export const ExcelEditOperation = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("write_range"),
    sheetName: Schema.optional(TrimmedNonEmptyString),
    address: TrimmedNonEmptyString.annotate({
      description:
        "Target A1 address (single-cell top-left anchor like 'B2' or exact bounds matching matrix dimensions like 'B2:D5').",
    }),
    values: Schema.optional(Schema.Array(Schema.Array(OfficeCellScalar))),
    formulas: Schema.optional(
      Schema.Array(Schema.Array(OfficeCellScalar)).annotate({
        description: "Preferred for calculated cells (strings starting with '=' or scalar values).",
      }),
    ),
    numberFormats: Schema.optional(Schema.Array(Schema.Array(Schema.String))),
  }),
  Schema.Struct({
    op: Schema.Literal("clear_range"),
    sheetName: Schema.optional(TrimmedNonEmptyString),
    address: TrimmedNonEmptyString,
    applyTo: Schema.optional(Schema.Literals(["all", "contents", "formats"])),
  }),
  Schema.Struct({
    op: Schema.Literal("format_range"),
    sheetName: Schema.optional(TrimmedNonEmptyString),
    address: TrimmedNonEmptyString,
    fontName: Schema.optional(TrimmedNonEmptyString),
    fontSize: Schema.optional(
      Schema.Number.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(409)),
    ),
    bold: Schema.optional(Schema.Boolean),
    italic: Schema.optional(Schema.Boolean),
    underline: Schema.optional(Schema.Literals(["None", "Single", "Double"])),
    fontColor: Schema.optional(Schema.String),
    fillColor: Schema.optional(Schema.String),
    numberFormat: Schema.optional(Schema.String),
    horizontalAlignment: Schema.optional(
      Schema.Literals(["General", "Left", "Center", "Right", "Fill", "Justify"]),
    ),
    verticalAlignment: Schema.optional(
      Schema.Literals(["Top", "Center", "Bottom", "Justify", "Distributed"]),
    ),
    wrapText: Schema.optional(Schema.Boolean),
    columnWidth: Schema.optional(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))),
    rowHeight: Schema.optional(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))),
    borderStyle: Schema.optional(Schema.Literals(["None", "Continuous", "Dash", "Dot", "Double"])),
    borderColor: Schema.optional(Schema.String),
    borderWeight: Schema.optional(Schema.Literals(["Hairline", "Thin", "Medium", "Thick"])),
    merge: Schema.optional(Schema.Boolean),
    autoFitColumns: Schema.optional(Schema.Boolean),
    autoFitRows: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    op: Schema.Literal("insert_rows_columns"),
    sheetName: Schema.optional(TrimmedNonEmptyString),
    dimension: Schema.Literals(["rows", "columns"]),
    index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description: "0-based row or column index where new rows/columns are inserted before.",
    }),
    count: Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(500)),
  }),
  Schema.Struct({
    op: Schema.Literal("delete_rows_columns"),
    sheetName: Schema.optional(TrimmedNonEmptyString),
    dimension: Schema.Literals(["rows", "columns"]),
    index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    count: Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(500)),
  }),
  Schema.Struct({
    op: Schema.Literal("sort_range"),
    sheetName: Schema.optional(TrimmedNonEmptyString),
    address: TrimmedNonEmptyString,
    hasHeaders: Schema.optional(Schema.Boolean),
    fields: Schema.Array(
      Schema.Struct({
        columnIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
        ascending: Schema.optional(Schema.Boolean),
      }),
    ),
  }),
  Schema.Struct({
    op: Schema.Literal("filter_range"),
    sheetName: Schema.optional(TrimmedNonEmptyString),
    action: Schema.Literals(["apply", "clear"]),
    address: Schema.optional(TrimmedNonEmptyString),
    columnIndex: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    values: Schema.optional(Schema.Array(Schema.String)),
  }),
  Schema.Struct({
    op: Schema.Literal("conditional_format"),
    sheetName: Schema.optional(TrimmedNonEmptyString),
    address: TrimmedNonEmptyString,
    action: Schema.Literals(["add", "clear"]),
    ruleType: Schema.optional(
      Schema.Literals(["cell_value", "custom_formula", "color_scale", "data_bar"]),
    ),
    operator: Schema.optional(
      Schema.Literals(["GreaterThan", "LessThan", "EqualTo", "NotEqualTo", "Between"]),
    ),
    formula1: Schema.optional(Schema.String),
    formula2: Schema.optional(Schema.String),
    fillColor: Schema.optional(Schema.String),
    fontColor: Schema.optional(Schema.String),
    bold: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    op: Schema.Literal("data_validation"),
    sheetName: Schema.optional(TrimmedNonEmptyString),
    address: TrimmedNonEmptyString,
    action: Schema.Literals(["set", "clear"]),
    ruleType: Schema.optional(Schema.Literals(["list", "whole_number", "decimal", "date"])),
    values: Schema.optional(Schema.Array(Schema.String)),
    formula1: Schema.optional(Schema.String),
    formula2: Schema.optional(Schema.String),
    operator: Schema.optional(
      Schema.Literals(["Between", "GreaterThan", "LessThan", "EqualTo", "NotEqualTo"]),
    ),
    errorMessage: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    op: Schema.Literal("manage_sheet"),
    action: ExcelSheetAction,
    sheetName: TrimmedNonEmptyString,
    newName: Schema.optional(TrimmedNonEmptyString),
    freezeRows: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    freezeColumns: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  }),
  Schema.Struct({
    op: Schema.Literal("manage_table"),
    action: Schema.Literals(["create", "add_rows", "delete"]),
    sheetName: Schema.optional(TrimmedNonEmptyString),
    tableName: Schema.optional(TrimmedNonEmptyString),
    sourceAddress: Schema.optional(TrimmedNonEmptyString),
    hasHeaders: Schema.optional(Schema.Boolean),
    values: Schema.optional(Schema.Array(Schema.Array(OfficeCellScalar))),
  }),
  Schema.Struct({
    op: Schema.Literal("manage_chart"),
    action: Schema.Literals(["create", "update", "delete"]),
    sheetName: Schema.optional(TrimmedNonEmptyString),
    chartName: Schema.optional(TrimmedNonEmptyString),
    sourceAddress: Schema.optional(TrimmedNonEmptyString),
    chartType: Schema.optional(
      Schema.Literals([
        "ColumnClustered",
        "ColumnStacked",
        "BarClustered",
        "Line",
        "Pie",
        "Area",
        "XYScatter",
      ]),
    ),
    chartTitle: Schema.optional(Schema.String),
    left: Schema.optional(Schema.Number),
    top: Schema.optional(Schema.Number),
    width: Schema.optional(Schema.Number),
    height: Schema.optional(Schema.Number),
  }),
  Schema.Struct({
    op: Schema.Literal("find_replace"),
    sheetName: Schema.optional(TrimmedNonEmptyString),
    address: Schema.optional(TrimmedNonEmptyString),
    findText: TrimmedNonEmptyString,
    replaceText: Schema.String,
    matchCase: Schema.optional(Schema.Boolean),
    matchEntireCell: Schema.optional(Schema.Boolean),
  }),
]);
export type ExcelEditOperation = typeof ExcelEditOperation.Type;

export const ExcelEditInput = Schema.Struct({
  ...OfficeHostTargetInput.fields,
  operations: Schema.Array(ExcelEditOperation).annotate({
    description:
      "Ordered list of 1–50 Excel mutations applied in one batch with unified Undo and automatic post-write formula error checking.",
  }),
  expectedChecksum: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description:
        "Checksum from excel_read to prevent overwriting concurrent user edits before applying operations.",
    }),
  ),
  reason: Schema.optional(
    Schema.String.annotate({
      description: "Short user-facing explanation shown if approval is requested.",
    }),
  ),
});
export type ExcelEditInput = typeof ExcelEditInput.Type;

export const ExcelEditOpOutcome = Schema.Struct({
  op: Schema.String,
  applied: Schema.Boolean,
  sheetName: Schema.optional(Schema.String),
  address: Schema.optional(Schema.String),
  affectedCells: Schema.optional(Schema.Int),
  detail: Schema.optional(Schema.String),
});
export type ExcelEditOpOutcome = typeof ExcelEditOpOutcome.Type;

export const ExcelEditResult = Schema.Struct({
  appliedOperations: Schema.Int,
  activeSheetName: Schema.String,
  overwroteNonEmptyCells: Schema.Int,
  rangeChecksum: Schema.optional(Schema.String),
  results: Schema.Array(ExcelEditOpOutcome),
  formulaErrors: Schema.optional(Schema.Array(ExcelFormulaAuditFinding)),
});
export type ExcelEditResult = typeof ExcelEditResult.Type;

export const ExcelReviewAction = Schema.Literals([
  "add_comment",
  "reply_comment",
  "resolve_comment",
  "reopen_comment",
  "delete_comment",
]);
export type ExcelReviewAction = typeof ExcelReviewAction.Type;

export const ExcelReviewInput = Schema.Struct({
  ...OfficeHostTargetInput.fields,
  action: ExcelReviewAction,
  sheetName: Schema.optional(TrimmedNonEmptyString),
  cellAddress: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description: "Single cell address (e.g. D14) required for add_comment.",
    }),
  ),
  commentId: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description: "Comment ID from excel_read(mode: 'comments') for reply/resolve/reopen/delete.",
    }),
  ),
  content: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description: "Comment or reply text for add_comment / reply_comment.",
    }),
  ),
});
export type ExcelReviewInput = typeof ExcelReviewInput.Type;

export const ExcelReviewResult = Schema.Struct({
  action: ExcelReviewAction,
  sheetName: Schema.optional(Schema.String),
  cellAddress: Schema.optional(Schema.String),
  commentId: Schema.NullOr(Schema.String),
  replyId: Schema.optional(Schema.NullOr(Schema.String)),
  resolved: Schema.optional(Schema.Boolean),
});
export type ExcelReviewResult = typeof ExcelReviewResult.Type;

export const ExcelExecuteScriptInput = Schema.Struct({
  ...OfficeHostTargetInput.fields,
  summary: TrimmedNonEmptyString.check(Schema.isMaxLength(200)).annotate({
    description:
      "Short user-facing summary of what the Excel script will do (shown in the Office task pane approval card).",
  }),
  script: TrimmedNonEmptyString.check(
    Schema.isMaxLength(OFFICE_AUTOMATION_MAX_SCRIPT_CHARS),
  ).annotate({
    description:
      "Async JavaScript function body executing inside Excel.run(async (context) => { ... }) with parameters (context, Excel, args). Call `await context.sync()` after loading properties and `return` a JSON-serializable result.",
  }),
  args: Schema.optional(
    Schema.Record(Schema.String, Schema.Unknown).annotate({
      description:
        "Optional JSON-serializable arguments passed into the script as `args` so data stays separate from code.",
    }),
  ),
  readOnly: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Hint whether the script only inspects the workbook. User approval in the Office task pane is always required regardless.",
    }),
  ),
  expectedChecksum: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description:
        "Optional rangeChecksum from excel_read to guard against concurrent user edits before running the script.",
    }),
  ),
  reason: Schema.optional(
    Schema.String.annotate({
      description: "Optional rationale displayed in the Office task pane approval card.",
    }),
  ),
});
export type ExcelExecuteScriptInput = typeof ExcelExecuteScriptInput.Type;

export const ExcelExecuteScriptResult = Schema.Struct({
  result: Schema.Unknown,
  resultTruncated: Schema.optional(Schema.Boolean),
});
export type ExcelExecuteScriptResult = typeof ExcelExecuteScriptResult.Type;

export const WordRichContentFormat = Schema.Literals(["text", "html", "ooxml"]);
export type WordRichContentFormat = typeof WordRichContentFormat.Type;

export const WordEditDiffMode = Schema.Literals(["auto", "surgical", "replace"]);
export type WordEditDiffMode = typeof WordEditDiffMode.Type;

export const WordEditStrategy = Schema.Literals([
  "surgical_diff",
  "full_replace",
  "insert",
  "delete",
]);
export type WordEditStrategy = typeof WordEditStrategy.Type;

export const WordBuiltInStyle = Schema.Literals([
  "Normal",
  "Title",
  "Subtitle",
  "Heading1",
  "Heading2",
  "Heading3",
  "Quote",
]);
export type WordBuiltInStyle = typeof WordBuiltInStyle.Type;

export const WordInlineRevision = Schema.Struct({
  type: Schema.Literals(["ins", "del"]),
  author: Schema.String,
  date: Schema.NullOr(Schema.String),
  text: Schema.String,
});
export type WordInlineRevision = typeof WordInlineRevision.Type;

export const WordCheckboxItem = Schema.Struct({
  checked: Schema.Boolean,
  label: Schema.optional(Schema.String),
});
export type WordCheckboxItem = typeof WordCheckboxItem.Type;

export const WordListInfo = Schema.Struct({
  level: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  marker: Schema.String,
  ordered: Schema.Boolean,
});
export type WordListInfo = typeof WordListInfo.Type;

export const WordLinkItem = Schema.Struct({
  text: Schema.String,
  url: Schema.optional(Schema.String),
  anchor: Schema.optional(Schema.String),
});
export type WordLinkItem = typeof WordLinkItem.Type;

export const WordFootnoteItem = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["footnote", "endnote"]),
  text: Schema.String,
});
export type WordFootnoteItem = typeof WordFootnoteItem.Type;

export const WordImagePlaceholder = Schema.Struct({
  alt: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
});
export type WordImagePlaceholder = typeof WordImagePlaceholder.Type;

export const WordParagraphBlock = Schema.Struct({
  kind: Schema.Literal("paragraph"),
  blockIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  paragraphIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  style: Schema.String,
  headingLevel: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  list: Schema.optional(WordListInfo),
  text: Schema.String,
  selected: Schema.optional(Schema.Boolean),
  checkboxes: Schema.optional(Schema.Array(WordCheckboxItem)),
  revisions: Schema.optional(Schema.Array(WordInlineRevision)),
  commentIds: Schema.optional(Schema.Array(Schema.String)),
  textBoxes: Schema.optional(Schema.Array(Schema.String)),
  links: Schema.optional(Schema.Array(WordLinkItem)),
  bookmarks: Schema.optional(Schema.Array(Schema.String)),
  crossRefs: Schema.optional(Schema.Array(Schema.String)),
  footnoteRefs: Schema.optional(Schema.Array(WordFootnoteItem)),
  images: Schema.optional(Schema.Array(WordImagePlaceholder)),
});
export type WordParagraphBlock = typeof WordParagraphBlock.Type;

export const WordTableCellBlock = Schema.Struct({
  cellIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  colIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  colSpan: Schema.optional(Schema.Int.check(Schema.isGreaterThan(1))),
  rowSpan: Schema.optional(Schema.Int.check(Schema.isGreaterThan(1))),
  mergedContinuation: Schema.optional(Schema.Boolean),
  paragraphIndices: Schema.Array(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  text: Schema.String,
  selected: Schema.optional(Schema.Boolean),
  checkboxes: Schema.optional(Schema.Array(WordCheckboxItem)),
  revisions: Schema.optional(Schema.Array(WordInlineRevision)),
  commentIds: Schema.optional(Schema.Array(Schema.String)),
  links: Schema.optional(Schema.Array(WordLinkItem)),
  bookmarks: Schema.optional(Schema.Array(Schema.String)),
  crossRefs: Schema.optional(Schema.Array(Schema.String)),
  footnoteRefs: Schema.optional(Schema.Array(WordFootnoteItem)),
  images: Schema.optional(Schema.Array(WordImagePlaceholder)),
});
export type WordTableCellBlock = typeof WordTableCellBlock.Type;

export const WordTableRowBlock = Schema.Struct({
  rowIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  isHeader: Schema.optional(Schema.Boolean),
  cells: Schema.Array(WordTableCellBlock),
});
export type WordTableRowBlock = typeof WordTableRowBlock.Type;

export const WordIndexRange = Schema.Struct({
  start: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  end: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type WordIndexRange = typeof WordIndexRange.Type;

export const WordTableBlock = Schema.Struct({
  kind: Schema.Literal("table"),
  blockIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  tableIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  startParagraphIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  endParagraphIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  rowCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  columnCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  hasMergedCells: Schema.Boolean,
  selected: Schema.optional(Schema.Boolean),
  selectedRowRange: Schema.optional(WordIndexRange),
  selectedColRange: Schema.optional(WordIndexRange),
  emptyRowIndices: Schema.optional(
    Schema.Array(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  ),
  tableChecksum: Schema.String,
  startRow: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  truncatedRows: Schema.optional(Schema.Boolean),
  rows: Schema.Array(WordTableRowBlock),
});
export type WordTableBlock = typeof WordTableBlock.Type;

export const WordBlock = Schema.Union([WordParagraphBlock, WordTableBlock]);
export type WordBlock = typeof WordBlock.Type;

export const WordHeadingSummary = Schema.Struct({
  blockIndex: Schema.Int,
  paragraphIndex: Schema.Int,
  level: Schema.Int,
  style: Schema.String,
  text: Schema.String,
});
export type WordHeadingSummary = typeof WordHeadingSummary.Type;

export const WordTableSummary = Schema.Struct({
  blockIndex: Schema.Int,
  tableIndex: Schema.Int,
  rowCount: Schema.Int,
  columnCount: Schema.Int,
  hasMergedCells: Schema.Boolean,
  headerPreview: Schema.String,
  emptyRowCount: Schema.optional(Schema.Int),
});
export type WordTableSummary = typeof WordTableSummary.Type;

export const WordHeaderFooterSummary = Schema.Struct({
  sectionIndex: Schema.Int,
  kind: Schema.Literals(["header", "footer"]),
  text: Schema.String,
});
export type WordHeaderFooterSummary = typeof WordHeaderFooterSummary.Type;

export const WordSelectionLocation = Schema.Struct({
  blockIndex: Schema.Int,
  bodyStartParagraph: Schema.Int,
  bodyEndParagraph: Schema.Int,
  headingPath: Schema.Array(Schema.String),
  inTable: Schema.Boolean,
  tableIndex: Schema.optional(Schema.Int),
});
export type WordSelectionLocation = typeof WordSelectionLocation.Type;

export const WordCommentReplyItem = Schema.Struct({
  id: Schema.String,
  authorName: Schema.String,
  authorEmail: Schema.NullOr(Schema.String),
  creationDate: Schema.NullOr(Schema.String),
  content: Schema.String,
});
export type WordCommentReplyItem = typeof WordCommentReplyItem.Type;

export const WordCommentItem = Schema.Struct({
  id: Schema.String,
  authorName: Schema.String,
  authorEmail: Schema.NullOr(Schema.String),
  creationDate: Schema.NullOr(Schema.String),
  resolved: Schema.Boolean,
  anchoredText: Schema.String,
  content: Schema.String,
  replies: Schema.Array(WordCommentReplyItem),
});
export type WordCommentItem = typeof WordCommentItem.Type;

export const WordTrackedChangeItem = Schema.Struct({
  index: Schema.Int,
  type: Schema.Literals(["Added", "Deleted", "None"]),
  author: Schema.String,
  date: Schema.NullOr(Schema.String),
  text: Schema.String,
});
export type WordTrackedChangeItem = typeof WordTrackedChangeItem.Type;

export const WordReviewSummary = Schema.Struct({
  commentsSupported: Schema.Boolean,
  trackedChangesSupported: Schema.Boolean,
  trackedChangesSource: Schema.Literals(["native", "ooxml_fallback", "unavailable"]),
  canAcceptRejectTrackedChanges: Schema.Boolean,
  totalComments: Schema.Int,
  totalTrackedChanges: Schema.Int,
  commentsTruncated: Schema.Boolean,
  trackedChangesTruncated: Schema.Boolean,
  comments: Schema.Array(WordCommentItem),
  trackedChanges: Schema.Array(WordTrackedChangeItem),
});
export type WordReviewSummary = typeof WordReviewSummary.Type;

export const WordSearchMatch = Schema.Struct({
  blockIndex: Schema.Int,
  blockKind: Schema.Literals(["paragraph", "table"]),
  paragraphIndex: Schema.Int,
  tableCell: Schema.optional(
    Schema.Struct({
      tableIndex: Schema.Int,
      rowIndex: Schema.Int,
      cellIndex: Schema.Int,
      colIndex: Schema.Int,
    }),
  ),
  style: Schema.String,
  text: Schema.String,
  occurrences: Schema.Int,
  headingPath: Schema.Array(Schema.String),
});
export type WordSearchMatch = typeof WordSearchMatch.Type;

export const WordSearchSummary = Schema.Struct({
  query: Schema.String,
  totalMatches: Schema.Int,
  matchingBlockCount: Schema.Int,
  truncated: Schema.Boolean,
  matches: Schema.Array(WordSearchMatch),
});
export type WordSearchSummary = typeof WordSearchSummary.Type;

export const WordReadMode = Schema.Literals([
  "outline",
  "selection",
  "blocks",
  "table",
  "search",
  "review",
]);
export type WordReadMode = typeof WordReadMode.Type;

export const WordReadInput = Schema.Struct({
  ...OfficeHostTargetInput.fields,
  mode: Schema.optional(
    WordReadMode.annotate({
      description:
        "What to read: 'selection' (default: active selection with surrounding blocks), 'outline' (headings, tables, headers/footers), 'blocks' (paginated block window), 'table' (list or read a table), 'search' (read-only body search), or 'review' (comments & tracked changes).",
    }),
  ),
  startBlock: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description: "0-based starting block index for mode 'blocks' (default 0).",
    }),
  ),
  maxBlocks: Schema.optional(
    Schema.Int.check(
      Schema.isGreaterThan(0),
      Schema.isLessThanOrEqualTo(OFFICE_AUTOMATION_MAX_WORD_BLOCKS),
    ).annotate({ description: "Max top-level blocks to return (default 40, cap 150)." }),
  ),
  contextBefore: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(40)).annotate({
      description:
        "Surrounding blocks before the active selection block in mode 'selection' (default 8, cap 40).",
    }),
  ),
  contextAfter: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(40)).annotate({
      description:
        "Surrounding blocks after the active selection block in mode 'selection' (default 4, cap 40).",
    }),
  ),
  tableIndex: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description:
        "0-based table index for mode 'table'. Omit to read the selection's table (or list all tables if cursor is outside a table).",
    }),
  ),
  startRow: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description: "0-based starting row index for paginating large tables in mode 'table'.",
    }),
  ),
  maxRows: Schema.optional(
    Schema.Int.check(
      Schema.isGreaterThan(0),
      Schema.isLessThanOrEqualTo(OFFICE_AUTOMATION_MAX_WORD_TABLE_ROWS),
    ).annotate({ description: "Max rows to return in mode 'table' (default 50, cap 100)." }),
  ),
  query: Schema.optional(
    TrimmedNonEmptyString.check(Schema.isMaxLength(500)).annotate({
      description: "Text or phrase to search across paragraphs and tables when mode is 'search'.",
    }),
  ),
  matchCase: Schema.optional(
    Schema.Boolean.annotate({
      description: "Case-sensitive search in mode 'search'. Default false.",
    }),
  ),
  matchWholeWord: Schema.optional(
    Schema.Boolean.annotate({ description: "Whole-word search in mode 'search'. Default false." }),
  ),
  maxResults: Schema.optional(
    Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(100)).annotate({
      description: "Max search matches to return in mode 'search' (default 25, cap 100).",
    }),
  ),
  includeReview: Schema.optional(
    Schema.Literals(["all", "comments", "tracked_changes"]).annotate({
      description:
        "Which review items to read in mode 'review': 'all' (default), 'comments', or 'tracked_changes'.",
    }),
  ),
  includeResolvedComments: Schema.optional(
    Schema.Boolean.annotate({
      description: "Include resolved comments in mode 'review'. Default true.",
    }),
  ),
  maxReviewItems: Schema.optional(
    Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(200)).annotate({
      description:
        "Max comments and tracked changes to return in mode 'review' (default 50, cap 200).",
    }),
  ),
  includeFormat: Schema.optional(
    WordRichContentFormat.annotate({
      description:
        "Return structured blocks only ('text', default) or also include raw 'html' or 'ooxml' for the read target.",
    }),
  ),
  maxContentChars: Schema.optional(
    Schema.Int.check(
      Schema.isGreaterThan(0),
      Schema.isLessThanOrEqualTo(OFFICE_AUTOMATION_MAX_WORD_RICH_CONTENT_CHARS),
    ).annotate({ description: "Max characters of HTML/OOXML content to return (cap 250000)." }),
  ),
});
export type WordReadInput = typeof WordReadInput.Type;

export const WordReadResult = Schema.Struct({
  mode: WordReadMode,
  documentTitle: Schema.String,
  irSource: Schema.Literals(["ooxml", "office_js_fallback"]),
  totalBlocks: Schema.Int,
  totalParagraphs: Schema.Int,
  totalTables: Schema.Int,
  totalChars: Schema.Int,
  trackChangesSupported: Schema.Boolean,
  trackChangesMode: Schema.NullOr(Schema.String),
  documentChecksum: Schema.String,
  selection: Schema.NullOr(OfficeSelectionContext),
  selectionLocation: Schema.NullOr(WordSelectionLocation),
  headingPath: Schema.optional(Schema.Array(Schema.String)),
  headings: Schema.optional(Schema.Array(WordHeadingSummary)),
  tables: Schema.optional(Schema.Array(WordTableSummary)),
  headersFooters: Schema.optional(Schema.Array(WordHeaderFooterSummary)),
  footnotes: Schema.optional(Schema.Array(WordFootnoteItem)),
  styles: Schema.optional(Schema.Array(Schema.String)),
  startBlock: Schema.optional(Schema.Int),
  blocks: Schema.optional(Schema.Array(WordBlock)),
  truncated: Schema.optional(Schema.Boolean),
  search: Schema.optional(WordSearchSummary),
  review: Schema.optional(WordReviewSummary),
  contentFormat: Schema.optional(Schema.Literals(["html", "ooxml"])),
  content: Schema.optional(Schema.String),
  contentTruncated: Schema.optional(Schema.Boolean),
});
export type WordReadResult = typeof WordReadResult.Type;

export const WordTableCellEdit = Schema.Struct({
  rowIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
    description: "0-based row index inside the target table.",
  }),
  cellIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
    description:
      "0-based physical cell index inside the target row (use `cellIndex` from `word_read`; never target a `mergedContinuation` cell).",
  }),
  text: Schema.String.check(
    Schema.isMaxLength(OFFICE_AUTOMATION_MAX_WORD_RICH_CONTENT_CHARS),
  ).annotate({
    description: "Cell content (plain text or HTML fragment matching `format`).",
  }),
  format: Schema.optional(
    Schema.Literals(["text", "html"]).annotate({
      description: "Cell content format: 'text' (default) or 'html'.",
    }),
  ),
});
export type WordTableCellEdit = typeof WordTableCellEdit.Type;

export const WordEditOperation = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("replace_paragraph"),
    paragraphIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description: "0-based top-level paragraph index from `word_read`.",
    }),
    text: Schema.String.check(Schema.isMaxLength(OFFICE_AUTOMATION_MAX_WORD_RICH_CONTENT_CHARS)),
    format: Schema.optional(WordRichContentFormat),
    diffMode: Schema.optional(WordEditDiffMode),
  }),
  Schema.Struct({
    op: Schema.Literal("insert_paragraph"),
    position: Schema.Literals([
      "before",
      "after",
      "before_table",
      "after_table",
      "start_body",
      "end_body",
    ]),
    paragraphIndex: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    tableIndex: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    text: Schema.String.check(Schema.isMaxLength(OFFICE_AUTOMATION_MAX_WORD_RICH_CONTENT_CHARS)),
    format: Schema.optional(WordRichContentFormat),
    styleBuiltIn: Schema.optional(WordBuiltInStyle),
    style: Schema.optional(
      TrimmedNonEmptyString.annotate({
        description:
          "Optional custom or localized Word style name (e.g. from `word_read(mode: 'outline').styles`). Overrides `styleBuiltIn` when provided.",
      }),
    ),
  }),
  Schema.Struct({
    op: Schema.Literal("delete_paragraph"),
    paragraphIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
  Schema.Struct({
    op: Schema.Literal("replace_body"),
    text: Schema.String.check(Schema.isMaxLength(OFFICE_AUTOMATION_MAX_WORD_RICH_CONTENT_CHARS)),
    format: Schema.optional(WordRichContentFormat),
  }),
  Schema.Struct({
    op: Schema.Literal("replace_comment_anchor"),
    commentId: TrimmedNonEmptyString.annotate({
      description:
        "Comment ID from `word_read(mode: 'review')` whose exact anchored range will be edited.",
    }),
    text: Schema.String.check(Schema.isMaxLength(OFFICE_AUTOMATION_MAX_WORD_RICH_CONTENT_CHARS)),
    diffMode: Schema.optional(WordEditDiffMode),
    replyText: Schema.optional(
      TrimmedNonEmptyString.annotate({
        description: "Optional reply to post on the comment thread after applying the edit.",
      }),
    ),
    resolveComment: Schema.optional(
      Schema.Boolean.annotate({
        description: "Set true to mark the comment resolved after editing.",
      }),
    ),
  }),
  Schema.Struct({
    op: Schema.Literal("update_table_cells"),
    tableIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description: "0-based table index from `word_read`.",
    }),
    cells: Schema.Array(WordTableCellEdit).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(OFFICE_AUTOMATION_MAX_WORD_TABLE_CELL_EDITS),
    ),
    diffMode: Schema.optional(WordEditDiffMode),
  }),
  Schema.Struct({
    op: Schema.Literal("add_table_rows"),
    tableIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    values: Schema.Array(Schema.Array(Schema.String)),
    insertLocation: Schema.optional(Schema.Literals(["start", "end", "before_row", "after_row"])),
    rowIndex: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  }),
  Schema.Struct({
    op: Schema.Literal("delete_table_rows"),
    tableIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    rowIndices: Schema.Array(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  }),
  Schema.Struct({
    op: Schema.Literal("insert_table"),
    values: Schema.Array(Schema.Array(Schema.String)),
    insertLocation: Schema.optional(
      Schema.Literals([
        "selection",
        "before_paragraph",
        "after_paragraph",
        "start_body",
        "end_body",
      ]),
    ),
    paragraphIndex: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    headerRowCount: Schema.optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(5)),
    ),
    style: Schema.optional(TrimmedNonEmptyString),
  }),
  Schema.Struct({
    op: Schema.Literal("find_replace"),
    findText: TrimmedNonEmptyString,
    replaceText: Schema.String,
    matchCase: Schema.optional(Schema.Boolean),
    matchWholeWord: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    op: Schema.Literal("format_paragraph"),
    paragraphIndex: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    styleBuiltIn: Schema.optional(WordBuiltInStyle),
    style: Schema.optional(
      TrimmedNonEmptyString.annotate({
        description: "Optional custom or localized Word style name. Overrides `styleBuiltIn`.",
      }),
    ),
    bold: Schema.optional(Schema.Boolean),
    italic: Schema.optional(Schema.Boolean),
    fontColor: Schema.optional(Schema.String),
    alignment: Schema.optional(Schema.Literals(["Left", "Centered", "Right", "Justified"])),
  }),
]);
export type WordEditOperation = typeof WordEditOperation.Type;

export const WordEditInput = Schema.Struct({
  ...OfficeHostTargetInput.fields,
  operations: Schema.Array(WordEditOperation)
    .check(Schema.isMinLength(1), Schema.isMaxLength(OFFICE_AUTOMATION_MAX_WORD_EDIT_OPS))
    .annotate({
      description: "Ordered list of atomic edit operations (1–50 ops per call).",
    }),
  useTrackChanges: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Override Word Track Changes for this edit batch. Omit to respect the user's Word sidebar Track Changes toggle (default true).",
    }),
  ),
  expectedChecksum: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description:
        "Checksum (`documentChecksum` or `tableChecksum`) from `word_read` to guard against concurrent user edits.",
    }),
  ),
  reason: Schema.optional(
    Schema.String.annotate({
      description: "Short user-facing explanation shown if approval is requested.",
    }),
  ),
});
export type WordEditInput = typeof WordEditInput.Type;

export const WordEditOpOutcome = Schema.Struct({
  op: Schema.String,
  applied: Schema.Boolean,
  affectedParagraphs: Schema.optional(Schema.Int),
  affectedCells: Schema.optional(Schema.Int),
  affectedRows: Schema.optional(Schema.Int),
  matchedCount: Schema.optional(Schema.Int),
  replacedCount: Schema.optional(Schema.Int),
  tableIndex: Schema.optional(Schema.Int),
  editStrategy: Schema.optional(WordEditStrategy),
  surgicalOpCount: Schema.optional(Schema.Int),
  detail: Schema.optional(Schema.String),
});
export type WordEditOpOutcome = typeof WordEditOpOutcome.Type;

export const WordEditResult = Schema.Struct({
  appliedOperations: Schema.Int,
  trackChangesApplied: Schema.Boolean,
  documentChecksum: Schema.String,
  results: Schema.Array(WordEditOpOutcome),
  affectedBlocks: Schema.optional(Schema.Array(WordBlock)),
});
export type WordEditResult = typeof WordEditResult.Type;

export const WordReviewAction = Schema.Literals([
  "add_comment",
  "reply_comment",
  "resolve_comment",
  "reopen_comment",
  "delete_comment",
  "accept_change",
  "reject_change",
  "accept_all_changes",
  "reject_all_changes",
]);
export type WordReviewAction = typeof WordReviewAction.Type;

export const WordReviewInput = Schema.Struct({
  ...OfficeHostTargetInput.fields,
  action: WordReviewAction,
  content: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description: "Comment or reply text when action is `add_comment` or `reply_comment`.",
    }),
  ),
  paragraphIndex: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description:
        "0-based paragraph index when action is `add_comment`. Omit to comment on active selection.",
    }),
  ),
  searchText: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description: "Optional exact phrase inside the paragraph/body to anchor `add_comment`.",
    }),
  ),
  commentId: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description:
        "Comment ID from `word_read(mode: 'review')` for reply/resolve/reopen/delete comment actions.",
    }),
  ),
  changeIndex: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description:
        "0-based tracked change index from `word_read(mode: 'review')` for `accept_change` or `reject_change`.",
    }),
  ),
  reason: Schema.optional(Schema.String),
});
export type WordReviewInput = typeof WordReviewInput.Type;

export const WordReviewResult = Schema.Struct({
  action: WordReviewAction,
  commentId: Schema.NullOr(Schema.String),
  replyId: Schema.optional(Schema.NullOr(Schema.String)),
  anchoredText: Schema.optional(Schema.String),
  resolved: Schema.optional(Schema.Boolean),
  affectedChanges: Schema.optional(Schema.Int),
  remainingTrackedChanges: Schema.optional(Schema.Int),
});
export type WordReviewResult = typeof WordReviewResult.Type;

export const WordExecuteScriptInput = Schema.Struct({
  ...OfficeHostTargetInput.fields,
  summary: TrimmedNonEmptyString.check(Schema.isMaxLength(200)).annotate({
    description:
      "Short user-facing summary of what the script will do (shown in the Office task pane approval card).",
  }),
  script: TrimmedNonEmptyString.check(
    Schema.isMaxLength(OFFICE_AUTOMATION_MAX_WORD_SCRIPT_CHARS),
  ).annotate({
    description:
      "Async JavaScript function body executing inside Word.run(async (context) => { ... }) with parameters (context, Word, args). Call `await context.sync()` after loading properties and `return` a JSON-serializable result.",
  }),
  args: Schema.optional(
    Schema.Record(Schema.String, Schema.Unknown).annotate({
      description:
        "Optional JSON-serializable arguments passed into the script as `args` so data stays separate from code.",
    }),
  ),
  readOnly: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Set true if the script only reads/inspects the document (skips toggling Track Changes). User approval in the Office task pane is always required regardless.",
    }),
  ),
  useTrackChanges: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Enable Word Track Changes while running the script when supported. Defaults to true unless readOnly is true.",
    }),
  ),
  expectedChecksum: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description:
        "Optional `documentChecksum` from `word_read` to guard against concurrent user edits before execution.",
    }),
  ),
  reason: Schema.optional(
    Schema.String.annotate({
      description: "Optional rationale displayed in the Office task pane approval card.",
    }),
  ),
});
export type WordExecuteScriptInput = typeof WordExecuteScriptInput.Type;

export const WordExecuteScriptResult = Schema.Struct({
  result: Schema.Unknown,
  trackChangesApplied: Schema.Boolean,
  resultTruncated: Schema.optional(Schema.Boolean),
});
export type WordExecuteScriptResult = typeof WordExecuteScriptResult.Type;

export const PptReadMode = Schema.Literals(["slide", "outline", "search"]);
export type PptReadMode = typeof PptReadMode.Type;

export const PptSlideSummary = Schema.Struct({
  index: Schema.Int,
  id: Schema.String,
  title: Schema.NullOr(Schema.String),
  layoutName: Schema.optional(Schema.NullOr(Schema.String)),
  shapeCount: Schema.Int,
  hasTable: Schema.optional(Schema.Boolean),
  hasNotes: Schema.optional(Schema.Boolean),
  textSnippet: Schema.String,
});
export type PptSlideSummary = typeof PptSlideSummary.Type;

export const PptMasterSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  layouts: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
    }),
  ),
});
export type PptMasterSummary = typeof PptMasterSummary.Type;

export const PptShapeFontSummary = Schema.Struct({
  name: Schema.optional(Schema.String),
  size: Schema.optional(Schema.Number),
  bold: Schema.optional(Schema.Boolean),
  italic: Schema.optional(Schema.Boolean),
  color: Schema.optional(Schema.String),
});
export type PptShapeFontSummary = typeof PptShapeFontSummary.Type;

export const PptShapeTableData = Schema.Struct({
  rowCount: Schema.Int,
  columnCount: Schema.Int,
  rows: Schema.Array(Schema.Array(Schema.String)),
});
export type PptShapeTableData = typeof PptShapeTableData.Type;

export const PptParagraphAlignment = Schema.Literals(["Left", "Center", "Right", "Justify"]);
export type PptParagraphAlignment = typeof PptParagraphAlignment.Type;

export const PptParagraphInfo = Schema.Struct({
  text: Schema.String,
  alignment: Schema.optional(Schema.String),
  bullet: Schema.optional(Schema.Boolean),
  indentLevel: Schema.optional(Schema.Int),
});
export type PptParagraphInfo = typeof PptParagraphInfo.Type;

export const PptShapeInfo = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  type: Schema.String,
  placeholderType: Schema.optional(Schema.String),
  selected: Schema.optional(Schema.Boolean),
  isGroup: Schema.optional(Schema.Boolean),
  childShapeCount: Schema.optional(Schema.Int),
  parentGroupId: Schema.optional(Schema.String),
  groupPath: Schema.optional(Schema.Array(Schema.String)),
  text: Schema.NullOr(Schema.String),
  left: Schema.NullOr(Schema.Number),
  top: Schema.NullOr(Schema.Number),
  width: Schema.NullOr(Schema.Number),
  height: Schema.NullOr(Schema.Number),
  font: Schema.optional(PptShapeFontSummary),
  fillColor: Schema.optional(Schema.String),
  horizontalAlignment: Schema.optional(Schema.String),
  bulletVisible: Schema.optional(Schema.Boolean),
  paragraphs: Schema.optional(Schema.Array(PptParagraphInfo)),
  table: Schema.optional(PptShapeTableData),
});
export type PptShapeInfo = typeof PptShapeInfo.Type;

export const PptLayoutWarning = Schema.Struct({
  kind: Schema.Literals(["out_of_bounds", "overlap"]),
  shapeId: Schema.String,
  shapeName: Schema.String,
  otherShapeId: Schema.optional(Schema.String),
  otherShapeName: Schema.optional(Schema.String),
  detail: Schema.String,
});
export type PptLayoutWarning = typeof PptLayoutWarning.Type;

export const PptSlideDetail = Schema.Struct({
  slideIndex: Schema.Int,
  slideId: Schema.String,
  layoutName: Schema.optional(Schema.NullOr(Schema.String)),
  slideChecksum: Schema.String,
  shapes: Schema.Array(PptShapeInfo),
  notes: Schema.NullOr(Schema.String),
  layoutWarnings: Schema.optional(Schema.Array(PptLayoutWarning)),
});
export type PptSlideDetail = typeof PptSlideDetail.Type;

export const PptSearchMatch = Schema.Struct({
  slideIndex: Schema.Int,
  slideId: Schema.String,
  shapeId: Schema.optional(Schema.String),
  shapeName: Schema.optional(Schema.String),
  groupPath: Schema.optional(Schema.Array(Schema.String)),
  inNotes: Schema.Boolean,
  snippet: Schema.String,
});
export type PptSearchMatch = typeof PptSearchMatch.Type;

export const PptReadInput = Schema.Struct({
  ...OfficeHostTargetInput.fields,
  mode: Schema.optional(PptReadMode),
  slideIndex: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  startSlide: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  maxSlides: Schema.optional(
    Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(20)).annotate({
      description: "Maximum slides to read in 'slide' mode (1–20).",
    }),
  ),
  includeFormatting: Schema.optional(Schema.Boolean),
  includeMasters: Schema.optional(Schema.Boolean),
  query: Schema.optional(TrimmedNonEmptyString),
  matchCase: Schema.optional(Schema.Boolean),
  includeNotes: Schema.optional(Schema.Boolean),
  maxResults: Schema.optional(
    Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(100)),
  ),
});
export type PptReadInput = typeof PptReadInput.Type;

export const PptReadResult = Schema.Struct({
  mode: PptReadMode,
  presentationTitle: Schema.String,
  slideCount: Schema.Int,
  activeSlideIndex: Schema.Int,
  slideWidth: Schema.optional(Schema.Number),
  slideHeight: Schema.optional(Schema.Number),
  selection: Schema.NullOr(OfficeSelectionContext),
  slides: Schema.optional(Schema.Array(PptSlideDetail)),
  outline: Schema.optional(
    Schema.Struct({
      slides: Schema.Array(PptSlideSummary),
      masters: Schema.optional(Schema.Array(PptMasterSummary)),
    }),
  ),
  search: Schema.optional(
    Schema.Struct({
      query: Schema.String,
      totalMatches: Schema.Int,
      truncated: Schema.Boolean,
      matches: Schema.Array(PptSearchMatch),
    }),
  ),
});
export type PptReadResult = typeof PptReadResult.Type;

export const PptGeometricShapeType = Schema.Literals([
  "Rectangle",
  "RoundRectangle",
  "Ellipse",
  "Triangle",
  "RightArrow",
  "LeftArrow",
  "DownArrow",
  "UpArrow",
  "Line",
  "Callout",
]);
export type PptGeometricShapeType = typeof PptGeometricShapeType.Type;

export const PptParagraphInput = Schema.Struct({
  text: Schema.String,
  bullet: Schema.optional(Schema.Boolean),
  alignment: Schema.optional(PptParagraphAlignment),
});
export type PptParagraphInput = typeof PptParagraphInput.Type;

const PptShapeStyleFields = {
  fontName: Schema.optional(TrimmedNonEmptyString),
  fontSize: Schema.optional(
    Schema.Number.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(400)),
  ),
  bold: Schema.optional(Schema.Boolean),
  italic: Schema.optional(Schema.Boolean),
  fontColor: Schema.optional(Schema.String),
  fillColor: Schema.optional(Schema.String),
  lineColor: Schema.optional(Schema.String),
  lineWeight: Schema.optional(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))),
  horizontalAlignment: Schema.optional(PptParagraphAlignment),
  bulletVisible: Schema.optional(Schema.Boolean),
  left: Schema.optional(Schema.Number),
  top: Schema.optional(Schema.Number),
  width: Schema.optional(Schema.Number),
  height: Schema.optional(Schema.Number),
} as const;

export const PptEditOperation = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("update_shape"),
    slideIndex: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    slideId: Schema.optional(TrimmedNonEmptyString),
    shapeId: TrimmedNonEmptyString,
    text: Schema.optional(Schema.String),
    paragraphs: Schema.optional(Schema.Array(PptParagraphInput)),
    ...PptShapeStyleFields,
  }),
  Schema.Struct({
    op: Schema.Literal("add_textbox"),
    slideIndex: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    slideId: Schema.optional(TrimmedNonEmptyString),
    text: Schema.optional(Schema.String),
    paragraphs: Schema.optional(Schema.Array(PptParagraphInput)),
    ...PptShapeStyleFields,
  }),
  Schema.Struct({
    op: Schema.Literal("add_shape"),
    slideIndex: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    slideId: Schema.optional(TrimmedNonEmptyString),
    geometricShapeType: PptGeometricShapeType,
    text: Schema.optional(Schema.String),
    ...PptShapeStyleFields,
  }),
  Schema.Struct({
    op: Schema.Literal("add_table"),
    slideIndex: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    slideId: Schema.optional(TrimmedNonEmptyString),
    values: Schema.Array(Schema.Array(Schema.String)),
    left: Schema.optional(Schema.Number),
    top: Schema.optional(Schema.Number),
    width: Schema.optional(Schema.Number),
    height: Schema.optional(Schema.Number),
  }),
  Schema.Struct({
    op: Schema.Literal("update_table_cells"),
    slideIndex: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    slideId: Schema.optional(TrimmedNonEmptyString),
    shapeId: TrimmedNonEmptyString,
    cells: Schema.Array(
      Schema.Struct({
        rowIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
        cellIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
        text: Schema.String,
      }),
    ),
  }),
  Schema.Struct({
    op: Schema.Literal("delete_shape"),
    slideIndex: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    slideId: Schema.optional(TrimmedNonEmptyString),
    shapeId: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    op: Schema.Literal("edit_notes"),
    slideIndex: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    slideId: Schema.optional(TrimmedNonEmptyString),
    notes: Schema.String,
    append: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    op: Schema.Literal("find_replace"),
    slideIndex: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    slideId: Schema.optional(TrimmedNonEmptyString),
    findText: TrimmedNonEmptyString,
    replaceText: Schema.String,
    matchCase: Schema.optional(Schema.Boolean),
    includeNotes: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    op: Schema.Literal("add_slide"),
    slideMasterId: Schema.optional(TrimmedNonEmptyString),
    layoutId: Schema.optional(TrimmedNonEmptyString),
    targetIndex: Schema.optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
        description:
          "Optional 0-based destination index for the new slide (requires slide.moveTo / PowerPointApi 1.8+). Omit to append at the end.",
      }),
    ),
  }),
  Schema.Struct({
    op: Schema.Literal("duplicate_slide"),
    slideIndex: Schema.optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
        description:
          "0-based index of the source slide to clone. Prefer sourceSlideId in multi-slide batches.",
      }),
    ),
    sourceSlideId: Schema.optional(
      TrimmedNonEmptyString.annotate({
        description:
          "Stable Office.js slideId (from ppt_read) of the source slide to clone. Immune to index shifts during a batch.",
      }),
    ),
    targetIndex: Schema.optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
        description:
          "Optional 0-based destination index where the cloned slide will be placed (e.g. insert before a closing slide). Omit to place immediately after the source slide.",
      }),
    ),
    formatting: Schema.optional(Schema.Literals(["KeepSourceFormatting", "UseDestinationTheme"])),
  }),
  Schema.Struct({
    op: Schema.Literal("move_slide"),
    slideIndex: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    slideId: Schema.optional(TrimmedNonEmptyString),
    targetIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
  Schema.Struct({
    op: Schema.Literal("delete_slide"),
    slideIndex: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    slideId: Schema.optional(TrimmedNonEmptyString),
  }),
  Schema.Struct({
    op: Schema.Literal("insert_slides_from_base64"),
    pptxFilePath: Schema.optional(
      TrimmedNonEmptyString.annotate({
        description:
          "Workspace-contained .pptx path read and base64-encoded on the server. Pass either pptxFilePath or base64File.",
      }),
    ),
    base64File: Schema.optional(
      TrimmedNonEmptyString.check(Schema.isMaxLength(OFFICE_AUTOMATION_MAX_PPT_BASE64_CHARS)),
    ),
    targetSlideIndex: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    insertAtBeginning: Schema.optional(Schema.Boolean),
    formatting: Schema.optional(Schema.Literals(["KeepSourceFormatting", "UseDestinationTheme"])),
    sourceSlideIds: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    replaceTargetSlide: Schema.optional(Schema.Boolean),
  }),
]);
export type PptEditOperation = typeof PptEditOperation.Type;

export const PptEditInput = Schema.Struct({
  ...OfficeHostTargetInput.fields,
  operations: Schema.Array(PptEditOperation),
  expectedChecksum: Schema.optional(TrimmedNonEmptyString),
  checksumSlideIndex: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  reason: Schema.optional(Schema.String),
});
export type PptEditInput = typeof PptEditInput.Type;

export const PptEditOpOutcome = Schema.Struct({
  op: Schema.String,
  applied: Schema.Boolean,
  slideIndex: Schema.optional(Schema.Int),
  slideId: Schema.optional(Schema.String),
  shapeId: Schema.optional(Schema.String),
  affectedCount: Schema.optional(Schema.Int),
  detail: Schema.optional(Schema.String),
});
export type PptEditOpOutcome = typeof PptEditOpOutcome.Type;

export const PptEditResult = Schema.Struct({
  appliedOperations: Schema.Int,
  slideCount: Schema.Int,
  activeSlideIndex: Schema.Int,
  slideChecksum: Schema.optional(Schema.String),
  results: Schema.Array(PptEditOpOutcome),
  layoutWarnings: Schema.optional(Schema.Array(PptLayoutWarning)),
  verificationWarning: Schema.optional(Schema.String),
});
export type PptEditResult = typeof PptEditResult.Type;

export const PptExecuteScriptInput = Schema.Struct({
  ...OfficeHostTargetInput.fields,
  summary: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  script: TrimmedNonEmptyString.check(
    Schema.isMaxLength(OFFICE_AUTOMATION_MAX_SCRIPT_CHARS),
  ).annotate({
    description:
      "Async JS body inside PowerPoint.run(async (context) => { ... }) with (context, PowerPoint, args); call await context.sync() and return JSON.",
  }),
  args: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  readOnly: Schema.optional(Schema.Boolean),
  slideIndex: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  expectedChecksum: Schema.optional(TrimmedNonEmptyString),
  reason: Schema.optional(Schema.String),
});
export type PptExecuteScriptInput = typeof PptExecuteScriptInput.Type;

export const PptExecuteScriptResult = Schema.Struct({
  result: Schema.Unknown,
  resultTruncated: Schema.optional(Schema.Boolean),
});
export type PptExecuteScriptResult = typeof PptExecuteScriptResult.Type;

export const DesktopOfficeAppStateSchema = Schema.Struct({
  hostApp: OfficeHostApp,
  appInstalled: Schema.Boolean,
  manifestInstalled: Schema.Boolean,
  manifestPath: Schema.NullOr(Schema.String),
});
export type DesktopOfficeAppState = typeof DesktopOfficeAppStateSchema.Type;

export const DesktopOfficeAddinStateSchema = Schema.Struct({
  supported: Schema.Boolean,
  platform: Schema.Literals(["darwin", "win32", "linux", "other"]),
  manifestUrl: Schema.String,
  httpsReady: Schema.Boolean,
  installedCount: Schema.Int,
  apps: Schema.Array(DesktopOfficeAppStateSchema),
  message: Schema.NullOr(Schema.String),
});
export type DesktopOfficeAddinState = typeof DesktopOfficeAddinStateSchema.Type;

export const DesktopOfficeAddinInstallInputSchema = Schema.Struct({
  manifestBaseUrl: Schema.optionalKey(TrimmedNonEmptyString),
});
export type DesktopOfficeAddinInstallInput = typeof DesktopOfficeAddinInstallInputSchema.Type;

const OfficeMcpCapabilityErrorFields = {
  environmentId: EnvironmentId,
  threadId: Schema.optional(ThreadId),
  providerSessionId: Schema.optional(TrimmedNonEmptyString),
  providerInstanceId: Schema.optional(ProviderInstanceId),
};

export class OfficeAutomationUnavailableError extends Schema.TaggedError<OfficeAutomationUnavailableError>()(
  "OfficeAutomationUnavailableError",
  {
    capability: Schema.Literal("office"),
    ...OfficeMcpCapabilityErrorFields,
  },
) {
  override get message(): string {
    return "MCP credential does not grant the office capability: live Microsoft Office tools are off for this thread. The user can enable Agent Office access in Settings; it applies when the agent session next starts.";
  }
}

export class OfficeAutomationNoAvailableHostError extends Schema.TaggedError<OfficeAutomationNoAvailableHostError>()(
  "OfficeAutomationNoAvailableHostError",
  {
    operation: OfficeAutomationOperation,
    environmentId: EnvironmentId,
    hostApp: Schema.optional(OfficeHostApp),
    clientId: Schema.optional(OfficeAutomationClientId),
  },
) {
  override get message(): string {
    const target = this.hostApp ? ` for ${this.hostApp}` : "";
    return `No connected Microsoft Office add-in host is available${target} in environment ${this.environmentId}. Ask the user to open the AnyWork task pane inside Microsoft Office, then retry office_status.`;
  }
}

export class OfficeAutomationHostDisconnectedError extends Schema.TaggedError<OfficeAutomationHostDisconnectedError>()(
  "OfficeAutomationHostDisconnectedError",
  {
    operation: OfficeAutomationOperation,
    clientId: OfficeAutomationClientId,
  },
) {
  override get message(): string {
    return `Office add-in host ${this.clientId} disconnected while running ${this.operation}.`;
  }
}

export class OfficeAutomationConflictError extends Schema.TaggedError<OfficeAutomationConflictError>()(
  "OfficeAutomationConflictError",
  {
    operation: OfficeAutomationOperation,
    address: Schema.optional(Schema.String),
    expectedChecksum: Schema.optional(Schema.String),
    actualChecksum: Schema.optional(Schema.String),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `Concurrent edit conflict during ${this.operation}: ${this.detail}. Re-read the target range/section with the latest checksum before retrying.`;
  }
}

export class OfficeAutomationApprovalRejectedError extends Schema.TaggedError<OfficeAutomationApprovalRejectedError>()(
  "OfficeAutomationApprovalRejectedError",
  {
    operation: OfficeAutomationOperation,
    reason: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    return this.reason
      ? `The user declined ${this.operation} in the Office task pane: ${this.reason}`
      : `The user declined ${this.operation} in the Office task pane.`;
  }
}

export class OfficeAutomationUnsupportedOperationError extends Schema.TaggedError<OfficeAutomationUnsupportedOperationError>()(
  "OfficeAutomationUnsupportedOperationError",
  {
    operation: OfficeAutomationOperation,
    hostApp: OfficeHostApp,
    detail: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    const trimmed = this.detail?.trim();
    if (trimmed && trimmed.length > 0) {
      return trimmed;
    }
    return `Connected ${this.hostApp} add-in host does not support operation ${this.operation}.`;
  }
}

export class OfficeAutomationPayloadTooLargeError extends Schema.TaggedError<OfficeAutomationPayloadTooLargeError>()(
  "OfficeAutomationPayloadTooLargeError",
  {
    operation: OfficeAutomationOperation,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `Office operation ${this.operation} exceeded safe payload limits: ${this.detail}`;
  }
}

export class OfficeAutomationTimeoutError extends Schema.TaggedError<OfficeAutomationTimeoutError>()(
  "OfficeAutomationTimeoutError",
  {
    operation: OfficeAutomationOperation,
    timeoutMs: Schema.Int,
  },
) {
  override get message(): string {
    return `Office operation ${this.operation} timed out after ${this.timeoutMs}ms.`;
  }
}

export class OfficeAutomationExecutionError extends Schema.TaggedError<OfficeAutomationExecutionError>()(
  "OfficeAutomationExecutionError",
  {
    operation: OfficeAutomationOperation,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `Office operation ${this.operation} failed: ${this.detail}`;
  }
}

export class OfficeAutomationMalformedResponseError extends Schema.TaggedError<OfficeAutomationMalformedResponseError>()(
  "OfficeAutomationMalformedResponseError",
  {
    operation: OfficeAutomationOperation,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `Office add-in returned a malformed response for ${this.operation}: ${this.detail}`;
  }
}

export const OfficeAutomationError = Schema.Union([
  OfficeAutomationUnavailableError,
  OfficeAutomationNoAvailableHostError,
  OfficeAutomationHostDisconnectedError,
  OfficeAutomationConflictError,
  OfficeAutomationApprovalRejectedError,
  OfficeAutomationUnsupportedOperationError,
  OfficeAutomationPayloadTooLargeError,
  OfficeAutomationTimeoutError,
  OfficeAutomationExecutionError,
  OfficeAutomationMalformedResponseError,
]);
export type OfficeAutomationError = typeof OfficeAutomationError.Type;
