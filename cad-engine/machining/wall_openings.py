from __future__ import annotations

import math
from typing import Dict, List, Optional, Sequence, Set, Tuple

Vec = Tuple[float, float, float]

AXIAL_DOT = 0.98
FACING_DOT = -0.95
ON_AXIS_MM = 0.05
SPAN_TOL_MM = 0.05
MIN_WIDTH_MM = 0.05
HALF_ROUND_RAD = 0.9 * math.pi


def _dot(a: Sequence[float], b: Sequence[float]) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _sub(a: Sequence[float], b: Sequence[float]) -> Vec:
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def _norm(a: Sequence[float]) -> float:
    return math.sqrt(_dot(a, a))


class _Faces:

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
        normal = self.topology.flat_normal(ordinal)
        if normal is not None and face.Orientation() == TopAbs_REVERSED:
            normal = (-normal[0], -normal[1], -normal[2])
        out = {"area": props.Mass(), "centroid": (c.X(), c.Y(), c.Z()), "points": points, "normal": normal}
        self._measured[ordinal] = out
        return out

    def span(self, ordinal: int, direction: Sequence[float]) -> Optional[Tuple[float, float]]:
        points = self.measure(ordinal)["points"]
        if not points:
            return None
        along = [_dot(p, direction) for p in points]
        return min(along), max(along)


def _outside(shape, point: Sequence[float]) -> bool:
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
    axis = tuple(float(x) for x in main_axis)
    origin = tuple(float(x) for x in on_axis) if on_axis is not None else (0.0, 0.0, 0.0)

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
        if not r_out or not r_in or min(r_in) >= max(r_out):
            continue
        m = faces.measure(i)
        if m["normal"] is None and i not in arcs:
            continue
        if m["normal"] is not None and abs(_dot(m["normal"], axis)) >= AXIAL_DOT:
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
                continue
            aside = _norm(_sub(between, tuple(gap * x for x in wa["normal"])))
            reach = max(_wall_length(wa, axis, origin), _wall_length(wb, axis, origin)) / 2.0 + (wa["r_out"] - wa["r_in"])
            if aside > reach:
                continue
            middle = tuple((wa["centroid"][k] + wb["centroid"][k]) / 2.0 for k in range(3))
            radius = _radius(middle, axis, origin)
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
        spans = [s for s in (faces.span(i, axis) for i in members) if s]
        skin = [s for s in (faces.span(n, axis) for i in members for n in walls[i]["near"] if n in outer) if s]
        lo, hi = min(s[0] for s in spans), max(s[1] for s in spans)
        skin_lo, skin_hi = min(s[0] for s in skin), max(s[1] for s in skin)
        reaches = (lo <= skin_lo + SPAN_TOL_MM, hi >= skin_hi - SPAN_TOL_MM)
        opening = "slit" if all(reaches) else "open" if any(reaches) else "closed"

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
    from shared.machining_geometry import same_axis_line

    rounds: List[Tuple[Dict, float]] = []
    seen: List[int] = []
    for patch in patches:
        if id(patch) in seen:
            continue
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
    v = _sub(point, origin)
    t = _dot(v, axis)
    return _norm(_sub(v, tuple(t * x for x in axis)))


def _wall_length(wall: Dict, axis: Sequence[float], origin: Sequence[float]) -> float:
    normal = wall["normal"]
    if normal is None:
        return 0.0
    v = _sub(wall["centroid"], origin)
    t = _dot(v, axis)
    radial = _sub(v, tuple(t * x for x in axis))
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
