from typing import Dict, FrozenSet

SHEET_METAL = "sheet_metal"
MILLED = "milled"
TURNED = "turned"
MILL_TURN = "mill_turn"
PLASTIC_MOLDED = "plastic_molded"
DIE_CAST = "die_cast"
SAND_CAST = "sand_cast"
INVESTMENT_CAST = "investment_cast"
FORGED = "forged"
POWDER_METAL = "powder_metal"
COMPOSITE = "composite"
ADDITIVE = "additive"
BAR_TUBE = "bar_tube"
ROTO_BLOW = "roto_blow"
PCB = "pcb"

ALL_FAMILIES: FrozenSet[str] = frozenset({
    SHEET_METAL, MILLED, TURNED, MILL_TURN, PLASTIC_MOLDED, DIE_CAST, SAND_CAST, INVESTMENT_CAST, FORGED, POWDER_METAL, COMPOSITE, ADDITIVE, BAR_TUBE,
    ROTO_BLOW, PCB,
})

TWO_MODEL_HINT = "two_model"

MACHINED_HINT = "machined"

MACHINED_HINTS: FrozenSet[str] = frozenset({TWO_MODEL_HINT, MACHINED_HINT})

DIE_DIRECTION_FAMILIES: FrozenSet[str] = frozenset({FORGED, POWDER_METAL})

CASTING_FAMILY_DOMAIN: Dict[str, str] = {
    DIE_CAST: "die_casting",
    SAND_CAST: "sand_casting",
    INVESTMENT_CAST: "investment_casting",
}

MACHINING_FAMILIES: FrozenSet[str] = frozenset({MILLED, TURNED, MILL_TURN})

TURNED_FAMILIES: FrozenSet[str] = frozenset({TURNED, MILL_TURN})
