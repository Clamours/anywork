import { describe, expect, it } from "vite-plus/test";
import {
  acceptOfficeExternalUpdate,
  beginOfficeLocalSave,
  dismissOfficeExternalUpdate,
  finishOfficeLocalSave,
  INITIAL_OFFICE_HOT_RELOAD_STATE,
  markOfficeLocalSave,
  reconcileOfficeDiskRevision,
} from "./officeHotReload.logic";

describe("officeHotReload.logic", () => {
  it("initializes cleanly on first revision and ignores duplicate observations", () => {
    const first = reconcileOfficeDiskRevision(INITIAL_OFFICE_HOT_RELOAD_STATE, "rev-1", false);
    expect(first.knownDiskRevision).toBe("rev-1");
    expect(first.viewerRevision).toBe("rev-1");
    expect(first.pendingExternalRevision).toBeNull();
    expect(first.syncCount).toBe(0);

    const same = reconcileOfficeDiskRevision(first, "rev-1", false);
    expect(same).toBe(first);
  });

  it("auto hot-reloads in-place when AI edits the file and the editor has no unsaved changes", () => {
    const first = reconcileOfficeDiskRevision(INITIAL_OFFICE_HOT_RELOAD_STATE, "rev-1", false);
    const updated = reconcileOfficeDiskRevision(first, "rev-2", false);

    expect(updated.knownDiskRevision).toBe("rev-2");
    expect(updated.viewerRevision).toBe("rev-2");
    expect(updated.pendingExternalRevision).toBeNull();
    expect(updated.syncCount).toBe(1);
  });

  it("protects unsaved edits on external change and supports both reload and keep-my-edits", () => {
    const first = reconcileOfficeDiskRevision(INITIAL_OFFICE_HOT_RELOAD_STATE, "rev-1", false);
    const conflict = reconcileOfficeDiskRevision(first, "rev-2", true);

    expect(conflict.viewerRevision).toBe("rev-1");
    expect(conflict.pendingExternalRevision).toBe("rev-2");
    expect(conflict.syncCount).toBe(0);

    // Dismissing "Keep my edits" hides rev-2 without nagging on the same revision.
    const dismissed = dismissOfficeExternalUpdate(conflict);
    expect(dismissed.pendingExternalRevision).toBeNull();
    expect(reconcileOfficeDiskRevision(dismissed, "rev-2", true)).toBe(dismissed);

    // An even newer disk edit (rev-3) alerts again.
    const newerConflict = reconcileOfficeDiskRevision(dismissed, "rev-3", true);
    expect(newerConflict.pendingExternalRevision).toBe("rev-3");

    // Accepting "Reload latest" advances viewerRevision and increments syncCount.
    const accepted = acceptOfficeExternalUpdate(newerConflict);
    expect(accepted.knownDiskRevision).toBe("rev-3");
    expect(accepted.viewerRevision).toBe("rev-3");
    expect(accepted.pendingExternalRevision).toBeNull();
    expect(accepted.syncCount).toBe(1);
  });

  it("absorbs the revision produced by a local save without triggering a redundant reload", () => {
    const first = reconcileOfficeDiskRevision(INITIAL_OFFICE_HOT_RELOAD_STATE, "rev-1", false);
    const saving = markOfficeLocalSave(first);
    const afterOwnSave = reconcileOfficeDiskRevision(saving, "rev-2", false);

    expect(afterOwnSave.knownDiskRevision).toBe("rev-2");
    expect(afterOwnSave.viewerRevision).toBe("rev-1");
    expect(afterOwnSave.awaitingLocalSaveRevision).toBe(false);
    expect(afterOwnSave.syncCount).toBe(0);

    // A subsequent AI edit (rev-3) still auto hot-reloads normally.
    const afterAiEdit = reconcileOfficeDiskRevision(afterOwnSave, "rev-3", false);
    expect(afterAiEdit.viewerRevision).toBe("rev-3");
    expect(afterAiEdit.syncCount).toBe(1);
  });

  it("absorbs a disk revision polled mid-save without surfacing a false conflict or swallowing later external edits", () => {
    const first = reconcileOfficeDiskRevision(INITIAL_OFFICE_HOT_RELOAD_STATE, "rev-1", false);
    const inFlight = beginOfficeLocalSave(first);
    const polledMidSave = reconcileOfficeDiskRevision(inFlight, "rev-2", true);
    expect(polledMidSave.pendingExternalRevision).toBeNull();
    expect(polledMidSave.knownDiskRevision).toBe("rev-2");
    expect(polledMidSave.viewerRevision).toBe("rev-1");

    const finished = finishOfficeLocalSave(polledMidSave, true);
    expect(finished.awaitingLocalSaveRevision).toBe(false);

    // Next external AI edit MUST still reload because rev-2 was already absorbed mid-save.
    const nextAiEdit = reconcileOfficeDiskRevision(finished, "rev-3", false);
    expect(nextAiEdit.viewerRevision).toBe("rev-3");
    expect(nextAiEdit.syncCount).toBe(1);
  });

  it("advances knownDiskRevision deterministically when finishOfficeLocalSave receives exact savedRevision", () => {
    const first = reconcileOfficeDiskRevision(INITIAL_OFFICE_HOT_RELOAD_STATE, "rev-1", false);
    const inFlight = beginOfficeLocalSave(first);
    const finished = finishOfficeLocalSave(inFlight, true, "rev-2");

    expect(finished.knownDiskRevision).toBe("rev-2");
    expect(finished.viewerRevision).toBe("rev-1");
    expect(finished.awaitingLocalSaveRevision).toBe(false);
    expect(finished.syncCount).toBe(0);

    // Stale pre-save revision still in useAssetUrlState before refreshAssetUrl settles is ignored.
    expect(reconcileOfficeDiskRevision(finished, "rev-1", false)).toBe(finished);

    // Back-to-back local saves before polling catches up ignore all superseded revisions.
    const secondFinished = finishOfficeLocalSave(beginOfficeLocalSave(finished), true, "rev-3");
    expect(reconcileOfficeDiskRevision(secondFinished, "rev-1", false)).toBe(secondFinished);
    expect(reconcileOfficeDiskRevision(secondFinished, "rev-2", false)).toBe(secondFinished);

    // Polling our latest saved revision clears superseded history with zero reload.
    const caughtUp = reconcileOfficeDiskRevision(secondFinished, "rev-3", false);
    expect(caughtUp.viewerRevision).toBe("rev-1");
    expect(caughtUp.syncCount).toBe(0);
    expect(caughtUp.supersededLocalRevisions).toEqual([]);

    // An immediate external edit right after our save is NEVER swallowed.
    const externalAfterSave = reconcileOfficeDiskRevision(caughtUp, "rev-4", false);
    expect(externalAfterSave.viewerRevision).toBe("rev-4");
    expect(externalAfterSave.syncCount).toBe(1);
  });
});
