"""
A wire EDM's NC program for the slots a part's route cuts by wire, written from the model's own faces.

A wire cuts straight through the part along one direction, so a slot it can cut has walls that all run along that direction and no
floor. The wire's outline is then the slot's own: its walls cut by a plane across the wire, half way through the wall. That outline is
what the program follows, once for the rough cut and once more for each skim, at the feeds the caller states for each (the part's
costing works them out from the machine's technology table and the wall's thickness: the program and the cost are timed from the
same passes). The program is the outline itself with cutter compensation called (G41 / G42 and an offset number for each pass), as a
wire program is written: the wire's radius and its spark gap are the machine's own offsets, not figures of this program.

  closed slot   the wire is threaded through a start hole inside it (M60), cuts in to the outline, goes round it for each pass,
                comes back, and is cut (M50);
  open slot     the wire comes in from outside the part at the slot's mouth, follows the outline to the other side of the mouth
                and leaves; each further pass goes back the other way.

What cannot be cut this way is not given a path: a slot with a floor (a wire does not cut blind), walls that do not share one wire
direction (a taper), a wall that measures other than the thickness the passes were worked out for, a slit too narrow for an outline,
an outline that is not one line. Each is returned in `not_generated` with the reason, and keeps the time its costing gives it.

Programs are read and timed by the reader every other program is (cam/gcode.py, kind "wire": an N block with a comment starts an
operation, M60 is the wire's threading), so the time of a slot is the time of its recorded moves.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

VERSION = "cam-wire-1"

# How far outside the part an open slot's cut starts and ends, along the slot's own wall (mm). An assumption: the wire must start in
# the open; the distance is the programmer's.
LEAD_MM = 3.0
# An arc of the outline is written as chords no further than this from it (mm).
CHORD_MM = 0.01
# A wall runs along the wire when it is within this of it (degrees): a drawn draft or taper is more.
AXIS_TOL_DEG = 0.5
# The wall may measure this far from the thickness the passes were worked out for (mm, or this share of it when larger).
WALL_TOL_MM = 0.5
WALL_TOL_SHARE = 0.05
# Two ends of the outline's pieces are one point within this (mm).
JOIN_MM = 1e-3
# A slot narrower than two kerfs is one cut along it, not an outline (the costing's rule, wire-edm-time.ts KERF_MM): no outline here.
KERF_MM = 0.33


@dataclass
class WirePass:
    """One pass round a slot: its name ("ROUGH", "SKIM 1") and its feed along the outline (mm/min)."""
    name: str
    feed_mm_min: float


@dataclass
class WireSlot:
    """A slot to cut: the caller's key for it, its label, its faces in the model, the wall it goes through, and its passes."""
    key: str
    label: str
    faces: Tuple[int, ...]
    thickness_mm: float
    passes: Tuple[WirePass, ...]


class NotCut(Exception):
    """A slot is given no path. Why is this module's own sentence, noted where it is found (`_no`), never an error's text."""


def _no(why: List[str], reason: str) -> NotCut:
    """Notes why a slot is not cut, and gives the exception that stops its planning."""
    why.append(reason)
    return NotCut()


def _unit(v: np.ndarray) -> np.ndarray:
    n = float(np.linalg.norm(v))
    return v / n if n > 0 else v


def _canonical(axis: np.ndarray) -> np.ndarray:
    """A direction and its opposite are one wire direction: the one whose largest component is positive."""
    a = _unit(np.asarray(axis, dtype=float))
    k = int(np.argmax(np.abs(a)))
    return a if a[k] >= 0 else -a


def _walls(shape: Any, numbers: Sequence[int], why: List[str]) -> List[Any]:
    from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
    from OCC.Core.TopExp import topexp  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore
    from OCC.Core.TopTools import TopTools_IndexedMapOfShape  # type: ignore
    faces = TopTools_IndexedMapOfShape()
    topexp.MapShapes(shape, TopAbs_FACE, faces)
    out = []
    for n in numbers:
        if not 0 <= int(n) < faces.Size():
            raise _no(why, f"face {n} is not a face of the model")
        out.append(topods.Face(faces.FindKey(int(n) + 1)))
    if not out:
        raise _no(why, "the slot names no face of the model")
    return out


def _wire_axis(walls: Sequence[Any], why: List[str]) -> np.ndarray:
    """The one direction every wall runs along: a round wall's axis, else across two flat walls that are not parallel."""
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.GeomAbs import GeomAbs_Cylinder, GeomAbs_Plane  # type: ignore
    normals: List[np.ndarray] = []
    axes: List[np.ndarray] = []
    for face in walls:
        surface = BRepAdaptor_Surface(face, True)
        kind = surface.GetType()
        if kind == GeomAbs_Plane:
            d = surface.Plane().Axis().Direction()
            normals.append(np.array([d.X(), d.Y(), d.Z()]))
        elif kind == GeomAbs_Cylinder:
            d = surface.Cylinder().Axis().Direction()
            axes.append(np.array([d.X(), d.Y(), d.Z()]))
        else:
            raise _no(why, "a wall is neither flat nor round: its outline is not one a straight wire follows")
    axis: Optional[np.ndarray] = _canonical(axes[0]) if axes else None
    sin_tol = math.sin(math.radians(AXIS_TOL_DEG))
    if axis is None:
        for i in range(len(normals)):
            for j in range(i + 1, len(normals)):
                across = np.cross(normals[i], normals[j])
                if np.linalg.norm(across) > sin_tol:
                    axis = _canonical(across)
                    break
            if axis is not None:
                break
    if axis is None:
        raise _no(why, "its walls are all parallel: they give no one direction for the wire")
    for a in axes:
        if np.linalg.norm(np.cross(a, axis)) > sin_tol:
            raise _no(why, "its walls do not run along one direction (a taper is not generated)")
    floors = 0
    for n in normals:
        along = abs(float(np.dot(n, axis)))
        if along > 1.0 - 1e-6 or along > math.cos(math.radians(AXIS_TOL_DEG)):
            floors += 1
        elif along > sin_tol:
            raise _no(why, "its walls do not run along one direction (a taper is not generated)")
    if floors:
        raise _no(why, "the slot has a floor: a wire cuts through the part, not to a depth")
    return axis


def _along(walls: Sequence[Any], axis: np.ndarray, why: List[str]) -> Tuple[float, float]:
    """Where the walls start and end along the wire, from their corners."""
    from OCC.Core.BRep import BRep_Tool  # type: ignore
    from OCC.Core.TopAbs import TopAbs_VERTEX  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore
    lo, hi = math.inf, -math.inf
    for face in walls:
        ex = TopExp_Explorer(face, TopAbs_VERTEX)
        while ex.More():
            p = BRep_Tool.Pnt(topods.Vertex(ex.Current()))
            h = float(np.dot(np.array([p.X(), p.Y(), p.Z()]), axis))
            lo, hi = min(lo, h), max(hi, h)
            ex.Next()
    if not math.isfinite(lo) or hi - lo <= 1e-6:
        raise _no(why, "its walls have no height along the wire")
    return lo, hi


def _outline(walls: Sequence[Any], axis: np.ndarray, height: float, why: List[str]) -> List[np.ndarray]:
    """The walls cut by the plane across the wire at `height`: one line of model points, closed when its ends meet."""
    from OCC.Core.BRep import BRep_Builder  # type: ignore
    from OCC.Core.BRepAdaptor import BRepAdaptor_Curve  # type: ignore
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Section  # type: ignore
    from OCC.Core.GCPnts import GCPnts_QuasiUniformDeflection  # type: ignore
    from OCC.Core.gp import gp_Dir, gp_Pln, gp_Pnt  # type: ignore
    from OCC.Core.TopAbs import TopAbs_EDGE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopoDS import TopoDS_Compound, topods  # type: ignore
    compound = TopoDS_Compound()
    builder = BRep_Builder()
    builder.MakeCompound(compound)
    for face in walls:
        builder.Add(compound, face)
    at = axis * height
    section = BRepAlgoAPI_Section(compound, gp_Pln(gp_Pnt(float(at[0]), float(at[1]), float(at[2])), gp_Dir(float(axis[0]), float(axis[1]), float(axis[2]))))
    section.Build()
    if not section.IsDone():
        raise _no(why, "its walls could not be cut across the wire")
    pieces: List[List[np.ndarray]] = []
    ex = TopExp_Explorer(section.Shape(), TopAbs_EDGE)
    while ex.More():
        curve = BRepAdaptor_Curve(topods.Edge(ex.Current()))
        sampled = GCPnts_QuasiUniformDeflection(curve, CHORD_MM)
        if sampled.IsDone() and sampled.NbPoints() >= 2:
            pieces.append([np.array([sampled.Value(i).X(), sampled.Value(i).Y(), sampled.Value(i).Z()]) for i in range(1, sampled.NbPoints() + 1)])
        ex.Next()
    if not pieces:
        raise _no(why, "its walls give no outline across the wire")
    # Join the pieces end to end into one line.
    line = pieces.pop(0)
    while pieces:
        for k, piece in enumerate(pieces):
            if np.linalg.norm(piece[0] - line[-1]) <= JOIN_MM:
                line.extend(piece[1:])
            elif np.linalg.norm(piece[-1] - line[-1]) <= JOIN_MM:
                line.extend(piece[-2::-1])
            elif np.linalg.norm(piece[-1] - line[0]) <= JOIN_MM:
                line[:0] = piece[:-1]
            elif np.linalg.norm(piece[0] - line[0]) <= JOIN_MM:
                line[:0] = piece[:0:-1]
            else:
                continue
            pieces.pop(k)
            break
        else:
            raise _no(why, "its walls do not make one outline (they are not joined to each other)")
    return line


def _frame(axis: np.ndarray) -> np.ndarray:
    """The program's X, Y and Z in the model (rows): Z along the wire, X the model axis least along it."""
    helper = np.eye(3)[int(np.argmin(np.abs(axis)))]
    x = _unit(helper - axis * float(np.dot(helper, axis)))
    return np.array([x, np.cross(axis, x), axis])


def _signed_area(points: Sequence[Tuple[float, float]]) -> float:
    return 0.5 * sum(points[i][0] * points[(i + 1) % len(points)][1] - points[(i + 1) % len(points)][0] * points[i][1] for i in range(len(points)))


def _length(points: Sequence[Tuple[float, float]]) -> float:
    return sum(math.dist(points[i], points[i + 1]) for i in range(len(points) - 1))


@dataclass
class _Cut:
    slot: WireSlot
    closed: bool
    points: List[Tuple[float, float]]     # the outline in the program's X, Y: closed ones repeat their first point at the end
    top: float                            # the wall's top along the wire (program Z)
    thickness: float
    start: Tuple[float, float]            # where the wire is threaded (closed) or comes in from (open)
    end: Tuple[float, float]              # where an open slot's wire leaves; a closed one's start


def _plan(shape: Any, slot: WireSlot, why: List[str]) -> Tuple[np.ndarray, _Cut]:
    from shapely.geometry import LineString, Point, Polygon  # type: ignore
    walls = _walls(shape, slot.faces, why)
    axis = _wire_axis(walls, why)
    lo, hi = _along(walls, axis, why)
    measured = hi - lo
    allowed = max(WALL_TOL_MM, WALL_TOL_SHARE * slot.thickness_mm)
    if abs(measured - slot.thickness_mm) > allowed:
        raise _no(why, f"its wall measures {measured:.2f} mm along the wire, and its passes were worked out for {slot.thickness_mm:.2f} mm")
    axes = _frame(axis)
    outline = [(float(np.dot(p, axes[0])), float(np.dot(p, axes[1]))) for p in _outline(walls, axis, (lo + hi) / 2.0, why)]
    closed = math.dist(outline[0], outline[-1]) <= JOIN_MM
    if closed:
        outline[-1] = outline[0]
        if len(outline) < 4:
            raise _no(why, "its outline is too short to go round")
        region = Polygon(outline[:-1])
        if not region.is_valid or region.area <= 0:
            raise _no(why, "its outline crosses itself")
        if region.buffer(-KERF_MM).is_empty:
            raise _no(why, f"a slit narrower than two kerfs ({2 * KERF_MM:.2f} mm): one cut along it, which is not generated")
        # The start hole: a point well inside the slot, and the cut in to the outline's nearest point.
        inside = region.buffer(-min(KERF_MM, math.sqrt(region.area) / 4.0))
        start_pt = (inside if not inside.is_empty else region).representative_point()
        # The outline's point nearest the start hole, made a point of the outline where it falls inside a straight wall.
        ring = LineString(outline)
        along = ring.project(Point(start_pt.x, start_pt.y))
        entry = ring.interpolate(along)
        walked, k = 0.0, 0
        for i in range(len(outline) - 1):
            step = math.dist(outline[i], outline[i + 1])
            if walked + step >= along - 1e-9:
                k = i
                break
            walked += step
        first = (float(entry.x), float(entry.y))
        rest = outline[k + 1:-1] + outline[:k + 1]
        points = [first] + [p for p in rest if math.dist(p, first) > JOIN_MM] + [first]
        start = (float(start_pt.x), float(start_pt.y))
        return axis, _Cut(slot, True, points, hi, measured, start, start)
    if len(outline) < 2 or _length(outline) <= 2 * KERF_MM:
        raise _no(why, "its outline is too short to cut")
    mouth = math.dist(outline[0], outline[-1])
    if mouth <= 2 * KERF_MM:
        raise _no(why, f"a slit narrower than two kerfs ({2 * KERF_MM:.2f} mm): one cut along it, which is not generated")

    def beyond(a: Tuple[float, float], b: Tuple[float, float]) -> Tuple[float, float]:
        """LEAD_MM past `a`, away from `b`: outside the part, in line with the wall."""
        d = math.dist(a, b)
        return (a[0] + (a[0] - b[0]) / d * LEAD_MM, a[1] + (a[1] - b[1]) / d * LEAD_MM)

    return axis, _Cut(slot, False, list(outline), hi, measured, beyond(outline[0], outline[1]), beyond(outline[-1], outline[-2]))


def _f(v: float) -> str:
    text = f"{v:.3f}".rstrip("0").rstrip(".")
    return "0" if text in ("", "-0") else text


def _write(number: int, of: int, axis: np.ndarray, cuts: Sequence[_Cut], wire_mm: Optional[float]) -> Tuple[str, List[Dict[str, Any]]]:
    axes = _frame(axis)
    frame = "(MODEL FRAME " + " ".join(f"{v:.6f}" for v in [0.0, 0.0, 0.0, *axes.reshape(-1)]) + ")"
    lines = ["%", f"O{number:04d} (WIRE EDM {number} OF {of}) {frame}",
             f"(WIRE {'D' + _f(wire_mm) if wire_mm else 'AS THE MACHINE IS SET'} - OFFSETS D1.. ARE THE MACHINE'S OWN FOR EACH PASS)",
             "G21 G90 G40"]
    stated: List[Dict[str, Any]] = []
    threaded = False
    every_open = all(not c.closed for c in cuts)
    for i, cut in enumerate(cuts, start=1):
        slot = cut.slot
        # The heading names the wire: what the playback draws at the path is a wire, not a cutter.
        lines.append(f"N{i} (WIRE{' D' + _f(wire_mm) if wire_mm else ''} - {slot.label.upper()[:120]})")
        lines.append(f"G00 X{_f(cut.start[0])} Y{_f(cut.start[1])} Z{_f(cut.top)}")
        # A closed slot is threaded through its own start hole; open slots are cut with the wire threaded once, outside the part.
        if cut.closed or not threaded:
            lines.append("M60 (THREAD THE WIRE)")
            threaded = True
        path_mm = _length(cut.points)
        ccw = _signed_area(cut.points if not cut.closed else cut.points[:-1]) > 0
        at_start = True
        for k, wire_pass in enumerate(slot.passes, start=1):
            lines.append(f"({wire_pass.name.upper()})")
            feed = f"F{_f(wire_pass.feed_mm_min)}"
            if cut.closed:
                # The wire is inside the outline: on its left going round counter-clockwise.
                comp = "G41" if ccw else "G42"
                lines.append(f"G01 {comp} D{k} X{_f(cut.points[0][0])} Y{_f(cut.points[0][1])} {feed}")
                lines.extend(f"G01 X{_f(x)} Y{_f(y)}" for x, y in cut.points[1:])
                lines.append(f"G01 G40 X{_f(cut.start[0])} Y{_f(cut.start[1])}")
            else:
                forward = at_start
                pts = cut.points if forward else cut.points[::-1]
                # The slot is what is cut away: the wire is on the slot's side of each wall, the left going counter-clockwise.
                comp = "G41" if ccw == forward else "G42"
                lines.append(f"G01 {comp} D{k} X{_f(pts[0][0])} Y{_f(pts[0][1])} {feed}")
                lines.extend(f"G01 X{_f(x)} Y{_f(y)}" for x, y in pts[1:])
                out = cut.end if forward else cut.start
                lines.append(f"G01 G40 X{_f(out[0])} Y{_f(out[1])}")
                at_start = not at_start
        if cut.closed:
            lines.append("M50 (CUT THE WIRE)")
            threaded = False
        stated.append({
            "slot": slot.key, "label": slot.label, "faces": list(slot.faces), "closed": cut.closed, "path_mm": round(path_mm, 3),
            "thickness_mm": round(cut.thickness, 3), "passes": [{"name": p.name, "feed_mm_min": p.feed_mm_min} for p in slot.passes],
            "threaded": cut.closed or (every_open and i == 1),
        })
    if threaded:
        lines.append("M50 (CUT THE WIRE)")
    lines += ["M30", "%"]
    return "\n".join(lines) + "\n", stated


def generate_wire(shape: Any, slots: Sequence[WireSlot], wire_mm: Optional[float] = None) -> Dict[str, Any]:
    """
    The wire EDM programs of a part's slots: one program for each direction the wire cuts along, each slot one operation in it, in the
    order given. A slot that cannot be cut this way is in `not_generated` with why; with none that can, there is no program.
    """
    plans: List[Tuple[np.ndarray, _Cut]] = []
    not_generated: List[Dict[str, Any]] = []
    for slot in slots:
        why: List[str] = []
        try:
            if not slot.passes or any(not (p.feed_mm_min > 0) for p in slot.passes):
                raise _no(why, "it has no pass with a feed")
            if not (slot.thickness_mm > 0):
                raise _no(why, "it states no wall for the wire to go through")
            plans.append(_plan(shape, slot, why))
        except NotCut:
            not_generated.append({"slot": slot.key, "label": slot.label, "reason": why[-1]})
    # One program for each wire direction, in the order its first slot was given.
    directions: List[np.ndarray] = []
    grouped: List[List[_Cut]] = []
    for axis, cut in plans:
        for k, known in enumerate(directions):
            if np.linalg.norm(np.cross(known, axis)) <= math.sin(math.radians(AXIS_TOL_DEG)):
                grouped[k].append(cut)
                break
        else:
            directions.append(axis)
            grouped.append([cut])
    programs = []
    for k, (axis, cuts) in enumerate(zip(directions, grouped), start=1):
        gcode, stated = _write(k, len(directions), axis, cuts, wire_mm)
        programs.append({"name": f"wire-{k}", "gcode": gcode, "axis": [round(float(v), 6) for v in axis], "operations": stated})
    return {
        "version": VERSION,
        "programs": programs,
        "not_generated": not_generated,
        "assumptions": [
            f"an open slot's cut starts and ends {LEAD_MM:g} mm outside the part, in line with its wall",
            "the path is the slot's own outline: the wire's radius and spark gap are the machine's offsets (D1 the rough cut, D2.. the skims)",
            f"a round wall is written as chords within {CHORD_MM:g} mm of it",
        ],
    }
