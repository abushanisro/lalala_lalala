"""STL meshes are converted to STEP: mesh/triangles.py (the mesh), mesh/regions.py (its faces), mesh/solid_builder.py (the solid) and
mesh/convert.py (the checks).

Each part is built here with the kernel, so its true faces and volume are known; it is written as STL with the kernel's own mesher
(what a CAD system's export is: the triangles' corners on the true faces, stored as 32 bit numbers), read back, and compared with
what it was written from. No customer file is in the repository: to run the conversion on real files, point MESH_SAMPLES at a
directory of .stl files (the last test).
"""
import json
import math
import os
import struct

os.environ.setdefault("NODE_ENV", "development")
os.environ["LOG_LEVEL"] = "WARNING"

import numpy as np  # noqa: E402
import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from OCC.Core.BRep import BRep_Builder  # noqa: E402
from OCC.Core.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Surface  # noqa: E402
from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse  # noqa: E402
from OCC.Core.BRepCheck import BRepCheck_Analyzer  # noqa: E402
from OCC.Core.BRepFilletAPI import BRepFilletAPI_MakeChamfer, BRepFilletAPI_MakeFillet  # noqa: E402
from OCC.Core.BRepGProp import brepgprop  # noqa: E402
from OCC.Core.BRepMesh import BRepMesh_IncrementalMesh  # noqa: E402
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCone, BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakeSphere, BRepPrimAPI_MakeTorus  # noqa: E402
from OCC.Core.GeomAbs import GeomAbs_Circle  # noqa: E402
from OCC.Core.GProp import GProp_GProps  # noqa: E402
from OCC.Core.StlAPI import StlAPI_Writer  # noqa: E402
from OCC.Core.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_SOLID  # noqa: E402
from OCC.Core.TopExp import TopExp_Explorer  # noqa: E402
from OCC.Core.TopoDS import TopoDS_Compound, topods  # noqa: E402
from OCC.Core.gp import gp_Ax2, gp_Dir, gp_Pnt  # noqa: E402

import main  # noqa: E402
import machined_parts as parts  # noqa: E402
import mesh.convert as convert  # noqa: E402
from mesh.convert import MeshRefused, build_solid, convert_to_step, read_back  # noqa: E402
from mesh.regions import Regions  # noqa: E402
from mesh.triangles import looks_like_stl, read_mesh  # noqa: E402

AUTH = {"X-API-Key": main._CAD_API_KEY}
KINDS = {0: "plane", 1: "cylinder", 2: "cone", 3: "sphere", 4: "torus"}
#: How finely a part is cut into triangles (the chord's height in mm, the turn between two triangles in radians): a fine export, the
#: engine's own, and a coarse one.
FINE, USUAL, COARSE = (0.02, 0.2), (0.1, 0.5), (0.5, 0.8)
TRIANGLE = np.dtype([("normal", "<f4", 3), ("points", "<f4", (3, 3)), ("unused", "<u2")])


def stl_of(shape, cut=USUAL, text=False, tmp=None) -> bytes:
    """The shape as an STL file's bytes. The shape must be freshly made: the kernel keeps the first mesh it is given."""
    import tempfile
    BRepMesh_IncrementalMesh(shape, cut[0], False, cut[1], True).Perform()
    writer = StlAPI_Writer()
    writer.SetASCIIMode(text)
    with tempfile.NamedTemporaryFile(suffix=".stl", delete=False) as out:
        path = out.name
    try:
        writer.Write(shape, path)
        with open(path, "rb") as written:
            return written.read()
    finally:
        os.unlink(path)


def changed(stl: bytes, change) -> bytes:
    """A binary STL with its triangles put through `change`."""
    count = struct.unpack("<I", stl[80:84])[0]
    triangles = change(np.frombuffer(stl, dtype=TRIANGLE, count=count, offset=84).copy())
    return stl[:80] + struct.pack("<I", len(triangles)) + triangles.tobytes()


def without_one_side(stl: bytes) -> bytes:
    """A binary STL of a box with the two triangles of one of its sides left out: a hole with four open edges round it."""
    def drop(triangles):
        normals = np.cross(triangles["points"][:, 1] - triangles["points"][:, 0], triangles["points"][:, 2] - triangles["points"][:, 0])
        return triangles[~(normals[:, 2] > 0)]
    return changed(stl, drop)


def faces_of(shape) -> dict:
    found = {}
    explorer = TopExp_Explorer(shape, TopAbs_FACE)
    while explorer.More():
        kind = KINDS.get(BRepAdaptor_Surface(topods.Face(explorer.Current())).GetType(), "other")
        found[kind] = found.get(kind, 0) + 1
        explorer.Next()
    return found


def volume_of(shape) -> float:
    properties = GProp_GProps()
    brepgprop.VolumeProperties(shape, properties, 1.0e-7)
    return properties.Mass()


def found_in(stl: bytes) -> dict:
    """The kinds of face found in a mesh, counted."""
    found = {}
    for face in Regions(read_mesh(stl)).find():
        found[face.surface.kind] = found.get(face.surface.kind, 0) + 1
    return found


def with_edges(shape, wanted, make, size):
    """The shape with a fillet or a chamfer on each edge `wanted` picks."""
    maker = make(shape)
    seen = []
    explorer = TopExp_Explorer(shape, TopAbs_EDGE)
    while explorer.More():
        edge = topods.Edge(explorer.Current())
        if not any(edge.IsSame(other) for other in seen) and wanted(BRepAdaptor_Curve(edge)):
            seen.append(edge)
            maker.Add(size, edge)
        explorer.Next()
    return maker.Shape()


def filleted_block():
    """A 60 x 40 x 20 block with every edge rounded 3: twelve quarter cylinders and eight ball corners between six flats."""
    return with_edges(BRepPrimAPI_MakeBox(60, 40, 20).Shape(), lambda curve: True, BRepFilletAPI_MakeFillet, 3.0)


def countersunk_block():
    """A block with a Ø6 hole countersunk to Ø14 and a ball-nosed dimple R6 in its top."""
    block = BRepPrimAPI_MakeBox(60, 40, 12).Shape()
    block = BRepAlgoAPI_Cut(block, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(20, 20, -1), gp_Dir(0, 0, 1)), 3.0, 20).Shape()).Shape()
    block = BRepAlgoAPI_Cut(block, BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(20, 20, 8), gp_Dir(0, 0, 1)), 3.0, 7.0, 4.0).Shape()).Shape()
    return BRepAlgoAPI_Cut(block, BRepPrimAPI_MakeSphere(gp_Pnt(45, 20, 12), 6.0).Shape()).Shape()


def shaft_with_fillet():
    """A Ø20 x 30 shaft with a Ø40 x 10 collar and an R3 fillet between them: a torus."""
    shaft = BRepAlgoAPI_Fuse(BRepPrimAPI_MakeCylinder(10, 30).Shape(), BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(0, 0, 30), gp_Dir(0, 0, 1)), 20, 10).Shape()).Shape()
    at_the_step = lambda curve: curve.GetType() == GeomAbs_Circle and abs(curve.Circle().Radius() - 10) < 1e-6 and abs(curve.Circle().Location().Z() - 30) < 1e-6
    return with_edges(shaft, at_the_step, BRepFilletAPI_MakeFillet, 3.0)


def tube_with_both_end_edges_chamfered():
    """A Ø40 tube with a Ø20 bore, 30 long, the inner and the outer edge of one end chamfered 2 x 45 degrees. Seen in section that end
    is chamfer, flat, chamfer: four corners that mirror each other, which always lie on one circle."""
    tube = BRepAlgoAPI_Cut(BRepPrimAPI_MakeCylinder(20, 30).Shape(), BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(0, 0, -1), gp_Dir(0, 0, 1)), 10, 32).Shape()).Shape()
    at_the_top = lambda curve: curve.GetType() == GeomAbs_Circle and abs(curve.Circle().Location().Z() - 30) < 1e-6
    return with_edges(tube, at_the_top, BRepFilletAPI_MakeChamfer, 2.0)


class TestTheFile:
    def test_a_binary_file_is_known_by_its_length_and_a_text_file_by_its_first_facet(self):
        box = BRepPrimAPI_MakeBox(10, 20, 30).Shape
        assert looks_like_stl(stl_of(box())) and looks_like_stl(stl_of(box(), text=True))
        assert not looks_like_stl(b"ISO-10303-21;\nHEADER;\n" + b" " * 200)
        assert not looks_like_stl(b"solid nothing here\n")

    def test_corners_written_once_per_triangle_are_joined_into_a_closed_skin(self):
        mesh = read_mesh(stl_of(BRepPrimAPI_MakeBox(10, 20, 30).Shape()))
        assert (len(mesh.triangles), len(mesh.points), mesh.closed, len(mesh.skins)) == (12, 8, True, 1)
        assert mesh.skin_volumes[0] == pytest.approx(6000.0)

    def test_a_text_file_reads_as_the_binary_one_does(self):
        text = read_mesh(stl_of(parts.plate_with_holes(), text=True))
        binary = read_mesh(stl_of(parts.plate_with_holes()))
        assert len(text.triangles) == len(binary.triangles) and text.closed
        assert sum(text.skin_volumes) == pytest.approx(sum(binary.skin_volumes), rel=1e-6)

    def test_a_mesh_written_inside_out_or_with_mixed_winding_is_turned_to_face_outwards(self):
        stl = stl_of(parts.plate_with_holes())

        def inside_out(triangles):
            triangles["points"] = triangles["points"][:, ::-1, :]
            return triangles

        def every_second(triangles):
            triangles["points"][::2] = triangles["points"][::2, ::-1, :]
            return triangles

        true = sum(read_mesh(stl).skin_volumes)
        for turned in (changed(stl, inside_out), changed(stl, every_second)):
            mesh = read_mesh(turned)
            assert mesh.flipped > 0 and sum(mesh.skin_volumes) == pytest.approx(true)

    def test_a_missing_triangle_is_put_back(self):
        # three open edges in a ring are one triangle that was left out: there is one way to close them, and it changes no shape
        mesh = read_mesh(changed(stl_of(BRepPrimAPI_MakeBox(10, 20, 30).Shape()), lambda triangles: triangles[:-1]))
        assert mesh.closed and mesh.filled == 1 and mesh.skin_volumes[0] == pytest.approx(6000.0)

    def test_a_hole_in_the_skin_leaves_open_edges_that_are_counted(self):
        mesh = read_mesh(without_one_side(stl_of(BRepPrimAPI_MakeBox(10, 20, 30).Shape())))
        assert not mesh.closed and mesh.open_edges == 4 and mesh.filled == 0

    def test_a_slit_between_two_faces_cut_into_triangles_apart_is_closed(self):
        # one face's edge runs corner to corner; its neighbour has a corner of its own half way along it
        def split_one_edge(triangles):
            points = triangles["points"]
            first = points[0]
            half = (first[0] + first[1]) / 2.0
            two = np.zeros(2, dtype=triangles.dtype)
            two["points"][0] = [first[0], half, first[2]]
            two["points"][1] = [half, first[1], first[2]]
            return np.concatenate([two, triangles[1:]])

        box = stl_of(BRepPrimAPI_MakeBox(10, 20, 30).Shape())
        mesh = read_mesh(changed(box, split_one_edge))
        assert mesh.closed and mesh.filled == 1 and mesh.skin_volumes[0] == pytest.approx(6000.0)

    def test_the_numbers_are_multiplied_by_the_unit(self):
        inch = read_mesh(stl_of(BRepPrimAPI_MakeBox(1, 2, 3).Shape()), scale=25.4)
        assert inch.skin_volumes[0] == pytest.approx(6.0 * 25.4 ** 3)


class TestTheFacesFound:
    @pytest.mark.parametrize("cut", [FINE, USUAL, COARSE])
    @pytest.mark.parametrize("make", [
        lambda: BRepPrimAPI_MakeBox(30, 20, 10).Shape(), lambda: BRepPrimAPI_MakeCylinder(10, 30).Shape(), lambda: BRepPrimAPI_MakeCone(10, 4, 20).Shape(),
        lambda: BRepPrimAPI_MakeSphere(12).Shape(), lambda: BRepPrimAPI_MakeTorus(20, 5).Shape(),
        parts.block_with_pocket, parts.plate_with_holes, parts.stepped_shaft_with_cross_holes_and_keyway, parts.hex_bar_with_bore, parts.bushing,
        parts.shaft_with_d_bore, parts.plate_with_counterbored_hole, parts.spindle, parts.plate_with_hub, filleted_block, countersunk_block, shaft_with_fillet,
    ], ids=["box", "cylinder", "cone", "sphere", "torus", "pocket", "plate with holes", "shaft with cross holes", "hexagon bar", "bushing", "D bore",
            "counterbore", "spindle", "plate with hub", "filleted block", "countersink and dimple", "shaft with fillet"])
    def test_every_face_of_the_part_is_found_as_the_kind_it_is(self, make, cut):
        assert found_in(stl_of(make(), cut)) == faces_of(make())

    def test_a_hexagon_stays_six_flats(self):
        # its corners lie on a circle too, but its sides turn 60 degrees from one to the next: no CAD system cuts a round face that coarsely
        assert found_in(stl_of(parts.hex_bar_with_bore())) == {"plane": 8, "cylinder": 1}

    def test_a_flat_milled_on_a_bore_stays_a_flat(self):
        # the flat's four corners are on the bore's cylinder, but its middle lies far deeper under it than any strip of the bore
        assert found_in(stl_of(parts.shaft_with_d_bore()))["plane"] == 3

    def test_an_end_chamfered_on_its_inner_and_outer_edge_is_not_read_as_a_torus(self):
        found = found_in(stl_of(tube_with_both_end_edges_chamfered()))
        assert found == faces_of(tube_with_both_end_edges_chamfered()) == {"cylinder": 2, "cone": 2, "plane": 2}

    def test_the_cylinder_found_is_the_one_the_part_has(self):
        faces = Regions(read_mesh(stl_of(parts.bushing(od=30.0, bore=18.0, length=25.0), COARSE))).find()
        radii = sorted(round(face.surface.radius, 5) for face in faces if face.surface.kind == "cylinder")
        assert radii == [9.0, 15.0]
        bore = next(face for face in faces if face.surface.kind == "cylinder" and face.surface.radius < 10)
        assert bore.inward   # a hole: the part's material is outside the cylinder


class TestTheSolid:
    @pytest.mark.parametrize("make", [parts.plate_with_holes, parts.stepped_shaft_with_cross_holes_and_keyway, filleted_block, countersunk_block, shaft_with_fillet],
                             ids=["plate with holes", "shaft with cross holes", "filleted block", "countersink and dimple", "shaft with fillet"])
    def test_the_solid_built_is_valid_and_has_the_true_faces_and_volume(self, make):
        shape, report = build_solid(stl_of(make()))
        assert BRepCheck_Analyzer(shape).IsValid() and report["bodies"] == 1
        assert faces_of(shape) == faces_of(make())
        assert report["volume_mm3"] == pytest.approx(volume_of(make()), rel=1e-4)

    def test_a_round_part_has_its_true_volume_not_its_triangles(self):
        # eight flat strips enclose 2.6 % less than the bar they were cut from: the part is costed from the bar
        shape, report = build_solid(stl_of(BRepPrimAPI_MakeCylinder(10, 30).Shape(), COARSE))
        assert report["mesh_volume_mm3"] < 0.98 * math.pi * 100 * 30
        assert report["volume_mm3"] == pytest.approx(math.pi * 100 * 30, rel=1e-6)

    def test_two_bodies_in_one_file_are_two_solids(self):
        both = TopoDS_Compound()
        builder = BRep_Builder()
        builder.MakeCompound(both)
        builder.Add(both, BRepPrimAPI_MakeBox(10, 10, 10).Shape())
        builder.Add(both, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(30, 0, 0), gp_Dir(0, 0, 1)), 5, 12).Shape())
        shape, report = build_solid(stl_of(both))
        assert (report["bodies"], report["cavities"]) == (2, 0)
        explorer, solids = TopExp_Explorer(shape, TopAbs_SOLID), 0
        while explorer.More():
            solids += 1
            explorer.Next()
        assert solids == 2
        assert report["volume_mm3"] == pytest.approx(1000 + math.pi * 25 * 12, rel=1e-6)

    def test_a_closed_hollow_inside_a_body_is_its_cavity(self):
        hollow = BRepAlgoAPI_Cut(BRepPrimAPI_MakeBox(30, 30, 30).Shape(), BRepPrimAPI_MakeSphere(gp_Pnt(15, 15, 15), 8).Shape()).Shape()
        shape, report = build_solid(stl_of(hollow))
        assert (report["bodies"], report["cavities"]) == (1, 1)
        assert report["volume_mm3"] == pytest.approx(27000 - 4 / 3 * math.pi * 512, rel=1e-6)

    def test_a_file_in_inches_is_built_in_millimetres_when_the_caller_says_so(self):
        stl = stl_of(BRepPrimAPI_MakeBox(1, 2, 3).Shape())
        assert build_solid(stl)[1]["volume_mm3"] == pytest.approx(6.0)
        report = build_solid(stl, "in")[1]
        assert report["unit"] == "in" and report["volume_mm3"] == pytest.approx(6.0 * 25.4 ** 3)

    def test_the_step_written_reads_back_as_the_same_solid(self, tmp_path):
        source, step = tmp_path / "plate.stl", tmp_path / "plate.step"
        source.write_bytes(stl_of(parts.plate_with_holes()))
        made = convert_to_step(str(source), str(step), "plate")
        back = read_back(str(step))
        assert back["valid"] and back["solids"] == 1 and back["faces"] == made.report["faces"] == 10
        assert made.report["faces_by_kind"] == {"cylinder": 4, "plane": 6} and made.report["edges_by_kind"] == {"circle": 8, "line": 12}
        assert made.report["format"] == "stl" and made.report["unit"] == "mm" and made.report["step_bytes"] == step.stat().st_size

    def test_the_holes_of_the_rebuilt_part_are_recognised_as_the_original_parts_are(self):
        from machining.machining_feature_recognizer import MachiningFeatureRecognizer

        def features(shape):
            found = {}
            for feature in MachiningFeatureRecognizer().recognize(shape, "milled").to_dict()["features"]:
                found[feature["type"]] = found.get(feature["type"], 0) + 1
            return found

        rebuilt, _ = build_solid(stl_of(parts.plate_with_holes(), COARSE))
        assert features(rebuilt) == features(parts.plate_with_holes()) != {}


class TestWhatIsRefused:
    def refusal(self, stl: bytes, unit: str = "mm") -> MeshRefused:
        with pytest.raises(MeshRefused) as refused:
            build_solid(stl, unit)
        return refused.value

    def test_an_open_mesh_has_no_volume_to_cost_a_part_from(self):
        refused = self.refusal(without_one_side(stl_of(BRepPrimAPI_MakeBox(10, 20, 30).Shape())))
        assert refused.code == "not_closed" and "4 edges with a triangle on one side only" in refused.message

    def test_a_file_that_is_not_stl_inside(self):
        assert self.refusal(b"ISO-10303-21;\nHEADER;\n" + b" " * 200).code == "not_stl"

    def test_a_unit_that_is_not_a_length(self):
        assert self.refusal(stl_of(BRepPrimAPI_MakeBox(1, 2, 3).Shape()), "furlong").code == "unknown_unit"

    def test_a_free_form_skin_has_no_faces_to_find_features_on(self, monkeypatch):
        def waved(triangles):
            points = triangles["points"].astype(np.float64)
            radius = np.linalg.norm(points, axis=2, keepdims=True)
            towards = points / radius
            triangles["points"] = (towards * (radius + 1.5 * np.sin(9.3 * towards[..., 0:1]) * np.cos(8.4 * towards[..., 1:2]))).astype("<f4")
            return triangles

        blob = changed(stl_of(BRepPrimAPI_MakeSphere(12).Shape(), COARSE), waved)
        refused = self.refusal(blob)
        assert refused.code == "free_form" and "could not be rebuilt" in refused.message and "export the part from its CAD system as STEP" in refused.message
        # let through, every triangle of it is a face of its own: it is still a solid, of the mesh's own volume
        monkeypatch.setattr(convert, "MAX_PIECES_LEFT", 10_000)
        shape, report = build_solid(blob)
        assert report["faces"] == report["triangles"] == report["pieces_left_flat"] and report["faces_by_kind"] == {"plane": report["triangles"]}
        assert report["volume_mm3"] == pytest.approx(report["mesh_volume_mm3"], rel=1e-9)
        monkeypatch.setattr(convert, "MAX_FACES", 100)
        assert self.refusal(blob).code == "free_form"

    def test_a_part_of_exact_faces_leaves_no_piece_flat(self):
        assert build_solid(stl_of(filleted_block()))[1]["pieces_left_flat"] == 0

    def test_a_mesh_whose_faces_are_not_found_in_time(self, monkeypatch):
        monkeypatch.setattr(convert, "FACES_SECONDS", -1.0)
        refused = self.refusal(stl_of(parts.plate_with_holes()))
        assert refused.code == "too_slow" and "Export the part more coarsely" in refused.message

    def test_more_triangles_than_are_read(self, monkeypatch):
        monkeypatch.setattr(convert, "MAX_TRIANGLES", 10)
        assert self.refusal(stl_of(BRepPrimAPI_MakeBox(10, 20, 30).Shape())).code == "too_many_triangles"


class TestTheRoute:
    def post(self, name: str, content: bytes, **fields):
        with TestClient(main.app) as client:
            return client.post("/convert/mesh-to-step", headers=AUTH, files={"file": (name, content, "application/octet-stream")}, data=fields)

    def test_an_stl_file_comes_back_as_step_with_the_report_of_what_was_built(self):
        answer = self.post("bracket.stl", stl_of(parts.plate_with_holes()))
        assert answer.status_code == 200 and answer.content.startswith(b"ISO-10303-21")
        report = json.loads(answer.headers["X-Conversion-Report"])
        assert report["faces_by_kind"] == {"cylinder": 4, "plane": 6} and report["unit"] == "mm" and report["triangles"] > 0

    def test_the_unit_is_the_callers_to_name(self):
        answer = self.post("block.stl", stl_of(BRepPrimAPI_MakeBox(1, 2, 3).Shape()), unit="in")
        assert json.loads(answer.headers["X-Conversion-Report"])["volume_mm3"] == pytest.approx(6.0 * 25.4 ** 3)
        assert self.post("block.stl", stl_of(BRepPrimAPI_MakeBox(1, 2, 3).Shape()), unit="furlong").status_code == 422

    def test_an_open_mesh_is_a_refusal_with_its_code_not_a_server_error(self):
        answer = self.post("open.stl", without_one_side(stl_of(BRepPrimAPI_MakeBox(10, 20, 30).Shape())))
        assert answer.status_code == 422
        assert answer.json()["detail"]["code"] == "not_closed" and "watertight" in answer.json()["detail"]["message"]

    def test_a_file_named_stl_that_is_not_one_is_a_bad_request(self):
        answer = self.post("part.stl", b"ISO-10303-21;\nHEADER;\n" + b" " * 200)
        assert answer.status_code == 400 and "STL" in answer.json()["detail"]

    def test_another_extension_is_refused_before_anything_is_read(self):
        assert self.post("part.obj", stl_of(BRepPrimAPI_MakeBox(10, 20, 30).Shape())).status_code == 400

    def test_the_route_needs_the_engine_key(self):
        with TestClient(main.app) as client:
            answer = client.post("/convert/mesh-to-step", files={"file": ("part.stl", stl_of(BRepPrimAPI_MakeBox(10, 20, 30).Shape()), "application/octet-stream")})
        assert answer.status_code in (401, 403)

    def test_health_names_the_reader_and_the_units_it_takes(self):
        with TestClient(main.app) as client:
            mesh = client.get("/health").json()["mesh"]
        assert mesh["extensions"] == [".stl"] and "mm" in mesh["units"] and "in" in mesh["units"]

    def test_the_analysis_routes_still_refuse_an_stl_file(self):
        # an STL part is analysed from the STEP it is converted to, never from its triangles
        with TestClient(main.app) as client:
            answer = client.post("/analyze/geometry", headers=AUTH, files={"file": ("part.stl", stl_of(BRepPrimAPI_MakeBox(10, 20, 30).Shape()), "application/octet-stream")})
        assert answer.status_code == 400


SAMPLES = os.environ.get("MESH_SAMPLES", "")


@pytest.mark.skipif(not SAMPLES, reason="MESH_SAMPLES names no directory of real STL files")
def test_every_real_file_given_converts_or_is_refused_with_a_reason(tmp_path):
    names = sorted(name for name in os.listdir(SAMPLES) if name.lower().endswith(".stl"))
    assert names, "no .stl file in MESH_SAMPLES"
    for name in names:
        try:
            report = convert_to_step(os.path.join(SAMPLES, name), str(tmp_path / (os.path.splitext(name)[0] + ".step"))).report
        except MeshRefused as refused:
            assert refused.code in {"not_closed", "free_form", "too_many_triangles", "too_slow", "not_a_solid", "no_volume", "unreadable"}, name
            continue
        assert report["faces"] > 0 and report["volume_mm3"] > 0, name
