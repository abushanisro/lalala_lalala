"""
The faces found in a mesh (mesh/regions.py) as a solid of the kernel: each face on its own exact surface, bounded by the edges it
shares with its neighbours.

Where two faces meet, the mesh has a chain of triangle edges. Its corners lie on both faces' surfaces, so the edge between the two
faces is the curve through them that lies on both: a line, a circle, or (two holes crossing, a slanted cut through a cylinder) a
curve with no simple name. More points of that curve are found between the chain's corners, on both surfaces, and the curve is
laid through all of them. A chain ends where a third face begins; one that ends nowhere is a closed edge (the rim of a hole).

The solid is assembled the way the Parasolid reader assembles its own (parasolid/solid_builder.py): one kernel vertex per corner,
one kernel edge per chain, shared by its two faces, each face from its surface and its loops of edges, then the kernel's own
healing for the curves in each face's parameter space and the seams of closed surfaces.
"""
from __future__ import annotations

import logging
import math
from dataclasses import dataclass, field

import numpy as np

from OCC.Core.BRep import BRep_Builder, BRep_Tool
from OCC.Core.BRepAdaptor import BRepAdaptor_Curve
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeEdge, BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakeVertex
from OCC.Core.BRepCheck import BRepCheck_Analyzer
from OCC.Core.BRepClass3d import BRepClass3d_SolidClassifier
from OCC.Core.BRepGProp import brepgprop
from OCC.Core.BRepTopAdaptor import BRepTopAdaptor_FClass2d
from OCC.Core.Geom import Geom_Circle, Geom_ConicalSurface, Geom_CylindricalSurface, Geom_Plane, Geom_SphericalSurface, Geom_ToroidalSurface
from OCC.Core.GeomAPI import GeomAPI_Interpolate
from OCC.Core.GeomLProp import GeomLProp_SLProps
from OCC.Core.GProp import GProp_GProps
from OCC.Core.ShapeAnalysis import ShapeAnalysis_Surface
from OCC.Core.ShapeFix import ShapeFix_Shape, ShapeFix_Solid
from OCC.Core.TColgp import TColgp_HArray1OfPnt
from OCC.Core.TopAbs import TopAbs_FACE, TopAbs_IN, TopAbs_ON, TopAbs_SHELL
from OCC.Core.TopoDS import TopoDS_Compound, TopoDS_Face, TopoDS_Shell, TopoDS_Wire, topods
from OCC.Core.gp import gp_Ax2, gp_Ax3, gp_Dir, gp_Pnt, gp_Pnt2d

from mesh.regions import Region, Regions
from mesh.surfaces import Surface, perpendicular, unit

logger = logging.getLogger(__name__)

#: Points added between two corners of a chain, on both faces' surfaces, before a curve is laid through them.
BETWEEN = 3
#: Two faces cross along an edge when their surfaces' normals are at least this far apart there; nearer than that they run on
#: from one another, and the curve "both surfaces share" is no longer where their triangles meet.
CROSSING = math.radians(15.0)
#: A built face may differ in area from its triangles by this share of them (a coarse round face is some hundredths larger than
#: its strips), or, when it is a sliver, by this share of the whole part's area; beyond both it is a wrong face.
AREA_SHARE = 0.06
AREA_OF_ALL = 2.0e-5
#: The widest tolerance (mm, for a part of ordinary size) the healing may give an edge or a vertex.
MAX_HEALING_SHARE = 2.0e-4


class Unbuildable(Exception):
    """The faces do not make a solid. The message is this builder's own sentence."""


def pnt(p) -> gp_Pnt:
    return gp_Pnt(float(p[0]), float(p[1]), float(p[2]))


def direction(v) -> gp_Dir:
    return gp_Dir(float(v[0]), float(v[1]), float(v[2]))


@dataclass
class Chain:
    """The mesh edges between two faces, from one corner to the next (or once round, for a closed edge)."""
    corners: list[int]                 # mesh points in order; first == last when closed
    left: int                          # the face whose own way round runs along the chain as written
    right: int                         # the face on the other side
    closed: bool = False
    edges: list | None = None          # the kernel edges, in order, each running as the chain is written
    kind: str = ""                     # line | circle | curve | chord
    found: bool = False                # a circle or curve laid through points found between the corners, not through the corners alone


@dataclass
class Built:
    shape: object
    faces: int = 0
    bodies: int = 1
    cavities: int = 0
    edges: dict[str, int] = field(default_factory=dict)
    worst_edge_mm: float = 0.0         # how far a curved edge's own points are from the two surfaces it bounds
    worst_chord_mm: float = 0.0        # how far under a round face the deepest straight edge left along it lies
    wrong_faces: list[int] = field(default_factory=list)   # faces the kernel does not accept, or that do not cover what their facets cover


class SolidBuilder:
    def __init__(self, regions: Regions, faces: list[Region], straight: set[tuple[int, int]] | None = None) -> None:
        """`straight`: chains (named by their first two corners, either way round) to be built from their own straight pieces
        whatever curve could be found for them: see mesh/convert.py, which names the ones a first build got wrong."""
        self.straight = straight or set()
        self.regions = regions
        self.mesh = regions.mesh
        self.faces = faces
        self.tol = regions.tolerance
        #: The tolerance the kernel's vertices, edges and faces are made with: the file's own rounding, not the bound surfaces were grown with.
        self.fine = max(self.mesh.precision, 1.0e-7)
        self.builder = BRep_Builder()
        self.face_of = np.full(len(self.mesh.triangles), -1, dtype=np.int64)
        for index, face in enumerate(faces):
            for f in face.facets:
                self.face_of[regions.triangles_of[f]] = index
        self._vertex: dict[int, object] = {}
        self.chains: list[Chain] = []
        self.starts: dict[tuple[int, int], tuple[int, bool]] = {}   # first mesh edge of a chain, each way -> (chain, as written)
        self.edge_counts: dict[str, int] = {}
        self.worst_chord = 0.0             # how far under a round face the deepest straight edge left along it lies

    # --- the chains of mesh edges between faces -------------------------------------------------------------------------------------

    def find_chains(self) -> None:
        mesh, face_of = self.mesh, self.face_of
        triangles, across = mesh.triangles, mesh.across
        t, k = np.nonzero(face_of[across] != face_of[:, None])
        tails, heads = triangles[t, k], triangles[t, (k + 1) % 3]
        # Each boundary mesh edge is seen from both sides; it is kept as its own face runs along it (tail to head).
        self.half: dict[tuple[int, int], int] = {(int(a), int(b)): int(tri) for a, b, tri in zip(tails, heads, t)}
        around: dict[int, list[int]] = {}
        for a, b in self.half:
            around.setdefault(a, []).append(b)

        def between(a: int, b: int) -> tuple[int, int]:
            """The two faces a boundary mesh edge lies between."""
            first, second = int(face_of[self.half[(a, b)]]), int(face_of[self.half[(b, a)]])
            return (first, second) if first < second else (second, first)

        # A corner of the part: where the boundary does anything but pass straight through. Three faces meet there, or two
        # edges touch (the rim of a countersink that just reaches the edge of its plate: four mesh edges meet). A CAD system
        # gives both edges a vertex at such a place, the same one, and so is it done here.
        self.corner = {v for v, others in around.items() if len(others) != 2}
        used: set[tuple[int, int]] = set()

        def walk(a: int, b: int) -> list[int]:
            path = [a, b]
            used.add((min(a, b), max(a, b)))
            faces = between(a, b)
            while path[-1] not in self.corner and path[-1] != path[0]:
                here, before = path[-1], path[-2]
                following = [v for v in around[here] if v != before and between(here, v) == faces]
                if len(following) != 1:
                    break
                path.append(following[0])
                used.add((min(here, following[0]), max(here, following[0])))
            return path

        for v in sorted(self.corner):
            for w in around[v]:
                if (min(v, w), max(v, w)) not in used:
                    self._add_chain(walk(v, w))
        # What is left are edges that close on themselves. One is begun where nothing else touches it, if it has such a place.
        for (a, b) in sorted(self.half):
            if (min(a, b), max(a, b)) not in used:
                self._add_chain(walk(a, b))

    def _add_chain(self, path: list[int]) -> None:
        a, b = path[0], path[1]
        if (a, b) not in self.half:
            path = path[::-1]
            a, b = path[0], path[1]
        left = int(self.face_of[self.half[(a, b)]])
        right = int(self.face_of[self.half[(b, a)]])
        index = len(self.chains)
        self.chains.append(Chain(corners=path, left=left, right=right, closed=path[0] == path[-1]))
        self.starts[(path[0], path[1])] = (index, True)
        self.starts[(path[-1], path[-2])] = (index, False)

    # --- kernel geometry ---------------------------------------------------------------------------------------------------------

    def vertex(self, point: int):
        made = self._vertex.get(point)
        if made is None:
            made = BRepBuilderAPI_MakeVertex(pnt(self.mesh.points[point])).Vertex()
            self.builder.UpdateVertex(made, self.fine)
            self._vertex[point] = made
        return made

    def _between(self, a: np.ndarray, b: np.ndarray, first: Surface, second: Surface) -> list[np.ndarray]:
        """Points of the curve the two surfaces share, between two of its points: each starts on the straight line from one to the
        other and is dropped onto the two surfaces in turn until it lies on both."""
        found = []
        for step in range(1, BETWEEN + 1):
            p = a + (b - a) * (step / (BETWEEN + 1.0))
            for _ in range(60):
                p = p - first.distance(p[None, :])[0] * first.normal(p[None, :])[0]
                p = p - second.distance(p[None, :])[0] * second.normal(p[None, :])[0]
                if abs(float(first.distance(p[None, :])[0])) <= self.tol * 0.05:
                    break
            found.append(p)
        return found

    def _dense(self, chain: Chain) -> np.ndarray:
        first, second = self.faces[chain.left].surface, self.faces[chain.right].surface
        points = self.mesh.points[chain.corners]
        dense = [points[0]]
        for a, b in zip(points[:-1], points[1:]):
            dense.extend(self._between(a, b, first, second))
            dense.append(b)
        return np.array(dense)

    def edges(self, index: int) -> list:
        """
        The kernel edges of a chain, in order, each running as the chain is written. One edge wherever the chain is a curve both
        faces' surfaces share: a line, a circle through the chain's corners themselves (they are exact; where two faces only
        touch, as a fillet and the wall it runs into, points found between them are not), or, where the two faces cross, a
        circle or a free curve through the corners and the points found between them on both surfaces.

        Otherwise the chain's own straight pieces, one edge each. That is what there is where a flat facet left as it was
        written runs smoothly on from a round face: the two meet along the triangles' edge and along nothing else (the plane
        of the facet and the round surface touch far from it, if at all). Such an edge does not lie on the round surface but
        under it, by the height of the chord, and carries that as its tolerance: the kernel's way of saying how exactly two
        faces are known to meet.
        """
        chain = self.chains[index]
        if chain.edges is not None:
            return chain.edges
        points = self.mesh.points[chain.corners]
        start, end = self.vertex(chain.corners[0]), self.vertex(chain.corners[-1])
        made = None
        # Beside a free-form face nothing is known between the corners but the triangles' own edges.
        beside_free = "free" in (self.faces[chain.left].surface.kind, self.faces[chain.right].surface.kind)
        if not chain.closed and not beside_free:
            along = points[-1] - points[0]
            length = float(np.linalg.norm(along))
            if length > 0.0 and float(np.linalg.norm(np.cross(points - points[0], along / length), axis=1).max()) <= self.tol:
                if self._on_both(chain, (points[:-1] + points[1:]) / 2.0):
                    made, chain.kind = BRepBuilderAPI_MakeEdge(start, end).Edge(), "line"
        plain = beside_free or (chain.corners[0], chain.corners[1]) in self.straight
        if made is None and not plain:
            made = self._circle_edge(chain, points, start, end)
        if made is None and not plain and self._crossing(chain, points):
            dense = self._dense(chain)
            made = self._circle_edge(chain, dense, start, end) or self._curve_edge(chain, dense, start, end)
            chain.found = made is not None
        if made is not None:
            self.builder.UpdateEdge(made, self.fine)
            self.edge_counts[chain.kind] = self.edge_counts.get(chain.kind, 0) + 1
            chain.edges = [made]
            return chain.edges
        chain.kind = "chord"
        chain.edges = []
        for a, b in zip(chain.corners[:-1], chain.corners[1:]):
            piece = BRepBuilderAPI_MakeEdge(self.vertex(a), self.vertex(b)).Edge()
            middle = ((self.mesh.points[a] + self.mesh.points[b]) / 2.0)[None, :]
            under = max(self.faces[side].depth if self.faces[side].surface.kind == "free" else self.faces[side].surface.off(middle) for side in (chain.left, chain.right))
            self.worst_chord = max(self.worst_chord, under)
            self.builder.UpdateEdge(piece, max(self.tol, under))
            chain.edges.append(piece)
        self.edge_counts["chord"] = self.edge_counts.get("chord", 0) + len(chain.edges)
        return chain.edges

    def _crossing(self, chain: Chain, points: np.ndarray) -> bool:
        """Whether the two faces cross all along the chain (their surfaces' normals at least CROSSING apart at every corner): the
        curve they share is then well defined, and the points found between the corners lie on it."""
        first = self.faces[chain.left].surface.normal(points)
        second = self.faces[chain.right].surface.normal(points)
        return float(np.abs(np.einsum("ij,ij->i", first, second)).max()) <= math.cos(CROSSING)

    def _on_both(self, chain: Chain, points: np.ndarray) -> bool:
        return all(self.faces[side].surface.off(points) <= self.tol for side in (chain.left, chain.right))

    def _circle_edge(self, chain: Chain, through: np.ndarray, start, end):
        """The edge as an arc of the circle through the given points of the chain, when they lie on one and the arcs between
        them lie on both faces' surfaces."""
        if len(through) < (4 if chain.closed else 3):
            return None
        centre = through.mean(axis=0)
        _, spread, frame = np.linalg.svd(through - centre, full_matrices=False)
        normal = frame[2]
        if spread[1] < self.tol or float(np.abs((through - centre) @ normal).max()) > self.tol:
            return None
        u, v = frame[0], frame[1]
        x, y = (through - centre) @ u, (through - centre) @ v
        system = np.column_stack([2.0 * x, 2.0 * y, np.ones(len(x))])
        solution, _, rank, _ = np.linalg.lstsq(system, x * x + y * y, rcond=None)
        square = solution[2] + solution[0] ** 2 + solution[1] ** 2
        if rank < 3 or square <= 0.0:
            return None
        radius = math.sqrt(square)
        middle = centre + solution[0] * u + solution[1] * v
        if float(np.abs(np.linalg.norm(through - middle, axis=1) - radius).max()) > self.tol or radius > 1.0e4 * self.mesh.size:
            return None
        # The circle runs the way the chain does: counter-clockwise about its normal from the first point through the second.
        first = through[0] - middle
        if float(np.cross(first, through[1] - middle) @ normal) < 0.0:
            normal = -normal
        side = np.cross(normal, first)
        angles = np.arctan2((through - middle) @ side, (through - middle) @ first) % (2.0 * math.pi)
        angles[0] = 0.0   # the first point is where the angle is counted from (rounding can make it just under a full turn)
        if chain.closed:
            angles[-1] = 2.0 * math.pi
        if (np.diff(angles) <= 0.0).any():
            return None   # the points do not follow one another round the circle
        halfway = (angles[:-1] + angles[1:]) / 2.0
        if not self._on_both(chain, middle + np.outer(np.cos(halfway), first) + np.outer(np.sin(halfway), side)):
            return None
        circle = Geom_Circle(gp_Ax2(pnt(middle), direction(normal), direction(first)), radius)
        made = BRepBuilderAPI_MakeEdge(circle, start, end, 0.0, float(angles[-1]))
        if not made.IsDone():
            return None
        chain.kind = "circle"
        return made.Edge()

    def _curve_edge(self, chain: Chain, dense: np.ndarray, start, end):
        """The edge as a smooth curve through the chain's points and the points found between them. None where the kernel lays
        no curve through them (points that fall together): the chain is then built from its straight pieces."""
        points = dense[:-1] if chain.closed else dense
        array = TColgp_HArray1OfPnt(1, len(points))
        for i, p in enumerate(points, 1):
            array.SetValue(i, pnt(p))
        try:
            interpolation = GeomAPI_Interpolate(array, chain.closed, self.tol * 0.1)
            interpolation.Perform()
            if not interpolation.IsDone():
                return None
            curve = interpolation.Curve()
            made = BRepBuilderAPI_MakeEdge(curve, start, end, curve.FirstParameter(), curve.LastParameter())
            if not made.IsDone():
                return None
        except RuntimeError:   # the kernel's own refusal (a construction error): logged, and the plain edge stands in
            logger.info("no curve through a chain of %s points", len(points), exc_info=True)
            return None
        chain.kind = "curve"
        return made.Edge()

    def surface(self, face: Region):
        """The kernel surface of a face, and whether its own normal points into the part (the face is then built reversed). A
        closed surface is turned so that it closes on itself where the face is not, when the face leaves such a place."""
        s = face.surface
        if s.kind == "free":
            made = face.fitted
        elif s.kind == "plane":
            made = Geom_Plane(pnt(s.origin), direction(s.axis))
        elif s.kind == "sphere":
            # The poles and the seam between them are put on the far side from the face's own middle.
            towards = unit(self.regions.points(face.facets).mean(axis=0) - s.origin)
            if float(np.linalg.norm(towards)) < 0.5:
                towards = np.array([0.0, 0.0, 1.0])
            axis = perpendicular(towards)[0]
            made = Geom_SphericalSurface(gp_Ax3(pnt(s.origin), direction(axis), direction(-towards)), s.radius)
        else:
            frame = gp_Ax3(pnt(s.origin), direction(s.axis), direction(self._seam_side(face)))
            if s.kind == "cylinder":
                made = Geom_CylindricalSurface(frame, s.radius)
            elif s.kind == "cone":
                made = Geom_ConicalSurface(frame, s.angle, 0.0)
            else:
                made = Geom_ToroidalSurface(frame, s.radius, s.minor)
        probe_facet = max(face.facets, key=lambda f: self.regions.area[f])
        probe = self.regions.probe[probe_facet]
        uv = ShapeAnalysis_Surface(made).ValueOfUV(pnt(probe), self.tol)
        properties = GeomLProp_SLProps(made, uv.X(), uv.Y(), 1, 1.0e-9)
        if not properties.IsNormalDefined():
            raise Unbuildable("a face's surface has no normal where the face is")
        n = properties.Normal()
        outward = float(np.array([n.X(), n.Y(), n.Z()]) @ self.regions.normal[probe_facet]) > 0.0
        return made, not outward

    def _seam_side(self, face: Region) -> np.ndarray:
        """The direction, across the axis, in which a round surface closes on itself: the middle of the widest stretch of angle
        the face leaves free (any direction for a face that goes all the way round)."""
        s = face.surface
        u, v = perpendicular(s.axis)
        local = self.regions.points(face.facets) - s.origin
        angles = np.sort(np.arctan2(local @ v, local @ u))
        gaps = np.diff(np.r_[angles, angles[0] + 2.0 * math.pi])
        widest = int(np.argmax(gaps))
        middle = angles[widest] + gaps[widest] / 2.0
        return math.cos(middle) * u + math.sin(middle) * v

    # --- faces -------------------------------------------------------------------------------------------------------------------

    def loops(self, index: int) -> list[list[tuple[int, bool]]]:
        """The face's boundary as loops of (chain, as written), each running with the face on its left seen from outside."""
        mine = [(i, True) for i, chain in enumerate(self.chains) if chain.left == index]
        mine += [(i, False) for i, chain in enumerate(self.chains) if chain.right == index]
        waiting = set(mine)
        loops = []
        while waiting:
            first = min(waiting)
            loop = []
            current = first
            while current in waiting:
                waiting.discard(current)
                loop.append(current)
                current = self._following(index, current)
                if current is None:
                    raise Unbuildable("a face's boundary does not close")
            if current != first:
                raise Unbuildable("a face's boundary does not close")
            loops.extend(self._unpinched(loop))
        return loops

    def _unpinched(self, loop: list[tuple[int, bool]]) -> list[list[tuple[int, bool]]]:
        """
        A boundary that passes through one corner twice (the rim of a countersink that just reaches the edge of its plate) as
        the closed loops it is made of, each cut off where the boundary comes back to a corner it has already left. Each keeps
        its own way round, and the loops share that corner: the form a CAD system writes such a face in.
        """
        loops, open_steps, left_at = [], [], {}
        for step in loop:
            chain = self.chains[step[0]]
            corner = chain.corners[0] if step[1] else chain.corners[-1]
            if corner in left_at:
                cut = left_at[corner]
                for gone in open_steps[cut:]:
                    gone_chain = self.chains[gone[0]]
                    left_at.pop(gone_chain.corners[0] if gone[1] else gone_chain.corners[-1], None)
                loops.append(open_steps[cut:])
                open_steps = open_steps[:cut]
            left_at[corner] = len(open_steps)
            open_steps.append(step)
        loops.append(open_steps)
        return loops

    def _following(self, index: int, step: tuple[int, bool]) -> tuple[int, bool] | None:
        """The chain that leaves the corner this one arrives at, turning round that corner inside the face."""
        chain = self.chains[step[0]]
        corners = chain.corners if step[1] else chain.corners[::-1]
        before, corner = corners[-2], corners[-1]
        mesh = self.mesh
        triangle = self.half[(before, corner)]
        for _ in range(100000):
            k = int(np.flatnonzero(mesh.triangles[triangle] == corner)[0])   # the edge that leaves the corner in this triangle
            leaving = (corner, int(mesh.triangles[triangle, (k + 1) % 3]))
            if leaving in self.half and self.half[leaving] == triangle:
                return self.starts.get(leaving)
            triangle = int(mesh.across[triangle, k])
            if self.face_of[triangle] != index:
                return None
        return None

    def face(self, index: int):
        region = self.faces[index]
        surface, reverse = self.surface(region)
        loops = self.loops(index)
        if not loops:
            # A face with no edge: a whole sphere or torus.
            made = BRepBuilderAPI_MakeFace(surface, self.fine).Face()
            return topods.Face(made.Reversed()) if reverse else made
        face = TopoDS_Face()
        self.builder.MakeFace(face, surface, self.fine)
        for loop in loops:
            wire = TopoDS_Wire()
            self.builder.MakeWire(wire)
            for chain_index, as_written in loop:
                pieces = self.edges(chain_index)
                for edge in (pieces if as_written else pieces[::-1]):
                    self.builder.Add(wire, edge if as_written else edge.Reversed())
            self.builder.Add(face, wire.Reversed() if reverse else wire)
        return topods.Face(face.Reversed()) if reverse else face

    def _inside(self, built, region: Region) -> gp_Pnt2d:
        """
        A place on the face's surface that the face must cover: the middle, in the surface's own two coordinates, of the three
        corners of its largest triangle. (The triangle's middle in space, dropped onto the surface, will not do: on a narrow
        ring cut into wide pieces it lands beside the ring, by the height of the chord.)
        """
        surface = BRep_Tool.Surface(built)
        analysis = ShapeAnalysis_Surface(surface)
        facet = max(region.facets, key=lambda f: self.regions.area[f])
        corners = self.mesh.points[self.mesh.triangles[self.regions.probe_triangle[facet]]]
        places = [analysis.ValueOfUV(pnt(corner), self.tol) for corner in corners]
        u, v = [place.X() for place in places], [place.Y() for place in places]
        # Round a closed surface the three corners are taken on the same turn as the first.
        if surface.IsUPeriodic():
            u = [u[0]] + [value - surface.UPeriod() * round((value - u[0]) / surface.UPeriod()) for value in u[1:]]
        if surface.IsVPeriodic():
            v = [v[0]] + [value - surface.VPeriod() * round((value - v[0]) / surface.VPeriod()) for value in v[1:]]
        return gp_Pnt2d(sum(u) / 3.0, sum(v) / 3.0)

    def round_chains(self, index: int, found_only: bool) -> list[tuple[int, int]]:
        """The chains round a face that were built as a circle or a curve, each named by its first two corners both ways round:
        the ones to build straight if the face came out wrong. `found_only`: only those whose curve was found between their
        corners, not fixed by the corners alone (the first to doubt)."""
        names = []
        for chain in self.chains:
            if chain.kind in ("circle", "curve") and (chain.found or not found_only) and index in (chain.left, chain.right):
                names += [(chain.corners[0], chain.corners[1]), (chain.corners[-1], chain.corners[-2])]
        return names

    def edge_error(self) -> float:
        """How far the built curved edges' own points are from the surfaces of the two faces they bound, at worst. (A chord's
        distance is known when it is made, and is its tolerance.)"""
        worst = 0.0
        for chain in self.chains:
            if chain.kind not in ("circle", "curve") or not chain.edges:
                continue
            curve = BRepAdaptor_Curve(chain.edges[0])
            low, high = curve.FirstParameter(), curve.LastParameter()
            samples = np.array([[p.X(), p.Y(), p.Z()] for p in (curve.Value(low + (high - low) * i / 16.0) for i in range(17))])
            for side in (chain.left, chain.right):
                worst = max(worst, self.faces[side].surface.off(samples))
        return worst

    def build(self) -> Built:
        """
        The solid. A mesh can hold several closed skins: each one facing outwards is a body, each one facing inwards is a cavity
        of the body around it. One body gives a solid; several, a compound of solids.
        """
        self.find_chains()
        mesh = self.mesh
        skin_of = np.zeros(len(mesh.triangles), dtype=np.int64)
        for number, members in enumerate(mesh.skins):
            skin_of[members] = number
        shells = [TopoDS_Shell() for _ in mesh.skins]
        for shell in shells:
            self.builder.MakeShell(shell)
        made: list[list[tuple[int, object]]] = [[] for _ in mesh.skins]
        for index, region in enumerate(self.faces):
            face = self.face(index)
            skin = int(skin_of[self.regions.triangles_of[region.facets[0]][0]])
            made[skin].append((index, face))
            self.builder.Add(shells[skin], face)

        limit = max(mesh.size * MAX_HEALING_SHARE, self.tol * 4.0, self.worst_chord * 1.5)
        healed, wrong = [], []
        whole = float(mesh.areas.sum())
        for shell, its_faces in zip(shells, made):
            fix = ShapeFix_Shape(shell)
            fix.SetPrecision(self.tol)
            fix.SetMaxTolerance(limit)
            # The healing is wanted for what a face still lacks: its edges' curves in the surface's own coordinates, the seam of
            # a closed surface. Which way each loop runs and each face looks is known from the mesh itself, and is not the
            # kernel's to change. Left to its own rules it cuts up a boundary that passes through one corner twice (a countersink
            # whose rim just reaches the edge of the plate) and then turns the pieces, and the face's holes with them.
            fix.FixFaceTool().SetFixOrientationMode(0)
            fix.FixFaceTool().SetFixLoopWiresMode(0)
            fix.FixShellTool().SetFixOrientationMode(0)
            fix.Perform()
            healed.append(fix.Shape())
            context = fix.Context()
            for index, face in its_faces:
                # Each face must still be one face the kernel accepts, and must cover what its facets cover. A face laid on the
                # wrong side of its edges (the rest of a cylinder instead of the strip between two lines) is the one mistake a
                # closed, valid solid can still hide: so a place among the face's own triangles must lie inside the built face,
                # and the face's area must be about its facets'.
                applied = context.Apply(face)
                if applied.ShapeType() != TopAbs_FACE:
                    wrong.append(index)
                    continue
                built = topods.Face(applied)
                region = self.faces[index]
                state = BRepTopAdaptor_FClass2d(built, 1.0e-9).Perform(self._inside(built, region), True)   # True: a closed surface's seam is allowed for
                properties = GProp_GProps()
                brepgprop.SurfaceProperties(built, properties)
                meshed = float(self.regions.area[region.facets].sum())
                differs = abs(properties.Mass() - meshed)
                # A face on a round surface is larger than its flat triangles, a little; a face that is larger or smaller by more
                # than a few hundredths, and by more than a sliver's worth, has lost a hole or gained what is not its own.
                if (state not in (TopAbs_IN, TopAbs_ON) or (meshed > 0.0 and not 0.5 <= properties.Mass() / meshed <= 2.0)
                        or (differs > AREA_SHARE * meshed and differs > AREA_OF_ALL * whole) or not BRepCheck_Analyzer(built).IsValid()):
                    wrong.append(index)

        bodies, cavities = [], []
        for number, shape in enumerate(healed):
            if shape.ShapeType() != TopAbs_SHELL:
                raise Unbuildable("the faces of one closed skin do not join into one shell")
            (bodies if mesh.skin_volumes[number] > 0.0 else cavities).append((number, topods.Shell(shape)))
        if not bodies:
            raise Unbuildable("the mesh has no skin that faces outwards")
        solids = [ShapeFix_Solid().SolidFromShell(shell) for _, shell in bodies]
        for number, shell in cavities:
            inside = pnt(mesh.points[mesh.triangles[mesh.skins[number][0], 0]])
            owner = next((solid for solid in solids if BRepClass3d_SolidClassifier(solid, inside, self.tol).State() == TopAbs_IN), None)
            if owner is None:
                raise Unbuildable("a skin that faces inwards is inside no body")
            self.builder.Add(owner, shell)
        if len(solids) == 1:
            shape = solids[0]
        else:
            shape = TopoDS_Compound()
            self.builder.MakeCompound(shape)
            for solid in solids:
                self.builder.Add(shape, solid)
        return Built(shape=shape, faces=len(self.faces), bodies=len(solids), cavities=len(cavities), edges=dict(self.edge_counts),
                     worst_edge_mm=self.edge_error(), worst_chord_mm=self.worst_chord, wrong_faces=wrong)

