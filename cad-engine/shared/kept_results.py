"""
Results that take long to work out, kept so the same question is never worked twice.

A result is kept under a key that names everything it depends on (see `analysis_key`: the bytes of the model, how it was asked to be analysed,
and the engine's own code). The same key therefore always means the same result, and a result made by other code is under another key: nothing
has to be invalidated by hand, and nothing out of date can be served.

A result is also worked by one asker at a time (`once`): a caller that gave up waiting and asks again waits for the work already going,
then reads what it kept, instead of starting the same work beside it.

Kept as JSON files, so they survive a restart; the most recently used are also held in memory when the store is given room for that. Old
files are dropped by age (`ttl_seconds`) and, when there are more than `max_files`, oldest first.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import threading
import time
from collections import OrderedDict
from contextlib import contextmanager
from functools import lru_cache
from pathlib import Path
from typing import Any, Callable, Dict, Iterator, List, Optional

logger = logging.getLogger(__name__)

_ENGINE_ROOT = Path(__file__).resolve().parent.parent
_NOT_ENGINE_CODE = {"test", "scripts", "__pycache__"}
_ENGINE_FILES = frozenset({".py", ".json", ".txt"})


class KeptResults:
    def __init__(
        self, directory: Path, *, ttl_seconds: float, max_files: int, in_memory: int = 0, clock: Callable[[], float] = time.time,
    ):
        self._dir = directory
        self._dir.mkdir(parents=True, exist_ok=True)
        self._ttl = ttl_seconds
        self._max_files = max_files
        self._in_memory = in_memory
        self._clock = clock
        self._memory: "OrderedDict[str, Any]" = OrderedDict()
        self._lock = threading.Lock()
        self._working: Dict[str, List[Any]] = {}  # key -> [its lock, how many hold or wait for it]
        self._drop_old_files()

    @contextmanager
    def once(self, key: str) -> Iterator[bool]:
        """
        One worker per key at a time. An asker that finds the key being worked waits for that work to end and is told so (True): the
        result is then kept for it to read, unless the work failed, in which case it works it itself.
        """
        with self._lock:
            held = self._working.setdefault(key, [threading.Lock(), 0])
            held[1] += 1
        waited = not held[0].acquire(blocking=False)
        if waited:
            held[0].acquire()
        try:
            yield waited
        finally:
            held[0].release()
            with self._lock:
                held[1] -= 1
                if held[1] == 0:
                    del self._working[key]

    def get(self, key: str) -> Optional[Any]:
        with self._lock:
            if key in self._memory:
                self._memory.move_to_end(key)
                return self._memory[key]
        path = self._path(key)
        try:
            kept = json.loads(path.read_text(encoding="utf-8"))
            value, kept_at = kept["value"], float(kept["ts"])
        except Exception:
            return None  # not kept, or a file that cannot be read: worked again, and written again
        if self._clock() - kept_at > self._ttl:
            path.unlink(missing_ok=True)
            return None
        self._remember(key, value)
        return value

    def put(self, key: str, value: Any) -> None:
        self._remember(key, value)
        path = self._path(key)
        # Written beside the file and moved over it: a reader never sees half a result, whatever happens during the write.
        partial = path.with_suffix(f".{os.getpid()}.{threading.get_ident()}.part")
        try:
            partial.write_text(json.dumps({"ts": self._clock(), "value": value}), encoding="utf-8")
            os.replace(partial, path)
        except Exception as exc:
            partial.unlink(missing_ok=True)
            logger.warning(f"[kept_results] {self._dir.name}: {key[:12]} was not written: {exc}")
            return
        self._drop_old_files()

    def _path(self, key: str) -> Path:
        return self._dir / f"{key}.json"

    def _remember(self, key: str, value: Any) -> None:
        if self._in_memory <= 0:
            return
        with self._lock:
            self._memory[key] = value
            self._memory.move_to_end(key)
            while len(self._memory) > self._in_memory:
                self._memory.popitem(last=False)

    def _drop_old_files(self) -> None:
        """Files past their age, then the oldest beyond `max_files`. A file's time is when it was written (its modification time)."""
        try:
            files = sorted(((p.stat().st_mtime, p) for p in self._dir.glob("*.json")), reverse=True)
        except OSError:
            return
        now = self._clock()
        for position, (written_at, path) in enumerate(files):
            if position >= self._max_files or now - written_at > self._ttl:
                path.unlink(missing_ok=True)


@lru_cache(maxsize=1)
def engine_digest() -> str:
    """
    A digest of what makes an analysis besides the model: the engine's code, the reference data it reads (.json) and the libraries it is
    pinned to (requirements.txt). It changes whenever any of them does, with no version to remember to bump.
    """
    hasher = hashlib.sha256()
    for path in sorted(p for p in _ENGINE_ROOT.rglob("*") if p.suffix in _ENGINE_FILES and p.is_file()):
        relative = path.relative_to(_ENGINE_ROOT)
        if _NOT_ENGINE_CODE.isdisjoint(relative.parts):
            hasher.update(str(relative).encode())
            hasher.update(path.read_bytes())
    return hasher.hexdigest()[:16]


def analysis_key(file_sha256: str, **given: Any) -> str:
    """
    The key of one analysis: the model's bytes, everything else the analysis is given (by name: the caller lists all of it), and the code
    that makes it.
    """
    asked = json.dumps([file_sha256, given], sort_keys=True, default=str)
    return hashlib.sha256(f"{engine_digest()}:{asked}".encode()).hexdigest()
