import { useStableCallback } from "~/hooks/useStableCallback";
import type { EnvironmentId } from "@t3tools/contracts";
import type { OfficePreviewKind } from "@t3tools/shared/filePreview";
import { msg, T, useGT } from "gt-react";
import { lazy, Suspense, useEffect, useState } from "react";
import { m } from "~/i18n/messages";
import { FileSurfaceLoading, FileSurfaceNotice } from "./fileSurfaceChrome";
import { OFFICE_PREVIEW_MAX_BYTES, type OfficeWorkerResult } from "./officePreviewProtocol";
import { previewErrorText, previewFailureText } from "./previewFailureMessages";
import type { OfficeEditorCallbacks } from "./office/officeEditBridge";
import {
  loadOfficeSystemFontSource,
  type OfficeSystemFontSource,
} from "./office/officeSystemFonts";

const WordDocument = lazy(() => import("./office/WordDocument"));
const Spreadsheet = lazy(() => import("./office/Spreadsheet"));
const Presentation = lazy(() => import("./office/Presentation"));

async function readOfficeFile(src: string, signal: AbortSignal) {
  const response = await fetch(src, { signal, cache: "no-store" });
  if (!response.ok)
    throw new Error(m(msg("The file could not be loaded. Close it and try again.")));
  if (Number(response.headers.get("content-length")) > OFFICE_PREVIEW_MAX_BYTES)
    throw new Error(m(msg("Preview limited to files under 50 MB.")));
  const reader = response.body?.getReader();
  if (!reader) throw new Error(m(msg("The file is unavailable.")));
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > OFFICE_PREVIEW_MAX_BYTES)
        throw new Error(m(msg("Preview limited to files under 50 MB.")));
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return new Blob(chunks).arrayBuffer();
}

export default function OfficeViewer(
  props: {
    readonly environmentId?: EnvironmentId | null | undefined;
    readonly src: string;
    readonly name: string;
    readonly filePath?: string | undefined;
    readonly kind: Extract<OfficePreviewKind, "docx" | "xlsx" | "pptx">;
    readonly sizeBytes?: number;
    readonly documentKey?: string | undefined;
    readonly active?: boolean | undefined;
  } & OfficeEditorCallbacks,
) {
  const gt = useGT();
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<{
    readonly prepared: Extract<OfficeWorkerResult, { bytes: ArrayBuffer }>;
    readonly rawBytes: ArrayBuffer;
    readonly preparedBytesView: Uint8Array;
    readonly rawBytesView: Uint8Array;
    readonly systemFonts: OfficeSystemFontSource | null;
  }>();
  const fail = useStableCallback((cause: unknown) => {
    setError(previewErrorText(cause, m(msg("Could not render this Office document."))));
  });
  const notifyClean = useStableCallback(() => {
    props.onDirtyChange?.(false);
  });
  const notifyLoadedMeta = useStableCallback((byteLength: number, truncated: boolean) => {
    props.onLoadedMeta?.({ byteLength, truncated });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Own the Open XML fetch, preparation worker, and timeout for this source and release them on cleanup.
  useEffect(() => {
    if ((props.sizeBytes ?? 0) > OFFICE_PREVIEW_MAX_BYTES) {
      // Metadata bounds are checked before fetching or starting an engine.
      // oxlint-disable-next-line react/set-state-in-effect
      setError(m(msg("Preview limited to files under 50 MB.")));
      return;
    }
    setError(null);
    const controller = new AbortController();
    const worker = new Worker(new URL("./officePreview.worker.ts", import.meta.url), {
      type: "module",
    });
    const systemFontsPromise = loadOfficeSystemFontSource(
      props.environmentId,
      controller.signal,
    ).catch(() => null);
    let rawBytes: ArrayBuffer | null = null;
    const failure = (cause: unknown) => {
      if (!controller.signal.aborted) fail(cause);
      controller.abort();
      worker.terminate();
    };
    const timer = setTimeout(
      () =>
        failure(
          new Error(m(msg("This document took too long to preview. Open it in another app."))),
        ),
      30000,
    );
    worker.addEventListener("error", () =>
      failure(new Error(m(msg("Could not load the Office viewer.")))),
    );
    worker.addEventListener("messageerror", () =>
      failure(new Error(m(msg("Could not read the Office viewer response.")))),
    );
    worker.addEventListener("message", (event: MessageEvent<OfficeWorkerResult>) => {
      if (controller.signal.aborted) return;
      clearTimeout(timer);
      if (event.data.type === "error") failure(new Error(previewFailureText(event.data)));
      else if ("bytes" in event.data) {
        const prepared = event.data;
        const resolvedRawBytes = rawBytes ?? prepared.bytes;
        worker.terminate();
        void systemFontsPromise.then((systemFonts) => {
          if (controller.signal.aborted) return;
          setLoaded({
            prepared,
            rawBytes: resolvedRawBytes,
            preparedBytesView: new Uint8Array(prepared.bytes),
            rawBytesView: new Uint8Array(resolvedRawBytes),
            systemFonts,
          });
          notifyLoadedMeta(resolvedRawBytes.byteLength, prepared.truncated);
          notifyClean();
        });
      }
    });
    void readOfficeFile(props.src, controller.signal)
      .then((bytes) => {
        if (controller.signal.aborted) return;
        // Keep an untouched copy of the original OOXML bytes so inline editing never writes back
        // prepareOffice()'s preview-sanitized/repacked archive.
        rawBytes = bytes;
        const workerCopy = bytes.slice(0);
        worker.postMessage({ type: "open", kind: props.kind, bytes: workerCopy }, [workerCopy]);
      })
      .catch(failure);
    return () => {
      controller.abort();
      worker.terminate();
      clearTimeout(timer);
    };
  }, [
    props.environmentId,
    props.src,
    props.kind,
    props.sizeBytes,
    fail,
    notifyClean,
    notifyLoadedMeta,
  ]);

  if (error)
    return (
      <div
        role="alert"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 px-6 text-center"
      >
        <p className="text-sm font-medium">
          <T>No preview for this file</T>
        </p>
        <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
          {gt("{error} Save it or open it in another app.", { error })}
        </p>
      </div>
    );
  if (!loaded) return <FileSurfaceLoading />;

  const { prepared, rawBytes, preparedBytesView, rawBytesView, systemFonts } = loaded;
  const isTruncated = prepared.truncated;
  const activeBytes = isTruncated ? prepared.bytes : rawBytes;
  const activeBytesView = isTruncated ? preparedBytesView : rawBytesView;
  const isReadOnly = isTruncated || Boolean(props.readOnly) || !props.onSaveBytes;
  const activeOnSaveBytes = isReadOnly ? undefined : props.onSaveBytes;
  const activeOnDocumentChange = isReadOnly ? undefined : props.onDocumentChange;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {isTruncated ? (
        <FileSurfaceNotice>
          <T>
            Preview limited. Inline editing is disabled for large or truncated documents. Save or
            open it in another app to edit the full file.
          </T>
        </FileSurfaceNotice>
      ) : null}
      <Suspense fallback={<FileSurfaceLoading />}>
        {props.kind === "xlsx" ? (
          <Spreadsheet
            bytes={activeBytes}
            bytesView={activeBytesView}
            name={props.name}
            filePath={props.filePath}
            readOnly={isReadOnly}
            systemFonts={systemFonts}
            onError={fail}
            onSaveBytes={activeOnSaveBytes}
            onDocumentChange={activeOnDocumentChange}
            onEditorHandleChange={props.onEditorHandleChange}
            onSendSelectionToChat={props.onSendSelectionToChat}
            onDirtyChange={props.onDirtyChange}
          />
        ) : props.kind === "pptx" ? (
          <Presentation
            bytes={activeBytes}
            bytesView={activeBytesView}
            name={props.name}
            filePath={props.filePath}
            readOnly={isReadOnly}
            systemFonts={systemFonts}
            onError={fail}
            onSaveBytes={activeOnSaveBytes}
            onDocumentChange={activeOnDocumentChange}
            onEditorHandleChange={props.onEditorHandleChange}
            onSendSelectionToChat={props.onSendSelectionToChat}
            onDirtyChange={props.onDirtyChange}
          />
        ) : (
          <WordDocument
            bytes={activeBytes}
            name={props.name}
            filePath={props.filePath}
            documentKey={props.documentKey}
            active={props.active}
            readOnly={isReadOnly}
            systemFonts={systemFonts}
            onError={fail}
            onSaveBytes={activeOnSaveBytes}
            onDocumentChange={activeOnDocumentChange}
            onEditorHandleChange={props.onEditorHandleChange}
            onSendSelectionToChat={props.onSendSelectionToChat}
            onDirtyChange={props.onDirtyChange}
          />
        )}
      </Suspense>
    </div>
  );
}
