"""
Assembly structure of a STEP file, read through OpenCascade XDE.

STEP stores an assembly as part *definitions* plus *instances* that reference them. Reading the file as one merged
shape (shared/services.py StepReader) loses that, so repeated parts cannot be counted. This module keeps it:
instances of the same definition under one parent collapse into one node with a quantity, like a BOM line, and each
distinct part definition is returned once, so it is measured and analysed once however many times it is used.

A product is one part, whatever its shape is made of. Some CAD systems write a part as several bodies in representations of
their own (a sheet-metal part as its solid, and beside it a set of loose surfaces). The kernel hands those bodies back as
if they were the components of an assembly, each named after the kind of shape it is ("SOLID", "COMPOUND"). They are not
components: no part of the file is placed inside another. Such a product is read as one part, made of its solid bodies.
"""
from __future__ import annotations

import os
import re
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Set

from OCC.Core.BRep import BRep_Builder
from OCC.Core.IFSelect import IFSelect_RetDone
from OCC.Core.Interface import Interface_Static
from OCC.Core.STEPCAFControl import STEPCAFControl_Reader
from OCC.Core.STEPControl import STEPControl_AsIs, STEPControl_Writer
from OCC.Core.TCollection import TCollection_AsciiString
from OCC.Core.TDF import TDF_Label, TDF_LabelSequence, TDF_Tool
from OCC.Core.TDocStd import TDocStd_Document
from OCC.Core.TopAbs import TopAbs_FACE, TopAbs_SOLID
from OCC.Core.TopExp import TopExp_Explorer
from OCC.Core.TopoDS import TopoDS_Compound, TopoDS_Shape
from OCC.Core.XCAFDoc import XCAFDoc_DocumentTool

from shared.exceptions import StepReadError, StepWriteError

# Real product trees are a few levels deep; this stops a malformed or hostile file from exhausting the recursion limit.
MAX_DEPTH = 64

# What the kernel calls a shape that has no product of its own: the kind of shape it is, in the order of its shape types.
BODY_NAMES = ("COMPOUND", "COMPSOLID", "SOLID", "SHELL", "FACE", "WIRE", "EDGE", "VERTEX")
# A product a file itself names like that (a kernel that writes an unnamed part names it "SOLID") is a product, not a body.
_PRODUCT_NAME = re.compile(rb"=\s*PRODUCT\s*\(\s*'(" + "|".join(BODY_NAMES).encode() + rb")'")


@dataclass
class Node:
    definition: str  # document-unique id (label entry, with the file prefix) of the definition this node instances
    name: str
    # "part", "assembly", "empty_assembly" (an assembly with no components), or "specification": a product listed by name only,
    # with no solid and no surface (a CAD system's specification, requirement or note item: NX writes it as a placement and nothing
    # else). It is a line of the bill of materials with nothing to make, measure or draw, so it has no shape and no file of its own.
    kind: str
    quantity: int = 1
    children: List["Node"] = field(default_factory=list)  # empty unless kind == "assembly"
    # Where each instance sits in its parent's frame: 12 numbers per instance, the rotation (row by row: r11 r12 r13 r21 ... r33)
    # then the translation (tx ty tz), in mm. One entry per instance, so `len(placements) == quantity` for a node read from a file.
    placements: List[List[float]] = field(default_factory=list)


@dataclass
class Assembly:
    roots: List[Node]
    shapes: Dict[str, TopoDS_Shape]  # part definition id -> its shape (kind == "part" only, one per definition)


def read_assembly(step_path: str, prefix: str = "") -> Assembly:
    """`prefix` keeps definition ids unique when several files are read together."""
    if not os.path.exists(step_path):
        raise StepReadError(f"STEP file does not exist: {step_path}")

    doc = TDocStd_Document("emithran-assembly")
    reader = STEPCAFControl_Reader()
    reader.SetNameMode(True)
    if reader.ReadFile(step_path) != IFSelect_RetDone:
        raise StepReadError("Failed to read STEP file")
    if not reader.Transfer(doc):
        raise StepReadError("Failed to transfer STEP file to the assembly document")

    tool = XCAFDoc_DocumentTool.ShapeTool(doc.Main())
    shapes: Dict[str, TopoDS_Shape] = {}
    products_named_as_bodies = _products_named_as_bodies(step_path)

    def entry(label: TDF_Label) -> str:
        text = TCollection_AsciiString()
        TDF_Tool.Entry(label, text)
        return f"{prefix}{text.ToCString()}"

    def build(label: TDF_Label, depth: int) -> Node:
        if depth > MAX_DEPTH:
            raise StepReadError(f"Assembly nested deeper than {MAX_DEPTH} levels")
        definition = TDF_Label()
        if tool.IsReference(label):
            tool.GetReferredShape(label, definition)
        else:
            definition = label
        key = entry(definition)
        name = definition.GetLabelName() or key

        if not tool.IsAssembly(definition):
            shape = tool.GetShape(definition)
            if shape is None or shape.IsNull() or not (_holds(shape, TopAbs_SOLID) or _holds(shape, TopAbs_FACE)):
                return Node(key, name, "specification")
            shapes.setdefault(key, shape)
            return Node(key, name, "part")

        components = TDF_LabelSequence()
        tool.GetComponents(definition, components)
        if components.Length() == 0:
            return Node(key, name, "empty_assembly")

        bodies = _bodies(tool, components, products_named_as_bodies)
        if bodies is not None:
            # One product whose shape came back as several bodies: one part, never an assembly of "SOLID" and "COMPOUND".
            shapes.setdefault(key, _part_shape(bodies, name))
            return Node(key, name, "part")

        children: List[Node] = []
        by_definition: Dict[str, Node] = {}
        for i in range(1, components.Length() + 1):
            component = components.Value(i)
            child = build(component, depth + 1)
            placement = _placement(tool, component)
            if child.definition in by_definition:
                by_definition[child.definition].quantity += 1
                by_definition[child.definition].placements.append(placement)
            else:
                child.placements.append(placement)
                by_definition[child.definition] = child
                children.append(child)
        return Node(key, name, "assembly", children=children)

    free = TDF_LabelSequence()
    tool.GetFreeShapes(free)
    if free.Length() == 0:
        raise StepReadError("STEP file contains no shapes")
    return Assembly([build(free.Value(i), 0) for i in range(1, free.Length() + 1)], shapes)


def _placement(tool, label: TDF_Label) -> List[float]:
    """The instance's own location (its transformation inside its parent), as the 12 numbers Node.placements holds."""
    return placement_numbers(tool.GetLocation(label).Transformation())


def placement_numbers(trsf) -> List[float]:
    """A transformation as 12 numbers: its matrix row by row, then its translation in mm. The kernel's matrix already carries
    the scale factor of a mirrored or scaled placement (gp_Trsf.Value), so nothing is multiplied in again."""
    return [round(trsf.Value(r, c), 9) for r in (1, 2, 3) for c in (1, 2, 3)] + [round(trsf.Value(r, 4), 6) for r in (1, 2, 3)]


def _products_named_as_bodies(step_path: str) -> Set[str]:
    """The names among BODY_NAMES that a product of the file really carries: a label of that name is then a product."""
    with open(step_path, "rb") as handle:
        return {found.group(1).decode() for found in _PRODUCT_NAME.finditer(handle.read())}


def _holds(shape: TopoDS_Shape, kind) -> bool:
    return TopExp_Explorer(shape, kind).More()


def _bodies(tool, components: TDF_LabelSequence, products_named_as_bodies: Set[str]) -> Optional[List[TopoDS_Shape]]:
    """
    The shapes of the components, as they sit in their product, when every one of them is a body of that product and not a
    product of its own: it is not an assembly, and it carries the name the kernel gives a shape nobody named (the kind of
    shape it is), which no product of the file has. None as soon as one component is a product: the label is an assembly.
    """
    bodies: List[TopoDS_Shape] = []
    for i in range(1, components.Length() + 1):
        component, body = components.Value(i), TDF_Label()
        if not tool.IsReference(component) or not tool.GetReferredShape(component, body) or tool.IsAssembly(body):
            return None
        shape = tool.GetShape(component)
        if shape is None or shape.IsNull():
            return None
        kind, name = int(shape.ShapeType()), body.GetLabelName()
        if kind >= len(BODY_NAMES) or name != BODY_NAMES[kind] or name in products_named_as_bodies:
            return None
        bodies.append(shape)
    return bodies


def _part_shape(bodies: List[TopoDS_Shape], name: str) -> TopoDS_Shape:
    """
    The shape of a part given as several bodies: its solid bodies. Loose surfaces written beside a solid are not what is
    made, and are left out: kept, they would be measured as area the part does not have. A part with no solid body at all
    is its surfaces, as a part of one surface body is. One with neither has nothing to measure or to make.
    """
    kept = [body for body in bodies if _holds(body, TopAbs_SOLID)] or [body for body in bodies if _holds(body, TopAbs_FACE)]
    if not kept:
        raise StepReadError(f"Part '{name}' has no solid and no surface")
    if len(kept) == 1:
        return kept[0]
    whole, builder = TopoDS_Compound(), BRep_Builder()
    builder.MakeCompound(whole)
    for body in kept:
        builder.Add(whole, body)
    return whole


def part_totals(roots: List[Node]) -> Dict[str, int]:
    """Total quantity of every part definition: quantities multiply down each path of the tree."""
    totals: Dict[str, int] = {}

    def walk(node: Node, factor: int) -> None:
        factor *= node.quantity
        if node.kind == "part":
            totals[node.definition] = totals.get(node.definition, 0) + factor
        for child in node.children:
            walk(child, factor)

    for root in roots:
        walk(root, 1)
    return totals


def write_step(shape: TopoDS_Shape, path: str) -> None:
    """
    Writes a shape as a STEP file: its faces with their surfaces and their edges with their 3D curves.

    The kernel's writer also writes, by default, every edge a second and a third time as a 2D curve on each of the two surfaces it
    lies between. That copy says nothing the surfaces and the 3D curves do not (a reader works it out again), and most CAD systems
    leave it out. Written, it made one part of a 23 MB assembly a 50 MB file of its own, over the limit a part's file may have, and
    the whole import was refused for it. It is left out: the same part is then 17 MB, with the same volume, area and size read back.
    """
    if shape.IsNull():
        raise StepWriteError("Cannot write a null shape")
    # The kernel keeps this setting for the whole process, so it is given before every write, whatever was written before.
    Interface_Static.SetIVal("write.surfacecurve.mode", 0)
    writer = STEPControl_Writer()
    if writer.Transfer(shape, STEPControl_AsIs) != IFSelect_RetDone:
        raise StepWriteError("Failed to transfer the shape to the STEP model")
    if writer.Write(path) != IFSelect_RetDone:
        raise StepWriteError(f"Failed to write STEP file: {path}")
    if not os.path.exists(path) or os.path.getsize(path) == 0:
        raise StepWriteError(f"STEP file was not created: {path}")
