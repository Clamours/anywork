import { OfficeRuntimeError, type OfficeRuntimePlatform } from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

export const DEFAULT_MAX_PROCESS_OUTPUT_BYTES = 4 * 1024 * 1024;

const isOfficeRuntimeError = Schema.is(OfficeRuntimeError);

export interface ResolvedChildProcessCommand {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}

/**
 * Wraps Windows `.cmd`/`.bat` shims via `cmd.exe /d /s /c` so Node's hardened
 * `execFile`/`spawn` (CVE-2024-27980) never fails with `EINVAL`.
 */
export function resolveChildProcessCommand(
  command: string,
  args: ReadonlyArray<string>,
  platform: OfficeRuntimePlatform,
  comspec?: string,
): ResolvedChildProcessCommand {
  if (platform === "win32" && /\.(?:cmd|bat)$/i.test(command.trim())) {
    const cmdExe = comspec?.trim() || "cmd.exe";
    const quoteForCmd = (value: string) =>
      /[\s"&|<>^()]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
    const commandLine = [quoteForCmd(command), ...args.map(quoteForCmd)].join(" ");
    return {
      command: cmdExe,
      args: ["/d", "/s", "/c", commandLine],
    };
  }
  return { command, args };
}

interface BoundedAccumulator {
  readonly text: string;
  readonly bytes: number;
  readonly truncated: boolean;
}

const collectBoundedText = <E, R>(
  stream: Stream.Stream<Uint8Array, E, R>,
  maxBytes: number,
): Effect.Effect<BoundedAccumulator, E, R> =>
  stream.pipe(
    Stream.decodeText(),
    Stream.runFold(
      (): BoundedAccumulator => ({ text: "", bytes: 0, truncated: false }),
      (acc, chunk) => {
        if (acc.truncated) return acc;
        const chunkBytes = Buffer.byteLength(chunk, "utf8");
        if (acc.bytes + chunkBytes <= maxBytes) {
          return {
            text: acc.text + chunk,
            bytes: acc.bytes + chunkBytes,
            truncated: false,
          };
        }
        const remaining = Math.max(0, maxBytes - acc.bytes);
        const slice =
          remaining > 0 ? Buffer.from(chunk, "utf8").subarray(0, remaining).toString("utf8") : "";
        return {
          text: acc.text + slice,
          bytes: maxBytes,
          truncated: true,
        };
      },
    ),
  );

export interface RunBoundedProcessInput {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly platform: OfficeRuntimePlatform;
  readonly comspec?: string | undefined;
  readonly cwd?: string | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly timeout: Duration.Input;
  readonly maxOutputBytes?: number | undefined;
  readonly label?: string | undefined;
}

export interface RunBoundedProcessResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutTruncated: boolean;
  readonly stderrTruncated: boolean;
}

/**
 * Spawns a child process with concurrent bounded stdout/stderr draining,
 * Windows `.cmd`/`.bat` support, and scoped timeout cleanup.
 */
export const runBoundedProcess = Effect.fn("Office.runBoundedProcess")(function* (
  input: RunBoundedProcessInput,
): Effect.fn.Return<
  RunBoundedProcessResult,
  OfficeRuntimeError,
  ChildProcessSpawner.ChildProcessSpawner | Path.Path
> {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = yield* Path.Path;
  const maxBytes = Math.max(1024, input.maxOutputBytes ?? DEFAULT_MAX_PROCESS_OUTPUT_BYTES);
  const resolved = resolveChildProcessCommand(
    input.command,
    input.args,
    input.platform,
    input.comspec,
  );
  const displayName = input.label ?? path.basename(input.command);

  const cmd = ChildProcess.make(resolved.command, [...resolved.args], {
    ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
    ...(input.env !== undefined ? { env: input.env } : {}),
    extendEnv: true,
    stdout: "pipe",
    stderr: "pipe",
  });

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(cmd);
      const [stdoutAcc, stderrAcc] = yield* Effect.all(
        [collectBoundedText(handle.stdout, maxBytes), collectBoundedText(handle.stderr, maxBytes)],
        { concurrency: "unbounded" },
      );
      const exitCode = yield* handle.exitCode;
      return {
        exitCode: Number(exitCode),
        stdout: stdoutAcc.text,
        stderr: stderrAcc.text,
        stdoutTruncated: stdoutAcc.truncated,
        stderrTruncated: stderrAcc.truncated,
      };
    }),
  ).pipe(
    Effect.timeoutOrElse({
      duration: input.timeout,
      orElse: () =>
        Effect.fail(
          new OfficeRuntimeError({
            code: "timeout",
            message: `Command '${displayName}' timed out.`,
          }),
        ),
    }),
    Effect.mapError((cause) =>
      isOfficeRuntimeError(cause)
        ? cause
        : new OfficeRuntimeError({
            code: "execution_failed",
            message: `Failed to execute '${displayName}'.`,
            cause,
          }),
    ),
  );
});
