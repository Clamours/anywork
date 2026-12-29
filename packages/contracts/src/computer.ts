import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  SecretRef,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

export const COMPUTER_DRIVER_BINARY_NAME_UNIX = "cua-driver" as const;
export const COMPUTER_DRIVER_BINARY_NAME_WIN = "cua-driver.exe" as const;
export const ANYWORK_CUA_DRIVER_PATH_ENV = "ANYWORK_CUA_DRIVER_PATH" as const;
export const CUA_DRIVER_REMOTE_BASE_URL = "https://assets.anywork.im/cua-driver";
export const CUA_DRIVER_RELEASE_VERSION = "0.88.0";
export const COMPUTER_APPROVAL_TIMEOUT_MS = 5 * 60_000;
export const COMPUTER_SNAPSHOT_MAX_TEXT_CHARS = 20_000;

export const ComputerDriverRemoteTarget = Schema.Literals([
  "darwin-arm64",
  "darwin-x64",
  "linux-x64",
  "linux-arm64",
  "win32-x64",
  "win32-arm64",
]);
export type ComputerDriverRemoteTarget = typeof ComputerDriverRemoteTarget.Type;

/**
 * Optional compile-time pinned SHA-256 digests for prebuilt R2 cua-driver archives;
 * when omitted, clients still require a matching HTTPS `.sha256` sidecar before extracting.
 */
export const CUA_DRIVER_PINNED_SHA256: Readonly<
  Partial<Record<ComputerDriverRemoteTarget, string>>
> = {};

export function resolveComputerDriverRemoteTarget(
  platform: string,
  arch: string,
): ComputerDriverRemoteTarget | null {
  const normalizedPlatform =
    platform === "mac" ? "darwin" : platform === "win" ? "win32" : platform;
  const candidate = `${normalizedPlatform}-${arch}`;
  switch (candidate) {
    case "darwin-arm64":
    case "darwin-x64":
    case "linux-x64":
    case "linux-arm64":
    case "win32-x64":
    case "win32-arm64":
      return candidate;
    default:
      return null;
  }
}

export function computerDriverRemoteArchiveName(target: ComputerDriverRemoteTarget): string {
  return `cua-driver-${target}.tar.gz`;
}

export function computerDriverRemoteArchiveUrl(input: {
  readonly target: ComputerDriverRemoteTarget;
  readonly baseUrl?: string | undefined;
  readonly version?: string | undefined;
}): string {
  const base = (input.baseUrl ?? CUA_DRIVER_REMOTE_BASE_URL).replace(/\/+$/, "");
  const version = (input.version ?? CUA_DRIVER_RELEASE_VERSION).replace(/^\/+|\/+$/g, "");
  return `${base}/${version}/${computerDriverRemoteArchiveName(input.target)}`;
}

export function computerDriverRemoteArchiveHashUrl(input: {
  readonly target: ComputerDriverRemoteTarget;
  readonly baseUrl?: string | undefined;
  readonly version?: string | undefined;
}): string {
  return `${computerDriverRemoteArchiveUrl(input)}.sha256`;
}

export const ComputerDriverRemoteManifestEntry = Schema.Struct({
  file: TrimmedNonEmptyString,
  sha256: TrimmedNonEmptyString,
  byteLength: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type ComputerDriverRemoteManifestEntry = typeof ComputerDriverRemoteManifestEntry.Type;

export const ComputerDriverRemoteManifest = Schema.Struct({
  version: TrimmedNonEmptyString,
  generatedAt: IsoDateTime,
  targets: Schema.Record(Schema.String, ComputerDriverRemoteManifestEntry),
});
export type ComputerDriverRemoteManifest = typeof ComputerDriverRemoteManifest.Type;

export const ComputerDeliveryMode = Schema.Literals(["background", "foreground"]);
export type ComputerDeliveryMode = typeof ComputerDeliveryMode.Type;

export const ComputerAppPolicyMode = Schema.Literals(["allowlist", "blocklist"]);
export type ComputerAppPolicyMode = typeof ComputerAppPolicyMode.Type;

export const ComputerUseSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  deliveryMode: ComputerDeliveryMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("background" as const)),
  ),
  appPolicyMode: ComputerAppPolicyMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("blocklist" as const)),
  ),
  allowedApps: Schema.Array(TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  blockedApps: Schema.Array(TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
});
export type ComputerUseSettings = typeof ComputerUseSettings.Type;

export const DEFAULT_COMPUTER_USE_SETTINGS: ComputerUseSettings = Schema.decodeSync(
  ComputerUseSettings,
)({});

export const ComputerUseSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  deliveryMode: Schema.optionalKey(ComputerDeliveryMode),
  appPolicyMode: Schema.optionalKey(ComputerAppPolicyMode),
  allowedApps: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  blockedApps: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
});
export type ComputerUseSettingsPatch = typeof ComputerUseSettingsPatch.Type;

export const ComputerRuntimePlatform = Schema.Literals(["darwin", "win32", "linux", "other"]);
export type ComputerRuntimePlatform = typeof ComputerRuntimePlatform.Type;

export const ComputerDriverBinarySource = Schema.Literals([
  "override",
  "bundled",
  "remote",
  "path",
  "missing",
]);
export type ComputerDriverBinarySource = typeof ComputerDriverBinarySource.Type;

export const ComputerDriverDownloadStage = Schema.Literals([
  "downloading",
  "verifying",
  "extracting",
]);
export type ComputerDriverDownloadStage = typeof ComputerDriverDownloadStage.Type;

export const ComputerDriverDownloadProgress = Schema.Struct({
  stage: ComputerDriverDownloadStage,
  downloadedBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  totalBytes: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});
export type ComputerDriverDownloadProgress = typeof ComputerDriverDownloadProgress.Type;

export const ComputerLinuxDisplayServer = Schema.Literals([
  "x11",
  "xwayland",
  "wayland",
  "unknown",
]);
export type ComputerLinuxDisplayServer = typeof ComputerLinuxDisplayServer.Type;

export const ComputerMacTccOwnerHint = Schema.Literals(["desktop-app", "terminal", "unknown"]);
export type ComputerMacTccOwnerHint = typeof ComputerMacTccOwnerHint.Type;

export const ComputerRuntimePermissions = Schema.Struct({
  accessibility: Schema.NullOr(Schema.Boolean),
  screenRecording: Schema.NullOr(Schema.Boolean),
  macTccOwnerHint: Schema.optional(ComputerMacTccOwnerHint),
  uiaReady: Schema.NullOr(Schema.Boolean),
  linuxDisplayServer: Schema.optional(ComputerLinuxDisplayServer),
  atSpiReady: Schema.NullOr(Schema.Boolean),
});
export type ComputerRuntimePermissions = typeof ComputerRuntimePermissions.Type;

export const ComputerRuntimeCapabilities = Schema.Struct({
  backgroundDelivery: Schema.Boolean,
  accessibilityTree: Schema.Boolean,
  screenshot: Schema.Boolean,
});
export type ComputerRuntimeCapabilities = typeof ComputerRuntimeCapabilities.Type;

export const ComputerRuntimeStatus = Schema.Struct({
  available: Schema.Boolean,
  platform: ComputerRuntimePlatform,
  binarySource: ComputerDriverBinarySource,
  binaryPath: Schema.NullOr(Schema.String),
  remoteAvailable: Schema.Boolean,
  provisioning: Schema.Boolean,
  downloadProgress: Schema.NullOr(ComputerDriverDownloadProgress),
  version: Schema.NullOr(Schema.String),
  permissions: ComputerRuntimePermissions,
  capabilities: ComputerRuntimeCapabilities,
  effectiveDeliveryMode: ComputerDeliveryMode,
  degradedReason: Schema.NullOr(Schema.String),
  diagnostics: Schema.Array(Schema.String),
  checkedAt: IsoDateTime,
});
export type ComputerRuntimeStatus = typeof ComputerRuntimeStatus.Type;

export const ComputerApprovalId = TrimmedNonEmptyString.pipe(Schema.brand("ComputerApprovalId"));
export type ComputerApprovalId = typeof ComputerApprovalId.Type;

export const ComputerAppIdentityKey = TrimmedNonEmptyString;
export type ComputerAppIdentityKey = typeof ComputerAppIdentityKey.Type;

export const ComputerApprovalDecision = Schema.Literals([
  "allow_once",
  "allow_app_for_session",
  "deny",
]);
export type ComputerApprovalDecision = typeof ComputerApprovalDecision.Type;

export const ComputerLeaseSummary = Schema.Struct({
  threadId: ThreadId,
  appName: Schema.NullOr(Schema.String),
  appKey: Schema.NullOr(ComputerAppIdentityKey),
  acquiredAt: IsoDateTime,
  lastActionAt: IsoDateTime,
});
export type ComputerLeaseSummary = typeof ComputerLeaseSummary.Type;

export const ComputerPendingApproval = Schema.Struct({
  approvalId: ComputerApprovalId,
  threadId: ThreadId,
  appName: Schema.String,
  appKey: ComputerAppIdentityKey,
  windowTitle: Schema.NullOr(Schema.String),
  action: Schema.String,
  summary: Schema.String,
  createdAt: IsoDateTime,
});
export type ComputerPendingApproval = typeof ComputerPendingApproval.Type;

export const ComputerThreadSessionGrant = Schema.Struct({
  threadId: ThreadId,
  appKeys: Schema.Array(ComputerAppIdentityKey),
});
export type ComputerThreadSessionGrant = typeof ComputerThreadSessionGrant.Type;

export const ComputerAutomationStateSnapshot = Schema.Struct({
  enabled: Schema.Boolean,
  managedDeniedBy: Schema.NullOr(Schema.String),
  paused: Schema.Boolean,
  pauseReason: Schema.NullOr(Schema.String),
  activeLease: Schema.NullOr(ComputerLeaseSummary),
  pendingApprovals: Schema.Array(ComputerPendingApproval),
  sessionGrants: Schema.Array(ComputerThreadSessionGrant),
  effectiveDeliveryMode: ComputerDeliveryMode,
  updatedAt: IsoDateTime,
});
export type ComputerAutomationStateSnapshot = typeof ComputerAutomationStateSnapshot.Type;

export const ComputerRuntimeStatusInput = Schema.Struct({
  refresh: Schema.optional(Schema.Boolean),
});
export type ComputerRuntimeStatusInput = typeof ComputerRuntimeStatusInput.Type;

export const ComputerRuntimePrepareInput = Schema.Struct({
  force: Schema.optional(Schema.Boolean),
});
export type ComputerRuntimePrepareInput = typeof ComputerRuntimePrepareInput.Type;

export const ComputerEmergencyStopInput = Schema.Struct({
  reason: Schema.optional(TrimmedNonEmptyString),
});
export type ComputerEmergencyStopInput = typeof ComputerEmergencyStopInput.Type;

export const ComputerResumeInput = Schema.Struct({});
export type ComputerResumeInput = typeof ComputerResumeInput.Type;

export const ComputerRespondApprovalInput = Schema.Struct({
  approvalId: ComputerApprovalId,
  decision: ComputerApprovalDecision,
});
export type ComputerRespondApprovalInput = typeof ComputerRespondApprovalInput.Type;

export const ComputerRevokeSessionGrantsInput = Schema.Struct({
  threadId: Schema.optional(ThreadId),
  appKey: Schema.optional(ComputerAppIdentityKey),
});
export type ComputerRevokeSessionGrantsInput = typeof ComputerRevokeSessionGrantsInput.Type;

export const ComputerSubscribeStateInput = Schema.Struct({});
export type ComputerSubscribeStateInput = typeof ComputerSubscribeStateInput.Type;

export const ComputerWindowBounds = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
});
export type ComputerWindowBounds = typeof ComputerWindowBounds.Type;

export const ComputerWindowInfo = Schema.Struct({
  windowId: Schema.String,
  pid: Schema.Int,
  appName: Schema.String,
  appKey: ComputerAppIdentityKey,
  bundleId: Schema.optional(Schema.NullOr(Schema.String)),
  title: Schema.String,
  bounds: Schema.optional(ComputerWindowBounds),
  isFrontmost: Schema.optional(Schema.Boolean),
  isMinimized: Schema.optional(Schema.Boolean),
});
export type ComputerWindowInfo = typeof ComputerWindowInfo.Type;

export const ComputerStatusToolInput = Schema.Struct({
  refresh: Schema.optional(Schema.Boolean),
});
export type ComputerStatusToolInput = typeof ComputerStatusToolInput.Type;

export const ComputerStatusToolResult = Schema.Struct({
  enabled: Schema.Boolean,
  paused: Schema.Boolean,
  pauseReason: Schema.NullOr(Schema.String),
  runtime: ComputerRuntimeStatus,
  activeLease: Schema.NullOr(ComputerLeaseSummary),
  ownedByCaller: Schema.Boolean,
  sessionAllowedApps: Schema.Array(ComputerAppIdentityKey),
});
export type ComputerStatusToolResult = typeof ComputerStatusToolResult.Type;

export const ComputerListWindowsInput = Schema.Struct({
  pid: Schema.optional(Schema.Int),
  appName: Schema.optional(TrimmedNonEmptyString),
});
export type ComputerListWindowsInput = typeof ComputerListWindowsInput.Type;

export const ComputerListWindowsResult = Schema.Struct({
  windows: Schema.Array(ComputerWindowInfo),
  hiddenProtectedCount: NonNegativeInt,
});
export type ComputerListWindowsResult = typeof ComputerListWindowsResult.Type;

export const ComputerCoordinateSpace = Schema.Struct({
  width: Schema.Number.check(Schema.isGreaterThan(0)),
  height: Schema.Number.check(Schema.isGreaterThan(0)),
});
export type ComputerCoordinateSpace = typeof ComputerCoordinateSpace.Type;

export const ComputerCaptureRegion = Schema.Struct({
  x: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
  y: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
  width: Schema.Number.check(Schema.isGreaterThan(0)),
  height: Schema.Number.check(Schema.isGreaterThan(0)),
});
export type ComputerCaptureRegion = typeof ComputerCaptureRegion.Type;

export const ComputerSnapshotInput = Schema.Struct({
  windowId: Schema.optional(TrimmedNonEmptyString),
  pid: Schema.optional(Schema.Int),
  query: Schema.optional(TrimmedNonEmptyString),
  maxElements: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
  includeImage: Schema.optional(Schema.Boolean),
  save: Schema.optional(Schema.Boolean),
  since: Schema.optional(TrimmedNonEmptyString),
  region: Schema.optional(ComputerCaptureRegion),
  captureId: Schema.optional(TrimmedNonEmptyString),
  coordinateSpace: Schema.optional(ComputerCoordinateSpace),
});
export type ComputerSnapshotInput = typeof ComputerSnapshotInput.Type;

export const ComputerSnapshotScreenshot = Schema.Struct({
  mimeType: Schema.Literal("image/png"),
  data: Schema.optional(Schema.String),
  width: Schema.Int,
  height: Schema.Int,
});
export type ComputerSnapshotScreenshot = typeof ComputerSnapshotScreenshot.Type;

export const ComputerSnapshotResult = Schema.Struct({
  window: Schema.NullOr(ComputerWindowInfo),
  snapshotId: Schema.optional(Schema.NullOr(Schema.String)),
  captureId: Schema.optional(Schema.NullOr(Schema.String)),
  sinceStatus: Schema.optional(Schema.NullOr(Schema.String)),
  accessibilityTree: Schema.String,
  truncated: Schema.Boolean,
  screenshot: Schema.optional(ComputerSnapshotScreenshot),
  screenshotPath: Schema.optional(Schema.String),
});
export type ComputerSnapshotResult = typeof ComputerSnapshotResult.Type;

export const ComputerActAction = Schema.Literals([
  "click",
  "double_click",
  "right_click",
  "move",
  "drag",
  "scroll",
  "type",
  "press",
  "hotkey",
]);
export type ComputerActAction = typeof ComputerActAction.Type;

export const ComputerActInput = Schema.Struct({
  action: ComputerActAction,
  windowId: Schema.optional(TrimmedNonEmptyString),
  pid: Schema.optional(Schema.Int),
  elementToken: Schema.optional(TrimmedNonEmptyString),
  x: Schema.optional(Schema.Number),
  y: Schema.optional(Schema.Number),
  toX: Schema.optional(Schema.Number),
  toY: Schema.optional(Schema.Number),
  deltaX: Schema.optional(Schema.Number),
  deltaY: Schema.optional(Schema.Number),
  text: Schema.optional(Schema.String),
  secretRef: Schema.optional(SecretRef),
  key: Schema.optional(TrimmedNonEmptyString),
  keys: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  deliveryMode: Schema.optional(ComputerDeliveryMode),
  captureId: Schema.optional(TrimmedNonEmptyString),
  coordinateSpace: Schema.optional(ComputerCoordinateSpace),
  timeoutMs: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 500, maximum: 60_000 }))),
});
export type ComputerActInput = typeof ComputerActInput.Type;

export const ComputerActResult = Schema.Struct({
  ok: Schema.Literal(true),
  action: ComputerActAction,
  appName: Schema.String,
  appKey: ComputerAppIdentityKey,
  deliveryMode: ComputerDeliveryMode,
  summary: Schema.String,
  effect: Schema.optional(Schema.String),
  recommendedDeliveryMode: Schema.optional(ComputerDeliveryMode),
  note: Schema.optional(Schema.String),
});
export type ComputerActResult = typeof ComputerActResult.Type;

export const ComputerBatchStep = Schema.Struct({
  action: ComputerActAction,
  elementToken: Schema.optional(TrimmedNonEmptyString),
  x: Schema.optional(Schema.Number),
  y: Schema.optional(Schema.Number),
  toX: Schema.optional(Schema.Number),
  toY: Schema.optional(Schema.Number),
  deltaX: Schema.optional(Schema.Number),
  deltaY: Schema.optional(Schema.Number),
  text: Schema.optional(Schema.String),
  secretRef: Schema.optional(SecretRef),
  key: Schema.optional(TrimmedNonEmptyString),
  keys: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  deliveryMode: Schema.optional(ComputerDeliveryMode),
  captureId: Schema.optional(TrimmedNonEmptyString),
  coordinateSpace: Schema.optional(ComputerCoordinateSpace),
});
export type ComputerBatchStep = typeof ComputerBatchStep.Type;

export const ComputerBatchInput = Schema.Struct({
  windowId: Schema.optional(TrimmedNonEmptyString),
  pid: Schema.optional(Schema.Int),
  steps: Schema.Array(ComputerBatchStep).check(Schema.isMinLength(1), Schema.isMaxLength(32)),
  deliveryMode: Schema.optional(ComputerDeliveryMode),
  foregroundFallback: Schema.optional(Schema.Boolean),
  delayMs: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2_000 }))),
  observe: Schema.optional(Schema.Boolean),
  timeoutMs: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 60_000 })),
  ),
});
export type ComputerBatchInput = typeof ComputerBatchInput.Type;

export const ComputerBatchObservation = Schema.Struct({
  snapshotId: Schema.optional(Schema.NullOr(Schema.String)),
  accessibilityTree: Schema.String,
  truncated: Schema.Boolean,
});
export type ComputerBatchObservation = typeof ComputerBatchObservation.Type;

export const ComputerBatchResult = Schema.Struct({
  ok: Schema.Literal(true),
  appName: Schema.String,
  appKey: ComputerAppIdentityKey,
  deliveryMode: ComputerDeliveryMode,
  completedSteps: NonNegativeInt,
  summary: Schema.String,
  observation: Schema.optional(ComputerBatchObservation),
  note: Schema.optional(Schema.String),
});
export type ComputerBatchResult = typeof ComputerBatchResult.Type;

export const ComputerWaitInput = Schema.Struct({
  windowId: Schema.optional(TrimmedNonEmptyString),
  pid: Schema.optional(Schema.Int),
  appName: Schema.optional(TrimmedNonEmptyString),
  titleContains: Schema.optional(TrimmedNonEmptyString),
  query: Schema.optional(TrimmedNonEmptyString),
  waitMs: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 30_000 }))),
  timeoutMs: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 500, maximum: 30_000 }))),
});
export type ComputerWaitInput = typeof ComputerWaitInput.Type;

export const ComputerWaitResult = Schema.Struct({
  matched: Schema.Boolean,
  window: Schema.NullOr(ComputerWindowInfo),
  detail: Schema.String,
});
export type ComputerWaitResult = typeof ComputerWaitResult.Type;

export const ComputerAppAction = Schema.Literals(["launch", "focus", "hide", "quit"]);
export type ComputerAppAction = typeof ComputerAppAction.Type;

export const ComputerAppInput = Schema.Struct({
  action: ComputerAppAction,
  appName: Schema.optional(TrimmedNonEmptyString),
  bundleId: Schema.optional(TrimmedNonEmptyString),
  windowId: Schema.optional(TrimmedNonEmptyString),
  pid: Schema.optional(Schema.Int),
});
export type ComputerAppInput = typeof ComputerAppInput.Type;

export const ComputerAppResult = Schema.Struct({
  ok: Schema.Literal(true),
  action: ComputerAppAction,
  appName: Schema.String,
  appKey: ComputerAppIdentityKey,
});
export type ComputerAppResult = typeof ComputerAppResult.Type;

export const ComputerReleaseInput = Schema.Struct({
  revokeSessionGrants: Schema.optional(Schema.Boolean),
});
export type ComputerReleaseInput = typeof ComputerReleaseInput.Type;

export const ComputerReleaseResult = Schema.Struct({
  released: Schema.Boolean,
});
export type ComputerReleaseResult = typeof ComputerReleaseResult.Type;

export class ComputerAutomationUnavailableError extends Schema.TaggedError<ComputerAutomationUnavailableError>()(
  "ComputerAutomationUnavailableError",
  {
    capability: Schema.Literal("computer"),
    environmentId: EnvironmentId,
    threadId: Schema.optional(ThreadId),
    providerSessionId: Schema.optional(Schema.String),
    providerInstanceId: Schema.optional(ProviderInstanceId),
  },
) {
  override get message(): string {
    return "Computer Use is not available for this session. Enable Computer Use in Settings and start a new turn.";
  }
}

export const ComputerAutomationDisabledReason = Schema.Literals([
  "setting_disabled",
  "managed_policy",
  "linked_caller_denied",
  "paused",
]);
export type ComputerAutomationDisabledReason = typeof ComputerAutomationDisabledReason.Type;

export class ComputerAutomationDisabledError extends Schema.TaggedError<ComputerAutomationDisabledError>()(
  "ComputerAutomationDisabledError",
  {
    reason: ComputerAutomationDisabledReason,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export const ComputerAutomationDriverErrorCode = Schema.Literals([
  "binary_missing",
  "download_failed",
  "permission_denied",
  "spawn_failed",
  "timeout",
  "protocol_error",
  "execution_failed",
  "unsupported_platform",
]);
export type ComputerAutomationDriverErrorCode = typeof ComputerAutomationDriverErrorCode.Type;

export class ComputerAutomationDriverError extends Schema.TaggedError<ComputerAutomationDriverError>()(
  "ComputerAutomationDriverError",
  {
    code: ComputerAutomationDriverErrorCode,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export const ComputerAutomationPolicyErrorCode = Schema.Literals([
  "protected_app",
  "not_in_allowlist",
  "in_blocklist",
  "plan_mode_readonly",
]);
export type ComputerAutomationPolicyErrorCode = typeof ComputerAutomationPolicyErrorCode.Type;

export class ComputerAutomationPolicyError extends Schema.TaggedError<ComputerAutomationPolicyError>()(
  "ComputerAutomationPolicyError",
  {
    code: ComputerAutomationPolicyErrorCode,
    appName: Schema.optional(Schema.String),
    appKey: Schema.optional(Schema.String),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export class ComputerAutomationLeaseConflictError extends Schema.TaggedError<ComputerAutomationLeaseConflictError>()(
  "ComputerAutomationLeaseConflictError",
  {
    holderThreadId: ThreadId,
    appName: Schema.NullOr(Schema.String),
  },
) {
  override get message(): string {
    const target = this.appName ? ` on ${this.appName}` : "";
    return `Desktop control is currently held by thread ${this.holderThreadId}${target}. Wait for it to release or stop it first.`;
  }
}

export const ComputerAutomationApprovalErrorCode = Schema.Literals([
  "denied",
  "timeout",
  "interrupted",
  "not_found",
]);
export type ComputerAutomationApprovalErrorCode = typeof ComputerAutomationApprovalErrorCode.Type;

export class ComputerAutomationApprovalError extends Schema.TaggedError<ComputerAutomationApprovalError>()(
  "ComputerAutomationApprovalError",
  {
    code: ComputerAutomationApprovalErrorCode,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export class ComputerAutomationInvalidInputError extends Schema.TaggedError<ComputerAutomationInvalidInputError>()(
  "ComputerAutomationInvalidInputError",
  {
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export const ComputerAutomationError = Schema.Union([
  ComputerAutomationUnavailableError,
  ComputerAutomationDisabledError,
  ComputerAutomationDriverError,
  ComputerAutomationPolicyError,
  ComputerAutomationLeaseConflictError,
  ComputerAutomationApprovalError,
  ComputerAutomationInvalidInputError,
]);
export type ComputerAutomationError = typeof ComputerAutomationError.Type;
