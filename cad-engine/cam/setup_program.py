"""
One NC program for each setup of a machine.

The planner (cam/generate.py) plans a part a side at a time: one program for each side it is cut from (a work plane), the same for
every machine. A machine does not run them one after another. It holds the part in a setup, reaches some of the sides in it by
turning its table, and cuts them together. Which sides a setup holds is the machine's own, from its axes (the backend's planSetups
says). What follows from that is here:

  order      the run order of a setup's operations
  assemble   the setup's one program, written from its sides' own operations

Nothing is planned here and no toolpath is changed. An operation's block is its side program's, line for line; only where it stands
in the program changes, and with it the tool changes and the table's turns between sides.

The order (the owner's costing engineer, 2026-12-17): by stage, then by tool. Every side of the setup is roughed (its bores too);
then every side's holes are spot drilled and drilled; then tapped; then every side is finished (its bores too); then its edges are
broken. Accuracy comes before tool changes: no side is finished while heavy cutting is still to come on another, and a tool is
saved only inside a stage. There the tool in the spindle goes on to every side it is next on before another is loaded, and the
tool loaded next is the one that can do most of its work now.

The stage goes before a side's planned order: a side planned "holes, then its bore" has the bore roughed with the roughing, its
holes made with the holes and the bore finished with the finishing. Inside a stage a side's planned order is never changed, which
is also why a tool can come back: two sides that use the same two tools in opposite orders cannot both be cut with one load of each.

What an operation needs done before it, as the planner plans them (cam/generate.py), and how the order keeps it:
  a spot before its drill, a pilot before its long drill (the long drill starts at the pilot's bottom)   one stage, planned order
  a hole drilled before it is tapped, reamed or fine bored (drilled undersize for that)                   an earlier stage
  a bore roughed before it is finished; several bores all roughed, then all finished                      an earlier stage
  a bore milled in helices is roughed from the solid: it needs no drilled start                           so it may go first
Not stated by a plan, so nothing here can keep it: whether a path counts on what another SIDE has cut (the sides are planned in the
order top, bottom, sides, angled, each on the stock the earlier ones leave), and how much the roughing leaves above a hole that
enters a 3D surface (a drill starts 2 mm above the finished surface; walls and floors are roughed to 0.3 and 0.2 mm). A feature
that has to be finished early because another is located from it is not stated either: no such exception is applied.

Pure Python: no geometry kernel, no I/O.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Sequence, Tuple

from cam.catalog import (CENTER_DRILLING, CHAMFER_MILLING, CONTOURING, CORNER_PICKING, DRILLING, FACING, FINISH_BORING,
                         FINISH_DOVETAIL_MILLING, GENERAL_MILL_FINISHING, PECKING, REAMING, ROUGH_BORING, ROUGH_MILLING, ROUNDING,
                         TAPPING)
from cam.gcode import frame_to_local, plane_frame

VERSION = "cam-setup-3"   # 3: an operation sends its tool away only when the next one cuts another side or with another tool
# 2: five stages (rough, holes, threads, finish, edges), and the stage goes before a side's planned order

# The stage of the work each catalog operation is, in the order the stages are run. Reaming is not in the engineer's list: a reamer
# sizes a hole that is already drilled, as a fine bore does, so it is read here as finishing.
ROUGH, HOLES, THREADS, FINISH, EDGES = 0, 1, 2, 3, 4
STAGE: Dict[str, int] = {
    FACING: ROUGH, ROUGH_MILLING: ROUGH, ROUGH_BORING: ROUGH,
    CENTER_DRILLING: HOLES, DRILLING: HOLES, PECKING: HOLES,
    TAPPING: THREADS,
    GENERAL_MILL_FINISHING: FINISH, CORNER_PICKING: FINISH, CONTOURING: FINISH, FINISH_BORING: FINISH, FINISH_DOVETAIL_MILLING: FINISH,
    REAMING: FINISH,
    CHAMFER_MILLING: EDGES, ROUNDING: EDGES,
}

_TOOL_CALL = re.compile(r"^T(\d+)\s+M0?6$")
_TITLE = re.compile(r"^O\d+\s*\(([^)]*)\)")
_PLANNED_NAME = re.compile(r"^SETUP \d+ - ")


# What ends an operation whose tool is not the next one's: coolant and spindle off, and up to the tool-change position. A planner's
# side program (cam/generate.py) and a setup's program end their operations with it.
TOOL_AWAY = ("M09", "M05", "G91 G28 Z0.", "G90")


@dataclass
class Block:
    """One operation of a side's program: its lines as the planner wrote them."""
    side: int                       # the side's place among the sides given
    index: int                      # its place in the side's own order
    tool: str                       # the tool it calls ("5")
    label: str                      # its name, the comment above its tool call
    lines: List[str]
    operation: Optional[str] = None  # the catalog operation the planner states for it; None where it states none
    faces: List[int] = field(default_factory=list)


@dataclass
class Side:
    """A side's program, read: its name, where it is on the part, and its operations."""
    index: int
    name: str                       # "TOP", "SIDE +X", "INDEXED, TILTED 30.0 DEG, TURNED 60.0 DEG"
    frame: Tuple[float, ...]        # its model frame (gcode.plane_frame)
    banner: str                     # the warning its title line carries
    modal: str                      # the line that sets its modes ("G21 G90 G17 G40 G49 G80 G94")
    blocks: List[Block]


def read_side(index: int, text: str, stated: Optional[Sequence[Dict[str, Any]]] = None) -> Side:
    """
    A planned side program split into its operations. `stated`: what the planner states of each operation that moves, in the
    program's order (its n-th tool call is the n-th entry): the catalog operation and the model's faces.
    Raises ValueError for a program that is not a planner's (no model frame, or no operations of the planner's shape).
    """
    lines = text.splitlines()
    head = next((k for k, line in enumerate(lines) if _TITLE.match(line.strip())), None)
    if head is None:
        raise ValueError("no program title line (O0001 (...))")
    comments = re.findall(r"\(([^)]*)\)", lines[head])
    frame = plane_frame(comments)
    if frame is None:
        raise ValueError("the program carries no model frame: it is not a program planned from a 3D model")
    name = _PLANNED_NAME.sub("", comments[0].strip())
    banner = next((c for c in reversed(comments) if "MODEL FRAME" not in c and c.strip() != comments[0].strip()), "")
    modal = next((line.strip() for line in lines[head + 1:] if line.strip() and not line.strip().startswith("(")), "")
    # An operation starts at the comment above a tool call and runs to the next one's comment, or to the program's end.
    starts = [k for k in range(head + 1, len(lines) - 1)
              if lines[k].strip().startswith("(") and _TOOL_CALL.match(lines[k + 1].strip())]
    end = next((k for k in range(len(lines) - 1, head, -1) if lines[k].strip().upper().startswith("M30")), len(lines))
    blocks: List[Block] = []
    for j, start in enumerate(starts):
        stop = starts[j + 1] if j + 1 < len(starts) else end
        said = stated[j] if stated is not None and j < len(stated) else None
        tool = _TOOL_CALL.match(lines[start + 1].strip())
        blocks.append(Block(side=index, index=j, tool=tool.group(1) if tool else "", label=lines[start].strip()[1:-1],
                            lines=[line for line in lines[start:stop] if line.strip()],
                            operation=str(said["operation"]) if said and said.get("operation") else None,
                            faces=[int(f) for f in (said.get("faces") or [])] if said else []))
    if stated is not None and len(stated) != len(blocks):
        raise ValueError(f"{name}: {len(stated)} operations are stated and {len(blocks)} are in the program")
    return Side(index=index, name=name, frame=frame, banner=banner, modal=modal, blocks=blocks)


def order(sides: Sequence[Side]) -> List[Block]:
    """
    The run order of one setup's operations, its sides given in the order they are planned.

    By stage, then by tool. The stages are run one after another over all the sides (STAGE): a later stage starts when no side has
    an operation of an earlier one left. Inside a stage only a side's next operation of that stage can be taken, so the order a
    side is planned in is kept there. Of those, the tool in the spindle goes on (on the side it is on first, then on the next side
    that waits for it). When no side waits for it, the next tool is the one with the largest share of its remaining work in the
    stage ready now (the rest of it waits behind another tool on its side, and would need the tool loaded again); between equals,
    the tool more sides wait for, then the first side in the planned order.

    Where an operation states no catalog operation (programs planned before they were stated) nothing says its stage: the sides
    are then run one after another, each whole, as they were planned.
    """
    if any(b.operation not in STAGE for s in sides for b in s.blocks):
        return [b for s in sides for b in s.blocks]
    out: List[Block] = []
    tool: Optional[str] = None
    on: Optional[int] = None
    for stage in sorted(set(STAGE.values())):
        # Each side's operations of the stage, the sides in the planned order.
        wait = {s.index: [b for b in s.blocks if STAGE[b.operation] == stage] for s in sides}    # type: ignore[index]
        while True:
            now = [blocks[0] for blocks in wait.values() if blocks]
            if not now:
                break
            same = [b for b in now if b.tool == tool]
            pick = next((b for b in same if b.side == on), same[0]) if same else _next_tool(now, wait)
            out.append(pick)
            wait[pick.side].pop(0)
            tool, on = pick.tool, pick.side
    return out


def _next_tool(now: Sequence[Block], wait: Dict[int, List[Block]]) -> Block:
    """The operation to load the next tool for (see order). `now`: the sides' next operations of the stage, in the planned order;
    `wait`: every operation of the stage still to run, by side."""
    left: Dict[str, int] = {}
    for blocks in wait.values():
        for b in blocks:
            left[b.tool] = left.get(b.tool, 0) + 1
    ready: Dict[str, int] = {}
    for b in now:
        ready[b.tool] = ready.get(b.tool, 0) + 1
    # max keeps the first of equals: the first side in the planned order.
    return max(now, key=lambda b: (ready[b.tool] / left[b.tool], ready[b.tool]))


def _fmt(v: float) -> str:
    """A coordinate as the planner writes one (cam/generate.py _fmt): to a micron, no trailing zeros."""
    s = f"{v:.3f}".rstrip("0")
    s = s + "0" if s.endswith(".") else s
    return "0.0" if s in ("-0.0", "-0.") else s


def _vector(v: float) -> str:
    """A direction's component: to six places, as a model frame states one."""
    s = f"{v:.6f}".rstrip("0")
    s = s + "0" if s.endswith(".") else s
    return "0.0" if s == "-0.0" else s


def _frame_comment(frame: Tuple[float, ...]) -> str:
    return "(MODEL FRAME " + " ".join(f"{v:.6f}" for v in frame) + ")"


def plane_call(base: Tuple[float, ...], side: Side) -> List[str]:
    """
    The lines that turn the table to a side: the tilted work plane by its zero and two of its axes (G68.2 P3: the X axis, then the
    tool's axis), stated in the setup's own coordinates (its first side's), then G53.1, which turns the table to it. The side's
    model frame rides on the call: our reader places the path on the model by it (cam/gcode.py).
    """
    zero = frame_to_local(base, (side.frame[0], side.frame[1], side.frame[2]))
    rows = base[3:]

    def along(axis: Tuple[float, ...]) -> Tuple[float, float, float]:
        return tuple(sum(axis[k] * rows[3 * r + k] for k in range(3)) for r in range(3))    # type: ignore[return-value]

    x, z = along(side.frame[3:6]), along(side.frame[9:12])
    return [
        "G69",
        f"G68.2 P3 Q1 X{_fmt(zero[0])} Y{_fmt(zero[1])} Z{_fmt(zero[2])} I{_vector(x[0])} J{_vector(x[1])} K{_vector(x[2])} {_frame_comment(side.frame)}",
        f"G68.2 P3 Q2 I{_vector(z[0])} J{_vector(z[1])} K{_vector(z[2])}",
        f"G53.1 ({side.name})",
    ]


def setup_title(number: int, of: int, sides: Sequence[Side]) -> str:
    more = len(sides) - 1
    return f"SETUP {number} OF {of} - {sides[0].name}" + (f" AND {more} MORE SIDE{'' if more == 1 else 'S'}" if more else "")


def write(number: int, of: int, sides: Sequence[Side], run: Sequence[Block]) -> str:
    """
    One setup's program: its sides' operations in the run order. The setup's coordinates are its first side's (the side the part is
    clamped for). Each operation is its side program's block as it was written; where the side changes, the table's turn to it
    follows the tool call. An operation ends by sending its tool away (cam/generate.py TOOL_AWAY) unless the next one cuts the same
    side with the same tool: that is decided here, in the order the setup runs, whatever its side's own program did.
    """
    base = sides[0]
    by_index = {s.index: s for s in sides}
    lines = ["%", f"O{number:04d} ({setup_title(number, of, sides)}) {_frame_comment(base.frame)}" + (f" ({base.banner})" if base.banner else ""),
             base.modal]
    on = base.index
    for k, block in enumerate(run):
        lines.extend(block.lines[:2])                      # its name and its tool call
        if block.side != on:
            lines.extend(plane_call(base.frame, by_index[block.side]))
            on = block.side
        body = list(block.lines[2:])
        while body and body[-1].strip() in TOOL_AWAY:
            body.pop()
        lines.extend(body)
        nxt = run[k + 1] if k + 1 < len(run) else None
        if nxt is None or nxt.tool != block.tool or nxt.side != block.side:
            lines.extend(TOOL_AWAY)
    lines += ["G69", "M30", "%"]
    return "\n".join(lines) + "\n"


def assemble(programs: Sequence[Dict[str, Any]], setups: Sequence[Sequence[int]]) -> List[Dict[str, Any]]:
    """
    The setup programs of one machine.

    `programs`: the part's planned side programs, each {name, gcode, operations}: its G-code and what the planner states of its
    operations (cam/generate.py). `setups`: the machine's setups in the order they are run, each the places (from 0) of the sides
    it holds among `programs`, in the order they are planned. Every side is in exactly one setup.

    Each setup: {name, gcode, frame: "setup", axis (the side the part is clamped for: its tool axis in the model), sides (their
    places and names), operations (in the run order, a program's n-th tool call its n-th entry: the side and the place in it the
    operation comes from, its catalog operation and faces)}.
    """
    held = [i for setup in setups for i in setup]
    if sorted(held) != list(range(len(programs))):
        raise ValueError("setups: each side program must be in exactly one setup")
    if any(len(setup) == 0 for setup in setups):
        raise ValueError("setups: a setup holds at least one side")
    sides = [read_side(i, str(p["gcode"]), p.get("operations")) for i, p in enumerate(programs)]
    out: List[Dict[str, Any]] = []
    for k, setup in enumerate(setups, start=1):
        own = [sides[i] for i in setup]
        run = order(own)
        out.append({
            "name": setup_title(k, len(setups), own),
            "frame": "setup",
            "axis": [round(v, 6) for v in own[0].frame[9:12]],
            "gcode": write(k, len(setups), own, run),
            "sides": [{"index": s.index, "name": s.name} for s in own],
            "operations": [{"side": b.side, "index": b.index, "operation": b.operation, "faces": b.faces} for b in run],
        })
    return out
