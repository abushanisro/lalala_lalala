"""
Hunyuan3D-2mini, shape only: an open image-to-3D model (Tencent, 2025) that runs on an Apple chip, an NVIDIA GPU or, slowly, a CPU.

It makes the part's outer shape as a triangle mesh. The texture stage is not used: it needs an NVIDIA-only extension, and a look is
shown in one neutral material anyway.

The model's code and weights are not in this repository. A worker that runs it installs the model's own package, `hy3dgen`, from
its repository (README.md: "The model"), and the weights are fetched from Hugging Face the first time the worker starts.

Licence: Tencent Hunyuan 3D 2.0 Community License. Free to use, but it does not apply in the European Union, the United Kingdom or
South Korea, and a service with over a million monthly users needs a licence from Tencent. Read it before running a worker anywhere
those limits matter.
"""
import os

# An operation the Apple GPU does not have falls back to the CPU instead of stopping the look. Set before torch is loaded.
os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")

from PIL import Image  # noqa: E402

from glb import vertex_normals, write_glb  # noqa: E402

STEPS = 5
# How finely the shape is read out: 380 cells a side shows a hole of a few millimetres in a part of a few hundred.
OCTREE = 380
# A look is turned in a browser: more triangles than this only make it slow.
MOST_FACES = 300_000


def _device() -> str:
    import torch

    if torch.cuda.is_available():
        return "cuda"
    if torch.backends.mps.is_available():
        return "mps"
    return "cpu"


class Generator:
    name = "Hunyuan3D-2mini"
    # Where the weights are published, and the folders of the two that are read: the step-distilled shape model (five steps instead
    # of fifty, for a mesh of the same kind) and the decoder that reads the mesh out of it.
    REPOSITORY = "tencent/Hunyuan3D-2mini"
    WEIGHTS = "hunyuan3d-dit-v2-mini-turbo"
    DECODER = "hunyuan3d-vae-v2-mini-turbo"

    def __init__(self) -> None:
        self.device = _device()
        self._pipeline = None
        self._cut_out = None

    def _fetch(self) -> None:
        """
        Fetches the weight files the shape stage reads, one copy of each, and puts them where the model's own loader looks first.
        Left to itself that loader fetches every file of a folder, which is each weight twice in two formats: twice the download.
        """
        from huggingface_hub import snapshot_download

        folders = (self.WEIGHTS, self.DECODER)
        fetched = snapshot_download(repo_id=self.REPOSITORY, allow_patterns=[f"{folder}/{name}" for folder in folders for name in ("config.yaml", "model.fp16.safetensors")])
        home = os.path.expanduser(os.path.join(os.environ.get("HY3DGEN_MODELS", "~/.cache/hy3dgen"), self.REPOSITORY))
        os.makedirs(home, exist_ok=True)
        for folder in folders:
            if not os.path.lexists(os.path.join(home, folder)):
                os.symlink(os.path.join(fetched, folder), os.path.join(home, folder))

    def load(self) -> None:
        import torch
        from hy3dgen.shapegen import Hunyuan3DDiTFlowMatchingPipeline
        from rembg import new_session

        self._fetch()

        # Half precision on a GPU (NVIDIA or Apple: the weights are published in it, and both compute it well); whole on a CPU.
        precision = torch.float32 if self.device == "cpu" else torch.float16
        self._pipeline = Hunyuan3DDiTFlowMatchingPipeline.from_pretrained(self.REPOSITORY, subfolder=self.WEIGHTS, use_safetensors=True, device=self.device, dtype=precision)
        self._pipeline.enable_flashvdm(mc_algo="mc")
        # U2-Net (Apache 2.0), named outright: the library's own default is a model whose licence is non-commercial.
        self._cut_out = new_session("u2net")

    def make(self, picture: Image.Image) -> bytes:
        import numpy as np
        import torch
        from hy3dgen.shapegen import DegenerateFaceRemover, FaceReducer, FloaterRemover
        from rembg import remove

        if self._pipeline is None or self._cut_out is None:
            raise RuntimeError("the model is not loaded")
        # The model wants the part alone: a picture with no see-through background has its background taken out.
        alone = picture if picture.mode == "RGBA" and picture.getextrema()[3][0] < 255 else remove(picture.convert("RGB"), session=self._cut_out, bgcolor=[255, 255, 255, 0])
        # The same picture gives the same look: the noise the shape starts from is fixed.
        mesh = self._pipeline(image=alone, num_inference_steps=STEPS, octree_resolution=OCTREE, num_chunks=20000, generator=torch.manual_seed(1234), output_type="trimesh")[0]
        mesh = FloaterRemover()(mesh)            # bits that hang in the air beside the part
        mesh = DegenerateFaceRemover()(mesh)
        mesh = FaceReducer()(mesh, max_facenum=MOST_FACES)
        vertices, faces = np.asarray(mesh.vertices, dtype=np.float64), np.asarray(mesh.faces, dtype=np.int64)
        return write_glb(vertices, faces, vertex_normals(vertices, faces))
