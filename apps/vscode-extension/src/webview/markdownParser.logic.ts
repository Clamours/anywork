export type MarkdownBlock =
  | {
      readonly kind: "heading";
      readonly key: string;
      readonly level: 1 | 2 | 3 | 4 | 5 | 6;
      readonly text: string;
    }
  | { readonly kind: "paragraph"; readonly key: string; readonly text: string }
  | {
      readonly kind: "code";
      readonly key: string;
      readonly language: string;
      readonly code: string;
    }
  | { readonly kind: "math_display"; readonly key: string; readonly tex: string }
  | { readonly kind: "blockquote"; readonly key: string; readonly text: string }
  | { readonly kind: "hr"; readonly key: string }
  | {
      readonly kind: "list";
      readonly key: string;
      readonly ordered: boolean;
      readonly items: ReadonlyArray<{
        readonly key: string;
        readonly text: string;
        readonly checked?: boolean;
      }>;
    }
  | {
      readonly kind: "table";
      readonly key: string;
      readonly headers: ReadonlyArray<{ readonly key: string; readonly text: string }>;
      readonly rows: ReadonlyArray<{
        readonly key: string;
        readonly cells: ReadonlyArray<{ readonly key: string; readonly text: string }>;
      }>;
    };

export type MarkdownInlineToken =
  | { readonly kind: "text"; readonly key: string; readonly text: string }
  | {
      readonly kind: "bold";
      readonly key: string;
      readonly children: ReadonlyArray<MarkdownInlineToken>;
    }
  | {
      readonly kind: "italic";
      readonly key: string;
      readonly children: ReadonlyArray<MarkdownInlineToken>;
    }
  | {
      readonly kind: "strike";
      readonly key: string;
      readonly children: ReadonlyArray<MarkdownInlineToken>;
    }
  | {
      readonly kind: "code";
      readonly key: string;
      readonly text: string;
      readonly fileRef?: FileRefTarget;
    }
  | { readonly kind: "math_inline"; readonly key: string; readonly tex: string }
  | {
      readonly kind: "link";
      readonly key: string;
      readonly label: string;
      readonly href: string;
      readonly fileRef?: FileRefTarget;
    };

export interface FileRefTarget {
  readonly filePath: string;
  readonly line?: number;
  readonly column?: number;
}

const FILE_EXT_PATTERN =
  /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts|py|rs|go|java|kt|swift|rb|php|c|cc|cpp|h|hpp|cs|css|scss|less|html|htm|json|jsonc|yaml|yml|toml|md|mdx|sql|sh|bash|zsh|xml|svg|vue|svelte|astro|env|lock|txt|cfg|ini|gradle|cmake|dockerfile)$/i;

export function detectFileRefTarget(raw: string): FileRefTarget | null {
  const trimmed = raw.trim();
  if (!trimmed || /^https?:\/\//i.test(trimmed) || /^mailto:/i.test(trimmed)) return null;
  if (trimmed.includes(" ") || trimmed.length > 260) return null;

  const cleaned = trimmed.replace(/^file:\/\//i, "");
  const lineColMatch = /^([^:\s]+):(\d+)(?::(\d+))?(?:-\d+(?::\d+)?)?$/.exec(cleaned);
  if (lineColMatch?.[1] && lineColMatch[2]) {
    const filePath = lineColMatch[1];
    if (FILE_EXT_PATTERN.test(filePath) || filePath.includes("/")) {
      return {
        filePath,
        line: Number.parseInt(lineColMatch[2], 10),
        ...(lineColMatch[3] ? { column: Number.parseInt(lineColMatch[3], 10) } : {}),
      };
    }
  }
  const hashLineMatch = /^([^#\s]+)#L(\d+)(?:C(\d+))?(?:-L?\d+)?$/i.exec(cleaned);
  if (hashLineMatch?.[1] && hashLineMatch[2]) {
    const filePath = hashLineMatch[1];
    if (FILE_EXT_PATTERN.test(filePath) || filePath.includes("/")) {
      return {
        filePath,
        line: Number.parseInt(hashLineMatch[2], 10),
        ...(hashLineMatch[3] ? { column: Number.parseInt(hashLineMatch[3], 10) } : {}),
      };
    }
  }
  if (FILE_EXT_PATTERN.test(cleaned) && (cleaned.includes("/") || !cleaned.startsWith("."))) {
    return { filePath: cleaned };
  }
  return null;
}

function splitTableRow(line: string): Array<string> {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: Array<string> = [];
  let current = "";
  let escaped = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|") && !trimmed.includes("-")) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

export function parseMarkdownBlocks(markdown: string): ReadonlyArray<MarkdownBlock> {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: Array<MarkdownBlock> = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (trimmed.length === 0) {
      i += 1;
      continue;
    }

    // Fenced code block (supports optional trailing info-string metadata such as ```ts title="x")
    const fenceMatch = /^(`{3,}|~{3,})([\w.+-]*)(?:\s.*)?$/.exec(trimmed);
    if (fenceMatch) {
      const fenceChar = fenceMatch[1]![0]!;
      const fenceLen = fenceMatch[1]!.length;
      const language = fenceMatch[2] ?? "";
      const startIdx = i;
      i += 1;
      const codeLines: Array<string> = [];
      const closeRe = new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`);
      while (i < lines.length && !closeRe.test(lines[i]!.trim())) {
        codeLines.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({
        kind: "code",
        key: `code-${startIdx}`,
        language,
        code: codeLines.join("\n"),
      });
      continue;
    }

    // Display math block: $$ ... $$ or \[ ... \]
    if (trimmed.startsWith("$$") || trimmed.startsWith("\\[")) {
      const isDollar = trimmed.startsWith("$$");
      const openMarker = isDollar ? "$$" : "\\[";
      const closeMarker = isDollar ? "$$" : "\\]";
      const startIdx = i;
      const afterOpen = trimmed.slice(openMarker.length);

      if (afterOpen.endsWith(closeMarker) && afterOpen.length > closeMarker.length) {
        const tex = afterOpen.slice(0, -closeMarker.length).trim();
        blocks.push({ kind: "math_display", key: `math-${startIdx}`, tex });
        i += 1;
        continue;
      }

      const mathLines: Array<string> = [];
      if (afterOpen.trim().length > 0) {
        mathLines.push(afterOpen);
      }
      i += 1;
      while (i < lines.length) {
        const current = lines[i]!;
        const closePos = current.indexOf(closeMarker);
        if (closePos >= 0) {
          const beforeClose = current.slice(0, closePos).trim();
          if (beforeClose) mathLines.push(beforeClose);
          i += 1;
          break;
        }
        mathLines.push(current);
        i += 1;
      }
      blocks.push({
        kind: "math_display",
        key: `math-${startIdx}`,
        tex: mathLines.join("\n").trim(),
      });
      continue;
    }

    // Horizontal rule
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ kind: "hr", key: `hr-${i}` });
      i += 1;
      continue;
    }

    // ATX Headings (# to ######)
    const headingMatch = /^(#{1,6})\s+(.+?)\s*#*$/.exec(trimmed);
    if (headingMatch?.[1] && headingMatch[2]) {
      blocks.push({
        kind: "heading",
        key: `h-${i}`,
        level: headingMatch[1].length as 1 | 2 | 3 | 4 | 5 | 6,
        text: headingMatch[2],
      });
      i += 1;
      continue;
    }

    // GFM Table
    if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1]!)) {
      const startIdx = i;
      const headerCells = splitTableRow(line);
      i += 2;
      const rows: Array<{
        readonly key: string;
        readonly cells: ReadonlyArray<{ readonly key: string; readonly text: string }>;
      }> = [];
      while (i < lines.length && lines[i]!.trim().includes("|") && lines[i]!.trim().length > 0) {
        const rowCells = splitTableRow(lines[i]!);
        rows.push({
          key: `row-${i}`,
          cells: headerCells.map((_, colIdx) => ({
            key: `cell-${i}-${colIdx}`,
            text: rowCells[colIdx] ?? "",
          })),
        });
        i += 1;
      }
      blocks.push({
        kind: "table",
        key: `table-${startIdx}`,
        headers: headerCells.map((text, colIdx) => ({
          key: `th-${startIdx}-${colIdx}`,
          text,
        })),
        rows,
      });
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const startIdx = i;
      const quoteLines: Array<string> = [];
      while (i < lines.length && lines[i]!.trim().startsWith(">")) {
        quoteLines.push(lines[i]!.trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push({
        kind: "blockquote",
        key: `bq-${startIdx}`,
        text: quoteLines.join("\n"),
      });
      continue;
    }

    // Unordered or ordered list
    const ulMatch = /^\s*[-*+]\s+(.*)$/.exec(line);
    const olMatch = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch);
      const startIdx = i;
      const items: Array<{
        readonly key: string;
        readonly text: string;
        readonly checked?: boolean;
      }> = [];
      const itemRe = ordered ? /^\s*\d+[.)]\s+(.*)$/ : /^\s*[-*+]\s+(.*)$/;
      while (i < lines.length) {
        const match = itemRe.exec(lines[i]!);
        if (!match) break;
        let itemText = match[1] ?? "";
        let checked: boolean | undefined;
        if (!ordered) {
          const checkMatch = /^\[(x|X| )\]\s+(.*)$/.exec(itemText);
          if (checkMatch) {
            checked = checkMatch[1] !== " ";
            itemText = checkMatch[2] ?? "";
          }
        }
        const itemIdx = i;
        i += 1;
        // Collect indented continuation lines
        while (
          i < lines.length &&
          /^\s{2,}\S/.test(lines[i]!) &&
          !itemRe.test(lines[i]!) &&
          !lines[i]!.trim().startsWith("```")
        ) {
          itemText += ` ${lines[i]!.trim()}`;
          i += 1;
        }
        items.push({
          key: `li-${itemIdx}`,
          text: itemText,
          ...(checked !== undefined ? { checked } : {}),
        });
      }
      blocks.push({
        kind: "list",
        key: `list-${startIdx}`,
        ordered,
        items,
      });
      continue;
    }

    // Paragraph (consume until blank line or next block opener)
    const startIdx = i;
    const paraLines: Array<string> = [];
    while (i < lines.length) {
      const current = lines[i]!;
      const curTrimmed = current.trim();
      if (curTrimmed.length === 0) break;
      if (
        paraLines.length > 0 &&
        (/^(`{3,}|~{3,})/.test(curTrimmed) ||
          curTrimmed.startsWith("$$") ||
          curTrimmed.startsWith("\\[") ||
          /^#{1,6}\s+/.test(curTrimmed) ||
          curTrimmed.startsWith(">") ||
          /^\s*[-*+]\s+/.test(current) ||
          /^\s*\d+[.)]\s+/.test(current) ||
          /^(?:-{3,}|\*{3,}|_{3,})$/.test(curTrimmed))
      ) {
        break;
      }
      paraLines.push(current);
      i += 1;
    }
    blocks.push({
      kind: "paragraph",
      key: `p-${startIdx}`,
      text: paraLines.join("\n"),
    });
  }

  return blocks;
}

function findDelimitedEnd(text: string, start: number, delimiter: string): number {
  let i = start;
  while (i <= text.length - delimiter.length) {
    const ch = text[i]!;
    if (ch === "\\" && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (ch === "`") {
      const codeEnd = text.indexOf("`", i + 1);
      if (codeEnd > i) {
        i = codeEnd + 1;
        continue;
      }
    }
    if (ch === "$" && !text.startsWith("$$", i)) {
      const mathMatch = /^\$([^\s$](?:[^$\n]*?[^\s$])?)\$(?!\d)/.exec(text.slice(i));
      if (mathMatch) {
        i += mathMatch[0].length;
        continue;
      }
    }
    if (text.startsWith(delimiter, i)) {
      return i;
    }
    i += 1;
  }
  return -1;
}

export function parseMarkdownInline(text: string, depth = 0): ReadonlyArray<MarkdownInlineToken> {
  const tokens: Array<MarkdownInlineToken> = [];
  let cursor = 0;
  let tokenIndex = 0;
  const pushText = (slice: string) => {
    if (!slice) return;
    const last = tokens[tokens.length - 1];
    if (last && last.kind === "text") {
      tokens[tokens.length - 1] = { ...last, text: last.text + slice };
    } else {
      tokens.push({ kind: "text", key: `t-${depth}-${tokenIndex++}`, text: slice });
    }
  };

  while (cursor < text.length) {
    const rest = text.slice(cursor);

    // Backslash-escaped punctuation (e.g. \$5, \*foo\*, \`bar\`)
    if (rest.startsWith("\\") && rest.length >= 2) {
      const escapedChar = rest[1]!;
      if (
        escapedChar === "$" ||
        escapedChar === "*" ||
        escapedChar === "`" ||
        escapedChar === "~" ||
        escapedChar === "[" ||
        escapedChar === "]" ||
        escapedChar === "\\"
      ) {
        pushText(escapedChar);
        cursor += 2;
        continue;
      }
    }

    // Inline code: `...`
    if (rest.startsWith("`")) {
      const end = rest.indexOf("`", 1);
      if (end > 0) {
        const codeText = rest.slice(1, end);
        const fileRef = detectFileRefTarget(codeText);
        tokens.push({
          kind: "code",
          key: `c-${depth}-${tokenIndex++}`,
          text: codeText,
          ...(fileRef ? { fileRef } : {}),
        });
        cursor += end + 1;
        continue;
      }
    }

    // Inline math: \( ... \)
    if (rest.startsWith("\\(")) {
      const end = rest.indexOf("\\)", 2);
      if (end > 2) {
        tokens.push({
          kind: "math_inline",
          key: `mi-${depth}-${tokenIndex++}`,
          tex: rest.slice(2, end).trim(),
        });
        cursor += end + 2;
        continue;
      }
    }

    // Inline double-dollar math: $$ ... $$ inside a paragraph/list line
    if (rest.startsWith("$$")) {
      const end = rest.indexOf("$$", 2);
      if (end > 2) {
        const tex = rest.slice(2, end).trim();
        if (tex.length > 0 && !tex.includes("\n")) {
          tokens.push({
            kind: "math_inline",
            key: `mi-${depth}-${tokenIndex++}`,
            tex,
          });
          cursor += end + 2;
          continue;
        }
      }
    }

    // Inline math: $ ... $ (not preceded by \ and not $$)
    if (rest.startsWith("$") && !rest.startsWith("$$")) {
      const match = /^\$([^\s$](?:[^$\n]*?[^\s$])?)\$(?!\d)/.exec(rest);
      if (match?.[1]) {
        tokens.push({
          kind: "math_inline",
          key: `mi-${depth}-${tokenIndex++}`,
          tex: match[1].trim(),
        });
        cursor += match[0].length;
        continue;
      }
    }

    // Markdown link: [label](href)
    if (rest.startsWith("[")) {
      const linkMatch = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(rest);
      if (linkMatch?.[1] && linkMatch[2]) {
        const fileRef = detectFileRefTarget(linkMatch[2]) ?? detectFileRefTarget(linkMatch[1]);
        tokens.push({
          kind: "link",
          key: `l-${depth}-${tokenIndex++}`,
          label: linkMatch[1],
          href: linkMatch[2],
          ...(fileRef ? { fileRef } : {}),
        });
        cursor += linkMatch[0].length;
        continue;
      }
    }

    // Bold: **...** (recursively parses nested inline code, math, links)
    if (rest.startsWith("**") && depth < 4) {
      const end = findDelimitedEnd(rest, 2, "**");
      if (end > 2) {
        tokens.push({
          kind: "bold",
          key: `b-${depth}-${tokenIndex++}`,
          children: parseMarkdownInline(rest.slice(2, end), depth + 1),
        });
        cursor += end + 2;
        continue;
      }
    }

    // Strikethrough: ~~...~~
    if (rest.startsWith("~~") && depth < 4) {
      const end = findDelimitedEnd(rest, 2, "~~");
      if (end > 2) {
        tokens.push({
          kind: "strike",
          key: `s-${depth}-${tokenIndex++}`,
          children: parseMarkdownInline(rest.slice(2, end), depth + 1),
        });
        cursor += end + 2;
        continue;
      }
    }

    // Italic: *...*
    if (rest.startsWith("*") && !rest.startsWith("**") && depth < 4) {
      const end = findDelimitedEnd(rest, 1, "*");
      const inner = end > 1 ? rest.slice(1, end) : "";
      if (
        end > 1 &&
        !inner.startsWith(" ") &&
        !inner.endsWith(" ") &&
        !inner.includes("\n") &&
        inner.length > 0
      ) {
        tokens.push({
          kind: "italic",
          key: `i-${depth}-${tokenIndex++}`,
          children: parseMarkdownInline(inner, depth + 1),
        });
        cursor += end + 1;
        continue;
      }
    }

    pushText(text[cursor]!);
    cursor += 1;
  }

  return tokens;
}

export function serializeTableToMarkdown(
  headers: ReadonlyArray<{ readonly text: string }>,
  rows: ReadonlyArray<{ readonly cells: ReadonlyArray<{ readonly text: string }> }>,
): string {
  const esc = (s: string) => s.replaceAll("|", "\\|");
  const head = `| ${headers.map((h) => esc(h.text)).join(" | ")} |`;
  const sep = `| ${headers.map(() => "---").join(" | ")} |`;
  const body = rows.map((row) => `| ${row.cells.map((c) => esc(c.text)).join(" | ")} |`);
  return [head, sep, ...body].join("\n");
}

export function serializeTableToCsv(
  headers: ReadonlyArray<{ readonly text: string }>,
  rows: ReadonlyArray<{ readonly cells: ReadonlyArray<{ readonly text: string }> }>,
): string {
  const csvCell = (value: string) =>
    /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
  const head = headers.map((h) => csvCell(h.text)).join(",");
  const body = rows.map((row) => row.cells.map((c) => csvCell(c.text)).join(","));
  return [head, ...body].join("\n");
}

export type CodeTokenKind = "plain" | "comment" | "string" | "keyword" | "number" | "type" | "fn";

export interface CodeHighlightToken {
  readonly offset: number;
  readonly kind: CodeTokenKind;
  readonly text: string;
}

const CODE_KEYWORDS = new Set([
  "abstract",
  "as",
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "def",
  "default",
  "delete",
  "do",
  "elif",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "fn",
  "for",
  "from",
  "func",
  "function",
  "go",
  "if",
  "impl",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "is",
  "lambda",
  "let",
  "match",
  "mod",
  "mut",
  "namespace",
  "new",
  "nil",
  "None",
  "not",
  "null",
  "of",
  "or",
  "package",
  "pass",
  "private",
  "protected",
  "pub",
  "public",
  "raise",
  "readonly",
  "return",
  "self",
  "static",
  "struct",
  "super",
  "switch",
  "this",
  "throw",
  "trait",
  "true",
  "True",
  "False",
  "try",
  "type",
  "typeof",
  "undefined",
  "use",
  "var",
  "void",
  "where",
  "while",
  "with",
  "yield",
]);

const HASH_COMMENT_LANGS = new Set([
  "py",
  "python",
  "sh",
  "bash",
  "zsh",
  "shell",
  "yaml",
  "yml",
  "toml",
  "rb",
  "ruby",
  "r",
  "dockerfile",
  "makefile",
]);

const PLAIN_TEXT_LANGS = new Set(["", "text", "txt", "plaintext", "log"]);

/**
 * Lightweight, zero-dependency syntax tokenizer for fenced code blocks inside VS Code webviews.
 * Keeps bundle size tiny while matching VS Code Dark+/Light+ token semantics.
 */
export function tokenizeCodeBlock(
  code: string,
  language: string,
): ReadonlyArray<CodeHighlightToken> {
  const lang = language.trim().toLowerCase();
  if (!code || code.length > 32_000 || PLAIN_TEXT_LANGS.has(lang)) {
    return [{ offset: 0, kind: "plain", text: code }];
  }

  const tokens: Array<CodeHighlightToken> = [];
  const push = (offset: number, kind: CodeTokenKind, text: string) => {
    if (!text) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.kind === kind) {
      tokens[tokens.length - 1] = { offset: prev.offset, kind, text: prev.text + text };
    } else {
      tokens.push({ offset, kind, text });
    }
  };

  const supportsHashComment = HASH_COMMENT_LANGS.has(lang);
  const supportsSqlComment = lang === "sql";
  const isJson = lang === "json" || lang === "jsonc";
  let i = 0;

  while (i < code.length) {
    const ch = code[i]!;
    const next = code[i + 1];

    // Single-line // comments
    if (ch === "/" && next === "/") {
      const nl = code.indexOf("\n", i);
      const end = nl === -1 ? code.length : nl;
      push(i, "comment", code.slice(i, end));
      i = end;
      continue;
    }

    // Block /* ... */ comments
    if (ch === "/" && next === "*") {
      const close = code.indexOf("*/", i + 2);
      const end = close === -1 ? code.length : close + 2;
      push(i, "comment", code.slice(i, end));
      i = end;
      continue;
    }

    // Hash # comments for Python/Shell/YAML/etc.
    if (supportsHashComment && ch === "#") {
      const nl = code.indexOf("\n", i);
      const end = nl === -1 ? code.length : nl;
      push(i, "comment", code.slice(i, end));
      i = end;
      continue;
    }

    // SQL -- comments
    if (supportsSqlComment && ch === "-" && next === "-") {
      const nl = code.indexOf("\n", i);
      const end = nl === -1 ? code.length : nl;
      push(i, "comment", code.slice(i, end));
      i = end;
      continue;
    }

    // Quoted strings ("...", '...', `...`)
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      let j = i + 1;
      while (j < code.length) {
        const cur = code[j]!;
        if (cur === "\\") {
          j += 2;
          continue;
        }
        if (cur === quote) {
          j += 1;
          break;
        }
        if (cur === "\n" && quote !== "`") {
          break;
        }
        j += 1;
      }
      push(i, "string", code.slice(i, j));
      i = j;
      continue;
    }

    // Numbers (int, float, hex)
    if (
      (ch >= "0" && ch <= "9") ||
      (ch === "-" &&
        next !== undefined &&
        next >= "0" &&
        next <= "9" &&
        (i === 0 || !/[A-Za-z0-9_$)]/.test(code[i - 1]!)))
    ) {
      let j = i + 1;
      if (ch === "0" && (next === "x" || next === "X")) {
        j = i + 2;
        while (j < code.length && /[0-9a-fA-F_]/.test(code[j]!)) j += 1;
      } else {
        while (j < code.length && /[0-9._eE]/.test(code[j]!)) j += 1;
      }
      push(i, "number", code.slice(i, j));
      i = j;
      continue;
    }

    // Identifiers, keywords, types, function names
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < code.length && /[A-Za-z0-9_$]/.test(code[j]!)) j += 1;
      const word = code.slice(i, j);
      if (isJson) {
        push(i, word === "true" || word === "false" || word === "null" ? "keyword" : "plain", word);
      } else if (CODE_KEYWORDS.has(word)) {
        push(i, "keyword", word);
      } else if (code[j] === "(") {
        push(i, "fn", word);
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && /[a-z]/.test(word)) {
        push(i, "type", word);
      } else {
        push(i, "plain", word);
      }
      i = j;
      continue;
    }

    push(i, "plain", ch);
    i += 1;
  }

  return tokens;
}
