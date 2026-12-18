from __future__ import annotations

import base64
from typing import Any, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from drawing3d.build import NotBuilt, build, write_step
from drawing3d.verify import verify

router = APIRouter()


class BuildRequest(BaseModel):
    sheet: dict[str, Any]
    interpretation: dict[str, Any]
    name: str = "part"
    densityGCm3: Optional[float] = Field(default=None, gt=0, lt=30)


@router.post("/build")
def drawing_build(body: BuildRequest) -> dict[str, Any]:
    """The body as STEP with its evidence (every grid line and the printed tokens it was solved from), its flags and its
    verification against the sheet (stage 4). `status` is the verifier's: `verified` only when every line of the views
    and every printed size checks out on the solid. 422 with the engine's own sentence when the drawing gives no body
    that can be built."""
    try:
        built = build(body.sheet, body.interpretation)
        step = write_step(built.shape, body.name)
    except NotBuilt as refused:
        raise HTTPException(422, str(refused)) from None
    verdict = verify(built.shape, body.sheet, body.interpretation, built.coordinates, body.densityGCm3)
    return {
        "version": built.version, "status": verdict.status, "reason": verdict.reason, "kind": built.kind,
        "verification": verdict.as_dict(),
        "flags": built.flags, "coordinates": built.coordinates, "measured": built.measured, "units": verdict.units,
        "stepBase64": base64.b64encode(step).decode("ascii"),
    }
