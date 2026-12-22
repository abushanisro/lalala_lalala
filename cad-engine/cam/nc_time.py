from __future__ import annotations

import math
from dataclasses import asdict
from typing import Any, Dict, Iterator, List, Optional, Tuple

from cam.gcode import Event, Move, Program, UNREAD_MOTION, parse
from cam.motion import MachineLimits, time_feed_chain, time_rapid, time_to_change_position

VERSION = "nc-time-9"
LEVEL_TOL_MM = 1e-3
STEP_MIN_MM = 0.01
STEP_MAX_MM = 100.0
CELL_MM = 10.0
KNOWN_SHARE = 1.0 / 3.0


def _bucket() -> Dict[str, float]:
    return {"cutting_s": 0.0, "rapid_s": 0.0, "retract_s": 0.0, "tool_change_s": 0.0, "index_s": 0.0, "dwell_s": 0.0, "spindle_s": 0.0,
            "thread_s": 0.0, "cutting_mm": 0.0, "rapid_mm": 0.0, "nominal_s": 0.0}


def timed_steps(prog: Program, m: MachineLimits) -> Iterator[Tuple[object, float, float]]:
    chain: List[Move] = []

    def flush() -> Iterator[Tuple[object, float, float]]:
        if chain:
            for mv, t in zip(chain, time_feed_chain(chain, m)):
                yield mv, t.seconds, t.nominal_seconds
            chain.clear()

    for step in prog.steps:
        if isinstance(step, Move):
            if step.kind == "rapid":
                yield from flush()
                t = time_rapid(step, m)
                yield step, t.seconds, t.nominal_seconds
            elif not step.feed:
                yield from flush()
                yield step, -1.0, 0.0
            else:
                chain.append(step)
        elif isinstance(step, Event):
            yield from flush()
            if step.kind == "tool_change":
                yield step, m.tool_change_s, m.tool_change_s
            elif step.kind in ("to_change", "from_change"):
                yield step, time_to_change_position(m), 0.0
            elif step.kind == "index":
                yield step, m.index_s, 0.0
            elif step.kind == "dwell":
                yield step, step.seconds, step.seconds
            elif step.kind == "spindle_start":
                yield step, m.spindle_start_s, 0.0
            elif step.kind == "thread":
                yield step, m.thread_s, m.thread_s
            else:
                yield step, 0.0, 0.0
    yield from flush()


def _middle(weighted: List[Tuple[float, float]]) -> Optional[float]:
    weighted = sorted(weighted)
    half, run = sum(w for _v, w in weighted) / 2.0, 0.0
    for value, weight in weighted:
        run += weight
        if run >= half:
            return value
    return None


def _cells(step: Move) -> Iterator[Tuple[int, int]]:
    n = max(1, math.ceil(step.length / CELL_MM))
    last = None
    for k in range(n):
        t = (k + 0.5) / n
        if step.center is not None and step.sweep is not None and step.axes == (0, 1, 2):
            a = math.atan2(step.start[1] - step.center[1], step.start[0] - step.center[0]) + step.sweep * t
            r = step.radius or 0.0
            x, y = step.center[0] + r * math.cos(a), step.center[1] + r * math.sin(a)
        else:
            x, y = (step.start[i] + (step.end[i] - step.start[i]) * t for i in (0, 1))
        cell = (math.floor(x / CELL_MM), math.floor(y / CELL_MM))
        if cell != last:
            yield cell
        last = cell


def depths_of_cut(prog: Program) -> Dict[int, Dict[str, Any]]:
    fed: Dict[int, float] = {}
    flat: Dict[int, float] = {}
    helix: Dict[int, List[Tuple[float, float]]] = {}
    zs: Dict[int, Dict[int, set]] = {}
    at: Dict[int, Dict[Tuple[int, int, int], Dict[float, float]]] = {}
    for step in prog.steps:
        if not isinstance(step, Move) or step.kind == "rapid":
            continue
        across = math.hypot(step.end[0] - step.start[0], step.end[1] - step.start[1])
        drop = step.end[2] - step.start[2]
        turned = abs(step.sweep or 0.0) if step.axes == (0, 1, 2) else 0.0
        if across <= LEVEL_TOL_MM and not turned:
            continue
        fed[step.op] = fed.get(step.op, 0.0) + step.length
        if abs(drop) <= LEVEL_TOL_MM:
            z = round(step.end[2], 2)
            flat[step.op] = flat.get(step.op, 0.0) + step.length
            zs.setdefault(step.op, {}).setdefault(step.plane, set()).add(z)
            cells = list(_cells(step))
            here = at.setdefault(step.op, {})
            for cx, cy in cells:
                levels = here.setdefault((step.plane, cx, cy), {})
                levels[z] = levels.get(z, 0.0) + step.length / len(cells)
        elif turned:
            helix.setdefault(step.op, []).append((abs(drop) * 2.0 * math.pi / turned, step.length))
    out: Dict[int, Dict[str, Any]] = {}
    for op, length in fed.items():
        if flat.get(op, 0.0) >= length / 2.0:
            steps: List[Tuple[float, float]] = []
            for levels in at[op].values():
                down = sorted(levels, reverse=True)
                steps += [(a - b, levels[b]) for a, b in zip(down, down[1:]) if STEP_MIN_MM <= a - b <= STEP_MAX_MM]
            known = sum(w for _d, w in steps) >= flat[op] * KNOWN_SHARE
            depth = _middle(steps) if known else None
            out[op] = {"depth_mm": None if depth is None else round(depth, 2), "levels": max(len(v) for v in zs[op].values())}
        elif sum(w for _p, w in helix.get(op, [])) >= length / 2.0:
            pitch = _middle(helix[op])
            out[op] = {"depth_mm": None if pitch is None else round(pitch, 2), "levels": None}
    return out


def time_program(prog: Program, m: MachineLimits) -> Dict[str, Any]:
    total = _bucket()
    per_op: Dict[int, Dict[str, float]] = {}

    def add(op: int, key: str, value: float) -> None:
        total[key] += value
        per_op.setdefault(op, _bucket())[key] += value

    at_feed: Dict[int, Dict[float, float]] = {}
    at_rpm: Dict[int, Dict[float, float]] = {}
    no_feed = 0
    for step, seconds, nominal in timed_steps(prog, m):
        if isinstance(step, Move):
            if seconds < 0:
                no_feed += 1
                continue
            cutting = step.kind != "rapid"
            if cutting and step.feed:
                f = at_feed.setdefault(step.op, {})
                f[round(step.feed)] = f.get(round(step.feed), 0.0) + step.length
                if step.rpm:
                    r = at_rpm.setdefault(step.op, {})
                    r[round(step.rpm)] = r.get(round(step.rpm), 0.0) + step.length
            add(step.op, "cutting_s" if cutting else "rapid_s", seconds)
            add(step.op, "cutting_mm" if cutting else "rapid_mm", step.length)
            add(step.op, "nominal_s", nominal)
        elif isinstance(step, Event):
            key = {"tool_change": "tool_change_s", "index": "index_s", "dwell": "dwell_s", "spindle_start": "spindle_s",
                   "to_change": "retract_s", "from_change": "retract_s", "thread": "thread_s"}.get(step.kind)
            if key:
                add(step.op, key, seconds)
                add(step.op, "nominal_s", nominal)

    def finish(b: Dict[str, float]) -> Dict[str, float]:
        out = {k: round(v, 3) for k, v in b.items()}
        out["total_s"] = round(b["cutting_s"] + b["rapid_s"] + b["retract_s"] + b["tool_change_s"] + b["index_s"] + b["dwell_s"]
                               + b["spindle_s"] + b["thread_s"], 3)
        return out

    def most(lengths: Optional[Dict[float, float]]) -> Optional[float]:
        return max(lengths.items(), key=lambda kv: (round(kv[1], 6), kv[0]))[0] if lengths else None

    depths = {} if prog.lathe else depths_of_cut(prog)
    unread = {"depth_mm": None, "levels": None}
    operations = []
    for op in prog.operations:
        b = finish(per_op.get(op.index, _bucket()))
        operations.append({"index": op.index, "tool": op.tool, "label": op.label, "first_line": op.first_line, "last_line": op.last_line,
                           "holes": op.holes, "feed_mm_min": most(at_feed.get(op.index)), "rpm": most(at_rpm.get(op.index)),
                           **depths.get(op.index, unread), **b})
    tools: Dict[str, Dict[str, float]] = {}
    for op in operations:
        key = op["tool"] or "none"
        t = tools.setdefault(key, {"tool": key, "operations": 0, "total_s": 0.0, "cutting_s": 0.0, "cutting_mm": 0.0})
        t["operations"] += 1
        for k in ("total_s", "cutting_s", "cutting_mm"):
            t[k] = round(t[k] + op[k], 3)

    warnings = list(prog.warnings.values())
    if no_feed:
        warnings.append({"code": "no_feed", "count": no_feed, "first_line": None,
                         "text": "a feed move with no feed rate (no F, or a feed per revolution with no spindle speed): not timed"})
    incomplete = [w for w in warnings if w["code"] in UNREAD_MOTION or w["code"] in ("no_feed", "cycle_no_depth")]
    assumptions: List[str] = []
    if not prog.units_stated:
        assumptions.append("The program states no units (G20 / G21): read as millimetres.")
    totals = finish(total)
    return {
        "version": VERSION,
        "complete": not incomplete,
        "units": prog.units,
        **totals,
        "nominal_total_s": totals["nominal_s"],
        "counts": {"blocks": prog.blocks, "moves": sum(1 for s in prog.steps if isinstance(s, Move)),
                   "arcs": sum(1 for s in prog.steps if isinstance(s, Move) and s.kind == "arc"),
                   "tool_changes": sum(1 for s in prog.steps if isinstance(s, Event) and s.kind == "tool_change"),
                   "table_turns": sum(1 for s in prog.steps if isinstance(s, Event) and s.kind == "index"),
                   "holes": prog.holes},
        "operations": operations,
        "tools": list(tools.values()),
        "machine": asdict(m),
        "assumptions": assumptions,
        "warnings": warnings,
    }


def nc_program_time(text: str, machine: MachineLimits, kind: str = "mill", peck_clearance_mm: float = 0.5,
                    tapping_reverse_s: float = 0.0, spindle_limit_rpm: Optional[float] = None,
                    live_limit_rpm: Optional[float] = None) -> Dict[str, Any]:
    return time_program(parse(text, kind, peck_clearance_mm, tapping_reverse_s, spindle_limit_rpm, live_limit_rpm), machine)


def nc_program_times(text: str, machines: List[Tuple[str, MachineLimits, Optional[float], Optional[float]]], kind: str = "mill",
                     peck_clearance_mm: float = 0.5, tapping_reverse_s: float = 0.0) -> Dict[str, Dict[str, Any]]:
    read: Dict[Tuple[Optional[float], Optional[float]], Program] = {}
    out: Dict[str, Dict[str, Any]] = {}
    for key, limits, rpm, live in machines:
        if (rpm, live) not in read:
            read[(rpm, live)] = parse(text, kind, peck_clearance_mm, tapping_reverse_s, rpm, live)
        out[key] = time_program(read[(rpm, live)], limits)
    return out
