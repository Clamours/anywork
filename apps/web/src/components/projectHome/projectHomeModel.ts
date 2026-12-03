import type { EditorId } from "@t3tools/contracts";
import type { FilePreviewKind } from "@t3tools/shared/filePreview";
import { isHostPath, isNetworkPath } from "@t3tools/shared/path";

import type { RemoteOpenMode } from "../../remoteOpen";

export function canOpenProjectInFileManager(input: {
  readonly remoteOpenMode: RemoteOpenMode;
  readonly canOpenInEditor: boolean;
  readonly availableEditors: ReadonlyArray<EditorId>;
}): boolean {
  return (
    input.remoteOpenMode === "local-exec" &&
    input.canOpenInEditor &&
    input.availableEditors.includes("file-manager")
  );
}

export interface ProjectHomeEntry {
  readonly path: string;
  readonly name: string;
  readonly kind: "file" | "directory";
  readonly previewKind: FilePreviewKind | null;
  readonly ignored: boolean;
}

export function entryName(path: string): string {
  const normalized = path.replaceAll("\\", "/");
  const index = normalized.lastIndexOf("/");
  return index === -1 ? normalized : normalized.slice(index + 1);
}

/**
 * Normalizes a workspace-relative path or local host file path from the URL.
 * Rejects path traversal (`..`), NUL bytes, and network/UNC paths.
 */
export function normalizeFilePath(value: string | undefined): string | null {
  if (value === undefined) return null;
  const raw = value.trim();
  if (raw === "" || raw.includes("\0") || isNetworkPath(raw)) return null;

  if (isHostPath(raw)) {
    const posix = raw.replaceAll("\\", "/").replace(/\/+/g, "/").replace(/\/+$/, "");
    if (posix === "" || posix === "/" || posix === "~") return null;
    if (/^[A-Za-z]:$/.test(posix)) return null;
    const segments = posix.split("/");
    if (segments.some((segment) => segment === "." || segment === "..")) return null;
    return posix;
  }

  const trimmed = raw
    .replaceAll("\\", "/")
    .replace(/\/+/g, "/")
    .replace(/^\/+|\/+$/g, "");
  if (trimmed === "" || trimmed === ".") return null;
  const segments = trimmed.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    return null;
  }
  return trimmed;
}

export function formatEntrySize(byteLength: number | undefined): string | null {
  if (byteLength === undefined) return null;
  if (byteLength < 1024) return `${byteLength} B`;
  if (byteLength < 1024 * 1024) return `${(byteLength / 1024).toFixed(1)} KB`;
  if (byteLength < 1024 * 1024 * 1024) return `${(byteLength / (1024 * 1024)).toFixed(1)} MB`;
  return `${(byteLength / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}
