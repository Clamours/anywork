import { useState } from "react";
import { CheckIcon, CopyIcon } from "lucide-react";

import type { AddinStrings } from "../lib/i18n.ts";
import {
  parseMarkdownBlocks,
  parseMarkdownInline,
  serializeMarkdownTableToCsv,
  serializeMarkdownTableToMarkdown,
  type MarkdownInlineToken,
  type OfficeCitationTarget,
} from "./markdownParser.logic.ts";
import { OfficeTooltip } from "./OfficeTooltip.tsx";
import { TaskPaneMenu } from "./TaskPaneMenu.tsx";

function CodeBlock({
  language,
  code,
  strings,
}: {
  readonly language: string;
  readonly code: string;
  readonly strings: AddinStrings;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div
      dir="ltr"
      className="my-1.5 overflow-hidden rounded-[var(--control-radius)] border border-[var(--border)] bg-[var(--secondary)] leading-snug dark:border-transparent dark:bg-[var(--input)]/25"
    >
      <div className="flex select-none items-center justify-between gap-2 pt-1.5 pr-1.5 pb-0 pl-3 font-mono text-[11px] text-[var(--muted-foreground)]">
        <span className="truncate">{language || "code"}</span>
        <OfficeTooltip label={copied ? strings.copied : strings.copy}>
          <button
            type="button"
            onClick={handleCopy}
            aria-label={copied ? strings.copied : strings.copy}
            className="inline-flex size-[24px] cursor-pointer items-center justify-center rounded-[6px] text-[var(--muted-foreground)] outline-none transition-all hover:bg-[var(--accent)] hover:text-[var(--foreground)] active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]"
          >
            {copied ? (
              <CheckIcon aria-hidden="true" className="size-3 text-[var(--primary)]" />
            ) : (
              <CopyIcon aria-hidden="true" className="size-3" />
            )}
          </button>
        </OfficeTooltip>
      </div>
      <pre className="m-0 overflow-x-auto px-3 pt-2 pb-3 font-mono text-[11.5px] leading-[1.55] text-[var(--foreground)]">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function MarkdownTableBlock({
  headers,
  rows,
  strings,
  onNavigate,
}: {
  readonly headers: ReadonlyArray<{ readonly key: string; readonly text: string }>;
  readonly rows: ReadonlyArray<{
    readonly key: string;
    readonly cells: ReadonlyArray<{ readonly key: string; readonly text: string }>;
  }>;
  readonly strings: AddinStrings;
  readonly onNavigate: (target: OfficeCitationTarget) => void;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = (format: string) => {
    const serialized =
      format === "csv"
        ? serializeMarkdownTableToCsv(headers, rows)
        : serializeMarkdownTableToMarkdown(headers, rows);
    void navigator.clipboard?.writeText(serialized).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    });
  };

  return (
    <div className="my-1 flex flex-col">
      <div className="overflow-x-auto rounded-[var(--control-radius)] border border-[var(--border)] bg-[var(--card)]/60">
        <table className="w-full border-collapse text-left text-[12px]">
          <thead className="bg-[var(--muted)]/60">
            <tr>
              {headers.map((header) => (
                <th
                  key={header.key}
                  className="border-b border-[var(--border)] px-3 py-2 font-medium text-[var(--foreground)]"
                >
                  <InlineTokens
                    tokens={parseMarkdownInline(header.text)}
                    strings={strings}
                    onNavigate={onNavigate}
                  />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className="border-b border-[var(--border-subtle)] last:border-b-0">
                {row.cells.map((cell) => (
                  <td key={cell.key} className="px-3 py-1.5 align-top text-[var(--foreground)]">
                    <InlineTokens
                      tokens={parseMarkdownInline(cell.text)}
                      strings={strings}
                      onNavigate={onNavigate}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-1 flex select-none items-center justify-end">
        <TaskPaneMenu
          items={[
            { id: "markdown", label: strings.copyTableMarkdown },
            { id: "csv", label: strings.copyTableCsv },
          ]}
          selectedId={null}
          side="top"
          align="end"
          minWidthClass="min-w-[152px]"
          tooltip={copied ? strings.copied : strings.copyTable}
          ariaLabel={copied ? strings.copied : strings.copyTable}
          triggerClassName="inline-flex size-[24px] cursor-pointer items-center justify-center rounded-[6px] outline-none transition-all active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]"
          triggerOpenClassName="bg-[var(--accent)] text-[var(--foreground)]"
          triggerClosedClassName="text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
          triggerContent={
            copied ? (
              <CheckIcon aria-hidden="true" className="size-3 text-[var(--primary)]" />
            ) : (
              <CopyIcon aria-hidden="true" className="size-3" />
            )
          }
          onSelect={handleCopy}
        />
      </div>
    </div>
  );
}

function InlineTokens({
  tokens,
  strings,
  onNavigate,
}: {
  readonly tokens: ReadonlyArray<MarkdownInlineToken>;
  readonly strings: AddinStrings;
  readonly onNavigate: (target: OfficeCitationTarget) => void;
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
                {token.text}
              </strong>
            );
          case "italic":
            return (
              <em key={token.key} className="italic">
                {token.text}
              </em>
            );
          case "code":
            return (
              <code
                key={token.key}
                className="rounded-[5px] border border-[var(--border-subtle)] bg-[var(--code-background)] px-1.5 py-0.5 font-mono text-[11.5px] text-[var(--foreground)]"
              >
                {token.text}
              </code>
            );
          case "link":
            return (
              <a
                key={token.key}
                href={token.href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--foreground)] underline decoration-[var(--muted-foreground)]/50 underline-offset-2 transition-colors hover:decoration-[var(--foreground)]"
              >
                {token.label}
              </a>
            );
          case "citation":
            return (
              <button
                key={token.key}
                type="button"
                onClick={() => onNavigate(token.target)}
                aria-label={strings.jumpToRef(token.target.label)}
                className="mx-0.5 inline-flex cursor-pointer items-center rounded-[6px] border border-[var(--border)] bg-[var(--primary-surface)] px-1.5 py-px align-baseline font-mono tabular-nums text-[11px] font-medium leading-[1.45] text-[var(--foreground)] transition-colors hover:border-[var(--foreground)]/25 hover:bg-[var(--accent)]"
              >
                <span>{token.target.label}</span>
              </button>
            );
        }
      })}
    </>
  );
}

export function MarkdownMessage({
  text,
  strings,
  onNavigate,
}: {
  readonly text: string;
  readonly strings: AddinStrings;
  readonly onNavigate: (target: OfficeCitationTarget) => void;
}) {
  const blocks = parseMarkdownBlocks(text);

  return (
    <div className="flex flex-col gap-2.5 break-words text-[13px] leading-[1.65] text-[var(--foreground)]">
      {blocks.map((block) => {
        switch (block.kind) {
          case "heading": {
            const cls =
              block.level === 1
                ? "text-[15px] font-medium tracking-[-0.015em] pt-1"
                : block.level === 2
                  ? "text-[14px] font-medium tracking-[-0.01em] pt-1"
                  : "text-[13px] font-medium text-[var(--foreground)] pt-0.5";
            return (
              <div key={block.key} className={cls}>
                <InlineTokens
                  tokens={parseMarkdownInline(block.text)}
                  strings={strings}
                  onNavigate={onNavigate}
                />
              </div>
            );
          }
          case "paragraph":
            return (
              <p key={block.key} className="m-0 whitespace-pre-wrap">
                <InlineTokens
                  tokens={parseMarkdownInline(block.text)}
                  strings={strings}
                  onNavigate={onNavigate}
                />
              </p>
            );
          case "code":
            return (
              <CodeBlock
                key={block.key}
                language={block.language}
                code={block.code}
                strings={strings}
              />
            );
          case "blockquote":
            return (
              <blockquote
                key={block.key}
                className="m-0 border-l-2 border-[var(--border)] pl-3 text-[12.5px] text-[var(--muted-foreground)]"
              >
                <InlineTokens
                  tokens={parseMarkdownInline(block.text)}
                  strings={strings}
                  onNavigate={onNavigate}
                />
              </blockquote>
            );
          case "list": {
            const ListTag = block.ordered ? "ol" : "ul";
            return (
              <ListTag
                key={block.key}
                className={`m-0 flex flex-col gap-1.5 pl-4 ${block.ordered ? "list-decimal" : "list-disc"}`}
              >
                {block.items.map((item) => (
                  <li key={item.key} className="pl-0.5">
                    <InlineTokens
                      tokens={parseMarkdownInline(item.text)}
                      strings={strings}
                      onNavigate={onNavigate}
                    />
                  </li>
                ))}
              </ListTag>
            );
          }
          case "table":
            return (
              <MarkdownTableBlock
                key={block.key}
                headers={block.headers}
                rows={block.rows}
                strings={strings}
                onNavigate={onNavigate}
              />
            );
          case "hr":
            return (
              <hr
                key={block.key}
                className="my-1 border-0 border-t border-[var(--border-subtle)]"
              />
            );
        }
      })}
    </div>
  );
}
