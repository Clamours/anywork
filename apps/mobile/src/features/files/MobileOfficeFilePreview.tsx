import { hostPreviewMimeTypeFromExtension } from "@t3tools/shared/filePreview";
import { fetch } from "expo/fetch";
import { File } from "expo-file-system";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
import { WebView } from "react-native-webview";

import { DeliverableFileBadge } from "../../components/DeliverableFileBadge";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { useContentTopInset } from "../../components/ui/useBarInset";
import { shareGeneratedAttachment } from "../../lib/attachmentDownload";
import { cn } from "../../lib/cn";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { webViewDecelerationRate } from "../../lib/webViewDecelerationRate";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { FilePreviewLoading, FilePreviewNotice } from "./FilePreviewFeedback";
import { renderMobileOfficeHtml } from "./mobileOfficeHtml";
import {
  mobileOfficeDocumentKind,
  parseMobileOfficePreview,
  type MobileOfficePreviewModel,
} from "./mobileOfficePreview.logic";

const MOBILE_OFFICE_MAX_BYTES = 15 * 1024 * 1024;
const isLocalUri = (uri: string) => /^(?:file|content):/.test(uri);

type OfficeLoadResult =
  | {
      readonly uri: string;
      readonly retryTick: number;
      readonly status: "error";
      readonly message: string;
    }
  | {
      readonly uri: string;
      readonly retryTick: number;
      readonly status: "ready";
      readonly model: MobileOfficePreviewModel;
      readonly bytes: Uint8Array;
    };

export function MobileOfficeFilePreview(props: {
  readonly uri: string | null;
  readonly name: string;
  readonly onRetry: () => void;
  readonly nativePreviewSource?: FilePreviewSource | null | undefined;
  readonly autoOpenQuickLook?: boolean | undefined;
}) {
  const { uri, name, onRetry } = props;
  const gt = useGT();
  const headerInset = useContentTopInset();
  const { themeAppearance, themeVariables } = useAppearancePreferences();
  const isDark = themeAppearance === "dark";

  const [result, setResult] = useState<OfficeLoadResult | null>(null);
  const [sheetSelection, setSheetSelection] = useState<{
    readonly uri: string;
    readonly index: number;
  } | null>(null);
  const [sharing, setSharing] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const [nativeViewerState, setNativeViewerState] = useState<{
    readonly autoOpenedUri: string | null;
    readonly open: boolean;
  }>({ autoOpenedUri: null, open: false });

  const mimeType = hostPreviewMimeTypeFromExtension(name) ?? "application/octet-stream";
  const resolvedNativeSource: FilePreviewSource | null =
    props.nativePreviewSource ??
    (uri !== null
      ? {
          kind: "document",
          uri,
          name,
          mimeType,
        }
      : null);

  // On iOS, automatically present Apple Quick Look once per resolved document URI for native fidelity.
  if (
    Platform.OS === "ios" &&
    props.autoOpenQuickLook !== false &&
    uri !== null &&
    resolvedNativeSource !== null &&
    nativeViewerState.autoOpenedUri !== uri
  ) {
    setNativeViewerState({ autoOpenedUri: uri, open: true });
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches and parses Office archive bytes from the preview URL
  useEffect(() => {
    if (!uri) return;
    let cancelled = false;
    const controller = new AbortController();

    void (async () => {
      try {
        let bytes: Uint8Array;
        if (isLocalUri(uri)) {
          const localFile = new File(uri);
          const localBytes = await localFile.bytes();
          if (localBytes.byteLength > MOBILE_OFFICE_MAX_BYTES) {
            if (!cancelled) {
              setResult({
                uri,
                retryTick,
                status: "error",
                message: gt(
                  "This file is over 15 MB. Open it in the system viewer to read in full.",
                ),
              });
            }
            return;
          }
          bytes = localBytes;
        } else {
          const response = await fetch(uri, { signal: controller.signal });
          if (!response.ok) {
            if (!cancelled) {
              setResult({
                uri,
                retryTick,
                status: "error",
                message: gt("Could not load this Office document."),
              });
            }
            return;
          }
          const contentLength = Number(response.headers.get("content-length"));
          if (Number.isFinite(contentLength) && contentLength > MOBILE_OFFICE_MAX_BYTES) {
            if (!cancelled) {
              setResult({
                uri,
                retryTick,
                status: "error",
                message: gt(
                  "This file is over 15 MB. Open it in the system viewer to read in full.",
                ),
              });
            }
            return;
          }
          const buffer = await response.arrayBuffer();
          if (buffer.byteLength > MOBILE_OFFICE_MAX_BYTES) {
            if (!cancelled) {
              setResult({
                uri,
                retryTick,
                status: "error",
                message: gt(
                  "This file is over 15 MB. Open it in the system viewer to read in full.",
                ),
              });
            }
            return;
          }
          bytes = new Uint8Array(buffer);
        }

        const model = await parseMobileOfficePreview(name, bytes);
        if (!cancelled) {
          setResult({ uri, retryTick, status: "ready", model, bytes });
        }
      } catch (error) {
        if (!cancelled && !controller.signal.aborted) {
          setResult({
            uri,
            retryTick,
            status: "error",
            message:
              error instanceof Error
                ? error.message
                : gt("Could not preview this Office document."),
          });
        }
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [uri, name, retryTick, gt]);

  const activeResult =
    uri !== null && result !== null && result.uri === uri && result.retryTick === retryTick
      ? result
      : null;

  const selectedSheetIndex =
    uri !== null && sheetSelection !== null && sheetSelection.uri === uri
      ? sheetSelection.index
      : 0;

  const handleOpenNativeViewer = () => {
    if (!resolvedNativeSource) return;
    setShareError(null);
    setNativeViewerState((current) => ({ ...current, open: true }));
  };

  const handleShare = async () => {
    if (activeResult?.status !== "ready" || sharing) return;
    setSharing(true);
    setShareError(null);
    const controller = new AbortController();
    try {
      const shared = await shareGeneratedAttachment({
        bytes: activeResult.bytes,
        attachment: { name, mimeType },
        signal: controller.signal,
      });
      if (!shared) {
        setShareError(gt("Saving and sharing files is unavailable on this device."));
      }
    } catch (error) {
      setShareError(
        error instanceof Error ? error.message : gt("Could not open this document in another app."),
      );
    }
    setSharing(false);
  };

  const nativeModal =
    nativeViewerState.open && resolvedNativeSource !== null ? (
      <FilePreviewModal
        source={resolvedNativeSource}
        onRequestClose={() => setNativeViewerState((current) => ({ ...current, open: false }))}
        onOpenError={() => setNativeViewerState((current) => ({ ...current, open: false }))}
      />
    ) : null;

  if (uri === null || activeResult === null) {
    return (
      <View className="flex-1 bg-sheet">
        <FilePreviewLoading message={gt("Preparing Office preview...")} />
        {nativeModal}
      </View>
    );
  }

  if (activeResult.status === "error") {
    return (
      <View className="flex-1 items-center justify-center bg-sheet px-6">
        <EmptyState
          title={gt("Unable to preview document")}
          detail={activeResult.message}
          actionLabel={
            resolvedNativeSource !== null
              ? Platform.OS === "ios"
                ? gt("Open in Quick Look")
                : gt("Open in app")
              : gt("Try again")
          }
          onAction={() => {
            if (resolvedNativeSource !== null) {
              handleOpenNativeViewer();
              return;
            }
            setShareError(null);
            onRetry();
            setRetryTick((tick) => tick + 1);
          }}
        />
        {nativeModal}
      </View>
    );
  }

  const kind = mobileOfficeDocumentKind(name);
  const { model } = activeResult;
  const metaSummary =
    model.kind === "pptx"
      ? gt("{count, plural, one {{count} slide} other {{count} slides}}", {
          count: model.slides.length,
        })
      : model.kind === "xlsx"
        ? gt("{count, plural, one {{count} sheet} other {{count} sheets}}", {
            count: model.sheets.length,
          })
        : kind === "docx"
          ? gt("Word document")
          : gt("Office document");

  const html = renderMobileOfficeHtml({
    model,
    selectedSheetIndex,
    theme: {
      isDark,
      screenBg: themeVariables["--color-screen"],
      cardBg: themeVariables["--color-card"],
      subtleBg: themeVariables["--color-subtle"],
      border: themeVariables["--color-border"],
      foreground: themeVariables["--color-foreground"],
      secondaryForeground: themeVariables["--color-foreground-secondary"],
      mutedForeground: themeVariables["--color-foreground-muted"],
      linkColor: themeVariables["--color-md-link"],
    },
    labels: {
      slideLabel: (number) => gt("Slide {number}", { number: String(number) }),
      speakerNotesLabel: gt("Speaker notes"),
      emptyDocLabel: gt("No readable content was found in this Word document."),
      emptySheetLabel: gt("No populated cells were found in this worksheet."),
      emptyDeckLabel: gt("No slides were found in this PowerPoint deck."),
    },
  });

  return (
    <View className="flex-1 bg-sheet" style={{ paddingTop: headerInset }}>
      <View className="flex-row items-center justify-between gap-2 border-b border-border bg-card px-3.5 py-2">
        <View className="min-w-0 flex-1 flex-row items-center gap-2.5">
          <DeliverableFileBadge path={name} size="sm" />
          <Text numberOfLines={1} className="font-t3-medium text-xs text-foreground-secondary">
            {metaSummary}
          </Text>
        </View>
        <View className="flex-row items-center gap-1.5">
          {resolvedNativeSource !== null ? (
            <Pressable
              accessibilityRole="button"
              onPress={handleOpenNativeViewer}
              className="flex-row items-center gap-1.5 rounded-lg bg-primary px-2.5 py-1.5 active:opacity-80"
            >
              <SymbolView
                name={Platform.OS === "ios" ? "eye" : "arrow.up.right"}
                size={12}
                tintColorClassName="accent-primary-foreground"
              />
              <Text className="font-t3-medium text-xs text-primary-foreground">
                {Platform.OS === "ios" ? gt("Quick Look") : gt("Open in app")}
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt("Share")}
            disabled={sharing}
            onPress={() => void handleShare()}
            className={cn(
              "flex-row items-center gap-1 rounded-lg border border-border bg-card-alt px-2.5 py-1.5 active:opacity-75",
              sharing && "opacity-40",
            )}
          >
            <SymbolView
              name="square.and.arrow.up"
              size={12}
              tintColorClassName="accent-foreground"
            />
            <Text className="font-t3-medium text-xs text-foreground">
              {sharing ? gt("Opening…") : gt("Share")}
            </Text>
          </Pressable>
        </View>
      </View>

      {shareError ? (
        <View className="mx-3.5 mt-2.5 rounded-lg border border-danger-border bg-danger px-3 py-2">
          <Text className="text-xs text-danger-foreground">{shareError}</Text>
        </View>
      ) : null}

      {model.truncated ? (
        <FilePreviewNotice title={gt("Partial preview")}>
          {Platform.OS === "ios"
            ? gt("Showing the opening sections. Use Quick Look or Share to view the full document.")
            : gt(
                "Showing the opening sections. Open in another app or Share to view the full document.",
              )}
        </FilePreviewNotice>
      ) : null}

      {model.kind === "xlsx" && model.sheets.length > 1 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          className="max-h-11 border-b border-border bg-card"
          contentContainerClassName="items-center gap-1.5 px-3.5 py-1.5"
        >
          {model.sheets.map((sheet, index) => {
            const active = index === selectedSheetIndex;
            return (
              <Pressable
                key={sheet.name}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                onPress={() => setSheetSelection({ uri, index })}
                className={cn("rounded-full px-3 py-1", active ? "bg-primary" : "bg-subtle")}
              >
                <Text
                  className={cn(
                    "font-t3-medium text-xs",
                    active ? "text-primary-foreground" : "text-foreground",
                  )}
                >
                  {sheet.name}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}

      <WebView
        key={`${uri}:${selectedSheetIndex}:${themeAppearance}`}
        source={{ html }}
        originWhitelist={["about:blank", "data:*", "http://*", "https://*"]}
        javaScriptEnabled={false}
        decelerationRate={webViewDecelerationRate}
        setSupportMultipleWindows={false}
        showsHorizontalScrollIndicator
        showsVerticalScrollIndicator
        onShouldStartLoadWithRequest={(request) => {
          if (request.url === "about:blank" || request.url.startsWith("data:")) {
            return true;
          }
          if (/^(?:https?:|mailto:)/i.test(request.url)) {
            void tryOpenExternalUrl(request.url, "file-preview");
          }
          return false;
        }}
        style={{ flex: 1, backgroundColor: themeVariables["--color-screen"] }}
      />
      {nativeModal}
    </View>
  );
}
