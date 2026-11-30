import type { OfficeAutomationOperation, OfficeHostApp, RuntimeMode } from "@t3tools/contracts";
import type { CompactOfficeOperationStep } from "@t3tools/shared/officeToolSummary";
import {
  formatAddinOfficeStep,
  formatAddinOfficeTargetLabel,
  getAddinStepExpansionLabels,
} from "./officeStepI18n.ts";

export const SUPPORTED_ADDIN_LOCALES = [
  "en",
  "zh",
  "ja",
  "ko",
  "de",
  "es",
  "fr",
  "pt-BR",
  "ru",
  "sv",
] as const;

export type AddinLocale = (typeof SUPPORTED_ADDIN_LOCALES)[number];

export function detectAddinLocale(rawLang?: string | null): AddinLocale {
  const officeLang =
    rawLang ??
    (typeof window !== "undefined"
      ? (window.Office?.context?.displayLanguage ??
        (typeof navigator !== "undefined" ? navigator.language : undefined))
      : undefined);
  const normalized = (officeLang ?? "").trim().toLowerCase();
  if (normalized.startsWith("zh")) return "zh";
  if (normalized.startsWith("ja")) return "ja";
  if (normalized.startsWith("ko")) return "ko";
  if (normalized.startsWith("de")) return "de";
  if (normalized.startsWith("es")) return "es";
  if (normalized.startsWith("fr")) return "fr";
  if (normalized.startsWith("pt")) return "pt-BR";
  if (normalized.startsWith("ru")) return "ru";
  if (normalized.startsWith("sv")) return "sv";
  return "en";
}

export interface QuickPromptItem {
  readonly id: string;
  readonly label: string;
  readonly prompt: string;
}

export interface AddinStrings {
  readonly statusConnecting: string;
  readonly statusError: string;
  readonly statusDisconnected: string;
  readonly reconnectingNotice: string;
  readonly retry: string;
  readonly reconnect: string;
  readonly history: string;
  readonly newThread: string;
  readonly connectionSettings: string;
  readonly close: string;
  readonly previewBadge: string;
  readonly untitledDoc: Record<OfficeHostApp, string>;
  readonly spaceLabel: string;
  readonly noSpace: string;
  readonly selectionIncludedAria: string;
  readonly selectionPausedAria: string;
  readonly selectionWordParagraphs: (count: number) => string;
  readonly selectionWordTable: string;
  readonly selectionWordTableRow: (rowNumber: number) => string;
  readonly selectionWordTableRowRange: (startRow: number, endRow: number) => string;
  readonly selectionPptSlide: (slideNumber: number) => string;
  readonly selectionPreviewTitle: string;
  readonly selectionPreviewEmpty: string;
  readonly selectionPreviewHeaderLabel: string;
  readonly selectionPreviewPause: string;
  readonly selectionPreviewResume: string;
  readonly trackChangesLabel: string;
  readonly trackChangesOnAria: string;
  readonly trackChangesOffAria: string;
  readonly attachFileAria: string;
  readonly attachmentUploading: string;
  readonly attachmentFailed: string;
  readonly attachmentRemoveAria: string;
  readonly attachmentEmptyError: string;
  readonly attachmentTooLargeError: (name: string, maxSize: string) => string;
  readonly attachmentLimitError: (maxCount: number) => string;
  readonly heroTitle: Record<OfficeHostApp, string>;
  readonly heroDescription: Record<OfficeHostApp, string>;
  readonly quickPrompts: Record<OfficeHostApp, ReadonlyArray<QuickPromptItem>>;
  readonly composerPlaceholder: Record<OfficeHostApp, string>;
  readonly composerDisconnectedPlaceholder: string;
  readonly sendMessage: string;
  readonly stopRun: string;
  readonly selectModel: string;
  readonly selectReasoningEffort: string;
  readonly searchModelsPlaceholder: string;
  readonly modelFavorites: string;
  readonly noFavoritesYet: string;
  readonly noModelsFound: string;
  readonly providersLabel: string;
  readonly effortHeading: string;
  readonly optionsHeading: string;
  readonly noEffortLevels: string;
  readonly permissionsLabel: string;
  readonly permissionsAria: (mode: string) => string;
  readonly runtimeModeLabels: Record<RuntimeMode, string>;
  readonly runtimeModeDescriptions: Record<RuntimeMode, string>;
  readonly managedRuntimeModeDenied: (organization: string, mode: string) => string;
  readonly showMoreModels: string;
  readonly showLessModels: string;
  readonly defaultOptionBadge: string;
  readonly optionOn: string;
  readonly optionOff: string;
  readonly speedStandard: string;
  readonly speedFast: string;
  readonly addToFavorites: string;
  readonly removeFromFavorites: string;
  readonly modelUnavailableBadge: string;
  readonly modelNewBadge: string;
  readonly providerDisabledTooltip: (label: string) => string;
  readonly providerUnavailableTooltip: (label: string, message?: string) => string;
  readonly providerLimitedTooltip: (label: string, message?: string) => string;
  readonly providerNotReadyTooltip: (label: string, message?: string) => string;
  readonly working: string;
  readonly copy: string;
  readonly copied: string;
  readonly jumpToRef: (label: string) => string;
  readonly scrollToBottom: string;
  readonly ideasHeading: string;
  readonly dropFilesToAttach: string;
  readonly searchProjectsPlaceholder: string;
  readonly noMatchingProjects: string;
  readonly searchThreadsPlaceholder: string;
  readonly noMatchingThreads: string;
  readonly copyTable: string;
  readonly copyTableMarkdown: string;
  readonly copyTableCsv: string;
  readonly showToken: string;
  readonly hideToken: string;
  readonly historyTitle: string;
  readonly historyEmpty: string;
  readonly historyResumeHint: string;
  readonly historyCurrentDoc: string;
  readonly historyOtherChats: string;
  readonly activityHeader: (count: number) => string;
  readonly moreSteps: (count: number) => string;
  readonly showAllSteps: (count: number) => string;
  readonly showFewerSteps: string;
  readonly loadingSteps: string;
  readonly formatOperationStep: (step: CompactOfficeOperationStep) => string;
  readonly formatTargetLabel: (targetLabel: string) => string;
  readonly jump: string;
  readonly approvalTitle: string;
  readonly approvalPreviewLabel: string;
  readonly approvalBefore: string;
  readonly approvalAfter: string;
  readonly approve: string;
  readonly reject: string;
  readonly affectedCells: (count: number) => string;
  readonly settingsTitle: string;
  readonly settingsHint: string;
  readonly settingsOriginLabel: string;
  readonly settingsTokenLabel: string;
  readonly settingsTokenPlaceholder: string;
  readonly saveAndConnect: string;
  readonly operationLabel: (op: OfficeAutomationOperation) => string;
}

interface AddinLocaleCatalog {
  readonly statusConnecting: string;
  readonly statusError: string;
  readonly statusDisconnected: string;
  readonly reconnectingNotice: string;
  readonly retry: string;
  readonly reconnect: string;
  readonly history: string;
  readonly newThread: string;
  readonly connectionSettings: string;
  readonly close: string;
  readonly previewBadge: string;
  readonly untitledDoc: Record<OfficeHostApp, string>;
  readonly spaceLabel: string;
  readonly noSpace: string;
  readonly selectionIncludedAria: string;
  readonly selectionPausedAria: string;
  readonly selectionWordParagraphs: string;
  readonly selectionWordTable: string;
  readonly selectionWordTableRow: string;
  readonly selectionWordTableRowRange: string;
  readonly selectionPptSlide: string;
  readonly selectionPreviewTitle: string;
  readonly selectionPreviewEmpty: string;
  readonly selectionPreviewHeaderLabel: string;
  readonly selectionPreviewPause: string;
  readonly selectionPreviewResume: string;
  readonly trackChangesLabel: string;
  readonly trackChangesOnAria: string;
  readonly trackChangesOffAria: string;
  readonly attachFileAria: string;
  readonly attachmentUploading: string;
  readonly attachmentFailed: string;
  readonly attachmentRemoveAria: string;
  readonly attachmentEmptyError: string;
  readonly attachmentTooLargeError: string;
  readonly attachmentLimitError: string;
  readonly heroTitle: Record<OfficeHostApp, string>;
  readonly heroDescription: Record<OfficeHostApp, string>;
  readonly quickPrompts: Record<OfficeHostApp, ReadonlyArray<QuickPromptItem>>;
  readonly composerPlaceholder: Record<OfficeHostApp, string>;
  readonly composerDisconnectedPlaceholder: string;
  readonly sendMessage: string;
  readonly stopRun: string;
  readonly selectModel: string;
  readonly selectReasoningEffort: string;
  readonly searchModelsPlaceholder: string;
  readonly modelFavorites: string;
  readonly noFavoritesYet: string;
  readonly noModelsFound: string;
  readonly providersLabel: string;
  readonly effortHeading: string;
  readonly optionsHeading: string;
  readonly noEffortLevels: string;
  readonly permissionsLabel: string;
  readonly permissionsAria: string;
  readonly runtimeModeLabels: Record<RuntimeMode, string>;
  readonly runtimeModeDescriptions: Record<RuntimeMode, string>;
  readonly managedRuntimeModeDenied: string;
  readonly showMoreModels: string;
  readonly showLessModels: string;
  readonly defaultOptionBadge: string;
  readonly optionOn: string;
  readonly optionOff: string;
  readonly speedStandard: string;
  readonly speedFast: string;
  readonly addToFavorites: string;
  readonly removeFromFavorites: string;
  readonly modelUnavailableBadge: string;
  readonly modelNewBadge: string;
  readonly providerDisabledTooltip: string;
  readonly providerUnavailableTooltip: string;
  readonly providerUnavailableWithMessageTooltip: string;
  readonly providerLimitedTooltip: string;
  readonly providerLimitedWithMessageTooltip: string;
  readonly providerNotReadyTooltip: string;
  readonly providerNotReadyWithMessageTooltip: string;
  readonly working: string;
  readonly copy: string;
  readonly copied: string;
  readonly jumpToRef: string;
  readonly scrollToBottom: string;
  readonly ideasHeading: string;
  readonly dropFilesToAttach: string;
  readonly searchProjectsPlaceholder: string;
  readonly noMatchingProjects: string;
  readonly searchThreadsPlaceholder: string;
  readonly noMatchingThreads: string;
  readonly copyTable: string;
  readonly copyTableMarkdown: string;
  readonly copyTableCsv: string;
  readonly showToken: string;
  readonly hideToken: string;
  readonly historyTitle: string;
  readonly historyEmpty: string;
  readonly historyResumeHint: string;
  readonly historyCurrentDoc: string;
  readonly historyOtherChats: string;
  readonly activityHeader: string;
  readonly moreSteps: string;
  readonly jump: string;
  readonly approvalTitle: string;
  readonly approvalPreviewLabel: string;
  readonly approvalBefore: string;
  readonly approvalAfter: string;
  readonly approve: string;
  readonly reject: string;
  readonly affectedCells: string;
  readonly settingsTitle: string;
  readonly settingsHint: string;
  readonly settingsOriginLabel: string;
  readonly settingsTokenLabel: string;
  readonly settingsTokenPlaceholder: string;
  readonly saveAndConnect: string;
  readonly operations: Record<OfficeAutomationOperation, string>;
}

const EN_CATALOG: AddinLocaleCatalog = {
  statusConnecting: "Connecting…",
  statusError: "Connection error",
  statusDisconnected: "Disconnected",
  reconnectingNotice: "Reconnecting to local AnyWork…",
  retry: "Retry",
  reconnect: "Reconnect",
  history: "Thread history",
  newThread: "New chat",
  connectionSettings: "Connection settings",
  close: "Close",
  previewBadge: "Preview",
  untitledDoc: {
    excel: "Untitled Workbook",
    word: "Untitled Document",
    powerpoint: "Untitled Presentation",
  },
  spaceLabel: "Project",
  noSpace: "No project selected",
  selectionIncludedAria: "Selection context included. Click to pause.",
  selectionPausedAria: "Click to automatically include active selection context.",
  selectionWordParagraphs: "{count} paragraphs",
  selectionWordTable: "Table",
  selectionWordTableRow: "Table · Row {row}",
  selectionWordTableRowRange: "Table · Rows {start}–{end}",
  selectionPptSlide: "Slide {num}",
  selectionPreviewTitle: "Active selection",
  selectionPreviewEmpty: "Empty selection (surrounding and table context will still be read)",
  selectionPreviewHeaderLabel: "Header",
  selectionPreviewPause: "Pause",
  selectionPreviewResume: "Include",
  trackChangesLabel: "Track Changes",
  trackChangesOnAria: "Word Track Changes ON by default. Click to turn off.",
  trackChangesOffAria: "Word Track Changes OFF by default. Click to turn on.",
  attachFileAria: "Attach reference files (PDF, Office docs, CSV, images)",
  attachmentUploading: "Uploading…",
  attachmentFailed: "Upload failed",
  attachmentRemoveAria: "Remove attachment",
  attachmentEmptyError: "Cannot attach an empty file.",
  attachmentTooLargeError: "{name} exceeds the {maxSize} attachment limit.",
  attachmentLimitError: "Up to {maxCount} files can be attached per message.",
  heroTitle: {
    excel: "Work alongside your agent in Excel",
    word: "Work alongside your agent in Word",
    powerpoint: "Work alongside your agent in PowerPoint",
  },
  heroDescription: {
    excel:
      "Keep editing your workbook while AnyWork inspects ranges, audits formulas, and updates cells in real time. Large overwrites always pause here for approval.",
    word: "Keep writing while AnyWork outlines sections, suggests Track Changes edits, and attaches inline review comments you can accept or reject.",
    powerpoint:
      "Keep designing while AnyWork reviews your deck structure, tightens slide copy, and drafts speaker notes directly in place.",
  },
  quickPrompts: {
    excel: [
      {
        id: "audit",
        label: "Audit formulas & anomalies",
        prompt:
          "Audit this workbook for formula errors (#REF!, #DIV/0!, #VALUE!, #NAME?) and hardcoded numbers inside formula columns, and report each issue with exact cell addresses.",
      },
      {
        id: "explain",
        label: "Explain selection",
        prompt:
          "Inspect my currently selected range in Excel and clearly explain what the data, formulas, and key takeaways are.",
      },
      {
        id: "format",
        label: "Format selected table",
        prompt:
          "Review the selected range and apply clean financial formatting (headers, number formats, and auto-fitted column widths) without altering values or formulas.",
      },
    ],
    word: [
      {
        id: "outline",
        label: "Summarize document outline",
        prompt:
          "Read the active Word document outline and key sections, summarize the structure, and highlight any gaps or clarity issues.",
      },
      {
        id: "polish",
        label: "Polish selection (Track Changes)",
        prompt:
          "Read my selected paragraphs and propose a tighter, clearer rewrite with Track Changes enabled.",
      },
      {
        id: "review",
        label: "Add inline review comments",
        prompt:
          "Review the active document and attach native Word comments on unclear phrasing or unsupported claims without modifying body text.",
      },
    ],
    powerpoint: [
      {
        id: "deck-outline",
        label: "Review deck narrative",
        prompt:
          "Read the full presentation outline and summarize the storyline, flagging slides that could be tightened or restructured.",
      },
      {
        id: "polish-slide",
        label: "Tighten active slide copy",
        prompt:
          "Read all text boxes on the active slide, sharpen the headline and bullet copy, and update the shapes in place.",
      },
      {
        id: "notes",
        label: "Draft speaker notes",
        prompt:
          "Read the active slide and write concise, natural ~1-minute speaker notes directly into its notes pane.",
      },
    ],
  },
  composerPlaceholder: {
    excel: "Ask AnyWork about this workbook…",
    word: "Ask AnyWork about this document…",
    powerpoint: "Ask AnyWork about this deck…",
  },
  composerDisconnectedPlaceholder: "Connect to an AnyWork server to start…",
  sendMessage: "Send message",
  stopRun: "Stop active run",
  selectModel: "Select model",
  selectReasoningEffort: "Select reasoning effort",
  searchModelsPlaceholder: "Search models...",
  modelFavorites: "Favorites",
  noFavoritesYet: "No favorites yet",
  noModelsFound: "No models found",
  providersLabel: "Providers",
  effortHeading: "Effort",
  optionsHeading: "Options",
  noEffortLevels: "No effort levels",
  permissionsLabel: "Permissions",
  permissionsAria: "Permissions: {mode}",
  runtimeModeLabels: {
    "approval-required": "Supervised",
    "auto-accept-edits": "Auto-accept edits",
    auto: "Auto",
    "full-access": "Full access",
  },
  runtimeModeDescriptions: {
    "approval-required": "Ask before commands and file changes.",
    "auto-accept-edits": "Auto-approve edits, ask before other actions.",
    auto: "Supported providers approve routine actions; others still ask.",
    "full-access": "Allow commands and edits without prompts.",
  },
  managedRuntimeModeDenied: "{organization} limits threads to {mode}.",
  showMoreModels: "Show more",
  showLessModels: "Show less",
  defaultOptionBadge: "Default",
  optionOn: "On",
  optionOff: "Off",
  speedStandard: "Standard",
  speedFast: "Fast",
  addToFavorites: "Add to favorites",
  removeFromFavorites: "Remove from favorites",
  modelUnavailableBadge: "Unavailable",
  modelNewBadge: "New",
  providerDisabledTooltip: "{label}: Disabled in settings.",
  providerUnavailableTooltip: "{label}: Unavailable.",
  providerUnavailableWithMessageTooltip: "{label}: Unavailable. {message}",
  providerLimitedTooltip: "{label}: Limited.",
  providerLimitedWithMessageTooltip: "{label}: Limited. {message}",
  providerNotReadyTooltip: "{label}: Not ready.",
  providerNotReadyWithMessageTooltip: "{label}: Not ready. {message}",
  working: "Working…",
  copy: "Copy",
  copied: "Copied",
  jumpToRef: "Jump to {label}",
  scrollToBottom: "Scroll to end",
  ideasHeading: "Ideas for you",
  dropFilesToAttach: "Drop files to attach",
  searchProjectsPlaceholder: "Search projects...",
  noMatchingProjects: "No matching projects.",
  searchThreadsPlaceholder: "Search threads...",
  noMatchingThreads: "No matching threads",
  copyTable: "Copy table",
  copyTableMarkdown: "Copy as Markdown",
  copyTableCsv: "Copy as CSV",
  showToken: "Show token",
  hideToken: "Hide token",
  historyTitle: "Recent threads",
  historyEmpty: "No Office threads in this project yet",
  historyResumeHint: "Click to resume",
  historyCurrentDoc: "Current document",
  historyOtherChats: "Other project chats",
  activityHeader: "{count} document actions",
  moreSteps: "+{count} more",
  jump: "Jump",
  approvalTitle: "Confirm modification",
  approvalPreviewLabel: "Preview",
  approvalBefore: "Before",
  approvalAfter: "After",
  approve: "Approve",
  reject: "Reject",
  affectedCells: "{count} cells",
  settingsTitle: "AnyWork Server Connection",
  settingsHint:
    "Leave both fields blank to auto-connect to local AnyWork Desktop. Only fill these in for a remote or Tailscale AnyWork server.",
  settingsOriginLabel: "Remote server origin (optional)",
  settingsTokenLabel: "Pairing or bearer token (remote only)",
  settingsTokenPlaceholder: "Paste AnyWork pairing credential",
  saveAndConnect: "Save & Connect",
  operations: {
    status: "Check document status",
    navigate: "Navigate selection",
    save: "Save document",
    excel_read: "Read Excel workbook",
    excel_edit: "Edit Excel workbook",
    excel_review: "Manage Excel comments",
    excel_execute_script: "Run Excel script",
    word_read: "Read Word document",
    word_edit: "Edit Word document",
    word_review: "Manage comments & changes",
    word_execute_script: "Run Word script",
    ppt_read: "Read PowerPoint deck",
    ppt_edit: "Edit PowerPoint deck",
    ppt_execute_script: "Run PowerPoint script",
  },
};

const ZH_CATALOG: AddinLocaleCatalog = {
  statusConnecting: "连接中…",
  statusError: "连接异常",
  statusDisconnected: "已断开",
  reconnectingNotice: "正在重连本地 AnyWork 服务…",
  retry: "重试",
  reconnect: "重新连接",
  history: "历史会话",
  newThread: "新建会话",
  connectionSettings: "连接设置",
  close: "关闭",
  previewBadge: "预览模式",
  untitledDoc: {
    excel: "未命名工作簿",
    word: "未命名文档",
    powerpoint: "未命名演示文稿",
  },
  spaceLabel: "项目",
  noSpace: "未绑定项目",
  selectionIncludedAria: "已自动附带当前选区上下文，点击暂停",
  selectionPausedAria: "点击自动附带当前选区上下文",
  selectionWordParagraphs: "{count} 个段落",
  selectionWordTable: "表格",
  selectionWordTableRow: "表格 · 第 {row} 行",
  selectionWordTableRowRange: "表格 · 第 {start}–{end} 行",
  selectionPptSlide: "第 {num} 页",
  selectionPreviewTitle: "当前选区",
  selectionPreviewEmpty: "空白选区（仍会自动读取周边上下文与所在表格）",
  selectionPreviewHeaderLabel: "表头",
  selectionPreviewPause: "暂停附带",
  selectionPreviewResume: "恢复附带",
  trackChangesLabel: "修订",
  trackChangesOnAria: "Word 修订模式（Track Changes）默认开启，点击关闭",
  trackChangesOffAria: "Word 修订模式（Track Changes）默认关闭，点击开启",
  attachFileAria: "添加参考文件（PDF、Office 文档、CSV、图片）",
  attachmentUploading: "上传中…",
  attachmentFailed: "上传失败",
  attachmentRemoveAria: "移除附件",
  attachmentEmptyError: "不能附加空文件。",
  attachmentTooLargeError: "{name} 超过了 {maxSize} 的附件大小限制。",
  attachmentLimitError: "每条消息最多附加 {maxCount} 个文件。",
  heroTitle: {
    excel: "在 Excel 中与 Agent 实时协同",
    word: "在 Word 中与 Agent 实时协同",
    powerpoint: "在 PowerPoint 中与 Agent 实时协同",
  },
  heroDescription: {
    excel:
      "你可以随时继续编辑表格，AnyWork 会实时读取选区、审计公式并修改单元格。大范围覆盖前会先在这里征求确认。",
    word: "你可以随时继续撰写文档，AnyWork 会通过修订模式提出改写建议、添加批注并梳理大纲，所有改动都可一键审阅。",
    powerpoint:
      "你可以随时调整页面排版，AnyWork 会读取整套幻灯片大纲、优化页内文案并撰写演讲者备注。",
  },
  quickPrompts: {
    excel: [
      {
        id: "audit",
        label: "审计公式与异常值",
        prompt:
          "请审计当前工作表中的公式错误（#REF!、#DIV/0!、#VALUE!、#NAME? 等）以及公式列中被硬编码覆盖的数字，并按单元格地址逐条列出问题与修复建议。",
      },
      {
        id: "explain",
        label: "解读当前选中区域",
        prompt:
          "请读取我当前在 Excel 中选中的区域，简洁清晰地解释其中的数据结构、计算逻辑和关键发现。",
      },
      {
        id: "format",
        label: "美化当前表格样式",
        prompt:
          "请检查当前选中区域的表格，在不改动任何数值与公式的前提下，应用专业清晰的标题样式、数字格式并自动适配列宽。",
      },
    ],
    word: [
      {
        id: "outline",
        label: "梳理文档结构与摘要",
        prompt:
          "请读取当前 Word 文档大纲与核心段落，提炼文档结构摘要，并指出逻辑或表达上可改进之处。",
      },
      {
        id: "polish",
        label: "修订模式润色选中内容",
        prompt:
          "请读取我当前选中的段落，在开启修订模式（Track Changes）的前提下对其进行专业、精炼的语言润色。",
      },
      {
        id: "review",
        label: "添加行内审阅批注",
        prompt:
          "请审阅当前文档的重点段落，针对表述模糊或数据不一致的位置添加原生行内批注，不要直接删改原文。",
      },
    ],
    powerpoint: [
      {
        id: "deck-outline",
        label: "梳理整套 PPT 大纲",
        prompt: "请读取整套演示文稿的大纲与各页核心标题，总结叙事结构并给出页面精简或补充建议。",
      },
      {
        id: "polish-slide",
        label: "优化当前页文案",
        prompt:
          "请读取当前幻灯片的全部文本框内容，提炼更简洁有力的标题与要点文案，并直接更新到对应文本框。",
      },
      {
        id: "notes",
        label: "生成演讲者备注",
        prompt:
          "请读取当前幻灯片内容，为这一页撰写自然流畅、时长约 1 分钟的演讲者备注并写入备注栏。",
      },
    ],
  },
  composerPlaceholder: {
    excel: "针对当前工作簿提问或让 AnyWork 修改…",
    word: "针对当前文档提问或让 AnyWork 修改…",
    powerpoint: "针对当前幻灯片提问或让 AnyWork 修改…",
  },
  composerDisconnectedPlaceholder: "等待连接到本地 AnyWork 服务…",
  sendMessage: "发送消息",
  stopRun: "停止生成",
  selectModel: "选择模型",
  selectReasoningEffort: "选择推理深度",
  searchModelsPlaceholder: "搜索模型…",
  modelFavorites: "收藏",
  noFavoritesYet: "还没有收藏",
  noModelsFound: "未找到模型",
  providersLabel: "智能体提供方",
  effortHeading: "推理强度",
  optionsHeading: "选项",
  noEffortLevels: "没有可选的推理强度",
  permissionsLabel: "权限",
  permissionsAria: "权限：{mode}",
  runtimeModeLabels: {
    "approval-required": "需审批",
    "auto-accept-edits": "自动接受编辑",
    auto: "自动",
    "full-access": "完全访问",
  },
  runtimeModeDescriptions: {
    "approval-required": "执行命令和修改文件前询问。",
    "auto-accept-edits": "自动批准编辑，其他操作前询问。",
    auto: "支持此模式的提供方会自动批准常规操作，其他提供方仍会询问。",
    "full-access": "允许执行命令和编辑，无需确认。",
  },
  managedRuntimeModeDenied: "{organization} 将会话权限限制为{mode}。",
  showMoreModels: "显示更多",
  showLessModels: "收起",
  defaultOptionBadge: "默认",
  optionOn: "开启",
  optionOff: "关闭",
  speedStandard: "标准",
  speedFast: "快速",
  addToFavorites: "添加到收藏",
  removeFromFavorites: "取消收藏",
  modelUnavailableBadge: "不可用",
  modelNewBadge: "新",
  providerDisabledTooltip: "{label}：已在设置中禁用。",
  providerUnavailableTooltip: "{label}：不可用。",
  providerUnavailableWithMessageTooltip: "{label}：不可用。{message}",
  providerLimitedTooltip: "{label}：受限。",
  providerLimitedWithMessageTooltip: "{label}：受限。{message}",
  providerNotReadyTooltip: "{label}：未就绪。",
  providerNotReadyWithMessageTooltip: "{label}：未就绪。{message}",
  working: "思考与执行中…",
  copy: "复制",
  copied: "已复制",
  jumpToRef: "定位到 {label}",
  scrollToBottom: "滚动到底部",
  ideasHeading: "为你推荐",
  dropFilesToAttach: "松开即可添加附件",
  searchProjectsPlaceholder: "搜索项目…",
  noMatchingProjects: "没有匹配的项目。",
  searchThreadsPlaceholder: "搜索会话…",
  noMatchingThreads: "未找到匹配的会话",
  copyTable: "复制表格",
  copyTableMarkdown: "复制为 Markdown",
  copyTableCsv: "复制为 CSV",
  showToken: "显示令牌",
  hideToken: "隐藏令牌",
  historyTitle: "近期会话",
  historyEmpty: "当前项目暂无 Office 历史会话",
  historyResumeHint: "点击继续对话",
  historyCurrentDoc: "当前文档",
  historyOtherChats: "项目内其他会话",
  activityHeader: "已完成 {count} 项文档操作",
  moreSteps: "其余 {count} 项",
  jump: "定位",
  approvalTitle: "修改确认",
  approvalPreviewLabel: "变更预览",
  approvalBefore: "修改前",
  approvalAfter: "修改后",
  approve: "允许修改",
  reject: "拒绝",
  affectedCells: "{count} 个单元格",
  settingsTitle: "AnyWork 服务连接",
  settingsHint:
    "搭配本机 AnyWork Desktop 使用时两项留空即可自动免密连接；仅连接远程或 Tailscale 服务时需要填写。",
  settingsOriginLabel: "远程服务地址（可选）",
  settingsTokenLabel: "配对令牌或 Bearer Token（仅远程）",
  settingsTokenPlaceholder: "粘贴 AnyWork 配对凭证",
  saveAndConnect: "保存并连接",
  operations: {
    status: "检查文档状态",
    navigate: "定位选区",
    save: "保存文档",
    excel_read: "读取 Excel 工作簿",
    excel_edit: "编辑 Excel 工作簿",
    excel_review: "管理 Excel 批注",
    excel_execute_script: "执行 Excel 脚本",
    word_read: "读取 Word 文档",
    word_edit: "编辑 Word 文档",
    word_review: "管理批注与修订",
    word_execute_script: "执行 Word 脚本",
    ppt_read: "读取幻灯片",
    ppt_edit: "编辑幻灯片",
    ppt_execute_script: "执行 PowerPoint 脚本",
  },
};

const JA_CATALOG: AddinLocaleCatalog = {
  ...EN_CATALOG,
  statusConnecting: "接続中…",
  statusError: "接続エラー",
  statusDisconnected: "切断済み",
  reconnectingNotice: "ローカルの AnyWork に再接続中…",
  retry: "再試行",
  reconnect: "再接続",
  history: "履歴",
  newThread: "新規チャット",
  connectionSettings: "接続設定",
  close: "閉じる",
  previewBadge: "プレビュー",
  untitledDoc: {
    excel: "無題のブック",
    word: "無題の文書",
    powerpoint: "無題のプレゼンテーション",
  },
  spaceLabel: "プロジェクト",
  noSpace: "プロジェクト未選択",
  selectionIncludedAria: "選択範囲を自動送信中（クリックで一時停止）",
  selectionPausedAria: "クリックして選択範囲を自動送信",
  selectionWordParagraphs: "{count} 段落",
  selectionWordTable: "表",
  selectionWordTableRow: "表 · {row} 行目",
  selectionWordTableRowRange: "表 · {start}–{end} 行目",
  selectionPptSlide: "スライド {num}",
  selectionPreviewTitle: "現在の選択範囲",
  selectionPreviewEmpty: "空の選択範囲（周囲の文脈と表の内容は自動で読み取られます）",
  selectionPreviewHeaderLabel: "見出し",
  selectionPreviewPause: "一時停止",
  selectionPreviewResume: "含める",
  trackChangesLabel: "変更履歴",
  trackChangesOnAria: "Word の変更履歴はデフォルトでオンです（クリックでオフ）",
  trackChangesOffAria: "Word の変更履歴はデフォルトでオフです（クリックでオン）",
  attachFileAria: "参考ファイルを添付（PDF、Office 文書、CSV、画像）",
  attachmentUploading: "アップロード中…",
  attachmentFailed: "アップロード失敗",
  attachmentRemoveAria: "添付ファイルを削除",
  attachmentEmptyError: "空のファイルは添付できません。",
  attachmentTooLargeError: "{name} は上限（{maxSize}）を超えています。",
  attachmentLimitError: "1 メッセージにつき最大 {maxCount} 件まで添付できます。",
  heroTitle: {
    excel: "Excel でエージェントとリアルタイム協業",
    word: "Word でエージェントとリアルタイム協業",
    powerpoint: "PowerPoint でエージェントとリアルタイム協業",
  },
  heroDescription: {
    excel:
      "ブックを編集しながら、AnyWork が範囲の検査・数式監査・セル更新を行います。大規模な上書きは確認後に実行されます。",
    word: "文書を執筆しながら、AnyWork が構成整理・変更履歴付きの推敲提案・コメント追加を行います。",
    powerpoint:
      "スライドを編集しながら、AnyWork が全体構成の確認・テキストの改善・発表者ノートの作成を行います。",
  },
  composerPlaceholder: {
    excel: "このブックについて AnyWork に質問…",
    word: "この文書について AnyWork に質問…",
    powerpoint: "このスライドについて AnyWork に質問…",
  },
  composerDisconnectedPlaceholder: "開始するには AnyWork サーバーに接続してください…",
  sendMessage: "送信",
  stopRun: "停止",
  selectModel: "モデルを選択",
  selectReasoningEffort: "推論レベルを選択",
  searchModelsPlaceholder: "モデルを検索...",
  modelFavorites: "お気に入り",
  noFavoritesYet: "お気に入りはまだありません",
  noModelsFound: "モデルが見つかりません",
  providersLabel: "プロバイダー",
  effortHeading: "推論レベル",
  optionsHeading: "オプション",
  noEffortLevels: "推論レベルはありません",
  permissionsLabel: "権限",
  permissionsAria: "権限: {mode}",
  runtimeModeLabels: {
    "approval-required": "要承認",
    "auto-accept-edits": "編集を自動承認",
    auto: "自動",
    "full-access": "フルアクセス",
  },
  runtimeModeDescriptions: {
    "approval-required": "コマンドとファイルの変更の前に確認します。",
    "auto-accept-edits": "編集は自動承認し、その他の操作の前に確認します。",
    auto: "対応しているプロバイダーは日常的な操作を承認し、それ以外は確認します。",
    "full-access": "確認なしでコマンドと編集を許可します。",
  },
  managedRuntimeModeDenied: "{organization} はスレッドを {mode} に制限しています。",
  showMoreModels: "さらに表示",
  showLessModels: "表示を減らす",
  defaultOptionBadge: "デフォルト",
  optionOn: "オン",
  optionOff: "オフ",
  speedStandard: "標準",
  speedFast: "高速",
  addToFavorites: "お気に入りに追加",
  removeFromFavorites: "お気に入りから削除",
  modelUnavailableBadge: "利用不可",
  modelNewBadge: "新規",
  providerDisabledTooltip: "{label}: 設定で無効化されています。",
  providerUnavailableTooltip: "{label}: 利用不可。",
  providerUnavailableWithMessageTooltip: "{label}: 利用不可。{message}",
  providerLimitedTooltip: "{label}: 制限あり。",
  providerLimitedWithMessageTooltip: "{label}: 制限あり。{message}",
  providerNotReadyTooltip: "{label}: 未準備。",
  providerNotReadyWithMessageTooltip: "{label}: 未準備。{message}",
  working: "実行中…",
  copy: "コピー",
  copied: "コピー済み",
  jumpToRef: "{label} へ移動",
  scrollToBottom: "末尾までスクロール",
  ideasHeading: "おすすめアイデア",
  dropFilesToAttach: "ファイルをドロップして添付",
  searchProjectsPlaceholder: "プロジェクトを検索...",
  noMatchingProjects: "一致するプロジェクトはありません。",
  searchThreadsPlaceholder: "スレッドを検索...",
  noMatchingThreads: "一致するスレッドはありません",
  copyTable: "表をコピー",
  copyTableMarkdown: "Markdown としてコピー",
  copyTableCsv: "CSV としてコピー",
  showToken: "トークンを表示",
  hideToken: "トークンを非表示",
  historyTitle: "最近のスレッド",
  historyEmpty: "このプロジェクトに Office スレッドはまだありません",
  historyResumeHint: "クリックして再開",
  historyCurrentDoc: "現在のドキュメント",
  historyOtherChats: "プロジェクト内の他のチャット",
  activityHeader: "{count} 件のドキュメント操作",
  moreSteps: "ほか {count} 件",
  jump: "移動",
  approvalTitle: "変更の確認",
  approvalPreviewLabel: "プレビュー",
  approvalBefore: "変更前",
  approvalAfter: "変更後",
  approve: "承認",
  reject: "拒否",
  affectedCells: "{count} セル",
  settingsTitle: "AnyWork サーバー接続",
  settingsHint:
    "ローカルの AnyWork Desktop を使う場合は空欄のまま自動接続できます。リモート／Tailscale 接続時のみ入力してください。",
  settingsOriginLabel: "リモートサーバー URL（任意）",
  settingsTokenLabel: "ペアリング／Bearer トークン（リモートのみ）",
  settingsTokenPlaceholder: "AnyWork ペアリング認証情報を貼り付け",
  saveAndConnect: "保存して接続",
};

const KO_CATALOG: AddinLocaleCatalog = {
  ...EN_CATALOG,
  statusConnecting: "연결 중…",
  statusError: "연결 오류",
  statusDisconnected: "연결 끊김",
  reconnectingNotice: "로컬 AnyWork에 다시 연결하는 중…",
  retry: "재시도",
  reconnect: "다시 연결",
  history: "스레드 기록",
  newThread: "새 대화",
  connectionSettings: "연결 설정",
  close: "닫기",
  previewBadge: "미리보기",
  untitledDoc: {
    excel: "제목 없는 통합 문서",
    word: "제목 없는 문서",
    powerpoint: "제목 없는 프레젠테이션",
  },
  spaceLabel: "프로젝트",
  noSpace: "선택된 프로젝트 없음",
  selectionIncludedAria: "선택 영역 컨텍스트 포함됨(클릭하여 일시 중지)",
  selectionPausedAria: "클릭하여 선택 영역 컨텍스트 자동 포함",
  selectionWordParagraphs: "{count}개 단락",
  selectionWordTable: "표",
  selectionWordTableRow: "표 · {row}행",
  selectionWordTableRowRange: "표 · {start}–{end}행",
  selectionPptSlide: "슬라이드 {num}",
  selectionPreviewTitle: "현재 선택 영역",
  selectionPreviewEmpty: "빈 선택 영역(주변 문맥과 표 내용은 자동으로 읽힙니다)",
  selectionPreviewHeaderLabel: "머리글",
  selectionPreviewPause: "일시 중지",
  selectionPreviewResume: "포함",
  trackChangesLabel: "변경 추적",
  trackChangesOnAria: "Word 변경 내용 추적이 기본적으로 켜져 있습니다. 클릭하여 끄세요.",
  trackChangesOffAria: "Word 변경 내용 추적이 기본적으로 꺼져 있습니다. 클릭하여 켜세요.",
  attachFileAria: "참고 파일 첨부(PDF, Office 문서, CSV, 이미지)",
  attachmentUploading: "업로드 중…",
  attachmentFailed: "업로드 실패",
  attachmentRemoveAria: "첨부 파일 제거",
  attachmentEmptyError: "빈 파일은 첨부할 수 없습니다.",
  attachmentTooLargeError: "{name} 파일이 {maxSize} 제한을 초과합니다.",
  attachmentLimitError: "메시지당 최대 {maxCount}개의 파일을 첨부할 수 있습니다.",
  heroTitle: {
    excel: "Excel에서 에이전트와 실시간 협업",
    word: "Word에서 에이전트와 실시간 협업",
    powerpoint: "PowerPoint에서 에이전트와 실시간 협업",
  },
  heroDescription: {
    excel:
      "통합 문서를 편집하는 동안 AnyWork가 범위를 검사하고 수식을 감사하며 셀을 실시간으로 업데이트합니다.",
    word: "문서를 작성하는 동안 AnyWork가 개요를 정리하고 변경 내용 추적으로 수정 제안과 메모를 남깁니다.",
    powerpoint:
      "슬라이드를 디자인하는 동안 AnyWork가 구성을 검토하고 문구를 다듬으며 발표자 노트를 작성합니다.",
  },
  composerPlaceholder: {
    excel: "이 통합 문서에 대해 AnyWork에 질문하세요…",
    word: "이 문서에 대해 AnyWork에 질문하세요…",
    powerpoint: "이 프레젠테이션에 대해 AnyWork에 질문하세요…",
  },
  composerDisconnectedPlaceholder: "시작하려면 AnyWork 서버에 연결하세요…",
  sendMessage: "메시지 보내기",
  stopRun: "실행 중지",
  selectModel: "모델 선택",
  selectReasoningEffort: "추론 수준 선택",
  searchModelsPlaceholder: "모델 검색...",
  modelFavorites: "즐겨찾기",
  noFavoritesYet: "아직 즐겨찾기가 없습니다",
  noModelsFound: "모델을 찾을 수 없음",
  providersLabel: "제공자",
  effortHeading: "추론 수준",
  optionsHeading: "옵션",
  noEffortLevels: "추론 수준 없음",
  permissionsLabel: "권한",
  permissionsAria: "권한: {mode}",
  runtimeModeLabels: {
    "approval-required": "감독",
    "auto-accept-edits": "편집 자동 수락",
    auto: "자동",
    "full-access": "전체 액세스",
  },
  runtimeModeDescriptions: {
    "approval-required": "명령 실행과 파일 변경 전에 확인합니다.",
    "auto-accept-edits": "편집은 자동 승인하고 다른 작업 전에는 확인합니다.",
    auto: "지원되는 제공자는 일상적인 작업을 승인하고, 나머지는 계속 확인합니다.",
    "full-access": "확인 없이 명령과 편집을 허용합니다.",
  },
  managedRuntimeModeDenied: "{organization}에서 스레드 권한을 {mode}(으)로 제한합니다.",
  showMoreModels: "더 보기",
  showLessModels: "간략히 보기",
  defaultOptionBadge: "기본값",
  optionOn: "켜짐",
  optionOff: "끔",
  speedStandard: "표준",
  speedFast: "빠름",
  addToFavorites: "즐겨찾기에 추가",
  removeFromFavorites: "즐겨찾기에서 제거",
  modelUnavailableBadge: "사용할 수 없음",
  modelNewBadge: "신규",
  providerDisabledTooltip: "{label}: 설정에서 비활성화됨.",
  providerUnavailableTooltip: "{label}: 사용할 수 없음.",
  providerUnavailableWithMessageTooltip: "{label}: 사용할 수 없음. {message}",
  providerLimitedTooltip: "{label}: 제한됨.",
  providerLimitedWithMessageTooltip: "{label}: 제한됨. {message}",
  providerNotReadyTooltip: "{label}: 준비되지 않음.",
  providerNotReadyWithMessageTooltip: "{label}: 준비되지 않음. {message}",
  working: "작업 중…",
  copy: "복사",
  copied: "복사됨",
  jumpToRef: "{label}(으)로 이동",
  scrollToBottom: "끝으로 스크롤",
  ideasHeading: "추천 작업",
  dropFilesToAttach: "첨부하려면 파일을 놓으세요",
  searchProjectsPlaceholder: "프로젝트 검색...",
  noMatchingProjects: "일치하는 프로젝트가 없습니다.",
  searchThreadsPlaceholder: "스레드 검색...",
  noMatchingThreads: "일치하는 스레드가 없습니다",
  copyTable: "표 복사",
  copyTableMarkdown: "Markdown으로 복사",
  copyTableCsv: "CSV로 복사",
  showToken: "토큰 표시",
  hideToken: "토큰 숨기기",
  historyTitle: "최근 스레드",
  historyEmpty: "이 프로젝트에 아직 Office 스레드가 없습니다",
  historyResumeHint: "클릭하여 이어서 대화",
  historyCurrentDoc: "현재 문서",
  historyOtherChats: "프로젝트의 다른 대화",
  activityHeader: "문서 작업 {count}건 완료",
  moreSteps: "외 {count}건",
  jump: "이동",
  approvalTitle: "수정 확인",
  approvalPreviewLabel: "미리보기",
  approvalBefore: "변경 전",
  approvalAfter: "변경 후",
  approve: "승인",
  reject: "거부",
  affectedCells: "{count}개 셀",
  settingsTitle: "AnyWork 서버 연결",
  settingsHint:
    "로컬 AnyWork Desktop 사용 시 두 항목을 비워 두면 자동 연결됩니다. 원격 또는 Tailscale 서버일 때만 입력하세요.",
  settingsOriginLabel: "원격 서버 주소(선택)",
  settingsTokenLabel: "페어링 또는 Bearer 토큰(원격 전용)",
  settingsTokenPlaceholder: "AnyWork 페어링 자격 증명 붙여넣기",
  saveAndConnect: "저장 및 연결",
};

const DE_CATALOG: AddinLocaleCatalog = {
  ...EN_CATALOG,
  statusConnecting: "Verbinden…",
  statusError: "Verbindungsfehler",
  statusDisconnected: "Getrennt",
  reconnectingNotice: "Verbindung zu lokalem AnyWork wird wiederhergestellt…",
  retry: "Erneut versuchen",
  reconnect: "Neu verbinden",
  history: "Verlauf",
  newThread: "Neuer Chat",
  connectionSettings: "Verbindungseinstellungen",
  close: "Schließen",
  previewBadge: "Vorschau",
  untitledDoc: {
    excel: "Unbenannte Arbeitsmappe",
    word: "Unbenanntes Dokument",
    powerpoint: "Unbenannte Präsentation",
  },
  spaceLabel: "Projekt",
  noSpace: "Kein Projekt ausgewählt",
  selectionIncludedAria: "Auswahlkontext aktiv. Zum Pausieren klicken.",
  selectionPausedAria: "Klicken, um Auswahlkontext automatisch einzubeziehen.",
  selectionWordParagraphs: "{count} Absätze",
  selectionWordTable: "Tabelle",
  selectionWordTableRow: "Tabelle · Zeile {row}",
  selectionWordTableRowRange: "Tabelle · Zeilen {start}–{end}",
  selectionPptSlide: "Folie {num}",
  selectionPreviewTitle: "Aktive Auswahl",
  selectionPreviewEmpty: "Leere Auswahl (Umgebungs- und Tabellenkontext werden dennoch gelesen)",
  selectionPreviewHeaderLabel: "Kopfzeile",
  selectionPreviewPause: "Pausieren",
  selectionPreviewResume: "Einbeziehen",
  trackChangesLabel: "Änderungen",
  trackChangesOnAria: "Word-Änderungsverfolgung standardmäßig AN. Klicken zum Ausschalten.",
  trackChangesOffAria: "Word-Änderungsverfolgung standardmäßig AUS. Klicken zum Einschalten.",
  attachFileAria: "Referenzdateien anhängen (PDF, Office-Dokumente, CSV, Bilder)",
  attachmentUploading: "Wird hochgeladen…",
  attachmentFailed: "Upload fehlgeschlagen",
  attachmentRemoveAria: "Anhang entfernen",
  attachmentEmptyError: "Leere Dateien können nicht angehängt werden.",
  attachmentTooLargeError: "{name} überschreitet das Limit von {maxSize}.",
  attachmentLimitError: "Maximal {maxCount} Dateien pro Nachricht erlaubt.",
  heroTitle: {
    excel: "Gemeinsam mit deinem Agent in Excel arbeiten",
    word: "Gemeinsam mit deinem Agent in Word arbeiten",
    powerpoint: "Gemeinsam mit deinem Agent in PowerPoint arbeiten",
  },
  heroDescription: {
    excel:
      "Bearbeite deine Arbeitsmappe weiter, während AnyWork Bereiche prüft, Formeln auditiert und Zellen live aktualisiert.",
    word: "Schreibe weiter, während AnyWork Abschnitte gliedert, Änderungen verfolgt und Kommentare direkt im Dokument ergänzt.",
    powerpoint:
      "Gestalte weiter, während AnyWork die Folienstruktur prüft, Texte schärft und Sprechernotizen verfasst.",
  },
  composerPlaceholder: {
    excel: "AnyWork zu dieser Arbeitsmappe fragen…",
    word: "AnyWork zu diesem Dokument fragen…",
    powerpoint: "AnyWork zu dieser Präsentation fragen…",
  },
  composerDisconnectedPlaceholder: "Mit einem AnyWork-Server verbinden, um zu starten…",
  sendMessage: "Nachricht senden",
  stopRun: "Ausführung stoppen",
  selectModel: "Modell wählen",
  selectReasoningEffort: "Denktiefe wählen",
  searchModelsPlaceholder: "Modelle durchsuchen...",
  modelFavorites: "Favoriten",
  noFavoritesYet: "Noch keine Favoriten",
  noModelsFound: "Keine Modelle gefunden",
  providersLabel: "Anbieter",
  effortHeading: "Aufwand",
  optionsHeading: "Optionen",
  noEffortLevels: "Keine Aufwandsstufen",
  permissionsLabel: "Berechtigungen",
  permissionsAria: "Berechtigungen: {mode}",
  runtimeModeLabels: {
    "approval-required": "Beaufsichtigt",
    "auto-accept-edits": "Änderungen automatisch annehmen",
    auto: "Automatisch",
    "full-access": "Vollzugriff",
  },
  runtimeModeDescriptions: {
    "approval-required": "Vor Befehlen und Dateiänderungen nachfragen.",
    "auto-accept-edits": "Änderungen automatisch genehmigen, vor anderen Aktionen nachfragen.",
    auto: "Unterstützte Anbieter genehmigen Routineaktionen; andere fragen weiterhin nach.",
    "full-access": "Befehle und Änderungen ohne Nachfrage erlauben.",
  },
  managedRuntimeModeDenied: "{organization} beschränkt Threads auf {mode}.",
  showMoreModels: "Mehr anzeigen",
  showLessModels: "Weniger anzeigen",
  defaultOptionBadge: "Standard",
  optionOn: "An",
  optionOff: "Aus",
  speedStandard: "Standard",
  speedFast: "Schnell",
  addToFavorites: "Zu Favoriten hinzufügen",
  removeFromFavorites: "Aus Favoriten entfernen",
  modelUnavailableBadge: "Nicht verfügbar",
  modelNewBadge: "Neu",
  providerDisabledTooltip: "{label}: In den Einstellungen deaktiviert.",
  providerUnavailableTooltip: "{label}: Nicht verfügbar.",
  providerUnavailableWithMessageTooltip: "{label}: Nicht verfügbar. {message}",
  providerLimitedTooltip: "{label}: Eingeschränkt.",
  providerLimitedWithMessageTooltip: "{label}: Eingeschränkt. {message}",
  providerNotReadyTooltip: "{label}: Nicht bereit.",
  providerNotReadyWithMessageTooltip: "{label}: Nicht bereit. {message}",
  working: "Arbeitet…",
  copy: "Kopieren",
  copied: "Kopiert",
  jumpToRef: "Zu {label} springen",
  scrollToBottom: "Zum Ende scrollen",
  ideasHeading: "Ideen für dich",
  dropFilesToAttach: "Dateien zum Anhängen ablegen",
  searchProjectsPlaceholder: "Projekte durchsuchen...",
  noMatchingProjects: "Keine passenden Projekte.",
  searchThreadsPlaceholder: "Threads durchsuchen...",
  noMatchingThreads: "Keine passenden Threads",
  copyTable: "Tabelle kopieren",
  copyTableMarkdown: "Als Markdown kopieren",
  copyTableCsv: "Als CSV kopieren",
  showToken: "Token anzeigen",
  hideToken: "Token ausblenden",
  historyTitle: "Letzte Threads",
  historyEmpty: "Noch keine Office-Threads in diesem Projekt",
  historyResumeHint: "Zum Fortsetzen klicken",
  historyCurrentDoc: "Aktuelles Dokument",
  historyOtherChats: "Andere Projekt-Chats",
  activityHeader: "{count} Dokumentaktionen",
  moreSteps: "+{count} weitere",
  jump: "Springen",
  approvalTitle: "Änderung bestätigen",
  approvalPreviewLabel: "Vorschau",
  approvalBefore: "Vorher",
  approvalAfter: "Nachher",
  approve: "Genehmigen",
  reject: "Ablehnen",
  affectedCells: "{count} Zellen",
  settingsTitle: "AnyWork-Serververbindung",
  settingsHint:
    "Lasse beide Felder für lokales AnyWork Desktop leer. Nur für Remote- oder Tailscale-Server ausfüllen.",
  settingsOriginLabel: "Remote-Server-URL (optional)",
  settingsTokenLabel: "Pairing- oder Bearer-Token (nur Remote)",
  settingsTokenPlaceholder: "AnyWork-Pairing-Zugangsdaten einfügen",
  saveAndConnect: "Speichern & verbinden",
};

const ES_CATALOG: AddinLocaleCatalog = {
  ...EN_CATALOG,
  statusConnecting: "Conectando…",
  statusError: "Error de conexión",
  statusDisconnected: "Desconectado",
  reconnectingNotice: "Reconectando con AnyWork local…",
  retry: "Reintentar",
  reconnect: "Reconectar",
  history: "Historial",
  newThread: "Nuevo chat",
  connectionSettings: "Ajustes de conexión",
  close: "Cerrar",
  previewBadge: "Vista previa",
  untitledDoc: {
    excel: "Libro sin título",
    word: "Documento sin título",
    powerpoint: "Presentación sin título",
  },
  spaceLabel: "Proyecto",
  noSpace: "Sin proyecto seleccionado",
  selectionIncludedAria: "Contexto de selección incluido. Haz clic para pausar.",
  selectionPausedAria: "Haz clic para incluir automáticamente la selección activa.",
  selectionWordParagraphs: "{count} párrafos",
  selectionWordTable: "Tabla",
  selectionWordTableRow: "Tabla · Fila {row}",
  selectionWordTableRowRange: "Tabla · Filas {start}–{end}",
  selectionPptSlide: "Diapositiva {num}",
  selectionPreviewTitle: "Selección activa",
  selectionPreviewEmpty: "Selección vacía (se leerá el contexto cercano y la tabla igualmente)",
  selectionPreviewHeaderLabel: "Encabezado",
  selectionPreviewPause: "Pausar",
  selectionPreviewResume: "Incluir",
  trackChangesLabel: "Cambios",
  trackChangesOnAria: "Control de cambios activado por defecto. Haz clic para desactivar.",
  trackChangesOffAria: "Control de cambios desactivado por defecto. Haz clic para activar.",
  attachFileAria: "Adjuntar archivos de referencia (PDF, Office, CSV, imágenes)",
  attachmentUploading: "Subiendo…",
  attachmentFailed: "Error al subir",
  attachmentRemoveAria: "Quitar archivo adjunto",
  attachmentEmptyError: "No se puede adjuntar un archivo vacío.",
  attachmentTooLargeError: "{name} supera el límite de {maxSize}.",
  attachmentLimitError: "Se pueden adjuntar hasta {maxCount} archivos por mensaje.",
  heroTitle: {
    excel: "Trabaja junto a tu agente en Excel",
    word: "Trabaja junto a tu agente en Word",
    powerpoint: "Trabaja junto a tu agente en PowerPoint",
  },
  heroDescription: {
    excel:
      "Sigue editando tu libro mientras AnyWork inspecciona rangos, audita fórmulas y actualiza celdas en tiempo real.",
    word: "Sigue escribiendo mientras AnyWork revisa el esquema, sugiere cambios con Control de cambios y añade comentarios.",
    powerpoint:
      "Sigue diseñando mientras AnyWork revisa tu presentación, mejora textos y redacta notas del orador.",
  },
  composerPlaceholder: {
    excel: "Pregunta a AnyWork sobre este libro…",
    word: "Pregunta a AnyWork sobre este documento…",
    powerpoint: "Pregunta a AnyWork sobre esta presentación…",
  },
  composerDisconnectedPlaceholder: "Conéctate a un servidor AnyWork para empezar…",
  sendMessage: "Enviar mensaje",
  stopRun: "Detener ejecución",
  selectModel: "Seleccionar modelo",
  selectReasoningEffort: "Seleccionar nivel de razonamiento",
  searchModelsPlaceholder: "Buscar modelos...",
  modelFavorites: "Favoritos",
  noFavoritesYet: "Aún no hay favoritos",
  noModelsFound: "No se encontraron modelos",
  providersLabel: "Proveedores",
  effortHeading: "Esfuerzo",
  optionsHeading: "Opciones",
  noEffortLevels: "Sin niveles de esfuerzo",
  permissionsLabel: "Permisos",
  permissionsAria: "Permisos: {mode}",
  runtimeModeLabels: {
    "approval-required": "Supervisado",
    "auto-accept-edits": "Aceptar ediciones automáticamente",
    auto: "Automático",
    "full-access": "Acceso completo",
  },
  runtimeModeDescriptions: {
    "approval-required": "Pregunta antes de comandos y cambios en archivos.",
    "auto-accept-edits":
      "Aprueba las ediciones automáticamente y pregunta antes de otras acciones.",
    auto: "Los proveedores compatibles aprueban las acciones rutinarias; los demás siguen preguntando.",
    "full-access": "Permite comandos y ediciones sin preguntar.",
  },
  managedRuntimeModeDenied: "{organization} limita los hilos a {mode}.",
  showMoreModels: "Mostrar más",
  showLessModels: "Mostrar menos",
  defaultOptionBadge: "Predeterminado",
  optionOn: "Activado",
  optionOff: "Desactivado",
  speedStandard: "Estándar",
  speedFast: "Rápido",
  addToFavorites: "Añadir a favoritos",
  removeFromFavorites: "Quitar de favoritos",
  modelUnavailableBadge: "No disponible",
  modelNewBadge: "Nuevo",
  providerDisabledTooltip: "{label}: Desactivado en la configuración.",
  providerUnavailableTooltip: "{label}: No disponible.",
  providerUnavailableWithMessageTooltip: "{label}: No disponible. {message}",
  providerLimitedTooltip: "{label}: Limitado.",
  providerLimitedWithMessageTooltip: "{label}: Limitado. {message}",
  providerNotReadyTooltip: "{label}: No está listo.",
  providerNotReadyWithMessageTooltip: "{label}: No está listo. {message}",
  working: "Trabajando…",
  copy: "Copiar",
  copied: "Copiado",
  jumpToRef: "Ir a {label}",
  scrollToBottom: "Desplazarse al final",
  ideasHeading: "Ideas para ti",
  dropFilesToAttach: "Suelta archivos para adjuntarlos",
  searchProjectsPlaceholder: "Buscar proyectos...",
  noMatchingProjects: "No hay proyectos que coincidan.",
  searchThreadsPlaceholder: "Buscar hilos...",
  noMatchingThreads: "No hay hilos que coincidan",
  copyTable: "Copiar tabla",
  copyTableMarkdown: "Copiar como Markdown",
  copyTableCsv: "Copiar como CSV",
  showToken: "Mostrar token",
  hideToken: "Ocultar token",
  historyTitle: "Hilos recientes",
  historyEmpty: "Aún no hay hilos de Office en este proyecto",
  historyResumeHint: "Haz clic para reanudar",
  historyCurrentDoc: "Documento actual",
  historyOtherChats: "Otros chats del proyecto",
  activityHeader: "{count} acciones en el documento",
  moreSteps: "+{count} más",
  jump: "Ir",
  approvalTitle: "Confirmar modificación",
  approvalPreviewLabel: "Vista previa",
  approvalBefore: "Antes",
  approvalAfter: "Después",
  approve: "Aprobar",
  reject: "Rechazar",
  affectedCells: "{count} celdas",
  settingsTitle: "Conexión al servidor AnyWork",
  settingsHint:
    "Deja ambos campos vacíos para conectar automáticamente con AnyWork Desktop local. Solo rellénalos para un servidor remoto o Tailscale.",
  settingsOriginLabel: "Origen del servidor remoto (opcional)",
  settingsTokenLabel: "Token de emparejamiento o Bearer (solo remoto)",
  settingsTokenPlaceholder: "Pega tu credencial de emparejamiento AnyWork",
  saveAndConnect: "Guardar y conectar",
};

const FR_CATALOG: AddinLocaleCatalog = {
  ...EN_CATALOG,
  statusConnecting: "Connexion…",
  statusError: "Erreur de connexion",
  statusDisconnected: "Déconnecté",
  reconnectingNotice: "Reconnexion à AnyWork local…",
  retry: "Réessayer",
  reconnect: "Reconnecter",
  history: "Historique",
  newThread: "Nouvelle discussion",
  connectionSettings: "Paramètres de connexion",
  close: "Fermer",
  previewBadge: "Aperçu",
  untitledDoc: {
    excel: "Classeur sans titre",
    word: "Document sans titre",
    powerpoint: "Présentation sans titre",
  },
  spaceLabel: "Projet",
  noSpace: "Aucun projet sélectionné",
  selectionIncludedAria: "Contexte de sélection inclus. Cliquez pour mettre en pause.",
  selectionPausedAria: "Cliquez pour inclure automatiquement la sélection active.",
  selectionWordParagraphs: "{count} paragraphes",
  selectionWordTable: "Tableau",
  selectionWordTableRow: "Tableau · Ligne {row}",
  selectionWordTableRowRange: "Tableau · Lignes {start}–{end}",
  selectionPptSlide: "Diapositive {num}",
  selectionPreviewTitle: "Sélection active",
  selectionPreviewEmpty: "Sélection vide (le contexte voisin et le tableau restent lus)",
  selectionPreviewHeaderLabel: "En-tête",
  selectionPreviewPause: "Suspendre",
  selectionPreviewResume: "Inclure",
  trackChangesLabel: "Suivi",
  trackChangesOnAria: "Suivi des modifications Word activé par défaut. Cliquer pour désactiver.",
  trackChangesOffAria: "Suivi des modifications Word désactivé par défaut. Cliquer pour activer.",
  attachFileAria: "Joindre des fichiers de référence (PDF, Office, CSV, images)",
  attachmentUploading: "Envoi…",
  attachmentFailed: "Échec de l'envoi",
  attachmentRemoveAria: "Retirer la pièce jointe",
  attachmentEmptyError: "Impossible de joindre un fichier vide.",
  attachmentTooLargeError: "{name} dépasse la limite de {maxSize}.",
  attachmentLimitError: "Jusqu'à {maxCount} fichiers peuvent être joints par message.",
  heroTitle: {
    excel: "Travaillez avec votre agent dans Excel",
    word: "Travaillez avec votre agent dans Word",
    powerpoint: "Travaillez avec votre agent dans PowerPoint",
  },
  heroDescription: {
    excel:
      "Continuez à éditer votre classeur pendant que AnyWork inspecte les plages, audite les formules et met à jour les cellules en direct.",
    word: "Continuez à rédiger pendant que AnyWork analyse le plan, propose des révisions suivies et ajoute des commentaires.",
    powerpoint:
      "Continuez à concevoir pendant que AnyWork revoit la structure, affine les textes et rédige les notes du présentateur.",
  },
  composerPlaceholder: {
    excel: "Interroger AnyWork sur ce classeur…",
    word: "Interroger AnyWork sur ce document…",
    powerpoint: "Interroger AnyWork sur cette présentation…",
  },
  composerDisconnectedPlaceholder: "Connectez-vous à un serveur AnyWork pour commencer…",
  sendMessage: "Envoyer",
  stopRun: "Arrêter l'exécution",
  selectModel: "Choisir le modèle",
  selectReasoningEffort: "Choisir l'effort de raisonnement",
  searchModelsPlaceholder: "Rechercher des modèles...",
  modelFavorites: "Favoris",
  noFavoritesYet: "Pas encore de favori",
  noModelsFound: "Aucun modèle trouvé",
  providersLabel: "Fournisseurs",
  effortHeading: "Effort",
  optionsHeading: "Options",
  noEffortLevels: "Aucun niveau d’effort",
  permissionsLabel: "Autorisations",
  permissionsAria: "Autorisations : {mode}",
  runtimeModeLabels: {
    "approval-required": "Supervisé",
    "auto-accept-edits": "Accepter les modifications automatiquement",
    auto: "Auto",
    "full-access": "Accès complet",
  },
  runtimeModeDescriptions: {
    "approval-required": "Demander avant les commandes et les modifications de fichiers.",
    "auto-accept-edits":
      "Approuver automatiquement les modifications, demander avant les autres actions.",
    auto: "Les fournisseurs compatibles approuvent les actions courantes ; les autres demandent toujours.",
    "full-access": "Autoriser les commandes et les modifications sans demander.",
  },
  managedRuntimeModeDenied: "{organization} limite les fils à {mode}.",
  showMoreModels: "Afficher plus",
  showLessModels: "Afficher moins",
  defaultOptionBadge: "Par défaut",
  optionOn: "Activé",
  optionOff: "Désactivé",
  speedStandard: "Standard",
  speedFast: "Rapide",
  addToFavorites: "Ajouter aux favoris",
  removeFromFavorites: "Retirer des favoris",
  modelUnavailableBadge: "Indisponible",
  modelNewBadge: "Nouveau",
  providerDisabledTooltip: "{label} : Désactivé dans les paramètres.",
  providerUnavailableTooltip: "{label} : Indisponible.",
  providerUnavailableWithMessageTooltip: "{label} : Indisponible. {message}",
  providerLimitedTooltip: "{label} : Limité.",
  providerLimitedWithMessageTooltip: "{label} : Limité. {message}",
  providerNotReadyTooltip: "{label} : Non prêt.",
  providerNotReadyWithMessageTooltip: "{label} : Non prêt. {message}",
  working: "En cours…",
  copy: "Copier",
  copied: "Copié",
  jumpToRef: "Aller à {label}",
  scrollToBottom: "Faire défiler jusqu’à la fin",
  ideasHeading: "Idées pour vous",
  dropFilesToAttach: "Déposez des fichiers pour les joindre",
  searchProjectsPlaceholder: "Rechercher des projets...",
  noMatchingProjects: "Aucun projet correspondant.",
  searchThreadsPlaceholder: "Rechercher des fils...",
  noMatchingThreads: "Aucun fil correspondant",
  copyTable: "Copier le tableau",
  copyTableMarkdown: "Copier en Markdown",
  copyTableCsv: "Copier en CSV",
  showToken: "Afficher le jeton",
  hideToken: "Masquer le jeton",
  historyTitle: "Fils récents",
  historyEmpty: "Aucun fil Office dans ce projet",
  historyResumeHint: "Cliquer pour reprendre",
  historyCurrentDoc: "Document actuel",
  historyOtherChats: "Autres discussions du projet",
  activityHeader: "{count} actions sur le document",
  moreSteps: "+{count} autres",
  jump: "Aller",
  approvalTitle: "Confirmer la modification",
  approvalPreviewLabel: "Aperçu",
  approvalBefore: "Avant",
  approvalAfter: "Après",
  approve: "Approuver",
  reject: "Refuser",
  affectedCells: "{count} cellules",
  settingsTitle: "Connexion serveur AnyWork",
  settingsHint:
    "Laissez les deux champs vides pour vous connecter automatiquement à AnyWork Desktop local. À remplir uniquement pour un serveur distant ou Tailscale.",
  settingsOriginLabel: "URL du serveur distant (optionnel)",
  settingsTokenLabel: "Jeton d'appairage ou Bearer (distant uniquement)",
  settingsTokenPlaceholder: "Collez l'identifiant d'appairage AnyWork",
  saveAndConnect: "Enregistrer et connecter",
};

const PT_BR_CATALOG: AddinLocaleCatalog = {
  ...EN_CATALOG,
  statusConnecting: "Conectando…",
  statusError: "Erro de conexão",
  statusDisconnected: "Desconectado",
  reconnectingNotice: "Reconectando ao AnyWork local…",
  retry: "Tentar novamente",
  reconnect: "Reconectar",
  history: "Histórico",
  newThread: "Nova conversa",
  connectionSettings: "Configurações de conexão",
  close: "Fechar",
  previewBadge: "Prévia",
  untitledDoc: {
    excel: "Pasta de trabalho sem título",
    word: "Documento sem título",
    powerpoint: "Apresentação sem título",
  },
  spaceLabel: "Projeto",
  noSpace: "Nenhum projeto selecionado",
  selectionIncludedAria: "Contexto de seleção incluído. Clique para pausar.",
  selectionPausedAria: "Clique para incluir automaticamente a seleção ativa.",
  selectionWordParagraphs: "{count} parágrafos",
  selectionWordTable: "Tabela",
  selectionWordTableRow: "Tabela · Linha {row}",
  selectionWordTableRowRange: "Tabela · Linhas {start}–{end}",
  selectionPptSlide: "Slide {num}",
  selectionPreviewTitle: "Seleção ativa",
  selectionPreviewEmpty: "Seleção vazia (o contexto ao redor e a tabela ainda serão lidos)",
  selectionPreviewHeaderLabel: "Cabeçalho",
  selectionPreviewPause: "Pausar",
  selectionPreviewResume: "Incluir",
  trackChangesLabel: "Revisão",
  trackChangesOnAria: "Controlar Alterações ativado por padrão. Clique para desativar.",
  trackChangesOffAria: "Controlar Alterações desativado por padrão. Clique para ativar.",
  attachFileAria: "Anexar arquivos de referência (PDF, Office, CSV, imagens)",
  attachmentUploading: "Enviando…",
  attachmentFailed: "Falha no envio",
  attachmentRemoveAria: "Remover anexo",
  attachmentEmptyError: "Não é possível anexar um arquivo vazio.",
  attachmentTooLargeError: "{name} excede o limite de {maxSize}.",
  attachmentLimitError: "Até {maxCount} arquivos podem ser anexados por mensagem.",
  heroTitle: {
    excel: "Trabalhe com seu agente no Excel",
    word: "Trabalhe com seu agente no Word",
    powerpoint: "Trabalhe com seu agente no PowerPoint",
  },
  heroDescription: {
    excel:
      "Continue editando sua planilha enquanto o AnyWork inspeciona intervalos, audita fórmulas e atualiza células ao vivo.",
    word: "Continue escrevendo enquanto o AnyWork organiza seções, sugere alterações controladas e adiciona comentários.",
    powerpoint:
      "Continue criando enquanto o AnyWork revisa o roteiro, melhora o texto dos slides e redige notas do apresentador.",
  },
  composerPlaceholder: {
    excel: "Pergunte ao AnyWork sobre esta planilha…",
    word: "Pergunte ao AnyWork sobre este documento…",
    powerpoint: "Pergunte ao AnyWork sobre esta apresentação…",
  },
  composerDisconnectedPlaceholder: "Conecte-se a um servidor AnyWork para começar…",
  sendMessage: "Enviar mensagem",
  stopRun: "Parar execução",
  selectModel: "Selecionar modelo",
  selectReasoningEffort: "Selecionar nível de raciocínio",
  searchModelsPlaceholder: "Pesquisar modelos...",
  modelFavorites: "Favoritos",
  noFavoritesYet: "Nenhum favorito ainda",
  noModelsFound: "Nenhum modelo encontrado",
  providersLabel: "Provedores",
  effortHeading: "Esforço",
  optionsHeading: "Opções",
  noEffortLevels: "Nenhum nível de esforço",
  permissionsLabel: "Permissões",
  permissionsAria: "Permissões: {mode}",
  runtimeModeLabels: {
    "approval-required": "Supervisionado",
    "auto-accept-edits": "Aceitar edições automaticamente",
    auto: "Automático",
    "full-access": "Acesso total",
  },
  runtimeModeDescriptions: {
    "approval-required": "Pergunta antes de comandos e alterações de arquivos.",
    "auto-accept-edits": "Aprova edições automaticamente e pergunta antes de outras ações.",
    auto: "Os provedores compatíveis aprovam ações rotineiras; os outros continuam perguntando.",
    "full-access": "Permite comandos e edições sem perguntar.",
  },
  managedRuntimeModeDenied: "{organization} limita os tópicos a {mode}.",
  showMoreModels: "Mostrar mais",
  showLessModels: "Mostrar menos",
  defaultOptionBadge: "Padrão",
  optionOn: "Ativado",
  optionOff: "Desativado",
  speedStandard: "Padrão",
  speedFast: "Rápido",
  addToFavorites: "Adicionar aos favoritos",
  removeFromFavorites: "Remover dos favoritos",
  modelUnavailableBadge: "Indisponível",
  modelNewBadge: "Novo",
  providerDisabledTooltip: "{label}: Desativado nas configurações.",
  providerUnavailableTooltip: "{label}: Indisponível.",
  providerUnavailableWithMessageTooltip: "{label}: Indisponível. {message}",
  providerLimitedTooltip: "{label}: Limitado.",
  providerLimitedWithMessageTooltip: "{label}: Limitado. {message}",
  providerNotReadyTooltip: "{label}: Não pronto.",
  providerNotReadyWithMessageTooltip: "{label}: Não pronto. {message}",
  working: "Trabalhando…",
  copy: "Copiar",
  copied: "Copiado",
  jumpToRef: "Ir para {label}",
  scrollToBottom: "Rolar até o fim",
  ideasHeading: "Ideias para você",
  dropFilesToAttach: "Solte os arquivos para anexar",
  searchProjectsPlaceholder: "Pesquisar projetos...",
  noMatchingProjects: "Nenhum projeto correspondente.",
  searchThreadsPlaceholder: "Pesquisar conversas...",
  noMatchingThreads: "Nenhuma conversa correspondente",
  copyTable: "Copiar tabela",
  copyTableMarkdown: "Copiar como Markdown",
  copyTableCsv: "Copiar como CSV",
  showToken: "Mostrar token",
  hideToken: "Ocultar token",
  historyTitle: "Conversas recentes",
  historyEmpty: "Nenhuma conversa do Office neste projeto ainda",
  historyResumeHint: "Clique para retomar",
  historyCurrentDoc: "Documento atual",
  historyOtherChats: "Outras conversas do projeto",
  activityHeader: "{count} ações no documento",
  moreSteps: "+{count} mais",
  jump: "Ir",
  approvalTitle: "Confirmar modificação",
  approvalPreviewLabel: "Prévia",
  approvalBefore: "Antes",
  approvalAfter: "Depois",
  approve: "Aprovar",
  reject: "Recusar",
  affectedCells: "{count} células",
  settingsTitle: "Conexão com servidor AnyWork",
  settingsHint:
    "Deixe ambos os campos em branco para conectar automaticamente ao AnyWork Desktop local. Preencha apenas para servidor remoto ou Tailscale.",
  settingsOriginLabel: "Origem do servidor remoto (opcional)",
  settingsTokenLabel: "Token de pareamento ou Bearer (somente remoto)",
  settingsTokenPlaceholder: "Cole a credencial de pareamento AnyWork",
  saveAndConnect: "Salvar e conectar",
};

const RU_CATALOG: AddinLocaleCatalog = {
  ...EN_CATALOG,
  statusConnecting: "Подключение…",
  statusError: "Ошибка подключения",
  statusDisconnected: "Отключено",
  reconnectingNotice: "Повторное подключение к локальному AnyWork…",
  retry: "Повторить",
  reconnect: "Переподключить",
  history: "История",
  newThread: "Новый чат",
  connectionSettings: "Настройки подключения",
  close: "Закрыть",
  previewBadge: "Предпросмотр",
  untitledDoc: {
    excel: "Книга без названия",
    word: "Документ без названия",
    powerpoint: "Презентация без названия",
  },
  spaceLabel: "Проект",
  noSpace: "Проект не выбран",
  selectionIncludedAria: "Контекст выделения включён. Нажмите, чтобы приостановить.",
  selectionPausedAria: "Нажмите, чтобы автоматически передавать выделение.",
  selectionWordParagraphs: "Абзацев: {count}",
  selectionWordTable: "Таблица",
  selectionWordTableRow: "Таблица · строка {row}",
  selectionWordTableRowRange: "Таблица · строки {start}–{end}",
  selectionPptSlide: "Слайд {num}",
  selectionPreviewTitle: "Текущее выделение",
  selectionPreviewEmpty: "Пустое выделение (окружающий контекст и таблица всё равно считываются)",
  selectionPreviewHeaderLabel: "Заголовок",
  selectionPreviewPause: "Приостановить",
  selectionPreviewResume: "Включить",
  trackChangesLabel: "Правки",
  trackChangesOnAria: "Режим исправлений Word включён по умолчанию. Нажмите, чтобы выключить.",
  trackChangesOffAria: "Режим исправлений Word выключен по умолчанию. Нажмите, чтобы включить.",
  attachFileAria: "Прикрепить справочные файлы (PDF, Office, CSV, изображения)",
  attachmentUploading: "Загрузка…",
  attachmentFailed: "Ошибка загрузки",
  attachmentRemoveAria: "Удалить вложение",
  attachmentEmptyError: "Нельзя прикрепить пустой файл.",
  attachmentTooLargeError: "Файл {name} превышает лимит {maxSize}.",
  attachmentLimitError: "Можно прикрепить не более {maxCount} файлов к одному сообщению.",
  heroTitle: {
    excel: "Работайте вместе с агентом в Excel",
    word: "Работайте вместе с агентом в Word",
    powerpoint: "Работайте вместе с агентом в PowerPoint",
  },
  heroDescription: {
    excel:
      "Продолжайте редактировать таблицу, пока AnyWork проверяет диапазоны, аудирует формулы и обновляет ячейки в реальном времени.",
    word: "Продолжайте писать, пока AnyWork анализирует структуру, предлагает правки в режиме исправлений и добавляет комментарии.",
    powerpoint:
      "Продолжайте оформлять слайды, пока AnyWork проверяет структуру, улучшает текст и пишет заметки докладчика.",
  },
  composerPlaceholder: {
    excel: "Спросите AnyWork об этой книге…",
    word: "Спросите AnyWork об этом документе…",
    powerpoint: "Спросите AnyWork об этой презентации…",
  },
  composerDisconnectedPlaceholder: "Подключитесь к серверу AnyWork для начала…",
  sendMessage: "Отправить",
  stopRun: "Остановить",
  selectModel: "Выбрать модель",
  selectReasoningEffort: "Выбрать глубину рассуждений",
  searchModelsPlaceholder: "Поиск моделей...",
  modelFavorites: "Избранное",
  noFavoritesYet: "В избранном пока пусто",
  noModelsFound: "Модели не найдены",
  providersLabel: "Провайдеры",
  effortHeading: "Усилие",
  optionsHeading: "Параметры",
  noEffortLevels: "Нет уровней усилия",
  permissionsLabel: "Разрешения",
  permissionsAria: "Разрешения: {mode}",
  runtimeModeLabels: {
    "approval-required": "Под контролем",
    "auto-accept-edits": "Автопринятие правок",
    auto: "Авто",
    "full-access": "Полный доступ",
  },
  runtimeModeDescriptions: {
    "approval-required": "Спрашивать перед командами и изменением файлов.",
    "auto-accept-edits": "Автоматически подтверждать правки, спрашивать перед другими действиями.",
    auto: "Поддерживаемые провайдеры подтверждают рутинные действия; остальные всё равно спрашивают.",
    "full-access": "Разрешать команды и правки без запросов.",
  },
  managedRuntimeModeDenied: "{organization} ограничивает диалоги режимом «{mode}».",
  showMoreModels: "Показать ещё",
  showLessModels: "Свернуть",
  defaultOptionBadge: "По умолчанию",
  optionOn: "Вкл.",
  optionOff: "Выкл.",
  speedStandard: "Стандартная",
  speedFast: "Быстро",
  addToFavorites: "Добавить в избранное",
  removeFromFavorites: "Убрать из избранного",
  modelUnavailableBadge: "Недоступна",
  modelNewBadge: "Новая",
  providerDisabledTooltip: "{label}: Отключён в настройках.",
  providerUnavailableTooltip: "{label}: Недоступен.",
  providerUnavailableWithMessageTooltip: "{label}: Недоступен. {message}",
  providerLimitedTooltip: "{label}: Ограничен.",
  providerLimitedWithMessageTooltip: "{label}: Ограничен. {message}",
  providerNotReadyTooltip: "{label}: Не готов.",
  providerNotReadyWithMessageTooltip: "{label}: Не готов. {message}",
  working: "Выполняется…",
  copy: "Копировать",
  copied: "Скопировано",
  jumpToRef: "Перейти к {label}",
  scrollToBottom: "Прокрутить в конец",
  ideasHeading: "Идеи для вас",
  dropFilesToAttach: "Перетащите файлы, чтобы прикрепить",
  searchProjectsPlaceholder: "Поиск проектов...",
  noMatchingProjects: "Нет подходящих проектов.",
  searchThreadsPlaceholder: "Поиск диалогов...",
  noMatchingThreads: "Нет подходящих диалогов",
  copyTable: "Копировать таблицу",
  copyTableMarkdown: "Копировать как Markdown",
  copyTableCsv: "Копировать как CSV",
  showToken: "Показать токен",
  hideToken: "Скрыть токен",
  historyTitle: "Недавние диалоги",
  historyEmpty: "В этом проекте пока нет диалогов Office",
  historyResumeHint: "Нажмите, чтобы продолжить",
  historyCurrentDoc: "Текущий документ",
  historyOtherChats: "Другие чаты проекта",
  activityHeader: "Действий с документом: {count}",
  moreSteps: "ещё {count}",
  jump: "Перейти",
  approvalTitle: "Подтвердите изменение",
  approvalPreviewLabel: "Предпросмотр",
  approvalBefore: "До",
  approvalAfter: "После",
  approve: "Разрешить",
  reject: "Отклонить",
  affectedCells: "Ячеек: {count}",
  settingsTitle: "Подключение к серверу AnyWork",
  settingsHint:
    "Оставьте оба поля пустыми для автоматического подключения к локальному AnyWork Desktop. Заполняйте только для удалённого сервера или Tailscale.",
  settingsOriginLabel: "Адрес удалённого сервера (необязательно)",
  settingsTokenLabel: "Токен сопряжения или Bearer (только удалённо)",
  settingsTokenPlaceholder: "Вставьте токен сопряжения AnyWork",
  saveAndConnect: "Сохранить и подключить",
};

const SV_CATALOG: AddinLocaleCatalog = {
  ...EN_CATALOG,
  statusConnecting: "Ansluter…",
  statusError: "Anslutningsfel",
  statusDisconnected: "Frånkopplad",
  reconnectingNotice: "Återansluter till lokalt AnyWork…",
  retry: "Försök igen",
  reconnect: "Återanslut",
  history: "Historik",
  newThread: "Ny chatt",
  connectionSettings: "Anslutningsinställningar",
  close: "Stäng",
  previewBadge: "Förhandsvisning",
  untitledDoc: {
    excel: "Namnlös arbetsbok",
    word: "Namnlöst dokument",
    powerpoint: "Namnlös presentation",
  },
  spaceLabel: "Projekt",
  noSpace: "Inget projekt valt",
  selectionIncludedAria: "Markeringskontext inkluderad. Klicka för att pausa.",
  selectionPausedAria: "Klicka för att automatiskt inkludera aktiv markering.",
  selectionWordParagraphs: "{count} stycken",
  selectionWordTable: "Tabell",
  selectionWordTableRow: "Tabell · Rad {row}",
  selectionWordTableRowRange: "Tabell · Rader {start}–{end}",
  selectionPptSlide: "Bild {num}",
  selectionPreviewTitle: "Aktiv markering",
  selectionPreviewEmpty: "Tom markering (omgivande kontext och tabell läses ändå)",
  selectionPreviewHeaderLabel: "Rubrik",
  selectionPreviewPause: "Pausa",
  selectionPreviewResume: "Inkludera",
  trackChangesLabel: "Spåra",
  trackChangesOnAria: "Spåra ändringar i Word är PÅ som standard. Klicka för att stänga av.",
  trackChangesOffAria: "Spåra ändringar i Word är AV som standard. Klicka för att slå på.",
  attachFileAria: "Bifoga referensfiler (PDF, Office-dokument, CSV, bilder)",
  attachmentUploading: "Laddar upp…",
  attachmentFailed: "Uppladdning misslyckades",
  attachmentRemoveAria: "Ta bort bilaga",
  attachmentEmptyError: "Det går inte att bifoga en tom fil.",
  attachmentTooLargeError: "{name} överskrider gränsen på {maxSize}.",
  attachmentLimitError: "Upp till {maxCount} filer kan bifogas per meddelande.",
  heroTitle: {
    excel: "Arbeta sida vid sida med din agent i Excel",
    word: "Arbeta sida vid sida med din agent i Word",
    powerpoint: "Arbeta sida vid sida med din agent i PowerPoint",
  },
  heroDescription: {
    excel:
      "Fortsätt redigera arbetsboken medan AnyWork granskar områden, kontrollerar formler och uppdaterar celler i realtid.",
    word: "Fortsätt skriva medan AnyWork sammanfattar strukturen, föreslår spårade ändringar och lägger till kommentarer.",
    powerpoint:
      "Fortsätt designa medan AnyWork granskar flödet, skärper texterna och skriver talaranteckningar.",
  },
  composerPlaceholder: {
    excel: "Fråga AnyWork om den här arbetsboken…",
    word: "Fråga AnyWork om det här dokumentet…",
    powerpoint: "Fråga AnyWork om den här presentationen…",
  },
  composerDisconnectedPlaceholder: "Anslut till en AnyWork-server för att börja…",
  sendMessage: "Skicka meddelande",
  stopRun: "Stoppa körning",
  selectModel: "Välj modell",
  selectReasoningEffort: "Välj resonemangsnivå",
  searchModelsPlaceholder: "Sök modeller...",
  modelFavorites: "Favoriter",
  noFavoritesYet: "Inga favoriter än",
  noModelsFound: "Inga modeller hittades",
  providersLabel: "Leverantörer",
  effortHeading: "Ansträngning",
  optionsHeading: "Alternativ",
  noEffortLevels: "Inga ansträngningsnivåer",
  permissionsLabel: "Behörigheter",
  permissionsAria: "Behörigheter: {mode}",
  runtimeModeLabels: {
    "approval-required": "Övervakat",
    "auto-accept-edits": "Godkänn ändringar automatiskt",
    auto: "Auto",
    "full-access": "Full åtkomst",
  },
  runtimeModeDescriptions: {
    "approval-required": "Fråga före kommandon och filändringar.",
    "auto-accept-edits": "Godkänn ändringar automatiskt, fråga före andra åtgärder.",
    auto: "Leverantörer som stöder det godkänner rutinåtgärder; andra frågar fortfarande.",
    "full-access": "Tillåt kommandon och ändringar utan att fråga.",
  },
  managedRuntimeModeDenied: "{organization} begränsar trådar till {mode}.",
  showMoreModels: "Visa fler",
  showLessModels: "Visa färre",
  defaultOptionBadge: "Standard",
  optionOn: "På",
  optionOff: "Av",
  speedStandard: "Standard",
  speedFast: "Snabb",
  addToFavorites: "Lägg till i favoriter",
  removeFromFavorites: "Ta bort från favoriter",
  modelUnavailableBadge: "Inte tillgänglig",
  modelNewBadge: "Ny",
  providerDisabledTooltip: "{label}: Inaktiverad i inställningarna.",
  providerUnavailableTooltip: "{label}: Inte tillgänglig.",
  providerUnavailableWithMessageTooltip: "{label}: Inte tillgänglig. {message}",
  providerLimitedTooltip: "{label}: Begränsad.",
  providerLimitedWithMessageTooltip: "{label}: Begränsad. {message}",
  providerNotReadyTooltip: "{label}: Inte redo.",
  providerNotReadyWithMessageTooltip: "{label}: Inte redo. {message}",
  working: "Arbetar…",
  copy: "Kopiera",
  copied: "Kopierad",
  jumpToRef: "Hoppa till {label}",
  scrollToBottom: "Rulla till slutet",
  ideasHeading: "Förslag för dig",
  dropFilesToAttach: "Släpp filer för att bifoga",
  searchProjectsPlaceholder: "Sök projekt...",
  noMatchingProjects: "Inga matchande projekt.",
  searchThreadsPlaceholder: "Sök trådar...",
  noMatchingThreads: "Inga matchande trådar",
  copyTable: "Kopiera tabell",
  copyTableMarkdown: "Kopiera som Markdown",
  copyTableCsv: "Kopiera som CSV",
  showToken: "Visa token",
  hideToken: "Dölj token",
  historyTitle: "Senaste trådar",
  historyEmpty: "Inga Office-trådar i det här projektet ännu",
  historyResumeHint: "Klicka för att fortsätta",
  historyCurrentDoc: "Aktuellt dokument",
  historyOtherChats: "Andra projektchattar",
  activityHeader: "{count} dokumentåtgärder",
  moreSteps: "+{count} till",
  jump: "Hoppa",
  approvalTitle: "Bekräfta ändring",
  approvalPreviewLabel: "Förhandsvisning",
  approvalBefore: "Före",
  approvalAfter: "Efter",
  approve: "Godkänn",
  reject: "Avvisa",
  affectedCells: "{count} celler",
  settingsTitle: "AnyWork-serveranslutning",
  settingsHint:
    "Lämna båda fälten tomma för automatisk anslutning till lokal AnyWork Desktop. Fyll bara i för fjärrserver eller Tailscale.",
  settingsOriginLabel: "Fjärrserverns adress (valfritt)",
  settingsTokenLabel: "Parkopplings- eller Bearer-token (endast fjärr)",
  settingsTokenPlaceholder: "Klistra in AnyWork-parkopplingsuppgift",
  saveAndConnect: "Spara och anslut",
};

const CATALOGS: Readonly<Record<AddinLocale, AddinLocaleCatalog>> = {
  en: EN_CATALOG,
  zh: ZH_CATALOG,
  ja: JA_CATALOG,
  ko: KO_CATALOG,
  de: DE_CATALOG,
  es: ES_CATALOG,
  fr: FR_CATALOG,
  "pt-BR": PT_BR_CATALOG,
  ru: RU_CATALOG,
  sv: SV_CATALOG,
};

function buildStrings(catalog: AddinLocaleCatalog, locale: AddinLocale): AddinStrings {
  return {
    statusConnecting: catalog.statusConnecting,
    statusError: catalog.statusError,
    statusDisconnected: catalog.statusDisconnected,
    reconnectingNotice: catalog.reconnectingNotice,
    retry: catalog.retry,
    reconnect: catalog.reconnect,
    history: catalog.history,
    newThread: catalog.newThread,
    connectionSettings: catalog.connectionSettings,
    close: catalog.close,
    previewBadge: catalog.previewBadge,
    untitledDoc: catalog.untitledDoc,
    spaceLabel: catalog.spaceLabel,
    noSpace: catalog.noSpace,
    selectionIncludedAria: catalog.selectionIncludedAria,
    selectionPausedAria: catalog.selectionPausedAria,
    selectionWordParagraphs: (count) =>
      locale === "en" && count === 1
        ? "1 paragraph"
        : catalog.selectionWordParagraphs.replace("{count}", String(count)),
    selectionWordTable: catalog.selectionWordTable,
    selectionWordTableRow: (row) => catalog.selectionWordTableRow.replace("{row}", String(row)),
    selectionWordTableRowRange: (start, end) =>
      catalog.selectionWordTableRowRange
        .replace("{start}", String(start))
        .replace("{end}", String(end)),
    selectionPptSlide: (num) => catalog.selectionPptSlide.replace("{num}", String(num)),
    selectionPreviewTitle: catalog.selectionPreviewTitle,
    selectionPreviewEmpty: catalog.selectionPreviewEmpty,
    selectionPreviewHeaderLabel: catalog.selectionPreviewHeaderLabel,
    selectionPreviewPause: catalog.selectionPreviewPause,
    selectionPreviewResume: catalog.selectionPreviewResume,
    trackChangesLabel: catalog.trackChangesLabel,
    trackChangesOnAria: catalog.trackChangesOnAria,
    trackChangesOffAria: catalog.trackChangesOffAria,
    attachFileAria: catalog.attachFileAria,
    attachmentUploading: catalog.attachmentUploading,
    attachmentFailed: catalog.attachmentFailed,
    attachmentRemoveAria: catalog.attachmentRemoveAria,
    attachmentEmptyError: catalog.attachmentEmptyError,
    attachmentTooLargeError: (name, maxSize) =>
      catalog.attachmentTooLargeError.replace("{name}", name).replace("{maxSize}", maxSize),
    attachmentLimitError: (maxCount) =>
      catalog.attachmentLimitError.replace("{maxCount}", String(maxCount)),
    heroTitle: catalog.heroTitle,
    heroDescription: catalog.heroDescription,
    quickPrompts: catalog.quickPrompts,
    composerPlaceholder: catalog.composerPlaceholder,
    composerDisconnectedPlaceholder: catalog.composerDisconnectedPlaceholder,
    sendMessage: catalog.sendMessage,
    stopRun: catalog.stopRun,
    selectModel: catalog.selectModel,
    selectReasoningEffort: catalog.selectReasoningEffort,
    searchModelsPlaceholder: catalog.searchModelsPlaceholder,
    modelFavorites: catalog.modelFavorites,
    noFavoritesYet: catalog.noFavoritesYet,
    noModelsFound: catalog.noModelsFound,
    providersLabel: catalog.providersLabel,
    effortHeading: catalog.effortHeading,
    optionsHeading: catalog.optionsHeading,
    noEffortLevels: catalog.noEffortLevels,
    permissionsLabel: catalog.permissionsLabel,
    permissionsAria: (mode) => catalog.permissionsAria.replace("{mode}", mode),
    runtimeModeLabels: catalog.runtimeModeLabels,
    runtimeModeDescriptions: catalog.runtimeModeDescriptions,
    managedRuntimeModeDenied: (organization, mode) =>
      catalog.managedRuntimeModeDenied
        .replace("{organization}", organization)
        .replace("{mode}", mode),
    showMoreModels: catalog.showMoreModels,
    showLessModels: catalog.showLessModels,
    defaultOptionBadge: catalog.defaultOptionBadge,
    optionOn: catalog.optionOn,
    optionOff: catalog.optionOff,
    speedStandard: catalog.speedStandard,
    speedFast: catalog.speedFast,
    addToFavorites: catalog.addToFavorites,
    removeFromFavorites: catalog.removeFromFavorites,
    modelUnavailableBadge: catalog.modelUnavailableBadge,
    modelNewBadge: catalog.modelNewBadge,
    providerDisabledTooltip: (label) => catalog.providerDisabledTooltip.replace("{label}", label),
    providerUnavailableTooltip: (label, message) =>
      (message
        ? catalog.providerUnavailableWithMessageTooltip.replace("{message}", message)
        : catalog.providerUnavailableTooltip
      ).replace("{label}", label),
    providerLimitedTooltip: (label, message) =>
      (message
        ? catalog.providerLimitedWithMessageTooltip.replace("{message}", message)
        : catalog.providerLimitedTooltip
      ).replace("{label}", label),
    providerNotReadyTooltip: (label, message) =>
      (message
        ? catalog.providerNotReadyWithMessageTooltip.replace("{message}", message)
        : catalog.providerNotReadyTooltip
      ).replace("{label}", label),
    working: catalog.working,
    copy: catalog.copy,
    copied: catalog.copied,
    jumpToRef: (label) => catalog.jumpToRef.replace("{label}", label),
    scrollToBottom: catalog.scrollToBottom,
    ideasHeading: catalog.ideasHeading,
    dropFilesToAttach: catalog.dropFilesToAttach,
    searchProjectsPlaceholder: catalog.searchProjectsPlaceholder,
    noMatchingProjects: catalog.noMatchingProjects,
    searchThreadsPlaceholder: catalog.searchThreadsPlaceholder,
    noMatchingThreads: catalog.noMatchingThreads,
    copyTable: catalog.copyTable,
    copyTableMarkdown: catalog.copyTableMarkdown,
    copyTableCsv: catalog.copyTableCsv,
    showToken: catalog.showToken,
    hideToken: catalog.hideToken,
    historyTitle: catalog.historyTitle,
    historyEmpty: catalog.historyEmpty,
    historyResumeHint: catalog.historyResumeHint,
    historyCurrentDoc: catalog.historyCurrentDoc,
    historyOtherChats: catalog.historyOtherChats,
    activityHeader: (count) => catalog.activityHeader.replace("{count}", String(count)),
    moreSteps: (count) => catalog.moreSteps.replace("{count}", String(count)),
    ...getAddinStepExpansionLabels(locale),
    formatOperationStep: (step) => formatAddinOfficeStep(step, locale),
    formatTargetLabel: (targetLabel) => formatAddinOfficeTargetLabel(targetLabel, locale),
    jump: catalog.jump,
    approvalTitle: catalog.approvalTitle,
    approvalPreviewLabel: catalog.approvalPreviewLabel,
    approvalBefore: catalog.approvalBefore,
    approvalAfter: catalog.approvalAfter,
    approve: catalog.approve,
    reject: catalog.reject,
    affectedCells: (count) => catalog.affectedCells.replace("{count}", String(count)),
    settingsTitle: catalog.settingsTitle,
    settingsHint: catalog.settingsHint,
    settingsOriginLabel: catalog.settingsOriginLabel,
    settingsTokenLabel: catalog.settingsTokenLabel,
    settingsTokenPlaceholder: catalog.settingsTokenPlaceholder,
    saveAndConnect: catalog.saveAndConnect,
    operationLabel: (op) => catalog.operations[op] ?? String(op),
  };
}

const STRING_CACHE = new Map<AddinLocale, AddinStrings>();

export function getAddinStrings(locale: AddinLocale): AddinStrings {
  let cached = STRING_CACHE.get(locale);
  if (!cached) {
    cached = buildStrings(CATALOGS[locale] ?? EN_CATALOG, locale);
    STRING_CACHE.set(locale, cached);
  }
  return cached;
}
