from __future__ import annotations

import math
import re
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

from cam.gcode import LIVE_TOOL_TITLE, Move, parse
from cam.generate import MODEL_BANNER, Frame, Thread, _frame_from, _mesh, _Outside, _uv_bounds, generate, turned_face

VERSION = "cam-turn-7"

TURNING: Dict[str, Dict[str, float]] = {
    "aluminium": {"vc": 400.0, "vc_finish": 450.0, "f_rough": 0.30, "f_finish": 0.12, "ap": 3.0, "drill_vc": 200.0, "drill_f": 0.025},
    "steel": {"vc": 220.0, "vc_finish": 260.0, "f_rough": 0.30, "f_finish": 0.15, "ap": 3.0, "drill_vc": 120.0, "drill_f": 0.018},
    "stainless": {"vc": 160.0, "vc_finish": 190.0, "f_rough": 0.25, "f_finish": 0.12, "ap": 2.0, "drill_vc": 50.0, "drill_f": 0.014},
    "titanium": {"vc": 55.0, "vc_finish": 65.0, "f_rough": 0.20, "f_finish": 0.12, "ap": 2.0, "drill_vc": 40.0, "drill_f": 0.012},
    "cast_iron": {"vc": 230.0, "vc_finish": 270.0, "f_rough": 0.35, "f_finish": 0.15, "ap": 3.0, "drill_vc": 150.0, "drill_f": 0.02},
}
BORE_VC, BORE_F, BORE_AP_MAX = 0.8, 0.8, 2.0
GROOVING: Dict[str, Dict[str, float]] = {
    "aluminium": {"groove_vc": 275.0, "groove_f": 0.11, "thread_vc": 175.0, "knurl_vc": 47.0},
    "steel": {"groove_vc": 120.0, "groove_f": 0.075, "thread_vc": 140.0, "knurl_vc": 40.0},
    "stainless": {"groove_vc": 80.0, "groove_f": 0.09, "thread_vc": 100.0, "knurl_vc": 35.0},
    "titanium": {"groove_vc": 45.0, "groove_f": 0.08, "thread_vc": 60.0, "knurl_vc": 15.0},
    "cast_iron": {"groove_vc": 95.0, "groove_f": 0.075, "thread_vc": 100.0, "knurl_vc": 15.0},
}
GROOVE_INSERTS_MM = (4.0, 3.0, 2.0)
GROOVE_STEP = 0.75
GROOVE_DWELL_REVS = 2.0
GROOVE_MIN_MM = 0.1
THREAD_PASSES = ((0.5, 4, 6), (0.75, 4, 7), (1.0, 4, 8), (1.25, 5, 9), (1.5, 6, 10), (1.75, 7, 12), (2.0, 7, 12), (2.5, 8, 14),
                 (3.0, 9, 16), (3.5, 10, 18), (4.0, 11, 18), (5.0, 12, 20), (6.0, 12, 20))
THREAD_DEPTH = 0.614
THREAD_MINOR = 1.0825
KNURL_PITCH_MM = (0.5, 1.0, 1.5, 2.0)
KNURL_F: Dict[str, Tuple[float, float, float, float]] = {
    "aluminium": (0.25, 0.16, 0.13, 0.09), "steel": (0.20, 0.13, 0.10, 0.07), "stainless": (0.17, 0.11, 0.09, 0.06),
    "titanium": (0.17, 0.11, 0.09, 0.06), "cast_iron": (0.17, 0.11, 0.09, 0.06),
}
KNURL_INFEED = 0.075
BORE_REACH_XD = 4.0
FACE_PAST_MM = 0.5
SIZE_TOL_MM = 0.05
OD_INSERT = "carbide turning insert, 0.8 mm nose"
BORING_BAR = "boring bar, carbide insert, 0.8 mm nose"
BAR_OVER_MM = 2.0
FACE_STOCK_MM = 1.5
LEAVE_MM = 0.5
CLEAR_MM = 2.0
DRILLS = (32.0, 25.0, 20.0, 16.0, 12.0, 10.0, 8.0, 6.0, 5.0, 4.0, 3.0)


def cutting_data(group: str) -> Dict[str, float]:
    return {**TURNING[group], **GROOVING[group]}


def turning_axis(shape: Any) -> Optional[Tuple[np.ndarray, np.ndarray]]:
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.GeomAbs import GeomAbs_Cylinder  # type: ignore
    from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore

    found: List[Dict[str, Any]] = []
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

        seen: List[List[Any]] = []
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
                continue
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


BORE_WALL_SHARE = 0.5
TURNED_WALL_POINTS = 3

HELIX_TOL = 0.02

Rings = List[List[Tuple[float, float]]]


def _walled(xy: np.ndarray, rad: np.ndarray) -> bool:
    r = float(rad.min())
    if r < 0.1:
        return False
    near = xy[rad <= r + 0.05]
    ang = np.sort(np.arctan2(near[:, 1], near[:, 0]))
    gaps = np.diff(np.concatenate([ang, [ang[0] + 2.0 * math.pi]]))
    return float(gaps[gaps < math.radians(30.0)].sum()) >= BORE_WALL_SHARE * 2.0 * math.pi


def _profile(tris: np.ndarray, outside: _Outside, frame: Frame, z_lo: float, z_hi: float, n: int,
             turned_tri: Optional[np.ndarray] = None) -> Tuple[np.ndarray, np.ndarray, np.ndarray, Rings]:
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
    if not len(t):
        return np.zeros((0, 2)), np.zeros((0, 2))
    above = t[:, :, 2] > z
    ends = []
    for a, b in ((0, 1), (1, 2), (2, 0)):
        pa, pb = t[:, a], t[:, b]
        dz = pb[:, 2] - pa[:, 2]
        f = np.where(above[:, a] != above[:, b], (z - pa[:, 2]) / np.where(dz == 0.0, 1.0, dz), np.nan)[:, None]
        ends.append(pa[:, :2] + f * (pb[:, :2] - pa[:, :2]))
    e = np.stack(ends, axis=1)
    first = np.argsort(np.isnan(e[:, :, 0]), axis=1, kind="stable")[:, :2]
    rows = np.arange(len(t))
    p, q = e[rows, first[:, 0]], e[rows, first[:, 1]]
    ok = ~(np.isnan(p).any(axis=1) | np.isnan(q).any(axis=1))
    return p[ok], q[ok]


def _thread_metal(tris: np.ndarray, face_of: np.ndarray, thread: Dict[str, Any], zs: np.ndarray) -> float:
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
    return [(max(a0, b0), min(a1, b1)) for a0, a1 in a for b0, b1 in b if min(a1, b1) - max(a0, b0) > 1e-9]


def _face_grooves(r_out: np.ndarray, r_in: np.ndarray, rings: Rings, order: Sequence[int]) -> Rings:
    seen: Rings = [[] for _ in rings]
    window: List[Tuple[float, float]] = [(0.0, math.inf)]
    for i in order:
        if r_out[i] <= 0.0:
            continue
        clear = ([(0.0, float(r_in[i]))] if r_in[i] > 0 else []) + list(rings[i]) + [(float(r_out[i]), math.inf)]
        window = _both(window, clear)
        seen[i] = _both(window, rings[i])
    return seen


def _groove_face(em: "_Emitter", zs: np.ndarray, seen: Rings, order: Sequence[int], cut: Dict[str, float], max_rpm: float,
                 not_generated: List[str]) -> Rings:
    dz = abs(float(zs[1] - zs[0])) if len(zs) > 1 else 0.0
    grooves: List[Dict[str, Any]] = []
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
        insert = next((w for w in GROOVE_INSERTS_MM if w <= width + SIZE_TOL_MM), None)
        if insert is None:
            not_generated.append(f"a ring groove {width:.1f} mm wide in a face, narrower than the narrowest grooving insert ({GROOVE_INSERTS_MM[-1]:g} mm)")
            for i, stretch in g["slices"]:
                cut_rings[i].append(stretch)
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
            bottom = float(zs[deepest])
            em.rapid(2 * float(c), CLEAR_MM)
            em.rapid(2 * float(c), min(z_mouth + CLEAR_MM, CLEAR_MM))
            em.feed(2 * float(c), bottom, cut["groove_f"])
            em.dwell(GROOVE_DWELL_REVS * 60.0 / min(max_rpm, cut["groove_vc"] * 1000.0 / (math.pi * 2 * max(float(c), 0.5))))
            em.rapid(2 * float(c), CLEAR_MM)
        for i, stretch in g["slices"]:
            cut_rings[i].append(stretch)
    return cut_rings


class _Emitter:

    def __init__(self, title: str, frame: Optional[Frame], max_rpm: float, banner: str = MODEL_BANNER,
                 turret: Optional[Dict[str, Dict[str, Any]]] = None):
        head = f"O{1 if 'OP 1' in title else 2:04d} ({title})" + (f" {frame.comment()}" if frame is not None else "") + f" {banner}"
        self.lines = ["%", head, "G21 G18 G40 G80 G99", f"G50 S{int(max_rpm)}"]
        self.turret: Dict[str, Dict[str, Any]] = turret if turret is not None else {}
        self.cutting: Optional[Dict[str, Any]] = None
        self.x = 0.0

    def op(self, label: str, vc: float, rpm: Optional[float] = None, cutter: str = "", ap: float = 0.0, diameter: float = 0.0,
           kind: str = "turning") -> None:
        tool = self.turret.setdefault(label, {"station": len(self.turret) + 1, "cutter": cutter or label, "vc": vc, "rpm": rpm, "ap": ap,
                                              "diameter": diameter, "feed": 0.0, "x_lo": math.inf, "x_hi": 0.0, "kind": kind})
        self.cutting = tool
        self.lines += [f"({label})", f"T{tool['station']:02d}{tool['station']:02d}"]
        self.lines.append(f"G97 S{int(rpm)} M03" if rpm else f"G96 S{int(vc)} M03")

    def speed(self, vc: float) -> None:
        self.lines.append(f"G96 S{int(vc)}")

    def rapid(self, x_dia: float, z: float) -> None:
        self.lines.append(f"G00 X{x_dia:.3f} Z{z:.3f}")
        self.x = x_dia

    def feed(self, x_dia: float, z: float, f: float) -> None:
        self.lines.append(f"G01 X{x_dia:.3f} Z{z:.3f} F{f:.3f}")
        if self.cutting is not None:
            t = self.cutting
            t["feed"], t["x_lo"], t["x_hi"] = max(t["feed"], f), min(t["x_lo"], x_dia, self.x), max(t["x_hi"], x_dia, self.x)
        self.x = x_dia

    def thread(self, z: float, pitch: float) -> None:
        self.lines.append(f"G32 Z{z:.3f} F{pitch:.3f}")
        if self.cutting is not None:
            t = self.cutting
            t["feed"], t["x_lo"], t["x_hi"] = max(t["feed"], pitch), min(t["x_lo"], self.x), max(t["x_hi"], self.x)

    def dwell(self, seconds: float) -> None:
        self.lines.append(f"G04 P{seconds:.2f}")

    def end(self) -> str:
        return "\n".join(self.lines + ["M05", "M30", "%"]) + "\n"


def lathe_tools(turret: Dict[str, Dict[str, Any]], max_rpm: float) -> List[Dict[str, Any]]:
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
    out: List[float] = []
    r = r_from
    while (r - ap > r_to + 1e-6) if not outward else (r + ap < r_to - 1e-6):
        r = r - ap if not outward else r + ap
        out.append(r)
    out.append(r_to)
    return out


def thread_passes(pitch: float) -> int:
    _p, lo, hi = next((row for row in THREAD_PASSES if row[0] >= pitch - 1e-9), THREAD_PASSES[-1])
    return math.ceil((lo + hi) / 2.0)


def knurl_feed(group: str, pitch: Optional[float]) -> float:
    feeds = KNURL_F[group]
    return next((f for limit, f in zip(KNURL_PITCH_MM, feeds) if pitch is not None and pitch <= limit + 1e-9), feeds[-1])


def _runs(mask: np.ndarray) -> List[Tuple[int, int]]:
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
        beside = [float(reach[i0]), float(prof[max(i0 - 1, 0)]), float(prof[min(i1 + 1, len(prof) - 1)])]
        clear_r = max(min(beside) - CLEAR_MM, 0.0) if inside else max(beside) + CLEAR_MM
        first, last = z_near - insert / 2.0, min(z_far + insert / 2.0, z_near - insert / 2.0)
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
    em.rapid(2 * float(radii[0]), CLEAR_MM)
    for k, (z, r) in enumerate(zip(zs, radii)):
        if k > 0 and abs(float(r) - float(radii[k - 1])) > 1e-9:
            em.feed(2 * float(r), float(zs[k - 1]), f)
        em.feed(2 * float(r), float(z), f)


def _op(em: _Emitter, zs: np.ndarray, r_out: np.ndarray, r_in: np.ndarray, bar_r: float, cut: Dict[str, float],
        max_rpm: float, warnings: List[str], face_mm: float = FACE_STOCK_MM, tube_r: float = 0.0, open_r: float = 0.0,
        bore_zs: Optional[np.ndarray] = None, ring_work: Sequence[Dict[str, Any]] = (),
        not_generated: Optional[List[str]] = None) -> None:
    left: List[str] = not_generated if not_generated is not None else []
    ap, fr, ff = cut["ap"], cut["f_rough"], cut["f_finish"]
    front = CLEAR_MM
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

    target = r_out.max() + LEAVE_MM if len(r_out) else bar_r
    em.op("ROUGH OD", cut["vc"], cutter=OD_INSERT, ap=ap)
    for r in _passes(bar_r, min(float(r_out.min()) + LEAVE_MM, target) if len(r_out) else bar_r, ap, outward=False):
        blocked = np.nonzero(r_out + LEAVE_MM > r + 1e-6)[0]
        if blocked.size and blocked[0] == 0:
            continue
        z_end = float(zs[blocked[0] - 1]) if blocked.size else float(zs[-1])
        em.rapid(2 * r, front)
        em.feed(2 * r, z_end, fr)
        em.feed(2 * (r + ap), z_end + ap, fr)
        em.rapid(2 * bar_r + 2 * CLEAR_MM, z_end + ap)
        em.rapid(2 * bar_r + 2 * CLEAR_MM, front)
    reach = np.maximum.accumulate(r_out)
    _along(em, zs, np.minimum(reach + LEAVE_MM, bar_r), fr)
    em.rapid(2 * bar_r + 2 * CLEAR_MM, float(zs[-1]))
    em.rapid(2 * bar_r + 2 * CLEAR_MM, front)

    em.op("FINISH OD", cut["vc_finish"], cutter=OD_INSERT, ap=LEAVE_MM)
    _along(em, zs, reach, ff)
    em.rapid(2 * bar_r + 2 * CLEAR_MM, float(zs[-1]))
    em.rapid(2 * bar_r + 2 * CLEAR_MM, front)

    _groove(em, "GROOVE OD", zs, r_out, False, cut, max_rpm, left)
    for w in ring_work:
        r, z0, z1 = float(w["r"]), float(w["z0"]), float(w["z1"])
        if w["kind"] == "thread":
            pitch = float(w["pitch"])
            depth, passes = float(w.get("depth") or THREAD_DEPTH * pitch), thread_passes(pitch)
            rpm = min(max_rpm, cut["thread_vc"] * 1000.0 / (math.pi * 2 * r))
            lead_in = CLEAR_MM
            em.op(f"THREAD {w['label']}", cut["thread_vc"], rpm, cutter=f"carbide threading insert, 60 degree, {pitch:g} mm pitch",
                  ap=round(depth, 3), kind="threading")
            for k in range(1, passes + 1):
                em.rapid(2 * (r + CLEAR_MM), z0 + lead_in)
                em.rapid(2 * (r - depth * math.sqrt((0.3 if k == 1 else k - 1.0) / (passes - 1.0))), z0 + lead_in)
                em.thread(z1, pitch)
                em.rapid(2 * (r + CLEAR_MM), z1)
            em.rapid(2 * (r + CLEAR_MM), z0 + lead_in)
        else:
            rpm = min(max_rpm, cut["knurl_vc"] * 1000.0 / (math.pi * 2 * r))
            em.op(f"KNURL {w['label']}", cut["knurl_vc"], rpm, cutter="form knurling tool, two wheels", kind="knurling")
            em.rapid(2 * (r + CLEAR_MM), z0)
            em.feed(2 * r, z0, KNURL_INFEED)
            em.feed(2 * r, z1, float(w["feed"]))
            em.rapid(2 * (r + CLEAR_MM), z1)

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
        r0 = tube_r
    else:
        drill = next((d for d in DRILLS if d <= 2 * smallest - 2 * LEAVE_MM), None)
        if drill is None:
            warnings.append(f"a bore of D{2 * smallest:.1f} is under the smallest drill (D{DRILLS[-1]:g}): not generated")
            left.append(f"a bore of D{2 * smallest:.1f} on the turning axis, under the smallest drill (D{DRILLS[-1]:g})")
            return
        rpm = min(max_rpm, cut["drill_vc"] * 1000.0 / (math.pi * drill))
        f_drill = min(0.4, cut["drill_f"] * drill)
        em.op(f"DRILL D{drill:g}", cut["drill_vc"], rpm, cutter=f"carbide drill D{drill:g}", diameter=drill, kind="drill")
        depth = z_bore
        z = 0.0
        em.rapid(0.0, front)
        while z > depth + 1e-6:
            z = max(depth, z - 3.0 * drill)
            em.feed(0.0, z, f_drill)
            em.rapid(0.0, front)
        r0 = drill / 2.0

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
    reach_in = np.minimum.accumulate(bore_r)
    rough_in = np.maximum(reach_in - LEAVE_MM, r0)
    if float(rough_in.max()) > r0 + 1e-6:
        _along(em, b_zs, rough_in, fr)
        em.feed(2 * max(float(rough_in[-1]) - 0.5, r0 * 0.5), z_bore, fr)
        em.rapid(2 * max(float(rough_in[-1]) - 0.5, r0 * 0.5), front)

    em.op("FINISH BORE", cut["vc_finish"] * BORE_VC, cutter=BORING_BAR, ap=LEAVE_MM, kind="boring")
    _along(em, b_zs, reach_in, ff)
    em.feed(2 * max(float(reach_in[-1]) - 0.5, 0.0), z_bore, ff)
    em.rapid(2 * max(float(reach_in[-1]) - 0.5, 0.0), front)
    _groove(em, "GROOVE BORE", b_zs, bore_r, True, cut, max_rpm, left)


_HEAD = re.compile(r"^O\d+ \([^)]*\)", re.MULTILINE)
_TOOL_CALL = re.compile(r"^T(\d+) M06", re.MULTILINE)


def live_tool_work(shape: Any, material: str, max_rpm: float, max_feed_mm_min: float, threads: Optional[Sequence[Thread]],
                   turned: Dict[str, Any], made_elsewhere: Optional[Sequence[Sequence[int]]] = None) -> Optional[Dict[str, Any]]:
    plan = generate(shape, material, max_rpm, max_feed_mm_min, threads, turned=turned, made_elsewhere=made_elsewhere)
    cutting = [p for p in plan["programs"] if any(isinstance(st, Move) and st.kind != "rapid" for st in parse(p["gcode"], "mill").steps)]
    if not cutting and not plan["estimated"] and not plan["not_generated"] and not plan.get("axis_threaded"):
        return None
    for k, p in enumerate(cutting, start=1):
        p["name"] = f"{LIVE_TOOL_TITLE} {k} - {p['name'].split(' - ', 1)[-1]}"
        p["gcode"] = _HEAD.sub(f"O{k + 2:04d} ({p['name']})", p["gcode"], count=1)
    called = {int(m.group(1)) for p in cutting for m in _TOOL_CALL.finditer(p["gcode"])}
    return {**plan, "programs": cutting, "tools": [t for t in plan["tools"] if t["number"] in called]}


def _ring_work(features: Sequence[Dict[str, Any]], zs: np.ndarray, r_out: np.ndarray, split: int, group: str,
               not_generated: List[str]) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    ops: Tuple[List[Dict[str, Any]], List[Dict[str, Any]]] = ([], [])
    dz = float(zs[1] - zs[0]) if len(zs) > 1 else 0.0

    def edge(i: int, up: bool) -> float:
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
            front = (hi - max(lo, split) + 1) >= (min(hi, split - 1) - lo + 1)
            s_near, s_far = (edge(hi, True), edge(lo, False)) if front else (edge(lo, False), edge(hi, True))
            if want and want < abs(s_near - s_far):
                s_far = s_near + math.copysign(want, s_far - s_near)
            taken[lo:hi + 1] = True
            ops[0 if front else 1].append({"kind": kind, "s0": s_near, "s1": s_far, "r": size / 2.0, "pitch": pitch, "label": label,
                                           "feed": knurl_feed(group, pitch)})
    return ops


def generate_turning(shape: Any, material: str = "steel", max_rpm: float = 4000.0, max_feed_mm_min: float = 10000.0,
                     bar: Optional[Tuple[float, float, float]] = None, threads: Optional[Sequence[Thread]] = None,
                     features: Optional[Sequence[Dict[str, Any]]] = None,
                     made_elsewhere: Optional[Sequence[Sequence[int]]] = None,
                     live_rpm: Optional[float] = None) -> Dict[str, Any]:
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

    face_grooves = [_face_grooves(true_out, true_in, rings, range(n - 1, -1, -1))]
    face_grooves.append([[st for st in seen if not _both([st], front)]
                         for seen, front in zip(_face_grooves(true_out, true_in, rings, range(n)), face_grooves[0])])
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
        live = live_tool_work(shape, material, live_rpm or max_rpm, max_feed_mm_min, threads, turned, made_elsewhere)
    except ValueError:
        off_axis = _off_axis_features(shape, axis, centre)
        if off_axis:
            warnings.append(f"{off_axis} holes, slots or flats off the turning axis are not generated: they could not be planned from "
                            "the turned piece")
            not_generated.append(f"{off_axis} holes, slots or flats off the turning axis")
    r_out = np.where(true_out > 0, true_out + 2 * deflection, 0.0)
    r_in = np.where(true_in > 0, np.maximum(true_in - 2 * deflection, 0.0), 0.0)
    for hole in (live or {}).get("axis_tapped", []):
        ends = sorted(float(np.dot(np.asarray(hole[k]) - centre, axis)) for k in ("entry", "far"))
        tapped = (zs >= ends[0] - 1e-6) & (zs <= ends[1] + 1e-6) & (2 * true_in <= hole["diameter"] + SIZE_TOL_MM)
        r_in = np.where(tapped, 0.0, r_in)
    if (live or {}).get("axis_tapped"):
        assumptions.append("a tapped hole on the turning axis is drilled at its tap drill and tapped with the off-axis work: the lathe "
                           "leaves it solid")

    peak = np.nonzero(r_out >= r_out.max() - 1e-3)[0]
    split = int(peak[len(peak) // 2])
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
            front = mid >= bore_from
            bore_threads[0 if front else 1].append({**t, "label": label, "s0": t["s_hi"] if front else t["s_lo"],
                                                    "s1": t["s_lo"] if front else t["s_hi"]})
        elif not any(w["kind"] == "thread" and min(w["s0"], w["s1"]) < t["s_hi"] and max(w["s0"], w["s1"]) > t["s_lo"]
                     for op in ring_work for w in op):
            front = mid >= split
            ring_work[0 if front else 1].append({"kind": "thread", "s0": t["s_hi"] if front else t["s_lo"], "s1": t["s_lo"] if front else t["s_hi"],
                                                 "r": t["crest"], "pitch": t["pitch"], "depth": t["crest"] - t["root"], "label": label,
                                                 "feed": 0.0})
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
        frame = _frame_from(probe.to_model(np.array([0.0, 0.0, face_z])), probe.axes[0], axis * sign)

        def local(s_along: Any) -> Any:
            return (s_along - face_z) * sign
        bore_zs, bore_r = local(zs[bore_idx]), r_in[bore_idx]
        if op_no == 1 and through_op1:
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
                               "after the lathe), planned as a mill plans them, held to the "
                               + (f"live tool spindle's {live_rpm:g} rpm" if live_rpm else f"spindle's {max_rpm:g} rpm: no live tool speed was given"))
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
        return []
    by_edge = TopTools_IndexedDataMapOfShapeListOfShape()
    topexp.MapShapesAndAncestors(shape, TopAbs_EDGE, TopAbs_FACE, by_edge)
    rad = np.linalg.norm(tris[:, :, :2], axis=2)

    def span(k: int) -> Optional[Tuple[float, float, float, float]]:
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
            straight = all(abs((p.X() - a.X()) / du - (p.Y() - a.Y()) / dv) < HELIX_TOL
                           for p in (line.Value(t0 + f * (t1 - t0)) for f in (0.25, 0.5, 0.75)))
            if straight:
                longest, lead = abs(du), 2.0 * math.pi * abs(dv / du)
        if lead > 0.0:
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
        for j in {j for f in flanks for j in beside(f)} - mine:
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
