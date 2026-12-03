import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const SOUND_SECONDS = 0.6;

const audio = { currentTime: 0, started: 0 };

class FakeAudioContext {
  state = "running";
  destination = {};
  get currentTime() {
    return audio.currentTime;
  }
  resume() {
    return Promise.resolve();
  }
  decodeAudioData() {
    return Promise.resolve({ duration: SOUND_SECONDS });
  }
  createBufferSource() {
    return {
      buffer: null,
      connect() {},
      start() {
        audio.started += 1;
      },
    };
  }
}

async function loadUnlocked() {
  const notifications = await import("./threadNotifications");
  notifications.unlockNotificationAudio();
  return notifications;
}

beforeEach(() => {
  vi.resetModules();
  audio.currentTime = 0;
  audio.started = 0;
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(0) })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("playNotificationSound", () => {
  it("preloads both sounds on unlock and reuses them for playback", async () => {
    const { unlockNotificationAudio, playNotificationSound } = await loadUnlocked();
    expect(fetch).toHaveBeenCalledTimes(2);
    unlockNotificationAudio();
    await playNotificationSound("completion", () => true);
    await playNotificationSound("input", () => true);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(audio.started).toBe(2);
  });

  it("retries failed preloads on an alert rather than every gesture", async () => {
    vi.mocked(fetch).mockRejectedValue(new Error("offline"));
    const { unlockNotificationAudio, playNotificationSound } = await loadUnlocked();
    await playNotificationSound("completion", () => true);
    expect(fetch).toHaveBeenCalledTimes(2);

    unlockNotificationAudio();
    expect(fetch).toHaveBeenCalledTimes(2);

    vi.mocked(fetch).mockResolvedValue(new Response(new ArrayBuffer(0)));
    await playNotificationSound("completion", () => true);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(audio.started).toBe(1);
  });

  it("plays one sound for threads that complete together", async () => {
    const { playNotificationSound } = await loadUnlocked();

    await Promise.all(
      Array.from({ length: 4 }, () => playNotificationSound("completion", () => true)),
    );

    expect(audio.started).toBe(1);
  });

  it("still plays an input alert over a completion sound", async () => {
    const { playNotificationSound } = await loadUnlocked();
    await playNotificationSound("completion", () => true);

    await playNotificationSound("input", () => true);

    expect(audio.started).toBe(2);
  });

  it("leaves the slot free when a sound is turned off before it plays", async () => {
    const { playNotificationSound } = await loadUnlocked();
    await playNotificationSound("completion", () => false);

    await playNotificationSound("completion", () => true);

    expect(audio.started).toBe(1);
  });
});

describe("desktop notification permission", () => {
  function stubNotificationEnv(options: {
    readonly isSecureContext?: boolean;
    readonly permission?: NotificationPermission | undefined;
    readonly requestPermission?: () => Promise<NotificationPermission>;
  }) {
    const storage = new Map<string, string>();
    vi.stubGlobal("window", {
      isSecureContext: options.isSecureContext ?? true,
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value);
        },
        removeItem: (key: string) => {
          storage.delete(key);
        },
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    if (options.permission === undefined) {
      vi.stubGlobal("Notification", undefined);
    } else {
      vi.stubGlobal("Notification", {
        permission: options.permission,
        requestPermission:
          options.requestPermission ??
          vi.fn(async () => options.permission as NotificationPermission),
      });
    }
    return { storage };
  }

  it("reports unsupported when outside a secure context or without Notification API", async () => {
    const { getDesktopNotificationPermission } = await import("./threadNotifications");

    stubNotificationEnv({ isSecureContext: false, permission: "default" });
    expect(getDesktopNotificationPermission()).toBe("unsupported");

    stubNotificationEnv({ isSecureContext: true, permission: undefined });
    expect(getDesktopNotificationPermission()).toBe("unsupported");
  });

  it("deduplicates concurrent permission requests, marks auto-prompted, and notifies subscribers", async () => {
    let resolvePermission!: (value: NotificationPermission) => void;
    const requestPermission = vi.fn(
      () =>
        new Promise<NotificationPermission>((resolve) => {
          resolvePermission = resolve;
        }),
    );
    stubNotificationEnv({ permission: "default", requestPermission });
    const notifications = await import("./threadNotifications");

    const listener = vi.fn();
    const unsubscribe = notifications.subscribeDesktopNotificationPermission(listener);
    expect(notifications.hasAutoPromptedNotificationPermission()).toBe(false);

    const first = notifications.requestDesktopNotificationPermission();
    const second = notifications.requestDesktopNotificationPermission();
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(notifications.hasAutoPromptedNotificationPermission()).toBe(true);

    (globalThis.Notification as { permission: NotificationPermission }).permission = "granted";
    resolvePermission("granted");

    await expect(Promise.all([first, second])).resolves.toEqual(["granted", "granted"]);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(notifications.getDesktopNotificationPermission()).toBe("granted");
    unsubscribe();
  });

  it("returns unavailable when the browser rejects Notification.requestPermission", async () => {
    const requestPermission = vi.fn(async () => {
      throw new Error("blocked");
    });
    stubNotificationEnv({ permission: "default", requestPermission });
    const { requestDesktopNotificationPermission } = await import("./threadNotifications");

    await expect(requestDesktopNotificationPermission()).resolves.toBe("unavailable");
  });
});
