from __future__ import annotations

import logging
import math
from dataclasses import replace
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

from .feature_models import MachiningFeatureType, MachiningFeature, MachiningFeatureTree
from .toroid_features import classify_toroid as _classify_toroid
from shared.error_reporting import report_failure
from shared.part_family import MILLED, TURNED_FAMILIES
from shared.machining_geometry import (
    TAP_DRILL_RANGES as _TAP_DRILL_RANGES,
    HELICOIL_DRILL_RANGES as _HELICOIL_DRILL_RANGES,
    MAX_COAXIAL_DIST_MM as _MAX_COAXIAL_DIST_MM,
    HOLE_MIN_SWEEP_RAD,
    SLIVER_MM,
    classify_hole as _classify_hole,
    annotate_hole_depth as _annotate_hole_depth,
    classify_cone as _classify_cone,
    give_holes_their_points as _give_holes_their_points, cone_is_surface as _cone_is_surface,
    countersink_mouths as _countersink_mouths,
    same_axis_line as _same_axis_line,
    detect_counterbores as _detect_counterbores,
    detect_multistep_holes as _detect_multistep_holes,
    point_to_axis_distance as _point_to_axis_distance,
    angle_around_axis as _angle_around_axis,
    axis_range as _axis_range,
    axis_span as _axis_span,
    part_bounding_box as _part_bounding_box,
    collect_cylinders as _collect_cylinders_fn,
    slanted_plane_is_edge_band as _slanted_plane_is_edge_band,
    turning_line_point,
)

logger = logging.getLogger(__name__)

_MIN_FILLET_RADIUS_MM = 0.5

_STRUCTURAL_FACE_AXIS_TOL_MM = 0.05

_RADIAL_FLOOR_MAX_DOT = 0.15

_TURNED_FLAT_TOL_MM = 0.02

_TURNED_FLAT_CHORD_TOL_MM = 0.05


def _is_bore(f: MachiningFeature) -> bool:
    return f.type == "SimpleHole" and f.variant in ("through", "blind", "threaded")


def _is_plain_bore(f: MachiningFeature) -> bool:
    return f.type == "SimpleHole" and f.variant in ("through", "blind")


def _merge_counterbores(features: List[MachiningFeature], bore_id_to_cyl: Dict[str, Dict]) -> List[MachiningFeature]:
    counterbores = _detect_counterbores([f for f in features if _is_bore(f)], bore_id_to_cyl)
    if not counterbores:
        return features
    by_id = {f.id: f for f in features}
    absorbed: set = set()
    added: List[MachiningFeature] = []
    for cb_idx, (outer_id, inner_id, params) in enumerate(counterbores):
        inner_tapped = by_id[inner_id].variant == "threaded"
        members = [outer_id] if inner_tapped else [outer_id, inner_id]
        added.append(MachiningFeature(
            id=f"cbore_{cb_idx}",
            type="MultiStepHole",
            variant="counterbore",
            params=params,
            confidence=0.78,
            children=[outer_id, inner_id],
            face_ids=list(set(fid for m in members for fid in bore_id_to_cyl.get(m, {}).get("face_indices", []))),
        ))
        absorbed.update(members)
    return [f for f in features if f.id not in absorbed] + added


class MachiningFeatureRecognizer:

    def recognize(self, shape, family: str) -> MachiningFeatureTree:
        face_counts = _count_face_types(shape)
        n_cyl = face_counts["cyl"]
        n_planar = face_counts["planar"]
        n_cone = face_counts["cone"]
        n_torus = face_counts["torus"]

        logger.info(
            f"[machining_features] family={family} "
            f"cyl_faces={n_cyl} "
            f"planar_faces={n_planar} "
            f"cone_faces={n_cone} "
            f"torus_faces={n_torus}"
        )

        debug: Dict = {
            "recognizer_used": family,
            "face_counts": face_counts,
            "candidate_features": {},
        }

        if family in TURNED_FAMILIES:
            tree = self._recognize_turned(shape, family)
        else:
            tree = self._recognize_milled(shape)

        debug["candidate_features"] = {f.type: f.params for f in tree.features[:10]}
        tree.debug = debug

        try:
            from .face_coverage import enumerate_faces, account_face_coverage
            tree.coverage = account_face_coverage(enumerate_faces(shape), tree.features)
            cov = tree.coverage
            logger.info(
                f"[machining_features] face coverage {cov['claimed_face_count']}/{cov['face_count']} "
                f"faces, area {cov['claimed_area_fraction']}, "
                f"multiply-claimed={len(cov['multiply_claimed_faces'])}"
            )
        except Exception:
            tree.warnings.append(report_failure("Face coverage accounting", logger))

        try:
            from .face_classification import detect_polygon_rings
            tree.polygon_candidates = [
                {k: (list(v) if isinstance(v, tuple) else v) for k, v in ring.items()}
                for ring in detect_polygon_rings(shape, set(), part_bbox=_part_bounding_box(shape))
            ]
        except Exception:
            tree.warnings.append(report_failure("Polygon ring detection", logger))

        n_with_ids = sum(1 for f in tree.features if f.face_ids)
        sample = tree.features[0].face_ids[:5] if tree.features else []
        logger.info(
            f"[machining_features] extracted {len(tree.features)} features "
            f"types={list({f.type for f in tree.features})} "
            f"face_ids_populated={n_with_ids}/{len(tree.features)} sample={sample}"
        )
        return tree

    def _recognize_turned(self, shape, family: str) -> MachiningFeatureTree:
        features: List[MachiningFeature] = []
        warnings: List[str] = []

        try:
            bbox = _part_bounding_box(shape)
        except Exception:
            warnings.append(report_failure("Bounding box", logger))
            return MachiningFeatureTree(family=family, features=[], warnings=warnings)

        main_axis = self._dominant_cylinder_axis(shape)
        on_axis = turning_line_point(shape, main_axis)

        raw_cylinders = self._collect_cylinders(shape, main_axis, bbox, on_axis)
        cylinders = _deduplicate_cylinders(raw_cylinders)
        cones = self._collect_cones(shape)
        toroids = self._collect_toroids(shape)
        hole_flats: List[Dict] = []
        turned_radii = {i: c["radius"] for c in raw_cylinders if c["kind"] == "external_diameter" for i in c["face_indices"]}
        bottom_walls: Dict[int, List[int]] = {}
        prismatic = self._collect_prismatic_pockets(
            shape, main_axis, bbox, radial=True, hole_flats=hole_flats, on_axis=on_axis, turned_radii=turned_radii,
            hole_bottom_walls=bottom_walls,
        )
        _give_holes_their_bottoms(cylinders, bottom_walls)
        cones = _give_holes_their_points(cones, cylinders)

        offset_profile = [c for c in raw_cylinders if c["kind"] == "offset_profile"]
        if offset_profile:
            from .axigroove import detect_axigroove
            teeth = detect_axigroove(shape, offset_profile, main_axis)
            if teeth:
                features.append(MachiningFeature(
                    id="axigroove_0", type="AxiGroove", variant="default",
                    params=teeth["params"], confidence=0.85, face_ids=teeth["face_ids"],
                ))
            else:
                warnings.append(
                    f"{len(offset_profile)} off-axis convex face(s) with no rotational tooth symmetry — "
                    "not turnable about the spindle axis and not recognised as a feature."
                )

        kind_counts: Dict[str, int] = {}
        for c in cylinders:
            kind_counts[c["kind"]] = kind_counts.get(c["kind"], 0) + 1
        logger.info(
            f"[turned] raw_cyl={len(raw_cylinders)} deduped={len(cylinders)} "
            f"kinds={kind_counts} "
            f"cones={len(cones)} toroids={len(toroids)} prismatic={len(prismatic)}"
        )

        try:
            from .internal_step_cuts import detect_internal_step_cuts
            step_cuts = detect_internal_step_cuts(shape, main_axis, on_axis, raw_cylinders, set())
        except Exception:
            warnings.append(report_failure("Internal step cut detection", logger))
            step_cuts = []
        step_cut_faces = {i for cut in step_cuts for i in cut["face_indices"]}
        step_cut_cylinders = {i for cut in step_cuts for i in cut["cylinder_faces"]}

        cross_cylinders = [c for c in cylinders if c["kind"] == "cross_hole"]
        recesses: List[Tuple[Dict, Tuple[MachiningFeatureType, str, Dict]]] = []
        for p in prismatic:
            result = _classify_prismatic_turned(p, main_axis)
            if result is None or set(p["face_indices"]) & step_cut_faces:
                continue
            if p["radial"] and p["wall_faces"] and any(set(p["wall_faces"]) <= set(c.get("face_indices", [])) for c in cross_cylinders):
                continue
            recesses.append((p, result))
        recess_faces = {i for p, _result in recesses if p["radial"] for i in p["face_indices"]}

        try:
            _own_hole_bottoms(shape, prismatic, cross_cylinders, recess_faces)
        except Exception:
            warnings.append(report_failure("Hole bottom ownership", logger))
        recesses = [(p, result) for p, result in recesses if p["radial"] or p["face_indices"][0] not in recess_faces]
        half_turns = [c for c in raw_cylinders if c["kind"] == "cross_hole" and c.get("u_range", 2.0 * math.pi) < HOLE_MIN_SWEEP_RAD]
        recess_ends = {i for c in half_turns for i in c.get("face_indices", [])} & recess_faces

        try:
            from .wall_openings import detect_wall_openings
            wall_openings = detect_wall_openings(
                shape, main_axis, on_axis, raw_cylinders,
                {i for p, _result in recesses for i in p["face_indices"]} | step_cut_faces, HOLE_MIN_SWEEP_RAD,
            )
        except Exception:
            warnings.append(report_failure("Wall opening detection", logger))
            wall_openings = []
        recess_ends |= {i for o in wall_openings for i in o["arc_faces"]}

        mouths = _countersink_mouths(cones, cylinders)

        ext_idx = bore_idx = cross_idx = 0
        cross_feature_ids: List[str] = []
        bore_id_to_cyl: Dict[str, Dict] = {}

        for cyl in cylinders:
            if cyl["kind"] == "cross_hole" and set(cyl.get("face_indices", [])) <= recess_ends:
                continue
            if cyl.get("face_indices") and set(cyl["face_indices"]) <= step_cut_cylinders:
                continue
            diameter_mm = round(cyl["radius"] * 2.0, 3)
            kind = cyl["kind"]

            cx, cy, cz = cyl["centroid"]
            centroid = [round(cx, 3), round(cy, 3), round(cz, 3)]
            face_ids = cyl.get("face_indices", [])

            if kind == "external_diameter":
                features.append(MachiningFeature(
                    id=f"od_{ext_idx}",
                    type="Ring",
                    variant="outer_diameter",
                    params={
                        "diameter_mm": diameter_mm,
                        "length_mm": round(cyl["length"], 3),
                        "position_along_axis_mm": round(cyl["position"], 3),
                        "centroid": centroid,
                    },
                    confidence=0.90,
                    face_ids=face_ids,
                ))
                ext_idx += 1

            elif kind in ("through_hole", "blind_hole"):
                fid = f"bore_{bore_idx}"
                hole_variant, tap_spec, is_helicoil = _classify_hole(
                    diameter_mm, through=(kind == "through_hole"),
                    full_turn=cyl.get("u_range", 2.0 * math.pi) >= HOLE_MIN_SWEEP_RAD,
                    countersink_entry_mm=max((mouths.get(i, 0.0) for i in face_ids), default=0.0) or None,
                )

                params: Dict = {
                    "diameter_mm": diameter_mm,
                    "depth_mm": round(cyl["length"], 3),
                    "distance_from_axis_mm": round(cyl["dist_from_axis"], 3),
                    "centroid": centroid,
                }
                _annotate_hole_depth(params, diameter_mm, cyl["length"])
                flats = [f for f in hole_flats if set(f["wall_faces"]) & set(face_ids)]
                if flats:
                    params["flat_count"] = len(flats)
                    params["flat_mm"] = round(max(f["width_mm"] for f in flats), 3)
                    params["across_flat_mm"] = round(min(f["across_mm"] for f in flats), 3)
                if tap_spec:
                    params["spec"] = tap_spec
                    params["detection"] = "geometry_heuristic"
                    params["through"] = kind == "through_hole"
                    if is_helicoil:
                        params["helicoil_candidate"] = True

                features.append(MachiningFeature(
                    id=fid,
                    type="SimpleHole",
                    variant=hole_variant,
                    params=params,
                    confidence=0.85 if hole_variant == "through" else (0.55 if tap_spec else 0.80),
                    face_ids=face_ids,
                ))
                bore_id_to_cyl[fid] = cyl
                bore_idx += 1

            elif kind == "cross_hole":
                fid = f"cross_{cross_idx}"
                cross_params: Dict = {
                    "diameter_mm": diameter_mm,
                    "depth_mm": round(cyl["length"], 3),
                    "distance_from_axis_mm": round(cyl["dist_from_axis"], 3),
                    "angle_deg": round(cyl.get("angle_deg", 0.0), 1),
                    "centroid": centroid,
                }
                _annotate_hole_depth(cross_params, diameter_mm, cyl["length"])
                _, cross_tap_spec, cross_helicoil = _classify_hole(
                    diameter_mm, through=True, full_turn=cyl.get("u_range", 2.0 * math.pi) >= HOLE_MIN_SWEEP_RAD,
                )
                if cross_tap_spec:
                    cross_params["spec"] = cross_tap_spec
                    cross_params["detection"] = "geometry_heuristic"
                    if cross_helicoil:
                        cross_params["helicoil_candidate"] = True
                features.append(MachiningFeature(
                    id=fid,
                    type="SimpleHole",
                    variant="cross",
                    params=cross_params,
                    confidence=0.75,
                    face_ids=face_ids,
                ))
                cross_feature_ids.append(fid)
                cross_idx += 1

        bore_features = [f for f in features if _is_bore(f)]
        bore_face_ids_map = {f.id: f.face_ids for f in bore_features}
        axial_pcd_groups = _detect_pcd_from_axial_bores(bore_features, bore_id_to_cyl)
        pcd_feature_idx = 0
        if axial_pcd_groups:
            absorbed_bores: set = set()
            for group_ids, pcd_params in axial_pcd_groups:
                pcd_face_ids = list(set(
                    fid for gid in group_ids for fid in bore_face_ids_map.get(gid, [])
                ))
                group_features = [f for f in bore_features if f.id in group_ids]
                tap_specs = [f.params.get("spec") for f in group_features if f.variant == "threaded"]
                if tap_specs and all(s == tap_specs[0] for s in tap_specs):
                    pcd_params = {**pcd_params, "tap_spec": tap_specs[0], "hole_type": "tapped"}
                    if any(f.params.get("helicoil_candidate") for f in group_features):
                        pcd_params["helicoil_candidate"] = True
                features.append(MachiningFeature(
                    id=f"pcd_{pcd_feature_idx}",
                    type="SimpleHole",
                    variant="pcd_pattern",
                    params=pcd_params,
                    confidence=0.85,
                    children=group_ids,
                    face_ids=pcd_face_ids,
                ))
                absorbed_bores.update(group_ids)
                pcd_feature_idx += 1
            features = [f for f in features if f.id not in absorbed_bores]

        cross_features = [f for f in features if f.id in cross_feature_ids]
        cross_face_ids_map = {f.id: f.face_ids for f in cross_features}
        perp_pcd_groups = _detect_pcd_patterns(cross_features)
        if perp_pcd_groups:
            grouped_ids: set = set()
            for group_ids in perp_pcd_groups:
                group = [f for f in cross_features if f.id in group_ids]
                sample = group[0]
                pcd_face_ids = list(set(
                    fid for gid in group_ids for fid in cross_face_ids_map.get(gid, [])
                ))
                cross_specs = [f.params.get("spec") for f in group]
                cross_tap: Dict = (
                    {"tap_spec": cross_specs[0], "hole_type": "tapped"}
                    if cross_specs[0] and all(sp == cross_specs[0] for sp in cross_specs) else {}
                )
                if cross_tap and any(f.params.get("helicoil_candidate") for f in group):
                    cross_tap["helicoil_candidate"] = True
                features.append(MachiningFeature(
                    id=f"pcd_{pcd_feature_idx}",
                    type="SimpleHole",
                    variant="pcd_pattern",
                    params={
                        "pcd_mm": round(sample.params["distance_from_axis_mm"] * 2.0, 3),
                        "hole_count": len(group),
                        "hole_diameter_mm": sample.params["diameter_mm"],
                        "depth_mm": round(sum(f.params["depth_mm"] for f in group) / len(group), 3),
                        **cross_tap,
                    },
                    confidence=0.82,
                    children=group_ids,
                    face_ids=pcd_face_ids,
                ))
                grouped_ids.update(group_ids)
                pcd_feature_idx += 1
            features = [f for f in features if f.id not in grouped_ids]

        for cone_idx, cone in enumerate(cones):
            if _cone_is_surface(cone, cylinders):
                continue
            edge_variant, params, conf = _classify_cone(cone, cylinders)
            features.append(MachiningFeature(
                id=f"{edge_variant}_{cone_idx}",
                type="Edge",
                variant=edge_variant,
                params=params,
                confidence=conf,
                face_ids=cone.get("face_indices", []),
            ))

        multistep_bores = [f for f in features if _is_plain_bore(f)]
        multistep_groups = _detect_multistep_holes(multistep_bores, bore_id_to_cyl)
        multistep_absorbed: set = set()
        for ms_idx, (member_ids, ms_params) in enumerate(multistep_groups):
            features.append(MachiningFeature(
                id=f"mstep_{ms_idx}",
                type="MultiStepHole",
                variant="stepped",
                params=ms_params,
                confidence=0.75,
                children=member_ids,
                face_ids=ms_params.get("face_ids", []),
            ))
            multistep_absorbed.update(member_ids)
        if multistep_absorbed:
            features = [f for f in features if f.id not in multistep_absorbed]

        features = _merge_counterbores(features, bore_id_to_cyl)

        for tor_idx, tor in enumerate(toroids):
            ftype, variant, params = _classify_toroid(tor, turned=True, turning_axis=main_axis, on_axis=on_axis)
            features.append(MachiningFeature(
                id=f"{variant}_{tor_idx}",
                type=ftype,
                variant=variant,
                params=params,
                confidence=0.80,
                face_ids=tor.get("face_indices", []),
            ))

        for p_idx, (p, (ftype, variant, params)) in enumerate(recesses):
            features.append(MachiningFeature(
                id=f"{ftype}_{p_idx}",
                type=ftype,
                variant=variant,
                params=params,
                confidence=0.70,
                face_ids=p.get("face_indices", []),
            ))

        for o_idx, opening in enumerate(wall_openings):
            features.append(MachiningFeature(
                id=f"wall_slot_{o_idx}",
                type="Slot",
                variant="radial",
                params=opening["params"],
                confidence=0.75,
                face_ids=opening["face_indices"],
            ))

        for s_idx, cut in enumerate(step_cuts):
            features.append(MachiningFeature(
                id=f"step_slot_{s_idx}",
                type="Slot",
                variant="radial",
                params=cut["params"],
                confidence=0.70,
                face_ids=cut["face_indices"],
            ))

        if not features:
            warnings.append(
                "No CNC features recognized. Family classification may be incorrect "
                "or geometry uses unsupported surface types."
            )

        return MachiningFeatureTree(family=family, features=features, warnings=warnings)

    def _recognize_milled(self, shape) -> MachiningFeatureTree:
        features: List[MachiningFeature] = []
        warnings: List[str] = []

        try:
            bbox = _part_bounding_box(shape)
        except Exception:
            warnings.append(report_failure("Bounding box", logger))
            return MachiningFeatureTree(family=MILLED, features=[], warnings=warnings)

        datum_axis = self._dominant_planar_normal(shape)

        raw_cylinders = self._collect_cylinders(shape, datum_axis, bbox)
        cylinders = _deduplicate_cylinders(raw_cylinders)
        cones = self._collect_cones(shape)
        hole_bottoms: set = set()
        bottom_walls: Dict[int, List[int]] = {}
        prismatic = self._collect_prismatic_pockets(shape, datum_axis, bbox, hole_bottoms, hole_bottom_walls=bottom_walls)
        _give_holes_their_bottoms(cylinders, bottom_walls)
        cones = _give_holes_their_points(cones, cylinders)
        toroids = self._collect_toroids(shape)

        logger.info(
            f"[milled] raw_cyl={len(raw_cylinders)} deduped={len(cylinders)} "
            f"cones={len(cones)} prismatic={len(prismatic)} toroids={len(toroids)}"
        )

        bore_idx = 0
        bore_id_to_cyl: Dict[str, Dict] = {}

        half_turns = [c for c in cylinders if c["kind"] in ("through_hole", "blind_hole", "cross_hole")
                      and c.get("u_range", 2.0 * math.pi) < HOLE_MIN_SWEEP_RAD]
        walls_of = None
        if len(half_turns) >= 2:
            from shared.face_topology import FaceTopology
            topology = FaceTopology(shape)
            walls_of = lambda cyl: topology.walls_of(list(cyl.get("face_indices", [])), cyl["axis"])  # noqa: E731
        slot_ends = _pair_slot_ends(half_turns, walls_of)
        slot_arc_ids = {id(a) for a, _b, _d in slot_ends} | {id(b) for _a, b, _d in slot_ends}
        seen_slots: set = set()
        slot_idx = -1
        for a, b, distance in slot_ends:
            r = (a["radius"] + b["radius"]) / 2
            lo = max(a["axial_range"][0], b["axial_range"][0])
            hi = min(a["axial_range"][1], b["axial_range"][1])
            ax = a["axis"]
            mid = [(a["centroid"][k] + b["centroid"][k]) / 2 for k in range(3)]
            along = sum(mid[k] * ax[k] for k in range(3))
            shift = (lo + hi) / 2 - along
            centre = [mid[k] + shift * ax[k] for k in range(3)]
            slot_idx += 1
            features.append(MachiningFeature(
                id=f"slot_{slot_idx}",
                type="Slot",
                variant="straight",
                params={
                    "width_mm": round(2 * r, 3),
                    "length_mm": round(distance + 2 * r, 3),
                    "centre_distance_mm": round(distance, 3),
                    "end_radius_mm": round(r, 3),
                    "depth_mm": round(hi - lo, 3),
                    "area_mm2": round(2 * r * distance + math.pi * r * r, 3),
                    "centroid": [round(c, 3) for c in centre],
                },
                confidence=0.75,
                face_ids=sorted(set(a.get("face_indices", [])) | set(b.get("face_indices", []))),
            ))
        mouths = _countersink_mouths(cones, cylinders)

        round_idx = 0
        for cyl in cylinders:
            if id(cyl) in slot_arc_ids:
                continue
            sweep = cyl.get("u_range", 2.0 * math.pi)
            if sweep < HOLE_MIN_SWEEP_RAD:
                if cyl["radius"] >= MIN_ARC_RADIUS_MM:
                    rx, ry, rz = cyl["centroid"]
                    features.append(MachiningFeature(
                        id=f"arc_{round_idx}",
                        type="Edge",
                        variant="round",
                        params={
                            "radius_mm": round(cyl["radius"], 3),
                            "sweep_deg": round(math.degrees(sweep), 1),
                            "concave": cyl["kind"] in ("through_hole", "blind_hole", "cross_hole"),
                            "centroid": [round(rx, 3), round(ry, 3), round(rz, 3)],
                        },
                        confidence=0.70,
                        face_ids=cyl.get("face_indices", []),
                    ))
                    round_idx += 1
                continue
            if cyl["kind"] in ("external_diameter", "offset_profile"):
                continue
            diameter_mm = round(cyl["radius"] * 2.0, 3)
            cx, cy, cz = cyl["centroid"]
            centroid = [round(cx, 3), round(cy, 3), round(cz, 3)]
            fid = f"bore_{bore_idx}"

            kind = cyl["kind"] if cyl["kind"] in ("through_hole", "blind_hole") else "blind_hole"
            hole_variant, tap_spec, is_helicoil = _classify_hole(
                diameter_mm, through=(kind == "through_hole"),
                countersink_entry_mm=max((mouths.get(i, 0.0) for i in cyl.get("face_indices", [])), default=0.0) or None,
            )

            params: Dict = {
                "diameter_mm": diameter_mm,
                "depth_mm": round(cyl["length"], 3),
                "centroid": centroid,
            }
            _annotate_hole_depth(params, diameter_mm, cyl["length"])
            if tap_spec:
                params["spec"] = tap_spec
                params["detection"] = "geometry_heuristic"
                params["through"] = kind == "through_hole"
                if is_helicoil:
                    params["helicoil_candidate"] = True

            features.append(MachiningFeature(
                id=fid,
                type="SimpleHole",
                variant=hole_variant,
                params=params,
                confidence=0.85 if hole_variant == "through" else (0.55 if tap_spec else 0.80),
                face_ids=cyl.get("face_indices", []),
            ))
            bore_id_to_cyl[fid] = cyl
            bore_idx += 1

        multistep_groups = _detect_multistep_holes(
            [f for f in features if _is_plain_bore(f)],
            bore_id_to_cyl,
        )
        multistep_absorbed: set = set()
        for ms_idx, (member_ids, ms_params) in enumerate(multistep_groups):
            features.append(MachiningFeature(
                id=f"mstep_{ms_idx}",
                type="MultiStepHole",
                variant="stepped",
                params=ms_params,
                confidence=0.75,
                children=member_ids,
                face_ids=ms_params.get("face_ids", []),
            ))
            multistep_absorbed.update(member_ids)
        if multistep_absorbed:
            features = [f for f in features if f.id not in multistep_absorbed]

        features = _merge_counterbores(features, bore_id_to_cyl)

        for cone_idx, cone in enumerate(cones):
            if _cone_is_surface(cone, cylinders):
                continue
            edge_variant, params, conf = _classify_cone(cone, cylinders)
            features.append(MachiningFeature(
                id=f"{edge_variant}_{cone_idx}",
                type="Edge",
                variant=edge_variant,
                params=params,
                confidence=conf,
                face_ids=cone.get("face_indices", []),
            ))

        for p_idx, p in enumerate(prismatic):
            ftype, variant, params = _classify_prismatic(p, datum_axis)
            features.append(MachiningFeature(
                id=f"{ftype}_{p_idx}",
                type=ftype,
                variant=variant,
                params=params,
                confidence=0.68,
                face_ids=p.get("face_indices", []),
            ))

        for tor_idx, tor in enumerate(toroids):
            ftype, variant, params = _classify_toroid(tor)
            features.append(MachiningFeature(
                id=f"{variant}_{tor_idx}",
                type=ftype,
                variant=variant,
                params=params,
                confidence=0.80,
                face_ids=tor.get("face_indices", []),
            ))

        try:
            from .undercut_groove import find_undercut_grooves, floor_directions
            features = _with_undercut_grooves(features, find_undercut_grooves(shape, floor_directions(shape)))
        except Exception:
            warnings.append(report_failure("Undercut groove detection", logger))

        claimed_face_ids: set = set()
        for f in features:
            claimed_face_ids.update(f.face_ids)
        claimed_face_ids.update(hole_bottoms)

        try:
            from .face_classification import detect_cutout_rings
            cutouts = detect_cutout_rings(shape, claimed_face_ids, datum_axis, part_bbox=bbox)
        except Exception:
            cutouts = []
            warnings.append(report_failure("Cutout ring detection", logger))
        for cutout_idx, cutout in enumerate(cutouts):
            features.append(MachiningFeature(
                id=f"cutout_{cutout_idx}",
                type="Cutout",
                params={
                    "side_count": cutout["side_count"],
                    "area_mm2": cutout["area_mm2"],
                    "centroid": list(cutout["centroid"]),
                    "bbox": cutout["bbox"],
                },
                confidence=0.70,
                face_ids=cutout["face_indices"],
            ))
            claimed_face_ids.update(cutout["face_indices"])

        try:
            from .face_classification import classify_and_group_milled_faces
            regions = classify_and_group_milled_faces(shape, claimed_face_ids)
        except Exception:
            regions = []
            warnings.append(report_failure("Face classification", logger))
        for region_idx, region in enumerate(regions):
            ftype = region["feature_type"]
            features.append(MachiningFeature(
                id=f"{ftype}_{region_idx}",
                type=ftype,
                params={
                    "area_mm2": region["area_mm2"],
                    "centroid": list(region["centroid"]),
                    "bbox": region["bbox"],
                },
                confidence=0.60,
                face_ids=region["face_indices"],
            ))

        if not features:
            warnings.append(
                "No milled features recognized. Geometry may use unsupported surface types "
                "or the part may require manual feature tagging."
            )

        return MachiningFeatureTree(family=MILLED, features=features, warnings=warnings)

    def _dominant_planar_normal(self, shape) -> Tuple[float, float, float]:
        from OCC.Core.GeomAbs import GeomAbs_Plane  # type: ignore
        from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
        from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
        from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
        from OCC.Core.BRepGProp import brepgprop  # type: ignore
        from OCC.Core.GProp import GProp_GProps  # type: ignore

        best_area = 0.0
        best_normal = (0.0, 0.0, 1.0)
        exp = TopExp_Explorer(shape, TopAbs_FACE)
        while exp.More():
            face = exp.Current()
            surf = BRepAdaptor_Surface(face)
            if surf.GetType() == GeomAbs_Plane:
                try:
                    gprops = GProp_GProps()
                    brepgprop.SurfaceProperties(face, gprops)
                    area = gprops.Mass()
                    if area > best_area:
                        best_area = area
                        n = surf.Plane().Axis().Direction()
                        best_normal = (abs(n.X()), abs(n.Y()), abs(n.Z()))
                except Exception:
                    pass
            exp.Next()
        return best_normal

    def _dominant_cylinder_axis(self, shape) -> Tuple[float, float, float]:
        from shared.machining_geometry import dominant_cylinder_axis
        axis = dominant_cylinder_axis(shape)
        logger.info(f"[machining_features] dominant_axis={axis}")
        return axis if axis is not None else (0.0, 0.0, 1.0)

    def _collect_cylinders(
        self,
        shape,
        main_axis: Tuple[float, float, float],
        bbox: Dict,
        axis_point: Optional[Tuple[float, float, float]] = None,
    ) -> List[Dict]:
        return _collect_cylinders_fn(shape, main_axis, bbox, axis_point)

    def _collect_cones(self, shape) -> List[Dict]:
        from OCC.Core.GeomAbs import GeomAbs_Cone  # type: ignore
        from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
        from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
        from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
        from shared.bspline_cylinder import face_is_internal
        from shared.face_topology import FaceTopology

        topology = None
        results = []
        face_idx = 0
        exp = TopExp_Explorer(shape, TopAbs_FACE)
        while exp.More():
            face = exp.Current()
            surf = BRepAdaptor_Surface(face)
            if surf.GetType() == GeomAbs_Cone:
                cone = surf.Cone()
                half_angle_deg = abs(math.degrees(cone.SemiAngle()))
                loc = cone.Location()
                ref_radius = cone.RefRadius()
                sin_a = math.sin(cone.SemiAngle())
                radii = [ref_radius + v * sin_a for v in (surf.FirstVParameter(), surf.LastVParameter())]
                d = cone.Axis().Direction()
                if topology is None:
                    topology = FaceTopology(shape)
                results.append({
                    "half_angle_deg": half_angle_deg,
                    "ref_radius": ref_radius,
                    "min_radius": min(radii),
                    "max_radius": max(radii),
                    "centroid": (loc.X(), loc.Y(), loc.Z()),
                    "concave": face_is_internal(face, (loc.X(), loc.Y(), loc.Z()), (d.X(), d.Y(), d.Z())),
                    "adjacent_faces": sorted(topology.neighbours(face_idx)),
                    "face_indices": [face_idx],
                })
            face_idx += 1
            exp.Next()
        return results

    def _collect_toroids(self, shape) -> List[Dict]:
        from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
        from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
        from OCC.Core.TopoDS import topods  # type: ignore
        from .toroid_features import torus_face_facts, merge_torus_patches

        patches = []
        face_idx = 0
        exp = TopExp_Explorer(shape, TopAbs_FACE)
        while exp.More():
            facts = torus_face_facts(topods.Face(exp.Current()), face_idx)
            if facts is not None and facts["minor_radius"] >= _MIN_FILLET_RADIUS_MM:
                patches.append(facts)
            face_idx += 1
            exp.Next()
        if len(patches) > 500:
            logger.warning(
                f"[cnc_recognizer] {len(patches)} torus faces after radius filter — "
                f"likely STEP quality issue; suppressing all fillet/groove features"
            )
            return []
        return merge_torus_patches(patches)

    def _collect_prismatic_pockets(
        self,
        shape,
        main_axis: Tuple[float, float, float],
        bbox: Optional[Dict] = None,
        hole_bottoms: Optional[set] = None,
        hole_bottom_walls: Optional[Dict[int, List[int]]] = None,
        radial: bool = False,
        hole_flats: Optional[List[Dict]] = None,
        on_axis: Optional[Tuple[float, float, float]] = None,
        turned_radii: Optional[Dict[int, float]] = None,
    ) -> List[Dict]:
        from OCC.Core.GeomAbs import GeomAbs_Plane  # type: ignore
        from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
        from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
        from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
        from OCC.Core.BRepBndLib import brepbndlib  # type: ignore
        from OCC.Core.Bnd import Bnd_Box  # type: ignore

        from OCC.Core.TopoDS import topods  # type: ignore
        from shared.feature_extent import faces_box
        from .recessed_floor import RecessedFloors

        ax, ay, az = main_axis
        axis_lo, axis_hi = _axis_range(bbox, (ax, ay, az)) if bbox is not None else (None, None)
        if on_axis is None and bbox is not None:
            on_axis = ((bbox["xmin"] + bbox["xmax"]) / 2, (bbox["ymin"] + bbox["ymax"]) / 2, (bbox["zmin"] + bbox["zmax"]) / 2)
        floors = RecessedFloors(shape)
        pockets = []
        face_idx = 0
        exp = TopExp_Explorer(shape, TopAbs_FACE)
        while exp.More():
            face = exp.Current()
            surf = BRepAdaptor_Surface(face)
            if surf.GetType() == GeomAbs_Plane:
                plane = surf.Plane()
                n = plane.Axis().Direction()
                nx, ny, nz = n.X(), n.Y(), n.Z()
                dot_with_axis = abs(nx * ax + ny * ay + nz * az)
                across_axis = radial and on_axis is not None and dot_with_axis < _RADIAL_FLOOR_MAX_DOT
                if not across_axis and dot_with_axis > 0.85 and _slanted_plane_is_edge_band(topods.Face(face), dot_with_axis):
                    face_idx += 1
                    exp.Next()
                    continue
                if dot_with_axis > 0.85 or across_axis:
                    fbox = Bnd_Box()
                    brepbndlib.Add(face, fbox)
                    xmin, ymin, zmin, xmax, ymax, zmax = fbox.Get()
                    cx = (xmin + xmax) / 2
                    cy = (ymin + ymax) / 2
                    cz = (zmin + zmax) / 2
                    if axis_lo is not None:
                        position = cx * ax + cy * ay + cz * az
                        if (
                            abs(position - axis_lo) < _STRUCTURAL_FACE_AXIS_TOL_MM
                            or abs(position - axis_hi) < _STRUCTURAL_FACE_AXIS_TOL_MM
                        ):
                            face_idx += 1
                            exp.Next()
                            continue
                    floor = floors.measure(topods.Face(face))
                    if floor and floor["hole_bottom"] and hole_bottoms is not None:
                        hole_bottoms.add(face_idx)
                    if floor and floor["hole_bottom"] and hole_bottom_walls is not None:
                        hole_bottom_walls[face_idx] = list(floor["wall_faces"])
                    recessed = bool(floor and floor["recessed"] and not floor["hole_bottom"])
                    hole_side = False
                    turned_radius = None
                    if floor and across_axis:
                        origin = plane.Location()
                        fnx, fny, fnz = floor["normal"]
                        axis_height = (on_axis[0] - origin.X()) * fnx + (on_axis[1] - origin.Y()) * fny + (on_axis[2] - origin.Z()) * fnz
                        hole_side = recessed and 0.0 < axis_height <= floor["depth_mm"]
                        radius = max((turned_radii[i] for i in floor["outside_faces"] if i in (turned_radii or {})), default=None)
                        if radius is not None and -_TURNED_FLAT_TOL_MM <= -axis_height < radius - _TURNED_FLAT_TOL_MM:
                            turned_radius = radius
                    sides = faces_box([topods.Face(face)]) if recessed or turned_radius is not None else None
                    if sides and hole_side:
                        if hole_flats is not None:
                            width = min(sides[:2], key=lambda side: abs(side[1][0] * ax + side[1][1] * ay + side[1][2] * az))[0]
                            hole_flats.append({"width_mm": width, "across_mm": floor["depth_mm"], "wall_faces": floor["wall_faces"]})
                    elif sides and sides[1][0] < SLIVER_MM:
                        pass
                    elif sides:
                        (length, long_direction), (width, _across) = sides[0], sides[1]
                        pockets.append({
                            "normal": (nx, ny, nz),
                            "dims": [floor["depth_mm"], width, length],
                            "long_direction": long_direction,
                            "area_mm2": floor["area_mm2"],
                            "walled_fraction": floor["walled_fraction"],
                            "width_confined": floor["width_confined"],
                            "centroid": (cx, cy, cz),
                            "radial": across_axis,
                            "wall_faces": floor["wall_faces"],
                            "face_indices": sorted([face_idx] + floor["wall_faces"]) if across_axis else [face_idx],
                            **({"turned_radius_mm": turned_radius, "axis_distance_mm": -axis_height} if turned_radius is not None else {}),
                        })
            face_idx += 1
            exp.Next()
        return pockets


def _count_face_types(shape) -> Dict[str, int]:
    from OCC.Core.GeomAbs import (  # type: ignore
        GeomAbs_Cylinder, GeomAbs_Plane, GeomAbs_Cone, GeomAbs_Torus,
    )
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore

    counts = {"cyl": 0, "planar": 0, "cone": 0, "torus": 0, "other": 0, "total": 0}
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    while exp.More():
        st = BRepAdaptor_Surface(exp.Current()).GetType()
        counts["total"] += 1
        if st == GeomAbs_Cylinder:
            counts["cyl"] += 1
        elif st == GeomAbs_Plane:
            counts["planar"] += 1
        elif st == GeomAbs_Cone:
            counts["cone"] += 1
        elif st == GeomAbs_Torus:
            counts["torus"] += 1
        else:
            counts["other"] += 1
        exp.Next()
    return counts


MIN_ARC_RADIUS_MM = 0.5


SLOT_END_SWEEP_TOL_RAD = 0.12


def _axis_line_distance(a: Dict, b: Dict) -> float:
    ax = a["axis"]
    d = tuple(b["centroid"][i] - a["centroid"][i] for i in range(3))
    cross = (d[1] * ax[2] - d[2] * ax[1], d[2] * ax[0] - d[0] * ax[2], d[0] * ax[1] - d[1] * ax[0])
    return math.sqrt(sum(c * c for c in cross))


def _pair_slot_ends(arcs: List[Dict], walls_of=None) -> List[Tuple[Dict, Dict, float]]:
    if walls_of is None:
        return []
    candidates = [c for c in arcs
                  if abs(c.get("u_range", 0.0) - math.pi) <= SLOT_END_SWEEP_TOL_RAD and c.get("axial_range") and c.get("axis")]
    pairs: List[Tuple[float, int, int]] = []
    for i in range(len(candidates)):
        for j in range(i + 1, len(candidates)):
            a, b = candidates[i], candidates[j]
            if abs(a["radius"] - b["radius"]) > 0.02 + 0.002 * a["radius"]:
                continue
            if abs(sum(x * y for x, y in zip(a["axis"], b["axis"]))) < 0.9999:
                continue
            d = _axis_line_distance(a, b)
            if d < 0.05:
                continue
            lo = max(a["axial_range"][0], b["axial_range"][0])
            hi = min(a["axial_range"][1], b["axial_range"][1])
            shorter = min(a["axial_range"][1] - a["axial_range"][0], b["axial_range"][1] - b["axial_range"][0])
            if hi - lo < 0.8 * shorter or shorter <= 0:
                continue
            if len(walls_of(a) & walls_of(b)) < 2:
                continue
            pairs.append((d, i, j))
    used: set = set()
    out: List[Tuple[Dict, Dict, float]] = []
    for d, i, j in sorted(pairs):
        if i in used or j in used:
            continue
        used.update((i, j))
        out.append((candidates[i], candidates[j], d))
    return out


def _deduplicate_cylinders(raw: List[Dict]) -> List[Dict]:
    ONE_CIRCLE = 2.0 * math.pi

    parent = list(range(len(raw)))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i in range(len(raw)):
        for j in range(i + 1, len(raw)):
            a_, b_ = raw[i], raw[j]
            if (a_["kind"] == b_["kind"]
                    and abs(a_["radius"] - b_["radius"]) <= 0.5
                    and abs(a_["position"] - b_["position"]) <= 3.0
                    and abs(a_["dist_from_axis"] - b_["dist_from_axis"]) <= 2.0
                    and _same_axis_line(a_, b_)):
                parent[find(i)] = find(j)

    clusters: Dict[int, List[Dict]] = {}
    for i, cyl in enumerate(raw):
        clusters.setdefault(find(i), []).append(cyl)

    result: List[Dict] = []
    for group in clusters.values():
        if len(group) == 1:
            result.append(group[0])
            continue
        total_arc = sum(c.get("u_range", ONE_CIRCLE) for c in group)
        if total_arc <= 1.1 * ONE_CIRCLE:
            rep = dict(max(group, key=lambda c: c["length"]))
            merged_face_indices: List[int] = []
            for c in group:
                merged_face_indices.extend(c.get("face_indices", []))
            rep["face_indices"] = merged_face_indices
            rep["u_range"] = min(total_arc, ONE_CIRCLE)
            ranges = [c["axial_range"] for c in group if c.get("axial_range")]
            if ranges:
                rep["axial_range"] = (min(r[0] for r in ranges), max(r[1] for r in ranges))
            result.append(rep)
        else:
            result.extend(group)

    return result


def _with_undercut_grooves(features: List[MachiningFeature], grooves: List[Any]) -> List[MachiningFeature]:
    out = list(features)
    for n, g in enumerate(grooves):
        own = set(g.faces) | set(g.floors)
        kept: List[MachiningFeature] = []
        for f in out:
            rest = [i for i in f.face_ids if i not in own]
            if len(rest) == len(f.face_ids):
                kept.append(f)
            elif rest:
                kept.append(replace(f, face_ids=rest))
        points = np.vstack(g.feet)
        closed = math.isfinite(g.mouth)
        kept.append(MachiningFeature(
            id=f"dovetail_{n}",
            type="Slot",
            variant="dovetail",
            params={
                "depth_mm": round(g.depth, 3),
                "width_mm": round(g.mouth, 3) if closed else None,
                "floor_width_mm": round(g.floor_width, 3) if closed else None,
                "undercut_mm": round(g.undercut, 3),
                "wall_angle_deg": round(g.lean_deg, 2),
                "wall_length_mm": round(g.length, 3),
                "entry_diameter_mm": round(g.entry, 3) if g.entry_point is not None else None,
                "axis": [round(float(v), 6) for v in g.direction],
                "centroid": [round(float(v), 3) for v in points.mean(axis=0)],
            },
            confidence=0.85,
            face_ids=sorted(own),
        ))
        out = kept
    return out


def _classify_prismatic(pocket: Dict, main_axis: Tuple[float, float, float]) -> Tuple[MachiningFeatureType, str, Dict]:
    dims = pocket["dims"]
    short, mid, long = dims[0], dims[1], dims[2]
    aspect = long / max(mid, 0.1) if pocket.get("width_confined", True) else 0.0
    measured = {k: (round(v, 3) if isinstance(v, float) else v) for k in ("area_mm2", "walled_fraction", "width_confined")
                if (v := pocket.get(k)) is not None}

    nx, ny, nz = pocket["normal"]
    ax, ay, az = main_axis

    centroid = pocket.get("centroid")

    dot = abs(nx * ax + ny * ay + nz * az)
    if aspect > 2.5 and dot > 0.85:
        return "Keyway", "default", {
            "length_mm": round(long, 3),
            "width_mm": round(mid, 3),
            "depth_mm": round(short, 3),
            "centroid": centroid,
            **measured,
        }

    if aspect > 2.5:
        return "Slot", "straight", {
            "length_mm": round(long, 3),
            "width_mm": round(mid, 3),
            "depth_mm": round(short, 3),
            "centroid": centroid,
            **measured,
        }

    return "PocketV2", "default", {
        "length_mm": round(long, 3),
        "width_mm": round(mid, 3),
        "depth_mm": round(short, 3),
        "centroid": centroid,
        **measured,
    }


def _give_holes_their_bottoms(cylinders: List[Dict], bottom_walls: Dict[int, List[int]]) -> None:
    for bottom, walls in sorted(bottom_walls.items()):
        standing = set(walls)
        for cyl in cylinders:
            if cyl["kind"] in ("through_hole", "blind_hole", "cross_hole") and standing & set(cyl.get("face_indices", [])):
                cyl["face_indices"] = sorted(set(cyl["face_indices"]) | {bottom})
                break


def _own_hole_bottoms(shape, prismatic: List[Dict], cross_cylinders: List[Dict], recess_faces: set) -> None:
    from shared.face_topology import FaceTopology

    topology: Optional[FaceTopology] = None
    for p in prismatic:
        walls = set(p.get("wall_faces") or [])
        if not p.get("radial") or not walls or set(p["face_indices"]) & recess_faces:
            continue
        normal = p["normal"]
        for cyl in cross_cylinders:
            own = set(cyl.get("face_indices", []))
            round_walls, other_walls = walls & own, walls - own
            axis = cyl.get("axis")
            if not round_walls or axis is None or abs(sum(a * n for a, n in zip(axis, normal))) < 0.98:
                continue
            if other_walls:
                topology = topology or FaceTopology(shape)
                tangent = True
                for i in other_walls:
                    flat = topology.flat_normal(i)
                    if flat is None or abs(sum(a * n for a, n in zip(axis, flat))) > 0.02 or not (topology.neighbours(i) & round_walls):
                        tangent = False
                        break
                if not tangent:
                    continue
            cyl["face_indices"] = sorted(own | set(p["face_indices"]))
            break


def _classify_prismatic_turned(
    pocket: Dict,
    main_axis: Tuple[float, float, float],
) -> Optional[Tuple[MachiningFeatureType, str, Dict]]:
    dims = pocket["dims"]
    short, mid, long = dims[0], dims[1], dims[2]
    if mid < 0.1:
        return None
    if not pocket["width_confined"]:
        return _classify_turned_flat(pocket, main_axis)

    nx, ny, nz = pocket["normal"]
    ax, ay, az = main_axis
    faces_along_axis = abs(nx * ax + ny * ay + nz * az) > 0.85
    if faces_along_axis and long / mid < 2.5:
        return None

    params = {
        "length_mm": round(long, 3),
        "width_mm": round(mid, 3),
        "depth_mm": round(short, 3),
        "centroid": pocket.get("centroid"),
        **{k: (round(v, 3) if isinstance(v, float) else v) for k in ("area_mm2", "walled_fraction", "width_confined")
           if (v := pocket.get(k)) is not None},
    }
    lx, ly, lz = pocket["long_direction"]
    if not faces_along_axis and abs(lx * ax + ly * ay + lz * az) > 0.85:
        return "Keyway", "default", params
    return "Slot", "radial", params


def _classify_turned_flat(
    pocket: Dict,
    main_axis: Tuple[float, float, float],
) -> Optional[Tuple[MachiningFeatureType, str, Dict]]:
    radius = pocket.get("turned_radius_mm")
    if radius is None:
        return None
    _depth, mid, long = pocket["dims"]
    ax, ay, az = main_axis
    lx, ly, lz = pocket["long_direction"]
    along_axis = abs(lx * ax + ly * ay + lz * az) > 0.5
    width = mid if along_axis else long
    distance = pocket["axis_distance_mm"]
    if width < 2.0 * math.sqrt(max(radius * radius - distance * distance, 0.0)) - _TURNED_FLAT_CHORD_TOL_MM:
        return None
    return "Flat", "default", {
        "length_mm": round(long if along_axis else mid, 3),
        "width_mm": round(width, 3),
        "depth_mm": round(radius - distance, 3),
        "diameter_mm": round(2.0 * radius, 3),
        "area_mm2": round(pocket["area_mm2"], 3),
        "walled_fraction": round(pocket["walled_fraction"], 3),
        "centroid": pocket.get("centroid"),
    }


def _detect_pcd_from_axial_bores(
    bore_features: List[MachiningFeature],
    bore_id_to_cyl: Dict[str, Dict],
) -> List[Tuple[List[str], Dict]]:
    MIN_DIST_MM = 3.0

    off_axis: List[Tuple[MachiningFeature, Dict]] = []
    for f in bore_features:
        cyl = bore_id_to_cyl.get(f.id)
        if cyl and cyl["dist_from_axis"] > MIN_DIST_MM:
            off_axis.append((f, cyl))

    if len(off_axis) < 2:
        return []

    buckets: Dict[Tuple[float, float], List[Tuple[MachiningFeature, Dict]]] = {}
    for f, cyl in off_axis:
        d_key = round(f.params["diameter_mm"] / 0.1) * 0.1
        r_key = round(cyl["dist_from_axis"] / 1.0) * 1.0
        buckets.setdefault((d_key, r_key), []).append((f, cyl))

    results: List[Tuple[List[str], Dict]] = []
    for (d_key, r_key), group in buckets.items():
        if len(group) < 2:
            continue
        angles = sorted(cyl["angle_deg"] for _, cyl in group)
        if not _angles_equally_spaced(angles, tolerance_deg=15.0):
            continue
        group_ids = [f.id for f, _ in group]
        avg_depth = round(sum(f.params["depth_mm"] for f, _ in group) / len(group), 3)
        results.append((group_ids, {
            "pcd_mm": round(r_key * 2.0, 3),
            "hole_count": len(group),
            "hole_diameter_mm": d_key,
            "depth_mm": avg_depth,
        }))

    return results


def _detect_pcd_patterns(cross_features: List[MachiningFeature]) -> List[List[str]]:
    if len(cross_features) < 2:
        return []

    buckets: Dict[Tuple[float, float], List[MachiningFeature]] = {}
    for f in cross_features:
        d_key = round(f.params["diameter_mm"] / 0.1) * 0.1
        r_key = round(f.params["distance_from_axis_mm"] / 0.5) * 0.5
        key = (d_key, r_key)
        buckets.setdefault(key, []).append(f)

    pcd_groups: List[List[str]] = []
    for group in buckets.values():
        if len(group) < 2:
            continue
        angles = sorted(f.params.get("angle_deg", 0.0) for f in group)
        if len(group) == 3:
            a = sorted(f.params.get("angle_deg", 0.0) for f in group)
            gaps = [(a[(i + 1) % 3] - a[i]) % 360.0 for i in range(3)]
            if all(100.0 < g < 140.0 for g in gaps):
                pcd_groups.append([f.id for f in group])
                continue
        if _angles_equally_spaced(angles, tolerance_deg=15.0):
            pcd_groups.append([f.id for f in group])

    return pcd_groups


def _angles_equally_spaced(angles: List[float], tolerance_deg: float = 8.0) -> bool:
    n = len(angles)
    if n < 2:
        return False
    expected_step = 360.0 / n
    for i in range(n):
        next_angle = angles[(i + 1) % n]
        curr_angle = angles[i]
        gap = (next_angle - curr_angle) % 360.0
        if abs(gap - expected_step) > tolerance_deg:
            return False
    return True


_DIAMETER, _TOROID, _VOLUMETRIC, _PATTERN, _STEPPED, _REGION, _TOOTHED, _FLAT, _UNDERCUT = (
    "diameter", "toroid", "volumetric", "pattern", "stepped", "region", "toothed", "flat", "undercut",
)
_SHAPE: Dict[Tuple[str, str], str] = {
    ("SimpleHole", "through"): _DIAMETER,
    ("SimpleHole", "blind"): _DIAMETER,
    ("SimpleHole", "threaded"): _DIAMETER,
    ("SimpleHole", "cross"): _DIAMETER,
    ("SimpleHole", "pcd_pattern"): _PATTERN,
    ("MultiStepHole", "counterbore"): _DIAMETER,
    ("MultiStepHole", "stepped"): _STEPPED,
    ("Edge", "countersink"): _DIAMETER,
    ("Edge", "chamfer"): _DIAMETER,
    ("Edge", "round"): _TOROID,
    ("Ring", "outer_diameter"): _DIAMETER,
    ("Ring", "groove"): _TOROID,
    ("Slot", "groove"): _TOROID,
    ("Slot", "dovetail"): _UNDERCUT,
    ("Slot", "straight"): _VOLUMETRIC,
    ("Slot", "radial"): _VOLUMETRIC,
    ("Keyway", "default"): _VOLUMETRIC,
    ("PocketV2", "default"): _VOLUMETRIC,
    ("Cutout", "default"): _REGION,
    ("PlanarFace", "default"): _REGION,
    ("CurvedWall", "default"): _REGION,
    ("CurvedSurface", "default"): _REGION,
    ("AxiGroove", "default"): _TOOTHED,
    ("Flat", "default"): _FLAT,
}
_TOROID_FIELDS = (
    "sweep_deg", "profile_deg", "path_length_mm", "depth_mm", "width_mm", "concave", "axis", "turned_shoulder",
)
_TOOTH_FIELDS = ("tooth_count", "tip_diameter_mm", "root_diameter_mm", "face_width_mm")
_KEYWAY_DIM_FIELDS = ("length_mm", "width_mm", "depth_mm")
_WALL_SLOT_FIELDS = ("length_mm", "width_mm", "depth_mm", "through_wall", "opening", "open_to_bore")
_FLAT_FIELDS = ("length_mm", "width_mm", "depth_mm", "diameter_mm", "area_mm2", "walled_fraction")
_UNDERCUT_FIELDS = ("depth_mm", "width_mm", "floor_width_mm", "undercut_mm", "wall_angle_deg", "wall_length_mm", "entry_diameter_mm", "axis")


def _flat_removed_mm3(diameter_mm: float, depth_mm: float, area_mm2: float) -> float:
    r = diameter_mm / 2.0
    d = r - depth_mm
    if r <= 0 or not -r < d < r:
        return 0.0
    half_chord = math.sqrt(r * r - d * d)
    segment = r * r * math.acos(d / r) - d * half_chord
    return area_mm2 * segment / (2.0 * half_chord)


def _extract_diam_depth(ftype: str, variant: str, p: dict):
    if ftype == "SimpleHole":
        return p.get("diameter_mm"), (p.get("depth_mm", 0.0) or 0.0)
    if ftype == "MultiStepHole" and variant == "counterbore":
        return p.get("counterbore_diameter_mm"), (p.get("counterbore_depth_mm", 0.0) or 0.0)
    if ftype == "Edge" and variant == "countersink":
        diam = p.get("entry_diameter_mm")
        bore_d = p.get("bore_diameter_mm")
        half_angle = p.get("half_angle_deg")
        depth = 0.0
        if diam is not None and bore_d is not None and half_angle:
            tan_a = math.tan(math.radians(half_angle))
            if tan_a > 1e-6:
                depth = round(((diam - bore_d) / 2.0) / tan_a, 3)
        return diam, depth
    if ftype == "Edge" and variant == "chamfer":
        return p.get("diameter_mm"), 0.0
    if ftype == "Ring" and variant == "outer_diameter":
        return p.get("diameter_mm"), (p.get("length_mm", 0.0) or 0.0)
    return None, None


def build_machining_feature_graph_v2(
    machining_dict: dict,
    bbox_center: tuple,
    face_map_list: list,
    total_tris: int,
    stable_face_ids: Optional[Dict[int, str]] = None,
) -> dict:
    from collections import defaultdict

    cx, cy, cz = bbox_center
    buckets: dict = defaultdict(list)

    for feat in machining_dict.get("features", []):
        ftype = feat["type"]
        variant = feat.get("variant", "default")
        shape = _SHAPE.get((ftype, variant))
        if shape is None:
            raise ValueError(f"no feature_graph_v2 shape registered for {ftype}/{variant}")
        p = feat.get("params", {})
        centroid_abs = p.get("centroid")
        if centroid_abs is None and shape in (_PATTERN, _TOOTHED):
            centroid_abs = (cx, cy, cz)
        if centroid_abs is None:
            continue
        base = {"centroid_abs": centroid_abs, "face_ids": feat.get("face_ids", [])}

        if shape == _DIAMETER:
            diam, depth = _extract_diam_depth(ftype, variant, p)
            if diam is None:
                continue
            buckets[(ftype, variant, round(diam / 0.1) * 0.1)].append({
                **base,
                "diameter_mm": diam,
                "depth_mm": depth,
                "tapped": variant == "threaded" or bool(variant == "cross" and p.get("spec")),
                "spec": p.get("spec"),
                **({"bore_spec": p["bore_spec"]} if p.get("bore_spec") else {}),
                "material_removed_mm3": round(math.pi * (diam / 2) ** 2 * depth, 2) if depth else 0.0,
            })

        elif shape == _TOROID:
            buckets[(ftype, variant, round(p.get("major_diameter_mm", 0.0) or 0.0, 1))].append({
                **base, "radius_mm": p.get("radius_mm"), "material_removed_mm3": 0.0,
                **{fld: p[fld] for fld in _TOROID_FIELDS if p.get(fld) is not None},
            })

        elif shape == _VOLUMETRIC:
            dims = [p.get("depth_mm", 0) or 0, p.get("width_mm", 0) or 0, p.get("length_mm", 0) or 0]
            area = p.get("area_mm2")
            removed = (area * dims[0]) if area else dims[2] * dims[1] * dims[0]
            entry = {**base, "material_removed_mm3": round(removed, 2)}
            if p.get("walled_fraction") is not None:
                entry["depth_mm"] = dims[0]
                entry["walled_fraction"] = p["walled_fraction"]
                entry["width_confined"] = p.get("width_confined")
            if p.get("through_wall"):
                for fld in _WALL_SLOT_FIELDS:
                    entry[fld] = p.get(fld)
            if ftype == "Keyway":
                for fld in _KEYWAY_DIM_FIELDS:
                    entry[fld] = p.get(fld)
            buckets[(ftype, variant, None)].append(entry)

        elif shape == _PATTERN:
            buckets[(ftype, variant, round(p.get("hole_diameter_mm", 0.0) or 0.0, 1))].append({
                **base,
                "depth_mm": p.get("depth_mm", 0.0) or 0.0,
                "hole_count": p.get("hole_count", 1),
                "pcd_mm": p.get("pcd_mm"),
                "tapped": p.get("hole_type") == "tapped",
                "spec": p.get("tap_spec"),
                "material_removed_mm3": 0.0,
            })

        elif shape == _STEPPED:
            steps = p.get("steps", [])
            removed = sum(
                math.pi * (s.get("diameter_mm", 0.0) / 2) ** 2 * (s.get("depth_mm") or 0.0)
                for s in steps
            )
            buckets[(ftype, variant, None)].append({
                **base,
                "steps": steps,
                "step_count": p.get("step_count", len(steps)),
                "material_removed_mm3": round(removed, 2),
            })

        elif shape == _FLAT:
            flat = {f: p.get(f) for f in _FLAT_FIELDS}
            removed = _flat_removed_mm3(flat["diameter_mm"] or 0.0, flat["depth_mm"] or 0.0, flat["area_mm2"] or 0.0)
            buckets[(ftype, variant, None)].append({**base, **flat, "material_removed_mm3": round(removed, 2)})

        elif shape == _UNDERCUT:
            buckets[(ftype, variant, None)].append({**base, **{f: p.get(f) for f in _UNDERCUT_FIELDS}, "material_removed_mm3": 0.0})

        elif shape == _TOOTHED:
            buckets[(ftype, variant, round(p.get("tip_diameter_mm", 0.0) or 0.0, 1))].append({
                **base, **{f: p.get(f) for f in _TOOTH_FIELDS}, "material_removed_mm3": 0.0,
            })

        else:
            entry = {**base, "area_mm2": p.get("area_mm2", 0.0) or 0.0, "material_removed_mm3": 0.0}
            if ftype == "Cutout":
                entry["side_count"] = p.get("side_count", 0)
            buckets[(ftype, variant, None)].append(entry)

    features_out = []
    for (ftype, variant, diam), occurrences in buckets.items():
        shape = _SHAPE[(ftype, variant)]
        count = len(occurrences)
        feat_id = (
            f"{ftype}-{variant}_d{diam}_c{count}" if diam is not None
            else f"{ftype}-{variant}_c{count}"
        )
        occ_list = []
        for occ in occurrences:
            ax, ay, az = occ["centroid_abs"]
            depth = occ.get("depth_mm", 0.0) or 0.0
            occ_entry: dict = {
                "centroid": [round(ax - cx, 3), round(ay - cy, 3), round(az - cz, 3)],
                "face_ids": occ["face_ids"],
                "local_feature_density": count,
                "material_removed_mm3": occ.get("material_removed_mm3", 0.0),
            }
            if stable_face_ids:
                occ_entry["source_face_stable_ids"] = [stable_face_ids.get(f) for f in occ["face_ids"]]
            if shape == _DIAMETER:
                occ_entry["diameter_mm"] = round(occ["diameter_mm"], 3)
                occ_entry["depth_mm"] = round(depth, 3)
                occ_entry["ld_ratio"] = round(depth / max(diam, 0.1), 3) if (diam and depth) else None
                occ_entry["tapped"] = occ["tapped"]
                occ_entry["spec"] = occ["spec"]
                if occ.get("bore_spec"):
                    occ_entry["bore_spec"] = occ["bore_spec"]
            elif shape == _TOROID:
                occ_entry["radius_mm"] = occ["radius_mm"]
                for fld in _TOROID_FIELDS:
                    if fld in occ:
                        occ_entry[fld] = occ[fld]
            elif shape == _PATTERN:
                occ_entry["depth_mm"] = round(depth, 3)
                occ_entry["hole_count"] = occ["hole_count"]
                occ_entry["pcd_mm"] = occ["pcd_mm"]
                occ_entry["tapped"] = occ["tapped"]
                occ_entry["spec"] = occ["spec"]
            elif shape == _STEPPED:
                occ_entry["steps"] = occ["steps"]
                occ_entry["step_count"] = occ["step_count"]
            elif shape == _TOOTHED:
                for fld in _TOOTH_FIELDS:
                    occ_entry[fld] = occ.get(fld)
            elif shape == _FLAT:
                for fld in _FLAT_FIELDS:
                    occ_entry[fld] = occ.get(fld)
            elif shape == _UNDERCUT:
                for fld in _UNDERCUT_FIELDS:
                    occ_entry[fld] = occ.get(fld)
            elif shape == _REGION:
                occ_entry["area_mm2"] = occ["area_mm2"]
                if ftype == "Cutout":
                    occ_entry["side_count"] = occ["side_count"]
            if shape == _VOLUMETRIC and occ.get("walled_fraction") is not None:
                occ_entry["depth_mm"] = round(depth, 3)
                occ_entry["walled_fraction"] = occ["walled_fraction"]
                occ_entry["width_confined"] = occ["width_confined"]
            if shape == _VOLUMETRIC and occ.get("through_wall"):
                for fld in _WALL_SLOT_FIELDS:
                    occ_entry[fld] = occ.get(fld)
            if ftype == "Keyway":
                for fld in _KEYWAY_DIM_FIELDS:
                    val = occ.get(fld)
                    occ_entry[fld] = round(val, 3) if val is not None else None
            occ_list.append(occ_entry)
        entry: dict = {"id": feat_id, "feature_type": ftype, "variant": variant, "occurrences": occ_list}
        if diam is not None:
            entry["diameter_mm"] = diam
        features_out.append(entry)

    return {
        "metadata": {
            "face_map": face_map_list,
            "stl_tri_total": total_tris,
            "source": "machining_features",
            "stable_face_ids": stable_face_ids or {},
        },
        "features": features_out,
    }
