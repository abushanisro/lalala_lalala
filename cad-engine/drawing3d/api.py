"""The engine's route for a drawing's sheet: POST /drawing/sheet."""
from __future__ import annotations

import base64
import binascii
import logging
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from drawing3d.sheet import read_sheet

logger = logging.getLogger(__name__)
router = APIRouter()


class SheetRequest(BaseModel):
    pdfBase64: str
    page: int = Field(default=0, ge=0)


@router.post("/sheet")
def drawing_sheet(body: SheetRequest) -> dict[str, Any]:
    # A plain def, like /drawing/analyze: reading a sheet is CPU work and must not hold the event loop.
    try:
        pdf_bytes = base64.b64decode(body.pdfBase64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(422, "pdfBase64 is not base64") from exc
    try:
        return read_sheet(pdf_bytes, body.page)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
