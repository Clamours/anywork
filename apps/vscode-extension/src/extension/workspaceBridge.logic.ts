import * as NodePath from "node:path";

import type {
  EditorContextSnapshot,
  MentionCandidate,
  ProjectSummary,
} from "../shared/protocol.ts";

export interface ParsedFileLocation {
  readonly filePath: string;
  readonly line?: number;
  readonly column?: number;
}

/**
 * Resolves a relative or absolute file path strictly inside one of the allowed workspace roots.
 * Blocks path traversal (`..` escaping the root) and out-of-workspace absolute paths.
 */
export function resolveContainedWorkspacePath(input: {
  readonly rawPath: string;
  readonly workspaceRoots: ReadonlyArray<string>;
  readonly resolveRealPath?: (target: string) => string;
}): string | null {
  const trimmed = input.rawPath.trim();
  if (!trimmed || trimmed.includes("\0")) return null;
  if (input.workspaceRoots.length === 0) return null;

  const realPath = input.resolveRealPath ?? ((target: string) => NodePath.resolve(target));
  const canonicalRoots = input.workspaceRoots.map((root) => {
    const resolved = NodePath.resolve(root);
    try {
      return realPath(resolved);
    } catch {
      return resolved;
    }
  });

  const isInsideRoot = (candidate: string, root: string): boolean => {
    const normalizedRoot = root.endsWith(NodePath.sep) ? root : `${root}${NodePath.sep}`;
    return candidate === root || candidate.startsWith(normalizedRoot);
  };

  if (NodePath.isAbsolute(trimmed)) {
    const resolved = NodePath.resolve(trimmed);
    let canonical = resolved;
    try {
      canonical = realPath(resolved);
    } catch {
      canonical = resolved;
    }
    for (const root of canonicalRoots) {
      if (isInsideRoot(canonical, root)) {
        return canonical;
      }
    }
    return null;
  }

  const cleanedRelative = trimmed.replace(/^\.\//, "");
  for (const root of canonicalRoots) {
    const resolved = NodePath.resolve(root, cleanedRelative);
    let canonical = resolved;
    try {
      canonical = realPath(resolved);
    } catch {
      canonical = resolved;
    }
    if (isInsideRoot(canonical, root)) {
      return canonical;
    }
  }
  return null;
}

export function parseFileLocationString(raw: string): ParsedFileLocation | null {
  const trimmed = raw.trim().replace(/^file:\/\//i, "");
  if (!trimmed) return null;
  const lineColMatch = /^(.*?):(\d+)(?::(\d+))?(?:-\d+(?::\d+)?)?$/.exec(trimmed);
  if (lineColMatch?.[1] && lineColMatch[2]) {
    const line = Number.parseInt(lineColMatch[2], 10);
    const column = lineColMatch[3] ? Number.parseInt(lineColMatch[3], 10) : undefined;
    return {
      filePath: lineColMatch[1],
      ...(Number.isFinite(line) && line > 0 ? { line } : {}),
      ...(column !== undefined && Number.isFinite(column) && column > 0 ? { column } : {}),
    };
  }
  const hashLineMatch = /^(.*?)#L(\d+)(?:C(\d+))?(?:-L?\d+)?$/i.exec(trimmed);
  if (hashLineMatch?.[1] && hashLineMatch[2]) {
    const line = Number.parseInt(hashLineMatch[2], 10);
    const column = hashLineMatch[3] ? Number.parseInt(hashLineMatch[3], 10) : undefined;
    return {
      filePath: hashLineMatch[1],
      ...(Number.isFinite(line) && line > 0 ? { line } : {}),
      ...(column !== undefined && Number.isFinite(column) && column > 0 ? { column } : {}),
    };
  }
  return { filePath: trimmed };
}

function normalizePathKey(rawPath: string): string {
  return rawPath.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

export function matchProjectForWorkspaceRoot(
  workspaceRoot: string | null,
  projects: ReadonlyArray<ProjectSummary>,
  storedProjectId: string | null,
): ProjectSummary | null {
  if (workspaceRoot) {
    const target = normalizePathKey(workspaceRoot);
    let best: { readonly project: ProjectSummary; readonly len: number } | null = null;
    for (const project of projects) {
      const root = normalizePathKey(project.workspaceRoot);
      if (!root) continue;
      if (target === root || target.startsWith(`${root}/`) || root.startsWith(`${target}/`)) {
        const score = target === root ? root.length + 10_000 : root.length;
        if (!best || score > best.len) {
          best = { project, len: score };
        }
      }
    }
    if (best) return best.project;
  }

  if (storedProjectId) {
    const stored = projects.find((project) => project.id === storedProjectId);
    if (stored) return stored;
  }

  return projects[0] ?? null;
}

export function rankMentionCandidates(input: {
  readonly query: string;
  readonly activeEditor: EditorContextSnapshot | null;
  readonly openEditorPaths: ReadonlyArray<string>;
  readonly workspaceRelativePaths: ReadonlyArray<string>;
  readonly limit?: number;
}): ReadonlyArray<MentionCandidate> {
  const limit = input.limit ?? 20;
  const q = input.query.trim().toLowerCase();
  const seen = new Set<string>();
  const results: Array<MentionCandidate> = [];

  const matches = (label: string, rel: string): boolean => {
    if (!q) return true;
    const hay = `${label} ${rel}`.toLowerCase();
    if (hay.includes(q)) return true;
    let qi = 0;
    for (let i = 0; i < hay.length && qi < q.length; i += 1) {
      if (hay[i] === q[qi]) qi += 1;
    }
    return qi === q.length;
  };

  if (
    input.activeEditor?.selectionText &&
    input.activeEditor.startLine !== undefined &&
    input.activeEditor.endLine !== undefined
  ) {
    const selLabel = `${input.activeEditor.fileName}:${input.activeEditor.startLine}-${input.activeEditor.endLine}`;
    if (matches(selLabel, input.activeEditor.relativePath)) {
      results.push({
        kind: "active_selection",
        label: selLabel,
        detail: `Selection in ${input.activeEditor.relativePath}`,
        relativePath: input.activeEditor.relativePath,
        startLine: input.activeEditor.startLine,
        endLine: input.activeEditor.endLine,
      });
    }
  }

  for (const rel of input.openEditorPaths) {
    const normalized = rel.replace(/\\/g, "/");
    if (seen.has(normalized)) continue;
    const label = NodePath.posix.basename(normalized);
    if (!matches(label, normalized)) continue;
    seen.add(normalized);
    results.push({
      kind: "open_editor",
      label,
      detail: normalized,
      relativePath: normalized,
    });
    if (results.length >= limit) return results;
  }

  for (const rel of input.workspaceRelativePaths) {
    const normalized = rel.replace(/\\/g, "/");
    if (seen.has(normalized)) continue;
    const label = NodePath.posix.basename(normalized);
    if (!matches(label, normalized)) continue;
    seen.add(normalized);
    results.push({
      kind: "workspace_file",
      label,
      detail: normalized,
      relativePath: normalized,
    });
    if (results.length >= limit) return results;
  }

  return results;
}

export function stripEditorContextTags(raw: string): string {
  return raw
    .replace(/<vscode_selection\s+file="[^"]+"[^>]*>[\s\S]*?<\/vscode_selection>\s*/g, "")
    .replace(/<vscode_active_file\s+path="[^"]+"\s*\/>\s*/g, "")
    .replace(/<vscode_referenced_files>\s*[\s\S]*?<\/vscode_referenced_files>\s*/g, "")
    .trim();
}

export function deriveInitialThreadTitle(input: {
  readonly rawText?: string;
  readonly composedText?: string;
  readonly fallback?: string;
}): string {
  const cleanSource =
    input.rawText?.trim() || (input.composedText ? stripEditorContextTags(input.composedText) : "");
  const firstLine = cleanSource
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (firstLine) {
    return firstLine.replace(/\s+/g, " ").slice(0, 64);
  }
  return input.fallback?.trim() || "VS Code Thread";
}

export function formatPromptWithEditorContext(input: {
  readonly text: string;
  readonly activeEditor: EditorContextSnapshot | null;
  readonly includeActiveSelection: boolean;
  readonly mentionPaths: ReadonlyArray<string>;
}): string {
  const sections: Array<string> = [];
  let activeEditorPathKey: string | null = null;

  if (input.includeActiveSelection && input.activeEditor) {
    const editor = input.activeEditor;
    activeEditorPathKey = editor.relativePath.replace(/\\/g, "/").trim();
    if (editor.selectionText && editor.selectionText.trim().length > 0) {
      const lineRange =
        editor.startLine !== undefined && editor.endLine !== undefined
          ? `:${editor.startLine}-${editor.endLine}`
          : "";
      const clipped =
        editor.selectionText.length > 6_000
          ? `${editor.selectionText.slice(0, 6_000)}\n... (truncated)`
          : editor.selectionText;
      sections.push(
        `<vscode_selection file="${editor.relativePath}${lineRange}" language="${editor.languageId}">\n${clipped}\n</vscode_selection>`,
      );
    } else {
      sections.push(`<vscode_active_file path="${editor.relativePath}" />`);
    }
  }

  const uniqueMentions = [
    ...new Set(
      input.mentionPaths
        .map((p) => p.replace(/\\/g, "/").trim())
        .filter((p) => p.length > 0 && p !== activeEditorPathKey),
    ),
  ];
  if (uniqueMentions.length > 0) {
    const list = uniqueMentions.map((p) => `- ${p}`).join("\n");
    sections.push(`<vscode_referenced_files>\n${list}\n</vscode_referenced_files>`);
  }

  if (sections.length === 0) {
    return input.text;
  }
  return `${sections.join("\n\n")}\n\n${input.text}`;
}
