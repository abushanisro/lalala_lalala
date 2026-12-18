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
        self._working: Dict[str, List[Any]] = {}
        self._drop_old_files()

    @contextmanager
    def once(self, key: str) -> Iterator[bool]:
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
            return None
        if self._clock() - kept_at > self._ttl:
            path.unlink(missing_ok=True)
            return None
        self._remember(key, value)
        return value

    def put(self, key: str, value: Any) -> None:
        self._remember(key, value)
        path = self._path(key)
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
    hasher = hashlib.sha256()
    for path in sorted(p for p in _ENGINE_ROOT.rglob("*") if p.suffix in _ENGINE_FILES and p.is_file()):
        relative = path.relative_to(_ENGINE_ROOT)
        if _NOT_ENGINE_CODE.isdisjoint(relative.parts):
            hasher.update(str(relative).encode())
            hasher.update(path.read_bytes())
    return hasher.hexdigest()[:16]


def analysis_key(file_sha256: str, **given: Any) -> str:
    asked = json.dumps([file_sha256, given], sort_keys=True, default=str)
    return hashlib.sha256(f"{engine_digest()}:{asked}".encode()).hexdigest()
