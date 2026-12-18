from typing import Any, Dict, Optional, Tuple

import numpy as np

from injection_molding.recognition.mesh import FaceMesh, Triangle, tessellate_faces
from injection_molding.recognition.pull_direction import GRID as PULL_GRID, choose_pull_direction
from injection_molding.recognition.wall_thickness import measure_wall_thickness
from shared.solid_measures import measure_solid

from .fill_mesh import FillMesh, check, check_time, components

MEASURE_ALL = 8000
RAY_WORK = MEASURE_ALL ** 2
RAY_WORK_MAX = 6 * RAY_WORK
SURFACE_LIMIT = 40000
REFINE_EXTRA = 6000
MAX_FILL_TRIANGLES = 6000
MEASURE_PER_DIAGONAL = 20
EDGE_PER_WALL = 2.0
MIN_EDGE_SHARE = 1 / 3
WALL_FACE_SHARE = 0.5
THIN_WALL_SHARE = 0.5
COVERED_SHARE = 0.9
_PARTNER_TOL = 0.1
MIN_WALL_SHARE = 0.1
PULL_WORK = 1_500_000
UNDRAFTED_DEG = 0.3
_SMOOTH = 0.98
_SLIDE_PASSES = 30


def _welded(corners: np.ndarray, face_of: np.ndarray, grid: float, centre: np.ndarray) -> FillMesh:
    _, first, ids = np.unique(np.round(corners.reshape(-1, 3) / grid).astype(np.int64), axis=0, return_index=True, return_inverse=True)
    tri = ids.reshape(-1, 3)
    real = (tri[:, 0] != tri[:, 1]) & (tri[:, 1] != tri[:, 2]) & (tri[:, 2] != tri[:, 0])
    return FillMesh(corners.reshape(-1, 3)[first], tri[real], np.zeros(int(real.sum())), face_of[real], centre)


def _rays_for(face: np.ndarray, area: np.ndarray) -> np.ndarray:
    n = len(area)
    faces = int(len(np.unique(face)))
    rays = max(faces, min(n, RAY_WORK // max(n, 1)))
    if rays * n > RAY_WORK_MAX:
        raise ValueError(f"This part is too detailed to mesh for a fill simulation yet: {n} surface triangles on {faces} faces.")
    if rays >= n:
        return np.ones(n, bool)
    chosen = np.zeros(n, bool)
    order = np.lexsort((-area, face))
    chosen[order[np.concatenate([[True], face[order][1:] != face[order][:-1]])]] = True
    rest = np.flatnonzero(~chosen)
    chosen[rest[np.argsort(-area[rest])[:max(0, rays - int(chosen.sum()))]]] = True
    return chosen


def _triangle_thickness(corners: np.ndarray, normal: np.ndarray, area: np.ndarray, deflection: float, chosen: np.ndarray) -> np.ndarray:
    as_tuple = lambda p: (float(p[0]), float(p[1]), float(p[2]))
    triangle = lambda k: Triangle(as_tuple(corners[k].mean(axis=0)), as_tuple(normal[k]), float(area[k]), tuple(as_tuple(p) for p in corners[k]))
    own = np.flatnonzero(chosen)
    meshes = [FaceMesh(index=i, surface="other", area=float(area[k]), triangles=[triangle(k)]) for i, k in enumerate(own)]
    others = np.flatnonzero(~chosen)
    if len(others):
        meshes.append(FaceMesh(index=len(own), surface="other", area=float(area[others].sum()), triangles=[triangle(k) for k in others]))
    out = np.full(len(corners), np.nan)
    for f in measure_wall_thickness(meshes, deflection)["faces"]:
        if f["face_id"] < len(own):
            out[own[f["face_id"]]] = f["thickness_mm"]
    return out


def _partners(v: np.ndarray, n: np.ndarray, t: np.ndarray, tol: np.ndarray, deadline: Optional[float] = None) -> Tuple[np.ndarray, np.ndarray]:
    centroid = v.mean(axis=1)
    lo, hi = v.min(axis=1), v.max(axis=1)
    e1, e2 = v[:, 1] - v[:, 0], v[:, 2] - v[:, 0]
    d00, d01, d11 = (e1 * e1).sum(1), (e1 * e2).sum(1), (e2 * e2).sum(1)
    inv = 1.0 / np.maximum(d00 * d11 - d01 * d01, 1e-18)
    partner, gap = np.full(len(v), -1), np.full(len(v), np.nan)
    for count, i in enumerate(np.flatnonzero(np.isfinite(t))):
        if count % 256 == 0:
            check_time(deadline, "pairing the two sides of each wall")
        q = centroid[i] - n[i] * t[i]
        cand = np.flatnonzero(np.all((lo - tol[i] <= q) & (hi + tol[i] >= q), axis=1) & ((n @ n[i]) < -0.8) & (np.abs(((q - v[:, 0]) * n).sum(1)) <= tol[i]))
        if not cand.size:
            continue
        w = q - v[cand, 0]
        a, b = (w * e1[cand]).sum(1), (w * e2[cand]).sum(1)
        s = (d11[cand] * a - d01[cand] * b) * inv[cand]
        u = (d00[cand] * b - d01[cand] * a) * inv[cand]
        slack = tol[i] / np.sqrt(np.maximum(d00[cand], 1e-18))
        inside = (s >= -slack) & (u >= -slack) & (s + u <= 1 + slack)
        if inside.any():
            partner[i] = cand[inside][0]
            gap[i] = abs(float((centroid[i] - v[partner[i], 0]) @ n[partner[i]]))
    return partner, gap


def _wall_faces(face: np.ndarray, area: np.ndarray, outward: np.ndarray, partner: np.ndarray, measured: np.ndarray) -> np.ndarray:
    n_faces = int(face.max()) + 1
    paired = partner >= 0
    total = np.bincount(face[measured], area[measured], n_faces)
    facing = np.bincount(face[paired], area[paired], n_faces)
    offset = np.bincount(face[paired], (area * outward)[paired], n_faces) / np.maximum(facing, 1e-300)
    across = np.zeros((n_faces, n_faces))
    np.add.at(across, (face[paired], face[partner[paired]]), area[paired])
    opposite = across.argmax(axis=1)
    wall = facing >= WALL_FACE_SHARE * np.maximum(total, 1e-300)
    ids = np.arange(n_faces)
    outer = (offset > offset[opposite]) | ((offset == offset[opposite]) & (ids < opposite))
    keep_face = wall & (opposite != ids) & (outer | ~wall[opposite])
    return keep_face[face]


def _spread_thickness(tri: np.ndarray, thickness: np.ndarray, known: np.ndarray) -> np.ndarray:
    thickness = np.where(known, thickness, np.nan)
    pair = np.sort(np.stack([tri, tri[:, [1, 2, 0]]], axis=2), axis=2).reshape(-1, 2)
    order = np.lexsort((pair[:, 1], pair[:, 0]))
    twin = np.flatnonzero((pair[order][1:] == pair[order][:-1]).all(axis=1))
    a, b = order[twin] // 3, order[twin + 1] // 3
    left, right = np.concatenate([a, b]), np.concatenate([b, a])
    for _ in range(len(tri)):
        missing = np.isnan(thickness)
        give = ~missing[left] & missing[right]
        if not give.any():
            break
        total = np.bincount(right[give], thickness[left[give]], len(tri))
        count = np.bincount(right[give], minlength=len(tri))
        thickness = np.where(missing & (count > 0), total / np.maximum(count, 1), thickness)
    return thickness


def _to_mid_surface(nodes: np.ndarray, tri: np.ndarray, n: np.ndarray, t: np.ndarray) -> np.ndarray:
    k = len(nodes)
    count = np.maximum(np.bincount(tri.ravel(), minlength=k), 1)
    outer = np.einsum("mi,mj->mij", n, n).reshape(-1, 9)
    a = np.stack([np.bincount(tri.ravel(), np.repeat(outer[:, c], 3), k) for c in range(9)], axis=1).reshape(k, 3, 3)
    b = np.stack([np.bincount(tri.ravel(), np.repeat(-n[:, c] * t / 2, 3), k) for c in range(3)], axis=1)
    half = np.bincount(tri.ravel(), np.repeat(t, 3), k) / count / 2
    mitre = np.einsum("kij,kj->ki", np.linalg.pinv(a, rcond=1e-2, hermitian=True), b)
    length = np.linalg.norm(mitre, axis=1)
    mitre *= np.minimum(1.0, 2 * half / np.maximum(length, 1e-12))[:, None]

    mean_normal = np.stack([np.bincount(tri.ravel(), np.repeat(n[:, c], 3), k) for c in range(3)], axis=1) / count[:, None]
    crease = np.linalg.norm(mean_normal, axis=1) < _SMOOTH
    unit = mean_normal / np.maximum(np.linalg.norm(mean_normal, axis=1, keepdims=True), 1e-12)
    straight = -half[:, None] * unit
    pair = np.unique(np.sort(np.stack([tri, tri[:, [1, 2, 0]]], axis=2), axis=2).reshape(-1, 2), axis=0)
    i, j = np.concatenate([pair[:, 0], pair[:, 1]]), np.concatenate([pair[:, 1], pair[:, 0]])
    degree = np.maximum(np.bincount(i, minlength=k), 1)[:, None]
    shift = np.where(crease[:, None], mitre, straight)
    for _ in range(_SLIDE_PASSES):
        around = np.stack([np.bincount(i, shift[j, c], k) for c in range(3)], axis=1) / degree
        sideways = around - (around * unit).sum(axis=1, keepdims=True) * unit
        shift = np.where(crease[:, None], mitre, straight + sideways)
    return nodes + shift


def _opening_direction(corners: np.ndarray, faces: Any) -> Optional[list]:
    if not len(corners):
        return None
    longest = np.linalg.norm(corners - np.roll(corners, 1, axis=1), axis=2).max(axis=1)
    size = np.sort(np.ptp(corners.reshape(-1, 3), axis=0))
    steps = np.ceil(longest * PULL_GRID / max(float(size[1]), 1e-9))
    if ((steps + 1) * (steps + 2) / 2).sum() > PULL_WORK:
        return None
    return [round(float(c), 5) for c in choose_pull_direction(faces, UNDRAFTED_DEG).vector]


def _surface(shape: Any, deflection: float):
    from OCC.Core.BRepTools import breptools  # type: ignore

    for _ in range(3):
        faces = tessellate_faces(shape, linear_deflection=deflection)
        count = sum(len(f.triangles) for f in faces)
        if count <= SURFACE_LIMIT:
            corners = np.array([t.vertices for f in faces for t in f.triangles], float).reshape(-1, 3, 3)
            return corners, np.array([f.index for f in faces for _ in f.triangles], int), deflection, faces
        breptools.Clean(shape)
        deflection *= 3
    raise ValueError(f"This part is too detailed to mesh for a fill simulation yet: {count} surface triangles even at a deflection of {deflection / 3:g} mm.")


def extract_fill_mesh(shape: Any, deflection_mm: Optional[float] = None, target_edge_mm: Optional[float] = None,
                      deadline: Optional[float] = None) -> Tuple[FillMesh, Dict[str, Any]]:
    solid = measure_solid(shape)
    diagonal = solid["bounding_box"]["diagonal"]
    corners, face_of, deflection, faces = _surface(shape, deflection_mm or max(0.1, diagonal * 0.001))
    empty = FillMesh(np.zeros((0, 3)), np.zeros((0, 3), int), np.zeros(0), np.zeros(0, int))
    report: Dict[str, Any] = {
        "deflection_mm": round(deflection, 4), "triangles_total": len(corners), "triangles_surface": 0, "triangles_measured": 0, "triangles_kept": 0,
        "triangles_in_mesh": 0,
        "triangles_unmeasured": 0, "detached_pieces": 0, "detached_volume_pct": 0.0, "longest_edge_mm": 0.0, "target_edge_mm": 0.0,
        "resolution_limited": False, "cad_volume_mm3": round(solid["volume"], 2), "mesh_volume_mm3": 0.0, "volume_ratio": None,
        "pull_direction": _opening_direction(corners, faces),
    }
    if not len(corners):
        return empty, {**report, "issues": [i.as_dict() for i in check(empty)]}

    centre = (corners.reshape(-1, 3).min(axis=0) + corners.reshape(-1, 3).max(axis=0)) / 2
    surface = _welded(corners, face_of, max(deflection * 1e-3, 1e-6), centre)
    surface = surface.refined(diagonal / MEASURE_PER_DIAGONAL, max(MEASURE_ALL, len(surface.triangles) + REFINE_EXTRA))
    v = surface.corners()
    cross = np.cross(v[:, 1] - v[:, 0], v[:, 2] - v[:, 0])
    area = np.linalg.norm(cross, axis=1) / 2
    normal = cross / np.maximum(2 * area, 1e-300)[:, None]
    check_time(deadline, "reading the part")
    measured = _rays_for(surface.face_id, area)
    thickness = _triangle_thickness(v, normal, area, deflection, measured)
    partner, gap = _partners(v, normal, thickness, _PARTNER_TOL * np.nan_to_num(thickness) + deflection, deadline)
    paired = partner >= 0
    if paired.any():
        order = np.argsort(gap[paired])
        share = np.cumsum(area[paired][order])
        usual = float(gap[paired][order][np.searchsorted(share, share[-1] / 2)])
        partner = np.where(paired & (gap < max(2 * deflection, MIN_WALL_SHARE * usual)), -1, partner)
    keep = _wall_faces(surface.face_id, area, ((v.mean(axis=1) - centre) * normal).sum(axis=1), partner, measured & np.isfinite(thickness))
    report.update(triangles_surface=len(v), triangles_measured=int(measured.sum()), triangles_unmeasured=int((measured & np.isnan(thickness)).sum()))
    if not keep.any():
        return empty, {**report, "issues": [i.as_dict() for i in check(empty)]}

    tri = surface.triangles[keep]
    wall = _spread_thickness(tri, gap[keep], partner[keep] >= 0)
    piece = components(tri)
    volume = np.bincount(piece, np.nan_to_num(area[keep] * wall), len(tri))
    body = piece == volume.argmax()
    used, tri = np.unique(tri[body], return_inverse=True)
    tri = tri.reshape(-1, 3)
    nodes = _to_mid_surface(surface.nodes_mm[used], tri, normal[keep][body], np.nan_to_num(wall[body]))
    mesh = FillMesh(nodes, tri, wall[body], surface.face_id[keep][body], centre)
    target = target_edge_mm or EDGE_PER_WALL * float(np.nanmedian(mesh.thickness_mm))
    for _ in range(2):
        mesh = mesh.cleaned(MIN_EDGE_SHARE * target).refined(target, MAX_FILL_TRIANGLES)
    mesh = mesh.cleaned(MIN_EDGE_SHARE * target)
    piece = components(mesh.triangles)
    piece_volume = np.bincount(piece, mesh.areas_mm2() * mesh.thickness_mm, len(piece))
    pinched = int((piece_volume > 0).sum()) - 1
    if pinched > 0:
        main = piece == piece_volume.argmax()
        used, tri = np.unique(mesh.triangles[main], return_inverse=True)
        mesh = FillMesh(mesh.nodes_mm[used], tri.reshape(-1, 3), mesh.thickness_mm[main], mesh.face_id[main], centre)
    ok = solid["volume"] > 0
    report.update(
        triangles_kept=int(body.sum()), triangles_in_mesh=len(mesh.triangles),
        detached_pieces=int((volume > 0).sum()) - 1 + pinched,
        detached_volume_pct=round(100.0 * float(1 - (volume.max() / volume.sum()) * (piece_volume.max() / piece_volume.sum())), 2),
        longest_edge_mm=round(mesh.longest_edge_mm(), 3), target_edge_mm=round(target, 3), resolution_limited=bool(mesh.longest_edge_mm() > target),
        mesh_volume_mm3=round(mesh.volume_mm3(), 2), volume_ratio=round(mesh.volume_mm3() / solid["volume"], 4) if ok else None,
    )
    issues = [i.as_dict() for i in check(mesh)]
    ratio = report["volume_ratio"]
    if ratio is not None and ratio < THIN_WALL_SHARE:
        issues.append({"code": "not_thin_walled", "triangles": [], "message":
                       f"The wall mid-surface holds only {100 * ratio:.0f}% of the part's volume: most of this part is not a thin wall, so a fill of it would not describe the part."})
    elif ratio is not None and not COVERED_SHARE <= ratio <= 2 - COVERED_SHARE:
        issues.append({"code": "volume_mismatch", "triangles": [], "message":
                       f"The mesh holds {100 * ratio:.0f}% of the part's volume. What is missing (ribs, bosses, thick sections) is not in the fill; pressure and fill pattern near it are approximate."})
    return mesh, {**report, "issues": issues}
