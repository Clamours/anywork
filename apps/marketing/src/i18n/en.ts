// Source strings. Every other locale must provide the same shape (see `Messages`).
// `{name}` placeholders are filled at render time and must survive translation.
export const en = {
  layout: {
    defaultTitle: "AnyWork",
    defaultDescription:
      "AnyWork. The open-source AI agent workspace for code, Office, and daily workflows.",
    socialImageAlt:
      "AnyWork: the open-source AI agent workspace supporting Claude Code, Codex, Cursor, OpenCode, Grok, Antigravity, Office add-ins, and persistent Bots.",
    homeLabel: "AnyWork home",
    navCapabilities: "Capabilities",
    navScenarios: "Multi-Surface",
    download: "Download",
    starsLabel: "Star AnyWork on GitHub, {stars} stars",
    language: "Language",
    mitLicensed: "MIT licensed",
    iosApp: "iOS",
    androidApp: "Android",
    terms: "Terms",
    privacy: "Privacy",
    security: "Security",
  },
  home: {
    title: "AnyWork | The open-source AI agent workspace",
    description:
      "AnyWork. The open-source AI agent workspace for code, Office, persistent Bots, and multi-device workflows.",
    heroLead: "One open-source workspace,",
    heroPrefix: "let AI handle your ",
    heroWords: ["code", "sheets", "docs", "routines"],
    heroSuffix: "",
    heroSlotHint: "Click to switch scenario",
    heroSub:
      "Run Claude Code, Codex, Cursor, OpenCode, Grok, and Antigravity with your own subscriptions. Co-edit inside Office, run persistent Bots, and approve from your phone.",
    downloadForMac: "Download for macOS",
    downloadForWindows: "Download for Windows",
    downloadForLinux: "Download for Linux",
    downloadForIos: "Download for iOS",
    downloadForAndroid: "Download for Android",
    secondaryDownload: "All platforms",
    sourceLink: "GitHub",
    officeAddinLink: "Office Add-in",
    stageTabsLabel: "Product views",
    inspectScreenshot: "Inspect full screenshot",
    closePreview: "Close preview",
    stageTabs: {
      workspace: "Workbench",
      coding: "Multi-Agent",
      bots: "Persistent Bots",
    },
    stageAlts: {
      workspace:
        "AnyWork light-mode workspace pairing a project space with a live interactive Excel spreadsheet",
      coding:
        "AnyWork multi-agent coding view with project tree, diff summary, and live Markdown preview",
      bots: "AnyWork persistent Bots workspace with an AI coworker thread and the SOUL.md inspector",
    },
    capTitle: "Built for code, natural for every desk task",
    capSub:
      "Bring native Office collaboration, persistent Bots, deliverable previews, and Git worktrees together into one quiet, fast workspace.",
    capOffice: {
      badge: "Office Add-in",
      title: "Co-edit directly inside Word, Excel, and PowerPoint",
      body: "Skip copy-paste loops. AnyWork connects your local agents to the active document, reads selections and formulas in place, and previews every revision before writing.",
      excelAlt:
        "AnyWork Excel Add-in sidebar co-editing Q4 Forecast.xlsx with quick analysis actions",
      wordAlt:
        "AnyWork Word Add-in sidebar co-editing Product Brief.docx with Track Changes support",
    },
    capBots: {
      badge: "Persistent Bots",
      title: "AI coworkers that remember and stay on schedule",
      body: "Define each Bot's role in a plain SOUL.md file. They watch active projects, run recurring checks, and maintain local persistent memory with built-in secret protection.",
      shotAlt:
        "AnyWork Bots workspace showing an active AI Bot with its SOUL.md identity and memory inspector",
    },
    capOutputs: {
      badge: "Spaces & Outputs",
      title: "Documents, sheets, and diffs in one library",
      body: "Every deliverable produced by an agent lands neatly in your local Outputs library. Open Markdown Canvas, Excel workbooks, Word proposals, and decks without juggling windows.",
      shotAlt:
        "AnyWork Outputs library listing project deliverables across Markdown, Excel, Word, and PowerPoint formats",
    },
    capGit: {
      badge: "Native Git",
      title: "Review diffs and open a PR in one step",
      body: "Each thread works in an isolated Git worktree with automatic checkpoints on every turn. Inspect inline diffs, restore anytime, and push a clean pull request.",
      shotAlt:
        "AnyWork Git diff and code review view showing changed file tree and syntax-highlighted source inspection",
    },
    scenariosTitle: "Start at your desk, approve anywhere",
    scenariosSub:
      "One local server connects desktop, web, iOS, Android, MCP servers, and scheduled runs over LAN, Tailscale, or AnyWork Connect.",
    scenarios: {
      mobile: {
        tabTitle: "Mobile Companion",
        badge: "Remote Approval",
        title: "Stay in control away from your desk",
        desc: "Kick off a multi-agent task before stepping out. Read full threads and live diffs on iOS or Android and approve commands with a single tap.",
        shotAlt: "AnyWork mobile view showing an active workspace thread in crisp light mode",
      },
      mcp: {
        tabTitle: "MCP & Skills",
        badge: "Extensible",
        title: "Connect official MCP servers in one click",
        desc: "Manage reusable Skills, plugins, and remote MCP connectors in Customize so GitHub, Linear, and team playbooks work across every agent.",
        shotAlt:
          "AnyWork Customize view displaying the MCP Hub and official remote connectors catalog",
      },
      scheduled: {
        tabTitle: "Scheduled Tasks",
        badge: "Always On",
        title: "Automate briefings and routine checks",
        desc: "Start from built-in templates for morning briefings, weekly digests, budget audits, or folder summaries. Every run executes locally on your schedule.",
        shotAlt:
          "AnyWork Scheduled Tasks view featuring templates for morning briefings, weekly digests, and budget audits",
      },
      workbench: {
        tabTitle: "Document Workbench",
        badge: "Split Context",
        title: "Inspect live spreadsheets beside the chat",
        desc: "Review multi-sheet Excel workbooks, proposals, and Markdown specs in a split pane alongside your agent conversation without leaving the workspace.",
        shotAlt:
          "AnyWork split-pane document workbench displaying an interactive Excel workbook beside the project sidebar",
      },
    },
    ecoTitle: "Bring your own subscriptions",
    ecoSub:
      "Zero token markup. Plug in the coding agents and Office tools already on your machine, backed by open MIT-licensed source.",
    ecoFootnote: "No keys resold · Switch models mid-thread · MIT open source",
    ctaTitle: "Try AnyWork today",
    ctaSub:
      "Free, open source, and local-first. Connect the subscriptions you already pay for and put your agents to work.",
    otherPlatforms: "All platforms",
    forkOnGithub: "Fork on GitHub",
    copyCliLabel: "Copy install command",
    copiedLabel: "Copied install command",
  },
  download: {
    title: "Download AnyWork for macOS, Windows, and Linux | AnyWork",
    description:
      "Download the official AnyWork desktop app for macOS, Windows, or Linux, or get the iOS and Android apps. anywork.im is the only official download site.",
    breadcrumb: "Download",
    heading: "Download AnyWork",
    channelLabel: "Release channel",
    stable: "Stable",
    nightly: "Nightly",
    intelNote: "On an Intel Mac? {link}.",
    intelLink: "Download the x64 build",
    armNote: "On ARM? Download the arm64 {deb} or {appimage}.",
    mobile: "Mobile",
    iphoneIpad: "iPhone & iPad",
    terminal: "Terminal",
    tryOnce: "Or try it once without installing:",
    allBuilds: "All builds are on the {link}",
    releasesPage: "GitHub releases page",
    builtAgo: "Built {age}",
    releasesFallback: "Releases",
  },
};

type Widen<T> = T extends string
  ? string
  : T extends ReadonlyArray<infer Item>
    ? ReadonlyArray<Widen<Item>>
    : { readonly [Key in keyof T]: Widen<T[Key]> };

export type Messages = Widen<typeof en>;
