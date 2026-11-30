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
import { createContext, use, useState } from "react";

import { useAssetUrlState } from "~/assets/assetUrls";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import { workspaceAssetResource } from "./filePreviewMode";

export interface MarkdownDocumentAssetInfo {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly relativePath: string;
  readonly threadRef: ScopedThreadRef | null;
  readonly draft: boolean;
  readonly workspaceMutationId: string | null;
}

export const MarkdownDocumentAssetContext = createContext<MarkdownDocumentAssetInfo | null>(null);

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
