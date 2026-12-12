"""The reconstruction's entry point: a PDF drawing in, a status and (when one was built) a solid out.

Statuses:
  verified      every printed dimension measures exactly on the solid, every line of the views matches, no size taken
                from the sheet's scale: it may be costed as the part's model
  needs_review  a solid was built, but something did not check out or was not on the sheet: an engineer decides
  not_built     no solid (the drawing is not of a part this can build, or a step failed)
  not_vector    the PDF has no text or lines to read (a scan, or text turned into outlines)

The stages (sheet extraction, interpretation, solve and build, verification) are added one pull request at a time.
Sheet extraction (sheet.py) is built: it tells `not_vector` from a sheet that can be read. Until the other stages
exist every readable drawing is `not_built`, which the benchmark counts as such and never as a wrong model.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Optional

from drawing3d.sheet import read_sheet

STATUSES = ("verified", "needs_review", "not_built", "not_vector")
PIPELINE_VERSION = "d3_v1"


@dataclass
class Reconstruction:
    status: str
    reason: str
    shape: Optional[Any] = None  # TopoDS_Shape when a solid was built
    checks: list[dict[str, Any]] = field(default_factory=list)  # one per printed dimension: {"token", "ok", ...}
    version: str = PIPELINE_VERSION

    def __post_init__(self) -> None:
        if self.status not in STATUSES:
            raise ValueError(f"unknown status {self.status!r}")
        if self.status in ("verified", "needs_review") and self.shape is None:
            raise ValueError(f"a {self.status} reconstruction carries its solid")


def reconstruct(pdf_bytes: bytes) -> Reconstruction:
    """The drawing rebuilt as a solid, with its status. The sheet is read (stage 1); the stages that interpret it,
    build the solid and verify it are not built yet, so nothing is reconstructed."""
    try:
        sheet = read_sheet(pdf_bytes)
    except ValueError:
        return Reconstruction("not_built", "the file is not a PDF that can be read")
    if sheet["status"] == "not_vector":
        return Reconstruction("not_vector", sheet["reason"])
    return Reconstruction("not_built", "the sheet is read; the stages that build its solid are not built yet")
