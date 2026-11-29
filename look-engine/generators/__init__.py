"""
The models a worker can make a look with. Each is one module with a `Generator` class:

    name      what the look is said to be made by (kept with every look)
    device    where it runs: "mps" (an Apple chip), "cuda" (an NVIDIA GPU) or "cpu"
    load()    reads the weights once, when the worker starts
    make(picture)  a PIL picture in, GLB bytes out

A worker runs one of them, named by LOOK_ENGINE_GENERATOR. Another open model is one more module here.
"""
import importlib
from typing import Protocol

from PIL import Image


class Generator(Protocol):
    name: str
    device: str

    def load(self) -> None: ...

    def make(self, picture: Image.Image) -> bytes: ...


def generator_named(name: str) -> Generator:
    if not name.replace("_", "").isalnum():
        raise ValueError(f"LOOK_ENGINE_GENERATOR: {name!r} is not a generator")
    try:
        module = importlib.import_module(f"generators.{name}")
    except ModuleNotFoundError as missing:
        if missing.name == f"generators.{name}":
            raise ValueError(f"LOOK_ENGINE_GENERATOR: {name!r} is not a generator") from None
        raise
    return module.Generator()
