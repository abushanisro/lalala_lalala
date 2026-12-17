"""
An NC program's machining time on one machine: in total, by operation and by tool, split into cutting, rapid, the travel to the
tool-change position and back (retract), tool change, table turn, dwell and spindle starts, each counted once, with the CAM system's
own estimate (length over programmed feed, rapids at their rate) beside it.

A part's time is then known two ways: the costing calculators' (the workbook's formulas on the CAD features) and this one (the program
that will cut it). The result says what it assumed, what it could not read, and whether its time is complete.
"""
from __future__ import annotations

from dataclasses import asdict
from typing import Any, Dict, Iterator, List, Optional, Tuple

from cam.gcode import Event, Move, Program, UNREAD_MOTION, parse
from cam.motion import MachineLimits, time_feed_chain, time_rapid, time_to_change_position

VERSION = "nc-time-7"  # 2: a G96 move that changes the diameter is timed at every radius (gcode.py CSS_PIECE_MM)
# 3: an M6 that calls the tool already in the spindle takes no tool change time
# 4: each operation states the feed and the spindle speed it cuts most of its length at (feed_mm_min, rpm)
# 5: a work-plane call inside a program (G68.2 + G53.1) is read: the table's turn takes the machine's index time (index_s, and
#    counts.table_turns), and the moves after it are in that plane
# 6: a mill's travel between the part and its tool-change position is timed (retract_s): up at a G28, a G53 or a tool change, down
#    at the first Z move after it, each the machine's change_travel_mm at its Z rapid. It was read as no move at all.
# 7: a wire EDM's program is read (kind "wire"): each slot an operation, the wire's threading (M60) at the machine's threading time
#    (thread_s), its own figure in every result. A mill's and a lathe's times are as they were.


def _bucket() -> Dict[str, float]:
    return {"cutting_s": 0.0, "rapid_s": 0.0, "retract_s": 0.0, "tool_change_s": 0.0, "index_s": 0.0, "dwell_s": 0.0, "spindle_s": 0.0,
            "thread_s": 0.0, "cutting_mm": 0.0, "rapid_mm": 0.0, "nominal_s": 0.0}


def timed_steps(prog: Program, m: MachineLimits) -> Iterator[Tuple[object, float, float]]:
    """
    Every step of the program in order with its seconds on the machine and the CAM-style seconds (length over programmed feed): a move,
    a tool change, a dwell, a spindle start. A feed move with no feed rate is given (step, -1, 0): it is not timed. Feed moves are timed
    as one chain with look-ahead, so they are given when the chain ends.
    """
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
                # The spindle's way up to the tool-change position, or back down: the machine's own distance (a program states none,
                # and a CAM screen's length over feed has none).
                yield step, time_to_change_position(m), 0.0
            elif step.kind == "index":
                # The table's turn to another work plane: the machine's own index time (a CAM screen's length over feed has none).
                yield step, m.index_s, 0.0
            elif step.kind == "dwell":
                yield step, step.seconds, step.seconds
            elif step.kind == "spindle_start":
                yield step, m.spindle_start_s, 0.0
            elif step.kind == "thread":
                # A wire EDM threads its wire in the machine's own time: a program states none.
                yield step, m.thread_s, m.thread_s
            else:
                yield step, 0.0, 0.0
    yield from flush()


def time_program(prog: Program, m: MachineLimits) -> Dict[str, Any]:
    """The program's time on the machine, from its parsed motion."""
    total = _bucket()
    per_op: Dict[int, Dict[str, float]] = {}

    def add(op: int, key: str, value: float) -> None:
        total[key] += value
        per_op.setdefault(op, _bucket())[key] += value

    # Per operation, the cut length at each programmed feed and each spindle speed: what it mostly cuts at.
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
        """The value the most length is cut at (the higher of two that tie), None for none."""
        return max(lengths.items(), key=lambda kv: (round(kv[1], 6), kv[0]))[0] if lengths else None

    operations = []
    for op in prog.operations:
        b = finish(per_op.get(op.index, _bucket()))
        operations.append({"index": op.index, "tool": op.tool, "label": op.label, "first_line": op.first_line, "last_line": op.last_line,
                           "holes": op.holes, "feed_mm_min": most(at_feed.get(op.index)), "rpm": most(at_rpm.get(op.index)), **b})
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
                    tapping_reverse_s: float = 0.0, spindle_limit_rpm: Optional[float] = None) -> Dict[str, Any]:
    """Read and time an NC program (see gcode.parse for what is read; `spindle_limit_rpm`, the machine's top spindle speed)."""
    return time_program(parse(text, kind, peck_clearance_mm, tapping_reverse_s, spindle_limit_rpm), machine)


def nc_program_times(text: str, machines: List[Tuple[str, MachineLimits, Optional[float]]], kind: str = "mill",
                     peck_clearance_mm: float = 0.5, tapping_reverse_s: float = 0.0) -> Dict[str, Dict[str, Any]]:
    """
    One NC program timed on several machines, by key: (key, the machine's dynamics, its top spindle speed or None). The program is read
    once for each top spindle speed among them (the speed changes the feeds it is read with, gcode.parse), then timed on each machine.
    """
    read: Dict[Optional[float], Program] = {}
    out: Dict[str, Dict[str, Any]] = {}
    for key, limits, rpm in machines:
        if rpm not in read:
            read[rpm] = parse(text, kind, peck_clearance_mm, tapping_reverse_s, rpm)
        out[key] = time_program(read[rpm], limits)
    return out
