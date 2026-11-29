"""
A stand-in generator for the tests: it makes a rounded lump as wide as the picture is. It reads no weights and it is not a look of
anything, so it lives with the tests and a worker cannot be started with it.
"""
import numpy as np
from PIL import Image

from glb import vertex_normals, write_glb


class Generator:
    name = "shape-stub (not a model)"
    device = "cpu"

    def load(self) -> None:
        return None

    def make(self, picture: Image.Image) -> bytes:
        width, height = picture.size
        rings, around = 24, 48
        polar = np.linspace(0.0, np.pi, rings)[:, None]
        turn = np.linspace(0.0, 2 * np.pi, around, endpoint=False)[None, :]
        x = (np.sin(polar) * np.cos(turn)) * (width / max(width, height))
        y = np.cos(polar) * np.ones_like(turn) * (height / max(width, height))
        z = (np.sin(polar) * np.sin(turn)) * 0.6
        vertices = np.stack([x, y, z], axis=-1).reshape(-1, 3)
        faces = []
        for ring in range(rings - 1):
            for step in range(around):
                a, b = ring * around + step, ring * around + (step + 1) % around
                c, d = a + around, b + around
                faces += [[a, c, b], [b, c, d]]
        triangles = np.array(faces)
        return write_glb(vertices, triangles, vertex_normals(vertices, triangles))
