import { formatSheetPrefix } from "../hosts/officeChecksum.logic.ts";

export interface OfficeCitationTarget {
  readonly label: string;
  readonly sheetName?: string;
  readonly address?: string;
  readonly namedRange?: string;
  readonly tableName?: string;
  readonly paragraphIndex?: number;
  readonly tableIndex?: number;
  readonly rowIndex?: number;
  readonly commentId?: string;
  readonly headingText?: string;
  readonly slideIndex?: number;
  readonly shapeId?: string;
}

export type MarkdownInlineToken =
  | { readonly key: string; readonly kind: "text"; readonly text: string }
  | { readonly key: string; readonly kind: "bold"; readonly text: string }
  | { readonly key: string; readonly kind: "italic"; readonly text: string }
  | { readonly key: string; readonly kind: "code"; readonly text: string }
  | { readonly key: string; readonly kind: "link"; readonly label: string; readonly href: string }
  | { readonly key: string; readonly kind: "citation"; readonly target: OfficeCitationTarget };

export interface MarkdownTableRow {
  readonly key: string;
  readonly cells: ReadonlyArray<{ readonly key: string; readonly text: string }>;
}

export type MarkdownBlock =
  | {
      readonly key: string;
      readonly kind: "heading";
      readonly level: 1 | 2 | 3;
      readonly text: string;
    }
  | { readonly key: string; readonly kind: "paragraph"; readonly text: string }
  | {
      readonly key: string;
      readonly kind: "code";
      readonly language: string;
      readonly code: string;
    }
  | { readonly key: string; readonly kind: "blockquote"; readonly text: string }
  | {
      readonly key: string;
      readonly kind: "list";
      readonly ordered: boolean;
      readonly items: ReadonlyArray<{ readonly key: string; readonly text: string }>;
    }
  | {
      readonly key: string;
      readonly kind: "table";
      readonly headers: ReadonlyArray<{ readonly key: string; readonly text: string }>;
      readonly rows: ReadonlyArray<MarkdownTableRow>;
    }
  | { readonly key: string; readonly kind: "hr" };

function splitTableRow(line: string): Array<string> {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|") || !trimmed.includes("-")) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell));
}

export function parseMarkdownBlocks(raw: string): Array<MarkdownBlock> {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const blocks: Array<MarkdownBlock> = [];
  let i = 0;

  while (i < lines.length) {
    const startLine = i;
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    if (trimmed.length === 0) {
      i += 1;
      continue;
    }

    const fenceMatch = /^```([A-Za-z0-9_+-]*)\s*$/.exec(trimmed);
    if (fenceMatch) {
      const language = fenceMatch[1] ?? "";
      const codeLines: Array<string> = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[i] ?? "");
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ key: `code-${startLine}`, kind: "code", language, code: codeLines.join("\n") });
      continue;
    }

    if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
      blocks.push({ key: `hr-${startLine}`, kind: "hr" });
      i += 1;
      continue;
    }

    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1]!.length as 1 | 2 | 3;
      blocks.push({
        key: `h${level}-${startLine}`,
        kind: "heading",
        level,
        text: headingMatch[2]!.trim(),
      });
      i += 1;
      continue;
    }

    if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1] ?? "")) {
      const headers = splitTableRow(trimmed).map((text, col) => ({
        key: `th-${startLine}-${col}`,
        text,
      }));
      i += 2;
      const rows: Array<MarkdownTableRow> = [];
      while (i < lines.length) {
        const rowStart = i;
        const rowLine = (lines[i] ?? "").trim();
        if (!rowLine || !rowLine.includes("|")) break;
        rows.push({
          key: `tr-${rowStart}`,
          cells: splitTableRow(rowLine).map((text, col) => ({
            key: `td-${rowStart}-${col}`,
            text,
          })),
        });
        i += 1;
      }
      blocks.push({ key: `table-${startLine}`, kind: "table", headers, rows });
      continue;
    }

    if (trimmed.startsWith(">")) {
      const quoteLines: Array<string> = [];
      while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
        quoteLines.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push({
        key: `quote-${startLine}`,
        kind: "blockquote",
        text: quoteLines.join("\n"),
      });
      continue;
    }

    const ulMatch = /^[-*•]\s+(.+)$/.exec(trimmed);
    const olMatch = /^\d+[.)]\s+(.+)$/.exec(trimmed);
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch);
      const items: Array<{ readonly key: string; readonly text: string }> = [];
      while (i < lines.length) {
        const itemLine = i;
        const itemTrimmed = (lines[i] ?? "").trim();
        const match = ordered
          ? /^\d+[.)]\s+(.+)$/.exec(itemTrimmed)
          : /^[-*•]\s+(.+)$/.exec(itemTrimmed);
        if (!match) break;
        items.push({ key: `li-${itemLine}`, text: match[1]! });
        i += 1;
      }
      blocks.push({ key: `list-${startLine}`, kind: "list", ordered, items });
      continue;
    }

    const paraLines: Array<string> = [line];
    i += 1;
    while (i < lines.length) {
      const next = lines[i] ?? "";
      const nextTrimmed = next.trim();
      if (
        nextTrimmed.length === 0 ||
        nextTrimmed.startsWith("```") ||
        /^(#{1,3})\s+/.test(nextTrimmed) ||
        /^[-*•]\s+/.test(nextTrimmed) ||
        /^\d+[.)]\s+/.test(nextTrimmed) ||
        nextTrimmed.startsWith(">") ||
        /^(?:---+|\*\*\*+|___+)$/.test(nextTrimmed) ||
        (nextTrimmed.includes("|") &&
          i + 1 < lines.length &&
          isTableSeparatorLine(lines[i + 1] ?? ""))
      ) {
        break;
      }
      paraLines.push(next);
      i += 1;
    }
    blocks.push({ key: `p-${startLine}`, kind: "paragraph", text: paraLines.join("\n") });
  }

  return blocks;
}

const INLINE_PATTERN =
  /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)|(?:'([^']{1,64})'|\b([A-Za-z\u4e00-\u9fff][A-Za-z0-9_.\u4e00-\u9fff]{0,30}))!(\$?[A-Za-z]{1,3}\$?\d+(?::\$?[A-Za-z]{1,3}\$?\d+)?)|\b(\$?[A-Z]{1,3}\$?\d+:\$?[A-Z]{1,3}\$?\d+)\b|(?:\bSlide\s+|幻灯片\s*)(\d{1,3})|第\s*(\d{1,3})\s*[页张]|\b(?:Paragraph|Para)\s+(\d{1,4})\b|第\s*(\d{1,4})\s*段|\bTable\s+(\d{1,3})(?:[\s,]+Row\s+(\d{1,4}))?\b|(?:表格|表)\s*(\d{1,3})(?:\s*第\s*(\d{1,4})\s*行)?)/g;

export function parseMarkdownInline(text: string): Array<MarkdownInlineToken> {
  const tokens: Array<MarkdownInlineToken> = [];
  let lastIndex = 0;

  for (const match of text.matchAll(INLINE_PATTERN)) {
    const start = match.index ?? 0;
    if (start > lastIndex) {
      tokens.push({
        key: `t-${lastIndex}`,
        kind: "text",
        text: text.slice(lastIndex, start),
      });
    }
    const full = match[0];

    if (full.startsWith("`") && full.endsWith("`")) {
      const inner = full.slice(1, -1);
      // Recognize backtick-wrapped cell ranges, slides, Word paragraphs, and Word tables as clickable citations.
      const cellMatch =
        /^(?:'([^']{1,64})'|([A-Za-z\u4e00-\u9fff][A-Za-z0-9_.\u4e00-\u9fff]{0,30}))!(\$?[A-Za-z]{1,3}\$?\d+(?::\$?[A-Za-z]{1,3}\$?\d+)?)$/.exec(
          inner,
        );
      const rangeOnlyMatch = /^(\$?[A-Z]{1,3}\$?\d+:\$?[A-Z]{1,3}\$?\d+)$/.exec(inner);
      const slideMatch = /^(?:(?:Slide\s+|幻灯片\s*)(\d{1,3})|第\s*(\d{1,3})\s*[页张])$/.exec(
        inner,
      );
      const paraMatch = /^(?:(?:Paragraph|Para)\s+(\d{1,4})|第\s*(\d{1,4})\s*段)$/.exec(inner);
      const tableMatch =
        /^(?:Table\s+(\d{1,3})(?:[\s,]+Row\s+(\d{1,4}))?|(?:表格|表)\s*(\d{1,3})(?:\s*第\s*(\d{1,4})\s*行)?)$/.exec(
          inner,
        );
      if (cellMatch) {
        const sheetName = (cellMatch[1] ?? cellMatch[2])!.trim();
        const address = cellMatch[3]!.trim();
        tokens.push({
          key: `cit-${start}`,
          kind: "citation",
          target: {
            label: `${formatSheetPrefix(sheetName)}!${address}`,
            sheetName,
            address,
          },
        });
      } else if (rangeOnlyMatch) {
        const address = rangeOnlyMatch[1]!;
        tokens.push({
          key: `cit-${start}`,
          kind: "citation",
          target: { label: address, address },
        });
      } else if (slideMatch) {
        const slideNum = Number.parseInt(slideMatch[1] ?? slideMatch[2]!, 10);
        if (Number.isInteger(slideNum) && slideNum >= 1) {
          tokens.push({
            key: `cit-${start}`,
            kind: "citation",
            target: { label: inner, slideIndex: slideNum - 1 },
          });
        } else {
          tokens.push({ key: `code-${start}`, kind: "code", text: inner });
        }
      } else if (paraMatch) {
        const paraNum = Number.parseInt(paraMatch[1] ?? paraMatch[2]!, 10);
        if (Number.isInteger(paraNum) && paraNum >= 1) {
          tokens.push({
            key: `cit-${start}`,
            kind: "citation",
            target: { label: inner, paragraphIndex: paraNum - 1 },
          });
        } else {
          tokens.push({ key: `code-${start}`, kind: "code", text: inner });
        }
      } else if (tableMatch) {
        const tableNum = Number.parseInt(tableMatch[1] ?? tableMatch[3]!, 10);
        const rawRow = tableMatch[2] ?? tableMatch[4];
        const rowNum = rawRow !== undefined ? Number.parseInt(rawRow, 10) : undefined;
        if (Number.isInteger(tableNum) && tableNum >= 1) {
          tokens.push({
            key: `cit-${start}`,
            kind: "citation",
            target: {
              label: inner,
              tableIndex: tableNum - 1,
              ...(rowNum !== undefined && Number.isInteger(rowNum) && rowNum >= 1
                ? { rowIndex: rowNum - 1 }
                : {}),
            },
          });
        } else {
          tokens.push({ key: `code-${start}`, kind: "code", text: inner });
        }
      } else {
        tokens.push({ key: `code-${start}`, kind: "code", text: inner });
      }
    } else if (full.startsWith("**") && full.endsWith("**")) {
      tokens.push({ key: `b-${start}`, kind: "bold", text: full.slice(2, -2) });
    } else if (full.startsWith("*") && full.endsWith("*")) {
      tokens.push({ key: `i-${start}`, kind: "italic", text: full.slice(1, -1) });
    } else if (match[2] && match[3]) {
      tokens.push({ key: `a-${start}`, kind: "link", label: match[2], href: match[3] });
    } else if (match[6]) {
      const sheetName = (match[4] ?? match[5])!.trim();
      const address = match[6].trim();
      tokens.push({
        key: `cit-${start}`,
        kind: "citation",
        target: {
          label: `${formatSheetPrefix(sheetName)}!${address}`,
          sheetName,
          address,
        },
      });
    } else if (match[7]) {
      tokens.push({
        key: `cit-${start}`,
        kind: "citation",
        target: { label: match[7], address: match[7] },
      });
    } else if (match[8] || match[9]) {
      const slideNum = Number.parseInt(match[8] ?? match[9]!, 10);
      if (Number.isInteger(slideNum) && slideNum >= 1) {
        tokens.push({
          key: `cit-${start}`,
          kind: "citation",
          target: {
            label: full,
            slideIndex: slideNum - 1,
          },
        });
      } else {
        tokens.push({ key: `t-${start}`, kind: "text", text: full });
      }
    } else if (match[10] || match[11]) {
      const paraNum = Number.parseInt(match[10] ?? match[11]!, 10);
      if (Number.isInteger(paraNum) && paraNum >= 1) {
        tokens.push({
          key: `cit-${start}`,
          kind: "citation",
          target: {
            label: full,
            paragraphIndex: paraNum - 1,
          },
        });
      } else {
        tokens.push({ key: `t-${start}`, kind: "text", text: full });
      }
    } else if (match[12] || match[14]) {
      const tableNum = Number.parseInt(match[12] ?? match[14]!, 10);
      const rawRow = match[13] ?? match[15];
      const rowNum = rawRow !== undefined ? Number.parseInt(rawRow, 10) : undefined;
      if (Number.isInteger(tableNum) && tableNum >= 1) {
        tokens.push({
          key: `cit-${start}`,
          kind: "citation",
          target: {
            label: full,
            tableIndex: tableNum - 1,
            ...(rowNum !== undefined && Number.isInteger(rowNum) && rowNum >= 1
              ? { rowIndex: rowNum - 1 }
              : {}),
          },
        });
      } else {
        tokens.push({ key: `t-${start}`, kind: "text", text: full });
      }
    } else {
      tokens.push({ key: `t-${start}`, kind: "text", text: full });
    }

    lastIndex = start + full.length;
  }

  if (lastIndex < text.length) {
    tokens.push({ key: `t-${lastIndex}`, kind: "text", text: text.slice(lastIndex) });
  }
  return tokens;
}

function escapeMarkdownTableCell(value: string): string {
  return value.replace(/\r?\n/g, " ").replace(/\|/g, "\\|").trim();
}

export function serializeMarkdownTableToMarkdown(
  headers: ReadonlyArray<{ readonly text: string }>,
  rows: ReadonlyArray<{ readonly cells: ReadonlyArray<{ readonly text: string }> }>,
): string {
  const headerLine = `| ${headers.map((h) => escapeMarkdownTableCell(h.text)).join(" | ")} |`;
  const sepLine = `| ${headers.map(() => "---").join(" | ")} |`;
  const bodyLines = rows.map(
    (row) => `| ${row.cells.map((c) => escapeMarkdownTableCell(c.text)).join(" | ")} |`,
  );
  return [headerLine, sepLine, ...bodyLines].join("\n");
}

function escapeCsvCell(value: string): string {
  const normalized = value.replace(/\r?\n/g, " ");
  if (/[",\r\n]/.test(normalized)) {
    return `"${normalized.replace(/"/g, '""')}"`;
  }
  return normalized;
}

export function serializeMarkdownTableToCsv(
  headers: ReadonlyArray<{ readonly text: string }>,
  rows: ReadonlyArray<{ readonly cells: ReadonlyArray<{ readonly text: string }> }>,
): string {
  const lines = [
    headers.map((h) => escapeCsvCell(h.text)).join(","),
    ...rows.map((row) => row.cells.map((c) => escapeCsvCell(c.text)).join(",")),
  ];
  return lines.join("\n");
}
