import type { Messages } from "./en";

export const fr: Messages = {
  layout: {
    defaultTitle: "AnyWork",
    defaultDescription:
      "AnyWork. L'espace de travail open source pour agents IA : code, Office et tâches quotidiennes.",
    socialImageAlt:
      "AnyWork : l'espace de travail open source pour agents IA avec Claude Code, Codex, Cursor, OpenCode, Grok, Antigravity, compléments Office et Bots persistants.",
    homeLabel: "Accueil AnyWork",
    navCapabilities: "Capacités",
    navScenarios: "Multi-appareils",
    download: "Télécharger",
    starsLabel: "Mettre une étoile à AnyWork sur GitHub, {stars} étoiles",
    language: "Langue",
    mitLicensed: "Licence MIT",
    iosApp: "iOS",
    androidApp: "Android",
    terms: "Conditions",
    privacy: "Confidentialité",
    security: "Sécurité",
  },
  home: {
    title: "AnyWork | L'espace de travail open source pour agents IA",
    description:
      "AnyWork. L'espace de travail open source pour le code, Office en direct, les Bots persistants et la validation mobile.",
    heroLead: "Un espace open source,",
    heroPrefix: "laissez l'IA gérer vos ",
    heroWords: ["codes", "tableurs", "textes", "routines"],
    heroSuffix: "",
    heroSlotHint: "Cliquer pour changer",
    heroSub:
      "Pilotez Claude Code, Codex, Cursor, OpenCode, Grok et Antigravity avec vos propres abonnements. Coéditez dans Office, lancez des Bots persistants et validez sur mobile.",
    downloadForMac: "Télécharger pour macOS",
    downloadForWindows: "Télécharger pour Windows",
    downloadForLinux: "Télécharger pour Linux",
    downloadForIos: "Télécharger pour iOS",
    downloadForAndroid: "Télécharger pour Android",
    secondaryDownload: "Toutes les plateformes",
    sourceLink: "GitHub",
    officeAddinLink: "Complément Office",
    stageTabsLabel: "Vues du produit",
    inspectScreenshot: "Agrandir la capture",
    closePreview: "Fermer l'aperçu",
    stageTabs: {
      workspace: "Atelier",
      coding: "Multi-agents",
      bots: "Bots persistants",
    },
    stageAlts: {
      workspace:
        "Espace AnyWork en mode clair affichant un projet et un tableur budget Excel interactif",
      coding:
        "Vue de code multi-agents AnyWork avec arborescence, résumé de diff et aperçu Markdown",
      bots: "Espace Bots persistants AnyWork avec un fil actif et l'inspecteur SOUL.md ouvert",
    },
    capTitle: "Taillé pour le code, naturel pour tout votre bureau",
    capSub:
      "Réunissez coédition Office native, Bots persistants, aperçus de livrables et Git worktrees dans un espace apaisé et rapide.",
    capOffice: {
      badge: "Complément Office",
      title: "Coéditez directement dans Word, Excel et PowerPoint",
      body: "Fini les copier-coller. AnyWork connecte vos agents locaux au document ouvert, lit votre sélection et affiche chaque révision avant d'écrire.",
      excelAlt: "Volet complément Excel AnyWork analysant Q4 Forecast.xlsx",
      wordAlt: "Volet complément Word AnyWork coéditant Product Brief.docx",
    },
    capBots: {
      badge: "Bots persistants",
      title: "Des collègues IA qui retiennent vos habitudes",
      body: "Définissez chaque rôle dans un simple fichier SOUL.md. Les Bots surveillent vos espaces, exécutent vos tâches planifiées et gardent une mémoire locale protégée.",
      shotAlt:
        "Espace Bots AnyWork affichant un Bot actif avec son inspecteur d'identité SOUL.md et de mémoire",
    },
    capOutputs: {
      badge: "Espaces & livrables",
      title: "Documents, feuilles et diffs dans une seule bibliothèque",
      body: "Chaque livrable produit par vos agents se range dans votre bibliothèque locale. Ouvrez Markdown Canvas, classeurs Excel et présentations sans changer de fenêtre.",
      shotAlt:
        "Bibliothèque de livrables AnyWork recensant les fichiers Markdown, Excel, Word et PowerPoint",
    },
    capGit: {
      badge: "Git natif",
      title: "Relisez le diff et ouvrez une PR en une étape",
      body: "Chaque fil tourne dans son propre Git worktree avec checkpoints automatiques à chaque tour. Inspectez les diffs, restaurez à tout moment et poussez une PR propre.",
      shotAlt:
        "Vue diff Git et revue de code AnyWork avec arborescence des fichiers modifiés et coloration syntaxique",
    },
    scenariosTitle: "Démarrez au bureau, validez partout",
    scenariosSub:
      "Un seul serveur local relie bureau, web, iOS, Android, serveurs MCP et tâches planifiées via LAN ou Tailscale.",
    scenarios: {
      mobile: {
        tabTitle: "App mobile",
        badge: "Approbation à distance",
        title: "Gardez la main même loin de votre écran",
        desc: "Lancez une tâche avant de vous absenter. Consultez fils et diffs en direct sur iOS ou Android et validez chaque commande d'un geste.",
        shotAlt: "Vue mobile AnyWork présentant un fil actif en mode clair",
      },
      mcp: {
        tabTitle: "MCP & Skills",
        badge: "Extensible",
        title: "Connectez les serveurs MCP officiels en un clic",
        desc: "Gérez Skills réutilisables et connecteurs MCP distants dans Customize pour partager GitHub, Linear et vos procédures entre tous vos agents.",
        shotAlt:
          "Vue Customize AnyWork présentant le Hub MCP et le catalogue officiel de connecteurs distants",
      },
      scheduled: {
        tabTitle: "Tâches planifiées",
        badge: "Toujours actif",
        title: "Automatisez briefings et contrôles récurrents",
        desc: "Partez des modèles intégrés pour briefings matinaux, bilans hebdomadaires ou résumés de dossiers. Tout s'exécute calmement en local.",
        shotAlt:
          "Vue Tâches planifiées AnyWork avec modèles de briefing matinal, bilan hebdomadaire et suivi budget",
      },
      workbench: {
        tabTitle: "Atelier documentaire",
        badge: "Vue partagée",
        title: "Inspectez vos tableurs juste à côté du chat",
        desc: "Relisez classeurs Excel multi-onglets, propositions et spécifications Markdown en vue partagée à côté de votre agent sans quitter l'espace.",
        shotAlt:
          "Atelier documentaire partagé AnyWork affichant un classeur Excel interactif à côté de la barre de projet",
      },
    },
    ecoTitle: "Vos abonnements, vos outils habituels",
    ecoSub:
      "Zéro marge sur les tokens. Branchez les agents et outils Office déjà installés sur votre machine, sous licence MIT ouverte.",
    ecoFootnote: "Aucune clé revendue · Changement de modèle en cours de fil · Open source MIT",
    ctaTitle: "Essayer AnyWork maintenant",
    ctaSub:
      "Gratuit, open source et local d'abord. Connectez les abonnements que vous possédez déjà et mettez vos agents au travail.",
    otherPlatforms: "Toutes les plateformes",
    forkOnGithub: "Forker sur GitHub",
    copyCliLabel: "Copier la commande d'installation",
    copiedLabel: "Commande copiée",
  },
  download: {
    title: "Télécharger AnyWork pour macOS, Windows et Linux | AnyWork",
    description:
      "Téléchargez l'app de bureau officielle AnyWork pour macOS, Windows ou Linux, ou les apps iOS et Android. anywork.im est le seul site de téléchargement officiel.",
    breadcrumb: "Télécharger",
    heading: "Télécharger AnyWork",
    channelLabel: "Canal de publication",
    stable: "Stable",
    nightly: "Nightly",
    intelNote: "Sur un Mac Intel ? {link}.",
    intelLink: "Téléchargez la version x64",
    armNote: "Sur ARM ? Téléchargez le {deb} ou l'{appimage} arm64.",
    mobile: "Mobile",
    iphoneIpad: "iPhone et iPad",
    terminal: "Terminal",
    tryOnce: "Ou essayez-le sans rien installer :",
    allBuilds: "Toutes les versions sont sur la {link}",
    releasesPage: "page des releases GitHub",
    builtAgo: "Compilé {age}",
    releasesFallback: "Versions",
  },
};
