export type OfficeSavePhase = "idle" | "dirty" | "saving" | "saved" | "error";

export interface OfficeSaveSnapshot {
  readonly phase: OfficeSavePhase;
  readonly dirty: boolean;
  readonly saving: boolean;
  readonly lastSavedAt: number | null;
  readonly errorMessage: string | null;
}

export const INITIAL_OFFICE_SAVE_SNAPSHOT: OfficeSaveSnapshot = {
  phase: "idle",
  dirty: false,
  saving: false,
  lastSavedAt: null,
  errorMessage: null,
};

export interface OfficeSaveControllerOptions {
  readonly debounceMs: number;
  readonly isAutoSaveEnabled: () => boolean;
  readonly canSave: () => boolean;
  /** Imperatively exports the current editor bytes (returns null if editor not ready). */
  readonly exportBytes: () => Promise<Uint8Array | null>;
  /** Persists exported bytes to disk; may return exact post-write fileRevision. */
  readonly persistBytes: (
    bytes: Uint8Array,
  ) => Promise<{ readonly fileRevision?: string | undefined }>;
  readonly onStateChange: (snapshot: OfficeSaveSnapshot) => void;
  readonly onSaved?: (result: {
    readonly fileRevision?: string | undefined;
    readonly manual: boolean;
  }) => void;
  readonly onError?: (message: string, manual: boolean) => void;
}

/**
 * Single-flight serialized save controller for BetterOffice editors.
 * Deduplicates re-entrant `onSave` callbacks fired during imperative `.save()` exports.
 */
export class OfficeSaveController {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private changeRevision = 0;
  private confirmedRevision = 0;
  private lastChangeAt = 0;
  private saving = false;
  private isExporting = false;
  private disposed = false;
  private allowPersistAfterDispose = false;
  private pendingManualRerun = false;
  private inFlightPromise: Promise<boolean> | null = null;
  private snapshot: OfficeSaveSnapshot = INITIAL_OFFICE_SAVE_SNAPSHOT;

  constructor(private readonly options: OfficeSaveControllerOptions) {}

  get state(): OfficeSaveSnapshot {
    return this.snapshot;
  }

  get isDirty(): boolean {
    return this.changeRevision > this.confirmedRevision;
  }

  /** Marks the document modified and schedules a debounced auto-save when enabled. */
  markDirty(): void {
    if (this.disposed || !this.options.canSave()) return;
    this.changeRevision += 1;
    this.lastChangeAt = Date.now();
    this.emit({
      phase: this.saving ? "saving" : "dirty",
      dirty: true,
      saving: this.saving,
      lastSavedAt: this.snapshot.lastSavedAt,
      errorMessage: null,
    });
    if (!this.saving && this.options.isAutoSaveEnabled()) {
      this.schedule(this.options.debounceMs);
    }
  }

  /**
   * Called by BetterOffice's `onSave(bytes)` prop (e.g. clicking the editor's own toolbar save icon).
   * Ignored when triggered re-entrantly by our own `exportBytes()` call (DOCX & XLSX both fire
   * `onSave` inside imperative `.save()`).
   */
  handleEditorSaveCallback(bytes: Uint8Array): Promise<boolean> {
    if (this.disposed || this.isExporting) {
      return Promise.resolve(true);
    }
    return this.saveNow({ bytes, manual: true });
  }

  /** Immediately flushes edits through the single-flight queue. */
  saveNow(params?: {
    readonly bytes?: Uint8Array | undefined;
    readonly manual?: boolean | undefined;
  }): Promise<boolean> {
    if (this.disposed || !this.options.canSave()) {
      return Promise.resolve(false);
    }
    const manual = params?.manual ?? true;
    this.clearTimer();

    if (this.inFlightPromise !== null) {
      if (manual) {
        this.pendingManualRerun = true;
      }
      return this.inFlightPromise;
    }

    const run = this.executeSaveLoop(params?.bytes, manual).finally(() => {
      if (this.inFlightPromise === run) {
        this.inFlightPromise = null;
      }
    });
    this.inFlightPromise = run;
    return run;
  }

  /** Resets dirty state when the underlying disk file is reloaded or restored. */
  resetClean(): void {
    this.clearTimer();
    this.confirmedRevision = this.changeRevision;
    this.pendingManualRerun = false;
    this.emit({
      phase: "idle",
      dirty: false,
      saving: false,
      lastSavedAt: this.snapshot.lastSavedAt,
      errorMessage: null,
    });
  }

  /** Reconciles pending auto-save timers when editability or size policy changes. */
  syncPolicy(
    canSaveNow = this.options.canSave(),
    autoSaveNow = this.options.isAutoSaveEnabled(),
  ): void {
    if (this.disposed) return;
    if (!canSaveNow || !autoSaveNow) {
      this.clearTimer();
      return;
    }
    if (this.isDirty && !this.saving && this.timer === null) {
      this.schedule(this.options.debounceMs);
    }
  }

  /** Activates (or re-activates after React StrictMode cleanup) the save controller. */
  activate(): void {
    this.disposed = false;
    this.allowPersistAfterDispose = false;
    if (
      this.isDirty &&
      !this.saving &&
      this.options.canSave() &&
      this.options.isAutoSaveEnabled() &&
      this.timer === null
    ) {
      this.schedule(this.options.debounceMs);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.allowPersistAfterDispose = false;
    this.clearTimer();
  }

  /**
   * Disposes timers and future UI notifications while allowing an in-flight save or pending
   * auto-saveable dirty revision to finish persisting to disk. No-op when clean.
   */
  flushAndDispose(): Promise<boolean> {
    this.clearTimer();
    if (this.inFlightPromise !== null) {
      this.allowPersistAfterDispose = true;
      this.disposed = true;
      return this.inFlightPromise.catch(() => false);
    }
    if (this.isDirty && this.options.canSave() && this.options.isAutoSaveEnabled()) {
      this.disposed = true;
      this.allowPersistAfterDispose = true;
      const run = this.executeSaveLoop(undefined, false)
        .catch(() => false)
        .finally(() => {
          if (this.inFlightPromise === run) {
            this.inFlightPromise = null;
          }
        });
      this.inFlightPromise = run;
      return run;
    }
    this.disposed = true;
    this.allowPersistAfterDispose = false;
    return Promise.resolve(false);
  }

  private async executeSaveLoop(
    initialBytes: Uint8Array | undefined,
    initialManual: boolean,
  ): Promise<boolean> {
    let nextBytes = initialBytes;
    let manual = initialManual;
    let lastSucceeded = true;

    while (!this.disposed || this.allowPersistAfterDispose) {
      if (!this.options.canSave()) {
        return false;
      }
      // For automatic saves with no unconfirmed edits, nothing to do.
      // For explicit manual saves (or supplied bytes), allow saving even when clean.
      if (!manual && nextBytes === undefined && !this.isDirty) {
        return lastSucceeded;
      }

      this.saving = true;
      this.pendingManualRerun = false;
      const revisionAtStart = this.changeRevision;
      if (!this.disposed) {
        this.emit({
          phase: "saving",
          dirty: this.isDirty,
          saving: true,
          lastSavedAt: this.snapshot.lastSavedAt,
          errorMessage: null,
        });
      }

      let bytesToPersist: Uint8Array | null = nextBytes ?? null;
      nextBytes = undefined;

      try {
        if (bytesToPersist === null) {
          this.isExporting = true;
          try {
            bytesToPersist = await this.options.exportBytes();
          } finally {
            this.isExporting = false;
          }
        }
        if (this.disposed && !this.allowPersistAfterDispose) return false;
        if (bytesToPersist === null) {
          this.saving = false;
          if (!this.disposed) {
            this.emit({
              phase: this.isDirty ? "dirty" : "idle",
              dirty: this.isDirty,
              saving: false,
              lastSavedAt: this.snapshot.lastSavedAt,
              errorMessage: null,
            });
          }
          return false;
        }

        const result = await this.options.persistBytes(bytesToPersist);
        this.confirmedRevision = Math.max(this.confirmedRevision, revisionAtStart);
        this.saving = false;
        lastSucceeded = true;
        if (this.disposed) return true;
        const stillDirty = this.isDirty;
        const savedAt = Date.now();
        this.emit({
          phase: stillDirty ? "dirty" : "saved",
          dirty: stillDirty,
          saving: false,
          lastSavedAt: savedAt,
          errorMessage: null,
        });
        this.options.onSaved?.({ fileRevision: result.fileRevision, manual });

        if (this.pendingManualRerun) {
          manual = true;
          continue;
        }
        if (stillDirty && this.options.isAutoSaveEnabled()) {
          const remaining = Math.max(0, this.options.debounceMs - (Date.now() - this.lastChangeAt));
          this.schedule(remaining);
        }
        return true;
      } catch (cause: unknown) {
        this.isExporting = false;
        this.saving = false;
        lastSucceeded = false;
        if (this.disposed) return false;
        const message = cause instanceof Error ? cause.message : "Could not save changes.";
        this.emit({
          phase: "error",
          dirty: true,
          saving: false,
          lastSavedAt: this.snapshot.lastSavedAt,
          errorMessage: message,
        });
        this.options.onError?.(message, manual);
        return false;
      }
    }

    return lastSucceeded;
  }

  private schedule(delayMs: number): void {
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.disposed || !this.options.canSave() || !this.options.isAutoSaveEnabled()) return;
      if (!this.isDirty) return;
      void this.saveNow({ manual: false });
    }, delayMs);
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }

  private emit(next: OfficeSaveSnapshot): void {
    if (
      next.phase === this.snapshot.phase &&
      next.dirty === this.snapshot.dirty &&
      next.saving === this.snapshot.saving &&
      next.lastSavedAt === this.snapshot.lastSavedAt &&
      next.errorMessage === this.snapshot.errorMessage
    ) {
      return;
    }
    this.snapshot = next;
    this.options.onStateChange(next);
  }
}
