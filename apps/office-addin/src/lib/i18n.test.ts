import { describe, expect, it } from "@effect/vitest";

import { SUPPORTED_ADDIN_LOCALES, detectAddinLocale, getAddinStrings } from "./i18n.ts";

describe("office-addin i18n", () => {
  it("detects all 10 AnyWork shipped locales and falls back to English", () => {
    expect(detectAddinLocale("zh-CN")).toBe("zh");
    expect(detectAddinLocale("zh-Hans-CN")).toBe("zh");
    expect(detectAddinLocale("ja-JP")).toBe("ja");
    expect(detectAddinLocale("ko-KR")).toBe("ko");
    expect(detectAddinLocale("de-DE")).toBe("de");
    expect(detectAddinLocale("es-ES")).toBe("es");
    expect(detectAddinLocale("fr-FR")).toBe("fr");
    expect(detectAddinLocale("pt-BR")).toBe("pt-BR");
    expect(detectAddinLocale("ru-RU")).toBe("ru");
    expect(detectAddinLocale("sv-SE")).toBe("sv");
    expect(detectAddinLocale("en-US")).toBe("en");
    expect(detectAddinLocale("nl-NL")).toBe("en");
  });

  it("provides localized host strings and quick prompts across every shipped locale", () => {
    for (const locale of SUPPORTED_ADDIN_LOCALES) {
      const strings = getAddinStrings(locale);
      expect(strings.statusConnecting.length).toBeGreaterThan(0);
      expect(strings.reconnectingNotice.length).toBeGreaterThan(0);
      expect(strings.retry.length).toBeGreaterThan(0);
      expect(strings.activityHeader(3).length).toBeGreaterThan(0);
      expect(strings.quickPrompts.excel.length).toBeGreaterThanOrEqual(3);
      expect(strings.quickPrompts.word.length).toBeGreaterThanOrEqual(3);
      expect(strings.quickPrompts.powerpoint.length).toBeGreaterThanOrEqual(3);
      expect(strings.operationLabel("excel_read").length).toBeGreaterThan(0);
      expect(strings.operationLabel("excel_edit").length).toBeGreaterThan(0);
      expect(strings.operationLabel("excel_review").length).toBeGreaterThan(0);
      expect(strings.operationLabel("ppt_read").length).toBeGreaterThan(0);
      expect(strings.operationLabel("ppt_edit").length).toBeGreaterThan(0);
      expect(strings.trackChangesLabel.length).toBeGreaterThan(0);
      expect(strings.selectionPreviewEmpty.length).toBeGreaterThan(0);
      expect(strings.attachFileAria.length).toBeGreaterThan(0);
      expect(strings.attachmentTooLargeError("doc.pdf", "50 MB").length).toBeGreaterThan(0);
      expect(strings.selectionWordTableRowRange(2, 4).length).toBeGreaterThan(0);
      expect(strings.selectReasoningEffort.length).toBeGreaterThan(0);
      expect(strings.searchModelsPlaceholder.length).toBeGreaterThan(0);
      expect(strings.modelFavorites.length).toBeGreaterThan(0);
      expect(strings.permissionsLabel.length).toBeGreaterThan(0);
      expect(strings.runtimeModeLabels["full-access"].length).toBeGreaterThan(0);
      expect(strings.runtimeModeDescriptions["auto-accept-edits"].length).toBeGreaterThan(0);
      expect(strings.managedRuntimeModeDenied("Acme", "Supervised").length).toBeGreaterThan(0);
      expect(strings.ideasHeading.length).toBeGreaterThan(0);
      expect(strings.dropFilesToAttach.length).toBeGreaterThan(0);
      expect(strings.searchProjectsPlaceholder.length).toBeGreaterThan(0);
      expect(strings.searchThreadsPlaceholder.length).toBeGreaterThan(0);
      expect(strings.copyTableMarkdown.length).toBeGreaterThan(0);
      expect(strings.copyTableCsv.length).toBeGreaterThan(0);
      expect(strings.showToken.length).toBeGreaterThan(0);
      expect(strings.hideToken.length).toBeGreaterThan(0);
    }
    expect(getAddinStrings("zh").ideasHeading).toBe("为你推荐");
    expect(getAddinStrings("en").ideasHeading).toBe("Ideas for you");
    expect(getAddinStrings("zh").searchModelsPlaceholder).toBe("搜索模型…");
    expect(getAddinStrings("zh").runtimeModeLabels["full-access"]).toBe("完全访问");
    expect(getAddinStrings("en").runtimeModeLabels["full-access"]).toBe("Full access");
    expect(getAddinStrings("zh").selectionWordTableRowRange(2, 4)).toBe("表格 · 第 2–4 行");
    expect(getAddinStrings("en").selectionWordTableRowRange(2, 4)).toBe("Table · Rows 2–4");
    expect(getAddinStrings("zh").selectReasoningEffort).toBe("选择推理深度");
    expect(getAddinStrings("en").selectReasoningEffort).toBe("Select reasoning effort");
    expect(getAddinStrings("zh").trackChangesLabel).toBe("修订");
    expect(getAddinStrings("en").trackChangesLabel).toBe("Track Changes");
    expect(getAddinStrings("ja").trackChangesLabel).toBe("変更履歴");
    expect(getAddinStrings("zh").operationLabel("excel_read")).toBe("读取 Excel 工作簿");
    expect(getAddinStrings("en").operationLabel("excel_read")).toBe("Read Excel workbook");
    expect(getAddinStrings("zh").operationLabel("excel_edit")).toBe("编辑 Excel 工作簿");
    expect(getAddinStrings("en").operationLabel("excel_edit")).toBe("Edit Excel workbook");
    expect(getAddinStrings("zh").operationLabel("excel_review")).toBe("管理 Excel 批注");
    expect(getAddinStrings("en").operationLabel("excel_review")).toBe("Manage Excel comments");
    expect(getAddinStrings("zh").operationLabel("word_execute_script")).toBe("执行 Word 脚本");
    expect(getAddinStrings("en").operationLabel("word_execute_script")).toBe("Run Word script");
    expect(getAddinStrings("zh").operationLabel("excel_execute_script")).toBe("执行 Excel 脚本");
    expect(getAddinStrings("en").operationLabel("excel_execute_script")).toBe("Run Excel script");
    expect(getAddinStrings("zh").operationLabel("ppt_read")).toBe("读取幻灯片");
    expect(getAddinStrings("en").operationLabel("ppt_read")).toBe("Read PowerPoint deck");
    expect(getAddinStrings("zh").operationLabel("ppt_edit")).toBe("编辑幻灯片");
    expect(getAddinStrings("en").operationLabel("ppt_edit")).toBe("Edit PowerPoint deck");
    expect(getAddinStrings("zh").operationLabel("ppt_execute_script")).toBe("执行 PowerPoint 脚本");
    expect(getAddinStrings("en").operationLabel("ppt_execute_script")).toBe(
      "Run PowerPoint script",
    );
    expect(getAddinStrings("zh").selectionWordTableRow(2)).toBe("表格 · 第 2 行");
    expect(getAddinStrings("en").selectionWordTableRow(2)).toBe("Table · Row 2");
  });
});
