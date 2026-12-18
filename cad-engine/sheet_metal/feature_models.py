from __future__ import annotations

from typing import Any, Dict, FrozenSet, Mapping

from shared.feature_vocabulary import require_feature_type

VARIANTS: Mapping[str, FrozenSet[str]] = {
    "SimpleHole": frozenset({"through", "extruded", "perforated", "countersunk"}),
    "ComplexHole": frozenset({"slot"}),
    "StraightBend": frozenset({"default"}),
    "Form": frozenset({"rolled", "emboss", "drawn"}),
    "Lance": frozenset({"default"}),
    "Blank": frozenset({"default"}),
}

for _t in VARIANTS:
    require_feature_type("sheet_metal", _t)


def sheet_metal_feature(feature_id: str, feature_type: str, variant: str, **fields: Any) -> Dict[str, Any]:
    require_feature_type("sheet_metal", feature_type)
    allowed = VARIANTS.get(feature_type)
    if allowed is None or variant not in allowed:
        raise ValueError(
            f"variant {variant!r} is not valid for sheet-metal {feature_type} "
            f"(allowed: {sorted(allowed or [])})"
        )
    return {"id": feature_id, "feature_type": feature_type, "variant": variant, **fields}
