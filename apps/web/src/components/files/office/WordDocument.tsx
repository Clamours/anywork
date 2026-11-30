import "@betteroffice/docx-react/styles.css";
import {
  DocxEditor,
  EditorToolbar,
  ToolbarButton,
  ToolbarSeparator,
  type DocxEditorRef,
  type DocxErrorInfo,
} from "@betteroffice/docx-react";
import { useGT } from "gt-react";
import { SendIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { FileSurfaceLoading } from "../fileSurfaceChrome";
import { useDocxI18n } from "./betterOfficeI18n";
import "./betterOfficeTheme.css";
import { wordFonts } from "./fonts";
import type { OfficeEditorCallbacks, OfficeSelectionPayload } from "./officeEditBridge";

const DOCX_FONT_PROVIDER = wordFonts();

export default function WordDocument(
  props: {
    readonly bytes: ArrayBuffer;
    readonly name: string;
    readonly readOnly?: boolean;
    readonly onError: (error: unknown) => void;
  } & OfficeEditorCallbacks,
) {
  const gt = useGT();
  const appearance = useRenderedAppearance();
  const docxI18n = useDocxI18n();
  const editorRef = useRef<DocxEditorRef>(null);

  const handleError = useStableCallback((cause: Error, info?: DocxErrorInfo) => {
    if (info?.recoverable) return;
    props.onError(cause);
  });

  const handleDocumentChange = useStableCallback(() => {
    if (props.readOnly) return;
    props.onDocumentChange?.();
    props.onDirtyChange?.(true);
  });

  const handleSave = useStableCallback((buffer: ArrayBuffer) => {
    if (props.readOnly || !props.onSaveBytes) return;
    void props.onSaveBytes(new Uint8Array(buffer));
  });

  const onEditorHandleChange = useStableCallback(
    (handle: Parameters<NonNullable<OfficeEditorCallbacks["onEditorHandleChange"]>>[0]) => {
      props.onEditorHandleChange?.(handle);
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Register imperative export handle with the parent OfficeSaveController for autosave, Cmd+S, and export.
  useEffect(() => {
    onEditorHandleChange({
      exportBytes: async () => {
        const editor = editorRef.current;
        if (!editor) return null;
        const buffer = await editor.save();
        return buffer ? new Uint8Array(buffer) : null;
      },
    });
    return () => {
      onEditorHandleChange(null);
    };
  }, [onEditorHandleChange]);

  const handleCiteSelection = useStableCallback(() => {
    const send = props.onSendSelectionToChat;
    const editor = editorRef.current;
    if (!send || !editor) return;
    void editor
      .readSelectionInfo()
      .then((info) => {
        const text = (info?.selectedText || info?.paragraphText || "").trim();
        const page = Math.max(1, editor.getCurrentPage() || 1);
        const label = `${props.name} · Page ${page}`;
        const promptSnippet = text
          ? `> [${label}]\n> ${text.slice(0, 2_000).split(/\r?\n/).join("\n> ")}`
          : `> [${label}]`;
        const payload: OfficeSelectionPayload = { label, promptSnippet };
        send(payload);
      })
      .catch(() => {
        const page = Math.max(1, editor.getCurrentPage() || 1);
        const label = `${props.name} · Page ${page}`;
        send({ label, promptSnippet: `> [${label}]` });
      });
  });

  const citeLabel = gt("Cite to chat");

  const toolbarExtra = props.onSendSelectionToChat ? (
    <>
      <ToolbarSeparator />
      <ToolbarButton onClick={handleCiteSelection} ariaLabel={citeLabel} overflowLabel={citeLabel}>
        <span className="inline-flex items-center gap-1 px-1 text-xs font-medium">
          <SendIcon className="size-3.5" />
          <span>{citeLabel}</span>
        </span>
      </ToolbarButton>
    </>
  ) : null;

  // Render only the compact formatting rail without BetterOffice's Google-Docs-style TitleBar,
  // because FilePreviewPanel already renders the single document header row.
  const customToolbar = (
    <EditorToolbar>
      <EditorToolbar.Toolbar />
    </EditorToolbar>
  );

  return (
    <div data-bo-editor="docx" className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <DocxEditor
        ref={editorRef}
        documentBuffer={props.bytes}
        fileName={props.name}
        colorMode={appearance}
        readOnly={Boolean(props.readOnly)}
        {...(props.readOnly ? { mode: "viewing" as const } : {})}
        initialZoom={0.75}
        showToolbar={!props.readOnly}
        toolbar={props.readOnly ? null : customToolbar}
        {...(toolbarExtra ? { toolbarExtra } : {})}
        showFileOpen={false}
        showHelpMenu={false}
        showRuler={false}
        showZoomControl={true}
        showOutlineButton={true}
        measurementFontProvider={DOCX_FONT_PROVIDER}
        {...(docxI18n ? { i18n: docxI18n } : {})}
        downloadOnSave={false}
        onSave={handleSave}
        onDocumentChange={handleDocumentChange}
        onError={handleError}
        loadingIndicator={<FileSurfaceLoading />}
        className="h-full min-h-0 flex-1"
      />
    </div>
  );
}
