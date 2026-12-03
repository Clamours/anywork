import type { Messages } from "./en";

export const ru: Messages = {
  layout: {
    defaultTitle: "AnyWork",
    defaultDescription:
      "AnyWork. Открытая рабочая среда ИИ-агентов для кода, Office и повседневных задач.",
    socialImageAlt:
      "AnyWork: открытая рабочая среда ИИ-агентов с Claude Code, Codex, Cursor, OpenCode, Grok, Antigravity, надстройками Office и постоянными ботами.",
    homeLabel: "Главная страница AnyWork",
    navCapabilities: "Возможности",
    navScenarios: "Все устройства",
    download: "Скачать",
    starsLabel: "Поставить звезду AnyWork на GitHub, звёзд: {stars}",
    language: "Язык",
    mitLicensed: "Лицензия MIT",
    iosApp: "iOS",
    androidApp: "Android",
    terms: "Условия",
    privacy: "Конфиденциальность",
    security: "Безопасность",
  },
  home: {
    title: "AnyWork | Открытая рабочая среда для ИИ-агентов",
    description:
      "AnyWork. Открытая рабочая среда для кода, совместной работы в Office, постоянных ботов и одобрения с телефона.",
    heroLead: "Открытая рабочая среда,",
    heroPrefix: "где ИИ берёт на себя ",
    heroWords: ["код", "таблицы", "документы", "рутину"],
    heroSuffix: "",
    heroSlotHint: "Нажмите для смены",
    heroSub:
      "Запускайте Claude Code, Codex, Cursor, OpenCode, Grok и Antigravity по своим подпискам. Редактируйте файлы в Office, держите постоянных ботов и одобряйте с телефона.",
    downloadForMac: "Скачать для macOS",
    downloadForWindows: "Скачать для Windows",
    downloadForLinux: "Скачать для Linux",
    downloadForIos: "Скачать для iOS",
    downloadForAndroid: "Скачать для Android",
    secondaryDownload: "Все платформы",
    sourceLink: "GitHub",
    officeAddinLink: "Надстройка Office",
    stageTabsLabel: "Режимы рабочего пространства",
    inspectScreenshot: "Открыть в полный размер",
    closePreview: "Закрыть просмотр",
    stageTabs: {
      workspace: "Верстак",
      coding: "Мультиагент",
      bots: "Постоянные боты",
    },
    stageAlts: {
      workspace:
        "Светлый интерфейс AnyWork: пространство проекта рядом с интерактивной таблицей Excel",
      coding: "Мультиагентный режим кода AnyWork с деревом файлов, сводкой диффов и Markdown",
      bots: "Рабочая область ботов AnyWork с активным тредом и открытым инспектором SOUL.md",
    },
    capTitle: "Создан для кода, естественен для любых задач",
    capSub:
      "Объедините нативную работу в Office, постоянных ботов, библиотеку результатов и Git worktree в одном спокойном и быстром пространстве.",
    capOffice: {
      badge: "Надстройка Office",
      title: "Редактируйте прямо в Word, Excel и PowerPoint",
      body: "Больше никакого копирования туда-сюда. AnyWork подключает локальных агентов к открытому документу, видит выделение и показывает правки до записи.",
      excelAlt: "Боковая панель надстройки AnyWork в Excel для анализа Q4 Forecast.xlsx",
      wordAlt: "Боковая панель надстройки AnyWork в Word для совместной правки Product Brief.docx",
    },
    capBots: {
      badge: "Постоянные боты",
      title: "ИИ-коллеги, которые помнят и работают по расписанию",
      body: "Опишите роль каждого бота в простом файле SOUL.md. Они следят за проектами, запускают регулярные проверки и ведут локальную память с защитой секретов.",
      shotAlt: "Экран ботов AnyWork с активным ИИ-ботом и инспектором личности SOUL.md и памяти",
    },
    capOutputs: {
      badge: "Пространства и результаты",
      title: "Документы, таблицы и диффы в одной библиотеке",
      body: "Все результаты агентов аккуратно собираются в локальной библиотеке. Открывайте Markdown Canvas, книги Excel и презентации без переключения окон.",
      shotAlt:
        "Библиотека результатов AnyWork со списком файлов в форматах Markdown, Excel, Word и PowerPoint",
    },
    capGit: {
      badge: "Нативный Git",
      title: "Проверьте дифф и откройте PR за один шаг",
      body: "Каждый тред работает в изолированном Git worktree с автоматическими контрольными точками. Смотрите диффы, откатывайтесь в любой момент и создавайте чистый PR.",
      shotAlt:
        "Экран Git diff и код-ревью AnyWork с деревом изменённых файлов и подсветкой синтаксиса",
    },
    scenariosTitle: "Начинайте за столом, одобряйте где угодно",
    scenariosSub:
      "Один локальный сервер связывает десктоп, веб, iOS, Android, серверы MCP и задачи по расписанию через LAN или Tailscale.",
    scenarios: {
      mobile: {
        tabTitle: "Мобильное приложение",
        badge: "Удалённый контроль",
        title: "Контролируйте работу вдали от стола",
        desc: "Запустите задачу перед перерывом. Читайте треды и живые диффы на iOS или Android и одобряйте команды одним касанием.",
        shotAlt: "Мобильный интерфейс AnyWork с активным тредом в чистом светлом режиме",
      },
      mcp: {
        tabTitle: "MCP и навыки",
        badge: "Расширяемость",
        title: "Подключайте официальные серверы MCP в один клик",
        desc: "Управляйте общими навыками и удалёнными коннекторами MCP в Customize, чтобы GitHub, Linear и сценарии команды работали в каждом агенте.",
        shotAlt: "Экран Customize AnyWork с MCP Hub и официальным каталогом удалённых коннекторов",
      },
      scheduled: {
        tabTitle: "Расписание",
        badge: "Всегда на посту",
        title: "Автоматизируйте сводки и регулярные проверки",
        desc: "Начните с готовых шаблонов для утренних сводок, недельных отчётов, контроля бюджета или обзора папок. Всё выполняется локально по графику.",
        shotAlt:
          "Экран задач по расписанию AnyWork с шаблонами утренней сводки и недельного отчёта",
      },
      workbench: {
        tabTitle: "Документ-верстак",
        badge: "Разделённый экран",
        title: "Проверяйте таблицы прямо рядом с чатом",
        desc: "Открывайте многостраничные книги Excel, предложения и Markdown-документы на разделённом экране рядом с диалогом без смены окон.",
        shotAlt:
          "Разделённый документ-верстак AnyWork с интерактивной книгой Excel рядом с панелью проекта",
      },
    },
    ecoTitle: "Ваши подписки и привычные инструменты",
    ecoSub:
      "Без наценки на токены. Подключайте уже установленных агентов и инструменты Office в полностью открытой среде под лицензией MIT.",
    ecoFootnote: "Без перепродажи ключей · Смена модели внутри треда · Открытый код MIT",
    ctaTitle: "Попробуйте AnyWork сегодня",
    ctaSub:
      "Бесплатно, открыто и локально. Подключите уже оплаченные подписки и передайте рутину агентам.",
    otherPlatforms: "Все платформы",
    forkOnGithub: "Форкнуть на GitHub",
    copyCliLabel: "Скопировать команду установки",
    copiedLabel: "Команда скопирована",
  },
  download: {
    title: "Скачать AnyWork для macOS, Windows и Linux | AnyWork",
    description:
      "Скачайте официальное десктопное приложение AnyWork для macOS, Windows или Linux либо приложения для iOS и Android. Единственный официальный сайт для загрузки: anywork.im.",
    breadcrumb: "Скачать",
    heading: "Скачать AnyWork",
    channelLabel: "Канал релизов",
    stable: "Стабильный",
    nightly: "Nightly",
    intelNote: "Mac на Intel? {link}.",
    intelLink: "Скачайте сборку x64",
    armNote: "На ARM? Скачайте {deb} или {appimage} для arm64.",
    mobile: "Мобильные приложения",
    iphoneIpad: "iPhone и iPad",
    terminal: "Терминал",
    tryOnce: "Или попробуйте без установки:",
    allBuilds: "Все сборки на {link}",
    releasesPage: "странице релизов GitHub",
    builtAgo: "Собрано {age}",
    releasesFallback: "Релизы",
  },
};
