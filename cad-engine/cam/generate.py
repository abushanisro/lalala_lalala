"""
A part's NC programs generated from its 3D model: no CAM system needed. 3-axis milling in setups, written as Fanuc-style G-code that the
same reader, motion model and backplot as an uploaded program then time and draw (cam/gcode.py, cam/motion.py, cam/toolpath.py).

How the paths are planned (the methods CAM systems use for prismatic parts)
  setups       the part lies on its largest face: setup 1 cuts from the top (+Z of the part's thinnest direction), setup 2 from the
               bottom after a flip, and one setup per side direction that has holes. Each program carries its frame as a comment,
               `(MODEL FRAME ox oy oz xx xy xz yx yy yz zx zy zz)`: model point = origin + x * X + y * Y + z * Z, so its toolpath is
               drawn on the model with no shift.
  facing       the stock allowance on the top (and bottom) face, a face mill in zig-zag passes.
  roughing     waterline (Z-level) roughing: the part's mesh is cut into levels; at each level the tool may not enter the part's
               shadow from the tool side (every triangle reaching above the level, a conservative envelope that cannot gouge), and
               clears the stock around it in contour-parallel passes: offsets of the shadow at the tool radius plus a stock-to-leave,
               a stepover apart. A pocket is a hole in the shadow, so the same offsets clear it from the middle outwards. The
               bottom setup clears only what the top could not reach.
  cutters      the roughing end mill is the one that roughs the part soonest (its pockets decide: what a big cutter cannot enter is
               rest-roughed at a smaller cutter's rate); the finishing cutter is half of it; a corner cutter that fits the tightest
               inside corner then cleans only what the finishing cutter leaves in the corners.
  finishing    walls: the shadow's contour at the tool radius, every finishing step down; floors: offsets over every flat face
               facing the tool, at its exact height.
  holes        cylindrical holes (concave cylinders, found on the B-rep) along a setup's axis and no wider than the roughing cutter:
               spot drilled, then drilled (G81) or peck drilled (G83, deeper than 3 x D), from their open end.
  threads      a model carries no thread, so the drawing's thread callouts say which holes are tapped: each is matched to holes at
               its tap drill or major diameter, drilled at the tap drill and rigid tapped (G84).

What it does not do, and says so (warnings): 3D surfacing beyond Z-level steps, 4th/5th axis, undercuts, side pockets, thread milling,
turning. The share of the material to remove that no setup reaches is reported.

Cutting data are tool makers' metric tables by material group (CUTTING, sources there), listed in `assumptions`; the machine's
spindle and feed limits clamp them.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

import numpy as np

VERSION = "cam-gen-2"

# Practical metric cutting data for solid carbide end mills, carbide drills, an indexable face mill and machine taps, by material group,
# from tool makers' published speed and feed tables (Haas Tooling metric sheets by ISO / VDI 3323 material group; Helical HVTI-6 for
# titanium), mid values of the published ranges:
#   end mills    Haas HTM / HSAM2 metric "heavy side milling" (radial 0.5 x D, axial 1.5 x D published): vc m/min and the feed per tooth
#                at each cutter diameter (D6 / D10 / D12 / D16 / D20 / D25, interpolated between). The axial depth is about 70% of the
#                published 1.5 x D (`ap`, a share of D, at most AP_MAX_MM), the radial stepover `ae` a share of D. Finishing runs at the
#                same speed with 70% of the roughing feed per tooth (the walls' last 0.3 mm).
#   drills       Haas carbide drills (TSC) metric: vc and the feed per revolution at each drill diameter (D3 / D6 / D10 / D16 / D20).
#   face mill    Haas HCSNP metric: vc and the feed per tooth, the middle of each range.
#   taps         Haas ALU+TI-NI and stainless + cast taps: vc m/min; a tap feeds its pitch a revolution.
# Titanium's end mill feed per tooth is Helical's HEM chip load (radial <= 10%) cut to 60% for the 0.5 x D stepover, as no table gives
# conventional side milling of titanium per diameter.
#   https://haascnc.com/content/dam/haascnc/ecommerce-assets/linedrawings/milling/end_mills/speeds-and-feeds/End%20Mills_03-3136%20to%2003-3155,%20HTM,%20Speeds%20and%20Feeds,%20Metric.pdf
#   https://haascnc.com/content/dam/haascnc/ecommerce-assets/linedrawings/milling/end_mills/speeds-and-feeds/(03-0998%20to%2003-1039)%20Speed%20and%20Feed%20Metric%203%20flute%20endmills.pdf
#   https://haascnc.com/content/dam/haascnc/ecommerce-assets/linedrawings/holemaking/carbide_drills/speed-n-feeds/Carbide%20Drills,%20General%20Purpose%20(TSC),%20Speeds%20and%20Feeds,%20Metric.pdf
#   https://haascnc.com/content/dam/haascnc/ecommerce-assets/linedrawings/milling/milling_inserts/speeds-n-feeds/HCSNP%20(02-0974%20to%2002-0978)%20Speeds_Feeds%20_%20METRIC.pdf
#   https://www.haascnc.com/content/dam/haascnc/ecommerce-assets/speeds-and-feeds/Haas_ALU+TI-NI_Feeds_Speeds.pdf
#   https://haascnc.com/content/dam/haascnc/ecommerce-assets/speeds-and-feeds/Haas_Stainless%20%2BCast%20Taps_Feeds_Speeds.pdf
#   https://ecomm.productivity.com/customer/docs/skudocs/SF_HVTI-6.pdf
CUTTING: Dict[str, Dict[str, Any]] = {
    "aluminium": {
        "vc": 610.0, "fz": ((6, 0.076), (10, 0.114), (12, 0.152), (16, 0.168), (20, 0.191), (25, 0.254)), "ap": 1.0, "ae": 0.5, "flutes": 3,
        "drill_vc": 200.0, "drill_f": ((3, 0.08), (6, 0.18), (10, 0.28), (16, 0.35), (20, 0.40)),
        "face_vc": 440.0, "face_fz": 0.20, "tap_vc": 17.5,
    },
    "steel": {
        "vc": 152.0, "fz": ((6, 0.041), (10, 0.056), (12, 0.079), (16, 0.094), (20, 0.109), (25, 0.12)), "ap": 1.0, "ae": 0.5, "flutes": 4,
        "drill_vc": 100.0, "drill_f": ((3, 0.09), (6, 0.19), (10, 0.23), (16, 0.29), (20, 0.35)),
        "face_vc": 190.0, "face_fz": 0.15, "tap_vc": 12.0,
    },
    "stainless": {
        "vc": 91.0, "fz": ((6, 0.033), (10, 0.046), (12, 0.066), (16, 0.071), (20, 0.079), (25, 0.085)), "ap": 0.7, "ae": 0.4, "flutes": 4,
        "drill_vc": 55.0, "drill_f": ((3, 0.07), (6, 0.15), (10, 0.19), (16, 0.23), (20, 0.25)),
        "face_vc": 120.0, "face_fz": 0.12, "tap_vc": 5.0,
    },
    "titanium": {
        "vc": 49.0, "fz": ((6, 0.031), (10, 0.047), (12, 0.059), (16, 0.075), (20, 0.087), (25, 0.11)), "ap": 0.5, "ae": 0.3, "flutes": 4,
        "drill_vc": 40.0, "drill_f": ((3, 0.05), (6, 0.09), (10, 0.12), (16, 0.14), (20, 0.16)),
        "face_vc": 50.0, "face_fz": 0.10, "tap_vc": 3.0,
    },
    "cast_iron": {
        "vc": 113.0, "fz": ((6, 0.036), (10, 0.048), (12, 0.066), (16, 0.081), (20, 0.094), (25, 0.11)), "ap": 1.0, "ae": 0.5, "flutes": 4,
        "drill_vc": 110.0, "drill_f": ((3, 0.11), (6, 0.23), (10, 0.29), (16, 0.35), (20, 0.40)),
        "face_vc": 145.0, "face_fz": 0.20, "tap_vc": 15.0,
    },
}
# Unit power, kW a cm3/min of metal removed (Machinery's Handbook, "power constants" Kp in hp per in3/min, x 0.7457 kW / 16.387 cm3):
# aluminium alloys 0.25, carbon and alloy steel (~200 HB) 0.90, austenitic stainless 1.20, titanium alloys 0.70, grey cast iron 0.55.
# A cut may take at most the spindle's power x SPINDLE_EFFICIENCY: published heavy-milling data assume a rigid, powerful machine, and a
# D25 cutter at aluminium's table values would remove ~1,800 cm3/min, ~20 kW at the cutter.
UNIT_POWER_KW_MIN_CM3: Dict[str, float] = {"aluminium": 0.0114, "steel": 0.0410, "stainless": 0.0546, "titanium": 0.0318,
                                           "cast_iron": 0.0250}
SPINDLE_EFFICIENCY = 0.8
ASSUMED_SPINDLE_KW = 15.0   # a machining centre's spindle when its record states none
FINISH_FZ = 0.7             # finishing feed per tooth as a share of roughing's
AP_MAX_MM = 25.0            # an end mill's axial depth of cut at most its usual flute length
END_MILLS = (25.0, 20.0, 16.0, 12.0, 10.0, 8.0, 6.0, 5.0, 4.0, 3.0)


def _by_diameter(table: Sequence[Tuple[float, float]], d: float) -> float:
    """A value of a table by cutter diameter, linear between its rows and held at its ends (a D3 end mill takes D6's feed x 3/6)."""
    if d <= table[0][0]:
        return table[0][1] * max(d, 1.0) / table[0][0]
    for (d0, v0), (d1, v1) in zip(table, table[1:]):
        if d <= d1:
            return v0 + (v1 - v0) * (d - d0) / (d1 - d0)
    return table[-1][1]
STOCK_TOP_MM = 1.5          # facing allowance on the top and the bottom face
STOCK_SIDE_MM = 2.0         # on each side of the part's box
LEAVE_XY_MM = 0.3           # roughing stock-to-leave on walls
LEAVE_Z_MM = 0.2            # and on floors
CLEARANCE_MM = 5.0          # safe plane above the stock
MAX_LEVELS = 400
MAX_MOVES = 1_500_000


@dataclass
class Frame:
    origin: np.ndarray            # model coordinates of the program zero
    axes: np.ndarray              # rows: the program's X, Y, Z in model coordinates

    def to_local(self, p: np.ndarray) -> np.ndarray:
        return (np.asarray(p, dtype=float) - self.origin) @ self.axes.T

    def to_model(self, p: np.ndarray) -> np.ndarray:
        return self.origin + np.asarray(p, dtype=float) @ self.axes

    def comment(self) -> str:
        vals = list(self.origin) + list(self.axes.reshape(-1))
        return "(MODEL FRAME " + " ".join(f"{v:.6f}" for v in vals) + ")"


def read_frame(text: str) -> Optional[Frame]:
    """The setup frame a generated program carries, or None for any other program."""
    import re
    m = re.search(r"\(MODEL FRAME ((?:\s*[-+]?\d+(?:\.\d*)?(?:[eE][-+]?\d+)?){12})\s*\)", text[:4000])
    if not m:
        return None
    vals = [float(v) for v in m.group(1).split()]
    return Frame(np.array(vals[:3]), np.array(vals[3:]).reshape(3, 3))


@dataclass
class Tool:
    number: int
    kind: str           # face | end | finish | spot | drill | tap
    diameter: float
    teeth: int
    label: str
    rpm: float = 0.0
    feed: float = 0.0
    plunge: float = 0.0
    vc: float = 0.0     # cutting speed at the rpm used, m/min (the machine's spindle limit can hold it under the table's)
    fz: float = 0.0     # feed per tooth, mm (a drill or a tap: feed per revolution)
    ap: float = 0.0     # axial depth of cut, mm (end mills roughing)
    ae: float = 0.0     # radial stepover, mm
    pitch: float = 0.0  # a tap's thread pitch, mm


@dataclass
class Op:
    tool: Tool
    label: str
    # ("rapid"|"feed", x, y, z, feed) in the setup's top-frame coordinates, or ("drill", x, y, z_entry, z_bottom, peck)
    moves: List[Tuple] = field(default_factory=list)


@dataclass
class Thread:
    """A tapped thread the drawing calls for: its size as written, nominal diameter, pitch and how many holes carry it."""
    size: str
    nominal: float
    pitch: float
    count: int
    length: Optional[float] = None      # the thread's length the callout states

    @property
    def tap_drill(self) -> float:
        """The tap drill: nominal less one pitch (about 75% thread, ISO 2306 / tap makers' tables), to 0.1 mm."""
        return round(self.nominal - self.pitch, 1)


@dataclass
class Hole:
    axis: np.ndarray        # unit, model; drilling runs along -axis from the entry (the tool comes from +axis)
    entry: np.ndarray       # model point on the axis at the open end
    depth: float
    diameter: float
    through: bool
    breakthrough: float = 0.0   # how far past a through hole's far end the drill may go and stay out of the material
    thread: Optional[Thread] = None

    @property
    def drill(self) -> float:
        """The drill it is made with: a tapped hole's tap drill (a model may draw it at the thread's major diameter), else its own size."""
        return self.thread.tap_drill if self.thread else self.diameter


# --------------------------------------------------------------------------------------------------------------------------- geometry

def _mesh(shape: Any, deflection: float) -> Tuple[np.ndarray, np.ndarray]:
    """The shape's triangles (n, 3, 3) and each face's index, in model coordinates."""
    from OCC.Core.BRep import BRep_Tool  # type: ignore
    from OCC.Core.BRepMesh import BRepMesh_IncrementalMesh  # type: ignore
    from OCC.Core.TopAbs import TopAbs_FACE, TopAbs_REVERSED  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopLoc import TopLoc_Location  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore

    BRepMesh_IncrementalMesh(shape, deflection, False, 0.3, True).Perform()
    tris: List[np.ndarray] = []
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    while exp.More():
        face = topods.Face(exp.Current())
        loc = TopLoc_Location()
        tri = BRep_Tool.Triangulation(face, loc)
        if tri is not None:
            trsf = loc.Transformation()
            nodes = np.array([[p.X(), p.Y(), p.Z()] for p in (tri.Node(i).Transformed(trsf) for i in range(1, tri.NbNodes() + 1))])
            idx = np.array([tri.Triangle(i).Get() for i in range(1, tri.NbTriangles() + 1)], dtype=int) - 1
            if len(idx):
                if face.Orientation() == TopAbs_REVERSED:
                    idx = idx[:, [0, 2, 1]]      # wound so each triangle's normal is the face's outward normal
                tris.append(nodes[idx])
        exp.Next()
    if not tris:
        raise ValueError("the model has no surface to machine")
    return np.concatenate(tris), np.zeros(0)


class _Outside:
    """Whether a point is out of the material: one classifier for the shape, asked many times (building one costs far more than asking)."""

    def __init__(self, shape: Any):
        from OCC.Core.BRepClass3d import BRepClass3d_SolidClassifier  # type: ignore
        self._classifier = BRepClass3d_SolidClassifier(shape)

    def __call__(self, p: Sequence[float]) -> bool:
        from OCC.Core.TopAbs import TopAbs_OUT  # type: ignore
        from OCC.Core.gp import gp_Pnt  # type: ignore
        self._classifier.Perform(gp_Pnt(float(p[0]), float(p[1]), float(p[2])), 1e-6)
        return self._classifier.State() == TopAbs_OUT


def _uv_bounds(face: Any) -> Tuple[float, float, float, float]:
    try:
        from OCC.Core.BRepTools import breptools  # type: ignore
        return breptools.UVBounds(face)
    except Exception:
        from OCC.Core.BRepTools import breptools_UVBounds  # type: ignore
        return breptools_UVBounds(face)


def _clear_column(outside: "_Outside", start: np.ndarray, direction: np.ndarray, length: float, step: float) -> bool:
    """Whether the line from `start` along `direction` for `length` mm stays out of the material (sampled every `step` mm)."""
    n = max(1, min(80, int(math.ceil(length / step))))
    return all(outside(start + direction * (length * k / n)) for k in range(n + 1))


def find_holes(shape: Any, directions: Sequence[np.ndarray], outside: Optional[_Outside] = None,
               box: Optional[Tuple[np.ndarray, np.ndarray]] = None) -> Tuple[List[Hole], int, int]:
    """
    Cylindrical holes whose axis runs along one of `directions` (unit, model): concave cylinders (the axis inside them is not material),
    coaxial faces of one diameter joined. Returns the holes with the direction the tool comes from, and how many holes run along no
    setup direction (not generated). A face spanning less than half a turn is a fillet or a rounded corner, not a hole: it is not
    looked at, and each group of faces is classified once, so a part with thousands of fillets is read in moments.
    """
    outside = outside or _Outside(shape)
    unreachable = 0
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.GeomAbs import GeomAbs_Cylinder  # type: ignore
    from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore

    groups: Dict[Tuple, Dict[str, Any]] = {}
    skew = 0
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    while exp.More():
        face = topods.Face(exp.Current())
        exp.Next()
        surf = BRepAdaptor_Surface(face, True)
        if surf.GetType() != GeomAbs_Cylinder:
            continue
        cyl = surf.Cylinder()
        loc = cyl.Location()
        d = cyl.Axis().Direction()
        axis = np.array([d.X(), d.Y(), d.Z()])
        o = np.array([loc.X(), loc.Y(), loc.Z()])
        u0, u1, v0, v1 = _uv_bounds(face)
        if not (math.isfinite(v0) and math.isfinite(v1)) or v1 - v0 < 1e-3 or u1 - u0 < math.pi - 1e-3:
            continue
        ref = next((u for u in directions if abs(float(np.dot(u, axis))) > 0.9999), None)
        if ref is None:
            ref = axis      # kept to count it once as an angled hole, if it is one
        if float(np.dot(ref, axis)) < 0:
            axis, v0, v1 = -axis, -v1, -v0
        foot = o - axis * float(np.dot(o, axis))       # the axis line's point nearest the model origin
        key = (tuple(np.round(axis, 4)), tuple(np.round(foot, 2)), round(cyl.Radius(), 3))
        g = groups.setdefault(key, {"axis": axis, "foot": foot, "r": cyl.Radius(), "spans": []})
        base = float(np.dot(o, axis))
        g["spans"].append((base + v0, base + v1))

    # Coaxial faces of one diameter are one hole only where they meet: two holes on one axis line (a bore each side of a web) stay two.
    pieces: List[Dict[str, Any]] = []
    for g in groups.values():
        spans = sorted(g["spans"])
        lo, hi = spans[0]
        for a, b in spans[1:]:
            if a <= hi + 0.05:
                hi = max(hi, b)
            else:
                pieces.append({**g, "lo": lo, "hi": hi})
                lo, hi = a, b
        pieces.append({**g, "lo": lo, "hi": hi})

    holes: List[Hole] = []
    for g in pieces:
        axis, foot, lo, hi = g["axis"], g["foot"], g["lo"], g["hi"]
        if not outside(foot + axis * (lo + hi) / 2.0):
            continue        # the axis is in the material: a boss or a turned diameter, not a hole
        if not any(abs(float(np.dot(u, axis))) > 0.9999 for u in directions):
            skew += 1
            continue
        top, bottom = foot + axis * hi, foot + axis * lo
        open_top = outside(top + axis * 0.5)
        open_bottom = outside(bottom - axis * 0.5)
        if not open_top and not open_bottom:
            continue        # a closed cross bore: reached through another hole, not generated
        through = open_top and open_bottom
        diameter = 2.0 * g["r"]

        # The drill comes in along the axis from outside the part: the line from the open end out of the part's box must be clear.
        def reach(end: np.ndarray, out_dir: np.ndarray) -> bool:
            if box is None:
                return True
            lo_b, hi_b = box
            corners = np.array([[a, b, c] for a in (lo_b[0], hi_b[0]) for b in (lo_b[1], hi_b[1]) for c in (lo_b[2], hi_b[2])])
            length = float((corners @ out_dir).max() - float(np.dot(end, out_dir))) + 2.0
            return length <= 0.5 or _clear_column(outside, end + out_dir * 0.5, out_dir, length, max(2.0, diameter / 2.0))

        # A through hole's drill may break through only as far as it stays out of the material (a hole opening into a cavity).
        def past(far: np.ndarray, out_dir: np.ndarray) -> float:
            for b in (1.0 + 0.3 * diameter, 1.0, 0.5):
                if _clear_column(outside, far + out_dir * 0.25, out_dir, b - 0.25, 0.5):
                    return b
            return 0.0

        if open_top and reach(top, axis):
            holes.append(Hole(axis, top, hi - lo, diameter, through, past(bottom, -axis) if through else 0.0))
        elif open_bottom and reach(bottom, -axis):
            holes.append(Hole(-axis, bottom, hi - lo, diameter, through, past(top, axis) if through else 0.0))
        else:
            unreachable += 1
    return holes, skew, unreachable


def _shapely():
    import shapely  # type: ignore
    return shapely


class Shadows:
    """
    The part's shadow seen from above (+z) or below (-z) of a setup frame at any level: the union of the projections of every triangle
    reaching past the level towards the tool. Conservative (a whole triangle counts once any of it is past the level): the tool can
    never enter the part, and the finishing passes take the last allowance at the exact floors.
    """

    def __init__(self, tris_local: np.ndarray, from_above: bool):
        shapely = _shapely()
        xy = tris_local[:, :, :2]
        area2 = (xy[:, 1, 0] - xy[:, 0, 0]) * (xy[:, 2, 1] - xy[:, 0, 1]) - (xy[:, 2, 0] - xy[:, 0, 0]) * (xy[:, 1, 1] - xy[:, 0, 1])
        keep = np.abs(area2) > 1e-8
        self.reach = (tris_local[keep, :, 2].max(axis=1) if from_above else -tris_local[keep, :, 2].min(axis=1))
        order = np.argsort(-self.reach)
        self.reach = self.reach[order]
        self.polys = shapely.polygons(xy[keep][order])
        self.from_above = from_above
        self._cache: Dict[float, Any] = {}
        # Unions already made, by how many triangles they hold: a later call goes on from the nearest one below what it needs, so the
        # levels sampled to size the roughing cutter and the levels then cut cost one sweep, not two.
        self._done: List[Tuple[int, Any]] = [(0, shapely.Polygon())]

    def at_levels(self, levels: Iterable[float]) -> Dict[float, Any]:
        """The shadow at each level (frame z), computed in one sweep."""
        import bisect
        shapely = _shapely()
        key = (lambda z: z) if self.from_above else (lambda z: -z)
        todo = sorted(set(levels) - set(self._cache), key=lambda z: -key(z))
        for z in todo:
            k = key(z)
            upto = int(np.searchsorted(-self.reach, -k, side="left"))   # triangles reaching strictly past k
            i = bisect.bisect_right([n for n, _ in self._done], upto) - 1
            taken, current = self._done[i]
            if upto > taken:
                current = shapely.union_all([current, shapely.union_all(self.polys[taken:upto])])
                self._done.insert(i + 1, (upto, current))
            self._cache[z] = current
        return {z: self._cache[z] for z in levels}


# --------------------------------------------------------------------------------------------------------------------------- planning

def _lines(geom: Any) -> List[np.ndarray]:
    """Every line of a (multi) line, polygon boundary or collection, as an (n, 2) array."""
    out: List[np.ndarray] = []
    if geom is None or geom.is_empty:
        return out
    t = geom.geom_type
    if t in ("LineString", "LinearRing"):
        c = np.asarray(geom.coords)[:, :2]
        if len(c) >= 2:
            out.append(c)
    elif t in ("Polygon", "MultiPolygon"):
        out.extend(_lines(geom.boundary))
    elif hasattr(geom, "geoms"):
        for g in geom.geoms:
            out.extend(_lines(g))
    return out


def _rings(shadow: Any, first: float, step: float, clip: Any, cover: Any, max_rings: int = 400) -> List[Tuple[int, np.ndarray]]:
    """
    Contour-parallel passes around the shadow: its offsets at first, first + step, ... (tool-centre paths), each clipped to `clip`
    (where the tool meets material), until an offset covers `cover`. Returned outermost first, so a pocket is cleared from the middle
    and the outside inwards to the part.
    """
    rings: List[Tuple[int, np.ndarray]] = []
    if clip.is_empty:
        return rings
    for k in range(max_rings):
        off = shadow.buffer(first + k * step, quad_segs=8) if not shadow.is_empty else None
        if off is None:
            break
        piece = off.boundary.intersection(clip)
        for line in _lines(piece.simplify(0.005)):
            rings.append((k, line))
        if off.covers(cover):
            break
    rings.sort(key=lambda r: -r[0])
    return rings


def _order(paths: List[np.ndarray], start: np.ndarray) -> List[np.ndarray]:
    """
    Nearest-neighbour order; an open path may be cut from either end, a closed one starts at its point nearest the tool. Distances are
    taken to a few points of each path at once (both ends of an open one, up to 32 of a closed one), so hundreds of paths order quickly.
    """
    if not paths:
        return []
    closed = [len(p) > 3 and bool(np.allclose(p[0], p[-1])) for p in paths]
    cand_pts: List[np.ndarray] = []
    cand_owner: List[int] = []
    for i, p in enumerate(paths):
        pts = p[:-1][:: max(1, (len(p) - 1) // 32)] if closed[i] else np.vstack([p[0], p[-1]])
        cand_pts.append(pts)
        cand_owner.extend([i] * len(pts))
    pts_all = np.vstack(cand_pts)
    owner = np.array(cand_owner)
    alive = np.ones(len(paths), dtype=bool)
    out: List[np.ndarray] = []
    pos = np.asarray(start, dtype=float)
    for _ in range(len(paths)):
        d = np.linalg.norm(pts_all - pos, axis=1)
        d[~alive[owner]] = np.inf
        i = int(owner[int(np.argmin(d))])
        alive[i] = False
        p = paths[i]
        if closed[i]:
            j = int(np.argmin(np.linalg.norm(p[:-1] - pos, axis=1)))
            if j:
                p = np.vstack([p[j:-1], p[:j + 1]])
        elif np.linalg.norm(p[-1] - pos) < np.linalg.norm(p[0] - pos):
            p = p[::-1]
        out.append(p)
        pos = p[-1]
    return out


RIGID_TAP_MAX_RPM = 3000.0     # a machining centre's rigid tapping speed limit (spindle reversal), below its milling top speed


class Planner:
    def __init__(self, cut: Dict[str, Any], max_rpm: float, max_feed: float, max_mrr_cm3_min: float = math.inf):
        self.cut, self.max_rpm, self.max_feed, self.max_mrr = cut, max_rpm, max_feed, max_mrr_cm3_min
        self.tools: Dict[str, Tool] = {}

    def rates(self, kind: str, diameter: float, pitch: float = 0.0, label: str = "") -> Tool:
        """A cutter's speeds and feeds from the cutting data, held to the machine's spindle and feed limits (not numbered, not kept)."""
        c = self.cut
        teeth = {"face": max(4, int(round(diameter / 12))), "end": c["flutes"], "finish": c["flutes"], "spot": 2, "drill": 2, "tap": 1}[kind]
        vc = {"face": c["face_vc"], "end": c["vc"], "finish": c["vc"], "spot": c["drill_vc"], "drill": c["drill_vc"], "tap": c["tap_vc"]}[kind]
        top = min(self.max_rpm, RIGID_TAP_MAX_RPM) if kind == "tap" else self.max_rpm
        rpm = min(top, vc * 1000.0 / (math.pi * diameter))
        ap = ae = 0.0
        if kind == "face":
            fz = c["face_fz"]
            ae, ap = 0.7 * diameter, STOCK_TOP_MM
        elif kind in ("end", "finish"):
            fz = _by_diameter(c["fz"], diameter) * (FINISH_FZ if kind == "finish" else 1.0)
            if kind == "end":
                ap, ae = min(c["ap"] * diameter, AP_MAX_MM), c["ae"] * diameter
            else:
                ae = LEAVE_XY_MM
        elif kind == "tap":
            fz = pitch
        else:
            fz = _by_diameter(c["drill_f"], diameter) * (0.6 if kind == "spot" else 1.0)
        # A drill's and a spot drill's cutting data are a feed a revolution (fz holds it, as tool makers publish it): its two lips are not
        # counted again. A mill's feed is a tooth's chip times its teeth; a tap's is locked to its pitch.
        per_rev = kind in ("spot", "drill")
        feed = rpm * pitch if kind == "tap" else min(self.max_feed, rpm * fz * (1 if per_rev else teeth))
        if kind in ("end", "face") and ap * ae > 0:
            feed = min(feed, self.max_mrr * 1000.0 / (ap * ae))     # the spindle's power holds the removal rate down
        name = label or {"face": f"FACE MILL D{diameter:g}", "end": f"END MILL D{diameter:g}", "finish": f"FINISH END MILL D{diameter:g}",
                         "spot": f"SPOT DRILL D{diameter:g}", "drill": f"DRILL D{diameter:g}", "tap": f"TAP D{diameter:g}"}[kind]
        return Tool(0, kind, diameter, teeth, name, round(rpm), round(feed), round(feed * (0.3 if kind in ("end", "finish") else 1.0)),
                    vc=round(rpm * math.pi * diameter / 1000.0, 1), fz=round(fz, 3), ap=round(ap, 2), ae=round(ae, 2), pitch=pitch)

    def removal_rate(self, diameter: float) -> float:
        """A roughing end mill's metal removal rate, mm3/min: axial depth x stepover x feed."""
        t = self.rates("end", diameter)
        return t.ap * t.ae * t.feed

    def tool(self, kind: str, diameter: float, pitch: float = 0.0, label: str = "") -> Tool:
        key = f"{kind}{diameter:g}" + (f"x{pitch:g}" if pitch else "")
        if key in self.tools:
            return self.tools[key]
        t = self.rates(kind, diameter, pitch, label)
        t.number = len(self.tools) + 1
        self.tools[key] = t
        return t


def _cut_paths(op: Op, paths: List[np.ndarray], z: float, safe: float, link_z: float, link_block: Any, feed: float, plunge: float,
               pos: np.ndarray) -> np.ndarray:
    """
    Cut each path at z. Between paths the tool travels at `link_z` (1 mm over the level already cleared) when the straight link keeps
    clear of `link_block` (where material still stands at that height), else over the safe plane; it feeds down into each path at the
    plunge feed (the time a ramp in takes).
    """
    shapely = _shapely()
    for p in _order(paths, pos):
        if len(op.moves) > MAX_MOVES:
            break
        a = p[0]
        started = bool(op.moves) and op.moves[-1][0] == "feed"
        direct = False
        if started:
            link = shapely.LineString([pos, a]) if np.linalg.norm(a - pos) > 1e-6 else shapely.Point(pos)
            direct = link_block is None or link_block.is_empty or not link.intersects(link_block)
        if started and direct:
            op.moves.append(("rapid", pos[0], pos[1], link_z))
            op.moves.append(("rapid", a[0], a[1], link_z))
        else:
            if started:
                op.moves.append(("rapid", pos[0], pos[1], safe))
            op.moves.append(("rapid", a[0], a[1], safe))
            op.moves.append(("rapid", a[0], a[1], link_z))
        op.moves.append(("feed", a[0], a[1], z, plunge))
        for q in p[1:]:
            op.moves.append(("feed", q[0], q[1], z, feed))
        pos = p[-1]
    return pos


def _retract(op: Op, safe: float) -> None:
    if op.moves:
        last = op.moves[-1]
        op.moves.append(("rapid", last[1], last[2], safe))


# --------------------------------------------------------------------------------------------------------------------------- emission

def _fmt(v: float) -> str:
    s = f"{v:.3f}".rstrip("0")
    return s + "0" if s.endswith(".") else s


MODEL_BANNER = "(GENERATED FROM THE 3D MODEL - CHECK BEFORE RUNNING ON A MACHINE)"


def _emit(number: int, title: str, frame: Optional[Frame], ops: List[Op], to_setup, banner: str = MODEL_BANNER) -> str:
    """
    Fanuc-style G-code of one setup. `to_setup` maps a planning point (x, y, z) to the setup's own coordinates. `frame` None: the program
    is tied to no model (planned from a drawing), so it carries no model frame.
    """
    # The title, the frame and the warning ride on the program-number line: a reader does not take them for an operation's name.
    head = f"O{number:04d} ({title})" + (f" {frame.comment()}" if frame is not None else "") + f" {banner}"
    lines = ["%", head, "G21 G90 G17 G40 G49 G80 G94"]
    for op in ops:
        if not op.moves:
            continue
        t = op.tool
        lines.append(f"({op.label} - {t.label})")
        lines.append(f"T{t.number} M06")
        lines.append(f"S{int(t.rpm)} M03")
        first = next(m for m in op.moves if m[0] != "drill") if any(m[0] != "drill" for m in op.moves) else None
        if first is not None:
            x, y, z = to_setup(first[1], first[2], first[3])
            lines.append(f"G00 G54 X{_fmt(x)} Y{_fmt(y)}")
            lines.append(f"G43 H{t.number} Z{_fmt(z)} M08")
        last_f = None
        in_cycle = False
        for m in op.moves:
            if m[0] == "drill":
                _, x, y, z_entry, z_bottom, peck, safe, *how = m
                sx, sy, sr = to_setup(x, y, z_entry)
                _, _, sz = to_setup(x, y, z_bottom)
                _, _, ss = to_setup(x, y, safe)
                if not in_cycle:
                    lines.append(f"G00 G54 X{_fmt(sx)} Y{_fmt(sy)}")
                    lines.append(f"G43 H{t.number} Z{_fmt(ss)} M08")
                # Rigid tapping (G84) feeds exactly the pitch a revolution: its F is written to the decimal, not rounded to a whole mm/min.
                tap = bool(how) and how[0] == "tap"
                # A reamer feeds in and back out (G85): pulled out at rapid it would mark the finished bore.
                ream = bool(how) and how[0] == "ream"
                cyc = "G98 G84" if tap else "G98 G85" if ream else f"G98 G83 Q{_fmt(peck)}" if peck else "G98 G81"
                feed = _fmt(t.rpm * t.pitch) if tap else str(int(t.feed))
                lines.append(f"{cyc} X{_fmt(sx)} Y{_fmt(sy)} Z{_fmt(sz)} R{_fmt(sr + 2.0)} F{feed}")
                in_cycle = True
                continue
            if in_cycle:
                lines.append("G80")
                in_cycle = False
            x, y, z = to_setup(m[1], m[2], m[3])
            if m[0] == "rapid":
                lines.append(f"G00 X{_fmt(x)} Y{_fmt(y)} Z{_fmt(z)}")
                last_f = None
            else:
                f = int(max(1, round(m[4])))
                lines.append(f"G01 X{_fmt(x)} Y{_fmt(y)} Z{_fmt(z)}" + (f" F{f}" if f != last_f else ""))
                last_f = f
        if in_cycle:
            lines.append("G80")
        lines.append("M09")
        lines.append("M05")
        lines.append("G91 G28 Z0.")
        lines.append("G90")
    lines += ["M30", "%"]
    return "\n".join(lines) + "\n"


# --------------------------------------------------------------------------------------------------------------------------- the part

def _frame_from(origin_model: np.ndarray, x: np.ndarray, z: np.ndarray) -> Frame:
    y = np.cross(z, x)
    return Frame(origin_model, np.vstack([x, y, z]))


def generate(shape: Any, material: str = "steel", max_rpm: float = 12000.0, max_feed_mm_min: float = 10000.0,
             threads: Optional[Sequence[Thread]] = None, spindle_kw: Optional[float] = None) -> Dict[str, Any]:
    """
    The part's NC programs, one per setup, with what was assumed and what is not generated. `threads`: the tapped threads the part's
    drawing calls for (a 3D model carries no thread); each is matched to the model's holes at its tap drill or major diameter, which are
    then drilled at the tap drill and tapped. None: no drawing was read, so no tapping is generated (and the result says so).
    `spindle_kw`: the machine's spindle power, which caps the roughing removal rate; None takes ASSUMED_SPINDLE_KW and says so.
    """
    shapely = _shapely()
    from OCC.Core.BRepBndLib import brepbndlib  # type: ignore
    from OCC.Core.BRepGProp import brepgprop  # type: ignore
    from OCC.Core.Bnd import Bnd_Box  # type: ignore
    from OCC.Core.GProp import GProp_GProps  # type: ignore

    warnings: List[str] = []
    assumptions: List[str] = []
    group = material if material in CUTTING else "steel"
    if group != material:
        assumptions.append(f"material group '{material}' is not known: cut as steel")
    cut = CUTTING[group]
    assumptions.append(
        f"cutting data for {group}, tool makers' metric tables (Haas Tooling, mid values): carbide end mills {cut['vc']:g} m/min, "
        f"{_by_diameter(cut['fz'], 10):.3f} mm a tooth at D10 ({_by_diameter(cut['fz'], 20):.3f} at D20), roughing depth "
        f"{cut['ap']:g} x D (at most {AP_MAX_MM:g} mm) and stepover {cut['ae']:g} x D, finishing at {FINISH_FZ:.0%} of the feed a tooth; "
        f"carbide drills {cut['drill_vc']:g} m/min, {_by_diameter(cut['drill_f'], 10):.2f} mm a revolution at D10; face mill "
        f"{cut['face_vc']:g} m/min, {cut['face_fz']:g} mm a tooth; taps {cut['tap_vc']:g} m/min at the pitch a revolution (rigid "
        f"tapping held to {RIGID_TAP_MAX_RPM:,.0f} rpm). The machine's spindle and feed limits hold them down")
    assumptions.append(f"stock: the part's box plus {STOCK_SIDE_MM:g} mm a side and {STOCK_TOP_MM:g} mm on the top and bottom faces")
    assumptions.append(f"roughing leaves {LEAVE_XY_MM:g} mm on walls and {LEAVE_Z_MM:g} mm on floors for the finishing passes")

    box = Bnd_Box()
    brepbndlib.Add(shape, box, True)
    ext0 = np.array(box.Get()[3:]) - np.array(box.Get()[:3])
    if float(ext0.min()) <= 0:
        raise ValueError("the model has no volume")
    deflection = max(0.02, float(np.linalg.norm(ext0)) / 2000.0)
    tris_model, _ = _mesh(shape, deflection)
    flat = tris_model.reshape(-1, 3)
    lo, hi = flat.min(axis=0), flat.max(axis=0)       # the mesh's box: a B-rep box carries the edges' tolerances
    ext = hi - lo

    # The setup direction a machinist would fixture the part in: of the box's three directions, the one from which a top and a flipped
    # bottom setup reach the most of the material to remove. The thinnest direction (the part lying on its largest face) breaks a tie.
    z_axis, x_axis = _best_setup_axis(tris_model, ext)
    top = _frame_from(np.zeros(3), x_axis, z_axis)
    lo_l = top.to_local(lo)
    hi_l = top.to_local(hi)
    lo_l, hi_l = np.minimum(lo_l, hi_l), np.maximum(lo_l, hi_l)
    # Program zero: the stock's front-left corner in X and Y, the finished top face in Z (where a setter touches off).
    origin = top.to_model(np.array([lo_l[0] - STOCK_SIDE_MM, lo_l[1] - STOCK_SIDE_MM, hi_l[2]]))
    top = _frame_from(origin, x_axis, z_axis)
    tris = top.to_local(tris_model.reshape(-1, 3)).reshape(-1, 3, 3)
    sx = float(hi_l[0] - lo_l[0]) + 2 * STOCK_SIDE_MM
    sy = float(hi_l[1] - lo_l[1]) + 2 * STOCK_SIDE_MM
    height = float(-tris[:, :, 2].min())          # the part runs from z = 0 down to -height
    stock = shapely.box(0.0, 0.0, sx, sy)

    props = GProp_GProps()
    brepgprop.VolumeProperties(shape, props)
    part_mm3 = abs(props.Mass())
    stock_mm3 = sx * sy * (height + 2 * STOCK_TOP_MM)

    kw = spindle_kw if spindle_kw and spindle_kw > 0 else ASSUMED_SPINDLE_KW
    max_mrr = kw * SPINDLE_EFFICIENCY / UNIT_POWER_KW_MIN_CM3[group]
    assumptions.append(f"roughing removes at most {max_mrr:,.0f} cm3/min: {kw:g} kW spindle"
                       f"{'' if spindle_kw and spindle_kw > 0 else ' (assumed: the machine states none)'} x {SPINDLE_EFFICIENCY:.0%} "
                       f"/ {UNIT_POWER_KW_MIN_CM3[group]:g} kW a cm3/min for {group} (Machinery's Handbook unit power)")
    planner = Planner(cut, max_rpm, max_feed_mm_min, max_mrr)

    y_axis = np.cross(z_axis, x_axis)
    outside = _Outside(shape)
    holes, skew, unreachable = find_holes(shape, [z_axis, -z_axis, x_axis, -x_axis, y_axis, -y_axis], outside, (lo, hi))
    if unreachable:
        warnings.append(f"{unreachable} holes cannot be reached straight from outside the part (they start inside a cavity): not generated")
    if skew:
        warnings.append(f"{skew} holes run along no setup direction (angled holes): not generated")
    untapped = _assign_threads(holes, threads or [])

    # Holes the roughing cutter could enter are drilled, not milled: within its own depth such a hole's disc joins the shadow, so no
    # end mill goes into it. Which holes those are depends on the roughing cutter, so each disc keeps its drill.
    discs: List[Tuple[float, float, float, Any]] = []
    for h in holes:
        a = top.axes @ h.axis
        if abs(abs(a[2]) - 1.0) < 1e-4 and h.drill <= END_MILLS[0] + 1.0:
            c = top.to_local(h.entry)
            far = c[2] - h.depth if a[2] > 0 else c[2] + h.depth
            discs.append((min(c[2], far), max(c[2], far), h.drill,
                          shapely.Point(c[0], c[1]).buffer(h.diameter / 2.0 + 0.05, quad_segs=8)))

    def discs_at(z: float, widest: float) -> Any:
        hit = [d for z_lo, z_hi, size, d in discs if size <= widest + 1.0 and z_lo - 0.01 <= z <= z_hi - 0.01]
        return shapely.union_all(hit) if hit else shapely.Polygon()

    # A level's shadow is looked up just above it, so a flat face at the level is not part of its own shadow.
    def key(z: float) -> float:
        return round(z + 0.005, 4)

    above = Shadows(tris, from_above=True)
    below = Shadows(tris, from_above=False)
    # From the bottom, the tool's tip at a level clears what is below it: the shadow is looked up just below the level.
    def key_b(z: float) -> float:
        return round(z - 0.005, 4)

    # The roughing cutter, by the part's pockets: of the end mills up to a third of the part's narrower side, the one that roughs the
    # top setup soonest, counting the share of the material it cannot reach (narrow pockets, slots, gaps between walls) as roughed by
    # its rest cutter at that cutter's removal rate. A part of wide open pockets takes the biggest cutter; one of narrow slots a smaller.
    d_rough, rough_note = _rough_cutter(planner, stock, height, lambda zs: above.at_levels([key(z) for z in zs]), key, discs_at,
                                        max(6.0, min(sx, sy) / 3.0))
    assumptions.append(rough_note)
    drilled = [h for h in holes if h.drill <= d_rough + 1.0]

    def holes_at(z: float) -> Any:
        return discs_at(z, d_rough)

    # The finishing cutter is half the roughing one (it also rest-roughs what the big cutter cannot enter): finishing walls and floors
    # with a big cutter is what keeps a part's finishing time down. Only the inside corners tighter than its radius are then cleaned by
    # a corner cutter that fits the tightest one, on just the material the finishing cutter left there.
    d_finish = next((d for d in END_MILLS if d <= d_rough * 0.5), END_MILLS[-1])
    corner_r = _smallest_corner(shape, z_axis, {round(h.diameter / 2, 3) for h in holes}, outside)
    d_corner: Optional[float] = None
    if corner_r is not None and 2.0 * corner_r * 0.95 < d_finish:
        fit = 2.0 * corner_r * 0.95
        d_corner = next((d for d in END_MILLS if d <= fit), END_MILLS[-1])
        if fit < END_MILLS[-1]:
            warnings.append(f"an inside corner of R{corner_r:.2f} is tighter than the smallest cutter (D{END_MILLS[-1]:g}): "
                            "it is left for a smaller tool or EDM")
        assumptions.append(f"walls and floors finished with a D{d_finish:g} end mill; inside corners down to R{corner_r:.2f} cleaned "
                           f"with a D{d_corner:g} on what the D{d_finish:g} leaves")
    else:
        assumptions.append(f"walls and floors finished with a D{d_finish:g} end mill")

    ap = min(cut["ap"] * d_rough, AP_MAX_MM)
    levels = _levels(tris, height, ap)
    if len(levels) > MAX_LEVELS:
        levels = levels[:MAX_LEVELS]
        warnings.append(f"the part needs more than {MAX_LEVELS} roughing levels: cut short")
    floors = _floors(tris, height)
    finish_step = min(2.0 * d_finish, 20.0)
    wall_levels = sorted({*np.round(np.arange(-finish_step, -height - 1e-6, -finish_step), 3).tolist(), round(-height, 3), *floors},
                         reverse=True)
    corner_step = min(1.5 * d_corner, finish_step) if d_corner else finish_step
    corner_levels = sorted({*np.round(np.arange(-corner_step, -height - 1e-6, -corner_step), 3).tolist(), round(-height, 3), *floors},
                           reverse=True) if d_corner else []

    levels_b = _levels_from_below(tris, height, ap)
    # Rest roughing takes its own cutter's depth of cut: at the roughing cutter's levels a half-size cutter would cut twice its depth.
    ap_rest = min(cut["ap"] * d_finish, AP_MAX_MM)
    rest_levels = _levels(tris, height, ap_rest)[:MAX_LEVELS]
    rest_levels_b = _levels_from_below(tris, height, ap_rest)[:MAX_LEVELS]
    corner_levels_b = _levels_from_below(tris, height, corner_step)[:MAX_LEVELS] if d_corner else []
    need = ({key(z) for z in [*levels, *rest_levels, *wall_levels, *corner_levels, *floors, 0.0]}
            | {key_b(z) for z in [*levels_b, *rest_levels_b, *corner_levels_b]})
    s_above = above.at_levels(need)
    s_below = below.at_levels(need)

    def shadow_top(z: float) -> Any:
        return shapely.union_all([s_above[key(z)], holes_at(z)])

    def shadow_bottom(z: float) -> Any:
        return shapely.union_all([s_below[key_b(z)], holes_at(z)])

    def shadow_top_b(z: float) -> Any:
        return shapely.union_all([s_above[key_b(z)], holes_at(z)])

    safe_top = STOCK_TOP_MM + CLEARANCE_MM
    safe_bottom = -height - STOCK_TOP_MM - CLEARANCE_MM

    # ---- setup 1: from the top
    ops1: List[Op] = []
    face_tool = planner.tool("face", 63.0 if sy > 120 else 50.0)
    ops1.append(_facing(face_tool, sx, sy, 0.0, STOCK_TOP_MM, safe_top, up=1.0))
    rough = Op(planner.tool("end", d_rough), "ROUGH Z-LEVEL")
    rest = Op(planner.tool("end", d_finish), "REST ROUGH Z-LEVEL")
    rest_paths: List[Tuple[float, List[np.ndarray], float, Any]] = []
    r = d_rough / 2.0
    pos = np.array([-r - 5.0, -r - 5.0])
    reach_top = 0.0
    prev = 0.0
    prev_block = prev_sh = shapely.Polygon()
    for z in levels:
        sh = shadow_top(z)
        if sh.is_empty:
            continue
        reach_top += stock.difference(sh).area * (prev - z)
        rings = _rings(sh, r + LEAVE_XY_MM, d_rough * 0.5, stock.buffer(r - 0.05), stock)
        cut_z = z + (LEAVE_Z_MM if _near(z, floors) else 0.0)
        pos = _cut_paths(rough, [p for _, p in rings], cut_z, safe_top, prev + 1.0, prev_block, rough.tool.feed, rough.tool.plunge, pos)
        prev, prev_block = cut_z, sh.buffer(r + LEAVE_XY_MM * 0.5)
    _retract(rough, safe_top)
    ops1.append(rough)
    prev, prev_sh = 0.0, shapely.Polygon()
    for z in rest_levels:
        sh = shadow_top(z)
        if sh.is_empty:
            continue
        cut_z = z + (LEAVE_Z_MM if _near(z, floors) else 0.0)
        left = _rest(stock, sh, r)
        if not left.is_empty:
            rest_paths.append((cut_z, [p for _, p in _rings(sh, d_finish / 2.0 + LEAVE_XY_MM, d_finish * 0.5,
                                                             left.buffer(d_finish / 2.0), left)], prev + 1.0, prev_sh))
        prev, prev_sh = cut_z, sh
    pos = np.array([-5.0, -5.0])
    for z, paths, link_z, above_sh in rest_paths:
        pos = _cut_paths(rest, paths, z, safe_top, link_z, above_sh.buffer(d_finish / 2.0 + LEAVE_XY_MM * 0.5),
                         rest.tool.feed, rest.tool.plunge, pos)
    _retract(rest, safe_top)
    ops1.append(rest)

    fin = Op(planner.tool("finish", d_finish), "FINISH WALLS AND FLOORS")
    rf = d_finish / 2.0
    pos = np.array([-rf - 5.0, -rf - 5.0])
    for z in wall_levels:
        sh = shadow_top(z)
        if sh.is_empty:
            continue
        rings = _rings(sh, rf, d_finish * 0.5, stock.buffer(rf - 0.05), sh.buffer(rf + 1e-3), max_rings=1)
        block = sh.buffer(rf + LEAVE_XY_MM + 0.1)
        pos = _cut_paths(fin, [p for _, p in rings], z, safe_top, z + 1.0, block, fin.tool.feed, fin.tool.plunge, pos)
    for zf in floors:
        sh = shadow_top(zf)
        floor = _floor_region(tris, zf, up=True)
        if floor.is_empty or sh.is_empty:
            continue
        rings = _rings(sh, rf, d_finish * 0.6, floor.buffer(-0.01), floor)
        block = sh.buffer(rf + LEAVE_XY_MM + 0.1)
        pos = _cut_paths(fin, [p for _, p in rings], zf, safe_top, zf + 1.0, block, fin.tool.feed, fin.tool.plunge, pos)
    _retract(fin, safe_top)
    ops1.append(fin)
    if d_corner:
        corners = Op(planner.tool("finish", d_corner), "REST FINISH CORNERS")
        pos = np.array([-5.0, -5.0])
        for z in corner_levels:
            sh = shadow_top(z)
            if sh.is_empty:
                continue
            paths = _corner_paths(stock, sh, rf, d_corner)
            pos = _cut_paths(corners, paths, z, safe_top, z + 1.0, sh.buffer(d_corner / 2.0 + LEAVE_XY_MM + 0.1),
                             corners.tool.feed, corners.tool.plunge, pos)
        _retract(corners, safe_top)
        ops1.append(corners)

    # ---- setup 2: from the bottom, after a flip about the X axis (planned in the top frame, the tool coming from below)
    ops2: List[Op] = []
    ops2.append(_facing(face_tool, sx, sy, -height, -STOCK_TOP_MM, safe_bottom, up=-1.0))
    rough2 = Op(planner.tool("end", d_rough), "ROUGH FROM THE BOTTOM Z-LEVEL")
    rest2 = Op(planner.tool("end", d_finish), "REST ROUGH FROM THE BOTTOM Z-LEVEL")
    rest2_paths: List[Tuple[float, List[np.ndarray], float, Any]] = []
    reach_bottom = 0.0
    pos = np.array([-r - 5.0, -r - 5.0])
    prev = -height
    prev_block = prev_sh = shapely.Polygon()
    fin2 = Op(planner.tool("finish", d_finish), "FINISH FROM THE BOTTOM")
    fin2_paths: List[Tuple[float, List[np.ndarray]]] = []
    corners2 = Op(planner.tool("finish", d_corner), "REST FINISH CORNERS FROM THE BOTTOM") if d_corner else None
    corners2_paths: List[Tuple[float, List[np.ndarray]]] = []
    for z in levels_b:
        hidden = shadow_top_b(z).difference(shadow_bottom(z).buffer(LEAVE_XY_MM))      # left by the top setup, open from below
        if hidden.area < 1.0:
            continue
        reach_bottom += hidden.area * (z - prev)
        sh = shadow_bottom(z)
        rings = _rings(sh, r + LEAVE_XY_MM, d_rough * 0.5, hidden.buffer(r - 0.05), hidden)
        pos = _cut_paths(rough2, [p for _, p in rings], z, safe_bottom, prev - 1.0, prev_block, rough2.tool.feed, rough2.tool.plunge, pos)
        fin2_paths.append((z, [p for _, p in _rings(sh, d_finish / 2.0, d_finish * 0.5, hidden.buffer(d_finish / 2.0),
                                                    sh.buffer(d_finish / 2.0 + 1e-3), max_rings=1)]))
        prev, prev_block = z, sh.buffer(r + LEAVE_XY_MM * 0.5)
    _retract(rough2, safe_bottom)
    ops2.append(rough2)

    def hidden_at(z: float) -> Any:
        return shadow_top_b(z).difference(shadow_bottom(z).buffer(LEAVE_XY_MM))

    prev, prev_sh = -height, shapely.Polygon()
    for z in rest_levels_b:
        hidden = hidden_at(z)
        if hidden.area < 1.0:
            continue
        sh = shadow_bottom(z)
        left = _rest(hidden, sh, r)
        if not left.is_empty:
            rest2_paths.append((z, [p for _, p in _rings(sh, d_finish / 2.0 + LEAVE_XY_MM, d_finish * 0.5,
                                                         left.buffer(d_finish / 2.0), left)], prev - 1.0, prev_sh))
        prev, prev_sh = z, sh
    for z in corner_levels_b:
        hidden = hidden_at(z)
        if hidden.area >= 1.0 and d_corner:
            corners2_paths.append((z, _corner_paths(hidden, shadow_bottom(z), d_finish / 2.0, d_corner)))
    pos = np.array([-5.0, -5.0])
    for z, paths, link_z, below_sh in rest2_paths:
        pos = _cut_paths(rest2, paths, z, safe_bottom, link_z, below_sh.buffer(d_finish / 2.0 + LEAVE_XY_MM * 0.5),
                         rest2.tool.feed, rest2.tool.plunge, pos)
    _retract(rest2, safe_bottom)
    ops2.append(rest2)
    pos = np.array([-5.0, -5.0])
    for z, paths in fin2_paths:
        pos = _cut_paths(fin2, paths, z, safe_bottom, z - 1.0, shadow_bottom(z).buffer(d_finish / 2.0 + LEAVE_XY_MM + 0.1),
                         fin2.tool.feed, fin2.tool.plunge, pos)
    _retract(fin2, safe_bottom)
    ops2.append(fin2)
    if corners2 is not None and d_corner:
        pos = np.array([-5.0, -5.0])
        for z, paths in corners2_paths:
            pos = _cut_paths(corners2, paths, z, safe_bottom, z - 1.0, shadow_bottom(z).buffer(d_corner / 2.0 + LEAVE_XY_MM + 0.1),
                             corners2.tool.feed, corners2.tool.plunge, pos)
        _retract(corners2, safe_bottom)
        ops2.append(corners2)

    # ---- holes, by the setup they are drilled from
    side_frames: Dict[str, Tuple[Frame, List[Hole]]] = {}
    hole_ops: Dict[str, List[Hole]] = {"top": [], "bottom": []}
    for h in drilled:
        a = top.axes @ h.axis
        if a[2] > 0.9999:
            hole_ops["top"].append(h)
        elif a[2] < -0.9999:
            hole_ops["bottom"].append(h)
        else:
            name = ("+X" if a[0] > 0.9999 else "-X" if a[0] < -0.9999 else "+Y" if a[1] > 0.9999 else "-Y")
            side_frames.setdefault(name, (_side_frame(top, h.axis, lo, hi), []))[1].append(h)

    bottom_frame = Frame(top.to_model(np.array([0.0, sy, -height])), np.vstack([top.axes[0], -top.axes[1], -top.axes[2]]))

    def drill_ops(hs: List[Hole], frame: Frame, plan: Frame, safe: float) -> List[Op]:
        if not hs:
            return []
        spot = Op(planner.tool("spot", 10.0), "SPOT DRILL")
        sizes = sorted({round(h.drill, 2) for h in hs})
        ops = [spot]
        for h in _order_holes(hs, plan):
            p = plan.to_local(h.entry)
            # A tapped hole's spot goes to the thread's major diameter: the 90 degree spot drill leaves the countersink the tap starts in.
            spot.moves.append(("drill", p[0], p[1], p[2], p[2] - min(max(h.diameter, h.thread.nominal if h.thread else 0.0), 10.0) / 2.0,
                               0.0, safe))
        for size in sizes:
            op = Op(planner.tool("drill", size), f"DRILL D{size:g}")
            for h in _order_holes([h for h in hs if round(h.drill, 2) == size], plan):
                p = plan.to_local(h.entry)
                # A through hole: the drill's point and up to 1 mm break through, as far as stays out of the material. A blind one stops at
                # its own depth.
                depth = h.depth + (h.breakthrough if h.through else 0.0)
                peck = round(h.drill, 3) if depth > 3.0 * h.drill else 0.0
                op.moves.append(("drill", p[0], p[1], p[2], p[2] - depth, peck, safe))
            ops.append(op)
        for t in sorted({h.thread.size: h.thread for h in hs if h.thread}.values(), key=lambda t: (t.nominal, t.pitch)):
            op = Op(planner.tool("tap", t.nominal, t.pitch, f"TAP {t.size}"), f"TAP {t.size}")
            for h in _order_holes([h for h in hs if h.thread is t], plan):
                p = plan.to_local(h.entry)
                op.moves.append(("drill", p[0], p[1], p[2], p[2] - _tap_depth(h, t), 0.0, safe, "tap"))
            ops.append(op)
        return ops

    def ident(x: float, y: float, z: float) -> Tuple[float, float, float]:
        return x, y, z

    def to_bottom(x: float, y: float, z: float) -> Tuple[float, float, float]:
        q = bottom_frame.to_local(top.to_model(np.array([x, y, z])))
        return float(q[0]), float(q[1]), float(q[2])

    # Bottom holes are planned in the top frame (drilled upwards): their entry z is the planning z, the cycle maps it.
    bottom_hole_ops = []
    if hole_ops["bottom"]:
        for op in drill_ops(hole_ops["bottom"], top, top, safe_bottom):
            op.moves = [("drill", m[1], m[2], m[3], m[3] + (m[3] - m[4]), m[5], m[6], *m[7:]) for m in op.moves]
            bottom_hole_ops.append(op)

    programs = []
    title_top = "SETUP 1 - TOP"
    programs.append({"name": title_top, "frame": "top", "gcode": _emit(1, title_top, top, ops1 + drill_ops(hole_ops["top"], top, top, safe_top), ident)})
    if any(op.moves for op in ops2[1:]) or bottom_hole_ops or STOCK_TOP_MM > 0:
        title = "SETUP 2 - BOTTOM, FLIPPED"
        programs.append({"name": title, "frame": "bottom", "gcode": _emit(2, title, bottom_frame, ops2 + bottom_hole_ops, to_bottom)})
    n = len(programs)
    for name, (frame, hs) in sorted(side_frames.items()):
        n += 1
        title = f"SETUP {n} - SIDE {name}"
        side_safe = CLEARANCE_MM
        programs.append({"name": title, "frame": f"side {name}", "gcode": _emit(n, title, frame, drill_ops(hs, frame, frame, side_safe), ident)})

    to_remove = max(stock_mm3 - part_mm3, 1e-9)
    faced = sx * sy * 2 * STOCK_TOP_MM
    reached = min(to_remove, reach_top + reach_bottom + faced + sum(math.pi * h.diameter ** 2 / 4 * h.depth for h in drilled))
    unreached_pct = round(100.0 * max(0.0, to_remove - reached) / to_remove, 1)
    if unreached_pct >= 2.0:
        warnings.append(f"about {unreached_pct:g}% of the material to remove is not reached by these 3-axis setups "
                        "(side pockets, undercuts, angled faces or 3D surfaces): those need further setups or 4/5-axis work")
    big_side = [h for h in holes if h.drill > d_rough + 1.0 and abs((top.axes @ h.axis)[2]) < 0.5]
    if big_side:
        warnings.append(f"{len(big_side)} side bores wider than the roughing cutter need circular milling or boring: not generated")
    tapped = [h for h in drilled if h.thread]
    drilled_ids = {id(h) for h in drilled}
    milled_threads = [h for h in holes if h.thread and id(h) not in drilled_ids]
    if threads is None:
        warnings.append("no drawing was read for this part, and a 3D model carries no thread: tapping is not generated")
    elif not threads:
        assumptions.append("the drawing calls for no tapped thread: no tapping")
    else:
        assumptions.append(f"{len(tapped)} holes tapped from the drawing's thread callouts, drilled at the tap drill (major diameter less "
                           "one pitch, about 75% thread)")
    if untapped:
        warnings.append("threads on the drawing that match no hole of the model at their tap drill or major diameter, not tapped: "
                        + ", ".join(f"{n} x {size}" for size, n in untapped))
    if milled_threads:
        warnings.append(f"{len(milled_threads)} threads are wider than the roughing cutter can drill: thread milling is not generated")

    return {
        "version": VERSION,
        "material_group": group,
        "tools": [{"number": t.number, "kind": t.kind, "diameter_mm": t.diameter, "teeth": t.teeth, "label": t.label,
                   "rpm": t.rpm, "feed_mm_min": t.feed, "vc": t.vc, "fz": t.fz, "ap": t.ap, "ae": t.ae,
                   **({"pitch": t.pitch} if t.pitch else {})} for t in planner.tools.values()],
        "programs": programs,
        "stock_mm": [round(sx, 3), round(sy, 3), round(height + 2 * STOCK_TOP_MM, 3)],
        "volumes_mm3": {"stock": round(stock_mm3, 1), "part": round(part_mm3, 1), "to_remove": round(to_remove, 1),
                        "reached": round(reached, 1)},
        "unreached_pct": unreached_pct,
        "holes": {"drilled": len(drilled), "found": len(holes), "tapped": len(tapped)},
        "assumptions": assumptions,
        "warnings": warnings,
    }


def _rest(region: Any, shadow: Any, r: float) -> Any:
    """
    What a cutter of radius r leaves of `region` (the stock at a level) around the shadow: the region less everywhere the cutter can
    sweep (its centre kept r + the stock-to-leave off the shadow). Slivers under 0.5 mm2 are dropped.
    """
    reach = region.buffer(r).difference(shadow.buffer(r + LEAVE_XY_MM)).buffer(r)
    left = region.difference(shadow.buffer(LEAVE_XY_MM)).difference(reach.buffer(0.02))
    if left.is_empty or left.area < 0.5:
        return left.__class__() if left.is_empty else _shapely().Polygon()
    parts = [g for g in getattr(left, "geoms", [left]) if g.area >= 0.5]
    return _shapely().union_all(parts) if parts else _shapely().Polygon()


def _corner_paths(region: Any, shadow: Any, r_finish: float, d_corner: float) -> List[np.ndarray]:
    """The corner cutter's passes at a level: offsets of the shadow at its radius over only what the finishing cutter leaves of `region`."""
    left = _rest(region, shadow, r_finish)
    if left.is_empty:
        return []
    return [p for _, p in _rings(shadow, d_corner / 2.0, d_corner * 0.5, left.buffer(d_corner / 2.0), left)]


def _rough_cutter(planner: Planner, stock: Any, height: float, shadows_at, key, discs_at, widest: float,
                  samples: int = 8) -> Tuple[float, str]:
    """
    The roughing end mill: of the cutters from D6 up to `widest` (at most D25), the one with the least estimated roughing and finishing
    time from the top, on `samples` levels through the part. At each level the stock to clear is the stock less the part's shadow
    (holes that cutter would drill count as part); what the cutter cannot reach (`_rest`) is roughed by its rest cutter (half its size).
    Minutes a mm of depth at a level: reached area / the cutter's removal rate + unreached area / the rest cutter's, plus the walls'
    length / the finishing cutter's (half size) feed / its finishing step down. Returns the cutter and a note of why.
    """
    zs = [round(-height * (k + 0.5) / samples, 4) for k in range(samples)]
    shadows = shadows_at(zs)
    best: Optional[Tuple[float, float, float]] = None
    for d in sorted({d for d in END_MILLS if 6.0 <= d <= widest} or {6.0}):
        d_rest = next((x for x in END_MILLS if x <= d * 0.5), END_MILLS[-1])
        finish_feed_step = planner.rates("finish", d_rest).feed * min(2.0 * d_rest, 20.0)
        reached = unreached = walls = 0.0
        for z in zs:
            sh = _shapely().union_all([shadows[key(z)], discs_at(z, d)])
            open_area = stock.difference(sh.buffer(LEAVE_XY_MM)).area
            if open_area <= 0:
                continue
            left = _rest(stock, sh, d / 2.0).area
            reached += open_area - left
            unreached += left
            walls += sh.boundary.length
        minutes = reached / planner.removal_rate(d) + unreached / planner.removal_rate(d_rest) + walls / finish_feed_step
        if best is None or minutes < best[0] * 0.98:        # a bigger cutter must save 2% to be worth the change
            best = (minutes, d, unreached / max(reached + unreached, 1e-9))
    assert best is not None
    _, d, share = best
    return d, (f"roughing with a D{d:g} end mill, the cutter that roughs this part soonest: it reaches all but {share:.0%} of the "
               f"material at the part's levels, the rest is roughed by a D{next((x for x in END_MILLS if x <= d * 0.5), END_MILLS[-1]):g}")


def _assign_threads(holes: List[Hole], threads: Sequence[Thread]) -> List[Tuple[str, int]]:
    """
    Give each drawing thread its holes: a hole whose diameter is the thread's tap drill or major diameter (a model draws a tapped hole
    either way), the closest first over every thread at once, so an M6 drawn at its 5.0 mm tap drill is not taken for an M5 drawn at
    its 5.0 mm major diameter when both are called for. A thread takes no more holes than the drawing's count. Returns the threads (size,
    how many) left without a hole.
    """
    pairs: List[Tuple[float, int, int]] = []
    for ti, t in enumerate(threads):
        for hi, h in enumerate(holes):
            if t.tap_drill - 0.3 <= h.diameter <= t.nominal + 0.2:
                pairs.append((min(abs(h.diameter - t.tap_drill), abs(h.diameter - t.nominal) + 0.05), ti, hi))
    left = [t.count for t in threads]
    for _, ti, hi in sorted(pairs):
        if left[ti] > 0 and holes[hi].thread is None:
            holes[hi].thread = threads[ti]
            left[ti] -= 1
    return [(t.size, n) for t, n in zip(threads, left) if n > 0]


def _tap_depth(h: Hole, t: Thread) -> float:
    """
    How deep the tap goes from the hole's open end: through a through hole and two pitches past it (the tap's lead), as far as stays
    out of the material; in a blind hole two pitches short of its bottom (the drill point and the tap's lead), or the length the
    callout states when that is shorter.
    """
    if h.through:
        return h.depth + min(2.0 * t.pitch, h.breakthrough)
    usable = max(t.pitch, h.depth - 2.0 * t.pitch)
    return min(usable, t.length) if t.length else usable


def _reachable_mm3(tris_model: np.ndarray, z_axis: np.ndarray, x_axis: np.ndarray, levels: int = 16) -> float:
    """
    How much of the stock around the part a top setup and a flipped bottom setup reach with the tool along `z_axis` (mm3, estimated
    on `levels` slices of the part's height): from the top, the stock outside the shadow from above; from below, what the top leaves
    that the shadow from below does not hide.
    """
    shapely = _shapely()
    frame = _frame_from(np.zeros(3), x_axis, z_axis)
    tris = frame.to_local(tris_model.reshape(-1, 3)).reshape(-1, 3, 3)
    lo, hi = tris.reshape(-1, 3).min(axis=0), tris.reshape(-1, 3).max(axis=0)
    stock = shapely.box(lo[0], lo[1], hi[0], hi[1])
    dz = (hi[2] - lo[2]) / levels
    zs = [round(float(hi[2] - dz * (k + 0.5)), 4) for k in range(levels)]
    above = Shadows(tris, from_above=True).at_levels(zs)
    below = Shadows(tris, from_above=False).at_levels(zs)
    return sum((stock.difference(above[z]).area + above[z].difference(below[z]).area) * dz for z in zs)


def _best_setup_axis(tris_model: np.ndarray, ext: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
    """The setup's Z (the direction reaching the most material, the thinnest on a tie within 1% of the box) and its X (the longest other)."""
    basis = np.eye(3)
    order = list(np.argsort(ext))
    box_mm3 = float(np.prod(ext))
    best = None
    for rank, k in enumerate(order):
        others = [j for j in order[::-1] if j != k]
        reach = _reachable_mm3(tris_model, basis[k], basis[others[0]])
        score = (round(reach / max(box_mm3 * 0.01, 1e-9)), -rank)       # 1% steps, then the thinner direction
        if best is None or score > best[0]:
            best = (score, basis[k], basis[others[0]])
    assert best is not None
    return best[1], best[2]


def _near(z: float, floors: Sequence[float], tol: float = 0.25) -> bool:
    return any(abs(z - f) <= tol for f in floors)


def _levels(tris: np.ndarray, height: float, ap: float) -> List[float]:
    """Roughing levels from the top down: every depth of cut, and each flat floor's own height (so floors are reached exactly)."""
    zs = set(np.round(np.arange(-ap, -height - 1e-6, -ap), 3).tolist())
    zs.add(round(-height, 3))
    for f in _floors(tris, height):
        zs = {z for z in zs if abs(z - f) > 0.3 * ap}
        zs.add(round(f, 3))
    return sorted(zs, reverse=True)


def _levels_from_below(tris: np.ndarray, height: float, ap: float) -> List[float]:
    """Levels for the bottom setup, from the bottom face up: every depth of cut and each flat face facing down (a ceiling)."""
    zs = set(np.round(np.arange(-height + ap, -1e-6, ap), 3).tolist())
    for c in _ceilings(tris, height):
        zs = {z for z in zs if abs(z - c) > 0.3 * ap}
        zs.add(round(c, 3))
    return sorted(zs)


def _ceilings(tris: np.ndarray, height: float) -> List[float]:
    """Heights of flat faces facing down (-z), above the bottom face and below the top."""
    n = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    nn = np.linalg.norm(n, axis=1)
    ok = nn > 1e-12
    down = np.zeros(len(tris), dtype=bool)
    down[ok] = n[ok, 2] / nn[ok] < -0.9999
    z = np.round(tris[down, :, 2].mean(axis=1), 2)
    return sorted({float(v) for v in z if -height + 0.05 < v < -0.05})


def _floors(tris: np.ndarray, height: float) -> List[float]:
    """Heights of flat faces facing up (+z), below the top face and above the bottom."""
    n = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    nn = np.linalg.norm(n, axis=1)
    ok = nn > 1e-12
    up = np.zeros(len(tris), dtype=bool)
    up[ok] = n[ok, 2] / nn[ok] > 0.9999
    z = np.round(tris[up, :, 2].mean(axis=1), 2)
    return sorted({float(v) for v in z if -height + 0.05 < v < -0.05}, reverse=True)


def _floor_region(tris: np.ndarray, zf: float, up: bool) -> Any:
    shapely = _shapely()
    n = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    nn = np.linalg.norm(n, axis=1)
    ok = nn > 1e-12
    sel = np.zeros(len(tris), dtype=bool)
    sel[ok] = (n[ok, 2] / nn[ok] > 0.9999) if up else (n[ok, 2] / nn[ok] < -0.9999)
    sel &= np.abs(tris[:, :, 2].mean(axis=1) - zf) < 0.01
    if not sel.any():
        return shapely.Polygon()
    return shapely.union_all(shapely.polygons(tris[sel][:, :, :2])).buffer(0)


def _facing(tool: Tool, sx: float, sy: float, z: float, stock: float, safe: float, up: float) -> Op:
    """Zig-zag across the stock in X, a 70% stepover in Y, in one pass (the facing allowance is under the face mill's depth)."""
    op = Op(tool, "FACE")
    r = tool.diameter / 2.0
    step = 0.7 * tool.diameter
    ys = list(np.arange(r * 0.6, sy + r * 0.4, step)) or [sy / 2.0]
    xa, xb = -r - 2.0, sx + r + 2.0
    op.moves.append(("rapid", xa, ys[0], safe))
    op.moves.append(("rapid", xa, ys[0], z + up * (abs(stock) + 2.0)))
    op.moves.append(("feed", xa, ys[0], z, tool.feed))
    for i, y in enumerate(ys):
        x_from, x_to = (xa, xb) if i % 2 == 0 else (xb, xa)
        if i:
            op.moves.append(("feed", x_from, y, z, tool.feed))
        op.moves.append(("feed", x_to, y, z, tool.feed))
    _retract(op, safe)
    return op


def _side_frame(top: Frame, axis_model: np.ndarray, lo: np.ndarray, hi: np.ndarray) -> Frame:
    """A side setup: its Z is the hole's tool direction, zero on the part's face in that direction, X along the top frame's Z or X."""
    z = axis_model / np.linalg.norm(axis_model)
    x = top.axes[2] if abs(float(np.dot(top.axes[2], z))) < 0.5 else top.axes[0]
    x = x - z * float(np.dot(x, z))
    x /= np.linalg.norm(x)
    corners = np.array([[a, b, c] for a in (lo[0], hi[0]) for b in (lo[1], hi[1]) for c in (lo[2], hi[2])])
    face = float((corners @ z).max())
    centre = (lo + hi) / 2.0
    origin = centre + z * (face - float(np.dot(centre, z)))
    return _frame_from(origin, x, z)


def _order_holes(hs: List[Hole], plan: Frame) -> List[Hole]:
    left = list(hs)
    out: List[Hole] = []
    pos = np.array([-1e9, -1e9])
    while left:
        pts = np.array([plan.to_local(h.entry)[:2] for h in left])
        i = int(np.argmin(np.linalg.norm(pts - pos, axis=1)))
        pos = pts[i]
        out.append(left.pop(i))
    return out


def _smallest_corner(shape: Any, axis: np.ndarray, hole_radii: set, outside: Optional[_Outside] = None) -> Optional[float]:
    """The smallest concave (inside-corner) cylinder radius along the setup axis that is not a hole: what the finishing cutter must fit."""
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.GeomAbs import GeomAbs_Cylinder  # type: ignore
    from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore

    best: Optional[float] = None
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    while exp.More():
        face = topods.Face(exp.Current())
        exp.Next()
        surf = BRepAdaptor_Surface(face, True)
        if surf.GetType() != GeomAbs_Cylinder:
            continue
        cyl = surf.Cylinder()
        d = cyl.Axis().Direction()
        if abs(abs(d.X() * axis[0] + d.Y() * axis[1] + d.Z() * axis[2]) - 1.0) > 1e-4:
            continue
        rad = cyl.Radius()
        u0, u1, v0, v1 = _uv_bounds(face)
        if u1 - u0 > math.pi * 1.5 or round(rad, 3) in hole_radii:
            continue        # a full bore, or a hole: not a corner
        loc = cyl.Location()
        o = np.array([loc.X(), loc.Y(), loc.Z()]) + np.array([d.X(), d.Y(), d.Z()]) * (v0 + v1) / 2.0
        if not (outside or _Outside(shape))(o):
            continue        # convex: an outside corner
        best = rad if best is None else min(best, rad)
    return best
