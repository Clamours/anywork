import type {
  ChatAttachment,
  ManagedPolicySummary,
  ModelCapabilities,
  ModelSelection,
  OrchestrationV2UserInputQuestion,
  ProjectId,
  ProviderApprovalDecision,
  ProviderApprovalOption,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderInteractionMode,
  RuntimeMode,
  RuntimeRequestId,
  ServerProvider,
  ServerSettings,
  ThreadId,
} from "@t3tools/contracts";

export type PaneKind = "sidebar" | "editor" | "side_question";

export type ConnectionStatus =
  | "connecting"
  | "connected"
  | "auth_required"
  | "disconnected"
  | "error";

export type VscodeLocale = "en" | "zh";

export function isActiveThreadStatus(status: string | null | undefined): boolean {
  return (
    status === "queued" ||
    status === "preparing" ||
    status === "starting" ||
    status === "running" ||
    status === "waiting"
  );
}

export interface VscodeModelFavorite {
  readonly provider: ProviderInstanceId;
  readonly model: string;
}

export interface VscodeModelOption {
  readonly instanceId: ProviderInstanceId;
  readonly driverKind?: ProviderDriverKind;
  readonly providerLabel: string;
  readonly model: string;
  readonly modelName: string;
  readonly shortName?: string;
  readonly subProvider?: string;
  readonly badge?: "new";
  readonly isDefault?: boolean;
  readonly isLegacy?: boolean;
  readonly isUnavailable?: boolean;
  readonly capabilities?: ModelCapabilities | null;
}

export interface EditorContextSnapshot {
  readonly relativePath: string;
  readonly filePath: string;
  readonly fileName: string;
  readonly languageId: string;
  readonly selectionText?: string;
  readonly startLine?: number;
  readonly endLine?: number;
}

export interface MentionCandidate {
  readonly kind: "active_selection" | "open_editor" | "workspace_file";
  readonly label: string;
  readonly detail: string;
  readonly relativePath: string;
  readonly startLine?: number;
  readonly endLine?: number;
}

export interface ProjectSummary {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
}

export interface ThreadListItem {
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly status: string;
  readonly updatedAt: string;
  readonly isSideChat: boolean;
  readonly parentThreadId: ThreadId | null;
  readonly hasPendingRequest: boolean;
  readonly providerInstanceId: ProviderInstanceId;
  readonly model: string;
}

export type TurnActivityType =
  | "reasoning"
  | "command"
  | "file_change"
  | "file_search"
  | "web_search"
  | "tool"
  | "subagent"
  | "error"
  | "notice"
  | "checkpoint";

export type TurnActivityStatus =
  | "pending"
  | "running"
  | "waiting"
  | "completed"
  | "failed"
  | "cancelled";

export interface TurnActivityItem {
  readonly id: string;
  readonly type: TurnActivityType;
  readonly status: TurnActivityStatus;
  readonly title: string;
  readonly detail?: string;
  readonly command?: string;
  readonly output?: string;
  readonly outputOmitted?: boolean;
  readonly exitCode?: number;
  readonly filePath?: string;
  readonly additions?: number;
  readonly deletions?: number;
  readonly diffStr?: string;
  readonly startedAt?: string;
  readonly completedAt?: string;
}

export interface PlanStepView {
  readonly id: string;
  readonly text: string;
  readonly status: "pending" | "running" | "completed";
  readonly durationMs?: number;
}

export interface ActivePlanView {
  readonly todoList?: {
    readonly planId: string;
    readonly explanation?: string;
    readonly steps: ReadonlyArray<PlanStepView>;
  };
  readonly proposedPlan?: {
    readonly planId: string;
    readonly markdown: string;
    readonly streaming: boolean;
    readonly status: string;
  };
}

export interface LiveActivityView {
  readonly label: string;
  readonly startedAt: string;
  readonly itemId?: string;
}

export interface TokenUsageView {
  readonly usedTokens: number;
  readonly maxTokens: number | null;
  readonly percent: number | null;
}

export interface PendingApprovalView {
  readonly requestId: RuntimeRequestId;
  readonly requestKind: string;
  readonly prompt: string;
  readonly reason?: string;
  readonly appName?: string;
  readonly options: ReadonlyArray<ProviderApprovalOption>;
}

export interface PendingQuestionView {
  readonly requestId: RuntimeRequestId;
  readonly questions: ReadonlyArray<OrchestrationV2UserInputQuestion>;
}

export interface MessageAttachmentSummary {
  readonly id: string;
  readonly type: "image" | "file";
  readonly name: string;
  readonly sizeBytes: number;
}

export interface ChatMessageView {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly streaming: boolean;
  readonly phase?: "commentary" | "partial_answer" | "final_answer";
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly attachments: ReadonlyArray<MessageAttachmentSummary>;
  readonly activities: ReadonlyArray<TurnActivityItem>;
}

export interface ThreadViewState {
  readonly threadId: ThreadId | null;
  readonly title: string;
  readonly projectId: ProjectId | null;
  readonly isSideChat: boolean;
  readonly parentThreadId: ThreadId | null;
  readonly parentThreadTitle: string | null;
  readonly sideChats: ReadonlyArray<ThreadListItem>;
  readonly messages: ReadonlyArray<ChatMessageView>;
  readonly trailingActivities: ReadonlyArray<TurnActivityItem>;
  readonly activePlan: ActivePlanView | null;
  readonly liveActivity: LiveActivityView | null;
  readonly tokenUsage: TokenUsageView | null;
  readonly pendingApprovals: ReadonlyArray<PendingApprovalView>;
  readonly pendingQuestions: ReadonlyArray<PendingQuestionView>;
  readonly isRunning: boolean;
  readonly modelSelection: ModelSelection | null;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
}

export interface SkillSummary {
  readonly name: string;
  readonly description: string;
  readonly providerLabel: string;
}

export interface ExtensionStateSnapshot {
  readonly paneId: string;
  readonly paneKind: PaneKind;
  readonly locale: VscodeLocale;
  readonly connectionStatus: ConnectionStatus;
  readonly serverOrigin: string;
  readonly configuredServerOrigin: string;
  readonly discoveredOrigin: string | null;
  readonly hasStoredToken: boolean;
  readonly environmentLabel: string;
  readonly errorMessage: string | null;
  readonly workspaceRoot: string | null;
  readonly workspaceName: string | null;
  readonly projects: ReadonlyArray<ProjectSummary>;
  readonly boundProjectId: ProjectId | null;
  readonly threads: ReadonlyArray<ThreadListItem>;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly serverSettings: ServerSettings | null;
  readonly managedPolicy: ManagedPolicySummary | null;
  readonly availableModels: ReadonlyArray<VscodeModelOption>;
  readonly selectedModel: ModelSelection | null;
  readonly modelFavorites: ReadonlyArray<VscodeModelFavorite>;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly activeEditor: EditorContextSnapshot | null;
  readonly includeActiveSelectionDefault: boolean;
  readonly thread: ThreadViewState;
  readonly skills: ReadonlyArray<SkillSummary>;
}

export type WebviewToExtensionMessage =
  | { readonly type: "ready" }
  | {
      readonly type: "sendMessage";
      readonly text: string;
      readonly includeActiveSelection: boolean;
      readonly mentionPaths: ReadonlyArray<string>;
      readonly attachments: ReadonlyArray<ChatAttachment>;
      readonly interactionMode?: ProviderInteractionMode;
      readonly editorContext?: EditorContextSnapshot;
    }
  | { readonly type: "stopRun" }
  | { readonly type: "newThread" }
  | { readonly type: "openThread"; readonly threadId: ThreadId }
  | { readonly type: "openThreadInEditor"; readonly threadId?: ThreadId }
  | {
      readonly type: "openSideQuestion";
      readonly sourceThreadId?: ThreadId;
      readonly initialPrompt?: string;
      readonly title?: string;
    }
  | { readonly type: "switchSideChat"; readonly threadId: ThreadId }
  | { readonly type: "mergeSideChat"; readonly threadId: ThreadId }
  | { readonly type: "renameThread"; readonly threadId: ThreadId; readonly title?: string }
  | { readonly type: "deleteThread"; readonly threadId: ThreadId }
  | { readonly type: "archiveThread"; readonly threadId: ThreadId }
  | { readonly type: "selectProject"; readonly projectId: ProjectId }
  | { readonly type: "createWorkspaceProject" }
  | { readonly type: "selectModel"; readonly selection: ModelSelection }
  | {
      readonly type: "toggleFavoriteModel";
      readonly instanceId: ProviderInstanceId;
      readonly model: string;
    }
  | { readonly type: "selectRuntimeMode"; readonly mode: RuntimeMode }
  | { readonly type: "selectInteractionMode"; readonly mode: ProviderInteractionMode }
  | { readonly type: "refreshModelCatalog" }
  | {
      readonly type: "respondApproval";
      readonly requestId: RuntimeRequestId;
      readonly decision: ProviderApprovalDecision;
      readonly feedback?: string;
    }
  | {
      readonly type: "respondUserInput";
      readonly requestId: RuntimeRequestId;
      readonly answers: Record<string, string | ReadonlyArray<string>>;
    }
  | { readonly type: "loadTurnItemOutput"; readonly itemId: string }
  | { readonly type: "searchMentions"; readonly query: string; readonly requestId: string }
  | { readonly type: "pickWorkspaceFile" }
  | {
      readonly type: "uploadAttachment";
      readonly requestId: string;
      readonly name: string;
      readonly mimeType: string;
      readonly dataBase64: string;
      readonly sizeBytes: number;
    }
  | { readonly type: "deleteAttachment"; readonly attachmentId: string }
  | {
      readonly type: "openFile";
      readonly filePath: string;
      readonly line?: number;
      readonly column?: number;
    }
  | { readonly type: "insertCode"; readonly code: string }
  | { readonly type: "copyText"; readonly text: string }
  | {
      readonly type: "saveConnection";
      readonly serverOrigin?: string;
      readonly credential?: string;
      readonly clearToken?: boolean;
    }
  | { readonly type: "pairWithLocalCli" }
  | { readonly type: "reconnect" }
  | { readonly type: "openExternalUrl"; readonly url: string };

export type ExtensionToWebviewMessage =
  | { readonly type: "state"; readonly snapshot: ExtensionStateSnapshot }
  | {
      readonly type: "mentionResults";
      readonly requestId: string;
      readonly items: ReadonlyArray<MentionCandidate>;
    }
  | {
      readonly type: "attachmentUploaded";
      readonly requestId: string;
      readonly attachment?: ChatAttachment;
      readonly error?: string;
    }
  | {
      readonly type: "pickedFiles";
      readonly items: ReadonlyArray<MentionCandidate>;
    }
  | {
      readonly type: "composerPrefill";
      readonly text?: string;
      readonly focus?: boolean;
      readonly includeSelection?: boolean;
      readonly autoSend?: boolean;
      readonly editorContext?: EditorContextSnapshot;
    }
  | { readonly type: "toggleHistory"; readonly open?: boolean }
  | { readonly type: "toggleConnectionSettings"; readonly open?: boolean };
