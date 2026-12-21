import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render, stubGlobal } from "../../../test/render";
import { NotificationSettings } from "./NotificationSettings";

const NOTIFICATION_AUTO_PROMPTED_KEY = "t3code:notification-permission-prompted:v1";

const state = vi.hoisted(() => ({
  mode: "notifications" as typeof DEFAULT_UNIFIED_SETTINGS.notificationMode,
  updateSettings: vi.fn(),
}));

vi.mock(import("./useScopedSettings"), async (original) => ({
  ...(await original()),
  useScopedSettings: ((selector?: (settings: typeof DEFAULT_UNIFIED_SETTINGS) => unknown) => {
    const settings = { ...DEFAULT_UNIFIED_SETTINGS, notificationMode: state.mode };
    return selector ? selector(settings) : settings;
  }) as never,
  useUpdateScopedSettings: (() => state.updateSettings) as never,
}));

function setup(options: {
  readonly mode?: typeof DEFAULT_UNIFIED_SETTINGS.notificationMode;
  readonly permission?: NotificationPermission;
  readonly isSecureContext?: boolean;
  readonly requestResult?: NotificationPermission;
}) {
  vi.clearAllMocks();
  const stack = new DisposableStack();
  window.localStorage.removeItem(NOTIFICATION_AUTO_PROMPTED_KEY);
  stack.defer(() => window.localStorage.removeItem(NOTIFICATION_AUTO_PROMPTED_KEY));
  state.mode = options.mode ?? DEFAULT_UNIFIED_SETTINGS.notificationMode;
  if (options.isSecureContext !== undefined) {
    stack.use(vi.spyOn(window, "isSecureContext", "get").mockReturnValue(options.isSecureContext));
  }
  const notificationStub = {
    permission: options.permission ?? ("default" as NotificationPermission),
    requestPermission: vi.fn(async (): Promise<NotificationPermission> => {
      const next = options.requestResult ?? "granted";
      notificationStub.permission = next;
      return next;
    }),
  };
  stack.use(stubGlobal("Notification", notificationStub));
  return {
    notificationStub,
    [Symbol.dispose]: () => stack.dispose(),
  };
}

describe("NotificationSettings", () => {
  it("shows permission status and an Allow notifications button when default, then clears after granting", async () => {
    using env = setup({ mode: "notifications", permission: "default", requestResult: "granted" });
    await using screen = await render(<NotificationSettings />);

    await expect
      .element(screen.getByText("Browser permission is required before system alerts can appear."))
      .toBeVisible();
    const allowButton = screen.getByRole("button", { name: "Allow notifications" });
    await expect.element(allowButton).toBeVisible();

    await userEvent.click(allowButton);

    expect(env.notificationStub.requestPermission).toHaveBeenCalledTimes(1);
    await expect
      .element(screen.getByRole("button", { name: "Allow notifications" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByText("Browser permission is required before system alerts can appear."))
      .not.toBeInTheDocument();
  });

  it("shows blocked status without an Allow button when browser notifications are denied", async () => {
    using _env = setup({ mode: "notifications", permission: "denied" });
    await using screen = await render(<NotificationSettings />);

    await expect
      .element(
        screen.getByText(
          "Notifications are blocked. Allow them in your browser or system settings to receive system alerts. Sound only is still available.",
        ),
      )
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Allow notifications" }))
      .not.toBeInTheDocument();
  });

  it("shows the HTTPS/desktop requirement when outside a secure context", async () => {
    using _env = setup({
      mode: "notifications",
      permission: "default",
      isSecureContext: false,
    });
    await using screen = await render(<NotificationSettings />);

    await expect
      .element(
        screen.getByText(
          "Notifications need a supported browser over HTTPS, or the desktop app. Sound only is still available.",
        ),
      )
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Allow notifications" }))
      .not.toBeInTheDocument();
  });
});
