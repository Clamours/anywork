import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const OFFICE_DOCUMENT_PREVIEW_TOOL_NAME = "office_document_preview";
export const OFFICE_DOCUMENT_CHECK_TOOL_NAME = "office_document_check";

export const OFFICE_RUNTIME_ARCHIVE_NAME = "office-runtime.tar.gz";
export const OFFICE_RUNTIME_ARCHIVE_HASH_NAME = `${OFFICE_RUNTIME_ARCHIVE_NAME}.sha256`;
export const OFFICE_RUNTIME_ARCHIVE_TOP_DIR = "office-runtime";
export const OFFICE_RUNTIME_PYTHON_VERSION = "3.12";
export const OFFICE_RUNTIME_PYTHON_PACKAGES = [
  "lxml",
  "defusedxml",
  "openpyxl",
  "pandas",
  "python-docx",
  "python-pptx",
  "Pillow",
  "pypdfium2",
  "pymupdf",
] as const;

/**
 * Version-bounded PEP 508 specs passed to `uv pip install` for both bundled desktop
 * runtimes and on-demand `uv` environments. Capping `pymupdf<2` avoids the ~150 MiB
 * `pymupdf-layout` / `onnxruntime` / `sympy` ML dependency chain introduced in 2.x,
 * while upper-bounding the remaining packages prevents unexpected major-version bloat.
 */
const OFFICE_RUNTIME_PYTHON_VERSION_CONSTRAINTS = {
  lxml: ">=5,<7",
  defusedxml: ">=0.7,<1",
  openpyxl: ">=3.1,<4",
  pandas: ">=2.2,<4",
  "python-docx": ">=1.1,<2",
  "python-pptx": ">=1.0,<2",
  Pillow: ">=10,<14",
  pypdfium2: ">=4,<6",
  pymupdf: ">=1.25,<2",
} as const satisfies Record<(typeof OFFICE_RUNTIME_PYTHON_PACKAGES)[number], string>;

export const OFFICE_RUNTIME_PYTHON_INSTALL_SPECS: ReadonlyArray<string> =
  OFFICE_RUNTIME_PYTHON_PACKAGES.map(
    (pkg) => `${pkg}${OFFICE_RUNTIME_PYTHON_VERSION_CONSTRAINTS[pkg]}`,
  );

export const OfficeRuntimePythonSource = Schema.Literals(["bundled", "uv"]);
export type OfficeRuntimePythonSource = typeof OfficeRuntimePythonSource.Type;

export const OfficeRuntimeOverallState = Schema.Literals([
  "ready",
  "partial",
  "needs_setup",
  "error",
]);
export type OfficeRuntimeOverallState = typeof OfficeRuntimeOverallState.Type;

export const OfficeRuntimePlatform = Schema.Literals(["darwin", "win32", "linux", "other"]);
export type OfficeRuntimePlatform = typeof OfficeRuntimePlatform.Type;

export const OfficeRuntimeSandboxBackend = Schema.Literals([
  "seatbelt",
  "bubblewrap",
  "srt",
  "codex-windows-sandbox",
  "codex-cli",
  "none",
]);
export type OfficeRuntimeSandboxBackend = typeof OfficeRuntimeSandboxBackend.Type;

export const OfficeRuntimeSandboxPolicyMode = Schema.Literals(["auto", "required", "off"]);
export type OfficeRuntimeSandboxPolicyMode = typeof OfficeRuntimeSandboxPolicyMode.Type;

export const OfficeRuntimeWindowsSandboxMode = Schema.Literals(["elevated", "unelevated"]);
export type OfficeRuntimeWindowsSandboxMode = typeof OfficeRuntimeWindowsSandboxMode.Type;

export const OfficeRuntimeSandboxStatus = Schema.Struct({
  available: Schema.Boolean,
  backend: OfficeRuntimeSandboxBackend,
  policyMode: OfficeRuntimeSandboxPolicyMode,
  enforcing: Schema.Boolean,
  executablePath: Schema.NullOr(Schema.String),
  windowsMode: Schema.NullOr(OfficeRuntimeWindowsSandboxMode),
  readOnlyRoots: Schema.Array(Schema.String),
  deniedReadPaths: Schema.Array(Schema.String),
  unavailableReason: Schema.NullOr(Schema.String),
  installHint: Schema.NullOr(Schema.String),
});
export type OfficeRuntimeSandboxStatus = typeof OfficeRuntimeSandboxStatus.Type;

export const OfficeRuntimeUvStatus = Schema.Struct({
  available: Schema.Boolean,
  executablePath: Schema.NullOr(Schema.String),
  version: Schema.NullOr(Schema.String),
  installHint: Schema.String,
});
export type OfficeRuntimeUvStatus = typeof OfficeRuntimeUvStatus.Type;

export const OfficeRuntimePythonStatus = Schema.Struct({
  ready: Schema.Boolean,
  source: Schema.NullOr(OfficeRuntimePythonSource),
  bundledAvailable: Schema.Boolean,
  provisioning: Schema.Boolean,
  venvDir: Schema.String,
  pythonPath: Schema.NullOr(Schema.String),
  version: Schema.NullOr(Schema.String),
  installedPackages: Schema.Array(Schema.String),
  missingPackages: Schema.Array(Schema.String),
  error: Schema.NullOr(Schema.String),
});
export type OfficeRuntimePythonStatus = typeof OfficeRuntimePythonStatus.Type;

export const OfficeRuntimeLibreOfficeStatus = Schema.Struct({
  available: Schema.Boolean,
  executablePath: Schema.NullOr(Schema.String),
  version: Schema.NullOr(Schema.String),
  installHint: Schema.String,
});
export type OfficeRuntimeLibreOfficeStatus = typeof OfficeRuntimeLibreOfficeStatus.Type;

export const OfficeRuntimeSkillsStatus = Schema.Struct({
  installed: Schema.Boolean,
  slugs: Schema.Array(Schema.String),
  projectedPaths: Schema.Array(Schema.String),
  skippedUserOwned: Schema.Array(Schema.String),
});
export type OfficeRuntimeSkillsStatus = typeof OfficeRuntimeSkillsStatus.Type;

export const OfficeRuntimeStatusResult = Schema.Struct({
  overallState: OfficeRuntimeOverallState,
  platform: OfficeRuntimePlatform,
  runtimeDir: Schema.String,
  scriptsDir: Schema.String,
  uv: OfficeRuntimeUvStatus,
  python: OfficeRuntimePythonStatus,
  libreOffice: OfficeRuntimeLibreOfficeStatus,
  skills: OfficeRuntimeSkillsStatus,
  sandbox: OfficeRuntimeSandboxStatus,
  updatedAt: IsoDateTime,
});
export type OfficeRuntimeStatusResult = typeof OfficeRuntimeStatusResult.Type;

export const OfficeRuntimeStatusInput = Schema.Struct({});
export type OfficeRuntimeStatusInput = typeof OfficeRuntimeStatusInput.Type;

export const OfficeRuntimePrepareInput = Schema.Struct({
  force: Schema.optional(Schema.Boolean),
  installSkills: Schema.optional(Schema.Boolean),
});
export type OfficeRuntimePrepareInput = typeof OfficeRuntimePrepareInput.Type;

export const OfficeRuntimeSkillsActionInput = Schema.Struct({});
export type OfficeRuntimeSkillsActionInput = typeof OfficeRuntimeSkillsActionInput.Type;

export const OfficeRuntimeSetupSandboxInput = Schema.Struct({
  windowsMode: Schema.optional(OfficeRuntimeWindowsSandboxMode),
});
export type OfficeRuntimeSetupSandboxInput = typeof OfficeRuntimeSetupSandboxInput.Type;

export const OfficeDocumentRenderedPage = Schema.Struct({
  pageNumber: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  path: TrimmedNonEmptyString,
  relativePath: TrimmedNonEmptyString,
  width: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  height: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
});
export type OfficeDocumentRenderedPage = typeof OfficeDocumentRenderedPage.Type;

export const OfficeDocumentPreviewResult = Schema.Struct({
  documentPath: TrimmedNonEmptyString,
  documentRelativePath: TrimmedNonEmptyString,
  pdfPath: Schema.optional(TrimmedNonEmptyString),
  pdfRelativePath: Schema.optional(TrimmedNonEmptyString),
  pageCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  renderedPages: Schema.Array(OfficeDocumentRenderedPage),
  montagePath: Schema.optional(TrimmedNonEmptyString),
  montageRelativePath: Schema.optional(TrimmedNonEmptyString),
  libreOfficeUsed: Schema.Boolean,
  sandboxBackend: OfficeRuntimeSandboxBackend,
  warnings: Schema.Array(Schema.String),
});
export type OfficeDocumentPreviewResult = typeof OfficeDocumentPreviewResult.Type;

export const OfficeDocumentFormulaError = Schema.Struct({
  sheet: Schema.String,
  cell: Schema.String,
  error: Schema.String,
  formula: Schema.optional(Schema.String),
});
export type OfficeDocumentFormulaError = typeof OfficeDocumentFormulaError.Type;

export const OfficeDocumentCheckResult = Schema.Struct({
  documentPath: TrimmedNonEmptyString,
  documentRelativePath: TrimmedNonEmptyString,
  format: Schema.Literals(["pptx", "docx", "xlsx"]),
  valid: Schema.Boolean,
  errors: Schema.Array(Schema.String),
  warnings: Schema.Array(Schema.String),
  stats: Schema.Record(Schema.String, Schema.Number),
  sandboxBackend: OfficeRuntimeSandboxBackend,
  recalculation: Schema.optional(
    Schema.Struct({
      recalculated: Schema.Boolean,
      libreOfficeUsed: Schema.Boolean,
      totalFormulas: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      errorsFound: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      formulaErrors: Schema.Array(OfficeDocumentFormulaError),
      warnings: Schema.Array(Schema.String),
    }),
  ),
});
export type OfficeDocumentCheckResult = typeof OfficeDocumentCheckResult.Type;

export const OfficeRuntimeErrorCode = Schema.Literals([
  "uv_not_found",
  "libreoffice_not_found",
  "python_not_ready",
  "sandbox_unavailable",
  "invalid_input",
  "path_out_of_bounds",
  "execution_failed",
  "timeout",
  "internal_error",
]);
export type OfficeRuntimeErrorCode = typeof OfficeRuntimeErrorCode.Type;

export class OfficeRuntimeError extends Schema.TaggedError<OfficeRuntimeError>()(
  "OfficeRuntimeError",
  {
    code: OfficeRuntimeErrorCode,
    message: Schema.String,
    installHint: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {}
