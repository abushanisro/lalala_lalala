from __future__ import annotations

from dataclasses import dataclass

from gerbonara import GerberFile

from pcb.parsers.gerber_layer import to_mm
from pcb.parsers.excellon import Hole

STROKE_DECIMALS = 3


@dataclass(frozen=True)
class TraceWidth:
    min_width_mm: float | None
    strokes: int
    skipped: int


def measure_trace_width(file: GerberFile) -> TraceWidth:
    narrowest: float | None = None
    strokes = skipped = 0
    for obj in file.objects:
        if type(obj).__name__ not in ("Line", "Arc") or not obj.polarity_dark:
            continue
        aperture = obj.aperture
        if type(aperture).__name__ != "CircleAperture":
            skipped += 1
            continue
        width = round(to_mm(aperture.diameter, aperture.unit), STROKE_DECIMALS)
        if width <= 0:
            continue
        strokes += 1
        narrowest = width if narrowest is None else min(narrowest, width)
    return TraceWidth(min_width_mm=narrowest, strokes=strokes, skipped=skipped)


def smallest_hole_mm(holes: list[Hole]) -> float | None:
    return round(min(h.diameter_mm for h in holes), STROKE_DECIMALS) if holes else None
