import logging
import math
from collections import defaultdict
from typing import Dict, List, Optional, Tuple, Any

from sheet_metal.features.perforation import detect_perforation_patterns
from sheet_metal.features.drawn_shell import analyse_sheet_faces, detect_drawn_shell, is_drawn_cylinder
from sheet_metal.features.hydroform import measure_hydroform
from sheet_metal.features.roll_form import measure_roll_form
from sheet_metal.features.rolled_form import detect_rolled_forms, count_recognized as count_recognized_rolled_forms
from sheet_metal.features.formed_feature import detect_formed_features, count_recognized as count_recognized_formed_features
from sheet_metal.features.lance import detect_lances, count_recognized as count_recognized_lances
from sheet_metal.bend_relationships import compute_bend_flange_relationships
from sheet_metal.din_6935 import DIN_6935, bend_allowance_mm, k_factor
from shared.stable_face_id import build_stable_face_id_map
from shared.feature_extent import annotate_occurrence_extents
from sheet_metal.feature_models import sheet_metal_feature

logger = logging.getLogger(__name__)


def _annotate_tap_candidates(hole_groups: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    from machining.machining_feature_recognizer import _TAP_DRILL_RANGES

    tap_candidates: List[Dict[str, Any]] = []
    for g in hole_groups:
        d = g.get("diameter_mm")
        if d is None:
            continue
        for lo, hi, spec in _TAP_DRILL_RANGES:
            if lo <= d <= hi:
                g["tap_candidate_spec"] = spec
                tap_candidates.append({"spec": spec, "count": g.get("count", 0)})
                break
    return tap_candidates


class SheetMetalFeatureExtractor:

    def extract(
        self,
        shape: Any,
        bbox_dims: List[float],
        raw_cylinders: Optional[List[Tuple[float, float]]] = None,
        raw_cylinders_full: Optional[List[Tuple]] = None,
        bbox_minmax: Optional[Dict[str, float]] = None,
        face_map: Optional[List[Dict]] = None,
        face_map_tri_total: int = 0,
        face_id_map: Optional[Dict[int, int]] = None,
        adjacent_face_ids: Optional[Dict[int, List[int]]] = None,
    ) -> Dict[str, Any]:
        if raw_cylinders_full:
            raw_cylinders_full = self._dedupe_coincident_cylinders(raw_cylinders_full)

        sheet_thickness, dominant_face, thickness_conf, geom_debug = (
            self._extract_sheet_metal_geometry(shape, bbox_dims)
        )

        if raw_cylinders is None:
            try:
                raw_cylinders = self._collect_cylindrical_faces(shape)
            except Exception as e:
                logger.warning(f"[SheetMetal] cylindrical face scan failed: {e}")
                raw_cylinders = []

        panels: List[Dict[str, Any]] = []
        try:
            panels = self._identify_panels(shape, sheet_thickness)
        except Exception as e:
            logger.warning(f"[SheetMetal] panel identification failed: {e}")

        dominant_normal: Optional[Tuple[float, float, float]] = None
        if dominant_face is not None:
            try:
                from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
                from OCC.Core.GeomAbs import GeomAbs_Plane  # type: ignore
                dom_adaptor = BRepAdaptor_Surface(dominant_face)
                if dom_adaptor.GetType() == GeomAbs_Plane:
                    dn = dom_adaptor.Plane().Axis().Direction()
                    dnx, dny, dnz = float(dn.X()), float(dn.Y()), float(dn.Z())
                    dmag = math.sqrt(dnx * dnx + dny * dny + dnz * dnz) or 1.0
                    dominant_normal = (dnx / dmag, dny / dmag, dnz / dmag)
            except Exception as e:
                logger.warning(f"[SheetMetal] dominant normal extraction failed: {e}")

        sheet_faces: Optional[Dict[str, Any]] = None
        if sheet_thickness > 0:
            try:
                sheet_faces = analyse_sheet_faces(shape, sheet_thickness)
            except Exception as e:
                logger.warning(f"[SheetMetal] sheet face analysis failed: {e}")
        drawn_shell: Optional[Dict[str, Any]] = None
        try:
            if sheet_faces is not None:
                drawn_shell = detect_drawn_shell(shape, sheet_thickness, dominant_normal, faces=sheet_faces)
        except Exception as e:
            logger.warning(f"[SheetMetal] drawn-shell detection failed: {e}")
        if drawn_shell and raw_cylinders_full:
            drawn_face_ids = set(drawn_shell["face_ids"])
            raw_cylinders_full = [c for c in raw_cylinders_full if not (len(c) > 8 and c[8] in drawn_face_ids)]

        lances: List[Dict[str, Any]] = []
        if raw_cylinders_full and sheet_thickness > 0 and bbox_minmax:
            try:
                panel_dims = [
                    bbox_minmax["xmax"] - bbox_minmax["xmin"],
                    bbox_minmax["ymax"] - bbox_minmax["ymin"],
                    bbox_minmax["zmax"] - bbox_minmax["zmin"],
                ]
                planar_dims = sorted(
                    d for d in panel_dims if abs(d - sheet_thickness) > sheet_thickness * 0.5
                ) or sorted(panel_dims)
                panel_min_dim_mm = planar_dims[0] if planar_dims else 0.0
                lances = detect_lances(
                    shape, dominant_normal, sheet_thickness, panels, panel_min_dim_mm, raw_cylinders_full,
                )
            except Exception as e:
                logger.warning(f"[SheetMetal] lance detection failed: {e}")
        lance_count = count_recognized_lances(lances)

        cut_length = 0.0
        cut_length_breakdown = {"outer_profile_mm": 0.0, "circular_holes_mm": 0.0, "internal_profiles_mm": 0.0}
        longest_continuous_cut_mm = 0.0
        internal_profile_count = 0
        cut_face_ids_by_category: Dict[str, List[int]] = {}
        try:
            _cl = self._compute_cut_length(
                shape, dominant_face, panels, raw_cylinders_full, sheet_thickness, dominant_normal,
            )
            cut_length = _cl["total_mm"]
            cut_length_breakdown = {
                "outer_profile_mm": round(_cl["outer_profile_mm"], 1),
                "circular_holes_mm": round(_cl["circular_holes_mm"], 1),
                "internal_profiles_mm": round(_cl["internal_profiles_mm"], 1),
            }
            longest_continuous_cut_mm = round(_cl["longest_continuous_cut_mm"], 1)
            internal_profile_count = _cl.get("internal_profile_count", 0)
            cut_face_ids_by_category = _cl.get("face_ids_by_category", {})
        except Exception as e:
            logger.warning(f"[SheetMetal] cut_length failed: {e}")

        sharp_corner_count = 0
        acute_corner_count = 0
        try:
            _corners = self._compute_corner_angles(shape, dominant_face, panels, sheet_thickness)
            sharp_corner_count = _corners["sharp_count"]
            acute_corner_count = _corners["acute_count"]
        except Exception as e:
            logger.warning(f"[SheetMetal] corner_angles failed: {e}")

        bends: Dict[str, Any] = {"count": 0, "radii": [], "all_radii": []}
        bend_lengths_mm: List[float] = []
        bend_angles_deg: List[float] = []
        dedup_bends_for_count: List[Dict[str, Any]] = []
        all_dedup_bends: List[Dict[str, Any]] = []
        try:
            if dominant_normal is not None:
                all_dedup_bends = self._collect_dedup_bends(shape, dominant_normal, sheet_thickness)
                dedup_bends_for_count = [
                    b for b in all_dedup_bends
                    if not is_drawn_cylinder(drawn_shell, b["dir"], b["axis_point"], b["radius"], sheet_thickness)
                ]
            if dedup_bends_for_count:
                radii_rounded = [round(b["radius"], 1) for b in dedup_bends_for_count]
                bends = {
                    "count": len(dedup_bends_for_count),
                    "radii": sorted(set(radii_rounded)),
                    "all_radii": sorted(radii_rounded),
                }
                bend_lengths_mm = [round(b["axial_length"], 1) for b in dedup_bends_for_count]
                bend_angles_deg = [round(math.degrees(b["angle_rad"]), 1) for b in dedup_bends_for_count]
            elif raw_cylinders_full is not None:
                bends = self._count_bends_from_full(raw_cylinders_full, sheet_thickness, dominant_normal)
            else:
                bends = self._count_bends_from_list(raw_cylinders, sheet_thickness)
        except Exception as e:
            logger.warning(f"[SheetMetal] bend detection failed: {e}")

        if bends["count"] == 0 and sheet_thickness > 0 and not drawn_shell:
            try:
                sharp = self._detect_sharp_bends(shape, bbox_dims, sheet_thickness)
                if sharp["count"] > 0:
                    bends = {
                        "count": sharp["count"], "radii": [], "all_radii": [],
                        "angles_deg": sharp["angles"],
                    }
                    bend_lengths_mm = []
                    bend_angles_deg = []
                    logger.info(
                        f"[SheetMetal] sharp-corner bend fallback: {sharp['count']} fold(s) "
                        f"detected via dihedral angle (no bend-radius cylinders present)"
                    )
            except Exception as e:
                logger.warning(f"[SheetMetal] sharp-bend fallback failed: {e}")

        min_bbox = min(bbox_dims) if bbox_dims else 0.0
        flat_part = sheet_thickness > 0 and min_bbox <= sheet_thickness * 1.5
        if bends["count"] > 0 and flat_part:
            logger.info(
                f"[SheetMetal] flat-part guard: zeroing {bends['count']} bend candidate(s) — "
                f"min bbox {min_bbox:.1f}mm ~ thickness {sheet_thickness:.1f}mm (flat blank)"
            )
            bends = {"count": 0, "radii": [], "all_radii": []}
            bend_lengths_mm = []
            bend_angles_deg = []

        holes: Dict[str, Any] = {"count": 0, "diameters": [], "all_diameters": []}
        try:
            if raw_cylinders_full is not None and bbox_minmax:
                holes = self._count_holes_with_location(raw_cylinders_full, bbox_minmax, panels, sheet_thickness, dominant_normal)
            else:
                holes = self._count_holes_from_list(raw_cylinders)
        except Exception as e:
            logger.warning(f"[SheetMetal] hole detection failed: {e}")

        small_hole_count = 0
        if sheet_thickness > 0:
            small_hole_count = sum(
                1 for d in holes.get("all_diameters", holes.get("diameters", []))
                if isinstance(d, (int, float)) and d > 0 and d < 2.0 * sheet_thickness
            )

        perforation_groups: List[Dict[str, Any]] = []
        try:
            hole_entries_raw = holes.get("hole_entries_raw", [])
            if hole_entries_raw:
                perforation_groups = detect_perforation_patterns(hole_entries_raw)
        except Exception as e:
            logger.warning(f"[SheetMetal] perforation detection failed: {e}")
        perforation_count = len(perforation_groups)

        rolled_forms: List[Dict[str, Any]] = []
        try:
            if raw_cylinders_full and sheet_thickness > 0:
                rolled_forms = detect_rolled_forms(raw_cylinders_full, sheet_thickness, dominant_normal)
        except Exception as e:
            logger.warning(f"[SheetMetal] rolled-form detection failed: {e}")
        rolled_form_count = count_recognized_rolled_forms(rolled_forms)

        formed_features: List[Dict[str, Any]] = []
        if dominant_face is not None and bbox_minmax:
            try:
                known_hole_centroids_mm = [(c[0], c[1], c[2]) for c in holes.get("centroids_mm", [])]
                formed_features = detect_formed_features(
                    shape, dominant_face, bbox_minmax, sheet_thickness, known_hole_centroids_mm,
                )
            except Exception as e:
                logger.warning(f"[SheetMetal] formed-feature detection failed: {e}")
        formed_feature_count = count_recognized_formed_features(formed_features)

        slots: Dict[str, Any] = {"count": 0}
        try:
            slots = self._detect_slots_v2(
                shape, dominant_face,
                face_id_map=face_id_map or {},
                bbox_minmax=bbox_minmax,
            )
        except Exception as e:
            logger.warning(f"[SheetMetal] slot detection failed: {e}")

        counterbores: Dict[str, Any] = {"count": 0, "groups": []}
        countersinks: Dict[str, Any] = {"count": 0, "groups": []}
        if dominant_face is not None and bbox_minmax:
            try:
                counterbores, countersinks = self._detect_counterbore_countersink(
                    shape, dominant_face, bbox_minmax,
                )
            except Exception as e:
                logger.warning(f"[SheetMetal] counterbore/countersink detection failed: {e}")

        extruded_flange_count = max(
            0, holes.get("extruded_flange_count", 0) - counterbores["count"] - countersinks["count"],
        )
        thin_web_count = holes.get("thin_web_count", 0)
        extruded_flange_occurrences = (holes.get("extruded_flange_occurrences", []) or [])[:extruded_flange_count]
        thin_web_occurrences = holes.get("thin_web_occurrences", []) or []

        pierce_count = holes["count"] + slots["count"] + 1

        rapid_traverse_sec: Optional[float] = None
        try:
            rapid_traverse_sec = self._estimate_rapid_traverse_sec(dominant_face, holes, slots, bbox_minmax)
        except Exception as e:
            logger.warning(f"[SheetMetal] rapid_traverse estimation failed: {e}")

        bodies = _sheet_bodies(shape)
        if len(bodies) <= 1:
            blanks = [self._flat_pattern_of_body(shape, sheet_thickness, dominant_face, panels, dominant_normal,
                                                 bends["count"], holes.get("centroids_mm", []), drawn_shell=drawn_shell)]
        else:
            blanks = []
            for body in bodies:
                try:
                    blanks.append(self._flat_pattern_of_separate_body(body, sheet_thickness, holes.get("centroids_mm", [])))
                except Exception as e:
                    logger.warning(f"[SheetMetal] flat pattern of one body failed: {e}")
                    blanks.append({"area_mm2": 0.0, "method": "failed", "bounding_rect": None, "outline": None})

        hydroform: Optional[Dict[str, Any]] = None
        try:
            hydroform = measure_hydroform(
                shape, sheet_thickness, dominant_face, dominant_normal, sheet_faces, drawn_shell,
                [] if flat_part else all_dedup_bends,
                blanks[0] if len(blanks) == 1 else None,
                bends["count"],
            )
        except Exception as e:
            logger.warning(f"[SheetMetal] hydroform measurement failed: {e}")
        roll_form: Optional[Dict[str, Any]] = None
        if len(bodies) <= 1:
            try:
                roll_form = measure_roll_form(shape, sheet_thickness, sheet_faces, lances, formed_features)
            except Exception as e:
                logger.warning(f"[SheetMetal] roll-form measurement failed: {e}")
        if drawn_shell and len(blanks) == 1 and blanks[0]["method"] == "drawn_developed":
            hb = (hydroform or {}).get("blank") or {}
            if hb.get("outline_points_mm"):
                blanks[0]["bounding_rect"] = {"length_mm": hb["length_mm"], "width_mm": hb["width_mm"]}
                blanks[0]["outline"] = {
                    "outline_points_mm": hb["outline_points_mm"],
                    "holes_mm": [],
                    "holes_unplaced": len(holes.get("centroids_mm", []) or []),
                }
        flat_pattern_area_mm2 = round(sum(b["area_mm2"] for b in blanks), 1)
        if len(blanks) == 1:
            flat_pattern_area_method = blanks[0]["method"]
            flat_pattern_bounding_rect = blanks[0]["bounding_rect"]
            flat_pattern_outline = blanks[0]["outline"]
        else:
            flat_pattern_area_method = f"{len(blanks)} blanks: " + "; ".join(b["method"] for b in blanks)
            flat_pattern_bounding_rect = None
            flat_pattern_outline = None
        flat_pattern_blanks = [
            {
                "area_mm2": round(b["area_mm2"], 1),
                "method": b["method"],
                "bounding_length_mm": round(b["bounding_rect"]["length_mm"], 2) if b["bounding_rect"] else None,
                "bounding_width_mm": round(b["bounding_rect"]["width_mm"], 2) if b["bounding_rect"] else None,
                "outline_points_mm": b["outline"]["outline_points_mm"] if b["outline"] else None,
                "holes_mm": b["outline"]["holes_mm"] if b["outline"] else None,
                "outline_source": "wire_walk" if b["outline"] else "unavailable",
            }
            for b in blanks
        ]

        validation_debug = self._validate_sheet_geometry(
            sheet_thickness, flat_pattern_area_mm2, cut_length, bbox_dims
        )

        feature_graph_v2: Optional[Dict[str, Any]] = None
        if bbox_minmax:
            try:
                v2_features = self._build_feature_occurrences(
                    raw_cylinders_full or [], bbox_minmax, sheet_thickness,
                    slot_occurrences=slots.get('occurrences', []),
                    adjacent_face_ids=adjacent_face_ids,
                    dominant_face=dominant_face,
                    panels=panels,
                    dominant_normal=dominant_normal,
                )
                cut_occurrences = [
                    {
                        "centroid": [0, 0, 0],
                        "face_ids": cut_face_ids_by_category[cat],
                        "cut_category": cat,
                        "length_mm": cut_length_breakdown[f"{cat}_mm"],
                    }
                    for cat in ("outer_profile", "circular_holes", "internal_profiles")
                    if cut_face_ids_by_category.get(cat)
                ]
                if cut_occurrences:
                    v2_features.append(sheet_metal_feature(
                        "cut_profile", "Blank", "default", occurrences=cut_occurrences,
                    ))
                if extruded_flange_occurrences:
                    v2_features.append(sheet_metal_feature(
                        "extruded_flange", "SimpleHole", "extruded",
                        occurrences=extruded_flange_occurrences,
                    ))
                for idx, region in enumerate(perforation_groups):
                    v2_features.append(sheet_metal_feature(
                        f"perforation_{idx}_d{region['diameter_mm']}", "SimpleHole", "perforated",
                        diameter_mm=region["diameter_mm"],
                        pitch_x_mm=region["pitch_x_mm"],
                        pitch_y_mm=region["pitch_y_mm"],
                        pattern_rows=region["pattern_rows"],
                        pattern_cols=region["pattern_cols"],
                        region_bbox_mm=region["region_bbox_mm"],
                        occurrences=region["occurrences"],
                    ))
                bbox_c = (
                    (bbox_minmax["xmin"] + bbox_minmax["xmax"]) / 2.0,
                    (bbox_minmax["ymin"] + bbox_minmax["ymax"]) / 2.0,
                    (bbox_minmax["zmin"] + bbox_minmax["zmax"]) / 2.0,
                )

                def _centred(pt):
                    return [round(pt[0] - bbox_c[0], 2), round(pt[1] - bbox_c[1], 2), round(pt[2] - bbox_c[2], 2)]

                recognized_rolled = [c for c in rolled_forms if c.get("recognition_status") == "recognized"]
                if recognized_rolled:
                    v2_features.append(sheet_metal_feature(
                        "rolled_form", "Form", "rolled",
                        occurrences=[{
                            "centroid": _centred(c["centroid"]),
                            "face_ids": c["face_ids"],
                            "radius_mm": c["radius_mm"],
                            "sweep_deg": c["sweep_deg"],
                            "axial_length_mm": c["axial_length_mm"],
                        } for c in recognized_rolled],
                    ))
                recognized_formed = [c for c in formed_features if c.get("recognition_status") == "recognized"]
                if recognized_formed:
                    v2_features.append(sheet_metal_feature(
                        "formed_feature", "Form", "emboss",
                        occurrences=[{
                            "centroid": _centred(c["centroid_mm"]),
                            "face_ids": c["face_ids"],
                            "diameter_mm": c["diameter_mm"],
                            "depth_mm": c["depth_mm"],
                            "is_shallow": c.get("is_shallow"),
                        } for c in recognized_formed],
                    ))
                recognized_lances = [c for c in lances if c.get("recognition_status") == "recognized"]
                if recognized_lances:
                    v2_features.append(sheet_metal_feature(
                        "lance", "Lance", "default",
                        occurrences=[{
                            "centroid": _centred(c["centroid_mm"]),
                            "face_ids": c["face_ids"],
                            "hinge_length_mm": c["hinge_length_mm"],
                            "flange_area_mm2": c["flange_area_mm2"],
                        } for c in recognized_lances],
                    ))
                if drawn_shell:
                    v2_features.append(sheet_metal_feature(
                        "drawn_shell", "Form", "drawn",
                        occurrences=[{
                            "centroid": _centred(drawn_shell["centroid_mm"]),
                            "face_ids": drawn_shell["face_ids"],
                            "depth_mm": drawn_shell["depth_mm"],
                            "opening_width_mm": drawn_shell["opening_width_mm"],
                            "depth_to_width": drawn_shell["depth_to_width"],
                            "developed_area_mm2": drawn_shell["developed_area_mm2"],
                        }],
                    ))
                if countersinks.get("occurrences"):
                    v2_features.append(sheet_metal_feature(
                        "countersink", "SimpleHole", "countersunk",
                        occurrences=[{
                            "centroid": _centred(o["centroid"]),
                            "face_ids": o["face_ids"],
                            "entry_diameter_mm": o["entry_diameter_mm"],
                        } for o in countersinks["occurrences"]],
                    ))
                stable_face_ids: Dict[int, str] = {}
                try:
                    stable_face_ids = build_stable_face_id_map(shape)
                except Exception as e:
                    logger.warning(f"[SheetMetal] stable_face_id build failed: {e}")

                for group in v2_features:
                    for occ in group.get("occurrences", []) or []:
                        occ["source_face_stable_ids"] = [
                            stable_face_ids.get(fid) for fid in occ.get("face_ids", []) or []
                        ]
                annotate_occurrence_extents(shape, v2_features)

                if not bend_lengths_mm and bends["count"] > 0:
                    occ_lengths = [
                        o["bend_length_mm"]
                        for f in v2_features if f.get("feature_type") == "StraightBend"
                        for o in f.get("occurrences", []) if o.get("bend_length_mm") is not None
                    ]
                    if len(occ_lengths) == bends["count"]:
                        bend_lengths_mm = [round(float(x), 1) for x in occ_lengths]

                measurements: Dict[str, Any] = {}
                try:
                    measurements = self._build_measurements(
                        shape, v2_features, panels, dominant_face,
                        cut_face_ids_by_category=cut_face_ids_by_category,
                        pierce_count=pierce_count,
                        bend_count=bends["count"],
                        flat_pattern_area_mm2=flat_pattern_area_mm2,
                        flat_pattern_area_method=flat_pattern_area_method,
                        sheet_face_ids=sorted(sheet_faces["twinned"]) if sheet_faces else None,
                    )
                except Exception as e:
                    logger.warning(f"[SheetMetal] measurements failed: {e}")

                feature_graph_v2 = {
                    "metadata": {
                        "face_map": face_map or [],
                        "stl_tri_total": face_map_tri_total or None,
                        "stable_face_ids": stable_face_ids,
                    },
                    "features": v2_features,
                    "measurements": measurements,
                    "conditions": (
                        [{"id": "thin_web", "condition": "thin_web", "occurrences": thin_web_occurrences}]
                        if thin_web_occurrences else []
                    ),
                }
                logger.info(
                    f"[SheetMetal] feature_graph_v2: {len(v2_features)} feature types, "
                    f"face_map {len(face_map or [])} faces ({face_map_tri_total} triangles)"
                )
            except Exception as e:
                logger.warning(f"[SheetMetal] feature_graph_v2 build failed: {e}")

        bend_flange_relationships: List[Dict[str, Any]] = []
        if feature_graph_v2 and raw_cylinders_full and sheet_thickness > 0 and bbox_minmax:
            try:
                real_bends = [
                    occ for f in feature_graph_v2.get("features", []) if f.get("feature_type") == "StraightBend"
                    for occ in f.get("occurrences", [])
                    if occ.get("face_ids")
                ]
                if len(real_bends) >= 2:
                    planar_dims = [
                        d for d in (
                            bbox_minmax["xmax"] - bbox_minmax["xmin"],
                            bbox_minmax["ymax"] - bbox_minmax["ymin"],
                            bbox_minmax["zmax"] - bbox_minmax["zmin"],
                        ) if abs(d - sheet_thickness) > sheet_thickness * 0.5
                    ]
                    sheet_width_mm = max(planar_dims) if planar_dims else (bbox_minmax["xmax"] - bbox_minmax["xmin"])
                    bend_flange_relationships = compute_bend_flange_relationships(
                        shape, real_bends, sheet_width_mm,
                    )
            except Exception as e:
                logger.warning(f"[SheetMetal] bend_flange_relationships failed: {e}")

        bounding_rect_area_mm2 = 0.0
        material_utilization_pct = 0.0
        scrap_area_mm2 = 0.0
        if flat_pattern_bounding_rect:
            bounding_rect_area_mm2 = flat_pattern_bounding_rect["length_mm"] * flat_pattern_bounding_rect["width_mm"]
            if bounding_rect_area_mm2 > 0:
                material_utilization_pct = round(100.0 * flat_pattern_area_mm2 / bounding_rect_area_mm2, 1)
                scrap_area_mm2 = round(bounding_rect_area_mm2 - flat_pattern_area_mm2, 1)

        logger.info(
            f"[SheetMetal] thickness={sheet_thickness:.2f}mm(conf={thickness_conf:.2f}) "
            f"cut={cut_length:.0f}mm (outer={cut_length_breakdown['outer_profile_mm']:.0f} "
            f"holes={cut_length_breakdown['circular_holes_mm']:.0f} "
            f"internal={cut_length_breakdown['internal_profiles_mm']:.0f}) "
            f"longest_cut={longest_continuous_cut_mm:.0f}mm "
            f"corners(sharp={sharp_corner_count},acute={acute_corner_count}) bends={bends['count']} "
            f"holes={holes['count']}(small={small_hole_count},flanges={extruded_flange_count},webs={thin_web_count},perforations={perforation_count}) "
            f"internal_profiles={internal_profile_count} slots={slots['count']} "
            f"pierces={pierce_count} rapid_traverse={rapid_traverse_sec}s "
            f"area={flat_pattern_area_mm2:.0f}mm² "
            f"bounding_rect={bounding_rect_area_mm2:.0f}mm²(util={material_utilization_pct:.1f}%)"
        )

        return {
            "sheet_thickness_mm": round(sheet_thickness, 3),
            "sheet_thickness_confidence": thickness_conf,
            "cut_length_mm": round(cut_length, 1),
            "cut_length_breakdown": cut_length_breakdown,
            "internal_profile_count": internal_profile_count,
            "longest_continuous_cut_mm": longest_continuous_cut_mm,
            "sharp_corner_count": sharp_corner_count,
            "acute_corner_count": acute_corner_count,
            "extruded_flange_count": extruded_flange_count,
            "thin_web_count": thin_web_count,
            "cut_length_confidence": 0.90,
            "bend_count": bends["count"],
            "bend_radii_mm": bends.get("all_radii", bends["radii"]),
            "bend_angles_deg": bend_angles_deg or bends.get("angles_deg", []),
            "bend_lengths_mm": bend_lengths_mm,
            "bend_confidence": 0.65 if bends.get("angles_deg") else 0.75,
            "hole_count": holes["count"],
            "hole_diameters_mm": holes.get("all_diameters", holes["diameters"]),
            "hole_groups": holes.get("hole_groups", []),
            "small_hole_count": small_hole_count,
            "hole_confidence": 0.90,
            "perforation_count": perforation_count,
            "perforation_groups": perforation_groups,
            "rolled_form_count": rolled_form_count,
            "drawn_shell": (
                {k: drawn_shell[k] for k in ("depth_mm", "opening_width_mm", "depth_to_width", "developed_area_mm2", "draw_axis")}
                if drawn_shell else None
            ),
            "rolled_form_candidates": rolled_forms,
            "formed_feature_count": formed_feature_count,
            "formed_feature_candidates": formed_features,
            "lance_count": lance_count,
            "lance_candidates": lances,
            "bend_flange_relationships": bend_flange_relationships,
            "counterbore_count": counterbores["count"],
            "counterbore_groups": counterbores["groups"],
            "countersink_count": countersinks["count"],
            "countersink_groups": countersinks["groups"],
            "slot_count": slots["count"],
            "slot_confidence": 0.70,
            "pierce_count": pierce_count,
            "rapid_traverse_sec": rapid_traverse_sec,
            "flat_pattern_area_mm2": flat_pattern_area_mm2,
            "flat_pattern_area_method": flat_pattern_area_method,
            "flat_pattern_bounding_rect_mm2": round(bounding_rect_area_mm2, 1) if flat_pattern_bounding_rect else None,
            "flat_pattern_bounding_length_mm": round(flat_pattern_bounding_rect["length_mm"], 2) if flat_pattern_bounding_rect else None,
            "flat_pattern_bounding_width_mm": round(flat_pattern_bounding_rect["width_mm"], 2) if flat_pattern_bounding_rect else None,
            "material_utilization_pct": material_utilization_pct if flat_pattern_bounding_rect else None,
            "scrap_area_mm2": scrap_area_mm2 if flat_pattern_bounding_rect else None,
            "flat_pattern_outline_points_mm": flat_pattern_outline["outline_points_mm"] if flat_pattern_outline else None,
            "flat_pattern_holes_mm": flat_pattern_outline["holes_mm"] if flat_pattern_outline else None,
            "flat_pattern_holes_unplaced": flat_pattern_outline["holes_unplaced"] if flat_pattern_outline else None,
            "flat_pattern_outline_source": "wire_walk" if flat_pattern_outline else "unavailable",
            "flat_pattern_blanks": flat_pattern_blanks,
            "hydroform": hydroform,
            "roll_form": roll_form,
            "sheet_geometry_debug": {**geom_debug, **validation_debug},
            "feature_graph_v2": feature_graph_v2,
        }

    def _flat_pattern_of_body(
        self,
        shape: Any,
        sheet_thickness: float,
        dominant_face: Any,
        panels: List[Dict[str, Any]],
        dominant_normal: Optional[Tuple[float, float, float]],
        bend_count: int,
        hole_centroids_mm: List[Any],
        drawn_shell: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        if drawn_shell and drawn_shell.get("developed_area_mm2"):
            return {
                "area_mm2": float(drawn_shell["developed_area_mm2"]),
                "method": "drawn_developed",
                "bounding_rect": None,
                "outline": None,
            }
        flat_pattern_area_mm2 = 0.0
        flat_pattern_area_method = "dominant_face_only"
        flat_pattern_bounding_rect: Optional[Dict[str, float]] = None
        flat_pattern_outline: Optional[Dict[str, Any]] = None
        try:
            if bend_count > 0:
                unfold = self._compute_true_flat_pattern_area(shape, dominant_face, sheet_thickness)
                if unfold["method"] == "true_unfold":
                    flat_pattern_area_mm2 = unfold["area_mm2"]
                    flat_pattern_area_method = f"true_unfold ({unfold['bends_used']}/{unfold['bends_total']} bends, {unfold['panel_count']} panels)"
                    dedup_bends = self._collect_dedup_bends(shape, dominant_normal, sheet_thickness) if dominant_normal else []
                    flat_pattern_bounding_rect = self._compute_flat_pattern_layout(dominant_face, panels, dedup_bends)
                    try:
                        flat_pattern_outline = self._compute_flat_pattern_outline(
                            dominant_face, panels, dedup_bends, hole_centroids_mm,
                            expected_area_mm2=flat_pattern_area_mm2,
                        )
                    except Exception as e:
                        logger.warning(f"[SheetMetal] flat_pattern_outline failed: {e}")
                else:
                    logger.warning(
                        "[SheetMetal] true_unfold could not resolve panels "
                        "(non-manifold or unusual import) -- falling back to dominant-face-only, "
                        "which will UNDERCOUNT area/weight for this bent part"
                    )
                    flat_pattern_area_mm2 = self._compute_flat_pattern_area(shape, dominant_face)
            else:
                flat_pattern_area_mm2 = self._compute_flat_pattern_area(shape, dominant_face)
                flat_pattern_bounding_rect = self._compute_flat_pattern_layout(dominant_face, panels, [])
                try:
                    flat_pattern_outline = self._compute_flat_pattern_outline(
                        dominant_face, panels, [], hole_centroids_mm,
                        expected_area_mm2=flat_pattern_area_mm2,
                    )
                except Exception as e:
                    logger.warning(f"[SheetMetal] flat_pattern_outline failed: {e}")
        except Exception as e:
            logger.warning(f"[SheetMetal] flat_pattern_area failed: {e}")
        return {
            "area_mm2": flat_pattern_area_mm2,
            "method": flat_pattern_area_method,
            "bounding_rect": flat_pattern_bounding_rect,
            "outline": flat_pattern_outline,
        }

    def _flat_pattern_of_separate_body(self, body: Any, sheet_thickness: float, hole_centroids_mm: List[Any]) -> Dict[str, Any]:
        from OCC.Core.Bnd import Bnd_Box  # type: ignore
        from OCC.Core.BRepBndLib import brepbndlib  # type: ignore
        from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore

        box = Bnd_Box()
        brepbndlib.Add(body, box, True)
        x0, y0, z0, x1, y1, z1 = box.Get()
        dims = [x1 - x0, y1 - y0, z1 - z0]
        _t, dominant_face, _conf, _dbg = self._extract_sheet_metal_geometry(body, dims)
        panels = self._identify_panels(body, sheet_thickness)
        dominant_normal = None
        if dominant_face is not None:
            n = BRepAdaptor_Surface(dominant_face).Plane().Axis().Direction()
            dominant_normal = (float(n.X()), float(n.Y()), float(n.Z()))
        bend_count = len(self._collect_dedup_bends(body, dominant_normal, sheet_thickness)) if dominant_normal else 0
        margin = 1.0
        holes = [h for h in hole_centroids_mm
                 if x0 - margin <= h[0] <= x1 + margin and y0 - margin <= h[1] <= y1 + margin and z0 - margin <= h[2] <= z1 + margin]
        return self._flat_pattern_of_body(body, sheet_thickness, dominant_face, panels, dominant_normal, bend_count, holes)

    def _extract_sheet_metal_geometry(
        self,
        shape: Any,
        bbox_dims: List[float],
        collect_modal_pairs: bool = False,
    ) -> Tuple[float, Any, float, Dict[str, Any]]:
        logger.info("[SheetMetal] _extract_sheet_metal_geometry: running topology-based algorithm (geo_v2)")
        from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
        from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
        from OCC.Core.TopAbs import TopAbs_FACE, TopAbs_FORWARD  # type: ignore
        from OCC.Core.GeomAbs import GeomAbs_Plane  # type: ignore
        from OCC.Core.TopoDS import topods  # type: ignore
        from OCC.Core.BRepGProp import brepgprop  # type: ignore
        from OCC.Core.GProp import GProp_GProps  # type: ignore

        max_dim = max(bbox_dims)
        _GAUGE_TIGHT_MAX = 6.0
        max_gauge_loose  = max_dim * 0.20
        bbox_half_diag = math.sqrt(sum(d * d for d in bbox_dims)) / 2.0
        fallback_t = min(d for d in bbox_dims if d > 0)
        fallback_debug: Dict[str, Any] = {
            "planar_face_count": 0,
            "pairs_in_gauge": 0,
            "thickness_histogram": {},
            "modal_thickness_mm": fallback_t,
            "area_ratio": 0.0,
        }

        planar: List[Tuple[Any, Tuple[float, float, float], float, float, Tuple[float, float, float]]] = []
        planar_ordinals: List[int] = []
        face_ordinal = -1

        explorer = TopExp_Explorer(shape, TopAbs_FACE)
        while explorer.More():
            face_ordinal += 1
            try:
                face = topods.Face(explorer.Current())
                adaptor = BRepAdaptor_Surface(face)
                if adaptor.GetType() == GeomAbs_Plane:
                    plane = adaptor.Plane()
                    n = plane.Axis().Direction()
                    nx, ny, nz = float(n.X()), float(n.Y()), float(n.Z())
                    mag = math.sqrt(nx * nx + ny * ny + nz * nz)
                    if mag < 1e-9:
                        explorer.Next()
                        continue
                    nx, ny, nz = nx / mag, ny / mag, nz / mag
                    if face.Orientation() != TopAbs_FORWARD:
                        nx, ny, nz = -nx, -ny, -nz
                    loc = plane.Location()
                    plane_d = (
                        nx * float(loc.X())
                        + ny * float(loc.Y())
                        + nz * float(loc.Z())
                    )
                    props = GProp_GProps()
                    brepgprop.SurfaceProperties(face, props)
                    area = props.Mass()
                    if area < 1.0:
                        explorer.Next()
                        continue
                    cg = props.CentreOfMass()
                    planar.append(
                        (
                            face,
                            (nx, ny, nz),
                            plane_d,
                            area,
                            (float(cg.X()), float(cg.Y()), float(cg.Z())),
                        )
                    )
                    planar_ordinals.append(face_ordinal)
            except Exception:
                pass
            explorer.Next()

        if len(planar) < 2:
            fallback_debug["planar_face_count"] = len(planar)
            return fallback_t, None, 0.30, fallback_debug

        total_pl_area = sum(a for _, _, _, a, _ in planar)
        part_cx = sum(c[0] * a for _, _, _, a, c in planar) / max(total_pl_area, 1.0)
        part_cy = sum(c[1] * a for _, _, _, a, c in planar) / max(total_pl_area, 1.0)
        part_cz = sum(c[2] * a for _, _, _, a, c in planar) / max(total_pl_area, 1.0)

        BIN_RES = 0.05
        hist: Dict[float, float] = defaultdict(float)
        hist_count: Dict[float, int] = defaultdict(int)
        pairs = []
        pair_members: List[Tuple[int, int, float]] = []

        for i in range(len(planar)):
            fi, ni, di, ai, ci = planar[i]
            for j in range(i + 1, len(planar)):
                fj, nj, dj, aj, cj = planar[j]
                dot_ij = ni[0] * nj[0] + ni[1] * nj[1] + ni[2] * nj[2]
                if dot_ij > -0.92:
                    continue
                dist = abs(di + dj)
                if dist < 0.3 or dist > max_gauge_loose:
                    continue
                pair_area = min(ai, aj)
                bin_key = round(dist / BIN_RES) * BIN_RES
                hist[bin_key] += pair_area
                hist_count[bin_key] += 1
                pairs.append((dist, pair_area, fi, ci, cj))
                if collect_modal_pairs:
                    pair_members.append((i, j, bin_key))

        if not hist:
            fallback_debug["planar_face_count"] = len(planar)
            return fallback_t, None, 0.30, fallback_debug

        total_hist_area = sum(hist.values())

        top10 = sorted(hist.items(), key=lambda x: x[1], reverse=True)[:10]
        logger.info(
            "[SheetMetal] histogram top-10 (bin_mm: area×count): "
            + ", ".join(f"{k:.2f}:{v:.0f}×{hist_count[k]}" for k, v in top10)
        )

        def _best_gauge_bin(sub: Dict[float, float]) -> float:
            scores = {k: v * math.sqrt(max(hist_count[k], 1)) for k, v in sub.items()}
            peak = max(scores.values())
            top_tier = sorted(k for k, s in scores.items() if s >= peak * 0.90)
            return top_tier[0]

        tight_hist = {k: v for k, v in hist.items() if k <= _GAUGE_TIGHT_MAX}
        tight_total = sum(tight_hist.values())
        modal_source = "tight"

        if tight_hist and tight_total / total_hist_area >= 0.05:
            modal_thickness = _best_gauge_bin(tight_hist)
            modal_area = tight_hist[modal_thickness]
            logger.info(
                f"[SheetMetal] tight-range selection: {modal_thickness:.2f}mm "
                f"(tight_frac={tight_total/total_hist_area:.1%})"
            )
        else:
            modal_thickness = _best_gauge_bin(hist)
            modal_area = hist[modal_thickness]
            modal_source = "loose"
            logger.info(
                f"[SheetMetal] loose-range fallback: {modal_thickness:.2f}mm "
                f"(tight_frac={tight_total/total_hist_area:.1%})"
            )

        tol = max(0.3, modal_thickness * 0.15)
        best_score = -1.0
        best_face = None
        best_pair_area = 0.0
        best_centrality = 0.0

        for dist, pair_area, fi, ci, cj in pairs:
            if abs(dist - modal_thickness) > tol:
                continue
            avg_cx = (ci[0] + cj[0]) / 2.0
            avg_cy = (ci[1] + cj[1]) / 2.0
            avg_cz = (ci[2] + cj[2]) / 2.0
            d_to_centre = math.sqrt(
                (avg_cx - part_cx) ** 2
                + (avg_cy - part_cy) ** 2
                + (avg_cz - part_cz) ** 2
            )
            centrality = max(0.0, 1.0 - d_to_centre / max(bbox_half_diag, 1.0))
            score = pair_area * (1.0 + 0.3 * centrality)
            if score > best_score:
                best_score = score
                best_face = fi
                best_pair_area = pair_area
                best_centrality = round(centrality, 3)

        area_ratio = modal_area / max(total_hist_area, 1.0)
        confidence = min(0.92, 0.60 + area_ratio * 0.40)
        min_xy_dim = sorted(bbox_dims)[-2]
        if modal_thickness > min_xy_dim * 0.20:
            confidence *= 0.50
        confidence = round(confidence, 3)

        hist_debug = {
            f"{round(k, 2):.2f}": {"area": round(v, 0), "pairs": hist_count[k]}
            for k, v in sorted(hist.items())
        }

        geo_debug: Dict[str, Any] = {
            "planar_face_count": len(planar),
            "pairs_in_gauge": len(pairs),
            "thickness_histogram": hist_debug,
            "modal_thickness_mm": round(modal_thickness, 3),
            "modal_source": modal_source,
            "modal_area_weight": round(modal_area, 0),
            "total_area_weight": round(total_hist_area, 0),
            "tight_area_frac": round(tight_total / max(total_hist_area, 1.0), 3),
            "area_ratio": round(area_ratio, 3),
            "dominant_pair_area": round(best_pair_area, 0),
            "dominant_centrality": best_centrality,
        }
        if collect_modal_pairs:
            in_bin = sorted(
                ((planar_ordinals[i], planar_ordinals[j], round(pairs[k][0], 3), round(pairs[k][1], 1))
                 for k, (i, j, bk) in enumerate(pair_members) if bk == modal_thickness),
                key=lambda p: -p[3],
            )
            geo_debug["modal_pair_count"] = len(in_bin)
            geo_debug["modal_pair_face_ids"] = sorted({o for p in in_bin for o in p[:2]})
            geo_debug["modal_pairs"] = [list(p) for p in in_bin[:300]]

        logger.debug(
            f"[SheetMetal] planar={len(planar)} pairs={len(pairs)} "
            f"modal={modal_thickness:.2f}mm({modal_source}) "
            f"area_ratio={area_ratio:.2f} conf={confidence}"
        )

        return modal_thickness, best_face, confidence, geo_debug

    def _collect_cylindrical_faces(self, shape: Any) -> List[Tuple[float, float]]:
        from OCC.Core.GeomAbs import GeomAbs_Cylinder  # type: ignore
        from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
        from OCC.Core.TopoDS import topods  # type: ignore
        from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
        from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore

        result: List[Tuple[float, float]] = []
        explorer = TopExp_Explorer(shape, TopAbs_FACE)
        while explorer.More():
            try:
                face = topods.Face(explorer.Current())
                adaptor = BRepAdaptor_Surface(face)
                if adaptor.GetType() == GeomAbs_Cylinder:
                    cyl = adaptor.Cylinder()
                    result.append(
                        (round(cyl.Radius(), 3), abs(cyl.Axis().Direction().Z()))
                    )
            except Exception:
                pass
            explorer.Next()
        return result

    def _edge_clearance(self, cx: float, cy: float, cz: float, outer_wire: Any) -> Optional[float]:
        try:
            from OCC.Core.BRep import BRep_Tool                              # type: ignore
            from OCC.Core.GeomAPI import GeomAPI_ProjectPointOnCurve         # type: ignore
            from OCC.Core.gp import gp_Pnt                                   # type: ignore
            from OCC.Core.TopExp import TopExp_Explorer as _TExp             # type: ignore
            from OCC.Core.TopAbs import TopAbs_EDGE                          # type: ignore
            from OCC.Core.TopoDS import topods as _topods                    # type: ignore
            pt = gp_Pnt(cx, cy, cz)
            min_dist = float('inf')
            exp = _TExp(outer_wire, TopAbs_EDGE)
            while exp.More():
                edge = _topods.Edge(exp.Current())
                try:
                    curve_h, u0, u1 = BRep_Tool.Curve(edge)
                    if curve_h is not None:
                        proj = GeomAPI_ProjectPointOnCurve(pt, curve_h, u0, u1)
                        if proj.NbPoints() > 0:
                            min_dist = min(min_dist, proj.LowerDistance())
                except Exception:
                    pass
                exp.Next()
            return round(min_dist, 2) if min_dist < float('inf') else None
        except Exception:
            return None

    def _nearest_dist(self, cx: float, cy: float, cz: float, pts: List[Tuple]) -> Optional[float]:
        best = float('inf')
        for (ox, oy, oz) in pts:
            dx, dy, dz = cx - ox, cy - oy, cz - oz
            d = (dx * dx + dy * dy + dz * dz) ** 0.5
            if d > 1e-4:
                best = min(best, d)
        return round(best, 2) if best < float('inf') else None

    def _local_density(self, cx: float, cy: float, pts: List[Tuple], radius: float = 30.0) -> int:
        count = 0
        r2 = radius * radius
        for (ox, oy, _oz) in pts:
            dx, dy = cx - ox, cy - oy
            if dx * dx + dy * dy < r2 and (abs(dx) > 1e-4 or abs(dy) > 1e-4):
                count += 1
        return count

    def _cluster_bbox(
        self,
        h_cx: float, h_cy: float,
        pts: List[Tuple],
        bbox_cx: float, bbox_cy: float,
        radius: float = 30.0,
    ) -> Optional[Dict]:
        r2 = radius * radius
        nx: List[float] = []
        ny: List[float] = []
        for (ox, oy, _oz) in pts:
            dx, dy = h_cx - ox, h_cy - oy
            if dx * dx + dy * dy < r2 and (abs(dx) > 1e-4 or abs(dy) > 1e-4):
                nx.append(ox)
                ny.append(oy)
        if not nx:
            return None
        x_min, x_max = min(nx), max(nx)
        y_min, y_max = min(ny), max(ny)
        ex = x_max - x_min
        ey = y_max - y_min
        return {
            "x_min": round(x_min - bbox_cx, 2),
            "x_max": round(x_max - bbox_cx, 2),
            "y_min": round(y_min - bbox_cy, 2),
            "y_max": round(y_max - bbox_cy, 2),
            "extent_x": round(ex, 2),
            "extent_y": round(ey, 2),
            "diagonal": round((ex * ex + ey * ey) ** 0.5, 2),
            "count": len(nx),
        }

    def _build_feature_occurrences(
        self,
        raw_cylinders_full: List[Tuple],
        bbox_minmax: Dict[str, float],
        sheet_thickness: float,
        slot_occurrences: Optional[List[Dict]] = None,
        adjacent_face_ids: Optional[Dict[int, List[int]]] = None,
        dominant_face: Any = None,
        panels: Optional[List[Dict[str, Any]]] = None,
        dominant_normal: Optional[Tuple[float, float, float]] = None,
    ) -> List[Dict[str, Any]]:
        cx = (bbox_minmax['xmin'] + bbox_minmax['xmax']) / 2
        cy = (bbox_minmax['ymin'] + bbox_minmax['ymax']) / 2
        cz = (bbox_minmax['zmin'] + bbox_minmax['zmax']) / 2

        max_bend_r = max(sheet_thickness * 8, 20.0)

        def _is_occurrence_hole(c: Tuple) -> bool:
            if not (0.3 <= c[0] <= 150.0):
                return False
            if sheet_thickness > 0 and self._is_bend_cylinder(c, sheet_thickness, max_bend_r, dominant_normal):
                return False
            if not self._is_full_circle_cylinder(c):
                return False
            alignment = self._panel_alignment(c[5], c[6], c[7], panels) if panels else c[1]
            return alignment >= 0.5

        hole_entries = self._cluster_coaxial_hole_entries([c for c in raw_cylinders_full if _is_occurrence_hole(c)])
        bend_entries = [
            c for c in raw_cylinders_full
            if self._is_bend_cylinder(c, sheet_thickness, max_bend_r, dominant_normal)
        ]

        hole_centroids_abs = [(c[2], c[3], c[4]) for c in hole_entries]

        AXIS_TOL_MM = 2.0
        _inner_faces_pre: List[Any] = []
        _used_pre = [False] * len(bend_entries)
        for _i, _ei in enumerate(bend_entries):
            if _used_pre[_i]:
                continue
            _cluster = [_ei]
            _used_pre[_i] = True
            _ci_x, _ci_y, _ci_z = _ei[2], _ei[3], _ei[4]
            for _j in range(_i + 1, len(bend_entries)):
                if _used_pre[_j]:
                    continue
                _ej = bend_entries[_j]
                _dx, _dy, _dz = _ej[2] - _ci_x, _ej[3] - _ci_y, _ej[4] - _ci_z
                if (_dx * _dx + _dy * _dy + _dz * _dz) ** 0.5 < AXIS_TOL_MM:
                    _cluster.append(_ej)
                    _used_pre[_j] = True
            _inner = min(_cluster, key=lambda _m: _m[0])
            _all_fids = [_m[8] for _m in _cluster]
            _inner_faces_pre.append((_inner, _all_fids))
        bend_centroids_abs = [(_inner[2], _inner[3], _inner[4]) for (_inner, _) in _inner_faces_pre]

        outer_wire = None
        try:
            if dominant_face is not None:
                from OCC.Core.TopExp import TopExp_Explorer as _WExp  # type: ignore
                from OCC.Core.TopAbs import TopAbs_WIRE               # type: ignore
                from OCC.Core.TopoDS import topods as _td             # type: ignore
                _we = _WExp(dominant_face, TopAbs_WIRE)
                if _we.More():
                    outer_wire = _td.Wire(_we.Current())
        except Exception:
            pass

        features: List[Dict[str, Any]] = []

        hole_by_diameter: Dict[float, List] = defaultdict(list)
        for c in hole_entries:
            d = round(c[0] * 2, 1)
            hole_by_diameter[d].append(c)

        for d_mm in sorted(hole_by_diameter.keys()):
            members = hole_by_diameter[d_mm]

            occurrences = []
            xs, ys = [], []
            for m in members:
                cyl_fi = m[8]
                merged_fids = m[11] if len(m) > 11 else (cyl_fi,)
                adj_fids: List[int] = []
                for fi in merged_fids:
                    adj_fids.extend((adjacent_face_ids or {}).get(fi, []))
                h_cx, h_cy, h_cz = m[2], m[3], m[4]
                radius_mm = m[0]
                ec = self._edge_clearance(h_cx, h_cy, h_cz, outer_wire)
                if ec is not None:
                    ec = round(max(0.0, ec - radius_mm), 2)
                occurrences.append({
                    "centroid": [round(h_cx - cx, 2), round(h_cy - cy, 2), round(h_cz - cz, 2)],
                    "face_ids": list(merged_fids) + adj_fids,
                    "wall_face_ids": list(merged_fids),
                    "edge_clearance_mm": ec,
                    "nearest_hole_distance_mm": self._nearest_dist(h_cx, h_cy, h_cz, hole_centroids_abs),
                    "nearest_bend_distance_mm": self._nearest_dist(h_cx, h_cy, h_cz, bend_centroids_abs)
                        if bend_centroids_abs else None,
                    "local_feature_density": self._local_density(h_cx, h_cy, hole_centroids_abs, 30.0),
                    "hole_cluster_bbox_mm": self._cluster_bbox(h_cx, h_cy, hole_centroids_abs, cx, cy, 30.0),
                })
                xs.append(h_cx)
                ys.append(h_cy)

            avg_ax = sum(m[5] for m in members) / len(members)
            avg_ay = sum(m[6] for m in members) / len(members)
            avg_az = sum(m[7] for m in members) / len(members)

            features.append(sheet_metal_feature(
                f"hole_d{d_mm}", "SimpleHole", "through",
                diameter_mm=d_mm,
                normal=[round(avg_ax, 4), round(avg_ay, 4), round(avg_az, 4)],
                occurrences=occurrences,
                bbox_centered={
                    "x_min": round(min(xs) - cx, 1),
                    "x_max": round(max(xs) - cx, 1),
                    "y_min": round(min(ys) - cy, 1),
                    "y_max": round(max(ys) - cy, 1),
                },
            ))

        inner_faces = _inner_faces_pre

        bend_by_radius: Dict[float, List] = defaultdict(list)
        for (inner, all_fids) in inner_faces:
            r = round(inner[0], 1)
            bend_by_radius[r].append((inner, all_fids))

        for r_mm in sorted(bend_by_radius.keys()):
            members = bend_by_radius[r_mm]

            occurrences = []
            xs, ys = [], []
            for (m, all_fids) in members:
                b_cx, b_cy, b_cz = m[2], m[3], m[4]
                ec = self._edge_clearance(b_cx, b_cy, b_cz, outer_wire)
                bend_r = m[0]
                edge_to_bend = round(max(0.0, ec - bend_r), 2) if ec is not None else None
                occurrences.append({
                    "centroid": [round(b_cx - cx, 2), round(b_cy - cy, 2), round(b_cz - cz, 2)],
                    "face_ids": all_fids,
                    "edge_clearance_mm": ec,
                    "edge_to_bend_distance_mm": edge_to_bend,
                    "nearest_hole_distance_mm": self._nearest_dist(b_cx, b_cy, b_cz, hole_centroids_abs)
                        if hole_centroids_abs else None,
                    "bend_length_mm": round(m[9], 2) if len(m) > 9 else None,
                    "bend_angle_deg": round(math.degrees(m[10]), 1) if len(m) > 10 else None,
                })
                xs.append(b_cx)
                ys.append(b_cy)

            avg_ax = sum(m[5] for (m, _) in members) / len(members)
            avg_ay = sum(m[6] for (m, _) in members) / len(members)
            avg_az = sum(m[7] for (m, _) in members) / len(members)

            features.append(sheet_metal_feature(
                f"bend_r{r_mm}", "StraightBend", "default",
                radius_mm=r_mm,
                normal=[round(avg_ax, 4), round(avg_ay, 4), round(avg_az, 4)],
                occurrences=occurrences,
                bbox_centered={
                    "x_min": round(min(xs) - cx, 1),
                    "x_max": round(max(xs) - cx, 1),
                    "y_min": round(min(ys) - cy, 1),
                    "y_max": round(max(ys) - cy, 1),
                },
            ))

        if slot_occurrences:
            features.append(sheet_metal_feature("slot_all", "ComplexHole", "slot", occurrences=slot_occurrences))

        return features

    def _build_measurements(
        self,
        shape: Any,
        v2_features: List[Dict[str, Any]],
        panels: Optional[List[Dict[str, Any]]],
        dominant_face: Any,
        *,
        cut_face_ids_by_category: Dict[str, List[int]],
        pierce_count: int,
        bend_count: int,
        flat_pattern_area_mm2: float,
        flat_pattern_area_method: str,
        sheet_face_ids: Optional[List[int]] = None,
    ) -> Dict[str, Any]:
        out: Dict[str, Any] = {}

        pierces: List[Dict[str, Any]] = []
        for f in v2_features:
            if f.get("feature_type") == "SimpleHole" and f.get("variant") == "through":
                for o in f.get("occurrences", []):
                    pierces.append({"kind": "hole", "face_ids": o.get("wall_face_ids") or o.get("face_ids", [])})
            elif f.get("feature_type") == "ComplexHole" and f.get("variant") == "slot":
                for o in f.get("occurrences", []):
                    pierces.append({"kind": "slot", "face_ids": o.get("face_ids", [])})
        outer = list(cut_face_ids_by_category.get("outer_profile", []))
        if outer:
            pierces.append({"kind": "initial_pierce", "face_ids": outer})
        out["pierce_count"] = {
            "value": pierce_count, "unit": "count", "occurrences": pierces,
            "reconciles": len(pierces) == pierce_count,
        }

        bend_occ: List[Dict[str, Any]] = []
        for f in v2_features:
            if f.get("feature_type") == "StraightBend":
                for o in f.get("occurrences", []):
                    if o.get("bend_length_mm") is not None:
                        bend_occ.append({"face_ids": o.get("face_ids", []), "length_mm": o["bend_length_mm"]})
        if bend_occ:
            out["bend_line_length"] = {
                "value": round(sum(o["length_mm"] for o in bend_occ), 1), "unit": "mm",
                "occurrences": bend_occ, "reconciles": len(bend_occ) == bend_count,
            }

        from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
        from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
        from OCC.Core.TopTools import TopTools_IndexedMapOfShape  # type: ignore
        face_index = TopTools_IndexedMapOfShape()
        fe = TopExp_Explorer(shape, TopAbs_FACE)
        while fe.More():
            face_index.Add(fe.Current())
            fe.Next()
        panel_faces = [p["face"] for p in (panels or [])] or ([dominant_face] if dominant_face is not None else [])
        area_ids = sorted({face_index.FindIndex(fc) - 1 for fc in panel_faces if face_index.FindIndex(fc) > 0})
        area_ids = sorted(set(area_ids) | {fid for o in bend_occ for fid in o["face_ids"]})
        if flat_pattern_area_method == "drawn_developed" and sheet_face_ids:
            area_ids = list(sheet_face_ids)
        if area_ids and flat_pattern_area_mm2 > 0:
            out["flat_pattern_area"] = {
                "value": round(flat_pattern_area_mm2, 1), "unit": "mm2",
                "method": flat_pattern_area_method,
                "bend_allowance_rule": DIN_6935 if flat_pattern_area_method.startswith("true_unfold") else None,
                "occurrences": [{"face_ids": area_ids}],
                "reconciles": flat_pattern_area_method.startswith("true_unfold") or flat_pattern_area_method == "drawn_developed" or not bend_occ,
            }
        return out

    @staticmethod
    def _dedupe_coincident_cylinders(raw_cylinders_full: List[Tuple]) -> List[Tuple]:
        from collections import defaultdict

        groups: Dict[Tuple, List[Tuple]] = defaultdict(list)
        for c in raw_cylinders_full:
            key = (round(c[0], 2), round(c[2], 1), round(c[3], 1), round(c[4], 1))
            groups[key].append(c)

        deduped: List[Tuple] = []
        for members in groups.values():
            best = members[0] if len(members) == 1 else max(members, key=lambda m: m[10] if len(m) > 10 else 0.0)
            merged_face_idxs = tuple(m[8] for m in members)
            if len(members) > 1 and len(best) > 10:
                total_u_range = min(
                    sum(m[10] for m in members if len(m) > 10 and m[10] is not None),
                    2 * math.pi,
                )
                best = best[:10] + (total_u_range,) + best[11:]
            deduped.append(best + (merged_face_idxs,))
        return deduped

    @staticmethod
    def _panel_alignment(ax: float, ay: float, az: float, panels: List[Dict[str, Any]]) -> float:
        if not panels:
            return 0.0
        best = 0.0
        for p in panels:
            pnx, pny, pnz = p["normal"]
            d = abs(ax * pnx + ay * pny + az * pnz)
            if d > best:
                best = d
        return best

    @staticmethod
    def _min_bend_line_mm(sheet_thickness: float) -> float:
        return max(2.0 * sheet_thickness, 3.0) if sheet_thickness > 0 else 3.0

    def _is_bend_cylinder(
        self,
        cyl: Tuple,
        sheet_thickness: float,
        max_bend_radius: float,
        dominant_normal: Optional[Tuple[float, float, float]] = None,
    ) -> bool:
        if dominant_normal is not None:
            dnx, dny, dnz = dominant_normal
            axis_alignment = abs(cyl[5] * dnx + cyl[6] * dny + cyl[7] * dnz)
        else:
            axis_alignment = cyl[1]
        if axis_alignment >= 0.5:
            return False
        if not (0.1 <= cyl[0] <= max_bend_radius):
            return False
        if len(cyl) > 9 and cyl[9] is not None and cyl[9] < self._min_bend_line_mm(sheet_thickness):
            return False
        return True

    _FULL_CIRCLE_MIN_RAD = 2 * math.pi * 0.9

    @classmethod
    def _is_full_circle_cylinder(cls, cyl: Tuple) -> bool:
        if len(cyl) <= 10 or cyl[10] is None:
            return True
        return cyl[10] >= cls._FULL_CIRCLE_MIN_RAD

    @staticmethod
    def _cluster_coaxial_hole_entries(hole_entries: List[Tuple]) -> List[Tuple]:
        clusters = SheetMetalFeatureExtractor._group_coaxial_hole_clusters(hole_entries)
        return [min(cl["members"], key=lambda m: m[0]) for cl in clusters]

    @staticmethod
    def _group_coaxial_hole_clusters(hole_entries: List[Tuple]) -> List[Dict[str, Any]]:
        MAX_ALONG_AXIS_MM = 6.0

        def _perp_key(c: Tuple) -> Tuple[float, ...]:
            cx, cy, cz, ax, ay, az = c[2], c[3], c[4], c[5], c[6], c[7]
            if (ax, ay, az) < (0.0, 0.0, 0.0):
                ax, ay, az = -ax, -ay, -az
            dot = cx * ax + cy * ay + cz * az
            px, py, pz = cx - dot * ax, cy - dot * ay, cz - dot * az
            return (
                round(ax, 1), round(ay, 1), round(az, 1),
                round(px * 2) / 2, round(py * 2) / 2, round(pz * 2) / 2,
            )

        def _along_axis(c: Tuple) -> float:
            cx, cy, cz, ax, ay, az = c[2], c[3], c[4], c[5], c[6], c[7]
            if (ax, ay, az) < (0.0, 0.0, 0.0):
                ax, ay, az = -ax, -ay, -az
            return cx * ax + cy * ay + cz * az

        clusters: List[Dict[str, Any]] = []
        for c in hole_entries:
            perp_key = _perp_key(c)
            along = _along_axis(c)
            match = next(
                (cl for cl in clusters if cl["perp_key"] == perp_key and abs(along - cl["along_ref"]) <= MAX_ALONG_AXIS_MM),
                None,
            )
            if match:
                match["members"].append(c)
            else:
                clusters.append({"perp_key": perp_key, "along_ref": along, "members": [c]})

        return clusters

    def _count_bends_from_full(
        self,
        raw_cylinders_full: List[Tuple],
        sheet_thickness: float,
        dominant_normal: Optional[Tuple[float, float, float]] = None,
    ) -> Dict[str, Any]:
        max_bend_radius = max(sheet_thickness * 8, 20.0)
        bend_entries = [
            c for c in raw_cylinders_full
            if self._is_bend_cylinder(c, sheet_thickness, max_bend_radius, dominant_normal)
        ]

        AXIS_TOL_MM = 2.0
        used = [False] * len(bend_entries)
        inner_radii: List[float] = []
        for i, ci in enumerate(bend_entries):
            if used[i]:
                continue
            cluster = [ci]
            used[i] = True
            cix, ciy, ciz = ci[2], ci[3], ci[4]
            for j in range(i + 1, len(bend_entries)):
                if used[j]:
                    continue
                cj = bend_entries[j]
                dx, dy, dz = cj[2] - cix, cj[3] - ciy, cj[4] - ciz
                if (dx * dx + dy * dy + dz * dz) ** 0.5 < AXIS_TOL_MM:
                    cluster.append(cj)
                    used[j] = True
            inner = min(cluster, key=lambda m: m[0])
            inner_radii.append(round(inner[0], 1))

        return {
            "count": len(inner_radii),
            "radii": sorted(set(inner_radii)),
            "all_radii": sorted(inner_radii),
        }

    def _count_bends_from_list(
        self,
        raw_cylinders: List[Tuple[float, float]],
        sheet_thickness: float,
    ) -> Dict[str, Any]:
        max_bend_radius = max(sheet_thickness * 8, 20.0)
        bend_radii: List[float] = [
            round(r, 3)
            for r, axis_z in raw_cylinders
            if axis_z < 0.5 and 0.1 <= r <= max_bend_radius
        ]
        sorted_radii = sorted(round(r, 1) for r in bend_radii)
        inner_radii = sorted_radii[::2]
        return {
            "count": len(bend_radii) // 2,
            "radii": sorted(set(inner_radii)),
            "all_radii": inner_radii,
        }

    def _detect_sharp_bends(
        self,
        shape: Any,
        bbox_dims: List[float],
        sheet_thickness: float,
    ) -> Dict[str, Any]:
        from OCC.Core.TopExp import TopExp_Explorer, topexp  # type: ignore
        from OCC.Core.TopAbs import TopAbs_FACE, TopAbs_EDGE  # type: ignore
        from OCC.Core.TopoDS import topods  # type: ignore
        from OCC.Core.TopTools import TopTools_IndexedDataMapOfShapeListOfShape, TopTools_ListIteratorOfListOfShape  # type: ignore
        from OCC.Core.BRepAdaptor import BRepAdaptor_Surface, BRepAdaptor_Curve  # type: ignore
        from OCC.Core.GeomAbs import GeomAbs_Plane, GeomAbs_Line  # type: ignore
        from OCC.Core.BRepGProp import brepgprop  # type: ignore
        from OCC.Core.GProp import GProp_GProps  # type: ignore
        max_dim = max(bbox_dims) if bbox_dims else 1.0
        min_flange_area = max(sheet_thickness * 20.0, (max_dim * 0.15) ** 2 * 0.5)

        planar_faces: List[Tuple[Any, Tuple[float, float, float]]] = []
        face_hash_to_idx: Dict[int, int] = {}
        explorer = TopExp_Explorer(shape, TopAbs_FACE)
        while explorer.More():
            try:
                face = topods.Face(explorer.Current())
                adaptor = BRepAdaptor_Surface(face)
                if adaptor.GetType() == GeomAbs_Plane:
                    plane = adaptor.Plane()
                    n = plane.Axis().Direction()
                    nx, ny, nz = float(n.X()), float(n.Y()), float(n.Z())
                    mag = math.sqrt(nx * nx + ny * ny + nz * nz)
                    if mag > 1e-9:
                        nx, ny, nz = nx / mag, ny / mag, nz / mag
                        props = GProp_GProps()
                        brepgprop.SurfaceProperties(face, props)
                        if props.Mass() >= min_flange_area:
                            face_hash_to_idx[hash(face)] = len(planar_faces)
                            planar_faces.append((face, (nx, ny, nz)))
            except Exception:
                pass
            explorer.Next()

        if len(planar_faces) < 2:
            return {"count": 0, "angles": []}

        try:
            edge_face_map = TopTools_IndexedDataMapOfShapeListOfShape()
            topexp.MapShapesAndAncestors(shape, TopAbs_EDGE, TopAbs_FACE, edge_face_map)  # type: ignore
        except Exception as e:
            logger.warning(f"[SheetMetal] sharp-bend edge map failed: {e}")
            return {"count": 0, "angles": []}

        seen_pairs = set()
        bend_angles: List[float] = []
        edge_exp = TopExp_Explorer(shape, TopAbs_EDGE)
        while edge_exp.More():
            edge = topods.Edge(edge_exp.Current())
            edge_exp.Next()
            try:
                if BRepAdaptor_Curve(edge).GetType() != GeomAbs_Line:
                    continue

                idx = edge_face_map.FindIndex(edge)
                if idx <= 0:
                    continue
                adj_list = edge_face_map.FindFromIndex(idx)
                it = TopTools_ListIteratorOfListOfShape(adj_list)
                candidate_idxs = []
                while it.More():
                    fh = hash(topods.Face(it.Value()))
                    it.Next()
                    fidx = face_hash_to_idx.get(fh)
                    if fidx is not None:
                        candidate_idxs.append(fidx)
                if len(candidate_idxs) != 2:
                    continue

                i, j = sorted(set(candidate_idxs))
                if i == j or (i, j) in seen_pairs:
                    continue
                seen_pairs.add((i, j))

                n1, n2 = planar_faces[i][1], planar_faces[j][1]
                dot = max(-1.0, min(1.0, n1[0]*n2[0] + n1[1]*n2[1] + n1[2]*n2[2]))
                angle_deg = math.degrees(math.acos(dot))
                if 15.0 < angle_deg < 165.0:
                    bend_angles.append(round(angle_deg, 1))
            except Exception:
                continue

        return {"count": len(bend_angles), "angles": sorted(bend_angles)}

    def _count_holes_from_list(
        self,
        raw_cylinders: List[Tuple[float, float]],
    ) -> Dict[str, Any]:
        from collections import Counter
        diameters: List[float] = [
            round(r * 2, 1)
            for r, axis_z in raw_cylinders
            if axis_z >= 0.5 and 0.3 <= r <= 150.0
        ]
        if not diameters:
            return {"count": 0, "diameters": [], "all_diameters": [], "hole_groups": []}
        counter = Counter(diameters)
        hole_groups = sorted(
            [{"diameter_mm": d, "count": c} for d, c in counter.items()],
            key=lambda x: x["diameter_mm"],
        )
        tap_candidates = _annotate_tap_candidates(hole_groups)
        return {
            "count":        sum(counter.values()),
            "diameters":    sorted(counter.keys()),
            "all_diameters": sorted(diameters),
            "hole_groups":  hole_groups,
            "tap_candidates": tap_candidates,
        }

    def _count_holes_with_location(
        self,
        raw_cylinders_full: List[Tuple],
        bbox_minmax: Dict[str, float],
        panels: Optional[List[Dict[str, Any]]] = None,
        sheet_thickness: float = 0.0,
        dominant_normal: Optional[Tuple[float, float, float]] = None,
    ) -> Dict[str, Any]:
        from collections import defaultdict

        max_bend_radius = max(sheet_thickness * 8, 20.0) if sheet_thickness > 0 else 20.0

        def _is_hole(c: Tuple) -> bool:
            if not (0.3 <= c[0] <= 150.0):
                return False
            if sheet_thickness > 0 and self._is_bend_cylinder(c, sheet_thickness, max_bend_radius, dominant_normal):
                return False
            if not self._is_full_circle_cylinder(c):
                return False
            alignment = self._panel_alignment(c[5], c[6], c[7], panels) if panels else c[1]
            return alignment >= 0.5

        hole_candidates = [c for c in raw_cylinders_full if _is_hole(c)]
        coaxial_clusters = self._group_coaxial_hole_clusters(hole_candidates)
        hole_entries = [min(cl["members"], key=lambda m: m[0]) for cl in coaxial_clusters]

        extruded_flange_count = 0
        extruded_flange_occurrences: List[Dict[str, Any]] = []
        for cl in coaxial_clusters:
            members = cl["members"]
            if len(members) < 3:
                continue
            radii = [m[0] for m in members if m[0] > 0]
            if len(radii) < 3:
                continue
            extruded_flange_count += 1
            face_ids = [int(m[8]) for m in members if len(m) > 8 and m[8] is not None]
            centroid = [round(members[0][2], 1), round(members[0][3], 1), round(members[0][4], 1)]
            if face_ids:
                extruded_flange_occurrences.append({"centroid": centroid, "face_ids": face_ids})

        thin_web_count = 0
        thin_web_occurrences: List[Dict[str, Any]] = []
        if sheet_thickness > 0 and len(hole_entries) >= 2:
            web_min_mm = 1.5 * sheet_thickness
            is_small = [(2 * m[0]) < 2.0 * sheet_thickness for m in hole_entries]
            thin_web_idxs: set = set()
            for i in range(len(hole_entries)):
                if is_small[i]:
                    continue
                mi = hole_entries[i]
                for j in range(i + 1, len(hole_entries)):
                    if is_small[j]:
                        continue
                    mj = hole_entries[j]
                    dist = math.sqrt(
                        (mi[2] - mj[2]) ** 2 + (mi[3] - mj[3]) ** 2 + (mi[4] - mj[4]) ** 2
                    )
                    gap = dist - mi[0] - mj[0]
                    if -0.5 <= gap < web_min_mm:
                        if i not in thin_web_idxs and j not in thin_web_idxs:
                            fids = [int(m[8]) for m in (mi, mj) if len(m) > 8 and m[8] is not None]
                            if fids:
                                thin_web_occurrences.append({
                                    "centroid": [round((mi[2] + mj[2]) / 2, 1), round((mi[3] + mj[3]) / 2, 1), round((mi[4] + mj[4]) / 2, 1)],
                                    "face_ids": fids,
                                })
                        thin_web_idxs.add(i)
                        thin_web_idxs.add(j)
            thin_web_count = len(thin_web_idxs)

        if not hole_entries:
            return {
                "count": 0, "diameters": [], "all_diameters": [], "hole_groups": [], "centroids": [],
                "centroids_mm": [],
                "extruded_flange_count": 0, "thin_web_count": 0,
                "hole_entries_raw": [],
            }

        groups: Dict[float, List[Tuple]] = defaultdict(list)
        for c in hole_entries:
            d = round(c[0] * 2, 1)
            groups[d].append(c)

        cx_part = (bbox_minmax.get('xmin', 0.0) + bbox_minmax.get('xmax', 0.0)) / 2
        cy_part = (bbox_minmax.get('ymin', 0.0) + bbox_minmax.get('ymax', 0.0)) / 2

        hole_groups = []
        all_diameters: List[float] = []

        for d_mm in sorted(groups.keys()):
            members = groups[d_mm]
            all_diameters.extend([d_mm] * len(members))

            xs = [m[2] for m in members]
            ys = [m[3] for m in members]
            avg_axis_z = sum(m[1] for m in members) / len(members)

            if avg_axis_z >= 0.85:
                face_type = "flat"
                manufacturing_region = "Primary blank"
            else:
                face_type = "flange"
                manufacturing_region = "Flange"

            x_min, x_max = round(min(xs), 1), round(max(xs), 1)
            y_min, y_max = round(min(ys), 1), round(max(ys), 1)

            hole_groups.append({
                "diameter_mm": d_mm,
                "count": len(members),
                "location": {
                    "manufacturing_region": manufacturing_region,
                    "face_type": face_type,
                    "bbox": {
                        "x_min": x_min, "x_max": x_max,
                        "y_min": y_min, "y_max": y_max,
                    },
                    "bbox_centered": {
                        "x_min": round(x_min - cx_part, 1),
                        "x_max": round(x_max - cx_part, 1),
                        "y_min": round(y_min - cy_part, 1),
                        "y_max": round(y_max - cy_part, 1),
                    },
                },
            })

        all_diameters_sorted = sorted(all_diameters)
        tap_candidates = _annotate_tap_candidates(hole_groups)
        return {
            "count":         len(hole_entries),
            "diameters":     sorted(groups.keys()),
            "all_diameters": all_diameters_sorted,
            "hole_groups":   hole_groups,
            "tap_candidates": tap_candidates,
            "centroids": [(c[2], c[3], c[4]) for c in hole_entries],
            "centroids_mm": [(c[2], c[3], c[4], c[0] * 2.0) for c in hole_entries],
            "extruded_flange_count": extruded_flange_count,
            "thin_web_count": thin_web_count,
            "extruded_flange_occurrences": extruded_flange_occurrences,
            "thin_web_occurrences": thin_web_occurrences,
            "hole_entries_raw": hole_entries,
        }

    def _detect_counterbore_countersink(
        self,
        shape: Any,
        dominant_face: Any,
        bbox_minmax: Dict[str, float],
    ) -> Tuple[Dict[str, Any], Dict[str, Any]]:
        from machining.machining_feature_recognizer import MachiningFeatureRecognizer, MachiningFeature, _detect_counterbores, _classify_cone
        from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
        from OCC.Core.GeomAbs import GeomAbs_Plane  # type: ignore

        adaptor = BRepAdaptor_Surface(dominant_face)
        if adaptor.GetType() != GeomAbs_Plane:
            return {"count": 0, "groups": []}, {"count": 0, "groups": []}
        n = adaptor.Plane().Axis().Direction()
        nx, ny, nz = float(n.X()), float(n.Y()), float(n.Z())
        mag = math.sqrt(nx * nx + ny * ny + nz * nz) or 1.0
        main_axis = (nx / mag, ny / mag, nz / mag)

        recognizer = MachiningFeatureRecognizer()
        bbox = {
            "xmin": bbox_minmax.get("xmin", 0.0), "xmax": bbox_minmax.get("xmax", 0.0),
            "ymin": bbox_minmax.get("ymin", 0.0), "ymax": bbox_minmax.get("ymax", 0.0),
            "zmin": bbox_minmax.get("zmin", 0.0), "zmax": bbox_minmax.get("zmax", 0.0),
        }
        cylinders = recognizer._collect_cylinders(shape, main_axis, bbox)
        cones = recognizer._collect_cones(shape)

        bore_features: List[MachiningFeature] = []
        bore_id_to_cyl: Dict[str, Dict] = {}
        for idx, cyl in enumerate(cylinders):
            if cyl["kind"] not in ("through_hole", "blind_hole"):
                continue
            fid = f"sm_bore_{idx}"
            bore_features.append(MachiningFeature(
                id=fid,
                type="SimpleHole",
                variant="through" if cyl["kind"] == "through_hole" else "blind",
                params={
                    "diameter_mm": round(cyl["radius"] * 2.0, 3),
                    "depth_mm": round(cyl["length"], 3),
                },
                confidence=0.75,
                face_ids=cyl.get("face_indices", []),
            ))
            bore_id_to_cyl[fid] = cyl

        cb_pairs = _detect_counterbores(bore_features, bore_id_to_cyl)
        cb_diameters: List[float] = [
            round(params["counterbore_diameter_mm"], 1) for _, _, params in cb_pairs
        ]

        cs_diameters: List[float] = []
        cs_occurrences: List[Dict[str, Any]] = []
        for cone in cones:
            edge_variant, params, _conf = _classify_cone(cone, cylinders)
            if edge_variant == "countersink":
                cs_diameters.append(round(params["entry_diameter_mm"], 1))
                cs_occurrences.append({
                    "centroid": list(cone.get("centroid", (0.0, 0.0, 0.0))),
                    "face_ids": cone.get("face_indices", []),
                    "entry_diameter_mm": round(params["entry_diameter_mm"], 1),
                })

        def _group(diams: List[float]) -> Dict[str, Any]:
            from collections import Counter
            counter = Counter(diams)
            groups = sorted(
                [{"diameter_mm": d, "count": c} for d, c in counter.items()],
                key=lambda x: x["diameter_mm"],
            )
            return {"count": len(diams), "groups": groups}

        return _group(cb_diameters), {**_group(cs_diameters), "occurrences": cs_occurrences}

    def _compute_cut_length(
        self,
        shape: Any,
        dominant_face: Any,
        panels: Optional[List[Dict[str, Any]]] = None,
        raw_cylinders_full: Optional[List[Tuple]] = None,
        sheet_thickness: float = 0.0,
        dominant_normal: Optional[Tuple[float, float, float]] = None,
    ) -> Dict[str, float]:
        from OCC.Core.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Surface  # type: ignore
        from OCC.Core.GCPnts import GCPnts_AbscissaPoint  # type: ignore
        from OCC.Core.TopExp import TopExp_Explorer, topexp  # type: ignore
        from OCC.Core.TopTools import TopTools_IndexedDataMapOfShapeListOfShape, TopTools_ListIteratorOfListOfShape  # type: ignore
        from OCC.Core.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_WIRE  # type: ignore
        from OCC.Core.TopoDS import topods  # type: ignore
        from OCC.Core.GeomAbs import GeomAbs_Cylinder, GeomAbs_Plane  # type: ignore

        edge_face_map = None
        try:
            edge_face_map = TopTools_IndexedDataMapOfShapeListOfShape()
            topexp.MapShapesAndAncestors(shape, TopAbs_EDGE, TopAbs_FACE, edge_face_map)  # type: ignore
        except Exception:
            edge_face_map = None

        from OCC.Core.TopTools import TopTools_IndexedMapOfShape  # type: ignore
        face_index = TopTools_IndexedMapOfShape()
        _fe = TopExp_Explorer(shape, TopAbs_FACE)
        while _fe.More():
            face_index.Add(_fe.Current())
            _fe.Next()
        cut_face_ids: Dict[str, set] = {"outer_profile": set(), "circular_holes": set(), "internal_profiles": set()}

        def _side_wall_face_ids(edge: Any, face: Any) -> List[int]:
            if edge_face_map is None:
                return []
            idx = edge_face_map.FindIndex(edge)
            if idx <= 0:
                return []
            out = []
            it = TopTools_ListIteratorOfListOfShape(edge_face_map.FindFromIndex(idx))
            while it.More():
                adj = topods.Face(it.Value())
                it.Next()
                if adj.IsSame(face):
                    continue
                fi = face_index.FindIndex(adj) - 1
                if fi >= 0:
                    out.append(fi)
            return out

        def _face_normal(face: Any) -> Optional[Tuple[float, float, float]]:
            try:
                adaptor = BRepAdaptor_Surface(face)
                if adaptor.GetType() != GeomAbs_Plane:
                    return None
                n = adaptor.Plane().Axis().Direction()
                return (float(n.X()), float(n.Y()), float(n.Z()))
            except Exception:
                return None

        def _edge_category(edge: Any, face: Any, normal: Tuple[float, float, float]) -> str:
            if edge_face_map is None:
                return 'other'
            idx = edge_face_map.FindIndex(edge)
            if idx <= 0:
                return 'other'
            pnx, pny, pnz = normal
            adj_list = edge_face_map.FindFromIndex(idx)
            it = TopTools_ListIteratorOfListOfShape(adj_list)
            while it.More():
                adj_face = topods.Face(it.Value())
                it.Next()
                if adj_face.IsSame(face):
                    continue
                try:
                    adaptor = BRepAdaptor_Surface(adj_face)
                    if adaptor.GetType() == GeomAbs_Cylinder:
                        ax_dir = adaptor.Cylinder().Axis().Direction()
                        alignment = abs(ax_dir.X() * pnx + ax_dir.Y() * pny + ax_dir.Z() * pnz)
                        return 'bend' if alignment < 0.5 else 'hole'
                except Exception:
                    pass
            return 'other'

        def _face_breakdown(face: Any, normal: Optional[Tuple[float, float, float]]) -> Tuple[float, float, float, float, float, int]:
            outer = 0.0
            holes = 0.0
            internal = 0.0
            max_hole_wire = 0.0
            max_internal_wire = 0.0
            internal_wire_count = 0
            we = TopExp_Explorer(face, TopAbs_WIRE)
            wire_idx = 0
            while we.More():
                wire = topods.Wire(we.Current())
                wire_len = 0.0
                wire_is_hole_like = True
                had_edge = False
                wire_face_ids: List[int] = []
                ee = TopExp_Explorer(wire, TopAbs_EDGE)
                while ee.More():
                    edge = topods.Edge(ee.Current())
                    category = _edge_category(edge, face, normal) if normal is not None else 'other'
                    if category == 'bend':
                        ee.Next()
                        continue
                    had_edge = True
                    wire_face_ids.extend(_side_wall_face_ids(edge, face))
                    try:
                        curve = BRepAdaptor_Curve(edge)
                        wire_len += GCPnts_AbscissaPoint.Length(curve, 1e-3)
                    except Exception:
                        pass
                    if category != 'hole':
                        wire_is_hole_like = False
                    ee.Next()
                if had_edge:
                    if wire_idx == 0:
                        outer += wire_len
                        cut_face_ids["outer_profile"].update(wire_face_ids)
                    elif wire_is_hole_like:
                        holes += wire_len
                        max_hole_wire = max(max_hole_wire, wire_len)
                        cut_face_ids["circular_holes"].update(wire_face_ids)
                    else:
                        internal += wire_len
                        max_internal_wire = max(max_internal_wire, wire_len)
                        internal_wire_count += 1
                        cut_face_ids["internal_profiles"].update(wire_face_ids)
                wire_idx += 1
                we.Next()
            return outer, holes, internal, max_hole_wire, max_internal_wire, internal_wire_count

        if not panels:
            if dominant_face is None:
                return {
                    "total_mm": 0.0, "outer_profile_mm": 0.0, "circular_holes_mm": 0.0,
                    "internal_profiles_mm": 0.0, "longest_continuous_cut_mm": 0.0,
                    "internal_profile_count": 0,
                }
            outer, holes, internal, max_hole, max_internal, internal_count = _face_breakdown(dominant_face, _face_normal(dominant_face))
            return {
                "total_mm": outer + holes + internal,
                "outer_profile_mm": outer, "circular_holes_mm": holes, "internal_profiles_mm": internal,
                "longest_continuous_cut_mm": max(outer, max_hole, max_internal),
                "internal_profile_count": internal_count,
                "face_ids_by_category": {k: sorted(v) for k, v in cut_face_ids.items()},
            }

        outer_total = 0.0
        holes_total = 0.0
        internal_total = 0.0
        max_hole_wire_overall = 0.0
        max_internal_wire_overall = 0.0
        internal_profile_count_total = 0
        for p in panels:
            o, h, i, mh, mi, internal_count = _face_breakdown(p["face"], p["normal"])
            outer_total += o
            holes_total += h
            internal_total += i
            max_hole_wire_overall = max(max_hole_wire_overall, mh)
            max_internal_wire_overall = max(max_internal_wire_overall, mi)
            internal_profile_count_total += internal_count

        if raw_cylinders_full and sheet_thickness > 0:
            max_bend_radius = max(sheet_thickness * 8, 20.0)
            plane_tol = max(0.5, sheet_thickness * 0.5)
            hole_candidates = [
                c for c in raw_cylinders_full
                if 0.3 <= c[0] <= 150.0
                and not self._is_bend_cylinder(c, sheet_thickness, max_bend_radius, dominant_normal)
                and self._is_full_circle_cylinder(c)
                and self._panel_alignment(c[5], c[6], c[7], panels) >= 0.5
            ]
            for c in self._cluster_coaxial_hole_entries(hole_candidates):
                radius, cx, cy, cz, ax, ay, az = c[0], c[2], c[3], c[4], c[5], c[6], c[7]
                on_a_panel = False
                for p in panels:
                    pnx, pny, pnz = p["normal"]
                    if abs(ax * pnx + ay * pny + az * pnz) < 0.5:
                        continue
                    dist = abs(cx * pnx + cy * pny + cz * pnz - p["plane_d"])
                    if dist <= plane_tol:
                        on_a_panel = True
                        break
                if not on_a_panel:
                    rim_len = 2 * math.pi * radius
                    holes_total += rim_len
                    max_hole_wire_overall = max(max_hole_wire_overall, rim_len)

        return {
            "total_mm": outer_total + holes_total + internal_total,
            "outer_profile_mm": outer_total,
            "circular_holes_mm": holes_total,
            "internal_profiles_mm": internal_total,
            "longest_continuous_cut_mm": max(outer_total, max_hole_wire_overall, max_internal_wire_overall),
            "internal_profile_count": internal_profile_count_total,
            "face_ids_by_category": {k: sorted(v) for k, v in cut_face_ids.items()},
        }

    def _compute_corner_angles(
        self,
        shape: Any,
        dominant_face: Any,
        panels: Optional[List[Dict[str, Any]]] = None,
        sheet_thickness: float = 0.0,
    ) -> Dict[str, int]:
        from OCC.Core.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Surface  # type: ignore
        from OCC.Core.BRepTools import BRepTools_WireExplorer  # type: ignore
        from OCC.Core.GCPnts import GCPnts_AbscissaPoint  # type: ignore
        from OCC.Core.TopExp import TopExp_Explorer, topexp  # type: ignore
        from OCC.Core.TopTools import TopTools_IndexedDataMapOfShapeListOfShape, TopTools_ListIteratorOfListOfShape  # type: ignore
        from OCC.Core.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_WIRE, TopAbs_REVERSED  # type: ignore
        from OCC.Core.TopoDS import topods  # type: ignore
        from OCC.Core.GeomAbs import GeomAbs_Cylinder, GeomAbs_Plane, GeomAbs_Line  # type: ignore
        from OCC.Core.gp import gp_Vec, gp_Pnt  # type: ignore

        short_edge_mm = max(6.0, sheet_thickness * 4.0)

        edge_face_map = None
        try:
            edge_face_map = TopTools_IndexedDataMapOfShapeListOfShape()
            topexp.MapShapesAndAncestors(shape, TopAbs_EDGE, TopAbs_FACE, edge_face_map)  # type: ignore
        except Exception:
            edge_face_map = None

        def _face_normal(face: Any) -> Optional[Tuple[float, float, float]]:
            try:
                adaptor = BRepAdaptor_Surface(face)
                if adaptor.GetType() != GeomAbs_Plane:
                    return None
                n = adaptor.Plane().Axis().Direction()
                return (float(n.X()), float(n.Y()), float(n.Z()))
            except Exception:
                return None

        def _is_bend_edge(edge: Any, face: Any, normal: Optional[Tuple[float, float, float]]) -> bool:
            if edge_face_map is None or normal is None:
                return False
            idx = edge_face_map.FindIndex(edge)
            if idx <= 0:
                return False
            pnx, pny, pnz = normal
            adj_list = edge_face_map.FindFromIndex(idx)
            it = TopTools_ListIteratorOfListOfShape(adj_list)
            while it.More():
                adj_face = topods.Face(it.Value())
                it.Next()
                if adj_face.IsSame(face):
                    continue
                try:
                    adaptor = BRepAdaptor_Surface(adj_face)
                    if adaptor.GetType() == GeomAbs_Cylinder:
                        ax_dir = adaptor.Cylinder().Axis().Direction()
                        alignment = abs(ax_dir.X() * pnx + ax_dir.Y() * pny + ax_dir.Z() * pnz)
                        return alignment < 0.5
                except Exception:
                    pass
            return False

        def _traversal_tangent(curve: Any, want_exit: bool, is_reversed: bool) -> Optional[Tuple[float, float, float]]:
            if want_exit:
                param = curve.FirstParameter() if is_reversed else curve.LastParameter()
            else:
                param = curve.LastParameter() if is_reversed else curve.FirstParameter()
            pnt = gp_Pnt()
            vec = gp_Vec()
            try:
                curve.D1(param, pnt, vec)
            except Exception:
                return None
            mag = vec.Magnitude()
            if mag < 1e-9:
                return None
            direction = (vec.X() / mag, vec.Y() / mag, vec.Z() / mag)
            return tuple(-c for c in direction) if is_reversed else direction  # type: ignore

        def _wire_corners(face: Any, normal: Optional[Tuple[float, float, float]]) -> Tuple[int, int]:
            sharp = 0
            acute = 0
            we = TopExp_Explorer(face, TopAbs_WIRE)
            while we.More():
                wire = topods.Wire(we.Current())
                ordered: List[Any] = []
                try:
                    wexp = BRepTools_WireExplorer(wire)
                    while wexp.More():
                        ordered.append(wexp.Current())
                        wexp.Next()
                except Exception:
                    ordered = []
                n = len(ordered)
                if n >= 2:
                    is_bend = [False] * n
                    is_short = [False] * n
                    for i, e in enumerate(ordered):
                        if _is_bend_edge(e, face, normal):
                            is_bend[i] = True
                            continue
                        try:
                            curve = BRepAdaptor_Curve(e)
                            if curve.GetType() == GeomAbs_Line:
                                continue
                            L = GCPnts_AbscissaPoint.Length(curve, 1e-3)
                            is_short[i] = L < short_edge_mm
                        except Exception:
                            pass
                    significant = [i for i in range(n) if not is_bend[i] and not is_short[i]]
                    for k, idx_a in enumerate(significant if len(significant) >= 2 else []):
                        idx_b = significant[(k + 1) % len(significant)]
                        j = (idx_a + 1) % n
                        straddles_bend = False
                        while j != idx_b:
                            if is_bend[j]:
                                straddles_bend = True
                                break
                            j = (j + 1) % n
                        if straddles_bend:
                            continue
                        e_a, e_b = ordered[idx_a], ordered[idx_b]
                        try:
                            a_reversed = e_a.Orientation() == TopAbs_REVERSED
                            b_reversed = e_b.Orientation() == TopAbs_REVERSED
                            t_in = _traversal_tangent(BRepAdaptor_Curve(e_a), True, a_reversed)
                            t_out = _traversal_tangent(BRepAdaptor_Curve(e_b), False, b_reversed)
                        except Exception:
                            continue
                        if t_in is None or t_out is None:
                            continue
                        dot = t_in[0] * t_out[0] + t_in[1] * t_out[1] + t_in[2] * t_out[2]
                        dot = max(-1.0, min(1.0, dot))
                        turn_deg = math.degrees(math.acos(dot))
                        if turn_deg > 60.0:
                            sharp += 1
                        if turn_deg > 150.0:
                            acute += 1
                we.Next()
            return sharp, acute

        if not panels:
            if dominant_face is None:
                return {"sharp_count": 0, "acute_count": 0}
            sharp, acute = _wire_corners(dominant_face, _face_normal(dominant_face))
            return {"sharp_count": sharp, "acute_count": acute}

        sharp_total = 0
        acute_total = 0
        for p in panels:
            s, a = _wire_corners(p["face"], p["normal"])
            sharp_total += s
            acute_total += a
        return {"sharp_count": sharp_total, "acute_count": acute_total}

    _RAPID_TRAVERSE_MM_PER_MIN = 60000.0

    def _estimate_rapid_traverse_sec(
        self,
        dominant_face: Any,
        holes: Dict[str, Any],
        slots: Dict[str, Any],
        bbox_minmax: Optional[Dict[str, float]],
    ) -> Optional[float]:
        if dominant_face is None or not bbox_minmax:
            return None

        from OCC.Core.BRepGProp import brepgprop  # type: ignore
        from OCC.Core.GProp import GProp_GProps  # type: ignore

        try:
            props = GProp_GProps()
            brepgprop.SurfaceProperties(dominant_face, props)
            com = props.CentreOfMass()
            outer_point = (float(com.X()), float(com.Y()), float(com.Z()))
        except Exception:
            return None

        points: List[Tuple[float, float, float]] = [outer_point]
        points.extend(holes.get("centroids", []))

        cx = (bbox_minmax['xmin'] + bbox_minmax['xmax']) / 2
        cy = (bbox_minmax['ymin'] + bbox_minmax['ymax']) / 2
        cz = (bbox_minmax['zmin'] + bbox_minmax['zmax']) / 2
        for occ in slots.get("occurrences", []):
            rel = occ.get("centroid")
            if rel and len(rel) == 3:
                points.append((rel[0] + cx, rel[1] + cy, rel[2] + cz))

        if len(points) < 2:
            return 0.0 if points else None

        remaining = points[1:]
        current = points[0]
        total_mm = 0.0
        while remaining:
            best_i, best_d = 0, None
            for i, p in enumerate(remaining):
                d = math.sqrt((p[0]-current[0])**2 + (p[1]-current[1])**2 + (p[2]-current[2])**2)
                if best_d is None or d < best_d:
                    best_i, best_d = i, d
            total_mm += best_d
            current = remaining.pop(best_i)

        return round((total_mm / self._RAPID_TRAVERSE_MM_PER_MIN) * 60.0, 2)

    def _compute_flat_pattern_area(self, shape: Any, dominant_face: Any) -> float:
        if dominant_face is None:
            return 0.0

        from OCC.Core.BRepGProp import brepgprop  # type: ignore
        from OCC.Core.GProp import GProp_GProps  # type: ignore

        props = GProp_GProps()
        brepgprop.SurfaceProperties(dominant_face, props)
        return round(props.Mass(), 1)

    def formed_sheet_plane_excess(
        self,
        shape: Any,
        dominant_face: Any,
        sheet_thickness: float,
        raw_cylinders_full: Optional[List[Tuple]] = None,
    ) -> Optional[Dict[str, int]]:
        from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
        from OCC.Core.GeomAbs import GeomAbs_Plane  # type: ignore

        if dominant_face is None or sheet_thickness <= 0:
            return None
        adaptor = BRepAdaptor_Surface(dominant_face)
        if adaptor.GetType() != GeomAbs_Plane:
            return None
        dn = adaptor.Plane().Axis().Direction()
        mag = math.sqrt(dn.X() ** 2 + dn.Y() ** 2 + dn.Z() ** 2) or 1.0
        dominant_normal = (dn.X() / mag, dn.Y() / mag, dn.Z() / mag)

        bend_count = len(self._collect_dedup_bends(shape, dominant_normal, sheet_thickness))
        if raw_cylinders_full:
            bend_count = max(
                bend_count,
                self._count_bends_from_full(raw_cylinders_full, sheet_thickness, dominant_normal)["count"],
            )
        if bend_count == 0:
            return None
        panels = self._identify_panels(shape, sheet_thickness)

        offset_tol = max(0.5, sheet_thickness * 0.5)
        planes: List[Tuple[float, float, float, float]] = []
        for panel in panels:
            nx, ny, nz = panel["normal"]
            d = panel["plane_d"]
            if not any(
                abs(abs(nx * a + ny * b + nz * c) - 1.0) < 1e-3 and abs(abs(d) - abs(dd)) < offset_tol
                for (a, b, c, dd) in planes
            ):
                planes.append((nx, ny, nz, d))

        return {
            "distinct_planes": len(planes),
            "bends": bend_count,
            "excess": len(planes) - (bend_count + 1),
        }

    def _identify_panels(
        self,
        shape: Any,
        sheet_thickness: float,
    ) -> List[Dict[str, Any]]:
        if sheet_thickness <= 0:
            return []

        from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
        from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
        from OCC.Core.TopAbs import TopAbs_FACE, TopAbs_FORWARD  # type: ignore
        from OCC.Core.GeomAbs import GeomAbs_Plane  # type: ignore
        from OCC.Core.TopoDS import topods  # type: ignore
        from OCC.Core.BRepGProp import brepgprop  # type: ignore
        from OCC.Core.GProp import GProp_GProps  # type: ignore
        from OCC.Core.Bnd import Bnd_Box  # type: ignore
        from OCC.Core.BRepBndLib import brepbndlib  # type: ignore

        box = Bnd_Box()
        brepbndlib.Add(shape, box)
        xmin, ymin, zmin, xmax, ymax, zmax = box.Get()
        max_dim = max(xmax - xmin, ymax - ymin, zmax - zmin, 1.0)
        min_flange_area = max(sheet_thickness * 20.0, (max_dim * 0.15) ** 2 * 0.5)

        planar: List[Tuple[float, float, float, float, float, Any, bool]] = []
        exp = TopExp_Explorer(shape, TopAbs_FACE)
        while exp.More():
            try:
                face = topods.Face(exp.Current())
                adaptor = BRepAdaptor_Surface(face)
                if adaptor.GetType() == GeomAbs_Plane:
                    plane = adaptor.Plane()
                    n = plane.Axis().Direction()
                    nx, ny, nz = float(n.X()), float(n.Y()), float(n.Z())
                    mag = math.sqrt(nx * nx + ny * ny + nz * nz)
                    if mag > 1e-9:
                        nx, ny, nz = nx / mag, ny / mag, nz / mag
                        is_forward = face.Orientation() == TopAbs_FORWARD
                        if not is_forward:
                            nx, ny, nz = -nx, -ny, -nz
                        loc = plane.Location()
                        plane_d = nx * float(loc.X()) + ny * float(loc.Y()) + nz * float(loc.Z())
                        props = GProp_GProps()
                        brepgprop.SurfaceProperties(face, props)
                        area = props.Mass()
                        if area >= min_flange_area:
                            planar.append((nx, ny, nz, plane_d, area, face, is_forward))
            except Exception:
                pass
            exp.Next()

        tol = max(0.15, sheet_thickness * 0.15)
        from OCC.Core.Bnd import Bnd_Box  # type: ignore
        from OCC.Core.BRepBndLib import brepbndlib  # type: ignore
        boxes = []
        for entry in planar:
            box = Bnd_Box()
            brepbndlib.Add(entry[5], box, True)
            boxes.append(box.Get())
        slack = sheet_thickness + tol

        def _overlap(a: int, b: int) -> float:
            ba, bb = boxes[a], boxes[b]
            vol = 1.0
            for k in range(3):
                span = min(ba[k + 3], bb[k + 3]) - max(ba[k], bb[k]) + slack
                if span <= 0:
                    return 0.0
                vol *= span
            return vol

        used = [False] * len(planar)
        panels: List[Dict[str, Any]] = []
        for i in range(len(planar)):
            if used[i]:
                continue
            ni, di = planar[i][:3], planar[i][3]
            best_j, best_overlap = -1, 0.0
            for j in range(i + 1, len(planar)):
                if used[j]:
                    continue
                nj, dj = planar[j][:3], planar[j][3]
                dot = ni[0] * nj[0] + ni[1] * nj[1] + ni[2] * nj[2]
                if dot > -0.92:
                    continue
                dist = abs(di + dj)
                if abs(dist - sheet_thickness) > tol:
                    continue
                overlap = _overlap(i, j)
                if overlap > best_overlap:
                    best_j, best_overlap = j, overlap
            for j in ([best_j] if best_j >= 0 else []):
                used[i] = True
                used[j] = True
                rep_idx = i if planar[i][6] else j
                rep_normal = planar[rep_idx][:3]
                panels.append({
                    "normal": rep_normal,
                    "plane_d": planar[rep_idx][3],
                    "face": planar[rep_idx][5],
                    "faces": [planar[i][5], planar[j][5]],
                    "area": planar[i][4],
                })
                break

        return panels

    def _collect_dedup_bends(
        self,
        shape: Any,
        dominant_normal: Tuple[float, float, float],
        sheet_thickness: float,
    ) -> List[Dict[str, Any]]:
        from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
        from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
        from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
        from OCC.Core.GeomAbs import GeomAbs_Cylinder  # type: ignore
        from OCC.Core.TopoDS import topods  # type: ignore

        dnx, dny, dnz = dominant_normal
        max_bend_radius = max(sheet_thickness * 8, 20.0)
        min_bend_line = max(2.0 * sheet_thickness, 3.0)
        candidates: List[Dict[str, Any]] = []

        edge_faces = _edge_face_map(shape)
        panel_faces = [f for p in self._identify_panels(shape, sheet_thickness) for f in p["faces"]]
        exp2 = TopExp_Explorer(shape, TopAbs_FACE)
        while exp2.More():
            try:
                face = topods.Face(exp2.Current())
                adaptor = BRepAdaptor_Surface(face)
                if adaptor.GetType() == GeomAbs_Cylinder:
                    cyl = adaptor.Cylinder()
                    radius = cyl.Radius()
                    axis = cyl.Axis()
                    d = axis.Direction()
                    fx, fy, fz = float(d.X()), float(d.Y()), float(d.Z())
                    fn = math.sqrt(fx * fx + fy * fy + fz * fz) or 1.0
                    fx, fy, fz = fx / fn, fy / fn, fz / fn
                    if not _cylinder_is_bend(face, (fx, fy, fz), edge_faces, panel_faces, (dnx, dny, dnz)):
                        exp2.Next()
                        continue
                    if not (0.1 <= radius <= max_bend_radius):
                        exp2.Next()
                        continue

                    axial_length = abs(adaptor.LastVParameter() - adaptor.FirstVParameter())
                    if axial_length < min_bend_line:
                        exp2.Next()
                        continue

                    angle_rad = abs(adaptor.LastUParameter() - adaptor.FirstUParameter())
                    if angle_rad <= 0.001 or angle_rad > math.pi:
                        exp2.Next()
                        continue

                    loc = axis.Location()
                    lx, ly, lz = float(loc.X()), float(loc.Y()), float(loc.Z())
                    if (fx, fy, fz) < (0.0, 0.0, 0.0):
                        fx, fy, fz = -fx, -fy, -fz
                    along = lx * fx + ly * fy + lz * fz
                    px, py, pz = lx - along * fx, ly - along * fy, lz - along * fz

                    candidates.append({
                        "radius": radius,
                        "angle_rad": angle_rad,
                        "axial_length": axial_length,
                        "dir": (fx, fy, fz),
                        "axis_point": (px, py, pz),
                        "face": face,
                    })
            except Exception:
                pass
            exp2.Next()

        axis_tol = max(0.1, sheet_thickness * 0.1)
        used_bend = [False] * len(candidates)
        bends: List[Dict[str, Any]] = []
        for i in range(len(candidates)):
            if used_bend[i]:
                continue
            ci = candidates[i]
            partner_j = -1
            for j in range(i + 1, len(candidates)):
                if used_bend[j]:
                    continue
                cj = candidates[j]
                ddir = sum(a * b for a, b in zip(ci["dir"], cj["dir"]))
                if ddir < 0.99:
                    continue
                dperp = math.sqrt(sum((a - b) ** 2 for a, b in zip(ci["axis_point"], cj["axis_point"])))
                if dperp > axis_tol:
                    continue
                if abs(abs(ci["radius"] - cj["radius"]) - sheet_thickness) > axis_tol:
                    continue
                partner_j = j
                break

            if partner_j >= 0:
                used_bend[i] = True
                used_bend[partner_j] = True
                inner = ci if ci["radius"] < candidates[partner_j]["radius"] else candidates[partner_j]
                bend_faces = [ci["face"], candidates[partner_j]["face"]]
            else:
                used_bend[i] = True
                inner = ci
                bend_faces = [ci["face"]]

            radius = inner["radius"]
            measured = sheet_thickness > 0
            bends.append({
                "dir": inner["dir"],
                "axis_point": inner["axis_point"],
                "radius": radius,
                "angle_rad": inner["angle_rad"],
                "axial_length": inner["axial_length"],
                "allowance_mm": bend_allowance_mm(inner["angle_rad"], radius, sheet_thickness) if measured else None,
                "k_factor": k_factor(radius, sheet_thickness) if measured else None,
                "k_factor_source": DIN_6935,
                "thickness_mm": sheet_thickness,
                "faces": bend_faces,
                "neighbor_faces": _edge_neighbor_faces(edge_faces, bend_faces),
            })

        return bends

    def _compute_true_flat_pattern_area(
        self,
        shape: Any,
        dominant_face: Any,
        sheet_thickness: float,
    ) -> Dict[str, Any]:
        none_result = {"area_mm2": 0.0, "method": "none", "bends_used": 0, "bends_total": 0, "panel_count": 0}
        if dominant_face is None or sheet_thickness <= 0:
            return none_result

        from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
        from OCC.Core.GeomAbs import GeomAbs_Plane  # type: ignore

        dom_adaptor = BRepAdaptor_Surface(dominant_face)
        if dom_adaptor.GetType() != GeomAbs_Plane:
            return none_result
        dn = dom_adaptor.Plane().Axis().Direction()
        dnx, dny, dnz = float(dn.X()), float(dn.Y()), float(dn.Z())
        dmag = math.sqrt(dnx * dnx + dny * dny + dnz * dnz) or 1.0
        dominant_normal = (dnx / dmag, dny / dmag, dnz / dmag)

        panels = self._identify_panels(shape, sheet_thickness)
        panel_count = len(panels)
        panel_area_total = sum(p["area"] for p in panels)

        if panel_count == 0:
            return none_result

        bends = self._collect_dedup_bends(shape, dominant_normal, sheet_thickness)
        bend_area_total = sum(b["allowance_mm"] * b["axial_length"] for b in bends)
        total_area = panel_area_total + bend_area_total

        return {
            "area_mm2": round(total_area, 1),
            "method": "true_unfold",
            "bends_used": len(bends),
            "bends_total": len(bends),
            "panel_count": panel_count,
        }

    def _compute_flat_pattern_layout(
        self,
        dominant_face: Any,
        panels: Optional[List[Dict[str, Any]]],
        bends: List[Dict[str, Any]],
    ) -> Optional[Dict[str, float]]:
        if not panels or dominant_face is None:
            return None
        from OCC.Core.Bnd import Bnd_Box  # type: ignore
        from OCC.Core.BRepBndLib import brepbndlib  # type: ignore

        def _bbox_corners(face: Any) -> List[Tuple[float, float, float]]:
            fbox = Bnd_Box()
            brepbndlib.Add(face, fbox)
            xmin, ymin, zmin, xmax, ymax, zmax = fbox.Get()
            return [
                (xmin, ymin, zmin), (xmax, ymin, zmin), (xmin, ymax, zmin), (xmin, ymin, zmax),
                (xmax, ymax, zmin), (xmax, ymin, zmax), (xmin, ymax, zmax), (xmax, ymax, zmax),
            ]

        def _dot(a: Tuple[float, ...], b: Tuple[float, ...]) -> float:
            return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

        def _sub(a: Tuple[float, float, float], b: Tuple[float, float, float]) -> Tuple[float, float, float]:
            return (a[0] - b[0], a[1] - b[1], a[2] - b[2])

        def _cross(a: Tuple[float, float, float], b: Tuple[float, float, float]) -> Tuple[float, float, float]:
            return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])

        def _norm(a: Tuple[float, float, float]) -> Tuple[float, float, float]:
            m = math.sqrt(_dot(a, a)) or 1.0
            return (a[0] / m, a[1] / m, a[2] / m)

        n = len(panels)
        root_idx = 0
        for i, p in enumerate(panels):
            if p["face"].IsSame(dominant_face):
                root_idx = i
                break

        adjacency = _bend_panel_adjacency(panels, bends)

        frame_origin_3d: List[Optional[Tuple[float, float, float]]] = [None] * n
        frame_u3d: List[Optional[Tuple[float, float, float]]] = [None] * n
        frame_v3d: List[Optional[Tuple[float, float, float]]] = [None] * n
        frame_origin_2d: List[Optional[Tuple[float, float]]] = [None] * n
        frame_u_img: List[Optional[Tuple[float, float]]] = [None] * n
        frame_v_img: List[Optional[Tuple[float, float]]] = [None] * n
        visited = [False] * n

        root_normal = panels[root_idx]["normal"]
        ref = (1.0, 0.0, 0.0) if abs(root_normal[0]) < 0.9 else (0.0, 1.0, 0.0)
        u0 = _norm(_sub(ref, tuple(c * _dot(ref, root_normal) for c in root_normal)))
        v0 = _norm(_cross(root_normal, u0))
        frame_origin_3d[root_idx] = _bbox_corners(panels[root_idx]["face"])[0]
        frame_u3d[root_idx] = u0
        frame_v3d[root_idx] = v0
        frame_origin_2d[root_idx] = (0.0, 0.0)
        frame_u_img[root_idx] = (1.0, 0.0)
        frame_v_img[root_idx] = (0.0, 1.0)
        visited[root_idx] = True

        def _to_2d(idx: int, point: Tuple[float, float, float]) -> Tuple[float, float]:
            rel = _sub(point, frame_origin_3d[idx])
            lu, lv = _dot(rel, frame_u3d[idx]), _dot(rel, frame_v3d[idx])
            ox, oy = frame_origin_2d[idx]
            uix, uiy = frame_u_img[idx]
            vix, viy = frame_v_img[idx]
            return (ox + lu * uix + lv * vix, oy + lu * uiy + lv * viy)

        def _dir_to_2d(idx: int, direction_3d: Tuple[float, float, float]) -> Tuple[float, float]:
            lu, lv = _dot(direction_3d, frame_u3d[idx]), _dot(direction_3d, frame_v3d[idx])
            uix, uiy = frame_u_img[idx]
            vix, viy = frame_v_img[idx]
            return (lu * uix + lv * vix, lu * uiy + lv * viy)

        queue = [root_idx]
        while queue:
            cur = queue.pop(0)
            for (nbr, bend) in adjacency[cur]:
                if visited[nbr]:
                    continue
                u_dir = _norm(bend["dir"])
                child_normal = panels[nbr]["normal"]
                v_dir = _cross(child_normal, u_dir)
                vmag = math.sqrt(_dot(v_dir, v_dir))
                if vmag < 1e-6:
                    continue
                v_dir = (v_dir[0] / vmag, v_dir[1] / vmag, v_dir[2] / vmag)

                child_center = tuple(sum(c[k] for c in _bbox_corners(panels[nbr]["face"])) / 8.0 for k in range(3))
                if _dot(_sub(child_center, bend["axis_point"]), v_dir) < 0:
                    v_dir = (-v_dir[0], -v_dir[1], -v_dir[2])

                fold_2d = _to_2d(cur, bend["axis_point"])

                fdx, fdy = _dir_to_2d(cur, u_dir)
                fdmag = math.sqrt(fdx * fdx + fdy * fdy) or 1.0
                fdx, fdy = fdx / fdmag, fdy / fdmag
                px2, py2 = -fdy, fdx

                parent_center = tuple(sum(c[k] for c in _bbox_corners(panels[cur]["face"])) / 8.0 for k in range(3))
                pcx, pcy = _to_2d(cur, parent_center)
                if (pcx - fold_2d[0]) * px2 + (pcy - fold_2d[1]) * py2 > 0:
                    px2, py2 = -px2, -py2

                frame_origin_3d[nbr] = bend["axis_point"]
                frame_u3d[nbr] = u_dir
                frame_v3d[nbr] = v_dir
                frame_u_img[nbr] = (fdx, fdy)
                frame_v_img[nbr] = (px2, py2)
                frame_origin_2d[nbr] = (
                    fold_2d[0] + px2 * bend["allowance_mm"],
                    fold_2d[1] + py2 * bend["allowance_mm"],
                )
                visited[nbr] = True
                queue.append(nbr)

        if not all(visited):
            return None

        xs: List[float] = []
        ys: List[float] = []
        for i, p in enumerate(panels):
            for corner in _bbox_corners(p["face"]):
                x2, y2 = _to_2d(i, corner)
                xs.append(x2)
                ys.append(y2)

        if not xs:
            return None
        length_mm = max(xs) - min(xs)
        width_mm = max(ys) - min(ys)
        if length_mm <= 0 or width_mm <= 0:
            return None
        return {"length_mm": length_mm, "width_mm": width_mm}

    def _compute_flat_pattern_outline(
        self,
        dominant_face: Any,
        panels: Optional[List[Dict[str, Any]]],
        bends: List[Dict[str, Any]],
        hole_centroids_mm: Optional[List[Tuple[float, float, float, float]]] = None,
        expected_area_mm2: float = 0.0,
    ) -> Optional[Dict[str, Any]]:
        if not panels or dominant_face is None:
            logger.warning(
                f"[SheetMetal] flat_pattern_outline skipped: "
                f"{'no panels' if not panels else 'no dominant_face'} resolved for this part"
            )
            return None
        try:
            from shapely.geometry import Polygon as ShapelyPolygon  # type: ignore
            from shapely.ops import unary_union  # type: ignore
        except ImportError:
            logger.warning("[SheetMetal] shapely not installed -- cannot build flat-pattern outline polygon")
            return None

        from OCC.Core.BRepTools import breptools, BRepTools_WireExplorer  # type: ignore
        from OCC.Core.BRep import BRep_Tool  # type: ignore
        from OCC.Core.BRepAdaptor import BRepAdaptor_Curve  # type: ignore
        from OCC.Core.GCPnts import GCPnts_UniformDeflection  # type: ignore
        from OCC.Core.Bnd import Bnd_Box  # type: ignore
        from OCC.Core.BRepBndLib import brepbndlib  # type: ignore
        from OCC.Core.TopAbs import TopAbs_REVERSED, TopAbs_WIRE  # type: ignore
        from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
        from OCC.Core.TopoDS import topods  # type: ignore

        def _dot(a: Tuple[float, ...], b: Tuple[float, ...]) -> float:
            return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

        def _sub(a: Tuple[float, float, float], b: Tuple[float, float, float]) -> Tuple[float, float, float]:
            return (a[0] - b[0], a[1] - b[1], a[2] - b[2])

        def _cross(a: Tuple[float, float, float], b: Tuple[float, float, float]) -> Tuple[float, float, float]:
            return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])

        def _norm(a: Tuple[float, float, float]) -> Tuple[float, float, float]:
            m = math.sqrt(_dot(a, a)) or 1.0
            return (a[0] / m, a[1] / m, a[2] / m)

        def _bbox_of(face: Any) -> Tuple[float, float, float, float, float, float]:
            fbox = Bnd_Box()
            brepbndlib.Add(face, fbox)
            return fbox.Get()

        def _bbox_corner0(face: Any) -> Tuple[float, float, float]:
            xmin, ymin, zmin, _xmax, _ymax, _zmax = _bbox_of(face)
            return (xmin, ymin, zmin)

        def _bbox_center(face: Any) -> Tuple[float, float, float]:
            xmin, ymin, zmin, xmax, ymax, zmax = _bbox_of(face)
            return ((xmin + xmax) / 2.0, (ymin + ymax) / 2.0, (zmin + zmax) / 2.0)

        def _bbox_corners(face: Any) -> List[Tuple[float, float, float]]:
            xmin, ymin, zmin, xmax, ymax, zmax = _bbox_of(face)
            return [
                (xmin, ymin, zmin), (xmax, ymin, zmin), (xmin, ymax, zmin), (xmin, ymin, zmax),
                (xmax, ymax, zmin), (xmax, ymin, zmax), (xmin, ymax, zmax), (xmax, ymax, zmax),
            ]

        n = len(panels)
        root_idx = 0
        for i, p in enumerate(panels):
            if p["face"].IsSame(dominant_face):
                root_idx = i
                break

        adjacency = _bend_panel_adjacency(panels, bends)

        frame_origin_3d: List[Optional[Tuple[float, float, float]]] = [None] * n
        frame_u3d: List[Optional[Tuple[float, float, float]]] = [None] * n
        frame_v3d: List[Optional[Tuple[float, float, float]]] = [None] * n
        frame_origin_2d: List[Optional[Tuple[float, float]]] = [None] * n
        frame_u_img: List[Optional[Tuple[float, float]]] = [None] * n
        frame_v_img: List[Optional[Tuple[float, float]]] = [None] * n
        visited = [False] * n

        root_normal = panels[root_idx]["normal"]
        ref = (1.0, 0.0, 0.0) if abs(root_normal[0]) < 0.9 else (0.0, 1.0, 0.0)
        u0 = _norm(_sub(ref, tuple(c * _dot(ref, root_normal) for c in root_normal)))
        v0 = _norm(_cross(root_normal, u0))
        frame_origin_3d[root_idx] = _bbox_corner0(panels[root_idx]["face"])
        frame_u3d[root_idx] = u0
        frame_v3d[root_idx] = v0
        frame_origin_2d[root_idx] = (0.0, 0.0)
        frame_u_img[root_idx] = (1.0, 0.0)
        frame_v_img[root_idx] = (0.0, 1.0)
        visited[root_idx] = True

        def _to_2d(idx: int, point: Tuple[float, float, float]) -> Tuple[float, float]:
            rel = _sub(point, frame_origin_3d[idx])
            lu, lv = _dot(rel, frame_u3d[idx]), _dot(rel, frame_v3d[idx])
            ox, oy = frame_origin_2d[idx]
            uix, uiy = frame_u_img[idx]
            vix, viy = frame_v_img[idx]
            return (ox + lu * uix + lv * vix, oy + lu * uiy + lv * viy)

        def _dir_to_2d(idx: int, direction_3d: Tuple[float, float, float]) -> Tuple[float, float]:
            lu, lv = _dot(direction_3d, frame_u3d[idx]), _dot(direction_3d, frame_v3d[idx])
            uix, uiy = frame_u_img[idx]
            vix, viy = frame_v_img[idx]
            return (lu * uix + lv * vix, lu * uiy + lv * viy)

        bridge_polygons: List[Any] = []

        queue = [root_idx]
        while queue:
            cur = queue.pop(0)
            for (nbr, bend) in adjacency[cur]:
                if visited[nbr]:
                    continue
                u_dir = _norm(bend["dir"])
                child_normal = panels[nbr]["normal"]
                v_dir = _cross(child_normal, u_dir)
                vmag = math.sqrt(_dot(v_dir, v_dir))
                if vmag < 1e-6:
                    continue
                v_dir = (v_dir[0] / vmag, v_dir[1] / vmag, v_dir[2] / vmag)

                child_center = _bbox_center(panels[nbr]["face"])
                if _dot(_sub(child_center, bend["axis_point"]), v_dir) < 0:
                    v_dir = (-v_dir[0], -v_dir[1], -v_dir[2])

                fold_2d = _to_2d(cur, bend["axis_point"])
                fdx, fdy = _dir_to_2d(cur, u_dir)
                fdmag = math.sqrt(fdx * fdx + fdy * fdy) or 1.0
                fdx, fdy = fdx / fdmag, fdy / fdmag
                px2, py2 = -fdy, fdx

                parent_center = _bbox_center(panels[cur]["face"])
                pcx, pcy = _to_2d(cur, parent_center)
                if (pcx - fold_2d[0]) * px2 + (pcy - fold_2d[1]) * py2 > 0:
                    px2, py2 = -px2, -py2

                frame_origin_3d[nbr] = bend["axis_point"]
                frame_u3d[nbr] = u_dir
                frame_v3d[nbr] = v_dir
                frame_u_img[nbr] = (fdx, fdy)
                frame_v_img[nbr] = (px2, py2)
                frame_origin_2d[nbr] = (
                    fold_2d[0] + px2 * bend["allowance_mm"],
                    fold_2d[1] + py2 * bend["allowance_mm"],
                )

                parent_corners_2d = [_to_2d(cur, c) for c in _bbox_corners(panels[cur]["face"])]
                along_vals = [((x - fold_2d[0]) * fdx + (y - fold_2d[1]) * fdy) for (x, y) in parent_corners_2d]
                t_min, t_max = min(along_vals), max(along_vals)
                c1 = (fold_2d[0] + fdx * t_min, fold_2d[1] + fdy * t_min)
                c2 = (fold_2d[0] + fdx * t_max, fold_2d[1] + fdy * t_max)
                nbr_origin_2d = frame_origin_2d[nbr]
                c3 = (nbr_origin_2d[0] + fdx * t_max, nbr_origin_2d[1] + fdy * t_max)
                c4 = (nbr_origin_2d[0] + fdx * t_min, nbr_origin_2d[1] + fdy * t_min)
                try:
                    bridge = ShapelyPolygon([c1, c2, c3, c4]).buffer(0)
                    if not bridge.is_empty:
                        bridge_polygons.append(bridge)
                except Exception as e:
                    logger.warning(f"[SheetMetal] flat_pattern_outline bend bridge strip failed: {e}")

                visited[nbr] = True
                queue.append(nbr)

        if not all(visited):
            unvisited = [i for i, v in enumerate(visited) if not v]
            logger.warning(
                f"[SheetMetal] flat_pattern_outline declined: bend/panel graph did not fully connect "
                f"({len(unvisited)} of {n} panel(s) unreachable from the dominant panel via bend adjacency) "
                "-- decline rather than guess"
            )
            return None

        def _wire_to_2d_points(wire: Any, panel_idx: int) -> List[Tuple[float, float]]:
            pts: List[Tuple[float, float]] = []
            wexp = BRepTools_WireExplorer(wire)
            while wexp.More():
                edge = wexp.Current()
                curve_h, u0e, u1e = BRep_Tool.Curve(edge)
                if curve_h is not None:
                    adaptor_curve = BRepAdaptor_Curve(edge)
                    sampler = GCPnts_UniformDeflection(adaptor_curve, 0.1, u0e, u1e)
                    if sampler.IsDone() and sampler.NbPoints() >= 2:
                        edge_pts = [
                            _to_2d(panel_idx, (sampler.Value(k).X(), sampler.Value(k).Y(), sampler.Value(k).Z()))
                            for k in range(1, sampler.NbPoints() + 1)
                        ]
                        if edge.Orientation() == TopAbs_REVERSED:
                            edge_pts.reverse()
                        pts.extend(edge_pts)
                wexp.Next()
            return pts

        panel_polygons = list(bridge_polygons)
        inner_cutout_polygons: List[Any] = []
        for i, p in enumerate(panels):
            try:
                outer_wire = breptools.OuterWire(p["face"])
                pts_2d = _wire_to_2d_points(outer_wire, i)
                if len(pts_2d) >= 3:
                    poly = ShapelyPolygon(pts_2d).buffer(0)
                    if not poly.is_empty:
                        panel_polygons.append(poly)

                wexp_face = TopExp_Explorer(p["face"], TopAbs_WIRE)
                while wexp_face.More():
                    wire = topods.Wire(wexp_face.Current())
                    if not wire.IsSame(outer_wire):
                        try:
                            inner_pts = _wire_to_2d_points(wire, i)
                            if len(inner_pts) >= 3:
                                inner_poly = ShapelyPolygon(inner_pts).buffer(0)
                                if not inner_poly.is_empty:
                                    inner_cutout_polygons.append(inner_poly)
                        except Exception as e:
                            logger.warning(f"[SheetMetal] panel {i} inner-wire (cutout) walk failed: {e}")
                    wexp_face.Next()
            except Exception as e:
                logger.warning(f"[SheetMetal] panel {i} outline wire-walk failed: {e}")

        if not panel_polygons:
            logger.warning(
                f"[SheetMetal] flat_pattern_outline declined: wire-walk produced zero usable panel "
                f"polygons out of {n} panel(s) (each panel's outer-wire walk failed or yielded <3 points -- "
                "see preceding per-panel warnings above)"
            )
            return None

        SEAM_WELD_MM = 0.05
        merged = unary_union([poly.buffer(SEAM_WELD_MM, join_style=2) for poly in panel_polygons]).buffer(-SEAM_WELD_MM, join_style=2)
        if merged.is_empty:
            logger.warning("[SheetMetal] flat_pattern_outline declined: unary_union of panel polygons is empty")
            return None
        merged_total_area = merged.area
        if merged.geom_type == "MultiPolygon":
            largest = max(merged.geoms, key=lambda g: g.area)
            if merged_total_area > 0 and largest.area / merged_total_area < 0.9:
                logger.warning(
                    "[SheetMetal] flat_pattern_outline fragmented into multiple "
                    f"disconnected pieces with no clear majority (largest={largest.area:.1f}mm² "
                    f"of {merged_total_area:.1f}mm² total) -- declining as untrusted"
                )
                return None
            merged = largest
        if merged.geom_type != "Polygon" or merged.exterior is None:
            logger.warning(
                f"[SheetMetal] flat_pattern_outline declined: merged result is a "
                f"{merged.geom_type} with no exterior ring, not a simple Polygon"
            )
            return None

        if not merged.is_valid:
            logger.warning("[SheetMetal] flat_pattern_outline is not a valid simple polygon after repair -- declining as untrusted")
            return None

        holes_mm: List[Dict[str, float]] = []
        holes_unplaced = 0
        for h in (hole_centroids_mm or []):
            cx, cy, cz, diameter_mm = h[0], h[1], h[2], h[3]
            best_idx, best_dist = None, float("inf")
            for i, p in enumerate(panels):
                nx, ny, nz = p["normal"]
                dist = abs(cx * nx + cy * ny + cz * nz - p["plane_d"])
                if dist < best_dist:
                    best_dist, best_idx = dist, i
            if best_idx is None or best_dist > max(2.0, diameter_mm / 2.0):
                holes_unplaced += 1
                continue
            hx, hy = _to_2d(best_idx, (cx, cy, cz))
            holes_mm.append({"cx_mm": round(hx, 3), "cy_mm": round(hy, 3), "diameter_mm": round(diameter_mm, 3)})

        if expected_area_mm2 > 0:
            cutouts_union = unary_union(inner_cutout_polygons) if inner_cutout_polygons else None
            net_shape = merged.difference(cutouts_union) if cutouts_union is not None else merged
            outline_net_area_mm2 = net_shape.area
            total_cutout_area_mm2 = merged.area - outline_net_area_mm2
            relative_diff = abs(outline_net_area_mm2 - expected_area_mm2) / expected_area_mm2
            if relative_diff > 0.10:
                logger.warning(
                    f"[SheetMetal] flat_pattern_outline net area {outline_net_area_mm2:.1f}mm² "
                    f"(gross {merged.area:.1f}mm² minus {total_cutout_area_mm2:.1f}mm² of real cutouts) disagrees "
                    f"with independently-computed flat-pattern area {expected_area_mm2:.1f}mm² by "
                    f"{relative_diff * 100:.1f}% -- declining outline as untrusted rather than "
                    "returning a shape that doesn't match the part's own known area"
                )
                return None

        outline_points_mm = [[round(x, 3), round(y, 3)] for x, y in merged.exterior.coords]
        minx, miny, maxx, maxy = merged.bounds
        logger.info(
            f"[SheetMetal] flat_pattern_outline succeeded: {len(outline_points_mm)} points, "
            f"{len(holes_mm)} holes, bounds {maxx - minx:.1f}x{maxy - miny:.1f}mm, area {merged.area:.1f}mm²"
        )
        if holes_unplaced:
            logger.warning(f"[SheetMetal] flat_pattern_outline: {holes_unplaced} hole(s) sit on panels outside this layout and are not in holes_mm")
        return {"outline_points_mm": outline_points_mm, "holes_mm": holes_mm, "holes_unplaced": holes_unplaced}

    def _detect_slots_v2(
        self,
        shape: Any,
        dominant_face: Any,
        face_id_map: Dict[int, int],
        bbox_minmax: Optional[Dict[str, float]] = None,
    ) -> Dict[str, Any]:
        if dominant_face is None:
            return {"count": 0, "occurrences": []}

        from OCC.Core.TopExp import TopExp_Explorer, topexp  # type: ignore
        from OCC.Core.TopAbs import TopAbs_WIRE, TopAbs_EDGE  # type: ignore
        from OCC.Core.TopTools import TopTools_IndexedDataMapOfShapeListOfShape, TopTools_ListIteratorOfListOfShape  # type: ignore
        from OCC.Core.BRepBndLib import brepbndlib  # type: ignore
        from OCC.Core.Bnd import Bnd_Box  # type: ignore
        from OCC.Core.TopoDS import topods  # type: ignore
        cx = cy = cz = 0.0
        if bbox_minmax:
            cx = (bbox_minmax['xmin'] + bbox_minmax['xmax']) / 2
            cy = (bbox_minmax['ymin'] + bbox_minmax['ymax']) / 2
            cz = (bbox_minmax['zmin'] + bbox_minmax['zmax']) / 2

        try:
            edge_face_map = TopTools_IndexedDataMapOfShapeListOfShape()
            topexp.MapShapesAndAncestors(shape, TopAbs_EDGE, edge_face_map)  # type: ignore
            has_edge_map = True
        except Exception:
            has_edge_map = False
            edge_face_map = None

        occurrences = []
        slot_count = 0
        first_wire = True
        wire_exp = TopExp_Explorer(dominant_face, TopAbs_WIRE)

        while wire_exp.More():
            wire = wire_exp.Current()
            if first_wire:
                first_wire = False
                wire_exp.Next()
                continue
            try:
                bb = Bnd_Box()
                brepbndlib.Add(wire, bb)
                xmin, ymin, zmin, xmax, ymax, zmax = bb.Get()
                dx, dy, dz = xmax - xmin, ymax - ymin, zmax - zmin
                extents = sorted([e for e in [dx, dy, dz] if e > 0.01])

                if len(extents) >= 2 and extents[-1] / extents[-2] > 2.5:
                    slot_face_ids: List[int] = []
                    if has_edge_map and edge_face_map is not None and face_id_map:
                        try:
                            edge_exp = TopExp_Explorer(wire, TopAbs_EDGE)
                            while edge_exp.More():
                                edge = topods.Edge(edge_exp.Current())
                                idx = edge_face_map.FindIndex(edge)
                                if idx > 0:
                                    adj_list = edge_face_map.FindFromIndex(idx)
                                    it = TopTools_ListIteratorOfListOfShape(adj_list)
                                    while it.More():
                                        adj_face = topods.Face(it.Value())
                                        it.Next()
                                        if not adj_face.IsSame(dominant_face):
                                            fh = hash(adj_face)
                                            fid = face_id_map.get(fh)
                                            if fid is not None and fid not in slot_face_ids:
                                                slot_face_ids.append(fid)
                                edge_exp.Next()
                        except Exception:
                            slot_face_ids = []

                    occurrences.append({
                        'centroid': [
                            round((xmin + xmax) / 2 - cx, 2),
                            round((ymin + ymax) / 2 - cy, 2),
                            round((zmin + zmax) / 2 - cz, 2),
                        ],
                        'face_ids': slot_face_ids,
                    })
                    slot_count += 1
            except Exception:
                pass
            wire_exp.Next()

        return {"count": slot_count, "occurrences": occurrences}

    def _count_slots(self, shape: Any, dominant_face: Any) -> Dict[str, Any]:
        if dominant_face is None:
            return {"count": 0}

        from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
        from OCC.Core.TopAbs import TopAbs_WIRE  # type: ignore
        from OCC.Core.BRepBndLib import brepbndlib  # type: ignore
        from OCC.Core.Bnd import Bnd_Box  # type: ignore

        slot_count = 0
        first_wire = True
        wire_explorer = TopExp_Explorer(dominant_face, TopAbs_WIRE)
        while wire_explorer.More():
            if first_wire:
                first_wire = False
                wire_explorer.Next()
                continue
            try:
                bb = Bnd_Box()
                brepbndlib.Add(wire_explorer.Current(), bb)
                xmin, ymin, zmin, xmax, ymax, zmax = bb.Get()
                dx = xmax - xmin
                dy = ymax - ymin
                if min(dx, dy) > 0:
                    ratio = max(dx, dy) / min(dx, dy)
                    if ratio > 2.5:
                        slot_count += 1
            except Exception:
                pass
            wire_explorer.Next()

        return {"count": slot_count}

    def _validate_sheet_geometry(
        self,
        thickness: float,
        flat_area: float,
        cut_length: float,
        bbox_dims: List[float],
    ) -> Dict[str, Any]:
        sorted_dims = sorted(bbox_dims, reverse=True)
        max_dim = sorted_dims[0]
        xy_dims = sorted_dims[:2]
        outer_perimeter = 2.0 * (xy_dims[0] + xy_dims[1])

        warnings_emitted: List[str] = []

        if thickness > min(xy_dims) * 0.20:
            msg = (
                f"thickness {thickness:.1f}mm > 20% of min-XY {min(xy_dims):.0f}mm"
                f" — likely bbox artifact, not material gauge"
            )
            logger.warning(f"[SheetMetal] {msg}")
            warnings_emitted.append(msg)

        if thickness < 0.3:
            msg = f"thickness {thickness:.1f}mm below 0.3mm physical minimum"
            logger.warning(f"[SheetMetal] {msg}")
            warnings_emitted.append(msg)

        if max_dim > 100 and flat_area < 5_000:
            msg = (
                f"flat_area {flat_area:.0f}mm² implausibly small for"
                f" {max_dim:.0f}mm part — dominant face may be wrong"
            )
            logger.warning(f"[SheetMetal] {msg}")
            warnings_emitted.append(msg)

        if cut_length > 0 and cut_length < outer_perimeter * 0.5:
            msg = (
                f"cut_length {cut_length:.0f}mm < 50% of outer perimeter"
                f" {outer_perimeter:.0f}mm — dominant face edges may be incomplete"
            )
            logger.warning(f"[SheetMetal] {msg}")
            warnings_emitted.append(msg)

        return {
            "outer_perimeter_estimate_mm": round(outer_perimeter, 1),
            "bbox_dims_sorted_mm": [round(d, 2) for d in sorted_dims],
            "validation_warnings": warnings_emitted,
        }


def _edge_face_map(shape: Any) -> Any:
    from OCC.Core.TopExp import topexp  # type: ignore
    from OCC.Core.TopAbs import TopAbs_EDGE, TopAbs_FACE  # type: ignore
    from OCC.Core.TopTools import TopTools_IndexedDataMapOfShapeListOfShape  # type: ignore

    edge_faces = TopTools_IndexedDataMapOfShapeListOfShape()
    topexp.MapShapesAndAncestors(shape, TopAbs_EDGE, TopAbs_FACE, edge_faces)
    return edge_faces


def _edge_neighbor_faces(edge_faces: Any, faces: List[Any]) -> List[Any]:
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopAbs import TopAbs_EDGE  # type: ignore
    from OCC.Core.TopTools import TopTools_ListIteratorOfListOfShape  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore

    out: List[Any] = []
    for face in faces:
        exp = TopExp_Explorer(face, TopAbs_EDGE)
        while exp.More():
            edge = exp.Current()
            if edge_faces.Contains(edge):
                it = TopTools_ListIteratorOfListOfShape(edge_faces.FindFromKey(edge))
                while it.More():
                    other = it.Value()
                    if not any(other.IsSame(f) for f in faces) and not any(other.IsSame(o) for o in out):
                        out.append(topods.Face(other))
                    it.Next()
            exp.Next()
    return out


def _bend_panel_adjacency(panels: List[Dict[str, Any]], bends: List[Dict[str, Any]]) -> List[List[Tuple[int, Dict[str, Any]]]]:
    n = len(panels)
    adjacency: List[List[Tuple[int, Dict[str, Any]]]] = [[] for _ in range(n)]
    for bend in bends:
        joined: List[int] = []
        for nbr in bend.get("neighbor_faces") or []:
            for i, p in enumerate(panels):
                if i not in joined and any(nbr.IsSame(f) for f in (p.get("faces") or [p["face"]])):
                    joined.append(i)
        if len(joined) != 2:
            ax = bend["axis_point"]
            thickness = bend.get("thickness_mm") or 0.0
            tol = bend["radius"] + thickness + max(0.5, 0.1 * (bend["radius"] + thickness))
            dists = sorted(
                (abs(ax[0] * p["normal"][0] + ax[1] * p["normal"][1] + ax[2] * p["normal"][2] - p["plane_d"]), i)
                for i, p in enumerate(panels)
            )
            if len(dists) < 2 or dists[1][0] > tol:
                continue
            joined = [dists[0][1], dists[1][1]]
        i1, i2 = joined
        adjacency[i1].append((i2, bend))
        adjacency[i2].append((i1, bend))
    return adjacency


def _cylinder_is_bend(
    face: Any,
    axis_dir: Tuple[float, float, float],
    edge_faces: Any,
    panel_faces: List[Any],
    dominant_normal: Tuple[float, float, float],
) -> bool:
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore

    ax, ay, az = axis_dir
    along = across = 0
    for nbr in _edge_neighbor_faces(edge_faces, [face]):
        if not any(nbr.IsSame(f) for f in panel_faces):
            continue
        try:
            n = BRepAdaptor_Surface(nbr).Plane().Axis().Direction()
        except Exception:
            continue
        if abs(ax * n.X() + ay * n.Y() + az * n.Z()) >= 0.5:
            along += 1
        else:
            across += 1
    if along or across:
        return across > 0 and along == 0
    dnx, dny, dnz = dominant_normal
    return abs(ax * dnx + ay * dny + az * dnz) < 0.5


SHEET_BODY_MIN_VOLUME_SHARE = 0.01


def _sheet_bodies(shape: Any) -> List[Any]:
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopAbs import TopAbs_SOLID  # type: ignore
    from OCC.Core.GProp import GProp_GProps  # type: ignore
    from OCC.Core.BRepGProp import brepgprop  # type: ignore

    solids = []
    exp = TopExp_Explorer(shape, TopAbs_SOLID)
    while exp.More():
        props = GProp_GProps()
        brepgprop.VolumeProperties(exp.Current(), props)
        solids.append((abs(props.Mass()), exp.Current()))
        exp.Next()
    if not solids:
        return []
    largest = max(v for v, _ in solids)
    return [solid for v, solid in sorted(solids, key=lambda t: -t[0]) if v >= largest * SHEET_BODY_MIN_VOLUME_SHARE]
