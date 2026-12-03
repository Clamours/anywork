import type { Messages } from "./en";

export const ko: Messages = {
  layout: {
    defaultTitle: "AnyWork",
    defaultDescription:
      "AnyWork. 코드, Office, 일상 업무를 위한 오픈 소스 AI 에이전트 워크스페이스.",
    socialImageAlt:
      "AnyWork: Claude Code, Codex, Cursor, OpenCode, Grok, Antigravity, Office 추가 기능 및 상주 Bots를 지원하는 오픈 소스 AI 에이전트 워크스페이스.",
    homeLabel: "AnyWork 홈",
    navCapabilities: "핵심 기능",
    navScenarios: "멀티 디바이스",
    download: "다운로드",
    starsLabel: "GitHub에서 AnyWork에 스타 주기, 현재 스타 {stars}",
    language: "언어",
    mitLicensed: "MIT 라이선스",
    iosApp: "iOS",
    androidApp: "Android",
    terms: "이용약관",
    privacy: "개인정보처리방침",
    security: "보안",
  },
  home: {
    title: "AnyWork | 오픈 소스 AI 에이전트 워크스페이스",
    description:
      "AnyWork. 코드, Office 협업, 상주 Bots, 모바일 원격 승인을 하나로 통합한 오픈 소스 AI 워크스페이스.",
    heroLead: "하나의 워크스페이스에서,",
    heroPrefix: "AI로 끝내는 ",
    heroWords: ["코드", "시트", "문서", "루틴"],
    heroSuffix: "",
    heroSlotHint: "클릭하여 전환",
    heroSub:
      "기존 구독 그대로 Claude Code, Codex, Cursor 등을 제어하세요. Office 실시간 협업, 상주 Bots, 모바일 원격 승인까지 가볍게 이어집니다.",
    downloadForMac: "macOS용 다운로드",
    downloadForWindows: "Windows용 다운로드",
    downloadForLinux: "Linux용 다운로드",
    downloadForIos: "iOS용 다운로드",
    downloadForAndroid: "Android용 다운로드",
    secondaryDownload: "모든 플랫폼",
    sourceLink: "GitHub 소스",
    officeAddinLink: "Office 추가 기능",
    stageTabsLabel: "제품 화면 전환",
    inspectScreenshot: "원본 크게 보기",
    closePreview: "미리보기 닫기",
    stageTabs: {
      workspace: "워크벤치",
      coding: "멀티 에이전트",
      bots: "상주 Bots",
    },
    stageAlts: {
      workspace:
        "프로젝트 스페이스 옆에 인터랙티브 Excel 예산 시트를 띄운 라이트 모드 AnyWork 화면",
      coding: "프로젝트 트리, 실시간 Diff 요약, Markdown 미리보기를 보여주는 AnyWork 코딩 화면",
      bots: "상주 AI Bot 스레드와 오른쪽 SOUL.md 인스펙터가 열린 AnyWork Bots 화면",
    },
    capTitle: "코드도 잘 쓰고, 일상 업무도 자연스럽게",
    capSub:
      "에이전트를 터미널에만 가두지 마세요. Office 협업, 상주 Bots, 산출물 라이브러리, Git Worktree를 하나의 고요한 공간에 담았습니다.",
    capOffice: {
      badge: "Office 추가 기능",
      title: "Word, Excel, PPT 안에서 바로 공동 작업",
      body: "복사 붙여넣기 없이 바로 작업하세요. 로컬 에이전트가 현재 선택 영역과 수식을 읽고, 수정 전 변경 추적과 셀 단위 Diff를 먼저 보여 줍니다.",
      excelAlt: "Q4 Forecast.xlsx에서 빠른 분석을 실행하는 AnyWork Excel 추가 기능 사이드바",
      wordAlt:
        "Product Brief.docx를 변경 내용 추적과 함께 검토하는 AnyWork Word 추가 기능 사이드바",
    },
    capBots: {
      badge: "상주 Bots",
      title: "취향을 기억하고 일정에 맞춰 움직이는 AI 동료",
      body: "SOUL.md 한 파일에 역할을 정의하세요. Bots가 여러 스페이스를 살피고 정기 작업을 수행하며 비밀 보호가 적용된 로컬 기억을 쌓습니다.",
      shotAlt: "활성 AI Bot과 SOUL.md 정체성 및 기억 인스펙터를 표시하는 AnyWork Bots 화면",
    },
    capOutputs: {
      badge: "스페이스 & 산출물",
      title: "문서, 시트, 결과물을 한 라이브러리에서 즉시 확인",
      body: "에이전트가 만든 모든 결과물이 로컬 산출물 라이브러리에 정리됩니다. 앱을 오가지 않고 Markdown 캔버스와 Excel 통합 문서를 바로 열람하세요.",
      shotAlt:
        "Markdown, Excel, Word, PowerPoint 산출물을 모아 보여 주는 AnyWork 산출물 라이브러리 화면",
    },
    capGit: {
      badge: "네이티브 Git",
      title: "Diff 검토부터 PR 생성까지 한 번에",
      body: "모든 스레드가 독립 Git Worktree에서 실행되며 턴마다 체크포인트를 남깁니다. 인라인 Diff를 확인하고 언제든 복원하거나 PR을 여세요.",
      shotAlt: "변경 파일 트리와 문법 강조 코드 검토를 보여 주는 AnyWork Git Diff 화면",
    },
    scenariosTitle: "책상에서 시작하고, 어디서나 승인",
    scenariosSub:
      "로컬 서버 하나로 데스크톱, 웹, iOS, Android, MCP 커넥터, 예약 작업을 LAN과 Tailscale로 안전하게 연결합니다.",
    scenarios: {
      mobile: {
        tabTitle: "모바일 앱",
        badge: "원격 승인",
        title: "자리를 비워도 모든 단계를 손안에서",
        desc: "자리를 비우기 전에 작업을 맡기세요. iOS나 Android에서 전체 스레드와 실시간 Diff를 확인하고 탭 한 번으로 명령을 승인할 수 있습니다.",
        shotAlt: "휴대폰 화면에 선명한 라이트 모드로 표시된 AnyWork 모바일 스레드 화면",
      },
      mcp: {
        tabTitle: "MCP & 스킬",
        badge: "높은 확장성",
        title: "공식 MCP 서버를 원클릭으로 연결",
        desc: "Customize에서 재사용 가능한 스킬과 원격 MCP 커넥터를 관리해 GitHub, Linear, 팀 플레이북을 모든 에이전트와 공유하세요.",
        shotAlt: "MCP 허브와 공식 원격 커넥터 카탈로그를 보여 주는 AnyWork Customize 화면",
      },
      scheduled: {
        tabTitle: "예약 작업",
        badge: "상시 실행",
        title: "브리핑과 정기 점검을 예약 실행으로",
        desc: "아침 브리핑, 주간 요약, 예산 점검, 폴더 변경 요약 템플릿으로 바로 시작하세요. 모든 실행이 로컬에서 조용히 완료됩니다.",
        shotAlt: "아침 브리핑, 주간 요약, 예산 점검 템플릿이 담긴 AnyWork 예약 작업 화면",
      },
      workbench: {
        tabTitle: "문서 워크벤치",
        badge: "분할 미리보기",
        title: "대화 옆에서 실시간 스프레드시트 바로 확인",
        desc: "창을 오가지 않고 에이전트 대화 옆 분할 화면에서 Excel 통합 문서, 기획서, Markdown 명세를 실시간으로 검토하세요.",
        shotAlt:
          "프로젝트 사이드바 옆에 인터랙티브 Excel 통합 문서를 띄운 AnyWork 문서 워크벤치 화면",
      },
    },
    ecoTitle: "쓰던 구독 그대로, 익숙한 도구와 하나로",
    ecoSub:
      "토큰 추가 과금 없이 이미 쓰는 코딩 에이전트와 Office 도구를 바로 연결하세요. 전체 코드가 MIT 오픈 소스로 공개되어 있습니다.",
    ecoFootnote: "키 재판매 없음 · 대화 중 모델 전환 · MIT 오픈 소스",
    ctaTitle: "지금 AnyWork를 시작하세요",
    ctaSub: "무료, 오픈 소스, 로컬 우선. 이미 구독 중인 에이전트를 연결해 바로 일을 맡겨 보세요.",
    otherPlatforms: "모든 플랫폼",
    forkOnGithub: "GitHub 포크",
    copyCliLabel: "설치 명령 복사",
    copiedLabel: "설치 명령 복사됨",
  },
  download: {
    title: "macOS, Windows, Linux용 AnyWork 다운로드 | AnyWork",
    description:
      "macOS, Windows, Linux용 공식 AnyWork 데스크톱 앱을 다운로드하거나 iOS 및 Android 앱을 받으세요. 공식 다운로드 사이트는 anywork.im뿐입니다.",
    breadcrumb: "다운로드",
    heading: "AnyWork 다운로드",
    channelLabel: "릴리스 채널",
    stable: "안정판",
    nightly: "Nightly",
    intelNote: "Intel Mac을 쓰시나요? {link}.",
    intelLink: "x64 빌드 다운로드",
    armNote: "ARM을 쓰시나요? arm64 {deb} 또는 {appimage}를 다운로드하세요.",
    mobile: "모바일",
    iphoneIpad: "iPhone & iPad",
    terminal: "터미널",
    tryOnce: "설치 없이 한 번 실행해 보려면:",
    allBuilds: "모든 빌드: {link}",
    releasesPage: "GitHub 릴리스 페이지",
    builtAgo: "{age} 빌드됨",
    releasesFallback: "릴리스",
  },
};
