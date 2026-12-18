from __future__ import annotations

import re
from typing import Any, Dict, List, Optional

_REF = re.compile(r"#(\d+)")
_NAME = re.compile(r"'([^']*)'")
_LENGTH = re.compile(r"(?:POSITIVE_)?LENGTH_MEASURE\(\s*(-?[\d.]+(?:[eE][+-]?\d+)?)\s*\)")
_LABEL_VALUE = re.compile(r"^([A-Za-z]+)\d+@.+?\((-?[\d.]+)\)(?:-\d+)?$")
_DATUM_LABEL = re.compile(r"^Datum\d+@(.+)\(([A-Z])\)$")
_MM_PER_SI_PREFIX = {".MILLI.": 1.0, ".CENTI.": 10.0, ".KILO.": 1e6, ".MICRO.": 1e-3}


def _statements(step_text: str) -> Dict[int, str]:
    start = step_text.find("DATA;")
    body = step_text[start + 5:] if start >= 0 else step_text
    out: Dict[int, str] = {}
    for raw in body.split(";"):
        m = re.match(r"^\s*#(\d+)\s*=\s*(.*)$", raw, re.S)
        if m:
            out[int(m.group(1))] = re.sub(r"\s+", " ", m.group(2)).strip()
    return out


def _unit_mm(entities: Dict[int, str], unit_id: int) -> Optional[float]:
    text = entities.get(unit_id, "")
    if "SI_UNIT" in text and "METRE" in text:
        prefix = re.search(r"SI_UNIT\(\s*(\.[A-Z]+\.|\$)\s*,", text)
        key = prefix.group(1) if prefix else "$"
        return 1000.0 if key == "$" else _MM_PER_SI_PREFIX.get(key)
    if "CONVERSION_BASED_UNIT" in text and "INCH" in text.upper():
        return 25.4
    return None


def _length_mm(entities: Dict[int, str], statement_id: int) -> Optional[float]:
    text = entities.get(statement_id, "")
    value = _LENGTH.search(text)
    unit_ref = _REF.search(text[value.end():]) if value else None
    if not value or not unit_ref:
        return None
    per_unit = _unit_mm(entities, int(unit_ref.group(1)))
    return float(value.group(1)) * per_unit if per_unit is not None else None


def _callout_of_semantic_item(E: Dict[int, str]) -> Dict[int, str]:
    callouts = {i: (_NAME.search(e) or [None, ""])[1] for i, e in E.items() if e.startswith("DRAUGHTING_CALLOUT")}
    out: Dict[int, str] = {}
    for e in E.values():
        if not e.startswith("DRAUGHTING_MODEL_ITEM_ASSOCIATION"):
            continue
        refs = [int(x) for x in _REF.findall(e)]
        for r in refs[1:]:
            if r in callouts:
                out[refs[0]] = callouts[r]
                break
    return out


def read_step_dimensions(step_text: str) -> Dict[str, Any]:
    E = _statements(step_text)
    callout_of = _callout_of_semantic_item(E)
    unresolved: List[str] = []

    bounds: Dict[int, tuple] = {}
    for i, e in E.items():
        if not e.startswith("PLUS_MINUS_TOLERANCE"):
            continue
        refs = [int(x) for x in _REF.findall(e)]
        value_refs = [int(x) for x in _REF.findall(E.get(refs[0], ""))] if len(refs) >= 2 else []
        lo = _length_mm(E, value_refs[0]) if len(value_refs) >= 2 else None
        hi = _length_mm(E, value_refs[1]) if len(value_refs) >= 2 else None
        if lo is None or hi is None:
            unresolved.append(f"#{i} PLUS_MINUS_TOLERANCE: bounds are not a resolvable length")
            continue
        bounds[refs[1]] = (round(lo, 6), round(hi, 6))

    representation_of: Dict[int, List[int]] = {}
    for e in E.values():
        if e.startswith("DIMENSIONAL_CHARACTERISTIC_REPRESENTATION"):
            refs = [int(x) for x in _REF.findall(e)]
            if len(refs) >= 2:
                representation_of[refs[0]] = refs[1:]

    dimensions: List[Dict[str, Any]] = []
    for i, e in E.items():
        if not e.startswith("DIMENSIONAL_SIZE"):
            continue
        kind = ((_NAME.search(e) or [None, ""])[1]).strip().lower() or "size"
        nominal: Optional[float] = None
        basic = False
        for rep in representation_of.get(i, []):
            for item in (int(x) for x in _REF.findall(E.get(rep, ""))):
                text = E.get(item, "")
                if nominal is None and "LENGTH_MEASURE" in text:
                    nominal = _length_mm(E, item)
                if "DESCRIPTIVE_REPRESENTATION_ITEM" in text and "theoretical" in text:
                    basic = True
        if nominal is None:
            unresolved.append(f"#{i} DIMENSIONAL_SIZE '{kind}': nominal is not a resolvable length")
            continue
        lower, upper = bounds.get(i, (None, None))
        dimensions.append({
            "callout": callout_of.get(i), "kind": kind, "nominal_mm": round(nominal, 6),
            "lower_mm": lower, "upper_mm": upper, "basic": basic,
        })

    datums: List[Dict[str, Any]] = []
    presentation_only: List[Dict[str, Any]] = []
    semantic_callouts = set(callout_of.values())
    for e in E.values():
        if not e.startswith("DRAUGHTING_CALLOUT"):
            continue
        name = (_NAME.search(e) or [None, ""])[1]
        d = _DATUM_LABEL.match(name)
        if d:
            datums.append({"letter": d.group(2), "feature": d.group(1), "callout": name})
            continue
        v = _LABEL_VALUE.match(name)
        if v and name not in semantic_callouts:
            presentation_only.append({"callout": name, "kind": v.group(1).lower(), "nominal_mm": float(v.group(2))})
    return {"dimensions": dimensions, "datums": datums, "presentation_only": presentation_only, "unresolved": unresolved}


_FEATURE_OF_LABEL = re.compile(r"^[^@]*@(.+?)(?:\([^()]*\))?(?:-\d+)?$")


def cad_feature_of(label: Optional[str]) -> Optional[str]:
    m = _FEATURE_OF_LABEL.match(label or "")
    return m.group(1).strip() if m else None


def build_pmi_items(gdt_callouts: List[Dict[str, Any]], extra: Dict[str, Any]) -> List[Dict[str, Any]]:
    items: List[Dict[str, Any]] = []
    for d in extra.get("dimensions", []):
        items.append({
            "id": f"dimension:{d.get('callout') or len(items)}", "kind": "dimension", "source": "semantic",
            "dimension_kind": d["kind"], "nominal_mm": d["nominal_mm"],
            "lower_mm": d["lower_mm"], "upper_mm": d["upper_mm"], "basic": d["basic"],
            "label": d.get("callout"), "cad_feature": cad_feature_of(d.get("callout")),
        })
    for g in gdt_callouts:
        items.append({
            "id": f"geometric:{g.get('name') or len(items)}", "kind": "geometric", "source": "semantic",
            "type": g["type"], "zone_mm": g["tolerance"], "datum_refs": [],
            "label": g.get("name"), "cad_feature": cad_feature_of(g.get("name")),
            "face_ids": list(g.get("face_ids") or []),
        })
    for d in extra.get("datums", []):
        items.append({
            "id": f"datum:{d['letter']}", "kind": "datum", "source": "label",
            "letter": d["letter"], "label": d["callout"], "cad_feature": d["feature"],
        })
    for p in extra.get("presentation_only", []):
        items.append({
            "id": f"label_only:{p['callout']}", "kind": "label_only", "source": "label",
            "dimension_kind": p["kind"], "nominal_mm": p["nominal_mm"],
            "label": p["callout"], "cad_feature": cad_feature_of(p["callout"]),
        })
    return items
