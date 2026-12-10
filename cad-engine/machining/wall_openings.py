"""
Openings cut through the wall of a turned part.

A ring, a sleeve or a tube is turned, and then cut through its wall: a slit that splits a clamp ring, a bayonet slot, a window, a notch
in the rim. Such a cut has no floor (its bottom is the bore), so the recess detector, which starts from a floor
(recessed_floor.py), does not see it, and the flat walls of the cut belonged to no feature: the part was costed as if the cut were not
there, and the rounded ends of a slot were read as drilled cross holes.

A wall of an opening is read from the topology, not from its shape: a flat face, or a cylindrical arc that goes less than all the way
round, that meets a turned outside diameter along one edge and a bore of the same axis along another, the bore inside the diameter.
An opening has at least one flat wall: arcs alone are a round hole drilled through the wall, which stays a cross hole.
It runs across the wall's whole thickness. The flat end of the ring does that too, so does a shoulder: a flat that faces along the
turning axis is a wall only when the outside diameter it meets goes on past it on both sides (the diameter is cut into there, not
ended).

Walls that share an edge bound one opening. Two flat walls that face each other across a gap inside the wall's thickness, with
nothing between them, bound one too: a slit's two walls share no edge, because the cut runs from one end of the ring to the other.

An opening states what a slot milled through the wall is cut by:
  width_mm   the gap between its facing flat walls (the narrowest, where it has several pairs); where it has none, the diameter
             of its smallest rounded end
  length_mm  the length of the cut, end to end along its middle line (from its walls: see where it is worked out)
  depth_mm   the thickness of the wall it goes through
  opening    slit (it reaches both ends of the wall: the ring is split), open (it reaches one end: a notch, a bayonet slot)
             or closed (a window)

An opening with no width (a single wall with nothing facing it) is not reported: nothing here guesses a size.
"""
from __future__ import annotations

import math
from typing import Dict, List, Optional, Sequence, Set, Tuple

Vec = Tuple[float, float, float]

AXIAL_DOT = 0.98        # a flat face whose normal is this close to the turning axis faces along it
FACING_DOT = -0.95      # two walls face each other when their outward normals are this close to opposite
ON_AXIS_MM = 0.05       # a cylinder whose axis is this close to the turning line is a turned diameter or a bore
SPAN_TOL_MM = 0.05      # how far past a flat the outside diameter must go on, on both sides, for the flat to lie inside it
MIN_WIDTH_MM = 0.05     # a gap under this is a seam of the model, not a cut
HALF_ROUND_RAD = 0.9 * math.pi   # an arc that sweeps this much closes the end of a slot; a smaller one rounds a corner


def _dot(a: Sequence[float], b: Sequence[float]) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _sub(a: Sequence[float], b: Sequence[float]) -> Vec:
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def _norm(a: Sequence[float]) -> float:
    return math.sqrt(_dot(a, a))


class _Faces:
    """The faces of the shape by explorer ordinal, each measured once: area, centroid, corner points and, when flat, the outward normal."""

    def __init__(self, shape):
        from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
        from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
        from OCC.Core.TopoDS import topods  # type: ignore
        from shared.face_topology import FaceTopology

        self.topology = FaceTopology(shape)
        self._faces: List = []
        exp = TopExp_Explorer(shape, TopAbs_FACE)
        while exp.More():
            self._faces.append(topods.Face(exp.Current()))
            exp.Next()
        self._measured: Dict[int, Dict] = {}

    def __len__(self) -> int:
        return len(self._faces)

    def face(self, ordinal: int):
        """The face itself, for a reading this class does not make."""
        return self._faces[ordinal]

    def measure(self, ordinal: int) -> Dict:
        if ordinal in self._measured:
            return self._measured[ordinal]
        from OCC.Core.BRep import BRep_Tool  # type: ignore
        from OCC.Core.BRepGProp import brepgprop  # type: ignore
        from OCC.Core.GProp import GProp_GProps  # type: ignore
        from OCC.Core.TopAbs import TopAbs_REVERSED, TopAbs_VERTEX  # type: ignore
        from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
        from OCC.Core.TopoDS import topods  # type: ignore

        face = self._faces[ordinal]
        props = GProp_GProps()
        brepgprop.SurfaceProperties(face, props)
        c = props.CentreOfMass()
        points: List[Vec] = []
        exp = TopExp_Explorer(face, TopAbs_VERTEX)
        while exp.More():
            p = BRep_Tool.Pnt(topods.Vertex(exp.Current()))
            points.append((p.X(), p.Y(), p.Z()))
            exp.Next()
        # The surface's own normal points out of the material unless the face is reversed on it.
        normal = self.topology.flat_normal(ordinal)
        if normal is not None and face.Orientation() == TopAbs_REVERSED:
            normal = (-normal[0], -normal[1], -normal[2])
        out = {"area": props.Mass(), "centroid": (c.X(), c.Y(), c.Z()), "points": points, "normal": normal}
        self._measured[ordinal] = out
        return out

    def span(self, ordinal: int, direction: Sequence[float]) -> Optional[Tuple[float, float]]:
        """How far the face reaches along a direction: the least and the greatest of its corner points."""
        points = self.measure(ordinal)["points"]
        if not points:
            return None
        along = [_dot(p, direction) for p in points]
        return min(along), max(along)


def _outside(shape, point: Sequence[float]) -> bool:
    """True when the point is not in the material."""
    from OCC.Core.BRepClass3d import BRepClass3d_SolidClassifier  # type: ignore
    from OCC.Core.TopAbs import TopAbs_OUT  # type: ignore
    from OCC.Core.gp import gp_Pnt  # type: ignore

    classifier = BRepClass3d_SolidClassifier(shape, gp_Pnt(*point), 1e-6)
    return classifier.State() == TopAbs_OUT


def detect_wall_openings(
    shape,
    main_axis: Sequence[float],
    on_axis: Optional[Sequence[float]],
    raw_cylinders: Sequence[Dict],
    claimed: Set[int],
    partial_sweep_rad: float,
) -> List[Dict]:
    """
    The openings cut through the wall of a turned part (see the module's own description). `raw_cylinders` are the part's
    cylinders as collect_cylinders reads them, face by face; `claimed` the faces a recess already owns; `partial_sweep_rad` the sweep
    under which a cylinder across the axis is an arc, not a hole (HOLE_MIN_SWEEP_RAD).

    Each opening: face_indices (its walls), arc_faces (those of them that are rounded ends: a cross "hole" made of these alone is not
    one) and params (length_mm, width_mm, depth_mm, opening, centroid).
    """
    axis = tuple(float(x) for x in main_axis)
    origin = tuple(float(x) for x in on_axis) if on_axis is not None else (0.0, 0.0, 0.0)

    # The turned skin: the outside diameters and the bores about the turning line, face by face with their radius.
    outer: Dict[int, float] = {}
    inner: Dict[int, float] = {}
    arcs: Dict[int, Dict] = {}
    for c in raw_cylinders:
        on_line = c.get("dist_from_axis", 1.0) <= ON_AXIS_MM
        if c["kind"] == "external_diameter" and on_line:
            outer.update({i: c["radius"] for i in c["face_indices"]})
        elif c["kind"] in ("through_hole", "blind_hole") and on_line:
            inner.update({i: c["radius"] for i in c["face_indices"]})
        elif c["kind"] == "cross_hole" and c.get("u_range", 2.0 * math.pi) < partial_sweep_rad:
            arcs.update({i: c for i in c["face_indices"]})
    if not outer or not inner:
        return []

    faces = _Faces(shape)
    walls: Dict[int, Dict] = {}
    for i in range(len(faces)):
        if i in outer or i in inner or i in claimed:
            continue
        near = faces.topology.neighbours(i)
        r_out = [outer[n] for n in near if n in outer]
        r_in = [inner[n] for n in near if n in inner]
        # Across the wall: it meets the outside diameter and, inside it, the bore.
        if not r_out or not r_in or min(r_in) >= max(r_out):
            continue
        m = faces.measure(i)
        if m["normal"] is None and i not in arcs:
            continue
        if m["normal"] is not None and abs(_dot(m["normal"], axis)) >= AXIAL_DOT:
            # A flat that faces along the axis: the end of the ring or a shoulder, unless the diameter it meets goes on past it.
            z = _dot(m["centroid"], axis)
            cut_into = False
            for n in near:
                span = faces.span(n, axis) if n in outer else None
                if span and span[0] < z - SPAN_TOL_MM and span[1] > z + SPAN_TOL_MM:
                    cut_into = True
                    break
            if not cut_into:
                continue
        walls[i] = {"r_out": max(r_out), "r_in": min(r_in), "near": near, **m}
    if not walls:
        return []

    # Walls of one opening: those that share an edge, and flat walls that face each other across the cut.
    parent = {i: i for i in walls}

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i, w in walls.items():
        for n in w["near"]:
            if n in walls:
                parent[find(i)] = find(n)

    gaps: Dict[Tuple[int, int], float] = {}
    flats = [i for i, w in walls.items() if w["normal"] is not None]
    for a_pos, a in enumerate(flats):
        wa = walls[a]
        for b in flats[a_pos + 1:]:
            wb = walls[b]
            if _dot(wa["normal"], wb["normal"]) > FACING_DOT:
                continue
            between = _sub(wb["centroid"], wa["centroid"])
            gap = _dot(between, wa["normal"])
            if gap < MIN_WIDTH_MM:
                continue  # back to back: the material of a tab is between them
            # They must stand opposite each other, not side by side along the wall.
            aside = _norm(_sub(between, tuple(gap * x for x in wa["normal"])))
            reach = max(_wall_length(wa, axis, origin), _wall_length(wb, axis, origin)) / 2.0 + (wa["r_out"] - wa["r_in"])
            if aside > reach:
                continue
            middle = tuple((wa["centroid"][k] + wb["centroid"][k]) / 2.0 for k in range(3))
            radius = _radius(middle, axis, origin)
            # Inside the wall's own thickness: two walls that look at each other across the bore are two openings.
            if not (min(wa["r_in"], wb["r_in"]) - SPAN_TOL_MM <= radius <= max(wa["r_out"], wb["r_out"]) + SPAN_TOL_MM):
                continue
            if not _outside(shape, middle):
                continue
            gaps[(a, b)] = gap
            parent[find(a)] = find(b)

    groups: Dict[int, List[int]] = {}
    for i in walls:
        groups.setdefault(find(i), []).append(i)

    openings: List[Dict] = []
    for members in groups.values():
        members.sort()
        # Arcs alone are the wall of a round hole through the wall, read in two halves: a drilled cross hole, not a slot.
        if all(i in arcs for i in members):
            continue
        inside = set(members)
        widths = [gap for (a, b), gap in gaps.items() if a in inside and b in inside]
        round_ends = [arcs[i]["radius"] for i in members if i in arcs]
        if widths:
            width = min(widths)
        elif round_ends:
            width = 2.0 * min(round_ends)
        else:
            continue
        thickness = max(walls[i]["r_out"] for i in members) - min(walls[i]["r_in"] for i in members)
        # Which ends of the wall the cut reaches: the least and the greatest of its walls along the axis, against the diameter they meet.
        spans = [s for s in (faces.span(i, axis) for i in members) if s]
        skin = [s for s in (faces.span(n, axis) for i in members for n in walls[i]["near"] if n in outer) if s]
        lo, hi = min(s[0] for s in spans), max(s[1] for s in spans)
        skin_lo, skin_hi = min(s[0] for s in skin), max(s[1] for s in skin)
        reaches = (lo <= skin_lo + SPAN_TOL_MM, hi >= skin_hi - SPAN_TOL_MM)
        opening = "slit" if all(reaches) else "open" if any(reaches) else "closed"

        # The cut's length, end to end along its middle line. Its flat walls run down both sides of it and across each end it
        # does not break out of: a window has two such ends, a notch one, a slit none. A rounded end is not a flat across the cut:
        # it carries the cut half its chord further (its radius, when it is a half round). So: the flat walls' whole length less
        # the flat ends, halved, plus what the rounds add. A cut is never shorter than it is wide.
        straight = sum(_wall_length(walls[i], axis, origin) for i in members if i not in arcs)
        rounds = _rounds([arcs[i] for i in members if i in arcs])
        walled_ends = 2 - sum(1 for r in reaches if r)
        flat_ends = max(walled_ends - sum(1 for _r, sweep in rounds if sweep >= HALF_ROUND_RAD), 0)
        length = max((straight - flat_ends * width) / 2.0 + sum(r * math.sin(min(sweep, math.pi) / 2.0) for r, sweep in rounds), width)
        if not (width >= MIN_WIDTH_MM and thickness > 0 and straight > 0):
            continue

        area = sum(walls[i]["area"] for i in members)
        centroid = [sum(walls[i]["centroid"][k] * walls[i]["area"] for i in members) / area for k in range(3)] if area > 0 else list(walls[members[0]]["centroid"])
        openings.append({
            "face_indices": members,
            "arc_faces": [i for i in members if i in arcs],
            "params": {
                "length_mm": round(length, 3),
                "width_mm": round(width, 3),
                "depth_mm": round(thickness, 3),
                "through_wall": True,
                "opening": opening,
                "centroid": [round(x, 3) for x in centroid],
            },
        })
    openings.sort(key=lambda o: o["face_indices"][0])
    return openings


def _rounds(patches: Sequence[Dict]) -> List[Tuple[float, float]]:
    """
    The rounds among an opening's walls, each its radius and how far it sweeps. A round is often written as several faces (a half
    round as two quarters, split where the model's surface closes on itself): faces on one axis line are one round.
    """
    from shared.machining_geometry import same_axis_line

    rounds: List[Tuple[Dict, float]] = []
    seen: List[int] = []
    for patch in patches:
        if id(patch) in seen:
            continue  # one cylinder may own several of the opening's faces: it is counted once
        seen.append(id(patch))
        sweep = patch.get("u_range", math.pi)
        for k, (first, total) in enumerate(rounds):
            if same_axis_line(first, patch):
                rounds[k] = (first, total + sweep)
                break
        else:
            rounds.append((patch, sweep))
    return [(first["radius"], total) for first, total in rounds]


def _radius(point: Sequence[float], axis: Sequence[float], origin: Sequence[float]) -> float:
    """The point's distance from the turning line."""
    v = _sub(point, origin)
    t = _dot(v, axis)
    return _norm(_sub(v, tuple(t * x for x in axis)))


def _wall_length(wall: Dict, axis: Sequence[float], origin: Sequence[float]) -> float:
    """
    A flat wall's length along the cut: its extent across the direction that goes through the wall's thickness (the radial direction at
    its middle, laid into the wall's plane). A wall with no flat normal (an arc) is measured by its sweep where it is used.
    """
    normal = wall["normal"]
    if normal is None:
        return 0.0
    v = _sub(wall["centroid"], origin)
    t = _dot(v, axis)
    radial = _sub(v, tuple(t * x for x in axis))
    # The radial direction with its part along the normal taken out, so it lies in the wall's plane.
    k = _dot(radial, normal)
    through = _sub(radial, tuple(k * x for x in normal))
    size = _norm(through)
    if size < 1e-9:
        return 0.0
    through = tuple(x / size for x in through)
    along = (
        normal[1] * through[2] - normal[2] * through[1],
        normal[2] * through[0] - normal[0] * through[2],
        normal[0] * through[1] - normal[1] * through[0],
    )
    reach = [_dot(p, along) for p in wall["points"]]
    return (max(reach) - min(reach)) if reach else 0.0
