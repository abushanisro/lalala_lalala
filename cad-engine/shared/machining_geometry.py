from __future__ import annotations

import math
import re
from typing import Any, Dict, List, Optional, Tuple

TAP_DRILL_RANGES: List[Tuple[float, float, str]] = [
    (1.45, 1.75, "M2×0.4"),
    (1.95, 2.20, "M2.5×0.45"),
    (2.40, 2.65, "M3×0.5"),
    (3.20, 3.50, "M4×0.7"),
    (4.10, 4.40, "M5×0.8"),
    (4.85, 5.20, "M6×1.0"),
    (6.60, 7.00, "M8×1.25"),
    (8.30, 8.70, "M10×1.5"),
    (10.10, 10.60, "M12×1.75"),
]
HELICOIL_DRILL_RANGES: List[Tuple[float, float, str]] = [
    (2.15, 2.45, "M2×0.4"),
    (2.65, 2.95, "M2.5×0.45"),
    (3.25, 3.60, "M3×0.5"),
    (4.30, 4.65, "M4×0.7"),
    (5.40, 5.75, "M5×0.8"),
    (6.50, 6.90, "M6×1.0"),
    (8.70, 9.10, "M8×1.25"),
]

MAX_COAXIAL_DIST_MM = 5.0

HOLE_MIN_SWEEP_RAD = 0.97 * 2.0 * math.pi

COUNTERSUNK_SEAT_MIN_RATIO = 1.3

MIN_THREAD_ENGAGEMENT_DIAMETERS = 1.0

_THREAD_NOMINAL = re.compile(r"M\s*(\d+(?:\.\d+)?)")


def thread_nominal_mm(spec: Optional[str]) -> Optional[float]:
    m = _THREAD_NOMINAL.match(spec or "")
    return float(m.group(1)) if m else None


def is_screw_seat(countersink_entry_mm: Optional[float], spec: Optional[str]) -> bool:
    nominal = thread_nominal_mm(spec)
    if not countersink_entry_mm or not nominal:
        return False
    return countersink_entry_mm > COUNTERSUNK_SEAT_MIN_RATIO * nominal


def classify_hole(
    diameter_mm: float, through: bool, full_turn: bool = True, countersink_entry_mm: Optional[float] = None,
) -> Tuple[str, Optional[str], bool]:
    if full_turn:
        for ranges, helicoil in ((TAP_DRILL_RANGES, False), (HELICOIL_DRILL_RANGES, True)):
            for lo, hi, spec in ranges:
                if lo <= diameter_mm <= hi:
                    if is_screw_seat(countersink_entry_mm, spec):
                        return ("through" if through else "blind"), None, False
                    return "threaded", spec, helicoil
    return ("through" if through else "blind"), None, False


THREADABLE_HOLE_VARIANTS = ("through", "blind")
UNTAPPED_HOLE_VARIANTS = ("countersunk", "countersink", "perforated")


def annotate_hole_threads(feature_graph_v2: Optional[Dict[str, Any]], face_neighbours: Optional[Dict[int, set]] = None) -> int:
    if not isinstance(feature_graph_v2, dict):
        return 0
    features = feature_graph_v2.get("features") or []
    untapped_faces = {
        fid for f in features if f.get("variant") in UNTAPPED_HOLE_VARIANTS
        for occ in f.get("occurrences") or [] for fid in occ.get("face_ids") or []
    }
    near_untapped = set(untapped_faces)
    for fid in untapped_faces:
        near_untapped |= (face_neighbours or {}).get(fid, set())
    tapped = 0
    for feature in features:
        if feature.get("feature_type") != "SimpleHole" or feature.get("variant") not in THREADABLE_HOLE_VARIANTS:
            continue
        for occ in feature.get("occurrences") or []:
            if occ.get("spec") or occ.get("tapped"):
                continue
            if near_untapped & set(occ.get("face_ids") or []):
                continue
            diameter = occ.get("diameter_mm", feature.get("diameter_mm"))
            if not isinstance(diameter, (int, float)) or diameter <= 0:
                continue
            _, spec, helicoil = classify_hole(float(diameter), through=feature.get("variant") == "through", full_turn=True)
            if not spec:
                continue
            occ["tapped"] = True
            occ["spec"] = spec
            occ["detection"] = "geometry_heuristic"
            if helicoil:
                occ["helicoil_candidate"] = True
            tapped += 1
    return tapped


def annotate_hole_depth(params: Dict, diameter_mm: float, depth_mm: float) -> None:
    if diameter_mm <= 0 or depth_mm <= 0:
        return
    ld = round(depth_mm / diameter_mm, 2)
    params["ld_ratio"] = ld
    if ld > 3.0:
        params["deep_hole"] = True


def _countersink_hole(cone: Dict, cylinders: List[Dict]) -> Optional[Tuple[Dict, List[Dict]]]:
    cx, cy, cz = cone["centroid"]
    ref_r = cone.get("max_radius", cone["ref_radius"])
    touching = set(cone["adjacent_faces"]) if cone["concave"] else set()
    holes = [c for c in cylinders if c["kind"] in ("through_hole", "blind_hole") and touching & set(c["face_indices"])]
    for cyl in holes:
        dcx, dcy, dcz = cyl["centroid"]
        dist = math.sqrt((cx - dcx) ** 2 + (cy - dcy) ** 2 + (cz - dcz) ** 2)
        if dist < 5.0 and cyl["radius"] < ref_r:
            wall = [c for c in holes if abs(c["radius"] - cyl["radius"]) <= 0.02 + 0.005 * cyl["radius"] and same_axis_line(c, cyl)]
            if sum(c.get("u_range", 2.0 * math.pi) for c in wall) >= HOLE_MIN_SWEEP_RAD:
                return cyl, wall
    return None


DRILL_POINT_HALF_ANGLE_DEG = (55.0, 70.5)


def drill_point_hole(cone: Dict, cylinders: List[Dict]) -> Optional[Dict]:
    lo, hi = DRILL_POINT_HALF_ANGLE_DEG
    if not cone.get("concave") or not lo <= cone["half_angle_deg"] <= hi:
        return None
    r = cone.get("max_radius", cone["ref_radius"])
    touching = set(cone.get("adjacent_faces") or [])
    for c in cylinders:
        if (c["kind"] in ("through_hole", "blind_hole", "cross_hole") and touching & set(c["face_indices"])
                and abs(c["radius"] - r) <= 0.02 + 0.005 * r):
            return c
    return None


def give_holes_their_points(cones: List[Dict], cylinders: List[Dict]) -> List[Dict]:
    rest: List[Dict] = []
    for cone in cones:
        hole = drill_point_hole(cone, cylinders)
        if hole is None:
            rest.append(cone)
        else:
            hole["face_indices"] = sorted(set(hole["face_indices"]) | set(cone["face_indices"]))
    return rest


EDGE_BAND_MAX_MM = 6.35


def cone_band_mm(cone: Dict) -> float:
    s = math.sin(math.radians(cone.get("half_angle_deg") or 0.0))
    r = cone.get("max_radius", cone["ref_radius"]) - cone.get("min_radius", 0.0)
    return abs(r) / s if s > 1e-6 else float("inf")


def cone_is_surface(cone: Dict, cylinders: List[Dict]) -> bool:
    return cone_band_mm(cone) > EDGE_BAND_MAX_MM and _countersink_hole(cone, cylinders) is None


SQUARE_TO_AXIS_DOT = 0.995


def strip_width_mm(area_mm2: float, perimeter_mm: float) -> float:
    return max(0.0, (perimeter_mm - math.sqrt(max(perimeter_mm * perimeter_mm - 16.0 * area_mm2, 0.0))) / 4.0)


def plane_band_mm(face: Any) -> float:
    from OCC.Core.BRepGProp import brepgprop  # type: ignore
    from OCC.Core.GProp import GProp_GProps  # type: ignore
    area, perimeter = GProp_GProps(), GProp_GProps()
    brepgprop.SurfaceProperties(face, area)
    brepgprop.LinearProperties(face, perimeter)
    return strip_width_mm(area.Mass(), perimeter.Mass())


def slanted_plane_is_edge_band(face: Any, dot_with_axis: float) -> bool:
    return abs(dot_with_axis) <= SQUARE_TO_AXIS_DOT and 0.0 < plane_band_mm(face) <= EDGE_BAND_MAX_MM


def classify_cone(cone: Dict, cylinders: List[Dict]) -> Tuple[str, Dict, float]:
    cx, cy, cz = cone["centroid"]
    half_angle = cone["half_angle_deg"]
    ref_r = cone.get("max_radius", cone["ref_radius"])

    hole = _countersink_hole(cone, cylinders)
    if hole is not None:
        cyl, _wall = hole
        return "countersink", {
            "entry_diameter_mm": round(ref_r * 2.0, 3),
            "bore_diameter_mm": round(cyl["radius"] * 2.0, 3),
            "half_angle_deg": round(half_angle, 1),
            "centroid": (round(cx, 3), round(cy, 3), round(cz, 3)),
        }, 0.78

    return "chamfer", {
        "half_angle_deg": round(half_angle, 1),
        "diameter_mm": round(ref_r * 2.0, 3),
        "centroid": (round(cx, 3), round(cy, 3), round(cz, 3)),
    }, 0.85


def countersink_mouths(cones: List[Dict], cylinders: List[Dict]) -> Dict[int, float]:
    mouths: Dict[int, float] = {}
    for cone in cones:
        hole = _countersink_hole(cone, cylinders)
        if hole is None:
            continue
        entry = round(cone.get("max_radius", cone["ref_radius"]) * 2.0, 3)
        for fid in (i for c in hole[1] for i in c["face_indices"]):
            mouths[fid] = max(mouths.get(fid, 0.0), entry)
    return mouths


def same_axis_line(a: Dict, b: Dict) -> bool:
    ax, bx = a.get("axis"), b.get("axis")
    ca, cb = a.get("centroid"), b.get("centroid")
    if ax is None or bx is None or ca is None or cb is None:
        return True
    if abs(sum(x * y for x, y in zip(ax, bx))) < 0.9999:
        return False
    d = (cb[0] - ca[0], cb[1] - ca[1], cb[2] - ca[2])
    cross = (d[1] * ax[2] - d[2] * ax[1], d[2] * ax[0] - d[0] * ax[2], d[0] * ax[1] - d[1] * ax[0])
    return math.sqrt(sum(c * c for c in cross)) <= 0.02 + 0.005 * a["radius"]


def detect_counterbores(
    bore_features: List[Any],
    bore_id_to_cyl: Optional[Dict[str, Dict]] = None,
) -> List[Tuple[str, str, Dict]]:
    results = []
    paired: set = set()
    for i, outer in enumerate(bore_features):
        for j, inner in enumerate(bore_features):
            if i == j or outer.id in paired or inner.id in paired:
                continue
            od = outer.params["diameter_mm"]
            id_ = inner.params["diameter_mm"]
            if od <= id_:
                continue
            oc = None
            if bore_id_to_cyl:
                ocyl = bore_id_to_cyl.get(outer.id, {})
                icyl = bore_id_to_cyl.get(inner.id, {})
                oc = ocyl.get("centroid")
                ic = icyl.get("centroid")
                if ocyl.get("axis") and icyl.get("axis"):
                    if not same_axis_line(ocyl, icyl) or not _steps_meet(ocyl, icyl):
                        continue
                elif oc and ic:
                    dist = math.sqrt(sum((a - b) ** 2 for a, b in zip(oc, ic)))
                    if dist > MAX_COAXIAL_DIST_MM:
                        continue
            outer_depth = outer.params["depth_mm"]
            inner_depth = inner.params["depth_mm"]
            if outer_depth >= inner_depth:
                continue
            outer_nominal = thread_nominal_mm(outer.params.get("spec"))
            if outer_nominal and outer_depth >= MIN_THREAD_ENGAGEMENT_DIAMETERS * outer_nominal:
                continue
            params = {
                "counterbore_diameter_mm": od,
                "counterbore_depth_mm": round(outer_depth, 3),
                "bore_diameter_mm": id_,
                "bore_depth_mm": round(inner_depth, 3),
            }
            if inner.params.get("spec"):
                params["bore_spec"] = inner.params["spec"]
            if oc:
                params["centroid"] = oc
            results.append((outer.id, inner.id, params))
            paired.update((outer.id, inner.id))
    return results


STEP_GAP_TOLERANCE_MM = 0.05

SLIVER_MM = 0.02


def _steps_meet(a: Dict, b: Dict) -> bool:
    ra, rb = a.get("axial_range"), b.get("axial_range")
    if not ra or not rb:
        return True
    sign = 1.0 if sum(x * y for x, y in zip(a["axis"], b["axis"])) >= 0 else -1.0
    rb = sorted((sign * rb[0], sign * rb[1]))
    return max(ra[0], rb[0]) - min(ra[1], rb[1]) <= STEP_GAP_TOLERANCE_MM


def detect_multistep_holes(
    bore_features: List[Any],
    bore_id_to_cyl: Optional[Dict[str, Dict]] = None,
) -> List[Tuple[List[str], Dict]]:
    if not bore_id_to_cyl:
        return []

    used: set = set()
    groups: List[List[Any]] = []
    for f in bore_features:
        if f.id in used:
            continue
        c0 = bore_id_to_cyl.get(f.id, {}).get("centroid")
        if not c0:
            continue
        group = [f]
        used.add(f.id)
        for g in bore_features:
            if g.id in used:
                continue
            cg = bore_id_to_cyl.get(g.id, {}).get("centroid")
            if not cg:
                continue
            dist = math.sqrt(sum((a - b) ** 2 for a, b in zip(c0, cg)))
            if dist <= MAX_COAXIAL_DIST_MM:
                group.append(g)
                used.add(g.id)
        if len(group) >= 3:
            groups.append(group)

    results = []
    for group in groups:
        ordered = sorted(group, key=lambda f: f.params["diameter_mm"], reverse=True)
        diam_seq = [f.params["diameter_mm"] for f in ordered]
        if len(set(diam_seq)) != len(diam_seq):
            continue
        steps = [
            {"diameter_mm": f.params["diameter_mm"], "depth_mm": round(f.params.get("depth_mm", 0.0) or 0.0, 3)}
            for f in ordered
        ]
        face_ids = list(set(fid for f in ordered for fid in f.face_ids))
        centroid = bore_id_to_cyl.get(ordered[0].id, {}).get("centroid")
        params: Dict = {"steps": steps, "step_count": len(steps), "face_ids": face_ids}
        if centroid:
            params["centroid"] = centroid
        results.append(([f.id for f in ordered], params))
    return results


def point_to_axis_distance(
    point: Tuple[float, float, float],
    axis_unit: Tuple[float, float, float],
) -> float:
    px, py, pz = point
    ax, ay, az = axis_unit
    cx = py * az - pz * ay
    cy = pz * ax - px * az
    cz = px * ay - py * ax
    return math.sqrt(cx * cx + cy * cy + cz * cz)


def line_to_axis_distance(
    point: Tuple[float, float, float],
    direction: Tuple[float, float, float],
    axis_unit: Tuple[float, float, float],
) -> float:
    dx, dy, dz = direction
    ax, ay, az = axis_unit
    nx = dy * az - dz * ay
    ny = dz * ax - dx * az
    nz = dx * ay - dy * ax
    n = math.sqrt(nx * nx + ny * ny + nz * nz)
    if n < 1e-9:
        return point_to_axis_distance(point, axis_unit)
    return abs(point[0] * nx + point[1] * ny + point[2] * nz) / n


def angle_around_axis(
    point: Tuple[float, float, float],
    axis_unit: Tuple[float, float, float],
) -> float:
    px, py, pz = point
    ax, ay, az = axis_unit

    dot = px * ax + py * ay + pz * az
    rx = px - dot * ax
    ry = py - dot * ay
    rz = pz - dot * az

    if math.sqrt(rx * rx + ry * ry + rz * rz) < 1e-6:
        return 0.0

    if abs(ax) < 0.9:
        ref = (1.0, 0.0, 0.0)
    else:
        ref = (0.0, 1.0, 0.0)
    d = ref[0] * ax + ref[1] * ay + ref[2] * az
    ux = ref[0] - d * ax
    uy = ref[1] - d * ay
    uz = ref[2] - d * az
    un = math.sqrt(ux * ux + uy * uy + uz * uz) or 1.0
    ux, uy, uz = ux / un, uy / un, uz / un

    vx = ay * uz - az * uy
    vy = az * ux - ax * uz
    vz = ax * uy - ay * ux

    cosine = rx * ux + ry * uy + rz * uz
    sine = rx * vx + ry * vy + rz * vz
    angle = math.degrees(math.atan2(sine, cosine))
    return angle % 360.0


def axis_range(bbox: Dict, axis_unit: Tuple[float, float, float]) -> Tuple[float, float]:
    corners = [
        (bbox["xmin"], bbox["ymin"], bbox["zmin"]),
        (bbox["xmax"], bbox["ymin"], bbox["zmin"]),
        (bbox["xmin"], bbox["ymax"], bbox["zmin"]),
        (bbox["xmax"], bbox["ymax"], bbox["zmin"]),
        (bbox["xmin"], bbox["ymin"], bbox["zmax"]),
        (bbox["xmax"], bbox["ymin"], bbox["zmax"]),
        (bbox["xmin"], bbox["ymax"], bbox["zmax"]),
        (bbox["xmax"], bbox["ymax"], bbox["zmax"]),
    ]
    ax, ay, az = axis_unit
    projections = [x * ax + y * ay + z * az for x, y, z in corners]
    return min(projections), max(projections)


def axis_span(bbox: Dict, axis_unit: Tuple[float, float, float]) -> float:
    lo, hi = axis_range(bbox, axis_unit)
    return hi - lo


def part_bounding_box(shape) -> Dict:
    from OCC.Core.BRepBndLib import brepbndlib  # type: ignore
    from OCC.Core.Bnd import Bnd_Box  # type: ignore

    bbox = Bnd_Box()
    brepbndlib.Add(shape, bbox)
    xmin, ymin, zmin, xmax, ymax, zmax = bbox.Get()
    return {
        "xmin": xmin, "ymin": ymin, "zmin": zmin,
        "xmax": xmax, "ymax": ymax, "zmax": zmax,
    }


COAXIAL_TOLERANCE_MM = 0.01


class _Point:

    def __init__(self, x: float, y: float, z: float):
        self._v = (x, y, z)

    def X(self) -> float:
        return self._v[0]

    def Y(self) -> float:
        return self._v[1]

    def Z(self) -> float:
        return self._v[2]


def _freeform_surface_types():
    from OCC.Core.GeomAbs import (  # type: ignore
        GeomAbs_BSplineSurface, GeomAbs_BezierSurface, GeomAbs_SurfaceOfRevolution, GeomAbs_SurfaceOfExtrusion,
    )
    return frozenset({GeomAbs_BSplineSurface, GeomAbs_BezierSurface, GeomAbs_SurfaceOfRevolution, GeomAbs_SurfaceOfExtrusion})


def collect_cylinders(
    shape,
    main_axis: Tuple[float, float, float],
    bbox: Dict,
    axis_point: Optional[Tuple[float, float, float]] = None,
) -> List[Dict]:
    from OCC.Core.GeomAbs import GeomAbs_Cylinder  # type: ignore
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopAbs import TopAbs_FACE, TopAbs_FORWARD  # type: ignore
    from OCC.Core.BRepBndLib import brepbndlib  # type: ignore
    from OCC.Core.Bnd import Bnd_Box  # type: ignore
    from shared.bspline_cylinder import face_is_internal, fit_cylinder

    _FREEFORM_SURFACES = _freeform_surface_types()
    ax, ay, az = main_axis
    axis_norm = math.sqrt(ax * ax + ay * ay + az * az) or 1.0
    ax, ay, az = ax / axis_norm, ay / axis_norm, az / axis_norm

    part_span = axis_span(bbox, (ax, ay, az))
    if axis_point is not None:
        ox, oy, oz = axis_point
    else:
        ox = (bbox["xmin"] + bbox["xmax"]) / 2
        oy = (bbox["ymin"] + bbox["ymax"]) / 2
        oz = (bbox["zmin"] + bbox["zmax"]) / 2

    results = []
    face_idx = 0
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    while exp.More():
        face = exp.Current()
        surf = BRepAdaptor_Surface(face)
        fitted = fit_cylinder(face) if surf.GetType() in _FREEFORM_SURFACES else None
        if surf.GetType() == GeomAbs_Cylinder or fitted is not None:
            if fitted is None:
                cyl = surf.Cylinder()
                radius = cyl.Radius()
                loc = cyl.Location()
                d = cyl.Axis().Direction()
                fx, fy, fz = d.X(), d.Y(), d.Z()
                fnorm = math.sqrt(fx * fx + fy * fy + fz * fz) or 1.0
                is_reversed = face_is_internal(face, (loc.X(), loc.Y(), loc.Z()), (fx / fnorm, fy / fnorm, fz / fnorm))
                u_range = abs(surf.LastUParameter() - surf.FirstUParameter())
            else:
                radius = fitted.radius
                loc = _Point(*fitted.location)
                fx, fy, fz = fitted.axis
                is_reversed = fitted.internal
                u_range = fitted.u_range

            fn = math.sqrt(fx * fx + fy * fy + fz * fz) or 1.0
            fx, fy, fz = fx / fn, fy / fn, fz / fn

            alignment = abs(fx * ax + fy * ay + fz * az)

            cx, cy, cz = loc.X(), loc.Y(), loc.Z()
            position = cx * ax + cy * ay + cz * az

            from_axis = (cx - ox, cy - oy, cz - oz)
            dist_from_axis = point_to_axis_distance(from_axis, (ax, ay, az))

            fbox = Bnd_Box()
            brepbndlib.Add(face, fbox)
            xmin, ymin, zmin, xmax, ymax, zmax = fbox.Get()
            face_span = axis_span(
                {"xmin": xmin, "ymin": ymin, "zmin": zmin,
                 "xmax": xmax, "ymax": ymax, "zmax": zmax},
                (fx, fy, fz),
            )
            if face_span < SLIVER_MM:
                face_idx += 1
                exp.Next()
                continue
            length = max(face_span, 0.1)
            corners = [(x, y, z) for x in (xmin, xmax) for y in (ymin, ymax) for z in (zmin, zmax)]
            projections = [c[0] * fx + c[1] * fy + c[2] * fz for c in corners]
            axial_range = (min(projections), max(projections))

            angle_deg = angle_around_axis(from_axis, (ax, ay, az))

            if alignment >= 0.85:
                if is_reversed:
                    if part_span > 0 and (length / part_span) > 0.90:
                        kind = "through_hole"
                    else:
                        kind = "blind_hole"
                elif dist_from_axis <= COAXIAL_TOLERANCE_MM:
                    kind = "external_diameter"
                else:
                    kind = "offset_profile"
            else:
                kind = "cross_hole"
                dist_from_axis = line_to_axis_distance(from_axis, (fx, fy, fz), (ax, ay, az))
                along = (axial_range[0] + axial_range[1]) / 2 - (cx * fx + cy * fy + cz * fz)
                middle = (from_axis[0] + along * fx, from_axis[1] + along * fy, from_axis[2] + along * fz)
                on_one_side = point_to_axis_distance(middle, (ax, ay, az)) > radius
                angle_deg = angle_around_axis(middle, (ax, ay, az)) if on_one_side else 0.0

            results.append({
                "radius": radius,
                "length": length,
                "position": position,
                "kind": kind,
                "axis": (fx, fy, fz),
                "centroid": (cx, cy, cz),
                "dist_from_axis": dist_from_axis,
                "angle_deg": angle_deg,
                "u_range": u_range,
                "axial_range": axial_range,
                "face_indices": [face_idx],
            })
        face_idx += 1
        exp.Next()

    return results


PARALLEL_AXIS_TOLERANCE_DEG = 0.5


def _analytic_cylinder_faces(shape):
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.GeomAbs import GeomAbs_Cylinder  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore

    exp = TopExp_Explorer(shape, TopAbs_FACE)
    while exp.More():
        face = exp.Current()
        surf = BRepAdaptor_Surface(face)
        if surf.GetType() == GeomAbs_Cylinder:
            cyl = surf.Cylinder()
            d, loc = cyl.Axis().Direction(), cyl.Location()
            yield face, _one_way((d.X(), d.Y(), d.Z())), (loc.X(), loc.Y(), loc.Z()), float(cyl.Radius())
        exp.Next()


def _face_area(face) -> float:
    from OCC.Core.BRepGProp import brepgprop  # type: ignore
    from OCC.Core.GProp import GProp_GProps  # type: ignore

    props = GProp_GProps()
    brepgprop.SurfaceProperties(face, props)
    return float(props.Mass())


def dominant_cylinder_axis(shape) -> Optional[Tuple[float, float, float]]:
    from shared.bspline_cylinder import face_is_internal

    parallel = math.cos(math.radians(PARALLEL_AXIS_TOLERANCE_DEG))
    directions: List[List[Any]] = []
    for face, axis, point, _radius in _analytic_cylinder_faces(shape):
        area = _face_area(face)
        inner = face_is_internal(face, point, axis)
        entry = next((e for e in directions if abs(e[0][0] * axis[0] + e[0][1] * axis[1] + e[0][2] * axis[2]) >= parallel), None)
        if entry is None:
            entry = [axis, area, 0.0, 0.0]
            directions.append(entry)
        elif area > entry[1]:
            entry[0], entry[1] = axis, area
        entry[3 if inner else 2] += area
    if not directions:
        return None
    return max(directions, key=lambda e: (e[2], e[3]))[0]


def turning_line_point(shape, direction: Tuple[float, float, float]) -> Optional[Tuple[float, float, float]]:
    from OCC.Core.BRepGProp import brepgprop  # type: ignore
    from OCC.Core.GProp import GProp_GProps  # type: ignore
    from shared.bspline_cylinder import face_is_internal

    parallel = math.cos(math.radians(PARALLEL_AXIS_TOLERANCE_DEG))
    n = math.sqrt(sum(c * c for c in direction)) or 1.0
    direction = (direction[0] / n, direction[1] / n, direction[2] / n)

    def off_line(point, on_line) -> float:
        return point_to_axis_distance((point[0] - on_line[0], point[1] - on_line[1], point[2] - on_line[2]), direction)

    centre = None
    lines: List[List[Any]] = []
    for face, axis, point, radius in _analytic_cylinder_faces(shape):
        if abs(axis[0] * direction[0] + axis[1] * direction[1] + axis[2] * direction[2]) < parallel or face_is_internal(face, point, axis):
            continue
        if centre is None:
            props = GProp_GProps()
            brepgprop.VolumeProperties(shape, props)
            if props.Mass() <= 0:
                return None
            cm = props.CentreOfMass()
            centre = (cm.X(), cm.Y(), cm.Z())
        if off_line(centre, point) >= radius:
            continue
        entry = next((e for e in lines if off_line(point, e[0]) <= COAXIAL_TOLERANCE_MM), None)
        if entry is None:
            lines.append([point, _face_area(face)])
        else:
            entry[1] += _face_area(face)
    return max(lines, key=lambda e: e[1])[0] if lines else None


def _one_way(axis: Tuple[float, float, float]) -> Tuple[float, float, float]:
    n = math.sqrt(axis[0] * axis[0] + axis[1] * axis[1] + axis[2] * axis[2]) or 1.0
    v = [round(c / n, 9) + 0.0 for c in axis]
    sign = next((1.0 if c > 0 else -1.0 for c in v if c != 0.0), 1.0)
    return (v[0] * sign + 0.0, v[1] * sign + 0.0, v[2] * sign + 0.0)


def turned_diameter_count(shape) -> Optional[int]:
    line = turning_axis(shape)
    return None if line is None else len(line["diameters"])


ENVELOPE_TOLERANCE_MM = 0.01
ENVELOPE_TOLERANCE_RATIO = 1e-4


def envelope_tolerance(size_mm: float) -> float:
    return ENVELOPE_TOLERANCE_MM + ENVELOPE_TOLERANCE_RATIO * abs(size_mm)


def mesh_nodes(shape) -> List[Tuple[float, float, float]]:
    from OCC.Core.BRep import BRep_Tool  # type: ignore
    from OCC.Core.BRepMesh import BRepMesh_IncrementalMesh  # type: ignore
    from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopLoc import TopLoc_Location  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore

    def collect() -> List[Tuple[float, float, float]]:
        nodes: List[Tuple[float, float, float]] = []
        exp = TopExp_Explorer(shape, TopAbs_FACE)
        while exp.More():
            location = TopLoc_Location()
            tri = BRep_Tool.Triangulation(topods.Face(exp.Current()), location)
            if tri is not None:
                transform = location.Transformation()
                for i in range(1, tri.NbNodes() + 1):
                    p = tri.Node(i).Transformed(transform)
                    nodes.append((float(p.X()), float(p.Y()), float(p.Z())))
            exp.Next()
        return nodes

    nodes = collect()
    if not nodes:
        BRepMesh_IncrementalMesh(shape, 0.1, False, 0.5, True).Perform()
        nodes = collect()
    return nodes


def swing_radius(nodes: List[Tuple[float, float, float]], point: Tuple[float, float, float], direction: Tuple[float, float, float]) -> float:
    px, py, pz = point
    return max((point_to_axis_distance((x - px, y - py, z - pz), direction) for x, y, z in nodes), default=0.0)


def turning_axis(shape) -> Optional[Dict[str, Any]]:
    axis = dominant_cylinder_axis(shape)
    if axis is None:
        return None
    cylinders = collect_cylinders(shape, axis, part_bounding_box(shape), turning_line_point(shape, axis))
    turned = [c for c in cylinders if c["kind"] == "external_diameter"]
    largest = max(turned, key=lambda c: c["radius"]) if turned else None
    return {
        "direction": axis,
        "diameters": turned,
        "point": tuple(largest["centroid"]) if largest else None,
        "largest_radius_mm": float(largest["radius"]) if largest else None,
    }


def turned_envelope(shape, line: Optional[Dict[str, Any]] = None) -> Optional[Dict[str, Any]]:
    line = line if line is not None else turning_axis(shape)
    if line is None or not line["diameters"]:
        return None
    radius = line["largest_radius_mm"]
    swing = swing_radius(mesh_nodes(shape), line["point"], line["direction"])
    return {
        "largest_turned_od_mm": round(2.0 * radius, 4),
        "swing_diameter_mm": round(2.0 * swing, 4),
        "within": swing <= radius + envelope_tolerance(2.0 * radius),
    }
