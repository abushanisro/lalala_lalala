from __future__ import annotations

import logging
import math
from typing import Any, Dict, List, Optional, Sequence, Tuple

from injection_molding.recognition.draft import analyze_draft
from injection_molding.recognition.holes import FULL_SWEEP_DEG, cylinders, recognize_holes
from injection_molding.recognition.mesh import FaceMesh, tessellate_faces
from injection_molding.recognition.parting import parting_line
from injection_molding.recognition.pull_direction import choose_pull_direction
from injection_molding.recognition.vec import Vec, cross, dot, scale, sub, unit
from injection_molding.recognition.wall_thickness import measure_wall_thickness
from shared.casting_geometry import _faces, parting_plane_silhouette
from shared.core_geometry import trapped_cores
from shared.edge_length import sharp_edge_length
from shared.section_profile import section_area_profile
from shared.stable_face_id import build_stable_face_id_map
from shared.feature_extent import annotate_occurrence_extents
from die_casting.features.combo_void import detect_voids
from die_casting.features.surfaces import classify_surfaces

logger = logging.getLogger(__name__)

VERSION = "forging_measurements_v1"
SIDE_WALL_DEG = 0.3


def hole_features(holes: Sequence[Dict[str, Any]], stable_face_ids: Dict[int, str]) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for h in holes:
        occ: Dict[str, Any] = {
            "face_ids": list(h["face_ids"]), "diameter_mm": h["diameter_mm"], "depth_mm": h["depth_mm"], "axis": h["axis"],
            "angle_to_die_deg": h["angle_to_pull_deg"],
        }
        if h["feature_type"] in ("MultiStepHole", "RingedHole"):
            occ["steps"] = [{"diameter_mm": st["diameter_mm"], "depth_mm": st["length_mm"]} for st in h["steps"] if st["kind"] == "cylinder"]
        stable = [stable_face_ids.get(f) for f in h["face_ids"]]
        if stable and all(stable):
            occ["source_face_stable_ids"] = stable
        variant = "stepped" if h["feature_type"] == "MultiStepHole" else h["variant"]
        out.append({"id": h["id"], "feature_type": h["feature_type"], "variant": variant, "occurrences": [occ]})
    return out


def face_features(
    shape: Any, bbox_dims: Sequence[float], die: Vec, hole_face_ids: Sequence[int], stable_face_ids: Dict[int, str], voids: bool = True,
) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []

    def stable(occ: Dict[str, Any]) -> Dict[str, Any]:
        ids = [stable_face_ids.get(f) for f in occ["face_ids"]]
        return {**occ, "source_face_stable_ids": ids} if ids and all(ids) else occ

    claimed = set(hole_face_ids)
    found: Dict[str, Any] = {"void_candidates": [], "claimed_face_ids": []}
    if voids:
        try:
            found = detect_voids(shape, list(bbox_dims), list(die))
        except Exception as e:
            logger.warning(f"[forging] void recognition failed: {e}")
    if found.get("void_candidates"):
        out.append({"id": "void", "feature_type": "Void", "variant": "default", "occurrences": [
            stable({"centroid": o["centroid_mm"], "face_ids": list(o["face_ids"])}) for o in found["void_candidates"]]})
    claimed |= set(found.get("claimed_face_ids", []))
    try:
        surfaces = classify_surfaces(shape, claimed_face_ids=claimed)
    except Exception as e:
        logger.warning(f"[forging] surface recognition failed: {e}")
        return out
    for key, ftype in (("planar_face_candidates", "PlanarFace"), ("curved_wall_candidates", "CurvedWall"), ("curved_surface_candidates", "CurvedSurface")):
        occs = surfaces.get(key) or []
        if occs:
            out.append({"id": ftype.lower(), "feature_type": ftype, "variant": "default", "occurrences": [
                stable({"centroid": o["centroid_mm"], "face_ids": list(o["face_ids"]), "area_mm2": o["area_mm2"]}) for o in occs]})
    if surfaces.get("sharp_edges"):
        out.append({"id": "sharp_edge", "feature_type": "SharpEdge", "variant": "default", "occurrences": [
            stable({"centroid": e["midpoint_mm"] or [0.0, 0.0, 0.0], "face_ids": list(e["face_ids"]), "length_mm": e["length_mm"]}) for e in surfaces["sharp_edges"]]})
    return out


def solid_volume(shape: Any) -> Optional[float]:
    try:
        from OCC.Core.BRepGProp import brepgprop  # type: ignore
        from OCC.Core.GProp import GProp_GProps  # type: ignore
        props = GProp_GProps()
        brepgprop.VolumeProperties(shape, props)
        v = float(props.Mass())
        return v if v > 0 else None
    except Exception:
        return None


def extreme_faces(meshes: Sequence[FaceMesh], axis: Vec, tol: float) -> List[int]:
    a = unit(axis)
    spans = {f.index: [dot(v, a) for t in f.triangles for v in t.vertices] for f in meshes if f.triangles}
    if not spans:
        return []
    lo = min(min(v) for v in spans.values())
    hi = max(max(v) for v in spans.values())
    out: set = set()
    for at_end in (lambda v: v <= lo + tol, lambda v: v >= hi - tol):
        lying = {i for i, v in spans.items() if all(at_end(x) for x in v)}
        out |= lying or {i for i, v in spans.items() if any(at_end(x) for x in v)}
    return sorted(out)


def die_measurements(
    meshes: Sequence[FaceMesh], silhouette: Dict[str, Any], die: Vec, plan: Dict[str, Any], volume_mm3: Optional[float], tol: float,
) -> Dict[str, Any]:
    d = unit(die)
    every = sorted(f.index for f in meshes)
    seen = silhouette.get("silhouette_face_ids") or []
    projected = sum(t.area * max(0.0, dot(t.normal, d)) for f in meshes if f.index in set(seen) for t in f.triangles)
    area = silhouette["area_mm2"]
    out: Dict[str, Any] = {
        "projected_area": {"value": round(area, 3), "unit": "mm2", "method": "faces seen along the die direction",
                           "occurrences": [{"face_ids": list(seen)}], "reconciles": area > 0 and abs(projected - area) <= 0.02 * area},
        "parting_perimeter": {"value": round(silhouette["parting_perimeter_mm"], 3), "unit": "mm", "method": "faces reaching the outline along the die direction",
                              "occurrences": [{"face_ids": list(silhouette.get("parting_face_ids") or [])}], "reconciles": bool(silhouette.get("parting_face_ids"))},
        "die_depth": {"value": round(silhouette["pull_extent_mm"], 3), "unit": "mm", "method": "faces at the two extremes along the die direction",
                      "occurrences": [{"face_ids": extreme_faces(meshes, d, tol)}], "reconciles": True},
    }
    if plan.get("long_axis"):
        out["plan_length"] = {"value": round(plan["length_mm"], 3), "unit": "mm", "method": "faces at the two extremes along the long direction",
                              "occurrences": [{"face_ids": extreme_faces(meshes, plan["long_axis"], tol)}], "reconciles": True}
    if plan.get("cross_axis"):
        out["plan_width"] = {"value": round(plan["width_mm"], 3), "unit": "mm", "method": "faces at the two extremes across",
                             "occurrences": [{"face_ids": extreme_faces(meshes, plan["cross_axis"], tol)}], "reconciles": True}
    if volume_mm3:
        out["part_volume"] = {"value": round(volume_mm3, 3), "unit": "mm3", "method": "the whole solid", "occurrences": [{"face_ids": every}], "reconciles": True}
    return out


def plan_directions(meshes: Sequence[FaceMesh], die: Vec) -> Dict[str, Any]:
    die = unit(die)
    helper = (1.0, 0.0, 0.0) if abs(die[0]) < 0.9 else (0.0, 1.0, 0.0)
    e1 = unit(cross(die, helper))
    e2 = cross(die, e1)
    tris = [t for f in meshes for t in f.triangles]
    total = sum(t.area for t in tris)
    if total <= 0:
        return {"long_axis": None, "cross_axis": None, "length_mm": 0.0, "width_mm": 0.0}
    mu = sum(dot(t.centroid, e1) * t.area for t in tris) / total
    mv = sum(dot(t.centroid, e2) * t.area for t in tris) / total
    suu = sum((dot(t.centroid, e1) - mu) ** 2 * t.area for t in tris)
    svv = sum((dot(t.centroid, e2) - mv) ** 2 * t.area for t in tris)
    suv = sum((dot(t.centroid, e1) - mu) * (dot(t.centroid, e2) - mv) * t.area for t in tris)
    theta = 0.5 * math.atan2(2.0 * suv, suu - svv)
    a = unit((e1[0] * math.cos(theta) + e2[0] * math.sin(theta), e1[1] * math.cos(theta) + e2[1] * math.sin(theta), e1[2] * math.cos(theta) + e2[2] * math.sin(theta)))
    b = cross(die, a)

    def extent(axis: Vec) -> float:
        values = [dot(v, axis) for t in tris for v in t.vertices]
        return max(values) - min(values)

    ea, eb = extent(a), extent(b)
    long_axis, cross_axis, length, width = (a, b, ea, eb) if ea >= eb else (b, a, eb, ea)
    return {
        "long_axis": [round(c, 5) for c in long_axis], "cross_axis": [round(c, 5) for c in cross_axis],
        "length_mm": round(length, 3), "width_mm": round(width, 3),
    }


def _torus_radii(shape: Any, meshes: Sequence[FaceMesh]) -> List[Dict[str, Any]]:
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore

    torus_meshes = {f.index: f for f in meshes if f.surface == "torus"}
    if not torus_meshes:
        return []
    faces = _faces(shape)
    out: List[Dict[str, Any]] = []
    for index, mesh in torus_meshes.items():
        torus = BRepAdaptor_Surface(faces[index]).Torus()
        location, direction = torus.Axis().Location(), torus.Axis().Direction()
        origin: Vec = (float(location.X()), float(location.Y()), float(location.Z()))
        axis: Vec = (float(direction.X()), float(direction.Y()), float(direction.Z()))
        major = float(torus.MajorRadius())
        outward = 0.0
        for t in mesh.triangles:
            rel = sub(t.centroid, origin)
            radial = sub(rel, scale(axis, dot(rel, axis)))
            m = math.sqrt(dot(radial, radial))
            if m < 1e-9:
                continue
            ring = scale(radial, major / m)
            tube_centre = (origin[0] + ring[0], origin[1] + ring[1], origin[2] + ring[2])
            outward += dot(t.normal, sub(t.centroid, tube_centre)) * t.area
        out.append({"kind": "corner" if outward > 0 else "fillet", "radius_mm": round(float(torus.MinorRadius()), 3), "surface": "torus", "face_ids": [index]})
    return out


def measure_radii(shape: Any, meshes: Sequence[FaceMesh]) -> List[Dict[str, Any]]:
    arcs = [
        {"kind": "fillet" if c.concave else "corner", "radius_mm": round(c.radius_mm, 3), "surface": "cylinder", "face_ids": list(c.face_ids)}
        for c in cylinders(meshes) if c.kind == "cylinder" and c.sweep_deg < FULL_SWEEP_DEG
    ]
    return sorted(arcs + _torus_radii(shape, meshes), key=lambda r: (r["kind"], r["radius_mm"], r["face_ids"]))


def _section_thickness(meshes: Sequence[FaceMesh], wall: Dict[str, Any]) -> Dict[str, Any]:
    area = {f.index: f.area for f in meshes}
    faces = [{"face_id": f["face_id"], "thickness_mm": f["thickness_mm"]} for f in wall["faces"]]
    if not faces:
        return {"min_mm": None, "nominal_mm": None, "max_mm": None, "resolution_mm": wall["resolution_mm"], "faces": []}
    ordered = sorted(faces, key=lambda f: f["thickness_mm"])
    half = sum(area.get(f["face_id"], 0.0) for f in ordered) / 2.0
    running = 0.0
    nominal = ordered[-1]["thickness_mm"]
    for f in ordered:
        running += area.get(f["face_id"], 0.0)
        if running >= half:
            nominal = f["thickness_mm"]
            break
    return {
        "min_mm": ordered[0]["thickness_mm"], "nominal_mm": nominal, "max_mm": ordered[-1]["thickness_mm"],
        "resolution_mm": wall["resolution_mm"], "faces": faces,
    }


def _sharp_edges(shape: Any) -> Dict[str, Any]:
    edges = sharp_edge_length(shape, detail=True, concavity=True).get("edges", [])
    internal = [e for e in edges if e.get("concavity") == "internal"]
    external = [e for e in edges if e.get("concavity") == "external"]
    return {
        "internal_count": len(internal), "internal_length_mm": round(sum(e["length_mm"] for e in internal), 3),
        "external_count": len(external), "external_length_mm": round(sum(e["length_mm"] for e in external), 3),
        "unknown_count": len(edges) - len(internal) - len(external),
        "internal_edges": [{"length_mm": round(e["length_mm"], 3), "face_ids": e["face_ids"]} for e in internal],
    }


class ForgingFeatureExtractor:
    def extract(
        self,
        shape: Any,
        bbox_dims: Sequence[float],
        face_map: Optional[List[Any]] = None,
        face_map_tri_total: int = 0,
        die_direction_override: Optional[Tuple[float, float, float]] = None,
    ) -> Dict[str, Any]:
        diagonal = math.sqrt(sum(float(x) ** 2 for x in bbox_dims))
        deflection = max(0.1, diagonal * 0.001)
        meshes = tessellate_faces(shape, linear_deflection=deflection)
        die = choose_pull_direction(meshes, SIDE_WALL_DEG, die_direction_override)
        silhouette = parting_plane_silhouette(shape, die.vector, deflection, with_faces=True)
        draft = analyze_draft(meshes, die.vector, SIDE_WALL_DEG, 90.0)
        wall = measure_wall_thickness(meshes, deflection)
        holes = recognize_holes(meshes, die.vector)
        trapped = trapped_cores(shape, die.vector, linear_deflection=deflection)
        plan = plan_directions(meshes, die.vector)
        profile = section_area_profile(shape, plan["long_axis"], linear_deflection=deflection) if plan["long_axis"] else None

        stable_face_ids: Dict[int, str] = {}
        try:
            stable_face_ids = build_stable_face_id_map(shape)
        except Exception as e:
            logger.warning(f"[Forging] stable_face_id build failed: {e}")
        features = hole_features(holes["holes"], stable_face_ids)
        features += face_features(shape, bbox_dims, die.vector, [f for h in holes["holes"] for f in h["face_ids"]], stable_face_ids)
        try:
            annotate_occurrence_extents(shape, features)
        except Exception as e:
            logger.warning(f"[Forging] feature extents failed: {e}")

        logger.info(
            f"[Forging] die={[round(c, 3) for c in die.vector]} ({die.source}) projected_area={silhouette['area_mm2']:.1f}mm2 "
            f"perimeter={silhouette['parting_perimeter_mm']:.1f}mm undercut_area={die.undercut_area_mm2:.1f}mm2 "
            f"holes={len(holes['holes'])} trapped_volumes={trapped['core_count']}"
        )
        return {
            "extraction_version": VERSION,
            "die_direction": {
                "vector": [round(c, 5) for c in die.vector],
                "source": die.source,
                "axis": die.nearest_axis(),
                "undercut_area_mm2": round(die.undercut_area_mm2, 2),
                "alternatives": [{"vector": [round(c, 5) for c in a.direction], "undercut_area_mm2": round(a.undercut_area_mm2, 2)} for a in die.alternatives],
            },
            "projected_area_mm2": round(silhouette["area_mm2"], 2),
            "parting_footprint_mm": [round(x, 3) for x in silhouette["footprint_mm"]],
            "parting_perimeter_mm": round(silhouette["parting_perimeter_mm"], 2),
            "die_depth_mm": round(silhouette["pull_extent_mm"], 3),
            "parting_line": parting_line(meshes, die.vector, SIDE_WALL_DEG),
            "plan": plan,
            "section_profile": profile,
            "draft": {
                "wall_area_mm2": draft["wall_area_mm2"],
                "undercut_area_mm2": draft["area_by_class_mm2"]["undercut"],
                "avg_draft_angle_deg": draft["avg_draft_angle_deg"],
                "faces": [
                    {"face_id": f["face_id"], "surface": f["surface"], "draft_deg": f["judged_draft_deg"], "draft_basis": f["draft_basis"],
                     "wall_area_mm2": f["wall_area_mm2"], "undercut_fraction": f["undercut_fraction"]}
                    for f in draft["faces"]
                ],
            },
            "section_thickness": _section_thickness(meshes, wall),
            "holes": [
                {"id": h["id"], "variant": h["variant"], "diameter_mm": h["diameter_mm"], "depth_mm": h["depth_mm"], "depth_to_diameter": h["depth_to_diameter"],
                 "angle_to_die_deg": h["angle_to_pull_deg"], "axis": h["axis"], "face_ids": h["face_ids"]}
                for h in holes["holes"]
            ],
            "radii": measure_radii(shape, meshes),
            "sharp_edges": _sharp_edges(shape),
            "trapped_volumes": {"count": trapped["core_count"], "volumes": trapped["cores"]},
            "feature_graph_v2": {
                "metadata": {"face_map": face_map or [], "stl_tri_total": face_map_tri_total or None, "stable_face_ids": stable_face_ids},
                "features": features,
                "measurements": die_measurements(meshes, silhouette, die.vector, plan, solid_volume(shape), deflection * 2.0),
                "conditions": [],
            },
        }
