"""
An STL file as a triangle mesh with its topology: which triangle is across each edge, which triangles form one closed skin.

An STL file is a list of triangles and nothing else: no units, no faces, no shared corners (each triangle repeats its own three
points). So the corners are joined here (points written with the same coordinates are one corner), and the mesh is then checked for
what a solid needs: every edge shared by exactly two triangles, and the triangles facing one way. A mesh that does not close has no
volume and is refused by the caller, with what was found.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

import numpy as np

#: A binary STL: an 80 byte header, the triangle count, then 50 bytes a triangle (a normal, three points, two unused bytes).
_HEADER_BYTES = 84
_TRIANGLE_BYTES = 50
_BINARY_TRIANGLE = np.dtype([("normal", "<f4", 3), ("points", "<f4", (3, 3)), ("unused", "<u2")])
#: A ring of open edges is a slit between two faces, to be closed, when it is no wider than this share of its length.
SLIT_WIDTH = 0.15
_ASCII_VERTEX = re.compile(rb"vertex\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)")


class NotAMesh(Exception):
    """The bytes are not an STL file that can be read. The message is written for the person whose file it is."""


def looks_like_stl(data: bytes) -> bool:
    """Whether the bytes open as an STL file: the binary form by its exact length, the text form by its first facet."""
    if len(data) >= _HEADER_BYTES:
        count = int.from_bytes(data[80:84], "little")
        if count > 0 and len(data) == _HEADER_BYTES + count * _TRIANGLE_BYTES:
            return True
    head = data[:2048].lstrip().lower()
    return head.startswith(b"solid") and b"facet" in data[:65536].lower()


def read_points(data: bytes) -> np.ndarray:
    """The triangles of an STL file as an (n, 3, 3) array of points, in the file's own units. The stored normals are not read:
    a triangle's normal is the one its points give."""
    if len(data) >= _HEADER_BYTES:
        count = int.from_bytes(data[80:84], "little")
        # The length decides, not the first word: binary files often begin with "solid" too.
        if count > 0 and len(data) == _HEADER_BYTES + count * _TRIANGLE_BYTES:
            return np.frombuffer(data, dtype=_BINARY_TRIANGLE, count=count, offset=_HEADER_BYTES)["points"].astype(np.float64)
    if not data[:2048].lstrip().lower().startswith(b"solid"):
        raise NotAMesh("The file is not an STL file.")
    found = _ASCII_VERTEX.findall(data)
    if not found or len(found) % 3:
        raise NotAMesh("The STL file's text holds no complete triangles.")
    try:
        return np.array(found, dtype=np.float64).reshape(-1, 3, 3)
    except ValueError:
        raise NotAMesh("The STL file's text holds a coordinate that is not a number.") from None


@dataclass
class Mesh:
    """A joined triangle mesh. `across[t, k]` is the triangle on the other side of triangle t's edge k (from corner k to corner
    k + 1), or -1 where the edge is not shared by exactly two triangles."""
    points: np.ndarray                 # (v, 3) float64
    triangles: np.ndarray              # (t, 3) int64, counter-clockwise seen from outside
    across: np.ndarray                 # (t, 3) int64
    mate: np.ndarray                   # (t, 3) int64: which edge of that triangle it is (-1 with across)
    normals: np.ndarray                # (t, 3) unit
    areas: np.ndarray                  # (t,)
    open_edges: int = 0                # edges with one triangle
    crowded_edges: int = 0             # edges with more than two
    flipped: int = 0                   # triangles turned to face the way their skin does
    dropped: int = 0                   # triangles with no area, or written twice
    stitched: float = 0.0              # how far apart the corners joined to close gaps were, at most (0: none were)
    filled: int = 0                    # triangles of no width added where an edge of one face met two edges of the next
    loose: np.ndarray = field(default_factory=lambda: np.empty(0, dtype=np.int64))   # the corners on edges with one triangle
    loose_edges: np.ndarray = field(default_factory=lambda: np.empty((0, 2), dtype=np.int64))   # those edges, as their triangle runs along them
    precision: float = 0.0             # the step between two numbers the file can tell apart, at the size of its coordinates
    skins: list[np.ndarray] = field(default_factory=list)   # triangle indices of each connected closed skin
    skin_volumes: list[float] = field(default_factory=list)  # signed: negative for a skin facing inwards (a cavity)

    @property
    def closed(self) -> bool:
        return self.open_edges == 0 and self.crowded_edges == 0

    @property
    def size(self) -> float:
        """The diagonal of the box around the mesh."""
        return float(np.linalg.norm(self.points.max(axis=0) - self.points.min(axis=0))) if len(self.points) else 0.0


def _joined(points: np.ndarray, grid: float = 0.0) -> tuple[np.ndarray, np.ndarray]:
    """Corners and the triangles as indices into them: points written with exactly the same coordinates are one corner (what a
    CAD system writes for the corners two triangles of one face share)."""
    flat = points.reshape(-1, 3)
    _, first, inverse = np.unique(flat, axis=0, return_index=True, return_inverse=True)
    return flat[first], inverse.reshape(-1, 3).astype(np.int64)


def _topology(corners: np.ndarray, triangles: np.ndarray, keep_flat: bool = False) -> Mesh:
    # Triangles with two corners the same have no area; a triangle written twice would make its edges three-sided.
    a, b, c = triangles[:, 0], triangles[:, 1], triangles[:, 2]
    keep = (a != b) & (b != c) & (a != c)
    triangles = triangles[keep]
    ordered = np.sort(triangles, axis=1)
    _, first = np.unique(ordered, axis=0, return_index=True)
    first.sort()
    dropped = int((~keep).sum()) + (len(triangles) - len(first))
    triangles = triangles[first]

    count = len(triangles)
    mesh = Mesh(points=corners, triangles=triangles, across=np.empty((0, 3), dtype=np.int64), mate=np.empty((0, 3), dtype=np.int64),
                normals=np.zeros((count, 3)), areas=np.zeros(count), dropped=dropped)
    same_direction = _pair(mesh)
    if mesh.closed:
        if _face_one_way(mesh, same_direction):
            _pair(mesh)   # turned triangles number their edges the other way round
    _measure(mesh)
    return mesh


def _pair(mesh: Mesh) -> np.ndarray:
    """Finds the triangle across each edge. Returns, per edge, whether the two triangles run along it in the same direction (they
    then face opposite ways)."""
    triangles, count = mesh.triangles, len(mesh.triangles)
    tails = triangles.reshape(-1)                       # half-edge h = 3 t + k runs from corner k ...
    heads = np.roll(triangles, -1, axis=1).reshape(-1)  # ... to corner k + 1
    low, high = np.minimum(tails, heads), np.maximum(tails, heads)
    key = low * (len(mesh.points) + 1) + high
    order = np.argsort(key, kind="stable")
    sorted_key = key[order]
    starts = np.flatnonzero(np.r_[True, sorted_key[1:] != sorted_key[:-1]])
    sizes = np.diff(np.r_[starts, len(sorted_key)])
    across = np.full(count * 3, -1, dtype=np.int64)
    mate = np.full(count * 3, -1, dtype=np.int64)
    pairs = starts[sizes == 2]
    first_half, second_half = order[pairs], order[pairs + 1]
    across[first_half], across[second_half] = second_half // 3, first_half // 3
    mate[first_half], mate[second_half] = second_half % 3, first_half % 3
    mesh.across, mesh.mate = across.reshape(count, 3), mate.reshape(count, 3)
    mesh.open_edges, mesh.crowded_edges = int((sizes == 1).sum()), int((sizes > 2).sum())
    alone = order[starts[sizes == 1]]
    mesh.loose = np.unique(np.r_[tails[alone], heads[alone]])
    mesh.loose_edges = np.column_stack([tails[alone], heads[alone]])
    same = np.zeros(count * 3, dtype=bool)
    clash = tails[first_half] == tails[second_half]
    same[first_half[clash]] = True
    same[second_half[clash]] = True
    return same.reshape(count, 3)


def _face_one_way(mesh: Mesh, same_direction: np.ndarray) -> bool:
    """Each closed skin's triangles turned to run the same way round, and outwards. Two triangles agree when they run along their
    shared edge in opposite directions. Returns whether any triangle was turned."""
    count = len(mesh.triangles)
    agree = ~same_direction
    skin = np.full(count, -1, dtype=np.int64)
    flip = np.zeros(count, dtype=bool)
    skins: list[np.ndarray] = []
    for seed in range(count):
        if skin[seed] >= 0:
            continue
        index = len(skins)
        skin[seed] = index
        members = [seed]
        stack = [seed]
        while stack:
            t = stack.pop()
            for k in range(3):
                other = mesh.across[t, k]
                if skin[other] >= 0:
                    continue
                skin[other] = index
                flip[other] = flip[t] if agree[t, k] else not flip[t]
                members.append(other)
                stack.append(other)
        skins.append(np.array(members, dtype=np.int64))
    turned = bool(flip.any())
    if turned:
        mesh.triangles[flip] = mesh.triangles[flip][:, ::-1]
        mesh.flipped = int(flip.sum())
    # A skin facing inwards has a negative volume. The largest skin is the part's outside: when it faces inwards, the whole file does.
    volumes = [_signed_volume(mesh.points, mesh.triangles[members]) for members in skins]
    largest = int(np.argmax(np.abs(volumes))) if volumes else 0
    if volumes and volumes[largest] < 0.0:
        mesh.triangles[:] = mesh.triangles[:, ::-1]
        mesh.flipped = count - mesh.flipped
        volumes = [-v for v in volumes]
        turned = True
    mesh.skins, mesh.skin_volumes = skins, [float(v) for v in volumes]
    return turned


def _signed_volume(points: np.ndarray, triangles: np.ndarray) -> float:
    a, b, c = points[triangles[:, 0]], points[triangles[:, 1]], points[triangles[:, 2]]
    return float(np.einsum("ij,ij->i", a, np.cross(b, c)).sum() / 6.0)


def _measure(mesh: Mesh) -> None:
    a, b, c = (mesh.points[mesh.triangles[:, k]] for k in range(3))
    cross = np.cross(b - a, c - a)
    length = np.linalg.norm(cross, axis=1)
    mesh.areas = length / 2.0
    mesh.normals = cross / np.where(length > 0.0, length, 1.0)[:, None]


def _precision(data: bytes, points: np.ndarray) -> float:
    """The step between two neighbouring numbers the file can hold, at the size of its largest coordinate: a binary file stores
    24 significant bits, a text file as many decimals as it was written with."""
    largest = float(np.abs(points).max()) or 1.0
    stored = largest * 2.0 ** -23
    if len(data) >= _HEADER_BYTES and len(data) == _HEADER_BYTES + int.from_bytes(data[80:84], "little") * _TRIANGLE_BYTES:
        return stored
    step = 0.0
    for match in _ASCII_VERTEX.finditer(data[:400_000]):
        for token in match.groups():
            mantissa, _, exponent = token.lower().partition(b"e")
            decimals = len(mantissa.partition(b".")[2])
            step = max(step, 10.0 ** (int(exponent or 0) - decimals))
    return max(stored, step)


def _stitched(mesh: Mesh, reach: float) -> Mesh | None:
    """
    The mesh with the corners along its open edges joined where two of them lie within `reach` of each other; None when that
    joins nothing. Only those corners are touched: a gap between two faces has open edges on both its sides, a few thousandths
    of a millimetre apart, while everywhere else corners that close together are real (the triangles of a small fillet).
    """
    loose = mesh.loose
    if len(loose) < 2:
        return None
    where = mesh.points[loose]
    order = np.argsort(where[:, 0])
    where, loose = where[order], loose[order]
    join = np.arange(len(mesh.points))

    def root(i: int) -> int:
        while join[i] != i:
            join[i] = join[join[i]]
            i = join[i]
        return i

    joined = False
    upto = np.searchsorted(where[:, 0], where[:, 0] + reach, side="right")
    for i in range(len(loose)):
        if upto[i] - i < 2:
            continue
        near = np.flatnonzero(np.linalg.norm(where[i + 1:upto[i]] - where[i], axis=1) <= reach)
        for j in near:
            a, b = root(int(loose[i])), root(int(loose[i + 1 + j]))
            if a != b:
                join[max(a, b)] = min(a, b)
                joined = True
    if not joined:
        return None
    roots = np.array([root(i) for i in range(len(join))])
    kept, renumbered = np.unique(roots, return_inverse=True)
    return _topology(mesh.points[kept], renumbered[mesh.triangles])


def _filled(mesh: Mesh, reach: float) -> Mesh | None:
    """
    The mesh with its slits closed; None when it has none. Where one face's edge runs from A to C and its neighbour's runs from
    A to B and from B to C (each face cut into triangles by itself, one of them placing a corner the other did not), the mesh
    has a slit with three open edges round it: no wider than the chord's height when the edge is an arc, of no width when it
    is straight. It is closed by the triangle A, B, C. Three open edges in a ring are always such a missing triangle; a longer
    ring (up to twelve edges) is closed only when it is as narrow as a slit is (SLIT_WIDTH). A ring of open edges that
    encloses an area is a hole in the part's skin, and stays one.
    """
    following: dict[int, list[int]] = {}
    for tail, head in mesh.loose_edges:
        following.setdefault(int(head), []).append(int(tail))   # the closing triangles run the other way along each open edge
    added = []
    used: set[tuple[int, int]] = set()
    # Three open edges in a ring, wherever they are (two such slits can share a corner).
    for a, nexts in following.items():
        for b in nexts:
            for c in following.get(b, ()):
                if a in following.get(c, ()) and a < b and a < c and not {(a, b), (b, c), (c, a)} & used:
                    added.append((a, b, c))
                    used.update({(a, b), (b, c), (c, a)})
    # Longer rings, where no corner is shared: closed when they are slits (one face's single edge along an arc against its
    # neighbour's several: as long as the arc's chord and no wider than its height).
    done: set[int] = set()
    for start in list(following):
        if start in done or len(following[start]) != 1:
            continue
        ring = [start]
        while True:
            after = following.get(ring[-1], [])
            if len(after) != 1 or len(ring) > 12 or (ring[-1], after[0]) in used:
                ring = []
                break
            if after[0] == start:
                break
            ring.append(after[0])
        if len(ring) < 4:
            continue
        done.update(ring)
        where = mesh.points[ring]
        spans = np.linalg.norm(where[:, None, :] - where[None, :, :], axis=2)
        i, j = np.unravel_index(int(np.argmax(spans)), spans.shape)
        along = (where[j] - where[i]) / max(float(spans[i, j]), 1.0e-300)
        if float(np.linalg.norm(np.cross(where - where[i], along), axis=1).max()) > max(reach, SLIT_WIDTH * float(spans[i, j])):
            continue
        added += [(ring[0], ring[k], ring[k + 1]) for k in range(1, len(ring) - 1)]
    if not added:
        return None
    closed = _topology(mesh.points, np.vstack([mesh.triangles, np.array(added, dtype=np.int64)]), keep_flat=True)
    closed.filled = mesh.filled + len(added)
    return closed


def read_mesh(data: bytes, scale: float = 1.0) -> Mesh:
    """
    The STL file as a joined mesh, its numbers multiplied by `scale` (an STL file carries no unit: the caller says what one of
    its numbers is in millimetres). Corners are joined where they are written with exactly the same coordinates. When that
    leaves edges open (a file whose faces were cut into triangles one by one, each rounding its own rim), the corners along the
    open edges are joined across gaps that grow up to a ten-thousandth of the part's size. The first joining that closes the
    mesh is kept, otherwise the exact one, with its open edges counted.
    """
    points = read_points(data)
    if len(points) == 0:
        raise NotAMesh("The STL file holds no triangles.")
    if not np.isfinite(points).all():
        raise NotAMesh("The STL file holds a coordinate that is not a number.")
    precision = _precision(data, points) * scale
    points = points * scale
    chosen = _topology(*_joined(points))
    if not chosen.closed and not chosen.crowded_edges:
        extent = float(np.linalg.norm(points.reshape(-1, 3).max(axis=0) - points.reshape(-1, 3).min(axis=0)))
        mended = _filled(chosen, precision * 16.0) or chosen
        for share in (0.0, 1.0e-7, 1.0e-6, 1.0e-5, 1.0e-4):
            if mended.closed:
                break
            reach = extent * share
            stitched = _stitched(mended, reach) if share else None
            if stitched is not None:
                stitched.filled, stitched.stitched = mended.filled, reach
                mended = _filled(stitched, max(reach, precision * 16.0)) or stitched
                mended.stitched = reach
        if mended.closed:
            chosen, precision = mended, max(precision, mended.stitched / 16.0)
    chosen.precision = precision
    return chosen
