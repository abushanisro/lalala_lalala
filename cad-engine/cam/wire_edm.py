from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

VERSION = "cam-wire-1"

LEAD_MM = 3.0
CHORD_MM = 0.01
AXIS_TOL_DEG = 0.5
WALL_TOL_MM = 0.5
WALL_TOL_SHARE = 0.05
JOIN_MM = 1e-3
KERF_MM = 0.33


@dataclass
class WirePass:
    name: str
    feed_mm_min: float


@dataclass
class WireSlot:
    key: str
    label: str
    faces: Tuple[int, ...]
    thickness_mm: float
    passes: Tuple[WirePass, ...]


class NotCut(Exception):
    pass


def _no(why: List[str], reason: str) -> NotCut:
    why.append(reason)
    return NotCut()


def _unit(v: np.ndarray) -> np.ndarray:
    n = float(np.linalg.norm(v))
    return v / n if n > 0 else v


def _canonical(axis: np.ndarray) -> np.ndarray:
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


def _corners(walls: Sequence[Any]) -> List[np.ndarray]:
    from OCC.Core.BRep import BRep_Tool  # type: ignore
    from OCC.Core.TopAbs import TopAbs_VERTEX  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore
    out = []
    for face in walls:
        ex = TopExp_Explorer(face, TopAbs_VERTEX)
        while ex.More():
            p = BRep_Tool.Pnt(topods.Vertex(ex.Current()))
            out.append(np.array([p.X(), p.Y(), p.Z()]))
            ex.Next()
    return out


def _axis_of_parallel_walls(walls: Sequence[Any], normal: np.ndarray, thickness_mm: float, why: List[str]) -> np.ndarray:
    from OCC.Core.BRepAdaptor import BRepAdaptor_Curve  # type: ignore
    from OCC.Core.GeomAbs import GeomAbs_Line  # type: ignore
    from OCC.Core.TopAbs import TopAbs_EDGE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore
    longest, along = 0.0, None
    for face in walls:
        ex = TopExp_Explorer(face, TopAbs_EDGE)
        while ex.More():
            curve = BRepAdaptor_Curve(topods.Edge(ex.Current()))
            if curve.GetType() == GeomAbs_Line:
                a, b = curve.Value(curve.FirstParameter()), curve.Value(curve.LastParameter())
                d = np.array([b.X() - a.X(), b.Y() - a.Y(), b.Z() - a.Z()])
                if np.linalg.norm(d) > longest:
                    longest, along = float(np.linalg.norm(d)), _unit(d)
            ex.Next()
    if along is None:
        raise _no(why, "its walls are all parallel and have no straight edge: they give no one direction for the wire")
    ways = [_canonical(along), _canonical(np.cross(normal, along))]
    corners = _corners(walls)
    allowed = max(WALL_TOL_MM, WALL_TOL_SHARE * thickness_mm)
    fits = []
    for way in ways:
        heights = [float(np.dot(c, way)) for c in corners]
        if abs((max(heights) - min(heights)) - thickness_mm) <= allowed:
            fits.append(way)
    if len(fits) == 1:
        return fits[0]
    if len(fits) == 2:
        raise _no(why, f"its walls are all parallel and measure {thickness_mm:.2f} mm both ways: they give no one direction for the wire")
    raise _no(why, f"its walls are all parallel and measure {thickness_mm:.2f} mm neither way: the wall its passes were worked out for is not found")


def _wire_axis(walls: Sequence[Any], thickness_mm: float, why: List[str]) -> np.ndarray:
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
        axis = _axis_of_parallel_walls(walls, normals[0], thickness_mm, why)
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
    heights = [float(np.dot(c, axis)) for c in _corners(walls)]
    if not heights or max(heights) - min(heights) <= 1e-6:
        raise _no(why, "its walls have no height along the wire")
    return min(heights), max(heights)


def _outline(walls: Sequence[Any], axis: np.ndarray, height: float, why: List[str]) -> List[List[np.ndarray]]:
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
    lines: List[List[np.ndarray]] = []
    while pieces:
        line = pieces.pop(0)
        joined = True
        while joined and pieces:
            joined = False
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
                joined = True
                break
        lines.append(line)
    return _bridged(lines)


def _bridged(lines: List[List[np.ndarray]]) -> List[List[np.ndarray]]:
    def straight(line: List[np.ndarray]) -> Optional[Tuple[np.ndarray, np.ndarray]]:
        d = line[-1] - line[0]
        n = float(np.linalg.norm(d))
        if n <= JOIN_MM:
            return None
        d = d / n
        return (line[0], d) if all(np.linalg.norm(np.cross(p - line[0], d)) <= JOIN_MM for p in line) else None

    out: List[List[np.ndarray]] = []
    for line in lines:
        mine = straight(line)
        for k, other in enumerate(out):
            theirs = straight(other)
            if mine is None or theirs is None:
                continue
            origin, d = theirs
            if all(np.linalg.norm(np.cross(p - origin, d)) <= 10 * JOIN_MM for p in (line[0], line[-1])):
                out[k] = sorted(other + line, key=lambda p: float(np.dot(p - origin, d)))
                break
        else:
            out.append(line)
    return out


def _frame(axis: np.ndarray) -> np.ndarray:
    helper = np.eye(3)[int(np.argmin(np.abs(axis)))]
    x = _unit(helper - axis * float(np.dot(helper, axis)))
    return np.array([x, np.cross(axis, x), axis])


def _length(points: Sequence[Tuple[float, float]]) -> float:
    return sum(math.dist(points[i], points[i + 1]) for i in range(len(points) - 1))


Point2 = Tuple[float, float]


@dataclass
class _Cut:
    slot: WireSlot
    closed: bool
    lines: List[List[Point2]]
    top: float
    thickness: float
    start: Point2
    inside: Point2


def _beyond(a: Point2, b: Point2) -> Point2:
    d = math.dist(a, b)
    return (a[0] + (a[0] - b[0]) / d * LEAD_MM, a[1] + (a[1] - b[1]) / d * LEAD_MM)


def _in_metal(shape: Any, axes: np.ndarray, height: float, point: Point2) -> bool:
    from OCC.Core.BRepClass3d import BRepClass3d_SolidClassifier  # type: ignore
    from OCC.Core.gp import gp_Pnt  # type: ignore
    from OCC.Core.TopAbs import TopAbs_IN, TopAbs_ON  # type: ignore
    at = axes[0] * point[0] + axes[1] * point[1] + axes[2] * height
    state = BRepClass3d_SolidClassifier(shape, gp_Pnt(float(at[0]), float(at[1]), float(at[2])), 1e-6).State()
    return state in (TopAbs_IN, TopAbs_ON)


def _open_ends(shape: Any, axes: np.ndarray, height: float, lines: Sequence[Sequence[Point2]], why: List[str]) -> None:
    for line in lines:
        for end, before in ((line[0], line[1]), (line[-1], line[-2])):
            if _in_metal(shape, axes, height, _beyond(end, before)):
                raise _no(why, "a wall of it ends inside the part: the slot's outline is not whole in the faces named for it")


def _left_of(line: Sequence[Point2], point: Point2) -> bool:
    k = max(range(len(line) - 1), key=lambda i: math.dist(line[i], line[i + 1]))
    (ax, ay), (bx, by) = line[k], line[k + 1]
    return (bx - ax) * (point[1] - ay) - (by - ay) * (point[0] - ax) > 0


def _plan(shape: Any, slot: WireSlot, why: List[str]) -> Tuple[np.ndarray, _Cut]:
    from shapely.geometry import LineString, Point, Polygon  # type: ignore
    walls = _walls(shape, slot.faces, why)
    axis = _wire_axis(walls, slot.thickness_mm, why)
    lo, hi = _along(walls, axis, why)
    measured = hi - lo
    allowed = max(WALL_TOL_MM, WALL_TOL_SHARE * slot.thickness_mm)
    if abs(measured - slot.thickness_mm) > allowed:
        raise _no(why, f"its wall measures {measured:.2f} mm along the wire, and its passes were worked out for {slot.thickness_mm:.2f} mm")
    axes = _frame(axis)
    lines = [[(float(np.dot(p, axes[0])), float(np.dot(p, axes[1]))) for p in line] for line in _outline(walls, axis, (lo + hi) / 2.0, why)]
    if len(lines) > 2:
        raise _no(why, f"its walls make {len(lines)} separate outlines: they are not one slot a wire goes round")
    if len(lines) == 2:
        first, second = lines
        if any(math.dist(line[0], line[-1]) <= JOIN_MM or _length(line) <= 2 * KERF_MM for line in lines):
            raise _no(why, "its walls make two outlines that are not two open walls: they are not one slot a wire goes round")
        gap = LineString(first).distance(LineString(second))
        if gap <= 2 * KERF_MM:
            raise _no(why, f"a slit narrower than two kerfs ({2 * KERF_MM:.2f} mm): one cut along it, which is not generated")
        if math.dist(first[-1], second[-1]) < math.dist(first[-1], second[0]):
            second = second[::-1]
        middle = ((first[0][0] + first[-1][0] + second[0][0] + second[-1][0]) / 4.0, (first[0][1] + first[-1][1] + second[0][1] + second[-1][1]) / 4.0)
        _open_ends(shape, axes, (lo + hi) / 2.0, [first, second], why)
        return axis, _Cut(slot, False, [first, second], hi, measured, _beyond(first[0], first[1]), middle)
    outline = lines[0]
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
        inside = region.buffer(-min(KERF_MM, math.sqrt(region.area) / 4.0))
        start_pt = (inside if not inside.is_empty else region).representative_point()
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
        first_pt = (float(entry.x), float(entry.y))
        rest = outline[k + 1:-1] + outline[:k + 1]
        points = [first_pt] + [p for p in rest if math.dist(p, first_pt) > JOIN_MM] + [first_pt]
        start = (float(start_pt.x), float(start_pt.y))
        return axis, _Cut(slot, True, [points], hi, measured, start, start)
    if len(outline) < 2 or _length(outline) <= 2 * KERF_MM:
        raise _no(why, "its outline is too short to cut")
    if math.dist(outline[0], outline[-1]) <= 2 * KERF_MM:
        raise _no(why, f"a slit narrower than two kerfs ({2 * KERF_MM:.2f} mm): one cut along it, which is not generated")
    middle = (sum(p[0] for p in outline) / len(outline), sum(p[1] for p in outline) / len(outline))
    _open_ends(shape, axes, (lo + hi) / 2.0, [outline], why)
    return axis, _Cut(slot, False, [list(outline)], hi, measured, _beyond(outline[0], outline[1]), middle)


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
        lines.append(f"N{i} (WIRE{' D' + _f(wire_mm) if wire_mm else ''} - {slot.label.upper()[:120]})")
        lines.append(f"{'G92' if i == 1 else 'G00'} X{_f(cut.start[0])} Y{_f(cut.start[1])} Z{_f(cut.top)}")
        if cut.closed or not threaded:
            lines.append("M60 (THREAD THE WIRE)")
            threaded = True
        path_mm = sum(_length(line) for line in cut.lines)
        forward = True
        for k, wire_pass in enumerate(slot.passes, start=1):
            lines.append(f"({wire_pass.name.upper()})")
            feed = f"F{_f(wire_pass.feed_mm_min)}"
            if cut.closed:
                loop = cut.lines[0]
                comp = "G41" if _left_of(loop, cut.inside) else "G42"
                lines.append(f"G01 {comp} D{k} X{_f(loop[0][0])} Y{_f(loop[0][1])} {feed}")
                lines.extend(f"G01 X{_f(x)} Y{_f(y)}" for x, y in loop[1:])
                lines.append(f"G01 G40 X{_f(cut.start[0])} Y{_f(cut.start[1])}")
                continue
            walked = cut.lines if forward else [line[::-1] for line in cut.lines[::-1]]
            for line in walked:
                comp = "G41" if _left_of(line, cut.inside) else "G42"
                lines.append(f"G00 {comp} D{k} X{_f(line[0][0])} Y{_f(line[0][1])}")
                lines.append(f"G01 X{_f(line[1][0])} Y{_f(line[1][1])} {feed}")
                lines.extend(f"G01 X{_f(x)} Y{_f(y)}" for x, y in line[2:])
                out = _beyond(line[-1], line[-2])
                lines.append(f"G00 G40 X{_f(out[0])} Y{_f(out[1])}")
            forward = not forward
        if cut.closed:
            lines.append("M50 (CUT THE WIRE)")
            threaded = False
        stated.append({
            "slot": slot.key, "label": slot.label, "faces": list(slot.faces), "closed": cut.closed, "walls": len(cut.lines), "path_mm": round(path_mm, 3),
            "thickness_mm": round(cut.thickness, 3), "passes": [{"name": p.name, "feed_mm_min": p.feed_mm_min} for p in slot.passes],
            "threaded": cut.closed or (every_open and i == 1),
        })
    if threaded:
        lines.append("M50 (CUT THE WIRE)")
    lines += ["M30", "%"]
    return "\n".join(lines) + "\n", stated


def generate_wire(shape: Any, slots: Sequence[WireSlot], wire_mm: Optional[float] = None) -> Dict[str, Any]:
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
            f"an open slot's cut starts and ends {LEAD_MM:g} mm outside the part, in line with its wall; what the wire moves outside the part is at the positioning rate, as it cuts no metal there",
            "the path is the slot's own outline: the wire's radius and spark gap are the machine's offsets (D1 the rough cut, D2.. the skims)",
            f"a round wall is written as chords within {CHORD_MM:g} mm of it",
        ],
    }
