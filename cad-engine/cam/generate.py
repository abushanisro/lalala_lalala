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
               bottom setup clears whatever the top's cuts left (not only what the top "could not reach": a band between the two was
               cut by neither, 2026-12-10).
  reach        a cutter's reach is its stick-out below where its holder (a shrink-fit chuck, _Holder) clears the part, not its depth
               below the setup's face: deep inside a wide bore a standard cutter cuts at its full data, while along a deep wall or in a
               narrow pocket it must stick out long and slows down by REACH_STEPS, or a long-reach cutter takes it. Past the holder's
               length the spindle's nose must clear the part too.
  left uncut   what the programs leave is measured on a voxel stock model (_StockModel) that every planned cut clears, not summed
               from per-setup estimates.
  cutters      the roughing end mill is the one that roughs the part soonest (its pockets decide: what a big cutter cannot enter is
               rest-roughed at a smaller cutter's rate); the finishing cutter is half of it; a corner cutter that fits the tightest
               inside corner then cleans only what the finishing cutter leaves in the corners.
  rest         rest roughing steps down the end mills from the finishing cutter, each where it fits across what is left (a slot
               narrower than the finishing cutter); what none fits or reaches from the top is the bottom setup's to try.
  sides        a side setup (+-X, +-Y) roughs what neither the top nor the bottom sees or reaches (the stock model says), each side
               taking only what it cuts; what is still left is tried from horizontal setups turned between them (TURN_STEP_DEG).
  finishing    walls: the shadow's contour at the tool radius, every finishing step down; floors: offsets over every flat face
               facing the tool, at its exact height.
  holes        cylindrical holes (concave cylinders, found on the B-rep) along a setup's axis and no wider than the roughing cutter:
               spot drilled, then drilled (G81) or peck drilled (G83, deeper than 3 x D), from their open end.
  threads      a model carries no thread, so the drawing's thread callouts say which holes are tapped: each is matched to holes at
               its tap drill or major diameter, drilled at the tap drill and rigid tapped (G84), along the axis or in an indexed setup.
  3D surfaces  semi-finished and ball-nose finished from every setup that faces them, a side, a 5-axis tilt (3+2) or a setup square to
               them, each taking what its holder lets it reach. Fillets and chamfers (also when written as B-splines) are edges, cut
               by edge tools.
  undercuts    a groove whose walls lean in over its floor (a dovetail seal groove) is cut by a dovetail mill along each wall's
               foot, in at a hole on the groove where its mouth is narrower than the head (machining/undercut_groove.py reads it,
               cam/undercut_groove.py chooses the cutter and its passes from the reference's dovetail tables).

What it does not do, and says so (not_generated): simultaneous 5-axis, thread milling, turning; whatever no setup, side or tilt reaches
(the share of the material to remove left on the stock model, the surfaces, edges and corners none of the tools reach).

Cutting data are tool makers' metric tables by material group (CUTTING, sources there), listed in `assumptions`; the machine's
spindle and feed limits clamp them.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, Iterable, Iterator, List, Optional, Sequence, Tuple

import numpy as np

from cam.cutting_data import ASSUMPTION, CALCULATED, MAKER, ball_row, chip_thinning, effective_ball_diameter, with_reference
from cam.setup_program import TOOL_AWAY
from cam.catalog import (CENTER_DRILLING, CHAMFER_MILLING, CONTOURING, CORNER_PICKING, DRILLING, FACING, FINISH_BORING,
                         FINISH_DOVETAIL_MILLING, GENERAL_MILL_FINISHING, PECKING, REAMING, ROUGH_BORING, ROUGH_MILLING, ROUNDING, TAPPING)
from cam.undercut_groove import CUT_EFFICIENCY, DOVETAIL_MILLS, cutter_paths, dovetail_cutter, feed_per_tooth, passes_a_side, tool_direction
from machining.undercut_groove import ModelFaces, find_undercut_grooves, floor_directions

VERSION = "cam-gen-23"  # 23: a ball nose runs at the tool maker's own ball nose table and turns at its speed on the diameter it
# cuts on, a finishing pass's feed is raised for its thin
# chip, two operations of the same tool have no return to the tool-change position between them, and each cutting figure states
# its source with the reference workbook's range beside it (cam/cutting_data.py)
# 22: each operation states which catalog operation it is and the faces of the model it cuts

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
#   dovetail     the reference data's Finish Dovetail Milling (memory/Machining/lookup/tblDovetailCuttingParameters): vc m/min and
#                the feed per tooth at its two neck diameters (cam/undercut_groove.py), of its rows wrought aluminium 30.12,
#                low-alloyed steel 2.1, austenitic stainless 5.21, a + b titanium 23.22 and grey cast iron 8.1.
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
        "face_vc": 440.0, "face_fz": 0.20, "tap_vc": 17.5, "dovetail_vc": 304.8, "dovetail_fz": (0.00432, 0.20955),
    },
    "steel": {
        "vc": 152.0, "fz": ((6, 0.041), (10, 0.056), (12, 0.079), (16, 0.094), (20, 0.109), (25, 0.12)), "ap": 1.0, "ae": 0.5, "flutes": 4,
        "drill_vc": 100.0, "drill_f": ((3, 0.09), (6, 0.19), (10, 0.23), (16, 0.29), (20, 0.35)),
        "face_vc": 190.0, "face_fz": 0.15, "tap_vc": 12.0, "dovetail_vc": 61.0, "dovetail_fz": (0.00127, 0.06579),
    },
    "stainless": {
        "vc": 91.0, "fz": ((6, 0.033), (10, 0.046), (12, 0.066), (16, 0.071), (20, 0.079), (25, 0.085)), "ap": 0.7, "ae": 0.4, "flutes": 4,
        "drill_vc": 55.0, "drill_f": ((3, 0.07), (6, 0.15), (10, 0.19), (16, 0.23), (20, 0.25)),
        "face_vc": 120.0, "face_fz": 0.12, "tap_vc": 5.0, "dovetail_vc": 61.0, "dovetail_fz": (0.00127, 0.06579),
    },
    "titanium": {
        "vc": 49.0, "fz": ((6, 0.031), (10, 0.047), (12, 0.059), (16, 0.075), (20, 0.087), (25, 0.11)), "ap": 0.5, "ae": 0.3, "flutes": 4,
        "drill_vc": 40.0, "drill_f": ((3, 0.05), (6, 0.09), (10, 0.12), (16, 0.14), (20, 0.16)),
        "face_vc": 50.0, "face_fz": 0.10, "tap_vc": 3.0, "dovetail_vc": 45.7, "dovetail_fz": (0.00051, 0.02057),
    },
    "cast_iron": {
        "vc": 113.0, "fz": ((6, 0.036), (10, 0.048), (12, 0.066), (16, 0.081), (20, 0.094), (25, 0.11)), "ap": 1.0, "ae": 0.5, "flutes": 4,
        "drill_vc": 110.0, "drill_f": ((3, 0.11), (6, 0.23), (10, 0.29), (16, 0.35), (20, 0.40)),
        "face_vc": 145.0, "face_fz": 0.20, "tap_vc": 15.0, "dovetail_vc": 61.0, "dovetail_fz": (0.00127, 0.06579),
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

# A cutter's reach: how far it sticks out of its holder, in diameters (_Holder: below where its holder clears the part, 2026-12-10;
# `reach` itself takes a stick-out, for a hole or bore its depth). A long tool deflects (as its length cubed), so its cutting data
# come down as it reaches deeper, and beyond REACH_MAX_XD no solid cutter of that size is held stiff enough to cut (user decision
# 2026-12-10, "graded"; published guides disagree on the steps: Industrial Monitor Direct's pocketing guide, Redline's long and extra long
# end mill notes, Haas HTPM's "reduce feed by about 50% when the length of cut is over 3xD"). Each step: up to that many diameters, the
# feed's share, the speed's share (a lower speed lowers the feed with it) and the depth of cut's share.
REACH_STEPS = ((3.0, 1.00, 1.00, 1.0), (4.0, 0.85, 1.00, 1.0), (6.0, 0.70, 1.00, 1.0), (8.0, 0.60, 1.00, 0.5), (10.0, 0.50, 0.75, 0.5))
REACH_MAX_XD = REACH_STEPS[-1][0]
# What no generated program cuts is estimated, not left uncosted (user decision 2026-12-11, "Estimate them"): milled by the cutter that fits
# it at REACH_STEPS' slowest row on an extended holder, or, where no cutter fits (an inside corner tighter than the smallest), burned by
# an EDM electrode at EDM_BURN_MM3_MIN.
#
# The cutters under the planned END_MILLS (user direction 2026-12-12, "all these data only": the reference data's own tools and rates):
# the reference's flat end mill is one series from 0.1 to 101.6 mm (memory/Machining/lookup/tblSystemToolDeclarations, "Virtual Flat
# End Mill, Carbide"), so a slot of 2 mm or a slit of 1 mm is an end mill's work, not an EDM's. SMALL_MILLS are the catalogue sizes of
# that series under D3. No program is planned with them: they are what an estimate takes for a space or a corner under D3, and only
# within REACH_MAX_XD of their own diameter of where a planned cutter stands (the reference's own deepest cut for a 0.1 mm cutter is
# 8 x D: tblMilling "Depth Max"). Their feed per tooth is the table's first row in proportion to the diameter (_by_diameter), which
# is what the reference's own 0.1 mm rows come to (tblMilling: 0.0006 to 0.0007 mm a tooth at 0.1 mm, 0.006 to 0.007 x D).
#
# The burn rate is the reference's own (memory/Plastic Modeling/lookup/cmToolMachiningRates, "EDM Electrode Burn": 68.28 mm3/min; the
# same figure in Sheet Plastic/Lookup/toolMachiningRates). Until 2026-12-12 it was an assumed 6 mm3/min, 1% of a published roughing
# figure. The electrode's own making is not included.
SMALL_MILLS = (2.0, 1.5, 1.0, 0.5)
EDM_BURN_MM3_MIN = 68.28
WIRE_SPAN_MM = 1.0e4           # a wire's line is looked along this far each way: further than any part reaches


def _tighter_than_any_cutter(corner_r: float) -> bool:
    """Whether an inside corner is tighter than the smallest end mill's own radius, which then leaves metal in it. One of that radius
    or wider is cut whole: the corner cutter falls back to the smallest end mill, which forms it."""
    return corner_r < END_MILLS[-1] / 2.0 - 1e-3


# Indexable end mills on extensions: only where no solid cutter reaches from either face (a deep cavity open on one side). Their cutting
# data are the solid cutters' at D25 (the table's widest), their depth of cut held to AP_MAX_MM.
LONG_REACH_MILLS = (32.0, 40.0, 50.0, 63.0)


def reach(depth: float, diameter: float) -> Optional[Tuple[float, float]]:
    """A cutter of `diameter` sticking out `depth` mm (its holder above that): (the share of its feed, of its depth of cut), None beyond
    reach."""
    xd = max(0.0, depth) / diameter
    for top, feed, speed, ap in REACH_STEPS:
        if xd <= top + 1e-9:
            return feed * speed, ap
    return None


def _by_diameter(table: Sequence[Tuple[float, float]], d: float) -> float:
    """A value of a table by cutter diameter, linear between its rows and held at its ends (a D3 end mill takes D6's feed x 3/6, a D0.5 one x 0.5/6)."""
    if d <= table[0][0]:
        return table[0][1] * max(d, 0.1) / table[0][0]      # down to the reference's smallest cutter (0.1 mm)
    for (d0, v0), (d1, v1) in zip(table, table[1:]):
        if d <= d1:
            return v0 + (v1 - v0) * (d - d0) / (d1 - d0)
    return table[-1][1]
STOCK_TOP_MM = 1.5          # facing allowance on the top and the bottom face
STOCK_SIDE_MM = 2.0         # on each side of the part's box
LEAVE_XY_MM = 0.3           # roughing stock-to-leave on walls
LEAVE_Z_MM = 0.2            # and on floors
BALL_DEPTH_MM = LEAVE_XY_MM # how deep a ball nose is taken to cut a 3D surface: the stock roughing leaves on it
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
    # The machining catalog's operation it is (cam/catalog.py), stated by the strategy that plans it: what the part's cost lists it
    # under. It has no default: an operation cannot be planned without saying what it is.
    operation: str
    # ("rapid"|"feed", x, y, z, feed[, spindle share]) in the setup's top-frame coordinates, or ("drill", x, y, z_entry, z_bottom, peck)
    moves: List[Tuple] = field(default_factory=list)
    # The model's faces it cuts, each by its place in the model (the order a face explorer visits them, from 0, as the part's analysis
    # numbers them): a hole's wall, a 3D surface, an edge, a groove's faces. Empty where the operation is of no one face (roughing the
    # stock away, finishing the walls and floors a level at a time).
    faces: set = field(default_factory=set)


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
    faces: Tuple[int, ...] = ()  # its wall's faces, each by its place in the model (as an operation's `faces`)

    @property
    def drill(self) -> float:
        """The drill it is made with: a tapped hole's tap drill (a model may draw it at the thread's major diameter), else its own size."""
        return self.thread.tap_drill if self.thread else self.diameter


# --------------------------------------------------------------------------------------------------------------------------- geometry

def _mesh(shape: Any, deflection: float) -> Tuple[np.ndarray, np.ndarray]:
    """The shape's triangles (n, 3, 3), in model coordinates, and for each the index of its face (the order a face explorer visits them)."""
    from OCC.Core.BRep import BRep_Tool  # type: ignore
    from OCC.Core.BRepMesh import BRepMesh_IncrementalMesh  # type: ignore
    from OCC.Core.TopAbs import TopAbs_FACE, TopAbs_REVERSED  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopLoc import TopLoc_Location  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore

    BRepMesh_IncrementalMesh(shape, deflection, False, 0.3, True).Perform()
    tris: List[np.ndarray] = []
    face_of: List[np.ndarray] = []
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    index = -1
    while exp.More():
        face = topods.Face(exp.Current())
        index += 1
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
                face_of.append(np.full(len(idx), index, dtype=int))
        exp.Next()
    if not tris:
        raise ValueError("the model has no surface to machine")
    return np.concatenate(tris), np.concatenate(face_of)


class _Outside:
    """Whether a point is out of the material: one classifier for the shape, asked many times (building one costs far more than asking)."""

    def __init__(self, shape: Any):
        from OCC.Core.Bnd import Bnd_Box  # type: ignore
        from OCC.Core.BRepBndLib import brepbndlib  # type: ignore
        from OCC.Core.BRepClass3d import BRepClass3d_SolidClassifier  # type: ignore
        self._classifier = BRepClass3d_SolidClassifier(shape)
        self._shape = shape
        self._lines: Any = None     # the part's surface as lines are intersected with it, built when a line is first asked about
        # One answer costs milliseconds on a part of many faces (17 ms on a housing of 1,900), and a plan asks about the same point
        # again from other setups (a quarter of a housing's questions). The answer is a fact of the point: it is kept. A point outside
        # the part's box is out of the material without asking; the box is the kernel's own, which is never smaller than the part.
        self._known: Dict[Tuple[float, float, float], bool] = {}
        box = Bnd_Box()
        brepbndlib.Add(shape, box)
        self._box = None if box.IsVoid() else box.Get()

    def __call__(self, p: Sequence[float]) -> bool:
        from OCC.Core.TopAbs import TopAbs_OUT  # type: ignore
        from OCC.Core.gp import gp_Pnt  # type: ignore
        key = (float(p[0]), float(p[1]), float(p[2]))
        known = self._known.get(key)
        if known is not None:
            return known
        if self._box is not None:
            x0, y0, z0, x1, y1, z1 = self._box
            if not (x0 - 1e-3 <= key[0] <= x1 + 1e-3 and y0 - 1e-3 <= key[1] <= y1 + 1e-3 and z0 - 1e-3 <= key[2] <= z1 + 1e-3):
                self._known[key] = True
                return True
        self._classifier.Perform(gp_Pnt(*key), 1e-6)
        out = self._classifier.State() == TopAbs_OUT
        self._known[key] = out
        return out

    def meets_surface(self, start: np.ndarray, end: np.ndarray) -> bool:
        """Whether the straight line from `start` to `end` meets the part's surface anywhere (true of a line too short to say)."""
        from OCC.Core.gp import gp_Dir, gp_Lin, gp_Pnt  # type: ignore
        along = np.asarray(end, dtype=float) - np.asarray(start, dtype=float)
        length = float(np.linalg.norm(along))
        if length < 1e-9:
            return True
        if self._lines is None:
            from OCC.Core.IntCurvesFace import IntCurvesFace_ShapeIntersector  # type: ignore
            self._lines = IntCurvesFace_ShapeIntersector()
            self._lines.Load(self._shape, 1e-6)
        line = gp_Lin(gp_Pnt(float(start[0]), float(start[1]), float(start[2])), gp_Dir(*(float(v) for v in along / length)))
        self._lines.Perform(line, 0.0, length)
        return self._lines.NbPnt() > 0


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
    # A line that meets the part's surface nowhere lies on one side of it from end to end: with both its ends out of the material every
    # sample between them is out too. One intersection of the line then answers for all of them (each sample is a ray cast of its own
    # through the whole part, and a drill's way out of a large part is 80 of them). A line that does meet the surface is sampled as ever.
    end = start + direction * length
    if n > 2 and outside(start) and outside(end) and not outside.meets_surface(start, end):
        return True
    return all(outside(start + direction * (length * k / n)) for k in range(n + 1))


def find_holes(shape: Any, directions: Sequence[np.ndarray], outside: Optional[_Outside] = None,
               box: Optional[Tuple[np.ndarray, np.ndarray]] = None, angled: Optional[List[Hole]] = None) -> Tuple[List[Hole], int, int]:
    """
    Cylindrical holes whose axis runs along one of `directions` (unit, model): concave cylinders (the axis inside them is not material),
    coaxial faces of one diameter joined. Returns the holes with the direction the tool comes from, and how many holes run along no
    setup direction. `angled`, when given, receives those angled holes that a tool reaches along their own axis (an indexed setup's
    work); `skew` still counts every angled hole. A face spanning less than half a turn is a fillet or a rounded corner, not a hole: it is not
    looked at, and each group of faces is classified once, so a part with thousands of fillets is read in moments. Nor is a wall that
    goes half a turn round its axis and no further, the full-round end of a slot (a hole's wall drawn as two halves goes all the way).
    """
    outside = outside or _Outside(shape)
    unreachable = 0
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.GeomAbs import GeomAbs_Cylinder  # type: ignore
    from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore

    number_of = _face_number(shape)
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
        g["spans"].append((base + v0, base + v1, u1 - u0, number_of(face)))

    # Coaxial faces of one diameter are one hole only where they meet: two holes on one axis line (a bore each side of a web) stay two.
    pieces: List[Dict[str, Any]] = []
    for g in groups.values():
        spans = sorted(g["spans"])
        lo, hi, swept, wall = spans[0][0], spans[0][1], 0.0, []
        for a, b, turn, number in [*spans, (math.inf, math.inf, 0.0, -1)]:
            if a > hi + 0.05:
                # Its wall goes more than half a turn round the axis, on average along it: else a slot's rounded end.
                if swept > (math.pi + 1e-3) * (hi - lo):
                    pieces.append({**g, "lo": lo, "hi": hi, "faces": tuple(sorted(wall))})
                lo, hi, swept, wall = a, b, 0.0, []
            hi = max(hi, b)
            swept += turn * (b - a) if math.isfinite(a) else 0.0
            if number >= 0:
                wall.append(number)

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
            into.append(Hole(axis, top, hi - lo, diameter, through, past(bottom, -axis) if through else 0.0, faces=g["faces"]))
        elif open_bottom and reach(bottom, -axis):
            into.append(Hole(-axis, bottom, hi - lo, diameter, through, past(top, axis) if through else 0.0, faces=g["faces"]))
        elif not is_angled:
            unreachable += 1
    return holes, skew, unreachable


def _shapely():
    import shapely  # type: ignore
    return shapely


SHADOW_SIMPLIFY_MM = 0.01


BLANK_SKIN_MM = 0.1             # a turned blank is read this far inside its turned surfaces (TurnedBlank)


class TurnedBlank:
    """
    The piece a lathe leaves, for a mill or the lathe's own live tools to start from: a solid of revolution about the setup's Z, given
    as slices along it (each its outside radius and its bore's, 0 where the axis is metal). It is read just inside the turned surfaces
    (BLANK_SKIN_MM in radius, a slice along the axis), so a turned face's mesh chords never read as stock to cut: what the planner then
    cuts from it is only what turning cannot make (holes off the axis, slots, flats, pockets, cross holes).
    `rings`: for each slice, the stretches of radius (from, to) the lathe has cut away between the bore and the outside: the ring
    grooves in its faces and the rings its threads are cut in (cam/turning.py). They are read wider and deeper by the same skin.
    `ring_metal_mm3`: the part's own material inside those rings (a thread's teeth), which the piece keeps.
    """

    def __init__(self, centre: Tuple[float, float], zs: np.ndarray, r_out: np.ndarray, r_in: np.ndarray,
                 rings: Optional[Sequence[Sequence[Tuple[float, float]]]] = None, ring_metal_mm3: float = 0.0):
        order = np.argsort(zs)
        self.cx, self.cy = float(centre[0]), float(centre[1])
        self.zs = np.asarray(zs, dtype=float)[order]
        true_out, true_in = np.asarray(r_out, dtype=float)[order], np.asarray(r_in, dtype=float)[order]
        self.dz = float(np.median(np.diff(self.zs))) if len(self.zs) > 1 else 1.0
        self.volume = float((math.pi * (true_out ** 2 - true_in ** 2)).clip(min=0.0).sum() * self.dz)
        pad_out = np.pad(true_out, 1, mode="edge")
        pad_in = np.pad(true_in, 1, mode="edge")
        self.r_out = np.minimum.reduce([pad_out[:-2], pad_out[1:-1], pad_out[2:]]) - BLANK_SKIN_MM
        bore = np.maximum.reduce([pad_in[:-2], pad_in[1:-1], pad_in[2:]])
        self.r_in = np.where(bore > 0, bore + BLANK_SKIN_MM, 0.0)
        # A slice's ring voids: its own and its two neighbours' (a slice along the axis), each wider by the skin.
        own = [list(rings[k]) for k in order] if rings is not None else [[] for _ in order]
        self.volume -= float(sum(math.pi * (b * b - a * a) for sl in own for a, b in sl) * self.dz) - float(ring_metal_mm3)
        self.rings: List[Tuple[Tuple[float, float], ...]] = [
            tuple(sorted({(round(a - BLANK_SKIN_MM, 3), round(b + BLANK_SKIN_MM, 3))
                          for sl in own[max(i - 1, 0):i + 2] for a, b in sl})) for i in range(len(own))]
        width = max((len(r) for r in self.rings), default=0)
        self._ring_from = np.full((len(own), max(width, 1)), math.inf)
        self._ring_to = np.full((len(own), max(width, 1)), -math.inf)
        for i, sl in enumerate(self.rings):
            for k, (a, b) in enumerate(sl):
                self._ring_from[i, k], self._ring_to[i, k] = a, b
        self._has_rings = width > 0
        self._sections: Dict[Tuple[Any, ...], Any] = {}
        self._between: Dict[Tuple[int, int], Any] = {}

    def _section(self, i: int) -> Any:
        ro, ri = round(float(self.r_out[i]), 3), round(float(self.r_in[i]), 3)
        if ro <= ri or ro <= 0:
            return None
        key = (ro, ri, self.rings[i])
        if key not in self._sections:
            shapely = _shapely()

            def disc(r: float) -> Any:      # chords within CHORD_MM of the circle
                return shapely.Point(self.cx, self.cy).buffer(r, quad_segs=max(16, math.ceil(math.pi / (4.0 * math.acos(max(1.0 - CHORD_MM / r, 0.0))))))
            section = disc(ro).difference(disc(ri)) if ri > 0 else disc(ro)
            for a, b in self.rings[i]:
                section = section.difference(disc(b).difference(disc(a)) if a > 0 else disc(b))
            self._sections[key] = section
        return self._sections[key]

    def between(self, z_lo: float, z_hi: float) -> Any:
        """The blank's material in the slab from z_lo to z_hi, seen along Z: the union of its slices' sections there."""
        shapely = _shapely()
        lo = int(np.searchsorted(self.zs + self.dz / 2.0, z_lo + 1e-6, side="right"))
        hi = int(np.searchsorted(self.zs - self.dz / 2.0, z_hi - 1e-6, side="left"))
        if (lo, hi) not in self._between:
            distinct = {id(g): g for g in (self._section(i) for i in range(lo, hi)) if g is not None}
            self._between[(lo, hi)] = shapely.union_all(list(distinct.values())) if distinct else shapely.Polygon()
        return self._between[(lo, hi)]

    def inside(self, x: np.ndarray, y: np.ndarray, z: np.ndarray) -> np.ndarray:
        """Whether each point is in the blank."""
        i = np.clip(np.rint((z - self.zs[0]) / self.dz).astype(int), 0, len(self.zs) - 1)
        r = np.hypot(x - self.cx, y - self.cy)
        within = (z >= self.zs[0] - self.dz / 2.0) & (z <= self.zs[-1] + self.dz / 2.0) & (r <= self.r_out[i]) & (r >= self.r_in[i])
        if self._has_rings:
            within &= ~((r[..., None] >= self._ring_from[i]) & (r[..., None] <= self._ring_to[i])).any(axis=-1)
        return within


def turned_face(face: Any, point: np.ndarray, axis: np.ndarray) -> bool:
    """Whether a face is a surface of revolution about the turning axis (a diameter, a bore, a taper, a turned chamfer or fillet): a
    lathe's work, which a plan starting from the turned blank leaves alone."""
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.GeomAbs import GeomAbs_Cone, GeomAbs_Cylinder, GeomAbs_Sphere, GeomAbs_SurfaceOfRevolution, GeomAbs_Torus  # type: ignore
    surf = BRepAdaptor_Surface(face, True)
    kind = surf.GetType()
    if kind == GeomAbs_Sphere:
        c = surf.Sphere().Location()
        return float(np.linalg.norm(np.cross(np.array([c.X(), c.Y(), c.Z()]) - point, axis))) < 0.05
    ax = (surf.Cylinder().Axis() if kind == GeomAbs_Cylinder else surf.Cone().Axis() if kind == GeomAbs_Cone
          else surf.Torus().Axis() if kind == GeomAbs_Torus else surf.AxeOfRevolution() if kind == GeomAbs_SurfaceOfRevolution else None)
    if ax is None:
        return False
    d, o = ax.Direction(), ax.Location()
    along = abs(abs(float(np.dot(np.array([d.X(), d.Y(), d.Z()]), axis))) - 1.0) < 1e-4
    return along and float(np.linalg.norm(np.cross(np.array([o.X(), o.Y(), o.Z()]) - point, axis))) < 0.05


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
        key = (lambda z: z) if self.from_above else (lambda z: -z)
        todo = sorted(set(levels) - set(self._cache), key=lambda z: -key(z))
        for z in todo:
            k = key(z)
            upto = int(np.searchsorted(-self.reach, -k, side="left"))   # triangles reaching strictly past k
            i = bisect.bisect_right([n for n, _ in self._done], upto) - 1
            taken, current = self._done[i]
            if upto > taken:
                # Simplified to SHADOW_SIMPLIFY_MM: a union of mesh triangles has far more vertices than its outline needs, and every
                # pass around it buffers it (well under the mesh's own deflection).
                current = _simplified(_robust_union(current, self.polys[taken:upto]), SHADOW_SIMPLIFY_MM)
                self._done.insert(i + 1, (upto, current))
            self._cache[z] = current
        return {z: self._cache[z] for z in levels}


def _simplified(geom: Any, tolerance: float) -> Any:
    """`geom` with fewer vertices (none moved more than `tolerance`), or `geom` itself where simplifying it would leave an invalid shape
    (GEOS's topology-preserving simplifier can, on near-touching rings), which a later union or difference cannot take."""
    shapely = _shapely()
    out = shapely.simplify(geom, tolerance)
    return out if shapely.is_valid(out) else geom


def _material(region: Any) -> Any:
    """`region` without its dust: the pieces thinner than the outlines' own tolerance (SHADOW_SIMPLIFY_MM a side), and any line or point.
    A setup's stock less what the other setup took is the difference of two outlines of the same edges, each simplified apart, so around
    a pattern of bosses or holes it leaves thousands of pieces of no area. None is material a cutter meets, but each one grown by the
    cutter's radius is a disc to union with every other (a tray of 437 bosses: 18,798 pieces, 17,600 of them dust, over 4 GB)."""
    shapely = _shapely()
    parts = shapely.get_parts(shapely.get_parts(region))       # a collection's own multi-part members too
    if len(parts) == 0:
        return region
    kept = parts[~shapely.is_empty(shapely.buffer(parts, -SHADOW_SIMPLIFY_MM, quad_segs=1))]
    if len(kept) == len(parts):
        return region
    return shapely.MultiPolygon(list(kept)) if len(kept) else shapely.Polygon()


def _robust_union(current: Any, polys: Any) -> Any:
    """The union of a shadow and more triangles; seen from a tilted direction near-degenerate triangles can break GEOS's overlay, so on
    a topology error the union is redone snapped to a 1 micron grid."""
    shapely = _shapely()
    try:
        return shapely.union_all([current, shapely.union_all(polys)])
    except shapely.errors.GEOSException:
        snapped = shapely.set_precision(np.asarray(polys), 1e-3)
        return shapely.union_all([shapely.set_precision(current, 1e-3), shapely.union_all(snapped)], grid_size=1e-3)


# A cutter's stick-out (user decision 2026-12-10, "stick-out below holder"): the graded reach rule (REACH_STEPS) counts the tool's length
# out of its holder, not its depth below the setup's face. The holder goes down into any opening wider than its nose (a bore, an open
# cavity), so a cutter deep inside a wide bore sticks out no further than a short one; only where the part closes in above the cutter
# (a narrow pocket, a wall it follows) must the tool itself be long. The holder is a shrink-fit chuck, its nose taken as
# HOLDER_NOSE_X x the cutter + HOLDER_NOSE_MM across (HSK63 / SK40 shrink-fit noses are about 21 mm for a D6 and 44 mm for a D25; this
# rule takes the wider side), kept HOLDER_CLEAR_MM off the part. The holder is HOLDER_GAUGE_MM long (a long shrink-fit chuck); past it the
# spindle's nose, SPINDLE_NOSE_MM across, must clear the part too: a holder follows a cutter down a bore only as far as its length.
HOLDER_GAUGE_MM = 160.0
SPINDLE_NOSE_MM = 140.0
HOLDER_NOSE_X = 1.6
HOLDER_NOSE_MM = 12.0
HOLDER_CLEAR_MM = 1.0
HOLDER_LEVEL_MM = 2.5          # the holder's level is looked up on this grid, rounded towards the part (never optimistic)


def holder_diameter(d: float) -> float:
    """The nose of the holder a cutter of diameter d is held in (mm across)."""
    return HOLDER_NOSE_X * d + HOLDER_NOSE_MM


class _Holder:
    """
    Where a cutter reaches from one side of a setup with its holder: a point at level z is cut at the first REACH_STEPS row whose
    stick-out (its diameters x d) lets the holder's nose, that far above the point along the tool, clear the part. The part's shadow at
    the nose's level, grown by the nose's radius and HOLDER_CLEAR_MM, is where the tool's centre may not be for that row. `down` is the
    way into the part along the frame's z (-1: the tool comes from +z, its face at `face`; +1: from below), `key` the shadows' level key.
    """

    def __init__(self, shadows: "Shadows", face: float, down: float, key: Callable[[float], float]):
        self.shadows, self.face, self.down, self.key = shadows, face, down, key
        self._blocked: Dict[Tuple[float, float], Any] = {}

    def blocked(self, z: float, d: float, xd: float, shrink: float = 0.0) -> Optional[Any]:
        """Where the tool's centre may not be at level z with a stick-out of xd x d (grown less `shrink`); None: nowhere (the nose is
        past the part's face)."""
        zh = z - self.down * xd * d
        if (zh - self.face) * self.down <= 1e-9:
            return None
        q = HOLDER_LEVEL_MM
        zq = math.floor(zh / q + 1e-9) * q if self.down < 0 else math.ceil(zh / q - 1e-9) * q
        if (zq - self.face) * self.down <= 1e-9:
            zq = self.face + self.down * 1e-3
        r = round(max(holder_diameter(d) / 2.0 + HOLDER_CLEAR_MM - shrink, 0.0), 2)
        k = (round(zq, 3), r)
        if k not in self._blocked:
            s = self.shadows.at_levels([self.key(zq)])[self.key(zq)]
            b = s.buffer(r, quad_segs=4) if not s.is_empty and r > 0 else s
            # The spindle's nose, the holder's length above the holder's: where the part stands that high, it must clear it too.
            zs = zq - self.down * HOLDER_GAUGE_MM
            if (zs - self.face) * self.down > 1e-9:
                s2 = self.shadows.at_levels([self.key(zs)])[self.key(zs)]
                if not s2.is_empty:
                    b = b.union(s2.buffer(max(SPINDLE_NOSE_MM / 2.0 + HOLDER_CLEAR_MM - shrink, 0.0), quad_segs=4))
            self._blocked[k] = b
        return self._blocked[k]

    def reachable(self, region: Any, z: float, d: float) -> Any:
        """The part of `region` (material at level z) a cutter of diameter d cuts at all: within its radius of a centre its holder lets
        it reach at the last REACH_STEPS row."""
        if region.is_empty:
            return region
        b = self.blocked(z, d, REACH_MAX_XD, shrink=d / 2.0)
        return region if b is None or b.is_empty else region.difference(b)

    def split(self, paths: List[np.ndarray], z: float, d: float) -> Tuple[List[Tuple[int, List[np.ndarray]]], List[np.ndarray]]:
        """
        Tool-centre paths at level z by the REACH_STEPS row they are cut at (the row's index, its paths), and the stretches no row
        reaches.
        """
        shapely = _shapely()
        geoms = [shapely.LineString(p[:, :2]) for p in paths if len(p) >= 2]
        if not geoms:
            return [], []
        rest = shapely.union_all(geoms) if len(geoms) > 1 else geoms[0]
        out: List[Tuple[int, List[np.ndarray]]] = []
        for k, (xd, *_shares) in enumerate(REACH_STEPS):
            b = self.blocked(z, d, xd)
            if b is None or b.is_empty:
                cut, rest = rest, shapely.LineString()
            else:
                cut, rest = rest.difference(b), rest.intersection(b)
            lines = [ln for ln in _lines(cut) if float(np.linalg.norm(np.diff(ln, axis=0), axis=1).sum()) > 0.05]
            if lines:
                out.append((k, lines))
            if rest.is_empty:
                return out, []
        return out, [ln for ln in _lines(rest) if float(np.linalg.norm(np.diff(ln, axis=0), axis=1).sum()) > 0.05]

    def steps(self, pts: np.ndarray, d: float) -> np.ndarray:
        """For points (n, 3) of the frame, the REACH_STEPS row each is cut at by a cutter of diameter d, -1 where none reaches."""
        shapely = _shapely()
        out = np.full(len(pts), -1, dtype=int)
        if not len(pts):
            return out
        q = HOLDER_LEVEL_MM
        for k, (xd, *_shares) in enumerate(REACH_STEPS):
            todo = np.nonzero(out < 0)[0]
            if not len(todo):
                break
            levels = np.round(pts[todo, 2] / q) * q
            for zl in np.unique(levels):
                sel = todo[levels == zl]
                # Each group is asked at its deepest point (towards the part): never optimistic for any of them.
                z = float(pts[sel, 2].min()) if self.down < 0 else float(pts[sel, 2].max())
                b = self.blocked(z, d, xd)
                free = np.ones(len(sel), dtype=bool) if b is None or b.is_empty else ~shapely.contains_xy(b, pts[sel, 0], pts[sel, 1])
                out[sel[free]] = k
        return out


def _split_pieces(tris: np.ndarray, edge: float, dims: int = 2, chunk: int = 200_000) -> Iterator[np.ndarray]:
    """The triangles (n, 3, 3) in chunks of about `chunk`, those with an edge longer than `edge` (measured on their first `dims`
    coordinates: 2 for their projection on a frame's xy) cut into pieces with none longer. Each is cut in rows from the vertex R opposite
    its shortest edge PQ (no deeper than edge / 2 along RP and RQ), each row in equal parts no wider than edge / 2 along PQ, every quad in
    two. A sliver becomes about its length / (edge / 2) pieces (halving it at its longest edge leaves slivers and multiplies them)."""
    lengths = np.linalg.norm(np.roll(tris[:, :, :dims], -1, axis=1) - tris[:, :, :dims], axis=2)   # edge k from vertex k to k + 1
    big = lengths.max(axis=1) > edge
    small = tris[~big]
    for c in range(0, len(small), chunk):
        yield small[c:c + chunk]
    b, lb = tris[big], lengths[big]
    if not len(b):
        return
    i = np.arange(len(b))
    k = np.argmin(lb, axis=1)
    p, q, r = b[i, k], b[i, (k + 1) % 3], b[i, (k + 2) % 3]
    h = edge / 2.0
    n = np.maximum(1, np.ceil(np.maximum(lb[i, (k + 2) % 3], lb[i, (k + 1) % 3]) / h)).astype(int)
    m = np.maximum(1, np.ceil(lb[i, k] / h)).astype(int)
    pairs, group = np.unique(np.stack([n, m], axis=1), axis=0, return_inverse=True)
    for g_i, (nn, mm) in enumerate(pairs):
        sel = np.nonzero(group.ravel() == g_i)[0]
        ti = (np.arange(nn + 1) / nn)[None, :, None, None]
        sj = (np.arange(mm + 1) / mm)[None, None, :, None]
        step = max(1, chunk // (2 * nn * mm))
        for c in range(0, len(sel), step):
            s_ = sel[c:c + step]
            g = r[s_, None, None] + ti * (p - r)[s_, None, None] + ti * sj * (q - p)[s_, None, None]   # (t, nn + 1, mm + 1, 3)
            a0, b0, c0, d0 = g[:, :-1, :-1], g[:, :-1, 1:], g[:, 1:, 1:], g[:, 1:, :-1]
            yield np.concatenate([np.stack([a0, b0, c0], axis=3).reshape(-1, 3, 3), np.stack([a0, c0, d0], axis=3).reshape(-1, 3, 3)])


class _HeightMap:
    """
    The part's highest point over a grid of a frame (seen from +z), never lower than the part (a cell holds the highest the part reaches
    anywhere over it), and a max pyramid of it: the highest point within a radius of any point is a few hundred lookups. A setup's
    holder from a side or a tilt is checked on it (_MapHolder): building polygon shadows for every way in was most of a model's time.
    """

    def __init__(self, tris: np.ndarray, cell: float):
        self.cell = cell
        P = tris[:, :, :2]
        self.o = P.reshape(-1, 2).min(axis=0) - cell
        n = np.ceil((P.reshape(-1, 2).max(axis=0) - self.o) / cell).astype(int) + 2
        h = np.full((int(n[0]), int(n[1])), -np.inf)
        # Triangles wider than two cells are split at their edges' midpoints until none is: each then raises the cells under its box
        # to its highest point (a slope's cells by at most its rise over two cells; a vertical wall's to its top, as it should).
        def splat(t: np.ndarray) -> None:
            # A triangle's lowest and highest corner, corner against corner: a reduction along an axis of three is several times slower.
            a_, b_, c_ = t[:, 0], t[:, 1], t[:, 2]
            i0 = np.floor((np.minimum(np.minimum(a_[:, :2], b_[:, :2]), c_[:, :2]) - self.o) / cell).astype(int)
            i1 = np.floor((np.maximum(np.maximum(a_[:, :2], b_[:, :2]), c_[:, :2]) - self.o) / cell).astype(int)
            zmax = np.maximum(np.maximum(a_[:, 2], b_[:, 2]), c_[:, 2])
            flat, val = [], []
            for a in range(3):
                for b in range(3):
                    m = (i0[:, 0] + a <= i1[:, 0]) & (i0[:, 1] + b <= i1[:, 1])
                    flat.append((i0[m, 0] + a) * h.shape[1] + i0[m, 1] + b)
                    val.append(zmax[m])
            f, v = np.concatenate(flat), np.concatenate(val)
            if not len(f):
                return
            # The highest per cell: sorted by cell, a max over each run (np.maximum.at is an order of magnitude slower).
            order = np.argsort(f, kind="stable")
            f, v = f[order], v[order]
            starts = np.r_[0, np.nonzero(np.diff(f))[0] + 1]
            cells, top = f[starts], np.maximum.reduceat(v, starts)
            h.flat[cells] = np.maximum(h.flat[cells], top)

        # Cut so no triangle spans more than two cells of this map, and splatted in chunks (each chunk's cell lists are nine times its
        # triangles), so a large part's pieces never all exist at once.
        for piece in _split_pieces(tris, 2.0 * cell):
            splat(piece)
        self.levels = [h]
        while min(self.levels[-1].shape) > 1:
            g = self.levels[-1]
            g = np.pad(g, ((0, g.shape[0] % 2), (0, g.shape[1] % 2)), constant_values=-np.inf)
            self.levels.append(g.reshape(g.shape[0] // 2, 2, g.shape[1] // 2, 2).max(axis=(1, 3)))

    def highest(self, xy: np.ndarray, r: float) -> np.ndarray:
        """For points (n, 2), the part's highest point within r of each (-inf where none is)."""
        k = 0
        while k + 1 < len(self.levels) and r / (self.cell * 2 ** (k + 1)) >= 6.0:
            k += 1
        ck, H = self.cell * 2 ** k, self.levels[k]
        ij = np.floor((xy - self.o) / ck).astype(int)
        m = int(math.ceil(r / ck)) + 1
        out = np.full(len(xy), -np.inf)
        for di in range(-m, m + 1):
            for dj in range(-m, m + 1):
                # Any part of the cell within r of anywhere in the point's own cell: never optimistic wherever the point sits in it.
                if ck * math.hypot(max(abs(di) - 1, 0), max(abs(dj) - 1, 0)) > r:
                    continue
                a, b = ij[:, 0] + di, ij[:, 1] + dj
                ok = (a >= 0) & (a < H.shape[0]) & (b >= 0) & (b < H.shape[1])
                out[ok] = np.maximum(out[ok], H[a[ok], b[ok]])
        return out


class _MapHolder:
    """_Holder's rule on a height map: a frame's tool from +z, its holder above a point clear of the part (the steps only)."""

    def __init__(self, hmap: _HeightMap):
        self.map = hmap

    def steps(self, pts: np.ndarray, d: float) -> np.ndarray:
        """For points (n, 3) of the frame, the REACH_STEPS row each is cut at by a cutter of diameter d, -1 where none reaches."""
        out = np.full(len(pts), -1, dtype=int)
        if not len(pts):
            return out
        xy, z = pts[:, :2], pts[:, 2]
        # The stick-out needed: up to the part's highest within the holder's reach, and within the spindle's less the holder's length.
        need = np.maximum(self.map.highest(xy, holder_diameter(d) / 2.0 + HOLDER_CLEAR_MM) - z,
                          self.map.highest(xy, SPINDLE_NOSE_MM / 2.0 + HOLDER_CLEAR_MM) - HOLDER_GAUGE_MM - z)
        for k in range(len(REACH_STEPS) - 1, -1, -1):
            out[need <= REACH_STEPS[k][0] * d + 1e-9] = k
        return out


def _share(k: int) -> Tuple[float, float]:
    """A REACH_STEPS row's (feed share, depth of cut share)."""
    _xd, feed, speed, ap = REACH_STEPS[k]
    return feed * speed, ap


def _spin(k: int) -> float:
    """A REACH_STEPS row's spindle speed share: the program turns the spindle that much slower there (its feed share holds it)."""
    return REACH_STEPS[k][2]


def reach_spin(depth: float, diameter: float) -> float:
    """The spindle speed share of a cutter of `diameter` sticking out `depth` mm (its REACH_STEPS row's), 1 beyond reach."""
    xd = max(0.0, depth) / diameter
    return next((speed for top, _f, speed, _ap in REACH_STEPS if xd <= top + 1e-9), 1.0)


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


def limit_sources(max_mrr: float, kw: float, kw_stated: bool, group: str) -> List[Dict[str, Any]]:
    """What holds a tool maker's figure down on this machine and on a feature, each with what it rests on."""
    steps = "; ".join(f"up to {xd:g} x D feed {feed:.0%}" + (f", speed {speed:.0%}" if speed < 1 else "") + (f", depth {ap:.0%}" if ap < 1 else "")
                      for xd, feed, speed, ap in REACH_STEPS[1:])
    return [
        {"value": "Roughing removal limit", "figure": f"{max_mrr:,.0f} cm3/min", "basis": CALCULATED if kw_stated else ASSUMPTION,
         "source": f"{kw:g} kW spindle{'' if kw_stated else ' (assumed: the machine record states none)'} x {SPINDLE_EFFICIENCY:.0%} / "
                   f"{UNIT_POWER_KW_MIN_CM3[group]:g} kW a cm3/min for {group.replace('_', ' ')} (Machinery's Handbook unit power)"},
        {"value": "Spindle torque", "figure": "not checked", "basis": ASSUMPTION,
         "source": "No machine record states its spindle torque: a cut is held to the spindle's power only."},
        {"value": "Finishing feed per tooth", "figure": f"{FINISH_FZ:.0%} of roughing, raised for a thin chip", "basis": CALCULATED,
         "source": f"A {LEAVE_XY_MM:g} mm wall pass leaves a thin chip: its feed is raised to keep the finishing chip (chip thinning), "
                   "never above the cutter's roughing feed per tooth."},
        {"value": "Ball nose spindle speed", "figure": "by each surface's slope", "basis": CALCULATED,
         "source": f"A ball nose cutting the {BALL_DEPTH_MM:g} mm roughing leaves turns at the tool maker's cutting speed on the diameter "
                   "it cuts on (Sandvik Coromant's effective cutting diameter): a small part of its tip on a surface lying flat, its "
                   "whole diameter along a steep one, by the surface's own slope. Held to the machine's top speed. A deeper layer is "
                   "not modelled."},
        {"value": "Long tool reach", "figure": f"from {REACH_STEPS[0][0]:g} x diameter", "basis": ASSUMPTION,
         "source": f"A cutter reaching deeper cuts slower, by the depth of the feature: {steps}. Graded from tool makers' guides, which differ."},
        {"value": "Deep holes", "figure": "from 4 x diameter", "basis": MAKER,
         "source": "A drill slows as its hole deepens, by the hole's depth: Mitsubishi Materials' reduction of cutting conditions for hole drilling."},
    ]


class Planner:
    def __init__(self, cut: Dict[str, Any], max_rpm: float, max_feed: float, max_mrr_cm3_min: float = math.inf):
        self.cut, self.max_rpm, self.max_feed, self.max_mrr = cut, max_rpm, max_feed, max_mrr_cm3_min
        self.tools: Dict[str, Tool] = {}

    def rates(self, kind: str, diameter: float, pitch: float = 0.0, label: str = "", depth_xd: float = 0.0, neck: float = 0.0) -> Tool:
        """A cutter's speeds and feeds from the cutting data, held to the machine's spindle and feed limits (not numbered, not kept).
        `neck`: a dovetail mill's neck diameter, which its feed per tooth goes by."""
        c = self.cut
        teeth = {"face": max(4, int(round(diameter / 12))), "end": c["flutes"], "finish": c["flutes"], "ball": 2, "spot": 2, "drill": 2,
                 "tap": 1, "ream": 6, "bore": 1, "dovetail": next((t for d, t in DOVETAIL_MILLS if d <= diameter + 1e-6), 2)}[kind]
        vc = {"face": c["face_vc"], "end": c["vc"], "finish": c["vc"], "ball": c["vc"], "spot": c["drill_vc"], "drill": c["drill_vc"],
              "tap": c["tap_vc"], "ream": c["drill_vc"] * REAM_SPEED_SHARE, "bore": c["drill_vc"], "dovetail": c["dovetail_vc"]}[kind]
        top = min(self.max_rpm, RIGID_TAP_MAX_RPM) if kind == "tap" else self.max_rpm
        row, speed_share, feed_share = deep_drill(depth_xd * diameter, diameter) if kind == "drill" else (0.0, 1.0, 1.0)
        rpm = min(top, vc * speed_share * 1000.0 / (math.pi * diameter))
        ap = ae = 0.0
        if kind == "face":
            fz = c["face_fz"]
            ae, ap = 0.7 * diameter, STOCK_TOP_MM
        elif kind in ("end", "finish", "ball"):
            rough = _by_diameter(c["fz"], diameter)
            ball = ball_row(c, diameter) if kind == "ball" else None
            if ball is not None:
                # The tool maker states a ball nose's own speed, feed and teeth for its diameter (tblBallNoseCutData).
                teeth, fz, vc = ball["teeth"], ball["fz"], ball["vc"]
            elif kind == "end":
                ap, ae = min(c["ap"] * diameter, AP_MAX_MM), c["ae"] * diameter
                # A stepover under half the diameter leaves a thinner chip: the feed that keeps the tool maker's chip.
                fz = rough * chip_thinning(ae, diameter)
            elif kind == "finish":
                # The walls' last LEAVE_XY_MM is a thin chip: its feed is raised to keep the finishing chip, and never above the
                # cutter's roughing feed per tooth.
                fz = min(rough * FINISH_FZ * chip_thinning(LEAVE_XY_MM, diameter), rough)
            else:
                fz = rough * FINISH_FZ
            if kind == "ball":
                # A ball nose cuts the layer roughing leaves on a small part of its tip: on a surface lying flat under it, its
                # cutting speed is reached at that diameter, so it turns faster than its nominal diameter says (held to the machine's
                # top speed). A sloped surface is cut further up the ball: ball_slope_share takes that speed down again.
                rpm = min(top, vc * 1000.0 / (math.pi * effective_ball_diameter(diameter, BALL_DEPTH_MM)))
            if kind != "end":
                ae = LEAVE_XY_MM
        elif kind == "tap":
            fz = pitch
        elif kind == "dovetail":
            fz = feed_per_tooth(c["dovetail_fz"], neck)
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
                         "ream": f"REAMER D{diameter:g}", "bore": f"FINE BORING HEAD D{diameter:g}",
                         "dovetail": f"DOVETAIL MILL D{diameter:g}"}[kind]
        plunges = kind in ("end", "finish", "ball", "dovetail")
        return Tool(0, kind, diameter, teeth, name, round(rpm), round(feed), round(feed * (0.3 if plunges else 1.0)),
                    vc=round(rpm * math.pi * diameter / 1000.0, 1), fz=round(fz, 4 if kind == "dovetail" else 3), ap=round(ap, 2),
                    ae=round(ae, 2), pitch=pitch)

    def ball_slope_share(self, diameter: float, slope: float) -> float:
        """
        The share of a ball nose's spindle speed (and so of its feed) it cuts a surface leaning `slope` radians at: its cutting speed
        is reached at the diameter it cuts on there (cutting_data.effective_ball_diameter), larger than on a flat surface. 1 on a
        flat surface, and wherever the machine's top speed holds both.
        """
        row = ball_row(self.cut, diameter)
        vc = row["vc"] if row is not None else self.cut["vc"]
        at = lambda lean: min(self.max_rpm, vc * 1000.0 / (math.pi * effective_ball_diameter(diameter, BALL_DEPTH_MM, lean)))  # noqa: E731
        return min(1.0, at(slope) / at(0.0))

    def semi_finish_feed(self, tool: Tool) -> float:
        """A ball nose's semi-finishing feed: its own table's feed where the tool maker states one, else the roughing feed per tooth
        its finishing feed is FINISH_FZ of."""
        return tool.feed if ball_row(self.cut, tool.diameter) is not None else min(self.max_feed, tool.feed / FINISH_FZ)

    def removal_rate(self, diameter: float) -> float:
        """A roughing end mill's metal removal rate, mm3/min: axial depth x stepover x feed."""
        t = self.rates("end", diameter)
        return t.ap * t.ae * t.feed

    def tool(self, kind: str, diameter: float, pitch: float = 0.0, label: str = "", depth_xd: float = 0.0, neck: float = 0.0) -> Tool:
        row = deep_drill(depth_xd * diameter, diameter)[0] if kind == "drill" else 0.0
        key = f"{kind}{diameter:g}" + (f"x{pitch:g}" if pitch else "") + (f"@{row:g}xd" if row else "")
        key += f"|{label}" if label else ""
        if key in self.tools:
            return self.tools[key]
        t = self.rates(kind, diameter, pitch, label, row, neck)
        t.number = len(self.tools) + 1
        self.tools[key] = t
        return t


def _cut_paths(op: Op, paths: List[np.ndarray], z: float, safe: float, link_z: float, link_block: Any, feed: float, plunge: float,
               pos: np.ndarray, spin: float = 1.0) -> np.ndarray:
    """
    Cut each path at z. Between paths the tool travels at `link_z` (1 mm over the level already cleared) when the straight link keeps
    clear of `link_block` (where material still stands at that height), else over the safe plane; it feeds down into each path at the
    plunge feed (the time a ramp in takes). `spin`: the share of the tool's spindle speed the cuts turn at (a long reach's, _spin).
    """
    shapely = _shapely()
    turn = (spin,) if spin != 1.0 else ()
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
        op.moves.append(("feed", a[0], a[1], z, plunge, *turn))
        for q in p[1:]:
            op.moves.append(("feed", q[0], q[1], z, feed, *turn))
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


def _approach(frame: Frame) -> List[float]:
    """The side of the part a setup is cut from: its tool axis (the program's Z) in model coordinates, pointing from the part to the
    spindle. What the costing counts a machine's clampings from: one per side on a 3 axis mill, fewer where its axes index the part."""
    return [round(float(v), 6) for v in frame.axes[2]]


def _stated(ops: Sequence[Op]) -> List[Dict[str, Any]]:
    """
    What each operation of a program is, in the order the program runs them (the ones that move, as _emit writes them: a program's
    n-th tool call is its n-th entry here): the machining catalog's operation, and the model's faces it cuts where it is of faces.
    """
    return [{"operation": op.operation, "faces": sorted(op.faces)} for op in ops if op.moves]


def _emit(number: int, title: str, frame: Optional[Frame], ops: List[Op], to_setup, banner: str = MODEL_BANNER) -> str:
    """
    Fanuc-style G-code of one setup. `to_setup` maps a planning point (x, y, z) to the setup's own coordinates. `frame` None: the program
    is tied to no model (planned from a drawing), so it carries no model frame.
    """
    # The title, the frame and the warning ride on the program-number line: a reader does not take them for an operation's name.
    head = f"O{number:04d} ({title})" + (f" {frame.comment()}" if frame is not None else "") + f" {banner}"
    lines = ["%", head, "G21 G90 G17 G40 G49 G80 G94"]
    cutting = [op for op in ops if op.moves]
    for k, op in enumerate(cutting):
        t = op.tool
        lines.append(f"({op.label} - {t.label})")
        lines.append(f"T{t.number} M06")
        lines.append(f"S{int(t.rpm)} M03")
        # A long reach turns the spindle slower (REACH_STEPS' speed share, carried as a feed move's sixth value): its S is written
        # where it changes, so the program's chip load is the one its feed was planned for.
        spindle = int(t.rpm)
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
                rpm = int(t.rpm * (m[5] if len(m) > 5 else 1.0))
                if rpm != spindle:
                    lines.append(f"S{rpm}")
                    spindle = rpm
                f = int(max(1, round(m[4])))
                lines.append(f"G01 X{_fmt(x)} Y{_fmt(y)} Z{_fmt(z)}" + (f" F{f}" if f != last_f else ""))
                last_f = f
        if in_cycle:
            lines.append("G80")
        # The next operation cuts with the same tool: it stays down by the part with its spindle and coolant on.
        if k + 1 == len(cutting) or cutting[k + 1].tool.number != t.number:
            lines.extend(TOOL_AWAY)
    lines += ["M30", "%"]
    return "\n".join(lines) + "\n"


# --------------------------------------------------------------------------------------------------------------------------- the part

def _frame_from(origin_model: np.ndarray, x: np.ndarray, z: np.ndarray) -> Frame:
    y = np.cross(z, x)
    return Frame(origin_model, np.vstack([x, y, z]))


def generate(shape: Any, material: str = "steel", max_rpm: float = 12000.0, max_feed_mm_min: float = 10000.0,
             threads: Optional[Sequence[Thread]] = None, spindle_kw: Optional[float] = None,
             stock_mm: Optional[Sequence[float]] = None, precision: Optional[Dict[str, Any]] = None,
             turned: Optional[Dict[str, Any]] = None, made_elsewhere: Optional[Sequence[Sequence[int]]] = None,
             reference: Optional[Dict[str, Any]] = None, material_assumed: bool = False) -> Dict[str, Any]:
    """
    The part's NC programs, one per setup, with what was assumed and what is not generated.
    `reference`: what the reference workbook states for the part's material (cam/cutting_data.py with_reference): its range is shown
    beside each of the tool makers' figures, and its ball nose rows (the tool maker's own) are what a ball nose runs at. None: no
    range is shown, and a ball nose runs at the end mills' data.
    `material_assumed`: the caller did not recognise the part's material and gave a group to cut it as: the result warns of it.
    `turned`: the part comes turned (cam/turning.py made its diameters, bores and faces): {point, axis, x, s, r_out, r_in, rings, ring_metal_mm3, faces}, the turning
    axis (a point on it, its direction and a direction square to it, in the model) and the turned profile as slices at `s` mm along it. The plan then starts from
    that piece (TurnedBlank), its top setup looking along the axis: it cuts only what turning cannot make, faces nothing, and leaves
    the holes on the axis and the turned faces to the lathe.
    `made_elsewhere`: features another process makes (a slot the part's route cuts by wire EDM, a keyway it broaches), each the indices of its faces in the
    model (the order a face explorer visits them, as the part's analysis numbers them). Their volume counts as made, and their inside
    corners are no work of these programs: it is neither cut nor estimated here, so it is costed once, by the process that makes it. `threads`: the tapped threads the part's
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
        warnings.append(f"material group '{material}' is not known: cut as steel, which is an assumption")
    elif material_assumed:
        warnings.append(f"the part's material is not recognised: cut as {group.replace('_', ' ')}, which is an assumption. "
                        "Set the material to cut it with its own data.")
    cut, cutting_sources = with_reference(CUTTING[group], reference, group)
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
    assumptions.append("a cutter's feed and depth of cut come down as it sticks out further below where its holder clears the part, in "
                       "diameters: up to 3 x D full, to 4 x D feed 85%, to 6 x D 70%, to 8 x D 60% and half the depth of cut, to 10 x D 50% "
                       "at 75% speed; beyond 10 x D a long-reach cutter, the other face's setup, a side or a tilt takes it, else it is not "
                       f"generated. The holder is a shrink-fit chuck {HOLDER_NOSE_X:g} x D + {HOLDER_NOSE_MM:g} mm across, "
                       f"{HOLDER_GAUGE_MM:g} mm long, kept {HOLDER_CLEAR_MM:g} mm off the part, below a spindle nose "
                       f"{SPINDLE_NOSE_MM:g} mm across: inside a wide bore it follows the cutter down, along a deep wall it cannot")

    box = Bnd_Box()
    brepbndlib.Add(shape, box, True)
    ext0 = np.array(box.Get()[3:]) - np.array(box.Get()[:3])
    if float(ext0.min()) <= 0:
        raise ValueError("the model has no volume")
    deflection = max(0.02, float(np.linalg.norm(ext0)) / 2000.0)
    tris_model, face_of = _mesh(shape, deflection)
    flat = tris_model.reshape(-1, 3)
    lo, hi = flat.min(axis=0), flat.max(axis=0)       # the mesh's box: a B-rep box carries the edges' tolerances
    ext = hi - lo

    # The setup direction a machinist would fixture the part in: of the box's three directions, the one from which a top and a flipped
    # bottom setup reach the most of the material to remove. The thinnest direction (the part lying on its largest face) breaks a tie.
    if turned:
        z_axis = np.asarray(turned["axis"], dtype=float)
        x_axis = np.asarray(turned["x"], dtype=float)      # the lathe's own X across the axis
    else:
        z_axis, x_axis = _best_setup_axis(tris_model, ext)
    top = _frame_from(np.zeros(3), x_axis, z_axis)
    in_top = top.to_local(flat)                        # the part's box as the setup sees it (a turned part may lie at any angle)
    lo_l, hi_l = in_top.min(axis=0), in_top.max(axis=0)
    # The stock: the piece the material is bought as, the part centred in it, else the part's box with the usual allowances.
    part_dims = [float(hi_l[k] - lo_l[k]) for k in range(3)]
    side_x = side_y = STOCK_SIDE_MM
    top_allow = STOCK_TOP_MM
    fitted = _fit_stock(part_dims, stock_mm) if stock_mm and not turned else None
    if turned:
        top_allow = 0.0
        assumptions.append("stock: the piece the lathe leaves (its turned diameters, bores and faces), read "
                           f"{BLANK_SKIN_MM:g} mm inside the turned surfaces: only what turning cannot make is cut from it")
    elif fitted:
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
    blank: Optional[TurnedBlank] = None
    if turned:
        point, s_along = np.asarray(turned["point"], dtype=float), np.asarray(turned["s"], dtype=float)
        centre = top.to_local(point)
        blank = TurnedBlank((float(centre[0]), float(centre[1])), float(centre[2]) + s_along * float(np.dot(np.asarray(turned["axis"], dtype=float), z_axis)),
                            turned["r_out"], turned["r_in"], turned.get("rings"), float(turned.get("ring_metal_mm3") or 0.0))

    # The stock a level's cut starts from: the whole piece, or of a turned blank its material in the slab the cut clears (seen along Z).
    def stock_top(z: float, slab_from: float) -> Any:
        return blank.between(z, slab_from) if blank else stock

    def stock_bottom(z: float, slab_from: Optional[float]) -> Any:
        return blank.between(-math.inf if slab_from is None else slab_from, z) if blank else stock

    props = GProp_GProps()
    brepgprop.VolumeProperties(shape, props)
    part_mm3 = abs(props.Mass())
    stock_mm3 = max(blank.volume, part_mm3) if blank else sx * sy * (height + 2 * top_allow)

    kw = spindle_kw if spindle_kw and spindle_kw > 0 else ASSUMED_SPINDLE_KW
    max_mrr = kw * SPINDLE_EFFICIENCY / UNIT_POWER_KW_MIN_CM3[group]
    assumptions.append(f"roughing removes at most {max_mrr:,.0f} cm3/min: {kw:g} kW spindle"
                       f"{'' if spindle_kw and spindle_kw > 0 else ' (assumed: the machine states none)'} x {SPINDLE_EFFICIENCY:.0%} "
                       f"/ {UNIT_POWER_KW_MIN_CM3[group]:g} kW a cm3/min for {group} (Machinery's Handbook unit power)")
    planner = Planner(cut, max_rpm, max_feed_mm_min, max_mrr)
    cutting_sources.extend(limit_sources(max_mrr, kw, bool(spindle_kw and spindle_kw > 0), group))

    y_axis = np.cross(z_axis, x_axis)
    outside = _Outside(shape)
    angled: List[Hole] = []
    holes, skew, unreachable = find_holes(shape, [z_axis, -z_axis, x_axis, -x_axis, y_axis, -y_axis], outside, (lo, hi), angled)
    if unreachable:
        warnings.append(f"{unreachable} holes cannot be reached straight from outside the part (they start inside a cavity): not generated")
    # Every hole a tap reaches takes its thread: along a setup's axis, or an angled one in its indexed setup (a radial tapped hole on a
    # ring was drilled there and never tapped until 2026-12-10).
    untapped = _assign_threads([*holes, *angled], threads or [])
    lathe_radii: set = set()
    if turned:
        # A hole on the turning axis is the lathe's (drilled and bored there), not this plan's, unless it is tapped: that one is
        # spotted, drilled at its tap drill and tapped here.
        def lathe_made(h: Hole) -> bool:
            return (h.thread is None and abs(abs(float(np.dot(h.axis, z_axis))) - 1.0) < 1e-4
                    and float(np.linalg.norm(np.cross(h.entry - point, z_axis))) < 0.05)
        lathe_radii = {round(h.diameter / 2, 3) for h in holes if lathe_made(h)}
        holes = [h for h in holes if not lathe_made(h)]
        on_axis_tapped = [h for h in holes if h.thread is not None and abs(abs(float(np.dot(h.axis, z_axis))) - 1.0) < 1e-4
                          and float(np.linalg.norm(np.cross(h.entry - point, z_axis))) < 0.05]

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
    d_rough, rough_note = _rough_cutter(planner, lambda z: stock_top(z, 0.0), height, lambda zs: above.at_levels([key(z) for z in zs]), key, discs_at,
                                        max(6.0, min(sx, sy) / 3.0))
    assumptions.append(rough_note)
    axis_threaded: List[Hole] = []
    if turned:
        # A tapped hole on the turning axis wider than these programs drill is no tap's work (it would be thread milling, which is
        # not generated): the lathe bores it and turns its thread with a threading bar. Not a hole of this plan.
        axis_threaded = [h for h in on_axis_tapped if h.drill > d_rough + 1.0]
        theirs = {id(h) for h in axis_threaded}
        on_axis_tapped = [h for h in on_axis_tapped if id(h) not in theirs]
        holes = [h for h in holes if id(h) not in theirs]
        lathe_radii |= {round(h.diameter / 2, 3) for h in axis_threaded}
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
    made_faces = {int(f) for group in (made_elsewhere or []) for f in group}
    # Undercut (dovetail) grooves are a dovetail mill's, from the setup that looks at their floor (cam/undercut_groove.py): the fillet
    # at a wall's foot is that cutter's corner, not an inside corner of the part, and a wall is no chamfer and no 3D surface.
    approach_dirs = {"top": z_axis, "bottom": -z_axis, "+X": top.axes[0], "-X": -top.axes[0], "+Y": top.axes[1], "-Y": -top.axes[1]}
    groove_dirs = list(approach_dirs.values())
    groove_dirs += [n for n in floor_directions(shape) if not any(float(n @ v) > 0.9995 for v in groove_dirs)]
    grooves = find_undercut_grooves(shape, groove_dirs)
    in_groove = _numbered_faces(shape, {f for g in grooves for f in g.faces})
    face_no = _face_number(shape).of       # the faces an operation cuts are stated by their numbers in the model
    # What the lathe makes that is no surface of revolution (the flanks of a thread it turns): its work, as a turned face is.
    lathe_made = _numbered_faces(shape, {int(f) for f in (turned or {}).get("faces", ())})
    inside_corners = [c for c in _inside_corners(shape, z_axis, {round(h.diameter / 2, 3) for h in holes} | lathe_radii, outside)
                      if c[2] not in made_faces and c[2] not in in_groove.numbers and c[2] not in lathe_made.numbers]
    corner_r = min((r for r, _l, _f in inside_corners), default=None)
    d_corner: Optional[float] = None
    if corner_r is not None and 2.0 * corner_r * 0.95 < d_finish:
        fit = 2.0 * corner_r * 0.95
        d_corner = next((d for d in END_MILLS if d <= fit), END_MILLS[-1])
        if _tighter_than_any_cutter(corner_r):
            warnings.append(f"an inside corner of R{corner_r:.2f} is tighter than the smallest cutter (D{END_MILLS[-1]:g}): "
                            "it is left for a smaller tool or EDM")
        assumptions.append(f"walls and floors finished with a D{d_finish:g} end mill; inside corners down to R{corner_r:.2f} cleaned "
                           f"with a D{d_corner:g} on what the D{d_finish:g} leaves")
    else:
        assumptions.append(f"walls and floors finished with a D{d_finish:g} end mill")

    ap = min(cut["ap"] * d_rough, AP_MAX_MM)
    # Levels a full depth of cut apart: where a cutter must stick out long (its holder held off by the part above it) it takes its own
    # passes between them, at its REACH_STEPS row's depth of cut (rough_level).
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
    top_zs = [*levels, *rest_levels, *wall_levels, *corner_levels, *floors]
    s_above = above.at_levels({key(z) for z in [*top_zs, 0.0]})
    # The bottom's levels, and the top's (a cavity the bottom cannot reach is the top's long-reach cutters' work, and the top's wall and
    # corner passes it cannot reach are the bottom's to try).
    s_below = below.at_levels({key_b(z) for z in [*levels_b, *rest_levels_b, *corner_levels_b, *top_zs]})

    def shadow_top(z: float) -> Any:
        k = key(z)
        return shapely.union_all([s_above[k] if k in s_above else above.at_levels([k])[k], holes_at(z)])

    def shadow_bottom(z: float) -> Any:
        k = key_b(z)
        return shapely.union_all([s_below[k] if k in s_below else below.at_levels([k])[k], holes_at(z)])

    safe_top = top_allow + CLEARANCE_MM
    safe_bottom = -height - top_allow - CLEARANCE_MM

    # A cutter reaches where its holder lets it (_Holder: its stick-out below where the holder's nose clears the part, user decision
    # 2026-12-10). The top setup roughs all it reaches; the bottom setup what the top did not rough (top_removed) that is open from below;
    # the long-reach indexable cutters take only what neither roughing cutter reaches; what no cutter reaches stays in the stock model
    # (stock_model), which measures what the programs leave. Walls, floors and corners take the smallest finishing cutter that reaches,
    # from the top, else from the bottom.
    hold_top = _Holder(above, 0.0, -1.0, key)
    hold_bottom = _Holder(below, -height, 1.0, key_b)
    stock_model = _StockModel(tris, sx, sy, height, blank)
    finishers = sorted(d for d in {*END_MILLS, *LONG_REACH_MILLS} if d >= d_finish and (d <= d_rough or d in LONG_REACH_MILLS))

    def roughing_op(ops: Dict[float, Op], d: float, title: str) -> Op:
        if d not in ops:
            ops[d] = Op(planner.tool("end", d, label="" if d in END_MILLS else f"INDEXABLE END MILL D{d:g}"),
                        title if d == d_rough else f"{title} - LONG REACH D{d:g}", ROUGH_MILLING)
        return ops[d]

    corners_left = 0                 # corner-cleaning levels no corner cutter reaches from either setup
    corners_missed_mm = 0.0          # and the length of their passes

    def finishing_op(ops: Dict[float, Op], d: float, title: str) -> Op:
        if d not in ops:
            ops[d] = Op(planner.tool("finish", d), title if d == d_finish else f"{title} - LONG REACH D{d:g}", GENERAL_MILL_FINISHING)
        return ops[d]

    def cut_groups(op: Op, groups: List[Tuple[int, List[np.ndarray]]], z: float, slab_from: float, safe: float, up: float,
                   link_block: Any, pos: np.ndarray, layers: bool = True) -> np.ndarray:
        """Each stretch of paths at its REACH_STEPS row's feed; with `layers`, in as many passes through the slab from `slab_from` to z
        as the row's depth of cut takes (a long stick-out takes half the depth of cut)."""
        for k, paths in groups:
            f, a = _share(k)
            spin = _spin(k)
            passes = max(1, math.ceil(abs(slab_from - z) / max(op.tool.ap * a, 0.1) - 1e-9)) if layers and op.tool.ap > 0 else 1
            z_prev = slab_from
            for i in range(1, passes + 1):
                zi = slab_from + (z - slab_from) * i / passes
                pos = _cut_paths(op, paths, zi, safe, z_prev + up * 1.0, link_block, op.tool.feed * f, op.tool.plunge * f, pos, spin)
                z_prev = zi
        return pos

    def rough_level(hold: "_Holder", ops: Dict[float, Op], pos_of: Dict[float, np.ndarray], work: Any, sh: Any, z: float,
                    cut_z: float, slab_from: float, d: float, title: str, safe: float, link_block: Any, up: float) -> Any:
        """Rough `work` (the stock at level z, its slab from `slab_from` to `cut_z`) with a cutter of diameter d where its holder lets it
        reach: contour-parallel rings around the shadow, each stretch at its REACH_STEPS row. Returns what it roughs."""
        took = _material(hold.reachable(work, z, d))
        if took.area < 1.0:
            return shapely.Polygon()
        rd = d / 2.0
        rings = _rings(sh, rd + LEAVE_XY_MM, d * 0.5, took.buffer(rd - 0.05), took)
        groups, _lost = hold.split([p for _, p in rings], z, d)
        op = roughing_op(ops, d, title)
        pos_of[d] = cut_groups(op, groups, cut_z, slab_from, safe, up, link_block, pos_of.get(d, np.array([-rd - 5.0, -rd - 5.0])))
        return took

    def finish_level(hold: "_Holder", ops: Dict[float, Op], pos_of: Dict[float, np.ndarray], region: Any, clip_of, cover_of,
                     sh: Any, z: float, title: str, safe: float, up: float, step: float = 0.5, max_rings: int = 1) -> List[np.ndarray]:
        """Finish at level z with the smallest finishing cutter whose holder lets it reach, a bigger one where it does not; returns the
        tool-centre paths (of the smallest cutter) that no finisher reaches."""
        lost_paths: List[np.ndarray] = []
        for i, d in enumerate(finishers):
            if region.is_empty or region.area < 1.0:
                break
            rf = d / 2.0
            if i == 0:
                rings = _rings(sh, rf, d * step, clip_of(region, rf), cover_of(rf), max_rings=max_rings)
            else:
                # A bigger finisher for what the smaller ones did not reach: its passes only around that, on the shadow near it.
                x0, y0, x1, y1 = region.bounds
                pad = d + 2.0 + LEAVE_XY_MM
                sh_w = shapely.clip_by_rect(sh, x0 - pad, y0 - pad, x1 + pad, y1 + pad)
                rings = _rings(sh_w, rf, d * step, clip_of(region, rf).intersection(shapely.box(x0 - pad, y0 - pad, x1 + pad, y1 + pad)),
                               cover_of(rf).intersection(region.buffer(rf)), max_rings=max_rings)
            groups, lost = hold.split([p for _, p in rings], z, d)
            if groups:
                op = finishing_op(ops, d, title)
                pos_of[d] = cut_groups(op, groups, z, z, safe, up, sh.buffer(rf + LEAVE_XY_MM + 0.1),
                                       pos_of.get(d, np.array([-rf - 5.0, -rf - 5.0])), layers=False)
            if i == 0:
                lost_paths = lost
            if not lost:
                return []
            region = region.difference(hold.reachable(region, z, d))
        return lost_paths

    # ---- setup 1: from the top
    ops1: List[Op] = []
    face_tool = planner.tool("face", 63.0 if sy > 120 else 50.0)
    if not blank:                               # a turned blank's faces are the lathe's
        ops1.extend(_stock_face(planner, d_rough, sx, sy, 0.0, top_allow, safe_top, up=1.0))
        ops1.append(_facing(face_tool, sx, sy, 0.0, min(top_allow, STOCK_TOP_MM), safe_top, up=1.0))
    roughs: Dict[float, Op] = {}
    roughing_op(roughs, d_rough, "ROUGH Z-LEVEL")
    # Rest roughing steps down the end mills from the finishing cutter: each takes what the bigger ones could not fit into (a slot
    # narrower than the finishing cutter), as far as its holder lets it reach (2026-12-10: one cutter, and what it did not fit was taken
    # as cut).
    rest_cutters = [d for d in END_MILLS if d <= d_finish]
    rests: Dict[float, Op] = {}
    rest_paths: List[Tuple[float, float, List[Tuple[int, List[np.ndarray]]], float, Any]] = []

    # The holes along Z that are drilled (top frame: entry, radius, length, +1 from the top / -1 from the bottom): their own cycles',
    # not the rest cutters' (a D4 rest cutter milled a block's D8 holes).
    z_holes = [(top.to_local(h.entry), h.diameter / 2.0, h.depth + (h.breakthrough if h.through else 0.0), float((top.axes @ h.axis)[2]))
               for h in drilled if abs(float((top.axes @ h.axis)[2])) > 0.99]

    def drilled_at(z: float) -> Any:
        discs = [shapely.Point(float(e[0]), float(e[1])).buffer(r + 0.05) for e, r, length, up in z_holes
                 if (e[2] - length - 1e-6 <= z <= e[2] + 1e-6 if up > 0 else e[2] - 1e-6 <= z <= e[2] + length + 1e-6)]
        return shapely.union_all(discs) if discs else shapely.Polygon()

    def rest_level(hold: "_Holder", sh: Any, left: Any, z: float, cut_z: float, z_prev: float, prev_sh: Any,
                   out: List[Tuple[float, float, List[Tuple[int, List[np.ndarray]]], float, Any]]) -> Any:
        """The rest cutters' passes over `left` at level z, biggest first; returns what none of them fits into or reaches."""
        left = left.difference(drilled_at(z))

        def fitting(region: Any, rd: float, grow: float) -> Any:
            """The pieces of `region` a cutter of radius rd fits across (each grown by `grow`, the allowance it was kept off the walls
            by, first). 2026-12-11: once any piece fitted, a cutter went over every piece, tracing a short arc round each corner cusp it
            cannot enter (the corner cutter's), which doubled a part's rest time."""
            pieces = [g for g in getattr(region, "geoms", [region]) if not g.buffer(grow).buffer(-(rd - 0.01)).is_empty]
            return shapely.union_all(pieces) if pieces else shapely.Polygon()

        def cut(target: Any, d: float, leave: float) -> Any:
            """Passes of a D`d` over `target`, `leave` off the walls; returns what it leaves of `target`."""
            rd = d / 2.0
            paths = [p for _, p in _rings(sh, rd + leave, d * 0.5, target.buffer(rd + LEAVE_XY_MM - leave), target)]
            groups, _lost = hold.split(paths, z, d) if paths else ([], [])
            if groups:
                out.append((d, cut_z, groups, z_prev, prev_sh))
            # What this cutter leaves: where it does not fit, and where its holder does not let it reach.
            return _rest(target, sh, rd, leave=leave).union(target.difference(hold.reachable(target, z, d)))

        for d in rest_cutters:
            if left.is_empty or left.area < 0.5:
                break
            # The finishing cutter's own rest goes over all that is left; a smaller cutter only into the pieces it fits across (a slot
            # narrower than the bigger cutter), not into a sliver in a corner (the corner cutter's).
            target = left if d == rest_cutters[0] else fitting(left, d / 2.0, 0.0)
            if target.is_empty:
                continue
            left = left.difference(target).union(cut(target, d, LEAVE_XY_MM))
        # A slot narrower than any rest cutter and both its stock-to-leaves (a 3.5 mm groove: a D3 and 0.3 mm a side need 3.6) is slotted
        # to size by the biggest cutter that fits it (2026-12-11: the fit was measured on what was left inside the allowances, so such a
        # groove was never cut). Its fit is the slot's own width: what is left plus the allowances it was kept off the walls by.
        for d in rest_cutters:
            if left.is_empty or left.area < 0.5:
                break
            target = fitting(left, d / 2.0, LEAVE_XY_MM)
            if target.is_empty:
                continue
            left = left.difference(target).union(cut(target, d, 0.0))
        return left
    r = d_rough / 2.0
    prev = prev_stepped = 0.0
    prev_block = prev_sh = shapely.Polygon()
    rough_pos: Dict[float, np.ndarray] = {}
    top_cuts: List[Tuple[float, Any]] = []
    stepped_top = {-x for x in _step_chain([-z for z in levels], ap, None, lambda x: stock_top(-x, 0.0).difference(shadow_top(-x)).area >= 1.0)}
    for z in levels:
        sh = shadow_top(z)
        if sh.is_empty:
            continue
        # A step clears all that is open at its level, from the step above; a floor's level only what stands over the floors between it
        # and the next step down (that step cannot enter there), from the level above (step-up roughing, as CAM systems rough).
        below = max((v for v in stepped_top if v < z - 1e-9), default=None) if z not in stepped_top else None
        slab_from = prev_stepped if below is None else prev
        slab = stock_top(z, slab_from)
        work = slab.difference(sh)
        if below is not None:                   # less only what that step itself cuts
            work = work.difference(slab.difference(shadow_top(below)))
        if work.area < 1.0:
            continue
        if below is None:
            prev_stepped = z
        cut_z = z + (LEAVE_Z_MM if _near(z, floors) else 0.0)
        took = rough_level(hold_top, roughs, rough_pos, work, sh, z, cut_z, slab_from, d_rough, "ROUGH Z-LEVEL", safe_top, prev_block, 1.0)
        # Where the roughing cutter's holder keeps it out and the bottom setup cannot reach either (a cavity closed from below), the
        # long-reach indexable cutters, each where its own holder lets it.
        closed = work.difference(took).intersection(shadow_bottom(z))
        for dl in LONG_REACH_MILLS:
            if closed.area < 1.0:
                break
            t = rough_level(hold_top, roughs, rough_pos, closed, sh, z, cut_z, slab_from, dl, "ROUGH Z-LEVEL", safe_top, prev_block, 1.0)
            took, closed = took.union(t), closed.difference(t)
        if took.area >= 1.0:
            top_cuts.append((z, took))
            stock_model.from_top(took, cut_z)
        prev, prev_block = cut_z, sh.buffer(r + LEAVE_XY_MM * 0.5)
    for d in sorted(roughs):
        _retract(roughs[d], safe_top)
        ops1.append(roughs[d])

    # What the top setup has roughed at a level: every region it roughed at that level or below (a column is cleared from the face down).
    top_cuts.sort(key=lambda t: t[0])
    cum_z: List[float] = []
    cum_cut: List[Any] = []
    acc = shapely.Polygon()
    for z_l, t in top_cuts:
        # Simplified to 0.01 mm: each level's region carries the holder's buffered outlines, and the union of them all is buffered
        # again at every level below (the walls' clip, the rest): its vertices were most of a large part's time.
        acc = _simplified(acc.union(t), 0.01)
        cum_z.append(z_l)
        cum_cut.append(acc)

    def top_removed(zz: float) -> Any:
        import bisect
        i = bisect.bisect_right(cum_z, zz + 1e-6) - 1
        return cum_cut[i] if i >= 0 else shapely.Polygon()

    prev, prev_sh = 0.0, shapely.Polygon()
    # What the top's roughing took but its rest cutter does not reach (a slot too narrow for the roughing cutter, deeper than the rest
    # cutter reaches): given back to the stock, and to the bottom setup (2026-12-10: the bottom trusted the roughing's region).
    top_gone: List[Tuple[float, float, Any]] = []
    for z in rest_levels:
        sh = shadow_top(z)
        region = top_removed(z)
        if sh.is_empty or region.is_empty:
            continue
        cut_z = z + (LEAVE_Z_MM if _near(z, floors) else 0.0)
        left = _rest(region, sh, d_rough / 2.0)
        if not left.is_empty:
            gone = rest_level(hold_top, sh, left, z, cut_z, prev, prev_sh, rest_paths)
            if gone.area >= 1.0:                # what no rest cutter fits into or reaches: left in the stock, and the bottom's
                stock_model.restore(gone, cut_z, prev)
                top_gone.append((cut_z, prev, gone))
        prev, prev_sh = cut_z, sh
    rest_pos: Dict[float, np.ndarray] = {}
    for d, z, groups, z_from, above_sh in rest_paths:
        op = rests.get(d) or Op(planner.tool("end", d), "REST ROUGH Z-LEVEL" + ("" if d == d_finish else f" - D{d:g}"), ROUGH_MILLING)
        rests[d] = op
        rest_pos[d] = cut_groups(op, groups, z, z_from, safe_top, 1.0, above_sh.buffer(d / 2.0 + LEAVE_XY_MM * 0.5),
                                 rest_pos.get(d, np.array([-5.0, -5.0])))
    for d in sorted(rests, reverse=True):
        _retract(rests[d], safe_top)
        ops1.append(rests[d])

    fins: Dict[float, Op] = {}
    fin_pos: Dict[float, np.ndarray] = {}
    walls_far: List[Tuple[float, List[np.ndarray]]] = []      # wall passes the top cannot reach: the bottom's to try
    for z in wall_levels:
        sh = shadow_top(z)
        region = top_removed(z)
        if sh.is_empty or region.is_empty:
            continue
        # A wall pass runs a radius off the shadow, so only the region within two radii of the shadow meets it: clipped to that
        # before it is grown (the whole region's outline was most of a large part's time).
        lost = finish_level(hold_top, fins, fin_pos, region,
                            lambda reg, rf, sh=sh: reg.intersection(sh.buffer(2.0 * rf + 0.1, quad_segs=4)).buffer(rf - 0.05),
                            lambda rf, sh=sh: sh.buffer(rf + 1e-3), sh, z, "FINISH WALLS AND FLOORS", safe_top, 1.0)
        if lost:
            walls_far.append((z, lost))
    for zf in floors:
        sh = shadow_top(zf)
        floor = _floor_region(tris, zf, up=True)
        region = top_removed(zf)
        if floor.is_empty or sh.is_empty or region.is_empty:
            continue
        finish_level(hold_top, fins, fin_pos, floor.intersection(region), lambda reg, rf: reg.buffer(-0.01),
                     lambda rf, floor=floor: floor, sh, zf, "FINISH WALLS AND FLOORS", safe_top, 1.0, step=0.6, max_rings=400)
    for d in sorted(fins):
        _retract(fins[d], safe_top)
        ops1.append(fins[d])
    corners_far: List[Tuple[float, List[np.ndarray]]] = []    # corner passes the top cannot reach: the bottom's to try
    if d_corner:
        corners = Op(planner.tool("finish", d_corner), "REST FINISH CORNERS", CORNER_PICKING)
        pos = np.array([-5.0, -5.0])
        for z in corner_levels:
            sh = shadow_top(z)
            region = top_removed(z)
            if sh.is_empty or region.is_empty:
                continue
            paths = _corner_paths(region, sh, d_finish / 2.0, d_corner)
            if not paths:
                continue
            groups, lost = hold_top.split(paths, z, d_corner)
            pos = cut_groups(corners, groups, z, z, safe_top, 1.0, sh.buffer(d_corner / 2.0 + LEAVE_XY_MM + 0.1), pos, layers=False)
            if lost:
                corners_far.append((z, lost))
        _retract(corners, safe_top)
        ops1.append(corners)

    # ---- setup 2: from the bottom, after a flip about the X axis (planned in the top frame, the tool coming from below). It cuts what
    # the top setup did not rough (top_removed) that is open from below.
    ops2: List[Op] = []
    if not blank:
        ops2.extend(_stock_face(planner, d_rough, sx, sy, -height, top_allow, safe_bottom, up=-1.0))
        ops2.append(_facing(face_tool, sx, sy, -height, -min(top_allow, STOCK_TOP_MM), safe_bottom, up=-1.0))
    roughs2: Dict[float, Op] = {}
    roughing_op(roughs2, d_rough, "ROUGH FROM THE BOTTOM Z-LEVEL")
    rough2_pos: Dict[float, np.ndarray] = {}
    rests2: Dict[float, Op] = {}
    rest2_paths: List[Tuple[float, float, List[Tuple[int, List[np.ndarray]]], float, Any]] = []
    prev = -height
    prev_block = prev_sh = shapely.Polygon()
    fins2: Dict[float, Op] = {}
    fin2_pos: Dict[float, np.ndarray] = {}
    corners2 = Op(planner.tool("finish", d_corner), "REST FINISH CORNERS FROM THE BOTTOM", CORNER_PICKING) if d_corner else None
    corners2_paths: List[Tuple[float, List[Tuple[int, List[np.ndarray]]]]] = []

    def hidden_at(z: float, slab_low: Optional[float] = None) -> Any:
        """What the top setup left at level z (at the slab's lowest point, `slab_low`, where it left the most) that is open from below:
        what its roughing did not take, and what it took but its rest cutter does not reach."""
        low = z if slab_low is None else slab_low
        left = stock_bottom(z, slab_low).difference(top_removed(low))
        gone = [g for lo_z, hi_z, g in top_gone if lo_z - 1e-6 <= max(z, low) and hi_z + 1e-6 >= min(z, low)]
        if gone:
            left = left.union(shapely.union_all(gone))
        return left.difference(shadow_bottom(z).buffer(LEAVE_XY_MM))

    stepped_b = {round(x - height, 3) for x in _step_chain([z + height for z in levels_b], ap, None,
                                                         lambda x: hidden_at(x - height).area >= 1.0)}
    prev_stepped = -height
    for z in levels_b:
        # Step-up roughing, as from the top: a ceiling's level clears only what hangs under the ceilings between it and the next step up.
        above_z = min((v for v in stepped_b if v > z + 1e-9), default=None) if round(z, 3) not in stepped_b else None
        slab_from = prev_stepped if above_z is None else prev
        hidden = hidden_at(z, slab_from)                                       # left by the top setup, open from below
        if hidden.area < 1.0:
            continue
        sh = shadow_bottom(z)
        work = hidden if above_z is None else hidden.difference(hidden_at(above_z))
        if above_z is None:
            prev_stepped = z
        if work.area >= 1.0:
            took = rough_level(hold_bottom, roughs2, rough2_pos, work, sh, z, z, slab_from, d_rough, "ROUGH FROM THE BOTTOM Z-LEVEL",
                               safe_bottom, prev_block, -1.0)
            left = work.difference(took)
            for dl in LONG_REACH_MILLS:
                if left.area < 1.0:
                    break
                t = rough_level(hold_bottom, roughs2, rough2_pos, left, sh, z, z, slab_from, dl, "ROUGH FROM THE BOTTOM Z-LEVEL",
                                safe_bottom, prev_block, -1.0)
                took, left = took.union(t), left.difference(t)
            stock_model.from_bottom(took, z)
        finish_level(hold_bottom, fins2, fin2_pos, hidden,
                     lambda reg, rf, sh=sh: reg.intersection(sh.buffer(2.0 * rf + 0.1, quad_segs=4)).buffer(rf),
                     lambda rf, sh=sh: sh.buffer(rf + 1e-3), sh, z, "FINISH FROM THE BOTTOM", safe_bottom, -1.0)
        prev, prev_block = z, sh.buffer(r + LEAVE_XY_MM * 0.5)
    for d in sorted(roughs2):
        _retract(roughs2[d], safe_bottom)
        ops2.append(roughs2[d])

    prev, prev_sh = -height, shapely.Polygon()
    for z in rest_levels_b:
        hidden = hidden_at(z)
        if hidden.area < 1.0:
            continue
        sh = shadow_bottom(z)
        left = _rest(hidden, sh, d_rough / 2.0)
        if not left.is_empty:
            gone = rest_level(hold_bottom, sh, left, z, z, prev, prev_sh, rest2_paths)
            if gone.area >= 1.0:
                stock_model.restore(gone, prev, z)
        prev, prev_sh = z, sh
    rest_pos = {}
    for d, z, groups, z_from, below_sh in rest2_paths:
        op = rests2.get(d) or Op(planner.tool("end", d), "REST ROUGH FROM THE BOTTOM Z-LEVEL" + ("" if d == d_finish else f" - D{d:g}"), ROUGH_MILLING)
        rests2[d] = op
        rest_pos[d] = cut_groups(op, groups, z, z_from, safe_bottom, -1.0, below_sh.buffer(d / 2.0 + LEAVE_XY_MM * 0.5),
                                 rest_pos.get(d, np.array([-5.0, -5.0])))
    for d in sorted(rests2, reverse=True):
        _retract(rests2[d], safe_bottom)
        ops2.append(rests2[d])

    # The walls and corners the top setup's cutters could not reach, from below where the part leaves them open.
    for z, lost in walls_far:
        sh = shadow_bottom(z)
        for d in finishers:
            open_paths = _lines(shapely.MultiLineString([p[:, :2] for p in lost]).difference(sh.buffer(d / 2.0)))
            groups, still = hold_bottom.split(open_paths, z, d)
            if groups:
                op = finishing_op(fins2, d, "FINISH FROM THE BOTTOM")
                fin2_pos[d] = cut_groups(op, groups, z, z, safe_bottom, -1.0, sh.buffer(d / 2.0 + LEAVE_XY_MM + 0.1),
                                         fin2_pos.get(d, np.array([-5.0, -5.0])), layers=False)
            break
    for d in sorted(fins2):
        _retract(fins2[d], safe_bottom)
        ops2.append(fins2[d])
    if corners2 is not None and d_corner:
        for z in corner_levels_b:
            hidden = hidden_at(z)
            if hidden.area < 1.0:
                continue
            paths = _corner_paths(hidden, shadow_bottom(z), d_finish / 2.0, d_corner)
            if paths:
                groups, lost = hold_bottom.split(paths, z, d_corner)
                corners2_paths.append((z, groups))
                corners_left += 1 if lost else 0
                corners_missed_mm += sum(float(np.linalg.norm(np.diff(p, axis=0), axis=1).sum()) for p in lost)
        for z, lost in corners_far:
            sh = shadow_bottom(z)
            open_paths = _lines(shapely.MultiLineString([p[:, :2] for p in lost]).difference(sh.buffer(d_corner / 2.0)))
            groups, still = hold_bottom.split(open_paths, z, d_corner)
            corners2_paths.append((z, groups))
            # Left uncleaned: what neither setup reaches, and what the part closes off from below.
            missed = sum(float(np.linalg.norm(np.diff(p, axis=0), axis=1).sum()) for p in lost) \
                - sum(float(np.linalg.norm(np.diff(p, axis=0), axis=1).sum()) for _k, ps in groups for p in ps)
            corners_left += 1 if missed > 1.0 else 0
            corners_missed_mm += max(0.0, missed)
        pos = np.array([-5.0, -5.0])
        for z, groups in corners2_paths:
            pos = cut_groups(corners2, groups, z, z, safe_bottom, -1.0, shadow_bottom(z).buffer(d_corner / 2.0 + LEAVE_XY_MM + 0.1),
                             pos, layers=False)
        _retract(corners2, safe_bottom)
        ops2.append(corners2)

    # ---- edges (fix 7, user decision 2026-12-10): chamfers, countersinks and rounds up to EDGE_WIDTH_MAX_MM / EDGE_RADIUS_MAX_MM. A hole's
    # 90 degree countersink up to the spot drill's size is the spot drill's (drill_ops); each other edge is a pass of its own tool.
    edges = [e for e in edge_faces(shape, outside, top.axes)
             if not (turned and turned_face(e[0], point, z_axis)) and not in_groove(e[0]) and not lathe_made(e[0])]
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
            op = Op(planner.tool(kind, size), f"REAM D{size:g}" if kind == "ream" else f"FINE BORE D{size:g}",
                    REAMING if kind == "ream" else FINISH_BORING)
            for h in _order_holes([h for h in fine if round(h.diameter, 3) == size], plan):
                op.faces.update(h.faces)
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
        spot = Op(planner.tool("spot", 10.0), "SPOT DRILL", CENTER_DRILLING)
        sizes = sorted({round(drill_d(h), 2) for h in hs})
        ops = [spot]
        for h in _order_holes(hs, plan):
            spot.faces.update(h.faces)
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
                op = Op(planner.tool("drill", size), f"PILOT DRILL D{size:g} - 2XD", DRILLING)
                for h in _order_holes(pilots, plan):
                    op.faces.update(h.faces)
                    p = plan.to_local(h.entry)
                    op.moves.append(("drill", p[0], p[1], p[2], p[2] + down * 2.0 * drill_d(h), 0.0, safe))
                ops.append(op)
            for row in rows:
                tool = planner.tool("drill", size, depth_xd=row)
                op = Op(tool, tool.label, DRILLING)
                pecked: List[bool] = []
                for h in _order_holes([h for h in of_size if deep_drill(depth_of(h), drill_d(h))[0] == row], plan):
                    op.faces.update(h.faces)
                    p = plan.to_local(h.entry)
                    depth = depth_of(h)
                    peck = round(drill_d(h), 3) if depth > 3.0 * drill_d(h) else 0.0
                    pecked.append(peck > 0.0)
                    # From a pilot the long drill feeds down to it at rapid-like feed (the cycle's R plane is the pilot's bottom less 1 mm).
                    start = p[2] + down * (2.0 * drill_d(h) - 1.0) if depth >= DEEP_PILOT_XD * drill_d(h) else p[2]
                    op.moves.append(("drill", p[0], p[1], start, p[2] + down * depth, peck, safe))
                # Every hole of it deeper than 3 x the drill: the operation is the catalog's peck drilling.
                if pecked and all(pecked):
                    op.operation = PECKING
                ops.append(op)
        ops.extend(fine_ops(hs, plan, safe, down))
        for t in sorted({h.thread.size: h.thread for h in hs if h.thread}.values(), key=lambda t: (t.nominal, t.pitch)):
            op = Op(planner.tool("tap", t.nominal, t.pitch, f"TAP {t.size}"), f"TAP {t.size}", TAPPING)
            for h in _order_holes([h for h in hs if h.thread is t], plan):
                op.faces.update(h.faces)
                p = plan.to_local(h.entry)
                op.moves.append(("drill", p[0], p[1], p[2], p[2] + down * _tap_depth(h, t), 0.0, safe, "tap"))
            ops.append(op)
        return ops

    def ident(x: float, y: float, z: float) -> Tuple[float, float, float]:
        return x, y, z

    def to_bottom(x: float, y: float, z: float) -> Tuple[float, float, float]:
        q = bottom_frame.to_local(top.to_model(np.array([x, y, z])))
        return float(q[0]), float(q[1]), float(q[2])

    # ---- side work (fix 5, user decision 2026-12-10): what neither the top nor the bottom setup sees, or reaches (the stock model), is
    # roughed and its walls finished from the side that sees it (the dexel map, _side_cells); bores wider than the roughing cutter are milled in helices; angled holes
    # are drilled or bored in an indexed setup along their own axis (3+2).
    map_cell = max(1.0, float(np.linalg.norm(ext)) / 400.0)

    side_safe = CLEARANCE_MM
    side_work: Dict[str, Tuple[Frame, List[Op]]] = {}
    cell, centres, seen_from = _side_cells(tris, side_x, side_x + part_dims[0], side_y, side_y + part_dims[1], height,
                                           stock_model.left_at, BLANK_SIDE_CELL_MIN_MM if blank else SIDE_CELL_MIN_MM)
    side_least = BLANK_SIDE_MIN_MM3 if blank else SIDE_MIN_MM3
    # The holes' insides are their own cycles' (drilled, or bored in helices): not roughed from the side as well.
    in_hole = np.zeros(len(centres), dtype=bool)
    for h in [*[h for h in holes if abs(float((top.axes @ h.axis)[2])) < 0.5], *angled]:
        a = top.axes @ h.axis
        v = centres - top.to_local(h.entry)
        along = v @ a
        radial = np.linalg.norm(v - np.outer(along, a), axis=1)
        in_hole |= (along <= 0.5) & (along >= -h.depth - 0.5) & (radial <= h.diameter / 2.0)
    if blank and len(centres):                 # around a turned piece only its own material is there to take
        in_hole |= ~blank.inside(centres[:, 0], centres[:, 1], centres[:, 2])
    centres = centres[~in_hole]
    seen_from = {k: v[~in_hole] for k, v in seen_from.items()}
    side_axis = {"+X": top.axes[0], "-X": -top.axes[0], "+Y": top.axes[1], "-Y": -top.axes[1]}
    taken = np.zeros(len(centres), dtype=bool)

    def rough_side(name: str, axis_model: np.ndarray, mine: np.ndarray) -> None:
        """Rough and finish from one side the cells `mine` it sees; the cells it cuts are taken."""
        mine_at = np.nonzero(mine)[0]
        got = np.zeros(len(mine_at), dtype=bool)
        frame = _side_frame(top, axis_model, lo, hi)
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
        hold_s = _Holder(sh_s, 0.0, -1.0, key)
        for z in [-v for v in _stepped(min(depth_s, deepest), ap, None)]:
            band = (pts[:, 2] <= prev + cell / 2.0) & (pts[:, 2] >= z - cell / 2.0)
            centred = (pts[:, 2] <= prev) & (pts[:, 2] > z)
            if not band.any():
                prev = z
                continue
            region = shapely.union_all([shapely.box(u - cell / 2.0, v - cell / 2.0, u + cell / 2.0, v + cell / 2.0)
                                        for u, v in pts[band][:, :2]]).buffer(0.01)
            sh = sh_s.at_levels([key(z)])[key(z)]
            # The cutters, biggest first: the roughing one, then each smaller end mill, each taking what the bigger ones could not enter
            # (a side slot narrower than the roughing cutter), all where their holder lets them reach; then the long-reach indexable
            # cutters for what none of those reaches.
            cutters = [d_rough, *[m for m in END_MILLS if m < d_rough], *LONG_REACH_MILLS]
            open_space = bound.difference(sh.buffer(LEAVE_XY_MM))
            remaining = region
            swept_all = shapely.Polygon()
            for d in cutters:
                rd = d / 2.0
                if remaining.area < 1.0:
                    break
                # What a cutter of this size sweeps: the open space opened by its radius (it cannot enter a gap narrower than itself),
                # where its holder lets it reach.
                swept = hold_s.reachable(open_space.buffer(-rd).buffer(rd), z, d)
                piece = remaining.intersection(swept)
                # A smaller cutter goes in only where there is room for it to work (not a sliver at a wall: the corners' work).
                if piece.area < 1.0 or (d != cutters[0] and piece.buffer(-0.25 * d).is_empty):
                    continue
                swept_all = swept_all.union(swept)
                remaining = remaining.difference(swept)
                op = s_roughs.get(d) or Op(planner.tool("end", d, label="" if d in END_MILLS else f"INDEXABLE END MILL D{d:g}"),
                                            "ROUGH FROM THE SIDE Z-LEVEL" + ("" if d == d_rough else f" - D{d:g}"), ROUGH_MILLING)
                s_roughs[d] = op
                rings = _rings(sh, rd + LEAVE_XY_MM, d * 0.5, piece.buffer(rd - 0.05), piece)
                groups, _lost = hold_s.split([q for _, q in rings], z, d)
                s_pos[d] = cut_groups(op, groups, z, prev, side_safe, 1.0, prev_block, s_pos.get(d, np.array([-rd - 5.0, -rd - 5.0])))
                # The walls it opened, finished by the finishing cutter where its holder lets it reach, else by this cutter's twin.
                walls = [q for _, q in _rings(sh, d_finish / 2.0, d_finish * 0.5, piece.buffer(d_finish / 2.0),
                                              sh.buffer(d_finish / 2.0 + 1e-3), max_rings=1)]
                for df in ([d_finish, d] if d_finish < d else [d]):
                    if not walls:
                        break
                    groups, walls = hold_s.split(walls, z, df)
                    if groups:
                        fop = s_fins.get(df) or Op(planner.tool("finish", df), "FINISH FROM THE SIDE" + ("" if df == d_finish else f" - D{df:g}"),
                                                           GENERAL_MILL_FINISHING)
                        s_fins[df] = fop
                        s_pos[-df] = cut_groups(fop, groups, z, z, side_safe, 1.0, sh.buffer(df / 2.0 + LEAVE_XY_MM + 0.1),
                                                s_pos.get(-df, np.array([-5.0, -5.0])), layers=False)
            hit = shapely.contains_xy(swept_all, pts[centred][:, 0], pts[centred][:, 1]) if centred.any() else np.zeros(0, dtype=bool)
            stock_model.cells(centres[mine][centred][hit], cell)
            got[np.nonzero(centred)[0][hit]] = True
            prev, prev_block = z, sh.buffer(d_rough / 2.0 + LEAVE_XY_MM * 0.5)
        ops_s = [*[s_roughs[k] for k in sorted(s_roughs)], *[s_fins[k] for k in sorted(s_fins)]]
        for op in ops_s:
            _retract(op, side_safe)
        if any(op.moves for op in ops_s):
            side_work[name] = (frame, [*(side_work[name][1] if name in side_work else []), *ops_s])
        # A side takes only the cells it cut: what it sees but cannot reach (its holder, a gap too narrow) is left to the next side
        # that sees it (2026-12-10: the side seeing the most took every cell it saw, reached or not).
        taken[mine_at[got]] = True

    for name in sorted(seen_from, key=lambda k: -int(seen_from[k].sum())):
        mine = seen_from[name] & ~taken
        if int(mine.sum()) * cell ** 3 < side_least:
            continue
        rough_side(name, side_axis[name], mine)
    # What no side along X or Y cuts (behind a slanted rib, in a pocket turned between them): from the horizontal direction, turned by
    # TURN_STEP_DEG, that sees the most of it, then the next, up to TURNED_SIDES_MAX setups (an indexed 4th axis or a 5-axis table).
    turned_maps: Dict[int, Tuple[Frame, _HeightMap]] = {}
    turned_used: set = set()
    for _ in range(TURNED_SIDES_MAX):
        rest = np.nonzero(~taken)[0]
        if len(rest) * cell ** 3 < side_least:
            break
        best = None
        for turn in range(0, 360, int(TURN_STEP_DEG)):
            if turn % 90 == 0 or turn in turned_used:
                continue
            if turn not in turned_maps:
                v = top.axes.T @ np.array([math.cos(math.radians(turn)), math.sin(math.radians(turn)), 0.0])
                f = _side_frame(top, v, lo, hi)
                # Coarse: only to count what each direction sees; the side's own roughing plans on its exact shadows.
                turned_maps[turn] = (f, _HeightMap(f.to_local(tris_model.reshape(-1, 3)).reshape(-1, 3, 3),
                                                   max(cell, float(np.linalg.norm(ext)) / 150.0)))
            f, hm = turned_maps[turn]
            q = f.to_local(top.to_model(centres[rest]))
            sees = q[:, 2] > hm.highest(q[:, :2], 0.0)
            if best is None or int(sees.sum()) > int(best[1].sum()):
                best = (turn, sees)
        if best is None or int(best[1].sum()) * cell ** 3 < side_least:
            break
        turn, sees = best
        turned_used.add(turn)
        mine = np.zeros(len(centres), dtype=bool)
        mine[rest[sees]] = True
        before, cut_before, name_t = taken.copy(), stock_model.cut.copy(), f"TURNED {turn} DEG"
        rough_side(name_t, top.axes.T @ np.array([math.cos(math.radians(turn)), math.sin(math.radians(turn)), 0.0]), mine)
        # A turned setup that cuts under a cubic centimetre is not worth its setup: undone.
        if int((taken & ~before).sum()) * cell ** 3 < side_least:
            taken[:], stock_model.cut = before, cut_before
            side_work.pop(name_t, None)

    def bore_stick(depth: float, d: float, bore: float) -> float:
        """How far a cutter milling a bore sticks out of its holder: in a bore wider than the holder's nose the holder follows it down
        as far as its length (and the spindle's nose further, in a bore wider than that), else the bore's depth."""
        if holder_diameter(d) + 2.0 * HOLDER_CLEAR_MM > bore:
            return depth
        if SPINDLE_NOSE_MM + 2.0 * HOLDER_CLEAR_MM <= bore:
            return min(depth, REACH_STEPS[0][0] * d)
        return max(min(depth, REACH_STEPS[0][0] * d), depth - HOLDER_GAUGE_MM)

    def bore_ops(hs: List[Hole], frame: Frame, safe: float) -> Tuple[List[Op], List[Hole]]:
        """Bores wider than a drill, milled in helices: roughed from the centre out with the widest cutter up to 0.8 x the bore that reaches
        its depth (a core left between passes is taken by the next), then the wall finished in one helix. Returns the ops and the holes made."""
        rough_ops: Dict[float, Op] = {}
        fin_ops: Dict[float, Op] = {}
        made: List[Hole] = []
        cutters = sorted({*END_MILLS, *LONG_REACH_MILLS}, reverse=True)
        for h in hs:
            depth = h.depth + (min(h.breakthrough, 1.0) if h.through else 0.0)
            d = next((c for c in cutters if c <= 0.8 * h.diameter and reach(bore_stick(depth, c, h.diameter), c) is not None), None)
            if d is None:
                continue
            share = reach(bore_stick(depth, d, h.diameter), d)
            spin = reach_spin(bore_stick(depth, d, h.diameter), d)
            op = rough_ops.get(d) or Op(planner.tool("end", d, label="" if d in END_MILLS else f"INDEXABLE END MILL D{d:g}"),
                                        f"HELICAL BORE - ROUGH D{d:g}", ROUGH_BORING)
            rough_ops[d] = op
            op.faces.update(h.faces)
            p = frame.to_local(h.entry)
            radii, radius = [], h.diameter / 2.0 - d / 2.0 - LEAVE_XY_MM
            while True:
                radii.append(max(radius, 0.0))
                if radius - d / 2.0 <= 0.0:
                    break
                radius -= 0.6 * d
            for radius in reversed(radii):
                pitch = max(0.02 * d, min(op.tool.ap * share[1], 2.0 * math.pi * radius * math.tan(math.radians(HELIX_RAMP_DEG))))  # type: ignore[index]
                _helix(op, p[:2], radius, p[2] + 1.0, p[2] - depth, pitch, 0.6 * op.tool.feed * share[0], safe, op.tool.plunge * share[0], spin)  # type: ignore[index]
            fop = fin_ops.get(d) or Op(planner.tool("finish", d), f"HELICAL BORE - FINISH D{d:g}", FINISH_BORING)
            fin_ops[d] = fop
            fop.faces.update(h.faces)
            _helix(fop, p[:2], h.diameter / 2.0 - d / 2.0, p[2] + 1.0, p[2] - depth, 0.5 * d, fop.tool.feed * share[0], safe, fop.tool.plunge, spin)  # type: ignore[index]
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
        near = Hole(h.axis, h.entry, half, h.diameter, False, faces=h.faces)
        far = Hole(-h.axis, h.entry - h.axis * h.depth, half, h.diameter, False, faces=h.faces)
        if id(h) in precise:
            precise.update({id(near), id(far)})
        widest_c = next((c for c in sorted({*END_MILLS, *LONG_REACH_MILLS}, reverse=True) if c <= 0.8 * h.diameter), 0.0) or 1e-9
        if reach(bore_stick(half, widest_c, h.diameter), widest_c) is None:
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
    # the stepover whose cusp leaves SURFACE_RA_UM. A face is cut from every way a tool can come at it (approach): the top, the bottom, a
    # side, then an indexed setup square to it (3+2), the ones it faces best first, each taking what its balls reach of what is left
    # (2026-12-10: a face was cut only from the top or the bottom, whichever it faced, however deep). An inclined plane is faced flat with
    # the finishing end mill in an indexed setup square to it.
    approach_holders: Dict[str, Any] = {"top": hold_top, "bottom": hold_bottom}
    approach_frames: Dict[str, Frame] = {"top": top, "bottom": top}

    def tilted_name(n: np.ndarray) -> str:
        a_ = top.axes @ n
        return (f"TILTED {math.degrees(math.acos(max(-1.0, min(1.0, float(a_[2]))))):.1f} DEG, "
                f"TURNED {math.degrees(math.atan2(float(a_[1]), float(a_[0]))):.1f} DEG")


    def approach(name: str, vec: np.ndarray) -> Tuple[Frame, Any, float]:
        """A way in: its frame (tips planned in it), its holder reach (a height map's off the top and the bottom) and its safe plane."""
        if name in ("top", "bottom"):
            return top, approach_holders[name], safe_top if name == "top" else safe_bottom
        if name not in approach_frames:
            approach_frames[name] = (side_work[name][0] if name in side_work else side_frames[name][0] if name in side_frames
                                     else _side_frame(top, vec, lo, hi))
        frame = approach_frames[name]
        if name not in approach_holders:
            tris_f = frame.to_local(tris_model.reshape(-1, 3)).reshape(-1, 3, 3)
            approach_holders[name] = _MapHolder(_HeightMap(tris_f, map_cell))
        return frame, approach_holders[name], side_safe

    def approaches(n: np.ndarray, least: float = 0.05) -> List[Tuple[str, np.ndarray]]:
        """
        The ways in for a face (or a part of one) of mean normal n: the setups it looks at (by at least `least`), best first; then the
        tool tilted from the top or the bottom towards the face by TILTS_DEG (a 5-axis head in an indexed setup reaching past a lip or
        into a bore beside a wall: a 3+2 position, its own program); then one square to it.
        """
        if not np.all(np.isfinite(n)):
            return []
        ways = sorted((kv for kv in approach_dirs.items() if float(np.dot(n, kv[1])) >= least), key=lambda kv: -float(np.dot(n, kv[1])))
        if not n.any():
            return ways
        tilts: List[np.ndarray] = []
        for base in sorted((z_axis, -z_axis), key=lambda b: -float(np.dot(n, b))):
            h = n - base * float(np.dot(n, base))
            if float(np.linalg.norm(h)) < 0.05:
                continue
            # Turned to the nearest TURN_STEP_DEG: an indexed position, so faces turned alike share one setup.
            hl = top.axes @ h
            turn = round(math.degrees(math.atan2(float(hl[1]), float(hl[0]))) / TILT_TURN_STEP_DEG) * TILT_TURN_STEP_DEG
            h = top.axes.T @ np.array([math.cos(math.radians(turn)), math.sin(math.radians(turn)), 0.0])
            for deg in TILTS_DEG:
                t = math.radians(deg)
                tilts.append(base * math.cos(t) + h * math.sin(t))
        # Square to the face, on the indexed grid too (TILT_STEP_DEG tilts, TILT_TURN_STEP_DEG turns): faces turned alike share a
        # setup, and the holder's height map, instead of one each (an inclined plane is faced in its own exact setup, below).
        nl = top.axes @ n
        tilt = round(math.degrees(math.acos(max(-1.0, min(1.0, float(nl[2]))))) / TILT_STEP_DEG) * TILT_STEP_DEG
        turn = round(math.degrees(math.atan2(float(nl[1]), float(nl[0]))) / TILT_TURN_STEP_DEG) * TILT_TURN_STEP_DEG
        square = top.axes.T @ np.array([math.sin(math.radians(tilt)) * math.cos(math.radians(turn)),
                                        math.sin(math.radians(tilt)) * math.sin(math.radians(turn)), math.cos(math.radians(tilt))])
        for v in [*tilts, square]:
            v = v / float(np.linalg.norm(v))
            if float(np.dot(n, v)) >= least and all(float(np.dot(v, w)) < 0.999 for _k, w in ways):
                ways.append((tilted_name(v), v))
        return ways

    def sectors(grid: Dict[str, Any]) -> List[np.ndarray]:
        """A face's points in parts that face alike: a face wider than SECTOR_MIN_MM whose normals spread far (a ring's fillet, a bowl) in
        SECTORS parts around its centre, each with its own ways in; any other face whole."""
        ok = grid["ok"]
        nor = grid["nor"][ok]
        pts = top.to_local(grid["pos"][ok])
        mean = nor.mean(axis=0)
        span = float(np.ptp(pts[:, 0])) if len(pts) else 0.0
        span = max(span, float(np.ptp(pts[:, 1])) if len(pts) else 0.0)
        if not len(pts) or span < SECTOR_MIN_MM or float((nor @ (mean / max(float(np.linalg.norm(mean)), 1e-9))).min()) > 0.5:
            return [ok]
        c = pts[:, :2].mean(axis=0)
        ang = np.arctan2(pts[:, 1] - c[1], pts[:, 0] - c[0])
        which = np.floor((ang + math.pi) / (2.0 * math.pi) * SECTORS).astype(int) % SECTORS
        out = []
        for k in range(SECTORS):
            m = np.zeros(ok.shape, dtype=bool)
            m[ok] = which == k
            if m.any():
                out.append(m)
        return out

    surf_ops: Dict[str, Dict[Tuple[str, float], Op]] = {}
    surf_left: List[str] = []
    surf_left_mm2: List[Tuple[float, float]] = []      # (area no way in reaches, the ball that fits it): for the estimate
    surf_mm2 = 0.0
    tilted: Dict[Tuple[float, ...], List[Any]] = {}
    ap_full = min(cut["ap"] * d_rough, AP_MAX_MM)
    for face, kind, _radius in surface_faces(shape, z_axis, outside):
        if (turned and turned_face(face, point, z_axis)) or in_groove(face) or lathe_made(face):
            continue
        if kind == "plane":
            n = _plane_normal(face)
            tilted.setdefault(tuple(np.round(n, 3)), []).append(face)
            continue
        up_share, _, rho = _face_facing(face, z_axis)
        # The balls: the largest standard ball the face's curvature takes, then the long-reach indexable balls it takes too.
        first = next((b for b in BALL_NOSES if b <= 1.8 * rho), None)
        balls = [] if first is None else [first, *[b for b in LONG_REACH_BALLS if b > first and b <= 1.8 * rho]]
        grid = _face_grid(face, ball_stepover(first) / 3.0) if first is not None else None
        if grid is None:
            surf_left.append(kind)
            surf_left_mm2.append((_face_area(face), BALL_NOSES[-1]))
            continue
        ok = grid["ok"]
        left = ok.copy()
        # The roughing's terraces over the face, taken by the semi-finishing layers: a depth of cut x its share along z.
        residue = ap_full * abs(up_share)
        ways = []
        for part in sectors(grid):
            if not part.any():
                continue
            nm = grid["nor"][part].mean(axis=0)
            nm = nm / max(float(np.linalg.norm(nm)), 1e-9)
            ways.extend((name, vec, part) for name, vec in approaches(nm))
        for name, vec, part in ways:
            if not (left & part).any():
                continue
            frame, hold, safe = approach(name, vec)
            facing = part & (grid["nor"] @ vec >= 0.05)
            for ball in balls:
                todo = left & facing
                if not todo.any():
                    break
                tips = np.zeros(grid["pos"].shape)
                tips[todo] = frame.to_local(grid["pos"][todo] + (ball / 2.0) * grid["nor"][todo] - (ball / 2.0) * vec)
                rows = np.full(ok.shape, -1, dtype=int)
                rows[todo] = hold.steps(tips[todo], ball)
                if not (rows >= 0).any():
                    continue
                label = "" if ball in BALL_NOSES else f"INDEXABLE BALL NOSE D{ball:g}"
                ops = surf_ops.setdefault(name, {})
                semi = ops.get(("semi", ball)) or Op(planner.tool("ball", ball, label=label), f"SEMI-FINISH 3D SURFACES - BALL NOSE D{ball:g}",
                                                     CONTOURING)
                fin = ops.get(("fin", ball)) or Op(planner.tool("ball", ball, label=label), f"FINISH 3D SURFACES - BALL NOSE D{ball:g}",
                                                   CONTOURING)
                ops[("semi", ball)], ops[("fin", ball)] = semi, fin
                for o in (semi, fin):
                    o.faces.update(face_no(face))
                layers = max(1, int(math.ceil(max(residue - LEAVE_XY_MM, 0.0) / (0.5 * ball))))
                for k in sorted(set(rows[rows >= 0].tolist())):
                    sel = rows == k
                    # How far these points lean from square to the tool (their steepest tenth left out): a sloped surface is cut
                    # further up the ball, where its cutting speed is reached at a lower spindle speed.
                    lean = float(np.percentile(np.arccos(np.clip(grid["nor"][sel] @ vec, -1.0, 1.0)), 90.0))
                    slope = planner.ball_slope_share(ball, lean)
                    f, spin = _share(k)[0] * slope, _spin(k) * slope
                    for layer in range(layers, 0, -1):
                        passes, _ = _grid_passes(grid, vec, frame.to_local, ball_stepover(ball, 25.0), ball / 2.0,
                                                 offset=LEAVE_XY_MM + max(residue - LEAVE_XY_MM, 0.0) * (layer - 1) / layers, mask=sel)
                        _raster_moves(semi, passes, safe, planner.semi_finish_feed(semi.tool) * f, semi.tool.plunge, 3.0 * ball, spin)
                    passes, covered = _grid_passes(grid, vec, frame.to_local, ball_stepover(ball, ra_finish), ball / 2.0, mask=sel)
                    _raster_moves(fin, passes, safe, fin.tool.feed * f, fin.tool.plunge, 2.0 * ball_stepover(ball, ra_finish), spin)
                    surf_mm2 += covered
                done = rows >= 0
                stock_model.bands(top.to_local(grid["pos"][done]), ap_full, (grid["nor"][done] @ z_axis) >= 0, grid["step"])
                left &= ~done
        # A face is left, in part, when more than a sliver of it (2% of its points) no way in reaches.
        if left.sum() > 0.02 * max(int(ok.sum()), 1):
            surf_left.append(kind)
            surf_left_mm2.append((_face_area(face) * float(left.sum()) / max(int(ok.sum()), 1), first))
    for name, ops in surf_ops.items():
        ordered = [op for _k, op in sorted(ops.items(), key=lambda kv: (kv[0][0] != "semi", -kv[0][1])) if op.moves]
        if not ordered:
            continue
        for op in ordered:
            _retract(op, safe_top if name == "top" else safe_bottom if name == "bottom" else side_safe)
        if name == "top":
            ops1.extend(ordered)
        elif name == "bottom":
            ops2.extend(ordered)
        elif name in approach_dirs:
            side_work[name] = (approach_frames[name], [*(side_work[name][1] if name in side_work else []), *ordered])
        else:
            same = next((i for i, (l, _f, _o) in enumerate(indexed_programs) if l == name), None)
            if same is None:
                indexed_programs.append((name, approach_frames[name], ordered))
            else:
                indexed_programs[same][2].extend(ordered)
    for n_key, faces in sorted(tilted.items()):
        n = np.array(n_key) / np.linalg.norm(n_key)
        name = tilted_name(n)
        frame, hold, _safe = approach(name, n)
        op = Op(planner.tool("finish", d_finish), f"FACE THE INCLINED PLANE - FINISH END MILL D{d_finish:g}", FACING)
        op_r = Op(planner.tool("finish", d_rough), f"FACE THE INCLINED PLANE - FINISH END MILL D{d_rough:g}", FACING)
        for face in faces:
            grid = _face_grid(face, 0.6 * d_finish)
            passes, covered = _grid_passes(grid, n, frame.to_local, 0.6 * d_finish, 0.0) if grid is not None else ([], 0.0)
            if not passes:
                continue
            pts = np.vstack(passes)
            for d, o in ((d_finish, op), (d_rough, op_r)):
                rows = hold.steps(pts, d)
                if (rows >= 0).all():
                    f, spin = _share(int(rows.max()))[0], _spin(int(rows.max()))
                    _raster_moves(o, passes, side_safe, o.tool.feed * f, o.tool.plunge * f, 0.6 * d_finish * 1.5, spin)
                    o.faces.update(face_no(face))
                    surf_mm2 += covered
                    if grid is not None:
                        stock_model.bands(top.to_local(grid["pos"][grid["ok"]]), ap_full, (grid["nor"][grid["ok"]] @ z_axis) >= 0,
                                          grid["step"])
                    break
            else:
                surf_left.append("inclined plane")
                surf_left_mm2.append((_face_area(face), BALL_NOSES[-1]))
        ordered = [o for o in (op, op_r) if o.moves]
        if ordered:
            for o in ordered:
                _retract(o, side_safe)
            same = next((i for i, (l, _f, _o) in enumerate(indexed_programs) if l == name), None)
            if same is None:
                indexed_programs.append((name, frame, ordered))
            else:
                indexed_programs[same][2].extend(ordered)
    if surf_mm2 > 0:
        assumptions.append(f"{surf_mm2 / 100.0:,.0f} cm2 of 3D surfaces (slopes, curved floors, fillets over R{EDGE_RADIUS_MAX_MM:g}, free-form "
                           f"faces) semi-finished in layers of half the ball nose and finished to Ra {ra_finish:g} um "
                           f"({'the drawing' if ra_drawn > 0 else 'by default: no drawing finish read'}; a cusp of "
                           f"{SCALLOP_PER_RA:g} x Ra: a D12 ball steps {ball_stepover(12.0, ra_finish):.2f} mm), each from the setups it "
                           "faces or one square to it, as far as each ball's holder lets it reach; inclined planes faced flat in a setup "
                           "square to them")

    # The other edges: a 90 degree chamfer mill along each chamfer's middle (passed again for each EDGE_LEG_MM it is wide), a corner
    # rounding end mill along each round, from the first way in its holder lets it reach (the top, the bottom, a side within 60 degrees
    # of the edge's face, best facing first, then an indexed setup square to it). An inside fillet is the finishing end mill's corner
    # radius: no pass of its own.
    edge_ops: Dict[str, Dict[Tuple[str, float], Op]] = {}
    edge_frames = approach_frames
    slow_feed = REACH_STEPS[-1][1] * REACH_STEPS[-1][2]      # a cutter's feed share at its slowest reach step: the estimates' rate
    # The edges no way in reaches, by kind: how many, and their minutes at their tool's slowest reach step (the estimate). A chamfer
    # and a round are different operations of the catalog, so each is estimated under its own.
    edge_left: Dict[str, List[float]] = {"chamfer": [0, 0.0], "round": [0, 0.0]}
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
        facing = approaches(n, least=0.5)
        best = None
        for name, vec in facing:
            frame, hold, _safe = approach(name, vec)
            passes, _ = _grid_passes(grid, vec, frame.to_local, grid["step"], 0.0)
            if not passes:
                continue
            pts = np.vstack(passes)
            for d in sizes:
                if d < need:
                    continue
                rows = hold.steps(pts, d)
                if (rows >= 0).all():
                    best = (name, passes, d, int(rows.max()))
                    break
            if best is not None:
                break
        if best is None:
            d_e = next((d for d in sizes if d >= need), sizes[-1])
            passes_e = max(1, math.ceil(w / EDGE_LEG_MM)) if kind == "chamfer" else 1
            left_of_kind = edge_left["chamfer" if kind == "chamfer" else "round"]
            left_of_kind[0] += 1
            left_of_kind[1] += _face_area(face) / max(w, 0.1) * passes_e / (planner.rates("finish", d_e).feed * slow_feed)
            continue
        name, passes, d_e, row = best
        f, spin = _share(row)[0], _spin(row)
        label = f"CHAMFER MILL D{d_e:g} 90 DEG" if kind == "chamfer" else f"CORNER ROUNDING END MILL R{w:g} D{d_e:g}"
        title = (f"CHAMFER EDGES - CHAMFER MILL D{d_e:g}" if kind == "chamfer" else f"ROUND EDGES - CORNER ROUNDING R{w:g}")
        ops_e = edge_ops.setdefault(name, {})
        op = ops_e.get((title, d_e)) or Op(planner.tool("finish", d_e, label=label), title, CHAMFER_MILLING if kind == "chamfer" else ROUNDING)
        ops_e[(title, d_e)] = op
        op.faces.update(face_no(face))
        safe = safe_top if name == "top" else safe_bottom if name == "bottom" else side_safe
        times = max(1, int(math.ceil(w / EDGE_LEG_MM - 1e-9))) if kind == "chamfer" else 1
        _raster_moves(op, passes * times, safe, op.tool.feed * f, op.tool.plunge * f, 2.0 * d_e, spin)
        edge_count[kind] += 1
        edge_mm[kind] += sum(float(np.linalg.norm(np.diff(q, axis=0), axis=1).sum()) for q in passes)
    # Undercut grooves: a dovetail mill along each wall's foot, from the setup that looks at the groove's floor, the passes a side the
    # reference data gives for the groove's depth on the cutter's neck (cam/undercut_groove.py). The head goes in at the hole drawn on
    # the groove where the mouth is narrower than it.
    grooves_left: List[str] = []
    grooves_cut: List[str] = []
    for g in grooves:
        name, cutter = tool_direction(g, approach_dirs) or tilted_name(g.direction), dovetail_cutter(g)
        what = (f"an undercut groove {g.depth:.2f} mm deep, {g.mouth:.2f} mm across its mouth and {g.undercut:.2f} mm under each wall "
                f"({g.length:,.0f} mm of wall)")
        if cutter is None:
            grooves_left.append(what + ": no dovetail mill goes in (its mouth, and any hole on it, is narrower than the head it needs)")
            continue
        head, _teeth, neck = cutter
        frame, hold, safe = approach(name, g.direction)
        paths = [frame.to_local(q) for q in cutter_paths(g, head)]
        if (hold.steps(np.vstack(paths), head) < 0).any():
            grooves_left.append(what + ": the dovetail mill's holder does not clear the part there")
            continue
        times = passes_a_side(g.depth, neck)
        title = f"FINISH DOVETAIL MILLING - DOVETAIL MILL D{head:g}"
        ops_e = edge_ops.setdefault(name, {})
        op = ops_e.get((title, head)) or Op(planner.tool("dovetail", head, label=f"DOVETAIL MILL D{head:g} NECK D{neck:.2f}", neck=neck), title,
                                            FINISH_DOVETAIL_MILLING)
        ops_e[(title, head)] = op
        op.faces.update(int(f) for f in g.faces)
        # In at the hole on the groove (or the first wall), then wall after wall, the nearest next, each passed `times` times to and fro.
        at = frame.to_local(g.entry_point) if g.entry_point is not None else paths[0][0]
        passes: List[np.ndarray] = []
        while paths:
            k = min(range(len(paths)), key=lambda j: min(float(np.linalg.norm(paths[j][0] - at)), float(np.linalg.norm(paths[j][-1] - at))))
            q = paths.pop(k)
            if float(np.linalg.norm(q[-1] - at)) < float(np.linalg.norm(q[0] - at)):
                q = q[::-1]
            passes.extend(q if n % 2 == 0 else q[::-1] for n in range(times))
            at = passes[-1][-1]
        _raster_moves(op, passes, safe, op.tool.feed * CUT_EFFICIENCY, op.tool.plunge, 2.0 * head)
        grooves_cut.append(f"{g.length / 1000.0:.2f} m of wall {g.depth:.2f} mm deep with a D{head:g} dovetail mill on a D{neck:.2f} neck, "
                           f"{times} passes a side, entered " + (f"at the D{g.entry:.2f} hole on the groove" if g.entry_point is not None
                                                                else "through its mouth"))
    if grooves_cut:
        assumptions.append(f"{len(grooves_cut)} undercut (dovetail) grooves cut by Finish Dovetail Milling, at the reference data's cutting "
                           f"speed, feed per tooth for the neck and passes for the depth on the neck, {CUT_EFFICIENCY:.0%} of the path "
                           "cutting: " + "; ".join(grooves_cut))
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
                moves = [(m[0], m[1], m[2], m[3], min(planner.max_feed, m[4] / FINISH_FZ), *m[5:]) if m[0] == "feed" and len(m) > 4 else m
                         for m in op.moves]
                out.append(Op(op.tool, "SEMI-" + op.label, op.operation, moves, set(op.faces)))
            out.append(op)
        return out

    programs = []
    title_top = "SETUP 1 - TOP"
    ops_top = semi(ops1) + drill_ops(hole_ops["top"], top, top, safe_top) + fine_top + edge_lists.get("top", [])
    programs.append({"name": title_top, "frame": "top", "axis": _approach(top), "gcode": _emit(1, title_top, top, ops_top, ident),
                     "operations": _stated(ops_top)})
    if any(op.moves for op in ops2[1:]) or bottom_hole_ops or top_allow > 0 or edge_lists.get("bottom") or fine_bottom:
        title = "SETUP 2 - BOTTOM, FLIPPED"
        ops_bottom = semi(ops2) + bottom_hole_ops + fine_bottom + edge_lists.get("bottom", [])
        programs.append({"name": title, "frame": "bottom", "axis": _approach(bottom_frame),
                         "gcode": _emit(2, title, bottom_frame, ops_bottom, to_bottom), "operations": _stated(ops_bottom)})
    n = len(programs)
    side_names = {k for k in edge_lists if k in ("+X", "-X", "+Y", "-Y")}
    for name in sorted({*side_frames, *side_work, *side_names}):
        frame = side_work[name][0] if name in side_work else side_frames[name][0] if name in side_frames else edge_frames[name]
        ops_n = [*semi(side_work[name][1] if name in side_work else []),
                 *(drill_ops(side_frames[name][1], frame, frame, side_safe) if name in side_frames else []),
                 *edge_lists.get(name, [])]
        n += 1
        title = f"SETUP {n} - SIDE {name}"
        programs.append({"name": title, "frame": f"side {name}", "axis": _approach(frame), "gcode": _emit(n, title, frame, ops_n, ident),
                         "operations": _stated(ops_n)})
    for label, frame, ops_i in indexed_programs:
        n += 1
        title = f"SETUP {n} - INDEXED, {label}"
        programs.append({"name": title, "frame": "indexed", "axis": _approach(frame), "gcode": _emit(n, title, frame, ops_i, ident),
                         "operations": _stated(ops_i)})

    to_remove = max(stock_mm3 - part_mm3, 1e-9)
    # What the programs leave (the faced allowances are outside the stock model, so counted as reached), measured on the stock model: every drilled and bored hole cleared, then what no cut marked.
    for h in [*drilled, *bored, *angled_made]:
        stock_model.cylinder(top.to_local(h.entry), top.axes @ h.axis, h.diameter / 2.0, h.depth + (h.breakthrough if h.through else 0.0))
    for group in made_elsewhere or []:          # another process makes these: their volume is not left to these programs
        mine = np.isin(face_of, list(group))
        if mine.any():
            stock_model.prism(top.to_local(tris_model[mine].reshape(-1, 3)))
    if made_elsewhere:
        assumptions.append(f"{len(made_elsewhere)} features are made by another process of the part's route (wire EDM, keyway "
                           "broaching): not cut or estimated by these programs")
    left_mm3 = min(stock_model.uncut_mm3(), to_remove)
    reached = max(0.0, to_remove - left_mm3)
    unreached_pct = round(100.0 * max(0.0, to_remove - reached) / to_remove, 1)
    where_left = stock_model.where()
    where_left = f" ({where_left})" if where_left else ""
    assumptions.append(f"what the programs leave is measured on a stock model of {stock_model.g:.1f} mm voxels that each planned cut "
                       f"clears: {left_mm3 / 1000.0:,.1f} cm3 left ({100.0 * left_mm3 / to_remove:.1f}% of the material to remove)")
    if unreached_pct >= 2.0:
        warnings.append(f"about {unreached_pct:g}% of the material to remove is not reached by these setups{where_left}: no cutter's "
                        "holder lets it reach there from the top, the bottom or a side")
    if corners_left and d_corner:
        warnings.append(f"inside corners more than {REACH_MAX_XD * d_corner:g} mm ({REACH_MAX_XD:g} x its diameter) below where the "
                        f"D{d_corner:g} corner cutter's holder clears the part, from the top and from the bottom: not cleaned, left for "
                        "a longer tool or EDM")
    big_side = [h for h in big_side if all(h is not b for b in bored)]
    if big_side:
        warnings.append(f"{len(big_side)} side bores wider than the roughing cutter are deeper than any cutter reaches: not generated")
    skew -= len(angled_made)
    if skew:
        warnings.append(f"{skew} angled holes no indexed setup reaches: not generated")
    tapped = [h for h in [*drilled, *angled_made] if h.thread]
    drilled_ids = {id(h) for h in drilled}
    made_ids = drilled_ids | {id(h) for h in angled_made}
    milled_threads = [h for h in [*holes, *angled] if h.thread and id(h) not in made_ids]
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

    # What these programs leave uncut, each in a few words: the backend shows them as work not costed (user decision 2026-12-10), unless
    # it is estimated below (user decision 2026-12-11, "Estimate them": what a cutter fits, at its slowest reach step on an extended
    # holder; an inside corner tighter than the smallest cutter by sinker EDM). Each estimate: what, minutes, "mill" or "edm", its basis.
    not_generated: List[str] = []
    estimated: List[Dict[str, Any]] = []
    slow = f"at the slowest reach step ({REACH_MAX_XD:g} x D, {slow_feed:.0%} of the feed) on an extended holder"

    def estimate(what: str, minutes: float, process: str, basis: str, face_ids: Sequence[int] = (),
                 wire: Optional[Dict[str, Any]] = None, operation: str = "") -> None:
        """`face_ids`: the model's faces the work is on, where it is of faces (the part's view lights them). `wire`: the cut a wire
        EDM makes of it (_wire_cuts), for the wire machine's own table to time. `operation`: the catalog's operation a milled
        estimate is (cam/catalog.py), as a planned operation states its own: milling that is estimated is costed under the same
        operation as milling that is cut. An EDM's burn is another machine's work and states none."""
        if process == "mill" and not operation:
            raise ValueError(f"a milling estimate must say which catalog operation it is: {what}")
        if round(minutes, 2) > 0.0:     # nothing to make is no estimate: a line of no time reads as work that could not be costed
            estimated.append({"what": what, "minutes": round(minutes, 2), "process": process, "basis": basis,
                              **({"operation": operation} if operation else {}),
                              **({"face_ids": sorted(face_ids)} if face_ids else {}), **({"wire": wire} if wire else {})})

    if unreached_pct >= 2.0:
        what = f"{unreached_pct:g}% of the material to remove, which these setups do not reach{where_left}"
        mill_min, edm_mm3, parts = 0.0, 0.0, []
        for d_fit, share in stock_model.fits(END_MILLS, SMALL_MILLS, REACH_MAX_XD):
            v = share * left_mm3
            if d_fit is None:
                edm_mm3 += v
                continue
            t = planner.rates("end", d_fit)
            mill_min += v / max(t.ap * REACH_STEPS[-1][3] * t.ae * t.feed * slow_feed, 1e-9)
            parts.append(f"{v / 1000.0:,.1f} cm3 with a D{d_fit:g}")
        if parts:
            estimate(what, mill_min, "mill", "roughed " + ", ".join(parts) + f" (the cutter that fits the space around it) {slow}",
                     operation=ROUGH_MILLING)
        if edm_mm3 > 0.0:
            estimate(f"{edm_mm3 / 1000.0:,.2f} cm3 of it in spaces narrower than the smallest end mill (D{SMALL_MILLS[-1]:g}), or "
                     f"deeper than a small one reaches ({REACH_MAX_XD:g} x its diameter)",
                     edm_mm3 / EDM_BURN_MM3_MIN, "edm", f"burned by an EDM electrode at {EDM_BURN_MM3_MIN:g} mm3/min (the reference's "
                     "EDM Electrode Burn rate; the electrode not included)")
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
    not_generated.extend(grooves_left)
    r_c = END_MILLS[-1] / 2.0
    tight = [c for c in inside_corners if _tighter_than_any_cutter(c[0])]
    # A corner open at both ends is a wire EDM's cut (the wire is threaded through the opening): the wire machine's own table times
    # it. One closed at an end (a pocket's floor) is a sinker EDM's.
    wired = _wire_cuts(shape, z_axis, [f for _r, _l, f in tight], r_c, outside) if tight else {"paths": {}, "starts": 0}
    for corners, wire in (([c for c in tight if c[2] in wired["paths"]], True), ([c for c in tight if c[2] not in wired["paths"]], False)):
        if not corners:
            continue
        # What the smallest cutter leaves in each: the corner's square less its quarter circle, between its radius and the corner's.
        mm3 = sum((1.0 - math.pi / 4.0) * (r_c * r_c - rc * rc) * length for rc, length, _f in corners)
        what = (f"inside corners of R{min(r for r, _l, _f in corners):.2f}, tighter than the smallest cutter ({len(corners)} corners, "
                f"{sum(length for _r, length, _f in corners):,.0f} mm long)")
        if wire:
            cuts: Dict[Tuple[float, float], int] = {}
            for _r, length, f in corners:
                key = (round(wired["paths"][f], 2), round(length, 1))
                cuts[key] = cuts.get(key, 0) + 1
            estimate(what + ", open at both ends", mm3 / EDM_BURN_MM3_MIN, "edm",
                     f"wire EDM: the wire, threaded through {wired['starts']} opening{'' if wired['starts'] == 1 else 's'}, cuts each "
                     f"corner where the D{END_MILLS[-1]:g} leaves it, through its whole length. Timed on the wire machine's own table; "
                     f"where it has none, as the {mm3:,.0f} mm3 left in them at {EDM_BURN_MM3_MIN:g} mm3/min (the reference's burn rate)",
                     [f for _r, _l, f in corners],
                     {"cuts": [{"path_mm": path, "thickness_mm": thick, "count": n} for (path, thick), n in sorted(cuts.items())],
                      "starts": wired["starts"]})
        else:
            # Closed at an end: a small end mill's where one as tight as the corner reaches its whole length, an electrode's burn
            # where none does.
            milled = [(c, d) for c in corners for d in [next((m for m in SMALL_MILLS if m / 2.0 <= c[0] + 1e-3 and c[1] <= REACH_MAX_XD * m),
                                                             None)] if d]
            burned = [c for c in corners if all(c is not m for m, _d in milled)]
            left = lambda group: sum((1.0 - math.pi / 4.0) * (r_c * r_c - rc * rc) * length for rc, length, _f in group)   # noqa: E731
            if milled:
                mins = 0.0
                for d in sorted({d for _c, d in milled}):
                    t = planner.rates("end", d)
                    mins += left([c for c, m in milled if m == d]) / max(t.ap * REACH_STEPS[-1][3] * t.ae * t.feed * slow_feed, 1e-9)
                sizes = ", ".join(f"D{d:g}" for d in sorted({d for _c, d in milled}, reverse=True))
                estimate(f"inside corners of R{min(c[0] for c, _d in milled):.2f}, tighter than the D{END_MILLS[-1]:g} "
                         f"({len(milled)} corners, {sum(c[1] for c, _d in milled):,.0f} mm long)", mins, "mill",
                         f"the {left([c for c, _d in milled]):,.0f} mm3 the D{END_MILLS[-1]:g} leaves in them, milled by the small end "
                         f"mill as tight as each corner ({sizes}) {slow}", [c[2] for c, _d in milled], operation=CORNER_PICKING)
            if burned:
                estimate(f"inside corners of R{min(c[0] for c in burned):.2f}, tighter than the smallest end mill that reaches them "
                         f"({len(burned)} corners, {sum(c[1] for c in burned):,.0f} mm long)", left(burned) / EDM_BURN_MM3_MIN, "edm",
                         f"an EDM electrode's burn of the {left(burned):,.0f} mm3 the D{END_MILLS[-1]:g} leaves in them, at "
                         f"{EDM_BURN_MM3_MIN:g} mm3/min (the reference's EDM Electrode Burn rate; the electrode not included)",
                         [c[2] for c in burned])
    if surf_left:
        # What is left is cut at the ball's whole diameter: its slope is not known where no way in was planned.
        mins = sum(a / (ball_stepover(b, ra_finish) * planner.rates("ball", b).feed * planner.ball_slope_share(b, math.pi / 2.0) * slow_feed)
                   for a, b in surf_left_mm2)
        area = sum(a for a, _b in surf_left_mm2)
        estimate(f"{len(surf_left)} 3D surfaces, in part, that no ball nose reaches from any setup or tilt, or tighter than one fits",
                 mins, "mill", f"{area:,.0f} mm2 finished by the ball nose that fits its curvature (D{BALL_NOSES[-1]:g} where none "
                 f"does) at the finish's stepover {slow}", operation=CONTOURING)
    for edge_kind_left, (count, mins) in edge_left.items():
        if count:
            estimate(f"{int(count)} {'chamfers' if edge_kind_left == 'chamfer' else 'rounds'} that no edge tool reaches from any setup or tilt",
                     mins, "mill", f"their length with the edge tool their size needs {slow}",
                     operation=CHAMFER_MILLING if edge_kind_left == "chamfer" else ROUNDING)
    if corners_left and d_corner:
        estimate(f"inside corners the D{d_corner:g} corner cutter cannot reach: more than {REACH_MAX_XD * d_corner:g} mm below where "
                 "its holder clears the part", corners_missed_mm / (planner.rates("finish", d_corner).feed * slow_feed), "mill",
                 f"{corners_missed_mm:,.0f} mm of corner passes with the D{d_corner:g} {slow}", operation=CORNER_PICKING)

    return {
        "version": VERSION,
        "material_group": group,
        # Each cutting figure with what it rests on: the reference workbook, a tool maker's table, or an assumption.
        "cutting_sources": cutting_sources,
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
        "estimated": estimated,
        "not_generated": not_generated,
        # The tapped holes on a turned part's axis, which these programs drill and tap: the lathe leaves them solid.
        **({"axis_tapped": [{"entry": [float(v) for v in h.entry], "far": [float(v) for v in h.entry - h.axis * h.depth],
                             "diameter": float(h.diameter)} for h in on_axis_tapped],
            # ... and those too wide for a tap, which the lathe bores and thread-turns.
            "axis_threaded": [{"entry": [float(v) for v in h.entry], "far": [float(v) for v in h.entry - h.axis * h.depth],
                               "diameter": float(h.diameter), "size": h.thread.size, "nominal": float(h.thread.nominal),
                               "pitch": float(h.thread.pitch), "length": h.thread.length}
                              for h in axis_threaded if h.thread is not None]} if turned else {}),
    }



# ------------------------------------------------------------------------------------------------------------- side and indexed work

SIDE_CELL_MIN_MM = 3.0         # the side map's finest cell
SIDE_MIN_MM3 = 1000.0          # what a side sees and is under this is not worth a setup
# Around a turned piece (TurnedBlank) what is left for a side is a feature by itself (a flat, a slot, a keyway: a few mm deep), so the
# map is finer and a side is set up for less.
BLANK_SIDE_CELL_MIN_MM = 1.0
BLANK_SIDE_MIN_MM3 = 50.0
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


def _side_cells(tris: np.ndarray, x0: float, x1: float, y0: float, y1: float, height: float,
                left: Optional[Callable[[np.ndarray], np.ndarray]] = None,
                finest: float = SIDE_CELL_MIN_MM) -> Tuple[float, np.ndarray, Dict[str, np.ndarray]]:
    """
    The material around the part (inside its box, top frame) the sides are to take, and the sides that see it: the cell size, the
    cells' centres (n, 3), and for each side (+X, -X, +Y, -Y) which of them a tool reaches straight from it. That is what neither the
    top nor the bottom setup sees, and, given `left` (what the top and bottom programs leave, from the stock model), what they see but
    do not reach: a tall part's walls below where the spindle fits (2026-12-10: it was left to no setup). Rays (no cutter width): the
    cutters' own reach and fit are the side setups' to check.
    """
    g = float(np.clip(((x1 - x0) * (y1 - y0) * height / SIDE_CELLS) ** (1.0 / 3.0), finest, SIDE_CELL_MAX_MM))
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
    if left is not None:
        seen = ~inside & seen_z
        if seen.any():
            hidden[seen] = left(np.stack([X[seen], Y[seen], Z[seen]], axis=1))
    sides = {"+X": X > x_hi[None, :, :], "-X": X < x_lo[None, :, :], "+Y": Y > y_hi[:, None, :], "-Y": Y < y_lo[:, None, :]}
    centres = np.stack([X[hidden], Y[hidden], Z[hidden]], axis=1)
    return g, centres, {k: v[hidden] for k, v in sides.items()}


STOCK_MODEL_CELLS = 2_000_000  # the voxels the material to remove is measured in (their size follows, held to the two limits below)
STOCK_MODEL_MIN_MM = 0.5
STOCK_MODEL_MAX_MM = 8.0


class _StockModel:
    """
    The material to remove, as voxels of the top frame over the stock less its faced allowances (z from -height to 0), each marked as
    the plan cuts it: the roughing from the top clears the columns of what it roughs above its level, the bottom setup's below its level,
    the side setups their cells, drills and bores their cylinders, the 3D surface passes the terraces the Z-level roughing leaves over
    them. What stays unmarked at the end is what the programs leave: one measure for every setup, so a gap between two setups' plans
    shows here instead of hiding in a sum of their own estimates. A voxel next to the part is only partly air and counts at half.
    """

    def __init__(self, tris: np.ndarray, sx: float, sy: float, height: float, blank: Optional[TurnedBlank] = None):
        """`blank`: the stock is a turned piece, not the whole box: only its material is to remove."""
        shapely = _shapely()
        g = float(np.clip((sx * sy * max(height, 1e-6) / STOCK_MODEL_CELLS) ** (1.0 / 3.0), STOCK_MODEL_MIN_MM, STOCK_MODEL_MAX_MM))
        self.g = g
        self.gx = np.arange(g / 2.0, sx, g)
        self.gy = np.arange(g / 2.0, sy, g)
        self.gz = np.arange(-height + g / 2.0, 0.0, g)
        if not len(self.gz):
            self.gz = np.array([-height / 2.0])
        _lo, _hi, runs = _dexel(tris, 2, self.gx, self.gy)
        inside = np.zeros((len(self.gx), len(self.gy), len(self.gz)), dtype=bool)
        for (i, j), pairs in runs.items():
            for a, b in pairs:
                inside[i, j, (self.gz >= a) & (self.gz <= b)] = True
        self.air = ~inside
        self.free = ~inside       # not the part: stock to remove, or the open space round a turned piece and in its bore
        if blank is not None:
            gx, gy, gz = np.meshgrid(self.gx, self.gy, self.gz, indexing="ij")
            self.air &= blank.inside(gx, gy, gz)
        near = np.zeros_like(inside)
        for ax in range(3):
            for step in (1, -1):
                near |= np.roll(inside, step, axis=ax) & self._not_wrapped(ax, step, inside.shape)
        self.edge = self.air & near
        self.cut = np.zeros_like(inside)
        X, Y = np.meshgrid(self.gx, self.gy, indexing="ij")
        self._x, self._y = X.ravel(), Y.ravel()
        self._shapely = shapely

    @staticmethod
    def _not_wrapped(ax: int, step: int, shape: Tuple[int, ...]) -> np.ndarray:
        """A mask that drops the slice np.roll wrapped around."""
        m = np.ones(shape, dtype=bool)
        idx = [slice(None)] * 3
        idx[ax] = 0 if step > 0 else -1           # type: ignore[call-overload]
        m[tuple(idx)] = False
        return m

    def _columns(self, region: Any) -> np.ndarray:
        if region is None or region.is_empty:
            return np.zeros((len(self.gx), len(self.gy)), dtype=bool)
        return self._shapely.contains_xy(region, self._x, self._y).reshape(len(self.gx), len(self.gy))

    def from_top(self, region: Any, z: float) -> None:
        """The top setup roughs `region` down to level z: every voxel of those columns at or above z."""
        cols = self._columns(region)
        ks = self.gz >= z - 0.25 * self.g
        if cols.any() and ks.any():
            self.cut[:, :, ks] |= cols[:, :, None]

    def from_bottom(self, region: Any, z: float) -> None:
        """The bottom setup roughs `region` up to level z."""
        cols = self._columns(region)
        ks = self.gz <= z + 0.25 * self.g
        if cols.any() and ks.any():
            self.cut[:, :, ks] |= cols[:, :, None]

    def restore(self, region: Any, z_lo: float, z_hi: float) -> None:
        """What a cut was taken to clear but no cutter reaches, between two levels: left in the stock."""
        cols = self._columns(region)
        ks = (self.gz >= z_lo - 0.25 * self.g) & (self.gz <= z_hi + 0.25 * self.g)
        if cols.any() and ks.any():
            self.cut[:, :, ks] &= ~cols[:, :, None]

    def _index(self, pts: np.ndarray) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        i = np.floor(pts[:, 0] / self.g).astype(int)
        j = np.floor(pts[:, 1] / self.g).astype(int)
        k = np.floor((pts[:, 2] - (self.gz[0] - self.g / 2.0)) / self.g).astype(int)
        ok = (i >= 0) & (i < len(self.gx)) & (j >= 0) & (j < len(self.gy)) & (k >= 0) & (k < len(self.gz))
        return i, j, k, ok

    def cells(self, centres: np.ndarray, size: float) -> None:
        """Cells of `size` around `centres` (top frame) that a side setup clears."""
        if not len(centres):
            return
        # Every voxel whose centre is in a cell's cube (cubes side by side tile with no voxel between them; 2026-12-10: offsets from
        # the cube's centre in whole voxels left a lattice of voxels uncut when the cell was not a whole number of voxels).
        first = np.array([self.gx[0], self.gy[0], self.gz[0]])
        lo_i = np.ceil((centres - size / 2.0 - first) / self.g - 1e-9).astype(int)
        hi_i = np.floor((centres + size / 2.0 - first) / self.g + 1e-9).astype(int)
        span = int((hi_i - lo_i).max()) + 1
        dims = np.array([len(self.gx), len(self.gy), len(self.gz)])
        for di in range(span):
            for dj in range(span):
                for dk in range(span):
                    idx = lo_i + np.array([di, dj, dk])
                    ok = np.all((idx <= hi_i) & (idx >= 0) & (idx < dims), axis=1)
                    self.cut[idx[ok, 0], idx[ok, 1], idx[ok, 2]] = True

    def prism(self, pts: np.ndarray) -> None:
        """A feature another process makes, given the points of its faces (top frame): the voxels inside their outline seen along Z,
        between their lowest and highest point (a slot through a wall is that prism)."""
        shapely = _shapely()
        outline = shapely.MultiPoint(pts[:, :2]).convex_hull.buffer(self.g / 2.0)
        x0, y0, x1, y1 = outline.bounds
        ii = np.nonzero((self.gx >= x0) & (self.gx <= x1))[0]
        jj = np.nonzero((self.gy >= y0) & (self.gy <= y1))[0]
        kk = np.nonzero((self.gz >= pts[:, 2].min() - self.g / 2.0) & (self.gz <= pts[:, 2].max() + self.g / 2.0))[0]
        if not (len(ii) and len(jj) and len(kk)):
            return
        X, Y = np.meshgrid(self.gx[ii], self.gy[jj], indexing="ij")
        inside = shapely.contains_xy(outline, X, Y)
        self.cut[np.ix_(ii, jj, kk)] |= inside[:, :, None]

    def cylinder(self, entry: np.ndarray, axis: np.ndarray, radius: float, depth: float) -> None:
        """A drilled or bored hole (top frame): from its entry along -axis for its depth."""
        a = axis / max(float(np.linalg.norm(axis)), 1e-12)
        far = entry - a * depth
        lo = np.minimum(entry, far) - radius - self.g
        hi = np.maximum(entry, far) + radius + self.g
        ii = np.nonzero((self.gx >= lo[0]) & (self.gx <= hi[0]))[0]
        jj = np.nonzero((self.gy >= lo[1]) & (self.gy <= hi[1]))[0]
        kk = np.nonzero((self.gz >= lo[2]) & (self.gz <= hi[2]))[0]
        if not (len(ii) and len(jj) and len(kk)):
            return
        X, Y, Z = np.meshgrid(self.gx[ii], self.gy[jj], self.gz[kk], indexing="ij")
        v = np.stack([X - entry[0], Y - entry[1], Z - entry[2]], axis=-1)
        along = -(v @ a)
        radial = np.linalg.norm(v + along[..., None] * a, axis=-1)
        inside = (along >= -0.5 * self.g) & (along <= depth + 0.5 * self.g) & (radial <= radius + 0.25 * self.g)
        sub = self.cut[np.ix_(ii, jj, kk)]
        self.cut[np.ix_(ii, jj, kk)] = sub | inside

    def bands(self, pts: np.ndarray, thickness: float, up: np.ndarray, size: float = 0.0) -> None:
        """The terraces over surface points (top frame), each standing for a `size` square of the surface: `thickness` of the columns
        over that square above (up True) or below the point (2026-12-10: only the point's own column, a lattice between the passes)."""
        if not len(pts) or thickness <= 0:
            return
        n = int(math.ceil(thickness / self.g))
        m = max(0, int(math.ceil(size / 2.0 / self.g)))
        offs = np.array([(di, dj) for di in range(-m, m + 1) for dj in range(-m, m + 1)
                         if max(abs(di), abs(dj)) * self.g <= size / 2.0 + self.g / 2.0])
        i, j, k, _ok = self._index(pts)
        # Each point's square of columns, once per (column, start, way): points of a fine grid share most of them.
        cols = np.stack([(i[:, None] + offs[None, :, 0]).ravel(), (j[:, None] + offs[None, :, 1]).ravel(),
                         np.repeat(k, len(offs)), np.repeat(np.asarray(up, dtype=int), len(offs))], axis=1)
        cols = np.unique(cols, axis=0)
        ci, cj, ck, cu = cols[:, 0], cols[:, 1], cols[:, 2], cols[:, 3].astype(bool)
        inside = (ci >= 0) & (ci < len(self.gx)) & (cj >= 0) & (cj < len(self.gy))
        ci, cj, ck, cu = ci[inside], cj[inside], ck[inside], cu[inside]
        for t in range(0, n + 1):
            kt = np.where(cu, ck + t, ck - t)
            good = (kt >= 0) & (kt < len(self.gz))
            self.cut[ci[good], cj[good], kt[good]] = True

    def left_at(self, pts: np.ndarray) -> np.ndarray:
        """For points (n, 3) of the top frame: whether the plan so far leaves the material there (uncut, not next to the part)."""
        i, j, k, ok = self._index(pts)
        out = np.zeros(len(pts), dtype=bool)
        out[ok] = self.air[i[ok], j[ok], k[ok]] & ~self.cut[i[ok], j[ok], k[ok]] & ~self.edge[i[ok], j[ok], k[ok]]
        return out

    def uncut_mm3(self) -> float:
        left = self.air & ~self.cut
        v = self.g ** 3
        return v * (float((left & ~self.edge).sum()) + 0.5 * float((left & self.edge).sum()))

    def fits(self, diameters: Sequence[float], small: Sequence[float] = (), reach_xd: float = 0.0) -> List[Tuple[Optional[float], float]]:
        """
        What is left, by the biggest of `diameters` that fits into the space around it: (that diameter, or None where none fits; its
        share of what is left, weighted as uncut_mm3 weighs it). A cutter fits where a cube as wide as it, clear of the part, takes the
        voxel in: a cube holds the cutter's circle, so the test never says a cutter fits where it does not (what the cubes leave is then
        asked of the smallest cutter's own circle, _round_fit: a space at an angle to the axes). A cutter of `small` (one under the
        planned sizes, held in a holder that does not follow it into the space) fits only within `reach_xd` of its own diameter, in a
        straight line along an axis, of where a cutter of `diameters` stands or of open space. Beyond the stock is clear,
        and so is the space round a turned piece and in its bore: a flat milled on a diameter is cut from outside it (2026-12-12: that
        space counted as blocked, so the sliver a flat takes off a round read as a space no cutter fits, and was sent to sinker EDM).
        """
        left = self.air & ~self.cut
        weight = np.where(self.edge, 0.5, 1.0) * left
        total = float(weight.sum())
        if total <= 0.0 or not len(diameters):
            return []
        idx = np.argwhere(left)
        kmax = int(math.ceil(max(diameters) / self.g))
        a = np.maximum(idx.min(axis=0) - 2 * kmax - 1, 0)
        b = np.minimum(idx.max(axis=0) + 2 * kmax + 2, np.array(self.air.shape))
        box = tuple(slice(int(x), int(y)) for x, y in zip(a, b))
        # A cutter that takes a skin off the stock's own top, bottom or side stands partly outside the stock: the cube's middle may lie
        # there, so the model is widened by the biggest cube's half side, all clear (2026-12-12: a skin thinner than that at the top of
        # the stock had no place for a cube's middle, read as a space no cutter fits, and was sent to sinker EDM).
        free = np.pad(self.free[box], kmax, constant_values=True)
        todo, w = np.pad(left[box], kmax, constant_values=False), np.pad(weight[box], kmax, constant_values=0.0)
        out: List[Tuple[Optional[float], float]] = []
        open_ = np.zeros(free.shape, dtype=bool)                  # where a cutter of `diameters` stands
        for d in sorted(diameters, reverse=True):
            # The cube's side in voxels, the fewest as wide as the cutter (side x g >= d), odd or even: a slot as wide as the cutter
            # is that cutter's (2026-12-12: only odd sides were tried, so a 3 mm slot on 0.5 mm voxels needed 3.5 mm clear, the D3
            # that mills it did not fit, and the slot went to sinker EDM). Its voxels run `lo` before its middle to `hi` after.
            side = max(1, int(math.ceil(d / self.g - 1e-9)))
            lo, hi = (side - 1) // 2, side // 2
            centres = free
            for ax in range(3):
                centres = ~_window_any(~centres, lo, hi, ax)
            covered = centres
            for ax in range(3):
                covered = _window_any(covered, hi, lo, ax)
            open_ |= covered
            hit = todo & covered
            if hit.any():
                out.append((d, float(w[hit].sum()) / total))
                todo &= ~hit
        if todo.any():
            # A space at an angle to the model's axes holds no cube as wide as itself (a 3 mm slot at 45 degrees holds a 2.1 mm one),
            # so what the cubes leave is still the smallest cutter's where its own circle fits (2026-12-12: the slots of a ring of
            # three, one along an axis and two at 60 degrees to it, were milled for the first and sent to sinker EDM for the others).
            d = min(diameters)
            hit = todo & _round_fit(free, todo, d / self.g)
            if hit.any():
                share = float(w[hit].sum()) / total
                out = [(x, s + share) if x == d else (x, s) for x, s in out] if any(x == d for x, _ in out) else [*out, (d, share)]
                todo &= ~hit
                open_ |= hit
        for d in sorted(small, reverse=True):
            if not todo.any():
                break
            side = max(1, int(math.ceil(d / self.g - 1e-9)))
            lo, hi = (side - 1) // 2, side // 2
            centres = free
            for ax in range(3):
                centres = ~_window_any(~centres, lo, hi, ax)
            covered = centres
            for ax in range(3):
                covered = _window_any(covered, hi, lo, ax)
            hit = todo & (covered | _round_fit(free, todo, d / self.g)) & _within_reach(open_ | ~_model_voxels(free, kmax), free,
                                                                                        reach_xd * d / self.g)
            if hit.any():
                out.append((d, float(w[hit].sum()) / total))
                todo &= ~hit
        if todo.any():
            out.append((None, float(w[todo].sum()) / total))
        return out

    def where(self) -> str:
        """Where most of what is left lies, in words: its depth below the top face."""
        left = self.air & ~self.cut & ~self.edge
        if not left.any():
            return ""
        zs = self.gz[np.nonzero(left)[2]]
        lo, hi = float(np.percentile(-zs, 10)), float(np.percentile(-zs, 90))
        return f"{lo:.0f} to {hi:.0f} mm below the top face"


def _model_voxels(free: np.ndarray, pad: int) -> np.ndarray:
    """The voxels of the model itself: all but the `pad` clear voxels a fit test widens it by on every side."""
    inside = np.zeros(free.shape, dtype=bool)
    inside[tuple(slice(pad, n - pad) for n in free.shape)] = True
    return inside


def _within_reach(open_: np.ndarray, free: np.ndarray, steps: float) -> np.ndarray:
    """The clear voxels at most `steps` voxels, in a straight clear line along an axis, from a voxel of `open_`."""
    out = np.zeros(free.shape, dtype=bool)
    far = np.int32(2 ** 30)
    for ax in range(3):
        o, f = np.moveaxis(open_, ax, 0), np.moveaxis(free, ax, 0)
        for order in (range(f.shape[0]), range(f.shape[0] - 1, -1, -1)):
            near = np.zeros(f.shape, dtype=bool)
            dist = np.full(f.shape[1:], far, dtype=np.int32)
            for i in order:
                dist = np.where(o[i], 0, np.where(f[i], np.minimum(dist + 1, far), far))
                near[i] = dist <= steps
            out |= np.moveaxis(near, 0, ax)
    return out & free


def _round_fit(free: np.ndarray, todo: np.ndarray, d: float) -> np.ndarray:
    """
    The voxels a cutter `d` voxels across reaches, standing where its circle is clear of the part at any angle to the model's axes:
    those within its half width (along each axis, as the cube test counts them) of a voxel whose middle is at least that far from
    every voxel of the part. The distance is the exact one from the voxel's middle to the nearest part voxel's cube, less the half
    voxel the model cannot resolve (where between two voxels the cutter's middle lies, and the steps a wall at an angle is made of):
    a space is narrower than the cutter only where the model can tell. Worked only around `todo`, the voxels asked about.
    """
    r = d / 2.0
    reach = int(math.ceil(r)) + 1
    idx = np.argwhere(todo)
    a = np.maximum(idx.min(axis=0) - 2 * reach, 0)
    b = np.minimum(idx.max(axis=0) + 2 * reach + 1, np.array(free.shape))
    box = tuple(slice(int(x), int(y)) for x, y in zip(a, b))
    part = ~free[box]
    far = np.float32((reach + 1) ** 2)
    sq = np.where(part, np.float32(0.0), far)          # squared distance to the nearest part voxel's cube, built one axis at a time
    for ax in range(3):
        best = sq.copy()
        n = sq.shape[ax]
        for k in range(1, reach + 1):
            gap = np.float32((k - 0.5) ** 2)
            lo, hi = [slice(None)] * 3, [slice(None)] * 3
            lo[ax], hi[ax] = slice(0, n - k), slice(k, n)
            np.minimum(best[tuple(lo)], sq[tuple(hi)] + gap, out=best[tuple(lo)])
            np.minimum(best[tuple(hi)], sq[tuple(lo)] + gap, out=best[tuple(hi)])
        sq = best
    stands = ~part & (sq >= max(0.0, r - 0.5) ** 2 - 1e-6)
    k = int(math.floor(r + 1e-9))
    for ax in range(3):
        stands = _window_any(stands, k, k, ax)
    out = np.zeros(free.shape, dtype=bool)
    out[box] = stands
    return out


def _window_any(m: np.ndarray, back: int, ahead: int, axis: int) -> np.ndarray:
    """Whether any voxel from `back` before each to `ahead` after it along `axis` is set (beyond the array: not set)."""
    if back <= 0 and ahead <= 0:
        return m.copy()
    n = m.shape[axis]
    c = np.cumsum(m.astype(np.int32), axis=axis)
    c = np.concatenate([np.zeros_like(np.take(c, [0], axis=axis)), c], axis=axis)     # c[i]: how many are set before i
    idx = np.arange(n)
    return (np.take(c, np.minimum(idx + ahead + 1, n), axis=axis) - np.take(c, np.maximum(idx - back, 0), axis=axis)) > 0


def _helix(op: Op, c: np.ndarray, radius: float, z_from: float, z_to: float, pitch: float, feed: float, safe: float,
           start_feed: float, spin: float = 1.0) -> None:
    """A helix of `radius` about c from z_from down (or up) to z_to at `pitch` a turn, a full circle at the end, out at the centre;
    `spin` the share of the tool's spindle speed it turns at (a long reach's)."""
    sign = -1.0 if z_to < z_from else 1.0
    turn = (spin,) if spin != 1.0 else ()
    op.moves.append(("rapid", c[0] + radius, c[1], safe))
    op.moves.append(("rapid", c[0] + radius, c[1], z_from))
    span = abs(z_to - z_from)
    if radius < 0.05:
        op.moves.append(("feed", c[0], c[1], z_to, start_feed, *turn))
    else:
        turns = max(1.0, span / max(pitch, 0.01))
        steps = int(math.ceil(turns * 24))
        for k in range(1, steps + 1):
            t = 2.0 * math.pi * turns * k / steps
            op.moves.append(("feed", c[0] + radius * math.cos(t), c[1] + radius * math.sin(t), z_from + sign * span * k / steps, feed, *turn))
        for k in range(1, 25):
            t = 2.0 * math.pi * k / 24
            op.moves.append(("feed", c[0] + radius * math.cos(t), c[1] + radius * math.sin(t), z_to, feed, *turn))
        op.moves.append(("feed", c[0], c[1], z_to, feed, *turn))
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
TILTS_DEG = (30.0, 45.0, 60.0)  # a 5-axis head's tilts tried from the top or the bottom towards a face no straight setup reaches
TURN_STEP_DEG = 15.0             # a turned side setup's turn is indexed to this step
TILT_TURN_STEP_DEG = 30.0        # a tilted setup's turn is indexed to this step
TILT_STEP_DEG = 15.0             # and its tilt
TURNED_SIDES_MAX = 4             # horizontal setups turned between X and Y, at most
SECTORS = 8                     # parts a wide face of spread normals (a ring's fillet) is cut in, each from its own way in
SECTOR_MIN_MM = 100.0           # how wide a face must be to be cut in parts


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
            if edge_kind(face, outside, None, neighbours) is not None:
                continue                    # a spline fillet or bevel (an edge's work)
            _m, _l, rho = _face_facing(face, z_axis)
            if not math.isfinite(rho) or rho > 1e4:        # a flat spline: a floor or a wall, else an inclined plane
                nz = abs(float(np.dot(_plane_normal(face), z_axis)))
                if nz < 0.05 or nz > 0.995:
                    continue
                out.append((face, "plane", math.inf))
                continue
            out.append((face, "free-form", rho))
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


def _face_area(face: Any) -> float:
    """A face's area, mm2."""
    from OCC.Core.BRepGProp import brepgprop  # type: ignore
    from OCC.Core.GProp import GProp_GProps  # type: ignore
    a = GProp_GProps()
    brepgprop.SurfaceProperties(face, a)
    return float(a.Mass())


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
        return _free_form_edge(face, axes)
    # The fillet's centre of curvature: in the material on an outside edge (a round), in the air in an inside one (a fillet).
    return ("fillet", r) if outside(centre) else ("round", r)


def _plane_normal(face: Any) -> np.ndarray:
    """A flat face's outward normal: its plane's, or (a spline that is flat) the surface's at the middle of its parameters."""
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.BRepLProp import BRepLProp_SLProps  # type: ignore
    from OCC.Core.GeomAbs import GeomAbs_Plane  # type: ignore
    from OCC.Core.TopAbs import TopAbs_REVERSED  # type: ignore
    surf = BRepAdaptor_Surface(face, True)
    sign = -1.0 if face.Orientation() == TopAbs_REVERSED else 1.0
    if surf.GetType() == GeomAbs_Plane:
        d = surf.Plane().Axis().Direction()
        return sign * np.array([d.X(), d.Y(), d.Z()])
    u0, u1, v0, v1 = _uv_bounds(face)
    props = BRepLProp_SLProps(surf, (u0 + u1) / 2.0, (v0 + v1) / 2.0, 1, 1e-6)
    if not props.IsNormalDefined():
        return np.zeros(3)
    n = props.Normal()
    return sign * np.array([n.X(), n.Y(), n.Z()])


def _bending(face: Any) -> float:
    """How a curved face bends at the middle of its parameters: > 0 convex (its normals spread apart, an outside round), < 0 concave
    (they close in, an inside fillet). The sum of (n_i - n) . (p_i - p) over four neighbours a little way off along u and v."""
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.BRepLProp import BRepLProp_SLProps  # type: ignore
    from OCC.Core.TopAbs import TopAbs_REVERSED  # type: ignore
    surf = BRepAdaptor_Surface(face, True)
    sign = -1.0 if face.Orientation() == TopAbs_REVERSED else 1.0
    u0, u1, v0, v1 = _uv_bounds(face)
    uc, vc = (u0 + u1) / 2.0, (v0 + v1) / 2.0

    def at(u: float, v: float) -> Optional[Tuple[np.ndarray, np.ndarray]]:
        props = BRepLProp_SLProps(surf, u, v, 1, 1e-6)
        if not props.IsNormalDefined():
            return None
        p, n = props.Value(), props.Normal()
        return np.array([p.X(), p.Y(), p.Z()]), sign * np.array([n.X(), n.Y(), n.Z()])

    mid = at(uc, vc)
    if mid is None:
        return 0.0
    total = 0.0
    for du, dv in ((0.2, 0.0), (-0.2, 0.0), (0.0, 0.2), (0.0, -0.2)):
        q = at(uc + du * (u1 - u0), vc + dv * (v1 - v0))
        if q is not None:
            total += float(np.dot(q[1] - mid[1], q[0] - mid[0]))
    return total


def _free_form_edge(face: Any, axes: Optional[np.ndarray]) -> Optional[Tuple[str, float]]:
    """
    A face of no analytic kind (a spline, as many exporters and every mesh-to-STEP conversion write fillets and bevels) read by its
    shape: flat and narrow, a bevel (a chamfer); a strip curved no tighter than EDGE_RADIUS_MAX_MM across and no wider than half a turn
    of that radius, a round (convex) or a fillet (concave), like the analytic ones. With the setup's `axes`, a flat one square to an axis
    and a curved one whose normals all lie square to z (a wall's corner, the Z-level contour's) are no edge.
    """
    _mean, _least, rho = _face_facing(face, np.array([0.0, 0.0, 1.0]))
    w = _strip_width(face)
    if not math.isfinite(rho) or rho > 1e4:                 # flat
        if axes is not None:
            dots = np.abs(axes @ _plane_normal(face))
            if dots.max() > 0.995 or dots[2] < 0.05:
                return None
        return ("chamfer", w) if 0.0 < w <= EDGE_WIDTH_MAX_MM else None
    if rho > EDGE_RADIUS_MAX_MM or w > math.pi * rho + 0.5:
        return None
    if axes is not None:
        grid = _face_grid(face, max(w / 3.0, 0.2), max_points=2_000)
        if grid is not None and grid["ok"].any() and float(np.abs(grid["nor"][grid["ok"]] @ axes[2]).max()) < 0.05:
            return None
    return ("round", rho) if _bending(face) > 0 else ("fillet", rho)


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
    # The surface's two tangents at every sample point on the face, then every normal in one cross product: a cross product a point
    # was a sixth of a housing's planning, nearly all of it the call and none of it the arithmetic.
    du = np.zeros((n_pass, n_pt, 3))
    dv = np.zeros((n_pass, n_pt, 3))
    for i in range(n_pass):
        b = (i + 0.5) / n_pass
        for j, a in enumerate(np.linspace(0.0, 1.0, n_pt)):
            u = u0 + (a if along_u else b) * (u1 - u0)
            v = v0 + (b if along_u else a) * (v1 - v0)
            if cls.Perform(gp_Pnt2d(u, v)) == TopAbs_OUT:
                continue
            surf.D1(u, v, P, Du, Dv)
            pos[i, j] = (P.X(), P.Y(), P.Z())
            du[i, j] = (Du.X(), Du.Y(), Du.Z())
            dv[i, j] = (Dv.X(), Dv.Y(), Dv.Z())
            ok[i, j] = True
    n = np.cross(du, dv)
    ln = np.sqrt(n[..., 0] * n[..., 0] + n[..., 1] * n[..., 1] + n[..., 2] * n[..., 2])
    ok &= ln >= 1e-12
    pos[~ok] = 0.0
    nor[ok] = sign * n[ok] / ln[ok][:, None]
    return {"pos": pos, "nor": nor, "ok": ok, "step": across / n_pass}


def _grid_passes(grid: Dict[str, Any], axis: np.ndarray, to_local, step: float, ball_r: float, offset: float = 0.0,
                 band: Optional[Tuple[float, float, Any]] = None, mask: Optional[np.ndarray] = None) -> Tuple[List[np.ndarray], float]:
    """
    The raster passes of a sampled face (_face_grid) `step` apart (every k-th line), zig-zag: each a polyline of the tool's tip
    (setup-local), the ball's centre `ball_r` + `offset` off the surface along its normal (`ball_r` 0: a flat end mill's bottom on it,
    `offset` a semi-finishing layer's stock). A pass breaks where it leaves the face, where the surface turns away from the tool (an
    undercut, the other setup's), given a `band` (from, to, depth function of setup-local points) outside that depth, and given a `mask`
    (the grid's shape) where it is False. Returns the passes and the area they cover (mm2).
    """
    stride = max(1, int(math.floor(step / max(grid["step"], 1e-9) + 1e-9)))     # never wider than asked
    pitch = stride * grid["step"]
    passes: List[np.ndarray] = []
    for k, i in enumerate(range(0, grid["pos"].shape[0], stride)):
        nor = grid["nor"][i]
        valid = grid["ok"][i] & (nor @ axis >= 0.05)
        if mask is not None:
            valid &= mask[i]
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
    if p.shape[1] != 3:
        for i in range(1, len(p) - 1):
            a, b, c = p[keep[-1]], p[i], p[i + 1]
            ab = c - a
            ln = float(np.linalg.norm(ab))
            if ln < 1e-9 or float(np.linalg.norm(np.cross(b - a, ab))) / ln > tol:
                keep.append(i)
        keep.append(len(p) - 1)
        return p[keep]
    # The same test in plain numbers: how far point b lies from the line a to c is |(b - a) x (c - a)| / |c - a|. A cross product
    # and two norms a point, each a call into numpy on three numbers, were the time of this function.
    q = p.tolist()
    ax, ay, az = q[0]
    for i in range(1, len(q) - 1):
        bx, by, bz = q[i]
        cx, cy, cz = q[i + 1]
        ux, uy, uz = cx - ax, cy - ay, cz - az
        ln = math.sqrt(ux * ux + uy * uy + uz * uz)
        dx, dy, dz = bx - ax, by - ay, bz - az
        nx, ny, nz = dy * uz - dz * uy, dz * ux - dx * uz, dx * uy - dy * ux
        if ln < 1e-9 or math.sqrt(nx * nx + ny * ny + nz * nz) / ln > tol:
            keep.append(i)
            ax, ay, az = bx, by, bz
    keep.append(len(p) - 1)
    return p[keep]


def _raster_moves(op: Op, passes: List[np.ndarray], safe: float, feed: Any, plunge: float, link: float, spin: float = 1.0) -> None:
    """Each pass fed along (`feed` a rate, or a rate for each point); to the next a short feed when it starts within `link` of where the
    last ended, else out over the safe plane. `spin`: the share of the tool's spindle speed it turns at (a long reach's, _spin)."""
    rate = feed if callable(feed) else (lambda _q: feed)
    turn = (spin,) if spin != 1.0 else ()
    last: Optional[np.ndarray] = None
    for p in passes:
        a = p[0]
        if last is not None and float(np.linalg.norm(a - last)) <= link:
            op.moves.append(("feed", a[0], a[1], a[2], rate(a), *turn))
        else:
            if last is not None:
                op.moves.append(("rapid", last[0], last[1], safe))
            op.moves.append(("rapid", a[0], a[1], safe))
            op.moves.append(("rapid", a[0], a[1], a[2] + (1.0 if safe > a[2] else -1.0)))
            op.moves.append(("feed", a[0], a[1], a[2], plunge, *turn))
        for q in p[1:]:
            op.moves.append(("feed", q[0], q[1], q[2], rate(q), *turn))
        last = p[-1]
    if last is not None:
        op.moves.append(("rapid", last[0], last[1], safe))

def _rest(region: Any, shadow: Any, r: float, leave: float = LEAVE_XY_MM) -> Any:
    """
    What a cutter of radius r leaves of `region` (the stock at a level) around the shadow: the region less everywhere the cutter can
    sweep (its centre kept r + `leave`, the stock-to-leave, off the shadow). Slivers under 0.5 mm2 are dropped.
    """
    reach = region.buffer(r).difference(shadow.buffer(r + leave)).buffer(r)
    left = region.difference(shadow.buffer(leave)).difference(reach.buffer(0.02))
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


def _rough_cutter(planner: Planner, stock_at: Callable[[float], Any], height: float, shadows_at, key, discs_at, widest: float,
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
            stock = stock_at(z)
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
    op = Op(tool, "ROUGH THE STOCK'S FACE", FACING)
    for k in range(1, passes + 1):
        level = z + up * (allowance - excess * k / passes)
        face = _facing(tool, sx, sy, level, excess / passes, safe, up, step=tool.ae or 0.5 * d_rough)
        op.moves.extend(face.moves)
    return [op]


def _facing(tool: Tool, sx: float, sy: float, z: float, stock: float, safe: float, up: float, step: Optional[float] = None) -> Op:
    """Zig-zag across the stock in X, a 70% stepover in Y (or `step`), in one pass (the facing allowance is under the face mill's depth)."""
    op = Op(tool, "FACE", FACING)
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


def _wire_cuts(shape: Any, axis: np.ndarray, faces: Sequence[int], r_cutter: float, outside: _Outside) -> Dict[str, Any]:
    """
    The inside corners (`faces`: their fillets, the model's faces counted from 0) a wire EDM can cut: a wire passes along the corner
    when the line through the centre of its radius, which lies in the opening, meets the part nowhere, so the opening goes through
    the part there. `paths`: for each such corner, the length the wire cuts in the plane across it: in along one wall from where a
    cutter of radius `r_cutter` leaves the wall, round the corner's own radius, and out along the other wall. `starts`: the openings
    those corners are in (corners joined by a wall are in one), each a threading of the wire.
    """
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    model = ModelFaces(shape)
    a = np.asarray(axis, dtype=float)
    paths: Dict[int, float] = {}
    walls: Dict[int, set] = {}
    for f in faces:
        face = model.face(f + 1)
        cyl = BRepAdaptor_Surface(face, True).Cylinder()
        u0, u1, v0, v1 = _uv_bounds(face)
        d, loc = cyl.Axis().Direction(), cyl.Location()
        centre = np.array([loc.X(), loc.Y(), loc.Z()]) + np.array([d.X(), d.Y(), d.Z()]) * (v0 + v1) / 2.0
        if outside.meets_surface(centre - a * WIRE_SPAN_MM, centre + a * WIRE_SPAN_MM):
            continue        # closed at an end: no wire passes
        turn, r = abs(u1 - u0), cyl.Radius()
        paths[f] = 2.0 * (r_cutter - r) * math.tan(turn / 2.0) + r * turn
        # The walls it joins: its neighbours that stand along the axis (the faces at its two ends join every corner of the part).
        walls[f] = {j for j in model.neighbours(f + 1)
                    if (k := model.kind(j))["type"] != "plane" or abs(float(np.dot(k["normal"], a))) < 0.1}
    starts = 0
    left = set(paths)
    while left:
        starts += 1
        stack = [left.pop()]
        while stack:
            f = stack.pop()
            joined = {g for g in left if walls[f] & walls[g]}
            left -= joined
            stack.extend(joined)
    return {"paths": paths, "starts": starts}


class _face_number:
    """A face's number in the model: its place among the model's faces as an explorer visits them, from 0 (as the part's analysis
    numbers them, and as `made_elsewhere` names them). -1 for a face that is not the model's."""

    def __init__(self, shape: Any):
        from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
        from OCC.Core.TopExp import topexp  # type: ignore
        from OCC.Core.TopTools import TopTools_IndexedMapOfShape  # type: ignore
        self._faces = TopTools_IndexedMapOfShape()
        topexp.MapShapes(shape, TopAbs_FACE, self._faces)

    def __call__(self, face: Any) -> int:
        return self._faces.FindIndex(face) - 1

    def of(self, face: Any) -> Tuple[int, ...]:
        """The face's number as the faces an operation cuts are stated: none for a face that is not the model's."""
        number = self(face)
        return (number,) if number >= 0 else ()


class _numbered_faces:
    """Whether a face is one of `numbers`: the model's faces counted as an explorer visits them, from 0 (as the part's analysis does)."""

    def __init__(self, shape: Any, numbers: Iterable[int]):
        from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
        from OCC.Core.TopExp import topexp  # type: ignore
        from OCC.Core.TopTools import TopTools_IndexedMapOfShape  # type: ignore
        self.numbers = set(numbers)
        self._faces = TopTools_IndexedMapOfShape()
        if self.numbers:
            topexp.MapShapes(shape, TopAbs_FACE, self._faces)

    def __call__(self, face: Any) -> bool:
        return bool(self.numbers) and self._faces.FindIndex(face) - 1 in self.numbers


def _inside_corners(shape: Any, axis: np.ndarray, hole_radii: set, outside: Optional[_Outside] = None) -> List[Tuple[float, float, int]]:
    """The concave (inside-corner) cylinders along the setup axis that are not holes, each (radius, length along the axis, the face's
    index in the model)."""
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.GeomAbs import GeomAbs_Cylinder  # type: ignore
    from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore

    corners: List[Tuple[float, float, int]] = []
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    index = -1
    while exp.More():
        face = topods.Face(exp.Current())
        exp.Next()
        index += 1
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
        corners.append((rad, abs(v1 - v0), index))
    return corners
