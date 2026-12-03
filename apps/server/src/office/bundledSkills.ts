import {
  OFFICE_DOCUMENT_CHECK_TOOL_NAME,
  OFFICE_DOCUMENT_PREVIEW_TOOL_NAME,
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
    ? `\`"$ANYWORK_OFFICE_PYTHON"\` (fallback path if unset: \`"${hints.pythonPath}"\`)`
    : '`"$ANYWORK_OFFICE_PYTHON"` (set up under **Settings -> Office** if not provisioned yet)';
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
Never rebuild an existing styled deck from scratch with \`python-pptx\` or \`PptxGenJS\` (doing so discards slide masters, themes, animations, and corporate branding).

1. **Inspect before editing**:
   - Extract slide order, text, and notes:
     \`"$ANYWORK_OFFICE_PYTHON" "$ANYWORK_OFFICE_SCRIPTS_DIR/${OOXML_TOOL_SCRIPT_NAME}" slide-text deck.pptx\`
   - Render a visual contact sheet via MCP \`${OFFICE_DOCUMENT_PREVIEW_TOOL_NAME}\` (set \`montage: true\`) and inspect the rendered PNG(s) before changing layout.
2. **Unpack into \`${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}\`**:
   - \`"$ANYWORK_OFFICE_PYTHON" "$ANYWORK_OFFICE_SCRIPTS_DIR/${OOXML_TOOL_SCRIPT_NAME}" unpack deck.pptx "${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}/pptx-work"\`
   - \`"$ANYWORK_OFFICE_PYTHON" "$ANYWORK_OFFICE_SCRIPTS_DIR/${OOXML_TOOL_SCRIPT_NAME}" merge-runs "${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}/pptx-work"\`
3. **Edit XML cleanly**:
   - Modify target \`ppt/slides/slideN.xml\` files directly while preserving styling (\`<a:rPr>\`, \`<a:pPr>\`, theme colors, and shape geometry).
   - To duplicate a template slide safely (updates \`[Content_Types].xml\`, \`presentation.xml\`, and \`.rels\` without aliasing \`notesSlide\`):
     \`"$ANYWORK_OFFICE_PYTHON" "$ANYWORK_OFFICE_SCRIPTS_DIR/${OOXML_TOOL_SCRIPT_NAME}" add-slide "${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}/pptx-work" slide2.xml --after slide2.xml\`
   - After deleting or reordering slides, prune orphaned parts and media:
     \`"$ANYWORK_OFFICE_PYTHON" "$ANYWORK_OFFICE_SCRIPTS_DIR/${OOXML_TOOL_SCRIPT_NAME}" clean "${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}/pptx-work"\`
4. **Validate & repack**:
   - \`"$ANYWORK_OFFICE_PYTHON" "$ANYWORK_OFFICE_SCRIPTS_DIR/${OOXML_TOOL_SCRIPT_NAME}" pack "${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}/pptx-work" output.pptx\`

### Track B: Creating a New Deck from Scratch
- Use \`python-pptx\` (preinstalled in the managed Python) or Node \`PptxGenJS\` if available in the project.
- Default to 16:9 widescreen (\`13.333in x 7.5in\`) with generous margins (\`>= 0.5in\`).
- Avoid generic "AI slop": pick a content-informed palette (60–70% dominant canvas, 1–2 accents), maintain clear typographic hierarchy (title \`>= 26pt\`, body \`>= 14pt\`), limit text density per slide, and keep shapes natively editable.

## Mandatory Pre-Delivery QA Gate
1. Call MCP \`${OFFICE_DOCUMENT_CHECK_TOOL_NAME}\` on the output \`.pptx\` to verify ZIP/XML/\`.rels\`/\`<p:sldIdLst>\` integrity.
2. Call MCP \`${OFFICE_DOCUMENT_PREVIEW_TOOL_NAME}\` (\`montage: true\`, then specific changed pages) and visually inspect the rendered PNG images for text overflow, clipping, overlapping boxes, or awkward line wraps. Fix any defects and re-render until clean.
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
Preserve styles, headers/footers, numbering, comments, and tracked changes by editing OOXML directly:

1. **Unpack & coalesce runs into \`${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}\`**:
   - \`"$ANYWORK_OFFICE_PYTHON" "$ANYWORK_OFFICE_SCRIPTS_DIR/${OOXML_TOOL_SCRIPT_NAME}" unpack report.docx "${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}/docx-work"\`
   - \`"$ANYWORK_OFFICE_PYTHON" "$ANYWORK_OFFICE_SCRIPTS_DIR/${OOXML_TOOL_SCRIPT_NAME}" merge-runs "${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}/docx-work"\`
2. **Edit \`word/document.xml\`** (or headers/footers/comments) carefully while preserving existing \`<w:rPr>\` and \`<w:pPr>\` style references.
3. **Validate & repack**:
   - \`"$ANYWORK_OFFICE_PYTHON" "$ANYWORK_OFFICE_SCRIPTS_DIR/${OOXML_TOOL_SCRIPT_NAME}" pack "${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}/docx-work" output.docx\`

### Track B: Creating a New Document from Scratch
- Use \`python-docx\` (preinstalled in the managed Python) or Node \`docx\` if already installed.
- Set explicit page dimensions (US Letter or A4 matching the user's locale), consistent heading hierarchy, explicit table column widths, clean cell padding, and readable body typography.

## Mandatory Pre-Delivery QA Gate
1. Call MCP \`${OFFICE_DOCUMENT_CHECK_TOOL_NAME}\` on the output \`.docx\` to verify XML, relationships, and content-type integrity.
2. Call MCP \`${OFFICE_DOCUMENT_PREVIEW_TOOL_NAME}\` to render pages to PNG under \`${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}\` (it also returns \`pdfPath\` for exact coordinate/pagination checks via \`pymupdf\` or \`pdf-inspect\`, so you do not need to invoke raw \`soffice\`), then visually inspect every key page for pagination breaks, clipped tables, orphan headings, or misaligned columns.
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

## Authoring Standards
- Use \`openpyxl\` (formatting, formulas, multi-sheet workbooks) and \`pandas\` (heavy data aggregation/cleaning), both preinstalled in the managed Python.
- **Never hardcode calculated results**: always write dynamic Excel formulas (\`=SUM(...)\`, \`=AVERAGE(...)\`, \`=IFERROR(...)\`, cross-sheet references).
- **Workbook structure**: put Summary / Dashboard first, followed by Assumptions / Inputs, then Model / Detail tabs.
- **Financial color-coding convention** (when creating financial or analytical models):
  - **Blue font**: hardcoded inputs / assumptions
  - **Black font**: same-sheet formulas
  - **Green font**: cross-sheet links
  - **Red font**: external workbook links
  - **Light yellow fill**: key drivers / highlighted assumptions
- Set explicit column widths with breathing room (prevent \`###\` truncation), clear number formats (\`#,##0\`, \`$#,##0\`, \`0.0%\`), freeze header panes, and configure clean print/landscape fit-to-width settings.

## Mandatory Recalculation & Visual QA Gate
Because \`openpyxl\` writes formulas without cached evaluated values, **never deliver an edited or generated workbook without auditing it**:

1. Call MCP \`${OFFICE_DOCUMENT_CHECK_TOOL_NAME}\` on the \`.xlsx\` (with \`recalculateFormulas: true\`, the default). This validates OOXML integrity, recalculates formulas through headless LibreOffice when available, and audits every sheet for \`#REF!\`, \`#DIV/0!\`, \`#VALUE!\`, \`#NAME?\`, \`#N/A\`, \`#NUM!\`, and \`#NULL!\`.
2. Fix every reported formula error and re-run \`${OFFICE_DOCUMENT_CHECK_TOOL_NAME}\` until \`valid: true\` and \`errorsFound: 0\`.
3. Call MCP \`${OFFICE_DOCUMENT_PREVIEW_TOOL_NAME}\` to render sheet pages to PNG and inspect for \`###\` truncation, text overlap, or awkward page splits.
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
   - For custom extraction (cell coordinates, colors, superscripts, embedded images), use \`import pymupdf\` directly from \`"$ANYWORK_OFFICE_PYTHON"\`; it is preinstalled and runs in milliseconds.
2. **Render visual previews**:
   - Call MCP \`${OFFICE_DOCUMENT_PREVIEW_TOOL_NAME}\` on the PDF (use \`montage: true\` first for an overview, then inspect specific pages at higher DPI).

## Converting a PDF to an Editable Office Document (Word / PowerPoint / Excel)
- Always rebuild native editable structure (Word tables, headers/footers, real footnotes, explicit column widths, matching fonts/sizes/margins extracted via \`pymupdf\`).
- **Never** embed full-page raster PNG screenshots into a \`.docx\` or \`.pptx\` as a substitute for conversion unless the user explicitly asks for an image-only copy.
- Strip illegal XML control characters before inserting extracted PDF text into \`python-docx\` / \`python-pptx\` / \`openpyxl\`.

## Mandatory Pre-Delivery QA Gate
1. Call MCP \`${OFFICE_DOCUMENT_CHECK_TOOL_NAME}\` on the generated \`.docx\` / \`.pptx\` / \`.xlsx\`.
2. Call MCP \`${OFFICE_DOCUMENT_PREVIEW_TOOL_NAME}\` on the generated output: it returns both rendered PNGs and \`pdfPath\` (the LibreOffice-converted PDF under \`${ANYWORK_SCRATCH_TMP_RELATIVE_PATH}\`), so you can inspect visual layout and run \`pdf-inspect\` / \`pymupdf\` comparisons against the source PDF without invoking raw \`soffice\`.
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
