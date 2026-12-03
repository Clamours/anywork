import { OFFICE_RUNTIME_PYTHON_PACKAGES } from "@t3tools/contracts";

/**
 * Embedded Python helper scripts materialized into `<baseDir>/runtimes/office/scripts/`.
 * Kept inline so dev, `dist/bin.mjs`, Node SEA, and Electron share identical scripts.
 */

export const OFFICE_RUNTIME_SCRIPTS_VERSION = "1.3.0";

export { OFFICE_RUNTIME_PYTHON_PACKAGES };

export const OOXML_TOOL_SCRIPT_NAME = "ooxml_tool.py";
export const RENDER_PREVIEW_SCRIPT_NAME = "render_preview.py";

export const OOXML_TOOL_SCRIPT = `#!/usr/bin/env python3
"""AnyWork deterministic OOXML & Excel audit helper (cross-platform)."""

from __future__ import annotations

import argparse
import json
import os
import posixpath
import re
import shutil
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
A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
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


def validate_package_parts(parts: dict[str, bytes]) -> dict[str, Any]:
    errors: list[str] = []
    warnings: list[str] = []
    stats: dict[str, int] = {
        "totalParts": len(parts),
        "xmlParts": 0,
        "relsParts": 0,
    }

    if "[Content_Types].xml" not in parts:
        errors.append("Missing required [Content_Types].xml.")
    if "_rels/.rels" not in parts:
        errors.append("Missing required _rels/.rels.")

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
            errors.append(f"Malformed XML in '{name}': {exc}")

    # Check [Content_Types].xml Override targets exist.
    ct_root = parsed_xml.get("[Content_Types].xml")
    if ct_root is not None:
        for el in ct_root:
            if el.tag == f"{{{CT_NS}}}Override":
                part_name = el.attrib.get("PartName", "").lstrip("/")
                if part_name and part_name not in parts:
                    errors.append(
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
                errors.append(f"Relationship in '{rels_name}' is missing an Id attribute.")
            elif rid in seen_rids:
                errors.append(f"Duplicate relationship Id '{rid}' in '{rels_name}'.")
            seen_rids.add(rid)
            if rel.attrib.get("TargetMode", "").lower() == "external":
                continue
            raw_target = rel.attrib.get("Target", "")
            resolved = resolve_rel_target(rels_name, raw_target)
            if resolved is None:
                continue
            if resolved.startswith("../") or resolved == "..":
                errors.append(
                    f"Relationship '{rid}' in '{rels_name}' resolves outside package: '{raw_target}'."
                )
            elif resolved not in parts:
                errors.append(
                    f"Broken relationship '{rid}' in '{rels_name}' -> missing target '{resolved}'."
                )
            if rel.attrib.get("Type") == NOTES_REL_TYPE and resolved in parts:
                notes_owners.setdefault(resolved, []).append(rels_name)

    for notes_part, owners in sorted(notes_owners.items()):
        if len(owners) > 1:
            errors.append(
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
                    errors.append(f"Duplicate slide id '{sid}' in ppt/presentation.xml.")
                seen_slide_ids.add(sid)
                if rid not in rid_map:
                    errors.append(f"Slide id '{sid}' references missing relationship '{rid}'.")
                elif rid_map[rid] not in parts:
                    errors.append(f"Slide id '{sid}' points to missing part '{rid_map[rid]}'.")
    elif "word/document.xml" in parts:
        detected_format = "docx"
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
                    errors.append(f"Sheet '{sheet_name}' references missing relationship '{rid}'.")

    return {
        "format": detected_format,
        "valid": len(errors) == 0,
        "errors": errors,
        "warnings": warnings,
        "stats": stats,
    }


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

    result = {"target": str(target), **validate_package_parts(parts)}
    emit_json(result)
    if args.strict and not result["valid"]:
        return 1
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
    p_val.set_defaults(func=cmd_validate)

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

from PIL import Image, ImageDraw
import pypdfium2 as pdfium  # type: ignore[import-untyped]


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
