"""
How close a built solid is to a reference solid, measured the way a person would check a model against the part.

    size        the overall size, axis by axis (the worst axis counts)
    volume      the material in the part
    area        its surface
    overlap     how much of the two bodies is the same space: shared volume over the volume of both together
    silhouette  how alike they look from the top, the front and the side: shared outline over the outline of both together

A hollow part's wall is thin, and two thin walls that follow slightly different surfaces share almost no space although the parts
look the same. So the overlap of a hollow part is measured on its outer body (the part with its hollow filled), given beside the part.

One score out of 100 puts them together (WEIGHTS). A measure scores in full when it matches and nothing once its error reaches FULL_ERROR.
A solid compared with itself scores 100. Nothing here knows how either solid was made: both are measured the same way.
"""
from __future__ import annotations

from typing import Any, Dict, Optional, Tuple

from .part_program import extents

# What a measure is worth in the score.
WEIGHTS: Dict[str, float] = {"size": 20.0, "volume": 25.0, "area": 15.0, "overlap": 20.0, "silhouette": 20.0}
# The relative error at which a measure scores nothing: 5% off in size is a different part; half the material is too.
FULL_ERROR: Dict[str, float] = {"size": 0.05, "volume": 0.5, "area": 0.5}
# What a model must meet to be called accurate: the size as stated, material and surface within 15%, the bodies and outlines alike.
ACCURATE: Dict[str, float] = {"size": 0.01, "volume": 0.15, "area": 0.15, "overlap": 0.85, "silhouette": 0.96}
VIEWS: Dict[str, Tuple[float, float, float]] = {"top": (0.0, 0.0, 1.0), "front": (0.0, 1.0, 0.0), "side": (1.0, 0.0, 0.0)}


def volume_of(shape: Any) -> float:
    from OCC.Core.BRepGProp import brepgprop  # type: ignore
    from OCC.Core.GProp import GProp_GProps  # type: ignore

    props = GProp_GProps()
    brepgprop.VolumeProperties(shape, props)
    return max(float(props.Mass()), 0.0)


def area_of(shape: Any) -> float:
    from OCC.Core.BRepGProp import brepgprop  # type: ignore
    from OCC.Core.GProp import GProp_GProps  # type: ignore

    props = GProp_GProps()
    brepgprop.SurfaceProperties(shape, props)
    return max(float(props.Mass()), 0.0)


def _relative(got: float, wanted: float) -> float:
    return abs(got - wanted) / wanted if wanted > 0 else (0.0 if got == 0 else 1.0)


def shared_volume(a: Any, b: Any) -> Optional[float]:
    """The space both bodies fill over the space either fills (1 for the same body, 0 for bodies apart). None when the kernel cannot intersect them."""
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Common  # type: ignore

    try:
        common = BRepAlgoAPI_Common(a, b)
        if not common.IsDone():
            return None
        both = volume_of(common.Shape())
    except Exception:
        return None
    either = volume_of(a) + volume_of(b) - both
    return min(max(both / either, 0.0), 1.0) if either > 0 else None


def shared_outline(a: Any, b: Any, axis: Tuple[float, float, float], deflection: float = 0.2) -> Optional[float]:
    """The outline both parts fill, seen along the axis, over the outline either fills. None when a part has no outline that way."""
    from .casting_geometry import projected_outline

    first = projected_outline(a, axis, linear_deflection=deflection)["geometry"]
    second = projected_outline(b, axis, linear_deflection=deflection)["geometry"]
    if first is None or second is None or first.is_empty or second.is_empty:
        return None
    either = first.union(second).area
    return min(max(first.intersection(second).area / either, 0.0), 1.0) if either > 0 else None


def compare(built: Any, reference: Any, built_outer: Optional[Any] = None, reference_outer: Optional[Any] = None) -> Dict[str, Any]:
    """
    The measures of `built` against `reference`, each part's own score and the score out of 100. The two stand in one frame (on
    z = 0, centred on the z axis, as part_program builds). `*_outer` are the bodies with their hollow filled, for a hollow part.
    A measure the kernel could not take is None and is left out of the score, which is then over the measures taken.
    """
    size_built, size_reference = extents(built), extents(reference)
    errors: Dict[str, Optional[float]] = {
        "size": max(_relative(got, wanted) for got, wanted in zip(size_built, size_reference)),
        "volume": _relative(volume_of(built), volume_of(reference)),
        "area": _relative(area_of(built), area_of(reference)),
    }
    views = {name: shared_outline(built, reference, axis) for name, axis in VIEWS.items()}
    seen = [value for value in views.values() if value is not None]
    alike: Dict[str, Optional[float]] = {
        "overlap": shared_volume(built_outer if built_outer is not None else built, reference_outer if reference_outer is not None else reference),
        "silhouette": sum(seen) / len(seen) if seen else None,
    }
    parts: Dict[str, Optional[float]] = {name: (None if error is None else 1.0 - min(error / FULL_ERROR[name], 1.0)) for name, error in errors.items()}
    parts.update(alike)
    taken = {name: value for name, value in parts.items() if value is not None}
    weight = sum(WEIGHTS[name] for name in taken)
    score = 100.0 * sum(WEIGHTS[name] * value for name, value in taken.items()) / weight if weight > 0 else 0.0
    accurate = all(
        (errors[name] is not None and errors[name] <= ACCURATE[name]) if name in errors else (alike[name] is not None and alike[name] >= ACCURATE[name])
        for name in ACCURATE
    )
    return {
        "size_mm": {"built": [round(v, 3) for v in size_built], "reference": [round(v, 3) for v in size_reference]},
        "volume_mm3": {"built": round(volume_of(built), 1), "reference": round(volume_of(reference), 1)},
        "area_mm2": {"built": round(area_of(built), 1), "reference": round(area_of(reference), 1)},
        "errors": {name: (None if value is None else round(value, 4)) for name, value in errors.items()},
        "overlap": None if alike["overlap"] is None else round(alike["overlap"], 4),
        "silhouette": None if alike["silhouette"] is None else round(alike["silhouette"], 4),
        "views": {name: (None if value is None else round(value, 4)) for name, value in views.items()},
        "score": round(score, 1),
        "accurate": accurate,
    }
