"""
Step 2 of the bench (README.md): each reference picture is sent to a running look worker through its own routes, and the mesh it
makes is kept beside the picture. A look is asked once and never asked again after an error: the worker queues it, and asking again
would make a second one.

    LOOK_ENGINE_API_KEY=... python generate.py <pictures folder> <meshes folder> [--url http://127.0.0.1:8300]

The key can also come from a file (`--key-file`); it is never printed. The meshes are the model's output: keep them out of the
repository (its licence covers what it makes).
"""
from __future__ import annotations

import argparse
import json
import os
import time
import urllib.request
import uuid
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

# A look takes 10 to 100 s on an Apple M5; one that has not finished after this is reported and left to the worker.
LONGEST_S = 600


class Worker:
    def __init__(self, url: str, key: str) -> None:
        self.url, self.key = url.rstrip("/"), key

    def call(self, method: str, path: str, body: Optional[bytes] = None, headers: Optional[Dict[str, str]] = None) -> Tuple[bytes, int]:
        request = urllib.request.Request(self.url + path, data=body, method=method, headers={"X-API-Key": self.key, **(headers or {})})
        with urllib.request.urlopen(request, timeout=120) as answer:  # noqa: S310 (a worker's address the person gave)
            return answer.read(), answer.status

    def json(self, method: str, path: str, body: Optional[bytes] = None, headers: Optional[Dict[str, str]] = None) -> Dict[str, Any]:
        return json.loads(self.call(method, path, body, headers)[0])


def multipart(picture: Path) -> Tuple[bytes, str]:
    """The picture as the worker's `POST /looks` takes it: one file field named `picture`."""
    boundary = uuid.uuid4().hex
    head = f'--{boundary}\r\nContent-Disposition: form-data; name="picture"; filename="{picture.name}"\r\nContent-Type: image/png\r\n\r\n'
    return head.encode() + picture.read_bytes() + f"\r\n--{boundary}--\r\n".encode(), f"multipart/form-data; boundary={boundary}"


def make(worker: Worker, picture: Path, out: Path) -> Dict[str, Any]:
    body, kind = multipart(picture)
    look = worker.json("POST", "/looks", body, {"Content-Type": kind})["id"]
    began = time.time()
    state: Dict[str, Any] = {}
    while time.time() - began < LONGEST_S:
        try:
            state = worker.json("GET", f"/looks/{look}")
        except OSError:            # the status could not be read: the look is still the worker's, so ask again later
            time.sleep(5)
            continue
        if state.get("state") in ("done", "failed"):
            break
        time.sleep(2)
    if state.get("state") == "done":
        (out / f"{picture.stem}.glb").write_bytes(worker.call("GET", f"/looks/{look}/mesh")[0])
        worker.call("DELETE", f"/looks/{look}")
    return {"part": picture.stem, "state": state.get("state", "unfinished"), "seconds": round(time.time() - began, 1)}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("pictures", type=Path)
    parser.add_argument("meshes", type=Path)
    parser.add_argument("--url", default="http://127.0.0.1:8300")
    parser.add_argument("--key-file", type=Path)
    args = parser.parse_args()
    key = args.key_file.read_text().strip() if args.key_file else os.environ.get("LOOK_ENGINE_API_KEY", "")
    if not key:
        raise SystemExit("The worker's key is needed: set LOOK_ENGINE_API_KEY or pass --key-file.")
    args.meshes.mkdir(parents=True, exist_ok=True)
    worker = Worker(args.url, key)
    health = worker.json("GET", "/health")
    print(json.dumps({"model": health.get("model"), "device": health.get("device")}), flush=True)
    for picture in sorted(args.pictures.glob("*.png")):
        print(json.dumps(make(worker, picture, args.meshes)), flush=True)


if __name__ == "__main__":
    main()
