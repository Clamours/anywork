import { normalizeRange } from "@betteroffice/xlsx";
import {
  defineXlsxPlugin,
  XlsxEditor,
  type XlsxAsyncEditorApi,
  type XlsxPlugin,
} from "@betteroffice/xlsx-react";
import { useGT } from "gt-react";
import { useRef } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { FileSurfaceLoading } from "../fileSurfaceChrome";
import { useXlsxI18n } from "./betterOfficeI18n";
import "./betterOfficeTheme.css";
import {
  formatRangeA1,
  type OfficeEditorCallbacks,
  type OfficeSelectionPayload,
} from "./officeEditBridge";

const CITE_PLUGIN_ID = "t3-xlsx-chat-bridge";
const CITE_COMMAND_ID = "cite-to-chat";
const MAX_CITED_ROWS = 40;
const MAX_CITED_COLS = 16;
const EMPTY_PLUGINS: readonly XlsxPlugin[] = [];

function escapeMarkdownCell(value: string): string {
  return value.replaceAll("|", "\\|").replaceAll(/\r?\n/g, " ");
}

function formatCellsMarkdownTable(
  rows: ReadonlyArray<ReadonlyArray<{ readonly displayText: string }>>,
): string {
  if (rows.length === 0) return "";
  const width = Math.max(...rows.map((row) => row.length));
  if (width === 0) return "";
  const lines = rows.map(
    (row) =>
      `| ${Array.from({ length: width }, (_, index) => escapeMarkdownCell(row[index]?.displayText ?? "")).join(" | ")} |`,
  );
  if (lines.length === 1) return lines[0] ?? "";
  const separator = `| ${Array.from({ length: width }, () => "---").join(" | ")} |`;
  return [lines[0], separator, ...lines.slice(1)].join("\n");
}

export default function Spreadsheet(
  props: {
    readonly bytes: ArrayBuffer;
    readonly bytesView?: Uint8Array;
    readonly name: string;
    readonly readOnly?: boolean;
    readonly onError: (error: unknown) => void;
  } & OfficeEditorCallbacks,
) {
  const gt = useGT();
  const xlsxI18n = useXlsxI18n();
  const apiRef = useRef<XlsxAsyncEditorApi | null>(null);

  const fileBytes = props.bytesView ?? new Uint8Array(props.bytes);
  const handleError = useStableCallback(props.onError);

  const handleReady = useStableCallback((api: XlsxAsyncEditorApi) => {
    apiRef.current = api;
    props.onEditorHandleChange?.({
      exportBytes: async () => (apiRef.current ? await apiRef.current.save() : null),
    });
    return () => {
      if (apiRef.current === api) {
        apiRef.current = null;
        props.onEditorHandleChange?.(null);
      }
    };
  });

  const handleDocumentChange = useStableCallback(() => {
    if (props.readOnly) return;
    props.onDocumentChange?.();
    props.onDirtyChange?.(true);
  });

  const handleSave = useStableCallback((savedBytes: Uint8Array) => {
    if (props.readOnly || !props.onSaveBytes) return;
    void props.onSaveBytes(savedBytes);
  });

  const sendSelectionToChat = useStableCallback((payload: OfficeSelectionPayload) => {
    props.onSendSelectionToChat?.(payload);
  });

  const hasChatBridge = Boolean(props.onSendSelectionToChat);
  const citeLabel = gt("Cite to chat");
  const readFailedLabel = gt("Could not read selected cells.");
  const fileName = props.name;

  const plugins: readonly XlsxPlugin[] = hasChatBridge
    ? [
        defineXlsxPlugin<null>({
          id: CITE_PLUGIN_ID,
          revision: `${fileName}|${citeLabel}`,
          createState: () => null,
          commands: [
            {
              id: CITE_COMMAND_ID,
              label: citeLabel,
              mutatesDocument: false,
              execute: async (context) => {
                const selection = context.snapshot.selection;
                if (!selection) {
                  return { ok: true, status: "noop" };
                }
                const rawRange = selection.cells
                  ? normalizeRange(selection.cells)
                  : { top: 0, left: 0, bottom: 0, right: 0 };
                const clampedRange = {
                  top: rawRange.top,
                  left: rawRange.left,
                  bottom: Math.min(rawRange.bottom, rawRange.top + MAX_CITED_ROWS - 1),
                  right: Math.min(rawRange.right, rawRange.left + MAX_CITED_COLS - 1),
                };
                const a1 = formatRangeA1(clampedRange);
                const read = await context.read.readCells({
                  ranges: [{ sheetId: selection.sheetId, range: { kind: "a1", a1 } }],
                });
                if (!read.ok) {
                  return {
                    ok: false,
                    failure: { code: "read-failed", message: readFailedLabel },
                  };
                }
                const sheetName =
                  read.sheets.find((sheet) => sheet.sheetId === selection.sheetId)?.name ??
                  `Sheet ${selection.sheetIndex + 1}`;
                const cells = read.ranges[0]?.cells ?? [];
                const table = formatCellsMarkdownTable(cells);
                const label = `${fileName} · ${sheetName}!${a1}`;
                const promptSnippet = table ? `> [${label}]\n${table}` : `> [${label}]`;
                sendSelectionToChat({ label, promptSnippet });
                return { ok: true, status: "executed" };
              },
            },
          ],
          toolbar: [CITE_COMMAND_ID],
        }),
      ]
    : EMPTY_PLUGINS;

  return (
    <div data-bo-editor="xlsx" className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <XlsxEditor
        file={fileBytes}
        fileName={props.name}
        readOnly={Boolean(props.readOnly)}
        {...(xlsxI18n ? { i18n: xlsxI18n } : {})}
        downloadOnSave={false}
        onReady={handleReady}
        onDocumentChange={handleDocumentChange}
        onSave={handleSave}
        onError={handleError}
        plugins={plugins}
        loadingIndicator={<FileSurfaceLoading />}
        style={{ flex: 1, minHeight: 0, height: "100%" }}
      />
    </div>
  );
}
