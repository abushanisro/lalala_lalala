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

## Results

Hunyuan3D-2 (full size, turbo weights, `LOOK_ENGINE_GENERATOR=hunyuan3d`) on an Apple M5, one picture a part, 52 to 102 s a look. The
same five meshes rebuilt with `mesh_solid` at each part's true stated size, before and after #959 (each side scaled to its own stated
length, round holes kept round).

| Part | Recipe route (pinned) | Plain block (pinned) | Picture → mesh → solid, before #959 | After #959 | Shape at any size (0–1) |
|---|---|---|---|---|---|
| Flange with a boss | 95.5 | 48.4 | 75.0: size and volume +4.7% | **97.5**: size +0.1%, volume +1.1% | 0.80 |
| Rounded block | 98.9 | 97.0 | 92.8: size +1.1%, volume +1.9% | **98.5**: size 0%, volume +0.8% | 0.66 |
| Lid (a shell seen from above) | 99.7 | 95.7 | 30.3: rebuilt as a full solid, volume +974% | 50.0: still a full solid, volume +919% | 0.60 |
| Tray (an open box) | 97.0 | 94.3 | refused: the mesh has 42 open edges | refused | 0.80 |
| Mirror cap (a dome) | 50.4 | 46.1 | refused: not a stack of levels (as designed) | refused | 0.67 |

What the app's analysis finds in the flange rebuilt from its picture is what it finds in the true part: 5 holes, 1 pocket, 1 keyway,
4 round corners and the boss wall (10 flat faces against 9). Its round holes, after #959:

| True | Found | Error | Centre off |
|---|---|---|---|
| Bore 18 mm | 16.82 mm | −6.6% | 0.02 mm |
| Four corner holes 8 mm | 7.81 to 7.84 mm | −2.0 to −2.4% | 0.74 to 0.80 mm (was 1.4) |

### What it says

- **Solid, machined parts are now as accurate as the recipe route.** The flange (97.5 against the recipe's 95.5) and the rounded block
  (98.5 against 98.9) come out at their stated size, with the true part's features, and so its process and drilling. Holes are found
  where they are but a little small, the bore most (−6.6%): the model softens inner surfaces.
- **A hollow part must not be costed from its look.** A picture shows no wall and no underside: the lid is still rebuilt as a full
  block with about ten times its material (its score rose only because its outside size is now exact). The rebuild does not refuse it;
  the chat keeps hollow and thin-walled parts on the recipe route (#956).
- **Open meshes and domes are refused,** as designed: the tray's mesh has gaps, and the cap is not a stack of levels.
- **The picture route earns most on parts the recipe can only approximate** (a cast housing with ribs, bosses and pockets); a reference
  of that kind is the next thing this bench needs.
