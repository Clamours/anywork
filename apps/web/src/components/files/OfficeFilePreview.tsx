import type { OfficePreviewKind } from "@t3tools/shared/filePreview";
import { lazy, Suspense } from "react";

import { FileSurfaceLoading } from "./fileSurfaceChrome";
import type { OfficeEditorCallbacks } from "./office/officeEditBridge";

const OfficeViewer = lazy(() => import("./OfficeViewer"));

export function OfficeFilePreview(
  props: {
    readonly src: string;
    readonly name: string;
    readonly kind: OfficePreviewKind;
    readonly sizeBytes?: number;
  } & OfficeEditorCallbacks,
) {
  // Keep OpenXML editors (docx/xlsx/pptx) mounted across `src` updates so AI/external disk edits
  // hot-reload in-place while preserving active slide, sheet, zoom, and scroll state.
  const viewerKey =
    props.kind === "docx" || props.kind === "xlsx" || props.kind === "pptx"
      ? JSON.stringify([props.kind, props.name])
      : JSON.stringify([props.src, props.kind, props.sizeBytes]);
  return (
    <Suspense fallback={<FileSurfaceLoading />}>
      <OfficeViewer key={viewerKey} {...props} />
    </Suspense>
  );
}
