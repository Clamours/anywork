import {
  OFFICE_DOCUMENT_CHECK_TOOL_NAME,
  OFFICE_DOCUMENT_PREVIEW_TOOL_NAME,
  OFFICE_RUNTIME_PREPARE_TOOL_NAME,
} from "@t3tools/contracts";
import { PRESENT_FILES_TOOL_NAME } from "@t3tools/shared/deliverables";
import {
  ANYWORK_SCRATCH_TMP_DIR_ENV,
  ANYWORK_SCRATCH_TMP_RELATIVE_PATH,
} from "@t3tools/provider-core/server/runtimeInstructions";

import { OOXML_TOOL_SCRIPT_NAME, RENDER_PREVIEW_SCRIPT_NAME } from "./scripts.ts";

export const BUNDLED_OFFICE_SKILL_SLUGS = [
  "office-pptx",
  "office-docx",
  "office-xlsx",
  "office-pdf",
] as const;
export type BundledOfficeSkillSlug = (typeof BUNDLED_OFFICE_SKILL_SLUGS)[number];

export interface BundledOfficeSkillAsset {
  readonly slug: BundledOfficeSkillSlug;
  readonly markdown: string;
}

export interface BundledOfficeSkillRuntimeHints {
  readonly runtimeDir: string;
  readonly scriptsDir: string;
  readonly pythonPath: string | null;
  readonly sofficePath: string | null;
}

function runtimeCommandSection(hints: BundledOfficeSkillRuntimeHints): string {
  const pythonRef = hints.pythonPath
    ? `\`"$ANYWORK_OFFICE_PYTHON"\` (fallback path if unset: \`"${hints.pythonPath}"\`; if missing, call MCP \`${OFFICE_RUNTIME_PREPARE_TOOL_NAME}\`)`
    : `\`"$ANYWORK_OFFICE_PYTHON"\` (first use: if unset, call MCP \`${OFFICE_RUNTIME_PREPARE_TOOL_NAME}\` first; it downloads AnyWork's prebuilt Office Python runtime on demand and returns \`pythonPath\` to use in this turn)`;
  const ooxmlRef = `\`"$ANYWORK_OFFICE_SCRIPTS_DIR/${OOXML_TOOL_SCRIPT_NAME}"\` (fallback: \`"${hints.scriptsDir}/${OOXML_TOOL_SCRIPT_NAME}"\`)`;
  const renderRef = `\`"$ANYWORK_OFFICE_SCRIPTS_DIR/${RENDER_PREVIEW_SCRIPT_NAME}"\` (fallback: \`"${hints.scriptsDir}/${RENDER_PREVIEW_SCRIPT_NAME}"\`)`;
  const sofficeNote = hints.sofficePath
    ? `LibreOffice: \`"$ANYWORK_OFFICE_SOFFICE"\` (auto-detected by helper scripts; fallback: \`"${hints.sofficePath}"\`). Prefer MCP \`${OFFICE_DOCUMENT_PREVIEW_TOOL_NAME}\` over running raw \`soffice\` directly: it isolates the LibreOffice profile and returns \`pdfPath\` alongside the rendered PNGs.`
    : `LibreOffice is optional for OOXML edits but required for Office-to-PNG rendering and Excel formula recalculation. Prefer MCP \`${OFFICE_DOCUMENT_PREVIEW_TOOL_NAME}\` over raw \`soffice\`.`;

  return `## Managed Runtime & Workspace Hygiene

- **Managed Python (uv-isolated)**: ${pythonRef}
  - Preinstalled packages: \`lxml\`, \`defusedxml\`, \`openpyxl\`, \`pandas\`, \`python-docx\`, \`python-pptx\`, \`Pillow\`, \`pypdfium2\`, \`pymupdf\` (\`import pymupdf\`).
  - **Never** run \`pip install\` / \`uv pip install\` against the managed or host Python during a task (breaks on PEP 668 environments and wastes minutes building native wheels like OpenCV). Use the preinstalled packages above.
- **Helper scripts**:
  - OOXML, PDF layout inspection & Excel audit CLI: ${ooxmlRef}
  - Visual renderer (LibreOffice + \`pypdfium2\`, no Poppler required): ${renderRef}
- ${sofficeNote}
- **Keep the workspace root clean**: put all unpacked XML directories, scratch scripts, intermediate PDFs, and rendered PNGs under \`${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}\` (\`$${ANYWORK_SCRATCH_TMP_DIR_ENV}\`).
- **Deliverables**: when finished, call \`${PRESENT_FILES_TOOL_NAME}\` with only the final user-facing Office file(s).`;
}

function buildPptxSkill(hints: BundledOfficeSkillRuntimeHints): string {
  return `---
name: office-pptx
description: "Read, edit, build, validate, and visually QA PowerPoint presentations (.pptx, .ppt, .potx). Use whenever working on slide decks, pitch decks, presentation templates, or PowerPoint files."
---

# PowerPoint (.pptx) Workflow

${runtimeCommandSection(hints)}

## Choose the Right Track

### Track A: Editing an Existing Deck or Template (Preferred for Existing Files)
Never rebuild an existing styled deck from scratch with \`python-pptx\` (doing so discards slide masters, themes, and animations). Convert legacy \`.ppt\` via LibreOffice first; preserve \`.potx\` extensions when editing templates.

1. **Inspect before editing**:
   - Extract slide order, text, and notes:
     \`"$ANYWORK_OFFICE_PYTHON" "$ANYWORK_OFFICE_SCRIPTS_DIR/${OOXML_TOOL_SCRIPT_NAME}" slide-text deck.pptx\`
   - Render a visual contact sheet via MCP \`${OFFICE_DOCUMENT_PREVIEW_TOOL_NAME}\` (\`montage: true\`) before changing layout.
2. **Unpack & coalesce runs into \`${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}\`**:
   - \`"$ANYWORK_OFFICE_PYTHON" "$ANYWORK_OFFICE_SCRIPTS_DIR/${OOXML_TOOL_SCRIPT_NAME}" unpack deck.pptx "${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}/pptx-work"\`
   - \`"$ANYWORK_OFFICE_PYTHON" "$ANYWORK_OFFICE_SCRIPTS_DIR/${OOXML_TOOL_SCRIPT_NAME}" merge-runs "${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}/pptx-work"\`
3. **Complete structural changes before editing slide content**:
   - Duplicate template slides via \`add-slide\` (never copy slide XML by hand; it updates \`[Content_Types].xml\`, \`presentation.xml\`, and \`.rels\` without aliasing \`notesSlide\`):
     \`"$ANYWORK_OFFICE_PYTHON" "$ANYWORK_OFFICE_SCRIPTS_DIR/${OOXML_TOOL_SCRIPT_NAME}" add-slide "${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}/pptx-work" slide2.xml --after slide2.xml\`
   - Reorder or delete slides in \`<p:sldIdLst>\`, then prune unreferenced parts and media:
     \`"$ANYWORK_OFFICE_PYTHON" "$ANYWORK_OFFICE_SCRIPTS_DIR/${OOXML_TOOL_SCRIPT_NAME}" clean "${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}/pptx-work"\`
4. **Edit \`ppt/slides/slideN.xml\` safely**:
   - Script XML edits with \`lxml\` (never \`xml.etree.ElementTree\`, which rewrites namespace prefixes and corrupts decks).
   - Keep \`xml:space="preserve"\` on \`<a:t>\` with leading/trailing spaces, use one \`<a:p>\` per list item, and remove unused template slot groups (shapes/images) rather than only clearing text.
   - Note that a duplicated slide still references its source's chart/SmartArt/embedded parts (editing one mutates the other).
   - If you delete an animated shape from a template slide, also remove that slide's \`<p:timing>\` element or PowerPoint may prompt to repair the deck.
5. **Validate & repack**:
   - \`"$ANYWORK_OFFICE_PYTHON" "$ANYWORK_OFFICE_SCRIPTS_DIR/${OOXML_TOOL_SCRIPT_NAME}" pack "${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}/pptx-work" output.pptx\`

### Track B: Creating a New Deck from Scratch
- Use \`python-pptx\` (preinstalled in the managed Python). Keep shapes, tables, and charts natively editable.
- **\`python-pptx\` limitations**: it cannot duplicate an existing slide; assigning \`text_frame.text = "..."\` strips run formatting (mutate \`run.text\` instead); \`add_picture\` does not read SVG/EMF (\`UnidentifiedImageError\`).
- **Visual QA font-metrics note**: LibreOffice substitutes fonts not installed locally (e.g., Aptos, Georgia, Consolas, Garamond) with different glyph widths, so rendered line wraps can differ from PowerPoint; leave extra slack or use metric-consistent fonts when tight fit matters.

## Mandatory Pre-Delivery QA Gate
1. Call MCP \`${OFFICE_DOCUMENT_CHECK_TOOL_NAME}\` on the output \`.pptx\` (pass \`originalPath\` when editing a template/existing deck to baseline inherited warnings).
2. Call MCP \`${OFFICE_DOCUMENT_PREVIEW_TOOL_NAME}\` (\`montage: true\`, then inspect specific changed slides) for text overflow, clipping, overlapping boxes, or broken wraps.
3. Call \`${PRESENT_FILES_TOOL_NAME}\` with the final \`.pptx\` path.
`;
}

function buildDocxSkill(hints: BundledOfficeSkillRuntimeHints): string {
  return `---
name: office-docx
description: "Read, edit, create, validate, and visually QA Word documents (.docx, .doc). Use whenever working on Word reports, memos, proposals, contracts, comments, tracked changes, or formatted documents."
---

# Word (.docx) Workflow

${runtimeCommandSection(hints)}

## Choose the Right Track

### Track A: Editing an Existing Formatted Document
Preserve styles, headers/footers, numbering, comments, and tracked changes by editing OOXML directly. Convert legacy \`.doc\` via LibreOffice first.

1. **Unpack & coalesce runs into \`${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}\`**:
   - \`"$ANYWORK_OFFICE_PYTHON" "$ANYWORK_OFFICE_SCRIPTS_DIR/${OOXML_TOOL_SCRIPT_NAME}" unpack report.docx "${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}/docx-work"\`
   - \`"$ANYWORK_OFFICE_PYTHON" "$ANYWORK_OFFICE_SCRIPTS_DIR/${OOXML_TOOL_SCRIPT_NAME}" merge-runs "${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}/docx-work"\`
2. **Edit \`word/document.xml\`** (or headers/footers) with \`lxml\` (never \`xml.etree.ElementTree\`), preserving existing \`<w:rPr>\` / \`<w:pPr>\` style references and setting \`xml:space="preserve"\` on \`<w:t>\` / \`<w:delText>\` with leading or trailing spaces.
3. **Tracked changes & comments**:
   - Wrap runs in \`<w:ins>\` or \`<w:del>\` with \`w:id\`, \`w:author\`, and \`w:date\` (deletions use \`<w:delText>\`, not \`<w:t>\`). To delete an entire paragraph, wrap every run in \`<w:del>\` and add \`<w:del .../>\` as the **first** child of \`<w:pPr><w:rPr>\` (schema-enforced order). Note that LibreOffice and \`pandoc --track-changes=accept\` can show a stray empty bullet on deleted list paragraphs even when the XML is valid; verify deletions in XML.
   - Comments require 6 synced parts; use the helper and insert its printed \`<w:commentRangeStart>\`/\`<w:commentRangeEnd>\`/\`<w:commentReference>\` snippet into \`word/document.xml\`:
     \`"$ANYWORK_OFFICE_PYTHON" "$ANYWORK_OFFICE_SCRIPTS_DIR/${OOXML_TOOL_SCRIPT_NAME}" comment "${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}/docx-work" "Comment text" [--author "Name"] [--parent 0]\`
4. **Normalize order (if needed) & repack**:
   - \`"$ANYWORK_OFFICE_PYTHON" "$ANYWORK_OFFICE_SCRIPTS_DIR/${OOXML_TOOL_SCRIPT_NAME}" fix-order "${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}/docx-work"\`
   - \`"$ANYWORK_OFFICE_PYTHON" "$ANYWORK_OFFICE_SCRIPTS_DIR/${OOXML_TOOL_SCRIPT_NAME}" pack "${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}/docx-work" output.docx\`

### Track B: Creating a New Document from Scratch
- Use \`python-docx\` (preinstalled in the managed Python).
- **Technical integrity gotchas**:
  - Tables: keep \`tblGrid/gridCol\` and cell \`tcW\` (\`dxa\`) widths consistent so columns do not skew.
  - Footnotes/endnotes: \`footnotes.xml\`/\`endnotes.xml\` must retain \`id="-1"\` (\`separator\`) and \`id="0"\` (\`continuationSeparator\`) before user notes.
  - Images: derive display dimensions (\`cx\`/\`cy\`) from the image's actual pixel aspect ratio to avoid distortion.
  - Math: use native OMML (\`<m:oMath>\`) when editable math is needed and verify glyph rendering in the preview (some Unicode math symbols degrade under LibreOffice font fallback).

## Mandatory Pre-Delivery QA Gate
1. Call MCP \`${OFFICE_DOCUMENT_CHECK_TOOL_NAME}\` on the output \`.docx\` (pass \`originalPath\` when editing an existing document to baseline inherited warnings; for redlined edits you can also run \`ooxml_tool.py validate output.docx --original source.docx --author "<name>"\` to catch untracked text changes).
2. Call MCP \`${OFFICE_DOCUMENT_PREVIEW_TOOL_NAME}\` to render pages to PNG under \`${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}\` (also returns \`pdfPath\` for exact coordinate/pagination inspection via \`pymupdf\` or \`pdf-inspect\`) and visually inspect key pages for clipped tables, pagination breaks, or broken symbols.
3. Call \`${PRESENT_FILES_TOOL_NAME}\` with the final \`.docx\` path.
`;
}

function buildXlsxSkill(hints: BundledOfficeSkillRuntimeHints): string {
  return `---
name: office-xlsx
description: "Create, analyze, edit, recalculate, validate, and visually QA Excel spreadsheets (.xlsx, .xls, .csv). Use whenever building financial models, dashboards, tables, charts, or auditing Excel workbooks."
---

# Excel (.xlsx) Workflow

${runtimeCommandSection(hints)}

## Formulas & Compatibility
- Use \`openpyxl\` (formulas, formatting, multi-sheet workbooks) and \`pandas\` (bulk data processing), both preinstalled in the managed Python.
- **Always write dynamic Excel formulas** (\`=SUM(...)\`, \`=INDEX(..., MATCH(...))\`, \`=IFERROR(...)\`) rather than hardcoding Python-computed results.
- **Formula compatibility (Excel + LibreOffice)**:
  - Prefer standard Excel 2007+ functions (\`SUMIFS\`, \`INDEX\`/\`MATCH\`, \`IFERROR\`, \`SUMPRODUCT\`) which require no prefix.
  - Six post-2007 functions require an explicit \`_xlfn.\` prefix when written via \`openpyxl\` (bare names evaluate as \`#NAME?\`): \`_xlfn.TEXTJOIN\`, \`_xlfn.CONCAT\`, \`_xlfn.IFS\`, \`_xlfn.SWITCH\`, \`_xlfn.MAXIFS\`, \`_xlfn.MINIFS\`.
  - Avoid dynamic-array and cloud-only functions (\`XLOOKUP\`, \`XMATCH\`, \`FILTER\`, \`UNIQUE\`, \`SORT\`, \`SORTBY\`, \`SEQUENCE\`, \`LET\`, \`LAMBDA\`, \`QUERY\`, \`ARRAYFORMULA\`): LibreOffice cannot evaluate them reliably and \`openpyxl\` writes no spill metadata.
  - Avoid implicit array formulas that LibreOffice accepts but MS Excel rejects with \`#N/A\` (e.g., \`=MATCH(TRUE(), A1:A10>0, 0)\` -> rewrite with \`SUMPRODUCT\` or a helper column).

## \`openpyxl\` Technical Gotchas
- **Reading requires two passes**: \`load_workbook(path, data_only=True)\` returns cached values with formulas stripped; default mode returns formulas with no values. **Never save a workbook opened with \`data_only=True\`** (it permanently replaces every formula with a literal).
- **Preserving existing workbook parts**: pass \`keep_vba=True\` for \`.xlsm\` and \`rich_text=True\` so partially styled text is not flattened. Re-saving an uploaded file through \`openpyxl\` silently drops shapes/text boxes (\`xl/drawings/\` \`<xdr:sp \`), slicers (\`xl/slicers/\`), and breaks PivotTable references; check first before overwriting, or edit worksheet XML directly and clear stale \`<v>\` caches on modified formulas.
- **Cells, names, and formats**: write only the top-left anchor of merged cells (\`MergedCell\` is read-only); quote sheet names containing spaces in cross-sheet references (\`='Data Sheet'!$B$2\`); assign explicit \`number_format\` on new formula cells (nothing infers dates or percentages); size columns to avoid \`###\` truncation.
- **Charts**: on every new \`openpyxl\` chart set \`chart.roundedCorners = False\`, \`.overlay = False\` on legend and titles, and \`chart.x_axis.delete = False\` / \`chart.y_axis.delete = False\` for axis charts; with \`DateAxis\`, set \`chart.y_axis.crossAx = 500\` or Excel may prompt to repair.

## Mandatory Recalculation & Visual QA Gate
Because \`openpyxl\` writes formulas without cached evaluated values, **never deliver an edited or generated workbook without auditing it**:

1. Call MCP \`${OFFICE_DOCUMENT_CHECK_TOOL_NAME}\` on the \`.xlsx\` (\`recalculateFormulas: true\`, the default; pass \`originalPath\` when editing an existing workbook). It checks OOXML integrity, recalculates via headless LibreOffice, audits \`#REF!\`, \`#DIV/0!\`, \`#VALUE!\`, \`#NAME?\`, \`#N/A\`, \`#NUM!\`, and \`#NULL!\`, and warns on formula compatibility or reference anomalies.
2. Fix every reported formula error and re-run \`${OFFICE_DOCUMENT_CHECK_TOOL_NAME}\` until \`valid: true\` and \`errorsFound: 0\`.
3. Call MCP \`${OFFICE_DOCUMENT_PREVIEW_TOOL_NAME}\` to inspect rendered pages for \`###\` truncation, overlapping charts/text, or broken page splits.
4. Call \`${PRESENT_FILES_TOOL_NAME}\` with the final \`.xlsx\` path.
`;
}

function buildPdfSkill(hints: BundledOfficeSkillRuntimeHints): string {
  return `---
name: office-pdf
description: "Inspect, extract layout/fonts/tables from, render, and convert PDF documents (.pdf) into editable Word (.docx), PowerPoint (.pptx), or Excel (.xlsx) deliverables using AnyWork's managed Office runtime."
---

# PDF (.pdf) Workflow

${runtimeCommandSection(hints)}

## Inspecting PDF Layout & Structure
Do not assume host CLI tools like \`pdftoppm\`, \`pdfinfo\`, or \`pdftotext\` are installed, and never waste time compiling \`pdf2docx\` / \`opencv\` from source.

1. **Extract page geometry, fonts, stroke faux-bold emphasis, tables, and major borders**:
   - \`"$ANYWORK_OFFICE_PYTHON" "$ANYWORK_OFFICE_SCRIPTS_DIR/${OOXML_TOOL_SCRIPT_NAME}" pdf-inspect input.pdf --pages 1-10\`
   - Defaults to compact \`--detail summary\` JSON (page sizes, font inventory, detected tables, major horizontal/vertical borders, and per-block text with stroke faux-bold spans). Pass \`--detail blocks\` and/or \`--output "${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}/pdf_inspect.json"\` when you need full per-block bounding boxes on large documents without flooding stdout.
   - For custom extraction (cell coordinates, colors, superscripts, embedded images, form fields), use \`import pymupdf\` directly from \`"$ANYWORK_OFFICE_PYTHON"\`; it is preinstalled and runs in milliseconds.
2. **Render visual previews**:
   - Call MCP \`${OFFICE_DOCUMENT_PREVIEW_TOOL_NAME}\` on the PDF (use \`montage: true\` first for an overview, then inspect specific pages at higher DPI).

## Converting or Producing PDFs
- **PDF -> Editable Office**: always rebuild native editable structure (tables, headers/footers, footnotes, explicit column widths, matching page geometry extracted via \`pymupdf\`) and strip illegal XML control characters before inserting text into \`python-docx\` / \`python-pptx\` / \`openpyxl\`.
- **Never** embed full-page raster PNG screenshots into a \`.docx\`, \`.pptx\`, or generated \`.pdf\` as a substitute for searchable native text unless the user explicitly asks for an image-only copy.
- **Forms & fonts**: when filling or flattening AcroForm PDFs, verify both logical fields and page \`/Widget\` annotations (remove stale widget annotations when flattening); verify CJK glyph rendering visually so font fallback/subsetting does not drop characters.

## Mandatory Pre-Delivery QA Gate
1. Call MCP \`${OFFICE_DOCUMENT_CHECK_TOOL_NAME}\` on any generated \`.docx\` / \`.pptx\` / \`.xlsx\`.
2. Call MCP \`${OFFICE_DOCUMENT_PREVIEW_TOOL_NAME}\` on the generated output: it returns rendered PNGs (and \`pdfPath\` for Office files under \`${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}\`) so you can visually inspect layout and run \`pdf-inspect\` / \`pymupdf\` checks against the source PDF without invoking raw \`soffice\`.
3. Call \`${PRESENT_FILES_TOOL_NAME}\` with the final deliverable path(s).
`;
}

export function renderBundledOfficeSkills(
  hints: BundledOfficeSkillRuntimeHints,
): ReadonlyArray<BundledOfficeSkillAsset> {
  return [
    { slug: "office-pptx", markdown: buildPptxSkill(hints) },
    { slug: "office-docx", markdown: buildDocxSkill(hints) },
    { slug: "office-xlsx", markdown: buildXlsxSkill(hints) },
    { slug: "office-pdf", markdown: buildPdfSkill(hints) },
  ];
}
