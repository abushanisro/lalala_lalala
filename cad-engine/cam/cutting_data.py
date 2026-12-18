from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Sequence, Tuple

Source = Dict[str, Any]
MAKER, MACHINE, ASSUMPTION, CALCULATED = "manufacturer", "machine_data", "assumption", "calculated"


def chip_thinning(ae: float, diameter: float) -> float:
    if diameter <= 0 or ae <= 0 or ae >= diameter / 2.0:
        return 1.0
    return 1.0 / math.sqrt(1.0 - (1.0 - 2.0 * ae / diameter) ** 2)


def effective_ball_diameter(diameter: float, depth: float, slope: float = 0.0) -> float:
    if diameter <= 0:
        return 0.0
    if depth <= 0:
        return diameter
    reach = math.acos(max(-1.0, 1.0 - 2.0 * depth / diameter)) + max(0.0, slope)
    return diameter * math.sin(min(math.pi / 2.0, reach))


def _number(v: Any) -> Optional[float]:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) and f > 0 else None


def _feed_at(feeds: Sequence[Sequence[float]], diameter: float) -> Optional[float]:
    rows = sorted((float(d), float(f)) for d, f in feeds if _number(d) and _number(f))
    if not rows:
        return None
    return next((f for d, f in rows if diameter <= d + 1e-9), rows[-1][1])


def _stated(name: str, unit: str, maker: float, low: Optional[float], top: Optional[float], maker_says: str, table: str) -> Source:
    if top is None:
        return {"value": name, "figure": f"{maker:g} {unit}", "basis": MAKER, "source": f"{maker_says}; the reference has no row for this material"}
    span = f"{low:g} to {top:g} {unit}" if low is not None else f"up to {top:g} {unit}"
    above = maker > top
    return {"value": name, "figure": f"{maker:g} {unit}", "basis": MAKER, "check": above,
            "source": f"{maker_says}; the reference's range is {span} ({table})" + (": the tool maker's figure is above it" if above else "")}


def with_reference(maker: Dict[str, Any], reference: Optional[Dict[str, Any]], group: str) -> Tuple[Dict[str, Any], List[Source]]:
    cut = dict(maker)
    ref = reference or {}
    said = f"tool makers' published tables for {group.replace('_', ' ')}"
    sources: List[Source] = []

    milling = ref.get("milling") or {}
    mill_ref = f"tblMillingConditions, {milling.get('material')}"
    vc_low, vc_top = _number(milling.get("vc_min")), _number(milling.get("vc_max"))
    sources.append(_stated("End mill cutting speed", "m/min", maker["vc"], vc_low, vc_top, said, mill_ref))
    sources.append(_stated("Face mill cutting speed", "m/min", maker["face_vc"], vc_low, vc_top, said, mill_ref))
    largest = max(f for _, f in maker["fz"])
    sources.append(_stated("End mill feed per tooth, largest cutter", "mm", largest, _number(milling.get("fz_min")),
                           _number(milling.get("fz_max")), f"{said}, by cutter diameter", mill_ref))

    drilling = ref.get("drilling") or {}
    drill_ref = f"tblDrillReamData, {drilling.get('material')}"
    sources.append(_stated("Drill cutting speed", "m/min", maker["drill_vc"], _number(drilling.get("vc_min")),
                           _number(drilling.get("vc_max")), said, drill_ref))
    feeds = drilling.get("feeds") or []
    if feeds:
        above = [d for d, f in maker["drill_f"] if (_feed_at(feeds, d) or math.inf) < f]
        sources.append({"value": "Drill feed per revolution", "figure": "by drill diameter", "basis": MAKER, "check": bool(above),
                        "source": f"{said}; the reference states a feed for each diameter ({drill_ref})"
                                  + (f": the tool maker's is above it at D{', D'.join(f'{d:g}' for d in above)}" if above else "")})

    tapping = ref.get("tapping") or {}
    sources.append(_stated("Tap cutting speed", "m/min", maker["tap_vc"], _number(tapping.get("vc_min")), _number(tapping.get("vc_max")),
                           said, f"tblHssHoleSpeeds, {tapping.get('group')}, Tapping"))

    rows = [r for r in (ref.get("ball_nose") or []) if _number(r.get("vc")) and _number(r.get("fz")) and _number(r.get("d_max"))]
    if rows:
        cut["ball"] = tuple(sorted(({"teeth": int(_number(r.get("teeth")) or 2), "d_min": float(r.get("d_min") or 0.0),
                                     "d_max": float(r["d_max"]), "vc": float(r["vc"]), "fz": float(r["fz"])} for r in rows),
                                   key=lambda r: r["d_max"]))
        sources.append({"value": "Ball nose speed and feed", "figure": "by cutter diameter", "basis": MAKER,
                        "source": "the tool maker's own ball nose table, as the reference workbook holds it (tblBallNoseCutData, "
                                  f"{milling.get('material') or 'the material'}): the row for the cutter's diameter"})
    return cut, sources


def ball_row(cut: Dict[str, Any], diameter: float) -> Optional[Dict[str, Any]]:
    rows = cut.get("ball") or ()
    if not rows:
        return None
    return next((r for r in rows if r["d_min"] - 1e-9 <= diameter <= r["d_max"] + 1e-9),
                min(rows, key=lambda r: min(abs(diameter - r["d_min"]), abs(diameter - r["d_max"]))))
