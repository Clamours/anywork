import type { Messages } from "./en";

export const es: Messages = {
  layout: {
    defaultTitle: "AnyWork",
    defaultDescription:
      "AnyWork. El espacio de trabajo open source para agentes de IA en código, Office y flujos diarios.",
    socialImageAlt:
      "AnyWork: espacio de trabajo open source para agentes de IA con Claude Code, Codex, Cursor, OpenCode, Grok, Antigravity, complementos de Office y Bots permanentes.",
    homeLabel: "Inicio de AnyWork",
    navCapabilities: "Capacidades",
    navScenarios: "Multidispositivo",
    download: "Descargar",
    starsLabel: "Dale una estrella a AnyWork en GitHub, {stars} estrellas",
    language: "Idioma",
    mitLicensed: "Licencia MIT",
    iosApp: "iOS",
    androidApp: "Android",
    terms: "Términos",
    privacy: "Privacidad",
    security: "Seguridad",
  },
  home: {
    title: "AnyWork | El espacio de trabajo open source para agentes de IA",
    description:
      "AnyWork. Espacio de trabajo open source para código, coedición en Office, Bots permanentes y aprobación móvil.",
    heroLead: "Un espacio open source,",
    heroPrefix: "deja que la IA resuelva tu ",
    heroWords: ["código", "hojas", "textos", "rutina"],
    heroSuffix: "",
    heroSlotHint: "Haz clic para cambiar",
    heroSub:
      "Usa Claude Code, Codex, Cursor, OpenCode, Grok y Antigravity con tus propias suscripciones. Coedita en Office, ejecuta Bots permanentes y aprueba desde el móvil.",
    downloadForMac: "Descargar para macOS",
    downloadForWindows: "Descargar para Windows",
    downloadForLinux: "Descargar para Linux",
    downloadForIos: "Descargar para iOS",
    downloadForAndroid: "Descargar para Android",
    secondaryDownload: "Todas las plataformas",
    sourceLink: "GitHub",
    officeAddinLink: "Complemento Office",
    stageTabsLabel: "Vistas del producto",
    inspectScreenshot: "Ampliar captura",
    closePreview: "Cerrar vista previa",
    stageTabs: {
      workspace: "Mesa integral",
      coding: "Multiagente",
      bots: "Bots permanentes",
    },
    stageAlts: {
      workspace:
        "Espacio de trabajo claro de AnyWork mostrando un proyecto junto a una hoja de presupuesto Excel interactiva",
      coding:
        "Vista de programación multiagente de AnyWork con árbol de archivos, resumen de diffs y vista previa Markdown",
      bots: "Espacio de Bots permanentes de AnyWork con un hilo activo y el inspector SOUL.md abierto",
    },
    capTitle: "Hecho para el código, natural para todo tu escritorio",
    capSub:
      "Reúne coedición nativa en Office, Bots permanentes, vistas previas de entregables y Git worktrees en un espacio sereno y rápido.",
    capOffice: {
      badge: "Complemento Office",
      title: "Coedita directamente dentro de Word, Excel y PowerPoint",
      body: "Sin copiar ni pegar sin fin. AnyWork conecta tus agentes locales al documento abierto, lee tu selección y muestra cada cambio antes de escribir.",
      excelAlt: "Panel lateral de AnyWork en Excel analizando Q4 Forecast.xlsx",
      wordAlt: "Panel lateral de AnyWork en Word coeditando Product Brief.docx",
    },
    capBots: {
      badge: "Bots permanentes",
      title: "Compañeros de IA que recuerdan y cumplen horarios",
      body: "Define el rol de cada Bot en un archivo SOUL.md. Vigilan proyectos activos, ejecutan tareas programadas y guardan memoria local con protección de secretos.",
      shotAlt:
        "Espacio de Bots de AnyWork mostrando un Bot activo con su inspector de identidad SOUL.md y memoria",
    },
    capOutputs: {
      badge: "Espacios y entregables",
      title: "Documentos, hojas y diffs en una sola biblioteca",
      body: "Cada entregable generado por tus agentes queda ordenado en tu biblioteca local. Abre Markdown Canvas, libros de Excel y propuestas sin saltar entre ventanas.",
      shotAlt:
        "Biblioteca de entregables de AnyWork listando archivos en Markdown, Excel, Word y PowerPoint",
    },
    capGit: {
      badge: "Git nativo",
      title: "Revisa diffs y abre un PR en un solo paso",
      body: "Cada hilo corre en su propia rama Git worktree con checkpoints automáticos en cada turno. Revisa el diff al instante, restaura cuando quieras y publica un PR limpio.",
      shotAlt:
        "Vista de diff Git y revisión de código de AnyWork con árbol de cambios y código resaltado",
    },
    scenariosTitle: "Empieza en tu escritorio, aprueba en cualquier lugar",
    scenariosSub:
      "Un solo servidor local conecta escritorio, web, iOS, Android, servidores MCP y tareas programadas mediante LAN o Tailscale.",
    scenarios: {
      mobile: {
        tabTitle: "App móvil",
        badge: "Aprobación remota",
        title: "Mantén el control lejos de tu mesa",
        desc: "Lanza una tarea antes de salir. Lee hilos completos y diffs en vivo en iOS o Android y aprueba comandos con un toque.",
        shotAlt: "Vista móvil de AnyWork mostrando un hilo activo en modo claro",
      },
      mcp: {
        tabTitle: "MCP y Skills",
        badge: "Extensible",
        title: "Conecta servidores MCP oficiales en un clic",
        desc: "Administra Skills reutilizables y conectores MCP remotos en Customize para que GitHub, Linear y tus guías funcionen en cada agente.",
        shotAlt:
          "Vista Customize de AnyWork con el MCP Hub y el catálogo oficial de conectores remotos",
      },
      scheduled: {
        tabTitle: "Tareas programadas",
        badge: "Siempre activo",
        title: "Automatiza resúmenes y revisiones periódicas",
        desc: "Empieza con plantillas integradas para resúmenes diarios, reportes semanales, auditorías o cambios en carpetas. Todo corre en local.",
        shotAlt:
          "Vista de tareas programadas de AnyWork con plantillas de resumen diario, informe semanal y auditoría",
      },
      workbench: {
        tabTitle: "Mesa documental",
        badge: "Panel dividido",
        title: "Inspecciona hojas de cálculo junto al chat",
        desc: "Revisa libros de Excel con varias hojas, propuestas y documentos Markdown en panel dividido junto a tu agente sin salir del espacio.",
        shotAlt:
          "Mesa documental dividida de AnyWork mostrando un libro de Excel interactivo junto a la barra lateral",
      },
    },
    ecoTitle: "Trae tus propias suscripciones",
    ecoSub:
      "Cero recargo en tokens. Conecta los agentes de código y herramientas Office que ya usas, con código abierto bajo licencia MIT.",
    ecoFootnote: "Sin reventa de claves · Cambia de modelo en medio del hilo · MIT Open Source",
    ctaTitle: "Prueba AnyWork hoy",
    ctaSub:
      "Gratis, open source y local primero. Conecta tus suscripciones actuales y pon a tus agentes a trabajar.",
    otherPlatforms: "Todas las plataformas",
    forkOnGithub: "Hacer fork en GitHub",
    copyCliLabel: "Copiar comando de instalación",
    copiedLabel: "Comando copiado",
  },
  download: {
    title: "Descarga AnyWork para macOS, Windows y Linux | AnyWork",
    description:
      "Descarga la app oficial de escritorio de AnyWork para macOS, Windows o Linux, o consigue las apps para iOS y Android. anywork.im es el único sitio oficial de descarga.",
    breadcrumb: "Descargar",
    heading: "Descargar AnyWork",
    channelLabel: "Canal de versiones",
    stable: "Estable",
    nightly: "Nightly",
    intelNote: "¿Tienes un Mac con Intel? {link}.",
    intelLink: "Descarga la versión x64",
    armNote: "¿Usas ARM? Descarga el {deb} o el {appimage} para arm64.",
    mobile: "Móvil",
    iphoneIpad: "iPhone y iPad",
    terminal: "Terminal",
    tryOnce: "O pruébalo sin instalar nada:",
    allBuilds: "Todas las compilaciones están en la {link}",
    releasesPage: "página de versiones de GitHub",
    builtAgo: "Compilada {age}",
    releasesFallback: "Versiones",
  },
};
