from __future__ import annotations

import math
import re
from dataclasses import dataclass
from typing import Any, Optional

import pypdfium2 as pdfium
from shapely.geometry import Polygon

from drawing3d.sheet import read_sheet
from shared.pdf_text import PDFIUM_LOCK

FLAT_VERSION = "flat_v1"

Point = tuple[float, float]

_JOIN_PT = 0.75
_ARC_STEP_DEG = 3.0
_TEXT_MM = 1.2
_SIZE_SHARE = 0.002
_DIMENSION_REACH_PT = 120.0
_MIN_OUTLINE_MM = 3.0
_SAME_SCALE = 0.005
_FLAT_TITLE = re.compile(r"_FLAT\d*\b|\bFLAT\s*PATTERN\b|\bDEVELOPED\s*(?:VIEW|LENGTH|BLANK)\b|\bUITSLAG\b|\bABWICKLUNG\b",
                         re.IGNORECASE)


@dataclass
class _Edge:
    kind: str
    a: Point
    b: Point
    centre: Optional[Point] = None
    radius: float = 0.0
    a0: float = 0.0
    a1: float = 0.0

    def points(self, reverse: bool = False) -> list[Point]:
        if self.kind == "line":
            out = [self.a, self.b]
        else:
            cx, cy = self.centre  # type: ignore[misc]
            n = max(2, math.ceil((self.a1 - self.a0) / _ARC_STEP_DEG))
            out = [(cx + self.radius * math.cos(math.radians(self.a0 + (self.a1 - self.a0) * i / n)),
                    cy + self.radius * math.sin(math.radians(self.a0 + (self.a1 - self.a0) * i / n))) for i in range(n + 1)]
        return out[::-1] if reverse else out


@dataclass
class _Loop:
    edges: list[_Edge]
    points: list[Point]
    circle: Optional[tuple[Point, float]] = None

    @property
    def polygon(self) -> Polygon:
        return Polygon(self.points).buffer(0)


def _edges_of(segments: list[dict[str, Any]]) -> tuple[list[_Edge], list[_Edge]]:
    open_edges, circles = [], []
    for s in segments:
        if s["kind"] == "line":
            open_edges.append(_Edge("line", (s["x0"], s["y0"]), (s["x1"], s["y1"])))
        elif s["kind"] == "arc":
            open_edges.append(_Edge("arc", (s["x0"], s["y0"]), (s["x1"], s["y1"]), (s["cx"], s["cy"]), s["r"], s["a0"], s["a1"]))
        elif s["kind"] == "circle":
            circles.append(_Edge("circle", (s["cx"], s["cy"]), (s["cx"], s["cy"]), (s["cx"], s["cy"]), s["r"], 0.0, 360.0))
    return open_edges, circles


class _Nodes:
    def __init__(self, join: float = _JOIN_PT) -> None:
        self.join = join
        self.points: list[Point] = []
        self.grid: dict[tuple[int, int], list[int]] = {}

    def at(self, p: Point) -> int:
        cx, cy = int(p[0] // self.join), int(p[1] // self.join)
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for i in self.grid.get((cx + dx, cy + dy), []):
                    if math.dist(self.points[i], p) <= self.join:
                        return i
        self.points.append(p)
        self.grid.setdefault((cx, cy), []).append(len(self.points) - 1)
        return len(self.points) - 1


def _loops(edges: list[_Edge], circles: list[_Edge], join: float = _JOIN_PT) -> list[_Loop]:
    nodes = _Nodes(join)
    ends = [(nodes.at(e.a), nodes.at(e.b)) for e in edges]
    touching: dict[int, list[int]] = {}
    for i, (p, q) in enumerate(ends):
        touching.setdefault(p, []).append(i)
        touching.setdefault(q, []).append(i)
    loops: list[_Loop] = []
    seen: set[int] = set()
    for start in range(len(edges)):
        if start in seen or ends[start][0] == ends[start][1]:
            continue
        chain, node, edge, ok = [], ends[start][0], start, False
        visited: set[int] = set()
        while True:
            visited.add(edge)
            p, q = ends[edge]
            reverse = node != p
            chain.append((edge, reverse))
            node = p if reverse else q
            if len(touching.get(node, [])) != 2:
                break
            nxt = [i for i in touching[node] if i != edge]
            if not nxt:
                break
            edge = nxt[0]
            if edge == start:
                ok = True
                break
            if edge in visited:
                break
        seen |= visited
        if not ok or len(chain) < 2:
            continue
        points: list[Point] = []
        for i, reverse in chain:
            pts = edges[i].points(reverse)
            points.extend(pts if not points else pts[1:])
        loops.append(_Loop([edges[i] for i, _ in chain], points))
    for c in circles:
        loops.append(_Loop([c], c.points(), (c.centre, c.radius)))  # type: ignore[arg-type]
    return loops


def _to_mm(p: Point, origin: Point, mm_per_pt: float) -> Point:
    return ((p[0] - origin[0]) * mm_per_pt, (origin[1] - p[1]) * mm_per_pt)


def _r(v: float) -> float:
    return round(v, 3)


def _dxf(outer: _Loop, holes: list[_Loop], origin: Point, mm_per_pt: float) -> str:
    rows: list[str] = ["0", "SECTION", "2", "HEADER", "9", "$ACADVER", "1", "AC1009", "9", "$INSBASE", "10", "0.0", "20", "0.0",
                       "30", "0.0", "0", "ENDSEC", "0", "SECTION", "2", "ENTITIES"]

    def edge(e: _Edge, layer: str) -> None:
        if e.kind == "line":
            a, b = _to_mm(e.a, origin, mm_per_pt), _to_mm(e.b, origin, mm_per_pt)
            rows.extend(["0", "LINE", "8", layer, "10", f"{a[0]:.4f}", "20", f"{a[1]:.4f}", "30", "0.0",
                         "11", f"{b[0]:.4f}", "21", f"{b[1]:.4f}", "31", "0.0"])
            return
        c = _to_mm(e.centre, origin, mm_per_pt)  # type: ignore[arg-type]
        r = e.radius * mm_per_pt
        if e.kind == "circle":
            rows.extend(["0", "CIRCLE", "8", layer, "10", f"{c[0]:.4f}", "20", f"{c[1]:.4f}", "30", "0.0", "40", f"{r:.4f}"])
            return
        start, end = (-e.a1) % 360.0, (-e.a0) % 360.0
        rows.extend(["0", "ARC", "8", layer, "10", f"{c[0]:.4f}", "20", f"{c[1]:.4f}", "30", "0.0", "40", f"{r:.4f}",
                     "50", f"{start:.4f}", "51", f"{end:.4f}"])

    for e in outer.edges:
        edge(e, "OUTLINE")
    for hole in holes:
        for e in hole.edges:
            edge(e, "HOLES")
    rows.extend(["0", "ENDSEC", "0", "EOF"])
    return "\n".join(rows) + "\n"


def _printed_sizes(sheet: dict[str, Any]) -> list[dict[str, Any]]:
    tokens = {t["id"]: t for t in sheet["tokens"]}
    out = []
    for d in sheet["dimensions"]:
        token = tokens.get(d["token"])
        if token is None or token.get("value") is None or d["kind"] != "linear":
            continue
        horizontal = abs(d["x1"] - d["x0"]) >= abs(d["y1"] - d["y0"])
        out.append({"text": token["text"], "valueMm": token["value"], "along": "x" if horizontal else "y",
                    "view": d["view"], "agrees": d.get("agrees"), "x": (d["x0"] + d["x1"]) / 2.0, "y": (d["y0"] + d["y1"]) / 2.0})
    return out


def _size_checks(printed: list[dict[str, Any]], box: tuple[float, float, float, float], length: float,
                 width: float) -> list[dict[str, Any]]:
    x0, y0, x1, y1 = box
    margin = _DIMENSION_REACH_PT
    checks = []
    for p in printed:
        if not (x0 - margin <= p["x"] <= x1 + margin and y0 - margin <= p["y"] <= y1 + margin):
            continue
        extent = length if p["along"] == "x" else width
        if abs(p["valueMm"] - extent) <= max(0.06, _SIZE_SHARE * p["valueMm"]):
            checks.append({"text": p["text"], "valueMm": p["valueMm"], "along": p["along"], "measuredMm": _r(extent)})
    return checks


def _text_boxes(sheet: dict[str, Any]) -> list[tuple[float, float, float, float]]:
    return [tuple(t["box"]) for t in sheet["tokens"]]  # type: ignore[misc]


def _written(poly: Polygon, boxes: list[tuple[float, float, float, float]]) -> bool:
    x0, y0, x1, y1 = poly.bounds
    return any(b[0] - _JOIN_PT <= x0 and x1 <= b[2] + _JOIN_PT and b[1] - _JOIN_PT <= y0 and y1 <= b[3] + _JOIN_PT for b in boxes)


def _scale_of(sheet: dict[str, Any], view: dict[str, Any]) -> tuple[Optional[float], Optional[str]]:
    if view["scale"]["mmPerPt"]:
        return view["scale"]["mmPerPt"], view["scale"]["from"]
    x0, y0, x1, y1 = view["box"]
    across = []
    for d in sheet["dimensions"]:
        if not d.get("agrees") or d["kind"] != "linear":
            continue
        if abs(d["x1"] - d["x0"]) >= abs(d["y1"] - d["y0"]):
            ends, low, high = sorted((d["x0"], d["x1"])), x0, x1
        else:
            ends, low, high = sorted((d["y0"], d["y1"])), y0, y1
        if abs(ends[0] - low) <= _JOIN_PT * 2 and abs(ends[1] - high) <= _JOIN_PT * 2:
            across.append(d["mmPerPt"])
    if across:
        across.sort()
        return across[len(across) // 2], "dimensions_across"
    return _page_scale(sheet)


def _page_scale(sheet: dict[str, Any]) -> tuple[Optional[float], Optional[str]]:
    scales = sorted(v["scale"]["mmPerPt"] for v in sheet["views"] if v["scale"]["mmPerPt"])
    if not scales or scales[-1] > scales[0] * (1.0 + _SAME_SCALE):
        return None, None
    return scales[len(scales) // 2], "page_views"


def _candidate(sheet: dict[str, Any], view: dict[str, Any], page: int, flat_titled: bool) -> Optional[dict[str, Any]]:
    mm_per_pt, scale_from = _scale_of(sheet, view)
    if not mm_per_pt:
        return None
    segments = [s for s in sheet["segments"] if s["view"] == view["id"] and s["style"] == "visible"]
    edges, circles = _edges_of(segments)
    boxes = _text_boxes(sheet)
    loops = [lp for lp in _loops(edges, circles) if not lp.polygon.is_empty and not _written(lp.polygon, boxes)]
    if not loops:
        return None
    loops.sort(key=lambda lp: -lp.polygon.area)
    outer = loops[0]
    outer_polygon = outer.polygon
    ox0, oy0, ox1, oy1 = outer_polygon.bounds
    if outer.circle is not None or min(ox1 - ox0, oy1 - oy0) * mm_per_pt < _MIN_OUTLINE_MM:
        return None
    holes = []
    for lp in loops[1:]:
        poly = lp.polygon
        bx0, by0, bx1, by1 = poly.bounds
        if max(bx1 - bx0, by1 - by0) * mm_per_pt < _TEXT_MM:
            continue
        if outer_polygon.contains(poly):
            holes.append(lp)
    holes = [h for h in holes if not any(o is not h and o.polygon.contains(h.polygon) for o in holes)]
    x0, y0, x1, y1 = outer_polygon.bounds
    origin = (x0, y1)
    length, width = (x1 - x0) * mm_per_pt, (y1 - y0) * mm_per_pt
    area = outer_polygon.area * mm_per_pt ** 2
    hole_area = sum(h.polygon.area for h in holes) * mm_per_pt ** 2
    cut = (outer_polygon.length + sum(h.polygon.length for h in holes)) * mm_per_pt
    hole_out = []
    for h in holes:
        if h.circle is not None:
            c = _to_mm(h.circle[0], origin, mm_per_pt)
            hole_out.append({"kind": "circle", "x": _r(c[0]), "y": _r(c[1]), "diameterMm": _r(2.0 * h.circle[1] * mm_per_pt)})
        else:
            hb = h.polygon.bounds
            hole_out.append({"kind": "loop", "points": [[_r(v) for v in _to_mm(p, origin, mm_per_pt)] for p in h.points],
                             "lengthMm": _r((hb[2] - hb[0]) * mm_per_pt), "widthMm": _r((hb[3] - hb[1]) * mm_per_pt)})
    return {
        "page": page,
        "view": view["id"],
        "flatTitled": flat_titled,
        "mmPerPt": mm_per_pt,
        "scaleFrom": scale_from,
        "lengthMm": _r(length),
        "widthMm": _r(width),
        "areaMm2": _r(area),
        "netAreaMm2": _r(area - hole_area),
        "cutLengthMm": _r(cut),
        "pierceCount": len(holes),
        "outline": [[_r(v) for v in _to_mm(p, origin, mm_per_pt)] for p in outer.points],
        "holes": hole_out,
        "sizeChecks": _size_checks(_printed_sizes(sheet), (x0, y0, x1, y1), length, width),
        "dxf": _dxf(outer, holes, origin, mm_per_pt),
    }


def _page_count(pdf_bytes: bytes) -> int:
    with PDFIUM_LOCK:
        try:
            doc = pdfium.PdfDocument(pdf_bytes)
        except pdfium.PdfiumError as exc:
            raise ValueError("the file is not a PDF that can be read") from exc
        try:
            return len(doc)
        finally:
            doc.close()


def flat_patterns(pdf_bytes: bytes, max_pages: int = 8) -> dict[str, Any]:
    pages = _page_count(pdf_bytes)
    candidates: list[dict[str, Any]] = []
    unread: list[dict[str, Any]] = []
    for index in range(min(pages, max_pages)):
        sheet = read_sheet(pdf_bytes, index)
        if sheet["status"] != "ok":
            unread.append({"page": index + 1, "reason": sheet["reason"]})
            continue
        flat_titled = any(_FLAT_TITLE.search(t["text"]) for t in sheet["tokens"])
        for view in sheet["views"]:
            found = _candidate(sheet, view, index + 1, flat_titled)
            if found is not None:
                candidates.append(found)
    titled = [c for c in candidates if c["flatTitled"]]
    flat = max(titled, key=lambda c: c["areaMm2"]) if titled else None
    return {
        "version": FLAT_VERSION,
        "pages": pages,
        "flat": flat,
        "candidates": candidates,
        "unread": unread,
    }
