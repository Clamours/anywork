import type { Messages } from "./en";

export const ptBR: Messages = {
  layout: {
    defaultTitle: "AnyWork",
    defaultDescription:
      "AnyWork. O workspace open source para agentes de IA em código, Office e fluxos diários.",
    socialImageAlt:
      "AnyWork: o workspace open source para agentes de IA com Claude Code, Codex, Cursor, OpenCode, Grok, Antigravity, complementos do Office e Bots persistentes.",
    homeLabel: "Página inicial do AnyWork",
    navCapabilities: "Recursos",
    navScenarios: "Multidispositivo",
    download: "Baixar",
    starsLabel: "Dê uma estrela ao AnyWork no GitHub, {stars} estrelas",
    language: "Idioma",
    mitLicensed: "Licença MIT",
    iosApp: "iOS",
    androidApp: "Android",
    terms: "Termos",
    privacy: "Privacidade",
    security: "Segurança",
  },
  home: {
    title: "AnyWork | O workspace open source para agentes de IA",
    description:
      "AnyWork. Workspace open source para código, coedição no Office, Bots persistentes e aprovação pelo celular.",
    heroLead: "Um workspace open source,",
    heroPrefix: "deixe a IA cuidar de ",
    heroWords: ["código", "planilhas", "textos", "rotinas"],
    heroSuffix: "",
    heroSlotHint: "Clique para alternar",
    heroSub:
      "Use Claude Code, Codex, Cursor, OpenCode, Grok e Antigravity com suas próprias assinaturas. Coedite no Office, rode Bots persistentes e aprove no celular.",
    downloadForMac: "Baixar para macOS",
    downloadForWindows: "Baixar para Windows",
    downloadForLinux: "Baixar para Linux",
    downloadForIos: "Baixar para iOS",
    downloadForAndroid: "Baixar para Android",
    secondaryDownload: "Todas as plataformas",
    sourceLink: "GitHub",
    officeAddinLink: "Complemento Office",
    stageTabsLabel: "Visões do produto",
    inspectScreenshot: "Ampliar captura",
    closePreview: "Fechar prévia",
    stageTabs: {
      workspace: "Bancada",
      coding: "Multiagente",
      bots: "Bots persistentes",
    },
    stageAlts: {
      workspace:
        "Workspace claro do AnyWork exibindo um espaço de projeto ao lado de uma planilha Excel",
      coding:
        "Visão de código multiagente do AnyWork com árvore de arquivos, resumo de diff e Markdown",
      bots: "Workspace de Bots persistentes do AnyWork com thread ativa e inspetor SOUL.md aberto",
    },
    capTitle: "Feito para código, natural para toda a sua mesa",
    capSub:
      "Reúna coedição nativa no Office, Bots persistentes, prévias de entregáveis e Git worktrees em um workspace leve e rápido.",
    capOffice: {
      badge: "Complemento Office",
      title: "Coedite diretamente dentro do Word, Excel e PowerPoint",
      body: "Sem vai e vem de copiar e colar. O AnyWork conecta seus agentes locais ao documento aberto, lê a seleção atual e mostra cada revisão antes de gravar.",
      excelAlt: "Barra lateral do complemento AnyWork no Excel analisando Q4 Forecast.xlsx",
      wordAlt: "Barra lateral do complemento AnyWork no Word coeditando Product Brief.docx",
    },
    capBots: {
      badge: "Bots persistentes",
      title: "Colegas de IA que lembram e cumprem horários",
      body: "Defina o papel de cada Bot em um arquivo SOUL.md simples. Eles acompanham projetos ativos, executam checagens agendadas e mantêm memória local protegida.",
      shotAlt:
        "Workspace de Bots do AnyWork exibindo um Bot ativo com seu inspetor de identidade SOUL.md e memória",
    },
    capOutputs: {
      badge: "Espaços e entregáveis",
      title: "Documentos, planilhas e diffs em uma só biblioteca",
      body: "Todo entregável criado pelos agentes fica organizado na sua biblioteca local. Abra Markdown Canvas, pastas Excel e apresentações sem alternar janelas.",
      shotAlt:
        "Biblioteca de entregáveis do AnyWork listando arquivos em Markdown, Excel, Word e PowerPoint",
    },
    capGit: {
      badge: "Git nativo",
      title: "Revise diffs e abra um PR em um só passo",
      body: "Cada thread roda em um branch Git worktree isolado com checkpoints automáticos por turno. Revise diffs inline, restaure quando quiser e publique um PR limpo.",
      shotAlt:
        "Visão de Git diff e revisão de código do AnyWork com árvore de alterações e destaque de sintaxe",
    },
    scenariosTitle: "Comece na mesa, aprove em qualquer lugar",
    scenariosSub:
      "Um único servidor local conecta desktop, web, iOS, Android, servidores MCP e execuções agendadas via LAN ou Tailscale.",
    scenarios: {
      mobile: {
        tabTitle: "App móvel",
        badge: "Aprovação remota",
        title: "Mantenha o controle longe da mesa",
        desc: "Inicie uma tarefa antes de sair. Leia threads completas e diffs ao vivo no iOS ou Android e aprove comandos com um toque.",
        shotAlt: "Visão móvel do AnyWork exibindo uma thread ativa em modo claro",
      },
      mcp: {
        tabTitle: "MCP e Skills",
        badge: "Extensível",
        title: "Conecte servidores MCP oficiais em um clique",
        desc: "Gerencie Skills reutilizáveis e conectores MCP remotos no Customize para compartilhar GitHub, Linear e playbooks entre todos os agentes.",
        shotAlt:
          "Tela Customize do AnyWork exibindo o MCP Hub e o catálogo oficial de conectores remotos",
      },
      scheduled: {
        tabTitle: "Tarefas agendadas",
        badge: "Sempre ativo",
        title: "Automatize briefings e revisões de rotina",
        desc: "Comece com modelos prontos para resumo matinal, relatório semanal, revisão de orçamento ou resumo de pastas. Tudo roda localmente.",
        shotAlt:
          "Tela de tarefas agendadas do AnyWork com modelos de resumo matinal, relatório semanal e orçamento",
      },
      workbench: {
        tabTitle: "Bancada documental",
        badge: "Tela dividida",
        title: "Inspecione planilhas ao lado do chat",
        desc: "Revise pastas de trabalho Excel com várias abas, propostas e especificações Markdown em tela dividida junto à conversa com o agente.",
        shotAlt:
          "Bancada documental dividida do AnyWork exibindo uma planilha Excel interativa ao lado do projeto",
      },
    },
    ecoTitle: "Traga suas próprias assinaturas",
    ecoSub:
      "Zero ágio em tokens. Conecte os agentes de código e ferramentas Office que já estão na sua máquina, em código aberto MIT.",
    ecoFootnote: "Sem revenda de chaves · Troque de modelo na thread · MIT Open Source",
    ctaTitle: "Experimente o AnyWork agora",
    ctaSub:
      "Gratuito, open source e local primeiro. Conecte as assinaturas que você já paga e coloque seus agentes para trabalhar.",
    otherPlatforms: "Todas as plataformas",
    forkOnGithub: "Fazer fork no GitHub",
    copyCliLabel: "Copiar comando de instalação",
    copiedLabel: "Comando copiado",
  },
  download: {
    title: "Baixe o AnyWork para macOS, Windows e Linux | AnyWork",
    description:
      "Baixe o app oficial de desktop do AnyWork para macOS, Windows ou Linux, ou os apps para iOS e Android. anywork.im é o único site oficial de download.",
    breadcrumb: "Baixar",
    heading: "Baixar o AnyWork",
    channelLabel: "Canal de versões",
    stable: "Estável",
    nightly: "Nightly",
    intelNote: "Tem um Mac com Intel? {link}.",
    intelLink: "Baixe a versão x64",
    armNote: "Usa ARM? Baixe o {deb} ou o {appimage} para arm64.",
    mobile: "Mobile",
    iphoneIpad: "iPhone e iPad",
    terminal: "Terminal",
    tryOnce: "Ou experimente uma vez sem instalar:",
    allBuilds: "Todas as versões estão na {link}",
    releasesPage: "página de releases do GitHub",
    builtAgo: "Compilado {age}",
    releasesFallback: "Versões",
  },
};
