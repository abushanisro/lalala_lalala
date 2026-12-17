"""
The planners' output, byte for byte, on made-up parts that between them take every strategy the planners have.

Why: the other planner tests say what a program must do (the cutter stays out of the part, a hole is drilled from its open end).
None says the output is the same as before, so a change meant to change nothing (moving code, renaming, splitting a function)
could not be proven to change nothing. This one records, for each part, a digest of every program's G-code and of everything else
the planner returns, and fails when any of them is another.

The record is `golden/cam_planner.json`, kept apart for each processor architecture: the geometry library is compiled code, and
its last digit need not be the same on two architectures. On an architecture with no record the cases are skipped, and say how
to record them. Each architecture's record names the libraries it was made with: when a part comes out differently under other
libraries than those, the failure says so, because then a library and not the planners may have changed the programs (which
is as much a reason to generate stored programs again as a change of the planner is).

When a change is meant to change the output: step the planner's VERSION (cam/planner_lock.py says how), then record again with
`CAM_GOLDEN=write python -m pytest test/test_cam_planner_golden.py`, and read the diff of the record like any other change.
When it is meant to change nothing: do not record. `python -m cam.planner_lock --write --same-output` runs this test and, when
every part still comes out the same, records the changed code under its unchanged VERSION.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import platform
from pathlib import Path
from typing import Any, Callable, Dict

import numpy as np
import pytest

pytest.importorskip("OCC.Core.BRepPrimAPI")
pytest.importorskip("shapely")

from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut  # type: ignore  # noqa: E402
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeFace  # type: ignore  # noqa: E402
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakeHalfSpace, BRepPrimAPI_MakeSphere  # type: ignore  # noqa: E402
from OCC.Core.gp import gp_Ax2, gp_Dir, gp_Pln, gp_Pnt  # type: ignore  # noqa: E402

import test_cam_drawing as drawn  # noqa: E402
import test_cam_generate as milled  # noqa: E402
import test_cam_turning as turned  # noqa: E402
import test_undercut_groove as grooved  # noqa: E402
from cam.catalog import MILL_OPERATIONS  # noqa: E402
from cam.drawing_cam import generate_from_drawing  # noqa: E402
from cam.generate import Thread, generate  # noqa: E402
from cam.turning import generate_turning  # noqa: E402

GOLDEN = Path(__file__).resolve().parent / "golden" / "cam_planner.json"
ARCH = platform.machine()
WRITE = os.environ.get("CAM_GOLDEN") == "write"


def _box(x: float, y: float, z: float, at=(0.0, 0.0, 0.0)):
    return BRepPrimAPI_MakeBox(gp_Pnt(*at), x, y, z).Shape()


def _hole(at, along, radius: float, length: float):
    return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(*at), gp_Dir(*along)), radius, length).Shape()


def _cut(part, *tools):
    for tool in tools:
        part = BRepAlgoAPI_Cut(part, tool).Shape()
    return part


def _side_pockets():
    """A 100 x 100 x 60 block with a pocket into its +X face and one into its +Y face: one of them is a side setup's."""
    return _cut(_box(100, 100, 60), _box(40, 40, 20, (70, 30, 20)), _box(40, 40, 20, (30, 70, 20)))


def _crossed_bores():
    """D40 bores across a 120 cube along X and along Y, at two heights: wider than a drill, milled in helices."""
    return _cut(_box(120, 120, 120), _hole((-1, 60, 40), (1, 0, 0), 20, 122), _hole((60, -1, 80), (0, 1, 0), 20, 122))


def _angled_hole():
    """A D8 hole at 30 degrees from the top, through a 100 x 100 x 40 block: an indexed setup along its axis."""
    a = math.radians(30.0)
    return _cut(_box(100, 100, 40, (-50, -50, 0)), _hole((-30 * math.sin(a), 0, -10 * math.cos(a)), (math.sin(a), 0, math.cos(a)), 4, 80))


def _dish():
    """A 120 x 120 x 60 block with a R60 spherical dish 30 deep in its top: a 3D surface, cut with a ball nose."""
    return _cut(_box(120, 120, 60, (-60, -60, 0)), BRepPrimAPI_MakeSphere(gp_Pnt(0, 0, 90.0), 60.0).Shape())


def _inclined_plane():
    """A 100 x 100 x 50 block with a corner cut off by a plane square to (1, 1, 1): faced in a setup square to it."""
    plane = BRepBuilderAPI_MakeFace(gp_Pln(gp_Pnt(75, 75, 25), gp_Dir(1, 1, 1)), -500, 500, -500, 500).Face()
    return _cut(_box(100, 100, 50), BRepPrimAPI_MakeHalfSpace(plane, gp_Pnt(200, 200, 200)).Solid())


def _deep_hole():
    """A D6 hole 60 deep (ten diameters) in a 60 x 60 x 80 block: peck drilled."""
    return _cut(_box(60, 60, 80), _hole((30, 30, 20), (0, 0, 1), 3, 61))


def _reamed_holes():
    """Two D8 holes through a 80 x 40 x 20 plate, toleranced to a reamed fit by the drawing."""
    return _cut(_box(80, 40, 20), _hole((20, 20, -1), (0, 0, 1), 4, 22), _hole((60, 20, -1), (0, 0, 1), 4, 22))


MILL = ("aluminium", 12000, 10000, [], 30.0)
# Each case: the planner's whole result for one made-up part.
CASES: Dict[str, Callable[[], Dict[str, Any]]] = {
    "mill: pockets, through holes and a side hole": lambda: generate(milled._block(), *MILL),
    "mill: tapped holes in steel": lambda: generate(
        milled._tapped_block(), "steel", 12000, 10000, [Thread("M6", 6.0, 1.0, 4), Thread("M10", 10.0, 1.5, 2), Thread("M4", 4.0, 0.7, 3)]),
    "mill: pockets only a side sees": lambda: generate(_side_pockets(), *MILL),
    "mill: bores across the part": lambda: generate(_crossed_bores(), *MILL),
    "mill: a hole at an angle": lambda: generate(_angled_hole(), *MILL),
    "mill: a dished 3D surface": lambda: generate(_dish(), *MILL),
    "mill: an inclined plane": lambda: generate(_inclined_plane(), *MILL),
    "mill: chamfer, round and countersinks": lambda: generate(milled._edged_block(), *MILL),
    "mill: a pocket with small corners": lambda: generate(milled._pocket_with_small_corners(), *MILL),
    "mill: a dovetail groove": lambda: generate(grooved._block(drop_hole=8.0), "aluminium", max_rpm=12000.0),
    "mill: a deep hole": lambda: generate(_deep_hole(), *MILL),
    "mill: reamed holes and a fine finish": lambda: generate(
        _reamed_holes(), "steel", 12000, 10000, [], 30.0,
        precision={"ra_um": 0.8, "tightest_mm": 0.015, "holes": [{"diameter": 8.0, "span": 0.015}], "ream_smallest": False}),
    "mill: from the bought piece": lambda: generate(milled._block(), "aluminium", 12000, 10000, [], 30.0, stock_mm=[110.0, 90.0, 40.0]),
    "lathe: a ring with holes off its axis": lambda: generate_turning(turned._ring(), "steel", 4000),
    "lathe: a stepped shaft with a bore": lambda: generate_turning(turned._shaft(), "steel", 4000),
    "drawing: a block": lambda: generate_from_drawing(drawn.BLOCK, drawn.BLOCK_FEATURES, "aluminium", 12000, 10000),
    "drawing: a shaft": lambda: generate_from_drawing(drawn.SHAFT, [], "steel", 4000),
}


def _plain(value: Any) -> Any:
    """What the planners return that is not JSON's own: numpy's numbers and arrays, sets and tuples."""
    if isinstance(value, np.generic):
        return value.item()
    if isinstance(value, np.ndarray):
        return value.tolist()
    if isinstance(value, (set, frozenset)):
        return sorted(value)
    raise TypeError(f"the planner returned a {type(value).__name__}: say here how it is written down")


def _digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def record(out: Dict[str, Any]) -> Dict[str, Any]:
    """
    What is kept of a planner's result: a digest of each program's G-code under the program's name, and one of everything else it
    returns (tools, stated operations, volumes, assumptions, warnings, estimates, what is not generated). A change then says which
    program, or that the report beside the programs, is another.
    """
    programs = out.get("programs", [])
    names = [str(p["name"]) for p in programs]
    assert len(set(names)) == len(names), names
    rest = {**out, "programs": [{k: v for k, v in p.items() if k != "gcode"} for p in programs]}
    return {
        "programs": {str(p["name"]): _digest(p["gcode"]) for p in programs},
        "gcode_lines": sum(len(p["gcode"].splitlines()) for p in programs),
        "report": _digest(json.dumps(rest, sort_keys=True, separators=(",", ":"), default=_plain)),
    }


def _kept() -> Dict[str, Dict[str, Any]]:
    return json.loads(GOLDEN.read_text(encoding="utf-8")) if GOLDEN.exists() else {}


def _libraries() -> Dict[str, str]:
    """The libraries the planners' numbers come from, as they are here."""
    import OCC  # type: ignore
    import shapely
    return {"python": platform.python_version(), "numpy": np.__version__, "shapely": shapely.__version__,
            "geos": shapely.geos_version_string, "occ": str(OCC.VERSION)}


_results: Dict[str, Dict[str, Any]] = {}


def _result(case: str) -> Dict[str, Any]:
    if case not in _results:
        _results[case] = CASES[case]()
    return _results[case]


def _differs(kept: Dict[str, Any], now: Dict[str, Any]) -> str:
    said = []
    for name in sorted(set(kept["programs"]) | set(now["programs"])):
        if name not in now["programs"]:
            said.append(f"program {name!r} is no longer made")
        elif name not in kept["programs"]:
            said.append(f"program {name!r} is new")
        elif kept["programs"][name] != now["programs"][name]:
            said.append(f"program {name!r} has another G-code")
    if kept["gcode_lines"] != now["gcode_lines"]:
        said.append(f"{now['gcode_lines']} G-code lines, {kept['gcode_lines']} recorded")
    if kept["report"] != now["report"]:
        said.append("the report beside the programs (tools, operations, volumes, notes) is another")
    return "; ".join(said)


@pytest.mark.parametrize("case", sorted(CASES))
def test_the_planners_output_is_the_recorded_one(case):
    now = record(_result(case))
    if WRITE:
        kept = _kept()
        mine = kept.setdefault(ARCH, {"recorded_with": {}, "cases": {}})
        mine["recorded_with"] = _libraries()
        mine["cases"][case] = now
        GOLDEN.parent.mkdir(exist_ok=True)
        GOLDEN.write_text(json.dumps(kept, indent=1, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf-8")
        return
    recorded = _kept().get(ARCH)
    if recorded is None:
        pytest.skip(f"no planner output is recorded for {ARCH}: on unchanged planners, run "
                    "`CAM_GOLDEN=write python -m pytest test/test_cam_planner_golden.py` and commit golden/cam_planner.json")
    assert case in recorded["cases"], f"{case!r} is not recorded for {ARCH}: record it (see this file's head)"
    kept = recorded["cases"][case]
    if now != kept:
        libraries = _libraries()
        other = {name: f"{recorded['recorded_with'].get(name)} recorded, {version} here"
                 for name, version in libraries.items() if recorded["recorded_with"].get(name) != version}
        under = f" The libraries are not the recorded ones ({other}): they, not the planners, may have changed it." if other else ""
        pytest.fail(f"{case}: {_differs(kept, now)}.{under} If the change is meant, see this file's head.")


def test_the_record_holds_these_cases_and_no_other():
    for arch, kept in _kept().items():
        assert sorted(kept["cases"]) == sorted(CASES), f"{arch}: the record and the cases differ: {sorted(set(kept['cases']) ^ set(CASES))}"
        assert kept["recorded_with"], f"{arch}: the record does not say which libraries it was made with"


def test_the_parts_between_them_take_every_catalog_operation_the_mill_planner_states():
    """A strategy no part takes is a strategy a change could break unseen: each catalog operation is stated by some part's program."""
    stated = {o["operation"] for case in CASES if case.startswith("mill:") for p in _result(case)["programs"] for o in p["operations"]}
    assert stated == set(MILL_OPERATIONS), sorted(set(MILL_OPERATIONS) ^ stated)
