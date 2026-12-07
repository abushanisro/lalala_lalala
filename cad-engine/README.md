# mithran CAD Engine

Professional STEP to STL conversion service using OpenCascade Technology (OCCT).

## Technology Stack

- **OpenCascade Technology (OCCT)** - Industry-standard CAD kernel
  - Same technology as: FreeCAD, Salome, CAD Exchanger, CATIA
  - ISO 10303 (STEP) standard compliance
  - Professional B-Rep to mesh conversion

- **FastAPI** - Modern Python web framework
- **pythonocc-core** - Python bindings for OpenCascade

## Features

- ✅ STEP/STP file parsing
- ✅ IGES/IGS file support
- ✅ High-quality mesh generation
- ✅ Binary STL export (optimized file size)
- ✅ Base64 encoding option
- ✅ Parallel mesh processing
- ✅ Comprehensive logging
- ✅ Automatic temp file cleanup
- ✅ Manufacturing feature extraction (Sheet Metal, Injection Molding, CNC/Machining) —
  see [`ARCHITECTURE.md`](./ARCHITECTURE.md) for the domain-folder layout
  (`sheet_metal/`, `injection_molding/`, `machining/`, `shared/`) and the
  verified cross-domain dependency graph
- ✅ 2D drawing/PDF title-block analysis (`drawing_analyzer.py`)
- ✅ Real-polygon 2D nesting for the Nest View feature (`sheet_metal/nesting.py`)

## API Endpoints

### `GET /`
Health check and service info

**Response:**
```json
{
  "service": "mithran CAD Engine",
  "status": "running",
  "version": "1.0.0",
  "engine": "OpenCascade Technology (OCCT)"
}
```

### `GET /health`
Detailed health check

**Response:**
```json
{
  "status": "healthy",
  "opencascade": "pythonocc-core 7.7.2",
  "capabilities": ["STEP", "IGES", "STL"]
}
```

### `POST /convert/step-to-stl`
Convert STEP file to STL (binary format)

**Request:**
- Content-Type: `multipart/form-data`
- File field: `file`
- Supported extensions: `.step`, `.stp`, `.iges`, `.igs`

**Response:**
- Content-Type: `application/octet-stream`
- Binary STL file
- Headers:
  - `X-Original-Filename`: Original file name
  - `X-Conversion-Engine`: "OpenCascade"

### `POST /convert/step-to-stl-base64`
Convert STEP file to STL and return as base64

**Request:**
- Content-Type: `multipart/form-data`
- File field: `file`

**Response:**
```json
{
  "success": true,
  "original_filename": "part.step",
  "stl_filename": "part.stl",
  "stl_size": 12345,
  "stl_base64": "..."
}
```

### `POST /convert/parasolid-to-step`
Convert a Parasolid transmit file to the STEP file every other route reads

The kernel (OpenCascade) has no Parasolid reader. The file is parsed by `parasolid-kit` (its parser only) and each solid body is
built by the engine itself (`parasolid/solid_builder.py`): one kernel surface per source surface, shared vertices and edges,
intersection curves found on their two surfaces, rolling-ball fillets laid through the ball's arcs along their spine. The STEP is
returned only when the checks in `parasolid/convert.py` pass: every face built, one valid closed solid per body, tolerances no
wider than the source's own (or 0.1 mm), and the STEP read back as the same solid.

**Request:**
- Content-Type: `multipart/form-data`
- File field: `file`
- Supported extensions: `.x_t`, `.x_b`, `.xmt_txt`, `.xmt_bin`

**Response:**
- Content-Type: `model/step`
- Header `X-Conversion-Report` (JSON): bodies, faces, volume and area (adaptive integration), the largest tolerance of the result
  and of the source, how far the built edges stray from their faces, fillets built exactly and approximated, the writing system
- `422` with `{"code", "message"}` where the file is not converted: `unreadable`, `incomplete`, `assembly`, `not_solid`,
  `unbuilt`, `not_a_solid`, `too_loose`, `surface_off`, `reread_differs`
- `501` where this build has no parser

Not read yet: assemblies of placed parts, sheet and wire bodies. A conversion takes 0.2 to 15 s and up to about 550 MB for a
5 MB file. Real files are not in the repository: run `PARASOLID_SAMPLES=/path pytest test/test_parasolid.py` on your own.

### `POST /convert/mesh-to-step`
Convert an STL mesh to the STEP file every other route reads

An STL file is triangles only: no faces, no holes, no fillets, no unit. The engine finds the part's faces again and builds its
solid (`mesh/`), so an STL part is analysed and costed exactly as a STEP part is:

1. `mesh/triangles.py` joins the triangles' corners into a closed skin, turns triangles that face the wrong way, and closes the
   slits a CAD system leaves where it cut two faces into triangles apart. A mesh that does not close has no volume and is refused.
2. `mesh/regions.py` finds the surface each group of triangles was cut from: a plane, cylinder, cone, sphere or torus. A CAD
   system places the triangles' corners on the true face, so a surface is believed only when every corner of at least three
   facets lies on it to the file's own rounding (and, where two round faces cross, to the modelling tolerance, all the way round).
   A hexagon stays six flats; a flat milled on a shaft stays a flat.
3. `mesh/freeform.py` gathers what lies on none of those (a thread's flank, a styled cover) into free-form faces, each a smooth
   surface laid through its triangles' corners; what no smooth surface passes through stays flat triangles.
4. `mesh/solid_builder.py` builds the solid: each face on its surface, bounded by the lines, circles and curves it shares with
   its neighbours. A face that comes out wrong is rebuilt more plainly, down to the flat triangles it was written as.

The STEP is returned only when the checks in `mesh/convert.py` pass: valid closed solids, each face covering what its triangles
cover, the solid's volume the mesh's own within what the triangles' flatness accounts for, and the STEP read back as the same solid.

**Request:**
- Content-Type: `multipart/form-data`
- File field: `file` (`.stl`, binary or text)
- Form field `unit` (optional): what one of the file's numbers is: `mm` (default), `cm`, `m`, `in`, `ft`. An STL file does not say.

**Response:**
- Content-Type: `model/step`
- Header `X-Conversion-Report` (JSON): the unit read, triangles, faces by kind (`plane`, `cylinder`, `cone`, `sphere`, `torus`,
  `free`), edges by kind (`line`, `circle`, `curve`, `chord`), bodies and cavities, the solid's volume and the mesh's own, the
  largest tolerance, gaps and slits closed, faces made plainer, pieces left flat
- `422` with `{"code", "message"}` where the file is not converted: `not_closed`, `free_form`, `too_many_triangles`, `too_slow`,
  `not_a_solid`, `no_volume`, `unreadable`, `reread_differs`, `unknown_unit`

A round part's solid has its true volume, not its triangles' (eight flat strips enclose 2.6 % less than the bar they were cut
from). Not rebuilt, and refused with the reason: a scanned or sculpted skin (it has no faces), a part more than 150 of whose
triangles are pieces of curved faces that cannot be rebuilt (a modelled thread: every such triangle would be counted as a face
of the part), a mesh of more than 200,000 triangles, a mesh with holes in its skin. Fewer such pieces are let through and
counted in the report (`pieces_left_flat`). A conversion takes under a second for a simple part and up to about a minute for
a part of many small curved faces. Real files are not in the repository: run `MESH_SAMPLES=/path pytest test/test_mesh_to_step.py`
on your own.

## Local Development

The engine runs in a Linux container, not natively on the host, and the same
`docker-compose.dev.yml` serves Windows, macOS and Linux. For day-to-day
start/stop/test commands see [`RUNNING.md`](./RUNNING.md); this section covers
why, and first-time setup per host.

### Why not `python main.py`

pythonocc-core, the OpenCASCADE binding, is installed from conda-forge (it is not
on pip), and conda-forge publishes version 7.7.2 for linux-64 only. The container
gives every host the same runtime, and it is the image Railway deploys.

On Windows there is a second reason:

pythonocc-core ships unsigned `.pyd` binaries. With Windows 11 Smart App Control
enforcing, Code Integrity refuses to map them into `python.exe`:

```
ImportError: DLL load failed while importing _GeomAbs:
An Application Control policy has blocked this file.
```

That is an operating-system policy block (CodeIntegrity event 3077, SAC policy
`{0283AC0F-FFF1-49AE-ADA1-8A933130CAD6}`), not a broken install. Smart App
Control exposes no allowlist or exclusion mechanism, and locally trusted or
self-signed certificates do not satisfy it, so reinstalling the conda package or
re-signing the binaries cannot fix it. The container is the supported path, and
it also makes local runs match the image Railway deploys.

### One-time host setup

#### Windows

Requires WSL2. Docker Engine runs inside the distro, so Docker Desktop is not
needed and no Windows administrator rights are required beyond WSL itself.

```powershell
wsl --install -d Ubuntu-24.04 --no-launch
wsl -d Ubuntu-24.04 -u root bash /mnt/c/Users/<you>/.../cad-engine/scripts/provision-wsl-docker.sh
wsl --shutdown
wsl -d Ubuntu-24.04 -- docker version
```

`scripts/provision-wsl-docker.sh` is idempotent: it enables systemd and drvfs
`metadata` in `/etc/wsl.conf`, creates a non-root user, and installs Docker
Engine plus the Compose plugin from Docker's official apt repository.

#### macOS and Linux

Install Docker (Docker Desktop or OrbStack on macOS; Docker Engine on Linux). Nothing
else. On **Apple Silicon**, enable Docker Desktop's "Use Rosetta for x86_64/amd64
emulation": the engine runs as linux/amd64 (the compose file pins it), under
emulation, so it is slower than on an x86 host but is the same image.

### Run

```bash
# from the cad-engine directory (on Windows: inside the WSL distro)
docker compose -f docker-compose.dev.yml up --build
# http://localhost:5055/health - also reachable from the host
```

The source tree is bind-mounted and uvicorn runs with `--reload`, so edits made
on the host take effect without a rebuild.

### Tests

`pytest` is intentionally absent from the production image. `Dockerfile.dev`
layers it (and `requirements-dev.txt`) on top of that image, so tests run
against the exact production runtime without shipping test tooling to Railway.
Build the base first, since the test image is `FROM mithran-cad-engine:dev`:

```bash
docker compose -f docker-compose.dev.yml build cad-engine
docker compose -f docker-compose.dev.yml build tests
docker compose -f docker-compose.dev.yml run --rm tests
```

## Docker Deployment

Production images are built from `Dockerfile` (miniconda3 + pythonocc-core
7.7.2). Railway builds it directly via `railway.json`; the root
`../docker-compose.yml` wires the same image into the full platform stack
alongside postgres, redis, rabbitmq, minio, backend and frontend.

### Build

```bash
docker build -t mithran-cad-engine .
```

### Run

```bash
docker run -p 5055:5055 mithran-cad-engine
```

### Full platform stack

```bash
# from the repository root, with the root .env populated
docker compose up cad-engine
```

## Conversion Pipeline

1. **STEP Parsing** - Read STEP file using `STEPControl_Reader`
2. **Shape Extraction** - Extract B-Rep geometry (`TopoDS_Shape`)
3. **Mesh Generation** - Convert to triangular mesh using `BRepMesh_IncrementalMesh`
4. **STL Export** - Write binary STL using `StlAPI_Writer`

## Performance

- Parallel mesh generation enabled
- Binary STL format (smaller than ASCII)
- Automatic temp file cleanup
- Streaming file responses

## Industry Standards

Follows CAD industry best practices:
- ISO 10303 (STEP) compliance
- STL binary format specification
- Professional mesh quality settings
- Same algorithms as commercial CAD software

## License

Professional implementation for mithran Platform.
