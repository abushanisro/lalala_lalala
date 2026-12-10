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
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence, Tuple

import numpy as np

VERSION = "cam-gen-9"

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

# A cutter's reach: how far below the setup's face it cuts, in diameters. A long tool deflects (as its length cubed), so its cutting data
# come down as it reaches deeper, and beyond REACH_MAX_XD no solid cutter of that size is held stiff enough to cut (user decision
# 2026-12-10, "graded"; published guides disagree on the steps: Industrial Monitor Direct's pocketing guide, Redline's long and extra long
# end mill notes, Haas HTPM's "reduce feed by about 50% when the length of cut is over 3xD"). Each step: up to that many diameters, the
# feed's share, the speed's share (a lower speed lowers the feed with it) and the depth of cut's share.
REACH_STEPS = ((3.0, 1.00, 1.00, 1.0), (4.0, 0.85, 1.00, 1.0), (6.0, 0.70, 1.00, 1.0), (8.0, 0.60, 1.00, 0.5), (10.0, 0.50, 0.75, 0.5))
REACH_MAX_XD = REACH_STEPS[-1][0]
# Indexable end mills on extensions: only where no solid cutter reaches from either face (a deep cavity open on one side). Their cutting
# data are the solid cutters' at D25 (the table's widest), their depth of cut held to AP_MAX_MM.
LONG_REACH_MILLS = (32.0, 40.0, 50.0, 63.0)


def reach(depth: float, diameter: float) -> Optional[Tuple[float, float]]:
    """A cutter of `diameter` cutting `depth` mm below its setup's face: (the share of its feed, of its depth of cut), None beyond reach."""
    xd = max(0.0, depth) / diameter
    for top, feed, speed, ap in REACH_STEPS:
        if xd <= top + 1e-9:
            return feed * speed, ap
    return None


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
    """
    A tapped thread the part calls for: its size as written, nominal diameter, pitch and how many holes carry it. From the drawing's
    callout, or from the holes the model's own analysis read as tapped (shared.machining_geometry.classify_hole): those carry `drill`,
    the diameter the model draws them at, which is their drill (a tap drill, or a thread insert's larger one).
    """
    size: str
    nominal: float
    pitch: float
    count: int
    length: Optional[float] = None      # the thread's length the callout states
    drill: Optional[float] = None       # the holes' own diameter in the model, when the thread was read from the model

    @property
    def tap_drill(self) -> float:
        """The drill: the model's own hole size when it gave one, else nominal less one pitch (about 75% thread, ISO 2306), to 0.1 mm."""
        return self.drill if self.drill else round(self.nominal - self.pitch, 1)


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
               box: Optional[Tuple[np.ndarray, np.ndarray]] = None, angled: Optional[List[Hole]] = None) -> Tuple[List[Hole], int, int]:
    """
    Cylindrical holes whose axis runs along one of `directions` (unit, model): concave cylinders (the axis inside them is not material),
    coaxial faces of one diameter joined. Returns the holes with the direction the tool comes from, and how many holes run along no
    setup direction. `angled`, when given, receives those angled holes that a tool reaches along their own axis (an indexed setup's
    work); `skew` still counts every angled hole. A face spanning less than half a turn is a fillet or a rounded corner, not a hole: it is not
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
        is_angled = not any(abs(float(np.dot(u, axis))) > 0.9999 for u in directions)
        if is_angled:
            skew += 1
            if angled is None:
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

        into = angled if is_angled and angled is not None else holes
        if open_top and reach(top, axis):
            into.append(Hole(axis, top, hi - lo, diameter, through, past(bottom, -axis) if through else 0.0))
        elif open_bottom and reach(bottom, -axis):
            into.append(Hole(-axis, bottom, hi - lo, diameter, through, past(top, axis) if through else 0.0))
        elif not is_angled:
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

# A drill slows down as its hole deepens (user decision 2026-12-10 "Graded", deep holes): the share of its cutting speed and of its feed
# taken off at a depth of so many diameters. Mitsubishi Materials' "Reduction rate of cutting conditions for hole drilling" (TTD drill
# manual, mitsubishicarbide.net .../manual/drilling_TTD.pdf), stepwise: a hole takes the row at or below its depth. A hole up to 3 x D
# is drilled at the table's data. Deeper than 3 x D it is peck drilled; from DEEP_PILOT_XD it is first drilled 2 x D deep at the full data
# (a pilot that guides the long drill), then the long drill pecks from it. Beyond DEEP_MAX_XD no drill is planned (not generated).
DEEP_DRILL_REDUCTION = ((4.0, 0.10, 0.10), (5.0, 0.10, 0.15), (6.0, 0.20, 0.20), (7.0, 0.20, 0.20), (8.0, 0.30, 0.20),
                        (10.0, 0.30, 0.25), (15.0, 0.40, 0.30), (20.0, 0.40, 0.45))
DEEP_PILOT_XD = 10.0           # tblOperationSizeRanges' Gun Drilling L/D: a hole this deep is drilled from a pilot
DEEP_MAX_XD = 30.0             # the deepest a drill is planned (deeper holes take two drills from both ends, or a gun drill machine)


def deep_drill(depth: float, diameter: float) -> Tuple[float, float, float]:
    """A hole's drilling at its depth: (the depth row in diameters, 0 up to 4 x D; cutting speed share; feed share)."""
    xd = depth / diameter if diameter > 0 else 0.0
    row = (0.0, 0.0, 0.0)
    for r in DEEP_DRILL_REDUCTION:
        if xd >= r[0] - 1e-9:
            row = r
    return row[0], 1.0 - row[1], 1.0 - row[2]


# ---- precision (fix 8, user decision 2026-12-10): what the part's drawing asks for, as its costing reads it
REAM_SPAN_MM = 0.05            # a hole toleranced this tight or tighter (its whole band) is reamed (TIGHT_TOLERANCE_REAM_THRESHOLD_MM)
REAM_MAX_MM = 20.0             # a wider one is fine bored with a boring head
# The diametral allowance a drill leaves for the reamer or the boring head, by the hole's size (Machinery's Handbook, reaming
# allowance: about 0.1 to 0.4 mm on the diameter, more for a bigger hole).
REAM_STOCK = ((3.0, 0.10), (6.0, 0.15), (12.0, 0.20), (20.0, 0.30), (50.0, 0.40))
REAM_SPEED_SHARE = 2.0 / 3.0   # reaming at two thirds of the drill's cutting speed (Machinery's Handbook rule)
REAM_FEED_X = 2.5              # and two to three times its feed a revolution
FINE_BORE_F_MM = 0.08          # a boring head's finishing feed a revolution, at the drill's cutting speed
SEMI_FINISH_TOL_MM = 0.025     # a tolerance this tight, or a finish of SEMI_FINISH_RA_UM or finer: walls and floors semi-finished first
SEMI_FINISH_RA_UM = 1.6
GRIND_RA_UM = 0.4              # finer than milling holds: ground or lapped (its own machine's line)


def ream_stock(diameter: float) -> float:
    """What the drill leaves on the diameter for the reamer or the boring head (REAM_STOCK)."""
    return next((a for d, a in REAM_STOCK if diameter <= d), REAM_STOCK[-1][1])


class Planner:
    def __init__(self, cut: Dict[str, Any], max_rpm: float, max_feed: float, max_mrr_cm3_min: float = math.inf):
        self.cut, self.max_rpm, self.max_feed, self.max_mrr = cut, max_rpm, max_feed, max_mrr_cm3_min
        self.tools: Dict[str, Tool] = {}

    def rates(self, kind: str, diameter: float, pitch: float = 0.0, label: str = "", depth_xd: float = 0.0) -> Tool:
        """A cutter's speeds and feeds from the cutting data, held to the machine's spindle and feed limits (not numbered, not kept)."""
        c = self.cut
        teeth = {"face": max(4, int(round(diameter / 12))), "end": c["flutes"], "finish": c["flutes"], "ball": 2, "spot": 2, "drill": 2,
                 "tap": 1, "ream": 6, "bore": 1}[kind]
        vc = {"face": c["face_vc"], "end": c["vc"], "finish": c["vc"], "ball": c["vc"], "spot": c["drill_vc"], "drill": c["drill_vc"],
              "tap": c["tap_vc"], "ream": c["drill_vc"] * REAM_SPEED_SHARE, "bore": c["drill_vc"]}[kind]
        top = min(self.max_rpm, RIGID_TAP_MAX_RPM) if kind == "tap" else self.max_rpm
        row, speed_share, feed_share = deep_drill(depth_xd * diameter, diameter) if kind == "drill" else (0.0, 1.0, 1.0)
        rpm = min(top, vc * speed_share * 1000.0 / (math.pi * diameter))
        ap = ae = 0.0
        if kind == "face":
            fz = c["face_fz"]
            ae, ap = 0.7 * diameter, STOCK_TOP_MM
        elif kind in ("end", "finish", "ball"):
            fz = _by_diameter(c["fz"], diameter) * (1.0 if kind == "end" else FINISH_FZ)
            if kind == "end":
                ap, ae = min(c["ap"] * diameter, AP_MAX_MM), c["ae"] * diameter
            else:
                ae = LEAVE_XY_MM
        elif kind == "tap":
            fz = pitch
        elif kind == "ream":
            fz = _by_diameter(c["drill_f"], diameter) * REAM_FEED_X
        elif kind == "bore":
            fz = FINE_BORE_F_MM
        else:
            fz = _by_diameter(c["drill_f"], diameter) * (0.6 if kind == "spot" else feed_share)
        # A drill's and a spot drill's cutting data are a feed a revolution (fz holds it, as tool makers publish it): its two lips are not
        # counted again. A mill's feed is a tooth's chip times its teeth; a tap's is locked to its pitch.
        per_rev = kind in ("spot", "drill", "ream", "bore")
        feed = rpm * pitch if kind == "tap" else min(self.max_feed, rpm * fz * (1 if per_rev else teeth))
        if kind == "ball":
            ae = LEAVE_XY_MM
        if kind in ("end", "face") and ap * ae > 0:
            feed = min(feed, self.max_mrr * 1000.0 / (ap * ae))     # the spindle's power holds the removal rate down
        name = label or {"face": f"FACE MILL D{diameter:g}", "end": f"END MILL D{diameter:g}", "finish": f"FINISH END MILL D{diameter:g}",
                         "ball": f"BALL NOSE END MILL D{diameter:g}",
                         "spot": f"SPOT DRILL D{diameter:g}",
                         "drill": f"DRILL D{diameter:g}" + (f" LONG {row:g}XD" if row else ""), "tap": f"TAP D{diameter:g}",
                         "ream": f"REAMER D{diameter:g}", "bore": f"FINE BORING HEAD D{diameter:g}"}[kind]
        return Tool(0, kind, diameter, teeth, name, round(rpm), round(feed), round(feed * (0.3 if kind in ("end", "finish", "ball") else 1.0)),
                    vc=round(rpm * math.pi * diameter / 1000.0, 1), fz=round(fz, 3), ap=round(ap, 2), ae=round(ae, 2), pitch=pitch)

    def removal_rate(self, diameter: float) -> float:
        """A roughing end mill's metal removal rate, mm3/min: axial depth x stepover x feed."""
        t = self.rates("end", diameter)
        return t.ap * t.ae * t.feed

    def tool(self, kind: str, diameter: float, pitch: float = 0.0, label: str = "", depth_xd: float = 0.0) -> Tool:
        row = deep_drill(depth_xd * diameter, diameter)[0] if kind == "drill" else 0.0
        key = f"{kind}{diameter:g}" + (f"x{pitch:g}" if pitch else "") + (f"@{row:g}xd" if row else "")
        key += f"|{label}" if label else ""
        if key in self.tools:
            return self.tools[key]
        t = self.rates(kind, diameter, pitch, label, row)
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
             threads: Optional[Sequence[Thread]] = None, spindle_kw: Optional[float] = None,
             stock_mm: Optional[Sequence[float]] = None, precision: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """
    The part's NC programs, one per setup, with what was assumed and what is not generated. `threads`: the tapped threads the part's
    drawing calls for (a 3D model carries no thread); each is matched to the model's holes at its tap drill or major diameter, which are
    then drilled at the tap drill and tapped. None: no drawing was read, so no tapping is generated (and the result says so).
    `spindle_kw`: the machine's spindle power, which caps the roughing removal rate; None takes ASSUMED_SPINDLE_KW and says so.
    `stock_mm`: the three sizes of the piece the part's material is bought as (the quote's stock), in any order: the programs cut from it,
    the part centred in it. None, or a piece that does not hold the part: the part's box plus STOCK_SIDE_MM a side and STOCK_TOP_MM top
    and bottom.
    `precision`: what the part's drawing asks for, as its costing reads it: "ra_um" (its finish), "tightest_mm" (its tightest tolerance),
    "holes" ([{"diameter", "span"}]: holes toleranced to a band) and "ream_smallest" (true: the tightest tolerance is a reamed hole's and no
    hole states it, so the smallest plain holes are reamed, as the costing's Reaming rule does). A hole toleranced to REAM_SPAN_MM or
    tighter is drilled undersize and reamed (up to REAM_MAX_MM) or fine bored; a tolerance to SEMI_FINISH_TOL_MM or a finish to
    SEMI_FINISH_RA_UM semi-finishes walls and floors first; the 3D surfaces are finished to its Ra. None: the defaults (Ra
    SURFACE_RA_UM, no reaming, one finishing pass), and the result says no drawing was read.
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
    prec = precision or {}
    ra_drawn = float(prec.get("ra_um") or 0.0)
    tightest = float(prec.get("tightest_mm") or 0.0)
    ra_finish = ra_drawn if ra_drawn > 0 else SURFACE_RA_UM
    semi_walls = (0 < tightest <= SEMI_FINISH_TOL_MM) or (0 < ra_drawn <= SEMI_FINISH_RA_UM)
    callouts = [(float(c.get("diameter") or 0.0), float(c.get("span") or 0.0)) for c in (prec.get("holes") or []) if isinstance(c, dict)]
    assumptions.append(
        f"cutting data for {group}, tool makers' metric tables (Haas Tooling, mid values): carbide end mills {cut['vc']:g} m/min, "
        f"{_by_diameter(cut['fz'], 10):.3f} mm a tooth at D10 ({_by_diameter(cut['fz'], 20):.3f} at D20), roughing depth "
        f"{cut['ap']:g} x D (at most {AP_MAX_MM:g} mm) and stepover {cut['ae']:g} x D, finishing at {FINISH_FZ:.0%} of the feed a tooth; "
        f"carbide drills {cut['drill_vc']:g} m/min, {_by_diameter(cut['drill_f'], 10):.2f} mm a revolution at D10; face mill "
        f"{cut['face_vc']:g} m/min, {cut['face_fz']:g} mm a tooth; taps {cut['tap_vc']:g} m/min at the pitch a revolution (rigid "
        f"tapping held to {RIGID_TAP_MAX_RPM:,.0f} rpm). The machine's spindle and feed limits hold them down")
    assumptions.append(f"roughing leaves {LEAVE_XY_MM:g} mm on walls and {LEAVE_Z_MM:g} mm on floors for the finishing passes")
    assumptions.append("a hole deeper than 3 x its drill is peck drilled a diameter a peck, its drill slowed by its depth (Mitsubishi "
                       "Materials' reduction of cutting conditions for hole drilling: speed and feed less 10%/10% at 4 x D, 10/15 at 5, 20/20 "
                       "at 6 and 7, 30/20 at 8, 30/25 at 10, 40/30 at 15, 40/45 at 20 x D); from "
                       f"{DEEP_PILOT_XD:g} x D a 2 x D pilot is drilled first; deeper than {DEEP_MAX_XD:g} x D a hole is not drilled")
    assumptions.append("a cutter's feed and depth of cut come down as it reaches deeper below the setup's face, in diameters: up to 3 x D "
                       "full, to 4 x D feed 85%, to 6 x D 70%, to 8 x D 60% and half the depth of cut, to 10 x D 50% at 75% speed; beyond "
                       "10 x D a bigger cutter finishes, the other face's setup roughs, else it is not generated")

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
    # The stock: the piece the material is bought as, the part centred in it, else the part's box with the usual allowances.
    part_dims = [float(hi_l[k] - lo_l[k]) for k in range(3)]
    side_x = side_y = STOCK_SIDE_MM
    top_allow = STOCK_TOP_MM
    fitted = _fit_stock(part_dims, stock_mm) if stock_mm else None
    if fitted:
        side_x, side_y, top_allow = ((fitted[k] - part_dims[k]) / 2.0 for k in range(3))
        assumptions.append(f"stock: the {' x '.join(f'{v:g}' for v in sorted(stock_mm, reverse=True))} mm piece the material is bought as "  # type: ignore[arg-type]
                           f"(the quote's stock), the part centred in it: {side_x:.2f} and {side_y:.2f} mm a side, {top_allow:.2f} mm on the "
                           "top and the bottom face")
    else:
        if stock_mm:
            warnings.append(f"the bought stock {' x '.join(f'{v:g}' for v in stock_mm)} mm does not hold the part's "
                            f"{' x '.join(f'{v:.1f}' for v in sorted(part_dims, reverse=True))} mm box: planned from the box with allowances")
        assumptions.append(f"stock: the part's box plus {STOCK_SIDE_MM:g} mm a side and {STOCK_TOP_MM:g} mm on the top and bottom faces")
    # Program zero: the stock's front-left corner in X and Y, the finished top face in Z (where a setter touches off).
    origin = top.to_model(np.array([lo_l[0] - side_x, lo_l[1] - side_y, hi_l[2]]))
    top = _frame_from(origin, x_axis, z_axis)
    tris = top.to_local(tris_model.reshape(-1, 3)).reshape(-1, 3, 3)
    sx = part_dims[0] + 2 * side_x
    sy = part_dims[1] + 2 * side_y
    height = float(-tris[:, :, 2].min())          # the part runs from z = 0 down to -height
    stock = shapely.box(0.0, 0.0, sx, sy)

    props = GProp_GProps()
    brepgprop.VolumeProperties(shape, props)
    part_mm3 = abs(props.Mass())
    stock_mm3 = sx * sy * (height + 2 * top_allow)

    kw = spindle_kw if spindle_kw and spindle_kw > 0 else ASSUMED_SPINDLE_KW
    max_mrr = kw * SPINDLE_EFFICIENCY / UNIT_POWER_KW_MIN_CM3[group]
    assumptions.append(f"roughing removes at most {max_mrr:,.0f} cm3/min: {kw:g} kW spindle"
                       f"{'' if spindle_kw and spindle_kw > 0 else ' (assumed: the machine states none)'} x {SPINDLE_EFFICIENCY:.0%} "
                       f"/ {UNIT_POWER_KW_MIN_CM3[group]:g} kW a cm3/min for {group} (Machinery's Handbook unit power)")
    planner = Planner(cut, max_rpm, max_feed_mm_min, max_mrr)

    y_axis = np.cross(z_axis, x_axis)
    outside = _Outside(shape)
    angled: List[Hole] = []
    holes, skew, unreachable = find_holes(shape, [z_axis, -z_axis, x_axis, -x_axis, y_axis, -y_axis], outside, (lo, hi), angled)
    if unreachable:
        warnings.append(f"{unreachable} holes cannot be reached straight from outside the part (they start inside a cavity): not generated")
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
    # A hole deeper than DEEP_MAX_XD diameters is not drilled from one end: it is listed as not generated.
    too_deep = [h for h in drilled if h.depth > DEEP_MAX_XD * h.drill]
    drilled = [h for h in drilled if h.depth <= DEEP_MAX_XD * h.drill]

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
    levels = _levels(tris, height, ap, d_rough)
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

    levels_b = _levels_from_below(tris, height, ap, d_rough)
    # Rest roughing takes its own cutter's depth of cut: at the roughing cutter's levels a half-size cutter would cut twice its depth.
    ap_rest = min(cut["ap"] * d_finish, AP_MAX_MM)
    rest_levels = _levels(tris, height, ap_rest, d_finish)[:MAX_LEVELS]
    rest_levels_b = _levels_from_below(tris, height, ap_rest, d_finish)[:MAX_LEVELS]
    corner_levels_b = _levels_from_below(tris, height, corner_step)[:MAX_LEVELS] if d_corner else []
    need = ({key(z) for z in [*levels, *rest_levels, *wall_levels, *corner_levels, *floors, 0.0]}
            | {key_b(z) for z in [*levels_b, *rest_levels_b, *corner_levels_b]}
            # the top setup's deep levels read what the part closes off from below (top_region)
            | {key_b(z) for z in [*levels, *rest_levels, *wall_levels, *corner_levels, *floors] if reach(-z, d_rough) is None})
    s_above = above.at_levels(need)
    s_below = below.at_levels(need)

    def shadow_top(z: float) -> Any:
        return shapely.union_all([s_above[key(z)], holes_at(z)])

    def shadow_bottom(z: float) -> Any:
        return shapely.union_all([s_below[key_b(z)], holes_at(z)])

    def shadow_top_b(z: float) -> Any:
        return shapely.union_all([s_above[key_b(z)], holes_at(z)])

    safe_top = top_allow + CLEARANCE_MM
    safe_bottom = -height - top_allow - CLEARANCE_MM

    # A cutter reaches down from its setup's face: from z = 0 in the top setup, up from z = -height in the bottom one (reach). Deep in,
    # its feed and depth of cut come down; what a cutter cannot reach from the top is cut from the bottom, and what neither reaches is
    # not generated. Walls and floors deeper than the finishing cutter reaches take the smallest bigger cutter, up to the roughing one,
    # that does.
    def long_cutter(depth: float) -> Optional[float]:
        return next((d for d in LONG_REACH_MILLS if reach(depth, d) is not None), None)

    def top_full(z: float) -> bool:
        """The top setup's roughing cutter reaches level z: the top setup cuts all it sees there, the bottom what the part hides."""
        return reach(-z, d_rough) is not None

    def top_cutter(z: float) -> Optional[float]:
        """The cutter that roughs level z from the top: the roughing one, else the smallest indexable cutter that reaches."""
        return d_rough if top_full(z) else long_cutter(-z)

    def top_reaches(z: float) -> bool:
        return top_cutter(z) is not None

    def top_region(z: float) -> Any:
        """The stock the top setup cuts at level z: all of it within the roughing cutter's reach; deeper, only what the part closes off
        from below (a cavity open on top), the rest being the bottom setup's."""
        return stock if top_full(z) else stock.intersection(shadow_bottom(z))

    def finisher(depth: float) -> Optional[float]:
        return next((d for d in sorted({*END_MILLS, *LONG_REACH_MILLS}) if d >= d_finish and (d <= d_rough or d in LONG_REACH_MILLS)
                     and reach(depth, d) is not None), None)

    def roughing_op(ops: Dict[float, Op], d: float, title: str) -> Op:
        if d not in ops:
            ops[d] = Op(planner.tool("end", d, label="" if d == d_rough else f"INDEXABLE END MILL D{d:g}"),
                        title if d == d_rough else f"{title} - LONG REACH D{d:g}")
        return ops[d]

    not_reached_mm3 = 0.0            # rest material no cutter reaches from either setup
    corners_left = 0                 # corner-cleaning levels deeper than the corner cutter reaches

    def finishing_op(ops: Dict[float, Op], d: float, title: str) -> Op:
        if d not in ops:
            ops[d] = Op(planner.tool("finish", d), title if d == d_finish else f"{title} - LONG REACH D{d:g}")
        return ops[d]

    # ---- setup 1: from the top
    ops1: List[Op] = []
    face_tool = planner.tool("face", 63.0 if sy > 120 else 50.0)
    ops1.extend(_stock_face(planner, d_rough, sx, sy, 0.0, top_allow, safe_top, up=1.0))
    ops1.append(_facing(face_tool, sx, sy, 0.0, min(top_allow, STOCK_TOP_MM), safe_top, up=1.0))
    roughs: Dict[float, Op] = {}
    rough = roughing_op(roughs, d_rough, "ROUGH Z-LEVEL")
    rest = Op(planner.tool("end", d_finish), "REST ROUGH Z-LEVEL")
    rest_paths: List[Tuple[float, List[np.ndarray], float, Any, float]] = []
    r = d_rough / 2.0
    pos = np.array([-r - 5.0, -r - 5.0])
    reach_top = 0.0
    prev = prev_stepped = 0.0
    prev_block = prev_sh = shapely.Polygon()
    rough_pos: Dict[float, np.ndarray] = {}
    stepped_top = {-x for x in _step_chain([-z for z in levels], ap, d_rough, lambda x: top_cutter(-x) is not None
                                           and top_region(-x).difference(shadow_top(-x)).area >= 1.0)}
    for z in levels:
        sh = shadow_top(z)
        d = top_cutter(z)
        if sh.is_empty or d is None:            # beyond every cutter's reach from the top: the bottom setup roughs it, else none
            continue
        share = reach(-z, d)
        op, rd = roughing_op(roughs, d, "ROUGH Z-LEVEL"), d / 2.0
        region = top_region(z)
        # A step clears all that is open at its level, from the step above; a floor's level only what stands over the floors between it
        # and the next step down (that step cannot enter there), from the level above (step-up roughing, as CAM systems rough).
        below = max((v for v in stepped_top if v < z - 1e-9 and top_cutter(v) is not None), default=None) if z not in stepped_top else None
        work = region.difference(sh)
        if below is not None:                   # less only what that step itself cuts (not the through openings it leaves the bottom)
            work = work.difference(top_region(below).difference(shadow_top(below)))
        if work.area < 1.0:
            continue
        reach_top += work.area * ((prev_stepped if below is None else prev) - z)
        if below is None:
            prev_stepped = z
        rings = _rings(sh, rd + LEAVE_XY_MM, d * 0.5, work.buffer(rd - 0.05), work)
        cut_z = z + (LEAVE_Z_MM if _near(z, floors) else 0.0)
        rough_pos[d] = _cut_paths(op, [p for _, p in rings], cut_z, safe_top, prev + 1.0, prev_block, op.tool.feed * share[0],  # type: ignore[index]
                                  op.tool.plunge * share[0], rough_pos.get(d, np.array([-rd - 5.0, -rd - 5.0])))  # type: ignore[index]
        prev, prev_block = cut_z, sh.buffer(rd + LEAVE_XY_MM * 0.5)
    for d in sorted(roughs):
        _retract(roughs[d], safe_top)
        ops1.append(roughs[d])
    prev, prev_sh = 0.0, shapely.Polygon()
    for z in rest_levels:
        sh = shadow_top(z)
        if sh.is_empty or not top_reaches(z):
            continue
        cut_z = z + (LEAVE_Z_MM if _near(z, floors) else 0.0)
        left = _rest(top_region(z), sh, (top_cutter(z) or d_rough) / 2.0)
        if not left.is_empty:
            share = reach(-z, d_finish)
            if share is None:
                not_reached_mm3 += left.area * (prev - cut_z)
            else:
                rest_paths.append((cut_z, [p for _, p in _rings(sh, d_finish / 2.0 + LEAVE_XY_MM, d_finish * 0.5,
                                                                 left.buffer(d_finish / 2.0), left)], prev + 1.0, prev_sh, share[0]))
        prev, prev_sh = cut_z, sh
    pos = np.array([-5.0, -5.0])
    for z, paths, link_z, above_sh, f in rest_paths:
        pos = _cut_paths(rest, paths, z, safe_top, link_z, above_sh.buffer(d_finish / 2.0 + LEAVE_XY_MM * 0.5),
                         rest.tool.feed * f, rest.tool.plunge * f, pos)
    _retract(rest, safe_top)
    ops1.append(rest)

    fins: Dict[float, Op] = {}
    fin_pos: Dict[float, np.ndarray] = {}
    for z in wall_levels:
        sh = shadow_top(z)
        d = finisher(-z)
        if sh.is_empty or d is None or not top_reaches(z):
            continue
        rf, f = d / 2.0, reach(-z, d)[0]                                    # type: ignore[index]
        op = finishing_op(fins, d, "FINISH WALLS AND FLOORS")
        rings = _rings(sh, rf, d * 0.5, top_region(z).buffer(rf - 0.05), sh.buffer(rf + 1e-3), max_rings=1)
        fin_pos[d] = _cut_paths(op, [p for _, p in rings], z, safe_top, z + 1.0, sh.buffer(rf + LEAVE_XY_MM + 0.1), op.tool.feed * f,
                                op.tool.plunge * f, fin_pos.get(d, np.array([-rf - 5.0, -rf - 5.0])))
    for zf in floors:
        sh = shadow_top(zf)
        floor = _floor_region(tris, zf, up=True)
        d = finisher(-zf)
        if floor.is_empty or sh.is_empty or d is None or not top_reaches(zf):
            continue
        rf, f = d / 2.0, reach(-zf, d)[0]                                   # type: ignore[index]
        op = finishing_op(fins, d, "FINISH WALLS AND FLOORS")
        rings = _rings(sh, rf, d * 0.6, floor.intersection(top_region(zf)).buffer(-0.01), floor)
        fin_pos[d] = _cut_paths(op, [p for _, p in rings], zf, safe_top, zf + 1.0, sh.buffer(rf + LEAVE_XY_MM + 0.1), op.tool.feed * f,
                                op.tool.plunge * f, fin_pos.get(d, np.array([-rf - 5.0, -rf - 5.0])))
    for d in sorted(fins):
        _retract(fins[d], safe_top)
        ops1.append(fins[d])
    if d_corner:
        corners = Op(planner.tool("finish", d_corner), "REST FINISH CORNERS")
        pos = np.array([-5.0, -5.0])
        for z in corner_levels:
            sh = shadow_top(z)
            if sh.is_empty or not top_reaches(z):
                continue
            share = reach(-z, d_corner)
            paths = _corner_paths(top_region(z), sh, d_finish / 2.0, d_corner)
            if share is None:
                corners_left += 1 if paths else 0
                continue
            pos = _cut_paths(corners, paths, z, safe_top, z + 1.0, sh.buffer(d_corner / 2.0 + LEAVE_XY_MM + 0.1),
                             corners.tool.feed * share[0], corners.tool.plunge * share[0], pos)
        _retract(corners, safe_top)
        ops1.append(corners)

    # ---- setup 2: from the bottom, after a flip about the X axis (planned in the top frame, the tool coming from below). It cuts what
    # the top setup leaves: what the part hides from above, and everything below the top setup's reach.
    ops2: List[Op] = []
    ops2.extend(_stock_face(planner, d_rough, sx, sy, -height, top_allow, safe_bottom, up=-1.0))
    ops2.append(_facing(face_tool, sx, sy, -height, -min(top_allow, STOCK_TOP_MM), safe_bottom, up=-1.0))
    roughs2: Dict[float, Op] = {}
    roughing_op(roughs2, d_rough, "ROUGH FROM THE BOTTOM Z-LEVEL")
    rough2_pos: Dict[float, np.ndarray] = {}
    rest2 = Op(planner.tool("end", d_finish), "REST ROUGH FROM THE BOTTOM Z-LEVEL")
    rest2_paths: List[Tuple[float, List[np.ndarray], float, Any, float]] = []
    reach_bottom = 0.0
    pos = np.array([-r - 5.0, -r - 5.0])
    prev = -height
    prev_block = prev_sh = shapely.Polygon()
    fins2: Dict[float, Op] = {}
    fin2_paths: List[Tuple[float, float, float, List[np.ndarray]]] = []
    corners2 = Op(planner.tool("finish", d_corner), "REST FINISH CORNERS FROM THE BOTTOM") if d_corner else None
    corners2_paths: List[Tuple[float, List[np.ndarray], float]] = []

    def hidden_at(z: float) -> Any:
        open_below = shadow_bottom(z).buffer(LEAVE_XY_MM)
        return (shadow_top_b(z) if top_full(z) else stock).difference(open_below)

    stepped_b = {round(x - height, 3) for x in _step_chain([z + height for z in levels_b], ap, d_rough, lambda x: hidden_at(x - height).area >= 1.0
                                                 and (reach(x, d_rough) or long_cutter(x)) is not None)}
    prev_stepped = -height
    for z in levels_b:
        hidden = hidden_at(z)                                                   # left by the top setup, open from below
        if hidden.area < 1.0:
            continue
        d = d_rough if reach(z + height, d_rough) is not None else long_cutter(z + height)
        if d is None:                                                           # beyond every cutter's reach from both faces
            prev = prev_stepped = z
            continue
        share = reach(z + height, d)
        op, rd = roughing_op(roughs2, d, "ROUGH FROM THE BOTTOM Z-LEVEL"), d / 2.0
        sh = shadow_bottom(z)
        # Step-up roughing, as from the top: a ceiling's level clears only what hangs under the ceilings between it and the next step up.
        above = min((v for v in stepped_b if v > z + 1e-9 and (reach(v + height, d_rough) or long_cutter(v + height))), default=None) \
            if round(z, 3) not in stepped_b else None
        work = hidden if above is None else hidden.difference(hidden_at(above))
        if work.area >= 1.0:
            reach_bottom += work.area * (z - (prev_stepped if above is None else prev))
        if above is None:
            prev_stepped = z
        rings = _rings(sh, rd + LEAVE_XY_MM, d * 0.5, work.buffer(rd - 0.05), work) if work.area >= 1.0 else []
        rough2_pos[d] = _cut_paths(op, [p for _, p in rings], z, safe_bottom, prev - 1.0, prev_block, op.tool.feed * share[0],  # type: ignore[index]
                                   op.tool.plunge * share[0], rough2_pos.get(d, np.array([-rd - 5.0, -rd - 5.0])))  # type: ignore[index]
        d = finisher(z + height)
        if d is not None:
            fin2_paths.append((z, d, reach(z + height, d)[0], [p for _, p in _rings(sh, d / 2.0, d * 0.5, hidden.buffer(d / 2.0),  # type: ignore[index]
                                                                                    sh.buffer(d / 2.0 + 1e-3), max_rings=1)]))
        prev, prev_block = z, sh.buffer(rd + LEAVE_XY_MM * 0.5)
    for d in sorted(roughs2):
        _retract(roughs2[d], safe_bottom)
        ops2.append(roughs2[d])

    prev, prev_sh = -height, shapely.Polygon()
    for z in rest_levels_b:
        hidden = hidden_at(z)
        if hidden.area < 1.0:
            continue
        sh = shadow_bottom(z)
        cutter = d_rough if reach(z + height, d_rough) is not None else long_cutter(z + height)
        left = _rest(hidden, sh, (cutter or d_rough) / 2.0)
        if not left.is_empty and cutter is not None:
            share = reach(z + height, d_finish)
            if share is None:
                not_reached_mm3 += left.area * (z - prev)
            else:
                rest2_paths.append((z, [p for _, p in _rings(sh, d_finish / 2.0 + LEAVE_XY_MM, d_finish * 0.5,
                                                             left.buffer(d_finish / 2.0), left)], prev - 1.0, prev_sh, share[0]))
        prev, prev_sh = z, sh
    for z in corner_levels_b:
        hidden = hidden_at(z)
        if hidden.area >= 1.0 and d_corner and (reach(z + height, d_rough) is not None or long_cutter(z + height) is not None):
            share = reach(z + height, d_corner)
            paths = _corner_paths(hidden, shadow_bottom(z), d_finish / 2.0, d_corner)
            if share is None:
                corners_left += 1 if paths else 0
            else:
                corners2_paths.append((z, paths, share[0]))
    pos = np.array([-5.0, -5.0])
    for z, paths, link_z, below_sh, f in rest2_paths:
        pos = _cut_paths(rest2, paths, z, safe_bottom, link_z, below_sh.buffer(d_finish / 2.0 + LEAVE_XY_MM * 0.5),
                         rest2.tool.feed * f, rest2.tool.plunge * f, pos)
    _retract(rest2, safe_bottom)
    ops2.append(rest2)
    fin2_pos: Dict[float, np.ndarray] = {}
    for z, d, f, paths in fin2_paths:
        op = finishing_op(fins2, d, "FINISH FROM THE BOTTOM")
        fin2_pos[d] = _cut_paths(op, paths, z, safe_bottom, z - 1.0, shadow_bottom(z).buffer(d / 2.0 + LEAVE_XY_MM + 0.1),
                                 op.tool.feed * f, op.tool.plunge * f, fin2_pos.get(d, np.array([-5.0, -5.0])))
    for d in sorted(fins2):
        _retract(fins2[d], safe_bottom)
        ops2.append(fins2[d])
    if corners2 is not None and d_corner:
        pos = np.array([-5.0, -5.0])
        for z, paths, f in corners2_paths:
            pos = _cut_paths(corners2, paths, z, safe_bottom, z - 1.0, shadow_bottom(z).buffer(d_corner / 2.0 + LEAVE_XY_MM + 0.1),
                             corners2.tool.feed * f, corners2.tool.plunge * f, pos)
        _retract(corners2, safe_bottom)
        ops2.append(corners2)

    # ---- edges (fix 7, user decision 2026-12-10): chamfers, countersinks and rounds up to EDGE_WIDTH_MAX_MM / EDGE_RADIUS_MAX_MM. A hole's
    # 90 degree countersink up to the spot drill's size is the spot drill's (drill_ops); each other edge is a pass of its own tool.
    edges = edge_faces(shape, outside, top.axes)
    spot_made: set = set()
    hole_list = [*drilled, *angled]
    if hole_list:
        from OCC.Core.BRepAdaptor import BRepAdaptor_Surface as _BAS_e  # type: ignore
        from OCC.Core.GeomAbs import GeomAbs_Cone as _Cone_e  # type: ignore
        h_axes = np.array([h.axis for h in hole_list])
        h_entries = np.array([h.entry for h in hole_list])
        for i, (face, kind, _w) in enumerate(edges):
            surf = _BAS_e(face, True)
            if kind != "chamfer" or surf.GetType() != _Cone_e:
                continue
            c = surf.Cone()
            _u0, _u1, v0, v1 = _uv_bounds(face)
            k = math.sin(c.SemiAngle())
            ends = sorted(((abs(c.RefRadius() + v * k), v) for v in (v0, v1)))
            (r_narrow, v_narrow), (r_wide, _vw) = ends
            a, o = c.Axis().Direction(), c.Location()
            ax = np.array([a.X(), a.Y(), a.Z()])
            narrow_centre = np.array([o.X(), o.Y(), o.Z()]) + ax * (v_narrow * math.cos(c.SemiAngle()))
            near = (np.abs(h_axes @ ax) > 0.9999) & (np.linalg.norm(h_entries - narrow_centre, axis=1) < 1.0)
            for j in np.nonzero(near)[0]:
                h = hole_list[int(j)]
                if 2.0 * r_wide <= SPOT_CSINK_MAX_MM and r_narrow <= h.diameter / 2.0 + 0.5 and abs(math.degrees(abs(c.SemiAngle())) - 45.0) <= 1.0:
                    spot_made.add(i)

    # ---- precise holes (fix 8): the holes the drawing tolerances to REAM_SPAN_MM or tighter, matched by size as threads are; with none
    # stated and "ream_smallest", the smallest plain drilled holes (the costing's Reaming rule). Drilled undersize, then reamed or bored.
    def _called(h: Hole) -> bool:
        return h.thread is None and any(abs(h.diameter - d) <= 0.1 and 0.0 < sp <= REAM_SPAN_MM for d, sp in callouts)
    precise_holes = [h for h in [*holes, *angled] if _called(h)]
    if not precise_holes and prec.get("ream_smallest"):
        plain = [h for h in drilled if h.thread is None]
        if plain:
            smallest = min(round(h.diameter, 2) for h in plain)
            precise_holes = [h for h in plain if round(h.diameter, 2) == smallest]
    precise = {id(h) for h in precise_holes}

    def drill_d(h: Hole) -> float:
        """The drill a hole is drilled with: a precise one's undersize for the reamer or the boring head."""
        return round(h.drill - ream_stock(h.diameter), 2) if id(h) in precise else h.drill

    def fine_ops(hs: List[Hole], plan: Frame, safe: float, down: float = -1.0) -> List[Op]:
        """The precise holes' finishing cycle (G85, fed in and out): reamed up to REAM_MAX_MM, fine bored wider; each size its tool."""
        ops: List[Op] = []
        fine = [h for h in hs if id(h) in precise]
        for size in sorted({round(h.diameter, 3) for h in fine}):
            kind = "ream" if size <= REAM_MAX_MM else "bore"
            op = Op(planner.tool(kind, size), f"REAM D{size:g}" if kind == "ream" else f"FINE BORE D{size:g}")
            for h in _order_holes([h for h in fine if round(h.diameter, 3) == size], plan):
                p = plan.to_local(h.entry)
                depth = h.depth + (min(h.breakthrough, 1.0) if h.through else 0.0)
                op.moves.append(("drill", p[0], p[1], p[2], p[2] + down * depth, 0.0, safe, "ream"))
            ops.append(op)
        return ops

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

    def drill_ops(hs: List[Hole], frame: Frame, plan: Frame, safe: float, down: float = -1.0) -> List[Op]:
        """The holes' spot, pilot, drill and tap cycles; `down` the way into the material along the plan frame's Z (+1: drilled upwards)."""
        if not hs:
            return []
        spot = Op(planner.tool("spot", 10.0), "SPOT DRILL")
        sizes = sorted({round(drill_d(h), 2) for h in hs})
        ops = [spot]
        for h in _order_holes(hs, plan):
            p = plan.to_local(h.entry)
            # A tapped hole's spot goes to the thread's major diameter: the 90 degree spot drill leaves the countersink the tap starts in.
            # The entry is the hole's own top: under a countersink, its narrow end. The 90 degree spot drill sunk the hole's radius below
            # it is as wide as a 90 degree countersink at the surface, so a countersink up to the spot drill's size is made here too.
            spot.moves.append(("drill", p[0], p[1], p[2], p[2] + down * min(max(h.diameter, h.thread.nominal if h.thread else 0.0),
                                                                            SPOT_CSINK_MAX_MM) / 2.0, 0.0, safe))
        # Each size by its depth row: a long drill is its own tool, at its row's cutting data (DEEP_DRILL_REDUCTION). A through hole: the
        # drill's point and up to 1 mm break through, as far as stays out of the material. A blind one stops at its own depth.
        def depth_of(h: Hole) -> float:
            return h.depth + (h.breakthrough if h.through else 0.0)
        for size in sizes:
            of_size = [h for h in hs if round(drill_d(h), 2) == size]
            rows = sorted({deep_drill(depth_of(h), drill_d(h))[0] for h in of_size})
            pilots = [h for h in of_size if depth_of(h) >= DEEP_PILOT_XD * drill_d(h)]
            if pilots:
                op = Op(planner.tool("drill", size), f"PILOT DRILL D{size:g} - 2XD")
                for h in _order_holes(pilots, plan):
                    p = plan.to_local(h.entry)
                    op.moves.append(("drill", p[0], p[1], p[2], p[2] + down * 2.0 * drill_d(h), 0.0, safe))
                ops.append(op)
            for row in rows:
                tool = planner.tool("drill", size, depth_xd=row)
                op = Op(tool, tool.label)
                for h in _order_holes([h for h in of_size if deep_drill(depth_of(h), drill_d(h))[0] == row], plan):
                    p = plan.to_local(h.entry)
                    depth = depth_of(h)
                    peck = round(drill_d(h), 3) if depth > 3.0 * drill_d(h) else 0.0
                    # From a pilot the long drill feeds down to it at rapid-like feed (the cycle's R plane is the pilot's bottom less 1 mm).
                    start = p[2] + down * (2.0 * drill_d(h) - 1.0) if depth >= DEEP_PILOT_XD * drill_d(h) else p[2]
                    op.moves.append(("drill", p[0], p[1], start, p[2] + down * depth, peck, safe))
                ops.append(op)
        ops.extend(fine_ops(hs, plan, safe, down))
        for t in sorted({h.thread.size: h.thread for h in hs if h.thread}.values(), key=lambda t: (t.nominal, t.pitch)):
            op = Op(planner.tool("tap", t.nominal, t.pitch, f"TAP {t.size}"), f"TAP {t.size}")
            for h in _order_holes([h for h in hs if h.thread is t], plan):
                p = plan.to_local(h.entry)
                op.moves.append(("drill", p[0], p[1], p[2], p[2] + down * _tap_depth(h, t), 0.0, safe, "tap"))
            ops.append(op)
        return ops

    def ident(x: float, y: float, z: float) -> Tuple[float, float, float]:
        return x, y, z

    def to_bottom(x: float, y: float, z: float) -> Tuple[float, float, float]:
        q = bottom_frame.to_local(top.to_model(np.array([x, y, z])))
        return float(q[0]), float(q[1]), float(q[2])

    # ---- side work (fix 5, user decision 2026-12-10): what neither the top nor the bottom setup sees is roughed and its walls finished
    # from the side that sees it (the dexel map, _side_cells); bores wider than the roughing cutter are milled in helices; angled holes
    # are drilled or bored in an indexed setup along their own axis (3+2).
    side_safe = CLEARANCE_MM
    side_work: Dict[str, Tuple[Frame, List[Op]]] = {}
    reach_sides = 0.0
    side_left_mm3 = 0.0
    cell, centres, seen_from = _side_cells(tris, side_x, side_x + part_dims[0], side_y, side_y + part_dims[1], height)
    # The holes' insides are their own cycles' (drilled, or bored in helices): not roughed from the side as well.
    in_hole = np.zeros(len(centres), dtype=bool)
    for h in [*[h for h in holes if abs(float((top.axes @ h.axis)[2])) < 0.5], *angled]:
        a = top.axes @ h.axis
        v = centres - top.to_local(h.entry)
        along = v @ a
        radial = np.linalg.norm(v - np.outer(along, a), axis=1)
        in_hole |= (along <= 0.5) & (along >= -h.depth - 0.5) & (radial <= h.diameter / 2.0)
    centres = centres[~in_hole]
    seen_from = {k: v[~in_hole] for k, v in seen_from.items()}
    side_axis = {"+X": top.axes[0], "-X": -top.axes[0], "+Y": top.axes[1], "-Y": -top.axes[1]}
    taken = np.zeros(len(centres), dtype=bool)
    for name in sorted(seen_from, key=lambda k: -int(seen_from[k].sum())):
        mine = seen_from[name] & ~taken
        if int(mine.sum()) * cell ** 3 < 1000.0:            # under a cubic centimetre: not worth a setup
            continue
        taken |= mine
        frame = _side_frame(top, side_axis[name], lo, hi)
        tris_s = frame.to_local(tris_model.reshape(-1, 3)).reshape(-1, 3, 3)
        pts = frame.to_local(top.to_model(centres[mine]))
        depth_s = float(-tris_s[:, :, 2].min())
        sh_s = Shadows(tris_s, from_above=True)
        bound = shapely.box(float(tris_s[:, :, 0].min()) - 50.0, float(tris_s[:, :, 1].min()) - 50.0,
                            float(tris_s[:, :, 0].max()) + 50.0, float(tris_s[:, :, 1].max()) + 50.0)
        deepest = float(-pts[:, 2].min()) + cell / 2.0
        s_roughs: Dict[float, Op] = {}
        s_fins: Dict[float, Op] = {}
        s_pos: Dict[float, np.ndarray] = {}
        prev, prev_block = 0.0, shapely.Polygon()
        for z in [-v for v in _stepped(min(depth_s, deepest), ap, d_rough)]:
            band = (pts[:, 2] <= prev + cell / 2.0) & (pts[:, 2] >= z - cell / 2.0)
            centred = (pts[:, 2] <= prev) & (pts[:, 2] > z)
            if not band.any():
                prev = z
                continue
            region = shapely.union_all([shapely.box(u - cell / 2.0, v - cell / 2.0, u + cell / 2.0, v + cell / 2.0)
                                        for u, v in pts[band][:, :2]]).buffer(0.01)
            sh = sh_s.at_levels([key(z)])[key(z)]
            # The cutters, biggest first: the roughing one (or the long-reach one that reaches), then each smaller end mill that reaches this
            # deep, each taking what the bigger ones could not enter (a side slot narrower than the roughing cutter).
            first = d_rough if reach(-z, d_rough) is not None else long_cutter(-z)
            cutters = [c for c in [*([first] if first else []), *[m for m in END_MILLS if m < (first or math.inf)]] if reach(-z, c) is not None]
            open_space = bound.difference(sh.buffer(LEAVE_XY_MM))
            remaining = region
            swept_all = shapely.Polygon()
            for d in cutters:
                share, rd = reach(-z, d), d / 2.0
                # What a cutter of this size sweeps: the open space opened by its radius (it cannot enter a gap narrower than itself).
                swept = open_space.buffer(-rd).buffer(rd)
                piece = remaining.intersection(swept)
                # A smaller cutter goes in only where there is room for it to work (not a sliver at a wall: the corners' work).
                if piece.area < 1.0 or (d != cutters[0] and piece.buffer(-0.25 * d).is_empty):
                    continue
                swept_all = swept_all.union(swept)
                remaining = remaining.difference(swept)
                op = s_roughs.get(d) or Op(planner.tool("end", d, label="" if d in END_MILLS else f"INDEXABLE END MILL D{d:g}"),
                                            "ROUGH FROM THE SIDE Z-LEVEL" + ("" if d == d_rough else f" - D{d:g}"))
                s_roughs[d] = op
                rings = _rings(sh, rd + LEAVE_XY_MM, d * 0.5, piece.buffer(rd - 0.05), piece)
                # This cutter's own depth of piece: as many passes down to the level as it needs.
                passes = max(1, math.ceil((prev - z) / max(op.tool.ap * share[1], 0.1) - 1e-9))  # type: ignore[index]
                for k in range(1, passes + 1):
                    s_pos[d] = _cut_paths(op, [q for _, q in rings], prev - (prev - z) * k / passes, side_safe, prev + 1.0, prev_block,
                                          op.tool.feed * share[0], op.tool.plunge * share[0],  # type: ignore[index]
                                          s_pos.get(d, np.array([-rd - 5.0, -rd - 5.0])))
                # The walls it opened, finished by the finishing cutter where it reaches and fits, else by this cutter's finishing twin.
                df = finisher(-z) if (finisher(-z) or math.inf) <= d else d
                fop = s_fins.get(df) or Op(planner.tool("finish", df), "FINISH FROM THE SIDE" + ("" if df == d_finish else f" - D{df:g}"))
                s_fins[df] = fop
                f_share = (reach(-z, df) or share)[0]                                # type: ignore[index]
                walls = _rings(sh, df / 2.0, df * 0.5, piece.buffer(df / 2.0), sh.buffer(df / 2.0 + 1e-3), max_rings=1)
                s_pos[-df] = _cut_paths(fop, [q for _, q in walls], z, side_safe, z + 1.0, sh.buffer(df / 2.0 + LEAVE_XY_MM + 0.1),
                                        fop.tool.feed * f_share, fop.tool.plunge * f_share, s_pos.get(-df, np.array([-5.0, -5.0])))
            hit = shapely.contains_xy(swept_all, pts[centred][:, 0], pts[centred][:, 1]) if centred.any() else np.zeros(0, dtype=bool)
            reach_sides += int(hit.sum()) * cell ** 3
            side_left_mm3 += int((~hit).sum()) * cell ** 3
            prev, prev_block = z, sh.buffer((cutters[0] if cutters else d_rough) / 2.0 + LEAVE_XY_MM * 0.5)
        ops_s = [*[s_roughs[k] for k in sorted(s_roughs)], *[s_fins[k] for k in sorted(s_fins)]]
        for op in ops_s:
            _retract(op, side_safe)
        if any(op.moves for op in ops_s):
            side_work[name] = (frame, ops_s)
    side_left_mm3 += int((~taken).sum()) * cell ** 3

    def bore_ops(hs: List[Hole], frame: Frame, safe: float) -> Tuple[List[Op], List[Hole]]:
        """Bores wider than a drill, milled in helices: roughed from the centre out with the widest cutter up to 0.8 x the bore that reaches
        its depth (a core left between passes is taken by the next), then the wall finished in one helix. Returns the ops and the holes made."""
        rough_ops: Dict[float, Op] = {}
        fin_ops: Dict[float, Op] = {}
        made: List[Hole] = []
        cutters = sorted({*END_MILLS, *LONG_REACH_MILLS}, reverse=True)
        for h in hs:
            depth = h.depth + (min(h.breakthrough, 1.0) if h.through else 0.0)
            d = next((c for c in cutters if c <= 0.8 * h.diameter and reach(depth, c) is not None), None)
            if d is None:
                continue
            share = reach(depth, d)
            op = rough_ops.get(d) or Op(planner.tool("end", d, label="" if d in END_MILLS else f"INDEXABLE END MILL D{d:g}"),
                                        f"HELICAL BORE - ROUGH D{d:g}")
            rough_ops[d] = op
            p = frame.to_local(h.entry)
            radii, radius = [], h.diameter / 2.0 - d / 2.0 - LEAVE_XY_MM
            while True:
                radii.append(max(radius, 0.0))
                if radius - d / 2.0 <= 0.0:
                    break
                radius -= 0.6 * d
            for radius in reversed(radii):
                pitch = max(0.02 * d, min(op.tool.ap * share[1], 2.0 * math.pi * radius * math.tan(math.radians(HELIX_RAMP_DEG))))  # type: ignore[index]
                _helix(op, p[:2], radius, p[2] + 1.0, p[2] - depth, pitch, 0.6 * op.tool.feed * share[0], safe, op.tool.plunge * share[0])  # type: ignore[index]
            fop = fin_ops.get(d) or Op(planner.tool("finish", d), f"HELICAL BORE - FINISH D{d:g}")
            fin_ops[d] = fop
            _helix(fop, p[:2], h.diameter / 2.0 - d / 2.0, p[2] + 1.0, p[2] - depth, 0.5 * d, fop.tool.feed * share[0], safe, fop.tool.plunge)  # type: ignore[index]
            made.append(h)
        return [*rough_ops.values(), *fin_ops.values()], made

    bored: List[Hole] = []
    big_side = [h for h in holes if h.drill > d_rough + 1.0 and abs((top.axes @ h.axis)[2]) < 0.5]
    side_bores: Dict[str, List[Hole]] = {}
    for h in big_side:
        a = top.axes @ h.axis
        side_bores.setdefault("+X" if a[0] > 0.9999 else "-X" if a[0] < -0.9999 else "+Y" if a[1] > 0.9999 else "-Y", []).append(h)
    def side_name(axis_model: np.ndarray) -> str:
        a = top.axes @ axis_model
        return "+X" if a[0] > 0.9999 else "-X" if a[0] < -0.9999 else "+Y" if a[1] > 0.9999 else "-Y"

    def add_side_ops(name: str, axis_model: np.ndarray, hs: List[Hole]) -> List[Hole]:
        frame = side_work[name][0] if name in side_work else side_frames[name][0] if name in side_frames else _side_frame(top, axis_model, lo, hi)
        ops_b, made = bore_ops(hs, frame, side_safe)
        ops_b = [*ops_b, *fine_ops(made, frame, side_safe)] if ops_b else ops_b
        if ops_b:
            side_work[name] = (frame, [*(side_work[name][1] if name in side_work else []), *ops_b])
        return made

    for name, hs in side_bores.items():
        bored.extend(add_side_ops(name, hs[0].axis, hs))
    # A through bore deeper than any cutter reaches from one end is milled half from each end (they meet 1 mm past the middle).
    for h in [h for h in big_side if h.through and all(h is not b for b in bored)]:
        half = h.depth / 2.0 + 1.0
        near = Hole(h.axis, h.entry, half, h.diameter, False)
        far = Hole(-h.axis, h.entry - h.axis * h.depth, half, h.diameter, False)
        if id(h) in precise:
            precise.update({id(near), id(far)})
        if reach(half, next((c for c in sorted({*END_MILLS, *LONG_REACH_MILLS}, reverse=True) if c <= 0.8 * h.diameter), 0.0) or 1e-9) is None:
            continue
        if add_side_ops(side_name(h.axis), h.axis, [near]) and add_side_ops(side_name(-h.axis), -h.axis, [far]):
            bored.append(h)

    # Angled holes, in an indexed setup along each axis: drilled up to the roughing cutter's size, milled in helices wider.
    indexed: Dict[Tuple[float, ...], List[Hole]] = {}
    for h in angled:
        if h.depth <= DEEP_MAX_XD * h.drill:
            indexed.setdefault(tuple(np.round(h.axis, 3)), []).append(h)
    indexed_programs: List[Tuple[str, Frame, List[Op]]] = []
    angled_made: List[Hole] = []
    for axis_key, hs in sorted(indexed.items()):
        frame = _side_frame(top, np.array(axis_key), lo, hi)
        small = [h for h in hs if h.drill <= d_rough + 1.0]
        ops_i = drill_ops(small, frame, frame, side_safe)
        ops_b, made = bore_ops([h for h in hs if h.drill > d_rough + 1.0], frame, side_safe)
        ops_b = [*ops_b, *fine_ops(made, frame, side_safe)]
        angled_made.extend([*small, *made])
        a = top.axes @ np.array(axis_key)
        tilt = math.degrees(math.acos(max(-1.0, min(1.0, float(a[2])))))
        spin = math.degrees(math.atan2(float(a[1]), float(a[0])))
        if ops_i or ops_b:
            indexed_programs.append((f"TILTED {tilt:.1f} DEG, TURNED {spin:.1f} DEG", frame, [*ops_i, *ops_b]))
    if angled_made:
        assumptions.append(f"{len(angled_made)} angled holes made in {len(indexed_programs)} indexed setups (3+2) along their own axes; the "
                           "drill's entry is spot drilled (a slanted entry face would take an end mill spot face first)")
    if side_work:
        assumptions.append(f"material neither the top nor the bottom setup sees is roughed and its walls finished from the side that sees it "
                           f"({', '.join(sorted(side_work))}), mapped by rays through the part every {cell:.1f} mm")

    # ---- 3D surfaces (fix 6, user decision 2026-12-10): slopes, curved floors, large fillets and free-form faces the Z-level passes
    # only terrace. Each is semi-finished in layers (the roughing's terraces off, down to LEAVE_XY_MM) and finished with a ball nose at
    # the stepover whose cusp leaves SURFACE_RA_UM, from the top or the bottom setup, whichever it faces; an inclined plane is faced
    # flat with the finishing end mill in an indexed setup square to it (3+2).
    surf_ops: Dict[str, Dict[Tuple[str, float], Op]] = {"top": {}, "bottom": {}}
    surf_left: List[str] = []
    surf_mm2 = 0.0
    terraces_mm3 = 0.0
    tilted: Dict[Tuple[float, ...], List[Any]] = {}
    for face, kind, _radius in surface_faces(shape, z_axis, outside):
        up_share, _, rho = _face_facing(face, z_axis)
        down_share = -up_share
        if kind == "plane":
            from OCC.Core.BRepAdaptor import BRepAdaptor_Surface as _BAS  # type: ignore
            from OCC.Core.TopAbs import TopAbs_REVERSED as _REV  # type: ignore
            d = _BAS(face, True).Plane().Axis().Direction()
            n = np.array([d.X(), d.Y(), d.Z()]) * (-1.0 if face.Orientation() == _REV else 1.0)
            tilted.setdefault(tuple(np.round(n, 3)), []).append(face)
            continue
        which = "top" if up_share >= down_share else "bottom"
        axis = z_axis if which == "top" else -z_axis
        bb = _face_box_local(face, top)
        deepest = -bb[0] if which == "top" else bb[1] + height
        safe = safe_top if which == "top" else safe_bottom
        ops = surf_ops[which]

        def depth_of(q: np.ndarray, which: str = which) -> Any:
            return -q[..., 2] if which == "top" else q[..., 2] + height

        # The balls, by depth band: the largest standard ball the face's curvature takes for what it reaches, then each long-reach
        # indexable ball for the next band down. The feed at each point is the ball's reach share at that depth; semi-finishing takes
        # the roughing chip (its feed over FINISH_FZ).
        first = next((b for b in BALL_NOSES if b <= 1.8 * rho), None)
        balls = [] if first is None else [first, *[b for b in LONG_REACH_BALLS if b > first and b <= 1.8 * rho]]
        grid = _face_grid(face, ball_stepover(first) / 3.0) if first is not None else None
        reached_to = 0.0
        for ball in balls if grid is not None else []:
            limit = REACH_MAX_XD * ball
            if limit <= reached_to:
                continue
            band = (reached_to, limit, depth_of)
            # The roughing's terraces at this depth: its depth of cut there (stepped down by the reach rule) x the face's share along
            # the tool axis, off the surface.
            mid = min((reached_to + limit) / 2.0, deepest)
            rough_d = d_rough if reach(mid, d_rough) is not None else (long_cutter(mid) or d_rough)
            rough_ap = min(cut["ap"] * rough_d, AP_MAX_MM) * (reach(mid, rough_d) or (0, 0.5))[1]
            residue = rough_ap * abs(up_share if which == "top" else down_share)
            reached_to = limit
            label = "" if ball in BALL_NOSES else f"INDEXABLE BALL NOSE D{ball:g}"
            semi = ops.get(("semi", ball)) or Op(planner.tool("ball", ball, label=label), f"SEMI-FINISH 3D SURFACES - BALL NOSE D{ball:g}")
            fin = ops.get(("fin", ball)) or Op(planner.tool("ball", ball, label=label), f"FINISH 3D SURFACES - BALL NOSE D{ball:g}")
            ops[("semi", ball)], ops[("fin", ball)] = semi, fin

            def feed_of(op: Op, scale: float, ball: float = ball):
                return lambda q: min(planner.max_feed, op.tool.feed * scale) * (reach(max(float(depth_of(q)), 0.0), ball) or (0.5, 0.5))[0]
            layers = max(1, int(math.ceil(max(residue - LEAVE_XY_MM, 0.0) / (0.5 * ball))))
            for k in range(layers, 0, -1):
                passes, _ = _grid_passes(grid, axis, top.to_local, ball_stepover(ball, 25.0), ball / 2.0,  # type: ignore[arg-type]
                                         offset=LEAVE_XY_MM + max(residue - LEAVE_XY_MM, 0.0) * (k - 1) / layers, band=band)
                _raster_moves(semi, passes, safe, feed_of(semi, 1.0 / FINISH_FZ), semi.tool.plunge, 3.0 * ball)
            passes, covered = _grid_passes(grid, axis, top.to_local, ball_stepover(ball, ra_finish), ball / 2.0, band=band)  # type: ignore[arg-type]
            _raster_moves(fin, passes, safe, feed_of(fin, 1.0), fin.tool.plunge, 2.0 * ball_stepover(ball, ra_finish))
            surf_mm2 += covered
            # The roughing's terraces over it, taken by the semi-finishing layers: on average half a roughing step over its plan area.
            terraces_mm3 += covered * abs(up_share) * rough_ap / 2.0
        if deepest > reached_to:
            surf_left.append(kind)
    for key_, op in sorted(surf_ops["top"].items(), key=lambda kv: (kv[0][0] != "semi", -kv[0][1])):
        if op.moves:
            ops1.append(op)
    for key_, op in sorted(surf_ops["bottom"].items(), key=lambda kv: (kv[0][0] != "semi", -kv[0][1])):
        if op.moves:
            ops2.append(op)
    for n_key, faces in sorted(tilted.items()):
        n = np.array(n_key) / np.linalg.norm(n_key)
        frame = _side_frame(top, n, lo, hi)
        op = Op(planner.tool("finish", d_finish), f"FACE THE INCLINED PLANE - FINISH END MILL D{d_finish:g}")
        for face in faces:
            grid = _face_grid(face, 0.6 * d_finish)
            passes, covered = _grid_passes(grid, n, frame.to_local, 0.6 * d_finish, 0.0) if grid is not None else ([], 0.0)
            depth = -min((float(q[:, 2].min()) for q in passes), default=0.0)
            share = reach(depth, d_finish) or reach(depth, d_rough)
            if share is None:
                surf_left.append("inclined plane")
                continue
            _raster_moves(op, passes, side_safe, op.tool.feed * share[0], op.tool.plunge * share[0], 0.6 * d_finish * 1.5)
            surf_mm2 += covered
        if op.moves:
            a = top.axes @ n
            tilt = math.degrees(math.acos(max(-1.0, min(1.0, float(a[2])))))
            spin = math.degrees(math.atan2(float(a[1]), float(a[0])))
            label = f"TILTED {tilt:.1f} DEG, TURNED {spin:.1f} DEG"
            same = next((i for i, (l, _f, _o) in enumerate(indexed_programs) if l == label), None)
            if same is None:
                indexed_programs.append((label, frame, [op]))
            else:
                indexed_programs[same][2].append(op)
    if surf_mm2 > 0:
        assumptions.append(f"{surf_mm2 / 100.0:,.0f} cm2 of 3D surfaces (slopes, curved floors, fillets over R{EDGE_RADIUS_MAX_MM:g}, free-form "
                           f"faces) semi-finished in layers of half the ball nose and finished to Ra {ra_finish:g} um "
                           f"({'the drawing' if ra_drawn > 0 else 'by default: no drawing finish read'}; a cusp of "
                           f"{SCALLOP_PER_RA:g} x Ra: a D12 ball steps {ball_stepover(12.0, ra_finish):.2f} mm); inclined planes faced flat in a "
                           "setup square to them")

    # The other edges: a 90 degree chamfer mill along each chamfer's middle (passed again for each EDGE_LEG_MM it is wide), a corner
    # rounding end mill along each round, from the setup its face looks at (the top, the bottom, a side, or an indexed setup square to it
    # when none of those is within 60 degrees). An inside fillet is the finishing end mill's corner radius: no pass of its own.
    edge_dirs = {"top": z_axis, "bottom": -z_axis, "+X": top.axes[0], "-X": -top.axes[0], "+Y": top.axes[1], "-Y": -top.axes[1]}
    edge_ops: Dict[str, Dict[Tuple[str, float], Op]] = {}
    edge_frames: Dict[str, Frame] = {}
    edge_left = 0
    edge_mm = {"chamfer": 0.0, "round": 0.0}
    edge_count = {"chamfer": 0, "round": 0, "fillet": 0}
    for i, (face, kind, w) in enumerate(edges):
        if kind == "fillet":
            edge_count["fillet"] += 1
            continue
        if i in spot_made:
            continue
        grid = _face_grid(face, max(w * 1.05, 0.2), max_points=20_000)
        if grid is None:
            continue
        n = _mean_normal(grid)
        if not n.any():
            continue
        need = max(6.0, 2.0 * min(w, EDGE_LEG_MM) + 4.0) if kind == "chamfer" else max(6.0, 2.0 * w + 4.0)
        sizes = CHAMFER_MILLS if kind == "chamfer" else tuple(sorted(END_MILLS))
        # Every setup facing the edge within 60 degrees, best facing first; the first an edge tool reaches it from cuts it (an edge too
        # deep from the face it faces best can lie near another). None facing it that well: an indexed program square to the edge.
        facing = sorted((kv for kv in edge_dirs.items() if float(np.dot(n, kv[1])) >= 0.5), key=lambda kv: -float(np.dot(n, kv[1])))
        if not facing:
            a_ = top.axes @ n
            facing = [(f"TILTED {math.degrees(math.acos(max(-1.0, min(1.0, float(a_[2]))))):.1f} DEG, "
                       f"TURNED {math.degrees(math.atan2(float(a_[1]), float(a_[0]))):.1f} DEG", n)]
        best = None
        for name, vec in facing:
            if name in ("top", "bottom"):
                frame = top
            else:
                frame = edge_frames.get(name) or (side_work[name][0] if name in side_work else
                                                   side_frames[name][0] if name in side_frames else _side_frame(top, vec, lo, hi))
            passes, _ = _grid_passes(grid, vec, frame.to_local, grid["step"], 0.0)
            if not passes:
                continue
            zs = np.concatenate([q[:, 2] for q in passes])
            depth = float(zs.max() + height) if name == "bottom" else float(-zs.min())
            d_e = next((d for d in sizes if d >= need and reach(max(depth, 0.0), d) is not None), None)
            if d_e is not None:
                best = (name, frame, passes, depth, d_e)
                break
        if best is None:
            edge_left += 1
            continue
        name, frame, passes, depth, d_e = best
        edge_frames[name] = frame
        share = reach(max(depth, 0.0), d_e)
        label = f"CHAMFER MILL D{d_e:g} 90 DEG" if kind == "chamfer" else f"CORNER ROUNDING END MILL R{w:g} D{d_e:g}"
        title = (f"CHAMFER EDGES - CHAMFER MILL D{d_e:g}" if kind == "chamfer" else f"ROUND EDGES - CORNER ROUNDING R{w:g}")
        ops_e = edge_ops.setdefault(name, {})
        op = ops_e.get((title, d_e)) or Op(planner.tool("finish", d_e, label=label), title)
        ops_e[(title, d_e)] = op
        safe = safe_top if name == "top" else safe_bottom if name == "bottom" else side_safe
        times = max(1, int(math.ceil(w / EDGE_LEG_MM - 1e-9))) if kind == "chamfer" else 1
        _raster_moves(op, passes * times, safe, op.tool.feed * share[0], op.tool.plunge * share[0], 2.0 * d_e)  # type: ignore[index]
        edge_count[kind] += 1
        edge_mm[kind] += sum(float(np.linalg.norm(np.diff(q, axis=0), axis=1).sum()) for q in passes)
    for name, ops_e in edge_ops.items():
        for op in ops_e.values():
            _retract(op, safe_top if name == "top" else safe_bottom if name == "bottom" else side_safe)
    edge_lists = {name: [op for _k, op in sorted(ops_e.items(), key=lambda kv: (kv[0][0], kv[0][1])) if op.moves]
                  for name, ops_e in edge_ops.items()}
    for name, ops_e in list(edge_lists.items()):
        if name.startswith("TILTED"):
            same = next((i for i, (l, _f, _o) in enumerate(indexed_programs) if l == name), None)
            if same is None:
                indexed_programs.append((name, edge_frames[name], ops_e))
            else:
                indexed_programs[same][2].extend(ops_e)
    if edges:
        assumptions.append(
            f"edges from the model: {edge_count['chamfer']} chamfers and countersinks ({edge_mm['chamfer'] / 1000.0:.1f} m) cut with 90 "
            f"degree chamfer mills, a pass for each {EDGE_LEG_MM:g} mm of their width; {len(spot_made)} hole countersinks up to "
            f"D{SPOT_CSINK_MAX_MM:g} (90 degree) made by the spot drill; {edge_count['round']} rounds up to R{EDGE_RADIUS_MAX_MM:g} "
            f"({edge_mm['round'] / 1000.0:.1f} m) with corner rounding end mills; {edge_count['fillet']} inside fillets up to "
            f"R{EDGE_RADIUS_MAX_MM:g} left to the finishing end mill's corner radius")

    if not prec:
        assumptions.append(f"no drawing tolerance or finish was read: 3D surfaces finished to Ra {SURFACE_RA_UM:g} um, no hole reamed, "
                           "walls and floors in one finishing pass")
    else:
        done = []
        if precise_holes:
            done.append(f"{len(precise_holes)} holes drilled undersize (by {ream_stock(6.0):g} to {REAM_STOCK[-1][1]:g} mm on the "
                        f"diameter) and reamed up to D{REAM_MAX_MM:g} or fine bored wider (reamer at {REAM_SPEED_SHARE:.0%} of the "
                        f"drill's speed and {REAM_FEED_X:g} x its feed, boring head {FINE_BORE_F_MM:g} mm a revolution), "
                        + ("toleranced to " + f"{REAM_SPAN_MM:g} mm or tighter on the drawing" if any(_called(h) for h in precise_holes)
                           else "the smallest plain holes, as the drawing's tightest tolerance is a reamed hole's"))
        if semi_walls:
            done.append("walls and floors semi-finished before their finishing pass ("
                        + (f"tolerance {tightest:g} mm" if 0 < tightest <= SEMI_FINISH_TOL_MM else f"finish Ra {ra_drawn:g} um") + ")")
        assumptions.append("from the drawing: " + ("; ".join(done) if done else f"nothing tighter than one finishing pass holds "
                                                                                    f"(tightest {tightest:g} mm, Ra {ra_drawn or SURFACE_RA_UM:g} um)"))
        if 0 < ra_drawn <= GRIND_RA_UM:
            warnings.append(f"a finish of Ra {ra_drawn:g} um is finer than milling holds: ground or lapped after these programs "
                            "(its own machine's line)")
        stated = [d for d, sp in callouts if 0 < sp <= REAM_SPAN_MM]
        unmatched = [d for d in stated if not any(abs(h.diameter - d) <= 0.1 for h in [*holes, *angled])]
        if unmatched:
            warnings.append("toleranced holes on the drawing that match no hole of the model, not reamed: "
                            + ", ".join(f"D{d:g}" for d in sorted(set(unmatched))))

    # Bottom holes are planned in the top frame (drilled upwards): their entry z is the planning z, the cycle maps it.
    bottom_hole_ops = []
    if hole_ops["bottom"]:
        bottom_hole_ops.extend(drill_ops(hole_ops["bottom"], top, top, safe_bottom, down=1.0))

    # Precise holes wider than a drill on the top or the bottom: milled by the Z-level passes, then fine bored in their setup.
    milled_tb = [h for h in holes if id(h) in precise and all(h is not d for d in drilled) and abs(float((top.axes @ h.axis)[2])) > 0.9999]
    fine_top = fine_ops([h for h in milled_tb if float((top.axes @ h.axis)[2]) > 0], top, safe_top)
    fine_bottom = fine_ops([h for h in milled_tb if float((top.axes @ h.axis)[2]) < 0], top, safe_bottom, down=1.0)

    def semi(ops: List[Op]) -> List[Op]:
        """With a tight tolerance or a fine finish, each wall and floor finishing pass is run first as a semi-finishing pass (the same
        path, at the roughing chip), so the finishing pass takes an even, light cut."""
        if not semi_walls:
            return ops
        out: List[Op] = []
        for op in ops:
            if op.label.startswith(("FINISH WALLS AND FLOORS", "FINISH FROM THE BOTTOM", "FINISH FROM THE SIDE")) and op.moves:
                moves = [(m[0], m[1], m[2], m[3], min(planner.max_feed, m[4] / FINISH_FZ)) if m[0] == "feed" and len(m) > 4 else m
                         for m in op.moves]
                out.append(Op(op.tool, "SEMI-" + op.label, moves))
            out.append(op)
        return out

    programs = []
    title_top = "SETUP 1 - TOP"
    programs.append({"name": title_top, "frame": "top", "gcode": _emit(1, title_top, top, semi(ops1) + drill_ops(hole_ops["top"], top, top, safe_top)
                                                                       + fine_top + edge_lists.get("top", []), ident)})
    if any(op.moves for op in ops2[1:]) or bottom_hole_ops or top_allow > 0 or edge_lists.get("bottom") or fine_bottom:
        title = "SETUP 2 - BOTTOM, FLIPPED"
        programs.append({"name": title, "frame": "bottom", "gcode": _emit(2, title, bottom_frame, semi(ops2) + bottom_hole_ops
                                                                           + fine_bottom + edge_lists.get("bottom", []), to_bottom)})
    n = len(programs)
    side_names = {k for k in edge_lists if k in ("+X", "-X", "+Y", "-Y")}
    for name in sorted({*side_frames, *side_work, *side_names}):
        frame = side_work[name][0] if name in side_work else side_frames[name][0] if name in side_frames else edge_frames[name]
        ops_n = [*semi(side_work[name][1] if name in side_work else []),
                 *(drill_ops(side_frames[name][1], frame, frame, side_safe) if name in side_frames else []),
                 *edge_lists.get(name, [])]
        n += 1
        title = f"SETUP {n} - SIDE {name}"
        programs.append({"name": title, "frame": f"side {name}", "gcode": _emit(n, title, frame, ops_n, ident)})
    for label, frame, ops_i in indexed_programs:
        n += 1
        title = f"SETUP {n} - INDEXED, {label}"
        programs.append({"name": title, "frame": "indexed", "gcode": _emit(n, title, frame, ops_i, ident)})

    to_remove = max(stock_mm3 - part_mm3, 1e-9)
    faced = sx * sy * 2 * top_allow
    reached = max(0.0, min(to_remove, reach_top + reach_bottom + reach_sides + faced + terraces_mm3
                           + sum(math.pi * h.diameter ** 2 / 4 * h.depth for h in [*drilled, *bored, *angled_made])) - not_reached_mm3)
    unreached_pct = round(100.0 * max(0.0, to_remove - reached) / to_remove, 1)
    if unreached_pct >= 2.0:
        warnings.append(f"about {unreached_pct:g}% of the material to remove is not reached by these 3-axis setups "
                        "(side pockets, undercuts, angled faces or 3D surfaces): those need further setups or 4/5-axis work")
    if corners_left and d_corner:
        warnings.append(f"inside corners more than {REACH_MAX_XD * d_corner:g} mm below the setup's face are deeper than the D{d_corner:g} "
                        f"corner cutter reaches ({REACH_MAX_XD:g} x its diameter): not cleaned, left for a longer tool or EDM")
    big_side = [h for h in big_side if all(h is not b for b in bored)]
    if big_side:
        warnings.append(f"{len(big_side)} side bores wider than the roughing cutter are deeper than any cutter reaches: not generated")
    skew -= len(angled_made)
    if skew:
        warnings.append(f"{skew} angled holes no indexed setup reaches: not generated")
    tapped = [h for h in drilled if h.thread]
    drilled_ids = {id(h) for h in drilled}
    milled_threads = [h for h in holes if h.thread and id(h) not in drilled_ids]
    if threads is None:
        warnings.append("no drawing was read for this part, and a 3D model carries no thread: tapping is not generated")
    elif not threads:
        assumptions.append("the drawing calls for no tapped thread: no tapping")
    else:
        from_model = any(t.drill for t in threads)
        assumptions.append(f"{len(tapped)} holes tapped, " + (
            "their threads the ones the model's analysis read from the holes' drill sizes (with the drawing's callouts where it has them), "
            "each drilled at its own size" if from_model else
            "from the drawing's thread callouts, drilled at the tap drill (major diameter less one pitch, about 75% thread)"))
    if untapped:
        warnings.append("threads that match no hole of the model at their drill or major diameter, not tapped: "
                        + ", ".join(f"{n} x {size}" for size, n in untapped))
    if milled_threads:
        warnings.append(f"{len(milled_threads)} threads are wider than the roughing cutter can drill: thread milling is not generated")

    # What these programs leave uncut, each in a few words: the backend shows them as work not costed (user decision 2026-12-10).
    not_generated: List[str] = []
    if unreached_pct >= 2.0:
        not_generated.append(f"{unreached_pct:g}% of the material to remove, which these setups do not reach")
    if skew:
        not_generated.append(f"{skew} angled holes no indexed setup reaches")
    if too_deep:
        not_generated.append(f"{len(too_deep)} holes deeper than {DEEP_MAX_XD:g} x their diameter "
                             f"({', '.join(sorted({f'D{h.drill:g} x {h.depth:.0f} mm' for h in too_deep}))})")
    if unreachable:
        not_generated.append(f"{unreachable} holes that start inside a cavity")
    if big_side:
        not_generated.append(f"{len(big_side)} side bores deeper than any cutter reaches")
    if milled_threads:
        not_generated.append(f"{len(milled_threads)} threads wider than the roughing cutter drills (thread milling)")
    if untapped:
        not_generated.append("threads with no hole of the model: " + ", ".join(f"{n} x {size}" for size, n in untapped))
    if corner_r is not None and 2.0 * corner_r * 0.95 < END_MILLS[-1]:
        not_generated.append(f"inside corners of R{corner_r:.2f}, tighter than the smallest cutter")
    if surf_left:
        not_generated.append(f"{len(surf_left)} 3D surfaces, in part, deeper than a ball nose reaches or tighter than one fits")
    if edge_left:
        not_generated.append(f"{edge_left} chamfers or rounds deeper than an edge tool reaches")
    if corners_left and d_corner:
        not_generated.append(f"inside corners deeper than the D{d_corner:g} corner cutter reaches ({REACH_MAX_XD * d_corner:g} mm)")

    return {
        "version": VERSION,
        "material_group": group,
        "tools": [{"number": t.number, "kind": t.kind, "diameter_mm": t.diameter, "teeth": t.teeth, "label": t.label,
                   "rpm": t.rpm, "feed_mm_min": t.feed, "vc": t.vc, "fz": t.fz, "ap": t.ap, "ae": t.ae,
                   **({"pitch": t.pitch} if t.pitch else {})} for t in planner.tools.values()],
        "programs": programs,
        "stock_mm": [round(sx, 3), round(sy, 3), round(height + 2 * top_allow, 3)],
        "volumes_mm3": {"stock": round(stock_mm3, 1), "part": round(part_mm3, 1), "to_remove": round(to_remove, 1),
                        "reached": round(reached, 1)},
        "unreached_pct": unreached_pct,
        "holes": {"drilled": len(drilled), "found": len(holes), "tapped": len(tapped)},
        "assumptions": assumptions,
        "warnings": warnings,
        "not_generated": not_generated,
    }



# ------------------------------------------------------------------------------------------------------------- side and indexed work

SIDE_CELL_MIN_MM = 3.0         # the side map's finest cell
SIDE_CELL_MAX_MM = 10.0        # and its coarsest
SIDE_CELLS = 250_000           # the cells the part's box is cut into (the cell size follows it, held to the two limits above)
HELIX_RAMP_DEG = 2.0           # a roughing helix's ramp angle (a cutter entering a bore from solid at full width)


def _dexel(tris: np.ndarray, ax: int, ga: np.ndarray, gb: np.ndarray) -> Tuple[np.ndarray, np.ndarray, Dict[Tuple[int, int], List[Tuple[float, float]]]]:
    """
    Rays along frame axis `ax` through a grid (ga x gb over the other two axes, in order): where each ray is inside the part (its
    intervals), the ray's lowest and highest part point (+inf / -inf where it misses the part). The tri-dexel model of CAM stock.
    """
    a, b = [k for k in range(3) if k != ax]
    P, Z = tris[:, :, [a, b]], tris[:, :, ax]
    lo_i = np.full((len(ga), len(gb)), np.inf)
    hi_i = np.full((len(ga), len(gb)), -np.inf)
    if len(ga) == 0 or len(gb) == 0:
        return lo_i, hi_i, {}
    sa, sb = (ga[1] - ga[0]) if len(ga) > 1 else 1.0, (gb[1] - gb[0]) if len(gb) > 1 else 1.0
    tmin, tmax = P.min(1), P.max(1)
    ia0 = np.maximum(np.ceil((tmin[:, 0] - ga[0]) / sa), 0).astype(int)
    ia1 = np.minimum(np.floor((tmax[:, 0] - ga[0]) / sa), len(ga) - 1).astype(int)
    ib0 = np.maximum(np.ceil((tmin[:, 1] - gb[0]) / sb), 0).astype(int)
    ib1 = np.minimum(np.floor((tmax[:, 1] - gb[0]) / sb), len(gb) - 1).astype(int)
    hits: Dict[Tuple[int, int], List[float]] = {}
    for t in np.nonzero((ia1 >= ia0) & (ib1 >= ib0))[0]:
        (x0, y0), (x1, y1), (x2, y2) = P[t]
        den = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
        if abs(den) < 1e-12:
            continue
        for i in range(ia0[t], ia1[t] + 1):
            px = ga[i]
            for j in range(ib0[t], ib1[t] + 1):
                py = gb[j]
                l0 = ((y1 - y2) * (px - x2) + (x2 - x1) * (py - y2)) / den
                l1 = ((y2 - y0) * (px - x2) + (x0 - x2) * (py - y2)) / den
                if l0 >= 0 and l1 >= 0 and l0 + l1 <= 1:
                    hits.setdefault((i, j), []).append(l0 * Z[t, 0] + l1 * Z[t, 1] + (1 - l0 - l1) * Z[t, 2])
    runs: Dict[Tuple[int, int], List[Tuple[float, float]]] = {}
    for k, zs in hits.items():
        zz: List[float] = []
        for z in sorted(zs):
            if not zz or z - zz[-1] > 1e-6:
                zz.append(z)
        pairs = [(zz[n], zz[n + 1]) for n in range(0, len(zz) - 1, 2)]
        if pairs:
            runs[k] = pairs
            lo_i[k], hi_i[k] = pairs[0][0], pairs[-1][1]
    return lo_i, hi_i, runs


def _side_cells(tris: np.ndarray, x0: float, x1: float, y0: float, y1: float, height: float) -> Tuple[float, np.ndarray, Dict[str, np.ndarray]]:
    """
    The material around the part (inside its box, top frame) that neither the top nor the bottom setup sees, and the sides that see
    it: the cell size, the cells' centres (n, 3), and for each side (+X, -X, +Y, -Y) which of them a tool reaches straight from it.
    Rays (no cutter width): the cutters' own reach and fit are the side setups' to check.
    """
    g = float(np.clip(((x1 - x0) * (y1 - y0) * height / SIDE_CELLS) ** (1.0 / 3.0), SIDE_CELL_MIN_MM, SIDE_CELL_MAX_MM))
    gx = np.arange(x0 + g / 2.0 + 0.0137, x1, g)
    gy = np.arange(y0 + g / 2.0 + 0.0213, y1, g)
    gz = np.arange(-height + g / 2.0 + 0.0171, 0.0, g)
    z_lo, z_hi, z_runs = _dexel(tris, 2, gx, gy)
    x_lo, x_hi, _ = _dexel(tris, 0, gy, gz)
    y_lo, y_hi, _ = _dexel(tris, 1, gx, gz)
    X, Y, Z = np.meshgrid(gx, gy, gz, indexing="ij")
    inside = np.zeros(X.shape, dtype=bool)
    for (i, j), pairs in z_runs.items():
        for a, b in pairs:
            inside[i, j, (gz >= a) & (gz <= b)] = True
    seen_z = (Z > z_hi[:, :, None]) | (Z < z_lo[:, :, None])
    hidden = ~inside & ~seen_z
    sides = {"+X": X > x_hi[None, :, :], "-X": X < x_lo[None, :, :], "+Y": Y > y_hi[:, None, :], "-Y": Y < y_lo[:, None, :]}
    centres = np.stack([X[hidden], Y[hidden], Z[hidden]], axis=1)
    return g, centres, {k: v[hidden] for k, v in sides.items()}


def _helix(op: Op, c: np.ndarray, radius: float, z_from: float, z_to: float, pitch: float, feed: float, safe: float,
           start_feed: float) -> None:
    """A helix of `radius` about c from z_from down (or up) to z_to at `pitch` a turn, a full circle at the end, out at the centre."""
    sign = -1.0 if z_to < z_from else 1.0
    op.moves.append(("rapid", c[0] + radius, c[1], safe))
    op.moves.append(("rapid", c[0] + radius, c[1], z_from))
    span = abs(z_to - z_from)
    if radius < 0.05:
        op.moves.append(("feed", c[0], c[1], z_to, start_feed))
    else:
        turns = max(1.0, span / max(pitch, 0.01))
        steps = int(math.ceil(turns * 24))
        for k in range(1, steps + 1):
            t = 2.0 * math.pi * turns * k / steps
            op.moves.append(("feed", c[0] + radius * math.cos(t), c[1] + radius * math.sin(t), z_from + sign * span * k / steps, feed))
        for k in range(1, 25):
            t = 2.0 * math.pi * k / 24
            op.moves.append(("feed", c[0] + radius * math.cos(t), c[1] + radius * math.sin(t), z_to, feed))
        op.moves.append(("feed", c[0], c[1], z_to, feed))
    op.moves.append(("rapid", c[0], c[1], safe))


# ----------------------------------------------------------------------------------------------------------- 3D surface finishing

SURFACE_RA_UM = 3.2            # the finish a 3D surface is machined to when the drawing states none (N8, ISO 1302's usual machined)
SCALLOP_PER_RA = 4.0           # a ball nose's cusp height is about 4 x the Ra it leaves (Rt ~ 4 Ra for a cusp profile)
BALL_NOSES = (20.0, 16.0, 12.0, 10.0, 8.0, 6.0, 4.0, 3.0)
LONG_REACH_BALLS = (25.0, 32.0, 40.0, 50.0)   # indexable ball noses on extensions, for surfaces deeper than a D20 reaches
EDGE_RADIUS_MAX_MM = 6.35      # a fillet up to this radius is a corner-radius cutter's or an edge's work (fix 7), not a surface's
EDGE_WIDTH_MAX_MM = 6.35       # a chamfer or countersink up to this wide (across its face) is an edge tool's pass, not a surface's
EDGE_LEG_MM = 3.0              # what an edge tool takes in one pass; a wider chamfer is passed again
CHAMFER_MILLS = (6.0, 10.0, 12.0, 16.0, 20.0, 25.0)   # 90 degree chamfer mills / spot-chamfer tools, by their body diameter
SPOT_CSINK_MAX_MM = 10.0       # a hole's countersink up to the spot drill's diameter is made by the spot drill going deeper
CHORD_MM = 0.01                # how far a straight segment of a 3D pass may stray from the surface


def ball_stepover(diameter: float, ra_um: float = SURFACE_RA_UM) -> float:
    """A ball nose's stepover for the Ra asked: its cusp height h = SCALLOP_PER_RA x Ra, s = 2 sqrt(2 R h - h^2)."""
    r, h = diameter / 2.0, SCALLOP_PER_RA * ra_um / 1000.0
    return 2.0 * math.sqrt(max(2.0 * r * h - h * h, 1e-12))


def surface_faces(shape: Any, z_axis: np.ndarray, outside: Optional["_Outside"] = None) -> List[Tuple[Any, str, float]]:
    """
    The faces a 3D finishing pass makes, with their kind and their tightest radius of curvature (inf for a plane): every face that is
    neither a plane square to the setup's Z (a floor or a wall: the Z-level passes) nor a full-turn cylinder (a hole or a boss, drilled,
    bored or contoured), a cone that is a drill's point, or an edge's work (edge_kind: a chamfer, a countersink, a round or fillet up to
    EDGE_RADIUS_MAX_MM).
    """
    outside = outside or _Outside(shape)
    neighbours = _Neighbours(shape)
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.GeomAbs import GeomAbs_Cone, GeomAbs_Cylinder, GeomAbs_Plane, GeomAbs_Torus  # type: ignore
    from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore
    out: List[Tuple[Any, str, float]] = []
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    while exp.More():
        face = topods.Face(exp.Current())
        exp.Next()
        surf = BRepAdaptor_Surface(face, True)
        t = surf.GetType()
        if t == GeomAbs_Plane:
            d = surf.Plane().Axis().Direction()
            nz = abs(float(np.dot([d.X(), d.Y(), d.Z()], z_axis)))
            if nz < 0.05 or nz > 0.995 or edge_kind(face, outside) is not None:
                continue                    # a floor or a wall; a chamfer (an edge's work)
            out.append((face, "plane", math.inf))
        elif t == GeomAbs_Cylinder:
            u0, u1, _, _ = _uv_bounds(face)
            d = surf.Cylinder().Axis().Direction()
            if u1 - u0 > 2.0 * math.pi - 1e-3 or abs(float(np.dot([d.X(), d.Y(), d.Z()], z_axis))) > 0.995:
                continue                    # a hole or a boss; or a wall along Z
            r = surf.Cylinder().Radius()
            if r <= EDGE_RADIUS_MAX_MM:
                continue
            out.append((face, "cylinder", r))
        elif t == GeomAbs_Cone:
            c = surf.Cone()
            semi = abs(math.degrees(c.SemiAngle()))
            d = c.Axis().Direction()
            along = abs(float(np.dot([d.X(), d.Y(), d.Z()], z_axis)))
            if (along > 0.995 and semi < 0.5) or _drill_point(face, neighbours) or edge_kind(face, outside, None, neighbours) is not None:
                continue                    # a wall; a drill's point or step; a chamfer or countersink (an edge's work)
            out.append((face, "cone", math.inf))
        elif t == GeomAbs_Torus:
            r = surf.Torus().MinorRadius()
            if r <= EDGE_RADIUS_MAX_MM:
                continue
            out.append((face, "torus", r))
        else:
            out.append((face, "free-form", 0.0))
    return out


DRILL_POINT_HALF_ANGLE_DEG = (55.0, 70.5)   # 118 (HSS) to 140 degree (carbide) points, as shared.machining_geometry reads them


class _Neighbours:
    """The faces sharing an edge with a face (the shape's edge-to-face map, built once)."""

    def __init__(self, shape: Any):
        from OCC.Core.TopAbs import TopAbs_EDGE, TopAbs_FACE  # type: ignore
        from OCC.Core.TopExp import topexp  # type: ignore
        from OCC.Core.TopTools import TopTools_IndexedDataMapOfShapeListOfShape  # type: ignore
        self._map = TopTools_IndexedDataMapOfShapeListOfShape()
        topexp.MapShapesAndAncestors(shape, TopAbs_EDGE, TopAbs_FACE, self._map)

    def __call__(self, face: Any) -> List[Any]:
        from OCC.Core.TopAbs import TopAbs_EDGE  # type: ignore
        from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
        from OCC.Core.TopoDS import topods  # type: ignore
        from OCC.Core.TopTools import TopTools_ListIteratorOfListOfShape  # type: ignore
        out: List[Any] = []
        exp = TopExp_Explorer(face, TopAbs_EDGE)
        while exp.More():
            i = self._map.FindIndex(exp.Current())
            exp.Next()
            if i:
                it = TopTools_ListIteratorOfListOfShape(self._map.FindFromIndex(i))
                while it.More():
                    if not it.Value().IsSame(face):
                        out.append(topods.Face(it.Value()))
                    it.Next()
        return out


def _drill_point(face: Any, neighbours: Optional["_Neighbours"] = None) -> bool:
    """
    A cone a drill's point leaves (shared.machining_geometry.drill_point_hole reads the same): 110 to 141 degrees included, closed at
    its tip (a blind hole's bottom) or with its wide end on a hole's wall of that radius (a blind hole's truncated point, or the step a
    bigger drill leaves going into a smaller hole). A countersink meets its hole at its narrow end. Without `neighbours` an open cone of
    that angle is taken as a drill's.
    """
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.GeomAbs import GeomAbs_Cylinder  # type: ignore
    c = BRepAdaptor_Surface(face, True).Cone()
    lo, hi = DRILL_POINT_HALF_ANGLE_DEG
    if not lo <= abs(math.degrees(c.SemiAngle())) <= hi:
        return False
    _u0, _u1, v0, v1 = _uv_bounds(face)
    k = math.sin(c.SemiAngle())
    r_narrow, r_wide = sorted((abs(c.RefRadius() + v0 * k), abs(c.RefRadius() + v1 * k)))
    if r_narrow < 0.05 or neighbours is None:
        return True
    for f in neighbours(face):
        s = BRepAdaptor_Surface(f, True)
        if s.GetType() == GeomAbs_Cylinder and abs(s.Cylinder().Radius() - r_wide) <= 0.02 + 0.005 * r_wide:
            return True
    return False


def _strip_width(face: Any) -> float:
    """A face's width across, taking it as a strip: from its area A and perimeter P (A = L w, P = 2 (L + w))."""
    from OCC.Core.BRepGProp import brepgprop  # type: ignore
    from OCC.Core.GProp import GProp_GProps  # type: ignore
    a, p = GProp_GProps(), GProp_GProps()
    brepgprop.SurfaceProperties(face, a)
    brepgprop.LinearProperties(face, p)
    area, per = a.Mass(), p.Mass()
    return max(0.0, (per - math.sqrt(max(per * per - 16.0 * area, 0.0))) / 4.0)


def edge_kind(face: Any, outside: "_Outside", axes: Optional[np.ndarray] = None,
              neighbours: Optional["_Neighbours"] = None) -> Optional[Tuple[str, float]]:
    """
    Whether a face is an edge's work, and how wide it is across: ("chamfer", w) a 45 degree or other bevel up to EDGE_WIDTH_MAX_MM across
    (a plane at a slant, or a cone that is not a drill's point: a hole's countersink or a round edge's chamfer); ("round", r) a convex
    fillet up to EDGE_RADIUS_MAX_MM on an outside edge (a corner rounding cutter's); ("fillet", r) a concave one up to that radius in an
    inside edge (the finishing end mill's corner radius makes it with the floor and the wall: no pass of its own). None otherwise.
    Given the setup's `axes` (rows x, y, z), a plane square to one of them (a narrow floor or wall) and a fillet along z (a wall's corner,
    the Z-level contour's) are no edge.
    """
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.GeomAbs import GeomAbs_Cone, GeomAbs_Cylinder, GeomAbs_Plane, GeomAbs_Torus  # type: ignore
    surf = BRepAdaptor_Surface(face, True)
    t = surf.GetType()
    u0, u1, v0, v1 = _uv_bounds(face)
    if not all(math.isfinite(v) for v in (u0, u1, v0, v1)):
        return None
    if t == GeomAbs_Plane:
        if axes is not None:
            d = surf.Plane().Axis().Direction()
            dots = np.abs(axes @ np.array([d.X(), d.Y(), d.Z()]))
            if dots.max() > 0.995 or dots[2] < 0.05:
                return None
        w = _strip_width(face)
        return ("chamfer", w) if 0.0 < w <= EDGE_WIDTH_MAX_MM else None
    if t == GeomAbs_Cone:
        if _drill_point(face, neighbours):
            return None
        w = abs(v1 - v0)                    # the cone's generator runs along v: its slant length
        return ("chamfer", w) if w <= EDGE_WIDTH_MAX_MM else None
    if t == GeomAbs_Cylinder:
        cyl = surf.Cylinder()
        r = cyl.Radius()
        if r > EDGE_RADIUS_MAX_MM or u1 - u0 > 2.0 * math.pi - 1e-3:
            return None
        if axes is not None:
            d = cyl.Axis().Direction()
            if abs(float(np.dot(axes[2], [d.X(), d.Y(), d.Z()]))) > 0.995:
                return None
        p = surf.Value((u0 + u1) / 2.0, (v0 + v1) / 2.0)
        a, o = cyl.Axis().Direction(), cyl.Location()
        ax, org, pt = np.array([a.X(), a.Y(), a.Z()]), np.array([o.X(), o.Y(), o.Z()]), np.array([p.X(), p.Y(), p.Z()])
        centre = org + ax * float(np.dot(pt - org, ax))
    elif t == GeomAbs_Torus:
        tor = surf.Torus()
        r = tor.MinorRadius()
        if r > EDGE_RADIUS_MAX_MM:
            return None
        p = surf.Value((u0 + u1) / 2.0, (v0 + v1) / 2.0)
        a, o = tor.Axis().Direction(), tor.Location()
        ax, org, pt = np.array([a.X(), a.Y(), a.Z()]), np.array([o.X(), o.Y(), o.Z()]), np.array([p.X(), p.Y(), p.Z()])
        radial = (pt - org) - ax * float(np.dot(pt - org, ax))
        ln = float(np.linalg.norm(radial))
        if ln < 1e-9:
            return None
        centre = org + radial / ln * tor.MajorRadius()
    else:
        return None
    # The fillet's centre of curvature: in the material on an outside edge (a round), in the air in an inside one (a fillet).
    return ("fillet", r) if outside(centre) else ("round", r)


def edge_faces(shape: Any, outside: Optional["_Outside"] = None, axes: Optional[np.ndarray] = None) -> List[Tuple[Any, str, float]]:
    """Every face that is an edge's work (edge_kind), with its kind and width (a round's or a fillet's radius)."""
    from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore
    outside = outside or _Outside(shape)
    neighbours = _Neighbours(shape)
    out: List[Tuple[Any, str, float]] = []
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    while exp.More():
        face = topods.Face(exp.Current())
        exp.Next()
        k = edge_kind(face, outside, axes, neighbours)
        if k is not None:
            out.append((face, k[0], k[1]))
    return out


def _mean_normal(grid: Dict[str, Any]) -> np.ndarray:
    n = grid["nor"][grid["ok"]]
    if not len(n):
        return np.zeros(3)
    m = n.mean(axis=0)
    ln = float(np.linalg.norm(m))
    return m / ln if ln > 1e-9 else np.zeros(3)


def _face_grid(face: Any, step: float, max_points: int = 400_000) -> Optional[Dict[str, Any]]:
    """
    The face sampled once for its raster passes: lines along its longer parameter direction `step` apart on the surface, a point every
    2 mm along them (fewer on a large face, at most `max_points`): each point's position, outward normal and whether it is on the face
    (inside its trims). The passes of every ball, layer and depth band are read off it (_grid_passes).
    """
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.BRepTopAdaptor import BRepTopAdaptor_FClass2d  # type: ignore
    from OCC.Core.gp import gp_Pnt, gp_Pnt2d, gp_Vec  # type: ignore
    from OCC.Core.TopAbs import TopAbs_OUT, TopAbs_REVERSED  # type: ignore
    surf = BRepAdaptor_Surface(face, True)
    u0, u1, v0, v1 = _uv_bounds(face)
    if not all(math.isfinite(v) for v in (u0, u1, v0, v1)) or u1 - u0 < 1e-9 or v1 - v0 < 1e-9:
        return None
    cls = BRepTopAdaptor_FClass2d(face, 1e-6)
    sign = -1.0 if face.Orientation() == TopAbs_REVERSED else 1.0
    P, Du, Dv = gp_Pnt(), gp_Vec(), gp_Vec()
    su, sv = [], []
    for a in np.linspace(0.1, 0.9, 5):
        for b in np.linspace(0.1, 0.9, 5):
            surf.D1(u0 + a * (u1 - u0), v0 + b * (v1 - v0), P, Du, Dv)
            su.append(Du.Magnitude())
            sv.append(Dv.Magnitude())
    len_u, len_v = float(np.mean(su)) * (u1 - u0), float(np.mean(sv)) * (v1 - v0)
    along_u = len_u >= len_v
    across, along = (len_v, len_u) if along_u else (len_u, len_v)
    n_pass = max(1, int(math.ceil(across / step)))
    n_pt = int(min(max(2, math.ceil(along / 2.0)), max(2, max_points // n_pass)))
    pos = np.zeros((n_pass, n_pt, 3))
    nor = np.zeros((n_pass, n_pt, 3))
    ok = np.zeros((n_pass, n_pt), dtype=bool)
    for i in range(n_pass):
        b = (i + 0.5) / n_pass
        for j, a in enumerate(np.linspace(0.0, 1.0, n_pt)):
            u = u0 + (a if along_u else b) * (u1 - u0)
            v = v0 + (b if along_u else a) * (v1 - v0)
            if cls.Perform(gp_Pnt2d(u, v)) == TopAbs_OUT:
                continue
            surf.D1(u, v, P, Du, Dv)
            n = np.cross([Du.X(), Du.Y(), Du.Z()], [Dv.X(), Dv.Y(), Dv.Z()])
            ln = float(np.linalg.norm(n))
            if ln < 1e-12:
                continue
            pos[i, j] = (P.X(), P.Y(), P.Z())
            nor[i, j] = sign * n / ln
            ok[i, j] = True
    return {"pos": pos, "nor": nor, "ok": ok, "step": across / n_pass}


def _grid_passes(grid: Dict[str, Any], axis: np.ndarray, to_local, step: float, ball_r: float, offset: float = 0.0,
                 band: Optional[Tuple[float, float, Any]] = None) -> Tuple[List[np.ndarray], float]:
    """
    The raster passes of a sampled face (_face_grid) `step` apart (every k-th line), zig-zag: each a polyline of the tool's tip
    (setup-local), the ball's centre `ball_r` + `offset` off the surface along its normal (`ball_r` 0: a flat end mill's bottom on it,
    `offset` a semi-finishing layer's stock). A pass breaks where it leaves the face, where the surface turns away from the tool (an
    undercut, the other setup's) and, given a `band` (from, to, depth function of setup-local points), outside that depth. Returns the
    passes and the area they cover (mm2).
    """
    stride = max(1, int(math.floor(step / max(grid["step"], 1e-9) + 1e-9)))     # never wider than asked
    pitch = stride * grid["step"]
    passes: List[np.ndarray] = []
    for k, i in enumerate(range(0, grid["pos"].shape[0], stride)):
        nor = grid["nor"][i]
        valid = grid["ok"][i] & (nor @ axis >= 0.05)
        tips = to_local(grid["pos"][i] + (ball_r + offset) * nor - ball_r * axis)
        if band is not None:
            d = band[2](tips)
            valid &= (d > band[0]) & (d <= band[1])
        if k % 2:
            tips, valid = tips[::-1], valid[::-1]
        start = None
        for j in range(len(valid) + 1):
            if j < len(valid) and valid[j]:
                start = j if start is None else start
            elif start is not None:
                if j - start >= 2:
                    passes.append(_thin(tips[start:j]))
                start = None
    covered = sum(float(np.linalg.norm(np.diff(p, axis=0), axis=1).sum()) for p in passes) * pitch
    return passes, covered


def _face_facing(face: Any, axis: np.ndarray) -> Tuple[float, float, float]:
    """How the face looks at a setup: the mean of its normals' share along the setup's tool axis (1 flat to it, 0 a wall, < 0 turned
    away), the least share, and its tightest radius of curvature (inf where it is flat), from a 7 x 7 sample of the face's parameters."""
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.BRepLProp import BRepLProp_SLProps  # type: ignore
    from OCC.Core.TopAbs import TopAbs_REVERSED  # type: ignore
    surf = BRepAdaptor_Surface(face, True)
    u0, u1, v0, v1 = _uv_bounds(face)
    if not all(math.isfinite(v) for v in (u0, u1, v0, v1)):
        return 0.0, 0.0, math.inf
    sign = -1.0 if face.Orientation() == TopAbs_REVERSED else 1.0
    shares, k_max = [], 0.0
    for a in np.linspace(0.05, 0.95, 7):
        for b in np.linspace(0.05, 0.95, 7):
            props = BRepLProp_SLProps(surf, u0 + a * (u1 - u0), v0 + b * (v1 - v0), 2, 1e-6)
            if props.IsNormalDefined():
                n = props.Normal()
                shares.append(sign * float(np.dot([n.X(), n.Y(), n.Z()], axis)))
            if props.IsCurvatureDefined():
                k_max = max(k_max, abs(props.MaxCurvature()), abs(props.MinCurvature()))
    if not shares:
        return 0.0, 0.0, math.inf
    return float(np.mean(shares)), float(np.min(shares)), (1.0 / k_max if k_max > 1e-9 else math.inf)


def _face_box_local(face: Any, frame: Frame) -> Tuple[float, float]:
    """The face's lowest and highest z in a frame (from its bounding box's corners)."""
    from OCC.Core.Bnd import Bnd_Box  # type: ignore
    from OCC.Core.BRepBndLib import brepbndlib  # type: ignore
    box = Bnd_Box()
    brepbndlib.Add(face, box)
    x0, y0, z0, x1, y1, z1 = box.Get()
    zs = frame.to_local(np.array([[a, b, c] for a in (x0, x1) for b in (y0, y1) for c in (z0, z1)]))[:, 2]
    return float(zs.min()), float(zs.max())


def _thin(p: np.ndarray, tol: float = CHORD_MM) -> np.ndarray:
    """A pass with the points that lie on the straight line between their neighbours (within tol) dropped."""
    if len(p) <= 2:
        return p
    keep = [0]
    for i in range(1, len(p) - 1):
        a, b, c = p[keep[-1]], p[i], p[i + 1]
        ab = c - a
        ln = float(np.linalg.norm(ab))
        if ln < 1e-9 or float(np.linalg.norm(np.cross(b - a, ab))) / ln > tol:
            keep.append(i)
    keep.append(len(p) - 1)
    return p[keep]


def _raster_moves(op: Op, passes: List[np.ndarray], safe: float, feed: Any, plunge: float, link: float) -> None:
    """Each pass fed along (`feed` a rate, or a rate for each point); to the next a short feed when it starts within `link` of where the
    last ended, else out over the safe plane."""
    rate = feed if callable(feed) else (lambda _q: feed)
    last: Optional[np.ndarray] = None
    for p in passes:
        a = p[0]
        if last is not None and float(np.linalg.norm(a - last)) <= link:
            op.moves.append(("feed", a[0], a[1], a[2], rate(a)))
        else:
            if last is not None:
                op.moves.append(("rapid", last[0], last[1], safe))
            op.moves.append(("rapid", a[0], a[1], safe))
            op.moves.append(("rapid", a[0], a[1], a[2] + (1.0 if safe > a[2] else -1.0)))
            op.moves.append(("feed", a[0], a[1], a[2], plunge))
        for q in p[1:]:
            op.moves.append(("feed", q[0], q[1], q[2], rate(q)))
        last = p[-1]
    if last is not None:
        op.moves.append(("rapid", last[0], last[1], safe))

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
            if t.drill:
                # Read from the model: its holes of that very size (a thread insert's drill is wider than the thread's major diameter).
                if abs(h.diameter - t.drill) <= 0.2:
                    pairs.append((abs(h.diameter - t.drill), ti, hi))
            elif t.tap_drill - 0.3 <= h.diameter <= t.nominal + 0.2:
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


def _stepped(height: float, ap: float, d: Optional[float]) -> List[float]:
    """Depths of cut from a setup's face down to `height`: `ap` each, the cutter's reach share of it when deep (reach), every `ap` past it."""
    out, depth = [], 0.0
    while depth < height - 1e-6:
        r = reach(depth + ap, d) if d else None
        depth = min(height, depth + ap * (r[1] if r else 1.0))
        out.append(round(depth, 3))
    return out


def _levels(tris: np.ndarray, height: float, ap: float, d: Optional[float] = None) -> List[float]:
    """
    Roughing levels from the top down: every depth of cut (smaller where the cutter reaches deep), each flat floor's own height and the
    part's bottom. Only a stepped level gives way to a floor near it (within 0.3 x ap): every floor and the bottom are always cut at
    their own height (a floor near the bottom took the bottom's level away, and the openings through the part were never cut below it).
    """
    keep = {round(f, 3) for f in _floors(tris, height)} | {round(-height, 3)}
    stepped = {-v for v in _stepped(height, ap, d)}
    return sorted({z for z in stepped if all(abs(z - f) > 0.3 * ap for f in keep)} | keep, reverse=True)


def _step_chain(depths: List[float], ap: float, d: Optional[float], cuts: Callable[[float], bool]) -> set:
    """The step-down levels of a Z-level roughing, as depths from the setup's face: from each step the deepest level within one depth of
    cut (the cutter's reach share of it when deep, as _stepped) that has stock to cut, else the next that has. These clear all that is
    open at their depth; the other levels (floors, ceilings) only what stands over them down to the next step (step-up roughing)."""
    ds = sorted(x for x in set(depths) if cuts(x))
    steps, p = set(), 0.0
    while True:
        nxt = [x for x in ds if x > p + 1e-9]
        if not nxt:
            return steps
        r = reach(p + ap, d) if d else None
        within = [x for x in nxt if x - p <= ap * (r[1] if r else 1.0) + 1e-6]
        p = max(within) if within else nxt[0]
        steps.add(p)


def _levels_from_below(tris: np.ndarray, height: float, ap: float, d: Optional[float] = None) -> List[float]:
    """Levels for the bottom setup, from the bottom face up: every depth of cut (smaller deep in) and each flat face facing down (a
    ceiling), every ceiling kept at its own height (only a stepped level gives way to one near it)."""
    keep = {round(c, 3) for c in _ceilings(tris, height)}
    stepped = {round(-height + v, 3) for v in _stepped(height, ap, d) if v < height - 1e-6}
    return sorted({z for z in stepped if all(abs(z - c) > 0.3 * ap for c in keep)} | keep)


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


def _fit_stock(part_dims: Sequence[float], stock_mm: Sequence[float]) -> Optional[Tuple[float, float, float]]:
    """
    The bought piece's sizes along the part's X, Y and Z (the setup frame): of the orders of its sizes that hold the part, the one whose
    allowances are the most even. None when no order holds it (or the sizes are not three positive numbers).
    """
    import itertools
    sizes = [float(v) for v in stock_mm][:3]
    if len(sizes) != 3 or min(sizes) <= 0:
        return None
    best: Optional[Tuple[float, Tuple[float, float, float]]] = None
    for order in itertools.permutations(sizes):
        slack = [order[k] - part_dims[k] for k in range(3)]
        if min(slack) < -0.05:
            continue
        spread = sum(v * v for v in slack)
        if best is None or spread < best[0] - 1e-9:
            best = (spread, (max(order[0], part_dims[0]), max(order[1], part_dims[1]), max(order[2], part_dims[2])))
    return best[1] if best else None


def _stock_face(planner: "Planner", d_rough: float, sx: float, sy: float, z: float, allowance: float, safe: float, up: float) -> List[Op]:
    """
    A thick stock's face down to the facing allowance: zig-zag levels across the whole stock with the roughing end mill at its own depth
    of cut and stepover (the face mill then takes the last STOCK_TOP_MM). None when the allowance is the facing allowance or less.
    """
    excess = allowance - STOCK_TOP_MM
    if excess <= 0.05:
        return []
    tool = planner.tool("end", d_rough)
    passes = max(1, math.ceil(excess / max(tool.ap, 0.1) - 1e-9))
    op = Op(tool, "ROUGH THE STOCK'S FACE")
    for k in range(1, passes + 1):
        level = z + up * (allowance - excess * k / passes)
        face = _facing(tool, sx, sy, level, excess / passes, safe, up, step=tool.ae or 0.5 * d_rough)
        op.moves.extend(face.moves)
    return [op]


def _facing(tool: Tool, sx: float, sy: float, z: float, stock: float, safe: float, up: float, step: Optional[float] = None) -> Op:
    """Zig-zag across the stock in X, a 70% stepover in Y (or `step`), in one pass (the facing allowance is under the face mill's depth)."""
    op = Op(tool, "FACE")
    r = tool.diameter / 2.0
    step = step or 0.7 * tool.diameter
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
