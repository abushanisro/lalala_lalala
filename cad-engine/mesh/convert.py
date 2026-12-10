"""
An STL file as a STEP file the rest of the engine reads.

An STL file is triangles only: no faces, no holes, no fillets, no units. Every later step of the engine (the part family, the
features, the stock, the costs that follow from them) reads a solid with real faces. So the part's faces are found again from
the triangles (mesh/regions.py: the plane, cylinder, cone, sphere or torus each group of triangles was cut from), the solid is
built from them (mesh/solid_builder.py), and it is written as STEP. From there an STL part goes the way a STEP part goes.

The conversion is accepted only when every check passes:

- the file is an STL file whose triangles close: every edge shared by exactly two triangles (an open mesh has no volume);
- it is a part a CAD system wrote, not a free-form skin: the faces found are no more than MAX_FACES, and no more than
  MAX_PIECES_LEFT of its triangles are pieces of curved faces that could not be rebuilt;
- the faces join into valid closed solids of the kernel, each face covering what its triangles cover;
- the solid's volume is the mesh's own, within what the triangles' flatness accounts for;
- the STEP written is read back by the kernel as the same solids.

A file that fails a check is refused with the reason (MeshRefused): a wrong solid is worse than none, as a part is costed from
what its model measures. The report says what was found and how exactly, for the part's record.

What a mesh cannot give, and the report therefore states: its unit (the numbers are read as millimetres unless the caller names
another), and the true shape of a free-form face (it stays the flat triangles it was written as, which is also all the file says).
"""
from __future__ import annotations

import logging
import os
import time
from dataclasses import dataclass, field
from typing import Any

import numpy as np

from mesh.regions import OutOfTime, Regions
from mesh.triangles import NotAMesh, looks_like_stl, read_mesh
from shared.built_solid import count, measure
from shared.error_reporting import report_failure

logger = logging.getLogger(__name__)

#: Extensions of a triangle mesh this reader takes.
MESH_EXTENSIONS = {".stl"}
#: Millimetres in one of each unit a mesh's numbers may be in. An STL file does not say which; millimetres is what CAD systems write by default.
UNITS = {"mm": 1.0, "cm": 10.0, "m": 1000.0, "in": 25.4, "ft": 304.8}
#: The most triangles read. A CAD system's export of a part holds a thousand to a hundred thousand; a file of the upload limit
#: (50 MB) holds a million, which is a scan or a sculpture, and far more than is rebuilt in the time one conversion may take.
MAX_TRIANGLES = 200_000
#: How long finding the faces may take (seconds): well inside the time the engine gives any one request before it restarts.
FACES_SECONDS = 480.0
#: The most faces a rebuilt part may have. A machined, moulded or formed part has tens to a few thousand; a scanned or sculpted
#: skin has as many faces as triangles, and nothing downstream (features, machines, cost) reads such a part meaningfully.
MAX_FACES = 6000
#: The most flat facets that may be left as pieces of curved faces that were not rebuilt (mesh/freeform.py `pieces_left`).
MAX_PIECES_LEFT = 150
#: How often the solid is built again with the faces that came out wrong made plainer. A face takes up to three steps (the curves
#: found between corners, its circles, the face itself), and one face put right can show the next.
REBUILDS = 8
#: How far the STEP read back may differ in volume from the solid written (as a share).
REREAD_VOLUME_SHARE = 2.0e-3


class MeshRefused(Exception):
    """The file is not converted. `code` is stable (for the caller's own wording), `message` says why in words."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass
class Conversion:
    """What a conversion made: the STEP file, and the report kept with the part."""
    step_path: str
    report: dict[str, Any] = field(default_factory=dict)


def _plural(n: int, one: str, many: str | None = None) -> str:
    return f"{n:,} {one if n == 1 else (many or one + 's')}"


def _too_many_pieces(left_flat: int) -> str:
    return (f"{left_flat:,} small flat pieces of the mesh belong to curved faces that could not be rebuilt (a thread, a free-form surface; up to "
            f"{MAX_PIECES_LEFT} such pieces are let through). The features found on such a part would be wrong: export the part from its CAD system as STEP.")


def build_solid(data: bytes, unit: str = "mm") -> tuple[Any, dict[str, Any]]:
    """The kernel solid of an STL file's bytes, and the report of how it was made. Raises MeshRefused with the reason."""
    if unit not in UNITS:
        raise MeshRefused("unknown_unit", f"The unit must be one of {', '.join(UNITS)}.")
    if not looks_like_stl(data):
        raise MeshRefused("not_stl", "The file is not an STL file.")
    try:
        mesh = read_mesh(data, scale=UNITS[unit])
    except NotAMesh as refused:
        raise MeshRefused("unreadable", refused.args[0]) from None
    triangles = len(mesh.triangles)
    if triangles > MAX_TRIANGLES:
        raise MeshRefused("too_many_triangles", f"The mesh has {triangles:,} triangles; up to {MAX_TRIANGLES:,} are read. Export it more coarsely, or export the part as STEP.")
    if not mesh.closed:
        found = []
        if mesh.open_edges:
            found.append(f"{_plural(mesh.open_edges, 'edge')} with a triangle on one side only")
        if mesh.crowded_edges:
            found.append(f"{_plural(mesh.crowded_edges, 'edge')} shared by more than two triangles")
        raise MeshRefused("not_closed", f"The mesh is not a closed skin ({' and '.join(found)}), so it has no volume to cost a part from. "
                                        "Export the part again as a solid (watertight) STL, or as STEP.")
    if not any(volume > 0.0 for volume in mesh.skin_volumes):
        raise MeshRefused("no_volume", "The mesh encloses no volume.")

    regions = Regions(mesh, deadline=time.monotonic() + FACES_SECONDS)
    try:
        faces = regions.find()
    except OutOfTime:
        raise MeshRefused("too_slow", f"The mesh's faces were not all found within {FACES_SECONDS / 60:.0f} minutes: it has more small curved pieces than are rebuilt. "
                                      "Export the part more coarsely, or export it as STEP.") from None
    from mesh.freeform import free_faces, pieces_left         # the kernel is loaded only when there is something to build
    from mesh.solid_builder import SolidBuilder, Unbuildable
    # Flat facets that bend gently into one another, on no face that was understood, are one free-form face each (a thread's
    # flank, a styled skin) where a smooth surface passes through them: mesh/freeform.py.
    faces, free_form = free_faces(regions, faces)
    # What no surface could be laid through stays flat triangles, each a face of its own. A few are harmless (the sliver where a
    # blend runs out). Hundreds are a thread or a styled skin that was not understood, and every one of them would be counted
    # afterwards as a flat face of the part and an edge to deburr: the part's features, and its cost, would be wrong.
    left_flat = pieces_left(regions, faces)
    if left_flat > MAX_PIECES_LEFT:
        raise MeshRefused("free_form", _too_many_pieces(left_flat))
    if len(faces) > MAX_FACES:
        raise MeshRefused("free_form", f"The mesh is a free-form shape: {len(faces):,} pieces of it lie on no face that could be found (up to {MAX_FACES:,} "
                                       "faces are rebuilt). A scanned or sculpted mesh has no faces to find features on; export the part from its CAD system as STEP.")
    # A face can come out wrong where the faces round it were not all understood (a sliver of a blend read as a cone, an edge
    # laid along a curve two surfaces share far from where their triangles meet), or where the kernel does not accept what is
    # true (a countersink's round rim that just touches the straight edge of its plate). Such a face is put right by building
    # it more plainly, and the solid is built again: first the curves found between corners as the triangles' own straight
    # edges, then its circles too, then, if it is still wrong, the face itself as the flat facets it was written as. What
    # cannot be put right is refused below.
    straight: set[tuple[int, int]] = set()
    plainer = 0
    try:
        for _ in range(REBUILDS):
            builder = SolidBuilder(regions, faces, straight)
            built = builder.build()
            if not built.wrong_faces:
                break
            flattened, changed = [], False
            for index in built.wrong_faces:
                doubted = ([name for name in builder.round_chains(index, found_only=True) if name not in straight]
                           or [name for name in builder.round_chains(index, found_only=False) if name not in straight])
                if doubted:
                    straight.update(doubted)
                    changed = True
                elif faces[index].surface.kind != "plane":
                    flattened.append(index)
            if not changed and not flattened:
                break
            plainer += len(built.wrong_faces)
            if flattened:
                gone = set(flattened)
                faces = [face for index, face in enumerate(faces) if index not in gone] + [regions.flat(f) for index in flattened for f in faces[index].facets]
    except Unbuildable as why:
        raise MeshRefused("not_a_solid", f"The faces found in the mesh do not make a solid: {why.args[0]}.") from None
    except Exception:  # noqa: BLE001 a kernel refusal is a finding, not a crash
        # The kernel's own text can hold internals: it goes to the log under an id, and the caller gets the id.
        raise MeshRefused("not_a_solid", f"The faces found in the mesh could not be built into a solid. {report_failure('Building the solid from the mesh', logger)}") from None
    kinds: dict[str, int] = {}
    for face in faces:
        kinds[face.surface.kind] = kinds.get(face.surface.kind, 0) + 1
    # Faces made plainer are flat triangles again: the same bound holds for what the solid is finally made of.
    left_flat = pieces_left(regions, faces)
    if left_flat > MAX_PIECES_LEFT:
        raise MeshRefused("free_form", _too_many_pieces(left_flat))

    measured = measure(built.shape)
    mesh_volume = float(sum(mesh.skin_volumes))
    # Between a round face and the flat triangles it was cut into lies a sliver of volume: no more than each triangle's area
    # times how deep its middle lies under the face. The solid may differ from the mesh by that, and by nothing else.
    slack = 0.0
    for face in faces:
        if face.surface.kind == "free":
            slack += face.slack
        elif face.surface.kind != "plane":
            # no piece counts for more than a piece of this face can lie deep: a flat taken for part of a round face would
            # otherwise allow for the very volume it adds
            deep = np.minimum(np.abs(face.surface.distance(regions.probe[face.facets])), 4.0 * regions.regular_depth(face.surface, face.facets))
            slack += float((regions.area[face.facets] * deep).sum())
    allowed = 1.5 * slack + 1.0e-6 * abs(mesh_volume)
    problems = []
    if not measured["valid"]:
        problems.append("the kernel does not accept it as valid")
    if measured["solids"] != built.bodies:
        problems.append(f"{_plural(measured['solids'], 'solid')} for {_plural(built.bodies, 'body', 'bodies')}")
    if measured["open_boundaries"]:
        problems.append(f"{_plural(measured['open_boundaries'], 'open boundary', 'open boundaries')}")
    if built.wrong_faces:
        problems.append(f"{_plural(len(built.wrong_faces), 'face')} not covering what its triangles cover")
    if abs(measured["volume_mm3"] - mesh_volume) > allowed:
        problems.append(f"a volume of {measured['volume_mm3']:.3f} mm3 against the mesh's {mesh_volume:.3f}")
    if problems:
        logger.warning("mesh conversion refused: %s", problems)
        raise MeshRefused("not_a_solid", f"The faces found in the mesh do not make the solid the mesh encloses: {'; '.join(problems)}.")

    area = float(mesh.areas.sum())
    curved_area = float(sum(regions.area[face.facets].sum() for face in faces if face.surface.kind != "plane"))
    report = {
        "format": "stl",
        "unit": unit,
        "triangles": triangles,
        "faces": len(faces),
        "faces_by_kind": dict(sorted(kinds.items())),
        "edges_by_kind": dict(sorted(built.edges.items())),
        "bodies": built.bodies,
        "cavities": built.cavities,
        "curved_area_share": round(curved_area / area, 4) if area > 0.0 else 0.0,
        "volume_mm3": round(measured["volume_mm3"], 4),
        "mesh_volume_mm3": round(mesh_volume, 4),
        "area_mm2": round(measured["area_mm2"], 4),
        "box_mm": [round(v, 4) for v in measured["box_mm"]],
        "max_tolerance_mm": round(measured["max_tolerance_mm"], 6),
        "chord_edge_mm": round(built.worst_chord_mm, 6),
        "faces_made_plainer": plainer,
        "pieces_left_flat": left_flat,
        "precision_mm": float(f"{mesh.precision:.3g}"),
        "gaps_closed_mm": float(f"{mesh.stitched:.3g}"),
        "slits_closed": mesh.filled,
        "triangles_turned": mesh.flipped,
        "triangles_dropped": mesh.dropped,
        "plain_volume_mm3": measured["plain_volume_mm3"],
    }
    return built.shape, report


def write_step(shape, step_path: str, name: str) -> None:
    from OCC.Core.IFSelect import IFSelect_RetDone
    from OCC.Core.Interface import Interface_Static
    from OCC.Core.STEPControl import STEPControl_AsIs, STEPControl_Writer

    writer = STEPControl_Writer()
    Interface_Static.SetCVal("write.step.schema", "AP214IS")
    Interface_Static.SetCVal("write.step.unit", "MM")
    Interface_Static.SetCVal("write.step.product.name", name[:120] or "part")
    if writer.Transfer(shape, STEPControl_AsIs) != IFSelect_RetDone or writer.Write(step_path) != IFSelect_RetDone:
        raise MeshRefused("step_not_written", "The solid was built but could not be written as STEP.")


def read_back(step_path: str) -> dict[str, Any]:
    """The STEP as the kernel reads it back: what every later step of the engine will see."""
    from OCC.Core.BRepCheck import BRepCheck_Analyzer
    from OCC.Core.BRepGProp import brepgprop
    from OCC.Core.GProp import GProp_GProps
    from OCC.Core.IFSelect import IFSelect_RetDone
    from OCC.Core.STEPControl import STEPControl_Reader
    from OCC.Core.TopAbs import TopAbs_FACE, TopAbs_SOLID

    reader = STEPControl_Reader()
    if reader.ReadFile(step_path) != IFSelect_RetDone:
        raise MeshRefused("step_not_read", "The STEP written could not be read back.")
    reader.TransferRoots()
    shape = reader.OneShape()
    volume = GProp_GProps()
    brepgprop.VolumeProperties(shape, volume)
    return {"valid": bool(BRepCheck_Analyzer(shape).IsValid()), "solids": count(shape, TopAbs_SOLID), "faces": count(shape, TopAbs_FACE), "plain_volume_mm3": volume.Mass()}


def convert_to_step(source_path: str, step_path: str, name: str = "", unit: str = "mm") -> Conversion:
    """Converts an STL file to STEP. Returns the conversion with its report; raises MeshRefused (with the reason) where the file
    is not one that can be converted truthfully."""
    started = time.time()
    with open(source_path, "rb") as source:
        data = source.read()
    shape, report = build_solid(data, unit)
    write_step(shape, step_path, name or os.path.splitext(os.path.basename(source_path))[0])
    back = read_back(step_path)
    plain = report.pop("plain_volume_mm3")
    if not back["valid"] or back["solids"] != report["bodies"] or back["faces"] < report["faces"] or abs(back["plain_volume_mm3"] - plain) > REREAD_VOLUME_SHARE * max(abs(plain), 1.0e-9):
        try:
            os.unlink(step_path)
        except OSError:
            pass
        raise MeshRefused("reread_differs", f"The STEP written does not read back as the solid built ({back['solids']} solids, {back['faces']} faces, "
                                            f"{'valid' if back['valid'] else 'not valid'}, volume {back['plain_volume_mm3']:.2f} against {plain:.2f} mm3).")
    report.update({"step_bytes": os.path.getsize(step_path), "seconds": round(time.time() - started, 2)})
    return Conversion(step_path=step_path, report=report)
