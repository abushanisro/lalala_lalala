from __future__ import annotations

import functools
import threading
import time
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Tuple

from shared.kept_results import KeptResults

_MOST_OF_A_STEP = 0.95
_MOST_PERCENT = 99
_SCALE_FROM_SECONDS = 0.5
_SHARE_TO_TRUST = 0.02
_SIZES_AWAY = 8
_AGAIN = "\x00"

Steps = List[Tuple[str, float]]


@dataclass
class _Run:
    kind: str
    size: int
    learned: Optional[Steps]
    started: float
    step: str
    step_started: float
    done: Steps = field(default_factory=list)
    share: Optional[float] = None
    times_entered: Dict[str, int] = field(default_factory=dict)


_current: ContextVar[Optional["_Bound"]] = ContextVar("analysis_progress_run", default=None)


@dataclass(frozen=True)
class _Bound:
    progress: "AnalysisProgress"
    run_id: str


def step(name: str) -> None:
    bound = _current.get()
    if bound is not None:
        bound.progress.enter(bound.run_id, name)


def share(done: float, of: float) -> None:
    bound = _current.get()
    if bound is not None and of > 0:
        bound.progress.share(bound.run_id, done / of)


def named(name: str) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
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
        if self._learned is None:
            return None
        for away in range(_SIZES_AWAY + 1):
            for near in dict.fromkeys((size - away, size + away)):
                learned = self._learned.get(_learned_key(kind, near)) if near >= 0 else None
                if learned:
                    return learned
        return None

    def enter(self, run_id: str, name: str) -> Optional[str]:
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
        _current.reset(token)
        now = self._clock()
        with self._lock:
            run = self._runs.pop(run_id, None)
        if run is None or not completed or self._learned is None:
            return
        self._learned.put(_learned_key(run.kind, run.size), run.done + [(run.step, now - run.step_started)])

    def read(self, run_id: str) -> Optional[Dict[str, Any]]:
        now = self._clock()
        with self._lock:
            run = self._runs.get(run_id)
            if run is None:
                return None
            done, current, in_step, elapsed, learned, share = list(run.done), run.step, now - run.step_started, now - run.started, run.learned, run.share
        percent, remaining = _estimate(done, current, in_step, learned, share)
        return {"step": _name(current), "elapsed_seconds": round(elapsed, 1), "percent": percent, "remaining_seconds": remaining}


def _size_class(model_bytes: int) -> int:
    return max(0, int(model_bytes)).bit_length()


def _learned_key(kind: str, size: int) -> str:
    return "steps-" + ("".join(c if c.isalnum() or c == "_" else "_" for c in kind) or "auto") + f"-{size}"


def _estimate(done: Steps, current: str, in_step: float, learned: Optional[Steps], share: Optional[float] = None) -> Tuple[Optional[int], Optional[int]]:
    if not learned:
        return None, None
    took = dict(learned)
    whole = sum(took.values())
    if whole <= 0 or current not in took:
        return None, None
    finished = sum(took.get(name, 0.0) for name, _ in done)
    names = [name for name, _ in learned]
    later = sum(took[name] for name in names[names.index(current) + 1:])
    shared = [(seconds, took[name]) for name, seconds in done if took.get(name, 0.0) >= _SCALE_FROM_SECONDS]

    def scale() -> float:
        return (sum(a for a, _ in shared) / sum(b for _, b in shared)) if shared else 1.0

    if share is not None and share >= _SHARE_TO_TRUST and in_step > 0:
        here = in_step / share
        if took[current] >= _SCALE_FROM_SECONDS:
            shared.append((here, took[current]))
        percent = min(_MOST_PERCENT, int(100.0 * (finished + took[current] * share) / whole))
        return percent, int(round(here - in_step + later * scale()))
    expected_here = took[current] * scale()
    if in_step >= expected_here:
        return min(_MOST_PERCENT, int(100.0 * (finished + took[current] * _MOST_OF_A_STEP) / whole)), None
    percent = min(_MOST_PERCENT, int(100.0 * (finished + took[current] * min(_MOST_OF_A_STEP, in_step / expected_here)) / whole))
    return percent, int(round(expected_here - in_step + later * scale()))
