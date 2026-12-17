"""
How many points each of several programs keeps when their paths are drawn together.

Not in cam/toolpath.py: that file is part of what times a program (cam/planner_lock.py, cam.nc_time), and this changes no time.
"""
from __future__ import annotations

from typing import List, Sequence


def point_shares(sizes: Sequence[int], total_points: int) -> List[int]:
    """
    The points each of several programs may keep when they are drawn together (a part's setups, one after another) and `total_points`
    is what is drawn of them all. Half are shared equally, so a short setup beside a long one keeps its shape; half by each program's
    size (a program's text grows with its path), so the long one keeps its detail. Shared equally alone, a part of 24 setups left its
    nine-hour roughing setup, four fifths of the whole path, one twenty-fourth of the points. The shares add up to `total_points`, and
    are known before any program is read: each is read, thinned and let go in turn.
    """
    if not sizes:
        return []
    whole = sum(sizes)
    equal = total_points / (2 * len(sizes))
    return [int(equal + (total_points / 2) * (size / whole if whole else 1 / len(sizes))) for size in sizes]
