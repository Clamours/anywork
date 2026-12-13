import katex from "katex";
import { CheckIcon, CopyIcon, CornerDownLeftIcon, FileCode2Icon } from "lucide-react";
import { memo, useState } from "react";

import type { VscodeStrings } from "../i18n.ts";
import {
  parseMarkdownBlocks,
  parseMarkdownInline,
  serializeTableToCsv,
  serializeTableToMarkdown,
  tokenizeCodeBlock,
  type CodeTokenKind,
  type FileRefTarget,
  type MarkdownInlineToken,
} from "../markdownParser.logic.ts";
import { Tooltip } from "./Tooltip.tsx";

const katexCache = new Map<string, string>();

function renderLatexToHtml(tex: string, displayMode: boolean): string | null {
  const key = `${displayMode ? "D" : "I"}:${tex}`;
  const cached = katexCache.get(key);
  if (cached !== undefined) return cached || null;
  try {
    const html = katex.renderToString(tex, {
      displayMode,
      output: "htmlAndMathml",
      throwOnError: true,
      trust: false,
      strict: "ignore",
      maxSize: 20,
      maxExpand: 1000,
    });
    if (katexCache.size > 400) katexCache.clear();
    katexCache.set(key, html);
    return html;
  } catch {
    katexCache.set(key, "");
    return null;
  }
}

function MathSpan({ tex, display }: { readonly tex: string; readonly display: boolean }) {
  const html = renderLatexToHtml(tex, display);
  if (!html) {
    return (
      <span
        className={
          display
            ? "my-2 block overflow-x-auto rounded-[6px] bg-[var(--code-background)] px-3 py-2 font-mono text-[12px]"
            : "font-mono text-[12px]"
        }
      >
        {display ? `$$\n${tex}\n$$` : `$${tex}$`}
      </span>
    );
  }
  if (display) {
    return (
      <div
        className="my-2 overflow-x-auto py-0.5"
        // KaTeX escapes TeX and `trust: false` blocks active HTML/links.
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  }
  return (
    <span
      className="inline-block max-w-full align-middle"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

function tokenClassName(kind: CodeTokenKind): string | undefined {
  switch (kind) {
    case "comment":
      return "italic text-[var(--syn-comment)]";
    case "string":
      return "text-[var(--syn-string)]";
    case "keyword":
      return "text-[var(--syn-keyword)]";
    case "number":
      return "text-[var(--syn-number)]";
    case "type":
      return "text-[var(--syn-type)]";
    case "fn":
      return "text-[var(--syn-fn)]";
    case "plain":
      return undefined;
  }
}

function CodeBlockView({
  language,
  code,
  strings,
  onCopy,
  onInsertCode,
}: {
  readonly language: string;
  readonly code: string;
  readonly strings: VscodeStrings;
  readonly onCopy: (text: string) => void;
  readonly onInsertCode: (code: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [inserted, setInserted] = useState(false);
  const highlightedTokens = tokenizeCodeBlock(code, language);
  const actionsPinned = copied || inserted;

  const handleCopy = () => {
    onCopy(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  const handleInsert = () => {
    onInsertCode(code);
    setInserted(true);
    setTimeout(() => setInserted(false), 1400);
  };

  return (
    <div
      dir="ltr"
      className="group/code my-2.5 overflow-hidden rounded-[10px] border border-[var(--border-subtle)] bg-[var(--code-background)]"
    >
      <div className="flex select-none items-center justify-between gap-2 px-3 pt-1.5 pb-1 font-mono text-[10.5px] text-[var(--muted-foreground)]">
        <span className="truncate opacity-80">{language || "text"}</span>
        <div
          className={`flex items-center gap-0.5 transition-opacity ${
            actionsPinned
              ? "opacity-100"
              : "opacity-0 focus-within:opacity-100 group-hover/code:opacity-100"
          }`}
        >
          <Tooltip
            label={inserted ? strings.inserted : strings.insertAtCursor}
            side="bottom"
            align="end"
          >
            <button
              type="button"
              onClick={handleInsert}
              aria-label={strings.insertAtCursor}
              className="inline-flex size-5 cursor-pointer items-center justify-center rounded-[5px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
            >
              {inserted ? (
                <CheckIcon aria-hidden="true" className="size-3 text-[var(--success)]" />
              ) : (
                <CornerDownLeftIcon aria-hidden="true" className="size-3" />
              )}
            </button>
          </Tooltip>
          <Tooltip label={copied ? strings.copied : strings.copy} side="bottom" align="end">
            <button
              type="button"
              onClick={handleCopy}
              aria-label={strings.copy}
              className="inline-flex size-5 cursor-pointer items-center justify-center rounded-[5px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
            >
              {copied ? (
                <CheckIcon aria-hidden="true" className="size-3 text-[var(--success)]" />
              ) : (
                <CopyIcon aria-hidden="true" className="size-3" />
              )}
            </button>
          </Tooltip>
        </div>
      </div>
      <pre className="m-0 overflow-x-auto px-3 pt-0.5 pb-2.5 font-mono text-[12px] leading-[1.58] text-[var(--foreground)]">
        <code>
          {highlightedTokens.map((tok) => {
            const cls = tokenClassName(tok.kind);
            return cls ? (
              <span key={`${tok.offset}:${tok.kind}`} className={cls}>
                {tok.text}
              </span>
            ) : (
              tok.text
            );
          })}
        </code>
      </pre>
    </div>
  );
}

function TableBlockView({
  headers,
  rows,
  strings,
  onCopy,
  onOpenFile,
  onOpenExternal,
}: {
  readonly headers: ReadonlyArray<{ readonly key: string; readonly text: string }>;
  readonly rows: ReadonlyArray<{
    readonly key: string;
    readonly cells: ReadonlyArray<{ readonly key: string; readonly text: string }>;
  }>;
  readonly strings: VscodeStrings;
  readonly onCopy: (text: string) => void;
  readonly onOpenFile: (target: FileRefTarget) => void;
  readonly onOpenExternal: (url: string) => void;
}) {
  const [copiedMode, setCopiedMode] = useState<"md" | "csv" | null>(null);

  const handleCopy = (mode: "md" | "csv") => {
    const serialized =
      mode === "csv" ? serializeTableToCsv(headers, rows) : serializeTableToMarkdown(headers, rows);
    onCopy(serialized);
    setCopiedMode(mode);
    setTimeout(() => setCopiedMode(null), 1300);
  };

  return (
    <div className="group/table my-2.5">
      <div className="overflow-x-auto rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)]">
        <table className="w-full border-collapse text-left text-[12px]">
          <thead className="bg-[var(--secondary)]/70">
            <tr>
              {headers.map((header) => (
                <th
                  key={header.key}
                  className="border-b border-[var(--border-subtle)] px-2.5 py-1.5 font-medium text-[var(--foreground)]/90"
                >
                  <InlineList
                    tokens={parseMarkdownInline(header.text)}
                    onOpenFile={onOpenFile}
                    onOpenExternal={onOpenExternal}
                  />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className="border-b border-[var(--border-subtle)] last:border-b-0">
                {row.cells.map((cell) => (
                  <td key={cell.key} className="px-2.5 py-1.5 align-top">
                    <InlineList
                      tokens={parseMarkdownInline(cell.text)}
                      onOpenFile={onOpenFile}
                      onOpenExternal={onOpenExternal}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div
        className={`mt-1 flex justify-end gap-1.5 text-[10.5px] text-[var(--muted-foreground)] transition-opacity ${
          copiedMode !== null
            ? "opacity-100"
            : "opacity-0 focus-within:opacity-100 group-hover/table:opacity-100"
        }`}
      >
        <button
          type="button"
          onClick={() => handleCopy("md")}
          className="cursor-pointer rounded-[5px] px-1.5 py-0.5 transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
        >
          {copiedMode === "md" ? strings.copied : strings.copyTableMarkdown}
        </button>
        <button
          type="button"
          onClick={() => handleCopy("csv")}
          className="cursor-pointer rounded-[5px] px-1.5 py-0.5 transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
        >
          {copiedMode === "csv" ? strings.copied : strings.copyTableCsv}
        </button>
      </div>
    </div>
  );
}

function InlineList({
  tokens,
  onOpenFile,
  onOpenExternal,
}: {
  readonly tokens: ReadonlyArray<MarkdownInlineToken>;
  readonly onOpenFile: (target: FileRefTarget) => void;
  readonly onOpenExternal: (url: string) => void;
}) {
  return (
    <>
      {tokens.map((token) => {
        switch (token.kind) {
          case "text":
            return <span key={token.key}>{token.text}</span>;
          case "bold":
            return (
              <strong key={token.key} className="font-semibold text-[var(--foreground)]">
                <InlineList
                  tokens={token.children}
                  onOpenFile={onOpenFile}
                  onOpenExternal={onOpenExternal}
                />
              </strong>
            );
          case "italic":
            return (
              <em key={token.key} className="italic">
                <InlineList
                  tokens={token.children}
                  onOpenFile={onOpenFile}
                  onOpenExternal={onOpenExternal}
                />
              </em>
            );
          case "strike":
            return (
              <del key={token.key} className="text-[var(--muted-foreground)] line-through">
                <InlineList
                  tokens={token.children}
                  onOpenFile={onOpenFile}
                  onOpenExternal={onOpenExternal}
                />
              </del>
            );
          case "math_inline":
            return <MathSpan key={token.key} tex={token.tex} display={false} />;
          case "code":
            if (token.fileRef) {
              const target = token.fileRef;
              return (
                <button
                  key={token.key}
                  type="button"
                  onClick={() => onOpenFile(target)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-[5px] border border-[var(--border-subtle)] bg-[var(--code-background)] px-1.5 py-0.5 align-baseline font-mono text-[11.5px] text-[var(--foreground)] underline decoration-[var(--muted-foreground)]/45 underline-offset-2 transition-colors hover:border-[var(--border)] hover:bg-[var(--accent)]"
                >
                  <FileCode2Icon
                    aria-hidden="true"
                    className="size-3 shrink-0 text-[var(--muted-foreground)]"
                  />
                  <span>{token.text}</span>
                </button>
              );
            }
            return (
              <code
                key={token.key}
                className="rounded-[5px] border border-[var(--border-subtle)] bg-[var(--code-background)] px-1.5 py-0.5 font-mono text-[11.5px] text-[var(--foreground)]"
              >
                {token.text}
              </code>
            );
          case "link":
            if (token.fileRef) {
              const target = token.fileRef;
              return (
                <button
                  key={token.key}
                  type="button"
                  onClick={() => onOpenFile(target)}
                  className="cursor-pointer text-left text-[var(--foreground)] underline decoration-[var(--muted-foreground)]/60 underline-offset-2 transition-colors hover:decoration-[var(--foreground)]"
                >
                  {token.label}
                </button>
              );
            }
            return (
              <button
                key={token.key}
                type="button"
                onClick={() => onOpenExternal(token.href)}
                className="cursor-pointer text-left text-[var(--foreground)] underline decoration-[var(--muted-foreground)]/60 underline-offset-2 transition-colors hover:decoration-[var(--foreground)]"
              >
                {token.label}
              </button>
            );
        }
      })}
    </>
  );
}

export const MarkdownContent = memo(function MarkdownContent({
  text,
  strings,
  onCopy,
  onInsertCode,
  onOpenFile,
  onOpenExternal,
}: {
  readonly text: string;
  readonly strings: VscodeStrings;
  readonly onCopy: (text: string) => void;
  readonly onInsertCode: (code: string) => void;
  readonly onOpenFile: (target: FileRefTarget) => void;
  readonly onOpenExternal: (url: string) => void;
}) {
  const blocks = parseMarkdownBlocks(text);

  return (
    <div className="space-y-2.5 break-words text-[13px] leading-[1.62] text-[var(--foreground)]">
      {blocks.map((block) => {
        switch (block.kind) {
          case "heading": {
            const cls =
              block.level === 1
                ? "mt-3 text-[16px] font-semibold tracking-[-0.01em]"
                : block.level === 2
                  ? "mt-3 text-[14.5px] font-semibold tracking-[-0.01em]"
                  : "mt-2 text-[13.5px] font-semibold";
            return (
              <div key={block.key} className={cls}>
                <InlineList
                  tokens={parseMarkdownInline(block.text)}
                  onOpenFile={onOpenFile}
                  onOpenExternal={onOpenExternal}
                />
              </div>
            );
          }
          case "paragraph":
            return (
              <p key={block.key} className="m-0 whitespace-pre-wrap">
                <InlineList
                  tokens={parseMarkdownInline(block.text)}
                  onOpenFile={onOpenFile}
                  onOpenExternal={onOpenExternal}
                />
              </p>
            );
          case "math_display":
            return <MathSpan key={block.key} tex={block.tex} display />;
          case "code":
            return (
              <CodeBlockView
                key={block.key}
                language={block.language}
                code={block.code}
                strings={strings}
                onCopy={onCopy}
                onInsertCode={onInsertCode}
              />
            );
          case "blockquote":
            return (
              <blockquote
                key={block.key}
                className="m-0 border-l-2 border-[var(--border)] pl-3 text-[var(--muted-foreground)]"
              >
                <InlineList
                  tokens={parseMarkdownInline(block.text)}
                  onOpenFile={onOpenFile}
                  onOpenExternal={onOpenExternal}
                />
              </blockquote>
            );
          case "hr":
            return (
              <hr
                key={block.key}
                className="my-3 border-0 border-t border-[var(--border-subtle)]"
              />
            );
          case "list": {
            const ListTag = block.ordered ? "ol" : "ul";
            return (
              <ListTag
                key={block.key}
                className={`m-0 space-y-1.5 pl-5 ${block.ordered ? "list-decimal" : "list-disc"}`}
              >
                {block.items.map((item) => (
                  <li key={item.key} className="pl-0.5">
                    {item.checked !== undefined && (
                      <span
                        aria-hidden="true"
                        className={`mr-1.5 inline-flex size-3.5 items-center justify-center rounded-[4px] border align-middle text-[10px] ${
                          item.checked
                            ? "border-[var(--success)] bg-[var(--success-surface)] text-[var(--success)]"
                            : "border-[var(--border)]"
                        }`}
                      >
                        {item.checked ? "✓" : ""}
                      </span>
                    )}
                    <InlineList
                      tokens={parseMarkdownInline(item.text)}
                      onOpenFile={onOpenFile}
                      onOpenExternal={onOpenExternal}
                    />
                  </li>
                ))}
              </ListTag>
            );
          }
          case "table":
            return (
              <TableBlockView
                key={block.key}
                headers={block.headers}
                rows={block.rows}
                strings={strings}
                onCopy={onCopy}
                onOpenFile={onOpenFile}
                onOpenExternal={onOpenExternal}
              />
            );
        }
      })}
    </div>
  );
});
