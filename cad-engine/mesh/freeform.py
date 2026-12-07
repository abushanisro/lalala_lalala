"""
The free-form faces of a part read from a mesh: a thread's flank, a styled cover, a blend the CAD system wrote as a spline.

Such a face lies on no plane, cylinder, cone, sphere or torus, so mesh/regions.py leaves its triangles as they are: flat, each a
face of its own. A solid built that way is true to the file, but it has a thousand faces where the part has one, and everything
that counts faces afterwards (the features found, the edges to deburr) counts a thousand. So the facets that bend gently into
one another, away from every face that was understood, are gathered into one face again, on a smooth surface laid through their
corners (the kernel's plate surface: the thinnest sheet through given points). It is kept only when every corner lies on it
closely; a patch no smooth sheet over a plane passes through (one that wraps round on itself) stays the flat facets it was.

The surface is an approximation between the corners, as the triangles were: the face's edges are the triangles' own, and what
lies between is known only as well as the file says.
"""
from __future__ import annotations

import logging

import numpy as np

from OCC.Core.GeomPlate import GeomPlate_BuildPlateSurface, GeomPlate_MakeApprox, GeomPlate_PointConstraint
from OCC.Core.ShapeAnalysis import ShapeAnalysis_Surface
from OCC.Core.gp import gp_Pnt

from mesh.regions import FLAT_ANGLE, SHARP_ANGLE, Region, Regions
from mesh.surfaces import Surface, unit

logger = logging.getLogger(__name__)

#: A free-form face is believed from this many facets on.
MIN_FACETS = 8
#: A facet of more triangles than this is a flat face of the part with a shape of its own, not a piece of a curved one.
MAX_TRIANGLES_A_FACET = 2
#: The most corners a surface is laid through (the kernel's work grows with their cube): a larger patch is laid through a spread of them.
MAX_POINTS = 400
#: How far a corner may be from the surface laid through the patch, as a share of the patch's size, and in millimetres at most.
FIT_SHARE = 2.0e-3
FIT_MM = 0.05
#: How far the sheet may stand off a triangle's middle, in heights of that triangle's chord (see _laid).
BULGE = 4.0


def patches(regions: Regions, faces: list[Region]) -> list[list[int]]:
    """The groups of flat facets, each a face by itself so far, that bend gently into one another: indices into `faces`."""
    single = {face.facets[0]: index for index, face in enumerate(faces)
              if face.surface.kind == "plane" and len(face.facets) == 1 and len(regions.triangles_of[face.facets[0]]) <= MAX_TRIANGLES_A_FACET}
    seen: set[int] = set()
    found = []
    for facet in sorted(single):
        if facet in seen:
            continue
        seen.add(facet)
        patch, stack = [facet], [facet]
        while stack:
            f = stack.pop()
            for g in regions.near_to[f]:
                g = int(g)
                if g in single and g not in seen and FLAT_ANGLE < regions.turn(f, g) < SHARP_ANGLE:
                    seen.add(g)
                    patch.append(g)
                    stack.append(g)
        if len(patch) >= MIN_FACETS:
            found.append(sorted(single[f] for f in patch))
    return found


def sheet_through(points: np.ndarray):
    """The smooth surface through the points, or None where the kernel lays none."""
    if len(points) > MAX_POINTS:
        points = points[np.linspace(0, len(points) - 1, MAX_POINTS).astype(int)]
    try:
        plate = GeomPlate_BuildPlateSurface(3, 15, 2)
        for p in points:
            plate.Add(GeomPlate_PointConstraint(gp_Pnt(float(p[0]), float(p[1]), float(p[2])), 0))
        plate.Perform()
        if not plate.IsDone():
            return None
        size = float(np.linalg.norm(points.max(axis=0) - points.min(axis=0)))
        approximation = GeomPlate_MakeApprox(plate.Surface(), max(size * 1.0e-4, 1.0e-4), 24, 8, max(plate.G0Error(), size * 1.0e-3) * 10.0, 0)
        return approximation.Surface()
    except RuntimeError:   # the kernel's own refusal: the patch stays flat facets
        logger.info("no surface through a patch of %s points", len(points), exc_info=True)
        return None


def _chord_height(regions: Regions, facet: int, patch: set[int]) -> float:
    """How far under a smooth face a flat piece of it lies at its middle: its longest side times the most it turns from a
    neighbour in the patch, over eight."""
    corners = regions.mesh.points[regions.mesh.triangles[regions.probe_triangle[facet]]]
    longest = float(np.linalg.norm(np.roll(corners, -1, axis=0) - corners, axis=1).max())
    turn = max((regions.turn(facet, int(g)) for g in regions.near_to[facet] if int(g) in patch), default=0.0)
    return longest * turn / 8.0


def _pieces(regions: Regions, facets: list[int]) -> list[list[int]]:
    """The facets as the sets of them that hang together."""
    left = set(facets)
    found = []
    while left:
        seed = left.pop()
        piece, stack = [seed], [seed]
        while stack:
            for g in regions.near_to[stack.pop()]:
                g = int(g)
                if g in left:
                    left.discard(g)
                    piece.append(g)
                    stack.append(g)
        found.append(piece)
    return found


def _laid(regions: Regions, facets: list[int], halvings: int = 0) -> list[Region]:
    """
    The free-form faces a patch of facets is rebuilt as: one, where a smooth sheet passes through all its corners; otherwise
    those of its two halves, cut across its longest way. A patch that goes round on itself (a thread's flank, a full turn of
    it) is no sheet over any plane as a whole, but each half of it is. What still fits no sheet after four cuts, or is too
    small to cut, stays the flat facets it was (nothing is returned for it).
    """
    points = regions.points(facets)
    size = float(np.linalg.norm(points.max(axis=0) - points.min(axis=0)))
    patch = set(facets)
    surface = sheet_through(points)
    if surface is not None:
        analysis = ShapeAnalysis_Surface(surface)
        bound = min(FIT_MM, FIT_SHARE * size)

        def off(p) -> float:
            at = gp_Pnt(float(p[0]), float(p[1]), float(p[2]))
            return at.Distance(analysis.Value(analysis.ValueOfUV(at, bound)))

        if max(off(p) for p in points) <= bound:
            # The sheet passes through the corners; between them it must stay as near the triangles as a face of the part would.
            # A triangle of a curved face lies under it by about its own length times the angle it turns from its neighbours,
            # over eight (the height of a chord). A sheet that stands further off a triangle's middle than BULGE times that has
            # bulged between the corners: the patch is then cut smaller, or left flat.
            depths = [off(regions.probe[f]) for f in facets]
            if all(depth <= max(BULGE * _chord_height(regions, f, patch), regions.tolerance) for f, depth in zip(facets, depths)):
                normal = unit((regions.normal[facets] * regions.area[facets][:, None]).sum(axis=0))
                region = Region(Surface("free", origin=points.mean(axis=0), axis=normal), sorted(facets))
                # How deep the triangles' middles lie under the sheet: what the solid may differ from the mesh by here.
                region.fitted, region.depth = surface, max(depths)
                region.slack = float(sum(regions.area[f] * depth for f, depth in zip(facets, depths)))
                return [region]
    if halvings >= 4 or len(facets) < 2 * MIN_FACETS:
        return []
    middles = regions.probe[facets]
    longest = np.linalg.svd(middles - middles.mean(axis=0), full_matrices=False)[2][0]
    beyond = (middles - middles.mean(axis=0)) @ longest > 0.0
    made = []
    for half in ([f for f, far in zip(facets, beyond) if far], [f for f, far in zip(facets, beyond) if not far]):
        for piece in _pieces(regions, half):
            if len(piece) >= MIN_FACETS:
                made += _laid(regions, piece, halvings + 1)
    return made


def pieces_left(regions: Regions, faces: list[Region]) -> int:
    """How many flat facets are still pieces of a curved face that was not rebuilt: those in the patches no surface was laid through."""
    return sum(len(patch) for patch in patches(regions, faces))


def free_faces(regions: Regions, faces: list[Region]) -> tuple[list[Region], int]:
    """`faces` with each patch a smooth surface passes through replaced by a free-form face (or by a few, where it had to be
    cut), and how many were made."""
    made: list[Region] = []
    for patch in patches(regions, faces):
        made += _laid(regions, [faces[index].facets[0] for index in patch])
    if not made:
        return faces, 0
    replaced = {f for region in made for f in region.facets}
    return [face for face in faces if not (face.surface.kind == "plane" and len(face.facets) == 1 and face.facets[0] in replaced)] + made, len(made)
