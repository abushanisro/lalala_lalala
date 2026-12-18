from __future__ import annotations

from gerbonara import GerberFile


class UnsupportedGerber(ValueError):
    pass


def load_gerber(name: str, data: bytes) -> GerberFile:
    text = data.decode("latin1")
    if "%FS" not in text[:8192]:
        raise UnsupportedGerber(f"{name}: has no Gerber format statement (%FS), so it is not a Gerber layer")
    try:
        return GerberFile.from_string(text, filename=name)
    except Exception as error:
        raise UnsupportedGerber(f"{name}: could not be read as a Gerber layer ({type(error).__name__})") from error


def to_mm(value: float, unit) -> float:
    return unit.convert_to("mm", value)
