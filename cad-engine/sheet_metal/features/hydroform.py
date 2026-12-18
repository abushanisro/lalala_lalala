from __future__ import annotations

import logging
import math
from typing import Any, Dict, Iterable, List, Optional, Sequence, Set, Tuple

from sheet_metal.features.drawn_shell import (
    _ANG_TOL,
    _POS_TOL,
    SILHOUETTE_DEFLECTION_MM,
    _cross,
    _dot,
    _min_width_2d,
    _same_axis,
    _unit,
    region_measures,
)
from shared.casting_geometry import projected_outline

logger = logging.getLogger(__name__)

VERSION = "hf_v1"

EDGE_DEFLECTION_MM = 0.001
LOOP_DEFLECTION_MM = 0.01
OUTLINE_DEFLECTION_MM = 0.01
PERPENDICULAR_TOL = 0.05
FULL_TURN_TOL_RAD = 1e-3
SLOT_ASPECT = 2.5
CIRCLE_POINTS = 360

Vec = Tuple[float, float, float]


def _face_index_map(shape: Any) -> Any:
    from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopTools import TopTools_IndexedMapOfShape  # type: ignore

    fmap = TopTools_IndexedMapOfShape()
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    while exp.More():
        fmap.Add(exp.Current())
        exp.Next()
    return fmap


def _edge_face_map(shape: Any) -> Any:
    from OCC.Core.TopAbs import TopAbs_EDGE, TopAbs_FACE  # type: ignore
    from OCC.Core.TopExp import topexp  # type: ignore
    from OCC.Core.TopTools import TopTools_IndexedDataMapOfShapeListOfShape  # type: ignore

    emap = TopTools_IndexedDataMapOfShapeListOfShape()
    topexp.MapShapesAndAncestors(shape, TopAbs_EDGE, TopAbs_FACE, emap)
    return emap


def _edges(shape: Any) -> List[Any]:
    from OCC.Core.BRep import BRep_Tool  # type: ignore
    from OCC.Core.TopAbs import TopAbs_EDGE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore

    out = []
    exp = TopExp_Explorer(shape, TopAbs_EDGE)
    while exp.More():
        e = topods.Edge(exp.Current())
        if not BRep_Tool.Degenerated(e):
            out.append(e)
        exp.Next()
    return out


def _wires(face: Any) -> List[Any]:
    from OCC.Core.TopAbs import TopAbs_WIRE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore

    out = []
    exp = TopExp_Explorer(face, TopAbs_WIRE)
    while exp.More():
        out.append(topods.Wire(exp.Current()))
        exp.Next()
    return out


def _across(edge: Any, emap: Any, fmap: Any) -> Set[int]:
    from OCC.Core.TopTools import TopTools_ListIteratorOfListOfShape  # type: ignore

    out: Set[int] = set()
    if not emap.Contains(edge):
        return out
    it = TopTools_ListIteratorOfListOfShape(emap.FindFromKey(edge))
    while it.More():
        j = fmap.FindIndex(it.Value()) - 1
        if j >= 0:
            out.add(j)
        it.Next()
    return out


def _length(shape: Any) -> float:
    from OCC.Core.BRepGProp import brepgprop  # type: ignore
    from OCC.Core.GProp import GProp_GProps  # type: ignore

    props = GProp_GProps()
    brepgprop.LinearProperties(shape, props)
    return props.Mass()


def _edge_points(edge: Any, deflection: float) -> List[Vec]:
    from OCC.Core.BRepAdaptor import BRepAdaptor_Curve  # type: ignore
    from OCC.Core.GCPnts import GCPnts_QuasiUniformDeflection  # type: ignore
    from OCC.Core.TopAbs import TopAbs_REVERSED  # type: ignore

    curve = BRepAdaptor_Curve(edge)
    sampler = GCPnts_QuasiUniformDeflection(curve, deflection)
    if sampler.IsDone() and sampler.NbPoints() >= 2:
        pts = [sampler.Value(i) for i in range(1, sampler.NbPoints() + 1)]
    else:
        pts = [curve.Value(curve.FirstParameter()), curve.Value(curve.LastParameter())]
    out = [(p.X(), p.Y(), p.Z()) for p in pts]
    return out[::-1] if edge.Orientation() == TopAbs_REVERSED else out


def _vector_area(edges: Iterable[Any], deflection: float) -> Tuple[Vec, List[Vec]]:
    ax = ay = az = 0.0
    pts_all: List[Vec] = []
    for e in edges:
        pts = _edge_points(e, deflection)
        pts_all.extend(pts)
        for p, q in zip(pts, pts[1:]):
            ax += p[1] * q[2] - p[2] * q[1]
            ay += p[2] * q[0] - p[0] * q[2]
            az += p[0] * q[1] - p[1] * q[0]
    return (ax / 2.0, ay / 2.0, az / 2.0), pts_all


def _norm(v: Vec) -> float:
    return math.sqrt(_dot(v, v))


def _plane_frame(normal: Vec) -> Tuple[Vec, Vec]:
    from shared.casting_geometry import _plane_basis

    return _plane_basis(normal)  # type: ignore[return-value]


def _is_solid(shape: Any) -> bool:
    from OCC.Core.TopAbs import TopAbs_SOLID  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore

    return TopExp_Explorer(shape, TopAbs_SOLID).More()


def _rect_sides(geometry: Any) -> Tuple[float, float]:
    import shapely  # type: ignore

    rect = shapely.minimum_rotated_rectangle(geometry)
    coords = list(rect.exterior.coords) if hasattr(rect, "exterior") else list(rect.coords)
    if len(coords) < 3:
        span = rect.length if hasattr(rect, "length") else 0.0
        return span, 0.0
    a = math.dist(coords[0], coords[1])
    b = math.dist(coords[1], coords[2])
    return max(a, b), min(a, b)


def _filled(geometry: Any) -> Any:
    from shapely.geometry import Polygon  # type: ignore
    from shapely.ops import unary_union  # type: ignore

    parts = list(geometry.geoms) if hasattr(geometry, "geoms") else [geometry]
    return unary_union([Polygon(p.exterior) for p in parts if hasattr(p, "exterior")])


def _r(x: Optional[float], nd: int) -> Optional[float]:
    return None if x is None else round(float(x), nd)


def _components(ids: Iterable[int], adjacency: Dict[int, set]) -> List[Set[int]]:
    pool = set(ids)
    out: List[Set[int]] = []
    while pool:
        start = pool.pop()
        comp = {start}
        stack = [start]
        while stack:
            i = stack.pop()
            for j in adjacency.get(i, ()):
                if j in pool:
                    pool.discard(j)
                    comp.add(j)
                    stack.append(j)
        out.append(comp)
    return out


def _split_drawn_region(region: Set[int], main_ids: Set[int], dom_wire_across: List[List[Set[int]]], adjacency: Dict[int, set],
                        partners: Dict[int, List[int]], is_main_plane) -> Tuple[Set[int], List[Set[int]]]:
    form: Set[int] = set()
    flange_parts: List[Set[int]] = []
    joined = {i: set(adjacency.get(i, ())) | set(partners.get(i, ())) for i in region}
    for comp in _components(region, joined):
        touches = any(adjacency.get(i, set()) & main_ids for i in comp)
        closes = False
        for wire in dom_wire_across:
            relevant = [acr for acr in wire if acr and not any(is_main_plane(j) for j in acr)]
            if relevant and all(acr & comp for acr in relevant):
                closes = True
                break
        if closes or not touches:
            form |= comp
        else:
            flange_parts.append(comp)
    return form, flange_parts


def _curved_flanges(part: Set[int], by_index: Dict[int, Dict[str, Any]], normal: Vec, main_ids: Set[int],
                    adjacency: Dict[int, set], fmap: Any, emap: Any) -> List[Dict[str, Any]]:
    tori = [by_index[i] for i in sorted(part)
            if by_index[i]["kind"] == "torus" and abs(abs(_dot(by_index[i]["dir"], normal)) - 1.0) <= _ANG_TOL]
    groups: List[List[Dict[str, Any]]] = []
    for t in tori:
        for g in groups:
            if _same_axis(g[0]["dir"], g[0]["point"], t["dir"], t["point"]) and abs(g[0]["major"] - t["major"]) <= _POS_TOL:
                g.append(t)
                break
        else:
            groups.append([t])
    out: List[Dict[str, Any]] = []
    for g in groups:
        ids = {t["index"] for t in g}
        if not any(adjacency.get(i, set()) & main_ids for i in ids):
            continue
        edge_len = 0.0
        for m in main_ids:
            shared = sum(_length(e) for e in _edges(by_index[m]["face"]) if _across(e, emap, fmap) & ids)
            edge_len = max(edge_len, shared)
        walls = [by_index[i] for i in sorted(part)
                 if by_index[i]["kind"] in ("cylinder", "cone") and adjacency.get(i, set()) & ids
                 and _same_axis(g[0]["dir"], g[0]["point"], by_index[i]["dir"], by_index[i]["point"])]
        if walls:
            w = walls[0]
            angle = 90.0 if w["kind"] == "cylinder" else 90.0 - math.degrees(abs(w["adaptor"].Cone().SemiAngle()))
            height: Optional[float] = max(abs(x["adaptor"].LastVParameter() - x["adaptor"].FirstVParameter()) for x in walls)
        else:
            angle = math.degrees(max(abs(t["adaptor"].LastVParameter() - t["adaptor"].FirstVParameter()) for t in g))
            height = None
        out.append({
            "kind": "curved",
            "angle_deg": round(angle, 2),
            "length_mm": round(edge_len, 2),
            "height_mm": _r(height, 2),
            "edge_radius_mm": round(g[0]["major"], 2),
            "face_ids": sorted(ids | {w["index"] for w in walls}),
        })
    return out


def _face_distances(start: Iterable[int], adjacency: Dict[int, set]) -> Dict[int, int]:
    dist = {i: 0 for i in start}
    frontier = list(dist)
    while frontier:
        nxt = []
        for i in frontier:
            for j in adjacency.get(i, ()):
                if j not in dist:
                    dist[j] = dist[i] + 1
                    nxt.append(j)
        frontier = nxt
    return dist


def _straight_leg(bend: Dict[str, Any], by_index: Dict[int, Dict[str, Any]], twinned: Set[int], fmap: Any,
                  dist: Dict[int, int]) -> Optional[float]:
    from OCC.Core.BRepTools import breptools  # type: ignore

    axis = _unit(tuple(bend["dir"]))
    walls = []
    for f in bend.get("neighbor_faces") or []:
        rec = by_index.get(fmap.FindIndex(f) - 1)
        if rec and rec["index"] in twinned and rec["kind"] == "plane" and abs(_dot(rec["dir"], axis)) < PERPENDICULAR_TOL:
            walls.append(rec)
    sides: List[List[Dict[str, Any]]] = []
    for w in walls:
        for s in sides:
            if abs(abs(_dot(s[0]["dir"], w["dir"])) - 1.0) <= _ANG_TOL:
                s.append(w)
                break
        else:
            sides.append([w])
    if len(sides) != 2:
        return None
    d0 = min(dist.get(w["index"], math.inf) for w in sides[0])
    d1 = min(dist.get(w["index"], math.inf) for w in sides[1])
    if d0 == d1:
        return None
    far = sides[1] if d0 < d1 else sides[0]
    across = _unit(_cross(axis, far[0]["dir"]))
    leg = 0.0
    for w in far:
        pts = [p for e in _edges(breptools.OuterWire(w["face"])) for p in _edge_points(e, OUTLINE_DEFLECTION_MM)]
        if pts:
            along = [_dot(p, across) for p in pts]
            leg = max(leg, max(along) - min(along))
    return leg


def _holes(shape: Any, sheet_faces: Dict[str, Any], fmap: Any, emap: Any, dominant_face: Any, dom: int, main_ids: Set[int],
           normal: Vec) -> List[Dict[str, Any]]:
    import shapely  # type: ignore
    from OCC.Core.BRep import BRep_Builder  # type: ignore
    from OCC.Core.BRepExtrema import BRepExtrema_DistShapeShape  # type: ignore
    from OCC.Core.BRepTools import breptools  # type: ignore
    from OCC.Core.TopAbs import TopAbs_VERTEX  # type: ignore
    from OCC.Core.TopExp import topexp  # type: ignore
    from OCC.Core.TopoDS import TopoDS_Compound  # type: ignore
    from OCC.Core.TopTools import TopTools_IndexedMapOfShape  # type: ignore

    by_index, twinned, adjacency = sheet_faces["by_index"], sheet_faces["twinned"], sheet_faces["adjacency"]
    vmap = TopTools_IndexedMapOfShape()
    topexp.MapShapes(shape, TopAbs_VERTEX, vmap)

    candidates = []
    for comp in _components((i for i in by_index if i not in twinned), adjacency):
        boundary: List[Tuple[Any, int]] = []
        for i in comp:
            for e in _edges(by_index[i]["face"]):
                for j in _across(e, emap, fmap) - {i}:
                    if j in twinned:
                        boundary.append((e, j))
        if not boundary:
            continue
        parent = list(range(len(boundary)))

        def find(a: int) -> int:
            while parent[a] != a:
                parent[a] = parent[parent[a]]
                a = parent[a]
            return a

        ends = [(vmap.FindIndex(topexp.FirstVertex(e)), vmap.FindIndex(topexp.LastVertex(e))) for e, _ in boundary]
        first_at: Dict[int, int] = {}
        for k, (a, b) in enumerate(ends):
            for vid in (a, b):
                if vid in first_at:
                    parent[find(k)] = find(first_at[vid])
                else:
                    first_at[vid] = k
        loops: Dict[int, List[int]] = {}
        for k in range(len(boundary)):
            loops.setdefault(find(k), []).append(k)
        closed = True
        measured = []
        for members in loops.values():
            degree: Dict[int, int] = {}
            for k in members:
                for vid in ends[k]:
                    degree[vid] = degree.get(vid, 0) + 1
            if any(d % 2 for d in degree.values()):
                closed = False
                break
            vec, pts = _vector_area((boundary[k][0] for k in members), LOOP_DEFLECTION_MM)
            measured.append({
                "area": _norm(vec), "vec": vec, "pts": pts,
                "perimeter": sum(_length(boundary[k][0]) for k in members),
                "edge_skins": [boundary[k] for k in members], "skins": {boundary[k][1] for k in members},
            })
        if closed and measured:
            candidates.append((comp, measured))
    if not candidates:
        return []
    outer = max(range(len(candidates)), key=lambda c: max(m["area"] for m in candidates[c][1]))

    holes: List[Dict[str, Any]] = []
    for c, (comp, loops_m) in enumerate(candidates):
        if c == outer or len(loops_m) != 2:
            continue
        rep = min(loops_m, key=lambda m: m["area"])
        skins = set().union(*(m["skins"] for m in loops_m))
        in_flat = any(by_index[j]["kind"] == "plane" and abs(abs(_dot(by_index[j]["dir"], normal)) - 1.0) <= _ANG_TOL for j in skins)
        on_main = bool(skins & main_ids)

        diameter = None
        area = None
        cyls = sorted((by_index[i] for i in comp if by_index[i]["kind"] == "cylinder"), key=lambda r: r["radius"])
        if cyls:
            bore = [r for r in cyls if abs(r["radius"] - cyls[0]["radius"]) <= _POS_TOL
                    and _same_axis(cyls[0]["dir"], cyls[0]["point"], r["dir"], r["point"])]
            sweep = sum(abs(r["adaptor"].LastUParameter() - r["adaptor"].FirstUParameter()) for r in bore)
            if sweep >= 2.0 * math.pi - FULL_TURN_TOL_RAD:
                diameter = 2.0 * cyls[0]["radius"]
                if all(by_index[j]["kind"] == "plane" and abs(abs(_dot(by_index[j]["dir"], cyls[0]["dir"])) - 1.0) <= _ANG_TOL
                       for j in rep["skins"]):
                    area = math.pi * cyls[0]["radius"] ** 2
        if area is None:
            area = _norm(_vector_area((e for e, _s in rep["edge_skins"]), EDGE_DEFLECTION_MM)[0])
        if diameter is not None:
            kind = "SimpleHole"
        else:
            n = _unit(rep["vec"]) if rep["area"] > 0 else normal
            u, v = _plane_frame(n)
            long_side, short_side = _rect_sides(shapely.MultiPoint([(_dot(p, u), _dot(p, v)) for p in rep["pts"]]))
            kind = "Slot" if short_side > 0 and long_side / short_side >= SLOT_ASPECT else "ComplexHole"

        edge_distance = None
        if on_main:
            for m in [dom] + sorted(main_ids - {dom}):
                edges = [e for lm in loops_m for e, s in lm["edge_skins"] if s == m]
                if not edges:
                    continue
                comp_shape = TopoDS_Compound()
                builder = BRep_Builder()
                builder.MakeCompound(comp_shape)
                for e in edges:
                    builder.Add(comp_shape, e)
                face = dominant_face if m == dom else by_index[m]["face"]
                ext = BRepExtrema_DistShapeShape(comp_shape, breptools.OuterWire(face))
                if ext.IsDone() and ext.NbSolution() > 0:
                    edge_distance = ext.Value()
                break

        holes.append({
            "feature_type": kind,
            "diameter_mm": _r(diameter, 2),
            "perimeter_mm": round(rep["perimeter"], 2),
            "area_mm2": round(area, 1),
            "in_flat": in_flat,
            "on_main_surface": on_main,
            "edge_distance_mm": _r(edge_distance, 2),
            "face_ids": sorted(comp),
        })
    holes.sort(key=lambda h: h["face_ids"][0])
    return holes


def _outline_measures(polygon: Any) -> Dict[str, Any]:
    import shapely  # type: ignore

    length, width = _rect_sides(polygon)
    return {
        "perimeter_mm": round(polygon.exterior.length, 2),
        "length_mm": round(length, 2),
        "width_mm": round(width, 2),
        "circumscribed_diameter_mm": round(2.0 * shapely.minimum_bounding_radius(polygon), 2),
        "outline_points_mm": [[round(x, 3), round(y, 3)] for x, y in polygon.exterior.coords],
    }


def _is_round(polygon: Any) -> Optional[Tuple[Tuple[float, float], float]]:
    c = polygon.centroid
    radii = [math.hypot(x - c.x, y - c.y) for x, y in polygon.exterior.coords]
    r = max(radii)
    if r <= 0:
        return None
    dev = 2.0 * SILHOUETTE_DEFLECTION_MM
    if r - min(radii) > dev:
        return None
    if polygon.area < math.pi * r * r * (1.0 - 2.0 * dev / r):
        return None
    return (c.x, c.y), r


def _drawn_blank(outline: Any, area_mm2: float, hole_area_mm2: float) -> Dict[str, Any]:
    from shapely import affinity  # type: ignore
    from shapely.geometry import Polygon  # type: ignore

    target = area_mm2 + hole_area_mm2
    poly = max(list(outline.geoms), key=lambda p: p.area) if hasattr(outline, "geoms") else outline
    round_ = _is_round(poly)
    if round_ is not None:
        (cx, cy), _r0 = round_
        d0 = math.sqrt(4.0 * target / math.pi)
        circle = Polygon([(cx + d0 / 2 * math.cos(2 * math.pi * k / CIRCLE_POINTS), cy + d0 / 2 * math.sin(2 * math.pi * k / CIRCLE_POINTS))
                          for k in range(CIRCLE_POINTS)])
        out = _outline_measures(circle)
        out.update(perimeter_mm=round(math.pi * d0, 2), length_mm=round(d0, 2), width_mm=round(d0, 2), circumscribed_diameter_mm=round(d0, 2))
        return out
    scale = math.sqrt(target / poly.area) if poly.area > 0 else 1.0
    return _outline_measures(affinity.scale(poly, xfact=scale, yfact=scale, origin="centroid"))


def _flat_blank_outline(dominant_face: Any, normal: Vec) -> Optional[Any]:
    from OCC.Core.BRepTools import breptools  # type: ignore
    from shapely.geometry import Polygon  # type: ignore

    u, v = _plane_frame(normal)
    pts = [p for e in _edges(breptools.OuterWire(dominant_face)) for p in _edge_points(e, OUTLINE_DEFLECTION_MM)]
    if len(pts) < 3:
        return None
    poly = Polygon([(_dot(p, u), _dot(p, v)) for p in pts])
    return poly if poly.is_valid else poly.buffer(0)


def _blank(method: str, area_mm2: float, flat_blank: Dict[str, Any], outline: Any, dominant_face: Any, normal: Vec,
           holes: Optional[List[Dict[str, Any]]]) -> Dict[str, Any]:
    from shapely.geometry import Polygon  # type: ignore

    pierced = [h for h in (holes or []) if h["in_flat"]]
    blank: Dict[str, Any] = {"method": method, "area_mm2": round(area_mm2, 1)}
    shape_m: Dict[str, Any] = {"perimeter_mm": None, "length_mm": None, "width_mm": None, "circumscribed_diameter_mm": None,
                               "outline_points_mm": None}
    if method == "drawn_equal_area":
        if outline is not None and holes is not None:
            shape_m = _drawn_blank(outline, area_mm2, sum(h["area_mm2"] for h in holes))
    elif method == "flat":
        poly = _flat_blank_outline(dominant_face, normal)
        if poly is not None and not poly.is_empty and hasattr(poly, "exterior"):
            shape_m = _outline_measures(poly)
    else:
        pts = (flat_blank.get("outline") or {}).get("outline_points_mm")
        if pts and len(pts) >= 4:
            shape_m = _outline_measures(Polygon(pts))
        elif flat_blank.get("bounding_rect"):
            rect = flat_blank["bounding_rect"]
            shape_m["length_mm"] = round(max(rect["length_mm"], rect["width_mm"]), 2)
            shape_m["width_mm"] = round(min(rect["length_mm"], rect["width_mm"]), 2)
    blank.update(shape_m)
    blank["pierced_hole_area_mm2"] = round(float(sum(h["area_mm2"] for h in pierced)), 1) if holes is not None else None
    blank["pierced_hole_perimeter_mm"] = round(float(sum(h["perimeter_mm"] for h in pierced)), 2) if holes is not None else None
    return blank


def measure_hydroform(
    shape: Any,
    thickness: float,
    dominant_face: Any,
    dominant_normal: Optional[Sequence[float]],
    sheet_faces: Optional[Dict[str, Any]],
    drawn_shell: Optional[Dict[str, Any]],
    bends: Sequence[Dict[str, Any]],
    flat_blank: Optional[Dict[str, Any]],
    bend_count: int,
) -> Optional[Dict[str, Any]]:
    from OCC.Core.BRepTools import breptools  # type: ignore

    if thickness <= 0 or dominant_face is None or dominant_normal is None or not sheet_faces:
        return None
    normal = _unit(tuple(float(c) for c in dominant_normal))  # type: ignore[arg-type]
    fmap = _face_index_map(shape)
    dom = fmap.FindIndex(dominant_face) - 1
    if dom < 0:
        return None
    emap = _edge_face_map(shape)
    by_index, partners, twinned, adjacency = (sheet_faces["by_index"], sheet_faces["partners"], sheet_faces["twinned"],
                                              sheet_faces["adjacency"])
    main_ids = {dom} | set(partners.get(dom, ()))

    sil = projected_outline(shape, normal, SILHOUETTE_DEFLECTION_MM, front_only=_is_solid(shape), edge_deflection=OUTLINE_DEFLECTION_MM)
    geometry = sil["geometry"]
    forming_depth = sil["pull_hi"] - sil["pull_lo"] if geometry is not None else None
    outline = _filled(geometry) if geometry is not None and not geometry.is_empty else None
    plan = {"length_mm": None, "width_mm": None, "min_width_mm": None}
    if outline is not None and not outline.is_empty:
        length, width = _rect_sides(outline)
        hull = outline.convex_hull
        plan = {"length_mm": round(length, 2), "width_mm": round(width, 2),
                "min_width_mm": round(_min_width_2d(list(hull.exterior.coords)), 2) if hasattr(hull, "exterior") else None}

    developed = sum(by_index[i]["area"] for i in twinned) / 2.0
    main_surface = {"area_mm2": round(by_index[dom]["area"], 1), "perimeter_mm": round(_length(breptools.OuterWire(dominant_face)), 2)}

    form_ids: Set[int] = set()
    flange_parts: List[Set[int]] = []
    drawn = None
    if drawn_shell:
        region = set(drawn_shell["face_ids"])
        dom_plane = by_index[dom]

        def is_main_plane(j: int) -> bool:
            r = by_index.get(j)
            return bool(r and r["kind"] == "plane" and abs(abs(_dot(r["dir"], normal)) - 1.0) <= _ANG_TOL
                        and abs(_dot((r["point"][0] - dom_plane["point"][0], r["point"][1] - dom_plane["point"][1],
                                      r["point"][2] - dom_plane["point"][2]), normal)) <= _POS_TOL)

        dom_wire_across = [[_across(e, emap, fmap) - {dom} for e in _edges(w)] for w in _wires(dominant_face)]
        form_ids, flange_parts = _split_drawn_region(region, main_ids, dom_wire_across, adjacency, partners, is_main_plane)
        if form_ids:
            if form_ids == region:
                width = drawn_shell["opening_width_mm"]
                form_projected, form_developed = drawn_shell.get("form_projected_area_mm2"), drawn_shell.get("form_developed_area_mm2")
            else:
                m = region_measures(shape, sheet_faces, sorted(form_ids), normal)
                width, form_projected, form_developed = m["opening_width_mm"], m["form_projected_area_mm2"], m["form_developed_area_mm2"]
            drawn = {
                "depth_mm": drawn_shell["depth_mm"],
                "opening_width_mm": _r(width, 2),
                "form_projected_area_mm2": _r(form_projected, 1),
                "form_developed_area_mm2": _r(form_developed, 1),
            }

    flanges: Optional[List[Dict[str, Any]]] = []
    try:
        dist = _face_distances(main_ids, adjacency)
        for b in bends:
            ids = sorted(j for j in (fmap.FindIndex(f) - 1 for f in b.get("faces") or []) if j >= 0)
            if form_ids & set(ids):
                continue
            flanges.append({
                "kind": "straight",
                "angle_deg": round(math.degrees(b["angle_rad"]), 2),
                "length_mm": round(b["axial_length"], 2),
                "height_mm": _r(_straight_leg(b, by_index, twinned, fmap, dist), 2),
                "edge_radius_mm": None,
                "face_ids": ids,
            })
        for part in flange_parts:
            flanges.extend(_curved_flanges(part, by_index, normal, main_ids, adjacency, fmap, emap))
    except Exception as e:
        logger.warning(f"[Hydroform] flanges not measured: {e}")
        flanges = None

    holes: Optional[List[Dict[str, Any]]]
    try:
        holes = _holes(shape, sheet_faces, fmap, emap, dominant_face, dom, main_ids, normal)
    except Exception as e:
        logger.warning(f"[Hydroform] holes not measured: {e}")
        holes = None

    blank = None
    if flat_blank is not None:
        method = None
        area = flat_blank.get("area_mm2") or 0.0
        if drawn_shell:
            method, area = "drawn_equal_area", developed
        elif str(flat_blank.get("method", "")).startswith("true_unfold"):
            method = "true_unfold"
        elif bend_count == 0:
            method = "flat"
        if method and area > 0:
            blank = _blank(method, area, flat_blank, outline, dominant_face, normal, holes)

    return {
        "version": VERSION,
        "normal": [round(c, 4) + 0.0 for c in normal],
        "forming_depth_mm": _r(forming_depth, 2),
        "plan": plan,
        "projected_area_mm2": _r(geometry.area, 1) if geometry is not None else None,
        "developed_area_mm2": round(developed, 1),
        "main_surface": main_surface,
        "drawn": drawn,
        "blank": blank,
        "flanges": flanges,
        "holes": holes,
    }
