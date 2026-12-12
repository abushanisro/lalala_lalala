"""
A turned part's lathe programs generated from its 3D model: the turning counterpart of cam/generate.py, written as Fanuc-style lathe
G-code (X a diameter, Z along the turning axis, G96 constant surface speed with a G50 limit, G99 feed a revolution) that the same reader,
motion model and backplot time and draw.

How the paths are planned (as a turner programs a part held in a chuck, then turned round)
  axis         the turning axis: the box direction the part's cylindrical faces run along (weighted by their area), through the
               largest one's centre line.
  profile      the part is cut into thin slices along the axis; in each, the outside radius to turn is the furthest the material
               reaches (the envelope a lathe leaves: a flat or a slot is not turned), and the bore the nearest material to the axis
               where the axis itself is not in the material.
  two ops      op 1 holds the back and turns the front up to the largest diameter; op 2, after the part is turned round, the rest.
               In each: face to length, rough the outside diameter in passes parallel to the axis (each stops at the first shoulder
               it meets), finish along the profile, drill on the axis and rough and finish the bore the same way.
  stock        a bar 2 mm a side over the largest diameter, rounded up to a whole millimetre, 1.5 mm to face on each end.

  grooves      what a turning tool cannot reach from the op's face (the profile behind a shoulder, a recess in a bore) is plunged with
               a grooving insert, the widest that enters it, side by side. A ring groove in a face (an O-ring groove, a relief in the
               floor of a bore) is plunged along the axis by a face-grooving insert from the end it is open to.
  threads      the drawing's external threads are turned on the diameter of their size in passes at the thread's lead; its knurls
               rolled on theirs. A thread the model itself draws as a helix about the axis (_model_threads) is turned at its own
               lead and depth, outside or in the bore.
  off the axis cross holes, holes on a pitch circle, slots and flats are cut from the turned piece as a mill plans them
               (live_tool_work): a lathe's live tools run those programs, or a mill after the lathe.
  no parting   the part is turned from a sawn piece of bar and faced on both ends: nothing is parted off.
"""
from __future__ import annotations

import math
import re
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

from cam.gcode import LIVE_TOOL_TITLE, Move, parse
from cam.generate import MODEL_BANNER, Frame, Thread, _frame_from, _mesh, _Outside, _uv_bounds, generate, turned_face

VERSION = "cam-turn-6"            # 3: turned from the bar or tube the quote buys (its diameter, length and bore) when it is given.
#                                    4: each tool keeps its turret station through both ops and states its cutting data (lathe_tools);
#                                    what turning cannot make is milled, drilled and tapped from the turned piece (live_tool_work); a
#                                    void about the axis is bored only where its wall is turned (_walled)
#                                    5: grooves plunged, threads turned and knurls rolled (their published data below); a face is cut
#                                    to the hole open in it, not to the centre; a bore is made from the end its boring bar reaches it
#                                    from (a through bore whole from op 1), not cut at the largest outside diameter; a tapped hole on
#                                    the axis is left to the tap; the turning axis may lie at any angle in the model
#                                    6: a void about the axis is a bore also where its nearest wall is a turned face, however much of
#                                    the turn is cut away (a bore with lugs or recesses was read as solid and milled out by the live
#                                    tools); a ring groove in a face is plunged by a face-grooving insert (_face_grooves) and is not
#                                    left to the live tools; a thread drawn in the model as a helix is turned (it was milled as a
#                                    3D surface by the live tools, its root left to sinker EDM); a thread called for in a bore on
#                                    the axis too wide for a tap is bored and thread-turned (the bore was left "to the tap" and
#                                    milled out, the thread named as not generated)

# Cutting data by material group (cam-turn-2, 2026-12-09): carbide inserts (CVD/PVD, CNMG/DNMG, 0.8 mm nose radius) at the tool makers'
# "general cutting" conditions. Research digest ~/emithran-backups/research/turning-cutting-data-2026-12-09.md:
#   Mitsubishi Materials turning tables (P/M/K/S, by finish/light/medium/rough cut) and aluminium table, Haas Tooling turning-insert
#   starting speeds by ISO sub-group; drilling speeds from Sandvik CoroDrill 870 (metric), drill feeds from Haas metric carbide drills.
# vc rough / finish m/min, f rough / finish mm a revolution, ap rough mm a side; drill_vc m/min, drill_f mm a revolution per mm of diameter.
#   steel (P, 180-280 HB):   Mitsubishi MC6125 rough 235-370 m/min, f 0.25-0.60, ap 1.5-6; Haas 155-275 by sub-group.
#   stainless (M):           Mitsubishi MC7025 rough 140-190, medium 150-200; Haas M1 150-180.
#   cast_iron (K, grey):     Mitsubishi MC5015 rough 180-285, f 0.20-0.60; Haas K1 255-450.
#   aluminium (N, wrought):  Mitsubishi HTi10 400, f 0.05-0.3, ap 0.2-3; Haas N1 490.
#   titanium (S, Ti-6Al-4V): Mitsubishi MT9015 rough 35-75, f 0.20-0.35, ap 1-4; Haas 45-70.
# Finish feed 0.15 mm/rev on a 0.8 mm nose gives about Ra 0.9 um (f^2 / 8r); 0.12 for stainless, titanium and aluminium.
TURNING: Dict[str, Dict[str, float]] = {
    "aluminium": {"vc": 400.0, "vc_finish": 450.0, "f_rough": 0.30, "f_finish": 0.12, "ap": 3.0, "drill_vc": 200.0, "drill_f": 0.025},
    "steel": {"vc": 220.0, "vc_finish": 260.0, "f_rough": 0.30, "f_finish": 0.15, "ap": 3.0, "drill_vc": 120.0, "drill_f": 0.018},
    "stainless": {"vc": 160.0, "vc_finish": 190.0, "f_rough": 0.25, "f_finish": 0.12, "ap": 2.0, "drill_vc": 50.0, "drill_f": 0.014},
    "titanium": {"vc": 55.0, "vc_finish": 65.0, "f_rough": 0.20, "f_finish": 0.12, "ap": 2.0, "drill_vc": 40.0, "drill_f": 0.012},
    "cast_iron": {"vc": 230.0, "vc_finish": 270.0, "f_rough": 0.35, "f_finish": 0.15, "ap": 3.0, "drill_vc": 150.0, "drill_f": 0.02},
}
# A boring bar works further from its holder than an OD tool: speed and feed are lower and the cut shallower (Mitsubishi small boring
# bars in steel run about 130-140 m/min against 220 on the OD; Sandvik: steel bars to 4 x D overhang, carbide to 6 x D). The factors are
# the digest's reading of those tables, not a published rule: vc x 0.8, f x 0.8, ap at most 2 mm a side.
BORE_VC, BORE_F, BORE_AP_MAX = 0.8, 0.8, 2.0
# Grooving, thread turning and knurling (cam-turn-5, 2026-12-11), the tool makers' published starting values, mid range:
#   grooving   Haas Tooling "Grooving Speeds Feeds tech data" (HU30, 3 mm insert): P 79-162 m/min at 0.05-0.10 mm/rev, M 61-101 at
#              0.05-0.13, K 61-131 at 0.05-0.10, N 149-399 at 0.08-0.15. Titanium is not in it: speed from Ingersoll's grooving grades
#              for Ti-6Al-4V (TT9080, 30-59 m/min); no maker publishes its feed, so the low end of Kennametal's general grooving range
#              (0.08-0.3 mm/rev) stands.
#   threading  Haas Tooling "Inch and Metric Thread speeds and feeds" (HU35T): P 100-180 m/min, M 80-120, K 70-130, N 100-250,
#              S (titanium alloy) 50-70.
#   knurling   Hommel+Keller Zeus catalogue 2021, form knurling of work 10-40 mm across: free-cutting steel 25-55 m/min, stainless
#              20-50, aluminium 30-65. Cast iron and titanium are not published: Accu-Trak's 15 m/min for harder materials stands.
GROOVING: Dict[str, Dict[str, float]] = {
    "aluminium": {"groove_vc": 275.0, "groove_f": 0.11, "thread_vc": 175.0, "knurl_vc": 47.0},
    "steel": {"groove_vc": 120.0, "groove_f": 0.075, "thread_vc": 140.0, "knurl_vc": 40.0},
    "stainless": {"groove_vc": 80.0, "groove_f": 0.09, "thread_vc": 100.0, "knurl_vc": 35.0},
    "titanium": {"groove_vc": 45.0, "groove_f": 0.08, "thread_vc": 60.0, "knurl_vc": 15.0},
    "cast_iron": {"groove_vc": 95.0, "groove_f": 0.075, "thread_vc": 100.0, "knurl_vc": 15.0},
}
GROOVE_INSERTS_MM = (4.0, 3.0, 2.0)      # the widths the grooving data is published for (Haas HU30)
GROOVE_STEP = 0.75       # a wide groove's plunges, this share of the insert's width apart (Sandvik: at most 75% of the width a side cut)
GROOVE_DWELL_REVS = 2.0  # at the bottom of a plunge (Kennametal: not more than three revolutions; Cadem: at least one)
GROOVE_MIN_MM = 0.1      # a dip under this is the mesh's chords (the profile is corrected by 0.02 mm), not a groove
# Thread turning: the passes a pitch takes (Haas HU35T's table, mm pitch: fewest, most; Carmex: "the middle of the range is a good
# starting point"), each pass's depth by Sandvik's infeed formula (ap x sqrt(Y / (passes - 1)), Y 0.3 for the first pass then the pass
# number less one: the chip's area stays even), to the thread's depth of 0.614 x pitch (ISO 68-1 external thread, Engineering ToolBox).
THREAD_PASSES = ((0.5, 4, 6), (0.75, 4, 7), (1.0, 4, 8), (1.25, 5, 9), (1.5, 6, 10), (1.75, 7, 12), (2.0, 7, 12), (2.5, 8, 14),
                 (3.0, 9, 16), (3.5, 10, 18), (4.0, 11, 18), (5.0, 12, 20), (6.0, 12, 20))
THREAD_DEPTH = 0.614
THREAD_MINOR = 1.0825    # a thread's minor diameter is its size less this x pitch (ISO 68-1): a model draws a thread at either
# Knurling: the feed along the part a revolution by the knurl's pitch (Zeus, form knurling: pitch up to 0.5 / 1.0 / 1.5 / 2.0 mm), and
# the wheels fed into the part at 0.05-0.10 mm a revolution. Titanium and cast iron, not published, take stainless's (the slowest).
KNURL_PITCH_MM = (0.5, 1.0, 1.5, 2.0)
KNURL_F: Dict[str, Tuple[float, float, float, float]] = {
    "aluminium": (0.25, 0.16, 0.13, 0.09), "steel": (0.20, 0.13, 0.10, 0.07), "stainless": (0.17, 0.11, 0.09, 0.06),
    "titanium": (0.17, 0.11, 0.09, 0.06), "cast_iron": (0.17, 0.11, 0.09, 0.06),
}
KNURL_INFEED = 0.075
BORE_REACH_XD = 4.0      # a steel boring bar works to 4 x its diameter (Sandvik, above); the bar is taken as wide as the bore lets in
FACE_PAST_MM = 0.5       # a facing pass ends this far past the edge of the hole open in the face
SIZE_TOL_MM = 0.05       # a turned diameter is of a thread's or a knurl's size within this (the profile's own mesh correction and more)
OD_INSERT = "carbide turning insert, 0.8 mm nose"         # the tools as a setup sheet names them (the cutting data's own inserts)
BORING_BAR = "boring bar, carbide insert, 0.8 mm nose"
BAR_OVER_MM = 2.0        # bar radius over the largest turned radius
FACE_STOCK_MM = 1.5      # to face on each end
LEAVE_MM = 0.5           # roughing leaves this much a side for the finish pass (Sandvik: finishing ap at least 2/3 of the nose radius)
CLEAR_MM = 2.0           # clearance in Z in front of the face, and in X over the bar
DRILLS = (32.0, 25.0, 20.0, 16.0, 12.0, 10.0, 8.0, 6.0, 5.0, 4.0, 3.0)


def cutting_data(group: str) -> Dict[str, float]:
    """A material group's lathe cutting data: turning, boring and drilling with grooving, threading and knurling."""
    return {**TURNING[group], **GROOVING[group]}


def turning_axis(shape: Any) -> Optional[Tuple[np.ndarray, np.ndarray]]:
    """
    The turning axis (unit direction, a point on it) or None: the direction most of the cylindrical area runs along, wherever it lies
    in the model (a part exported at an angle is the same part). Through the centre line of the largest cylinder along it.
    """
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.GeomAbs import GeomAbs_Cylinder  # type: ignore
    from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore

    found: List[Dict[str, Any]] = []         # one per direction: its area, its largest cylinder's radius and a point on that one's axis
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    while exp.More():
        face = topods.Face(exp.Current())
        exp.Next()
        surf = BRepAdaptor_Surface(face, True)
        if surf.GetType() != GeomAbs_Cylinder:
            continue
        cyl = surf.Cylinder()
        d = cyl.Axis().Direction()
        axis = np.array([d.X(), d.Y(), d.Z()])
        u0, u1, v0, v1 = _uv_bounds(face)
        if not all(math.isfinite(v) for v in (u0, u1, v0, v1)):
            continue
        r = cyl.Radius()
        loc = cyl.Location()
        at = np.array([loc.X(), loc.Y(), loc.Z()])
        same = next((f for f in found if abs(float(np.dot(f["axis"], axis))) > 0.9999), None)
        if same is None:
            k = int(np.argmax(np.abs(axis)))
            # Along a model axis exactly when it is one; else as modelled, pointing the way its largest component does.
            direction = np.eye(3)[k] if abs(axis[k]) > 0.9999 else axis * np.sign(axis[k])
            same = {"axis": direction, "area": 0.0, "r": 0.0, "at": at}
            found.append(same)
        same["area"] += r * (u1 - u0) * (v1 - v0)
        if r > same["r"]:
            same["r"], same["at"] = r, at
    if not found:
        return None
    best = max(found, key=lambda f: f["area"])
    return best["axis"], best["at"]


def across(axis: np.ndarray, shape: Any = None) -> np.ndarray:
    """
    A direction square to the turning axis, the lathe's X, which the off-axis work is set up along: the next model axis for a part
    along one. A part modelled at an angle has no model axis square to its own: there it is the way most of its off-axis faces look
    (a flat's normal, a cross hole's axis, by their area), else square to the model axis the turning axis leans least along.
    """
    k = int(np.argmax(np.abs(axis)))
    if abs(axis[k]) > 0.9999:
        return np.eye(3)[(k + 1) % 3]
    best: Optional[np.ndarray] = None
    if shape is not None:
        from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
        from OCC.Core.BRepGProp import brepgprop  # type: ignore
        from OCC.Core.GeomAbs import GeomAbs_Cylinder, GeomAbs_Plane  # type: ignore
        from OCC.Core.GProp import GProp_GProps  # type: ignore
        from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
        from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
        from OCC.Core.TopoDS import topods  # type: ignore

        seen: List[List[Any]] = []          # [direction, area]; a direction and the ones a quarter turn about the axis from it are one
        exp = TopExp_Explorer(shape, TopAbs_FACE)
        while exp.More():
            face = topods.Face(exp.Current())
            exp.Next()
            surf = BRepAdaptor_Surface(face, True)
            kind = surf.GetType()
            if kind not in (GeomAbs_Plane, GeomAbs_Cylinder):
                continue
            d = surf.Plane().Axis().Direction() if kind == GeomAbs_Plane else surf.Cylinder().Axis().Direction()
            look = np.array([d.X(), d.Y(), d.Z()])
            if abs(float(np.dot(look, axis))) > 1e-4:
                continue                    # not square to the axis: a turned face, or one at an angle
            props = GProp_GProps()
            brepgprop.SurfaceProperties(face, props)
            same = next((g for g in seen if min(abs(float(np.dot(g[0], look))), float(np.linalg.norm(np.cross(g[0], look)))) < 1e-4), None)
            if same is None:
                seen.append([look, props.Mass()])
            else:
                same[1] += props.Mass()
        best = max(seen, key=lambda g: g[1])[0] if seen else None
    x = best if best is not None else np.cross(np.eye(3)[int(np.argmin(np.abs(axis)))], axis)
    x = x - axis * float(np.dot(x, axis))
    return x / float(np.linalg.norm(x))


BORE_WALL_SHARE = 0.5     # a void about the axis is a bore where at least this share of its circle is wall (_walled)
TURNED_WALL_POINTS = 3    # ... or where its nearest wall is a turned face: at least this many of the section's points on one

HELIX_TOL = 0.02          # an edge on a cylinder is a helix where it rises in step with its turn within this share (_model_threads)

Rings = List[List[Tuple[float, float]]]   # for each slice along the axis, stretches of radius (from, to)


def _walled(xy: np.ndarray, rad: np.ndarray) -> bool:
    """
    Whether the void about the axis at a slice is a bore, whose wall a boring bar turns: the section's points nearest the axis lie on a
    circle about it for at least BORE_WALL_SHARE of the turn (a bore, also one with windows or a keyway cut into it). A cross hole or a
    slot through the axis leaves the axis open too, but its walls come near the axis at two places only: that is not turned, and the
    piece is solid there until a drill or a cutter makes it.
    """
    r = float(rad.min())
    if r < 0.1:
        return False
    near = xy[rad <= r + 0.05]
    ang = np.sort(np.arctan2(near[:, 1], near[:, 0]))
    gaps = np.diff(np.concatenate([ang, [ang[0] + 2.0 * math.pi]]))
    return float(gaps[gaps < math.radians(30.0)].sum()) >= BORE_WALL_SHARE * 2.0 * math.pi


def _profile(tris: np.ndarray, outside: _Outside, frame: Frame, z_lo: float, z_hi: float, n: int,
             turned_tri: Optional[np.ndarray] = None) -> Tuple[np.ndarray, np.ndarray, np.ndarray, Rings]:
    """
    At n slices along the axis (frame z): the slice heights, the outside radius to turn, the bore radius (0 where the axis is metal)
    and the ring voids: the stretches of radius between the bore and the outside that are open all the way round (a groove in a face).
    `turned_tri`: for each triangle, whether its face is a surface of revolution about the axis. A void about the axis is a bore where
    most of its circle is wall (_walled) or where the wall nearest the axis is such a face: a bore with lugs or recesses cut into
    most of its turn is still bored, and the recesses milled from it.
    """
    zs = np.linspace(z_lo, z_hi, n + 2)[1:-1]
    r_out = np.zeros(n)
    r_in = np.zeros(n)
    rings: Rings = [[] for _ in range(n)]
    z0, z1 = tris[:, :, 2].min(axis=1), tris[:, :, 2].max(axis=1)
    for i, z in enumerate(zs):
        sel = (z0 < z) & (z1 > z)
        t = tris[sel]
        on_turned = turned_tri[sel] if turned_tri is not None else np.zeros(len(t), dtype=bool)
        pts, flags = [], []
        for a, b in ((0, 1), (1, 2), (2, 0)):
            pa, pb = t[:, a], t[:, b]
            cross = (pa[:, 2] - z) * (pb[:, 2] - z) < 0
            if cross.any():
                f = ((z - pa[cross, 2]) / (pb[cross, 2] - pa[cross, 2]))[:, None]
                pts.append(pa[cross, :2] + f * (pb[cross, :2] - pa[cross, :2]))
                flags.append(on_turned[cross])
        if not pts:
            continue
        xy = np.vstack(pts)
        rad = np.linalg.norm(xy, axis=1)
        r_out[i] = rad.max()
        if outside(frame.to_model(np.array([0.0, 0.0, z]))):
            turned_wall = int(np.concatenate(flags)[rad <= float(rad.min()) + 0.05].sum()) >= TURNED_WALL_POINTS
            if float(rad.min()) >= 0.1 and (turned_wall or _walled(xy, rad)):
                r_in[i] = rad.min()
        for a_r, b_r in _clear_rings(t, z):
            if a_r > r_in[i] + GROOVE_MIN_MM and b_r < r_out[i] - GROOVE_MIN_MM and b_r - a_r > GROOVE_MIN_MM \
                    and outside(frame.to_model(np.array([(a_r + b_r) / 2.0, 0.0, z]))):
                rings[i].append((a_r, b_r))
    return zs, r_out, r_in, rings


def _clear_rings(t: np.ndarray, z: float) -> List[Tuple[float, float]]:
    """
    The stretches of radius no surface of the part crosses in the slice at z (`t`: the triangles that span it): each is metal all the
    way round or open all the way round. A triangle cuts the slice in a segment, which covers the radii from its nearest point to the
    axis to its furthest: what no segment covers, between the nearest and the furthest of them all, is clear.
    """
    p, q = _segments(t, z)
    if not len(p):
        return []
    d = q - p
    along = np.clip(-(p * d).sum(axis=1) / np.maximum((d * d).sum(axis=1), 1e-18), 0.0, 1.0)[:, None]
    near = np.linalg.norm(p + along * d, axis=1)
    far = np.maximum(np.linalg.norm(p, axis=1), np.linalg.norm(q, axis=1))
    order = np.argsort(near)
    out: List[Tuple[float, float]] = []
    reach = float(far[order[0]])
    for k in order[1:]:
        if float(near[k]) > reach:
            out.append((reach, float(near[k])))
        reach = max(reach, float(far[k]))
    return out


def _segments(t: np.ndarray, z: float) -> Tuple[np.ndarray, np.ndarray]:
    """The segments the triangles `t` cut the slice at z in: their two ends, each (m, 2)."""
    if not len(t):
        return np.zeros((0, 2)), np.zeros((0, 2))
    above = t[:, :, 2] > z
    ends = []
    for a, b in ((0, 1), (1, 2), (2, 0)):
        pa, pb = t[:, a], t[:, b]
        dz = pb[:, 2] - pa[:, 2]
        f = np.where(above[:, a] != above[:, b], (z - pa[:, 2]) / np.where(dz == 0.0, 1.0, dz), np.nan)[:, None]
        ends.append(pa[:, :2] + f * (pb[:, :2] - pa[:, :2]))
    e = np.stack(ends, axis=1)                                   # (m, 3, 2): the crossing on each edge, nan where it has none
    first = np.argsort(np.isnan(e[:, :, 0]), axis=1, kind="stable")[:, :2]
    rows = np.arange(len(t))
    p, q = e[rows, first[:, 0]], e[rows, first[:, 1]]
    ok = ~(np.isnan(p).any(axis=1) | np.isnan(q).any(axis=1))
    return p[ok], q[ok]


def _thread_metal(tris: np.ndarray, face_of: np.ndarray, thread: Dict[str, Any], zs: np.ndarray) -> float:
    """
    The part's own material between a thread's crest and root (its teeth), in mm3, over the slices `zs` it lies in: in each slice the
    thread's outline, seen from the axis, encloses an area (each of its segments the triangle it makes with the axis), and what lies
    between that and the crest's circle is the thread cut away. The ring less that is metal.
    """
    mine = np.isin(face_of, thread["faces"])
    t = tris[mine]
    z0, z1 = t[:, :, 2].min(axis=1), t[:, :, 2].max(axis=1)
    crest, root = float(thread["crest"]), float(thread["root"])
    ring = math.pi * abs(root * root - crest * crest)
    dz = abs(float(zs[1] - zs[0])) if len(zs) > 1 else 0.0
    metal = 0.0
    for z in zs:
        p, q = _segments(t[(z0 < z) & (z1 > z)], float(z))
        enclosed = 0.5 * float(np.abs(p[:, 0] * q[:, 1] - p[:, 1] * q[:, 0]).sum())
        cut = enclosed - math.pi * crest * crest if thread["internal"] else math.pi * crest * crest - enclosed
        metal += (ring - min(max(cut, 0.0), ring)) * dz
    return metal


def _both(a: Sequence[Tuple[float, float]], b: Sequence[Tuple[float, float]]) -> List[Tuple[float, float]]:
    """The stretches of radius in both lists."""
    return [(max(a0, b0), min(a1, b1)) for a0, a1 in a for b0, b1 in b if min(a1, b1) - max(a0, b0) > 1e-9]


def _face_grooves(r_out: np.ndarray, r_in: np.ndarray, rings: Rings, order: Sequence[int]) -> Rings:
    """
    The ring voids a tool fed along the axis reaches from one end (`order`: the slices from that end inwards): what it sees through
    every slice before, each open in its bore, beyond its outside radius and in its own ring voids. A groove cut into a face, or into
    the floor of a bore, is seen from the end it opens to; one behind a shoulder is not.
    """
    seen: Rings = [[] for _ in rings]
    window: List[Tuple[float, float]] = [(0.0, math.inf)]
    for i in order:
        if r_out[i] <= 0.0:
            continue                # no section read here: nothing in the way, nothing to cut
        clear = ([(0.0, float(r_in[i]))] if r_in[i] > 0 else []) + list(rings[i]) + [(float(r_out[i]), math.inf)]
        window = _both(window, clear)
        seen[i] = _both(window, rings[i])
    return seen


def _groove_face(em: "_Emitter", zs: np.ndarray, seen: Rings, order: Sequence[int], cut: Dict[str, float], max_rpm: float,
                 not_generated: List[str]) -> Rings:
    """
    The ring grooves of one end (`seen`, _face_grooves; `zs` the op's own, 0 at its face and negative into the part), each plunged
    along the axis with a face-grooving insert: the widest that enters the groove's mouth, side by side (GROOVE_STEP of its width
    apart), each plunge as deep as the groove is read open under the whole insert (its last open slice), with a dwell at the bottom. The grooving data is the
    grooving insert's (GROOVING): the tool makers publish none for face grooving alone. Returns what was cut, by slice.
    """
    dz = abs(float(zs[1] - zs[0])) if len(zs) > 1 else 0.0
    grooves: List[Dict[str, Any]] = []          # each: its mouth (the first slice's stretch) and its slices from the mouth inwards
    last: Dict[int, Dict[str, Any]] = {}
    before = -1
    for i in order:
        now: Dict[int, Dict[str, Any]] = {}
        for k, (a, b) in enumerate(seen[i]):
            g = next((g for g in (last.values() if before >= 0 else []) if g["slices"][-1][0] == before and _both([g["slices"][-1][1]], [(a, b)])), None)
            if g is None:
                g = {"mouth": (a, b), "slices": []}
                grooves.append(g)
            g["slices"].append((i, (a, b)))
            now[k] = g
        last, before = now, i
    cut_rings: Rings = [[] for _ in seen]
    started = False
    for g in grooves:
        a, b = g["mouth"]
        width = b - a
        insert = next((w for w in GROOVE_INSERTS_MM if w <= width + SIZE_TOL_MM), None)   # a wall's chords read it a little narrow
        if insert is None:
            not_generated.append(f"a ring groove {width:.1f} mm wide in a face, narrower than the narrowest grooving insert ({GROOVE_INSERTS_MM[-1]:g} mm)")
            for i, stretch in g["slices"]:
                cut_rings[i].append(stretch)    # named as not made: not left for the live tools to find again
            continue
        if not started:
            em.op("GROOVE FACE", cut["groove_vc"], cutter=f"carbide face grooving insert, from {GROOVE_INSERTS_MM[-1]:g} mm wide", kind="grooving")
            started = True
        z_mouth = float(zs[g["slices"][0][0]]) + dz / 2.0
        first, final = a + insert / 2.0, max(b - insert / 2.0, a + insert / 2.0)
        plunges = 1 if final - first < SIZE_TOL_MM else math.ceil((final - first) / (GROOVE_STEP * insert) - 1e-9) + 1
        for c in np.linspace(first, final, plunges):
            deepest = None
            for i, (ga, gb) in g["slices"]:
                if ga > c - insert / 2.0 + SIZE_TOL_MM or gb < c + insert / 2.0 - SIZE_TOL_MM:
                    break
                deepest = i
            if deepest is None:
                continue
            bottom = float(zs[deepest])         # the deepest slice read open: the floor lies within a slice under it, never above
            em.rapid(2 * float(c), CLEAR_MM)
            em.rapid(2 * float(c), min(z_mouth + CLEAR_MM, CLEAR_MM))
            em.feed(2 * float(c), bottom, cut["groove_f"])
            em.dwell(GROOVE_DWELL_REVS * 60.0 / min(max_rpm, cut["groove_vc"] * 1000.0 / (math.pi * 2 * max(float(c), 0.5))))
            em.rapid(2 * float(c), CLEAR_MM)
        for i, stretch in g["slices"]:
            cut_rings[i].append(stretch)
    return cut_rings


class _Emitter:
    """Lathe G-code of one op, in the op's own coordinates: X a diameter, Z0 the finished face, the part at negative Z."""

    def __init__(self, title: str, frame: Optional[Frame], max_rpm: float, banner: str = MODEL_BANNER,
                 turret: Optional[Dict[str, Dict[str, Any]]] = None):
        # `frame` None: planned from a drawing, tied to no model.
        head = f"O{1 if 'OP 1' in title else 2:04d} ({title})" + (f" {frame.comment()}" if frame is not None else "") + f" {banner}"
        self.lines = ["%", head, "G21 G18 G40 G80 G99", f"G50 S{int(max_rpm)}"]
        # The turret, shared by a part's ops: each tool under its operation's name, at the station it first took, with what it cuts
        # (lathe_tools reads it for the setup sheet).
        self.turret: Dict[str, Dict[str, Any]] = turret if turret is not None else {}
        self.cutting: Optional[Dict[str, Any]] = None
        self.x = 0.0            # the diameter the tool is at

    def op(self, label: str, vc: float, rpm: Optional[float] = None, cutter: str = "", ap: float = 0.0, diameter: float = 0.0,
           kind: str = "turning") -> None:
        """`cutter`: the tool as a setup sheet names it. `ap`: its depth of cut a side. `diameter`: a drill's. `kind`: what the tool
        is (turning, boring, drill, grooving, threading, knurling)."""
        tool = self.turret.setdefault(label, {"station": len(self.turret) + 1, "cutter": cutter or label, "vc": vc, "rpm": rpm, "ap": ap,
                                              "diameter": diameter, "feed": 0.0, "x_lo": math.inf, "x_hi": 0.0, "kind": kind})
        self.cutting = tool
        self.lines += [f"({label})", f"T{tool['station']:02d}{tool['station']:02d}"]
        self.lines.append(f"G97 S{int(rpm)} M03" if rpm else f"G96 S{int(vc)} M03")

    def speed(self, vc: float) -> None:
        """A new constant surface speed within the operation (the finish pass of a face)."""
        self.lines.append(f"G96 S{int(vc)}")

    def rapid(self, x_dia: float, z: float) -> None:
        self.lines.append(f"G00 X{x_dia:.3f} Z{z:.3f}")
        self.x = x_dia

    def feed(self, x_dia: float, z: float, f: float) -> None:
        self.lines.append(f"G01 X{x_dia:.3f} Z{z:.3f} F{f:.3f}")
        if self.cutting is not None:            # the cut runs from where the tool was to here
            t = self.cutting
            t["feed"], t["x_lo"], t["x_hi"] = max(t["feed"], f), min(t["x_lo"], x_dia, self.x), max(t["x_hi"], x_dia, self.x)
        self.x = x_dia

    def thread(self, z: float, pitch: float) -> None:
        """One threading pass along Z at the thread's lead (G32: the feed is tied to the spindle)."""
        self.lines.append(f"G32 Z{z:.3f} F{pitch:.3f}")
        if self.cutting is not None:
            t = self.cutting
            t["feed"], t["x_lo"], t["x_hi"] = max(t["feed"], pitch), min(t["x_lo"], self.x), max(t["x_hi"], self.x)

    def dwell(self, seconds: float) -> None:
        self.lines.append(f"G04 P{seconds:.2f}")

    def end(self) -> str:
        return "\n".join(self.lines + ["M05", "M30", "%"]) + "\n"


def lathe_tools(turret: Dict[str, Dict[str, Any]], max_rpm: float) -> List[Dict[str, Any]]:
    """
    The tools of a part's lathe ops as a setup sheet lists them, numbered as the programs call them (T0202 is 202). A tool at constant
    surface speed turns faster as it cuts nearer the axis: `rpm` is where it starts (the largest diameter it cuts) and `rpm_to` where it
    ends (the smallest), both held to the spindle's limit; `feed_mm_min` is at `rpm`. An insert has no diameter or teeth.
    """
    out: List[Dict[str, Any]] = []
    for label, t in turret.items():
        def at(d: float) -> float:
            return float(t["rpm"]) if t["rpm"] else min(max_rpm, t["vc"] * 1000.0 / (math.pi * d)) if d > 1e-6 else max_rpm
        rpm, rpm_to = at(t["x_hi"]), at(t["x_lo"] if math.isfinite(t["x_lo"]) else t["x_hi"])
        drill = t["diameter"] > 0
        out.append({"number": t["station"] * 101, "kind": t["kind"],
                    "label": t["cutter"], "diameter_mm": t["diameter"] if drill else None, "teeth": 2 if drill else None,
                    "rpm": round(rpm), "rpm_to": round(rpm_to), "feed_mm_min": round(t["feed"] * rpm, 1), "vc": round(t["vc"], 1),
                    "fz": t["feed"], "ap": t["ap"], "ae": 0.0})
    return out


def _passes(r_from: float, r_to: float, ap: float, outward: bool) -> List[float]:
    """Radii of the rough passes from r_from towards r_to (inwards on the outside diameter, outwards in a bore), ap apart, the last at r_to."""
    out: List[float] = []
    r = r_from
    while (r - ap > r_to + 1e-6) if not outward else (r + ap < r_to - 1e-6):
        r = r - ap if not outward else r + ap
        out.append(r)
    out.append(r_to)
    return out


def thread_passes(pitch: float) -> int:
    """The passes a thread of this pitch is turned in: the middle of the published range of the first pitch at least as coarse."""
    _p, lo, hi = next((row for row in THREAD_PASSES if row[0] >= pitch - 1e-9), THREAD_PASSES[-1])
    return math.ceil((lo + hi) / 2.0)


def knurl_feed(group: str, pitch: Optional[float]) -> float:
    """The feed along the part a revolution for a knurl of this pitch (the coarsest band's, the slowest, when none is stated)."""
    feeds = KNURL_F[group]
    return next((f for limit, f in zip(KNURL_PITCH_MM, feeds) if pitch is not None and pitch <= limit + 1e-9), feeds[-1])


def _runs(mask: np.ndarray) -> List[Tuple[int, int]]:
    """The stretches of consecutive True in `mask`, each (first index, last index)."""
    out: List[Tuple[int, int]] = []
    start: Optional[int] = None
    for k, on in enumerate(mask):
        if on and start is None:
            start = k
        if not on and start is not None:
            out.append((start, k - 1))
            start = None
    if start is not None:
        out.append((start, len(mask) - 1))
    return out


def _groove(em: _Emitter, label: str, zs: np.ndarray, prof: np.ndarray, inside: bool, cut: Dict[str, float], max_rpm: float,
            not_generated: List[str]) -> None:
    """
    The grooves of one side of an op's profile (`prof` from the op's face inwards: the outside radii, or with `inside` a bore's), each
    plunged with a grooving insert. A groove is where the profile lies beyond what a turning tool reaches from the face: under the
    largest radius before it on the outside, over the smallest in a bore. The widest insert that enters it is plunged side by side
    (GROOVE_STEP of its width apart), each plunge to the profile under the insert, with a dwell at the bottom to clean it.
    """
    if len(prof) < 2:
        return
    reach = np.minimum.accumulate(prof) if inside else np.maximum.accumulate(prof)
    grooves = _runs((prof - reach if inside else reach - prof) > GROOVE_MIN_MM)
    dz = abs(float(zs[1] - zs[0]))
    started = False
    for i0, i1 in grooves:
        width = abs(float(zs[i0] - zs[i1])) + dz
        z_near, z_far = float(zs[i0]) + dz / 2.0, float(zs[i1]) - dz / 2.0
        insert = next((w for w in GROOVE_INSERTS_MM if w <= width + dz / 2.0), None)
        where = "in the bore" if inside else "on the outside diameter"
        if insert is None:
            not_generated.append(f"a groove {width:.1f} mm wide {where}, narrower than the narrowest grooving insert ({GROOVE_INSERTS_MM[-1]:g} mm)")
            continue
        if not started:
            em.op(label, cut["groove_vc"], cutter=f"carbide grooving insert, from {GROOVE_INSERTS_MM[-1]:g} mm wide", kind="grooving")
            started = True
        # Where the tool stands clear of the diameters beside the groove.
        beside = [float(reach[i0]), float(prof[max(i0 - 1, 0)]), float(prof[min(i1 + 1, len(prof) - 1)])]
        clear_r = max(min(beside) - CLEAR_MM, 0.0) if inside else max(beside) + CLEAR_MM
        first, last = z_near - insert / 2.0, min(z_far + insert / 2.0, z_near - insert / 2.0)     # the first and last plunge's middle
        plunges = 1 if first - last < 1e-9 else math.ceil((first - last) / (GROOVE_STEP * insert) - 1e-9) + 1
        k = np.arange(len(zs))
        for c in np.linspace(first, last, plunges):
            under = prof[(k >= i0) & (k <= i1) & (zs <= c + insert / 2.0 + 1e-9) & (zs >= c - insert / 2.0 - 1e-9)]
            bottom = float(under.min() if inside else under.max()) if len(under) else float(prof[i0])
            em.rapid(2 * clear_r, float(c))
            em.feed(2 * bottom, float(c), cut["groove_f"])
            em.dwell(GROOVE_DWELL_REVS * 60.0 / min(max_rpm, cut["groove_vc"] * 1000.0 / (math.pi * 2 * max(bottom, 0.5))))
            em.rapid(2 * clear_r, float(c))


def _along(em: _Emitter, zs: np.ndarray, radii: np.ndarray, f: float) -> None:
    """One pass along a profile from the op's face: to each slice's radius, across a shoulder on the slice before it."""
    em.rapid(2 * float(radii[0]), CLEAR_MM)
    for k, (z, r) in enumerate(zip(zs, radii)):
        if k > 0 and abs(float(r) - float(radii[k - 1])) > 1e-9:
            em.feed(2 * float(r), float(zs[k - 1]), f)
        em.feed(2 * float(r), float(z), f)


def _op(em: _Emitter, zs: np.ndarray, r_out: np.ndarray, r_in: np.ndarray, bar_r: float, cut: Dict[str, float],
        max_rpm: float, warnings: List[str], face_mm: float = FACE_STOCK_MM, tube_r: float = 0.0, open_r: float = 0.0,
        bore_zs: Optional[np.ndarray] = None, ring_work: Sequence[Dict[str, Any]] = (),
        not_generated: Optional[List[str]] = None) -> None:
    """
    One op: `zs` run from the op's face (0) into the part (negative), only the part of the length this op turns on the outside. The
    profile beyond the op's reach is the other op's. `r_in`: the bore this op makes, from its face. `face_mm`: the stock to face off this end. `tube_r`: the radius of the stock's own bore (a tube), 0 for
    a solid bar. `open_r`: the radius of the hole open in this end when it is faced (the tube's bore, or the part's through bore the
    other op made): the facing tool stops at it. `bore_zs`: where `r_in`'s slices lie, when the bore runs further than the outside this
    op turns (a through bore made whole from this side). `ring_work`: the threads to turn and the knurls to roll on this op's diameters,
    each {kind, z0, z1, r, pitch, label} with z0 the end nearer the face. `not_generated`: takes what this op cannot make, named.
    """
    left: List[str] = not_generated if not_generated is not None else []
    ap, fr, ff = cut["ap"], cut["f_rough"], cut["f_finish"]
    front = CLEAR_MM
    # Face: the stock's face allowance roughed off in passes to the finish allowance, then one finish pass to Z0: to the centre of a
    # solid bar, or just past the edge of the hole already open in the end. The tool makers give no facing data of their own: the OD
    # values are used (Mitsubishi, Sandvik cases).
    face_to = 2 * max(open_r - FACE_PAST_MM, 0.0)
    em.op("FACE", cut["vc"], cutter=OD_INSERT, ap=ap)
    leave = min(LEAVE_MM, face_mm)
    for z in _passes(face_mm, leave, ap, outward=False):
        em.rapid(2 * bar_r + 2 * CLEAR_MM, z)
        em.feed(face_to, z, fr)
        em.rapid(face_to, z + 1.0)
        em.rapid(2 * bar_r + 2 * CLEAR_MM, z + 1.0)
    em.speed(cut["vc_finish"])
    em.rapid(2 * bar_r + 2 * CLEAR_MM, 0.0)
    em.feed(face_to, 0.0, ff)
    em.rapid(face_to, 1.0)
    em.rapid(2 * bar_r + 2 * CLEAR_MM, 1.0)

    # Outside diameter, rough: each pass runs from the face along -Z until the profile (plus what the finish leaves) rises above it.
    target = r_out.max() + LEAVE_MM if len(r_out) else bar_r
    em.op("ROUGH OD", cut["vc"], cutter=OD_INSERT, ap=ap)
    for r in _passes(bar_r, min(float(r_out.min()) + LEAVE_MM, target) if len(r_out) else bar_r, ap, outward=False):
        blocked = np.nonzero(r_out + LEAVE_MM > r + 1e-6)[0]
        if blocked.size and blocked[0] == 0:
            continue
        # The pass ends on the last slice clear of the shoulder: the shoulder lies between it and the next.
        z_end = float(zs[blocked[0] - 1]) if blocked.size else float(zs[-1])
        em.rapid(2 * r, front)
        em.feed(2 * r, z_end, fr)
        em.feed(2 * (r + ap), z_end + ap, fr)          # out at 45 degrees
        em.rapid(2 * bar_r + 2 * CLEAR_MM, z_end + ap)
        em.rapid(2 * bar_r + 2 * CLEAR_MM, front)
    # The profile where it is reachable from the face (a running maximum: what lies behind a shoulder is the grooving tool's). The
    # roughing ends with one pass along it, as a roughing cycle's last pass does: the passes above stop up to a depth of cut short of
    # each shoulder's own diameter, and the finish takes only what this one leaves.
    reach = np.maximum.accumulate(r_out)
    _along(em, zs, np.minimum(reach + LEAVE_MM, bar_r), fr)
    em.rapid(2 * bar_r + 2 * CLEAR_MM, float(zs[-1]))
    em.rapid(2 * bar_r + 2 * CLEAR_MM, front)

    # Outside diameter, finish: along that profile.
    em.op("FINISH OD", cut["vc_finish"], cutter=OD_INSERT, ap=LEAVE_MM)
    _along(em, zs, reach, ff)
    em.rapid(2 * bar_r + 2 * CLEAR_MM, float(zs[-1]))
    em.rapid(2 * bar_r + 2 * CLEAR_MM, front)

    # Grooves and undercuts behind a shoulder, then the threads and knurls on the finished diameters.
    _groove(em, "GROOVE OD", zs, r_out, False, cut, max_rpm, left)
    for w in ring_work:
        r, z0, z1 = float(w["r"]), float(w["z0"]), float(w["z1"])
        if w["kind"] == "thread":
            pitch = float(w["pitch"])
            depth, passes = float(w.get("depth") or THREAD_DEPTH * pitch), thread_passes(pitch)
            rpm = min(max_rpm, cut["thread_vc"] * 1000.0 / (math.pi * 2 * r))
            lead_in = CLEAR_MM          # the pass starts in front of the thread, the spindle and the feed in step before the cut
            em.op(f"THREAD {w['label']}", cut["thread_vc"], rpm, cutter=f"carbide threading insert, 60 degree, {pitch:g} mm pitch",
                  ap=round(depth, 3), kind="threading")
            for k in range(1, passes + 1):          # each pass deeper by Sandvik's infeed formula (THREAD_PASSES)
                em.rapid(2 * (r + CLEAR_MM), z0 + lead_in)
                em.rapid(2 * (r - depth * math.sqrt((0.3 if k == 1 else k - 1.0) / (passes - 1.0))), z0 + lead_in)
                em.thread(z1, pitch)
                em.rapid(2 * (r + CLEAR_MM), z1)
            em.rapid(2 * (r + CLEAR_MM), z0 + lead_in)
        else:
            rpm = min(max_rpm, cut["knurl_vc"] * 1000.0 / (math.pi * 2 * r))
            em.op(f"KNURL {w['label']}", cut["knurl_vc"], rpm, cutter="form knurling tool, two wheels", kind="knurling")
            em.rapid(2 * (r + CLEAR_MM), z0)
            em.feed(2 * r, z0, KNURL_INFEED)            # the wheels fed into the part, then along it
            em.feed(2 * r, z1, float(w["feed"]))
            em.rapid(2 * (r + CLEAR_MM), z1)

    # Bore: the run of slices from the face where the axis is not metal.
    b_zs, b_r = (bore_zs if bore_zs is not None else zs), r_in
    open_run = 0
    while open_run < len(b_r) and b_r[open_run] > 0:
        open_run += 1
    if open_run == 0:
        return
    b_zs, bore_r = b_zs[:open_run], b_r[:open_run]
    z_bore = float(b_zs[-1])
    smallest = float(bore_r.min())
    if 0.0 < tube_r <= smallest - LEAVE_MM + 1e-6:
        r0 = tube_r             # a tube: its own bore is the start, nothing is drilled
    else:
        drill = next((d for d in DRILLS if d <= 2 * smallest - 2 * LEAVE_MM), None)
        if drill is None:
            warnings.append(f"a bore of D{2 * smallest:.1f} is under the smallest drill (D{DRILLS[-1]:g}): not generated")
            left.append(f"a bore of D{2 * smallest:.1f} on the turning axis, under the smallest drill (D{DRILLS[-1]:g})")
            return
        rpm = min(max_rpm, cut["drill_vc"] * 1000.0 / (math.pi * drill))
        f_drill = min(0.4, cut["drill_f"] * drill)
        em.op(f"DRILL D{drill:g}", cut["drill_vc"], rpm, cutter=f"carbide drill D{drill:g}", diameter=drill, kind="drill")
        depth = z_bore          # the drill's point stays in the bore: this op's part of it
        z = 0.0
        em.rapid(0.0, front)
        while z > depth + 1e-6:
            z = max(depth, z - 3.0 * drill)
            em.feed(0.0, z, f_drill)
            em.rapid(0.0, front)
        r0 = drill / 2.0

    # Bore, rough: passes outwards from the drill, each from the face along -Z until the bore narrows below it. A boring bar cuts slower,
    # finer and shallower than an OD tool (BORE_VC, BORE_F, BORE_AP_MAX).
    fr, ff, ap = fr * BORE_F, ff * BORE_F, min(ap, BORE_AP_MAX)
    em.op("ROUGH BORE", cut["vc"] * BORE_VC, cutter=BORING_BAR, ap=ap, kind="boring")
    for r in _passes(r0, float(bore_r.max()) - LEAVE_MM, ap, outward=True):
        if r <= r0 + 1e-6:
            continue
        narrow = np.nonzero(bore_r - LEAVE_MM < r - 1e-6)[0]
        if narrow.size and narrow[0] == 0:
            continue
        z_end = float(b_zs[narrow[0] - 1]) if narrow.size else z_bore
        em.rapid(2 * r, front)
        em.feed(2 * r, z_end, fr)
        em.feed(2 * max(r - ap, r0 * 0.5), z_end + ap, fr)
        em.rapid(2 * max(r - ap, r0 * 0.5), front)
    # The bore where it is reachable from the face (a running minimum), roughed along once as the outside is.
    reach_in = np.minimum.accumulate(bore_r)
    rough_in = np.maximum(reach_in - LEAVE_MM, r0)
    if float(rough_in.max()) > r0 + 1e-6:
        _along(em, b_zs, rough_in, fr)
        em.feed(2 * max(float(rough_in[-1]) - 0.5, r0 * 0.5), z_bore, fr)
        em.rapid(2 * max(float(rough_in[-1]) - 0.5, r0 * 0.5), front)

    # Bore, finish: along that profile.
    em.op("FINISH BORE", cut["vc_finish"] * BORE_VC, cutter=BORING_BAR, ap=LEAVE_MM, kind="boring")
    _along(em, b_zs, reach_in, ff)
    em.feed(2 * max(float(reach_in[-1]) - 0.5, 0.0), z_bore, ff)
    em.rapid(2 * max(float(reach_in[-1]) - 0.5, 0.0), front)
    _groove(em, "GROOVE BORE", b_zs, bore_r, True, cut, max_rpm, left)


_HEAD = re.compile(r"^O\d+ \([^)]*\)", re.MULTILINE)
_TOOL_CALL = re.compile(r"^T(\d+) M06", re.MULTILINE)


def live_tool_work(shape: Any, material: str, max_rpm: float, max_feed_mm_min: float, threads: Optional[Sequence[Thread]],
                   turned: Dict[str, Any], made_elsewhere: Optional[Sequence[Sequence[int]]] = None) -> Optional[Dict[str, Any]]:
    """
    What turning cannot make (holes off the axis, cross holes, slots, flats, pockets, their threads), milled and drilled from the turned
    piece by the mill planner (cam/generate.py, `turned`): a lathe's live tools run these programs, or a mill after the lathe. Its
    setups are the same two clampings as the lathe ops (top: op 1's face) and the directions the spindle indexes the part to. Only the
    setups that cut are kept; None when nothing is left to cut, estimate or name as not made, and no thread on the axis is handed
    back for the lathe to turn (`axis_threaded`).
    """
    plan = generate(shape, material, max_rpm, max_feed_mm_min, threads, turned=turned, made_elsewhere=made_elsewhere)
    cutting = [p for p in plan["programs"] if any(isinstance(st, Move) and st.kind != "rapid" for st in parse(p["gcode"], "mill").steps)]
    if not cutting and not plan["estimated"] and not plan["not_generated"] and not plan.get("axis_threaded"):
        return None
    for k, p in enumerate(cutting, start=1):
        # After the two lathe ops, under a title that says how it is read (cam/gcode.py reading_kind).
        p["name"] = f"{LIVE_TOOL_TITLE} {k} - {p['name'].split(' - ', 1)[-1]}"
        p["gcode"] = _HEAD.sub(f"O{k + 2:04d} ({p['name']})", p["gcode"], count=1)
    # The tools those programs call (the planner also lists the ones it set up for work a turned piece does not need, its facing).
    called = {int(m.group(1)) for p in cutting for m in _TOOL_CALL.finditer(p["gcode"])}
    return {**plan, "programs": cutting, "tools": [t for t in plan["tools"] if t["number"] in called]}


def _ring_work(features: Sequence[Dict[str, Any]], zs: np.ndarray, r_out: np.ndarray, split: int, group: str,
               not_generated: List[str]) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """
    Where the drawing's turned threads and knurls lie on the profile, for op 1 and for op 2: each on a stretch of the outside whose
    diameter is its size (a thread drawn at its size or at its minor diameter), the one nearest its stated length, within the op that
    turns most of it. One the profile has no diameter for is named in `not_generated`. Each: {kind, s0, s1, r, pitch, feed, label},
    s0 and s1 the stretch's ends along the axis.
    """
    ops: Tuple[List[Dict[str, Any]], List[Dict[str, Any]]] = ([], [])
    dz = float(zs[1] - zs[0]) if len(zs) > 1 else 0.0

    def edge(i: int, up: bool) -> float:
        """Where slice i's stretch ends: half way to the next slice, or the part's own end face beyond its last slice."""
        return float(zs[i]) + (dz if i == len(zs) - 1 else dz / 2.0) if up else float(zs[i]) - (dz if i == 0 else dz / 2.0)
    taken = np.zeros(len(zs), dtype=bool)
    for f in features:
        kind, size, pitch = str(f["kind"]), float(f["diameter"]), (float(f["pitch"]) if f.get("pitch") else None)
        label = str(f.get("label") or f"D{size:g}")
        if kind == "thread" and pitch is None:
            not_generated.append(f"thread {label}: its pitch is not stated")
            continue
        under = THREAD_MINOR * pitch if kind == "thread" and pitch is not None else 0.0
        fits = (2 * r_out <= size + SIZE_TOL_MM) & (2 * r_out >= size - under - SIZE_TOL_MM) & ~taken
        runs = _runs(fits)
        for _ in range(max(1, int(f.get("count") or 1))):
            if not runs:
                not_generated.append(f"{'thread' if kind == 'thread' else 'knurl'} {label}: the model has no turned diameter of its size")
                break
            want = float(f["length"]) if f.get("length") else None
            lo, hi = min(runs, key=lambda r: abs((r[1] - r[0] + 1) * dz - want) if want else -(r[1] - r[0]))
            runs.remove((lo, hi))
            # The op that turns most of the stretch makes all of it (op 1: from the front, the high end). One that lies across the
            # split is on the largest diameter, which either op's tool reaches along.
            front = (hi - max(lo, split) + 1) >= (min(hi, split - 1) - lo + 1)
            s_near, s_far = (edge(hi, True), edge(lo, False)) if front else (edge(lo, False), edge(hi, True))
            if want and want < abs(s_near - s_far):
                s_far = s_near + math.copysign(want, s_far - s_near)        # a thread shorter than its diameter starts at the op's end
            taken[lo:hi + 1] = True
            ops[0 if front else 1].append({"kind": kind, "s0": s_near, "s1": s_far, "r": size / 2.0, "pitch": pitch, "label": label,
                                           "feed": knurl_feed(group, pitch)})
    return ops


def generate_turning(shape: Any, material: str = "steel", max_rpm: float = 4000.0, max_feed_mm_min: float = 10000.0,
                     bar: Optional[Tuple[float, float, float]] = None, threads: Optional[Sequence[Thread]] = None,
                     features: Optional[Sequence[Dict[str, Any]]] = None,
                     made_elsewhere: Optional[Sequence[Sequence[int]]] = None) -> Dict[str, Any]:
    """
    `bar`: the piece the part's material is bought as (the quote's stock): its outside diameter, its length and its bore (0 for a solid
    bar), in mm. The part is turned from it, so the time and the material cost are of one piece. Without it, or when it does not hold the
    model, a bar is assumed (BAR_OVER_MM, FACE_STOCK_MM) and said.
    `threads`: the tapped threads the part's drawing or model calls for (cam/generate.py): its off-axis holes at their sizes are tapped.
    `features`: what the drawing calls for on the turned diameters, which a model does not carry: each {kind: "thread" or "knurl",
    diameter, pitch, length, count, label} in mm (length and, for a knurl, pitch may be absent).
    `made_elsewhere`: the features another process of the part's route makes (cam/generate.py): not cut or estimated here.
    """
    from OCC.Core.BRepGProp import brepgprop  # type: ignore
    from OCC.Core.GProp import GProp_GProps  # type: ignore

    warnings: List[str] = []
    assumptions: List[str] = []
    not_generated: List[str] = []
    group = material if material in TURNING else "steel"
    if group != material:
        assumptions.append(f"material group '{material}' is not known: cut as steel")
    cut = cutting_data(group)
    assumptions.append(
        f"cutting data for {group}: turning {cut['vc']:g} m/min, rough {cut['f_rough']:g} and finish {cut['f_finish']:g} mm a revolution, "
        f"{cut['ap']:g} mm a side a pass; drilling {cut['drill_vc']:g} m/min (general carbide starting values)")
    assumptions.append(f"roughing leaves {LEAVE_MM:g} mm a side for the finishing passes")

    found = turning_axis(shape)
    if found is None:
        raise ValueError("the model has no cylindrical face to turn about: it is not a turned part")
    axis, on_axis = found
    centre = on_axis - axis * float(np.dot(on_axis, axis))
    probe = Frame(centre, _frame_from(np.zeros(3), across(axis, shape), axis).axes)
    deflection = 0.01
    tris_model, face_of = _mesh(shape, deflection)
    tris = probe.to_local(tris_model.reshape(-1, 3)).reshape(-1, 3, 3)
    z_lo, z_hi = float(tris[:, :, 2].min()), float(tris[:, :, 2].max())
    length = z_hi - z_lo
    n = int(min(400, max(40, length / 0.25)))
    outside = _Outside(shape)
    turned_faces = _turned_faces(shape, centre, axis)
    zs, true_out, true_in, rings = _profile(tris, outside, probe, z_lo, z_hi, n, turned_faces[face_of])
    if not true_out.any():
        raise ValueError("the model's profile could not be read along its axis")
    part_r = float(true_out.max())
    bar_r, face_mm, tube_r = float(math.ceil(part_r + BAR_OVER_MM - 1e-6)), FACE_STOCK_MM, 0.0
    if bar is not None and (bar[0] / 2.0 < part_r - 1e-3 or bar[1] < length - 1e-3):
        warnings.append(f"the stock given (D{bar[0]:g} x {bar[1]:g} mm) does not hold the model (D{2 * part_r:.2f} x {length:.2f} mm): "
                        "turned from an assumed bar")
        bar = None
    if bar is not None:
        bar_r, face_mm, tube_r = bar[0] / 2.0, (bar[1] - length) / 2.0, bar[2] / 2.0
        assumptions.append(f"stock: the {'tube' if tube_r > 0 else 'bar'} the quote buys, D{bar[0]:g} x {bar[1]:g} mm"
                           + (f" with a D{bar[2]:g} bore" if tube_r > 0 else "")
                           + f", {face_mm:.2f} mm to face on each end; turned in two ops, the part turned round between them")
    else:
        assumptions.append(f"stock: a bar {BAR_OVER_MM:g} mm a side over the largest diameter, rounded up to a whole mm, {FACE_STOCK_MM:g} "
                           "mm to face on each end; turned in two ops, the part turned round between them")

    # What turning cannot make, planned first from the piece the lathe leaves (the mesh's own radii): it says which holes on the axis
    # it taps, and those the lathe leaves solid.
    # The ring grooves in the faces: the front's (op 1) are what a tool fed along the axis sees from that end, the back's what it sees
    # from the other and the front has not taken. They are the lathe's, so the piece handed to the live tools has them cut.
    face_grooves = [_face_grooves(true_out, true_in, rings, range(n - 1, -1, -1))]
    face_grooves.append([[st for st in seen if not _both([st], front)]
                         for seen, front in zip(_face_grooves(true_out, true_in, rings, range(n)), face_grooves[0])])
    # The threads the model draws: the lathe turns them, so the piece handed on has them cut and their faces are not the live tools'.
    model_threads = _model_threads(shape, tris, face_of, turned_faces)
    half = (float(zs[1] - zs[0]) if n > 1 else 0.0) / 2.0
    thread_rings: Rings = [[(min(t["crest"], t["root"]), max(t["crest"], t["root"])) for t in model_threads
                            if t["s_lo"] - half <= z <= t["s_hi"] + half] for z in zs]
    if model_threads:
        assumptions.append(f"{len(model_threads)} thread{'s' if len(model_threads) > 1 else ''} drawn in the model as a helix: turned at "
                           "the model's own lead and depth, in the passes the tool makers give for the pitch")
    in_thread = [np.array([t["s_lo"] - half <= z <= t["s_hi"] + half for z in zs]) for t in model_threads]
    turned = {"point": centre, "axis": axis, "x": probe.axes[0], "s": zs, "r_out": true_out, "r_in": true_in,
              "rings": [a + b + c for a, b, c in zip(*face_grooves, thread_rings)],
              "ring_metal_mm3": sum(_thread_metal(tris, face_of, t, zs[m]) for t, m in zip(model_threads, in_thread)),
              "faces": sorted({f for t in model_threads for f in t["faces"]})}
    live: Optional[Dict[str, Any]] = None
    try:
        live = live_tool_work(shape, material, max_rpm, max_feed_mm_min, threads, turned, made_elsewhere)
    except ValueError:
        off_axis = _off_axis_features(shape, axis, centre)
        if off_axis:
            warnings.append(f"{off_axis} holes, slots or flats off the turning axis are not generated: they could not be planned from "
                            "the turned piece")
            not_generated.append(f"{off_axis} holes, slots or flats off the turning axis")
    # The mesh's chords lie inside the true surface by up to its deflection: the turned radius is pushed out, the bore in, by that much.
    r_out = np.where(true_out > 0, true_out + 2 * deflection, 0.0)
    r_in = np.where(true_in > 0, np.maximum(true_in - 2 * deflection, 0.0), 0.0)
    for hole in (live or {}).get("axis_tapped", []):
        ends = sorted(float(np.dot(np.asarray(hole[k]) - centre, axis)) for k in ("entry", "far"))
        tapped = (zs >= ends[0] - 1e-6) & (zs <= ends[1] + 1e-6) & (2 * true_in <= hole["diameter"] + SIZE_TOL_MM)
        r_in = np.where(tapped, 0.0, r_in)
    if (live or {}).get("axis_tapped"):
        assumptions.append("a tapped hole on the turning axis is drilled at its tap drill and tapped with the off-axis work: the lathe "
                           "leaves it solid")

    # Op 1 turns the front (+z) up to the largest diameter, op 2 the back: each end's part of the profile, read from its own face.
    peak = np.nonzero(r_out >= r_out.max() - 1e-3)[0]
    split = int(peak[len(peak) // 2])
    # The bore is not cut at that diameter: each op bores from its face as far as the bore is open. A through bore is made from the
    # front through its narrowest stretch, whole when it has no wider part behind it, as far as a boring bar reaches (BORE_REACH_XD);
    # deeper, each op bores half of the narrowest stretch.
    bore_from = 0
    if bool((r_in > 0).all()):
        neck = np.nonzero(r_in <= float(r_in.min()) + SIZE_TOL_MM)[0]
        deep = z_hi - float(zs[neck[0]]) > BORE_REACH_XD * 2.0 * float(r_in.min())
        bore_from = int((neck[0] + neck[-1] + 1) // 2) if deep else int(neck[0])
    through_op1 = bool((r_in > 0).all()) and bore_from == 0
    if through_op1:
        assumptions.append("the through bore is drilled and bored whole from op 1; op 2 faces its end to the bore, not to the centre")
    ring_work = _ring_work(features or [], zs, true_out, split, group, not_generated)
    bore_threads: Tuple[List[Dict[str, Any]], List[Dict[str, Any]]] = ([], [])
    for t in model_threads:
        label = f"D{2 * max(t['crest'], t['root']):.4g}x{t['pitch']:g}"
        mid = int(np.argmin(np.abs(zs - (t["s_lo"] + t["s_hi"]) / 2.0)))
        if t["internal"]:
            if true_in[mid] <= 0:
                not_generated.append(f"thread {label} in the bore: the bore it is in is not turned")
                continue
            front = mid >= bore_from            # the op that bores there turns it
            bore_threads[0 if front else 1].append({**t, "label": label, "s0": t["s_hi"] if front else t["s_lo"],
                                                    "s1": t["s_lo"] if front else t["s_hi"]})
        elif not any(w["kind"] == "thread" and min(w["s0"], w["s1"]) < t["s_hi"] and max(w["s0"], w["s1"]) > t["s_lo"]
                     for op in ring_work for w in op):          # not one the drawing already calls for
            front = mid >= split
            ring_work[0 if front else 1].append({"kind": "thread", "s0": t["s_hi"] if front else t["s_lo"], "s1": t["s_lo"] if front else t["s_hi"],
                                                 "r": t["crest"], "pitch": t["pitch"], "depth": t["crest"] - t["root"], "label": label,
                                                 "feed": 0.0})
    # A thread the drawing or the model's data calls for in a bore on the axis, too wide for a tap (the live tools hand it back): the
    # lathe has bored it and turns the thread, from its minor diameter out to its size at its pitch (ISO 68-1: THREAD_MINOR). One the
    # model also draws as a helix is turned once, as drawn.
    for hole in (live or {}).get("axis_threaded", []):
        ends = sorted(float(np.dot(np.asarray(hole[k]) - centre, axis)) for k in ("entry", "far"))
        if any(t["internal"] and t["s_lo"] < ends[1] and t["s_hi"] > ends[0] for t in model_threads):
            continue
        mid = int(np.argmin(np.abs(zs - (ends[0] + ends[1]) / 2.0)))
        if true_in[mid] <= 0:
            not_generated.append(f"thread {hole['size']} in the bore: the bore it is in is not turned")
            continue
        front = mid >= bore_from
        s0, s1 = (ends[1], ends[0]) if front else (ends[0], ends[1])
        if hole.get("length") and float(hole["length"]) < abs(s1 - s0):
            s1 = s0 + math.copysign(float(hole["length"]), s1 - s0)
        root = float(hole["nominal"]) / 2.0
        bore_threads[0 if front else 1].append({"crest": root - THREAD_MINOR * float(hole["pitch"]) / 2.0, "root": root,
                                                "pitch": float(hole["pitch"]), "label": str(hole["size"]), "s0": s0, "s1": s1})
    if (live or {}).get("axis_threaded"):
        assumptions.append("a thread in a bore on the turning axis too wide for a tap is turned with a threading bar after the bore, "
                           "in the passes the tool makers give for its pitch")
    programs = []
    turret: Dict[str, Dict[str, Any]] = {}
    for op_no, title, idx, bore_idx, sign, face_z, open_r in (
        (1, "OP 1 - FRONT", np.arange(len(zs) - 1, split - 1, -1), np.arange(len(zs) - 1, bore_from - 1, -1), 1.0, z_hi, tube_r),
        (2, "OP 2 - BACK, TURNED ROUND", np.arange(0, split), np.arange(0, bore_from if bool((r_in > 0).all()) else len(zs)), -1.0, z_lo,
         float(r_in[0]) if through_op1 else tube_r),
    ):
        if len(idx) == 0:
            continue
        # The op's frame: its Z out of its own face, zero on the finished face, its X the probe's.
        frame = _frame_from(probe.to_model(np.array([0.0, 0.0, face_z])), probe.axes[0], axis * sign)

        def local(s_along: Any) -> Any:                               # 0 at the op's face, negative into the part
            return (s_along - face_z) * sign
        bore_zs, bore_r = local(zs[bore_idx]), r_in[bore_idx]
        if op_no == 1 and through_op1:
            # Through the stock still on the far end, which op 2 faces off.
            bore_zs, bore_r = np.append(bore_zs, -(length + face_mm + 1.0)), np.append(bore_r, bore_r[-1])
        work = [{**w, "z0": local(w["s0"]), "z1": local(w["s1"])} for w in ring_work[op_no - 1]]
        em = _Emitter(title, frame, max_rpm, turret=turret)
        _op(em, local(zs[idx]), r_out[idx], bore_r, bar_r, cut, max_rpm, warnings, face_mm, tube_r, open_r, bore_zs, work, not_generated)
        _groove_face(em, local(zs), face_grooves[op_no - 1], range(n - 1, -1, -1) if op_no == 1 else range(n), cut, max_rpm, not_generated)
        for w in bore_threads[op_no - 1]:
            _thread_bore(em, {**w, "z0": local(w["s0"]), "z1": local(w["s1"])}, cut, max_rpm)
        programs.append({"name": title, "frame": f"op {op_no}", "gcode": em.end()})

    if live:
        programs += live["programs"]
        if live["programs"]:
            assumptions.append("holes, slots and flats off the turning axis are cut from the turned piece by live tools (or on a mill "
                               "after the lathe), planned as a mill plans them")
        assumptions += live["assumptions"]
        warnings += live["warnings"]
        not_generated += live["not_generated"]
    assumptions.append("the part is turned from a sawn piece and faced on both ends: nothing is parted off")
    warnings += [f"not generated: {what}" for what in not_generated if not live or what not in live["not_generated"]]

    props = GProp_GProps()
    brepgprop.VolumeProperties(shape, props)
    part_mm3 = abs(props.Mass())
    stock_mm3 = math.pi * (bar_r ** 2 - tube_r ** 2) * (length + 2 * face_mm)
    return {
        "version": VERSION,
        "material_group": group,
        "tools": lathe_tools(turret, max_rpm) + (live["tools"] if live else []),
        "programs": programs,
        "stock_mm": [2.0 * bar_r, round(length + 2 * face_mm, 3)],
        "volumes_mm3": {"stock": round(stock_mm3, 1), "part": round(part_mm3, 1), "to_remove": round(stock_mm3 - part_mm3, 1)},
        "unreached_pct": live["unreached_pct"] if live else 0.0,
        "holes": live["holes"] if live else {"drilled": 0, "found": 0},
        "estimated": live["estimated"] if live else [],
        "not_generated": list(dict.fromkeys(not_generated)),
        "assumptions": assumptions,
        "warnings": list(dict.fromkeys(warnings)),
        "kind": "lathe",
    }


def _thread_bore(em: _Emitter, w: Dict[str, Any], cut: Dict[str, float], max_rpm: float) -> None:
    """
    A thread in the bore, turned with an internal threading bar: `w` {z0, z1 (its ends, z0 nearer the op's face), crest, root (its
    radii: the bore's and the bottom of the thread), pitch, label}. The passes are the pitch's (THREAD_PASSES), each deeper by Sandvik's
    infeed formula as on the outside, from the bore out to the thread's own depth in the model.
    """
    crest, pitch = float(w["crest"]), float(w["pitch"])
    depth, passes = float(w["root"]) - crest, thread_passes(pitch)
    rpm = min(max_rpm, cut["thread_vc"] * 1000.0 / (math.pi * 2 * float(w["root"])))
    clear = max(crest - CLEAR_MM, 0.0)
    em.op(f"THREAD BORE {w['label']}", cut["thread_vc"], rpm, cutter=f"carbide internal threading insert, {pitch:g} mm pitch",
          ap=round(depth, 3), kind="threading")
    for k in range(1, passes + 1):
        em.rapid(2 * clear, float(w["z0"]) + CLEAR_MM)
        em.rapid(2 * (crest + depth * math.sqrt((0.3 if k == 1 else k - 1.0) / (passes - 1.0))), float(w["z0"]) + CLEAR_MM)
        em.thread(float(w["z1"]), pitch)
        em.rapid(2 * clear, float(w["z1"]))
    em.rapid(2 * clear, float(w["z0"]) + CLEAR_MM)


def _model_threads(shape: Any, tris: np.ndarray, face_of: np.ndarray, turned: np.ndarray) -> List[Dict[str, Any]]:
    """
    The threads the model draws as helices about the turning axis. A cylindrical face about the axis bounded by a helix that winds
    more than a full turn (in one face, or in the several a CAD system cuts it into) is a thread's crest or its flat root, its lead
    the rise of that helix a turn. The faces beside it are the flanks: they run to the thread's other radius. Each: {internal, crest, root (radii), pitch, s_lo, s_hi
    (its ends along the axis), faces (the model's faces that are the thread: a lathe's work, though only the crest is a surface of
    revolution)}. `tris`: the model's triangles in the turning frame, `face_of` their faces, `turned` whether each face is turned.
    """
    from OCC.Core.BRep import BRep_Tool  # type: ignore
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.GeomAbs import GeomAbs_Cylinder, GeomAbs_Plane  # type: ignore
    from OCC.Core.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_REVERSED  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer, topexp  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore
    from OCC.Core.TopTools import (TopTools_IndexedDataMapOfShapeListOfShape, TopTools_IndexedMapOfShape,  # type: ignore
                                   TopTools_ListIteratorOfListOfShape)

    faces = TopTools_IndexedMapOfShape()
    topexp.MapShapes(shape, TopAbs_FACE, faces)
    if faces.Size() != len(turned):
        return []               # a face met twice: the explorer's count is not the map's, the faces cannot be told apart by number
    by_edge = TopTools_IndexedDataMapOfShapeListOfShape()
    topexp.MapShapesAndAncestors(shape, TopAbs_EDGE, TopAbs_FACE, by_edge)
    rad = np.linalg.norm(tris[:, :, :2], axis=2)

    def span(k: int) -> Optional[Tuple[float, float, float, float]]:
        """Face k's radii and its ends along the axis, from its triangles: (nearest, furthest, low end, high end)."""
        mine = face_of == k
        if not mine.any():
            return None
        return float(rad[mine].min()), float(rad[mine].max()), float(tris[mine][:, :, 2].min()), float(tris[mine][:, :, 2].max())

    def beside(k: int) -> List[int]:
        out: List[int] = []
        exp = TopExp_Explorer(faces.FindKey(k + 1), TopAbs_EDGE)
        while exp.More():
            i = by_edge.FindIndex(exp.Current())
            if i:
                it = TopTools_ListIteratorOfListOfShape(by_edge.FindFromIndex(i))
                while it.More():
                    j = faces.FindIndex(it.Value()) - 1
                    if j != k and j not in out:
                        out.append(j)
                    it.Next()
            exp.Next()
        return out

    def plane(k: int) -> bool:
        return BRepAdaptor_Surface(topods.Face(faces.FindKey(k + 1)), True).GetType() == GeomAbs_Plane

    # The strips: each cylindrical face about the axis with a helical edge (on the cylinder a straight line of turn and height),
    # with that edge's lead and how far it winds. A strip cut at the cylinder's seam is several faces: they are one by their radius,
    # their side and their lead, and together wind more than a turn.
    strips: Dict[Tuple[bool, float, float], List[Tuple[int, float]]] = {}
    for k in range(len(turned)):
        if not turned[k]:
            continue
        face = topods.Face(faces.FindKey(k + 1))
        surf = BRepAdaptor_Surface(face, True)
        if surf.GetType() != GeomAbs_Cylinder:
            continue
        lead, longest = 0.0, 0.0
        exp = TopExp_Explorer(face, TopAbs_EDGE)
        while exp.More():
            on_face = BRep_Tool.CurveOnSurface(topods.Edge(exp.Current()), face)
            exp.Next()
            if not on_face or on_face[0] is None:
                continue
            line, t0, t1 = on_face[0], on_face[1], on_face[2]
            a, b = line.Value(t0), line.Value(t1)
            du, dv = b.X() - a.X(), b.Y() - a.Y()
            if abs(du) <= longest or abs(du) < 1e-3 or abs(dv) < 1e-6:
                continue
            # On the line from end to end: as far along it in turn as in height (HELIX_TOL), wherever the curve's own parameter puts it.
            straight = all(abs((p.X() - a.X()) / du - (p.Y() - a.Y()) / dv) < HELIX_TOL
                           for p in (line.Value(t0 + f * (t1 - t0)) for f in (0.25, 0.5, 0.75)))
            if straight:
                longest, lead = abs(du), 2.0 * math.pi * abs(dv / du)
        if lead > 0.0:          # the strip winds as far as the face reaches round the cylinder (its helix may be cut into turns)
            key = (face.Orientation() == TopAbs_REVERSED, round(float(surf.Cylinder().Radius()), 2), round(lead, 2))
            strips.setdefault(key, []).append((k, abs(surf.LastUParameter() - surf.FirstUParameter())))

    threads: List[Dict[str, Any]] = []
    taken: set = set()
    for (internal, r, lead), group in strips.items():
        own = [k for k, _w in group]
        if sum(w for _k, w in group) <= 2.0 * math.pi + 1e-3 or taken & set(own):
            continue
        flanks = sorted({j for k in own for j in beside(k) if j not in own and not plane(j) and not turned[j] and span(j) is not None})
        if not flanks:
            continue
        lo, hi = min(span(j)[0] for j in flanks), max(span(j)[1] for j in flanks)       # type: ignore[index]
        other = hi if hi - r > r - lo else lo
        if abs(other - r) < GROOVE_MIN_MM:
            continue
        near, far = min(r, other), max(r, other)
        mine = {*own, *flanks}
        for j in {j for f in flanks for j in beside(f)} - mine:        # the root between the flanks, the runout at an end
            sp = span(j)
            if sp is not None and not plane(j) and sp[0] >= near - SIZE_TOL_MM and sp[1] <= far + SIZE_TOL_MM:
                mine.add(j)
        spans = [sp for sp in (span(j) for j in mine) if sp is not None]
        taken |= mine
        threads.append({"internal": internal, "crest": near if internal else far, "root": far if internal else near,
                        "pitch": lead, "s_lo": min(sp[2] for sp in spans), "s_hi": max(sp[3] for sp in spans),
                        "faces": sorted(mine)})
    return threads


def _turned_faces(shape: Any, point: np.ndarray, axis: np.ndarray) -> np.ndarray:
    """For each face of the shape, in the order a face explorer visits them (_mesh's): whether it is a surface of revolution about the axis."""
    from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore
    out: List[bool] = []
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    while exp.More():
        out.append(turned_face(topods.Face(exp.Current()), point, axis))
        exp.Next()
    return np.array(out, dtype=bool)


def _off_axis_features(shape: Any, axis: np.ndarray, centre: np.ndarray) -> int:
    """How many cylindrical faces are holes not on the turning axis (cross holes, holes on a pitch circle): what a lathe alone cannot make."""
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.GeomAbs import GeomAbs_Cylinder  # type: ignore
    from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore

    seen = set()
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    while exp.More():
        face = topods.Face(exp.Current())
        exp.Next()
        surf = BRepAdaptor_Surface(face, True)
        if surf.GetType() != GeomAbs_Cylinder:
            continue
        cyl = surf.Cylinder()
        d = cyl.Axis().Direction()
        a = np.array([d.X(), d.Y(), d.Z()])
        loc = cyl.Location()
        o = np.array([loc.X(), loc.Y(), loc.Z()])
        on_axis = abs(abs(float(np.dot(a, axis))) - 1.0) < 1e-4 and np.linalg.norm(np.cross(o - centre, axis)) < 0.05
        if on_axis:
            continue
        foot = o - a * float(np.dot(o, a))
        seen.add((tuple(np.round(np.abs(a), 3)), tuple(np.round(foot, 1)), round(cyl.Radius(), 2)))
    return len(seen)
