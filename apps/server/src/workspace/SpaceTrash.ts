// @effect-diagnostics nodeBuiltinImport:off -- Reversible space trash and file management live on disk under <workspace>/.anywork/trash.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  IsoDateTime,
  NonNegativeInt,
  ProjectManageFileError,
  type ProjectTrashEntry,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

const SPACE_INTERNAL_DIR = ".anywork";
const SPACE_TRASH_DIR = "trash";

async function resolveSafeInternalSubdir(input: {
  readonly cwd: string;
  readonly subdirs: ReadonlyArray<string>;
  readonly create: boolean;
  readonly onEscape: (reason: string) => Error;
}): Promise<{ readonly realRoot: string; readonly dir: string } | null> {
  const realRoot = await NodeFSP.realpath(input.cwd);
  let current = realRoot;
  for (const segment of input.subdirs) {
    current = NodePath.join(current, segment);
    const stat = await NodeFSP.lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (stat === null) {
      if (!input.create) return null;
      await NodeFSP.mkdir(current);
    } else if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw input.onEscape(`Refusing to follow symbolic link or non-directory '${segment}'.`);
    }
    const realCurrent = await NodeFSP.realpath(current);
    if (!realCurrent.startsWith(`${realRoot}${NodePath.sep}`)) {
      throw input.onEscape(`Internal directory '${segment}' escapes the workspace root.`);
    }
  }
  return { realRoot, dir: current };
}
const MAX_TRASH_ENTRIES = 200;
const MAX_RESTORE_ATTEMPTS = 500;

const TrashMetadataSchema = Schema.Struct({
  id: Schema.String,
  originalPath: Schema.String,
  name: Schema.String,
  kind: Schema.Literals(["file", "directory"]),
  trashedAt: Schema.String,
  sizeBytes: Schema.Number,
});

const TrashMetadataJson = Schema.fromJsonString(TrashMetadataSchema);
const encodeTrashMetadata = Schema.encodeSync(TrashMetadataJson);
const decodeTrashMetadata = Schema.decodeUnknownSync(TrashMetadataJson);

function hasAbsoluteOrDrivePrefix(rawPath: string): boolean {
  return rawPath.startsWith("/") || rawPath.startsWith("\\") || /^[A-Za-z]:/.test(rawPath);
}

function normalizeRelativePath(value: string): string {
  return value.replaceAll("\\", "/").replace(/\/+/g, "/").replace(/\/+$/g, "");
}

function isProtectedInternalSegment(segment: string): boolean {
  const upper = (segment.split(":")[0] ?? "").replace(/[. ]+$/, "").toUpperCase();
  return upper === ".GIT" || upper === "GIT~1" || upper === ".ANYWORK" || upper === ".T3";
}

async function isInsideBareGitRepository(realRoot: string, targetPath: string): Promise<boolean> {
  for (let folder = NodePath.dirname(targetPath); ; folder = NodePath.dirname(folder)) {
    const [head, commondir, objects, refs, dotGit] = await Promise.all(
      ["HEAD", "commondir", "objects", "refs", ".git"].map((name) =>
        NodeFSP.lstat(NodePath.join(folder, name)).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
          throw error;
        }),
      ),
    );
    if (head && (commondir || (objects && refs))) return true;
    if (dotGit?.isFile() || folder === realRoot || NodePath.dirname(folder) === folder) {
      return false;
    }
  }
}

async function resolveSafeTrashRoot(cwd: string, create: boolean): Promise<string | null> {
  const resolved = await resolveSafeInternalSubdir({
    cwd,
    subdirs: [SPACE_INTERNAL_DIR, SPACE_TRASH_DIR],
    create,
    onEscape: (message) => new ProjectManageFileError({ cwd, message }),
  });
  return resolved?.dir ?? null;
}

async function resolveSafeSpaceTarget(input: {
  readonly cwd: string;
  readonly relativePath: string;
}): Promise<{ readonly normalizedRelative: string; readonly resolvedPath: string }> {
  if (hasAbsoluteOrDrivePrefix(input.relativePath) || input.relativePath.includes("\0")) {
    throw new ProjectManageFileError({
      cwd: input.cwd,
      relativePath: input.relativePath,
      message: `Invalid or protected workspace path '${input.relativePath}'.`,
    });
  }
  const normalizedRelative = normalizeRelativePath(input.relativePath);
  const segments = normalizedRelative.split("/").filter(Boolean);
  if (
    segments.length === 0 ||
    segments.some(
      (segment) =>
        segment === "." ||
        segment === ".." ||
        segment.includes("\0") ||
        isProtectedInternalSegment(segment),
    )
  ) {
    throw new ProjectManageFileError({
      cwd: input.cwd,
      relativePath: input.relativePath,
      message: `Invalid or protected workspace path '${input.relativePath}'.`,
    });
  }

  const realRoot = await NodeFSP.realpath(input.cwd);
  const candidate = NodePath.resolve(realRoot, normalizedRelative);
  if (candidate !== realRoot && !candidate.startsWith(`${realRoot}${NodePath.sep}`)) {
    throw new ProjectManageFileError({
      cwd: input.cwd,
      relativePath: input.relativePath,
      message: `Path '${input.relativePath}' escapes the workspace folder.`,
    });
  }

  // Ensure no existing ancestor or target is a symlink escaping the workspace.
  let current = realRoot;
  for (const segment of segments) {
    current = NodePath.join(current, segment);
    const stat = await NodeFSP.lstat(current).catch(() => null);
    if (!stat) break;
    if (stat.isSymbolicLink()) {
      throw new ProjectManageFileError({
        cwd: input.cwd,
        relativePath: input.relativePath,
        message: "Symbolic links cannot be modified through workspace file management.",
      });
    }
  }

  if (await isInsideBareGitRepository(realRoot, candidate)) {
    throw new ProjectManageFileError({
      cwd: input.cwd,
      relativePath: input.relativePath,
      message: `Invalid or protected workspace path '${input.relativePath}'.`,
    });
  }

  return { normalizedRelative, resolvedPath: candidate };
}

async function computeEntrySizeBytes(targetPath: string, depth = 0): Promise<number> {
  const stat = await NodeFSP.lstat(targetPath).catch(() => null);
  if (!stat || stat.isSymbolicLink()) return 0;
  if (stat.isFile()) return stat.size;
  if (!stat.isDirectory() || depth > 8) return 0;
  const children = await NodeFSP.readdir(targetPath).catch(() => []);
  let total = 0;
  for (const child of children.slice(0, 500)) {
    total += await computeEntrySizeBytes(NodePath.join(targetPath, child), depth + 1);
  }
  return total;
}

export async function createFolderOnDisk(input: {
  readonly cwd: string;
  readonly relativePath: string;
}): Promise<{ readonly relativePath: string }> {
  const target = await resolveSafeSpaceTarget(input);
  const existing = await NodeFSP.lstat(target.resolvedPath).catch(() => null);
  if (existing) {
    throw new ProjectManageFileError({
      cwd: input.cwd,
      relativePath: target.normalizedRelative,
      message: `'${target.normalizedRelative}' already exists.`,
    });
  }
  await NodeFSP.mkdir(target.resolvedPath, { recursive: true });
  return { relativePath: target.normalizedRelative };
}

export async function renameEntryOnDisk(input: {
  readonly cwd: string;
  readonly relativePath: string;
  readonly newRelativePath: string;
}): Promise<{ readonly relativePath: string }> {
  const source = await resolveSafeSpaceTarget({ cwd: input.cwd, relativePath: input.relativePath });
  const destination = await resolveSafeSpaceTarget({
    cwd: input.cwd,
    relativePath: input.newRelativePath,
  });
  if (source.normalizedRelative === destination.normalizedRelative) {
    return { relativePath: destination.normalizedRelative };
  }
  const sourceStat = await NodeFSP.lstat(source.resolvedPath).catch(() => null);
  if (!sourceStat) {
    throw new ProjectManageFileError({
      cwd: input.cwd,
      relativePath: source.normalizedRelative,
      message: `'${source.normalizedRelative}' does not exist.`,
    });
  }
  if (destination.resolvedPath.startsWith(`${source.resolvedPath}${NodePath.sep}`)) {
    throw new ProjectManageFileError({
      cwd: input.cwd,
      relativePath: destination.normalizedRelative,
      message: "Cannot move a folder inside itself.",
    });
  }
  const destStat = await NodeFSP.lstat(destination.resolvedPath).catch(() => null);
  if (destStat) {
    throw new ProjectManageFileError({
      cwd: input.cwd,
      relativePath: destination.normalizedRelative,
      message: `'${destination.normalizedRelative}' already exists.`,
    });
  }
  await NodeFSP.mkdir(NodePath.dirname(destination.resolvedPath), { recursive: true });
  await NodeFSP.rename(source.resolvedPath, destination.resolvedPath);
  return { relativePath: destination.normalizedRelative };
}

export async function moveEntryToTrashOnDisk(input: {
  readonly cwd: string;
  readonly relativePath: string;
  readonly now?: DateTime.Utc;
}): Promise<ProjectTrashEntry> {
  const source = await resolveSafeSpaceTarget(input);
  const stat = await NodeFSP.lstat(source.resolvedPath).catch(() => null);
  if (!stat || (!stat.isFile() && !stat.isDirectory())) {
    throw new ProjectManageFileError({
      cwd: input.cwd,
      relativePath: source.normalizedRelative,
      message: `'${source.normalizedRelative}' was not found.`,
    });
  }
  const trashRoot = await resolveSafeTrashRoot(input.cwd, true);
  if (!trashRoot) {
    throw new ProjectManageFileError({
      cwd: input.cwd,
      relativePath: source.normalizedRelative,
      message: "Failed to resolve workspace trash directory.",
    });
  }
  const kind = stat.isDirectory() ? ("directory" as const) : ("file" as const);
  const sizeBytes = await computeEntrySizeBytes(source.resolvedPath);
  const now = input.now ?? DateTime.nowUnsafe();
  const id = `${DateTime.toEpochMillis(now)}-${NodeCrypto.randomBytes(6).toString("hex")}`;
  const itemDir = NodePath.join(trashRoot, id);
  const payloadPath = NodePath.join(itemDir, "payload");
  const metaPath = NodePath.join(itemDir, "meta.json");
  const slash = source.normalizedRelative.lastIndexOf("/");
  const name =
    slash === -1 ? source.normalizedRelative : source.normalizedRelative.slice(slash + 1);
  const entry: ProjectTrashEntry = {
    id,
    originalPath: source.normalizedRelative,
    name,
    kind,
    trashedAt: IsoDateTime.make(DateTime.formatIso(now)),
    sizeBytes: NonNegativeInt.make(Math.max(0, Math.trunc(sizeBytes))),
  };

  // Write metadata atomically BEFORE moving the user's file so a disk-full or crash never orphans it.
  await NodeFSP.mkdir(itemDir);
  const metaTmp = `${metaPath}.${process.pid}.${NodeCrypto.randomBytes(6).toString("hex")}.tmp`;
  try {
    await NodeFSP.writeFile(metaTmp, encodeTrashMetadata(entry), "utf8");
    await NodeFSP.rename(metaTmp, metaPath);
    await NodeFSP.rename(source.resolvedPath, payloadPath);
  } catch (error) {
    await NodeFSP.rm(itemDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  return entry;
}

export async function listTrashOnDisk(cwd: string): Promise<ProjectTrashEntry[]> {
  const root = await resolveSafeTrashRoot(cwd, false);
  if (!root) return [];
  const dirents = await NodeFSP.readdir(root, { withFileTypes: true }).catch(() => null);
  if (!dirents) return [];
  const entries: ProjectTrashEntry[] = [];
  for (const dirent of dirents) {
    if (!dirent.isDirectory() || dirent.isSymbolicLink()) continue;
    const metaPath = NodePath.join(root, dirent.name, "meta.json");
    const metaStat = await NodeFSP.lstat(metaPath).catch(() => null);
    if (!metaStat || !metaStat.isFile() || metaStat.isSymbolicLink()) continue;
    const raw = await NodeFSP.readFile(metaPath, "utf8").catch(() => null);
    if (!raw) continue;
    try {
      const parsed = decodeTrashMetadata(raw);
      entries.push({
        id: parsed.id,
        originalPath: parsed.originalPath,
        name: parsed.name,
        kind: parsed.kind,
        trashedAt: IsoDateTime.make(parsed.trashedAt),
        sizeBytes: NonNegativeInt.make(Math.max(0, Math.trunc(parsed.sizeBytes))),
      });
    } catch {
      // Ignore corrupt trash metadata entries.
    }
  }
  entries.sort((left, right) => right.trashedAt.localeCompare(left.trashedAt));
  return entries.slice(0, MAX_TRASH_ENTRIES);
}

function validateTrashId(cwd: string, trashId: string): string {
  if (
    trashId.length === 0 ||
    trashId === "." ||
    trashId === ".." ||
    trashId.startsWith(".") ||
    trashId.includes("/") ||
    trashId.includes("\\") ||
    trashId.includes("..") ||
    trashId.includes("\0") ||
    !/^[A-Za-z0-9._-]+$/.test(trashId)
  ) {
    throw new ProjectManageFileError({
      cwd,
      message: `Invalid trash item id '${trashId}'.`,
    });
  }
  return trashId;
}

export async function restoreTrashEntryOnDisk(input: {
  readonly cwd: string;
  readonly trashId: string;
}): Promise<{ readonly relativePath: string }> {
  const id = validateTrashId(input.cwd, input.trashId);
  const root = await resolveSafeTrashRoot(input.cwd, false);
  if (!root) {
    throw new ProjectManageFileError({
      cwd: input.cwd,
      message: "Trash item was not found.",
    });
  }
  const itemDir = NodePath.join(root, id);
  const itemDirStat = await NodeFSP.lstat(itemDir).catch(() => null);
  if (!itemDirStat || !itemDirStat.isDirectory() || itemDirStat.isSymbolicLink()) {
    throw new ProjectManageFileError({
      cwd: input.cwd,
      message: "Trash item was not found.",
    });
  }
  const metaPath = NodePath.join(itemDir, "meta.json");
  const metaStat = await NodeFSP.lstat(metaPath).catch(() => null);
  if (!metaStat || !metaStat.isFile() || metaStat.isSymbolicLink()) {
    throw new ProjectManageFileError({
      cwd: input.cwd,
      message: "Trash item was not found.",
    });
  }
  const metaRaw = await NodeFSP.readFile(metaPath, "utf8").catch(() => null);
  if (!metaRaw) {
    throw new ProjectManageFileError({
      cwd: input.cwd,
      message: "Trash item was not found.",
    });
  }
  const meta = decodeTrashMetadata(metaRaw);
  const payloadPath = NodePath.join(itemDir, "payload");
  const payloadStat = await NodeFSP.lstat(payloadPath).catch(() => null);
  if (!payloadStat || payloadStat.isSymbolicLink()) {
    throw new ProjectManageFileError({
      cwd: input.cwd,
      relativePath: meta.originalPath,
      message: "Trash item contents are missing.",
    });
  }

  // Pick original path or an available suffixed path if something now occupies it.
  const dot = meta.originalPath.lastIndexOf(".");
  const slash = meta.originalPath.lastIndexOf("/");
  const hasExt = meta.kind === "file" && dot > slash + 1;
  const stem = hasExt ? meta.originalPath.slice(0, dot) : meta.originalPath;
  const ext = hasExt ? meta.originalPath.slice(dot) : "";

  let chosenTarget: { readonly normalizedRelative: string; readonly resolvedPath: string } | null =
    null;
  for (let attempt = 1; attempt <= MAX_RESTORE_ATTEMPTS; attempt += 1) {
    const candidatePath = attempt === 1 ? meta.originalPath : `${stem} (restored ${attempt})${ext}`;
    const candidate = await resolveSafeSpaceTarget({
      cwd: input.cwd,
      relativePath: candidatePath,
    });
    const exists = await NodeFSP.lstat(candidate.resolvedPath).catch(() => null);
    if (!exists) {
      chosenTarget = candidate;
      break;
    }
  }
  if (!chosenTarget) {
    throw new ProjectManageFileError({
      cwd: input.cwd,
      relativePath: meta.originalPath,
      message: `Could not find an available filename to restore '${meta.originalPath}'.`,
    });
  }

  await NodeFSP.mkdir(NodePath.dirname(chosenTarget.resolvedPath), { recursive: true });
  await NodeFSP.rename(payloadPath, chosenTarget.resolvedPath);
  await NodeFSP.rm(itemDir, { recursive: true, force: true });
  return { relativePath: chosenTarget.normalizedRelative };
}

export async function emptyTrashOnDisk(input: {
  readonly cwd: string;
  readonly trashId?: string | undefined;
}): Promise<{ readonly removedCount: number }> {
  const root = await resolveSafeTrashRoot(input.cwd, false);
  if (!root) return { removedCount: 0 };
  if (input.trashId !== undefined) {
    const id = validateTrashId(input.cwd, input.trashId);
    const itemDir = NodePath.join(root, id);
    const exists = await NodeFSP.lstat(itemDir).catch(() => null);
    if (!exists) return { removedCount: 0 };
    if (!exists.isDirectory() || exists.isSymbolicLink()) {
      throw new ProjectManageFileError({
        cwd: input.cwd,
        message: "Refusing to remove a non-directory or symbolic link trash entry.",
      });
    }
    await NodeFSP.rm(itemDir, { recursive: true, force: true });
    return { removedCount: 1 };
  }
  const dirents = await NodeFSP.readdir(root, { withFileTypes: true }).catch(() => null);
  if (!dirents) return { removedCount: 0 };
  let removedCount = 0;
  for (const dirent of dirents) {
    if (!dirent.isDirectory() || dirent.isSymbolicLink()) continue;
    await NodeFSP.rm(NodePath.join(root, dirent.name), { recursive: true, force: true });
    removedCount += 1;
  }
  return { removedCount };
}
