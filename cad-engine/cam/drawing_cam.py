"""
A part's NC programs planned from its 2D drawing alone, to estimate its machining time when there is no 3D model. The drawing gives the
part's form (a block's length, width and height, or a turned part's diameters and lengths) and its machined features (pockets, slots,
steps, holes, threads, each with its sizes, how many and which face it is on). No solid is built: each face is planned as flat regions
at depths, and the same planner, cutting data and G-code writer as a program generated from a 3D model (cam/generate.py,
cam/turning.py) cut them, so the same reader and motion model time them on each machine.

What the drawing does not give, and is assumed (each said in `assumptions`):
  positions    where each feature sits on its face. The features are laid out in rows on the face, a wall apart; only the rapid moves
               between them depend on where they really are, not the cutting.
  corners      a pocket's inside corner radius when the drawing gives none: the finishing cutter's radius.
  stock        as for a model: the part's box plus the side and top allowances (a turned part: a bar over its largest diameter).

So the result is an estimate of the cycle time, never a program to run: it carries no model frame, and says so on every program.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

from cam.generate import (AP_MAX_MM, ASSUMED_SPINDLE_KW, CLEARANCE_MM, CUTTING, END_MILLS, FINISH_FZ, LEAVE_XY_MM, LEAVE_Z_MM,
                          MAX_LEVELS, RIGID_TAP_MAX_RPM, SPINDLE_EFFICIENCY, STOCK_SIDE_MM, STOCK_TOP_MM, UNIT_POWER_KW_MIN_CM3,
                          Hole, Op, Planner, Thread, Tool, _by_diameter, limit_sources, _corner_paths, _cut_paths, _emit, _facing, _near, _rest,
                          _retract, _rings, _rough_cutter, _shapely, _stated, _tap_depth)
from cam.catalog import CENTER_DRILLING, CORNER_PICKING, DRILLING, GENERAL_MILL_FINISHING, PECKING, REAMING, ROUGH_MILLING, TAPPING
from cam.cutting_data import with_reference

VERSION = "cam-draw-5"            # 5: a finishing pass feeds for its thin chip and each cutting figure states its source, as a model's plan (cam/cutting_data.py)
# 4: each operation states which catalog operation it is (cam/catalog.py). 3: a pocket or slot drawn many times is planned once and copied to each place (a pattern), and a
#                                    face's features no longer overlap in the plan; 2: a slot and a round pocket (a bore) are cut
DRAWING_BANNER = "(ESTIMATED FROM THE 2D DRAWING - FEATURE POSITIONS ASSUMED - NOT FOR A MACHINE)"

FACES = ("top", "bottom", "front", "back", "left", "right")
# The side each face's setup is cut from, in the drawing's box (length along X, width along Y, height along Z): generate.py _approach.
FACE_AXIS = {"top": [0.0, 0.0, 1.0], "bottom": [0.0, 0.0, -1.0], "front": [0.0, -1.0, 0.0], "back": [0.0, 1.0, 0.0],
             "left": [-1.0, 0.0, 0.0], "right": [1.0, 0.0, 0.0]}
WALL_MM = 3.0                   # the wall left between two features laid out on a face, and to the face's edge
ROUND_CHORD_MM = 0.05           # how far a rounded corner's chords may lie from the true arc
BREAKTHROUGH_MM = 1.0           # a through hole's drill goes this far past the far face
REAM_SPEED = 2.0 / 3.0          # reaming at two thirds of the drill's speed and twice its feed a revolution (Machinery's Handbook)
REAM_FEED = 2.0
# instances: every feature instance of the part. A pocket or slot drawn several times is planned once and copied (PATTERN_MIN), so the
# plan's work grows with the distinct features, not with how many times each is drawn: a lattice plate's 285 pockets are one plan.
LIMITS = {"features": 60, "instances": 5000, "segments": 60}
PATTERN_MIN = 2                 # a pocket or slot drawn this many times or more is a pattern: planned once, copied to each place


def _ream_allowance(d: float) -> float:
    """What a reamer takes off the diameter (tool makers' guide: 0.2 mm to D6, 0.3 mm to D20, 0.5 mm over)."""
    return 0.2 if d <= 6.0 else 0.3 if d <= 20.0 else 0.5


# --------------------------------------------------------------------------------------------------------------------------- the request

@dataclass
class Feature:
    kind: str                   # pocket | slot | step | hole
    face: str
    length: float               # pocket, slot, step: along the face's first direction; a hole: 0
    width: float
    depth: Optional[float]      # None: through the part
    corner_radius: Optional[float]
    diameter: float = 0.0
    thread: Optional[Thread] = None
    ream: bool = False


def _num(v: Any, name: str, lo: float, hi: float) -> float:
    try:
        x = float(v)
    except (TypeError, ValueError):
        raise ValueError(f"{name} must be a number")
    if not (lo <= x <= hi) or math.isnan(x):
        raise ValueError(f"{name} must be {lo:g} to {hi:g}")
    return x


def _opt(v: Any, name: str, lo: float, hi: float) -> Optional[float]:
    return None if v is None else _num(v, name, lo, hi)


def read_request(form: Dict[str, Any], features: List[Dict[str, Any]]) -> Tuple[Dict[str, Any], List[Feature]]:
    """The drawing's form and features, checked. Raises ValueError saying what is wrong."""
    if not isinstance(form, dict):
        raise ValueError("form must be an object")
    kind = form.get("kind")
    if kind == "block":
        f = {"kind": "block", "length": _num(form.get("length_mm"), "length_mm", 0.5, 5000.0),
             "width": _num(form.get("width_mm"), "width_mm", 0.5, 5000.0), "height": _num(form.get("height_mm"), "height_mm", 0.5, 5000.0)}
    elif kind == "turned":
        segs = form.get("segments")
        if not isinstance(segs, list) or not 1 <= len(segs) <= LIMITS["segments"]:
            raise ValueError(f"segments must be a list of 1 to {LIMITS['segments']}")
        f = {"kind": "turned", "segments": [(_num(s.get("diameter_mm"), "diameter_mm", 0.5, 2000.0),
                                             _num(s.get("length_mm"), "length_mm", 0.1, 5000.0)) for s in segs],
             "bore": _opt(form.get("bore_diameter_mm"), "bore_diameter_mm", 0.5, 2000.0),
             "bore_depth": _opt(form.get("bore_depth_mm"), "bore_depth_mm", 0.1, 5000.0)}
        if f["bore"] is not None and f["bore"] >= min(d for d, _ in f["segments"]):
            raise ValueError("the bore must be smaller than the smallest outside diameter")
    else:
        raise ValueError("form.kind must be block or turned")
    if not isinstance(features, list) or len(features) > LIMITS["features"]:
        raise ValueError(f"features must be a list of at most {LIMITS['features']}")
    out: List[Feature] = []
    for i, raw in enumerate(features):
        if not isinstance(raw, dict):
            raise ValueError(f"features[{i}] must be an object")
        k, face = raw.get("kind"), raw.get("face", "top")
        if k not in ("pocket", "slot", "step", "hole"):
            raise ValueError(f"features[{i}].kind must be pocket, slot, step or hole")
        if face not in FACES:
            raise ValueError(f"features[{i}].face must be one of {', '.join(FACES)}")
        count = int(_num(raw.get("count", 1), f"features[{i}].count", 1, LIMITS["instances"]))
        depth = _opt(raw.get("depth_mm"), f"features[{i}].depth_mm", 0.05, 5000.0)
        if k == "hole":
            d = _num(raw.get("diameter_mm"), f"features[{i}].diameter_mm", 0.5, 500.0)
            th = raw.get("thread")
            thread = None
            if th is not None:
                nominal = _num(th.get("nominal_mm"), f"features[{i}].thread.nominal_mm", 1.0, 200.0)
                pitch = _num(th.get("pitch_mm"), f"features[{i}].thread.pitch_mm", 0.2, 10.0)
                if pitch >= nominal:
                    raise ValueError(f"features[{i}].thread: the pitch must be under the nominal diameter")
                thread = Thread(str(th.get("size") or f"M{nominal:g}x{pitch:g}")[:40], nominal, pitch, count,
                                _opt(th.get("length_mm"), f"features[{i}].thread.length_mm", 0.1, 2000.0))
            feat = Feature("hole", face, 0.0, 0.0, depth, None, diameter=thread.nominal if thread else d, thread=thread,
                           ream=bool(raw.get("ream")) and thread is None)
        else:
            length = _num(raw.get("length_mm"), f"features[{i}].length_mm", 0.5, 5000.0)
            width = _num(raw.get("width_mm"), f"features[{i}].width_mm", 0.5, 5000.0)
            rc = min(length, width) / 2.0 if k == "slot" else _opt(raw.get("corner_radius_mm"), f"features[{i}].corner_radius_mm", 0.0, 1000.0)
            if k == "step" and depth is None:
                raise ValueError(f"features[{i}]: a step needs its depth")
            feat = Feature(k, face, max(length, width) if k == "slot" else length, min(length, width) if k == "slot" else width,
                           depth, rc)
        out.extend([feat] * count)
    if len(out) > LIMITS["instances"]:
        raise ValueError(f"at most {LIMITS['instances']} feature instances")
    return f, out


# --------------------------------------------------------------------------------------------------------------------------- layout

@dataclass
class Placed:
    feature: Feature
    region: Any                 # shapely polygon on the face, in the face's planning coordinates
    depth: float                # how deep from the face (a through feature: the part's thickness there)
    through: bool
    centre: Tuple[float, float] = (0.0, 0.0)


def _rounded_rect(x0: float, y0: float, a: float, b: float, rc: float) -> Any:
    """
    The a x b rectangle at (x0, y0) with its corners rounded to rc: what stays inside the corners, grown by rc. A radius of half a side is
    a full round: a slot's ends, a round bore. (Shrinking the rectangle by nearly half its side and growing it back gave nothing at all,
    so a slot and a round pocket were not cut: cam-draw-1.)
    """
    shapely = _shapely()
    rc = max(0.0, min(rc, a / 2.0, b / 2.0))
    if rc <= 1e-3:
        return shapely.box(x0, y0, x0 + a, y0 + b)
    u, v = a - 2.0 * rc, b - 2.0 * rc
    if u <= 1e-6 and v <= 1e-6:
        core = shapely.Point(x0 + a / 2.0, y0 + b / 2.0)
    elif u <= 1e-6 or v <= 1e-6:
        core = shapely.LineString([(x0 + rc, y0 + rc), (x0 + a - rc, y0 + b - rc)])
    else:
        core = shapely.box(x0 + rc, y0 + rc, x0 + a - rc, y0 + b - rc)
    # Enough chords a quarter turn that the arc is within ROUND_CHORD_MM of the true round, whatever its radius.
    quad = int(min(64, max(8, math.ceil(math.pi / (4.0 * math.acos(max(0.0, 1.0 - ROUND_CHORD_MM / rc)))))))
    return core.buffer(rc, quad_segs=quad)


def _layout(feats: List[Feature], x0: float, y0: float, a: float, b: float, thickness: float, default_rc: float,
            warnings: List[str]) -> List[Placed]:
    """
    The face's features placed on it: steps along its edges (front, back, left, right in turn), then the rest in rows from the front-left
    corner, a wall apart, largest first, each turned to fit the row. What does not fit is laid over the start again, and said.
    """
    shapely = _shapely()
    out: List[Placed] = []
    edges = ["front", "back", "left", "right"]
    lo_y, hi_y, lo_x, hi_x = y0, y0 + b, x0, x0 + a
    for k, f in enumerate([f for f in feats if f.kind == "step"]):
        edge = edges[k % 4]
        depth = min(f.depth or thickness, thickness)
        along, across = (a, b) if edge in ("front", "back") else (b, a)
        ln, w = min(f.length, along), min(f.width, across)
        if f.length > along + 1e-6 or f.width > across + 1e-6:
            warnings.append(f"a step {f.length:g} x {f.width:g} mm is larger than its face: cut to the face")
        if edge == "front":
            reg = shapely.box(x0, y0, x0 + ln, y0 + w)
            lo_y = max(lo_y, y0 + w) if ln >= a - 1e-6 else lo_y
        elif edge == "back":
            reg = shapely.box(x0 + a - ln, y0 + b - w, x0 + a, y0 + b)
            hi_y = min(hi_y, y0 + b - w) if ln >= a - 1e-6 else hi_y
        elif edge == "left":
            reg = shapely.box(x0, y0 + b - ln, x0 + w, y0 + b)
            lo_x = max(lo_x, x0 + w) if ln >= b - 1e-6 else lo_x
        else:
            reg = shapely.box(x0 + a - w, y0, x0 + a, y0 + ln)
            hi_x = min(hi_x, x0 + a - w) if ln >= b - 1e-6 else hi_x
        c = reg.centroid
        out.append(Placed(f, reg, depth, depth >= thickness - 1e-6, (c.x, c.y)))

    def size(f: Feature) -> Tuple[float, float]:
        return (f.diameter, f.diameter) if f.kind == "hole" else (f.length, f.width)

    rest = sorted([f for f in feats if f.kind != "step"], key=lambda f: -size(f)[0] * size(f)[1])
    x, y, row = lo_x + WALL_MM, lo_y + WALL_MM, 0.0
    overflow = False
    for f in rest:
        u, v = size(f)
        room = hi_x - WALL_MM - x
        if u > room + 1e-6 and v <= room + 1e-6 and u <= hi_y - lo_y - 2 * WALL_MM:
            u, v = v, u
        if x + u > hi_x - WALL_MM + 1e-6 and x > lo_x + WALL_MM + 1e-6:
            x, y, row = lo_x + WALL_MM, y + row + WALL_MM, 0.0
        if y + v > hi_y - WALL_MM + 1e-6:
            overflow = True
            x, y, row = lo_x + WALL_MM, lo_y + WALL_MM, 0.0
        u_fit, v_fit = min(u, a), min(v, b)
        if (u_fit, v_fit) != (u, v):
            warnings.append(f"a {f.kind} {u:g} x {v:g} mm is larger than its face: cut to the face")
        depth = min(f.depth, thickness) if f.depth is not None else thickness
        through = f.depth is None or f.depth >= thickness - 1e-6
        if f.kind == "hole":
            reg = shapely.Point(x + u / 2.0, y + v / 2.0).buffer(f.diameter / 2.0, quad_segs=16)
        else:
            reg = _rounded_rect(x, y, u_fit, v_fit, f.corner_radius if f.corner_radius is not None else default_rc)
        out.append(Placed(f, reg, depth, through, (x + u / 2.0, y + v / 2.0)))
        x += u + WALL_MM
        row = max(row, v)
    if overflow:
        warnings.append("the features of a face do not all fit on it in the assumed layout: some are laid over others, so less "
                        "material may be counted than the part has")
    return out


# --------------------------------------------------------------------------------------------------------------------------- a face

@dataclass
class FacePlan:
    name: str
    x0: float
    y0: float
    a: float                    # the face's size in its planning X and Y
    b: float
    thickness: float            # the part's size along the face's normal (through features go this deep)
    stock: Any                  # where the tool may meet material: the stock's box on the top setup, the features elsewhere
    outline: Any
    facing: bool


def _plan_face(fp: FacePlan, feats: List[Feature], planner: Planner, cut: Dict[str, Any], default_rc: Optional[float],
               profile_depth: float, warnings: List[str], notes: List[str]) -> Tuple[List[Op], Dict[str, Any]]:
    """
    One setup's ops: facing (top and bottom), Z-level roughing, rest roughing, finishing walls and floors and corners of what the
    face's features (and on the top setup, the part's outside) open, then the holes. As cam/generate.py does on a model's shadows: here
    the shadow at a level is the face's outline less every feature whose floor lies below the level.
    """
    shapely = _shapely()
    safe = STOCK_TOP_MM + CLEARANCE_MM
    ops: List[Op] = []
    if fp.facing:
        sx, sy = fp.x0 * 2 + fp.a, fp.y0 * 2 + fp.b
        ops.append(_facing(planner.tool("face", 63.0 if sy > 120 else 50.0), sx, sy, 0.0, STOCK_TOP_MM, safe, up=1.0))

    def layout(rc: float) -> List[Placed]:
        return _layout(feats, fp.x0, fp.y0, fp.a, fp.b, fp.thickness, rc, [])

    # The roughing cutter is chosen on sharp corners where the drawing gives none; the corners are then laid out at the finishing
    # cutter's radius.
    first = layout(default_rc if default_rc is not None else 0.0)
    holes = [p for p in first if p.feature.kind == "hole"]
    height = max([profile_depth] + [p.depth for p in first])
    info: Dict[str, Any] = {"milled_mm3": 0.0, "drilled": 0, "tapped": 0, "reamed": 0, "milled_holes": 0}
    if height <= 0:
        return ops, info

    def shadow_from(placed: List[Placed], drop_holes_upto: Optional[float]):
        def at(z: float) -> Any:
            # Just above the level, as cam/generate.py looks a level up: a floor at the level is open at the level.
            k = z + 0.005
            gone = [p.region for p in placed if -p.depth - (0.01 if p.through else 0.0) < k
                    and not (p.feature.kind == "hole" and drop_holes_upto is not None and _drill_of(p.feature) <= drop_holes_upto + 1.0)]
            return fp.outline.difference(shapely.union_all(gone)) if gone else fp.outline
        return at

    def discs_at(z: float, widest: float) -> Any:
        hit = [p.region.buffer(0.05) for p in holes if _drill_of(p.feature) <= widest + 1.0 and -p.depth - 0.01 <= z <= -0.01]
        return shapely.union_all(hit) if hit else shapely.Polygon()

    if profile_depth <= 0 and all(p.feature.kind == "hole" and _drill_of(p.feature) <= END_MILLS[0] + 1.0 for p in first):
        # Only holes a drill makes: no end mill on this face.
        ops += _drill_ops(holes, planner, safe, info)
        return ops, info
    base = shadow_from(first, None)
    widest = max(6.0, min(fp.a, fp.b) / 3.0) if profile_depth > 0 else max(
        [6.0] + [min(_bbox(p.region)) for p in first if p.feature.kind != "hole"])
    d_rough, rough_note = _rough_cutter(planner, lambda _z: fp.stock, height, lambda zs: {round(z + 0.005, 4): base(z) for z in zs},
                                        lambda z: round(z + 0.005, 4), discs_at, min(widest, END_MILLS[0]))
    d_finish = next((d for d in END_MILLS if d <= d_rough * 0.5), END_MILLS[-1])
    rf = d_finish / 2.0
    placed = layout(default_rc if default_rc is not None else rf)
    holes = [p for p in placed if p.feature.kind == "hole"]
    drilled = [p for p in holes if _drill_of(p.feature) <= d_rough + 1.0]
    drilled_ids = {id(p) for p in drilled}
    milled_holes = [p for p in holes if id(p) not in drilled_ids]
    shadow = shadow_from(placed, d_rough)
    milled = [p for p in placed if id(p) not in drilled_ids]
    if not milled and profile_depth <= 0:
        ops += _drill_ops(drilled, planner, safe, info)
        return ops, info
    if rough_note:
        notes.append(f"{fp.name}: {rough_note}")
    if milled_holes:
        info["milled_holes"] = len(milled_holes)
        notes.append(f"{fp.name}: {len(milled_holes)} holes wider than the roughing cutter are milled (circular pocketing)")

    radii = [p.feature.corner_radius for p in milled if p.feature.kind in ("pocket", "slot") and p.feature.corner_radius is not None]
    radii = [r for r in radii if r > 0]
    corner_r = min(radii) if radii else None
    d_corner: Optional[float] = None
    if corner_r is not None and 2.0 * corner_r * 0.95 < d_finish:
        fit = 2.0 * corner_r * 0.95
        d_corner = next((d for d in END_MILLS if d <= fit), END_MILLS[-1])
        if fit < END_MILLS[-1]:
            warnings.append(f"an inside corner of R{corner_r:g} is tighter than the smallest cutter (D{END_MILLS[-1]:g}): left for a "
                            "smaller tool or EDM")

    ap = min(cut["ap"] * d_rough, AP_MAX_MM)
    floors = sorted({round(-p.depth, 3) for p in milled if not p.through and p.depth < height - 0.05}, reverse=True)
    levels = _levels(height, ap, floors)
    if len(levels) > MAX_LEVELS:
        levels = levels[:MAX_LEVELS]
        warnings.append(f"{fp.name}: more than {MAX_LEVELS} roughing levels: cut short")
    finish_step = min(2.0 * d_finish, 20.0)
    walls = sorted({*np.round(np.arange(-finish_step, -height - 1e-6, -finish_step), 3).tolist(), round(-height, 3), *floors},
                   reverse=True)
    corner_step = min(1.5 * d_corner, finish_step) if d_corner else finish_step
    corner_levels = sorted({*np.round(np.arange(-corner_step, -height - 1e-6, -corner_step), 3).tolist(), round(-height, 3),
                            *floors}, reverse=True) if d_corner else []
    stock = fp.stock

    rough = Op(planner.tool("end", d_rough), "ROUGH Z-LEVEL", ROUGH_MILLING)
    r = d_rough / 2.0
    pos = np.array([-r - 5.0, -r - 5.0])
    prev, prev_block = 0.0, shapely.Polygon()
    for z in levels:
        sh = shadow(z)
        rings = _rings(sh, r + LEAVE_XY_MM, d_rough * 0.5, stock.buffer(r - 0.05), stock)
        cut_z = z + (LEAVE_Z_MM if _near(z, floors) else 0.0)
        pos = _cut_paths(rough, [p for _, p in rings], cut_z, safe, prev + 1.0, prev_block, rough.tool.feed, rough.tool.plunge, pos)
        prev, prev_block = cut_z, sh.buffer(r + LEAVE_XY_MM * 0.5)
    _retract(rough, safe)
    ops.append(rough)

    rest = Op(planner.tool("end", d_finish), "REST ROUGH Z-LEVEL", ROUGH_MILLING)
    ap_rest = min(cut["ap"] * d_finish, AP_MAX_MM)
    pos = np.array([-5.0, -5.0])
    prev, prev_sh = 0.0, shapely.Polygon()
    for z in _levels(height, ap_rest, floors)[:MAX_LEVELS]:
        sh = shadow(z)
        cut_z = z + (LEAVE_Z_MM if _near(z, floors) else 0.0)
        left = _rest(stock, sh, r)
        if not left.is_empty:
            paths = [p for _, p in _rings(sh, rf + LEAVE_XY_MM, d_finish * 0.5, left.buffer(rf), left)]
            pos = _cut_paths(rest, paths, cut_z, safe, prev + 1.0, prev_sh.buffer(rf + LEAVE_XY_MM * 0.5), rest.tool.feed,
                             rest.tool.plunge, pos)
        prev, prev_sh = cut_z, sh
    _retract(rest, safe)
    ops.append(rest)

    fin = Op(planner.tool("finish", d_finish), "FINISH WALLS AND FLOORS", GENERAL_MILL_FINISHING)
    pos = np.array([-rf - 5.0, -rf - 5.0])
    for z in walls:
        sh = shadow(z)
        rings = _rings(sh, rf, d_finish * 0.5, stock.buffer(rf - 0.05), sh.buffer(rf + 1e-3), max_rings=1)
        pos = _cut_paths(fin, [p for _, p in rings], z, safe, z + 1.0, sh.buffer(rf + LEAVE_XY_MM + 0.1), fin.tool.feed,
                         fin.tool.plunge, pos)
    for zf in floors:
        floor = shapely.union_all([p.region for p in milled if not p.through and abs(-p.depth - zf) < 1e-3])
        sh = shadow(zf)
        if floor.is_empty:
            continue
        rings = _rings(sh, rf, d_finish * 0.6, floor.buffer(-0.01), floor)
        pos = _cut_paths(fin, [p for _, p in rings], zf, safe, zf + 1.0, sh.buffer(rf + LEAVE_XY_MM + 0.1), fin.tool.feed,
                         fin.tool.plunge, pos)
    _retract(fin, safe)
    ops.append(fin)
    if d_corner:
        corners = Op(planner.tool("finish", d_corner), "REST FINISH CORNERS", CORNER_PICKING)
        pos = np.array([-5.0, -5.0])
        for z in corner_levels:
            sh = shadow(z)
            paths = _corner_paths(stock, sh, rf, d_corner)
            pos = _cut_paths(corners, paths, z, safe, z + 1.0, sh.buffer(d_corner / 2.0 + LEAVE_XY_MM + 0.1), corners.tool.feed,
                             corners.tool.plunge, pos)
        _retract(corners, safe)
        ops.append(corners)

    info["milled_mm3"] = sum(p.region.area * p.depth for p in milled if p.feature.kind != "hole")
    ops += _drill_ops(drilled, planner, safe, info)
    return ops, info


def _bbox(region: Any) -> Tuple[float, float]:
    x0, y0, x1, y1 = region.bounds
    return x1 - x0, y1 - y0


def _drill_of(f: Feature) -> float:
    if f.thread:
        return f.thread.tap_drill
    return round(f.diameter - _ream_allowance(f.diameter), 2) if f.ream else f.diameter


def _levels(height: float, ap: float, floors: List[float]) -> List[float]:
    """Roughing levels from the face down: every depth of cut, and each feature's floor (so floors are reached exactly)."""
    zs = set(np.round(np.arange(-ap, -height - 1e-6, -ap), 3).tolist())
    zs.add(round(-height, 3))
    for f in floors:
        zs = {z for z in zs if abs(z - f) > 0.3 * ap}
        zs.add(round(f, 3))
    return sorted(zs, reverse=True)


def _drill_ops(placed: List[Placed], planner: Planner, safe: float, info: Dict[str, Any]) -> List[Op]:
    """Spot, drill by size (peck past 3 x D), ream, tap: as cam/generate.py drills a model's holes, from the face (z 0)."""
    if not placed:
        return []
    order = _nearest(placed)
    spot = Op(planner.tool("spot", 10.0), "SPOT DRILL", CENTER_DRILLING)
    ops = [spot]
    for p in order:
        f = p.feature
        spot.moves.append(("drill", p.centre[0], p.centre[1], 0.0, -min(max(f.diameter, f.thread.nominal if f.thread else 0.0), 10.0) / 2.0,
                           0.0, safe))
    for size in sorted({_drill_of(p.feature) for p in order}):
        op = Op(planner.tool("drill", size), f"DRILL D{size:g}", DRILLING)
        pecked: List[bool] = []
        for p in [p for p in order if _drill_of(p.feature) == size]:
            depth = p.depth + (BREAKTHROUGH_MM if p.through else 0.0)
            pecked.append(depth > 3.0 * size)
            op.moves.append(("drill", p.centre[0], p.centre[1], 0.0, -depth, round(size, 3) if depth > 3.0 * size else 0.0, safe))
        # Every hole of it deeper than 3 x the drill: the operation is the catalog's peck drilling (as the model's planner states it).
        if pecked and all(pecked):
            op.operation = PECKING
        ops.append(op)
    info["drilled"] = len(order)
    reamed = [p for p in order if p.feature.ream]
    for d in sorted({p.feature.diameter for p in reamed}):
        drill = planner.rates("drill", d)
        rpm = round(drill.rpm * REAM_SPEED)
        per_rev = drill.feed / max(drill.rpm, 1.0) * REAM_FEED          # the drill's feed a revolution, doubled
        feed = round(min(planner.max_feed, rpm * per_rev))
        tool = Tool(len(planner.tools) + 1, "drill", d, 6, f"REAMER D{d:g}", rpm, feed, feed, vc=round(rpm * math.pi * d / 1000.0, 1),
                    fz=round(per_rev / 6.0, 3))
        planner.tools[f"ream{d:g}"] = tool
        op = Op(tool, f"REAM D{d:g}", REAMING)
        for p in [p for p in reamed if p.feature.diameter == d]:
            op.moves.append(("drill", p.centre[0], p.centre[1], 0.0, -p.depth - (BREAKTHROUGH_MM if p.through else 0.0), 0.0, safe, "ream"))
        ops.append(op)
    info["reamed"] = len(reamed)
    threads = {p.feature.thread.size: p.feature.thread for p in order if p.feature.thread}
    for t in sorted(threads.values(), key=lambda t: (t.nominal, t.pitch)):
        op = Op(planner.tool("tap", t.nominal, t.pitch, f"TAP {t.size}"), f"TAP {t.size}", TAPPING)
        for p in [p for p in order if p.feature.thread is not None and p.feature.thread.size == t.size]:
            h = Hole(np.zeros(3), np.zeros(3), p.depth, p.feature.diameter, p.through, BREAKTHROUGH_MM, t)
            op.moves.append(("drill", p.centre[0], p.centre[1], 0.0, -_tap_depth(h, t), 0.0, safe, "tap"))
        ops.append(op)
        info["tapped"] += len(op.moves)
    return ops


def _nearest(placed: List[Placed]) -> List[Placed]:
    left = list(placed)
    out: List[Placed] = []
    pos = np.array([-1e9, -1e9])
    while left:
        pts = np.array([p.centre for p in left])
        i = int(np.argmin(np.linalg.norm(pts - pos, axis=1)))
        pos = pts[i]
        out.append(left.pop(i))
    return out


# --------------------------------------------------------------------------------------------------------------------------- the part

def generate_from_drawing(form: Dict[str, Any], features: List[Dict[str, Any]], material: str = "steel", max_rpm: float = 12000.0,
                          max_feed_mm_min: float = 10000.0, spindle_kw: Optional[float] = None,
                          reference: Optional[Dict[str, Any]] = None, material_assumed: bool = False) -> Dict[str, Any]:
    """
    The part's NC programs from its drawing: a block's milling setups, or a turned part's two lathe ops. The result has the same shape as
    cam/generate.py's (and cam/turning.py's for a turned part), with `source` "drawing" and every assumption the drawing could not
    settle. Raises ValueError on a request that does not describe a part.
    """
    shape, feats = read_request(form, features)
    if shape["kind"] == "turned":
        return _turned(shape, feats, material, max_rpm, max_feed_mm_min)
    shapely = _shapely()
    warnings: List[str] = []
    assumptions: List[str] = []
    group = material if material in CUTTING else "steel"
    if group != material:
        warnings.append(f"material group '{material}' is not known: cut as steel, which is an assumption")
    elif material_assumed:
        warnings.append(f"the part's material is not recognised: cut as {group.replace('_', ' ')}, which is an assumption. "
                        "Set the material to cut it with its own data.")
    # As for a part with a 3D model: the tool makers' data, with the reference workbook's range beside each (cam/cutting_data.py).
    cut, cutting_sources = with_reference(CUTTING[group], reference, group)
    assumptions.append(
        f"cutting data for {group}, tool makers' metric tables (Haas Tooling, mid values), as for a part with a 3D model: carbide end "
        f"mills {cut['vc']:g} m/min, {_by_diameter(cut['fz'], 10):.3f} mm a tooth at D10, roughing depth {cut['ap']:g} x D (at most "
        f"{AP_MAX_MM:g} mm) and stepover {cut['ae']:g} x D, finishing at {FINISH_FZ:.0%} of the feed a tooth; carbide drills "
        f"{cut['drill_vc']:g} m/min; face mill {cut['face_vc']:g} m/min; taps {cut['tap_vc']:g} m/min (rigid tapping held to "
        f"{RIGID_TAP_MAX_RPM:,.0f} rpm). The machine's spindle and feed limits hold them down")
    L, W, H = shape["length"], shape["width"], shape["height"]
    s = STOCK_SIDE_MM
    sx, sy = L + 2 * s, W + 2 * s
    assumptions.append(f"stock: the drawing's {L:g} x {W:g} x {H:g} mm box plus {s:g} mm a side and {STOCK_TOP_MM:g} mm on the top and "
                       "bottom faces")
    assumptions.append("feature positions are not read from the drawing: each face's features are laid out in rows a "
                       f"{WALL_MM:g} mm wall apart; only the rapid moves between them depend on where they really are")
    kw = spindle_kw if spindle_kw and spindle_kw > 0 else ASSUMED_SPINDLE_KW
    max_mrr = kw * SPINDLE_EFFICIENCY / UNIT_POWER_KW_MIN_CM3[group]
    assumptions.append(f"roughing removes at most {max_mrr:,.0f} cm3/min: {kw:g} kW spindle"
                       f"{'' if spindle_kw and spindle_kw > 0 else ' (assumed: the machine states none)'}")
    planner = Planner(cut, max_rpm, max_feed_mm_min, max_mrr)
    cutting_sources.extend(limit_sources(max_mrr, kw, bool(spindle_kw and spindle_kw > 0), group))

    by_face: Dict[str, List[Feature]] = {f: [x for x in feats if x.face == f] for f in FACES}
    no_rc = [f for f in feats if f.kind == "pocket" and f.corner_radius is None]
    if no_rc:
        assumptions.append(f"{len(no_rc)} pockets have no corner radius on the drawing: taken as the finishing cutter's radius")
    notes: List[str] = []
    programs = []
    totals = {"milled_mm3": 0.0, "drilled": 0, "tapped": 0, "reamed": 0, "milled_holes": 0}
    # Each face in its own planning frame: X and Y on the face, Z out of it, zero on the finished face.
    faces = {
        "top": (L, W, H), "bottom": (L, W, H), "front": (L, H, W), "back": (L, H, W), "left": (W, H, L), "right": (W, H, L),
    }
    n = 0
    for name in FACES:
        a, b, thick = faces[name]
        fs = by_face[name]
        top = name == "top"
        if not fs and name not in ("top", "bottom"):
            continue
        outline = shapely.box(s, s, s + a, s + b) if name in ("top", "bottom") else shapely.box(0.0, 0.0, a, b)
        x0, y0 = (s, s) if name in ("top", "bottom") else (0.0, 0.0)
        # Every instance laid out once, on the whole face: where each pattern copy goes, and whether the face holds them all.
        all_warn: List[str] = []
        laid = _layout(fs, x0, y0, a, b, thick, 0.0, all_warn)
        patterns = _patterns(fs)
        singles = [f for f in fs if id(f) not in patterns]
        # The features planned together (not the patterns) are what an overlap in the layout would undercount.
        lay_warn: List[str] = []
        _layout(singles, x0, y0, a, b, thick, 0.0, lay_warn)
        warnings += lay_warn
        if patterns and any("do not all fit" in w for w in all_warn) and not any("do not all fit" in w for w in lay_warn):
            warnings.append(f"{name}: the face's pattern copies do not all fit in the assumed layout, so some are placed over others; "
                            "each copy is still cut in full, so only the moves between them are off")
        if top:
            stock = shapely.box(0.0, 0.0, sx, sy)
        else:
            # Where material is cleared off this face: its features (a drilled hole's disc stays in the shadow, so no end mill enters it).
            stock = shapely.union_all([p.region for p in _layout(singles, x0, y0, a, b, thick, 0.0, [])]) if singles else shapely.Polygon()
        fp = FacePlan(name, x0, y0, a, b, thick, stock, outline, facing=name in ("top", "bottom"))
        ops, info = _plan_face(fp, singles, planner, cut, None, H if top else 0.0, warnings, notes)
        for key, (feat, count) in patterns.items():
            places = [p for p in laid if id(p.feature) == key]
            p_ops, p_info = _pattern_ops(name, feat, places, thick, planner, cut, warnings, notes)
            ops += p_ops
            for k in totals:
                totals[k] += p_info[k]
            notes.append(f"{name}: a {feat.kind} {feat.length:g} x {feat.width:g} mm drawn {count} times is programmed once and copied to "
                         "each place (a pattern)")
        for k in totals:
            totals[k] += info[k]
        if not any(op.moves for op in ops):
            continue
        n += 1
        title = ("SETUP 1 - TOP" if top else "SETUP 2 - BOTTOM, FLIPPED" if name == "bottom" else f"SETUP {n} - SIDE {name.upper()}")
        programs.append({"name": title, "frame": name, "axis": FACE_AXIS[name],
                         "gcode": _emit(n, title, None, ops, lambda x, y, z: (x, y, z), DRAWING_BANNER), "operations": _stated(ops)})
    assumptions += notes
    assumptions.append(f"the top setup cuts the part's outside to its full {H:g} mm height, as for a model")

    part = L * W * H - totals["milled_mm3"] - sum(math.pi * f.diameter ** 2 / 4.0 * min(f.depth or _thick(f, L, W, H), _thick(f, L, W, H))
                                                  for f in feats if f.kind == "hole")
    stock_mm3 = sx * sy * (H + 2 * STOCK_TOP_MM)
    if totals["tapped"]:
        assumptions.append(f"{totals['tapped']} holes tapped from the drawing's thread callouts, drilled at the tap drill (major "
                           "diameter less one pitch)")
    if totals["reamed"]:
        assumptions.append(f"{totals['reamed']} holes reamed: drilled undersize, reamed at {REAM_SPEED:.0%} of the drill's speed and "
                           f"{REAM_FEED:g} x its feed a revolution")
    warnings.append("chamfers, deburring, engraving and inspection are not in the cycle time")
    return _result(planner_tools(planner), programs, group, [round(sx, 3), round(sy, 3), round(H + 2 * STOCK_TOP_MM, 3)], stock_mm3,
                   max(part, 0.0), {"drilled": totals["drilled"], "found": sum(1 for f in feats if f.kind == "hole"),
                                    "tapped": totals["tapped"]}, assumptions, warnings, "mill", cutting_sources=cutting_sources)


def _patterns(fs: List[Feature]) -> Dict[int, Tuple[Feature, int]]:
    """The face's pockets and slots drawn PATTERN_MIN times or more (read_request repeats one Feature object `count` times), by object."""
    counts: Dict[int, Tuple[Feature, int]] = {}
    for f in fs:
        if f.kind in ("pocket", "slot"):
            counts[id(f)] = (f, counts.get(id(f), (f, 0))[1] + 1)
    return {k: v for k, v in counts.items() if v[1] >= PATTERN_MIN}


def _pattern_ops(face: str, f: Feature, places: List[Placed], thick: float, planner: Planner, cut: Dict[str, Any],
                 warnings: List[str], notes: List[str]) -> Tuple[List[Op], Dict[str, Any]]:
    """
    A pattern's ops: one instance planned on its own (a face just the feature and a wall round it), then each op's moves copied to every
    place the face's layout gave the instances, nearest first, turned a quarter where the layout turned the feature to fit its row. Each
    op cuts every copy before the next tool, as a CAM system runs a pattern; each copy is cut in full, so what is removed is the drawing's
    count times one feature, whatever room the layout found for them.
    """
    shapely = _shapely()
    u, v = f.length, f.width
    a, b = u + 2 * WALL_MM, v + 2 * WALL_MM
    local = _layout([f], 0.0, 0.0, a, b, thick, 0.0, [])
    stock = shapely.union_all([p.region for p in local])
    fp = FacePlan(f"{face} pattern", 0.0, 0.0, a, b, thick, stock, shapely.box(0.0, 0.0, a, b), facing=False)
    one_ops, one_info = _plan_face(fp, [f], planner, cut, None, 0.0, warnings, notes)
    cx, cy = a / 2.0, b / 2.0
    ordered = _nearest(places)
    turned = []
    for p in ordered:
        minx, miny, maxx, maxy = p.region.bounds
        turned.append(abs((maxx - minx) - u) > 1e-3 and abs((maxx - minx) - v) <= 1e-3 and abs(u - v) > 1e-3)

    def moved(m: Tuple, centre: Tuple[float, float], quarter: bool) -> Tuple:
        dx, dy = m[1] - cx, m[2] - cy
        if quarter:
            dx, dy = -dy, dx
        return (m[0], centre[0] + dx, centre[1] + dy, *m[3:])

    ops: List[Op] = []
    for op in one_ops:
        if not op.moves:
            continue
        copy = Op(op.tool, f"{op.label} - PATTERN x{len(ordered)}", op.operation)
        for p, quarter in zip(ordered, turned):
            copy.moves.extend(moved(m, p.centre, quarter) for m in op.moves)
        ops.append(copy)
    n = len(ordered)
    info = {k: (v * n if isinstance(v, (int, float)) else v) for k, v in one_info.items()}
    return ops, info


def _thick(f: Feature, L: float, W: float, H: float) -> float:
    return H if f.face in ("top", "bottom") else W if f.face in ("front", "back") else L


def planner_tools(planner: Planner) -> List[Dict[str, Any]]:
    return [{"number": t.number, "kind": t.kind, "diameter_mm": t.diameter, "teeth": t.teeth, "label": t.label, "rpm": t.rpm,
             "feed_mm_min": t.feed, "vc": t.vc, "fz": t.fz, "ap": t.ap, "ae": t.ae, **({"pitch": t.pitch} if t.pitch else {})}
            for t in planner.tools.values()]


def _result(tools: List[Dict[str, Any]], programs: List[Dict[str, Any]], group: str, stock_dims: List[float], stock_mm3: float,
            part_mm3: float, holes: Dict[str, int], assumptions: List[str], warnings: List[str], kind: str,
            cutting_sources: Optional[List[Dict[str, str]]] = None) -> Dict[str, Any]:
    return {
        "version": VERSION,
        "source": "drawing",
        "material_group": group,
        **({"cutting_sources": cutting_sources} if cutting_sources is not None else {}),
        "tools": tools,
        "programs": programs,
        "stock_mm": stock_dims,
        "volumes_mm3": {"stock": round(stock_mm3, 1), "part": round(part_mm3, 1), "to_remove": round(max(stock_mm3 - part_mm3, 0.0), 1)},
        "unreached_pct": 0.0,
        "holes": holes,
        "assumptions": assumptions,
        "warnings": list(dict.fromkeys(warnings)),
        "kind": kind,
    }


def _turned(shape: Dict[str, Any], feats: List[Feature], material: str, max_rpm: float, max_feed: float) -> Dict[str, Any]:
    """A turned part's two lathe ops from its diameters and lengths (front first), as cam/turning.py turns a model's profile."""
    from cam.turning import BAR_OVER_MM, FACE_STOCK_MM, LEAVE_MM, TURNING, _Emitter, _op, cutting_data, lathe_tools

    warnings: List[str] = []
    assumptions: List[str] = []
    group = material if material in TURNING else "steel"
    if group != material:
        assumptions.append(f"material group '{material}' is not known: cut as steel")
    cut = cutting_data(group)
    assumptions.append(f"cutting data for {group}: turning {cut['vc']:g} m/min, rough {cut['f_rough']:g} and finish {cut['f_finish']:g} "
                       f"mm a revolution, {cut['ap']:g} mm a side a pass; drilling {cut['drill_vc']:g} m/min (general carbide starting "
                       "values), as for a part with a 3D model")
    assumptions.append(f"stock: a bar {BAR_OVER_MM:g} mm a side over the largest diameter, rounded up to a whole mm, {FACE_STOCK_MM:g} mm "
                       "to face on each end; turned in two ops, the part turned round between them")
    assumptions.append(f"roughing leaves {LEAVE_MM:g} mm a side for the finishing passes")
    assumptions.append("the diameters run in the drawing's order from the front end; a blind bore opens on the front end")
    segs = shape["segments"]
    length = sum(ln for _, ln in segs)
    n = int(min(400, max(40, length / 0.25)))
    zs = np.linspace(0.0, length, n)                  # z 0 the back end, length the front (+z), as cam/turning.py's probe frame
    edges = np.cumsum([0.0] + [ln for _, ln in segs])  # from the front
    r_out = np.empty(n)
    for i, z in enumerate(zs):
        from_front = length - z
        k = min(int(np.searchsorted(edges, from_front, side="right")) - 1, len(segs) - 1)
        r_out[i] = segs[max(k, 0)][0] / 2.0
    r_in = np.zeros(n)
    if shape["bore"]:
        depth = shape["bore_depth"] if shape["bore_depth"] is not None else length
        r_in[(length - zs) <= depth + 1e-9] = shape["bore"] / 2.0
    bar_r = math.ceil(float(r_out.max()) + BAR_OVER_MM - 1e-6)
    peak = np.nonzero(r_out >= r_out.max() - 1e-3)[0]
    split = int(peak[len(peak) // 2])
    programs = []
    turret: Dict[str, Dict[str, Any]] = {}
    for op_no, title, idx, sign, face_z in (
        (1, "OP 1 - FRONT", np.arange(n - 1, split - 1, -1), 1.0, length),
        (2, "OP 2 - BACK, TURNED ROUND", np.arange(0, split), -1.0, 0.0),
    ):
        if len(idx) == 0:
            continue
        em = _Emitter(title, None, max_rpm, DRAWING_BANNER, turret)
        _op(em, (zs[idx] - face_z) * sign, r_out[idx], r_in[idx], bar_r, cut, max_rpm, warnings)
        programs.append({"name": title, "frame": f"op {op_no}", "gcode": em.end()})
    off = len(feats)
    if off:
        warnings.append(f"{off} holes, slots, flats or steps off the turning axis need live tooling or a mill: not in this lathe time")
    warnings.append("threads, grooves, chamfers and parting off are not in the cycle time")
    part = sum(math.pi * d ** 2 / 4.0 * ln for d, ln in segs)
    if shape["bore"]:
        part -= math.pi * shape["bore"] ** 2 / 4.0 * (shape["bore_depth"] if shape["bore_depth"] is not None else length)
    stock_mm3 = math.pi * bar_r ** 2 * (length + 2 * FACE_STOCK_MM)
    return _result(lathe_tools(turret, max_rpm), programs, group, [2.0 * bar_r, round(length + 2 * FACE_STOCK_MM, 3)], stock_mm3, part,
                   {"drilled": 0, "found": 0}, assumptions, warnings, "lathe")
