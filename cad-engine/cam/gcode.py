"""
An NC program, read into the motion a machine makes. Fanuc-style G-code, the dialect Mastercam's standard posts write.

What is read
  units          G20 (inch, converted to mm) / G21 (mm)
  positioning    G90 absolute / G91 incremental
  plane          G17 XY, G18 ZX, G19 YZ (arcs)
  motion         G0 rapid, G1 feed, G2/G3 arcs (I J K centre offsets, or R) with a helical axis
  feed           F; G94 per minute / G95 per revolution on a mill; on a lathe G98 per minute / G99 per revolution, G96 constant
                 surface speed (S in m/min, X a diameter), G97 rpm, G50 S the spindle limit
  dwell          G4 P (ms when an integer, s with a decimal point) or X (s)
  tool change    M6 (with the T before it), or on a lathe a T word alone
  spindle        M3 M4 M5 and S
  drilling       G81 G82 G83 G73 G84 G74 G85 G86 G89 (G76 G87 G88 timed as G85-like), G98 / G99 return level, R Q P, G80
  comments       ( ... ) and ; ... : kept, to name the operations
  work plane     G68.2 P3 (the plane by two vectors) with G53.1, and G69: a 3+2 program cuts each side of the part in that side's own
                 plane. The table's turn to a plane is an event (index); the plane's place on the part is read from the
                 (MODEL FRAME ...) comment our own programs carry on the call, so the path can be drawn on the model.

What is not read, and said so (the program's time is then incomplete, never guessed)
  subprograms (M98, M99, G65), macro variables (#), lathe roughing and threading cycles (G70-G76 on a lathe, G92 threading)
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple

INCH_MM = 25.4
WORD = re.compile(r"([A-Z])\s*([-+]?(?:\d+\.?\d*|\.\d+))")
# A G96 move that changes the diameter is timed in pieces of at most this much radius (mm), each at its mid radius's spindle speed.
CSS_PIECE_MM = 1.0


@dataclass
class Move:
    """One move of the program. kind: rapid | feed | arc. Lengths in mm, feed in mm/min (None for a rapid)."""
    kind: str
    start: Tuple[float, float, float]
    end: Tuple[float, float, float]
    length: float
    feed: Optional[float]
    line: int
    # Unit direction at the start and at the end (the same for a line), for cornering between moves.
    dir_in: Tuple[float, float, float] = (0.0, 0.0, 0.0)
    dir_out: Tuple[float, float, float] = (0.0, 0.0, 0.0)
    radius: Optional[float] = None
    op: int = 0
    # An arc's centre in its plane's two axes, the plane's axes (a, b, helical) and its signed sweep (radians, negative clockwise).
    center: Optional[Tuple[float, float]] = None
    axes: Optional[Tuple[int, int, int]] = None
    sweep: Optional[float] = None
    # The spindle speed the move is cut at (rpm; at the move's end on a lathe at constant surface speed), None for a rapid or no S.
    rpm: Optional[float] = None
    # The work plane the move is in: its place in Program.planes (0, the program's own, where it never calls another).
    plane: int = 0


@dataclass
class Event:
    """Something the machine does that is not a move: dwell (seconds), tool_change, spindle_start, spindle_stop, stop, index
    (the table's turn to another work plane), to_change / from_change (a mill's spindle going up to where it changes its tool,
    and coming back down to the part: the program states no distance for either, the machine does), and on a wire EDM thread (the
    wire threaded through the part, M60: the machine's own threading time) and wire_cut (the wire cut, M50)."""
    kind: str
    line: int
    seconds: float = 0.0
    op: int = 0


@dataclass
class Operation:
    index: int
    tool: Optional[str]
    label: str
    first_line: int
    last_line: int = 0
    holes: int = 0          # holes its drilling cycles make (one a cycle point)


@dataclass
class Program:
    steps: List[object] = field(default_factory=list)          # Move and Event, in program order
    operations: List[Operation] = field(default_factory=list)
    units: str = "mm"
    units_stated: bool = False
    blocks: int = 0
    warnings: Dict[str, Dict[str, object]] = field(default_factory=dict)
    holes: int = 0
    # The work planes the program cuts in, each as its model frame (plane_frame) or None where it states none: the program's own
    # first (from its title line), then each plane it turns to, in the order it does.
    planes: List[Optional[Tuple[float, ...]]] = field(default_factory=lambda: [None])
    # Where a wire EDM's wire stands before its first move (its program's G92), None for a program that states none.
    start: Optional[Tuple[float, float, float]] = None

    def warn(self, code: str, line: int, text: str) -> None:
        w = self.warnings.setdefault(code, {"code": code, "count": 0, "first_line": line, "text": text})
        w["count"] = int(w["count"]) + 1


# Codes that change the motion and are not read: their presence makes the time incomplete.
UNREAD_MOTION = {
    "subprogram": "a subprogram call (M98 / G65): its motion is not in this file",
    "macro": "a macro variable (#): the value is computed on the control",
    "lathe_cycle": "a lathe roughing or threading cycle (G70-G76, G92): its passes are computed on the control",
}


_FRAME = re.compile(r"MODEL FRAME((?:\s+[-+]?\d+(?:\.\d*)?(?:[eE][-+]?\d+)?){12})")
_PLANE_CALL = re.compile(r"G(?:68\.2|53\.1|69)(?![\d.])")
# A G68.2 line's own values: the plane's zero (X Y Z), its vectors or angles (I J K R) and which way it is stated (P Q). G53.1 may
# carry a P (which of two ways the table turns to the plane).
_PLANE_VALUE = {"G68.2": re.compile(r"[XYZIJKPQR]\s*[-+]?(?:\d+\.?\d*|\.\d+)"), "G53.1": re.compile(r"P\s*[-+]?(?:\d+\.?\d*|\.\d+)")}


def _without_plane_call(line: str) -> str:
    """A line without its work-plane call: the call's word and the values that are the call's own. What else the line says stays
    (a safety line's G20, G80 and G90 beside its G69), to be read as on any other line."""
    upper = line.upper()
    for word, values in _PLANE_VALUE.items():
        if word in upper:
            upper = values.sub(" ", upper)
    return _PLANE_CALL.sub(" ", upper).strip()


def plane_frame(comments: List[str]) -> Optional[Tuple[float, ...]]:
    """A work plane's model frame from a line's comments: twelve numbers, the plane's zero in the model then its X, Y and Z axes
    in the model (cam/generate.py Frame.comment writes them). None where the line carries none."""
    for c in comments:
        m = _FRAME.search(c)
        if m:
            return tuple(float(v) for v in m.group(1).split())
    return None


def frame_to_model(frame: Tuple[float, ...], p: Tuple[float, float, float]) -> Tuple[float, float, float]:
    """A point of a work plane, in the model."""
    o, a = frame[:3], frame[3:]
    return tuple(o[k] + p[0] * a[k] + p[1] * a[3 + k] + p[2] * a[6 + k] for k in range(3))     # type: ignore[return-value]


def frame_to_local(frame: Tuple[float, ...], p: Tuple[float, float, float]) -> Tuple[float, float, float]:
    """A point of the model, in a work plane."""
    o, a = frame[:3], frame[3:]
    d = (p[0] - o[0], p[1] - o[1], p[2] - o[2])
    return tuple(d[0] * a[3 * r] + d[1] * a[3 * r + 1] + d[2] * a[3 * r + 2] for r in range(3))  # type: ignore[return-value]


def same_tilt(a: Tuple[float, ...], b: Tuple[float, ...], tol: float = 1e-6) -> bool:
    """Two work planes the table stands the same way for: their axes are the same (only their zero differs)."""
    return all(abs(x - y) <= tol for x, y in zip(a[3:], b[3:]))


def _unit(v: Tuple[float, float, float]) -> Tuple[float, float, float]:
    n = math.sqrt(v[0] ** 2 + v[1] ** 2 + v[2] ** 2)
    return (0.0, 0.0, 0.0) if n == 0 else (v[0] / n, v[1] / n, v[2] / n)


class _State:
    def __init__(self, lathe: bool):
        self.lathe = lathe
        self.scale = 1.0                 # to mm
        self.absolute = True
        self.plane = 18 if lathe else 17
        self.motion: Optional[int] = None
        self.pos = [0.0, 0.0, 0.0]       # x y z in mm; on a lathe x is a radius
        self.feed: Optional[float] = None    # as programmed, in the program's units
        self.per_rev = lathe             # Fanuc lathes start in G99 (per revolution)
        self.css = False
        self.speed = 0.0                 # S: rpm, or m/min under G96
        self.max_rpm: Optional[float] = None
        self.spindle_on = False
        self.tool: Optional[str] = None
        self.pending_tool: Optional[str] = None
        self.retract_initial = True      # G98 (mill): back to the initial level
        self.cycle_r: Optional[float] = None
        self.cycle_z: Optional[float] = None
        self.cycle_q: Optional[float] = None
        self.cycle_p: float = 0.0
        self.work_plane = 0              # the work plane the tool is in (Program.planes)
        self.called: Optional[Tuple[float, ...]] = None     # a plane called by G68.2, until G53.1 turns the table to it
        # A mill's spindle is up at its tool-change position: where a program starts, and after a G28, a G53 or a tool change.
        self.at_change = not lathe


LIVE_TOOL_TITLE = "LIVE TOOL"      # a lathe's program whose title starts so is its live tools' work (cam/turning.py live_tool_work)
_TITLE = re.compile(r"^O\d+\s*\(([^)]*)\)", re.MULTILINE)


def reading_kind(text: str, kind: str) -> str:
    """
    How a program of a machine of `kind` is read. A lathe's live tools mill and drill as a mill does (X, Y, Z in mm, feed per minute,
    canned drilling cycles), so their programs are written and read as a mill's: the program says so in its title, and the part's
    programs stay one set of its lathe.
    """
    if kind != "lathe":
        return kind
    title = _TITLE.search(text)
    return "mill" if title and title.group(1).startswith(LIVE_TOOL_TITLE) else kind


def parse(text: str, kind: str = "mill", peck_clearance_mm: float = 0.5, tapping_reverse_s: float = 0.0,
          spindle_limit_rpm: Optional[float] = None) -> Program:
    """
    The program's motion. `kind` is mill or lathe (a lathe reads X as a diameter and G98/G99 as feed modes). `peck_clearance_mm` is
    how far above the last depth a deep-drilling peck comes back down to at rapid (the control's own setting, Fanuc parameter 5115).
    `spindle_limit_rpm` is the machine's top spindle speed: a program written for a faster spindle turns at it, and a feed per minute
    falls with it (the same feed per tooth, or per revolution when tapping): what a machinist does to run the program on this machine.
    """
    limit = spindle_limit_rpm if spindle_limit_rpm is not None and spindle_limit_rpm > 0 else None
    lathe = reading_kind(text, kind) == "lathe"
    # A wire EDM's program is read as a mill's (X, Y, Z in mm, feed per minute). It changes no tool, so its operations are marked
    # another way: a block that is a sequence number and a comment alone starts one (cam/wire_edm.py writes each slot so).
    wire = kind == "wire"
    s = _State(lathe)
    prog = Program()
    pending_comments: List[str] = []
    op_index = -1

    def start_operation(line: int) -> None:
        nonlocal op_index, pending_comments
        op_index += 1
        label = " / ".join(c for c in pending_comments if c)[:200]
        prog.operations.append(Operation(index=op_index, tool=s.tool, label=label, first_line=line))
        pending_comments = []

    def ensure_operation(line: int) -> None:
        if op_index < 0:
            start_operation(line)

    def to_change(line: int) -> None:
        """The spindle goes up to the tool-change position, in the operation it leaves. Already there: no travel."""
        if lathe or s.at_change:
            return
        ensure_operation(line)
        prog.steps.append(Event("to_change", line, 0.0, op_index))
        s.at_change = True

    def turn_to(frame: Optional[Tuple[float, ...]], line: int) -> None:
        """The table turns to a work plane. The tool is where it was on the part, now read in the new plane's own coordinates
        (so the move that follows is as long as it is on the part). A plane the table already stands for (the same axes, another
        zero) takes no turn. A call that states no plane (another post's G68.2) is a turn we cannot place: counted, not drawn."""
        was = prog.planes[s.work_plane]
        if frame is None:
            ensure_operation(line)
            prog.steps.append(Event("index", line, 0.0, op_index))
            prog.warn("work_plane", line, "a tilted work plane (G68.2) with no model frame: its turn is timed, its path is not placed on the model")
            return
        if was is not None:
            s.pos = list(frame_to_local(frame, frame_to_model(was, (s.pos[0], s.pos[1], s.pos[2]))))
        prog.planes.append(frame)
        s.work_plane = len(prog.planes) - 1
        if was is None or not same_tilt(was, frame):
            ensure_operation(line)
            prog.steps.append(Event("index", line, 0.0, op_index))

    def feed_mm_min(x_radius: float) -> Optional[float]:
        if s.feed is None:
            return None
        f = s.feed * s.scale
        if not s.per_rev:
            # A spindle programmed above the machine's top speed turns at it: the feed per minute falls in proportion.
            if limit is not None and not s.css and s.speed > limit:
                prog.warn("spindle_limit", n, f"spindle speeds above this machine's {limit:g} rpm run at it, their feeds slowed in proportion")
                return f * limit / s.speed
            return f
        rpm = spindle_rpm(x_radius)
        return None if rpm is None else f * rpm

    def spindle_rpm(x_radius: float) -> Optional[float]:
        if s.speed <= 0:
            return None
        if s.css:
            d = max(2.0 * abs(x_radius), 1.0)
            rpm = s.speed * 1000.0 / (math.pi * d)
        else:
            rpm = s.speed
        rpm = min(rpm, s.max_rpm) if s.max_rpm else rpm
        return min(rpm, limit) if limit is not None else rpm

    def add_line(kind_: str, end: List[float], line: int, feed: Optional[float]) -> None:
        start = tuple(s.pos)
        delta = (end[0] - start[0], end[1] - start[1], end[2] - start[2])
        length = math.sqrt(sum(d * d for d in delta))
        if length > 1e-9:
            ensure_operation(line)
            d = _unit(delta)
            prog.steps.append(Move(kind_, start, tuple(end), length, feed, line, d, d, None, op_index,
                                   rpm=None if kind_ == "rapid" else spindle_rpm(end[0]), plane=s.work_plane))
        s.pos = list(end)

    def add_arc(clockwise: bool, end: List[float], words: Dict[str, float], line: int, feed: Optional[float]) -> None:
        # The two axes of the plane and the helical one.
        a, b, h = {17: (0, 1, 2), 18: (2, 0, 1), 19: (1, 2, 0)}[s.plane]
        start = s.pos
        sa, sb, ea, eb = start[a], start[b], end[a], end[b]
        if "R" in words:
            r = words["R"] * s.scale
            chord = math.hypot(ea - sa, eb - sb)
            if chord < 1e-9 or abs(r) < chord / 2 - 1e-6:
                prog.warn("arc_radius", line, "an arc whose R is shorter than half its chord: timed as a line")
                add_line("feed", end, line, feed)
                return
            mid = ((sa + ea) / 2, (sb + eb) / 2)
            dist = math.sqrt(max(r * r - (chord / 2) ** 2, 0.0))
            # Perpendicular to the chord, to the side the direction and the sign of R pick.
            nx, ny = -(eb - sb) / chord, (ea - sa) / chord
            side = 1.0 if (not clockwise) == (r > 0) else -1.0
            ca, cb = mid[0] + side * nx * dist, mid[1] + side * ny * dist
            radius = abs(r)
        else:
            off = {0: "I", 1: "J", 2: "K"}
            oa, ob = words.get(off[a], 0.0) * s.scale, words.get(off[b], 0.0) * s.scale
            ca, cb = sa + oa, sb + ob
            radius = math.hypot(sa - ca, sb - cb)
        a0 = math.atan2(sb - cb, sa - ca)
        a1 = math.atan2(eb - cb, ea - ca)
        sweep = a1 - a0
        if clockwise:
            if sweep >= -1e-9:
                sweep -= 2 * math.pi
        else:
            if sweep <= 1e-9:
                sweep += 2 * math.pi
        rise = end[h] - start[h]
        length = math.hypot(abs(sweep) * radius, rise)
        if length < 1e-9:
            s.pos = list(end)
            return
        ensure_operation(line)

        def tangent(angle: float) -> Tuple[float, float, float]:
            t = [0.0, 0.0, 0.0]
            sign = -1.0 if clockwise else 1.0
            t[a] = -math.sin(angle) * sign * radius
            t[b] = math.cos(angle) * sign * radius
            t[h] = rise / abs(sweep) if abs(sweep) > 1e-12 else 0.0
            return _unit((t[0], t[1], t[2]))

        prog.steps.append(Move("arc", tuple(start), tuple(end), length, feed, line, tangent(a0), tangent(a0 + sweep), radius, op_index,
                               (ca, cb), (a, b, h), sweep, spindle_rpm(end[0]), plane=s.work_plane))
        s.pos = list(end)

    def drill_cycle(code: int, x: float, y: float, words: Dict[str, float], line: int, feed: Optional[float]) -> None:
        """One hole of a canned cycle at (x, y): rapid over it, rapid to R, the cycle's own moves, back to R or the initial level."""
        if s.cycle_z is None:
            prog.warn("cycle_no_depth", line, "a drilling cycle with no depth (Z): not timed")
            return
        initial = s.pos[2]
        r = s.cycle_r if s.cycle_r is not None else initial
        z = s.cycle_z
        prog.holes += 1
        if prog.operations:
            prog.operations[-1].holes += 1
        add_line("rapid", [x, y, initial], line, None)
        add_line("rapid", [x, y, r], line, None)
        if code in (83, 73) and s.cycle_q and s.cycle_q > 0:
            depth = r
            q = s.cycle_q
            while depth - q > z + 1e-9:
                target = depth - q
                start_from = depth + peck_clearance_mm if depth < r else r
                if depth < r:
                    add_line("rapid", [x, y, start_from], line, None)
                add_line("feed", [x, y, target], line, feed)
                back = r if code == 83 else target + peck_clearance_mm
                add_line("rapid", [x, y, back], line, None)
                depth = target
            if depth < r:
                add_line("rapid", [x, y, depth + peck_clearance_mm], line, None)
            add_line("feed", [x, y, z], line, feed)
        else:
            add_line("feed", [x, y, z], line, feed)
        if code in (82, 89) and s.cycle_p > 0:
            prog.steps.append(Event("dwell", line, s.cycle_p, op_index))
        if code in (84, 74):
            if tapping_reverse_s > 0:
                prog.steps.append(Event("dwell", line, tapping_reverse_s, op_index))
            add_line("feed", [x, y, r], line, feed)
        elif code in (85, 89, 76, 87, 88):
            add_line("feed", [x, y, r], line, feed)
        else:
            add_line("rapid", [x, y, r], line, None)
        if s.retract_initial:
            add_line("rapid", [x, y, initial], line, None)
        if code in (76, 87, 88):
            prog.warn("cycle_approx", line, f"G{code} is timed as a feed in and out: its shift and orientation moves are not read")

    lines = text.splitlines()
    for n, raw in enumerate(lines, start=1):
        line = raw.strip()
        if not line or line == "%":
            continue
        comments = re.findall(r"\(([^)]*)\)", line)
        line = re.sub(r"\([^)]*\)", " ", line)
        if ";" in line:
            comments.append(line.split(";", 1)[1])
            line = line.split(";", 1)[0]
        # A program-number line's comments are the program's title, not an operation's name: where it carries the program's model
        # frame, that is the plane the program starts in.
        if re.match(r"^O\d", line.strip().upper()):
            prog.planes[0] = plane_frame(comments)
        # A work-plane call (G68.2, G53.1, G69) is no move, and its comments name the plane, not an operation. G68.2 states the
        # plane (its X Y Z I J K are the plane's, not a position to go to); G53.1 turns the table to it. Only the call is taken
        # out of the line: a post's safety line holds G69 beside the units and the modes, and those are read as ever.
        elif _PLANE_CALL.search(line.upper()):
            upper = line.upper()
            if "G68.2" in upper:
                s.called = plane_frame(comments) or s.called
            if "G53.1" in upper:
                turn_to(s.called, n)
                s.called = None
            line = _without_plane_call(line)
            if not line:
                prog.blocks += 1
                continue
        else:
            pending_comments.extend(c.strip() for c in comments if c.strip())
        code = line.upper().strip()
        if code.startswith("/"):
            code = code[1:]
        if not code:
            continue
        if "#" in code:
            prog.warn("macro", n, UNREAD_MOTION["macro"])
            continue
        prog.blocks += 1
        words_list = [(k, float(v)) for k, v in WORD.findall(code)]
        if wire and comments and words_list and all(k == "N" for k, _ in words_list):
            # Its label is this block's own comment: the comments before it are the passes of the slot before (ROUGH, SKIM 1).
            pending_comments = [c.strip() for c in comments if c.strip()]
            start_operation(n)
            continue
        gs = [int(v) if float(v).is_integer() else v for k, v in words_list if k == "G"]
        ms = [int(v) for k, v in words_list if k == "M"]
        words: Dict[str, float] = {}
        for k, v in words_list:
            if k not in ("G", "M"):
                words[k] = v

        for g in gs:
            if g == 20:
                s.scale, prog.units, prog.units_stated = INCH_MM, "inch", True
            elif g == 21:
                s.scale, prog.units, prog.units_stated = 1.0, "mm", True
            elif g == 90:
                s.absolute = True
            elif g == 91:
                s.absolute = False
            elif g in (17, 18, 19):
                s.plane = g
            elif g in (0, 1, 2, 3):
                s.motion = g
            elif lathe and g in (32, 33):
                s.motion = 1            # a threading pass: a straight cut at the thread's lead a revolution
            elif g == 80:
                s.motion = None
            elif g == 94 and not lathe:
                s.per_rev = False
            elif g == 95 and not lathe:
                s.per_rev = True
            elif lathe and g == 98:
                s.per_rev = False
            elif lathe and g == 99:
                s.per_rev = True
            elif not lathe and g == 98:
                s.retract_initial = True
            elif not lathe and g == 99:
                s.retract_initial = False
            elif g == 96:
                s.css = True
            elif g == 97:
                s.css = False
            elif g == 50 and lathe and "S" in words:
                s.max_rpm = words["S"]
            elif g == 4:
                p = words.get("P")
                secs = (p / 1000.0 if float(p).is_integer() else p) if p is not None else words.get("X", words.get("U", 0.0))
                ensure_operation(n)
                prog.steps.append(Event("dwell", n, float(secs or 0.0), op_index))
            elif g == 65:
                prog.warn("subprogram", n, UNREAD_MOTION["subprogram"])
            elif lathe and g in (70, 71, 72, 73, 74, 75, 76, 92):
                prog.warn("lathe_cycle", n, UNREAD_MOTION["lathe_cycle"])
            elif not lathe and g in (73, 74, 76, 81, 82, 83, 84, 85, 86, 87, 88, 89):
                s.motion = g

        if "F" in words:
            s.feed = words["F"]
        if "S" in words and not (lathe and 50 in gs):
            s.speed = words["S"]
        if "T" in words:
            t = str(int(words["T"]))
            if lathe:
                # A lathe indexes its turret on the T word itself (T0101): a new tool is a new operation.
                if t[: max(len(t) - 2, 1)] != (s.tool or "")[: max(len(s.tool or "") - 2, 1)]:
                    s.tool = t
                    start_operation(n)
                    prog.steps.append(Event("tool_change", n, 0.0, op_index))
            else:
                s.pending_tool = t
        for m in ms:
            if m == 6:
                # The tool already in the spindle is not changed: a control skips the swap (Haas ignores the M6, a Fanuc tool change
                # macro checks the spindle's tool first), so only a different tool, or the first, takes the change's time. The M6
                # still starts an operation: a CAM post writes one for each, the same tool or not.
                tool = s.pending_tool or s.tool
                changed = s.tool is None or tool != s.tool
                if changed:
                    to_change(n)        # the M6 takes the spindle up itself where the program did not (no G28 before it)
                s.tool = tool
                start_operation(n)
                if changed:
                    prog.steps.append(Event("tool_change", n, 0.0, op_index))
            elif m in (3, 4):
                if not s.spindle_on:
                    ensure_operation(n)
                    prog.steps.append(Event("spindle_start", n, 0.0, op_index))
                s.spindle_on = True
            elif m == 5:
                s.spindle_on = False
            elif wire and m in (60, 50):
                # The wire threaded through the part (M60) takes the machine's threading time; cutting it (M50) is part of that.
                ensure_operation(n)
                prog.steps.append(Event("thread" if m == 60 else "wire_cut", n, 0.0, op_index))
            elif m == 98:
                prog.warn("subprogram", n, UNREAD_MOTION["subprogram"])
            elif m in (0, 1):
                ensure_operation(n)
                prog.steps.append(Event("stop", n, 0.0, op_index))

        has_axis = any(k in words for k in ("X", "Y", "Z", "U", "W"))
        if not has_axis or 4 in gs:
            continue
        if not lathe and (28 in gs or 53 in gs):
            # A return to the machine's own reference (G28) or a move in its own coordinates (G53): with a Z word the spindle goes
            # up to the tool-change position. Its words are the machine's, not a place on the part, so no move is read from them.
            if "Z" in words:
                to_change(n)
            continue
        if wire and 92 in gs:
            # A wire program says where its wire stands before its first move (G92: this place is X, Y, Z): no move is made.
            for axis, key in ((0, "X"), (1, "Y"), (2, "Z")):
                if key in words:
                    s.pos[axis] = words[key] * s.scale
            if not any(isinstance(step, Move) for step in prog.steps):
                prog.start = (s.pos[0], s.pos[1], s.pos[2])
            continue
        if s.at_change and "Z" in words:
            # The first move in Z after the tool-change position: the spindle comes back down to the part, in the operation it starts.
            ensure_operation(n)
            prog.steps.append(Event("from_change", n, 0.0, op_index))
            s.at_change = False
        target = list(s.pos)
        for axis, key, inc_key in ((0, "X", "U"), (1, "Y", "V"), (2, "Z", "W")):
            if lathe and axis == 0:
                if "X" in words:
                    target[0] = words["X"] * s.scale / 2.0 if s.absolute else s.pos[0] + words["X"] * s.scale / 2.0
                elif "U" in words:
                    target[0] = s.pos[0] + words["U"] * s.scale / 2.0
                continue
            if lathe and axis == 2 and "W" in words:
                target[2] = s.pos[2] + words["W"] * s.scale
                continue
            if key in words:
                v = words[key] * s.scale
                target[axis] = v if s.absolute else s.pos[axis] + v
        motion = s.motion
        if motion is None:
            s.pos = target
            continue
        if motion == 0:
            add_line("rapid", target, n, None)
        elif motion == 1:
            # Under constant surface speed (G96) the spindle speeds up as the tool moves to the centre: a move that changes the diameter
            # is cut at every radius it passes, not at its end's (to X0 that is the spindle limit, and a whole face timed at top speed).
            # It is timed in pieces of at most CSS_PIECE_MM of radius, each at the speed of its mid radius: for rpm = 1000 vc / (pi D) the
            # mid radius gives a piece's time exactly, pi (r1^2 - r0^2) / (f 1000 vc), and collinear pieces add no slow-down.
            r0, r1 = abs(s.pos[0]), abs(target[0])
            if lathe and s.css and s.per_rev and abs(r1 - r0) > CSS_PIECE_MM:
                pieces = math.ceil(abs(r1 - r0) / CSS_PIECE_MM)
                start = list(s.pos)
                for k in range(1, pieces + 1):
                    point = [start[i] + (target[i] - start[i]) * k / pieces for i in range(3)]
                    mid_r = (abs(start[0] + (target[0] - start[0]) * (k - 0.5) / pieces))
                    add_line("feed", point, n, feed_mm_min(mid_r))
            else:
                add_line("feed", target, n, feed_mm_min(target[0]))
        elif motion in (2, 3):
            add_arc(motion == 2, target, words, n, feed_mm_min(target[0]))
        else:
            # A drilling cycle: its R, Q and P are modal, as its depth is.
            if "R" in words:
                s.cycle_r = words["R"] * s.scale if s.absolute else s.pos[2] + words["R"] * s.scale
            if "Q" in words:
                s.cycle_q = words["Q"] * s.scale
            if "P" in words:
                p = words["P"]
                s.cycle_p = p / 1000.0 if float(p).is_integer() else p
            if "Z" in words:
                s.cycle_z = target[2]
            if not s.absolute:
                prog.warn("cycle_incremental", n, "a drilling cycle in incremental mode (G91): timed as if its values were absolute")
            ensure_operation(n)
            drill_cycle(int(motion), target[0], target[1], words, n, feed_mm_min(target[0]))

    for i, op in enumerate(prog.operations):
        nxt = prog.operations[i + 1].first_line - 1 if i + 1 < len(prog.operations) else len(lines)
        op.last_line = nxt
    return prog
