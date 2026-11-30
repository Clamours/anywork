import {
  ExcelEditInput,
  ExcelEditResult,
  ExcelExecuteScriptInput,
  ExcelExecuteScriptResult,
  ExcelReadInput,
  ExcelReadResult,
  ExcelReviewInput,
  ExcelReviewResult,
  OfficeAutomationError,
  OfficeHostTargetInput,
  OfficeNavigateInput,
  OfficeNavigateResult,
  OfficeSaveInput,
  OfficeSaveResult,
  OfficeStatusResult,
  OrchestratorMcpFailure,
  PptEditInput,
  PptEditResult,
  PptExecuteScriptInput,
  PptExecuteScriptResult,
  PptReadInput,
  PptReadResult,
  WordEditInput,
  WordEditResult,
  WordExecuteScriptInput,
  WordExecuteScriptResult,
  WordReadInput,
  WordReadResult,
  WordReviewInput,
  WordReviewResult,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as OfficeAutomationBroker from "../../OfficeAutomationBroker.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  OfficeAutomationBroker.OfficeAutomationBroker,
];

const OfficeToolFailure = Schema.Union([OfficeAutomationError, OrchestratorMcpFailure]);

const readonlyOfficeTool = <T extends Tool.Any>(tool: T): T =>
  tool
    .annotate(Tool.OpenWorld, false)
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients) as T;

const safeWriteOfficeTool = <T extends Tool.Any>(tool: T): T =>
  tool
    .annotate(Tool.OpenWorld, false)
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients) as T;

const destructiveOfficeTool = <T extends Tool.Any>(tool: T): T =>
  tool
    .annotate(Tool.OpenWorld, false)
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, true)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients) as T;

const OfficeStatusTool = readonlyOfficeTool(
  Tool.make("office_status", {
    description:
      "Check connected Microsoft Office add-in hosts (Excel, Word, PowerPoint), open document metadata, matched Space, and the user's live selection. Call first before live Office reads or edits.",
    parameters: OfficeHostTargetInput,
    success: OfficeStatusResult,
    failure: OfficeToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Get Office add-in status"),
);

const OfficeNavigateTool = safeWriteOfficeTool(
  Tool.make("office_navigate", {
    description:
      "Move the user's selection/viewport inside the connected Microsoft Office document (Excel sheet/A1 range/namedRange/tableName, Word paragraph/table/row/comment/heading, or PowerPoint slideIndex/shapeId).",
    parameters: OfficeNavigateInput,
    success: OfficeNavigateResult,
    failure: OfficeToolFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Navigate inside Office")
    .annotate(Tool.Idempotent, true),
);

const OfficeSaveTool = safeWriteOfficeTool(
  Tool.make("office_save", {
    description:
      "Save the connected Microsoft Word document or Excel workbook to disk (triggers Word document.save() / Excel workbook.save()). Not supported in PowerPoint because Office.js has no PowerPoint save API; ask the user to press Cmd+S / Ctrl+S in PowerPoint.",
    parameters: OfficeSaveInput,
    success: OfficeSaveResult,
    failure: OfficeToolFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Save Office document")
    .annotate(Tool.Idempotent, true),
);

const ExcelReadTool = readonlyOfficeTool(
  Tool.make("excel_read", {
    description:
      "Read live Excel workbook (formulas, displayTexts, mergedRanges, optional cellStyles via includeFormatting). Modes: 'selection', 'outline' (sheets, bounds, frozen panes, tables/headers, charts, pivotTables, namedRanges), 'range' (A1/tableName, max 5k cells), 'search', 'audit' (errors/hardcoded/inconsistent formulas), 'trace' (cross-sheet precedents/dependents & cycles), or 'comments'.",
    parameters: ExcelReadInput,
    success: ExcelReadResult,
    failure: OfficeToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Read Excel workbook"),
);

const ExcelEditTool = safeWriteOfficeTool(
  Tool.make("excel_edit", {
    description:
      "Apply 1–50 atomic Excel edits with expectedChecksum guard and post-write formulaErrors scan. Ops: write_range (prefer formulas for calculated cells), clear_range, format_range, insert_rows_columns, delete_rows_columns, sort_range, filter_range, conditional_format, data_validation, manage_sheet, manage_table, manage_chart, find_replace.",
    parameters: ExcelEditInput,
    success: ExcelEditResult,
    failure: OfficeToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Edit Excel workbook"),
);

const ExcelReviewTool = destructiveOfficeTool(
  Tool.make("excel_review", {
    description:
      "Manage Excel threaded comments: add_comment, reply_comment, resolve_comment, reopen_comment, or delete_comment (approval-gated).",
    parameters: ExcelReviewInput,
    success: ExcelReviewResult,
    failure: OfficeToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Review Excel comments"),
);

const ExcelExecuteScriptTool = destructiveOfficeTool(
  Tool.make("excel_execute_script", {
    description:
      "Run an approved async Office.js Excel.run script with (context, Excel, args) for tasks beyond excel_read/excel_edit/excel_review (PivotTables, complex charts, custom logic). Always requires task pane approval.",
    parameters: ExcelExecuteScriptInput,
    success: ExcelExecuteScriptResult,
    failure: OfficeToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Run Excel script"),
);

const WordReadTool = readonlyOfficeTool(
  Tool.make("word_read", {
    description:
      "Read the live Microsoft Word document via a unified block tree (paragraphs, headings, lists, checkboxes, merged-cell tables, footnotes/endnotes, hyperlinks, bookmarks, cross-references, image placeholders, inline revisions, comment anchors, textboxes). Modes: 'selection' (default: active selection with surrounding blocks), 'outline' (headings, tables, footnotes, styles, non-empty headers/footers), 'blocks' (paginated block window), 'table' (list tables or read one table with physical cellIndex & merge spans), 'search' (find text with block/cell coordinates and headingPath), or 'review' (comments & tracked changes). Returns optimistic `documentChecksum`.",
    parameters: WordReadInput,
    success: WordReadResult,
    failure: OfficeToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Read Word document"),
);

const WordEditTool = safeWriteOfficeTool(
  Tool.make("word_edit", {
    description:
      "Apply one or more atomic edits to the live Microsoft Word document with native Track Changes enabled by default (respecting the user's sidebar toggle). Pass `operations[]` using target-specific ops: paragraph edits (`replace_paragraph` with surgical minimal diffs, `insert_paragraph`, `delete_paragraph`, `replace_body`), comment-anchor edits (`replace_comment_anchor` to surgically edit a comment's exact range and optionally reply/resolve), table edits (`update_table_cells` with explicit `tableIndex`/`rowIndex`/`cellIndex`, `add_table_rows`, `delete_table_rows`, `insert_table`), `find_replace`, or `format_paragraph` (supports both built-in and arbitrary custom template `style` names). Paragraph and table handles are pre-resolved before mutation so multi-op batches are index-drift safe. Pass `expectedChecksum` from `word_read`. Returns updated `documentChecksum` and post-edit `affectedBlocks`.",
    parameters: WordEditInput,
    success: WordEditResult,
    failure: OfficeToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Edit Word document"),
);

const WordReviewTool = destructiveOfficeTool(
  Tool.make("word_review", {
    description:
      "Collaborate on Word review comments and Track Changes revisions: `add_comment` (on selection, `paragraphIndex`, or matched `searchText`), `reply_comment`, `resolve_comment`, `reopen_comment`, `delete_comment`, or `accept_change` / `reject_change` / `accept_all_changes` / `reject_all_changes`. Deleting comments and accepting/rejecting all changes always require confirmation in the Office task pane.",
    parameters: WordReviewInput,
    success: WordReviewResult,
    failure: OfficeToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Review Word comments and changes"),
);

const WordExecuteScriptTool = destructiveOfficeTool(
  Tool.make("word_execute_script", {
    description:
      "Run an approved async Office.js `Word.run(async (context) => { ... })` script with `(context, Word, args)` for advanced Word tasks not covered by `word_read`/`word_edit`/`word_review` (headers/footers, footnotes, content controls, inline images, page setup, or complex atomic batches). Always requires user approval in the Office task pane and enables Track Changes by default unless `readOnly` is true.",
    parameters: WordExecuteScriptInput,
    success: WordExecuteScriptResult,
    failure: OfficeToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Run Word script"),
);

const PptReadTool = readonlyOfficeTool(
  Tool.make("ppt_read", {
    description:
      "Read live PowerPoint deck (dimensions, masters/layouts, recursive Group shapes, placeholderType, selected flags, font/fill/paragraphs, native tables, notes, layoutWarnings). Modes: 'slide' (default; slideIndex or startSlide+maxSlides up to 20), 'outline', or 'search'.",
    parameters: PptReadInput,
    success: PptReadResult,
    failure: OfficeToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Read PowerPoint presentation"),
);

const PptEditTool = safeWriteOfficeTool(
  Tool.make("ppt_edit", {
    description:
      "Apply 1–40 atomic PowerPoint edits (penetrating Groups, supporting paragraphs/bullets/alignment) with expectedChecksum and layoutWarnings. Ops: update_shape, add_textbox, add_shape, add_table, update_table_cells, delete_shape, edit_notes, find_replace, add_slide, duplicate_slide, move_slide, delete_slide, insert_slides_from_base64.",
    parameters: PptEditInput,
    success: PptEditResult,
    failure: OfficeToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Edit PowerPoint presentation"),
);

const PptExecuteScriptTool = destructiveOfficeTool(
  Tool.make("ppt_execute_script", {
    description:
      "Run an approved async Office.js PowerPoint.run script with (context, PowerPoint, args) for tasks beyond ppt_read/ppt_edit. Always requires task pane approval.",
    parameters: PptExecuteScriptInput,
    success: PptExecuteScriptResult,
    failure: OfficeToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Run PowerPoint script"),
);

export const OfficeToolkit = Toolkit.make(
  OfficeStatusTool,
  OfficeNavigateTool,
  OfficeSaveTool,
  ExcelReadTool,
  ExcelEditTool,
  ExcelReviewTool,
  ExcelExecuteScriptTool,
  WordReadTool,
  WordEditTool,
  WordReviewTool,
  WordExecuteScriptTool,
  PptReadTool,
  PptEditTool,
  PptExecuteScriptTool,
);
