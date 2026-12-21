import { OFFICE_RUNTIME_PYTHON_PACKAGES } from "@t3tools/contracts";

/**
 * Embedded Python helper scripts materialized into `<baseDir>/runtimes/office/scripts/`.
 * Kept inline so dev, `dist/bin.mjs`, Node SEA, and Electron share identical scripts.
 */

export const OFFICE_RUNTIME_SCRIPTS_VERSION = "1.4.0";

export { OFFICE_RUNTIME_PYTHON_PACKAGES };

export const OOXML_TOOL_SCRIPT_NAME = "ooxml_tool.py";
export const RENDER_PREVIEW_SCRIPT_NAME = "render_preview.py";

export const OOXML_TOOL_SCRIPT = `#!/usr/bin/env python3
"""AnyWork deterministic OOXML & Excel audit helper (cross-platform)."""

from __future__ import annotations

import argparse
from collections import Counter
from datetime import datetime, timezone
import json
import os
import posixpath
import random
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path
from typing import Any
import xml.etree.ElementTree as std_et

try:
    import defusedxml.ElementTree as safe_et
except ImportError:
    safe_et = std_et  # type: ignore[assignment]

try:
    from lxml import etree as lxml_etree
except ImportError:
    lxml_etree = None  # type: ignore[assignment]

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
W14_NS = "http://schemas.microsoft.com/office/word/2010/wordml"
W15_NS = "http://schemas.microsoft.com/office/word/2012/wordml"
W16CID_NS = "http://schemas.microsoft.com/office/word/2016/wordml/cid"
W16CEX_NS = "http://schemas.microsoft.com/office/word/2018/wordml/cex"
WP_NS = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
PIC_NS = "http://schemas.openxmlformats.org/drawingml/2006/picture"
A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
C_NS = "http://schemas.openxmlformats.org/drawingml/2006/chart"
P_NS = "http://schemas.openxmlformats.org/presentationml/2006/main"
R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
CT_NS = "http://schemas.openxmlformats.org/package/2006/content-types"
XL_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
XML_NS = "http://www.w3.org/XML/1998/namespace"

EXCEL_FORMULA_ERRORS = {
    "#REF!",
    "#DIV/0!",
    "#VALUE!",
    "#NAME?",
    "#N/A",
    "#NUM!",
    "#NULL!",
}

SLIDE_CONTENT_TYPE = (
    "application/vnd.openxmlformats-officedocument.presentationml.slide+xml"
)
SLIDE_REL_TYPE = (
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide"
)
NOTES_REL_TYPE = (
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide"
)
COMMENTS_REL_SPECS = (
    (
        "comments.xml",
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml",
    ),
    (
        "commentsExtended.xml",
        "http://schemas.microsoft.com/office/2011/relationships/commentsExtended",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml",
    ),
    (
        "commentsIds.xml",
        "http://schemas.microsoft.com/office/2016/09/relationships/commentsIds",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.commentsIds+xml",
    ),
    (
        "commentsExtensible.xml",
        "http://schemas.microsoft.com/office/2018/08/relationships/commentsExtensible",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtensible+xml",
    ),
)

# ECMA-376 Part 1 child-element sequences for WordprocessingML containers.
# CT_ParaRPr puts ins/del/moveFrom/moveTo before EG_RPrBase; regular CT_RPr never uses them.
DOCX_ELEMENT_ORDERS: dict[str, tuple[str, ...]] = {
    "rPr": (
        "ins", "del", "moveFrom", "moveTo",
        "rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps",
        "strike", "dstrike", "outline", "shadow", "emboss", "imprint",
        "noProof", "snapToGrid", "vanish", "webHidden", "color", "spacing",
        "w", "kern", "position", "sz", "szCs", "highlight", "u", "effect",
        "bdr", "shd", "fitText", "vertAlign", "rtl", "cs", "em", "lang",
        "eastAsianLayout", "specVanish", "oMath", "rPrChange",
    ),
    "pPr": (
        "pStyle", "keepNext", "keepLines", "pageBreakBefore", "framePr",
        "widowControl", "numPr", "suppressLineNumbers", "pBdr", "shd",
        "tabs", "suppressAutoHyphens", "kinsoku", "wordWrap",
        "overflowPunct", "topLinePunct", "autoSpaceDE", "autoSpaceDN",
        "bidi", "adjustRightInd", "snapToGrid", "spacing", "ind",
        "contextualSpacing", "mirrorIndents", "suppressOverlap", "jc",
        "textDirection", "textAlignment", "textboxTightWrap",
        "outlineLvl", "divId", "cnfStyle", "rPr", "sectPr", "pPrChange",
    ),
    "sectPr": (
        "headerReference", "footerReference", "footnotePr", "endnotePr",
        "type", "pgSz", "pgMar", "paperSrc", "pgBorders", "lnNumType",
        "pgNumType", "cols", "formProt", "vAlign", "noEndnote", "titlePg",
        "textDirection", "bidi", "rtlGutter", "docGrid", "printerSettings",
        "sectPrChange",
    ),
    "tcPr": (
        "cnfStyle", "tcW", "gridSpan", "hMerge", "vMerge", "tcBorders",
        "shd", "noWrap", "tcMar", "textDirection", "tcFitText", "vAlign",
        "hideMark", "headers", "cellIns", "cellDel", "cellMerge", "tcPrChange",
    ),
    "tblPr": (
        "tblStyle", "tblpPr", "tblOverlap", "bidiVisual", "tblStyleRowBandSize",
        "tblStyleColBandSize", "tblW", "jc", "tblCellSpacing", "tblInd",
        "tblBorders", "shd", "tblLayout", "tblCellMar", "tblLook", "tblCaption",
        "tblDescription", "tblPrChange",
    ),
    "tblBorders": ("top", "left", "start", "bottom", "right", "end", "insideH", "insideV", "tl2br", "tr2bl"),
    "tcBorders": ("top", "left", "start", "bottom", "right", "end", "insideH", "insideV", "tl2br", "tr2bl"),
    "pBdr": ("top", "left", "bottom", "right", "between", "bar"),
    "tcMar": ("top", "left", "start", "bottom", "right", "end"),
    "tblCellMar": ("top", "left", "start", "bottom", "right", "end"),
    "lvl": (
        "start", "numFmt", "lvlRestart", "pStyle", "isLgl", "suff",
        "lvlText", "lvlPicBulletId", "legacy", "lvlJc", "pPr", "rPr",
    ),
    "numbering": ("numPicBullet", "abstractNum", "num", "numIdMacAtCleanup"),
}

DOCX_SETTINGS_ORDER: tuple[str, ...] = (
    "writeProtection", "view", "zoom", "removePersonalInformation",
    "removeDateAndTime", "doNotDisplayPageBoundaries", "displayBackgroundShape",
    "printPostScriptOverText", "printFractionalCharacterWidth",
    "printFormsData", "embedTrueTypeFonts", "embedSystemFonts",
    "saveSubsetFonts", "saveFormsData", "mirrorMargins", "alignBordersAndEdges",
    "bordersDoNotSurroundHeader", "bordersDoNotSurroundFooter",
    "gutterAtTop", "hideSpellingErrors", "hideGrammaticalErrors",
    "activeWritingStyle", "proofState", "formsDesign", "attachedTemplate",
    "linkStyles", "stylePaneFormatFilter", "stylePaneSortMethod",
    "documentType", "mailMerge", "revisionView", "trackRevisions",
    "doNotTrackMoves", "doNotTrackFormatting", "documentProtection",
    "autoFormatOverride", "styleLockTheme", "styleLockQFSet",
    "defaultTabStop", "autoHyphenation", "consecutiveHyphenLimit",
    "hyphenationZone", "doNotHyphenateCaps", "showEnvelope", "summaryLength",
    "clickAndTypeStyle", "defaultTableStyle", "evenAndOddHeaders",
    "bookFoldRevPrinting", "bookFoldPrinting", "bookFoldPrintingSheets",
    "drawingGridHorizontalSpacing", "drawingGridVerticalSpacing",
    "displayHorizontalDrawingGridEvery", "displayVerticalDrawingGridEvery",
    "doNotUseMarginsForDrawingGridOrigin", "drawingGridHorizontalOrigin",
    "drawingGridVerticalOrigin", "doNotShadeFormData", "noPunctuationKerning",
    "characterSpacingControl", "printTwoOnOne", "strictFirstAndLastChars",
    "noLineBreaksAfter", "noLineBreaksBefore", "savePreviewPicture",
    "doNotValidateAgainstSchema", "saveInvalidXml", "ignoreMixedContent",
    "alwaysShowPlaceholderText", "doNotDemarcateInvalidXml", "saveXmlDataOnly",
    "useXSLTWhenSaving", "saveThroughXslt", "showXMLTags",
    "alwaysMergeEmptyNamespace", "updateFields", "hdrShapeDefaults",
    "footnotePr", "endnotePr", "compat", "docVars", "rsids", "mathPr",
    "attachedSchema", "themeFontLang", "clrSchemeMapping",
    "doNotIncludeSubdocsInStats", "doNotAutoCompressPictures",
    "forceUpgrade", "captions", "readModeInkLockDown", "smartTagType",
    "schemaLibrary", "shapeDefaults", "doNotEmbedSmartTags",
    "decimalSymbol", "listSeparator",
)

XLSX_UNSUPPORTED_FUNCTIONS = (
    "XLOOKUP", "XMATCH", "FILTER", "UNIQUE", "SORT", "SORTBY",
    "SEQUENCE", "RANDARRAY", "LET", "LAMBDA", "TEXTSPLIT",
    "VSTACK", "HSTACK", "TAKE", "DROP", "ARRAYFORMULA", "QUERY", "IMPORTRANGE",
)
XLSX_XLFN_REQUIRED_FUNCTIONS = ("TEXTJOIN", "CONCAT", "IFS", "SWITCH", "MAXIFS", "MINIFS")
XLSX_AGGREGATE_FUNCTIONS = (
    "SUM", "AVERAGE", "MIN", "MAX", "MEDIAN", "STDEV", "STDEVP",
    "STDEV.S", "STDEV.P", "VAR", "VAR.S", "VAR.P",
)
XLSX_UNSUPPORTED_FUNC_RE = re.compile(
    r"(?<![A-Z0-9_.])(?:_XLFN\\.)?(" + "|".join(XLSX_UNSUPPORTED_FUNCTIONS) + r")\\s*\\(",
    re.IGNORECASE,
)
XLSX_BARE_XLFN_FUNC_RE = re.compile(
    r"(?<![A-Z0-9_.])(" + "|".join(XLSX_XLFN_REQUIRED_FUNCTIONS) + r")\\s*\\(",
    re.IGNORECASE,
)
XLSX_IMPLICIT_ARRAY_RE = re.compile(
    r"(?:MATCH\\s*\\(\\s*(?:TRUE|FALSE)(?:\\s*\\(\\s*\\))?\\s*,[^)]*\\$?[A-Z]+\\$?\\d+:\\$?[A-Z]+\\$?\\d+\\s*[=<>!]"
    r"|MATCH\\s*\\(\\s*1\\s*,\\s*\\([^)]*\\$?[A-Z]+\\$?\\d+:\\$?[A-Z]+\\$?\\d+\\s*[=<>!])",
    re.IGNORECASE,
)

for _prefix, _uri in (
    ("w", W_NS),
    ("w14", W14_NS),
    ("w15", W15_NS),
    ("w16cid", W16CID_NS),
    ("w16cex", W16CEX_NS),
    ("wp", WP_NS),
    ("pic", PIC_NS),
    ("a", A_NS),
    ("c", C_NS),
    ("p", P_NS),
    ("r", R_NS),
):
    std_et.register_namespace(_prefix, _uri)
XLSX_AGG_RANGE_RE = re.compile(
    r"(?<![A-Z0-9_.])(" + "|".join(re.escape(f) for f in XLSX_AGGREGATE_FUNCTIONS) + r")\\s*\\("
    r"\\s*(?:(?:'[^']+'|[A-Za-z0-9_.]+)!)?\\$?([A-Z]{1,3})\\$?(\\d+):\\$?([A-Z]{1,3})\\$?(\\d+)\\s*\\)",
    re.IGNORECASE,
)
XLSX_CELL_COORD_RE = re.compile(r"^([A-Z]{1,3})(\\d+)$")
XLSX_REF_NORM_RE = re.compile(r"(?<![A-Za-z0-9_])(\\$?[A-Z]{1,3})\\$?\\d+(?![A-Za-z0-9_(])")


def emit_json(payload: dict[str, Any]) -> None:
    print(json.dumps(payload, ensure_ascii=False, indent=2))


def is_xml_part(name: str) -> bool:
    lower = name.lower()
    return lower.endswith(".xml") or lower.endswith(".rels")


def safe_resolve_child(root: Path, rel_posix: str) -> Path:
    parts = [p for p in rel_posix.replace("\\\\", "/").split("/") if p not in ("", ".")]
    if any(p == ".." for p in parts) or rel_posix.startswith("/") or re.match(r"^[a-zA-Z]:", rel_posix):
        raise ValueError(f"Unsafe archive entry path: {rel_posix!r}")
    target = (root / Path(*parts)).resolve() if parts else root.resolve()
    root_real = root.resolve()
    try:
        target.relative_to(root_real)
    except ValueError as exc:
        raise ValueError(f"Archive entry escapes output directory: {rel_posix!r}") from exc
    return target


def pretty_print_xml_bytes(raw: bytes) -> bytes:
    if lxml_etree is not None:
        parser = lxml_etree.XMLParser(remove_blank_text=False, resolve_entities=False, no_network=True)
        root = lxml_etree.fromstring(raw, parser=parser)
        return lxml_etree.tostring(root, xml_declaration=True, encoding="UTF-8", pretty_print=True)
    # Fallback without lxml: verify well-formedness and preserve raw bytes to avoid mangling prefixes.
    safe_et.fromstring(raw)
    return raw


def cmd_unpack(args: argparse.Namespace) -> int:
    input_path = Path(args.input).resolve()
    output_dir = Path(args.output_dir).resolve()
    if not input_path.is_file():
        raise FileNotFoundError(f"Input archive not found: {input_path}")
    if output_dir.exists():
        shutil.rmtree(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)

    files_extracted = 0
    xml_pretty = 0
    with zipfile.ZipFile(input_path, "r") as zf:
        for info in zf.infolist():
            if info.is_dir():
                continue
            dest = safe_resolve_child(output_dir, info.filename)
            dest.parent.mkdir(parents=True, exist_ok=True)
            data = zf.read(info.filename)
            if is_xml_part(info.filename) and not args.no_pretty:
                try:
                    data = pretty_print_xml_bytes(data)
                    xml_pretty += 1
                except Exception:
                    pass
            dest.write_bytes(data)
            files_extracted += 1

    emit_json(
        {
            "input": str(input_path),
            "outputDir": str(output_dir),
            "filesExtracted": files_extracted,
            "xmlPrettyPrinted": xml_pretty,
        }
    )
    return 0


def canonical_xml(el: Any | None) -> bytes:
    if el is None:
        return b""
    if lxml_etree is not None:
        return lxml_etree.tostring(el, method="c14n")
    return std_et.tostring(el, encoding="utf-8")


def merge_runs_in_tree(root: Any, ns: str) -> int:
    run_tag = f"{{{ns}}}r"
    rpr_tag = f"{{{ns}}}rPr"
    text_tag = f"{{{ns}}}t"
    merged = 0

    def is_pure_text_run(el: Any) -> tuple[bool, Any | None, Any | None]:
        if el.tag != run_tag:
            return False, None, None
        rpr = None
        text_el = None
        for child in el:
            if child.tag == rpr_tag and rpr is None:
                rpr = child
            elif child.tag == text_tag and text_el is None:
                text_el = child
            else:
                return False, None, None
        if text_el is None:
            return False, None, None
        return True, rpr, text_el

    for parent in root.iter():
        children = list(parent)
        i = 0
        while i < len(children) - 1:
            ok1, rpr1, t1 = is_pure_text_run(children[i])
            if not ok1 or t1 is None:
                i += 1
                continue
            sig1 = canonical_xml(rpr1)
            j = i + 1
            while j < len(children):
                ok2, rpr2, t2 = is_pure_text_run(children[j])
                if not ok2 or t2 is None or canonical_xml(rpr2) != sig1:
                    break
                combined = (t1.text or "") + (t2.text or "")
                t1.text = combined
                if combined.startswith(" ") or combined.endswith(" ") or "  " in combined:
                    t1.set(f"{{{XML_NS}}}space", "preserve")
                parent.remove(children[j])
                merged += 1
                j += 1
            i = j
    return merged


def cmd_merge_runs(args: argparse.Namespace) -> int:
    unpacked_dir = Path(args.unpacked_dir).resolve()
    if not unpacked_dir.is_dir():
        raise FileNotFoundError(f"Unpacked directory not found: {unpacked_dir}")

    targets: list[tuple[Path, str]] = []
    word_dir = unpacked_dir / "word"
    if word_dir.is_dir():
        for xml_file in sorted(word_dir.glob("*.xml")):
            targets.append((xml_file, W_NS))
    for sub in ("ppt/slides", "ppt/notesSlides"):
        sub_dir = unpacked_dir / sub
        if sub_dir.is_dir():
            for xml_file in sorted(sub_dir.glob("*.xml")):
                targets.append((xml_file, A_NS))

    files_modified = 0
    total_merged = 0
    for xml_file, ns in targets:
        raw = xml_file.read_bytes()
        if lxml_etree is not None:
            parser = lxml_etree.XMLParser(remove_blank_text=False, resolve_entities=False, no_network=True)
            root = lxml_etree.fromstring(raw, parser=parser)
            count = merge_runs_in_tree(root, ns)
            if count > 0:
                xml_file.write_bytes(
                    lxml_etree.tostring(root, xml_declaration=True, encoding="UTF-8", pretty_print=True)
                )
                files_modified += 1
                total_merged += count
        else:
            root = safe_et.fromstring(raw)
            count = merge_runs_in_tree(root, ns)
            if count > 0:
                xml_file.write_bytes(std_et.tostring(root, encoding="utf-8", xml_declaration=True))
                files_modified += 1
                total_merged += count

    emit_json({"unpackedDir": str(unpacked_dir), "filesModified": files_modified, "runsMerged": total_merged})
    return 0


def parse_xml_file(path: Path) -> Any:
    raw = path.read_bytes()
    if lxml_etree is not None:
        parser = lxml_etree.XMLParser(remove_blank_text=False, resolve_entities=False, no_network=True)
        return lxml_etree.fromstring(raw, parser=parser)
    return safe_et.fromstring(raw)


def write_xml_file(path: Path, root: Any) -> None:
    if lxml_etree is not None:
        path.write_bytes(
            lxml_etree.tostring(root, xml_declaration=True, encoding="UTF-8", pretty_print=True)
        )
    else:
        path.write_bytes(std_et.tostring(root, encoding="utf-8", xml_declaration=True))


def normalize_slide_filename(raw: str) -> str:
    name = raw.replace("\\\\", "/").strip()
    if name.startswith("ppt/slides/"):
        name = name[len("ppt/slides/") :]
    if not re.match(r"^slide[0-9]+\\.xml$", name):
        raise ValueError(f"Expected a slide filename like 'slide2.xml', got {raw!r}")
    return name


def cmd_add_slide(args: argparse.Namespace) -> int:
    unpacked_dir = Path(args.unpacked_dir).resolve()
    slides_dir = unpacked_dir / "ppt" / "slides"
    slides_rels_dir = slides_dir / "_rels"
    pres_xml_path = unpacked_dir / "ppt" / "presentation.xml"
    pres_rels_path = unpacked_dir / "ppt" / "_rels" / "presentation.xml.rels"
    ct_path = unpacked_dir / "[Content_Types].xml"

    source_name = normalize_slide_filename(args.source_slide)
    source_path = slides_dir / source_name
    if not source_path.is_file():
        raise FileNotFoundError(f"Source slide not found: {source_path}")

    existing_nums = []
    for p in slides_dir.glob("slide*.xml"):
        m = re.match(r"^slide([0-9]+)\\.xml$", p.name)
        if m:
            existing_nums.append(int(m.group(1)))
    next_num = (max(existing_nums) if existing_nums else 0) + 1
    new_name = f"slide{next_num}.xml"
    new_slide_path = slides_dir / new_name
    shutil.copy2(source_path, new_slide_path)

    # Copy slide .rels while removing notesSlide references so two slides never alias the same notes part.
    source_rels = slides_rels_dir / f"{source_name}.rels"
    if source_rels.is_file():
        slides_rels_dir.mkdir(parents=True, exist_ok=True)
        rels_root = parse_xml_file(source_rels)
        for rel in list(rels_root):
            if rel.attrib.get("Type") == NOTES_REL_TYPE:
                rels_root.remove(rel)
        write_xml_file(slides_rels_dir / f"{new_name}.rels", rels_root)

    # Register relationship in ppt/_rels/presentation.xml.rels
    pres_rels_root = parse_xml_file(pres_rels_path)
    used_rids = set()
    target_to_rid: dict[str, str] = {}
    for rel in pres_rels_root:
        rid = rel.attrib.get("Id", "")
        if rid:
            used_rids.add(rid)
        target = rel.attrib.get("Target", "").replace("\\\\", "/")
        if target:
            target_to_rid[target] = rid
    rid_num = 1
    while f"rId{rid_num}" in used_rids:
        rid_num += 1
    new_rid = f"rId{rid_num}"
    new_rel = (
        lxml_etree.Element(f"{{{REL_NS}}}Relationship")
        if lxml_etree is not None
        else std_et.Element(f"{{{REL_NS}}}Relationship")
    )
    new_rel.set("Id", new_rid)
    new_rel.set("Type", SLIDE_REL_TYPE)
    new_rel.set("Target", f"slides/{new_name}")
    pres_rels_root.append(new_rel)
    write_xml_file(pres_rels_path, pres_rels_root)

    # Register slide in ppt/presentation.xml <p:sldIdLst>
    pres_root = parse_xml_file(pres_xml_path)
    sld_id_lst = pres_root.find(f"{{{P_NS}}}sldIdLst")
    if sld_id_lst is None:
        sld_id_lst = (
            lxml_etree.SubElement(pres_root, f"{{{P_NS}}}sldIdLst")
            if lxml_etree is not None
            else std_et.SubElement(pres_root, f"{{{P_NS}}}sldIdLst")
        )
    existing_ids = [
        int(el.attrib["id"])
        for el in sld_id_lst
        if el.attrib.get("id", "").isdigit()
    ]
    new_slide_id = max(existing_ids + [255]) + 1
    new_sld_el = (
        lxml_etree.Element(f"{{{P_NS}}}sldId")
        if lxml_etree is not None
        else std_et.Element(f"{{{P_NS}}}sldId")
    )
    new_sld_el.set("id", str(new_slide_id))
    new_sld_el.set(f"{{{R_NS}}}id", new_rid)

    insert_idx = len(list(sld_id_lst))
    if args.after:
        after_name = normalize_slide_filename(args.after)
        after_rid = target_to_rid.get(f"slides/{after_name}") or target_to_rid.get(
            f"/ppt/slides/{after_name}"
        )
        if after_rid:
            for idx, el in enumerate(list(sld_id_lst)):
                if el.attrib.get(f"{{{R_NS}}}id") == after_rid:
                    insert_idx = idx + 1
                    break
    sld_id_lst.insert(insert_idx, new_sld_el)
    write_xml_file(pres_xml_path, pres_root)

    # Register Override in [Content_Types].xml
    ct_root = parse_xml_file(ct_path)
    part_name = f"/ppt/slides/{new_name}"
    if not any(el.attrib.get("PartName") == part_name for el in ct_root):
        override = (
            lxml_etree.Element(f"{{{CT_NS}}}Override")
            if lxml_etree is not None
            else std_et.Element(f"{{{CT_NS}}}Override")
        )
        override.set("PartName", part_name)
        override.set("ContentType", SLIDE_CONTENT_TYPE)
        ct_root.append(override)
        write_xml_file(ct_path, ct_root)

    emit_json(
        {
            "newSlide": f"ppt/slides/{new_name}",
            "slideNumber": next_num,
            "rId": new_rid,
            "slideId": new_slide_id,
        }
    )
    return 0


def resolve_rel_target(rels_part_posix: str, target: str) -> str | None:
    if not target or target.startswith("#") or re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*:", target):
        return None
    clean_target = target.split("#", 1)[0]
    if not clean_target:
        return None
    if clean_target.startswith("/"):
        return posixpath.normpath(clean_target.lstrip("/"))
    # rels_part_posix is e.g. "_rels/.rels" or "ppt/slides/_rels/slide1.xml.rels"
    rels_dir = posixpath.dirname(rels_part_posix)
    owner_dir = posixpath.dirname(rels_dir) if rels_dir.endswith("_rels") else rels_dir
    joined = posixpath.normpath(posixpath.join(owner_dir, clean_target))
    if joined.startswith("../") or joined == "..":
        return joined
    return joined


def cmd_clean(args: argparse.Namespace) -> int:
    unpacked_dir = Path(args.unpacked_dir).resolve()
    removed_files: list[str] = []
    removed_overrides: list[str] = []

    pres_xml_path = unpacked_dir / "ppt" / "presentation.xml"
    pres_rels_path = unpacked_dir / "ppt" / "_rels" / "presentation.xml.rels"
    if pres_xml_path.is_file() and pres_rels_path.is_file():
        pres_root = parse_xml_file(pres_xml_path)
        pres_rels_root = parse_xml_file(pres_rels_path)
        active_rids = {
            el.attrib.get(f"{{{R_NS}}}id", "")
            for el in pres_root.findall(f".//{{{P_NS}}}sldId")
        }
        active_slides: set[str] = set()
        rels_changed = False
        for rel in list(pres_rels_root):
            if rel.attrib.get("Type") == SLIDE_REL_TYPE:
                rid = rel.attrib.get("Id", "")
                resolved = resolve_rel_target(
                    "ppt/_rels/presentation.xml.rels", rel.attrib.get("Target", "")
                )
                if rid in active_rids and resolved:
                    active_slides.add(resolved)
                else:
                    pres_rels_root.remove(rel)
                    rels_changed = True
        if rels_changed:
            write_xml_file(pres_rels_path, pres_rels_root)

        slides_dir = unpacked_dir / "ppt" / "slides"
        if slides_dir.is_dir():
            for slide_file in sorted(slides_dir.glob("slide*.xml")):
                rel_posix = f"ppt/slides/{slide_file.name}"
                if rel_posix not in active_slides:
                    slide_file.unlink()
                    removed_files.append(rel_posix)
                    rels_file = slides_dir / "_rels" / f"{slide_file.name}.rels"
                    if rels_file.is_file():
                        rels_file.unlink()
                        removed_files.append(f"ppt/slides/_rels/{slide_file.name}.rels")

    # Prune unreferenced media across ppt/media or word/media.
    referenced_targets: set[str] = set()
    for rels_file in unpacked_dir.rglob("*.rels"):
        rel_posix = rels_file.relative_to(unpacked_dir).as_posix()
        try:
            rels_root = parse_xml_file(rels_file)
        except Exception:
            continue
        for rel in rels_root:
            if rel.attrib.get("TargetMode", "").lower() == "external":
                continue
            resolved = resolve_rel_target(rel_posix, rel.attrib.get("Target", ""))
            if resolved:
                referenced_targets.add(resolved)

    for media_rel in ("ppt/media", "word/media"):
        media_dir = unpacked_dir / media_rel
        if media_dir.is_dir():
            for media_file in sorted(media_dir.iterdir()):
                if not media_file.is_file():
                    continue
                part_posix = media_file.relative_to(unpacked_dir).as_posix()
                if part_posix not in referenced_targets:
                    media_file.unlink()
                    removed_files.append(part_posix)

    # Prune stale [Content_Types].xml overrides for deleted parts.
    ct_path = unpacked_dir / "[Content_Types].xml"
    if ct_path.is_file():
        ct_root = parse_xml_file(ct_path)
        ct_changed = False
        for el in list(ct_root):
            if el.tag == f"{{{CT_NS}}}Override":
                part_name = el.attrib.get("PartName", "")
                if part_name:
                    candidate = unpacked_dir / part_name.lstrip("/")
                    if not candidate.exists():
                        ct_root.remove(el)
                        removed_overrides.append(part_name)
                        ct_changed = True
        if ct_changed:
            write_xml_file(ct_path, ct_root)

    emit_json(
        {
            "unpackedDir": str(unpacked_dir),
            "removedFiles": removed_files,
            "removedContentTypeOverrides": removed_overrides,
        }
    )
    return 0


def split_tag(tag: Any) -> tuple[str, str]:
    if not isinstance(tag, str):
        return "", ""
    if tag.startswith("{"):
        end = tag.find("}")
        if end > 0:
            return tag[1:end], tag[end + 1 :]
    return "", tag


def get_image_dimensions(data: bytes) -> tuple[int | None, int | None]:
    """Read pixel width/height from PNG or JPEG binary headers without external dependencies."""
    try:
        if len(data) >= 24 and data[:8] == b"\\x89PNG\\r\\n\\x1a\\n":
            w_px, h_px = struct.unpack(">II", data[16:24])
            return (w_px, h_px) if w_px > 0 and h_px > 0 else (None, None)
        if len(data) >= 4 and data[:2] == b"\\xff\\xd8":
            i = 2
            n = len(data)
            while i + 3 < n:
                if data[i] != 0xFF:
                    i += 1
                    continue
                while i < n and data[i] == 0xFF:
                    i += 1
                if i >= n:
                    break
                marker = data[i]
                i += 1
                if marker in (0xD8, 0xD9, 0x01) or 0xD0 <= marker <= 0xD7:
                    if marker == 0xD9:
                        break
                    continue
                if i + 2 > n:
                    break
                seg_len = struct.unpack(">H", data[i : i + 2])[0]
                if seg_len < 2 or i + seg_len > n:
                    break
                if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                    if seg_len >= 7:
                        h_px, w_px = struct.unpack(">HH", data[i + 3 : i + 7])
                        return (w_px, h_px) if w_px > 0 and h_px > 0 else (None, None)
                    break
                i += seg_len
    except Exception:
        pass
    return None, None


def compute_cropped_aspect_ratio(
    actual_w: int, actual_h: int, blip_fill: Any | None
) -> float | None:
    eff_w = float(actual_w)
    eff_h = float(actual_h)
    if blip_fill is not None:
        src_rect = blip_fill.find(f"{{{A_NS}}}srcRect")
        if src_rect is not None:
            try:
                l_pct = int(src_rect.attrib.get("l", "0") or "0") / 100000.0
                r_pct = int(src_rect.attrib.get("r", "0") or "0") / 100000.0
                t_pct = int(src_rect.attrib.get("t", "0") or "0") / 100000.0
                b_pct = int(src_rect.attrib.get("b", "0") or "0") / 100000.0
                w_scale = 1.0 - l_pct - r_pct
                h_scale = 1.0 - t_pct - b_pct
                if w_scale <= 0.05 or h_scale <= 0.05:
                    return None
                eff_w *= w_scale
                eff_h *= h_scale
            except ValueError:
                pass
    return eff_w / eff_h if eff_h > 0 else None


def check_docx_element_order(
    root: Any, part_name: str
) -> tuple[list[str], list[str]]:
    order_errors: list[str] = []
    order_warnings: list[str] = []
    seen_errors: set[str] = set()
    seen_warnings: set[str] = set()
    is_settings = part_name == "word/settings.xml"

    def record(bucket: list[str], seen: set[str], msg: str) -> None:
        if msg not in seen and len(bucket) < 25:
            seen.add(msg)
            bucket.append(msg)

    for el in root.iter():
        ns, local = split_tag(el.tag)
        if ns != W_NS:
            continue

        if local == "body":
            direct = [child for child in el if isinstance(child.tag, str)]
            sect_indices = [
                idx for idx, ch in enumerate(direct) if split_tag(ch.tag) == (W_NS, "sectPr")
            ]
            if sect_indices and sect_indices[-1] != len(direct) - 1:
                record(
                    order_errors,
                    seen_errors,
                    f"{part_name}: <w:sectPr> must be the last child of <w:body> (run 'ooxml_tool.py fix-order' to normalize).",
                )
            continue

        if local == "tbl":
            seen_tr = False
            seen_grid = False
            for ch in el:
                c_ns, c_local = split_tag(ch.tag)
                if c_ns != W_NS:
                    continue
                if c_local == "tblPr" and (seen_grid or seen_tr):
                    record(
                        order_errors,
                        seen_errors,
                        f"{part_name}: <w:tblPr> appears after <w:tblGrid> or <w:tr> inside <w:tbl> (run 'ooxml_tool.py fix-order' to normalize).",
                    )
                elif c_local == "tblGrid":
                    seen_grid = True
                    if seen_tr:
                        record(
                            order_errors,
                            seen_errors,
                            f"{part_name}: <w:tblGrid> appears after <w:tr> inside <w:tbl> (run 'ooxml_tool.py fix-order' to normalize).",
                        )
                elif c_local == "tr":
                    seen_tr = True
            continue

        if local == "tr":
            seen_tc = False
            seen_trpr = False
            for ch in el:
                c_ns, c_local = split_tag(ch.tag)
                if c_ns != W_NS:
                    continue
                if c_local == "tblPrEx" and (seen_trpr or seen_tc):
                    record(
                        order_errors,
                        seen_errors,
                        f"{part_name}: <w:tblPrEx> appears after <w:trPr> or <w:tc> inside <w:tr> (run 'ooxml_tool.py fix-order' to normalize).",
                    )
                elif c_local == "trPr":
                    seen_trpr = True
                    if seen_tc:
                        record(
                            order_errors,
                            seen_errors,
                            f"{part_name}: <w:trPr> appears after <w:tc> inside <w:tr> (run 'ooxml_tool.py fix-order' to normalize).",
                        )
                elif c_local == "tc":
                    seen_tc = True
            continue

        if is_settings and local == "settings":
            order_seq = DOCX_SETTINGS_ORDER
            target_bucket, target_seen = order_warnings, seen_warnings
        elif local in DOCX_ELEMENT_ORDERS:
            order_seq = DOCX_ELEMENT_ORDERS[local]
            target_bucket, target_seen = order_errors, seen_errors
        else:
            continue

        rank = {name: idx for idx, name in enumerate(order_seq)}
        prev_rank = -1
        prev_name = ""
        for ch in el:
            c_ns, c_local = split_tag(ch.tag)
            if c_ns != W_NS or c_local not in rank:
                continue
            cur_rank = rank[c_local]
            if cur_rank < prev_rank:
                record(
                    target_bucket,
                    target_seen,
                    f"{part_name}: <w:{c_local}> appears after <w:{prev_name}> inside <w:{local}> (out of ECMA-376 order; run 'ooxml_tool.py fix-order' to normalize).",
                )
            else:
                prev_rank = cur_rank
                prev_name = c_local

    return order_errors, order_warnings


def find_top_level_docx_tables(body: Any) -> list[Any]:
    """Return top-level <w:tbl> elements under body (skipping nested tables inside cells)."""
    result: list[Any] = []

    def walk(node: Any) -> None:
        for child in node:
            ns, local = split_tag(child.tag)
            if ns == W_NS and local == "tbl":
                result.append(child)
                continue
            if ns == W_NS and local in ("sdt", "sdtContent", "customXml", "ins", "del"):
                walk(child)

    walk(body)
    return result


def check_docx_rules(
    parsed_xml: dict[str, Any], parts: dict[str, bytes]
) -> tuple[list[str], list[str], list[str]]:
    """Run DOCX structural, element-order, table, image, comment, and margin checks.

    Returns (structural_errors, order_errors, warnings).
    """
    structural_errors: list[str] = []
    order_errors: list[str] = []
    warnings: list[str] = []

    for part_name, root in sorted(parsed_xml.items()):
        if not part_name.startswith("word/") or not part_name.endswith(".xml"):
            continue
        p_errs, p_warns = check_docx_element_order(root, part_name)
        order_errors.extend(p_errs)
        warnings.extend(p_warns)

    doc_root = parsed_xml.get("word/document.xml")
    if doc_root is not None:
        body = doc_root.find(f"{{{W_NS}}}body")
        if body is not None:
            # 1. Table tblGrid existence & gridCol/tcW consistency.
            all_tables = doc_root.findall(f".//{{{W_NS}}}tbl")
            for tbl_idx, tbl in enumerate(all_tables, 1):
                if tbl.find(f"{{{W_NS}}}tblGrid") is None:
                    structural_errors.append(
                        f"word/document.xml: TABLE[{tbl_idx}] is missing required <w:tblGrid>."
                    )

            top_tables = find_top_level_docx_tables(body)
            width_mismatches = 0
            for tbl_idx, tbl in enumerate(top_tables, 1):
                tbl_grid = tbl.find(f"{{{W_NS}}}tblGrid")
                if tbl_grid is None:
                    continue
                grid_widths: list[int] = []
                valid_grid = True
                for gc in tbl_grid.findall(f"{{{W_NS}}}gridCol"):
                    w_val = gc.attrib.get(f"{{{W_NS}}}w")
                    if w_val is None:
                        valid_grid = False
                        break
                    try:
                        grid_widths.append(int(w_val))
                    except ValueError:
                        valid_grid = False
                        break
                if not valid_grid or not grid_widths:
                    continue

                for row_idx, row in enumerate(tbl.findall(f"{{{W_NS}}}tr"), 1):
                    col_idx = 0
                    for cell in row.findall(f"{{{W_NS}}}tc"):
                        if col_idx >= len(grid_widths):
                            break
                        tc_pr = cell.find(f"{{{W_NS}}}tcPr")
                        span = 1
                        if tc_pr is not None:
                            gs = tc_pr.find(f"{{{W_NS}}}gridSpan")
                            if gs is not None:
                                try:
                                    span = max(1, int(gs.attrib.get(f"{{{W_NS}}}val", "1")))
                                except ValueError:
                                    span = 1
                        if tc_pr is not None and col_idx + span <= len(grid_widths):
                            tc_w = tc_pr.find(f"{{{W_NS}}}tcW")
                            if tc_w is not None:
                                tc_type = tc_w.attrib.get(f"{{{W_NS}}}type")
                                raw_w = tc_w.attrib.get(f"{{{W_NS}}}w")
                                if (tc_type is None or tc_type in ("", "dxa")) and raw_w is not None:
                                    try:
                                        tc_w_int = int(raw_w)
                                        expected = sum(grid_widths[col_idx : col_idx + span])
                                        if expected > 0 and abs(tc_w_int - expected) > expected * 0.05:
                                            width_mismatches += 1
                                            if width_mismatches <= 5:
                                                warnings.append(
                                                    f"word/document.xml: TABLE[{tbl_idx}] row {row_idx} col {col_idx + 1} tcW={tc_w_int} differs from gridCol sum={expected} (run 'ooxml_tool.py fix-order' to align)."
                                                )
                                    except ValueError:
                                        pass
                        col_idx += span
            if width_mismatches > 5:
                warnings.append(
                    f"word/document.xml: ... and {width_mismatches - 5} more table tcW/gridCol width mismatch(es)."
                )

            # 2. Section margins check on multi-section documents.
            sections: list[tuple[str, Any]] = []
            for para in body.findall(f".//{{{W_NS}}}p"):
                p_pr = para.find(f"{{{W_NS}}}pPr")
                if p_pr is not None:
                    sect_pr = p_pr.find(f"{{{W_NS}}}sectPr")
                    if sect_pr is not None:
                        sections.append(("inline", sect_pr))
            final_sect = body.find(f"{{{W_NS}}}sectPr")
            if final_sect is not None:
                sections.append(("final", final_sect))
            if len(sections) >= 2:
                for idx, (sect_type, sect_pr) in enumerate(sections):
                    pg_mar = sect_pr.find(f"{{{W_NS}}}pgMar")
                    if pg_mar is None:
                        continue
                    try:
                        vals = [
                            abs(int(pg_mar.attrib.get(f"{{{W_NS}}}{side}", "1440")))
                            for side in ("top", "bottom", "left", "right")
                        ]
                    except ValueError:
                        continue
                    if all(v < 360 for v in vals):
                        is_first = idx == 0
                        is_last = idx == len(sections) - 1 and sect_type == "final"
                        if not is_first and not is_last:
                            warnings.append(
                                f"word/document.xml: section[{idx + 1}] has near-zero margins (top={vals[0]}, left={vals[2]} twips); body content may touch page edges."
                            )

    # 3. Embedded image aspect-ratio check across document/headers/footers.
    for part_name, root in sorted(parsed_xml.items()):
        if not part_name.startswith("word/") or not part_name.endswith(".xml"):
            continue
        base_name = posixpath.basename(part_name)
        rels_part = f"word/_rels/{base_name}.rels"
        rels_root = parsed_xml.get(rels_part)
        if rels_root is None:
            continue
        rid_map: dict[str, str] = {}
        for rel in rels_root:
            if not rel.tag.endswith("Relationship"):
                continue
            if rel.attrib.get("TargetMode", "").lower() == "external":
                continue
            rid = rel.attrib.get("Id", "")
            resolved = resolve_rel_target(rels_part, rel.attrib.get("Target", ""))
            if rid and resolved:
                rid_map[rid] = resolved
        for img_idx, drawing in enumerate(root.findall(f".//{{{W_NS}}}drawing"), 1):
            extent = drawing.find(f".//{{{WP_NS}}}extent")
            blip = drawing.find(f".//{{{A_NS}}}blip")
            if extent is None or blip is None:
                continue
            try:
                cx = int(extent.attrib.get("cx", "0"))
                cy = int(extent.attrib.get("cy", "0"))
            except ValueError:
                continue
            if cx <= 0 or cy <= 0:
                continue
            embed_id = blip.attrib.get(f"{{{R_NS}}}embed", "")
            img_part = rid_map.get(embed_id)
            if not img_part or img_part not in parts:
                continue
            actual_w, actual_h = get_image_dimensions(parts[img_part])
            if actual_w is None or actual_h is None:
                continue
            blip_fill = drawing.find(f".//{{{PIC_NS}}}blipFill")
            actual_ratio = compute_cropped_aspect_ratio(actual_w, actual_h, blip_fill)
            if actual_ratio is None or actual_ratio <= 0:
                continue
            display_ratio = cx / cy
            if abs(display_ratio - actual_ratio) / actual_ratio > 0.05:
                warnings.append(
                    f"{part_name}: image[{img_idx}] '{posixpath.basename(img_part)}' display ratio {display_ratio:.2f} != pixel ratio {actual_ratio:.2f} (may appear stretched)."
                )

    # 4. Threaded comments multi-file integrity check.
    comments_root = parsed_xml.get("word/comments.xml")
    if comments_root is not None:
        has_para_ids = any(
            p.attrib.get(f"{{{W14_NS}}}paraId")
            for p in comments_root.findall(f".//{{{W_NS}}}comment/{{{W_NS}}}p")
        )
        if has_para_ids:
            if "word/commentsExtended.xml" not in parts:
                warnings.append(
                    "word/comments.xml: comments define w14:paraId but word/commentsExtended.xml is missing."
                )
            if "word/commentsIds.xml" not in parts:
                warnings.append(
                    "word/comments.xml: comments define w14:paraId but word/commentsIds.xml is missing."
                )

    return structural_errors, order_errors, warnings


def check_pptx_rules(
    parsed_xml: dict[str, Any], parts: dict[str, bytes]
) -> list[str]:
    """Check PPTX embedded PNG/JPEG aspect-ratio distortion (respecting a:srcRect crops)."""
    warnings: list[str] = []
    for part_name, root in sorted(parsed_xml.items()):
        if not part_name.startswith("ppt/slides/slide") or not part_name.endswith(".xml"):
            continue
        base_name = posixpath.basename(part_name)
        rels_part = f"ppt/slides/_rels/{base_name}.rels"
        rels_root = parsed_xml.get(rels_part)
        if rels_root is None:
            continue
        rid_map: dict[str, str] = {}
        for rel in rels_root:
            if not rel.tag.endswith("Relationship"):
                continue
            if rel.attrib.get("TargetMode", "").lower() == "external":
                continue
            rid = rel.attrib.get("Id", "")
            resolved = resolve_rel_target(rels_part, rel.attrib.get("Target", ""))
            if rid and resolved:
                rid_map[rid] = resolved

        for pic_idx, pic in enumerate(root.findall(f".//{{{P_NS}}}pic"), 1):
            blip_fill = pic.find(f"{{{P_NS}}}blipFill")
            sp_pr = pic.find(f"{{{P_NS}}}spPr")
            if blip_fill is None or sp_pr is None:
                continue
            blip = blip_fill.find(f"{{{A_NS}}}blip")
            xfrm = sp_pr.find(f"{{{A_NS}}}xfrm")
            if blip is None or xfrm is None:
                continue
            ext = xfrm.find(f"{{{A_NS}}}ext")
            if ext is None:
                continue
            try:
                cx = int(ext.attrib.get("cx", "0"))
                cy = int(ext.attrib.get("cy", "0"))
            except ValueError:
                continue
            if cx <= 0 or cy <= 0:
                continue
            embed_id = blip.attrib.get(f"{{{R_NS}}}embed", "")
            img_part = rid_map.get(embed_id)
            if not img_part or img_part not in parts:
                continue
            actual_w, actual_h = get_image_dimensions(parts[img_part])
            if actual_w is None or actual_h is None:
                continue
            actual_ratio = compute_cropped_aspect_ratio(actual_w, actual_h, blip_fill)
            if actual_ratio is None or actual_ratio <= 0:
                continue
            display_ratio = cx / cy
            if abs(display_ratio - actual_ratio) / actual_ratio > 0.05:
                warnings.append(
                    f"{part_name}: picture[{pic_idx}] '{posixpath.basename(img_part)}' display ratio {display_ratio:.2f} != pixel ratio {actual_ratio:.2f} (may appear stretched)."
                )
    return warnings


def strip_excel_string_literals(formula: str) -> str:
    return re.sub(r'"(?:""|[^"])*"', '""', formula)


def check_xlsx_rules(
    parsed_xml: dict[str, Any], parts: dict[str, bytes]
) -> list[str]:
    """Static XLSX formula compatibility, reference, outlier, and chart checks (warning-only)."""
    warnings: list[str] = []
    wb_root = parsed_xml.get("xl/workbook.xml")
    wb_rels = parsed_xml.get("xl/_rels/workbook.xml.rels")
    if wb_root is None or wb_rels is None:
        return warnings

    rid_map: dict[str, str] = {}
    for rel in wb_rels:
        if not rel.tag.endswith("Relationship"):
            continue
        rid = rel.attrib.get("Id", "")
        resolved = resolve_rel_target("xl/_rels/workbook.xml.rels", rel.attrib.get("Target", ""))
        if rid and resolved:
            rid_map[rid] = resolved

    shared_strings: list[str] = []
    sst_root = parsed_xml.get("xl/sharedStrings.xml")
    if sst_root is not None:
        for si in sst_root.findall(f"{{{XL_NS}}}si"):
            shared_strings.append("".join(t.text or "" for t in si.findall(f".//{{{XL_NS}}}t")))

    unsupported_hits: list[str] = []
    bare_xlfn_hits: list[str] = []
    implicit_array_hits: list[str] = []
    header_ref_hits: list[str] = []
    outlier_hits: list[str] = []

    for sheet in wb_root.findall(f".//{{{XL_NS}}}sheet"):
        sheet_name = sheet.attrib.get("name", "<unnamed>")
        rid = sheet.attrib.get(f"{{{R_NS}}}id", "")
        sheet_part = rid_map.get(rid)
        if not sheet_part or sheet_part not in parsed_xml:
            continue
        ws_root = parsed_xml[sheet_part]

        # Track per-column cell kind ('text' | 'num' | 'formula') and formula patterns.
        col_cells: dict[str, dict[int, str]] = {}
        col_formulas: dict[str, list[tuple[int, str, str, str]]] = {}
        sheet_formulas: list[tuple[str, str, str]] = []

        for cell in ws_root.findall(f".//{{{XL_NS}}}c"):
            coord = cell.attrib.get("r", "")
            m = XLSX_CELL_COORD_RE.match(coord)
            col_letters = m.group(1) if m else ""
            row_num = int(m.group(2)) if m else 0
            cell_type = cell.attrib.get("t", "")
            f_el = cell.find(f"{{{XL_NS}}}f")
            v_el = cell.find(f"{{{XL_NS}}}v")

            if f_el is not None and f_el.text:
                raw_formula = f_el.text.strip()
                f_type = f_el.attrib.get("t", "")
                cleaned = strip_excel_string_literals(raw_formula)
                if col_letters and row_num > 0:
                    col_cells.setdefault(col_letters, {})[row_num] = "formula"
                    norm = XLSX_REF_NORM_RE.sub(r"\\1#", cleaned.upper())
                    col_formulas.setdefault(col_letters, []).append((row_num, coord, norm, cleaned))
                sheet_formulas.append((coord, raw_formula, f_type))
                for match in XLSX_UNSUPPORTED_FUNC_RE.finditer(cleaned):
                    fn = match.group(1).upper()
                    unsupported_hits.append(
                        f"{sheet_name}!{coord}: uses '{fn}()' which is incompatible with LibreOffice/older Excel."
                    )
                for match in XLSX_BARE_XLFN_FUNC_RE.finditer(cleaned):
                    fn = match.group(1).upper()
                    bare_xlfn_hits.append(
                        f"{sheet_name}!{coord}: '{fn}()' lacks '_xlfn.' prefix and may evaluate as #NAME? (use '_xlfn.{fn}(...)')."
                    )
                if f_type != "array" and XLSX_IMPLICIT_ARRAY_RE.search(cleaned):
                    implicit_array_hits.append(
                        f"{sheet_name}!{coord}: implicit array formula may evaluate in LibreOffice but fail with #N/A in MS Excel (rewrite with SUMPRODUCT or helper column)."
                    )
            else:
                text_val: str | None = None
                if cell_type == "s" and v_el is not None and v_el.text and v_el.text.isdigit():
                    idx = int(v_el.text)
                    text_val = shared_strings[idx] if 0 <= idx < len(shared_strings) else ""
                elif cell_type == "inlineStr":
                    text_val = "".join(t.text or "" for t in cell.findall(f".//{{{XL_NS}}}t"))
                elif cell_type == "str" and v_el is not None:
                    text_val = v_el.text or ""

                if col_letters and row_num > 0:
                    if text_val is not None and text_val.strip():
                        col_cells.setdefault(col_letters, {})[row_num] = "text"
                    elif v_el is not None and v_el.text is not None and v_el.text.strip():
                        col_cells.setdefault(col_letters, {})[row_num] = "num"

        # Detect aggregate formulas whose range starts on a text header row directly above numeric data.
        for coord, raw_formula, _ in sheet_formulas:
            cleaned = strip_excel_string_literals(raw_formula)
            for match in XLSX_AGG_RANGE_RE.finditer(cleaned):
                # Skip cross-sheet ranges (we only inspect current sheet's cell types here).
                if "!" in match.group(0):
                    continue
                fn_name = match.group(1).upper()
                c1, r1, c2, r2 = match.group(2).upper(), int(match.group(3)), match.group(4).upper(), int(match.group(5))
                if c1 == c2 and r2 > r1:
                    col_map = col_cells.get(c1, {})
                    if col_map.get(r1) == "text" and col_map.get(r1 + 1) in ("num", "formula"):
                        header_ref_hits.append(
                            f"{sheet_name}!{coord}: {fn_name}({c1}{r1}:{c2}{r2}) includes likely text header cell {c1}{r1}."
                        )

        # Detect interior formula-pattern outliers in homogeneous columns.
        for col_letters, items in sorted(col_formulas.items()):
            items_sorted = sorted(items, key=lambda x: x[0])
            # Exclude leading/trailing aggregate summary rows (e.g. column total SUM) from body dominance.
            body = items_sorted
            if len(body) >= 4 and XLSX_AGG_RANGE_RE.search(body[-1][3]):
                body = body[:-1]
            if len(body) >= 4 and XLSX_AGG_RANGE_RE.search(body[0][3]):
                body = body[1:]
            if len(body) < 4:
                continue
            counts = Counter(pat for _, _, pat, _ in body)
            dominant_pat, dominant_count = counts.most_common(1)[0]
            if dominant_count < 3 or dominant_count / len(body) < 0.7:
                continue
            for _, coord, pat, _ in body[1:-1]:
                if pat != dominant_pat:
                    outlier_hits.append(
                        f"{sheet_name}!{coord}: formula pattern differs from dominant column {col_letters} pattern ({dominant_count}/{len(body)} cells)."
                    )

    def append_capped(hits: list[str], label: str, limit: int = 5) -> None:
        if not hits:
            return
        warnings.extend(hits[:limit])
        if len(hits) > limit:
            warnings.append(f"... and {len(hits) - limit} more {label} warning(s).")

    append_capped(unsupported_hits, "incompatible Excel function")
    append_capped(bare_xlfn_hits, "missing '_xlfn.' prefix")
    append_capped(implicit_array_hits, "implicit array formula")
    append_capped(header_ref_hits, "header-row aggregate reference")
    append_capped(outlier_hits, "column formula outlier")

    # Detect empty or unbacked chart series in xl/charts/chart*.xml.
    for part_name, root in sorted(parsed_xml.items()):
        if not part_name.startswith("xl/charts/") or not part_name.endswith(".xml"):
            continue
        series_els = root.findall(f".//{{{C_NS}}}ser")
        if not series_els:
            warnings.append(f"{part_name}: chart defines no <c:ser> data series.")
            continue
        for s_idx, ser in enumerate(series_els, 1):
            has_formula_ref = any(
                (f_el.text or "").strip() for f_el in ser.findall(f".//{{{C_NS}}}f")
            )
            has_literal_pts = len(ser.findall(f".//{{{C_NS}}}pt")) > 0
            if not has_formula_ref and not has_literal_pts:
                warnings.append(
                    f"{part_name}: series[{s_idx}] has no data formula (<c:f>) or literal values (<c:pt>)."
                )

    return warnings


def extract_docx_text_undoing_author(doc_root: Any, author: str) -> list[str]:
    """Undo tracked insertions/deletions by author and return non-empty paragraph texts."""
    body = doc_root.find(f"{{{W_NS}}}body")
    if body is None:
        return []

    def collect(node: Any, inside_author_del: bool = False) -> list[str]:
        ns, local = split_tag(node.tag)
        if ns == W_NS:
            if local in ("pPr", "rPr"):
                return []
            if local == "ins":
                if node.attrib.get(f"{{{W_NS}}}author", "") == author:
                    return []
            elif local == "del":
                if node.attrib.get(f"{{{W_NS}}}author", "") == author:
                    inside_author_del = True
                else:
                    return []
            elif local == "t" and not inside_author_del:
                return [node.text or ""]
            elif local == "delText" and inside_author_del:
                return [node.text or ""]
            elif local == "tab":
                return ["\\t"]
            elif local == "br":
                return ["\\n"]
        chunks: list[str] = []
        for child in node:
            chunks.extend(collect(child, inside_author_del))
        return chunks

    paras: list[str] = []
    for para in body.findall(f".//{{{W_NS}}}p"):
        text = "".join(collect(para)).strip()
        if text:
            paras.append(text)
    return paras


def check_docx_redlines(
    orig_parts: dict[str, bytes], new_parts: dict[str, bytes], author: str
) -> list[str]:
    if "word/document.xml" not in orig_parts or "word/document.xml" not in new_parts:
        return []
    orig_root = safe_et.fromstring(orig_parts["word/document.xml"])
    new_root = safe_et.fromstring(new_parts["word/document.xml"])
    orig_paras = extract_docx_text_undoing_author(orig_root, author)
    new_paras = extract_docx_text_undoing_author(new_root, author)
    if orig_paras == new_paras:
        return []
    errors: list[str] = []
    max_len = max(len(orig_paras), len(new_paras))
    for idx in range(max_len):
        o = orig_paras[idx] if idx < len(orig_paras) else "<missing>"
        n = new_paras[idx] if idx < len(new_paras) else "<missing>"
        if o != n:
            errors.append(
                f"Untracked edit outside <w:ins>/<w:del> for author '{author}' at paragraph {idx + 1}: original={o[:80]!r} vs modified={n[:80]!r}."
            )
            if len(errors) >= 5:
                break
    return errors


def validate_package_parts(
    parts: dict[str, bytes],
    *,
    return_categories: bool = False,
) -> dict[str, Any]:
    structural_errors: list[str] = []
    baseline_errors: list[str] = []
    warnings: list[str] = []
    stats: dict[str, int] = {
        "totalParts": len(parts),
        "xmlParts": 0,
        "relsParts": 0,
    }

    if "[Content_Types].xml" not in parts:
        structural_errors.append("Missing required [Content_Types].xml.")
    if "_rels/.rels" not in parts:
        structural_errors.append("Missing required _rels/.rels.")

    parsed_xml: dict[str, Any] = {}
    for name, raw in sorted(parts.items()):
        if not is_xml_part(name):
            continue
        if name.lower().endswith(".rels"):
            stats["relsParts"] += 1
        else:
            stats["xmlParts"] += 1
        try:
            parsed_xml[name] = safe_et.fromstring(raw)
        except Exception as exc:
            structural_errors.append(f"Malformed XML in '{name}': {exc}")

    # Check [Content_Types].xml Override targets exist.
    ct_root = parsed_xml.get("[Content_Types].xml")
    if ct_root is not None:
        for el in ct_root:
            if el.tag == f"{{{CT_NS}}}Override":
                part_name = el.attrib.get("PartName", "").lstrip("/")
                if part_name and part_name not in parts:
                    structural_errors.append(
                        f"[Content_Types].xml declares Override for missing part '/{part_name}'."
                    )

    # Check all internal relationship targets exist and detect aliased notesSlides.
    notes_owners: dict[str, list[str]] = {}
    for rels_name, rels_root in sorted(parsed_xml.items()):
        if not rels_name.lower().endswith(".rels"):
            continue
        seen_rids: set[str] = set()
        for rel in rels_root:
            if not rel.tag.endswith("Relationship"):
                continue
            rid = rel.attrib.get("Id", "")
            if not rid:
                structural_errors.append(f"Relationship in '{rels_name}' is missing an Id attribute.")
            elif rid in seen_rids:
                structural_errors.append(f"Duplicate relationship Id '{rid}' in '{rels_name}'.")
            seen_rids.add(rid)
            if rel.attrib.get("TargetMode", "").lower() == "external":
                continue
            raw_target = rel.attrib.get("Target", "")
            resolved = resolve_rel_target(rels_name, raw_target)
            if resolved is None:
                continue
            if resolved.startswith("../") or resolved == "..":
                structural_errors.append(
                    f"Relationship '{rid}' in '{rels_name}' resolves outside package: '{raw_target}'."
                )
            elif resolved not in parts:
                structural_errors.append(
                    f"Broken relationship '{rid}' in '{rels_name}' -> missing target '{resolved}'."
                )
            if rel.attrib.get("Type") == NOTES_REL_TYPE and resolved in parts:
                notes_owners.setdefault(resolved, []).append(rels_name)

    for notes_part, owners in sorted(notes_owners.items()):
        if len(owners) > 1:
            structural_errors.append(
                f"Multiple slides reference the same notesSlide '{notes_part}': {', '.join(owners)}."
            )

    # Format-specific checks
    detected_format = "unknown"
    if "ppt/presentation.xml" in parts:
        detected_format = "pptx"
        pres_root = parsed_xml.get("ppt/presentation.xml")
        pres_rels = parsed_xml.get("ppt/_rels/presentation.xml.rels")
        rid_map: dict[str, str] = {}
        if pres_rels is not None:
            for rel in pres_rels:
                rid = rel.attrib.get("Id", "")
                resolved = resolve_rel_target(
                    "ppt/_rels/presentation.xml.rels", rel.attrib.get("Target", "")
                )
                if rid and resolved:
                    rid_map[rid] = resolved
        if pres_root is not None:
            slide_els = pres_root.findall(f".//{{{P_NS}}}sldId")
            stats["slides"] = len(slide_els)
            seen_slide_ids: set[str] = set()
            for el in slide_els:
                sid = el.attrib.get("id", "")
                rid = el.attrib.get(f"{{{R_NS}}}id", "")
                if sid in seen_slide_ids:
                    structural_errors.append(f"Duplicate slide id '{sid}' in ppt/presentation.xml.")
                seen_slide_ids.add(sid)
                if rid not in rid_map:
                    structural_errors.append(
                        f"Slide id '{sid}' references missing relationship '{rid}'."
                    )
                elif rid_map[rid] not in parts:
                    structural_errors.append(
                        f"Slide id '{sid}' points to missing part '{rid_map[rid]}'."
                    )
        warnings.extend(check_pptx_rules(parsed_xml, parts))
    elif "word/document.xml" in parts:
        detected_format = "docx"
        doc_struct_errs, doc_order_errs, doc_warns = check_docx_rules(parsed_xml, parts)
        structural_errors.extend(doc_struct_errs)
        baseline_errors.extend(doc_order_errs)
        warnings.extend(doc_warns)
    elif "xl/workbook.xml" in parts:
        detected_format = "xlsx"
        wb_root = parsed_xml.get("xl/workbook.xml")
        wb_rels = parsed_xml.get("xl/_rels/workbook.xml.rels")
        rid_map = {}
        if wb_rels is not None:
            for rel in wb_rels:
                rid = rel.attrib.get("Id", "")
                resolved = resolve_rel_target(
                    "xl/_rels/workbook.xml.rels", rel.attrib.get("Target", "")
                )
                if rid and resolved:
                    rid_map[rid] = resolved
        if wb_root is not None:
            sheets = wb_root.findall(f".//{{{XL_NS}}}sheet")
            stats["sheets"] = len(sheets)
            for sheet in sheets:
                rid = sheet.attrib.get(f"{{{R_NS}}}id", "")
                sheet_name = sheet.attrib.get("name", "<unnamed>")
                if rid not in rid_map or rid_map[rid] not in parts:
                    structural_errors.append(
                        f"Sheet '{sheet_name}' references missing relationship '{rid}'."
                    )
        warnings.extend(check_xlsx_rules(parsed_xml, parts))

    all_errors = structural_errors + baseline_errors
    payload: dict[str, Any] = {
        "format": detected_format,
        "valid": len(all_errors) == 0,
        "errors": all_errors,
        "warnings": warnings,
        "stats": stats,
    }
    if return_categories:
        payload["_structuralErrors"] = structural_errors
        payload["_baselineErrors"] = baseline_errors
    return payload


def load_parts(target: Path) -> dict[str, bytes]:
    parts: dict[str, bytes] = {}
    if target.is_dir():
        for file_path in sorted(target.rglob("*")):
            if not file_path.is_file():
                continue
            rel = file_path.relative_to(target).as_posix()
            parts[rel] = file_path.read_bytes()
        return parts
    if target.is_file():
        with zipfile.ZipFile(target, "r") as zf:
            for info in zf.infolist():
                if info.is_dir():
                    continue
                parts[info.filename.replace("\\\\", "/")] = zf.read(info.filename)
        return parts
    raise FileNotFoundError(f"Target not found: {target}")


def subtract_baseline_messages(
    current: list[str], baseline: list[str]
) -> tuple[list[str], int]:
    base_counts = Counter(baseline)
    kept: list[str] = []
    suppressed = 0
    for msg in current:
        if base_counts[msg] > 0:
            base_counts[msg] -= 1
            suppressed += 1
        else:
            kept.append(msg)
    return kept, suppressed


def cmd_validate(args: argparse.Namespace) -> int:
    target = Path(args.target).resolve()
    try:
        parts = load_parts(target)
    except zipfile.BadZipFile as exc:
        result = {
            "target": str(target),
            "format": "unknown",
            "valid": False,
            "errors": [f"Invalid ZIP archive: {exc}"],
            "warnings": [],
            "stats": {},
        }
        emit_json(result)
        return 1 if args.strict else 0

    if args.author and not args.original:
        raise ValueError("--author requires --original to compare against the source document.")

    val = validate_package_parts(parts, return_categories=True)
    structural_errors: list[str] = val.pop("_structuralErrors")
    baseline_errors: list[str] = val.pop("_baselineErrors")
    warnings: list[str] = val["warnings"]

    if args.original:
        orig_parts = load_parts(Path(args.original).resolve())
        orig_val = validate_package_parts(orig_parts, return_categories=True)
        filtered_base_errs, sup_errs = subtract_baseline_messages(
            baseline_errors, orig_val["_baselineErrors"]
        )
        filtered_warns, sup_warns = subtract_baseline_messages(warnings, orig_val["warnings"])
        baseline_errors = filtered_base_errs
        warnings = filtered_warns
        val["stats"]["baselineSuppressed"] = sup_errs + sup_warns

        if args.author and val["format"] == "docx":
            structural_errors.extend(check_docx_redlines(orig_parts, parts, args.author))

    all_errors = structural_errors + baseline_errors
    val["errors"] = all_errors
    val["warnings"] = warnings
    val["valid"] = len(all_errors) == 0

    result = {"target": str(target), **val}
    emit_json(result)
    if args.strict and not result["valid"]:
        return 1
    return 0


def fix_docx_tree_order(root: Any, is_settings: bool = False) -> tuple[int, int]:
    """Reorder out-of-order WordprocessingML child elements in place.

    Returns (order_fixes, body_sectpr_fixes).
    """
    order_fixes = 0
    body_fixes = 0

    for el in root.iter():
        ns, local = split_tag(el.tag)
        if ns != W_NS:
            continue

        if local == "body":
            direct = list(el)
            sect_children = [ch for ch in direct if split_tag(ch.tag) == (W_NS, "sectPr")]
            if sect_children and direct[-1] is not sect_children[-1]:
                for sc in sect_children:
                    el.remove(sc)
                    el.append(sc)
                body_fixes += 1
            continue

        if local == "tbl":
            direct = list(el)
            tbl_prs = [ch for ch in direct if split_tag(ch.tag) == (W_NS, "tblPr")]
            tbl_grids = [ch for ch in direct if split_tag(ch.tag) == (W_NS, "tblGrid")]
            others = [ch for ch in direct if ch not in tbl_prs and ch not in tbl_grids]
            desired = tbl_prs + tbl_grids + others
            if desired != direct:
                for ch in direct:
                    el.remove(ch)
                for ch in desired:
                    el.append(ch)
                order_fixes += 1
            continue

        if local == "tr":
            direct = list(el)
            pr_ex = [ch for ch in direct if split_tag(ch.tag) == (W_NS, "tblPrEx")]
            tr_pr = [ch for ch in direct if split_tag(ch.tag) == (W_NS, "trPr")]
            others = [ch for ch in direct if ch not in pr_ex and ch not in tr_pr]
            desired = pr_ex + tr_pr + others
            if desired != direct:
                for ch in direct:
                    el.remove(ch)
                for ch in desired:
                    el.append(ch)
                order_fixes += 1
            continue

        if is_settings and local == "settings":
            order_seq = DOCX_SETTINGS_ORDER
        elif local in DOCX_ELEMENT_ORDERS:
            order_seq = DOCX_ELEMENT_ORDERS[local]
        else:
            continue

        direct = list(el)
        if len(direct) <= 1:
            continue
        rank = {name: idx for idx, name in enumerate(order_seq)}
        known: list[tuple[int, int, Any]] = []
        unknown: list[Any] = []
        for idx, ch in enumerate(direct):
            c_ns, c_local = split_tag(ch.tag)
            if c_ns == W_NS and c_local in rank:
                known.append((rank[c_local], idx, ch))
            else:
                unknown.append(ch)
        known.sort(key=lambda item: (item[0], item[1]))
        desired = [item[2] for item in known] + unknown
        if desired != direct:
            for ch in direct:
                el.remove(ch)
            for ch in desired:
                el.append(ch)
            order_fixes += 1

    return order_fixes, body_fixes


def fix_docx_table_widths(root: Any) -> int:
    """Conservatively align top-level table dxa tcW attributes with tblGrid gridCol widths."""
    body = root.find(f"{{{W_NS}}}body")
    if body is None:
        return 0
    fixes = 0
    for tbl in find_top_level_docx_tables(body):
        tbl_grid = tbl.find(f"{{{W_NS}}}tblGrid")
        if tbl_grid is None:
            continue
        grid_widths: list[int] = []
        valid_grid = True
        for gc in tbl_grid.findall(f"{{{W_NS}}}gridCol"):
            w_val = gc.attrib.get(f"{{{W_NS}}}w")
            if w_val is None:
                valid_grid = False
                break
            try:
                grid_widths.append(int(w_val))
            except ValueError:
                valid_grid = False
                break
        if not valid_grid or not grid_widths:
            continue

        for row in tbl.findall(f"{{{W_NS}}}tr"):
            col_idx = 0
            for cell in row.findall(f"{{{W_NS}}}tc"):
                if col_idx >= len(grid_widths):
                    break
                tc_pr = cell.find(f"{{{W_NS}}}tcPr")
                span = 1
                if tc_pr is not None:
                    gs = tc_pr.find(f"{{{W_NS}}}gridSpan")
                    if gs is not None:
                        try:
                            span = max(1, int(gs.attrib.get(f"{{{W_NS}}}val", "1")))
                        except ValueError:
                            span = 1
                if tc_pr is not None and col_idx + span <= len(grid_widths):
                    tc_w = tc_pr.find(f"{{{W_NS}}}tcW")
                    if tc_w is not None:
                        tc_type = tc_w.attrib.get(f"{{{W_NS}}}type")
                        raw_w = tc_w.attrib.get(f"{{{W_NS}}}w")
                        if (tc_type is None or tc_type in ("", "dxa")) and raw_w is not None:
                            try:
                                cur_w = int(raw_w)
                                expected = sum(grid_widths[col_idx : col_idx + span])
                                if expected > 0 and abs(cur_w - expected) > expected * 0.05:
                                    tc_w.set(f"{{{W_NS}}}w", str(expected))
                                    fixes += 1
                            except ValueError:
                                pass
                col_idx += span
    return fixes


def cmd_fix_order(args: argparse.Namespace) -> int:
    unpacked_dir = Path(args.unpacked_dir).resolve()
    word_dir = unpacked_dir / "word"
    if not word_dir.is_dir():
        raise FileNotFoundError(f"Unpacked DOCX 'word/' directory not found: {word_dir}")

    files_modified = 0
    total_order_fixes = 0
    total_body_fixes = 0
    total_width_fixes = 0

    for xml_file in sorted(word_dir.glob("*.xml")):
        root = parse_xml_file(xml_file)
        is_settings = xml_file.name == "settings.xml"
        o_fixes, b_fixes = fix_docx_tree_order(root, is_settings=is_settings)
        w_fixes = fix_docx_table_widths(root) if xml_file.name == "document.xml" else 0
        if o_fixes or b_fixes or w_fixes:
            write_xml_file(xml_file, root)
            files_modified += 1
            total_order_fixes += o_fixes
            total_body_fixes += b_fixes
            total_width_fixes += w_fixes

    emit_json(
        {
            "unpackedDir": str(unpacked_dir),
            "filesModified": files_modified,
            "orderFixes": total_order_fixes,
            "bodySectPrFixes": total_body_fixes,
            "tableWidthFixes": total_width_fixes,
        }
    )
    return 0


def make_xml_element(
    tag: str, attrib: dict[str, str] | None = None, nsmap: dict[str, str] | None = None
) -> Any:
    if lxml_etree is not None:
        return lxml_etree.Element(tag, attrib=attrib or {}, nsmap=nsmap)
    return std_et.Element(tag, attrib or {})


def make_xml_subelement(parent: Any, tag: str, attrib: dict[str, str] | None = None) -> Any:
    if lxml_etree is not None:
        return lxml_etree.SubElement(parent, tag, attrib=attrib or {})
    return std_et.SubElement(parent, tag, attrib or {})


def next_word_hex_id(existing: set[str]) -> str:
    while True:
        candidate = f"{random.randint(1, 0x7FFFFFFE):08X}"
        if candidate not in existing:
            existing.add(candidate)
            return candidate


def cmd_comment(args: argparse.Namespace) -> int:
    unpacked_dir = Path(args.unpacked_dir).resolve()
    word_dir = unpacked_dir / "word"
    if not word_dir.is_dir():
        raise FileNotFoundError(f"Unpacked DOCX 'word/' directory not found: {word_dir}")

    comments_path = word_dir / "comments.xml"
    ext_path = word_dir / "commentsExtended.xml"
    ids_path = word_dir / "commentsIds.xml"
    extensible_path = word_dir / "commentsExtensible.xml"
    rels_path = word_dir / "_rels" / "document.xml.rels"
    ct_path = unpacked_dir / "[Content_Types].xml"

    if comments_path.is_file():
        comments_root = parse_xml_file(comments_path)
    else:
        comments_root = make_xml_element(
            f"{{{W_NS}}}comments",
            nsmap={"w": W_NS, "w14": W14_NS, "r": R_NS},
        )

    existing_ids: list[int] = []
    used_hex_ids: set[str] = set()
    parent_para_id: str | None = None
    for c_el in comments_root.findall(f"{{{W_NS}}}comment"):
        cid_raw = c_el.attrib.get(f"{{{W_NS}}}id")
        cid_int: int | None = None
        if cid_raw is not None:
            try:
                cid_int = int(cid_raw)
                existing_ids.append(cid_int)
            except ValueError:
                pass
        for p_el in c_el.findall(f"{{{W_NS}}}p"):
            pid = p_el.attrib.get(f"{{{W14_NS}}}paraId")
            if pid:
                used_hex_ids.add(pid.upper())
                if args.parent is not None and cid_int == args.parent and parent_para_id is None:
                    parent_para_id = pid

    if args.parent is not None and parent_para_id is None:
        raise ValueError(
            f"Parent comment id {args.parent} not found (or missing w14:paraId) in word/comments.xml."
        )

    comment_id = (max(existing_ids) + 1) if existing_ids else 0
    para_id = next_word_hex_id(used_hex_ids)
    durable_id = next_word_hex_id(used_hex_ids)
    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    author = args.author.strip() or "AnyWork"
    initials = (args.initials or "".join(part[0].upper() for part in author.split()[:2]) or "AW").strip()

    comment_el = make_xml_subelement(
        comments_root,
        f"{{{W_NS}}}comment",
        {
            f"{{{W_NS}}}id": str(comment_id),
            f"{{{W_NS}}}author": author,
            f"{{{W_NS}}}date": now_iso,
            f"{{{W_NS}}}initials": initials,
        },
    )
    para_el = make_xml_subelement(
        comment_el,
        f"{{{W_NS}}}p",
        {f"{{{W14_NS}}}paraId": para_id, f"{{{W14_NS}}}textId": "77777777"},
    )
    run_el = make_xml_subelement(para_el, f"{{{W_NS}}}r")
    text_el = make_xml_subelement(run_el, f"{{{W_NS}}}t")
    if args.text.startswith(" ") or args.text.endswith(" "):
        text_el.set(f"{{{XML_NS}}}space", "preserve")
    text_el.text = args.text
    write_xml_file(comments_path, comments_root)

    if ext_path.is_file():
        ext_root = parse_xml_file(ext_path)
    else:
        ext_root = make_xml_element(f"{{{W15_NS}}}commentsEx", nsmap={"w15": W15_NS})
    ext_attrs = {f"{{{W15_NS}}}paraId": para_id, f"{{{W15_NS}}}done": "0"}
    if parent_para_id is not None:
        ext_attrs[f"{{{W15_NS}}}paraIdParent"] = parent_para_id
    make_xml_subelement(ext_root, f"{{{W15_NS}}}commentEx", ext_attrs)
    write_xml_file(ext_path, ext_root)

    if ids_path.is_file():
        ids_root = parse_xml_file(ids_path)
    else:
        ids_root = make_xml_element(f"{{{W16CID_NS}}}commentsIds", nsmap={"w16cid": W16CID_NS})
    make_xml_subelement(
        ids_root,
        f"{{{W16CID_NS}}}commentId",
        {f"{{{W16CID_NS}}}paraId": para_id, f"{{{W16CID_NS}}}durableId": durable_id},
    )
    write_xml_file(ids_path, ids_root)

    if extensible_path.is_file():
        extensible_root = parse_xml_file(extensible_path)
    else:
        extensible_root = make_xml_element(
            f"{{{W16CEX_NS}}}commentsExtensible", nsmap={"w16cex": W16CEX_NS}
        )
    make_xml_subelement(
        extensible_root,
        f"{{{W16CEX_NS}}}commentExtensible",
        {f"{{{W16CEX_NS}}}durableId": durable_id, f"{{{W16CEX_NS}}}dateUtc": now_iso},
    )
    write_xml_file(extensible_path, extensible_root)

    files_updated = [
        "word/comments.xml",
        "word/commentsExtended.xml",
        "word/commentsIds.xml",
        "word/commentsExtensible.xml",
    ]

    # Ensure document.xml.rels includes all 4 comment relationships.
    rels_path.parent.mkdir(parents=True, exist_ok=True)
    if rels_path.is_file():
        rels_root = parse_xml_file(rels_path)
    else:
        rels_root = make_xml_element(f"{{{REL_NS}}}Relationships", nsmap={None: REL_NS})
    existing_rel_targets = {
        rel.attrib.get("Target", "") for rel in rels_root if rel.tag.endswith("Relationship")
    }
    max_rid = 0
    for rel in rels_root:
        m = re.match(r"^rId([0-9]+)$", rel.attrib.get("Id", ""))
        if m:
            max_rid = max(max_rid, int(m.group(1)))
    rels_changed = False
    for target_name, rel_type, _ in COMMENTS_REL_SPECS:
        if target_name not in existing_rel_targets:
            max_rid += 1
            make_xml_subelement(
                rels_root,
                f"{{{REL_NS}}}Relationship",
                {"Id": f"rId{max_rid}", "Type": rel_type, "Target": target_name},
            )
            rels_changed = True
    if rels_changed:
        write_xml_file(rels_path, rels_root)
        files_updated.append("word/_rels/document.xml.rels")

    # Ensure [Content_Types].xml declares Overrides for all 4 comment parts.
    if ct_path.is_file():
        ct_root = parse_xml_file(ct_path)
        existing_overrides = {
            el.attrib.get("PartName", "")
            for el in ct_root
            if el.tag == f"{{{CT_NS}}}Override"
        }
        ct_changed = False
        for target_name, _, content_type in COMMENTS_REL_SPECS:
            part_name = f"/word/{target_name}"
            if part_name not in existing_overrides:
                make_xml_subelement(
                    ct_root,
                    f"{{{CT_NS}}}Override",
                    {"PartName": part_name, "ContentType": content_type},
                )
                ct_changed = True
        if ct_changed:
            write_xml_file(ct_path, ct_root)
            files_updated.append("[Content_Types].xml")

    anchor_snippet = (
        f'<w:commentRangeStart w:id="{comment_id}"/>'
        f'<!-- target runs -->'
        f'<w:commentRangeEnd w:id="{comment_id}"/>'
        f'<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="{comment_id}"/></w:r>'
    )
    emit_json(
        {
            "commentId": comment_id,
            "paraId": para_id,
            "durableId": durable_id,
            "parentId": args.parent,
            "filesUpdated": files_updated,
            "anchorSnippet": anchor_snippet,
        }
    )
    return 0


def cmd_pack(args: argparse.Namespace) -> int:
    unpacked_dir = Path(args.unpacked_dir).resolve()
    output_path = Path(args.output).resolve()
    if not unpacked_dir.is_dir():
        raise FileNotFoundError(f"Unpacked directory not found: {unpacked_dir}")

    parts = load_parts(unpacked_dir)
    validation = validate_package_parts(parts)
    if not args.skip_validate and not validation["valid"]:
        emit_json(
            {
                "output": str(output_path),
                "packed": False,
                "valid": False,
                "errors": validation["errors"],
            }
        )
        return 1

    output_path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".anywork-pack-", suffix=".zip", dir=str(output_path.parent))
    os.close(fd)
    tmp_path = Path(tmp_name)
    try:
        with zipfile.ZipFile(tmp_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            for rel_posix, raw in sorted(parts.items()):
                zf.writestr(rel_posix, raw)
        os.replace(tmp_path, output_path)
    finally:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)

    emit_json(
        {
            "output": str(output_path),
            "packed": True,
            "valid": validation["valid"],
            "filesPacked": len(parts),
            "sizeBytes": output_path.stat().st_size,
            "warnings": validation["warnings"],
        }
    )
    return 0


def extract_drawing_text(xml_bytes: bytes) -> list[str]:
    root = safe_et.fromstring(xml_bytes)
    paragraphs: list[str] = []
    for para in root.findall(f".//{{{A_NS}}}p"):
        chunks = [t.text or "" for t in para.findall(f".//{{{A_NS}}}t")]
        line = "".join(chunks).strip()
        if line:
            paragraphs.append(line)
    return paragraphs


def cmd_slide_text(args: argparse.Namespace) -> int:
    input_path = Path(args.input).resolve()
    parts = load_parts(input_path)
    pres_root = safe_et.fromstring(parts["ppt/presentation.xml"])
    pres_rels = safe_et.fromstring(parts["ppt/_rels/presentation.xml.rels"])
    rid_map: dict[str, str] = {}
    for rel in pres_rels:
        rid = rel.attrib.get("Id", "")
        resolved = resolve_rel_target("ppt/_rels/presentation.xml.rels", rel.attrib.get("Target", ""))
        if rid and resolved:
            rid_map[rid] = resolved

    slides_out: list[dict[str, Any]] = []
    for idx, sld_el in enumerate(pres_root.findall(f".//{{{P_NS}}}sldId"), start=1):
        rid = sld_el.attrib.get(f"{{{R_NS}}}id", "")
        slide_part = rid_map.get(rid)
        if not slide_part or slide_part not in parts:
            continue
        texts = extract_drawing_text(parts[slide_part])
        notes: list[str] = []
        slide_name = posixpath.basename(slide_part)
        slide_rels_part = f"ppt/slides/_rels/{slide_name}.rels"
        if slide_rels_part in parts:
            s_rels = safe_et.fromstring(parts[slide_rels_part])
            for rel in s_rels:
                if rel.attrib.get("Type") == NOTES_REL_TYPE:
                    notes_part = resolve_rel_target(slide_rels_part, rel.attrib.get("Target", ""))
                    if notes_part and notes_part in parts:
                        notes = extract_drawing_text(parts[notes_part])
        slides_out.append(
            {
                "index": idx,
                "part": slide_part,
                "lines": texts,
                "notes": notes,
            }
        )

    emit_json({"input": str(input_path), "slideCount": len(slides_out), "slides": slides_out})
    return 0


def write_libreoffice_recalc_profile(profile_dir: Path) -> None:
    """Force LibreOffice Calc to recalculate all OOXML/ODF formulas on open."""
    user_dir = profile_dir / "user"
    user_dir.mkdir(parents=True, exist_ok=True)
    xcu_path = user_dir / "registrymodifications.xcu"
    if xcu_path.exists():
        return
    xcu_path.write_text(
        """<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <item oor:path="/org.openoffice.Office.Calc/Formula/Load">
    <prop oor:name="OOXMLRecalcMode" oor:op="fuse"><value>0</value></prop>
  </item>
  <item oor:path="/org.openoffice.Office.Calc/Formula/Load">
    <prop oor:name="ODFRecalcMode" oor:op="fuse"><value>0</value></prop>
  </item>
</oor:items>
""",
        encoding="utf-8",
    )


def audit_xlsx_xml_fallback(
    inspect_path: Path, recalculated: bool
) -> tuple[int, int, list[dict[str, Any]]]:
    parts = load_parts(inspect_path)
    wb_root = safe_et.fromstring(parts["xl/workbook.xml"])
    wb_rels = safe_et.fromstring(parts["xl/_rels/workbook.xml.rels"])
    rid_map: dict[str, str] = {}
    for rel in wb_rels:
        rid = rel.attrib.get("Id", "")
        resolved = resolve_rel_target("xl/_rels/workbook.xml.rels", rel.attrib.get("Target", ""))
        if rid and resolved:
            rid_map[rid] = resolved

    shared_strings: list[str] = []
    if "xl/sharedStrings.xml" in parts:
        sst_root = safe_et.fromstring(parts["xl/sharedStrings.xml"])
        for si in sst_root.findall(f"{{{XL_NS}}}si"):
            shared_strings.append("".join(t.text or "" for t in si.findall(f".//{{{XL_NS}}}t")))

    total_formulas = 0
    uncached_formulas = 0
    formula_errors: list[dict[str, Any]] = []

    for sheet in wb_root.findall(f".//{{{XL_NS}}}sheet"):
        sheet_name = sheet.attrib.get("name", "<unnamed>")
        rid = sheet.attrib.get(f"{{{R_NS}}}id", "")
        sheet_part = rid_map.get(rid)
        if not sheet_part or sheet_part not in parts:
            continue
        ws_root = safe_et.fromstring(parts[sheet_part])
        for cell in ws_root.findall(f".//{{{XL_NS}}}c"):
            coord = cell.attrib.get("r", "")
            cell_type = cell.attrib.get("t", "")
            f_el = cell.find(f"{{{XL_NS}}}f")
            v_el = cell.find(f"{{{XL_NS}}}v")
            is_formula = f_el is not None
            raw_v = v_el.text if v_el is not None else None
            if cell_type == "s" and raw_v is not None and raw_v.isdigit():
                idx = int(raw_v)
                raw_v = shared_strings[idx] if 0 <= idx < len(shared_strings) else raw_v
            if is_formula:
                total_formulas += 1
                if raw_v is None and not recalculated:
                    uncached_formulas += 1
            if isinstance(raw_v, str) and raw_v.strip() in EXCEL_FORMULA_ERRORS:
                entry: dict[str, Any] = {
                    "sheet": sheet_name,
                    "cell": coord,
                    "error": raw_v.strip(),
                }
                if is_formula and f_el is not None and f_el.text:
                    formula_text = f_el.text.strip()
                    entry["formula"] = formula_text if formula_text.startswith("=") else f"={formula_text}"
                formula_errors.append(entry)
    return total_formulas, uncached_formulas, formula_errors


def resolve_soffice_executable(explicit: str | None) -> str | None:
    candidates: list[str] = []
    if explicit:
        candidates.append(explicit)
    for env_key in ("ANYWORK_OFFICE_SOFFICE", "ANYWORK_LIBREOFFICE_PATH"):
        val = os.environ.get(env_key, "").strip()
        if val:
            candidates.append(val)
    for bin_name in ("soffice", "libreoffice"):
        found = shutil.which(bin_name)
        if found:
            candidates.append(found)
    if sys.platform == "darwin":
        candidates.extend(
            [
                "/Applications/LibreOffice.app/Contents/MacOS/soffice",
                "/opt/homebrew/bin/soffice",
                "/usr/local/bin/soffice",
            ]
        )
    elif sys.platform == "win32":
        candidates.extend(
            [
                r"C:\\Program Files\\LibreOffice\\program\\soffice.com",
                r"C:\\Program Files (x86)\\LibreOffice\\program\\soffice.com",
            ]
        )
    else:
        candidates.extend(["/usr/bin/soffice", "/usr/local/bin/soffice", "/snap/bin/libreoffice"])
    for candidate in candidates:
        if candidate and Path(candidate).exists():
            return candidate
    return None


def strip_xml_control_chars(text: str) -> str:
    return "".join(
        ch for ch in text if ch in ("\\t", "\\n", "\\r") or 0x20 <= ord(ch) <= 0xD7FF or 0xE000 <= ord(ch) <= 0xFFFD
    )


def parse_pdf_page_spec(spec: str | None, total_pages: int, max_pages: int) -> list[int]:
    if total_pages <= 0:
        return []
    if not spec or not spec.strip():
        return list(range(1, min(total_pages, max_pages) + 1))
    selected: list[int] = []
    seen: set[int] = set()
    for token in spec.split(","):
        part = token.strip()
        if not part:
            continue
        if "-" in part:
            start_s, end_s = part.split("-", 1)
            start, end = int(start_s.strip()), int(end_s.strip())
            if start > end:
                start, end = end, start
            rng = range(max(1, start), min(total_pages, end) + 1)
        else:
            page = int(part)
            rng = [page] if 1 <= page <= total_pages else []
        for p in rng:
            if p not in seen:
                seen.add(p)
                selected.append(p)
                if len(selected) >= max_pages:
                    return selected
    return selected


def build_libreoffice_env(profile_dir: Path) -> dict[str, str]:
    env = os.environ.copy()
    env["HOME"] = str(profile_dir)
    xdg_config = profile_dir / "xdg_config"
    xdg_cache = profile_dir / "xdg_cache"
    xdg_config.mkdir(parents=True, exist_ok=True)
    xdg_cache.mkdir(parents=True, exist_ok=True)
    env["XDG_CONFIG_HOME"] = str(xdg_config)
    env["XDG_CACHE_HOME"] = str(xdg_cache)
    if sys.platform == "darwin" and os.path.isdir("/private/tmp"):
        env["TMPDIR"] = "/private/tmp"
        env["TEMP"] = "/private/tmp"
        env["TMP"] = "/private/tmp"
    return env


def _bbox_overlaps_stroked(
    bbox: tuple[float, float, float, float],
    stroked_boxes: list[tuple[float, float, float, float]],
) -> bool:
    x0, y0, x1, y1 = bbox
    area = max(0.01, (x1 - x0) * (y1 - y0))
    for sx0, sy0, sx1, sy1 in stroked_boxes:
        if sy1 < y0 - 1.0 or sy0 > y1 + 1.0:
            continue
        if sx1 < x0 - 1.0 or sx0 > x1 + 1.0:
            continue
        ix0 = max(x0, sx0)
        iy0 = max(y0, sy0)
        ix1 = min(x1, sx1)
        iy1 = min(y1, sy1)
        if ix1 > ix0 and iy1 > iy0:
            inter = (ix1 - ix0) * (iy1 - iy0)
            if inter / area >= 0.25 or inter / max(0.01, (sx1 - sx0) * (sy1 - sy0)) >= 0.5:
                return True
    return False


def collect_stroked_text_bboxes(page: Any) -> list[tuple[float, float, float, float]]:
    """Detect stroke-based faux-bold text spans (common for Word-exported CJK SimSun/KaiTi PDFs)."""
    boxes: list[tuple[float, float, float, float]] = []
    try:
        trace = page.get_texttrace()
    except Exception:
        return boxes
    for entry in trace:
        try:
            render_type = int(entry.get("type", 0))
            linewidth = float(entry.get("linewidth", 0.0) or 0.0)
            if render_type in (1, 2) and linewidth > 0.05:
                b = entry.get("bbox")
                if b and len(b) == 4:
                    boxes.append((float(b[0]), float(b[1]), float(b[2]), float(b[3])))
        except Exception:
            continue
    return boxes


def extract_page_borders(
    drawings: list[dict[str, Any]],
    *,
    max_h: int = 40,
    max_v: int = 24,
) -> tuple[list[list[float]], list[list[float]]]:
    """Extract major horizontal and vertical border rules from vector lines and thin filled rects."""
    raw_h: list[tuple[float, float, float]] = []
    raw_v: list[tuple[float, float, float]] = []
    for d in drawings:
        for item in d.get("items", []):
            kind = item[0]
            if kind == "re":
                r = item[1]
                w = float(r.width)
                h = float(r.height)
                if w > 60.0 and h < 3.0:
                    raw_h.append((round(float(r.y0), 1), round(float(r.x0), 1), round(float(r.x1), 1)))
                elif h > 15.0 and w < 3.0:
                    raw_v.append((round(float(r.x0), 1), round(float(r.y0), 1), round(float(r.y1), 1)))
            elif kind == "l":
                p1, p2 = item[1], item[2]
                dx = abs(float(p1.x) - float(p2.x))
                dy = abs(float(p1.y) - float(p2.y))
                if dx > 60.0 and dy < 1.5:
                    raw_h.append(
                        (
                            round((float(p1.y) + float(p2.y)) / 2.0, 1),
                            round(min(float(p1.x), float(p2.x)), 1),
                            round(max(float(p1.x), float(p2.x)), 1),
                        )
                    )
                elif dy > 15.0 and dx < 1.5:
                    raw_v.append(
                        (
                            round((float(p1.x) + float(p2.x)) / 2.0, 1),
                            round(min(float(p1.y), float(p2.y)), 1),
                            round(max(float(p1.y), float(p2.y)), 1),
                        )
                    )

    raw_h.sort()
    merged_h: list[list[float]] = []
    for y, x0, x1 in raw_h:
        if merged_h and abs(y - merged_h[-1][0]) < 1.5 and x0 <= merged_h[-1][2] + 3.0:
            merged_h[-1][1] = min(merged_h[-1][1], x0)
            merged_h[-1][2] = max(merged_h[-1][2], x1)
        else:
            merged_h.append([y, x0, x1])

    raw_v.sort()
    merged_v: list[list[float]] = []
    for x, y0, y1 in raw_v:
        if merged_v and abs(x - merged_v[-1][0]) < 1.5 and y0 <= merged_v[-1][2] + 3.0:
            merged_v[-1][1] = min(merged_v[-1][1], y0)
            merged_v[-1][2] = max(merged_v[-1][2], y1)
        else:
            merged_v.append([x, y0, y1])

    return merged_h[:max_h], merged_v[:max_v]


def extract_page_tables(page: Any, *, full: bool = False) -> list[dict[str, Any]]:
    tables_out: list[dict[str, Any]] = []
    try:
        found = page.find_tables()
    except Exception:
        return tables_out
    for tbl in getattr(found, "tables", []) or []:
        try:
            raw_rows = tbl.extract() or []
            row_limit = len(raw_rows) if full else 8
            preview_rows = [
                [
                    strip_xml_control_chars(str(cell)).strip()[:80] if cell is not None else ""
                    for cell in row
                ]
                for row in raw_rows[:row_limit]
            ]
            tables_out.append(
                {
                    "bbox": [round(float(v), 1) for v in tbl.bbox],
                    "rowCount": int(tbl.row_count),
                    "colCount": int(tbl.col_count),
                    "previewRows": preview_rows,
                    "truncatedRows": max(0, len(raw_rows) - len(preview_rows)),
                }
            )
        except Exception:
            continue
    return tables_out


def cmd_pdf_inspect(args: argparse.Namespace) -> int:
    input_path = Path(args.input).resolve()
    if not input_path.is_file():
        raise FileNotFoundError(f"PDF not found: {input_path}")

    max_pages = max(1, min(60, int(args.max_pages)))
    detail = getattr(args, "detail", "summary") or "summary"
    output_arg = getattr(args, "output", None)
    try:
        import pymupdf  # type: ignore[import-untyped]
    except ImportError:
        pymupdf = None  # type: ignore[assignment]

    if pymupdf is not None:
        doc = pymupdf.open(str(input_path))
        try:
            total_pages = len(doc)
            selected = parse_pdf_page_spec(args.pages, total_pages, max_pages)
            pages_out: list[dict[str, Any]] = []
            for page_num in selected:
                page = doc[page_num - 1]
                rect = page.rect
                raw_dict = page.get_text("dict", sort=True)
                stroked_boxes = collect_stroked_text_bboxes(page)
                font_sizes: dict[str, set[float]] = {}
                blocks_out: list[dict[str, Any]] = []
                compact_lines: list[dict[str, Any]] = []
                for blk in raw_dict.get("blocks", []):
                    if blk.get("type") != 0:
                        continue
                    lines_out: list[dict[str, Any]] = []
                    for line in blk.get("lines", []):
                        spans_text: list[str] = []
                        bold_segments: list[str] = []
                        non_ws_spans = 0
                        bold_spans = 0
                        primary_font = ""
                        primary_size = 0.0
                        for span in line.get("spans", []):
                            txt = strip_xml_control_chars(str(span.get("text", "")))
                            if not txt:
                                continue
                            fname = str(span.get("font", "")).split("+")[-1]
                            fsize = round(float(span.get("size", 0.0)), 1)
                            flags = int(span.get("flags", 0))
                            sb = span.get("bbox")
                            span_box = (
                                (float(sb[0]), float(sb[1]), float(sb[2]), float(sb[3]))
                                if sb and len(sb) == 4
                                else None
                            )
                            is_span_bold = (
                                bool(flags & 16)
                                or "bold" in fname.lower()
                                or (
                                    span_box is not None
                                    and bool(stroked_boxes)
                                    and _bbox_overlaps_stroked(span_box, stroked_boxes)
                                )
                            )
                            if fname:
                                font_sizes.setdefault(fname, set()).add(fsize)
                            if txt.strip():
                                non_ws_spans += 1
                                if not primary_font:
                                    primary_font = fname
                                    primary_size = fsize
                                if is_span_bold:
                                    bold_spans += 1
                                    if bold_segments and spans_text and spans_text[-1] == bold_segments[-1]:
                                        bold_segments[-1] += txt
                                    else:
                                        bold_segments.append(txt.strip())
                            spans_text.append(txt)
                        joined = "".join(spans_text).rstrip()
                        if not joined:
                            continue
                        lb = [round(float(x), 1) for x in line.get("bbox", [0, 0, 0, 0])]
                        line_bold = non_ws_spans > 0 and bold_spans == non_ws_spans
                        partial_bold = [seg for seg in bold_segments if seg] if (bold_spans > 0 and not line_bold) else []
                        if detail == "blocks":
                            entry: dict[str, Any] = {
                                "text": joined,
                                "bbox": lb,
                                "font": primary_font,
                                "sizePt": primary_size,
                                "bold": line_bold,
                            }
                            if partial_bold:
                                entry["boldSpans"] = partial_bold
                            lines_out.append(entry)
                        else:
                            compact_entry: dict[str, Any] = {
                                "y": lb[1],
                                "x": lb[0],
                                "sz": primary_size,
                                "font": primary_font,
                                "text": joined,
                            }
                            if line_bold:
                                compact_entry["bold"] = True
                            elif partial_bold:
                                compact_entry["boldSpans"] = partial_bold
                            compact_lines.append(compact_entry)
                    if detail == "blocks" and lines_out:
                        blocks_out.append(
                            {
                                "bbox": [round(float(x), 1) for x in blk.get("bbox", [0, 0, 0, 0])],
                                "lines": lines_out,
                            }
                        )
                drawings = page.get_drawings()
                h_lines, v_lines = extract_page_borders(
                    drawings,
                    max_h=200 if detail == "blocks" else 40,
                    max_v=100 if detail == "blocks" else 24,
                )
                tables = extract_page_tables(page, full=(detail == "blocks"))
                page_obj: dict[str, Any] = {
                    "pageNumber": page_num,
                    "widthPt": round(float(rect.width), 2),
                    "heightPt": round(float(rect.height), 2),
                    "fonts": [
                        {"name": name, "sizesPt": sorted(sizes)}
                        for name, sizes in sorted(font_sizes.items())
                    ],
                    "drawingCount": len(drawings),
                    "hLines": h_lines,
                    "vLines": v_lines,
                    "tables": tables,
                }
                if detail == "blocks":
                    page_obj["blocks"] = blocks_out
                else:
                    page_obj["lines"] = compact_lines
                pages_out.append(page_obj)
            payload = {
                "input": str(input_path),
                "engine": "pymupdf",
                "detail": detail,
                "pageCount": total_pages,
                "inspectedPages": pages_out,
            }
            if output_arg:
                out_file = Path(output_arg).resolve()
                out_file.parent.mkdir(parents=True, exist_ok=True)
                out_file.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
                emit_json(
                    {
                        "input": str(input_path),
                        "output": str(out_file),
                        "engine": "pymupdf",
                        "pageCount": total_pages,
                        "pagesWritten": len(pages_out),
                        "summary": [
                            {
                                "pageNumber": pg["pageNumber"],
                                "lines": len(pg.get("lines", [])) if detail != "blocks" else sum(len(b["lines"]) for b in pg.get("blocks", [])),
                                "tables": len(pg.get("tables", [])),
                                "hLines": len(pg.get("hLines", [])),
                                "vLines": len(pg.get("vLines", [])),
                            }
                            for pg in pages_out
                        ],
                    }
                )
            elif detail == "summary":
                print(json.dumps(payload, ensure_ascii=False, separators=(",", ":")))
            else:
                emit_json(payload)
            return 0
        finally:
            doc.close()

    import pypdfium2 as pdfium  # type: ignore[import-untyped]

    pdf = pdfium.PdfDocument(str(input_path))
    try:
        total_pages = len(pdf)
        selected = parse_pdf_page_spec(args.pages, total_pages, max_pages)
        pages_out = []
        for page_num in selected:
            page = pdf[page_num - 1]
            try:
                w, h = page.get_size()
                text = strip_xml_control_chars(page.get_textpage().get_text_range() or "")
                pages_out.append(
                    {
                        "pageNumber": page_num,
                        "widthPt": round(float(w), 2),
                        "heightPt": round(float(h), 2),
                        "text": text,
                    }
                )
            finally:
                page.close()
        payload = {
            "input": str(input_path),
            "engine": "pypdfium2",
            "pageCount": total_pages,
            "inspectedPages": pages_out,
        }
        if output_arg:
            out_file = Path(output_arg).resolve()
            out_file.parent.mkdir(parents=True, exist_ok=True)
            out_file.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
            emit_json({"input": str(input_path), "output": str(out_file), "engine": "pypdfium2", "pageCount": total_pages, "pagesWritten": len(pages_out)})
        else:
            emit_json(payload)
        return 0
    finally:
        pdf.close()


def cmd_recalc(args: argparse.Namespace) -> int:
    try:
        import openpyxl  # type: ignore[import-untyped]
    except ImportError:
        openpyxl = None  # type: ignore[assignment]

    input_path = Path(args.input).resolve()
    if not input_path.is_file():
        raise FileNotFoundError(f"Workbook not found: {input_path}")

    warnings: list[str] = []
    recalculated = False
    libreoffice_used = False
    inspect_path = input_path

    temp_root = Path(tempfile.mkdtemp(prefix="anywork-recalc-"))
    try:
        soffice = resolve_soffice_executable(args.soffice)
        if soffice and Path(soffice).exists():
            profile_dir = (
                Path(args.profile_dir).resolve()
                if args.profile_dir
                else (temp_root / "lo-profile").resolve()
            )
            profile_dir.mkdir(parents=True, exist_ok=True)
            write_libreoffice_recalc_profile(profile_dir)
            out_dir = (temp_root / "out").resolve()
            out_dir.mkdir(parents=True, exist_ok=True)
            cmd = [
                soffice,
                f"-env:UserInstallation={profile_dir.as_uri()}",
                "--invisible",
                "--headless",
                "--norestore",
                "--nofirststartwizard",
                "--convert-to",
                "xlsx",
                "--outdir",
                str(out_dir),
                str(input_path),
            ]
            proc = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                env=build_libreoffice_env(profile_dir),
                timeout=args.timeout,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            candidate = out_dir / f"{input_path.stem}.xlsx"
            if proc.returncode == 0 and candidate.is_file():
                libreoffice_used = True
                recalculated = True
                inspect_path = candidate
                if args.in_place:
                    shutil.copy2(candidate, input_path)
            else:
                detail = (proc.stderr or proc.stdout or f"exit code {proc.returncode}").strip()
                warnings.append(f"LibreOffice recalculation failed ({detail}); auditing existing cached values.")
        else:
            warnings.append("LibreOffice is unavailable; auditing existing cached values without recalculating formulas.")

        total_formulas = 0
        formula_errors: list[dict[str, Any]] = []
        uncached_formulas = 0

        if openpyxl is not None:
            wb_formulas = openpyxl.load_workbook(inspect_path, data_only=False)
            wb_values = openpyxl.load_workbook(inspect_path, data_only=True)
            for sheet_name in wb_formulas.sheetnames:
                ws_f = wb_formulas[sheet_name]
                ws_v = wb_values[sheet_name]
                for row_f, row_v in zip(ws_f.iter_rows(), ws_v.iter_rows()):
                    for cell_f, cell_v in zip(row_f, row_v):
                        raw_f = cell_f.value
                        raw_v = cell_v.value
                        is_formula = isinstance(raw_f, str) and raw_f.startswith("=")
                        if is_formula:
                            total_formulas += 1
                            if raw_v is None and not recalculated:
                                uncached_formulas += 1
                        if isinstance(raw_v, str) and raw_v.strip() in EXCEL_FORMULA_ERRORS:
                            entry: dict[str, Any] = {
                                "sheet": sheet_name,
                                "cell": cell_f.coordinate,
                                "error": raw_v.strip(),
                            }
                            if is_formula:
                                entry["formula"] = raw_f
                            formula_errors.append(entry)
        else:
            total_formulas, uncached_formulas, formula_errors = audit_xlsx_xml_fallback(
                inspect_path, recalculated
            )

        if uncached_formulas > 0:
            warnings.append(
                f"{uncached_formulas} formula cell(s) have no cached evaluated value; install LibreOffice to recalculate."
            )

        emit_json(
            {
                "recalculated": recalculated,
                "libreOfficeUsed": libreoffice_used,
                "totalFormulas": total_formulas,
                "errorsFound": len(formula_errors),
                "formulaErrors": formula_errors,
                "warnings": warnings,
            }
        )
        return 0
    finally:
        shutil.rmtree(temp_root, ignore_errors=True)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="AnyWork OOXML & Excel audit helper")
    sub = parser.add_subparsers(dest="command", required=True)

    p_unpack = sub.add_parser("unpack", help="Safely unpack an OOXML archive to a directory")
    p_unpack.add_argument("input")
    p_unpack.add_argument("output_dir")
    p_unpack.add_argument("--no-pretty", action="store_true")
    p_unpack.set_defaults(func=cmd_unpack)

    p_merge = sub.add_parser("merge-runs", help="Merge fragmented text runs in unpacked DOCX/PPTX")
    p_merge.add_argument("unpacked_dir")
    p_merge.set_defaults(func=cmd_merge_runs)

    p_add = sub.add_parser("add-slide", help="Duplicate a slide in an unpacked PPTX with full bookkeeping")
    p_add.add_argument("unpacked_dir")
    p_add.add_argument("source_slide")
    p_add.add_argument("--after", default=None)
    p_add.set_defaults(func=cmd_add_slide)

    p_clean = sub.add_parser("clean", help="Remove orphaned slides, media, and content types")
    p_clean.add_argument("unpacked_dir")
    p_clean.set_defaults(func=cmd_clean)

    p_val = sub.add_parser("validate", help="Validate OOXML package or unpacked directory")
    p_val.add_argument("target")
    p_val.add_argument("--strict", action="store_true")
    p_val.add_argument(
        "--original",
        default=None,
        help="Optional source OOXML file/dir to baseline inherited element-order errors and warnings",
    )
    p_val.add_argument(
        "--author",
        default=None,
        help="Optional tracked-changes author name (requires --original; DOCX only) to flag untracked edits",
    )
    p_val.set_defaults(func=cmd_validate)

    p_fix = sub.add_parser(
        "fix-order",
        help="Normalize ECMA-376 child element ordering and align top-level table widths in an unpacked DOCX",
    )
    p_fix.add_argument("unpacked_dir")
    p_fix.set_defaults(func=cmd_fix_order)

    p_comment = sub.add_parser(
        "comment",
        help="Add a comment or threaded reply across all 6 DOCX comment parts in an unpacked directory",
    )
    p_comment.add_argument("unpacked_dir")
    p_comment.add_argument("text")
    p_comment.add_argument("--author", default="AnyWork")
    p_comment.add_argument("--initials", default=None)
    p_comment.add_argument("--parent", type=int, default=None)
    p_comment.set_defaults(func=cmd_comment)

    p_pack = sub.add_parser("pack", help="Validate and pack an unpacked OOXML directory")
    p_pack.add_argument("unpacked_dir")
    p_pack.add_argument("output")
    p_pack.add_argument("--skip-validate", action="store_true")
    p_pack.set_defaults(func=cmd_pack)

    p_text = sub.add_parser("slide-text", help="Extract slide text & notes in presentation order")
    p_text.add_argument("input")
    p_text.set_defaults(func=cmd_slide_text)

    p_recalc = sub.add_parser("recalc", help="Recalculate XLSX formulas via LibreOffice and audit errors")
    p_recalc.add_argument("input")
    p_recalc.add_argument("--soffice", default=None)
    p_recalc.add_argument("--profile-dir", default=None)
    p_recalc.add_argument("--in-place", action="store_true")
    p_recalc.add_argument("--timeout", type=int, default=60)
    p_recalc.set_defaults(func=cmd_recalc)

    p_pdf = sub.add_parser("pdf-inspect", help="Inspect PDF page geometry, fonts, faux-bold, tables, borders, and text")
    p_pdf.add_argument("input")
    p_pdf.add_argument("--pages", default=None)
    p_pdf.add_argument("--max-pages", type=int, default=20)
    p_pdf.add_argument("--detail", choices=["summary", "blocks"], default="summary")
    p_pdf.add_argument("--output", "-o", default=None, help="Optional file path to write full JSON and print compact summary to stdout")
    p_pdf.set_defaults(func=cmd_pdf_inspect)

    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    return int(args.func(args))


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print(json.dumps({"error": str(exc)}), file=sys.stderr)
        sys.exit(2)
`;

export const RENDER_PREVIEW_SCRIPT = `#!/usr/bin/env python3
"""AnyWork cross-platform Office & PDF visual preview renderer (LibreOffice + pypdfium2 + Pillow)."""

from __future__ import annotations

import argparse
import glob
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path
from typing import Any


def normalize_macos_tmpdir_for_soffice() -> None:
    if sys.platform != "darwin" or not os.path.isdir("/private/tmp"):
        return
    tmpdir = os.environ.get("TMPDIR", "")
    tmpdir_norm = os.path.realpath(tmpdir.rstrip(os.sep) or tmpdir) if tmpdir else ""
    if tmpdir_norm != "/private/tmp":
        os.environ["TMPDIR"] = "/private/tmp"
        os.environ["TEMP"] = "/private/tmp"
        os.environ["TMP"] = "/private/tmp"
        tempfile.tempdir = "/private/tmp"


def build_lo_env(profile_dir: Path) -> dict[str, str]:
    normalize_macos_tmpdir_for_soffice()
    env = os.environ.copy()
    env["HOME"] = str(profile_dir)
    xdg_config = profile_dir / "xdg_config"
    xdg_cache = profile_dir / "xdg_cache"
    xdg_config.mkdir(parents=True, exist_ok=True)
    xdg_cache.mkdir(parents=True, exist_ok=True)
    env["XDG_CONFIG_HOME"] = str(xdg_config)
    env["XDG_CACHE_HOME"] = str(xdg_cache)
    return env


def make_renderable_ooxml_copy(
    input_path: Path,
) -> tuple[Path, Path | None]:
    """Repair OOXML archives containing Windows backslash ZIP member names before LibreOffice reads them."""
    if input_path.suffix.lower() not in (".docx", ".docm", ".dotx", ".dotm", ".pptx", ".pptm", ".xlsx", ".xlsm"):
        return input_path, None
    try:
        with zipfile.ZipFile(input_path, "r") as zf:
            infos = zf.infolist()
            normalized_names = [info.filename.replace("\\\\", "/") for info in infos]
            if not any(info.filename != norm for info, norm in zip(infos, normalized_names)):
                return input_path, None
            temp_dir = Path(tempfile.mkdtemp(prefix="anywork-ooxml-norm-")).resolve()
            repaired_path = temp_dir / input_path.name
            seen: set[str] = set()
            with zipfile.ZipFile(repaired_path, "w") as zout:
                for info, norm in zip(infos, normalized_names):
                    if norm in seen:
                        continue
                    seen.add(norm)
                    cloned = zipfile.ZipInfo(filename=norm, date_time=info.date_time)
                    cloned.comment = info.comment
                    cloned.extra = info.extra
                    cloned.internal_attr = info.internal_attr
                    cloned.external_attr = info.external_attr
                    cloned.create_system = info.create_system
                    cloned.compress_type = info.compress_type
                    zout.writestr(cloned, zf.read(info.filename))
            return repaired_path, temp_dir
    except Exception:
        return input_path, None


def _find_nonempty_pdf(out_dir: Path, expected_stem: str) -> Path | None:
    candidate = out_dir / f"{expected_stem}.pdf"
    if candidate.is_file() and candidate.stat().st_size > 0:
        return candidate
    matches = sorted(
        (Path(p) for p in glob.glob(str(out_dir / "*.pdf"))),
        key=lambda p: p.stat().st_mtime if p.exists() else 0.0,
        reverse=True,
    )
    for m in matches:
        if m.is_file() and m.stat().st_size > 0:
            return m
    return None


def convert_office_to_pdf(
    soffice_bin: str,
    input_path: Path,
    profile_dir: Path,
    out_dir: Path,
    timeout: int,
) -> Path:
    env = build_lo_env(profile_dir)
    profile_arg = f"-env:UserInstallation={profile_dir.as_uri()}"
    logs: list[str] = []

    def _run_lo(target_fmt: str, target_dir: Path, src: Path) -> subprocess.CompletedProcess[str]:
        cmd = [
            soffice_bin,
            profile_arg,
            "--invisible",
            "--headless",
            "--norestore",
            "--nofirststartwizard",
            "--convert-to",
            target_fmt,
            "--outdir",
            str(target_dir),
            str(src),
        ]
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            env=env,
            timeout=timeout,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        detail = (proc.stderr or proc.stdout).strip()
        logs.append(f"{src.suffix}->{target_fmt} rc={proc.returncode}" + (f": {detail}" if detail else ""))
        return proc

    proc = _run_lo("pdf", out_dir, input_path)
    found = _find_nonempty_pdf(out_dir, input_path.stem)
    if found is not None:
        return found

    # Two-step fallback for Word documents (DOCX -> ODT -> PDF) when direct PDF export fails.
    if input_path.suffix.lower() in (".docx", ".doc", ".docm", ".dotx", ".dotm", ".rtf"):
        odt_dir = profile_dir / "odt-fallback"
        odt_dir.mkdir(parents=True, exist_ok=True)
        _run_lo("odt", odt_dir, input_path)
        odt_path = odt_dir / f"{input_path.stem}.odt"
        if not odt_path.is_file():
            odt_matches = glob.glob(str(odt_dir / "*.odt"))
            if odt_matches:
                odt_path = Path(odt_matches[0])
        if odt_path.is_file() and odt_path.stat().st_size > 0:
            _run_lo("pdf", out_dir, odt_path)
            found = _find_nonempty_pdf(out_dir, odt_path.stem)
            if found is not None:
                return found

    summary = "; ".join(logs)
    if proc.returncode == 0 and not (proc.stderr or proc.stdout).strip():
        summary = (
            f"soffice exited with code 0 without creating '{input_path.stem}.pdf' "
            f"(check sandbox /tmp IPC or LibreOffice profile permissions; {summary})"
        )
    raise RuntimeError(f"LibreOffice PDF conversion failed: {summary}")


def resolve_soffice_executable(explicit: str | None) -> str | None:
    candidates: list[str] = []
    if explicit:
        candidates.append(explicit)
    for env_key in ("ANYWORK_OFFICE_SOFFICE", "ANYWORK_LIBREOFFICE_PATH"):
        val = os.environ.get(env_key, "").strip()
        if val:
            candidates.append(val)
    for bin_name in ("soffice", "libreoffice"):
        found = shutil.which(bin_name)
        if found:
            candidates.append(found)
    if sys.platform == "darwin":
        candidates.extend(
            [
                "/Applications/LibreOffice.app/Contents/MacOS/soffice",
                "/opt/homebrew/bin/soffice",
                "/usr/local/bin/soffice",
            ]
        )
    elif sys.platform == "win32":
        candidates.extend(
            [
                r"C:\\Program Files\\LibreOffice\\program\\soffice.com",
                r"C:\\Program Files (x86)\\LibreOffice\\program\\soffice.com",
            ]
        )
    else:
        candidates.extend(["/usr/bin/soffice", "/usr/local/bin/soffice", "/snap/bin/libreoffice"])
    for candidate in candidates:
        if candidate and Path(candidate).exists():
            return candidate
    return None

OFFICE_CONVERTIBLE_EXTENSIONS = {
    ".pptx",
    ".ppt",
    ".docx",
    ".doc",
    ".xlsx",
    ".xls",
    ".odp",
    ".odt",
    ".ods",
    ".rtf",
}


def parse_page_spec(spec: str | None, total_pages: int, max_pages: int) -> list[int]:
    if total_pages <= 0:
        return []
    if not spec or not spec.strip():
        return list(range(1, min(total_pages, max_pages) + 1))

    selected: list[int] = []
    seen: set[int] = set()
    for token in spec.split(","):
        part = token.strip()
        if not part:
            continue
        if "-" in part:
            start_s, end_s = part.split("-", 1)
            start = int(start_s.strip())
            end = int(end_s.strip())
            if start > end:
                start, end = end, start
            rng = range(max(1, start), min(total_pages, end) + 1)
        else:
            page = int(part)
            rng = [page] if 1 <= page <= total_pages else []
        for p in rng:
            if p not in seen:
                seen.add(p)
                selected.append(p)
                if len(selected) >= max_pages:
                    return selected
    return selected


def build_montage(page_entries: list[dict[str, Any]], output_path: Path) -> Path | None:
    if not page_entries:
        return None
    from PIL import Image, ImageDraw

    thumb_w = 640
    cols = 2 if len(page_entries) <= 4 else 3
    padding = 20
    header_h = 28

    thumbs: list[tuple[int, Image.Image]] = []
    max_thumb_h = 0
    for entry in page_entries:
        with Image.open(entry["path"]) as img:
            rgb = img.convert("RGB")
            ratio = thumb_w / max(1, rgb.width)
            thumb_h = max(1, int(round(rgb.height * ratio)))
            resized = rgb.resize((thumb_w, thumb_h), Image.Resampling.LANCZOS)
            max_thumb_h = max(max_thumb_h, thumb_h)
            thumbs.append((int(entry["pageNumber"]), resized))

    rows = math.ceil(len(thumbs) / cols)
    cell_w = thumb_w + padding
    cell_h = max_thumb_h + header_h + padding
    canvas_w = cols * cell_w + padding
    canvas_h = rows * cell_h + padding
    canvas = Image.new("RGB", (canvas_w, canvas_h), (242, 244, 247))
    draw = ImageDraw.Draw(canvas)

    for idx, (page_num, thumb) in enumerate(thumbs):
        row = idx // cols
        col = idx % cols
        x = padding + col * cell_w
        y = padding + row * cell_h
        draw.rectangle([x, y, x + thumb_w, y + header_h - 4], fill=(31, 41, 55))
        draw.text((x + 10, y + 6), f"Page {page_num}", fill=(255, 255, 255))
        img_y = y + header_h
        draw.rectangle(
            [x - 1, img_y - 1, x + thumb.width, img_y + thumb.height],
            outline=(203, 213, 225),
            width=1,
        )
        canvas.paste(thumb, (x, img_y))

    canvas.save(output_path, format="PNG", optimize=True)
    return output_path


def main() -> int:
    parser = argparse.ArgumentParser(description="Render Office document or PDF pages to PNG")
    parser.add_argument("input")
    parser.add_argument("--output-dir", "--outdir", dest="output_dir", required=True)
    parser.add_argument("--soffice", default=None)
    parser.add_argument("--profile-dir", default=None)
    parser.add_argument("--pages", default=None)
    parser.add_argument("--dpi", type=int, default=150)
    parser.add_argument("--max-pages", type=int, default=12)
    parser.add_argument("--montage", action="store_true")
    parser.add_argument("--pdf-only", action="store_true", help="Convert to PDF and report pageCount/pdfPath without rasterizing PNGs")
    parser.add_argument("--timeout", type=int, default=60)
    args = parser.parse_args()

    input_path = Path(args.input).resolve()
    if not input_path.is_file():
        raise FileNotFoundError(f"Input file not found: {input_path}")

    out_dir = Path(args.output_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    ext = input_path.suffix.lower()
    warnings: list[str] = []
    libreoffice_used = False

    temp_profile: Path | None = None
    repaired_dir: Path | None = None
    try:
        if ext == ".pdf":
            pdf_path = input_path
        elif ext in OFFICE_CONVERTIBLE_EXTENSIONS:
            soffice_bin = resolve_soffice_executable(args.soffice)
            if not soffice_bin:
                raise RuntimeError(
                    "LibreOffice executable is required to render Office documents to PNG."
                )
            if args.profile_dir:
                profile_dir = Path(args.profile_dir).resolve()
                profile_dir.mkdir(parents=True, exist_ok=True)
            else:
                normalize_macos_tmpdir_for_soffice()
                temp_profile = Path(tempfile.mkdtemp(prefix="anywork-lo-profile-")).resolve()
                profile_dir = temp_profile

            if ext in (".xlsx", ".xls", ".ods"):
                user_dir = profile_dir / "user"
                user_dir.mkdir(parents=True, exist_ok=True)
                xcu_path = user_dir / "registrymodifications.xcu"
                if not xcu_path.exists():
                    xcu_path.write_text(
                        """<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <item oor:path="/org.openoffice.Office.Calc/Formula/Load">
    <prop oor:name="OOXMLRecalcMode" oor:op="fuse"><value>0</value></prop>
  </item>
  <item oor:path="/org.openoffice.Office.Calc/Formula/Load">
    <prop oor:name="ODFRecalcMode" oor:op="fuse"><value>0</value></prop>
  </item>
</oor:items>
""",
                        encoding="utf-8",
                    )

            render_input_path, repaired_dir = make_renderable_ooxml_copy(input_path)
            pdf_path = convert_office_to_pdf(
                soffice_bin=soffice_bin,
                input_path=render_input_path,
                profile_dir=profile_dir,
                out_dir=out_dir,
                timeout=args.timeout,
            )
            libreoffice_used = True
        else:
            raise ValueError(f"Unsupported document extension for preview rendering: '{ext}'")

        dpi = max(72, min(300, int(args.dpi)))
        scale = dpi / 72.0
        max_pages = max(1, min(40, int(args.max_pages)))

        import pypdfium2 as pdfium  # type: ignore[import-untyped]

        doc = pdfium.PdfDocument(str(pdf_path))
        try:
            total_pages = len(doc)
            rendered: list[dict[str, Any]] = []
            if not args.pdf_only:
                selected_pages = parse_page_spec(args.pages, total_pages, max_pages)
                if total_pages > len(selected_pages) and not args.pages:
                    warnings.append(
                        f"Document has {total_pages} pages; rendered first {len(selected_pages)} pages. Pass pages='...' to inspect additional pages."
                    )

                for page_num in selected_pages:
                    page = doc[page_num - 1]
                    try:
                        bitmap = page.render(scale=scale)
                        pil_image = bitmap.to_pil()
                        png_path = out_dir / f"page-{page_num:03d}.png"
                        pil_image.save(png_path, format="PNG", optimize=True)
                        rendered.append(
                            {
                                "pageNumber": page_num,
                                "path": str(png_path),
                                "width": pil_image.width,
                                "height": pil_image.height,
                            }
                        )
                    finally:
                        page.close()
        finally:
            doc.close()

        montage_path: str | None = None
        if not args.pdf_only and args.montage and rendered:
            built = build_montage(rendered, out_dir / "montage.png")
            if built is not None:
                montage_path = str(built)

        print(
            json.dumps(
                {
                    "input": str(input_path),
                    "pdfPath": str(pdf_path),
                    "pageCount": total_pages,
                    "renderedPages": rendered,
                    "montagePath": montage_path,
                    "libreOfficeUsed": libreoffice_used,
                    "warnings": warnings,
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        return 0
    finally:
        if temp_profile is not None and temp_profile.exists():
            shutil.rmtree(temp_profile, ignore_errors=True)
        if repaired_dir is not None and repaired_dir.exists():
            shutil.rmtree(repaired_dir, ignore_errors=True)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print(json.dumps({"error": str(exc)}), file=sys.stderr)
        sys.exit(2)
`;
