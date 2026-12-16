"""Stage 3b of the drawing-to-solid reconstruction: a turned part's profile read from a section that cuts through
features off its axis.

A section through a turned part that carries holes, pockets or bosses off its axis shows them cut. Turned about the
axis as drawn, each would become a ring. What IS turned shows twice on the sheet: as a corner of the section, and as a
circle about the part's centre in the view along the axis. So the profile is the section's outline with every corner
left out that no such circle confirms: a row of teeth standing on a face is cut back to the face they stand on. The
levels of what was left out (the face it stands on and how far it reaches) are kept for stage 3c (patterns.py), which
builds those features where the view along the axis draws them.

Every coordinate is exact from a printed value, by one of these, in this order:
  - an arrowed dimension of the section;
  - a circle of the view along the axis with a printed diameter (the corner at that radius);
  - a line drawn at a printed angle, once one of its ends is known (a 45 degree chamfer);
  - an arc with a printed radius, tangent to its neighbours (a fillet's centre is its radius in from both);
  - a printed size of the section equal to a drawn distance from a known face (listed in `flags`: no arrow ties it).
A coordinate none of them reaches is placed by the scale and marked `fromScale`: the solid then stays at review.

Pure geometry from the given data: no PDF is read and no AI is called here.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Optional

from drawing3d.build import (JOIN_PT, MATCH_SHARE, NotBuilt, _area, _boundaries, _dimensions_in, _face, _faces, _inside,
                             _outline, _transposed, _usable, _whole_circle, _wire)
from drawing3d.solve import GRID_PT, TIP_PT, Axis

# A drawn position stands for a printed one when they agree within this (points): a CAD program writes a sheet's
# coordinates rounded to about a tenth of a point.
SNAP_PT = 0.3
# Circles whose centres are this close (points) share one centre.
CENTRE_PT = 0.5
# A line is drawn at a printed angle when its drawn angle is within this (degrees): a short chamfer's ends are rounded
# to the sheet's grid, which turns it by a few degrees.
ANGLE_DEG = 5.0
# How far outside a view's box (points) a size may be written and still belong to that view.
VIEW_MARGIN_PT = 40.0

Point = tuple[float, float]


@dataclass
class _Run:
    """One edge of a chain, in sheet points, in the direction the chain runs."""
    kind: str                           # "line" or "arc"
    a: Point
    b: Point
    seg: Optional[dict[str, Any]] = None


@dataclass
class Turned:
    """The turned body and what stage 3c needs to add the features the section cut through."""
    shape: Any
    flags: list[str]
    coordinates: list[dict[str, Any]]
    plan: dict[str, Any]                # the view along the axis
    centre: Point                       # the part's centre in it (sheet points)
    x_min: float                        # the body's extent along its axis (model millimetres)
    x_max: float
    # What stood on a face square to the axis and was left out of the turned profile: the face's level and the level
    # it reaches to (model millimetres along the axis), each exact or from the scale.
    levels: list[dict[str, Any]] = field(default_factory=list)


# ---------------------------------------------------------------------------------------------------------------------
# The view along the axis
# ---------------------------------------------------------------------------------------------------------------------

def tokens_of_view(sheet: dict[str, Any], view: dict[str, Any]) -> list[dict[str, Any]]:
    """The sizes written for a view: those in or beside its box, nearer to it than to any other view."""
    def off(v: dict[str, Any], x: float, y: float) -> float:
        x0, y0, x1, y1 = v["box"]
        return max(x0 - x, 0.0, x - x1) + max(y0 - y, 0.0, y - y1)

    out = []
    for t in sheet["tokens"]:
        if not _usable(t):
            continue
        x, y = (t["box"][0] + t["box"][2]) / 2, (t["box"][1] + t["box"][3]) / 2
        mine = off(view, x, y)
        if mine <= VIEW_MARGIN_PT and all(off(v, x, y) >= mine for v in sheet["views"] if v["id"] != view["id"]):
            out.append(t)
    return out


def concentric_circles(sheet: dict[str, Any], view: dict[str, Any]) -> tuple[Optional[Point], list[dict[str, Any]]]:
    """The whole circles of a view that share the centre of its largest one: a turned part seen along its axis."""
    circles = [s for s in sheet["segments"] if s.get("view") == view["id"] and (s["kind"] == "circle" or _whole_circle(s))]
    if not circles:
        return None, []
    largest = max(circles, key=lambda c: c["r"])
    centre = (largest["cx"], largest["cy"])
    group = [c for c in circles if math.dist((c["cx"], c["cy"]), centre) <= CENTRE_PT]
    return centre, sorted(group, key=lambda c: -c["r"])


def _axis(coords: list[float], radii_pt: list[float]) -> tuple[Optional[float], int]:
    """Where a turned part's axis crosses one direction of its section: the place that has a corner of the section at
    the radius of the largest circle of the view along the axis on both sides, and of the most of its other circles.
    Returns the place and how many circles it has both corners for."""
    values = sorted({round(c, 2) for c in coords})

    def has(at: float) -> bool:
        return any(abs(c - at) <= SNAP_PT for c in values)

    best: tuple[Optional[float], int] = (None, 0)
    for i, low in enumerate(values):
        for high in values[i + 1:]:
            if abs((high - low) - 2 * radii_pt[0]) > 2 * SNAP_PT:
                continue
            mid = (low + high) / 2
            score = sum(has(mid - q) and has(mid + q) for q in radii_pt)
            if score > best[1]:
                best = (mid, score)
    return best


def _plan(sheet: dict[str, Any], profile: dict[str, Any], xs: list[float], ys: list[float]) -> tuple[dict, Point, list[dict], bool, float]:
    """The view along the axis, and the axis in the section: the view whose circles about one centre have the most of
    their radii as corners of the section either side of one line. `xs` and `ys` are the corners of the section's
    outline. The answer says whether the section is drawn with its axis across the sheet (True) or up it, and where
    the axis is in that direction."""
    mm = profile["scale"]["mmPerPt"]
    best = None
    for v in sheet["views"]:
        plan_mm = v["scale"].get("mmPerPt")
        if v["id"] == profile["id"] or not plan_mm:
            continue
        centre, circles = concentric_circles(sheet, v)
        if centre is None or len(circles) < 2:
            continue
        radii_pt = [c["r"] * plan_mm / mm for c in circles]
        for lying, coords in ((True, ys), (False, xs)):
            at, score = _axis(coords, radii_pt)
            if at is not None and score >= 2 and (best is None or score > best[0]):
                best = (score, v, centre, circles, lying, at)
    if best is None:
        raise NotBuilt("the profile is a section through features off the axis, and no view along the axis shows the "
                       "part's circles to tell which of its corners are turned")
    return best[1:]


def _clean(outline):
    """The outline without the strokes drawn twice over one another (an extension line drawn along a face, in a sheet
    of one pen), and without what then ends in the air."""
    seen: set[tuple[int, int]] = set()
    edges = []
    for e in outline.edges:
        key = (min(e.a, e.b), max(e.a, e.b))
        if e.kind == "line" and key in seen:
            continue
        if e.kind == "line":
            seen.add(key)
        edges.append(e)
    outline.edges = edges
    while True:
        degree = [0] * len(outline.corners)
        for e in outline.edges:
            degree[e.a] += 1
            degree[e.b] += 1
        loose = [e for e in outline.edges if degree[e.a] == 1 or degree[e.b] == 1]
        if not loose:
            return outline
        outline.edges = [e for e in outline.edges if e not in loose]


# ---------------------------------------------------------------------------------------------------------------------
# Chains: the part of an outline above the axis
# ---------------------------------------------------------------------------------------------------------------------

def _directed(outline, boundary) -> list[_Run]:
    runs = []
    for edge, start in boundary:
        s = edge.seg
        a, b = (s["x0"], s["y0"]), (s["x1"], s["y1"])
        if math.dist(b, outline.corners[start]) < math.dist(a, outline.corners[start]):
            a, b = b, a
        runs.append(_Run(edge.kind, a, b, s if edge.kind == "arc" else None))
    return runs


def _upper(runs: list[_Run], axis_y: float) -> list[_Run]:
    """The part of a closed loop above the axis (up the sheet), from where it leaves the axis to where it comes back."""
    kept: list[Optional[_Run]] = []
    for r in runs:
        ha, hb = axis_y - r.a[1], axis_y - r.b[1]
        if ha <= GRID_PT and hb <= GRID_PT:
            kept.append(None)
        elif ha >= -GRID_PT and hb >= -GRID_PT:
            a = (r.a[0], axis_y) if ha <= GRID_PT else r.a
            b = (r.b[0], axis_y) if hb <= GRID_PT else r.b
            kept.append(_Run(r.kind, a, b, r.seg))
        elif r.kind != "line":
            raise NotBuilt("an arc of the section crosses the part's axis")
        else:
            t = ha / (ha - hb)
            cut = (r.a[0] + t * (r.b[0] - r.a[0]), axis_y)
            kept.append(_Run("line", cut, r.b) if ha < 0 else _Run("line", r.a, cut))
    n = len(kept)
    starts = [i for i in range(n) if kept[i] is not None and kept[i - 1] is None]
    if len(starts) != 1:
        raise NotBuilt("the section's outline does not leave its axis once and come back once")
    out = []
    for k in range(n):
        r = kept[(starts[0] + k) % n]
        if r is None:
            break
        out.append(r)
    if abs(out[0].a[1] - axis_y) > GRID_PT or abs(out[-1].b[1] - axis_y) > GRID_PT:
        raise NotBuilt("the section's outline does not close on its axis")
    return out


def _on(p: Point, r: _Run) -> bool:
    """Whether a point lies on a line run, strictly between its ends."""
    dx, dy = r.b[0] - r.a[0], r.b[1] - r.a[1]
    length = math.hypot(dx, dy)
    if length <= GRID_PT:
        return False
    along = ((p[0] - r.a[0]) * dx + (p[1] - r.a[1]) * dy) / length
    off = abs((p[0] - r.a[0]) * dy - (p[1] - r.a[1]) * dx) / length
    return off <= GRID_PT and GRID_PT < along < length - GRID_PT


def _joined(runs: list[_Run]) -> list[_Run]:
    """Consecutive edges made to meet: where one ends part way along the next (a stroke drawn on past a corner), the
    longer one is cut there."""
    out = [runs[0]]
    for nxt in runs[1:]:
        prev = out[-1]
        if nxt.kind == "line" and _on(prev.b, nxt):
            nxt = _Run("line", prev.b, nxt.b)
        elif prev.kind == "line" and _on(nxt.a, prev):
            out[-1] = _Run("line", prev.a, nxt.a)
        out.append(nxt)
    return out


def _turned_only(runs: list[_Run], axis_y: float, radii_pt: list[float], flags: list[str]) -> tuple[list[_Run], list[dict[str, float]]]:
    """The chain with every corner left out that is not turned: a corner between two lines stays only at a radius the
    view along the axis draws a circle at. What was left out must leave one straight line behind it (the face those
    features stand on). Returns the chain and, for faces square to the axis, the levels left out (sheet points)."""
    def confirmed(i: int) -> bool:
        if runs[i - 1].kind == "arc" or runs[i].kind == "arc":
            return True
        r = axis_y - runs[i].a[1]
        return r <= GRID_PT or any(abs(r - q) <= SNAP_PT for q in radii_pt)

    keep = [0] + [i for i in range(1, len(runs)) if confirmed(i)] + [len(runs)]
    out: list[_Run] = []
    levels: list[dict[str, float]] = []
    for i, j in zip(keep, keep[1:]):
        if j == i + 1:
            out.append(runs[i])
            continue
        a, b = runs[i].a, runs[j - 1].b
        dx, dy = b[0] - a[0], b[1] - a[1]
        length = math.hypot(dx, dy)

        def off(p: Point) -> float:
            return ((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / length if length > GRID_PT else math.dist(p, a)

        inner = [runs[k].a for k in range(i + 1, j)]
        if length <= JOIN_PT:
            continue                    # out and back to one point: a stroke standing on the outline, not a face
        # Corners between collinear pieces of one stroke are no corners: nothing was left out there.
        if all(abs(off(p)) <= GRID_PT for p in inner):
            out.append(_Run("line", a, b))
            continue
        along = any(abs(off(runs[k].a)) <= JOIN_PT and abs(off(runs[k].b)) <= JOIN_PT for k in range(i, j) if runs[k].kind == "line")
        if not along and abs(dx) > GRID_PT and abs(dy) > GRID_PT:
            raise NotBuilt("the section has a corner that the view along the axis shows no circle for, and what stands "
                           "there is not on one straight face")
        far = max(inner, key=lambda p: abs(off(p)))
        if abs(dx) <= GRID_PT:
            levels.append({"base": a[0], "tip": far[0]})
        else:
            flags.append("Lines of the section standing on a face that is not square to the axis, which no circle of the view "
                         "along the axis confirms, were left out of the turned profile (a feature cut by the section, or "
                         "dimension lines drawn in the outline's pen)")
        out.append(_Run("line", a, b))
    return _joined(out), levels


# ---------------------------------------------------------------------------------------------------------------------
# Solving the chains
# ---------------------------------------------------------------------------------------------------------------------

class _Frame:
    """The chains' grid lines along the axis (x) and as radii from it (r), and the printed values that tie them."""

    def __init__(self, chains: list[list[_Run]], extra_x: list[float], mm: float, axis_y: float):
        self.mm, self.axis_y = mm, axis_y
        xs, rs = list(extra_x), []
        for chain in chains:
            for run in chain:
                for px, py in (run.a, run.b):
                    xs.append(px)
                    rs.append(axis_y - py)
                if run.seg is not None:
                    xs.append(run.seg["cx"])
                    rs.append(axis_y - run.seg["cy"])
        self.x = Axis(xs, mm)
        self.r = Axis([v for v in rs if v > GRID_PT], mm, origin_pt=0.0)
        self.x_datum: Optional[int] = None

    def xn(self, px: float, within: float = GRID_PT) -> Optional[int]:
        return self.x.node(px, within)

    def rn(self, py: float, within: float = GRID_PT) -> Optional[int]:
        """The radius grid line of a sheet height: 0 is the axis itself."""
        r = self.axis_y - py
        return 0 if abs(r) <= GRID_PT else self.r.node(abs(r), within)

    def x_known(self, node: int) -> bool:
        return self.x_datum is not None and self.x.tied(self.x_datum, node) is not None

    def r_known(self, node: int) -> bool:
        return self.r.tied(0, node) is not None


def _angle_tokens(tokens: dict[str, dict[str, Any]], candidates: set[str]) -> list[dict[str, Any]]:
    return [tokens[i] for i in sorted(candidates) if i in tokens and _usable(tokens[i]) and tokens[i]["kind"] == "angle"]


def _radius_tokens(interpretation: dict[str, Any], tokens: dict[str, dict[str, Any]], candidates: set[str]) -> list[dict[str, Any]]:
    """The printed radii: sizes read as a radius, and the sizes the interpretation gives a fillet (an "R" written apart
    from its number leaves the number read as a plain size)."""
    ids = {i for i in candidates if i in tokens and tokens[i]["kind"] == "radius"}
    for f in interpretation.get("features", []):
        if f.get("kind") == "fillet":
            ids |= {i for i in f.get("sizeTokens", []) if i in tokens and tokens[i]["kind"] in ("radius", "linear")}
    return [tokens[i] for i in sorted(ids) if _usable(tokens[i])]


def _one(values: dict[float, str]) -> Optional[tuple[float, str]]:
    return next(iter(values.items())) if len(values) == 1 else None


def _solve(frame: _Frame, chains: list[list[_Run]], sheet: dict[str, Any], view: dict[str, Any], interpretation: dict[str, Any],
           tokens: dict[str, dict[str, Any]], candidates: set[str], plan: dict[str, Any], circles: list[dict[str, Any]],
           sizes: list[dict[str, Any]], flags: list[str]) -> None:
    mm, axis_y, x, r = frame.mm, frame.axis_y, frame.x, frame.r
    tol_mm = SNAP_PT * mm

    # 1. The section's arrowed dimensions.
    for d, t in _dimensions_in(sheet, view["id"], tokens):
        if abs(d["y0"] - d["y1"]) <= 0.5:
            a, b = frame.xn(d["x0"], TIP_PT), frame.xn(d["x1"], TIP_PT)
            if a is not None and b is not None and a != b and x.relate(a, b, math.copysign(t["value"], d["x1"] - d["x0"]), t["id"]):
                frame.x_datum = a if frame.x_datum is None else frame.x_datum
        elif abs(d["x0"] - d["x1"]) <= 0.5:
            h0, h1 = axis_y - d["y0"], axis_y - d["y1"]
            a, b = r.node(abs(h0), TIP_PT), r.node(abs(h1), TIP_PT)
            if a is None or b is None:
                continue
            if h0 * h1 < 0 and a == b:
                r.anchor(a, t["value"] / 2, t["id"])
            elif h0 * h1 > 0 and a != b:
                r.relate(a, b, math.copysign(t["value"], abs(h1) - abs(h0)), t["id"])

    # 2. A circle about the centre in the view along the axis, with a printed diameter: the corner at that radius. Each
    #    printed diameter goes to the one circle nearest its size.
    plan_mm = plan["scale"]["mmPerPt"]
    for t in (tokens[i] for i in sorted(candidates) if i in tokens):
        if not _usable(t) or t["kind"] != "diameter":
            continue
        near = min(circles, key=lambda c: abs(2 * c["r"] * plan_mm - t["value"]))
        if abs(2 * near["r"] * plan_mm - t["value"]) > 2 * SNAP_PT * plan_mm:
            continue
        node = r.node(near["r"] * plan_mm / mm, SNAP_PT)
        if node is not None:
            r.anchor(node, t["value"] / 2, t["id"])

    if frame.x_datum is None:
        # No arrowed dimension along the axis: sizes are measured from the end face the chain starts on.
        frame.x_datum = frame.xn(chains[0][0].a[0])

    angles = _angle_tokens(tokens, candidates)
    radii = _radius_tokens(interpretation, tokens, candidates)
    by_size: set[str] = set()
    arrowed = {d["token"] for d in sheet.get("dimensions", [])}
    runs = [run for chain in chains for run in chain]

    def sloped() -> bool:
        """3. A line drawn at a printed angle: the change in radius follows from the change along the axis, or back."""
        moved = False
        for run in runs:
            dx, dr = run.b[0] - run.a[0], run.a[1] - run.b[1]
            if run.kind != "line" or abs(dx) <= GRID_PT or abs(dr) <= GRID_PT:
                continue
            drawn = math.degrees(math.atan2(abs(dr), abs(dx)))
            options = {}
            for t in angles:
                for from_axis in (t["value"], 90.0 - t["value"]):
                    if 0 < from_axis < 90 and abs(drawn - from_axis) <= ANGLE_DEG:
                        options[round(from_axis, 6)] = t["id"]
            printed = _one(options)
            if printed is None:
                continue
            xa, xb, ra, rb = frame.xn(run.a[0]), frame.xn(run.b[0]), frame.rn(run.a[1]), frame.rn(run.b[1])
            if None in (xa, xb, ra, rb):
                continue
            slope = math.tan(math.radians(printed[0]))
            along, across = x.tied(xa, xb), r.tied(ra, rb)
            if along is not None and across is None:
                moved |= r.relate(ra, rb, math.copysign(abs(along) * slope, dr), printed[1])
            elif across is not None and along is None:
                moved |= x.relate(xa, xb, math.copysign(abs(across) / slope, dx), printed[1])
        return moved

    def rounded() -> bool:
        """4. An arc with a printed radius, tangent to its neighbours: its centre is the radius in from each end that
        lies level with it or straight above it."""
        moved = False
        for run in runs:
            s = run.seg
            if s is None:
                continue
            options = {t["value"]: t["id"] for t in radii if abs(t["value"] - s["r"] * mm) <= max(MATCH_SHARE * t["value"], tol_mm)}
            printed = _one(options)
            cx, cr = frame.xn(s["cx"]), frame.rn(s["cy"])
            if printed is None or cx is None or cr is None:
                continue
            for ex, ey in (run.a, run.b):
                en_x, en_r = frame.xn(ex), frame.rn(ey)
                if en_x is None or en_r is None:
                    continue
                if abs(ey - s["cy"]) <= SNAP_PT and abs(abs(ex - s["cx"]) - s["r"]) <= SNAP_PT:
                    if x.tied(cx, en_x) is None:
                        moved |= x.relate(cx, en_x, math.copysign(printed[0], ex - s["cx"]), printed[1])
                    if cr != en_r and r.tied(cr, en_r) is None:
                        moved |= r.relate(cr, en_r, 0.0, printed[1])
                elif abs(ex - s["cx"]) <= SNAP_PT and abs(abs(ey - s["cy"]) - s["r"]) <= SNAP_PT:
                    if r.tied(cr, en_r) is None:
                        moved |= r.relate(cr, en_r, math.copysign(printed[0], s["cy"] - ey), printed[1])
                    if cx != en_x and x.tied(cx, en_x) is None:
                        moved |= x.relate(cx, en_x, 0.0, printed[1])
        return moved

    def sized() -> bool:
        """5. A face no arrow reaches, at a drawn distance from a known face that one printed size of the section
        equals: every known face must agree on where that puts it."""
        moved = False
        for node in range(len(x.lines)):
            if frame.x_known(node):
                continue
            places: dict[float, list[tuple[int, float, str]]] = {}
            for other in range(len(x.lines)):
                if other == node or not frame.x_known(other):
                    continue
                gap = (x.lines[node] - x.lines[other]) * mm
                near = {t["value"]: t["id"] for t in sizes if abs(t["value"] - abs(gap)) <= tol_mm}
                printed = _one(near)
                if printed is None:
                    continue
                signed = math.copysign(printed[0], gap)
                where = x.tied(frame.x_datum, other) + signed
                places.setdefault(round(where, 6), []).append((other, signed, printed[1]))
            if len(places) == 1:
                ties = next(iter(places.values()))
                for other, signed, token in ties:
                    moved |= x.relate(other, node, signed, token)
                # Named in the flags by the sizes that have no arrows of their own, when there are any.
                plain = [token for _, _, token in ties if token not in arrowed]
                by_size.update(plain or [token for _, _, token in ties])
        return moved

    for _ in range(4 * (len(x.lines) + len(r.lines)) + 4):
        if not (sloped() or rounded() or sized()):
            break
    for token in sorted(by_size):
        flags.append(f"{token} (\"{tokens[token]['text']}\") places a face by its drawn size: no arrowed dimension ties it")
    for axis, name in ((x, "along the axis"), (r, "radius")):
        flags.extend(f"Conflicting dimensions ({name}): {c}" for c in axis.conflicts)


# ---------------------------------------------------------------------------------------------------------------------
# The body
# ---------------------------------------------------------------------------------------------------------------------

def turned_from_section(sheet: dict[str, Any], interpretation: dict[str, Any], view: dict[str, Any],
                        tokens: dict[str, dict[str, Any]], candidates: set[str]) -> Turned:
    """The turned body of a part whose profile view is a section through features off its axis."""
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakeRevol
    from OCC.Core.gp import gp_Ax1, gp_Ax2, gp_Dir, gp_Pnt

    flags: list[str] = []

    def main_outline(of_sheet: dict[str, Any], of_view: dict[str, Any]):
        visible = [s for s in of_sheet["segments"] if s.get("view") == of_view["id"] and s.get("style") == "visible"]
        outline = _clean(_outline(visible))
        boundaries = _boundaries(outline)
        if not boundaries:
            raise NotBuilt("the profile view's lines do not close into an outline")
        return outline, max(boundaries, key=lambda b: abs(_area(outline, b)))

    outline, boundary = main_outline(sheet, view)
    mm = view["scale"]["mmPerPt"]
    sizes = [t for t in tokens_of_view(sheet, view) if t["kind"] == "linear"]     # read where the sheet writes them
    plan, centre, circles, lying, axis_y = _plan(sheet, view, [outline.corners[c][0] for _, c in boundary],
                                                 [outline.corners[c][1] for _, c in boundary])
    if not lying:
        # Drawn standing (its axis up the sheet): the same drawing turned a quarter, solved with its axis across.
        sheet, view = _transposed(sheet, view)
        outline, boundary = main_outline(sheet, view)
    radii_pt = [c["r"] * plan["scale"]["mmPerPt"] / mm for c in circles]

    outer, levels = _turned_only(_joined(_upper(_directed(outline, boundary), axis_y)), axis_y, radii_pt, flags)
    chains = [outer]

    # A bore right through on the axis: the face of the section that holds the axis is its profile (with the rounds and
    # chamfers of its mouths), turned and taken out.
    through = [f for f in interpretation.get("features", [])
               if f.get("kind") in ("bore", "hole") and f.get("onAxis") and f.get("through")]
    bore: Optional[list[_Run]] = None
    if through:
        at = ((outer[0].a[0] + outer[-1].b[0]) / 2, axis_y)
        whole = abs(_area(outline, boundary))
        inner = [f for f in _faces(outline)
                 if abs(_area(outline, f)) < 0.999 * whole and _inside(at, [outline.corners[c] for _, c in f])]
        if inner:
            face = min(inner, key=lambda f: abs(_area(outline, f)))
            bore, _ = _turned_only(_joined(_upper(_directed(outline, face), axis_y)), axis_y, radii_pt, flags)
            chains.append(bore)

    frame = _Frame(chains, [lv["tip"] for lv in levels], mm, axis_y)
    _solve(frame, chains, sheet, view, interpretation, tokens, candidates, plan, circles, sizes, flags)
    solved_x, solved_r = frame.x.solve(), frame.r.solve()

    def x_at(px: float) -> Any:
        node = frame.xn(px)
        if node is None:
            raise NotBuilt(f"the point at {px:.1f} along the section is on no grid line")
        return solved_x[frame.x.index(node)]

    def at_mm(p: Point) -> Point:
        node = frame.rn(p[1])
        if node is None:
            raise NotBuilt(f"the point ({p[0]:.1f}, {p[1]:.1f}) of the section is on no grid line")
        return x_at(p[0]).mm, 0.0 if node == 0 else solved_r[frame.r.index(node)].mm

    radii = _radius_tokens(interpretation, tokens, candidates)

    def edges(chain: list[_Run]) -> list:
        out = []
        last: Optional[Point] = None
        for run in chain:
            a, b = at_mm(run.a), at_mm(run.b)
            if last is not None and math.dist(last, a) > 1e-7:
                out.append(("line", last, a, None))
            if run.seg is None:
                out.append(("line", a, b, None))
            else:
                s = run.seg
                c = at_mm((s["cx"], s["cy"]))
                printed = _one({t["value"]: t["id"] for t in radii
                                if abs(t["value"] - s["r"] * mm) <= max(MATCH_SHARE * t["value"], SNAP_PT * mm)})
                ra, rb = math.dist(c, a), math.dist(c, b)
                radius = printed[0] if printed else (ra + rb) / 2
                if printed is None:
                    flags.append(f"The arc {s['id']} has no printed radius: its radius comes from its solved centre and ends")
                if abs(ra - radius) > 1e-6 or abs(rb - radius) > 1e-6:
                    flags.append(f"The arc {s['id']}'s ends lie {abs(ra - radius):.4g} and {abs(rb - radius):.4g} mm off its radius {radius:g}")
                ang = math.radians((s["a0"] + s["a1"]) / 2)
                out.append(("arc", a, b, (c[0] + radius * math.cos(ang), c[1] - radius * math.sin(ang))))
            last = b
        out.append(("line", last, at_mm(chain[0].a), None))      # back along the axis
        return out

    axis = gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(1, 0, 0))
    shape = BRepPrimAPI_MakeRevol(_face(_wire(edges(outer)), []), axis, 2 * math.pi).Shape()
    ends = [x_at(p[0]).mm for run in outer for p in (run.a, run.b)]
    x_min, x_max = min(ends), max(ends)
    if bore is not None:
        shape = BRepAlgoAPI_Cut(shape, BRepPrimAPI_MakeRevol(_face(_wire(edges(bore)), []), axis, 2 * math.pi).Shape()).Shape()
    for f in through if bore is None else []:
        sizes = {tokens[i]["value"] for i in f.get("sizeTokens", []) if i in tokens and _usable(tokens[i]) and tokens[i]["kind"] == "diameter"}
        if len(sizes) != 1:
            flags.append(f"The bore \"{f.get('stated', '')}\" has no single printed diameter: not cut")
            continue
        cyl = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(x_min - 1.0, 0, 0), gp_Dir(1, 0, 0)), sizes.pop() / 2, x_max - x_min + 2.0).Shape()
        shape = BRepAlgoAPI_Cut(shape, cyl).Shape()

    used_x = {frame.xn(p[0]) for chain in chains for run in chain for p in (run.a, run.b)}
    used_r = {frame.rn(p[1]) for chain in chains for run in chain for p in (run.a, run.b)} - {0, None}
    coordinates = [{"axis": "x", "pt": round(c.pt, 3), "mm": round(c.mm, 6), "tokens": c.tokens, "fromScale": c.from_scale}
                   for n, c in enumerate(solved_x) if n in used_x]
    coordinates += [{"axis": "r", "pt": round(c.pt, 3), "mm": round(c.mm, 6), "tokens": c.tokens, "fromScale": c.from_scale}
                    for n, c in enumerate(solved_r) if n + 1 in used_r]
    scaled = sum(c["fromScale"] for c in coordinates)
    if scaled:
        flags.append(f"{scaled} of the profile's {len(coordinates)} grid lines are placed by the drawing's scale: no printed dimension reaches them")

    stood: list[dict[str, Any]] = []
    for lv in levels:
        base, tip = x_at(lv["base"]), x_at(lv["tip"])
        entry = {"base": base.mm, "tip": tip.mm, "fromScale": base.from_scale or tip.from_scale,
                 "tokens": sorted(set(base.tokens) | set(tip.tokens))}
        if not any(abs(e["base"] - entry["base"]) <= 1e-6 and abs(e["tip"] - entry["tip"]) <= 1e-6 for e in stood):
            stood.append(entry)
    return Turned(shape, flags, coordinates, plan, centre, x_min, x_max, stood)
