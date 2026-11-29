import json
import struct

import numpy as np
import pytest

from glb import glb_problem, vertex_normals, write_glb

TETRA = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]], dtype=float)
FACES = np.array([[0, 2, 1], [0, 1, 3], [1, 2, 3], [0, 3, 2]])


def test_a_mesh_is_written_as_a_whole_glb_that_says_what_it_holds():
    data = write_glb(TETRA, FACES, vertex_normals(TETRA, FACES))
    assert glb_problem(data) is None
    json_length = struct.unpack_from("<I", data, 12)[0]
    document = json.loads(data[20:20 + json_length])
    assert document["asset"]["version"] == "2.0"
    assert document["accessors"][0]["count"] == 4 and document["accessors"][1]["count"] == 12
    assert document["accessors"][0]["min"] == [0, 0, 0] and document["accessors"][0]["max"] == [1, 1, 1]
    assert document["meshes"][0]["primitives"][0]["attributes"] == {"POSITION": 0, "NORMAL": 2}
    assert len(data) % 4 == 0


def test_a_mesh_that_is_not_one_is_refused():
    with pytest.raises(ValueError):
        write_glb(TETRA, np.array([[0, 1, 9]]))            # a vertex the mesh does not have
    with pytest.raises(ValueError):
        write_glb(np.array([[0, 0, np.nan], [1, 0, 0], [0, 1, 0]]), np.array([[0, 1, 2]]))
    with pytest.raises(ValueError):
        write_glb(np.zeros((0, 3)), np.zeros((0, 3), dtype=int))


def test_bytes_that_are_not_a_glb_are_told_apart():
    data = write_glb(TETRA, FACES)
    assert glb_problem(data[:-4]) == "the mesh is cut short"
    assert glb_problem(b"<html>502</html>" + b" " * 16) == "the file is not a GLB mesh"
    assert glb_problem(b"") == "the mesh is empty"


def test_normals_point_out_of_a_closed_mesh():
    normals = vertex_normals(TETRA, FACES)
    centre = TETRA.mean(axis=0)
    assert np.allclose(np.linalg.norm(normals, axis=1), 1.0, atol=1e-5)
    assert ((TETRA - centre) * normals).sum(axis=1).min() > 0
