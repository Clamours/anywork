import { describe, expect, it } from "vite-plus/test";

import {
  applyComposerTriggerReplacement,
  detectComposerTrigger,
  filterSlashActions,
  formatWorkspaceDisplayText,
  hasValidQuestionAnswers,
  resolveComposerPrefillAction,
  summarizeActivityGroup,
} from "./composer.logic.ts";

describe("composer.logic", () => {
  it("detects @ mention and / slash triggers at valid cursor boundaries", () => {
    expect(detectComposerTrigger("Inspect @src/app", 16)).toEqual({
      kind: "mention",
      query: "src/app",
      start: 8,
      end: 16,
    });
    expect(detectComposerTrigger("email@example.com", 17)).toBeNull();
    expect(detectComposerTrigger("/si", 3)).toEqual({
      kind: "slash",
      query: "si",
      start: 0,
      end: 3,
    });
    expect(detectComposerTrigger("use path/to/file", 16)).toBeNull();
  });

  it("replaces trigger token cleanly and preserves trailing text", () => {
    const trigger = detectComposerTrigger("Check @app please", 10)!;
    const replaced = applyComposerTriggerReplacement({
      text: "Check @app please",
      trigger,
      replacement: "@src/App.tsx",
    });
    expect(replaced.nextText).toBe("Check @src/App.tsx please");
    expect(replaced.nextCursor).toBe("Check @src/App.tsx".length);
  });

  it("filters built-in actions and provider skills by slash query and supports localized descriptions", () => {
    const results = filterSlashActions("boost", [
      { name: "boost", description: "Deep improvement pass", providerLabel: "Claude" },
      { name: "review", description: "Code review", providerLabel: "Codex" },
    ]);
    expect(results.map((item) => item.command)).toEqual(["/boost"]);

    const localized = filterSlashActions(
      "side",
      [{ name: "custom", description: "", providerLabel: "Claude" }],
      {
        slashSide: "在侧栏开启分叉提问",
        slashNew: "新对话",
        slashPlan: "规划模式",
        slashContext: "附加上下文",
        slashEditor: "在编辑器打开",
        slashClear: "清空",
        runSkill: (name) => `运行 ${name}`,
      },
    );
    expect(localized[0]?.description).toBe("在侧栏开启分叉提问");
  });

  it("preserves autoSend prefill text and captured editorContext in composer when not connected", () => {
    const editorContext = {
      relativePath: "src/foo.ts",
      filePath: "/workspace/src/foo.ts",
      fileName: "foo.ts",
      languageId: "typescript",
      selectionText: "const n = 1;",
      startLine: 1,
      endLine: 1,
    };

    expect(
      resolveComposerPrefillAction({
        connectionStatus: "disconnected",
        text: "Explain this code",
        autoSend: true,
        editorContext,
      }),
    ).toEqual({
      shouldAutoSend: false,
      draftText: "Explain this code",
      pinnedEditorContext: editorContext,
    });

    expect(
      resolveComposerPrefillAction({
        connectionStatus: "connecting",
        text: "Explain this code",
        autoSend: true,
        editorContext,
      }),
    ).toEqual({
      shouldAutoSend: false,
      draftText: "Explain this code",
      pinnedEditorContext: editorContext,
    });

    expect(
      resolveComposerPrefillAction({
        connectionStatus: "connected",
        text: "Explain this code",
        autoSend: true,
        editorContext,
      }),
    ).toEqual({
      shouldAutoSend: true,
      autoSendText: "Explain this code",
      pinnedEditorContext: editorContext,
    });
  });

  it("shortens workspace-rooted paths in activity text and validates question answers", () => {
    expect(formatWorkspaceDisplayText("Read /Users/dev/repo/package.json", "/Users/dev/repo")).toBe(
      "Read package.json",
    );
    expect(formatWorkspaceDisplayText("/Users/dev/repo/src/app.ts", "/Users/dev/repo/")).toBe(
      "src/app.ts",
    );
    expect(formatWorkspaceDisplayText("/other/place/file.ts", "/Users/dev/repo")).toBe(
      "/other/place/file.ts",
    );

    const qs = [{ id: "q1" }, { id: "q2" }];
    expect(hasValidQuestionAnswers(qs, {})).toBe(false);
    expect(hasValidQuestionAnswers(qs, { q1: "A" })).toBe(false);
    expect(hasValidQuestionAnswers(qs, { q1: "  ", q2: "B" })).toBe(false);
    expect(hasValidQuestionAnswers(qs, { q1: "A", q2: ["B"] })).toBe(true);

    const labels = {
      workedSteps: (n: number) => `Worked · ${n} steps`,
      editedFiles: (n: number) => `Edited ${n} files`,
      ranCommands: (n: number) => `Ran ${n} commands`,
      exploredItems: (n: number) => `Explored · ${n} steps`,
    };
    expect(summarizeActivityGroup([{ type: "file_change" }, { type: "file_change" }], labels)).toBe(
      "Edited 2 files",
    );
    expect(summarizeActivityGroup([{ type: "command" }, { type: "command" }], labels)).toBe(
      "Ran 2 commands",
    );
    expect(summarizeActivityGroup([{ type: "reasoning" }, { type: "tool" }], labels)).toBe(
      "Worked · 2 steps",
    );
  });
});
