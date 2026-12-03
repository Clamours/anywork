import type { Messages } from "./en";

export const ja: Messages = {
  layout: {
    defaultTitle: "AnyWork",
    defaultDescription:
      "AnyWork。コード、Office、日常業務のためのオープンソース AI エージェントワークスペース。",
    socialImageAlt:
      "AnyWork：Claude Code、Codex、Cursor、OpenCode、Grok、Antigravity、Office アドイン、常駐 Bots に対応するオープンソース AI エージェントワークスペース。",
    homeLabel: "AnyWork ホーム",
    navCapabilities: "主な機能",
    navScenarios: "マルチデバイス",
    download: "ダウンロード",
    starsLabel: "GitHub で AnyWork にスターを付ける（{stars} スター）",
    language: "言語",
    mitLicensed: "MIT ライセンス",
    iosApp: "iOS",
    androidApp: "Android",
    terms: "利用規約",
    privacy: "プライバシー",
    security: "セキュリティ",
  },
  home: {
    title: "AnyWork | オープンソースの AI エージェントワークスペース",
    description:
      "AnyWork。コード、Office 共同編集、常駐 Bots、マルチデバイス承認を統合したオープンソース AI ワークスペース。",
    heroLead: "ひとつの作業場で、",
    heroPrefix: "AI に任せる ",
    heroWords: ["コード", "表計算", "文書", "巡回"],
    heroSuffix: "",
    heroSlotHint: "クリックして切替",
    heroSub:
      "既存のサブスクのまま Claude Code、Codex、Cursor などを統合制御。Office 共同編集、常駐 Bots、スマホ承認まで軽快にこなせます。",
    downloadForMac: "macOS 版をダウンロード",
    downloadForWindows: "Windows 版をダウンロード",
    downloadForLinux: "Linux 版をダウンロード",
    downloadForIos: "iOS 版をダウンロード",
    downloadForAndroid: "Android 版をダウンロード",
    secondaryDownload: "全プラットフォーム",
    sourceLink: "GitHub ソース",
    officeAddinLink: "Office アドイン",
    stageTabsLabel: "製品画面の切替",
    inspectScreenshot: "拡大表示",
    closePreview: "プレビューを閉じる",
    stageTabs: {
      workspace: "ワークベンチ",
      coding: "マルチエージェント",
      bots: "常駐 Bots",
    },
    stageAlts: {
      workspace:
        "プロジェクトスペースと対話型 Excel 予算表を並べて表示したライトテーマの AnyWork 画面",
      coding: "ファイルツリー、差分サマリー、Markdown プレビューを備えた AnyWork 開発画面",
      bots: "AI チームメイトのスレッドと SOUL.md インスペクタを開いた AnyWork Bots 画面",
    },
    capTitle: "開発にも、日々のデスクワークにも",
    capSub:
      "エージェントをターミナルだけに閉じ込めない。Office 共同編集、常駐 Bots、成果物ライブラリ、Git Worktree をひとつの静かな作業場へ。",
    capOffice: {
      badge: "Office アドイン",
      title: "Word・Excel・PPT の中でそのまま共創",
      body: "コピペの往復は不要。ローカルエージェントが選択範囲と数式をリアルタイムに読み取り、変更履歴と差分を確認してから反映します。",
      excelAlt: "Q4 Forecast.xlsx をローカルエージェントと共同分析する AnyWork Excel アドイン画面",
      wordAlt: "Product Brief.docx を変更履歴付きで共同編集する AnyWork Word アドイン画面",
    },
    capBots: {
      badge: "常駐 Bots",
      title: "好みを覚え、予定通りに動く AI 同僚",
      body: "シンプルな SOUL.md に役割を書くだけ。進行中のスペースを見守り、定時巡回をこなし、機密保護付きのローカルメモリを育てます。",
      shotAlt: "稼働中の AI Bot と右側の SOUL.md 記憶インスペクタを表示した AnyWork Bots 画面",
    },
    capOutputs: {
      badge: "スペースと成果物",
      title: "文書、表、成果物を一か所で即プレビュー",
      body: "エージェントが生み出した資料はすべて成果物ライブラリに整理。Markdown キャンバスや Excel ブックをアプリを切り替えずに確認できます。",
      shotAlt:
        "Markdown、Excel、Word、PowerPoint の成果物を一覧表示する AnyWork 成果物ライブラリ画面",
    },
    capGit: {
      badge: "ネイティブ Git",
      title: "その場で Diff 確認、そのまま PR 作成",
      body: "各スレッドは独立した Git Worktree で動作し、ターンごとにチェックポイントを記録。差分確認から復元、PR 作成までシームレスです。",
      shotAlt:
        "変更ファイルツリーとシンタックスハイライト付きコードレビューを表示する AnyWork Git 差分画面",
    },
    scenariosTitle: "デスクで始めて、どこでも承認",
    scenariosSub:
      "ひとつのローカルサーバーがデスクトップ、Web、iOS、Android、MCP、定時タスクを LAN や Tailscale 経由で安全につなぎます。",
    scenarios: {
      mobile: {
        tabTitle: "モバイル連携",
        badge: "リモート承認",
        title: "席を離れていても、手元でそのまま判断",
        desc: "離席前にタスクを任せ、iOS や Android からスレッド全体とライブ差分を確認。ワンタップでコマンド実行を承認できます。",
        shotAlt: "ライトテーマで進行中スレッドを表示する AnyWork モバイルアプリ画面",
      },
      mcp: {
        tabTitle: "MCP & スキル",
        badge: "高い拡張性",
        title: "公式 MCP サーバーをワンクリック接続",
        desc: "Customize で独自スキルやリモート MCP コネクタを一元管理。GitHub や Linear、チーム標準をすべてのエージェントで共有できます。",
        shotAlt: "MCP ハブと公式リモートコネクタ一覧を表示する AnyWork Customize 画面",
      },
      scheduled: {
        tabTitle: "スケジュール実行",
        badge: "自動巡回",
        title: "朝のブリーフィングや巡回を自動化",
        desc: "朝ブリーフィング、週次レポート、予算チェック、フォルダ要約のテンプレートからすぐ開始。すべてローカルで静かに実行されます。",
        shotAlt: "朝ブリーフィングや週次レポートのテンプレートが並ぶ AnyWork スケジュール画面",
      },
      workbench: {
        tabTitle: "文書ワークベンチ",
        badge: "分割プレビュー",
        title: "チャットのすぐ横で表計算をリアルタイム確認",
        desc: "ウィンドウを行き来せずに、複数シートの Excel や企画書、Markdown 仕様書をエージェントとの会話の横で直接検証できます。",
        shotAlt:
          "プロジェクトサイドバーの横に Excel ワークブックを開いた AnyWork 文書ワークベンチ画面",
      },
    },
    ecoTitle: "サブスクは持ち込み、いつもの道具と一体に",
    ecoSub:
      "トークン上乗せゼロ。すでにお使いのエージェントと Office ツールをそのまま接続でき、MIT ライセンスで完全にオープンです。",
    ecoFootnote: "キー再販なし · スレッド途中でモデル切替 · MIT オープンソース",
    ctaTitle: "今すぐ AnyWork を試す",
    ctaSub:
      "無料、オープンソース、ローカル優先。既存のサブスクをつないで、すぐに作業を始めましょう。",
    otherPlatforms: "全プラットフォーム",
    forkOnGithub: "GitHub でフォーク",
    copyCliLabel: "インストールコマンドをコピー",
    copiedLabel: "コマンドをコピー済み",
  },
  download: {
    title: "AnyWork をダウンロード（macOS、Windows、Linux）| AnyWork",
    description:
      "公式の AnyWork デスクトップアプリ（macOS、Windows、Linux）や、iOS・Android アプリをダウンロードできます。公式のダウンロードサイトは anywork.im だけです。",
    breadcrumb: "ダウンロード",
    heading: "AnyWork をダウンロード",
    channelLabel: "リリースチャンネル",
    stable: "安定版",
    nightly: "Nightly",
    intelNote: "Intel Mac をお使いですか？　{link}。",
    intelLink: "x64 版をダウンロード",
    armNote: "ARM をお使いですか？　arm64 版の {deb} または {appimage} をダウンロード。",
    mobile: "モバイル",
    iphoneIpad: "iPhone と iPad",
    terminal: "ターミナル",
    tryOnce: "インストールせずに試すなら：",
    allBuilds: "すべてのビルド：{link}",
    releasesPage: "GitHub のリリースページ",
    builtAgo: "{age}にビルド",
    releasesFallback: "リリース",
  },
};
