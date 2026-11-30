export interface OfficeHotReloadState {
  /** Latest disk revision acknowledged by the viewer (including local saves). */
  readonly knownDiskRevision: string | null;
  /** Revision currently loaded in the viewer; changes trigger an in-place reload. */
  readonly viewerRevision: string | null;
  /** Disk revision detected while the user had unsaved edits, awaiting user action. */
  readonly pendingExternalRevision: string | null;
  /** Revision explicitly dismissed via "Keep my edits". */
  readonly dismissedRevision: string | null;
  /** Older disk revisions superseded by local saves; ignored while asset polling catches up. */
  readonly supersededLocalRevisions: readonly string[];
  /** Number of local save RPCs currently in flight so mid-save polls never race into a conflict. */
  readonly inFlightLocalSaves: number;
  /** Set when a disk revision was already absorbed while an in-flight local save was running. */
  readonly absorbedDuringInFlightSave: boolean;
  /** Set right after a local save so the matching disk revision is absorbed without reloading. */
  readonly awaitingLocalSaveRevision: boolean;
  /** Counter incremented on every automatic or accepted external hot-reload. */
  readonly syncCount: number;
}

const MAX_SUPERSEDED_LOCAL_REVISIONS = 8;

function appendSupersededRevision(
  existing: readonly string[],
  previous: string | null,
  next: string,
): readonly string[] {
  if (previous === null || previous === next || existing.includes(previous)) {
    return existing;
  }
  const updated = [...existing, previous];
  return updated.length > MAX_SUPERSEDED_LOCAL_REVISIONS
    ? updated.slice(-MAX_SUPERSEDED_LOCAL_REVISIONS)
    : updated;
}

export const INITIAL_OFFICE_HOT_RELOAD_STATE: OfficeHotReloadState = {
  knownDiskRevision: null,
  viewerRevision: null,
  pendingExternalRevision: null,
  dismissedRevision: null,
  supersededLocalRevisions: [],
  inFlightLocalSaves: 0,
  absorbedDuringInFlightSave: false,
  awaitingLocalSaveRevision: false,
  syncCount: 0,
};

/**
 * Reconciles a disk revision with editor state: absorbs local saves, auto-reloads clean editors,
 * and stages external updates as a conflict prompt when the editor has unsaved changes.
 */
export function reconcileOfficeDiskRevision(
  state: OfficeHotReloadState,
  diskRevision: string | null | undefined,
  isDirty: boolean,
): OfficeHotReloadState {
  if (diskRevision === undefined || diskRevision === null) {
    return state;
  }
  if (state.knownDiskRevision === null) {
    return {
      ...state,
      knownDiskRevision: diskRevision,
      viewerRevision: diskRevision,
      pendingExternalRevision: null,
      dismissedRevision: null,
      supersededLocalRevisions: [],
      absorbedDuringInFlightSave: false,
      awaitingLocalSaveRevision: false,
    };
  }
  if (diskRevision === state.knownDiskRevision) {
    return state.supersededLocalRevisions.length === 0
      ? state
      : { ...state, supersededLocalRevisions: [] };
  }
  if (state.supersededLocalRevisions.includes(diskRevision)) {
    return state;
  }
  if (state.inFlightLocalSaves > 0) {
    return {
      ...state,
      knownDiskRevision: diskRevision,
      pendingExternalRevision: null,
      dismissedRevision: null,
      supersededLocalRevisions: appendSupersededRevision(
        state.supersededLocalRevisions,
        state.knownDiskRevision,
        diskRevision,
      ),
      absorbedDuringInFlightSave: true,
      awaitingLocalSaveRevision: false,
    };
  }
  if (state.awaitingLocalSaveRevision) {
    return {
      ...state,
      knownDiskRevision: diskRevision,
      pendingExternalRevision: null,
      dismissedRevision: null,
      supersededLocalRevisions: [],
      absorbedDuringInFlightSave: false,
      awaitingLocalSaveRevision: false,
    };
  }
  if (!isDirty) {
    return {
      ...state,
      knownDiskRevision: diskRevision,
      viewerRevision: diskRevision,
      pendingExternalRevision: null,
      dismissedRevision: null,
      supersededLocalRevisions: [],
      syncCount: state.syncCount + 1,
    };
  }
  if (diskRevision === state.dismissedRevision || diskRevision === state.pendingExternalRevision) {
    return state;
  }
  return {
    ...state,
    pendingExternalRevision: diskRevision,
  };
}

/** Call immediately before initiating a workspace write so mid-save disk polls are absorbed cleanly. */
export function beginOfficeLocalSave(state: OfficeHotReloadState): OfficeHotReloadState {
  return {
    ...state,
    inFlightLocalSaves: state.inFlightLocalSaves + 1,
    absorbedDuringInFlightSave:
      state.inFlightLocalSaves === 0 ? false : state.absorbedDuringInFlightSave,
    pendingExternalRevision: null,
    dismissedRevision: null,
  };
}

/**
 * Call once a workspace write settles (succeeded or failed).
 * When `savedRevision` is provided (from `projects.writeFile`), we advance `knownDiskRevision`
 * to that exact post-write revision and record the previous revision as superseded so stale
 * pre-save `assetUrl` values never bounce the viewer backward before `refreshAssetUrl` catches up.
 */
export function finishOfficeLocalSave(
  state: OfficeHotReloadState,
  succeeded: boolean,
  savedRevision?: string,
): OfficeHotReloadState {
  const remaining = Math.max(0, state.inFlightLocalSaves - 1);
  const nextSuperseded =
    succeeded && savedRevision !== undefined
      ? appendSupersededRevision(
          state.supersededLocalRevisions,
          state.knownDiskRevision,
          savedRevision,
        )
      : state.supersededLocalRevisions;
  if (remaining > 0) {
    return {
      ...state,
      inFlightLocalSaves: remaining,
      supersededLocalRevisions: nextSuperseded,
      ...(succeeded && savedRevision !== undefined ? { knownDiskRevision: savedRevision } : {}),
    };
  }
  if (succeeded && savedRevision !== undefined) {
    return {
      ...state,
      knownDiskRevision: savedRevision,
      pendingExternalRevision: null,
      dismissedRevision: null,
      supersededLocalRevisions: nextSuperseded,
      inFlightLocalSaves: 0,
      absorbedDuringInFlightSave: false,
      awaitingLocalSaveRevision: false,
    };
  }
  return {
    ...state,
    inFlightLocalSaves: 0,
    absorbedDuringInFlightSave: false,
    awaitingLocalSaveRevision: succeeded && !state.absorbedDuringInFlightSave,
  };
}

export function markOfficeLocalSave(state: OfficeHotReloadState): OfficeHotReloadState {
  return {
    ...state,
    awaitingLocalSaveRevision: true,
    pendingExternalRevision: null,
    dismissedRevision: null,
  };
}

export function acceptOfficeExternalUpdate(state: OfficeHotReloadState): OfficeHotReloadState {
  const nextRevision = state.pendingExternalRevision;
  if (nextRevision === null) return state;
  return {
    ...state,
    knownDiskRevision: nextRevision,
    viewerRevision: nextRevision,
    pendingExternalRevision: null,
    dismissedRevision: null,
    supersededLocalRevisions: [],
    absorbedDuringInFlightSave: false,
    awaitingLocalSaveRevision: false,
    syncCount: state.syncCount + 1,
  };
}

export function dismissOfficeExternalUpdate(state: OfficeHotReloadState): OfficeHotReloadState {
  if (state.pendingExternalRevision === null) return state;
  return {
    ...state,
    dismissedRevision: state.pendingExternalRevision,
    pendingExternalRevision: null,
  };
}
