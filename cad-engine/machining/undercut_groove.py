import math
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

LEAN_SIN_MIN, LEAN_SIN_MAX = 0.05, 0.985
FACING = 0.995
LEAN_SAME = 0.02
SAMPLE_MM = 2.0
OFF_THE_WALL = 1e-5


FOOT_FILLET_MAX_MM = 6.35
SAME_DIRECTION = 0.9995


@dataclass
class Groove:
    direction: np.ndarray
    faces: List[int]
    floors: List[int]
    lean_deg: float
    depth: float
    undercut: float
    mouth: float
    floor_width: float
    entry: float
    entry_point: Optional[np.ndarray]
    feet: List[np.ndarray] = field(default_factory=list)
    into: List[np.ndarray] = field(default_factory=list)

    @property
    def length(self) -> float:
        return float(sum(np.linalg.norm(np.diff(f, axis=0), axis=1).sum() for f in self.feet))


class ModelFaces:

    def __init__(self, shape: Any):
        from OCC.Core.TopAbs import TopAbs_EDGE, TopAbs_FACE  # type: ignore
        from OCC.Core.TopExp import topexp  # type: ignore
        from OCC.Core.TopTools import TopTools_IndexedDataMapOfShapeListOfShape, TopTools_IndexedMapOfShape  # type: ignore
        self.shape = shape
        self.faces = TopTools_IndexedMapOfShape()
        topexp.MapShapes(shape, TopAbs_FACE, self.faces)
        self._by_edge = TopTools_IndexedDataMapOfShapeListOfShape()
        topexp.MapShapesAndAncestors(shape, TopAbs_EDGE, TopAbs_FACE, self._by_edge)
        self._kinds: Dict[int, Dict[str, Any]] = {}
        self._lines: Any = None

    def face(self, i: int) -> Any:
        from OCC.Core.TopoDS import topods  # type: ignore
        return topods.Face(self.faces.FindKey(i))

    def edges(self, i: int) -> List[Tuple[Any, List[int]]]:
        from OCC.Core.TopAbs import TopAbs_EDGE  # type: ignore
        from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
        from OCC.Core.TopTools import TopTools_ListIteratorOfListOfShape  # type: ignore
        from OCC.Core.TopoDS import topods  # type: ignore
        out: List[Tuple[Any, List[int]]] = []
        exp = TopExp_Explorer(self.face(i), TopAbs_EDGE)
        while exp.More():
            edge = topods.Edge(exp.Current())
            exp.Next()
            k = self._by_edge.FindIndex(edge)
            others: List[int] = []
            if k:
                it = TopTools_ListIteratorOfListOfShape(self._by_edge.FindFromIndex(k))
                while it.More():
                    j = self.faces.FindIndex(it.Value())
                    if j and j != i:
                        others.append(j)
                    it.Next()
            out.append((edge, others))
        return out

    def neighbours(self, i: int) -> List[int]:
        return sorted({j for _e, others in self.edges(i) for j in others})

    def kind(self, i: int) -> Dict[str, Any]:
        if i in self._kinds:
            return self._kinds[i]
        from OCC.Core.BRep import BRep_Tool  # type: ignore
        from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
        from OCC.Core.BRepTools import breptools  # type: ignore
        from OCC.Core.GeomAbs import GeomAbs_Cone, GeomAbs_Cylinder, GeomAbs_Plane, GeomAbs_Torus  # type: ignore
        from OCC.Core.gp import gp_Pnt, gp_Vec  # type: ignore
        from OCC.Core.TopAbs import TopAbs_REVERSED, TopAbs_VERTEX  # type: ignore
        from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
        from OCC.Core.TopoDS import topods  # type: ignore
        face = self.face(i)
        surf = BRepAdaptor_Surface(face, True)
        t = surf.GetType()
        out: Dict[str, Any] = {"type": {GeomAbs_Plane: "plane", GeomAbs_Cone: "cone", GeomAbs_Cylinder: "cylinder",
                                        GeomAbs_Torus: "torus"}.get(t, "other")}
        u0, u1, v0, v1 = breptools.UVBounds(face)
        pts = []
        exp = TopExp_Explorer(face, TopAbs_VERTEX)
        while exp.More():
            p = BRep_Tool.Pnt(topods.Vertex(exp.Current()))
            pts.append((p.X(), p.Y(), p.Z()))
            exp.Next()
        out["points"] = np.array(pts) if pts else np.zeros((0, 3))
        normal = np.zeros(3)
        if all(math.isfinite(v) for v in (u0, u1, v0, v1)):
            P, Du, Dv = gp_Pnt(), gp_Vec(), gp_Vec()
            surf.D1((u0 + u1) / 2.0, (v0 + v1) / 2.0, P, Du, Dv)
            n = np.cross([Du.X(), Du.Y(), Du.Z()], [Dv.X(), Dv.Y(), Dv.Z()])
            ln = float(np.linalg.norm(n))
            if ln > 1e-12:
                normal = (-1.0 if face.Orientation() == TopAbs_REVERSED else 1.0) * n / ln
            out["middle"] = np.array([P.X(), P.Y(), P.Z()])
        out["normal"] = normal
        solid = {"cone": surf.Cone, "cylinder": surf.Cylinder, "torus": surf.Torus}.get(out["type"])
        if solid:
            s = solid()
            a, o = s.Axis().Direction(), s.Location()
            out["axis"], out["origin"] = np.array([a.X(), a.Y(), a.Z()]), np.array([o.X(), o.Y(), o.Z()])
            out["radius"] = s.MinorRadius() if out["type"] == "torus" else s.Radius() if out["type"] == "cylinder" else 0.0
            if out["type"] == "cylinder" and "middle" in out:
                radial = (out["middle"] - out["origin"]) - out["axis"] * float(np.dot(out["middle"] - out["origin"], out["axis"]))
                out["concave"] = float(np.dot(normal, radial)) < 0.0
        self._kinds[i] = out
        return out

    def first_hit(self, start: np.ndarray, direction: np.ndarray, within: float) -> float:
        from OCC.Core.gp import gp_Dir, gp_Lin, gp_Pnt  # type: ignore
        if self._lines is None:
            from OCC.Core.IntCurvesFace import IntCurvesFace_ShapeIntersector  # type: ignore
            self._lines = IntCurvesFace_ShapeIntersector()
            self._lines.Load(self.shape, 1e-6)
        line = gp_Lin(gp_Pnt(*(float(v) for v in start)), gp_Dir(*(float(v) for v in direction)))
        self._lines.Perform(line, 0.0, within)
        hits = [self._lines.WParameter(k) for k in range(1, self._lines.NbPnt() + 1)]
        return min((h for h in hits if h > 1e-6), default=math.inf)


def _along_edge(edge: Any, face: Any) -> Tuple[np.ndarray, np.ndarray]:
    from OCC.Core.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Curve2d, BRepAdaptor_Surface  # type: ignore
    from OCC.Core.GCPnts import GCPnts_AbscissaPoint  # type: ignore
    from OCC.Core.gp import gp_Pnt, gp_Vec  # type: ignore
    from OCC.Core.TopAbs import TopAbs_REVERSED  # type: ignore
    curve, on_face, surf = BRepAdaptor_Curve(edge), BRepAdaptor_Curve2d(edge, face), BRepAdaptor_Surface(face, True)
    sign = -1.0 if face.Orientation() == TopAbs_REVERSED else 1.0
    a, b = curve.FirstParameter(), curve.LastParameter()
    n = max(2, int(math.ceil(GCPnts_AbscissaPoint.Length(curve, a, b) / SAMPLE_MM)) + 1)
    points, normals = np.zeros((n, 3)), np.zeros((n, 3))
    P, Du, Dv = gp_Pnt(), gp_Vec(), gp_Vec()
    for k, t in enumerate(np.linspace(a, b, n)):
        p, uv = curve.Value(float(t)), on_face.Value(float(t))
        surf.D1(uv.X(), uv.Y(), P, Du, Dv)
        normal = np.cross([Du.X(), Du.Y(), Du.Z()], [Dv.X(), Dv.Y(), Dv.Z()])
        ln = float(np.linalg.norm(normal))
        points[k] = (p.X(), p.Y(), p.Z())
        normals[k] = sign * normal / ln if ln > 1e-12 else 0.0
    return points, normals


def find_undercut_grooves(shape: Any, directions: Sequence[np.ndarray], blend_max: float = FOOT_FILLET_MAX_MM) -> List[Groove]:
    model = ModelFaces(shape)
    count = model.faces.Size()
    grooves: List[Groove] = []
    for d in directions:
        d = np.asarray(d, dtype=float)

        def level(points: np.ndarray) -> np.ndarray:
            return points @ d

        def blend(j: int) -> bool:
            k = model.kind(j)
            if k["type"] == "cylinder":
                return k["radius"] <= blend_max and abs(float(np.dot(k["axis"], d))) < 0.05
            return k["type"] == "torus" and k["radius"] <= blend_max and abs(float(np.dot(k["axis"], d))) > FACING

        def facing(j: int) -> bool:
            k = model.kind(j)
            return k["type"] == "plane" and float(np.dot(k["normal"], d)) > FACING and len(k["points"]) > 0

        walls: Dict[int, Dict[str, Any]] = {}
        for i in range(1, count + 1):
            k = model.kind(i)
            lean_sin = -float(np.dot(k["normal"], d))
            if k["type"] in ("cylinder", "torus") or not (LEAN_SIN_MIN < lean_sin < LEAN_SIN_MAX) or len(k["points"]) == 0:
                continue
            lo, hi = float(level(k["points"]).min()), float(level(k["points"]).max())
            below: Dict[int, int] = {}
            above: List[int] = []
            beside = model.neighbours(i)
            for j in beside:
                for f, foot in ([(j, j)] if facing(j) else [(f, j) for f in model.neighbours(j) if facing(f)] if blend(j) else []):
                    at = float(level(model.kind(f)["points"]).mean())
                    if at <= lo + 1e-6:
                        below[f] = foot
                    elif at >= hi - 1e-6:
                        above.append(f)
            if not below or not above:
                continue
            floor = min(float(level(model.kind(f)["points"]).mean()) for f in below)
            top = max(float(level(model.kind(f)["points"]).mean()) for f in above)
            touches = (set(beside) | set(below) | {n for j in beside if blend(j) for n in model.neighbours(j)}) - set(above)
            walls[i] = {"lean_sin": lean_sin, "floor": floor, "top": top, "wall_top": hi, "feet": set(below.values()),
                        "floors": set(below), "touches": touches}

        group = {i: i for i in walls}

        def root(i: int) -> int:
            while group[i] != i:
                group[i] = group[group[i]]
                i = group[i]
            return i

        owner: Dict[int, int] = {}
        for i, w in walls.items():
            for j in w["touches"] | {i}:
                if j in owner:
                    group[root(i)] = root(owner[j])
                owner[j] = i
        for members in ({r: [i for i in walls if root(i) == r] for r in {root(i) for i in walls}}).values():
            floor = min(walls[i]["floor"] for i in members)
            depth = max(walls[i]["top"] for i in members) - floor
            undercut = 0.0
            feet: List[np.ndarray] = []
            into: List[np.ndarray] = []
            mouth = floor_width = math.inf
            faces = set(members)
            for i in members:
                w, k = walls[i], model.kind(i)
                faces |= {j for j in w["feet"] if blend(j)}
                for edge, others in model.edges(i):
                    if not w["feet"] & set(others):
                        continue
                    pts, normals = _along_edge(edge, model.face(i))
                    if np.abs(normals @ d + w["lean_sin"]).max() > LEAN_SAME:
                        continue
                    h = normals - np.outer(normals @ d, d)
                    h = h / np.linalg.norm(h, axis=1)[:, None]
                    foot = pts - np.outer(level(pts) - floor, d)
                    feet.append(foot)
                    into.append(h)
                    m = len(pts) // 2
                    rise = w["wall_top"] - float(level(pts[m]))
                    lean = rise * w["lean_sin"] / math.sqrt(1.0 - w["lean_sin"] ** 2)
                    reach = 200.0 * max(depth, 1.0)
                    undercut = max(undercut, lean)
                    floor_width = min(floor_width, model.first_hit(pts[m] + (d + h[m]) * OFF_THE_WALL, h[m], reach))
                    mouth = min(mouth, model.first_hit(pts[m] + d * (rise - OFF_THE_WALL) + h[m] * (lean + OFF_THE_WALL), h[m], reach))
            if not feet:
                continue
            entry, entry_point = mouth, None
            for i in members:
                for j in walls[i]["touches"] | {n for f in walls[i]["floors"] for n in model.neighbours(f)}:
                    k = model.kind(j)
                    if (k["type"] == "cylinder" and k.get("concave") and abs(float(np.dot(k["axis"], d))) > FACING
                            and 2.0 * k["radius"] > entry):
                        entry = 2.0 * k["radius"]
                        entry_point = k["origin"] - d * (float(np.dot(k["origin"], d)) - floor)
            floors = {f for i in members for f in walls[i]["floors"]} if math.isfinite(floor_width) else set()
            lean = math.degrees(math.asin(max(walls[i]["lean_sin"] for i in members)))
            grooves.append(Groove(d, sorted(j - 1 for j in faces), sorted(j - 1 for j in floors), lean, depth, undercut, mouth, floor_width,
                                  entry, entry_point, feet, into))
    return grooves


def floor_directions(shape: Any) -> List[np.ndarray]:
    model = ModelFaces(shape)
    out: List[np.ndarray] = []
    for i in range(1, model.faces.Size() + 1):
        k = model.kind(i)
        if k["type"] == "plane" and float(np.linalg.norm(k["normal"])) > 0.5 and not any(float(n @ k["normal"]) > SAME_DIRECTION for n in out):
            out.append(k["normal"])
    return out
