"""Stage 4 of the drawing-to-solid reconstruction: the built solid measured against the sheet it was built from.

A solid is `verified` only when the sheet itself confirms it, checked independently of how it was built (nothing here
imports the builder or its solver):

  solid       one valid closed solid.
  lines       each orthographic view of the sheet is the solid's projection: the solid is projected with OCCT's hidden
              line removal along that view's direction, laid on the view at the view's own scale, and every visible
              and hidden line of the view must lie on a projected edge, and every sharp edge the solid shows from
              that side must be drawn. The view directions come from the sheet's layout (a view beside or above
              another is the solid turned a quarter), starting from the one turn of the solid that fits the sheet best.
  sizes       every printed dimension measures on the solid: between the projected edges its arrows stop on, across
              the circle its leader points at, the count of holes it names. Exactly: to EXACT_MM.
  sections    a section view is the solid cut where the sheet's cutting line runs (laid on the view it cuts) and seen
              along its arrows: the part beyond the cut, projected, checked line for line as an orthographic view is.
              A cutting line on the sheet whose section view is not checked keeps the solid at review.
  threads     a thread callout's leader points at a hole of the solid along the view, from the thread's minor to its
              major diameter (ISO 68-1 basic profile: a model draws a tapped hole at its drill), through when printed
              THRU, at least as long as a printed thread length, as many such holes as the callout counts.
  evidence    no coordinate of the solid was placed by the drawing's scale (the builder's own evidence).

Anything that cannot be checked (a detail view, a section with no cutting line read, an angle, a depth, a thread with no pitch printed, a size not
tied to any line, a view not in line with another) is listed and keeps the solid at `needs_review`: unchecked is never
taken as right.

Coordinates: sheet points (origin top left, y down) on the sheet side; millimetres on the solid side, each view in its
own (right, up) frame.
"""
from __future__ import annotations

import logging
import math
import re
from dataclasses import dataclass, field
from itertools import product
from typing import Any, Iterable, Optional

import numpy as np

logger = logging.getLogger(__name__)

VERIFY_VERSION = "d3v_2"
# A drawn line and a projected edge are the same line when every point of one lies this close to the other (sheet
# points: 1 pt = 0.35 mm on paper, about one pen width). Positions are not sizes: every size is checked to EXACT_MM.
LINE_TOL_PT = 1.0
# A printed size measures on the solid when the two agree to this (mm).
EXACT_MM = 1e-4
# Sheet lines and solid edges are compared as points this far apart along them (share of the line tolerance).
SAMPLE_SHARE = 0.4
# A projected edge whose points all lie at one coordinate (to this, mm) is an edge across that axis, whatever its curve
# (the projector writes a circle seen edge on as a B-spline on one line).
FLAT_MM = 1e-6
# Edges shorter than this (sheet points) are below what a drawing shows: not required to be drawn.
SHORT_PT = 1.5
# Drafting conventions that draw lines no solid has. A cosmetic thread draws the thread's major diameter around the
# modelled tap drill: as a partial circle (about three quarters) in the end view and as dashed lines along the hole's
# walls in the side view; its major diameter is at most this many times the drill's (coarse threads: about 1.25).
THREAD_RATIO = 1.3
THREAD_ARC_DEG = (200.0, 330.0)
# A centre mark drawn with even dashes reads as a dashed line: one through a drawn circle's centre, at least this share
# of its diameter long, is taken as the circle's centre line.
CENTRE_MARK_SHARE = 0.8
# A view is laid on the solid from at most this many circles of the solid as large as the view's largest circle.
START_CIRCLES = 8
# Views the solid is checked against; the others are skipped (isometric, not a view) or keep it at review.
ORTHOGRAPHIC = ("front", "top", "bottom", "left", "right", "rear")
PICTORIAL = ("isometric",)
SECTION = "section"
# A section's name as its label prints it ("SECTION A-A"): the same letters at both ends of the cutting line.
_SECTION_NAME = re.compile(r"(?<![A-Z])([A-Z]{1,2})\s*[-\u2013]\s*([A-Z]{1,2})(?![A-Z])")
# A cutting line square to one of the solid's axes to this (cosine): a line at another angle is not checked.
SECTION_AXIS = 0.9999
SKIPPED = ("not_a_view",)
# A pictorial view's scale is fitted (a CAD program may draw it at any scale): its width and height must give the
# same scale to this share.
PICTORIAL_SCALE_SHARE = 0.03
# The solid's mass from its volume and the material's density must agree with the mass printed on the sheet to this
# share (published densities of one alloy differ by about 0.4 %).
MASS_SHARE = 0.005
# Tokens that size nothing: words, and geometric tolerances (a feature control frame's value). Every other kind is a
# size of the part: measured when the verifier can, else it keeps the solid at review (a depth, a thread, ...).
NOT_SIZES = ("note", "geometric")


def _sizes_part(token: Optional[dict[str, Any]]) -> bool:
    """Whether a token is a size of the part: a printed value, or a thread (printed as "M6x1", with no value)."""
    return token is not None and token.get("kind") not in NOT_SIZES and (token.get("value") is not None or bool(token.get("thread")))

Vec = tuple[int, int, int]
AXES: tuple[Vec, ...] = ((1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1))


def _cross(a: Vec, b: Vec) -> Vec:
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def _neg(a: Vec) -> Vec:
    return (-a[0], -a[1], -a[2])


def _dot(a: Iterable[float], b: Iterable[float]) -> float:
    return sum(x * y for x, y in zip(a, b))


@dataclass(frozen=True)
class Frame:
    """A view's frame on the solid: the solid's directions that point right and up on the sheet, and toward the viewer."""
    r: Vec
    u: Vec

    @property
    def d(self) -> Vec:
        return _cross(self.r, self.u)

    def beside(self, where: str, angle: str) -> "Frame":
        """The frame of the view drawn `where` (right, left, above, below) of this one, in first or third angle."""
        if angle == "first":
            where = {"right": "left", "left": "right", "above": "below", "below": "above"}[where]
        d, r, u = self.d, self.r, self.u
        if where == "right":
            return Frame(_neg(d), u)          # the viewer moves to the right: looks along -r
        if where == "left":
            return Frame(d, u)
        if where == "above":
            return Frame(r, _neg(d))          # the viewer moves up: looks along -u
        return Frame(r, d)                    # below


FRAMES = tuple(Frame(r, u) for r, u in product(AXES, AXES) if _dot(r, u) == 0)


# ---------------------------------------------------------------------------------------------------------------------
# The solid projected
# ---------------------------------------------------------------------------------------------------------------------

@dataclass
class _Projection:
    """The solid seen along one direction, in a reference frame on the view plane (mm)."""
    visible: list[np.ndarray]                 # each sharp edge and outline seen, as points (n, 2)
    hidden: list[np.ndarray]
    smooth: list[np.ndarray] = field(default_factory=list)   # tangent edges seen: may be drawn, never required
    circles: list[tuple[np.ndarray, float, bool]] = field(default_factory=list)          # exact circles: centre, radius, visible


def _project(shape: Any, d: Iterable[float], r: Iterable[float], step_mm: float) -> _Projection:
    from OCC.Core.BRepAdaptor import BRepAdaptor_Curve
    from OCC.Core.GCPnts import GCPnts_AbscissaPoint
    from OCC.Core.GeomAbs import GeomAbs_Circle
    from OCC.Core.HLRAlgo import HLRAlgo_Projector
    from OCC.Core.HLRBRep import HLRBRep_Algo, HLRBRep_HLRToShape
    from OCC.Core.TopAbs import TopAbs_EDGE
    from OCC.Core.TopExp import TopExp_Explorer
    from OCC.Core.TopoDS import topods
    from OCC.Core.gp import gp_Ax2, gp_Dir, gp_Pnt

    algo = HLRBRep_Algo()
    algo.Add(shape)
    algo.Projector(HLRAlgo_Projector(gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(*d), gp_Dir(*r))))
    algo.Update()
    algo.Hide()
    hlr = HLRBRep_HLRToShape(algo)
    out = _Projection([], [])
    for compound, seen in ((hlr.VCompound(), True), (hlr.OutLineVCompound(), True), (hlr.HCompound(), False),
                           (hlr.OutLineHCompound(), False), (hlr.Rg1LineVCompound(), None)):
        if compound is None or compound.IsNull():
            continue
        explorer = TopExp_Explorer(compound, TopAbs_EDGE)
        while explorer.More():
            edge = topods.Edge(explorer.Current())
            explorer.Next()
            try:
                curve = BRepAdaptor_Curve(edge)
            except RuntimeError:
                continue
            t0, t1 = curve.FirstParameter(), curve.LastParameter()
            length = GCPnts_AbscissaPoint.Length(curve)
            n = max(2, int(math.ceil(length / step_mm)) + 1)
            pts = np.array([[curve.Value(t).X(), curve.Value(t).Y()] for t in np.linspace(t0, t1, n)])
            if seen is None:
                out.smooth.append(pts)
                continue
            (out.visible if seen else out.hidden).append(pts)
            if curve.GetType() == GeomAbs_Circle:
                circle = curve.Circle()
                out.circles.append((np.array([circle.Location().X(), circle.Location().Y()]), circle.Radius(), seen))
    return out


def _turned(points: np.ndarray, ref: Frame, frame: Frame) -> np.ndarray:
    """Points from the reference frame on a view plane into another frame with the same viewing direction. The
    projector writes a view's points as (along right, along toward x right), which is (right, up) of the frame."""
    m = np.array([[_dot(frame.r, ref.r), _dot(frame.r, ref.u)], [_dot(frame.u, ref.r), _dot(frame.u, ref.u)]], dtype=float)
    return points @ m.T


# ---------------------------------------------------------------------------------------------------------------------
# Points within a distance (a uniform grid: no scipy in the engine)
# ---------------------------------------------------------------------------------------------------------------------

class _Near:
    def __init__(self, points: np.ndarray, within: float):
        self.within = within
        self.cells: dict[tuple[int, int], list[np.ndarray]] = {}
        if len(points):
            keys = np.floor(points / within).astype(int)
            for key, p in zip(map(tuple, keys), points):
                self.cells.setdefault(key, []).append(p)
        self.cells_np = {k: np.array(v) for k, v in self.cells.items()}

    def has(self, p: np.ndarray) -> bool:
        gx, gy = int(math.floor(p[0] / self.within)), int(math.floor(p[1] / self.within))
        w2 = self.within * self.within
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                cell = self.cells_np.get((gx + dx, gy + dy))
                if cell is not None and np.min(np.sum((cell - p) ** 2, axis=1)) <= w2:
                    return True
        return False


# ---------------------------------------------------------------------------------------------------------------------
# The sheet's lines
# ---------------------------------------------------------------------------------------------------------------------

def _whole(seg: dict[str, Any]) -> bool:
    """A circle, or an arc written from a point all the way round back to it (sheet.py writes some circles so)."""
    if seg["kind"] == "circle":
        return True
    sweep = abs(seg["a1"] - seg["a0"])
    return seg["kind"] == "arc" and (sweep < 1e-6 or sweep > 359.999) and math.hypot(seg["x1"] - seg["x0"], seg["y1"] - seg["y0"]) <= 0.6


def _sample(seg: dict[str, Any], step_pt: float) -> np.ndarray:
    """A sheet segment as points (sheet points)."""
    if seg["kind"] == "line":
        length = math.hypot(seg["x1"] - seg["x0"], seg["y1"] - seg["y0"])
        n = max(2, int(math.ceil(length / step_pt)) + 1)
        t = np.linspace(0.0, 1.0, n)
        return np.stack([seg["x0"] + (seg["x1"] - seg["x0"]) * t, seg["y0"] + (seg["y1"] - seg["y0"]) * t], axis=1)
    a0, a1 = (0.0, 360.0) if _whole(seg) else (seg["a0"], seg["a1"])
    sweep = math.radians(a1 - a0)
    n = max(3, int(math.ceil(abs(sweep) * seg["r"] / step_pt)) + 1)
    ang = np.radians(a0) + np.linspace(0.0, sweep, n)
    return np.stack([seg["cx"] + seg["r"] * np.cos(ang), seg["cy"] + seg["r"] * np.sin(ang)], axis=1)


def _to_view_mm(points_pt: np.ndarray, mm: float) -> np.ndarray:
    """Sheet points into the view's (right, up) millimetres, before the view is laid on the solid."""
    return np.stack([points_pt[:, 0] * mm, -points_pt[:, 1] * mm], axis=1)


@dataclass
class _ViewLines:
    view: dict[str, Any]
    mm: float
    visible: list[tuple[str, np.ndarray]]     # segment id, points in view mm
    hidden: list[tuple[str, np.ndarray]]
    not_edges: list[str] = field(default_factory=list)   # dashed lines that run past the view's outline
    segments: dict[str, dict[str, Any]] = field(default_factory=dict)
    cache: dict[str, Any] = field(default_factory=dict)  # lookups of the sheet's own points, the same for every frame tried

    def circles(self) -> list[tuple[np.ndarray, float]]:
        """The view's visible whole circles (view mm), largest first."""
        out = [(np.array([s["cx"] * self.mm, -s["cy"] * self.mm]), s["r"] * self.mm) for s in self.segments.values()
               if s.get("style") == "visible" and s["kind"] in ("circle", "arc") and _whole(s)]
        return sorted(out, key=lambda c: -c[1])


def _view_lines(sheet: dict[str, Any], view: dict[str, Any], step_pt: float) -> _ViewLines:
    mm = view["scale"]["mmPerPt"]
    visible, hidden = [], []
    for s in sheet["segments"]:
        if s.get("view") != view["id"] or s.get("style") not in ("visible", "hidden"):
            continue
        pts = _to_view_mm(_sample(s, step_pt), mm)
        (visible if s["style"] == "visible" else hidden).append((s["id"], pts))
    # A hidden edge of the part never runs past the part's outline in its view: a dashed line that does is a centre or
    # extension line drawn with even dashes, not an edge (the sheet tells the two apart by their dashes alone).
    not_edges: list[str] = []
    if visible:
        seen = np.concatenate([p for _, p in visible])
        lo, hi = seen.min(0) - LINE_TOL_PT * mm, seen.max(0) + LINE_TOL_PT * mm
        kept = []
        for sid, pts in hidden:
            if np.any(pts < lo) or np.any(pts > hi):
                not_edges.append(sid)
            else:
                kept.append((sid, pts))
        hidden = kept
    own = {s["id"]: s for s in sheet["segments"] if s.get("view") == view["id"]}
    return _ViewLines(view, mm, visible, hidden, not_edges, own)


# ---------------------------------------------------------------------------------------------------------------------
# One view against the solid
# ---------------------------------------------------------------------------------------------------------------------

@dataclass
class _Fit:
    frame: Optional[Frame]
    shift: np.ndarray                         # solid view mm + shift = sheet view mm
    score: float
    sheet_lines: int = 0
    explained: int = 0
    unexplained: list[str] = field(default_factory=list)
    model_edges: int = 0
    drawn: int = 0
    undrawn: list[list[float]] = field(default_factory=list)   # [x0, y0, x1, y1] sheet points of each undrawn edge
    seen_pts: Optional[np.ndarray] = None     # the solid's edges laid on the view: seen (and tangent), and all
    all_pts: Optional[np.ndarray] = None
    conventions: dict[str, str] = field(default_factory=dict)   # lines taken as a drafting convention: why


def _fit(lines: _ViewLines, proj: _Projection, ref: Frame, frame: Frame) -> _Fit:
    return _compare(lines, [_turned(p, ref, frame) for p in proj.visible], [_turned(p, ref, frame) for p in proj.hidden],
                    [_turned(p, ref, frame) for p in proj.smooth], frame,
                    [(_turned(c[None, :], ref, frame)[0], r) for c, r, _ in proj.circles])


def _compare(lines: _ViewLines, vis: list[np.ndarray], hid: list[np.ndarray], smooth: list[np.ndarray], frame: Optional[Frame],
             circles: Optional[list[tuple[np.ndarray, float]]] = None) -> _Fit:
    """The view's lines against the solid's projected edges (view mm, not yet laid on the view): laid where most of the
    solid lies on the view's lines, every sheet line must lie on an edge and every sharp edge seen must be drawn."""
    tol = LINE_TOL_PT * lines.mm
    if "vis" not in lines.cache:
        sheet_vis = np.concatenate([p for _, p in lines.visible]) if lines.visible else np.zeros((0, 2))
        lines.cache.update(vis=sheet_vis, index=_index(sheet_vis, 6 * tol), near=_Near(sheet_vis, tol))
    sheet_vis, index, sheet_near = lines.cache["vis"], lines.cache["index"], lines.cache["near"]
    model_vis = np.concatenate(vis) if vis else np.zeros((0, 2))
    if not len(sheet_vis) or not len(model_vis):
        return _Fit(frame, np.zeros(2), 0.0)
    # Laid on the view from a start, then moved by the median gap of near points (twice). The starts: the middles of
    # what each shows, and the centre of the view's largest circle on each circle of the solid that size (dimension
    # lines drawn in the outline's pen move a view's middle; on a regular grid of holes a start that far off settles
    # on the wrong row). The start that lays the most of the solid's points on the sheet's lines is taken.
    sample = model_vis[:: max(1, len(model_vis) // 600)]
    starts = [(sheet_vis.min(0) + sheet_vis.max(0)) / 2 - (model_vis.min(0) + model_vis.max(0)) / 2]
    drawn_circles = lines.circles()
    if drawn_circles and circles:
        centre, radius = drawn_circles[0]
        for c, r in circles:
            start = centre - c
            if abs(r - radius) <= tol and len(starts) <= START_CIRCLES and all(np.hypot(*(start - o)) > tol for o in starts):
                starts.append(start)
    best: Optional[tuple[int, np.ndarray]] = None
    for shift in starts:
        for _ in range(2):
            gaps = []
            for p in sample:
                q = _nearest(index, p + shift, 6 * tol)
                if q is not None:
                    gaps.append(q - (p + shift))
            if not gaps:
                break
            shift = shift + np.median(np.array(gaps), axis=0)
        on = 0
        for p in sample:
            q = _nearest(index, p + shift, 6 * tol)
            on += q is not None and float(np.sum((q - p - shift) ** 2)) <= tol * tol
        if best is None or on > best[0]:
            best = (on, shift)
    assert best is not None
    shift = best[1]
    all_pts = np.concatenate([model_vis] + hid + smooth) + shift
    seen_pts = np.concatenate([model_vis] + smooth) + shift
    model_all = _Near(all_pts, tol)
    model_seen = _Near(seen_pts, tol)
    fit = _Fit(frame, shift, 0.0, seen_pts=seen_pts, all_pts=all_pts)
    for sid, pts in lines.visible:
        fit.sheet_lines += 1
        if all(model_seen.has(p) for p in pts):
            fit.explained += 1
        else:
            fit.unexplained.append(sid)
    for sid, pts in lines.hidden:
        fit.sheet_lines += 1
        if all(model_all.has(p) for p in pts):
            fit.explained += 1
        else:
            fit.unexplained.append(sid)
    if fit.unexplained and fit.sheet_lines and len(fit.unexplained) <= max(3, 0.2 * fit.sheet_lines):
        # Only on a view that already fits: a convention explains a few lines of a right view, never a wrong one.
        straight = [p + shift for p in vis + hid if len(p) >= 2]
        laid_circles = [(c + shift, r) for c, r in (circles or [])]
        for sid in list(fit.unexplained):
            why = _convention(lines.segments.get(sid), lines, laid_circles, straight, tol)
            if why:
                fit.unexplained.remove(sid)
                fit.conventions[sid] = why
    short = SHORT_PT * lines.mm
    for pts in vis:
        moved = pts + shift
        if np.sum(np.hypot(*np.diff(moved, axis=0).T)) < short:
            continue
        fit.model_edges += 1
        if all(sheet_near.has(p) for p in moved):
            fit.drawn += 1
        else:
            a, b = moved[0], moved[-1]
            fit.undrawn.append([round(a[0] / lines.mm, 2), round(-a[1] / lines.mm, 2), round(b[0] / lines.mm, 2), round(-b[1] / lines.mm, 2)])
    fit.score = (fit.explained / max(1, fit.sheet_lines)) + (fit.drawn / max(1, fit.model_edges))
    return fit


def _convention(seg: Optional[dict[str, Any]], lines: _ViewLines, circles: list[tuple[np.ndarray, float]],
                edges: list[np.ndarray], tol: float) -> Optional[str]:
    """Why a sheet line that is on no edge of the solid is a drafting convention, or None when it is not one."""
    if seg is None:
        return None
    mm = lines.mm
    def thread_round(centre: np.ndarray, radius: float) -> Optional[tuple[float, float]]:
        """The hole a circle of this centre and radius is the major diameter of: just larger, no more than a thread."""
        for c, r in circles:
            if np.hypot(*(c - centre)) <= tol and r < radius <= THREAD_RATIO * r + tol:
                return radius, r
        return None

    if seg["kind"] in ("arc", "circle"):
        sweep = 360.0 if _whole(seg) else seg["a1"] - seg["a0"]
        # A three-quarter circle in any pen; a dashed one (or a piece of one) in any length.
        if not (THREAD_ARC_DEG[0] <= sweep <= THREAD_ARC_DEG[1] or seg.get("style") == "hidden"):
            return None
        found = thread_round(np.array([seg["cx"] * mm, -seg["cy"] * mm]), seg["r"] * mm)
        return f"a cosmetic thread: Ø{2 * found[0]:.3g} around the hole Ø{2 * found[1]:.4g}" if found else None
    if seg["kind"] != "line" or seg.get("style") != "hidden":
        return None
    a = np.array([seg["x0"] * mm, -seg["y0"] * mm])
    b = np.array([seg["x1"] * mm, -seg["y1"] * mm])
    length = float(np.hypot(*(b - a)))
    # A short dash of a thread's circle: both its ends on the circle.
    for c, r in circles:
        ra, rb = float(np.hypot(*(a - c))), float(np.hypot(*(b - c)))
        if abs(ra - rb) <= tol and np.hypot(*(a - c)) > r and length <= 0.5 * ra and thread_round(c, (ra + rb) / 2):
            return f"a cosmetic thread: a dash of Ø{ra + rb:.3g} around the hole Ø{2 * r:.4g}"
    if length <= tol:
        return None
    along = (b - a) / length
    normal = np.array([-along[1], along[0]])
    mid = (a + b) / 2
    # A centre mark: through the middle of a circle drawn in this view.
    for other in lines.segments.values():
        if other["kind"] in ("circle", "arc") and other.get("style") == "visible":
            centre = np.array([other["cx"] * mm, -other["cy"] * mm])
            if np.hypot(*(centre - mid)) <= tol and abs(np.dot(centre - a, normal)) <= tol and length >= CENTRE_MARK_SHARE * 2 * other["r"] * mm:
                return f"the centre line of the circle {other['id']}"
    # Thread lines: parallel to a hole's wall, just outside it (the wall pair is two straight edges along the line).
    walls = []
    for pts in edges:
        rel = pts - a
        if np.ptp(rel @ normal) > tol / 4:
            continue                      # not a straight edge along the line
        span = rel @ along
        overlap = min(length, span.max()) - max(0.0, span.min())
        if overlap >= 0.8 * length:
            walls.append(float(np.mean(rel @ normal)))
    for w in walls:
        for w2 in walls:
            r = abs(w - w2) / 2
            centre = (w + w2) / 2
            if r <= tol:
                continue
            reach = abs(0.0 - centre)          # the sheet line lies at offset 0
            if r < reach <= THREAD_RATIO * r + tol:
                return f"a cosmetic thread: the major diameter Ø{2 * reach:.3g} along the hole Ø{2 * r:.4g}"
    return None


def _offsets(fit: _Fit, lines: _ViewLines, limit: int = 40) -> dict[str, Optional[float]]:
    """How far (sheet points) the farthest point of each line not on the solid lies from the solid's nearest edge, up
    to 30 line tolerances (None beyond): what an engineer reads to see whether a line is a little off or not there."""
    out: dict[str, Optional[float]] = {}
    if fit.seen_pts is None or fit.all_pts is None:
        return out
    reach = 30 * LINE_TOL_PT * lines.mm
    pts_of = dict(lines.visible + lines.hidden)
    hidden = {sid for sid, _ in lines.hidden}
    indices = {False: _index(fit.seen_pts, reach), True: _index(fit.all_pts, reach)}
    for sid in fit.unexplained[:limit]:
        worst = 0.0
        for p in pts_of[sid]:
            q = _nearest(indices[sid in hidden], p, reach)
            if q is None:
                worst = None
                break
            worst = max(worst, float(np.hypot(*(q - p))))
        out[sid] = None if worst is None else round(worst / lines.mm, 3)
    return out


def _index(points: np.ndarray, cell: float) -> dict[tuple[int, int], np.ndarray]:
    cells: dict[tuple[int, int], list[np.ndarray]] = {}
    for key, p in zip(map(tuple, np.floor(points / cell).astype(int)), points):
        cells.setdefault(key, []).append(p)
    return {k: np.array(v) for k, v in cells.items()}


def _nearest(index: dict[tuple[int, int], np.ndarray], p: np.ndarray, cell: float) -> Optional[np.ndarray]:
    gx, gy = int(math.floor(p[0] / cell)), int(math.floor(p[1] / cell))
    best, best_d = None, cell * cell
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            pts = index.get((gx + dx, gy + dy))
            if pts is None:
                continue
            d2 = np.sum((pts - p) ** 2, axis=1)
            i = int(np.argmin(d2))
            if d2[i] <= best_d:
                best, best_d = pts[i], d2[i]
    return best


# ---------------------------------------------------------------------------------------------------------------------
# The layout: which view is beside which
# ---------------------------------------------------------------------------------------------------------------------

def _overlap(a0: float, a1: float, b0: float, b1: float) -> float:
    return max(0.0, min(a1, b1) - max(a0, b0))


def _where(of: dict[str, Any], base: dict[str, Any]) -> Optional[tuple[str, float]]:
    """Where `of` is drawn from `base` (right, left, above, below) when the two are in line, with how much they share."""
    ox0, oy0, ox1, oy1 = of["box"]
    bx0, by0, bx1, by1 = base["box"]
    rows = _overlap(oy0, oy1, by0, by1) / max(1e-9, min(oy1 - oy0, by1 - by0))
    cols = _overlap(ox0, ox1, bx0, bx1) / max(1e-9, min(ox1 - ox0, bx1 - bx0))
    if rows >= 0.5 and (ox0 >= bx1 or ox1 <= bx0):
        return ("right" if ox0 >= bx1 else "left"), rows
    if cols >= 0.5 and (oy0 >= by1 or oy1 <= by0):
        return ("below" if oy0 >= by1 else "above"), cols
    return None


def _layout(views: list[dict[str, Any]], start: str) -> dict[str, list[tuple[str, str]]]:
    """For each view the chain of steps (from view, where) that reaches it from `start`; views not in line are absent."""
    by_id = {v["id"]: v for v in views}
    chain: dict[str, list[tuple[str, str]]] = {start: []}
    frontier = [start]
    while frontier:
        nxt = []
        for base in frontier:
            for v in views:
                if v["id"] in chain:
                    continue
                w = _where(v, by_id[base])
                if w is not None:
                    chain[v["id"]] = chain[base] + [(base, w[0])]
                    nxt.append(v["id"])
        frontier = nxt
    return chain


# ---------------------------------------------------------------------------------------------------------------------
# Printed sizes
# ---------------------------------------------------------------------------------------------------------------------

@dataclass
class _Laid:
    """A view laid on the solid: its frame, its shift, and the solid's exact edges in the view's (right, up) mm."""
    view: dict[str, Any]
    mm: float
    fit: _Fit
    edges: list[np.ndarray]                   # every projected edge (seen and hidden) as points
    circles: list[tuple[np.ndarray, float, bool]]

    def sheet_to_view(self, x: float, y: float) -> np.ndarray:
        return np.array([x * self.mm, -y * self.mm]) - self.fit.shift


def _laid(view: dict[str, Any], proj: _Projection, ref: Frame, fit: _Fit) -> _Laid:
    edges = [_turned(p, ref, fit.frame) for p in proj.visible + proj.hidden]
    circles = [(_turned(c[None, :], ref, fit.frame)[0], r, seen) for c, r, seen in proj.circles]
    return _Laid(view, view["scale"]["mmPerPt"], fit, edges, circles)


def _positions(laid: _Laid, axis: int) -> list[float]:
    """Where the solid has an edge across `axis` (0: right, 1: up) in this view: edges that lie at one coordinate of
    it, circle centres and the circles' extremes."""
    out = []
    for pts in laid.edges:
        if np.ptp(pts[:, axis]) <= FLAT_MM:
            out.append(float(np.mean(pts[:, axis])))
    for c, r, _ in laid.circles:
        out += [float(c[axis]), float(c[axis] - r), float(c[axis] + r)]
    return out


def _measure_linear(laid: _Laid, d: dict[str, Any], value: float) -> tuple[Optional[float], str]:
    tol = LINE_TOL_PT * laid.mm
    if abs(d["y0"] - d["y1"]) <= 0.5:
        axis = 0
    elif abs(d["x0"] - d["x1"]) <= 0.5:
        axis = 1
    else:
        return None, "drawn at an angle: not measured"
    candidates = _positions(laid, axis)
    ends = []
    for x, y in ((d["x0"], d["y0"]), (d["x1"], d["y1"])):
        at = laid.sheet_to_view(x, y)[axis]
        near = [c for c in candidates if abs(c - at) <= tol]
        if not near:
            return None, "no edge of the solid where an arrow stops"
        ends.append(min(near, key=lambda c: abs(c - at)))
    return abs(ends[1] - ends[0]), ""


def _circles_at(laid: _Laid, seg: dict[str, Any]) -> list[tuple[np.ndarray, float, bool]]:
    tol = LINE_TOL_PT * laid.mm
    centre = laid.sheet_to_view(seg["cx"], seg["cy"])
    return [(c, r, s) for c, r, s in laid.circles if np.hypot(*(c - centre)) <= tol and abs(r - seg["r"] * laid.mm) <= tol]


def _check_leader(laid: _Laid, leader: dict[str, Any], token: dict[str, Any], segments: dict[str, dict[str, Any]]) -> tuple[Optional[float], str]:
    seg = segments.get(leader.get("target") or "")
    if seg is None or seg["kind"] not in ("circle", "arc"):
        return None, "its leader does not point at a circle or an arc: not measured"
    found = _circles_at(laid, seg)
    if not found:
        return None, "no circle of the solid where its leader points"
    radii = {round(r, 9) for _, r, _ in found}
    if len(radii) != 1:
        return None, "more than one circle of the solid where its leader points"
    r = found[0][1]
    return (2 * r if token["kind"] == "diameter" else r), ""


def _count_holes(laid: _Laid, diameter: float) -> int:
    tol = LINE_TOL_PT * laid.mm
    centres: list[np.ndarray] = []
    for c, r, _ in laid.circles:
        if abs(2 * r - diameter) <= EXACT_MM and not any(np.hypot(*(c - k)) <= tol for k in centres):
            centres.append(c)
    return len(centres)


# ---------------------------------------------------------------------------------------------------------------------
# Threads: the hole a thread callout names
# ---------------------------------------------------------------------------------------------------------------------

# An internal thread's basic minor diameter is D1 = D - 2 x 5/8 H, with H = sqrt(3)/2 P the height of the fundamental
# triangle (ISO 68-1; the same 60-degree basic profile for unified threads, ASME B1.1). A solid models a tapped hole as
# a plain bore somewhere from D1 (the thread's crests) to D (its roots): CAD hole tools draw the tap drill, about D - P.
MINOR_PER_PITCH = 1.25 * math.sqrt(3) / 2
_METRIC = re.compile(r"\bM\s*(?P<d>\d+(?:[.,]\d+)?)(?:\s*[xX×]\s*(?P<p>\d+(?:[.,]\d+)?))?")
_UNIFIED = re.compile(r"(?:(?P<num>\d+)\s*/\s*(?P<den>\d+)|#\s*(?P<no>\d+)|(?P<inch>\d+(?:\.\d+)?))\s*-\s*(?P<tpi>\d+)"
                      r"\s*(?P<series>UNC|UNF|UNEF|UNS|UN)\b", re.IGNORECASE)
# A length printed after the designation: the thread's length (a class such as 6H or 2B is no length).
_THREAD_LENGTH = re.compile(r"(?:↧|\bDP\.?|\bDEPTH|\bDEEP)?\s*(?<![\w.])(\d{1,4}(?:[.,]\d{1,6})?)(?![\w.])")


@dataclass
class _ThreadCall:
    major: float              # D, mm
    pitch: float              # P, mm
    through: bool
    length: Optional[float]   # the thread's length, when printed

    @property
    def minor(self) -> float:
        return self.major - MINOR_PER_PITCH * self.pitch


def _thread_call(text: str) -> Optional[_ThreadCall]:
    """A thread callout's sizes ("3X M4x0.7 THRU", "M6x1 - 6H 10", "1/4-20 UNC"), or None when its pitch is not
    printed (a coarse metric thread written "M6": its pitch is a table's, not the sheet's)."""
    upper = text.upper()
    metric = _METRIC.search(text)
    if metric and metric.group("p"):
        major, pitch, rest = float(metric.group("d").replace(",", ".")), float(metric.group("p").replace(",", ".")), text[metric.end():]
    else:
        unified = _UNIFIED.search(text)
        if not unified:
            return None
        if unified.group("num"):
            inches = int(unified.group("num")) / int(unified.group("den"))
        elif unified.group("no"):
            inches = 0.060 + 0.013 * int(unified.group("no"))      # ASME B1.1: a numbered size's basic major diameter
        else:
            inches = float(unified.group("inch"))
        major, pitch, rest = 25.4 * inches, 25.4 / int(unified.group("tpi")), text[unified.end():]
    through = "THRU" in upper
    found = None if through else _THREAD_LENGTH.search(re.sub(r"\b\d+[A-Za-z]{1,2}\b", " ", rest))
    return _ThreadCall(major, pitch, through, float(found.group(1).replace(",", ".")) if found else None)


@dataclass
class _Bore:
    point: np.ndarray        # on its axis
    axis: np.ndarray         # unit
    radius: float
    length: float            # along the axis, at full radius
    through: bool
    start: float = 0.0       # where it runs along its axis, from its point
    end: float = 0.0


def _bores(shape: Any) -> list[_Bore]:
    """The solid's holes: cylindrical faces with the material outside them (patches of one bore joined), that go all
    the way round."""
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface
    from OCC.Core.BRepTools import breptools
    from OCC.Core.GeomAbs import GeomAbs_Cylinder
    from OCC.Core.IntCurvesFace import IntCurvesFace_ShapeIntersector
    from OCC.Core.TopAbs import TopAbs_FACE, TopAbs_REVERSED
    from OCC.Core.TopExp import TopExp_Explorer
    from OCC.Core.TopoDS import topods
    from OCC.Core.gp import gp_Dir, gp_Lin, gp_Pnt

    groups: dict[tuple, dict[str, Any]] = {}
    explorer = TopExp_Explorer(shape, TopAbs_FACE)
    while explorer.More():
        face = topods.Face(explorer.Current())
        explorer.Next()
        surface = BRepAdaptor_Surface(face)
        if surface.GetType() != GeomAbs_Cylinder:
            continue
        cyl = surface.Cylinder()
        # A direct cylinder's normal points away from its axis: the solid's outward normal points toward the axis (the
        # material is outside: a hole) when the face is reversed. An indirect one the other way round.
        if (face.Orientation() == TopAbs_REVERSED) != cyl.Direct():
            continue
        raw = np.array([cyl.Axis().Direction().X(), cyl.Axis().Direction().Y(), cyl.Axis().Direction().Z()])
        axis = raw if raw[np.argmax(np.abs(raw))] > 0 else -raw       # one sign for both ways along one axis
        loc = np.array([cyl.Location().X(), cyl.Location().Y(), cyl.Location().Z()])
        foot = loc - np.dot(loc, axis) * axis                     # where the axis line crosses the plane through 0
        u0, u1, v0, v1 = breptools.UVBounds(face)
        along = np.dot(loc, axis) + np.array([v0, v1]) * float(np.dot(raw, axis))
        key = (round(cyl.Radius(), 6), *np.round(axis, 9), *np.round(foot, 6))
        g = groups.setdefault(key, {"point": foot, "axis": axis, "radius": cyl.Radius(), "sweep": 0.0, "t": []})
        g["sweep"] += u1 - u0
        g["t"] += [float(along.min()), float(along.max())]
    out = []
    hits: Optional[Any] = None
    for g in groups.values():
        if g["sweep"] < 0.97 * 2.0 * math.pi:
            continue
        # Through: no bottom. The axis meets no face of the solid along the hole or just past either end, as far as a
        # drill point's cone reaches (118 degrees: 0.6 r; 0.75 r to spare). Material further on, across a cavity the
        # hole opens into, is another wall: the hole is still through its own.
        p, a, t0, t1, rad = g["point"], g["axis"], min(g["t"]), max(g["t"]), g["radius"]
        if hits is None:                                          # loaded once: it indexes every face of the solid
            hits = IntCurvesFace_ShapeIntersector()
            hits.Load(shape, 1e-7)
        hits.Perform(gp_Lin(gp_Pnt(*map(float, p)), gp_Dir(*map(float, a))), t0 - 0.75 * rad, t1 + 0.75 * rad)
        out.append(_Bore(p, a, rad, t1 - t0, hits.NbPnt() == 0, t0, t1))
    return out


def _check_thread(laid: _Laid, bores: list[_Bore], leader: dict[str, Any], call: _ThreadCall,
                  count: int) -> tuple[Optional[float], str]:
    """The hole a thread callout's leader points at: a bore along the view's direction whose drawn circle (its drill,
    or the thread's major arc) the arrow tip touches, sized between the thread's minor and major diameters, through
    or long enough as printed, and as many such holes as the callout counts. Answers the bore's diameter."""
    frame = laid.fit.frame
    d, r, u = (np.array(v, dtype=float) for v in (frame.d, frame.r, frame.u))
    tol = LINE_TOL_PT * laid.mm
    tip = laid.sheet_to_view(leader["x"], leader["y"])

    def in_view(b: _Bore) -> np.ndarray:
        # The axis seen end on, in the view's (right, up) mm: where sheet_to_view puts the sheet.
        return np.array([np.dot(b.point, r), np.dot(b.point, u)])

    def sized(b: _Bore) -> bool:
        return abs(abs(np.dot(b.axis, d)) - 1.0) <= 1e-9 and call.minor - EXACT_MM <= 2 * b.radius <= call.major + EXACT_MM

    here = [b for b in bores if sized(b) and call.minor / 2 - tol <= np.hypot(*(in_view(b) - tip)) <= call.major / 2 + tol]
    if not here:
        return None, f"no hole from Ø{call.minor:.4g} to Ø{call.major:.4g} (the thread's minor and major diameters) where its leader points"
    if len({(round(b.radius, 9), *np.round(in_view(b), 6)) for b in here}) != 1:
        return None, "more than one hole where its leader points"
    bore = here[0]
    if call.through and not bore.through:
        return None, "printed THRU: the hole is not open along its axis"
    if not call.through and call.length is not None and bore.length < call.length - EXACT_MM:
        return None, f"the hole is {bore.length:.6g} long: shorter than the thread's {call.length:g}"

    def alike(b: _Bore) -> bool:
        # One callout's holes: the same size, the same way, all through or all blind (a blind one's length may differ
        # where it starts on a curved face: each is checked against the thread's length on its own).
        return (abs(b.radius - bore.radius) <= EXACT_MM / 2 and abs(abs(np.dot(b.axis, d)) - 1.0) <= 1e-9
                and b.through == bore.through)

    seen: list[np.ndarray] = []
    for b in bores:
        if alike(b) and not any(np.hypot(*(in_view(b) - k)) <= tol for k in seen):
            if not call.through and call.length is not None and b.length < call.length - EXACT_MM:
                return None, f"one of its holes is {b.length:.6g} long: shorter than the thread's {call.length:g}"
            seen.append(in_view(b))
    if len(seen) != count:
        return None, f"{count} printed, {len(seen)} such holes on the solid seen in {laid.view['id']}"
    return 2 * bore.radius, ""


# ---------------------------------------------------------------------------------------------------------------------
# The pictorial view and the printed mass: the whole part at once
# ---------------------------------------------------------------------------------------------------------------------

def _pictorial(shape: Any, sheet: dict[str, Any], view: dict[str, Any], step_mm: float) -> dict[str, Any]:
    """An isometric view against the solid: the solid seen from each of the eight isometric directions, with each of
    its axes up, at the scale the view's width and height both give; the best fit must explain every line of the view
    and draw every sharp edge seen. It shows what no orthographic view does (an edge rounded where no view looks)."""
    lines = _view_lines(sheet, view, SAMPLE_SHARE * LINE_TOL_PT)
    if not lines.visible:
        return {"view": view["id"], "role": "isometric", "checked": False, "why": "no lines"}
    sheet_vis = np.concatenate([p for _, p in lines.visible])
    sheet_size = sheet_vis.max(0) - sheet_vis.min(0)
    best: Optional[tuple[float, _Fit, list[float], float]] = None
    for signs in product((1, -1), repeat=3):
        d = np.array(signs, dtype=float) / math.sqrt(3.0)
        r0 = np.cross(d, (0.0, 0.0, 1.0))
        r0 /= np.linalg.norm(r0)
        u0 = np.cross(d, r0)
        proj = _project(shape, d.tolist(), r0.tolist(), step_mm)
        for up in AXES:
            u = np.array(up, dtype=float) - np.dot(up, d) * d
            u /= np.linalg.norm(u)
            r = np.cross(u, d)
            m = np.array([[np.dot(r, r0), np.dot(r, u0)], [np.dot(u, r0), np.dot(u, u0)]])
            vis = [p @ m.T for p in proj.visible]
            if not vis:
                continue
            allv = np.concatenate(vis)
            size = allv.max(0) - allv.min(0)
            if min(size) <= 0 or min(sheet_size) <= 0:
                continue
            kx, ky = sheet_size / size
            if abs(kx / ky - 1.0) > PICTORIAL_SCALE_SHARE:
                continue
            k = (kx + ky) / 2
            fit = _compare(lines, [p * k for p in vis], [p @ m.T * k for p in proj.hidden], [p @ m.T * k for p in proj.smooth], None)
            if best is None or fit.score > best[0]:
                best = (fit.score, fit, d.tolist(), k)
    if best is None:
        return {"view": view["id"], "role": "isometric", "checked": False, "why": "the solid seen from no isometric direction has the view's proportions"}
    _, fit, d, k = best
    return {"view": view["id"], "role": "isometric", "checked": True, "toward": [round(x, 6) for x in d], "scale": round(k, 6),
            "sheetLines": fit.sheet_lines, "explained": fit.explained, "unexplained": fit.unexplained,
            "modelEdges": fit.model_edges, "drawn": fit.drawn, "undrawn": fit.undrawn, "notEdges": lines.not_edges}


# Bounded (a mass has at most 9 digits each side of its point): sheet text comes from an untrusted PDF.
_MASS_VALUE = re.compile(r"(?<![\w.])(\d{1,9}(?:[.,]\d{1,9})?)[ \t]{0,3}(kg|gms?|grams?|g)\b", re.IGNORECASE)


def printed_mass(sheet: dict[str, Any]) -> Optional[float]:
    """The part's mass in grams as the title block prints it ("MASS: 4.4329 g", or a value beside a MASS or WEIGHT
    label), or None when it prints none or more than one."""
    tokens = sheet.get("tokens", [])
    labels = [t for t in tokens if re.search(r"\b(MASS|WEIGHT|WT)\b", t.get("text", ""), re.IGNORECASE)]
    found: list[float] = []
    for label in labels:
        lx, ly = (label["box"][0] + label["box"][2]) / 2, (label["box"][1] + label["box"][3]) / 2
        near = [label] + sorted((t for t in tokens if t is not label), key=lambda t: math.hypot((t["box"][0] + t["box"][2]) / 2 - lx, (t["box"][1] + t["box"][3]) / 2 - ly))[:3]
        for t in near:
            m = _MASS_VALUE.search(t.get("text", ""))
            if m and (t is label or math.hypot((t["box"][0] + t["box"][2]) / 2 - lx, (t["box"][1] + t["box"][3]) / 2 - ly) <= 80.0):
                value = float(m.group(1).replace(",", "."))
                found.append(value * 1000.0 if m.group(2).lower() == "kg" else value)
                break
    values = sorted(set(round(v, 9) for v in found))
    return values[0] if len(values) == 1 else None


def _mass_check(sheet: dict[str, Any], volume_mm3: float, density_g_cm3: Optional[float]) -> dict[str, Any]:
    printed = printed_mass(sheet)
    if printed is None:
        return {"printed": None, "checked": False, "why": "the sheet prints no mass"}
    if not density_g_cm3:
        return {"printed": printed, "checked": False, "why": "no density was given for the part's material"}
    solid = volume_mm3 * density_g_cm3 / 1000.0
    ok = abs(solid - printed) <= MASS_SHARE * printed
    return {"printed": printed, "checked": True, "density": density_g_cm3, "solid": round(solid, 6), "ok": ok}


# ---------------------------------------------------------------------------------------------------------------------
# The verdict
# ---------------------------------------------------------------------------------------------------------------------

@dataclass
class Verdict:
    status: str                                   # verified | needs_review
    reason: str
    solid: dict[str, Any]
    projection: Optional[str]
    views: list[dict[str, Any]]
    sizes: list[dict[str, Any]]
    mismatches: list[str]
    mass: dict[str, Any] = field(default_factory=dict)
    units: dict[str, Any] = field(default_factory=dict)
    version: str = VERIFY_VERSION

    def as_dict(self) -> dict[str, Any]:
        return {"version": self.version, "status": self.status, "reason": self.reason, "solid": self.solid,
                "projection": self.projection, "views": self.views, "sizes": self.sizes, "mass": self.mass,
                "units": self.units, "mismatches": self.mismatches}


def verify(shape: Any, sheet: dict[str, Any], interpretation: dict[str, Any],
           evidence: Optional[list[dict[str, Any]]] = None, density_g_cm3: Optional[float] = None) -> Verdict:
    """The solid measured against the sheet. `evidence` is the builder's list of solved coordinates, each with
    `fromScale`: any coordinate placed by the drawing's scale keeps the solid at review. `density_g_cm3` is the part
    material's density: with it, a mass printed on the sheet must be the solid's.

    It fails closed: a check that cannot run leaves the solid at review, never verified."""
    try:
        return _verify(shape, sheet, interpretation, evidence, density_g_cm3)
    except Exception:  # noqa: BLE001 - any failure of a check is a solid not verified, never an error to the caller
        logger.warning("drawing3d: the solid could not be checked against the sheet", exc_info=True)
        why = "the solid could not be checked against the sheet"
        try:
            units = _unit_check(sheet, [])[0]
        except Exception:  # noqa: BLE001 - a sheet that cannot even be asked its unit has none that is confirmed
            units = {}
        return Verdict("needs_review", why, {}, None, [], [], [why], units=units)


def _verify(shape: Any, sheet: dict[str, Any], interpretation: dict[str, Any],
            evidence: Optional[list[dict[str, Any]]], density_g_cm3: Optional[float]) -> Verdict:
    from shared.built_solid import measure

    mismatches: list[str] = []
    solid = measure(shape)
    if not solid.get("valid") or solid.get("solids") != 1:
        mismatches.append(f"the solid is not one valid solid ({solid.get('solids')} solids, valid: {solid.get('valid')})")
        return Verdict("needs_review", mismatches[0], solid, None, [], [], mismatches, units=_unit_check(sheet, [])[0])
    scaled = [c for c in (evidence or []) if c.get("fromScale")]
    if scaled:
        mismatches.append(f"{len(scaled)} of the solid's coordinates are placed by the drawing's scale, not by a printed dimension")

    roles = {v.get("view"): v.get("role") for v in interpretation.get("views", [])}
    views = [v for v in sheet.get("views", []) if v.get("scale", {}).get("mmPerPt")]
    checkable = [v for v in views if roles.get(v["id"]) in ORTHOGRAPHIC]
    view_rows: list[dict[str, Any]] = []
    for v in sheet.get("views", []):
        role = roles.get(v["id"])
        if role in SKIPPED or role in PICTORIAL or role == SECTION:
            continue
        if role not in ORTHOGRAPHIC:
            mismatches.append(f"the {role or 'unnamed'} view {v['id']} is not checked against the solid")
            view_rows.append({"view": v["id"], "role": role, "checked": False, "why": "not an orthographic view"})
        elif not v.get("scale", {}).get("mmPerPt"):
            mismatches.append(f"the view {v['id']} has no scale: not checked")
            view_rows.append({"view": v["id"], "role": role, "checked": False, "why": "no scale"})
    if not checkable:
        mismatches.append("no orthographic view of the sheet to check the solid against")
        return Verdict("needs_review", mismatches[0], solid, None, view_rows, [], mismatches, units=_unit_check(sheet, [])[0])

    laid, projection, fit_rows = _lay_views(shape, sheet, checkable, interpretation)
    view_rows += fit_rows
    for row in fit_rows:
        if not row["checked"]:
            mismatches.append(f"the {row['role']} view {row['view']} is not in line with the others: not checked")
        elif row["unexplained"] or row["undrawn"]:
            parts = []
            if row["unexplained"]:
                parts.append(f"{len(row['unexplained'])} of its {row['sheetLines']} lines are not on the solid")
            if row["undrawn"]:
                parts.append(f"{len(row['undrawn'])} of the solid's {row['modelEdges']} edges seen from there are not drawn")
            mismatches.append(f"the {row['role']} view {row['view']}: " + "; ".join(parts))
    cuts = _sections(shape, sheet, interpretation, laid)
    view_rows += [row for row, _ in cuts]
    for row, lay in cuts:
        if lay is not None:
            laid[row["view"]] = lay
        if not row["checked"]:
            mismatches.append(f"the section view {row['view']}: {row['why']}")
        elif row["unexplained"] or row["undrawn"]:
            parts = []
            if row["unexplained"]:
                parts.append(f"{len(row['unexplained'])} of its {row['sheetLines']} lines are not on the cut solid")
            if row["undrawn"]:
                parts.append(f"{len(row['undrawn'])} of the cut solid's {row['modelEdges']} edges seen from there are not drawn")
            mismatches.append(f"the section view {row['view']}: " + "; ".join(parts))
    looked = {row["cut"]["line"] for row, _ in cuts if row.get("cut")}
    for c in sheet.get("sections") or []:
        if c["id"] not in looked:
            name = f"{c['letter']}-{c['letter']}"
            if _section_picture(sheet, c["letter"]) is not None:
                mismatches.append(f"the sheet cuts the view {c['view']} at {name}, and its section view is drawn as a picture, "
                                  "not as lines: it cannot be checked")
            else:
                mismatches.append(f"the sheet cuts the view {c['view']} at {name}, and no section view of it is checked")
    for v in sheet.get("views", []):
        if roles.get(v["id"]) in PICTORIAL and v.get("scale", {}).get("mmPerPt"):
            # Sampled for this view's own tolerance (half of it again: its scale is fitted, and may be larger).
            row = _pictorial(shape, sheet, v, 0.5 * SAMPLE_SHARE * LINE_TOL_PT * v["scale"]["mmPerPt"])
            view_rows.append(row)
            if not row["checked"]:
                mismatches.append(f"the isometric view {v['id']}: {row['why']}")
            elif row["unexplained"] or row["undrawn"]:
                parts = []
                if row["unexplained"]:
                    parts.append(f"{len(row['unexplained'])} of its {row['sheetLines']} lines are not on the solid")
                if row["undrawn"]:
                    parts.append(f"{len(row['undrawn'])} of the solid's {row['modelEdges']} edges seen from there are not drawn")
                mismatches.append(f"the isometric view {v['id']}: " + "; ".join(parts))
    mass = _mass_check(sheet, solid.get("volume_mm3", 0.0), density_g_cm3)
    if mass.get("checked") and not mass["ok"]:
        mismatches.append(f"the sheet prints a mass of {mass['printed']:g} g; the solid in this material weighs {mass['solid']:.4g} g")
    checked_views = sum(1 for r in fit_rows if r["checked"]) + sum(1 for r, _ in cuts if r["checked"])
    form = (interpretation.get("form") or {}).get("kind")
    if checked_views < 2 and not (form == "revolve" and checked_views == 1 and _turned_about_one_axis(shape)):
        mismatches.append("fewer than two views of the sheet check the solid: its depth is not confirmed")

    threads = any(t.get("kind") == "thread" for t in sheet.get("tokens", []))
    sizes = _check_sizes(sheet, interpretation, laid, _bores(shape) if threads else [])
    for s in sizes:
        if not s["ok"]:
            mismatches.append(f"{s['text']} ({s['token']}): " + (s["why"] or f"measures {s['measured']:.6g} on the solid, printed {s['printed']:g}"))
    units, unit_mismatches = _unit_check(sheet, sizes)
    # The unit is said first: a solid in the wrong unit is wrong in every size, whatever else agrees.
    mismatches[:0] = unit_mismatches
    status = "verified" if not mismatches else "needs_review"
    reason = (f"every line of {checked_views} views and all {len(sizes)} printed sizes check out on the solid"
              if status == "verified" else mismatches[0])
    return Verdict(status, reason, solid, projection, view_rows, sizes, mismatches, mass, units)


def _unit_check(sheet: dict[str, Any], sizes: list[dict[str, Any]]) -> tuple[dict[str, Any], list[str]]:
    """The solid's unit, checked two ways that share nothing with how the builder sized it.

    The record: the sheet's own unit record must be one that can be trusted (units.py); a sheet read without one, or
    one whose unit is inferred, unknown, in conflict or mixed, keeps the solid at review. The notes are read again
    here: a note that states another unit than the record does is a record that is not the sheet's.

    The paper: every size that measures on the solid, against its arrow span at the title block's scale. A solid 25.4
    times off the paper was built in the wrong unit whatever the record says."""
    from drawing3d.units import declared_units, paper_check, record_of, trusted

    if not isinstance(sheet, dict):
        sheet = {}
    record = record_of(sheet)
    mismatches: list[str] = []
    if not trusted(record):
        mismatches.append(record["why"])
    tokens = {t["id"]: t for t in sheet.get("tokens", []) if isinstance(t, dict) and "id" in t}
    noted = sorted({d["unit"] for d in declared_units((t["id"], t.get("text", ""), tuple(t.get("box", (0, 0, 0, 0)))) for t in tokens.values())
                    if not d.get("secondary")})
    if record.get("unit") and noted and noted != [record["unit"]]:
        mismatches.append(f"the sheet's notes state {' and '.join(noted)}, and its unit record says {record['unit']}")
    inch = [t["id"] for t in tokens.values() if isinstance(t.get("printed"), dict)]
    if inch and not (record.get("unit") == "inch" and record.get("converted")):
        mismatches.append(f"{len(inch)} sizes of the sheet are converted from inches, and its unit record does not say so")

    title = (sheet.get("scale") or {}).get("mmPerPt")
    spans = {d["token"]: d["span"] for d in sheet.get("dimensions", []) if d.get("span")}
    for leader in sheet.get("leaders", []):
        token = tokens.get(leader.get("token"))
        if token and leader.get("mmPerPt") and token.get("value") and leader["token"] not in spans:
            spans[leader["token"]] = token["value"] / leader["mmPerPt"]
    paper = paper_check([(s["measured"], spans[s["token"]]) for s in sizes
                         if s.get("ok") and isinstance(s.get("measured"), (int, float)) and s["token"] in spans], title)
    if paper["result"] == "unit_off":
        mismatches.append(f"{paper['unitOff']} of {paper['sizes']} sizes of the solid are 25.4 times off what the sheet's scale "
                          f"{(sheet.get('scale') or {}).get('text', '')} draws: the solid is not in the drawing's unit")
    out = {"unit": record.get("unit"), "status": record.get("status"), "converted": bool(record.get("converted")),
           "mmPerUnit": record.get("mmPerUnit"), "declared": record.get("declared", []), "why": record.get("why"),
           "paper": paper, "ok": not mismatches}
    return out, mismatches


def _role_frame(front: Frame, role: str) -> Frame:
    """The frame of a view named by its role, from the front view's frame (each view looks at the side it is named
    for; right and up as a drawing shows them)."""
    r, u, d = front.r, front.u, front.d
    return {"front": front, "rear": Frame(_neg(r), u), "top": Frame(r, _neg(d)), "bottom": Frame(r, d),
            "right": Frame(_neg(d), u), "left": Frame(d, u)}[role]


def _lay_views(shape: Any, sheet: dict[str, Any], checkable: list[dict[str, Any]], interpretation: dict[str, Any]):
    """Each orthographic view laid on the solid.

    A CAD drawing may place a labelled view anywhere, so a view's direction is not read from its place alone: each view
    has at most three candidates, the side its role names (relative to the front) and the side its place gives in
    first and in third angle beside a view in line with it, and the one whose projection fits its lines is taken. The
    front's own frame is the turn of the solid that fits the whole sheet best. A candidate is a direction only; the
    lines decide, and every line must still be on the solid."""
    from OCC.Core.Bnd import Bnd_Box
    from OCC.Core.BRepBndLib import brepbndlib

    box = Bnd_Box()
    brepbndlib.Add(shape, box)
    x0, y0, z0, x1, y1, z1 = box.Get()
    size = max(x1 - x0, y1 - y0, z1 - z0)
    roles = {r.get("view"): r.get("role") for r in interpretation.get("views", [])}
    form_view = (interpretation.get("form") or {}).get("view")
    start = next((v for v in checkable if v["id"] == form_view), max(checkable, key=lambda v: (v["box"][2] - v["box"][0]) * (v["box"][3] - v["box"][1])))
    by_id = {v["id"]: v for v in checkable}
    smallest_mm = min(v["scale"]["mmPerPt"] for v in checkable)
    step_mm = max(SAMPLE_SHARE * LINE_TOL_PT * smallest_mm, size / 4000.0)

    projections: dict[Vec, tuple[_Projection, Frame]] = {}

    def seen(frame: Frame) -> tuple[_Projection, Frame]:
        if frame.d not in projections:
            ref = next(f for f in FRAMES if f.d == frame.d)
            projections[frame.d] = (_project(shape, frame.d, ref.r, step_mm), ref)
        return projections[frame.d]

    lines = {v["id"]: _view_lines(sheet, v, SAMPLE_SHARE * LINE_TOL_PT) for v in checkable}
    stated = sheet.get("projection") if sheet.get("projection") in ("first", "third") else None
    angles = [stated] if stated else ["third", "first"]
    cache: dict[tuple[str, Frame], _Fit] = {}

    def fit(vid: str, frame: Frame) -> _Fit:
        if (vid, frame) not in cache:
            proj, ref = seen(frame)
            cache[(vid, frame)] = _fit(lines[vid], proj, ref, frame)
        return cache[(vid, frame)]

    def candidates(front: Frame, placed: dict[str, Frame], v: dict[str, Any]) -> list[tuple[Frame, str]]:
        out = [(_role_frame(front, roles[v["id"]]), "role")]
        for base_id, base_frame in placed.items():
            w = _where(v, by_id[base_id])
            if w is not None:
                out += [(base_frame.beside(w[0], a), f"{a} angle beside {base_id}") for a in angles]
        seen_frames: set[Frame] = set()
        return [(f, why) for f, why in out if not (f in seen_frames or seen_frames.add(f))]

    # The front frame: every turn of the solid, kept when the start view fits it about as well as it fits any.
    start_role = roles[start["id"]]
    start_fits = []
    for front in FRAMES:
        frame = _role_frame(front, start_role)
        start_fits.append((fit(start["id"], frame).score, front))
    top = max(score for score, _ in start_fits)
    best: Optional[tuple[float, dict[str, tuple[_Fit, str]]]] = None
    for score, front in start_fits:
        if score < top - 0.05:
            continue
        chosen: dict[str, tuple[_Fit, str]] = {start["id"]: (fit(start["id"], _role_frame(front, start_role)), "role")}
        placed = {start["id"]: chosen[start["id"]][0].frame}
        # Views in line with one already placed first (nearest the start), then the rest by role alone.
        order = [vid for vid in _layout(checkable, start["id"]) if vid != start["id"]]
        order += [v["id"] for v in checkable if v["id"] not in order and v["id"] != start["id"]]
        for vid in order:
            options = [(fit(vid, f), why) for f, why in candidates(front, placed, by_id[vid])]
            pick = max(options, key=lambda o: o[0].score)
            chosen[vid] = pick
            placed[vid] = pick[0].frame
        total = sum(f.score for f, _ in chosen.values())
        if best is None or total > best[0] + 1e-9:
            best = (total, chosen)
    assert best is not None
    _, chosen = best
    laid = {}
    rows = []
    for v in checkable:
        f, why = chosen[v["id"]]
        proj, ref = seen(f.frame)
        laid[v["id"]] = _laid(v, proj, ref, f)
        rows.append({"view": v["id"], "role": roles.get(v["id"]), "checked": True, "direction": why,
                     "frame": {"right": list(f.frame.r), "up": list(f.frame.u), "toward": list(f.frame.d)},
                     "sheetLines": f.sheet_lines, "explained": f.explained, "unexplained": f.unexplained,
                     "offPt": _offsets(f, lines[v["id"]]), "modelEdges": f.model_edges, "drawn": f.drawn,
                     "undrawn": f.undrawn, "notEdges": lines[v["id"]].not_edges, "conventions": f.conventions})
    angle_used = next((why.split()[0] for f, why in chosen.values() if why != "role"), None)
    return laid, (stated or angle_used), rows


def _section_letter(text: str) -> Optional[str]:
    m = _SECTION_NAME.search(text.upper())
    return m.group(1) if m and m.group(1) == m.group(2) else None


# A view's label is written under it: its top at most this many label heights below the view.
LABEL_REACH = 4.0


def _section_picture(sheet: dict[str, Any], letter: str) -> Optional[list[float]]:
    """The picture a section is drawn as, when it has no lines: an image right above the label that names it ("SECTION
    A-A") with no view of the sheet's lines in it. Nothing in a picture is read (no geometry from an image)."""
    for t in sheet.get("tokens", []):
        if "SECTION" not in t.get("text", "").upper() or _section_letter(t.get("text", "")) != letter:
            continue
        x0, y0, x1, y1 = t["box"]
        middle, height = (x0 + x1) / 2.0, y1 - y0
        for box in sheet.get("pictures") or []:
            if not (box[0] <= middle <= box[2] and y0 - LABEL_REACH * height <= box[3] <= y0 + height):
                continue
            if any(box[0] <= (v["box"][0] + v["box"][2]) / 2.0 <= box[2] and box[1] <= (v["box"][1] + v["box"][3]) / 2.0 <= box[3]
                   for v in sheet.get("views", [])):
                continue
            return box
    return None


def _cut(shape: Any, point: np.ndarray, sight: Vec, size: float) -> Any:
    """The part of the solid beyond a plane: what a section seen along `sight` through `point` shows."""
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Common
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox
    from OCC.Core.gp import gp_Ax2, gp_Dir, gp_Pnt

    n = np.array(sight, dtype=float)
    x = np.array(next(a for a in AXES if _dot(a, sight) == 0), dtype=float)
    y = np.cross(n, x)
    big = 4.0 * size
    corner = point - big * x - big * y
    half = BRepPrimAPI_MakeBox(gp_Ax2(gp_Pnt(*corner), gp_Dir(*n), gp_Dir(*x)), 2 * big, 2 * big, big).Shape()
    common = BRepAlgoAPI_Common(shape, half)
    common.Build()
    if not common.IsDone():
        raise RuntimeError("the solid could not be cut")
    return common.Shape()


def _sections(shape: Any, sheet: dict[str, Any], interpretation: dict[str, Any],
              laid: dict[str, _Laid]) -> list[tuple[dict[str, Any], Optional[_Laid]]]:
    """Each section view against the solid cut where the sheet's cutting line runs: the line is found on the sheet
    (sheet.py `sections`: its two arrowheads give the direction of sight, its letters name it), laid on the view it
    cuts, which gives the plane on the solid; the part beyond the plane is projected along the arrows and must explain
    every line of the section view and draw every sharp edge it shows, as an orthographic view does. The plane is moved
    onto a hole's axis or the solid's middle when the line is drawn there (within a line's width): a section is drawn
    through a feature, and a bore cut off its axis would measure narrower. The section view may be drawn turned on
    the sheet: of the four frames that look along the arrows, its lines pick one."""
    from OCC.Core.Bnd import Bnd_Box
    from OCC.Core.BRepBndLib import brepbndlib

    tokens = {t["id"]: t for t in sheet.get("tokens", [])}
    lines_on_sheet = sheet.get("sections") or []
    views = {v["id"]: v for v in sheet.get("views", [])}
    out: list[tuple[dict[str, Any], Optional[_Laid]]] = []
    box = Bnd_Box()
    brepbndlib.Add(shape, box)
    x0, y0, z0, x1, y1, z1 = box.Get()
    size = max(x1 - x0, y1 - y0, z1 - z0)
    for entry in interpretation.get("views", []):
        if entry.get("role") != SECTION or entry.get("view") not in views:
            continue
        v = views[entry["view"]]
        row: dict[str, Any] = {"view": v["id"], "role": SECTION, "checked": False}

        def skip(why: str) -> None:
            row["why"] = why
            out.append((row, None))

        if not v.get("scale", {}).get("mmPerPt"):
            skip("no scale")
            continue
        label = tokens.get(entry.get("labelToken") or "")
        letter = _section_letter(label.get("text", "")) if label else None
        if letter is not None:
            matching = [c for c in lines_on_sheet if c["letter"] == letter]
        else:
            matching = [c for c in lines_on_sheet if c["view"] == entry.get("sectionOf")]
        if len(matching) != 1:
            skip(f"{'no' if not matching else 'more than one'} cutting line on the sheet for it")
            continue
        line = matching[0]
        if entry.get("sectionOf") and entry["sectionOf"] != line["view"]:
            skip(f"its cutting line {letter}-{letter} is drawn in the view {line['view']}, not in {entry['sectionOf']}")
            continue
        parent = laid.get(line["view"])
        if parent is None:
            skip(f"the view {line['view']} its cutting line is drawn in is not checked against the solid")
            continue
        frame = parent.fit.frame
        assert frame is not None
        r, u = np.array(frame.r, dtype=float), np.array(frame.u, dtype=float)
        sx, sy = line["sight"]
        sight_mm = sx * r - sy * u
        axis = next((a for a in AXES if float(np.dot(a, sight_mm)) >= SECTION_AXIS), None)
        if axis is None:
            skip("its cutting line is at an angle to the solid's axes: not checked")
            continue
        # Where the cut is, across the line, in the parent view's own (right, up) frame.
        mid = parent.sheet_to_view((line["x0"] + line["x1"]) / 2.0, (line["y0"] + line["y1"]) / 2.0)
        point = mid[0] * r + mid[1] * u
        k = 0 if abs(float(np.dot(r, axis))) > 0.5 else 1
        drawn_at = float(mid[k])
        tol = LINE_TOL_PT * parent.mm
        lows = [float(np.min(p[:, k])) for p in parent.edges if len(p)]
        highs = [float(np.max(p[:, k])) for p in parent.edges if len(p)]
        snaps = [float(c[k]) for c, _, _ in parent.circles] + ([(min(lows) + max(highs)) / 2.0] if lows else [])
        near = [c for c in snaps if abs(c - drawn_at) <= tol]
        at = min(near, key=lambda c: abs(c - drawn_at)) if near else drawn_at
        along_view = r if k == 0 else u
        point = point + (at - drawn_at) * along_view
        try:
            piece = _cut(shape, point, axis, size)
        except RuntimeError as exc:
            skip(str(exc))
            continue
        toward = _neg(axis)
        lines = _view_lines(sheet, v, SAMPLE_SHARE * LINE_TOL_PT)
        step_mm = max(SAMPLE_SHARE * LINE_TOL_PT * v["scale"]["mmPerPt"], size / 4000.0)
        ref = next(f for f in FRAMES if f.d == toward)
        proj = _project(piece, toward, ref.r, step_mm)
        best: Optional[_Fit] = None
        for f in FRAMES:
            if f.d != toward:
                continue
            fit = _fit(lines, proj, ref, f)
            if best is None or fit.score > best.score:
                best = fit
        assert best is not None
        row.update(checked=True, cut={"line": line["id"], "letter": line["letter"], "of": line["view"],
                                      "toward": list(toward), "at": round(at, 6), "drawnAt": round(drawn_at, 6),
                                      "onFeature": bool(near)},
                   frame={"right": list(best.frame.r), "up": list(best.frame.u), "toward": list(best.frame.d)},
                   sheetLines=best.sheet_lines, explained=best.explained, unexplained=best.unexplained,
                   offPt=_offsets(best, lines), modelEdges=best.model_edges, drawn=best.drawn, undrawn=best.undrawn,
                   notEdges=lines.not_edges, conventions=best.conventions)
        out.append((row, _laid(v, proj, ref, best)))
    return out


def _turned_about_one_axis(shape: Any) -> bool:
    """Whether every face of the solid is a plane square to one axis or a surface turned about it (a turned part needs
    no second view to confirm its depth)."""
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface
    from OCC.Core.GeomAbs import GeomAbs_Cone, GeomAbs_Cylinder, GeomAbs_Plane, GeomAbs_Sphere, GeomAbs_Torus
    from OCC.Core.TopAbs import TopAbs_FACE
    from OCC.Core.TopExp import TopExp_Explorer
    from OCC.Core.TopoDS import topods

    axis = None
    planes = []
    explorer = TopExp_Explorer(shape, TopAbs_FACE)
    while explorer.More():
        s = BRepAdaptor_Surface(topods.Face(explorer.Current()))
        explorer.Next()
        kind = s.GetType()
        if kind == GeomAbs_Plane:
            n = s.Plane().Axis().Direction()
            planes.append((n.X(), n.Y(), n.Z()))
            continue
        getter = {GeomAbs_Cylinder: lambda: s.Cylinder().Axis(), GeomAbs_Cone: lambda: s.Cone().Axis(),
                  GeomAbs_Torus: lambda: s.Torus().Axis(), GeomAbs_Sphere: None}.get(kind, "other")
        if getter == "other":
            return False
        if getter is None:
            continue
        ax = getter()
        here = (ax.Location(), ax.Direction())
        if axis is None:
            axis = here
            continue
        loc, d = axis
        if abs(abs(d.Dot(here[1])) - 1.0) > 1e-9:
            return False
        v = here[0].XYZ().Subtracted(loc.XYZ())
        if v.Crossed(d.XYZ()).Modulus() > 1e-6:
            return False
    if axis is None:
        return False
    d = axis[1]
    return all(abs(abs(n[0] * d.X() + n[1] * d.Y() + n[2] * d.Z()) - 1.0) <= 1e-9 for n in planes)


def _view_at(sheet: dict[str, Any], leader: dict[str, Any]) -> Optional[str]:
    """The view whose box holds a leader's arrow tip (its pen's width to spare), when its target names none."""
    for v in sheet.get("views", []):
        x0, y0, x1, y1 = v["box"]
        if x0 - LINE_TOL_PT <= leader["x"] <= x1 + LINE_TOL_PT and y0 - LINE_TOL_PT <= leader["y"] <= y1 + LINE_TOL_PT:
            return v["id"]
    return None


def _check_sizes(sheet: dict[str, Any], interpretation: dict[str, Any], laid: dict[str, _Laid],
                 bores: list[_Bore]) -> list[dict[str, Any]]:
    """Every printed size of the part: each dimension and leader's token, and every size the interpretation names."""
    tokens = {t["id"]: t for t in sheet.get("tokens", [])}
    segments = {s["id"]: s for s in sheet.get("segments", [])}
    out: list[dict[str, Any]] = []
    done: set[str] = set()

    def row(token: dict[str, Any], view: Optional[str], measured: Optional[float], why: str) -> None:
        printed = token.get("value")
        ok = measured is not None and printed is not None and abs(measured - printed) <= EXACT_MM and not why
        out.append({"token": token["id"], "text": token.get("text", ""), "view": view, "printed": printed,
                    "measured": None if measured is None else round(measured, 6), "ok": ok,
                    "why": why if why else ("" if ok else "")})

    for d in sheet.get("dimensions", []):
        t = tokens.get(d["token"])
        if t is None or not _sizes_part(t):
            continue
        done.add(t["id"])
        if t["kind"] not in ("linear", "diameter"):
            row(t, d.get("view"), None, f"a {t['kind']} is not measured yet")
            continue
        here = laid.get(d.get("view") or "")
        if here is None:
            row(t, d.get("view"), None, "its view is not checked against the solid")
            continue
        measured, why = _measure_linear(here, d, t["value"])
        if why and t["kind"] == "diameter":
            # A diameter drawn across a circle at an angle: the circle whose middle the arrows straddle.
            mid = {"cx": (d["x0"] + d["x1"]) / 2, "cy": (d["y0"] + d["y1"]) / 2, "r": math.hypot(d["x1"] - d["x0"], d["y1"] - d["y0"]) / 2}
            found = _circles_at(here, mid)
            if found and len({round(r, 9) for _, r, _ in found}) == 1:
                measured, why = 2 * found[0][1], ""
        row(t, d.get("view"), measured, why)
    for leader in sheet.get("leaders", []):
        t = tokens.get(leader.get("token") or "")
        if t is None or not _sizes_part(t) or t["id"] in done:
            continue
        done.add(t["id"])
        target = segments.get(leader.get("target") or "")
        view = target.get("view") if target else _view_at(sheet, leader)
        if t["kind"] == "thread":
            call = _thread_call(t.get("text", ""))
            here = laid.get(view or "")
            if call is None:
                row(t, view, None, "a thread with no pitch printed is not measured")
            elif here is None:
                row(t, view, None, "its view is not checked against the solid")
            else:
                measured, why = _check_thread(here, bores, leader, call, t.get("count") or 1)
                out.append({"token": t["id"], "text": t.get("text", ""), "view": view, "printed": t.get("thread"),
                            "measured": None if measured is None else round(measured, 6), "ok": not why, "why": why})
            continue
        if t["kind"] not in ("diameter", "radius"):
            row(t, view, None, f"a {t['kind']} is not measured yet")
            continue
        here = laid.get(view or "")
        if here is None:
            row(t, view, None, "its view is not checked against the solid")
            continue
        measured, why = _check_leader(here, leader, t, segments)
        row(t, view, measured, why)
        if not why and t["kind"] == "diameter" and (t.get("count") or 1) > 1:
            holes = _count_holes(here, t["value"])
            if holes != t["count"]:
                out[-1].update(ok=False, why=f"{t['count']} holes printed, {holes} of that diameter on the solid seen in {view}")
        if not why and t["kind"] == "radius" and "TYP" in t.get("text", "").upper() and target is not None:
            # A typical radius: every arc drawn at that radius in the view must be that radius on the solid.
            for s in segments.values():
                if s.get("view") == view and s["kind"] == "arc" and s.get("style") == "visible" and abs(s["r"] - target["r"]) * here.mm <= LINE_TOL_PT * here.mm:
                    found = _circles_at(here, s)
                    if not found or any(abs(r - t["value"]) > EXACT_MM for _, r, _ in found):
                        out[-1].update(ok=False, why=f"an arc {s['id']} drawn at this typical radius is not R{t['value']:g} on the solid")
                        break
    named = set((interpretation.get("form") or {}).get("sizeTokens", []))
    for f in interpretation.get("features", []):
        named |= set(f.get("sizeTokens", [])) | set(f.get("placeTokens", []))
    for tid in sorted(named - done):
        t = tokens.get(tid)
        if t is None or not _sizes_part(t) or t.get("inTable"):
            continue
        done.add(tid)
        row(t, None, None, "printed but not tied to any line of the sheet: not measured")
    return out
