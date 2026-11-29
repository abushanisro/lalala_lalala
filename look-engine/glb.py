"""A mesh as a binary glTF 2 file (GLB), written and checked with nothing but numpy: the one format the browser's viewer loads."""
import json
import struct
from typing import Optional

import numpy as np

MAGIC = 0x46546C67
JSON_CHUNK = 0x4E4F534A
BIN_CHUNK = 0x004E4942


def _padded(data: bytes, pad: bytes) -> bytes:
    return data + pad * ((4 - len(data) % 4) % 4)


def write_glb(vertices: np.ndarray, faces: np.ndarray, normals: Optional[np.ndarray] = None) -> bytes:
    """
    One mesh, one material-less primitive: positions, triangle indices, and vertex normals when given. glTF is right-handed with Y up;
    the caller hands the mesh in that frame. No size is implied: a look has none.
    """
    positions = np.ascontiguousarray(vertices, dtype=np.float32)
    indices = np.ascontiguousarray(faces, dtype=np.uint32).reshape(-1)
    if positions.ndim != 2 or positions.shape[1] != 3 or len(positions) == 0 or len(indices) == 0 or len(indices) % 3 != 0:
        raise ValueError("a mesh needs vertices (n x 3) and triangles")
    if int(indices.max()) >= len(positions):
        raise ValueError("a triangle names a vertex the mesh does not have")
    if not np.isfinite(positions).all():
        raise ValueError("the mesh has a vertex that is not a number")
    parts = [positions.tobytes(), indices.tobytes()]
    views = [
        {"buffer": 0, "byteOffset": 0, "byteLength": len(parts[0]), "target": 34962},
        {"buffer": 0, "byteOffset": len(parts[0]), "byteLength": len(parts[1]), "target": 34963},
    ]
    accessors = [
        {"bufferView": 0, "componentType": 5126, "count": len(positions), "type": "VEC3", "min": positions.min(axis=0).tolist(), "max": positions.max(axis=0).tolist()},
        {"bufferView": 1, "componentType": 5125, "count": len(indices), "type": "SCALAR"},
    ]
    attributes = {"POSITION": 0}
    if normals is not None:
        shading = np.ascontiguousarray(normals, dtype=np.float32)
        if shading.shape != positions.shape:
            raise ValueError("a mesh has one normal for each vertex")
        views.append({"buffer": 0, "byteOffset": len(parts[0]) + len(parts[1]), "byteLength": shading.nbytes, "target": 34962})
        accessors.append({"bufferView": 2, "componentType": 5126, "count": len(shading), "type": "VEC3"})
        attributes["NORMAL"] = 2
        parts.append(shading.tobytes())
    binary = _padded(b"".join(parts), b"\x00")
    document = {
        "asset": {"version": "2.0", "generator": "emithran look engine"},
        "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}],
        "meshes": [{"primitives": [{"attributes": attributes, "indices": 1, "mode": 4}]}],
        "buffers": [{"byteLength": len(binary)}], "bufferViews": views, "accessors": accessors,
    }
    text = _padded(json.dumps(document, separators=(",", ":")).encode("utf-8"), b" ")
    length = 12 + 8 + len(text) + 8 + len(binary)
    return struct.pack("<III", MAGIC, 2, length) + struct.pack("<II", len(text), JSON_CHUNK) + text + struct.pack("<II", len(binary), BIN_CHUNK) + binary


def glb_problem(data: bytes) -> Optional[str]:
    """Why the bytes are not a whole GLB, or None when they are."""
    if len(data) < 20:
        return "the mesh is empty"
    magic, version, length = struct.unpack_from("<III", data, 0)
    if magic != MAGIC:
        return "the file is not a GLB mesh"
    if version != 2:
        return "the mesh is not glTF 2"
    if length != len(data):
        return "the mesh is cut short"
    return None


def vertex_normals(vertices: np.ndarray, faces: np.ndarray) -> np.ndarray:
    """A normal for each vertex, the triangles around it weighed by their area: what makes a mesh shade smooth."""
    positions = np.asarray(vertices, dtype=np.float64)
    triangles = np.asarray(faces, dtype=np.int64)
    across = np.cross(positions[triangles[:, 1]] - positions[triangles[:, 0]], positions[triangles[:, 2]] - positions[triangles[:, 0]])
    normals = np.zeros_like(positions)
    for corner in range(3):
        np.add.at(normals, triangles[:, corner], across)
    lengths = np.linalg.norm(normals, axis=1, keepdims=True)
    return (normals / np.where(lengths > 1e-12, lengths, 1.0)).astype(np.float32)
