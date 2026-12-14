"""The development server: uvicorn with its reloader, which also starts the server again when its process has ended.

uvicorn's reloader starts the server process again only when a source file changes. When that process ends by itself
(killed by the kernel for memory, ended by the analysis watchdog after an overdue request, crashed inside OpenCascade),
the reloader stays up and keeps the listening socket open: the port still accepts connections and nothing ever answers
them. The container looks alive, the backend waits out its ten-minute timeout on every call, and the engine stays dead
until someone edits a file. That is how an analysis sat for 39 minutes on 2026-12-14.

In production the server is the container's own process (main.py, no reloader): when it ends the container ends and its
restart policy starts it again. This gives the development loop the same property.

A process that ended within its first seconds is not started again by itself: that is a file that does not import (a
syntax error while editing), and the reloader's own rule is the right one there, wait for the next change.

    python dev_server.py            # HOST, PORT as for main.py
"""
from __future__ import annotations

import logging
import os
import time
from pathlib import Path
from typing import List, Optional

import uvicorn
from uvicorn.supervisors.watchfilesreload import WatchFilesReload

logger = logging.getLogger("uvicorn.error")

# A process that lived at least this long had started: its end is a death, not a file that does not import.
STARTED_AFTER_SECONDS = 10.0


def starts_again(alive: bool, lived_seconds: float) -> bool:
    """Whether the server process is started again by itself: it has ended, after having started."""
    return not alive and lived_seconds >= STARTED_AFTER_SECONDS


class Supervised(WatchFilesReload):
    """The reloader, which also treats the server process having ended as a reason to start it again."""

    _started_at = time.monotonic()

    def startup(self) -> None:
        super().startup()
        self._started_at = time.monotonic()

    def restart(self) -> None:
        super().restart()
        self._started_at = time.monotonic()

    def should_restart(self) -> Optional[List[Path]]:
        changed = super().should_restart()
        if changed:
            return changed
        if starts_again(self.process.is_alive(), time.monotonic() - self._started_at):
            logger.warning("The server process ended by itself (exit code %s): starting it again", self.process.exitcode)
            return [Path("the server process, which ended")]
        return None


def main() -> None:
    config = uvicorn.Config("main:app", host=os.getenv("HOST", "0.0.0.0"), port=int(os.getenv("PORT", "5055")), reload=True)
    server = uvicorn.Server(config)
    Supervised(config, target=server.run, sockets=[config.bind_socket()]).run()


if __name__ == "__main__":
    main()
