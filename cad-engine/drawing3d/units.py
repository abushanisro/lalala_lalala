"""The unit contract of the drawing-to-solid reconstruction: what unit a sheet's numbers are printed in, what on the
sheet says so, and the one place where they become millimetres.

The contract, for every stage after the sheet reader:

  * every length `value` of a token of a read sheet is in MILLIMETRES. A token whose number was printed in another
    unit keeps it beside the value: `printed: {"value": 2.0, "unit": "inch"}`.
  * `sheet["units"]` (the record made here) says what the drawing's unit is, what on the sheet says so, and whether
    that can be trusted. Only the reader writes it. The builder and the verifier read it; neither decides a unit.
  * a sheet with no such record was read before this contract: its unit is unknown.

How the unit is decided, from the sheet alone:

  stated    a note states one unit ("ALL DIMENSIONS ARE IN INCHES", "UNITS: MM") and nothing on the sheet says the other
  shown     no note; the title block's scale shows millimetres: at that scale most arrowed dimensions measure, on the
            paper, the value printed on them
  inferred  no note; the title block's scale shows inches. The values are converted, and an engineer confirms it
  unknown   no note, and no stated scale that the dimensions agree with in either unit. The numbers stay as printed
            and are built as millimetres, which is said, never assumed in silence
  conflict  a note states one unit and the scale shows the other
  mixed     notes state both units (dual dimensioning), or a dimension carries another unit of its own

Only `stated` and `shown` are trusted: a solid built from any other sheet stays with an engineer.

The verifier does not take the record's word alone. It measures the built solid against the paper (paper_check): a
solid 25.4 times larger or smaller than the sheet's own scale draws it was built in the wrong unit, whatever the record
says. That check uses the solid, the arrow spans and the title block's scale: none of what the builder sized it from.
"""
from __future__ import annotations

import math
import re
from typing import Any, Iterable, Optional

UNITS_VERSION = "du_1"
MM_PER_INCH = 25.4
MM_PER_UNIT = {"mm": 1.0, "inch": MM_PER_INCH}
TRUSTED = ("stated", "shown")

# A sheet may be printed to fit its page (an A2 drawing on an A3 page is 0.71 of its size, two sizes down 0.5), so the
# paper's millimetres are the printed value only within this band, either way. An inch is 25.4 of them: the band of
# one unit ends far from where the other's begins (2.2 against 11.4), so a dimension is never taken for both.
PAPER_BAND = (0.45, 2.2)
# The scale shows a unit when at least this many dimensions, and this share of them, measure in it on the paper.
SHOWN_MIN = 2
SHOWN_SHARE = 0.75

_NUMBER = r"\d+(?:[.,]\d+)?|[.,]\d+"
_MM = r"MILLIMET(?:ER|RE)S?|MM"
_INCH = r"INCH(?:ES)?"
_EITHER = rf"(?P<unit>{_MM}|{_INCH})"
# What states the unit of a drawing's dimensions. Bounded gaps: sheet text comes from an untrusted PDF.
_DECLARATIONS = (
    # "ALL DIMENSIONS ARE IN INCHES", "DIMS IN MM", "UNLESS OTHERWISE SPECIFIED DIMENSIONS ARE IN MILLIMETERS"
    re.compile(rf"\bDIM(?:ENSION)?S?\b\.?(?P<gap>[^.;:\n]{{0,48}}?)\bIN\s+{_EITHER}\b", re.IGNORECASE),
    # "DIMENSIONS: MM"
    re.compile(rf"\bDIM(?:ENSION)?S?\b\.?\s*[:=\-]\s*{_EITHER}\b", re.IGNORECASE),
    # "UNITS: MM", "UNIT = IN" (a bare "IN" only after a sign: "UNIT IN STOCK" states nothing)
    re.compile(rf"\bUNITS?\b(?:\s+OF\s+MEASURE(?:MENT)?)?\s*[:=]\s*(?P<unit>{_MM}|{_INCH}|IN)\b", re.IGNORECASE),
    # "UNITS MM", "UNITS ARE IN INCHES"
    re.compile(rf"\bUNITS?\b(?:\s+OF\s+MEASURE(?:MENT)?)?\s+(?:ARE\s+)?(?:IN\s+)?{_EITHER}\b", re.IGNORECASE),
)
# "DIMENSIONS IN BRACKETS ARE IN MILLIMETERS": the unit of the second value of a dual dimension, not the drawing's.
_SECONDARY = re.compile(r"BRACKET|PARENTHES|[\[(]", re.IGNORECASE)
# "INCHES [MM]" after a declaration: the second unit of a dual dimension.
_BRACKETED = re.compile(rf"[\[(]\s*(?P<unit>{_MM}|{_INCH}|IN)\s*[\])]", re.IGNORECASE)
# A title block's cell: the label in one text, the unit in the text beside or under it.
_LABEL = re.compile(r"^UNITS?(?:\s+OF\s+MEASURE(?:MENT)?)?\s*:?$", re.IGNORECASE)
_ALONE = re.compile(rf"^(?P<unit>{_MM}|{_INCH}|IN)\.?$", re.IGNORECASE)
# A number that carries its own unit ('2.000"', "50.8 mm", "2 IN"), and a dual dimension ("2.000 [50.8]").
_OWN = re.compile(rf"^\(?\s*(?:\d+\s*[xX×]\s*)?[Ø⌀∅øΦφR]?\s*(?:{_NUMBER})\s*(?P<unit>MM|IN(?:CH(?:ES)?)?\.?|[\"″])\s*\)?$", re.IGNORECASE)
_DUAL = re.compile(rf"(?:{_NUMBER})\s*\[\s*(?:{_NUMBER})\s*(?:MM|IN)?\s*\]", re.IGNORECASE)

Text = tuple[str, str, tuple[float, float, float, float]]  # a token's id, its text, its box


def _unit(word: str) -> str:
    return "mm" if word.upper().startswith("M") else "inch"


def _clean(text: str) -> str:
    return " ".join(text.split())


def declared_units(texts: Iterable[Text], blocks: Iterable[tuple[str, tuple[float, float, float, float]]] = ()) -> list[dict[str, Any]]:
    """Every statement of the drawing's unit on the sheet: `{"unit", "token", "text"}`, with `secondary` when it states
    the unit of a dual dimension's second value. `blocks` are the sheet's text blocks (a note written over two lines),
    each with its box: a statement found only there is given to the first token inside that box."""
    texts = list(texts)
    found: list[dict[str, Any]] = []

    def add(unit: str, token: Optional[str], text: str, secondary: bool = False) -> None:
        if not any(f["unit"] == unit and f["token"] == token and f.get("secondary", False) == secondary for f in found):
            found.append({"unit": unit, "token": token, "text": text[:120], **({"secondary": True} if secondary else {})})

    def read(text: str, token: Optional[str]) -> None:
        for pattern in _DECLARATIONS:
            for m in pattern.finditer(text):
                gap = m.groupdict().get("gap") or ""
                add(_unit(m.group("unit")), token, text, secondary=bool(_SECONDARY.search(gap)))
                bracketed = _BRACKETED.match(text[m.end():].lstrip())
                if bracketed:
                    add(_unit(bracketed.group("unit")), token, text, secondary=True)

    for token, text, _ in texts:
        read(_clean(text), token)
    for text, box in blocks:
        inside = [t for t, _, b in texts if b[0] >= box[0] - 0.5 and b[1] >= box[1] - 0.5 and b[2] <= box[2] + 0.5 and b[3] <= box[3] + 0.5]
        before = len(found)
        read(_clean(text), inside[0] if inside else None)
        # What one of the block's own lines already states is not stated twice.
        found[before:] = [f for f in found[before:] if not any(g["unit"] == f["unit"] and g["token"] in inside for g in found[:before])]
    for token, text, box in texts:
        if not _LABEL.match(_clean(text)):
            continue
        height = max(min(box[2] - box[0], box[3] - box[1]), 1.0)
        nearest: Optional[tuple[float, str, str]] = None
        for other, other_text, b in texts:
            alone = _ALONE.match(_clean(other_text))
            away = math.hypot(max(box[0] - b[2], 0.0, b[0] - box[2]), max(box[1] - b[3], 0.0, b[1] - box[3]))
            if alone and other != token and away <= 3.0 * height and (nearest is None or away < nearest[0]):
                nearest = (away, _unit(alone.group("unit")), other)
        if nearest is not None:
            add(nearest[1], nearest[2], f"{_clean(text)} {nearest[1]}")
    return found


def own_units(texts: Iterable[Text]) -> list[dict[str, Any]]:
    """The numbers of the sheet that carry a unit of their own: `{"unit": "mm" | "inch" | "dual", "token"}`."""
    out = []
    for token, text, _ in texts:
        text = _clean(text)
        own = _OWN.match(text)
        if own:
            out.append({"unit": _unit(own.group("unit")) if own.group("unit")[0] not in "\"″" else "inch", "token": token})
        elif _DUAL.search(text):
            out.append({"unit": "dual", "token": token})
    return out


def _in_band(value: float) -> bool:
    return PAPER_BAND[0] <= value <= PAPER_BAND[1]


def by_scale(pairs: Iterable[tuple[float, float]], title_mm_per_pt: Optional[float]) -> Optional[dict[str, int]]:
    """What the title block's scale shows of the unit: of the arrowed dimensions (printed number, span on the sheet in
    points), how many measure their number on the paper in millimetres and how many in inches. None with no stated
    scale or no dimension."""
    pairs = [(value, span) for value, span in pairs if value and value > 0 and span > 0]
    if not title_mm_per_pt or not pairs:
        return None
    mm = inch = 0
    for value, span in pairs:
        per_unit = span * title_mm_per_pt / value  # the paper's millimetres for one of the printed unit
        if _in_band(per_unit):
            mm += 1
        elif _in_band(per_unit / MM_PER_INCH):
            inch += 1
    return {"dimensions": len(pairs), "mm": mm, "inch": inch}


def _shown(scale: Optional[dict[str, int]]) -> Optional[str]:
    if not scale:
        return None
    for unit in ("mm", "inch"):
        if scale[unit] >= SHOWN_MIN and scale[unit] >= SHOWN_SHARE * scale["dimensions"]:
            return unit
    return None


_NAMES = {"mm": "millimetres", "inch": "inches"}


def resolve(declared: list[dict[str, Any]], own: list[dict[str, Any]], scale: Optional[dict[str, int]],
            title: Optional[str] = None) -> dict[str, Any]:
    """The sheet's unit record (see the module's words). `converted` is set by the reader once it has converted."""
    primary = sorted({d["unit"] for d in declared if not d.get("secondary")})
    stated_units = sorted({d["unit"] for d in declared})
    shown = _shown(scale)
    at_scale = f"the title block's scale {title}" if title else "the title block's scale"
    unit: Optional[str] = primary[0] if len(primary) == 1 else None

    def first(of: str) -> str:
        token = next((d["token"] for d in declared if d["unit"] == of and d["token"]), None)
        return f" ({token})" if token else ""

    if len(stated_units) > 1 or any(d.get("secondary") for d in declared):
        status = "mixed"
        why = ("The drawing states both millimetres and inches (dual dimensions)" + (f": its numbers are read as {_NAMES[unit]}{first(unit)}" if unit else
               ": which of them its numbers are in is not clear, and they are built as millimetres"))
    elif unit is not None:
        if shown is not None and shown != unit:
            status = "conflict"
            why = f"The drawing states {_NAMES[unit]}{first(unit)}, and {at_scale} shows {_NAMES[shown]}: {scale[shown]} of {scale['dimensions']} dimensions measure so on the paper"  # type: ignore[index]
        else:
            status = "stated"
            why = f"The drawing states {_NAMES[unit]}{first(unit)}"
    elif shown == "mm":
        unit, status = "mm", "shown"
        why = f"The drawing does not state its unit; {at_scale} shows millimetres: {scale['mm']} of {scale['dimensions']} dimensions measure so on the paper"  # type: ignore[index]
    elif shown == "inch":
        unit, status = "inch", "inferred"
        why = (f"The drawing does not state its unit; {at_scale} shows inches ({scale['inch']} of {scale['dimensions']} dimensions measure so on the paper): "  # type: ignore[index]
               "its numbers are converted, and an engineer must confirm the unit")
    else:
        status = "unknown"
        why = ("The drawing does not state its unit, and " + ("it states no scale" if scale is None else f"{at_scale} does not show it")
               + ": its numbers are built as millimetres, which an engineer must confirm")
    others = [o for o in own if o["unit"] != unit]
    if status in ("stated", "shown", "inferred") and others:
        status = "mixed"
        why += f"; {len(others)} of its numbers carry another unit of their own ({others[0]['token']})"
    return {
        "version": UNITS_VERSION, "unit": unit, "status": status, "mmPerUnit": MM_PER_UNIT[unit] if unit else None, "converted": False,
        "declared": declared, "ownUnits": own, "scale": ({"title": title, **scale} if scale else None), "why": why,
    }


def unknown_record() -> dict[str, Any]:
    """The record of a sheet that carries none: it was read before the contract, so nothing says what its numbers are."""
    return {"version": None, "unit": None, "status": "unknown", "mmPerUnit": None, "converted": False, "declared": [], "ownUnits": [], "scale": None,
            "why": "The sheet was read without its unit: its numbers are built as millimetres, which an engineer must confirm"}


def record_of(sheet: dict[str, Any]) -> dict[str, Any]:
    """The sheet's unit record, or the unknown one when it has none or one that is not a record."""
    record = sheet.get("units")
    if not isinstance(record, dict) or record.get("status") not in ("stated", "shown", "inferred", "unknown", "conflict", "mixed"):
        return unknown_record()
    return record


def trusted(record: dict[str, Any]) -> bool:
    """Whether the record's unit may be relied on without a person: stated or shown, a known unit, and inches converted."""
    if record.get("status") not in TRUSTED or record.get("unit") not in MM_PER_UNIT:
        return False
    return record["unit"] == "mm" or bool(record.get("converted"))


def paper_check(measured: Iterable[tuple[float, float]], title_mm_per_pt: Optional[float]) -> dict[str, Any]:
    """The solid against the paper: each size as it measures on the solid (mm) with its arrow span on the sheet (points).
    At the title block's scale the span is so many millimetres of paper; the solid's size is that, within the band a
    printed page allows, or 25.4 times off it: then the solid was built in the wrong unit. `result` is `agrees`,
    `unit_off` (more sizes are 25.4 times off than agree) or `none` (no stated scale, or no size that says either)."""
    pairs = [(mm, span) for mm, span in measured if mm and mm > 0 and span > 0]
    out: dict[str, Any] = {"sizes": len(pairs), "agree": 0, "unitOff": 0, "result": "none"}
    if not title_mm_per_pt or not pairs:
        return out
    for mm, span in pairs:
        ratio = mm / (span * title_mm_per_pt)  # the solid's size over the paper's
        if _in_band(ratio):
            out["agree"] += 1
        elif _in_band(ratio * MM_PER_INCH) or _in_band(ratio / MM_PER_INCH):
            out["unitOff"] += 1
    if out["unitOff"] > out["agree"]:
        out["result"] = "unit_off"
    elif out["agree"]:
        out["result"] = "agrees"
    return out
