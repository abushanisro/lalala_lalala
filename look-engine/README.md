# Look engine

Makes a 3D mesh (GLB) of a part from one picture of it, with an open image-to-3D model on a machine of our own.

- **No fee per look, and the picture stays with us.** Nothing is sent to an outside service.
- **A look is a picture in three dimensions, not a measurement.** It has no real size and its hidden side is invented. Nothing that
  costs a part reads it.
- **A worker makes one look at a time.** The model holds the machine's whole GPU while it works, so the other looks wait their turn.
  More looks an hour means more workers.

The backend is the only caller (`backend/src/modules/look-models`). It names the workers in `LOOK_ENGINE_URL` (comma separated) and
sends each new look to the worker with the fewest looks waiting.

## What it answers

| Request | Answer |
|---|---|
| `GET /health` | `status` (`ok`, `loading` or `failed`), the `model`, the `device`, and how many looks are `waiting` |
| `POST /looks` (a `picture` file, PNG or JPEG) | `202` with the look's `id`; `429` when too many are waiting |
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
(`generators/__init__.py`). None is in the repository yet: a worker cannot be started until one is added.

## Tests

```bash
mamba run -n look-engine pip install -r requirements-dev.txt
mamba run -n look-engine python -m pytest -q test
```

The tests use a stand-in generator (`test/shape_stub.py`) and load no model.
