import "@betteroffice/docx-react/styles.css";
import {
  DocxCommandProvider,
  EditorToolbar,
  type DocxCommandDescriptor,
  type DocxCommandId,
  type DocxCommandState,
  type DocxCommandStore,
} from "@betteroffice/docx-react";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { render } from "../../../../test/render";
import { Dialog, DialogPopup, DialogTitle } from "../../ui/dialog";
import "./betterOfficeTheme.css";
import { observeDocxCommentLayout } from "./docxCommentLayout";
import { DOCX_DEFAULT_LEFT_CLEARANCE } from "./docxCommentLayout.logic";
import { observeDocxFitWidth } from "./docxFitWidth";
import { DocxFitZoomControl, type DocxZoomMode } from "./DocxFormattingToolbar";
import type { DocxOutlineHeading } from "./docxOutline.logic";
import { DocxOutlinePanel } from "./DocxOutlinePanel";
import { DocxSelectionToolbar } from "./DocxSelectionToolbar";
import { computeDocxFitWidthZoom } from "./docxZoom.logic";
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
      // Layout custom properties must live on concrete target elements, never inherited on host.
      expect(host.style.getPropertyValue("--bo-doc-min-width")).toBe("");
      expect(host.style.getPropertyValue("--bo-sidebar-left")).toBe("");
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

  it("renders a crisp 1px blue DOCX caret on white paper in both light and dark themes without altering selection highlights", async () => {
    const previousDark = document.documentElement.classList.contains("dark");
    document.documentElement.classList.add("dark");
    using _restoreDark = {
      [Symbol.dispose]: () => {
        document.documentElement.classList.toggle("dark", previousDark);
      },
    };

    const renderCaret = (dark: boolean) => (
      /* oxlint-disable shadcn/no-unknown-classes -- BetterOffice upstream DOM classes mirrored for theme tests */
      <div data-bo-editor="docx">
        <div className={dark ? "oox-root docx-editor dark" : "oox-root docx-editor"}>
          <div data-docx-pages-host="true">
            <div
              data-testid="docx-selection-rect"
              aria-hidden="true"
              style={{
                position: "absolute",
                left: 20,
                top: 20,
                width: 120,
                height: 18,
                background: "rgba(59, 130, 246, 0.25)",
                pointerEvents: "none",
              }}
            />
            <div
              data-testid="docx-worker-caret"
              aria-hidden="true"
              style={{
                position: "absolute",
                left: 140,
                top: 20,
                width: 1,
                height: 18,
                background: "currentColor",
                opacity: 1,
                pointerEvents: "none",
              }}
            />
          </div>
          <div
            data-testid="part-caret"
            aria-hidden="true"
            style={{ position: "absolute", width: 2, height: 16, background: "#4285f4" }}
          />
        </div>
      </div>
      /* oxlint-enable shadcn/no-unknown-classes */
    );

    await using screen = await render(
      renderCaret(true),
      // Pure CSS caret color/width check; no route navigation is exercised.
      { router: false },
    );

    const darkCaret = screen.getByTestId("docx-worker-caret").element();
    const darkSelection = screen.getByTestId("docx-selection-rect").element();
    const darkPartCaret = screen.getByTestId("part-caret").element();
    expect(getComputedStyle(darkCaret).backgroundColor).toBe("rgb(37, 99, 235)");
    expect(getComputedStyle(darkCaret).width).toBe("1px");
    expect(getComputedStyle(darkPartCaret).backgroundColor).toBe("rgb(37, 99, 235)");
    expect(getComputedStyle(darkPartCaret).width).toBe("1px");
    expect(getComputedStyle(darkSelection).backgroundColor).toBe("rgba(59, 130, 246, 0.25)");

    document.documentElement.classList.remove("dark");
    await screen.rerender(renderCaret(false));
    const lightCaret = screen.getByTestId("docx-worker-caret").element();
    expect(getComputedStyle(lightCaret).backgroundColor).toBe("rgb(37, 99, 235)");
    expect(getComputedStyle(lightCaret).width).toBe("1px");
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
    await vi.waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith("Rename title only", { sendImmediately: true });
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

describe("DOCX fit-width zoom", () => {
  it("fits zoom to viewport width on mount and resize, pauses on manual zoom, and re-engages via Fit width", async () => {
    function createMockZoomCommandStore(initialZoom: number) {
      let zoom = initialZoom;
      const listeners = new Set<() => void>();
      const notify = () => {
        for (const listener of listeners) listener();
      };
      const setZoom = (next: number) => {
        if (Math.abs(zoom - next) < 0.0001) return;
        zoom = next;
        notify();
      };
      let cachedZoom = Number.NaN;
      let cachedState: DocxCommandState<"zoom"> | null = null;
      const descriptor: DocxCommandDescriptor<"zoom"> = {
        id: "zoom",
        labelKey: "formattingBar.groups.zoom",
        mutatesDocument: false,
        shortcuts: [],
      };
      const store = {
        getDescriptor: (id: DocxCommandId) => (id === "zoom" ? descriptor : null),
        getState: (id: DocxCommandId) => {
          if (id !== "zoom") {
            return { enabled: false, active: false };
          }
          if (!cachedState || cachedZoom !== zoom) {
            cachedZoom = zoom;
            cachedState = {
              enabled: true,
              value: zoom,
            };
          }
          return cachedState;
        },
        subscribe: (listener: () => void) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        execute: async (id: DocxCommandId, args: unknown) => {
          if (id === "zoom" && args && typeof args === "object" && "scale" in args) {
            setZoom(Number((args as { scale: number }).scale));
            return { ok: true as const, status: "executed" as const };
          }
          return {
            ok: false as const,
            failure: { code: "unsupported-command" as const, message: "unsupported" },
          };
        },
      } as unknown as DocxCommandStore;

      return { store, getZoom: () => zoom, setZoom };
    }

    const commandStore = createMockZoomCommandStore(1);

    function MockFitWidthDocxHost(props: { readonly width: number; readonly pageWidth: number }) {
      const hostRef = useRef<HTMLDivElement>(null);
      const [zoomMode, setZoomMode] = useState<DocxZoomMode>("fit");
      const zoom = useSyncExternalStore(
        commandStore.store.subscribe,
        commandStore.getZoom,
        commandStore.getZoom,
      );

      useLayoutEffect(() => {
        if (zoomMode !== "fit") return;
        const host = hostRef.current;
        if (!host) return;
        return observeDocxFitWidth(host, {
          getZoom: commandStore.getZoom,
          applyZoom: (next) => {
            commandStore.setZoom(next);
            return true;
          },
          sideClearance: DOCX_DEFAULT_LEFT_CLEARANCE,
          resetHorizontalScroll: true,
        });
      }, [zoomMode]);

      return (
        <div
          ref={hostRef}
          data-bo-editor="docx"
          style={{ width: props.width, height: 320, display: "flex", flexDirection: "column" }}
        >
          <DocxCommandProvider commands={commandStore.store}>
            {/* oxlint-disable-next-line shadcn/no-unknown-classes -- @betteroffice/docx-react root classes */}
            <div className="oox-root docx-editor flex min-h-0 flex-1 flex-col">
              <EditorToolbar>
                {/* oxlint-disable-next-line shadcn/no-unknown-classes -- @betteroffice/docx-react toolbar rail class */}
                <div className="oox-toolbar-rail flex items-center">
                  <DocxFitZoomControl
                    zoomMode={zoomMode}
                    onSelectFitWidth={() => setZoomMode("fit")}
                    onSelectManualZoom={() => setZoomMode("manual")}
                  />
                </div>
              </EditorToolbar>
              {/* oxlint-disable-next-line shadcn/no-unknown-classes -- @betteroffice/docx-react viewport class */}
              <div className="docx-editor__viewport flex min-h-0 flex-1 flex-col">
                <div
                  /* oxlint-disable-next-line shadcn/no-unknown-classes -- @betteroffice/docx-react scroll container class */
                  className="docx-editor__scroll-container flex-1 overflow-auto"
                  data-testid="fit-scroll"
                >
                  <div
                    style={{
                      minWidth: props.pageWidth * zoom + DOCX_DEFAULT_LEFT_CLEARANCE * 2,
                    }}
                  >
                    <div style={{ position: "relative", flex: 1, minWidth: 0 }}>
                      <div
                        data-testid="fit-paged-area"
                        style={{ position: "relative", paddingTop: 48, paddingBottom: 48 }}
                      >
                        <div
                          style={{
                            width: props.pageWidth * zoom,
                            height: 180,
                            marginLeft: "auto",
                            marginRight: "auto",
                          }}
                        >
                          <div
                            data-docx-pages-host="true"
                            style={{
                              width: props.pageWidth,
                              height: 180,
                              transform: `scale(${zoom})`,
                              transformOrigin: "top left",
                            }}
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </DocxCommandProvider>
        </div>
      );
    }

    await using screen = await render(
      <MockFitWidthDocxHost width={820} pageWidth={794} />,
      // Isolated DOCX fit-width layout and zoom menu test; no route navigation is exercised.
      { router: false },
    );

    const trigger = screen.container.querySelector<HTMLButtonElement>(
      '[data-bo-zoom-trigger="true"]',
    )!;
    const scrollEl = screen.getByTestId("fit-scroll").element() as HTMLElement;
    const pagedAreaEl = screen.getByTestId("fit-paged-area").element() as HTMLElement;
    expect(trigger).not.toBeNull();
    expect(getComputedStyle(scrollEl).scrollbarGutter).toBe("auto");
    expect(getComputedStyle(pagedAreaEl).paddingTop).toBe("16px");
    expect(getComputedStyle(pagedAreaEl).paddingBottom).toBe("16px");

    const initialExpectedZoom = computeDocxFitWidthZoom({
      viewportWidth: scrollEl.clientWidth,
      pageWidth: 794,
    });
    expect(initialExpectedZoom).not.toBeNull();
    await vi.waitFor(() => {
      expect(commandStore.getZoom()).toBe(initialExpectedZoom);
      expect(scrollEl.scrollWidth).toBeLessThanOrEqual(scrollEl.clientWidth);
    });
    expect(trigger.dataset.zoomMode).toBe("fit");
    expect(trigger.textContent).toContain("Fit width");

    // Widening the container continuously updates fit-width zoom with no horizontal overflow.
    await screen.rerender(<MockFitWidthDocxHost width={1020} pageWidth={794} />);
    let widenedExpectedZoom = 0;
    await vi.waitFor(() => {
      widenedExpectedZoom = computeDocxFitWidthZoom({
        viewportWidth: scrollEl.clientWidth,
        pageWidth: 794,
      })!;
      expect(widenedExpectedZoom).toBeGreaterThan(initialExpectedZoom!);
      expect(commandStore.getZoom()).toBe(widenedExpectedZoom);
      expect(scrollEl.scrollWidth).toBeLessThanOrEqual(scrollEl.clientWidth);
    });

    // Clicking Zoom in switches to manual mode in 5% increments.
    const steppedInZoom = Math.round((widenedExpectedZoom + 0.05) * 100) / 100;
    await userEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    await vi.waitFor(() => {
      expect(commandStore.getZoom()).toBe(steppedInZoom);
    });
    expect(trigger.dataset.zoomMode).toBe("manual");
    expect(trigger.textContent).toContain(`${Math.round(steppedInZoom * 100)}%`);

    // Clicking Zoom out steps back down by 5%.
    await userEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    await vi.waitFor(() => {
      expect(commandStore.getZoom()).toBe(widenedExpectedZoom);
    });
    expect(trigger.dataset.zoomMode).toBe("manual");
    expect(trigger.textContent).toContain(`${Math.round(widenedExpectedZoom * 100)}%`);

    // Picking a preset from the dropdown updates manual zoom (100%)
    await userEvent.click(trigger);
    await userEvent.click(page.getByRole("menuitemradio", { name: "100%" }));
    await vi.waitFor(() => {
      expect(commandStore.getZoom()).toBe(1);
    });
    expect(trigger.dataset.zoomMode).toBe("manual");
    expect(trigger.textContent).toContain("100%");

    // Resizing while in manual mode must not override the user's chosen zoom
    await screen.rerender(<MockFitWidthDocxHost width={620} pageWidth={794} />);
    await vi.waitFor(() => {
      expect(scrollEl.clientWidth).toBeLessThan(630);
    });
    expect(commandStore.getZoom()).toBe(1);
    scrollEl.scrollLeft = 80;

    // Selecting Fit width from the dropdown re-engages auto-fit, clears horizontal overflow, and resets scrollLeft.
    await userEvent.click(trigger);
    await userEvent.click(page.getByRole("menuitemradio", { name: /Fit width/ }));
    await vi.waitFor(() => {
      const narrowedExpectedZoom = computeDocxFitWidthZoom({
        viewportWidth: scrollEl.clientWidth,
        pageWidth: 794,
      });
      expect(narrowedExpectedZoom).toBeLessThan(initialExpectedZoom!);
      expect(commandStore.getZoom()).toBe(narrowedExpectedZoom);
      expect(scrollEl.scrollWidth).toBeLessThanOrEqual(scrollEl.clientWidth);
      expect(scrollEl.scrollLeft).toBe(0);
    });
    expect(trigger.dataset.zoomMode).toBe("fit");
    expect(trigger.textContent).toContain("Fit width");
  });
});

describe("DocxOutlinePanel", () => {
  it("anchors a flush left-edge tab below the toolbar, caches prefetched headings, and toggles without shifting layout or touching host styles", async () => {
    let currentHeadings: ReadonlyArray<DocxOutlineHeading> = [
      { paraId: "body:p0", text: "1. Overview", level: 0, displayDepth: 0 },
      { paraId: "body:p4", text: "1.1 Architecture", level: 1, displayDepth: 1 },
    ];
    const readHeadings = vi.fn(async () => currentHeadings);
    const onSelectHeading = vi.fn();
    const changeListeners = new Set<() => void>();
    const subscribeDocumentChange = (listener: () => void) => {
      changeListeners.add(listener);
      return () => {
        changeListeners.delete(listener);
      };
    };

    function MockDocxOutlineHost() {
      const hostRef = useRef<HTMLDivElement>(null);

      useEffect(() => {
        const host = hostRef.current;
        if (!host) return;
        return observeDocxCommentLayout(host);
      }, []);

      return (
        /* oxlint-disable shadcn/no-unknown-classes -- BetterOffice upstream DOM classes mirrored for layout tests */
        <div
          ref={hostRef}
          data-testid="docx-outline-host"
          data-bo-editor="docx"
          className="relative flex flex-col overflow-hidden"
          style={{ width: 760, height: 520 }}
        >
          <div className="oox-root docx-editor flex min-h-0 flex-1 flex-col">
            <div data-testid="editor-toolbar" style={{ height: 40, flexShrink: 0 }} />
            <div
              data-testid="docx-viewport"
              className="docx-editor__viewport relative flex min-h-0 flex-1 flex-col"
            >
              <div
                data-testid="docx-outline-scroll"
                className="docx-editor__scroll-container flex-1 overflow-auto"
              >
                <div style={{ minWidth: 680 }}>
                  <div
                    data-docx-pages-host="true"
                    style={{ width: 612, height: 792, margin: "0 auto" }}
                  />
                </div>
              </div>
            </div>
          </div>
          <DocxOutlinePanel
            hostRef={hostRef}
            documentKey="doc-1"
            readHeadings={readHeadings}
            onSelectHeading={onSelectHeading}
            subscribeDocumentChange={subscribeDocumentChange}
          />
        </div>
        /* oxlint-enable shadcn/no-unknown-classes */
      );
    }

    await using screen = await render(
      <MockDocxOutlineHost />,
      // Isolated outline overlay test; no route navigation is exercised.
      { router: false },
    );

    const host = screen.getByTestId("docx-outline-host").element() as HTMLElement;
    const viewport = screen.getByTestId("docx-viewport").element() as HTMLElement;
    const scroll = screen.getByTestId("docx-outline-scroll").element() as HTMLElement;
    const trigger = screen.getByTestId("docx-outline-trigger");

    await expect.element(trigger).toBeVisible();
    const surface = screen.getByTestId("docx-outline-surface").element() as HTMLElement;
    await vi.waitFor(() => {
      expect(readHeadings).toHaveBeenCalledTimes(1);
    });

    // Edge tab sits flush against the host's left border and vertically centered within the viewport below the toolbar.
    const hostRect = host.getBoundingClientRect();
    const viewportRect = viewport.getBoundingClientRect();
    const surfaceRect = surface.getBoundingClientRect();
    const triggerRect = trigger.element().getBoundingClientRect();
    expect(Math.round(surfaceRect.top)).toBe(Math.round(viewportRect.top));
    expect(Math.abs(triggerRect.left - hostRect.left)).toBeLessThanOrEqual(1);
    expect(
      Math.abs(
        triggerRect.top + triggerRect.height / 2 - (viewportRect.top + viewportRect.height / 2),
      ),
    ).toBeLessThanOrEqual(2);

    const initialScrollWidth = scroll.scrollWidth;
    expect(host.style.cssText).not.toContain("--bo-");

    // Clicking the edge tab opens immediately using cached headings (zero extra worker reads, zero scrollWidth shift).
    await userEvent.click(trigger);
    await expect.element(screen.getByTestId("docx-outline-panel")).toBeVisible();
    expect(readHeadings).toHaveBeenCalledTimes(1);
    expect(scroll.scrollWidth).toBe(initialScrollWidth);
    expect(host.style.cssText).not.toContain("--bo-");

    const headingButtons = screen.getByTestId("docx-outline-heading").elements();
    expect(headingButtons).toHaveLength(2);
    await userEvent.click(headingButtons[1]!);
    expect(onSelectHeading).toHaveBeenCalledWith("body:p4");
    expect(headingButtons[1]!.getAttribute("data-active")).toBe("true");

    // Closing via close button and reopening reuses the warm cache with no redundant worker fetch.
    await userEvent.click(screen.getByTestId("docx-outline-close"));
    await expect.element(screen.getByTestId("docx-outline-panel")).not.toBeVisible();
    await userEvent.click(trigger);
    await expect.element(screen.getByTestId("docx-outline-panel")).toBeVisible();
    expect(readHeadings).toHaveBeenCalledTimes(1);

    // Document changes invalidate the cache and refresh headings while open.
    currentHeadings = [
      ...currentHeadings,
      { paraId: "body:p9", text: "2. Verification", level: 0, displayDepth: 0 },
    ];
    for (const listener of changeListeners) listener();
    await vi.waitFor(() => {
      expect(screen.getByTestId("docx-outline-heading").elements()).toHaveLength(3);
    });
    expect(readHeadings).toHaveBeenCalledTimes(2);

    // Escape closes the outline drawer cleanly.
    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByTestId("docx-outline-panel")).not.toBeVisible();
  });
});

describe("DocxSelectionToolbar", () => {
  function createMockFormattingCommandStore() {
    let fontSize: number | null = 11;
    let bold = false;
    let italic = false;
    let underline = false;
    let strikethrough = false;
    let highlightColor: string | null = null;
    let textColor: string | null = null;
    const listeners = new Set<() => void>();
    const notify = () => {
      for (const listener of listeners) listener();
    };
    const executed: Array<{ id: DocxCommandId; args: unknown }> = [];
    const store = {
      getDescriptor: (id: DocxCommandId) => ({
        id,
        labelKey: id,
        mutatesDocument: true,
        shortcuts: [],
      }),
      getState: (id: DocxCommandId) => {
        switch (id) {
          case "fontSize":
            return { enabled: true, value: fontSize };
          case "bold":
            return { enabled: true, active: bold };
          case "italic":
            return { enabled: true, active: italic };
          case "underline":
            return { enabled: true, active: underline };
          case "strikethrough":
            return { enabled: true, active: strikethrough };
          case "highlightColor":
            return { enabled: true, value: highlightColor };
          case "textColor":
            return { enabled: true, value: textColor };
          default:
            return { enabled: false, active: false };
        }
      },
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      execute: async (id: DocxCommandId, args: unknown) => {
        executed.push({ id, args });
        switch (id) {
          case "fontSize":
            fontSize = (args as { points: number }).points;
            break;
          case "bold":
            bold = !bold;
            break;
          case "italic":
            italic = !italic;
            break;
          case "underline":
            underline = !underline;
            break;
          case "strikethrough":
            strikethrough = !strikethrough;
            break;
          case "highlightColor": {
            const color = (args as { color: string }).color;
            highlightColor = color === "none" ? null : color;
            break;
          }
          case "textColor": {
            const color = (args as { color: "auto" | { rgb: string } }).color;
            textColor = color === "auto" ? null : color.rgb;
            break;
          }
        }
        notify();
        return { ok: true as const, status: "executed" as const };
      },
    } as unknown as DocxCommandStore;

    return { store, executed };
  }

  it("applies formatting commands with live active states, preserves selection focus, and expands into AI edit input", async () => {
    const { store, executed } = createMockFormattingCommandStore();
    const onSubmitAiEdit = vi.fn();
    const onDismiss = vi.fn();

    await using screen = await render(
      <div
        data-testid="docx-selection-stage"
        className="relative"
        style={{ width: 520, height: 340, overflow: "hidden" }}
      >
        <DocxSelectionToolbar
          selectionRect={{ left: 180, top: 140, width: 160, height: 22 }}
          viewportRect={{ left: 0, top: 0, width: 520, height: 340 }}
          commands={store}
          onSubmitAiEdit={onSubmitAiEdit}
          onDismiss={onDismiss}
        />
      </div>,
      // Isolated floating selection toolbar test; no route navigation is exercised.
      { router: false },
    );

    const bar = screen.getByTestId("office-selection-edit-bar").element();
    const stage = screen.getByTestId("docx-selection-stage").element();
    expect(bar.getAttribute("data-placement")).toBe("above");
    const stageRect = stage.getBoundingClientRect();
    const barRect = bar.getBoundingClientRect();
    expect(barRect.left).toBeGreaterThanOrEqual(stageRect.left + OFFICE_EDIT_BAR_EDGE_INSET - 1);
    expect(barRect.right).toBeLessThanOrEqual(stageRect.right - OFFICE_EDIT_BAR_EDGE_INSET + 1);
    expect(barRect.bottom).toBeLessThanOrEqual(stageRect.top + 140);

    // Formatting buttons prevent mousedown default so clicking them never steals Word editor focus.
    const boldButton = screen.getByTestId("docx-selection-bold");
    const mouseDownEvent = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    boldButton.element().dispatchEvent(mouseDownEvent);
    expect(mouseDownEvent.defaultPrevented).toBe(true);

    // Increase/decrease font size and inline style toggles execute through BetterOffice commands.
    await userEvent.click(screen.getByTestId("docx-selection-font-increase"));
    await userEvent.click(screen.getByTestId("docx-selection-font-decrease"));
    await userEvent.click(boldButton);
    await userEvent.click(screen.getByTestId("docx-selection-italic"));
    await userEvent.click(screen.getByTestId("docx-selection-underline"));
    await userEvent.click(screen.getByTestId("docx-selection-strikethrough"));

    expect(boldButton.element().getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("docx-selection-italic").element().getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(
      screen.getByTestId("docx-selection-underline").element().getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen.getByTestId("docx-selection-strikethrough").element().getAttribute("aria-pressed"),
    ).toBe("true");

    // Highlight color popover picks a swatch and clears cleanly.
    await userEvent.click(screen.getByTestId("docx-selection-highlight-menu"));
    await expect.element(screen.getByTestId("docx-selection-color-popover")).toBeVisible();
    await userEvent.click(screen.getByTestId("docx-highlight-swatch-green"));
    await expect
      .element(screen.getByTestId("docx-selection-color-popover"))
      .not.toBeInTheDocument();
    // Clicking the quick highlight button while green is active toggles it off.
    await userEvent.click(screen.getByTestId("docx-selection-highlight-apply"));

    // Text color popover applies RGB hex and resets to automatic.
    await userEvent.click(screen.getByTestId("docx-selection-text-color-menu"));
    await expect.element(screen.getByTestId("docx-selection-color-popover")).toBeVisible();
    await userEvent.click(screen.getByTestId("docx-text-color-swatch-2563EB"));
    await userEvent.click(screen.getByTestId("docx-selection-text-color-menu"));
    await userEvent.click(screen.getByTestId("docx-text-color-auto"));

    expect(executed).toEqual([
      { id: "fontSize", args: { points: 12 } },
      { id: "fontSize", args: { points: 11 } },
      { id: "bold", args: null },
      { id: "italic", args: null },
      { id: "underline", args: null },
      { id: "strikethrough", args: null },
      { id: "highlightColor", args: { color: "green" } },
      { id: "highlightColor", args: { color: "none" } },
      { id: "textColor", args: { color: { rgb: "2563EB" } } },
      { id: "textColor", args: { color: "auto" } },
    ]);

    // Clicking AI Edit expands the bar into an IME-safe input supporting Enter to stage.
    await userEvent.click(screen.getByTestId("office-selection-edit-trigger"));
    const input = screen.getByTestId("office-selection-edit-input");
    await expect.element(input).toBeVisible();
    await userEvent.type(input, "润色这一句表达{Enter}");
    expect(onSubmitAiEdit).toHaveBeenCalledWith("润色这一句表达", { sendImmediately: false });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("hides formatting actions in read-only mode while keeping AI Edit available", async () => {
    const { store } = createMockFormattingCommandStore();

    await using screen = await render(
      <div className="relative" style={{ width: 420, height: 260 }}>
        <DocxSelectionToolbar
          selectionRect={{ left: 120, top: 120, width: 120, height: 20 }}
          viewportRect={{ left: 0, top: 0, width: 420, height: 260 }}
          commands={store}
          readOnly
          onSubmitAiEdit={vi.fn()}
        />
      </div>,
      // Isolated read-only selection toolbar test; no route navigation is exercised.
      { router: false },
    );

    await expect.element(screen.getByTestId("office-selection-edit-trigger")).toBeVisible();
    await expect.element(screen.getByTestId("docx-selection-bold")).not.toBeInTheDocument();
  });
});
