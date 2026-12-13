import { describe, expect, it, vi } from "vite-plus/test";

import { OfficeSaveController, type OfficeSaveSnapshot } from "./officeSaveController";

describe("OfficeSaveController", () => {
  it("debounces auto-save and deduplicates re-entrant editor onSave callbacks (DOCX/XLSX double-save fix)", async () => {
    vi.useFakeTimers();
    try {
      const persisted: Uint8Array[] = [];
      const states: OfficeSaveSnapshot[] = [];
      let controller!: OfficeSaveController;

      controller = new OfficeSaveController({
        debounceMs: 1_500,
        isAutoSaveEnabled: () => true,
        canSave: () => true,
        exportBytes: async () => {
          const bytes = new Uint8Array([1, 2, 3]);
          // Simulate DocxEditorRef.save() / XlsxAsyncEditorApi.save() invoking onSave re-entrantly.
          void controller.handleEditorSaveCallback(bytes);
          return bytes;
        },
        persistBytes: async (bytes) => {
          persisted.push(bytes);
          return { fileRevision: "rev-2" };
        },
        onStateChange: (snapshot) => states.push(snapshot),
      });

      controller.markDirty();
      expect(controller.state.dirty).toBe(true);
      expect(controller.state.phase).toBe("dirty");

      await vi.advanceTimersByTimeAsync(1_499);
      expect(persisted).toHaveLength(0);

      await vi.advanceTimersByTimeAsync(1);
      expect(persisted).toHaveLength(1);
      expect(controller.state.dirty).toBe(false);
      expect(controller.state.phase).toBe("saved");

      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("serializes edits that arrive mid-save and flushes a follow-up write", async () => {
    vi.useFakeTimers();
    try {
      let releaseFirst!: () => void;
      let exportCount = 0;
      const persisted: number[] = [];

      const controller = new OfficeSaveController({
        debounceMs: 500,
        isAutoSaveEnabled: () => true,
        canSave: () => true,
        exportBytes: async () => new Uint8Array([++exportCount]),
        persistBytes: async (bytes) => {
          persisted.push(bytes[0]!);
          if (persisted.length === 1) {
            await new Promise<void>((resolve) => {
              releaseFirst = resolve;
            });
          }
          return { fileRevision: `rev-${persisted.length + 1}` };
        },
        onStateChange: () => undefined,
      });

      controller.markDirty();
      const firstSave = controller.saveNow({ manual: true });
      await Promise.resolve();
      expect(persisted).toEqual([1]);

      // Edit arrives while the first write is still in flight.
      controller.markDirty();
      releaseFirst();
      await firstSave;

      // Still dirty because a newer edit arrived after revision 1 started.
      expect(controller.state.dirty).toBe(true);
      await vi.advanceTimersByTimeAsync(500);
      expect(persisted).toEqual([1, 2]);
      expect(controller.state.dirty).toBe(false);

      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("never auto-saves in manual-only mode (>15 MB) and preserves dirty state on failure", async () => {
    vi.useFakeTimers();
    try {
      let shouldFail = true;
      const persisted: Uint8Array[] = [];
      const errors: string[] = [];

      const controller = new OfficeSaveController({
        debounceMs: 500,
        isAutoSaveEnabled: () => false,
        canSave: () => true,
        exportBytes: async () => new Uint8Array([9, 9]),
        persistBytes: async (bytes) => {
          if (shouldFail) throw new Error("Disk full");
          persisted.push(bytes);
          return { fileRevision: "rev-ok" };
        },
        onStateChange: () => undefined,
        onError: (msg) => errors.push(msg),
      });

      controller.markDirty();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(persisted).toHaveLength(0);
      expect(controller.state.dirty).toBe(true);

      const failed = await controller.saveNow({ manual: true });
      expect(failed).toBe(false);
      expect(controller.state.phase).toBe("error");
      expect(controller.state.dirty).toBe(true);
      expect(errors).toEqual(["Disk full"]);

      shouldFail = false;
      const succeeded = await controller.saveNow({ manual: true });
      expect(succeeded).toBe(true);
      expect(controller.state.phase).toBe("saved");
      expect(controller.state.dirty).toBe(false);
      expect(persisted).toHaveLength(1);

      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reactivates cleanly after a React StrictMode dispose -> remount lifecycle", async () => {
    vi.useFakeTimers();
    try {
      const persisted: Uint8Array[] = [];
      const controller = new OfficeSaveController({
        debounceMs: 500,
        isAutoSaveEnabled: () => true,
        canSave: () => true,
        exportBytes: async () => new Uint8Array([4, 2]),
        persistBytes: async (bytes) => {
          persisted.push(bytes);
          return { fileRevision: "rev-strict" };
        },
        onStateChange: () => undefined,
      });

      // Simulate React StrictMode mount -> simulated unmount -> real remount.
      controller.activate();
      controller.dispose();
      controller.activate();

      controller.markDirty();
      expect(controller.state.dirty).toBe(true);
      await vi.advanceTimersByTimeAsync(500);
      expect(persisted).toHaveLength(1);
      expect(controller.state.phase).toBe("saved");
      expect(controller.state.dirty).toBe(false);

      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("flushAndDispose flushes pending auto-save edits without emitting post-dispose UI updates and skips clean/manual-only docs", async () => {
    const persisted: number[] = [];
    const onStateChange = vi.fn();
    const onSaved = vi.fn();
    let releaseExport!: (bytes: Uint8Array) => void;

    const inFlightController = new OfficeSaveController({
      debounceMs: 1_500,
      isAutoSaveEnabled: () => true,
      canSave: () => true,
      exportBytes: () =>
        new Promise<Uint8Array>((resolve) => {
          releaseExport = resolve;
        }),
      persistBytes: async (bytes) => {
        persisted.push(bytes[0]!);
        return { fileRevision: "rev-flushed" };
      },
      onStateChange,
      onSaved,
    });

    // Clean StrictMode unmount does not trigger a write.
    inFlightController.activate();
    expect(await inFlightController.flushAndDispose()).toBe(false);
    expect(persisted).toEqual([]);
    inFlightController.activate();

    // Pending dirty auto-save flushes on unmount even after dispose.
    inFlightController.markDirty();
    const statesBeforeDispose = onStateChange.mock.calls.length;
    const flushPromise = inFlightController.flushAndDispose();
    releaseExport(new Uint8Array([7]));
    expect(await flushPromise).toBe(true);
    expect(persisted).toEqual([7]);
    expect(onStateChange.mock.calls.length).toBe(statesBeforeDispose);
    expect(onSaved).not.toHaveBeenCalled();

    // Manual-only documents do not auto-flush on dispose.
    const manualController = new OfficeSaveController({
      debounceMs: 1_500,
      isAutoSaveEnabled: () => false,
      canSave: () => true,
      exportBytes: async () => new Uint8Array([8]),
      persistBytes: async (bytes) => {
        persisted.push(bytes[0]!);
        return { fileRevision: "rev-manual" };
      },
      onStateChange: () => undefined,
    });
    manualController.markDirty();
    expect(await manualController.flushAndDispose()).toBe(false);
    expect(persisted).toEqual([7]);
  });
});
