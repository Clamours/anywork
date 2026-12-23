import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolExposure from "../../McpToolExposure.ts";

const ToolSearchTool = Tool.make(McpToolExposure.TOOL_SEARCH, {
  description:
    "Find AnyWork tools and connected external MCP connector tools (`ext__*`) you do not have yet. If `tool_call` is available, pass it the returned tool's name and your arguments. Otherwise search loads the tools so you can call them by name. Search by connector name (e.g. github, notion, linear, figma) or purpose: html_preview/html_render charts and visuals, office_runtime_prepare/office_document_preview/office_document_check offline .docx/.pptx/.xlsx/.pdf runtime & QA, office_*/excel_*/word_*/ppt_* live Microsoft Office, preview_* browser, threads (t3_thread_*), projects (t3_project_*), connectors (t3_connector_*), schedule_task/propose_scheduled_task, attachments, request_secret, environment links. Exact names work too.",
  parameters: Schema.Struct({ query: Schema.String.check(Schema.isMaxLength(500)) }),
  success: Schema.Struct({
    tools: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        description: Schema.String,
        inputSchema: Schema.optional(Schema.Unknown),
      }),
    ),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [McpInvocationContext.McpInvocationContext, McpToolExposure.McpToolExposure],
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ToolSearchToolkit = Toolkit.make(ToolSearchTool);
