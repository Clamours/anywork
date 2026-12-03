import type { Messages } from "./en";

export const de: Messages = {
  layout: {
    defaultTitle: "AnyWork",
    defaultDescription:
      "AnyWork. Der Open-Source-Arbeitsbereich für KI-Agenten rund um Code, Office und tägliche Workflows.",
    socialImageAlt:
      "AnyWork: der Open-Source-Arbeitsbereich für KI-Agenten mit Claude Code, Codex, Cursor, OpenCode, Grok, Antigravity, Office-Add-ins und dauerhaften Bots.",
    homeLabel: "Startseite von AnyWork",
    navCapabilities: "Funktionen",
    navScenarios: "Multi-Device",
    download: "Download",
    starsLabel: "AnyWork auf GitHub einen Stern geben, {stars} Sterne",
    language: "Sprache",
    mitLicensed: "MIT-lizenziert",
    iosApp: "iOS",
    androidApp: "Android",
    terms: "Nutzungsbedingungen",
    privacy: "Datenschutz",
    security: "Sicherheit",
  },
  home: {
    title: "AnyWork | Der Open-Source-Arbeitsbereich für KI-Agenten",
    description:
      "AnyWork. Der Open-Source-Arbeitsbereich für Code, Office-Zusammenarbeit, dauerhafte Bots und Fernfreigaben.",
    heroLead: "Ein Open-Source-Arbeitsbereich,",
    heroPrefix: "für deinen ",
    heroWords: ["Code", "Tabellen", "Dokumente", "Alltag"],
    heroSuffix: "",
    heroSlotHint: "Klicken zum Wechseln",
    heroSub:
      "Steuere Claude Code, Codex, Cursor, OpenCode, Grok und Antigravity mit deinen bestehenden Abos. Arbeite direkt in Office, nutze dauerhafte Bots und gib am Handy frei.",
    downloadForMac: "Für macOS herunterladen",
    downloadForWindows: "Für Windows herunterladen",
    downloadForLinux: "Für Linux herunterladen",
    downloadForIos: "Für iOS herunterladen",
    downloadForAndroid: "Für Android herunterladen",
    secondaryDownload: "Alle Plattformen",
    sourceLink: "GitHub",
    officeAddinLink: "Office-Add-in",
    stageTabsLabel: "Produktansichten",
    inspectScreenshot: "Vollbild ansehen",
    closePreview: "Vorschau schließen",
    stageTabs: {
      workspace: "Workbench",
      coding: "Multi-Agent",
      bots: "Dauerhafte Bots",
    },
    stageAlts: {
      workspace:
        "Heller AnyWork-Arbeitsbereich mit Projekt-Space und interaktiver Excel-Budgettabelle",
      coding:
        "AnyWork Multi-Agent-Coding-Ansicht mit Projektbaum, Diff-Überblick und Live-Markdown-Vorschau",
      bots: "AnyWork-Ansicht für dauerhafte Bots mit aktivem Thread und geöffnetem SOUL.md-Inspektor",
    },
    capTitle: "Stark bei Code, natürlich für jede Aufgabe",
    capSub:
      "Vereine native Office-Zusammenarbeit, dauerhafte Bots, Ergebnisvorschauen und Git Worktrees in einem ruhigen, schnellen Arbeitsbereich.",
    capOffice: {
      badge: "Office-Add-in",
      title: "Direkt in Word, Excel und PowerPoint zusammenarbeiten",
      body: "Kein ständiges Kopieren. AnyWork verbindet deine lokalen Agenten direkt mit dem aktiven Dokument, liest Auswahl und Formeln und zeigt jede Änderung vor dem Schreiben.",
      excelAlt: "AnyWork Excel-Add-in-Seitenleiste bei der Analyse von Q4 Forecast.xlsx",
      wordAlt:
        "AnyWork Word-Add-in-Seitenleiste beim gemeinsamen Bearbeiten von Product Brief.docx",
    },
    capBots: {
      badge: "Dauerhafte Bots",
      title: "KI-Kollegen, die sich erinnern und im Takt bleiben",
      body: "Definiere jede Rolle in einer klaren SOUL.md-Datei. Bots beobachten aktive Spaces, führen Prüfungen nach Plan aus und pflegen lokalen Speicher mit Secret-Schutz.",
      shotAlt:
        "AnyWork Bots-Ansicht mit einem aktiven KI-Bot samt SOUL.md-Identitäts- und Speicherinspektor",
    },
    capOutputs: {
      badge: "Spaces & Ergebnisse",
      title: "Dokumente, Tabellen und Diffs in einer Bibliothek",
      body: "Jedes Ergebnis landet geordnet in deiner lokalen Ergebnisbibliothek. Öffne Markdown-Canvas, Excel-Mappen und Präsentationen ohne ständigen Fensterwechsel.",
      shotAlt:
        "AnyWork-Ergebnisbibliothek mit Projektergebnissen in Markdown, Excel, Word und PowerPoint",
    },
    capGit: {
      badge: "Natives Git",
      title: "Diffs prüfen und PR in einem Schritt öffnen",
      body: "Jeder Thread läuft in einem isolierten Git-Worktree mit Checkpoints nach jedem Schritt. Prüfe Inline-Diffs, stelle jederzeit wieder her und erstelle saubere PRs.",
      shotAlt:
        "AnyWork Git-Diff- und Code-Review-Ansicht mit geändertem Dateibaum und hervorgehobenem Quellcode",
    },
    scenariosTitle: "Am Schreibtisch starten, überall freigeben",
    scenariosSub:
      "Ein lokaler Server verbindet Desktop, Web, iOS, Android, MCP-Server und Zeitpläne sicher über LAN, Tailscale oder AnyWork Connect.",
    scenarios: {
      mobile: {
        tabTitle: "Mobile App",
        badge: "Fernfreigabe",
        title: "Unterwegs alles im Griff behalten",
        desc: "Starte eine Aufgabe vor der Pause. Lies Threads und Live-Diffs auf iOS oder Android und gib Befehle mit einem Tipp frei.",
        shotAlt: "AnyWork Mobile-Ansicht mit aktivem Workspace-Thread im klaren hellen Design",
      },
      mcp: {
        tabTitle: "MCP & Skills",
        badge: "Erweiterbar",
        title: "Offizielle MCP-Server per Klick verbinden",
        desc: "Verwalte wiederverwendbare Skills und Remote-MCP-Konnektoren zentral, damit GitHub, Linear und Team-Abläufe mit jedem Agenten funktionieren.",
        shotAlt: "AnyWork Customize-Ansicht mit dem MCP-Hub und offiziellen Remote-Konnektoren",
      },
      scheduled: {
        tabTitle: "Zeitpläne",
        badge: "Immer aktiv",
        title: "Briefings und Routinen automatisch planen",
        desc: "Starte mit Vorlagen für Morgen-Briefings, Wochenberichte, Budgetprüfungen oder Ordner-Zusammenfassungen. Alles läuft lokal nach deinem Plan.",
        shotAlt:
          "AnyWork-Ansicht für geplante Aufgaben mit Vorlagen für Briefings, Wochenberichte und Audits",
      },
      workbench: {
        tabTitle: "Dokument-Workbench",
        badge: "Geteilte Ansicht",
        title: "Live-Tabellen direkt neben dem Chat prüfen",
        desc: "Begutachte Excel-Mappen, Konzepte und Markdown-Specs in geteilter Ansicht neben dem Agenten-Gespräch ohne Kontextverlust.",
        shotAlt:
          "Geteilte AnyWork Dokument-Workbench mit interaktiver Excel-Mappe neben der Projekt-Seitenleiste",
      },
    },
    ecoTitle: "Deine bestehenden Abos, deine Werkzeuge",
    ecoSub:
      "Kein Token-Aufschlag. Verbinde die Agenten und Office-Werkzeuge auf deinem Rechner, vollständig offen unter MIT-Lizenz.",
    ecoFootnote: "Keine weiterverkauften Keys · Modellwechsel im Thread · MIT Open Source",
    ctaTitle: "AnyWork jetzt ausprobieren",
    ctaSub:
      "Kostenlos, Open Source und lokal zuerst. Verbinde deine bestehenden Abos und leg direkt los.",
    otherPlatforms: "Alle Plattformen",
    forkOnGithub: "Auf GitHub forken",
    copyCliLabel: "Installationsbefehl kopieren",
    copiedLabel: "Befehl kopiert",
  },
  download: {
    title: "AnyWork für macOS, Windows und Linux herunterladen | AnyWork",
    description:
      "Lade die offizielle Desktop-App von AnyWork für macOS, Windows oder Linux herunter, oder hol dir die Apps für iOS und Android. anywork.im ist die einzige offizielle Download-Seite.",
    breadcrumb: "Download",
    heading: "AnyWork herunterladen",
    channelLabel: "Release-Kanal",
    stable: "Stable",
    nightly: "Nightly",
    intelNote: "Mac mit Intel-Chip? {link}.",
    intelLink: "Lade den x64-Build herunter",
    armNote: "Auf ARM? Lade das {deb} oder {appimage} für arm64 herunter.",
    mobile: "Mobil",
    iphoneIpad: "iPhone & iPad",
    terminal: "Terminal",
    tryOnce: "Oder einmal ohne Installation ausprobieren:",
    allBuilds: "Alle Builds findest du auf der {link}",
    releasesPage: "GitHub-Releases-Seite",
    builtAgo: "Erstellt {age}",
    releasesFallback: "Releases",
  },
};
