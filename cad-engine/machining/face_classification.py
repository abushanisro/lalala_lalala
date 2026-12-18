from __future__ import annotations

from typing import Any, Dict, List, Optional, Set, Tuple


_PLANE_NORMAL_DOT_TOL = 0.999
_PLANE_OFFSET_TOL_MM = 0.01

_RING_EDGE_AREA_TOL_RATIO = 0.25

_RING_PART_BBOX_TOL_MM = 0.5

_WALL_AXIS_DOT_TOL = 0.15

_CUTOUT_THROUGH_SPAN_RATIO = 0.90


def _planes_coincide(
    plane_a: Tuple[Tuple[float, float, float], float],
    plane_b: Tuple[Tuple[float, float, float], float],
) -> bool:
    (nax, nay, naz), oa = plane_a
    (nbx, nby, nbz), ob = plane_b
    dot = nax * nbx + nay * nby + naz * nbz
    return dot >= _PLANE_NORMAL_DOT_TOL and abs(oa - ob) < _PLANE_OFFSET_TOL_MM


def _is_parts_own_envelope(
    ring_bbox: Tuple[float, float, float, float, float, float],
    part_bbox: Dict[str, float],
) -> bool:
    xmin, ymin, zmin, xmax, ymax, zmax = ring_bbox
    matching_axes = 0
    for lo_key, hi_key, ring_lo, ring_hi in (
        ("xmin", "xmax", xmin, xmax),
        ("ymin", "ymax", ymin, ymax),
        ("zmin", "zmax", zmin, zmax),
    ):
        if (
            abs(ring_lo - part_bbox[lo_key]) < _RING_PART_BBOX_TOL_MM
            and abs(ring_hi - part_bbox[hi_key]) < _RING_PART_BBOX_TOL_MM
        ):
            matching_axes += 1
    return matching_axes >= 2


def _classify_surface_type(geomabs_type: Any) -> Optional[str]:
    from OCC.Core.GeomAbs import (  # type: ignore
        GeomAbs_Plane, GeomAbs_Cylinder, GeomAbs_Cone, GeomAbs_Torus,
        GeomAbs_BSplineSurface, GeomAbs_BezierSurface, GeomAbs_Sphere,
        GeomAbs_SurfaceOfRevolution, GeomAbs_SurfaceOfExtrusion, GeomAbs_OffsetSurface,
    )
    if geomabs_type == GeomAbs_Plane:
        return "PlanarFace"
    if geomabs_type in (GeomAbs_Cylinder, GeomAbs_Cone, GeomAbs_Torus):
        return "CurvedWall"
    if geomabs_type in (GeomAbs_BSplineSurface, GeomAbs_BezierSurface, GeomAbs_Sphere,
                        GeomAbs_SurfaceOfRevolution, GeomAbs_SurfaceOfExtrusion, GeomAbs_OffsetSurface):
        return "CurvedSurface"
    return None


def _build_face_graph(shape, claimed_face_ids: Set[int]):
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer, topexp  # type: ignore
    from OCC.Core.TopAbs import TopAbs_FACE, TopAbs_EDGE  # type: ignore
    from OCC.Core.TopTools import (  # type: ignore
        TopTools_IndexedMapOfShape,
        TopTools_IndexedDataMapOfShapeListOfShape,
        TopTools_ListIteratorOfListOfShape,
    )
    from OCC.Core.TopoDS import topods  # type: ignore

    face_index_map = TopTools_IndexedMapOfShape()
    topexp.MapShapes(shape, TopAbs_FACE, face_index_map)

    faces: Dict[int, Any] = {}
    surface_type: Dict[int, str] = {}
    plane_eq: Dict[int, Tuple[Tuple[float, float, float], float]] = {}
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    idx = 0
    while exp.More():
        face = topods.Face(exp.Current())
        faces[idx] = face
        if idx not in claimed_face_ids:
            adaptor = BRepAdaptor_Surface(face)
            ftype = _classify_surface_type(adaptor.GetType())
            if ftype:
                surface_type[idx] = ftype
                if ftype == "PlanarFace":
                    plane = adaptor.Plane()
                    n = plane.Axis().Direction()
                    loc = plane.Location()
                    normal = (n.X(), n.Y(), n.Z())
                    offset = n.X() * loc.X() + n.Y() * loc.Y() + n.Z() * loc.Z()
                    plane_eq[idx] = (normal, offset)
        idx += 1
        exp.Next()

    edge_face_map = TopTools_IndexedDataMapOfShapeListOfShape()
    topexp.MapShapesAndAncestors(shape, TopAbs_EDGE, TopAbs_FACE, edge_face_map)

    adjacency: Dict[int, Set[int]] = {i: set() for i in surface_type}
    for i in range(1, edge_face_map.Size() + 1):
        lst = edge_face_map.FindFromIndex(i)
        it = TopTools_ListIteratorOfListOfShape(lst)
        neighbor_idxs: List[int] = []
        while it.More():
            neighbor_idxs.append(face_index_map.FindIndex(it.Value()) - 1)
            it.Next()
        for a in neighbor_idxs:
            if a not in surface_type:
                continue
            for b in neighbor_idxs:
                if a != b and b in surface_type and surface_type[a] == surface_type[b]:
                    adjacency[a].add(b)

    return faces, surface_type, plane_eq, adjacency


def classify_and_group_milled_faces(shape, claimed_face_ids: Set[int]) -> List[Dict]:
    from OCC.Core.BRepGProp import brepgprop  # type: ignore
    from OCC.Core.GProp import GProp_GProps  # type: ignore
    from OCC.Core.BRepBndLib import brepbndlib  # type: ignore
    from OCC.Core.Bnd import Bnd_Box  # type: ignore

    faces, surface_type, plane_eq, raw_adjacency = _build_face_graph(shape, claimed_face_ids)
    if not surface_type:
        return []

    adjacency: Dict[int, Set[int]] = {i: set() for i in surface_type}
    for a, neighbors in raw_adjacency.items():
        for b in neighbors:
            if surface_type[a] == "PlanarFace" and not _planes_coincide(plane_eq[a], plane_eq[b]):
                continue
            adjacency[a].add(b)

    visited: Set[int] = set()
    regions: List[Dict] = []
    for start in surface_type:
        if start in visited:
            continue
        ftype = surface_type[start]
        stack = [start]
        component: List[int] = []
        visited.add(start)
        while stack:
            cur = stack.pop()
            component.append(cur)
            for nb in adjacency.get(cur, ()):
                if nb not in visited:
                    visited.add(nb)
                    stack.append(nb)

        total_area = 0.0
        wx = wy = wz = 0.0
        bnd = Bnd_Box()
        for fi in component:
            props = GProp_GProps()
            brepgprop.SurfaceProperties(faces[fi], props)
            area = props.Mass()
            cg = props.CentreOfMass()
            total_area += area
            wx += cg.X() * area
            wy += cg.Y() * area
            wz += cg.Z() * area
            brepbndlib.Add(faces[fi], bnd)
        if total_area <= 0:
            continue
        xmin, ymin, zmin, xmax, ymax, zmax = bnd.Get()

        regions.append({
            "feature_type": ftype,
            "face_indices": sorted(component),
            "area_mm2": round(total_area, 3),
            "centroid": (
                round(wx / total_area, 3),
                round(wy / total_area, 3),
                round(wz / total_area, 3),
            ),
            "bbox": {
                "xmin": round(xmin, 3), "ymin": round(ymin, 3), "zmin": round(zmin, 3),
                "xmax": round(xmax, 3), "ymax": round(ymax, 3), "zmax": round(zmax, 3),
            },
        })

    return regions


def detect_polygon_rings(
    shape,
    claimed_face_ids: Set[int],
    part_bbox: Optional[Dict[str, float]] = None,
) -> List[Dict]:
    from OCC.Core.BRepGProp import brepgprop  # type: ignore
    from OCC.Core.GProp import GProp_GProps  # type: ignore
    from OCC.Core.BRepBndLib import brepbndlib  # type: ignore
    from OCC.Core.Bnd import Bnd_Box  # type: ignore

    faces, surface_type, _plane_eq, raw_adjacency = _build_face_graph(shape, claimed_face_ids)

    planar_nodes = {i for i, t in surface_type.items() if t == "PlanarFace"}
    if len(planar_nodes) < 3:
        return []

    face_area: Dict[int, float] = {}
    for fi in planar_nodes:
        props = GProp_GProps()
        brepgprop.SurfaceProperties(faces[fi], props)
        face_area[fi] = props.Mass()

    def _area_compatible(a: int, b: int) -> bool:
        aa, ab = face_area[a], face_area[b]
        if aa <= 0 or ab <= 0:
            return False
        return abs(aa - ab) / max(aa, ab) <= _RING_EDGE_AREA_TOL_RATIO

    graph: Dict[int, Set[int]] = {
        i: {
            n for n in raw_adjacency.get(i, ())
            if n in planar_nodes and _area_compatible(i, n)
        }
        for i in planar_nodes
    }

    remaining = set(planar_nodes)
    changed = True
    while changed:
        changed = False
        for node in list(remaining):
            if len(graph[node] & remaining) < 2:
                remaining.discard(node)
                changed = True

    if not remaining:
        return []

    visited: Set[int] = set()
    rings: List[Dict] = []
    for start in remaining:
        if start in visited:
            continue
        stack = [start]
        component: List[int] = []
        visited.add(start)
        while stack:
            cur = stack.pop()
            component.append(cur)
            for nb in graph[cur] & remaining:
                if nb not in visited:
                    visited.add(nb)
                    stack.append(nb)

        if not (3 <= len(component) <= 12):
            continue

        component_set = set(component)
        if not all(len(graph[n] & component_set) == 2 for n in component):
            continue

        areas = [face_area[fi] for fi in component]
        mean_area = sum(areas) / len(areas)
        if mean_area <= 0 or any(abs(a - mean_area) / mean_area > 0.15 for a in areas):
            continue

        total_area = 0.0
        wx = wy = wz = 0.0
        bnd = Bnd_Box()
        for fi, area in zip(component, areas):
            props = GProp_GProps()
            brepgprop.SurfaceProperties(faces[fi], props)
            cg = props.CentreOfMass()
            total_area += area
            wx += cg.X() * area
            wy += cg.Y() * area
            wz += cg.Z() * area
            brepbndlib.Add(faces[fi], bnd)
        xmin, ymin, zmin, xmax, ymax, zmax = bnd.Get()

        if part_bbox is not None and _is_parts_own_envelope(
            (xmin, ymin, zmin, xmax, ymax, zmax), part_bbox
        ):
            continue

        rings.append({
            "face_indices": sorted(component),
            "side_count": len(component),
            **_polygon_ring_geometry(faces, component, face_area, (wx / total_area, wy / total_area, wz / total_area)),
            "area_mm2": round(total_area, 3),
            "centroid": (
                round(wx / total_area, 3),
                round(wy / total_area, 3),
                round(wz / total_area, 3),
            ),
            "bbox": {
                "xmin": round(xmin, 3), "ymin": round(ymin, 3), "zmin": round(zmin, 3),
                "xmax": round(xmax, 3), "ymax": round(ymax, 3), "zmax": round(zmax, 3),
            },
        })

    return rings


def _polygon_ring_geometry(faces, component, face_area, ring_centroid) -> Dict:
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.BRepGProp import brepgprop  # type: ignore
    from OCC.Core.GProp import GProp_GProps  # type: ignore
    from OCC.Core.TopAbs import TopAbs_REVERSED, TopAbs_VERTEX  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.BRep import BRep_Tool  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore
    import math

    planes = []
    for fi in component:
        face = faces[fi]
        pl = BRepAdaptor_Surface(face).Plane()
        d = pl.Axis().Direction()
        n = [d.X(), d.Y(), d.Z()]
        if face.Orientation() == TopAbs_REVERSED:
            n = [-c for c in n]
        loc = pl.Location()
        offset = n[0] * loc.X() + n[1] * loc.Y() + n[2] * loc.Z()
        props = GProp_GProps()
        brepgprop.SurfaceProperties(face, props)
        cg = props.CentreOfMass()
        planes.append((n, offset, (cg.X(), cg.Y(), cg.Z())))

    axis = None
    for i in range(len(planes)):
        for j in range(i + 1, len(planes)):
            a, b = planes[i][0], planes[j][0]
            c = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
            norm = math.sqrt(sum(x * x for x in c))
            if norm > 0.1:
                axis = [x / norm for x in c]
                break
        if axis:
            break
    if axis is None:
        return {"kind": "unknown", "axis": None, "depth_mm": None, "across_flats_mm": None}

    signs = [
        n[0] * (cg[0] - ring_centroid[0]) + n[1] * (cg[1] - ring_centroid[1]) + n[2] * (cg[2] - ring_centroid[2])
        for n, _o, cg in planes
    ]
    kind = "socket" if all(x < 0 for x in signs) else "boss" if all(x > 0 for x in signs) else "unknown"

    proj = []
    for fi in component:
        exp = TopExp_Explorer(faces[fi], TopAbs_VERTEX)
        while exp.More():
            p = BRep_Tool.Pnt(topods.Vertex(exp.Current()))
            proj.append(p.X() * axis[0] + p.Y() * axis[1] + p.Z() * axis[2])
            exp.Next()
    depth = (max(proj) - min(proj)) if proj else None

    across = None
    for i in range(len(planes)):
        for j in range(i + 1, len(planes)):
            a, b = planes[i][0], planes[j][0]
            dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
            if dot < -0.999:
                across = abs(planes[i][1] + planes[j][1])
                break
        if across is not None:
            break
    n_sides = len(component)
    if across is None and depth and depth > 0:
        side = (sum(face_area[fi] for fi in component) / n_sides) / depth
        across = side / math.tan(math.pi / n_sides)

    return {
        "kind": kind,
        "axis": [round(x, 6) for x in axis],
        "depth_mm": round(depth, 3) if depth is not None else None,
        "across_flats_mm": round(across, 3) if across is not None else None,
    }


def detect_cutout_rings(
    shape,
    claimed_face_ids: Set[int],
    datum_axis: Tuple[float, float, float],
    part_bbox: Optional[Dict[str, float]] = None,
) -> List[Dict]:
    from OCC.Core.BRepGProp import brepgprop  # type: ignore
    from OCC.Core.GProp import GProp_GProps  # type: ignore
    from OCC.Core.BRepBndLib import brepbndlib  # type: ignore
    from OCC.Core.Bnd import Bnd_Box  # type: ignore
    from .machining_feature_recognizer import _axis_span  # type: ignore

    faces, surface_type, plane_eq, raw_adjacency = _build_face_graph(shape, claimed_face_ids)

    ax, ay, az = datum_axis
    axis_norm = (ax * ax + ay * ay + az * az) ** 0.5 or 1.0
    ax, ay, az = ax / axis_norm, ay / axis_norm, az / axis_norm

    wall_nodes: Set[int] = set()
    for i, t in surface_type.items():
        if t != "PlanarFace":
            continue
        (nx, ny, nz), _offset = plane_eq[i]
        if abs(nx * ax + ny * ay + nz * az) < _WALL_AXIS_DOT_TOL:
            wall_nodes.add(i)

    if len(wall_nodes) < 3:
        return []

    graph: Dict[int, Set[int]] = {
        i: {n for n in raw_adjacency.get(i, ()) if n in wall_nodes} for i in wall_nodes
    }

    remaining = set(wall_nodes)
    changed = True
    while changed:
        changed = False
        for node in list(remaining):
            if len(graph[node] & remaining) < 2:
                remaining.discard(node)
                changed = True

    if not remaining:
        return []

    part_span = _axis_span(part_bbox, (ax, ay, az)) if part_bbox is not None else None

    visited: Set[int] = set()
    cutouts: List[Dict] = []
    for start in remaining:
        if start in visited:
            continue
        stack = [start]
        component: List[int] = []
        visited.add(start)
        while stack:
            cur = stack.pop()
            component.append(cur)
            for nb in graph[cur] & remaining:
                if nb not in visited:
                    visited.add(nb)
                    stack.append(nb)

        if not (3 <= len(component) <= 12):
            continue

        component_set = set(component)
        if not all(len(graph[n] & component_set) == 2 for n in component):
            continue

        total_area = 0.0
        wx = wy = wz = 0.0
        bnd = Bnd_Box()
        for fi in component:
            props = GProp_GProps()
            brepgprop.SurfaceProperties(faces[fi], props)
            area = props.Mass()
            cg = props.CentreOfMass()
            total_area += area
            wx += cg.X() * area
            wy += cg.Y() * area
            wz += cg.Z() * area
            brepbndlib.Add(faces[fi], bnd)
        if total_area <= 0:
            continue
        xmin, ymin, zmin, xmax, ymax, zmax = bnd.Get()

        if part_bbox is not None and _is_parts_own_envelope(
            (xmin, ymin, zmin, xmax, ymax, zmax), part_bbox
        ):
            continue

        if part_span is not None and part_span > 0:
            ring_span = _axis_span(
                {"xmin": xmin, "ymin": ymin, "zmin": zmin, "xmax": xmax, "ymax": ymax, "zmax": zmax},
                (ax, ay, az),
            )
            if (ring_span / part_span) <= _CUTOUT_THROUGH_SPAN_RATIO:
                continue

        cutouts.append({
            "face_indices": sorted(component),
            "side_count": len(component),
            "area_mm2": round(total_area, 3),
            "centroid": (
                round(wx / total_area, 3),
                round(wy / total_area, 3),
                round(wz / total_area, 3),
            ),
            "bbox": {
                "xmin": round(xmin, 3), "ymin": round(ymin, 3), "zmin": round(zmin, 3),
                "xmax": round(xmax, 3), "ymax": round(ymax, 3), "zmax": round(zmax, 3),
            },
        })

    return cutouts
