from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Any, Optional

from drawing3d.build import NotBuilt, _usable
from drawing3d.section_profile import CENTRE_PT, SNAP_PT, Turned, tokens_of_view
from drawing3d.solve import TIP_PT, Axis

PITCH_TOLERANCES = 8.0
PITCH_STEPS = 3
TAPER_SHARE = 0.9
LOOSE_SHARE = 0.15
COUNT = re.compile(r"^\s*(\d+)\s*[-xX×]")


@dataclass
class _Group:
    feature: dict[str, Any]
    kind: str
    size: float
    token: str
    places: list[tuple[float, float]]
    top: Optional[float] = None
    top_token: Optional[str] = None
    mm: list[tuple[float, float]] = field(default_factory=list)


def _printed_count(feature: dict[str, Any], tokens: dict[str, dict[str, Any]]) -> Optional[int]:
    for i in [feature.get("countToken")] + list(feature.get("sizeTokens", [])):
        t = tokens.get(i) if i else None
        if t is None:
            continue
        if t.get("count") is not None:
            return int(t["count"])
        found = COUNT.match(t.get("text", ""))
        if found:
            return int(found.group(1))
    return None


def _holes(turned: Turned, sheet: dict[str, Any], interpretation: dict[str, Any], tokens: dict[str, dict[str, Any]],
           flags: list[str]) -> list[_Group]:
    mm = turned.plan["scale"]["mmPerPt"]
    cx, cy = turned.centre
    wanted = []
    for f in interpretation.get("features", []):
        if f.get("kind") != "hole" or f.get("onAxis"):
            continue
        sizes = [tokens[i] for i in f.get("sizeTokens", []) if i in tokens and _usable(tokens[i]) and tokens[i]["kind"] == "diameter"]
        if len({t["value"] for t in sizes}) != 1:
            flags.append(f"Not in the solid: \"{f.get('stated', '')}\" has no single printed diameter")
        elif not f.get("through"):
            flags.append(f"Not in the solid: \"{f.get('stated', '')}\" is not a through hole, and its depth is not built yet")
        elif not any(w.size == sizes[0]["value"] for w in wanted):
            wanted.append(_Group(f, "hole", sizes[0]["value"], sizes[0]["id"], []))
    if not wanted:
        return []
    for s in sheet["segments"]:
        if s.get("view") != turned.plan["id"] or s["kind"] != "circle" or math.dist((s["cx"], s["cy"]), (cx, cy)) <= CENTRE_PT:
            continue
        drawn = 2 * s["r"] * mm
        near = min(wanted, key=lambda w: abs(w.size - drawn))
        if abs(near.size - drawn) <= 2 * SNAP_PT * mm:
            near.places.append((s["cx"] - cx, cy - s["cy"]))
    for w in wanted:
        if not w.places:
            flags.append(f"Not in the solid: no circle of {w.size:g} mm is drawn in the view along the axis for \"{w.feature.get('stated', '')}\"")
    return [w for w in wanted if w.places]


def _squares(lines: list[dict[str, Any]], side_pt: float, within: float = SNAP_PT) -> list[tuple[float, float]]:
    flat = sorted((l for l in lines if abs(l["y0"] - l["y1"]) <= 0.1 and abs(abs(l["x1"] - l["x0"]) - side_pt) <= within),
                  key=lambda l: l["y0"])
    upright: dict[int, list[tuple[float, float, float]]] = {}
    for l in lines:
        if abs(l["x0"] - l["x1"]) <= 0.1 and abs(abs(l["y1"] - l["y0"]) - side_pt) <= within:
            upright.setdefault(int(l["x0"] // 1), []).append((l["x0"], min(l["y0"], l["y1"]), max(l["y0"], l["y1"])))

    def side(x: float, y0: float, y1: float) -> bool:
        return any(abs(ux - x) <= SNAP_PT and abs(a - y0) <= SNAP_PT and abs(b - y1) <= SNAP_PT
                   for cell in (int(x // 1) - 1, int(x // 1), int(x // 1) + 1) for ux, a, b in upright.get(cell, ()))

    found: list[tuple[float, float]] = []
    for i, top in enumerate(flat):
        x0, x1 = min(top["x0"], top["x1"]), max(top["x0"], top["x1"])
        for low in flat[i + 1:]:
            if low["y0"] - top["y0"] > side_pt + within:
                break
            if abs(low["y0"] - top["y0"] - (x1 - x0)) > SNAP_PT:
                continue
            if abs(min(low["x0"], low["x1"]) - x0) > SNAP_PT or abs(max(low["x0"], low["x1"]) - x1) > SNAP_PT:
                continue
            if side(x0, top["y0"], low["y0"]) and side(x1, top["y0"], low["y0"]):
                centre = ((x0 + x1) / 2, (top["y0"] + low["y0"]) / 2)
                if not any(math.dist(centre, c) <= SNAP_PT for c in found[-8:]):
                    found.append(centre)
    return found


def _bosses(turned: Turned, sheet: dict[str, Any], interpretation: dict[str, Any], tokens: dict[str, dict[str, Any]],
            taken: set[int], flags: list[str]) -> list[_Group]:
    mm = turned.plan["scale"]["mmPerPt"]
    cx, cy = turned.centre
    lines = [s for s in sheet["segments"] if s.get("view") == turned.plan["id"] and s["kind"] == "line"]
    out: list[_Group] = []
    for f in interpretation.get("features", []):
        if id(f) in taken or f.get("onAxis") or f.get("kind") in ("hole", "threaded_hole", "chamfer", "fillet", "bore"):
            continue
        sizes = sorted((tokens[i] for i in f.get("sizeTokens", []) if i in tokens and _usable(tokens[i]) and tokens[i]["kind"] == "linear"),
                       key=lambda t: -t["value"])
        for t in sizes:
            if any(g.size == t["value"] for g in out):
                break
            squares = _squares(lines, t["value"] / mm)
            if len(squares) < 2:
                continue
            printed = _printed_count(f, tokens)
            if printed is not None and len(squares) < printed:
                loose = [c for c in _squares(lines, t["value"] / mm, max(SNAP_PT, LOOSE_SHARE * t["value"] / mm))
                         if not any(math.dist(c, q) <= SNAP_PT for q in squares)]
                if loose and len(squares) + len(loose) <= printed:
                    flags.append(f"{len(loose)} of the {t['value']:g} mm square bosses are drawn at another size: built at the printed {t['value']:g} mm")
                    squares += loose
            group = _Group(f, "boss", t["value"], t["id"], [(x - cx, cy - y) for x, y in squares])
            for small in (s for s in sizes if s["value"] < t["value"]):
                inner = _squares(lines, small["value"] / mm)
                held = sum(any(math.dist(c, q) <= SNAP_PT for q in inner) for c in squares)
                if held >= TAPER_SHARE * len(squares):
                    group.top, group.top_token = small["value"], small["id"]
                    break
            out.append(group)
            break
    return out


def _pitch(axis: Axis, nodes: list[int], along: list[dict[str, Any]], mm: float) -> bool:
    tol = SNAP_PT * mm
    drawn = {n: axis.lines[n] * mm for n in nodes}
    values: dict[float, str] = {}
    for t in along:
        values.setdefault(t["value"], t["id"])
    best: Optional[tuple[float, float, dict[int, tuple[float, list[str]]]]] = None
    for pitch, token in values.items():
        if pitch < PITCH_TOLERANCES * tol:
            continue
        offsets: list[list[tuple[float, list[str]]]] = [[(0.0, [token])]]
        for other, other_token in values.items():
            if other != pitch and 2 * tol < other / 2 < pitch - 2 * tol:
                offsets.append([(other / 2, [token, other_token]), (-other / 2, [token, other_token])])
        for choice in offsets:
            placed: dict[int, tuple[float, list[str]]] = {}
            worst = 0.0
            steps = set()
            for n, c in drawn.items():
                fits = [(abs(c - (round((c - o) / pitch) * pitch + o)), round((c - o) / pitch), o, ids) for o, ids in choice]
                err, step, o, ids = min(fits, key=lambda f: f[0])
                if err > tol:
                    break
                placed[n] = (step * pitch + o, ids)
                steps.add(step)
                worst = max(worst, err)
            else:
                if len(steps) >= PITCH_STEPS and any(s + 1 in steps for s in steps):
                    rank = (len(choice), worst)
                    if best is None or rank < (best[0], best[1]):
                        best = (len(choice), worst, placed)
    if best is None:
        return False
    for n, (value, ids) in best[2].items():
        axis.anchor(n, value, "+".join(ids))
    return True


def add_patterns(turned: Turned, sheet: dict[str, Any], interpretation: dict[str, Any], tokens: dict[str, dict[str, Any]]) -> Any:
    flags = turned.flags
    plan = turned.plan
    mm = plan["scale"]["mmPerPt"]
    cx, cy = turned.centre
    holes = _holes(turned, sheet, interpretation, tokens, flags)
    bosses = _bosses(turned, sheet, interpretation, tokens, {id(g.feature) for g in holes}, flags)
    groups = holes + bosses
    built = {id(g.feature) for g in groups}
    for f in interpretation.get("features", []):
        if id(f) in built or f.get("onAxis") or f.get("kind") in ("chamfer", "fillet", "bore", "hole", "pattern"):
            continue
        flags.append(f"Not in the solid: \"{f.get('stated', '')}\"")
    if not groups:
        return turned.shape

    u = Axis([p[0] for g in groups for p in g.places], mm, origin_pt=0.0)
    v = Axis([p[1] for g in groups for p in g.places], mm, origin_pt=0.0)

    details = {w.get("view") for w in interpretation.get("views", []) if w.get("role") == "detail"}
    views = [plan] + [w for w in sheet["views"] if w["id"] in details]
    named = {t["id"] for w in views for t in tokens_of_view(sheet, w)}
    across, up = [], []
    for d in sheet.get("dimensions", []):
        t = tokens.get(d["token"])
        if t is None or t["id"] not in named or not _usable(t) or t["kind"] != "linear" or d.get("agrees") is False:
            continue
        if abs(d["y0"] - d["y1"]) <= 0.5:
            across.append(t)
        elif abs(d["x0"] - d["x1"]) <= 0.5:
            up.append(t)
    for g in groups:
        for axis, along, k, name in ((u, across, 0, "across"), (v, up, 1, "up")):
            nodes = sorted({axis.node(p[k]) for p in g.places} - {None})
            if len(nodes) >= PITCH_STEPS:
                _pitch(axis, nodes, along, mm)

    for d in sheet.get("dimensions", []):
        t = tokens.get(d["token"])
        if d.get("view") != plan["id"] or t is None or not _usable(t) or t["kind"] != "linear":
            continue
        if abs(d["y0"] - d["y1"]) <= 0.5:
            axis, p0, p1 = u, d["x0"] - cx, d["x1"] - cx
        elif abs(d["x0"] - d["x1"]) <= 0.5:
            axis, p0, p1 = v, cy - d["y0"], cy - d["y1"]
        else:
            continue
        a = 0 if abs(p0) <= TIP_PT and axis.node(p0, SNAP_PT) is None else axis.node(p0, TIP_PT)
        b = 0 if abs(p1) <= TIP_PT and axis.node(p1, SNAP_PT) is None else axis.node(p1, TIP_PT)
        if a is None or b is None or a == b:
            continue
        if a != 0 and b != 0 and abs(p0 + p1) <= 1.0:
            axis.anchor(a, math.copysign(t["value"] / 2, p0), t["id"])
            axis.anchor(b, math.copysign(t["value"] / 2, p1), t["id"])
        else:
            axis.relate(a, b, math.copysign(t["value"], p1 - p0), t["id"])
    for axis, name in ((u, "across the view along the axis"), (v, "up the view along the axis")):
        flags.extend(f"Conflicting dimensions ({name}): {c}" for c in axis.conflicts)

    us, vs = u.solve(), v.solve()
    used_u, used_v = set(), set()
    for g in groups:
        for pu, pv in g.places:
            a, b = u.node(pu), v.node(pv)
            used_u.add(a)
            used_v.add(b)
            g.mm.append((us[u.index(a)].mm, vs[v.index(b)].mm))
    for axis, solved, used, name in ((u, us, used_u, "u"), (v, vs, used_v, "v")):
        turned.coordinates += [{"axis": name, "pt": round(c.pt, 3), "mm": round(c.mm, 6), "tokens": c.tokens, "fromScale": c.from_scale}
                               for n, c in enumerate(solved) if n + 1 in used]
    scaled = sum(c["fromScale"] for c in turned.coordinates if c["axis"] in ("u", "v"))
    if scaled:
        flags.append(f"{scaled} rows or columns of the features off the axis are placed by the drawing's scale: no printed pitch or dimension reaches them")

    for g in groups:
        printed = _printed_count(g.feature, tokens)
        what = f"{g.size:g} mm {'holes' if g.kind == 'hole' else 'square bosses'}"
        if printed is not None and printed != len(g.places):
            flags.append(f"The sheet prints {printed} {what} and draws {len(g.places)}: the solid has the {len(g.places)} drawn")

    return _build(turned, groups, flags)


def _build(turned: Turned, groups: list[_Group], flags: list[str]) -> Any:
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakePolygon, BRepBuilderAPI_Transform
    from OCC.Core.BRepOffsetAPI import BRepOffsetAPI_ThruSections
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeCylinder
    from OCC.Core.gp import gp_Ax2, gp_Dir, gp_Pnt, gp_Trsf, gp_Vec
    from OCC.Core.TopTools import TopTools_ListOfShape

    holes = [g for g in groups if g.kind == "hole"]
    bosses = [g for g in groups if g.kind == "boss"]
    level = None
    if bosses:
        if len(turned.levels) != 1:
            raise NotBuilt("the section does not show one face that the square bosses stand on and one height they reach")
        level = turned.levels[0]
        if level["fromScale"]:
            flags.append("The height of the square bosses is placed by the drawing's scale: no printed dimension reaches it")
    side = 1.0 if level is None or level["tip"] < level["base"] else -1.0
    if level is None and any(not any(math.dist((-pu, pv), q) <= 1e-6 for q in g.mm) for g in holes for pu, pv in g.mm):
        flags.append("Which face the view along the axis shows is not known, and the holes are not the same seen from either: the solid may be the mirror image")

    def many(shapes: list) -> Any:
        tools = TopTools_ListOfShape()
        for s in shapes:
            tools.Append(s)
        return tools

    def combine(operation: Any, body: Any, shapes: list, what: str) -> Any:
        args = TopTools_ListOfShape()
        args.Append(body)
        operation.SetArguments(args)
        operation.SetTools(many(shapes))
        operation.SetRunParallel(True)
        operation.Build()
        if not operation.IsDone():
            raise NotBuilt(f"the {what} could not be put on the turned body")
        return operation.Shape()

    shape = turned.shape
    if bosses:
        solids = []
        for g in bosses:
            top = g.top if g.top is not None else g.size
            sections = BRepOffsetAPI_ThruSections(True, True)
            for x, half in ((level["base"], g.size / 2), (level["tip"], top / 2)):
                polygon = BRepBuilderAPI_MakePolygon()
                for y, z in ((-half, -half), (half, -half), (half, half), (-half, half)):
                    polygon.Add(gp_Pnt(x, y, z))
                polygon.Close()
                sections.AddWire(polygon.Wire())
            sections.Build()
            one = sections.Shape()
            for pu, pv in g.mm:
                move = gp_Trsf()
                move.SetTranslation(gp_Vec(0.0, pv, side * pu))
                solids.append(BRepBuilderAPI_Transform(one, move, True).Shape())
        shape = combine(BRepAlgoAPI_Fuse(), shape, solids, "square bosses")
    if holes:
        x0 = min(turned.x_min, level["tip"] if level else turned.x_min) - 1.0
        x1 = max(turned.x_max, level["tip"] if level else turned.x_max) + 1.0
        tools = [BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(x0, pv, side * pu), gp_Dir(1, 0, 0)), g.size / 2, x1 - x0).Shape()
                 for g in holes for pu, pv in g.mm]
        shape = combine(BRepAlgoAPI_Cut(), shape, tools, "holes")
    return shape
