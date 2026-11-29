"""
The reference parts a built model is measured against (test_part_benchmark.py): parts of the kinds people cost from a picture, each
drawn here with the kernel's own primitives and nothing of the builder under test (shared/part_program.py). Each stands as the
builder's parts stand: on z = 0, centred on the z axis, its length along x.

A reference gives its part, its outer body (the part with its hollow filled, for the overlap measure), and what a person or a drawing
would state of it: the overall size, the wall, and how it looks in the words the drawing reader uses (backend part-program.ts).
"""
from __future__ import annotations

import math
from typing import Any, Callable, Dict, List, Optional, Tuple

Point = Tuple[float, float, float]


def _ends(edge: Any) -> Tuple[Point, Point]:
    from OCC.Core.BRep import BRep_Tool  # type: ignore
    from OCC.Core.TopExp import topexp  # type: ignore

    first, last = BRep_Tool.Pnt(topexp.FirstVertex(edge)), BRep_Tool.Pnt(topexp.LastVertex(edge))
    return (first.X(), first.Y(), first.Z()), (last.X(), last.Y(), last.Z())


def _filleted(shape: Any, radius: float, pick: Callable[[Point, Point], bool]) -> Any:
    """The shape with the edges `pick` chooses (by their two ends) rounded at the radius."""
    from OCC.Core.BRepFilletAPI import BRepFilletAPI_MakeFillet  # type: ignore
    from OCC.Core.TopAbs import TopAbs_EDGE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore

    fillet = BRepFilletAPI_MakeFillet(shape)
    seen: List[Any] = []
    explorer = TopExp_Explorer(shape, TopAbs_EDGE)
    while explorer.More():
        edge = topods.Edge(explorer.Current())
        explorer.Next()
        if any(edge.IsSame(other) for other in seen):
            continue
        seen.append(edge)
        if pick(*_ends(edge)):
            fillet.Add(radius, edge)
    fillet.Build()
    if not fillet.IsDone():
        raise ValueError("a reference part's edges could not be rounded")
    return fillet.Shape()


def _upright(a: Point, b: Point) -> bool:
    return abs(a[0] - b[0]) < 1e-6 and abs(a[1] - b[1]) < 1e-6 and abs(a[2] - b[2]) > 1e-6


def _at(z: float) -> Callable[[Point, Point], bool]:
    return lambda a, b: abs(a[2] - z) < 1e-6 and abs(b[2] - z) < 1e-6


def _box(x: float, y: float, z0: float, z1: float) -> Any:
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox  # type: ignore
    from OCC.Core.gp import gp_Pnt  # type: ignore

    return BRepPrimAPI_MakeBox(gp_Pnt(-x / 2, -y / 2, z0), x, y, z1 - z0).Shape()


def _cut(body: Any, tool: Any) -> Any:
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut  # type: ignore

    cut = BRepAlgoAPI_Cut(body, tool)
    if not cut.IsDone():
        raise ValueError("a reference part's hollow could not be cut")
    return cut.Shape()


def _half_ellipsoid(a: float, b: float, c: float) -> Any:
    """The upper half of an ellipsoid of semi-axes a, b, c, standing on z = 0."""
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Common  # type: ignore
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_GTransform  # type: ignore
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeSphere  # type: ignore
    from OCC.Core.gp import gp_GTrsf, gp_Mat, gp_Pnt  # type: ignore

    stretch = gp_GTrsf()
    stretch.SetVectorialPart(gp_Mat(a, 0, 0, 0, b, 0, 0, 0, c))
    whole = BRepBuilderAPI_GTransform(BRepPrimAPI_MakeSphere(gp_Pnt(0, 0, 0), 1.0).Shape(), stretch, True).Shape()
    upper = BRepAlgoAPI_Common(whole, _box(2 * a + 2, 2 * b + 2, 0.0, c + 1))
    if not upper.IsDone():
        raise ValueError("the reference dome could not be cut at its base")
    return upper.Shape()


def _outline(x: float, y: float, radius: float, z: float) -> Any:
    """A rectangle x by y at height z, centred on the z axis, its corners rounded at the radius: a closed wire."""
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeEdge, BRepBuilderAPI_MakeWire  # type: ignore
    from OCC.Core.GC import GC_MakeArcOfCircle  # type: ignore
    from OCC.Core.gp import gp_Pnt  # type: ignore

    cx, cy = x / 2 - radius, y / 2 - radius
    arcs = []
    for centre_x, centre_y, start in ((cx, cy, 0.0), (-cx, cy, 90.0), (-cx, -cy, 180.0), (cx, -cy, 270.0)):
        points = [gp_Pnt(centre_x + radius * math.cos(math.radians(start + turn)), centre_y + radius * math.sin(math.radians(start + turn)), z) for turn in (0.0, 45.0, 90.0)]
        arcs.append(points)
    wire = BRepBuilderAPI_MakeWire()
    for index, (first, middle, last) in enumerate(arcs):
        wire.Add(BRepBuilderAPI_MakeEdge(GC_MakeArcOfCircle(first, middle, last).Value()).Edge())
        following = arcs[(index + 1) % 4][0]
        if last.Distance(following) > 1e-6:
            wire.Add(BRepBuilderAPI_MakeEdge(last, following).Edge())
    return wire.Wire()


def _loft(sections: List[Any]) -> Any:
    """A solid through the outlines, straight from one to the next."""
    from OCC.Core.BRepOffsetAPI import BRepOffsetAPI_ThruSections  # type: ignore

    loft = BRepOffsetAPI_ThruSections(True, True)
    for section in sections:
        loft.AddWire(section)
    loft.Build()
    if not loft.IsDone():
        raise ValueError("a reference part could not be lofted")
    return loft.Shape()


def mirror_cap() -> Dict[str, Any]:
    """A mirror cover as a domed cap: half an ellipsoid 250 x 120 x 90, a 2.5 mm wall, open underneath."""
    outer = _half_ellipsoid(125.0, 60.0, 90.0)
    hollow = _half_ellipsoid(122.5, 57.5, 87.5)
    return {
        "name": "mirror cap", "part": _cut(outer, hollow), "outer": outer,
        "shape": {"kind": "shell", "lengthMm": 250, "widthMm": 120, "heightMm": 90, "wallMm": 2.5},
        "look": {"corners": "very_rounded", "top": "domed", "topEdge": "rounded", "taper": "strong", "open": "bottom"},
    }


def tray() -> Dict[str, Any]:
    """A tray 300 x 200 x 60, open at the top, its walls opening out by 3 degrees, corners rounded at 25 mm, a 3 mm wall and floor."""
    lean = 60.0 * math.tan(math.radians(3.0))
    outer = _loft([_outline(300 - 2 * lean, 200 - 2 * lean, 25.0, 0.0), _outline(300.0, 200.0, 25.0, 60.0)])
    # The inside: the same slope, 3 mm in from the outside, from the top of the floor to past the rim.
    at_floor = 3.0 * math.tan(math.radians(3.0))
    past = 1.0 * math.tan(math.radians(3.0))
    hollow = _loft([_outline(300 - 2 * lean + 2 * at_floor - 6, 200 - 2 * lean + 2 * at_floor - 6, 22.0, 3.0), _outline(300 + 2 * past - 6, 200 + 2 * past - 6, 22.0, 61.0)])
    return {
        "name": "tray", "part": _cut(outer, hollow), "outer": outer,
        "shape": {"kind": "shell", "lengthMm": 300, "widthMm": 200, "heightMm": 60, "wallMm": 3},
        "look": {"corners": "rounded", "top": "flat", "topEdge": "sharp", "taper": "slight", "open": "top"},
    }


def rounded_block() -> Dict[str, Any]:
    """A solid block 120 x 60 x 30 with its upright edges rounded at 10 mm and the edge around its top at 4 mm."""
    body = _filleted(_filleted(_box(120.0, 60.0, 0.0, 30.0), 10.0, _upright), 4.0, _at(30.0))
    return {
        "name": "rounded block", "part": body, "outer": body,
        "shape": {"kind": "block", "lengthMm": 120, "widthMm": 60, "heightMm": 30},
        "look": {"corners": "rounded", "top": "flat", "topEdge": "rounded", "taper": "none", "open": None},
    }


def lid() -> Dict[str, Any]:
    """An enclosure lid 180 x 120 x 40: upright edges rounded at 15 mm, the top edge at 5 mm, a flat top, a 2 mm wall, open underneath."""
    outer = _filleted(_filleted(_box(180.0, 120.0, 0.0, 40.0), 15.0, _upright), 5.0, _at(40.0))
    hollow = _filleted(_filleted(_box(176.0, 116.0, -1.0, 38.0), 13.0, _upright), 3.0, _at(38.0))
    return {
        "name": "lid", "part": _cut(outer, hollow), "outer": outer,
        "shape": {"kind": "shell", "lengthMm": 180, "widthMm": 120, "heightMm": 40, "wallMm": 2},
        "look": {"corners": "rounded", "top": "flat", "topEdge": "rounded", "taper": "none", "open": "bottom"},
    }


def _cylinder(x: float, y: float, z0: float, z1: float, diameter: float) -> Any:
    """An upright cylinder on the point x, y, from z0 to z1."""
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeCylinder  # type: ignore
    from OCC.Core.gp import gp_Ax2, gp_Dir, gp_Pnt  # type: ignore

    return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(x, y, z0), gp_Dir(0, 0, 1)), diameter / 2, z1 - z0).Shape()


def flange_boss() -> Dict[str, Any]:
    """
    A machined flange with a boss, 120 x 80 x 40: a plate 10 mm thick with its corners rounded at 8 mm, a boss of 40 mm diameter on
    its middle up to the full height, an 18 mm bore through both, an 8 mm hole at each corner of the plate, and a channel 30 mm wide
    and 4 mm deep across the underside. A part of this kind is none of the plain forms: the block around it holds four times its material.
    """
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Fuse  # type: ignore
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox  # type: ignore
    from OCC.Core.gp import gp_Pnt  # type: ignore

    plate = _filleted(_box(120.0, 80.0, 0.0, 10.0), 8.0, _upright)
    joined = BRepAlgoAPI_Fuse(plate, _cylinder(0.0, 0.0, 10.0, 40.0, 40.0))
    if not joined.IsDone():
        raise ValueError("the reference boss could not be joined to its plate")
    body = _cut(joined.Shape(), _cylinder(0.0, 0.0, -1.0, 41.0, 18.0))
    for x in (-46.0, 46.0):
        for y in (-26.0, 26.0):
            body = _cut(body, _cylinder(x, y, -1.0, 11.0, 8.0))
    body = _cut(body, BRepPrimAPI_MakeBox(gp_Pnt(-15.0, -41.0, -1.0), 30.0, 82.0, 5.0).Shape())
    return {
        "name": "flange with a boss", "part": body, "outer": body,
        "shape": {"kind": "block", "lengthMm": 120, "widthMm": 80, "heightMm": 40},
        "look": None,
    }


REFERENCES: Dict[str, Callable[[], Dict[str, Any]]] = {"mirror_cap": mirror_cap, "tray": tray, "rounded_block": rounded_block, "lid": lid, "flange_boss": flange_boss}


def plain_program(shape: Dict[str, Any], look: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """The recipe of the plain stand-in for a part of this stated size: a box, or a box with a hollow open on the side the look names."""
    program: Dict[str, Any] = {"version": 1, "envelope_mm": [shape["lengthMm"], shape["widthMm"], shape["heightMm"]], "base": "box"}
    if shape["kind"] == "shell":
        program["shell"] = {"wall_mm": shape["wallMm"], "open": (look or {}).get("open") or "bottom"}
    return program
