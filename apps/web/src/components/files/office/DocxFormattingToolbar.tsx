import {
  EditorToolbar,
  ToolbarButton,
  ToolbarCommand,
  ToolbarGroup,
  ToolbarSeparator,
  useDocxCommand,
  useDocxCommandState,
  useTranslation,
} from "@betteroffice/docx-react";
import { useGT } from "gt-react";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  MinusIcon,
  PlusIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { observeResize } from "~/lib/observeResize";
import { DOCX_ZOOM_PRESETS, matchDocxZoomPreset, stepDocxZoom } from "./docxZoom.logic";

const TOOLBAR_SCROLL_STEP_PX = 180;

function isEditableToolbarTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT" ||
      target.tagName === "OPTION")
  );
}

export type DocxZoomMode = "fit" | "manual";

export interface DocxFitZoomControlProps {
  readonly zoomMode: DocxZoomMode;
  readonly onSelectFitWidth: () => void;
  readonly onSelectManualZoom: (scale: number) => void;
}

export function DocxFitZoomControl(props: DocxFitZoomControlProps) {
  const gt = useGT();
  const { t } = useTranslation();
  const zoomCommand = useDocxCommand("zoom");
  const zoom = zoomCommand.state.value ?? 1;
  const disabled = !zoomCommand.state.enabled;

  const zoomPercentLabel = `${Math.round(zoom * 100)}%`;
  const fitWidthLabel = gt("Fit width");
  const zoomOutLabel = gt("Zoom out");
  const zoomInLabel = gt("Zoom in");
  const triggerLabel = props.zoomMode === "fit" ? fitWidthLabel : zoomPercentLabel;
  const triggerTitle =
    props.zoomMode === "fit"
      ? `${fitWidthLabel} (${zoomPercentLabel})`
      : t("zoom.ariaLabel", { label: zoomPercentLabel });

  const zoomOutTarget = stepDocxZoom(zoom, -1);
  const zoomInTarget = stepDocxZoom(zoom, 1);
  const matchedPreset = matchDocxZoomPreset(zoom);
  const radioValue =
    props.zoomMode === "fit" ? "fit" : matchedPreset !== null ? String(matchedPreset) : "";

  const applyManualZoom = (scale: number) => {
    props.onSelectManualZoom(scale);
    void zoomCommand.execute({ scale });
  };

  return (
    <div className="flex items-center">
      <ToolbarButton
        disabled={disabled || zoomOutTarget === null}
        ariaLabel={zoomOutLabel}
        title={zoomOutLabel}
        overflowLabel={zoomOutLabel}
        onClick={() => {
          if (zoomOutTarget !== null) {
            applyManualZoom(zoomOutTarget);
          }
        }}
      >
        <MinusIcon className="size-3.5" aria-hidden="true" />
      </ToolbarButton>
      <Menu>
        <MenuTrigger
          disabled={disabled}
          aria-label={triggerTitle}
          title={triggerTitle}
          data-bo-zoom-trigger="true"
          data-zoom-mode={props.zoomMode}
          onMouseDown={(event) => event.preventDefault()}
        >
          <span className="truncate tabular-nums">{triggerLabel}</span>
          <ChevronDownIcon className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
        </MenuTrigger>
        <MenuPopup width="content" align="start">
          <MenuRadioGroup
            value={radioValue}
            onValueChange={(value) => {
              if (value === "fit") {
                props.onSelectFitWidth();
                return;
              }
              const next = Number.parseFloat(value);
              if (Number.isFinite(next)) {
                applyManualZoom(next);
              }
            }}
          >
            <MenuRadioItem value="fit" closeOnClick>
              <span className="flex items-center justify-between gap-4">
                <span>{fitWidthLabel}</span>
                {props.zoomMode === "fit" ? (
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {zoomPercentLabel}
                  </span>
                ) : null}
              </span>
            </MenuRadioItem>
            <MenuSeparator />
            {DOCX_ZOOM_PRESETS.map((level) => (
              <MenuRadioItem key={level} value={String(level)} closeOnClick>
                <span className="tabular-nums">{Math.round(level * 100)}%</span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuPopup>
      </Menu>
      <ToolbarButton
        disabled={disabled || zoomInTarget === null}
        ariaLabel={zoomInLabel}
        title={zoomInLabel}
        overflowLabel={zoomInLabel}
        onClick={() => {
          if (zoomInTarget !== null) {
            applyManualZoom(zoomInTarget);
          }
        }}
      >
        <PlusIcon className="size-3.5" aria-hidden="true" />
      </ToolbarButton>
    </div>
  );
}

export interface DocxFormattingToolbarProps {
  readonly zoomMode: DocxZoomMode;
  readonly onSelectFitWidth: () => void;
  readonly onSelectManualZoom: (scale: number) => void;
  readonly toolbarExtra?: ReactNode;
}

function DocxFormattingToolbarItems(props: DocxFormattingToolbarProps) {
  const { t } = useTranslation();
  const tableAction = useDocxCommandState("tableAction");
  const imageWrap = useDocxCommandState("imageWrap");
  const imageProperties = useDocxCommandState("imageProperties");
  const showTable = tableAction.value != null;
  const showImage = imageWrap.value != null || imageProperties.enabled;

  return (
    <>
      <ToolbarGroup label={t("formattingBar.groups.history")}>
        <ToolbarCommand id="undo" />
        <ToolbarCommand id="redo" />
      </ToolbarGroup>
      <ToolbarGroup label={t("formattingBar.groups.zoom")}>
        <DocxFitZoomControl
          zoomMode={props.zoomMode}
          onSelectFitWidth={props.onSelectFitWidth}
          onSelectManualZoom={props.onSelectManualZoom}
        />
      </ToolbarGroup>
      <ToolbarGroup label={t("formattingBar.groups.styles")}>
        <ToolbarCommand id="paragraphStyle" />
      </ToolbarGroup>
      <ToolbarGroup label={t("formattingBar.groups.font")}>
        <ToolbarCommand id="fontFamily" />
        <ToolbarCommand id="fontSize" />
      </ToolbarGroup>
      <ToolbarGroup label={t("formattingBar.groups.textFormatting")}>
        <ToolbarCommand id="bold" />
        <ToolbarCommand id="italic" />
        <ToolbarCommand id="underline" />
        <ToolbarCommand id="strikethrough" />
        <ToolbarCommand id="textColor" />
        <ToolbarCommand id="highlightColor" />
        <ToolbarCommand id="insertLink" />
      </ToolbarGroup>
      <ToolbarGroup label={t("formattingBar.groups.script")}>
        <ToolbarCommand id="superscript" />
        <ToolbarCommand id="subscript" />
      </ToolbarGroup>
      <ToolbarGroup label={t("formattingBar.groups.alignment")}>
        <ToolbarCommand id="alignment" />
      </ToolbarGroup>
      <ToolbarGroup label={t("formattingBar.groups.listFormatting")}>
        <ToolbarCommand id="bulletList" />
        <ToolbarCommand id="numberedList" />
        <ToolbarCommand id="outdent" />
        <ToolbarCommand id="indent" />
        <ToolbarCommand id="lineSpacing" />
      </ToolbarGroup>
      {showImage ? (
        <ToolbarGroup label={t("formattingBar.groups.image")}>
          <ToolbarCommand id="imageWrap" />
          <ToolbarCommand id="imageTransform" />
          <ToolbarCommand id="imageProperties" />
        </ToolbarGroup>
      ) : null}
      {showTable ? (
        <ToolbarGroup label={t("formattingBar.groups.table")}>
          <ToolbarCommand id="tableAction" />
        </ToolbarGroup>
      ) : null}
      <ToolbarCommand id="clearFormatting" />
      <ToolbarSeparator />
      <ToolbarCommand id="commentsSidebar" />
      <ToolbarSeparator />
      <ToolbarCommand id="editingMode" />
      {props.toolbarExtra}
    </>
  );
}

/**
 * Lightweight horizontal scroll rail replacing `@betteroffice/docx-react`'s `EditorToolbar.Toolbar`,
 * whose overflow controller subscribes to `DocxCommandStore` and unhides/measures/rehides every
 * child inside a dependency-less `useLayoutEffect` on each selection change.
 */
function DocxToolbarRail(props: { readonly children: ReactNode }) {
  const gt = useGT();
  const { t } = useTranslation();
  const railRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState<{ readonly left: boolean; readonly right: boolean }>({
    left: false,
    right: false,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Observe toolbar scroll and container width to toggle left/right scroll buttons without mutating child styles.
  useEffect(() => {
    const rail = railRef.current;
    const content = contentRef.current;
    if (!rail || !content) return;

    let frameId: number | null = null;

    const syncOverflow = () => {
      if (rail.clientWidth <= 0) return;
      const left = rail.scrollLeft > 1;
      const right = rail.scrollLeft + rail.clientWidth < rail.scrollWidth - 1;
      setOverflow((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
    };

    // Defer ResizeObserver updates to the next frame so showing/hiding the scroll buttons
    // never triggers a same-frame ResizeObserver loop notification on narrow panes.
    const scheduleSync = () => {
      if (frameId !== null) return;
      frameId = requestAnimationFrame(() => {
        frameId = null;
        syncOverflow();
      });
    };

    const handleWheel = (event: WheelEvent) => {
      if (rail.scrollWidth <= rail.clientWidth) return;
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      event.preventDefault();
      rail.scrollLeft += event.deltaY;
    };

    syncOverflow();
    rail.addEventListener("scroll", syncOverflow, { passive: true });
    rail.addEventListener("wheel", handleWheel, { passive: false });
    const stopRailResize = observeResize(rail, scheduleSync);
    const stopContentResize = observeResize(content, scheduleSync);

    return () => {
      if (frameId !== null) {
        cancelAnimationFrame(frameId);
      }
      rail.removeEventListener("scroll", syncOverflow);
      rail.removeEventListener("wheel", handleWheel);
      stopRailResize();
      stopContentResize();
    };
  }, []);

  const scrollByDelta = (delta: number) => {
    railRef.current?.scrollBy({ left: delta, behavior: "smooth" });
  };

  const previousLabel = gt("Scroll toolbar left");
  const nextLabel = gt("Scroll toolbar right");

  return (
    <div
      // oxlint-disable-next-line shadcn/no-unknown-classes -- @betteroffice/docx-react toolbar rail class
      className="oox-toolbar-rail mx-2 mb-1 flex min-h-9 min-w-0 items-center rounded-full px-2 py-1"
      role="toolbar"
      aria-label={t("toolbar.ariaLabel")}
      data-testid="formatting-bar"
      onMouseDown={(event) => {
        if (!isEditableToolbarTarget(event.target)) {
          event.preventDefault();
        }
      }}
    >
      {overflow.left ? (
        <span className="mr-0.5 inline-flex shrink-0 items-center">
          <ToolbarButton
            ariaLabel={previousLabel}
            title={previousLabel}
            onClick={() => scrollByDelta(-TOOLBAR_SCROLL_STEP_PX)}
          >
            <ChevronLeftIcon className="size-3.5" aria-hidden="true" />
          </ToolbarButton>
        </span>
      ) : null}
      <div
        ref={railRef}
        className="relative flex min-w-0 flex-1 items-center overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        data-toolbar-items=""
      >
        <div ref={contentRef} className="flex w-max shrink-0 items-center">
          {props.children}
        </div>
      </div>
      {overflow.right ? (
        <span className="ml-0.5 inline-flex shrink-0 items-center">
          <ToolbarButton
            ariaLabel={nextLabel}
            title={nextLabel}
            onClick={() => scrollByDelta(TOOLBAR_SCROLL_STEP_PX)}
          >
            <ChevronRightIcon className="size-3.5" aria-hidden="true" />
          </ToolbarButton>
        </span>
      ) : null}
    </div>
  );
}

/**
 * Compact formatting rail without BetterOffice's Google-Docs-style TitleBar, replacing
 * the fixed-percentage zoom picker with a Fit-width-aware zoom control.
 */
export function DocxFormattingToolbar(props: DocxFormattingToolbarProps) {
  return (
    <EditorToolbar>
      <DocxToolbarRail>
        <DocxFormattingToolbarItems
          zoomMode={props.zoomMode}
          onSelectFitWidth={props.onSelectFitWidth}
          onSelectManualZoom={props.onSelectManualZoom}
          toolbarExtra={props.toolbarExtra}
        />
      </DocxToolbarRail>
    </EditorToolbar>
  );
}
