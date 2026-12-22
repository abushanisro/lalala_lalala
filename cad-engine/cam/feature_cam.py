from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

from cam.drawing_cam import planner_tools
from cam.generate import (
    CLEARANCE_MM,
    CUTTING,
    END_MILLS,
    MODEL_BANNER,
    Frame,
    Op,
    Planner,
    _approach,
    _cut_paths,
    _emit,
    _retract,
    _shapely,
    _stated,
)

VERSION = "cam-feat-2"

DRILLING = "Drilling"
PERIMETER_ROUTERING = "Perimeter Routering"
ROUTER_MM = 6.0
BREAKTHROUGH_MM = 1.0
DRILL_POINT_DEG = 118.0
PECK_XD = 3.0
MIN_ROUTER_MM = 1.0
ROUND_RING_POINTS = 72


def _ident(x: float, y: float, z: float) -> Tuple[float, float, float]:
    return x, y, z


def _frame(frame: Dict[str, Any]) -> Tuple[Frame, float]:
    u, v, n = (np.asarray(frame[k], dtype=float) for k in ("u", "v", "n"))
    hi = float(frame["hi"])
    return Frame(hi * n, np.vstack([u, v, n])), hi - float(frame["lo"])


def _router_for(ring: Any, inside: bool) -> Optional[float]:
    if not inside:
        return ROUTER_MM
    for d in sorted({ROUTER_MM, *END_MILLS}, reverse=True):
        if d <= ROUTER_MM and d >= MIN_ROUTER_MM and not ring.buffer(-d / 2.0).is_empty:
            return d
    return None


def _contour(planner: Planner, label: str, points: Sequence[Sequence[float]], inside: bool, depth: float, safe: float,
             faces: Sequence[int], pos: np.ndarray) -> Tuple[Optional[Op], np.ndarray, Optional[str]]:
    shapely = _shapely()
    ring = shapely.Polygon([tuple(p) for p in points])
    if not ring.is_valid:
        ring = ring.buffer(0)
    d = _router_for(ring, inside)
    if d is None:
        return None, pos, f"{label}: narrower than a {MIN_ROUTER_MM:g} mm router, not routed"
    path = ring.buffer(-d / 2.0 if inside else d / 2.0, join_style=1)
    rings = [np.asarray(g.exterior.coords, dtype=float) for g in getattr(path, "geoms", [path]) if not g.is_empty]
    tool = planner.tool("end", d)
    op = Op(tool, label, PERIMETER_ROUTERING, faces=set(faces))
    bottom = depth + BREAKTHROUGH_MM
    passes = max(1, math.ceil(bottom / tool.ap - 1e-9)) if tool.ap > 0 else 1
    floor = 0.0
    for k in range(1, passes + 1):
        z = -min(bottom, k * bottom / passes)
        pos = _cut_paths(op, rings, z, safe, floor + 1.0, None, tool.feed, tool.plunge, pos)
        floor = z
    _retract(op, safe)
    return op, pos, None


def _round_ring(hole: Dict[str, Any]) -> List[List[float]]:
    r = float(hole["diameter_mm"]) / 2.0
    cx, cy = (float(c) for c in hole["center_uv"])
    return [[cx + r * math.cos(2 * math.pi * k / ROUND_RING_POINTS), cy + r * math.sin(2 * math.pi * k / ROUND_RING_POINTS)]
            for k in range(ROUND_RING_POINTS + 1)]


def _drill(planner: Planner, hole: Dict[str, Any], depth: float, safe: float) -> Op:
    d = float(hole["diameter_mm"])
    tool = planner.tool("drill", d, depth_xd=depth / d)
    op = Op(tool, f"DRILL {hole['id']}", DRILLING, faces=set(hole.get("face_ids") or []))
    tip = (d / 2.0) / math.tan(math.radians(DRILL_POINT_DEG / 2.0))
    bottom = -(depth + tip + BREAKTHROUGH_MM)
    peck = d if depth > PECK_XD * d else 0.0
    x, y = (float(c) for c in hole["center_uv"])
    op.moves.append(("drill", x, y, 0.0, bottom, peck, safe))
    return op


def generate_features(frame: Dict[str, Any], outline: Sequence[Sequence[Sequence[float]]], holes: Sequence[Dict[str, Any]],
                      cutouts: Sequence[Dict[str, Any]], trim_faces: Sequence[int], material: str = "composite",
                      max_rpm: float = 24000.0, max_feed_mm_min: float = 20000.0) -> Dict[str, Any]:
    if material not in CUTTING:
        raise ValueError(f"material must be one of {', '.join(sorted(CUTTING))}")
    if not outline:
        raise ValueError("the part has no outline to route")
    model_frame, height = _frame(frame)
    if height <= 0:
        raise ValueError("the part has no height along its layup direction")
    planner = Planner(CUTTING[material], max_rpm, max_feed_mm_min)
    safe = CLEARANCE_MM
    warnings: List[str] = []
    ops: List[Op] = []
    largest_drill = max(d for d, _ in planner.cut["drill_f"])
    drilled = [h for h in holes if 0 < float(h.get("diameter_mm") or 0) <= largest_drill and h.get("center_uv") is not None]
    routed = [{"id": h["id"], "face_ids": h.get("face_ids") or [], "ring_uv": _round_ring(h)}
              for h in holes if float(h.get("diameter_mm") or 0) > largest_drill and h.get("center_uv") is not None]
    for h in drilled:
        ops.append(_drill(planner, h, float(h.get("depth_mm") or height), safe))
    pos = np.zeros(2)
    for c in [*routed, *cutouts]:
        op, pos, why = _contour(planner, f"ROUTE {c['id']}", c["ring_uv"], True, height, safe, c.get("face_ids") or [], pos)
        if op is not None:
            ops.append(op)
        if why:
            warnings.append(why)
    for i, ring in enumerate(outline):
        op, pos, why = _contour(planner, "ROUTE OUTLINE" + (f" {i + 1}" if len(outline) > 1 else ""), ring, False, height, safe,
                                trim_faces, pos)
        if op is not None:
            ops.append(op)
        if why:
            warnings.append(why)
    title = "SETUP 1 - ROUTER TABLE"
    shapely = _shapely()
    outer = shapely.MultiPolygon([shapely.Polygon([tuple(p) for p in r]) for r in outline]).buffer(0)
    minx, miny, maxx, maxy = outer.bounds
    margin = ROUTER_MM + 2.0 * CLEARANCE_MM
    stock = [round(maxx - minx + 2 * margin, 2), round(maxy - miny + 2 * margin, 2), round(height, 3)]
    part_mm3 = outer.area * height - sum(shapely.Polygon([tuple(p) for p in c["ring_uv"]]).area * height for c in cutouts) \
        - sum(math.pi * (float(h["diameter_mm"]) / 2.0) ** 2 * float(h.get("depth_mm") or height) for h in holes)
    stock_mm3 = stock[0] * stock[1] * stock[2]
    return {
        "version": VERSION,
        "source": "features",
        "material_group": material,
        "tools": planner_tools(planner),
        "programs": [{"name": title, "frame": "top", "axis": _approach(model_frame),
                      "gcode": _emit(1, title, model_frame, ops, _ident, MODEL_BANNER), "operations": _stated(ops)}],
        "stock_mm": stock,
        "volumes_mm3": {"stock": round(stock_mm3, 1), "part": round(max(part_mm3, 0.0), 1),
                        "to_remove": round(max(stock_mm3 - part_mm3, 0.0), 1)},
        "unreached_pct": 0.0,
        "holes": {"drilled": len(drilled), "routed": len(routed)},
        "assumptions": [
            f"one setup on the router table, the laminate's tool side down, cut through along its layup direction ({height:g} mm)",
            f"each hole up to {largest_drill:g} mm drilled with a {DRILL_POINT_DEG:g}° point drill of its own diameter, "
            f"{BREAKTHROUGH_MM:g} mm past the point, pecked one diameter at a time past {PECK_XD:g} x diameter; a larger hole routed round",
            f"each cut-out and the outline routed with a {ROUTER_MM:g} mm end mill (smaller where a cut-out is narrower) offset by its radius, "
            f"in passes of the cutting data's depth, {BREAKTHROUGH_MM:g} mm through; cut-outs before the outline",
        ],
        "warnings": warnings,
        "kind": "mill",
    }
