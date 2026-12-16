"""
Shared, cross-domain machining geometry primitives — extracted from
machining/machining_feature_recognizer.py (2026-09-19, itself renamed the
same day from machining/cnc_feature_recognizer.py per the "Machining is the
canonical domain, not CNC" architecture mandate) per the machining
feature-extraction architecture plan's layer-separation requirement.

WHY THIS LIVES IN shared/, NOT machining/

sheet_metal/feature_extractor.py and sheet_metal/features/formed_feature.py (stage 1)
already depend directly on several of these primitives (confirmed by grep
before this file existed): hole-classification (_TAP_DRILL_RANGES,
classify_hole), cone classification (classify_cone), counterbore pairing
(detect_counterbores), and the raw cylinder collector (collect_cylinders,
previously reached via MachiningFeatureRecognizer._collect_cylinders — a
Machining-domain class internal a second domain had no real business
reaching into). This file is a real, live-used cross-domain geometry
library, not a Machining-exclusive implementation detail — the module
boundary now says so honestly.

WHAT THIS DELIBERATELY DOES NOT DEPEND ON

No import of machining.feature_models (MachiningFeature/MachiningFeatureTree/
MachiningFeatureType) or anything else Machining-specific — functions here
operate on plain dicts and duck-typed objects (attributes .id/.params/.face_ids),
so a caller from ANY domain can use them without pulling in
Machining-specific data structures. machining_feature_recognizer.py
re-exports every name here unchanged.
"""
from __future__ import annotations

import math
import re
from typing import Any, Dict, List, Optional, Tuple

# ── Tap drill size table ──────────────────────────────────────────────────────
# Maps (min_mm, max_mm) tap pre-drill range → thread spec.
# Tolerance is ±0.15 mm to handle STEP tessellation rounding.
# Helicoil pre-drills are ~10% larger than standard; those matches are tagged separately.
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
# Helicoil pre-drill diameters (nominally thread_OD × 1.10, ±0.15 mm)
HELICOIL_DRILL_RANGES: List[Tuple[float, float, str]] = [
    (2.15, 2.45, "M2×0.4"),
    (2.65, 2.95, "M2.5×0.45"),
    (3.25, 3.60, "M3×0.5"),
    (4.30, 4.65, "M4×0.7"),
    (5.40, 5.75, "M5×0.8"),
    (6.50, 6.90, "M6×1.0"),
    (8.70, 9.10, "M8×1.25"),
]

# Two bores are "coaxial" (same real axis line, different depths) when their
# real centroids sit within this distance -- shared by detect_counterbores
# and detect_multistep_holes so both use the exact same real tolerance.
MAX_COAXIAL_DIST_MM = 5.0

# A cylinder face is a bore only if it sweeps at least this much of a full turn (its patches
# merged). 97 %: a bore split into patches measures 2*pi to within the sampling of the sweep.
# Less is an arc of something else: a pocket's rounded inside corner, a slot end, a fillet.
HOLE_MIN_SWEEP_RAD = 0.97 * 2.0 * math.pi

# The countersink at the mouth of a tapped hole only breaks the thread's first turn: DIN 76-1 sizes it at about 1.05 x the thread's
# nominal diameter, and shop practice countersinks a tapped hole 90 degrees to at most ~1.2 x. A countersunk screw's head is far wider
# than its own thread: ISO 2009 / ISO 7046-1 head diameter dk (actual) M2 3.8, M2.5 4.7, M3 5.5, M4 8.4, M5 9.3, M6 11.3, M8 15.8 mm
# (1.8-2.1 x d), ISO 10642 (hexagon socket) M3 6.72 ... M8 15.96 (2.0-2.24 x d). A clearance hole for such a screw (ISO 273 fine series:
# M2 2.2, M3 3.2, M4 4.3, M8 8.4) falls in the tap-drill band of the next size up (M2.5, M4, M5, M10 here), so measured against that
# larger thread its seat is still >= 1.37 x (M3 head 5.5 on a hole read as M4) and usually 1.5-2.1 x. A countersink whose entry is wider
# than this many times the nominal diameter of the thread a hole's size suggests is a screw-head seat: the hole is a clearance hole, not
# tapped. Between the 1.2 of a tapped hole's chamfer and the 1.37 of the narrowest screw seat.
COUNTERSUNK_SEAT_MIN_RATIO = 1.3

# The shortest thread a tapped hole is given: about one nominal diameter of engagement (Machinery's Handbook, "Length of engagement"
# of tapped holes: 1 x D in steel, 1.5 x D in cast iron, 2 x D in aluminium; an ISO 4032 nut is 0.8-0.9 x d high). A coaxial step at
# a tap-drill size that is shallower than this, over a smaller bore it opens into, is a counterbore (a seat, a recess), not a thread.
MIN_THREAD_ENGAGEMENT_DIAMETERS = 1.0

_THREAD_NOMINAL = re.compile(r"M\s*(\d+(?:\.\d+)?)")


def thread_nominal_mm(spec: Optional[str]) -> Optional[float]:
    """The nominal (major) diameter of a metric thread spec such as "M2.5×0.45"; None when the spec names none."""
    m = _THREAD_NOMINAL.match(spec or "")
    return float(m.group(1)) if m else None


def is_screw_seat(countersink_entry_mm: Optional[float], spec: Optional[str]) -> bool:
    """A countersink of this entry diameter, at the mouth of a hole whose size reads as `spec`, seats a countersunk screw's head
    (COUNTERSUNK_SEAT_MIN_RATIO): the hole is the screw's clearance hole, not a tapped hole."""
    nominal = thread_nominal_mm(spec)
    if not countersink_entry_mm or not nominal:
        return False
    return countersink_entry_mm > COUNTERSUNK_SEAT_MIN_RATIO * nominal


def classify_hole(
    diameter_mm: float, through: bool, full_turn: bool = True, countersink_entry_mm: Optional[float] = None,
) -> Tuple[str, Optional[str], bool]:
    """
    Returns (SimpleHole variant, thread_spec_or_None, is_helicoil) -- variant is
    one of "threaded" / "through" / "blind" (see machining/feature_models.VARIANTS).

    full_turn: the hole's wall goes all the way round its axis. A tap needs a
    round hole, so a hole whose wall is interrupted (closed by a flat: a D bore,
    a double D; opened by a keyway) is never read as threaded: it is plain
    "through" / "blind" whatever its diameter.

    countersink_entry_mm: the entry diameter of the countersink at the hole's
    mouth, when it has one (countersink_mouths). A countersink that seats a
    screw head (is_screw_seat) makes the hole a clearance hole: plain
    "through" / "blind" whatever its diameter.

    Heuristic: holes whose diameter falls within a known tap pre-drill range are
    emitted as variant 'threaded' (confidence 0.55 — geometry only, no PMI to confirm).
    Applies to BOTH blind and through holes: an M4×0.7 tapped-thru hole pre-drills
    at Ø3.3 exactly like a blind one. The old blind-only gate silently dropped
    every through-tapped hole, so drawing-less parts lost all thru-thread cost.

    Known limitation (through holes): tap-drill bands overlap clearance-drill
    sizes of the next thread size down (e.g. M5 tap drill Ø4.2 vs M4 close
    clearance Ø4.3–4.5 in the M5 helicoil band). Confidence stays 0.55 with
    detection='geometry_heuristic'; the backend treats 2D-drawing thread callouts
    as authoritative and only uses these candidates when no drawing exists.

    Helicoil variant flagged separately for the process planner.
    """
    if full_turn:
        for ranges, helicoil in ((TAP_DRILL_RANGES, False), (HELICOIL_DRILL_RANGES, True)):
            for lo, hi, spec in ranges:
                if lo <= diameter_mm <= hi:
                    if is_screw_seat(countersink_entry_mm, spec):
                        return ("through" if through else "blind"), None, False
                    return "threaded", spec, helicoil
    return ("through" if through else "blind"), None, False


# The hole variants a family's recogniser reports that can be a tapped hole: a plain round hole. A countersink, a perforation, a stepped bore
# and a hole the recogniser already threaded are not read again.
THREADABLE_HOLE_VARIANTS = ("through", "blind")
# Holes that are never tapped, and so neither is a plain hole that is one of them (a perforation listed again as through holes) or that one
# of them opens into (the countersink at the mouth of a hole: the hole is a clearance hole for a countersunk screw).
UNTAPPED_HOLE_VARIANTS = ("countersunk", "countersink", "perforated")


def annotate_hole_threads(feature_graph_v2: Optional[Dict[str, Any]], face_neighbours: Optional[Dict[int, set]] = None) -> int:
    """
    The tap-drill check the machining recogniser runs on every hole, for every other family's holes (a casting's, a forging's, a sheet-metal
    part's...): each SimpleHole occurrence of a plain through or blind hole at a tap-drill size is tapped. It gets tapped True, spec (e.g.
    "M3×0.5"), detection "geometry_heuristic" and helicoil_candidate, as a machined hole carries them; its variant is kept (a casting's hole
    stays through or blind, which decides whether it is cast or drilled). The families' hole recognisers report only holes whose wall goes
    all the way round (recognize_holes, the sheet-metal and bar/tube full-circle tests), so the check is run as for a full turn.
    Not tapped either: a hole that is a perforation or a countersunk hole by its own faces, or that a countersink opens into (its wall shares
    an edge with the countersink's cone; face_neighbours, shared.face_attributes.face_neighbours: without it only the shared faces are seen).
    Returns how many occurrences were found tapped. A hole that already carries a thread is left as it is.
    """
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
    """
    Depth-driven machinability annotations shared by all hole emit sites:
      ld_ratio  — depth / diameter
      deep_hole — L/D > 3: standard twist drilling needs peck cycles; > 5 needs
                  parabolic-flute or gun drilling. The process planner uses this
                  to adjust drilling cycle time and flag DFM risk.
    """
    if diameter_mm <= 0 or depth_mm <= 0:
        return
    ld = round(depth_mm / diameter_mm, 2)
    params["ld_ratio"] = ld
    if ld > 3.0:
        params["deep_hole"] = True


def _countersink_hole(cone: Dict, cylinders: List[Dict]) -> Optional[Tuple[Dict, List[Dict]]]:
    """The hole a cone is the mouth of (classify_cone's test), as (its cylinder, the faces of its wall at the cone); None when the
    cone is no countersink."""
    cx, cy, cz = cone["centroid"]
    ref_r = cone.get("max_radius", cone["ref_radius"])
    touching = set(cone["adjacent_faces"]) if cone["concave"] else set()
    holes = [c for c in cylinders if c["kind"] in ("through_hole", "blind_hole") and touching & set(c["face_indices"])]
    for cyl in holes:
        # The hole's stored origin must also lie within 5 mm of the cone's, as it always had to. That is not a measure of
        # the part (the origin is wherever the CAD system put it), but without it every chamfered bore mouth reads as a
        # countersink, and nothing here tells a broken edge from a screw seat yet.
        dcx, dcy, dcz = cyl["centroid"]
        dist = math.sqrt((cx - dcx) ** 2 + (cy - dcy) ** 2 + (cz - dcz) ** 2)
        if dist < 5.0 and cyl["radius"] < ref_r:
            # The hole's wall at the cone: every face of that radius on that axis line the cone touches (one merged face, or
            # the patches of a bore whose faces were not merged). A hole's goes all the way round.
            wall = [c for c in holes if abs(c["radius"] - cyl["radius"]) <= 0.02 + 0.005 * cyl["radius"] and same_axis_line(c, cyl)]
            if sum(c.get("u_range", 2.0 * math.pi) for c in wall) >= HOLE_MIN_SWEEP_RAD:
                return cyl, wall
    return None


# A drill's point: 118 degrees (HSS), 120 to 140 (carbide), up to 141 measured on a model.
DRILL_POINT_HALF_ANGLE_DEG = (55.0, 70.5)


def drill_point_hole(cone: Dict, cylinders: List[Dict]) -> Optional[Dict]:
    """
    The hole a cone is the point of: the cone a drill leaves at the bottom of a blind hole, closed at its tip, or the step it leaves
    where a bigger hole drilled into a smaller one stops. Concave, 110 to 141 degrees included (DRILL_POINT_HALF_ANGLE_DEG), and its wide
    end is the hole's own wall: it touches a hole of its widest radius. A countersink touches its hole at its narrow end instead. None
    when the cone is no drill's point. Such a cone is a face of its hole (made by the drill), not an edge.
    """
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
    """Each drill point (drill_point_hole) is made a face of its hole, in place (the hole feature made from the cylinder names it);
    returns the other cones: the chamfers and countersinks."""
    rest: List[Dict] = []
    for cone in cones:
        hole = drill_point_hole(cone, cylinders)
        if hole is None:
            rest.append(cone)
        else:
            hole["face_indices"] = sorted(set(hole["face_indices"]) | set(cone["face_indices"]))
    return rest


EDGE_BAND_MAX_MM = 6.35   # the widest band an edge tool (a chamfer mill, a corner rounder) cuts in one: cam.generate's EDGE_WIDTH_MAX_MM


def cone_band_mm(cone: Dict) -> float:
    """The width of a cone face along its slope: (widest - narrowest radius) / sin(half angle)."""
    s = math.sin(math.radians(cone.get("half_angle_deg") or 0.0))
    r = cone.get("max_radius", cone["ref_radius"]) - cone.get("min_radius", 0.0)
    return abs(r) / s if s > 1e-6 else float("inf")


def cone_is_surface(cone: Dict, cylinders: List[Dict]) -> bool:
    """A cone wider along its slope than an edge band, and no countersink: a conical surface the part is milled to (a CurvedWall of the
    general face classification), not a chamfer (a housing's 65 degree cone D489 read as one Edge chamfer)."""
    return cone_band_mm(cone) > EDGE_BAND_MAX_MM and _countersink_hole(cone, cylinders) is None


def classify_cone(cone: Dict, cylinders: List[Dict]) -> Tuple[str, Dict, float]:
    """
    A cone is a countersink when it is the mouth of a hole: a concave cone (the
    material is outside it, as it is outside the hole) that touches the hole's
    wall and is wider than the hole. Any other cone is a chamfer: a convex cone
    is the chamfer of the diameter or the boss it is cut on, however near a
    hole's axis it lies (the chamfer of a shoulder on a bored shaft is not a
    countersink of the bore). Returns (Edge variant "countersink"|"chamfer",
    params, confidence).

    cone: as _collect_cones lists it, with "concave" and "adjacent_faces" (the
    faces that share an edge with it); cylinders: as collect_cylinders lists them,
    face patches merged or not.

    The hole is a hole: its wall at the cone goes all the way round (the cylinder
    faces of that radius on that axis line that touch the cone sweep
    HOLE_MIN_SWEEP_RAD together). The quarter cone of a chamfer round a pocket's
    rim, where it runs round the pocket's rounded inside corner, touches a quarter
    cylinder: it is a chamfer, not a countersink.
    """
    cx, cy, cz = cone["centroid"]
    half_angle = cone["half_angle_deg"]
    # The face's real widest radius (its entry), when the collector measured
    # it; RefRadius alone can be the narrow end (see _collect_cones).
    ref_r = cone.get("max_radius", cone["ref_radius"])

    hole = _countersink_hole(cone, cylinders)
    if hole is not None:
        cyl, _wall = hole
        return "countersink", {
            "entry_diameter_mm": round(ref_r * 2.0, 3),
            "bore_diameter_mm": round(cyl["radius"] * 2.0, 3),
            "half_angle_deg": round(half_angle, 1),
            # centroid required by build_machining_feature_graph_v2 to
            # place this feature -- the cone's own centroid, already
            # computed above, was never actually propagated into the
            # returned params before this fix.
            "centroid": (round(cx, 3), round(cy, 3), round(cz, 3)),
        }, 0.78

    return "chamfer", {
        "half_angle_deg": round(half_angle, 1),
        "diameter_mm": round(ref_r * 2.0, 3),
        "centroid": (round(cx, 3), round(cy, 3), round(cz, 3)),
    }, 0.85


def countersink_mouths(cones: List[Dict], cylinders: List[Dict]) -> Dict[int, float]:
    """The entry diameter of the countersink at each hole's mouth, by the face ids of the hole's wall (the countersinks classify_cone
    finds), for classify_hole(countersink_entry_mm=...): a hole a countersink opens into is tapped or a clearance hole by its size."""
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
    """Two cylinders (as collect_cylinders lists them) lie on one axis line: their axes are parallel and the line through one's
    origin passes within 0.02 mm + 0.5 % of its radius of the other's. Patches of one cylinder, and the steps of a stepped bore, do;
    two holes side by side, however close, do not. True when either carries no axis: there is nothing to tell them apart by."""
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
    """
    Identifies counterbore pairs: two coaxial bores where the outer is larger
    and shallower than the inner.

    bore_features: objects with .id/.params (duck-typed -- both machining's
    real MachiningFeature and Sheet Metal's own compatible construction work).
    A bore may carry a thread (params "spec", read from its diameter by
    classify_hole). The outer step of a pair is a counterbore whatever its
    diameter when it is shallower than a thread's minimum engagement
    (MIN_THREAD_ENGAGEMENT_DIAMETERS x the nominal diameter of the thread its
    size suggests); one at least that deep stays the tapped hole it reads as.
    A tapped inner bore is the counterbore's bore: params carry its bore_spec.

    With bore_id_to_cyl the two bores must lie on one axis line
    (same_axis_line) and meet along it (_steps_meet: the shoulder between them
    is all that parts them), not only lie near each other: two holes side by
    side, or two holes drilled from opposite faces on one axis with metal
    between them, are not a counterbore. The cylinders' stored origins are not
    compared: an origin is any point of the axis (a Ø4.5 x 2 counterbore's lay
    8 mm from its Ø2.5 bore's). A cylinder with no axis falls back to the
    origins lying within MAX_COAXIAL_DIST_MM. Each bore is in one counterbore at
    most.

    Returns list of (outer_id, inner_id, params).
    """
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
                    # No axis to compare: the stored origins must lie near each other (an origin is any point of the axis, so
                    # this is only a coarse guard).
                    dist = math.sqrt(sum((a - b) ** 2 for a, b in zip(oc, ic)))
                    if dist > MAX_COAXIAL_DIST_MM:
                        continue
            outer_depth = outer.params["depth_mm"]
            inner_depth = inner.params["depth_mm"]
            if outer_depth >= inner_depth:
                continue
            outer_nominal = thread_nominal_mm(outer.params.get("spec"))
            if outer_nominal and outer_depth >= MIN_THREAD_ENGAGEMENT_DIAMETERS * outer_nominal:
                continue  # deep enough to be the thread its size reads as: a tapped hole over a smaller bore
            params = {
                "counterbore_diameter_mm": od,
                "counterbore_depth_mm": round(outer_depth, 3),
                "bore_diameter_mm": id_,
                "bore_depth_mm": round(inner_depth, 3),
            }
            if inner.params.get("spec"):
                params["bore_spec"] = inner.params["spec"]
            # centroid (the outer/visible bore's position -- where a tool
            # approaches from) is required by build_machining_feature_graph_v2
            # to place this feature; without bore_id_to_cyl there is no real
            # position data to report, so the feature is correctly omitted
            # downstream rather than placed at a fabricated location.
            if oc:
                params["centroid"] = oc
            results.append((outer.id, inner.id, params))
            paired.update((outer.id, inner.id))
    return results


# Two coaxial bores are steps of one hole when their extents along the axis meet to within this: the face bounds they are measured from
# carry the model's tolerance, far below any metal left between two holes.
STEP_GAP_TOLERANCE_MM = 0.05

# A face thinner than this across its narrow side is a sliver the export left between other faces, not a feature: a cylinder this
# short along its axis is no hole, bore or diameter, a recessed floor this narrow is no pocket. It is the height at which a neighbour
# counts as rising above a floor at all (machining/recessed_floor.py _RISE_TOL_MM). The smallest standard milling cutter is 0.25 mm.
SLIVER_MM = 0.02


def _steps_meet(a: Dict, b: Dict) -> bool:
    """Two cylinders on one axis line meet along it: their axial extents (collect_cylinders axial_range, along each one's own axis
    direction) overlap or touch. True when either has no extent recorded."""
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
    """
    Identifies real multi-step hole chains: 3 or more coaxial bores of
    strictly decreasing diameter (step drilling / "Multistep Holemaking" —
    72 real rows in operations_full__operations.csv, spanning both turned
    and milled machine classes). A real generalization of
    detect_counterbores' 2-bore pairing -- exactly-2-bore chains stay
    counterbore's own job; this only claims chains of 3+, and callers must
    run this BEFORE detect_counterbores on the same bore list so a real
    3-step hole isn't ALSO reported as two overlapping 2-way counterbore
    pairs.

    Returns list of (member_ids_shallow_to_deep, params).
    """
    if not bore_id_to_cyl:
        return []

    # Real coaxial grouping: union bores whose centroids sit within the same
    # real tolerance detect_counterbores already uses for "same axis line".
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
        # Diameter is the real, robust ordering signal here -- unlike
        # depth_mm (each bore's own EXPOSED face length, not its cumulative
        # position from the entry, per detect_counterbores' own real
        # observed behavior), diameter monotonically decreases from entry to
        # bottom by definition of a genuine step-drilled sequence.
        ordered = sorted(group, key=lambda f: f.params["diameter_mm"], reverse=True)
        diam_seq = [f.params["diameter_mm"] for f in ordered]
        if len(set(diam_seq)) != len(diam_seq):
            continue  # a real tie means this is not one genuine tapered sequence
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


# ── Geometry utilities ────────────────────────────────────────────────────────


def point_to_axis_distance(
    point: Tuple[float, float, float],
    axis_unit: Tuple[float, float, float],
) -> float:
    """
    Distance from a point to a line through the origin with direction axis_unit.
    Works for arbitrary axis orientation via cross-product magnitude.
    """
    px, py, pz = point
    ax, ay, az = axis_unit
    # |P × axis| where P = point vector, axis = unit vector
    cx = py * az - pz * ay
    cy = pz * ax - px * az
    cz = px * ay - py * ax
    return math.sqrt(cx * cx + cy * cy + cz * cz)


def line_to_axis_distance(
    point: Tuple[float, float, float],
    direction: Tuple[float, float, float],
    axis_unit: Tuple[float, float, float],
) -> float:
    """
    Distance between two lines: one through `point` along the unit vector `direction`, the other
    through the origin along axis_unit. 0 when they meet. Two parallel lines are as far apart as
    any point of one is from the other.
    """
    dx, dy, dz = direction
    ax, ay, az = axis_unit
    # The direction square to both lines: the lines are closest along it.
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
    """
    Angular position (0–360°) of a point projected onto the plane perpendicular
    to axis_unit. Uses a fixed reference vector perpendicular to the axis.
    """
    px, py, pz = point
    ax, ay, az = axis_unit

    # Project point onto plane perpendicular to axis
    dot = px * ax + py * ay + pz * az
    rx = px - dot * ax
    ry = py - dot * ay
    rz = pz - dot * az

    if math.sqrt(rx * rx + ry * ry + rz * rz) < 1e-6:
        return 0.0

    # Build a stable reference vector perpendicular to axis
    if abs(ax) < 0.9:
        ref = (1.0, 0.0, 0.0)
    else:
        ref = (0.0, 1.0, 0.0)
    # Gram-Schmidt: remove axis component from ref
    d = ref[0] * ax + ref[1] * ay + ref[2] * az
    ux = ref[0] - d * ax
    uy = ref[1] - d * ay
    uz = ref[2] - d * az
    un = math.sqrt(ux * ux + uy * uy + uz * uz) or 1.0
    ux, uy, uz = ux / un, uy / un, uz / un

    # Perpendicular reference: v = axis × u
    vx = ay * uz - az * uy
    vy = az * ux - ax * uz
    vz = ax * uy - ay * ux

    cosine = rx * ux + ry * uy + rz * uz
    sine = rx * vx + ry * vy + rz * vz
    angle = math.degrees(math.atan2(sine, cosine))
    return angle % 360.0


def axis_range(bbox: Dict, axis_unit: Tuple[float, float, float]) -> Tuple[float, float]:
    """
    Returns (min, max) of the bounding box corners projected onto the given
    axis unit vector -- the real extreme positions, not just their span.
    """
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
    """
    Returns the extent of the bounding box projected onto the given axis unit vector.
    """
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


# Two axes closer than this are the same line. Far above STEP export
# precision (~1e-6 mm), far below any real off-axis feature.
COAXIAL_TOLERANCE_MM = 0.01


class _Point:
    """The X/Y/Z accessors of a gp_Pnt, for a cylinder location that was fitted rather than read."""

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
    """
    Collects all cylindrical faces and classifies each as:
      external_diameter | offset_profile | through_hole | blind_hole | cross_hole

    Uses face orientation (FORWARD/REVERSED) for external vs internal.
    Uses axis alignment with main_axis for axial vs cross orientation.
    Uses length vs part span for through vs blind discrimination.

    axis_point: a point on the part's own axis, the line along main_axis that distances and
    angles are measured from and a turned diameter lies on. A turned part's is the line it is
    turned about (turning_line_point). Without one the line runs through the centre of the
    bounding box: a reference for a part that has no turning axis (a milled block, a sheet).

    Real, live cross-domain primitive: Sheet Metal
    (sheet_metal/feature_extractor.py, sheet_metal/features/formed_feature.py (stage 1))
    reuses this exact function (previously reached as
    MachiningFeatureRecognizer._collect_cylinders, a Machining-class internal) for
    its own blind_hole classification -- see those modules' own doc
    comments.
    """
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

    # Part span along main axis — used for through vs blind discrimination
    part_span = axis_span(bbox, (ax, ay, az))
    # The part's own axis passes through axis_point or, with none, the bounding-box
    # centre, not the global origin: distances and angles round the axis are measured
    # from there, so a part modelled away from 0,0,0 classifies the same way.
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
        # An analytic cylinder is read as it is. A B-spline (or revolution / extrusion) face is
        # a cylinder only if its own geometry says so (shared/bspline_cylinder.py): some CAD
        # exports write every face, holes included, as B-splines.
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

            # Normalize face axis
            fn = math.sqrt(fx * fx + fy * fy + fz * fz) or 1.0
            fx, fy, fz = fx / fn, fy / fn, fz / fn

            # Alignment with main axis (1.0 = parallel, 0.0 = perpendicular)
            alignment = abs(fx * ax + fy * ay + fz * az)

            # Centroid of cylinder base along main axis
            cx, cy, cz = loc.X(), loc.Y(), loc.Z()
            position = cx * ax + cy * ay + cz * az

            # Distance from the main axis. A cylinder that runs along the axis is as far from it as any
            # point of its own axis is; a cross hole's is measured below, between the two lines.
            from_axis = (cx - ox, cy - oy, cz - oz)
            dist_from_axis = point_to_axis_distance(from_axis, (ax, ay, az))

            # Approximate length from face bounding box
            fbox = Bnd_Box()
            brepbndlib.Add(face, fbox)
            xmin, ymin, zmin, xmax, ymax, zmax = fbox.Get()
            face_span = axis_span(
                {"xmin": xmin, "ymin": ymin, "zmin": zmin,
                 "xmax": xmax, "ymax": ymax, "zmax": zmax},
                (fx, fy, fz),
            )
            if face_span < SLIVER_MM:
                # A band this short along its axis is a sliver the export left between faces: no hole, bore or diameter.
                face_idx += 1
                exp.Next()
                continue
            length = max(face_span, 0.1)
            # Where the face lies along its own axis: what lets two arcs be recognised as the two ends
            # of one slot (they share an axial extent).
            corners = [(x, y, z) for x in (xmin, xmax) for y in (ymin, ymax) for z in (zmin, zmax)]
            projections = [c[0] * fx + c[1] * fy + c[2] * fz for c in corners]
            axial_range = (min(projections), max(projections))

            # Angular position of centroid around main axis (for PCD grouping)
            angle_deg = angle_around_axis(from_axis, (ax, ay, az))

            if alignment >= 0.85:
                # Axially aligned cylinder
                if is_reversed:
                    # Inner surface → bore. Through vs blind from length/span ratio.
                    if part_span > 0 and (length / part_span) > 0.90:
                        kind = "through_hole"
                    else:
                        kind = "blind_hole"
                elif dist_from_axis <= COAXIAL_TOLERANCE_MM:
                    # Convex and on the spindle axis: a turned diameter.
                    kind = "external_diameter"
                else:
                    # Convex, parallel to the axis but off it: a lathe cannot
                    # turn this about the spindle. It is part of a profile
                    # around the axis (gear/spline tooth flank, cam lobe,
                    # boss) — see machining/axigroove.py.
                    kind = "offset_profile"
            else:
                kind = "cross_hole"
                # The stored origin of a cross hole is an arbitrary point of its own axis, so nothing about the
                # hole is read from it (a hole drilled through the main axis was as far from it as that point
                # happened to lie). Its distance is the one between the two lines, 0 when they meet. Its angle
                # round the main axis is that of the middle of its wall; a hole the main axis runs through lies
                # on both sides of it and has none.
                dist_from_axis = line_to_axis_distance(from_axis, (fx, fy, fz), (ax, ay, az))
                along = (axial_range[0] + axial_range[1]) / 2 - (cx * fx + cy * fy + cz * fz)
                middle = (from_axis[0] + along * fx, from_axis[1] + along * fy, from_axis[2] + along * fz)
                on_one_side = point_to_axis_distance(middle, (ax, ay, az)) > radius
                angle_deg = angle_around_axis(middle, (ax, ay, az)) if on_one_side else 0.0

            # Arc extent in the U (angular) direction — 2π = full cylinder.
            # Used by _deduplicate_cylinders to distinguish arc patches of
            # one bore (each ~π/2, total ≈ 2π) from separate holes
            # (each ≈ 2π, total >> 2π).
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
                "face_indices": [face_idx],  # OCC face ordinal — matches face_map in memory_optimizer
            })
        face_idx += 1  # increment for EVERY face, not just cylinders
        exp.Next()

    return results


# Two cylinder axes within this angle run the same way: far above export noise, far below two axes meant to differ.
PARALLEL_AXIS_TOLERANCE_DEG = 0.5


def _analytic_cylinder_faces(shape):
    """Each analytic cylindrical face of the shape: (the face, its axis with one sign, a point on that axis, its radius)."""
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
    """
    The part's dominant cylinder axis, the machining recognizer's turning axis: the direction its outer (convex) cylindrical faces cover the
    most area along. A lathe turns outer diameters, so they decide; the holes (concave faces) decide only between directions the outer faces
    cover equally, and alone on a part with no outer cylinder. Area, not face count: a shaft's few turned diameters outweigh the many small
    faces of its cross holes (Lead Screw side shaft: three diameters and a bore along Y, four cross-hole faces along Z, read as turned about Z).
    The direction is the widest face's own, signed so its first component that is not zero is positive. None when the part has no analytic
    cylindrical face.
    """
    from shared.bspline_cylinder import face_is_internal

    parallel = math.cos(math.radians(PARALLEL_AXIS_TOLERANCE_DEG))
    # One entry per direction: [its widest face's direction, that face's area, outer area, inner area].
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
    """
    A point on the line the part is turned about, for the turning direction `direction` (the dominant cylinder axis): the axis line its
    outer (convex) cylindrical faces along `direction` cover the most area about. Only a cylinder the part is centred in counts (the part's
    centre of mass lies inside it): a turned part's diameters share one line through its mass, while the round of a block's corner and a
    boss beside the middle have lines of their own. None when no outer cylinder qualifies: the part has no turned diameter.

    Read from the surfaces and the solid themselves, so it is the same however the part is meshed and wherever it lies. The centre of the
    bounding box is not: the box of a meshed shape is read from the mesh's nodes (a plain shaft's centre lay 0.02 mm off its axis, farther
    than COAXIAL_TOLERANCE_MM, so it had no turned diameter), and it leaves the axis of any part that is not the same on both sides of it
    (a shaft with a flat along its length, a stepped shaft lying askew in the model).
    """
    from OCC.Core.BRepGProp import brepgprop  # type: ignore
    from OCC.Core.GProp import GProp_GProps  # type: ignore
    from shared.bspline_cylinder import face_is_internal

    parallel = math.cos(math.radians(PARALLEL_AXIS_TOLERANCE_DEG))
    n = math.sqrt(sum(c * c for c in direction)) or 1.0
    direction = (direction[0] / n, direction[1] / n, direction[2] / n)

    def off_line(point, on_line) -> float:
        return point_to_axis_distance((point[0] - on_line[0], point[1] - on_line[1], point[2] - on_line[2]), direction)

    centre = None  # the part's centre of mass, measured for the first outer cylinder along the direction
    lines: List[List[Any]] = []  # one entry per axis line: [a point on it, the outer area about it]
    for face, axis, point, radius in _analytic_cylinder_faces(shape):
        if abs(axis[0] * direction[0] + axis[1] * direction[1] + axis[2] * direction[2]) < parallel or face_is_internal(face, point, axis):
            continue
        if centre is None:
            props = GProp_GProps()
            brepgprop.VolumeProperties(shape, props)
            if props.Mass() <= 0:
                return None  # not a closed solid: it has no centre of mass to be turned about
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
    """The same axis as a unit vector with one sign (its first component that is not zero is positive): an axis has two names, this picks one."""
    n = math.sqrt(axis[0] * axis[0] + axis[1] * axis[1] + axis[2] * axis[2]) or 1.0
    v = [round(c / n, 9) + 0.0 for c in axis]  # + 0.0: a rounded -0.0 becomes 0.0
    sign = next((1.0 if c > 0 else -1.0 for c in v if c != 0.0), 1.0)
    return (v[0] * sign + 0.0, v[1] * sign + 0.0, v[2] * sign + 0.0)


def turned_diameter_count(shape) -> Optional[int]:
    """
    The part's turned outer diameters: convex cylindrical faces on its dominant axis (collect_cylinders' external_diameter). A lathe turns
    a part about such a surface; a part with none (a block whose only round faces are holes and corner rounds) is not turned, however many
    of its holes share one axis. The family classifier's evidence that a part is turned (component_feature_analyzer.detect_part_family).

    None when the part has no analytic cylinder to find its axis by (an export that writes every face as a B-spline): not measured, so the
    classifier does not use it, rather than reading a turned part as having no diameter.
    """
    line = turning_axis(shape)
    return None if line is None else len(line["diameters"])


# A surface lies on the part's envelope when it is this close to it: the model's own precision (as COAXIAL_TOLERANCE_MM) plus the rounding
# an export carries, which grows with the size.
ENVELOPE_TOLERANCE_MM = 0.01
ENVELOPE_TOLERANCE_RATIO = 1e-4


def envelope_tolerance(size_mm: float) -> float:
    """How far from an envelope of this size a surface may be and still lie on it."""
    return ENVELOPE_TOLERANCE_MM + ENVELOPE_TOLERANCE_RATIO * abs(size_mm)


def mesh_nodes(shape) -> List[Tuple[float, float, float]]:
    """Every node of the shape's mesh, in model coordinates. Nodes lie on the surfaces, and every corner of the part is one. A shape that
    was never meshed is meshed as the analysis meshes it (shared/memory_optimizer.py), so calling this earlier changes nothing later."""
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
    """The part's reach from a line (its farthest mesh node): the radius of the smallest round bar, centred on the line, the part is cut from."""
    px, py, pz = point
    return max((point_to_axis_distance((x - px, y - py, z - pz), direction) for x, y, z in nodes), default=0.0)


def turning_axis(shape) -> Optional[Dict[str, Any]]:
    """
    The line the part is turned about and what is turned on it: the dominant cylinder axis, placed on the line the part's outer cylinders
    lie about (turning_line_point), with the outer diameters on that line (collect_cylinders' external_diameter). None when the part has no
    analytic cylinder to find the axis by.

      direction            the dominant cylinder axis (unit vector)
      diameters            every turned outer diameter face, as collect_cylinders lists it; empty when the part has none
      point                a point on the line: the largest turned diameter's own axis; None when the part has no turned diameter
      largest_radius_mm    that diameter's radius; None when the part has no turned diameter
    """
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
    """
    The part's largest turned outer diameter against its swing about the turning axis. A part that lies wholly within its largest turned
    diameter was cut from round bar of that diameter and turned: what the family classifier takes as proof of a turned part, whatever the
    proportions of its box (component_feature_analyzer.detect_part_family). None when the part has no turned outer diameter. `line` is the
    part's turning_axis() when the caller already has it.

      largest_turned_od_mm, swing_diameter_mm    the two diameters
      within                                     the swing is no larger than the turned diameter (to envelope_tolerance)
    """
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
