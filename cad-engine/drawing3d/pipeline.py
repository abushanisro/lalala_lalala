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
    shape: Optional[Any] = None
    checks: list[dict[str, Any]] = field(default_factory=list)
    version: str = PIPELINE_VERSION

    def __post_init__(self) -> None:
        if self.status not in STATUSES:
            raise ValueError(f"unknown status {self.status!r}")
        if self.status in ("verified", "needs_review") and self.shape is None:
            raise ValueError(f"a {self.status} reconstruction carries its solid")


def reconstruct(pdf_bytes: bytes) -> Reconstruction:
    try:
        sheet = read_sheet(pdf_bytes)
    except ValueError:
        return Reconstruction("not_built", "the file is not a PDF that can be read")
    if sheet["status"] == "not_vector":
        return Reconstruction("not_vector", sheet["reason"])
    return Reconstruction("not_built", "the sheet is read; the stages that build its solid are not built yet")
