import { OrchestratorMcpFailure } from "@t3tools/contracts";
import { PRESENT_FILES_MAX_ITEMS, PRESENT_FILES_TOOL_NAME } from "@t3tools/shared/deliverables";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ServerConfig from "../../../config.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const DeliverableCategorySchema = Schema.Literals([
  "documents",
  "slides",
  "spreadsheets",
  "pdfs",
  "images",
]);

const DeliverableHostKindSchema = Schema.Literals([
  "word",
  "excel",
  "powerpoint",
  "pdf",
  "office",
  "document",
]);

const PresentFileItemInput = Schema.Struct({
  path: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2048)).annotate({
    description:
      "Workspace-relative, ~/, or absolute local path to an existing file (inside or outside the workspace).",
  }),
  title: Schema.optional(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  ).annotate({
    description: "Optional display label; defaults to the filename.",
  }),
  description: Schema.optional(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(300)),
  ).annotate({
    description: "Optional short summary of the file.",
  }),
});

const PresentedFileResult = Schema.Struct({
  path: Schema.String,
  relativePath: Schema.String,
  isWorkspaceFile: Schema.Boolean,
  title: Schema.String,
  description: Schema.optional(Schema.String),
  extension: Schema.String,
  category: DeliverableCategorySchema,
  hostKind: DeliverableHostKindSchema,
  sizeBytes: Schema.Int,
});

export const PresentFilesTool = Tool.make(PRESENT_FILES_TOOL_NAME, {
  description:
    "Highlight finished user-facing files as deliverables in this thread and Outputs. Accepts existing local files inside or outside the workspace (skip ordinary source edits, scratch files under .anywork/tmp, and Office lock files).",
  parameters: Schema.Struct({
    files: Schema.Array(PresentFileItemInput).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(PRESENT_FILES_MAX_ITEMS),
    ),
  }),
  success: Schema.Struct({
    files: Schema.Array(PresentedFileResult),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProjectService.ProjectService,
    ServerConfig.ServerConfig,
    FileSystem.FileSystem,
    Path.Path,
  ],
})
  .annotate(Tool.Title, "Present deliverables")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const DeliverableToolkit = Toolkit.make(PresentFilesTool);
