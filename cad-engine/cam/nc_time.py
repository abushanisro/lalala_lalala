"""
An NC program's machining time on one machine: in total, by operation and by tool, split into cutting, rapid, tool change, dwell and
spindle starts, with the CAM system's own estimate (length over programmed feed, rapids at their rate) beside it.

A part's time is then known two ways: the costing calculators' (the workbook's formulas on the CAD features) and this one (the program
that will cut it). The result says what it assumed, what it could not read, and whether its time is complete.
"""
from __future__ import annotations

from dataclasses import asdict
from typing import Any, Dict, List

from cam.gcode import Event, Move, Program, UNREAD_MOTION, parse
from cam.motion import MachineLimits, time_feed_chain, time_rapid

VERSION = "nc-time-1"


def _bucket() -> Dict[str, float]:
    return {"cutting_s": 0.0, "rapid_s": 0.0, "tool_change_s": 0.0, "dwell_s": 0.0, "spindle_s": 0.0,
            "cutting_mm": 0.0, "rapid_mm": 0.0, "nominal_s": 0.0}


def time_program(prog: Program, m: MachineLimits) -> Dict[str, Any]:
    """The program's time on the machine, from its parsed motion."""
    total = _bucket()
    per_op: Dict[int, Dict[str, float]] = {}

    def add(op: int, key: str, value: float) -> None:
        total[key] += value
        per_op.setdefault(op, _bucket())[key] += value

    chain: List[Move] = []

    def flush() -> None:
        if not chain:
            return
        for mv, t in zip(chain, time_feed_chain(chain, m)):
            add(mv.op, "cutting_s", t.seconds)
            add(mv.op, "cutting_mm", mv.length)
            add(mv.op, "nominal_s", t.nominal_seconds)
        chain.clear()

    no_feed = 0
    for step in prog.steps:
        if isinstance(step, Move):
            if step.kind == "rapid":
                flush()
                t = time_rapid(step, m)
                add(step.op, "rapid_s", t.seconds)
                add(step.op, "rapid_mm", step.length)
                add(step.op, "nominal_s", t.nominal_seconds)
            elif not step.feed:
                no_feed += 1
            else:
                chain.append(step)
        elif isinstance(step, Event):
            flush()
            if step.kind == "tool_change":
                add(step.op, "tool_change_s", m.tool_change_s)
                add(step.op, "nominal_s", m.tool_change_s)
            elif step.kind == "dwell":
                add(step.op, "dwell_s", step.seconds)
                add(step.op, "nominal_s", step.seconds)
            elif step.kind == "spindle_start":
                add(step.op, "spindle_s", m.spindle_start_s)
    flush()

    def finish(b: Dict[str, float]) -> Dict[str, float]:
        out = {k: round(v, 3) for k, v in b.items()}
        out["total_s"] = round(b["cutting_s"] + b["rapid_s"] + b["tool_change_s"] + b["dwell_s"] + b["spindle_s"], 3)
        return out

    operations = []
    for op in prog.operations:
        b = finish(per_op.get(op.index, _bucket()))
        operations.append({"index": op.index, "tool": op.tool, "label": op.label, "first_line": op.first_line, "last_line": op.last_line, **b})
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
                   "holes": prog.holes},
        "operations": operations,
        "tools": list(tools.values()),
        "machine": asdict(m),
        "assumptions": assumptions,
        "warnings": warnings,
    }


def nc_program_time(text: str, machine: MachineLimits, kind: str = "mill", peck_clearance_mm: float = 0.5,
                    tapping_reverse_s: float = 0.0) -> Dict[str, Any]:
    """Read and time an NC program (see gcode.parse for what is read)."""
    return time_program(parse(text, kind, peck_clearance_mm, tapping_reverse_s), machine)
