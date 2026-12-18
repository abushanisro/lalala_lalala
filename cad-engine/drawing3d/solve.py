from __future__ import annotations

from dataclasses import dataclass, field
from typing import Iterable, Optional

GRID_PT = 0.25
TIP_PT = 1.5
CONFLICT_MM = 1e-6


@dataclass
class Coordinate:
    pt: float
    mm: float
    tokens: list[str] = field(default_factory=list)
    from_scale: bool = False


class Axis:

    def __init__(self, positions_pt: Iterable[float], mm_per_pt: float, origin_pt: Optional[float] = None):
        self.mm_per_pt = mm_per_pt
        lines: list[float] = []
        for p in sorted(positions_pt):
            if lines and p - lines[-1] <= GRID_PT:
                continue
            lines.append(p)
        self.has_origin = origin_pt is not None
        self.lines = ([origin_pt] if origin_pt is not None else []) + lines
        n = len(self.lines)
        self._parent = list(range(n))
        self._offset = [0.0] * n
        self._tokens: list[set[str]] = [set() for _ in range(n)]
        self.conflicts: list[str] = []

    def node(self, pt: float, within: float = GRID_PT) -> Optional[int]:
        best, best_off = None, within
        start = 1 if self.has_origin else 0
        for i in range(start, len(self.lines)):
            off = abs(self.lines[i] - pt)
            if off <= best_off:
                best, best_off = i, off
        return best

    def _find(self, i: int) -> tuple[int, float]:
        offset = 0.0
        path = []
        while self._parent[i] != i:
            path.append(i)
            offset += self._offset[i]
            i = self._parent[i]
        root = i
        acc = offset
        for j in path:
            step = self._offset[j]
            self._parent[j], self._offset[j] = root, acc
            acc -= step
        return root, offset

    def relate(self, a: int, b: int, difference_mm: float, token: str) -> bool:
        ra, oa = self._find(a)
        rb, ob = self._find(b)
        if ra == rb:
            if abs((ob - oa) - difference_mm) > CONFLICT_MM:
                self.conflicts.append(
                    f"{token} says {abs(difference_mm):g} mm where the other dimensions give {abs(ob - oa):.6g} mm")
                return False
            self._tokens[ra].add(token)
            return True
        if self.has_origin and rb == self._find(0)[0]:
            ra, rb, oa, ob, difference_mm = rb, ra, ob, oa, -difference_mm
        self._parent[rb] = ra
        self._offset[rb] = oa + difference_mm - ob
        self._tokens[ra] |= self._tokens[rb] | {token}
        return True

    def tied(self, a: int, b: int) -> Optional[float]:
        ra, oa = self._find(a)
        rb, ob = self._find(b)
        return ob - oa if ra == rb else None

    def anchor(self, a: int, value_mm: float, token: str) -> bool:
        if not self.has_origin:
            raise ValueError("this axis has no origin")
        return self.relate(0, a, value_mm, token)

    def solve(self) -> list[Coordinate]:
        n = len(self.lines)
        groups: dict[int, list[tuple[int, float]]] = {}
        for i in range(n):
            root, offset = self._find(i)
            groups.setdefault(root, []).append((i, offset))
        if self.has_origin:
            main = self._find(0)[0]
        else:
            main = max(groups, key=lambda r: (len(self._tokens[r]) > 0, len(groups[r]), -min(i for i, _ in groups[r])))
        out: list[Coordinate] = [Coordinate(0.0, 0.0)] * n
        for root, members in groups.items():
            if root == main and self.has_origin:
                origin_offset = next(o for i, o in members if i == 0)
                base = -origin_offset
            else:
                base = sum(self.lines[i] * self.mm_per_pt - o for i, o in members) / len(members)
            exact = root == main
            for i, o in members:
                out[i] = Coordinate(self.lines[i], base + o, sorted(self._tokens[root]) if exact else [], not exact)
        return out[1:] if self.has_origin else out

    def index(self, i: int) -> int:
        return i - 1 if self.has_origin else i
