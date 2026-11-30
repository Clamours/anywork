export interface ExternalDirectoryGroup<T> {
  readonly key: string;
  readonly directoryPath: string;
  readonly name: string;
  readonly items: ReadonlyArray<{
    readonly item: T;
    readonly relativePath: string;
  }>;
}

const BROAD_USER_CONTAINERS = new Set([
  "desktop",
  "documents",
  "downloads",
  "coding",
  "code",
  "projects",
  "project",
  "workspace",
  "workspaces",
  "work",
  "repos",
  "repo",
  "src",
  "dev",
  "developer",
  "sites",
  "library",
  "pictures",
  "movies",
  "music",
]);

interface ParsedHostPath {
  readonly rootPrefix: string;
  readonly separator: "/" | "\\";
  readonly caseInsensitive: boolean;
  readonly segments: ReadonlyArray<string>;
}

function parseHostPath(rawPath: string): ParsedHostPath | null {
  const trimmed = rawPath.trim();
  if (!trimmed) return null;

  const windowsDrive = /^([a-zA-Z]:)(?:[\\/](.*))?$/.exec(trimmed);
  if (windowsDrive) {
    const drive = windowsDrive[1]!.toUpperCase();
    const rest = windowsDrive[2] ?? "";
    const segments = rest.split(/[\\/]+/).filter(Boolean);
    return {
      rootPrefix: `${drive}\\`,
      separator: "\\",
      caseInsensitive: true,
      segments,
    };
  }

  if (trimmed.startsWith("/")) {
    const segments = trimmed.split("/").filter(Boolean);
    return {
      rootPrefix: "/",
      separator: "/",
      caseInsensitive: false,
      segments,
    };
  }

  return null;
}

function formatDirectoryPath(
  rootPrefix: string,
  separator: "/" | "\\",
  segments: ReadonlyArray<string>,
): string {
  if (segments.length === 0) return rootPrefix;
  return `${rootPrefix}${segments.join(separator)}`;
}

function isBroadContainerDirectory(
  parsed: Pick<ParsedHostPath, "rootPrefix" | "separator">,
  dirSegments: ReadonlyArray<string>,
): boolean {
  if (dirSegments.length === 0) return true;
  if (parsed.separator === "\\") {
    const first = dirSegments[0]!.toLowerCase();
    if (first === "users") {
      if (dirSegments.length <= 2) return true;
      if (dirSegments.length === 3 && BROAD_USER_CONTAINERS.has(dirSegments[2]!.toLowerCase())) {
        return true;
      }
    }
    return false;
  }

  if (dirSegments.length === 1) return true;
  const first = dirSegments[0]!.toLowerCase();
  if (first === "users" || first === "home" || first === "volumes") {
    if (dirSegments.length <= 2) return true;
    if (
      (first === "users" || first === "home") &&
      dirSegments.length === 3 &&
      BROAD_USER_CONTAINERS.has(dirSegments[2]!.toLowerCase())
    ) {
      return true;
    }
  }
  return false;
}

function bucketDirectorySegments(
  parsed: ParsedHostPath,
  dirSegments: ReadonlyArray<string>,
): ReadonlyArray<string> {
  for (let len = 1; len <= dirSegments.length; len += 1) {
    const prefix = dirSegments.slice(0, len);
    if (!isBroadContainerDirectory(parsed, prefix)) {
      return prefix;
    }
  }
  return dirSegments;
}

function longestCommonPrefix(
  segmentLists: ReadonlyArray<ReadonlyArray<string>>,
  caseInsensitive: boolean,
): ReadonlyArray<string> {
  if (segmentLists.length === 0) return [];
  let common = segmentLists[0]!;
  for (let i = 1; i < segmentLists.length; i += 1) {
    const current = segmentLists[i]!;
    const maxLen = Math.min(common.length, current.length);
    let shared = 0;
    while (shared < maxLen) {
      const left = common[shared]!;
      const right = current[shared]!;
      const matches = caseInsensitive ? left.toLowerCase() === right.toLowerCase() : left === right;
      if (!matches) break;
      shared += 1;
    }
    common = common.slice(0, shared);
    if (common.length === 0) break;
  }
  return common;
}

function directoryKey(
  rootPrefix: string,
  segments: ReadonlyArray<string>,
  caseInsensitive: boolean,
): string {
  const joined = `${rootPrefix}${segments.join("/")}`;
  return caseInsensitive ? joined.toLowerCase() : joined;
}

export function groupExternalFilePaths<T extends { readonly localPath: string }>(
  items: ReadonlyArray<T>,
): ReadonlyArray<ExternalDirectoryGroup<T>> {
  interface MutableBucket {
    readonly key: string;
    readonly rootPrefix: string;
    readonly separator: "/" | "\\";
    readonly caseInsensitive: boolean;
    readonly entries: Array<{
      readonly item: T;
      readonly fullSegments: ReadonlyArray<string>;
      readonly dirSegments: ReadonlyArray<string>;
    }>;
  }

  const buckets = new Map<string, MutableBucket>();
  const bucketOrder: Array<MutableBucket> = [];

  for (const item of items) {
    const parsed = parseHostPath(item.localPath);
    if (!parsed || parsed.segments.length === 0) continue;

    const dirSegments = parsed.segments.slice(0, -1);
    const bucketSegments = bucketDirectorySegments(parsed, dirSegments);
    const key = directoryKey(parsed.rootPrefix, bucketSegments, parsed.caseInsensitive);

    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        key,
        rootPrefix: parsed.rootPrefix,
        separator: parsed.separator,
        caseInsensitive: parsed.caseInsensitive,
        entries: [],
      };
      buckets.set(key, bucket);
      bucketOrder.push(bucket);
    }

    bucket.entries.push({
      item,
      fullSegments: parsed.segments,
      dirSegments,
    });
  }

  return bucketOrder.map((bucket) => {
    const commonDir = longestCommonPrefix(
      bucket.entries.map((entry) => entry.dirSegments),
      bucket.caseInsensitive,
    );
    const directoryPath = formatDirectoryPath(bucket.rootPrefix, bucket.separator, commonDir);
    const name = commonDir.at(-1) ?? bucket.rootPrefix;
    return {
      key: directoryKey(bucket.rootPrefix, commonDir, bucket.caseInsensitive),
      directoryPath,
      name,
      items: bucket.entries.map((entry) => ({
        item: entry.item,
        relativePath: entry.fullSegments.slice(commonDir.length).join("/"),
      })),
    };
  });
}
