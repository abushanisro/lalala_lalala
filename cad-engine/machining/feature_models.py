from __future__ import annotations

from dataclasses import dataclass, field
from typing import Dict, FrozenSet, List, Literal, Mapping

from shared.feature_vocabulary import require_feature_type

MachiningFeatureType = Literal[
    "SimpleHole",
    "MultiStepHole",
    "Edge",
    "Ring",
    "Slot",
    "Keyway",
    "PocketV2",
    "Cutout",
    "PlanarFace",
    "CurvedWall",
    "CurvedSurface",
    "AxiGroove",
    "Flat",
]

VARIANTS: Mapping[str, FrozenSet[str]] = {
    "SimpleHole": frozenset({"through", "blind", "threaded", "cross", "pcd_pattern"}),
    "MultiStepHole": frozenset({"counterbore", "stepped"}),
    "Edge": frozenset({"countersink", "chamfer", "round"}),
    "Ring": frozenset({"outer_diameter", "groove"}),
    "Slot": frozenset({"straight", "radial", "groove", "dovetail"}),
    "Keyway": frozenset({"default"}),
    "PocketV2": frozenset({"default"}),
    "Cutout": frozenset({"default"}),
    "PlanarFace": frozenset({"default"}),
    "CurvedWall": frozenset({"default"}),
    "CurvedSurface": frozenset({"default"}),
    "AxiGroove": frozenset({"default"}),
    "Flat": frozenset({"default"}),
}

for _t in VARIANTS:
    require_feature_type("machining", _t)


@dataclass
class MachiningFeature:
    id: str
    type: MachiningFeatureType
    params: Dict
    confidence: float
    variant: str = "default"
    children: List[str] = field(default_factory=list)
    face_ids: List[int] = field(default_factory=list)

    def __post_init__(self) -> None:
        require_feature_type("machining", self.type)
        allowed = VARIANTS.get(self.type)
        if allowed is None or self.variant not in allowed:
            raise ValueError(
                f"variant {self.variant!r} is not valid for {self.type} "
                f"(allowed: {sorted(allowed or [])})"
            )


@dataclass
class MachiningFeatureTree:
    family: str
    features: List[MachiningFeature]
    extraction_version: str = "2.0"
    warnings: List[str] = field(default_factory=list)
    debug: Dict = field(default_factory=dict)
    coverage: Dict = field(default_factory=dict)
    polygon_candidates: List[Dict] = field(default_factory=list)

    def to_dict(self) -> dict:
        by_type: Dict[str, int] = {}
        by_variant: Dict[str, int] = {}
        for f in self.features:
            by_type[f.type] = by_type.get(f.type, 0) + 1
            key = f"{f.type}:{f.variant}"
            by_variant[key] = by_variant.get(key, 0) + 1
        return {
            "family": self.family,
            "features": [
                {
                    "id": f.id,
                    "type": f.type,
                    "variant": f.variant,
                    "params": f.params,
                    "confidence": round(f.confidence, 3),
                    "children": f.children,
                    "face_ids": f.face_ids,
                }
                for f in self.features
            ],
            "feature_summary": by_type,
            "variant_summary": by_variant,
            "extraction_version": self.extraction_version,
            "warnings": self.warnings,
            "debug": self.debug,
            "polygon_candidates": self.polygon_candidates,
            **({
                "face_coverage": self.coverage,
                "unclaimed_face_ids": [f["face_id"] for f in self.coverage.get("unclaimed_faces", [])],
            } if self.coverage else {}),
        }
