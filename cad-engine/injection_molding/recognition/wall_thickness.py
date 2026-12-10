"""
Wall thickness at every face: the diameter of the largest ball that fits inside the material and touches the surface at a sample point on the face. A thin zone is where
that is small, a thick section where it is large, and both are located: the thickness belongs to a face.

Why a ball and not just a ray along the inward normal: from the end face of a wall (a rim top) that ray runs the length of the wall and reports its height, not its
thickness. The ball starts as the one the ray gives (centre half way to the first surface it leaves the material through) and shrinks until nothing else touches it
(the shrinking-ball algorithm), so the end of a 2.5 mm wall reads 2.5 mm however tall the wall is.

The nominal wall of the part comes from the antiparallel flat faces (a few of them on a curved cover); this measures every face, curved ones included, from the same mesh
the draft and undercut analyses use. The mesh is a tessellation, so a thickness is good to about the deflection the mesh was cut at (reported as `resolution_mm`); the
rules that read it judge limits far above that.

A ray that leaves through no surface (an open or broken mesh) gives no thickness for that sample, and a face none of whose samples gave one is left out: it is never
given a guessed number.
"""
from __future__ import annotations

from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

from shared import analysis_progress

from .mesh import FaceMesh
from .triangle_grid import TriangleGrid

# The ray starts this far inside the material so it does not meet the triangle it leaves; a hit nearer than the same distance is that triangle's own neighbour edge.
_START_INSIDE_MM = 1e-3
_MIN_HIT_MM = 1e-3
# Most rays to cast for the whole part, and the most (ray x triangle) tests to spend on them: a larger mesh gets fewer samples per face, never a truncated face list.
# A face is judged by several points: one point of a small curved face can sit where the wall reads very differently from the rest of it (a face read 0.36 mm from its
# one largest triangle and 1.9 mm at other points of the same face). The budget is rays x triangles, and a larger mesh gets fewer samples per face, never fewer than _MIN.
_MAX_RAYS = 40000
_WORK_BUDGET = 1.5e9
_MAX_SAMPLES_PER_FACE = 6
_MIN_SAMPLES_PER_FACE = 3
_MAX_SHRINKS = 8
# A mesh of at least this many triangles is searched through a grid (triangle_grid.py): each ray and each ball then tests the triangles near
# it, not every triangle of the part. The measurement is the same either way; below this the grid costs more to build than it saves.
_GRID_MIN_TRIANGLES = 2000
# A ray is followed through the grid in stretches this many cells long, until it has left the material.
_RAY_STRETCH_CELLS = 8.0


def _closest_distance_sq(c: np.ndarray, V0: np.ndarray, E1: np.ndarray, E2: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
    """Closest point on each triangle (V0, V0+E1, V0+E2) to the point c, and the squared distance to it (Ericson, Real-Time Collision Detection 5.1.5)."""
    a = V0
    ap = c[None, :] - a
    d1 = np.einsum("nj,nj->n", E1, ap)
    d2 = np.einsum("nj,nj->n", E2, ap)
    bp = ap - E1
    d3 = np.einsum("nj,nj->n", E1, bp)
    d4 = np.einsum("nj,nj->n", E2, bp)
    cp = ap - E2
    d5 = np.einsum("nj,nj->n", E1, cp)
    d6 = np.einsum("nj,nj->n", E2, cp)
    vc = d1 * d4 - d3 * d2
    vb = d5 * d2 - d1 * d6
    va = d3 * d6 - d5 * d4
    with np.errstate(divide="ignore", invalid="ignore"):
        # barycentric (v, w) of the closest point, by region
        v = np.zeros_like(d1)
        w = np.zeros_like(d1)
        reg_a = (d1 <= 0) & (d2 <= 0)
        reg_b = (d3 >= 0) & (d4 <= d3)
        reg_c = (d6 >= 0) & (d5 <= d6)
        reg_ab = (vc <= 0) & (d1 >= 0) & (d3 <= 0)
        reg_ac = (vb <= 0) & (d2 >= 0) & (d6 <= 0)
        reg_bc = (va <= 0) & ((d4 - d3) >= 0) & ((d5 - d6) >= 0)
        denom = 1.0 / (va + vb + vc)
        v_in, w_in = vb * denom, vc * denom
        v_ab = d1 / (d1 - d3)
        w_ac = d2 / (d2 - d6)
        w_bc = (d4 - d3) / ((d4 - d3) + (d5 - d6))
        v = np.where(reg_ab, v_ab, v)
        w = np.where(reg_ac, w_ac, w)
        v = np.where(reg_bc, 1.0 - w_bc, v)
        w = np.where(reg_bc, w_bc, w)
        interior = ~(reg_a | reg_b | reg_c | reg_ab | reg_ac | reg_bc)
        v = np.where(interior, v_in, v)
        w = np.where(interior, w_in, w)
        v = np.where(reg_b, 1.0, v)
        w = np.where(reg_b, 0.0, w)
        v = np.where(reg_c, 0.0, v)
        w = np.where(reg_c, 1.0, w)
    q = a + E1 * v[:, None] + E2 * w[:, None]
    diff = q - c[None, :]
    return np.einsum("nj,nj->n", diff, diff), q


def _shrink_ball(
    p: np.ndarray, n: np.ndarray, radius: float, V0: np.ndarray, E1: np.ndarray, E2: np.ndarray, tri_min: np.ndarray, tri_max: np.ndarray,
    grid: Optional[TriangleGrid] = None,
) -> float:
    """
    The radius of the largest ball inside the material that touches the surface at p (outward normal n), starting from `radius` (the ball the inward ray gives): while some
    surface point is nearer to the centre than the radius, the ball is moved down the normal until it touches that point too.
    """
    for _ in range(_MAX_SHRINKS):
        c = p - n * radius
        # the triangles whose bounding box the ball's box meets: of the ones the grid names when there is a grid, else of all
        some = grid.near(c - radius, c + radius) if grid is not None else None
        if some is None:
            near = np.nonzero(np.all((tri_min <= c + radius) & (tri_max >= c - radius), axis=1))[0]
        else:
            near = some[np.all((tri_min[some] <= c + radius) & (tri_max[some] >= c - radius), axis=1)]
        if near.size == 0:
            break
        d2, q = _closest_distance_sq(c, V0[near], E1[near], E2[near])
        j = int(np.argmin(d2))
        if d2[j] >= (radius * (1.0 - 1e-3)) ** 2:
            break
        pq = p - q[j]
        denom = 2.0 * float(np.dot(n, pq))
        if denom <= 1e-9:
            break
        shrunk = float(np.dot(pq, pq)) / denom
        if not (0.0 < shrunk < radius):
            break
        radius = shrunk
    return radius


def _area_centroid_on_face(face: FaceMesh, offset: int, V0: np.ndarray, E1: np.ndarray, E2: np.ndarray):
    """The area centroid of a planar face and the triangle it lies in, or None when it lies in no triangle (a ring around a hole has its centroid in the hole)."""
    total = sum(t.area for t in face.triangles)
    if total <= 0:
        return None
    c = np.asarray([sum(t.centroid[k] * t.area for t in face.triangles) / total for k in range(3)])
    for i in range(len(face.triangles)):
        g = offset + i
        a, b, cc = V0[g], V0[g] + E1[g], V0[g] + E2[g]
        v0, v1, v2 = E1[g], E2[g], c - a
        d00, d01, d11, d20, d21 = v0 @ v0, v0 @ v1, v1 @ v1, v2 @ v0, v2 @ v1
        den = d00 * d11 - d01 * d01
        if abs(den) < 1e-18:
            continue
        v = (d11 * d20 - d01 * d21) / den
        w = (d00 * d21 - d01 * d20) / den
        if v >= -1e-9 and w >= -1e-9 and v + w <= 1 + 1e-9:
            return g, (float(c[0]), float(c[1]), float(c[2]))
    return None


def samples_per_face(n_faces: int, n_triangles: int) -> int:
    """
    Points sampled on each face: as many as the ray budget allows (a ray costs about the number of triangles), between _MIN_SAMPLES_PER_FACE and _MAX_SAMPLES_PER_FACE. A planar
    face also gets three edge midpoints per sample, so each sample counts as four rays.
    """
    budget_rays = min(_MAX_RAYS, int(_WORK_BUDGET // max(1, n_triangles)))
    return max(_MIN_SAMPLES_PER_FACE, min(_MAX_SAMPLES_PER_FACE, budget_rays // (4 * max(1, n_faces))))


def _samples(face: FaceMesh, k: int) -> List[int]:
    """Up to k triangles of the face: the largest first, then others spread along the face's triangle order, so a long curved face is not sampled at one end only."""
    n = len(face.triangles)
    if n <= k:
        return list(range(n))
    by_area = sorted(range(n), key=lambda i: -face.triangles[i].area)
    chosen = [by_area[0]]
    stride = max(1, n // k)
    for i in range(0, n, stride):
        if len(chosen) >= k:
            break
        if i not in chosen:
            chosen.append(i)
    return chosen


@analysis_progress.named("Measuring the wall thickness")
def measure_wall_thickness(meshes: Sequence[FaceMesh], resolution_mm: float, indexed: Optional[bool] = None) -> Dict[str, Any]:
    """
    The wall thickness at every face (see the module text). `indexed` says whether the triangles are searched through a grid (True) or every
    triangle is tested for every ray and ball (False); None chooses by the size of the mesh. The result is the same either way.
    """
    tri_face: List[int] = []
    v0: List[Tuple[float, float, float]] = []
    e1: List[Tuple[float, float, float]] = []
    e2: List[Tuple[float, float, float]] = []
    nrm: List[Tuple[float, float, float]] = []
    for f in meshes:
        for t in f.triangles:
            a, b, c = t.vertices
            v0.append(a)
            e1.append((b[0] - a[0], b[1] - a[1], b[2] - a[2]))
            e2.append((c[0] - a[0], c[1] - a[1], c[2] - a[2]))
            nrm.append(t.normal)
            tri_face.append(f.index)
    n_tri = len(v0)
    if n_tri == 0:
        return {"method": "inward ray to the first exit", "resolution_mm": resolution_mm, "rays": 0, "missed": 0, "faces": []}
    V0, E1, E2, N = (np.asarray(x, dtype=np.float64) for x in (v0, e1, e2, nrm))
    corners = np.stack([V0, V0 + E1, V0 + E2])
    tri_min, tri_max = corners.min(axis=0), corners.max(axis=0)

    # Where each ray starts: a sampled triangle's centroid, and on a planar face the face's own area centroid too (when it lies on the face). A narrow strip (the end of a
    # wall) is measured at its middle that way: a ball touching an off-centre point of a strip is smaller than the strip is wide.
    ray_face: List[int] = []
    ray_p: List[Tuple[float, float, float]] = []
    ray_n: List[Tuple[float, float, float]] = []
    ray_tri: List[int] = []
    offsets: Dict[int, int] = {}
    cursor = 0
    for f in meshes:
        offsets[f.index] = cursor
        cursor += len(f.triangles)
    populated = [f for f in meshes if f.triangles]
    per_face = samples_per_face(len(populated), n_tri)
    for f in populated:
        for i in _samples(f, per_face):
            g = offsets[f.index] + i
            ray_face.append(f.index)
            ray_p.append(tuple(V0[g] + (E1[g] + E2[g]) / 3.0))  # type: ignore[arg-type]
            ray_n.append(tuple(N[g]))  # type: ignore[arg-type]
            ray_tri.append(g)
        if f.surface == "plane":
            # The midpoints of a sampled triangle's edges as well: a strip (the end of a wall, a ring) is cut into triangles by diagonals, and a diagonal's midpoint is on the
            # strip's centre line, where a ball touching the face is as large as the wall is thick. A midpoint on the face's boundary reads smaller and loses to it.
            for i in _samples(f, per_face):
                g = offsets[f.index] + i
                for mid in (V0[g] + E1[g] / 2.0, V0[g] + E2[g] / 2.0, V0[g] + (E1[g] + E2[g]) / 2.0):
                    ray_face.append(f.index)
                    ray_p.append((float(mid[0]), float(mid[1]), float(mid[2])))
                    ray_n.append((float(N[g][0]), float(N[g][1]), float(N[g][2])))
                    ray_tri.append(g)
            hit = _area_centroid_on_face(f, offsets[f.index], V0, E1, E2)
            if hit is not None:
                g, point = hit
                ray_face.append(f.index)
                ray_p.append(point)
                ray_n.append(tuple(N[g]))  # type: ignore[arg-type]
                ray_tri.append(g)
    P = np.asarray(ray_p, dtype=np.float64)
    PN = np.asarray(ray_n, dtype=np.float64)
    rays = list(zip(ray_face, ray_tri))

    grid = TriangleGrid(tri_min, tri_max) if (n_tri >= _GRID_MIN_TRIANGLES if indexed is None else indexed) else None
    box_lo, box_hi = tri_min.min(axis=0), tri_max.max(axis=0)
    # a hit is looked for this far around a stretch of the ray: far more than rounding can move a hit point, far less than a triangle
    pad = max(1e-6, 1e-9 * float(np.linalg.norm(box_hi - box_lo)))

    def exit_among(o: np.ndarray, d: np.ndarray, own: int, some: Optional[np.ndarray]) -> float:
        """Distance from o along d to the nearest surface the ray leaves the material through, of the triangles `some` (all of them when None); inf when there is none."""
        lo, hi = (tri_min, tri_max) if some is None else (tri_min[some], tri_max[some])
        # the triangles whose bounding box the ray passes through (slab test), then the exact ray-triangle test on those only
        with np.errstate(divide="ignore", invalid="ignore"):
            inv_d = np.where(np.abs(d) > 1e-12, 1.0 / np.where(np.abs(d) > 1e-12, d, 1.0), np.inf)
            t1 = (lo - o) * inv_d
            t2 = (hi - o) * inv_d
        parallel = np.abs(d) <= 1e-12
        inside_slab = (o >= lo - 1e-9) & (o <= hi + 1e-9)
        t_near = np.where(parallel, -np.inf, np.minimum(t1, t2)).max(axis=1)
        t_far = np.where(parallel, np.inf, np.maximum(t1, t2)).min(axis=1)
        passed = (t_far >= np.maximum(t_near, 0.0)) & np.all(np.where(parallel, inside_slab, True), axis=1)
        cand = np.nonzero(passed)[0] if some is None else some[passed]
        if not cand.size:
            return float("inf")
        e1, e2, v0c = E1[cand], E2[cand], V0[cand]
        pvec = np.cross(d, e2)
        det = np.einsum("nj,nj->n", e1, pvec)
        ok = np.abs(det) > 1e-12
        invdet = np.where(ok, 1.0 / np.where(ok, det, 1.0), 0.0)
        svec = o - v0c
        u = np.einsum("nj,nj->n", svec, pvec) * invdet
        qvec = np.cross(svec, e1)
        v = (qvec @ d) * invdet
        t = np.einsum("nj,nj->n", e2, qvec) * invdet
        # a surface the ray leaves the material through faces along the ray; the triangle it started on is not a hit
        hit = ok & (u >= 0) & (v >= 0) & (u + v <= 1) & (t > _MIN_HIT_MM) & ((N[cand] @ d) > 0) & (cand != own)
        return float(t[hit].min()) if hit.any() else float("inf")

    def first_exit(p: np.ndarray, d: np.ndarray, own: int) -> float:
        """The thickness the inward ray from the surface point p gives: the distance to the first surface it leaves the material through; inf when it leaves through none."""
        o = p + d * _START_INSIDE_MM
        if grid is None:
            return exit_among(o, d, own, None) + _START_INSIDE_MM
        # Followed through the grid a stretch at a time. A hit at distance t lies on its triangle, so that triangle's bounding box meets the
        # stretch t falls in: once the nearest hit found lies within the stretches already searched, no nearer one is left to find.
        with np.errstate(divide="ignore", invalid="ignore"):
            leaves = np.where(d > 1e-12, (box_hi - o) / d, np.where(d < -1e-12, (box_lo - o) / d, np.inf))
        end = float(leaves.min()) + pad                      # where the ray leaves the part's bounding box: nothing lies beyond
        stretch = _RAY_STRETCH_CELLS * grid.cell
        best = float("inf")
        reached = 0.0
        while True:
            a, b = o + d * reached, o + d * (reached + stretch)
            some = grid.near(np.minimum(a, b) - pad, np.maximum(a, b) + pad)
            if some is None:
                return exit_among(o, d, own, None) + _START_INSIDE_MM
            if some.size:
                best = min(best, exit_among(o, d, own, some))
            reached += stretch
            if best <= reached or reached >= end:
                return best + _START_INSIDE_MM

    best_min: Dict[int, float] = {}
    best_max: Dict[int, float] = {}
    count: Dict[int, int] = {}
    missed = 0
    for k, (face_id, own) in enumerate(rays):
        analysis_progress.share(k, len(rays))
        th = first_exit(P[k], -PN[k], own)
        if not np.isfinite(th):
            missed += 1
            continue
        th = 2.0 * _shrink_ball(P[k], PN[k], th / 2.0, V0, E1, E2, tri_min, tri_max, grid)
        best_min[face_id] = min(best_min.get(face_id, float("inf")), th)
        best_max[face_id] = max(best_max.get(face_id, 0.0), th)
        count[face_id] = count.get(face_id, 0) + 1
    faces = [{"face_id": fid, "thickness_mm": round(best_max[fid], 3), "min_mm": round(best_min[fid], 3), "samples": count[fid]} for fid in sorted(best_min)]
    return {"method": "inward ray to the first exit", "resolution_mm": round(resolution_mm, 3), "rays": len(rays), "missed": missed, "faces": faces}
