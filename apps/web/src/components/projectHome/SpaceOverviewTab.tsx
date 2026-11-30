import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  buildOutputThreadMetaMap,
  groupOutputsByProjectAndThread,
} from "@t3tools/client-runtime/outputs-grouping";
import {
  AuthOrchestrationOperateScope,
  PROJECT_INSTRUCTIONS_FILE_MAX_BYTES,
  ThreadId,
  type EnvironmentId,
  type ProjectEntry,
  type ProjectInstructionMirror,
  type ProjectTrackedOutputEntry,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import {
  classifyDeliverableCategory,
  deliverableCategoryForHostApp,
  deliverableExtensionOf,
} from "@t3tools/shared/deliverables";
import { filePreviewKind, officePreviewKind } from "@t3tools/shared/filePreview";
import {
  isHttpDocumentUrl,
  normalizeLocalDocumentPath,
  officeDocumentsMatch,
} from "@t3tools/shared/officeToolSummary";
import { isHostPath } from "@t3tools/shared/path";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  ExternalLinkIcon,
  LayoutGridIcon,
  ListIcon,
  PencilIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { ComposerHandleContext } from "../../composerHandleContext";
import { useNowMinute } from "../../hooks/useNowMinute";
import { newDraftId, newThreadId } from "../../lib/utils";
import { useRemoteOpenState } from "../../remoteOpen";
import { useThreadShellsForProjectRefs } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { revisionedQuery } from "../../state/revisionedQuery";
import { useEnvironmentScope } from "../../state/session";
import { shellEnvironment } from "../../state/shell";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams, resolveThreadRouteTarget } from "../../threadRoutes";
import { BackgroundThreadContext } from "../chat/backgroundThread";
import ChatView from "../ChatView";
import { ProjectFavicon } from "../ProjectFavicon";
import { SettingsGroup } from "../settings/SettingsGroup";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  OutputSectionItemsGrid,
  OutputSectionItemsList,
  OutputSessionSectionHeader,
  OutputsListColumnHeader,
} from "../work/GroupedOutputsView";
import { WorkExpandableSearch } from "../work/WorkPageChrome";
import {
  filterAndSortOutputItems,
  toOutputFileItems,
  type OutputCategory,
  type OutputFileItem,
} from "../work/workOutputModel";
import { SpaceScheduledPanel } from "./SpaceScheduledPanel";
import type { ProjectHomeTarget } from "./useProjectHomeTarget";

const SHARED_INSTRUCTIONS_FILE_NAME = "AGENTS.md";

function formatMirrorStatusSummary(
  mirrors: ReadonlyArray<ProjectInstructionMirror>,
  exists: boolean,
  gt: ReturnType<typeof useGT>,
): string | null {
  const active = mirrors.filter((mirror) =>
    exists ? mirror.status !== "missing" : mirror.status === "independent",
  );
  if (active.length === 0) return null;
  return active
    .map((mirror) => {
      switch (mirror.status) {
        case "linked":
          return gt("{file} linked", { file: mirror.fileName });
        case "synced":
          return gt("{file} synced", { file: mirror.fileName });
        case "independent":
          return gt("{file} custom file kept", { file: mirror.fileName });
        case "missing":
          return "";
      }
    })
    .filter(Boolean)
    .join(" · ");
}

function SpaceInlineComposer(props: {
  readonly target: ProjectHomeTarget;
  readonly onSubmitted: (threadRef: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const router = useRouter();
  const { target } = props;
  const projectKey = target.group.projectKey;
  const environmentId = target.environmentId;
  const projectId = target.projectRef.projectId;
  const [draft] = useState(() => ({
    draftId: newDraftId(),
    threadId: newThreadId(),
  }));
  const registered = useComposerDraftStore(
    (store) => store.getDraftSession(draft.draftId) !== null,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers a scoped draft session in the external composer draft store for this space's inline composer
  useEffect(() => {
    const store = useComposerDraftStore.getState();
    if (store.getDraftSession(draft.draftId) === null) {
      store.setLogicalProjectDraftThreadId(
        projectKey,
        scopeProjectRef(environmentId, projectId),
        draft.draftId,
        { threadId: draft.threadId },
      );
      store.applyStickyState(draft.draftId);
    }
    return () => {
      const currentStore = useComposerDraftStore.getState();
      const session = currentStore.getDraftSession(draft.draftId);
      const activeTarget = resolveThreadRouteTarget(
        router.state.matches[router.state.matches.length - 1]?.params ?? {},
      );
      if (
        session &&
        session.promotedTo == null &&
        !(activeTarget?.kind === "draft" && activeTarget.draftId === draft.draftId)
      ) {
        currentStore.clearDraftThread(draft.draftId);
      }
    };
  }, [draft.draftId, draft.threadId, environmentId, projectId, projectKey, router]);

  if (!registered) {
    return (
      <div className="h-28 w-full rounded-3xl border border-border/55 bg-card/70" aria-hidden />
    );
  }

  return (
    <BackgroundThreadContext value>
      <ComposerHandleContext value={null}>
        <ChatView
          routeKind="draft"
          draftId={draft.draftId}
          environmentId={environmentId}
          threadId={draft.threadId}
          inlineComposer={{
            placeholder: gt("What would you like to work on in {project}?", {
              project: target.displayName,
            }),
            onSubmitted: props.onSubmitted,
          }}
        />
      </ComposerHandleContext>
    </BackgroundThreadContext>
  );
}

export function SpaceOverviewTab(props: {
  readonly target: ProjectHomeTarget;
  readonly trackedOutputs: ReadonlyArray<ProjectTrackedOutputEntry>;
  readonly workspaceEntries: ReadonlyArray<ProjectEntry>;
  readonly refreshRevision?: string | null | undefined;
  readonly canWrite: boolean;
  readonly canManageFiles: boolean;
  readonly onOpenFile: (relativePath: string) => void;
  readonly onOpenThread: (threadRef: ScopedThreadRef) => void;
  readonly onRefreshOutputs: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00.000Z`);
  const navigate = useNavigate();
  const { target } = props;

  const instructionsQuery = useEnvironmentQuery(
    revisionedQuery(
      projectEnvironment.readInstructions({
        environmentId: target.environmentId,
        input: { cwd: target.workspaceRoot },
      }),
      props.refreshRevision,
    ),
    messages,
  );
  const writeInstructions = useAtomCommand(
    projectEnvironment.writeInstructions,
    "save project instructions",
  );
  const manageFile = useAtomCommand(projectEnvironment.manageFile, "move file to trash");
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, "open deliverable in app");
  const remoteOpenState = useRemoteOpenState(target.environmentId);
  const canOperateHost = useEnvironmentScope(target.environmentId, AuthOrchestrationOperateScope);
  const canOperateLocal = remoteOpenState.mode === "local-exec" && canOperateHost;
  const canWriteInstructionsPermission = useAtomValue(
    projectEnvironment.writeInstructions.permissionAtom(target.environmentId),
  );
  const canWriteInstructions = props.canWrite && canWriteInstructionsPermission;

  const [editingInstructions, setEditingInstructions] = useState(false);
  const [instructionsDraft, setInstructionsDraft] = useState("");
  const [savingInstructions, setSavingInstructions] = useState(false);
  const [outputQuery, setOutputQuery] = useState("");
  const [outputCategory, setOutputCategory] = useState<OutputCategory>("all");
  const [outputViewMode, setOutputViewMode] = useState<"list" | "grid">("list");
  const [collapsedSectionKeys, setCollapsedSectionKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const instructionsData = instructionsQuery.data ?? null;
  const savedInstructions = instructionsData?.contents ?? "";
  const trimmedInstructions = savedInstructions.trim();
  const instructionsTooLarge = instructionsData?.tooLarge === true;
  const mirrorSummary = instructionsData
    ? formatMirrorStatusSummary(instructionsData.mirrors, instructionsData.exists, gt)
    : null;

  const allThreads = useThreadShellsForProjectRefs(target.group.memberProjectRefs);
  const threadsByKey = buildOutputThreadMetaMap(allThreads);

  const baseOutputItems = toOutputFileItems({
    projectKey: target.group.projectKey,
    projectDisplayName: target.displayName,
    environmentId: target.environmentId,
    workspaceRoot: target.workspaceRoot,
    entries: props.workspaceEntries,
    trackedOutputs: props.trackedOutputs,
  });

  // Fallback to live client-side `thread.officeDocuments` so bound Office sessions display
  // deliverables and session links immediately even before tracked outputs finish refreshing.
  const mergedOutputItems: OutputFileItem[] = [...baseOutputItems];
  const fallbackAttributionTimestampByIndex = new Map<number, string>();
  for (const thread of allThreads) {
    if (thread.deletedAt != null) continue;
    for (const doc of thread.officeDocuments ?? []) {
      const docUpdatedAt = doc.lastActiveAt || thread.updatedAt;
      const existingIndex = mergedOutputItems.findIndex((item) => {
        if (doc.workspaceRelativePath && item.isWorkspaceFile !== false) {
          if (item.path === doc.workspaceRelativePath) return true;
        }
        return officeDocumentsMatch(doc, {
          hostApp:
            item.hostApp === "word" || item.hostApp === "excel" || item.hostApp === "powerpoint"
              ? item.hostApp
              : doc.hostApp,
          documentTitle: item.name,
          documentUrl: item.documentUrl ?? null,
        });
      });
      if (existingIndex !== -1) {
        const existing = mergedOutputItems[existingIndex]!;
        const priorFallbackAt = fallbackAttributionTimestampByIndex.get(existingIndex);
        if (
          !existing.latestThreadId ||
          (priorFallbackAt !== undefined && docUpdatedAt > priorFallbackAt)
        ) {
          fallbackAttributionTimestampByIndex.set(existingIndex, docUpdatedAt);
          mergedOutputItems[existingIndex] = {
            ...existing,
            latestThreadId: thread.id,
            latestThreadTitle: thread.title.trim() || null,
            threadIds: [thread.id],
          };
        }
        continue;
      }
      const localPath = normalizeLocalDocumentPath(doc.documentUrl);
      const isWorkspace = Boolean(doc.workspaceRelativePath);
      const path = doc.workspaceRelativePath ?? localPath ?? doc.documentTitle;
      const previewKind = filePreviewKind({ name: path });
      const category =
        classifyDeliverableCategory(path, previewKind) ??
        deliverableCategoryForHostApp(doc.hostApp);
      mergedOutputItems.push({
        projectKey: target.group.projectKey,
        projectDisplayName: target.displayName,
        environmentId: target.environmentId,
        workspaceRoot: target.workspaceRoot,
        path,
        name: doc.documentTitle,
        parentDir: "",
        extension: deliverableExtensionOf(path).toUpperCase(),
        previewKind,
        category,
        updatedAt: docUpdatedAt,
        latestThreadId: thread.id,
        latestThreadTitle: thread.title.trim() || null,
        source: "office",
        hostApp: doc.hostApp,
        documentUrl: doc.documentUrl ?? null,
        isWorkspaceFile: isWorkspace,
      });
    }
  }

  const allCategoryDefs: ReadonlyArray<{
    readonly value: OutputCategory;
    readonly label: string;
  }> = [
    { value: "all", label: gt("All") },
    { value: "documents", label: gt("Documents") },
    { value: "slides", label: gt("Slides") },
    { value: "spreadsheets", label: gt("Spreadsheets") },
    { value: "pdfs", label: gt("PDFs") },
    { value: "images", label: gt("Images") },
  ];
  const presentCategories = new Set(mergedOutputItems.map((item) => item.category));
  const visibleCategoryTabs =
    presentCategories.size > 1
      ? allCategoryDefs.filter((tab) => tab.value === "all" || presentCategories.has(tab.value))
      : [];
  const effectiveCategory: OutputCategory =
    outputCategory === "all" || presentCategories.has(outputCategory) ? outputCategory : "all";

  const visibleOutputItems = filterAndSortOutputItems(mergedOutputItems, {
    category: effectiveCategory,
    query: outputQuery,
    projectKey: null,
    threadsByKey,
  });
  const projectGroup = groupOutputsByProjectAndThread(visibleOutputItems, threadsByKey)[0] ?? null;
  const isSearchingOutputs = outputQuery.trim().length > 0;

  const toggleSectionCollapsed = (sectionKey: string) => {
    setCollapsedSectionKeys((previous) => {
      const next = new Set(previous);
      if (next.has(sectionKey)) next.delete(sectionKey);
      else next.add(sectionKey);
      return next;
    });
  };

  const handleOpenThreadById = (environmentId: EnvironmentId, threadId: string) => {
    props.onOpenThread(scopeThreadRef(environmentId, ThreadId.make(threadId)));
  };

  const canTrashItem = (item: OutputFileItem) =>
    props.canManageFiles && item.isWorkspaceFile !== false;

  const handleTrashOutput = async (item: OutputFileItem) => {
    if (!canTrashItem(item)) return;
    const result = await manageFile({
      environmentId: item.environmentId,
      input: {
        action: "trash",
        cwd: item.workspaceRoot,
        relativePath: item.path,
      },
    });
    if (result._tag === "Success") {
      props.onRefreshOutputs();
      toastManager.add({
        type: "success",
        title: gt("Moved “{name}” to Trash", { name: item.name }),
      });
    }
  };

  const handleOpenOutput = (item: OutputFileItem) => {
    if (item.isWorkspaceFile !== false) {
      props.onOpenFile(item.path);
      return;
    }
    const localPath =
      normalizeLocalDocumentPath(item.documentUrl) ?? (isHostPath(item.path) ? item.path : null);
    if (localPath && officePreviewKind({ name: localPath }) !== null) {
      props.onOpenFile(localPath);
      return;
    }
    if (isHttpDocumentUrl(item.documentUrl)) {
      window.open(item.documentUrl, "_blank", "noopener,noreferrer");
      return;
    }
    if (localPath && canOperateLocal) {
      void openInEditor({
        environmentId: target.environmentId,
        input: { cwd: localPath, editor: "file-manager", reveal: false },
      });
      return;
    }
    if (item.latestThreadId) {
      handleOpenThreadById(target.environmentId, item.latestThreadId);
    }
  };

  const handleDraftSubmitted = (threadRef: ScopedThreadRef) => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
    });
  };

  const handleSaveInstructions = async () => {
    if (savingInstructions || !canWriteInstructions || instructionsTooLarge) return;
    setSavingInstructions(true);
    const result = await writeInstructions({
      environmentId: target.environmentId,
      input: {
        cwd: target.workspaceRoot,
        contents: instructionsDraft,
      },
    });
    setSavingInstructions(false);
    if (result._tag === "Success") {
      instructionsQuery.refresh();
      setEditingInstructions(false);
      toastManager.add({
        type: "success",
        title: result.value.exists
          ? gt("Project instructions saved")
          : gt("Project instructions cleared"),
      });
    }
  };

  return (
    <div
      data-testid="space-overview-tab"
      className="mx-auto grid w-full max-w-6xl grid-cols-1 gap-8 px-1 py-4 @4xl:grid-cols-[minmax(0,1fr)_20rem] @6xl:grid-cols-[minmax(0,1fr)_21rem] @6xl:gap-10"
    >
      {/* Left main workspace column: Title, Direct Composer, Grouped Outputs */}
      <div className="min-w-0">
        <div className="flex w-full min-w-0 flex-col gap-7">
          <div className="flex items-center gap-3 px-0.5">
            <ProjectFavicon project={target.group} className="size-6 shrink-0" />
            <h1 className="truncate text-2xl font-medium tracking-tight text-foreground sm:text-3xl">
              {target.displayName}
            </h1>
          </div>

          <SpaceInlineComposer
            key={target.group.projectKey}
            target={target}
            onSubmitted={handleDraftSubmitted}
          />

          {/* Outputs grouped by session */}
          <section className="space-y-3">
            <div className="flex min-h-8 flex-wrap items-center justify-between gap-2 px-0.5">
              <div className="flex items-baseline gap-2">
                <h2 className="text-sm font-medium text-muted-foreground">
                  <T>Outputs</T>
                </h2>
                {mergedOutputItems.length > 0 ? (
                  <span className="text-xs tabular-nums text-muted-foreground/75">
                    {mergedOutputItems.length}
                  </span>
                ) : null}
              </div>

              {mergedOutputItems.length > 0 ? (
                <div className="flex items-center gap-1.5">
                  <WorkExpandableSearch
                    value={outputQuery}
                    onChange={setOutputQuery}
                    placeholder={gt("Search files or chats…")}
                    ariaLabel={gt("Search outputs")}
                    clearLabel={gt("Clear search")}
                  />
                  <ToggleGroup
                    variant="pill"
                    aria-label={gt("Outputs layout")}
                    value={[outputViewMode]}
                    onValueChange={(next) => {
                      const first = next[0];
                      if (first === "list" || first === "grid") setOutputViewMode(first);
                    }}
                  >
                    <Toggle value="list" aria-label={gt("List view")}>
                      <ListIcon className="size-3.5" aria-hidden />
                    </Toggle>
                    <Toggle value="grid" aria-label={gt("Grid view")}>
                      <LayoutGridIcon className="size-3.5" aria-hidden />
                    </Toggle>
                  </ToggleGroup>
                </div>
              ) : null}
            </div>

            {visibleCategoryTabs.length > 0 ? (
              <ToggleGroup
                variant="pill"
                aria-label={gt("Document categories")}
                value={[effectiveCategory]}
                onValueChange={(next) => {
                  const first = next[0] as OutputCategory | undefined;
                  if (first) setOutputCategory(first);
                }}
              >
                {visibleCategoryTabs.map((tab) => (
                  <Toggle key={tab.value} value={tab.value}>
                    {tab.label}
                  </Toggle>
                ))}
              </ToggleGroup>
            ) : null}

            {mergedOutputItems.length === 0 ? (
              <div className="rounded-2xl border border-border/50 bg-card/45 px-4 py-4 text-xs text-muted-foreground">
                <T>
                  Documents, presentations, spreadsheets, and images in this project will appear
                  here.
                </T>
              </div>
            ) : projectGroup === null ? (
              <div className="flex items-center justify-between gap-3 rounded-2xl border border-border/50 bg-card/45 px-4 py-3 text-xs text-muted-foreground">
                <span>
                  <T>No matching files</T>
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    setOutputQuery("");
                    setOutputCategory("all");
                  }}
                >
                  <T>Reset filters</T>
                </Button>
              </div>
            ) : outputViewMode === "list" ? (
              <div data-testid="project-outputs-list" className="@container flex flex-col gap-3">
                <OutputsListColumnHeader />
                <div className="flex flex-col gap-2">
                  {projectGroup.sections.map((section) => {
                    const sectionExpanded =
                      isSearchingOutputs || !collapsedSectionKeys.has(section.key);
                    return (
                      <div key={section.key} className="flex flex-col gap-0.5">
                        <OutputSessionSectionHeader
                          section={section}
                          expanded={sectionExpanded}
                          indent="root"
                          onToggle={() => toggleSectionCollapsed(section.key)}
                          onOpenThread={handleOpenThreadById}
                        />
                        {sectionExpanded ? (
                          <OutputSectionItemsList
                            items={section.items}
                            environmentId={section.environmentId}
                            threadId={section.threadId}
                            indent="shallow"
                            nowMs={nowMs}
                            canTrashItem={canTrashItem}
                            onOpen={handleOpenOutput}
                            onOpenThread={handleOpenThreadById}
                            onTrash={(item) => void handleTrashOutput(item)}
                          />
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div data-testid="project-outputs-grid" className="@container flex flex-col gap-4">
                {projectGroup.sections.map((section) => {
                  const sectionExpanded =
                    isSearchingOutputs || !collapsedSectionKeys.has(section.key);
                  return (
                    <div key={section.key} className="flex flex-col gap-2">
                      <OutputSessionSectionHeader
                        section={section}
                        expanded={sectionExpanded}
                        indent="root"
                        onToggle={() => toggleSectionCollapsed(section.key)}
                        onOpenThread={handleOpenThreadById}
                      />
                      {sectionExpanded ? (
                        <OutputSectionItemsGrid
                          items={section.items}
                          environmentId={section.environmentId}
                          threadId={section.threadId}
                          gridClassName="grid grid-cols-1 gap-x-4 gap-y-5 pl-4 @sm:grid-cols-2 @2xl:grid-cols-3"
                          nowMs={nowMs}
                          canTrashItem={canTrashItem}
                          onOpen={handleOpenOutput}
                          onOpenThread={handleOpenThreadById}
                          onTrash={(item) => void handleTrashOutput(item)}
                        />
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Right Knowledge Rail: Shared Instructions (AGENTS.md) + Scheduled tasks */}
      <aside className="min-w-0 @4xl:pt-12">
        <SettingsGroup>
          {/* 1. Shared project instructions (AGENTS.md + CLAUDE.md / GEMINI.md mirrors) */}
          <section className="flex flex-col gap-2 px-4 py-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <h3 className="text-sm font-medium text-foreground">
                  <T>Instructions</T>
                </h3>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span className="inline-flex items-center rounded-full border border-border/55 bg-background/60 px-2 py-0.5 font-mono text-2xs text-muted-foreground">
                        {SHARED_INSTRUCTIONS_FILE_NAME}
                      </span>
                    }
                  />
                  <TooltipPopup>
                    <T>
                      Stored in AGENTS.md and mirrored to CLAUDE.md and GEMINI.md so Claude, Codex,
                      and Antigravity load it natively.
                    </T>
                  </TooltipPopup>
                </Tooltip>
              </div>
              <div className="flex items-center gap-0.5">
                {instructionsData?.exists ? (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={gt("Open AGENTS.md")}
                          onClick={() => props.onOpenFile(SHARED_INSTRUCTIONS_FILE_NAME)}
                        >
                          <ExternalLinkIcon className="size-3.5" aria-hidden />
                        </Button>
                      }
                    />
                    <TooltipPopup>
                      <T>Open AGENTS.md</T>
                    </TooltipPopup>
                  </Tooltip>
                ) : null}
                {canWriteInstructions && !instructionsTooLarge ? (
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={
                      editingInstructions
                        ? gt("Cancel editing instructions")
                        : trimmedInstructions.length > 0
                          ? gt("Edit instructions")
                          : gt("Add instructions")
                    }
                    onClick={() => {
                      if (!editingInstructions) {
                        setInstructionsDraft(savedInstructions);
                      }
                      setEditingInstructions((open) => !open);
                    }}
                  >
                    {editingInstructions ? (
                      <XIcon className="size-3.5" aria-hidden />
                    ) : trimmedInstructions.length > 0 ? (
                      <PencilIcon className="size-3.5" aria-hidden />
                    ) : (
                      <PlusIcon className="size-3.5" aria-hidden />
                    )}
                  </Button>
                ) : null}
              </div>
            </div>

            {instructionsTooLarge ? (
              <div className="flex flex-col gap-2">
                <p className="text-xs leading-relaxed text-muted-foreground">
                  <T>
                    AGENTS.md is too large for inline editing. Open the file directly to edit it.
                  </T>
                </p>
                <div>
                  <Button size="xs" variant="outline" onClick={() => props.onOpenFile("AGENTS.md")}>
                    <T>Open AGENTS.md</T>
                  </Button>
                </div>
              </div>
            ) : editingInstructions && canWriteInstructions ? (
              <div className="flex flex-col gap-2">
                <Textarea
                  rows={6}
                  maxLength={PROJECT_INSTRUCTIONS_FILE_MAX_BYTES}
                  value={instructionsDraft}
                  disabled={savingInstructions}
                  onChange={(event) => setInstructionsDraft(event.target.value)}
                  placeholder={gt(
                    "Write shared project instructions for AGENTS.md (tone, conventions, review rules)…",
                  )}
                />
                <div className="flex items-center justify-end gap-1.5">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={savingInstructions}
                    onClick={() => setEditingInstructions(false)}
                  >
                    <T>Cancel</T>
                  </Button>
                  <Button
                    size="xs"
                    disabled={savingInstructions}
                    onClick={() => void handleSaveInstructions()}
                  >
                    <T>Save</T>
                  </Button>
                </div>
              </div>
            ) : instructionsQuery.isPending && instructionsData === null ? (
              <p className="py-0.5 text-xs leading-relaxed text-muted-foreground">
                <T>Loading instructions…</T>
              </p>
            ) : trimmedInstructions.length > 0 ? (
              canWriteInstructions ? (
                <button
                  type="button"
                  onClick={() => {
                    setInstructionsDraft(savedInstructions);
                    setEditingInstructions(true);
                  }}
                  className="line-clamp-6 cursor-pointer whitespace-pre-wrap rounded-lg text-left text-xs leading-relaxed text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  {trimmedInstructions}
                </button>
              ) : (
                <p className="line-clamp-6 whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">
                  {trimmedInstructions}
                </p>
              )
            ) : canWriteInstructions ? (
              <button
                type="button"
                onClick={() => {
                  setInstructionsDraft("");
                  setEditingInstructions(true);
                }}
                className="cursor-pointer rounded-lg py-0.5 text-left text-xs leading-relaxed text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <T>Add shared instructions in AGENTS.md so every assistant loads them natively.</T>
              </button>
            ) : (
              <p className="py-0.5 text-xs leading-relaxed text-muted-foreground">
                <T>No AGENTS.md file in this project yet.</T>
              </p>
            )}

            {mirrorSummary ? (
              <p className="text-2xs text-muted-foreground/80">{mirrorSummary}</p>
            ) : null}
          </section>

          {/* 2. Scheduled tasks */}
          <SpaceScheduledPanel
            environmentId={target.environmentId}
            primaryProjectId={target.projectRef.projectId}
            projectIds={target.group.memberProjects.map((project) => project.id)}
          />
        </SettingsGroup>
      </aside>
    </div>
  );
}
