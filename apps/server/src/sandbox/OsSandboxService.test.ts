// @effect-diagnostics-next-line nodeBuiltinImport:off -- Windows path resolution tests use node:path win32.
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientError } from "effect/http";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import { resolveChildProcessCommand, runBoundedProcess } from "../office/boundedProcess.ts";
import {
  OfficeRuntimeService,
  layerWithOptions as officeRuntimeLayerWithOptions,
  resolveLibreOfficeRootDir,
} from "../office/OfficeRuntimeService.ts";
import {
  ANYWORK_WINDOWS_SANDBOX_HELPER_ENV,
  OsSandboxService,
  type RunSandboxedInput,
  candidateWindowsCodexCliPaths,
  candidateWindowsSandboxHelperPaths,
  layerWithOptions as osSandboxLayerWithOptions,
} from "./OsSandboxService.ts";
import {
  buildBubblewrapArgs,
  buildCodexCliWindowsSandboxArgs,
  buildSeatbeltProfile,
  buildSrtSettings,
  buildWindowsReadOnlyAclGrantArgs,
  buildWindowsSandboxHelperPolicy,
} from "./sandboxPolicies.ts";

describe("OS sandbox policy generators", () => {
  it("generates macOS Seatbelt SBPL denying credentials, protecting readOnlyRoots, and blocking network", () => {
    const profile = buildSeatbeltProfile({
      cwd: "/Users/alice/decks",
      writableRoots: ["/Users/alice/decks/.anywork/tmp/office-preview"],
      readOnlyRoots: ["/Users/alice/.t3/runtimes/office", "/Applications/LibreOffice.app"],
      deniedReadPaths: ["/Users/alice/.ssh", "/Users/alice/.t3/userdata/secrets"],
      allowNetwork: false,
    });

    expect(profile).toContain("(version 1)");
    expect(profile).toContain("(deny default)");
    expect(profile).toContain("(allow file-read*)");
    expect(profile).toContain('(deny file-read* (subpath "/Users/alice/.ssh")');
    expect(profile).toContain('(subpath "/Users/alice/.t3/userdata/secrets")');
    expect(profile).toContain(
      '(allow file-write* (subpath "/Users/alice/decks/.anywork/tmp/office-preview") (subpath "/private/tmp") (subpath "/tmp"))',
    );
    expect(profile).toContain(
      '(deny file-write* (subpath "/Users/alice/.t3/runtimes/office") (subpath "/Applications/LibreOffice.app"))',
    );
    expect(profile).toContain(
      '(allow network-bind network-outbound network-inbound (subpath "/Users/alice/decks/.anywork/tmp/office-preview") (subpath "/private/tmp") (subpath "/tmp"))',
    );
    expect(profile).toContain("(deny network-outbound (remote ip))");
    expect(profile).toContain("(deny network-inbound (local ip))");

    // Read-only runs without writable roots should not open any writes or Unix socket rules.
    const roProfile = buildSeatbeltProfile({
      cwd: "/Users/alice/decks",
      writableRoots: [],
      readOnlyRoots: ["/Users/alice/.t3/runtimes/office"],
      deniedReadPaths: [],
      allowNetwork: false,
    });
    expect(roProfile).not.toContain("(allow network-bind");
    expect(roProfile).not.toContain('(subpath "/private/tmp")');
    expect(roProfile).toContain("(deny network-outbound (remote ip))");

    // In SBPL the last matching rule wins: readOnlyRoots write-deny must come AFTER writableRoots write-allow.
    expect(profile.indexOf("(deny file-write*")).toBeGreaterThan(
      profile.indexOf('(allow file-write* (subpath "/Users/alice/decks'),
    );
  });

  it("generates Linux bubblewrap args with offline netns, /tmp input re-bind, masked credentials, writable binds, and trailing ro-binds", () => {
    const argv = buildBubblewrapArgs({
      policy: {
        cwd: "/tmp/user-decks",
        writableRoots: ["/tmp/user-decks/.anywork/tmp"],
        readOnlyRoots: ["/home/alice/.t3/runtimes/office"],
        readOnlyInputPaths: ["/tmp/user-decks"],
        deniedReadPaths: ["/home/alice/.ssh", "/home/alice/.netrc"],
        allowNetwork: false,
      },
      existingDeniedReads: [
        { path: "/home/alice/.ssh", kind: "directory" },
        { path: "/home/alice/.netrc", kind: "file" },
      ],
      existingReadOnlyInputPaths: ["/tmp/user-decks"],
      existingWritableRoots: ["/tmp/user-decks/.anywork/tmp"],
      existingReadOnlyRoots: ["/home/alice/.t3/runtimes/office"],
      command: "/home/alice/.t3/runtimes/office/venv/bin/python",
      args: ["render_preview.py", "deck.pptx"],
    });

    expect(argv).toContain("--unshare-net");
    expect(argv).toContain("--die-with-parent");
    expect(argv.slice(0, 6)).toContain("--ro-bind");

    // Read-only workspace input under /tmp must be re-exposed AFTER --tmpfs /tmp and BEFORE masks/writable binds.
    const tmpfsTmpIdx = argv.indexOf("/tmp");
    const inputRebindIdx = argv.indexOf("/tmp/user-decks");
    const sshMaskIdx = argv.indexOf("/home/alice/.ssh");
    expect(argv[tmpfsTmpIdx - 1]).toBe("--tmpfs");
    expect(inputRebindIdx).toBeGreaterThan(tmpfsTmpIdx);
    expect(argv[inputRebindIdx - 1]).toBe("--ro-bind");
    expect(sshMaskIdx).toBeGreaterThan(inputRebindIdx);
    expect(argv[sshMaskIdx - 1]).toBe("--tmpfs");

    const netrcIdx = argv.indexOf("/home/alice/.netrc");
    expect(argv[netrcIdx - 2]).toBe("--ro-bind");
    expect(argv[netrcIdx - 1]).toBe("/dev/null");

    // Read-only runtime re-bind must appear AFTER writable --bind.
    const writableIdx = argv.indexOf("/tmp/user-decks/.anywork/tmp");
    const roRuntimeIdx = argv.indexOf("/home/alice/.t3/runtimes/office");
    expect(roRuntimeIdx).toBeGreaterThan(writableIdx);
    expect(argv[roRuntimeIdx - 1]).toBe("--ro-bind");
  });

  it("wraps Windows .cmd/.bat shims via cmd.exe while keeping .exe and POSIX commands direct", () => {
    expect(
      resolveChildProcessCommand(
        "C:\\Users\\alice\\AppData\\Roaming\\npm\\codex.cmd",
        ["sandbox", "windows", "--", "python.exe", "my file.py"],
        "win32",
        "C:\\Windows\\System32\\cmd.exe",
      ),
    ).toEqual({
      command: "C:\\Windows\\System32\\cmd.exe",
      args: [
        "/d",
        "/s",
        "/c",
        'C:\\Users\\alice\\AppData\\Roaming\\npm\\codex.cmd sandbox windows -- python.exe "my file.py"',
      ],
    });
    expect(resolveChildProcessCommand("C:\\Tools\\codex.exe", ["--version"], "win32")).toEqual({
      command: "C:\\Tools\\codex.exe",
      args: ["--version"],
    });
    expect(resolveChildProcessCommand("/usr/local/bin/srt", ["--version"], "darwin")).toEqual({
      command: "/usr/local/bin/srt",
      args: ["--version"],
    });
  });

  it("generates Anthropic srt settings JSON and Windows codex-windows-sandbox policies and RX ACL args", () => {
    const srt = buildSrtSettings({
      cwd: "/work",
      writableRoots: ["/work/.anywork/tmp"],
      readOnlyRoots: ["/home/alice/.t3/runtimes/office"],
      deniedReadPaths: ["/home/alice/.ssh"],
      allowNetwork: false,
    });
    expect(srt).toEqual({
      network: { allowedDomains: [], deniedDomains: [] },
      filesystem: {
        denyRead: ["/home/alice/.ssh"],
        allowWrite: ["/work/.anywork/tmp"],
        denyWrite: ["/home/alice/.t3/runtimes/office"],
      },
    });

    const winPolicy = buildWindowsSandboxHelperPolicy({
      cwd: "C:\\Users\\alice\\decks",
      writableRoots: ["C:\\Users\\alice\\decks\\.anywork\\tmp"],
      readOnlyRoots: ["C:\\Users\\alice\\.t3\\runtimes\\office", "C:\\Program Files\\LibreOffice"],
      deniedReadPaths: ["C:\\Users\\alice\\.ssh"],
      allowNetwork: false,
      windowsMode: "elevated",
    });
    expect(winPolicy.mode).toBe("elevated");
    expect(winPolicy.allowNetwork).toBe(false);
    expect(winPolicy.readOnlyRoots).toContain("C:\\Users\\alice\\.t3\\runtimes\\office");
    expect(winPolicy.readOnlyRoots).toContain("C:\\Program Files\\LibreOffice");

    const codexCliArgs = buildCodexCliWindowsSandboxArgs({
      policy: {
        cwd: "C:\\Users\\alice\\decks",
        writableRoots: ["C:\\Users\\alice\\decks\\.anywork\\tmp"],
        readOnlyRoots: ["C:\\Users\\alice\\.t3\\runtimes\\office"],
        deniedReadPaths: [],
        allowNetwork: false,
        windowsMode: "unelevated",
      },
      command: "C:\\Users\\alice\\.t3\\runtimes\\office\\venv\\Scripts\\python.exe",
      args: ["render_preview.py"],
    });
    expect(codexCliArgs.slice(0, 3)).toEqual(["sandbox", "windows", "--full-auto"]);
    expect(codexCliArgs).toContain('windows.sandbox="unelevated"');
    expect(codexCliArgs).toContain("sandbox_workspace_write.network_access=false");
    expect(
      codexCliArgs.some((arg) =>
        arg.startsWith('sandbox_workspace_write.writable_roots=["C:\\\\Users\\\\alice\\\\decks'),
      ),
    ).toBe(true);

    const aclArgs = buildWindowsReadOnlyAclGrantArgs({
      directory: "C:\\Users\\alice\\.t3\\runtimes\\office",
      principal: "CodexSandboxUsers",
    });
    expect(aclArgs).toEqual([
      "C:\\Users\\alice\\.t3\\runtimes\\office",
      "/grant",
      "CodexSandboxUsers:(OI)(CI)RX",
      "/T",
      "/C",
      "/Q",
    ]);

    const winPath = NodePath.win32 as unknown as Path.Path;
    expect(
      resolveLibreOfficeRootDir(
        "C:\\Program Files\\LibreOffice\\program\\soffice.com",
        "win32",
        winPath,
      ),
    ).toBe("C:\\Program Files\\LibreOffice");
    expect(
      candidateWindowsSandboxHelperPaths({
        env: { [ANYWORK_WINDOWS_SANDBOX_HELPER_ENV]: "D:\\bin\\custom-sandbox.exe" },
        sandboxRuntimeDir: "C:\\Users\\alice\\.t3\\runtimes\\sandbox",
        path: winPath,
      })[0],
    ).toBe("D:\\bin\\custom-sandbox.exe");
    expect(
      candidateWindowsCodexCliPaths({
        env: { APPDATA: "C:\\Users\\alice\\AppData\\Roaming" },
        hostHome: "C:\\Users\\alice",
        path: winPath,
      }),
    ).toContain("C:\\Users\\alice\\AppData\\Roaming\\npm\\codex.cmd");
  });
});

describe("OsSandboxService policy modes and OfficeRuntimeService integration", () => {
  it.effect("fails closed in required mode when no sandbox backend is available", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sandbox-req-" });
      const layer = osSandboxLayerWithOptions({
        policyMode: "required",
        probeOverride: {
          available: false,
          backend: "none",
          executablePath: null,
          windowsMode: null,
          unavailableReason: "Nested sandbox environment blocked sandbox-exec.",
        },
      }).pipe(Layer.provide(ServerConfig.layerTest(tmp, { prefix: "t3-sandbox-req-base-" })));

      const error = yield* Effect.gen(function* () {
        const sandbox = yield* OsSandboxService;
        return yield* Effect.flip(
          sandbox.runSandboxed({
            command: "echo",
            args: ["hello"],
            cwd: tmp,
            writableRoots: [],
            readOnlyRoots: [],
            timeout: Duration.seconds(5),
          }),
        );
      }).pipe(Effect.provide(layer));

      expect(error.code).toBe("sandbox_unavailable");
      expect(error.message).toContain("Nested sandbox");
      expect(error.installHint).toBeTruthy();
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "falls back cleanly in auto mode when sandbox is unavailable and reports sandboxBackend: none",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sandbox-auto-" });
        const layer = osSandboxLayerWithOptions({
          policyMode: "auto",
          probeOverride: {
            available: false,
            backend: "none",
            executablePath: null,
            windowsMode: null,
            unavailableReason: "Nested sandbox environment blocked sandbox-exec.",
          },
        }).pipe(Layer.provide(ServerConfig.layerTest(tmp, { prefix: "t3-sandbox-auto-base-" })));

        const result = yield* Effect.gen(function* () {
          const sandbox = yield* OsSandboxService;
          return yield* sandbox.runSandboxed({
            command: process.execPath,
            args: ["-e", "process.stdout.write('ok')"],
            cwd: tmp,
            writableRoots: [],
            readOnlyRoots: [],
            timeout: Duration.seconds(5),
          });
        }).pipe(Effect.provide(layer));

        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("ok");
        expect(result.sandboxBackend).toBe("none");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "wires OfficeRuntimeService.checkDocument through OsSandboxService with offline read-only runtime roots",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmp = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3-office-sandbox-wire-" }),
        );
        const workspace = path.join(tmp, "workspace");
        const baseDir = path.join(tmp, "base");
        yield* fs.makeDirectory(workspace, { recursive: true });
        yield* fs.writeFileString(path.join(workspace, "deck.pptx"), "dummy");

        // Pretend managed venv + manifest are already provisioned so checkDocument invokes OsSandboxService.
        const hostPlatform = yield* HostProcess.Platform;
        const runtimeDir = path.join(baseDir, "runtimes", "office");
        const venvPython =
          hostPlatform === "win32"
            ? path.join(runtimeDir, "venv", "Scripts", "python.exe")
            : path.join(runtimeDir, "venv", "bin", "python");
        yield* fs.makeDirectory(path.dirname(venvPython), { recursive: true });
        yield* fs.writeFileString(venvPython, "#!/bin/sh\n");
        yield* fs.writeFileString(
          path.join(runtimeDir, "runtime-manifest.json"),
          JSON.stringify({
            version: 1,
            scriptsVersion: "1.0.0",
            pythonVersion: "Python 3.12.0",
            packages: [
              "lxml",
              "defusedxml",
              "openpyxl",
              "pandas",
              "python-docx",
              "python-pptx",
              "Pillow",
              "pypdfium2",
              "pymupdf",
            ],
            updatedAt: "2026-11-30T00:00:00.000Z",
          }),
        );

        const captured: Array<RunSandboxedInput> = [];
        const mockSandbox = Layer.succeed(
          OsSandboxService,
          OsSandboxService.of({
            getStatus: (input) =>
              Effect.succeed({
                available: true,
                backend: "seatbelt",
                policyMode: "auto",
                enforcing: true,
                executablePath: "/usr/bin/sandbox-exec",
                windowsMode: null,
                readOnlyRoots: [...(input?.readOnlyRoots ?? [])],
                deniedReadPaths: [],
                unavailableReason: null,
                installHint: null,
              }),
            setup: (input) =>
              Effect.succeed({
                available: true,
                backend: "seatbelt",
                policyMode: "auto",
                enforcing: true,
                executablePath: "/usr/bin/sandbox-exec",
                windowsMode: null,
                readOnlyRoots: [...(input?.readOnlyRoots ?? [])],
                deniedReadPaths: [],
                unavailableReason: null,
                installHint: null,
              }),
            runSandboxed: (input) => {
              captured.push(input);
              return Effect.succeed({
                exitCode: 0,
                stdout: JSON.stringify({
                  format: "pptx",
                  valid: true,
                  errors: [],
                  warnings: [],
                  stats: { slides: 3 },
                }),
                stderr: "",
                sandboxBackend: "seatbelt" as const,
              });
            },
          }),
        );

        const runtimeLayer = officeRuntimeLayerWithOptions({
          personalProjectionRoots: [],
          uvCandidates: [],
          libreOfficeCandidates: [],
          remoteBaseUrl: null,
        }).pipe(
          Layer.provide(
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make((request) =>
                Effect.fail(
                  new HttpClientError.HttpClientError({
                    reason: new HttpClientError.TransportError({
                      request,
                      cause: new Error("offline test"),
                    }),
                  }),
                ),
              ),
            ),
          ),
          Layer.provide(mockSandbox),
          Layer.provide(ServerConfig.layerTest(workspace, baseDir)),
        );

        const { status, check } = yield* Effect.gen(function* () {
          const runtime = yield* OfficeRuntimeService;
          const statusResult = yield* runtime.getStatus();
          const checkResult = yield* runtime.checkDocument({
            workspaceRoot: workspace,
            documentPath: "deck.pptx",
          });
          return { status: statusResult, check: checkResult };
        }).pipe(Effect.provide(runtimeLayer));

        expect(status.sandbox.backend).toBe("seatbelt");
        expect(status.sandbox.enforcing).toBe(true);
        expect(status.sandbox.readOnlyRoots).toEqual([runtimeDir]);

        expect(check.valid).toBe(true);
        expect(check.sandboxBackend).toBe("seatbelt");
        expect(captured).toHaveLength(1);
        expect(captured[0]?.allowNetwork).toBe(false);
        expect(captured[0]?.writableRoots).toEqual([]);
        expect(captured[0]?.readOnlyRoots).toEqual([runtimeDir]);
        expect(captured[0]?.readOnlyInputPaths).toEqual([workspace]);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("bounds oversized process stdout instead of buffering unboundedly", () =>
    Effect.gen(function* () {
      const encoder = new TextEncoder();
      const bigChunk = encoder.encode("A".repeat(4096));
      const fakeSpawner = Layer.succeed(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make(() =>
          Effect.succeed(
            ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(42),
              exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
              isRunning: Effect.succeed(false),
              kill: () => Effect.void,
              unref: Effect.succeed(Effect.void),
              stdin: Sink.drain,
              stdout: Stream.fromIterable([bigChunk, bigChunk]),
              stderr: Stream.empty,
              all: Stream.empty,
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
            }),
          ),
        ),
      );
      const res = yield* runBoundedProcess({
        command: "fake",
        args: [],
        platform: "darwin",
        timeout: Duration.seconds(5),
        maxOutputBytes: 1024,
      }).pipe(Effect.provide(fakeSpawner));

      expect(res.exitCode).toBe(0);
      expect(res.stdoutTruncated).toBe(true);
      expect(Buffer.byteLength(res.stdout, "utf8")).toBe(1024);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("returns OfficeRuntimeError when Windows icacls ACL setup fails", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "t3-win-acl-" });
      const encoder = new TextEncoder();
      const failingSpawner = Layer.succeed(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make(() =>
          Effect.succeed(
            ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(99),
              exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(1332)),
              isRunning: Effect.succeed(false),
              kill: () => Effect.void,
              unref: Effect.succeed(Effect.void),
              stdin: Sink.drain,
              stdout: Stream.empty,
              stderr: Stream.fromIterable([
                encoder.encode(
                  "CodexSandboxUsers: No mapping between account names and security IDs was done.\n",
                ),
              ]),
              all: Stream.empty,
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
            }),
          ),
        ),
      );

      const sandboxLayer = osSandboxLayerWithOptions({
        policyMode: "auto",
        probeOverride: {
          available: true,
          backend: "codex-cli",
          executablePath: "C:\\Tools\\codex.exe",
          windowsMode: "elevated",
          unavailableReason: null,
        },
      }).pipe(
        Layer.provide(failingSpawner),
        Layer.provide(ServerConfig.layerTest(tmp, { prefix: "t3-win-acl-base-" })),
        Layer.provide(Layer.succeed(HostProcess.Platform, "win32")),
      );

      const err = yield* Effect.gen(function* () {
        const sandbox = yield* OsSandboxService;
        return yield* Effect.flip(sandbox.setup({ readOnlyRoots: [tmp] }));
      }).pipe(Effect.provide(sandboxLayer));

      expect(err.code).toBe("execution_failed");
      expect(err.message).toContain("No mapping between account names");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
