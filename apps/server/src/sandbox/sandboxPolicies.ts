import type { OfficeRuntimePlatform, OfficeRuntimeWindowsSandboxMode } from "@t3tools/contracts";
import type * as Path from "effect/Path";

export interface SandboxExecutionPolicy {
  readonly cwd: string;
  readonly writableRoots: ReadonlyArray<string>;
  readonly readOnlyRoots: ReadonlyArray<string>;
  /**
   * Additional read-only input paths (such as the workspace root or input file) that must stay
   * visible inside Linux bubblewrap even if they reside under `/tmp` (which `--tmpfs /tmp` masks).
   */
  readonly readOnlyInputPaths?: ReadonlyArray<string> | undefined;
  readonly deniedReadPaths: ReadonlyArray<string>;
  readonly allowNetwork: boolean;
  readonly windowsMode?: OfficeRuntimeWindowsSandboxMode | undefined;
}

export interface DeniedReadEntry {
  readonly path: string;
  readonly kind: "file" | "directory";
}

export function defaultDeniedReadPaths(input: {
  readonly hostHome: string;
  readonly stateDir: string;
  readonly dbPath: string;
  readonly path: Path.Path;
}): ReadonlyArray<string> {
  const { hostHome, stateDir, dbPath, path } = input;
  const homeEntries = [
    ".ssh",
    ".aws",
    ".gnupg",
    ".kube",
    ".docker",
    ".npmrc",
    ".pypirc",
    ".git-credentials",
    ".netrc",
  ].map((entry) => path.join(hostHome, entry));
  return [...homeEntries, path.join(stateDir, "secrets"), dbPath, `${dbPath}-wal`, `${dbPath}-shm`];
}

function escapeSbplString(value: string): string {
  if (/[\0\r\n]/.test(value)) {
    throw new Error("Sandbox policy path must not contain NUL or newline characters.");
  }
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function dedupeStrings(values: ReadonlyArray<string>): ReadonlyArray<string> {
  const seen = new Set<string>();
  const out: Array<string> = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/**
 * Generates a strict macOS Seatbelt (SBPL) profile.
 * In SBPL the last matching rule wins, so credential read denies follow `(allow file-read*)`
 * and `readOnlyRoots` write denies follow `writableRoots` write allows.
 */
export function buildSeatbeltProfile(policy: SandboxExecutionPolicy): string {
  const lines: Array<string> = [
    "(version 1)",
    "(deny default)",
    "(allow process-exec process-fork process-info* signal sysctl-read mach-lookup ipc-posix-shm* pseudo-tty)",
    "(allow file-read*)",
  ];

  const deniedReads = dedupeStrings(policy.deniedReadPaths);
  if (deniedReads.length > 0) {
    const clauses = deniedReads
      .map((entry) => {
        const escaped = escapeSbplString(entry);
        return `(subpath "${escaped}") (literal "${escaped}")`;
      })
      .join(" ");
    lines.push(`(deny file-read* ${clauses})`);
  }

  lines.push(
    '(allow file-write* (literal "/dev/null") (literal "/dev/zero") (literal "/dev/dtracehelper"))',
  );

  const writableRoots = dedupeStrings(policy.writableRoots);
  if (writableRoots.length > 0) {
    // Align with Codex's macOS workspace-write policy: allow /private/tmp & /tmp alongside
    // explicit writableRoots so tools like LibreOffice (hardcoded /private/tmp/OSL_PIPE_*)
    // work reliably while readOnlyRoots write-denies below still take precedence.
    const writeTargets = dedupeStrings([...writableRoots, "/private/tmp", "/tmp"]);
    const clauses = writeTargets.map((entry) => `(subpath "${escapeSbplString(entry)}")`).join(" ");
    lines.push(`(allow file-write* ${clauses})`);
  }

  const readOnlyRoots = dedupeStrings(policy.readOnlyRoots);
  if (readOnlyRoots.length > 0) {
    const clauses = readOnlyRoots
      .map((entry) => `(subpath "${escapeSbplString(entry)}")`)
      .join(" ");
    lines.push(`(deny file-write* ${clauses})`);
  }

  if (policy.allowNetwork) {
    lines.push("(allow network*)");
  } else {
    // Allow Unix-domain socket IPC inside writable scratch roots and /private/tmp
    // (required by LibreOffice's hardcoded /private/tmp/OSL_PIPE_* single-instance IPC)
    // while explicitly denying all IP networking.
    if (writableRoots.length > 0) {
      const socketTargets = dedupeStrings([...writableRoots, "/private/tmp", "/tmp"]);
      const clauses = socketTargets
        .map((entry) => `(subpath "${escapeSbplString(entry)}")`)
        .join(" ");
      lines.push(`(allow network-bind network-outbound network-inbound ${clauses})`);
    }
    lines.push("(deny network-outbound (remote ip))");
    lines.push("(deny network-inbound (local ip))");
  }

  return `${lines.join("\n")}\n`;
}

/**
 * Builds Linux bubblewrap (`bwrap`) argv enforcing read-only root, masked credential
 * paths, explicit writable roots, re-pinned read-only runtime roots, and offline network.
 */
export function buildBubblewrapArgs(input: {
  readonly policy: SandboxExecutionPolicy;
  readonly existingDeniedReads: ReadonlyArray<DeniedReadEntry>;
  readonly existingReadOnlyInputPaths?: ReadonlyArray<string> | undefined;
  readonly existingWritableRoots: ReadonlyArray<string>;
  readonly existingReadOnlyRoots: ReadonlyArray<string>;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}): ReadonlyArray<string> {
  const bwrapArgs: Array<string> = [
    "--die-with-parent",
    "--new-session",
    ...(input.policy.allowNetwork ? [] : ["--unshare-net"]),
    "--ro-bind",
    "/",
    "/",
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--tmpfs",
    "/tmp",
  ];

  // Re-expose read-only input paths (e.g. a workspace or document under `/tmp`) BEFORE
  // masking credentials and mounting writable scratch directories.
  for (const inputPath of dedupeStrings(input.existingReadOnlyInputPaths ?? [])) {
    bwrapArgs.push("--ro-bind", inputPath, inputPath);
  }

  for (const denied of input.existingDeniedReads) {
    if (denied.kind === "directory") {
      bwrapArgs.push("--tmpfs", denied.path);
    } else {
      bwrapArgs.push("--ro-bind", "/dev/null", denied.path);
    }
  }

  for (const root of dedupeStrings(input.existingWritableRoots)) {
    bwrapArgs.push("--bind", root, root);
  }

  // Re-bind read-only runtime roots AFTER writableRoots so runtimes can never be mutated.
  for (const root of dedupeStrings(input.existingReadOnlyRoots)) {
    bwrapArgs.push("--ro-bind", root, root);
  }

  bwrapArgs.push("--chdir", input.policy.cwd, "--", input.command, ...input.args);
  return bwrapArgs;
}

/**
 * Builds `@anthropic-ai/sandbox-runtime` (`srt --settings <file>`) JSON settings.
 */
export function buildSrtSettings(policy: SandboxExecutionPolicy): {
  readonly network: {
    readonly allowedDomains: ReadonlyArray<string>;
    readonly deniedDomains: ReadonlyArray<string>;
  };
  readonly filesystem: {
    readonly denyRead: ReadonlyArray<string>;
    readonly allowWrite: ReadonlyArray<string>;
    readonly denyWrite: ReadonlyArray<string>;
  };
} {
  return {
    network: {
      allowedDomains: policy.allowNetwork ? ["*"] : [],
      deniedDomains: [],
    },
    filesystem: {
      denyRead: dedupeStrings(policy.deniedReadPaths),
      allowWrite: dedupeStrings(policy.writableRoots),
      denyWrite: dedupeStrings(policy.readOnlyRoots),
    },
  };
}

/**
 * Builds the JSON policy payload for a dedicated `codex-windows-sandbox` helper binary.
 */
export function buildWindowsSandboxHelperPolicy(policy: SandboxExecutionPolicy): {
  readonly version: 1;
  readonly mode: OfficeRuntimeWindowsSandboxMode;
  readonly cwd: string;
  readonly allowNetwork: boolean;
  readonly writableRoots: ReadonlyArray<string>;
  readonly readOnlyRoots: ReadonlyArray<string>;
  readonly deniedReadPaths: ReadonlyArray<string>;
} {
  return {
    version: 1,
    mode: policy.windowsMode ?? "elevated",
    cwd: policy.cwd,
    allowNetwork: policy.allowNetwork,
    writableRoots: dedupeStrings(policy.writableRoots),
    readOnlyRoots: dedupeStrings(policy.readOnlyRoots),
    deniedReadPaths: dedupeStrings(policy.deniedReadPaths),
  };
}

function escapeTomlString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/**
 * Builds argv for OpenAI's official `codex.exe sandbox windows` CLI runner.
 */
export function buildCodexCliWindowsSandboxArgs(input: {
  readonly policy: SandboxExecutionPolicy;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}): ReadonlyArray<string> {
  const mode = input.policy.windowsMode ?? "elevated";
  const writableLiteral = `[${dedupeStrings(input.policy.writableRoots)
    .map((root) => `"${escapeTomlString(root)}"`)
    .join(",")}]`;
  return [
    "sandbox",
    "windows",
    "--full-auto",
    "-c",
    `windows.sandbox="${mode}"`,
    "-c",
    `sandbox_workspace_write.network_access=${input.policy.allowNetwork ? "true" : "false"}`,
    "-c",
    `sandbox_workspace_write.writable_roots=${writableLiteral}`,
    "--",
    input.command,
    ...input.args,
  ];
}

/**
 * Builds non-destructive Windows `icacls` arguments granting ONLY Read+Execute (`RX`)
 * inheritance on managed read-only runtime directories (`<baseDir>\\runtimes\\office`
 * and LibreOffice) to Codex Windows sandbox principals.
 */
export function buildWindowsReadOnlyAclGrantArgs(input: {
  readonly directory: string;
  readonly principal: string;
}): ReadonlyArray<string> {
  return [input.directory, "/grant", `${input.principal}:(OI)(CI)RX`, "/T", "/C", "/Q"];
}

export function sandboxInstallHintForPlatform(platform: OfficeRuntimePlatform): string {
  switch (platform) {
    case "darwin":
      return "macOS Seatbelt (/usr/bin/sandbox-exec) is built into macOS; optional @anthropic-ai/sandbox-runtime CLI: npm install -g @anthropic-ai/sandbox-runtime";
    case "linux":
      return "sudo apt-get install -y bubblewrap (or npm install -g @anthropic-ai/sandbox-runtime)";
    case "win32":
      return "Install OpenAI Codex CLI (npm install -g @openai/codex) or place the codex-windows-sandbox helper at <baseDir>\\runtimes\\sandbox\\anywork-windows-sandbox.exe, then run sandbox setup.";
    default:
      return "OS sandboxing is supported on macOS, Linux, and Windows.";
  }
}
