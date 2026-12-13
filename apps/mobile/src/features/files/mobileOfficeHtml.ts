import type {
  MobileDocxBlock,
  MobileOfficePreviewModel,
  MobileOfficeTextAlign,
  MobileOfficeTextRun,
  MobilePptxSlide,
  MobileXlsxSheet,
} from "./mobileOfficePreview.logic";

export interface MobileOfficeHtmlTheme {
  readonly isDark: boolean;
  readonly screenBg: string;
  readonly cardBg: string;
  readonly subtleBg: string;
  readonly border: string;
  readonly foreground: string;
  readonly secondaryForeground: string;
  readonly mutedForeground: string;
  readonly linkColor: string;
}

export interface MobileOfficeHtmlLabels {
  readonly slideLabel: (number: number) => string;
  readonly speakerNotesLabel: string;
  readonly emptyDocLabel: string;
  readonly emptySheetLabel: string;
  readonly emptyDeckLabel: string;
}

const SAFE_HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|gif|webp|bmp);base64,[A-Za-z0-9+/=]+$/;

export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function sanitizeHexColor(color: string | undefined): string | null {
  if (!color) return null;
  return SAFE_HEX_COLOR_RE.test(color) ? color : null;
}

function sanitizeHref(href: string | undefined): string | null {
  if (!href) return null;
  const trimmed = href.trim();
  if (/^(?:https?:|mailto:)/i.test(trimmed)) return trimmed;
  return null;
}

function hexLuminance(hex: string): number {
  const r = Number.parseInt(hex.slice(1, 3), 16) / 255;
  const g = Number.parseInt(hex.slice(3, 5), 16) / 255;
  const b = Number.parseInt(hex.slice(5, 7), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function hexSaturation(hex: string): number {
  const r = Number.parseInt(hex.slice(1, 3), 16) / 255;
  const g = Number.parseInt(hex.slice(3, 5), 16) / 255;
  const b = Number.parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return max === 0 ? 0 : (max - min) / max;
}

function adaptableTextColor(rawColor: string | undefined, surfaceIsDark: boolean): string | null {
  const hex = sanitizeHexColor(rawColor);
  if (!hex) return null;
  const lum = hexLuminance(hex);
  const sat = hexSaturation(hex);
  // Drop near-black text on dark surfaces or near-white text on light surfaces so it inherits legible theme ink.
  if (surfaceIsDark && lum < 0.2 && sat < 0.25) return null;
  if (!surfaceIsDark && lum > 0.88 && sat < 0.25) return null;
  return hex;
}

function alignCss(align: MobileOfficeTextAlign | undefined): string {
  if (!align || align === "left") return "";
  return `text-align:${align};`;
}

function renderRunsHtml(runs: ReadonlyArray<MobileOfficeTextRun>, surfaceIsDark: boolean): string {
  return runs
    .map((run) => {
      const escaped = escapeHtml(run.text).replaceAll("\n", "<br/>");
      const styles: string[] = [];
      if (run.bold) styles.push("font-weight:600");
      if (run.italic) styles.push("font-style:italic");
      if (run.underline && run.strike) styles.push("text-decoration:underline line-through");
      else if (run.underline) styles.push("text-decoration:underline");
      else if (run.strike) styles.push("text-decoration:line-through");

      const highlightHex = sanitizeHexColor(run.highlight);
      const effectiveDarkSurface = highlightHex ? hexLuminance(highlightHex) < 0.45 : surfaceIsDark;
      const color = adaptableTextColor(run.color, effectiveDarkSurface);
      if (color) {
        styles.push(`color:${color}`);
      } else if (highlightHex) {
        styles.push(`color:${effectiveDarkSurface ? "#F8FAFC" : "#111827"}`);
      }
      if (highlightHex) {
        styles.push(`background:${highlightHex};padding:0 2px;border-radius:3px`);
      }
      if (run.fontSizePt && run.fontSizePt >= 8 && run.fontSizePt <= 36) {
        const clamped = Math.max(11, Math.min(26, Math.round(run.fontSizePt * 1.2)));
        styles.push(`font-size:${clamped}px`);
      }

      let content = escaped;
      if (run.code) {
        content = `<code class="inline-code">${content}</code>`;
      }
      if (styles.length > 0) {
        content = `<span style="${styles.join(";")}">${content}</span>`;
      }
      const href = sanitizeHref(run.href);
      if (href) {
        content = `<a href="${escapeHtml(href)}">${content}</a>`;
      }
      return content;
    })
    .join("");
}

function renderDocxBlocksHtml(
  blocks: ReadonlyArray<MobileDocxBlock>,
  theme: MobileOfficeHtmlTheme,
  emptyLabel: string,
): string {
  if (blocks.length === 0) {
    return `<div class="empty">${escapeHtml(emptyLabel)}</div>`;
  }

  const parts: string[] = [];
  let openListKind: "bullet" | "ordered" | null = null;

  const closeList = () => {
    if (openListKind !== null) {
      parts.push(openListKind === "ordered" ? "</ol>" : "</ul>");
      openListKind = null;
    }
  };

  for (const block of blocks) {
    if (block.type === "paragraph" && block.list) {
      if (openListKind !== block.list.kind) {
        closeList();
        openListKind = block.list.kind;
        parts.push(openListKind === "ordered" ? '<ol class="doc-list">' : '<ul class="doc-list">');
      }
      const indentPx = block.list.level * 18;
      const style = [indentPx > 0 ? `margin-left:${indentPx}px` : "", alignCss(block.align)]
        .filter(Boolean)
        .join(";");
      parts.push(
        `<li${style ? ` style="${style}"` : ""}>${renderRunsHtml(block.runs, theme.isDark)}</li>`,
      );
      continue;
    }

    closeList();

    if (block.type === "heading") {
      const level = Math.max(1, Math.min(4, block.level));
      const style = alignCss(block.align);
      parts.push(
        `<h${level} class="doc-h${level}"${style ? ` style="${style}"` : ""}>${renderRunsHtml(block.runs, theme.isDark)}</h${level}>`,
      );
    } else if (block.type === "paragraph") {
      const bg = sanitizeHexColor(block.shading);
      const isDarkBlock = bg ? hexLuminance(bg) < 0.45 : theme.isDark;
      const styles = [alignCss(block.align)];
      if (bg) {
        styles.push(`background:${bg}`);
        styles.push(`color:${isDarkBlock ? "#F8FAFC" : "#111827"}`);
        styles.push("padding:10px 12px;border-radius:8px");
      }
      const styleAttr = styles.filter(Boolean).join(";");
      const inner = renderRunsHtml(block.runs, isDarkBlock);
      if (block.codeBlock) {
        parts.push(
          `<pre class="doc-code"${styleAttr ? ` style="${styleAttr}"` : ""}>${inner}</pre>`,
        );
      } else if (block.quote) {
        parts.push(
          `<blockquote class="doc-quote"${styleAttr ? ` style="${styleAttr}"` : ""}>${inner}</blockquote>`,
        );
      } else {
        parts.push(`<p class="doc-p"${styleAttr ? ` style="${styleAttr}"` : ""}>${inner}</p>`);
      }
    } else if (block.type === "image") {
      if (!SAFE_DATA_IMAGE_RE.test(block.dataUri)) continue;
      const widthStyle = block.widthPx ? ` style="max-width:min(100%,${block.widthPx}px)"` : "";
      parts.push(
        `<figure class="doc-figure"><img src="${block.dataUri}" alt="${escapeHtml(block.alt)}"${widthStyle} /></figure>`,
      );
    } else if (block.type === "divider") {
      parts.push('<hr class="doc-hr" />');
    } else if (block.type === "table") {
      const rowsHtml = block.richRows
        .map((row) => {
          const cellsHtml = row
            .map((cell) => {
              const tag = cell.header ? "th" : "td";
              const attrs: string[] = [];
              if (cell.colSpan > 1) attrs.push(`colspan="${cell.colSpan}"`);
              if (cell.rowSpan > 1) attrs.push(`rowspan="${cell.rowSpan}"`);
              const fillHex = sanitizeHexColor(cell.fill);
              const cellIsDark = fillHex ? hexLuminance(fillHex) < 0.45 : theme.isDark;
              if (fillHex) {
                attrs.push(
                  `style="background:${fillHex};color:${cellIsDark ? "#F8FAFC" : "#111827"}"`,
                );
              }
              const body = cell.paragraphs
                .map((p) => {
                  const pStyle = alignCss(p.align);
                  return `<div class="cell-p"${pStyle ? ` style="${pStyle}"` : ""}>${renderRunsHtml(p.runs, cellIsDark)}</div>`;
                })
                .join("");
              return `<${tag}${attrs.length > 0 ? ` ${attrs.join(" ")}` : ""}>${body || "&nbsp;"}</${tag}>`;
            })
            .join("");
          return `<tr>${cellsHtml}</tr>`;
        })
        .join("");
      parts.push(`<div class="table-wrap"><table class="doc-table">${rowsHtml}</table></div>`);
    }
  }
  closeList();

  return `<main class="doc-page">${parts.join("")}</main>`;
}

function columnIndexToLetters(index: number): string {
  let n = index + 1;
  let letters = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function renderXlsxSheetHtml(
  sheet: MobileXlsxSheet | undefined,
  theme: MobileOfficeHtmlTheme,
  emptyLabel: string,
): string {
  if (!sheet || sheet.richRows.length === 0) {
    return `<div class="empty">${escapeHtml(emptyLabel)}</div>`;
  }
  const colCount = sheet.richRows[0]?.length ?? 0;
  const colGroup = [
    '<col style="width:42px" />',
    ...Array.from({ length: colCount }, (_, col) => {
      const width = sheet.colWidths?.[col];
      return width ? `<col style="width:${width}px" />` : '<col style="min-width:96px" />';
    }),
  ].join("");

  const headerCells = [
    '<th class="xl-corner"></th>',
    ...Array.from(
      { length: colCount },
      (_, col) => `<th class="xl-col-hdr">${columnIndexToLetters(col)}</th>`,
    ),
  ].join("");

  const bodyRows = sheet.richRows
    .map((row, rowIndex) => {
      const isDataHeader =
        rowIndex === 0 || (sheet.frozenRows !== undefined && rowIndex < sheet.frozenRows);
      const cells = row
        .map((cell) => {
          if (cell.mergedHidden) return "";
          const attrs: string[] = [];
          if (cell.colSpan && cell.colSpan > 1) attrs.push(`colspan="${cell.colSpan}"`);
          if (cell.rowSpan && cell.rowSpan > 1) attrs.push(`rowspan="${cell.rowSpan}"`);

          const fillHex = sanitizeHexColor(cell.fill);
          const cellIsDark = fillHex ? hexLuminance(fillHex) < 0.45 : theme.isDark;
          const styles: string[] = [];
          if (fillHex) {
            styles.push(`background:${fillHex}`);
            const textColor = adaptableTextColor(cell.color, cellIsDark);
            styles.push(`color:${textColor ?? (cellIsDark ? "#F8FAFC" : "#111827")}`);
          } else {
            const textColor = adaptableTextColor(cell.color, theme.isDark);
            if (textColor) styles.push(`color:${textColor}`);
          }
          if (cell.bold || isDataHeader) styles.push("font-weight:600");
          if (cell.italic) styles.push("font-style:italic");
          if (cell.align) styles.push(`text-align:${cell.align}`);
          else if (cell.numeric) styles.push("text-align:right;font-variant-numeric:tabular-nums");

          const classes = ["xl-cell"];
          if (isDataHeader && !fillHex) classes.push("xl-header-row");
          attrs.push(`class="${classes.join(" ")}"`);
          if (styles.length > 0) attrs.push(`style="${styles.join(";")}"`);
          return `<td ${attrs.join(" ")}>${escapeHtml(cell.text)}</td>`;
        })
        .join("");

      return `<tr><th class="xl-row-hdr">${rowIndex + 1}</th>${cells}</tr>`;
    })
    .join("");

  return `<div class="xl-wrap"><table class="xl-table"><colgroup>${colGroup}</colgroup><thead><tr>${headerCells}</tr></thead><tbody>${bodyRows}</tbody></table></div>`;
}

function renderPptxDeckHtml(
  slides: ReadonlyArray<MobilePptxSlide>,
  aspectRatio: number,
  theme: MobileOfficeHtmlTheme,
  labels: MobileOfficeHtmlLabels,
): string {
  if (slides.length === 0) {
    return `<div class="empty">${escapeHtml(labels.emptyDeckLabel)}</div>`;
  }

  const ratioCss = `${aspectRatio.toFixed(3)} / 1`;
  const slideCards = slides
    .map((slide) => {
      const bgHex = sanitizeHexColor(slide.backgroundColor ?? undefined);
      const slideIsDark = bgHex ? hexLuminance(bgHex) < 0.45 : theme.isDark;
      const surfaceStyle = bgHex
        ? `background:${bgHex};color:${slideIsDark ? "#F8FAFC" : "#111827"};`
        : "";

      const titlePara =
        slide.paragraphs.find((p) => p.isTitle) ??
        (slide.paragraphs.length > 0 ? slide.paragraphs[0] : undefined);
      const subtitlePara = slide.paragraphs.find((p) => p.isSubtitle);
      const bodyParas = slide.paragraphs.filter((p) => p !== titlePara && p !== subtitlePara);

      const titleHtml = titlePara
        ? `<h2 class="slide-title"${titlePara.align ? ` style="${alignCss(titlePara.align)}"` : ""}>${renderRunsHtml(titlePara.runs, slideIsDark)}</h2>`
        : "";
      const subtitleHtml = subtitlePara
        ? `<p class="slide-subtitle"${subtitlePara.align ? ` style="${alignCss(subtitlePara.align)}"` : ""}>${renderRunsHtml(subtitlePara.runs, slideIsDark)}</p>`
        : "";
      const bodyHtml =
        bodyParas.length > 0
          ? `<ul class="slide-bullets">${bodyParas
              .map((para) => {
                const indent = para.level * 16;
                const styles = [
                  indent > 0 ? `margin-left:${indent}px` : "",
                  alignCss(para.align),
                  para.bullet === false ? "list-style:none" : "",
                ]
                  .filter(Boolean)
                  .join(";");
                return `<li${styles ? ` style="${styles}"` : ""}>${renderRunsHtml(para.runs, slideIsDark)}</li>`;
              })
              .join("")}</ul>`
          : "";

      const imagesHtml =
        slide.images.length > 0
          ? `<div class="slide-images">${slide.images
              .filter((img) => SAFE_DATA_IMAGE_RE.test(img.dataUri))
              .map(
                (img) =>
                  `<img class="slide-img" src="${img.dataUri}" alt="${escapeHtml(img.alt)}" />`,
              )
              .join("")}</div>`
          : "";

      const tablesHtml = slide.tables
        .map((table) => {
          const rows = table
            .map((row, idx) => {
              const tag = idx === 0 ? "th" : "td";
              return `<tr>${row.map((cell) => `<${tag}>${escapeHtml(cell)}</${tag}>`).join("")}</tr>`;
            })
            .join("");
          return `<div class="table-wrap"><table class="doc-table">${rows}</table></div>`;
        })
        .join("");

      const notesHtml = slide.notes
        ? `<details class="slide-notes"><summary>${escapeHtml(labels.speakerNotesLabel)}</summary><p>${escapeHtml(slide.notes).replaceAll("\n", "<br/>")}</p></details>`
        : "";

      return `<section class="slide-group">
        <div class="slide-card" style="aspect-ratio:${ratioCss};${surfaceStyle}">
          <div class="slide-badge">${escapeHtml(labels.slideLabel(slide.number))}</div>
          <div class="slide-body">${titleHtml}${subtitleHtml}${bodyHtml}${imagesHtml}${tablesHtml}</div>
        </div>
        ${notesHtml}
      </section>`;
    })
    .join("");

  return `<main class="deck">${slideCards}</main>`;
}

export function renderMobileOfficeHtml(input: {
  readonly model: MobileOfficePreviewModel;
  readonly theme: MobileOfficeHtmlTheme;
  readonly selectedSheetIndex?: number;
  readonly labels: MobileOfficeHtmlLabels;
}): string {
  const { model, theme, labels } = input;
  const body =
    model.kind === "docx"
      ? renderDocxBlocksHtml(model.blocks, theme, labels.emptyDocLabel)
      : model.kind === "xlsx"
        ? renderXlsxSheetHtml(
            model.sheets[input.selectedSheetIndex ?? 0] ?? model.sheets[0],
            theme,
            labels.emptySheetLabel,
          )
        : renderPptxDeckHtml(model.slides, model.aspectRatio, theme, labels);

  const css = `
    :root {
      color-scheme: ${theme.isDark ? "dark" : "light"};
      --bg: ${theme.screenBg};
      --card: ${theme.cardBg};
      --subtle: ${theme.subtleBg};
      --border: ${theme.border};
      --fg: ${theme.foreground};
      --fg-secondary: ${theme.secondaryForeground};
      --fg-muted: ${theme.mutedForeground};
      --link: ${theme.linkColor};
    }
    * { box-sizing: border-box; -webkit-text-size-adjust: 100%; }
    html, body {
      margin: 0;
      padding: 0;
      background: var(--bg);
      color: var(--fg);
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      font-size: 15px;
      line-height: 1.65;
      word-wrap: break-word;
      overflow-wrap: anywhere;
    }
    a { color: var(--link); text-decoration: underline; }
    .empty {
      padding: 48px 24px;
      text-align: center;
      color: var(--fg-muted);
      font-size: 14px;
    }
    .doc-page {
      max-width: 760px;
      margin: 12px auto 36px;
      padding: 20px 18px 28px;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 14px;
    }
    @media (max-width: 520px) {
      .doc-page {
        margin: 8px 10px 28px;
        padding: 18px 16px 24px;
      }
    }
    .doc-h1 { font-size: 22px; line-height: 1.3; font-weight: 700; margin: 20px 0 10px; letter-spacing: -0.015em; }
    .doc-h1:first-child { margin-top: 0; }
    .doc-h2 { font-size: 18px; line-height: 1.35; font-weight: 700; margin: 18px 0 8px; padding-bottom: 4px; border-bottom: 1px solid var(--border); }
    .doc-h3 { font-size: 16px; line-height: 1.4; font-weight: 650; margin: 14px 0 6px; }
    .doc-h4 { font-size: 15px; line-height: 1.45; font-weight: 600; margin: 12px 0 4px; color: var(--fg-secondary); }
    .doc-p { margin: 0 0 11px; }
    .doc-list { margin: 4px 0 12px; padding-left: 22px; }
    .doc-list li { margin: 3px 0; }
    .doc-quote {
      margin: 10px 0 12px;
      padding: 8px 14px;
      border-left: 3px solid var(--border);
      background: var(--subtle);
      border-radius: 0 8px 8px 0;
      color: var(--fg-secondary);
    }
    .doc-code {
      margin: 10px 0 12px;
      padding: 12px 14px;
      background: var(--subtle);
      border: 1px solid var(--border);
      border-radius: 10px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 12.5px;
      line-height: 1.5;
      overflow-x: auto;
      white-space: pre-wrap;
    }
    .inline-code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 0.88em;
      background: var(--subtle);
      padding: 1px 5px;
      border-radius: 4px;
    }
    .doc-hr { border: 0; border-top: 1px solid var(--border); margin: 16px 0; }
    .doc-figure { margin: 12px 0; text-align: center; }
    .doc-figure img { max-width: 100%; height: auto; border-radius: 8px; border: 1px solid var(--border); }
    .table-wrap {
      width: 100%;
      overflow-x: auto;
      -webkit-overflow-scrolling: touch;
      margin: 12px 0;
      border: 1px solid var(--border);
      border-radius: 10px;
    }
    .doc-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13px;
      line-height: 1.45;
    }
    .doc-table th, .doc-table td {
      border-right: 1px solid var(--border);
      border-bottom: 1px solid var(--border);
      padding: 8px 10px;
      vertical-align: top;
      text-align: left;
      min-width: 84px;
    }
    .doc-table tr:last-child td, .doc-table tr:last-child th { border-bottom: 0; }
    .doc-table th:last-child, .doc-table td:last-child { border-right: 0; }
    .doc-table th { background: var(--subtle); font-weight: 600; }
    .cell-p + .cell-p { margin-top: 4px; }

    /* Spreadsheet */
    .xl-wrap {
      width: 100%;
      min-height: 100vh;
      overflow: auto;
      -webkit-overflow-scrolling: touch;
      background: var(--card);
    }
    .xl-table {
      border-collapse: separate;
      border-spacing: 0;
      font-size: 13px;
      line-height: 1.4;
      width: max-content;
      min-width: 100%;
    }
    .xl-corner, .xl-col-hdr, .xl-row-hdr {
      background: var(--subtle);
      color: var(--fg-muted);
      font-weight: 600;
      font-size: 11px;
      text-align: center;
      user-select: none;
      border-right: 1px solid var(--border);
      border-bottom: 1px solid var(--border);
    }
    .xl-col-hdr {
      position: sticky;
      top: 0;
      z-index: 2;
      padding: 6px 8px;
    }
    .xl-corner {
      position: sticky;
      top: 0;
      left: 0;
      z-index: 3;
    }
    .xl-row-hdr {
      position: sticky;
      left: 0;
      z-index: 1;
      padding: 6px 6px;
      font-variant-numeric: tabular-nums;
    }
    .xl-cell {
      padding: 7px 10px;
      border-right: 1px solid var(--border);
      border-bottom: 1px solid var(--border);
      background: var(--card);
      color: var(--fg);
      white-space: pre-wrap;
      max-width: 280px;
      vertical-align: middle;
    }
    .xl-header-row {
      background: var(--subtle);
    }

    /* Slides */
    .deck {
      max-width: 820px;
      margin: 0 auto;
      padding: 12px 12px 32px;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .slide-group { display: flex; flex-direction: column; gap: 8px; }
    .slide-card {
      position: relative;
      display: flex;
      flex-direction: column;
      justify-content: flex-start;
      padding: 18px 20px 20px;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 14px;
      overflow: auto;
      min-height: 200px;
    }
    .slide-badge {
      align-self: flex-start;
      font-size: 11px;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 999px;
      background: var(--subtle);
      color: var(--fg-muted);
      margin-bottom: 10px;
    }
    .slide-body { display: flex; flex-direction: column; gap: 8px; }
    .slide-title { font-size: 19px; line-height: 1.3; font-weight: 700; margin: 0; }
    .slide-subtitle { font-size: 14px; line-height: 1.45; opacity: 0.82; margin: 0; }
    .slide-bullets { margin: 4px 0 0; padding-left: 20px; font-size: 14px; line-height: 1.55; }
    .slide-bullets li { margin: 4px 0; }
    .slide-images { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 6px; }
    .slide-img { max-width: 100%; max-height: 220px; object-fit: contain; border-radius: 8px; border: 1px solid var(--border); }
    .slide-notes {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 8px 12px;
      font-size: 13px;
      color: var(--fg-secondary);
    }
    .slide-notes summary {
      cursor: pointer;
      font-weight: 600;
      font-size: 12px;
      color: var(--fg-muted);
    }
    .slide-notes p { margin: 6px 0 0; }
  `;

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=3.0, user-scalable=yes" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline';" />
  <style>${css}</style>
</head>
<body>${body}</body>
</html>`;
}
