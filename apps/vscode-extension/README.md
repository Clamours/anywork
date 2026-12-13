# AnyWork for VS Code

Run AnyWork's AI agent workspace directly inside VS Code, Cursor, and Remote-SSH windows.

## Features

- **Sidebar & Editor Tab Views**: Open AnyWork in the Activity Bar (`Cmd+Shift+L` / `Ctrl+Shift+L`) or pop any thread out into a full VS Code Editor Tab.
- **Side Questions Beside (`Cmd+Alt+L` / `Ctrl+Alt+L`)**: Fork the active thread into a side chat panel (`ViewColumn.Beside`) even while the main agent run is still streaming, switch between side question tabs, and merge findings back into the parent thread.
- **Multi-Provider Model & Permission Picker**: Switch between Claude Code, Codex, Cursor, OpenCode, Antigravity, Grok, Kiro, Pi, and ACP agents mid-thread with reasoning effort traits, favorites, Plan mode, and permission levels.
- **Native IDE Context**: Automatic active file & selection tracking, `@` workspace file mentions, `/` actions & server skills, clickable `file:line` citations (contained strictly to the open workspace), one-click code insertion at cursor, and editor context menu actions.
- **Rich Markdown, LaTeX Math & Live Progress**: Full KaTeX equation rendering, GFM tables (copy as Markdown or CSV), collapsible reasoning & tool outputs, live Todo/Plan checklist cards with elapsed timer, context window ring gauge, and interactive runtime approval & question cards.
- **Remote-SSH & Local Auto-Discovery**: The extension host manages one shared WebSocket RPC connection per VS Code window, auto-discovers running local AnyWork Desktop/CLI servers from `server-runtime.json`, supports one-click CLI pairing, and works cleanly across Remote-SSH, LAN, and Tailscale.

## Build & Install

```bash
# Build extension host + webview bundle
vp run build:vscode

# Package installable .vsix archive
vp run dist:vscode:vsix

# Install into VS Code
code --install-extension apps/vscode-extension/dist/anywork-vscode-0.1.0.vsix
```

## Development

1. Start an AnyWork server (`vp run dev` or `t3` or AnyWork Desktop).
2. Run `vp run build:vscode`.
3. Open this repository in VS Code and launch the Extension Development Host with `--extensionDevelopmentPath=apps/vscode-extension`.
