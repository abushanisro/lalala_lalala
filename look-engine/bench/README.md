# Look bench

How accurate a part's 3D model made from one picture is, measured end to end on the CAD engine's five reference parts
(`cad-engine/test/benchmark_parts.py`): the picture, the model's mesh, the solid the CAD engine rebuilds from it at the stated size,
and what the app's own analysis then finds in it. Each solid is scored on the same 0 to 100 scale the recipe route is pinned on
(`cad-engine/test/test_part_benchmark.py`), so the two routes can be compared part by part.

Run it after changing the model, its settings, or the rebuild (`cad-engine/shared/mesh_solid.py`).

## Running it

The pictures are drawn from our own reference solids; the meshes are the model's output and are never committed (its licence covers
what it makes). Keep both in a folder outside the repository.

```bash
OUT=/tmp/look-bench            # pictures/ and meshes/ go here
# 1. Pictures of the five reference parts, and their own triangles (CAD engine image)
docker run --rm -v "$PWD/cad-engine":/app:ro -v "$PWD/look-engine/bench":/bench:ro -v "$OUT/pictures":/out -w /tmp \
  --entrypoint conda mithran-cad-engine:dev run --no-capture-output -n cad-env python /bench/render_references.py /out
# 2. A mesh from each picture, by a running look worker (../README.md: "Running a worker")
LOOK_ENGINE_API_KEY=... python look-engine/bench/generate.py "$OUT/pictures" "$OUT/meshes"
# 3. The rebuilt solids: score, features, holes (CAD engine image)
docker run --rm -v "$PWD/cad-engine":/app:ro -v "$PWD/look-engine/bench":/bench:ro -v "$OUT/meshes":/meshes:ro -w /tmp \
  --entrypoint conda mithran-cad-engine:dev run --no-capture-output -n cad-env python /bench/score_solids.py /meshes
# 4. The meshes' shape at any size (pip install -r look-engine/bench/requirements-bench.txt)
python look-engine/bench/score_shape.py "$OUT/pictures" "$OUT/meshes"
```

| File | Measures |
|---|---|
| `render_references.py` | Draws each reference part as a product picture shows one, and keeps its triangles. |
| `generate.py` | Asks a worker for each look once (never again after an error: that would make a second), and keeps the mesh. |
| `score_solids.py` | Mesh health; the rebuilt solid or why it was refused; its score, size and volume against the true part; the features the analysis finds in both; each round hole against the true one. |
| `score_shape.py` | Meshy's geometry benchmark (`meshalign/`, MIT, copied unchanged): the shape at any size, 0 to 1. It sees what the rebuild refuses; it cannot see a wrong size. |
| `measures.py` | The two measures that need only numpy, tested in CI (`test/test_bench.py`). |

## Results, 2026-11-30

Hunyuan3D-2 (full size, turbo weights, `LOOK_ENGINE_GENERATOR=hunyuan3d`) on an Apple M5, one picture a part, 52 to 102 s a look.
Rebuilt with develop's `mesh_solid` at the part's true stated size.

| Part | Recipe route (pinned) | Plain block (pinned) | Picture → mesh → solid | Shape at any size (0–1) |
|---|---|---|---|---|
| Flange with a boss | 95.5 | 48.4 | **75.0**: size and volume +4.7% | 0.80 |
| Rounded block | 98.9 | 97.0 | **92.8**: size +1.1%, volume +1.9% | 0.66 |
| Lid (a shell seen from above) | 99.7 | 95.7 | **30.3**: rebuilt as a full solid, volume +974% | 0.60 |
| Tray (an open box) | 97.0 | 94.3 | refused: the mesh has 42 open edges | 0.80 |
| Mirror cap (a dome) | 50.4 | 46.1 | refused: not a stack of levels (as designed) | 0.67 |

What the app's analysis finds in the flange rebuilt from its picture is what it finds in the true part: 5 holes, 1 pocket, 1 keyway,
4 round corners and the boss wall (10 flat faces against 9). Its round holes:

| True | Found | Error | Centre off |
|---|---|---|---|
| Bore 18 mm | 16.82 mm | −6.6% | 0.02 mm |
| Four corner holes 8 mm | 7.81 to 7.84 mm | −2.0 to −2.4% | 1.4 mm |

### What it says

- **Solid, machined parts are sound.** The flange's features, and so its process and drilling, come out as the true part's. Holes are
  found where they are but a little small, the bore most (−6.6%): the model softens inner surfaces.
- **The width takes the length's scale.** With all three sides stated, the flange comes out 83.8 wide for 80 (and its corner holes
  1.4 mm out). Scaling each side to its stated length would remove most of its 4.7% error.
- **A hollow part must not be costed from its look.** A picture shows no wall and no underside: the lid comes back as a full block
  with ten times its material, and the rebuild does not refuse it. Thin-walled and hollow parts belong to the recipe route.
- **On these five simple parts the recipe route scores higher.** They are forms the recipe can draw exactly. The picture route earns
  its place on parts the recipe can only approximate (a cast housing with ribs, bosses and pockets); a reference of that kind is the
  next thing this bench needs.
