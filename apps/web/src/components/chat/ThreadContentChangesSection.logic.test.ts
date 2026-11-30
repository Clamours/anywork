import {
  CheckpointRef,
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  OfficeAutomationClientId,
  OfficeAutomationConnectionId,
  RunId,
  ThreadId,
  type OfficeAutomationConnectedHostSummary,
  type OrchestrationV2ThreadContentChangeEntry,
  type ThreadOfficeDocument,
} from "@t3tools/contracts";
import { summarizeOfficeToolCall } from "@t3tools/shared/officeToolSummary";
import { describe, expect, it } from "vite-plus/test";

import type { TurnDiffSummary } from "~/types";
import {
  buildUnifiedContentChanges,
  partitionContentChanges,
} from "./ThreadContentChangesSection.logic";

describe("buildUnifiedContentChanges", () => {
  it("deduplicates workspace Office docs across officeChanges, threadContentChanges, and turnDiffSummaries and reflects live connection state", () => {
    const wordSummary = summarizeOfficeToolCall({
      toolName: "t3-work.word_edit",
      input: { operations: [{ op: "replace_paragraph", paragraphIndex: 0, text: "Updated" }] },
      output: {
        documentTitle: "Q4 Memo.docx",
        documentUrl: "file:///workspace/reports/Q4%20Memo.docx",
        appliedOperations: 12,
      },
      status: "completed",
    });
    const externalWordSummary = summarizeOfficeToolCall({
      toolName: "t3-work.word_edit",
      input: { operations: [{ op: "replace_paragraph", paragraphIndex: 1, text: "Filled" }] },
      output: {
        documentTitle: "External Study.docx",
        documentUrl: "file:///Users/alice/Desktop/External%20Study.docx",
        appliedOperations: 51,
      },
      status: "completed",
    });

    const officeDocuments: ReadonlyArray<ThreadOfficeDocument> = [
      {
        hostApp: "word",
        documentTitle: "Q4 Memo.docx",
        documentUrl: "file:///workspace/reports/Q4%20Memo.docx",
        workspaceRelativePath: "reports/Q4 Memo.docx",
        lastActiveAt: "2026-11-27T04:00:00.000Z",
      },
      {
        hostApp: "word",
        documentTitle: "External Study.docx",
        documentUrl: "file:///Users/alice/Desktop/External%20Study.docx",
        workspaceRelativePath: null,
        lastActiveAt: "2026-11-27T04:05:00.000Z",
      },
    ];

    const liveHost: OfficeAutomationConnectedHostSummary = {
      clientId: OfficeAutomationClientId.make("word-1"),
      connectionId: OfficeAutomationConnectionId.make("conn-1"),
      environmentId: EnvironmentId.make("env-1"),
      hostApp: "word",
      hostPlatform: "macos",
      hostVersion: null,
      documentId: null,
      documentTitle: "Q4 Memo.docx",
      documentUrl: "file:///workspace/reports/Q4%20Memo.docx",
      matchedProjectId: null,
      boundThreadId: ThreadId.make("thread-1"),
      focused: true,
      selection: null,
      supportedOperations: ["word_edit"],
      connectedAt: "2026-11-27T04:00:00.000Z",
    };

    const threadContentChanges: ReadonlyArray<OrchestrationV2ThreadContentChangeEntry> = [
      {
        id: "ws:/workspace/reports/Q4 Memo.docx",
        scope: "workspace",
        source: "checkpoint",
        title: "Q4 Memo.docx",
        workspaceRelativePath: "reports/Q4 Memo.docx",
        localPath: "/workspace/reports/Q4 Memo.docx",
        additions: NonNegativeInt.make(5),
        deletions: NonNegativeInt.make(1),
        sizeBytes: NonNegativeInt.make(4096),
        updatedAt: IsoDateTime.make("2026-11-27T04:01:00.000Z"),
        latestRunId: RunId.make("run-1"),
        latestEntryId: null,
        sourceThreadId: ThreadId.make("thread-1"),
        runIds: [RunId.make("run-1")],
      },
      {
        id: "ws:/workspace/notes/summary.md",
        scope: "workspace",
        source: "checkpoint",
        title: "summary.md",
        workspaceRelativePath: "notes/summary.md",
        localPath: "/workspace/notes/summary.md",
        additions: NonNegativeInt.make(14),
        deletions: NonNegativeInt.make(2),
        sizeBytes: NonNegativeInt.make(1024),
        updatedAt: IsoDateTime.make("2026-11-27T04:02:00.000Z"),
        latestRunId: RunId.make("run-1"),
        latestEntryId: null,
        sourceThreadId: ThreadId.make("thread-1"),
        runIds: [RunId.make("run-1")],
      },
      {
        id: "ext:/Users/alice/Desktop/External Study.docx",
        scope: "external",
        source: "file_change",
        title: "External Study.docx",
        workspaceRelativePath: null,
        localPath: "/Users/alice/Desktop/External Study.docx",
        additions: NonNegativeInt.make(0),
        deletions: NonNegativeInt.make(0),
        sizeBytes: NonNegativeInt.make(2048),
        updatedAt: IsoDateTime.make("2026-11-27T04:05:00.000Z"),
        latestRunId: RunId.make("run-2"),
        latestEntryId: "fc-ext-doc",
        sourceThreadId: ThreadId.make("thread-1"),
        runIds: [RunId.make("run-2")],
      },
    ];

    const turnDiffSummaries: ReadonlyArray<TurnDiffSummary> = [
      {
        runId: RunId.make("run-1"),
        checkpointTurnCount: 1,
        checkpointRef: CheckpointRef.make("refs/t3/checkpoints/1"),
        status: "ready",
        assistantMessageId: null,
        completedAt: "2026-11-27T04:03:00.000Z",
        files: [
          { path: "reports/Q4 Memo.docx", kind: "modified", additions: 5, deletions: 1 },
          { path: "notes/summary.md", kind: "modified", additions: 14, deletions: 2 },
          { path: "scripts/export.py", kind: "added", additions: 20, deletions: 0 },
        ],
      },
    ];

    const items = buildUnifiedContentChanges({
      cwd: "/workspace",
      officeToolItems: [
        {
          id: "op-1",
          runId: "run-1",
          toolName: "t3-work.word_edit",
          origin: "broker",
          output: { officeSummary: wordSummary },
          status: "completed",
        },
        {
          id: "op-2",
          runId: "run-2",
          toolName: "t3-work.word_edit",
          origin: "broker",
          output: { officeSummary: externalWordSummary },
          status: "completed",
        },
      ],
      officeDocuments,
      connectedHosts: [liveHost],
      turnDiffSummaries,
      threadContentChanges,
    });

    // 4 distinct items: External Study.docx, Q4 Memo.docx (merged!), summary.md (merged!), export.py.
    expect(items).toHaveLength(4);

    const externalDoc = items.find((entry) => entry.title === "External Study.docx");
    expect(externalDoc).toMatchObject({
      kind: "office",
      scope: "external",
      editCount: 51,
      isConnected: false,
      workspaceRelativePath: null,
    });

    const workspaceDoc = items.find(
      (entry) => entry.workspaceRelativePath === "reports/Q4 Memo.docx",
    );
    expect(workspaceDoc).toMatchObject({
      kind: "office",
      scope: "workspace",
      editCount: 12,
      isConnected: true,
      additions: 5,
      deletions: 1,
    });

    const summaryNote = items.find((entry) => entry.workspaceRelativePath === "notes/summary.md");
    expect(summaryNote).toMatchObject({
      kind: "workspace",
      scope: "workspace",
      title: "summary.md",
      additions: 14,
      deletions: 2,
    });

    const scriptFile = items.find((entry) => entry.workspaceRelativePath === "scripts/export.py");
    expect(scriptFile).toMatchObject({
      kind: "workspace",
      scope: "workspace",
      title: "export.py",
      localPath: "/workspace/scripts/export.py",
      additions: 20,
      deletions: 0,
    });
  });

  it("recovers filename, workspaceRelativePath, and localPath for legacy Office edits without officeDocuments", () => {
    const items = buildUnifiedContentChanges({
      cwd: "/Users/alice/Work",
      threadTitle: "Word: Research.docx",
      officeToolItems: [
        {
          id: "status-1",
          runId: "run-1",
          toolName: "t3-work.office_status",
          output: {
            connected: true,
            hosts: [
              {
                hostApp: "word",
                documentTitle: "Research",
                documentUrl: "file:///Users/alice/Work/docs/Research.docx",
              },
            ],
          },
          status: "completed",
        },
        {
          id: "edit-1",
          runId: "run-1",
          toolName: "t3-work.word_edit",
          input: { operations: [{ op: "replace_paragraph", paragraphIndex: 0, text: "Hello" }] },
          output: { appliedOperations: 97 },
          status: "completed",
        },
      ],
      officeDocuments: [],
      connectedHosts: [],
      turnDiffSummaries: [],
      threadContentChanges: [],
    });

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "office",
      scope: "workspace",
      title: "Research.docx",
      workspaceRelativePath: "docs/Research.docx",
      localPath: "/Users/alice/Work/docs/Research.docx",
      editCount: 97,
      isConnected: false,
    });

    // NFD file:// URL from macOS Word still resolves inside an NFC workspace root.
    const nfdItems = buildUnifiedContentChanges({
      cwd: "/Users/alice/Café",
      officeToolItems: [],
      officeDocuments: [
        {
          hostApp: "word",
          documentTitle: "Résumé.docx",
          documentUrl: `file:///Users/alice/${encodeURIComponent("Café".normalize("NFD"))}/${encodeURIComponent("Résumé".normalize("NFD"))}.docx`,
          workspaceRelativePath: null,
          lastActiveAt: "2026-11-27T05:00:00.000Z",
        },
      ],
      connectedHosts: [],
      turnDiffSummaries: [],
      threadContentChanges: [],
    });
    expect(nfdItems[0]?.workspaceRelativePath).toBe("Résumé.docx");

    // Punctuation differences (`：` in Word title vs `_` in local filename) stay unified with full filename & localPath.
    const punctuationItems = buildUnifiedContentChanges({
      cwd: "/Users/alice/Work",
      officeToolItems: [
        {
          id: "st-1",
          runId: "run-1",
          toolName: "t3-code.office_status",
          output: {
            connected: true,
            activeHost: {
              hostApp: "word",
              documentTitle: "法槌与时代：近代中国司法人物史料研习册",
              documentUrl: "/Users/alice/Downloads/法槌与时代_近代中国司法人物史料研习册.docx",
            },
            hosts: [],
          },
          status: "completed",
        },
        {
          id: "rd-1",
          runId: "run-1",
          toolName: "t3-code.word_read",
          output: {
            mode: "blocks",
            documentTitle: "法槌与时代：近代中国司法人物史料研习册",
            blocks: [],
          },
          status: "completed",
        },
        {
          id: "ed-1",
          runId: "run-1",
          toolName: "t3-code.word_edit",
          output: { appliedOperations: 46 },
          status: "completed",
        },
      ],
      officeDocuments: [],
      connectedHosts: [],
      turnDiffSummaries: [],
      threadContentChanges: [],
    });
    expect(punctuationItems).toHaveLength(1);
    expect(punctuationItems[0]).toMatchObject({
      title: "法槌与时代_近代中国司法人物史料研习册.docx",
      localPath: "/Users/alice/Downloads/法槌与时代_近代中国司法人物史料研习册.docx",
      workspaceRelativePath: null,
      editCount: 46,
    });
  });

  it("groups external thread content changes by shared directory, preserves diff stats, and disambiguates duplicate basenames", () => {
    const items = buildUnifiedContentChanges({
      cwd: "/Users/alice/.anywork/scratch/2026-11-29-external-task",
      officeToolItems: [],
      officeDocuments: [
        {
          hostApp: "word",
          documentTitle: "Report.docx",
          documentUrl: "file:///Users/alice/Coding/repo/Report.docx",
          workspaceRelativePath: null,
          lastActiveAt: "2026-11-29T05:50:00.000Z",
        },
      ],
      connectedHosts: [],
      turnDiffSummaries: [],
      threadContentChanges: [
        {
          id: "ext:/Users/alice/Coding/repo/prompts/01-core/README.zh-CN.md",
          scope: "external",
          source: "file_change",
          title: "README.zh-CN.md",
          workspaceRelativePath: null,
          localPath: "/Users/alice/Coding/repo/prompts/01-core/README.zh-CN.md",
          additions: NonNegativeInt.make(48),
          deletions: NonNegativeInt.make(2),
          sizeBytes: NonNegativeInt.make(1200),
          updatedAt: IsoDateTime.make("2026-11-29T05:56:00.000Z"),
          latestRunId: RunId.make("run-1"),
          latestEntryId: "fc-1",
          sourceThreadId: ThreadId.make("thread-scratch"),
          runIds: [RunId.make("run-1")],
        },
        {
          id: "ext:/Users/alice/Coding/repo/README.zh-CN.md",
          scope: "external",
          source: "file_change",
          title: "README.zh-CN.md",
          workspaceRelativePath: null,
          localPath: "/Users/alice/Coding/repo/README.zh-CN.md",
          additions: NonNegativeInt.make(15),
          deletions: NonNegativeInt.make(0),
          sizeBytes: NonNegativeInt.make(640),
          updatedAt: IsoDateTime.make("2026-11-29T05:55:00.000Z"),
          latestRunId: RunId.make("run-1"),
          latestEntryId: "fc-2",
          sourceThreadId: ThreadId.make("thread-scratch"),
          runIds: [RunId.make("run-1")],
        },
        {
          id: "ext:/Users/alice/Coding/repo/prompts/02-tools/guide.zh-CN.md",
          scope: "external",
          source: "file_change",
          title: "guide.zh-CN.md",
          workspaceRelativePath: null,
          localPath: "/Users/alice/Coding/repo/prompts/02-tools/guide.zh-CN.md",
          additions: NonNegativeInt.make(30),
          deletions: NonNegativeInt.make(0),
          sizeBytes: NonNegativeInt.make(900),
          updatedAt: IsoDateTime.make("2026-11-29T05:54:00.000Z"),
          latestRunId: RunId.make("run-1"),
          latestEntryId: "fc-3",
          sourceThreadId: ThreadId.make("thread-scratch"),
          runIds: [RunId.make("run-1")],
        },
        {
          id: "ext:/Users/alice/Coding/repo/Report.docx",
          scope: "external",
          source: "file_change",
          title: "Report.docx",
          workspaceRelativePath: null,
          localPath: "/Users/alice/Coding/repo/Report.docx",
          additions: NonNegativeInt.make(0),
          deletions: NonNegativeInt.make(0),
          sizeBytes: NonNegativeInt.make(4096),
          updatedAt: IsoDateTime.make("2026-11-29T05:53:00.000Z"),
          latestRunId: RunId.make("run-1"),
          latestEntryId: "fc-doc",
          sourceThreadId: ThreadId.make("thread-scratch"),
          runIds: [RunId.make("run-1")],
        },
      ],
    });

    expect(items).toHaveLength(4);
    const { primaryItems, externalGroups } = partitionContentChanges(items);

    // Office item stays in primaryItems; the 3 non-Office external files collapse into one `repo` group.
    expect(primaryItems).toHaveLength(1);
    expect(primaryItems[0]).toMatchObject({
      kind: "office",
      title: "Report.docx",
    });

    expect(externalGroups).toHaveLength(1);
    expect(externalGroups[0]).toMatchObject({
      directoryPath: "/Users/alice/Coding/repo",
      name: "repo",
    });
    expect(
      externalGroups[0]?.items.map((entry) => ({
        displayLabel: entry.displayLabel,
        additions: entry.item.additions,
        deletions: entry.item.deletions,
      })),
    ).toEqual([
      { displayLabel: "prompts/01-core/README.zh-CN.md", additions: 48, deletions: 2 },
      { displayLabel: "README.zh-CN.md", additions: 15, deletions: 0 },
      { displayLabel: "guide.zh-CN.md", additions: 30, deletions: 0 },
    ]);
  });
});
