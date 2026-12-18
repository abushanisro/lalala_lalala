from __future__ import annotations

from typing import Tuple

FACING = "Facing"
ROUGH_MILLING = "Rough Milling"
GENERAL_MILL_FINISHING = "General Mill Finishing"
CORNER_PICKING = "Corner Picking"
CONTOURING = "Contouring"
CHAMFER_MILLING = "Chamfer Milling"
ROUNDING = "Rounding"
FINISH_DOVETAIL_MILLING = "Finish Dovetail Milling"
CENTER_DRILLING = "Center Drilling"
DRILLING = "Drilling"
PECKING = "Pecking"
ROUGH_BORING = "Rough Boring"
FINISH_BORING = "Finish Boring"
REAMING = "Reaming"
TAPPING = "Tapping"

MILL_OPERATIONS: Tuple[str, ...] = (
    FACING, ROUGH_MILLING, GENERAL_MILL_FINISHING, CORNER_PICKING, CONTOURING, CHAMFER_MILLING, ROUNDING, FINISH_DOVETAIL_MILLING,
    CENTER_DRILLING, DRILLING, PECKING, ROUGH_BORING, FINISH_BORING, REAMING, TAPPING,
)
