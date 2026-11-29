"""
Step 1 of the bench (README.md): a shaded picture of each of the CAD engine's reference parts (cad-engine/test/benchmark_parts.py),
seen as a product picture shows a part, and the part's own triangles. The pictures are what the model is given; the triangles are what
its meshes are scored against (score_shape.py).

Runs in the CAD engine's image, with cad-engine mounted at /app: `python render_references.py <out folder>`.
"""
import struct
import sys
import zlib

import numpy as np

sys.path.insert(0, "/app")
sys.path.insert(0, "/app/test")
from benchmark_parts import REFERENCES  # noqa: E402
from OCC.Core.BRep import BRep_Tool  # noqa: E402
from OCC.Core.BRepMesh import BRepMesh_IncrementalMesh  # noqa: E402
from OCC.Core.TopAbs import TopAbs_FACE, TopAbs_REVERSED  # noqa: E402
from OCC.Core.TopExp import TopExp_Explorer  # noqa: E402
from OCC.Core.TopLoc import TopLoc_Location  # noqa: E402
from OCC.Core.TopoDS import topods  # noqa: E402

OUT = sys.argv[1]
SIZE = 1024


def triangles_of(part):
    BRepMesh_IncrementalMesh(part, 0.05, False, 0.15, True)
    found = []
    faces = TopExp_Explorer(part, TopAbs_FACE)
    while faces.More():
        face = topods.Face(faces.Current())
        faces.Next()
        location = TopLoc_Location()
        mesh = BRep_Tool.Triangulation(face, location)
        if mesh is None:
            continue
        move = location.Transformation()
        points = np.array([[p.X(), p.Y(), p.Z()] for p in (mesh.Node(i).Transformed(move) for i in range(1, mesh.NbNodes() + 1))])
        for i in range(1, mesh.NbTriangles() + 1):
            a, b, c = mesh.Triangle(i).Get()
            found.append(points[[a - 1, c - 1, b - 1]] if face.Orientation() == TopAbs_REVERSED else points[[a - 1, b - 1, c - 1]])
    return np.array(found)


def png(pixels):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    raw = b"".join(b"\x00" + row.tobytes() for row in pixels)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", pixels.shape[1], pixels.shape[0], 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


def picture(tris, azimuth_deg, elevation_deg):
    """The part seen from the front right and a little above, as a product picture shows one, on white."""
    azimuth, elevation = np.radians(azimuth_deg), np.radians(elevation_deg)
    forward = np.array([np.cos(elevation) * np.sin(azimuth), np.cos(elevation) * np.cos(azimuth), -np.sin(elevation)])
    right = np.cross(forward, [0, 0, 1.0]); right /= np.linalg.norm(right)
    up = np.cross(right, forward)
    corners = tris.reshape(-1, 3)
    centre = (corners.min(axis=0) + corners.max(axis=0)) / 2
    rel = tris - centre
    px, py = rel @ right, rel @ up
    scale = 0.78 * SIZE / max(px.max() - px.min(), py.max() - py.min())
    sx = SIZE / 2 + scale * (px - (px.max() + px.min()) / 2)
    sy = SIZE / 2 - scale * (py - (py.max() + py.min()) / 2)
    depth = rel @ forward
    normals = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    normals /= np.linalg.norm(normals, axis=1, keepdims=True) + 1e-12
    light = np.array([-0.35, -0.55, 0.76]); light /= np.linalg.norm(light)
    shade = 0.30 + 0.70 * np.clip(normals @ light, 0, 1) + 0.12 * np.clip(normals @ -forward, 0, 1) ** 8
    image = np.full((SIZE, SIZE, 3), 255, dtype=np.uint8)
    zbuffer = np.full((SIZE, SIZE), np.inf)
    metal = np.array([196.0, 201.0, 208.0])
    for i in range(len(tris)):
        xs, ys, zs = sx[i], sy[i], depth[i]
        x0, x1 = max(int(np.floor(xs.min())), 0), min(int(np.ceil(xs.max())), SIZE - 1)
        y0, y1 = max(int(np.floor(ys.min())), 0), min(int(np.ceil(ys.max())), SIZE - 1)
        if x0 > x1 or y0 > y1:
            continue
        det = (ys[1] - ys[2]) * (xs[0] - xs[2]) + (xs[2] - xs[1]) * (ys[0] - ys[2])
        if abs(det) < 1e-12:
            continue
        gx, gy = np.meshgrid(np.arange(x0, x1 + 1) + 0.5, np.arange(y0, y1 + 1) + 0.5)
        l0 = ((ys[1] - ys[2]) * (gx - xs[2]) + (xs[2] - xs[1]) * (gy - ys[2])) / det
        l1 = ((ys[2] - ys[0]) * (gx - xs[2]) + (xs[0] - xs[2]) * (gy - ys[2])) / det
        l2 = 1 - l0 - l1
        inside = (l0 >= -1e-6) & (l1 >= -1e-6) & (l2 >= -1e-6)
        z = l0 * zs[0] + l1 * zs[1] + l2 * zs[2]
        window = zbuffer[y0:y1 + 1, x0:x1 + 1]
        nearer = inside & (z < window)
        window[nearer] = z[nearer]
        # Both sides of a wall are shaded: an open shell shows its inside.
        lit = shade[i] if normals[i] @ forward <= 0 else 0.30 + 0.45 * np.clip(-(normals[i] @ light), 0, 1)
        image[y0:y1 + 1, x0:x1 + 1][nearer] = np.clip(metal * min(lit, 1.0), 0, 255).astype(np.uint8)
    covered = np.isfinite(zbuffer)
    z = np.where(covered, zbuffer, 1e6)
    step = 1.5 * scale / 6.4
    jump = (np.abs(np.diff(z, axis=0, prepend=z[:1])) > step / scale * 6.4) | (np.abs(np.diff(z, axis=1, prepend=z[:, :1])) > step / scale * 6.4)
    image[jump & covered] = (image[jump & covered] * 0.55).astype(np.uint8)
    return image


# The view each part is photographed from: a tray is seen from higher up so its inside shows.
VIEWS = {"mirror_cap": (-38.0, 24.0), "tray": (-34.0, 40.0), "rounded_block": (-38.0, 30.0), "lid": (-38.0, 30.0), "flange_boss": (-38.0, 28.0)}
for name, make in REFERENCES.items():
    tris = triangles_of(make()["part"])
    np.save(f"{OUT}/{name}.npy", tris.astype(np.float32))
    with open(f"{OUT}/{name}.png", "wb") as out:
        out.write(png(picture(tris, *VIEWS[name])))
    print(name, len(tris), "triangles")
