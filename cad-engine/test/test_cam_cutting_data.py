import math

import pytest

from cam.cutting_data import ASSUMPTION, CALCULATED, MACHINE, MAKER, ball_row, chip_thinning, effective_ball_diameter, with_reference
from cam.generate import BALL_DEPTH_MM, CUTTING, FINISH_FZ, LEAVE_XY_MM, Planner, _by_diameter, limit_sources

STEEL_REF = {
    "material_class": "mild_steel",
    "milling": {"material": "STEEL-LOW & MEDIUM STRENGTH WROUGHT", "vc_min": 60, "vc_max": 120, "fz_min": 0.08, "fz_max": 0.1},
    "drilling": {"material": "STEEL-LOW & MEDIUM STRENGTH WROUGHT", "vc_min": 9, "vc_max": 25,
                 "feeds": [[3, 0.1], [6, 0.1], [9, 0.23], [13, 0.28], [16, 0.33], [19, 0.38]]},
    "tapping": {"group": "Mild steels", "vc_min": 11, "vc_max": 12},
    "ball_nose": [{"teeth": 4, "d_min": 0, "d_max": 4.76, "vc": 161.5, "fz": 0.0254},
                  {"teeth": 4, "d_min": 4.76, "d_max": 12.0, "vc": 150.0, "fz": 0.05}],
}


def by_value(sources):
    return {s["value"]: s for s in sources}


class TestWithReference:
    def test_the_data_are_the_tool_makers_whatever_the_reference_states(self):
        cut, _ = with_reference(CUTTING["steel"], STEEL_REF, "steel")
        for key in ("vc", "face_vc", "fz", "face_fz", "drill_vc", "drill_f", "tap_vc"):
            assert cut[key] == CUTTING["steel"][key]
        assert "fz_max" not in cut

    def test_a_figure_above_the_reference_range_is_marked_to_be_checked_and_says_both(self):
        _, sources = with_reference(CUTTING["steel"], STEEL_REF, "steel")
        s = by_value(sources)
        speed = s["End mill cutting speed"]
        assert (speed["figure"], speed["basis"], speed["check"]) == ("152 m/min", MAKER, True)
        assert "60 to 120 m/min" in speed["source"] and "tblMillingConditions" in speed["source"] and "above it" in speed["source"]
        assert s["Drill cutting speed"]["check"] is True and "9 to 25 m/min" in s["Drill cutting speed"]["source"]
        assert s["Drill feed per revolution"]["check"] is True and "D6" in s["Drill feed per revolution"]["source"]

    def test_a_figure_inside_the_range_is_not_marked(self):
        _, sources = with_reference(CUTTING["steel"], STEEL_REF, "steel")
        tap = by_value(sources)["Tap cutting speed"]
        assert tap["check"] is False and tap["basis"] == MAKER and "11 to 12 m/min" in tap["source"] and "above" not in tap["source"]

    def test_a_ball_nose_takes_the_tool_makers_own_table_the_workbook_holds(self):
        cut, sources = with_reference(CUTTING["steel"], STEEL_REF, "steel")
        assert [r["d_max"] for r in cut["ball"]] == [4.76, 12.0]
        assert by_value(sources)["Ball nose speed and feed"]["basis"] == MAKER
        assert "tblBallNoseCutData" in by_value(sources)["Ball nose speed and feed"]["source"]

    def test_with_no_reference_each_source_says_the_reference_has_no_row_and_nothing_is_marked(self):
        cut, sources = with_reference(CUTTING["aluminium"], None, "aluminium")
        assert {k: cut[k] for k in CUTTING["aluminium"]} == CUTTING["aluminium"]
        assert "ball" not in cut
        assert all(s["basis"] == MAKER and not s.get("check") for s in sources)
        assert all("no row" in s["source"] for s in sources)

    def test_the_tool_makers_table_itself_is_not_changed(self):
        before = repr(CUTTING["steel"])
        with_reference(CUTTING["steel"], STEEL_REF, "steel")
        assert repr(CUTTING["steel"]) == before

    def test_rows_that_state_no_number_are_passed_over(self):
        cut, sources = with_reference(CUTTING["steel"], {"milling": {"vc_max": "n/a", "fz_max": None}, "drilling": {"feeds": [["x", 1]]},
                                                         "ball_nose": [{"vc": 0, "fz": 1, "d_max": 5}]}, "steel")
        assert "ball" not in cut
        assert not by_value(sources)["End mill cutting speed"].get("check")


class TestLimitSources:
    def test_the_machine_and_the_feature_limits_are_listed_with_what_each_rests_on(self):
        s = by_value(limit_sources(430.0, 22.4, True, "steel"))
        assert s["Roughing removal limit"]["basis"] == CALCULATED and "22.4 kW" in s["Roughing removal limit"]["source"]
        assert s["Spindle torque"]["basis"] == ASSUMPTION and s["Spindle torque"]["figure"] == "not checked"
        assert s["Long tool reach"]["basis"] == ASSUMPTION and "up to 4 x D feed 85%" in s["Long tool reach"]["source"]
        assert s["Deep holes"]["basis"] == MAKER
        assert s["Finishing feed per tooth"]["basis"] == CALCULATED
        assert s["Ball nose spindle speed"]["basis"] == CALCULATED and "effective cutting diameter" in s["Ball nose spindle speed"]["source"]
        assert s["Ball nose spindle speed"]["figure"] == "by each surface's slope"

    def test_an_assumed_spindle_power_makes_the_removal_limit_an_assumption(self):
        s = by_value(limit_sources(290.0, 15.0, False, "aluminium"))
        assert s["Roughing removal limit"]["basis"] == ASSUMPTION and "assumed" in s["Roughing removal limit"]["source"]


class TestChipThinning:
    def test_a_half_diameter_cut_or_wider_takes_the_feed_as_it_is(self):
        assert chip_thinning(5.0, 10.0) == 1.0 and chip_thinning(8.0, 10.0) == 1.0 and chip_thinning(0.0, 10.0) == 1.0

    def test_a_lighter_cut_takes_more_feed_for_the_same_chip(self):
        assert chip_thinning(3.0, 10.0) == pytest.approx(1 / math.sqrt(1 - 0.4 ** 2))
        assert chip_thinning(1.0, 10.0) == pytest.approx(1 / 0.6)
        assert chip_thinning(0.3, 8.0) > 2.5


class TestPlannerRates:
    def planner(self, group="steel", reference=STEEL_REF):
        cut, _ = with_reference(CUTTING[group], reference, group)
        return Planner(cut, max_rpm=12000.0, max_feed=20000.0)

    def test_an_end_mill_turns_at_the_tool_makers_speed(self):
        t = self.planner().rates("end", 16.0)
        assert t.vc == pytest.approx(152.0, abs=0.2)
        assert t.rpm == round(152.0 * 1000 / (math.pi * 16.0))

    def test_a_finishing_pass_feeds_for_its_thin_chip_but_never_above_the_roughing_feed_per_tooth(self):
        p = self.planner()
        rough = _by_diameter(p.cut["fz"], 8.0)
        finish = p.rates("finish", 8.0)
        assert chip_thinning(LEAVE_XY_MM, 8.0) * FINISH_FZ > 1.0
        assert finish.fz == pytest.approx(rough, abs=1e-3)
        assert finish.feed == pytest.approx(finish.rpm * rough * finish.teeth, rel=0.02)

    def test_a_roughing_stepover_under_half_the_cutter_feeds_more_for_the_same_chip(self):
        t = self.planner("titanium", None).rates("end", 10.0)
        assert CUTTING["titanium"]["ae"] == 0.3
        assert t.fz == pytest.approx(0.047 * chip_thinning(3.0, 10.0), abs=1e-3)
        assert self.planner("steel", None).rates("end", 10.0).fz == pytest.approx(0.056, abs=1e-3)

    def test_a_ball_nose_takes_its_own_row_and_turns_at_its_speed_on_the_diameter_it_cuts_on(self):
        p = Planner(with_reference(CUTTING["steel"], STEEL_REF, "steel")[0], max_rpm=40000.0, max_feed=50000.0)
        large = p.rates("ball", 10.0)
        cuts_on = effective_ball_diameter(10.0, BALL_DEPTH_MM)
        assert cuts_on == pytest.approx(2 * math.sqrt(0.3 * 9.7))
        assert (large.teeth, large.fz) == (4, 0.05)
        assert large.rpm == round(150.0 * 1000 / (math.pi * cuts_on))
        assert large.feed == pytest.approx(large.rpm * 0.05 * 4, abs=1)
        assert ball_row(p.cut, 30.0)["d_max"] == 12.0

    def test_the_machines_top_speed_holds_a_ball_nose_as_any_tool(self):
        t = self.planner().rates("ball", 10.0)
        assert t.rpm == 12000 and t.feed == pytest.approx(12000 * 0.05 * 4, abs=1)

    def test_with_no_reference_a_ball_nose_runs_at_the_end_mills_data_on_the_diameter_it_cuts_on(self):
        t = Planner(with_reference(CUTTING["steel"], None, "steel")[0], max_rpm=40000.0, max_feed=50000.0).rates("ball", 10.0)
        assert t.teeth == 2 and t.fz == pytest.approx(_by_diameter(CUTTING["steel"]["fz"], 10.0) * FINISH_FZ, abs=1e-3)
        assert t.rpm == round(152.0 * 1000 / (math.pi * effective_ball_diameter(10.0, BALL_DEPTH_MM)))


def test_a_ball_cuts_on_its_whole_diameter_from_half_of_it_down():
    assert effective_ball_diameter(10.0, 5.0) == pytest.approx(10.0) and effective_ball_diameter(10.0, 8.0) == pytest.approx(10.0)
    assert effective_ball_diameter(10.0, 0.0) == 10.0
    assert effective_ball_diameter(10.0, 1.0) == pytest.approx(6.0)


def test_a_sloped_surface_is_cut_further_up_the_ball():
    flat = effective_ball_diameter(10.0, 0.3)
    assert flat == pytest.approx(2 * math.sqrt(0.3 * 9.7))
    leaning = [effective_ball_diameter(10.0, 0.3, math.radians(a)) for a in (0, 15, 30, 45, 60, 90)]
    assert leaning == sorted(leaning) and leaning[0] == pytest.approx(flat)
    assert leaning[3] == pytest.approx(10.0 * math.sin(math.radians(45) + math.acos(1 - 0.06)))
    assert leaning[-1] == pytest.approx(10.0) and effective_ball_diameter(10.0, 0.3, math.radians(80)) == pytest.approx(10.0)


class TestBallOnASlope:
    def planner(self, top):
        return Planner(with_reference(CUTTING["steel"], STEEL_REF, "steel")[0], max_rpm=top, max_feed=50000.0)

    def test_a_steep_surface_turns_the_ball_at_its_nominal_diameters_speed(self):
        p = self.planner(40000.0)
        flat_rpm = p.rates("ball", 10.0).rpm
        assert p.ball_slope_share(10.0, 0.0) == 1.0
        assert flat_rpm * p.ball_slope_share(10.0, math.pi / 2) == pytest.approx(150.0 * 1000 / (math.pi * 10.0), rel=1e-3)
        shares = [p.ball_slope_share(10.0, math.radians(a)) for a in (0, 20, 45, 70, 90)]
        assert shares == sorted(shares, reverse=True) and shares[-1] < 0.4

    def test_a_machine_whose_top_speed_holds_the_ball_everywhere_makes_no_difference_of_the_slope(self):
        p = self.planner(3000.0)
        assert p.rates("ball", 10.0).rpm == 3000
        assert p.ball_slope_share(10.0, math.pi / 2) == 1.0

    def test_the_semi_finishing_feed_is_the_tool_makers_own_where_it_states_one(self):
        with_row, without = self.planner(12000.0), Planner(with_reference(CUTTING["steel"], None, "steel")[0], 12000.0, 50000.0)
        t = with_row.rates("ball", 10.0)
        assert with_row.semi_finish_feed(t) == t.feed
        u = without.rates("ball", 10.0)
        assert without.semi_finish_feed(u) == pytest.approx(u.feed / FINISH_FZ)


class TestSpindleSpeedFromTheFormula:
    def test_every_tool_turns_at_1000_vc_over_pi_d_held_to_the_machines_top_speed(self):
        cut = CUTTING["aluminium"]
        for top in (10000.0, 20000.0, 40000.0):
            p = Planner(cut, max_rpm=top, max_feed=50000.0)
            for kind, d, vc in (("end", 12.0, cut["vc"]), ("end", 40.0, cut["vc"]), ("face", 50.0, cut["face_vc"]),
                                ("drill", 8.5, cut["drill_vc"]), ("spot", 10.0, cut["drill_vc"])):
                t = p.rates(kind, d)
                formula = vc * 1000.0 / (math.pi * d)
                assert t.rpm_wanted == pytest.approx(formula, abs=0.5), (kind, d, top)
                assert t.rpm == pytest.approx(min(top, formula), abs=0.5), (kind, d, top)

    def test_a_cutter_the_machine_does_not_hold_turns_at_the_formula_not_at_the_top_speed(self):
        p = Planner(CUTTING["aluminium"], max_rpm=10000.0, max_feed=50000.0)
        big = p.rates("end", 40.0)
        assert big.rpm < 10000.0 * 0.6 and big.rpm == big.rpm_wanted

    def test_a_tap_is_held_to_the_rigid_tapping_limit_and_states_what_the_formula_gave(self):
        p = Planner(CUTTING["aluminium"], max_rpm=20000.0, max_feed=50000.0)
        t = p.rates("tap", 2.5, pitch=0.45)
        assert t.rpm == pytest.approx(min(3000.0, CUTTING["aluminium"]["tap_vc"] * 1000.0 / (math.pi * 2.5)), abs=0.5)
        assert t.rpm_wanted >= t.rpm


def test_the_labels_are_the_apps():
    assert {MAKER, MACHINE, ASSUMPTION, CALCULATED} == {"manufacturer", "machine_data", "assumption", "calculated"}
