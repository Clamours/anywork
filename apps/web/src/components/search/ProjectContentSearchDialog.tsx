import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { Spinner } from "~/components/ui/spinner";
import { AuthFilesystemReadScope, type ProjectContentMatch } from "@t3tools/contracts";

import { T, useGT, useMessages } from "gt-react";
import { useRef, useState, type ReactNode } from "react";

import { useActiveProjectTarget, type ActiveProjectTarget } from "~/hooks/useActiveProjectTarget";
import { useLegendListRef } from "~/hooks/useLegendListRef";
import { useRenderedAppearance, useTheme } from "~/hooks/useTheme";
import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useProjectContentSearch } from "~/state/queries";
import { readEnvironmentScope } from "~/state/session";

import { PierreEntryIcon } from "../chat/PierreEntryIcon";
import { CommandPaletteContent } from "../CommandPaletteContent";
import { getVirtualizedScrollFadeClassName } from "../ui/scroll-area";
import { Toggle } from "../ui/toggle";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { HighlightedSearchLine } from "./HighlightedSearchLine";

interface ProjectContentSearchDialogProps {
  readonly onOpenChange: (open: boolean) => void;
}

type ContentSearchRow =
  | {
      readonly kind: "header";
      readonly key: string;
      readonly path: string;
      readonly name: string;
      readonly directory: string;
      readonly formatBadge: string | undefined;
      readonly count: number;
      readonly first: boolean;
    }
  | {
      readonly kind: "match";
      readonly key: string;
      readonly path: string;
      readonly match: ProjectContentMatch;
      readonly resultIndex: number;
    };

function documentFormatBadge(filePath: string): string | undefined {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".docx")) return "DOCX";
  if (lower.endsWith(".xlsx")) return "XLSX";
  if (lower.endsWith(".pptx")) return "PPTX";
  if (lower.endsWith(".pdf")) return "PDF";
  return undefined;
}

function splitPath(path: string): { readonly name: string; readonly directory: string } {
  const separator = path.lastIndexOf("/");
  return separator === -1
    ? { name: path, directory: "" }
    : { name: path.slice(separator + 1), directory: path.slice(0, separator) };
}

function buildContentSearchRows(matches: ReadonlyArray<ProjectContentMatch>): {
  readonly rows: ReadonlyArray<ContentSearchRow>;
  readonly rowIndexByMatchIndex: ReadonlyArray<number>;
  readonly fileCount: number;
} {
  const grouped = new Map<
    string,
    Array<{ readonly match: ProjectContentMatch; readonly resultIndex: number }>
  >();
  matches.forEach((match, resultIndex) => {
    const existing = grouped.get(match.path);
    const entry = { match, resultIndex };
    if (existing) {
      existing.push(entry);
    } else {
      grouped.set(match.path, [entry]);
    }
  });

  const rows: ContentSearchRow[] = [];
  const rowIndexByMatchIndex = new Array<number>(matches.length);
  let groupIndex = 0;
  for (const [path, entries] of grouped) {
    const { name, directory } = splitPath(path);
    rows.push({
      kind: "header",
      key: `header:${path}`,
      path,
      name,
      directory,
      formatBadge: documentFormatBadge(path),
      count: entries.length,
      first: groupIndex === 0,
    });
    for (const { match, resultIndex } of entries) {
      rowIndexByMatchIndex[resultIndex] = rows.length;
      rows.push({
        kind: "match",
        key: `${match.path}:${match.locationLabel ?? match.lineNumber}:${resultIndex}`,
        path,
        match,
        resultIndex,
      });
    }
    groupIndex += 1;
  }

  return { rows, rowIndexByMatchIndex, fileCount: grouped.size };
}

function SearchOptionButton(props: {
  readonly active: boolean;
  readonly disabled: boolean;
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Toggle
            aria-label={props.label}
            disabled={props.disabled}
            pressed={props.active}
            size="segmented"
            variant="segmented"
            onClick={props.onClick}
          />
        }
      >
        <span className="font-mono">{props.children}</span>
      </TooltipTrigger>
      <TooltipPopup side="top">{props.label}</TooltipPopup>
    </Tooltip>
  );
}

function EmptyContentSearchDialog() {
  const gt = useGT();
  return (
    <CommandPaletteContent
      aria-label={gt("Search project contents")}
      escapeLabel={gt("Back")}
      footerActionLabel={gt("Open file")}
      inputProps={{ disabled: true, placeholder: gt("Search project contents…") }}
      mode="none"
      panelSize="fill"
      testId="project-content-search"
      value=""
    >
      <p className="m-auto px-6 text-center text-muted-foreground text-sm">
        <T>Open a project to search its files.</T>
      </p>
    </CommandPaletteContent>
  );
}

function OpenContentSearchDialog(props: {
  readonly onOpenChange: (open: boolean) => void;
  readonly target: ActiveProjectTarget;
}) {
  const { target } = props;
  const gt = useGT();
  const messages = useMessages();
  const { resolvedTheme } = useTheme();
  const renderedAppearance = useRenderedAppearance();
  const [query, setQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const listRef = useRef<LegendListRef | null>(null);
  const [scrollFade, setScrollFade] = useState({ top: false, bottom: false });
  const updateScrollFade = () => {
    const metrics = listRef.current?.getState();
    if (!metrics) return;
    const top = !metrics.isAtStart;
    const bottom = !metrics.isAtEnd;
    setScrollFade((current) =>
      current.top === top && current.bottom === bottom ? current : { top, bottom },
    );
  };
  const scrollRef = useLegendListRef(listRef, updateScrollFade);

  const search = useProjectContentSearch(
    {
      environmentId: target.environmentId,
      cwd: target.cwd,
      query,
      caseSensitive,
      wholeWord,
      useRegex,
    },
    messages,
  );
  const canOpenMatches = search.canReadFiles && !search.isPending && search.error === null;
  const matches = search.matches;
  const [resultsFor, setResultsFor] = useState(matches);
  if (resultsFor !== matches) {
    setResultsFor(matches);
    setSelectedIndex(0);
  }
  const { rows, rowIndexByMatchIndex, fileCount } = buildContentSearchRows(matches);

  const resetScrollTop = () => {
    void listRef.current?.scrollToOffset({ offset: 0, animated: false });
  };

  const scrollMatchIntoView = (matchIndex: number) => {
    if (matchIndex === 0) {
      resetScrollTop();
      return;
    }
    const rowIndex = rowIndexByMatchIndex[matchIndex];
    if (rowIndex === undefined) return;
    void listRef.current?.scrollIndexIntoView({
      index: rowIndex,
      animated: false,
      viewportMargin: { start: 32, end: 24 },
    });
  };

  const openMatch = (match: ProjectContentMatch) => {
    if (!canOpenMatches || !readEnvironmentScope(target.environmentId, AuthFilesystemReadScope)) {
      return;
    }
    props.onOpenChange(false);
    useRightPanelStore.getState().openFile(target.threadRef, match.path, match.lineNumber);
  };
  const showSearchStatus =
    search.canReadFiles &&
    (search.hasQuery || search.isPending || search.error !== null || search.invalidRegex);

  return (
    <CommandPaletteContent
      aria-label={gt("Search file contents in {project}", { project: target.projectName })}
      escapeLabel={gt("Back")}
      footerActionLabel={gt("Open file")}
      inputAccessory={
        <div className="absolute inset-e-2.5 top-1/2 flex shrink-0 -translate-y-1/2 items-center gap-0.5 rounded-lg border bg-muted/30 p-0.5">
          <SearchOptionButton
            active={caseSensitive}
            disabled={!search.canReadFiles}
            label={gt("Match case")}
            onClick={() => {
              setCaseSensitive((current) => !current);
              resetScrollTop();
            }}
          >
            {/* oxlint-disable-next-line t3code/no-untranslated-copy -- match-case glyph; the label carries the meaning */}
            {"Aa"}
          </SearchOptionButton>
          <SearchOptionButton
            active={wholeWord}
            disabled={!search.canReadFiles}
            label={gt("Match whole word")}
            onClick={() => {
              setWholeWord((current) => !current);
              resetScrollTop();
            }}
          >
            <span className="underline decoration-2 underline-offset-2">ab</span>
          </SearchOptionButton>
          <SearchOptionButton
            active={useRegex}
            disabled={!search.canReadFiles}
            label={gt("Use regular expression")}
            onClick={() => {
              setUseRegex((current) => !current);
              resetScrollTop();
            }}
          >
            .*
          </SearchOptionButton>
        </div>
      }
      inputProps={{
        className: "pe-30",
        disabled: !search.canReadFiles,
        placeholder: gt("Search in {project}", { project: target.projectName }),
        onKeyDown: (event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "ArrowDown" && matches.length > 0) {
            event.preventDefault();
            const nextIndex = (selectedIndex + 1) % matches.length;
            setSelectedIndex(nextIndex);
            scrollMatchIntoView(nextIndex);
          } else if (event.key === "ArrowUp" && matches.length > 0) {
            event.preventDefault();
            const nextIndex = (selectedIndex - 1 + matches.length) % matches.length;
            setSelectedIndex(nextIndex);
            scrollMatchIntoView(nextIndex);
          } else if (event.key === "Enter") {
            if (!canOpenMatches) {
              event.preventDefault();
              return;
            }
            const match = matches[selectedIndex];
            if (match) {
              event.preventDefault();
              openMatch(match);
            }
          }
        },
      }}
      mode="none"
      onValueChange={(nextQuery) => {
        setQuery(nextQuery);
        resetScrollTop();
      }}
      panelSize="fill"
      testId="project-content-search"
      value={query}
    >
      {showSearchStatus ? (
        <div className="flex h-9 shrink-0 items-center border-b px-3 text-xs text-muted-foreground">
          {search.isPending ? (
            <span className="flex items-center gap-2">
              <Spinner size="sm" /> <T>Searching…</T>
            </span>
          ) : search.error ? (
            <span className="text-destructive">{search.error}</span>
          ) : search.invalidRegex ? (
            <span className="text-destructive">
              <T>Invalid regular expression</T>
            </span>
          ) : search.truncated ? (
            gt("{results}+ results in {files} files", {
              results: matches.length.toLocaleString(),
              files: fileCount.toLocaleString(),
            })
          ) : (
            gt("{results} results in {files} files", {
              results: matches.length.toLocaleString(),
              files: fileCount.toLocaleString(),
            })
          )}
        </div>
      ) : null}

      {matches.length === 0 ? (
        <div className="flex flex-1 items-center justify-center px-6 text-center text-sm text-muted-foreground">
          {search.isCheckingAccess
            ? gt("Checking file access…")
            : !search.canReadFiles
              ? search.error
              : search.hasQuery && !search.isPending && !search.error
                ? gt("No results found.")
                : gt("Type to search across files, Office docs, and PDFs.")}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <LegendList<ContentSearchRow>
            ref={scrollRef}
            data={rows}
            initialScrollOffset={0}
            keyExtractor={(row) => row.key}
            getItemType={(row) => row.kind}
            extraData={`${selectedIndex}:${canOpenMatches ? 1 : 0}:${resolvedTheme}:${renderedAppearance}`}
            estimatedItemSize={28}
            drawDistance={400}
            recycleItems
            onLayout={updateScrollFade}
            onScroll={updateScrollFade}
            onReady={updateScrollFade}
            style={{ paddingTop: 8, paddingBottom: 8 }}
            className={cn(
              "min-h-0 flex-1 overflow-x-hidden overscroll-y-contain [&::-webkit-scrollbar-track]:my-2",
              getVirtualizedScrollFadeClassName(scrollFade),
            )}
            renderItem={({ item: row }) =>
              row.kind === "header" ? (
                <div className={row.first ? undefined : "pt-2"}>
                  <div className="flex h-8 items-center gap-2 bg-popover px-3 text-xs">
                    <PierreEntryIcon
                      pathValue={row.path}
                      kind="file"
                      theme={resolvedTheme}
                      className="size-3.5"
                    />
                    <span className="font-medium text-foreground">{row.name}</span>
                    {row.formatBadge ? (
                      <span className="shrink-0 rounded bg-muted px-1 py-0.5 font-mono text-3xs font-medium text-muted-foreground">
                        {row.formatBadge}
                      </span>
                    ) : null}
                    {row.directory ? (
                      <span className="min-w-0 truncate text-muted-foreground">
                        {row.directory}
                      </span>
                    ) : null}
                    <span className="ml-auto rounded-full bg-muted px-1.5 py-0.5 tabular-nums text-3xs text-muted-foreground">
                      {row.count}
                    </span>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className={cn(
                    "flex h-7 w-full min-w-0 items-center gap-3 px-3 text-left text-xs hover:bg-accent/60 disabled:pointer-events-none",
                    row.match.locationLabel ? "font-sans" : "font-mono",
                    row.resultIndex === selectedIndex && "bg-accent text-accent-foreground",
                  )}
                  disabled={!canOpenMatches}
                  onClick={() => openMatch(row.match)}
                >
                  <span
                    className={cn(
                      "shrink-0 text-right tabular-nums text-muted-foreground/70",
                      row.match.locationLabel ? "min-w-10 max-w-28 truncate text-2xs" : "w-10",
                    )}
                  >
                    {row.match.locationLabel ?? row.match.lineNumber}
                  </span>
                  <span className="min-w-0 flex-1 truncate whitespace-pre">
                    <HighlightedSearchLine
                      match={row.match}
                      path={row.path}
                      theme={renderedAppearance}
                    />
                  </span>
                </button>
              )
            }
          />
        </div>
      )}
    </CommandPaletteContent>
  );
}

export function ProjectContentSearchDialog(props: ProjectContentSearchDialogProps) {
  const target = useActiveProjectTarget();

  return target ? (
    <OpenContentSearchDialog
      key={`${target.environmentId}:${target.cwd}`}
      onOpenChange={props.onOpenChange}
      target={target}
    />
  ) : (
    <EmptyContentSearchDialog />
  );
}
