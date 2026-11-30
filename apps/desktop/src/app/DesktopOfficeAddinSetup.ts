import type {
  DesktopOfficeAddinInstallInput,
  DesktopOfficeAddinState,
  DesktopOfficeAppState,
  OfficeHostApp,
} from "@t3tools/contracts";
import {
  OFFICE_ADDIN_DEFAULT_LOCAL_HTTPS_PORT,
  OFFICE_ADDIN_ID,
  OFFICE_ADDIN_MANIFEST_FILENAME,
  buildOfficeAddinManifestXml,
} from "@t3tools/shared/officeAddinManifest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopOfficeAddinHost from "./DesktopOfficeAddinHost.ts";

export class DesktopOfficeAddinSetupError extends Schema.TaggedError<DesktopOfficeAddinSetupError>()(
  "DesktopOfficeAddinSetupError",
  { message: Schema.String },
) {}

export interface DesktopOfficeAddinSetupOptions {
  readonly applicationsDir?: string;
  readonly devCertDir?: string;
  readonly windowsProgramFilesDirs?: ReadonlyArray<string>;
}

const MACOS_OFFICE_APPS: ReadonlyArray<{
  readonly hostApp: OfficeHostApp;
  readonly appBundle: string;
  readonly containerId: string;
}> = [
  { hostApp: "excel", appBundle: "Microsoft Excel.app", containerId: "com.microsoft.Excel" },
  { hostApp: "word", appBundle: "Microsoft Word.app", containerId: "com.microsoft.Word" },
  {
    hostApp: "powerpoint",
    appBundle: "Microsoft PowerPoint.app",
    containerId: "com.microsoft.PowerPoint",
  },
];

const WINDOWS_OFFICE_EXES: ReadonlyArray<{
  readonly hostApp: OfficeHostApp;
  readonly exeName: string;
}> = [
  { hostApp: "excel", exeName: "EXCEL.EXE" },
  { hostApp: "word", exeName: "WINWORD.EXE" },
  { hostApp: "powerpoint", exeName: "POWERPNT.EXE" },
];

const WINDOWS_TRUSTED_CATALOG_KEY = `HKCU\\Software\\Microsoft\\Office\\16.0\\WEF\\TrustedCatalogs\\{${OFFICE_ADDIN_ID}}`;

const DEFAULT_OFFICE_ADDIN_BASE_URL = `https://localhost:${OFFICE_ADDIN_DEFAULT_LOCAL_HTTPS_PORT}`;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

function parseHostname(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function normalizePlatform(platform: NodeJS.Platform): DesktopOfficeAddinState["platform"] {
  if (platform === "darwin" || platform === "win32" || platform === "linux") {
    return platform;
  }
  return "other";
}

function validateManifestBaseUrl(raw: string): Effect.Effect<string, DesktopOfficeAddinSetupError> {
  return Effect.try({
    try: () => {
      const parsed = new URL(raw.trim());
      if (parsed.protocol !== "https:") {
        throw new Error("Microsoft Office add-ins require an https:// origin.");
      }
      return parsed.origin;
    },
    catch: (cause) =>
      new DesktopOfficeAddinSetupError({
        message: cause instanceof Error ? cause.message : "Invalid Office add-in HTTPS origin URL.",
      }),
  });
}

export class DesktopOfficeAddinSetup extends Context.Service<
  DesktopOfficeAddinSetup,
  {
    readonly state: Effect.Effect<DesktopOfficeAddinState>;
    readonly install: (
      input?: DesktopOfficeAddinInstallInput,
    ) => Effect.Effect<DesktopOfficeAddinState, DesktopOfficeAddinSetupError>;
    readonly uninstall: Effect.Effect<DesktopOfficeAddinState, DesktopOfficeAddinSetupError>;
  }
>()("@t3tools/desktop/app/DesktopOfficeAddinSetup") {}

export const make = Effect.fn("DesktopOfficeAddinSetup.make")(function* (
  options?: DesktopOfficeAddinSetupOptions,
) {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const addinHost = yield* DesktopOfficeAddinHost.DesktopOfficeAddinHost;
  const path = environment.path;

  const platform = normalizePlatform(environment.platform);
  const supported = platform === "darwin" || platform === "win32";
  const applicationsDir = options?.applicationsDir ?? "/Applications";
  const devCertDir =
    options?.devCertDir ?? path.join(environment.homeDirectory, ".office-addin-dev-certs");
  const windowsCatalogDir = path.join(environment.stateDir, "office-addin-catalog");
  const windowsManifestPath = path.join(windowsCatalogDir, OFFICE_ADDIN_MANIFEST_FILENAME);
  const persistedOriginFile = path.join(environment.stateDir, "office-addin-origin.txt");
  const windowsProgramFilesDirs = options?.windowsProgramFilesDirs ?? [
    "C:\\Program Files\\Microsoft Office\\root\\Office16",
    "C:\\Program Files (x86)\\Microsoft Office\\root\\Office16",
  ];

  const exists = (target: string) => fs.exists(target).pipe(Effect.orElseSucceed(() => false));

  const macWefManifestPath = (containerId: string) =>
    path.join(
      environment.homeDirectory,
      "Library",
      "Containers",
      containerId,
      "Data",
      "Documents",
      "wef",
      OFFICE_ADDIN_MANIFEST_FILENAME,
    );

  const resolveSavedBaseUrl = fs.readFileString(persistedOriginFile).pipe(
    Effect.map((content) => content.trim()),
    Effect.map((trimmed) =>
      trimmed.startsWith("https://") ? trimmed : DEFAULT_OFFICE_ADDIN_BASE_URL,
    ),
    Effect.orElseSucceed(() => DEFAULT_OFFICE_ADDIN_BASE_URL),
  );

  const checkHttpsReady = Effect.fn("DesktopOfficeAddinSetup.checkHttpsReady")(function* (
    baseUrl: string,
  ) {
    const hostname = parseHostname(baseUrl);
    if (hostname === null) {
      return false;
    }
    if (!LOOPBACK_HOSTS.has(hostname)) {
      return baseUrl.startsWith("https://");
    }
    const hasCert = yield* exists(path.join(devCertDir, "localhost.crt"));
    const hasKey = yield* exists(path.join(devCertDir, "localhost.key"));
    return hasCert && hasKey;
  });

  const runReg = Effect.fn("DesktopOfficeAddinSetup.runReg")(function* (
    args: ReadonlyArray<string>,
  ) {
    const exitCode = yield* spawner.exitCode(ChildProcess.make("reg.exe", [...args])).pipe(
      Effect.mapError(
        (cause) =>
          new DesktopOfficeAddinSetupError({
            message: `Failed to execute Windows registry helper: ${cause.message}`,
          }),
      ),
    );
    if (exitCode !== 0) {
      return yield* new DesktopOfficeAddinSetupError({
        message: `Windows registry update exited with code ${exitCode}.`,
      });
    }
  });

  const inspectApps = Effect.fn("DesktopOfficeAddinSetup.inspectApps")(function* () {
    if (platform === "darwin") {
      const apps: Array<DesktopOfficeAppState> = [];
      for (const entry of MACOS_OFFICE_APPS) {
        const appInstalled = yield* exists(path.join(applicationsDir, entry.appBundle));
        const manifestPath = macWefManifestPath(entry.containerId);
        const manifestInstalled = yield* exists(manifestPath);
        apps.push({
          hostApp: entry.hostApp,
          appInstalled,
          manifestInstalled,
          manifestPath: manifestInstalled ? manifestPath : null,
        });
      }
      return apps;
    }
    if (platform === "win32") {
      const manifestInstalled = yield* exists(windowsManifestPath);
      const apps: Array<DesktopOfficeAppState> = [];
      for (const entry of WINDOWS_OFFICE_EXES) {
        let appInstalled = false;
        for (const dir of windowsProgramFilesDirs) {
          if (yield* exists(path.join(dir, entry.exeName))) {
            appInstalled = true;
            break;
          }
        }
        apps.push({
          hostApp: entry.hostApp,
          appInstalled,
          manifestInstalled,
          manifestPath: manifestInstalled ? windowsManifestPath : null,
        });
      }
      return apps;
    }
    return [
      { hostApp: "excel", appInstalled: false, manifestInstalled: false, manifestPath: null },
      { hostApp: "word", appInstalled: false, manifestInstalled: false, manifestPath: null },
      {
        hostApp: "powerpoint",
        appInstalled: false,
        manifestInstalled: false,
        manifestPath: null,
      },
    ] satisfies Array<DesktopOfficeAppState>;
  });

  const state: DesktopOfficeAddinSetup["Service"]["state"] = Effect.gen(function* () {
    const baseUrl = yield* resolveSavedBaseUrl;
    const httpsReady = yield* checkHttpsReady(baseUrl);
    const apps = yield* inspectApps();
    const installedCount = apps.filter((app) => app.manifestInstalled).length;
    const message = !supported
      ? "One-click Microsoft Office sideloading is available on macOS and Windows. Download manifest.xml for Office on the web."
      : !httpsReady
        ? "Local HTTPS certificate not found in ~/.office-addin-dev-certs (or configure a Tailscale/hosted HTTPS URL)."
        : null;
    return {
      supported,
      platform,
      manifestUrl: `${baseUrl}/api/office-addin/manifest.xml`,
      httpsReady,
      installedCount,
      apps,
      message,
    };
  });

  const install: DesktopOfficeAddinSetup["Service"]["install"] = Effect.fn(
    "DesktopOfficeAddinSetup.install",
  )(function* (input?: DesktopOfficeAddinInstallInput) {
    if (!supported) {
      return yield* new DesktopOfficeAddinSetupError({
        message: "One-click Office add-in installation is only supported on macOS and Windows.",
      });
    }
    const savedBaseUrl = yield* resolveSavedBaseUrl;
    const baseUrl = yield* validateManifestBaseUrl(input?.manifestBaseUrl ?? savedBaseUrl);
    const xml = buildOfficeAddinManifestXml({ baseUrl });

    yield* fs.makeDirectory(environment.stateDir, { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new DesktopOfficeAddinSetupError({
            message: `Could not prepare desktop state directory: ${cause.message}`,
          }),
      ),
    );
    yield* fs.writeFileString(persistedOriginFile, baseUrl).pipe(
      Effect.mapError(
        (cause) =>
          new DesktopOfficeAddinSetupError({
            message: `Could not persist Office add-in origin: ${cause.message}`,
          }),
      ),
    );

    if (platform === "darwin") {
      const installedApps: Array<(typeof MACOS_OFFICE_APPS)[number]> = [];
      for (const entry of MACOS_OFFICE_APPS) {
        if (yield* exists(path.join(applicationsDir, entry.appBundle))) {
          installedApps.push(entry);
        }
      }
      // Always ensure Excel's wef folder receives the manifest even if Excel lives outside /Applications.
      const targets = installedApps.length > 0 ? installedApps : [MACOS_OFFICE_APPS[0]!];
      for (const entry of targets) {
        const manifestPath = macWefManifestPath(entry.containerId);
        yield* fs.makeDirectory(path.dirname(manifestPath), { recursive: true }).pipe(
          Effect.mapError(
            (cause) =>
              new DesktopOfficeAddinSetupError({
                message: `Could not create Office sideload directory for ${entry.hostApp}: ${cause.message}`,
              }),
          ),
        );
        yield* fs.writeFileString(manifestPath, xml).pipe(
          Effect.mapError(
            (cause) =>
              new DesktopOfficeAddinSetupError({
                message: `Could not write Office manifest for ${entry.hostApp}: ${cause.message}`,
              }),
          ),
        );
      }
      yield* addinHost.ensureStarted;
      return yield* state;
    }

    // Windows trusted catalog folder + HKCU registration
    yield* fs.makeDirectory(windowsCatalogDir, { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new DesktopOfficeAddinSetupError({
            message: `Could not create Office catalog directory: ${cause.message}`,
          }),
      ),
    );
    yield* fs.writeFileString(windowsManifestPath, xml).pipe(
      Effect.mapError(
        (cause) =>
          new DesktopOfficeAddinSetupError({
            message: `Could not write Office catalog manifest: ${cause.message}`,
          }),
      ),
    );
    yield* runReg([
      "add",
      WINDOWS_TRUSTED_CATALOG_KEY,
      "/v",
      "Id",
      "/t",
      "REG_SZ",
      "/d",
      `{${OFFICE_ADDIN_ID}}`,
      "/f",
    ]);
    yield* runReg([
      "add",
      WINDOWS_TRUSTED_CATALOG_KEY,
      "/v",
      "Url",
      "/t",
      "REG_SZ",
      "/d",
      windowsCatalogDir,
      "/f",
    ]);
    yield* runReg([
      "add",
      WINDOWS_TRUSTED_CATALOG_KEY,
      "/v",
      "Flags",
      "/t",
      "REG_DWORD",
      "/d",
      "1",
      "/f",
    ]);

    yield* addinHost.ensureStarted;
    return yield* state;
  });

  const uninstall: DesktopOfficeAddinSetup["Service"]["uninstall"] = Effect.gen(function* () {
    if (!supported) {
      return yield* new DesktopOfficeAddinSetupError({
        message: "One-click Office add-in removal is only supported on macOS and Windows.",
      });
    }
    if (platform === "darwin") {
      for (const entry of MACOS_OFFICE_APPS) {
        const manifestPath = macWefManifestPath(entry.containerId);
        if (yield* exists(manifestPath)) {
          yield* fs.remove(manifestPath).pipe(
            Effect.mapError(
              (cause) =>
                new DesktopOfficeAddinSetupError({
                  message: `Could not remove Office manifest for ${entry.hostApp}: ${cause.message}`,
                }),
            ),
          );
        }
      }
      return yield* state;
    }

    if (yield* exists(windowsManifestPath)) {
      yield* fs.remove(windowsManifestPath).pipe(
        Effect.mapError(
          (cause) =>
            new DesktopOfficeAddinSetupError({
              message: `Could not remove Windows Office manifest: ${cause.message}`,
            }),
        ),
      );
    }
    // Best-effort cleanup of the TrustedCatalogs key; ignore missing-key errors.
    yield* spawner
      .exitCode(ChildProcess.make("reg.exe", ["delete", WINDOWS_TRUSTED_CATALOG_KEY, "/f"]))
      .pipe(Effect.ignore);
    return yield* state;
  });

  return DesktopOfficeAddinSetup.of({ state, install, uninstall });
});

export const layer = Layer.effect(DesktopOfficeAddinSetup, make());
