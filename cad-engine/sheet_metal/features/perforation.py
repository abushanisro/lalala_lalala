import math
from collections import defaultdict
from typing import Any, Dict, List, Optional, Tuple

MIN_PATTERN_HOLES = 20
MIN_NEARBY_HOLES = 2

CONNECTIVITY_MULTIPLIER = 2.5

MAX_PITCH_TO_DIAMETER_RATIO = 15.0

MAX_HOLES_PER_DIAMETER_GROUP = 2000


def _dist(a: Tuple[float, float, float], b: Tuple[float, float, float]) -> float:
    return math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2)


def _median(values: List[float]) -> float:
    s = sorted(values)
    n = len(s)
    if n == 0:
        return 0.0
    mid = n // 2
    return s[mid] if n % 2 else (s[mid - 1] + s[mid]) / 2.0


def _connected_components(points: List[Tuple[float, float, float]], radius: float) -> List[List[int]]:
    n = len(points)
    adjacency: Dict[int, List[int]] = {i: [] for i in range(n)}
    for i in range(n):
        for j in range(i + 1, n):
            if _dist(points[i], points[j]) <= radius:
                adjacency[i].append(j)
                adjacency[j].append(i)
    visited = [False] * n
    components: List[List[int]] = []
    for i in range(n):
        if visited[i]:
            continue
        stack = [i]
        visited[i] = True
        comp = []
        while stack:
            k = stack.pop()
            comp.append(k)
            for nb in adjacency[k]:
                if not visited[nb]:
                    visited[nb] = True
                    stack.append(nb)
        components.append(comp)
    return components


def _detect_grid(
    xs: List[float], ys: List[float],
) -> Tuple[Optional[float], Optional[float], Optional[int], Optional[int]]:
    def _cluster(vals: List[float]) -> List[float]:
        s = sorted(vals)
        if len(s) <= 1:
            return list(s)
        gaps = [s[i + 1] - s[i] for i in range(len(s) - 1)]
        nonzero_gaps = sorted(g for g in gaps if g > 1e-6)
        if not nonzero_gaps:
            return [sum(s) / len(s)]
        if len(nonzero_gaps) == 1:
            tol = nonzero_gaps[0] / 2.0
        else:
            best_ratio = 1.0
            best_idx: Optional[int] = None
            for i in range(len(nonzero_gaps) - 1):
                a, b = nonzero_gaps[i], nonzero_gaps[i + 1]
                ratio = b / a
                if ratio > best_ratio:
                    best_ratio = ratio
                    best_idx = i
            if best_idx is not None:
                tol = (nonzero_gaps[best_idx] + nonzero_gaps[best_idx + 1]) / 2.0
            else:
                tol = nonzero_gaps[0] / 2.0
        clusters = [[s[0]]]
        for v in s[1:]:
            if v - clusters[-1][-1] <= tol:
                clusters[-1].append(v)
            else:
                clusters.append([v])
        return [sum(c) / len(c) for c in clusters]

    x_clusters = _cluster(xs)
    y_clusters = _cluster(ys)
    if len(x_clusters) < 2 or len(y_clusters) < 2:
        return None, None, None, None
    if len(x_clusters) * len(y_clusters) != len(xs):
        return None, None, None, None
    x_gaps = [x_clusters[i + 1] - x_clusters[i] for i in range(len(x_clusters) - 1)]
    y_gaps = [y_clusters[i + 1] - y_clusters[i] for i in range(len(y_clusters) - 1)]
    pitch_x = round(_median(x_gaps), 2) if x_gaps else None
    pitch_y = round(_median(y_gaps), 2) if y_gaps else None
    return pitch_x, pitch_y, len(y_clusters), len(x_clusters)


def detect_perforation_patterns(
    hole_entries: List[Tuple],
    min_pattern_holes: int = MIN_PATTERN_HOLES,
    min_nearby_holes: int = MIN_NEARBY_HOLES,
) -> List[Dict[str, Any]]:
    by_diameter: Dict[float, List[Tuple]] = defaultdict(list)
    for c in hole_entries:
        by_diameter[round(c[0] * 2, 1)].append(c)

    regions: List[Dict[str, Any]] = []
    for d_mm, members in by_diameter.items():
        if len(members) < min_pattern_holes or len(members) > MAX_HOLES_PER_DIAMETER_GROUP:
            continue

        points = [(m[2], m[3], m[4]) for m in members]
        nn_dists: List[float] = []
        for i, p in enumerate(points):
            best = None
            for j, q in enumerate(points):
                if i == j:
                    continue
                d = _dist(p, q)
                if best is None or d < best:
                    best = d
            if best is not None:
                nn_dists.append(best)
        if not nn_dists:
            continue
        typical_pitch = _median(nn_dists)
        if typical_pitch <= 0:
            continue
        if typical_pitch > d_mm * MAX_PITCH_TO_DIAMETER_RATIO:
            continue
        radius = typical_pitch * CONNECTIVITY_MULTIPLIER

        components = _connected_components(points, radius)
        for comp_idxs in components:
            if len(comp_idxs) < min_pattern_holes:
                continue
            comp_points = [points[i] for i in comp_idxs]
            comp_members = [members[i] for i in comp_idxs]

            qualifies = True
            for i, p in enumerate(comp_points):
                nearby = sum(
                    1 for j, q in enumerate(comp_points) if i != j and _dist(p, q) <= radius
                )
                if nearby < min_nearby_holes:
                    qualifies = False
                    break
            if not qualifies:
                continue

            xs = [p[0] for p in comp_points]
            ys = [p[1] for p in comp_points]
            zs = [p[2] for p in comp_points]
            pitch_x, pitch_y, rows, cols = _detect_grid(xs, ys)

            occurrences = []
            for m in comp_members:
                fids = list(m[11]) if len(m) > 11 else [int(m[8])]
                occurrences.append({
                    "centroid": [round(m[2], 2), round(m[3], 2), round(m[4], 2)],
                    "face_ids": fids,
                })

            regions.append({
                "diameter_mm": d_mm,
                "count": len(comp_members),
                "pitch_x_mm": pitch_x,
                "pitch_y_mm": pitch_y,
                "pattern_rows": rows,
                "pattern_cols": cols,
                "region_bbox_mm": {
                    "x_min": round(min(xs), 1), "x_max": round(max(xs), 1),
                    "y_min": round(min(ys), 1), "y_max": round(max(ys), 1),
                    "z_min": round(min(zs), 1), "z_max": round(max(zs), 1),
                },
                "occurrences": occurrences,
            })

    return regions
