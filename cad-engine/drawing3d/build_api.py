"""The engine's route for building a part's body from its read and interpreted sheet: POST /drawing/build."""
from __future__ import annotations

import base64
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from drawing3d.build import NotBuilt, build, write_step

router = APIRouter()


class BuildRequest(BaseModel):
    sheet: dict[str, Any]            # POST /drawing/sheet's answer (sheet_v1)
    interpretation: dict[str, Any]   # the backend's checked interpretation of that sheet (d3i_1)
    name: str = "part"


@router.post("/build")
def drawing_build(body: BuildRequest) -> dict[str, Any]:
    """The body as STEP with its evidence (every grid line and the printed tokens it was solved from) and its flags.
    422 with the engine's own sentence when the drawing gives no body that can be built."""
    # A plain def: building is CPU work and must not hold the event loop.
    try:
        built = build(body.sheet, body.interpretation)
        step = write_step(built.shape, body.name)
    except NotBuilt as refused:
        raise HTTPException(422, str(refused)) from None
    return {
        "version": built.version, "status": built.status, "reason": built.reason, "kind": built.kind,
        "flags": built.flags, "coordinates": built.coordinates, "measured": built.measured,
        "stepBase64": base64.b64encode(step).decode("ascii"),
    }
