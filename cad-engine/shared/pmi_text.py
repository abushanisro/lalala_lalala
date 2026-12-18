from __future__ import annotations

import re
from typing import Any, Dict, Optional

_NUMBER = r"(?:\d+(?:[.,]\d+)?|[.,]\d+)"
_DIMENSION = re.compile(rf"^(?:(?P<count>\d+)\s*x\s*)?(?P<prefix>[RØM]?)\s*(?P<nominal>{_NUMBER})\s*(?:±\s*(?P<tol>{_NUMBER}))?$")
_FRAME = re.compile(rf"^(?P<zone>{_NUMBER})\s*(?P<datums>[A-Z](?:-[A-Z])*)?$")
_DATUM = re.compile(r"^(?:▼|▲)\s*(?P<letter>[A-Z])$|^(?P<letter2>[A-Z])\s*(?:▼|▲)$")


def _number(text: str) -> float:
    return float(text.replace(",", "."))


def _decimals(text: str) -> int:
    text = text.replace(",", ".")
    return len(text.split(".")[1]) if "." in text else 0


def parse_dimension_text(text: str) -> Dict[str, Any]:
    if "?" in text:
        return {"ok": False, "reason": "contains a glyph that was not recognised"}
    m = _DIMENSION.match(text.strip())
    if not m:
        return {"ok": False, "reason": f"not a format this reader supports: {text!r}"}
    return {
        "ok": True,
        "count": int(m.group("count")) if m.group("count") else 1,
        "prefix": m.group("prefix") or None,
        "nominal": _number(m.group("nominal")),
        "nominal_decimals": _decimals(m.group("nominal")),
        "tolerance": _number(m.group("tol")) if m.group("tol") else None,
    }


def parse_frame_text(text: str) -> Dict[str, Any]:
    if "?" in text:
        return {"ok": False, "reason": "contains a glyph that was not recognised"}
    m = _FRAME.match(text.strip())
    if not m:
        return {"ok": False, "reason": f"not a frame format this reader supports: {text!r}"}
    return {"ok": True, "zone": _number(m.group("zone")), "datum_refs": m.group("datums").split("-") if m.group("datums") else []}


def parse_datum_text(text: str) -> Optional[str]:
    if "?" in text:
        return None
    cleaned = text.strip()
    letters = [c for c in cleaned if c.isalpha()]
    arrows = [c for c in cleaned if c in "▼▲"]
    return letters[0] if len(letters) == 1 and len(arrows) == 1 and len(cleaned.replace(" ", "")) == 2 else None
