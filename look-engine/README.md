# Look engine

Makes a 3D mesh (GLB) of a part from one picture of it, with an open image-to-3D model on a machine of our own.

- **No fee per look, and the picture stays with us.** Nothing is sent to an outside service.
- **A look is a picture in three dimensions, not a measurement.** It has no real size and its hidden side is invented. No cost
  figure is taken from it. A solid body's look that a person has approved can be rebuilt as a CAD solid at the stated size
  (`cad-engine/shared/mesh_solid.py`), and that solid is analysed and costed like any model; a thin-walled or hollow part is not.
- **It needs a shaded picture of the part itself**: a photograph, a render or a shaded view, the part alone. An engineering drawing
  (line art, views, dimensions) makes a lump: no image-to-3D model reads one. The backend's reading tells the two apart, and a
  line drawing is built from what it states instead.
- **A worker makes one look at a time.** The model holds the machine's whole GPU while it works, so the other looks wait their turn.
  More looks an hour means more workers.

The backend is the only caller (`backend/src/modules/look-models`). It names the workers in `LOOK_ENGINE_URL` (comma separated) and
sends each new look to the worker with the fewest looks waiting.

## What it answers

| Request | Answer |
|---|---|
| `GET /health` | `status` (`ok`, `loading` or `failed`), the `model`, the `device`, and how many looks are `waiting` |
| `POST /looks` (a `picture` file, PNG or JPEG; optional `Idempotency-Key` header) | `202` with the look's `id`; `429` when too many are waiting. With a key (16 to 40 letters, digits, `-`, `_`) the look is made under it, and asking again with the same key answers that look and makes nothing: a caller whose answer was lost asks again safely. The backend sends the look's own id. |
| `GET /looks/{id}` | `waiting` (with its `position`), `running`, `done` or `failed` |
| `GET /looks/{id}/mesh` | the GLB |
| `DELETE /looks/{id}` | drops the look: the caller has stored the mesh |

Every request but `/health` needs the worker's key in `X-API-Key`.

## Settings

| Variable | Meaning | Default |
|---|---|---|
| `LOOK_ENGINE_API_KEY` | The key callers send. A worker with none serves nobody. | none |
| `LOOK_ENGINE_GENERATOR` | The model this worker runs: a module of `generators/`. A worker does not start without one. | none |
| `LOOK_ENGINE_DATA` | The folder looks are kept in. | `~/.cache/emithran-look-engine/looks` |
| `LOOK_ENGINE_MAX_WAITING` | How many looks may wait before the next is refused. | 20 |
| `LOOK_ENGINE_KEEP_HOURS` | How long a look nobody fetched is kept. | 24 |
| `LOOK_ENGINE_HOST`, `LOOK_ENGINE_PORT` | Where it listens. | `127.0.0.1`, `8300` |

## Running a worker

A worker runs on the machine itself, not in Docker: on a Mac, a container has no way to the Apple GPU.

```bash
mamba create -n look-engine python=3.11 pip
mamba run -n look-engine pip install -r requirements.txt     # plus the model's own packages
LOOK_ENGINE_API_KEY=<a long random key> LOOK_ENGINE_GENERATOR=<model> mamba run -n look-engine python main.py
```

Then, in the backend's environment: `LOOK_ENGINE_URL=http://127.0.0.1:8300` and the same key in `LOOK_ENGINE_API_KEY`.

The folder is what is true. A worker that restarts keeps the meshes already made and makes the looks whose pictures were still
waiting.

## The model

A model is one module in `generators/` with a `Generator` class: `name`, `device`, `load()` and `make(picture) -> GLB bytes`
(`generators/__init__.py`). Its code and weights are not in this repository: a worker installs them.

### `hunyuan3d` and `hunyuan3d_mini`: Hunyuan3D-2, shape only

An open image-to-3D model (Tencent, 2025) that runs on an Apple chip, an NVIDIA GPU or, slowly, a CPU, in two sizes. Only its shape
stage is used: the texture stage needs an NVIDIA-only extension, and a look is shown in one neutral material.

| `LOOK_ENGINE_GENERATOR` | Model | First download | A look on an Apple M5 | What it makes of a cast housing |
|---|---|---|---|---|
| `hunyuan3d` | Hunyuan3D-2 (1.1 B) | about 5.3 GB | 13 to 27 s | walls, bolted flange, bearing seat and mounting foot, softer than the picture in fine detail |
| `hunyuan3d_mini` | Hunyuan3D-2mini (0.6 B) | about 4.2 GB | 9 to 31 s | the overall form; inner detail rounded into lumps |

```bash
mamba run -n look-engine pip install -r requirements-hunyuan3d.txt
mamba run -n look-engine pip install --no-deps "git+https://github.com/Tencent-Hunyuan/Hunyuan3D-2@f8db63096c8282cb27354314d896feba5ba6ff8a"
LOOK_ENGINE_API_KEY=<key> LOOK_ENGINE_GENERATOR=hunyuan3d mamba run -n look-engine python main.py
```

- **First start:** it fetches its weights from Hugging Face (one copy of each file that is read; the model's own loader would fetch
  each twice) and the background remover's (176 MB). `/health` answers `loading` until then.
- **Measured on an Apple M5 with 24 GB (2026-11-29):** either model loads in about 30 s. With the small model, five pictures of our
  own reference parts scored 91 to 95 of 100 on outline overlap with the true parts; every mesh was closed and in one piece.
- **Finer settings were measured and not adopted (same machine, 2026-11-30, a cast housing):** reading the shape out at 512 cells a
  side instead of 380 gave the same shape in about 5.5 minutes instead of 15 s; the weights that are not step-distilled
  (`hunyuan3d-dit-v2-0`, 30 steps) took about 2 minutes, drew small holes a little sharper and added stray lumps, and beside a
  running worker pushed a 24 GB machine into swap. What limits the detail is the model and the picture, not these two settings.
- **Licence:** Tencent Hunyuan 3D 2.0 Community License. Free to use, but it does not apply in the European Union, the United Kingdom
  or South Korea, and a service with over a million monthly users needs a licence from Tencent. Read it before running a worker
  anywhere those limits matter.
- **Background removal** is U2-Net (Apache 2.0), asked for by name: the `rembg` library's own default model is under a non-commercial
  licence and must not be used.
- **Pinned on purpose:** `transformers` below 5 (the checkpoint's image encoder does not load on 5.x); `diffusers` 0.38 or 0.39 (the
  first without two high-severity advisories, and the last that works with the hub client `transformers` 4.x allows); and the model's
  package at one commit, installed with no dependencies of its own.

## Tests

```bash
mamba run -n look-engine pip install -r requirements-dev.txt
mamba run -n look-engine python -m pytest -q test
```

The tests use a stand-in generator (`test/shape_stub.py`) and stand-ins for the model's libraries: no model is loaded.
