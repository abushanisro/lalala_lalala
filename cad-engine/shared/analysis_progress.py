"""
How far an analysis has got, for the caller to show while it waits: the step it is in, the time it has taken, and an estimate of how much is
done and how long is left.

The analysis names its steps as it goes (`step`). The estimate is learned, not set by hand: when an analysis ends, how long each of its steps
took is kept for its kind (the process family it was analysed as) and its size (how large the model's file is, to the nearest doubling).
The next analysis of that kind is measured against the one learned for its own size, or for the nearest size there is: the share of the
whole each finished step is, and how far through the present step the time spent in it puts it. A part twice as slow as the last one runs
twice as slow in its first steps too, so the time left is scaled by what the finished steps have shown. With nothing learned yet for a kind,
no percentage and no time left are given, and a step that outruns what it took last time gives no time left: the step and the time taken
always are, and never a made-up number.

A long measurement is a step of its own inside the step it is called from (`named`): when it returns, the step around it goes on. A step
gone into again is timed as a part of its own (the same name, its second time), so the parts of an analysis stay in one order. A
measurement that works through a known number of items says how many are done (`share`); what the step will take is then worked out from
this run, not from the last one.

One process: the runs are held in memory. A run nobody is told of costs nothing: `step` does nothing outside a run.
"""
from __future__ import annotations

import functools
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
# What a step says of its own work is trusted from this share of it on: less is too little to tell how long the whole takes.
_SHARE_TO_TRUST = 0.02
# A model is measured against what was learned for one this many doublings smaller or larger at most.
_SIZES_AWAY = 8
# Between a step's name and which time it is gone into, in the key its timing is kept under (the first time is the name alone).
_AGAIN = "\x00"

Steps = List[Tuple[str, float]]


@dataclass
class _Run:
    kind: str
    size: int                                   # the model's size class (_size_class)
    learned: Optional[Steps]
    started: float
    step: str                                   # the key of the part the run is in
    step_started: float
    done: Steps = field(default_factory=list)
    share: Optional[float] = None               # how much of that part's own work is done, when it says
    times_entered: Dict[str, int] = field(default_factory=dict)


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


def share(done: float, of: float) -> None:
    """`done` of the `of` items the present step works through are finished. Does nothing outside a run."""
    bound = _current.get()
    if bound is not None and of > 0:
        bound.progress.share(bound.run_id, done / of)


def named(name: str) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """The decorated function's work is a step of this name; when it returns, the step it was called in goes on."""
    def decorate(work: Callable[..., Any]) -> Callable[..., Any]:
        @functools.wraps(work)
        def timed(*args: Any, **kwargs: Any) -> Any:
            bound = _current.get()
            around = bound.progress.enter(bound.run_id, name) if bound is not None else None
            try:
                return work(*args, **kwargs)
            finally:
                if around is not None:
                    bound.progress.enter(bound.run_id, around)
        return timed
    return decorate


def _name(key: str) -> str:
    return key.split(_AGAIN, 1)[0]


class AnalysisProgress:
    def __init__(self, learned: Optional[KeptResults] = None, clock: Callable[[], float] = time.monotonic):
        self._learned = learned
        self._clock = clock
        self._runs: Dict[str, _Run] = {}
        self._lock = threading.Lock()

    def begin(self, run_id: str, kind: str, first_step: str, model_bytes: int = 0) -> Any:
        """
        Starts following a run, and makes it the run `step` speaks of in this thread. Returns what `end` needs to undo that.
        `model_bytes`: how large the model's file is, which says which learned analysis this one is like.
        """
        now = self._clock()
        size = _size_class(model_bytes)
        learned = self._learned_for(kind, size)
        with self._lock:
            self._runs[run_id] = _Run(
                kind=kind, size=size, learned=[(str(n), float(s)) for n, s in learned] if learned else None, started=now, step=first_step,
                step_started=now, times_entered={first_step: 1},
            )
        return _current.set(_Bound(self, run_id))

    def _learned_for(self, kind: str, size: int) -> Optional[Any]:
        """What the steps took for this kind of analysis of a model this size; with none, of the nearest size (the smaller of two)."""
        if self._learned is None:
            return None
        for away in range(_SIZES_AWAY + 1):
            for near in dict.fromkeys((size - away, size + away)):
                learned = self._learned.get(_learned_key(kind, near)) if near >= 0 else None
                if learned:
                    return learned
        return None

    def enter(self, run_id: str, name: str) -> Optional[str]:
        """The run goes into the step of this name. Returns the name of the step it was in (None when there is no such run)."""
        now = self._clock()
        with self._lock:
            run = self._runs.get(run_id)
            if run is None:
                return None
            was = _name(run.step)
            if was == name:
                return was
            run.done.append((run.step, now - run.step_started))
            times = run.times_entered[name] = run.times_entered.get(name, 0) + 1
            run.step, run.step_started, run.share = (name if times == 1 else f"{name}{_AGAIN}{times}"), now, None
            return was

    def share(self, run_id: str, share: float) -> None:
        with self._lock:
            run = self._runs.get(run_id)
            if run is not None:
                run.share = min(1.0, max(0.0, share))

    def end(self, run_id: str, token: Any, completed: bool) -> None:
        """The run is over. What its steps took is learned for its kind when it completed (a failed or a kept analysis teaches nothing)."""
        _current.reset(token)
        now = self._clock()
        with self._lock:
            run = self._runs.pop(run_id, None)
        if run is None or not completed or self._learned is None:
            return
        self._learned.put(_learned_key(run.kind, run.size), run.done + [(run.step, now - run.step_started)])

    def read(self, run_id: str) -> Optional[Dict[str, Any]]:
        """Where the run is, or None when no such run is going (never started here, or already over)."""
        now = self._clock()
        with self._lock:
            run = self._runs.get(run_id)
            if run is None:
                return None
            done, current, in_step, elapsed, learned, share = list(run.done), run.step, now - run.step_started, now - run.started, run.learned, run.share
        percent, remaining = _estimate(done, current, in_step, learned, share)
        return {"step": _name(current), "elapsed_seconds": round(elapsed, 1), "percent": percent, "remaining_seconds": remaining}


def _size_class(model_bytes: int) -> int:
    """Models within a doubling of each other in file size are one class: 1 MB and 1.9 MB together, 2 MB in the next."""
    return max(0, int(model_bytes)).bit_length()


def _learned_key(kind: str, size: int) -> str:
    return "steps-" + ("".join(c if c.isalnum() or c == "_" else "_" for c in kind) or "auto") + f"-{size}"


def _estimate(done: Steps, current: str, in_step: float, learned: Optional[Steps], share: Optional[float] = None) -> Tuple[Optional[int], Optional[int]]:
    """Percent done and seconds left, from what the same kind of analysis took last time; (None, None) when that does not cover this run."""
    if not learned:
        return None, None
    took = dict(learned)
    whole = sum(took.values())
    if whole <= 0 or current not in took:
        return None, None
    finished = sum(took.get(name, 0.0) for name, _ in done)
    names = [name for name, _ in learned]
    later = sum(took[name] for name in names[names.index(current) + 1:])
    # How much slower or faster this part is than the learned one, from the steps both have finished.
    shared = [(seconds, took[name]) for name, seconds in done if took.get(name, 0.0) >= _SCALE_FROM_SECONDS]

    def scale() -> float:
        return (sum(a for a, _ in shared) / sum(b for _, b in shared)) if shared else 1.0

    if share is not None and share >= _SHARE_TO_TRUST and in_step > 0:
        # The step says how much of its own work is done: what it takes is known from this run, and tells how slow this part is too.
        here = in_step / share
        if took[current] >= _SCALE_FROM_SECONDS:
            shared.append((here, took[current]))
        percent = min(_MOST_PERCENT, int(100.0 * (finished + took[current] * share) / whole))
        return percent, int(round(here - in_step + later * scale()))
    expected_here = took[current] * scale()
    if in_step >= expected_here:
        # The step has outrun what it took last time (a larger part): the percent waits short of the step's end, and how long is left is
        # no longer known, so it is not said.
        return min(_MOST_PERCENT, int(100.0 * (finished + took[current] * _MOST_OF_A_STEP) / whole)), None
    percent = min(_MOST_PERCENT, int(100.0 * (finished + took[current] * min(_MOST_OF_A_STEP, in_step / expected_here)) / whole))
    return percent, int(round(expected_here - in_step + later * scale()))
