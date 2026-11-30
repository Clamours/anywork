import { describe, expect, it } from "@effect/vitest";
import type {
  WordEditResult,
  WordExecuteScriptResult,
  WordReadResult,
  WordReviewResult,
} from "@t3tools/contracts";

import type { OfficeApprovalPrompt } from "./OfficeHostAdapter.ts";
import type {
  WordBody,
  WordComment,
  WordNamespace,
  WordParagraph,
  WordRange,
  WordRequestContext,
  WordTable,
  WordTableCell,
  WordTableRow,
  WordTrackedChange,
} from "./officeGlobal.d.ts";
import { createWordHostAdapter } from "./wordAdapter.ts";

interface FakeTableRowSpec {
  readonly isHeader?: boolean;
  readonly cells: Array<{
    text: string;
    readonly colSpan?: number;
    readonly vMerge?: "restart" | "continue";
  }>;
}

interface FakeParagraphSpec {
  kind: "paragraph";
  style: string;
  text: string;
  bold?: boolean;
  italic?: boolean;
  color?: string;
  alignment?: string;
}

interface FakeTableSpec {
  kind: "table";
  rows: Array<FakeTableRowSpec>;
  headerRowCount?: number;
  style?: string;
}

type FakeBlockSpec = FakeParagraphSpec | FakeTableSpec;

interface FakeCommentState {
  id: string;
  authorName: string;
  authorEmail?: string;
  creationDate: string;
  resolved: boolean;
  anchoredText: string;
  content: string;
  replies: Array<{
    id: string;
    authorName: string;
    authorEmail?: string;
    creationDate: string;
    content: string;
  }>;
}

interface FakeTrackedChangeState {
  type: "Added" | "Deleted";
  author: string;
  date: string;
  text: string;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function createFakeWordHost(options?: {
  readonly title?: string;
  readonly blocks?: Array<FakeBlockSpec>;
  readonly selectedParagraphIndices?: Array<number>;
  readonly selectionText?: string;
  readonly trackChangesMode?: string;
  readonly disableGetOoxml?: boolean;
  readonly throwOnTableValues?: boolean;
  readonly disableNativeTrackedChanges?: boolean;
  readonly ooxmlInlineRevisions?: Array<{
    readonly paragraphIndex: number;
    readonly type: "ins" | "del";
    readonly author: string;
    readonly text: string;
  }>;
  readonly headersFooters?: { readonly header?: string; readonly footer?: string };
  readonly footnotes?: ReadonlyArray<{ readonly id: string; readonly text: string }>;
  readonly comments?: Array<FakeCommentState>;
  readonly trackedChanges?: Array<FakeTrackedChangeState>;
}) {
  const blocks: Array<FakeBlockSpec> = options?.blocks ?? [
    { kind: "paragraph", style: "Heading 1", text: "Executive Summary" },
    { kind: "paragraph", style: "Normal", text: "Revenue increased by 10% in Q3." },
  ];
  let selectedIndices: Array<number> = options?.selectedParagraphIndices ?? [1];
  let trackChangesMode = options?.trackChangesMode ?? "Off";
  const trackChangesHistory: Array<string> = [];
  const comments: Array<FakeCommentState> = options?.comments ?? [];
  const trackedChanges: Array<FakeTrackedChangeState> = options?.trackedChanges ?? [];
  let nextCommentSeq = comments.length + 1;
  let nextReplySeq = 1;
  let surgicalSearchCalls = 0;
  let activeRunDepth = 0;

  interface FlatParaRef {
    readonly globalIndex: number;
    readonly getText: () => string;
    readonly setText: (next: string) => void;
    readonly getStyle: () => string;
    readonly setStyle: (next: string) => void;
    readonly getBlockIndex: () => number;
    readonly paraSpec?: FakeParagraphSpec;
    readonly tableIndex?: number;
    readonly rowIndex?: number;
    readonly cellIndex?: number;
  }

  const flattenParagraphs = (): Array<FlatParaRef> => {
    const out: Array<FlatParaRef> = [];
    let tableIdx = 0;
    for (let bIdx = 0; bIdx < blocks.length; bIdx += 1) {
      const blk = blocks[bIdx]!;
      if (blk.kind === "paragraph") {
        out.push({
          globalIndex: out.length,
          getText: () => blk.text,
          setText: (next) => {
            blk.text = next;
          },
          getStyle: () => blk.style,
          setStyle: (next) => {
            blk.style = next;
          },
          getBlockIndex: () => blocks.indexOf(blk),
          paraSpec: blk,
        });
      } else {
        const curTableIdx = tableIdx++;
        for (let rIdx = 0; rIdx < blk.rows.length; rIdx += 1) {
          const row = blk.rows[rIdx]!;
          for (let cIdx = 0; cIdx < row.cells.length; cIdx += 1) {
            const cell = row.cells[cIdx]!;
            out.push({
              globalIndex: out.length,
              getText: () => cell.text,
              setText: (next) => {
                cell.text = next;
              },
              getStyle: () => "Normal",
              setStyle: () => {},
              getBlockIndex: () => blocks.indexOf(blk),
              tableIndex: curTableIdx,
              rowIndex: rIdx,
              cellIndex: cIdx,
            });
          }
        }
      }
    }
    return out;
  };

  const buildCurrentOoxml = (): string => {
    let pCounter = 0;
    const bodyXml: Array<string> = [];
    for (const blk of blocks) {
      if (blk.kind === "paragraph") {
        const pIdx = pCounter++;
        const rev = options?.ooxmlInlineRevisions?.find((r) => r.paragraphIndex === pIdx);
        const revXml = rev
          ? rev.type === "ins"
            ? `<w:ins w:author="${escapeXml(rev.author)}" w:date="2026-05-01T00:00:00Z"><w:r><w:t>${escapeXml(rev.text)}</w:t></w:r></w:ins>`
            : `<w:del w:author="${escapeXml(rev.author)}" w:date="2026-05-01T00:00:00Z"><w:r><w:delText>${escapeXml(rev.text)}</w:delText></w:r></w:del>`
          : "";
        bodyXml.push(
          `<w:p><w:pPr><w:pStyle w:val="${escapeXml(blk.style)}"/></w:pPr><w:r><w:t>${escapeXml(blk.text)}</w:t></w:r>${revXml}</w:p>`,
        );
      } else {
        const rowsXml = blk.rows.map((row) => {
          const trPr = row.isHeader ? "<w:trPr><w:tblHeader/></w:trPr>" : "";
          const cellsXml = row.cells.map((cell) => {
            pCounter += 1;
            const tcPrParts: Array<string> = [];
            if (cell.colSpan && cell.colSpan > 1) {
              tcPrParts.push(`<w:gridSpan w:val="${cell.colSpan}"/>`);
            }
            if (cell.vMerge === "restart") {
              tcPrParts.push(`<w:vMerge w:val="restart"/>`);
            } else if (cell.vMerge === "continue") {
              tcPrParts.push(`<w:vMerge/>`);
            }
            const tcPr = tcPrParts.length > 0 ? `<w:tcPr>${tcPrParts.join("")}</w:tcPr>` : "";
            return `<w:tc>${tcPr}<w:p><w:r><w:t>${escapeXml(cell.text)}</w:t></w:r></w:p></w:tc>`;
          });
          return `<w:tr>${trPr}${cellsXml.join("")}</w:tr>`;
        });
        bodyXml.push(`<w:tbl>${rowsXml.join("")}</w:tbl>`);
      }
    }
    const footnotesPart =
      options?.footnotes && options.footnotes.length > 0
        ? `<pkg:part pkg:name="/word/footnotes.xml"><pkg:xmlData><w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${options.footnotes.map((fn) => `<w:footnote w:id="${escapeXml(fn.id)}"><w:p><w:r><w:t>${escapeXml(fn.text)}</w:t></w:r></w:p></w:footnote>`).join("")}</w:footnotes></pkg:xmlData></pkg:part>`
        : "";
    return `<?xml version="1.0" encoding="UTF-8"?><pkg:package xmlns:pkg="http://schemas.microsoft.com/office/2006/xmlPackage"><pkg:part pkg:name="/word/document.xml"><pkg:xmlData><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${bodyXml.join("")}</w:body></w:document></pkg:xmlData></pkg:part>${footnotesPart}</pkg:package>`;
  };

  const makeSearchMatches = (
    getText: () => string,
    setText: (next: string) => void,
    needle: string,
    searchOptions?: { readonly matchCase?: boolean; readonly matchWholeWord?: boolean },
  ) => {
    surgicalSearchCalls += 1;
    const text = getText();
    const haystack = searchOptions?.matchCase ? text : text.toLowerCase();
    const q = searchOptions?.matchCase ? needle : needle.toLowerCase();
    const offsets: Array<{
      readonly start: number;
      readonly end: number;
      readonly matched: string;
    }> = [];
    if (q.length > 0) {
      let pos = 0;
      while (pos <= haystack.length - q.length) {
        const idx = haystack.indexOf(q, pos);
        if (idx === -1) break;
        offsets.push({ start: idx, end: idx + q.length, matched: text.slice(idx, idx + q.length) });
        pos = idx + q.length;
      }
    }
    const items: Array<WordRange> = offsets.map((span) => {
      const range: WordRange = {
        text: span.matched,
        font: { bold: false, italic: false, color: "#000000" },
        paragraphs: { items: [], load: () => ({ items: [], load: () => ({}) as never }) as never },
        load: () => range,
        select: () => {},
        insertText: (replacement, loc) => {
          const cur = getText();
          if (loc === "Replace") {
            setText(cur.slice(0, span.start) + replacement + cur.slice(span.end));
          } else if (loc === "Before") {
            setText(cur.slice(0, span.start) + replacement + cur.slice(span.start));
          } else if (loc === "After") {
            setText(cur.slice(0, span.end) + replacement + cur.slice(span.end));
          }
          return range;
        },
        delete: () => {
          const cur = getText();
          setText(cur.slice(0, span.start) + cur.slice(span.end));
        },
        insertComment: (content: string) => {
          const id = `cmt-${nextCommentSeq++}`;
          comments.push({
            id,
            authorName: "Agent",
            creationDate: "2026-05-01T00:00:00.000Z",
            resolved: false,
            anchoredText: span.matched,
            content,
            replies: [],
          });
          const cmt: WordComment = { id, load: () => cmt };
          return cmt;
        },
        search: () => ({
          items: [],
          load: () => ({ items: [], load: () => ({}) as never }) as never,
        }),
      };
      return range;
    });
    return {
      items,
      load: () => ({ items, load: () => ({}) as never }),
    };
  };

  const makeRangeForIndices = (indices: ReadonlyArray<number>, customText?: string): WordRange => {
    const idxSet = new Set(indices);
    const minIdx = indices.length > 0 ? Math.min(...indices) : -1;
    const maxIdx = indices.length > 0 ? Math.max(...indices) : -1;
    const range: WordRange & {
      readonly __indices: ReadonlySet<number>;
      readonly __min: number;
      readonly __max: number;
    } = {
      __indices: idxSet,
      __min: minIdx,
      __max: maxIdx,
      get text() {
        if (customText !== undefined) return customText;
        const flat = flattenParagraphs();
        return indices.map((i) => flat[i]?.getText() ?? "").join("\n");
      },
      set text(_v: string) {},
      font: { bold: false, italic: false, color: "#000000" },
      paragraphs: {
        get items() {
          const flat = flattenParagraphs();
          return indices
            .map((i) => flat[i])
            .filter((r): r is FlatParaRef => r !== undefined)
            .map((ref) => makeParagraphHandle(ref));
        },
        set items(_v) {},
        load() {
          return this;
        },
      },
      load() {
        return range;
      },
      select() {
        selectedIndices = [...indices];
      },
      getRange() {
        return range;
      },
      expandTo(other) {
        const otherMeta = other as unknown as { readonly __min?: number; readonly __max?: number };
        const end = otherMeta.__max ?? maxIdx;
        const out: Array<number> = [];
        for (let i = Math.max(0, minIdx); i <= end; i += 1) out.push(i);
        return makeRangeForIndices(out);
      },
      compareLocationWith(other) {
        const otherMeta = other as unknown as {
          readonly __indices?: ReadonlySet<number>;
          readonly __min?: number;
          readonly __max?: number;
        };
        const oSet = otherMeta.__indices;
        if (oSet) {
          let overlap = false;
          for (const i of idxSet) {
            if (oSet.has(i)) {
              overlap = true;
              break;
            }
          }
          if (overlap) return { value: "Equal" };
          if (maxIdx < (otherMeta.__min ?? 0)) return { value: "Before" };
          return { value: "After" };
        }
        return { value: "After" };
      },
      getHtml: () => ({ value: `<p>${escapeXml(range.text)}</p>` }),
      getOoxml: () => ({ value: buildCurrentOoxml() }),
      insertText: (text, loc) => {
        if (loc === "Replace" && indices.length === 1) {
          flattenParagraphs()[indices[0]!]?.setText(text);
        }
        return range;
      },
      insertHtml: (html, loc) => {
        const plain = html.replace(/<[^>]+>/g, "");
        if (loc === "Replace" && indices.length === 1) {
          flattenParagraphs()[indices[0]!]?.setText(plain);
        } else if (loc === "Start" && indices.length === 1) {
          const targetRef = flattenParagraphs()[indices[0]!];
          targetRef?.setText(plain + targetRef.getText());
        } else if (loc === "End" && indices.length === 1) {
          const targetRef = flattenParagraphs()[indices[0]!];
          targetRef?.setText(targetRef.getText() + plain);
        } else if (loc === "Before" || loc === "After") {
          const firstRef = flattenParagraphs()[indices[0] ?? 0];
          if (firstRef) {
            const curIdx = firstRef.getBlockIndex();
            const pos = loc === "Before" ? curIdx : curIdx + 1;
            blocks.splice(pos, 0, { kind: "paragraph", style: "Normal", text: plain });
          }
        }
        return range;
      },
      insertOoxml: () => range,
      insertParagraph: (text, loc) => {
        const firstRef = flattenParagraphs()[indices[0] ?? 0];
        if (firstRef) {
          const curIdx = firstRef.getBlockIndex();
          const pos = loc === "Before" ? curIdx : curIdx + 1;
          blocks.splice(pos, 0, { kind: "paragraph", style: "Normal", text });
        }
        return makeParagraphHandle(flattenParagraphs()[0]!);
      },
      insertTable: (_r, _c, _loc, values) => {
        const tblSpec: FakeTableSpec = {
          kind: "table",
          rows: (values ?? [[""]]).map((r) => ({ cells: r.map((text) => ({ text })) })),
        };
        blocks.push(tblSpec);
        return makeTableHandle(tblSpec);
      },
      insertComment: (content: string) => {
        const id = `cmt-${nextCommentSeq++}`;
        comments.push({
          id,
          authorName: "Agent",
          creationDate: "2026-05-01T00:00:00.000Z",
          resolved: false,
          anchoredText: range.text,
          content,
          replies: [],
        });
        const cmt: WordComment = { id, load: () => cmt };
        return cmt;
      },
      search: (needle, opts) => {
        const firstRef = flattenParagraphs()[indices[0] ?? 0];
        if (!firstRef) return { items: [], load: () => ({ items: [], load: () => ({}) as never }) };
        return makeSearchMatches(firstRef.getText, firstRef.setText, needle, opts);
      },
    };
    return range;
  };

  const makeParagraphHandle = (ref: FlatParaRef): WordParagraph => {
    const resolveCurrentBlock = (): FakeBlockSpec | undefined =>
      ref.paraSpec ?? blocks[ref.getBlockIndex()];
    const resolveCurrentGlobalIndex = (): number => {
      if (ref.paraSpec) {
        const match = flattenParagraphs().find((p) => p.paraSpec === ref.paraSpec);
        if (match) return match.globalIndex;
      }
      return ref.globalIndex;
    };

    const p: WordParagraph = {
      get text() {
        return ref.getText();
      },
      set text(v: string) {
        ref.setText(v);
      },
      get style() {
        return ref.getStyle();
      },
      set style(v: string) {
        ref.setStyle(v);
      },
      set styleBuiltIn(v: string) {
        ref.setStyle(v);
      },
      set alignment(v: string) {
        const blk = resolveCurrentBlock();
        if (blk?.kind === "paragraph") blk.alignment = v;
      },
      font: {
        get bold() {
          const blk = resolveCurrentBlock();
          return blk?.kind === "paragraph" ? blk.bold === true : false;
        },
        set bold(v: boolean) {
          const blk = resolveCurrentBlock();
          if (blk?.kind === "paragraph") blk.bold = v;
        },
        get italic() {
          const blk = resolveCurrentBlock();
          return blk?.kind === "paragraph" ? blk.italic === true : false;
        },
        set italic(v: boolean) {
          const blk = resolveCurrentBlock();
          if (blk?.kind === "paragraph") blk.italic = v;
        },
        get color() {
          const blk = resolveCurrentBlock();
          return blk?.kind === "paragraph" ? (blk.color ?? "#000000") : "#000000";
        },
        set color(v: string) {
          const blk = resolveCurrentBlock();
          if (blk?.kind === "paragraph") blk.color = v;
        },
      },
      load: () => p,
      select: () => {
        selectedIndices = [resolveCurrentGlobalIndex()];
      },
      getRange: () => makeRangeForIndices([resolveCurrentGlobalIndex()]),
      insertText: (text, loc) => {
        if (loc === "Replace") ref.setText(text);
        else if (loc === "Start") ref.setText(text + ref.getText());
        else if (loc === "End") ref.setText(ref.getText() + text);
        return makeRangeForIndices([resolveCurrentGlobalIndex()]);
      },
      insertParagraph: (text, loc) => {
        const curIdx = ref.getBlockIndex();
        const pos = loc === "Before" ? curIdx : curIdx + 1;
        const created: FakeParagraphSpec = { kind: "paragraph", style: "Normal", text };
        blocks.splice(pos, 0, created);
        return makeParagraphHandle({
          globalIndex: ref.globalIndex,
          getText: () => created.text,
          setText: (n) => {
            created.text = n;
          },
          getStyle: () => created.style,
          setStyle: (n) => {
            created.style = n;
          },
          getBlockIndex: () => blocks.indexOf(created),
          paraSpec: created,
        });
      },
      insertHtml: (html, loc) => {
        const plain = html.replace(/<[^>]+>/g, "");
        if (loc === "Replace") ref.setText(plain);
        else if (loc === "Start") ref.setText(plain + ref.getText());
        else if (loc === "End") ref.setText(ref.getText() + plain);
        return makeRangeForIndices([resolveCurrentGlobalIndex()]);
      },
      insertOoxml: () => makeRangeForIndices([resolveCurrentGlobalIndex()]),
      insertTable: (_r, _c, loc, values) => {
        const curIdx = ref.getBlockIndex();
        const pos = loc === "Before" ? curIdx : curIdx + 1;
        const tblSpec: FakeTableSpec = {
          kind: "table",
          rows: (values ?? [[""]]).map((r) => ({ cells: r.map((text) => ({ text })) })),
        };
        blocks.splice(pos, 0, tblSpec);
        return makeTableHandle(tblSpec);
      },
      delete: () => {
        const curIdx = ref.getBlockIndex();
        if (curIdx !== -1) blocks.splice(curIdx, 1);
      },
      search: (needle, opts) => makeSearchMatches(ref.getText, ref.setText, needle, opts),
    };
    return p;
  };

  const makeTableHandle = (tblSpec: FakeTableSpec): WordTable => {
    const tableParaIndices = (): Array<number> => {
      const curBlockIdx = blocks.indexOf(tblSpec);
      return flattenParagraphs()
        .filter((p) => p.getBlockIndex() === curBlockIdx)
        .map((p) => p.globalIndex);
    };

    const makeRowHandle = (rowIndex: number): WordTableRow => {
      const rowSpec = tblSpec.rows[rowIndex]!;
      const makeCellHandle = (cellIndex: number): WordTableCell => {
        const cellSpec = rowSpec.cells[cellIndex]!;
        const cell: WordTableCell = {
          rowIndex,
          cellIndex,
          get value() {
            return cellSpec.text;
          },
          set value(v: string) {
            cellSpec.text = v;
          },
          body: {
            get text() {
              return cellSpec.text;
            },
            load: () => cell.body!,
            getRange: () => {
              const curBlockIdx = blocks.indexOf(tblSpec);
              const match = flattenParagraphs().find(
                (p) =>
                  p.getBlockIndex() === curBlockIdx &&
                  p.rowIndex === rowIndex &&
                  p.cellIndex === cellIndex,
              );
              return makeRangeForIndices(match ? [match.globalIndex] : []);
            },
            insertText: (text, loc) => {
              if (loc === "Replace") cellSpec.text = text;
              else if (loc === "Start") cellSpec.text = text + cellSpec.text;
              else if (loc === "End") cellSpec.text = cellSpec.text + text;
              return makeRangeForIndices([]);
            },
            insertHtml: (html) => {
              cellSpec.text = html.replace(/<[^>]+>/g, "");
              return makeRangeForIndices([]);
            },
            search: (needle, opts) =>
              makeSearchMatches(
                () => cellSpec.text,
                (next) => {
                  cellSpec.text = next;
                },
                needle,
                opts,
              ),
          },
          load: () => cell,
        };
        return cell;
      };

      const row: WordTableRow = {
        rowIndex,
        cells: {
          get items() {
            return rowSpec.cells.map((_c, cIdx) => makeCellHandle(cIdx));
          },
          set items(_v) {},
          load() {
            return this;
          },
        },
        load: () => row,
        insertRows: (loc, _count, values) => {
          const newRows = (values ?? []).map((r) => ({ cells: r.map((text) => ({ text })) }));
          const pos = loc === "Before" ? rowIndex : rowIndex + 1;
          tblSpec.rows.splice(pos, 0, ...newRows);
          return table.rows!;
        },
        delete: () => {
          tblSpec.rows.splice(rowIndex, 1);
        },
      };
      return row;
    };

    const table: WordTable = {
      get rowCount() {
        return tblSpec.rows.length;
      },
      set headerRowCount(v: number) {
        tblSpec.headerRowCount = v;
      },
      set style(v: string) {
        tblSpec.style = v;
      },
      get values() {
        if (options?.throwOnTableValues) {
          throw new Error("RichApi.Error: Cannot read table.values on merged cells");
        }
        return tblSpec.rows.map((row) => row.cells.map((c) => c.text));
      },
      rows: {
        get items() {
          return tblSpec.rows.map((_r, rIdx) => makeRowHandle(rIdx));
        },
        set items(_v) {},
        load() {
          return this;
        },
      },
      load: (props) => {
        if (
          options?.throwOnTableValues &&
          (props === "values" || (Array.isArray(props) && props.includes("values")))
        ) {
          throw new Error("RichApi.Error: table.values unsupported on merged cells");
        }
        return table;
      },
      getRange: () => makeRangeForIndices(tableParaIndices()),
      addRows: (loc, _count, values) => {
        const newRows = (values ?? []).map((r) => ({ cells: r.map((text) => ({ text })) }));
        if (loc === "Start") tblSpec.rows.unshift(...newRows);
        else tblSpec.rows.push(...newRows);
        return table.rows!;
      },
      deleteRows: (rowIndex, count = 1) => {
        tblSpec.rows.splice(rowIndex, count);
      },
    };
    return table;
  };

  const makeCommentAnchorRange = (state: FakeCommentState): WordRange => {
    const range: WordRange = {
      get text() {
        return state.anchoredText;
      },
      set text(v: string) {
        state.anchoredText = v;
      },
      font: { bold: false, italic: false, color: "#000000" },
      paragraphs: { items: [], load: () => ({ items: [], load: () => ({}) as never }) as never },
      load: () => range,
      select: () => {},
      insertText: (text, loc) => {
        if (loc === "Replace") state.anchoredText = text;
        else if (loc === "Start") state.anchoredText = text + state.anchoredText;
        else if (loc === "End") state.anchoredText = state.anchoredText + text;
        return range;
      },
      search: (needle, opts) =>
        makeSearchMatches(
          () => state.anchoredText,
          (next) => {
            state.anchoredText = next;
          },
          needle,
          opts,
        ),
    };
    return range;
  };

  const savedOoxmlSnapshots = new Map<string, Array<FakeBlockSpec>>();

  const body: WordBody = {
    paragraphs: {
      get items() {
        return flattenParagraphs().map((ref) => makeParagraphHandle(ref));
      },
      set items(_v) {},
      load() {
        return this;
      },
    },
    tables: {
      get items() {
        const out: Array<WordTable> = [];
        for (const blk of blocks) {
          if (blk.kind === "table") out.push(makeTableHandle(blk));
        }
        return out;
      },
      set items(_v) {},
      load() {
        return this;
      },
    },
    getRange: (loc) => {
      const flat = flattenParagraphs();
      if (loc === "Start") return makeRangeForIndices(flat.length > 0 ? [0] : []);
      return makeRangeForIndices(flat.map((p) => p.globalIndex));
    },
    getHtml: () => ({
      value: blocks
        .map((b) => (b.kind === "paragraph" ? `<p>${b.text}</p>` : "<table></table>"))
        .join(""),
    }),
    ...(options?.disableGetOoxml
      ? {}
      : {
          getOoxml: () => {
            const xml = buildCurrentOoxml();
            savedOoxmlSnapshots.set(xml, structuredClone(blocks));
            return { value: xml };
          },
        }),
    insertParagraph: (text, loc) => {
      const created: FakeParagraphSpec = { kind: "paragraph", style: "Normal", text };
      if (loc === "Start") blocks.unshift(created);
      else blocks.push(created);
      return makeParagraphHandle(
        flattenParagraphs()[loc === "Start" ? 0 : flattenParagraphs().length - 1]!,
      );
    },
    insertText: (text, loc) => {
      if (loc === "Replace") {
        blocks.splice(0, blocks.length, { kind: "paragraph", style: "Normal", text });
      }
      return makeRangeForIndices([0]);
    },
    insertHtml: (html, loc) => {
      if (loc === "Replace") {
        blocks.splice(0, blocks.length, {
          kind: "paragraph",
          style: "Normal",
          text: html.replace(/<[^>]+>/g, ""),
        });
      }
      return makeRangeForIndices([0]);
    },
    insertOoxml: (ooxml, loc) => {
      const snapshot = savedOoxmlSnapshots.get(ooxml);
      if (loc === "Replace" && snapshot !== undefined) {
        blocks.splice(0, blocks.length, ...structuredClone(snapshot));
      }
      return makeRangeForIndices([0]);
    },
    insertTable: (_r, _c, loc, values) => {
      const tblSpec: FakeTableSpec = {
        kind: "table",
        rows: (values ?? [[""]]).map((r) => ({ cells: r.map((text) => ({ text })) })),
      };
      if (loc === "Start") blocks.unshift(tblSpec);
      else blocks.push(tblSpec);
      return makeTableHandle(tblSpec);
    },
    getComments: () => ({
      items: comments.map((state) => {
        const cmt: WordComment = {
          get id() {
            return state.id;
          },
          get authorName() {
            return state.authorName;
          },
          ...(state.authorEmail !== undefined ? { authorEmail: state.authorEmail } : {}),
          get creationDate() {
            return state.creationDate;
          },
          get resolved() {
            return state.resolved;
          },
          set resolved(v: boolean) {
            state.resolved = v;
          },
          get content() {
            return state.content;
          },
          replies: {
            get items() {
              return state.replies.map((r) => {
                const replyObj = {
                  ...r,
                  load: () => replyObj,
                };
                return replyObj;
              });
            },
            set items(_v) {},
            load() {
              return this;
            },
          },
          load: () => cmt,
          getRange: () => makeCommentAnchorRange(state),
          reply: (text: string) => {
            const replyId = `r-${nextReplySeq++}`;
            state.replies.push({
              id: replyId,
              authorName: "Agent",
              creationDate: "2026-05-02T00:00:00.000Z",
              content: text,
            });
            const rep = { id: replyId, load: () => rep };
            return rep;
          },
          delete: () => {
            const idx = comments.indexOf(state);
            if (idx !== -1) comments.splice(idx, 1);
          },
        };
        return cmt;
      }),
      load() {
        return this;
      },
    }),
    ...(options?.disableNativeTrackedChanges
      ? {}
      : {
          getTrackedChanges: () => ({
            items: trackedChanges.map((state) => {
              const tc: WordTrackedChange = {
                author: state.author,
                date: state.date,
                text: state.text,
                type: state.type,
                load: () => tc,
                accept: () => {
                  const idx = trackedChanges.indexOf(state);
                  if (idx !== -1) trackedChanges.splice(idx, 1);
                },
                reject: () => {
                  const idx = trackedChanges.indexOf(state);
                  if (idx !== -1) trackedChanges.splice(idx, 1);
                },
              };
              return tc;
            }),
            load() {
              return this;
            },
          }),
        }),
    search: (needle, opts) => {
      const allMatches: Array<WordRange> = [];
      for (const ref of flattenParagraphs()) {
        allMatches.push(...makeSearchMatches(ref.getText, ref.setText, needle, opts).items);
      }
      return {
        items: allMatches,
        load() {
          return this;
        },
      };
    },
  };

  const word: WordNamespace = {
    run: async (batch) => {
      const ctx: WordRequestContext = {
        document: {
          body,
          properties: {
            title: options?.title ?? "Memo.docx",
            load() {
              return this;
            },
          },
          ...(options?.headersFooters
            ? {
                sections: {
                  items: [
                    {
                      getHeader: () => ({
                        text: options.headersFooters?.header ?? "",
                        load() {
                          return this;
                        },
                      }),
                      getFooter: () => ({
                        text: options.headersFooters?.footer ?? "",
                        load() {
                          return this;
                        },
                      }),
                    },
                  ],
                  load() {
                    return this;
                  },
                },
              }
            : {}),
          get changeTrackingMode() {
            return trackChangesMode;
          },
          set changeTrackingMode(v: string) {
            trackChangesMode = v;
            trackChangesHistory.push(v);
          },
          load() {
            return this;
          },
          getSelection: () => makeRangeForIndices(selectedIndices, options?.selectionText),
        },
        sync: async () => {},
      };
      activeRunDepth += 1;
      try {
        return await batch(ctx);
      } finally {
        activeRunDepth -= 1;
      }
    },
  };

  return {
    word,
    blocks,
    comments,
    trackedChanges,
    trackChangesHistory,
    isInsideRun: () => activeRunDepth > 0,
    getSurgicalSearchCalls: () => surgicalSearchCalls,
  };
}

describe("wordAdapter (4-tool unified OOXML IR)", () => {
  it("reads outline (with headers/footers), selection block window, table, search, and review modes cleanly", async () => {
    const fake = createFakeWordHost({
      title: "研讨单.docx",
      headersFooters: { header: "历史研讨课", footer: "第 1 页" },
      blocks: [
        { kind: "paragraph", style: "Heading 1", text: "一、研讨任务" },
        { kind: "paragraph", style: "Normal", text: "请根据马锡五审判方式材料完成下表。" },
        {
          kind: "table",
          rows: [
            { isHeader: true, cells: [{ text: "记录关键词、材料出处和组内分歧" }] },
            { cells: [{ text: "" }] },
            { cells: [{ text: "" }] },
            { cells: [{ text: "" }] },
          ],
        },
        { kind: "paragraph", style: "Normal", text: "总结发言要点。" },
      ],
      selectedParagraphIndices: [3, 4, 5],
      selectionText: "",
      disableNativeTrackedChanges: true,
      ooxmlInlineRevisions: [
        { paragraphIndex: 1, type: "ins", author: "Reviewer", text: "（重点）" },
      ],
    });
    const adapter = createWordHostAdapter({ word: fake.word, platformOverride: "macos" });

    // 1. outline mode
    const outline = (await adapter.executeOperation(
      "word_read",
      { mode: "outline" },
      { requestApproval: async () => true },
    )) as WordReadResult;
    expect(outline.irSource).toBe("ooxml");
    expect(outline.totalBlocks).toBe(4);
    expect(outline.headings).toHaveLength(1);
    expect(outline.tables).toEqual([
      {
        blockIndex: 2,
        tableIndex: 0,
        rowCount: 4,
        columnCount: 1,
        hasMergedCells: false,
        headerPreview: "记录关键词、材料出处和组内分歧",
        emptyRowCount: 3,
      },
    ]);
    expect(outline.headersFooters).toEqual([
      { sectionIndex: 0, kind: "header", text: "历史研讨课" },
      { sectionIndex: 0, kind: "footer", text: "第 1 页" },
    ]);

    // 2. selection mode (default) returns full unified block tree around the selected table
    const sel = (await adapter.executeOperation(
      "word_read",
      {},
      { requestApproval: async () => true },
    )) as WordReadResult;
    expect(sel.mode).toBe("selection");
    expect(sel.blocks).toHaveLength(4);
    const tbl = sel.blocks?.[2];
    expect(tbl?.kind).toBe("table");
    if (tbl?.kind === "table") {
      expect(tbl.selected).toBe(true);
      expect(tbl.selectedRowRange).toEqual({ start: 1, end: 3 });
      expect(tbl.emptyRowIndices).toEqual([1, 2, 3]);
    }

    // 3. search mode finds text across paragraphs & tables
    const search = (await adapter.executeOperation(
      "word_read",
      { mode: "search", query: "马锡五" },
      { requestApproval: async () => true },
    )) as WordReadResult;
    expect(search.search?.totalMatches).toBe(1);
    expect(search.search?.matches[0]?.paragraphIndex).toBe(1);

    // 4. review mode falls back seamlessly to unified OOXML IR tracked changes
    const review = (await adapter.executeOperation(
      "word_read",
      { mode: "review" },
      { requestApproval: async () => true },
    )) as WordReadResult;
    expect(review.review?.trackedChangesSource).toBe("ooxml_fallback");
    expect(review.review?.trackedChanges).toHaveLength(1);
    expect(review.review?.trackedChanges[0]?.text).toBe("（重点）");
  });

  it("falls back to Office.js object-model IR seamlessly when body.getOoxml() is unavailable", async () => {
    const fake = createFakeWordHost({
      disableGetOoxml: true,
      blocks: [
        { kind: "paragraph", style: "Heading 1", text: "Fallback Doc" },
        {
          kind: "table",
          rows: [
            { cells: [{ text: "Metric" }, { text: "Value" }] },
            { cells: [{ text: "ARR" }, { text: "$12M" }] },
          ],
        },
      ],
      selectedParagraphIndices: [3, 4],
    });
    const adapter = createWordHostAdapter({ word: fake.word, platformOverride: "web" });

    const res = (await adapter.executeOperation(
      "word_read",
      { mode: "selection" },
      { requestApproval: async () => true },
    )) as WordReadResult;

    expect(res.irSource).toBe("office_js_fallback");
    expect(res.totalBlocks).toBe(2);
    expect(res.totalTables).toBe(1);
    expect(res.blocks?.[1]?.kind).toBe("table");
    if (res.blocks?.[1]?.kind === "table") {
      expect(res.blocks[1].selected).toBe(true);
      expect(res.blocks[1].rows[1]?.cells[1]?.text).toBe("$12M");
    }
  });

  it("executes atomic word_edit batches with surgical redlining, merged-cell safety, container-boundary enforcement, and Track Changes toggle", async () => {
    const fake = createFakeWordHost({
      throwOnTableValues: true,
      blocks: [
        { kind: "paragraph", style: "Normal", text: "Payment is due within 30 days of invoice." },
        {
          kind: "table",
          rows: [
            { isHeader: true, cells: [{ text: "Category" }, { text: "Notes" }] },
            {
              cells: [{ text: "Group A", vMerge: "restart" }, { text: "" }],
            },
            {
              cells: [{ text: "", vMerge: "continue" }, { text: "" }],
            },
          ],
        },
      ],
      selectedParagraphIndices: [0],
    });
    const adapter = createWordHostAdapter({ word: fake.word, platformOverride: "macos" });

    const initial = (await adapter.executeOperation(
      "word_read",
      { mode: "blocks" },
      { requestApproval: async () => true },
    )) as WordReadResult;

    // Container boundary: paragraph ops MUST reject table-cell paragraphIndex cleanly
    await expect(
      adapter.executeOperation(
        "word_edit",
        {
          operations: [{ op: "replace_paragraph", paragraphIndex: 4, text: "Packed text" }],
        },
        { requestApproval: async () => true },
      ),
    ).rejects.toThrow(/update_table_cells/);

    // Merged-cell continuation guard: writing to vMerge continue cell is cleanly rejected with anchor hint
    await expect(
      adapter.executeOperation(
        "word_edit",
        {
          operations: [
            {
              op: "update_table_cells",
              tableIndex: 0,
              cells: [{ rowIndex: 2, cellIndex: 0, text: "Illegal overwrite" }],
            },
          ],
        },
        { requestApproval: async () => true },
      ),
    ).rejects.toThrow(/rowIndex: 1, cellIndex: 0/);

    // Stale checksum is rejected before mutating
    await expect(
      adapter.executeOperation(
        "word_edit",
        {
          expectedChecksum: "wd_stale",
          operations: [{ op: "replace_paragraph", paragraphIndex: 0, text: "New" }],
        },
        { requestApproval: async () => true },
      ),
    ).rejects.toThrow(/Document changed/);

    // Valid atomic batch: surgical paragraph edit + merged-cell-safe multi-row table fill + Track Changes ON
    const edited = (await adapter.executeOperation(
      "word_edit",
      {
        expectedChecksum: initial.documentChecksum,
        operations: [
          {
            op: "replace_paragraph",
            paragraphIndex: 0,
            text: "Payment is due within 15 days of invoice.",
            diffMode: "surgical",
          },
          {
            op: "update_table_cells",
            tableIndex: 0,
            cells: [
              { rowIndex: 1, cellIndex: 1, text: "关键词：巡回审判" },
              { rowIndex: 2, cellIndex: 1, text: "出处：边区档案" },
            ],
          },
        ],
      },
      {
        defaultTrackChanges: true,
        requestApproval: async () => true,
      },
    )) as WordEditResult;

    expect(edited.appliedOperations).toBe(2);
    expect(edited.trackChangesApplied).toBe(true);
    expect(fake.trackChangesHistory).toEqual(["TrackAll", "Off"]);
    expect(edited.results[0]?.editStrategy).toBe("surgical_diff");
    expect(fake.getSurgicalSearchCalls()).toBeGreaterThan(0);
    expect(edited.results[1]?.affectedCells).toBe(2);
    expect(edited.affectedBlocks).toHaveLength(2);
    expect(fake.blocks[0]?.kind === "paragraph" && fake.blocks[0].text).toBe(
      "Payment is due within 15 days of invoice.",
    );
    expect(fake.blocks[1]?.kind === "table" && fake.blocks[1].rows[1]?.cells[1]?.text).toBe(
      "关键词：巡回审判",
    );
    expect(fake.blocks[1]?.kind === "table" && fake.blocks[1].rows[2]?.cells[1]?.text).toBe(
      "出处：边区档案",
    );

    // Respects sidebar Track Changes OFF default when useTrackChanges is omitted
    const directEdit = (await adapter.executeOperation(
      "word_edit",
      {
        operations: [{ op: "format_paragraph", paragraphIndex: 0, bold: true }],
      },
      { defaultTrackChanges: false, requestApproval: async () => true },
    )) as WordEditResult;
    expect(directEdit.trackChangesApplied).toBe(false);
  });

  it("handles word_review lifecycle (add/reply/resolve/delete comment + accept/reject tracked changes) and word_execute_script", async () => {
    const fake = createFakeWordHost({
      blocks: [{ kind: "paragraph", style: "Normal", text: "Clause A defines liability caps." }],
      trackedChanges: [
        { type: "Added", author: "Alice", date: "2026-05-01T00:00:00.000Z", text: "caps" },
        { type: "Deleted", author: "Alice", date: "2026-05-01T00:00:00.000Z", text: "limits" },
      ],
    });
    const adapter = createWordHostAdapter({ word: fake.word, platformOverride: "macos" });
    const approvals: Array<OfficeApprovalPrompt> = [];

    const added = (await adapter.executeOperation(
      "word_review",
      {
        action: "add_comment",
        paragraphIndex: 0,
        searchText: "liability caps",
        content: "Clarify indirect damages.",
      },
      { requestApproval: async () => true },
    )) as WordReviewResult;
    expect(added.commentId).toBe("cmt-1");
    expect(added.anchoredText).toBe("liability caps");

    const replied = (await adapter.executeOperation(
      "word_review",
      { action: "reply_comment", commentId: "cmt-1", content: "Updated in v2." },
      { requestApproval: async () => true },
    )) as WordReviewResult;
    expect(replied.replyId).toBe("r-1");

    const resolved = (await adapter.executeOperation(
      "word_review",
      { action: "resolve_comment", commentId: "cmt-1" },
      { requestApproval: async () => true },
    )) as WordReviewResult;
    expect(resolved.resolved).toBe(true);

    const deleted = (await adapter.executeOperation(
      "word_review",
      { action: "delete_comment", commentId: "cmt-1" },
      {
        requestApproval: async (prompt) => {
          expect(fake.isInsideRun()).toBe(false);
          approvals.push(prompt);
          return true;
        },
      },
    )) as WordReviewResult;
    expect(deleted.action).toBe("delete_comment");
    expect(fake.comments).toHaveLength(0);

    const acceptAll = (await adapter.executeOperation(
      "word_review",
      { action: "accept_all_changes" },
      {
        requestApproval: async (prompt) => {
          expect(fake.isInsideRun()).toBe(false);
          approvals.push(prompt);
          return true;
        },
      },
    )) as WordReviewResult;
    expect(acceptAll.affectedChanges).toBe(2);
    expect(acceptAll.remainingTrackedChanges).toBe(0);

    const scriptRes = (await adapter.executeOperation(
      "word_execute_script",
      {
        summary: "Count paragraphs",
        readOnly: true,
        script:
          "context.document.body.paragraphs.load('text'); await context.sync(); return context.document.body.paragraphs.items.length;",
      },
      {
        requestApproval: async (prompt) => {
          expect(fake.isInsideRun()).toBe(false);
          approvals.push(prompt);
          return true;
        },
      },
    )) as WordExecuteScriptResult;
    expect(scriptRes.result).toBe(1);
    expect(scriptRes.trackChangesApplied).toBe(false);

    // word_edit with requiresApproval must also await approval strictly outside Word.run().
    const approvedEdit = (await adapter.executeOperation(
      "word_edit",
      {
        operations: [{ op: "replace_paragraph", paragraphIndex: 0, text: "Clause A updated." }],
      },
      {
        requiresApproval: true,
        requestApproval: async (prompt) => {
          expect(fake.isInsideRun()).toBe(false);
          approvals.push(prompt);
          return true;
        },
      },
    )) as WordEditResult;
    expect(approvedEdit.appliedOperations).toBe(1);
    expect(approvals).toHaveLength(4);
  });

  it("pre-resolves native handles across top-to-bottom multi-op batches, applies custom styles, and blocks editing deleted paragraphs", async () => {
    const fake = createFakeWordHost({
      blocks: [
        { kind: "paragraph", style: "Normal", text: "First paragraph." },
        { kind: "paragraph", style: "Normal", text: "Second paragraph original." },
        { kind: "paragraph", style: "Normal", text: "Third paragraph to remove." },
      ],
      selectedParagraphIndices: [0],
    });
    const adapter = createWordHostAdapter({ word: fake.word, platformOverride: "macos" });

    // Preflight must reject editing a paragraph deleted earlier in the same batch
    await expect(
      adapter.executeOperation(
        "word_edit",
        {
          operations: [
            { op: "delete_paragraph", paragraphIndex: 1 },
            { op: "replace_paragraph", paragraphIndex: 1, text: "Stale edit" },
          ],
        },
        { requestApproval: async () => true },
      ),
    ).rejects.toThrow(/deleted earlier in the same batch/);

    // Forward-ordered multi-op batch: inserting before paragraph 0 must NOT shift handles for 1 & 2
    const res = (await adapter.executeOperation(
      "word_edit",
      {
        operations: [
          {
            op: "insert_paragraph",
            position: "before",
            paragraphIndex: 0,
            text: "Inserted Banner",
            style: "Custom Banner",
          },
          {
            op: "replace_paragraph",
            paragraphIndex: 1,
            text: "Second paragraph revised.",
            diffMode: "surgical",
          },
          {
            op: "format_paragraph",
            paragraphIndex: 1,
            style: "Clause Body",
          },
          {
            op: "delete_paragraph",
            paragraphIndex: 2,
          },
        ],
      },
      { requestApproval: async () => true },
    )) as WordEditResult;

    expect(res.appliedOperations).toBe(4);
    expect(fake.blocks).toEqual([
      { kind: "paragraph", style: "Custom Banner", text: "Inserted Banner" },
      { kind: "paragraph", style: "Normal", text: "First paragraph." },
      { kind: "paragraph", style: "Clause Body", text: "Second paragraph revised." },
    ]);
  });

  it("supports replace_comment_anchor (surgical diff + reply + resolve), rich navigate targets, and outline footnotes/styles", async () => {
    const fake = createFakeWordHost({
      blocks: [
        { kind: "paragraph", style: "Heading 1", text: "二、责任限制" },
        { kind: "paragraph", style: "Clause Body", text: "Payment is due within 30 days." },
        {
          kind: "table",
          rows: [
            { isHeader: true, cells: [{ text: "Item" }, { text: "Status" }] },
            { cells: [{ text: "Milestone A" }, { text: "Pending" }] },
          ],
        },
      ],
      footnotes: [{ id: "1", text: "See Annex A for statutory cap." }],
      comments: [
        {
          id: "cmt-1",
          authorName: "Legal",
          creationDate: "2026-05-01T00:00:00.000Z",
          resolved: false,
          anchoredText: "within 30 days",
          content: "Please tighten to 15 days.",
          replies: [],
        },
      ],
      selectedParagraphIndices: [0],
    });
    const adapter = createWordHostAdapter({ word: fake.word, platformOverride: "macos" });

    // Outline surfaces custom template styles and document footnotes
    const outline = (await adapter.executeOperation(
      "word_read",
      { mode: "outline" },
      { requestApproval: async () => true },
    )) as WordReadResult;
    expect(outline.styles).toEqual(["Heading 1", "Clause Body"]);
    expect(outline.footnotes).toEqual([
      { id: "1", kind: "footnote", text: "See Annex A for statutory cap." },
    ]);

    // replace_comment_anchor surgically updates the anchored span, posts reply, and resolves comment
    const editRes = (await adapter.executeOperation(
      "word_edit",
      {
        operations: [
          {
            op: "replace_comment_anchor",
            commentId: "cmt-1",
            text: "within 15 days",
            replyText: "Tightened payment window to 15 days.",
            resolveComment: true,
          },
        ],
      },
      { defaultTrackChanges: true, requestApproval: async () => true },
    )) as WordEditResult;
    expect(editRes.appliedOperations).toBe(1);
    expect(editRes.results[0]?.editStrategy).toBe("surgical_diff");
    expect(fake.comments[0]?.anchoredText).toBe("within 15 days");
    expect(fake.comments[0]?.resolved).toBe(true);
    expect(fake.comments[0]?.replies).toHaveLength(1);
    expect(fake.comments[0]?.replies[0]?.content).toBe("Tightened payment window to 15 days.");

    // Rich navigation: table row, comment anchor, and heading text
    const navTableRow = await adapter.navigate({ tableIndex: 0, rowIndex: 1 });
    expect(navTableRow.navigated).toBe(true);
    expect(navTableRow.selection?.hostApp).toBe("word");
    if (navTableRow.selection?.hostApp === "word") {
      expect(navTableRow.selection.textPreview).toContain("Milestone A");
    }

    const navComment = await adapter.navigate({ commentId: "cmt-1" });
    expect(navComment.navigated).toBe(true);
    expect(navComment.selection?.hostApp).toBe("word");
    if (navComment.selection?.hostApp === "word") {
      expect(navComment.selection.textPreview).toBe("within 15 days");
    }

    const navHeading = await adapter.navigate({ headingText: "责任限制" });
    expect(navHeading.navigated).toBe(true);
    expect(navHeading.selection?.hostApp).toBe("word");
    if (navHeading.selection?.hostApp === "word") {
      expect(navHeading.selection.textPreview).toBe("二、责任限制");
    }
  });

  it("saves a backed Word document via document.save() and rejects unsaved documents cleanly", async () => {
    let saveCalls = 0;
    const word: WordNamespace = {
      async run(batch) {
        const context: WordRequestContext = {
          document: {
            body: {
              paragraphs: { items: [], load: () => ({ items: [], load: () => ({}) as never }) },
              tables: { items: [], load: () => ({ items: [], load: () => ({}) as never }) },
              insertParagraph: () => ({}) as never,
              search: () => ({ items: [], load: () => ({}) as never }),
            },
            properties: {
              title: "Contract Draft",
              load() {
                return this;
              },
            },
            load() {
              return this;
            },
            getSelection: () => ({}) as never,
            save() {
              saveCalls += 1;
            },
          },
          async sync() {},
        };
        return batch(context);
      },
    };

    const adapter = createWordHostAdapter({
      word,
      office: {
        onReady: async () => ({}),
        context: { document: { url: "/Users/alice/Downloads/Contract.docx" } },
      },
      platformOverride: "macos",
    });

    const saved = await adapter.executeOperation("save", {}, { requestApproval: async () => true });
    expect(saveCalls).toBe(1);
    expect(saved).toEqual({
      saved: true,
      hostApp: "word",
      documentTitle: "Contract.docx",
      documentUrl: "/Users/alice/Downloads/Contract.docx",
    });

    const unsavedAdapter = createWordHostAdapter({
      word,
      office: { onReady: async () => ({}), context: { document: { url: "" } } },
      platformOverride: "macos",
    });
    await expect(
      unsavedAdapter.executeOperation("save", {}, { requestApproval: async () => true }),
    ).rejects.toThrow("has not been saved to a file location yet");
  });
});
