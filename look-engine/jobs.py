"""
The looks a worker has been asked for: a queue served one at a time, kept on disk.

A look is one picture in and one GLB mesh out. The model holds the machine's whole GPU (or all its cores) while it works, so a worker
makes one look at a time and the others wait their turn; more looks an hour means more workers, not more threads. The folder is what
is true: a look's picture waits in it, its mesh is written to it, and a worker that restarts picks up the pictures still waiting.
"""
import logging
import os
import re
import secrets
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Deque, Dict, Optional

logger = logging.getLogger("look-engine.jobs")

ID = re.compile(r"^[0-9A-Za-z_-]{16,40}$")


class QueueFull(Exception):
    """Too many looks are waiting: the caller is told to come back, or to ask another worker."""


@dataclass
class Look:
    id: str
    state: str = "waiting"  # waiting, running, done, failed
    error: Optional[str] = None
    asked_at: float = field(default_factory=time.time)
    seconds: Optional[float] = None


class Looks:
    """`make` turns a picture file into GLB bytes. It is called from one thread, one look at a time."""

    def __init__(self, folder: Path, make: Callable[[Path], bytes], max_waiting: int = 20, keep_hours: float = 24.0) -> None:
        self.folder = folder
        self.folder.mkdir(parents=True, exist_ok=True)
        self._make = make
        self._max_waiting = max_waiting
        self._keep_seconds = keep_hours * 3600
        self._looks: Dict[str, Look] = {}
        self._waiting: Deque[str] = deque()
        self._lock = threading.Lock()
        self._wake = threading.Condition(self._lock)
        self._stop = False
        self._thread: Optional[threading.Thread] = None
        self._recover()

    def _picture(self, look_id: str) -> Path:
        return self.folder / f"{look_id}.picture"

    def mesh_path(self, look_id: str) -> Path:
        return self.folder / f"{look_id}.glb"

    def _recover(self) -> None:
        """After a restart: a mesh on disk is a look that is done, and a picture with no mesh is a look still to make."""
        for path in sorted(self.folder.glob("*.glb"), key=lambda p: p.stat().st_mtime):
            if ID.match(path.stem):
                self._looks[path.stem] = Look(id=path.stem, state="done", asked_at=path.stat().st_mtime)
        for path in sorted(self.folder.glob("*.picture"), key=lambda p: p.stat().st_mtime):
            if ID.match(path.stem) and path.stem not in self._looks:
                self._looks[path.stem] = Look(id=path.stem, asked_at=path.stat().st_mtime)
                self._waiting.append(path.stem)

    def start(self) -> None:
        self._thread = threading.Thread(target=self._work, name="look-maker", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        with self._wake:
            self._stop = True
            self._wake.notify_all()
        if self._thread:
            self._thread.join(timeout=5)

    def waiting(self) -> int:
        """The looks ahead of a new one: those waiting and the one being made."""
        with self._lock:
            return len(self._waiting) + sum(1 for look in self._looks.values() if look.state == "running")

    def ask(self, picture: bytes, key: Optional[str] = None) -> str:
        """
        A new look of the picture, and its id. `key` is the caller's own name for the request: it becomes the look's id, and asking
        again with a key this worker already has answers that look and makes nothing. A caller whose answer was lost on the way (a
        timeout, a dropped connection) asks again with the same key and gets one look, never two.
        """
        if key is not None and not ID.match(key):
            raise ValueError("a request's key is 16 to 40 letters, digits, '-' or '_'")
        with self._wake:
            if key is not None and key in self._looks:
                return key
            if len(self._waiting) >= self._max_waiting:
                raise QueueFull()
            look_id = key or secrets.token_urlsafe(18)
            self._picture(look_id).write_bytes(picture)
            self._looks[look_id] = Look(id=look_id)
            self._waiting.append(look_id)
            self._wake.notify()
            return look_id

    def get(self, look_id: str) -> Optional[dict]:
        if not ID.match(look_id):
            return None
        with self._lock:
            look = self._looks.get(look_id)
            if look is None:
                return None
            told: dict = {"state": look.state}
            if look.state == "waiting":
                told["position"] = list(self._waiting).index(look_id) + 1 if look_id in self._waiting else 1
            if look.seconds is not None:
                told["seconds"] = round(look.seconds, 1)
            if look.state == "failed":
                told["error"] = look.error or "the look could not be made"
            return told

    def forget(self, look_id: str) -> bool:
        """Drops a look and its files. One being made finishes first and is dropped by the sweep."""
        if not ID.match(look_id):
            return False
        with self._lock:
            look = self._looks.get(look_id)
            if look is None or look.state == "running":
                return False
            if look_id in self._waiting:
                self._waiting.remove(look_id)
            del self._looks[look_id]
        self._picture(look_id).unlink(missing_ok=True)
        self.mesh_path(look_id).unlink(missing_ok=True)
        return True

    def sweep(self, now: Optional[float] = None) -> int:
        """Drops the looks older than they are kept. A mesh nobody fetched in that time is not wanted."""
        now = time.time() if now is None else now
        with self._lock:
            old = [look.id for look in self._looks.values() if look.state in ("done", "failed") and now - look.asked_at > self._keep_seconds]
        return sum(1 for look_id in old if self.forget(look_id))

    def _work(self) -> None:
        while True:
            with self._wake:
                if not self._waiting and not self._stop:
                    self._wake.wait(timeout=600)
                if self._stop:
                    return
                look = None
                if self._waiting:
                    look = self._looks[self._waiting.popleft()]
                    look.state = "running"
            if look is None:
                self.sweep()  # nothing to make: the looks nobody fetched are dropped
                continue
            began = time.time()
            picture = self._picture(look.id)
            try:
                mesh = self._make(picture)
                temporary = self.folder / f"{look.id}.glb.part"
                temporary.write_bytes(mesh)
                os.replace(temporary, self.mesh_path(look.id))
                state, error = "done", None
            except Exception as failure:  # one picture a model cannot handle must not stop the worker
                logger.exception("look %s could not be made", look.id)
                state, error = "failed", f"{type(failure).__name__}: {failure}"[:300]
            picture.unlink(missing_ok=True)
            with self._lock:
                look.state, look.error, look.seconds = state, error, time.time() - began
            logger.info("look %s %s in %.1f s", look.id, state, time.time() - began)
