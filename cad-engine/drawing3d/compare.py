from __future__ import annotations

import itertools
import math
from dataclasses import dataclass, field
from typing import Any, Optional

import numpy as np

MOMENT_EQUAL = 1.0e-4
MEASURE_SHARE = 1.0e-6
SAMPLE_DEFLECTION_MM = 0.05
SAMPLE_LIMIT = 3000
SEARCH_POINTS = 1500
DEFAULT_TOLERANCE_MM = 1.0e-3


@dataclass
class Comparison:
    same: bool
    reason: str
    volume_built: float
    volume_reference: float
    area_built: float = 0.0
    area_reference: float = 0.0
    max_distance_mm: Optional[float] = None
    extents_built: list[float] = field(default_factory=list)
    extents_reference: list[float] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        return dict(self.__dict__)


def _props(shape: Any):
    from OCC.Core.BRepGProp import brepgprop  # type: ignore
    from OCC.Core.GProp import GProp_GProps  # type: ignore

    props = GProp_GProps()
    brepgprop.VolumeProperties(shape, props, 1.0e-7)
    return props


def _area(shape: Any) -> float:
    from OCC.Core.BRepGProp import brepgprop  # type: ignore
    from OCC.Core.GProp import GProp_GProps  # type: ignore

    props = GProp_GProps()
    brepgprop.SurfaceProperties(shape, props, 1.0e-7)
    return props.Mass()


def _extents(shape: Any) -> list[float]:
    from OCC.Core.Bnd import Bnd_Box  # type: ignore
    from OCC.Core.BRepBndLib import brepbndlib  # type: ignore

    box = Bnd_Box()
    brepbndlib.AddOptimal(shape, box, False, False)
    x0, y0, z0, x1, y1, z1 = box.Get()
    return sorted([x1 - x0, y1 - y0, z1 - z0], reverse=True)


def _frame(props: Any) -> tuple[Any, list[Any], list[float]]:
    from OCC.Core.gp import gp_Dir  # type: ignore

    principal = props.PrincipalProperties()
    moments = list(principal.Moments())
    axes = [gp_Dir(v) for v in (principal.FirstAxisOfInertia(), principal.SecondAxisOfInertia(),
                                principal.ThirdAxisOfInertia())]
    order = sorted(range(3), key=lambda i: moments[i])
    axes = [axes[i] for i in order]
    moments = [moments[i] for i in order]
    if axes[0].Crossed(axes[1]).Dot(axes[2]) < 0:
        axes[2] = axes[2].Reversed()
    return props.CentreOfMass(), axes, moments


def _moved(shape: Any, trsf: Any) -> Any:
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_Transform  # type: ignore

    return BRepBuilderAPI_Transform(shape, trsf, True).Shape()


def _to_frame(shape: Any, centre: Any, axes: list[Any]) -> Any:
    from OCC.Core.gp import gp_Ax3, gp_Trsf  # type: ignore

    trsf = gp_Trsf()
    trsf.SetTransformation(gp_Ax3(centre, axes[2], axes[0]))
    return _moved(shape, trsf)


def _rotation_trsf(r: np.ndarray) -> Any:
    from OCC.Core.gp import gp_Trsf  # type: ignore

    trsf = gp_Trsf()
    trsf.SetValues(*(float(v) for row in r for v in (*row, 0.0)))
    return trsf


def _axis_turns() -> list[np.ndarray]:
    out = []
    for perm in itertools.permutations(range(3)):
        for signs in itertools.product((1.0, -1.0), repeat=3):
            m = np.zeros((3, 3))
            for row, col in enumerate(perm):
                m[row, col] = signs[row]
            if np.linalg.det(m) > 0:
                out.append(m)
    return out


def _spin(axis_index: int, degrees: float) -> np.ndarray:
    a = math.radians(degrees)
    c, s = math.cos(a), math.sin(a)
    i, j = [k for k in range(3) if k != axis_index]
    m = np.eye(3)
    m[i, i], m[i, j], m[j, i], m[j, j] = c, -s, s, c
    return m


def _samples(shape: Any) -> np.ndarray:
    from OCC.Core.BRep import BRep_Tool  # type: ignore
    from OCC.Core.BRepMesh import BRepMesh_IncrementalMesh  # type: ignore
    from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopLoc import TopLoc_Location  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore

    BRepMesh_IncrementalMesh(shape, SAMPLE_DEFLECTION_MM, False, 0.2, True)
    points = []
    explorer = TopExp_Explorer(shape, TopAbs_FACE)
    while explorer.More():
        face = topods.Face(explorer.Current())
        location = TopLoc_Location()
        triangulation = BRep_Tool.Triangulation(face, location)
        if triangulation is not None:
            trsf = location.Transformation()
            for i in range(1, triangulation.NbNodes() + 1):
                p = triangulation.Node(i).Transformed(trsf)
                points.append((p.X(), p.Y(), p.Z()))
        explorer.Next()
    return np.array(points, dtype=float).reshape(-1, 3)


def _thin(points: np.ndarray, limit: int) -> np.ndarray:
    if len(points) <= limit:
        return points
    return points[np.linspace(0, len(points) - 1, limit).astype(int)]


def _nearest(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    out = np.empty(len(a))
    for start in range(0, len(a), 256):
        chunk = a[start:start + 256]
        d2 = ((chunk[:, None, :] - b[None, :, :]) ** 2).sum(axis=2)
        out[start:start + 256] = np.sqrt(d2.min(axis=1))
    return out


def _farthest(points: np.ndarray, shape: Any) -> float:
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeVertex  # type: ignore
    from OCC.Core.BRepExtrema import BRepExtrema_DistShapeShape  # type: ignore
    from OCC.Core.gp import gp_Pnt  # type: ignore

    worst = 0.0
    for x, y, z in points:
        dist = BRepExtrema_DistShapeShape(BRepBuilderAPI_MakeVertex(gp_Pnt(x, y, z)).Vertex(), shape)
        if not dist.IsDone():
            return math.inf
        worst = max(worst, dist.Value())
    return worst


def _best_turn(pa: np.ndarray, pb: np.ndarray, free_axis: Optional[int]) -> np.ndarray:
    sa, sb = _thin(pa, SEARCH_POINTS), _thin(pb, SEARCH_POINTS)

    def score(r: np.ndarray) -> float:
        ra = sa @ r.T
        return float(_nearest(ra, sb).mean() + _nearest(sb, ra).mean())

    if free_axis is None:
        return min(_axis_turns(), key=score)
    best, best_score = np.eye(3), math.inf
    flip = _spin((free_axis + 1) % 3, 180.0)
    for base in (np.eye(3), flip):
        angles = {d: score(_spin(free_axis, d) @ base) for d in range(0, 360, 5)}
        centre = min(angles, key=angles.get)
        lo, hi = centre - 5.0, centre + 5.0
        while hi - lo > 0.001:
            m1, m2 = lo + (hi - lo) / 3, hi - (hi - lo) / 3
            if score(_spin(free_axis, m1) @ base) <= score(_spin(free_axis, m2) @ base):
                hi = m2
            else:
                lo = m1
        for d in (centre, (lo + hi) / 2):
            r = _spin(free_axis, d) @ base
            s = score(r)
            if s < best_score:
                best, best_score = r, s
    return best


def compare(built: Any, reference: Any, tolerance_mm: float = DEFAULT_TOLERANCE_MM) -> Comparison:
    pb, pr = _props(built), _props(reference)
    vb, vr = pb.Mass(), pr.Mass()
    result = Comparison(False, "", vb, vr, _area(built), _area(reference))
    if vr <= 0 or vb <= 0:
        result.reason = "a solid has no volume"
        return result

    cb, axes_b, _ = _frame(pb)
    cr, axes_r, moments = _frame(pr)
    a = _to_frame(built, cb, axes_b)
    b = _to_frame(reference, cr, axes_r)
    result.extents_built, result.extents_reference = _extents(a), _extents(b)
    if any(abs(x - y) > 2 * tolerance_mm for x, y in zip(result.extents_built, result.extents_reference)):
        result.reason = "overall size differs"
        return result
    if abs(vb - vr) > MEASURE_SHARE * vr:
        result.reason = "volume differs"
        return result
    if abs(result.area_built - result.area_reference) > MEASURE_SHARE * result.area_reference:
        result.reason = "surface area differs"
        return result

    free_axis = None
    if abs(moments[0] - moments[1]) <= MOMENT_EQUAL * max(moments):
        free_axis = 2
    elif abs(moments[1] - moments[2]) <= MOMENT_EQUAL * max(moments):
        free_axis = 0
    pa, pb_points = _samples(a), _samples(b)
    turn = _best_turn(pa, pb_points, free_axis)
    placed = _moved(a, _rotation_trsf(turn))
    result.max_distance_mm = max(_farthest(_thin(pa @ turn.T, SAMPLE_LIMIT), b),
                                 _farthest(_thin(pb_points, SAMPLE_LIMIT), placed))
    if result.max_distance_mm > tolerance_mm:
        result.reason = "a surface is farther than the tolerance from the other solid"
    else:
        result.same, result.reason = True, "same solid"
    return result
