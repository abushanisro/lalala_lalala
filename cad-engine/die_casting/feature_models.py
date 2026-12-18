from __future__ import annotations

from typing import Any, Dict, FrozenSet, Mapping

from shared.feature_vocabulary import Domain, require_feature_type

VARIANTS: Mapping[str, FrozenSet[str]] = {
    "SimpleHole": frozenset({"through", "blind"}),
    "MultiStepHole": frozenset({"stepped"}),
    "Ring": frozenset({"default"}),
    "RingedHole": frozenset({"default"}),
    "ComboVoid": frozenset({"default"}),
    "Void": frozenset({"default"}),
    "SlideBundle": frozenset({"default"}),
    "PlanarFace": frozenset({"default"}),
    "CurvedWall": frozenset({"default"}),
    "CurvedSurface": frozenset({"default"}),
    "Edge": frozenset({"default"}),
    "SharpEdge": frozenset({"default"}),
    "NotSupported": frozenset({"default"}),
}

for _t in VARIANTS:
    require_feature_type("die_casting", _t)


def die_casting_feature(
    feature_id: str, feature_type: str, variant: str, domain: Domain = "die_casting", **fields: Any,
) -> Dict[str, Any]:
    require_feature_type(domain, feature_type)
    allowed = VARIANTS.get(feature_type)
    if allowed is None or variant not in allowed:
        raise ValueError(
            f"variant {variant!r} is not valid for die-casting {feature_type} "
            f"(allowed: {sorted(allowed or [])})"
        )
    return {"id": feature_id, "feature_type": feature_type, "variant": variant, **fields}
