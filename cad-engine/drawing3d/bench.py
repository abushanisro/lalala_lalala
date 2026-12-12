"""The benchmark: drawings whose part has its own CAD model, rebuilt and judged against that model.

A case is a PDF drawing, the part's STEP model and its scope: `prismatic` or `turned` (what the pipeline is meant to
build and verify) or `out_of_scope` (castings, free-form, sheet metal, scans: never to be verified). A folder of cases
holds a `cases.json`:

    [{"name": "bracket", "pdf": "bracket.pdf", "step": "bracket.step", "scope": "prismatic"}, ...]

with paths relative to the folder. Real customer drawings are never in the repository: point DRAWING3D_BENCH at a
folder of them (see scripts/drawing3d_bench.py); the tests build their own cases.

The gate: a case is a FALSE VERIFIED when the pipeline says `verified` and its solid is not the reference solid
(compare.py). The benchmark passes only with none, and an out-of-scope case must never be `verified` at all.
"""
from __future__ import annotations

import json
import os
import time
from dataclasses import dataclass
from typing import Any, Callable, Optional

from drawing3d.compare import DEFAULT_TOLERANCE_MM, compare
from drawing3d.pipeline import STATUSES, Reconstruction

SCOPES = ("prismatic", "turned", "out_of_scope")


@dataclass(frozen=True)
class Case:
    name: str
    pdf: str
    step: str
    scope: str


def load_cases(folder: str) -> list[Case]:
    with open(os.path.join(folder, "cases.json"), encoding="utf-8") as f:
        rows = json.load(f)
    cases = []
    for row in rows:
        scope = row.get("scope", "")
        if scope not in SCOPES:
            raise ValueError(f"case {row.get('name')!r}: scope must be one of {SCOPES}, not {scope!r}")
        cases.append(Case(row["name"], os.path.join(folder, row["pdf"]), os.path.join(folder, row["step"]), scope))
    return cases


def read_step(path: str) -> Any:
    from shared.services import StepReader

    return StepReader().read(path)


def run_case(case: Case, reconstruct: Callable[[bytes], Reconstruction], reference: Optional[Any] = None,
             tolerance_mm: float = DEFAULT_TOLERANCE_MM) -> dict[str, Any]:
    started = time.monotonic()
    with open(case.pdf, "rb") as f:
        result = reconstruct(f.read())
    row: dict[str, Any] = {
        "name": case.name, "scope": case.scope, "status": result.status, "reason": result.reason,
        "version": result.version, "seconds": None, "comparison": None, "false_verified": False,
        "dimensions_checked": len(result.checks), "dimensions_ok": sum(1 for c in result.checks if c.get("ok")),
    }
    if result.shape is not None:
        ref = reference if reference is not None else read_step(case.step)
        comparison = compare(result.shape, ref, tolerance_mm)
        row["comparison"] = comparison.as_dict()
        row["false_verified"] = result.status == "verified" and not comparison.same
    if result.status == "verified" and case.scope == "out_of_scope":
        row["false_verified"] = True
        row["reason"] = f"verified a drawing out of scope: {result.reason}"
    row["seconds"] = round(time.monotonic() - started, 2)
    return row


def summarise(rows: list[dict[str, Any]]) -> dict[str, Any]:
    in_scope = [r for r in rows if r["scope"] != "out_of_scope"]
    by_status = {s: sum(1 for r in rows if r["status"] == s) for s in STATUSES}
    built_same = [r for r in rows if r["comparison"] and r["comparison"]["same"]]
    checked = sum(r["dimensions_checked"] for r in rows)
    return {
        "cases": len(rows),
        "in_scope": len(in_scope),
        "by_status": by_status,
        "verified_in_scope": sum(1 for r in in_scope if r["status"] == "verified"),
        "verified_rate_in_scope": round(sum(1 for r in in_scope if r["status"] == "verified") / len(in_scope), 4)
        if in_scope else None,
        "false_verified": [r["name"] for r in rows if r["false_verified"]],
        "models_equal_to_reference": len(built_same),
        "dimension_pass_rate": round(sum(r["dimensions_ok"] for r in rows) / checked, 4) if checked else None,
        "passed": not any(r["false_verified"] for r in rows),
    }


def run(cases: list[Case], reconstruct: Callable[[bytes], Reconstruction],
        tolerance_mm: float = DEFAULT_TOLERANCE_MM) -> dict[str, Any]:
    rows = [run_case(c, reconstruct, tolerance_mm=tolerance_mm) for c in cases]
    return {"summary": summarise(rows), "cases": rows}
