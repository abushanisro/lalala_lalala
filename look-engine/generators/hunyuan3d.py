"""
Hunyuan3D-2, shape only: the full-size sibling of Hunyuan3D-2mini (generators/hunyuan3d_mini.py), run the same way.

It reads more of a picture into the shape: on a cast housing it keeps the walls, the bolted flange and the bearing seat that the small
model rounds into one lump. It takes about the same time a look on an Apple chip, more memory, and a larger first download (about
5.3 GB). Same licence and the same limits as the small model.
"""
from generators.hunyuan3d_mini import Generator as Small


class Generator(Small):
    name = "Hunyuan3D-2"
    REPOSITORY = "tencent/Hunyuan3D-2"
    WEIGHTS = "hunyuan3d-dit-v2-0-turbo"
    DECODER = "hunyuan3d-vae-v2-0-turbo"
