from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Dict

_PATH = Path(__file__).resolve().parents[2] / "shared" / "plastic_recognition_rules.json"


@lru_cache(maxsize=1)
def staged_rules() -> Dict[str, float]:
    data = json.loads(_PATH.read_text(encoding="utf-8"))
    return {k: float(v["value"]) for k, v in data["rules"].items()}
