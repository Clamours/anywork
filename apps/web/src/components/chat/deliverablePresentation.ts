import type { OfficeHostApp } from "@t3tools/contracts";
import type { DeliverableCategory, DeliverableHostKind } from "@t3tools/shared/deliverables";
import type { useGT } from "gt-react";
import {
  FileImageIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  PresentationIcon,
  type LucideIcon,
} from "lucide-react";

import { isMacPlatform, isWindowsPlatform } from "~/lib/utils";
import { toastManager } from "../ui/toast";

export interface DeliverableIconSpec {
  readonly Icon: LucideIcon;
  readonly className: string;
}

export function deliverableHostIcon(
  hostKind: DeliverableHostKind | OfficeHostApp | "office" | undefined,
): DeliverableIconSpec {
  switch (hostKind) {
    case "excel":
      return { Icon: FileSpreadsheetIcon, className: "text-success" };
    case "powerpoint":
      return { Icon: PresentationIcon, className: "text-warning" };
    case "pdf":
      return { Icon: FileTextIcon, className: "text-destructive" };
    case "word":
    case "office":
    case "document":
    default:
      return { Icon: FileTextIcon, className: "text-info" };
  }
}

export function deliverableCategoryIcon(category: DeliverableCategory): DeliverableIconSpec {
  switch (category) {
    case "slides":
      return { Icon: PresentationIcon, className: "text-warning" };
    case "spreadsheets":
      return { Icon: FileSpreadsheetIcon, className: "text-success" };
    case "pdfs":
      return { Icon: FileTextIcon, className: "text-destructive" };
    case "images":
      return { Icon: FileImageIcon, className: "text-info" };
    case "documents":
      return { Icon: FileTextIcon, className: "text-info" };
  }
}

export function deliverableHostLabel(
  hostKind: DeliverableHostKind | OfficeHostApp | "office" | undefined,
  gt: ReturnType<typeof useGT>,
): string {
  switch (hostKind) {
    case "word":
      return gt("Word");
    case "excel":
      return gt("Excel");
    case "powerpoint":
      return gt("PowerPoint");
    case "pdf":
      return gt("PDF");
    case "office":
      return gt("Office");
    case "document":
    default:
      return gt("Document");
  }
}

export function openInHostAppLabel(
  hostKind: DeliverableHostKind | OfficeHostApp | "office" | undefined,
  gt: ReturnType<typeof useGT>,
): string {
  if (hostKind === "word" || hostKind === "excel" || hostKind === "powerpoint") {
    return gt("Open in {app}", { app: deliverableHostLabel(hostKind, gt) });
  }
  return gt("Open in default app");
}

export function revealInFolderLabel(gt: ReturnType<typeof useGT>): string {
  const platform = typeof navigator === "undefined" ? "" : navigator.platform;
  if (isMacPlatform(platform)) return gt("Reveal in Finder");
  if (isWindowsPlatform(platform)) return gt("Show in File Explorer");
  return gt("Show in folder");
}

export function copyDeliverableLocation(
  value: string,
  isUrl: boolean,
  gt: ReturnType<typeof useGT>,
): void {
  if (typeof navigator === "undefined" || !navigator.clipboard) return;
  void navigator.clipboard.writeText(value).then(
    () => {
      toastManager.add({
        type: "success",
        title: isUrl ? gt("Copied document link") : gt("Copied document path"),
      });
    },
    () => undefined,
  );
}
