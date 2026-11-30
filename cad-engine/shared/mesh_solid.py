"""
A solid with true faces, rebuilt from a triangle mesh.

A part that exists only as a mesh (a model an image-to-3D generator made from a picture) has no flat faces and no round ones, only
triangles. Sewn straight into a solid it gives the feature recognition nothing true: a hole is a ring of facets, and the slightest
wobble of the surface reads as hundreds of pockets. So the mesh is not sewn. It is read as what most made parts are, a stack along
one axis (a plate, a boss on it, holes down through them), and drawn again:

  1. it is stood up: its largest flat faces look up and down, its sides run along x and y;
  2. it is brought to the size the person stated (a generated mesh has no size of its own);
  3. the heights at which it has a flat face are its levels;
  4. between two levels, its outline is drawn again with true circles, straight sides and round corners;
  5. each outline is pushed up to the next level, and the slabs are joined.

What comes out has real planes and real cylinders, so the engine's own analysis reads its holes, pockets and faces as it reads any
STEP file. What does not come out: a part that is not a stack (a dome, a free-form cover) is refused, and said to be; a wall that
leans or curves between two levels is taken at its middle; and nothing is more exact than the mesh it came from. A hole's diameter
is the mesh's hole, not a drawing's.
"""
from __future__ import annotations

import json
import math
import struct
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

# A mesh larger than this is not read: a look is a few hundred thousand triangles, and the cuts below are made in plain Python.
MOST_TRIANGLES = 3_000_000
# The rebuilt solid holds between this share and its inverse of what the mesh holds, or the part is not a stack of levels.
LEAST_KEPT = 0.8
# A stack's levels are flat faces across its axis: of a plate with a boss, half the surface. A part with less than this share has none
# to speak of (a dome has its rim).
LEAST_FLAT = 0.15
# Between two levels a stack's outline stays the same. Where the material low in a slab and high in it differ by more than this share
# (weighed over the slabs by what they hold), the part swells or tapers between its levels: it is not a stack.
MOST_LEAN = 0.2
# A face within this of looking straight up or down is one of the part's flat faces: a generated surface is never quite flat.
FLAT_DEG = 12.0
# How far a mesh's width may be from the stated width, against its length, and still be brought to it: a generator gets a part's
# proportions a few percent wrong. Further off, the mesh is not a picture of a part of that size, and stretching it would bend it.
MOST_STRETCH = 1.15


class NotAStack(ValueError):
    """The part is not made of levels along one axis (a dome, a free-form body): it is not rebuilt this way."""


# --------------------------------------------------------------------------------------------------------------------- reading

_COMPONENTS = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
_WIDTHS = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def read_glb(data: bytes) -> Tuple[np.ndarray, np.ndarray]:
    """
    The vertices (n x 3) and triangles (m x 3) of a binary glTF 2 file: every mesh of its scene, placed as its nodes place it, in the
    file's own frame (y up) and units. Plain accessors only: a file that needs a compression extension is refused.
    """
    if len(data) < 20 or struct.unpack_from("<I", data, 0)[0] != 0x46546C67:
        raise ValueError("the file is not a GLB mesh")
    version, length = struct.unpack_from("<II", data, 4)
    if version != 2 or length != len(data):
        raise ValueError("the mesh is not a whole glTF 2 file")
    document: Dict[str, Any] = {}
    binary = b""
    at = 12
    while at + 8 <= len(data):
        size, kind = struct.unpack_from("<II", data, at)
        chunk = data[at + 8: at + 8 + size]
        if kind == 0x4E4F534A:
            document = json.loads(chunk)
        elif kind == 0x004E4942:
            binary = chunk
        at += 8 + size + (-size % 4)
    if document.get("extensionsRequired"):
        raise ValueError(f"the mesh needs {', '.join(document['extensionsRequired'])}, which this engine does not read")

    def accessor(index: int) -> np.ndarray:
        spec = document["accessors"][index]
        view = document["bufferViews"][spec["bufferView"]]
        kind, width = np.dtype(_COMPONENTS[spec["componentType"]]), _WIDTHS[spec["type"]]
        start = view.get("byteOffset", 0) + spec.get("byteOffset", 0)
        stride = view.get("byteStride") or kind.itemsize * width
        if stride == kind.itemsize * width:
            return np.frombuffer(binary, dtype=kind, count=spec["count"] * width, offset=start).reshape(spec["count"], width)
        rows = np.lib.stride_tricks.as_strided(np.frombuffer(binary, dtype=np.uint8, offset=start), shape=(spec["count"], kind.itemsize * width), strides=(stride, 1))
        return np.ascontiguousarray(rows).view(kind).reshape(spec["count"], width)

    def placed(node: Dict[str, Any]) -> np.ndarray:
        if "matrix" in node:
            return np.array(node["matrix"], dtype=float).reshape(4, 4).T
        matrix = np.eye(4)
        x, y, z, w = node.get("rotation", [0, 0, 0, 1])
        matrix[:3, :3] = np.array([
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ]) * np.array(node.get("scale", [1, 1, 1]), dtype=float)
        matrix[:3, 3] = node.get("translation", [0, 0, 0])
        return matrix

    vertices: List[np.ndarray] = []
    faces: List[np.ndarray] = []
    count = 0
    nodes = document.get("nodes", [])

    def walk(index: int, above: np.ndarray, depth: int) -> None:
        nonlocal count
        if depth > 32:
            raise ValueError("the mesh's nodes are nested too deep")
        node = nodes[index]
        here = above @ placed(node)
        if "mesh" in node:
            for primitive in document["meshes"][node["mesh"]]["primitives"]:
                if primitive.get("mode", 4) != 4 or "POSITION" not in primitive.get("attributes", {}):
                    continue
                points = accessor(primitive["attributes"]["POSITION"]).astype(float)
                points = points @ here[:3, :3].T + here[:3, 3]
                triangles = accessor(primitive["indices"]).astype(np.int64).reshape(-1, 3) if "indices" in primitive else np.arange(len(points)).reshape(-1, 3)
                vertices.append(points)
                faces.append(triangles + count)
                count += len(points)
        for child in node.get("children", []):
            walk(child, here, depth + 1)

    scenes = document.get("scenes") or [{"nodes": list(range(len(nodes)))}]
    for root in scenes[document.get("scene", 0)].get("nodes", []):
        walk(root, np.eye(4), 0)
    if not faces:
        raise ValueError("the mesh has no triangles")
    all_vertices, all_faces = np.vstack(vertices), np.vstack(faces)
    if len(all_faces) > MOST_TRIANGLES:
        raise ValueError(f"the mesh has more than {MOST_TRIANGLES:,} triangles")
    if not np.isfinite(all_vertices).all():
        raise ValueError("the mesh has a vertex that is not a number")
    return all_vertices, all_faces


# ------------------------------------------------------------------------------------------------------------ standing and size

def _normals_areas(vertices: np.ndarray, faces: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
    across = np.cross(vertices[faces[:, 1]] - vertices[faces[:, 0]], vertices[faces[:, 2]] - vertices[faces[:, 0]])
    length = np.linalg.norm(across, axis=1)
    return across / np.where(length > 1e-12, length, 1.0)[:, None], length / 2


def mesh_volume(vertices: np.ndarray, faces: np.ndarray) -> float:
    """What a closed mesh holds. A mesh with gaps gives a number that means less the larger its gaps."""
    a, b, c = vertices[faces[:, 0]], vertices[faces[:, 1]], vertices[faces[:, 2]]
    return abs(float(np.einsum("ij,ij->i", a, np.cross(b, c)).sum()) / 6.0)


def upright(vertices: np.ndarray, faces: np.ndarray) -> Tuple[np.ndarray, float]:
    """
    The turn that stands the mesh up, and the share of its surface that then looks straight up or down. The direction most of its
    flat surface faces becomes z (a made part lies on its largest flat face), with the larger flat area low; of the directions across
    it, the one most of the rest faces becomes one of x and y, and the part's longer side lies along x.
    """
    normals, areas = _normals_areas(vertices, faces)
    real = areas > 0
    normals, areas = normals[real], areas[real]
    total = float(areas.sum())
    if total <= 0:
        raise ValueError("the mesh has no surface")
    near = math.cos(math.radians(FLAT_DEG))
    tried = normals[np.random.default_rng(0).choice(len(normals), size=min(500, len(normals)), p=areas / total)]

    def facing(direction: np.ndarray) -> float:
        return float(areas[np.abs(normals @ direction) > near].sum())

    def settled(direction: np.ndarray) -> np.ndarray:
        # The mean of the faces that look along it, whichever way round, is truer than any one triangle's own normal. It is taken again
        # around itself until it stays put, the last times over the nearly flat faces only: a first guess that sat on the edge of a
        # rounded corner would otherwise be pulled towards the corner and leave the part a few degrees askew.
        for cone in (near, near, near, math.cos(math.radians(FLAT_DEG / 2)), math.cos(math.radians(FLAT_DEG / 2)), math.cos(math.radians(FLAT_DEG / 2))):
            along = normals @ direction
            close = np.abs(along) > cone
            if not close.any():
                break
            mean = (normals[close] * (np.sign(along[close]) * areas[close])[:, None]).sum(axis=0)
            direction = mean / np.linalg.norm(mean)
        return direction

    up = settled(max(tried, key=facing))
    across = [one - (one @ up) * up for one in tried if abs(one @ up) < 0.2]
    across = [one / np.linalg.norm(one) for one in across if np.linalg.norm(one) > 1e-6]
    if across:
        side = settled(max(across, key=facing))
        side = side - (side @ up) * up
        side /= np.linalg.norm(side)
    else:
        side = np.cross(up, [1.0, 0.0, 0.0] if abs(up[0]) < 0.9 else [0.0, 1.0, 0.0])
        side /= np.linalg.norm(side)
    other = np.cross(up, side)
    # the longer of the two sides lies along x
    if np.ptp(vertices @ other) > np.ptp(vertices @ side):
        side, other = other, -side
    # the larger flat area is low: a part stands on its base, not on its boss
    heights = (vertices[faces[real]].mean(axis=1)) @ up
    flat = np.abs(normals @ up) > near
    if flat.any():
        middle = (float(heights.min()) + float(heights.max())) / 2
        if float((heights[flat] * areas[flat]).sum() / areas[flat].sum()) > middle:
            up, other = -up, -other
    turn = np.stack([side, other, up])
    if np.linalg.det(turn) < 0:
        turn[1] = -turn[1]
    return turn, float(areas[flat].sum() / total)


def ends_of(vertices: np.ndarray, faces: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
    """
    Where the standing mesh ends along x, y and z: its low ends and its high ends. Where it ends in a flat face (a base, a side wall),
    the end is that face's own mean position, not its outermost vertex: a generated surface wobbles about the true face, so the
    outermost vertex lies beyond it by the wobble, and a size taken from it would shrink the whole part.
    """
    normals, areas = _normals_areas(vertices, faces)
    centres = vertices[faces].mean(axis=1)
    low, high = vertices.min(axis=0), vertices.max(axis=0)
    near = math.cos(math.radians(FLAT_DEG))
    for axis in range(3):
        reach = 0.03 * float(high[axis] - low[axis])
        for end, sign in ((low, -1.0), (high, 1.0)):
            at_end = (sign * normals[:, axis] > near) & (np.abs(centres[:, axis] - end[axis]) < reach)
            # a real end face, not a few stray triangles: it carries a fair share of what looks that way
            if at_end.any() and areas[at_end].sum() > 0.2 * areas[sign * normals[:, axis] > near].sum():
                end[axis] = float((centres[at_end, axis] * areas[at_end]).sum() / areas[at_end].sum())
    return low, high


def sized(vertices: np.ndarray, faces: np.ndarray, size_mm: Optional[Sequence[float]]) -> Tuple[np.ndarray, List[float], Tuple[float, float]]:
    """
    The standing mesh at the stated size, its base on z = 0 and centred on the z axis; the size it then has; and how much more its
    x and y were scaled than one scale for both would have (the stretch). The stated sizes go to the mesh's sides in order of length,
    each side with its own scale: a generated mesh has its proportions a few percent off, and where its holes and edges are goes
    with the part. A round hole the mesh drew round is then an oval by the stretch; `rebuilt` is told the stretch and draws it round
    again. A mesh whose width is further from the stated one than MOST_STRETCH is not stretched: its length and width share one
    scale (the longer side is made exact) and it keeps the width its own proportions give it. With no stated size the mesh keeps its own.
    """
    low, high = ends_of(vertices, faces)
    centred = vertices - [(low[0] + high[0]) / 2, (low[1] + high[1]) / 2, low[2]]
    extent = high - low
    if size_mm is None:
        return centred, [float(side) for side in extent], (1.0, 1.0)
    if len(size_mm) != 3 or min(size_mm) <= 0 or min(extent) <= 0:
        raise ValueError("a stated size is three lengths above zero")
    order = np.argsort(-extent)                                  # the mesh's sides, the longest first
    stated = sorted((float(side) for side in size_mm), reverse=True)
    wanted = np.empty(3)
    wanted[order] = stated
    scale = wanted / extent
    plan = scale[0] if extent[0] >= extent[1] else scale[1]
    stretch = (float(scale[0] / plan), float(scale[1] / plan))
    if not 1 / MOST_STRETCH <= stretch[0] * stretch[1] <= MOST_STRETCH:
        scale[0] = scale[1] = plan
        stretch = (1.0, 1.0)
    return centred * scale, [float(side) for side in extent * scale], stretch


# ----------------------------------------------------------------------------------------------------------- levels and outlines

def levels_of(vertices: np.ndarray, faces: np.ndarray, least_share: float = 0.004) -> List[float]:
    """
    The heights at which the part has a flat face looking up or down: where its outline changes. A flat base and a flat top are
    levels at their own mean height; a part that ends in a point or an edge ends at it.

    A generated flat face is a band of triangles a little above and below the true face, and stray near-level triangles lie between
    two faces. So the levels are found as the densest bands, the heaviest first: the band of the wobble's own width that holds the
    most flat surface is a level at its mean height, its triangles are set aside, and the next is looked for among the rest.
    """
    normals, areas = _normals_areas(vertices, faces)
    z = vertices[faces].mean(axis=1)[:, 2]
    low, high = float(vertices[:, 2].min()), float(vertices[:, 2].max())
    band = 0.008 * float(np.ptp(vertices, axis=0).max())
    flat = np.abs(normals[:, 2]) >= math.cos(math.radians(FLAT_DEG))
    order = np.argsort(z[flat])
    heights, weights = z[flat][order], areas[flat][order]
    total = float(weights.sum())
    found: List[float] = []
    while len(heights) > 0 and total > 0:
        summed = np.concatenate([[0.0], np.cumsum(weights)])
        ends = np.searchsorted(heights, heights + band, side="right")
        held = summed[ends] - summed[:-1]
        start = int(np.argmax(held))
        if held[start] / total < least_share:
            break
        inside = slice(start, int(ends[start]))
        level = float((heights[inside] * weights[inside]).sum() / weights[inside].sum())
        found.append(level)
        rest = np.abs(heights - level) > band              # the level's own triangles, and its fringe, are not a second level
        heights, weights = heights[rest], weights[rest]
    found.sort()
    # the lowest level is the base when it lies at the part's low end, and the highest is the top when it lies at its high end
    bottom = found[0] if found and found[0] <= low + band else low
    top = found[-1] if found and found[-1] >= high - band else high
    return [bottom] + [level for level in found if bottom + band / 4 < level < top - band / 4] + [top]


def section(vertices: np.ndarray, faces: np.ndarray, height: float, thin: float = 0.0) -> Any:
    """
    The part's material at a height, as shapely polygons with their holes. Empty where the plane meets nothing. With `thin`, what is
    thinner than that (a sliver of material, a pinhole, a fold of the surface) is taken out of the cut.
    """
    from shapely.geometry import MultiLineString, Polygon
    from shapely.ops import polygonize, unary_union

    z = vertices[:, 2] - height
    z = np.where(np.abs(z) < 1e-9, 1e-9, z)                     # a vertex on the plane is taken as just above it
    signs = z[faces]
    crossing = (signs.min(axis=1) < 0) & (signs.max(axis=1) > 0)
    segments = []
    for face, sign in zip(faces[crossing], signs[crossing]):
        ends = []
        for a, b in ((0, 1), (1, 2), (2, 0)):
            if (sign[a] < 0) != (sign[b] < 0):
                # an edge is cut the same way whichever triangle asks, so two neighbours meet at the very same point
                i, j = (face[a], face[b]) if face[a] < face[b] else (face[b], face[a])
                point = vertices[i] + (z[i] / (z[i] - z[j])) * (vertices[j] - vertices[i])
                ends.append((round(float(point[0]), 6), round(float(point[1]), 6)))
        if len(ends) == 2 and ends[0] != ends[1]:
            segments.append(ends)
    filled = Polygon()
    if not segments:
        return filled
    loops = list(polygonize(unary_union(MultiLineString(segments))))
    for loop in sorted(loops, key=lambda one: -Polygon(one.exterior).area):      # a loop inside a loop is a hole, and so on inwards
        filled = filled.symmetric_difference(Polygon(loop.exterior))
    if thin > 0 and not filled.is_empty:
        # Slivers, pinholes and folds thinner than `thin` are closed and opened away, with square corners kept square: where a
        # generated surface doubles back on itself the cut is a tangle of them, and none of it is the part.
        # A square corner on a ragged outline can reach several times `thin`, though, and cut through a thin wall: the wall's ring
        # is then open, and the hollow inside it is no longer a hollow. A cleaning that loses a hollow of the part is not kept: a
        # gentler one is made, and with none that keeps them the cut is left as it is.
        hollows = _hollows(filled, thin)
        for share in (1.0, 0.6, 0.35):
            reach = share * thin
            cleaned = filled.buffer(reach / 2, join_style=2).buffer(-reach, join_style=2).buffer(reach / 2, join_style=2)
            kept = _hollows(cleaned, 0.0)
            if all(any(one.intersection(hollow).area >= 0.8 * hollow.area for one in kept) for hollow in hollows):
                return cleaned
    return filled


def _hollows(cut: Any, least: float) -> List[Any]:
    """The holes of a cut that are wider than twice `least` somewhere: a hollow or a hole of the part, not a pinhole or a fold of its surface."""
    from shapely.geometry import Polygon

    holes = [Polygon(ring) for region in getattr(cut, "geoms", [cut]) if not region.is_empty for ring in region.interiors]
    return [hole for hole in holes if least <= 0 or not hole.buffer(-least).is_empty]


def circle_of(ring: Any, tolerance: float) -> Optional[Tuple[float, float, float]]:
    """The circle a closed outline is, when it is one: its centre and radius. None when it is not round all the way."""
    fit = circle_fit(np.array(ring.coords)[:-1], tolerance)
    return fit[:3] if fit else None


def circle_fit(points: np.ndarray, tolerance: float) -> Optional[Tuple[float, float, float, float]]:
    """The circle the points of a closed outline lie on, with how far nearly all of them lie from it as a share of its radius. None when they are not round all the way."""
    if len(points) < 8:
        return None
    (cx, cy, c), *_ = np.linalg.lstsq(np.column_stack([2 * points[:, 0], 2 * points[:, 1], np.ones(len(points))]), (points ** 2).sum(axis=1), rcond=None)
    radius = math.sqrt(max(c + cx * cx + cy * cy, 0.0))
    if radius <= 0:
        return None
    off = np.abs(np.linalg.norm(points - [cx, cy], axis=1) - radius)
    angles = np.sort(np.arctan2(points[:, 1] - cy, points[:, 0] - cx))
    widest = float(np.max(np.diff(np.concatenate([angles, [angles[0] + 2 * math.pi]]))))
    # Nearly all of it lies on the circle; a few points may lie off it by more (a spike of the generated surface), but not by much.
    limit = max(tolerance, 0.03 * radius)
    if float(np.percentile(off, 95)) <= limit and off.max() <= 3 * limit and widest < math.radians(60):
        return float(cx), float(cy), float(radius), float(np.percentile(off, 95)) / radius
    return None


class Outlines:
    """
    The measures met so far: where a straight side lies, how round a corner is, where a round hole sits. One met again at another
    level (the same hole, the same plate edge) is given the very same measure, so the faces of two slabs line up and join into one.
    Two measures are the same only when they are closer than the mesh's own wobble can place a side, so a wall's two sides stay
    two, and so do a floor's edge and the edge of the wall that leans out above it.
    """

    def __init__(self, tolerance: float) -> None:
        self.tolerance = tolerance
        self.circles: List[Tuple[float, float, float]] = []
        self.offsets: Dict[str, List[float]] = {"x": [], "y": []}
        self.radii: List[float] = []
        self.fillets: List[Tuple[float, float, float]] = []

    def circle(self, cx: float, cy: float, radius: float) -> Tuple[float, float, float]:
        for kept in self.circles:
            if math.hypot(kept[0] - cx, kept[1] - cy) <= self.tolerance and abs(kept[2] - radius) <= self.tolerance:
                return kept
        self.circles.append((cx, cy, radius))
        return cx, cy, radius

    def _same(self, kept: List[float], value: float) -> float:
        for one in kept:
            if abs(one - value) <= self.tolerance:
                return one
        kept.append(value)
        return value

    def offset(self, axis: str, value: float) -> float:
        """Where a side lies: the line x = value (axis "x") or y = value (axis "y")."""
        return self._same(self.offsets[axis], value)

    def radius(self, value: float) -> float:
        # How round a corner is shows in how far the outline cuts it, a fraction of the radius: the wobble that moves a side by
        # `tolerance` moves a fillet's radius by several times that. Two fillets within an eighth of each other are the same fillet.
        for one in self.radii:
            if abs(one - value) <= max(self.tolerance, 0.125 * one):
                return one
        self.radii.append(value)
        return value

    def fillet(self, crossing: Sequence[float], value: float) -> float:
        """
        The radius of the fillet at the corner where two sides cross. The same corner met at another level (the plate's corner
        below the channel and above it) has the radius it was first given: measured twice it comes out a little different, and
        two radii at one corner would put a step into the fillet's face that the part does not have.
        """
        for x, y, radius in self.fillets:
            if math.hypot(x - float(crossing[0]), y - float(crossing[1])) <= 2 * self.tolerance:
                return radius
        radius = self.radius(value)
        self.fillets.append((float(crossing[0]), float(crossing[1]), radius))
        return radius


def _line_through(points: np.ndarray, snap_deg: float) -> Tuple[np.ndarray, np.ndarray]:
    """The straight line through points: a point on it and its direction. One almost along x or y is put along it exactly."""
    centre = points.mean(axis=0)
    direction = np.linalg.svd(points - centre)[2][0]
    angle = math.degrees(math.atan2(direction[1], direction[0])) % 180
    if min(angle, 180 - angle) <= snap_deg:
        direction = np.array([1.0, 0.0])
    elif abs(angle - 90) <= snap_deg:
        direction = np.array([0.0, 1.0])
    return centre, direction / np.linalg.norm(direction)


Path = List[Tuple[Any, ...]]


def _unbent(corners: np.ndarray, least_deg: float = 12.0) -> np.ndarray:
    """
    An outline's corners without those it barely turns at. A long side that bows a little, or that ends in a round corner, is cut in
    two by the simplifying; the two pieces head almost the same way, and are one side. A corner is kept where the outline turns.
    """
    kept = list(range(len(corners)))
    changed = True
    while changed and len(kept) > 3:
        changed = False
        for at in range(len(kept)):
            before, here, after = corners[kept[at - 1]], corners[kept[at]], corners[kept[(at + 1) % len(kept)]]
            first, second = here - before, after - here
            lengths = float(np.linalg.norm(first)) * float(np.linalg.norm(second))
            if lengths <= 0 or math.degrees(math.acos(max(-1.0, min(1.0, float(first @ second) / lengths)))) < least_deg:
                del kept[at]
                changed = True
                break
    return corners[kept]


def _evenly(run: np.ndarray, count: int = 64) -> np.ndarray:
    """
    The run's own path, as points spread evenly along it. A section has many points where the mesh's triangles are small (in a round
    corner) and few where they are long (along a straight wall); taken as they come, the crowd at one end would speak for the whole.
    """
    steps = np.linalg.norm(np.diff(run, axis=0), axis=1)
    travelled = np.concatenate([[0.0], np.cumsum(steps)])
    if travelled[-1] <= 0:
        return run
    marks = np.linspace(0.0, travelled[-1], count)
    return np.column_stack([np.interp(marks, travelled, run[:, 0]), np.interp(marks, travelled, run[:, 1])])


def _straight(run: np.ndarray, most_deg: float = 20.0) -> bool:
    """
    Whether a run of an outline's points is a straight side: it does not turn along its length. The chord across a round corner is
    as long as a short side and lies as near its points, but the outline bends steadily under it, by tens of degrees from end to end;
    a side's wobble bends it this way and that, and by little. The bend is read from the curve that fits the run's middle (its ends
    already turn into the corners).
    """
    run = _evenly(run)
    chord = run[-1] - run[0]
    length = float(np.linalg.norm(chord))
    if length <= 0:
        return False
    along = (run - run[0]) @ chord / length                          # how far along the chord each point lies
    across = (run - run[0]) @ np.array([-chord[1], chord[0]]) / length
    middle = (along > 0.15 * length) & (along < 0.85 * length)
    if int(middle.sum()) < 5:
        return True
    bend = np.polyfit(along[middle], across[middle], 2)[0]          # across = bend * along^2 + ...: a circle of radius 1 / (2 * bend)
    return abs(2.0 * bend) * length <= math.radians(most_deg)


def lines_and_fillets(ring: Any, tolerance: float, shared: Optional[Outlines] = None, snap_deg: float = 4.0, why: Optional[Dict[str, Any]] = None) -> Optional[Path]:
    """
    A closed outline drawn as straight sides with corners between them, when that is what it is: a list of ("line", start, end) and
    ("arc", start, middle, end). None when the outline is something else (it is then kept as corners).

    The long straight runs are found first. Where two of them meet, the corner is sharp when the outline goes through the point they
    cross at, and a fillet when it cuts the corner: the fillet is the arc touching both sides that lies best on the outline there.
    Two sides that run alongside each other are joined by a half circle (the end of a slot).
    """
    dense = np.array(ring.coords)[:-1]
    count = len(dense)
    if count < 8:
        return None
    coarse = _unbent(np.array(ring.simplify(2.0 * tolerance, preserve_topology=True).coords)[:-1])
    if len(coarse) < 3:
        return None
    # where each kept corner sits in the outline, and so which of the outline's points lie along each side
    at = [int(np.argmin(np.linalg.norm(dense - corner, axis=1))) for corner in coarse]
    least = max(8 * tolerance, 0.03 * ring.length)
    def side_of(first: int, last: int) -> Dict[str, Any]:
        """The straight side the outline's points from `first` to `last` lie along."""
        span = np.arange(first, last if last > first else last + count) % count
        even = _evenly(dense[span])
        point, direction = _line_through(even[len(even) // 6: len(even) - len(even) // 6], snap_deg)      # its ends may already be turning into the corner
        if shared is not None and abs(direction[0]) < 1e-12:
            point = np.array([shared.offset("x", float(point[0])), point[1]])
        if shared is not None and abs(direction[1]) < 1e-12:
            point = np.array([point[0], shared.offset("y", float(point[1]))])
        if np.dot(direction, dense[span[-1]] - dense[span[0]]) < 0:
            direction = -direction
        return {"point": point, "direction": direction, "first": int(span[0]), "last": int(span[-1])}

    runs: List[Tuple[int, int]] = []
    straight = 0.0
    for i in range(len(coarse)):
        start, end = at[i], at[(i + 1) % len(coarse)]
        if np.linalg.norm(coarse[(i + 1) % len(coarse)] - coarse[i]) < least:
            continue
        span = np.arange(start, end if end > start else end + count) % count
        if len(span) < 4 or not _straight(dense[span]):
            continue
        straight += float(np.linalg.norm(coarse[(i + 1) % len(coarse)] - coarse[i]))
        runs.append((int(span[0]), int(span[-1])))
    sides = [side_of(first, last) for first, last in runs]

    def one_line(before: Dict[str, Any], after: Dict[str, Any]) -> bool:
        """Two sides that follow each other along the same line: one side of the part, parted by a bump of the surface."""
        across = after["point"] - before["point"]
        return (float(np.dot(before["direction"], after["direction"])) > math.cos(math.radians(8))
                and abs(float(across[0] * before["direction"][1] - across[1] * before["direction"][0])) <= 2.0 * tolerance)

    joined: List[Dict[str, Any]] = []
    for side in sides:
        if joined and one_line(joined[-1], side):
            joined[-1] = side_of(joined[-1]["first"], side["last"])
        else:
            joined.append(side)
    if len(joined) > 2 and one_line(joined[-1], joined[0]):          # the outline began in the middle of a side
        joined[0] = side_of(joined[-1]["first"], joined[0]["last"])
        joined.pop()
    sides = joined
    if why is not None:
        why["straight_share"] = straight / ring.length if ring.length > 0 else 0.0
    if len(sides) < 2:
        return None

    def foot(side: Dict[str, Any], point: np.ndarray) -> np.ndarray:
        return side["point"] + side["direction"] * np.dot(point - side["point"], side["direction"])

    corners: List[Tuple[Any, ...]] = []
    for i, before in enumerate(sides):
        after = sides[(i + 1) % len(sides)]
        # the outline's points from the end of one side to the start of the next, both ends in
        zone = np.arange(before["last"], (after["first"] if after["first"] >= before["last"] else after["first"] + count) + 1) % count
        between = dense[zone]
        cross = before["direction"][0] * after["direction"][1] - before["direction"][1] * after["direction"][0]
        if abs(cross) < math.sin(math.radians(8)):
            # the two sides run alongside each other: the outline turns back between them in a half circle
            guess = between.mean(axis=0)
            a, b = foot(before, guess), foot(after, guess)
            radius = float(np.linalg.norm(a - b)) / 2
            if radius < 2 * tolerance or np.dot(before["direction"], after["direction"]) > 0:
                return None
            centre = (a + b) / 2
            centre = centre + before["direction"] * (float(np.max((between - centre) @ before["direction"])) - radius)
            corners.append(("arc", foot(before, centre), centre + before["direction"] * radius, foot(after, centre)))
            continue
        offset = after["point"] - before["point"]
        crossing = before["point"] + before["direction"] * ((offset[0] * after["direction"][1] - offset[1] * after["direction"][0]) / cross)
        gap = float(np.min(np.linalg.norm(between - crossing, axis=1)))
        inward = after["direction"] - before["direction"]
        if np.linalg.norm(inward) < 1e-9:
            return None
        inward = inward / np.linalg.norm(inward)
        half = math.acos(max(-1.0, min(1.0, float(np.dot(-before["direction"], after["direction"]))))) / 2      # half the angle inside the corner
        reach = 1.0 / math.sin(half) - 1.0
        radius = gap / reach if reach > 1e-6 else 0.0
        # a corner the outline cuts by no more than its own wobble is sharp: a fillet that small cannot be told from none
        if gap < 2.0 * tolerance or radius < 2.5 * tolerance:
            corners.append(("sharp", crossing))
            continue

        def miss(trial: float, crossing: np.ndarray = crossing, inward: np.ndarray = inward, half: float = half, between: np.ndarray = between) -> float:
            centre = crossing + inward * (trial / math.sin(half))
            close = between[np.linalg.norm(between - crossing, axis=1) < 1.6 * trial / math.tan(half) + tolerance]
            return float(np.mean((np.linalg.norm(close - centre, axis=1) - trial) ** 2)) if len(close) >= 3 else 1e9

        trials = np.linspace(0.6 * radius, 1.5 * radius, 37)
        missed = [miss(float(trial)) for trial in trials]
        if min(missed) < 1e8:
            radius = float(trials[int(np.argmin(missed))])
        if shared is not None:
            radius = shared.fillet(crossing, radius)
        centre = crossing + inward * (radius / math.sin(half))
        corners.append(("arc", foot(before, centre), centre - inward * radius, foot(after, centre)))

    path: Path = []
    for i, corner in enumerate(corners):
        # corner i lies between side i and side i + 1, and that side runs from this corner's end to the next corner's start
        following = corners[(i + 1) % len(corners)]
        start = corner[1] if corner[0] == "sharp" else corner[3]
        if corner[0] == "arc":
            path.append(("arc", corner[1], corner[2], corner[3]))
        if np.linalg.norm(following[1] - start) > 1e-6:
            path.append(("line", start, following[1]))
    # drawn again, it must lie on the outline it came from
    drawn = polygon_of(path)
    if drawn is None or not drawn.is_valid or drawn.area <= 0:
        if why is not None:
            why.update(reason="the path does not close", path=path)
        return None
    # Nearly all of the outline's points lie on the drawing, and the two enclose the same area. A few points may lie off it: a
    # generated outline has a spike here and there, and one spike is not a reason to give the whole outline up.
    from shapely.geometry import Point, Polygon

    edge = drawn.exterior
    step = max(1, count // 400)
    away = np.array([edge.distance(Point(float(x), float(y))) for x, y in dense[::step]])
    off = float(np.percentile(away, 95))
    wanted = Polygon(ring).area
    if off > 2.0 * tolerance or float(away.max()) > 12.0 * tolerance or wanted <= 0 or abs(drawn.area - wanted) / wanted > 0.04:
        if why is not None:
            why.update(reason="off the outline", off=off, path=path)
        return None
    return path


def polygon_of(path: Path) -> Optional[Any]:
    """The outline a path of lines and arcs draws, as a polygon: to compare it with the outline it came from, and to see that it closes."""
    from shapely.geometry import Polygon

    points: List[Tuple[float, float]] = []
    for piece in path:
        if piece[0] == "line":
            points.append((float(piece[1][0]), float(piece[1][1])))
            continue
        start, middle, end = (np.asarray(point, dtype=float) for point in piece[1:])
        d = 2 * (start[0] * (middle[1] - end[1]) + middle[0] * (end[1] - start[1]) + end[0] * (start[1] - middle[1]))
        if abs(d) < 1e-12:
            points.append((float(start[0]), float(start[1])))
            continue
        ux = ((start @ start) * (middle[1] - end[1]) + (middle @ middle) * (end[1] - start[1]) + (end @ end) * (start[1] - middle[1])) / d
        uy = ((start @ start) * (end[0] - middle[0]) + (middle @ middle) * (start[0] - end[0]) + (end @ end) * (middle[0] - start[0])) / d
        radius = float(np.linalg.norm(start - [ux, uy]))
        a0, a1, a2 = (math.atan2(point[1] - uy, point[0] - ux) for point in (start, middle, end))
        sweep = (a2 - a0) % (2 * math.pi)
        if not 0 < (a1 - a0) % (2 * math.pi) < sweep:
            sweep -= 2 * math.pi
        points.extend((float(ux + radius * math.cos(a0 + sweep * step / 12)), float(uy + radius * math.sin(a0 + sweep * step / 12))) for step in range(12))
    return Polygon(points) if len(points) >= 3 else None


# --------------------------------------------------------------------------------------------------------------------- the solid

def rebuilt(vertices: np.ndarray, faces: np.ndarray, tolerance: Optional[float] = None, stretch: Tuple[float, float] = (1.0, 1.0)) -> Dict[str, Any]:
    """
    The solid of a standing mesh (z up, in millimetres), and what it was made of: its levels, its slabs, the round holes found, and
    how many outlines were drawn as sides and fillets, as one smooth curve (a free shape with no straight side), or kept as corners. `tolerance` is how far an outline may be moved to be
    drawn true: by default 0.4% of the part's size, the wobble of a good generated mesh. Every measure it works with is a share of
    the part's own size, so a mesh in any unit is rebuilt the same. `stretch` is how much more the mesh's x and y were scaled than
    one scale for both would have (`sized`): a hole the generator drew round is an oval by that much, and is drawn round again.
    """
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeEdge, BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakePolygon, BRepBuilderAPI_MakeWire
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakePrism
    from OCC.Core.BRepGProp import brepgprop
    from OCC.Core.GC import GC_MakeArcOfCircle
    from OCC.Core.GeomAPI import GeomAPI_Interpolate
    from OCC.Core.gp import gp_Ax2, gp_Circ, gp_Dir, gp_Pnt, gp_Vec
    from OCC.Core.GProp import GProp_GProps
    from OCC.Core.TColgp import TColgp_HArray1OfPnt
    from OCC.Core.ShapeUpgrade import ShapeUpgrade_UnifySameDomain
    from shapely.geometry import Polygon
    from shapely.geometry.polygon import orient

    extent = float(np.ptp(vertices, axis=0).max())
    tolerance = tolerance if tolerance is not None else 0.004 * extent
    # Two sides are the same side within a little less than what an outline may be moved: enough for the same edge met at two levels
    # (their fitted positions differ by a fraction of the wobble), and less than the step between a floor's edge and a thin wall above it.
    outlines = Outlines(0.8 * tolerance)
    levels = levels_of(vertices, faces)
    kinds = {"fillets": 0, "curves": 0, "corners": 0}

    def polygon_wire(ring: Any, low: float) -> Any:
        polygon = BRepBuilderAPI_MakePolygon()
        for point in list(ring.coords)[:-1]:
            polygon.Add(gp_Pnt(float(point[0]), float(point[1]), low))
        polygon.Close()
        return polygon.Wire()

    def curve_wire(ring: Any, low: float) -> Any:
        """One closed smooth curve through the outline's corners; the corners themselves when no such curve can be drawn."""
        corners = list(ring.coords)[:-1]
        points = TColgp_HArray1OfPnt(1, len(corners))
        for i, point in enumerate(corners):
            points.SetValue(i + 1, gp_Pnt(float(point[0]), float(point[1]), low))
        through = GeomAPI_Interpolate(points, True, 1e-6)
        through.Perform()
        if not through.IsDone():
            return polygon_wire(ring, low)
        wire = BRepBuilderAPI_MakeWire(BRepBuilderAPI_MakeEdge(through.Curve()).Edge()).Wire()
        # a curve that swings wide between two corners is not the outline: what it encloses must be what the corners enclose
        face = BRepBuilderAPI_MakeFace(wire, True)
        if not face.IsDone():
            return polygon_wire(ring, low)
        enclosed = GProp_GProps()
        brepgprop.SurfaceProperties(face.Face(), enclosed)
        wanted = Polygon(corners).area
        return wire if wanted > 0 and abs(enclosed.Mass() - wanted) / wanted < 0.08 else polygon_wire(ring, low)

    def prism(shape: Any, low: float, high: float) -> Any:
        def at(point: Any) -> Any:
            return gp_Pnt(float(point[0]), float(point[1]), low)

        if isinstance(shape, tuple) and shape and shape[0] == "curve":
            wire = curve_wire(shape[1], low)
        elif isinstance(shape, tuple):
            cx, cy, radius = shape
            wire = BRepBuilderAPI_MakeWire(BRepBuilderAPI_MakeEdge(gp_Circ(gp_Ax2(gp_Pnt(cx, cy, low), gp_Dir(0, 0, 1)), radius)).Edge()).Wire()
        elif isinstance(shape, list):
            maker = BRepBuilderAPI_MakeWire()
            for piece in shape:
                if piece[0] == "line":
                    maker.Add(BRepBuilderAPI_MakeEdge(at(piece[1]), at(piece[2])).Edge())
                else:
                    maker.Add(BRepBuilderAPI_MakeEdge(GC_MakeArcOfCircle(at(piece[1]), at(piece[2]), at(piece[3])).Value()).Edge())
            wire = maker.Wire()
        else:
            wire = polygon_wire(shape, low)
        return BRepPrimAPI_MakePrism(BRepBuilderAPI_MakeFace(wire, True).Face(), gp_Vec(0, 0, high - low)).Shape()

    by = np.array([float(stretch[0]), float(stretch[1])])
    stretching = bool(np.any(np.abs(by - 1.0) > 1e-9))

    def drawn(ring: Any) -> Any:
        points = np.array(ring.coords)[:-1]
        # In a mesh stretched to the stated width, a hole is round when the generator drew the part's proportions wrong and the hole
        # with them, and an oval when it drew the hole round all the same. The oval is a circle before the stretch: it is put where
        # the stretch puts it, as wide as it was. Whichever reading is the rounder is what the hole is.
        now = circle_fit(points, tolerance)
        before = circle_fit(points / by, tolerance) if stretching else None
        if before and (not now or before[3] < now[3]):
            return outlines.circle(float(before[0] * by[0]), float(before[1] * by[1]), before[2])
        if now:
            return outlines.circle(*now[:3])
        told: Dict[str, Any] = {}
        path = lines_and_fillets(ring, tolerance, outlines, why=told)
        if path:
            kinds["fillets"] += 1
            return path
        simple = ring.simplify(tolerance, preserve_topology=True)
        simple = simple if simple.is_valid and len(simple.coords) >= 4 else ring
        # With few straight sides it is a free curve (the rounded lump a generator makes of what it could not see): one smooth wall.
        # With many it is a shape of sides the corners did not fit: its corners are kept.
        if told.get("straight_share", 0.0) < 0.5 and len(simple.coords) >= 6:
            kinds["curves"] += 1
            return ("curve", simple)
        kinds["corners"] += 1
        return simple

    body: Any = None
    slabs = 0
    holes: List[Dict[str, float]] = []
    leaning = held = 0.0
    for low, high in zip(levels[:-1], levels[1:]):
        if high - low < 2 * tolerance:
            continue
        at_middle = section(vertices, faces, (low + high) / 2, thin=tolerance)
        if high - low > 6 * tolerance and at_middle.area > 0:
            # how much the material changes from low in the slab to high in it: none in a true stack
            areas = [section(vertices, faces, low + share * (high - low)).area for share in (0.2, 0.8)]
            leaning += abs(areas[1] - areas[0]) / at_middle.area * at_middle.area * (high - low)
            held += at_middle.area * (high - low)
        for region in getattr(at_middle, "geoms", [at_middle]):
            # A speck of material smaller than a generated mesh can show (a few of its cells across) is its noise, not a pin.
            if region.is_empty or region.area < (6 * tolerance) ** 2:
                continue
            region = orient(region, 1.0)
            slab = prism(drawn(region.exterior), low, high)
            for inner in region.interiors:
                if Polygon(inner).area < (3 * tolerance) ** 2:
                    continue
                shape = drawn(inner)
                if isinstance(shape, tuple) and shape[0] != "curve":
                    holes.append({"x_mm": round(shape[0], 3), "y_mm": round(shape[1], 3), "diameter_mm": round(2 * shape[2], 3), "from_mm": round(low, 3), "to_mm": round(high, 3)})
                cut = BRepAlgoAPI_Cut(slab, prism(shape, low - 1e-3, high + 1e-3))
                if cut.IsDone():
                    slab = cut.Shape()
            slabs += 1
            if body is None:
                body = slab
            else:
                joined = BRepAlgoAPI_Fuse(body, slab)
                if joined.IsDone():
                    body = joined.Shape()
    if body is None:
        raise NotAStack("the mesh has no material between its levels")
    lean = leaning / held if held > 0 else 0.0
    if lean > MOST_LEAN:
        raise NotAStack(f"the part is not a stack of levels along one axis: between its levels its outline changes by {lean:.0%}")
    unifier = ShapeUpgrade_UnifySameDomain(body, True, True, True)
    unifier.Build()
    return {"solid": unifier.Shape(), "levels_mm": [round(level, 3) for level in levels], "slabs": slabs, "holes": _through(holes), "outlines": kinds, "tolerance_mm": round(tolerance, 3), "lean": round(lean, 4)}


def _through(holes: List[Dict[str, float]]) -> List[Dict[str, float]]:
    """A round hole met in slab after slab is one hole: from its lowest level to its highest."""
    joined: List[Dict[str, float]] = []
    for hole in sorted(holes, key=lambda one: (one["x_mm"], one["y_mm"], one["diameter_mm"], one["from_mm"])):
        last = joined[-1] if joined else None
        if last and (last["x_mm"], last["y_mm"], last["diameter_mm"]) == (hole["x_mm"], hole["y_mm"], hole["diameter_mm"]) and abs(last["to_mm"] - hole["from_mm"]) < 1e-6:
            last["to_mm"] = hole["to_mm"]
        else:
            joined.append(dict(hole))
    return joined


def solid_from_mesh(vertices: np.ndarray, faces: np.ndarray, size_mm: Optional[Sequence[float]] = None) -> Dict[str, Any]:
    """
    A mesh in any frame and of any size, as a solid at the stated size: stood up, sized, and rebuilt (see the top of this file). The
    answer holds the solid, the size it has, its holes and levels, and `kept`: what the solid holds against what the mesh holds.
    NotAStack when the two are too far apart: the part is then not a stack of levels, and nothing is handed back.
    """
    faces = np.asarray(faces, dtype=np.int64)
    turn, flat_share = upright(np.asarray(vertices, dtype=float), faces)
    if flat_share < LEAST_FLAT:
        raise NotAStack(f"the part is not a stack of levels along one axis: only {flat_share:.0%} of its surface is flat across any one direction")
    standing, size, stretch = sized(np.asarray(vertices, dtype=float) @ turn.T, faces, size_mm)
    made = rebuilt(standing, faces, stretch=stretch)
    from shared.solid_measures import measure_solid

    held = mesh_volume(standing, faces)
    volume = float(measure_solid(made["solid"])["volume"])
    kept = volume / held if held > 0 else 0.0
    if not LEAST_KEPT <= kept <= 1 / LEAST_KEPT:
        raise NotAStack(f"the part is not a stack of levels along one axis: rebuilt that way it holds {kept:.0%} of what its mesh holds")
    return {**made, "size_mm": [round(side, 3) for side in size], "volume_mm3": round(volume, 3), "mesh_volume_mm3": round(held, 3), "kept": round(kept, 4), "flat_share": round(flat_share, 4)}
