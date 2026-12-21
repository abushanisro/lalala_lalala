from __future__ import annotations

import base64
import binascii
import logging
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from drawing3d.document import classify
from drawing3d.dxf_flat import dxf_flat
from drawing3d.flat_pattern import flat_patterns
from drawing3d.pictures import sheet_pictures
from drawing3d.sheet import read_sheet

logger = logging.getLogger(__name__)
router = APIRouter()


class SheetRequest(BaseModel):
    pdfBase64: str
    page: int = Field(default=0, ge=0)


@router.post("/sheet")
def drawing_sheet(body: SheetRequest) -> dict[str, Any]:
    try:
        pdf_bytes = base64.b64decode(body.pdfBase64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(422, "pdfBase64 is not base64") from exc
    try:
        return read_sheet(pdf_bytes, body.page)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


class DocumentRequest(BaseModel):
    pdfBase64: str


@router.post("/document")
def drawing_document(body: DocumentRequest) -> dict[str, Any]:
    try:
        pdf_bytes = base64.b64decode(body.pdfBase64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(422, "pdfBase64 is not base64") from exc
    try:
        return classify(pdf_bytes)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


class PicturesRequest(BaseModel):
    pdfBase64: str
    page: int = Field(ge=1)
    maxEdgePx: int = Field(ge=256, le=8192)
    maxPixels: int = Field(ge=65_536, le=40_000_000)
    maxTiles: int = Field(ge=1, le=40)


@router.post("/pictures")
def drawing_pictures(body: PicturesRequest) -> dict[str, Any]:
    try:
        pdf_bytes = base64.b64decode(body.pdfBase64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(422, "pdfBase64 is not base64") from exc
    try:
        return sheet_pictures(pdf_bytes, body.page, max_edge_px=body.maxEdgePx, max_pixels=body.maxPixels, max_tiles=body.maxTiles)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


class FlatPatternRequest(BaseModel):
    pdfBase64: str


@router.post("/flat-pattern")
def drawing_flat_pattern(body: FlatPatternRequest) -> dict[str, Any]:
    try:
        pdf_bytes = base64.b64decode(body.pdfBase64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(422, "pdfBase64 is not base64") from exc
    try:
        return flat_patterns(pdf_bytes)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


class DxfFlatRequest(BaseModel):
    dxfBase64: str = Field(max_length=42 * 1024 * 1024)


@router.post("/dxf-flat")
def drawing_dxf_flat(body: DxfFlatRequest) -> dict[str, Any]:
    try:
        dxf_bytes = base64.b64decode(body.dxfBase64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(422, "dxfBase64 is not base64") from exc
    try:
        return dxf_flat(dxf_bytes)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
