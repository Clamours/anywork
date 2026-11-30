import type { EnvironmentId } from "@t3tools/contracts";
import { filePreviewKind, type FilePreviewKind } from "@t3tools/shared/filePreview";
import { isHostPath } from "@t3tools/shared/path";
import { useMessages } from "gt-react";
import { CheckIcon, FileTextIcon, PresentationIcon, SheetIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useAssetUrls } from "../../assets/assetUrls";
import { cn } from "../../lib/utils";
import { useFilesystemReadAccess } from "../../state/filesystem";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { openPdf } from "../files/pdfDocument";
import {
  extractCsvThumbnail,
  extractDocxThumbnail,
  extractMarkdownThumbnail,
  extractPptxThumbnail,
  extractXlsxThumbnail,
  type DocumentThumbnailContent,
} from "./documentThumbnail.logic";

const PDF_THUMBNAIL_WIDTH = 320;
const MAX_THUMBNAIL_FETCH_BYTES = 5 * 1024 * 1024;
const pdfThumbnailCache = new Map<string, string>();
const documentThumbnailCache = new Map<string, DocumentThumbnailContent | null>();

async function readBoundedArrayBuffer(
  src: string,
  signal: AbortSignal,
): Promise<ArrayBuffer | null> {
  const response = await fetch(src, { signal });
  if (!response.ok) return null;
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_THUMBNAIL_FETCH_BYTES) return null;
  const reader = response.body?.getReader();
  if (!reader) {
    const buffer = await response.arrayBuffer();
    return buffer.byteLength <= MAX_THUMBNAIL_FETCH_BYTES ? buffer : null;
  }
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_THUMBNAIL_FETCH_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return new Blob(chunks).arrayBuffer();
}

function cacheDocumentThumbnail(key: string, value: DocumentThumbnailContent | null) {
  documentThumbnailCache.set(key, value);
  if (documentThumbnailCache.size > 240) {
    const oldest = documentThumbnailCache.keys().next().value;
    if (oldest !== undefined) documentThumbnailCache.delete(oldest);
  }
}

function PdfThumbnail({ src, name }: { readonly src: string; readonly name: string }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [readySrc, setReadySrc] = useState<string | null>(() =>
    pdfThumbnailCache.has(src) ? src : null,
  );
  const ready = readySrc === src;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the ref'd canvas in step with pdf.js's imperative render; `ready` only gates the fade-in
  useEffect(() => {
    const cached = pdfThumbnailCache.get(src);
    const canvas = canvasRef.current;
    if (canvas === null) return;
    if (cached !== undefined) {
      const context = canvas.getContext("2d");
      if (context) {
        let stale = false;
        const image = new Image();
        image.onload = () => {
          if (stale) return;
          canvas.width = image.width;
          canvas.height = image.height;
          context.drawImage(image, 0, 0);
          setReadySrc(src);
        };
        image.src = cached;
        return () => {
          stale = true;
        };
      }
      return;
    }
    const controller = new AbortController();
    let pdfTask: ReturnType<typeof openPdf> | null = null;
    void (async () => {
      try {
        const buffer = await readBoundedArrayBuffer(src, controller.signal);
        if (!buffer || controller.signal.aborted) return;
        pdfTask = openPdf(buffer);
        const pdf = await pdfTask.promise;
        if (controller.signal.aborted) return;
        const page = await pdf.getPage(1);
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: PDF_THUMBNAIL_WIDTH / base.width });
        const renderCanvas = document.createElement("canvas");
        renderCanvas.width = viewport.width;
        renderCanvas.height = viewport.height;
        if (renderCanvas.getContext("2d") === null || controller.signal.aborted) return;
        await page.render({ canvas: renderCanvas, viewport, background: "white" }).promise;
        if (controller.signal.aborted) return;
        pdfThumbnailCache.set(src, renderCanvas.toDataURL("image/jpeg", 0.85));
        if (pdfThumbnailCache.size > 200) {
          const oldest = pdfThumbnailCache.keys().next().value;
          if (oldest !== undefined) pdfThumbnailCache.delete(oldest);
        }
        const target = canvasRef.current?.getContext("2d");
        if (target && canvasRef.current) {
          canvasRef.current.width = renderCanvas.width;
          canvasRef.current.height = renderCanvas.height;
          target.drawImage(renderCanvas, 0, 0);
          setReadySrc(src);
        }
      } catch {
        // Thumbnails are decorative; fallback miniature sheet stays visible on error.
      }
      void pdfTask?.destroy();
      pdfTask = null;
    })();
    return () => {
      controller.abort();
      void pdfTask?.destroy();
      pdfTask = null;
    };
  }, [src]);

  return (
    <canvas
      ref={canvasRef}
      aria-label={name}
      className={cn(
        "absolute inset-0 size-full bg-white object-cover object-top transition-opacity",
        ready ? "opacity-100" : "opacity-0",
      )}
    />
  );
}

function isBinaryOfficeKind(kind: FilePreviewKind | null, extension: string): boolean {
  const ext = extension.toUpperCase();
  return (
    kind === "docx" ||
    kind === "pptx" ||
    kind === "xlsx" ||
    ext === "DOCX" ||
    ext === "PPTX" ||
    ext === "XLSX"
  );
}

function isTextDocumentKind(kind: FilePreviewKind | null, extension: string): boolean {
  const ext = extension.toUpperCase();
  return (
    kind === "markdown" ||
    ext === "CSV" ||
    ext === "TSV" ||
    ext === "MD" ||
    ext === "MDX" ||
    ext === "TXT"
  );
}

async function fetchAndExtractBinaryOfficePreview(
  src: string,
  kind: FilePreviewKind | null,
  extension: string,
  signal: AbortSignal,
): Promise<DocumentThumbnailContent | null> {
  const buffer = await readBoundedArrayBuffer(src, signal);
  if (!buffer) return null;
  const ext = extension.toUpperCase();
  if (kind === "docx" || ext === "DOCX") {
    return extractDocxThumbnail(buffer);
  }
  if (kind === "pptx" || ext === "PPTX") {
    return extractPptxThumbnail(buffer);
  }
  if (kind === "xlsx" || ext === "XLSX") {
    return extractXlsxThumbnail(buffer);
  }
  return null;
}

function LiveDocumentContentPreview({
  content,
  extension,
}: {
  readonly content: DocumentThumbnailContent;
  readonly extension: string;
}) {
  if (content.kind === "slides") {
    return (
      <div aria-hidden className="flex h-full w-full items-center justify-center p-3.5">
        <div className="flex h-full w-full flex-col overflow-hidden rounded-xl bg-background shadow-sm ring-1 ring-inset ring-border/60">
          <div className="h-0.5 w-full bg-warning/75" />
          <div className="flex flex-1 flex-col justify-between p-3">
            <div className="flex items-center justify-between gap-2">
              <PresentationIcon className="size-3.5 text-warning/85" aria-hidden />
              {content.slideCount > 0 ? (
                <span className="text-3xs tabular-nums text-muted-foreground/75">
                  {`1 / ${content.slideCount}`}
                </span>
              ) : null}
            </div>
            <div className="min-w-0 space-y-1">
              <div className="line-clamp-2 text-xs font-semibold leading-snug tracking-tight text-foreground">
                {content.title || extension}
              </div>
              {content.subtitle ? (
                <div className="line-clamp-1 text-3xs leading-snug text-muted-foreground">
                  {content.subtitle}
                </div>
              ) : null}
            </div>
            {content.bullets.length > 0 ? (
              <div className="truncate text-3xs text-muted-foreground/85">{content.bullets[0]}</div>
            ) : (
              <div className="h-px w-8 bg-border/80" />
            )}
          </div>
        </div>
      </div>
    );
  }

  if (content.kind === "spreadsheet") {
    // Limit to 2 clean columns so headers and numbers stay legible without mid-word clipping.
    const colCount = Math.max(1, Math.min(2, content.headers.length));
    const visibleHeaders = content.headers
      .slice(0, colCount)
      .map((value, col) => ({ id: `col-${col}`, numeric: col > 0, value }));
    const visibleRows = content.rows.slice(0, 3).map((row, rowPos) => ({
      id: `row-${rowPos}`,
      cells: row.slice(0, colCount).map((value, colPos) => ({
        id: `cell-${rowPos}-${colPos}`,
        numeric: colPos > 0,
        value,
      })),
    }));
    return (
      <div aria-hidden className="flex h-full w-full items-center justify-center p-3.5">
        <div className="flex h-full w-full flex-col overflow-hidden rounded-xl bg-background shadow-sm ring-1 ring-inset ring-border/60">
          <div className="h-0.5 w-full bg-success/75" />
          <div
            className="grid border-b border-border/50 bg-success/10 px-2.5 py-1.5"
            style={{ gridTemplateColumns: `repeat(${colCount}, minmax(0, 1fr))` }}
          >
            {visibleHeaders.map((header) => (
              <span
                key={header.id}
                className={cn(
                  "truncate text-3xs font-semibold text-foreground/90",
                  header.numeric && "text-right",
                )}
              >
                {header.value || "-"}
              </span>
            ))}
          </div>
          <div className="flex flex-1 flex-col divide-y divide-border/35 overflow-hidden">
            {visibleRows.map((row) => (
              <div
                key={row.id}
                className="grid flex-1 items-center px-2.5 py-1"
                style={{ gridTemplateColumns: `repeat(${colCount}, minmax(0, 1fr))` }}
              >
                {row.cells.map((cell) => (
                  <span
                    key={cell.id}
                    className={cn(
                      "truncate text-3xs leading-tight text-muted-foreground",
                      cell.numeric && "text-right tabular-nums text-foreground/85",
                    )}
                  >
                    {cell.value}
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  // Document (DOCX / Markdown / TXT) — crisp elevated miniature sheet
  return (
    <div aria-hidden className="flex h-full w-full items-end justify-center px-5 pt-3.5">
      <div className="flex h-full w-full flex-col overflow-hidden rounded-t-xl bg-background shadow-sm ring-1 ring-inset ring-border/60">
        <div className="h-0.5 w-full bg-info/65" />
        <div className="flex flex-1 flex-col gap-1.5 overflow-hidden px-3.5 pt-2.5 pb-2">
          {content.title ? (
            <div className="line-clamp-2 text-xs font-semibold leading-snug text-foreground">
              {content.title}
            </div>
          ) : null}
          {content.checklists.length > 0 ? (
            <div className="mt-0.5 space-y-1 overflow-hidden">
              {content.checklists.slice(0, 3).map((item) => (
                <div
                  key={`chk:${item.checked ? "1" : "0"}:${item.text}`}
                  className="flex items-center gap-1.5 text-3xs leading-snug"
                >
                  <span
                    className={cn(
                      "flex size-3 shrink-0 items-center justify-center rounded-xs border",
                      item.checked
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-muted-foreground/40",
                    )}
                  >
                    {item.checked ? <CheckIcon className="size-2" /> : null}
                  </span>
                  <span
                    className={cn(
                      "truncate",
                      item.checked
                        ? "text-muted-foreground/55 line-through"
                        : "text-muted-foreground",
                    )}
                  >
                    {item.text}
                  </span>
                </div>
              ))}
            </div>
          ) : null}
          {content.lines.length > 0 ? (
            <div className="space-y-1 overflow-hidden">
              {content.lines.slice(0, content.checklists.length > 0 ? 1 : 3).map((line) => (
                <div
                  key={`ln:${line}`}
                  className="line-clamp-1 text-3xs leading-snug text-muted-foreground/85"
                >
                  {line}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/**
 * Crisp miniature document paper sheet shown while extraction loads or when no text content is available.
 */
function MiniatureDocumentArtwork({
  kind,
  extension,
}: {
  readonly kind: FilePreviewKind | null;
  readonly extension: string;
}) {
  const ext = extension.toUpperCase();
  const isSlides = kind === "pptx" || kind === "odp" || ext === "PPTX" || ext === "PPT";
  const isSheet =
    kind === "xlsx" || kind === "ods" || ext === "XLSX" || ext === "XLS" || ext === "CSV";
  const isPdf = kind === "pdf" || ext === "PDF";
  const Icon = isSlides ? PresentationIcon : isSheet ? SheetIcon : FileTextIcon;
  const accentBarClass = isSlides
    ? "bg-warning/70"
    : isSheet
      ? "bg-success/70"
      : isPdf
        ? "bg-destructive/65"
        : "bg-info/60";
  const iconToneClass = isSlides
    ? "text-warning"
    : isSheet
      ? "text-success"
      : isPdf
        ? "text-destructive"
        : "text-info";

  if (isSlides) {
    return (
      <div aria-hidden className="flex h-full w-full items-center justify-center p-4">
        <div className="flex h-full w-full flex-col overflow-hidden rounded-xl bg-background shadow-sm ring-1 ring-inset ring-border/60">
          <div className={cn("h-0.5 w-full", accentBarClass)} />
          <div className="flex flex-1 flex-col justify-between p-3">
            <div className="flex items-center justify-between">
              <Icon className={cn("size-3.5", iconToneClass)} strokeWidth={1.75} />
              {ext ? (
                <span className="text-3xs font-medium text-muted-foreground">{ext}</span>
              ) : null}
            </div>
            <div className="space-y-1.5">
              <div className="h-2 w-3/4 rounded-full bg-foreground/15" />
              <div className="h-1.5 w-1/2 rounded-full bg-muted-foreground/20" />
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              <div className="h-3 rounded-md bg-muted/75" />
              <div className="h-3 rounded-md bg-muted/75" />
              <div className="h-3 rounded-md bg-muted/75" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (isSheet) {
    return (
      <div aria-hidden className="flex h-full w-full items-center justify-center p-4">
        <div className="flex h-full w-full flex-col overflow-hidden rounded-xl bg-background shadow-sm ring-1 ring-inset ring-border/60">
          <div className={cn("h-0.5 w-full", accentBarClass)} />
          <div className="flex items-center justify-between border-b border-border/50 bg-success/10 px-2.5 py-1.5">
            <Icon className={cn("size-3", iconToneClass)} strokeWidth={1.75} />
            {ext ? <span className="text-3xs font-medium text-muted-foreground">{ext}</span> : null}
          </div>
          <div className="flex flex-1 flex-col divide-y divide-border/40 px-2.5 py-1">
            <div className="flex flex-1 items-center justify-between gap-2">
              <span className="h-1.5 w-2/5 rounded-full bg-muted-foreground/25" />
              <span className="h-1.5 w-1/4 rounded-full bg-foreground/15" />
            </div>
            <div className="flex flex-1 items-center justify-between gap-2">
              <span className="h-1.5 w-1/2 rounded-full bg-muted-foreground/20" />
              <span className="h-1.5 w-1/5 rounded-full bg-foreground/15" />
            </div>
            <div className="flex flex-1 items-center justify-between gap-2">
              <span className="h-1.5 w-1/3 rounded-full bg-muted-foreground/20" />
              <span className="h-1.5 w-1/4 rounded-full bg-foreground/20" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div aria-hidden className="flex h-full w-full items-end justify-center px-6 pt-4">
      <div className="flex h-full w-full flex-col overflow-hidden rounded-t-xl bg-background shadow-sm ring-1 ring-inset ring-border/60">
        <div className={cn("h-0.5 w-full", accentBarClass)} />
        <div className="flex flex-1 flex-col gap-2 px-3.5 pt-2.5 pb-2">
          <div className="flex items-center justify-between">
            <Icon className={cn("size-3.5", iconToneClass)} strokeWidth={1.75} />
            {ext ? <span className="text-3xs font-medium text-muted-foreground">{ext}</span> : null}
          </div>
          <div className="h-2 w-4/5 rounded-full bg-foreground/15" />
          <div className="space-y-1.5 pt-0.5">
            <div className="h-1.5 w-full rounded-full bg-muted-foreground/20" />
            <div className="h-1.5 w-5/6 rounded-full bg-muted-foreground/15" />
            <div className="h-1.5 w-2/3 rounded-full bg-muted-foreground/15" />
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Renders a live visual thumbnail for any output or space file card:
 * - Real image preview (auto-containing small icons so they never pixelate)
 * - Rendered page-1 canvas for PDFs
 * - Real extracted content previews for Word (.docx), PowerPoint (.pptx), Excel (.xlsx), CSV, and Markdown files
 */
export function FileVisualThumbnail(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly path: string;
  readonly name: string;
  readonly extension: string;
  readonly previewKind?: FilePreviewKind | undefined;
  readonly isWorkspaceFile?: boolean | undefined;
  readonly enableLiveMedia?: boolean;
}) {
  const messages = useMessages();
  const fileAccess = useFilesystemReadAccess(props.environmentId, messages);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [inView, setInView] = useState(false);
  const [smallImageUrl, setSmallImageUrl] = useState<string | null>(null);

  const kind = props.previewKind ?? filePreviewKind({ name: props.path });
  const isExternal = props.isWorkspaceFile === false;
  const isLocalHostFile = isHostPath(props.path);
  const isImage = kind === "image";
  const isPdf = kind === "pdf";
  const isBinaryOffice = isBinaryOfficeKind(kind, props.extension);
  const isTextDocument = isTextDocumentKind(kind, props.extension);
  const liveAllowed = props.enableLiveMedia !== false && fileAccess.canReadFiles;
  const canFetchAsset = !isExternal || isLocalHostFile;
  const needsAssetUrl = liveAllowed && canFetchAsset && (isImage || isPdf || isBinaryOffice);
  const needsTextRead = liveAllowed && !isExternal && !isLocalHostFile && isTextDocument;
  const shouldObserve = needsAssetUrl || needsTextRead;

  // Lazy-activate media/content extraction once the card approaches the viewport.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- IntersectionObserver toggles lazy thumbnail extraction once visible
  useEffect(() => {
    if (!shouldObserve || inView) return;
    const node = containerRef.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: "240px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [inView, shouldObserve]);

  const resources =
    needsAssetUrl && inView
      ? [{ _tag: "draft-workspace-file" as const, cwd: props.cwd, path: props.path }]
      : [];
  const urls = useAssetUrls(props.environmentId, resources);
  const url = urls[0] ?? null;

  const textFileQuery = useEnvironmentQuery(
    needsTextRead && inView
      ? projectEnvironment.readFile({
          environmentId: props.environmentId,
          input: {
            cwd: props.cwd,
            relativePath: props.path,
            allowMissing: true,
          },
        })
      : null,
  );

  const [extractedState, setExtractedState] = useState<{
    readonly url: string;
    readonly content: DocumentThumbnailContent | null;
  } | null>(null);

  const textDocContent = (() => {
    const contents = textFileQuery.data?.contents;
    if (!needsTextRead || !contents) return null;
    const ext = props.extension.toUpperCase();
    return ext === "CSV" || ext === "TSV"
      ? extractCsvThumbnail(contents.slice(0, 8192))
      : extractMarkdownThumbnail(contents.slice(0, 8192));
  })();

  const binaryDocContent =
    url === null
      ? null
      : documentThumbnailCache.has(url)
        ? (documentThumbnailCache.get(url) ?? null)
        : extractedState?.url === url
          ? extractedState.content
          : null;

  const docContent = textDocContent ?? binaryDocContent;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches and parses binary Office bytes from the minted asset URL for live card thumbnails
  useEffect(() => {
    if (!isBinaryOffice || !url || documentThumbnailCache.has(url)) return;
    const controller = new AbortController();
    void fetchAndExtractBinaryOfficePreview(url, kind, props.extension, controller.signal)
      .then((extracted) => {
        if (controller.signal.aborted) return;
        cacheDocumentThumbnail(url, extracted);
        setExtractedState({ url, content: extracted });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          cacheDocumentThumbnail(url, null);
        }
      });
    return () => {
      controller.abort();
    };
  }, [isBinaryOffice, kind, props.extension, url]);

  const smallImage = url !== null && smallImageUrl === url;

  return (
    <div
      ref={containerRef}
      className="relative flex size-full items-center justify-center overflow-hidden"
    >
      {isImage && url ? (
        <img
          src={url}
          alt={props.name}
          loading="lazy"
          onLoad={(event) => {
            const img = event.currentTarget;
            if (img.naturalWidth > 0 && img.naturalWidth <= 128 && img.naturalHeight <= 128) {
              setSmallImageUrl(url);
            } else if (smallImageUrl === url) {
              setSmallImageUrl(null);
            }
          }}
          className={cn(
            "absolute inset-0 size-full transition-transform duration-200 group-hover:scale-[1.02]",
            smallImage ? "object-contain p-5" : "object-cover",
          )}
        />
      ) : isPdf && url ? (
        <>
          <MiniatureDocumentArtwork kind={kind} extension={props.extension} />
          <PdfThumbnail src={url} name={props.name} />
        </>
      ) : docContent ? (
        <LiveDocumentContentPreview content={docContent} extension={props.extension} />
      ) : (
        <MiniatureDocumentArtwork kind={kind} extension={props.extension} />
      )}
    </div>
  );
}
