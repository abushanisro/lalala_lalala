from __future__ import annotations

from typing import List, Sequence


def point_shares(sizes: Sequence[int], total_points: int) -> List[int]:
    if not sizes:
        return []
    whole = sum(sizes)
    equal = total_points / (2 * len(sizes))
    return [int(equal + (total_points / 2) * (size / whole if whole else 1 / len(sizes))) for size in sizes]
