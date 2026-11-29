"""The Hunyuan3D-2 generators' own rules, with the model and its libraries stood in for: no weights are read."""
import io
import sys
import types

import numpy as np
import pytest
from PIL import Image

from glb import glb_problem


def stood_in(monkeypatch, tmp_path, name):
    """The named generator with stand-ins for torch, the model's package, the weights' host and the background remover; `seen` records what they were asked."""
    seen = {"sessions": [], "removed": 0, "pipeline": None, "calls": [], "fetched": []}
    monkeypatch.setenv("HY3DGEN_MODELS", str(tmp_path / "models"))

    hub = types.ModuleType("huggingface_hub")

    def snapshot_download(repo_id, allow_patterns):
        seen["fetched"].append({"repo_id": repo_id, "allow_patterns": allow_patterns})
        for pattern in allow_patterns:
            (tmp_path / "hub" / pattern).parent.mkdir(parents=True, exist_ok=True)
            (tmp_path / "hub" / pattern).write_text("weights")
        return str(tmp_path / "hub")

    hub.snapshot_download = snapshot_download

    torch = types.ModuleType("torch")
    torch.float16, torch.float32 = "half", "whole"
    torch.cuda = types.SimpleNamespace(is_available=lambda: False)
    torch.backends = types.SimpleNamespace(mps=types.SimpleNamespace(is_available=lambda: True))
    torch.manual_seed = lambda seed: f"seed {seed}"

    class Mesh:
        vertices = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]], dtype=float)
        faces = np.array([[0, 2, 1], [0, 1, 3], [1, 2, 3], [0, 3, 2]])

    class Pipeline:
        @classmethod
        def from_pretrained(cls, repository, **options):
            seen["pipeline"] = {"repository": repository, **options}
            return cls()

        def enable_flashvdm(self, **options):
            seen["pipeline"]["flashvdm"] = options

        def __call__(self, **options):
            seen["calls"].append(options)
            return [Mesh()]

    same = lambda mesh, **_: mesh  # noqa: E731
    shapegen = types.ModuleType("hy3dgen.shapegen")
    shapegen.Hunyuan3DDiTFlowMatchingPipeline = Pipeline
    shapegen.FloaterRemover = shapegen.DegenerateFaceRemover = shapegen.FaceReducer = lambda: same
    package = types.ModuleType("hy3dgen")
    package.shapegen = shapegen

    rembg = types.ModuleType("rembg")
    rembg.new_session = lambda name=None: seen["sessions"].append(name) or f"session {name}"

    def remove(picture, session=None, bgcolor=None):
        seen["removed"] += 1
        return picture.convert("RGBA")

    rembg.remove = remove
    for module_name, module in (("torch", torch), ("hy3dgen", package), ("hy3dgen.shapegen", shapegen), ("rembg", rembg), ("huggingface_hub", hub)):
        monkeypatch.setitem(sys.modules, module_name, module)
    for module_name in ("generators.hunyuan3d_mini", "generators.hunyuan3d"):
        monkeypatch.delitem(sys.modules, module_name, raising=False)
    from generators import generator_named

    made = generator_named(name)
    made.load()
    return made, seen


@pytest.fixture()
def generator(monkeypatch, tmp_path):
    return stood_in(monkeypatch, tmp_path, "hunyuan3d_mini")


def test_it_runs_on_the_apple_gpu_in_half_precision_with_the_fast_weights(generator):
    made, seen = generator
    assert made.name == "Hunyuan3D-2mini" and made.device == "mps"
    assert seen["pipeline"] == {"repository": "tencent/Hunyuan3D-2mini", "subfolder": "hunyuan3d-dit-v2-mini-turbo", "use_safetensors": True, "device": "mps", "dtype": "half", "flashvdm": {"mc_algo": "mc"}}


def test_only_the_weights_that_are_read_are_fetched_and_put_where_the_model_looks(generator, tmp_path):
    # the model's own loader would fetch every file of a folder: each weight twice, in two formats
    _, seen = generator
    assert seen["fetched"] == [{"repo_id": "tencent/Hunyuan3D-2mini", "allow_patterns": [
        "hunyuan3d-dit-v2-mini-turbo/config.yaml", "hunyuan3d-dit-v2-mini-turbo/model.fp16.safetensors",
        "hunyuan3d-vae-v2-mini-turbo/config.yaml", "hunyuan3d-vae-v2-mini-turbo/model.fp16.safetensors"]}]
    home = tmp_path / "models" / "tencent" / "Hunyuan3D-2mini"
    assert sorted(path.name for path in home.iterdir()) == ["hunyuan3d-dit-v2-mini-turbo", "hunyuan3d-vae-v2-mini-turbo"]
    assert (home / "hunyuan3d-dit-v2-mini-turbo" / "model.fp16.safetensors").read_text() == "weights"


def test_the_full_size_model_is_the_same_generator_with_its_own_weights(monkeypatch, tmp_path):
    made, seen = stood_in(monkeypatch, tmp_path, "hunyuan3d")
    assert made.name == "Hunyuan3D-2"
    assert seen["pipeline"]["repository"] == "tencent/Hunyuan3D-2" and seen["pipeline"]["subfolder"] == "hunyuan3d-dit-v2-0-turbo"
    assert seen["fetched"][0]["repo_id"] == "tencent/Hunyuan3D-2" and "hunyuan3d-vae-v2-0-turbo/model.fp16.safetensors" in seen["fetched"][0]["allow_patterns"]
    assert seen["sessions"] == ["u2net"]
    assert glb_problem(made.make(Image.new("RGB", (640, 480), (200, 60, 40)))) is None


def test_the_background_remover_is_named_and_never_the_library_default(generator):
    # The library's own default is a model under a non-commercial licence: U2-Net (Apache 2.0) is asked for by name.
    _, seen = generator
    assert seen["sessions"] == ["u2net"]


def test_a_picture_becomes_a_whole_glb_with_normals_and_the_same_picture_the_same_look(generator):
    made, seen = generator
    mesh = made.make(Image.new("RGB", (640, 480), (200, 60, 40)))
    assert glb_problem(mesh) is None and b'"NORMAL"' in mesh
    assert seen["removed"] == 1
    call = seen["calls"][0]
    assert call["num_inference_steps"] == 5 and call["output_type"] == "trimesh" and call["generator"] == "seed 1234"
    assert made.make(Image.new("RGB", (640, 480), (200, 60, 40))) == mesh


def test_a_picture_that_already_has_its_background_cut_out_is_taken_as_it_is(generator):
    made, seen = generator
    cut = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    cut.paste((200, 60, 40, 255), (16, 16, 48, 48))
    made.make(cut)
    assert seen["removed"] == 0
    whole = io.BytesIO()
    Image.new("RGBA", (64, 64), (200, 60, 40, 255)).save(whole, "PNG")      # see-through nowhere: it has a background
    made.make(Image.open(io.BytesIO(whole.getvalue())))
    assert seen["removed"] == 1


def test_it_makes_nothing_before_it_is_loaded(monkeypatch, generator):
    made, _ = generator
    made._pipeline = None
    with pytest.raises(RuntimeError, match="not loaded"):
        made.make(Image.new("RGB", (64, 64)))
