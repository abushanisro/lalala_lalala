"""What an extruded body shows only in its edge views: a hole drilled across it, and the seat cut around that hole.

The profile view gives the body its outline and the edge views its depth. A hole drilled across the body (a clamp's
screw hole, a cross pin's) is a circle in an edge view and nothing but two lines in the profile view: its walls, drawn
where a section cuts along it or as hidden lines. It is built from exactly that evidence:

  where      the circle's centre in its edge view: along the depth from the printed dimension to the view's edge (else
             the scale), across the body from the printed dimension to the view's centre (else the scale).
  which way  a view two steps from the profile view (the end view beside the view above it) shows the body mirrored or
             not, depending on the projection. The side is the one on which the profile view draws two lines along the
             hole, one diameter apart: the hole's walls.
  how far    through the material the walls run along. A hole printed THRU runs through each wall it is drawn in, out
             to the open air on both sides; two holes on one line printed in opposite views (a tapping drill and a
             clearance hole either side of a slot) are each cut in the wall their own walls are drawn in.
  a chamfer  a line in an edge view, with "2 X 45°" printed on it, from a face of the body to a circle of the profile
             (the bore, or the outside): the chamfer of that circle's edge on that face, all the way round, as it is turned.
  its seat   an arc about the hole in its edge view, with the radius printed on it, closed by two lines running to the
             body's edge (a U), or a whole circle (a spot face): cut along the hole from outside the body to the hole's
             mouth. The mouth is where the view that looks across the hole draws the seat's end line, at that view's
             printed dimension when one stands on it.

Which face of the body an edge view's side is, is what the section's arrows say when the profile view is a section cut
on that edge view (it is seen along them); otherwise what third-angle projection gives, and the flag says so.

Anything short of that evidence is not built, and said so in the flags: the solid then stays at review for it.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Any, Optional

from drawing3d.round_chains import DRAWN_PT, MATCH_SHARE, merge_round_chains, printed_radius

# A wall line lies this close (sheet points) to where the hole's diameter puts it.
WALL_PT = 0.5
# A centre line, a dimension's arrow or a seat's arc is the hole's when it lies this close to its centre.
CENTRE_PT = 1.0
TIP_PT = 1.0
# A seat's opening runs along a sheet axis to within this (degrees).
OPENING_DEG = 15.0
HOLE_KINDS = ("hole", "threaded_hole")
NOT_BUILT_KINDS = ("countersink", "counterbore")
# A chamfer's callout: its length, then 45 degrees ("2 X 45°", "C1 x 45°").
_CHAMFER = re.compile(r"^\s*(?:C\s*)?(\d+(?:[.,]\d+)?)\s*[xX×]\s*45\s*°")
# Model axes: a view's sheet axis 0 (x) or 1 (y) is model X or Y in the profile view; the depth is model Z, from 0 at
# the profile's face down to -depth. The sheet's y runs down, the model's Y up.
P_SIGN = (1.0, -1.0)


@dataclass
class _EdgeView:
    view: dict[str, Any]
    sight: int                    # the model axis the view looks along: 0 (X) or 1 (Y)
    depth_axis: int               # the view's sheet axis that is the body's depth
    direct: bool                  # in line with the profile view (its other axis is the profile's own)
    near_at_max: bool             # the profile's face is on the view's larger depth coordinate
    mirror: float                 # third angle: +1 when the view's across axis runs as the profile's does, -1 when against
    depth_by: str = "third-angle projection"      # what says which face is which: that, or the section's arrows

    @property
    def across_axis(self) -> int:
        return 1 - self.depth_axis

    @property
    def across_model(self) -> int:
        return 1 - self.sight


@dataclass
class _Frame:
    """The profile view on the model: a sheet point of it, where that point is in the model, and the view's scale."""
    sheet: tuple[float, float]
    model: tuple[float, float]
    mm: float

    def to_model(self, k: int, v: float) -> float:
        return self.model[k] + P_SIGN[k] * (v - self.sheet[k]) * self.mm

    def to_sheet(self, k: int, v: float) -> float:
        return self.sheet[k] + P_SIGN[k] * (v - self.model[k]) / self.mm


@dataclass
class _Hole:
    feature: dict[str, Any]
    edge: _EdgeView
    diameter: float
    token: str
    centre: list[float] = field(default_factory=lambda: [0.0, 0.0, 0.0])      # model; the sight coordinate is unused
    walls: Optional[list[tuple[float, float]]] = None                         # along the sight axis (model), or None: through all
    seat: Optional[dict[str, Any]] = None
    notes: list[str] = field(default_factory=list)


def _rows(a: list[float], b: list[float]) -> bool:
    return not (a[3] < b[1] or a[1] > b[3]) and (a[0] > b[2] or a[2] < b[0])


def _columns(a: list[float], b: list[float]) -> bool:
    return not (a[2] < b[0] or a[0] > b[2]) and (a[1] > b[3] or a[3] < b[1])


def _edge_views(views: dict[str, dict[str, Any]], view: dict[str, Any], depth: float, extent: tuple[float, float],
                first_angle: bool, seen_along: Optional[dict[str, tuple[float, float]]] = None) -> list[_EdgeView]:
    """The views that show the body edge on: beside or above/below the profile view, or in line with one that is.
    `seen_along`: for a view the profile is a section of, the way that section is seen (its arrows), on the sheet."""
    p = view["box"]
    out = []

    def fits(e: dict[str, Any], depth_axis: int, across_mm: float) -> bool:
        mm = e["scale"]["mmPerPt"]
        b = e["box"]
        d = (b[2 + depth_axis] - b[depth_axis]) * mm
        a = (b[3 - depth_axis] - b[1 - depth_axis]) * mm
        return abs(d - depth) <= max(MATCH_SHARE * depth, mm) and abs(a - across_mm) <= max(MATCH_SHARE * across_mm, mm)

    for e in views.values():
        if e["id"] == view["id"] or not e["scale"]["mmPerPt"]:
            continue
        b = e["box"]
        found: Optional[_EdgeView] = None
        if _rows(b, p):          # beside: looks along X, its y is the profile's y
            found = _EdgeView(e, 0, 0, True, near_at_max=b[0] < p[0], mirror=1.0)
        elif _columns(b, p):     # above or below: looks along Y, its x is the profile's x
            found = _EdgeView(e, 1, 1, True, near_at_max=b[1] < p[1], mirror=1.0)
        else:
            for n in views.values():
                if n["id"] in (view["id"], e["id"]) or not n["scale"]["mmPerPt"]:
                    continue
                nb = n["box"]
                if _columns(nb, p) and _rows(b, nb):
                    # Beside the view above (or below) the profile: an end view. Third angle: the side of it next to
                    # that view is the side of the body that view is seen from.
                    above = nb[1] < p[1]
                    left = b[0] < nb[0]
                    found = _EdgeView(e, 0, 1, False, near_at_max=above, mirror=-1.0 if left == above else 1.0)
                elif _rows(nb, p) and _columns(b, nb):
                    right = nb[0] > p[0]
                    over = b[1] < nb[1]
                    found = _EdgeView(e, 1, 0, False, near_at_max=not right, mirror=1.0 if over == right else -1.0)
                if found:
                    break
        if found is None or not fits(e, found.depth_axis, extent[found.across_model]):
            continue
        if first_angle:
            found.near_at_max = not found.near_at_max
            found.mirror = -found.mirror if not found.direct else found.mirror
        # The profile is a section cut on this view (or on the view this one stands in line with): it is seen along the
        # section's arrows, so its face is on the side of the view the arrows come from.
        for of, sight in (seen_along or {}).items():
            cut_on = views.get(of)
            if cut_on is None:
                continue
            in_line = of == e["id"] or (not found.direct and (_rows(b, cut_on["box"]) if found.depth_axis == 1 else _columns(b, cut_on["box"])))
            if in_line and abs(sight[found.depth_axis]) > 0.9:
                found.near_at_max = sight[found.depth_axis] < 0
                found.depth_by = "the section's arrows"
        out.append(found)
    return out


def _printed_offset(sheet: dict[str, Any], tokens: dict[str, dict[str, Any]], view: str, axis: int, at: float,
                    marks: list[float]) -> Optional[tuple[float, int, str]]:
    """The printed distance, along a sheet axis of the view, from the point `at` to one of the marks: (the value, which
    mark, its token). A dimension along that axis with one arrow on the point and the other on a mark."""
    for d in sheet.get("dimensions", []):
        t = tokens.get(d["token"])
        if d.get("view") != view or not t or t.get("value") is None or t.get("reference") or t.get("kind") != "linear":
            continue
        tips = (d["x0"], d["x1"]) if axis == 0 else (d["y0"], d["y1"])
        other = (d["y0"], d["y1"]) if axis == 0 else (d["x0"], d["x1"])
        if abs(other[0] - other[1]) > 0.5:
            continue
        for a, b in (tips, tips[::-1]):
            if abs(a - at) > TIP_PT:
                continue
            for i, m in enumerate(marks):
                if abs(b - m) <= TIP_PT:
                    return t["value"], i, t["id"]
    return None


def cut_edge_features(shape, sheet: dict[str, Any], interpretation: dict[str, Any], views: dict[str, dict[str, Any]],
                      view: dict[str, Any], tokens: dict[str, dict[str, Any]], depth: float, flags: list[str],
                      anchor: Optional[tuple[tuple[float, float], tuple[float, float]]] = None):
    """The body with the holes and seats of its edge views cut. Returns the shape unchanged when it has none.

    `anchor`: a point of the profile view and where it is in the model (the centre its circles are drawn about): what a
    dimension "from the centre" is measured from. Without one, the middle of the view's box is the middle of the body."""
    def in_edge_view(kinds: tuple[str, ...]) -> list[dict[str, Any]]:
        return [f for f in interpretation.get("features", []) if f.get("kind") in kinds and f.get("view") in views and f.get("view") != view["id"]]

    features = in_edge_view(HOLE_KINDS)
    chamfers = in_edge_view(("chamfer",))
    if not features and not chamfers:
        return shape
    lo, hi = _box(shape)
    extent = (hi[0] - lo[0], hi[1] - lo[1])
    p = view["box"]
    frame = _Frame(((p[0] + p[2]) / 2, (p[1] + p[3]) / 2), ((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2), view["scale"]["mmPerPt"])
    if anchor is not None and all(abs(anchor[0][k] - frame.sheet[k]) <= TIP_PT for k in (0, 1)):
        frame = _Frame(anchor[0], anchor[1], frame.mm)
    for f in interpretation.get("features", []):
        if f.get("kind") in NOT_BUILT_KINDS and f.get("view") in views and f.get("view") != view["id"]:
            flags.append(f"The {f['kind']} \"{f.get('stated', '')}\" is drawn in an edge view: not built (only holes, their seats and 45° chamfers are)")
    seen_along = {sec["view"]: tuple(sec["sight"]) for sec in sheet.get("sections", []) if sec.get("sight") and any(
        v.get("role") == "section" and v.get("view") == view["id"] and v.get("sectionOf") == sec.get("view") for v in interpretation.get("views", []))}
    edges = {e.view["id"]: e for e in _edge_views(views, view, depth, extent, str(sheet.get("projection") or "").startswith("first"), seen_along)}
    holes: list[_Hole] = []
    for f in features:
        stated = f.get("stated", "")
        edge = edges.get(f["view"])
        if edge is None:
            flags.append(f"The hole \"{stated}\" is drawn in a view that is not an edge view of the body: not cut")
            continue
        size = next((tokens[t] for t in f.get("sizeTokens", []) if t in tokens and tokens[t].get("value") is not None
                     and tokens[t].get("kind") in ("linear", "diameter")), None)
        if size is None:
            flags.append(f"The hole \"{stated}\" has no printed diameter: not cut")
            continue
        found = _holes_in(sheet, f, edge, size, tokens, depth, frame, extent, view, flags)
        if not found:
            flags.append(f"The hole \"{stated}\" (Ø{size['value']:g}): no circle of that size is drawn in {edge.view['id']}: not cut")
        holes += found
    original = shape
    for h in holes:
        if h.seat is not None:
            mouth = _mouth(h, lo, hi)
            if mouth is not None:
                h.seat["stop"] = _stop(sheet, views, view, tokens, h.edge, frame, mouth[0], h.seat["radius"])
            shape = _cut_seat(shape, original, h, lo, hi, flags)
    for h in holes:
        shape = _cut_hole(shape, h, lo, hi, flags)
    for f in chamfers:
        shape = _cut_chamfer(shape, sheet, f, edges.get(f["view"]), tokens, depth, frame, flags)
    return shape


def _box(shape) -> tuple[list[float], list[float]]:
    from OCC.Core.Bnd import Bnd_Box
    from OCC.Core.BRepBndLib import brepbndlib

    box = Bnd_Box()
    brepbndlib.AddOptimal(shape, box, False, False)
    x0, y0, z0, x1, y1, z1 = box.Get()
    return [x0, y0, z0], [x1, y1, z1]


def unified(shape):
    """Faces and edges that lie on one surface or line joined: a cylinder cut in several steps is one cylinder."""
    from OCC.Core.ShapeUpgrade import ShapeUpgrade_UnifySameDomain

    unify = ShapeUpgrade_UnifySameDomain(shape, True, True, True)
    unify.Build()
    return unify.Shape()


def _holes_in(sheet, feature, edge: _EdgeView, size, tokens, depth, frame: _Frame, extent, view, flags) -> list[_Hole]:
    e = edge.view
    mm = e["scale"]["mmPerPt"]
    d = size["value"]
    stated = feature.get("stated", "")
    raw = [s for s in sheet["segments"] if s.get("view") == e["id"]]
    drawn = [s for s in raw if s.get("style") == "visible" and s["kind"] in ("arc", "circle")
             and abs(2 * s["r"] * mm - d) <= max(MATCH_SHARE * d, DRAWN_PT * mm)]
    if not drawn:
        return []
    # One hole per centre the circles of that size are drawn about; of each, the stroke that shows most of the circle.
    groups: list[list[dict[str, Any]]] = []
    for s in sorted(drawn, key=lambda s: -(360.0 if s["kind"] == "circle" else abs(s["a1"] - s["a0"]))):
        for g in groups:
            if math.hypot(g[0]["cx"] - s["cx"], g[0]["cy"] - s["cy"]) <= 2 * CENTRE_PT:
                g.append(s)
                break
        else:
            groups.append([s])
    box = e["box"]
    out = []
    for g in groups:
        c = [g[0]["cx"], g[0]["cy"]]
        # A centre line drawn through the circle is where its centre is.
        for s in raw:
            if s["kind"] == "line" and s.get("style") == "centre":
                if abs(s["x0"] - s["x1"]) <= 0.5 and abs(s["x0"] - c[0]) <= CENTRE_PT:
                    c[0] = s["x0"]
                if abs(s["y0"] - s["y1"]) <= 0.5 and abs(s["y0"] - c[1]) <= CENTRE_PT:
                    c[1] = s["y0"]
        hole = _Hole(feature, edge, d, size["id"])
        da, aa = edge.depth_axis, edge.across_axis

        # Along the depth: from the view's edge, printed or by the scale.
        d0, d1 = box[da], box[2 + da]
        printed = _printed_offset(sheet, tokens, e["id"], da, c[da], [d0, d1])
        if printed is not None:
            from_min = printed[0] if printed[1] == 0 else depth - printed[0]
        else:
            from_min = (c[da] - d0) / (d1 - d0) * depth
            hole.notes.append("its place along the depth is taken from the drawing's scale")
        middle = abs(2 * from_min - depth) <= (1e-9 if printed is not None else 2 * DRAWN_PT * mm)
        if middle:
            z = -depth / 2
        else:
            z = -(depth - from_min) if edge.near_at_max else -from_min
            hole.notes.append(f"its side along the depth is the one {edge.depth_by} gives")
        hole.centre[2] = z

        # Across the body: from the view's centre, printed or by the scale.
        a0, a1 = box[aa], box[2 + aa]
        mid = _middle(edge, raw)
        printed = _printed_offset(sheet, tokens, e["id"], aa, c[aa], [mid, a0, a1])
        half = extent[edge.across_model] / 2
        if printed is not None:
            off = printed[0] if printed[1] == 0 else half - printed[0]
        else:
            off = abs(c[aa] - mid) * mm
            if off > DRAWN_PT * mm:
                hole.notes.append("its place across the body is taken from the drawing's scale")
        on_centre = off <= DRAWN_PT * mm
        side_e = 0.0 if on_centre else math.copysign(1.0, c[aa] - mid)
        k = edge.across_model
        given = P_SIGN[k] * side_e * (1.0 if edge.direct else edge.mirror)       # the side third-angle projection gives
        candidates = [given] if edge.direct or on_centre else [given, -given]
        walled = {s: _walls(sheet, view, edge, frame, frame.model[k] + s * off, d) for s in candidates}
        with_walls = [s for s in candidates if walled[s]]
        if len(with_walls) == 1:
            side = with_walls[0]
            hole.walls = walled[side]
        else:
            side = given
            if with_walls:
                hole.walls = walled[side]
                if len(candidates) > 1:
                    hole.notes.append("walls of its size are drawn on both sides of the body: its side is the one third-angle projection gives")
            elif not feature.get("through"):
                flags.append(f"The hole \"{stated}\" (Ø{d:g}) is not printed THRU and the profile view draws no walls for it: not cut")
                continue
            else:
                hole.notes.append("the profile view draws no walls for it: cut through the whole body along the view"
                                  + (", on the side third-angle projection gives" if len(candidates) > 1 else ""))
        hole.centre[k] = frame.model[k] + side * off
        # How the view's across axis runs in the model, for the seat's opening.
        across_sign = side * side_e if side_e else P_SIGN[k] * (1.0 if edge.direct else edge.mirror)
        hole.seat = _seat(sheet, e, raw, c, d, tokens, edge, across_sign, depth, hole)
        out.append(hole)
    return out


def _middle(edge: _EdgeView, raw: list[dict[str, Any]]) -> float:
    """The middle of an edge view across the body: its own centre line, when it draws one down its middle (what "from
    the centre" is measured from), else the middle of its box."""
    box = edge.view["box"]
    da, aa = edge.depth_axis, edge.across_axis
    mid = (box[aa] + box[2 + aa]) / 2
    for s in raw:
        if s["kind"] == "line" and s.get("style") == "centre":
            const = (s["x0"], s["x1"]) if aa == 0 else (s["y0"], s["y1"])
            run = (s["y0"], s["y1"]) if aa == 0 else (s["x0"], s["x1"])
            if abs(const[0] - const[1]) <= 0.5 and abs(const[0] - mid) <= TIP_PT and abs(run[0] - run[1]) >= 0.8 * (box[2 + da] - box[da]):
                return const[0]
    return mid


def _axial_radii(shape, centre: tuple[float, float]) -> list[float]:
    """The radii of the body's cylinders about the profile's centre, along the depth."""
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface
    from OCC.Core.GeomAbs import GeomAbs_Cylinder
    from OCC.Core.TopAbs import TopAbs_FACE
    from OCC.Core.TopExp import TopExp_Explorer
    from OCC.Core.TopoDS import topods

    radii: set[float] = set()
    faces = TopExp_Explorer(shape, TopAbs_FACE)
    while faces.More():
        surface = BRepAdaptor_Surface(topods.Face(faces.Current()))
        if surface.GetType() == GeomAbs_Cylinder:
            axis = surface.Cylinder().Axis()
            at, way = axis.Location(), axis.Direction()
            if abs(abs(way.Z()) - 1.0) <= 1e-9 and math.hypot(at.X() - centre[0], at.Y() - centre[1]) <= 1e-6:
                radii.add(round(surface.Cylinder().Radius(), 9))
        faces.Next()
    return sorted(radii)


def _cut_chamfer(shape, sheet, feature, edge: Optional[_EdgeView], tokens, depth: float, frame: _Frame, flags: list[str]):
    """A chamfer drawn in an edge view as a line from a face of the body to a circle of the profile: cut all round."""
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeCone, BRepPrimAPI_MakeCylinder
    from OCC.Core.gp import gp_Ax2, gp_Dir, gp_Pnt

    stated = feature.get("stated", "")

    def left(why: str):
        flags.append(f"The chamfer \"{stated}\" is not cut: {why}")
        return shape

    if edge is None:
        return left("it is drawn in a view that is not an edge view of the body")
    token = next((tokens[t] for t in feature.get("sizeTokens", []) if t in tokens), None)
    called = _CHAMFER.match(token.get("text") or "") if token else None
    if not called:
        return left("its callout is not a length at 45°")
    leg = float(called.group(1).replace(",", "."))
    e = edge.view
    mm = e["scale"]["mmPerPt"]
    target = next((lead.get("target") for lead in sheet.get("leaders", []) if lead["token"] == token["id"] and lead.get("target")), None)
    raw = [s for s in sheet["segments"] if s.get("view") == e["id"]]
    line = next((s for s in raw if s["id"] == target and s["kind"] == "line"), None)
    if line is None:
        return left("its leader points at no line of the view")
    da, aa = edge.depth_axis, edge.across_axis
    ends = [(line["x0"], line["y0"]), (line["x1"], line["y1"])]
    d0, d1 = e["box"][da], e["box"][2 + da]
    on_face = [i for i, p in enumerate(ends) if min(abs(p[da] - d0), abs(p[da] - d1)) <= TIP_PT / 2]
    if len(on_face) != 1:
        return left("its line does not run from one face of the body")
    face_end, inner = ends[on_face[0]], ends[1 - on_face[0]]
    near = max(MATCH_SHARE * leg, DRAWN_PT * mm)
    if abs(abs(inner[da] - face_end[da]) * mm - leg) > near or abs(abs(inner[aa] - face_end[aa]) * mm - leg) > near:
        return left(f"its line is not drawn {leg:g} by {leg:g}")
    mid = _middle(edge, raw)
    r_inner, r_face = abs(inner[aa] - mid) * mm, abs(face_end[aa] - mid) * mm
    on = [r for r in _axial_radii(shape, frame.model) if abs(r - r_inner) <= max(MATCH_SHARE * r, DRAWN_PT * mm)]
    if len(on) != 1:
        return left("its line ends on no circle of the profile")
    r = on[0]
    bore = r_face > r_inner
    at_max = abs(face_end[da] - d1) < abs(face_end[da] - d0)
    z_face = 0.0 if at_max == edge.near_at_max else -depth
    into = -1.0 if z_face == 0.0 else 1.0          # into the body from that face, along z
    start = gp_Ax2(gp_Pnt(frame.model[0], frame.model[1], z_face + into * leg), gp_Dir(0, 0, -into))
    over = 1.0                                     # the cut runs on past the face, on the same cone
    if bore:
        tool = BRepPrimAPI_MakeCone(start, r, r + leg + over, leg + over).Shape()
    else:
        if r - leg - over <= 0:
            return left("the circle is too small for it")
        tool = _cut(BRepPrimAPI_MakeCylinder(start, r + over, leg + over).Shape(),
                    BRepPrimAPI_MakeCone(start, r, r - leg - over, leg + over).Shape())
    shape = _cut(shape, tool)
    flags.append(f"The chamfer \"{stated}\" ({leg:g} x 45°, {token['id']}) is cut round the Ø{2 * r:g} {'bore' if bore else 'outside'}, "
                 f"on the face {edge.depth_by} {'gives' if edge.depth_by.startswith('third') else 'give'}")
    return shape


def _walls(sheet, view, edge: _EdgeView, frame: _Frame, across: float, d: float) -> list[tuple[float, float]]:
    """Where the profile view draws the hole's two walls: pairs of lines along the hole, one diameter apart about its
    axis. As intervals along the hole (model)."""
    k, s = edge.across_model, edge.sight
    at = frame.to_sheet(k, across)          # the axis, on the sheet axis the walls are constant on
    half = d / 2 / frame.mm
    sides: tuple[list[tuple[float, float]], list[tuple[float, float]]] = ([], [])
    for g in sheet["segments"]:
        if g.get("view") != view["id"] or g["kind"] != "line" or g.get("style") not in ("visible", "hidden"):
            continue
        const = (g["x0"], g["x1"]) if k == 0 else (g["y0"], g["y1"])
        run = (g["x0"], g["x1"]) if s == 0 else (g["y0"], g["y1"])
        if abs(const[0] - const[1]) > 0.5 or abs(run[0] - run[1]) < 1.0:
            continue
        for i, target in enumerate((at - half, at + half)):
            if abs((const[0] + const[1]) / 2 - target) <= WALL_PT:
                sides[i].append((min(run), max(run)))
    found: list[tuple[float, float]] = []
    for a0, a1 in sides[0]:
        for b0, b1 in sides[1]:
            lo, hi = max(a0, b0), min(a1, b1)
            if hi - lo >= max(1.0, 0.5 * min(a1 - a0, b1 - b0)):
                found.append((lo, hi))
    found.sort()
    merged: list[list[float]] = []
    for lo, hi in found:
        if merged and lo <= merged[-1][1] + 0.5:
            merged[-1][1] = max(merged[-1][1], hi)
        else:
            merged.append([lo, hi])
    ends = [sorted((frame.to_model(s, lo), frame.to_model(s, hi))) for lo, hi in merged]
    return [(a, b) for a, b in ends]


def _seat(sheet, e, raw, c, d, tokens, edge: _EdgeView, across_sign: float, depth: float, hole: _Hole) -> Optional[dict[str, Any]]:
    """The seat drawn about the hole in its edge view: an arc about the hole's centre with a printed radius, a whole
    circle (a spot face) or closed by two lines along a sheet axis (a U)."""
    mm = e["scale"]["mmPerPt"]
    visible = [s for s in raw if s.get("style") == "visible"]
    strokes = merge_round_chains(visible, sheet, tokens, mm)
    about = [s for s in strokes if s["kind"] in ("arc", "circle") and math.hypot(s["cx"] - c[0], s["cy"] - c[1]) <= 1.5 * CENTRE_PT
             and s["r"] * mm > 1.15 * d / 2]
    if not about:
        return None

    def printed(s: dict[str, Any]) -> Optional[tuple[float, str]]:
        if s.get("printed"):
            return s["printed"][0], s["printed"][1]
        for leader in sheet.get("leaders", []):
            if leader.get("target") == s["id"]:
                r = printed_radius(tokens.get(leader["token"]), s["r"] * mm, mm)
                if r is not None:
                    return r, leader["token"]
        return None

    arc = min(about, key=lambda s: (printed(s) is None, s["r"]))
    size = printed(arc)
    radius = size[0] if size else arc["r"] * mm
    seat: dict[str, Any] = {"radius": radius, "token": size[1] if size else None, "opening": None, "far": None}
    if size is None:
        hole.notes.append(f"its seat's radius R{radius:.3f} is measured on the drawing: no radius is printed on it")
    if arc["kind"] == "circle" or arc["a1"] - arc["a0"] >= 359.0:
        return seat
    # A U: it opens away from the middle of its arc, along a sheet axis, between two lines that leave the arc's ends.
    ang = math.radians((arc["a0"] + arc["a1"]) / 2)
    away = (-math.cos(ang), -math.sin(ang))
    limit = math.cos(math.radians(OPENING_DEG))
    axis = 0 if abs(away[0]) >= limit else 1 if abs(away[1]) >= limit else None
    if axis is None:
        hole.notes.append("the arc about it opens along no axis of its view: its seat is not cut")
        return None
    sign = math.copysign(1.0, away[axis])
    reach = []
    for s in strokes:
        if s["kind"] != "line":
            continue
        const = (s["y0"], s["y1"]) if axis == 0 else (s["x0"], s["x1"])
        run = (s["x0"], s["x1"]) if axis == 0 else (s["y0"], s["y1"])
        if abs(const[0] - const[1]) > 0.5 or abs(abs(const[0] - c[1 - axis]) - arc["r"]) > 2 * CENTRE_PT:
            continue
        near, far = sorted(run, key=lambda v: sign * (v - c[axis]))
        if abs(near - c[axis]) <= 3 * CENTRE_PT and sign * (far - c[axis]) > CENTRE_PT:
            reach.append((const[0] > c[1 - axis], sign * (far - c[axis])))
    if not ({True, False} <= {side for side, _ in reach}):
        hole.notes.append("the arc about it is not closed by two lines along its view: its seat is not cut")
        return None
    seat["far"] = min(r for _, r in reach) * mm
    # The opening in the model: along the depth, or across the body.
    if axis == edge.depth_axis:
        seat["opening"] = (2, (1.0 if edge.near_at_max else -1.0) * sign)
        hole.notes.append(f"its seat opens along the depth, to the side {edge.depth_by} gives")
    else:
        seat["opening"] = (edge.across_model, across_sign * sign)
    return seat


def _stop(sheet, views, view, tokens, edge: _EdgeView, frame: _Frame, mouth: float, radius: float) -> Optional[tuple[float, str]]:
    """The seat's end as the view that looks across the hole prints it: a line across the hole where its mouth is, with
    a dimension standing on it to the body's centre or to its mirror line about the centre."""
    p = view["box"]
    pc, centre = frame.sheet, frame.model
    s = edge.sight
    at = frame.to_sheet(s, mouth)
    for v in views.values():
        if v["id"] in (view["id"], edge.view["id"]) or not v["scale"]["mmPerPt"]:
            continue
        b = v["box"]
        # In line with the profile along the hole: above or below it for a hole along X, beside it for one along Y.
        if not (_columns(b, p) if s == 0 else _rows(b, p)):
            continue
        mm = v["scale"]["mmPerPt"]
        for g in sheet["segments"]:
            if g.get("view") != v["id"] or g["kind"] != "line" or g.get("style") != "visible":
                continue
            const = (g["x0"], g["x1"]) if s == 0 else (g["y0"], g["y1"])
            run = (g["y0"], g["y1"]) if s == 0 else (g["x0"], g["x1"])
            if abs(const[0] - const[1]) > 0.5 or abs(const[0] - at) > 1.5 * CENTRE_PT or abs(run[0] - run[1]) * mm < 1.6 * radius:
                continue
            for d in sheet.get("dimensions", []):
                t = tokens.get(d["token"])
                if d.get("view") != v["id"] or not t or t.get("value") is None or t.get("reference") or t.get("kind") != "linear":
                    continue
                tips = (d["x0"], d["x1"]) if s == 0 else (d["y0"], d["y1"])
                for a, o in (tips, tips[::-1]):
                    if abs(a - const[0]) > TIP_PT:
                        continue
                    if abs((a + o) / 2 - pc[s]) <= TIP_PT:
                        return centre[s] + math.copysign(t["value"] / 2, mouth - centre[s]), t["id"]
                    if abs(o - pc[s]) <= TIP_PT:
                        return centre[s] + math.copysign(t["value"], mouth - centre[s]), t["id"]
    return None


def _state(shape, point: list[float]) -> str:
    from OCC.Core.BRepClass3d import BRepClass3d_SolidClassifier
    from OCC.Core.gp import gp_Pnt
    from OCC.Core.TopAbs import TopAbs_IN, TopAbs_OUT

    state = BRepClass3d_SolidClassifier(shape, gp_Pnt(*point), 1e-6).State()
    return "in" if state == TopAbs_IN else "out" if state == TopAbs_OUT else "on"


def _cut(shape, tool):
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut

    cut = BRepAlgoAPI_Cut(shape, tool)
    if not cut.IsDone():
        raise RuntimeError("an edge-view cut could not be made")
    return cut.Shape()


def _cylinder(start: list[float], axis: int, length: float, radius: float):
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeCylinder
    from OCC.Core.gp import gp_Ax2, gp_Dir, gp_Pnt

    direction = [0.0, 0.0, 0.0]
    direction[axis] = math.copysign(1.0, length)
    return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(*start), gp_Dir(*direction)), radius, abs(length)).Shape()


def _mouth(hole: _Hole, lo, hi) -> Optional[tuple[float, float]]:
    """The end of the hole its seat is cut to, and the way out of the body from it (+1 or -1 along the hole)."""
    s = hole.edge.sight
    if not hole.walls:
        return None
    ends = [(w[0], -1.0) for w in hole.walls] + [(w[1], 1.0) for w in hole.walls]
    # The mouth is the wall end nearest the outside of the body on its own side.
    return min(ends, key=lambda e: (hi[s] - e[0]) if e[1] > 0 else (e[0] - lo[s]))


def _cut_seat(shape, original, hole: _Hole, lo, hi, flags: list[str]):
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox
    from OCC.Core.gp import gp_Pnt

    seat = hole.seat
    s = hole.edge.sight
    stated = hole.feature.get("stated", "")
    r = seat["radius"]
    radius = f"R{r:g} ({seat['token']})" if seat.get("token") else f"R{r:.3f}"
    found = _mouth(hole, lo, hi)
    if found is None:
        flags.append(f"The seat {radius} about the hole \"{stated}\" is not cut: the profile view draws no walls that end at it")
        return shape
    mouth, out = found
    printed = seat.get("stop")
    if printed is not None:
        mouth = printed[0]
    reach = (hi[s] - mouth if out > 0 else mouth - lo[s]) + 1.0
    if reach <= 1.0:
        return shape
    start = list(hole.centre)
    start[s] = mouth
    shape = _cut(shape, _cylinder(start, s, out * reach, r))
    how = "a spot face"
    if seat["opening"] is not None:
        axis, sign = seat["opening"]
        # Open to the outside when the body ends where the U's lines do: the cut then runs out of the body.
        beyond = list(hole.centre)
        beyond[s] = mouth + out * min(0.5, reach / 2)
        beyond[axis] += sign * (seat["far"] + 0.2)
        open_out = _state(original, beyond) == "out"
        size = [hi[k] - lo[k] for k in range(3)]
        far = (max(size) * 2 + 1.0) if open_out else seat["far"]
        other = 3 - s - axis
        a = list(hole.centre)
        a[s] = mouth
        a[other] -= r
        b = list(hole.centre)
        b[s] = mouth + out * reach
        b[other] += r
        b[axis] += sign * far
        p0 = gp_Pnt(*[min(a[k], b[k]) for k in range(3)])
        p1 = gp_Pnt(*[max(a[k], b[k]) for k in range(3)])
        shape = _cut(shape, BRepPrimAPI_MakeBox(p0, p1).Shape())
        how = "a U open to the outside of the body" if open_out else "a U"
    where = f"at its printed size ({printed[1]})" if printed is not None else "where the profile view draws its walls' end"
    flags.append(f"The seat {radius} about the hole \"{stated}\" is cut as {how}, from outside the body to the hole's mouth {where}")
    return shape


def _material(shape, hole: _Hole) -> list[tuple[float, float]]:
    """The stretches of the hole's axis that run inside the body."""
    from OCC.Core.gp import gp_Dir, gp_Lin, gp_Pnt
    from OCC.Core.IntCurvesFace import IntCurvesFace_ShapeIntersector

    s = hole.edge.sight
    origin = list(hole.centre)
    origin[s] = 0.0
    direction = [0.0, 0.0, 0.0]
    direction[s] = 1.0
    cross = IntCurvesFace_ShapeIntersector()
    cross.Load(shape, 1e-7)
    cross.Perform(gp_Lin(gp_Pnt(*origin), gp_Dir(*direction)), -1e9, 1e9)
    hits = sorted(cross.WParameter(i) for i in range(1, cross.NbPnt() + 1))
    points: list[float] = []
    for h in hits:
        if not points or h - points[-1] > 1e-6:
            points.append(h)
    out = []
    for a, b in zip(points, points[1:]):
        middle = list(hole.centre)
        middle[s] = (a + b) / 2
        if _state(shape, middle) == "in":
            out.append((a, b))
    return out


def _cut_hole(shape, hole: _Hole, lo, hi, flags: list[str]):
    s = hole.edge.sight
    d = hole.diameter
    stated = hole.feature.get("stated", "")
    material = _material(shape, hole)
    through = bool(hole.feature.get("through"))
    cuts: list[tuple[float, float]] = []
    if hole.walls is None:
        cuts = [(lo[s] - 1.0, hi[s] + 1.0)] if material else []
    elif through:
        # Through each stretch of material its walls are drawn in, out into the open on both sides.
        for i, (a, b) in enumerate(material):
            drawn = sum(max(0.0, min(b, w1) - max(a, w0)) for w0, w1 in hole.walls)
            if drawn < 0.5 * (b - a):
                continue
            before = a - material[i - 1][1] if i > 0 else float("inf")
            after = material[i + 1][0] - b if i + 1 < len(material) else float("inf")
            cuts.append((a - min(0.25 * d, before / 2), b + min(0.25 * d, after / 2)))
    else:
        cuts = list(hole.walls)
    if not cuts:
        flags.append(f"The hole \"{stated}\" (Ø{d:g}) is not cut: its axis runs through no material where its walls are drawn")
        return shape
    for a, b in cuts:
        start = list(hole.centre)
        start[s] = a
        shape = _cut(shape, _cylinder(start, s, b - a, d / 2))
    axis = "XY"[s]
    where = "through the whole body" if hole.walls is None else \
        f"through the {len(cuts)} wall{'s' if len(cuts) != 1 else ''} the profile view draws it in" if through else "as far as its walls are drawn"
    note = f" ({'; '.join(hole.notes)})" if hole.notes else ""
    flags.append(f"The hole \"{stated}\" (Ø{d:g}, {hole.token}), seen in {hole.edge.view['id']}, is cut along {axis} {where}{note}")
    return shape
