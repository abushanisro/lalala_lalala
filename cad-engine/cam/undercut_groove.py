import math
from typing import Dict, List, Optional, Tuple

import numpy as np

from machining.undercut_groove import FACING, Groove

DOVETAIL_MILLS: Tuple[Tuple[float, int], ...] = (
    (23.8125, 4), (22.225, 4), (20.6375, 4), (19.05, 4), (17.4625, 4), (15.875, 4), (14.2875, 4), (12.7, 4), (11.1125, 3), (9.525, 3),
    (7.9375, 3), (6.35, 2), (4.7625, 2), (3.96875, 2), (3.175, 2), (2.38125, 2), (1.984375, 2), (1.5875, 2), (0.79375, 2),
)
NECK_MIN_MM, NECK_MAX_MM = 0.381, 19.05
PASSES_SLOPE, PASSES_INTERCEPT, PASSES_MIN = 4.81, -0.93, 2
CUT_EFFICIENCY = 0.95


def dovetail_cutter(groove: Groove) -> Optional[Tuple[float, int, float]]:
    room = min(groove.entry, groove.floor_width)
    for head, teeth in DOVETAIL_MILLS:
        neck = min(head - 2.0 * groove.undercut, NECK_MAX_MM)
        if head <= room + 1e-6 and neck >= NECK_MIN_MM:
            return head, teeth, neck
    return None


def passes_a_side(depth: float, neck: float) -> int:
    return max(PASSES_MIN, int(math.ceil(PASSES_SLOPE * depth / neck + PASSES_INTERCEPT - 1e-9)))


def feed_per_tooth(table: Tuple[float, float], neck: float) -> float:
    share = (min(max(neck, NECK_MIN_MM), NECK_MAX_MM) - NECK_MIN_MM) / (NECK_MAX_MM - NECK_MIN_MM)
    return table[0] + share * (table[1] - table[0])


def cutter_paths(groove: Groove, head: float) -> List[np.ndarray]:
    return [feet + into * (head / 2.0) for feet, into in zip(groove.feet, groove.into)]


def tool_direction(groove: Groove, named: Dict[str, np.ndarray]) -> Optional[str]:
    return next((name for name, vec in named.items() if float(np.dot(vec, groove.direction)) > FACING), None)

