// @effect-diagnostics nodeBuiltinImport:off -- Shared project instructions live on disk at <workspace>/AGENTS.md with CLAUDE.md and GEMINI.md mirrors.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  IsoDateTime,
  NonNegativeInt,
  PROJECT_INSTRUCTIONS_FILE_MAX_BYTES,
  ProjectInstructionsError,
  type ProjectInstructionMirror,
  type ProjectInstructionMirrorFileName,
  type ProjectInstructionMirrorStatus,
  type ProjectReadInstructionsResult,
} from "@t3tools/contracts";

export const PROJECT_INSTRUCTIONS_PRIMARY_FILE = "AGENTS.md";
export const PROJECT_INSTRUCTIONS_MIRROR_FILES: ReadonlyArray<ProjectInstructionMirrorFileName> = [
  "CLAUDE.md",
  "GEMINI.md",
];

const SYMLINK_FALLBACK_CODES = new Set([
  "EPERM",
  "EACCES",
  "ENOTSUP",
  "ENOSYS",
  "EROFS",
  "UNKNOWN",
]);

function isPathWithinRoot(realRoot: string, candidate: string): boolean {
  if (candidate === realRoot) return true;
  const prefix = realRoot.endsWith(NodePath.sep) ? realRoot : `${realRoot}${NodePath.sep}`;
  return candidate.startsWith(prefix);
}

async function lstatOrNull(filePath: string) {
  return NodeFSP.lstat(filePath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
}

async function atomicWriteUtf8(targetPath: string, contents: string): Promise<void> {
  const tmpPath = `${targetPath}.${process.pid}.${NodeCrypto.randomBytes(6).toString("hex")}.tmp`;
  try {
    await NodeFSP.writeFile(tmpPath, contents, "utf8");
    await NodeFSP.rename(tmpPath, targetPath);
  } catch (cause) {
    await NodeFSP.unlink(tmpPath).catch(() => undefined);
    throw cause;
  }
}

async function isSymlinkTargetingPrimary(
  realRoot: string,
  mirrorPath: string,
  primaryPath: string,
): Promise<boolean> {
  const rawTarget = await NodeFSP.readlink(mirrorPath).catch(() => null);
  if (rawTarget === null) return false;
  const resolvedLexical = NodePath.resolve(NodePath.dirname(mirrorPath), rawTarget);
  if (resolvedLexical === primaryPath) return true;
  const resolvedReal = await NodeFSP.realpath(mirrorPath).catch(() => null);
  if (resolvedReal === null) return false;
  return isPathWithinRoot(realRoot, resolvedReal) && resolvedReal === primaryPath;
}

async function inspectMirrorStatus(input: {
  readonly realRoot: string;
  readonly primaryPath: string;
  readonly primaryExists: boolean;
  readonly primaryContents: string | null;
  readonly fileName: ProjectInstructionMirrorFileName;
}): Promise<ProjectInstructionMirror> {
  const mirrorPath = NodePath.join(input.realRoot, input.fileName);
  const stat = await lstatOrNull(mirrorPath);
  if (stat === null) {
    return { fileName: input.fileName, status: "missing" };
  }
  if (stat.isSymbolicLink()) {
    const linked = await isSymlinkTargetingPrimary(input.realRoot, mirrorPath, input.primaryPath);
    return { fileName: input.fileName, status: linked ? "linked" : "independent" };
  }
  if (!stat.isFile()) {
    return { fileName: input.fileName, status: "independent" };
  }
  if (
    input.primaryExists &&
    input.primaryContents !== null &&
    stat.size <= PROJECT_INSTRUCTIONS_FILE_MAX_BYTES
  ) {
    const mirrorContents = await NodeFSP.readFile(mirrorPath, "utf8").catch(() => null);
    if (mirrorContents === input.primaryContents) {
      return { fileName: input.fileName, status: "synced" };
    }
  }
  return { fileName: input.fileName, status: "independent" };
}

export async function readProjectInstructionsOnDisk(
  cwd: string,
): Promise<ProjectReadInstructionsResult> {
  const realRoot = await NodeFSP.realpath(cwd).catch((cause) => {
    throw new ProjectInstructionsError({
      cwd,
      message: "Failed to resolve project workspace root.",
      cause,
    });
  });
  const primaryPath = NodePath.join(realRoot, PROJECT_INSTRUCTIONS_PRIMARY_FILE);
  const primaryLstat = await lstatOrNull(primaryPath);

  let exists = false;
  let contents = "";
  let tooLarge = false;
  let sizeBytes = 0;
  let updatedAt: string | null = null;
  let readableContents: string | null = null;

  if (primaryLstat !== null) {
    let targetPath = primaryPath;
    let targetStat = primaryLstat;
    if (primaryLstat.isSymbolicLink()) {
      const resolvedTarget = await NodeFSP.realpath(primaryPath).catch(() => null);
      if (resolvedTarget === null || !isPathWithinRoot(realRoot, resolvedTarget)) {
        throw new ProjectInstructionsError({
          cwd,
          message: "Refusing to read AGENTS.md symlink escaping the workspace root.",
        });
      }
      const resolvedStat = await lstatOrNull(resolvedTarget);
      if (resolvedStat === null || !resolvedStat.isFile()) {
        throw new ProjectInstructionsError({
          cwd,
          message: "AGENTS.md points to a non-file target.",
        });
      }
      targetPath = resolvedTarget;
      targetStat = resolvedStat;
    } else if (!primaryLstat.isFile()) {
      throw new ProjectInstructionsError({
        cwd,
        message: "AGENTS.md is not a regular file.",
      });
    }

    exists = true;
    sizeBytes = targetStat.size;
    updatedAt = targetStat.mtime.toISOString();
    if (targetStat.size > PROJECT_INSTRUCTIONS_FILE_MAX_BYTES) {
      tooLarge = true;
    } else {
      contents = await NodeFSP.readFile(targetPath, "utf8");
      readableContents = contents;
    }
  }

  const mirrors: ProjectInstructionMirror[] = [];
  for (const fileName of PROJECT_INSTRUCTIONS_MIRROR_FILES) {
    mirrors.push(
      await inspectMirrorStatus({
        realRoot,
        primaryPath,
        primaryExists: exists,
        primaryContents: readableContents,
        fileName,
      }),
    );
  }

  return {
    exists,
    contents,
    tooLarge,
    sizeBytes: NonNegativeInt.make(sizeBytes),
    updatedAt: updatedAt === null ? null : IsoDateTime.make(updatedAt),
    mirrors,
  };
}

export async function writeProjectInstructionsOnDisk(input: {
  readonly cwd: string;
  readonly contents: string;
  readonly preferCopyMirrors?: boolean;
}): Promise<ProjectReadInstructionsResult> {
  if (
    input.contents.length > PROJECT_INSTRUCTIONS_FILE_MAX_BYTES ||
    Buffer.byteLength(input.contents, "utf8") > PROJECT_INSTRUCTIONS_FILE_MAX_BYTES
  ) {
    throw new ProjectInstructionsError({
      cwd: input.cwd,
      message: `Project instructions exceed the ${PROJECT_INSTRUCTIONS_FILE_MAX_BYTES} byte limit.`,
    });
  }

  const realRoot = await NodeFSP.realpath(input.cwd).catch((cause) => {
    throw new ProjectInstructionsError({
      cwd: input.cwd,
      message: "Failed to resolve project workspace root.",
      cause,
    });
  });
  const primaryPath = NodePath.join(realRoot, PROJECT_INSTRUCTIONS_PRIMARY_FILE);
  const existingPrimary = await lstatOrNull(primaryPath);
  if (existingPrimary !== null && (existingPrimary.isSymbolicLink() || !existingPrimary.isFile())) {
    throw new ProjectInstructionsError({
      cwd: input.cwd,
      message: "Refusing to write through a symbolic link or non-file AGENTS.md entry.",
    });
  }

  const previousPrimaryContents =
    existingPrimary !== null && existingPrimary.size <= PROJECT_INSTRUCTIONS_FILE_MAX_BYTES
      ? await NodeFSP.readFile(primaryPath, "utf8").catch(() => null)
      : null;

  const isClearing = input.contents.trim().length === 0;
  const useCopyByDefault = input.preferCopyMirrors === true;

  if (isClearing) {
    for (const fileName of PROJECT_INSTRUCTIONS_MIRROR_FILES) {
      const mirrorPath = NodePath.join(realRoot, fileName);
      const mirrorStat = await lstatOrNull(mirrorPath);
      if (mirrorStat === null) continue;
      if (mirrorStat.isSymbolicLink()) {
        if (await isSymlinkTargetingPrimary(realRoot, mirrorPath, primaryPath)) {
          await NodeFSP.unlink(mirrorPath).catch(() => undefined);
        }
        continue;
      }
      if (
        mirrorStat.isFile() &&
        previousPrimaryContents !== null &&
        mirrorStat.size <= PROJECT_INSTRUCTIONS_FILE_MAX_BYTES
      ) {
        const mirrorContents = await NodeFSP.readFile(mirrorPath, "utf8").catch(() => null);
        if (mirrorContents === previousPrimaryContents) {
          await NodeFSP.unlink(mirrorPath).catch(() => undefined);
        }
      }
    }
    if (existingPrimary !== null) {
      await NodeFSP.unlink(primaryPath);
    }
    return readProjectInstructionsOnDisk(input.cwd);
  }

  await atomicWriteUtf8(primaryPath, input.contents);

  for (const fileName of PROJECT_INSTRUCTIONS_MIRROR_FILES) {
    const mirrorPath = NodePath.join(realRoot, fileName);
    const mirrorStat = await lstatOrNull(mirrorPath);
    if (mirrorStat === null) {
      if (useCopyByDefault) {
        await atomicWriteUtf8(mirrorPath, input.contents);
      } else {
        try {
          await NodeFSP.symlink(PROJECT_INSTRUCTIONS_PRIMARY_FILE, mirrorPath);
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code && SYMLINK_FALLBACK_CODES.has(code)) {
            await atomicWriteUtf8(mirrorPath, input.contents);
          } else if (code !== "EEXIST") {
            throw error;
          }
        }
      }
      continue;
    }
    if (mirrorStat.isSymbolicLink()) {
      // Already linked to AGENTS.md, or an independent user symlink — never overwrite.
      continue;
    }
    if (
      mirrorStat.isFile() &&
      previousPrimaryContents !== null &&
      mirrorStat.size <= PROJECT_INSTRUCTIONS_FILE_MAX_BYTES
    ) {
      const mirrorContents = await NodeFSP.readFile(mirrorPath, "utf8").catch(() => null);
      if (mirrorContents === previousPrimaryContents && mirrorContents !== input.contents) {
        await atomicWriteUtf8(mirrorPath, input.contents);
      }
    }
  }

  return readProjectInstructionsOnDisk(input.cwd);
}

export type { ProjectInstructionMirrorStatus };
