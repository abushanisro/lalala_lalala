"""
The look engine: makes a 3D mesh (GLB) of a part from one picture of it, with an open image-to-3D model on this machine.

It is a worker the backend asks over HTTP (backend/src/modules/look-models). Nothing is sent anywhere else: the picture stays on this
machine, and there is no fee per look. A look is a picture in three dimensions. It has no real size and its hidden side is invented, so
nothing that costs a part ever reads it.

    GET    /health             is the model loaded, which one, on what, and how many looks are ahead of a new one
    POST   /looks              a picture (PNG or JPEG) in; answers at once with the look's id (202)
    GET    /looks/{id}         waiting (with its place), running, done or failed
    GET    /looks/{id}/mesh    the GLB
    DELETE /looks/{id}         the caller has stored the mesh: drop it here

Settings (environment): LOOK_ENGINE_API_KEY (needed: callers send it as X-API-Key), LOOK_ENGINE_GENERATOR (the model: a module of
generators/), LOOK_ENGINE_DATA (the folder looks are kept in), LOOK_ENGINE_MAX_WAITING (20), LOOK_ENGINE_KEEP_HOURS (24),
LOOK_ENGINE_HOST (127.0.0.1) and LOOK_ENGINE_PORT (8300).
"""
import hmac
import io
import logging
import os
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, File, Header, HTTPException, Security, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.security.api_key import APIKeyHeader
from PIL import Image

from generators import Generator, generator_named
from glb import glb_problem
from jobs import Looks, QueueFull

logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO").upper(), format="%(asctime)s %(levelname)s %(name)s %(message)s")
logger = logging.getLogger("look-engine")

MAX_PICTURE_BYTES = 20 * 1024 * 1024
MAX_PICTURE_SIDE = 8192
MIN_PICTURE_SIDE = 64
PNG = b"\x89PNG\r\n\x1a\n"
JPEG = b"\xff\xd8\xff"

# A picture is opened to be checked and again to be made into a look: a decompression bomb is refused both times.
Image.MAX_IMAGE_PIXELS = MAX_PICTURE_SIDE * MAX_PICTURE_SIDE


class Engine:
    """The model and the looks asked of it. The model loads in the background, so the service answers its health check at once."""

    def __init__(self, generator: Generator, folder: Path, max_waiting: int, keep_hours: float) -> None:
        self.generator = generator
        self.loaded = False
        self.load_error: Optional[str] = None
        self.looks = Looks(folder, self._make, max_waiting=max_waiting, keep_hours=keep_hours)

    def _make(self, picture: Path) -> bytes:
        with Image.open(picture) as opened:
            opened.load()
            mesh = self.generator.make(opened)
        problem = glb_problem(mesh)
        if problem:
            raise ValueError(f"the model's mesh is not kept: {problem}")
        return mesh

    def start(self) -> None:
        def load() -> None:
            try:
                self.generator.load()
                self.loaded = True
                logger.info("model %s loaded on %s", self.generator.name, self.generator.device)
                self.looks.start()
            except Exception as failure:  # the service stays up to say why it makes no looks
                self.load_error = f"{type(failure).__name__}: {failure}"[:300]
                logger.exception("the model could not be loaded")
        threading.Thread(target=load, name="model-loader", daemon=True).start()


def picture_problem(data: bytes) -> Optional[str]:
    """Why the bytes are not a picture a look is made from, or None when they are: a PNG or JPEG that opens, of a sensible size."""
    if not (data.startswith(PNG) or data.startswith(JPEG)):
        return "the file is not a PNG or JPEG picture"
    try:
        with Image.open(io.BytesIO(data)) as opened:
            opened.verify()
        with Image.open(io.BytesIO(data)) as opened:
            width, height = opened.size
    except Exception:
        return "the picture could not be opened"
    if min(width, height) < MIN_PICTURE_SIDE:
        return f"the picture is smaller than {MIN_PICTURE_SIDE} pixels"
    if max(width, height) > MAX_PICTURE_SIDE:
        return f"the picture is larger than {MAX_PICTURE_SIDE} pixels"
    return None


def create_app(engine: Engine, api_key: str) -> FastAPI:
    @asynccontextmanager
    async def lifespan(_: FastAPI):
        engine.start()
        yield
        engine.looks.stop()

    app = FastAPI(title="Look engine", version="1.0.0", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    key_header = APIKeyHeader(name="X-API-Key", auto_error=False)

    async def with_key(key: str = Security(key_header)) -> None:
        if not api_key:
            raise HTTPException(status_code=503, detail="LOOK_ENGINE_API_KEY is not set on this worker")
        if not key or not hmac.compare_digest(key.encode(), api_key.encode()):
            raise HTTPException(status_code=401, detail="a valid X-API-Key is needed")

    @app.get("/health")
    async def health() -> JSONResponse:
        status = "ok" if engine.loaded else ("failed" if engine.load_error else "loading")
        told = {"status": status, "model": engine.generator.name, "device": engine.generator.device, "waiting": engine.looks.waiting()}
        if engine.load_error:
            told["error"] = engine.load_error
        return JSONResponse(told, status_code=200 if status == "ok" else 503)

    @app.post("/looks", status_code=202, dependencies=[Security(with_key)])
    async def ask(picture: UploadFile = File(...), idempotency_key: Optional[str] = Header(default=None)) -> dict:
        if not engine.loaded:
            raise HTTPException(status_code=503, detail="the model is not loaded yet")
        data = await picture.read(MAX_PICTURE_BYTES + 1)
        if len(data) > MAX_PICTURE_BYTES:
            raise HTTPException(status_code=413, detail=f"the picture is larger than {MAX_PICTURE_BYTES // (1024 * 1024)} MB")
        problem = picture_problem(data)
        if problem:
            raise HTTPException(status_code=415, detail=problem)
        try:
            # The caller's name for the request (Idempotency-Key): asked again with it, the look already asked is answered.
            return {"id": engine.looks.ask(data, idempotency_key)}
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from None
        except QueueFull:
            raise HTTPException(status_code=429, detail="too many looks are waiting on this worker") from None

    @app.get("/looks/{look_id}", dependencies=[Security(with_key)])
    async def state(look_id: str) -> dict:
        told = engine.looks.get(look_id)
        if told is None:
            raise HTTPException(status_code=404, detail="this worker has no such look")
        return told

    @app.get("/looks/{look_id}/mesh", dependencies=[Security(with_key)])
    async def mesh(look_id: str) -> FileResponse:
        told = engine.looks.get(look_id)
        if told is None or told["state"] != "done":
            raise HTTPException(status_code=404, detail="this worker has no mesh of that look")
        return FileResponse(engine.looks.mesh_path(look_id), media_type="model/gltf-binary", filename="look.glb")

    @app.delete("/looks/{look_id}", status_code=204, dependencies=[Security(with_key)])
    async def forget(look_id: str) -> Response:
        engine.looks.forget(look_id)
        return Response(status_code=204)

    return app


def engine_from_environment() -> Engine:
    folder = Path(os.getenv("LOOK_ENGINE_DATA", str(Path.home() / ".cache" / "emithran-look-engine" / "looks"))).expanduser()
    name = os.getenv("LOOK_ENGINE_GENERATOR", "").strip()
    if not name:
        raise SystemExit("LOOK_ENGINE_GENERATOR is not set: name the model this worker runs (a module of generators/)")
    return Engine(
        generator_named(name), folder,
        max_waiting=int(os.getenv("LOOK_ENGINE_MAX_WAITING", "20")), keep_hours=float(os.getenv("LOOK_ENGINE_KEEP_HOURS", "24")),
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(create_app(engine_from_environment(), os.getenv("LOOK_ENGINE_API_KEY", "")), host=os.getenv("LOOK_ENGINE_HOST", "127.0.0.1"), port=int(os.getenv("LOOK_ENGINE_PORT", "8300")), log_level="info")
