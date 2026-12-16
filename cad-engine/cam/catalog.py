"""
The machining catalog's operations a planned milling operation can be.

Every operation the mill planners write (cam/generate.py from a 3D model, cam/drawing_cam.py from a drawing) states which operation of
the machining catalog it is: the name the catalog lists under a 3, 4 or 5 axis mill (the reference's operation list, "5 Axis
Mill:Rough Milling//PocketV2"). The part's cost has one line for each of them, so a line is a catalog operation and never a name made
up here or read back out of an operation's label.

The strategy that plans an operation states it: nothing downstream guesses it. The backend holds the same names
(costing/cam/cam-time.ts CAM_CATALOG_OPERATIONS) and checks each against the catalog for the three mill classes; a test keeps the two
lists one.
"""
from __future__ import annotations

from typing import Tuple

FACING = "Facing"                                  # a face milled flat: the stock's top and bottom, an inclined plane
ROUGH_MILLING = "Rough Milling"                    # Z-level roughing, rest roughing, roughing from a side
GENERAL_MILL_FINISHING = "General Mill Finishing"  # walls and floors finished (and their semi-finishing pass)
CORNER_PICKING = "Corner Picking"                  # inside corners the finishing cutter leaves, cleaned by a smaller one
CONTOURING = "Contouring"                          # 3D surfaces semi-finished and finished with a ball nose
CHAMFER_MILLING = "Chamfer Milling"                # chamfered edges
ROUNDING = "Rounding"                              # rounded edges
FINISH_DOVETAIL_MILLING = "Finish Dovetail Milling"  # an undercut (dovetail) groove's walls
CENTER_DRILLING = "Center Drilling"                # spot drilling before a drill
DRILLING = "Drilling"                              # a hole drilled in one stroke, and a deep hole's pilot
PECKING = "Pecking"                                # a hole deeper than 3 x its drill, peck drilled
ROUGH_BORING = "Rough Boring"                      # a bore wider than a drill, roughed in helices
FINISH_BORING = "Finish Boring"                    # its wall finished in one helix; a toleranced bore fine bored
REAMING = "Reaming"                                # a toleranced hole reamed
TAPPING = "Tapping"                                # a thread rigid tapped

MILL_OPERATIONS: Tuple[str, ...] = (
    FACING, ROUGH_MILLING, GENERAL_MILL_FINISHING, CORNER_PICKING, CONTOURING, CHAMFER_MILLING, ROUNDING, FINISH_DOVETAIL_MILLING,
    CENTER_DRILLING, DRILLING, PECKING, ROUGH_BORING, FINISH_BORING, REAMING, TAPPING,
)
