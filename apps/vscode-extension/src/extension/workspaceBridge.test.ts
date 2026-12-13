import { describe, expect, it, vi } from "vite-plus/test";

interface FakeDocument {
  readonly uri: { readonly scheme: string; readonly fsPath: string };
  readonly fileName: string;
  readonly languageId: string;
  readonly isUntitled: boolean;
  readonly lineCount: number;
  readonly getText: (range?: unknown) => string;
}

interface FakeEditor {
  readonly document: FakeDocument;
  selection: {
    readonly isEmpty: boolean;
    readonly start: { readonly line: number; readonly character: number };
    readonly end: { readonly line: number; readonly character: number };
    readonly active: { readonly line: number; readonly character: number };
  };
  readonly selections: ReadonlyArray<unknown>;
  readonly edit: ReturnType<typeof vi.fn>;
  readonly revealRange: ReturnType<typeof vi.fn>;
}

interface MockWorkspaceHarness {
  activeTextEditor: FakeEditor | undefined;
  visibleTextEditors: Array<FakeEditor>;
  activeEditorListeners: Array<(editor: FakeEditor | undefined) => void>;
  selectionListeners: Array<(event: { readonly textEditor: FakeEditor }) => void>;
  closeDocListeners: Array<(doc: FakeDocument) => void>;
  workspaceFolderListeners: Array<() => void>;
}

const harness: MockWorkspaceHarness = {
  activeTextEditor: undefined,
  visibleTextEditors: [],
  activeEditorListeners: [],
  selectionListeners: [],
  closeDocListeners: [],
  workspaceFolderListeners: [],
};

function resetHarness(initial?: {
  readonly activeTextEditor?: FakeEditor | undefined;
  readonly visibleTextEditors?: Array<FakeEditor>;
}) {
  harness.activeTextEditor = initial?.activeTextEditor;
  harness.visibleTextEditors = initial?.visibleTextEditors ? [...initial.visibleTextEditors] : [];
  harness.activeEditorListeners = [];
  harness.selectionListeners = [];
  harness.closeDocListeners = [];
  harness.workspaceFolderListeners = [];
}

function makeFakeEditor(input: {
  readonly fsPath: string;
  readonly scheme?: string;
  readonly languageId?: string;
  readonly selectionText?: string;
  readonly startLine?: number;
  readonly endLine?: number;
}): FakeEditor {
  const doc: FakeDocument = {
    uri: { scheme: input.scheme ?? "file", fsPath: input.fsPath },
    fileName: input.fsPath,
    languageId: input.languageId ?? "typescript",
    isUntitled: false,
    lineCount: 100,
    getText: () => input.selectionText ?? "",
  };
  const hasSelection = input.selectionText !== undefined && input.selectionText.length > 0;
  const startLine = input.startLine ?? 0;
  const endLine = input.endLine ?? startLine;
  return {
    document: doc,
    selection: {
      isEmpty: !hasSelection,
      start: { line: startLine, character: 0 },
      end: { line: endLine, character: hasSelection ? 10 : 0 },
      active: { line: endLine, character: 0 },
    },
    selections: [],
    edit: vi.fn(async () => true),
    revealRange: vi.fn(),
  };
}

vi.mock("vscode", () => ({
  window: {
    get activeTextEditor() {
      return harness.activeTextEditor;
    },
    get visibleTextEditors() {
      return harness.visibleTextEditors;
    },
    onDidChangeActiveTextEditor: (fn: (editor: FakeEditor | undefined) => void) => {
      harness.activeEditorListeners.push(fn);
      return { dispose: () => undefined };
    },
    onDidChangeTextEditorSelection: (fn: (event: { readonly textEditor: FakeEditor }) => void) => {
      harness.selectionListeners.push(fn);
      return { dispose: () => undefined };
    },
    showWarningMessage: vi.fn(() => Promise.resolve(undefined)),
    showErrorMessage: vi.fn(() => Promise.resolve(undefined)),
  },
  workspace: {
    workspaceFolders: [{ uri: { fsPath: "/workspace" }, name: "workspace", index: 0 }],
    textDocuments: [],
    asRelativePath: (uri: { readonly fsPath: string }) => uri.fsPath.replace(/^\/workspace\//, ""),
    onDidCloseTextDocument: (fn: (doc: FakeDocument) => void) => {
      harness.closeDocListeners.push(fn);
      return { dispose: () => undefined };
    },
    onDidChangeWorkspaceFolders: (fn: () => void) => {
      harness.workspaceFolderListeners.push(fn);
      return { dispose: () => undefined };
    },
  },
}));

import { WorkspaceBridge } from "./workspaceBridge.ts";

describe("WorkspaceBridge", () => {
  it("retains the last valid file editor snapshot when focus moves to a webview or non-file editor", () => {
    const fileEditor = makeFakeEditor({
      fsPath: "/workspace/src/app.ts",
      selectionText: "const answer = 42;",
      startLine: 9,
      endLine: 11,
    });
    resetHarness({ activeTextEditor: fileEditor, visibleTextEditors: [fileEditor] });

    const onChange = vi.fn();
    const bridge = new WorkspaceBridge(onChange);
    try {
      expect(bridge.getActiveEditorSnapshot()).toEqual({
        relativePath: "src/app.ts",
        filePath: "/workspace/src/app.ts",
        fileName: "app.ts",
        languageId: "typescript",
        selectionText: "const answer = 42;",
        startLine: 10,
        endLine: 12,
      });

      // Focus moves to WebviewPanel, Terminal, or showInputBox -> activeTextEditor becomes undefined.
      harness.activeTextEditor = undefined;
      for (const listener of harness.activeEditorListeners) {
        listener(undefined);
      }
      expect(bridge.getActiveEditorSnapshot()?.relativePath).toBe("src/app.ts");
      expect(bridge.getActiveEditorSnapshot()?.selectionText).toBe("const answer = 42;");

      // Focus moves to Output panel (non-file scheme) -> still retains the last valid file editor.
      const outputEditor = makeFakeEditor({
        fsPath: "extension-output-anywork",
        scheme: "output",
      });
      harness.activeTextEditor = outputEditor;
      for (const listener of harness.activeEditorListeners) {
        listener(outputEditor);
      }
      expect(bridge.getActiveEditorSnapshot()?.relativePath).toBe("src/app.ts");
      expect(bridge.getActiveEditorSnapshot()?.selectionText).toBe("const answer = 42;");
      expect(onChange).not.toHaveBeenCalled();

      // captureActiveEditorSnapshot falls back to retained snapshot while activeTextEditor is undefined.
      harness.activeTextEditor = undefined;
      expect(bridge.captureActiveEditorSnapshot()?.selectionText).toBe("const answer = 42;");
    } finally {
      bridge.dispose();
    }
  });

  it("clears or falls back to another visible file editor only when the tracked document closes", () => {
    const primaryEditor = makeFakeEditor({
      fsPath: "/workspace/src/primary.ts",
      selectionText: "export const a = 1;",
      startLine: 0,
      endLine: 0,
    });
    const secondaryEditor = makeFakeEditor({
      fsPath: "/workspace/src/secondary.ts",
    });
    const unrelatedEditor = makeFakeEditor({
      fsPath: "/workspace/src/unrelated.ts",
    });
    resetHarness({
      activeTextEditor: primaryEditor,
      visibleTextEditors: [primaryEditor, secondaryEditor],
    });

    const onChange = vi.fn();
    const bridge = new WorkspaceBridge(onChange);
    try {
      // Closing an unrelated document does NOT clear the active editor snapshot.
      for (const listener of harness.closeDocListeners) {
        listener(unrelatedEditor.document);
      }
      expect(bridge.getActiveEditorSnapshot()?.relativePath).toBe("src/primary.ts");

      // Closing the tracked document while another file editor is visible falls back to it.
      harness.activeTextEditor = undefined;
      harness.visibleTextEditors = [secondaryEditor];
      for (const listener of harness.closeDocListeners) {
        listener(primaryEditor.document);
      }
      expect(bridge.getActiveEditorSnapshot()?.relativePath).toBe("src/secondary.ts");

      // Closing the last remaining tracked document clears the snapshot to null.
      harness.visibleTextEditors = [];
      for (const listener of harness.closeDocListeners) {
        listener(secondaryEditor.document);
      }
      expect(bridge.getActiveEditorSnapshot()).toBeNull();
    } finally {
      bridge.dispose();
    }
  });

  it("snapshots live selection immediately at command-invocation time via captureActiveEditorSnapshot", () => {
    const initialEditor = makeFakeEditor({
      fsPath: "/workspace/src/math.ts",
    });
    resetHarness({ activeTextEditor: initialEditor, visibleTextEditors: [initialEditor] });

    const onChange = vi.fn();
    const bridge = new WorkspaceBridge(onChange);
    try {
      expect(bridge.getActiveEditorSnapshot()?.selectionText).toBeUndefined();

      // Simulate user selecting text and invoking a command before a selection event fires.
      const updatedEditor = makeFakeEditor({
        fsPath: "/workspace/src/math.ts",
        selectionText: "return x + y;",
        startLine: 4,
        endLine: 4,
      });
      harness.activeTextEditor = updatedEditor;
      const captured = bridge.captureActiveEditorSnapshot();

      expect(captured).toMatchObject({
        relativePath: "src/math.ts",
        selectionText: "return x + y;",
        startLine: 5,
        endLine: 5,
      });
      expect(bridge.getActiveEditorSnapshot()).toEqual(captured);
    } finally {
      bridge.dispose();
    }
  });
});
