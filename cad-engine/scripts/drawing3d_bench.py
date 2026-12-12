"""Run the drawing-to-solid benchmark on a folder of real drawings (see drawing3d/bench.py for the folder's cases.json).

Real customer drawings and their STEP models stay outside the repository. Run inside the CAD engine image, from the
engine's folder, with the cases mounted read-only:

    docker run --rm -v "$PWD/cad-engine:/app:ro" -v /path/to/cases:/bench:ro -w /app <cad-engine image> \
        conda run -n cad-env python scripts/drawing3d_bench.py /bench [--out /bench-out/report.json] [--self-check]

--self-check first proves the judge on these very parts: each reference against itself turned and moved must be the
same solid, and a pair named in cases.json's "must_differ" (e.g. a left and a right hand part) must not be.
Exit status 1 when any case is a false verified (or the judge fails its self-check).
"""
from __future__ import annotations

import argparse
import json
import logging
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from drawing3d.bench import load_cases, read_step, run  # noqa: E402
from drawing3d.compare import compare  # noqa: E402
from drawing3d.pipeline import reconstruct  # noqa: E402


def _turned_and_moved(shape):
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_Transform
    from OCC.Core.gp import gp_Ax1, gp_Dir, gp_Pnt, gp_Trsf, gp_Vec

    turn, shift = gp_Trsf(), gp_Trsf()
    turn.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(0.2, 0.9, 0.4)), 0.77)
    shift.SetTranslation(gp_Vec(31.0, -17.0, 9.0))
    return BRepBuilderAPI_Transform(shape, shift.Multiplied(turn), True).Shape()


def self_check(folder: str) -> bool:
    ok = True
    for case in load_cases(folder):
        ref = read_step(case.step)
        result = compare(_turned_and_moved(ref), ref)
        print(f"self   {case.name:<10} {'same' if result.same else 'NOT SAME: ' + result.reason}", flush=True)
        ok &= result.same
    with open(os.path.join(folder, "cases.json"), encoding="utf-8") as f:
        rows = {r["name"]: r for r in json.load(f)}
    for row in rows.values():
        for other in row.get("must_differ", []):
            result = compare(read_step(os.path.join(folder, row["step"])), read_step(os.path.join(folder, rows[other]["step"])))
            print(f"differ {row['name']} / {other}: {'DIFFERENT' if not result.same else 'JUDGED THE SAME'}", flush=True)
            ok &= not result.same
    return ok


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("folder")
    parser.add_argument("--out")
    parser.add_argument("--self-check", action="store_true")
    args = parser.parse_args()
    logging.disable(logging.CRITICAL)

    if args.self_check and not self_check(args.folder):
        print("the judge failed its self-check", file=sys.stderr)
        return 1
    report = run(load_cases(args.folder), reconstruct)
    for row in report["cases"]:
        same = row["comparison"]["same"] if row["comparison"] else None
        print(f"{row['name']:<10} {row['scope']:<13} {row['status']:<13} same={same} "
              f"{'FALSE VERIFIED ' if row['false_verified'] else ''}{row['reason']}")
    print(json.dumps(report["summary"], indent=1))
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(report, f, indent=1, default=str)
    return 0 if report["summary"]["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
