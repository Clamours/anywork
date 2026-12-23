// @effect-diagnostics-next-line nodeBuiltinImport:off -- SHA-256 fixture generation for manifest verification tests.
import * as NodeCrypto from "node:crypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  OFFICE_RUNTIME_PYTHON_INSTALL_SPECS,
  OFFICE_RUNTIME_PYTHON_PACKAGES,
  OfficeRuntimeRemoteTarget,
  officeRuntimeRemoteArchiveName,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  buildTarCreateArgs,
  findInstalledPythonDirectory,
  isMachOBuffer,
  officeRuntimeHostMatchesTarget,
  pruneOfficeRuntimeTree,
  resolveOfficeRuntimeTarget,
} from "./build-office-runtime.ts";
import { buildOfficeRuntimeManifest } from "./publish-office-runtime-manifest.ts";

describe("build-office-runtime helpers", () => {
  it("resolves uv Python requests, pip platforms, and layout paths for all desktop targets", () => {
    expect(resolveOfficeRuntimeTarget({ platform: "mac", arch: "arm64" })).toEqual({
      platform: "mac",
      arch: "arm64",
      pythonVersion: "3.12",
      uvPythonRequest: "cpython-3.12-macos-aarch64-none",
      uvPipPlatform: "aarch64-apple-darwin",
      pythonRelPath: "bin/python3",
      sitePackagesRelPath: "lib/python3.12/site-packages",
      stdlibRelPath: "lib/python3.12",
    });

    expect(resolveOfficeRuntimeTarget({ platform: "mac", arch: "x64" })).toEqual({
      platform: "mac",
      arch: "x64",
      pythonVersion: "3.12",
      uvPythonRequest: "cpython-3.12-macos-x86_64-none",
      uvPipPlatform: "x86_64-apple-darwin",
      pythonRelPath: "bin/python3",
      sitePackagesRelPath: "lib/python3.12/site-packages",
      stdlibRelPath: "lib/python3.12",
    });

    expect(resolveOfficeRuntimeTarget({ platform: "win", arch: "x64" })).toEqual({
      platform: "win",
      arch: "x64",
      pythonVersion: "3.12",
      uvPythonRequest: "cpython-3.12-windows-x86_64-none",
      uvPipPlatform: "x86_64-pc-windows-msvc",
      pythonRelPath: "python.exe",
      sitePackagesRelPath: "Lib/site-packages",
      stdlibRelPath: "Lib",
    });

    expect(resolveOfficeRuntimeTarget({ platform: "win", arch: "arm64" })).toEqual({
      platform: "win",
      arch: "arm64",
      pythonVersion: "3.12",
      uvPythonRequest: "cpython-3.12-windows-aarch64-none",
      uvPipPlatform: "aarch64-pc-windows-msvc",
      pythonRelPath: "python.exe",
      sitePackagesRelPath: "Lib/site-packages",
      stdlibRelPath: "Lib",
    });

    expect(resolveOfficeRuntimeTarget({ platform: "linux", arch: "x64" })).toEqual({
      platform: "linux",
      arch: "x64",
      pythonVersion: "3.12",
      uvPythonRequest: "cpython-3.12-linux-x86_64-gnu",
      uvPipPlatform: "x86_64-unknown-linux-gnu",
      pythonRelPath: "bin/python3",
      sitePackagesRelPath: "lib/python3.12/site-packages",
      stdlibRelPath: "lib/python3.12",
    });
  });

  it("identifies Mach-O magic headers and host-target matches", () => {
    expect(isMachOBuffer(new Uint8Array([0xcf, 0xfa, 0xed, 0xfe]))).toBe(true);
    expect(isMachOBuffer(new Uint8Array([0xfe, 0xed, 0xfa, 0xcf]))).toBe(true);
    expect(isMachOBuffer(new Uint8Array([0xca, 0xfe, 0xba, 0xbe]))).toBe(true);
    expect(isMachOBuffer(new Uint8Array([0x7f, 0x45, 0x4c, 0x46]))).toBe(false); // ELF
    expect(isMachOBuffer(new Uint8Array([0x23, 0x21]))).toBe(false); // too short

    expect(
      officeRuntimeHostMatchesTarget({
        hostPlatform: "darwin",
        hostArch: "arm64",
        targetPlatform: "mac",
        targetArch: "arm64",
      }),
    ).toBe(true);
    expect(
      officeRuntimeHostMatchesTarget({
        hostPlatform: "linux",
        hostArch: "x64",
        targetPlatform: "win",
        targetArch: "x64",
      }),
    ).toBe(false);

    expect(OFFICE_RUNTIME_PYTHON_INSTALL_SPECS).toHaveLength(OFFICE_RUNTIME_PYTHON_PACKAGES.length);
    expect(OFFICE_RUNTIME_PYTHON_INSTALL_SPECS).toContain("pymupdf>=1.25,<2");

    expect(
      buildTarCreateArgs({
        tarVersionOutput: "bsdtar 3.5.3 - libarchive 3.5.3",
        outputPath: "/tmp/out.tar.gz",
        stageParent: "/tmp/stage",
        topDir: "office-runtime",
      }),
    ).toEqual([
      "--options",
      "gzip:compression-level=9",
      "-czf",
      "/tmp/out.tar.gz",
      "-C",
      "/tmp/stage",
      "office-runtime",
    ]);
    expect(
      buildTarCreateArgs({
        tarVersionOutput: "tar (GNU tar) 1.35",
        outputPath: "/tmp/out.tar.gz",
        stageParent: "/tmp/stage",
        topDir: "office-runtime",
      }),
    ).toEqual(["-I", "gzip -9", "-cf", "/tmp/out.tar.gz", "-C", "/tmp/stage", "office-runtime"]);
    expect(
      buildTarCreateArgs({
        tarVersionOutput: "",
        outputPath: "/tmp/out.tar.gz",
        stageParent: "/tmp/stage",
        topDir: "office-runtime",
      }),
    ).toEqual(["-czf", "/tmp/out.tar.gz", "-C", "/tmp/stage", "office-runtime"]);
  });

  it.effect(
    "prunes bytecode caches, stubs, pip, Tcl/Tk, build headers, and test suites while keeping runtime packages",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-office-prune-" });
        const target = resolveOfficeRuntimeTarget({ platform: "mac", arch: "arm64" });

        const createFile = (base: string, rel: string) =>
          Effect.gen(function* () {
            const full = path.join(base, rel);
            yield* fs.makeDirectory(path.dirname(full), { recursive: true });
            yield* fs.writeFileString(full, "x");
          });

        yield* createFile(root, "bin/python3");
        yield* createFile(root, "bin/pip3");
        yield* createFile(root, "bin/idle3.12");
        yield* createFile(root, "bin/python3.12-config");
        yield* createFile(root, "include/python3.12/Python.h");
        yield* createFile(root, "lib/libpython3.12.dylib");
        yield* createFile(root, "lib/libtcl9.0.dylib");
        yield* createFile(root, "lib/libtcl9tk9.0.dylib");
        yield* createFile(root, "lib/tcl9.0/init.tcl");
        yield* createFile(root, "lib/tk9.0/tk.tcl");
        yield* createFile(root, "lib/itcl4.3.8/libitcl4.3.8.dylib");
        yield* createFile(root, "lib/pkgconfig/python3.pc");
        yield* createFile(root, "lib/python3.12/tkinter/__init__.py");
        yield* createFile(root, "lib/python3.12/lib2to3/main.py");
        yield* createFile(root, "lib/python3.12/turtle.py");
        yield* createFile(root, "lib/python3.12/lib-dynload/_tkinter.cpython-312-darwin.so");
        yield* createFile(root, "lib/python3.12/site-packages/pip/__init__.py");
        yield* createFile(root, "lib/python3.12/site-packages/pip-26.2.1.dist-info/METADATA");
        yield* createFile(root, "lib/python3.12/site-packages/numpy/__init__.py");
        yield* createFile(root, "lib/python3.12/site-packages/numpy/_core/include/arrayobject.h");
        yield* createFile(root, "lib/python3.12/site-packages/numpy/tests/test_core.py");
        yield* createFile(
          root,
          "lib/python3.12/site-packages/numpy/__pycache__/mod.cpython-312.pyc",
        );
        yield* createFile(root, "lib/python3.12/site-packages/pandas/core/frame.py");
        yield* createFile(root, "lib/python3.12/site-packages/pandas/core/frame.pyi");
        yield* createFile(root, "lib/python3.12/site-packages/pandas/tests/test_frame.py");
        yield* createFile(root, "lib/python3.12/site-packages/pymupdf/__init__.py");
        yield* createFile(root, "lib/python3.12/site-packages/pymupdf/include/fitz.h");
        yield* createFile(root, "lib/python3.12/site-packages/lxml/etree.cpython-312-darwin.so");
        yield* createFile(root, "lib/python3.12/site-packages/lxml/includes/etree.pxd");
        yield* createFile(
          root,
          "lib/python3.12/site-packages/lxml/isoschematron/resources/rng/iso.rng",
        );

        yield* pruneOfficeRuntimeTree(root, target);

        expect(yield* fs.exists(path.join(root, "bin/python3"))).toBe(true);
        expect(yield* fs.exists(path.join(root, "bin/pip3"))).toBe(false);
        expect(yield* fs.exists(path.join(root, "bin/idle3.12"))).toBe(false);
        expect(yield* fs.exists(path.join(root, "bin/python3.12-config"))).toBe(false);
        expect(yield* fs.exists(path.join(root, "include"))).toBe(false);
        expect(yield* fs.exists(path.join(root, "lib/libpython3.12.dylib"))).toBe(true);
        expect(yield* fs.exists(path.join(root, "lib/libtcl9.0.dylib"))).toBe(false);
        expect(yield* fs.exists(path.join(root, "lib/libtcl9tk9.0.dylib"))).toBe(false);
        expect(yield* fs.exists(path.join(root, "lib/tcl9.0"))).toBe(false);
        expect(yield* fs.exists(path.join(root, "lib/tk9.0"))).toBe(false);
        expect(yield* fs.exists(path.join(root, "lib/itcl4.3.8"))).toBe(false);
        expect(yield* fs.exists(path.join(root, "lib/pkgconfig"))).toBe(false);
        expect(yield* fs.exists(path.join(root, "lib/python3.12/tkinter"))).toBe(false);
        expect(yield* fs.exists(path.join(root, "lib/python3.12/lib2to3"))).toBe(false);
        expect(yield* fs.exists(path.join(root, "lib/python3.12/turtle.py"))).toBe(false);
        expect(
          yield* fs.exists(
            path.join(root, "lib/python3.12/lib-dynload/_tkinter.cpython-312-darwin.so"),
          ),
        ).toBe(false);
        expect(yield* fs.exists(path.join(root, "lib/python3.12/site-packages/pip"))).toBe(false);
        expect(
          yield* fs.exists(path.join(root, "lib/python3.12/site-packages/pip-26.2.1.dist-info")),
        ).toBe(false);
        expect(
          yield* fs.exists(path.join(root, "lib/python3.12/site-packages/numpy/__init__.py")),
        ).toBe(true);
        expect(
          yield* fs.exists(path.join(root, "lib/python3.12/site-packages/numpy/_core/include")),
        ).toBe(false);
        expect(yield* fs.exists(path.join(root, "lib/python3.12/site-packages/numpy/tests"))).toBe(
          false,
        );
        expect(
          yield* fs.exists(path.join(root, "lib/python3.12/site-packages/numpy/__pycache__")),
        ).toBe(false);
        expect(
          yield* fs.exists(path.join(root, "lib/python3.12/site-packages/pandas/core/frame.py")),
        ).toBe(true);
        expect(
          yield* fs.exists(path.join(root, "lib/python3.12/site-packages/pandas/core/frame.pyi")),
        ).toBe(false);
        expect(yield* fs.exists(path.join(root, "lib/python3.12/site-packages/pandas/tests"))).toBe(
          false,
        );
        expect(
          yield* fs.exists(path.join(root, "lib/python3.12/site-packages/pymupdf/__init__.py")),
        ).toBe(true);
        expect(
          yield* fs.exists(path.join(root, "lib/python3.12/site-packages/pymupdf/include")),
        ).toBe(false);
        expect(
          yield* fs.exists(
            path.join(root, "lib/python3.12/site-packages/lxml/etree.cpython-312-darwin.so"),
          ),
        ).toBe(true);
        expect(
          yield* fs.exists(path.join(root, "lib/python3.12/site-packages/lxml/includes")),
        ).toBe(false);
        expect(
          yield* fs.exists(
            path.join(
              root,
              "lib/python3.12/site-packages/lxml/isoschematron/resources/rng/iso.rng",
            ),
          ),
        ).toBe(true);

        // Windows layout pruning keeps core DLLs/executables while stripping Tcl/Tk and pip.
        const winRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-office-prune-win-" });
        const winTarget = resolveOfficeRuntimeTarget({ platform: "win", arch: "x64" });
        yield* createFile(winRoot, "python.exe");
        yield* createFile(winRoot, "DLLs/zlib1.dll");
        yield* createFile(winRoot, "DLLs/_tkinter.pyd");
        yield* createFile(winRoot, "DLLs/tcl86t.dll");
        yield* createFile(winRoot, "DLLs/tk86t.dll");
        yield* createFile(winRoot, "Scripts/pip.exe");
        yield* createFile(winRoot, "Lib/lib2to3/main.py");
        yield* createFile(winRoot, "Lib/turtle.py");
        yield* createFile(winRoot, "Lib/site-packages/pip/__init__.py");

        yield* pruneOfficeRuntimeTree(winRoot, winTarget);

        expect(yield* fs.exists(path.join(winRoot, "python.exe"))).toBe(true);
        expect(yield* fs.exists(path.join(winRoot, "DLLs/zlib1.dll"))).toBe(true);
        expect(yield* fs.exists(path.join(winRoot, "DLLs/_tkinter.pyd"))).toBe(false);
        expect(yield* fs.exists(path.join(winRoot, "DLLs/tcl86t.dll"))).toBe(false);
        expect(yield* fs.exists(path.join(winRoot, "DLLs/tk86t.dll"))).toBe(false);
        expect(yield* fs.exists(path.join(winRoot, "Scripts/pip.exe"))).toBe(false);
        expect(yield* fs.exists(path.join(winRoot, "Lib/lib2to3"))).toBe(false);
        expect(yield* fs.exists(path.join(winRoot, "Lib/turtle.py"))).toBe(false);
        expect(yield* fs.exists(path.join(winRoot, "Lib/site-packages/pip"))).toBe(false);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("ignores uv minor-version symlinks and selects the real cpython-* directory", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const installDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-office-uv-dir-" });
      const realDir = path.join(installDir, "cpython-3.12.15-macos-aarch64-none");
      const minorSymlink = path.join(installDir, "cpython-3.12-macos-aarch64-none");
      yield* fs.makeDirectory(path.join(realDir, "bin"), { recursive: true });
      yield* fs.symlink(realDir, minorSymlink);

      const selected = yield* findInstalledPythonDirectory(installDir);
      expect(selected).toBe(realDir);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "verifies all 6 runtime archives, emits manifest.json and summary, and rejects corrupted sidecars",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "t3-office-manifest-" });
        const inputDir = path.join(tmp, "dist");
        yield* fs.makeDirectory(inputDir, { recursive: true });

        const digests = new Map<string, string>();
        for (const target of OfficeRuntimeRemoteTarget.literals) {
          const fileName = officeRuntimeRemoteArchiveName(target);
          const payload = new TextEncoder().encode(`archive-${target}`);
          const sha256 = NodeCrypto.createHash("sha256").update(payload).digest("hex");
          digests.set(target, sha256);
          yield* fs.writeFile(path.join(inputDir, fileName), payload);
          yield* fs.writeFileString(path.join(inputDir, `${fileName}.sha256`), `${sha256}\n`);
        }

        const manifestPath = path.join(inputDir, "manifest.json");
        const summaryPath = path.join(tmp, "summary.md");
        const manifest = yield* buildOfficeRuntimeManifest({
          inputDir,
          version: "1.0.0",
          outputPath: manifestPath,
          publicBaseUrl: "https://assets.anywork.im/office-runtime",
          summaryFile: summaryPath,
        });

        expect(manifest.version).toBe("1.0.0");
        expect(Object.keys(manifest.targets).sort()).toEqual(
          [...OfficeRuntimeRemoteTarget.literals].sort(),
        );
        expect(manifest.targets["darwin-arm64"]?.sha256).toBe(digests.get("darwin-arm64"));
        const summary = yield* fs.readFileString(summaryPath);
        expect(summary).toContain("OFFICE_RUNTIME_PINNED_SHA256");
        expect(summary).toContain(digests.get("win32-x64")!);

        // Tampering with one checksum sidecar must fail before publishing.
        yield* fs.writeFileString(
          path.join(inputDir, `${officeRuntimeRemoteArchiveName("linux-x64")}.sha256`),
          `${"0".repeat(64)}\n`,
        );
        const mismatch = yield* Effect.flip(
          buildOfficeRuntimeManifest({
            inputDir,
            version: "1.0.0",
            outputPath: manifestPath,
            publicBaseUrl: "https://assets.anywork.im/office-runtime",
          }),
        );
        expect(mismatch.message).toContain("SHA-256 mismatch");
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
