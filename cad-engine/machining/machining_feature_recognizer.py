"""
Machining Feature Recognizer — geometry-detection orchestration.

RENAMED 2026-09-19 from cnc_feature_recognizer.py / CNCFeatureRecognizer per
the "Machining is the canonical domain, not CNC" architecture mandate: any
3D CAD/STEP upload enters the Machining feature-extraction pipeline
(STEP/3D CAD -> MachiningFeatureRecognizer -> MachiningFeatureTree), and
"CNC" is no longer the name of the root feature-recognition architecture.
recognize() takes and returns the platform's part-family names
(shared/part_family.py: milled / turned / mill_turn -- the same values the
backend stores and costs on). "machining_features" remains only as the response
wire-format key the backend reads.

Converts raw OCC topology into a structured manufacturing feature tree that
resembles eMithran's feature representation rather than a flat face inventory.
This module owns ONLY the orchestration (MachiningFeatureRecognizer.recognize()
and its two family-specific passes, plus the build_machining_feature_graph_v2
synthesis layer that shapes raw MachiningFeatures into feature_graph_v2). It
does not compute cost, hold machine rates, or hardcode the operation catalog
-- operation names resolve downstream through the real, DB-driven
resolveMachiningOperationCategories/resolveOperationName (backend
TypeScript), never here.

LAYERING (three layers, per the Machining architecture mandate):

  Layer 1 — Geometry (OCC faces/edges/vertices/surfaces/topology, real B-Rep
  references): shared/machining_geometry.py's collect_cylinders and this
  file's own _collect_cones/_collect_toroids/_collect_prismatic_pockets/
  _count_face_types, plus face_classification.py's _build_face_graph.

  Layer 2 — Machining Features (holes, pockets, slots, grooves, chamfers,
  counterbores, countersinks, fillets, planar faces, curved walls, curved
  surfaces, multi-step holes, cutouts): the detector modules below,
  orchestrated into MachiningFeature objects by this file's two
  family-specific recognize() passes.

  Layer 3 — Manufacturing Operations: resolved downstream through the
  existing DB-driven resolveMachiningOperationCategories/
  resolveOperationName (backend TypeScript, process_taxonomy /
  process_taxonomy_operations / mhr_records / operations_full.json) --
  never hardcoded here.

MODULE MAP (established 2026-09-19, per the machining feature-extraction
architecture plan):
  machining/feature_models.py       — MachiningFeatureType/MachiningFeature/
                                       MachiningFeatureTree (canonical data
                                       shapes, no detection logic)
  shared/machining_geometry.py      — real, cross-domain geometry primitives:
                                       tap-drill classification (hole
                                       detector's classification step),
                                       cone classification (chamfer/
                                       countersink detector), coaxial-bore
                                       detection (counterbore detector),
                                       multi-step-hole detection, axis/bbox
                                       utilities, raw cylinder collection
                                       (hole detector's raw geometry pass)
                                       -- Sheet Metal (feature_extractor.py,
                                       formed_feature.py stage 1) already depends on
                                       these directly, confirmed live, not
                                       speculative.
  machining/face_classification.py  — general milled-face surface/region
                                       detector (PlanarFace/CurvedWall/
                                       CurvedSurface) and the cutout
                                       detector (polygon kept as a
                                       documented, not-wired spike).
  machining/machining_feature_recognizer.py (this file) — orchestration
                                       only: the two family-specific
                                       recognize() passes; the toroid
                                       detector (_collect_toroids, fillet/
                                       groove) and prismatic detector
                                       (_collect_prismatic_pockets/
                                       _classify_prismatic*, pocket/slot/
                                       keyway) remain here since they are
                                       tightly coupled to each family's own
                                       axis/datum resolution, which is
                                       itself part of the orchestration;
                                       PCD grouping/dedup; and the
                                       feature_graph_v2 synthesis layer.
All of the above re-export cleanly through this file's own top-of-file
imports, so every existing import path (including Sheet Metal's real
`from machining.machining_feature_recognizer import MachiningFeature` /
`_TAP_DRILL_RANGES` / etc.) keeps working unchanged.

Covers turned and mill_turn parts (_recognize_turned):
  external_diameter, through_hole, blind_hole, cross_hole, pcd_hole_pattern,
  chamfer, groove, fillet, slot, radial_slot, pocket, counterbore,
  countersink, keyway, multi_step_hole, flat

milled (_recognize_milled) covers the same feature set as the turned
path minus the turning-specific ones (external_diameter, pcd_hole_pattern,
radial_slot, flat), using generic "pocket" instead of the turned-only keyway/
radial_slot split, plus the milled-only Phase 3-5 additions: planar_face/
curved_wall/curved_surface (general face classification) and cutout
(non-circular through-openings).

Thread detection here is geometry-heuristic only (tap-drill-diameter table),
confidence-capped accordingly -- not sourced from PMI/drawing data. Threads
sourced from PMI/drawing data are merged separately by the backend process
planner.
"""
from __future__ import annotations

import logging
import math
from dataclasses import replace
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

# ── Extracted 2026-09-19 per the machining feature-extraction architecture
# plan's layer-separation requirement: canonical feature data structures
# live in feature_models.py; cross-domain geometry primitives (already
# real, live-used by Sheet Metal -- see shared/machining_geometry.py's own
# module doc comment for the confirmed import sites) live in shared/.
# Re-exported here under their original private names so every existing
# call site in THIS file, and every existing external import (Sheet
# Metal's real `from machining.machining_feature_recognizer import
# _TAP_DRILL_RANGES` / `MachiningFeature` / etc.), keeps working unchanged.
from .feature_models import MachiningFeatureType, MachiningFeature, MachiningFeatureTree
from .toroid_features import classify_toroid as _classify_toroid
from shared.error_reporting import report_failure
from shared.part_family import MILLED, TURNED_FAMILIES
from shared.machining_geometry import (
    TAP_DRILL_RANGES as _TAP_DRILL_RANGES,
    HELICOIL_DRILL_RANGES as _HELICOIL_DRILL_RANGES,
    MAX_COAXIAL_DIST_MM as _MAX_COAXIAL_DIST_MM,
    HOLE_MIN_SWEEP_RAD,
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
    turning_line_point,
)

logger = logging.getLogger(__name__)

# Toroidal faces with minor radius below this are sub-mm blend arcs on complex STEP models,
# not manufacturable fillets. Without this floor, a single STEP file can yield 10,000+ "fillets".
_MIN_FILLET_RADIUS_MM = 0.5

# A planar face whose position along the main/datum axis is within this
# tolerance of the part's own bounding-box extreme (min or max) is the
# part's own outer boundary/end face, not a real pocket floor -- see
# _collect_prismatic_pockets' own doc comment for the bug this closes.
_STRUCTURAL_FACE_AXIS_TOL_MM = 0.05

# A planar face is square to the turning axis (a candidate floor of a keyway
# or a slot milled into a turned surface) when its normal makes less than
# this cosine with the axis: within about 8 degrees of square.
_RADIAL_FLOOR_MAX_DOT = 0.15

# A floor facing across the turning axis is a flat cut into a turned diameter when the diameter stands at least this
# far above it, and the axis lies behind it to within this (a flat on the centre line leaves a half round): the
# recessed-floor rise tolerance (recessed_floor._RISE_TOL_MM). A plane that only touches the round is not a cut.
_TURNED_FLAT_TOL_MM = 0.02

# A flat spans the round it is cut into: it is as wide as the round's chord at its plane, to within this.
_TURNED_FLAT_CHORD_TOL_MM = 0.05

# A recessed floor whose narrow side is below this is no floor: a sliver left between blends by the export, under the height at
# which a neighbour counts as rising above a floor at all (recessed_floor._RISE_TOL_MM). The smallest standard milling cutter is
# 0.25 mm; a pocket that is really narrow is kept, and the DFM rules say it is too narrow for a cutter.
_SLIVER_FLOOR_MM = 0.02


def _is_bore(f: MachiningFeature) -> bool:
    """An individual axial bore (not a cross hole or an already-grouped pattern)."""
    return f.type == "SimpleHole" and f.variant in ("through", "blind", "threaded")


def _is_plain_bore(f: MachiningFeature) -> bool:
    """An untapped axial bore -- the only kind that can be a multi-step hole member."""
    return f.type == "SimpleHole" and f.variant in ("through", "blind")


def _merge_counterbores(features: List[MachiningFeature], bore_id_to_cyl: Dict[str, Dict]) -> List[MachiningFeature]:
    """
    Coaxial bore pairs, the outer wider and shallower, become one MultiStepHole counterbore (shared detect_counterbores). Tapped bores
    are paired too: the thread of a bore is read from its diameter alone, so a short counterbore step at a tap-drill size read as a
    thread of its own (Motor Mount: six Ø4.5 x 2.03 counterbores over M3 tapped holes were six M4 helicoil holes). The outer step is
    the counterbore and is absorbed into it. A tapped inner bore stays the threaded hole it is (it is drilled and tapped; the
    counterbore carries its bore_spec), so the counterbore claims only the outer step's faces; a plain inner bore is absorbed as before.
    """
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
            # Union face_ids from the absorbed bores for visual coverage
            face_ids=list(set(fid for m in members for fid in bore_id_to_cyl.get(m, {}).get("face_indices", []))),
        ))
        absorbed.update(members)
    return [f for f in features if f.id not in absorbed] + added


# ── Entry point ───────────────────────────────────────────────────────────────


class MachiningFeatureRecognizer:
    """
    Usage:
        tree = MachiningFeatureRecognizer().recognize(occ_shape, "turned")
        result_dict = tree.to_dict()
    """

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
            "candidate_features": {},  # filled in by each recognizer
        }

        if family in TURNED_FAMILIES:
            tree = self._recognize_turned(shape, family)
        else:
            tree = self._recognize_milled(shape)

        debug["candidate_features"] = {f.type: f.params for f in tree.features[:10]}
        tree.debug = debug

        # Which faces the recognized features explain -- the accuracy measure.
        # A failure here is reported, never allowed to fail recognition.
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

        # Polygon rings (hex / square sockets and bosses), as candidates only --
        # see detect_polygon_rings. Every face is eligible (a socket's walls
        # are also claimed as a pocket), so nothing is claimed here.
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

    # ── Turned / mill-turn recognition ───────────────────────────────────────

    def _recognize_turned(self, shape, family: str) -> MachiningFeatureTree:
        features: List[MachiningFeature] = []
        warnings: List[str] = []

        try:
            bbox = _part_bounding_box(shape)
        except Exception:
            warnings.append(report_failure("Bounding box", logger))
            return MachiningFeatureTree(family=family, features=[], warnings=warnings)

        main_axis = self._dominant_cylinder_axis(shape)
        # The line the part is turned about. A part with no turned diameter has none: it is measured from the centre of its box.
        on_axis = turning_line_point(shape, main_axis)

        raw_cylinders = self._collect_cylinders(shape, main_axis, bbox, on_axis)
        # Merge face patches of the same physical feature before emitting features.
        # Without this, OCC can represent a single bore or OD step as 2–8 separate
        # cylindrical face patches, inflating counts into the hundreds.
        cylinders = _deduplicate_cylinders(raw_cylinders)
        cones = self._collect_cones(shape)
        toroids = self._collect_toroids(shape)
        hole_flats: List[Dict] = []
        # The faces of the turned diameters, each with its radius: what a flat is milled into.
        turned_radii = {i: c["radius"] for c in raw_cylinders if c["kind"] == "external_diameter" for i in c["face_indices"]}
        bottom_walls: Dict[int, List[int]] = {}
        prismatic = self._collect_prismatic_pockets(
            shape, main_axis, bbox, radial=True, hole_flats=hole_flats, on_axis=on_axis, turned_radii=turned_radii,
            hole_bottom_walls=bottom_walls,
        )
        _give_holes_their_bottoms(cylinders, bottom_walls)
        # A drill's point at the bottom of a blind hole (or a drilled step) is the hole's face, not a chamfer or countersink.
        cones = _give_holes_their_points(cones, cylinders)

        # ── Teeth around the axis (gear / spline) → AxiGroove ────────────────
        # Off-axis convex faces with N-fold rotational symmetry (axigroove.py).
        # They are never turned diameters; unsymmetric ones are reported, not
        # guessed into a feature.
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

        # ── Cuts through a step inside a bore: the gaps between lugs, the slit that frees a finger, a lug cut back ─
        # They have no floor (the cutter goes through the step), and their cylinders are not what they look like: the inside of a
        # lug is not a hole of its diameter, the inner wall of a slit is not a turned diameter, the round that ends a slit or fills
        # a corner is not drilled (internal_step_cuts.py). Read before the recess floors: the flat that ends a slit, standing
        # between its two walls, would be taken for the floor of a keyway.
        try:
            from .internal_step_cuts import detect_internal_step_cuts
            step_cuts = detect_internal_step_cuts(shape, main_axis, on_axis, raw_cylinders, set())
        except Exception:
            warnings.append(report_failure("Internal step cut detection", logger))
            step_cuts = []
        step_cut_faces = {i for cut in step_cuts for i in cut["face_indices"]}
        step_cut_cylinders = {i for cut in step_cuts for i in cut["cylinder_faces"]}

        # ── Recess floors → keyway / radial slot / flat, classified before the cylinders ─
        # A keyway, a slot or a flat milled into a turned surface owns its faces (the floor and the walls standing on
        # it), so none of them is reported a second time as something else.
        # The flat bottom of a round hole that breaks out of the turned surface (a spot face, a counterbore on a
        # diameter) is walled by that hole's cylinder alone: it belongs to the hole, which stays a cross hole.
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

        # ── The flat bottom of a round recess belongs to its hole ─────────────
        # A spot face or a counterbore drilled across the axis has a flat bottom, square to its own axis. Where the recess breaks
        # out of the turned surface sideways (the seat of a screw head on a clamp ring), two flats carry its round wall on,
        # tangent to it. The hole is costed as the hole it is; its bottom and those flats were owned by no feature, so they showed
        # as faces nothing accounts for. They are the hole's faces.
        try:
            _own_hole_bottoms(shape, prismatic, cross_cylinders, recess_faces)
        except Exception:
            warnings.append(report_failure("Hole bottom ownership", logger))
        # A flat wall of such a recess faces along the axis when the recess runs across it: it is the recess's
        # wall, not the floor of a slot of its own.
        recesses = [(p, result) for p, result in recesses if p["radial"] or p["face_indices"][0] not in recess_faces]
        # The concave arcs that end a keyway or a radial slot are its end walls, as the two half turns of a milled
        # slot are its ends (_recognize_milled): a cylinder face that sweeps less than a bore and stands on the
        # recess's floor is not a cross hole. A cross hole drilled through the shaft wraps all the way round and
        # stays one. Read face by face: the ends of two keyways cut opposite each other lie on one axis line, and
        # together they sweep a full turn.
        half_turns = [c for c in raw_cylinders if c["kind"] == "cross_hole" and c.get("u_range", 2.0 * math.pi) < HOLE_MIN_SWEEP_RAD]
        recess_ends = {i for c in half_turns for i in c.get("face_indices", [])} & recess_faces

        # ── Openings cut through the wall: a slit, a bayonet slot, a window, a notch in the rim ─
        # They have no floor (the bottom of the cut is the bore), so no recess above holds them (wall_openings.py). The rounded
        # ends of such a slot are its walls, as a keyway's are: a cross "hole" made of them alone is not drilled.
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

        # The countersinks at the bores' mouths, read before the bores: one wide enough to seat a screw head makes the hole it
        # opens into a clearance hole, whatever its diameter (classify_hole countersink_entry_mm).
        mouths = _countersink_mouths(cones, cylinders)

        # ── Cylinders → external_diameter / through_hole / blind_hole / cross_hole ─
        # bore_id_to_cyl lets PCD detection read dist_from_axis and angle_deg after
        # bore features are emitted, without storing those fields in the public API.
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
                # A bore whose wall does not go all the way round (a flat closes it, a keyway opens it) cannot be tapped,
                # so no thread is read from its diameter. The milled path never asks either: there a cylinder that
                # sweeps less than a bore is kept as a round before the hole is classified.
                hole_variant, tap_spec, is_helicoil = _classify_hole(
                    diameter_mm, through=(kind == "through_hole"),
                    full_turn=cyl.get("u_range", 2.0 * math.pi) >= HOLE_MIN_SWEEP_RAD,
                    countersink_entry_mm=max((mouths.get(i, 0.0) for i in face_ids), default=0.0) or None,
                )

                params: Dict = {
                    "diameter_mm": diameter_mm,
                    "depth_mm": round(cyl["length"], 3),
                    # As on a cross hole: 0 on the turning centreline (a stationary tool drills it), more off it (a live tool does).
                    "distance_from_axis_mm": round(cyl["dist_from_axis"], 3),
                    "centroid": centroid,
                }
                _annotate_hole_depth(params, diameter_mm, cyl["length"])
                # The flats that close the bore (one on a D bore, two on a double D), measured as floors: the widest
                # flat, and the hole's size across a flat (how far its wall rises above it; between the two of a double D).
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
                # A cross hole is drilled and tapped like a bore: at a tap-drill size, round all the way, it is a tapped hole (an M3 at
                # Ø2.5 across a shaft). It stays a cross hole, which a lathe drills and taps radially with a live tool; the thread is a param.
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

        # ── PCD from axially-aligned bores (disc/flange/lens holder pattern) ─
        # PCD holes in a disc are parallel to the rotation axis, not cross holes.
        # They appear as through_hole/blind_hole/tapped_hole with non-zero dist_from_axis.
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
                # If all holes in the group are tapped, propagate the spec + helicoil flag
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

        # ── Cross holes → PCD patterns (perpendicular-to-axis pattern) ───────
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
                # Tapped as its members are, as an axial bolt circle carries it (above): when every member hole is tapped to one size.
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
                        # The circle the holes' axes touch: 0 for radial holes, whose axes meet on the turning axis.
                        "pcd_mm": round(sample.params["distance_from_axis_mm"] * 2.0, 3),
                        "hole_count": len(group),
                        "hole_diameter_mm": sample.params["diameter_mm"],
                        # The members' depth, as an axial bolt circle carries it (_detect_pcd_from_axial_bores): the member holes are
                        # absorbed into the pattern, so without it costing would have no depth to drill them to.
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

        # ── Cones → chamfer or countersink ───────────────────────────────────
        for cone_idx, cone in enumerate(cones):
            if _cone_is_surface(cone, cylinders):      # a conical surface: the general face classification's CurvedWall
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

        # ── Detect multi-step holes (3+ coaxial bores) BEFORE counterbores —
        # a real 3-step hole must not ALSO be reported as two overlapping
        # 2-way counterbore pairs. See _detect_multistep_holes' own doc
        # comment (Phase 5, "Multistep Holemaking", 72 real catalog rows).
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

        # ── Detect counterbores (coaxial cylinder pairs, a tapped bore included) ─
        features = _merge_counterbores(features, bore_id_to_cyl)

        # ── Toroids → groove / fillet / round ─────────────────────────────────
        # A full-turn concave torus on the turning line is cut on the lathe: a
        # groove profile is plunged ("Plunging//Ring"), a fillet profile is the
        # shoulder fillet finish turning forms (turned_shoulder). Any other
        # concave torus is milled; a convex one is a rounded edge
        # ("Rounding//Edge"). Rules and thresholds: toroid_features.py.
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

        # ── Prismatic pockets → slot / keyway / flat only (skip structural faces) ─
        # Classified above (recesses). Generic "pocket" is not emitted from turned
        # parts — pockets on turned parts are keyways, radial slots or flats.
        for p_idx, (p, (ftype, variant, params)) in enumerate(recesses):
            features.append(MachiningFeature(
                id=f"{ftype}_{p_idx}",
                type=ftype,
                variant=variant,
                params=params,
                confidence=0.70,
                face_ids=p.get("face_indices", []),
            ))

        # A slot through the wall is a slot across the axis, as one milled into a diameter is: it states its own length, width and
        # depth (the wall's thickness), because the box round its walls does not give them (a slit's walls are wider than the cut).
        for o_idx, opening in enumerate(wall_openings):
            features.append(MachiningFeature(
                id=f"wall_slot_{o_idx}",
                type="Slot",
                variant="radial",
                params=opening["params"],
                confidence=0.75,
                face_ids=opening["face_indices"],
            ))

        # A cut through a step inside a bore is a slot along the axis that states its own size in the same way: its length round
        # the turn, its width across the step and its depth, the length of the step it goes through.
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

    # ── milled recognizer ─────────────────────────────────────────────────

    def _recognize_milled(self, shape) -> MachiningFeatureTree:
        """
        Prismatic / milled part recognition.

        No dominant rotation axis is assumed. All internal cylinders become
        through_hole / tapped_hole / blind_hole; conical faces become chamfers
        or countersinks; planar recesses become pockets or slots.
        No external_diameter is emitted.
        """
        features: List[MachiningFeature] = []
        warnings: List[str] = []

        try:
            bbox = _part_bounding_box(shape)
        except Exception:
            warnings.append(report_failure("Bounding box", logger))
            return MachiningFeatureTree(family=MILLED, features=[], warnings=warnings)

        # For milled parts the machining datum is the largest planar face.
        # Use dominant planar normal as the "Z axis" for through vs blind checks.
        datum_axis = self._dominant_planar_normal(shape)

        raw_cylinders = self._collect_cylinders(shape, datum_axis, bbox)
        # Merge OCC arc patches of the same physical bore. Without this, one bore
        # represented as 4 quarter-circle patches would inflate hole counts 4×.
        cylinders = _deduplicate_cylinders(raw_cylinders)
        cones = self._collect_cones(shape)
        hole_bottoms: set = set()
        bottom_walls: Dict[int, List[int]] = {}
        prismatic = self._collect_prismatic_pockets(shape, datum_axis, bbox, hole_bottoms, hole_bottom_walls=bottom_walls)
        _give_holes_their_bottoms(cylinders, bottom_walls)
        # A drill's point at the bottom of a blind hole (or a drilled step) is the hole's face, not a chamfer or countersink.
        cones = _give_holes_their_points(cones, cylinders)
        # Reuse the same toroid detector the turned path already uses (Phase 0
        # coverage fix) — fillets/grooves are real, common features on milled
        # parts too (edge blends, corner radii); this detector is orientation-
        # agnostic (pure surface-type classification), no turned-part
        # assumption in it.
        toroids = self._collect_toroids(shape)

        logger.info(
            f"[milled] raw_cyl={len(raw_cylinders)} deduped={len(cylinders)} "
            f"cones={len(cones)} prismatic={len(prismatic)} toroids={len(toroids)}"
        )

        bore_idx = 0
        bore_id_to_cyl: Dict[str, Dict] = {}

        # Two opposite half-turn arcs are the ends of one slot, not two separate rounds.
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
            # The slot's centre: midway between the two end axes, at the middle of the shared depth.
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
                    # the obround's area: a rectangle between the ends plus the two half-discs
                    "area_mm2": round(2 * r * distance + math.pi * r * r, 3),
                    "centroid": [round(c, 3) for c in centre],
                },
                confidence=0.75,
                face_ids=sorted(set(a.get("face_indices", [])) | set(b.get("face_indices", []))),
            ))
        # The countersinks at the holes' mouths, read before the holes: one wide enough to seat a screw head makes the hole it
        # opens into a clearance hole, whatever its diameter (classify_hole countersink_entry_mm).
        mouths = _countersink_mouths(cones, cylinders)

        round_idx = 0
        for cyl in cylinders:
            if id(cyl) in slot_arc_ids:
                continue
            # A bore wraps (almost) all the way round its axis. A cylinder face that sweeps
            # less is an arc of something else: an inside fillet, a slot end, a rounded
            # pocket corner (concave) or a rounded outside edge (convex). Its radius is real,
            # so it is kept, as a round, with the sweep and orientation that justify it.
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
            # Outward-facing (convex) cylinders are never holes — skip turned
            # diameters and off-axis profile faces alike.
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

        # Multi-step holes (3+ coaxial bores) BEFORE counterbores — see the
        # matching comment in _recognize_turned for why the ordering matters.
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

        # Counterbores: coaxial bore pairs, a tapped bore included (_merge_counterbores). With bore_id_to_cyl the
        # pair must share one axis line; without it the O(n²) pair check would pair bores that only lie near each other.
        features = _merge_counterbores(features, bore_id_to_cyl)

        for cone_idx, cone in enumerate(cones):
            if _cone_is_surface(cone, cylinders):      # a conical surface: the general face classification's CurvedWall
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
            # A concave torus with a groove profile on a milled part is a milled
            # groove ("Groove Milling//Slot"); one with a fillet profile is an
            # inside fillet, a concave Edge:round cut by a ball-nose end mill
            # along its path; a convex blend is a rounded edge. Rules and
            # thresholds: toroid_features.py.
            ftype, variant, params = _classify_toroid(tor)
            features.append(MachiningFeature(
                id=f"{variant}_{tor_idx}",
                type=ftype,
                variant=variant,
                params=params,
                confidence=0.80,
                face_ids=tor.get("face_indices", []),
            ))

        # Undercut (dovetail) grooves: each is one Slot of its own, with its walls, the fillets at their feet and its floor. Read
        # after the others, whose detectors see those faces one by one (the floor as a pocket's, a wall as a curved wall).
        try:
            from .undercut_groove import find_undercut_grooves, floor_directions
            features = _with_undercut_grooves(features, find_undercut_grooves(shape, floor_directions(shape)))
        except Exception:
            warnings.append(report_failure("Undercut groove detection", logger))

        # ── General face classification (Phase 3) — PlanarFace / CurvedWall /
        # CurvedSurface, the single largest real coverage gap (41% of
        # operations_full__operations.csv by row count). Scoped to faces NOT
        # already claimed by a discrete detector above, so a hole's own
        # bore wall or a fillet's own toroid never also emits as a generic
        # region. See face_classification.py's own module doc comment.
        #
        # NOTE: Phase 5 also built face_classification.detect_polygon_rings()
        # (rotary-broached hex/square socket/boss detection) but it is
        # DELIBERATELY NOT called here -- real testing found it cannot
        # reliably distinguish a genuine broached polygon from an ordinary
        # square/rectangular milled pocket (both are real closed rings of
        # congruent-area, mutually adjacent planar walls; the difference is
        # the intended TOOLING/process, not the geometry). Confirmed live:
        # wiring it in silently reclassified an ordinary 20x15 pocket's own
        # 4 walls as "polygon". Kept as a documented, real, tested spike
        # (same discipline: not wired without a disambiguating signal) for a
        # future pass that has an additional real signal (drawing-callout
        # PMI, known drive-socket size standards) to disambiguate -- not
        # wired in without one.
        claimed_face_ids: set = set()
        for f in features:
            claimed_face_ids.update(f.face_ids)
        # The flat bottom of a hole is made by the drill or counterbore that makes the hole: not a face to finish.
        claimed_face_ids.update(hole_bottoms)

        # ── Cutout rings (Phase 5) — non-circular through-openings (11 real
        # catalog rows). Runs BEFORE general face classification so a real
        # cutout's walls are claimed and never also reappear as generic
        # planar_face regions. Unlike the abandoned Polygon spike above,
        # this detector's real "goes fully through the part" span check
        # (reusing the same through-vs-blind threshold _collect_cylinders
        # already uses for circular holes) reliably excludes ordinary blind
        # pockets/sockets -- verified directly against the same adversarial
        # fixtures that broke Polygon (a plain box, a blind rectangular
        # pocket) before being wired in here. See
        # face_classification.detect_cutout_rings' own doc comment.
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
                # Coarser than a discrete detector (surface-type + adjacency
                # only, no manufacturing-specific shape logic), same tier as
                # the prismatic pocket/slot/keyway confidence above.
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
        """
        Returns the normal of the largest planar face (the machining datum for milled parts).
        Falls back to (0, 0, 1) if no planar faces found.
        """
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

    # ── OCC collection helpers ────────────────────────────────────────────────

    def _dominant_cylinder_axis(self, shape) -> Tuple[float, float, float]:
        """The dominant cylinder axis (shared.machining_geometry.dominant_cylinder_axis); (0, 0, 1) when the part has no cylinder."""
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
        """
        Thin delegating wrapper -- the real implementation moved to
        shared/machining_geometry.py's collect_cylinders (2026-09-19) since
        it is a real, live, cross-domain primitive (Sheet Metal already
        called this exact method as `recognizer._collect_cylinders(...)`;
        that call pattern is preserved unchanged here).
        """
        return _collect_cylinders_fn(shape, main_axis, bbox, axis_point)

    def _collect_cones(self, shape) -> List[Dict]:
        """
        The part's conical faces, for chamfer / countersink classification (shared classify_cone). Each carries
        whether it is concave (the material is outside the cone: the wall of a hole's mouth; a convex cone is
        cut on the outside of a diameter or a boss) and the faces that share an edge with it.
        """
        from OCC.Core.GeomAbs import GeomAbs_Cone  # type: ignore
        from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
        from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
        from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
        from shared.bspline_cylinder import face_is_internal
        from shared.face_topology import FaceTopology

        topology = None  # the face adjacency map, built for the first cone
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
                # RefRadius is the radius at the cone's reference plane, which
                # can lie at either end of the face (or off it). The face's own
                # radii are r(v) = RefRadius + v * sin(SemiAngle) over its V range.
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
                    "face_indices": [face_idx],  # OCC face ordinal — matches face_map in memory_optimizer
                })
            face_idx += 1  # increment for EVERY face, not just cones
            exp.Next()
        return results

    def _collect_toroids(self, shape) -> List[Dict]:
        """Real toroidal (GeomAbs_Torus) faces only — corner blends, fillets
        and grooves swept along a curved edge, with r >= _MIN_FILLET_RADIUS_MM.
        Each carries its sweep round the major circle, its profile (how much of
        the cross-section circle it covers), the path a ball of radius r takes
        along it, its axis and which side of the tube the material is on;
        patches of one torus surface are merged into one toroid
        (machining/toroid_features.py). A fillet along a straight linear
        edge is a cylindrical blend (GeomAbs_Cylinder), not a torus, and is
        NOT detected here; that is a separate, not-yet-built classification
        (tracked as a CurvedWall sub-case, see Phase 3 of the machining
        feature-extraction plan) — do not assume this covers all fillets."""
        from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
        from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
        from OCC.Core.TopoDS import topods  # type: ignore
        from .toroid_features import torus_face_facts, merge_torus_patches

        patches = []
        face_idx = 0
        exp = TopExp_Explorer(shape, TopAbs_FACE)
        while exp.More():
            # Every toroid carries a real face centroid: build_machining_feature_graph_v2
            # drops a feature with none (`if centroid_abs is None: continue`).
            facts = torus_face_facts(topods.Face(exp.Current()), face_idx)  # face_idx: the OCC face ordinal, matching face_map in memory_optimizer
            if facts is not None and facts["minor_radius"] >= _MIN_FILLET_RADIUS_MM:
                patches.append(facts)
            face_idx += 1  # increment for EVERY face, not just toroids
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
        """
        The floors of the part's recesses, for slot / keyway / pocket classification: planar faces that
        face along main_axis and have a wall rising from them (recessed_floor.py). The flat top of a rib or
        a boss is not a floor, and the flat bottom of a hole belongs to the hole. Each floor carries
        dims = [depth, width, length]: the height of its tallest wall and the two sides of the floor itself.
        The face ordinals of hole bottoms are added to `hole_bottoms` when the caller passes a set, and each with the faces
        standing on it to `hole_bottom_walls` when the caller passes a dict.

        radial (turned and mill-turn parts, where main_axis is the turning axis): the floors that face
        across the axis are collected too. A keyway or a slot milled into a turned diameter or a bore has
        such a floor; a shoulder or an end face does not (it faces along the axis). These floors carry
        radial = True and own their walls: face_indices is the floor and the faces standing on its edges
        (side walls, rounded ends). Where a keyway crosses two turned diameters its depth is that of its
        deepest wall, the one cut into the larger diameter. A floor that faces the turning axis with walls
        reaching up to it is left out: it is one side of a hole the axis runs through (the flat of a
        D-shaped bore, a flat of a square or hexagon socket), not a recess cut into a turned surface.
        Those flats are added to `hole_flats` when the caller passes a list: each with its width, the
        hole's size across it (how far the hole's wall rises above the flat) and the faces standing on it.
        on_axis is a point on the turning axis (shared turning_line_point); without one the axis is
        taken through the centre of the bounding box, as collect_cylinders takes it.

        turned_radii (face ordinal -> radius of the part's turned diameters): a floor facing across the
        axis that meets one of them in an outside corner, the round falling away from its edge, lies
        inside it and has the axis behind it may be a flat milled into that diameter (a wrench flat, a
        D flat, a tang; _classify_turned_flat decides). It is collected with or without a wall standing
        on it (a flat along the whole shaft has none) and carries turned_radius_mm, the largest such
        diameter's radius, and axis_distance_mm, how far its plane stands from the turning axis.

        Structural-face exclusion (fixed 2026-09-19, real confirmed bug): a face
        whose normal is parallel to main_axis (dot > 0.85) is kept as a pocket-
        floor CANDIDATE, but a face sitting exactly at the part's own outer
        envelope along that axis (bbox min/max, within _STRUCTURAL_FACE_AXIS_TOL_MM)
        is the part's own boundary face -- never a real pocket floor, since a
        genuine pocket floor is by definition axially inset from the part's
        outer envelope. Without this, EVERY plain box (or any part's own flat
        top/bottom/end faces) was misclassified as a real "pocket" feature,
        producing a fabricated Pocket Rough/Finish cost line for material that
        was never actually machined out. bbox is optional only for backward
        compatibility with any external caller that doesn't have it yet; when
        omitted, this exclusion is skipped (previous, buggy behavior) rather
        than raising, but every real call site in this file now passes it.
        """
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
                # Only include faces whose normal is parallel to the main axis
                # (these are pocket-floor CANDIDATES; the part's own outer
                # boundary faces at the axis extremes are excluded below).
                # On a turned part, also the faces square to the turning axis
                # (within about 8 degrees: a keyway's floor runs along the axis).
                dot_with_axis = abs(nx * ax + ny * ay + nz * az)
                across_axis = radial and on_axis is not None and dot_with_axis < _RADIAL_FLOOR_MAX_DOT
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
                        # How far the turning axis stands above the floor, on the side its walls rise on. Within
                        # the walls' height, the axis runs through the space they enclose: a side of an axial hole.
                        origin = plane.Location()
                        fnx, fny, fnz = floor["normal"]
                        axis_height = (on_axis[0] - origin.X()) * fnx + (on_axis[1] - origin.Y()) * fny + (on_axis[2] - origin.Z()) * fnz
                        hole_side = recessed and 0.0 < axis_height <= floor["depth_mm"]
                        # A flat is milled into a turned diameter from outside it: the floor meets the diameter in an outside
                        # corner (the round falls away from its edge), the diameter stands above it, and the axis lies behind
                        # it, in the material. The side wall of a keyway or a slot meets the round too, with the axis in front
                        # of it; a flat cut past the axis is not told from one and is left out.
                        radius = max((turned_radii[i] for i in floor["outside_faces"] if i in (turned_radii or {})), default=None)
                        if radius is not None and -_TURNED_FLAT_TOL_MM <= -axis_height < radius - _TURNED_FLAT_TOL_MM:
                            turned_radius = radius
                    sides = faces_box([topods.Face(face)]) if recessed or turned_radius is not None else None
                    if sides and hole_side:
                        if hole_flats is not None:
                            # The flat's width is its side across the axis; its other side runs the hole's length.
                            width = min(sides[:2], key=lambda side: abs(side[1][0] * ax + side[1][1] * ay + side[1][2] * az))[0]
                            hole_flats.append({"width_mm": width, "across_mm": floor["depth_mm"], "wall_faces": floor["wall_faces"]})
                    elif sides and sides[1][0] < _SLIVER_FLOOR_MM:
                        pass  # a sliver, not a floor: face classification names its face as the plane it is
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
                            # OCC face ordinals — match face_map in memory_optimizer
                            "face_indices": sorted([face_idx] + floor["wall_faces"]) if across_axis else [face_idx],
                            **({"turned_radius_mm": turned_radius, "axis_distance_mm": -axis_height} if turned_radius is not None else {}),
                        })
            face_idx += 1  # increment for EVERY face, not just planes
            exp.Next()
        return pockets


# ── Face type counter (used for logging + debug JSON) ────────────────────────


def _count_face_types(shape) -> Dict[str, int]:
    """
    Single-pass count of face surface types. Used for diagnostic logging.
    Returns dict with keys: cyl, planar, cone, torus, other, total.
    """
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


# ── Deduplication ────────────────────────────────────────────────────────────


# HOLE_MIN_SWEEP_RAD (the sweep a cylinder face needs to be a bore) lives in shared/machining_geometry.py, imported above:
# classify_cone asks it of the hole a countersink opens into.
# Smallest partial arc kept as a round (the torus detector uses the same 0.5 mm floor).
MIN_ARC_RADIUS_MM = 0.5


# Two concave half-turns are the ends of one slot when they are this close to 180 degrees.
SLOT_END_SWEEP_TOL_RAD = 0.12


def _axis_line_distance(a: Dict, b: Dict) -> float:
    ax = a["axis"]
    d = tuple(b["centroid"][i] - a["centroid"][i] for i in range(3))
    cross = (d[1] * ax[2] - d[2] * ax[1], d[2] * ax[0] - d[0] * ax[2], d[0] * ax[1] - d[1] * ax[0])
    return math.sqrt(sum(c * c for c in cross))


def _pair_slot_ends(arcs: List[Dict], walls_of=None) -> List[Tuple[Dict, Dict, float]]:
    """
    Pairs of concave half-turn arcs that are the two ends of one slot: equal radius, parallel but
    distinct axes, both ~180 degrees, sharing an axial extent (they cut the same depth), and joined
    by the same two straight side walls (`walls_of(arc)`: flat faces next to the arc, parallel to its
    axis). Each arc is used once, nearest partner first. (arc, arc, distance between the axes).
    Evidence only: two lone half-turns elsewhere on a part do not pair, a quarter-round pocket corner
    (90 degrees) never does, and without `walls_of` nothing pairs: arcs alone are not a slot.
    """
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
                continue  # the same axis: two halves of one bore, not two ends
            lo = max(a["axial_range"][0], b["axial_range"][0])
            hi = min(a["axial_range"][1], b["axial_range"][1])
            shorter = min(a["axial_range"][1] - a["axial_range"][0], b["axial_range"][1] - b["axial_range"][0])
            if hi - lo < 0.8 * shorter or shorter <= 0:
                continue
            if len(walls_of(a) & walls_of(b)) < 2:
                continue  # not joined by two shared straight walls: two unrelated half-turns
            pairs.append((d, i, j))
    used: set = set()
    out: List[Tuple[Dict, Dict, float]] = []
    for d, i, j in sorted(pairs):
        if i in used or j in used:
            continue
        used.update((i, j))
        out.append((candidates[i], candidates[j], d))
    return out


# _same_axis_line (patches of ONE cylinder lie on the same axis line; arcs that only share a radius and a distance from the part
# axis, the four corners of a rounded pocket, are different features) is shared.machining_geometry.same_axis_line, imported above:
# the countersink and counterbore tests ask it too.


def _deduplicate_cylinders(raw: List[Dict]) -> List[Dict]:
    """
    Merges OCC face patches that represent the same physical cylindrical feature.

    OCC parameterises curved surfaces as NURBS patches. One bore or OD step can
    appear as 2–8 arc-segment patches with identical radius, axis, and position
    but different angular extents. Each patch has a u_range (arc extent in radians).

    Merge criterion: within each (kind, radius, position, dist_from_axis) bucket,
    if the SUM of u_range values ≤ 1.1 × 2π the patches together cover at most
    one full revolution — they are arc segments of the same feature and are merged
    (keeping the patch with maximum length as the representative).

    If the sum exceeds 1.1 × 2π the bucket contains multiple separate physical
    holes (e.g. 4 PCD holes each with u_range ≈ 2π → sum ≈ 8π) and all entries
    are kept as individual features.

    Grouping tolerances:
      - radius        0.5 mm
      - position      3.0 mm  (patches of the same axial step share ≈same centroid)
      - dist_from_axis 2.0 mm (cross holes at different radii stay separate)
    """
    ONE_CIRCLE = 2.0 * math.pi

    # Cluster by tolerance (union-find), not by rounding to a grid: a grid puts two halves
    # of one bore in different buckets whenever the bore sits on a rounding boundary, and
    # each half then reads as a separate feature.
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
            # Arc patches of one bore/OD — merge, keeping best length estimate. The merged
            # feature sweeps the patches' combined angle (a full bore: 2*pi).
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
            # Multiple separate holes sharing radius and position (e.g. PCD holes)
            result.extend(group)

    return result


# ── Classification helpers ────────────────────────────────────────────────────
# (_classify_cone moved to shared/machining_geometry.py, re-exported above)


def _with_undercut_grooves(features: List[MachiningFeature], grooves: List[Any]) -> List[MachiningFeature]:
    """
    The features with each undercut groove (undercut_groove.py) as a Slot of variant dovetail. A groove's walls, foot fillets and floor
    are the groove's: a feature read from those faces alone was the groove read face by face and goes; any other gives them up.
    """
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
                "width_mm": round(g.mouth, 3) if closed else None,                  # across its mouth; open on one side: none
                "floor_width_mm": round(g.floor_width, 3) if closed else None,      # between its walls' feet
                "undercut_mm": round(g.undercut, 3),                                # how far a wall's top stands in over its foot
                "wall_angle_deg": round(g.lean_deg, 2),
                "wall_length_mm": round(g.length, 3),                               # along the walls' feet, every wall
                "entry_diameter_mm": round(g.entry, 3) if g.entry_point is not None else None,   # a hole on it wider than its mouth
                "axis": [round(float(v), 6) for v in g.direction],                  # from its floor out through its mouth
                "centroid": [round(float(v), 3) for v in points.mean(axis=0)],
            },
            confidence=0.85,
            face_ids=sorted(own),
        ))
        out = kept
    return out


def _classify_prismatic(pocket: Dict, main_axis: Tuple[float, float, float]) -> Tuple[MachiningFeatureType, str, Dict]:
    """
    Classify a recess floor into (type, variant, params); dims are [depth, width, length].

    Keyway        : elongated channel (walls on both sides of its width), floor normal parallel to the datum axis
    Slot/straight : elongated channel otherwise
    PocketV2      : default -- a pocket, or an open step (a floor with a wall on one side, whatever its proportions)
    """
    dims = pocket["dims"]
    short, mid, long = dims[0], dims[1], dims[2]
    # A floor measured from the shape says whether walls stand on both sides of it; an open step is not a channel.
    aspect = long / max(mid, 0.1) if pocket.get("width_confined", True) else 0.0
    measured = {k: (round(v, 3) if isinstance(v, float) else v) for k in ("area_mm2", "walled_fraction", "width_confined")
                if (v := pocket.get(k)) is not None}

    nx, ny, nz = pocket["normal"]
    ax, ay, az = main_axis

    # centroid is real, already computed by _collect_prismatic_pockets (the
    # pocket dict's own "centroid" key) -- previously never propagated into
    # the returned params, so build_machining_feature_graph_v2's required
    # centroid check silently dropped every pocket/slot/keyway feature.
    centroid = pocket.get("centroid")

    # Slot: elongated + floor normal parallel to main axis (floor faces axially downward)
    dot = abs(nx * ax + ny * ay + nz * az)
    if aspect > 2.5 and dot > 0.85:
        # Check if the long dimension is parallel or perpendicular to main axis
        # Keyway: long axis parallel to main rotation axis
        # Slot / radial_slot: long axis perpendicular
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
    """
    The flat bottom of a drilled or counterbored hole is made by the tool that makes the hole. It is a face of that hole: shown
    with it, and not left as a face nothing accounts for. `bottom_walls` gives each such bottom with the faces standing on it
    (recessed_floor.py hole_bottom); its hole is the cylinder that owns one of them. The face is added to the cylinder's own list,
    in place: the hole feature made from it then names it.
    """
    for bottom, walls in sorted(bottom_walls.items()):
        standing = set(walls)
        for cyl in cylinders:
            if cyl["kind"] in ("through_hole", "blind_hole", "cross_hole") and standing & set(cyl.get("face_indices", [])):
                cyl["face_indices"] = sorted(set(cyl["face_indices"]) | {bottom})
                break


def _own_hole_bottoms(shape, prismatic: List[Dict], cross_cylinders: List[Dict], recess_faces: set) -> None:
    """
    Gives each cross hole the flat bottom of its recess, and the flats that carry its wall on where the recess breaks out sideways
    (see where it is called). A floor is such a bottom when it is square to the hole's axis and every wall standing on it is the
    hole's own cylinder or a flat next to that cylinder that runs along the hole's axis. The faces are added to the cylinder's own
    list, in place: the hole feature made from it then names them. A floor a recess already owns is left alone.
    """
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
    """
    Classify a recess floor collected from a turned part.
    Returns None for structural faces (end faces, shoulders, datums), the end walls
    of flats, and an open floor that is not cut into a turned diameter.

    Only Keyway, Slot/radial and Flat are emitted from turned parts — PocketV2 is not
    valid here because pockets on turned ODs are either keyways (parallel to axis),
    radial slots (perpendicular) or flats.

    A channel is a floor with walls standing on both sides of its width. A floor that
    is not one and spans a turned diameter it is cut into is a flat milled on it
    (_classify_turned_flat); any other is left out, as every generic pocket on a turned
    part is.

    A floor that faces across the axis (milled into a turned diameter or a bore) is
    named by the direction of its long side, not by its normal: Keyway when it runs
    along the turning axis, Slot/radial when it runs across it. Its proportions do
    not decide (a keyway is often only two widths long).

    A floor that faces along the axis lies across it, so nothing cut there runs along
    the shaft: it is never a keyway. A channel at least 2.5 times as long as it is
    wide is a slot across an end face or a shoulder (a drive slot): Slot/radial. A
    floor walled on one side only is the end wall of a milled flat (a D flat, a
    wrench flat, a tang), and a squarer one is a shoulder or the bottom of a socket
    or of a face groove: none of them is a slot.
    """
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

    # The same fields a milled part's keyway carries: costing reads walled_fraction to tell a keyway closed at an
    # end (milled) from one open at both ends (broached).
    params = {
        "length_mm": round(long, 3),
        "width_mm": round(mid, 3),
        "depth_mm": round(short, 3),
        # centroid: see _classify_prismatic's identical fix above.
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
    """
    A flat milled on a turned diameter: a floor facing across the turning axis, cut into the diameter it meets in an
    outside corner and spanning it, as wide as its chord (the round falls away on both sides of it), walled at most at
    its ends (a wrench flat, a D flat at a shaft end, either face of a tang, a flat along the whole shaft). The catalog
    names the feature Flat and gives it no variant.

    None for an open floor cut into no turned diameter, and for one narrower than the chord: a bevel along the edge of
    a keyway or a slot meets the round on one side only (Lead Screw side shaft: the 0.28 mm chamfers along its keyway).

    It carries what it is costed from: its length along the axis and its width across it (the chord), its depth below
    the diameter it is cut into and that diameter, the floor's area and walled_fraction (the share of its outline that
    has a wall: its end walls), and its centroid.
    """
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
        # Below the round it is cut into, not the height of its tallest wall: a flat cut up to a shoulder is no deeper for it.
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
    """
    Detects PCD (Pitch Circle Diameter) patterns from axially-aligned bores.

    On disc/flange/lens-holder parts, PCD holes run parallel to the rotation axis
    and appear as through_hole or blind_hole entries with non-zero dist_from_axis.
    This is different from cross_hole PCD patterns where holes are perpendicular
    to the axis (found on shafts or cylindrical bodies).

    Grouping criteria (all must match):
      1. dist_from_axis > 3 mm  — excludes the central bore on-axis
      2. Same hole diameter     — ±0.1 mm bucket
      3. Same radial distance   — ±1 mm bucket
      4. Equal angular spacing  — within ±10°

    Returns list of (group_ids, pcd_params_dict).
    """
    MIN_DIST_MM = 3.0  # bores closer to axis than this are central, not PCD

    off_axis: List[Tuple[MachiningFeature, Dict]] = []
    for f in bore_features:
        cyl = bore_id_to_cyl.get(f.id)
        if cyl and cyl["dist_from_axis"] > MIN_DIST_MM:
            off_axis.append((f, cyl))

    if len(off_axis) < 2:
        return []

    # Bucket by (diameter_key, radial_distance_key)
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
    """
    Groups cross holes into PCD (Pitch Circle Diameter) patterns.

    Grouping criteria (all three must match):
      1. Same hole diameter       — within ±0.1 mm
      2. Same distance from axis  — within ±0.5 mm
      3. Equal angular spacing    — each hole is N/count × 360° from the next,
                                    within ±8°

    Returns list of groups, each group is a list of feature IDs.
    Only groups with ≥ 2 holes that pass the angular spacing check are returned.
    """
    if len(cross_features) < 2:
        return []

    # Bucket by (diameter_key, radius_key)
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
            # Fast path for 3-hole patterns: check all gaps ≈ 120° (±20°)
            a = sorted(f.params.get("angle_deg", 0.0) for f in group)
            gaps = [(a[(i + 1) % 3] - a[i]) % 360.0 for i in range(3)]
            if all(100.0 < g < 140.0 for g in gaps):
                pcd_groups.append([f.id for f in group])
                continue
        if _angles_equally_spaced(angles, tolerance_deg=15.0):
            pcd_groups.append([f.id for f in group])

    return pcd_groups


def _angles_equally_spaced(angles: List[float], tolerance_deg: float = 8.0) -> bool:
    """
    Returns True if the sorted list of angles (0–360) represents equally spaced
    positions around a circle, within the given tolerance.
    """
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


# ── Coaxial-bore detection (_detect_counterbores, _detect_multistep_holes)
# and geometry utilities (_point_to_axis_distance, _angle_around_axis,
# _axis_range, _axis_span, _part_bounding_box) moved to
# shared/machining_geometry.py, re-exported above.


# ── feature_graph_v2 synthesis ────────────────────────────────────────────────
#
# Every output entry's feature_type is a reference catalog feature type and
# carries its geometric variant; occurrences are bucketed per
# (feature_type, variant, size key). Each (type, variant) belongs to exactly
# one geometry SHAPE, which decides which real params are read and which
# occurrence fields are emitted. A (type, variant) missing from _SHAPE is a
# programming error, raised loudly -- never silently dropped.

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
# A toroid's measured facts (toroid_features.py): its sweep round its axis, the profile of its cross-section, the path a
# ball of its radius takes along it, a groove's depth and width, which side of it the material is on, its axis, and
# whether it is a shoulder fillet the finish turning forms. A cylindrical arc (Edge:round) states its sweep and side too.
_TOROID_FIELDS = (
    "sweep_deg", "profile_deg", "path_length_mm", "depth_mm", "width_mm", "concave", "axis", "turned_shoulder",
)
_TOOTH_FIELDS = ("tooth_count", "tip_diameter_mm", "root_diameter_mm", "face_width_mm")
_KEYWAY_DIM_FIELDS = ("length_mm", "width_mm", "depth_mm")
# A slot through the wall of a turned part (wall_openings.py): its own size, and whether it splits the ring (slit), reaches one end
# of the wall (open) or neither (closed).
_WALL_SLOT_FIELDS = ("length_mm", "width_mm", "depth_mm", "through_wall", "opening", "open_to_bore")
_FLAT_FIELDS = ("length_mm", "width_mm", "depth_mm", "diameter_mm", "area_mm2", "walled_fraction")
# An undercut groove's measured sizes (undercut_groove.py). The volume it takes off is not measured: a disclosed 0.0.
_UNDERCUT_FIELDS = ("depth_mm", "width_mm", "floor_width_mm", "undercut_mm", "wall_angle_deg", "wall_length_mm", "entry_diameter_mm", "axis")


def _flat_removed_mm3(diameter_mm: float, depth_mm: float, area_mm2: float) -> float:
    """
    The material a flat cuts off the round it is milled into: the circular segment between its plane and that diameter,
    over its length. The length is the floor's area over its chord, exact for a floor that spans the chord, as a flat
    milled across a round does. A flat that runs across a shoulder is measured against the larger diameter.
    """
    r = diameter_mm / 2.0
    d = r - depth_mm  # the plane's distance from the axis
    if r <= 0 or not -r < d < r:
        return 0.0
    half_chord = math.sqrt(r * r - d * d)
    segment = r * r * math.acos(d / r) - d * half_chord
    return area_mm2 * segment / (2.0 * half_chord)


def _extract_diam_depth(ftype: str, variant: str, p: dict):
    """Real (diameter_mm, depth_mm) for one _DIAMETER feature, or (None, None)
    when the source data genuinely doesn't have it -- never a guessed value.

    Each detector names the same quantity differently: bores use
    diameter_mm/depth_mm; a counterbore reports its own counterbore_diameter_mm/
    counterbore_depth_mm (kept distinct from its bore_diameter_mm); a
    countersink has only entry/bore diameters + half-angle, so its depth is the
    right-triangle step radial_step / tan(half_angle) when both are present,
    else 0.0; a chamfer has no depth concept; an outer-diameter Ring's axial
    length_mm is its real analogue of depth.
    """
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
    """Synthesise a feature_graph_v2 payload from the machining feature tree.

    Output entries carry the reference feature_type + variant the backend's
    operation resolver dispatches on. stable_face_ids (shared/stable_face_id.py),
    when supplied, adds source_face_stable_ids per occurrence.
    """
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
            # A hole pattern / a ring of teeth has no single centroid of its
            # own; the part bbox centre is the disclosed positional stand-in.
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
                "depth_mm": depth,
                # A threaded hole, or a cross hole the tap-drill check found tapped (its thread is a param; it stays a cross hole).
                "tapped": variant == "threaded" or bool(variant == "cross" and p.get("spec")),
                "spec": p.get("spec"),
                # A counterbore over a tapped bore that is a threaded hole of its own (detect_counterbores): the bore's thread, so the
                # costing drills and taps the bore once, as that hole, and adds only the counterbore's step here.
                **({"bore_spec": p["bore_spec"]} if p.get("bore_spec") else {}),
                "material_removed_mm3": round(math.pi * (diam / 2) ** 2 * depth, 2) if depth else 0.0,
            })

        elif shape == _TOROID:
            # material_removed_mm3 stays a disclosed 0.0: the volume a blend or
            # groove takes off is not measured. Its sweep, profile and path are
            # (toroid_features.py), carried when the feature states them.
            buckets[(ftype, variant, round(p.get("major_diameter_mm", 0.0) or 0.0, 1))].append({
                **base, "radius_mm": p.get("radius_mm"), "material_removed_mm3": 0.0,
                **{fld: p[fld] for fld in _TOROID_FIELDS if p.get(fld) is not None},
            })

        elif shape == _VOLUMETRIC:
            dims = [p.get("depth_mm", 0) or 0, p.get("width_mm", 0) or 0, p.get("length_mm", 0) or 0]
            area = p.get("area_mm2")  # an obround slot states its own area; a rectangle is length x width
            removed = (area * dims[0]) if area else dims[2] * dims[1] * dims[0]
            entry = {**base, "material_removed_mm3": round(removed, 2)}
            if p.get("walled_fraction") is not None:
                # Measured from the shape: the recess's depth, and how far its floor is walled in.
                entry["depth_mm"] = dims[0]
                entry["walled_fraction"] = p["walled_fraction"]
                entry["width_confined"] = p.get("width_confined")
            if p.get("through_wall"):
                # A slot cut through the wall of a turned part (wall_openings.py) states its own size and how it opens.
                for fld in _WALL_SLOT_FIELDS:
                    entry[fld] = p.get(fld)
            if ftype == "Keyway":
                for fld in _KEYWAY_DIM_FIELDS:
                    entry[fld] = p.get(fld)
            buckets[(ftype, variant, None)].append(entry)

        elif shape == _PATTERN:
            # One occurrence per pattern; its member holes were absorbed, so
            # hole_count says how many real holes it stands for.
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
            # Teeth around the axis; removed volume is not derivable from the
            # face classification -- disclosed 0.0.
            buckets[(ftype, variant, round(p.get("tip_diameter_mm", 0.0) or 0.0, 1))].append({
                **base, **{f: p.get(f) for f in _TOOTH_FIELDS}, "material_removed_mm3": 0.0,
            })

        else:  # _REGION
            # area_mm2 is real (lateral wall area for a Cutout); removed volume
            # is not derivable from a face classification -- disclosed 0.0.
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
