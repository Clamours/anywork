import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as vscode from "vscode";

import type { EditorContextSnapshot, MentionCandidate } from "../shared/protocol.ts";
import {
  parseFileLocationString,
  rankMentionCandidates,
  resolveContainedWorkspacePath,
} from "./workspaceBridge.logic.ts";

const EXCLUDE_GLOB = "**/{node_modules,.git,dist,build,.next,.t3,.anywork,target,.venv}/**";

export class WorkspaceBridge implements vscode.Disposable {
  private readonly disposables: Array<vscode.Disposable> = [];
  private activeEditorSnapshot: EditorContextSnapshot | null = null;
  private readonly onDidChangeContext: () => void;

  constructor(onDidChangeContext: () => void) {
    this.onDidChangeContext = onDidChangeContext;
    this.activeEditorSnapshot =
      this.captureActiveEditor(vscode.window.activeTextEditor) ??
      this.captureFallbackVisibleFileEditor();

    this.disposables.push(
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        const captured = this.captureActiveEditor(editor);
        if (captured) {
          this.activeEditorSnapshot = captured;
          this.onDidChangeContext();
        }
      }),
      vscode.window.onDidChangeTextEditorSelection((event) => {
        if (
          event.textEditor.document.uri.scheme === "file" &&
          (event.textEditor === vscode.window.activeTextEditor ||
            (!vscode.window.activeTextEditor &&
              event.textEditor.document.uri.fsPath === this.activeEditorSnapshot?.filePath))
        ) {
          this.activeEditorSnapshot = this.captureActiveEditor(event.textEditor);
          this.onDidChangeContext();
        }
      }),
      vscode.workspace.onDidCloseTextDocument((doc) => {
        if (
          this.activeEditorSnapshot &&
          doc.uri.scheme === "file" &&
          doc.uri.fsPath === this.activeEditorSnapshot.filePath
        ) {
          this.activeEditorSnapshot = this.captureFallbackVisibleFileEditor(doc.uri.fsPath);
          this.onDidChangeContext();
        }
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        this.onDidChangeContext();
      }),
    );
  }

  getWorkspaceRoots(): ReadonlyArray<string> {
    return (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
  }

  getPrimaryWorkspaceFolder(): { readonly root: string; readonly name: string } | null {
    const first = vscode.workspace.workspaceFolders?.[0];
    if (!first) return null;
    return { root: first.uri.fsPath, name: first.name };
  }

  getActiveEditorSnapshot(): EditorContextSnapshot | null {
    return this.activeEditorSnapshot;
  }

  /**
   * Immediately captures the current `file` text editor selection (if focused) so command
   * handlers retain the exact selection before focus transitions to a webview or InputBox.
   */
  captureActiveEditorSnapshot(): EditorContextSnapshot | null {
    const live = this.captureActiveEditor(vscode.window.activeTextEditor);
    if (live) {
      this.activeEditorSnapshot = live;
      this.onDidChangeContext();
      return live;
    }
    return this.activeEditorSnapshot;
  }

  async searchMentions(query: string): Promise<ReadonlyArray<MentionCandidate>> {
    const openEditorPaths: Array<string> = [];
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.scheme !== "file") continue;
      openEditorPaths.push(vscode.workspace.asRelativePath(editor.document.uri, false));
    }
    for (const doc of vscode.workspace.textDocuments) {
      if (doc.uri.scheme !== "file" || doc.isUntitled) continue;
      openEditorPaths.push(vscode.workspace.asRelativePath(doc.uri, false));
    }

    const trimmed = query.trim();
    const pattern = trimmed.length > 0 ? `**/*${trimmed.replace(/[*?[\]{}]/g, "")}*` : "**/*";
    let uris: Array<vscode.Uri> = [];
    try {
      uris = await vscode.workspace.findFiles(pattern, EXCLUDE_GLOB, 80);
    } catch {
      uris = [];
    }
    const workspaceRelativePaths = uris.map((uri) => vscode.workspace.asRelativePath(uri, false));

    return rankMentionCandidates({
      query,
      activeEditor: this.activeEditorSnapshot,
      openEditorPaths,
      workspaceRelativePaths,
      limit: 24,
    });
  }

  async pickWorkspaceFiles(): Promise<ReadonlyArray<MentionCandidate>> {
    const firstRoot = this.getPrimaryWorkspaceFolder();
    const selected = await vscode.window.showOpenDialog({
      canSelectFiles: true,
      canSelectFolders: false,
      canSelectMany: true,
      ...(firstRoot ? { defaultUri: vscode.Uri.file(firstRoot.root) } : {}),
      openLabel: "Attach to Chat",
    });
    if (!selected || selected.length === 0) return [];
    return selected.map((uri) => {
      const rel = vscode.workspace.asRelativePath(uri, false).replace(/\\/g, "/");
      return {
        kind: "workspace_file" as const,
        label: NodePath.basename(uri.fsPath),
        detail: rel,
        relativePath: rel,
      };
    });
  }

  async openFileLocation(
    rawPath: string,
    explicitLine?: number,
    explicitColumn?: number,
  ): Promise<boolean> {
    const parsed = parseFileLocationString(rawPath);
    if (!parsed) return false;

    const line = explicitLine ?? parsed.line;
    const column = explicitColumn ?? parsed.column;
    const roots = this.getWorkspaceRoots();
    const resolved = resolveContainedWorkspacePath({
      rawPath: parsed.filePath,
      workspaceRoots: roots,
      resolveRealPath: (target) => {
        try {
          return NodeFS.realpathSync(target);
        } catch {
          return NodePath.resolve(target);
        }
      },
    });
    if (!resolved) {
      void vscode.window.showWarningMessage(
        `Blocked opening path outside the current workspace: ${parsed.filePath}`,
      );
      return false;
    }

    try {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(resolved));
      const zeroLine =
        line !== undefined && line > 0 ? Math.min(line - 1, Math.max(0, doc.lineCount - 1)) : 0;
      const zeroCol = column !== undefined && column > 0 ? column - 1 : 0;
      const pos = new vscode.Position(zeroLine, zeroCol);
      const selection = new vscode.Range(pos, pos);
      const editor = await vscode.window.showTextDocument(doc, {
        viewColumn: vscode.ViewColumn.One,
        preserveFocus: false,
        preview: true,
        ...(line !== undefined ? { selection } : {}),
      });
      if (line !== undefined) {
        editor.revealRange(selection, vscode.TextEditorRevealType.InCenter);
      }
      return true;
    } catch (error) {
      void vscode.window.showErrorMessage(
        `Could not open ${parsed.filePath}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }

  async insertCodeAtCursor(code: string): Promise<boolean> {
    const editor =
      (vscode.window.activeTextEditor?.document.uri.scheme === "file"
        ? vscode.window.activeTextEditor
        : undefined) ??
      (this.activeEditorSnapshot
        ? vscode.window.visibleTextEditors.find(
            (candidate) =>
              candidate.document.uri.scheme === "file" &&
              candidate.document.uri.fsPath === this.activeEditorSnapshot?.filePath,
          )
        : undefined) ??
      vscode.window.visibleTextEditors.find(
        (candidate) => candidate.document.uri.scheme === "file",
      );
    if (!editor) {
      void vscode.window.showWarningMessage("Open a text editor first to insert code.");
      return false;
    }
    return editor.edit((builder) => {
      if (editor.selection.isEmpty) {
        builder.insert(editor.selection.active, code);
      } else {
        builder.replace(editor.selection, code);
      }
    });
  }

  dispose(): void {
    for (const item of this.disposables) {
      item.dispose();
    }
    this.disposables.length = 0;
  }

  private captureFallbackVisibleFileEditor(excludeFilePath?: string): EditorContextSnapshot | null {
    const active = vscode.window.activeTextEditor;
    if (
      active &&
      active.document.uri.scheme === "file" &&
      active.document.uri.fsPath !== excludeFilePath
    ) {
      return this.captureActiveEditor(active);
    }
    const visible = vscode.window.visibleTextEditors.find(
      (candidate) =>
        candidate.document.uri.scheme === "file" &&
        candidate.document.uri.fsPath !== excludeFilePath,
    );
    return this.captureActiveEditor(visible);
  }

  private captureActiveEditor(editor: vscode.TextEditor | undefined): EditorContextSnapshot | null {
    if (!editor || editor.document.uri.scheme !== "file") {
      return null;
    }
    const filePath = editor.document.uri.fsPath;
    const relativePath = vscode.workspace
      .asRelativePath(editor.document.uri, false)
      .replace(/\\/g, "/");
    const fileName = NodePath.basename(filePath);
    const selection = editor.selection;
    const hasSelection = !selection.isEmpty;
    const selectionText = hasSelection ? editor.document.getText(selection) : undefined;
    return {
      relativePath,
      filePath,
      fileName,
      languageId: editor.document.languageId,
      ...(selectionText !== undefined
        ? {
            selectionText,
            startLine: selection.start.line + 1,
            endLine: selection.end.line + 1,
          }
        : {}),
    };
  }
}
