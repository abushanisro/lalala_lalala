"""
The time a machine takes over a program's moves, as its control plans them.

A CAM system's own estimate is the programmed length over the programmed feed. A control cannot do that: it starts and stops at a
finite acceleration and jerk, slows at every corner, cannot hold the feed round a small arc, and executes a limited number of blocks a
second. The model here is the one CNC controls and the literature use (Ward, Sencer et al. 2021, "Accurate prediction of machining feedrate
and cycle times considering interpolator dynamics"; the junction-deviation look-ahead of grbl, also reproduced by pyGCodeDecode):

  feed moves     planned as one chain between rapids and stops, with look-ahead: a backward and a forward pass so the speed at each
                 junction is reachable from both sides at the machine's acceleration;
  corners        the speed through a junction is the junction-deviation limit v^2 = a * d * sin(t/2) / (1 - sin(t/2)), t the angle
                 between the two directions, d the junction deviation;
  arcs           no faster than the centripetal limit v^2 = a * r;
  each move      a trapezoidal speed profile, with the extra time a jerk limit adds to each acceleration and deceleration;
  rapids         each axis at its own rapid rate, as a Fanuc control moves G0 (not interpolated): the move takes the slowest axis's time;
  blocks         no move faster than one block period (1 / block rate).

Everything is per machine (MachineLimits): a value the machine data does not state is the caller's to give, and is said in the result.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import List, Optional, Sequence, Tuple

from cam.gcode import Move


@dataclass(frozen=True)
class MachineLimits:
    """The machine's dynamics. Speeds in mm/min as machine data states them; acceleration mm/s^2, jerk mm/s^3."""
    rapid_mm_min: float
    max_feed_mm_min: float
    accel_mm_s2: float
    jerk_mm_s3: Optional[float]
    junction_deviation_mm: float
    tool_change_s: float
    block_rate_per_s: Optional[float]
    spindle_start_s: float = 0.0
    rapid_per_axis_mm_min: Optional[Tuple[float, float, float]] = None
    # The table's turn to another work plane (a 3+2 program's index, gcode.py): the machine's index time. 0: not timed.
    index_s: float = 0.0
    # How far the spindle travels in Z between the part and where it changes its tool (gcode.py: a G28, a G53, the M6 itself).
    # 0: that travel is not timed.
    change_travel_mm: float = 0.0
    # A wire EDM threading its wire through the part (gcode.py: M60), seconds. 0: not timed.
    thread_s: float = 0.0


@dataclass
class Timed:
    """A move's time on the machine, with the length over the programmed feed (the CAM system's own estimate) beside it."""
    seconds: float
    nominal_seconds: float


def _phase_extra(dv: float, a: float, j: Optional[float], v_avg: float, v_peak: float) -> float:
    """
    What a jerk limit adds to one acceleration (or deceleration) phase of dv beyond the trapezoid's dv / a. With jerk the phase
    takes dv / a + a / j (a reached) or 2 sqrt(dv / j) (a not reached); the distance it covers grows with it, which a cruise at the
    peak speed gives back: the net extra is the phase's extra time less that distance at the peak speed.
    """
    if not j or j <= 0 or dv <= 0:
        return 0.0
    trap = dv / a
    jerked = dv / a + a / j if dv >= a * a / j else 2.0 * math.sqrt(dv / j)
    extra = jerked - trap
    if v_peak <= 0:
        return extra
    return max(0.0, extra * (1.0 - v_avg / v_peak))


def trapezoid_time(length: float, v0: float, v1: float, vmax: float, a: float, j: Optional[float] = None) -> float:
    """Seconds to cover `length` mm starting at v0 and ending at v1 (mm/s), no faster than vmax, at acceleration a (and jerk j)."""
    if length <= 0:
        return 0.0
    vmax = max(vmax, 1e-9)
    v0, v1 = min(v0, vmax), min(v1, vmax)
    d_acc = (vmax * vmax - v0 * v0) / (2 * a)
    d_dec = (vmax * vmax - v1 * v1) / (2 * a)
    if d_acc + d_dec <= length:
        peak = vmax
        t = (vmax - v0) / a + (vmax - v1) / a + (length - d_acc - d_dec) / vmax
    else:
        peak = math.sqrt(max((2 * a * length + v0 * v0 + v1 * v1) / 2, 0.0))
        t = (peak - v0) / a + (peak - v1) / a
    t += _phase_extra(peak - v0, a, j, (peak + v0) / 2, peak) + _phase_extra(peak - v1, a, j, (peak + v1) / 2, peak)
    return t


def junction_speed(d_in: Sequence[float], d_out: Sequence[float], a: float, deviation: float) -> float:
    """The fastest speed (mm/s) through the junction of two moves, by the junction-deviation rule."""
    cos_t = -(d_in[0] * d_out[0] + d_in[1] * d_out[1] + d_in[2] * d_out[2])
    if cos_t > 0.999999:
        return 0.0                    # a full reversal stops
    if cos_t < -0.999999:
        return math.inf               # straight on
    sin_half = math.sqrt(max(0.5 * (1.0 - cos_t), 0.0))
    if deviation <= 0:
        return 0.0
    return math.sqrt(a * deviation * sin_half / (1.0 - sin_half))


def time_feed_chain(moves: List[Move], m: MachineLimits) -> List[Timed]:
    """A chain of feed moves (no rapid or stop between them), planned with look-ahead: each move's time on the machine."""
    a = m.accel_mm_s2
    n = len(moves)
    vmax: List[float] = []
    for mv in moves:
        v = min(mv.feed or 0.0, m.max_feed_mm_min) / 60.0
        if mv.kind == "arc" and mv.radius:
            v = min(v, math.sqrt(a * mv.radius))
        vmax.append(max(v, 1e-6))
    # Junction limits: 0 at the chain's two ends.
    junction = [0.0] * (n + 1)
    for i in range(1, n):
        junction[i] = min(vmax[i - 1], vmax[i], junction_speed(moves[i - 1].dir_out, moves[i].dir_in, a, m.junction_deviation_mm))
    # Backward then forward pass: a speed reachable within each move's length at acceleration a.
    for i in range(n - 1, -1, -1):
        junction[i] = min(junction[i], math.sqrt(junction[i + 1] ** 2 + 2 * a * moves[i].length))
    for i in range(n):
        junction[i + 1] = min(junction[i + 1], math.sqrt(junction[i] ** 2 + 2 * a * moves[i].length))
    out: List[Timed] = []
    floor = 1.0 / m.block_rate_per_s if m.block_rate_per_s else 0.0
    for i, mv in enumerate(moves):
        t = trapezoid_time(mv.length, junction[i], junction[i + 1], vmax[i], a, m.jerk_mm_s3)
        # The CAM system's own estimate: the length at the programmed feed (the machine's feed limit applied).
        nominal = mv.length / (min(mv.feed, m.max_feed_mm_min) / 60.0) if mv.feed else 0.0
        out.append(Timed(max(t, floor), nominal))
    return out


def time_to_change_position(m: MachineLimits) -> float:
    """One way between the part and the tool-change position: the Z axis at its rapid rate, from rest to rest. 0 when the machine
    states no such travel."""
    if m.change_travel_mm <= 0:
        return 0.0
    rate = (m.rapid_per_axis_mm_min or (m.rapid_mm_min, m.rapid_mm_min, m.rapid_mm_min))[2]
    return trapezoid_time(m.change_travel_mm, 0.0, 0.0, rate / 60.0, m.accel_mm_s2, m.jerk_mm_s3)


def time_rapid(mv: Move, m: MachineLimits) -> Timed:
    """A rapid: every axis at its own rapid rate from rest to rest (not interpolated); the move takes its slowest axis's time."""
    rates = m.rapid_per_axis_mm_min or (m.rapid_mm_min, m.rapid_mm_min, m.rapid_mm_min)
    t = 0.0
    nominal = 0.0
    for axis in range(3):
        d = abs(mv.end[axis] - mv.start[axis])
        if d <= 0:
            continue
        v = rates[axis] / 60.0
        t = max(t, trapezoid_time(d, 0.0, 0.0, v, m.accel_mm_s2, m.jerk_mm_s3))
        nominal = max(nominal, d / v)
    floor = 1.0 / m.block_rate_per_s if m.block_rate_per_s else 0.0
    return Timed(max(t, floor), nominal)
