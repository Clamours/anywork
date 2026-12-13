import type { EnvironmentId } from "@t3tools/contracts";
import type { OfficePreviewKind } from "@t3tools/shared/filePreview";
import { lazy, Suspense } from "react";

import { FileSurfaceLoading } from "./fileSurfaceChrome";
import { resolveOfficeViewerKey } from "./office/officeDocumentMode.logic";
import type { OfficeEditorCallbacks } from "./office/officeEditBridge";

const OfficeViewer = lazy(() => import("./OfficeViewer"));

export function OfficeFilePreview(
  props: {
    readonly environmentId?: EnvironmentId | null | undefined;
    readonly src: string;
    readonly name: string;
    readonly filePath?: string | undefined;
    readonly kind: OfficePreviewKind;
    readonly sizeBytes?: number;
    readonly documentKey?: string | undefined;
    readonly active?: boolean | undefined;
  } & OfficeEditorCallbacks,
) {
  // Keep OpenXML editors (docx/xlsx/pptx) mounted across `src` revision updates for the same
  // document while remounting whenever a distinct file or attachment with the same name opens.
  const viewerKey = resolveOfficeViewerKey(props);
  return (
    <Suspense fallback={<FileSurfaceLoading />}>
      <OfficeViewer key={viewerKey} {...props} />
    </Suspense>
  );
}
