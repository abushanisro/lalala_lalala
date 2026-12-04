"""
Regression tests for detect_part_family() — a pure function over pre-extracted
geometric signals (no OCC/B-Rep dependency in this function itself; the real
B-Rep extraction that produces these signal values happens elsewhere).

Every case below is taken directly from detect_part_family()'s own docstring/
inline comments, which cite the real part each threshold was tuned against
(ZDR90 enclosure, a Motor Bracket regression, a 300x300x140mm sheet metal box).
These exist so a rewrite of the classifier's MECHANISM (sequential gate-and-
stop -> scored comparison, 2026-09-10) cannot silently regress a
previously-fixed real misclassification, even though the internal structure
changes completely.
"""

import pytest

from shared.component_feature_analyzer import detect_part_family


def test_very_flat_bbox_is_sheet_metal():
    # Gate 0: flatness < 0.15 is an overwhelming sheet-metal signal on its own
    # (a thin flat plate/panel with no other counter-evidence).
    family, confidence, _ = detect_part_family(
        bbox_dims=[2.0, 200.0, 300.0], hole_count=5, secondary_features_count=0,
    )
    assert family == "sheet_metal"
    assert confidence > 0.6


def test_zdr90_enclosure_cylindrical_face_dominated():
    # Cited: "ZDR90 enclosure: hole_density=0.57, flatness=0.52, cyl_alignment=0.41 -> fires here"
    family, confidence, _ = detect_part_family(
        bbox_dims=[94.6, 140.0, 182.2],
        hole_count=200,
        secondary_features_count=0,
        cyl_axis_alignment=0.41,
        total_face_count=351,  # hole_count / total_face_count ~= 0.57
        large_cyl_count=0,
    )
    assert family == "sheet_metal"


def test_zdr90_bracket_high_absolute_hole_count():
    # Cited: "ZDR90 bracket: 94.6 / 182.2 = 0.52" (gate 1b-abs, flatness < 0.60, hole_count > 20)
    family, confidence, _ = detect_part_family(
        bbox_dims=[94.6, 140.0, 182.2],
        hole_count=25,
        secondary_features_count=0,
        cyl_axis_alignment=0.20,
        total_face_count=100,
        large_cyl_count=0,
        pocket_count=0,
    )
    assert family == "sheet_metal"


def test_motor_bracket_hole_density_overrides_pocket_veto():
    # Cited Motor Bracket regression: bbox 135x165.5x70, 15 holes incl. Ø58x2 +
    # Ø70x1 motor-shaft clearance, only 26 total faces, ~9 "pockets" (bend-relief
    # artifacts, not real machined pockets). hole_density = 15/26 ~= 0.58 must
    # override the pocket veto (pocket_count > 2) and the part must NOT fall
    # through to mill_turn.
    family, confidence, _ = detect_part_family(
        bbox_dims=[70.0, 135.0, 165.5],
        hole_count=15,
        secondary_features_count=0,
        cyl_axis_alignment=0.55,  # would look rotational without the override
        total_face_count=26,
        large_cyl_count=1,  # the Ø70 motor-shaft clearance hole
        pocket_count=9,
    )
    assert family == "sheet_metal", (
        "Motor Bracket regression: high hole_density must override the pocket/large-cyl veto"
    )


def test_large_sheet_metal_box_relaxed_planar_threshold():
    # Cited: "a 300x300x140mm sheet metal box has flatness=0.47 but is clearly
    # sheet metal — the original 0.35 cutoff was too tight" (gate 1c, threshold 0.48).
    family, confidence, _ = detect_part_family(
        bbox_dims=[140.0, 300.0, 300.0],
        hole_count=3,
        secondary_features_count=0,
        cyl_axis_alignment=0.10,
        planar_face_fraction=0.75,
        total_face_count=40,
        large_cyl_count=0,
        pocket_count=0,
    )
    assert family == "sheet_metal"


def test_disc_flange_is_cnc_turned():
    family, confidence, reasons = detect_part_family(
        bbox_dims=[20.0, 100.0, 100.0],
        hole_count=4,
        secondary_features_count=0,
        cyl_axis_alignment=0.70,
        rotational_face_ratio=0.40,
        total_face_count=20,
    )
    assert family == "turned"


def test_disc_flange_with_secondary_features_is_mill_turn():
    family, confidence, reasons = detect_part_family(
        bbox_dims=[20.0, 100.0, 100.0],
        hole_count=4,
        secondary_features_count=2,
        cyl_axis_alignment=0.70,
        rotational_face_ratio=0.40,
        total_face_count=20,
    )
    assert family == "mill_turn"


def test_elongated_rod_is_cnc_turned():
    # flatness = 25/100 = 0.25 (must clear the elongation gate's flatness > 0.20
    # floor), elongation = 100/30 = 3.33 (> 2.5).
    family, confidence, reasons = detect_part_family(
        bbox_dims=[25.0, 30.0, 100.0], hole_count=0, secondary_features_count=0,
    )
    assert family == "turned"


def test_thin_shell_with_draft_is_injection_molded():
    # A molded shell: not flat enough for gate 0, not rotational enough for the
    # disc gates — thin_wall_ratio + draft_face_ratio must fire the IM gate.
    family, confidence, reasons = detect_part_family(
        bbox_dims=[40.0, 80.0, 120.0],
        hole_count=2,
        secondary_features_count=0,
        cyl_axis_alignment=0.20,
        rotational_face_ratio=0.05,
        planar_face_fraction=0.30,
        total_face_count=60,
        large_cyl_count=0,
        pocket_count=4,
        thin_wall_ratio=0.50,
        draft_face_ratio=0.40,
    )
    assert family == "plastic_molded"


def test_thin_shell_with_ribs_no_draft_signal_is_injection_molded():
    # draft_face_ratio starts at 0.0 until the caller computes it — thin_wall_ratio
    # + pocket_count (ribs/bosses) alone must still fire the gate.
    family, confidence, reasons = detect_part_family(
        bbox_dims=[40.0, 80.0, 120.0],
        hole_count=2,
        secondary_features_count=0,
        cyl_axis_alignment=0.20,
        rotational_face_ratio=0.05,
        planar_face_fraction=0.30,
        total_face_count=60,
        large_cyl_count=0,
        pocket_count=4,
        thin_wall_ratio=0.50,
        draft_face_ratio=0.0,
    )
    assert family == "plastic_molded"


def test_no_strong_signal_falls_back_to_cnc_milled():
    family, confidence, reasons = detect_part_family(
        bbox_dims=[50.0, 60.0, 70.0], hole_count=1, secondary_features_count=0,
    )
    assert family == "milled"


def test_insufficient_bbox_data_defaults_to_cnc_milled():
    family, confidence, reasons = detect_part_family(
        bbox_dims=[0.0, 50.0], hole_count=0, secondary_features_count=0,
    )
    assert family == "milled"
    assert confidence == 0.50


# ── The reported live bug: a thin, flat injection-molded shell ──────────────
#
# Real part reported live (2026-09-10): "TERMINAL BOX COVER VP TYPE I", real
# dims 96.5 x 6.0 x 150.0 mm (flatness = 6.0/150.0 = 0.04) — Gate 0 fires
# immediately on flatness alone, before ANY injection-molded signal (draft
# angle, wall-thickness uniformity) is ever consulted, because Gate 0 is a
# single-signal, mechanism-first decision. Any part this thin and flat that
# ALSO carries strong, unambiguous IM counter-evidence (drafted walls,
# multi-bin thin-wall clustering) must not be forced to sheet_metal on
# flatness alone anymore — the classifier must weigh both families' evidence,
# not stop at the first gate reached.
def test_thin_flat_shell_with_strong_draft_signal_is_injection_molded():
    family, confidence, reasons = detect_part_family(
        bbox_dims=[6.0, 96.5, 150.0],
        hole_count=42,
        secondary_features_count=0,
        cyl_axis_alignment=0.10,
        total_face_count=90,
        large_cyl_count=0,
        pocket_count=0,
        thin_wall_ratio=0.55,
        draft_face_ratio=0.45,
    )
    assert family == "plastic_molded", (
        "A thin flat shell with strong drafted-wall evidence must not be forced "
        "to sheet_metal by flatness alone"
    )


def test_thin_flat_shell_with_no_im_signal_stays_sheet_metal():
    # Same extreme flatness, but with NONE of the IM counter-evidence supplied
    # (draft_face_ratio/thin_wall_ratio both 0, the honest "caller doesn't
    # compute this yet" default) — must still classify sheet_metal, exactly as
    # today, since there is no real evidence to weigh against flatness.
    family, confidence, reasons = detect_part_family(
        bbox_dims=[6.0, 96.5, 150.0],
        hole_count=42,
        secondary_features_count=0,
        cyl_axis_alignment=0.10,
        total_face_count=90,
        large_cyl_count=0,
        pocket_count=0,
    )
    assert family == "sheet_metal"


# ── The reported live bug: a small machined block, hole-dense but with the
# "holes" themselves being large-radius cylinders, not perforations ─────────
#
# Real part reported live (2026-09-17): 10003.stp, real bbox 17.6 x 17.6 x
# 3.0mm, uploaded into a Sheet Metal Assembly BOM. Real signals from the
# actual log line: hole_count=81, large_cyl_count=80, total_face_count=124
# (hole_density=0.653), flatness=0.17, pocket_count=3, thin_wall_ratio=0.0.
# Misclassified sheet_metal at 0.81 confidence via Gate 1b ("High hole
# density... Perforated sheet metal — hole-dominated topology").
#
# Root cause: sheet_metal_veto's large-cylinder branch only fired when
# hole_density < 0.20 — a guard tuned against a SPARSE part with a few
# oversized holes (the cited motor-bracket case: large_cyl_count=1,
# hole_count=15, ratio ~7%). It had no defense against a DENSE part where
# the large cylinders themselves make up nearly the entire hole count (here,
# 80 of the 81 counted "holes" are large-radius cylindrical faces — ratio
# ~99%) — hole_density=0.653 cleared the >=0.20 bar meant to protect only
# genuinely small perforations, when there were almost no small holes on
# this part at all.
def test_dense_large_cylinder_block_is_not_sheet_metal():
    family, confidence, reasons = detect_part_family(
        bbox_dims=[17.6, 17.6, 3.0],
        hole_count=81,
        secondary_features_count=3,  # pocket_count folded in, as the real caller does
        cyl_axis_alignment=0.10,     # no rotational evidence supplied — isolates the veto fix
        total_face_count=124,
        large_cyl_count=80,
        pocket_count=3,
        thin_wall_ratio=0.0,
    )
    assert family != "sheet_metal", (
        "A part whose 'holes' are ~99% large-radius cylinders (80/81) cannot be "
        "perforated sheet metal regardless of how hole-dense it looks — the veto "
        "must fire on the large-cylinder RATIO, not just on overall hole_density"
    )
    # No rotational or IM evidence supplied (see cyl_axis_alignment/thin_wall_ratio
    # above) — falls through to the honest catch-all, not a fabricated guess.
    assert family == "milled"


def test_large_cylinder_ratio_veto_does_not_regress_motor_bracket():
    # Same shape of evidence as test_motor_bracket_hole_density_overrides_pocket_veto
    # above, re-asserted here to make the new veto branch's boundary explicit:
    # large_cyl_count=1 / hole_count=15 is a ~7% ratio, nowhere near the new
    # 50% threshold, so the original sheet-metal classification must be unchanged.
    family, confidence, _ = detect_part_family(
        bbox_dims=[70.0, 135.0, 165.5],
        hole_count=15,
        secondary_features_count=0,
        cyl_axis_alignment=0.55,
        total_face_count=26,
        large_cyl_count=1,
        pocket_count=9,
    )
    assert family == "sheet_metal", (
        "The new large-cylinder-ratio veto branch must not fire on a low ratio (~7%)"
    )


def test_large_cylinder_ratio_veto_boundary_just_under_50_percent():
    # 3 large cylinders out of 7 holes = ~43%, under the 50% threshold — the
    # ORIGINAL hole_density<0.20 branch also doesn't fire (hole_density here
    # is high), so this part must still classify as sheet metal: proves the
    # new branch has a real, deliberate boundary rather than firing on any
    # nonzero large-cylinder presence.
    family, confidence, _ = detect_part_family(
        bbox_dims=[50.0, 200.0, 220.0],
        hole_count=7,
        secondary_features_count=0,
        cyl_axis_alignment=0.10,
        total_face_count=20,  # hole_density = 7/20 = 0.35
        large_cyl_count=3,    # > 3 required by the veto's outer condition is FALSE here (3 is not > 3)
        pocket_count=0,
    )
    assert family == "sheet_metal"


def test_large_cylinder_ratio_veto_fires_just_over_50_percent():
    # 5 large cylinders out of 9 holes = ~56%, and large_cyl_count=5 > 3 —
    # both conditions of the new branch are satisfied, so the veto must fire
    # even though hole_density (9/20=0.45) is well above the original 0.20 bar.
    family, confidence, reasons = detect_part_family(
        bbox_dims=[17.6, 17.6, 3.0],
        hole_count=9,
        secondary_features_count=0,
        cyl_axis_alignment=0.10,
        total_face_count=20,
        large_cyl_count=5,
        pocket_count=0,
    )
    assert family != "sheet_metal"


# ── A turned part has a turned outer diameter ──────────────────────────────
# R_M-0230-032 lead nut housing (local database, classification signals): a prismatic aluminium block, 30 x 24.5 x 21 mm, with rounded
# corners, a Ø20 bore, a Ø16 counterbore and 8 Ø8 holes all along one axis. The bounding box's mid/max ratio (0.82) and the shared axis of
# those holes read as "rotational", and it was classed mill_turn at 0.75; it has no outer surface a lathe could turn.
LEAD_NUT = dict(
    bbox_dims=[30.0, 24.5, 21.0], hole_count=17, secondary_features_count=5,
    cyl_axis_alignment=0.773, rotational_face_ratio=0.45, planar_face_fraction=0.40, total_face_count=60,
    large_cyl_count=2, pocket_count=0, volume_mm3=5539.5,
)


def test_a_block_with_no_turned_outer_diameter_is_milled_not_mill_turn():
    family, _, reasons = detect_part_family(**LEAD_NUT, turned_od_count=0)
    assert family == "milled"
    assert any("no turned outer diameter" in r for r in reasons)


def test_the_same_signals_with_a_turned_outer_diameter_stay_mill_turn():
    family, _, _ = detect_part_family(**LEAD_NUT, turned_od_count=1)
    assert family == "mill_turn"


def test_an_elongated_bar_with_no_turned_outer_diameter_is_milled():
    family, _, _ = detect_part_family(bbox_dims=[25.0, 30.0, 100.0], hole_count=0, secondary_features_count=0, turned_od_count=0)
    assert family == "milled"


def test_not_measured_keeps_the_rotational_gates_as_they_were():
    family, _, _ = detect_part_family(**LEAD_NUT)
    assert family == "mill_turn"


# ── A part lying within its largest turned diameter is turned ──────────────
# Lead Screw side shaft (classification signals of the real part): Ø14 x 32, three turned diameters, a bore, cross holes and a keyway.
# Two diameters long, so its box is neither a disc (mid/max 0.44) nor a rod (max/mid 2.28): it was milled at 0.65 with its diameters found.
LEAD_SCREW_SHAFT = dict(
    bbox_dims=[32.0, 14.04, 14.0], hole_count=8, secondary_features_count=16,
    cyl_axis_alignment=0.5, rotational_face_ratio=0.286, planar_face_fraction=0.429, total_face_count=28,
    large_cyl_count=3, pocket_count=12, thin_wall_ratio=0.209, volume_mm3=2646.0, turned_od_count=3,
)


def test_a_short_shaft_within_its_largest_turned_diameter_is_mill_turn():
    family, confidence, reasons = detect_part_family(**LEAD_SCREW_SHAFT, within_turned_od=True)
    assert family == "mill_turn"
    assert confidence == 0.72
    assert any("within its largest turned outer diameter" in r for r in reasons)


def test_the_same_shaft_with_no_secondary_feature_is_turned():
    family, confidence, _ = detect_part_family(**{**LEAD_SCREW_SHAFT, "secondary_features_count": 0, "pocket_count": 0}, within_turned_od=True)
    assert (family, confidence) == ("turned", 0.75)


def test_without_that_evidence_the_box_gates_decide_as_before():
    assert detect_part_family(**LEAD_SCREW_SHAFT)[0] == "milled"
    assert detect_part_family(**LEAD_SCREW_SHAFT, within_turned_od=False)[0] == "milled"


def test_a_part_the_box_gates_already_class_keeps_its_result_and_reasons():
    # A Ø30 x 100 rod (max/mid 3.3): the rod gate's verdict, confidence and reasons stand with or without the envelope evidence.
    rod = dict(bbox_dims=[30.0, 30.0, 100.0], hole_count=0, secondary_features_count=0, turned_od_count=1, volume_mm3=70686.0)
    assert detect_part_family(**rod, within_turned_od=True) == detect_part_family(**rod)
    # A Ø100 x 20 flange with secondary features: the disc gate's.
    disc = dict(bbox_dims=[20.0, 100.0, 100.0], hole_count=4, secondary_features_count=2, cyl_axis_alignment=0.70, rotational_face_ratio=0.40,
                total_face_count=20, turned_od_count=1, volume_mm3=157080.0)
    assert detect_part_family(**disc, within_turned_od=True) == detect_part_family(**disc)


# A plain Ø20 x 80 shaft with two cross holes: 7 faces, 5 of them cylindrical (its two diameters count as holes in hole_density). Its box's
# min/max is 0.25, "flat-ish" to the sheet-metal gates, and it read as perforated sheet metal.
SHAFT_WITH_CROSS_HOLES = dict(
    bbox_dims=[20.0, 20.0, 80.0], hole_count=5, secondary_features_count=2, cyl_axis_alignment=0.6, rotational_face_ratio=0.71,
    total_face_count=7, large_cyl_count=0, pocket_count=0, volume_mm3=21000.0, turned_od_count=2,
)


def test_a_bar_as_thick_as_it_is_wide_is_not_flat_however_long():
    assert detect_part_family(**SHAFT_WITH_CROSS_HOLES)[0] == "sheet_metal"
    family, _, reasons = detect_part_family(**SHAFT_WITH_CROSS_HOLES, within_turned_od=True)
    assert family == "mill_turn"
    assert not any("sheet metal" in r for r in reasons)
    # A Ø10 x 200 pin: min/max 0.05 is "very flat" to gate 0.
    pin = dict(bbox_dims=[10.0, 10.0, 200.0], hole_count=1, secondary_features_count=0, total_face_count=3, volume_mm3=15700.0, turned_od_count=1)
    assert detect_part_family(**pin)[0] == "sheet_metal"
    assert detect_part_family(**pin, within_turned_od=True)[0] == "turned"


def test_a_flat_disc_within_its_turned_diameter_is_still_judged_by_its_flatness():
    # Ø100 x 2 with a few holes: a laser-cut blank. Its outline is a turned diameter to the geometry, and it is flat.
    blank = dict(bbox_dims=[2.0, 100.0, 100.0], hole_count=5, secondary_features_count=0, total_face_count=8, volume_mm3=15000.0, turned_od_count=1)
    assert detect_part_family(**blank, within_turned_od=True)[0] == "sheet_metal"


def test_a_shell_within_its_outer_diameter_is_not_taken_for_a_turned_bar():
    # A Ø50 x 100 tube with a 1.5 mm wall fills 9 % of its box: hollow enough to be rolled or drawn from sheet, so the evidence is not used.
    shell = dict(bbox_dims=[50.0, 50.0, 100.0], hole_count=2, secondary_features_count=0, total_face_count=4, volume_mm3=22855.0, turned_od_count=1)
    assert detect_part_family(**shell, within_turned_od=True) == detect_part_family(**shell)
    # With no volume the hollowness is unknown: not used either.
    assert detect_part_family(**{**LEAD_SCREW_SHAFT, "volume_mm3": 0.0}, within_turned_od=True)[0] == "milled"


def test_a_block_whose_one_round_face_is_minor_is_milled_not_turned():
    # A 1060 x 910 x 241 mm block with hundreds of holes on one axis and one 640 mm round boss: the holes make it look rotational, but
    # the boss is 0.46 of the 1400 mm the part sweeps about its axis.
    # The signals are those the analysis measured on such a block.
    block = dict(bbox_dims=[1060.0, 910.0, 241.0], hole_count=1165, secondary_features_count=1175, cyl_axis_alignment=0.944,
                 rotational_face_ratio=0.477, planar_face_fraction=0.489, total_face_count=2544, large_cyl_count=48, pocket_count=1107,
                 thin_wall_ratio=0.226, volume_mm3=23000662.17, turned_od_count=18, within_turned_od=False)
    assert detect_part_family(**block)[0] == "mill_turn"
    family, _, reasons = detect_part_family(**block, turned_od_swing_ratio=0.458)
    assert family == "milled"
    assert any("46% of the diameter the part sweeps" in r for r in reasons)


def test_a_turned_part_with_lugs_keeps_its_turned_family():
    # A 100 mm ring whose lugs reach 130 mm (0.77), and a plain turned part (1.0): the rule does not touch them.
    ring = dict(bbox_dims=[30.0, 130.0, 130.0], hole_count=8, secondary_features_count=4, cyl_axis_alignment=0.9,
                rotational_face_ratio=0.6, total_face_count=60, volume_mm3=150000.0, turned_od_count=3)
    assert detect_part_family(**ring, turned_od_swing_ratio=0.77) == detect_part_family(**ring)
    assert detect_part_family(**ring, turned_od_swing_ratio=1.0) == detect_part_family(**ring)
    assert detect_part_family(**ring)[0] in ("turned", "mill_turn")
