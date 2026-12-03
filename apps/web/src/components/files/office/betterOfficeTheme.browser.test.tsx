import "@betteroffice/docx-react/styles.css";
import { DocxCommandProvider, EditorToolbar } from "@betteroffice/docx-react";
import { useEffect, useRef } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { render } from "../../../../test/render";
import { Dialog, DialogPopup, DialogTitle } from "../../ui/dialog";
import "./betterOfficeTheme.css";
import { observeDocxCommentLayout } from "./docxCommentLayout";
import { OFFICE_EDIT_SECTION_TITLE, type OfficeStagedEditRequest } from "./officeEditRequest.logic";
import { OfficeEditQueueDock } from "./OfficeEditQueueDock";
import { OFFICE_EDIT_BAR_EDGE_INSET } from "./officeSelectionAnchor.logic";
import { OfficeSelectionEditBar } from "./OfficeSelectionEditBar";

describe("BetterOffice style isolation", () => {
  it("keeps docx EditorToolbar behind a z-50 host dialog", async () => {
    await using _screen = await render(
      <>
        <div
          data-bo-editor="docx"
          className="flex h-dvh w-full min-h-0 flex-1 flex-col justify-center overflow-hidden"
        >
          <DocxCommandProvider commands={null}>
            <EditorToolbar>
              <div className="h-12 w-full">Formatting controls</div>
            </EditorToolbar>
          </DocxCommandProvider>
        </div>
        <Dialog defaultOpen>
          <DialogPopup bottomStickOnMobile={false} className="h-96 w-full max-w-none">
            <DialogTitle>Settings</DialogTitle>
          </DialogPopup>
        </Dialog>
      </>,
      // Pure CSS stacking-context check; no route navigation is exercised.
      { router: false },
    );

    const toolbar = page.getByTestId("editor-toolbar").element();
    const dialog = page.getByRole("dialog").element();
    await expect.element(page.getByTestId("editor-toolbar")).toBeVisible();
    await expect.element(page.getByRole("dialog")).toBeVisible();

    // Confirm upstream EditorToolbar still carries its high inline z-index (> z-50).
    expect(Number(getComputedStyle(toolbar).zIndex)).toBeGreaterThan(50);

    const toolbarRect = toolbar.getBoundingClientRect();
    const hit = document.elementFromPoint(
      toolbarRect.left + toolbarRect.width / 2,
      toolbarRect.top + toolbarRect.height / 2,
    );

    expect(hit).not.toBeNull();
    expect(toolbar.contains(hit)).toBe(false);
    expect(dialog.contains(hit)).toBe(true);
  });

  it("does not leak dark-mode black caret or selection overrides onto host contenteditable editors", async () => {
    const previousDark = document.documentElement.classList.contains("dark");
    document.documentElement.classList.add("dark");
    using _restoreDark = {
      [Symbol.dispose]: () => {
        document.documentElement.classList.toggle("dark", previousDark);
      },
    };

    await using screen = await render(
      <>
        <div
          data-testid="host-composer"
          className="text-foreground"
          contentEditable
          suppressContentEditableWarning
        >
          Host composer text
        </div>
        <div data-bo-editor="docx">
          {/* oxlint-disable-next-line shadcn/no-unknown-classes -- @betteroffice/docx-react root classes */}
          <div className="oox-root docx-editor">
            <div data-testid="docx-editable" contentEditable suppressContentEditableWarning>
              Word page text
            </div>
          </div>
        </div>
      </>,
      // Pure CSS isolation check; no route navigation is exercised.
      { router: false },
    );

    const hostEditor = screen.getByTestId("host-composer").element();
    const docxEditor = screen.getByTestId("docx-editable").element();
    const hostStyle = getComputedStyle(hostEditor);
    const hostSelectionStyle = getComputedStyle(hostEditor, "::selection");
    const docxStyle = getComputedStyle(docxEditor);
    const docxSelectionStyle = getComputedStyle(docxEditor, "::selection");

    expect(hostStyle.caretColor).toBe(hostStyle.color);
    expect(hostStyle.caretColor).not.toBe("rgb(0, 0, 0)");
    expect(hostSelectionStyle.backgroundColor).not.toBe("rgba(26, 115, 232, 0.3)");

    expect(docxStyle.caretColor).toBe("rgb(0, 0, 0)");
    expect(docxSelectionStyle.backgroundColor).toBe("rgba(26, 115, 232, 0.3)");
  });

  it("bridges T3 host theme colors into .oox-root without being shadowed by BetterOffice HSL tokens", async () => {
    const previousDark = document.documentElement.classList.contains("dark");
    document.documentElement.classList.add("dark");
    using _restoreDark = {
      [Symbol.dispose]: () => {
        document.documentElement.classList.toggle("dark", previousDark);
      },
    };

    await using screen = await render(
      <div data-bo-editor="docx">
        {/* oxlint-disable-next-line shadcn/no-unknown-classes -- @betteroffice/docx-react root class */}
        <div className="oox-root" data-testid="oox-root">
          <div
            data-testid="doc-surface-probe"
            style={{
              backgroundColor: "var(--doc-surface)",
              color: "var(--doc-text)",
              borderColor: "var(--doc-border)",
            }}
          />
          <div data-testid="editor-toolbar" />
        </div>
      </div>,
      // Pure CSS variable resolution check; no route navigation is exercised.
      { router: false },
    );

    const probe = screen.getByTestId("doc-surface-probe").element();
    const toolbar = screen.getByTestId("editor-toolbar").element();
    const rootStyle = getComputedStyle(document.documentElement);
    const probeStyle = getComputedStyle(probe);
    const toolbarStyle = getComputedStyle(toolbar);

    // T3 dark --background is #171717 -> rgb(23, 23, 23); if shadowed by .oox-root's
    // bare HSL triplet ("0 0% 100%"), backgroundColor becomes invalid/transparent (rgba(0, 0, 0, 0)).
    expect(probeStyle.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    expect(probeStyle.backgroundColor).toBe(
      getComputedStyle(document.body).backgroundColor || "rgb(23, 23, 23)",
    );
    expect(rootStyle.getPropertyValue("--background").trim()).not.toBe("");
    expect(toolbarStyle.borderBottomColor).not.toBe("rgba(0, 0, 0, 0)");
  });

  it("keeps the DOCX comment composer and trigger button inside narrow split panes and docks them cleanly when wide", async () => {
    function MockDocxCommentSurface(props: { readonly width: number; readonly dark?: boolean }) {
      const hostRef = useRef<HTMLDivElement>(null);

      useEffect(() => {
        const host = hostRef.current;
        if (!host) return;
        return observeDocxCommentLayout(host);
      }, []);

      return (
        /* oxlint-disable shadcn/no-unknown-classes -- BetterOffice upstream DOM classes mirrored for theme/layout tests */
        <div
          ref={hostRef}
          data-testid="docx-host"
          data-bo-editor="docx"
          style={{ width: props.width, height: 600, overflow: "hidden", display: "flex" }}
        >
          <div
            className={props.dark ? "oox-root docx-editor dark" : "oox-root docx-editor"}
            style={{ position: "relative", display: "flex", flex: 1, minWidth: 0, minHeight: 0 }}
          >
            <div
              data-testid="docx-scroll"
              className="docx-editor__scroll-container"
              style={{
                flex: 1,
                minWidth: 0,
                minHeight: 0,
                overflowX: "auto",
                overflowY: "auto",
                position: "relative",
              }}
            >
              {/* Mirrors upstream PeerlessDocxEditor's inflated minWidth (1092px) and paddingRight (256px). */}
              <div
                style={{
                  display: "flex",
                  flex: 1,
                  minHeight: 0,
                  position: "relative",
                  minWidth: 1092,
                }}
              >
                <div style={{ position: "relative", flex: 1, minWidth: 0 }}>
                  <div
                    data-testid="paged-area"
                    style={{
                      position: "relative",
                      paddingTop: 48,
                      paddingBottom: 48,
                      paddingRight: 256,
                    }}
                  >
                    <button
                      type="button"
                      data-testid="add-comment-trigger"
                      aria-label="Add comment"
                      style={{
                        position: "absolute",
                        top: 120,
                        left: 900,
                        transform: "translate(-50%, -50%)",
                        width: 28,
                        height: 28,
                      }}
                    >
                      +
                    </button>
                    <aside
                      data-testid="comment-sidebar"
                      className="docx-unified-sidebar"
                      style={{
                        position: "absolute",
                        top: 0,
                        left: "calc(50% - 128px + 318px)",
                        width: 340,
                        fontFamily: "'Google Sans', Roboto, Arial, sans-serif",
                      }}
                    >
                      <div style={{ position: "relative" }}>
                        <div style={{ position: "absolute", top: 120, left: 0, right: 0 }}>
                          <div
                            data-testid="comment-composer"
                            className="docx-comment-composer docx-review-card"
                            data-active="true"
                          >
                            <div className="docx-review-composer" data-active="true">
                              <textarea
                                data-testid="comment-textarea"
                                className="docx-review-input"
                                placeholder="Add comment"
                              />
                              <div className="docx-review-composer__actions">
                                <button type="button" className="docx-review-button">
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  data-testid="comment-submit"
                                  className="docx-review-button docx-review-button--primary"
                                >
                                  Comment
                                </button>
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    </aside>
                    <div className="docx-review-layer" />
                    <div data-docx-worker-editor="true">
                      <div
                        data-testid="page-wrapper"
                        style={{
                          position: "relative",
                          width: 612,
                          height: 792,
                          marginLeft: "auto",
                          marginRight: "auto",
                        }}
                      >
                        <div data-docx-pages-host="true" style={{ width: 612, height: 792 }} />
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
            <button
              type="button"
              className="docx-outline-toggle"
              aria-label="Outline"
              style={{ position: "absolute", left: 12, top: 48, width: 36, height: 36 }}
            />
          </div>
        </div>
        /* oxlint-enable shadcn/no-unknown-classes */
      );
    }

    await using screen = await render(
      <MockDocxCommentSurface width={780} />,
      // Pure CSS layout containment check; no route navigation is exercised.
      { router: false },
    );

    const host = screen.getByTestId("docx-host").element();
    const scroll = screen.getByTestId("docx-scroll").element();
    const pagedArea = screen.getByTestId("paged-area").element();
    const composer = screen.getByTestId("comment-composer").element();
    const trigger = screen.getByTestId("add-comment-trigger").element();

    await vi.waitFor(() => {
      expect(host.getAttribute("data-bo-sidebar-floating")).toBe("true");
      const scrollRect = scroll.getBoundingClientRect();
      // Account for `scrollbar-gutter: stable both-edges` on `.docx-editor__scroll-container`.
      const visibleLeft = pagedArea.getBoundingClientRect().left + scroll.scrollLeft;
      const visibleRight = visibleLeft + scroll.clientWidth;
      const composerRect = composer.getBoundingClientRect();
      const triggerRect = trigger.getBoundingClientRect();
      expect(composerRect.left).toBeGreaterThanOrEqual(visibleLeft + 10);
      expect(composerRect.right).toBeLessThanOrEqual(visibleRight - 10);
      expect(composerRect.right).toBeLessThanOrEqual(scrollRect.right - 10);
      expect(triggerRect.left).toBeGreaterThanOrEqual(visibleLeft + 10);
      expect(triggerRect.right).toBeLessThanOrEqual(visibleRight - 10);
      expect(scroll.scrollWidth).toBeLessThanOrEqual(scroll.clientWidth + 1);
    });

    await screen.rerender(<MockDocxCommentSurface width={1120} />);

    await vi.waitFor(() => {
      expect(host.getAttribute("data-bo-sidebar-floating")).toBe("false");
      const scrollRect = scroll.getBoundingClientRect();
      const visibleLeft = pagedArea.getBoundingClientRect().left + scroll.scrollLeft;
      const visibleRight = visibleLeft + scroll.clientWidth;
      const pageRect = screen.getByTestId("page-wrapper").element().getBoundingClientRect();
      const composerRect = composer.getBoundingClientRect();
      expect(composerRect.left).toBeGreaterThanOrEqual(pageRect.right);
      expect(composerRect.right).toBeLessThanOrEqual(visibleRight - 10);
      expect(composerRect.right).toBeLessThanOrEqual(scrollRect.right - 10);
      expect(scroll.scrollWidth).toBeLessThanOrEqual(scroll.clientWidth + 1);
    });
  });

  it("styles the DOCX comment composer with native T3 tokens instead of BetterOffice Google-blue defaults in light and dark themes", async () => {
    const previousDark = document.documentElement.classList.contains("dark");
    document.documentElement.classList.remove("dark");
    using _restoreDark = {
      [Symbol.dispose]: () => {
        document.documentElement.classList.toggle("dark", previousDark);
      },
    };

    const renderComposer = (dark: boolean) => (
      /* oxlint-disable shadcn/no-unknown-classes -- BetterOffice upstream DOM classes mirrored for theme tests */
      <div data-bo-editor="docx">
        <div className={dark ? "oox-root docx-editor dark" : "oox-root docx-editor"}>
          <aside className="docx-unified-sidebar">
            <div
              data-testid="composer-card"
              className="docx-comment-composer docx-review-card"
              data-active="true"
            >
              <div className="docx-review-composer" data-active="true">
                <textarea
                  data-testid="composer-input"
                  className="docx-review-input"
                  placeholder="Add comment"
                />
                <div className="docx-review-composer__actions">
                  <button
                    type="button"
                    data-testid="composer-submit"
                    className="docx-review-button docx-review-button--primary"
                  >
                    Comment
                  </button>
                </div>
              </div>
            </div>
          </aside>
        </div>
      </div>
      /* oxlint-enable shadcn/no-unknown-classes */
    );

    await using screen = await render(
      renderComposer(false),
      // Pure CSS theme-token assertion; no route navigation is exercised.
      { router: false },
    );

    const card = screen.getByTestId("composer-card").element();
    const input = screen.getByTestId("composer-input").element() as HTMLTextAreaElement;
    const submit = screen.getByTestId("composer-submit").element();
    input.focus();

    const isNeutralColor = (cssColor: string) =>
      /^rgba?\((\d+), \1, \1(?:, [\d.]+)?\)$/.test(cssColor) ||
      /^color\(srgb ([\d.]+) \1 \1(?: \/ [\d.]+)?\)$/.test(cssColor);

    // Light mode: neutral #171717 primary button and neutral focus border, never Google blue (#1a73e8 / #0b57d0).
    await vi.waitFor(() => {
      const lightSubmit = getComputedStyle(submit);
      const lightInput = getComputedStyle(input);
      const lightCard = getComputedStyle(card);
      expect(lightSubmit.backgroundColor).toBe("rgb(23, 23, 23)");
      expect(lightSubmit.color).toBe("rgb(255, 255, 255)");
      expect(lightInput.borderTopColor).not.toBe("rgb(220, 220, 220)");
      expect(lightInput.borderTopColor).not.toBe("rgb(26, 115, 232)");
      expect(isNeutralColor(lightInput.borderTopColor)).toBe(true);
      expect(lightCard.fontFamily).not.toContain("Google Sans");
    });

    document.documentElement.classList.add("dark");
    await screen.rerender(renderComposer(true));
    const darkInput = screen.getByTestId("composer-input").element() as HTMLTextAreaElement;
    const darkSubmit = screen.getByTestId("composer-submit").element();
    darkInput.focus();

    // Dark mode: neutral #f5f5f5 primary button with #171717 ink and neutral focus border, never #4e9dff Google blue.
    await vi.waitFor(() => {
      expect(getComputedStyle(darkSubmit).backgroundColor).toBe("rgb(245, 245, 245)");
      expect(getComputedStyle(darkSubmit).color).toBe("rgb(23, 23, 23)");
      expect(getComputedStyle(darkInput).borderTopColor).not.toBe("rgb(78, 157, 255)");
      expect(isNeutralColor(getComputedStyle(darkInput).borderTopColor)).toBe(true);
    });
  });

  it("hides BetterOffice's right-margin add-comment trigger when data-bo-ai-edit is active while keeping existing comment cards visible", async () => {
    await using screen = await render(
      /* oxlint-disable shadcn/no-unknown-classes -- BetterOffice upstream DOM classes mirrored for theme tests */
      <div data-bo-editor="docx" data-bo-ai-edit="true">
        <div className="oox-root docx-editor">
          <div className="docx-editor__scroll-container">
            <div>
              <div>
                <button type="button" data-testid="bo-add-comment-trigger">
                  +
                </button>
                <aside className="docx-unified-sidebar">
                  <div data-testid="existing-comment-card" className="docx-review-card">
                    Existing comment
                  </div>
                </aside>
                <div className="docx-review-layer" />
              </div>
            </div>
          </div>
        </div>
      </div>,
      /* oxlint-enable shadcn/no-unknown-classes */
      // Pure CSS visibility assertion; no route navigation is exercised.
      { router: false },
    );

    const trigger = screen.getByTestId("bo-add-comment-trigger").element();
    const card = screen.getByTestId("existing-comment-card").element();
    expect(getComputedStyle(trigger).display).toBe("none");
    expect(getComputedStyle(card).display).not.toBe("none");
  });

  it("promotes the scaled DOCX pages host with will-change: transform to prevent caret-blink canvas blur without leaking outside docx editors", async () => {
    await using screen = await render(
      /* oxlint-disable shadcn/no-unknown-classes -- BetterOffice upstream DOM classes mirrored for theme tests */
      <>
        <div data-bo-editor="docx">
          <div className="oox-root docx-editor">
            <div
              data-testid="docx-pages-host"
              data-docx-pages-host="true"
              style={{ transform: "scale(0.75)", transformOrigin: "top left" }}
            />
          </div>
        </div>
        <div data-testid="outside-pages-host" data-docx-pages-host="true" />
      </>,
      /* oxlint-enable shadcn/no-unknown-classes */
      // Pure CSS compositor-hint assertion; no route navigation is exercised.
      { router: false },
    );

    const docxPagesHost = screen.getByTestId("docx-pages-host").element();
    const outsidePagesHost = screen.getByTestId("outside-pages-host").element();
    expect(getComputedStyle(docxPagesHost).willChange).toBe("transform");
    expect(getComputedStyle(outsidePagesHost).willChange).toBe("auto");
  });
});

describe("OfficeSelectionEditBar", () => {
  it("expands above the selection, respects IME composition, submits instructions, and clamps inside narrow viewports", async () => {
    const onSubmit = vi.fn();
    const onDismiss = vi.fn();

    await using screen = await render(
      <div
        data-testid="office-stage"
        className="relative"
        style={{ width: 420, height: 320, overflow: "hidden" }}
      >
        <div data-testid="outside-surface" style={{ width: 40, height: 40 }} />
        <OfficeSelectionEditBar
          selectionRect={{ left: 260, top: 140, width: 120, height: 24 }}
          viewportRect={{ left: 0, top: 0, width: 420, height: 320 }}
          onSubmit={onSubmit}
          onDismiss={onDismiss}
        />
      </div>,
      // Isolated floating control test; no route navigation is exercised.
      { router: false },
    );

    const bar = screen.getByTestId("office-selection-edit-bar").element();
    const stage = screen.getByTestId("office-stage").element();
    const trigger = screen.getByTestId("office-selection-edit-trigger");
    await expect.element(trigger).toBeVisible();
    expect(bar.getAttribute("data-placement")).toBe("above");

    await userEvent.click(trigger);

    const input = screen.getByTestId("office-selection-edit-input");
    const submit = screen.getByTestId("office-selection-edit-submit");
    await expect.element(input).toBeVisible();
    await expect.element(submit).toBeDisabled();

    // Expanded input must remain strictly inside the 420px stage without right-edge overflow.
    const stageRect = stage.getBoundingClientRect();
    const barRect = bar.getBoundingClientRect();
    expect(barRect.left).toBeGreaterThanOrEqual(stageRect.left + OFFICE_EDIT_BAR_EDGE_INSET - 1);
    expect(barRect.right).toBeLessThanOrEqual(stageRect.right - OFFICE_EDIT_BAR_EDGE_INSET + 1);
    expect(barRect.bottom).toBeLessThanOrEqual(stageRect.top + 140);

    // IME Escape must not dismiss the input prematurely.
    const inputEl = input.element() as HTMLInputElement;
    inputEl.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        keyCode: 229,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(onDismiss).not.toHaveBeenCalled();

    await userEvent.type(input, "Make the heading more concise{Enter}");
    expect(onSubmit).toHaveBeenCalledWith("Make the heading more concise", {
      sendImmediately: false,
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("supports Cmd/Ctrl+Enter to send immediately while Enter stages by default", async () => {
    const onSubmit = vi.fn();
    const onDismiss = vi.fn();

    await using screen = await render(
      <div className="relative" style={{ width: 520, height: 320 }}>
        <OfficeSelectionEditBar
          selectionRect={{ left: 120, top: 140, width: 160, height: 24 }}
          viewportRect={{ left: 0, top: 0, width: 520, height: 320 }}
          defaultExpanded
          onSubmit={onSubmit}
          onDismiss={onDismiss}
        />
      </div>,
      // Isolated floating control test; no route navigation is exercised.
      { router: false },
    );

    const input = screen.getByTestId("office-selection-edit-input");
    await userEvent.type(input, "Rename title only");
    (input.element() as HTMLInputElement).dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(onSubmit).toHaveBeenCalledWith("Rename title only", { sendImmediately: true });
    await vi.waitFor(() => {
      expect(onDismiss).toHaveBeenCalledTimes(1);
    });
  });

  it("dismisses cleanly on Escape and outside pointer press", async () => {
    const onDismiss = vi.fn();

    await using screen = await render(
      <div className="relative" style={{ width: 520, height: 320 }}>
        <button type="button" data-testid="outside-target">
          Outside
        </button>
        <OfficeSelectionEditBar
          selectionRect={{ left: 100, top: 140, width: 160, height: 24 }}
          viewportRect={{ left: 0, top: 0, width: 520, height: 320 }}
          defaultExpanded
          onSubmit={vi.fn()}
          onDismiss={onDismiss}
        />
      </div>,
      // Isolated floating control test; no route navigation is exercised.
      { router: false },
    );

    const input = screen.getByTestId("office-selection-edit-input");
    await expect.element(input).toBeVisible();
    await userEvent.type(input, "{Escape}");
    expect(onDismiss).toHaveBeenCalledTimes(1);

    await screen.rerender(
      <div className="relative" style={{ width: 520, height: 320 }}>
        <button type="button" data-testid="outside-target">
          Outside
        </button>
        <OfficeSelectionEditBar
          key="reopened"
          selectionRect={{ left: 100, top: 140, width: 160, height: 24 }}
          viewportRect={{ left: 0, top: 0, width: 520, height: 320 }}
          defaultExpanded
          onSubmit={vi.fn()}
          onDismiss={onDismiss}
        />
      </div>,
    );

    await expect.element(screen.getByTestId("office-selection-edit-input")).toBeVisible();
    await userEvent.click(screen.getByTestId("outside-target"));
    expect(onDismiss).toHaveBeenCalledTimes(2);
  });
});

describe("OfficeEditQueueDock", () => {
  it("toggles the stacked review popover, steps through items, edits inline, and dispatches remove/cancel/send", async () => {
    const items: ReadonlyArray<OfficeStagedEditRequest> = [
      {
        id: "docx-1",
        kind: "docx",
        filePath: "reports/proposal.docx",
        fileName: "proposal.docx",
        sectionTitle: OFFICE_EDIT_SECTION_TITLE.docx,
        locationBadge: "Page 1 · Body",
        rangeLabel: "Page 1 · Body",
        excerptPreview: "复旦大学",
        instruction: "请改为孵蛋大学",
        groundingContext:
          "Target paragraph (selected span marked with «...»): «复旦大学»研究生学位论文开题报告记录表",
        startIndex: 0,
        endIndex: 4,
        anchor: { kind: "docx", page: 1, story: "body", paraId: "p-1", fragmentRects: [] },
      },
      {
        id: "docx-2",
        kind: "docx",
        filePath: "reports/proposal.docx",
        fileName: "proposal.docx",
        sectionTitle: OFFICE_EDIT_SECTION_TITLE.docx,
        locationBadge: "Page 3 · Body",
        rangeLabel: "Page 3 · Body",
        excerptPreview: "1.选题有关的国内外研究综述",
        instruction: "请适当精简",
        groundingContext: "Target paragraph: «1.选题有关的国内外研究综述»",
        startIndex: 0,
        endIndex: 13,
        anchor: { kind: "docx", page: 3, story: "body", paraId: "p-2", fragmentRects: [] },
      },
    ];

    const onListOpenChange = vi.fn();
    const onFocusItem = vi.fn();
    const onUpdateInstruction = vi.fn();
    const onRemoveItem = vi.fn();
    const onCancelAll = vi.fn();
    const onSendAll = vi.fn();

    const renderDock = (listOpen: boolean, activeItemId: string | null) => (
      <div className="relative" style={{ width: 640, height: 420 }}>
        <OfficeEditQueueDock
          items={items}
          activeItemId={activeItemId}
          listOpen={listOpen}
          onListOpenChange={onListOpenChange}
          onFocusItem={onFocusItem}
          onUpdateInstruction={onUpdateInstruction}
          onRemoveItem={onRemoveItem}
          onCancelAll={onCancelAll}
          onSendAll={onSendAll}
        />
      </div>
    );

    await using screen = await render(
      renderDock(false, "docx-1"),
      // Isolated floating dock test; no route navigation is exercised.
      { router: false },
    );

    await expect.element(screen.getByTestId("office-edit-queue-toggle")).toBeVisible();
    expect(screen.getByTestId("office-edit-queue-toggle").element().textContent).toContain(
      "2 change requests",
    );

    await userEvent.click(screen.getByTestId("office-edit-queue-next"));
    expect(onFocusItem).toHaveBeenCalledWith(items[1]);

    await userEvent.click(screen.getByTestId("office-edit-queue-toggle"));
    expect(onListOpenChange).toHaveBeenCalledWith(true);

    await screen.rerender(renderDock(true, "docx-2"));
    await expect.element(screen.getByTestId("office-edit-queue-popover")).toBeVisible();

    const editButtons = screen.getByTestId("office-edit-queue-item-edit").elements();
    expect(editButtons).toHaveLength(2);
    await userEvent.click(editButtons[0]!);

    const editInput = screen.getByTestId("office-edit-queue-item-input");
    await expect.element(editInput).toBeVisible();
    // IME Enter must not prematurely commit the edit.
    (editInput.element() as HTMLInputElement).dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        keyCode: 229,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(onUpdateInstruction).not.toHaveBeenCalled();

    await userEvent.clear(editInput);
    await userEvent.type(editInput, "仅将标题中的复旦大学改为孵蛋大学{Enter}");
    expect(onUpdateInstruction).toHaveBeenCalledWith("docx-1", "仅将标题中的复旦大学改为孵蛋大学");

    const removeButtons = screen.getByTestId("office-edit-queue-item-remove").elements();
    await userEvent.click(removeButtons[1]!);
    expect(onRemoveItem).toHaveBeenCalledWith("docx-2");

    await userEvent.click(screen.getByTestId("office-edit-queue-cancel"));
    expect(onCancelAll).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByTestId("office-edit-queue-send"));
    expect(onSendAll).toHaveBeenCalledTimes(1);
  });
});
