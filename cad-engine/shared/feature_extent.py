from __future__ import annotations

import logging
from typing import Any, Dict, Iterable, List, Optional, Tuple

from shared import analysis_progress

logger = logging.getLogger(__name__)

_LINEAR_DEFLECTION_MM = 0.1


def _faces_by_ordinal(shape: Any) -> List[Any]:
    from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore

    faces = []
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    while exp.More():
        faces.append(topods.Face(exp.Current()))
        exp.Next()
    return faces


def _compound(faces: Iterable[Any]) -> Any:
    from OCC.Core.BRep import BRep_Builder  # type: ignore
    from OCC.Core.TopoDS import TopoDS_Compound  # type: ignore

    compound = TopoDS_Compound()
    builder = BRep_Builder()
    builder.MakeCompound(compound)
    for f in faces:
        builder.Add(compound, f)
    return compound


def _mesh(shape: Any) -> None:
    from OCC.Core.BRepMesh import BRepMesh_IncrementalMesh  # type: ignore
    BRepMesh_IncrementalMesh(shape, _LINEAR_DEFLECTION_MM, False, 0.5, True)


def faces_box(faces: Iterable[Any], meshed: bool = False) -> Optional[List[Tuple[float, Tuple[float, float, float]]]]:
    from OCC.Core.BRepBndLib import brepbndlib  # type: ignore
    from OCC.Core.Bnd import Bnd_OBB  # type: ignore

    faces = list(faces)
    if not faces:
        return None
    compound = _compound(faces)
    if not meshed:
        _mesh(compound)
    obb = Bnd_OBB()
    brepbndlib.AddOBB(compound, obb, True, True, False)
    if obb.IsVoid():
        return None
    sides = ((obb.XHSize(), obb.XDirection()), (obb.YHSize(), obb.YDirection()), (obb.ZHSize(), obb.ZDirection()))
    return sorted(((2.0 * half, (d.X(), d.Y(), d.Z())) for half, d in sides), key=lambda side: side[0], reverse=True)


def faces_extents_mm(faces: Iterable[Any], meshed: bool = False) -> Optional[List[float]]:
    box = faces_box(faces, meshed)
    return [length for length, _direction in box] if box else None


def faces_extent_mm(faces: Iterable[Any]) -> Optional[float]:
    sides = faces_extents_mm(faces)
    return sides[0] if sides else None


@analysis_progress.named("Measuring each feature")
def annotate_occurrence_extents(shape: Any, features: Iterable[Dict[str, Any]]) -> None:
    try:
        faces = _faces_by_ordinal(shape)
    except Exception as e:  # pragma: no cover - only on a broken shape
        logger.warning(f"[feature_extent] face enumeration failed: {e}")
        return
    given: set = set()
    named = [
        (occ, [i for i in (occ.get("face_ids") or []) if isinstance(i, int) and 0 <= i < len(faces)])
        for group in features for occ in group.get("occurrences", []) or []
    ]
    for done, (occ, ids) in enumerate(named):
        analysis_progress.share(done, len(named))
        if not ids:
            continue
        try:
            sides = faces_extents_mm((faces[i] for i in ids), meshed=given.issuperset(ids))
            given.update(ids)
        except Exception as e:
            logger.warning(f"[feature_extent] extent failed for faces {ids[:5]}: {e}")
            continue
        if sides and sides[0] > 0:
            occ["extent_mm"] = round(sides[0], 3)
            occ["extents_mm"] = [round(x, 3) for x in sides]
