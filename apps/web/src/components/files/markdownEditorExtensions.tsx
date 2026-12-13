import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { resolvePathLinkTarget } from "@t3tools/shared/fileLinks";
import { Node, mergeAttributes } from "@tiptap/core";
import CodeBlock from "@tiptap/extension-code-block";
import TaskItem from "@tiptap/extension-task-item";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from "@tiptap/react";
import { useGT } from "gt-react";
import { CheckIcon, CopyIcon, ImageIcon, WrapTextIcon } from "lucide-react";
import {
  createContext,
  use,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";

import { useAssetUrlState } from "~/assets/assetUrls";
import { MarkdownMath } from "~/components/chat/MarkdownMath";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn, isMacPlatform } from "~/lib/utils";
import { workspaceAssetResource } from "./filePreviewMode";
import { serializeBlockMathMarkdown, serializeInlineMathMarkdown } from "./markdownCanvas.logic";

export interface MarkdownDocumentAssetInfo {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly relativePath: string;
  readonly threadRef: ScopedThreadRef | null;
  readonly draft: boolean;
  readonly workspaceMutationId: string | null;
}

export const MarkdownDocumentAssetContext = createContext<MarkdownDocumentAssetInfo | null>(null);
export const MarkdownReadOnlyContext = createContext<boolean>(false);

const PLAIN_WRAP_LANGUAGES = new Set(["", "text", "txt", "plain", "plaintext"]);

function MarkdownCodeBlockView({ node }: NodeViewProps) {
  const gt = useGT();
  const rawLanguage = typeof node.attrs.language === "string" ? node.attrs.language.trim() : "";
  const displayLanguage = rawLanguage || "text";
  const [wrapped, setWrapped] = useState(() => PLAIN_WRAP_LANGUAGES.has(rawLanguage.toLowerCase()));
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  return (
    <NodeViewWrapper
      className="markdown-doc-codeblock"
      data-language={displayLanguage}
      data-wrap={wrapped ? "true" : undefined}
    >
      <div className="markdown-doc-codeblock-header" contentEditable={false}>
        <span className="truncate font-mono text-2xs">{displayLanguage}</span>
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            aria-label={wrapped ? gt("Disable word wrap") : gt("Enable word wrap")}
            aria-pressed={wrapped}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setWrapped((current) => !current)}
            className={cn(
              "inline-flex size-6 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
              wrapped && "bg-accent/70 text-foreground",
            )}
          >
            <WrapTextIcon className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label={isCopied ? gt("Copied") : gt("Copy code")}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => copyToClipboard(node.textContent, undefined)}
            className="inline-flex size-6 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            {isCopied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
          </button>
        </div>
      </div>
      <pre>
        <NodeViewContent<"code"> as="code" />
      </pre>
    </NodeViewWrapper>
  );
}

export const MarkdownCodeBlock = CodeBlock.extend({
  addNodeView() {
    return ReactNodeViewRenderer(MarkdownCodeBlockView);
  },
});

const VISUALLY_HIDDEN_CSS =
  "position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0;";

/**
 * Extends Tiptap's TaskItem so read-only / truncated Markdown documents render real
 * disabled + readOnly checkboxes (matching accessibility and write-guard invariants).
 */
export const MarkdownTaskItem = TaskItem.extend({
  addNodeView() {
    return ({ node, HTMLAttributes, getPos, editor }) => {
      const listItem = document.createElement("li");
      const checkboxWrapper = document.createElement("label");
      const checkboxStyler = document.createElement("span");
      const checkbox = document.createElement("input");
      const content = document.createElement("div");

      checkboxStyler.style.cssText = VISUALLY_HIDDEN_CSS;
      checkboxWrapper.contentEditable = "false";
      checkbox.type = "checkbox";

      const syncCheckboxState = (currentNode: typeof node) => {
        const checked = currentNode.attrs.checked === true;
        const readOnly = !editor.isEditable;
        const label =
          currentNode.textContent.trim() || (checked ? "Completed task" : "Incomplete task");
        listItem.dataset.checked = String(checked);
        checkbox.checked = checked;
        checkbox.disabled = readOnly;
        checkbox.readOnly = readOnly;
        checkbox.setAttribute("aria-label", label);
        checkboxStyler.textContent = label;
      };

      syncCheckboxState(node);

      checkbox.addEventListener("mousedown", (event) => {
        if (editor.isEditable) event.preventDefault();
      });

      checkbox.addEventListener("change", (event) => {
        const target = event.target as HTMLInputElement;
        if (!editor.isEditable) {
          target.checked = !target.checked;
          return;
        }
        const checked = target.checked;
        if (typeof getPos === "function") {
          editor
            .chain()
            .focus(undefined, { scrollIntoView: false })
            .command(({ tr }) => {
              const position = getPos();
              if (typeof position !== "number") return false;
              const currentNode = tr.doc.nodeAt(position);
              if (!currentNode) return false;
              tr.setNodeMarkup(position, undefined, {
                ...currentNode.attrs,
                checked,
              });
              return true;
            })
            .run();
        }
      });

      for (const [key, value] of Object.entries(this.options.HTMLAttributes)) {
        if (value !== null && value !== undefined) listItem.setAttribute(key, String(value));
      }
      for (const [key, value] of Object.entries(HTMLAttributes)) {
        if (value !== null && value !== undefined) listItem.setAttribute(key, String(value));
      }
      listItem.dataset.type = "taskItem";
      checkboxWrapper.append(checkbox, checkboxStyler);
      listItem.append(checkboxWrapper, content);

      return {
        dom: listItem,
        contentDOM: content,
        update: (updatedNode) => {
          if (updatedNode.type !== this.type) return false;
          syncCheckboxState(updatedNode);
          return true;
        },
      };
    };
  },
}).configure({ nested: true });

function parseTableCellAlign(element: HTMLElement): string | null {
  const attr = element.getAttribute("data-align") ?? element.style.textAlign;
  if (attr === "left" || attr === "center" || attr === "right") return attr;
  return null;
}

export const MarkdownTable = Node.create({
  name: "table",
  group: "block",
  content: "tableRow+",
  isolating: true,
  parseHTML() {
    return [{ tag: "table" }];
  },
  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      { class: "markdown-doc-table-wrap" },
      ["table", mergeAttributes(HTMLAttributes), ["tbody", 0]],
    ];
  },
});

export const MarkdownTableRow = Node.create({
  name: "tableRow",
  content: "(tableHeader | tableCell)+",
  parseHTML() {
    return [{ tag: "tr" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["tr", mergeAttributes(HTMLAttributes), 0];
  },
});

export const MarkdownTableHeader = Node.create({
  name: "tableHeader",
  content: "block+",
  isolating: true,
  addAttributes() {
    return {
      textAlign: {
        default: null,
        parseHTML: (element) => parseTableCellAlign(element),
        renderHTML: (attributes) =>
          typeof attributes.textAlign === "string"
            ? {
                "data-align": attributes.textAlign,
                style: `text-align: ${attributes.textAlign}`,
              }
            : {},
      },
    };
  },
  parseHTML() {
    return [{ tag: "th" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["th", mergeAttributes(HTMLAttributes), 0];
  },
});

export const MarkdownTableCell = Node.create({
  name: "tableCell",
  content: "block+",
  isolating: true,
  addAttributes() {
    return {
      textAlign: {
        default: null,
        parseHTML: (element) => parseTableCellAlign(element),
        renderHTML: (attributes) =>
          typeof attributes.textAlign === "string"
            ? {
                "data-align": attributes.textAlign,
                style: `text-align: ${attributes.textAlign}`,
              }
            : {},
      },
    };
  },
  parseHTML() {
    return [{ tag: "td" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["td", mergeAttributes(HTMLAttributes), 0];
  },
});

function isExternalImageUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

function WorkspaceResolvedMarkdownImage(props: {
  readonly asset: MarkdownDocumentAssetInfo;
  readonly markdownSrc: string;
  readonly alt: string;
}) {
  const lastSeparator = Math.max(
    props.asset.relativePath.lastIndexOf("/"),
    props.asset.relativePath.lastIndexOf("\\"),
  );
  const imageBaseDir =
    lastSeparator >= 0
      ? resolvePathLinkTarget(props.asset.relativePath.slice(0, lastSeparator), props.asset.cwd)
      : props.asset.cwd;
  const absolutePath = resolvePathLinkTarget(props.markdownSrc, imageBaseDir);
  const resource = workspaceAssetResource({
    kind: "workspace-file",
    threadRef: props.asset.threadRef,
    draft: props.asset.draft,
    workspaceRoot: props.asset.cwd,
    absolutePath,
  });
  const assetUrl = useAssetUrlState(props.asset.environmentId, resource);
  const [failed, setFailed] = useState(false);

  if (assetUrl._tag !== "Success" || failed) {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground">
        <ImageIcon className="size-3.5 shrink-0" />
        <span className="truncate">{props.alt || props.markdownSrc}</span>
      </span>
    );
  }

  const revisionSuffix =
    props.asset.workspaceMutationId === null
      ? ""
      : `${assetUrl.url.includes("?") ? "&" : "?"}workspace-revision=${encodeURIComponent(props.asset.workspaceMutationId)}`;
  return (
    <img
      src={`${assetUrl.url}${revisionSuffix}`}
      alt={props.alt}
      className="my-2 max-w-full rounded-lg border border-border/50"
      onError={() => setFailed(true)}
    />
  );
}

function MarkdownImageView({ node }: NodeViewProps) {
  const asset = use(MarkdownDocumentAssetContext);
  const markdownSrc =
    typeof node.attrs.markdownSrc === "string" && node.attrs.markdownSrc.length > 0
      ? node.attrs.markdownSrc
      : typeof node.attrs.src === "string"
        ? node.attrs.src
        : "";
  const alt = typeof node.attrs.alt === "string" ? node.attrs.alt : "";
  const [failed, setFailed] = useState(false);

  if (!markdownSrc) return null;

  return (
    <NodeViewWrapper as="span" className="inline-block max-w-full align-middle">
      {isExternalImageUrl(markdownSrc) ? (
        failed ? (
          <span className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground">
            <ImageIcon className="size-3.5 shrink-0" />
            <span className="truncate">{alt || markdownSrc}</span>
          </span>
        ) : (
          <img
            src={markdownSrc}
            alt={alt}
            className="my-2 max-w-full rounded-lg border border-border/50"
            onError={() => setFailed(true)}
          />
        )
      ) : asset && asset.cwd ? (
        <WorkspaceResolvedMarkdownImage asset={asset} markdownSrc={markdownSrc} alt={alt} />
      ) : (
        <span className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground">
          <ImageIcon className="size-3.5 shrink-0" />
          <span className="truncate">{alt || markdownSrc}</span>
        </span>
      )}
    </NodeViewWrapper>
  );
}

export const MarkdownImage = Node.create({
  name: "image",
  inline: true,
  group: "inline",
  atom: true,
  draggable: false,
  addAttributes() {
    return {
      src: {
        default: null,
        parseHTML: (element) => element.getAttribute("src"),
      },
      markdownSrc: {
        default: null,
        parseHTML: (element) =>
          element.getAttribute("data-markdown-src") ?? element.getAttribute("src"),
        renderHTML: (attributes) =>
          typeof attributes.markdownSrc === "string"
            ? { "data-markdown-src": attributes.markdownSrc }
            : {},
      },
      alt: {
        default: "",
        parseHTML: (element) => element.getAttribute("alt") ?? "",
      },
    };
  },
  parseHTML() {
    return [{ tag: "img[src]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["img", mergeAttributes(HTMLAttributes)];
  },
  addNodeView() {
    return ReactNodeViewRenderer(MarkdownImageView);
  },
});

function isMathEditorControlEvent({ event }: { readonly event: Event }): boolean {
  return (
    event.target instanceof Element && event.target.closest("[data-math-editor-control]") !== null
  );
}

function focusMathInputOnMount(element: HTMLInputElement | HTMLTextAreaElement | null): void {
  if (!element) return;
  element.focus();
  const end = element.value.length;
  element.setSelectionRange(end, end);
}

function MathBlockDraftEditor(props: {
  readonly draft: string;
  readonly label: string;
  readonly onDraftChange: (next: string) => void;
  readonly onCommit: (restoreFocus: boolean) => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const rows = Math.min(12, Math.max(2, props.draft.split("\n").length));
  const mac = isMacPlatform(navigator.platform);
  const commitHint = mac ? "⌘↵" : "Ctrl+↵";

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    const mod = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      props.onCancel();
      return;
    }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      event.stopPropagation();
      props.onCommit(true);
      return;
    }
    if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "s") {
      props.onCommit(true);
    }
  };

  const handleBlur = (event: ReactFocusEvent<HTMLTextAreaElement>) => {
    const container = event.currentTarget.closest("[data-math-editor-control]");
    if (event.relatedTarget instanceof Node && container?.contains(event.relatedTarget)) return;
    props.onCommit(false);
  };

  return (
    <span
      data-math-editor-control="true"
      className="block overflow-hidden rounded-xl border border-border/80 bg-background"
    >
      {props.draft.trim() ? (
        <span className="block border-b border-border/60 px-4 py-3">
          <MarkdownMath tex={props.draft} display focusable={false} />
        </span>
      ) : null}
      <textarea
        ref={focusMathInputOnMount}
        value={props.draft}
        rows={rows}
        spellCheck={false}
        placeholder="x^2 + y^2 = z^2"
        aria-label={props.label}
        onChange={(event) => props.onDraftChange(event.target.value)}
        onKeyDown={handleKeyDown}
        onBlur={handleBlur}
        className="block w-full resize-none bg-transparent px-4 py-2.5 font-mono text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus:outline-none"
      />
      <span className="flex items-center justify-between gap-2 border-t border-border/60 bg-muted/25 px-3 py-1.5">
        <span className="font-mono text-2xs text-muted-foreground">
          {`${props.label} · ${commitHint}`}
        </span>
        <span className="flex items-center gap-1">
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={props.onCancel}
            className="inline-flex h-6 cursor-pointer items-center rounded-sm px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            {gt("Cancel")}
          </button>
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => props.onCommit(true)}
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-sm bg-accent px-2 text-xs font-medium text-foreground transition-colors hover:bg-accent/80"
          >
            <CheckIcon className="size-3" />
            <span>{gt("Done")}</span>
          </button>
        </span>
      </span>
    </span>
  );
}

function MarkdownInlineMathView({
  node,
  selected,
  editor,
  getPos,
  updateAttributes,
  deleteNode,
}: NodeViewProps) {
  const gt = useGT();
  const readOnly = use(MarkdownReadOnlyContext);
  const isEditable = !readOnly && editor.isEditable;
  const tex = typeof node.attrs.tex === "string" ? node.attrs.tex : "";
  const display = node.attrs.display === true;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(tex);
  const closedRef = useRef(false);
  const isEditing = editing && isEditable;

  const focusAfterNode = () => {
    const pos = typeof getPos === "function" ? getPos() : undefined;
    if (typeof pos === "number") {
      editor.commands.focus(pos + node.nodeSize);
    } else {
      editor.commands.focus();
    }
  };

  const startEditing = (event: ReactMouseEvent<HTMLElement>) => {
    if (!isEditable) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    closedRef.current = false;
    setDraft(tex);
    setEditing(true);
  };

  const cancelEditing = () => {
    if (closedRef.current) return;
    closedRef.current = true;
    setEditing(false);
    focusAfterNode();
  };

  const commitEditing = (restoreFocus: boolean) => {
    if (closedRef.current) return;
    closedRef.current = true;
    setEditing(false);
    const normalized = display ? draft.replace(/^\n+|\n+$/g, "") : draft.trim();
    if (!normalized.trim()) {
      deleteNode();
      if (restoreFocus) editor.commands.focus();
      return;
    }
    if (normalized !== tex) {
      updateAttributes({ tex: normalized });
    }
    if (restoreFocus) focusAfterNode();
  };

  const useMultilineEditor = display || draft.includes("\n");

  if (isEditing && useMultilineEditor) {
    return (
      <NodeViewWrapper
        as="span"
        className="markdown-doc-math-inline-display"
        contentEditable={false}
      >
        <MathBlockDraftEditor
          draft={draft}
          label={gt("Display equation")}
          onDraftChange={setDraft}
          onCommit={commitEditing}
          onCancel={cancelEditing}
        />
      </NodeViewWrapper>
    );
  }

  if (isEditing) {
    return (
      <NodeViewWrapper
        as="span"
        data-math-editor-control="true"
        className="inline-flex items-center gap-0.5 rounded-md border border-border/80 bg-background px-1 py-0.5 align-middle"
        contentEditable={false}
      >
        <input
          ref={focusMathInputOnMount}
          type="text"
          value={draft}
          size={Math.min(60, Math.max(draft.length + 1, 6))}
          spellCheck={false}
          placeholder="x^2"
          aria-label={gt("Inline equation")}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            const mac = isMacPlatform(navigator.platform);
            const mod = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              cancelEditing();
              return;
            }
            if (event.key === "Enter") {
              event.preventDefault();
              event.stopPropagation();
              commitEditing(true);
              return;
            }
            if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "s") {
              commitEditing(true);
            }
          }}
          onBlur={(event) => {
            const container = event.currentTarget.closest("[data-math-editor-control]");
            if (event.relatedTarget instanceof Node && container?.contains(event.relatedTarget)) {
              return;
            }
            commitEditing(false);
          }}
          className="h-5 min-w-12 bg-transparent px-1 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
        />
        <button
          type="button"
          aria-label={gt("Done")}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => commitEditing(true)}
          className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm bg-accent text-foreground transition-colors hover:bg-accent/80"
        >
          <CheckIcon className="size-3" />
        </button>
      </NodeViewWrapper>
    );
  }

  return (
    <NodeViewWrapper
      as="span"
      className={display ? "markdown-doc-math-inline-display" : "markdown-doc-math-inline"}
      data-editable={isEditable ? "true" : undefined}
      data-selected={selected ? "true" : undefined}
      contentEditable={false}
      onClick={startEditing}
    >
      <MarkdownMath tex={tex} display={display} focusable={false} />
    </NodeViewWrapper>
  );
}

function MarkdownMathBlockView({
  node,
  selected,
  editor,
  getPos,
  updateAttributes,
  deleteNode,
}: NodeViewProps) {
  const gt = useGT();
  const readOnly = use(MarkdownReadOnlyContext);
  const isEditable = !readOnly && editor.isEditable;
  const tex = typeof node.attrs.tex === "string" ? node.attrs.tex : "";
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(tex);
  const closedRef = useRef(false);
  const isEditing = editing && isEditable;

  const focusAfterNode = () => {
    const pos = typeof getPos === "function" ? getPos() : undefined;
    if (typeof pos === "number") {
      editor.commands.focus(pos + node.nodeSize);
    } else {
      editor.commands.focus();
    }
  };

  const startEditing = (event: ReactMouseEvent<HTMLElement>) => {
    if (!isEditable) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    closedRef.current = false;
    setDraft(tex);
    setEditing(true);
  };

  const cancelEditing = () => {
    if (closedRef.current) return;
    closedRef.current = true;
    setEditing(false);
    focusAfterNode();
  };

  const commitEditing = (restoreFocus: boolean) => {
    if (closedRef.current) return;
    closedRef.current = true;
    setEditing(false);
    const normalized = draft.replace(/^\n+|\n+$/g, "");
    if (!normalized.trim()) {
      deleteNode();
      if (restoreFocus) editor.commands.focus();
      return;
    }
    if (normalized !== tex) {
      updateAttributes({ tex: normalized });
    }
    if (restoreFocus) focusAfterNode();
  };

  if (isEditing) {
    return (
      <NodeViewWrapper as="div" className="my-3" contentEditable={false}>
        <MathBlockDraftEditor
          draft={draft}
          label={gt("Display equation")}
          onDraftChange={setDraft}
          onCommit={commitEditing}
          onCancel={cancelEditing}
        />
      </NodeViewWrapper>
    );
  }

  return (
    <NodeViewWrapper
      as="div"
      className="markdown-doc-math-block"
      data-editable={isEditable ? "true" : undefined}
      data-selected={selected ? "true" : undefined}
      contentEditable={false}
      onClick={startEditing}
    >
      <MarkdownMath tex={tex} display focusable={false} />
    </NodeViewWrapper>
  );
}

export const MarkdownInlineMath = Node.create({
  name: "inlineMath",
  inline: true,
  group: "inline",
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return {
      tex: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-tex") ?? "",
        renderHTML: (attributes) => ({
          "data-tex": typeof attributes.tex === "string" ? attributes.tex : "",
        }),
      },
      display: {
        default: false,
        parseHTML: (element) => element.getAttribute("data-display") === "true",
        renderHTML: (attributes) => ({
          "data-display": attributes.display === true ? "true" : "false",
        }),
      },
      delimiter: {
        default: "dollar",
        parseHTML: (element) => element.getAttribute("data-delimiter") ?? "dollar",
        renderHTML: (attributes) => ({
          "data-delimiter":
            typeof attributes.delimiter === "string" ? attributes.delimiter : "dollar",
        }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'span[data-type="inlineMath"]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["span", mergeAttributes({ "data-type": "inlineMath" }, HTMLAttributes)];
  },
  renderText({ node }) {
    return serializeInlineMathMarkdown(
      typeof node.attrs.tex === "string" ? node.attrs.tex : "",
      node.attrs.delimiter,
      node.attrs.display,
    );
  },
  extendNodeSchema(extension) {
    if (extension.name !== this.name) return {};
    return {
      leafText: (node: { readonly attrs: Record<string, unknown> }) =>
        serializeInlineMathMarkdown(
          typeof node.attrs.tex === "string" ? node.attrs.tex : "",
          node.attrs.delimiter,
          node.attrs.display,
        ),
    };
  },
  addNodeView() {
    return ReactNodeViewRenderer(MarkdownInlineMathView, {
      stopEvent: isMathEditorControlEvent,
      ignoreMutation: () => true,
    });
  },
});

export const MarkdownMathBlock = Node.create({
  name: "mathBlock",
  group: "block",
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return {
      tex: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-tex") ?? "",
        renderHTML: (attributes) => ({
          "data-tex": typeof attributes.tex === "string" ? attributes.tex : "",
        }),
      },
      delimiter: {
        default: "double-dollar-multiline",
        parseHTML: (element) => element.getAttribute("data-delimiter") ?? "double-dollar-multiline",
        renderHTML: (attributes) => ({
          "data-delimiter":
            typeof attributes.delimiter === "string"
              ? attributes.delimiter
              : "double-dollar-multiline",
        }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-type="mathBlock"]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes({ "data-type": "mathBlock" }, HTMLAttributes)];
  },
  renderText({ node }) {
    return serializeBlockMathMarkdown(
      typeof node.attrs.tex === "string" ? node.attrs.tex : "",
      node.attrs.delimiter,
    );
  },
  extendNodeSchema(extension) {
    if (extension.name !== this.name) return {};
    return {
      leafText: (node: { readonly attrs: Record<string, unknown> }) =>
        serializeBlockMathMarkdown(
          typeof node.attrs.tex === "string" ? node.attrs.tex : "",
          node.attrs.delimiter,
        ),
    };
  },
  addNodeView() {
    return ReactNodeViewRenderer(MarkdownMathBlockView, {
      stopEvent: isMathEditorControlEvent,
      ignoreMutation: () => true,
    });
  },
});
