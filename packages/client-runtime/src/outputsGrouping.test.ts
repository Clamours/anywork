import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildOutputThreadMetaMap,
  groupOutputsByProjectAndThread,
  resolveOutputPrimaryThread,
  type GroupableOutputItem,
} from "./outputsGrouping.ts";

interface TestOutput extends GroupableOutputItem {
  readonly name: string;
}

const LOCAL_ENV = EnvironmentId.make("local");

describe("outputsGrouping", () => {
  it("groups outputs by project and thread, sorting recent threads first and unlinked files last", () => {
    const threadsByKey = buildOutputThreadMetaMap([
      {
        environmentId: LOCAL_ENV,
        id: "thread-translate",
        title: "Translate deck to Chinese",
        updatedAt: "2026-11-28T10:00:00.000Z",
      },
      {
        environmentId: LOCAL_ENV,
        id: "thread-word",
        title: "Fill in legal study doc",
        updatedAt: "2026-11-27T18:00:00.000Z",
      },
      {
        environmentId: LOCAL_ENV,
        id: "thread-slides",
        title: "Expand slide deck",
        updatedAt: "2026-11-27T12:00:00.000Z",
      },
      {
        environmentId: LOCAL_ENV,
        id: "thread-deleted",
        title: "Deleted thread",
        updatedAt: "2026-11-28T12:00:00.000Z",
        deletedAt: "2026-11-28T12:05:00.000Z",
      },
    ]);

    const items: ReadonlyArray<TestOutput> = [
      {
        projectKey: "server",
        projectDisplayName: "server",
        environmentId: LOCAL_ENV,
        name: "NELC26_Slide_Deck.pptx",
        updatedAt: "2026-11-28T10:00:00.000Z",
        latestThreadId: "thread-translate",
      },
      {
        projectKey: "server",
        projectDisplayName: "server",
        environmentId: LOCAL_ENV,
        name: "Untitled.pptx",
        updatedAt: "2026-11-28T01:00:00.000Z",
        latestThreadId: null,
      },
      {
        projectKey: "server",
        projectDisplayName: "server",
        environmentId: LOCAL_ENV,
        name: "StudyBook.docx",
        updatedAt: "2026-11-27T18:00:00.000Z",
        latestThreadId: "thread-word",
        threadIds: ["thread-word", "thread-translate"],
      },
      {
        projectKey: "test2",
        projectDisplayName: "test2",
        environmentId: LOCAL_ENV,
        name: "expanded.pptx",
        updatedAt: "2026-11-27T12:00:00.000Z",
        latestThreadId: "thread-slides",
      },
      {
        projectKey: "test2",
        projectDisplayName: "test2",
        environmentId: LOCAL_ENV,
        name: "orphan-from-deleted.docx",
        updatedAt: "2026-11-26T12:00:00.000Z",
        latestThreadId: "thread-deleted",
      },
    ];

    const grouped = groupOutputsByProjectAndThread(items, threadsByKey);
    expect(grouped.map((project) => project.projectKey)).toEqual(["server", "test2"]);

    const serverGroup = grouped[0]!;
    expect(serverGroup.totalCount).toBe(3);
    expect(serverGroup.threadGroupCount).toBe(2);
    expect(serverGroup.sections.map((section) => section.threadId)).toEqual([
      "thread-translate",
      "thread-word",
      null,
    ]);
    expect(serverGroup.sections[0]?.threadTitle).toBe("Translate deck to Chinese");
    expect(serverGroup.sections[0]?.items.map((item) => item.name)).toEqual([
      "NELC26_Slide_Deck.pptx",
    ]);
    expect(serverGroup.sections[1]?.items.map((item) => item.name)).toEqual(["StudyBook.docx"]);
    expect(serverGroup.sections[2]?.items.map((item) => item.name)).toEqual(["Untitled.pptx"]);

    const test2Group = grouped[1]!;
    expect(test2Group.threadGroupCount).toBe(1);
    expect(test2Group.sections.map((section) => section.threadId)).toEqual(["thread-slides", null]);
    expect(test2Group.sections[1]?.items.map((item) => item.name)).toEqual([
      "orphan-from-deleted.docx",
    ]);
  });

  it("falls back to server-provided latestThreadTitle when a thread is not in live client shells", () => {
    const emptyThreads = buildOutputThreadMetaMap([]);
    const resolved = resolveOutputPrimaryThread(
      {
        environmentId: LOCAL_ENV,
        latestThreadId: "archived-thread-1",
        latestThreadTitle: "Q3 Board Deck Review",
        updatedAt: "2026-11-20T08:00:00.000Z",
      },
      emptyThreads,
    );

    expect(resolved).toEqual({
      environmentId: LOCAL_ENV,
      threadId: "archived-thread-1",
      title: "Q3 Board Deck Review",
      updatedAt: "2026-11-20T08:00:00.000Z",
    });
  });

  it("falls back to a secondary live thread in threadIds when latestThreadId was deleted", () => {
    const threadsByKey = buildOutputThreadMetaMap([
      {
        environmentId: LOCAL_ENV,
        id: "thread-live",
        title: "Live review thread",
        updatedAt: "2026-11-25T08:00:00.000Z",
      },
    ]);

    const resolved = resolveOutputPrimaryThread(
      {
        environmentId: LOCAL_ENV,
        latestThreadId: "thread-gone",
        threadIds: ["thread-gone", "thread-live"],
      },
      threadsByKey,
    );

    expect(resolved?.threadId).toBe("thread-live");
    expect(resolved?.title).toBe("Live review thread");
  });
});
