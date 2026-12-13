import type { OfficeHostApp } from "@t3tools/contracts";
import {
  classifyDeliverableCategory,
  deliverableExtensionOf,
  type DeliverableCategory,
  type DeliverableHostKind,
} from "@t3tools/shared/deliverables";
import { View } from "react-native";

import { cn } from "../lib/cn";
import { resolveMarkdownFileIcon } from "../lib/markdownLinks";
import { PierreEntryIcon } from "./PierreEntryIcon";
import { SymbolView, type AppSymbolName } from "./ui/AppSymbol";

type BadgeVisualKind = "word" | "excel" | "powerpoint" | "pdf" | "image" | "pierre" | "document";

function resolveBadgeVisualKind(input: {
  readonly path?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly hostKind?: DeliverableHostKind | OfficeHostApp | "office" | null | undefined;
  readonly category?: DeliverableCategory | null | undefined;
}): BadgeVisualKind {
  if (input.hostKind === "word") return "word";
  if (input.hostKind === "excel") return "excel";
  if (input.hostKind === "powerpoint") return "powerpoint";
  if (input.hostKind === "pdf") return "pdf";

  const candidate = input.path?.trim() || input.title?.trim() || "";
  const ext = deliverableExtensionOf(candidate);
  if (ext === "pdf") return "pdf";
  if (ext === "docx" || ext === "doc" || ext === "odt" || ext === "rtf") return "word";
  if (
    ext === "xlsx" ||
    ext === "xls" ||
    ext === "xlsm" ||
    ext === "ods" ||
    ext === "csv" ||
    ext === "tsv"
  ) {
    return "excel";
  }
  if (ext === "pptx" || ext === "ppt" || ext === "pptm" || ext === "odp" || ext === "key") {
    return "powerpoint";
  }

  const category = input.category ?? (candidate ? classifyDeliverableCategory(candidate) : null);
  if (category === "pdfs") return "pdf";
  if (category === "slides") return "powerpoint";
  if (category === "spreadsheets") return "excel";
  if (category === "images") return "image";

  if (candidate && resolveMarkdownFileIcon(candidate) !== "default") {
    return "pierre";
  }
  return "document";
}

const SYMBOL_SPECS: Readonly<
  Record<
    Exclude<BadgeVisualKind, "pierre">,
    {
      readonly icon: AppSymbolName;
      readonly containerClassName: string;
      readonly tintColorClassName: string;
    }
  >
> = {
  word: {
    icon: "doc.richtext",
    containerClassName: "bg-adaptive-blue-50-blue-400-a14",
    tintColorClassName: "accent-adaptive-blue-600-400",
  },
  excel: {
    icon: "tablecells",
    containerClassName: "bg-adaptive-emerald-500-a12-a16",
    tintColorClassName: "accent-adaptive-emerald-600-400",
  },
  powerpoint: {
    icon: "play.rectangle",
    containerClassName: "bg-adaptive-amber-500-a12-a16",
    tintColorClassName: "accent-adaptive-amber-700-300",
  },
  pdf: {
    icon: "doc.text",
    containerClassName: "bg-adaptive-rose-500-a12-a16",
    tintColorClassName: "accent-adaptive-rose-600-400",
  },
  image: {
    icon: "photo",
    containerClassName: "bg-adaptive-sky-500-a12-a16",
    tintColorClassName: "accent-adaptive-sky-600-400",
  },
  document: {
    icon: "doc.text",
    containerClassName: "bg-subtle",
    tintColorClassName: "accent-foreground-secondary",
  },
};

export function DeliverableFileBadge(props: {
  readonly path?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly hostKind?: DeliverableHostKind | OfficeHostApp | "office" | null | undefined;
  readonly category?: DeliverableCategory | null | undefined;
  readonly size?: "sm" | "md";
}) {
  const size = props.size ?? "md";
  const visualKind = resolveBadgeVisualKind(props);
  const iconSize = size === "sm" ? 15 : 17;
  const boxClassName = size === "sm" ? "size-8 rounded-lg" : "size-9 rounded-xl";

  if (visualKind === "pierre") {
    const iconPath = props.path?.trim() || props.title?.trim() || "file.txt";
    return (
      <View className={cn(boxClassName, "shrink-0 items-center justify-center bg-subtle")}>
        <PierreEntryIcon path={iconPath} kind="file" size={iconSize} />
      </View>
    );
  }

  const spec = SYMBOL_SPECS[visualKind];
  return (
    <View
      className={cn(boxClassName, "shrink-0 items-center justify-center", spec.containerClassName)}
    >
      <SymbolView
        name={spec.icon}
        size={iconSize}
        tintColorClassName={spec.tintColorClassName}
        type="monochrome"
      />
    </View>
  );
}
