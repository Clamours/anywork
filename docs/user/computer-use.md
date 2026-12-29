# Computer Use

Computer Use lets coding agents inspect and interact with native desktop applications on the
machine hosting your environment server, using the local MIT-licensed `cua-driver` runtime. It is
off by default and is intended for desktop apps that are not covered by the built-in preview
browser (`preview_*`), Office tools (`office_*`), or mobile simulators (`device_*`).

## Turn it on

1. Open **Settings → Computer Use** for the environment you want agents to control.
2. Turn on **Enable Computer Use**. If `cua-driver` is not bundled or on your `PATH`, T3 Code
   downloads and verifies the prebuilt binary on demand (or you can click **Download driver**).
3. On macOS, grant **Accessibility** and **Screen Recording** permissions to the desktop app (or
   to the terminal running `t3 serve`), then click **Refresh** to verify readiness.

## Approvals, app policy, and emergency stop

- **Per-app session approvals.** Outside Full access mode, the first write action against an
  application asks for confirmation (**Allow once**, **Allow for session**, or **Deny**). You can
  revoke session approvals at any time from the chat banner, the mobile thread card, or
  **Settings → Computer Use**.
- **Built-in protection and app lists.** Password managers and OS security prompts (such as
  Keychain Access, Apple Passwords, 1Password, Bitwarden, KeePassXC, UAC, and polkit) are always
  blocked and hidden from window listings. Use **Settings → Computer Use → Delivery & app policy**
  to block additional apps or switch to an explicit allowlist.
- **Exclusive lease and emergency stop.** Only one thread may hold desktop control at a time.
  While an agent holds a lease, press **⌘⇧Esc** on macOS (or **Ctrl+Alt+Shift+Esc** on Windows
  and Linux), or click **Emergency stop** in chat or Settings, to halt automation immediately,
  shut down the driver, and clear all session app approvals. Click **Resume** when ready.
- **Delivery modes.** Background delivery drives target windows without stealing focus where the
  OS supports it. Windows and native Wayland Linux sessions automatically fall back to foreground
  delivery.
- **Remote and linked environments.** You can monitor, approve, or stop an environment's Computer
  Use session from web or mobile clients paired to it, but linked remote environments cannot drive
  another machine's desktop.
- **Managed policy.** Administrators can disable Computer Use machine-wide by setting
  `limits.computerUse: false` in a [managed policy](./managed-policy.md).
