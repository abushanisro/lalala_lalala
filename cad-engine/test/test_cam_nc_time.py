import math

import pytest

from cam.gcode import parse
from cam.motion import MachineLimits, junction_speed, trapezoid_time
from cam.nc_time import nc_program_time

MILL = MachineLimits(rapid_mm_min=6000.0, max_feed_mm_min=10000.0, accel_mm_s2=1000.0, jerk_mm_s3=None,
                     junction_deviation_mm=0.01, tool_change_s=5.0, block_rate_per_s=None)


def approx(v, rel=1e-6, abs_=1e-6):
    return pytest.approx(v, rel=rel, abs=abs_)


class TestMotion:
    def test_a_move_long_enough_to_cruise(self):
        assert trapezoid_time(100, 0, 0, 50, 100) == approx(2.5)

    def test_a_move_too_short_to_reach_its_feed(self):
        assert trapezoid_time(10, 0, 0, 50, 100) == approx(2 * math.sqrt(1000) / 100)

    def test_a_jerk_limit_adds_to_each_acceleration(self):
        assert trapezoid_time(100, 0, 0, 50, 100, 1000) == approx(2.6)

    def test_a_square_corner_by_the_junction_deviation(self):
        assert junction_speed((1, 0, 0), (0, 1, 0), 1000, 0.01) == approx(math.sqrt(24.1421356), rel=1e-6)
        assert junction_speed((1, 0, 0), (1, 0, 0), 1000, 0.01) == math.inf
        assert junction_speed((1, 0, 0), (-1, 0, 0), 1000, 0.01) == 0.0


class TestProgram:
    def test_two_straight_moves_are_one_motion(self):
        r = nc_program_time("G21 G90 G94\nG1 X100 F600\nX200\n", MILL)
        assert r["cutting_s"] == approx(20.01, abs_=1e-3)
        assert r["nominal_s"] == approx(20.0, abs_=1e-3)
        assert r["cutting_mm"] == approx(200)
        assert r["complete"] is True

    def test_a_rapid_moves_each_axis_at_its_own_rate(self):
        r = nc_program_time("G21 G90\nG0 X100 Y50\n", MILL)
        assert r["rapid_s"] == approx(1.1)
        assert r["nominal_s"] == approx(1.0)

    def test_an_arc_is_no_faster_than_its_centripetal_limit(self):
        r = nc_program_time("G21 G90 G17\nG0 X1 Y0\nG2 X1 Y0 I-1 J0 F6000\n", MILL)
        v = math.sqrt(1000)
        expected = 2 * v / 1000 + (2 * math.pi - v * v / 1000) / v
        assert r["cutting_s"] == approx(expected, abs_=1e-3)
        assert r["counts"]["arcs"] == 1
        assert r["cutting_mm"] == approx(2 * math.pi, abs_=1e-3)

    def test_inches_are_read_as_inches(self):
        r = nc_program_time("G20 G90\nG1 X1. F10.\n", MILL)
        assert r["cutting_mm"] == approx(25.4)
        assert r["units"] == "inch"
        assert r["assumptions"] == []

    def test_a_program_that_states_no_units_says_it_was_read_as_mm(self):
        assert nc_program_time("G1 X10 F100\n", MILL)["assumptions"] == ["The program states no units (G20 / G21): read as millimetres."]

    def test_dwells(self):
        assert nc_program_time("G21\nG4 P500\nG4 P1.5\nG4 X2.\n", MILL)["dwell_s"] == approx(4.0)


class TestCycles:
    def test_a_drilling_cycle_at_two_holes(self):
        prog = "G21 G90 G94 G17\nG0 X0 Y0 Z50\nG98 G81 X10 Y0 Z-10 R2 F120\nX20\nG80\n"
        r = nc_program_time(prog, MILL)
        assert r["counts"]["holes"] == 2
        assert r["cutting_mm"] == approx(24)
        assert r["cutting_s"] == approx(2 * (12 / 2 + 2 / 1000))

    def test_a_peck_drilling_cycle(self):
        prog = "G21 G90 G94\nG0 X0 Y0 Z20\nG83 X0 Y0 Z-10 R2 Q4 F100\nG80\n"
        assert nc_program_time(prog, MILL, peck_clearance_mm=0.5)["cutting_mm"] == approx(13)

    def test_tapping_feeds_in_and_out(self):
        prog = "G21 G90 G94\nG0 X0 Y0 Z10\nG99 G84 X0 Y0 Z-8 R2 F150\nG80\n"
        r = nc_program_time(prog, MILL)
        assert r["cutting_mm"] == approx(20)


class TestOperations:
    def test_each_tool_change_starts_an_operation_named_by_the_comments_before_it(self):
        prog = "\n".join([
            "%", "O1000", "(FACE MILL)", "T1 M6", "G21 G90 G94 S3000 M3", "G0 X0 Y0 Z5", "G1 Z0 F500", "X100",
            "(DRILL 6 MM)", "T2 M6", "G0 X10 Y10 Z5", "G98 G81 Z-5 R2 F100", "G80", "M30", "%",
        ])
        r = nc_program_time(prog, MILL)
        assert [o["tool"] for o in r["operations"]] == ["1", "2"]
        assert [o["label"] for o in r["operations"]] == ["FACE MILL", "DRILL 6 MM"]
        assert r["tool_change_s"] == approx(10.0)
        assert r["operations"][1]["tool_change_s"] == approx(5.0)
        assert r["total_s"] == approx(sum(o["total_s"] for o in r["operations"]), abs_=1e-2)
        assert {t["tool"] for t in r["tools"]} == {"1", "2"}
        assert [o["holes"] for o in r["operations"]] == [0, 1]

    def test_calling_the_tool_already_in_the_spindle_takes_no_tool_change(self):
        prog = "\n".join([
            "%", "O1000", "(SEMI-FINISH)", "T8 M06", "G21 G90 G94 S10000 M03", "G0 X0 Y0 Z5", "G1 Z0 F500", "X100", "M05",
            "(FINISH)", "T8 M06", "S10000 M03", "G0 X0 Y5 Z5", "G1 Z0 F500", "X100", "M05",
            "(ROUND EDGES)", "T9 M06", "S10000 M03", "G0 X0 Y10 Z5", "G1 Z0 F500", "X100", "M30", "%",
        ])
        r = nc_program_time(prog, MILL)
        assert [o["tool"] for o in r["operations"]] == ["8", "8", "9"]
        assert [o["label"] for o in r["operations"]] == ["SEMI-FINISH", "FINISH", "ROUND EDGES"]
        assert [o["tool_change_s"] for o in r["operations"]] == [approx(5.0), approx(0.0), approx(5.0)]
        assert r["tool_change_s"] == approx(10.0)
        assert r["counts"]["tool_changes"] == 2
        assert r["total_s"] == approx(sum(o["total_s"] for o in r["operations"]), abs_=1e-2)

    def test_each_operation_states_the_feed_and_speed_it_cuts_most_of_its_length_at(self):
        prog = "\n".join([
            "%", "(ROUGH D3)", "T6 M06", "G21 G90 G94 S10000 M03", "G0 X0 Y0 Z5", "G1 Z-2 F128", "S7500", "G1 X20 F428", "Y20", "M05",
            "(DRILL)", "T13 M06", "S6000 M03", "G0 X10 Y10 Z5", "G98 G81 Z-10 R2 F900", "G80", "M30", "%",
        ])
        r = nc_program_time(prog, MILL)
        assert [(o["feed_mm_min"], o["rpm"]) for o in r["operations"]] == [(428, 7500), (900, 6000)]

    def test_an_operation_with_no_cut_states_no_feed_or_speed(self):
        r = nc_program_time("\n".join(["(MOVE)", "T1 M6", "G21 G90 S3000 M3", "G0 X0 Y0 Z5", "X50", "M30"]), MILL)
        assert (r["operations"][0]["feed_mm_min"], r["operations"][0]["rpm"]) == (None, None)

    def test_each_operation_counts_the_holes_its_drilling_cycles_make(self):
        prog = "\n".join([
            "(SPOT)", "T1 M6", "G21 G90 G94 S3000 M3", "G0 X0 Y0 Z5", "G98 G81 X10 Y0 Z-1 R2 F100", "X20", "X30", "G80",
            "(DRILL D4)", "T2 M6", "G0 X10 Y0 Z5", "G98 G83 X10 Y0 Z-12 R2 Q4 F100", "X20", "G80", "M30",
        ])
        r = nc_program_time(prog, MILL)
        assert [o["holes"] for o in r["operations"]] == [3, 2]
        assert r["counts"]["holes"] == 5

    def test_what_is_not_read_makes_the_time_incomplete_and_says_why(self):
        r = nc_program_time("G21\nG1 X10 F100\nM98 P1234\n#100=5\n", MILL)
        assert r["complete"] is False
        assert {w["code"] for w in r["warnings"]} == {"subprogram", "macro"}


class TestLathe:
    def test_constant_surface_speed_and_feed_per_revolution(self):
        prog = "G21 G18 G99\nG50 S3000\nG96 S100 M3\nG0 X50 Z2\nG1 Z-38 F0.2\n"
        parsed = parse(prog, "lathe")
        feed = [s for s in parsed.steps if getattr(s, "kind", None) == "feed"][0]
        assert feed.feed == approx(0.2 * 100000 / (math.pi * 50), rel=1e-9)
        assert feed.length == approx(40)

    def test_a_turret_index_is_a_new_operation_and_a_roughing_cycle_is_not_read(self):
        r = nc_program_time("G21 G18 G99\n(ROUGH)\nT0101\nG97 S1000 M3\nG0 X40 Z2\nG71 U2 R0.5\n(FINISH)\nT0202\nG1 Z-10 F0.1\n", MILL, kind="lathe")
        assert [o["label"] for o in r["operations"]] == ["ROUGH", "FINISH"]
        assert r["complete"] is False


class TestSpindleLimit:

    PROG = "G21 G90 G94\nT1 M6\nS12000 M3\nG1 X100 F1200\nX200\n"

    def test_no_limit_or_a_faster_machine_times_the_program_as_written(self):
        written = nc_program_time(self.PROG, MILL)
        assert nc_program_time(self.PROG, MILL, spindle_limit_rpm=15000)["cutting_s"] == approx(written["cutting_s"])
        assert not any(w["code"] == "spindle_limit" for w in written["warnings"])

    def test_a_slower_spindle_slows_the_feed_in_proportion_and_says_so(self):
        held = nc_program_time(self.PROG, MILL, spindle_limit_rpm=8000)
        written = nc_program_time(self.PROG, MILL)
        assert held["cutting_s"] > written["cutting_s"] * 1.45
        assert held["cutting_s"] == approx(200 / 800 * 60, rel=0.01)
        assert any(w["code"] == "spindle_limit" for w in held["warnings"])
        assert held["complete"] is True

    def test_a_lathes_live_tool_programs_are_held_to_the_live_tool_spindle_and_its_turning_to_the_main_spindle(self):
        live = "%\nO0003 (LIVE TOOL 1 - TOP)\nG21 G90 G94\nT1 M6\nS10000 M3\nG1 X100 F3000\nX200\n"
        main_only = nc_program_time(live, MILL, kind="lathe", spindle_limit_rpm=5000)
        with_live = nc_program_time(live, MILL, kind="lathe", spindle_limit_rpm=5000, live_limit_rpm=10000)
        as_written = nc_program_time(live, MILL, kind="lathe")
        assert with_live["cutting_s"] == approx(as_written["cutting_s"])
        assert not any(w["code"] == "spindle_limit" for w in with_live["warnings"])
        assert main_only["cutting_s"] > as_written["cutting_s"] * 1.9
        slower_live = nc_program_time(live, MILL, kind="lathe", spindle_limit_rpm=5000, live_limit_rpm=2500)
        assert slower_live["cutting_s"] > main_only["cutting_s"] * 1.9
        turning = "G21 G18 G97\nT0101\nS8000 M3\nG98\nG1 Z-100 F800\n"
        assert nc_program_time(turning, MILL, kind="lathe", spindle_limit_rpm=4000, live_limit_rpm=12000)["cutting_s"] == approx(
            nc_program_time(turning, MILL, kind="lathe", spindle_limit_rpm=4000)["cutting_s"])

    def test_tapping_keeps_its_pitch(self):
        prog = "G21 G90 G94\nT1 M6\nS1000 M3\nG0 X0 Y0 Z5\nG84 X0 Y0 Z-20 R2 F1250\nG80\n"
        written = parse(prog, "mill")
        held = parse(prog, "mill", spindle_limit_rpm=500)
        feeds = lambda p: sorted({round(m.feed, 3) for m in p.steps if getattr(m, "feed", None)})
        assert feeds(written) == [1250.0]
        assert feeds(held) == [625.0]


class TestRoute:

    @pytest.fixture(scope="class")
    @classmethod
    def client(cls):
        from fastapi.testclient import TestClient
        import main
        main.limiter.enabled = False
        yield TestClient(main.app), main
        main.limiter.enabled = True

    @staticmethod
    def machine(**over):
        import json as _json
        return _json.dumps({"rapid_mm_min": 6000, "max_feed_mm_min": 10000, "accel_mm_s2": 1000, "junction_deviation_mm": 0.01,
                            "tool_change_s": 5, **over})

    def post(self, client, body=b"G21 G90 G94\nG1 X100 F600\nX200\n", headers=None, **form):
        test_client, main = client
        data = {"machine": self.machine(), **form}
        return test_client.post("/cam/nc-time", headers={"X-API-Key": main._CAD_API_KEY} if headers is None else headers,
                                data=data, files={"program": ("part.nc", body, "text/plain")})

    def test_times_a_program(self, client):
        r = self.post(client)
        assert r.status_code == 200
        assert r.json()["cutting_s"] == approx(20.01, abs_=1e-3)
        assert r.json()["version"] == "nc-time-9"

    def test_refuses_without_the_key(self, client):
        assert self.post(client, headers={}).status_code in (401, 403)

    def test_refuses_a_machine_without_its_dynamics_and_a_wrong_kind(self, client):
        assert self.post(client, machine='{"rapid_mm_min": 6000}').status_code == 422
        assert self.post(client, machine=self.machine(accel_mm_s2=0)).status_code == 422
        assert self.post(client, kind="laser").status_code == 422

    def test_refuses_a_binary_file(self, client):
        assert self.post(client, body=b"\x00\x01binary").status_code == 422

    def test_takes_the_machines_spindle_limit(self, client):
        body = b"G21 G90 G94\nS12000 M3\nG1 X100 F1200\nX200\n"
        written = self.post(client, body=body).json()["cutting_s"]
        held = self.post(client, body=body, spindle_limit_rpm="6000")
        assert held.status_code == 200
        assert held.json()["cutting_s"] > written * 1.9
        assert self.post(client, body=body, spindle_limit_rpm="0").status_code == 422


class TestTimesRoute:

    @pytest.fixture(scope="class")
    @classmethod
    def client(cls):
        from fastapi.testclient import TestClient
        import main
        main.limiter.enabled = False
        yield TestClient(main.app), main
        main.limiter.enabled = True

    LIMITS = {"rapid_mm_min": 6000, "max_feed_mm_min": 10000, "accel_mm_s2": 1000, "junction_deviation_mm": 0.01, "tool_change_s": 5}

    def post(self, client, machines, bodies=(b"G21 G90 G94\nS12000 M3\nG1 X100 F1200\nX200\n", b"G21 G90 G94\nG1 X50 F600\n")):
        import json as _json
        test_client, main = client
        files = [("programs", (f"p{i}.nc", b, "text/plain")) for i, b in enumerate(bodies)]
        return test_client.post("/cam/nc-times", headers={"X-API-Key": main._CAD_API_KEY},
                                data={"machines": machines if isinstance(machines, str) else _json.dumps(machines)}, files=files)

    def test_every_program_on_every_machine_as_one_call_would_time_it(self, client):
        r = self.post(client, [{"key": "fast", "limits": self.LIMITS}, {"key": "slow", "limits": self.LIMITS, "spindle_limit_rpm": 6000}])
        assert r.status_code == 200
        progs = r.json()["programs"]
        assert [p["name"] for p in progs] == ["p0.nc", "p1.nc"]
        first = progs[0]["times"]
        assert first["slow"]["cutting_s"] > first["fast"]["cutting_s"] * 1.9
        single = nc_program_time("G21 G90 G94\nS12000 M3\nG1 X100 F1200\nX200\n", MILL)
        assert first["fast"]["cutting_s"] == approx(single["cutting_s"])
        assert progs[1]["times"]["slow"]["cutting_s"] == approx(progs[1]["times"]["fast"]["cutting_s"])

    def test_a_machine_with_a_live_tool_spindle_times_milling_at_it(self, client):
        r = self.post(client, [{"key": "lathe", "limits": self.LIMITS, "spindle_limit_rpm": 3000},
                               {"key": "live", "limits": self.LIMITS, "spindle_limit_rpm": 3000, "live_limit_rpm": 12000}])
        assert r.status_code == 200
        first = r.json()["programs"][0]["times"]
        assert first["lathe"]["cutting_s"] > first["live"]["cutting_s"] * 3.9
        assert self.post(client, [{"key": "a", "limits": self.LIMITS, "live_limit_rpm": 0}]).status_code == 422

    def test_refuses_bad_machines(self, client):
        assert self.post(client, "not json").status_code == 422
        assert self.post(client, [{"key": "a", "limits": {"rapid_mm_min": 1}}]).status_code == 422
        assert self.post(client, [{"key": "a", "limits": self.LIMITS}, {"key": "a", "limits": self.LIMITS}]).status_code == 422
        assert self.post(client, [{"key": "a", "limits": self.LIMITS, "spindle_limit_rpm": 0}]).status_code == 422
        assert self.post(client, []).status_code == 422


class TestToolpathsRoute:

    @pytest.fixture(scope="class")
    @classmethod
    def client(cls):
        from fastapi.testclient import TestClient
        import main
        main.limiter.enabled = False
        yield TestClient(main.app), main
        main.limiter.enabled = True

    LIMITS = {"rapid_mm_min": 6000, "max_feed_mm_min": 10000, "accel_mm_s2": 1000, "junction_deviation_mm": 0.01, "tool_change_s": 5}
    BODIES = (b"G21 G90 G94\n(ROUGH)\nT1 M6\nS12000 M3\nG0 X0 Y0 Z5\nG1 Z0 F600\nX100 F1200\nX200\n", b"G21 G90 G94\n(FINISH)\nT2 M6\nG1 X50 F600\n")

    def post(self, client, machines, bodies=BODIES, **form):
        import json as _json
        test_client, main = client
        files = [("programs", (f"p{i}.nc", b, "text/plain")) for i, b in enumerate(bodies)]
        return test_client.post("/cam/nc-toolpaths", headers={"X-API-Key": main._CAD_API_KEY},
                                data={"machines": machines if isinstance(machines, str) else _json.dumps(machines), **form}, files=files)

    def test_each_programs_toolpath_as_the_single_route_gives_it_in_the_order_sent(self, client):
        test_client, main = client
        r = self.post(client, [self.LIMITS, {**self.LIMITS, "rapid_mm_min": 3000}])
        assert r.status_code == 200
        paths = r.json()["toolpaths"]
        assert len(paths) == 2
        assert [o["label"] for o in paths[0]["operations"]] == ["ROUGH"] and [o["label"] for o in paths[1]["operations"]] == ["FINISH"]
        import json as _json
        one = test_client.post("/cam/nc-toolpath", headers={"X-API-Key": main._CAD_API_KEY}, data={"machine": _json.dumps(self.LIMITS)},
                               files={"program": ("p0.nc", self.BODIES[0], "text/plain")}).json()
        assert paths[0] == one

    def test_a_long_program_beside_short_ones_keeps_its_share_by_size_not_an_equal_part(self, client):
        long = ("G21 G90 G94\nG0 X0 Y0 Z0\n" + "\n".join(f"G1 X{i * 0.1:.1f} F600" for i in range(1, 60001)) + "\n").encode()
        short = b"G21 G90 G94\nG1 X50 F600\n"
        r = self.post(client, [self.LIMITS] * 24, bodies=(long,) + (short,) * 23)
        assert r.status_code == 200
        paths = r.json()["toolpaths"]
        assert paths[0]["thinned"] is False and paths[0]["points"] == 60001
        assert all(p["thinned"] is False and p["points"] == 2 for p in paths[1:])

    def test_refuses_machines_that_do_not_match_the_programs(self, client):
        assert self.post(client, "not json").status_code == 422
        assert self.post(client, [self.LIMITS]).status_code == 422
        assert self.post(client, [self.LIMITS, {"rapid_mm_min": 1}]).status_code == 422
        assert self.post(client, [self.LIMITS, {**self.LIMITS, "accel_mm_s2": 0}]).status_code == 422
        assert self.post(client, [self.LIMITS, self.LIMITS], kind="laser").status_code == 422
        assert self.post(client, [self.LIMITS, self.LIMITS], bodies=(b"G1 X1 F100\n", b"\x00\x01binary")).status_code == 422


class TestToolpath:

    def test_programs_drawn_together_share_the_points_half_equally_and_half_by_size(self):
        from cam.point_shares import point_shares
        assert point_shares([8_000_000, 1_500_000, 500_000], 600_000) == [340_000, 145_000, 115_000]
        shares = point_shares([80] + [1] * 20 + [0] * 3, 600_000)
        assert shares[0] == 252_500 and shares[1] == 15_500 and shares[-1] == 12_500
        assert sum(shares) == 600_000
        assert point_shares([123], 600_000) == [600_000]
        assert point_shares([0, 0], 600_000) == [300_000, 300_000]
        assert point_shares([], 600_000) == []

    def tp(self, text, kind="mill", max_points=200_000):
        from cam.toolpath import toolpath
        return toolpath(parse(text, kind), MILL, kind, max_points)

    def test_runs_split_by_motion_and_operation_with_machine_times(self):
        prog = "G21 G90 G94\nT1 M6\nG0 X0 Y0 Z5\nG1 Z0 F600\nX100\nX200\nG0 Z5\nT2 M6\nG0 X10\nG1 Z-1 F300\n"
        tp = self.tp(prog)
        assert [(r["kind"], r["op"]) for r in tp["runs"]] == [("rapid", 0), ("cut", 0), ("rapid", 0), ("rapid", 1), ("cut", 1)]
        times = [t for r in tp["runs"] for t in r["times"]]
        assert times == sorted(times)
        assert tp["total_s"] == approx(nc_program_time(prog, MILL)["total_s"], abs_=1e-2)
        assert tp["runs"][1]["points"][-3:] == [200.0, 0.0, 0.0]
        assert tp["frame"] == "xyz"

    def test_an_arc_is_drawn_within_its_chord_tolerance(self):
        tp = self.tp("G21 G90 G17\nG0 X10 Y0\nG3 X-10 Y0 I-10 J0 F600\n")
        pts = tp["runs"][1]["points"]
        xy = [(pts[i], pts[i + 1]) for i in range(0, len(pts), 3)]
        assert all(abs(math.hypot(x, y) - 10) < 1e-3 for x, y in xy)
        assert all(y >= -1e-9 for _, y in xy)
        assert len(xy) >= 17
        assert xy[-1] == (-10.0, 0.0)

    def test_a_long_path_is_thinned_keeping_each_run_s_ends(self):
        lines = ["G21 G90 G94", "G0 X0 Y0 Z0"] + [f"G1 X{i * 0.1:.1f} F600" for i in range(1, 20001)]
        tp = self.tp("\n".join(lines), max_points=1000)
        assert tp["thinned"] is True
        assert tp["points"] <= 1100
        cut = tp["runs"][-1]
        assert cut["points"][-3:] == [2000.0, 0.0, 0.0]
        assert len(cut["times"]) == len(cut["points"]) // 3 - 1

    def test_a_lathe_path_is_in_its_own_frame(self):
        tp = self.tp("G21 G18 G98\nT0101\nG97 S1000 M3\nG0 X40 Z2\nG1 Z-20 F100\n", kind="lathe")
        assert tp["frame"] == "lathe_xz_radius"
        assert tp["runs"][-1]["points"][-3:] == [20.0, 0.0, -20.0]


def test_a_constant_surface_speed_face_is_timed_at_every_radius_not_at_the_centre_speed():
    import math
    from cam.gcode import parse
    from cam.motion import MachineLimits
    from cam.nc_time import time_program
    text = "%\nO1000\nG21 G18 G99\nG50 S4000\n(FACE)\nT0101\nG96 S100 M03\nG00 X100. Z0.\nG01 X0. F0.2\nM05\nM30\n%\n"
    m = MachineLimits(rapid_mm_min=30000, max_feed_mm_min=30000, accel_mm_s2=2000, jerk_mm_s3=None, junction_deviation_mm=0.01,
                      tool_change_s=0.0, block_rate_per_s=None)
    timed = time_program(parse(text, "lathe"), m)
    rc = 100.0 * 1000.0 / (2 * math.pi * 4000.0)
    exact_min = math.pi * (50.0 ** 2 - rc ** 2) / (0.2 * 1000.0 * 100.0) + rc / (0.2 * 4000.0)
    face = next(o for o in timed["operations"] if o["label"] == "FACE")
    assert face["cutting_s"] == pytest.approx(exact_min * 60.0, rel=0.02)


class TestToolChangeTravel:
    AT = MachineLimits(rapid_mm_min=6000.0, max_feed_mm_min=10000.0, accel_mm_s2=1000.0, jerk_mm_s3=None, junction_deviation_mm=0.01,
                       tool_change_s=2.0, block_rate_per_s=None, change_travel_mm=200.0)
    ONE_WAY = 200.0 / 100.0 + 100.0 / 1000.0
    TWO_TOOLS = "\n".join([
        "G21 G90", "G91 G28 Z0.", "G90",
        "T1 M06", "S1000 M03", "G00 G54 X0. Y0.", "G43 H1 Z5.", "G01 Z-1. F600.", "G01 X60.", "G00 Z5.", "M05", "G91 G28 Z0.", "G90",
        "T2 M06", "S1000 M03", "G00 G54 X0. Y0.", "G43 H2 Z5.", "G01 Z-1. F600.", "G01 X60.", "G00 Z5.", "M05", "G91 G28 Z0.", "G90",
        "M30",
    ])

    def test_each_way_is_timed_in_the_operation_it_belongs_to(self):
        r = nc_program_time(self.TWO_TOOLS, self.AT)
        first, second = r["operations"]
        assert first["retract_s"] == approx(2 * self.ONE_WAY)
        assert second["retract_s"] == approx(2 * self.ONE_WAY)
        assert r["retract_s"] == approx(4 * self.ONE_WAY)

    def test_the_total_is_every_figure_once(self):
        r = nc_program_time(self.TWO_TOOLS, self.AT)
        parts = ("cutting_s", "rapid_s", "retract_s", "tool_change_s", "index_s", "dwell_s", "spindle_s")
        assert r["total_s"] == approx(sum(r[k] for k in parts), abs_=0.01)
        assert r["tool_change_s"] == approx(4.0)
        without = nc_program_time(self.TWO_TOOLS, MILL)
        assert (r["rapid_s"], r["cutting_s"]) == (without["rapid_s"], without["cutting_s"])
        assert r["total_s"] == approx(without["total_s"] - without["tool_change_s"] + r["tool_change_s"] + 4 * self.ONE_WAY, abs_=0.01)

    def test_a_machine_that_states_no_travel_is_timed_as_before(self):
        r = nc_program_time(self.TWO_TOOLS, MILL)
        assert r["retract_s"] == 0.0 and all(op["retract_s"] == 0.0 for op in r["operations"])

    def test_a_tool_change_with_no_return_written_takes_the_spindle_up_itself(self):
        text = self.TWO_TOOLS.replace("G91 G28 Z0.\nG90\n", "")
        assert "G28" not in text
        r = nc_program_time(text, self.AT)
        assert r["retract_s"] == approx(3 * self.ONE_WAY)

    def test_a_return_between_two_operations_of_the_same_tool_is_travel_with_no_tool_change(self):
        text = self.TWO_TOOLS.replace("T2 M06", "T1 M06").replace("H2", "H1")
        r = nc_program_time(text, self.AT)
        assert r["counts"]["tool_changes"] == 1
        assert r["retract_s"] == approx(4 * self.ONE_WAY)

    def test_a_move_in_machine_coordinates_is_the_same_travel_and_not_a_move_on_the_part(self):
        text = self.TWO_TOOLS.replace("G91 G28 Z0.\nG90", "G53 G00 Z0.")
        r = nc_program_time(text, self.AT)
        assert r["retract_s"] == approx(4 * self.ONE_WAY)
        assert r["rapid_s"] == nc_program_time(self.TWO_TOOLS, self.AT)["rapid_s"]

    def test_a_lathe_has_no_such_travel(self):
        r = nc_program_time("G21\nG28 U0 W0\nT0101\nG97 S1000 M03\nG00 X20. Z2.\nG01 Z-10. F0.2\nG28 U0 W0\nM30", self.AT, kind="lathe")
        assert r["retract_s"] == 0.0


class TestDepthOfCut:
    LIMITS = MachineLimits(rapid_mm_min=6000, max_feed_mm_min=10000, accel_mm_s2=1000, jerk_mm_s3=None, junction_deviation_mm=0.01, block_rate_per_s=None, tool_change_s=5)

    def ops(self, body, kind="mill"):
        return nc_program_time("G21 G90 G94\nT1 M06\nS3000 M03\n" + body, self.LIMITS, kind)["operations"]

    @staticmethod
    def square(z, x=0):
        return f"G0 X{x} Y0 Z5\nG1 Z{z} F300\nG1 X{x + 40} F900\nY40\nX{x}\nY0\nG0 Z5\n"

    def test_the_step_between_levels_over_the_same_place(self):
        op = self.ops("".join(self.square(z) for z in (-3, -6, -9)))[-1]
        assert (op["depth_mm"], op["levels"]) == (3.0, 3)

    def test_levels_of_two_separate_areas_are_not_a_step(self):
        op = self.ops(self.square(-3) + self.square(-50, x=200))[-1]
        assert (op["depth_mm"], op["levels"]) == (None, 2)

    def test_one_level_states_no_depth(self):
        op = self.ops(self.square(-3))[-1]
        assert (op["depth_mm"], op["levels"]) == (None, 1)

    def test_a_helix_cuts_its_pitch(self):
        turns = "".join(f"G3 X10 Y0 Z{-2 * k} I-10 J0 F500\n" for k in range(1, 5))
        op = self.ops("G0 X10 Y0 Z0\n" + turns)[-1]
        assert op["depth_mm"] == approx(2.0)

    def test_a_drilled_hole_and_a_lathe_state_none(self):
        assert self.ops("G81 X10 Y10 Z-20 R2 F200\nX30\nG80\n")[-1]["depth_mm"] is None
        assert all(o["depth_mm"] is None for o in self.ops("G1 X40 Z-20 F0.2\n", "lathe"))
