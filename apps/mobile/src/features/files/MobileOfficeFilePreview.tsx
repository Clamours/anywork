import { hostPreviewMimeTypeFromExtension } from "@t3tools/shared/filePreview";
import { fetch } from "expo/fetch";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { useContentTopInset } from "../../components/ui/useBarInset";
import { shareGeneratedAttachment } from "../../lib/attachmentDownload";
import { cn } from "../../lib/cn";
import { FilePreviewLoading, FilePreviewNotice } from "./FilePreviewFeedback";
import {
  mobileOfficeDocumentKind,
  parseMobileOfficePreview,
  type MobileOfficePreviewModel,
} from "./mobileOfficePreview.logic";

const MOBILE_OFFICE_MAX_BYTES = 15 * 1024 * 1024;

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

interface KeyedTableRow {
  readonly id: string;
  readonly isHeader: boolean;
  readonly cells: ReadonlyArray<{ readonly id: string; readonly text: string }>;
}

function keyRows(prefix: string, rows: ReadonlyArray<ReadonlyArray<string>>): KeyedTableRow[] {
  return rows.map((row, rowIndex) => ({
    id: `${prefix}:r${rowIndex}`,
    isHeader: rowIndex === 0,
    cells: row.map((text, cellIndex) => ({ id: `${prefix}:r${rowIndex}:c${cellIndex}`, text })),
  }));
}

export function MobileOfficeFilePreview(props: {
  readonly uri: string | null;
  readonly name: string;
  readonly onRetry: () => void;
}) {
  const { uri, name, onRetry } = props;
  const gt = useGT();
  const headerInset = useContentTopInset();
  const [result, setResult] = useState<OfficeLoadResult | null>(null);
  const [sheetSelection, setSheetSelection] = useState<{
    readonly uri: string;
    readonly index: number;
  } | null>(null);
  const [sharing, setSharing] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches and parses Office archive bytes from the signed preview URL
  useEffect(() => {
    if (!uri) return;
    let cancelled = false;
    const controller = new AbortController();

    void (async () => {
      try {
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
              message: gt("This file is over 15 MB. Open it in an external app to view."),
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
              message: gt("This file is over 15 MB. Open it in an external app to view."),
            });
          }
          return;
        }
        const bytes = new Uint8Array(buffer);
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

  const handleShare = async () => {
    if (activeResult?.status !== "ready" || sharing) return;
    setSharing(true);
    setShareError(null);
    const controller = new AbortController();
    try {
      const mimeType = hostPreviewMimeTypeFromExtension(name) ?? "application/octet-stream";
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

  if (uri === null || activeResult === null) {
    return <FilePreviewLoading message={gt("Preparing Office preview...")} />;
  }

  if (activeResult.status === "error") {
    return (
      <View className="flex-1 items-center justify-center bg-sheet px-6">
        <EmptyState
          title={gt("Unable to preview document")}
          detail={activeResult.message}
          actionLabel={gt("Try again")}
          onAction={() => {
            setShareError(null);
            onRetry();
            setRetryTick((tick) => tick + 1);
          }}
        />
      </View>
    );
  }

  const kindLabel = (mobileOfficeDocumentKind(name) ?? "doc").toUpperCase();
  const { model } = activeResult;

  return (
    <View className="flex-1 bg-sheet" style={{ paddingTop: headerInset }}>
      <View className="flex-row items-center justify-between gap-2 border-b border-border bg-card px-4 py-2.5">
        <View className="flex-row items-center gap-2">
          <View className="rounded-md bg-subtle px-2 py-0.5">
            <Text className="font-mono text-2xs text-foreground-muted">{kindLabel}</Text>
          </View>
          <Text className="text-xs text-foreground-muted">{gt("Read-only mobile preview")}</Text>
        </View>
        <Pressable
          disabled={sharing}
          onPress={() => void handleShare()}
          className={cn("rounded-lg bg-primary px-3 py-1.5", sharing && "opacity-40")}
        >
          <Text className="font-t3-medium text-xs text-primary-foreground">
            {sharing ? gt("Opening…") : gt("Share / Open")}
          </Text>
        </Pressable>
      </View>

      {shareError ? (
        <View className="mx-4 mt-3 rounded-lg border border-danger-border bg-danger px-3 py-2">
          <Text className="text-xs text-danger-foreground">{shareError}</Text>
        </View>
      ) : null}

      {model.truncated ? (
        <FilePreviewNotice title={gt("Partial preview")}>
          {gt(
            "Showing the opening sections. Share or open the file in another app to view it in full.",
          )}
        </FilePreviewNotice>
      ) : null}

      {model.kind === "docx" ? (
        <ScrollView className="flex-1" contentContainerClassName="gap-3 p-4 pb-10">
          {model.blocks.length === 0 ? (
            <EmptyState
              title={gt("Empty document")}
              detail={gt("No readable text blocks were found in this Word document.")}
            />
          ) : (
            model.blocks
              .map((block, position) => ({ id: `${block.type}:${position}`, block }))
              .map(({ id, block }) => {
                if (block.type === "heading") {
                  return (
                    <Text
                      key={id}
                      selectable
                      className={cn(
                        "font-t3-bold text-foreground",
                        block.level <= 1 ? "text-xl" : block.level === 2 ? "text-lg" : "text-base",
                      )}
                    >
                      {block.text}
                    </Text>
                  );
                }
                if (block.type === "paragraph") {
                  return (
                    <Text key={id} selectable className="text-sm leading-relaxed text-foreground">
                      {block.text}
                    </Text>
                  );
                }
                const tableRows = keyRows(id, block.rows);
                return (
                  <ScrollView
                    key={id}
                    horizontal
                    showsHorizontalScrollIndicator
                    className="rounded-xl border border-border bg-card"
                  >
                    <View>
                      {tableRows.map((row) => (
                        <View
                          key={row.id}
                          className={cn(
                            "flex-row border-b border-border",
                            row.isHeader && "bg-subtle",
                          )}
                        >
                          {row.cells.map((cell) => (
                            <View
                              key={cell.id}
                              className="min-w-[110px] max-w-[220px] border-r border-border px-2.5 py-2"
                            >
                              <Text
                                selectable
                                className={cn(
                                  "text-xs text-foreground",
                                  row.isHeader && "font-t3-bold",
                                )}
                              >
                                {cell.text}
                              </Text>
                            </View>
                          ))}
                        </View>
                      ))}
                    </View>
                  </ScrollView>
                );
              })
          )}
        </ScrollView>
      ) : model.kind === "xlsx" ? (
        <View className="flex-1">
          {model.sheets.length > 1 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              className="max-h-12 border-b border-border bg-card"
              contentContainerClassName="items-center gap-2 px-4 py-2"
            >
              {model.sheets.map((sheet, index) => (
                <Pressable
                  key={sheet.name}
                  onPress={() => setSheetSelection({ uri, index })}
                  className={cn(
                    "rounded-full px-3 py-1",
                    index === selectedSheetIndex ? "bg-primary" : "bg-subtle",
                  )}
                >
                  <Text
                    className={cn(
                      "font-t3-medium text-xs",
                      index === selectedSheetIndex ? "text-primary-foreground" : "text-foreground",
                    )}
                  >
                    {sheet.name}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          ) : null}
          {(() => {
            const sheet = model.sheets[selectedSheetIndex] ?? model.sheets[0];
            if (!sheet || sheet.rows.length === 0) {
              return (
                <View className="flex-1 items-center justify-center px-6">
                  <EmptyState
                    title={gt("Empty sheet")}
                    detail={gt("No populated cells were found in this worksheet.")}
                  />
                </View>
              );
            }
            const sheetRows = keyRows(sheet.name, sheet.rows);
            return (
              <ScrollView className="flex-1" contentContainerClassName="p-3 pb-10">
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator
                  className="rounded-xl border border-border bg-card"
                >
                  <View>
                    {sheetRows.map((row) => (
                      <View
                        key={row.id}
                        className={cn(
                          "flex-row border-b border-border",
                          row.isHeader && "bg-subtle",
                        )}
                      >
                        {row.cells.map((cell) => (
                          <View
                            key={cell.id}
                            className="min-w-[104px] max-w-[220px] border-r border-border px-2.5 py-2"
                          >
                            <Text
                              selectable
                              className={cn(
                                "text-xs text-foreground",
                                row.isHeader && "font-t3-bold",
                              )}
                            >
                              {cell.text}
                            </Text>
                          </View>
                        ))}
                      </View>
                    ))}
                  </View>
                </ScrollView>
              </ScrollView>
            );
          })()}
        </View>
      ) : (
        <ScrollView className="flex-1" contentContainerClassName="gap-3 p-4 pb-10">
          {model.slides.length === 0 ? (
            <EmptyState
              title={gt("Empty presentation")}
              detail={gt("No slides were found in this PowerPoint deck.")}
            />
          ) : (
            model.slides.map((slide) => {
              const bullets = slide.bullets.map((text, position) => ({
                id: `slide:${slide.number}:b:${position}`,
                text,
              }));
              return (
                <View
                  key={`slide:${slide.number}`}
                  className="gap-2 rounded-xl border border-border bg-card p-4"
                >
                  <View className="flex-row items-center gap-2">
                    <View className="rounded-md bg-subtle px-2 py-0.5">
                      <Text className="font-mono text-2xs text-foreground-muted">
                        {gt("Slide {number}", { number: String(slide.number) })}
                      </Text>
                    </View>
                    {slide.title ? (
                      <Text selectable className="flex-1 font-t3-bold text-base text-foreground">
                        {slide.title}
                      </Text>
                    ) : null}
                  </View>
                  {bullets.length > 0 ? (
                    <View className="gap-1.5 pt-1">
                      {bullets.map((bullet) => (
                        <Text
                          key={bullet.id}
                          selectable
                          className="text-sm leading-relaxed text-foreground"
                        >
                          {`• ${bullet.text}`}
                        </Text>
                      ))}
                    </View>
                  ) : null}
                  {slide.notes ? (
                    <View className="mt-1 rounded-lg bg-subtle px-3 py-2">
                      <Text className="font-t3-medium text-2xs text-foreground-muted">
                        {gt("Speaker notes")}
                      </Text>
                      <Text selectable className="mt-0.5 text-xs text-foreground-muted">
                        {slide.notes}
                      </Text>
                    </View>
                  ) : null}
                </View>
              );
            })
          )}
        </ScrollView>
      )}
    </View>
  );
}
