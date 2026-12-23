// @effect-diagnostics nodeBuiltinImport:off -- Windows path behavior, SHA-256 fixture digests, and real python3 fixture check.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it } from "@effect/vitest";
import {
  OFFICE_RUNTIME_ARCHIVE_TOP_DIR,
  officeRuntimeRemoteArchiveName,
  resolveOfficeRuntimeRemoteTarget,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import * as OsSandboxService from "../sandbox/OsSandboxService.ts";
import {
  ANYWORK_LIBREOFFICE_PATH_ENV,
  ANYWORK_UV_PATH_ENV,
  OfficeRuntimeService,
  bundledStandalonePythonRelPaths,
  candidateLibreOfficeExecutablePaths,
  candidateTarExecutablePaths,
  candidateUvExecutablePaths,
  layerWithOptions,
  managedVenvPythonPath,
  normalizeRemoteBaseUrl,
  parseSha256Digest,
} from "./OfficeRuntimeService.ts";

const unreachableHttpClientLayer = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.fail(
      new HttpClientError.HttpClientError({
        reason: new HttpClientError.TransportError({
          request,
          cause: new Error("Unexpected network request in offline OfficeRuntimeService test"),
        }),
      }),
    ),
  ),
);
import {
  OOXML_TOOL_SCRIPT,
  OOXML_TOOL_SCRIPT_NAME,
  RENDER_PREVIEW_SCRIPT,
  RENDER_PREVIEW_SCRIPT_NAME,
} from "./scripts.ts";

describe("OfficeRuntimeService path resolution", () => {
  it("resolves Windows candidates preferring soffice.com and Scripts\\python.exe", () => {
    const winPath = NodePath.win32 as unknown as Path.Path;
    const loCandidates = candidateLibreOfficeExecutablePaths({
      platform: "win32",
      env: {
        ProgramFiles: "C:\\Program Files",
        "ProgramFiles(x86)": "C:\\Program Files (x86)",
        LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local",
        PATH: "C:\\Tools\\LibreOffice\\program;C:\\Windows\\System32",
      },
      runtimeDir: "C:\\Users\\alice\\.t3\\runtimes\\office",
      path: winPath,
    });
    expect(loCandidates[0]).toBe(
      "C:\\Users\\alice\\.t3\\runtimes\\office\\libreoffice\\program\\soffice.com",
    );
    expect(loCandidates).toContain("C:\\Program Files\\LibreOffice\\program\\soffice.com");
    expect(loCandidates).toContain("C:\\Tools\\LibreOffice\\program\\soffice.com");
    expect(loCandidates.every((entry) => entry.toLowerCase().endsWith("soffice.com"))).toBe(true);

    const uvCandidates = candidateUvExecutablePaths({
      platform: "win32",
      env: {
        [ANYWORK_UV_PATH_ENV]: "D:\\custom\\uv.exe",
        USERPROFILE: "C:\\Users\\alice",
        LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local",
      },
      hostHome: "C:\\Users\\alice",
      runtimeDir: "C:\\Users\\alice\\.t3\\runtimes\\office",
      path: winPath,
    });
    expect(uvCandidates[0]).toBe("D:\\custom\\uv.exe");
    expect(uvCandidates).toContain("C:\\Users\\alice\\.local\\bin\\uv.exe");
    expect(managedVenvPythonPath("C:\\rt\\venv", "win32", winPath)).toBe(
      "C:\\rt\\venv\\Scripts\\python.exe",
    );
    expect(bundledStandalonePythonRelPaths("win32")[0]).toBe("python.exe");
    expect(
      candidateTarExecutablePaths({
        platform: "win32",
        env: { SystemRoot: "C:\\Windows" },
        path: winPath,
      }),
    ).toEqual(["C:\\Windows\\System32\\tar.exe"]);
  });

  it("honors ANYWORK_LIBREOFFICE_PATH override on POSIX", () => {
    const posixPath = NodePath.posix as unknown as Path.Path;
    const candidates = candidateLibreOfficeExecutablePaths({
      platform: "darwin",
      env: { [ANYWORK_LIBREOFFICE_PATH_ENV]: "/opt/custom/soffice" },
      runtimeDir: "/Users/alice/.t3/runtimes/office",
      path: posixPath,
    });
    expect(candidates[0]).toBe("/opt/custom/soffice");
    expect(candidates).toContain("/Applications/LibreOffice.app/Contents/MacOS/soffice");
    expect(managedVenvPythonPath("/rt/venv", "darwin", posixPath)).toBe("/rt/venv/bin/python");

    expect(normalizeRemoteBaseUrl("https://assets.anywork.im/office-runtime/")).toBe(
      "https://assets.anywork.im/office-runtime",
    );
    expect(normalizeRemoteBaseUrl("http://127.0.0.1:8787/office-runtime/")).toBe(
      "http://127.0.0.1:8787/office-runtime",
    );
    expect(normalizeRemoteBaseUrl("http://example.com/office-runtime")).toBeNull();
    expect(normalizeRemoteBaseUrl("off")).toBeNull();
    expect(normalizeRemoteBaseUrl("")).toBeNull();
    expect(parseSha256Digest(`${"A".repeat(64)}  office-runtime.tar.gz\n`)).toBe("a".repeat(64));
    expect(parseSha256Digest("not-a-hash")).toBeNull();
    expect(resolveOfficeRuntimeRemoteTarget("darwin", "arm64")).toBe("darwin-arm64");
    expect(resolveOfficeRuntimeRemoteTarget("win32", "x64")).toBe("win32-x64");
    expect(resolveOfficeRuntimeRemoteTarget("linux", "riscv64")).toBeNull();
  });
});

describe("OfficeRuntimeService lifecycle, skills, and containment", () => {
  it.effect(
    "projects bundled Office skills to ~/.claude and ~/.agents only without overwriting user-owned skills and removes cleanly",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "t3-office-skills-" });
        const claudeRoot = path.join(tmp, ".claude", "skills");
        const agentsRoot = path.join(tmp, ".agents", "skills");
        const codexRoot = path.join(tmp, ".codex", "skills");

        // Pre-create a user-authored office-pptx skill without T3's ownership marker.
        const userOwnedPptx = path.join(claudeRoot, "office-pptx");
        yield* fs.makeDirectory(userOwnedPptx, { recursive: true });
        yield* fs.writeFileString(path.join(userOwnedPptx, "SKILL.md"), "# My custom PPTX skill\n");

        const serviceLayer = layerWithOptions({
          uvCandidates: [],
          libreOfficeCandidates: [],
          bundledArchivePath: null,
          remoteBaseUrl: null,
        }).pipe(
          Layer.provide(unreachableHttpClientLayer),
          Layer.provide(Layer.succeed(HostProcess.HomeDirectory, tmp)),
          Layer.provide(OsSandboxService.layerWithOptions({ policyMode: "off" })),
          Layer.provideMerge(ServerConfig.layerTest(tmp, { prefix: "t3-office-skills-base-" })),
        );

        yield* Effect.gen(function* () {
          const runtime = yield* OfficeRuntimeService;
          const before = yield* runtime.getStatus();
          expect(before.overallState).toBe("needs_setup");
          expect(before.skills.installed).toBe(false);

          const installed = yield* runtime.installSkills();
          expect(installed.skills.installed).toBe(true);
          expect(installed.skills.skippedUserOwned).toEqual([userOwnedPptx]);
          expect(
            installed.skills.projectedPaths.every(
              (projected) => !projected.startsWith(`${codexRoot}${path.sep}`),
            ),
          ).toBe(true);

          // User-authored skill must remain completely untouched.
          const preserved = yield* fs.readFileString(path.join(userOwnedPptx, "SKILL.md"));
          expect(preserved).toBe("# My custom PPTX skill\n");

          // Managed projections exist in agentsRoot (and non-custom claudeRoot) only, never codexRoot.
          for (const slug of ["office-pptx", "office-docx", "office-xlsx", "office-pdf"]) {
            expect(yield* fs.exists(path.join(agentsRoot, slug, "SKILL.md"))).toBe(true);
            expect(yield* fs.exists(path.join(codexRoot, slug))).toBe(false);
          }

          // Respect disabledBundledSkills from plugins/registry.json when syncing and inspecting status.
          const serverConfig = yield* ServerConfig.ServerConfig;
          yield* fs.makeDirectory(path.join(serverConfig.stateDir, "plugins"), { recursive: true });
          yield* fs.writeFileString(
            path.join(serverConfig.stateDir, "plugins", "registry.json"),
            JSON.stringify({
              version: 1,
              packages: [],
              disabledPersonalSkills: [],
              disabledBundledSkills: ["office-pptx"],
            }),
          );
          const afterDisableSync = yield* runtime.installSkills();
          expect(afterDisableSync.skills.installed).toBe(true);
          expect(yield* fs.exists(path.join(agentsRoot, "office-pptx"))).toBe(false);
          expect(
            yield* fs.exists(
              path.join(serverConfig.stateDir, "office-skills", "office-pptx", "SKILL.md"),
            ),
          ).toBe(true);
          expect(yield* fs.exists(path.join(userOwnedPptx, "SKILL.md"))).toBe(true);

          // Reverse state: removeSkills deletes managed projections while keeping user-owned skill.
          const removed = yield* runtime.removeSkills();
          expect(removed.skills.installed).toBe(false);
          expect(yield* fs.exists(path.join(agentsRoot, "office-pptx"))).toBe(false);
          expect(yield* fs.exists(path.join(claudeRoot, "office-docx"))).toBe(false);
          expect(yield* fs.exists(path.join(userOwnedPptx, "SKILL.md"))).toBe(true);
        }).pipe(Effect.provide(serviceLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("returns actionable uv_not_found error when uv is unavailable", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "t3-office-nouv-" });
      const serviceLayer = layerWithOptions({
        personalProjectionRoots: [],
        uvCandidates: [],
        libreOfficeCandidates: [],
        bundledArchivePath: null,
        remoteBaseUrl: null,
      }).pipe(
        Layer.provide(unreachableHttpClientLayer),
        Layer.provide(OsSandboxService.layerWithOptions({ policyMode: "off" })),
        Layer.provide(ServerConfig.layerTest(tmp, { prefix: "t3-office-nouv-base-" })),
      );

      const error = yield* Effect.gen(function* () {
        const runtime = yield* OfficeRuntimeService;
        return yield* Effect.flip(runtime.prepare());
      }).pipe(Effect.provide(serviceLayer));

      expect(error.code).toBe("uv_not_found");
      expect(error.installHint).toBeTruthy();
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "rejects workspace path traversal and symlink escapes in checkDocument and renderDocumentPreview",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "t3-office-bounds-" });
        const workspace = path.join(tmp, "workspace");
        const outside = path.join(tmp, "outside.pptx");
        yield* fs.makeDirectory(workspace, { recursive: true });
        yield* fs.writeFileString(outside, "not-a-zip");
        yield* fs.symlink(outside, path.join(workspace, "escaped.pptx"));

        const serviceLayer = layerWithOptions({
          personalProjectionRoots: [],
          uvCandidates: [],
          libreOfficeCandidates: [],
          remoteBaseUrl: null,
        }).pipe(
          Layer.provide(unreachableHttpClientLayer),
          Layer.provide(OsSandboxService.layerWithOptions({ policyMode: "off" })),
          Layer.provide(ServerConfig.layerTest(workspace, { prefix: "t3-office-bounds-base-" })),
        );

        yield* Effect.gen(function* () {
          const runtime = yield* OfficeRuntimeService;
          const traversalErr = yield* Effect.flip(
            runtime.checkDocument({ workspaceRoot: workspace, documentPath: "../outside.pptx" }),
          );
          expect(traversalErr.code).toBe("path_out_of_bounds");

          const insideDoc = path.join(workspace, "inside.pptx");
          yield* fs.writeFileString(insideDoc, "stub");
          const originalTraversalErr = yield* Effect.flip(
            runtime.checkDocument({
              workspaceRoot: workspace,
              documentPath: "inside.pptx",
              originalPath: "../outside.pptx",
            }),
          );
          expect(originalTraversalErr.code).toBe("path_out_of_bounds");

          const symlinkErr = yield* Effect.flip(
            runtime.renderDocumentPreview({
              workspaceRoot: workspace,
              documentPath: "escaped.pptx",
            }),
          );
          expect(symlinkErr.code).toBe("path_out_of_bounds");
        }).pipe(Effect.provide(serviceLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "keeps python.ready true across script version bumps and provisions uv with isolated copy env",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const hostPlatform = yield* HostProcess.Platform;
        const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "t3-office-decouple-" });
        const baseDir = path.join(tmp, "base");
        const runtimeDir = path.join(baseDir, "runtimes", "office");
        const venvPython =
          hostPlatform === "win32"
            ? path.join(runtimeDir, "venv", "Scripts", "python.exe")
            : path.join(runtimeDir, "venv", "bin", "python");
        const fakeUv = path.join(tmp, hostPlatform === "win32" ? "uv.exe" : "uv");
        yield* fs.writeFileString(fakeUv, "stub");

        const spawnedCommands: Array<{
          readonly command: string;
          readonly args: ReadonlyArray<string>;
          readonly env: Readonly<Record<string, string | undefined>> | undefined;
        }> = [];
        const encoder = new TextEncoder();
        const mockSpawner = Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make((command) => {
            const std = command as ChildProcess.StandardCommand;
            const stringArgs = std.args.map((arg) => String(arg));
            const stringEnv: Record<string, string | undefined> = {};
            if (std.options.env) {
              for (const [k, v] of Object.entries(std.options.env)) {
                stringEnv[k] = typeof v === "string" ? v : undefined;
              }
            }
            spawnedCommands.push({
              command: std.command,
              args: stringArgs,
              env: stringEnv,
            });
            return Effect.gen(function* () {
              // Simulate `uv venv` creating the venv python binary.
              if (stringArgs[0] === "venv") {
                yield* fs.makeDirectory(path.dirname(venvPython), { recursive: true });
                yield* fs.writeFileString(venvPython, "#!/bin/sh\n");
              }
              return ChildProcessSpawner.makeHandle({
                pid: ChildProcessSpawner.ProcessId(77),
                exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
                isRunning: Effect.succeed(false),
                kill: () => Effect.void,
                unref: Effect.succeed(Effect.void),
                stdin: Sink.drain,
                stdout: Stream.fromIterable([encoder.encode("uv 0.13.4\n")]),
                stderr: Stream.empty,
                all: Stream.empty,
                getInputFd: () => Sink.drain,
                getOutputFd: () => Stream.empty,
              });
            });
          }),
        );

        const serviceLayer = layerWithOptions({
          personalProjectionRoots: [],
          uvCandidates: [fakeUv],
          libreOfficeCandidates: [],
          bundledArchivePath: null,
          remoteBaseUrl: null,
        }).pipe(
          Layer.provide(unreachableHttpClientLayer),
          Layer.provide(mockSpawner),
          Layer.provide(OsSandboxService.layerWithOptions({ policyMode: "off" })),
          Layer.provide(ServerConfig.layerTest(tmp, baseDir)),
        );

        yield* Effect.gen(function* () {
          const runtime = yield* OfficeRuntimeService;
          const prepared = yield* runtime.prepare({ installSkills: false });
          expect(prepared.python.ready).toBe(true);

          const venvCall = spawnedCommands.find((c) => c.args[0] === "venv");
          expect(venvCall?.env?.UV_CACHE_DIR).toBe(path.join(runtimeDir, "uv-cache"));
          expect(venvCall?.env?.UV_PYTHON_INSTALL_DIR).toBe(path.join(runtimeDir, "uv-python"));
          expect(venvCall?.env?.UV_LINK_MODE).toBe("copy");
          expect(venvCall?.env?.UV_PYTHON_PREFERENCE).toBe("managed");

          const pipInstallCall = spawnedCommands.find(
            (c) => c.args[0] === "pip" && c.args[1] === "install",
          );
          expect(pipInstallCall?.args).toContain("pymupdf>=1.25,<2");
          expect(prepared.python.installedPackages).toContain("pymupdf");

          // Simulate an older manifest scriptsVersion: venv must stay ready (no forced rebuild).
          const manifestPath = path.join(runtimeDir, "runtime-manifest.json");
          const currentManifest = JSON.parse(yield* fs.readFileString(manifestPath)) as Record<
            string,
            unknown
          >;
          yield* fs.writeFileString(
            manifestPath,
            JSON.stringify({ ...currentManifest, scriptsVersion: "0.9.0" }, null, 2),
          );

          const statusAfterScriptBump = yield* runtime.getStatus();
          expect(statusAfterScriptBump.python.ready).toBe(true);

          const runtimeEnv = yield* runtime.getRuntimeEnvironment();
          expect(runtimeEnv.ANYWORK_OFFICE_PYTHON).toBe(venvPython);
          expect(runtimeEnv.ANYWORK_OFFICE_SCRIPTS_DIR).toBe(path.join(runtimeDir, "scripts"));

          // Verify renderDocumentPreview exposes pdfPath/pdfRelativePath, omits dead SAL_FONTPATH_PRIVATE,
          // and isolates XDG_CONFIG_HOME/XDG_CACHE_HOME + normalizes macOS TMPDIR to /private/tmp.
          const workspace = path.join(tmp, "workspace");
          const docFile = path.join(workspace, "report.docx");
          yield* fs.makeDirectory(workspace, { recursive: true });
          yield* fs.writeFileString(docFile, "stub-docx");
          const fakeSoffice = path.join(tmp, hostPlatform === "win32" ? "soffice.com" : "soffice");
          yield* fs.writeFileString(fakeSoffice, "stub");
          const realWorkspace = yield* fs.realPath(workspace);
          const sandboxCalls: Array<{
            readonly env: Readonly<Record<string, string>> | undefined;
            readonly readOnlyRoots: ReadonlyArray<string>;
          }> = [];
          const mockSandbox = Layer.mock(OsSandboxService.OsSandboxService)({
            runSandboxed: (sandboxInput) => {
              sandboxCalls.push({
                env: sandboxInput.env,
                readOnlyRoots: sandboxInput.readOnlyRoots,
              });
              const outIdx = sandboxInput.args.indexOf("--output-dir");
              const outDir = outIdx >= 0 ? sandboxInput.args[outIdx + 1]! : realWorkspace;
              const pdfPath = path.join(outDir, "report.pdf");
              const pngPath = path.join(outDir, "page-001.png");
              return Effect.succeed({
                exitCode: 0,
                stdout: JSON.stringify({
                  input: path.join(realWorkspace, "report.docx"),
                  pdfPath,
                  pageCount: 1,
                  renderedPages: [{ pageNumber: 1, path: pngPath, width: 800, height: 1100 }],
                  montagePath: null,
                  libreOfficeUsed: true,
                  warnings: [],
                }),
                stderr: "",
                sandboxBackend: "seatbelt",
              });
            },
          });
          const previewLayer = layerWithOptions({
            personalProjectionRoots: [],
            uvCandidates: [fakeUv],
            libreOfficeCandidates: [fakeSoffice],
            bundledArchivePath: null,
            remoteBaseUrl: null,
          }).pipe(
            Layer.provide(unreachableHttpClientLayer),
            Layer.provide(mockSpawner),
            Layer.provide(mockSandbox),
            Layer.provide(ServerConfig.layerTest(tmp, baseDir)),
          );
          const preview = yield* Effect.gen(function* () {
            const previewRuntime = yield* OfficeRuntimeService;
            return yield* previewRuntime.renderDocumentPreview({
              workspaceRoot: workspace,
              documentPath: "report.docx",
            });
          }).pipe(Effect.provide(previewLayer));

          expect(preview.pdfPath).toContain("report.pdf");
          expect(preview.pdfRelativePath).toMatch(
            /^\.anywork\/tmp\/office-preview\/.*\/report\.pdf$/,
          );
          expect(sandboxCalls).toHaveLength(1);
          expect(sandboxCalls[0]?.env?.SAL_FONTPATH_PRIVATE).toBeUndefined();
          expect(sandboxCalls[0]?.env?.XDG_CONFIG_HOME).toContain("xdg_config");
          expect(sandboxCalls[0]?.env?.XDG_CACHE_HOME).toContain("xdg_cache");
          if (hostPlatform === "darwin") {
            expect(sandboxCalls[0]?.env?.TMPDIR).toBe("/private/tmp");
          }
        }).pipe(Effect.provide(serviceLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "auto-provisions bundled archive on startup without uv, respects repeat-startup fast path, upgrades on hash change, and rejects corrupted sidecars",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const hostPlatform = yield* HostProcess.Platform;
        const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "t3-office-bundled-" });
        const baseDir = path.join(tmp, "base");
        const agentsRoot = path.join(tmp, ".agents", "skills");

        const createBundledArchive = (versionLabel: string, archiveName: string) =>
          Effect.gen(function* () {
            const stageRoot = path.join(tmp, `stage-${archiveName}`);
            const topDir = path.join(stageRoot, OFFICE_RUNTIME_ARCHIVE_TOP_DIR);
            const pythonRel = hostPlatform === "win32" ? "python.exe" : "bin/python3";
            const pythonFile = path.join(topDir, pythonRel);
            yield* fs.makeDirectory(path.dirname(pythonFile), { recursive: true });
            const stub =
              hostPlatform === "win32"
                ? `@echo off\r\necho Python ${versionLabel}\r\n`
                : `#!/bin/sh\necho "Python ${versionLabel}"\n`;
            yield* fs.writeFileString(pythonFile, stub);
            if (hostPlatform !== "win32") {
              yield* fs.chmod(pythonFile, 0o755);
            }
            const archivePath = path.join(tmp, `${archiveName}.tar.gz`);
            const tarCandidates = candidateTarExecutablePaths({
              platform: hostPlatform === "win32" ? "win32" : "darwin",
              env: process.env,
              path,
            });
            let tarCommand = "tar";
            for (const candidate of tarCandidates) {
              if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) {
                tarCommand = candidate;
                break;
              }
            }
            yield* Effect.scoped(
              Effect.gen(function* () {
                const handle = yield* spawner.spawn(
                  ChildProcess.make(
                    tarCommand,
                    ["-czf", archivePath, "-C", stageRoot, OFFICE_RUNTIME_ARCHIVE_TOP_DIR],
                    { stdout: "pipe", stderr: "pipe" },
                  ),
                );
                const code = Number(yield* handle.exitCode);
                assert.strictEqual(code, 0);
              }),
            );
            const bytes = yield* fs.readFile(archivePath);
            const sha256 = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
            yield* fs.writeFileString(`${archivePath}.sha256`, `${sha256}\n`);
            return { archivePath, sha256 };
          });

        const v1 = yield* createBundledArchive("3.12.10", "office-v1");
        const v2 = yield* createBundledArchive("3.12.15", "office-v2");

        const makeLayer = (archivePath: string) =>
          layerWithOptions({
            personalProjectionRoots: [agentsRoot],
            uvCandidates: [],
            libreOfficeCandidates: [],
            bundledArchivePath: archivePath,
            remoteBaseUrl: null,
          }).pipe(
            Layer.provide(unreachableHttpClientLayer),
            Layer.provide(OsSandboxService.layerWithOptions({ policyMode: "off" })),
            Layer.provide(ServerConfig.layerTest(tmp, baseDir)),
          );

        // 1. First startup silently extracts bundled archive without uv and installs skills.
        yield* Effect.gen(function* () {
          const runtime = yield* OfficeRuntimeService;
          const before = yield* runtime.getStatus();
          expect(before.python.ready).toBe(false);
          expect(before.python.bundledAvailable).toBe(true);
          expect(before.python.provisioning).toBe(false);

          yield* runtime.ensureBundledRuntimeOnStartup();

          const after = yield* runtime.getStatus();
          expect(after.python.ready).toBe(true);
          expect(after.python.source).toBe("bundled");
          expect(after.python.bundledAvailable).toBe(true);
          expect(after.python.provisioning).toBe(false);
          expect(after.python.pythonPath).toContain(v1.sha256.slice(0, 16));
          if (hostPlatform !== "win32") {
            expect(after.python.version).toBe("Python 3.12.10");
          }
          expect(after.skills.installed).toBe(true);

          const env = yield* runtime.getRuntimeEnvironment();
          expect(env.ANYWORK_OFFICE_PYTHON).toBe(after.python.pythonPath);

          // 2. When scripts version bumps on repeat startup, already-installed managed skills refresh automatically.
          const scriptsVersionMarker = path.join(
            baseDir,
            "runtimes",
            "office",
            "scripts",
            ".scripts-version",
          );
          const projectedDocxSkill = path.join(agentsRoot, "office-docx", "SKILL.md");
          yield* fs.writeFileString(scriptsVersionMarker, "0.0.1\n");
          yield* fs.writeFileString(projectedDocxSkill, "# stale skill\n");
          yield* runtime.ensureBundledRuntimeOnStartup();
          const refreshedSkill = yield* fs.readFileString(projectedDocxSkill);
          expect(refreshedSkill).toContain("# Word (.docx) Workflow");

          // 3. Removing skills must stay removed across repeat startups even if scripts refresh.
          yield* runtime.removeSkills();
          yield* fs.writeFileString(scriptsVersionMarker, "0.0.1\n");
          yield* runtime.ensureBundledRuntimeOnStartup();
          const afterRepeat = yield* runtime.getStatus();
          expect(afterRepeat.python.ready).toBe(true);
          expect(afterRepeat.skills.installed).toBe(false);
        }).pipe(Effect.provide(makeLayer(v1.archivePath)));

        // 3. App upgrade with a newer bundled archive hash extracts v2 and prunes v1 bundle dir.
        yield* Effect.gen(function* () {
          const runtime = yield* OfficeRuntimeService;
          yield* runtime.ensureBundledRuntimeOnStartup();
          const upgraded = yield* runtime.getStatus();
          expect(upgraded.python.ready).toBe(true);
          expect(upgraded.python.source).toBe("bundled");
          expect(upgraded.python.pythonPath).toContain(v2.sha256.slice(0, 16));
          if (hostPlatform !== "win32") {
            expect(upgraded.python.version).toBe("Python 3.12.15");
          }
          const bundlesDir = path.join(baseDir, "runtimes", "office", "bundles");
          const bundleEntries = yield* fs.readDirectory(bundlesDir);
          expect(bundleEntries).toEqual([v2.sha256.slice(0, 16)]);
        }).pipe(Effect.provide(makeLayer(v2.archivePath)));

        // 4. Corrupted SHA-256 sidecar is rejected cleanly.
        yield* fs.writeFileString(`${v2.archivePath}.sha256`, `${"0".repeat(64)}\n`);
        const mismatchErr = yield* Effect.gen(function* () {
          const runtime = yield* OfficeRuntimeService;
          return yield* Effect.flip(runtime.prepare({ force: true, installSkills: false }));
        }).pipe(Effect.provide(makeLayer(v2.archivePath)));
        expect(mismatchErr.code).toBe("execution_failed");
        expect(mismatchErr.message).toContain("SHA-256 mismatch");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "bootstraps Office skills on startup without downloading, then downloads and verifies the R2 archive on demand with tamper rejection and uv fallback",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const hostPlatform = yield* HostProcess.Platform;
        const hostArch = yield* HostProcess.Architecture;
        const remoteTarget = resolveOfficeRuntimeRemoteTarget(hostPlatform, hostArch);
        if (remoteTarget === null) return;

        const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "t3-office-r2-" });
        const baseDir = path.join(tmp, "base");
        const agentsRoot = path.join(tmp, ".agents", "skills");

        // Build a minimal real .tar.gz archive for the current host platform.
        const stageRoot = path.join(tmp, "stage-r2");
        const topDir = path.join(stageRoot, OFFICE_RUNTIME_ARCHIVE_TOP_DIR);
        const pythonRel = hostPlatform === "win32" ? "python.exe" : "bin/python3";
        const pythonFile = path.join(topDir, pythonRel);
        yield* fs.makeDirectory(path.dirname(pythonFile), { recursive: true });
        const stub =
          hostPlatform === "win32"
            ? "@echo off\r\necho Python 3.12.14\r\n"
            : '#!/bin/sh\necho "Python 3.12.14"\n';
        yield* fs.writeFileString(pythonFile, stub);
        if (hostPlatform !== "win32") {
          yield* fs.chmod(pythonFile, 0o755);
        }
        const archivePath = path.join(tmp, "remote-office.tar.gz");
        const tarCandidates = candidateTarExecutablePaths({
          platform: hostPlatform === "win32" ? "win32" : "darwin",
          env: process.env,
          path,
        });
        let tarCommand = "tar";
        for (const candidate of tarCandidates) {
          if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) {
            tarCommand = candidate;
            break;
          }
        }
        yield* Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* spawner.spawn(
              ChildProcess.make(
                tarCommand,
                ["-czf", archivePath, "-C", stageRoot, OFFICE_RUNTIME_ARCHIVE_TOP_DIR],
                { stdout: "pipe", stderr: "pipe" },
              ),
            );
            assert.strictEqual(Number(yield* handle.exitCode), 0);
          }),
        );
        const archiveBytes = yield* fs.readFile(archivePath);
        const archiveSha256 = NodeCrypto.createHash("sha256").update(archiveBytes).digest("hex");
        const archiveFileName = officeRuntimeRemoteArchiveName(remoteTarget);
        const remoteBaseUrl = "https://assets.anywork.im/office-runtime";
        const expectedArchiveUrl = `${remoteBaseUrl}/1.0.0/${archiveFileName}`;
        const expectedHashUrl = `${expectedArchiveUrl}.sha256`;

        const requestedUrls: Array<string> = [];
        let mode: "ok" | "corrupt" | "not_found" = "ok";
        const mockHttpLayer = Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) => {
            requestedUrls.push(request.url);
            if (mode === "not_found") {
              return Effect.succeed(
                HttpClientResponse.fromWeb(request, new Response("Not Found", { status: 404 })),
              );
            }
            if (request.url === expectedHashUrl) {
              return Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  new Response(`${archiveSha256}  ${archiveFileName}\n`, { status: 200 }),
                ),
              );
            }
            if (request.url === expectedArchiveUrl) {
              const body =
                mode === "corrupt"
                  ? new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0xde, 0xad])
                  : archiveBytes;
              return Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  new Response(body, {
                    status: 200,
                    headers: { "content-length": String(body.byteLength) },
                  }),
                ),
              );
            }
            return Effect.succeed(
              HttpClientResponse.fromWeb(request, new Response("Not Found", { status: 404 })),
            );
          }),
        );

        const makeRemoteLayer = (overrides?: {
          readonly pinnedSha256ByTarget?: Partial<Record<typeof remoteTarget, string>>;
          readonly uvCandidates?: ReadonlyArray<string>;
        }) =>
          layerWithOptions({
            personalProjectionRoots: [agentsRoot],
            uvCandidates: overrides?.uvCandidates ?? [],
            libreOfficeCandidates: [],
            bundledArchivePath: null,
            remoteBaseUrl,
            remoteVersion: "1.0.0",
            remoteRetryAttempts: 0,
            remoteRetryDelay: Duration.zero,
            ...(overrides?.pinnedSha256ByTarget
              ? { pinnedSha256ByTarget: overrides.pinnedSha256ByTarget }
              : {}),
          }).pipe(
            Layer.provide(mockHttpLayer),
            Layer.provide(OsSandboxService.layerWithOptions({ policyMode: "off" })),
            Layer.provide(ServerConfig.layerTest(tmp, baseDir)),
          );

        // 1. Startup without local bundle makes 0 network calls but installs bundled Office skills.
        yield* Effect.gen(function* () {
          const runtime = yield* OfficeRuntimeService;
          yield* runtime.ensureBundledRuntimeOnStartup();
          expect(requestedUrls).toEqual([]);

          const status = yield* runtime.getStatus();
          expect(status.python.ready).toBe(false);
          expect(status.python.bundledAvailable).toBe(false);
          expect(status.python.remoteAvailable).toBe(true);
          expect(status.python.downloadProgress).toBeNull();
          expect(status.skills.installed).toBe(true);

          const docxSkill = yield* fs.readFileString(
            path.join(agentsRoot, "office-docx", "SKILL.md"),
          );
          expect(docxSkill).toContain("office_runtime_prepare");

          // 2. First on-demand prepare() fetches sidecar + archive, verifies SHA-256, extracts,
          // cleans up temp downloads, and refreshes installed skills with the concrete pythonPath.
          const prepared = yield* runtime.prepare({ installSkills: false });
          expect(prepared.python.ready).toBe(true);
          expect(prepared.python.source).toBe("remote");
          expect(prepared.python.pythonPath).toContain(archiveSha256.slice(0, 16));
          expect(prepared.python.downloadProgress).toBeNull();
          expect(requestedUrls).toEqual([expectedHashUrl, expectedArchiveUrl]);

          const refreshedDocxSkill = yield* fs.readFileString(
            path.join(agentsRoot, "office-docx", "SKILL.md"),
          );
          expect(refreshedDocxSkill).toContain(prepared.python.pythonPath!);

          const bundleEntries = yield* fs.readDirectory(
            path.join(baseDir, "runtimes", "office", "bundles"),
          );
          expect(bundleEntries).toEqual([archiveSha256.slice(0, 16)]);

          // 3. Repeat prepare() hits the fast path without any network requests.
          requestedUrls.length = 0;
          const cached = yield* runtime.prepare({ installSkills: false });
          expect(cached.python.ready).toBe(true);
          expect(requestedUrls).toEqual([]);

          // 4. Removing skills persists across repeat startups in remote mode.
          yield* runtime.removeSkills();
          yield* runtime.ensureBundledRuntimeOnStartup();
          const afterRemove = yield* runtime.getStatus();
          expect(afterRemove.skills.installed).toBe(false);
        }).pipe(Effect.provide(makeRemoteLayer()));

        // 5. Pinned SHA-256 skips the sidecar request and rejects tampered bytes strictly.
        requestedUrls.length = 0;
        mode = "corrupt";
        const tamperErr = yield* Effect.gen(function* () {
          const runtime = yield* OfficeRuntimeService;
          return yield* Effect.flip(runtime.prepare({ force: true, installSkills: false }));
        }).pipe(
          Effect.provide(
            makeRemoteLayer({ pinnedSha256ByTarget: { [remoteTarget]: archiveSha256 } }),
          ),
        );
        expect(tamperErr.code).toBe("execution_failed");
        expect(tamperErr.message).toContain("SHA-256 mismatch");
        expect(requestedUrls).toEqual([expectedArchiveUrl]);

        // 6. Unavailable R2 asset returns actionable download_failed with uv install hint when uv is absent,
        // and falls back to local uv when uv is available (unlike SHA-256 tamper failures).
        mode = "not_found";
        const notFoundErr = yield* Effect.gen(function* () {
          const runtime = yield* OfficeRuntimeService;
          return yield* Effect.flip(runtime.prepare({ force: true, installSkills: false }));
        }).pipe(Effect.provide(makeRemoteLayer()));
        expect(notFoundErr.code).toBe("download_failed");
        expect(notFoundErr.installHint).toBeTruthy();

        const fallbackBaseDir = path.join(tmp, "fallback-base");
        const fallbackVenvPython = managedVenvPythonPath(
          path.join(fallbackBaseDir, "runtimes", "office", "venv"),
          hostPlatform === "win32" ? "win32" : "darwin",
          path,
        );
        const fakeUv = path.join(tmp, hostPlatform === "win32" ? "uv-fb.exe" : "uv-fb");
        yield* fs.writeFileString(fakeUv, "stub");
        const encoder = new TextEncoder();
        const fallbackSpawner = Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make((command) => {
            const std = command as ChildProcess.StandardCommand;
            const stringArgs = std.args.map((arg) => String(arg));
            return Effect.gen(function* () {
              if (stringArgs[0] === "venv") {
                yield* fs.makeDirectory(path.dirname(fallbackVenvPython), { recursive: true });
                yield* fs.writeFileString(fallbackVenvPython, "#!/bin/sh\n");
              }
              return ChildProcessSpawner.makeHandle({
                pid: ChildProcessSpawner.ProcessId(88),
                exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
                isRunning: Effect.succeed(false),
                kill: () => Effect.void,
                unref: Effect.succeed(Effect.void),
                stdin: Sink.drain,
                stdout: Stream.fromIterable([encoder.encode("uv 0.13.4\n")]),
                stderr: Stream.empty,
                all: Stream.empty,
                getInputFd: () => Sink.drain,
                getOutputFd: () => Stream.empty,
              });
            });
          }),
        );
        const fallbackLayer = layerWithOptions({
          personalProjectionRoots: [],
          uvCandidates: [fakeUv],
          libreOfficeCandidates: [],
          bundledArchivePath: null,
          remoteBaseUrl,
          remoteVersion: "1.0.0",
          remoteRetryAttempts: 0,
          remoteRetryDelay: Duration.zero,
        }).pipe(
          Layer.provide(mockHttpLayer),
          Layer.provide(fallbackSpawner),
          Layer.provide(OsSandboxService.layerWithOptions({ policyMode: "off" })),
          Layer.provide(ServerConfig.layerTest(tmp, fallbackBaseDir)),
        );
        const uvFallback = yield* Effect.gen(function* () {
          const runtime = yield* OfficeRuntimeService;
          return yield* runtime.prepare({ installSkills: false });
        }).pipe(Effect.provide(fallbackLayer));
        expect(uvFallback.python.ready).toBe(true);
        expect(uvFallback.python.source).toBe("uv");
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("Embedded Python Office scripts", () => {
  it.live(
    "compiles cleanly and executes unpack, merge-runs, add-slide, clean, validate, pack, and slide-text",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "t3-ooxml-script-" });
        const ooxmlPath = path.join(tmp, OOXML_TOOL_SCRIPT_NAME);
        const renderPath = path.join(tmp, RENDER_PREVIEW_SCRIPT_NAME);
        yield* fs.writeFileString(ooxmlPath, OOXML_TOOL_SCRIPT);
        yield* fs.writeFileString(renderPath, RENDER_PREVIEW_SCRIPT);

        const runPy = (args: ReadonlyArray<string>) =>
          Effect.scoped(
            Effect.gen(function* () {
              const handle = yield* spawner.spawn(
                ChildProcess.make("python3", [...args], { stdout: "pipe", stderr: "pipe" }),
              );
              const [stdout, stderr] = yield* Effect.all(
                [
                  handle.stdout.pipe(
                    Stream.decodeText(),
                    Stream.runFold(
                      () => "",
                      (a, b) => a + b,
                    ),
                  ),
                  handle.stderr.pipe(
                    Stream.decodeText(),
                    Stream.runFold(
                      () => "",
                      (a, b) => a + b,
                    ),
                  ),
                ],
                { concurrency: "unbounded" },
              );
              const code = Number(yield* handle.exitCode);
              return { code, stdout, stderr };
            }),
          );

        // 1. Verify syntax of both scripts.
        const compileCheck = yield* runPy(["-m", "py_compile", ooxmlPath, renderPath]);
        assert.strictEqual(compileCheck.code, 0, compileCheck.stderr);

        // 2. Create a minimal valid PPTX archive with fragmented runs, a notesSlide, and unused media.
        const fixturePptx = path.join(tmp, "fixture.pptx");
        const createFixture = yield* runPy([
          "-c",
          `
import zipfile, sys
with zipfile.ZipFile(sys.argv[1], "w") as zf:
    zf.writestr("[Content_Types].xml", '''<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
  <Override PartName="/ppt/notesSlides/notesSlide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>
</Types>''')
    zf.writestr("_rels/.rels", '''<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>''')
    zf.writestr("ppt/presentation.xml", '''<?xml version="1.0" encoding="UTF-8"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
</p:presentation>''')
    zf.writestr("ppt/_rels/presentation.xml.rels", '''<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
</Relationships>''')
    zf.writestr("ppt/slides/slide1.xml", '''<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody><a:p>
    <a:r><a:rPr lang="en-US"/><a:t>Hello </a:t></a:r>
    <a:r><a:rPr lang="en-US"/><a:t>World</a:t></a:r>
  </a:p></p:txBody></p:sp></p:spTree></p:cSld>
</p:sld>''')
    zf.writestr("ppt/slides/_rels/slide1.xml.rels", '''<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
</Relationships>''')
    zf.writestr("ppt/notesSlides/notesSlide1.xml", '''<?xml version="1.0" encoding="UTF-8"?>
<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Speaker note 1</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
</p:notes>''')
    zf.writestr("ppt/media/orphan.png", b"PNG")
`,
          fixturePptx,
        ]);
        assert.strictEqual(createFixture.code, 0, createFixture.stderr);

        const unpacked = path.join(tmp, "unpacked");
        const unpackRes = yield* runPy([ooxmlPath, "unpack", fixturePptx, unpacked]);
        assert.strictEqual(unpackRes.code, 0, unpackRes.stderr);

        const mergeRes = yield* runPy([ooxmlPath, "merge-runs", unpacked]);
        assert.strictEqual(mergeRes.code, 0, mergeRes.stderr);
        expect(JSON.parse(mergeRes.stdout).runsMerged).toBe(1);

        const addRes = yield* runPy([
          ooxmlPath,
          "add-slide",
          unpacked,
          "slide1.xml",
          "--after",
          "slide1.xml",
        ]);
        assert.strictEqual(addRes.code, 0, addRes.stderr);
        expect(JSON.parse(addRes.stdout).newSlide).toBe("ppt/slides/slide2.xml");

        const cleanRes = yield* runPy([ooxmlPath, "clean", unpacked]);
        assert.strictEqual(cleanRes.code, 0, cleanRes.stderr);
        expect(JSON.parse(cleanRes.stdout).removedFiles).toContain("ppt/media/orphan.png");

        const outPptx = path.join(tmp, "rebuilt.pptx");
        const packRes = yield* runPy([ooxmlPath, "pack", unpacked, outPptx]);
        assert.strictEqual(packRes.code, 0, packRes.stderr);
        expect(JSON.parse(packRes.stdout).valid).toBe(true);

        const validateRes = yield* runPy([ooxmlPath, "validate", outPptx, "--strict"]);
        assert.strictEqual(validateRes.code, 0, validateRes.stderr);
        const valJson = JSON.parse(validateRes.stdout);
        expect(valJson.valid).toBe(true);
        expect(valJson.stats.slides).toBe(2);

        const textRes = yield* runPy([ooxmlPath, "slide-text", outPptx]);
        assert.strictEqual(textRes.code, 0, textRes.stderr);
        const textJson = JSON.parse(textRes.stdout);
        expect(textJson.slideCount).toBe(2);
        expect(textJson.slides[0].lines).toEqual(["Hello World"]);
        expect(textJson.slides[0].notes).toEqual(["Speaker note 1"]);
        // Duplicated slide must NOT alias slide1's notesSlide!
        expect(textJson.slides[1].notes).toEqual([]);

        // Verify PDF inspection helpers, XML control-char stripping, backslash ZIP repair,
        // border extraction, --outdir/--pdf-only/--detail/--output flags, and soffice env resolution.
        const helperCheck = yield* runPy([
          "-c",
          `
import importlib.util, json, os, pathlib, shutil, sys, tempfile, zipfile
spec1 = importlib.util.spec_from_file_location("ooxml_tool", sys.argv[1])
mod1 = importlib.util.module_from_spec(spec1)
spec1.loader.exec_module(mod1)
spec2 = importlib.util.spec_from_file_location("render_preview", sys.argv[2])
mod2 = importlib.util.module_from_spec(spec2)
spec2.loader.exec_module(mod2)

assert mod1.strip_xml_control_chars("ok\\x00\\x0b\\x0c\\t\\n\\rtext") == "ok\\t\\n\\rtext"
assert mod1.parse_pdf_page_spec("1,3-4", 5, 10) == [1, 3, 4]
assert mod1.parse_pdf_page_spec(None, 2, 10) == [1, 2]

# Test border extraction merges horizontal and vertical rules from both lines and thin rects.
class Pt:
    def __init__(self, x, y):
        self.x, self.y = x, y
class Rect:
    def __init__(self, x0, y0, x1, y1):
        self.x0, self.y0, self.x1, self.y1 = x0, y0, x1, y1
        self.width = x1 - x0
        self.height = y1 - y0
h_lines, v_lines = mod1.extract_page_borders([
    {"items": [("l", Pt(72.0, 100.0), Pt(250.0, 100.0)), ("l", Pt(250.5, 100.2), Pt(520.0, 100.1))]},
    {"items": [("re", Rect(72.0, 100.0, 72.8, 300.0))]},
])
assert len(h_lines) == 1 and h_lines[0][0] == 100.0 and h_lines[0][2] == 520.0
assert len(v_lines) == 1 and v_lines[0][0] == 72.0 and v_lines[0][2] == 300.0

# Test Windows backslash ZIP member normalization in render_preview.py.
with tempfile.TemporaryDirectory() as td:
    td_path = pathlib.Path(td)
    bad_docx = td_path / "win_slashes.docx"
    with zipfile.ZipFile(bad_docx, "w") as zf:
        zf.writestr("[Content_Types].xml", "<Types/>")
        zf.writestr("_rels\\\\.rels", "<Relationships/>")
        zf.writestr("word\\\\document.xml", "<w:document/>")
    repaired_path, cleanup_dir = mod2.make_renderable_ooxml_copy(bad_docx)
    assert cleanup_dir is not None and repaired_path != bad_docx
    with zipfile.ZipFile(repaired_path, "r") as zf:
        names = set(zf.namelist())
    assert "word/document.xml" in names and "_rels/.rels" in names
    assert all("\\\\" not in n for n in names)
    shutil.rmtree(cleanup_dir, ignore_errors=True)

    good_docx = td_path / "posix.docx"
    with zipfile.ZipFile(good_docx, "w") as zf:
        zf.writestr("[Content_Types].xml", "<Types/>")
        zf.writestr("word/document.xml", "<w:document/>")
    same_path, no_cleanup = mod2.make_renderable_ooxml_copy(good_docx)
    assert no_cleanup is None and same_path == good_docx

fake_soffice = sys.argv[1]
os.environ["ANYWORK_OFFICE_SOFFICE"] = fake_soffice
assert mod1.resolve_soffice_executable(None) == fake_soffice
assert mod2.resolve_soffice_executable(None) == fake_soffice
print(json.dumps({"ok": True}))
`,
          ooxmlPath,
          renderPath,
        ]);
        assert.strictEqual(helperCheck.code, 0, helperCheck.stderr);
        expect(JSON.parse(helperCheck.stdout).ok).toBe(true);

        const renderHelp = yield* runPy([renderPath, "--help"]);
        assert.strictEqual(renderHelp.code, 0, renderHelp.stderr);
        expect(renderHelp.stdout).toContain("--outdir");
        expect(renderHelp.stdout).toContain("--output-dir");
        expect(renderHelp.stdout).toContain("--pdf-only");

        const pdfInspectHelp = yield* runPy([ooxmlPath, "pdf-inspect", "--help"]);
        assert.strictEqual(pdfInspectHelp.code, 0, pdfInspectHelp.stderr);
        expect(pdfInspectHelp.stdout).toContain("--pages");
        expect(pdfInspectHelp.stdout).toContain("--detail");
        expect(pdfInspectHelp.stdout).toContain("--output");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "validates and repairs DOCX order/widths/comments/redlines, PPTX image ratios, and XLSX formula audits",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "t3-ooxml-audits-" });
        const ooxmlPath = path.join(tmp, OOXML_TOOL_SCRIPT_NAME);
        yield* fs.writeFileString(ooxmlPath, OOXML_TOOL_SCRIPT);

        const runPy = (args: ReadonlyArray<string>) =>
          Effect.scoped(
            Effect.gen(function* () {
              const handle = yield* spawner.spawn(
                ChildProcess.make("python3", [...args], { stdout: "pipe", stderr: "pipe" }),
              );
              const [stdout, stderr] = yield* Effect.all(
                [
                  handle.stdout.pipe(
                    Stream.decodeText(),
                    Stream.runFold(
                      () => "",
                      (a, b) => a + b,
                    ),
                  ),
                  handle.stderr.pipe(
                    Stream.decodeText(),
                    Stream.runFold(
                      () => "",
                      (a, b) => a + b,
                    ),
                  ),
                ],
                { concurrency: "unbounded" },
              );
              const code = Number(yield* handle.exitCode);
              return { code, stdout, stderr };
            }),
          );

        const auditRes = yield* runPy([
          "-c",
          `
import json, pathlib, struct, subprocess, sys, zipfile

ooxml = sys.argv[1]
tmp = pathlib.Path(sys.argv[2])

def run_tool(*args, expect_ok=True):
    proc = subprocess.run([sys.executable, ooxml, *args], capture_output=True, text=True)
    if expect_ok:
        assert proc.returncode == 0, f"cmd={args} rc={proc.returncode} err={proc.stderr} out={proc.stdout}"
    return proc.returncode, json.loads(proc.stdout)

# Build minimal valid 200x100 PNG header (2:1 aspect ratio)
png_200x100 = b"\\x89PNG\\r\\n\\x1a\\n" + struct.pack(">I", 13) + b"IHDR" + struct.pack(">IIBBBBB", 200, 100, 8, 2, 0, 0, 0) + b"\\x00" * 16

# 1. DOCX fixture with out-of-order rPr/pPr/sectPr/body, tcW mismatch (with gridSpan & pct),
#    distorted image, and zero-margin middle body section.
bad_docx = tmp / "bad.docx"
with zipfile.ZipFile(bad_docx, "w") as zf:
    zf.writestr("[Content_Types].xml", '''<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>''')
    zf.writestr("_rels/.rels", '''<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>''')
    zf.writestr("word/_rels/document.xml.rels", '''<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/img1.png"/>
</Relationships>''')
    zf.writestr("word/media/img1.png", png_200x100)
    zf.writestr("word/document.xml", '''<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
            xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:body>
    <w:p>
      <w:pPr><w:jc w:val="left"/><w:keepNext/><w:pStyle w:val="Heading1"/><w:rPr><w:b/><w:del w:id="1" w:author="Alice" w:date="2026-01-01T00:00:00Z"/></w:rPr><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="0" w:bottom="0" w:left="0" w:right="0"/></w:sectPr></w:pPr>
      <w:r><w:t>Cover</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="0" w:bottom="0" w:left="0" w:right="0"/></w:sectPr></w:pPr>
      <w:r><w:t>Body section with zero margins</w:t></w:r>
    </w:p>
    <w:tbl>
      <w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr>
      <w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>
      <w:tr>
        <w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>Spanned</w:t></w:r></w:p></w:tc>
        <w:tc><w:tcPr><w:tcW w:w="2500" w:type="pct"/></w:tcPr><w:p><w:r><w:t>Pct untouched</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:p><w:r><w:drawing><wp:inline><wp:extent cx="1000000" cy="1000000"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rId1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:headerReference w:type="default" r:id="rId1"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr>
    <w:p><w:r><w:t>Paragraph illegally after sectPr</w:t></w:r></w:p>
  </w:body>
</w:document>''')

rc, bad_val = run_tool("validate", str(bad_docx))
assert not bad_val["valid"]
assert any("<w:sectPr> must be the last child" in e for e in bad_val["errors"]), bad_val["errors"]
assert any("inside <w:pPr>" in e for e in bad_val["errors"]), bad_val["errors"]
assert any("<w:del> appears after <w:b> inside <w:rPr>" in e for e in bad_val["errors"]), bad_val["errors"]
assert any("<w:headerReference> appears after <w:pgSz> inside <w:sectPr>" in e for e in bad_val["errors"]), bad_val["errors"]
assert any("tcW=3000 differs from gridCol sum=4000" in w for w in bad_val["warnings"]), bad_val["warnings"]
assert any("display ratio 1.00 != pixel ratio 2.00" in w for w in bad_val["warnings"]), bad_val["warnings"]
assert any("section[2] has near-zero margins" in w for w in bad_val["warnings"]), bad_val["warnings"]

# 2. --original baseline suppresses pre-existing order errors & warnings cleanly.
_, base_val = run_tool("validate", str(bad_docx), "--original", str(bad_docx))
assert base_val["valid"], base_val
assert base_val["stats"]["baselineSuppressed"] >= 4

# 3. fix-order repairs element order, body sectPr tail, and dxa tcW while leaving pct alone.
unpacked = tmp / "docx_unpacked"
run_tool("unpack", str(bad_docx), str(unpacked))
_, fix_out = run_tool("fix-order", str(unpacked))
assert fix_out["orderFixes"] >= 3 and fix_out["bodySectPrFixes"] == 1 and fix_out["tableWidthFixes"] == 1, fix_out

# Add a top-level comment and threaded reply across all 6 comment parts.
_, c0 = run_tool("comment", str(unpacked), "Please check clause 2", "--author", "Alice")
assert c0["commentId"] == 0 and "<w:commentRangeStart w:id=\\"0\\"/>" in c0["anchorSnippet"]
_, c1 = run_tool("comment", str(unpacked), "Agreed", "--author", "Bob", "--parent", "0")
assert c1["commentId"] == 1 and c1["parentId"] == 0

fixed_docx = tmp / "fixed.docx"
run_tool("pack", str(unpacked), str(fixed_docx))
_, fixed_val = run_tool("validate", str(fixed_docx), "--strict")
assert fixed_val["valid"], fixed_val
assert not any("tcW=" in w for w in fixed_val["warnings"]), fixed_val["warnings"]
assert not any("commentsExtended" in w for w in fixed_val["warnings"]), fixed_val["warnings"]
assert 'w:w="2500" w:type="pct"' in (unpacked / "word/document.xml").read_text(encoding="utf-8")

# 4. Redline author audit: tracked change passes; untracked change fails.
orig_red = tmp / "orig_red.docx"
good_red = tmp / "good_red.docx"
bad_red = tmp / "bad_red.docx"
def write_simple_docx(dest, body_xml):
    with zipfile.ZipFile(dest, "w") as zf:
        zf.writestr("[Content_Types].xml", '''<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>''')
        zf.writestr("_rels/.rels", '''<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>''')
        zf.writestr("word/document.xml", f'''<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>{body_xml}</w:body></w:document>''')

write_simple_docx(orig_red, "<w:p><w:r><w:t>Fee is 100.</w:t></w:r></w:p>")
write_simple_docx(
    good_red,
    '<w:p><w:r><w:t xml:space="preserve">Fee is </w:t></w:r>'
    '<w:del w:id="1" w:author="Alice" w:date="2026-01-01T00:00:00Z"><w:r><w:delText>100</w:delText></w:r></w:del>'
    '<w:ins w:id="2" w:author="Alice" w:date="2026-01-01T00:00:00Z"><w:r><w:t>200</w:t></w:r></w:ins>'
    '<w:r><w:t>.</w:t></w:r></w:p>',
)
write_simple_docx(bad_red, "<w:p><w:r><w:t>Cost is 100.</w:t></w:r></w:p>")
_, good_red_val = run_tool("validate", str(good_red), "--original", str(orig_red), "--author", "Alice", "--strict")
assert good_red_val["valid"], good_red_val
rc_bad, bad_red_val = run_tool("validate", str(bad_red), "--original", str(orig_red), "--author", "Alice", "--strict", expect_ok=False)
assert rc_bad == 1 and not bad_red_val["valid"]
assert any("Untracked edit" in e for e in bad_red_val["errors"]), bad_red_val["errors"]

# 5. PPTX image aspect-ratio check respects a:srcRect crops and flags distorted pictures.
pptx_img = tmp / "imgs.pptx"
with zipfile.ZipFile(pptx_img, "w") as zf:
    zf.writestr("[Content_Types].xml", '''<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
</Types>''')
    zf.writestr("_rels/.rels", '''<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>''')
    zf.writestr("ppt/presentation.xml", '''<?xml version="1.0" encoding="UTF-8"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
</p:presentation>''')
    zf.writestr("ppt/_rels/presentation.xml.rels", '''<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
</Relationships>''')
    zf.writestr("ppt/slides/_rels/slide1.xml.rels", '''<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/banner.png"/>
</Relationships>''')
    zf.writestr("ppt/media/banner.png", png_200x100)
    zf.writestr("ppt/slides/slide1.xml", '''<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
       xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
       xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:cSld><p:spTree>
    <p:pic>
      <p:blipFill><a:blip r:embed="rId1"/><a:srcRect l="25000" r="25000"/></p:blipFill>
      <p:spPr><a:xfrm><a:ext cx="1000000" cy="1000000"/></a:xfrm></p:spPr>
    </p:pic>
    <p:pic>
      <p:blipFill><a:blip r:embed="rId1"/></p:blipFill>
      <p:spPr><a:xfrm><a:ext cx="1000000" cy="1000000"/></a:xfrm></p:spPr>
    </p:pic>
  </p:spTree></p:cSld>
</p:sld>''')
_, pptx_val = run_tool("validate", str(pptx_img), "--strict")
assert pptx_val["valid"]
assert len(pptx_val["warnings"]) == 1 and "picture[2]" in pptx_val["warnings"][0], pptx_val["warnings"]

# 6. XLSX static formula compatibility, header ref, column outlier, and empty chart audit.
xlsx_file = tmp / "audit.xlsx"
with zipfile.ZipFile(xlsx_file, "w") as zf:
    zf.writestr("[Content_Types].xml", '''<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
  <Override PartName="/xl/charts/chart1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>
</Types>''')
    zf.writestr("_rels/.rels", '''<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>''')
    zf.writestr("xl/workbook.xml", '''<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Model" sheetId="1" r:id="rId1"/></sheets>
</workbook>''')
    zf.writestr("xl/_rels/workbook.xml.rels", '''<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>''')
    zf.writestr("xl/sharedStrings.xml", '''<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="1" uniqueCount="1">
  <si><t>Revenue</t></si>
</sst>''')
    zf.writestr("xl/worksheets/sheet1.xml", '''<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>0</v></c></row>
    <row r="2"><c r="A2"><v>10</v></c><c r="B2"><v>2</v></c><c r="C2"><f>A2*B2</f></c></row>
    <row r="3"><c r="A3"><v>20</v></c><c r="B3"><v>3</v></c><c r="C3"><f>A3*B3</f></c></row>
    <row r="4"><c r="A4"><v>30</v></c><c r="B4"><v>4</v></c><c r="C4"><f>A4+999</f></c></row>
    <row r="5"><c r="A5"><v>40</v></c><c r="B5"><v>5</v></c><c r="C5"><f>A5*B5</f></c></row>
    <row r="6"><c r="A6"><v>50</v></c><c r="B6"><v>6</v></c><c r="C6"><f>A6*B6</f></c></row>
    <row r="7"><c r="C7"><f>SUM(C2:C6)</f></c><c r="D7"><f>SUM(A1:A6)</f></c></row>
    <row r="8">
      <c r="D8"><f>XLOOKUP(A2,A2:A6,B2:B6)</f></c>
      <c r="E8"><f>TEXTJOIN(",",TRUE,A2:A6)</f></c>
      <c r="F8"><f>_xlfn.TEXTJOIN(",",TRUE,A2:A6)</f></c>
      <c r="G8"><f>MATCH(TRUE(),A2:A6>25,0)</f></c>
    </row>
  </sheetData>
</worksheet>''')
    zf.writestr("xl/charts/chart1.xml", '''<?xml version="1.0" encoding="UTF-8"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">
  <c:chart><c:plotArea><c:barChart><c:ser/></c:barChart></c:plotArea></c:chart>
</c:chartSpace>''')

_, xlsx_val = run_tool("validate", str(xlsx_file), "--strict")
assert xlsx_val["valid"], xlsx_val
warns = xlsx_val["warnings"]
assert any("Model!D8" in w and "XLOOKUP" in w for w in warns), warns
assert any("Model!E8" in w and "TEXTJOIN" in w and "_xlfn." in w for w in warns), warns
assert not any("Model!F8" in w for w in warns), warns
assert any("Model!G8" in w and "implicit array" in w for w in warns), warns
assert any("Model!D7" in w and "header cell A1" in w for w in warns), warns
assert any("Model!C4" in w and "differs from dominant column C" in w for w in warns), warns
assert not any("Model!C7" in w for w in warns), warns
assert any("xl/charts/chart1.xml" in w and "series[1]" in w for w in warns), warns
print(json.dumps({"ok": True}))
`,
          ooxmlPath,
          tmp,
        ]);
        assert.strictEqual(auditRes.code, 0, auditRes.stderr);
        expect(JSON.parse(auditRes.stdout).ok).toBe(true);
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
