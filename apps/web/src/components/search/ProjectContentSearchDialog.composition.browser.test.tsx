import "~/index.css";

import { EnvironmentId, ThreadId, type ProjectContentMatch } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { useRightPanelStore } from "../../rightPanelStore";
import { ProjectContentSearchDialog } from "./ProjectContentSearchDialog";

const threadRef = {
  environmentId: EnvironmentId.make("local"),
  threadId: ThreadId.make("thread"),
};

const defaultMatches: ReadonlyArray<ProjectContentMatch> = [
  { path: "a.ts", lineNumber: 1, lineContent: "計画", matchRanges: [] },
  { path: "b.ts", lineNumber: 2, lineContent: "計画", matchRanges: [] },
  { path: "c.ts", lineNumber: 3, lineContent: "計画", matchRanges: [] },
];

const { search } = vi.hoisted(() => ({
  search: {
    canReadFiles: true,
    isCheckingAccess: false,
    hasQuery: true,
    isPending: false,
    error: null,
    invalidRegex: false,
    truncated: false,
    matches: [] as ReadonlyArray<ProjectContentMatch>,
  },
}));

function setup(matches: ReadonlyArray<ProjectContentMatch> = defaultMatches) {
  search.matches = matches;
}

vi.mock("~/hooks/useActiveProjectTarget", () => ({
  useActiveProjectTarget: () => ({
    environmentId: threadRef.environmentId,
    cwd: "/workspace",
    projectName: "workspace",
    threadRef,
  }),
}));
vi.mock("~/hooks/useTheme", () => ({
  useRenderedAppearance: () => "light",
  useTheme: () => ({ theme: "t3-chat", resolvedTheme: "light", appearanceMode: "light" }),
}));
vi.mock("~/state/session", async (original) => ({
  ...(await original<typeof import("~/state/session")>()),
  readEnvironmentScope: () => true,
}));
vi.mock("~/state/queries", async (original) => ({
  ...(await original<typeof import("~/state/queries")>()),
  useProjectContentSearch: () => search,
}));

it("ignores composing keys in the search", async () => {
  setup();
  using openFile = vi.spyOn(useRightPanelStore.getState(), "openFile").mockImplementation(() => {});
  const onOpenChange = vi.fn();
  await using _screen = await render(<ProjectContentSearchDialog onOpenChange={onOpenChange} />);
  const input = page.getByRole("combobox");
  await input.fill("計画");

  for (const composition of [
    { key: "ArrowDown", isComposing: true, keyCode: 40 },
    { key: "ArrowDown", isComposing: false, keyCode: 229 },
    { key: "Enter", isComposing: true, keyCode: 13 },
    { key: "Enter", isComposing: false, keyCode: 229 },
  ]) {
    const event = new KeyboardEvent("keydown", { ...composition, bubbles: true, cancelable: true });
    await act(() => input.element().dispatchEvent(event));
  }
  expect(onOpenChange).not.toHaveBeenCalled();
  expect(openFile).not.toHaveBeenCalled();

  await userEvent.keyboard("{Enter}");
  expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
  expect(openFile).toHaveBeenCalledExactlyOnceWith(threadRef, "a.ts", 1);
});

it("virtualizes large match lists and navigates matches with keyboard arrows", async () => {
  const largeMatches: ProjectContentMatch[] = Array.from({ length: 200 }, (_, index) => ({
    path: `src/file-${Math.floor(index / 5)}.ts`,
    lineNumber: (index % 5) + 1,
    lineContent: `const match_${index} = "needle";`,
    matchRanges: [{ start: 22, end: 28 }],
  }));
  setup(largeMatches);
  using openFile = vi.spyOn(useRightPanelStore.getState(), "openFile").mockImplementation(() => {});
  const onOpenChange = vi.fn();
  await using screen = await render(
    <div className="flex h-[480px] flex-col">
      <ProjectContentSearchDialog onOpenChange={onOpenChange} />
    </div>,
  );
  const input = page.getByRole("combobox");
  await input.fill("needle");

  await vi.waitFor(() => {
    const buttons = screen.container.querySelectorAll('button[type="button"]');
    expect(buttons.length).toBeGreaterThan(0);
    expect(buttons.length).toBeLessThan(100);
  });

  await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
  expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
  expect(openFile).toHaveBeenCalledExactlyOnceWith(threadRef, "src/file-0.ts", 3);
});
