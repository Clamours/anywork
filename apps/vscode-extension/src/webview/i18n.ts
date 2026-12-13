import type { VscodeLocale } from "../shared/protocol.ts";

export interface VscodeStrings {
  readonly appName: string;
  readonly newThread: string;
  readonly sideQuestion: string;
  readonly openSideQuestion: string;
  readonly openInEditor: string;
  readonly history: string;
  readonly searchThreads: string;
  readonly connectionSettings: string;
  readonly moreActions: string;
  readonly mergeToParent: string;
  readonly backToParent: string;
  readonly deleteThread: string;
  readonly archiveThread: string;
  readonly renameThread: string;
  readonly connected: string;
  readonly connecting: string;
  readonly disconnected: string;
  readonly authRequired: string;
  readonly reconnect: string;
  readonly composerPlaceholder: string;
  readonly send: string;
  readonly stop: string;
  readonly attach: string;
  readonly attachActiveFile: string;
  readonly attachSelection: string;
  readonly pickWorkspaceFile: string;
  readonly uploadFileOrImage: string;
  readonly selectionChipPrefix: string;
  readonly activeFileChipPrefix: string;
  readonly selectModel: string;
  readonly searchModels: string;
  readonly favorites: string;
  readonly allModels: string;
  readonly refreshModels: string;
  readonly reasoningEffort: string;
  readonly runtimeMode: string;
  readonly modeApproval: string;
  readonly modeAutoEdits: string;
  readonly modeAuto: string;
  readonly modeFullAccess: string;
  readonly planMode: string;
  readonly defaultMode: string;
  readonly copy: string;
  readonly copied: string;
  readonly insertAtCursor: string;
  readonly inserted: string;
  readonly forkSideQuestion: string;
  readonly copyTableMarkdown: string;
  readonly copyTableCsv: string;
  readonly approvalRequired: string;
  readonly questionRequired: string;
  readonly submitAnswer: string;
  readonly approvePlan: string;
  readonly proposedPlan: string;
  readonly thinking: string;
  readonly workedSteps: (count: number) => string;
  readonly editedFiles: (count: number) => string;
  readonly ranCommands: (count: number) => string;
  readonly exploredItems: (count: number) => string;
  readonly loadFullOutput: string;
  readonly scrollToTop: string;
  readonly scrollToBottom: string;
  readonly noThreadsYet: string;
  readonly today: string;
  readonly yesterday: string;
  readonly earlier: string;
  readonly projectLabel: string;
  readonly createWorkspaceProject: string;
  readonly noProjectBound: string;
  readonly connectHeading: string;
  readonly connectSubheading: string;
  readonly serverUrlLabel: string;
  readonly serverUrlPlaceholder: string;
  readonly pairingTokenLabel: string;
  readonly pairingTokenPlaceholder: string;
  readonly pairWithLocalCli: string;
  readonly saveAndConnect: string;
  readonly clearToken: string;
  readonly detectedLocalServer: string;
  readonly autoDiscoverPlaceholder: (origin: string) => string;
  readonly useAutoDiscovery: string;
  readonly autoDiscoveryActive: string;
  readonly close: string;
  readonly typeAnswerPlaceholder: string;
  readonly noMatchingModels: string;
  readonly toggleFavorite: string;
  readonly contextUsage: string;
  readonly uploadFailed: string;
  readonly failedToReadFile: string;
  readonly toggleDetails: string;
  readonly removeItem: (label: string) => string;
  readonly approvePlanPrompt: string;
  readonly slashSide: string;
  readonly slashNew: string;
  readonly slashPlan: string;
  readonly slashContext: string;
  readonly slashEditor: string;
  readonly slashClear: string;
  readonly runSkill: (name: string) => string;
  readonly emptyWelcomeTitle: string;
  readonly emptyWelcomeHint: string;
  readonly emptySideQuestionHint: string;
  readonly quickExplain: string;
  readonly quickReview: string;
  readonly quickFix: string;
  readonly quickTests: string;
  readonly contextUsageTooltip: (used: number, max: number | null) => string;
  readonly justNow: string;
  readonly minutesAgo: (mins: number) => string;
  readonly hoursAgo: (hrs: number) => string;
  readonly daysAgo: (days: number) => string;
}

const EN_STRINGS: VscodeStrings = {
  appName: "AnyWork",
  newThread: "New Thread",
  sideQuestion: "Side Question",
  openSideQuestion: "Open Side Question beside",
  openInEditor: "Open in Editor Tab",
  history: "Thread History",
  searchThreads: "Search threads...",
  connectionSettings: "Connection Settings",
  moreActions: "More actions",
  mergeToParent: "Merge back to parent thread",
  backToParent: "Back to parent",
  deleteThread: "Delete thread",
  archiveThread: "Archive thread",
  renameThread: "Rename thread",
  connected: "Connected",
  connecting: "Connecting...",
  disconnected: "Disconnected",
  authRequired: "Pairing required",
  reconnect: "Reconnect",
  composerPlaceholder: "Ask anything, @ to mention, / for actions",
  send: "Send message",
  stop: "Stop generation",
  attach: "Add context or attachment",
  attachActiveFile: "Attach active file",
  attachSelection: "Attach active selection",
  pickWorkspaceFile: "Pick workspace file...",
  uploadFileOrImage: "Upload image or file...",
  selectionChipPrefix: "Selection",
  activeFileChipPrefix: "File",
  selectModel: "Select model",
  searchModels: "Search models...",
  favorites: "Favorites",
  allModels: "Providers",
  refreshModels: "Refresh model catalog",
  reasoningEffort: "Reasoning",
  runtimeMode: "Permissions",
  modeApproval: "Ask",
  modeAutoEdits: "Auto Edits",
  modeAuto: "Auto",
  modeFullAccess: "Full Access",
  planMode: "Plan",
  defaultMode: "Agent",
  copy: "Copy",
  copied: "Copied",
  insertAtCursor: "Insert at cursor",
  inserted: "Inserted",
  forkSideQuestion: "Ask side question",
  copyTableMarkdown: "Copy as Markdown",
  copyTableCsv: "Copy as CSV",
  approvalRequired: "Approval required",
  questionRequired: "Agent needs your input",
  submitAnswer: "Submit",
  approvePlan: "Implement plan",
  proposedPlan: "Proposed Plan",
  thinking: "Thinking",
  workedSteps: (count) => `Worked · ${count} steps`,
  editedFiles: (count) => `Edited ${count} files`,
  ranCommands: (count) => `Ran ${count} commands`,
  exploredItems: (count) => `Explored · ${count} steps`,
  loadFullOutput: "Load full output",
  scrollToTop: "Scroll to top",
  scrollToBottom: "Scroll to bottom",
  noThreadsYet: "No threads in this project yet.",
  today: "Today",
  yesterday: "Yesterday",
  earlier: "Earlier",
  projectLabel: "Project",
  createWorkspaceProject: "Create project for workspace",
  noProjectBound: "No project selected",
  connectHeading: "Connect to AnyWork",
  connectSubheading:
    "Connect to a local AnyWork Desktop/CLI server, LAN host, Tailscale machine, or Remote-SSH backend.",
  serverUrlLabel: "Server URL",
  serverUrlPlaceholder: "Auto-discover or enter URL",
  pairingTokenLabel: "Pairing Link or Token",
  pairingTokenPlaceholder: "Pairing URL or token (optional)",
  pairWithLocalCli: "One-Click Pair via Local CLI",
  saveAndConnect: "Connect",
  clearToken: "Clear saved token",
  detectedLocalServer: "Detected local server",
  autoDiscoverPlaceholder: (origin) => `Auto: ${origin}`,
  useAutoDiscovery: "Use auto-discovery",
  autoDiscoveryActive: "Auto",
  close: "Close",
  typeAnswerPlaceholder: "Type an answer...",
  noMatchingModels: "No matching models",
  toggleFavorite: "Toggle favorite",
  contextUsage: "Context usage",
  uploadFailed: "Upload failed",
  failedToReadFile: "Failed to read file",
  toggleDetails: "Toggle details",
  removeItem: (label) => `Remove ${label}`,
  approvePlanPrompt: "Proceed with implementing the proposed plan.",
  slashSide: "Open a Side Question beside this thread",
  slashNew: "Start a new conversation thread",
  slashPlan: "Toggle Plan mode for structured planning",
  slashContext: "Attach active editor file or selection",
  slashEditor: "Open current thread in a VS Code Editor Tab",
  slashClear: "Clear composer input and mentions",
  runSkill: (name) => `Run ${name} skill`,
  emptyWelcomeTitle: "AnyWork",
  emptyWelcomeHint: "Ask about this workspace or run an agent task.",
  emptySideQuestionHint: "Ask a side question without interrupting the main thread.",
  quickExplain: "Explain this file",
  quickReview: "Review git diff",
  quickFix: "Diagnose & fix an issue",
  quickTests: "Write unit tests",
  contextUsageTooltip: (used, max) =>
    max
      ? `Context: ${used.toLocaleString()} / ${max.toLocaleString()} tokens`
      : `Context: ${used.toLocaleString()} tokens`,
  justNow: "just now",
  minutesAgo: (mins) => `${mins}m ago`,
  hoursAgo: (hrs) => `${hrs}h ago`,
  daysAgo: (days) => `${days}d ago`,
};

const ZH_STRINGS: VscodeStrings = {
  appName: "AnyWork",
  newThread: "新对话",
  sideQuestion: "侧边提问",
  openSideQuestion: "在侧栏开启分叉提问 (Side Question)",
  openInEditor: "在编辑器标签页打开",
  history: "历史对话",
  searchThreads: "搜索对话...",
  connectionSettings: "服务器连接设置",
  moreActions: "更多操作",
  mergeToParent: "将结论合并回主对话",
  backToParent: "返回主对话",
  deleteThread: "删除对话",
  archiveThread: "归档对话",
  renameThread: "重命名对话",
  connected: "已连接",
  connecting: "正在连接...",
  disconnected: "连接已断开",
  authRequired: "需要配对认证",
  reconnect: "重新连接",
  composerPlaceholder: "随便问点什么，输入 @ 引用文件，/ 触发操作",
  send: "发送消息",
  stop: "停止生成",
  attach: "添加上下文或附件",
  attachActiveFile: "附加当前活动文件",
  attachSelection: "附加当前选中代码",
  pickWorkspaceFile: "选择工作区文件...",
  uploadFileOrImage: "上传图片或文件...",
  selectionChipPrefix: "选中",
  activeFileChipPrefix: "文件",
  selectModel: "选择模型",
  searchModels: "搜索模型...",
  favorites: "收藏",
  allModels: "全部提供商",
  refreshModels: "刷新模型目录",
  reasoningEffort: "推理强度",
  runtimeMode: "执行权限",
  modeApproval: "逐项确认",
  modeAutoEdits: "自动编辑",
  modeAuto: "自动执行",
  modeFullAccess: "完全权限",
  planMode: "规划模式",
  defaultMode: "代理模式",
  copy: "复制",
  copied: "已复制",
  insertAtCursor: "插入到光标处",
  inserted: "已插入",
  forkSideQuestion: "发起侧边提问",
  copyTableMarkdown: "复制为 Markdown",
  copyTableCsv: "复制为 CSV",
  approvalRequired: "需要确认操作",
  questionRequired: "Agent 需要你的回复",
  submitAnswer: "提交",
  approvePlan: "开始按计划实现",
  proposedPlan: "实现方案",
  thinking: "思考过程",
  workedSteps: (count) => `已执行 ${count} 个步骤`,
  editedFiles: (count) => `已编辑 ${count} 个文件`,
  ranCommands: (count) => `已运行 ${count} 条命令`,
  exploredItems: (count) => `已查阅 ${count} 项信息`,
  loadFullOutput: "加载完整输出",
  scrollToTop: "回到顶部",
  scrollToBottom: "回到底部",
  noThreadsYet: "当前项目还没有对话记录。",
  today: "今天",
  yesterday: "昨天",
  earlier: "更早",
  projectLabel: "项目",
  createWorkspaceProject: "为当前工作区创建项目",
  noProjectBound: "未绑定项目",
  connectHeading: "连接到 AnyWork 服务器",
  connectSubheading:
    "支持自动发现本机 AnyWork Desktop / CLI，也支持局域网、Tailscale 或 Remote-SSH 远程地址。",
  serverUrlLabel: "服务器地址",
  serverUrlPlaceholder: "留空自动发现，或输入地址",
  pairingTokenLabel: "配对链接或令牌",
  pairingTokenPlaceholder: "配对链接或 Token（可选）",
  pairWithLocalCli: "通过本地 CLI 一键配对",
  saveAndConnect: "保存并连接",
  clearToken: "清除已保存令牌",
  detectedLocalServer: "已检测到本地运行中的服务",
  autoDiscoverPlaceholder: (origin) => `自动：${origin}`,
  useAutoDiscovery: "恢复自动发现",
  autoDiscoveryActive: "自动",
  close: "关闭",
  typeAnswerPlaceholder: "输入你的回答...",
  noMatchingModels: "没有匹配的模型",
  toggleFavorite: "切换收藏",
  contextUsage: "上下文用量",
  uploadFailed: "上传失败",
  failedToReadFile: "读取文件失败",
  toggleDetails: "展开或折叠详情",
  removeItem: (label) => `移除 ${label}`,
  approvePlanPrompt: "请按上述实现方案开始执行。",
  slashSide: "在侧栏开启独立的分叉提问 (Side Question)",
  slashNew: "开启一个新的对话线程",
  slashPlan: "切换规划模式以先生成实现方案",
  slashContext: "附加当前活动编辑器文件或选中代码",
  slashEditor: "在 VS Code 编辑器标签页中打开当前对话",
  slashClear: "清空输入框内容与文件引用",
  runSkill: (name) => `运行 ${name} 技能`,
  emptyWelcomeTitle: "AnyWork",
  emptyWelcomeHint: "围绕当前工作区提问，或交由智能体执行任务。",
  emptySideQuestionHint: "在不打断主对话的情况下发起侧边提问。",
  quickExplain: "梳理当前文件逻辑",
  quickReview: "审查当前 git diff",
  quickFix: "定位并修复报错",
  quickTests: "补充单元测试",
  contextUsageTooltip: (used, max) =>
    max
      ? `上下文用量：${used.toLocaleString()} / ${max.toLocaleString()} tokens`
      : `上下文用量：${used.toLocaleString()} tokens`,
  justNow: "刚刚",
  minutesAgo: (mins) => `${mins} 分钟前`,
  hoursAgo: (hrs) => `${hrs} 小时前`,
  daysAgo: (days) => `${days} 天前`,
};

export function getVscodeStrings(locale: VscodeLocale): VscodeStrings {
  return locale === "zh" ? ZH_STRINGS : EN_STRINGS;
}

export function formatRelativeTimestamp(
  iso: string,
  strings: VscodeStrings,
  nowMs = Date.now(),
): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (diffSec < 60) return strings.justNow;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return strings.minutesAgo(diffMin);
  const diffHrs = Math.floor(diffMin / 60);
  if (diffHrs < 24) return strings.hoursAgo(diffHrs);
  return strings.daysAgo(Math.floor(diffHrs / 24));
}
