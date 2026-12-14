"""Stage 1 of the drawing-to-solid reconstruction: what one sheet of a vector PDF drawing holds, as numbered pieces.

Nothing is interpreted and nothing is guessed here. The sheet's own strokes become lines, arcs and circles, its text
becomes tokens, and every piece gets an id (`s12`, `t7`, `v2`, `d3`) that the later stages point at: the AI names the
views and the features by id and never writes a size, the solver takes each size from a token's printed value, and the
verifier lays the built solid's edges over these very segments.

What is read, in sheet coordinates (PDF points on the page as it is shown, origin top left, y down):

  segments    lines, arcs and circles. A CAD program writes a circle as Béziers or as many short chords: both are
              flattened to chords and a circle is fitted to each run of chords that bends evenly and no chord of
              which spans more than a corner may turn (a chamfered corner is three lines). A segment's style is
              `visible` (the thick pen), `thin` (dimension, extension and leader lines), `hidden` (dashed), `centre`
              (chain) or `phantom` (chain with two short dashes), from its dash pattern and from the sheet's own two
              pen widths. Dashes that the program wrote out as separate short strokes are joined back into one line.
  frame       the border, the title block and every table joined to it: found as the strokes that touch the border,
              so the part's views are whatever does not.
  views       clusters of visible segments (a hole inside an outline belongs to it).
  tokens      each line of text with its box, and what it reads as: a length, a diameter, a radius, an angle, a thread,
              or a geometric tolerance (a value in a feature control frame's cell, which sizes nothing). Every length
              `value` is in millimetres; a number printed in inches keeps it as `printed` (units.py).
  units       what unit the drawing's numbers are printed in, what on the sheet says so (a note, or the title block's
              scale against the dimensions), and whether that can be trusted. The one record every later stage reads.
  dimensions  a token joined to the two arrowheads of its dimension line: the span between the tips is what the token
              measures on the sheet. Printed value over span is the scale that dimension implies.
  leaders     a token joined to the single arrowhead of its leader, and the segment the arrowhead touches.
  pictures    the boxes of images placed on the page (a shaded view, a logo): nothing in a picture is read, and a
              view drawn only as a picture has no lines to check.
  sections    a cutting-plane line: two arrowheads that point the same way at the ends of one straight line drawn
              right across a view, the same letter beside each. The view it cuts, where, and the direction of sight
              (the arrows' way): what the verifier cuts the solid with for the section view of that letter.
  scale       millimetres per point for each view: the title block's stated scale when the view's dimensions agree
              with it, their median when they do not. A dimension that disagrees is flagged, never dropped.

`not_vector`: the page has no text or no strokes (a scan, or text turned into outlines). There is nothing to point at.
"""
from __future__ import annotations

import ctypes
import math
import re
from dataclasses import dataclass, field
from typing import Any, Callable, Iterable, Optional

import numpy as np
import pypdfium2 as pdfium
import pypdfium2.raw as pdfium_c

from drawing3d import units as unit_contract
from shared.pdf_text import PDFIUM_LOCK, TextLine, blocks_of, page_as_shown, page_lines, shown_frame

# The ids (s, t, v, d) are the same for the same PDF on every read: segments are numbered by view and then by place on
# the page, views by place, tokens in the order the page draws its text, dimensions by their token. What the AI
# answered about a sheet is stored by these ids with this version: raise it whenever a change can move an id.
# sheet_v2: a chamfered corner is no longer read as an arc (segment ids after it move; token and view ids do not).
# sheet_v3: the sheet carries its unit (`units`) and every length value is in millimetres (no id moves).
SHEET_VERSION = "sheet_v3"
MM_PER_POINT = 25.4 / 72.0

Point = tuple[float, float]
Box = tuple[float, float, float, float]

# Sheet tolerances, in points (1 pt = 0.35 mm on paper). They say when two drawn things are one thing on the sheet;
# no size of the part comes from them.
_JOIN = 0.75  # two ends this close meet: about one pen width
_ON_CIRCLE = 0.06  # a chord end this far from a fitted circle is not on it (plus _ON_CIRCLE_SHARE of its radius)
_ON_CIRCLE_SHARE = 0.002
_STRAIGHT_DEG = 0.3  # chords that turn less than this are one straight line
_BEND_MAX_DEG = 50.0  # a turn sharper than this is a corner, not a curve
_EVEN_BEND = 0.3  # chords are one arc while their curvature stays within this share of the run's
_BEZIER_CHORDS = 8
_DASH_ON_CIRCLE = 0.15  # written-out dashes are cut from coarser chords than a whole circle is
_DASH_TURN_DEG = 30.0  # from one dash to the next along a dashed circle
_ARC_MIN_CHORDS = 3
_BORDER_SHARE = 0.6  # a border line runs at least this share of the page ...
_BORDER_EDGE_SHARE = 0.15  # ... within this share of the page from its edge
_PEN_SHARE = 0.03  # a pen width counts when it draws at least this share of the sheet's stroke length
_PEN_STEP = 1.2  # the thick pen is at least this many times the thin one
_ARROW_MAX = 20.0  # an arrowhead is a filled triangle no longer than this
_TABLE_MIN = 15.0  # a table is at least this wide and high
_VIEW_MIN = 5.0
_VIEW_GAP = 2.0  # clusters of visible lines closer than this are one view
_CELL = 16.0  # the lookup grid's cell
# More chords than a part drawing holds (the largest readable benchmark sheet holds about 6,000): a guard for the
# engine's memory, not a reading rule.
MAX_CHORDS = 100_000


@dataclass
class Segment:
    kind: str  # line | arc | circle
    width: float
    dash: tuple[float, ...]
    a: Point = (0.0, 0.0)  # line and arc: its ends. An arc runs from `a` to `b` with its angle growing.
    b: Point = (0.0, 0.0)
    centre: Optional[Point] = None
    radius: float = 0.0
    a0: float = 0.0  # degrees, atan2 in the sheet frame (y down)
    a1: float = 0.0
    style: str = ""
    frame: bool = False
    view: Optional[str] = None
    id: str = ""

    @property
    def box(self) -> Box:
        if self.kind == "line":
            return (min(self.a[0], self.b[0]), min(self.a[1], self.b[1]), max(self.a[0], self.b[0]), max(self.a[1], self.b[1]))
        cx, cy = self.centre  # type: ignore[misc]
        if self.kind == "circle":
            return (cx - self.radius, cy - self.radius, cx + self.radius, cy + self.radius)
        xs, ys = [self.a[0], self.b[0]], [self.a[1], self.b[1]]
        for quarter in range(4):  # the arc's own extreme points, where it crosses an axis direction
            if _angle_within(quarter * 90.0, self.a0, self.a1):
                xs.append(cx + self.radius * math.cos(math.radians(quarter * 90.0)))
                ys.append(cy + self.radius * math.sin(math.radians(quarter * 90.0)))
        return (min(xs), min(ys), max(xs), max(ys))

    @property
    def length(self) -> float:
        if self.kind == "line":
            return math.dist(self.a, self.b)
        return self.radius * math.radians(360.0 if self.kind == "circle" else self.a1 - self.a0)


@dataclass
class Arrow:
    tip: Point
    direction: Point  # unit vector from its base to its tip
    length: float
    corners: tuple[Point, Point, Point]


@dataclass
class Token:
    id: str
    text: str
    box: Box
    kind: str  # linear | diameter | radius | angle | depth | thread | geometric | note
    value: Optional[float] = None  # millimetres (or degrees): the printed number, converted when it is in inches
    decimals: int = 0               # of the number as printed
    printed: Optional[float] = None  # the number as printed, when `value` was converted from it
    per_unit: float = 1.0           # millimetres for one of the unit the number is printed in
    count: Optional[int] = None
    thread: Optional[str] = None
    tolerance: Optional[dict[str, Any]] = None
    reference: bool = False
    in_table: bool = False

    @property
    def size(self) -> float:
        """The text's height, whichever way it is turned."""
        w, h = self.box[2] - self.box[0], self.box[3] - self.box[1]
        return min(w, h) if len(self.text) >= 3 else max(w, h)


@dataclass
class _Stroke:
    points: list[Point]
    width: float
    dash: tuple[float, ...]


@dataclass
class _Sheet:
    width: float
    height: float
    segments: list[Segment] = field(default_factory=list)
    arrows: list[Arrow] = field(default_factory=list)
    tables: list[Box] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)


# ---------------------------------------------------------------------------------------------------------------------
# The page's strokes and filled triangles
# ---------------------------------------------------------------------------------------------------------------------

_IDENTITY = (1.0, 0.0, 0.0, 1.0, 0.0, 0.0)
_MAX_FORM_DEPTH = 15


def _matrix_of(obj: Any) -> tuple[float, ...]:
    m = pdfium_c.FS_MATRIX()
    pdfium_c.FPDFPageObj_GetMatrix(obj, m)
    return (m.a, m.b, m.c, m.d, m.e, m.f)


def _then(first: tuple[float, ...], second: tuple[float, ...]) -> tuple[float, ...]:
    """The matrix that applies `first` and then `second`."""
    a, b, c, d, e, f = first
    A, B, C, D, E, F = second
    return (a * A + b * C, a * B + b * D, c * A + d * C, c * B + d * D, e * A + f * C + E, e * B + f * D + F)


def _painted(get_colour: Callable[..., Any], obj: Any) -> bool:
    """Whether the colour shows on white paper: a white or clear stroke is a mask, not a line."""
    r, g, b, alpha = ctypes.c_uint(), ctypes.c_uint(), ctypes.c_uint(), ctypes.c_uint()
    if not get_colour(obj, r, g, b, alpha):
        return True
    return alpha.value > 0 and min(r.value, g.value, b.value) < 250


def _bezier(p0: Point, c1: Point, c2: Point, p3: Point) -> list[Point]:
    out = []
    for i in range(1, _BEZIER_CHORDS + 1):
        t = i / _BEZIER_CHORDS
        u = 1.0 - t
        k0, k1, k2, k3 = u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t
        out.append((k0 * p0[0] + k1 * c1[0] + k2 * c2[0] + k3 * p3[0], k0 * p0[1] + k1 * c1[1] + k2 * c2[1] + k3 * p3[1]))
    return out


def _read_path(obj: Any, matrix: tuple[float, ...], to_shown: Callable[[float, float], Point],
               strokes: list[_Stroke], triangles: list[tuple[Point, Point, Point]]) -> None:
    fill_mode, stroked = ctypes.c_int(), ctypes.c_int()
    if not pdfium_c.FPDFPath_GetDrawMode(obj, fill_mode, stroked):
        return
    a, b, c, d, e, f = matrix
    runs: list[list[Point]] = []
    run: list[Point] = []
    controls: list[Point] = []
    for i in range(pdfium_c.FPDFPath_CountSegments(obj)):
        seg = pdfium_c.FPDFPath_GetPathSegment(obj, i)
        x, y = ctypes.c_float(), ctypes.c_float()
        pdfium_c.FPDFPathSegment_GetPoint(seg, x, y)
        p = to_shown(a * x.value + c * y.value + e, b * x.value + d * y.value + f)
        kind = pdfium_c.FPDFPathSegment_GetType(seg)
        if kind == pdfium_c.FPDF_SEGMENT_MOVETO:
            if run:
                runs.append(run)
            run, controls = [p], []
        elif kind == pdfium_c.FPDF_SEGMENT_LINETO:
            run.append(p)
        elif kind == pdfium_c.FPDF_SEGMENT_BEZIERTO and run:
            controls.append(p)
            if len(controls) == 3:
                run.extend(_bezier(run[-1], *controls))
                controls = []
        if pdfium_c.FPDFPathSegment_GetClose(seg) and run:
            run.append(run[0])
    if run:
        runs.append(run)

    if fill_mode.value and _painted(pdfium_c.FPDFPageObj_GetFillColor, obj):
        for points in runs:
            corners = _distinct(points)
            if len(corners) == 3:
                triangles.append((corners[0], corners[1], corners[2]))
    if stroked.value and _painted(pdfium_c.FPDFPageObj_GetStrokeColor, obj):
        width = ctypes.c_float()
        pdfium_c.FPDFPageObj_GetStrokeWidth(obj, width)
        scale = math.sqrt(abs(a * d - b * c))
        dashes = pdfium_c.FPDFPageObj_GetDashCount(obj)
        dash: tuple[float, ...] = ()
        if dashes > 0:
            values = (ctypes.c_float * dashes)()
            pdfium_c.FPDFPageObj_GetDashArray(obj, values, dashes)
            dash = tuple(round(v * scale, 2) for v in values)
        for points in runs:
            strokes.append(_Stroke(points, round(width.value * scale, 2), dash))


def _distinct(points: list[Point]) -> list[Point]:
    out: list[Point] = []
    for p in points:
        if all(math.dist(p, q) > 1e-3 for q in out):
            out.append(p)
    return out


def _read_page(page: pdfium.PdfPage) -> tuple[list[_Stroke], list[tuple[Point, Point, Point]], list[Box]]:
    to_shown = shown_frame(page)
    strokes: list[_Stroke] = []
    triangles: list[tuple[Point, Point, Point]] = []
    pictures: list[Box] = []

    def walk(count: int, get: Callable[[int], Any], outer: tuple[float, ...], depth: int) -> None:
        for i in range(count):
            obj = get(i)
            kind = pdfium_c.FPDFPageObj_GetType(obj)
            if kind == pdfium_c.FPDF_PAGEOBJ_PATH:
                _read_path(obj, _then(_matrix_of(obj), outer), to_shown, strokes, triangles)
            elif kind == pdfium_c.FPDF_PAGEOBJ_IMAGE:
                corners = [_then(_matrix_of(obj), outer)]
                a, b, c, d, e, f = corners[0]
                # An image is drawn into the unit square its matrix places: its corners on the page.
                shown = [to_shown(a * x + c * y + e, b * x + d * y + f) for x, y in ((0, 0), (1, 0), (0, 1), (1, 1))]
                pictures.append((min(p[0] for p in shown), min(p[1] for p in shown), max(p[0] for p in shown), max(p[1] for p in shown)))
            elif kind == pdfium_c.FPDF_PAGEOBJ_FORM and depth < _MAX_FORM_DEPTH:
                walk(pdfium_c.FPDFFormObj_CountObjects(obj), lambda j, form=obj: pdfium_c.FPDFFormObj_GetObject(form, j),
                     _then(_matrix_of(obj), outer), depth + 1)

    walk(pdfium_c.FPDFPage_CountObjects(page.raw), lambda i: pdfium_c.FPDFPage_GetObject(page.raw, i), _IDENTITY, 0)
    return strokes, triangles, pictures


# ---------------------------------------------------------------------------------------------------------------------
# Chords to lines, arcs and circles
# ---------------------------------------------------------------------------------------------------------------------

def _angle_within(angle: float, a0: float, a1: float) -> bool:
    """Whether `angle` (degrees) lies on the arc that runs from a0 up to a1."""
    return (angle - a0) % 360.0 <= (a1 - a0) + 1e-9


def _fit_circle(points: list[Point]) -> tuple[Point, float, float]:
    """The least-squares circle through the points (Kåsa's algebraic fit): its centre, radius and the worst miss."""
    p = np.asarray(points, dtype=float)
    mean = p.mean(axis=0)
    q = p - mean
    lhs = np.c_[2.0 * q, np.ones(len(q))]
    (cx, cy, c), *_ = np.linalg.lstsq(lhs, (q * q).sum(axis=1), rcond=None)
    radius = math.sqrt(max(c + cx * cx + cy * cy, 0.0))
    miss = float(np.abs(np.hypot(q[:, 0] - cx, q[:, 1] - cy) - radius).max())
    return (float(cx + mean[0]), float(cy + mean[1])), radius, miss


def _turn(u: Point, v: Point) -> float:
    return math.degrees(math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]))


def _arc(points: list[Point], grows: bool, width: float, dash: tuple[float, ...]) -> Optional[Segment]:
    centre, radius, miss = _fit_circle(points)
    if miss > _ON_CIRCLE + _ON_CIRCLE_SHARE * radius:
        return None
    # A curve written as chords turns at each point by about what its chords span; a chord that spans more than a
    # corner may turn is a straight edge, and the run a corner cut by a chamfer (two long edges either side of a short
    # one bend as evenly as an arc does, and their four ends can lie on one circle).
    for p, q in zip(points, points[1:]):
        if math.dist(p, q) > 2.0 * radius * math.sin(math.radians(_BEND_MAX_DEG) / 2.0):
            return None
    first, last = (points[0], points[-1]) if grows else (points[-1], points[0])
    a0 = math.degrees(math.atan2(first[1] - centre[1], first[0] - centre[0]))
    sweep = (math.degrees(math.atan2(last[1] - centre[1], last[0] - centre[0])) - a0) % 360.0
    if math.dist(first, last) <= _JOIN and len(points) > 2 * _ARC_MIN_CHORDS:
        return Segment("circle", width, dash, centre=centre, radius=radius, a0=0.0, a1=360.0)
    return Segment("arc", width, dash, a=first, b=last, centre=centre, radius=radius, a0=a0, a1=a0 + sweep)


def _pieces(stroke: _Stroke) -> list[Segment]:
    """One stroke's chords as lines and arcs: an arc is a run of chords that keeps bending the same way, evenly."""
    points = [stroke.points[0]]
    for p in stroke.points[1:]:
        if math.dist(p, points[-1]) > 1e-3:
            points.append(p)
    n = len(points) - 1
    if n < 1:
        return []
    chord = [(points[i + 1][0] - points[i][0], points[i + 1][1] - points[i][1]) for i in range(n)]
    length = [math.hypot(*v) for v in chord]
    turn = [_turn(chord[i], chord[i + 1]) for i in range(n - 1)]  # at the point between chord i and chord i + 1
    bend = [math.radians(turn[i]) / ((length[i] + length[i + 1]) / 2.0) for i in range(n - 1)]  # curvature there

    out: list[Segment] = []

    def line(i: int) -> None:
        last = out[-1] if out else None
        if last is not None and last.kind == "line" and last.b == points[i] and abs(turn[i - 1]) <= _STRAIGHT_DEG:
            last.b = points[i + 1]
        else:
            out.append(Segment("line", stroke.width, stroke.dash, a=points[i], b=points[i + 1]))

    i = 0
    while i < n:
        j = i  # chords i..j bend one way and evenly
        total = 0.0
        while j < n - 1:
            t = turn[j]
            if not (_STRAIGHT_DEG < abs(t) < _BEND_MAX_DEG) or (j > i and (t > 0) != (turn[i] > 0)):
                break
            mean = total / (j - i) if j > i else bend[j]
            if abs(bend[j] - mean) > _EVEN_BEND * abs(mean):
                break
            total += bend[j]
            j += 1
        arc = _arc(points[i:j + 2], turn[i] > 0, stroke.width, stroke.dash) if j - i + 1 >= _ARC_MIN_CHORDS else None
        if arc is None:
            line(i)
            i += 1
        else:
            out.append(arc)
            i = j + 1
    return out


def _join_arcs(segments: list[Segment]) -> list[Segment]:
    """Arcs of one circle that meet end to end become one arc, or the whole circle (a circle written as four Béziers)."""
    cells: dict[tuple[int, int], list[Segment]] = {}
    out: list[Segment] = []
    for seg in segments:
        if seg.kind != "arc":
            out.append(seg)
            continue
        cx, cy = seg.centre  # type: ignore[misc]
        key = (int(cx // _JOIN), int(cy // _JOIN))
        tol = _ON_CIRCLE + _ON_CIRCLE_SHARE * seg.radius
        joined = True
        while joined:  # a joined arc may now meet a third
            joined = False
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    for other in cells.get((key[0] + dx, key[1] + dy), []):
                        if other.width != seg.width or other.dash != seg.dash or abs(other.radius - seg.radius) > 2 * tol \
                                or math.dist(other.centre, seg.centre) > 2 * tol:  # type: ignore[arg-type]
                            continue
                        both = _arcs_joined(other, seg)
                        if both is not None:
                            cells[(key[0] + dx, key[1] + dy)].remove(other)
                            out.remove(other)
                            seg, joined = both, True
                            break
                    if joined:
                        break
                if joined:
                    break
        if seg.kind == "arc":
            cells.setdefault(key, []).append(seg)
        out.append(seg)
    return out


def _arcs_joined(p: Segment, q: Segment) -> Optional[Segment]:
    for first, second in ((p, q), (q, p)):
        if math.dist(first.b, second.a) <= _JOIN:
            sweep = (first.a1 - first.a0) + (second.a1 - second.a0)
            if sweep >= 360.0 - 1.0 or (sweep > 180.0 and math.dist(second.b, first.a) <= _JOIN):
                return Segment("circle", p.width, p.dash, centre=p.centre, radius=(p.radius + q.radius) / 2.0, a0=0.0, a1=360.0)
            return Segment("arc", p.width, p.dash, a=first.a, b=second.b, centre=p.centre,
                           radius=(p.radius + q.radius) / 2.0, a0=first.a0, a1=first.a0 + sweep)
    return None


# ---------------------------------------------------------------------------------------------------------------------
# Lookup grid and union-find
# ---------------------------------------------------------------------------------------------------------------------

class _Groups:
    def __init__(self, n: int) -> None:
        self.parent = list(range(n))

    def find(self, i: int) -> int:
        while self.parent[i] != i:
            self.parent[i] = self.parent[self.parent[i]]
            i = self.parent[i]
        return i

    def union(self, i: int, j: int) -> None:
        self.parent[self.find(i)] = self.find(j)

    def members(self) -> dict[int, list[int]]:
        out: dict[int, list[int]] = {}
        for i in range(len(self.parent)):
            out.setdefault(self.find(i), []).append(i)
        return out


def _cells_of(box: Box, margin: float) -> Iterable[tuple[int, int]]:
    for cx in range(int((box[0] - margin) // _CELL), int((box[2] + margin) // _CELL) + 1):
        for cy in range(int((box[1] - margin) // _CELL), int((box[3] + margin) // _CELL) + 1):
            yield (cx, cy)


def _line_cells(a: Point, b: Point) -> Iterable[tuple[int, int]]:
    """The grid cells a line passes (a long diagonal's own cells, not its whole box)."""
    steps = max(1, int(math.dist(a, b) // (_CELL / 2.0)) + 1)
    seen: set[tuple[int, int]] = set()
    for k in range(steps + 1):
        t = k / steps
        x, y = a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t
        for cell in _cells_of((x, y, x, y), _JOIN):
            if cell not in seen:
                seen.add(cell)
                yield cell


def _to_line(p: Point, a: Point, b: Point) -> float:
    """The distance from point p to the line piece a-b."""
    vx, vy = b[0] - a[0], b[1] - a[1]
    span = vx * vx + vy * vy
    t = 0.0 if span == 0.0 else max(0.0, min(1.0, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / span))
    return math.hypot(p[0] - a[0] - t * vx, p[1] - a[1] - t * vy)


def _touching(lines: list[Segment]) -> _Groups:
    """Lines grouped by touch: an end of one lies on the other (a corner or a T, as a table's rules meet)."""
    groups = _Groups(len(lines))
    grid: dict[tuple[int, int], list[int]] = {}
    for i, seg in enumerate(lines):
        for cell in _line_cells(seg.a, seg.b):
            grid.setdefault(cell, []).append(i)
    for i, seg in enumerate(lines):
        for end in (seg.a, seg.b):
            for cell in _cells_of((end[0], end[1], end[0], end[1]), _JOIN):
                for j in grid.get(cell, []):
                    if j != i and groups.find(i) != groups.find(j) and _to_line(end, lines[j].a, lines[j].b) <= _JOIN:
                        groups.union(i, j)
    return groups


def _overlap(p: Box, q: Box, margin: float) -> bool:
    return p[0] - margin <= q[2] and q[0] - margin <= p[2] and p[1] - margin <= q[3] and q[1] - margin <= p[3]


def _union_box(boxes: Iterable[Box]) -> Box:
    x0, y0, x1, y1 = zip(*boxes)
    return (min(x0), min(y0), max(x1), max(y1))


def _inside(p: Point, box: Box, margin: float = 0.0) -> bool:
    return box[0] - margin <= p[0] <= box[2] + margin and box[1] - margin <= p[1] <= box[3] + margin


def _middle(box: Box) -> Point:
    return ((box[0] + box[2]) / 2.0, (box[1] + box[3]) / 2.0)


# ---------------------------------------------------------------------------------------------------------------------
# Arrowheads, frame, pens, dashes
# ---------------------------------------------------------------------------------------------------------------------

def _arrow(corners: tuple[Point, Point, Point]) -> Optional[Arrow]:
    """A filled triangle as an arrowhead: its tip is the corner opposite its short side, when its long sides match."""
    best = None
    for k in range(3):
        tip, p, q = corners[k], corners[(k + 1) % 3], corners[(k + 2) % 3]
        base = math.dist(p, q)
        if best is None or base < best[0]:
            best = (base, tip, p, q)
    base, tip, p, q = best  # type: ignore[misc]
    side_p, side_q = math.dist(tip, p), math.dist(tip, q)
    middle = ((p[0] + q[0]) / 2.0, (p[1] + q[1]) / 2.0)
    length = math.dist(tip, middle)
    if length == 0.0 or length > _ARROW_MAX or base >= length or abs(side_p - side_q) > 0.15 * max(side_p, side_q):
        return None
    return Arrow(tip, ((tip[0] - middle[0]) / length, (tip[1] - middle[1]) / length), length, corners)


def _without_arrow_outlines(segments: list[Segment], arrows: list[Arrow]) -> list[Segment]:
    """A program that fills an arrowhead often strokes its outline too: those three short lines are not geometry."""
    corners: dict[tuple[int, int], list[int]] = {}
    for at, arrow in enumerate(arrows):
        for c in arrow.corners:
            corners.setdefault((int(c[0] // _CELL), int(c[1] // _CELL)), []).append(at)

    def arrows_at(p: Point) -> set[int]:
        found: set[int] = set()
        for cell in _cells_of((p[0], p[1], p[0], p[1]), _JOIN):
            for at in corners.get(cell, []):
                if any(math.dist(p, c) <= _JOIN / 2.0 for c in arrows[at].corners):
                    found.add(at)
        return found

    return [s for s in segments
            if not (s.kind == "line" and s.length <= _ARROW_MAX and arrows_at(s.a) & arrows_at(s.b))]


def _once(segments: list[Segment]) -> list[Segment]:
    """A line that the program drew twice is one line."""
    seen: set[tuple[Any, ...]] = set()
    out = []
    for s in segments:
        if s.kind == "line":
            ends = sorted(((round(s.a[0], 1), round(s.a[1], 1)), (round(s.b[0], 1), round(s.b[1], 1))))
            key = (ends[0], ends[1], s.width, s.dash)
            if key in seen:
                continue
            seen.add(key)
        out.append(s)
    return out


def _mark_frame(sheet: _Sheet) -> None:
    """The border, and everything drawn onto it: the title block and the tables. What is left is the part's views."""
    lines = [s for s in sheet.segments if s.kind == "line" and not s.dash]

    def border(s: Segment) -> bool:
        dx, dy = abs(s.b[0] - s.a[0]), abs(s.b[1] - s.a[1])
        if dy <= _JOIN and dx >= _BORDER_SHARE * sheet.width:
            return min(s.a[1], sheet.height - s.a[1]) <= _BORDER_EDGE_SHARE * sheet.height
        if dx <= _JOIN and dy >= _BORDER_SHARE * sheet.height:
            return min(s.a[0], sheet.width - s.a[0]) <= _BORDER_EDGE_SHARE * sheet.width
        return False

    borders = [i for i, s in enumerate(lines) if border(s)]
    if not borders:
        return
    groups = _touching(lines)
    on_border = {groups.find(i) for i in borders}
    inner = []
    for i, s in enumerate(lines):
        if groups.find(i) in on_border:
            s.frame = True
            if i not in borders:
                inner.append(s)
    # The frame without its border lines falls apart into the title block, the tables and the zone ticks.
    tables = _touching(inner)
    for members in tables.members().values():
        box = _union_box(inner[i].box for i in members)
        if box[2] - box[0] >= _TABLE_MIN and box[3] - box[1] >= _TABLE_MIN:
            sheet.tables.append(box)


def _in_table(sheet: _Sheet, box: Box) -> bool:
    return any(_inside(_middle(box), table, _JOIN) for table in sheet.tables)


def _thick_from(sheet: _Sheet) -> Optional[float]:
    """The width from which a stroke is the thick (visible) pen, or None when the sheet draws with one pen."""
    drawn: dict[float, float] = {}
    for s in sheet.segments:
        if not s.frame and not _in_table(sheet, s.box):
            drawn[s.width] = drawn.get(s.width, 0.0) + s.length
    total = sum(drawn.values())
    pens = sorted(w for w, length in drawn.items() if length >= _PEN_SHARE * total)
    best: Optional[tuple[float, float]] = None
    for thin, thick in zip(pens, pens[1:]):
        step = thick / thin if thin > 0 else math.inf
        if step >= _PEN_STEP and (best is None or step > best[0]):
            best = (step, (thin + thick) / 2.0)
    return best[1] if best else None


def _dash_style(dash: tuple[float, ...]) -> str:
    """ISO 128 line types by their pattern: dashed is hidden, one short dash in the chain is a centre line, two is
    a phantom line."""
    if len(dash) >= 6:
        return "phantom"
    if len(dash) >= 4 and max(dash[0::2]) >= 2.5 * min(dash[0::2]):
        return "centre"
    return "hidden"


def _dash_strokes(sheet: _Sheet) -> list[Segment]:
    """The thin lines that can be written-out dashes: not the frame's, and not a dimension or leader line (those end
    at an arrowhead)."""
    tips: dict[tuple[int, int], list[Arrow]] = {}
    for arrow in sheet.arrows:
        for cell in _cells_of((arrow.tip[0], arrow.tip[1], arrow.tip[0], arrow.tip[1]), _ARROW_MAX):
            tips.setdefault(cell, []).append(arrow)

    def at_arrow(s: Segment) -> bool:
        return any(math.dist(end, arrow.tip) <= arrow.length + _JOIN
                   for end in (s.a, s.b) for arrow in tips.get((int(end[0] // _CELL), int(end[1] // _CELL)), []))

    return [s for s in sheet.segments
            if s.kind == "line" and s.style == "thin" and not s.frame and s.length > 0.0 and not at_arrow(s)]


def _join_written_dashes(sheet: _Sheet, views: list[dict[str, Any]]) -> None:
    """Thin strokes that lie on one line with even gaps are one dashed line that the program wrote out dash by dash.
    Three dashes or more are a dashed line anywhere; two are one only inside a view, where they are alike and the gap
    is shorter than a dash (two extension lines of one edge are also two strokes on one line, across the view)."""
    rows: dict[tuple[int, int], list[Segment]] = {}
    for s in _dash_strokes(sheet):
        angle = math.degrees(math.atan2(s.b[1] - s.a[1], s.b[0] - s.a[0])) % 180.0
        if angle > 179.95:
            angle = 0.0
        normal = (-math.sin(math.radians(angle)), math.cos(math.radians(angle)))
        offset = s.a[0] * normal[0] + s.a[1] * normal[1]
        rows.setdefault((round(angle * 10), round(offset / 0.2)), []).append(s)

    def two_dashes(p: Segment, q: Segment, gap: float) -> bool:
        alike = abs(p.length - q.length) <= 0.1 * max(p.length, q.length)
        box = _union_box([p.box, q.box])
        return alike and gap < min(p.length, q.length) and any(
            _inside((box[0], box[1]), v["box"], _VIEW_GAP) and _inside((box[2], box[3]), v["box"], _VIEW_GAP) for v in views)

    gone: set[int] = set()
    made: list[Segment] = []
    for (angle10, _), row in rows.items():
        if len(row) < 2:
            continue
        along = (math.cos(math.radians(angle10 / 10.0)), math.sin(math.radians(angle10 / 10.0)))

        def span(s: Segment) -> tuple[float, float]:
            t0, t1 = s.a[0] * along[0] + s.a[1] * along[1], s.b[0] * along[0] + s.b[1] * along[1]
            return (min(t0, t1), max(t0, t1))

        row.sort(key=lambda s: span(s)[0])
        run = [row[0]]
        for s in row[1:] + [None]:  # type: ignore[list-item]
            gap = span(s)[0] - span(run[-1])[1] if s is not None else None
            first_gap = span(run[1])[0] - span(run[0])[1] if len(run) > 1 else None
            even = gap is not None and gap > 0.0 and gap <= 3.0 * min(run[-1].length, s.length) \
                and (first_gap is None or 0.5 * first_gap <= gap <= 2.0 * first_gap)
            if even:
                run.append(s)  # type: ignore[arg-type]
                continue
            if len(run) >= 3 or (len(run) == 2 and two_dashes(run[0], run[1], first_gap)):  # type: ignore[arg-type]
                lengths = [d.length for d in run]
                ends = sorted((p for d in run for p in (d.a, d.b)), key=lambda p: p[0] * along[0] + p[1] * along[1])
                made.append(Segment("line", run[0].width, (), a=ends[0], b=ends[-1],
                                    style="centre" if max(lengths) >= 2.5 * min(lengths) else "hidden"))
                gone.update(id(d) for d in run)
            if s is not None:
                run = [s]
    sheet.segments = [s for s in sheet.segments if id(s) not in gone] + made


def _join_written_arc_dashes(sheet: _Sheet) -> None:
    """Dashes written out along a circle: short thin chords that follow one another, each a little turned from the
    last, across the gaps. One dash is too short to fit a circle to; the whole chain of them is not."""
    chords = [s for s in _dash_strokes(sheet) if s.length <= _ARROW_MAX]
    ends: dict[tuple[int, int], list[tuple[int, int]]] = {}  # cell -> (chord, which end)
    for i, s in enumerate(chords):
        for which, p in enumerate((s.a, s.b)):
            ends.setdefault((int(p[0] // _CELL), int(p[1] // _CELL)), []).append((i, which))

    def onward(i: int, which: int) -> Optional[tuple[int, int]]:
        """The chord that carries on from this end of chord i, and the end it starts at."""
        s = chords[i]
        p, back = (s.b, s.a) if which == 1 else (s.a, s.b)
        heading = ((p[0] - back[0]) / s.length, (p[1] - back[1]) / s.length)
        best: Optional[tuple[float, int, int]] = None
        for cell in _cells_of((p[0], p[1], p[0], p[1]), 3.0 * s.length):
            for j, at in ends.get(cell, []):
                if j == i:
                    continue
                o = chords[j]
                q, far = (o.a, o.b) if at == 0 else (o.b, o.a)
                gap = math.dist(p, q)
                if gap > 3.0 * min(s.length, o.length):
                    continue
                leaving = ((far[0] - q[0]) / o.length, (far[1] - q[1]) / o.length)
                if abs(_turn(heading, leaving)) > _DASH_TURN_DEG:
                    continue
                if gap > _JOIN / 2.0 and abs(_turn(heading, (q[0] - p[0], q[1] - p[1]))) > _DASH_TURN_DEG:
                    continue
                if best is None or gap < best[0]:
                    best = (gap, j, at)
        return (best[1], best[2]) if best else None

    chains = _Groups(len(chords))
    for i in range(len(chords)):
        for which in (0, 1):
            nxt = onward(i, which)
            if nxt is not None and onward(nxt[0], nxt[1]) == (i, which):  # each is the other's nearest way on
                chains.union(i, nxt[0])
    gone: set[int] = set()
    made: list[Segment] = []
    for members in chains.members().values():
        dashes = [chords[i] for i in members]
        points = [p for s in dashes for p in (s.a, s.b)]
        if len(dashes) < 2 * _ARC_MIN_CHORDS:
            continue
        centre, radius, miss = _fit_circle(points)
        far = max(points, key=lambda p: math.dist(p, points[0]))
        bulge = max(_to_line(p, points[0], far) for p in points)
        if miss > _DASH_ON_CIRCLE + _ON_CIRCLE_SHARE * radius or bulge <= _DASH_ON_CIRCLE:  # no circle, or a straight line
            continue
        arcs = []
        for s in dashes:
            a0 = math.degrees(math.atan2(s.a[1] - centre[1], s.a[0] - centre[0]))
            a1 = math.degrees(math.atan2(s.b[1] - centre[1], s.b[0] - centre[0]))
            if (a1 - a0) % 360.0 > 180.0:
                a0, a1, s = a1, a0, Segment("line", s.width, (), a=s.b, b=s.a)
            arcs.append((a0 % 360.0, (a1 - a0) % 360.0, s))
        arcs.sort(key=lambda arc: arc[0])
        open_gaps = [(nxt[0] - (cur[0] + cur[1])) % 360.0 for cur, nxt in zip(arcs, arcs[1:] + arcs[:1])]
        drawn = sum(arc[1] for arc in arcs)
        widest = max(open_gaps)
        if sum(1 for g in open_gaps if g > 0.5) < _ARC_MIN_CHORDS:  # one stroke with no gaps in it is not dashed
            continue
        if widest <= 3.0 * drawn / max(1, sum(1 for g in open_gaps if g > 0.5)):
            made.append(Segment("circle", dashes[0].width, (), centre=centre, radius=radius, a0=0.0, a1=360.0, style="hidden"))
        else:
            first, last = arcs[(open_gaps.index(widest) + 1) % len(arcs)], arcs[open_gaps.index(widest)]
            made.append(Segment("arc", dashes[0].width, (), a=first[2].a, b=last[2].b, centre=centre, radius=radius,
                                a0=first[0], a1=first[0] + (last[0] + last[1] - first[0]) % 360.0, style="hidden"))
        gone.update(id(s) for s in dashes)
    sheet.segments = [s for s in sheet.segments if id(s) not in gone] + made


def _set_styles(sheet: _Sheet) -> None:
    thick = _thick_from(sheet)
    if thick is None:
        sheet.notes.append("The sheet is drawn with one pen width: its visible lines cannot be told from its thin lines.")
    for s in sheet.segments:
        if s.dash:
            s.style = _dash_style(s.dash)
        else:
            s.style = "visible" if thick is None or s.width >= thick else "thin"


# ---------------------------------------------------------------------------------------------------------------------
# Views
# ---------------------------------------------------------------------------------------------------------------------

def _views(sheet: _Sheet) -> list[dict[str, Any]]:
    """Clusters of visible segments. Segments that meet are one chain; chains whose boxes meet are one view (a hole
    drawn inside an outline touches no line of it, but lies in its box)."""
    drawn = [s for s in sheet.segments if s.style == "visible" and not s.frame and not _in_table(sheet, s.box)]
    chains = _Groups(len(drawn))
    grid: dict[tuple[int, int], list[int]] = {}
    for i, s in enumerate(drawn):
        cells = _line_cells(s.a, s.b) if s.kind == "line" else _cells_of(s.box, _JOIN)
        for cell in cells:
            for j in grid.get(cell, []):
                if chains.find(i) != chains.find(j) and _overlap(s.box, drawn[j].box, _JOIN):
                    chains.union(i, j)
            grid.setdefault(cell, []).append(i)
    clusters = [(members, _union_box(drawn[i].box for i in members)) for members in chains.members().values()]
    merged = True
    while merged:
        merged = False
        for p in range(len(clusters)):
            for q in range(p + 1, len(clusters)):
                if _overlap(clusters[p][1], clusters[q][1], _VIEW_GAP):
                    clusters[p] = (clusters[p][0] + clusters[q][0], _union_box([clusters[p][1], clusters[q][1]]))
                    del clusters[q]
                    merged = True
                    break
            if merged:
                break
    views = []
    kept = [c for c in clusters if c[1][2] - c[1][0] >= _VIEW_MIN and c[1][3] - c[1][1] >= _VIEW_MIN]
    for at, (members, box) in enumerate(sorted(kept, key=lambda c: (round(c[1][1] / 50.0), c[1][0])), start=1):
        for i in members:
            drawn[i].view = f"v{at}"
        views.append({"id": f"v{at}", "box": box})
    return views


def _place_in_views(sheet: _Sheet, views: list[dict[str, Any]]) -> None:
    """A view's hidden, centre and phantom lines are the ones that lie in its box."""
    for s in sheet.segments:
        if s.view is None and not s.frame and s.style in ("hidden", "centre", "phantom"):
            for view in views:
                if _inside(_middle(s.box), view["box"], _VIEW_GAP):
                    s.view = view["id"]
                    break


# ---------------------------------------------------------------------------------------------------------------------
# Text tokens
# ---------------------------------------------------------------------------------------------------------------------

_NUMBER = r"\d+(?:[.,]\d+)?|[.,]\d+"
_COUNT = r"(?:(?P<count>\d+)\s*[xX×]\s*)?"
_DIAMETER_SIGNS = "Ø⌀∅øΦφ"
# A metric thread, an inch thread by fraction or number ("1/4-20", "#10-32"), or a decimal one that says UN (a bare
# "4.30-4.35" is a pair of limits, not a thread).
_THREAD = re.compile(
    rf"^{_COUNT}(?P<thread>M\s*(?:{_NUMBER})(?:\s*[xX×]\s*(?:{_NUMBER}))?"
    rf"|(?:\d+/\d+|#\d+)\s*-\s*\d+(?:\s*UN[A-Z]*)?|\d*\.\d+\s*-\s*\d+\s*UN[A-Z]*)(?P<rest>.*)$")
# A size's count is written "6X" or "6 x", or, before a diameter sign only, "238-Ø12" (a bare "10-32" is a thread or a range).
# A depth is written "DP 0.5", "DEPTH 0.5" or with the depth sign "↧0.5".
_SIZED_COUNT = rf"(?:(?P<count>\d+)\s*(?:[xX×]\s*|-\s*(?=[{_DIAMETER_SIGNS}])))?"
_SIZED = re.compile(
    rf"^(?P<open>\()?{_SIZED_COUNT}(?P<depth>(?:DP|DEPTH)\.?\s*|↧\s*)?"
    rf"(?P<sign>[{_DIAMETER_SIGNS}]|S?R(?=\s*[\d.,]))?\s*(?P<value>{_NUMBER})\s*(?P<degrees>°)?"
    rf"\s*(?P<rest>.*?)(?P<close>\))?$")
_SIGNED = rf"[+\-−–]\s*(?:{_NUMBER})"
_TOLERANCE = re.compile(
    rf"^(?:±\s*(?P<both>{_NUMBER})|(?P<first>{_SIGNED})\s*/?\s*(?P<second>{_SIGNED})"
    rf"|(?P<fit>[A-Za-z]{{1,2}}\d{{1,2}}))?\s*(?:TYP\.?|REF\.?|THRU(?:\s+ALL)?|MAX\.?|MIN\.?)?$", re.IGNORECASE)


def _ruled(thin: list[Segment], at: float, lo: float, hi: float, horizontal: bool) -> bool:
    """Whether thin lines rule the span lo..hi along `at` (a row's y, or a column's x): pieces that meet count as one."""
    pieces = []
    for s in thin:
        (x0, y0), (x1, y1) = s.a, s.b
        if horizontal and abs(y0 - y1) <= _JOIN and abs((y0 + y1) / 2.0 - at) <= _JOIN:
            pieces.append((min(x0, x1), max(x0, x1)))
        elif not horizontal and abs(x0 - x1) <= _JOIN and abs((x0 + x1) / 2.0 - at) <= _JOIN:
            pieces.append((min(y0, y1), max(y0, y1)))
    reached = lo
    for a, b in sorted(pieces):
        if a > reached + _JOIN:
            break
        reached = max(reached, b)
    return reached >= hi - _JOIN


def _cell_around(thin: list[Segment], box: Box, text: float) -> Optional[Box]:
    """The closed box of thin lines that holds a text box of text height `text`: snug above and below (a frame's row is
    sized to its text), with room beside the text (a value cell leaves space for a Ø or a modifier). None if none."""
    x0, y0, x1, y1 = box

    def nearest(at: float, outward: float, horizontal: bool) -> Optional[float]:
        margin = (1.0 if horizontal else 4.0) * text + 2.0 * _JOIN
        # The rule just outside the text's side (the text may reach half a pen width over it).
        found = set()
        for s in thin:
            (ax, ay), (bx, by) = s.a, s.b
            # Only a rule that runs past the text: a line at that height elsewhere on the sheet is not this cell's.
            if horizontal and abs(ay - by) <= _JOIN and min(ax, bx) <= x0 and max(ax, bx) >= x1:
                where = (ay + by) / 2.0
            elif not horizontal and abs(ax - bx) <= _JOIN and min(ay, by) <= y0 and max(ay, by) >= y1:
                where = (ax + bx) / 2.0
            else:
                continue
            if -_JOIN <= (where - at) * outward <= margin:
                found.add(round(where, 3))
        return min(found, key=lambda v: abs(v - at)) if found else None

    top, bottom = nearest(y0, -1.0, True), nearest(y1, 1.0, True)
    left, right = nearest(x0, -1.0, False), nearest(x1, 1.0, False)
    if None in (top, bottom, left, right):
        return None
    assert top is not None and bottom is not None and left is not None and right is not None
    closed = (_ruled(thin, top, left, right, True) and _ruled(thin, bottom, left, right, True)
              and _ruled(thin, left, top, bottom, False) and _ruled(thin, right, top, bottom, False))
    return (left, top, right, bottom) if closed else None


def _mark_tolerance_frames(sheet: _Sheet, tokens: list[Token]) -> None:
    """A feature control frame is a row of boxed cells: the characteristic's symbol (drawn as lines), the tolerance
    value, then any datum letters. A value in such a cell is a geometric tolerance (flatness 0.05, position Ø0.1): it
    sizes nothing, so it must never be read as a length or a diameter. A value boxed alone is a basic (theoretically
    exact) dimension and stays a size: only a cell with a closed cell of the same height beside it is a frame's."""
    thin = [s for s in sheet.segments if s.kind == "line" and s.style == "thin" and not s.frame]
    walls = sorted({round((s.a[0] + s.b[0]) / 2.0, 3) for s in thin if abs(s.a[0] - s.b[0]) <= _JOIN})
    for token in tokens:
        if token.kind in ("note", "thread") or token.in_table:
            continue
        cell = _cell_around(thin, token.box, token.size)
        if cell is None:
            continue
        left, top, right, bottom = cell
        height = bottom - top
        for wall, other in ((left, [w for w in walls if left - 6.0 * height <= w < left - 2.0 * _JOIN]),
                            (right, [w for w in walls if right + 2.0 * _JOIN < w <= right + 6.0 * height])):
            lo_hi = [(min(w, wall), max(w, wall)) for w in other]
            if any(_ruled(thin, x, top, bottom, False) and _ruled(thin, top, lo, hi, True) and _ruled(thin, bottom, lo, hi, True)
                   for x, (lo, hi) in zip(other, lo_hi)):
                token.kind = "geometric"
                break


def _signed(text: str) -> float:
    return (-1.0 if text[0] in "-−–" else 1.0) * _number(text[1:].strip())[0]


def _number(text: str) -> tuple[float, int]:
    text = text.replace(",", ".")
    return float(text), len(text.split(".")[1]) if "." in text else 0


def _token(at: int, line: TextLine) -> Token:
    text = " ".join(line.text.split())
    token = Token(f"t{at}", line.text, (line.x0, line.y0, line.x1, line.y1), "note")  # the text as it is printed
    thread = _THREAD.match(text)
    if thread:
        token.kind, token.thread = "thread", " ".join(thread.group("thread").split())
        token.count = int(thread.group("count")) if thread.group("count") else None
        return token
    sized = _SIZED.match(text)
    if not sized:
        return token
    tolerance = _TOLERANCE.match(sized.group("rest").strip())
    if tolerance is None or bool(sized.group("open")) != bool(sized.group("close")):
        return token
    token.value, token.decimals = _number(sized.group("value"))
    token.count = int(sized.group("count")) if sized.group("count") else None
    token.reference = bool(sized.group("open")) or "REF" in sized.group("rest").upper()
    sign = sized.group("sign")
    token.kind = ("depth" if sized.group("depth") else "angle" if sized.group("degrees") else "linear" if not sign
                  else "radius" if sign.endswith("R") else "diameter")
    if tolerance.group("both"):  # the two deviations from the printed value, each with its sign
        token.tolerance = {"upper": _number(tolerance.group("both"))[0], "lower": -_number(tolerance.group("both"))[0]}
    elif tolerance.group("first"):
        both = (_signed(tolerance.group("first")), _signed(tolerance.group("second")))
        token.tolerance = {"upper": max(both), "lower": min(both)}
    elif tolerance.group("fit"):
        token.tolerance = {"fit": tolerance.group("fit")}
    return token


_SCALE = re.compile(rf"SCALE\s*:?\s*(?P<drawn>{_NUMBER})\s*[:/]\s*(?P<real>{_NUMBER})", re.IGNORECASE)
_SCALE_LABEL = re.compile(r"^SCALE\s*:?$", re.IGNORECASE)
_RATIO = re.compile(rf"^(?P<drawn>{_NUMBER})\s*:\s*(?P<real>{_NUMBER})$")
_PROJECTION = re.compile(r"\b(?P<angle>FIRST|1ST|THIRD|3RD)[\s-]*ANGLE", re.IGNORECASE)


def _stated(lines: list[TextLine]) -> tuple[Optional[dict[str, Any]], Optional[str]]:
    """The title block's own words: its scale ("SCALE 2:1": 2 on paper is 1 on the part) and its projection angle.
    The scale is written after its label on one line, or in the label's cell: the ratio nearest the label then."""
    found = None
    projection: Optional[str] = None
    labels = []
    for line in lines:
        text = " ".join(line.text.split())
        found = found or _SCALE.search(text)
        if _SCALE_LABEL.match(text):
            labels.append(line)
    if found is None:
        nearest: Optional[float] = None
        for label in labels:
            for line in lines:
                ratio = _RATIO.match(" ".join(line.text.split()))
                away = math.hypot(max(label.x0 - line.x1, 0.0, line.x0 - label.x1), max(label.y0 - line.y1, 0.0, line.y0 - label.y1))
                if ratio and away <= 3.0 * label.height and (nearest is None or away < nearest):
                    found, nearest = ratio, away
    scale: Optional[dict[str, Any]] = None
    if found:
        drawn, real = _number(found.group("drawn"))[0], _number(found.group("real"))[0]
        if drawn > 0 and real > 0:
            scale = {"text": f"{found.group('drawn')}:{found.group('real')}", "mmPerPt": MM_PER_POINT * real / drawn}
    for block in blocks_of(lines):
        angle = _PROJECTION.search(" ".join(block.text.split()))
        if angle and projection is None:
            projection = "first" if angle.group("angle").upper() in ("FIRST", "1ST") else "third"
    return scale, projection


# ---------------------------------------------------------------------------------------------------------------------
# Dimensions and leaders
# ---------------------------------------------------------------------------------------------------------------------

def _box_to_line(box: Box, a: Point, b: Point) -> float:
    """The distance between a text box and a line piece (0 when the piece passes through the box)."""
    corners = [(box[0], box[1]), (box[2], box[1]), (box[2], box[3]), (box[0], box[3])]
    if _inside(a, box) or _inside(b, box):
        return 0.0
    for k in range(4):
        if _cross_each_other(a, b, corners[k], corners[(k + 1) % 4]):
            return 0.0
    to_piece = min(_to_line(c, a, b) for c in corners)
    to_box = min(_to_line(p, corners[k], corners[(k + 1) % 4]) for p in (a, b) for k in range(4))
    return min(to_piece, to_box)


def _cross_each_other(a: Point, b: Point, c: Point, d: Point) -> bool:
    def side(p: Point, q: Point, r: Point) -> float:
        return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])

    return side(a, b, c) * side(a, b, d) < 0 and side(c, d, a) * side(c, d, b) < 0


def _arrow_pairs(arrows: list[Arrow]) -> list[tuple[int, int]]:
    """Two arrowheads of one dimension line: they point opposite ways along the line through both tips, and no third
    tip of that line lies between them (dimensions in a chain share the line)."""
    pairs = []
    for i, p in enumerate(arrows):
        for j in range(i + 1, len(arrows)):
            q = arrows[j]
            between = (q.tip[0] - p.tip[0], q.tip[1] - p.tip[1])
            span = math.hypot(*between)
            if span < 2.0 or p.direction[0] * q.direction[0] + p.direction[1] * q.direction[1] > -0.98:
                continue
            if abs(p.direction[0] * between[1] - p.direction[1] * between[0]) > _JOIN:
                continue
            blocked = False
            for k, r in enumerate(arrows):
                if k in (i, j):
                    continue
                along = ((r.tip[0] - p.tip[0]) * between[0] + (r.tip[1] - p.tip[1]) * between[1]) / span
                if 1.0 < along < span - 1.0 and _to_line(r.tip, p.tip, q.tip) <= _JOIN \
                        and abs(r.direction[0] * between[1] - r.direction[1] * between[0]) <= 0.1 * span:
                    blocked = True
                    break
            if not blocked:
                pairs.append((i, j))
    return pairs


def _half_step(decimals: int) -> float:
    """A printed value stands for anything that rounds to it."""
    return 0.5 * 10.0 ** (-decimals)


def _agrees(value: float, decimals: int, on_sheet: float, mm_per_pt: float, per_unit: float = 1.0) -> bool:
    """A printed value agrees with a span at a scale when the span at that scale is the value, within what the printing
    rounded away and what the pen can show. `per_unit`: millimetres for one of the unit the number was printed in (its
    decimals are of that unit)."""
    return abs(on_sheet * mm_per_pt - value) <= _half_step(decimals) * per_unit + 2.0 * _ON_CIRCLE * mm_per_pt + 1e-6 * value


def _dimensions(sheet: _Sheet, tokens: list[Token], stated: Optional[dict[str, Any]] = None) -> tuple[list[dict[str, Any]], set[int]]:
    """Each length or diameter token with the arrow pair nearest to it. Nearest first, each arrowhead used once. Then,
    at the title's scale, a token whose pair is not its size takes a free pair that is, when a token left without a
    pair is the size of the one it gives up (a value written nearer to its neighbour's arrows than to its own)."""
    pairs = _arrow_pairs(sheet.arrows)
    wanted = [t for t in tokens if t.kind in ("linear", "diameter") and not t.in_table and t.value]
    candidates = []
    for token in wanted:
        for i, j in pairs:
            away = _box_to_line(token.box, sheet.arrows[i].tip, sheet.arrows[j].tip)
            if away <= 2.0 * token.size:
                candidates.append((away, token.id, i, j))
    candidates.sort()
    by_id = {t.id: t for t in tokens}
    paired: dict[str, tuple[int, int]] = {}
    used: set[int] = set()
    for _, token_id, i, j in candidates:
        if token_id in paired or i in used or j in used:
            continue
        paired[token_id] = (i, j)
        used.update((i, j))
    if stated:
        def fits(token_id: str, i: int, j: int) -> bool:
            token = by_id[token_id]
            return _agrees(token.value, token.decimals, math.dist(sheet.arrows[i].tip, sheet.arrows[j].tip), stated["mmPerPt"], token.per_unit)  # type: ignore[arg-type]

        for token_id in sorted(paired, key=lambda t: int(t[1:])):
            i, j = paired[token_id]
            if fits(token_id, i, j):
                continue
            free = next(((p, q) for _, t, p, q in candidates if t == token_id and p not in used and q not in used and fits(t, p, q)), None)
            heir = next((t for _, t, p, q in candidates if (p, q) == (i, j) and t not in paired and fits(t, i, j)), None)
            if free is not None and heir is not None:
                paired[token_id], paired[heir] = free, (i, j)
                used.update(free)
    out = []
    for token_id, (i, j) in paired.items():
        token = by_id[token_id]
        a, b = sheet.arrows[i].tip, sheet.arrows[j].tip
        span = math.dist(a, b)
        out.append({"token": token_id, "kind": token.kind, "a": a, "b": b, "span": span, "mmPerPt": token.value / span})
    out.sort(key=lambda d: int(d["token"][1:]))
    for at, dim in enumerate(out, start=1):
        dim["id"] = f"d{at}"
    return out, used


def _near_segment(sheet: _Sheet, p: Point) -> Optional[Segment]:
    best: Optional[tuple[float, Segment]] = None
    for s in sheet.segments:
        if s.frame or s.style not in ("visible", "hidden"):
            continue
        if s.kind == "line":
            away = _to_line(p, s.a, s.b)
        else:
            cx, cy = s.centre  # type: ignore[misc]
            angle = math.degrees(math.atan2(p[1] - cy, p[0] - cx))
            if s.kind == "arc" and not _angle_within(angle, s.a0, s.a1):
                continue
            away = abs(math.dist(p, s.centre) - s.radius)  # type: ignore[arg-type]
        if away <= 2.0 * _JOIN and (best is None or away < best[0]):
            best = (away, s)
    return best[1] if best else None


def _leaders(sheet: _Sheet, tokens: list[Token], used: set[int]) -> list[dict[str, Any]]:
    """A single arrowhead, the thin line that runs back from it (and that line's shoulder, if it has one), and the
    token at the far end. The arrowhead's tip names the segment the token is about."""
    thin = [s for s in sheet.segments if s.kind == "line" and s.style == "thin" and not s.frame]
    callouts = [t for t in tokens if not t.in_table]
    out = []
    for at, arrow in enumerate(sheet.arrows):
        if at in used:
            continue
        end: Optional[Point] = None
        for s in thin:
            for near, far in ((s.a, s.b), (s.b, s.a)):
                back = (far[0] - near[0], far[1] - near[1])
                length = math.hypot(*back)
                if length <= arrow.length or math.dist(near, arrow.tip) > arrow.length + _JOIN:
                    continue
                if (back[0] * arrow.direction[0] + back[1] * arrow.direction[1]) / length < -0.98:
                    end = far
        if end is None:
            continue
        ends = [end]
        for s in thin:  # the shoulder: a second thin line from the leader's far end
            for near, far in ((s.a, s.b), (s.b, s.a)):
                if math.dist(near, end) <= _JOIN and math.dist(far, arrow.tip) > math.dist(end, arrow.tip):
                    ends.append(far)
        best: Optional[tuple[float, Token]] = None
        for token in callouts:
            away = min(_box_to_line(token.box, p, p) for p in ends)
            if away <= 2.0 * token.size and (best is None or away < best[0]):
                best = (away, token)
        if best is None:
            continue
        token = best[1]
        target = _near_segment(sheet, arrow.tip)
        leader: dict[str, Any] = {"token": token.id, "tip": arrow.tip, "target": target}
        # Only a whole circle: a short arc's fitted radius moves with the last digit of its points.
        if target is not None and target.kind == "circle" and token.value and token.kind in ("diameter", "radius"):
            leader["mmPerPt"] = token.value / (target.radius * (2.0 if token.kind == "diameter" else 1.0))
        out.append(leader)
    return out


_SECTION_LETTER = re.compile(r"^[A-Z]{1,2}$")
_PARALLEL = 0.9999  # cosine: two directions this close are one direction (about 0.8 degree)
_SQUARE = 0.01  # cosine: a line this close to square across a direction is square to it
_CUT_COVER = 0.5  # a chain line is at least this much ink between its arrows


def _stem(arrow: Arrow, sight: Point, lines: list[Segment]) -> tuple[float, float]:
    """How far along its axis an arrowhead reaches with the straight stem drawn behind or in front of it: the span of
    depths (along `sight`, the direction of the pair it is one of) its head and every line on its axis that joins it
    cover."""
    across = (-sight[1], sight[0])
    side = arrow.tip[0] * across[0] + arrow.tip[1] * across[1]
    hi = arrow.tip[0] * sight[0] + arrow.tip[1] * sight[1]
    lo = hi - arrow.length
    on_axis = []
    for s in lines:
        dx, dy = s.b[0] - s.a[0], s.b[1] - s.a[1]
        if abs(dx * sight[0] + dy * sight[1]) < _PARALLEL * s.length:
            continue
        if any(abs(e[0] * across[0] + e[1] * across[1] - side) > _JOIN for e in (s.a, s.b)):
            continue
        depths = sorted(e[0] * sight[0] + e[1] * sight[1] for e in (s.a, s.b))
        on_axis.append((depths[0], depths[1]))
    grew = True
    while grew:
        grew = False
        for d0, d1 in on_axis:
            if d0 <= hi + _JOIN and d1 >= lo - _JOIN and (d0 < lo or d1 > hi):
                lo, hi = min(lo, d0), max(hi, d1)
                grew = True
    return lo, hi


def _sections(sheet: _Sheet, tokens: list[Token], views: list[dict[str, Any]], used: set[int],
              leaders: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Cutting-plane lines. Two arrowheads that point the same way (the direction of sight, ASME Y14.3 and ISO 128-44)
    at the two ends of one straight line drawn square across them, each with the same letter beside it, the line
    running right across one view: that view is cut along the line and seen along the arrows. A stepped or bent
    cutting line, or one that stops inside the view, is not read (its section stays unchecked)."""
    letters = [t for t in tokens if not t.in_table and _SECTION_LETTER.match(t.text.strip())]
    if not letters:
        return []
    led = {(round(leader["tip"][0], 3), round(leader["tip"][1], 3)) for leader in leaders}
    free = [a for k, a in enumerate(sheet.arrows) if k not in used and (round(a.tip[0], 3), round(a.tip[1], 3)) not in led]
    lines = [s for s in sheet.segments if s.kind == "line" and not s.frame and s.length > 0.0]
    found: list[dict[str, Any]] = []
    for i, p in enumerate(free):
        for q in free[i + 1:]:
            if p.direction[0] * q.direction[0] + p.direction[1] * q.direction[1] < _PARALLEL:
                continue
            # The pair's mean direction: a head's own is only as good as its three corners (a few tenths of a degree).
            mean = (p.direction[0] + q.direction[0], p.direction[1] + q.direction[1])
            sight = (mean[0] / math.hypot(*mean), mean[1] / math.hypot(*mean))
            across = (-sight[1], sight[0])
            sides = sorted(a.tip[0] * across[0] + a.tip[1] * across[1] for a in (p, q))
            if sides[1] - sides[0] <= 2.0 * _ARROW_MAX:
                continue
            stems = [_stem(a, sight, lines) for a in (p, q)]
            # The lines square across the arrows' axes, between the two of them (the cutting line), by depth.
            square: list[tuple[float, float, float]] = []
            for s in lines:
                dx, dy = s.b[0] - s.a[0], s.b[1] - s.a[1]
                if abs(dx * sight[0] + dy * sight[1]) > _SQUARE * s.length:
                    continue
                depth = ((s.a[0] + s.b[0]) * sight[0] + (s.a[1] + s.b[1]) * sight[1]) / 2.0
                ends = sorted(e[0] * across[0] + e[1] * across[1] for e in (s.a, s.b))
                if ends[1] >= sides[0] - _JOIN and ends[0] <= sides[1] + _JOIN:
                    square.append((depth, ends[0], ends[1]))
            cuts = []
            for depth, _, _ in square:
                if not all(lo - _JOIN <= depth <= hi + _JOIN for lo, hi in stems):
                    continue
                if any(abs(depth - c) <= _JOIN for c in cuts):
                    continue
                at = [(e0, e1) for d, e0, e1 in square if abs(d - depth) <= _JOIN]
                if not all(any(e0 - _JOIN <= side <= e1 + _JOIN for e0, e1 in at) for side in sides):
                    continue
                covered, reach = 0.0, sides[0]
                for e0, e1 in sorted(at):
                    e0, e1 = max(e0, reach), min(e1, sides[1])
                    if e1 > e0:
                        covered += e1 - e0
                        reach = e1
                if covered >= _CUT_COVER * (sides[1] - sides[0]):
                    cuts.append(depth)
            if len(cuts) != 1:
                continue
            depth = cuts[0]
            # Seen square to the cutting line itself (its longest piece): the line is drawn, the heads only marked.
            longest = max((s for s in lines if abs((s.b[0] - s.a[0]) * sight[0] + (s.b[1] - s.a[1]) * sight[1]) <= _SQUARE * s.length
                           and abs((s.a[0] + s.b[0]) * sight[0] / 2.0 + (s.a[1] + s.b[1]) * sight[1] / 2.0 - depth) <= _JOIN),
                          key=lambda s: s.length)
            along = ((longest.b[0] - longest.a[0]) / longest.length, (longest.b[1] - longest.a[1]) / longest.length)
            normal = (-along[1], along[0])
            sight = normal if normal[0] * sight[0] + normal[1] * sight[1] > 0.0 else (-normal[0], -normal[1])
            across = (-sight[1], sight[0])
            sides = sorted(a.tip[0] * across[0] + a.tip[1] * across[1] for a in (p, q))
            depth = (longest.a[0] + longest.b[0]) * sight[0] / 2.0 + (longest.a[1] + longest.b[1]) * sight[1] / 2.0
            ends = [(depth * sight[0] + side * across[0], depth * sight[1] + side * across[1]) for side in sides]
            named = []
            for a, (lo, _) in zip((p, q), stems):
                back = (a.tip[0] - sight[0] * (a.tip[0] * sight[0] + a.tip[1] * sight[1] - lo),
                        a.tip[1] - sight[1] * (a.tip[0] * sight[0] + a.tip[1] * sight[1] - lo))
                near = sorted((_box_to_line(t.box, back, a.tip), t.id, t) for t in letters)
                near = [(away, t) for away, _, t in near if away <= 2.0 * t.size]
                named.append(near[0][1] if near else None)
            if None in named or named[0] is named[1] or named[0].text.strip() != named[1].text.strip():
                continue
            # A full section's line runs right across the view it cuts: both its ends outside the view's box.
            crossed = [v["id"] for v in views if _crosses(ends[0], ends[1], v["box"])
                       and not any(_inside(e, v["box"]) for e in ends)]
            if len(crossed) != 1:
                continue
            found.append({"letter": named[0].text.strip(), "view": crossed[0], "a": ends[0], "b": ends[1], "sight": sight,
                          "tokens": sorted((named[0].id, named[1].id), key=lambda tid: int(tid[1:])), "arrows": (id(p), id(q))})
    # An arrowhead or a letter in two readings is no reading.
    out = []
    for f in found:
        others = [g for g in found if g is not f]
        if any(set(f["arrows"]) & set(g["arrows"]) or set(f["tokens"]) & set(g["tokens"]) for g in others):
            continue
        out.append(f)
    out.sort(key=lambda f: (f["letter"], f["view"]))
    return [{"id": f"x{at}", "letter": f["letter"], "view": f["view"], "x0": _r(f["a"][0]), "y0": _r(f["a"][1]),
             "x1": _r(f["b"][0]), "y1": _r(f["b"][1]), "sight": [round(f["sight"][0], 6) + 0.0, round(f["sight"][1], 6) + 0.0],
             "tokens": f["tokens"]} for at, f in enumerate(out, start=1)]


def _crosses(a: Point, b: Point, box: Box) -> bool:
    """Whether the straight line from a to b runs through the inside of a box (clipped, Liang-Barsky)."""
    t0, t1 = 0.0, 1.0
    dx, dy = b[0] - a[0], b[1] - a[1]
    for p, q in ((-dx, a[0] - box[0]), (dx, box[2] - a[0]), (-dy, a[1] - box[1]), (dy, box[3] - a[1])):
        if p == 0.0:
            if q <= 0.0:
                return False
            continue
        t = q / p
        if p < 0.0:
            t0 = max(t0, t)
        else:
            t1 = min(t1, t)
        if t0 >= t1:
            return False
    return True


def _set_scales(views: list[dict[str, Any]], dims: list[dict[str, Any]], leaders: list[dict[str, Any]],
                tokens: dict[str, Token], stated: Optional[dict[str, Any]]) -> None:
    """Each view's millimetres per point. A dimension agrees with a scale when its span at that scale is its printed
    value, within what the printing rounded away and what the pen can show. The stated scale is the view's when most
    of its dimensions agree with it; else their median is."""
    agrees = _agrees

    def box_distance(p: Point, box: Box) -> float:
        return math.hypot(max(box[0] - p[0], 0.0, p[0] - box[2]), max(box[1] - p[1], 0.0, p[1] - box[3]))

    for dim in dims:
        middle = ((dim["a"][0] + dim["b"][0]) / 2.0, (dim["a"][1] + dim["b"][1]) / 2.0)
        near = min(views, key=lambda v: box_distance(middle, v["box"]), default=None)
        dim["view"] = near["id"] if near else None
    for view in views:
        own = [d for d in dims if d["view"] == view["id"]]
        scale: dict[str, Any] = {"mmPerPt": None, "from": None, "dimensions": len(own), "agree": 0}
        choices = []
        if stated:
            choices.append(("title", stated["mmPerPt"]))
        if own:
            choices.append(("dimensions", float(np.median([d["mmPerPt"] for d in own]))))
        for source, mm_per_pt in choices:
            agree = sum(agrees(tokens[d["token"]].value, tokens[d["token"]].decimals, d["span"], mm_per_pt, tokens[d["token"]].per_unit) for d in own)  # type: ignore[arg-type]
            if scale["from"] is None or agree > scale["agree"]:
                scale.update(mmPerPt=mm_per_pt, agree=agree)
                scale["from"] = source
            if source == "title" and own and 2 * agree > len(own):
                break
        view["scale"] = scale
        for d in own:
            token = tokens[d["token"]]
            d["agrees"] = agrees(token.value, token.decimals, d["span"], scale["mmPerPt"], token.per_unit)  # type: ignore[arg-type]
    by_view = {v["id"]: v["scale"]["mmPerPt"] for v in views}
    for leader in leaders:
        target: Optional[Segment] = leader["target"]
        mm_per_pt = by_view.get(target.view) if target is not None and target.view else None
        if "mmPerPt" in leader and mm_per_pt:
            token = tokens[leader["token"]]
            on_sheet = target.radius * (2.0 if token.kind == "diameter" else 1.0)  # type: ignore[union-attr]
            leader["agrees"] = agrees(token.value, token.decimals, on_sheet, mm_per_pt, token.per_unit)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------------------------------------------------
# The drawing's unit
# ---------------------------------------------------------------------------------------------------------------------

# The kinds whose value is a length. An angle is degrees and a thread is read from its own callout.
_LENGTHS = ("linear", "diameter", "radius", "depth", "geometric")


def _set_units(sheet: _Sheet, tokens: list[Token], lines: list[TextLine], stated: Optional[dict[str, Any]]) -> dict[str, Any]:
    """The sheet's unit record (units.py), and the one conversion: when the drawing's numbers are inches, every length
    value becomes millimetres here, before a dimension is laid against a scale or anything is sized from it. The
    number as printed stays on the token."""
    texts = [(t.id, t.text, t.box) for t in tokens]
    blocks = [(b.text, (b.x0, b.y0, b.x1, b.y1)) for b in blocks_of(lines)]
    as_printed, _ = _dimensions(sheet, tokens, stated)
    by_id = {t.id: t for t in tokens}
    record = unit_contract.resolve(
        unit_contract.declared_units(texts, blocks), unit_contract.own_units(texts),
        unit_contract.by_scale([(by_id[d["token"]].value or 0.0, d["span"]) for d in as_printed], stated["mmPerPt"] if stated else None),
        stated["text"] if stated else None)
    per_unit = record["mmPerUnit"]
    if per_unit and per_unit != 1.0:
        for token in tokens:
            if token.kind not in _LENGTHS or token.value is None:
                continue
            token.printed, token.per_unit = token.value, per_unit
            token.value = round(token.value * per_unit, 9)
            if token.tolerance and "upper" in token.tolerance:
                token.tolerance = {k: round(v * per_unit, 9) for k, v in token.tolerance.items()}
        record["converted"] = True
    return record


# ---------------------------------------------------------------------------------------------------------------------
# The sheet
# ---------------------------------------------------------------------------------------------------------------------

def _r(value: float) -> float:
    return round(value, 3)


def _segment_out(s: Segment) -> dict[str, Any]:
    out: dict[str, Any] = {"id": s.id, "kind": s.kind, "style": s.style, "view": s.view}
    if s.kind != "circle":
        out.update(x0=_r(s.a[0]), y0=_r(s.a[1]), x1=_r(s.b[0]), y1=_r(s.b[1]))
    if s.kind != "line":
        out.update(cx=_r(s.centre[0]), cy=_r(s.centre[1]), r=_r(s.radius))  # type: ignore[index]
    if s.kind == "arc":
        out.update(a0=_r(s.a0), a1=_r(s.a1))
    return out


def _token_out(t: Token) -> dict[str, Any]:
    out: dict[str, Any] = {"id": t.id, "text": t.text, "box": [_r(v) for v in t.box], "kind": t.kind}
    for key in ("value", "count", "thread", "tolerance"):
        if getattr(t, key) is not None:
            out[key] = getattr(t, key)
    if t.printed is not None:
        out["printed"] = {"value": t.printed, "unit": "inch"}
    if t.reference:
        out["reference"] = True
    if t.in_table:
        out["inTable"] = True
    return out


def not_vector(reason: str, pages: int = 0) -> dict[str, Any]:
    return {"version": SHEET_VERSION, "status": "not_vector", "reason": reason, "pages": pages}


def read_sheet(pdf_bytes: bytes, page_index: int = 0) -> dict[str, Any]:
    """One page of a PDF drawing as numbered segments, tokens, views, dimensions and leaders (see the module's words).
    Raises ValueError for a file that is no PDF or has no such page."""
    # Everything that is read from PDFium is read here, one sheet at a time: PDFium is not thread-safe (PDFIUM_LOCK).
    # What follows the lock works on plain numbers and holds nothing of the document.
    with PDFIUM_LOCK:
        try:
            doc = pdfium.PdfDocument(pdf_bytes)
        except pdfium.PdfiumError as exc:
            raise ValueError("the file is not a PDF that can be read") from exc
        try:
            if not 0 <= page_index < len(doc):
                raise ValueError(f"the PDF has no page {page_index + 1}")
            page = page_as_shown(doc, page_index)
            try:
                lines = [line for line in page_lines(page) if line.text.strip()]
                strokes, triangles, pictures = _read_page(page)
                shown_at = shown_frame(page)
                left, bottom, right, top = page.get_bbox()
                corners = [shown_at(left, bottom), shown_at(right, top)]
            finally:
                page.close()
            pages = len(doc)
        finally:
            doc.close()

    if not lines:
        return not_vector("The page has no text to read: it is a scan, or its text was turned into outlines.", pages)
    if not strokes:
        return not_vector("The page has no drawn lines to read: it is a picture of a drawing.", pages)
    chords = sum(len(s.points) - 1 for s in strokes)
    if chords > MAX_CHORDS:
        return not_vector(f"The page holds {chords} strokes: more than a part drawing holds.", pages)

    sheet = _Sheet(width=abs(corners[1][0] - corners[0][0]), height=abs(corners[1][1] - corners[0][1]))
    for stroke in strokes:
        sheet.segments.extend(_pieces(stroke))
    sheet.segments = _join_arcs(sheet.segments)
    sheet.arrows = [a for a in (_arrow(t) for t in triangles) if a is not None]
    sheet.segments = _once(_without_arrow_outlines(sheet.segments, sheet.arrows))
    _mark_frame(sheet)
    _set_styles(sheet)
    views = _views(sheet)
    _join_written_dashes(sheet, views)
    _join_written_arc_dashes(sheet)
    _place_in_views(sheet, views)
    sheet.segments.sort(key=lambda s: (
        s.view is None, int(s.view[1:]) if s.view else 0, s.frame, round(s.box[1], 1), round(s.box[0], 1),
        round(s.box[3], 1), round(s.box[2], 1), s.kind, s.style, round(s.radius, 1)))
    for at, s in enumerate(sheet.segments, start=1):
        s.id = f"s{at}"

    tokens = [_token(at, line) for at, line in enumerate(lines, start=1)]
    for token in tokens:
        token.in_table = _in_table(sheet, token.box)
    _mark_tolerance_frames(sheet, tokens)
    if all(token.kind == "note" for token in tokens):
        return not_vector("The page has no size written as text: its dimensions were turned into outlines.", pages)
    stated, projection = _stated(lines)
    units = _set_units(sheet, tokens, lines, stated)  # every length value is in millimetres from here on
    dims, used = _dimensions(sheet, tokens, stated)
    leaders = _leaders(sheet, tokens, used)
    sections = _sections(sheet, tokens, views, used, leaders)
    _set_scales(views, dims, leaders, {t.id: t for t in tokens}, stated)

    for view in views:
        view["box"] = [_r(v) for v in view["box"]]
        view["segments"] = sum(1 for s in sheet.segments if s.view == view["id"])
        if view["scale"]["mmPerPt"] is not None:
            view["scale"]["mmPerPt"] = round(view["scale"]["mmPerPt"], 6)
    return {
        "version": SHEET_VERSION,
        "status": "ok",
        "pages": pages,
        "page": {"index": page_index, "width": _r(sheet.width), "height": _r(sheet.height)},
        "scale": {"text": stated["text"], "mmPerPt": round(stated["mmPerPt"], 6)} if stated else None,
        "projection": projection,
        "units": units,
        "views": views,
        "tables": [[_r(v) for v in box] for box in sheet.tables],
        "segments": [_segment_out(s) for s in sheet.segments],
        "tokens": [_token_out(t) for t in tokens],
        "dimensions": [{
            "id": d["id"], "token": d["token"], "kind": d["kind"], "view": d["view"],
            "x0": _r(d["a"][0]), "y0": _r(d["a"][1]), "x1": _r(d["b"][0]), "y1": _r(d["b"][1]),
            "span": _r(d["span"]), "mmPerPt": round(d["mmPerPt"], 6), "agrees": d.get("agrees"),
        } for d in dims],
        "leaders": [{
            "token": leader["token"], "x": _r(leader["tip"][0]), "y": _r(leader["tip"][1]),
            "target": leader["target"].id if leader["target"] is not None else None,
            **({"mmPerPt": round(leader["mmPerPt"], 6)} if "mmPerPt" in leader else {}),
            **({"agrees": leader["agrees"]} if "agrees" in leader else {}),
        } for leader in leaders],
        "sections": sections,
        "pictures": [[_r(v) for v in box] for box in pictures],
        "notes": sheet.notes,
    }
