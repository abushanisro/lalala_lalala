"""
Undercut (dovetail) grooves, read from the model for the tool direction that cuts them.

A groove whose walls lean in over its floor (an O-ring's dovetail seal groove) is no work of an end mill, a ball nose or a chamfer mill:
its walls face away from the tool, and the small fillet at a wall's foot is the cutter's own corner radius, not an inside corner of the
part. A dovetail mill makes it: its head goes in through the groove's mouth or, where the mouth is narrower than the head, through a
wider hole drawn on the groove (a drop hole), and runs along each wall with its neck in the mouth.

The reference data's Finish Dovetail Milling times it (memory/Machining):
  tblDovetailToolParameters                  the cutters: head diameter and teeth (DOVETAIL_MILLS)
  tblDovetailCuttingParameters               cutting speed by material, feed per tooth by neck diameter between its two neck sizes
  dovetailNumberOfPassesSlope / Intercept    passes a side = slope x (depth / neck diameter) + intercept, at least
  dovetailMinimumNumberOfPasses              this many
  finishDovetailMillingCutEfficiency         the share of the path that cuts
"""
import math
from typing import Dict, List, Optional, Tuple

import numpy as np

from machining.undercut_groove import FACING, Groove

# Head diameter (mm) and teeth, widest first (tblDovetailToolParameters, "Virtual Dovetail Mill").
DOVETAIL_MILLS: Tuple[Tuple[float, int], ...] = (
    (23.8125, 4), (22.225, 4), (20.6375, 4), (19.05, 4), (17.4625, 4), (15.875, 4), (14.2875, 4), (12.7, 4), (11.1125, 3), (9.525, 3),
    (7.9375, 3), (6.35, 2), (4.7625, 2), (3.96875, 2), (3.175, 2), (2.38125, 2), (1.984375, 2), (1.5875, 2), (0.79375, 2),
)
NECK_MIN_MM, NECK_MAX_MM = 0.381, 19.05     # the two neck diameters the feed per tooth is given at
PASSES_SLOPE, PASSES_INTERCEPT, PASSES_MIN = 4.81, -0.93, 2
CUT_EFFICIENCY = 0.95


def dovetail_cutter(groove: Groove) -> Optional[Tuple[float, int, float]]:
    """
    The dovetail mill that makes the groove: (head diameter, teeth, neck diameter), or None when none goes in. The widest head that
    enters (through the widest way in) and stands between the walls' feet; its neck is what is left of the head once it has reached
    under a wall (head less twice the undercut), and no thinner than the reference's smallest neck.
    """
    room = min(groove.entry, groove.floor_width)
    for head, teeth in DOVETAIL_MILLS:
        neck = min(head - 2.0 * groove.undercut, NECK_MAX_MM)
        if head <= room + 1e-6 and neck >= NECK_MIN_MM:
            return head, teeth, neck
    return None


def passes_a_side(depth: float, neck: float) -> int:
    """The radial passes along each wall (the reference's line through depth / neck diameter, never under its minimum)."""
    return max(PASSES_MIN, int(math.ceil(PASSES_SLOPE * depth / neck + PASSES_INTERCEPT - 1e-9)))


def feed_per_tooth(table: Tuple[float, float], neck: float) -> float:
    """The feed per tooth at a neck diameter: the reference's two values (at NECK_MIN_MM and NECK_MAX_MM), linear between them."""
    share = (min(max(neck, NECK_MIN_MM), NECK_MAX_MM) - NECK_MIN_MM) / (NECK_MAX_MM - NECK_MIN_MM)
    return table[0] + share * (table[1] - table[0])


def cutter_paths(groove: Groove, head: float) -> List[np.ndarray]:
    """The head's centre along each wall, at the floor's level (model): the wall's foot moved half a head into the groove."""
    return [feet + into * (head / 2.0) for feet, into in zip(groove.feet, groove.into)]


def tool_direction(groove: Groove, named: Dict[str, np.ndarray]) -> Optional[str]:
    """The name of the setup direction a groove is cut from."""
    return next((name for name, vec in named.items() if float(np.dot(vec, groove.direction)) > FACING), None)

