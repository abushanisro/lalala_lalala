from __future__ import annotations

import logging
import math
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

from injection_molding.recognition.mesh import FaceMesh, tessellate_faces
from shared.machining_geometry import ENVELOPE_TOLERANCE_MM, _one_way, envelope_tolerance, turning_axis
from shared.planar_outline import Pt, enclosing_circle, hull, min_area_rect, regular_hexagon
from shared.solid_measures import principal_axes

logger = logging.getLogger(__name__)

VERSION = "stk_v3"
PLATE_VERSION = "plt_v1"

_ALONG = math.cos(math.radians(0.5))
_SAME_SIZE = 1e-6


def _unit(v: Sequence[float]) -> np.ndarray:
    a = np.asarray(v, dtype=np.float64)
    n = float(np.linalg.norm(a))
    if n < 1e-12:
        raise ValueError("a direction cannot be the zero vector")
    return a / n


def _across(axis: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
    ref = np.array([1.0, 0.0, 0.0]) if abs(axis[0]) < 0.9 else np.array([0.0, 1.0, 0.0])
    u = _unit(ref - axis * float(ref @ axis))
    return u, np.cross(axis, u)


def _deflection(shape: Any) -> float:
    from OCC.Core.Bnd import Bnd_Box  # type: ignore
    from OCC.Core.BRepBndLib import brepbndlib  # type: ignore

    box = Bnd_Box()
    brepbndlib.Add(shape, box)
    x0, y0, z0, x1, y1, z1 = box.Get()
    return max(0.02, math.sqrt((x1 - x0) ** 2 + (y1 - y0) ** 2 + (z1 - z0) ** 2) * 0.0005)


def _extents(shape: Any, nodes: np.ndarray, a: np.ndarray, b: np.ndarray, c: np.ndarray, deflection: float) -> List[Tuple[float, float]]:
    from OCC.Core.Bnd import Bnd_Box  # type: ignore
    from OCC.Core.BRepBndLib import brepbndlib  # type: ignore
    from OCC.Core.gp import gp_Ax3, gp_Dir, gp_Pnt, gp_Trsf  # type: ignore
    from OCC.Core.TopLoc import TopLoc_Location  # type: ignore

    to_frame = gp_Trsf()
    to_frame.SetTransformation(gp_Ax3(gp_Pnt(0.0, 0.0, 0.0), gp_Dir(*(float(x) for x in c)), gp_Dir(*(float(x) for x in a))))
    box = Bnd_Box()
    box.SetGap(0.0)
    brepbndlib.AddOptimal(shape.Moved(TopLoc_Location(to_frame)), box, False, False)
    x0, y0, z0, x1, y1, z1 = box.Get()
    slack = 2.0 * deflection + ENVELOPE_TOLERANCE_MM
    out: List[Tuple[float, float]] = []
    for direction, lo, hi in ((a, x0, x1), (b, y0, y1), (c, z0, z1)):
        along = nodes @ direction
        n_lo, n_hi = float(along.min()), float(along.max())
        out.append((min(lo, n_lo) if n_lo - lo <= slack else n_lo, max(hi, n_hi) if hi - n_hi <= slack else n_hi))
    return out


@dataclass
class _Face:
    index: int
    kind: str
    area: float
    nodes: np.ndarray
    normal: Optional[np.ndarray] = None
    radius: Optional[float] = None
    axis: Optional[np.ndarray] = None
    on_axis: Optional[np.ndarray] = None


def _faces(meshes: Sequence[FaceMesh]) -> List[_Face]:
    out: List[_Face] = []
    for m in meshes:
        nodes = np.asarray([v for t in m.triangles for v in t.vertices], dtype=np.float64).reshape(-1, 3)
        face = _Face(index=m.index, kind="other", area=float(m.area), nodes=nodes)
        if m.triangles and m.surface == "plane":
            face.kind, face.normal = "plane", _unit(m.triangles[0].normal)
        elif m.triangles and m.surface == "cylinder" and m.revolved is not None:
            t = m.triangles[0]
            face.axis, face.on_axis, face.radius = _unit(m.revolved.axis), np.asarray(m.revolved.axis_point, dtype=np.float64), float(m.revolved.radius)
            rel = np.asarray(t.centroid, dtype=np.float64) - face.on_axis
            radial = rel - face.axis * float(rel @ face.axis)
            face.kind = "outer_cylinder" if float(np.asarray(t.normal, dtype=np.float64) @ radial) > 0.0 else "inner_cylinder"
        out.append(face)
    return out


def _on_plane(face: _Face, outward: np.ndarray, offset: float, tol: float) -> bool:
    if face.kind != "plane" or float(face.normal @ outward) < _ALONG:
        return False
    return bool(np.all(np.abs(face.nodes @ outward - offset) <= tol))


def _plane_offset(faces: Sequence[_Face], outward: np.ndarray, offset: float, tol: float) -> Tuple[List[_Face], float]:
    on = [f for f in faces if _on_plane(f, outward, offset, tol)]
    if on:
        offset = float(np.mean(max(on, key=lambda f: f.area).nodes @ outward))
    return on, offset


@dataclass
class _Envelope:
    axis: np.ndarray
    source: str
    u0: np.ndarray
    v0: np.ndarray
    outline: List[Pt]
    centre: Tuple[float, float]
    radius: float
    round_faces: List[_Face]
    angle_deg: float
    width_dir: np.ndarray
    width: float
    height: float
    sides: Dict[str, List[_Face]]
    hexagon: Optional[Dict[str, Any]]
    span: Tuple[float, float]
    length: float
    ends: Dict[str, List[_Face]]

    @property
    def round_volume(self) -> float:
        return math.pi * self.radius ** 2 * self.length

    @property
    def rect_volume(self) -> float:
        return self.width * self.height * self.length

    @property
    def smallest_volume(self) -> float:
        volumes = [self.round_volume, self.rect_volume]
        if self.hexagon is not None:
            volumes.append(math.sqrt(3.0) / 2.0 * float(self.hexagon["across_flats_mm"]) ** 2 * self.length)
        return min(volumes)


def _envelope(shape: Any, faces: Sequence[_Face], nodes: np.ndarray, axis: np.ndarray, source: str, deflection: float,
              centre_point: Optional[Sequence[float]] = None, turned_radius: float = 0.0, side: Optional[np.ndarray] = None) -> _Envelope:
    u0, v0 = _across(axis)
    outline = hull(list(zip((nodes @ u0).tolist(), (nodes @ v0).tolist())))
    if len(outline) < 3:
        raise ValueError("the part has no outline seen along its axis")

    if centre_point is not None:
        on_axis = np.asarray(centre_point, dtype=np.float64)
        centre = (float(on_axis @ u0), float(on_axis @ v0))
        radius = max(turned_radius, max(math.dist(centre, p) for p in outline))
    else:
        centre, radius = enclosing_circle(outline)
    centre_3d = u0 * centre[0] + v0 * centre[1]
    round_tol = envelope_tolerance(2.0 * radius)

    def on_round(f: _Face) -> bool:
        if f.kind != "outer_cylinder" or abs(f.radius - radius) > round_tol:
            return False
        rel = f.nodes - centre_3d
        reach = np.linalg.norm(rel - np.outer(rel @ axis, axis), axis=1)
        return bool(np.all(np.abs(reach - radius) <= round_tol))

    round_faces = [f for f in faces if on_round(f)]
    if round_faces:
        radius = max(f.radius for f in round_faces)

    def rectangle(angle_deg: float):
        a = math.radians(angle_deg)
        w_dir = u0 * math.cos(a) + v0 * math.sin(a)
        h_dir = np.cross(axis, w_dir)
        extents = _extents(shape, nodes, w_dir, h_dir, axis, deflection)
        sides: Dict[str, List[_Face]] = {}
        sizes: List[float] = []
        for name, direction, (lo, hi) in (("w", w_dir, extents[0]), ("h", h_dir, extents[1])):
            tol = envelope_tolerance(hi - lo)
            if round_faces:
                c = float(centre_3d @ direction)
                lo = c - radius if abs(lo - (c - radius)) <= round_tol else lo
                hi = c + radius if abs(hi - (c + radius)) <= round_tol else hi
            sides[f"{name}-"], minus = _plane_offset(faces, -direction, -lo, tol)
            sides[f"{name}+"], plus = _plane_offset(faces, direction, hi, tol)
            sizes.append(plus + minus)
        return angle_deg, w_dir, sizes[0], sizes[1], sides, extents[2]

    def widest_first(angle_deg: float):
        found = rectangle(angle_deg)
        return found if found[2] >= found[3] else rectangle((angle_deg + 90.0) % 180.0)

    angle, width_dir, width, height, sides, span = widest_first(round(min_area_rect(outline)[2], 6) % 180.0)
    if side is not None:
        given = widest_first(round(math.degrees(math.atan2(float(side @ v0), float(side @ u0))), 6) % 180.0)
        if given[2] * given[3] <= width * height * (1.0 + _SAME_SIZE):
            angle, width_dir, width, height, sides, span = given

    end_tol = envelope_tolerance(span[1] - span[0])
    low_faces, low = _plane_offset(faces, -axis, -span[0], end_tol)
    high_faces, high = _plane_offset(faces, axis, span[1], end_tol)

    return _Envelope(axis=axis, source=source, u0=u0, v0=v0, outline=outline, centre=centre, radius=radius, round_faces=round_faces,
                     angle_deg=angle, width_dir=width_dir, width=width, height=height, sides=sides, hexagon=regular_hexagon(outline), span=span,
                     length=high + low, ends={"min": low_faces, "max": high_faces})


def _named(axis: Sequence[float]) -> np.ndarray:
    return np.asarray(_one_way(tuple(float(x) for x in axis)), dtype=np.float64)


def _box_axes(shape: Any, nodes: np.ndarray, deflection: float) -> List[np.ndarray]:
    frames: List[Tuple[np.ndarray, np.ndarray]] = [(np.array([1.0, 0.0, 0.0]), np.array([0.0, 0.0, 1.0]))]
    try:
        _, inertia = principal_axes(shape)
        frames.append((_unit(inertia[0]), _unit(inertia[2])))
    except Exception:
        pass

    axes: List[np.ndarray] = []
    for a, c in frames:
        c = _unit(c - a * float(c @ a))
        sides = (a, np.cross(c, a), c)
        spans = [hi - lo for lo, hi in _extents(shape, nodes, sides[0], sides[1], sides[2], deflection)]
        for i in sorted(range(3), key=lambda k: -spans[k]):
            if not any(abs(float(sides[i] @ seen)) >= _ALONG for seen in axes):
                axes.append(_named(sides[i]))
    return axes


def _clear_bore(shape: Any, faces: Sequence[_Face], env: _Envelope) -> Optional[float]:
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeEdge  # type: ignore
    from OCC.Core.BRepExtrema import BRepExtrema_DistShapeShape  # type: ignore
    from OCC.Core.gp import gp_Pnt  # type: ignore

    centre = env.u0 * env.centre[0] + env.v0 * env.centre[1]
    tol = envelope_tolerance(2.0 * env.radius)

    def coaxial(f: _Face) -> bool:
        if f.kind != "inner_cylinder" or abs(float(f.axis @ env.axis)) < _ALONG:
            return False
        off = f.on_axis - centre
        return float(np.linalg.norm(off - env.axis * float(off @ env.axis))) <= tol

    if not any(coaxial(f) for f in faces):
        return None
    ends = [centre + env.axis * s for s in env.span]
    line = BRepBuilderAPI_MakeEdge(gp_Pnt(*(float(x) for x in ends[0])), gp_Pnt(*(float(x) for x in ends[1]))).Edge()
    dist = BRepExtrema_DistShapeShape(line, shape)
    if not dist.IsDone():
        raise ValueError("the distance from the stock's centre line to the part could not be measured")
    clear = float(dist.Value())
    return 2.0 * clear if clear > ENVELOPE_TOLERANCE_MM else None


def _tube_volume(shape: Any, faces: Sequence[_Face], env: _Envelope) -> float:
    bore = _clear_bore(shape, faces, env)
    return math.inf if bore is None else env.round_volume - math.pi / 4.0 * bore ** 2 * env.length


def _hexagon_faces(env: _Envelope, faces: Sequence[_Face], hexagon: Dict[str, Any]) -> List[_Face]:
    corners: List[Pt] = hexagon["corners"]
    tol = envelope_tolerance(float(hexagon["across_flats_mm"]))
    outline = np.asarray(env.outline, dtype=np.float64)
    on_flats: Dict[int, _Face] = {}
    for i in range(len(corners)):
        (x0, y0), (x1, y1) = corners[i], corners[(i + 1) % len(corners)]
        edge = math.hypot(x1 - x0, y1 - y0)
        across = np.array([(y1 - y0) / edge, -(x1 - x0) / edge])
        outward = env.u0 * across[0] + env.v0 * across[1]
        offset = float(np.max(outline @ across))
        on_flats.update({f.index: f for f in faces if _on_plane(f, outward, offset, tol)})
    return [on_flats[i] for i in sorted(on_flats)]


def _silhouette(faces: Sequence[_Face], normal: np.ndarray, deflection: float) -> Any:
    import shapely  # type: ignore

    u0, v0 = _across(normal)
    triangles = np.concatenate([f.nodes for f in faces if len(f.nodes)]).reshape(-1, 3, 3)
    seen = shapely.polygons(np.stack([triangles @ u0, triangles @ v0], axis=-1))
    shadow = shapely.union_all(seen[shapely.area(seen) > 1e-9])
    return shadow.buffer(deflection / 2.0, join_style="mitre").buffer(-deflection / 2.0, join_style="mitre")


def _plate(shape: Any, faces: Sequence[_Face], nodes: np.ndarray, env: _Envelope, deflection: float) -> Dict[str, Any]:
    import shapely  # type: ignore

    if env.length < env.height * (1.0 - _SAME_SIZE):
        seen = env
    else:
        seen = _envelope(shape, faces, nodes, _named(np.cross(env.axis, env.width_dir)), "box", deflection, side=env.axis)

    silhouette = _silhouette(faces, seen.axis, deflection)
    if silhouette.is_empty:
        raise ValueError("the part has no silhouette seen along its thinnest direction")
    pieces = shapely.get_parts(silhouette)
    outer = [shapely.Polygon(p.exterior) for p in pieces]
    openings = [shapely.Polygon(ring) for p in pieces for ring in p.interiors]
    return {
        "version": PLATE_VERSION,
        "normal": [round(float(x) + 0.0, 6) for x in seen.axis],
        "thickness_mm": round(seen.length, 3),
        "outline": {
            "perimeter_mm": round(float(sum(p.length for p in outer)), 3),
            "area_mm2": round(float(sum(p.area for p in outer)), 3),
            "rect": {"length_mm": round(seen.width, 3), "width_mm": round(seen.height, 3), "angle_deg": round(seen.angle_deg, 3)},
            "openings": {
                "count": len(openings),
                "perimeter_mm": round(float(sum(o.length for o in openings)), 3),
                "area_mm2": round(float(sum(o.area for o in openings)), 3),
            },
        },
    }


def measure_stock(shape: Any) -> Dict[str, Any]:
    deflection = _deflection(shape)
    faces = _faces(tessellate_faces(shape, linear_deflection=deflection))
    meshed = [f.nodes for f in faces if len(f.nodes)]
    if not meshed:
        raise ValueError("the part has no mesh to measure its stock from")
    nodes = np.unique(np.round(np.concatenate(meshed), 6), axis=0)

    boxes = [_envelope(shape, faces, nodes, axis, "box", deflection) for axis in _box_axes(shape, nodes, deflection)]
    smallest = min(e.smallest_volume for e in boxes)
    tied = [e for e in boxes if e.smallest_volume <= smallest * (1.0 + _SAME_SIZE)]
    bored = [e for e in tied if _tube_volume(shape, faces, e) <= smallest * (1.0 + _SAME_SIZE)]
    pool = bored or tied
    longest = max(e.length for e in pool)
    env = next(e for e in pool if e.length >= longest * (1.0 - _SAME_SIZE))
    for _ in range(2):
        if bored or env.rect_volume > env.smallest_volume * (1.0 + _SAME_SIZE) or env.width <= env.length * (1.0 + _SAME_SIZE):
            break
        along_width = _envelope(shape, faces, nodes, _named(env.width_dir), "box", deflection, side=env.axis)
        if along_width.smallest_volume > env.smallest_volume * (1.0 + _SAME_SIZE):
            break
        env = along_width
    smallest = min(smallest, env.smallest_volume)
    line = turning_axis(shape)
    if line is not None and line["diameters"]:
        turned = _envelope(shape, faces, nodes, _named(line["direction"]), "turned", deflection,
                           centre_point=line["point"], turned_radius=float(line["largest_radius_mm"]))
        if turned.round_volume <= smallest * (1.0 + _SAME_SIZE):
            env = turned

    hexagon = env.hexagon
    bore = _clear_bore(shape, faces, env)
    plate = None
    try:
        plate = _plate(shape, faces, nodes, env, deflection)
    except Exception as exc:
        logger.warning(f"[machining_features] plate outline failed: {exc}")

    def ids(found: Sequence[_Face]) -> List[int]:
        return sorted(f.index for f in found)

    return {
        "version": VERSION,
        "axis": [round(float(x) + 0.0, 6) for x in env.axis],
        "axis_source": env.source,
        "length_mm": round(env.length, 3),
        "round": {"od_mm": round(2.0 * env.radius, 3)},
        "rect": {"width_mm": round(env.width, 3), "height_mm": round(env.height, 3), "angle_deg": round(env.angle_deg, 3)},
        "hex": {"across_flats_mm": round(float(hexagon["across_flats_mm"]), 3)} if hexagon is not None else None,
        "bore": {"diameter_mm": round(bore, 3)} if bore is not None else None,
        "end_faces": {"min": ids(env.ends["min"]), "max": ids(env.ends["max"])},
        "stock_surface": {
            "round": [{"face_id": f.index, "kind": "CurvedWall", "area_mm2": round(f.area, 3)} for f in sorted(env.round_faces, key=lambda f: f.index)],
            "rect": [{"face_id": f.index, "kind": "PlanarFace", "side": side, "area_mm2": round(f.area, 3)}
                     for side in ("w+", "w-", "h+", "h-") for f in sorted(env.sides[side], key=lambda f: f.index)],
            "hex": [{"face_id": f.index, "kind": "PlanarFace", "area_mm2": round(f.area, 3)} for f in (_hexagon_faces(env, faces, hexagon) if hexagon is not None else [])],
        },
        "plate": plate,
    }
