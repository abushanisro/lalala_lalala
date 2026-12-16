"""Stage 3b of the drawing-to-solid reconstruction: the part's body built from one view's outline and printed dimensions.

In: the sheet (stage 1, `sheet_v3`) and the interpretation (stage 2, `d3i_1`): which view shows the body's profile, and
whether the body is a profile pushed straight through (`extrude`) or turned about an axis (`revolve`).

  extrude  the profile view's outline, less its through holes, pushed through by the body's depth. The depth is the
           printed dimension in another view that spans that view's whole outline across the shared axis.
  revolve  the profile view's outline (a side view or a full section, its axis drawn as a centre line or found as the
           outline's line of symmetry) turned about the axis. Diameters measure from the axis: half each side.

Every corner, arc end and centre is solved from the printed dimensions (solve.py). A coordinate no dimension reaches,
a hole with no printed diameter, an inner outline whose depth is not read: each is listed in `flags` and the solid is
never more than `needs_review` here. Only stage 4, which measures the solid against every line and dimension of the
sheet, can say a solid is right.

Pure geometry from the given data: no PDF is read and no AI is called here.
"""
from __future__ import annotations

import logging
import math
from dataclasses import dataclass, field
from typing import Any, Optional

from drawing3d.solve import TIP_PT, Axis, Coordinate

logger = logging.getLogger(__name__)

BUILD_VERSION = "d3b_3"
# Ends of strokes this close (points) are one corner.
JOIN_PT = 0.6
# A printed value is matched to a drawn size (a circle, an outline's extent) when the two agree within this share.
MATCH_SHARE = 0.02
# How much shorter than the view (share) a centre line may be and still be the part's axis.
AXIS_SPAN_SHARE = 0.6
# The share of an outline's lines that must have their mirror for its middle to be taken as a turned part's axis.
SYMMETRY_SHARE = 0.75
OFF_AXIS_KINDS = ("hole", "threaded_hole", "pocket", "slot", "keyway", "flat", "pattern")
THROUGH_KINDS = ("hole", "threaded_hole", "bore", "slot", "pocket", "other")


class NotBuilt(Exception):
    """The body cannot be built from what the sheet and the interpretation give; the message says why."""


@dataclass
class Body:
    status: str                       # "needs_review": stage 4 alone can make it "verified"
    reason: str
    shape: Optional[Any] = None
    kind: Optional[str] = None
    flags: list[str] = field(default_factory=list)
    coordinates: list[dict[str, Any]] = field(default_factory=list)   # the evidence: every grid line and its tokens
    measured: dict[str, Any] = field(default_factory=dict)
    units: dict[str, Any] = field(default_factory=dict)             # the sheet's unit record the sizes were read under
    version: str = BUILD_VERSION


# ---------------------------------------------------------------------------------------------------------------------
# The view's outline as edges between corners
# ---------------------------------------------------------------------------------------------------------------------

@dataclass
class _Edge:
    kind: str                         # "line" or "arc"
    a: int                            # corner ids
    b: int
    seg: dict[str, Any]


@dataclass
class _Outline:
    corners: list[tuple[float, float]] = field(default_factory=list)
    edges: list[_Edge] = field(default_factory=list)
    circles: list[dict[str, Any]] = field(default_factory=list)

    cells: dict[tuple[int, int], list[int]] = field(default_factory=dict)

    def corner(self, x: float, y: float) -> int:
        gx, gy = int(math.floor(x / JOIN_PT)), int(math.floor(y / JOIN_PT))
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for i in self.cells.get((gx + dx, gy + dy), ()):
                    cx, cy = self.corners[i]
                    if abs(cx - x) <= JOIN_PT and abs(cy - y) <= JOIN_PT:
                        return i
        self.corners.append((x, y))
        self.cells.setdefault((gx, gy), []).append(len(self.corners) - 1)
        return len(self.corners) - 1


def _split_at_tees(segments: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Lines cut where another stroke ends on them: a step's line that meets a face in a T is a corner of both."""
    ends: dict[tuple[int, int], list[tuple[float, float]]] = {}
    cell = 8.0
    for s in segments:
        if s["kind"] in ("line", "arc"):
            for x, y in ((s["x0"], s["y0"]), (s["x1"], s["y1"])):
                ends.setdefault((int(x // cell), int(y // cell)), []).append((x, y))
    out = []
    for s in segments:
        if s["kind"] != "line":
            out.append(s)
            continue
        ax, ay, bx, by = s["x0"], s["y0"], s["x1"], s["y1"]
        length = math.hypot(bx - ax, by - ay)
        if length <= 2 * JOIN_PT:
            out.append(s)
            continue
        ux, uy = (bx - ax) / length, (by - ay) / length
        cuts = set()
        for gx in range(int(min(ax, bx) // cell) - 1, int(max(ax, bx) // cell) + 2):
            for gy in range(int(min(ay, by) // cell) - 1, int(max(ay, by) // cell) + 2):
                for x, y in ends.get((gx, gy), ()):
                    along = (x - ax) * ux + (y - ay) * uy
                    off = abs((x - ax) * uy - (y - ay) * ux)
                    if off <= JOIN_PT and JOIN_PT < along < length - JOIN_PT:
                        cuts.add(round(along, 3))
        if not cuts:
            out.append(s)
            continue
        points = [0.0] + sorted(cuts) + [length]
        for k, (t0, t1) in enumerate(zip(points, points[1:])):
            out.append({**s, "id": s["id"] if k == 0 else f"{s['id']}.{k}", "x0": ax + ux * t0, "y0": ay + uy * t0,
                        "x1": ax + ux * t1, "y1": ay + uy * t1})
    return out


def _outline(segments: list[dict[str, Any]]) -> _Outline:
    out = _Outline()
    for s in _split_at_tees(segments):
        if s["kind"] == "circle":
            out.circles.append(s)
            continue
        if s["kind"] == "arc" and math.hypot(s["x1"] - s["x0"], s["y1"] - s["y0"]) <= JOIN_PT \
                and (abs(s["a1"] - s["a0"]) < 1e-6 or abs(s["a1"] - s["a0"]) > 359.0):
            out.circles.append({**s, "kind": "circle"})     # a whole circle written as one arc from a point back to it
            continue
        a, b = out.corner(s["x0"], s["y0"]), out.corner(s["x1"], s["y1"])
        if a != b:
            out.edges.append(_Edge(s["kind"], a, b, s))
    # Strokes that end in the air (a stub of a centre mark, a leader's tail drawn visible) are not outline.
    while True:
        degree = [0] * len(out.corners)
        for e in out.edges:
            degree[e.a] += 1
            degree[e.b] += 1
        loose = [e for e in out.edges if degree[e.a] == 1 or degree[e.b] == 1]
        if not loose:
            return out
        out.edges = [e for e in out.edges if e not in loose]


def _leaving_angle(outline: _Outline, edge: _Edge, start: int) -> float:
    """The direction an edge leaves a corner in (radians, sheet frame): an arc by its tangent there."""
    sx, sy = outline.corners[start]
    end = edge.b if start == edge.a else edge.a
    ex, ey = outline.corners[end]
    if edge.kind == "arc":
        cx, cy = edge.seg["cx"], edge.seg["cy"]
        # The tangent at the start. An arc is written from a0 up to a1, from its first point (the edge's corner a) to its
        # last: left from a it runs that way round, left from b the other. (Its other end tells the way only for an arc of
        # less than half a turn: a longer one starts off away from it.)
        tx, ty = -(sy - cy), sx - cx
        if "a0" in edge.seg and "a1" in edge.seg and edge.a != edge.b:
            if start != edge.a:
                tx, ty = -tx, -ty
        elif tx * (ex - sx) + ty * (ey - sy) < 0:
            tx, ty = -tx, -ty
        return math.atan2(ty, tx)
    return math.atan2(ey - sy, ex - sx)


def _faces(outline: _Outline) -> list[list[tuple[_Edge, int]]]:
    """Every face of the outline's planar graph, as (edge, corner it starts from) in order: traced by taking, at each
    corner, the next edge clockwise from the one arrived on. A group's outer boundary is one of them, traced the other
    way round."""
    at: dict[int, list[_Edge]] = {}
    for e in outline.edges:
        at.setdefault(e.a, []).append(e)
        at.setdefault(e.b, []).append(e)
    used: set[tuple[int, int]] = set()
    faces: list[list[tuple[_Edge, int]]] = []
    for e0 in outline.edges:
        for start in (e0.a, e0.b):
            if (id(e0), start) in used:
                continue
            face: list[tuple[_Edge, int]] = []
            edge, corner = e0, start
            for _ in range(4 * len(outline.edges) + 4):
                if (id(edge), corner) in used:
                    break
                used.add((id(edge), corner))
                face.append((edge, corner))
                nxt = edge.b if corner == edge.a else edge.a
                back = _leaving_angle(outline, edge, nxt)
                choices = [c for c in at[nxt] if c is not edge] or [edge]
                # The next edge is the first one turning clockwise (sheet frame, y down) from the way back.
                edge = min(choices, key=lambda c: (back - _leaving_angle(outline, c, nxt)) % (2 * math.pi) or 2 * math.pi)
                corner = nxt
            if face and face[0][1] == corner and edge is face[0][0]:
                faces.append(face)
    return faces


def _boundaries(outline: _Outline) -> list[list[tuple[_Edge, int]]]:
    """The outer boundary of each connected group of edges, as (edge, corner it starts from) in order: the face of the
    group that encloses the most area."""
    faces = _faces(outline)
    groups: dict[int, list[tuple[_Edge, int]]] = {}
    group_of = _groups(outline)
    for face in faces:
        g = group_of[face[0][0].a]
        area = _area(outline, face)
        # The outer boundary of a group encloses the most area of its faces, traced the other way round.
        if g not in groups or abs(area) > abs(_area(outline, groups[g])):
            groups[g] = face
    return list(groups.values())


def _groups(outline: _Outline) -> list[int]:
    parent = list(range(len(outline.corners)))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for e in outline.edges:
        parent[find(e.a)] = find(e.b)
    return [find(i) for i in range(len(outline.corners))]


# An arc is followed in steps of this many degrees where its shape matters (an area, what lies inside it).
TRACE_DEG = 6.0


def _traced(outline: _Outline, face: list[tuple[_Edge, int]]) -> list[tuple[float, float]]:
    """A traced boundary as a polygon of sheet points that follows its arcs, not only their ends."""
    pts: list[tuple[float, float]] = []
    for edge, start in face:
        pts.append(outline.corners[start])
        s = edge.seg
        if edge.kind != "arc" or "a0" not in s or "a1" not in s:
            continue
        a0, a1 = (s["a0"], s["a1"]) if start == edge.a else (s["a1"], s["a0"])
        steps = int(abs(a1 - a0) // TRACE_DEG)
        for i in range(1, steps + 1):
            ang = math.radians(a0 + (a1 - a0) * i / (steps + 1))
            pts.append((s["cx"] + s["r"] * math.cos(ang), s["cy"] + s["r"] * math.sin(ang)))
    return pts


def _area(outline: _Outline, face: list[tuple[_Edge, int]]) -> float:
    pts = _traced(outline, face)
    return 0.5 * sum(x0 * y1 - x1 * y0 for (x0, y0), (x1, y1) in zip(pts, pts[1:] + pts[:1]))


def _inside(point: tuple[float, float], polygon: list[tuple[float, float]]) -> bool:
    x, y = point
    hit = False
    for (x0, y0), (x1, y1) in zip(polygon, polygon[1:] + polygon[:1]):
        if (y0 > y) != (y1 > y) and x < x0 + (y - y0) * (x1 - x0) / (y1 - y0):
            hit = not hit
    return hit


# ---------------------------------------------------------------------------------------------------------------------
# Printed values
# ---------------------------------------------------------------------------------------------------------------------

def _usable(token: dict[str, Any]) -> bool:
    return token.get("value") is not None and not token.get("reference") and not token.get("inTable")


def _diameter_of(circle: dict[str, Any], sheet: dict[str, Any], tokens: dict[str, dict[str, Any]], candidates: set[str],
                 mm_per_pt: float) -> Optional[tuple[float, str]]:
    """The printed diameter of a drawn circle: the Ø token whose leader ends on it, else the one Ø token the
    interpretation names whose value is the circle's drawn size (within MATCH_SHARE)."""
    for leader in sheet.get("leaders", []):
        t = tokens.get(leader["token"])
        if leader.get("target") == circle["id"] and t and _usable(t) and t["kind"] == "diameter":
            return t["value"], t["id"]
    drawn = 2 * circle["r"] * mm_per_pt
    near = {t["value"]: t["id"] for t in (tokens[i] for i in candidates if i in tokens)
            if _usable(t) and t["kind"] == "diameter" and abs(t["value"] - drawn) <= MATCH_SHARE * drawn}
    return next(iter(near.items())) if len(near) == 1 else None


def _radius_of(arc: dict[str, Any], sheet: dict[str, Any], tokens: dict[str, dict[str, Any]], candidates: set[str],
               mm_per_pt: float) -> Optional[tuple[float, str]]:
    for leader in sheet.get("leaders", []):
        t = tokens.get(leader["token"])
        if leader.get("target") == arc["id"] and t and _usable(t) and t["kind"] == "radius":
            return t["value"], t["id"]
    drawn = arc["r"] * mm_per_pt
    near = {t["value"]: t["id"] for t in (tokens[i] for i in candidates if i in tokens)
            if _usable(t) and t["kind"] == "radius" and abs(t["value"] - drawn) <= MATCH_SHARE * drawn}
    return next(iter(near.items())) if len(near) == 1 else None


# ---------------------------------------------------------------------------------------------------------------------
# Solving the view
# ---------------------------------------------------------------------------------------------------------------------

@dataclass
class _Solved:
    x: Axis
    y: Axis
    xs: list[Coordinate]
    ys: list[Coordinate]
    flags: list[str]
    axis_y: Optional[float] = None

    def at(self, px: float, py: float) -> tuple[float, float, bool]:
        """A sheet point in millimetres (model frame: y up; a turned part's axis on y = 0), and whether either coordinate
        came from the scale."""
        i = self.x.node(px, TIP_PT)
        if self.axis_y is None:
            j = self.y.node(py, TIP_PT)
        else:
            j = 0 if abs(py - self.axis_y) <= TIP_PT else self.y.node(abs(py - self.axis_y), TIP_PT)
        if i is None or j is None:
            raise NotBuilt(f"the point ({px:.1f}, {py:.1f}) is on no grid line of the view")
        cx = self.xs[self.x.index(i)]
        if self.axis_y is not None and j == 0:
            return cx.mm, 0.0, cx.from_scale
        cy = self.ys[self.y.index(j)]
        if self.axis_y is None:
            return cx.mm, -cy.mm, cx.from_scale or cy.from_scale
        return cx.mm, cy.mm if py < self.axis_y else -cy.mm, cx.from_scale or cy.from_scale


def _dimensions_in(sheet: dict[str, Any], view: str, tokens: dict[str, dict[str, Any]]) -> list[tuple[dict, dict]]:
    out = []
    for d in sheet.get("dimensions", []):
        t = tokens.get(d["token"])
        if d.get("view") == view and t and _usable(t) and t["kind"] in ("linear", "diameter"):
            out.append((d, t))
    return out


def _whole_circle(s: dict[str, Any]) -> bool:
    return s["kind"] == "arc" and math.hypot(s["x1"] - s["x0"], s["y1"] - s["y0"]) <= JOIN_PT \
        and (abs(s["a1"] - s["a0"]) < 1e-6 or abs(s["a1"] - s["a0"]) > 359.0)


def _solve_view(sheet: dict[str, Any], view: dict[str, Any], segs: list[dict[str, Any]], tokens: dict[str, dict[str, Any]],
                axis_y: Optional[float], candidates: Optional[set[str]] = None) -> _Solved:
    """The view's grid lines solved from its arrowed dimensions. With axis_y (a turned part drawn with a horizontal axis),
    y is measured as a distance from the axis: a diameter across it is twice the distance of its two lines."""
    mm = view["scale"]["mmPerPt"]
    xs_pt, ys_pt = [], []
    centres_x, centres_y = [], []
    for s in segs:
        if s["kind"] in ("line", "arc") and not _whole_circle(s):
            xs_pt += [s["x0"], s["x1"]]
            ys_pt += [s["y0"], s["y1"]]
        if s["kind"] in ("arc", "circle"):
            xs_pt.append(s["cx"])
            ys_pt.append(s["cy"])
            centres_x.append(s["cx"])
            centres_y.append(s["cy"])
    for s in segs:
        if s["kind"] == "line" and s.get("style") == "centre":
            if abs(s["x0"] - s["x1"]) <= 0.5:
                centres_x.append(s["x0"])
            if abs(s["y0"] - s["y1"]) <= 0.5:
                centres_y.append(s["y0"])
    flags: list[str] = []
    x = Axis(xs_pt, mm)
    if axis_y is None:
        y = Axis(ys_pt, mm)
    else:
        # One grid line per distance from the axis: a line and its mirror are one.
        y = Axis([abs(p - axis_y) for p in ys_pt if abs(p - axis_y) > 1e-9], mm, origin_pt=0.0)
    def tie(axis: Axis, p0: float, p1: float, value: float, token: str, centres: list[float]) -> None:
        a, b = axis.node(p0, TIP_PT), axis.node(p1, TIP_PT)
        if a is None or b is None or a == b:
            return
        axis.relate(a, b, math.copysign(value, p1 - p0), token)
        # Two features placed evenly about a centre line (a hole pair, a slot): the dimension between them is halved
        # about it, as the drawing's centre line says.
        mid = (p0 + p1) / 2
        c = axis.node(mid, 0.5) if any(abs(mid - q) <= 0.5 for q in centres) else None
        if c is not None and c not in (a, b):
            axis.relate(a, c, math.copysign(value / 2, p1 - p0), token)

    for d, t in _dimensions_in(sheet, view["id"], tokens):
        horizontal = abs(d["y0"] - d["y1"]) <= 0.5
        vertical = abs(d["x0"] - d["x1"]) <= 0.5
        if horizontal:
            tie(x, d["x0"], d["x1"], t["value"], t["id"], centres_x)
            continue
        if not vertical:
            continue
        if axis_y is None:
            tie(y, d["y0"], d["y1"], t["value"], t["id"], centres_y)
            continue
        r0, r1 = d["y0"] - axis_y, d["y1"] - axis_y
        a, b = y.node(abs(r0), TIP_PT), y.node(abs(r1), TIP_PT)
        if a is None or b is None:
            continue
        if r0 * r1 < 0 and a == b:       # across the axis to the mirror line: a diameter
            y.anchor(a, t["value"] / 2, t["id"])
        elif r0 * r1 < 0:                # across the axis between two different lines: r0 + r1 = value
            flags.append(f"{t['id']} spans the axis between two different diameters: not used")
        elif a != b:                     # on one side: the difference of two radii
            y.relate(a, b, math.copysign(t["value"], abs(r1) - abs(r0)), t["id"])
    # An arc with a printed radius: its centre lies that radius from each end it is tangent along (a fillet's centre
    # is R in from both its edges).
    if axis_y is None:
        for s in segs:
            if s["kind"] != "arc" or _whole_circle(s):
                continue
            printed = _radius_of(s, sheet, tokens, candidates or set(), view["scale"]["mmPerPt"])
            if printed is None:
                continue
            for ex, ey in ((s["x0"], s["y0"]), (s["x1"], s["y1"])):
                if abs(ey - s["cy"]) <= JOIN_PT and abs(abs(ex - s["cx"]) - s["r"]) <= JOIN_PT:
                    a, b = x.node(s["cx"], TIP_PT), x.node(ex, TIP_PT)
                    if a is not None and b is not None and a != b:
                        x.relate(a, b, math.copysign(printed[0], ex - s["cx"]), printed[1])
                if abs(ex - s["cx"]) <= JOIN_PT and abs(abs(ey - s["cy"]) - s["r"]) <= JOIN_PT:
                    a, b = y.node(s["cy"], TIP_PT), y.node(ey, TIP_PT)
                    if a is not None and b is not None and a != b:
                        y.relate(a, b, math.copysign(printed[0], ey - s["cy"]), printed[1])
    for axis, name in ((x, "x"), (y, "radius" if axis_y is not None else "y")):
        flags += [f"Conflicting dimensions ({name}): {c}" for c in axis.conflicts]
    xs, ys = x.solve(), y.solve()
    scaled = sum(c.from_scale for c in xs) + sum(c.from_scale for c in ys)
    if scaled:
        flags.append(f"{scaled} of the profile's {len(xs) + len(ys)} grid lines are placed by the drawing's scale: no printed dimension reaches them")
    return _Solved(x, y, xs, ys, flags, axis_y)


def _transposed(sheet: dict[str, Any], view: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    """The sheet mirrored about its diagonal (x and y swapped) in one view: segments, dimensions and leaders. An arc's
    angles mirror too (a to 90 - a), which turns its direction round."""
    def seg(s: dict[str, Any]) -> dict[str, Any]:
        if s.get("view") != view["id"]:
            return s
        t = dict(s)
        if "x0" in s:
            t.update(x0=s["y0"], y0=s["x0"], x1=s["y1"], y1=s["x1"])
        if "cx" in s:
            t.update(cx=s["cy"], cy=s["cx"])
        if s["kind"] == "arc":
            t.update(a0=90.0 - s["a1"], a1=90.0 - s["a0"])
        return t

    def dim(d: dict[str, Any]) -> dict[str, Any]:
        return {**d, "x0": d["y0"], "y0": d["x0"], "x1": d["y1"], "y1": d["x1"]} if d.get("view") == view["id"] else d

    x0, y0, x1, y1 = view["box"]
    turned = {**view, "box": [y0, x0, y1, x1]}
    out = {**sheet, "segments": [seg(s) for s in sheet["segments"]], "dimensions": [dim(d) for d in sheet.get("dimensions", [])],
           "views": [turned if v["id"] == view["id"] else v for v in sheet["views"]]}
    return out, turned


def _axis_line(view: dict[str, Any], segs_all: list[dict[str, Any]], outline_segs: list[dict[str, Any]]) -> Optional[float]:
    """The y of a turned part's horizontal axis: its centre line, else the outline's line of symmetry."""
    x0, y0, x1, y1 = view["box"]
    for s in segs_all:
        if s["kind"] == "line" and s.get("style") == "centre" and abs(s["y0"] - s["y1"]) <= 0.5 \
                and abs(s["x1"] - s["x0"]) >= AXIS_SPAN_SHARE * (x1 - x0):
            return (s["y0"] + s["y1"]) / 2
    ys = sorted({round(p, 2) for s in outline_segs if s["kind"] == "line" for p in (s["y0"], s["y1"])})
    if not ys:
        return None
    mid = (ys[0] + ys[-1]) / 2
    # The outline's middle is its axis when its outermost lines mirror and most of the others do (a few features
    # cut on one side only, as a section through holes shows, do not hide the axis).
    mirrored = sum(any(abs((2 * mid - p) - q) <= JOIN_PT for q in ys) for p in ys)
    if mirrored >= SYMMETRY_SHARE * len(ys):
        return mid
    return None


# ---------------------------------------------------------------------------------------------------------------------
# OCCT
# ---------------------------------------------------------------------------------------------------------------------

def _wire(points_edges: list[tuple[str, tuple[float, float], tuple[float, float], Optional[tuple[float, float]]]]):
    """A closed wire from edges given as (kind, start, end, mid point of an arc) in model millimetres (z = 0)."""
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeEdge, BRepBuilderAPI_MakeWire
    from OCC.Core.GC import GC_MakeArcOfCircle, GC_MakeSegment
    from OCC.Core.gp import gp_Pnt

    wire = BRepBuilderAPI_MakeWire()
    for kind, a, b, mid in points_edges:
        pa, pb = gp_Pnt(a[0], a[1], 0), gp_Pnt(b[0], b[1], 0)
        if pa.Distance(pb) < 1e-7:
            continue
        curve = GC_MakeArcOfCircle(pa, gp_Pnt(mid[0], mid[1], 0), pb).Value() if kind == "arc" else GC_MakeSegment(pa, pb).Value()
        wire.Add(BRepBuilderAPI_MakeEdge(curve).Edge())
    if not wire.IsDone():
        raise NotBuilt("the outline does not close into one loop once solved")
    return wire.Wire()


def _circle_wire(centre: tuple[float, float], radius: float):
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeEdge, BRepBuilderAPI_MakeWire
    from OCC.Core.gp import gp_Ax2, gp_Circ, gp_Dir, gp_Pnt

    circ = gp_Circ(gp_Ax2(gp_Pnt(centre[0], centre[1], 0), gp_Dir(0, 0, 1)), radius)
    return BRepBuilderAPI_MakeWire(BRepBuilderAPI_MakeEdge(circ).Edge()).Wire()


def _face(outer, inner: list):
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeFace
    from OCC.Core.ShapeFix import ShapeFix_Face

    maker = BRepBuilderAPI_MakeFace(outer, True)
    for w in inner:
        maker.Add(w)
    if not maker.IsDone():
        raise NotBuilt("the solved outline is not a flat face")
    fix = ShapeFix_Face(maker.Face())
    fix.FixOrientation()
    fix.Perform()
    return fix.Face()


# ---------------------------------------------------------------------------------------------------------------------
# The body
# ---------------------------------------------------------------------------------------------------------------------

def _carrier(edge: _Edge, ends: tuple[tuple[float, float], tuple[float, float]], solved: _Solved, sheet: dict, tokens: dict,
             candidates: set[str], mm: float) -> Optional[tuple]:
    """What an edge lies on, in the model: its line, or (an arc read as a circle by round_chains) its circle."""
    if edge.kind == "line":
        return ("line", ends[0], ends[1])
    s = edge.seg
    if not s.get("round"):
        return None
    printed = tuple(s["printed"]) if s.get("printed") else _radius_of(s, sheet, tokens, candidates, mm)
    return ("circle", solved.at(s["cx"], s["cy"])[:2], printed[0] if printed else s["r"] * mm)


def _meet(one: Optional[tuple], other: Optional[tuple], near: tuple[float, float]) -> Optional[tuple[float, float]]:
    """Where a circle meets the edge next to it (a line, another circle, an arc as drawn): the meeting point nearest the
    corner as solved from the sheet. None when neither edge is a circle."""
    circles = [c for c in (one, other) if c and c[0] == "circle"]
    if not circles:
        return None
    _, (cx, cy), r = circles[0]

    def onto() -> tuple[float, float]:
        d = math.hypot(near[0] - cx, near[1] - cy)
        return (cx + (near[0] - cx) * r / d, cy + (near[1] - cy) * r / d) if d > 1e-12 else near

    partner = other if circles[0] is one else one
    if partner is None:
        return onto()
    found: list[tuple[float, float]] = []
    if partner[0] == "line":
        (ax, ay), (bx, by) = partner[1], partner[2]
        ux, uy = bx - ax, by - ay
        length = math.hypot(ux, uy)
        if length < 1e-12:
            return onto()
        ux, uy = ux / length, uy / length
        along = (cx - ax) * ux + (cy - ay) * uy
        fx, fy = ax + along * ux, ay + along * uy
        off = math.hypot(cx - fx, cy - fy)
        if off <= r:
            h = math.sqrt(r * r - off * off)
            found = [(fx + h * ux, fy + h * uy), (fx - h * ux, fy - h * uy)]
        else:       # drawn tangent, a hair outside by the scale: the circle's point nearest the line
            found = [(cx + (fx - cx) * r / off, cy + (fy - cy) * r / off)]
    else:
        _, (ox, oy), q = partner
        d = math.hypot(ox - cx, oy - cy)
        if d < 1e-9 and abs(q - r) < 1e-9:
            return onto()       # two runs of one circle
        if d > 1e-12 and abs(r - q) <= d <= r + q:
            a = (r * r - q * q + d * d) / (2 * d)
            h = math.sqrt(max(0.0, r * r - a * a))
            mx, my = cx + a * (ox - cx) / d, cy + a * (oy - cy) / d
            found = [(mx + h * (oy - cy) / d, my - h * (ox - cx) / d), (mx - h * (oy - cy) / d, my + h * (ox - cx) / d)]
    return min(found, key=lambda p: math.dist(p, near)) if found else onto()


def _loop_edges(solved: _Solved, outline: _Outline, boundary: list[tuple[_Edge, int]], sheet: dict, tokens: dict,
                candidates: set[str], mm: float, flags: list[str]) -> list:
    """A traced boundary as model edges: corners from the solved grid, arcs through their solved ends with their
    printed radius when there is one. Where an edge is a circle read from a run of strokes, its corners are where that
    circle meets its neighbours: the circle is then exact, and the strokes' own ends (drawn to a tenth of a point) are not."""
    n = len(boundary)
    ends = []
    for edge, start in boundary:
        end = edge.b if start == edge.a else edge.a
        ends.append((solved.at(*outline.corners[start])[:2], solved.at(*outline.corners[end])[:2]))
    carriers = [_carrier(edge, ends[k], solved, sheet, tokens, candidates, mm) for k, (edge, _) in enumerate(boundary)]
    starts = [a for a, _ in ends]
    for k in range(n):
        met = _meet(carriers[k - 1], carriers[k], starts[k])
        if met is None:
            continue
        if math.dist(met, starts[k]) > mm:
            flags.append(f"A corner of the circle through {boundary[k][0].seg['id']} lies {math.dist(met, starts[k]):.3g} mm from where the sheet draws it: left as drawn")
            continue
        starts[k] = met
    edges = []
    for k, (edge, start) in enumerate(boundary):
        end = edge.b if start == edge.a else edge.a
        a = starts[k]
        b = starts[(k + 1) % n] if boundary[(k + 1) % n][1] == end else ends[k][1]
        if edge.kind == "line":
            edges.append(("line", a, b, None))
            continue
        s = edge.seg
        ang = math.radians((s["a0"] + s["a1"]) / 2)
        if carriers[k] is not None:
            _, centre, radius = carriers[k]
            edges.append(("arc", a, b, (centre[0] + radius * math.cos(ang), centre[1] - radius * math.sin(ang))))
            continue
        centre = solved.at(s["cx"], s["cy"])[:2]
        printed = _radius_of(s, sheet, tokens, candidates, mm)
        ra, rb = math.dist(centre, a), math.dist(centre, b)
        radius = printed[0] if printed else (ra + rb) / 2
        if printed is None:
            flags.append(f"The arc {s['id']} has no printed radius: its radius comes from its solved centre and ends")
        if abs(ra - radius) > 1e-6 or abs(rb - radius) > 1e-6:
            flags.append(f"The arc {s['id']}'s ends lie {abs(ra - radius):.4g} and {abs(rb - radius):.4g} mm off its radius {radius:g}")
        # The middle of the arc as drawn (its angles run from a0 up to a1, sheet frame), carried onto the solved circle.
        # The model's y runs up and the sheet's down, on either side of a turned part's axis alike.
        mid = (centre[0] + radius * math.cos(ang), centre[1] - radius * math.sin(ang))
        edges.append(("arc", a, b, mid))
    return edges


def _anchor(view: dict[str, Any], outline: _Outline, solved: _Solved) -> Optional[tuple[tuple[float, float], tuple[float, float]]]:
    """The centre the profile's circles are drawn about, when it is the middle of the view: on the sheet and in the model."""
    x0, y0, x1, y1 = view["box"]
    about = [s for s in [e.seg for e in outline.edges if e.kind == "arc"] + outline.circles
             if abs(s["cx"] - (x0 + x1) / 2) <= 1.0 and abs(s["cy"] - (y0 + y1) / 2) <= 1.0]
    if not about:
        return None
    s = max(about, key=lambda s: s["r"])
    x, y, _ = solved.at(s["cx"], s["cy"])
    return (s["cx"], s["cy"]), (x, y)


def build(sheet: dict[str, Any], interpretation: dict[str, Any]) -> Body:
    """The body of the part. Raises NotBuilt, with the engine's own sentence, for a drawing it cannot build."""
    try:
        body = _build(sheet, interpretation)
    except RuntimeError:
        # The kernel refused a step (OCCT raises its failures as RuntimeError): its text stays in the log.
        logger.warning("drawing3d: the kernel could not build a body", exc_info=True)
        raise NotBuilt("the kernel could not build the body from the solved outline") from None
    # Every size was taken from a token's value, which the sheet's unit record says is millimetres (units.py). The
    # builder decides no unit: what the record says is carried with the body, first among its flags when it is anything
    # but plain millimetres, so nobody reads a converted or an unconfirmed size as a printed one.
    from drawing3d.units import record_of
    body.units = record_of(sheet)
    if body.units["status"] != "stated" and body.units["status"] != "shown":
        body.flags.insert(0, body.units["why"])
    elif body.units.get("converted"):
        body.flags.insert(0, f"{body.units['why']}: every size is converted at {body.units['mmPerUnit']:g} mm to the inch")
    return body


def _candidates(interpretation: dict[str, Any]) -> set[str]:
    ids = set(interpretation["form"].get("sizeTokens", []))
    for f in interpretation.get("features", []):
        ids |= set(f.get("sizeTokens", [])) | set(f.get("placeTokens", []))
    return ids


def _build(sheet: dict[str, Any], interpretation: dict[str, Any]) -> Body:
    if sheet.get("status") != "ok":
        raise NotBuilt("the sheet has nothing to build from")
    form = interpretation.get("form") or {}
    kind = form.get("kind")
    if kind not in ("extrude", "revolve"):
        raise NotBuilt("the body is neither extruded nor turned")
    views = {v["id"]: v for v in sheet["views"]}
    view = views.get(form.get("view"))
    if view is None:
        raise NotBuilt("no view shows the body's profile")
    mm = view["scale"]["mmPerPt"]
    if not mm:
        raise NotBuilt("the profile view has no scale")
    tokens = {t["id"]: t for t in sheet["tokens"]}
    candidates = _candidates(interpretation)
    segs_all = [s for s in sheet["segments"] if s.get("view") == view["id"]]
    visible = [s for s in segs_all if s.get("style") == "visible"]
    if not visible:
        raise NotBuilt("the profile view has no visible outline")
    round_notes: list[str] = []
    if kind == "extrude":
        # A circle written as a run of short strokes is built as the circle, at its printed size (round_chains.py).
        from drawing3d.round_chains import merge_round_chains
        visible = merge_round_chains(visible, sheet, tokens, mm, round_notes)

    axis_y = None
    if kind == "revolve":
        roles = {v.get("view"): v.get("role") for v in interpretation.get("views", [])}
        # A feature of another kind counts when it has a printed size (a boss): a note without one (a marking) is not cut.
        off_axis = [f for f in interpretation.get("features", []) if not f.get("onAxis")
                    and (f.get("kind") in OFF_AXIS_KINDS or (f.get("kind") == "other" and f.get("sizeTokens")))]
        if roles.get(form["view"]) == "section" and off_axis:
            # A section cuts through every hole and boss it crosses: turned as drawn, each would become a ring. The
            # turned profile is what the view along the axis confirms (section_profile.py), and the features off the
            # axis are built where that view draws them (patterns.py).
            from drawing3d.patterns import add_patterns
            from drawing3d.section_profile import turned_from_section
            turned = turned_from_section(sheet, interpretation, view, tokens, candidates)
            return _checked(add_patterns(turned, sheet, interpretation, tokens), "revolve", turned.flags, turned.coordinates)
        axis_y = _axis_line(view, segs_all, visible)
        if axis_y is None:
            # A part drawn standing (its axis up the sheet) is the same drawing turned a quarter: solved and built
            # transposed, so that its axis runs across.
            sheet, view = _transposed(sheet, view)
            segs_all = [s for s in sheet["segments"] if s.get("view") == view["id"]]
            visible = [s for s in segs_all if s.get("style") == "visible"]
            axis_y = _axis_line(view, segs_all, visible)
        if axis_y is None:
            raise NotBuilt("the turned part's axis is not drawn as a horizontal centre line, and its outline is not symmetric about one")
    hidden = [s for s in segs_all if s.get("style") == "hidden"] if kind == "extrude" else []
    solved = _solve_view(sheet, view, visible + hidden, tokens, axis_y, candidates)
    flags = list(solved.flags) + round_notes

    outline = _outline(visible)
    boundaries = _boundaries(outline)
    if not boundaries and not outline.circles:
        raise NotBuilt("the profile view's lines do not close into an outline")
    polygons = [[outline.corners[c] for _, c in b] for b in boundaries]
    order = sorted(range(len(boundaries)), key=lambda i: -abs(_area(outline, boundaries[i])))

    if kind == "extrude":
        shape = _extrude(sheet, interpretation, views, view, solved, outline, boundaries, polygons, order, tokens, candidates, mm, flags, hidden)
    else:
        shape = _revolve(sheet, interpretation, view, solved, outline, boundaries, polygons, order, tokens, candidates, mm, flags, axis_y)

    coordinates = [{"axis": "x", "pt": round(c.pt, 3), "mm": round(c.mm, 6), "tokens": c.tokens, "fromScale": c.from_scale} for c in solved.xs]
    coordinates += [{"axis": "r" if axis_y is not None else "y", "pt": round(c.pt, 3), "mm": round(c.mm, 6), "tokens": c.tokens,
                     "fromScale": c.from_scale} for c in solved.ys]
    return _checked(shape, kind, flags, coordinates)


def _checked(shape, kind: str, flags: list[str], coordinates: list[dict[str, Any]]) -> Body:
    """The built shape as a body, once the kernel says it is one valid solid."""
    from shared.built_solid import measure
    measured = measure(shape)
    if not measured["valid"] or measured["solids"] != 1:
        raise NotBuilt(f"the built body is not one valid solid ({measured['solids']} solids, valid: {measured['valid']})")
    return Body("needs_review", "built; not yet measured against the sheet", shape, kind, list(dict.fromkeys(flags)), coordinates, measured)


def _extrude(sheet, interpretation, views, view, solved, outline, boundaries, polygons, order, tokens, candidates, mm, flags, hidden):
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakePrism
    from OCC.Core.gp import gp_Vec

    if not boundaries:
        raise NotBuilt("the profile view has no outline other than circles")
    outer_i = order[0]
    outer = _wire(_loop_edges(solved, outline, boundaries[outer_i], sheet, tokens, candidates, mm, flags))
    inner = []
    through = [f for f in interpretation.get("features", []) if f.get("through") and f.get("kind") in THROUGH_KINDS]
    through_ids = {i for f in through for i in f.get("sizeTokens", [])}
    cut_inner: list[list[tuple[float, float]]] = []
    traced = [_traced(outline, b) for b in boundaries]
    for i in order[1:]:
        if not _inside(polygons[i][0], traced[outer_i]):
            flags.append(f"An outline in the profile view lies outside the body's outline: not built")
            continue
        if any(_inside(polygons[i][0], traced[j]) for j in order[1:] if j != i and abs(_area(outline, boundaries[j])) > abs(_area(outline, boundaries[i]))):
            flags.append("An outline nested inside another inner outline is not built (a counterbore or a boss)")
            continue
        # Cut through only when a feature named as through is printed at this outline's size (its width or height);
        # an outline seen from the front may as well be a blind pocket's.
        xs_ = [x for x, _ in polygons[i]]
        ys_ = [y for _, y in polygons[i]]
        sizes = ((max(xs_) - min(xs_)) * mm, (max(ys_) - min(ys_)) * mm)
        sized = [f for f in through if any(
            tokens.get(t, {}).get("value") is not None and any(abs(tokens[t]["value"] - z) <= max(MATCH_SHARE * z, mm) for z in sizes)
            for t in f.get("sizeTokens", []))]
        if not sized:
            flags.append(f"An inner outline of the profile ({sizes[0]:.1f} x {sizes[1]:.1f} mm drawn) is not cut: "
                         "no feature printed at its size is named as through")
            continue
        flags.append(f"An inner outline of the profile is cut through the body as \"{sized[0].get('stated', '')}\"")
        cut_inner.append(traced[i])
        inner.append(_wire(_loop_edges(solved, outline, boundaries[i], sheet, tokens, through_ids | candidates, mm, flags)))
    cut_circles: list[tuple[float, float, float]] = []
    for c in sorted(outline.circles, key=lambda c: -c["r"]):
        if not _inside((c["cx"], c["cy"]), traced[outer_i]):
            continue
        # A circle inside what is already cut away (a bore seen through an opening, a hole inside a larger one) is not cut again.
        if any(_inside((c["cx"], c["cy"]), p) for p in cut_inner) or \
                any(math.hypot(c["cx"] - x, c["cy"] - y) < r for x, y, r in cut_circles):
            flags.append(f"The circle {c['id']} lies inside an opening already cut: not cut again")
            continue
        printed = (2 * c["printed"][0], c["printed"][1]) if c.get("printed") else _diameter_of(c, sheet, tokens, through_ids, mm)
        if printed is None:
            flags.append(f"The circle {c['id']} (about Ø{2 * c['r'] * mm:.2f}) is not cut: no through hole of its size is printed")
            continue
        cx, cy, scaled = solved.at(c["cx"], c["cy"])
        if scaled:
            flags.append(f"The hole {c['id']} (Ø{printed[0]:g}, {printed[1]}) is placed by the drawing's scale")
        inner.append(_circle_wire((cx, cy), printed[0] / 2))
        cut_circles.append((c["cx"], c["cy"], c["r"]))

    try:
        depth = _depth(sheet, views, view, tokens, flags)
    except NotBuilt as single:
        # No one depth: the body may be a stack of profiles (a plate and a boss), read slab by slab off the side view.
        stack = _stack(sheet, interpretation, views, view, solved, outline, boundaries, polygons, order, tokens, candidates, mm, flags, hidden, outer)
        if stack is None:
            raise single
        return _cut_through(stack, inner)
    face = _face(outer, inner)
    body = BRepPrimAPI_MakePrism(face, gp_Vec(0, 0, -depth)).Shape()
    # What the body shows only edge on: the holes drilled across it and their seats (edge_cuts.py).
    from drawing3d.edge_cuts import cut_edge_features, unified
    shape = cut_edge_features(body, sheet, interpretation, views, view, tokens, depth, flags, _anchor(view, outline, solved))
    if shape is not body or any(e.seg.get("round") for e in outline.edges):
        shape = unified(shape)
    return shape


def _depth(sheet, views, view, tokens, flags) -> float:
    """The body's depth: the printed dimension, in a view beside or below the profile view, that spans that view's
    whole outline across the axis the two views do not share."""
    px0, py0, px1, py1 = view["box"]
    found: list[tuple[float, str]] = []
    for other in views.values():
        if other["id"] == view["id"] or not other["scale"]["mmPerPt"]:
            continue
        ox0, oy0, ox1, oy1 = other["box"]
        beside = not (oy1 < py0 or oy0 > py1) and (ox0 > px1 or ox1 < px0)      # shares the profile's rows: depth runs across x
        below = not (ox1 < px0 or ox0 > px1) and (oy0 > py1 or oy1 < py0)       # shares its columns: depth runs down y
        if not (beside or below):
            continue
        # The depth is printed once, on whichever edge view has room for it: the neighbour itself, or a view projected from the
        # neighbour along the depth (an edge view in the same row or column, drawn over exactly the same extent of it). A ring's
        # thickness printed on the right-hand edge view is the thickness of the edge view above its face.
        for edge in views.values():
            if edge["id"] == view["id"] or not edge["scale"]["mmPerPt"]:
                continue
            ex0, ey0, ex1, ey1 = edge["box"]
            near = max(1.0, MATCH_SHARE * (ox1 - ox0 if beside else oy1 - oy0))
            same = edge["id"] == other["id"] or (
                abs(ex0 - ox0) <= near and abs(ex1 - ox1) <= near if beside else abs(ey0 - oy0) <= near and abs(ey1 - oy1) <= near)
            if not same:
                continue
            extent = (ex1 - ex0 if beside else ey1 - ey0) * edge["scale"]["mmPerPt"]
            for d in sheet.get("dimensions", []):
                t = tokens.get(d["token"])
                if d.get("view") != edge["id"] or not t or not _usable(t) or t["kind"] != "linear":
                    continue
                along = abs(d["y0"] - d["y1"]) <= 0.5 if beside else abs(d["x0"] - d["x1"]) <= 0.5
                # Matched by the drawing within 2 %, or within one point of it on a thin view; the value is the printed one.
                if along and abs(t["value"] - extent) <= max(MATCH_SHARE * extent, edge["scale"]["mmPerPt"]) and (t["value"], t["id"]) not in found:
                    found.append((t["value"], t["id"]))
    values = {v for v, _ in found}
    if len(values) != 1:
        raise NotBuilt("the body's depth is not printed as one dimension across a neighbouring view"
                       if not values else f"the neighbouring views print different depths: {sorted(values)}")
    return found[0][0]


def _cut_through(shape, wires: list):
    """Each wire's face cut through the whole body along z (a THRU hole goes through all of it)."""
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakePrism
    from OCC.Core.Bnd import Bnd_Box
    from OCC.Core.BRepBndLib import brepbndlib
    from OCC.Core.gp import gp_Trsf, gp_Vec
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_Transform

    box = Bnd_Box()
    brepbndlib.Add(shape, box)
    _, _, z0, _, _, z1 = box.Get()
    for w in wires:
        move = gp_Trsf()
        move.SetTranslation(gp_Vec(0, 0, z1 + 1.0))
        face = BRepBuilderAPI_Transform(_face(w, []), move, True).Shape()
        tool = BRepPrimAPI_MakePrism(face, gp_Vec(0, 0, (z0 - 1.0) - (z1 + 1.0))).Shape()
        cut = BRepAlgoAPI_Cut(shape, tool)
        if not cut.IsDone():
            raise NotBuilt("a through hole could not be cut")
        shape = cut.Shape()
    return shape


def _scan(polygon: list[tuple[float, float]], x: float) -> list[tuple[float, float]]:
    """Where the line at sheet x runs inside a polygon: (y from, y to) pairs."""
    ys = []
    for (x0, y0), (x1, y1) in zip(polygon, polygon[1:] + polygon[:1]):
        if (x0 > x) != (x1 > x):
            ys.append(y0 + (x - x0) * (y1 - y0) / (x1 - x0))
    ys.sort()
    return list(zip(ys[0::2], ys[1::2]))


def _stack(sheet, interpretation, views, view, solved, outline, boundaries, polygons, order, tokens, candidates, mm, flags, hidden, outer):
    """A body made of slabs: the side view beside the profile view is cut into slabs at its depth grid lines (solved
    from its own printed dimensions); each slab is the profile-view outline, visible or hidden, of the slab's height."""
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Fuse
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_Transform
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakePrism
    from OCC.Core.gp import gp_Trsf, gp_Vec

    px0, py0, px1, py1 = view["box"]
    side = None
    for other in views.values():
        ox0, oy0, ox1, oy1 = other["box"]
        if other["id"] != view["id"] and other["scale"]["mmPerPt"] and not (oy1 < py0 or oy0 > py1) and (ox0 > px1 or ox1 < px0):
            if side is None or abs(ox0 - px1) < abs(side["box"][0] - px1):
                side = other
    if side is None:
        return None
    smm = side["scale"]["mmPerPt"]
    side_segs = [s for s in sheet["segments"] if s.get("view") == side["id"] and s.get("style") == "visible"]
    side_outline = _outline(side_segs)
    side_bounds = _boundaries(side_outline)
    if not side_bounds:
        return None
    side_poly = max(([side_outline.corners[c] for _, c in b] for b in side_bounds), key=lambda p: abs(
        0.5 * sum(x0 * y1 - x1 * y0 for (x0, y0), (x1, y1) in zip(p, p[1:] + p[:1]))))

    # The depth grid: the side view's vertical lines, solved from its across dimensions.
    depth_axis = Axis([x for x, _ in side_poly], smm)
    for d in sheet.get("dimensions", []):
        t = tokens.get(d["token"])
        if d.get("view") == side["id"] and t and _usable(t) and t["kind"] == "linear" and abs(d["y0"] - d["y1"]) <= 0.5:
            a, b = depth_axis.node(d["x0"], TIP_PT), depth_axis.node(d["x1"], TIP_PT)
            if a is not None and b is not None and a != b:
                depth_axis.relate(a, b, math.copysign(t["value"], d["x1"] - d["x0"]), t["id"])
    flags += [f"Conflicting dimensions (depth): {c}" for c in depth_axis.conflicts]
    depths = depth_axis.solve()
    scaled = sum(c.from_scale for c in depths)
    if scaled:
        flags.append(f"{scaled} of the body's {len(depths)} depth lines are placed by the drawing's scale")

    # Which face is the front: third angle puts the view of the right side on the right, its edge nearest the
    # profile view being the front face; first angle the other way round.
    projection = sheet.get("projection")
    if projection not in ("third", "first"):
        flags.append("The sheet states no projection angle: the stack is read as third angle")
        projection = "third"
    right = side["box"][0] > px1
    nearest_is_front = (projection == "third") == right
    front_pt = depths[0].pt if right else depths[-1].pt
    front_mm = next(c.mm for c in depths if c.pt == front_pt)
    sign = -1.0 if nearest_is_front else 1.0

    # The profile view's candidate outlines with their heights on the sheet (the rows the two views share).
    hidden_outline = _outline(hidden)
    candidates_out: list[tuple[float, float, str, Any]] = []
    full_poly = polygons[order[0]]
    candidates_out.append((min(y for _, y in full_poly), max(y for _, y in full_poly), "full", None))
    for c in outline.circles + hidden_outline.circles:
        candidates_out.append((c["cy"] - c["r"], c["cy"] + c["r"], "circle", c))
    for b in _boundaries(hidden_outline):
        poly = [hidden_outline.corners[c] for _, c in b]
        candidates_out.append((min(y for _, y in poly), max(y for _, y in poly), "hidden", (hidden_outline, b)))

    slabs = []
    lines = sorted({round(c.pt, 3) for c in depths})
    for x0, x1 in zip(lines, lines[1:]):
        spans = _scan(side_poly, (x0 + x1) / 2)
        if not spans:
            continue
        ya, yb = spans[0][0], spans[-1][1]
        if len(spans) > 1:
            flags.append("A slab of the side view is in more than one piece: its overall height is used")
        tol = max(1.0, MATCH_SHARE * (yb - ya))
        match = [c for c in candidates_out if abs(c[0] - ya) <= tol and abs(c[1] - yb) <= tol]
        match.sort(key=lambda c: c[2] != "full")
        if not match:
            raise NotBuilt(f"a slab of the body {abs(yb - ya) * smm:.2f} mm high has no outline of that height in the profile view")
        if len(match) > 1 and match[1][2] != "full" and match[0][2] != "full":
            flags.append("A slab matches more than one outline of the profile view: the first is used")
        chosen = match[0]
        if chosen[2] == "full":
            wire = outer
        elif chosen[2] == "circle":
            c = chosen[3]
            printed = _diameter_of(c, sheet, tokens, candidates, mm)
            if printed is None:
                # A boss's diameter is often printed on the side view, across the slab.
                for d in sheet.get("dimensions", []):
                    t = tokens.get(d["token"])
                    if d.get("view") == side["id"] and t and _usable(t) and abs(d["x0"] - d["x1"]) <= 0.5 \
                            and abs(min(d["y0"], d["y1"]) - ya) <= TIP_PT and abs(max(d["y0"], d["y1"]) - yb) <= TIP_PT:
                        printed = (t["value"], t["id"])
                        break
            if printed is None:
                printed = (2 * c["r"] * mm, None)
                flags.append(f"The round slab {c['id']} has no printed diameter: its size comes from the drawing's scale")
            cx, cy, from_scale = solved.at(c["cx"], c["cy"])
            if from_scale:
                flags.append(f"The round slab {c['id']} is placed by the drawing's scale")
            wire = _circle_wire((cx, cy), printed[0] / 2)
        else:
            h_outline, b = chosen[3]
            wire = _wire(_loop_edges(solved, h_outline, b, sheet, tokens, candidates, mm, flags))
        z_a = next(c.mm for c in depths if round(c.pt, 3) == x0)
        z_b = next(c.mm for c in depths if round(c.pt, 3) == x1)
        near, far = (z_a, z_b) if right else (z_b, z_a)
        start = sign * abs(near - front_mm)
        length = sign * abs(far - near)
        if abs(length) < 1e-6:
            continue
        move = gp_Trsf()
        move.SetTranslation(gp_Vec(0, 0, start))
        face = BRepBuilderAPI_Transform(_face(wire, []), move, True).Shape()
        slabs.append(BRepPrimAPI_MakePrism(face, gp_Vec(0, 0, length)).Shape())
    if not slabs:
        return None
    if len(slabs) > 1:
        flags.append(f"The body is built as a stack of {len(slabs)} slabs read off the side view")
    shape = slabs[0]
    for slab in slabs[1:]:
        fuse = BRepAlgoAPI_Fuse(shape, slab)
        if not fuse.IsDone():
            raise NotBuilt("the body's slabs could not be joined")
        shape = fuse.Shape()
    from OCC.Core.ShapeUpgrade import ShapeUpgrade_UnifySameDomain
    unify = ShapeUpgrade_UnifySameDomain(shape, True, True, False)
    unify.Build()
    return unify.Shape()


def _revolve(sheet, interpretation, view, solved, outline, boundaries, polygons, order, tokens, candidates, mm, flags, axis_y):
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakeRevol
    from OCC.Core.gp import gp_Ax1, gp_Ax2, gp_Dir, gp_Pnt

    if not boundaries:
        raise NotBuilt("the turned part's profile view has no outline")
    axis = gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(1, 0, 0))
    solids = []
    for i in order:
        poly = polygons[i]
        above = [y < axis_y - JOIN_PT for _, y in poly]
        below = [y > axis_y + JOIN_PT for _, y in poly]
        if not any(above):
            continue          # below the axis only: its mirror above builds it
        if any(_inside(poly[0], polygons[j]) for j in order if j != i and abs(_area(outline, boundaries[j])) > abs(_area(outline, boundaries[i]))):
            continue          # an outline inside another (a groove seen edge on): the outer one carries it
        face = _face(_wire(_loop_edges(solved, outline, boundaries[i], sheet, tokens, candidates, mm, flags)), [])
        if any(below):
            # A region across the axis is turned by its half above the axis: the kernel cannot turn a face across its axis.
            face = _upper_half(face)
        solids.append(BRepPrimAPI_MakeRevol(face, axis, 2 * math.pi).Shape())
    if not solids:
        raise NotBuilt("no part of the turned profile lies above its axis")
    shape = solids[0]
    for s in solids[1:]:
        shape = BRepAlgoAPI_Fuse(shape, s).Shape()

    # A bore on the axis that the interpretation names as through, with its printed diameter.
    for f in interpretation.get("features", []):
        if f.get("kind") not in ("bore", "hole") or not f.get("onAxis") or not f.get("through"):
            continue
        sizes = [tokens[i] for i in f.get("sizeTokens", []) if i in tokens and _usable(tokens[i]) and tokens[i]["kind"] == "diameter"]
        if len({t["value"] for t in sizes}) != 1:
            flags.append(f"The bore \"{f.get('stated', '')}\" has no single printed diameter: not cut")
            continue
        xs = [c.mm for c in solved.xs]
        x0, x1 = min(xs) - 1.0, max(xs) + 1.0
        cyl = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(x0, 0, 0), gp_Dir(1, 0, 0)), sizes[0]["value"] / 2, x1 - x0).Shape()
        shape = BRepAlgoAPI_Cut(shape, cyl).Shape()
    return shape


def _upper_half(face):
    """The part of a face in the plane z = 0 that lies at y >= 0."""
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Common
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeFace
    from OCC.Core.Bnd import Bnd_Box
    from OCC.Core.BRepBndLib import brepbndlib
    from OCC.Core.gp import gp_Dir, gp_Pln, gp_Pnt
    from OCC.Core.TopAbs import TopAbs_FACE
    from OCC.Core.TopExp import TopExp_Explorer
    from OCC.Core.TopoDS import topods

    box = Bnd_Box()
    brepbndlib.Add(face, box)
    x0, y0, _, x1, y1, _ = box.Get()
    half = BRepBuilderAPI_MakeFace(gp_Pln(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), x0 - 1, x1 + 1, 0.0, y1 + 1).Face()
    common = BRepAlgoAPI_Common(face, half)
    if not common.IsDone():
        raise NotBuilt("the turned profile could not be cut at its axis")
    explorer = TopExp_Explorer(common.Shape(), TopAbs_FACE)
    if not explorer.More():
        raise NotBuilt("the turned profile has nothing above its axis")
    out = topods.Face(explorer.Current())
    explorer.Next()
    if explorer.More():
        raise NotBuilt("the turned profile's half above its axis is in more than one piece")
    return out


def write_step(shape, name: str = "part") -> bytes:
    """The body as STEP (AP214, millimetres), for a preview. The AP242 file with its tolerances is stage 4's."""
    import os
    import tempfile

    from OCC.Core.IFSelect import IFSelect_RetDone
    from OCC.Core.Interface import Interface_Static
    from OCC.Core.STEPControl import STEPControl_AsIs, STEPControl_Writer

    writer = STEPControl_Writer()
    Interface_Static.SetCVal("write.step.schema", "AP214IS")
    Interface_Static.SetCVal("write.step.unit", "MM")
    Interface_Static.SetCVal("write.step.product.name", name[:120] or "part")
    with tempfile.TemporaryDirectory() as folder:
        path = os.path.join(folder, "body.step")
        if writer.Transfer(shape, STEPControl_AsIs) != IFSelect_RetDone or writer.Write(path) != IFSelect_RetDone:
            raise NotBuilt("the body was built but could not be written as STEP")
        with open(path, "rb") as f:
            return f.read()
