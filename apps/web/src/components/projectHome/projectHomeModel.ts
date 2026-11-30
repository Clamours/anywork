import type { EditorId, ProjectEntry } from "@t3tools/contracts";
import { filePreviewKind, type FilePreviewKind } from "@t3tools/shared/filePreview";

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
  const index = path.lastIndexOf("/");
  return index === -1 ? path : path.slice(index + 1);
}

function parentDirectoryPath(path: string): string {
  const index = path.lastIndexOf("/");
  return index === -1 ? "" : path.slice(0, index);
}

/**
 * A workspace-relative path from the URL. Anything that is not a clean
 * relative path (absolute, dot segments, backslashes) collapses to null.
 */
export function normalizeFilePath(value: string | undefined): string | null {
  if (value === undefined) return null;
  const trimmed = value
    .trim()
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

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function byKindThenName(a: ProjectHomeEntry, b: ProjectHomeEntry): number {
  return a.kind !== b.kind ? (a.kind === "directory" ? -1 : 1) : collator.compare(a.name, b.name);
}

function toEntry(entry: ProjectEntry): ProjectHomeEntry {
  return {
    path: entry.path,
    name: entryName(entry.path),
    kind: entry.kind,
    previewKind: entry.kind === "file" ? filePreviewKind({ name: entry.path }) : null,
    ignored: entry.ignored === true,
  };
}

function isHiddenInternalPath(path: string): boolean {
  const firstSegment = path.split("/")[0];
  return firstSegment === ".anywork" || firstSegment === ".t3" || firstSegment === ".git";
}

/** `projects.listEntries` already returns direct children; this maps and orders them. */
export function toProjectHomeEntries(
  entries: ReadonlyArray<ProjectEntry>,
  directoryPath: string,
): ProjectHomeEntry[] {
  return entries
    .filter(
      (entry) =>
        !isHiddenInternalPath(entry.path) && parentDirectoryPath(entry.path) === directoryPath,
    )
    .map(toEntry)
    .sort(byKindThenName);
}

export function formatEntrySize(byteLength: number | undefined): string | null {
  if (byteLength === undefined) return null;
  if (byteLength < 1024) return `${byteLength} B`;
  if (byteLength < 1024 * 1024) return `${(byteLength / 1024).toFixed(1)} KB`;
  if (byteLength < 1024 * 1024 * 1024) return `${(byteLength / (1024 * 1024)).toFixed(1)} MB`;
  return `${(byteLength / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}
