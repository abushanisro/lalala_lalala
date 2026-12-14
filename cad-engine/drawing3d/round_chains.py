"""Strokes of a view that lie on one circle, read as that circle.

A drawing program often writes a circle of a hatched or broken view as a run of short strokes: chords a few points long
and arcs whose own radius, fitted to so short a piece, is far from the circle's. Built stroke by stroke, a bore becomes
a polygon of flats and none of it is at its printed diameter. Here each run of connected strokes that lies on one circle
(within the sheet's own precision) becomes one arc of that circle; the runs of one circle share its centre and radius,
circles drawn about one centre share that centre, and the circle takes the diameter or radius a leader prints on any of
its strokes.

Nothing is invented: a run is merged only when every point of it lies on the fitted circle to FIT_PT, a chord's sagitta
on it is below SAG_PT, and it is at least MIN_PIECES strokes long. Everything else is passed on as it was read.
"""
from __future__ import annotations

import math
from typing import Any, Optional

import numpy as np

# Every point of a merged run lies this close to its circle (sheet points; the reader writes coordinates to 0.1 pt).
FIT_PT = 0.15
# A chord is a stroke of the circle only while it stays this close to it at its middle: a drawing program cuts a circle
# into chords far finer than this, and a straight line that happens to leave a curve tangentially is coarser.
SAG_PT = 0.1
# Fewer strokes than this are what they are drawn as (an arc and its two tangents are not a circle).
MIN_PIECES = 3
# A run says where its circle's centre is only when it turns through at least this much (degrees): a shorter one, its
# points drawn to a tenth of a point, fits circles of many radii.
MIN_SWEEP_DEG = 30.0
# A stroke lies on a circle found in the view when its points are this close to it (sheet points).
ON_PT = 0.25
# Two merged runs are one circle when their centres and radii agree to this (sheet points); circles are concentric
# when their centres do.
SAME_PT = 0.6
# A printed size is the circle's when it agrees with the drawn one to this share, or to DRAWN_PT on the sheet.
MATCH_SHARE = 0.02
DRAWN_PT = 0.3


def _fit(points: list[tuple[float, float]]) -> Optional[tuple[float, float, float, float]]:
    """The least-squares circle through the points: (cx, cy, r, the farthest any point lies from it)."""
    if len(points) < 3:
        return None
    p = np.asarray(points, dtype=float)
    mean = p.mean(axis=0)
    q = p - mean
    a = np.column_stack((2 * q[:, 0], 2 * q[:, 1], np.ones(len(q))))
    b = (q ** 2).sum(axis=1)
    try:
        (cx, cy, c), _, rank, _ = np.linalg.lstsq(a, b, rcond=None)
    except np.linalg.LinAlgError:
        return None
    if rank < 3 or c + cx * cx + cy * cy <= 0:
        return None
    r = math.sqrt(c + cx * cx + cy * cy)
    off = float(np.abs(np.hypot(q[:, 0] - cx, q[:, 1] - cy) - r).max())
    return cx + mean[0], cy + mean[1], r, off


def _middle(s: dict[str, Any]) -> Optional[tuple[float, float]]:
    """A point of an arc between its ends, on the arc as it was read."""
    if s["kind"] != "arc":
        return None
    ang = math.radians((s["a0"] + s["a1"]) / 2)
    return s["cx"] + s["r"] * math.cos(ang), s["cy"] + s["r"] * math.sin(ang)


def _points(pieces: list[tuple[dict[str, Any], tuple[float, float], tuple[float, float]]]) -> list[tuple[float, float]]:
    out = [pieces[0][1]]
    for s, _, end in pieces:
        mid = _middle(s)
        if mid is not None:
            out.append(mid)
        out.append(end)
    return out


def _fits(pieces, limit_r: float) -> Optional[tuple[float, float, float]]:
    points = _points(pieces)
    if len(pieces) < MIN_PIECES or len(points) < 4:
        return None
    fit = _fit(points)
    if fit is None or fit[3] > FIT_PT or fit[2] > limit_r:
        return None
    cx, cy, r, _ = fit
    for s, a, b in pieces:
        if s["kind"] == "line" and math.dist(a, b) ** 2 / (8 * r) > SAG_PT:
            return None
    return cx, cy, r


def merge_round_chains(segments: list[dict[str, Any]], sheet: dict[str, Any], tokens: dict[str, dict[str, Any]],
                       mm_per_pt: float, notes: Optional[list[str]] = None) -> list[dict[str, Any]]:
    """The view's strokes with each run that lies on one circle merged into one arc (`round`: True, `members`: the ids
    of the strokes it replaces, `printed`: the radius a leader prints on one of them, with its token)."""
    from drawing3d.build import _Outline, _split_at_tees, _whole_circle

    pieces = [s for s in _split_at_tees(segments) if s["kind"] in ("line", "arc") and not _whole_circle(s)]
    rest = [s for s in segments if s["kind"] not in ("line", "arc") or _whole_circle(s)]
    if len(pieces) < MIN_PIECES:
        return segments
    nodes = _Outline()
    ends = [(nodes.corner(s["x0"], s["y0"]), nodes.corner(s["x1"], s["y1"])) for s in pieces]
    at: dict[int, list[int]] = {}
    for i, (a, b) in enumerate(ends):
        at.setdefault(a, []).append(i)
        at.setdefault(b, []).append(i)
    xs = [x for s in pieces for x in (s["x0"], s["x1"])]
    ys = [y for s in pieces for y in (s["y0"], s["y1"])]
    limit_r = 10 * max(max(xs) - min(xs), max(ys) - min(ys), 1.0)

    # Paths: strokes in order through corners where exactly two of them meet.
    seen: set[int] = set()
    paths: list[tuple[list[tuple[int, int]], bool]] = []      # (stroke, the corner it is entered at), and whether it closes
    loops: list[dict[str, Any]] = []                          # strokes shorter than the joining distance

    def walk(i: int, entered: int) -> list[tuple[int, int]]:
        out = []
        while True:
            a, b = ends[i]
            leave = b if entered == a else a
            out.append((i, entered))
            seen.add(i)
            nxt = [j for j in at[leave] if j != i]
            if len(at[leave]) != 2 or len(nxt) != 1 or nxt[0] in seen:
                return out
            i, entered = nxt[0], leave

    for i in range(len(pieces)):
        if i in seen:
            continue
        if ends[i][0] == ends[i][1]:
            seen.add(i)
            loops.append(pieces[i])
            continue
        forward = walk(i, ends[i][0])
        last_i, last_in = forward[-1]
        last_out = ends[last_i][1] if last_in == ends[last_i][0] else ends[last_i][0]
        closed = last_out == ends[i][0] and len(at[last_out]) == 2
        if closed:
            paths.append((forward, True))
            continue
        back = [j for j in at[ends[i][0]] if j != i]
        if len(at[ends[i][0]]) == 2 and len(back) == 1 and back[0] not in seen:
            before = walk(back[0], ends[i][0])
            # Walked away from the start: reversed, each stroke is entered at the corner it was left at.
            forward = [(j, ends[j][1] if e == ends[j][0] else ends[j][0]) for j, e in reversed(before)] + forward
        paths.append((forward, False))

    def oriented(path: list[tuple[int, int]]):
        out = []
        for j, entered in path:
            a, b = ends[j]
            start, end = (a, b) if entered == a else (b, a)
            out.append((pieces[j], nodes.corners[start], nodes.corners[end]))
        return out

    # 1. The circles of the view: found on the runs long enough to say where their centre is. A short run (a few
    # strokes between two lines that end on the circle) fits many circles; it is read in step 2, against these.
    found: list[dict[str, Any]] = []
    runs = [(oriented(path), closed) for path, closed in paths]
    for k, (run, closed) in enumerate(runs):
        if closed:
            whole = _fits(run, limit_r)
            if whole is not None:
                found.append({"cx": whole[0], "cy": whole[1], "r": whole[2], "points": _points(run)})
                continue
            # A closed path is started at its sharpest corner, so that no run is cut in two by where the walk began.
            def turn(i: int) -> float:
                (_, a0, a1), (_, b0, b1) = run[i - 1], run[i]
                d0, d1 = (a1[0] - a0[0], a1[1] - a0[1]), (b1[0] - b0[0], b1[1] - b0[1])
                return abs(math.atan2(d0[0] * d1[1] - d0[1] * d1[0], d0[0] * d1[0] + d0[1] * d1[1]))
            i = max(range(len(run)), key=turn)
            run = run[i:] + run[:i]
            runs[k] = (run, closed)
        i = 0
        while i < len(run):
            j = i + MIN_PIECES
            fit = _fits(run[i:j], limit_r) if j <= len(run) else None
            if fit is None:
                i += 1
                continue
            while j < len(run):
                more = _fits(run[i:j + 1], limit_r)
                if more is None:
                    break
                fit, j = more, j + 1
            arc = _arc(run[i:j], fit)
            if arc["a1"] - arc["a0"] >= MIN_SWEEP_DEG:
                found.append({"cx": fit[0], "cy": fit[1], "r": fit[2], "points": arc["points"]})
            i = j
    if not found:
        return segments
    _share_circles(found)
    circles = sorted({(c["cx"], c["cy"], c["r"]) for c in found}, key=lambda c: -c[2])

    # 2. Every stroke that lies on one of those circles is a stroke of it; strokes in a row on one circle are one arc.
    def circle_of(piece) -> Optional[tuple[float, float, float]]:
        s, a, b = piece
        best = None
        for cx, cy, r in circles:
            off = max(abs(math.hypot(x - cx, y - cy) - r) for x, y in _points([piece]))
            if off > ON_PT or (s["kind"] == "line" and math.dist(a, b) ** 2 / (8 * r) > SAG_PT):
                continue
            if s["kind"] == "arc" and math.hypot(s["cx"] - cx, s["cy"] - cy) > max(0.5 * r, 2.0) and abs(s["a1"] - s["a0"]) > 30.0:
                continue        # an arc drawn well round another centre only crosses the circle
            if best is None or off < best[0]:
                best = (off, (cx, cy, r))
        return best[1] if best else None

    merged: list[dict[str, Any]] = []
    kept: list[dict[str, Any]] = []
    for run, closed in runs:
        labels = [circle_of(piece) for piece in run]
        if closed and labels[0] is not None and all(lab == labels[0] for lab in labels):
            cx, cy, r = labels[0]
            merged.append({"id": run[0][0]["id"], "kind": "circle", "style": run[0][0].get("style"), "view": run[0][0].get("view"),
                           "cx": cx, "cy": cy, "r": r, "round": True, "members": [s["id"] for s, _, _ in run]})
            continue
        if closed and labels[0] is not None and labels[-1] == labels[0]:
            # Started in the middle of an arc: turned on to where that arc begins.
            i = next(i for i, lab in enumerate(labels) if lab != labels[0])
            run, labels = run[i:] + run[:i], labels[i:] + labels[:i]
        i = 0
        while i < len(run):
            if labels[i] is None:
                kept.append(run[i][0])
                i += 1
                continue
            j = i
            while j < len(run) and labels[j] == labels[i]:
                j += 1
            merged.append(_arc(run[i:j], labels[i]))
            i = j

    if not merged:
        return segments
    _print_sizes(merged, sheet, tokens, mm_per_pt)
    if notes is not None:
        seen_circles: set[tuple[float, float, float]] = set()
        for m in merged:
            key = (round(m["cx"], 3), round(m["cy"], 3), round(m["r"], 3))
            if key in seen_circles:
                continue
            seen_circles.add(key)
            strokes = sum(len(o["members"]) for o in merged if (round(o["cx"], 3), round(o["cy"], 3), round(o["r"], 3)) == key)
            size = f"R{m['printed'][0]:g} printed ({m['printed'][1]})" if m.get("printed") else \
                f"R{m['r'] * mm_per_pt:.3f} measured on the drawing: no size is printed on it"
            notes.append(f"{strokes} strokes of the view lie on one circle: built as that circle, {size}")
    for m in merged:
        m.pop("points", None)
    return kept + loops + merged + rest


def _arc(part, fit: tuple[float, float, float]) -> dict[str, Any]:
    cx, cy, r = fit
    points = _points(part)
    # The sheet writes an arc from a0 up to a1: the run is turned to run that way.
    angles = [math.degrees(math.atan2(y - cy, x - cx)) for x, y in points]
    sweep = 0.0
    for a, b in zip(angles, angles[1:]):
        sweep += (b - a + 180.0) % 360.0 - 180.0
    first, last = points[0], points[-1]
    a0 = angles[0]
    if sweep < 0:
        first, last, a0, sweep = last, first, angles[-1], -sweep
    s = part[0][0]
    return {"id": s["id"], "kind": "arc", "style": s.get("style"), "view": s.get("view"), "x0": first[0], "y0": first[1],
            "x1": last[0], "y1": last[1], "cx": cx, "cy": cy, "r": r, "a0": a0, "a1": a0 + sweep, "round": True,
            "members": [p["id"] for p, _, _ in part], "points": points}


def _share_circles(merged: list[dict[str, Any]]) -> None:
    """Runs of one circle take its one centre and radius (fitted to all their points); circles about one centre share it."""
    groups: list[list[dict[str, Any]]] = []
    for m in sorted(merged, key=lambda m: -len(m["points"])):
        for g in groups:
            if math.hypot(g[0]["cx"] - m["cx"], g[0]["cy"] - m["cy"]) <= SAME_PT and abs(g[0]["r"] - m["r"]) <= SAME_PT:
                g.append(m)
                break
        else:
            groups.append([m])
    for g in groups:
        if len(g) > 1:
            fit = _fit([p for m in g for p in m["points"]])
            if fit is not None and fit[3] <= 2 * FIT_PT:
                for m in g:
                    m["cx"], m["cy"], m["r"] = fit[0], fit[1], fit[2]
    # Concentric circles: one centre, the mean of theirs weighted by how many points each was fitted to.
    centres: list[list[list[dict[str, Any]]]] = []
    for g in sorted(groups, key=lambda g: -sum(len(m["points"]) for m in g)):
        for c in centres:
            if math.hypot(c[0][0]["cx"] - g[0]["cx"], c[0][0]["cy"] - g[0]["cy"]) <= SAME_PT:
                c.append(g)
                break
        else:
            centres.append([g])
    for c in centres:
        if len(c) < 2:
            continue
        weights = [sum(len(m["points"]) for m in g) for g in c]
        cx = sum(w * g[0]["cx"] for w, g in zip(weights, c)) / sum(weights)
        cy = sum(w * g[0]["cy"] for w, g in zip(weights, c)) / sum(weights)
        for g in c:
            # The radius about the shared centre: the mean distance of the circle's own points from it.
            pts = [p for m in g for p in m["points"]]
            r = sum(math.hypot(x - cx, y - cy) for x, y in pts) / len(pts)
            for m in g:
                m["cx"], m["cy"], m["r"] = cx, cy, r


def printed_radius(token: Optional[dict[str, Any]], drawn_r_mm: float, mm_per_pt: float) -> Optional[float]:
    """The radius a size token prints for a circle drawn at this radius: a radius, a diameter, or a bare number that is
    one of the two (the Ø of a diameter is often drawn, not written). None when it is neither."""
    if not token or token.get("value") is None or token.get("reference") or token.get("inTable"):
        return None
    value = token["value"]

    def agrees(v: float) -> bool:
        return abs(v - drawn_r_mm) <= max(MATCH_SHARE * drawn_r_mm, DRAWN_PT * mm_per_pt)

    if token.get("kind") == "radius":
        return value if agrees(value) else None
    if token.get("kind") == "diameter":
        return value / 2 if agrees(value / 2) else None
    if token.get("kind") == "linear":
        return value / 2 if agrees(value / 2) else value if agrees(value) else None
    return None


def _print_sizes(merged: list[dict[str, Any]], sheet: dict[str, Any], tokens: dict[str, dict[str, Any]], mm_per_pt: float) -> None:
    member = {i: m for m in merged for i in m["members"]}
    for leader in sheet.get("leaders", []):
        m = member.get(leader.get("target"))
        if m is None:
            continue
        token = tokens.get(leader["token"])
        r = printed_radius(token, m["r"] * mm_per_pt, mm_per_pt)
        if r is None:
            continue
        for other in merged:
            # Every run of that circle; and, for a size printed with a count (4X R4), every circle drawn at that size.
            same = abs(other["cx"] - m["cx"]) <= 1e-9 and abs(other["cy"] - m["cy"]) <= 1e-9 and abs(other["r"] - m["r"]) <= 1e-9
            counted = (token.get("count") or 1) > 1 and not other.get("printed") \
                and printed_radius(token, other["r"] * mm_per_pt, mm_per_pt) == r
            if same or counted:
                other["printed"] = [r, leader["token"]]
