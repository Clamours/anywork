// @effect-diagnostics nodeBuiltinImport:off - resolves local executable status of the bundled `anywork-tunnel` Rust sidecar.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { RelayClientInstallProgressEvent } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HostProcess from "./HostProcess.ts";

export const ANYWORK_TUNNEL_VERSION = "1.0.0";
const ANYWORK_TUNNEL_PATH_ENV_NAME = "ANYWORK_IROH_TUNNEL_PATH";

export type RelayClientExecutableSource = "override" | "managed" | "path";

export type RelayClientStatus =
  | {
      readonly status: "available";
      readonly executablePath: string;
      readonly source: RelayClientExecutableSource;
      readonly version: string;
    }
  | {
      readonly status: "missing";
      readonly version: string;
    }
  | {
      readonly status: "unsupported";
      readonly platform: NodeJS.Platform;
      readonly arch: string;
      readonly version: string;
    };

export type AvailableRelayClient = Extract<RelayClientStatus, { readonly status: "available" }>;

export class RelayClientInstallError extends Schema.TaggedError<RelayClientInstallError>()(
  "RelayClientInstallError",
  {
    reason: Schema.Literals([
      "download_failed",
      "invalid_checksum",
      "install_locked",
      "managed_by_policy",
      "override_missing",
      "unsupported_platform",
      "validation_failed",
      "write_failed",
    ]),
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export interface IrohRelayClientOptions {
  readonly baseDir: string;
}

export class RelayClient extends Context.Service<
  RelayClient,
  {
    readonly resolve: Effect.Effect<RelayClientStatus>;
    readonly install: Effect.Effect<RelayClientStatus, RelayClientInstallError>;
    readonly installWithProgress: (
      onProgress: (event: RelayClientInstallProgressEvent) => Effect.Effect<void>,
    ) => Effect.Effect<RelayClientStatus, RelayClientInstallError>;
    readonly pruneManagedVersions: Effect.Effect<void>;
  }
>()("@t3tools/shared/relayClient") {}

function isExecutableFile(candidate: string, isWindows: boolean): boolean {
  try {
    const stat = NodeFS.statSync(candidate);
    if (!stat.isFile()) return false;
    if (!isWindows) {
      NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

export function resolveAnyworkTunnelCandidate(
  env: Readonly<Record<string, string | undefined>>,
  options?: {
    readonly isWindows?: boolean;
    readonly execPath?: string;
    readonly moduleDir?: string;
    readonly baseDir?: string;
  },
): { readonly executablePath: string; readonly source: RelayClientExecutableSource } | null {
  const isWindows = options?.isWindows ?? NodePath.sep === "\\";
  const binaryName = isWindows ? "anywork-tunnel.exe" : "anywork-tunnel";
  const explicit = env[ANYWORK_TUNNEL_PATH_ENV_NAME]?.trim();
  if (explicit) {
    return isExecutableFile(explicit, isWindows)
      ? { executablePath: explicit, source: "override" }
      : null;
  }

  const execDir = NodePath.dirname(options?.execPath ?? process.execPath);
  const moduleDir = options?.moduleDir ?? import.meta.dirname;
  const managedCandidates = [
    ...(options?.baseDir ? [NodePath.join(options.baseDir, "bin", binaryName)] : []),
    NodePath.join(execDir, "bin", binaryName),
    NodePath.join(execDir, "..", "Resources", "bin", binaryName),
    NodePath.resolve(moduleDir, "../../../infra/iroh-tunnel/target/release", binaryName),
    NodePath.resolve(moduleDir, "../../../infra/iroh-tunnel/target/debug", binaryName),
  ];
  for (const candidate of managedCandidates) {
    if (isExecutableFile(candidate, isWindows)) {
      return { executablePath: candidate, source: "managed" };
    }
  }

  const pathEnv = env.PATH ?? "";
  for (const dir of pathEnv.split(NodePath.delimiter)) {
    if (!dir) continue;
    const candidate = NodePath.join(dir, binaryName);
    if (isExecutableFile(candidate, isWindows)) {
      return { executablePath: candidate, source: "path" };
    }
  }
  return null;
}

/**
 * Resolves the bundled `anywork-tunnel` Iroh 1.0 sidecar binary without downloading
 * third-party `cloudflared` releases.
 */
const makeIrohRelayClient = Effect.fn("irohRelayClient.make")(function* (
  options: IrohRelayClientOptions,
) {
  const env = yield* HostProcess.Environment;

  const resolve = Effect.sync((): RelayClientStatus => {
    const found = resolveAnyworkTunnelCandidate(env, { baseDir: options.baseDir });
    if (!found) {
      return { status: "missing", version: ANYWORK_TUNNEL_VERSION };
    }
    return {
      status: "available",
      executablePath: found.executablePath,
      source: found.source,
      version: ANYWORK_TUNNEL_VERSION,
    };
  });

  const install = Effect.gen(function* () {
    const current = yield* resolve;
    if (current.status === "available") {
      return current;
    }
    const explicit = env[ANYWORK_TUNNEL_PATH_ENV_NAME]?.trim();
    if (explicit) {
      return yield* new RelayClientInstallError({
        reason: "override_missing",
        message: `${ANYWORK_TUNNEL_PATH_ENV_NAME} points to '${explicit}', which does not exist or is not executable.`,
      });
    }
    return yield* new RelayClientInstallError({
      reason: "unsupported_platform",
      message:
        "anywork-tunnel is bundled with AnyWork releases and is not downloaded automatically. Build infra/iroh-tunnel or set ANYWORK_IROH_TUNNEL_PATH.",
    });
  });

  return RelayClient.of({
    resolve,
    install,
    installWithProgress: Effect.fn("RelayClient.installWithProgress")(() => install),
    pruneManagedVersions: Effect.void,
  });
});

export const layerIrohSidecar = (options: IrohRelayClientOptions) =>
  Layer.effect(RelayClient, makeIrohRelayClient(options));
