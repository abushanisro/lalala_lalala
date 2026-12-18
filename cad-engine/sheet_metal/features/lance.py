from typing import Any, Dict, List, Optional

from sheet_metal.bend_relationships import _build_edge_face_adjacency

MAX_HINGE_LENGTH_TO_PANEL_WIDTH_RATIO = 0.35

MAX_FLANGE_AREA_TO_HINGE_LENGTH_SQUARED_RATIO = 8.0


def _classify_candidates(
    bend_candidates: List[Dict[str, Any]],
    panel_min_dim_mm: float,
) -> List[Dict[str, Any]]:
    if panel_min_dim_mm <= 0:
        return []

    candidates: List[Dict[str, Any]] = []
    for b in bend_candidates:
        hinge_length = b.get("axial_length_mm", 0.0)
        flange_area = b.get("flange_area_mm2")
        if hinge_length <= 0 or flange_area is None:
            continue
        if hinge_length > panel_min_dim_mm * MAX_HINGE_LENGTH_TO_PANEL_WIDTH_RATIO:
            continue
        if flange_area > MAX_FLANGE_AREA_TO_HINGE_LENGTH_SQUARED_RATIO * (hinge_length ** 2):
            continue

        candidates.append({
            "feature_type": "candidate_lance",
            "hinge_length_mm": round(hinge_length, 2),
            "flange_area_mm2": round(flange_area, 2),
            "base_face_id": b.get("base_face_id"),
            "centroid_mm": list(b.get("centroid_mm", [0.0, 0.0, 0.0])),
            "face_ids": list(b.get("face_ids", [])),
            "recognition_status": "ambiguous",
        })

    return candidates


def detect_candidate_lances(
    shape: Any,
    dominant_normal: Any,
    sheet_thickness: float,
    panels: List[Dict[str, Any]],
    panel_min_dim_mm: float,
    raw_cylinders_full: List[Any],
) -> List[Dict[str, Any]]:
    from sheet_metal.bend_relationships import _build_edge_face_adjacency, _face_area_mm2

    max_bend_r = max(sheet_thickness * 8, 20.0) if sheet_thickness > 0 else 20.0
    from sheet_metal.feature_extractor import SheetMetalFeatureExtractor

    extractor = SheetMetalFeatureExtractor()
    bend_entries = [
        c for c in raw_cylinders_full
        if extractor._is_bend_cylinder(c, sheet_thickness, max_bend_r, dominant_normal)
    ]
    if not bend_entries:
        return []

    faces, adjacency = _build_edge_face_adjacency(shape)
    face_area = {i: _face_area_mm2(f) for i, f in enumerate(faces)}

    bend_candidates: List[Dict[str, Any]] = []
    for c in bend_entries:
        face_idx = int(c[8])
        neighbor_ids = adjacency.get(face_idx, set())
        flange_area = min((face_area.get(n, 0.0) for n in neighbor_ids), default=None)
        base_face_id = (
            max(neighbor_ids, key=lambda n: face_area.get(n, 0.0)) if neighbor_ids else None
        )
        bend_candidates.append({
            "axial_length_mm": c[9] if len(c) > 9 else 0.0,
            "flange_area_mm2": flange_area,
            "base_face_id": base_face_id,
            "centroid_mm": [c[2], c[3], c[4]],
            "face_ids": [face_idx],
        })

    return _classify_candidates(bend_candidates, panel_min_dim_mm)


def _bend_borders_inner_wire_of(base_face: Any, bend_face: Any) -> bool:
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopAbs import TopAbs_WIRE, TopAbs_EDGE  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore

    bend_edges = []
    be = TopExp_Explorer(bend_face, TopAbs_EDGE)
    while be.More():
        bend_edges.append(topods.Edge(be.Current()))
        be.Next()
    if not bend_edges:
        return False

    we = TopExp_Explorer(base_face, TopAbs_WIRE)
    wire_idx = 0
    while we.More():
        if wire_idx > 0:
            wire = topods.Wire(we.Current())
            ee = TopExp_Explorer(wire, TopAbs_EDGE)
            while ee.More():
                edge = topods.Edge(ee.Current())
                if any(edge.IsSame(be_) for be_ in bend_edges):
                    return True
                ee.Next()
        wire_idx += 1
        we.Next()
    return False


def detect_lances(
    shape: Any,
    dominant_normal: Any,
    sheet_thickness: float,
    panels: List[Dict[str, Any]],
    panel_min_dim_mm: float,
    raw_cylinders_full: List[Any],
) -> List[Dict[str, Any]]:
    candidates = detect_candidate_lances(
        shape, dominant_normal, sheet_thickness, panels, panel_min_dim_mm, raw_cylinders_full,
    )
    if not candidates:
        return candidates

    faces, _adjacency = _build_edge_face_adjacency(shape)

    for c in candidates:
        base_face_id = c.get("base_face_id")
        bend_face_ids = c.get("face_ids") or []
        if base_face_id is None or not bend_face_ids:
            continue
        if base_face_id >= len(faces) or bend_face_ids[0] >= len(faces):
            continue
        base_face = faces[base_face_id]
        bend_face = faces[bend_face_ids[0]]
        try:
            if _bend_borders_inner_wire_of(base_face, bend_face):
                c["recognition_status"] = "recognized"
                c["recognition_evidence"] = (
                    "the base panel's own boundary encloses this hinge as an interior hole -- "
                    "a real 3-sided slit cut from the panel's interior, not an edge/corner tab"
                )
        except Exception:
            pass

    return candidates


def count_recognized(candidates: List[Dict[str, Any]]) -> int:
    return sum(1 for c in candidates if c.get("recognition_status") == "recognized")
