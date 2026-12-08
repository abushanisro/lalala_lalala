"""
How far an analysis has got, for the caller to show while it waits: the step it is in, the time it has taken, and an estimate of how much is
done and how long is left.

The analysis names its steps as it goes (`step`). The estimate is learned, not set by hand: when an analysis ends, how long each of its steps
took is kept for its kind (the process family it was analysed as). The next analysis of that kind is measured against it: the share of the
whole each finished step is, and how far through the present step the time spent in it puts it. A part twice as slow as the last one runs
twice as slow in its first steps too, so the time left is scaled by what the finished steps have shown. With nothing learned yet for a kind,
no percentage and no time left are given, and a step that outruns what it took last time gives no time left: the step and the time taken
always are, and never a made-up number.

One process: the runs are held in memory. A run nobody is told of costs nothing: `step` does nothing outside a run.
"""
from __future__ import annotations

import threading
import time
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Tuple

from shared.kept_results import KeptResults

# The estimate never says the analysis is over, or that a step is, before it is.
_MOST_OF_A_STEP = 0.95
_MOST_PERCENT = 99
# A step this short says nothing about how slow a part is: the scale is taken from steps that took at least this long when learned.
_SCALE_FROM_SECONDS = 0.5

Steps = List[Tuple[str, float]]


@dataclass
class _Run:
    kind: str
    learned: Optional[Steps]
    started: float
    step: str
    step_started: float
    done: Steps = field(default_factory=list)


_current: ContextVar[Optional["_Bound"]] = ContextVar("analysis_progress_run", default=None)


@dataclass(frozen=True)
class _Bound:
    progress: "AnalysisProgress"
    run_id: str


def step(name: str) -> None:
    """The analysis of the request being served has reached this step. Does nothing when the request is not a run anyone follows."""
    bound = _current.get()
    if bound is not None:
        bound.progress.enter(bound.run_id, name)


class AnalysisProgress:
    def __init__(self, learned: Optional[KeptResults] = None, clock: Callable[[], float] = time.monotonic):
        self._learned = learned
        self._clock = clock
        self._runs: Dict[str, _Run] = {}
        self._lock = threading.Lock()

    def begin(self, run_id: str, kind: str, first_step: str) -> Any:
        """Starts following a run, and makes it the run `step` speaks of in this thread. Returns what `end` needs to undo that."""
        now = self._clock()
        learned = self._learned.get(_learned_key(kind)) if self._learned is not None else None
        with self._lock:
            self._runs[run_id] = _Run(kind=kind, learned=[(str(n), float(s)) for n, s in learned] if learned else None, started=now, step=first_step, step_started=now)
        return _current.set(_Bound(self, run_id))

    def enter(self, run_id: str, name: str) -> None:
        now = self._clock()
        with self._lock:
            run = self._runs.get(run_id)
            if run is None or run.step == name:
                return
            run.done.append((run.step, now - run.step_started))
            run.step, run.step_started = name, now

    def end(self, run_id: str, token: Any, completed: bool) -> None:
        """The run is over. What its steps took is learned for its kind when it completed (a failed or a kept analysis teaches nothing)."""
        _current.reset(token)
        now = self._clock()
        with self._lock:
            run = self._runs.pop(run_id, None)
        if run is None or not completed or self._learned is None:
            return
        self._learned.put(_learned_key(run.kind), run.done + [(run.step, now - run.step_started)])

    def read(self, run_id: str) -> Optional[Dict[str, Any]]:
        """Where the run is, or None when no such run is going (never started here, or already over)."""
        now = self._clock()
        with self._lock:
            run = self._runs.get(run_id)
            if run is None:
                return None
            done, current, in_step, elapsed, learned = list(run.done), run.step, now - run.step_started, now - run.started, run.learned
        percent, remaining = _estimate(done, current, in_step, learned)
        return {"step": current, "elapsed_seconds": round(elapsed, 1), "percent": percent, "remaining_seconds": remaining}


def _learned_key(kind: str) -> str:
    return "steps-" + ("".join(c if c.isalnum() or c == "_" else "_" for c in kind) or "auto")


def _estimate(done: Steps, current: str, in_step: float, learned: Optional[Steps]) -> Tuple[Optional[int], Optional[int]]:
    """Percent done and seconds left, from what the same kind of analysis took last time; (None, None) when that does not cover this run."""
    if not learned:
        return None, None
    took = dict(learned)
    whole = sum(took.values())
    if whole <= 0 or current not in took:
        return None, None
    # How much slower or faster this part is than the learned one, from the steps both have finished.
    shared = [(seconds, took[name]) for name, seconds in done if took.get(name, 0.0) >= _SCALE_FROM_SECONDS]
    scale = (sum(a for a, _ in shared) / sum(b for _, b in shared)) if shared else 1.0
    expected_here = took[current] * scale
    finished = sum(took.get(name, 0.0) for name, _ in done)
    if in_step >= expected_here:
        # The step has outrun what it took last time (a larger part): the percent waits short of the step's end, and how long is left is
        # no longer known, so it is not said.
        return min(_MOST_PERCENT, int(100.0 * (finished + took[current] * _MOST_OF_A_STEP) / whole)), None
    percent = min(_MOST_PERCENT, int(100.0 * (finished + took[current] * min(_MOST_OF_A_STEP, in_step / expected_here)) / whole))
    names = [name for name, _ in learned]
    later = sum(took[name] for name in names[names.index(current) + 1:]) * scale
    return percent, int(round(expected_here - in_step + later))
