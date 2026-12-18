from __future__ import annotations

import math
from typing import Any, Dict, List, Sequence

from .mesh import FaceMesh
from .pull_direction import undercut_flags
from .vec import Vec, unit

WALL_COS_THRESHOLD = math.cos(math.radians(75.0))
CLASS_ORDER = ("undercut", "undrafted", "drafted", "overdrafted")


def analyze_draft(meshes: Sequence[FaceMesh], pull: Vec, undrafted_deg: float, max_draft_deg: float) -> Dict[str, Any]:
    pull = unit(pull)
    flags = undercut_flags(meshes, pull, undrafted_deg)
    faces: List[Dict[str, Any]] = []
    totals = {c: 0.0 for c in CLASS_ORDER}
    counts = {c: 0 for c in CLASS_ORDER}
    draft_area = 0.0
    draft_sum = 0.0
    for f in meshes:
        area_by_class = {c: 0.0 for c in CLASS_ORDER}
        face_draft_sum = 0.0
        face_draft_area = 0.0
        face_min_draft = None
        for t, covered in zip(f.triangles, flags[f.index]):
            dot = abs(t.normal[0] * pull[0] + t.normal[1] * pull[1] + t.normal[2] * pull[2])
            if dot > WALL_COS_THRESHOLD and not covered:
                continue
            deg = math.degrees(math.asin(min(1.0, dot)))
            if covered:
                cls = "undercut"
            elif deg < undrafted_deg:
                cls = "undrafted"
            elif deg <= max_draft_deg:
                cls = "drafted"
            else:
                cls = "overdrafted"
            area_by_class[cls] += t.area
            if not covered:
                face_draft_sum += deg * t.area
                face_draft_area += t.area
                face_min_draft = deg if face_min_draft is None else min(face_min_draft, deg)
        wall_area = sum(area_by_class.values())
        if wall_area <= 0.0:
            continue
        cls = max(CLASS_ORDER, key=lambda c: (area_by_class[c], -CLASS_ORDER.index(c)))
        counts[cls] += 1
        for c in CLASS_ORDER:
            totals[c] += area_by_class[c]
        draft_sum += face_draft_sum
        draft_area += face_draft_area
        faces.append({
            "face_id": f.index, "surface": f.surface, "class": cls, "wall_area_mm2": round(wall_area, 3),
            "avg_draft_deg": round(face_draft_sum / face_draft_area, 2) if face_draft_area > 0 else None,
            "judged_draft_deg": (round(face_min_draft, 3) if f.surface == "plane" else round(face_draft_sum / face_draft_area, 3)) if face_draft_area > 0 else None,
            "draft_basis": "least" if f.surface == "plane" else "average",
            "min_draft_deg": round(face_min_draft, 3) if face_min_draft is not None else None,
            "undercut_fraction": round(area_by_class["undercut"] / wall_area, 3),
        })
    wall_total = sum(totals.values())
    raw = (totals["undercut"] + 0.5 * totals["undrafted"]) / wall_total if wall_total > 0 else None
    return {
        "analysed_faces": len(faces),
        "wall_area_mm2": round(wall_total, 2),
        "area_by_class_mm2": {c: round(v, 2) for c, v in totals.items()},
        "faces_by_class": counts,
        "avg_draft_angle_deg": round(draft_sum / draft_area, 2) if draft_area > 0 else None,
        "parting_complexity": round(min(0.95, raw), 3) if raw is not None else None,
        "faces": faces,
    }
