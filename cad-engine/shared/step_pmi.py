from __future__ import annotations

import logging
import re
from typing import Any, Dict, List, Optional

from shared.error_reporting import report_failure

logger = logging.getLogger(__name__)

_TOLERANCE_ENTITY = re.compile(rb"[A-Z_]*_TOLERANCE\s*\(")

_SYMBOLS = {
    "Angularity": "angularity",
    "CircularRunout": "circular_runout",
    "Coaxiality": "coaxiality",
    "Concentricity": "concentricity",
    "Cylindricity": "cylindricity",
    "Flatness": "flatness",
    "LineProfile": "profile_of_line",
    "Parallelism": "parallelism",
    "Perpendicularity": "perpendicularity",
    "Position": "position",
    "Roundness": "circularity",
    "Straightness": "straightness",
    "SurfaceProfile": "profile_of_surface",
    "Symmetry": "symmetry",
    "TotalRunout": "total_runout",
}

_SI_PREFIX_TO_M = {
    "Exa": 1e18, "Peta": 1e15, "Tera": 1e12, "Giga": 1e9, "Mega": 1e6, "Kilo": 1e3,
    "Hecto": 1e2, "Deca": 1e1, "Deci": 1e-1, "Centi": 1e-2, "Milli": 1e-3,
    "Micro": 1e-6, "Nano": 1e-9, "Pico": 1e-12, "Femto": 1e-15, "Atto": 1e-18,
}


def _enum_name(module: Any, prefix: str, value: int) -> Optional[str]:
    for attr in dir(module):
        if attr.startswith(prefix) and getattr(module, attr) == value:
            return attr[len(prefix):]
    return None


def _as(cls, entity):
    if entity is None or not entity.IsKind(cls.__name__):
        return None
    return cls.DownCast(entity)


def _named_unit_to_mm(named_unit) -> Optional[float]:
    from OCC.Core import StepBasic

    si = _as(StepBasic.StepBasic_SiUnit, named_unit)
    if si is not None:
        if _enum_name(StepBasic, "StepBasic_sun", si.Name()) != "Metre":
            return None
        factor_m = 1.0
        if si.HasPrefix():
            prefix = _enum_name(StepBasic, "StepBasic_sp", si.Prefix())
            if prefix not in _SI_PREFIX_TO_M:
                return None
            factor_m = _SI_PREFIX_TO_M[prefix]
        return factor_m * 1000.0

    conv = _as(StepBasic.StepBasic_ConversionBasedUnit, named_unit)
    if conv is not None:
        return _measure_to_mm(conv.ConversionFactor())
    return None


def _measure_to_mm(measure) -> Optional[float]:
    if measure is None:
        return None
    named = measure.UnitComponent().NamedUnit()
    per_unit_mm = _named_unit_to_mm(named) if named is not None else None
    if per_unit_mm is None:
        return None
    return float(measure.ValueComponent()) * per_unit_mm


def _tolerance_core(entity) -> Optional[str]:
    from OCC.Core import StepDimTol

    class_name = entity.DynamicType().Name()
    m = re.fullmatch(r"StepDimTol_(\w+)Tolerance", class_name)
    if m and m.group(1) in _SYMBOLS:
        return m.group(1)
    concrete = getattr(StepDimTol, class_name, None)
    get_type = getattr(concrete, "GetToleranceType", None) if concrete is not None else None
    if get_type is None:
        return None
    value = concrete.DownCast(entity).GetToleranceType()
    name = getattr(value, "name", None) or _enum_name(StepDimTol, "StepDimTol_GTT", value)
    name = (name or "").removeprefix("StepDimTol_GTT")
    return name[: -len("Tolerance")] if name.endswith("Tolerance") else None


def _shape_aspect_name(select_obj: Any) -> Optional[str]:
    if select_obj is None or not hasattr(select_obj, "ShapeAspect"):
        return None
    aspect = select_obj.ShapeAspect()
    if aspect is None:
        return None
    try:
        return aspect.Name().ToCString()
    except Exception:
        return None


def _toleranced_face_ids(model: Any, reader: Any, tolerance_entity: Any) -> List[str]:
    from OCC.Core import StepAP242
    from OCC.Core.TopAbs import TopAbs_FACE
    from shared.stable_face_id import compute_stable_face_id

    target_name = _shape_aspect_name(tolerance_entity.TolerancedShapeAspect())
    if not target_name:
        return []

    matches = 0
    resolved_giu = None
    for i in range(1, model.NbEntities() + 1):
        giu = _as(StepAP242.StepAP242_GeometricItemSpecificUsage, model.Value(i))
        if giu is None:
            continue
        if _shape_aspect_name(giu.Definition()) == target_name:
            matches += 1
            resolved_giu = giu
    if matches != 1 or resolved_giu is None:
        return []

    tr = reader.WS().TransferReader()
    face_ids: List[str] = []
    for k in range(1, resolved_giu.NbIdentifiedItem() + 1):
        item = resolved_giu.IdentifiedItemValue(k)
        if item is None:
            continue
        tr.TransferOne(item)
        shape = tr.ShapeResult(item)
        if shape is None or shape.IsNull() or shape.ShapeType() != TopAbs_FACE:
            continue
        face_ids.append(compute_stable_face_id(shape))
    return face_ids


def read_step_gdt(step_path: str) -> Dict[str, Any]:
    with open(step_path, "rb") as fh:
        raw = fh.read()
    if not _TOLERANCE_ENTITY.search(raw) and b"DIMENSIONAL_SIZE" not in raw:
        return {"status": "no_tolerance_entities", "gdt_callouts": [], "unresolved": []}
    result = _read_step_gdt_entities(step_path, raw)
    try:
        from shared.step_pmi_dimensions import build_pmi_items, read_step_dimensions
        extra = read_step_dimensions(raw.decode("latin-1"))
        result["dimensions"] = extra["dimensions"]
        result["datums"] = extra["datums"]
        result["presentation_only"] = extra["presentation_only"]
        result["items"] = build_pmi_items(result.get("gdt_callouts", []), extra)
        from shared.step_pmi_graphics import read_step_pmi_graphics
        drawn = read_step_pmi_graphics(raw.decode("latin-1"))
        result["graphics"] = drawn["graphics"]
        result["unresolved"] = list(result.get("unresolved", [])) + drawn["unresolved"]
        result["unresolved"] = list(result.get("unresolved", [])) + extra["unresolved"]
    except Exception:
        result["unresolved"] = list(result.get("unresolved", [])) + [f"dimensions: {report_failure('Reading the dimensions', logger)}"]
    return result


def _read_step_gdt_entities(step_path: str, raw: bytes) -> Dict[str, Any]:
    if not _TOLERANCE_ENTITY.search(raw):
        return {"status": "read", "gdt_callouts": [], "unresolved": []}

    try:
        from OCC.Core.IFSelect import IFSelect_RetDone
        from OCC.Core.STEPControl import STEPControl_Reader
        from OCC.Core import StepDimTol

        reader = STEPControl_Reader()
        if reader.ReadFile(step_path) != IFSelect_RetDone:
            return {"status": "error", "gdt_callouts": [], "unresolved": ["STEP entity model read failed"]}
        reader.TransferRoots()
        model = reader.StepModel()

        callouts: List[Dict[str, Any]] = []
        unresolved: List[str] = []
        for i in range(1, model.NbEntities() + 1):
            tol = _as(StepDimTol.StepDimTol_GeometricTolerance, model.Value(i))
            if tol is None:
                continue
            core = _tolerance_core(model.Value(i))
            symbol = _SYMBOLS.get(core or "")
            if symbol is None:
                unresolved.append(f"#{i} {tol.DynamicType().Name()}: tolerance type not identified")
                continue
            magnitude_mm = _measure_to_mm(tol.Magnitude())
            if magnitude_mm is None or magnitude_mm <= 0:
                unresolved.append(f"#{i} {symbol}: magnitude unit not a resolvable length unit")
                continue
            try:
                face_ids = _toleranced_face_ids(model, reader, tol)
            except Exception as exc:
                logger.warning(f"[step_pmi] #{i} {symbol}: face resolution failed: {exc}")
                face_ids = []
            callouts.append({
                "type": symbol, "tolerance": round(magnitude_mm, 6), "face_ids": face_ids,
                "name": tol.Name().ToCString() if tol.Name() is not None else None,
            })
        return {"status": "read", "gdt_callouts": callouts, "unresolved": unresolved}
    except Exception:
        return {"status": "error", "gdt_callouts": [], "unresolved": [report_failure("Reading the GD&T", logger)]}
