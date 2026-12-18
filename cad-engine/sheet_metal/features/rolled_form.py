import math
from typing import Any, Dict, List, Optional, Tuple

MAX_PRESS_BRAKE_SWEEP_RAD = math.pi

ABSOLUTE_MIN_BEND_RADIUS_CAP_MM = 20.0
BEND_RADIUS_THICKNESS_MULTIPLE = 8.0

MIN_BEND_LINE_ABSOLUTE_MM = 3.0
MIN_BEND_LINE_THICKNESS_MULTIPLE = 2.0


def max_bend_radius_mm(sheet_thickness_mm: float) -> float:
    return max(sheet_thickness_mm * BEND_RADIUS_THICKNESS_MULTIPLE, ABSOLUTE_MIN_BEND_RADIUS_CAP_MM)


def min_bend_line_mm(sheet_thickness_mm: float) -> float:
    return max(sheet_thickness_mm * MIN_BEND_LINE_THICKNESS_MULTIPLE, MIN_BEND_LINE_ABSOLUTE_MM)


def detect_rolled_forms(
    raw_cylinders_full: List[Tuple],
    sheet_thickness_mm: float,
    dominant_normal: Optional[Tuple[float, float, float]] = None,
) -> List[Dict[str, Any]]:
    if not raw_cylinders_full or sheet_thickness_mm <= 0:
        return []

    radius_cap = max_bend_radius_mm(sheet_thickness_mm)
    found: List[Dict[str, Any]] = []

    for cyl in raw_cylinders_full:
        if len(cyl) <= 10 or cyl[10] is None:
            continue
        try:
            radius_mm = float(cyl[0])
            sweep_rad = abs(float(cyl[10]))
            axial_length_mm = float(cyl[9]) if len(cyl) > 9 and cyl[9] is not None else 0.0
        except (TypeError, ValueError):
            continue

        if radius_mm <= 0 or sweep_rad <= 0.001:
            continue

        if axial_length_mm < min_bend_line_mm(sheet_thickness_mm):
            continue

        wraps_past_half_turn = sweep_rad > MAX_PRESS_BRAKE_SWEEP_RAD
        exceeds_bend_radius = radius_mm > radius_cap
        if not exceeds_bend_radius:
            continue

        if wraps_past_half_turn:
            status = "recognized"
            evidence = (
                f"radius {radius_mm:.1f}mm is beyond the {radius_cap:.1f}mm bend-radius ceiling for "
                f"{sheet_thickness_mm:.2f}mm sheet AND the face wraps {math.degrees(sweep_rad):.1f} deg — "
                f"a press brake forms neither that radius nor that wrap"
            )
        else:
            status = "ambiguous"
            evidence = (
                f"radius {radius_mm:.1f}mm exceeds the {radius_cap:.1f}mm bend-radius ceiling for "
                f"{sheet_thickness_mm:.2f}mm sheet, but the {math.degrees(sweep_rad):.1f} deg sweep is "
                f"within press-brake range — a gentle large-radius crease and a partial roll are the "
                f"same geometry at this level of evidence"
            )

        found.append({
            "radius_mm": round(radius_mm, 2),
            "sweep_deg": round(math.degrees(sweep_rad), 1),
            "axial_length_mm": round(axial_length_mm, 2),
            "centroid": [round(float(cyl[2]), 2), round(float(cyl[3]), 2), round(float(cyl[4]), 2)],
            "face_ids": [int(cyl[8])] if len(cyl) > 8 and cyl[8] is not None else [],
            "recognition_status": status,
            "recognition_evidence": evidence,
        })

    return found


def count_recognized(candidates: List[Dict[str, Any]]) -> int:
    return sum(1 for c in candidates if c.get("recognition_status") == "recognized")
