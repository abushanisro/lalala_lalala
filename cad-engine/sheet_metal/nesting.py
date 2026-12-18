import math
from typing import Any, Dict, List, Optional, Tuple

from shapely.geometry import Polygon
from shapely.affinity import rotate as shapely_rotate, translate as shapely_translate
from shapely.ops import unary_union

DEFAULT_ALLOWED_ROTATIONS_DEG: List[float] = [0.0, 90.0, 180.0, 270.0]

MAX_EVALUATIONS = 150_000


def _build_outline_polygon(outline_points_mm: List[List[float]]) -> Optional[Polygon]:
    if not outline_points_mm or len(outline_points_mm) < 3:
        return None
    try:
        poly = Polygon(outline_points_mm).buffer(0)
    except Exception:
        return None
    if poly.is_empty or poly.area <= 0:
        return None
    if poly.geom_type == "MultiPolygon":
        poly = max(poly.geoms, key=lambda g: g.area)
    if poly.geom_type != "Polygon":
        return None
    return poly


def compute_true_nest(
    outline_points_mm: List[List[float]],
    holes_mm: List[Dict[str, float]],
    sheet_width_mm: float,
    sheet_length_mm: float,
    quantity: int,
    kerf_mm: float = 0.0,
    edge_margin_mm: float = 2.0,
    allowed_rotations_deg: Optional[List[float]] = None,
) -> Tuple[Optional[Dict[str, Any]], str]:
    n_pts = len(outline_points_mm) if outline_points_mm else 0
    base_poly = _build_outline_polygon(outline_points_mm)
    if base_poly is None:
        if n_pts < 3:
            return None, f"outline has only {n_pts} point(s) -- need at least 3 to form a polygon"
        return None, (
            f"outline with {n_pts} points failed to form a valid polygon "
            "(self-intersecting/degenerate topology that buffer(0) repair could not resolve, "
            "or the repaired geometry has zero area)"
        )

    rotations = allowed_rotations_deg if allowed_rotations_deg else DEFAULT_ALLOWED_ROTATIONS_DEG
    usable_w = sheet_width_mm - 2 * edge_margin_mm
    usable_l = sheet_length_mm - 2 * edge_margin_mm
    if usable_w <= 0 or usable_l <= 0:
        return None, (
            f"sheet {sheet_width_mm}x{sheet_length_mm}mm with edge_margin_mm={edge_margin_mm} "
            f"leaves a non-positive usable area ({usable_w:.1f}x{usable_l:.1f}mm)"
        )

    half_kerf = max(0.0, kerf_mm) / 2.0

    rotated_variants: List[Tuple[float, Polygon, float, float]] = []
    for angle in rotations:
        rp = shapely_rotate(base_poly, angle, origin=(0, 0), use_radians=False)
        minx, miny, maxx, maxy = rp.bounds
        rotated_variants.append((angle, rp, maxx - minx, maxy - miny))
    if not rotated_variants:
        return None, "no allowed_rotations_deg were provided"

    if all(w > usable_w or h > usable_l for (_a, _p, w, h) in rotated_variants):
        best = min(rotated_variants, key=lambda v: max(v[2] - usable_w, v[3] - usable_l))
        return None, (
            f"part outline (bbox at its best-fitting rotation of {best[0]}deg is "
            f"{best[2]:.1f}x{best[3]:.1f}mm) does not fit the sheet's usable area "
            f"({usable_w:.1f}x{usable_l:.1f}mm) at any of the {len(rotations)} allowed rotations "
            f"({rotations})"
        )

    placed_polys: List[Polygon] = []
    placed_buffered: List[Polygon] = []
    placements: List[Dict[str, float]] = []

    cell_size_mm = max(1.0, max((max(w, h) for (_a, _p, w, h) in rotated_variants), default=1.0))
    grid_index: Dict[Tuple[int, int], List[int]] = {}

    def _grid_cells(minx: float, miny: float, maxx: float, maxy: float) -> List[Tuple[int, int]]:
        cx0, cy0 = int(math.floor(minx / cell_size_mm)), int(math.floor(miny / cell_size_mm))
        cx1, cy1 = int(math.floor(maxx / cell_size_mm)), int(math.floor(maxy / cell_size_mm))
        return [(cx, cy) for cx in range(cx0, cx1 + 1) for cy in range(cy0, cy1 + 1)]

    def _grid_insert(idx: int, poly: Polygon) -> None:
        for cell in _grid_cells(*poly.bounds):
            grid_index.setdefault(cell, []).append(idx)

    candidate_anchors: set = {(edge_margin_mm, edge_margin_mm)}
    sheet_origin_x, sheet_origin_y = edge_margin_mm, edge_margin_mm
    sheet_max_x, sheet_max_y = edge_margin_mm + usable_w, edge_margin_mm + usable_l

    evaluations = 0
    capped = False
    dead_anchors: set = set()

    def _fits_and_clear(candidate: Polygon) -> bool:
        minx, miny, maxx, maxy = candidate.bounds
        if minx < sheet_origin_x - 1e-6 or miny < sheet_origin_y - 1e-6:
            return False
        if maxx > sheet_max_x + 1e-6 or maxy > sheet_max_y + 1e-6:
            return False
        candidate_buffered = candidate.buffer(half_kerf) if half_kerf > 0 else candidate
        nearby_idx: set = set()
        for cell in _grid_cells(*candidate_buffered.bounds):
            nearby_idx.update(grid_index.get(cell, ()))
        for idx in nearby_idx:
            other = placed_buffered[idx]
            if not candidate_buffered.intersects(other.envelope):
                continue
            if candidate_buffered.intersection(other).area > 1e-6:
                return False
        return True

    while True:
        placed_this_round = False
        live_anchors = sorted(candidate_anchors - dead_anchors, key=lambda a: (a[1], a[0]))
        for anchor in live_anchors:
            ax, ay = anchor
            if ax >= sheet_max_x or ay >= sheet_max_y:
                dead_anchors.add(anchor)
                continue
            found = False
            for (angle, rp, w, h) in rotated_variants:
                evaluations += 1
                if evaluations > MAX_EVALUATIONS:
                    capped = True
                    break
                if ax + w > sheet_max_x + 1e-6 or ay + h > sheet_max_y + 1e-6:
                    continue
                minx, miny, _maxx, _maxy = rp.bounds
                dx, dy = ax - minx, ay - miny
                candidate = shapely_translate(rp, xoff=dx, yoff=dy)
                if not _fits_and_clear(candidate):
                    continue
                placed_polys.append(candidate)
                accepted_buffered = candidate.buffer(half_kerf) if half_kerf > 0 else candidate
                placed_buffered.append(accepted_buffered)
                _grid_insert(len(placed_buffered) - 1, accepted_buffered)
                placements.append({"x_mm": round(dx, 3), "y_mm": round(dy, 3), "rotation_deg": angle})
                cminx, cminy, cmaxx, cmaxy = candidate.bounds
                candidate_anchors.add((cmaxx + kerf_mm, cminy))
                candidate_anchors.add((cminx, cmaxy + kerf_mm))
                found = True
                break
            if capped:
                break
            if found:
                placed_this_round = True
                break
            dead_anchors.add(anchor)
        if capped or not placed_this_round:
            break

    parts_per_sheet = len(placements)
    if parts_per_sheet == 0:
        return {
            "sheet_width_mm": sheet_width_mm,
            "sheet_length_mm": sheet_length_mm,
            "parts_per_sheet": 0,
            "placements": [],
            "utilization_pct": 0.0,
            "sheets_required": None,
            "capped": capped,
        }, ""

    usable_area = usable_w * usable_l
    utilization_pct = round(100.0 * (base_poly.area * parts_per_sheet) / usable_area, 1) if usable_area > 0 else 0.0
    sheets_required = math.ceil(quantity / parts_per_sheet) if quantity and quantity > 0 else None

    return {
        "sheet_width_mm": sheet_width_mm,
        "sheet_length_mm": sheet_length_mm,
        "parts_per_sheet": parts_per_sheet,
        "placements": placements,
        "utilization_pct": utilization_pct,
        "sheets_required": sheets_required,
        "capped": capped,
    }, ""
