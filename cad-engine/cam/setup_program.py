from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Sequence, Tuple

from cam.catalog import (CENTER_DRILLING, CHAMFER_MILLING, CONTOURING, CORNER_PICKING, DRILLING, FACING, FINISH_BORING,
                         FINISH_DOVETAIL_MILLING, GENERAL_MILL_FINISHING, PECKING, REAMING, ROUGH_BORING, ROUGH_MILLING, ROUNDING,
                         TAPPING)
from cam.gcode import frame_to_local, plane_frame

VERSION = "cam-setup-3"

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


TOOL_AWAY = ("M09", "M05", "G91 G28 Z0.", "G90")


@dataclass
class Block:
    side: int
    index: int
    tool: str
    label: str
    lines: List[str]
    operation: Optional[str] = None
    faces: List[int] = field(default_factory=list)


@dataclass
class Side:
    index: int
    name: str
    frame: Tuple[float, ...]
    banner: str
    modal: str
    blocks: List[Block]


def read_side(index: int, text: str, stated: Optional[Sequence[Dict[str, Any]]] = None) -> Side:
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
    if any(b.operation not in STAGE for s in sides for b in s.blocks):
        return [b for s in sides for b in s.blocks]
    out: List[Block] = []
    tool: Optional[str] = None
    on: Optional[int] = None
    for stage in sorted(set(STAGE.values())):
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
    left: Dict[str, int] = {}
    for blocks in wait.values():
        for b in blocks:
            left[b.tool] = left.get(b.tool, 0) + 1
    ready: Dict[str, int] = {}
    for b in now:
        ready[b.tool] = ready.get(b.tool, 0) + 1
    return max(now, key=lambda b: (ready[b.tool] / left[b.tool], ready[b.tool]))


def _fmt(v: float) -> str:
    s = f"{v:.3f}".rstrip("0")
    s = s + "0" if s.endswith(".") else s
    return "0.0" if s in ("-0.0", "-0.") else s


def _vector(v: float) -> str:
    s = f"{v:.6f}".rstrip("0")
    s = s + "0" if s.endswith(".") else s
    return "0.0" if s == "-0.0" else s


def _frame_comment(frame: Tuple[float, ...]) -> str:
    return "(MODEL FRAME " + " ".join(f"{v:.6f}" for v in frame) + ")"


def plane_call(base: Tuple[float, ...], side: Side) -> List[str]:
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
    base = sides[0]
    by_index = {s.index: s for s in sides}
    lines = ["%", f"O{number:04d} ({setup_title(number, of, sides)}) {_frame_comment(base.frame)}" + (f" ({base.banner})" if base.banner else ""),
             base.modal]
    on = base.index
    for k, block in enumerate(run):
        lines.extend(block.lines[:2])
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
