import type { ThreadOfficeDocument } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  compactOfficeSummaryForWire,
  deriveRunOfficeChangesByRunId,
  deriveThreadOfficeChanges,
  extractAllOfficeOperationSteps,
  extractDocumentTitleFromUrl,
  isGenericOfficeDocumentTitle,
  isHttpDocumentUrl,
  isOfficeMutationSummary,
  matchWorkspaceEntryForOfficeDocument,
  normalizeLocalDocumentPath,
  OFFICE_SUMMARY_MAX_STEPS,
  officeDocumentsMatch,
  officeHostBadgeLabel,
  officeWorkspaceLookupQuery,
  readOfficeSummaryFromToolOutput,
  resolveOfficeToolSummary,
  resolveWorkspaceRelativePathFromLocalPath,
  runOfficeDocumentChangesEqual,
  summarizeOfficeToolCall,
  suppressedProviderOfficeTurnItemIds,
  upsertThreadOfficeDocument,
} from "./officeToolSummary.ts";

describe("officeToolSummary", () => {
  it("normalizes local document paths across file URLs, POSIX, Windows, and rejects cloud URLs", () => {
    expect(normalizeLocalDocumentPath("file:///Users/alice/My%20Docs/Report.docx")).toBe(
      "/Users/alice/My Docs/Report.docx",
    );
    expect(normalizeLocalDocumentPath("file:///C:/Users/alice/Report.docx")).toBe(
      "C:/Users/alice/Report.docx",
    );
    expect(normalizeLocalDocumentPath("/Users/alice/Report.docx")).toBe("/Users/alice/Report.docx");
    expect(normalizeLocalDocumentPath("C:\\Users\\alice\\Report.docx")).toBe(
      "C:\\Users\\alice\\Report.docx",
    );
    expect(normalizeLocalDocumentPath("\\\\server\\share\\Report.docx")).toBe(
      "\\\\server\\share\\Report.docx",
    );
    expect(normalizeLocalDocumentPath("https://contoso.sharepoint.com/Report.docx")).toBeNull();
    expect(normalizeLocalDocumentPath("relative/Report.docx")).toBeNull();
    expect(isHttpDocumentUrl("https://contoso.sharepoint.com/Report.docx")).toBe(true);
    expect(isHttpDocumentUrl("javascript:alert(1)")).toBe(false);
    expect(officeHostBadgeLabel("word", "Report.docx")).toBe("DOCX");
    expect(officeHostBadgeLabel("excel", "Budget.xlsx")).toBe("XLSX");
    expect(officeHostBadgeLabel("powerpoint", "Deck")).toBe("PPT");
  });

  it("summarizes large word_edit batches with bounded steps, target navigation, and Track Changes", () => {
    const operations = Array.from({ length: 51 }, (_, index) => ({
      op: index % 2 === 0 ? "replace_paragraph" : "update_table_cells",
      ...(index % 2 === 0
        ? { paragraphIndex: index, text: `Filled answer ${index} ${"字".repeat(120)}` }
        : { tableIndex: 0, cells: [{ row: index, col: 1, text: `Cell ${index}` }] }),
    }));
    const results = operations.map((op, index) => ({
      op: op.op,
      applied: true,
      ...(op.op === "update_table_cells"
        ? { tableIndex: 0, affectedCells: 1 }
        : { paragraphIndex: index }),
    }));

    const summary = summarizeOfficeToolCall({
      toolName: "t3-code-direct.word_edit",
      input: { operations },
      output: {
        documentTitle: "法槌与时代.docx",
        appliedOperations: 51,
        trackChangesApplied: true,
        results,
      },
      status: "completed",
    });

    expect(summary).not.toBeNull();
    expect(summary?.hostApp).toBe("word");
    expect(summary?.operation).toBe("word_edit");
    expect(summary?.documentTitle).toBe("法槌与时代.docx");
    expect(summary?.appliedOperations).toBe(51);
    expect(summary?.trackChangesApplied).toBe(true);
    expect(summary?.totalSteps).toBe(51);
    expect(summary?.steps).toHaveLength(OFFICE_SUMMARY_MAX_STEPS);
    expect(isOfficeMutationSummary(summary!)).toBe(true);

    const bounded = compactOfficeSummaryForWire(summary!, 900);
    expect(new TextEncoder().encode(JSON.stringify(bounded)).byteLength).toBeLessThanOrEqual(900);
    expect(bounded.appliedOperations).toBe(51);
  });

  it("reads precomputed officeSummary from wire output before inspecting truncated input", () => {
    const precomputed = summarizeOfficeToolCall({
      toolName: "t3-work.excel_edit",
      input: {
        sheetName: "Forecast",
        operations: [{ op: "set_values", address: "B2:D5", values: [[1, 2, 3]] }],
      },
      output: {
        workbookName: "Q4.xlsx",
        appliedOperations: 3,
        formulaErrors: [{ cell: "D5", error: "#DIV/0!" }],
      },
      status: "completed",
    });
    expect(precomputed?.formulaErrorCount).toBe(1);

    const resolved = resolveOfficeToolSummary({
      toolName: "t3-work.excel_edit",
      input: { truncated: true, summary: "{...}" },
      output: { officeSummary: precomputed },
      status: "completed",
    });
    expect(readOfficeSummaryFromToolOutput({ officeSummary: precomputed })).toEqual(precomputed);
    expect(resolved).toEqual(precomputed);
  });

  it("deduplicates and promotes thread office documents idempotently", () => {
    const first: ThreadOfficeDocument = {
      hostApp: "word",
      documentTitle: "Brief.docx",
      documentUrl: "file:///workspace/docs/Brief.docx",
      workspaceRelativePath: "docs/Brief.docx",
      lastActiveAt: "2026-11-27T01:00:00.000Z" as ThreadOfficeDocument["lastActiveAt"],
    };
    const added = upsertThreadOfficeDocument([], first);
    expect(added.changed).toBe(true);
    expect(added.documents).toEqual([first]);

    const noop = upsertThreadOfficeDocument(added.documents, {
      ...first,
      lastActiveAt: "2026-11-27T02:00:00.000Z" as ThreadOfficeDocument["lastActiveAt"],
    });
    expect(noop.changed).toBe(false);
    expect(noop.documents).toBe(added.documents);

    const second: ThreadOfficeDocument = {
      hostApp: "excel",
      documentTitle: "Model.xlsx",
      documentUrl: "https://contoso.sharepoint.com/Model.xlsx",
      workspaceRelativePath: null,
      lastActiveAt: "2026-11-27T03:00:00.000Z" as ThreadOfficeDocument["lastActiveAt"],
    };
    const promoted = upsertThreadOfficeDocument(added.documents, second);
    expect(promoted.changed).toBe(true);
    expect(promoted.documents.map((doc) => doc.documentTitle)).toEqual([
      "Model.xlsx",
      "Brief.docx",
    ]);
  });

  it("aggregates per-run Office edits and links bound workspace paths", () => {
    const boundDocs: ReadonlyArray<ThreadOfficeDocument> = [
      {
        hostApp: "word",
        documentTitle: "Brief.docx",
        documentUrl: "file:///workspace/docs/Brief.docx",
        workspaceRelativePath: "docs/Brief.docx",
        lastActiveAt: "2026-11-27T01:00:00.000Z" as ThreadOfficeDocument["lastActiveAt"],
      },
    ];

    const edit1 = summarizeOfficeToolCall({
      toolName: "word_edit",
      input: { operations: [{ op: "replace_paragraph", paragraphIndex: 0, text: "Intro" }] },
      output: { appliedOperations: 12, trackChangesApplied: true },
      status: "completed",
    });
    const edit2 = summarizeOfficeToolCall({
      toolName: "word_edit",
      input: {
        operations: [
          { op: "update_table_cells", tableIndex: 0, cells: [{ row: 0, col: 0, text: "A" }] },
        ],
      },
      output: { documentTitle: "Brief.docx", appliedOperations: 39 },
      status: "completed",
    });

    const byRun = deriveRunOfficeChangesByRunId(
      [
        {
          id: "read-1",
          runId: "run-1",
          toolName: "word_read",
          output: { documentTitle: "Brief.docx", blocks: [] },
          status: "completed",
        },
        {
          id: "edit-1",
          runId: "run-1",
          toolName: "word_edit",
          output: { officeSummary: edit1 },
          status: "completed",
        },
        {
          id: "edit-2",
          runId: "run-1",
          toolName: "word_edit",
          output: { officeSummary: edit2 },
          status: "completed",
        },
        {
          id: "failed-1",
          runId: "run-1",
          toolName: "word_edit",
          output: { isError: true, error: { message: "Locked" } },
          status: "failed",
        },
      ],
      boundDocs,
    );

    const runChanges = byRun.get("run-1");
    expect(runChanges).toHaveLength(1);
    expect(runChanges?.[0]).toMatchObject({
      hostApp: "word",
      documentTitle: "Brief.docx",
      documentUrl: "file:///workspace/docs/Brief.docx",
      workspaceRelativePath: "docs/Brief.docx",
      editCount: 51,
      trackChangesApplied: true,
    });
    expect(runChanges?.[0]?.operations).toHaveLength(2);
    expect(runOfficeDocumentChangesEqual(runChanges, [...(runChanges ?? [])])).toBe(true);
    expect(runOfficeDocumentChangesEqual(runChanges, [{ ...runChanges![0]!, editCount: 52 }])).toBe(
      false,
    );
  });

  it("extracts all 51 structured steps on demand and deduplicates broker vs provider items without hiding pre-broker failures", () => {
    const operations = Array.from({ length: 51 }, (_, index) => ({
      op: index % 2 === 0 ? "replace_paragraph" : "update_table_cells",
      ...(index % 2 === 0
        ? { paragraphIndex: index, text: `Answer #${index + 1}` }
        : { tableIndex: 0, cells: [{ row: index, col: 0, text: `Cell ${index + 1}` }] }),
    }));
    const results = operations.map((op, index) => ({
      op: op.op,
      applied: true,
      ...(op.op === "update_table_cells"
        ? { tableIndex: 0, affectedCells: 1 }
        : { paragraphIndex: index }),
    }));

    const full = extractAllOfficeOperationSteps({
      toolName: "t3-work.word_edit",
      input: { operations },
      output: { documentTitle: "Brief.docx", appliedOperations: 51, results },
    });
    expect(full?.totalSteps).toBe(51);
    expect(full?.steps).toHaveLength(51);
    expect(full?.steps[0]).toMatchObject({
      op: "replace_paragraph",
      targetLabel: "P1",
      textPreview: "Answer #1",
    });
    expect(full?.steps[50]).toMatchObject({
      op: "replace_paragraph",
      targetLabel: "P51",
      textPreview: "Answer #51",
    });

    const suppressed = suppressedProviderOfficeTurnItemIds([
      {
        id: "broker-1",
        runId: "run-1",
        toolName: "t3-work.word_edit",
        origin: "broker",
        status: "completed",
      },
      {
        id: "provider-dup",
        runId: "run-1",
        toolName: "t3-code-direct.word_edit",
        status: "completed",
      },
      {
        id: "provider-status",
        runId: "run-1",
        toolName: "t3-code-direct.office_status",
        status: "completed",
      },
      {
        id: "provider-prebroker-err",
        runId: "run-1",
        toolName: "t3-code-direct.word_edit",
        status: "failed",
      },
      {
        id: "legacy-edit",
        runId: "run-legacy",
        toolName: "t3-code-direct.word_edit",
        status: "completed",
      },
    ]);
    expect(suppressed.has("provider-dup")).toBe(true);
    expect(suppressed.has("broker-1")).toBe(false);
    expect(suppressed.has("provider-status")).toBe(false);
    expect(suppressed.has("provider-prebroker-err")).toBe(false);
    expect(suppressed.has("legacy-edit")).toBe(false);

    const summary = summarizeOfficeToolCall({
      toolName: "t3-work.word_edit",
      input: { operations },
      output: { documentTitle: "Brief.docx", appliedOperations: 51, results },
      status: "completed",
    });
    const dedupedByRun = deriveRunOfficeChangesByRunId([
      {
        id: "broker-1",
        runId: "run-1",
        toolName: "t3-work.word_edit",
        origin: "broker",
        officeRequestId: "office-req-abcd-1",
        sourceThreadId: "thread-1",
        sourceItemId: "broker-1",
        revision: "rev-1",
        output: { officeSummary: summary },
        status: "completed",
      },
      {
        id: "provider-dup",
        runId: "run-1",
        toolName: "t3-code-direct.word_edit",
        output: { officeSummary: summary },
        status: "completed",
      },
    ]);
    const changes = dedupedByRun.get("run-1");
    expect(changes).toHaveLength(1);
    expect(changes?.[0]?.editCount).toBe(51);
    expect(changes?.[0]?.operations).toHaveLength(1);
    expect(changes?.[0]?.operations[0]).toMatchObject({
      id: "broker-1",
      origin: "broker",
      officeRequestId: "office-req-abcd-1",
      sourceThreadId: "thread-1",
      sourceItemId: "broker-1",
      revision: "rev-1",
    });

    const excelSummary = summarizeOfficeToolCall({
      toolName: "t3-work.excel_edit",
      input: { operations: [{ op: "set_values", sheetName: "Model", address: "A1:B2" }] },
      output: { documentTitle: "Budget.xlsx", appliedOperations: 3 },
      status: "completed",
    });
    const threadChanges = deriveThreadOfficeChanges([
      {
        id: "broker-1",
        runId: "run-1",
        toolName: "t3-work.word_edit",
        origin: "broker",
        output: { officeSummary: summary },
        status: "completed",
      },
      {
        id: "broker-2",
        runId: "run-2",
        toolName: "t3-work.excel_edit",
        origin: "broker",
        output: { officeSummary: excelSummary },
        status: "completed",
      },
      {
        id: "broker-3",
        runId: "run-3",
        toolName: "t3-work.word_edit",
        origin: "broker",
        output: { officeSummary: summary },
        status: "completed",
      },
    ]);
    expect(threadChanges).toHaveLength(2);
    // Word doc was touched again in run-3, so it rises to the front with combined edits.
    expect(threadChanges[0]?.documentTitle).toBe("Brief.docx");
    expect(threadChanges[0]?.editCount).toBe(102);
    expect(threadChanges[0]?.operations).toHaveLength(2);
    expect(threadChanges[1]?.documentTitle).toBe("Budget.xlsx");
    expect(threadChanges[1]?.editCount).toBe(3);

    // Legacy threads without `threadOfficeDocuments` or title on `word_edit` recover filename & URL
    // from sibling `office_status` / `word_read` items in the same thread.
    const legacyRecovered = deriveRunOfficeChangesByRunId([
      {
        id: "status-1",
        runId: "run-1",
        toolName: "t3-work.office_status",
        output: {
          connected: true,
          hosts: [
            {
              hostApp: "word",
              documentTitle: "法槌与时代",
              documentUrl:
                "file:///Users/alice/Desktop/%E6%B3%95%E6%A7%8C%E4%B8%8E%E6%97%B6%E4%BB%A3.docx",
            },
          ],
        },
        status: "completed",
      },
      {
        id: "legacy-edit-1",
        runId: "run-1",
        toolName: "t3-work.word_edit",
        input: { operations: [{ op: "replace_paragraph", paragraphIndex: 0, text: "Done" }] },
        output: { appliedOperations: 51 },
        status: "completed",
      },
    ]);
    const legacyChange = legacyRecovered.get("run-1")?.[0];
    expect(legacyChange?.documentTitle).toBe("法槌与时代.docx");
    expect(legacyChange?.documentUrl).toBe(
      "file:///Users/alice/Desktop/%E6%B3%95%E6%A7%8C%E4%B8%8E%E6%97%B6%E4%BB%A3.docx",
    );
    expect(legacyChange?.editCount).toBe(51);
  });

  it("normalizes local/home paths, NFC/NFD macOS paths, and matches workspace entries", () => {
    expect(normalizeLocalDocumentPath("~/Desktop/Brief.docx")).toBe("~/Desktop/Brief.docx");
    expect(normalizeLocalDocumentPath("file:///Users/alice/Report #1.docx")).toBe(
      "/Users/alice/Report #1.docx",
    );
    expect(extractDocumentTitleFromUrl("file:///Users/alice/Report #1.docx")).toBe(
      "Report #1.docx",
    );

    // macOS APFS/HFS+ can yield NFD in file URLs while workspaceRoot uses NFC.
    const nfcRoot = "/Users/alice/Café";
    const nfdLocal = `/Users/alice/${"Café".normalize("NFD")}/docs/${"Résumé".normalize("NFD")}.docx`;
    expect(resolveWorkspaceRelativePathFromLocalPath(nfdLocal, nfcRoot)).toBe("docs/Résumé.docx");
    expect(
      officeDocumentsMatch(
        { hostApp: "word", documentTitle: "Résumé.docx", documentUrl: null },
        { hostApp: "word", documentTitle: "Résumé".normalize("NFD"), documentUrl: null },
      ),
    ).toBe(true);

    expect(isGenericOfficeDocumentTitle("Word document")).toBe(true);
    expect(isGenericOfficeDocumentTitle("法槌与时代")).toBe(false);
    expect(officeWorkspaceLookupQuery({ title: "法槌与时代.docx", hostApp: "word" })).toBe(
      "法槌与时代",
    );
    expect(officeWorkspaceLookupQuery({ title: "Word document", hostApp: "word" })).toBe(".docx");

    // Exact filename and extensionless stem lookup (with NFC normalization).
    expect(
      matchWorkspaceEntryForOfficeDocument(
        [
          { path: "notes/法槌与时代.docx", kind: "file" },
          { path: "notes/other.docx", kind: "file" },
        ],
        { title: "法槌与时代", hostApp: "word", truncated: false },
      ),
    ).toBe("notes/法槌与时代.docx");

    // Generic title only matches when workspace has strictly one matching Office file and was not truncated.
    expect(
      matchWorkspaceEntryForOfficeDocument([{ path: "法槌与时代.docx", kind: "file" }], {
        title: "Word document",
        hostApp: "word",
        truncated: false,
      }),
    ).toBe("法槌与时代.docx");
    expect(
      matchWorkspaceEntryForOfficeDocument(
        [
          { path: "a.docx", kind: "file" },
          { path: "b.docx", kind: "file" },
        ],
        { title: "Word document", hostApp: "word", truncated: false },
      ),
    ).toBeNull();
    expect(
      matchWorkspaceEntryForOfficeDocument([{ path: "a.docx", kind: "file" }], {
        title: "Word document",
        hostApp: "word",
        truncated: true,
      }),
    ).toBeNull();

    // Filesystem-sanitized punctuation (`：` vs `_`) matches across office_status, word_read, and workspace entries.
    expect(
      matchWorkspaceEntryForOfficeDocument(
        [{ path: "notes/法槌与时代_近代中国司法人物史料研习册.docx", kind: "file" }],
        {
          title: "法槌与时代：近代中国司法人物史料研习册",
          hostApp: "word",
          truncated: false,
        },
      ),
    ).toBe("notes/法槌与时代_近代中国司法人物史料研习册.docx");

    const statusSummary = summarizeOfficeToolCall({
      toolName: "t3-code.office_status",
      output: {
        connected: true,
        activeHost: {
          hostApp: "word",
          documentTitle: "法槌与时代：近代中国司法人物史料研习册",
          documentUrl: "/Users/alice/Downloads/法槌与时代_近代中国司法人物史料研习册.docx",
        },
        hosts: [],
      },
      status: "completed",
    });
    const readSummary = summarizeOfficeToolCall({
      toolName: "t3-code.word_read",
      output: {
        mode: "blocks",
        documentTitle: "法槌与时代：近代中国司法人物史料研习册",
        blocks: [{ index: 0, text: "示例" }],
        contentFormat: "markdown",
        content: "# 示例正文\n包含格式化内容",
      },
      status: "completed",
    });
    expect(readSummary?.documentTitle).toBe("法槌与时代：近代中国司法人物史料研习册");
    expect(readSummary?.detail).toBe("1 block");

    const editSummary = summarizeOfficeToolCall({
      toolName: "t3-code.word_edit",
      input: { operations: [{ op: "replace_paragraph", paragraphIndex: 0, text: "已修复" }] },
      output: { appliedOperations: 46, trackChangesApplied: false },
      status: "completed",
    });
    const punctuationRecovered = deriveRunOfficeChangesByRunId([
      {
        id: "st-1",
        runId: "run-4",
        toolName: "t3-code.office_status",
        output: { officeSummary: statusSummary },
        status: "completed",
      },
      {
        id: "rd-1",
        runId: "run-4",
        toolName: "t3-code.word_read",
        output: { officeSummary: readSummary },
        status: "completed",
      },
      {
        id: "ed-1",
        runId: "run-4",
        toolName: "t3-code.word_edit",
        output: { officeSummary: editSummary },
        status: "completed",
      },
    ]);
    expect(punctuationRecovered.get("run-4")?.[0]).toMatchObject({
      documentTitle: "法槌与时代_近代中国司法人物史料研习册.docx",
      documentUrl: "/Users/alice/Downloads/法槌与时代_近代中国司法人物史料研习册.docx",
      editCount: 46,
    });
  });
});
