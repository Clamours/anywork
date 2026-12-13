import type { ScopedThreadRef } from "@t3tools/contracts";
import { resolvePathLinkTarget } from "@t3tools/shared/fileLinks";
import { workspaceRelativeFilePath } from "@t3tools/shared/path";
import type { Editor } from "@tiptap/core";
import TaskList from "@tiptap/extension-task-list";
import { NodeSelection, PluginKey } from "@tiptap/pm/state";
import { EditorContent, useEditor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import StarterKit from "@tiptap/starter-kit";
import { T, useGT } from "gt-react";
import {
  BoldIcon,
  CheckIcon,
  CheckSquareIcon,
  ChevronDownIcon,
  Code2Icon,
  CodeIcon,
  Heading1Icon,
  Heading2Icon,
  Heading3Icon,
  ItalicIcon,
  Link2Icon,
  ListIcon,
  ListOrderedIcon,
  PilcrowIcon,
  QuoteIcon,
  SquarePenIcon,
  StrikethroughIcon,
  UnderlineIcon,
  UnlinkIcon,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";

import { ScrollArea } from "~/components/ui/scroll-area";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useClientSettings } from "~/hooks/useSettings";
import { useStableCallback } from "~/hooks/useStableCallback";
import { cn, isMacPlatform } from "~/lib/utils";
import {
  countMarkdownTextChars,
  markdownToCanvasHtml,
  normalizeEditableLinkHref,
  splitMarkdownFrontmatter,
  summarizeMarkdownDocument,
  tiptapJsonToMarkdown,
  type TiptapJsonNode,
} from "./markdownCanvas.logic";
import {
  MarkdownCodeBlock,
  MarkdownDocumentAssetContext,
  MarkdownImage,
  MarkdownInlineMath,
  MarkdownMathBlock,
  MarkdownReadOnlyContext,
  MarkdownTable,
  MarkdownTableCell,
  MarkdownTableHeader,
  MarkdownTableRow,
  MarkdownTaskItem,
  type MarkdownDocumentAssetInfo,
} from "./markdownEditorExtensions";
import { sendOfficeSelectionToComposer } from "./office/officeEditBridge";

type BubbleSubPanel = "none" | "ai" | "block" | "link";
type AiSelectionMode = "polish" | "shorten" | "expand" | "ask";

const MARKDOWN_BUBBLE_MENU_KEY = new PluginKey("markdownBubbleMenu");
const getBubbleMenuAppendTarget = () => document.body;

const BUBBLE_MENU_OPTIONS = {
  strategy: "fixed" as const,
  placement: "top" as const,
  offset: 8,
  flip: true,
  shift: { padding: 12 },
};

function syncReadOnlyTaskCheckboxes(root: HTMLElement, readOnly: boolean): void {
  const checkboxes = root.querySelectorAll<HTMLInputElement>(
    'li[data-type="taskItem"] input[type="checkbox"]',
  );
  for (const checkbox of checkboxes) {
    checkbox.disabled = readOnly;
    checkbox.readOnly = readOnly;
  }
}

function activeBlockBadge(editor: Editor): string {
  if (editor.isActive("heading", { level: 1 })) return "H1";
  if (editor.isActive("heading", { level: 2 })) return "H2";
  if (editor.isActive("heading", { level: 3 })) return "H3";
  if (editor.isActive("heading", { level: 4 })) return "H4";
  if (editor.isActive("heading", { level: 5 })) return "H5";
  if (editor.isActive("heading", { level: 6 })) return "H6";
  if (editor.isActive("taskList")) return "✓";
  if (editor.isActive("bulletList")) return "•";
  if (editor.isActive("orderedList")) return "1.";
  if (editor.isActive("blockquote")) return "“";
  return "T";
}

export function MarkdownCanvasEditor(props: {
  readonly fileName: string;
  readonly relativePath: string;
  readonly markdown: string;
  readonly readOnly: boolean;
  readonly threadRef?: ScopedThreadRef | null | undefined;
  readonly asset?: MarkdownDocumentAssetInfo | null | undefined;
  readonly onOpenFile?: ((relativePath: string) => void) | undefined;
  readonly onChange: (nextMarkdown: string) => void;
  readonly onFlushSave?: (() => void) | undefined;
}) {
  const gt = useGT();
  const mathEnabled = useClientSettings((settings) => settings.mathRenderingEnabled);
  const { frontmatter } = splitMarkdownFrontmatter(props.markdown);
  const lastEmittedRef = useRef(props.markdown);
  const lastMathEnabledRef = useRef(mathEnabled);
  const frontmatterRef = useRef(frontmatter);
  const readOnlyRef = useRef(props.readOnly);
  const threadRefRef = useRef(props.threadRef ?? null);
  const onChangeRef = useRef(props.onChange);
  const onOpenFileRef = useRef(props.onOpenFile);
  const assetRef = useRef(props.asset ?? null);
  const relativePathRef = useRef(props.relativePath);
  const lastSelectionRangeRef = useRef<{ from: number; to: number }>({ from: 0, to: 0 });
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const linkInputRef = useRef<HTMLInputElement>(null);

  const [selectedText, setSelectedText] = useState("");
  const [selectedChars, setSelectedChars] = useState(0);
  const [draftState, setDraftState] = useState(() => ({
    propMarkdown: props.markdown,
    effectiveMarkdown: props.markdown,
  }));
  const effectiveMarkdown =
    draftState.propMarkdown === props.markdown ? draftState.effectiveMarkdown : props.markdown;
  const {
    totalChars,
    isEmpty: isEmptyDocument,
    headings,
  } = summarizeMarkdownDocument(effectiveMarkdown, { math: mathEnabled });
  const [isInCodeBlock, setIsInCodeBlock] = useState(false);
  const [bubblePanel, setBubblePanel] = useState<BubbleSubPanel>("none");
  const [linkDraft, setLinkDraft] = useState("");
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [, setEditorRevision] = useState(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep latest props readable inside Tiptap's long-lived callbacks without recreating the editor instance.
  useEffect(() => {
    frontmatterRef.current = frontmatter;
    readOnlyRef.current = props.readOnly;
    threadRefRef.current = props.threadRef ?? null;
    onChangeRef.current = props.onChange;
    onOpenFileRef.current = props.onOpenFile;
    assetRef.current = props.asset ?? null;
    relativePathRef.current = props.relativePath;
  }, [
    frontmatter,
    props.readOnly,
    props.threadRef,
    props.onChange,
    props.onOpenFile,
    props.asset,
    props.relativePath,
  ]);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3, 4, 5, 6] },
        codeBlock: false,
        link: {
          openOnClick: false,
          autolink: true,
          HTMLAttributes: {
            rel: "noopener noreferrer nofollow",
          },
        },
      }),
      MarkdownCodeBlock,
      TaskList,
      MarkdownTaskItem,
      MarkdownTable,
      MarkdownTableRow,
      MarkdownTableHeader,
      MarkdownTableCell,
      MarkdownImage,
      MarkdownInlineMath,
      MarkdownMathBlock,
    ],
    content: markdownToCanvasHtml(props.markdown, { math: mathEnabled }),
    editable: !props.readOnly,
    editorProps: {
      attributes: {
        class: "markdown-document-editor focus:outline-none",
        "data-markdown-editor": "true",
      },
      handleDOMEvents: {
        click: (_view, event) => {
          const target = event.target instanceof Element ? event.target.closest("a[href]") : null;
          if (!target) return false;
          const href = target.getAttribute("href");
          if (!href) return false;
          if (!readOnlyRef.current && !(event.metaKey || event.ctrlKey)) return false;
          event.preventDefault();
          if (/^(?:https?:|mailto:)/i.test(href)) {
            window.open(href, "_blank", "noopener,noreferrer");
            return true;
          }
          if (href.startsWith("#")) return true;
          const openFile = onOpenFileRef.current;
          const assetInfo = assetRef.current;
          if (openFile && assetInfo?.cwd) {
            const currentPath = relativePathRef.current;
            const lastSep = Math.max(currentPath.lastIndexOf("/"), currentPath.lastIndexOf("\\"));
            const baseDir =
              lastSep >= 0
                ? resolvePathLinkTarget(currentPath.slice(0, lastSep), assetInfo.cwd)
                : assetInfo.cwd;
            const resolved = resolvePathLinkTarget(href, baseDir);
            const rel = workspaceRelativeFilePath(resolved, assetInfo.cwd);
            if (rel && rel !== ".") {
              openFile(rel);
              return true;
            }
          }
          return true;
        },
      },
    },
    onCreate: ({ editor: current }) => {
      syncReadOnlyTaskCheckboxes(current.view.dom, readOnlyRef.current);
    },
    onUpdate: ({ editor: current }) => {
      setEditorRevision((version) => version + 1);
      if (readOnlyRef.current) return;
      const next = tiptapJsonToMarkdown(
        current.getJSON() as TiptapJsonNode,
        frontmatterRef.current,
      );
      if (next !== lastEmittedRef.current) {
        lastEmittedRef.current = next;
        setDraftState((prev) => ({
          propMarkdown: prev.propMarkdown,
          effectiveMarkdown: next,
        }));
        onChangeRef.current(next);
      }
    },
    onSelectionUpdate: ({ editor: current }) => {
      const { from, to } = current.state.selection;
      const prev = lastSelectionRangeRef.current;
      if (prev.from !== from || prev.to !== to) {
        lastSelectionRangeRef.current = { from, to };
        setBubblePanel("none");
      }
      setIsInCodeBlock(current.isActive("codeBlock"));
      setEditorRevision((version) => version + 1);
      if (from === to) {
        setSelectedText("");
        setSelectedChars(0);
        return;
      }
      const rawSelected = current.state.doc.textBetween(
        from,
        to,
        "\n",
        (leaf) => leaf.type.spec.leafText?.(leaf) ?? "\n",
      );
      const trimmed = rawSelected.trim();
      setSelectedText(trimmed);
      setSelectedChars(countMarkdownTextChars(rawSelected));
    },
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Sync editable flag and task checkbox disabled state with the Tiptap instance.
  useEffect(() => {
    if (!editor) return;
    editor.setEditable(!props.readOnly);
    syncReadOnlyTaskCheckboxes(editor.view.dom, props.readOnly);
  }, [editor, props.readOnly]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Apply external/AI disk edits and live math-setting toggles to the Tiptap document without disturbing active IME composition.
  useEffect(() => {
    if (!editor) return;
    const markdownChanged = props.markdown !== lastEmittedRef.current;
    const mathSettingChanged = mathEnabled !== lastMathEnabledRef.current;
    if (!markdownChanged && !mathSettingChanged) return;
    if (editor.view.composing) return;
    const nextSource = markdownChanged ? props.markdown : lastEmittedRef.current;
    lastEmittedRef.current = nextSource;
    lastMathEnabledRef.current = mathEnabled;
    editor.commands.setContent(markdownToCanvasHtml(nextSource, { math: mathEnabled }), {
      emitUpdate: false,
    });
    syncReadOnlyTaskCheckboxes(editor.view.dom, props.readOnly);
  }, [editor, props.markdown, props.readOnly, mathEnabled]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Focus inline link URL field when user opens the link editor inside the bubble toolbar.
  useEffect(() => {
    if (bubblePanel === "link") {
      linkInputRef.current?.focus();
      linkInputRef.current?.select();
    }
  }, [bubblePanel]);

  const shouldShowBubbleMenu = useStableCallback(
    ({
      element,
      view,
      state,
      from,
      to,
    }: {
      element: HTMLElement;
      view: Editor["view"];
      state: Editor["state"];
      from: number;
      to: number;
    }) => {
      if (from === to) return false;
      if (
        document.activeElement instanceof Element &&
        document.activeElement.closest("[data-math-editor-control]") !== null
      ) {
        return false;
      }
      if (
        !readOnlyRef.current &&
        state.selection instanceof NodeSelection &&
        (state.selection.node.type.name === "inlineMath" ||
          state.selection.node.type.name === "mathBlock")
      ) {
        return false;
      }
      const text = state.doc.textBetween(from, to, "\n").trim();
      if (!text) return false;
      const hasAiActions = threadRefRef.current !== null;
      if (readOnlyRef.current) {
        return hasAiActions;
      }
      if (!view.hasFocus() && !element.contains(document.activeElement)) {
        return false;
      }
      return true;
    },
  );

  const sendSelectionAction = (mode: AiSelectionMode) => {
    if (!selectedText || !props.threadRef) return;
    const instruction =
      mode === "polish"
        ? gt("Please polish and improve clarity of this passage in {path}, keeping its meaning:", {
            path: props.relativePath,
          })
        : mode === "shorten"
          ? gt("Please make this passage in {path} more concise and punchy:", {
              path: props.relativePath,
            })
          : mode === "expand"
            ? gt("Please expand this passage in {path} with concrete detail:", {
                path: props.relativePath,
              })
            : gt("Regarding this passage in {path}:", { path: props.relativePath });

    const quoted = selectedText
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n");

    sendOfficeSelectionToComposer(props.threadRef, {
      label: props.fileName,
      promptSnippet: `${instruction}\n${quoted}`,
    });
    setBubblePanel("none");
  };

  const openLinkPanel = () => {
    if (!editor) return;
    if (bubblePanel === "link") {
      setBubblePanel("none");
      return;
    }
    const existingHref = editor.getAttributes("link").href;
    setLinkDraft(typeof existingHref === "string" ? existingHref : "");
    setBubblePanel("link");
  };

  const applyLinkDraft = () => {
    if (!editor) return;
    const trimmed = linkDraft.trim();
    if (!trimmed) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      setBubblePanel("none");
      return;
    }
    const safeHref = normalizeEditableLinkHref(trimmed);
    if (!safeHref) return;
    editor.chain().focus().extendMarkRange("link").setLink({ href: safeHref }).run();
    setBubblePanel("none");
  };

  const removeActiveLink = () => {
    if (!editor) return;
    editor.chain().focus().extendMarkRange("link").unsetLink().run();
    setBubblePanel("none");
  };

  const scrollToHeading = (headingIndex: number) => {
    if (!editor) return;
    const target =
      editor.view.dom.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")[headingIndex];
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
    setOutlineOpen(false);
  };

  const handleSurfaceKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (!editor) return;
    const mac = isMacPlatform(navigator.platform);
    const mod = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;

    if (event.key === "Escape" && bubblePanel !== "none") {
      event.preventDefault();
      setBubblePanel("none");
      editor.commands.focus();
      return;
    }

    if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "s") {
      if (!props.readOnly) {
        event.preventDefault();
        props.onFlushSave?.();
      }
      return;
    }

    if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "a") {
      const target = event.target;
      if (!(target instanceof Node) || !event.currentTarget.contains(target)) return;
      if (
        (target instanceof HTMLInputElement && target.type !== "checkbox") ||
        target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      if (
        !props.readOnly &&
        target instanceof Element &&
        target.closest('[contenteditable="true"]') &&
        !(target instanceof HTMLInputElement)
      ) {
        // ProseMirror natively selects only the editor document when focused inside contenteditable.
        return;
      }
      event.preventDefault();
      if (!props.readOnly) {
        editor.commands.focus();
        editor.commands.selectAll();
      } else {
        window.getSelection()?.selectAllChildren(editor.view.dom);
      }
    }
  };

  if (!editor) return null;

  const showAiEdit = Boolean(props.threadRef);
  const showFormatting = !props.readOnly && !isInCodeBlock;
  const hasExistingLink = editor.isActive("link");
  const placeholderText = gt("Start writing…");

  return (
    <MarkdownReadOnlyContext value={props.readOnly}>
      <MarkdownDocumentAssetContext value={props.asset ?? null}>
        <div
          className="@container relative flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
          data-markdown-document-surface
          onKeyDown={handleSurfaceKeyDown}
        >
          <BubbleMenu
            pluginKey={MARKDOWN_BUBBLE_MENU_KEY}
            editor={editor}
            appendTo={getBubbleMenuAppendTarget}
            options={BUBBLE_MENU_OPTIONS}
            shouldShow={shouldShowBubbleMenu}
            updateDelay={80}
            className="z-[120]"
          >
            <div
              data-testid="markdown-bubble-toolbar"
              className="dropdown-glass relative flex items-center gap-0.5 rounded-lg border border-border/75 p-1 text-popover-foreground shadow-lg shadow-black/15 dark:shadow-black/50"
            >
              {bubblePanel === "link" && showFormatting ? (
                <form
                  className="flex items-center gap-1 px-1"
                  onSubmit={(event) => {
                    event.preventDefault();
                    applyLinkDraft();
                  }}
                >
                  <input
                    ref={linkInputRef}
                    type="text"
                    value={linkDraft}
                    onChange={(event) => setLinkDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        event.preventDefault();
                        setBubblePanel("none");
                        editor.commands.focus();
                      }
                    }}
                    placeholder={gt("Paste or type a link…")}
                    aria-label={gt("Link URL")}
                    className="h-6 w-52 rounded-sm bg-transparent px-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
                  />
                  <button
                    type="submit"
                    aria-label={gt("Apply link")}
                    className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-sm bg-accent px-2 text-xs font-medium text-foreground transition-colors hover:bg-accent/80"
                  >
                    <CheckIcon className="size-3" />
                  </button>
                  {hasExistingLink ? (
                    <button
                      type="button"
                      aria-label={gt("Remove link")}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={removeActiveLink}
                      className="inline-flex size-6 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-destructive"
                    >
                      <UnlinkIcon className="size-3.5" />
                    </button>
                  ) : null}
                </form>
              ) : (
                <>
                  {showAiEdit ? (
                    <div className="relative">
                      {props.readOnly ? (
                        <button
                          type="button"
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => sendSelectionAction("ask")}
                          className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium text-foreground transition-colors hover:bg-accent"
                        >
                          <SquarePenIcon className="size-3.5 text-muted-foreground" />
                          <span>
                            <T>Ask AI</T>
                          </span>
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            aria-expanded={bubblePanel === "ai"}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() =>
                              setBubblePanel((current) => (current === "ai" ? "none" : "ai"))
                            }
                            className={cn(
                              "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium text-foreground transition-colors hover:bg-accent",
                              bubblePanel === "ai" && "bg-accent",
                            )}
                          >
                            <SquarePenIcon className="size-3.5 text-muted-foreground" />
                            <span>
                              <T>AI Edit</T>
                            </span>
                          </button>
                          {bubblePanel === "ai" ? (
                            <div
                              role="menu"
                              aria-label={gt("AI Edit")}
                              className="dropdown-glass absolute top-full left-0 z-10 mt-1.5 min-w-36 rounded-lg border border-border/75 p-1 shadow-lg shadow-black/20 dark:shadow-black/55"
                            >
                              <BubbleDropdownItem onClick={() => sendSelectionAction("polish")}>
                                <T>Polish</T>
                              </BubbleDropdownItem>
                              <BubbleDropdownItem onClick={() => sendSelectionAction("shorten")}>
                                <T>Shorten</T>
                              </BubbleDropdownItem>
                              <BubbleDropdownItem onClick={() => sendSelectionAction("expand")}>
                                <T>Expand</T>
                              </BubbleDropdownItem>
                              <div className="my-1 h-px bg-border/70" />
                              <BubbleDropdownItem onClick={() => sendSelectionAction("ask")}>
                                <T>Ask AI</T>
                              </BubbleDropdownItem>
                            </div>
                          ) : null}
                        </>
                      )}
                    </div>
                  ) : null}

                  {showAiEdit && showFormatting ? (
                    <span className="mx-0.5 h-4 w-px bg-border/80" aria-hidden />
                  ) : null}

                  {showFormatting ? (
                    <>
                      <div className="relative">
                        <button
                          type="button"
                          aria-label={gt("Text style")}
                          aria-expanded={bubblePanel === "block"}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() =>
                            setBubblePanel((current) => (current === "block" ? "none" : "block"))
                          }
                          className={cn(
                            "inline-flex h-7 cursor-pointer items-center gap-0.5 rounded-md px-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
                            bubblePanel === "block" && "bg-accent text-foreground",
                          )}
                        >
                          <span className="min-w-4 text-center font-semibold">
                            {activeBlockBadge(editor)}
                          </span>
                          <ChevronDownIcon className="size-3 opacity-70" />
                        </button>
                        {bubblePanel === "block" ? (
                          <div
                            role="menu"
                            aria-label={gt("Text style")}
                            className="dropdown-glass absolute top-full left-0 z-10 mt-1.5 min-w-40 rounded-lg border border-border/75 p-1 shadow-lg shadow-black/20 dark:shadow-black/55"
                          >
                            <BubbleDropdownItem
                              active={
                                editor.isActive("paragraph") &&
                                !editor.isActive("bulletList") &&
                                !editor.isActive("orderedList") &&
                                !editor.isActive("taskList") &&
                                !editor.isActive("blockquote")
                              }
                              icon={<PilcrowIcon className="size-3.5" />}
                              onClick={() => {
                                editor.chain().focus().setParagraph().run();
                                setBubblePanel("none");
                              }}
                            >
                              <T>Text</T>
                            </BubbleDropdownItem>
                            <BubbleDropdownItem
                              active={editor.isActive("heading", { level: 1 })}
                              icon={<Heading1Icon className="size-3.5" />}
                              onClick={() => {
                                editor.chain().focus().toggleHeading({ level: 1 }).run();
                                setBubblePanel("none");
                              }}
                            >
                              <T>Heading 1</T>
                            </BubbleDropdownItem>
                            <BubbleDropdownItem
                              active={editor.isActive("heading", { level: 2 })}
                              icon={<Heading2Icon className="size-3.5" />}
                              onClick={() => {
                                editor.chain().focus().toggleHeading({ level: 2 }).run();
                                setBubblePanel("none");
                              }}
                            >
                              <T>Heading 2</T>
                            </BubbleDropdownItem>
                            <BubbleDropdownItem
                              active={editor.isActive("heading", { level: 3 })}
                              icon={<Heading3Icon className="size-3.5" />}
                              onClick={() => {
                                editor.chain().focus().toggleHeading({ level: 3 }).run();
                                setBubblePanel("none");
                              }}
                            >
                              <T>Heading 3</T>
                            </BubbleDropdownItem>
                            <div className="my-1 h-px bg-border/70" />
                            <BubbleDropdownItem
                              active={editor.isActive("bulletList")}
                              icon={<ListIcon className="size-3.5" />}
                              onClick={() => {
                                editor.chain().focus().toggleBulletList().run();
                                setBubblePanel("none");
                              }}
                            >
                              <T>Bullet list</T>
                            </BubbleDropdownItem>
                            <BubbleDropdownItem
                              active={editor.isActive("orderedList")}
                              icon={<ListOrderedIcon className="size-3.5" />}
                              onClick={() => {
                                editor.chain().focus().toggleOrderedList().run();
                                setBubblePanel("none");
                              }}
                            >
                              <T>Numbered list</T>
                            </BubbleDropdownItem>
                            <BubbleDropdownItem
                              active={editor.isActive("taskList")}
                              icon={<CheckSquareIcon className="size-3.5" />}
                              onClick={() => {
                                editor.chain().focus().toggleTaskList().run();
                                setBubblePanel("none");
                              }}
                            >
                              <T>Task list</T>
                            </BubbleDropdownItem>
                            <BubbleDropdownItem
                              active={editor.isActive("blockquote")}
                              icon={<QuoteIcon className="size-3.5" />}
                              onClick={() => {
                                editor.chain().focus().toggleBlockquote().run();
                                setBubblePanel("none");
                              }}
                            >
                              <T>Blockquote</T>
                            </BubbleDropdownItem>
                            <BubbleDropdownItem
                              active={editor.isActive("codeBlock")}
                              icon={<Code2Icon className="size-3.5" />}
                              onClick={() => {
                                editor.chain().focus().toggleCodeBlock().run();
                                setBubblePanel("none");
                              }}
                            >
                              <T>Code block</T>
                            </BubbleDropdownItem>
                          </div>
                        ) : null}
                      </div>

                      <BubbleIconButton
                        label={gt("Bold")}
                        active={editor.isActive("bold")}
                        onClick={() => editor.chain().focus().toggleBold().run()}
                      >
                        <BoldIcon className="size-3.5" />
                      </BubbleIconButton>
                      <BubbleIconButton
                        label={gt("Italic")}
                        active={editor.isActive("italic")}
                        onClick={() => editor.chain().focus().toggleItalic().run()}
                      >
                        <ItalicIcon className="size-3.5" />
                      </BubbleIconButton>
                      <BubbleIconButton
                        label={gt("Underline")}
                        active={editor.isActive("underline")}
                        onClick={() => editor.chain().focus().toggleUnderline().run()}
                      >
                        <UnderlineIcon className="size-3.5" />
                      </BubbleIconButton>
                      <BubbleIconButton
                        label={gt("Strikethrough")}
                        active={editor.isActive("strike")}
                        onClick={() => editor.chain().focus().toggleStrike().run()}
                      >
                        <StrikethroughIcon className="size-3.5" />
                      </BubbleIconButton>
                      <BubbleIconButton
                        label={gt("Link")}
                        active={hasExistingLink}
                        onClick={openLinkPanel}
                      >
                        <Link2Icon className="size-3.5" />
                      </BubbleIconButton>
                      <BubbleIconButton
                        label={gt("Inline code")}
                        active={editor.isActive("code")}
                        onClick={() => editor.chain().focus().toggleCode().run()}
                      >
                        <CodeIcon className="size-3.5" />
                      </BubbleIconButton>
                    </>
                  ) : null}
                </>
              )}
            </div>
          </BubbleMenu>

          {headings.length >= 2 ? (
            <div
              className="absolute top-6 right-3 z-20 hidden @lg:block"
              onMouseEnter={() => setOutlineOpen(true)}
              onMouseLeave={() => setOutlineOpen(false)}
            >
              <button
                type="button"
                aria-label={gt("Document outline")}
                aria-expanded={outlineOpen}
                onClick={() => setOutlineOpen((open) => !open)}
                className="flex cursor-pointer flex-col items-end gap-1.5 rounded-md p-1.5 opacity-45 transition-opacity hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
              >
                {headings.slice(0, 18).map((heading) => (
                  <span
                    key={heading.index}
                    className={cn(
                      "block h-0.5 rounded-full bg-foreground/70",
                      heading.level === 1 ? "w-3.5" : heading.level === 2 ? "w-2.5" : "w-1.5",
                    )}
                  />
                ))}
              </button>
              {outlineOpen ? (
                <nav
                  aria-label={gt("Document outline")}
                  className="dropdown-glass absolute top-0 right-0 z-30 max-h-80 w-56 overflow-y-auto rounded-lg border border-border/75 p-1.5 shadow-lg shadow-black/20 dark:shadow-black/55"
                >
                  {headings.map((heading) => (
                    <button
                      key={heading.index}
                      type="button"
                      onClick={() => scrollToHeading(heading.index)}
                      className={cn(
                        "block w-full cursor-pointer truncate rounded-sm py-1 pr-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
                        heading.level === 1
                          ? "pl-2 font-medium text-foreground"
                          : heading.level === 2
                            ? "pl-4"
                            : "pl-6",
                      )}
                    >
                      {heading.text}
                    </button>
                  ))}
                </nav>
              ) : null}
            </div>
          ) : null}

          <ScrollArea
            ref={scrollContainerRef}
            className="min-h-0 flex-1"
            onScrollCapture={() => {
              if (!editor || editor.state.selection.empty) return;
              const viewport = scrollContainerRef.current;
              const selection = window.getSelection();
              if (viewport && selection && selection.rangeCount > 0) {
                const selRect = selection.getRangeAt(0).getBoundingClientRect();
                const viewRect = viewport.getBoundingClientRect();
                if (selRect.bottom < viewRect.top || selRect.top > viewRect.bottom) {
                  editor.view.dispatch(editor.state.tr.setMeta(MARKDOWN_BUBBLE_MENU_KEY, "hide"));
                  return;
                }
              }
              editor.view.dispatch(
                editor.state.tr.setMeta(MARKDOWN_BUBBLE_MENU_KEY, "updatePosition"),
              );
            }}
            onMouseDown={(event) => {
              if (props.readOnly) return;
              const target = event.target as HTMLElement;
              if (target.closest("[data-markdown-editor]")) return;
              event.preventDefault();
              editor.commands.focus("end");
            }}
          >
            <div className="relative mx-auto min-h-full w-full max-w-3xl px-6 py-7 sm:px-10 sm:py-9">
              {!props.readOnly && isEmptyDocument ? (
                <span
                  aria-hidden
                  className="markdown-document-placeholder pointer-events-none absolute top-7 left-6 text-placeholder select-none sm:top-9 sm:left-10"
                >
                  {placeholderText}
                </span>
              ) : null}
              <EditorContent editor={editor} />
            </div>
          </ScrollArea>

          <div
            data-testid="markdown-document-footer"
            className="flex h-7 shrink-0 items-center justify-between border-t border-border/40 bg-background px-4 text-2xs text-muted-foreground/75 tabular-nums select-none"
          >
            <span>{props.readOnly ? <T>Read-only</T> : null}</span>
            <span>
              {selectedChars > 0
                ? gt("{selected} / {total} chars", {
                    selected: selectedChars.toLocaleString(),
                    total: totalChars.toLocaleString(),
                  })
                : gt("{count} chars", { count: totalChars.toLocaleString() })}
            </span>
          </div>
        </div>
      </MarkdownDocumentAssetContext>
    </MarkdownReadOnlyContext>
  );
}

function BubbleIconButton(props: {
  readonly label: string;
  readonly active?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={props.label}
            aria-pressed={props.active}
            onMouseDown={(event) => event.preventDefault()}
            onClick={props.onClick}
            className={cn(
              "inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
              props.active && "bg-accent text-foreground",
            )}
          />
        }
      >
        {props.children}
      </TooltipTrigger>
      <TooltipPopup side="top">{props.label}</TooltipPopup>
    </Tooltip>
  );
}

function BubbleDropdownItem(props: {
  readonly active?: boolean;
  readonly icon?: ReactNode;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onMouseDown={(event) => event.preventDefault()}
      onClick={props.onClick}
      className={cn(
        "flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-left text-xs text-foreground transition-colors hover:bg-accent",
        props.active && "bg-accent/70 font-medium",
      )}
    >
      {props.icon ? <span className="shrink-0 text-muted-foreground">{props.icon}</span> : null}
      <span className="min-w-0 flex-1 truncate">{props.children}</span>
      {props.active ? <CheckIcon className="size-3 shrink-0 text-muted-foreground" /> : null}
    </button>
  );
}
