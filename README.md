<p align="center">
  <a href="https://anywork.im">
    <img src="./assets/prod/anywork-white-web-icon-192x192.png" width="80" height="80" alt="AnyWork logo" />
  </a>
</p>

<h1 align="center">AnyWork</h1>

<p align="center">The open-source AI agent workspace for code, Office, and daily workflows.</p>

<p align="center">
  <a href="https://anywork.im"><strong>Website</strong></a> ·
  <a href="https://anywork.im/download"><strong>Download</strong></a> ·
  <a href="https://apps.apple.com/us/app/anywork/id6787819824">iOS</a> ·
  <a href="https://play.google.com/store/apps/details?id=im.anywork.mobile">Android</a> ·
  <a href="https://app.anywork.im">Web</a> ·
  <a href="./docs/README.md">Docs</a> ·
  <a href="https://discord.gg/jn4EGJjrvv">Discord</a>
</p>

<p align="center">
  <a href="https://anywork.im">
    <img src="./.github/readme/hero.webp" width="100%" alt="AnyWork desktop workspace showing a project space alongside a live Excel spreadsheet, paired with AnyWork Mobile" />
  </a>
</p>

AnyWork runs the AI agents on your machine and gives them one fast, calm workspace. Orchestrate coding threads, co-edit live inside Word, Excel, and PowerPoint, run persistent Bots with local memory, and approve the next step from your phone.

It works with Claude Code, Codex, Cursor, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, and any [ACP](./docs/user/providers-acp.md) agent. If an agent is set up on your computer, AnyWork can control it.

## What you get

- **Your subscriptions.** AnyWork does not resell tokens. It drives the agents you are already signed in to.
- **Every agent in one place.** Change models in the middle of a thread. Let Claude hand a task to Codex.
- **Native Office co-editing.** Connect your local agents directly to Word, Excel, and PowerPoint with Track Changes review and formula auditing before writing.
- **Persistent AI Bots.** Define roles in `SOUL.md`, automate scheduled checks, and build local persistent memory with secret protection.
- **Spaces & Outputs library.** Inspect Markdown Canvas, Excel workbooks, Word proposals, PowerPoint decks, PDFs, and diffs in one workspace.
- **Desktop, web, and phone.** One server, and every client shows the same threads. There are apps for iOS and Android.
- **Remote ready.** Run agents on any machine. Connect over your local network, Tailscale, or [AnyWork Connect](./docs/user/remote-access.md).
- **Git built in.** Each thread can work in its own worktree. Review the diff, then commit, push, and open a pull request with one button.
- **Fast & open.** Performance is a feature here. MIT licensed: if you don't like something, fork it.

## Inside AnyWork

<table>
  <tr>
    <td width="50%" align="center">
      <a href="https://anywork.im/#office-collab">
        <img src="./.github/readme/office.webp" width="100%" alt="AnyWork native Excel and Word Office Add-in sidebars" />
      </a>
      <br />
      <strong>Native Office Add-ins</strong><br />
      <sub>Co-edit inside Word, Excel, and PowerPoint with live review</sub>
    </td>
    <td width="50%" align="center">
      <a href="https://anywork.im/#capabilities">
        <img src="./.github/readme/bots.webp" width="100%" alt="AnyWork Persistent Bots workspace with SOUL.md identity and memory inspector" />
      </a>
      <br />
      <strong>Persistent Bots &amp; SOUL.md</strong><br />
      <sub>Scheduled AI coworkers with local persistent memory</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <a href="https://anywork.im/#capabilities">
        <img src="./.github/readme/outputs.webp" width="100%" alt="AnyWork Spaces and Outputs library across Markdown, Excel, Word, and PowerPoint" />
      </a>
      <br />
      <strong>Spaces &amp; Outputs Library</strong><br />
      <sub>Every document, sheet, and artifact indexed in one place</sub>
    </td>
    <td width="50%" align="center">
      <a href="https://anywork.im/#git">
        <img src="./.github/readme/git.webp" width="100%" alt="AnyWork Git worktree diff and inline code review" />
      </a>
      <br />
      <strong>Native Git &amp; Diff Review</strong><br />
      <sub>Isolated worktrees, per-turn checkpoints, and one-click PRs</sub>
    </td>
  </tr>
</table>

## Install

### Desktop app

[Download AnyWork](https://anywork.im/download) for macOS, Windows, or Linux. You can also use a package manager:

| Platform       | Command                                                              |
| -------------- | -------------------------------------------------------------------- |
| macOS          | `brew install --cask anywork`                                        |
| Windows        | `winget install AnyWork.AnyWork` or `scoop install extras/t3code`    |
| Arch Linux     | `yay -S anywork-bin`                                                 |
| Nix            | `nix profile add github:NixOS/nixpkgs/nixos-unstable#t3code`         |
| Debian, Ubuntu | `.deb` from [Releases](https://github.com/Clamours/anywork/releases) |

### Command line

This installs the `t3` command. Run `t3` to start the server and open the web app.

```bash
curl -fsSL https://anywork.im/install.sh | sh
```

On Windows, in PowerShell:

```powershell
irm https://anywork.im/install.ps1 | iex
```

To try it once without an install, run `npx t3@latest`.

### Phone

Get the app from the [App Store](https://apps.apple.com/us/app/anywork/id6787819824) or [Google Play](https://play.google.com/store/apps/details?id=im.anywork.mobile). Then follow [remote access](./docs/user/remote-access.md) to connect it to your computer.

### Sign in to an agent

AnyWork needs one agent that is installed and signed in. For example, install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login`, or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`.

[Provider setup](./docs/user/install.md#providers) has the steps for each agent. [Install AnyWork](./docs/user/install.md) covers nightly builds, AppImage, WSL, and NixOS.

## "Wait, what are you selling me?"

Nothing. We built AnyWork because we wanted the best possible workspace for working with AI agents across code, documents, and daily routines. We were inspired by existing solutions like the Codex desktop app, Conductor, Claude Desktop, and Cursor Glass, but none met our bar.

We wanted something performant, remote-ready, and truly open. If we ever go the wrong direction, you have everything you need to fork and build the tool that you want.

## Documentation

- [Install and first run](./docs/user/install.md)
- [Remote access from a phone or another machine](./docs/user/remote-access.md)
- [Permission modes](./docs/user/permission-modes.md)
- [Source control](./docs/user/source-control.md)
- [Connect outside agents over MCP](./docs/user/outside-agents.md)
- [FAQ](./docs/user/faq.md)

[All docs](./docs/README.md) has the full list.

## Contributing

We have limited review capacity. Small, focused fixes are the most likely to be merged. Features need an approved discussion first.

- Read [CONTRIBUTING.md](./CONTRIBUTING.md) before you report a bug or open a pull request.
- Put feature requests in [Ideas](https://github.com/Clamours/anywork/discussions/categories/ideas).
- Build from source with the [development runbook](./docs/operations/development.md#first-checkout). The [architecture overview](./docs/internals/overview.md) explains how it works.
- Get help in [Discord](https://discord.gg/jn4EGJjrvv).

## License

[MIT](./LICENSE)

AnyWork is derived from [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools Inc., originally licensed under the MIT License. See [LICENSE](./LICENSE) for full copyright and license notices.
