import pytest

from shared.component_feature_analyzer import detect_part_family


def test_very_flat_bbox_is_sheet_metal():
    family, confidence, _ = detect_part_family(
        bbox_dims=[2.0, 200.0, 300.0], hole_count=5, secondary_features_count=0,
    )
    assert family == "sheet_metal"
    assert confidence > 0.6


def test_zdr90_enclosure_cylindrical_face_dominated():
    family, confidence, _ = detect_part_family(
        bbox_dims=[94.6, 140.0, 182.2],
        hole_count=200,
        secondary_features_count=0,
        cyl_axis_alignment=0.41,
        total_face_count=351,
        large_cyl_count=0,
    )
    assert family == "sheet_metal"


def test_zdr90_bracket_high_absolute_hole_count():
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
        "Motor Bracket regression: high hole_density must override the pocket/large-cyl veto"
    )


def test_large_sheet_metal_box_relaxed_planar_threshold():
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
    family, confidence, reasons = detect_part_family(
        bbox_dims=[25.0, 30.0, 100.0], hole_count=0, secondary_features_count=0,
    )
    assert family == "turned"


def test_thin_shell_with_draft_is_injection_molded():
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


def test_dense_large_cylinder_block_is_not_sheet_metal():
    family, confidence, reasons = detect_part_family(
        bbox_dims=[17.6, 17.6, 3.0],
        hole_count=81,
        secondary_features_count=3,
        cyl_axis_alignment=0.10,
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
    assert family == "milled"


def test_large_cylinder_ratio_veto_does_not_regress_motor_bracket():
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
    family, confidence, _ = detect_part_family(
        bbox_dims=[50.0, 200.0, 220.0],
        hole_count=7,
        secondary_features_count=0,
        cyl_axis_alignment=0.10,
        total_face_count=20,
        large_cyl_count=3,
        pocket_count=0,
    )
    assert family == "sheet_metal"


def test_large_cylinder_ratio_veto_fires_just_over_50_percent():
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
    rod = dict(bbox_dims=[30.0, 30.0, 100.0], hole_count=0, secondary_features_count=0, turned_od_count=1, volume_mm3=70686.0)
    assert detect_part_family(**rod, within_turned_od=True) == detect_part_family(**rod)
    disc = dict(bbox_dims=[20.0, 100.0, 100.0], hole_count=4, secondary_features_count=2, cyl_axis_alignment=0.70, rotational_face_ratio=0.40,
                total_face_count=20, turned_od_count=1, volume_mm3=157080.0)
    assert detect_part_family(**disc, within_turned_od=True) == detect_part_family(**disc)


SHAFT_WITH_CROSS_HOLES = dict(
    bbox_dims=[20.0, 20.0, 80.0], hole_count=5, secondary_features_count=2, cyl_axis_alignment=0.6, rotational_face_ratio=0.71,
    total_face_count=7, large_cyl_count=0, pocket_count=0, volume_mm3=21000.0, turned_od_count=2,
)


def test_a_bar_as_thick_as_it_is_wide_is_not_flat_however_long():
    assert detect_part_family(**SHAFT_WITH_CROSS_HOLES)[0] == "sheet_metal"
    family, _, reasons = detect_part_family(**SHAFT_WITH_CROSS_HOLES, within_turned_od=True)
    assert family == "mill_turn"
    assert not any("sheet metal" in r for r in reasons)
    pin = dict(bbox_dims=[10.0, 10.0, 200.0], hole_count=1, secondary_features_count=0, total_face_count=3, volume_mm3=15700.0, turned_od_count=1)
    assert detect_part_family(**pin)[0] == "sheet_metal"
    assert detect_part_family(**pin, within_turned_od=True)[0] == "turned"


def test_a_flat_disc_within_its_turned_diameter_is_still_judged_by_its_flatness():
    blank = dict(bbox_dims=[2.0, 100.0, 100.0], hole_count=5, secondary_features_count=0, total_face_count=8, volume_mm3=15000.0, turned_od_count=1)
    assert detect_part_family(**blank, within_turned_od=True)[0] == "sheet_metal"


def test_a_shell_within_its_outer_diameter_is_not_taken_for_a_turned_bar():
    shell = dict(bbox_dims=[50.0, 50.0, 100.0], hole_count=2, secondary_features_count=0, total_face_count=4, volume_mm3=22855.0, turned_od_count=1)
    assert detect_part_family(**shell, within_turned_od=True) == detect_part_family(**shell)
    assert detect_part_family(**{**LEAD_SCREW_SHAFT, "volume_mm3": 0.0}, within_turned_od=True)[0] == "milled"


def test_a_block_whose_one_round_face_is_minor_is_milled_not_turned():
    block = dict(bbox_dims=[1060.0, 910.0, 241.0], hole_count=1165, secondary_features_count=1175, cyl_axis_alignment=0.944,
                 rotational_face_ratio=0.477, planar_face_fraction=0.489, total_face_count=2544, large_cyl_count=48, pocket_count=1107,
                 thin_wall_ratio=0.226, volume_mm3=23000662.17, turned_od_count=18, within_turned_od=False)
    assert detect_part_family(**block)[0] == "mill_turn"
    family, _, reasons = detect_part_family(**block, turned_od_swing_ratio=0.458)
    assert family == "milled"
    assert any("46% of the diameter the part sweeps" in r for r in reasons)


def test_a_turned_part_with_lugs_keeps_its_turned_family():
    ring = dict(bbox_dims=[30.0, 130.0, 130.0], hole_count=8, secondary_features_count=4, cyl_axis_alignment=0.9,
                rotational_face_ratio=0.6, total_face_count=60, volume_mm3=150000.0, turned_od_count=3)
    assert detect_part_family(**ring, turned_od_swing_ratio=0.77) == detect_part_family(**ring)
    assert detect_part_family(**ring, turned_od_swing_ratio=1.0) == detect_part_family(**ring)
    assert detect_part_family(**ring)[0] in ("turned", "mill_turn")
