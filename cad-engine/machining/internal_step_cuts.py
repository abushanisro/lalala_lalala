from __future__ import annotations

import math
from typing import Dict, List, Optional, Sequence, Set, Tuple

from .wall_openings import FACING_DOT, MIN_WIDTH_MM, ON_AXIS_MM, _Faces, _dot, _norm, _outside, _sub

Vec = Tuple[float, float, float]

TWO_PI = 2.0 * math.pi
FULL_TURN_TOL_RAD = 0.05
RADIUS_TOL_MM = 0.05
SEAM_TOL_MM = 0.05
BESIDE_TOL_MM = 1.0
PARALLEL_DOT = 0.999
ACROSS_DOT = 0.05
PROBE_INSIDE_BORE_MM = 0.1
PROBE_PAST_END_MM = 0.15


def _across(axis: Vec) -> Tuple[Vec, Vec]:
    seed = (1.0, 0.0, 0.0) if abs(axis[0]) < 0.9 else (0.0, 1.0, 0.0)
    k = _dot(seed, axis)
    e1 = _sub(seed, tuple(k * x for x in axis))
    size = _norm(e1)
    e1 = tuple(x / size for x in e1)
    e2 = (axis[1] * e1[2] - axis[2] * e1[1], axis[2] * e1[0] - axis[0] * e1[2], axis[0] * e1[1] - axis[1] * e1[0])
    return e1, e2


def _within(angle: float, start: float, sweep: float) -> bool:
    return (angle - start) % TWO_PI <= sweep


def _cover(spans: Sequence[Tuple[float, float, List]], tol: float) -> Tuple[List[Tuple[float, float, List]], List[Tuple[float, float]]]:
    if not spans:
        return [], [(0.0, TWO_PI)]
    cut: Optional[float] = None
    for start, _sweep, _made_of in spans:
        at = start - 2.0 * tol
        if not any(_within(at + tol, s, w + 2.0 * tol) for s, w, _m in spans):
            cut = at
            break
    if cut is None:
        return [(0.0, TWO_PI, [m for _s, _w, made_of in spans for m in made_of])], []
    ordered = sorted((((s - cut) % TWO_PI, w, list(made_of)) for s, w, made_of in spans), key=lambda span: span[0])
    joined: List[List] = [list(ordered[0])]
    for start, sweep, made_of in ordered[1:]:
        last = joined[-1]
        if start <= last[0] + last[1] + tol:
            last[1] = max(last[1], start + sweep - last[0])
            last[2] += made_of
        else:
            joined.append([start, sweep, made_of])
    open_stretches: List[Tuple[float, float]] = []
    for k, arc in enumerate(joined):
        end = arc[0] + arc[1]
        following = joined[k + 1][0] if k + 1 < len(joined) else joined[0][0] + TWO_PI
        if following - end > tol:
            open_stretches.append((cut + end, following - end))
    return [(cut + s, w, made_of) for s, w, made_of in joined], open_stretches


def detect_internal_step_cuts(
    shape,
    main_axis: Sequence[float],
    on_axis: Optional[Sequence[float]],
    raw_cylinders: Sequence[Dict],
    claimed: Set[int],
) -> List[Dict]:
    axis: Vec = tuple(float(x) for x in main_axis)  # type: ignore[assignment]
    origin: Vec = tuple(float(x) for x in on_axis) if on_axis is not None else (0.0, 0.0, 0.0)  # type: ignore[assignment]

    def swept(c: Dict) -> float:
        return c.get("u_range", TWO_PI)

    faces = _Faces(shape)
    e1, e2 = _across(axis)
    cylinder_of: Dict[int, Dict] = {i: c for c in raw_cylinders for i in c.get("face_indices", [])}

    def polar(point: Sequence[float]) -> Tuple[float, float, float]:
        v = _sub(point, origin)
        along = _dot(v, axis)
        radial = _sub(v, tuple(along * x for x in axis))
        return math.atan2(_dot(radial, e2), _dot(radial, e1)), _norm(radial), along

    def point_at(angle: float, radius: float, along: float) -> Vec:
        c, s = math.cos(angle), math.sin(angle)
        return tuple(origin[k] + along * axis[k] + radius * (c * e1[k] + s * e2[k]) for k in range(3))  # type: ignore[return-value]

    extents: Dict[int, Tuple[float, float]] = {}

    def extent(c: Dict) -> Tuple[float, float]:
        i = c["face_indices"][0]
        if i not in extents:
            from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore

            surface = BRepAdaptor_Surface(faces.face(i))
            u = surface.FirstUParameter()
            ends = [polar((p.X(), p.Y(), p.Z()))[2] for p in (surface.Value(u, surface.FirstVParameter()), surface.Value(u, surface.LastVParameter()))]
            extents[i] = (min(ends), max(ends))
        return extents[i]

    def stretch(c: Dict) -> Tuple[float, float]:
        lo, hi = extent(c)
        return round(lo, 2), round(hi, 2)

    def partial(group: Sequence[Dict]) -> List[Dict]:
        totals: Dict[Tuple[float, float, float], float] = {}
        for c in group:
            key = (round(c["radius"], 2), *stretch(c))
            totals[key] = totals.get(key, 0.0) + swept(c)
        return [c for c in group if totals[(round(c["radius"], 2), *stretch(c))] < TWO_PI - FULL_TURN_TOL_RAD]

    on_line = [c for c in raw_cylinders if c.get("dist_from_axis", 1.0) <= ON_AXIS_MM and c.get("face_indices")]
    facing_in = [c for c in on_line if c["kind"] in ("through_hole", "blind_hole")]
    facing_out = [c for c in on_line if c["kind"] == "external_diameter"]

    steps: Dict[Tuple[float, float], Dict[str, List[Dict]]] = {}
    for side, group in (("in", partial(facing_in)), ("out", partial(facing_out))):
        for c in group:
            steps.setdefault(stretch(c), {"in": [], "out": []})[side].append(c)
    if not steps:
        return []

    def bore_round(lo: float, hi: float, at_least: float) -> Optional[float]:
        totals: Dict[Tuple[float, float, float], float] = {}
        for c in facing_in:
            a0, a1 = extent(c)
            covers = a0 <= lo + RADIUS_TOL_MM and a1 >= hi - RADIUS_TOL_MM
            adjoins = abs(a1 - lo) <= RADIUS_TOL_MM or abs(a0 - hi) <= RADIUS_TOL_MM
            if c["radius"] >= at_least - RADIUS_TOL_MM and (covers or adjoins):
                key = (round(c["radius"], 2), round(a0, 2), round(a1, 2))
                totals[key] = totals.get(key, 0.0) + swept(c)
        whole = [radius for (radius, _a0, _a1), total in totals.items() if total >= TWO_PI - FULL_TURN_TOL_RAD]
        return min(whole) if whole else None

    arcs: Dict[int, Tuple[float, float]] = {}

    def arc(c: Dict) -> Tuple[float, float]:
        i = c["face_indices"][0]
        if i not in arcs:
            from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore

            surface = BRepAdaptor_Surface(faces.face(i))
            u0, u1 = surface.FirstUParameter(), surface.LastUParameter()
            v = (surface.FirstVParameter() + surface.LastVParameter()) / 2.0
            first, part_way = (polar((p.X(), p.Y(), p.Z()))[0] for p in (surface.Value(u0, v), surface.Value(u0 + (u1 - u0) / 4.0, v)))
            sweep = u1 - u0
            arcs[i] = (first, sweep) if (part_way - first) % TWO_PI < math.pi else (first - sweep, sweep)
        return arcs[i]

    def spans(cylinders: Sequence[Dict]) -> List[Tuple[float, float, List]]:
        return [(*arc(c), [c]) for c in cylinders]

    def arcs_of(cylinders: Sequence[Dict], seam: float):
        by_radius: Dict[float, List[Dict]] = {}
        for c in cylinders:
            by_radius.setdefault(round(c["radius"], 2), []).append(c)
        out = []
        for radius, group in sorted(by_radius.items()):
            joined, _open = _cover(spans(group), seam)
            out.extend((radius, start, sweep, made_of) for start, sweep, made_of in joined)
        return out

    cuts: List[Dict] = []
    used: Set[int] = set(claimed)
    for (lo, hi), step in sorted(steps.items()):
        depth = hi - lo
        inside, outside = step["in"], step["out"]
        if depth <= 0 or not (inside or outside):
            continue
        bore = bore_round(lo, hi, max(c["radius"] for c in (inside or outside)))
        if bore is None:
            continue
        wall = [c for c in inside if c["radius"] >= bore - RADIUS_TOL_MM]
        lugs = [c for c in inside if c["radius"] < bore - RADIUS_TOL_MM]
        outside = [c for c in outside if c["radius"] < bore - RADIUS_TOL_MM]
        if not lugs and not outside:
            continue
        step_faces = {i for c in lugs + outside for i in c["face_indices"]}
        along = sum(polar(faces.measure(i)["centroid"])[2] for i in step_faces) / len(step_faces)
        seam = SEAM_TOL_MM / bore
        found: List[Dict] = []

        slit_walls: Set[int] = set()
        for radius, start, sweep, made_of in arcs_of(outside, seam):
            middle_angle = start + sweep / 2.0
            facing = [c for c in lugs if c["radius"] > radius + RADIUS_TOL_MM
                      and (_within(arc(c)[0] + arc(c)[1] / 2.0, start, sweep) or _within(middle_angle, *arc(c)))]
            far = min((c["radius"] for c in facing), default=bore)
            width, middle = far - radius, (far + radius) / 2.0
            if width < MIN_WIDTH_MM or not _outside(shape, point_at(middle_angle, middle, along)):
                continue
            reach = 2.0 * width / middle
            rounds: List[Dict] = []
            for c in raw_cylinders:
                if (c.get("dist_from_axis", 0.0) <= ON_AXIS_MM or c["kind"] not in ("through_hole", "blind_hole")
                        or c.get("axis") is None or abs(_dot(c["axis"], axis)) < PARALLEL_DOT
                        or abs(2.0 * c["radius"] - width) > max(RADIUS_TOL_MM, 0.1 * width)
                        or abs(c["dist_from_axis"] - middle) > max(RADIUS_TOL_MM, 0.1 * width)
                        or set(c["face_indices"]) & used):
                    continue
                angle, _r, place = polar(faces.measure(c["face_indices"][0])["centroid"])
                if abs(place - along) <= depth / 2.0 + RADIUS_TOL_MM and _within(angle, start - reach, sweep + 2.0 * reach):
                    rounds.append(c)
            past = (width / 2.0 + PROBE_PAST_END_MM) / middle
            closed = [not _outside(shape, point_at(angle, middle, along)) for angle in (start - past, start + sweep + past)]
            rounded = [any(_within(polar(c["centroid"])[0], end - reach, 2.0 * reach) for c in rounds) for end in (start, start + sweep)]
            own = [c for c in made_of] + rounds + [c for c in facing if c["radius"] <= far + RADIUS_TOL_MM]
            cylinder_faces = sorted({i for c in own for i in c["face_indices"]})
            slit_walls.update(cylinder_faces)
            found.append({
                "kind": "slit", "start": start, "sweep": sweep, "radius": middle, "between": (radius, far),
                "faces": set(cylinder_faces), "cylinder_faces": set(cylinder_faces),
                "params": {
                    "length_mm": sweep * middle + sum(width / 2.0 for end in rounded if end),
                    "width_mm": width, "depth_mm": depth, "through_wall": True, "opening": "closed" if all(closed) else "open",
                    "open_to_bore": False,
                },
            })

        lugs = [c for c in lugs if not set(c["face_indices"]) & slit_walls]
        inner = min((c["radius"] for c in lugs), default=None)
        if inner is not None:
            everything = lugs + [c for c in outside] + [c for c in step["in"] if set(c["face_indices"]) & slit_walls]
            _arcs, stretches = _cover(spans(everything), seam)
            width = bore - inner
            for start, sweep in stretches:
                middle_angle = start + sweep / 2.0
                if sweep * inner < MIN_WIDTH_MM or width < MIN_WIDTH_MM:
                    continue
                if not (_outside(shape, point_at(middle_angle, (bore + inner) / 2.0, along))
                        and _outside(shape, point_at(middle_angle, bore - min(PROBE_INSIDE_BORE_MM, width / 4.0), along))):
                    continue
                behind = {i for c in wall for i in c["face_indices"]
                          if _within(arc(c)[0] + arc(c)[1] / 2.0, start, sweep) and i not in used}
                found.append({
                    "kind": "gap", "start": start, "sweep": sweep, "radius": (bore + inner) / 2.0, "between": (inner, bore),
                    "faces": set(behind), "cylinder_faces": set(behind),
                    "params": {"length_mm": sweep * inner, "width_mm": width, "depth_mm": depth, "through_wall": True, "opening": "open",
                               "open_to_bore": True},
                })

            for radius, start, sweep, made_of in arcs_of([c for c in lugs if c["radius"] > inner + RADIUS_TOL_MM], seam):
                own_faces = {i for c in made_of for i in c["face_indices"]}
                found.append({
                    "kind": "cut_back", "start": start, "sweep": sweep, "radius": (radius + inner) / 2.0, "between": (inner, radius),
                    "faces": set(own_faces), "cylinder_faces": set(own_faces),
                    "params": {"length_mm": sweep * radius, "width_mm": radius - inner, "depth_mm": depth, "through_wall": True, "opening": "open",
                               "open_to_bore": True},
                })
        if not found:
            continue

        low = (inner if inner is not None else min(c["radius"] for c in outside)) - RADIUS_TOL_MM
        widest = max(cut["params"]["width_mm"] for cut in found)
        taken = set(used) | {i for cut in found for i in cut["faces"]}

        def beside(i: int) -> Optional[Tuple[float, float]]:
            if i in taken or i in step_faces:
                return None
            c = cylinder_of.get(i)
            m = faces.measure(i)
            if c is not None:
                if (c.get("dist_from_axis", 0.0) <= ON_AXIS_MM or c.get("axis") is None or abs(_dot(c["axis"], axis)) < PARALLEL_DOT
                        or c["radius"] > widest or swept(c) > math.pi + FULL_TURN_TOL_RAD):
                    return None
            elif m["normal"] is None or abs(_dot(m["normal"], axis)) > ACROSS_DOT:
                return None
            angle, radius, place = polar(m["centroid"])
            if abs(place - along) > depth / 2.0 + RADIUS_TOL_MM or not (low <= radius <= bore + RADIUS_TOL_MM):
                return None
            return angle, radius

        frontier = sorted(step_faces | {i for cut in found for i in cut["faces"]})
        seen = set(frontier)
        in_turn = sorted(found, key=lambda cut: ("gap", "cut_back", "slit").index(cut["kind"]))
        while frontier:
            for n in faces.topology.neighbours(frontier.pop()):
                if n in seen:
                    continue
                seen.add(n)
                where = beside(n)
                if where is None:
                    continue
                frontier.append(n)
                angle, distance = where
                for cut in in_turn:
                    reach = BESIDE_TOL_MM / cut["radius"]
                    nearest, farthest = cut["between"]
                    if (nearest - RADIUS_TOL_MM <= distance <= farthest + RADIUS_TOL_MM
                            and _within(angle, cut["start"] - reach, cut["sweep"] + 2.0 * reach)):
                        cut["faces"].add(n)
                        if n in cylinder_of:
                            cut["cylinder_faces"].add(n)
                        taken.add(n)
                        break

        for cut in found:
            if cut["kind"] != "gap":
                continue
            flats = [m for m in (faces.measure(i) for i in sorted(cut["faces"])) if m["normal"] is not None]
            apart = [_dot(_sub(b["centroid"], a["centroid"]), a["normal"]) for a in flats for b in flats
                     if _dot(a["normal"], b["normal"]) < FACING_DOT]
            apart = [d for d in apart if d >= MIN_WIDTH_MM]
            if apart:
                cut["params"]["length_mm"] = min(apart)

        for cut in found:
            centre = point_at(cut["start"] + cut["sweep"] / 2.0, cut["radius"], along)
            params = {k: (round(v, 3) if isinstance(v, float) else v) for k, v in cut["params"].items()}
            params["centroid"] = [round(x, 3) for x in centre]
            cuts.append({"face_indices": sorted(cut["faces"]), "cylinder_faces": sorted(cut["cylinder_faces"]), "params": params})
            used.update(cut["faces"])
    cuts.sort(key=lambda cut: (cut["face_indices"][0] if cut["face_indices"] else -1, cut["params"]["centroid"]))
    return cuts
