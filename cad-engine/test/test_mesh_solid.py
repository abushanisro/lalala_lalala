"""
A solid rebuilt from a mesh: the engine's own reference parts, given as dense wobbly meshes in an arbitrary frame and with no size
(as a generated mesh is), come back as solids with true faces, and the engine's analysis reads in them what it reads in the true parts.
"""
import hashlib
import json
import math
import struct
from pathlib import Path

import numpy as np
import pytest

pytest.importorskip("OCC.Core.BRepPrimAPI")

from OCC.Core.BRep import BRep_Tool  # noqa: E402
from OCC.Core.BRepMesh import BRepMesh_IncrementalMesh  # noqa: E402
from OCC.Core.TopAbs import TopAbs_FACE, TopAbs_REVERSED  # noqa: E402
from OCC.Core.TopExp import TopExp_Explorer  # noqa: E402
from OCC.Core.TopLoc import TopLoc_Location  # noqa: E402
from OCC.Core.TopoDS import topods  # noqa: E402

from shared.drawing_solid import step_bytes  # noqa: E402
from shared.mesh_solid import NotAStack, circle_fit, levels_of, mesh_volume, read_glb, section, sized, solid_from_mesh, upright  # noqa: E402
from shared.part_compare import compare  # noqa: E402
from shared.solid_measures import measure_solid  # noqa: E402

from benchmark_parts import REFERENCES  # noqa: E402


def mesh_of(part, deflection=0.05):
    """The part as joined vertices and triangles."""
    BRepMesh_IncrementalMesh(part, deflection, False, 0.3, True)
    index, vertices, faces = {}, [], []
    explorer = TopExp_Explorer(part, TopAbs_FACE)
    while explorer.More():
        face = topods.Face(explorer.Current())
        explorer.Next()
        location = TopLoc_Location()
        triangulation = BRep_Tool.Triangulation(face, location)
        if triangulation is None:
            continue
        move = location.Transformation()
        local = []
        for i in range(1, triangulation.NbNodes() + 1):
            point = triangulation.Node(i).Transformed(move)
            key = (round(point.X(), 5), round(point.Y(), 5), round(point.Z(), 5))
            if key not in index:
                index[key] = len(vertices)
                vertices.append(key)
            local.append(index[key])
        for i in range(1, triangulation.NbTriangles() + 1):
            a, b, c = triangulation.Triangle(i).Get()
            corners = (local[a - 1], local[c - 1], local[b - 1]) if face.Orientation() == TopAbs_REVERSED else (local[a - 1], local[b - 1], local[c - 1])
            if len(set(corners)) == 3:
                faces.append(corners)
    return np.array(vertices, dtype=float), np.array(faces)


def dense(vertices, faces, rounds):
    """Every triangle split in four, `rounds` times: a generated mesh is fine everywhere, and its triangles meet edge to edge."""
    for _ in range(rounds):
        index, points, split = {}, [tuple(v) for v in vertices], []

        def middle(i, j):
            key = (i, j) if i < j else (j, i)
            if key not in index:
                index[key] = len(points)
                points.append(tuple((vertices[i] + vertices[j]) / 2))
            return index[key]

        for a, b, c in faces:
            ab, bc, ca = middle(a, b), middle(b, c), middle(c, a)
            split += [(a, ab, ca), (ab, b, bc), (ca, bc, c), (ab, bc, ca)]
        vertices, faces = np.array(points), np.array(split)
    return vertices, faces


def wobbly(vertices, faces, amplitude, seed=3):
    """The surface pushed in and out by slow waves and a little grain, as a generated surface is. The same every run, for one seed."""
    across = np.cross(vertices[faces[:, 1]] - vertices[faces[:, 0]], vertices[faces[:, 2]] - vertices[faces[:, 0]])
    normals = np.zeros_like(vertices)
    for corner in range(3):
        np.add.at(normals, faces[:, corner], across)
    normals /= np.linalg.norm(normals, axis=1, keepdims=True) + 1e-12
    rng = np.random.default_rng(seed)
    size = np.ptp(vertices, axis=0).max()
    waves = sum(np.sin(vertices @ rng.normal(size=3) * (2 * np.pi * k / size) + rng.uniform(0, 6.28)) for k in (1.5, 3.0, 5.0)) / 3
    return vertices + normals * (amplitude * waves + rng.normal(0, amplitude / 4, len(vertices)))[:, None]


def disguised(vertices):
    """As a generator hands a mesh over: y up, turned about its upright by an odd angle, moved, and one unit across (no size)."""
    y_up = np.stack([vertices[:, 0], vertices[:, 2], -vertices[:, 1]], axis=1)
    a = math.radians(23.0)
    turned = y_up @ np.array([[math.cos(a), 0, math.sin(a)], [0, 1, 0], [-math.sin(a), 0, math.cos(a)]]).T
    return (turned - turned.mean(axis=0)) / np.ptp(turned, axis=0).max() + [0.3, -0.1, 0.7]


def generated(name, wobble=0.3, rounds=3, seed=3, deflection=0.05):
    """The reference part as a mesh of the kind a generator makes, with the part itself and its stated size."""
    reference = REFERENCES[name]()
    vertices, faces = mesh_of(reference["part"], deflection)
    vertices, faces = dense(vertices, faces, rounds)
    shape = reference["shape"]
    return disguised(wobbly(vertices, faces, wobble, seed)), faces, reference["part"], (shape["lengthMm"], shape["widthMm"], shape["heightMm"])


def analysed(solid, tmp_path):
    """The engine's own analysis of the solid, read back from its STEP file as any uploaded part is."""
    from shared.memory_optimizer import AdvancedCADMemoryOptimizer
    from shared.part_analysis import ComponentFeatureCache, analyze_part
    from shared.services import StepReader

    tmp_path.mkdir(parents=True, exist_ok=True)
    step = tmp_path / "part.step"
    step.write_bytes(step_bytes(solid))
    result = analyze_part(
        shape=StepReader().read(str(step)), step_path=str(step), filename="part.step", file_hash=hashlib.sha256(step.read_bytes()).hexdigest(),
        memory_optimizer=AdvancedCADMemoryOptimizer(cache_dir=str(tmp_path / "cache")), component_cache=ComponentFeatureCache(tmp_path / "cf"),
        face_graph_max_faces=5000, force_reanalysis=True,
    )
    kinds = {}
    for feature in result["machining_features"]["features"]:
        kinds[feature["type"]] = kinds.get(feature["type"], 0) + 1
    return kinds


@pytest.fixture(scope="module")
def flange():
    vertices, faces, part, size = generated("flange_boss")
    return solid_from_mesh(vertices, faces, size), part


def test_a_mesh_in_any_frame_is_stood_up_and_brought_to_the_stated_size():
    vertices, faces, _, size = generated("flange_boss")
    turn, flat_share = upright(vertices, faces)
    standing, got, stretch = sized(vertices @ turn.T, faces, size)
    assert np.allclose(turn @ turn.T, np.eye(3), atol=1e-9) and np.linalg.det(turn) > 0
    assert flat_share > 0.3                                               # much of a flange looks up or down
    assert got == pytest.approx([120.0, 80.0, 40.0], abs=0.01)            # each side as stated
    # a mesh of true proportions is hardly stretched to get there: its width had the length's scale within the surface's wobble
    assert max(stretch) / min(stretch) == pytest.approx(1.0, abs=0.02) and 1.0 in stretch
    assert abs(standing[:, 2].min()) < 0.6                                # its base is on z = 0, give or take the surface's wobble
    # it stands on its plate, not on its boss: most of its material is low
    assert mesh_volume(standing, faces) > 0 and np.median(standing[:, 2]) < 20.0


def test_the_flange_comes_back_with_its_holes_where_and_as_wide_as_they_are(flange):
    made, _ = flange
    bore = [hole for hole in made["holes"] if hole["diameter_mm"] > 12]
    corners = [hole for hole in made["holes"] if hole["diameter_mm"] <= 12]
    assert len(bore) == 1 and len(corners) == 4
    assert bore[0]["diameter_mm"] == pytest.approx(18.0, abs=0.5)
    assert math.hypot(bore[0]["x_mm"], bore[0]["y_mm"]) < 0.5
    assert bore[0]["to_mm"] - bore[0]["from_mm"] == pytest.approx(36.0, abs=1.5)      # from the top of the channel to the top of the boss
    for hole in corners:
        assert hole["diameter_mm"] == pytest.approx(8.0, abs=0.5)
        assert abs(hole["x_mm"]) == pytest.approx(46.0, abs=0.6) and abs(hole["y_mm"]) == pytest.approx(26.0, abs=0.6)
        assert hole["to_mm"] - hole["from_mm"] == pytest.approx(10.0, abs=1.0)        # one hole through the plate, not one a slab
    assert made["size_mm"][0] == pytest.approx(120.0, abs=0.01)
    assert made["levels_mm"] == pytest.approx([0.0, 4.0, 10.0, 40.0], abs=0.6)
    assert 0.97 <= made["kept"] <= 1.06


def off_in_width(name, by, wobble=0.3, seed=3):
    """The reference part as a generator draws it when it gets the proportions wrong: its width `by` times what it is."""
    reference = REFERENCES[name]()
    vertices, faces = dense(*mesh_of(reference["part"], 0.05), 3)
    shape = reference["shape"]
    return disguised(wobbly(vertices, faces, wobble, seed) * [1.0, by, 1.0]), faces, reference["part"], (shape["lengthMm"], shape["widthMm"], shape["heightMm"])


@pytest.mark.parametrize("by", [1.05, 0.95])
def test_a_mesh_a_few_percent_off_in_width_is_brought_to_the_stated_width_and_its_holes_stay_round(by, tmp_path):
    vertices, faces, part, size = off_in_width("flange_boss", by)
    made = solid_from_mesh(vertices, faces, size)
    assert made["size_mm"] == pytest.approx([120.0, 80.0, 40.0], abs=0.01)      # all three sides as stated, not the width the mesh's proportions give
    bore = [hole for hole in made["holes"] if hole["diameter_mm"] > 12]
    corners = [hole for hole in made["holes"] if hole["diameter_mm"] <= 12]
    assert len(bore) == 1 and len(corners) == 4                                  # still circles: an oval of the mesh is drawn as the circle it was
    assert bore[0]["diameter_mm"] == pytest.approx(18.0, abs=0.5)
    for hole in corners:
        assert hole["diameter_mm"] == pytest.approx(8.0, abs=0.5)
        assert abs(hole["x_mm"]) == pytest.approx(46.0, abs=0.6) and abs(hole["y_mm"]) == pytest.approx(26.0, abs=0.6)      # where the part has them
    assert made["outlines"]["corners"] == 0 and made["outlines"]["curves"] == 0
    assert 0.97 <= made["kept"] <= 1.06
    assert measure_solid(made["solid"])["volume"] == pytest.approx(measure_solid(part)["volume"], rel=0.05)
    assert compare(made["solid"], part)["score"] >= 85.0
    # the engine reads in it what it reads in the true flange, as it does in one rebuilt from a mesh of true proportions
    rebuilt, true = analysed(made["solid"], tmp_path / "rebuilt"), analysed(part, tmp_path / "true")
    assert rebuilt["SimpleHole"] == true["SimpleHole"] == 5
    # every feature as many times as the true part has it: a fillet measured at two levels has one radius, so no step is read into it
    for kind in ("Edge", "PocketV2", "Keyway", "CurvedWall"):
        assert rebuilt.get(kind) == true.get(kind), kind
    assert rebuilt.get("PlanarFace", 0) <= true.get("PlanarFace", 0) + 2


def test_a_block_off_in_width_keeps_its_fillets_as_arcs_that_touch_their_sides():
    vertices, faces, part, size = off_in_width("rounded_block", 1.06)
    made = solid_from_mesh(vertices, faces, size)
    assert made["size_mm"] == pytest.approx(list(size), abs=0.01)
    assert made["outlines"]["corners"] == 0 and made["outlines"]["fillets"] >= 1
    assert measure_solid(made["solid"])["volume"] == pytest.approx(measure_solid(part)["volume"], rel=0.02)
    assert compare(made["solid"], part)["score"] >= 94.0


def test_a_mesh_far_off_in_width_is_not_stretched():
    # A fifth too wide is not a generator's few percent: the mesh is not a picture of a part of that size. It keeps its own proportions.
    vertices, faces, _, size = off_in_width("flange_boss", 1.2)
    made = solid_from_mesh(vertices, faces, size)
    assert made["size_mm"][0] == pytest.approx(120.0, abs=0.01) and made["size_mm"][1] == pytest.approx(96.0, rel=0.02)


def test_a_hole_is_read_round_whether_the_mesh_drew_it_round_or_stretched_it_with_the_part():
    # a mesh 5% too wide, brought to the stated width (its y scaled by 1/1.05): a hole the generator drew round is an oval now
    around = np.linspace(0, 2 * math.pi, 96, endpoint=False)
    oval = np.column_stack([30.0 + 4.0 * np.cos(around), (20.0 + 4.0 * np.sin(around)) / 1.05])
    assert circle_fit(oval * [1.0, 1.05], 0.05)[:3] == pytest.approx((30.0, 20.0, 4.0), abs=1e-6)      # before the stretch it is the circle it was
    as_it_is = circle_fit(oval, 0.05)
    assert as_it_is is None or as_it_is[3] > 0.01                                                 # as it is, it is not round to within its wobble
    # and one the generator stretched with the part is round as it is
    round_now = np.column_stack([30.0 + 4.0 * np.cos(around), 19.0 + 4.0 * np.sin(around)])
    assert circle_fit(round_now, 0.05) == pytest.approx((30.0, 19.0, 4.0, 0.0), abs=1e-6)
    assert circle_fit(round_now[:6], 0.05) is None                                                # too few points to call anything round


def test_the_engine_reads_in_the_rebuilt_flange_what_it_reads_in_the_true_one(flange, tmp_path):
    made, part = flange
    rebuilt, true = analysed(made["solid"], tmp_path / "rebuilt"), analysed(part, tmp_path / "true")
    assert true["SimpleHole"] == 5
    assert rebuilt["SimpleHole"] == 5                                    # sewn straight into a solid, the same mesh shows none
    assert rebuilt.get("Keyway") == true.get("Keyway") and rebuilt.get("CurvedWall") == true.get("CurvedWall")
    assert rebuilt.get("Edge") == true.get("Edge") == 4                  # its four corner fillets, each one face from the base to the plate's top
    assert rebuilt.get("PocketV2", 0) <= true.get("PocketV2", 0) + 1     # not the hundreds a faceted solid reads
    assert rebuilt.get("PlanarFace", 0) <= true.get("PlanarFace", 0) + 6
    measured = measure_solid(made["solid"])
    assert measured["volume"] == pytest.approx(measure_solid(part)["volume"], rel=0.05)
    assert compare(made["solid"], part)["score"] >= 85.0


@pytest.mark.parametrize("name", ["flange_boss", "rounded_block", "tray", "lid"])
@pytest.mark.parametrize("seed, deflection", [(1, 0.04), (2, 0.07), (5, 0.05), (6, 0.04), (8, 0.07)])
def test_the_outlines_are_drawn_true_whatever_the_wobble_and_the_triangles(name, seed, deflection):
    # The same part meshed finer or coarser, and wobbled another way, is the same part: every outline comes back as circles and as
    # sides with fillets, none as a polygon of corners or a free curve, and a flange keeps its five holes. (A build that only held
    # for one mesh passed on one processor and failed on another, whose kernel triangulates a little differently.)
    vertices, faces, _, size = generated(name, seed=seed, deflection=deflection)
    made = solid_from_mesh(vertices, faces, size)
    assert made["outlines"]["corners"] == 0 and made["outlines"]["curves"] == 0
    assert len(made["holes"]) == (5 if name == "flange_boss" else 0)


@pytest.mark.parametrize("seed, deflection", [(2, 0.03), (15, 0.04), (24, 0.05), (1, 0.06), (20, 0.04)])
def test_a_thin_wall_stays_a_ring_and_a_side_parted_by_a_bump_stays_one_side(seed, deflection):
    # Each of these lids came back with an outline kept as corners (one variant in nine did, and on the CI processor one of the five
    # above). In four, cleaning the cut cut through the 2 mm wall, so the wall's ring was open and the hollow gone; in the last, a bump
    # of the surface parted one straight side into two along the same line, which no corner joins.
    vertices, faces, _, size = generated("lid", seed=seed, deflection=deflection)
    made = solid_from_mesh(vertices, faces, size)
    assert made["outlines"] == {"fillets": 5, "curves": 0, "corners": 0}


def test_cleaning_a_cut_never_opens_a_thin_wall():
    from shapely.geometry import Polygon

    vertices, faces, _, size = generated("lid", seed=2, deflection=0.03)
    turn, _ = upright(vertices, faces)
    standing, _, _ = sized(vertices @ turn.T, faces, size)
    levels = levels_of(standing, faces)
    height = (levels[1] + levels[2]) / 2                                 # just under the lid's plate, where its inner edge is rounded and the cut ragged
    as_cut = section(standing, faces, height)
    cleaned = section(standing, faces, height, thin=0.004 * 180.0)
    regions = [region for region in getattr(cleaned, "geoms", [cleaned]) if not region.is_empty]
    assert len(regions) == 1 and len(regions[0].interiors) == 1          # one wall, a ring around the one hollow
    hollow = Polygon(regions[0].interiors[0])
    assert hollow.area == pytest.approx(max(Polygon(ring).area for region in getattr(as_cut, "geoms", [as_cut]) for ring in region.interiors), rel=0.02)
    assert sum(len(region.interiors) for region in getattr(as_cut, "geoms", [as_cut])) > 10      # the pinholes of the ragged cut are cleaned away all the same


def test_a_solid_block_with_round_edges_comes_back_almost_as_it_is():
    vertices, faces, part, size = generated("rounded_block")
    made = solid_from_mesh(vertices, faces, size)
    assert made["outlines"]["corners"] == 0 and made["outlines"]["fillets"] >= 1      # every outline is sides and fillets, none a polygon
    assert made["holes"] == []
    assert measure_solid(made["solid"])["volume"] == pytest.approx(measure_solid(part)["volume"], rel=0.02)
    assert compare(made["solid"], part)["score"] >= 94.0


@pytest.mark.parametrize("name", ["tray", "lid"])
def test_a_thin_walled_part_keeps_its_wall(name):
    vertices, faces, part, size = generated(name)
    made = solid_from_mesh(vertices, faces, size)
    # a wall's two sides stay two: the hollow is there, and the solid holds about what the part holds
    assert measure_solid(made["solid"])["volume"] == pytest.approx(measure_solid(part)["volume"], rel=0.15)
    assert 0.85 <= made["kept"] <= 1.1
    assert compare(made["solid"], part)["score"] >= 70.0


def test_a_dome_is_not_a_stack_and_is_refused():
    vertices, faces, _, size = generated("mirror_cap", rounds=1)
    with pytest.raises(NotAStack, match="not a stack of levels"):
        solid_from_mesh(vertices, faces, size)


def test_a_part_that_tapers_between_its_levels_is_refused_too():
    # a cone has a flat base and a flat top, but its outline shrinks all the way up
    around = 96
    base = [[math.cos(2 * math.pi * i / around), math.sin(2 * math.pi * i / around), 0.0] for i in range(around)]
    top = [[0.3 * x, 0.3 * y, 1.0] for x, y, _ in base]
    vertices = np.array(base + top + [[0, 0, 0], [0, 0, 1]], dtype=float)
    faces = []
    for i in range(around):
        j = (i + 1) % around
        faces += [[i, j, around + j], [i, around + j, around + i], [2 * around, j, i], [2 * around + 1, around + i, around + j]]
    with pytest.raises(NotAStack, match="outline changes"):
        solid_from_mesh(*dense(vertices, np.array(faces), 3), (60.0, 60.0, 30.0))


def test_with_no_stated_size_the_mesh_keeps_its_own():
    vertices, faces, _, _ = generated("rounded_block", rounds=2)
    small, large = solid_from_mesh(vertices, faces), solid_from_mesh(vertices * 50.0, faces)
    # no size is made up: the solid is as large as the mesh was, in the block's own proportions (120 x 60 x 30)
    assert large["size_mm"][0] == pytest.approx(50.0 * small["size_mm"][0], rel=0.01)
    assert large["size_mm"][0] / large["size_mm"][1] == pytest.approx(2.0, rel=0.02) and large["size_mm"][0] / large["size_mm"][2] == pytest.approx(4.0, rel=0.02)


# ------------------------------------------------------------------------------------------------------------------- reading

def glb(vertices, faces, node=None, required=None):
    positions, indices = np.asarray(vertices, dtype=np.float32), np.asarray(faces, dtype=np.uint32).reshape(-1)
    binary = positions.tobytes() + indices.tobytes()
    document = {
        "asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0, **(node or {})}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1}]}], "buffers": [{"byteLength": len(binary)}],
        "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": positions.nbytes}, {"buffer": 0, "byteOffset": positions.nbytes, "byteLength": indices.nbytes}],
        "accessors": [{"bufferView": 0, "componentType": 5126, "count": len(positions), "type": "VEC3"}, {"bufferView": 1, "componentType": 5125, "count": len(indices), "type": "SCALAR"}],
        **({"extensionsRequired": required} if required else {}),
    }
    text = json.dumps(document).encode()
    text += b" " * (-len(text) % 4)
    binary += b"\x00" * (-len(binary) % 4)
    return struct.pack("<III", 0x46546C67, 2, 28 + len(text) + len(binary)) + struct.pack("<II", len(text), 0x4E4F534A) + text + struct.pack("<II", len(binary), 0x004E4942) + binary


TETRA = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]]
SIDES = [[0, 2, 1], [0, 1, 3], [1, 2, 3], [0, 3, 2]]


def test_a_glb_is_read_as_its_vertices_and_triangles_placed_as_its_nodes_place_them():
    vertices, faces = read_glb(glb(TETRA, SIDES))
    assert vertices.tolist() == [[float(x) for x in point] for point in TETRA] and faces.tolist() == SIDES
    moved, _ = read_glb(glb(TETRA, SIDES, node={"translation": [10, 0, 0], "scale": [2, 2, 2]}))
    assert moved.tolist() == [[10, 0, 0], [12, 0, 0], [10, 2, 0], [10, 0, 2]]
    assert mesh_volume(moved, faces) == pytest.approx(8 / 6)


def test_what_is_not_a_plain_glb_is_refused():
    whole = glb(TETRA, SIDES)
    with pytest.raises(ValueError, match="not a GLB"):
        read_glb(b"solid ascii stl, not a glb at all")
    with pytest.raises(ValueError, match="not a whole"):
        read_glb(whole[:-8])
    with pytest.raises(ValueError, match="KHR_draco_mesh_compression"):
        read_glb(glb(TETRA, SIDES, required=["KHR_draco_mesh_compression"]))
    with pytest.raises(ValueError, match="not a number"):
        read_glb(glb([[0, 0, float("nan")], [1, 0, 0], [0, 1, 0]], [[0, 1, 2]]))


# --------------------------------------------------------------------------------------------------------------------- the route

@pytest.fixture(scope="module")
def client():
    from fastapi.testclient import TestClient

    import main

    with TestClient(main.app) as http:
        yield http, {"X-API-Key": main._CAD_API_KEY}


def sent(client, vertices, faces, size=None, headers=None):
    http, key = client
    return http.post("/build/mesh-solid", files={"file": ("look.glb", glb(vertices, faces), "model/gltf-binary")},
                     data={} if size is None else {"size_mm": json.dumps(list(size))}, headers=key if headers is None else headers)


def test_the_route_answers_a_step_file_with_the_holes_it_found(client):
    vertices, faces, _, size = generated("flange_boss")
    answer = sent(client, vertices, faces, size)
    assert answer.status_code == 200
    told = answer.json()
    assert __import__("base64").b64decode(told["step_base64"]).startswith(b"ISO-10303-21")
    assert sorted(round(hole["diameter_mm"]) for hole in told["holes"]) == [8, 8, 8, 8, 18]
    assert told["size_mm"][0] == pytest.approx(120.0, abs=0.01) and told["triangles"] == len(faces)
    assert told["volume_mm3"] == pytest.approx(told["mesh_volume_mm3"] * told["kept"], rel=1e-3)


def test_the_route_needs_the_key_and_refuses_what_it_cannot_build(client):
    vertices, faces, _, size = generated("rounded_block", rounds=1)
    assert sent(client, vertices, faces, size, headers={"X-API-Key": "wrong"}).status_code == 403
    assert sent(client, vertices, faces, [120, 60]).status_code == 422                       # a size is three lengths
    assert sent(client, vertices, faces, [120, -60, 30]).status_code == 422
    http, key = client
    not_a_mesh = http.post("/build/mesh-solid", files={"file": ("look.glb", b"solid not a glb", "model/gltf-binary")}, headers=key)
    assert not_a_mesh.status_code == 422 and "not a GLB" in not_a_mesh.json()["detail"]
    dome, dome_faces, _, dome_size = generated("mirror_cap", rounds=1)
    refused = sent(client, dome, dome_faces, dome_size)
    assert refused.status_code == 422 and refused.json()["detail"]["code"] == "not_a_stack"
