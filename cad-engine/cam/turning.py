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

Not generated, and said so: features off the turning axis (cross holes, holes on a pitch circle, slots, flats): they need live tooling
or a mill; grooves and undercuts behind a shoulder (a grooving tool); threads; parting off.
"""
from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

from cam.generate import MODEL_BANNER, Frame, _frame_from, _mesh, _Outside, _uv_bounds

VERSION = "cam-turn-2"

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
BAR_OVER_MM = 2.0        # bar radius over the largest turned radius
FACE_STOCK_MM = 1.5      # to face on each end
LEAVE_MM = 0.5           # roughing leaves this much a side for the finish pass (Sandvik: finishing ap at least 2/3 of the nose radius)
CLEAR_MM = 2.0           # clearance in Z in front of the face, and in X over the bar
DRILLS = (32.0, 25.0, 20.0, 16.0, 12.0, 10.0, 8.0, 6.0, 5.0, 4.0, 3.0)


def turning_axis(shape: Any) -> Optional[Tuple[np.ndarray, np.ndarray]]:
    """The turning axis (unit direction, a point on it) or None: the box direction most of the cylindrical area runs along."""
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.GeomAbs import GeomAbs_Cylinder  # type: ignore
    from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore

    weight = np.zeros(3)
    largest: Dict[int, Tuple[float, np.ndarray]] = {}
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
        k = int(np.argmax(np.abs(axis)))
        if abs(axis[k]) < 0.9999:
            continue
        u0, u1, v0, v1 = _uv_bounds(face)
        if not all(math.isfinite(v) for v in (u0, u1, v0, v1)):
            continue
        r = cyl.Radius()
        weight[k] += r * (u1 - u0) * (v1 - v0)
        loc = cyl.Location()
        if k not in largest or r > largest[k][0]:
            largest[k] = (r, np.array([loc.X(), loc.Y(), loc.Z()]))
    if not weight.any():
        return None
    k = int(np.argmax(weight))
    direction = np.eye(3)[k]
    return direction, largest[k][1]


def _profile(tris: np.ndarray, outside: _Outside, frame: Frame, z_lo: float, z_hi: float, n: int) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """At n slices along the axis (frame z): the slice heights, the outside radius to turn and the bore radius (0 where the axis is metal)."""
    zs = np.linspace(z_lo, z_hi, n + 2)[1:-1]
    r_out = np.zeros(n)
    r_in = np.zeros(n)
    z0, z1 = tris[:, :, 2].min(axis=1), tris[:, :, 2].max(axis=1)
    for i, z in enumerate(zs):
        sel = (z0 < z) & (z1 > z)
        t = tris[sel]
        pts = []
        for a, b in ((0, 1), (1, 2), (2, 0)):
            pa, pb = t[:, a], t[:, b]
            cross = (pa[:, 2] - z) * (pb[:, 2] - z) < 0
            if cross.any():
                f = ((z - pa[cross, 2]) / (pb[cross, 2] - pa[cross, 2]))[:, None]
                pts.append(pa[cross, :2] + f * (pb[cross, :2] - pa[cross, :2]))
        if not pts:
            continue
        rad = np.linalg.norm(np.vstack(pts), axis=1)
        r_out[i] = rad.max()
        if outside(frame.to_model(np.array([0.0, 0.0, z]))):
            r_in[i] = rad.min()
    return zs, r_out, r_in


class _Emitter:
    """Lathe G-code of one op, in the op's own coordinates: X a diameter, Z0 the finished face, the part at negative Z."""

    def __init__(self, title: str, frame: Optional[Frame], max_rpm: float, banner: str = MODEL_BANNER):
        # `frame` None: planned from a drawing, tied to no model.
        head = f"O{1 if 'OP 1' in title else 2:04d} ({title})" + (f" {frame.comment()}" if frame is not None else "") + f" {banner}"
        self.lines = ["%", head, "G21 G18 G40 G80 G99", f"G50 S{int(max_rpm)}"]
        self.tool = 0
        self.labels: List[str] = []

    def op(self, label: str, vc: float, rpm: Optional[float] = None) -> None:
        self.tool += 1
        self.labels.append(label)
        self.lines += [f"({label})", f"T{self.tool:02d}{self.tool:02d}"]
        self.lines.append(f"G97 S{int(rpm)} M03" if rpm else f"G96 S{int(vc)} M03")

    def speed(self, vc: float) -> None:
        """A new constant surface speed within the operation (the finish pass of a face)."""
        self.lines.append(f"G96 S{int(vc)}")

    def rapid(self, x_dia: float, z: float) -> None:
        self.lines.append(f"G00 X{x_dia:.3f} Z{z:.3f}")

    def feed(self, x_dia: float, z: float, f: float) -> None:
        self.lines.append(f"G01 X{x_dia:.3f} Z{z:.3f} F{f:.3f}")

    def end(self) -> str:
        return "\n".join(self.lines + ["M05", "M30", "%"]) + "\n"


def _passes(r_from: float, r_to: float, ap: float, outward: bool) -> List[float]:
    """Radii of the rough passes from r_from towards r_to (inwards on the outside diameter, outwards in a bore), ap apart, the last at r_to."""
    out: List[float] = []
    r = r_from
    while (r - ap > r_to + 1e-6) if not outward else (r + ap < r_to - 1e-6):
        r = r - ap if not outward else r + ap
        out.append(r)
    out.append(r_to)
    return out


def _op(em: _Emitter, zs: np.ndarray, r_out: np.ndarray, r_in: np.ndarray, bar_r: float, cut: Dict[str, float],
        max_rpm: float, warnings: List[str]) -> None:
    """
    One op: `zs` run from the op's face (0) into the part (negative), only the part of the length this op turns. The profile beyond the
    op's reach is the other op's.
    """
    ap, fr, ff = cut["ap"], cut["f_rough"], cut["f_finish"]
    front = CLEAR_MM
    # Face: the stock's face allowance roughed off in passes to the finish allowance, then one finish pass to Z0, to the centre (the bar
    # is solid until drilled). The tool makers give no facing data of their own: the OD values are used (Mitsubishi, Sandvik cases).
    em.op("FACE", cut["vc"])
    leave = min(LEAVE_MM, FACE_STOCK_MM)
    for z in _passes(FACE_STOCK_MM, leave, ap, outward=False):
        em.rapid(2 * bar_r + 2 * CLEAR_MM, z)
        em.feed(0.0, z, fr)
        em.rapid(0.0, z + 1.0)
        em.rapid(2 * bar_r + 2 * CLEAR_MM, z + 1.0)
    em.speed(cut["vc_finish"])
    em.rapid(2 * bar_r + 2 * CLEAR_MM, 0.0)
    em.feed(0.0, 0.0, ff)
    em.rapid(0.0, 1.0)
    em.rapid(2 * bar_r + 2 * CLEAR_MM, 1.0)

    # Outside diameter, rough: each pass runs from the face along -Z until the profile (plus what the finish leaves) rises above it.
    target = r_out.max() + LEAVE_MM if len(r_out) else bar_r
    em.op("ROUGH OD", cut["vc"])
    behind = 0
    for r in _passes(bar_r, min(float(r_out.min()) + LEAVE_MM, target) if len(r_out) else bar_r, ap, outward=False):
        blocked = np.nonzero(r_out + LEAVE_MM > r + 1e-6)[0]
        if blocked.size and blocked[0] == 0:
            continue
        # The pass ends on the last slice clear of the shoulder: the shoulder lies between it and the next.
        z_end = float(zs[blocked[0] - 1]) if blocked.size else float(zs[-1])
        if blocked.size and (r_out[blocked[0]:] + LEAVE_MM < r - 0.05).any():
            behind += 1
        em.rapid(2 * r, front)
        em.feed(2 * r, z_end, fr)
        em.feed(2 * (r + ap), z_end + ap, fr)          # out at 45 degrees
        em.rapid(2 * bar_r + 2 * CLEAR_MM, z_end + ap)
        em.rapid(2 * bar_r + 2 * CLEAR_MM, front)
    if behind:
        warnings.append("grooves or undercuts behind a shoulder on the outside diameter need a grooving tool: not generated")

    # Outside diameter, finish: along the profile where it is reachable from the face (a running maximum: what lies behind a shoulder is
    # the grooving tool's).
    em.op("FINISH OD", cut["vc_finish"])
    reach = np.maximum.accumulate(r_out)
    em.rapid(2 * float(reach[0]), front)
    prev = float(reach[0])
    for z, r in zip(zs, reach):
        if r > prev + 1e-9:
            em.feed(2 * float(r), float(z) + float(zs[0] - zs[1]) if len(zs) > 1 else float(z), ff)  # up the shoulder before passing it
        em.feed(2 * float(r), float(z), ff)
        prev = float(r)
    em.rapid(2 * bar_r + 2 * CLEAR_MM, float(zs[-1]) if len(zs) else 0.0)
    em.rapid(2 * bar_r + 2 * CLEAR_MM, front)

    # Bore: the run of slices from the face where the axis is not metal.
    open_run = 0
    while open_run < len(r_in) and r_in[open_run] > 0:
        open_run += 1
    if open_run == 0:
        return
    bore = r_in[:open_run]
    z_bore = float(zs[open_run - 1])
    smallest = float(bore.min())
    drill = next((d for d in DRILLS if d <= 2 * smallest - 2 * LEAVE_MM), None)
    if drill is None:
        warnings.append(f"a bore of D{2 * smallest:.1f} is under the smallest drill (D{DRILLS[-1]:g}): not generated")
        return
    rpm = min(max_rpm, cut["drill_vc"] * 1000.0 / (math.pi * drill))
    f_drill = min(0.4, cut["drill_f"] * drill)
    em.op(f"DRILL D{drill:g}", cut["drill_vc"], rpm)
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
    em.op("ROUGH BORE", cut["vc"] * BORE_VC)
    for r in _passes(r0, float(bore.max()) - LEAVE_MM, ap, outward=True):
        if r <= r0 + 1e-6:
            continue
        narrow = np.nonzero(bore - LEAVE_MM < r - 1e-6)[0]
        if narrow.size and narrow[0] == 0:
            continue
        z_end = float(zs[narrow[0] - 1]) if narrow.size else z_bore
        em.rapid(2 * r, front)
        em.feed(2 * r, z_end, fr)
        em.feed(2 * max(r - ap, r0 * 0.5), z_end + ap, fr)
        em.rapid(2 * max(r - ap, r0 * 0.5), front)

    # Bore, finish: along the bore where it is reachable from the face (a running minimum).
    em.op("FINISH BORE", cut["vc_finish"] * BORE_VC)
    reach_in = np.minimum.accumulate(bore)
    em.rapid(2 * float(reach_in[0]), front)
    prev = float(reach_in[0])
    for k, (zz, r) in enumerate(zip(zs[:open_run], reach_in)):
        if r < prev - 1e-9 and k > 0:
            em.feed(2 * float(r), float(zs[k - 1]), ff)      # in to the step before passing it
        em.feed(2 * float(r), float(zz), ff)
        prev = float(r)
    em.feed(2 * max(float(reach_in[-1]) - 0.5, 0.0), float(zs[open_run - 1]), ff)
    em.rapid(2 * max(float(reach_in[-1]) - 0.5, 0.0), front)


def generate_turning(shape: Any, material: str = "steel", max_rpm: float = 4000.0, max_feed_mm_min: float = 10000.0) -> Dict[str, Any]:
    from OCC.Core.BRepGProp import brepgprop  # type: ignore
    from OCC.Core.GProp import GProp_GProps  # type: ignore

    warnings: List[str] = []
    assumptions: List[str] = []
    group = material if material in TURNING else "steel"
    if group != material:
        assumptions.append(f"material group '{material}' is not known: cut as steel")
    cut = TURNING[group]
    assumptions.append(
        f"cutting data for {group}: turning {cut['vc']:g} m/min, rough {cut['f_rough']:g} and finish {cut['f_finish']:g} mm a revolution, "
        f"{cut['ap']:g} mm a side a pass; drilling {cut['drill_vc']:g} m/min (general carbide starting values)")
    assumptions.append(f"stock: a bar {BAR_OVER_MM:g} mm a side over the largest diameter, rounded up to a whole mm, {FACE_STOCK_MM:g} mm "
                       "to face on each end; turned in two ops, the part turned round between them")
    assumptions.append(f"roughing leaves {LEAVE_MM:g} mm a side for the finishing passes")

    found = turning_axis(shape)
    if found is None:
        raise ValueError("the model has no cylindrical face to turn about: it is not a turned part")
    axis, on_axis = found
    x_dir = np.eye(3)[(int(np.argmax(np.abs(axis))) + 1) % 3]
    probe = _frame_from(np.zeros(3), x_dir, axis)
    centre = on_axis - axis * float(np.dot(on_axis, axis))
    probe = Frame(centre, probe.axes)
    deflection = 0.01
    tris_model, _ = _mesh(shape, deflection)
    tris = probe.to_local(tris_model.reshape(-1, 3)).reshape(-1, 3, 3)
    z_lo, z_hi = float(tris[:, :, 2].min()), float(tris[:, :, 2].max())
    length = z_hi - z_lo
    n = int(min(400, max(40, length / 0.25)))
    outside = _Outside(shape)
    zs, r_out, r_in = _profile(tris, outside, probe, z_lo, z_hi, n)
    # The mesh's chords lie inside the true surface by up to its deflection: the turned radius is pushed out, the bore in, by that much.
    r_out = np.where(r_out > 0, r_out + 2 * deflection, 0.0)
    r_in = np.where(r_in > 0, np.maximum(r_in - 2 * deflection, 0.0), 0.0)
    if not r_out.any():
        raise ValueError("the model's profile could not be read along its axis")
    bar_r = math.ceil(float(r_out.max()) - 2 * deflection + BAR_OVER_MM - 1e-6)     # on the true radius, not the mesh-corrected one

    # Op 1 turns the front (+z) up to the largest diameter, op 2 the back: each end's part of the profile, read from its own face.
    peak = np.nonzero(r_out >= r_out.max() - 1e-3)[0]
    split = int(peak[len(peak) // 2])
    programs = []
    tool_labels: List[str] = []
    for op_no, title, idx, sign, face_z in (
        (1, "OP 1 - FRONT", np.arange(len(zs) - 1, split - 1, -1), 1.0, z_hi),
        (2, "OP 2 - BACK, TURNED ROUND", np.arange(0, split), -1.0, z_lo),
    ):
        if len(idx) == 0:
            continue
        # The op's frame: its Z out of its own face, zero on the finished face, its X the probe's.
        frame = _frame_from(probe.to_model(np.array([0.0, 0.0, face_z])), probe.axes[0], axis * sign)
        local_z = (zs[idx] - face_z) * sign                           # 0 at the face, negative into the part
        em = _Emitter(title, frame, max_rpm)
        _op(em, local_z, r_out[idx], r_in[idx], bar_r, cut, max_rpm, warnings)
        programs.append({"name": title, "frame": f"op {op_no}", "gcode": em.end()})
        tool_labels += [t for t in em.labels if t not in tool_labels]

    off_axis = _off_axis_features(shape, axis, centre)
    if off_axis:
        warnings.append(f"{off_axis} holes, slots or flats off the turning axis need live tooling or a mill: not generated")
    warnings.append("threads, grooves and parting off are not generated")

    props = GProp_GProps()
    brepgprop.VolumeProperties(shape, props)
    part_mm3 = abs(props.Mass())
    stock_mm3 = math.pi * bar_r ** 2 * (length + 2 * FACE_STOCK_MM)
    return {
        "version": VERSION,
        "material_group": group,
        "tools": [{"number": i + 1, "kind": "turning", "label": t} for i, t in enumerate(tool_labels)],
        "programs": programs,
        "stock_mm": [2.0 * bar_r, round(length + 2 * FACE_STOCK_MM, 3)],
        "volumes_mm3": {"stock": round(stock_mm3, 1), "part": round(part_mm3, 1), "to_remove": round(stock_mm3 - part_mm3, 1)},
        "unreached_pct": 0.0,
        "holes": {"drilled": 0, "found": 0},
        "assumptions": assumptions,
        "warnings": list(dict.fromkeys(warnings)),
        "kind": "lathe",
    }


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
