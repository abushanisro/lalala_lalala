from __future__ import annotations

import logging
import math
from dataclasses import replace
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from injection_molding.recognition.holes import recognize_holes
from injection_molding.recognition.mesh import FaceMesh, tessellate_faces
from injection_molding.recognition.pull_direction import candidate_directions, choose_pull_direction
from injection_molding.recognition.vec import Vec, cross, dot, unit
from injection_molding.recognition.wall_thickness import measure_wall_thickness
from shared.casting_geometry import _faces
from shared.stable_face_id import build_stable_face_id_map
from forging.feature_extractor import extreme_faces, hole_features

logger = logging.getLogger(__name__)

VERSION = "composites-4"

SIDE_WALL_DEG = 0.3
EDGE_STRIP_WIDTH_FACTOR = 1.5
LEVEL_TOLERANCE_MM = 0.05
LEVEL_TOLERANCE_FRACTION = 0.02
CURVATURE_GRID = 5
SKIN_SHARE_MIN = 0.8


def _edge_topology(shape: Any) -> Tuple[Dict[int, float], Dict[int, List[int]], Dict[int, float]]:
    from OCC.Core.BRepGProp import brepgprop  # type: ignore
    from OCC.Core.GProp import GProp_GProps  # type: ignore
    from OCC.Core.TopAbs import TopAbs_EDGE, TopAbs_FACE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer, topexp  # type: ignore
    from OCC.Core.TopTools import TopTools_IndexedDataMapOfShapeListOfShape, TopTools_ListIteratorOfListOfShape  # type: ignore

    faces = _faces(shape)
    index_of: Dict[int, List[Tuple[Any, int]]] = {}
    for i, f in enumerate(faces):
        index_of.setdefault(hash(f), []).append((f, i))

    def face_index(f: Any) -> Optional[int]:
        for g, i in index_of.get(hash(f), []):
            if g.IsSame(f):
                return i
        for i, g in enumerate(faces):
            if g.IsSame(f):
                return i
        return None

    emap = TopTools_IndexedDataMapOfShapeListOfShape()
    topexp.MapShapesAndAncestors(shape, TopAbs_EDGE, TopAbs_FACE, emap)
    edge_faces: Dict[int, List[int]] = {}
    edge_length: Dict[int, float] = {}
    for k in range(1, emap.Size() + 1):
        edge = emap.FindKey(k)
        props = GProp_GProps()
        brepgprop.LinearProperties(edge, props)
        edge_length[k] = float(props.Mass())
        ids: List[int] = []
        it = TopTools_ListIteratorOfListOfShape(emap.FindFromIndex(k))
        while it.More():
            i = face_index(it.Value())
            if i is not None and i not in ids:
                ids.append(i)
            it.Next()
        edge_faces[k] = ids
    perimeter: Dict[int, float] = {}
    for i, f in enumerate(faces):
        total = 0.0
        exp = TopExp_Explorer(f, TopAbs_EDGE)
        seen: Set[int] = set()
        while exp.More():
            k = emap.FindIndex(exp.Current())
            if k and k not in seen:
                seen.add(k)
                total += edge_length.get(k, 0.0)
            exp.Next()
        perimeter[i] = total
    return perimeter, edge_faces, edge_length


def classify_faces(meshes: Sequence[FaceMesh], thickness: Dict[int, float], perimeter: Dict[int, float]) -> Dict[int, str]:
    out: Dict[int, str] = {}
    for f in meshes:
        t = thickness.get(f.index)
        p = perimeter.get(f.index, 0.0)
        width = 2.0 * f.area / p if p > 0 else math.inf
        out[f.index] = "edge" if t is not None and width <= EDGE_STRIP_WIDTH_FACTOR * t else "skin"
    return out


def _components(nodes: Set[int], edge_faces: Dict[int, List[int]]) -> List[Set[int]]:
    adj: Dict[int, Set[int]] = {n: set() for n in nodes}
    for ids in edge_faces.values():
        inside = [i for i in ids if i in nodes]
        for a in inside:
            for b in inside:
                if a != b:
                    adj[a].add(b)
    out: List[Set[int]] = []
    left = set(nodes)
    while left:
        start = left.pop()
        comp, stack = {start}, [start]
        while stack:
            for b in adj[stack.pop()]:
                if b in left:
                    left.discard(b)
                    comp.add(b)
                    stack.append(b)
        out.append(comp)
    return out


def split_skins(meshes: Sequence[FaceMesh], kinds: Dict[int, str], edge_faces: Dict[int, List[int]], direction: Vec) -> Tuple[Set[int], Set[int]]:
    area = {f.index: f.area for f in meshes}
    normal: Dict[int, float] = {}
    for f in meshes:
        a = sum(t.area for t in f.triangles)
        normal[f.index] = sum(dot(t.normal, direction) * t.area for t in f.triangles) / a if a > 0 else 0.0
    skins = {i for i, k in kinds.items() if k == "skin"}
    comps = _components(skins, edge_faces)
    if not comps:
        return set(), set()
    total = lambda c: sum(area.get(i, 0.0) for i in c)  # noqa: E731
    facing = lambda c: sum(normal.get(i, 0.0) * area.get(i, 0.0) for i in c) / max(total(c), 1e-9)  # noqa: E731
    largest = max(total(c) for c in comps)
    near = [c for c in comps if total(c) >= 0.99 * largest]
    tool = sorted(near, key=lambda c: (len(c), facing(c)))[0]
    return tool, skins - tool


def step_faces(edges: Set[int], tool: Set[int], bag: Set[int], edge_faces: Dict[int, List[int]]) -> Dict[int, Set[int]]:
    touches: Dict[int, Set[int]] = {i: set() for i in edges}
    for ids in edge_faces.values():
        for i in ids:
            if i in touches:
                touches[i].update(j for j in ids if j != i)
    return {i: {j for j in near if j in bag} for i, near in touches.items() if not (near & tool)}


def thickness_levels(bag: Set[int], area: Dict[int, float], thickness: Dict[int, float], edge_faces: Dict[int, List[int]],
                     edge_length: Dict[int, float], hole_faces: Set[int], steps: Optional[Dict[int, Set[int]]] = None) -> List[Dict[str, Any]]:
    steps = steps or {}
    faces = sorted((i for i in bag if i in thickness), key=lambda i: thickness[i])
    bands: List[List[int]] = []
    for i in faces:
        t = thickness[i]
        if bands and t - thickness[bands[-1][0]] <= max(LEVEL_TOLERANCE_MM, LEVEL_TOLERANCE_FRACTION * thickness[bands[-1][0]]):
            bands[-1].append(i)
        else:
            bands.append([i])
    out: List[Dict[str, Any]] = []
    for j, band in enumerate(bands):
        region = {i for b in bands[j:] for i in b}
        boundary = 0.0
        for k, ids in edge_faces.items():
            inside = [i for i in ids if i in region]
            if not inside:
                continue
            others = [i for i in ids if i not in region]
            interior = any(o in steps and steps[o] and steps[o] <= region for o in others)
            if len(inside) == 1 and not interior and not any(o in hole_faces for o in others):
                boundary += edge_length.get(k, 0.0)
        band_area = sum(area.get(i, 0.0) for i in band)
        out.append({
            "thickness_mm": round(max(thickness[i] for i in band), 3),
            "band_thickness_mm": [round(min(thickness[i] for i in band), 3), round(max(thickness[i] for i in band), 3)],
            "band_area_mm2": round(band_area, 2),
            "region_area_mm2": round(sum(area.get(i, 0.0) for i in region), 2),
            "region_perimeter_mm": round(boundary, 2),
            "face_ids": sorted(band),
        })
    return out


OPENING_WALL_MAX_COS = 0.5
ROUND_OPENING_MIN = 0.97
RING_SIMPLIFY_MM = 0.005


def opening_face_ids(meshes: Sequence[FaceMesh], ring: Any, u: Vec, v: Vec, n: Vec, tol: float) -> List[int]:
    from shapely.geometry import Point  # type: ignore
    from shapely.prepared import prep  # type: ignore

    band = prep(ring.buffer(tol))

    def on(p: Vec) -> bool:
        return bool(band.contains(Point(dot(p, u), dot(p, v))))

    def bounds(f: FaceMesh) -> bool:
        if all(on(p) for t in f.triangles for p in t.vertices):
            return True
        return any(
            abs(dot(t.normal, n)) < OPENING_WALL_MAX_COS and sum(on(p) for p in t.vertices) >= 2
            for t in f.triangles
        )

    return sorted(f.index for f in meshes if f.triangles and bounds(f))


def outline(meshes: Sequence[FaceMesh], faces: Set[int], direction: Vec, tol: float = 0.01) -> Dict[str, Any]:
    from shapely.geometry import Polygon  # type: ignore
    from shapely.ops import unary_union  # type: ignore

    n = unit(direction)
    helper: Vec = (1.0, 0.0, 0.0) if abs(n[0]) < 0.9 else (0.0, 1.0, 0.0)
    u = unit(cross(n, helper))
    v = cross(n, u)
    polys = []
    lo, hi = math.inf, -math.inf
    for f in meshes:
        for t in f.triangles:
            for p in t.vertices:
                d = dot(p, n)
                lo, hi = min(lo, d), max(hi, d)
            if f.index not in faces:
                continue
            poly = Polygon([(dot(p, u), dot(p, v)) for p in t.vertices])
            if poly.area > 1e-9:
                polys.append(poly.buffer(1e-6))
    frame = {"u": [round(c, 6) for c in u], "v": [round(c, 6) for c in v], "n": [round(c, 6) for c in n],
             "lo": round(lo, 4) if polys else 0.0, "hi": round(hi, 4) if polys else 0.0}
    if not polys:
        return {"outer_area_mm2": 0.0, "net_area_mm2": 0.0, "trim_length_mm": 0.0, "openings": [], "footprint_mm": [0.0, 0.0], "height_mm": 0.0,
                "frame": frame, "rings_uv": []}
    union = unary_union(polys)
    parts = list(union.geoms) if hasattr(union, "geoms") else [union]
    outer = sum(Polygon(p.exterior).area for p in parts)
    openings = [
        {"area_mm2": round(Polygon(r).area, 2), "perimeter_mm": round(r.length, 2), "face_ids": opening_face_ids(meshes, r, u, v, n, tol),
         "centroid_uv": [round(c, 4) for c in Polygon(r).centroid.coords[0]], "ring_uv": ring_points(r)}
        for p in parts for r in p.interiors if Polygon(r).area > 1.0
    ]
    minx, miny, maxx, maxy = union.bounds
    sides = sorted([(maxx - minx, u), (maxy - miny, v)], key=lambda x: -x[0])
    return {
        "outer_area_mm2": round(outer, 2), "net_area_mm2": round(union.area, 2),
        "trim_length_mm": round(sum(p.exterior.length for p in parts), 2),
        "openings": sorted(openings, key=lambda o: -o["area_mm2"]),
        "footprint_mm": [round(sides[0][0], 3), round(sides[1][0], 3)],
        "footprint_axes": [[round(c, 6) for c in sides[0][1]], [round(c, 6) for c in sides[1][1]]],
        "height_mm": round(hi - lo, 3),
        "frame": frame,
        "rings_uv": [ring_points(p.exterior) for p in parts],
    }


def ring_points(ring: Any) -> List[List[float]]:
    from shapely.geometry import LinearRing  # type: ignore

    simple = LinearRing(ring.coords).simplify(RING_SIMPLIFY_MM)
    return [[round(x, 4), round(y, 4)] for x, y in simple.coords]


def roundness(area_mm2: float, perimeter_mm: float) -> float:
    return 4.0 * math.pi * area_mm2 / perimeter_mm ** 2 if perimeter_mm > 0 else 0.0


def cut_features(holes: Sequence[Dict[str, Any]], openings: Sequence[Dict[str, Any]], frame: Dict[str, Any],
                 depth_mm: float) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    u, v, n = tuple(frame["u"]), tuple(frame["v"]), tuple(frame["n"])
    known = [dict(h, center_uv=[round(dot(tuple(h["axis_point"]), u), 4), round(dot(tuple(h["axis_point"]), v), 4)]) for h in holes]
    bores: List[Dict[str, Any]] = []
    cutouts: List[Dict[str, Any]] = []
    for o in openings:
        d = 2.0 * math.sqrt(o["area_mm2"] / math.pi)
        cx, cy = o["centroid_uv"]
        same = any(
            set(h["face_ids"]) & set(o["face_ids"])
            or (abs(h["diameter_mm"] - d) <= max(0.5, 0.05 * d) and math.hypot(h["center_uv"][0] - cx, h["center_uv"][1] - cy) <= d / 2.0)
            for h in known
        )
        if same:
            continue
        if roundness(o["area_mm2"], o["perimeter_mm"]) >= ROUND_OPENING_MIN and depth_mm > 0:
            point = tuple(cx * a + cy * b + frame["lo"] * c for a, b, c in zip(u, v, n))
            bores.append({
                "feature_type": "SimpleHole", "variant": "through", "diameter_mm": round(d, 3), "depth_mm": round(depth_mm, 3),
                "depth_to_diameter": round(depth_mm / d, 2), "steps": [], "axis": list(frame["n"]),
                "axis_point": [round(x, 4) for x in point], "angle_to_pull_deg": 0.0, "face_ids": list(o["face_ids"]),
                "center_uv": [cx, cy], "from_opening": True,
            })
        else:
            cutouts.append({
                "area_mm2": o["area_mm2"], "perimeter_mm": o["perimeter_mm"], "face_ids": list(o["face_ids"]),
                "centroid_uv": o["centroid_uv"], "ring_uv": o["ring_uv"],
            })
    for i, b in enumerate(bores, len(known) + 1):
        b["id"] = f"hole-{i}"
    for i, c in enumerate(cutouts, 1):
        c["id"] = f"cutout-{i}"
    return known + bores, cutouts


def cutout_features(cutouts: Sequence[Dict[str, Any]], stable: Dict[int, str]) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for c in cutouts:
        occ: Dict[str, Any] = {"face_ids": sorted(c["face_ids"]), "area_mm2": c["area_mm2"], "perimeter_mm": c["perimeter_mm"]}
        ids = [stable.get(f) for f in occ["face_ids"]]
        if ids and all(ids):
            occ["source_face_stable_ids"] = ids
        out.append({"id": c["id"], "feature_type": "Cutout", "variant": "through", "occurrences": [occ]})
    return out


def face_curvature(shape: Any, ids: Set[int]) -> Dict[int, float]:
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.BRepLProp import BRepLProp_SLProps  # type: ignore
    from OCC.Core.GeomAbs import GeomAbs_Plane  # type: ignore

    out: Dict[int, float] = {}
    for i, f in enumerate(_faces(shape)):
        if i not in ids:
            continue
        s = BRepAdaptor_Surface(f, True)
        if s.GetType() == GeomAbs_Plane:
            out[i] = 0.0
            continue
        u0, u1, v0, v1 = s.FirstUParameter(), s.LastUParameter(), s.FirstVParameter(), s.LastVParameter()
        best = 0.0
        for a in range(CURVATURE_GRID):
            for b in range(CURVATURE_GRID):
                uu = u0 + (u1 - u0) * (a + 0.5) / CURVATURE_GRID
                vv = v0 + (v1 - v0) * (b + 0.5) / CURVATURE_GRID
                try:
                    props = BRepLProp_SLProps(s, uu, vv, 2, 1e-6)
                    if props.IsCurvatureDefined():
                        best = max(best, abs(props.MaxCurvature()), abs(props.MinCurvature()))
                except Exception:
                    continue
        out[i] = round(best * 1000.0, 4)
    return out


def curvature_summary(curv: Dict[int, float], area: Dict[int, float]) -> Dict[str, Any]:
    total = sum(area.get(i, 0.0) for i in curv)
    if total <= 0:
        return {"average_per_m": None, "max_per_m": None, "near_max_area_fraction": None, "faces": []}
    peak = max(curv.values()) if curv else 0.0
    near = sum(area.get(i, 0.0) for i, k in curv.items() if peak > 0 and k >= 0.9 * peak)
    return {
        "average_per_m": round(sum(k * area.get(i, 0.0) for i, k in curv.items()) / total, 4),
        "max_per_m": round(peak, 4),
        "near_max_area_fraction": round(near / total, 4) if peak > 0 else 0.0,
        "faces": [{"face_id": i, "curvature_per_m": k} for i, k in sorted(curv.items())],
    }


def laminate_measurements(meshes: Sequence[FaceMesh], tool: Set[int], bag: Set[int], trim_faces: Set[int], area: Dict[int, float],
                          shape_outline: Dict[str, Any], direction: Vec, tol: float, stack: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    tool_area = stack["outline_area_mm2"] if stack else round(sum(area[i] for i in tool), 3)
    out: Dict[str, Any] = {
        "tool_area": {"value": tool_area, "unit": "mm2",
                      "method": "the outline the flat stack is laid up to" if stack else "the tool side's faces",
                      "occurrences": [{"face_ids": sorted(tool)}], "reconciles": True},
        "trim_length": {"value": shape_outline["trim_length_mm"], "unit": "mm", "method": "the edge strips the laminate is trimmed along",
                        "occurrences": [{"face_ids": sorted(trim_faces)}], "reconciles": bool(trim_faces)},
        "skin_area": {"value": round(sum(area[i] for i in tool | bag), 3), "unit": "mm2", "method": "both skins of the laminate",
                      "occurrences": [{"face_ids": sorted(tool | bag)}], "reconciles": True},
        "layup_height": {"value": shape_outline["height_mm"], "unit": "mm", "method": "faces at the two extremes along the layup direction",
                         "occurrences": [{"face_ids": extreme_faces(meshes, direction, tol)}], "reconciles": True},
    }
    axes = shape_outline.get("footprint_axes") or []
    for key, i in (("footprint_length", 0), ("footprint_width", 1)):
        if len(axes) > i:
            out[key] = {"value": shape_outline["footprint_mm"][i], "unit": "mm", "method": "faces at the two ends of the outline",
                        "occurrences": [{"face_ids": extreme_faces(meshes, tuple(axes[i]), tol)}], "reconciles": True}
    return out


def skin_features(tool: Set[int], levels: Sequence[Dict[str, Any]], edges: Set[int], stable: Dict[int, str]) -> List[Dict[str, Any]]:
    def occ(ids: Sequence[int], **extra: Any) -> Dict[str, Any]:
        o: Dict[str, Any] = {"face_ids": sorted(ids), **extra}
        s = [stable.get(i) for i in o["face_ids"]]
        if s and all(s):
            o["source_face_stable_ids"] = s
        return o
    out: List[Dict[str, Any]] = []
    if tool:
        out.append({"id": "tool-surface", "feature_type": "ToolSurface", "variant": "default", "occurrences": [occ(sorted(tool))]})
    if levels:
        out.append({"id": "laminate-zones", "feature_type": "LaminateZone", "variant": "default", "occurrences": [
            occ(l["face_ids"], thickness_mm=l["thickness_mm"], area_mm2=l["band_area_mm2"]) for l in levels]})
    if edges:
        out.append({"id": "trim-edge", "feature_type": "TrimEdge", "variant": "default", "occurrences": [occ(sorted(edges))]})
    return out


def thin_axis(meshes: Sequence[FaceMesh]) -> Vec:
    points = [v for f in meshes for t in f.triangles for v in t.vertices]

    def extent(d: Vec) -> float:
        spans = [dot(p, d) for p in points]
        return max(spans) - min(spans)

    return min(candidate_directions(meshes), key=extent)


def solid_volume(shape: Any) -> float:
    from OCC.Core.BRepGProp import brepgprop  # type: ignore
    from OCC.Core.GProp import GProp_GProps  # type: ignore

    props = GProp_GProps()
    brepgprop.VolumeProperties(shape, props)
    return abs(float(props.Mass()))


def is_laminate_shell(levels: Sequence[Dict[str, Any]], tool: Set[int], bag: Set[int], area: Dict[int, float]) -> bool:
    total = sum(area.values())
    skins = sum(area.get(i, 0.0) for i in tool | bag)
    return bool(levels) and bool(tool) and bool(bag) and total > 0 and skins >= SKIN_SHARE_MIN * total


def side_faces(meshes: Sequence[FaceMesh], direction: Vec, tol: float) -> Tuple[Set[int], Set[int]]:
    d = unit(direction)
    ends = set(extreme_faces(meshes, d, tol))
    lowest = {f.index: min(dot(v, d) for t in f.triangles for v in t.vertices) for f in meshes if f.triangles}
    floor = min(lowest.values()) if lowest else 0.0
    bottom = {i for i in ends if lowest.get(i, math.inf) <= floor + tol}
    return bottom, ends - bottom


def flat_stack(shape: Any, meshes: Sequence[FaceMesh], direction: Vec, area: Dict[int, float], tol: float) -> Dict[str, Any]:
    shape_outline = outline(meshes, set(area), direction)
    height = shape_outline["height_mm"]
    outer = shape_outline["outer_area_mm2"]
    tool, bag = side_faces(meshes, direction, tol)
    stock = outer * height
    volume = solid_volume(shape)
    level = {
        "thickness_mm": round(height, 3), "band_thickness_mm": [round(height, 3), round(height, 3)],
        "band_area_mm2": round(outer, 2), "region_area_mm2": round(outer, 2),
        "region_perimeter_mm": shape_outline["trim_length_mm"], "face_ids": sorted(bag),
    }
    return {
        "outline": shape_outline, "tool": tool, "bag": bag, "levels": [level],
        "stack": {
            "footprint_mm": shape_outline["footprint_mm"], "height_mm": round(height, 3),
            "outline_area_mm2": round(outer, 2), "stock_volume_mm3": round(stock, 1),
            "part_volume_mm3": round(volume, 1), "removed_volume_mm3": round(max(0.0, stock - volume), 1),
        },
    }


class CompositeFeatureExtractor:
    def extract(
        self,
        shape: Any,
        bbox_dims: Sequence[float],
        face_map: Optional[List[Any]] = None,
        face_map_tri_total: int = 0,
        layup_direction_override: Optional[Tuple[float, float, float]] = None,
    ) -> Dict[str, Any]:
        diagonal = math.sqrt(sum(float(x) ** 2 for x in bbox_dims))
        deflection = max(0.05, diagonal * 0.001)
        meshes = tessellate_faces(shape, linear_deflection=deflection)
        layup = choose_pull_direction(meshes, SIDE_WALL_DEG, layup_direction_override)
        direction = layup.vector
        wall = measure_wall_thickness(meshes, deflection)
        thickness = {f["face_id"]: f["thickness_mm"] for f in wall["faces"]}
        perimeter, edge_faces, edge_length = _edge_topology(shape)
        kinds = classify_faces(meshes, thickness, perimeter)
        holes = recognize_holes(meshes, direction)
        hole_faces = {i for h in holes["holes"] for i in h["face_ids"]}
        for i in hole_faces:
            kinds[i] = "edge"
        tool, bag = split_skins(meshes, kinds, edge_faces, direction)
        area = {f.index: f.area for f in meshes}
        edges = {i for i, k in kinds.items() if k == "edge"} - hole_faces
        levels = thickness_levels(bag, area, thickness, edge_faces, edge_length, hole_faces, step_faces(edges, tool, bag, edge_faces))
        stack: Optional[Dict[str, Any]] = None
        if is_laminate_shell(levels, tool, bag, area):
            form = "shell"
            shape_outline = outline(meshes, tool, direction)
            curv = curvature_summary(face_curvature(shape, tool), area)
        else:
            form = "flat_stack"
            if layup_direction_override is None:
                direction = thin_axis(meshes)
                layup = replace(choose_pull_direction(meshes, SIDE_WALL_DEG, direction), source="thin_axis")
                holes = recognize_holes(meshes, direction)
                hole_faces = {i for h in holes["holes"] for i in h["face_ids"]}
            made = flat_stack(shape, meshes, direction, area, deflection * 2.0)
            shape_outline, tool, bag, levels, stack = made["outline"], made["tool"], made["bag"], made["levels"], made["stack"]
            edges = set(area) - tool - bag - hole_faces
            curv = curvature_summary({i: 0.0 for i in tool}, area)
        depth = stack["height_mm"] if stack else (levels[-1]["thickness_mm"] if levels else 0.0)
        all_holes, cutouts = cut_features(holes["holes"], shape_outline["openings"], shape_outline["frame"], depth)
        cut_faces = {i for h in all_holes for i in h["face_ids"]} | {i for c in cutouts for i in c["face_ids"]}
        edges = edges - cut_faces

        stable: Dict[int, str] = {}
        try:
            stable = build_stable_face_id_map(shape)
        except Exception as e:
            logger.warning(f"[Composites] stable_face_id build failed: {e}")
        features = hole_features(all_holes, stable) + cutout_features(cutouts, stable) + skin_features(tool, levels, edges, stable)
        skin_t = levels[0]["thickness_mm"] if levels else None
        tool_area = stack["outline_area_mm2"] if stack else round(sum(area[i] for i in tool), 2)
        bag_area = stack["outline_area_mm2"] if stack else round(sum(area[i] for i in bag), 2)

        logger.info(
            f"[Composites] form={form} layup={[round(c, 3) for c in direction]} ({layup.source}) tool_area={tool_area:.0f}mm2 "
            f"levels={[l['thickness_mm'] for l in levels]} trim={shape_outline['trim_length_mm']}mm openings={len(shape_outline['openings'])} "
            f"holes={len(all_holes)} cutouts={len(cutouts)} curvature_max={curv['max_per_m']}/m"
        )
        return {
            "extraction_version": VERSION,
            "form": form,
            "stack": stack,
            "layup_direction": {
                "vector": [round(c, 5) for c in direction], "source": layup.source, "axis": layup.nearest_axis(),
                "undercut_area_mm2": round(layup.undercut_area_mm2, 2),
            },
            "surfaces": {
                "tool_area_mm2": tool_area, "bag_area_mm2": bag_area,
                "edge_area_mm2": round(sum(area[i] for i in edges), 2),
                "tool_face_ids": sorted(tool), "bag_face_ids": sorted(bag), "edge_face_ids": sorted(edges),
            },
            "thickness": {
                "skin_mm": skin_t, "max_mm": levels[-1]["thickness_mm"] if levels else None,
                "resolution_mm": wall["resolution_mm"], "levels": levels,
            },
            "outline": shape_outline,
            "curvature": curv,
            "holes": [
                {"id": h["id"], "variant": h["variant"], "diameter_mm": h["diameter_mm"], "depth_mm": h["depth_mm"],
                 "angle_to_layup_deg": h["angle_to_pull_deg"], "face_ids": h["face_ids"], "axis": h["axis"],
                 "axis_point": h["axis_point"], "center_uv": h["center_uv"]}
                for h in all_holes
            ],
            "cutouts": cutouts,
            "feature_graph_v2": {
                "metadata": {"face_map": face_map or [], "stl_tri_total": face_map_tri_total or None, "stable_face_ids": stable},
                "features": features,
                "conditions": [],
                "measurements": laminate_measurements(
                    meshes, tool, bag, {i for i in edges if any(i in ids and any(j in tool for j in ids) for ids in edge_faces.values())},
                    area, shape_outline, direction, deflection * 2.0, stack),
            },
        }
