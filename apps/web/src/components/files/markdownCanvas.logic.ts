/**
 * Pure Markdown <-> HTML conversion, document stats, heading outline, and PDF print helpers
 * for the Tiptap Markdown editor. Preserves optional YAML frontmatter verbatim.
 */
import DOMPurify from "dompurify";
import type {
  Blockquote,
  Code,
  Delete,
  Emphasis,
  Heading,
  Image,
  InlineCode,
  Link,
  List,
  ListItem,
  Paragraph,
  PhrasingContent,
  Root,
  RootContent,
  Strong,
  Table,
  TableCell,
  TableRow,
} from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

const FRONTMATTER_REGEX = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/;
const URL_SCHEME_REGEX = /^[a-z][a-z0-9+.-]*:/i;
const OPEN_UNDERLINE_TAG_REGEX = /^<u\s*>$/i;
const CLOSE_UNDERLINE_TAG_REGEX = /^<\/u\s*>$/i;

const markdownParser = unified().use(remarkParse).use(remarkGfm);

export interface SplitFrontmatterResult {
  readonly frontmatter: string;
  readonly body: string;
}

export interface MarkdownDocumentHeading {
  readonly index: number;
  readonly level: 1 | 2 | 3;
  readonly text: string;
}

export function splitMarkdownFrontmatter(markdown: string): SplitFrontmatterResult {
  const match = FRONTMATTER_REGEX.exec(markdown);
  if (!match) return { frontmatter: "", body: markdown };
  return {
    frontmatter: match[0],
    body: markdown.slice(match[0].length),
  };
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function isSafeLinkHref(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith("//")) return false;
  if (
    trimmed.startsWith("/") ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../") ||
    trimmed.startsWith("#")
  ) {
    return true;
  }
  if (!URL_SCHEME_REGEX.test(trimmed)) {
    // Allow relative workspace file paths like `docs/guide.md` while rejecting scheme-prefixed payloads.
    return !/[\u0000-\u001f\u007f]/.test(trimmed);
  }
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:"
    );
  } catch {
    return false;
  }
}

export function normalizeEditableLinkHref(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  const candidate = /^www\./i.test(trimmed) ? `https://${trimmed}` : trimmed;
  return isSafeLinkHref(candidate) ? candidate : null;
}

function computeBalancedUnderlineIndices(
  nodes: ReadonlyArray<PhrasingContent>,
): ReadonlySet<number> {
  const openStack: number[] = [];
  const matched = new Set<number>();
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    if (node?.type !== "html") continue;
    const raw = node.value.trim();
    if (OPEN_UNDERLINE_TAG_REGEX.test(raw)) {
      openStack.push(index);
    } else if (CLOSE_UNDERLINE_TAG_REGEX.test(raw)) {
      const openIndex = openStack.pop();
      if (openIndex !== undefined) {
        matched.add(openIndex);
        matched.add(index);
      }
    }
  }
  return matched;
}

function renderPhrasingNodes(nodes: ReadonlyArray<PhrasingContent>): string {
  const matchedUnderlines = computeBalancedUnderlineIndices(nodes);
  return nodes
    .map((node, index): string => {
      switch (node.type) {
        case "text":
          return escapeHtml(node.value).replaceAll("\n", "<br>");
        case "break":
          return "<br>";
        case "inlineCode":
          return `<code>${escapeHtml((node as InlineCode).value)}</code>`;
        case "strong":
          return `<strong>${renderPhrasingNodes((node as Strong).children)}</strong>`;
        case "emphasis":
          return `<em>${renderPhrasingNodes((node as Emphasis).children)}</em>`;
        case "delete":
          return `<s>${renderPhrasingNodes((node as Delete).children)}</s>`;
        case "link": {
          const link = node as Link;
          const label = renderPhrasingNodes(link.children);
          if (!isSafeLinkHref(link.url)) return label;
          return `<a href="${escapeHtml(link.url)}">${label}</a>`;
        }
        case "image": {
          const img = node as Image;
          const alt = escapeHtml(img.alt ?? "");
          if (!isSafeLinkHref(img.url)) return alt;
          const safeSrc = escapeHtml(img.url);
          return `<img src="${safeSrc}" data-markdown-src="${safeSrc}" alt="${alt}" />`;
        }
        case "html": {
          if (matchedUnderlines.has(index)) {
            return CLOSE_UNDERLINE_TAG_REGEX.test(node.value.trim()) ? "</u>" : "<u>";
          }
          return escapeHtml(node.value);
        }
        default:
          return "children" in node && Array.isArray(node.children)
            ? renderPhrasingNodes(node.children as ReadonlyArray<PhrasingContent>)
            : "value" in node && typeof node.value === "string"
              ? escapeHtml(node.value)
              : "";
      }
    })
    .join("");
}

function renderListItem(item: ListItem, isTaskList: boolean): string {
  const inner = renderBlockNodes(item.children);
  const body = inner || "<p></p>";
  if (isTaskList || typeof item.checked === "boolean") {
    const checked = item.checked === true ? "true" : "false";
    return `<li data-type="taskItem" data-checked="${checked}">${body}</li>`;
  }
  return `<li>${body}</li>`;
}

function renderTable(table: Table): string {
  const rows = table.children as ReadonlyArray<TableRow>;
  if (rows.length === 0) return "";
  const alignments = table.align ?? [];
  const [headerRow, ...bodyRows] = rows;
  const renderCells = (row: TableRow, tag: "th" | "td") =>
    (row.children as ReadonlyArray<TableCell>)
      .map((cell, colIndex) => {
        const align = alignments[colIndex];
        const alignAttr =
          align === "left" || align === "center" || align === "right"
            ? ` data-align="${align}"`
            : "";
        return `<${tag}${alignAttr}>${renderPhrasingNodes(cell.children)}</${tag}>`;
      })
      .join("");
  const headHtml = headerRow ? `<thead><tr>${renderCells(headerRow, "th")}</tr></thead>` : "";
  const bodyHtml =
    bodyRows.length > 0
      ? `<tbody>${bodyRows.map((row) => `<tr>${renderCells(row, "td")}</tr>`).join("")}</tbody>`
      : "";
  return `<table>${headHtml}${bodyHtml}</table>`;
}

function renderBlockNodes(nodes: ReadonlyArray<RootContent>): string {
  return nodes
    .map((node): string => {
      switch (node.type) {
        case "heading": {
          const heading = node as Heading;
          const depth = Math.max(1, Math.min(6, heading.depth));
          return `<h${depth}>${renderPhrasingNodes(heading.children)}</h${depth}>`;
        }
        case "paragraph":
          return `<p>${renderPhrasingNodes((node as Paragraph).children)}</p>`;
        case "thematicBreak":
          return "<hr>";
        case "code": {
          const code = node as Code;
          const langAttr = code.lang ? ` class="language-${escapeHtml(code.lang)}"` : "";
          return `<pre><code${langAttr}>${escapeHtml(code.value)}</code></pre>`;
        }
        case "blockquote":
          return `<blockquote>${renderBlockNodes((node as Blockquote).children)}</blockquote>`;
        case "list": {
          const list = node as List;
          const isTaskList = list.children.some((item) => typeof item.checked === "boolean");
          const items = list.children.map((item) => renderListItem(item, isTaskList)).join("");
          if (isTaskList) return `<ul data-type="taskList">${items}</ul>`;
          if (list.ordered) {
            const startAttr =
              typeof list.start === "number" && list.start !== 1 ? ` start="${list.start}"` : "";
            return `<ol${startAttr}>${items}</ol>`;
          }
          return `<ul>${items}</ul>`;
        }
        case "table":
          return renderTable(node as Table);
        case "html":
          return `<p>${escapeHtml(node.value)}</p>`;
        default:
          return "";
      }
    })
    .filter((chunk) => chunk.length > 0)
    .join("");
}

/** Converts CommonMark + GFM markdown blocks into clean HTML that our Tiptap editor parses losslessly. */
export function markdownToCanvasHtml(markdown: string): string {
  const { body } = splitMarkdownFrontmatter(markdown);
  const tree = markdownParser.parse(body.replaceAll("\r\n", "\n")) as Root;
  return renderBlockNodes(tree.children) || "<p></p>";
}

interface TiptapMark {
  readonly type: string;
  readonly attrs?: Record<string, unknown> | undefined;
}

export interface TiptapJsonNode {
  readonly type: string;
  readonly text?: string | undefined;
  readonly attrs?: Record<string, unknown> | undefined;
  readonly marks?: readonly TiptapMark[] | undefined;
  readonly content?: readonly TiptapJsonNode[] | undefined;
}

const MARK_SERIALIZATION_ORDER: Readonly<Record<string, number>> = {
  code: 1,
  bold: 2,
  italic: 3,
  strike: 4,
  underline: 5,
  link: 6,
};

function wrapInlineCode(code: string): string {
  const backtickRuns = code.match(/`+/g);
  const maxRun = backtickRuns ? Math.max(...backtickRuns.map((run) => run.length)) : 0;
  const fence = "`".repeat(maxRun + 1);
  const needsPadding =
    code.startsWith("`") || code.endsWith("`") || (code.startsWith(" ") && code.endsWith(" "));
  return needsPadding ? `${fence} ${code} ${fence}` : `${fence}${code}${fence}`;
}

function wrapDelimiterPreservingEdges(text: string, delimiter: string): string {
  const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
  if (!match) return `${delimiter}${text}${delimiter}`;
  const [, leading = "", core = "", trailing = ""] = match;
  if (!core) return text;
  return `${leading}${delimiter}${core}${delimiter}${trailing}`;
}

function serializeInlineNodes(nodes: readonly TiptapJsonNode[] | undefined): string {
  if (!nodes) return "";
  return nodes
    .map((node) => {
      if (node.type === "hardBreak") return "\n";
      if (node.type === "image") {
        const markdownSrc =
          typeof node.attrs?.markdownSrc === "string" && node.attrs.markdownSrc.length > 0
            ? node.attrs.markdownSrc
            : typeof node.attrs?.src === "string"
              ? node.attrs.src
              : "";
        const alt = typeof node.attrs?.alt === "string" ? node.attrs.alt : "";
        return markdownSrc ? `![${alt}](${markdownSrc})` : alt;
      }
      if (node.type !== "text") {
        return serializeInlineNodes(node.content);
      }
      let out = node.text ?? "";
      const orderedMarks = [...(node.marks ?? [])].sort(
        (left, right) =>
          (MARK_SERIALIZATION_ORDER[left.type] ?? 50) -
          (MARK_SERIALIZATION_ORDER[right.type] ?? 50),
      );
      for (const mark of orderedMarks) {
        if (mark.type === "code") {
          out = wrapInlineCode(out);
        } else if (mark.type === "bold") {
          out = wrapDelimiterPreservingEdges(out, "**");
        } else if (mark.type === "italic") {
          out = wrapDelimiterPreservingEdges(out, "*");
        } else if (mark.type === "strike") {
          out = wrapDelimiterPreservingEdges(out, "~~");
        } else if (mark.type === "underline") {
          out = `<u>${out}</u>`;
        } else if (mark.type === "link" && typeof mark.attrs?.href === "string") {
          out = `[${out}](${mark.attrs.href})`;
        }
      }
      return out;
    })
    .join("");
}

function serializeListItemChildren(
  children: readonly TiptapJsonNode[] | undefined,
  marker: string,
  indent: string,
  continuationIndent: string,
): string {
  const blocks = (children ?? []).map((child) => serializeBlockNode(child, continuationIndent));
  if (blocks.length === 0) return `${indent}${marker}`;
  const [first, ...rest] = blocks;
  const firstLines = (first ?? "").split("\n");
  const head = [
    `${indent}${marker}${firstLines[0] ?? ""}`,
    ...firstLines.slice(1).map((line) => (line.length > 0 ? `${continuationIndent}${line}` : "")),
  ].join("\n");
  if (rest.length === 0) return head;
  const tail = rest
    .map((block) =>
      block
        .split("\n")
        .map((line) => {
          if (line.length === 0) return "";
          return line.startsWith(continuationIndent) ? line : `${continuationIndent}${line}`;
        })
        .join("\n"),
    )
    .join("\n");
  return `${head}\n${tail}`;
}

function tableAlignmentSeparator(align: unknown): string {
  if (align === "left") return ":---";
  if (align === "center") return ":---:";
  if (align === "right") return "---:";
  return "---";
}

function serializeBlockNode(node: TiptapJsonNode, indent = ""): string {
  switch (node.type) {
    case "heading": {
      const level = Math.max(1, Math.min(6, Number(node.attrs?.level ?? 1)));
      return `${"#".repeat(level)} ${serializeInlineNodes(node.content)}`;
    }
    case "paragraph":
      return serializeInlineNodes(node.content);
    case "horizontalRule":
      return "---";
    case "codeBlock": {
      const lang = typeof node.attrs?.language === "string" ? node.attrs.language : "";
      const text = (node.content ?? []).map((child) => child.text ?? "").join("");
      const fenceRuns = text.match(/`{3,}/g);
      const fenceLen = fenceRuns ? Math.max(...fenceRuns.map((r) => r.length)) + 1 : 3;
      const fence = "`".repeat(fenceLen);
      return `${fence}${lang}\n${text}\n${fence}`;
    }
    case "blockquote": {
      const inner = (node.content ?? [])
        .map((child) => serializeBlockNode(child))
        .filter((part) => part.length > 0)
        .join("\n\n");
      return inner
        .split("\n")
        .map((line) => (line.length > 0 ? `> ${line}` : ">"))
        .join("\n");
    }
    case "bulletList":
      return (node.content ?? [])
        .map((item) => serializeListItemChildren(item.content, "- ", indent, `${indent}  `))
        .join("\n");
    case "orderedList": {
      const start = typeof node.attrs?.start === "number" ? node.attrs.start : 1;
      return (node.content ?? [])
        .map((item, idx) =>
          serializeListItemChildren(
            item.content,
            `${start + idx}. `,
            indent,
            `${indent}${" ".repeat(`${start + idx}. `.length)}`,
          ),
        )
        .join("\n");
    }
    case "taskList":
      return (node.content ?? [])
        .map((item) => {
          const checked = item.attrs?.checked === true;
          return serializeListItemChildren(
            item.content,
            `- [${checked ? "x" : " "}] `,
            indent,
            `${indent}  `,
          );
        })
        .join("\n");
    case "table": {
      const rowNodes = node.content ?? [];
      const rows = rowNodes.map((row) =>
        (row.content ?? []).map((cell) => ({
          align: cell.attrs?.textAlign,
          text: (cell.content ?? [])
            .map((child) => serializeBlockNode(child))
            .join(" ")
            .replaceAll("|", "\\|")
            .trim(),
        })),
      );
      if (rows.length === 0) return "";
      const [header, ...rest] = rows;
      const colCount = Math.max(1, ...rows.map((row) => row.length));
      const formatRow = (cells: ReadonlyArray<{ readonly text: string }>) =>
        `| ${Array.from({ length: colCount }, (_u, idx) => cells[idx]?.text ?? "").join(" | ")} |`;
      const separator = `| ${Array.from({ length: colCount }, (_u, idx) =>
        tableAlignmentSeparator(header?.[idx]?.align),
      ).join(" | ")} |`;
      return [formatRow(header ?? []), separator, ...rest.map(formatRow)].join("\n");
    }
    default:
      return (node.content ?? []).map((child) => serializeBlockNode(child, indent)).join("\n\n");
  }
}

/** Serializes a Tiptap document JSON tree back into clean GFM Markdown while restoring any original YAML frontmatter. */
export function tiptapJsonToMarkdown(doc: TiptapJsonNode, frontmatter = ""): string {
  const blocks = (doc.content ?? []).map((node) => serializeBlockNode(node));
  const rawBody = blocks
    .join("\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd();
  const body = rawBody.length > 0 ? `${rawBody}\n` : "";
  if (!frontmatter) return body;
  const separator = frontmatter.endsWith("\n") ? "" : "\n";
  return `${frontmatter}${separator}${body}`;
}

/** Counts visible non-whitespace characters for the quiet document footer (matches CJK + Latin writing counts). */
export function countMarkdownTextChars(text: string): number {
  return text.replace(/\s+/g, "").length;
}

function collectMdastPlainText(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  const record = node as { value?: unknown; children?: unknown };
  if (typeof record.value === "string") return record.value;
  if (Array.isArray(record.children)) {
    return record.children.map(collectMdastPlainText).join("");
  }
  return "";
}

export interface MarkdownDocumentSummary {
  readonly totalChars: number;
  readonly isEmpty: boolean;
  readonly headings: readonly MarkdownDocumentHeading[];
}

/** Derives visible character count, empty state, and H1-H3 headings directly from raw Markdown. */
export function summarizeMarkdownDocument(markdown: string): MarkdownDocumentSummary {
  const { body } = splitMarkdownFrontmatter(markdown);
  const normalized = body.replaceAll("\r\n", "\n");
  const tree = markdownParser.parse(normalized) as Root;
  const headings: MarkdownDocumentHeading[] = [];
  let headingIndex = 0;
  const textParts: string[] = [];

  for (const node of tree.children) {
    textParts.push(collectMdastPlainText(node));
    if (node.type === "heading") {
      const currentIndex = headingIndex;
      headingIndex += 1;
      if (node.depth >= 1 && node.depth <= 3) {
        const text = collectMdastPlainText(node).trim();
        if (text) {
          headings.push({
            index: currentIndex,
            level: node.depth as 1 | 2 | 3,
            text,
          });
        }
      }
    }
  }

  const totalChars = countMarkdownTextChars(textParts.join("\n"));
  const isEmpty = tree.children.length === 0;
  return { totalChars, isEmpty, headings };
}

let activePrintIframe: HTMLIFrameElement | null = null;

/**
 * Opens a DOMPurify-sanitized, script-disabled print frame so the user can export
 * any Markdown document to PDF via the OS print dialog without risking XSS.
 */
export function exportHtmlToPrintPdf(title: string, bodyHtml: string): void {
  activePrintIframe?.remove();
  activePrintIframe = null;

  const sanitizedBody = DOMPurify.sanitize(bodyHtml, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["script", "iframe", "object", "embed", "form", "style", "link", "meta"],
    FORBID_ATTR: ["onerror", "onload", "onclick", "onmouseover", "onfocus"],
  });

  const iframe = document.createElement("iframe");
  iframe.setAttribute("sandbox", "allow-modals allow-same-origin");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  activePrintIframe = iframe;

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    window.removeEventListener("focus", handleWindowFocus);
    iframe.remove();
    if (activePrintIframe === iframe) activePrintIframe = null;
  };
  const handleWindowFocus = () => {
    setTimeout(cleanup, 250);
  };

  iframe.onload = () => {
    const win = iframe.contentWindow;
    if (!win) {
      cleanup();
      return;
    }
    win.addEventListener("afterprint", cleanup, { once: true });
    window.addEventListener("focus", handleWindowFocus, { once: true });
    win.focus();
    win.print();
  };

  iframe.srcdoc = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: blob: https: http:;" />
  <title>${escapeHtml(title)}</title>
  <style>
    @page { margin: 20mm; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      color: #111827;
      line-height: 1.65;
      font-size: 13.5px;
      max-width: 720px;
      margin: 0 auto;
    }
    h1, h2, h3, h4, h5, h6 { color: #0f172a; margin-top: 1.4em; margin-bottom: 0.5em; line-height: 1.3; }
    h1 { font-size: 22px; border-bottom: 1px solid #e5e7eb; padding-bottom: 6px; }
    h2 { font-size: 17px; }
    h3 { font-size: 15px; }
    p { margin: 0.6em 0; }
    ul, ol { padding-left: 1.5em; margin: 0.6em 0; }
    ul[data-type="taskList"] { list-style: none; padding-left: 0; }
    li[data-type="taskItem"] { display: flex; gap: 0.5em; align-items: baseline; }
    li > p { margin: 0.2em 0; }
    blockquote { border-left: 3px solid #cbd5e1; margin: 0.8em 0; padding: 0.2em 1em; color: #475569; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.9em; background: #f1f5f9; padding: 1px 4px; border-radius: 3px; }
    pre { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 12px; overflow-x: auto; }
    pre code { background: none; padding: 0; }
    table { border-collapse: collapse; width: 100%; margin: 0.8em 0; font-size: 12.5px; }
    th, td { border: 1px solid #d1d5db; padding: 6px 8px; text-align: left; }
    th { background: #f8fafc; font-weight: 600; }
    img { max-width: 100%; height: auto; border-radius: 6px; }
    hr { border: 0; border-top: 1px solid #e5e7eb; margin: 1.5em 0; }
  </style>
</head>
<body>${sanitizedBody}</body>
</html>`;

  document.body.appendChild(iframe);
}
