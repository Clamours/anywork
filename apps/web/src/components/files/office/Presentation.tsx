import {
  definePptxPlugin,
  PptxEditor,
  type PptxAsyncEditorApi,
  type PptxPlugin,
  type PptxPluginContext,
  type PptxPluginGeometry,
} from "@betteroffice/pptx-react";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { FileSurfaceLoading } from "../fileSurfaceChrome";
import { usePptxI18n } from "./betterOfficeI18n";
import "./betterOfficeTheme.css";
import type { OfficeEditorCallbacks, OfficeSelectionPayload } from "./officeEditBridge";
import { preparePptxFonts, registerPptxFallbackFonts, type PreparedPptxFonts } from "./pptxFonts";
import { RegionSelectOverlay, type NormalizedRegionBox } from "./RegionSelectOverlay";

const CITE_PLUGIN_ID = "t3-pptx-chat-bridge";
const CITE_COMMAND_ID = "cite-to-chat";
const REGION_COMMAND_ID = "region-select";
const EMPTY_PLUGINS: readonly PptxPlugin[] = [];

interface ChatBridgeState {
  readonly regionMode: boolean;
  readonly fileName: string;
  readonly sendSelectionToChat: (payload: OfficeSelectionPayload) => void;
}

function buildPptxSelectionSnippet(input: {
  readonly fileName: string;
  readonly slideNumber: number;
  readonly text: string;
  readonly box?: NormalizedRegionBox;
}): OfficeSelectionPayload {
  const { fileName, slideNumber, text, box } = input;
  const label = `${fileName} · Slide ${slideNumber}`;
  const trimmed = text.trim();
  const regionHeader = box
    ? ` (region ${Math.round(box.normX * 100)}%,${Math.round(box.normY * 100)}% ${Math.round(box.normW * 100)}×${Math.round(box.normH * 100)}%)`
    : "";
  const promptSnippet = trimmed
    ? `> [${label}${regionHeader}]\n> ${trimmed.split(/\r?\n/).join("\n> ")}`
    : `> [${label}${regionHeader}]`;
  return { label, promptSnippet };
}

function PptxRegionOverlay(props: {
  readonly context: PptxPluginContext<ChatBridgeState>;
  readonly geometry: PptxPluginGeometry;
}) {
  if (!props.context.state.regionMode) return null;
  const slideNumber = props.geometry.layout.slide;
  const { fileName, sendSelectionToChat } = props.context.state;
  return (
    <RegionSelectOverlay
      onCapture={async ({ box, imageBlob }) => {
        const payload = buildPptxSelectionSnippet({
          fileName,
          slideNumber,
          text: "",
          box,
        });
        sendSelectionToChat({
          ...payload,
          imageBlob,
          imageFileName: `${fileName.replace(/\.pptx$/i, "")}-slide-${slideNumber}.png`,
        });
        props.context.setState((prev) => ({ ...prev, regionMode: false }));
      }}
    />
  );
}

export default function Presentation(
  props: {
    readonly bytes: ArrayBuffer;
    readonly bytesView?: Uint8Array;
    readonly name: string;
    readonly readOnly?: boolean;
    readonly onError: (error: unknown) => void;
  } & OfficeEditorCallbacks,
) {
  const gt = useGT();
  const pptxI18n = usePptxI18n();
  const [preparedFonts, setPreparedFonts] = useState<PreparedPptxFonts | null>(null);
  const apiRef = useRef<PptxAsyncEditorApi | null>(null);

  const fileBytes = props.bytesView ?? new Uint8Array(props.bytes);
  const handleError = useStableCallback(props.onError);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Prepare bundled font faces for this deck off-WASM before mounting PptxEditor.
  useEffect(() => {
    let cancelled = false;
    void preparePptxFonts(props.bytes)
      .then((loaded) => {
        if (!cancelled) setPreparedFonts(loaded);
      })
      .catch((cause: unknown) => {
        if (!cancelled) handleError(cause);
      });
    return () => {
      cancelled = true;
    };
  }, [props.bytes, handleError]);

  const handleReady = useStableCallback((api: PptxAsyncEditorApi) => {
    apiRef.current = api;
    props.onEditorHandleChange?.({
      exportBytes: async () => (apiRef.current ? await apiRef.current.save() : null),
    });
    if (preparedFonts && preparedFonts.fallbackFonts.length > 0) {
      void registerPptxFallbackFonts(api, preparedFonts.fallbackFonts);
    }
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
  const regionLabel = gt("Free region select");
  const readFailedLabel = gt("Could not read slide content.");
  const fileName = props.name;

  const plugins: readonly PptxPlugin[] = hasChatBridge
    ? [
        definePptxPlugin<ChatBridgeState>({
          id: CITE_PLUGIN_ID,
          revision: `${fileName}|${citeLabel}|${regionLabel}`,
          createState: () => ({
            regionMode: false,
            fileName,
            sendSelectionToChat,
          }),
          overlay: PptxRegionOverlay,
          commands: [
            {
              id: CITE_COMMAND_ID,
              label: citeLabel,
              mutatesDocument: false,
              execute: async (context) => {
                const selection = context.snapshot.selection;
                const slideId = selection?.slideId;
                const slideNumber = selection?.slide ?? 1;
                const read = await context.read.readContent(slideId ? { slideIds: [slideId] } : {});
                if (!read.ok) {
                  return {
                    ok: false,
                    failure: { code: "read-failed", message: readFailedLabel },
                  };
                }

                let excerpt = "";
                if (selection?.target.kind === "text") {
                  const target = selection.target;
                  const story = read.stories.find(
                    (entry) => entry.shapeId === target.shapeId && entry.storyId === target.storyId,
                  );
                  if (story) {
                    const start = Math.min(target.anchor, target.focus);
                    const end = Math.max(target.anchor, target.focus);
                    excerpt = end > start ? story.text.slice(start, end) : story.text;
                  }
                } else if (selection?.target.kind === "shape") {
                  const shapeId = selection.target.shapeId;
                  excerpt = read.stories
                    .filter((entry) => entry.shapeId === shapeId)
                    .map((entry) => entry.text.trim())
                    .filter(Boolean)
                    .join("\n");
                }
                if (!excerpt) {
                  excerpt = read.stories
                    .map((entry) => entry.text.trim())
                    .filter(Boolean)
                    .join("\n");
                }

                sendSelectionToChat(
                  buildPptxSelectionSnippet({
                    fileName,
                    slideNumber,
                    text: excerpt.slice(0, 2_000),
                  }),
                );
                return { ok: true, status: "executed" };
              },
            },
            {
              id: REGION_COMMAND_ID,
              label: regionLabel,
              mutatesDocument: false,
              getState: (context) => ({
                enabled: true,
                active: context.state.regionMode,
              }),
              execute: (context) => {
                context.setState((prev) => ({ ...prev, regionMode: !prev.regionMode }));
                return { ok: true, status: "executed" };
              },
            },
          ],
          toolbar: [CITE_COMMAND_ID, REGION_COMMAND_ID],
        }),
      ]
    : EMPTY_PLUGINS;

  if (!preparedFonts) {
    return <FileSurfaceLoading />;
  }

  return (
    <div data-bo-editor="pptx" className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <PptxEditor
        file={fileBytes}
        fonts={preparedFonts.fonts}
        fileName={props.name}
        readOnly={Boolean(props.readOnly)}
        {...(pptxI18n ? { i18n: pptxI18n } : {})}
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
