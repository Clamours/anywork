import {
  OFFICE_DOCUMENT_CHECK_TOOL_NAME,
  OFFICE_DOCUMENT_PREVIEW_TOOL_NAME,
  OFFICE_RUNTIME_PREPARE_TOOL_NAME,
  OfficeDocumentCheckResult,
  OfficeDocumentPreviewResult,
  OfficeRuntimePrepareToolResult,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as OfficeRuntimeService from "../../../office/OfficeRuntimeService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  ProjectService.ProjectService,
  OfficeRuntimeService.OfficeRuntimeService,
  FileSystem.FileSystem,
  Path.Path,
];

const OfficeDocumentPreviewTool = Tool.make(OFFICE_DOCUMENT_PREVIEW_TOOL_NAME, {
  description:
    "Render an offline Office document (.pptx, .docx, .xlsx, .ppt, .doc, .xls, .od*) or .pdf in this workspace to PNG images under .anywork/tmp for visual QA. Optionally builds a labeled montage contact sheet.",
  parameters: Schema.Struct({
    path: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2048)).annotate({
      description: "Workspace-relative or absolute path to the document inside this workspace.",
    }),
    pages: Schema.optional(Schema.String.check(Schema.isMaxLength(128))).annotate({
      description: "Optional page range such as '1-6' or '1,3,5'. Defaults to the first 12 pages.",
    }),
    dpi: Schema.optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(72), Schema.isLessThanOrEqualTo(300)),
    ).annotate({
      description: "Render resolution in DPI (72-300, default 150).",
    }),
    maxPages: Schema.optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(40)),
    ).annotate({
      description: "Maximum pages to rasterize (1-40, default 12).",
    }),
    montage: Schema.optional(Schema.Boolean).annotate({
      description: "When true, also renders a labeled contact-sheet PNG combining rendered pages.",
    }),
  }),
  success: OfficeDocumentPreviewResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Render Office document preview")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const OfficeDocumentCheckTool = Tool.make(OFFICE_DOCUMENT_CHECK_TOOL_NAME, {
  description:
    "Validate an offline OOXML file (.pptx, .docx, .xlsx) for ZIP, XML, element-order, relationship, content-type, table/image geometry, and formula integrity. Pass originalPath when editing an existing document to baseline inherited warnings. For .xlsx, also runs LibreOffice formula recalculation and audits formula errors (#REF!, #DIV/0!, #VALUE!, #NAME?, #N/A, #NUM!).",
  parameters: Schema.Struct({
    path: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2048)).annotate({
      description: "Workspace-relative or absolute path to the .pptx, .docx, or .xlsx file.",
    }),
    originalPath: Schema.optional(
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2048)),
    ).annotate({
      description:
        "Optional workspace-relative or absolute path to the original source document to baseline inherited element-order errors and warnings.",
    }),
    recalculateFormulas: Schema.optional(Schema.Boolean).annotate({
      description: "For .xlsx files, recalculate formulas via headless LibreOffice (default true).",
    }),
  }),
  success: OfficeDocumentCheckResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Validate Office document")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const OfficeRuntimePrepareTool = Tool.make(OFFICE_RUNTIME_PREPARE_TOOL_NAME, {
  description:
    "Download and prepare AnyWork's isolated Office Python runtime on demand, returning pythonPath, scriptsDir, and sofficePath. Call before shell Office scripts when $ANYWORK_OFFICE_PYTHON is unset.",
  parameters: Schema.Struct({
    force: Schema.optional(Schema.Boolean).annotate({
      description: "Force re-downloading or repairing the runtime even if already ready.",
    }),
  }),
  success: OfficeRuntimePrepareToolResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    OfficeRuntimeService.OfficeRuntimeService,
  ],
})
  .annotate(Tool.Title, "Prepare Office Python runtime")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const OfficeDocumentToolkit = Toolkit.make(
  OfficeDocumentPreviewTool,
  OfficeDocumentCheckTool,
  OfficeRuntimePrepareTool,
);
