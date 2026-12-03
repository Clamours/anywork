import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  AuthFilesystemWriteScope,
  AuthOfficeOperateScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  CLIENT_GUARDED_RPC_SCOPES,
  DesktopOfficeAddinStateSchema,
  EnvironmentId,
  ExcelEditInput,
  ExcelExecuteScriptInput,
  ExcelReadInput,
  ExcelReviewInput,
  OFFICE_AUTOMATION_EXCEL_V1_OPERATIONS,
  OFFICE_AUTOMATION_PPT_V1_OPERATIONS,
  OFFICE_AUTOMATION_WORD_V1_OPERATIONS,
  OfficeAutomationConflictError,
  OfficeAutomationHost,
  OfficeAutomationSaveHostInput,
  OfficeAutomationStreamEvent,
  OfficeAutomationUnavailableError,
  OfficeAutomationUnsupportedOperationError,
  OfficeNavigateInput,
  OfficeSaveInput,
  OfficeSaveResult,
  PptEditInput,
  PptExecuteScriptInput,
  PptReadInput,
  WS_METHODS,
  WordEditInput,
  WordExecuteScriptInput,
  WordReadInput,
  WordReviewInput,
  sessionGrantsScope,
} from "./index.ts";

const decodeOfficeAutomationHost = Schema.decodeSync(OfficeAutomationHost);
const decodeOfficeAutomationStreamEvent = Schema.decodeSync(OfficeAutomationStreamEvent);
const decodeOfficeNavigateInput = Schema.decodeSync(OfficeNavigateInput);
const decodeOfficeSaveInput = Schema.decodeSync(OfficeSaveInput);
const decodeOfficeAutomationSaveHostInput = Schema.decodeSync(OfficeAutomationSaveHostInput);
const decodeOfficeSaveResult = Schema.decodeSync(OfficeSaveResult);
const decodeExcelReadInput = Schema.decodeSync(ExcelReadInput);
const decodeExcelEditInput = Schema.decodeSync(ExcelEditInput);
const decodeExcelReviewInput = Schema.decodeSync(ExcelReviewInput);
const decodeExcelExecuteScriptInput = Schema.decodeSync(ExcelExecuteScriptInput);
const decodeDesktopOfficeAddinState = Schema.decodeSync(DesktopOfficeAddinStateSchema);
const decodeWordReadInput = Schema.decodeSync(WordReadInput);
const decodeWordEditInput = Schema.decodeSync(WordEditInput);
const decodeWordReviewInput = Schema.decodeSync(WordReviewInput);
const decodeWordExecuteScriptInput = Schema.decodeSync(WordExecuteScriptInput);
const decodePptReadInput = Schema.decodeSync(PptReadInput);
const decodePptEditInput = Schema.decodeSync(PptEditInput);
const decodePptExecuteScriptInput = Schema.decodeSync(PptExecuteScriptInput);

describe("officeAutomation contracts", () => {
  it("decodes an OfficeAutomationHost, navigation targets, and stream events cleanly", () => {
    const host = decodeOfficeAutomationHost({
      clientId: "office-excel-1",
      environmentId: "env-1",
      hostApp: "excel",
      hostPlatform: "macos",
      documentTitle: "Q4 Budget.xlsx",
      supportedOperations: [...OFFICE_AUTOMATION_EXCEL_V1_OPERATIONS],
      hostCapabilities: ["ExcelApi:1.14", "comments"],
    });
    expect(host.hostApp).toBe("excel");
    expect(host.hostCapabilities).toEqual(["ExcelApi:1.14", "comments"]);
    expect(host.supportedOperations).toEqual([
      "status",
      "navigate",
      "save",
      "excel_read",
      "excel_edit",
      "excel_review",
      "excel_execute_script",
    ]);

    expect(decodeOfficeSaveInput({ clientId: "office-excel-1" })).toEqual({
      clientId: "office-excel-1",
    });
    expect(decodeOfficeAutomationSaveHostInput({ clientId: "office-word-1" })).toEqual({
      clientId: "office-word-1",
    });
    expect(
      decodeOfficeSaveResult({
        saved: true,
        hostApp: "word",
        documentTitle: "Brief.docx",
        documentUrl: "/tmp/Brief.docx",
      }),
    ).toEqual({
      saved: true,
      hostApp: "word",
      documentTitle: "Brief.docx",
      documentUrl: "/tmp/Brief.docx",
    });

    const navNamed = decodeOfficeNavigateInput({ namedRange: "RevenueTotal" });
    expect(navNamed.namedRange).toBe("RevenueTotal");
    const navShape = decodeOfficeNavigateInput({ slideIndex: 1, shapeId: "sh-title" });
    expect(navShape.shapeId).toBe("sh-title");

    const event = decodeOfficeAutomationStreamEvent({
      type: "connected",
      connectionId: "conn-1",
      matchedProjectId: null,
    });
    expect(event.type).toBe("connected");

    const cancelEvent = decodeOfficeAutomationStreamEvent({
      type: "cancel",
      connectionId: "conn-1",
      requestId: "office-req-1",
      reason: "timeout",
    });
    expect(cancelEvent).toEqual({
      type: "cancel",
      connectionId: "conn-1",
      requestId: "office-req-1",
      reason: "timeout",
    });
  });

  it("validates unified Excel 4-tool inputs and formats structured errors", () => {
    const readTrace = decodeExcelReadInput({
      mode: "trace",
      sheetName: "Assumptions",
      address: "B2",
      traceDirection: "both",
      traceDepth: 3,
      includeFormatting: true,
    });
    expect(readTrace.mode).toBe("trace");
    expect(readTrace.traceDepth).toBe(3);

    const readAudit = decodeExcelReadInput({
      mode: "audit",
      sheetName: "Summary",
      address: "A1:E20",
    });
    expect(readAudit.mode).toBe("audit");

    const batchEdit = decodeExcelEditInput({
      expectedChecksum: "xl_abc123",
      operations: [
        {
          op: "write_range",
          sheetName: "Summary",
          address: "C2:C4",
          formulas: [["=SUM(B2:B4)"], ["=AVERAGE(B2:B4)"], [null]],
        },
        {
          op: "format_range",
          sheetName: "Summary",
          address: "A1:E1",
          fontName: "Inter",
          fontSize: 12,
          bold: true,
          wrapText: true,
          verticalAlignment: "Center",
          borderStyle: "Continuous",
          borderColor: "#334155",
          borderWeight: "Thin",
          merge: true,
        },
        {
          op: "manage_sheet",
          action: "freeze",
          sheetName: "Summary",
          freezeRows: 1,
          freezeColumns: 2,
        },
        {
          op: "conditional_format",
          sheetName: "Summary",
          address: "C2:C4",
          action: "add",
          ruleType: "cell_value",
          operator: "LessThan",
          formula1: "0",
          fillColor: "#FEE2E2",
        },
        {
          op: "data_validation",
          sheetName: "Summary",
          address: "D2:D4",
          action: "set",
          ruleType: "list",
          values: ["Open", "Closed"],
        },
      ],
    });
    expect(batchEdit.operations).toHaveLength(5);

    const review = decodeExcelReviewInput({
      action: "reply_comment",
      commentId: "cmt-1",
      content: "Updated formula.",
    });
    expect(review.action).toBe("reply_comment");

    const xlScript = decodeExcelExecuteScriptInput({
      summary: "Add PivotTable",
      script: "return context.workbook.worksheets.items.length;",
    });
    expect(xlScript.summary).toBe("Add PivotTable");

    const conflict = new OfficeAutomationConflictError({
      operation: "excel_edit",
      address: "Summary!C2:C4",
      expectedChecksum: "a",
      actualChecksum: "b",
      detail: "Cell values changed since last read",
    });
    expect(conflict.message).toContain("Concurrent edit conflict");

    const unavailable = new OfficeAutomationUnavailableError({
      capability: "office",
      environmentId: EnvironmentId.make("env-1"),
    });
    expect(unavailable.message).toContain("office capability");
  });

  it("guards office automation RPCs with office:operate and supports legacy parent fallback", () => {
    expect(CLIENT_GUARDED_RPC_SCOPES[WS_METHODS.officeAutomationConnect]).toBe(
      AuthOfficeOperateScope,
    );
    expect(CLIENT_GUARDED_RPC_SCOPES[WS_METHODS.officeAutomationUpdateState]).toBe(
      AuthOfficeOperateScope,
    );
    expect(CLIENT_GUARDED_RPC_SCOPES[WS_METHODS.officeAutomationRespond]).toBe(
      AuthOfficeOperateScope,
    );
    expect(CLIENT_GUARDED_RPC_SCOPES[WS_METHODS.officeAutomationSave]).toBe(AuthOfficeOperateScope);
    expect(CLIENT_GUARDED_RPC_SCOPES[WS_METHODS.officeRuntimePrepare]).toBe(AuthSettingsWriteScope);
    expect(CLIENT_GUARDED_RPC_SCOPES[WS_METHODS.officeRuntimeInstallSkills]).toBe(
      AuthFilesystemWriteScope,
    );
    expect(CLIENT_GUARDED_RPC_SCOPES[WS_METHODS.officeRuntimeRemoveSkills]).toBe(
      AuthFilesystemWriteScope,
    );
    expect(CLIENT_GUARDED_RPC_SCOPES[WS_METHODS.officeRuntimeSetupSandbox]).toBe(
      AuthSettingsWriteScope,
    );
    expect(
      sessionGrantsScope(
        { authenticated: true, permissions: [AuthOfficeOperateScope] },
        AuthOfficeOperateScope,
      ),
    ).toBe(true);
    expect(
      sessionGrantsScope(
        { authenticated: true, scopes: [AuthOrchestrationOperateScope] },
        AuthOfficeOperateScope,
      ),
    ).toBe(true);
  });

  it("decodes DesktopOfficeAddinStateSchema", () => {
    const state = decodeDesktopOfficeAddinState({
      supported: true,
      platform: "darwin",
      manifestUrl: "https://127.0.0.1:3775/manifest.xml",
      httpsReady: true,
      installedCount: 1,
      apps: [
        {
          hostApp: "excel",
          appInstalled: true,
          manifestInstalled: true,
          manifestPath: "/Users/test/wef/anywork-office.xml",
        },
      ],
      message: null,
    });
    expect(state.installedCount).toBe(1);
  });

  it("decodes unified 4-tool Word IR, batch edit, review, and script schemas", () => {
    expect(OFFICE_AUTOMATION_WORD_V1_OPERATIONS).toEqual([
      "status",
      "navigate",
      "save",
      "word_read",
      "word_edit",
      "word_review",
      "word_execute_script",
    ]);

    const readSearch = decodeWordReadInput({
      mode: "search",
      query: "马锡五",
      matchCase: false,
      matchWholeWord: false,
      maxResults: 20,
    });
    expect(readSearch.query).toBe("马锡五");

    const readTable = decodeWordReadInput({
      mode: "table",
      tableIndex: 0,
      startRow: 0,
      maxRows: 50,
    });
    expect(readTable.tableIndex).toBe(0);

    const readReview = decodeWordReadInput({
      mode: "review",
      includeReview: "all",
      includeResolvedComments: false,
      maxReviewItems: 25,
    });
    expect(readReview.includeResolvedComments).toBe(false);

    const readRich = decodeWordReadInput({
      mode: "blocks",
      startBlock: 0,
      maxBlocks: 40,
      includeFormat: "ooxml",
      maxContentChars: 50_000,
    });
    expect(readRich.includeFormat).toBe("ooxml");

    const batchEdit = decodeWordEditInput({
      expectedChecksum: "wd_abc123",
      useTrackChanges: true,
      operations: [
        {
          op: "replace_paragraph",
          paragraphIndex: 1,
          text: "Payment due in 15 business days.",
          diffMode: "surgical",
        },
        {
          op: "insert_paragraph",
          position: "after",
          paragraphIndex: 2,
          format: "html",
          text: "<p><strong>Note:</strong> Net 15.</p>",
          style: "Clause Body",
        },
        {
          op: "replace_comment_anchor",
          commentId: "cmt-1",
          text: "15 business days",
          replyText: "Updated per counsel review.",
          resolveComment: true,
        },
        {
          op: "update_table_cells",
          tableIndex: 0,
          cells: [{ rowIndex: 1, cellIndex: 0, text: "巡回审判", format: "text" }],
        },
        {
          op: "delete_paragraph",
          paragraphIndex: 4,
        },
      ],
    });
    expect(batchEdit.operations).toHaveLength(5);

    const addComment = decodeWordReviewInput({
      action: "add_comment",
      paragraphIndex: 1,
      searchText: "business days",
      content: "Verify legal term.",
    });
    expect(addComment.action).toBe("add_comment");

    const replyComment = decodeWordReviewInput({
      action: "reply_comment",
      commentId: "cmt-1",
      content: "Addressed in section 3.",
    });
    expect(replyComment.action).toBe("reply_comment");

    const scriptInput = decodeWordExecuteScriptInput({
      summary: "Update revenue table row",
      script: "const t = context.document.body.tables.getFirst(); await context.sync(); return 1;",
      args: { row: 2, value: "$1.2M" },
      readOnly: false,
    });
    expect(scriptInput.summary).toBe("Update revenue table row");
    expect(scriptInput.args).toEqual({ row: 2, value: "$1.2M" });
  });

  it("decodes unified 3-tool PowerPoint schemas", () => {
    expect(OFFICE_AUTOMATION_PPT_V1_OPERATIONS).toEqual([
      "status",
      "navigate",
      "ppt_read",
      "ppt_edit",
      "ppt_execute_script",
    ]);

    const readSlides = decodePptReadInput({
      mode: "slide",
      startSlide: 0,
      maxSlides: 3,
      includeFormatting: true,
    });
    expect(readSlides.maxSlides).toBe(3);

    const batchEdit = decodePptEditInput({
      expectedChecksum: "ppt_abc123",
      checksumSlideIndex: 0,
      operations: [
        {
          op: "update_shape",
          slideIndex: 0,
          shapeId: "sh-title",
          text: "Q4 Financial Summary",
          fontName: "Inter",
          fontSize: 32,
          bold: true,
          horizontalAlignment: "Center",
          bulletVisible: false,
        },
        {
          op: "add_textbox",
          slideIndex: 0,
          paragraphs: [
            { text: "ARR grew 25% YoY", bullet: true, alignment: "Left" },
            { text: "Gross margin expanded 300 bps", bullet: true },
          ],
        },
        {
          op: "add_table",
          slideIndex: 0,
          values: [
            ["Region", "ARR"],
            ["US", "$12M"],
          ],
          left: 40,
          top: 150,
        },
        {
          op: "update_table_cells",
          slideIndex: 0,
          shapeId: "sh-tbl",
          cells: [{ rowIndex: 1, cellIndex: 1, text: "$14M" }],
        },
        {
          op: "move_slide",
          slideId: "slide-3",
          targetIndex: 0,
        },
        {
          op: "add_slide",
          targetIndex: 1,
        },
        {
          op: "duplicate_slide",
          sourceSlideId: "slide-2",
          targetIndex: 4,
          formatting: "KeepSourceFormatting",
        },
        {
          op: "insert_slides_from_base64",
          pptxFilePath: "deck/q4-summary.pptx",
          targetSlideIndex: 1,
          formatting: "KeepSourceFormatting",
          replaceTargetSlide: true,
        },
      ],
    });
    expect(batchEdit.operations).toHaveLength(8);
    expect(batchEdit.operations[5]).toEqual({ op: "add_slide", targetIndex: 1 });
    expect(batchEdit.operations[6]).toEqual({
      op: "duplicate_slide",
      sourceSlideId: "slide-2",
      targetIndex: 4,
      formatting: "KeepSourceFormatting",
    });

    const detailedUnsupported = new OfficeAutomationUnsupportedOperationError({
      operation: "ppt_edit",
      hostApp: "powerpoint",
      detail: "This PowerPoint host does not support slide.exportAsBase64() (PowerPointApi 1.8+).",
    });
    expect(detailedUnsupported.message).toBe(
      "This PowerPoint host does not support slide.exportAsBase64() (PowerPointApi 1.8+).",
    );
    const genericUnsupported = new OfficeAutomationUnsupportedOperationError({
      operation: "save",
      hostApp: "powerpoint",
    });
    expect(genericUnsupported.message).toContain("does not support operation save");

    const pptScript = decodePptExecuteScriptInput({
      summary: "Style slide shapes",
      slideIndex: 0,
      script: "return 1;",
    });
    expect(pptScript.slideIndex).toBe(0);
  });
});
