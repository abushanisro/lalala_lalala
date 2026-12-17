"""
An NC program's toolpath, to draw over the part in the 3D viewer and play back in machine time (a backplot).

The path is a list of runs: unbroken stretches of one kind of motion (rapid or cut) within one operation. Each run is its points and the
machine time at which the tool reaches the end of it, from the same motion model the program is timed with (nc_time.timed_steps), so a
slider over time shows where the tool is. Arcs are broken into chords no further than CHORD_TOLERANCE_MM from the arc. A long program
is thinned to at most `max_points` points: the run boundaries and every corner over a few degrees are kept first.

Coordinates are the program's own (its work offset, in mm; a lathe's X is a radius in the XZ plane): they line up with the part's model
only where the program's origin is the model's, which the viewer lets the person shift.
"""
from __future__ import annotations

import math
from typing import Any, Dict, List, Sequence, Tuple

from cam.gcode import Event, Move, Program, frame_to_model
from cam.motion import MachineLimits
from cam.nc_time import timed_steps

CHORD_TOLERANCE_MM = 0.05
MAX_POINTS = 200_000


def point_shares(sizes: Sequence[int], total_points: int) -> List[int]:
    """
    The points each of several programs may keep when they are drawn together (a part's setups, one after another) and `total_points`
    is what is drawn of them all. Half are shared equally, so a short setup beside a long one keeps its shape; half by each program's
    size (a program's text grows with its path), so the long one keeps its detail. Shared equally alone, a part of 24 setups left its
    nine-hour roughing setup, four fifths of the whole path, one twenty-fourth of the points. The shares add up to `total_points`, and
    are known before any program is read: each is read, thinned and let go in turn.
    """
    if not sizes:
        return []
    whole = sum(sizes)
    equal = total_points / (2 * len(sizes))
    return [int(equal + (total_points / 2) * (size / whole if whole else 1 / len(sizes))) for size in sizes]


def _arc_points(mv: Move) -> List[Tuple[float, float, float]]:
    """An arc's points after its start, its chords within CHORD_TOLERANCE_MM of the arc, the helical axis rising in proportion."""
    r = mv.radius or 0.0
    if r <= CHORD_TOLERANCE_MM or mv.center is None or mv.axes is None or mv.sweep is None:
        return [mv.end]
    a, b, h = mv.axes
    step = 2.0 * math.acos(max(-1.0, 1.0 - CHORD_TOLERANCE_MM / r))      # the angle one chord may span
    n = max(1, min(720, int(math.ceil(abs(mv.sweep) / max(step, 1e-6)))))
    ca, cb = mv.center
    a0 = math.atan2(mv.start[b] - cb, mv.start[a] - ca)
    rise = mv.end[h] - mv.start[h]
    pts: List[Tuple[float, float, float]] = []
    for k in range(1, n):
        ang = a0 + mv.sweep * k / n
        p = [0.0, 0.0, 0.0]
        p[a] = ca + r * math.cos(ang)
        p[b] = cb + r * math.sin(ang)
        p[h] = mv.start[h] + rise * k / n
        pts.append((p[0], p[1], p[2]))
    pts.append(mv.end)
    return pts


def toolpath(prog: Program, m: MachineLimits, kind: str = "mill", max_points: int = MAX_POINTS, frame: Any = None) -> Dict[str, Any]:
    """`frame` (cam.generate.Frame), when given, maps the program's points into the model's coordinates (frame "model")."""
    runs: List[Dict[str, Any]] = []
    t = 0.0
    current: Dict[str, Any] | None = None
    untimed = 0
    for step, seconds, _ in timed_steps(prog, m):
        if isinstance(step, Event):
            t += max(seconds, 0.0)
            current = None
            continue
        if not isinstance(step, Move):
            continue
        if seconds < 0:
            untimed += 1
            seconds = 0.0
        motion = "rapid" if step.kind == "rapid" else "cut"
        if (current is None or current["kind"] != motion or current["op"] != step.op or current["plane"] != step.plane
                or current["points"][-1] != step.start):
            current = {"kind": motion, "op": step.op, "plane": step.plane, "points": [step.start], "t_start": round(t, 3), "times": []}
            runs.append(current)
        pts = _arc_points(step) if step.kind == "arc" else [step.end]
        t0 = t
        t += seconds
        for k, p in enumerate(pts, start=1):
            current["points"].append(p)
            current["times"].append(t0 + seconds * k / len(pts))

    total_points = sum(len(r["points"]) for r in runs)
    thinned = total_points > max_points
    if thinned:
        keep_every = math.ceil(total_points / max_points)
        for r in runs:
            pts, times = r["points"], r["times"]
            if len(pts) <= 2:
                continue
            idx = list(range(0, len(pts), keep_every))
            if idx[-1] != len(pts) - 1:
                idx.append(len(pts) - 1)
            r["points"] = [pts[i] for i in idx]
            r["times"] = [times[i - 1] for i in idx[1:]]

    # A program that turns to work planes of its own (a setup's program, gcode.py) is drawn plane by plane: each run in the frame of
    # the plane it is cut in. Any other program is in its one frame.
    turned = frame is not None and len(prog.planes) > 1
    if frame is not None:
        for r in runs:
            own = prog.planes[r["plane"]] if turned and r["plane"] < len(prog.planes) else None
            r["points"] = ([frame_to_model(own, p) for p in r["points"]] if own is not None
                           else [tuple(float(c) for c in frame.to_model(p)) for p in r["points"]])

    lo = [math.inf] * 3
    hi = [-math.inf] * 3
    for r in runs:
        for p in r["points"]:
            for a in range(3):
                lo[a] = min(lo[a], p[a])
                hi[a] = max(hi[a], p[a])
    out_runs = []
    for r in runs:
        flat = [round(c, 3) for p in r["points"] for c in p]
        own = prog.planes[r["plane"]] if turned and r["plane"] < len(prog.planes) else None
        out_runs.append({"kind": r["kind"], "op": r["op"], "t_start": r["t_start"],
                         "t_end": round(r["times"][-1], 3) if r["times"] else r["t_start"],
                         "points": flat, "times": [round(x, 3) for x in r["times"]],
                         # The spindle's direction while this run is cut, where the program turns the part under it.
                         **({"tool_axis": [round(v, 6) for v in own[9:12]]} if own is not None else {})})
    return {
        "version": "toolpath-1",
        "units": "mm",
        # A lathe program's X is a radius, its path in the XZ plane about the Z axis; a mill's is X, Y, Z.
        "frame": "model" if frame is not None else "lathe_xz_radius" if kind == "lathe" else "xyz",
        "total_s": round(t, 3),
        "operations": [{"index": o.index, "tool": o.tool, "label": o.label} for o in prog.operations],
        "runs": out_runs,
        "points": sum(len(r["points"]) // 3 for r in out_runs),
        "thinned": thinned,
        "untimed_moves": untimed,
        "bounds": None if not runs else {"min": [round(v, 3) for v in lo], "max": [round(v, 3) for v in hi]},
        # The spindle's direction in the drawn coordinates (the tool stands along it, its tip at the path): a generated mill program's
        # setup Z in the model, else the program's own +Z.
        "tool_axis": ([round(float(v), 6) for v in frame.axes[2]] if frame is not None and kind != "lathe" else [0.0, 0.0, 1.0]),
        # A lathe program placed on the model: its turning axis, so the viewer can sweep each point round it (the turned surfaces).
        "revolve": ({"origin": [round(float(v), 4) for v in frame.origin], "axis": [round(float(v), 6) for v in frame.axes[2]]}
                    if frame is not None and kind == "lathe" else None),
    }
