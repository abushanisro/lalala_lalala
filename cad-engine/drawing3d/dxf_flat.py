from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Any, Optional

from drawing3d.flat_pattern import _Edge, _loops

DXF_FLAT_VERSION = "dxf_flat_v1"

Point = tuple[float, float]

_UNITS = {1: ("inches", 25.4), 2: ("feet", 304.8), 4: ("millimetres", 1.0), 5: ("centimetres", 10.0), 6: ("metres", 1000.0)}
_MAX_BYTES = 30 * 1024 * 1024
_JOIN_MM = 0.05
_MIN_HOLE_MM = 0.3
_CURVE_STEPS = 72
_MAX_INSERT_DEPTH = 4
_BEND_LAYER = re.compile(r"BEND", re.IGNORECASE)
_SOLID_LINETYPES = {"", "BYLAYER", "BYBLOCK", "CONTINUOUS"}
_CURVE_TYPES = {"LINE", "ARC", "CIRCLE", "LWPOLYLINE", "POLYLINE", "ELLIPSE", "SPLINE"}
_IGNORED = {"TEXT", "MTEXT", "DIMENSION", "LEADER", "MLEADER", "HATCH", "POINT", "ATTDEF", "ATTRIB", "VIEWPORT",
            "SOLID", "TRACE", "3DFACE", "IMAGE", "WIPEOUT", "TOLERANCE", "SEQEND", "VERTEX", "XLINE", "RAY"}


@dataclass
class _Entity:
    kind: str
    codes: list[tuple[int, str]]
    vertices: list[list[tuple[int, str]]] = field(default_factory=list)

    def first(self, code: int, default: Optional[str] = None) -> Optional[str]:
        for c, v in self.codes:
            if c == code:
                return v
        return default

    def num(self, code: int, default: float = 0.0) -> float:
        v = self.first(code)
        try:
            return float(v) if v is not None else default
        except ValueError:
            return default

    def all(self, code: int) -> list[float]:
        out = []
        for c, v in self.codes:
            if c == code:
                try:
                    out.append(float(v))
                except ValueError:
                    pass
        return out


@dataclass
class _Affine:
    a: float = 1.0
    b: float = 0.0
    c: float = 0.0
    d: float = 1.0
    tx: float = 0.0
    ty: float = 0.0

    def point(self, p: Point) -> Point:
        return (self.a * p[0] + self.b * p[1] + self.tx, self.c * p[0] + self.d * p[1] + self.ty)

    def direction_deg(self, deg: float) -> float:
        x, y = math.cos(math.radians(deg)), math.sin(math.radians(deg))
        return math.degrees(math.atan2(self.c * x + self.d * y, self.a * x + self.b * y))

    @property
    def det(self) -> float:
        return self.a * self.d - self.b * self.c

    @property
    def scale(self) -> float:
        return math.sqrt(abs(self.det))

    @property
    def mirror(self) -> bool:
        return self.det < 0

    def then(self, outer: "_Affine") -> "_Affine":
        return _Affine(outer.a * self.a + outer.b * self.c, outer.a * self.b + outer.b * self.d,
                       outer.c * self.a + outer.d * self.c, outer.c * self.b + outer.d * self.d,
                       outer.a * self.tx + outer.b * self.ty + outer.tx, outer.c * self.tx + outer.d * self.ty + outer.ty)


def _scaled(k: float) -> _Affine:
    return _Affine(k, 0.0, 0.0, k)


def _insert(e: "_Entity", base: Point) -> _Affine:
    sx, sy, rot = e.num(41, 1.0), e.num(42, 1.0), math.radians(e.num(50))
    cos, sin = math.cos(rot), math.sin(rot)
    local = _Affine(1.0, 0.0, 0.0, 1.0, -base[0], -base[1]).then(_Affine(sx, 0.0, 0.0, sy))
    return local.then(_Affine(cos, -sin, sin, cos, e.num(10), e.num(20)))


def _decode(data: bytes) -> str:
    if data.startswith(b"AutoCAD Binary DXF"):
        raise ValueError("the DXF is a binary DXF: save it as an ASCII DXF")
    for encoding in ("utf-8", "cp1252"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise ValueError("the DXF is not text")


def _pairs(text: str) -> list[tuple[int, str]]:
    lines = text.splitlines()
    out: list[tuple[int, str]] = []
    for i in range(0, len(lines) - 1, 2):
        try:
            code = int(lines[i].strip())
        except ValueError as exc:
            raise ValueError("the file is not a DXF: its group codes cannot be read") from exc
        out.append((code, lines[i + 1].strip()))
    if not out:
        raise ValueError("the file is empty")
    return out


def _sections(pairs: list[tuple[int, str]]) -> dict[str, list[tuple[int, str]]]:
    sections: dict[str, list[tuple[int, str]]] = {}
    i = 0
    while i < len(pairs):
        if pairs[i] == (0, "SECTION") and i + 1 < len(pairs) and pairs[i + 1][0] == 2:
            name, j = pairs[i + 1][1].upper(), i + 2
            while j < len(pairs) and pairs[j] != (0, "ENDSEC"):
                j += 1
            sections[name] = pairs[i + 2:j]
            i = j
        i += 1
    return sections


def _entities(pairs: list[tuple[int, str]]) -> list[_Entity]:
    out: list[_Entity] = []
    for c, v in pairs:
        if c == 0:
            out.append(_Entity(v.upper(), []))
        elif out:
            out[-1].codes.append((c, v))
    merged: list[_Entity] = []
    for e in out:
        if e.kind == "VERTEX" and merged and merged[-1].kind == "POLYLINE":
            merged[-1].vertices.append(e.codes)
        elif e.kind != "SEQEND":
            merged.append(e)
    return merged


def _units(header: list[tuple[int, str]]) -> tuple[str, float, bool]:
    for i, (c, v) in enumerate(header):
        if c == 9 and v.upper() == "$INSUNITS" and i + 1 < len(header):
            try:
                code = int(float(header[i + 1][1]))
            except ValueError:
                break
            if code in _UNITS:
                name, scale = _UNITS[code]
                return name, scale, True
            break
    return "not stated", 1.0, False


def _layer_linetypes(tables: list[tuple[int, str]]) -> dict[str, str]:
    out: dict[str, str] = {}
    for e in _entities(tables):
        if e.kind == "LAYER":
            name = e.first(2)
            if name is not None:
                out[name] = (e.first(6) or "").upper()
    return out


def _blocks(section: list[tuple[int, str]]) -> dict[str, tuple[Point, list[_Entity]]]:
    blocks: dict[str, tuple[Point, list[_Entity]]] = {}
    current: Optional[tuple[str, Point, list[_Entity]]] = None
    for e in _entities(section):
        if e.kind == "BLOCK":
            current = (e.first(2) or "", (e.num(10), e.num(20)), [])
        elif e.kind == "ENDBLK":
            if current is not None:
                blocks[current[0]] = (current[1], current[2])
            current = None
        elif current is not None:
            current[2].append(e)
    return blocks


def _ocs(e: _Entity) -> _Affine:
    return _Affine(-1.0, 0.0, 0.0, 1.0) if e.num(230, 1.0) < 0 else _Affine()


def _arc_edge(t: _Affine, centre: Point, r: float, a0: float, a1: float) -> _Edge:
    a0, a1 = t.direction_deg(a0), t.direction_deg(a1)
    if t.mirror:
        a0, a1 = a1, a0
    while a1 <= a0:
        a1 += 360.0
    c = t.point(centre)
    radius = r * t.scale
    start = (c[0] + radius * math.cos(math.radians(a0)), c[1] + radius * math.sin(math.radians(a0)))
    end = (c[0] + radius * math.cos(math.radians(a1)), c[1] + radius * math.sin(math.radians(a1)))
    return _Edge("arc", start, end, c, radius, a0, a1)


def _bulge_edge(t: _Affine, p: Point, q: Point, bulge: float) -> _Edge:
    chord = math.dist(p, q)
    included = 4.0 * math.atan(bulge)
    mx, my = (p[0] + q[0]) / 2.0, (p[1] + q[1]) / 2.0
    h = (chord / 2.0) * (1.0 - bulge * bulge) / (2.0 * bulge)
    nx, ny = -(q[1] - p[1]) / chord, (q[0] - p[0]) / chord
    centre = (mx + h * nx, my + h * ny)
    r = abs(chord / (2.0 * math.sin(included / 2.0)))
    start, end = (p, q) if bulge > 0 else (q, p)
    a0 = math.degrees(math.atan2(start[1] - centre[1], start[0] - centre[0]))
    a1 = math.degrees(math.atan2(end[1] - centre[1], end[0] - centre[0]))
    return _arc_edge(t, centre, r, a0, a1)


def _line_edges(t: _Affine, points: list[Point], closed: bool) -> list[_Edge]:
    pts = [t.point(p) for p in points]
    if closed and len(pts) > 2:
        pts.append(pts[0])
    return [_Edge("line", a, b) for a, b in zip(pts, pts[1:]) if math.dist(a, b) > 1e-9]


def _poly_edges(t: _Affine, vertices: list[tuple[Point, float]], closed: bool) -> list[_Edge]:
    edges: list[_Edge] = []
    count = len(vertices)
    for i in range(count if closed else count - 1):
        (p, bulge), (q, _) = vertices[i], vertices[(i + 1) % count]
        if math.dist(p, q) <= 1e-9:
            continue
        if abs(bulge) > 1e-9:
            edges.append(_bulge_edge(t, p, q, bulge))
        else:
            edges.extend(_line_edges(t, [p, q], False))
    return edges


def _lwpolyline_vertices(e: _Entity) -> list[tuple[Point, float]]:
    out: list[list[float]] = []
    for c, v in e.codes:
        try:
            value = float(v)
        except ValueError:
            continue
        if c == 10:
            out.append([value, 0.0, 0.0])
        elif c == 20 and out:
            out[-1][1] = value
        elif c == 42 and out:
            out[-1][2] = value
    return [((x, y), b) for x, y, b in out]


def _polyline_vertices(e: _Entity) -> list[tuple[Point, float]]:
    out = []
    for codes in e.vertices:
        v = _Entity("VERTEX", codes)
        out.append(((v.num(10), v.num(20)), v.num(42)))
    return out


def _ellipse_points(e: _Entity) -> list[Point]:
    cx, cy, mx, my = e.num(10), e.num(20), e.num(11), e.num(21)
    ratio, t0, t1 = e.num(40, 1.0), e.num(41, 0.0), e.num(42, 2.0 * math.pi)
    while t1 <= t0:
        t1 += 2.0 * math.pi
    nx, ny = -my * ratio, mx * ratio
    return [(cx + math.cos(t) * mx + math.sin(t) * nx, cy + math.cos(t) * my + math.sin(t) * ny)
            for t in (t0 + (t1 - t0) * i / _CURVE_STEPS for i in range(_CURVE_STEPS + 1))]


def _de_boor(degree: int, knots: list[float], ctrl: list[Point], weights: list[float], u: float) -> Point:
    n = len(ctrl) - 1
    k = degree
    span = k
    while span < n and knots[span + 1] <= u:
        span += 1
    d = [(ctrl[j][0] * weights[j], ctrl[j][1] * weights[j], weights[j]) for j in range(span - k, span + 1)]
    for r in range(1, k + 1):
        for j in range(k, r - 1, -1):
            i = span - k + j
            denom = knots[i + k + 1 - r] - knots[i]
            a = 0.0 if denom == 0 else (u - knots[i]) / denom
            d[j] = tuple((1.0 - a) * d[j - 1][m] + a * d[j][m] for m in range(3))  # type: ignore[assignment]
    x, y, w = d[k]
    return (x / w, y / w)


def _spline_points(e: _Entity) -> tuple[list[Point], bool]:
    degree = int(e.num(71, 3))
    knots = e.all(40)
    xs, ys = e.all(10), e.all(20)
    ctrl = list(zip(xs, ys))
    weights = e.all(41) or [1.0] * len(ctrl)
    if ctrl and len(knots) == len(ctrl) + degree + 1 and len(weights) == len(ctrl) and degree >= 1:
        lo, hi = knots[degree], knots[len(ctrl)]
        steps = max(_CURVE_STEPS, 8 * len(ctrl))
        pts = [_de_boor(degree, knots, ctrl, weights, lo + (hi - lo) * i / steps) for i in range(steps)]
        pts.append(ctrl[-1] if knots[-1] == hi else _de_boor(degree, knots, ctrl, weights, hi - 1e-12 * max(1.0, abs(hi))))
        return pts, True
    fit = list(zip(e.all(11), e.all(21)))
    return fit, False


@dataclass
class _Read:
    edges: list[_Edge] = field(default_factory=list)
    circles: list[_Edge] = field(default_factory=list)
    bend_lines: list[float] = field(default_factory=list)
    unread: dict[str, int] = field(default_factory=dict)
    approximated: int = 0

    def skip(self, what: str) -> None:
        self.unread[what] = self.unread.get(what, 0) + 1


def _is_bend(layer: str) -> bool:
    return bool(_BEND_LAYER.search(layer))


def _walk(entities: list[_Entity], t: _Affine, blocks: dict[str, tuple[Point, list[_Entity]]],
          linetypes: dict[str, str], read: _Read, depth: int) -> None:
    for e in entities:
        layer = e.first(8) or "0"
        linetype = (e.first(6) or "BYLAYER").upper()
        if linetype == "BYLAYER":
            linetype = linetypes.get(layer, "")
        if e.kind == "INSERT":
            name = e.first(2) or ""
            if depth >= _MAX_INSERT_DEPTH or name not in blocks:
                read.skip("block references")
                continue
            sx, sy = e.num(41, 1.0), e.num(42, 1.0)
            if abs(abs(sx) - abs(sy)) > 1e-9 or int(e.num(70, 1)) > 1 or int(e.num(71, 1)) > 1:
                read.skip("stretched or arrayed block references")
                continue
            base, inner = blocks[name]
            _walk(inner, _insert(e, base).then(t), blocks, linetypes, read, depth + 1)
            continue
        if e.kind in _IGNORED:
            continue
        if e.kind not in _CURVE_TYPES:
            read.skip(e.kind.lower())
            continue
        if e.kind == "LINE" and _is_bend(layer):
            a, b = t.point((e.num(10), e.num(20))), t.point((e.num(11), e.num(21)))
            read.bend_lines.append(math.dist(a, b))
            continue
        if _is_bend(layer) or linetype not in _SOLID_LINETYPES:
            continue
        ocs = _ocs(e).then(t)
        if e.kind == "LINE":
            read.edges.extend(_line_edges(t, [(e.num(10), e.num(20)), (e.num(11), e.num(21))], False))
        elif e.kind == "CIRCLE":
            c = ocs.point((e.num(10), e.num(20)))
            r = e.num(40) * ocs.scale
            if r > 0:
                read.circles.append(_Edge("circle", c, c, c, r, 0.0, 360.0))
        elif e.kind == "ARC":
            if e.num(40) > 0:
                read.edges.append(_arc_edge(ocs, (e.num(10), e.num(20)), e.num(40), e.num(50), e.num(51)))
        elif e.kind == "LWPOLYLINE":
            read.edges.extend(_poly_edges(ocs, _lwpolyline_vertices(e), bool(int(e.num(70)) & 1)))
        elif e.kind == "POLYLINE":
            flags = int(e.num(70))
            if flags & (8 | 16 | 64):
                read.skip("3D polylines and meshes")
                continue
            read.edges.extend(_poly_edges(ocs, _polyline_vertices(e), bool(flags & 1)))
        elif e.kind == "ELLIPSE":
            read.edges.extend(_line_edges(t, _ellipse_points(e), False))
        elif e.kind == "SPLINE":
            pts, exact = _spline_points(e)
            if len(pts) < 2:
                read.skip("splines with no points")
                continue
            if not exact:
                read.approximated += 1
            read.edges.extend(_line_edges(t, pts, bool(int(e.num(70)) & 1)))


def _r(v: float) -> float:
    return round(v, 3)


def _failed(why: str, units: tuple[str, bool]) -> dict[str, Any]:
    return {"version": DXF_FLAT_VERSION, "ok": False, "why": why, "units": {"unit": units[0], "stated": units[1]},
            "lengthMm": 0.0, "widthMm": 0.0, "areaMm2": 0.0, "netAreaMm2": 0.0, "cutLengthMm": 0.0,
            "pierceCount": 0, "outline": None, "holes": [], "bendLinesMm": [], "unread": []}


def dxf_flat(data: bytes) -> dict[str, Any]:
    if len(data) > _MAX_BYTES:
        raise ValueError("the DXF is larger than 30 MB")
    sections = _sections(_pairs(_decode(data)))
    unit, scale, stated = _units(sections.get("HEADER", []))
    units = (unit, stated)
    if "ENTITIES" not in sections:
        return _failed("it has no ENTITIES section", units)
    read = _Read()
    _walk(_entities(sections["ENTITIES"]), _scaled(scale), _blocks(sections.get("BLOCKS", [])),
          _layer_linetypes(sections.get("TABLES", [])), read, 0)
    loops = [lp for lp in _loops(read.edges, read.circles, _JOIN_MM) if not lp.polygon.is_empty and lp.polygon.area > 0]
    if not loops:
        return _failed("no closed outline was found in it", units)
    loops.sort(key=lambda lp: -lp.polygon.area)
    outer = loops[0]
    shape = outer.polygon
    inside = [lp for lp in loops[1:] if shape.contains(lp.polygon)]
    apart = [lp for lp in loops[1:] if not shape.contains(lp.polygon) and not shape.intersects(lp.polygon)]
    if apart:
        return _failed(f"it holds {len(apart) + 1} separate outlines, not one flat blank", units)
    nested = [h for h in inside if any(o is not h and o.polygon.contains(h.polygon) for o in inside)]
    if nested:
        return _failed("it holds outlines inside cut-outs: it is a drawing or a nest, not one flat blank", units)
    holes = [h for h in inside if max(h.polygon.bounds[2] - h.polygon.bounds[0], h.polygon.bounds[3] - h.polygon.bounds[1]) >= _MIN_HOLE_MM]
    x0, y0, x1, y1 = shape.bounds
    hole_out = []
    for h in holes:
        if h.circle is not None:
            (cx, cy), r = h.circle
            hole_out.append({"kind": "circle", "x": _r(cx - x0), "y": _r(cy - y0), "diameterMm": _r(2.0 * r)})
        else:
            hx0, hy0, hx1, hy1 = h.polygon.bounds
            hole_out.append({"kind": "loop", "points": [[_r(px - x0), _r(py - y0)] for px, py in h.points],
                             "lengthMm": _r(hx1 - hx0), "widthMm": _r(hy1 - hy0)})
    area = shape.area
    unread = [f"{n} {what}" for what, n in sorted(read.unread.items())]
    if read.approximated:
        unread.append(f"{read.approximated} splines given only by fit points (drawn through them)")
    return {
        "version": DXF_FLAT_VERSION,
        "ok": True,
        "why": "",
        "units": {"unit": unit, "stated": stated},
        "lengthMm": _r(x1 - x0),
        "widthMm": _r(y1 - y0),
        "areaMm2": _r(area),
        "netAreaMm2": _r(area - sum(h.polygon.area for h in holes)),
        "cutLengthMm": _r(shape.length + sum(h.polygon.length for h in holes)),
        "pierceCount": len(holes),
        "outline": [[_r(px - x0), _r(py - y0)] for px, py in outer.points],
        "holes": hole_out,
        "bendLinesMm": [_r(b) for b in read.bend_lines],
        "unread": unread,
    }
