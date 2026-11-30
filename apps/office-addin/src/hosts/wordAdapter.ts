import {
  OFFICE_AUTOMATION_MAX_WORD_BLOCKS,
  OFFICE_AUTOMATION_MAX_WORD_RICH_CONTENT_CHARS,
  OFFICE_AUTOMATION_MAX_WORD_TABLE_ROWS,
  OFFICE_AUTOMATION_WORD_V1_OPERATIONS,
  OfficeNavigateInput,
  WordEditInput,
  WordExecuteScriptInput,
  WordReadInput,
  WordReviewInput,
  type OfficeAutomationOperation,
  type OfficeHostPlatform,
  type OfficeNavigateResult,
  type OfficeSaveResult,
  type OfficeSelectionContext,
  type WordReadMode,
  type WordReadResult,
  type WordTableBlock,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import {
  OfficeAdapterError,
  deriveDocumentTitle,
  highestSupportedRequirementVersion,
  isOfficeRequirementSetSupported,
  mapOfficePlatform,
  type OfficeApprovalRequester,
  type OfficeHostAdapter,
  type OfficeHostDocumentInfo,
} from "./OfficeHostAdapter.ts";
import type { OfficeNamespace, WordNamespace } from "./officeGlobal.d.ts";
import { readRichContentFromTarget } from "./word/wordCommon.ts";
import {
  computeWordHeadingPathFromIr,
  searchWordIr,
  sliceBlocksForSelection,
  sliceBlocksWindow,
  sliceTableBlockRows,
} from "./word/wordOoxmlIr.logic.ts";
import { executeWordReview, readWordReviewSummary } from "./word/wordReview.ts";
import { executeWordScript } from "./word/wordScript.ts";
import { loadWordDocumentSnapshot } from "./word/wordSnapshot.ts";
import { executeWordEdit } from "./word/wordWrite.ts";

const decodeNavigateInput = Schema.decodeUnknownSync(OfficeNavigateInput);
const decodeWordReadInput = Schema.decodeUnknownSync(WordReadInput);
const decodeWordEditInput = Schema.decodeUnknownSync(WordEditInput);
const decodeWordReviewInput = Schema.decodeUnknownSync(WordReviewInput);
const decodeWordExecuteScriptInput = Schema.decodeUnknownSync(WordExecuteScriptInput);

const DEFAULT_SELECTION_CONTEXT_BEFORE = 8;
const DEFAULT_SELECTION_CONTEXT_AFTER = 4;

function resolveEffectiveReadMode(input: WordReadInput): WordReadMode {
  if (input.mode !== undefined) return input.mode;
  if (input.query !== undefined) return "search";
  if (input.tableIndex !== undefined) return "table";
  if (input.startBlock !== undefined) return "blocks";
  return "selection";
}

const WORD_API_VERSIONS = ["1.9", "1.8", "1.7", "1.6", "1.5", "1.4", "1.3", "1.2", "1.1"] as const;

function probeWordCapabilities(office: OfficeNamespace | undefined): ReadonlyArray<string> {
  const requirements = office?.context?.requirements;
  if (!requirements || typeof requirements.isSetSupported !== "function") {
    return [];
  }
  const caps: Array<string> = [];
  const highest = highestSupportedRequirementVersion(requirements, "WordApi", WORD_API_VERSIONS);
  if (highest) {
    caps.push(`WordApi:${highest}`);
  }
  if (isOfficeRequirementSetSupported(requirements, "WordApi", "1.6")) {
    caps.push("track_changes");
  } else {
    caps.push("unsupported:track_changes");
  }
  if (isOfficeRequirementSetSupported(requirements, "WordApi", "1.4")) {
    caps.push("comments");
  } else {
    caps.push("unsupported:comments");
  }
  if (isOfficeRequirementSetSupported(requirements, "WordApi", "1.3")) {
    caps.push("tables");
  }
  return caps;
}

export function createWordHostAdapter(deps?: {
  readonly word?: WordNamespace;
  readonly office?: OfficeNamespace;
  readonly platformOverride?: OfficeHostPlatform;
}): OfficeHostAdapter {
  const getWord = (): WordNamespace => {
    const instance = deps?.word ?? (typeof window !== "undefined" ? window.Word : undefined);
    if (!instance) {
      throw new OfficeAdapterError({
        errorTag: "OfficeAutomationExecutionError",
        message: "Microsoft Word runtime (Word.run) is not available in this window.",
      });
    }
    return instance;
  };

  const getOffice = (): OfficeNamespace | undefined =>
    deps?.office ?? (typeof window !== "undefined" ? window.Office : undefined);

  const hostPlatform =
    deps?.platformOverride ?? mapOfficePlatform(getOffice()?.context?.platform ?? undefined);

  const getDocumentUrl = (): string | undefined =>
    getOffice()?.context?.document?.url?.trim() || undefined;

  const getSelection = async (): Promise<OfficeSelectionContext | null> => {
    const word = getWord();
    const documentUrl = getDocumentUrl();
    return word.run(async (context) => {
      const snapshot = await loadWordDocumentSnapshot(
        context,
        documentUrl ? { documentUrl } : undefined,
      );
      return snapshot.selection;
    });
  };

  const getDocumentInfo = async (): Promise<OfficeHostDocumentInfo> => {
    const documentUrl = getDocumentUrl();
    const word = getWord();
    return word.run(async (context) => {
      const snapshot = await loadWordDocumentSnapshot(
        context,
        documentUrl ? { documentUrl } : undefined,
      );
      const documentTitle = deriveDocumentTitle(documentUrl, snapshot.documentTitle);
      return {
        ...(documentTitle ? { documentTitle } : {}),
        ...(documentUrl ? { documentUrl } : {}),
        selection: snapshot.selection,
      };
    });
  };

  const navigate = async (input: {
    readonly paragraphIndex?: number;
    readonly tableIndex?: number;
    readonly rowIndex?: number;
    readonly commentId?: string;
    readonly headingText?: string;
  }): Promise<OfficeNavigateResult> => {
    const word = getWord();
    const documentUrl = getDocumentUrl();
    return word.run(async (context) => {
      const body = context.document.body;

      if (input.commentId !== undefined) {
        if (typeof body.getComments !== "function") {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationUnsupportedOperationError",
            message: "This version of Microsoft Word does not support navigating to comments.",
          });
        }
        const commentsCol = body.getComments();
        commentsCol.load("items");
        await context.sync();
        for (const c of commentsCol.items) {
          c.load("id");
        }
        if (commentsCol.items.length > 0) await context.sync();
        const target = commentsCol.items.find((c) => c.id === input.commentId);
        if (!target || typeof target.getRange !== "function") {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `Comment "${input.commentId}" was not found.`,
          });
        }
        const range = target.getRange();
        range.load("text");
        range.select();
        await context.sync();
        return {
          navigated: true,
          selection: {
            hostApp: "word",
            textPreview: (range.text ?? "").trim().slice(0, 140),
            paragraphCount: 1,
            hasTable: false,
          },
        };
      }

      if (input.tableIndex !== undefined) {
        body.tables.load("items");
        await context.sync();
        const table = body.tables.items[input.tableIndex];
        if (!table) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `Table index ${input.tableIndex} is out of bounds (${body.tables.items.length} tables).`,
          });
        }
        let selectedViaRow = false;
        if (input.rowIndex !== undefined && table.rows) {
          table.rows.load("items");
          await context.sync();
          const row = table.rows.items[input.rowIndex];
          if (!row) {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationExecutionError",
              message: `Row index ${input.rowIndex} is out of bounds in table #${input.tableIndex} (${table.rows.items.length} rows).`,
            });
          }
          if (row.cells) {
            row.cells.load("items");
            await context.sync();
            const firstCell = row.cells.items[0];
            const cellRange = firstCell?.body?.getRange?.("Start");
            if (cellRange) {
              cellRange.select();
              await context.sync();
              selectedViaRow = true;
            }
          }
        }
        if (!selectedViaRow) {
          const tableRange = table.getRange?.("Start");
          if (tableRange) {
            tableRange.select();
            await context.sync();
          } else {
            const snapshot = await loadWordDocumentSnapshot(
              context,
              documentUrl ? { documentUrl } : undefined,
            );
            const tblBlock = snapshot.ir.blocks.find(
              (b): b is WordTableBlock => b.kind === "table" && b.tableIndex === input.tableIndex,
            );
            const targetParaIdx =
              tblBlock?.rows[input.rowIndex ?? 0]?.cells[0]?.paragraphIndices[0] ??
              tblBlock?.startParagraphIndex;
            if (targetParaIdx !== undefined && body.paragraphs.items[targetParaIdx]) {
              body.paragraphs.items[targetParaIdx]!.select();
              await context.sync();
            }
          }
        }
        const postSnap = await loadWordDocumentSnapshot(
          context,
          documentUrl ? { documentUrl } : undefined,
        );
        return {
          navigated: true,
          selection: postSnap.selection,
        };
      }

      if (input.headingText !== undefined) {
        const snapshot = await loadWordDocumentSnapshot(
          context,
          documentUrl ? { documentUrl } : undefined,
        );
        const needle = input.headingText.trim().toLowerCase();
        const heading =
          snapshot.ir.headings.find((h) => h.text.trim().toLowerCase() === needle) ??
          snapshot.ir.headings.find((h) => h.text.trim().toLowerCase().includes(needle));
        if (!heading) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `Heading matching "${input.headingText}" was not found.`,
          });
        }
        const target = body.paragraphs.items[heading.paragraphIndex];
        if (!target) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `Heading paragraph index ${heading.paragraphIndex} is out of bounds.`,
          });
        }
        target.select();
        await context.sync();
        return {
          navigated: true,
          selection: {
            hostApp: "word",
            textPreview: heading.text.slice(0, 140),
            paragraphCount: 1,
            hasTable: false,
          },
        };
      }

      const paragraphs = body.paragraphs;
      paragraphs.load("text");
      await context.sync();
      const idx = input.paragraphIndex ?? 0;
      const target = paragraphs.items[idx];
      if (!target) {
        throw new OfficeAdapterError({
          errorTag: "OfficeAutomationExecutionError",
          message: `Paragraph index ${idx} is out of bounds (${paragraphs.items.length} paragraphs).`,
        });
      }
      target.select();
      await context.sync();
      return {
        navigated: true,
        selection: {
          hostApp: "word",
          textPreview: target.text.trim().slice(0, 140),
          paragraphCount: 1,
          hasTable: false,
        },
      };
    });
  };

  const subscribeSelectionChanged = async (
    listener: (selection: OfficeSelectionContext | null) => void,
  ): Promise<() => void> => {
    const office = getOffice();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    const triggerRefresh = () => {
      if (disposed) return;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        if (disposed) return;
        void getSelection()
          .then((selection) => {
            if (!disposed) listener(selection);
          })
          .catch(() => {});
      }, 200);
    };

    const doc = office?.context?.document;
    const eventType = office?.EventType?.DocumentSelectionChanged;
    if (doc?.addHandlerAsync && eventType !== undefined) {
      await new Promise<void>((resolve) => {
        doc.addHandlerAsync!(eventType, triggerRefresh, () => resolve());
      });
    }
    const onFocus = () => triggerRefresh();
    if (typeof window !== "undefined") {
      window.addEventListener("focus", onFocus);
    }

    return () => {
      disposed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", onFocus);
      }
      if (doc?.removeHandlerAsync && eventType !== undefined) {
        doc.removeHandlerAsync(eventType, { handler: triggerRefresh });
      }
    };
  };

  const executeWordRead = async (input: WordReadInput): Promise<WordReadResult> => {
    const word = getWord();
    const documentUrl = getDocumentUrl();
    const mode = resolveEffectiveReadMode(input);

    return word.run(async (context): Promise<WordReadResult> => {
      const snapshot = await loadWordDocumentSnapshot(context, {
        ...(documentUrl ? { documentUrl } : {}),
        includeHeadersFooters: mode === "outline",
      });
      const { ir } = snapshot;

      const base = {
        mode,
        documentTitle: snapshot.documentTitle,
        irSource: ir.irSource,
        totalBlocks: ir.blocks.length,
        totalParagraphs: ir.totalParagraphs,
        totalTables: ir.totalTables,
        totalChars: ir.totalChars,
        trackChangesSupported: snapshot.trackChangesSupported,
        trackChangesMode: snapshot.trackChangesMode,
        documentChecksum: ir.documentChecksum,
        selection: snapshot.selection,
        selectionLocation: ir.selectionLocation,
      };

      if (mode === "outline") {
        return {
          ...base,
          headings: [...ir.headings],
          tables: [...ir.tables],
          ...(snapshot.headersFooters && snapshot.headersFooters.length > 0
            ? { headersFooters: [...snapshot.headersFooters] }
            : {}),
          ...(ir.footnotes.length > 0 ? { footnotes: [...ir.footnotes] } : {}),
          ...(ir.styles.length > 0 ? { styles: [...ir.styles] } : {}),
        };
      }

      if (mode === "search") {
        if (!input.query) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: "`query` is required when `mode` is `search`.",
          });
        }
        const search = searchWordIr(ir, {
          query: input.query,
          ...(input.matchCase !== undefined ? { matchCase: input.matchCase } : {}),
          ...(input.matchWholeWord !== undefined ? { matchWholeWord: input.matchWholeWord } : {}),
          ...(input.maxResults !== undefined ? { maxResults: input.maxResults } : {}),
        });
        return { ...base, search };
      }

      if (mode === "review") {
        const review = await readWordReviewSummary(context, ir, {
          include: input.includeReview ?? "all",
          includeResolvedComments: input.includeResolvedComments !== false,
          maxItems: input.maxReviewItems ?? 50,
        });
        return { ...base, review };
      }

      if (mode === "table") {
        const maxRows = Math.min(input.maxRows ?? 50, OFFICE_AUTOMATION_MAX_WORD_TABLE_ROWS);
        const startRow = input.startRow ?? 0;

        let targetTable: WordTableBlock | undefined;
        if (input.tableIndex !== undefined) {
          targetTable = ir.blocks.find(
            (b): b is WordTableBlock => b.kind === "table" && b.tableIndex === input.tableIndex,
          );
          if (!targetTable) {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationExecutionError",
              message: `Table index ${input.tableIndex} is out of bounds (${ir.totalTables} tables).`,
            });
          }
        } else {
          targetTable = ir.blocks.find(
            (b): b is WordTableBlock => b.kind === "table" && b.selected === true,
          );
        }

        if (!targetTable) {
          return {
            ...base,
            tables: [...ir.tables],
            blocks: [],
          };
        }

        const sliced = sliceTableBlockRows(targetTable, { startRow, maxRows });
        return {
          ...base,
          tables: [...ir.tables],
          startBlock: sliced.blockIndex,
          blocks: [sliced],
          truncated: sliced.truncatedRows === true,
          headingPath: computeWordHeadingPathFromIr(ir, sliced.blockIndex),
        };
      }

      // mode === "selection" | "blocks"
      const maxBlocks = Math.min(input.maxBlocks ?? 40, OFFICE_AUTOMATION_MAX_WORD_BLOCKS);
      const includeFormat = input.includeFormat ?? "text";
      const maxContentChars = Math.min(
        input.maxContentChars ?? OFFICE_AUTOMATION_MAX_WORD_RICH_CONTENT_CHARS,
        OFFICE_AUTOMATION_MAX_WORD_RICH_CONTENT_CHARS,
      );

      const window =
        mode === "selection"
          ? sliceBlocksForSelection(ir, {
              contextBefore: input.contextBefore ?? DEFAULT_SELECTION_CONTEXT_BEFORE,
              contextAfter: input.contextAfter ?? DEFAULT_SELECTION_CONTEXT_AFTER,
              maxBlocks,
            })
          : sliceBlocksWindow(ir, {
              startBlock: input.startBlock ?? 0,
              maxBlocks,
            });

      const rich =
        includeFormat === "html" || includeFormat === "ooxml"
          ? await readRichContentFromTarget(
              mode === "selection" ? context.document.getSelection() : context.document.body,
              includeFormat,
              () => context.sync(),
              maxContentChars,
            )
          : null;

      const headingPath =
        ir.selectionLocation?.headingPath ?? computeWordHeadingPathFromIr(ir, window.startBlock);

      return {
        ...base,
        headingPath,
        startBlock: window.startBlock,
        blocks: window.blocks,
        truncated: window.truncated,
        ...rich,
      };
    });
  };

  const executeOperation = async (
    operation: OfficeAutomationOperation,
    rawInput: unknown,
    options: {
      readonly requiresApproval?: boolean;
      readonly defaultTrackChanges?: boolean;
      readonly requestApproval: OfficeApprovalRequester;
      readonly signal?: AbortSignal;
    },
  ): Promise<unknown> => {
    const word = getWord();
    const documentUrl = getDocumentUrl();
    const defaultTrackChanges = options.defaultTrackChanges !== false;

    switch (operation) {
      case "status":
        return getDocumentInfo();

      case "navigate": {
        const input = decodeNavigateInput(rawInput ?? {});
        return navigate({
          ...(input.paragraphIndex !== undefined ? { paragraphIndex: input.paragraphIndex } : {}),
          ...(input.tableIndex !== undefined ? { tableIndex: input.tableIndex } : {}),
          ...(input.rowIndex !== undefined ? { rowIndex: input.rowIndex } : {}),
          ...(input.commentId !== undefined ? { commentId: input.commentId } : {}),
          ...(input.headingText !== undefined ? { headingText: input.headingText } : {}),
        });
      }

      case "save":
        return word.run(async (context): Promise<OfficeSaveResult> => {
          if (typeof context.document.save !== "function") {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationUnsupportedOperationError",
              message: "This version of Microsoft Word does not support programmatic save.",
            });
          }
          if (!documentUrl) {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationExecutionError",
              message:
                "This Word document has not been saved to a file location yet. Save it once in Word (Cmd+S / Ctrl+S) first.",
            });
          }
          let titleFromProps: string | undefined;
          try {
            context.document.properties?.load("title");
            await context.sync();
            titleFromProps = context.document.properties?.title?.trim() || undefined;
          } catch {
            titleFromProps = undefined;
          }
          context.document.save();
          await context.sync();
          return {
            saved: true,
            hostApp: "word",
            documentTitle: deriveDocumentTitle(documentUrl, titleFromProps) ?? null,
            documentUrl,
          };
        });

      case "word_read": {
        const input = decodeWordReadInput(rawInput ?? {});
        return executeWordRead(input);
      }

      case "word_edit": {
        const input = decodeWordEditInput(rawInput ?? {});
        return executeWordEdit(word, input, {
          ...(documentUrl ? { documentUrl } : {}),
          ...(options.requiresApproval !== undefined
            ? { requiresApproval: options.requiresApproval }
            : {}),
          defaultTrackChanges,
          requestApproval: options.requestApproval,
          ...(options.signal ? { signal: options.signal } : {}),
        });
      }

      case "word_review": {
        const input = decodeWordReviewInput(rawInput ?? {});
        return executeWordReview(word, input, {
          ...(options.requiresApproval !== undefined
            ? { requiresApproval: options.requiresApproval }
            : {}),
          requestApproval: options.requestApproval,
          ...(options.signal ? { signal: options.signal } : {}),
        });
      }

      case "word_execute_script": {
        const input = decodeWordExecuteScriptInput(rawInput ?? {});
        return executeWordScript(word, input, {
          ...(documentUrl ? { documentUrl } : {}),
          defaultTrackChanges,
          requestApproval: options.requestApproval,
          ...(options.signal ? { signal: options.signal } : {}),
        });
      }

      default:
        throw new OfficeAdapterError({
          errorTag: "OfficeAutomationUnsupportedOperationError",
          message: `Word host adapter does not support operation "${operation}".`,
        });
    }
  };

  return {
    hostApp: "word",
    hostPlatform,
    supportedOperations: OFFICE_AUTOMATION_WORD_V1_OPERATIONS,
    get hostCapabilities() {
      return probeWordCapabilities(getOffice());
    },
    isLiveHost: true,
    getDocumentInfo,
    getSelection,
    navigate,
    subscribeSelectionChanged,
    executeOperation,
  };
}
