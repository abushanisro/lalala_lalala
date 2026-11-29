"""
A part built from a recipe (a "part program"): a fixed sequence of stages, each a plain description, built here into one solid.

A part known only from a picture has no model to analyse and cost. drawing_solid.py builds the plainest stand-in (a box, a box with a
hollow). A moulded cover or a cast housing is not a box: it is rounded, often domed, and tapered so it leaves its tool, and a box of
the same overall size holds far more material. This builds that kind of body from what is known of it:

    envelope    the overall size, as the person or the drawing states it. It is never changed here.
    base        the body the envelope encloses (a box), standing on z = 0 and centred on the z axis.
    draft       the walls lean in toward the top.
    rounding    the upright edges are rounded, and the edge around the top.
    crown       the top is domed: highest at its centre, lower by the crown at the corners of the base.
    shell       hollow to one wall thickness, open at the bottom (a cover, a cap) or at the top (a tray, a housing).

The recipe is data, checked against this schema; nothing in it is executed as code. Each stage is checked after it is applied (a valid,
single solid whose volume moved the way the stage should move it). A stage that fails is left out, or applied with a smaller value, and
reported with the reason: the part is never lost to one stage. A hollow is made by building the same body smaller by the wall and
cutting it out, as the kernel's own shelling fails on rounded and domed bodies.

A machined part is not one body either: a flange with a boss on it, a bore through both, a hole at each corner and a channel underneath
is none of the forms above, and its box holds several times its material. Such a part is given as `solids`: boxes and cylinders that are
joined into one body ("add"), and boxes and cylinders cut out of it ("cut"), each by the corners of the space it takes inside the
overall size (x along the length, y along the width, z up, from the lower corner of the envelope). A cylinder is the largest one that
fits its space along its axis. The same rules hold: a body that does not touch the rest, a cut that removes nothing or would split the
part, is left out and reported, and the others are built.
"""
from __future__ import annotations

import math
from typing import Dict, List, Literal, Optional, Tuple

from pydantic import BaseModel, ConfigDict, Field

MAX_MM = 20_000.0
MIN_MM = 0.5
MAX_DRAFT_DEG = 10.0
OPEN_PAST = 1.0     # the hollow runs this far past the open side, so the cut leaves a clean opening and not a skin
MAX_SOLIDS = 40
MIN_SIDE_MM = 0.05  # a body or a cut thinner than this is not built
AXES = ("x", "y", "z")


class Rounding(BaseModel):
    model_config = ConfigDict(extra="forbid")
    vertical_mm: float = Field(default=0, ge=0, le=MAX_MM)
    top_mm: float = Field(default=0, ge=0, le=MAX_MM)


class ShellStage(BaseModel):
    model_config = ConfigDict(extra="forbid")
    wall_mm: float = Field(gt=0, le=MAX_MM)
    open: Literal["bottom", "top"] = "bottom"


class Primitive(BaseModel):
    """A box or a cylinder, joined to the part or cut out of it: the corners of the space it takes, from the envelope's lower corner."""
    model_config = ConfigDict(extra="forbid")
    op: Literal["add", "cut"]
    kind: Literal["box", "cylinder"]
    axis: Literal["x", "y", "z"] = "z"      # the axis of a cylinder; the four edges of a box that `corner_mm` rounds run along it
    lo_mm: Tuple[float, float, float]
    hi_mm: Tuple[float, float, float]
    corner_mm: float = Field(default=0, ge=0, le=MAX_MM)
    label: str = Field(default="", max_length=60)      # what it is, in a few words: said with a stage that is left out


class PartProgram(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: Literal[1] = 1
    envelope_mm: Tuple[float, float, float]
    base: Literal["box"] = "box"
    draft_deg: float = Field(default=0, ge=0, le=MAX_DRAFT_DEG)
    rounding: Rounding = Field(default_factory=Rounding)
    crown_mm: float = Field(default=0, ge=0, le=MAX_MM)
    shell: Optional[ShellStage] = None
    solids: List[Primitive] = Field(default_factory=list, max_length=MAX_SOLIDS)


Stage = Dict[str, str]


def _report(stages: Optional[List[Stage]], name: str, status: str, why: str = "") -> None:
    if stages is not None:
        stages.append({"id": name, "status": status, "why": why})


def _volume(shape) -> float:
    from OCC.Core.BRepGProp import brepgprop
    from OCC.Core.GProp import GProp_GProps

    props = GProp_GProps()
    brepgprop.VolumeProperties(shape, props)
    return float(props.Mass())


def _sound(shape) -> bool:
    """One valid solid."""
    from OCC.Core.BRepCheck import BRepCheck_Analyzer
    from OCC.Core.TopAbs import TopAbs_SOLID
    from OCC.Core.TopExp import TopExp_Explorer

    if shape is None or shape.IsNull() or not BRepCheck_Analyzer(shape).IsValid():
        return False
    solids, explorer = 0, TopExp_Explorer(shape, TopAbs_SOLID)
    while explorer.More():
        solids += 1
        explorer.Next()
    return solids == 1


def extents(shape) -> Tuple[float, float, float]:
    """The solid's size along x, y and z, measured on its true surfaces (not on a loose box around its control points)."""
    from OCC.Core.Bnd import Bnd_Box
    from OCC.Core.BRepBndLib import brepbndlib

    box = Bnd_Box()
    brepbndlib.AddOptimal(shape, box, False, False)
    x0, y0, z0, x1, y1, z1 = box.Get()
    return x1 - x0, y1 - y0, z1 - z0


def _edges(shape):
    from OCC.Core.TopAbs import TopAbs_EDGE
    from OCC.Core.TopExp import TopExp_Explorer
    from OCC.Core.TopoDS import topods

    explorer, seen = TopExp_Explorer(shape, TopAbs_EDGE), []
    while explorer.More():
        edge = topods.Edge(explorer.Current())
        if not any(edge.IsSame(other) for other in seen):
            seen.append(edge)
        explorer.Next()
    return seen


def _ends(edge) -> Tuple[Tuple[float, float, float], Tuple[float, float, float]]:
    from OCC.Core.BRep import BRep_Tool
    from OCC.Core.TopExp import topexp

    first, last = topexp.FirstVertex(edge), topexp.LastVertex(edge)
    a, b = BRep_Tool.Pnt(first), BRep_Tool.Pnt(last)
    return (a.X(), a.Y(), a.Z()), (b.X(), b.Y(), b.Z())


def _fillet(shape, edges, radius: float):
    """The shape with the edges rounded, or None when the kernel cannot round them at this radius."""
    from OCC.Core.BRepFilletAPI import BRepFilletAPI_MakeFillet

    if not edges or radius <= 0:
        return None
    try:
        fillet = BRepFilletAPI_MakeFillet(shape)
        for edge in edges:
            fillet.Add(radius, edge)
        fillet.Build()
        if not fillet.IsDone():
            return None
        rounded = fillet.Shape()
    except Exception:      # the kernel raises on a radius it cannot fit; the stage is then tried smaller, or left out
        return None
    return rounded if _sound(rounded) and 0 < _volume(rounded) < _volume(shape) else None


def _rounded(shape, pick, radius: float, asked: float, name: str, stages: Optional[List[Stage]]):
    """
    A rounding stage: at the radius given, else at half of it, else left out. `pick` chooses the edges from the shape as it is;
    `asked` is the radius the recipe states, when the body's size already made it smaller. Returns the shape and the radius used (0: none).
    """
    if radius <= 0:
        return shape, 0.0
    for attempt in (radius, radius / 2):
        rounded = _fillet(shape, pick(shape), attempt)
        if rounded is not None:
            _report(stages, name, "applied" if attempt == asked else "adjusted", "" if attempt == asked else f"Rounded at {attempt:g} mm: {asked:g} mm does not fit this body.")
            return rounded, attempt
    _report(stages, name, "left_out", f"A rounding of {asked:g} mm could not be built on this body.")
    return shape, 0.0


def _upright(shape):
    """The edges that run from the base up the sides (the corners of a box, leaning when the walls are drafted)."""
    return [edge for edge in _edges(shape) if abs(_ends(edge)[0][2] - _ends(edge)[1][2]) > 1e-6]


def _top_rim(top_z: float, crowned: bool):
    """Chooses the edges around the top: of the flat top face, or where a domed top meets the walls."""
    def pick(shape):
        from OCC.Core.BRepAdaptor import BRepAdaptor_Surface
        from OCC.Core.GeomAbs import GeomAbs_Plane, GeomAbs_Sphere
        from OCC.Core.TopAbs import TopAbs_EDGE, TopAbs_FACE
        from OCC.Core.TopExp import TopExp_Explorer
        from OCC.Core.TopoDS import topods

        faces = TopExp_Explorer(shape, TopAbs_FACE)
        while faces.More():
            face = topods.Face(faces.Current())
            surface = BRepAdaptor_Surface(face)
            kind = surface.GetType()
            is_top = kind == GeomAbs_Sphere if crowned else (kind == GeomAbs_Plane and abs(surface.Plane().Location().Z() - top_z) < 1e-6 and abs(abs(surface.Plane().Axis().Direction().Z()) - 1) < 1e-9)
            if is_top:
                rim, edges = [], TopExp_Explorer(face, TopAbs_EDGE)
                while edges.More():
                    edge = topods.Edge(edges.Current())
                    if not any(edge.IsSame(other) for other in rim):
                        rim.append(edge)
                    edges.Next()
                return rim
            faces.Next()
        return []
    return pick


def _drafted(box, angle_deg: float, base_z: float):
    """The box with its four walls leaning in by the angle, about its base. None when the kernel cannot build it."""
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface
    from OCC.Core.BRepOffsetAPI import BRepOffsetAPI_DraftAngle
    from OCC.Core.GeomAbs import GeomAbs_Plane
    from OCC.Core.gp import gp_Dir, gp_Pln, gp_Pnt
    from OCC.Core.TopAbs import TopAbs_FACE
    from OCC.Core.TopExp import TopExp_Explorer
    from OCC.Core.TopoDS import topods

    neutral = gp_Pln(gp_Pnt(0, 0, base_z), gp_Dir(0, 0, 1))
    for sign in (1.0, -1.0):       # which way a positive angle leans depends on how the kernel orients the wall: the one that takes material away is right
        try:
            draft = BRepOffsetAPI_DraftAngle(box)
            faces = TopExp_Explorer(box, TopAbs_FACE)
            while faces.More():
                face = topods.Face(faces.Current())
                surface = BRepAdaptor_Surface(face)
                if surface.GetType() == GeomAbs_Plane and abs(surface.Plane().Axis().Direction().Z()) < 1e-9:
                    draft.Add(face, gp_Dir(0, 0, 1), sign * math.radians(angle_deg), neutral)
                    if not draft.AddDone():
                        raise ValueError("draft")
                faces.Next()
            draft.Build()
            leaned = draft.Shape() if draft.IsDone() else None
        except Exception:
            leaned = None
        if leaned is not None and _sound(leaned) and _volume(leaned) < _volume(box):
            return leaned
    return None


def _body(x: float, y: float, z0: float, z1: float, draft_deg: float, vertical: float, top: float, dome: Optional[Tuple[float, float]], stages: Optional[List[Stage]]):
    """
    The body from z0 up to z1, x by y at z0, with its stages applied in order. `dome` is the sphere of a domed top (the height of its
    centre, its radius). Used for the part itself (stages reported) and, smaller by the wall, for the hollow cut out of it (not
    reported). Returns the body and what was really applied: the draft, the two radii, and the dome.
    """
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Common
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeSphere
    from OCC.Core.gp import gp_Pnt

    height = z1 - z0
    body = BRepPrimAPI_MakeBox(gp_Pnt(-x / 2, -y / 2, z0), x, y, height).Shape()
    used = {"draft": 0.0, "vertical": 0.0, "top": 0.0, "dome": None}
    lean = height * math.tan(math.radians(draft_deg))
    top_x, top_y = x, y
    if draft_deg > 0:
        leaned = _drafted(body, draft_deg, z0) if 2 * lean < 0.8 * min(x, y) else None
        if leaned is None:
            _report(stages, "draft", "left_out", f"A draft of {draft_deg:g} degrees leaves no top on a body {min(x, y):g} mm wide and {height:g} mm high." if 2 * lean >= 0.8 * min(x, y) else f"A draft of {draft_deg:g} degrees could not be built.")
        else:
            body, top_x, top_y, used["draft"] = leaned, x - 2 * lean, y - 2 * lean, draft_deg
            _report(stages, "draft", "applied")
    if vertical > 0:
        # The corners of the top are the smallest: the rounding must fit there.
        body, used["vertical"] = _rounded(body, _upright, min(vertical, 0.49 * min(top_x, top_y)), vertical, "rounding.vertical", stages)
    if dome is not None:
        centre_z, radius = dome
        try:
            common = BRepAlgoAPI_Common(body, BRepPrimAPI_MakeSphere(gp_Pnt(0, 0, centre_z), radius).Shape())
            domed = common.Shape() if common.IsDone() else None
        except Exception:
            domed = None
        if domed is not None and _sound(domed) and 0 < _volume(domed) < _volume(body):
            body, used["dome"] = domed, dome
            _report(stages, "crown", "applied")
        else:
            _report(stages, "crown", "left_out", "The domed top could not be built on this body.")
    if top > 0:
        body, used["top"] = _rounded(body, _top_rim(z1, used["dome"] is not None), top, top, "rounding.top", stages)
    return body, used


def _dome(x: float, y: float, z: float, crown: float, stages: Optional[List[Stage]]) -> Optional[Tuple[float, float]]:
    """
    The sphere of a top that is `crown` lower at the corners of the base than at its centre: its centre's height and its radius.
    A crown so deep that the sphere would cut into the base (and so change the overall size) is made as deep as fits.
    """
    if crown <= 0:
        return None
    reach = math.hypot(x / 2, y / 2)                           # from the axis to a corner of the base
    fits = min(crown, 0.9 * z, 0.98 * reach * reach / z)
    radius = (reach * reach + fits * fits) / (2 * fits)
    if fits < crown:
        _report(stages, "crown.depth", "adjusted", f"Domed by {fits:g} mm: {crown:g} mm would cut into the base of a body {z:g} mm high.")
    return z - radius, radius


def _named(primitive: Primitive, index: int) -> str:
    return primitive.label.strip() or f"{'Body' if primitive.op == 'add' else 'Cut'} {index + 1}"


def _span(primitive: Primitive, envelope: Tuple[float, float, float]) -> Optional[Tuple[List[float], List[float]]]:
    """The corners of the primitive, inside the envelope. None when nothing of it is left there."""
    lo = [max(min(a, b), 0.0) for a, b in zip(primitive.lo_mm, primitive.hi_mm)]
    hi = [min(max(a, b), side) for a, b, side in zip(primitive.lo_mm, primitive.hi_mm, envelope)]
    return (lo, hi) if all(h - l >= MIN_SIDE_MM for l, h in zip(lo, hi)) else None


def _primitive(primitive: Primitive, lo: List[float], hi: List[float]):
    """The box, or the largest cylinder along its axis, between the two corners. A box's edges along its axis are rounded when asked."""
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
    from OCC.Core.gp import gp_Ax2, gp_Dir, gp_Pnt

    size = [h - l for l, h in zip(lo, hi)]
    along = AXES.index(primitive.axis)
    across = [i for i in range(3) if i != along]
    if primitive.kind == "cylinder":
        start = [(l + h) / 2 for l, h in zip(lo, hi)]
        start[along] = lo[along]
        direction = [0.0, 0.0, 0.0]
        direction[along] = 1.0
        return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(*start), gp_Dir(*direction)), min(size[i] for i in across) / 2, size[along]).Shape()
    box = BRepPrimAPI_MakeBox(gp_Pnt(*lo), *size).Shape()
    radius = min(primitive.corner_mm, 0.49 * min(size[i] for i in across))
    if radius > 0:
        lengthwise = [edge for edge in _edges(box) if all(abs(_ends(edge)[0][i] - _ends(edge)[1][i]) < 1e-9 for i in across)]
        rounded = _fillet(box, lengthwise, radius)
        if rounded is not None:
            return rounded
    return box


def _boolean(operation, a, b):
    """The result of a boolean operation of the kernel, or None when it fails."""
    try:
        done = operation(a, b)
        return done.Shape() if done.IsDone() else None
    except Exception:
        return None


def _material_in(solid, tool) -> bool:
    """True when the solid has material inside the tool."""
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Common

    common = _boolean(BRepAlgoAPI_Common, solid, tool)
    return common is None or _volume(common) > 1e-9 * max(_volume(tool), 1e-9)      # when it cannot be told, the end is left as it is


def _opened(primitive: Primitive, lo: List[float], hi: List[float], solid) -> Tuple[List[float], List[float]]:
    """
    The corners of a cut, carried past every end beyond which the part has no material: a cut that ends exactly on a face of the part
    leaves a skin or fails in the kernel, one that runs a little past it opens cleanly. An end with material beyond it (the floor of a
    blind hole, the end of a pocket) stays where it is.
    """
    lo, hi = list(lo), list(hi)
    ends = [AXES.index(primitive.axis)] if primitive.kind == "cylinder" else [0, 1, 2]
    for axis in ends:
        for upper in (False, True):
            beyond_lo, beyond_hi = list(lo), list(hi)
            if upper:
                beyond_lo[axis], beyond_hi[axis] = hi[axis], hi[axis] + OPEN_PAST
            else:
                beyond_lo[axis], beyond_hi[axis] = lo[axis] - OPEN_PAST, lo[axis]
            if not _material_in(solid, _primitive(primitive.model_copy(update={"corner_mm": 0.0}), beyond_lo, beyond_hi)):
                if upper:
                    hi[axis] += OPEN_PAST
                else:
                    lo[axis] -= OPEN_PAST
    return lo, hi


def _tidy(solid):
    """The same solid with faces that lie in one surface merged (the seams the joins leave), when the kernel can do it soundly."""
    try:
        from OCC.Core.ShapeUpgrade import ShapeUpgrade_UnifySameDomain

        unify = ShapeUpgrade_UnifySameDomain(solid, True, True, True)
        unify.Build()
        merged = unify.Shape()
    except Exception:
        return solid
    return merged if _sound(merged) and abs(_volume(merged) - _volume(solid)) <= 1e-6 * _volume(solid) else solid


def _composed(program: PartProgram) -> Tuple[object, List[Stage]]:
    """The part put together from its bodies, with its cuts taken out, standing on z = 0 and centred on the z axis like every part here."""
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_Transform
    from OCC.Core.gp import gp_Trsf, gp_Vec

    envelope = program.envelope_mm
    stages: List[Stage] = []
    solid = None
    # The bodies are joined in the order given. One that touches nothing yet waits for the others: it may sit on a later one.
    waiting = [(index, p) for index, p in enumerate(program.solids) if p.op == "add"]
    if not waiting:
        raise ValueError("A part put together from bodies needs at least one body to add.")
    progress = True
    while waiting and progress:
        progress = False
        for index, primitive in list(waiting):
            span = _span(primitive, envelope)
            if span is None:
                _report(stages, f"add:{index}", "left_out", f"{_named(primitive, index)} has no size inside the part.")
                waiting.remove((index, primitive))
                continue
            body = _primitive(primitive, *span)
            joined = body if solid is None else _boolean(BRepAlgoAPI_Fuse, solid, body)
            if joined is not None and _sound(joined) and (solid is None or _volume(joined) >= _volume(solid) - 1e-9):
                solid, progress = joined, True
                _report(stages, f"add:{index}", "applied")
                waiting.remove((index, primitive))
    for index, primitive in waiting:
        _report(stages, f"add:{index}", "left_out", f"{_named(primitive, index)} does not touch the rest of the part.")
    if solid is None:
        raise ValueError("None of the bodies of the part could be built.")
    solid = _tidy(solid)

    for index, primitive in enumerate(program.solids):
        if primitive.op != "cut":
            continue
        span = _span(primitive, envelope)
        if span is None:
            _report(stages, f"cut:{index}", "left_out", f"{_named(primitive, index)} has no size inside the part.")
            continue
        tool = _primitive(primitive, *_opened(primitive, span[0], span[1], solid))
        cut = _boolean(BRepAlgoAPI_Cut, solid, tool)
        before = _volume(solid)
        if cut is None or not _sound(cut):
            _report(stages, f"cut:{index}", "left_out", f"{_named(primitive, index)} would cut the part in two, or could not be cut.")
        elif _volume(cut) >= before * (1 - 1e-9):
            _report(stages, f"cut:{index}", "left_out", f"{_named(primitive, index)} removes nothing: there is no material where it is.")
        elif _volume(cut) < 0.02 * before:
            _report(stages, f"cut:{index}", "left_out", f"{_named(primitive, index)} would remove the part.")
        else:
            solid = cut
            _report(stages, f"cut:{index}", "applied")

    size = extents(solid)
    if any(abs(got - side) > max(0.01, 1e-4 * side) for got, side in zip(size, envelope)):
        _report(stages, "envelope", "adjusted", f"The bodies fill {size[0]:g} x {size[1]:g} x {size[2]:g} mm of the overall {envelope[0]:g} x {envelope[1]:g} x {envelope[2]:g} mm.")
    move = gp_Trsf()
    move.SetTranslation(gp_Vec(-envelope[0] / 2, -envelope[1] / 2, 0.0))
    solid = BRepBuilderAPI_Transform(solid, move, True).Shape()
    if not _sound(solid):
        raise ValueError("The part could not be built as one valid solid.")
    return solid, stages


def build(program: PartProgram) -> Tuple[object, List[Stage]]:
    """The solid, and what became of each stage."""
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut

    x, y, z = program.envelope_mm
    if not all(MIN_MM <= side <= MAX_MM for side in (x, y, z)):
        raise ValueError(f"Each side of the overall size is between {MIN_MM:g} and {MAX_MM:g} mm.")
    if program.solids:
        if program.shell is not None or program.crown_mm > 0 or program.draft_deg > 0 or program.rounding.vertical_mm > 0 or program.rounding.top_mm > 0:
            raise ValueError("A part put together from bodies takes no draft, rounding, domed top or hollow of the whole body.")
        return _composed(program)
    stages: List[Stage] = []
    _report(stages, "base", "applied")
    solid, used = _body(x, y, 0.0, z, program.draft_deg, program.rounding.vertical_mm, program.rounding.top_mm, _dome(x, y, z, program.crown_mm, stages), stages)

    shell = program.shell
    if shell is not None:
        wall = shell.wall_mm
        slope = math.tan(math.radians(used["draft"]))
        if 2 * wall >= min(x, y) - 2 * z * slope or wall >= z:
            _report(stages, "shell", "left_out", f"A wall of {wall:g} mm leaves nothing hollow in a part {min(x, y):g} mm wide and {z:g} mm high.")
        else:
            # The same body, smaller by the wall on every side it is closed, with every stage as it was really applied to the part.
            vertical = max(used["vertical"] - wall, 0.0)
            if shell.open == "bottom":
                dome = used["dome"]
                inner_dome = (dome[0], dome[1] - wall) if dome is not None else None
                side = 2 * wall - 2 * OPEN_PAST * slope            # the hollow starts below the base, where a drafted wall is wider
                hollow, _ = _body(x - side, y - side, -OPEN_PAST, z - wall, used["draft"], vertical, max(used["top"] - wall, 0.0), inner_dome, None)
            else:
                side = 2 * wall + 2 * wall * slope                  # the hollow starts at the floor's top, where a drafted wall is narrower
                hollow, _ = _body(x - side, y - side, wall, z + OPEN_PAST, used["draft"], vertical, 0.0, None, None)
            try:
                cut = BRepAlgoAPI_Cut(solid, hollow)
                hollowed = cut.Shape() if cut.IsDone() else None
            except Exception:
                hollowed = None
            if hollowed is not None and _sound(hollowed) and 0 < _volume(hollowed) < 0.98 * _volume(solid):
                solid = hollowed
                _report(stages, "shell", "applied")
            else:
                _report(stages, "shell", "left_out", "The hollow could not be cut out of this body.")
    if not _sound(solid):
        raise ValueError("The part could not be built as one valid solid.")
    return solid, stages
