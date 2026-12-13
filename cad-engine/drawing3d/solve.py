"""Stage 3a of the drawing-to-solid reconstruction: every coordinate of a view's outline in millimetres, from the printed
dimensions alone.

A view of a machined part is drawn on a few grid lines: the x and the y of its corners, its arc ends and its centres. A
linear dimension ties two grid lines of one axis: its arrow tips sit on them, and its printed value is their distance.
So each axis is a set of grid lines with exact differences between some of them, which a weighted union-find solves:
grid lines joined by dimensions form a group whose relative positions are exact, a second dimension between two lines
of one group is a check (a conflict when it disagrees), and nothing is ever averaged or fitted.

What no dimension ties is not guessed in millimetres: a group of grid lines with no dimension to the part's main group is
placed by the view's scale, and every coordinate it gives is marked `from_scale`, which sends the solid to an engineer.
The same holds for a radius or diameter with no printed value.

Coordinates are in sheet points (origin top left, y down) on the way in and millimetres on the way out.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Iterable, Optional

# Sheet positions closer than this (points) are one grid line: a CAD program writes a corner's two ends to the same
# coordinate, give or take its rounding.
GRID_PT = 0.25
# An arrow tip measures to the grid line it lies within this distance of (points): tips stop on the extension line.
TIP_PT = 1.5
# Two exact routes to one coordinate that differ by more than this (mm) are a conflict between printed dimensions.
CONFLICT_MM = 1e-6


@dataclass
class Coordinate:
    """One grid line's position: in millimetres, with the printed tokens it was solved from, or from the scale."""
    pt: float
    mm: float
    tokens: list[str] = field(default_factory=list)
    from_scale: bool = False


class Axis:
    """The grid lines of one axis of a view, and the printed differences between them (a weighted union-find).

    Node 0 is the origin when the axis has one (a turned part's axis line): `anchor` ties a grid line to it."""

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
        self._offset = [0.0] * n                  # value(node) - value(parent), mm
        self._tokens: list[set[str]] = [set() for _ in range(n)]
        self.conflicts: list[str] = []

    def node(self, pt: float, within: float = GRID_PT) -> Optional[int]:
        """The grid line at a sheet position, or None when no line is that close."""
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
        # Path compression: each node on the path now points at the root with its whole offset.
        acc = offset
        for j in path:
            step = self._offset[j]
            self._parent[j], self._offset[j] = root, acc
            acc -= step
        return root, offset

    def relate(self, a: int, b: int, difference_mm: float, token: str) -> bool:
        """value(b) - value(a) = difference_mm, as a printed dimension says. False when it disagrees with what is solved."""
        ra, oa = self._find(a)
        rb, ob = self._find(b)
        if ra == rb:
            if abs((ob - oa) - difference_mm) > CONFLICT_MM:
                self.conflicts.append(
                    f"{token} says {abs(difference_mm):g} mm where the other dimensions give {abs(ob - oa):.6g} mm")
                return False
            self._tokens[ra].add(token)
            return True
        # The origin's group stays the root, so a group tied to the axis is measured from it.
        if self.has_origin and rb == self._find(0)[0]:
            ra, rb, oa, ob, difference_mm = rb, ra, ob, oa, -difference_mm
        self._parent[rb] = ra
        self._offset[rb] = oa + difference_mm - ob
        self._tokens[ra] |= self._tokens[rb] | {token}
        return True

    def tied(self, a: int, b: int) -> Optional[float]:
        """value(b) - value(a) when the printed dimensions related so far give it, else None."""
        ra, oa = self._find(a)
        rb, ob = self._find(b)
        return ob - oa if ra == rb else None

    def anchor(self, a: int, value_mm: float, token: str) -> bool:
        """value(a) = value_mm from the origin (a radius from the axis)."""
        if not self.has_origin:
            raise ValueError("this axis has no origin")
        return self.relate(0, a, value_mm, token)

    def solve(self) -> list[Coordinate]:
        """Every grid line in millimetres. The origin's group (or else the largest group) is exact; any other group is
        placed by the scale and marked from_scale."""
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
                # Placed where the sheet draws it: its members' mean position by the scale.
                base = sum(self.lines[i] * self.mm_per_pt - o for i, o in members) / len(members)
            exact = root == main
            for i, o in members:
                out[i] = Coordinate(self.lines[i], base + o, sorted(self._tokens[root]) if exact else [], not exact)
        return out[1:] if self.has_origin else out

    def index(self, i: int) -> int:
        """The position in solve()'s list of grid line i."""
        return i - 1 if self.has_origin else i
