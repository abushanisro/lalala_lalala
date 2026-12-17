"""
The planners' versions are tied to their code.

A part's stored CAM programs are generated again when the planner's VERSION is not the one they were kept with (the backend's
camFingerprint holds cam.generate.VERSION as CAM_PLANNING_VERSION). A planner changed with no version step leaves every stored
program as it was: the fix reaches no saved part, and nothing says so (2026-12-12: the stock fit test and the lathe's thread
hand-back changed after the step to cam-gen-16, and the programs kept in between had to be marked stale by hand).

`planner.lock.json` records, for each versioned module, its VERSION and a digest of the code it stands for. `problems()` (run by
test/test_planner_lock.py) names every module whose code is not the recorded one: step its VERSION, then run
`python -m cam.planner_lock --write`, which refuses to record changed code under an unchanged VERSION. The digest is of the code's
syntax tree with its docstrings dropped: a comment, a docstring or a reformatting changes nothing a planner generates.

cam.generate's VERSION is the one the backend compares, for milled, turned and drawing-only parts alike, so it stands for every
planner's code; the others stand for their own files (their versions are written into the programs they make).

The same holds for what the analysis reads off a machined part (its features and its stock, the `machining` package): the backend
stamps machining.VERSION on the analysis as MACHINING_FEATURES_VERSION and analyses a part again only when it is another
(2026-12-12: a stock measurement fixed with no step would have left every measured part as it was). The lock covers the package's
own files, not the shared geometry they call.

A version step makes every stored part's programs be generated again, which is right when their output may be another and a waste
when it cannot be: code moved to another file, a function split in two. For the planners whose whole output is recorded on made-up
parts (test/test_cam_planner_golden.py), `python -m cam.planner_lock --write --same-output` runs that test and, when every part's
programs and report still come out byte for byte, records the changed code under its unchanged VERSION. It refuses when a part
comes out differently, when this machine's architecture has no record, and for the modules the record does not cover.
"""
from __future__ import annotations

import ast
import hashlib
import importlib
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Dict, List, Optional, Tuple

_ROOT = Path(__file__).resolve().parent.parent
LOCK = Path(__file__).resolve().parent / "planner.lock.json"
_TIMING = ("cam/gcode.py", "cam/motion.py", "cam/nc_time.py", "cam/toolpath.py")
# Each versioned module and the files a change of which must step its VERSION.
PLANNERS: Dict[str, Tuple[str, ...]] = {
    # cam/catalog.py: the catalog operations the planners state. A name changed there changes what every stored program says it is.
    "cam.generate": ("cam/generate.py", "cam/catalog.py", "cam/cutting_data.py", "cam/undercut_groove.py", "machining/undercut_groove.py",
                     "cam/turning.py", "cam/drawing_cam.py"),
    "cam.turning": ("cam/turning.py",),
    "cam.drawing_cam": ("cam/drawing_cam.py", "cam/catalog.py", "cam/cutting_data.py"),
    "cam.nc_time": _TIMING,
    # The order a setup's operations run in, and the program written for it: what each machine's time is taken from.
    "cam.setup_program": ("cam/setup_program.py",),
    # A wire EDM's program from a slot's own walls: its version is written in what it makes, and kept with each program.
    "cam.wire_edm": ("cam/wire_edm.py",),
    "machining": tuple(sorted(f"machining/{p.name}" for p in (_ROOT / "machining").glob("*.py"))),
}
# The backend's constant that must step with each (the others' versions travel in what they make).
_BACKEND = {"cam.generate": "CAM_PLANNING_VERSION", "machining": "MACHINING_FEATURES_VERSION"}
# The test that records the planners' whole output on made-up parts, and the modules whose output it is: only their code may be
# recorded under an unchanged VERSION, on that test's proof. The timing of a program and the analysis' features are not in it.
GOLDEN_TEST = "test/test_cam_planner_golden.py"
SAME_OUTPUT = ("cam.generate", "cam.turning", "cam.drawing_cam")


def _without_docstrings(tree: ast.AST) -> ast.AST:
    for node in ast.walk(tree):
        body = getattr(node, "body", None)
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)) and body:
            first = body[0]
            if isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant) and isinstance(first.value.value, str):
                node.body = body[1:] or [ast.Pass()]
    return tree


def digest(files: Tuple[str, ...]) -> str:
    """A digest of what the files' code does: their syntax trees, docstrings dropped, the module's own VERSION line left out."""
    hasher = hashlib.sha256()
    for name in files:
        tree = _without_docstrings(ast.parse((_ROOT / name).read_text(encoding="utf-8")))
        tree.body = [n for n in tree.body if not (isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "VERSION"
                                                                                     for t in n.targets))]
        hasher.update(name.encode())
        hasher.update(ast.dump(tree, include_attributes=False).encode())
    return hasher.hexdigest()[:20]


def current() -> Dict[str, Dict[str, str]]:
    return {module: {"version": str(importlib.import_module(module).VERSION), "code": digest(files)} for module, files in PLANNERS.items()}


def recorded() -> Dict[str, Dict[str, str]]:
    return json.loads(LOCK.read_text(encoding="utf-8")) if LOCK.exists() else {}


def changed_unstepped() -> List[str]:
    """The modules whose code is not the recorded one while their VERSION still is."""
    now, was = current(), recorded()
    return [module for module, state in now.items()
            if module in was and was[module]["code"] != state["code"] and was[module]["version"] == state["version"]]


def problems() -> List[str]:
    """What is wrong between the planners' code and the lock, each in a sentence; empty when the lock is true."""
    now, was = current(), recorded()
    unstepped = changed_unstepped()
    out: List[str] = []
    for module, state in now.items():
        kept = was.get(module)
        if kept is None:
            out.append(f"{module} is not in {LOCK.name}: run `python -m cam.planner_lock --write`")
        elif module in unstepped:
            mirror = f" and the backend's {_BACKEND[module]}" if module in _BACKEND else ""
            same = (" If the change makes the same programs (code moved or split), no step is needed: "
                    "`python -m cam.planner_lock --write --same-output` proves it and records it.") if module in SAME_OUTPUT else ""
            out.append(f"{module}'s code changed and its VERSION is still {state['version']}: what was kept with it would never be "
                       f"made again. Step its VERSION{mirror}, then run `python -m cam.planner_lock --write`.{same}")
        elif kept != state:
            out.append(f"{module} is at {state['version']} and {LOCK.name} records {kept['version']}: run "
                       "`python -m cam.planner_lock --write`")
    return out


def same_output() -> Optional[str]:
    """
    Runs the golden test in a process of its own. None when every recorded part's programs and report come out the same; else why
    this is no proof: a part came out differently, or this machine's architecture has nothing recorded to compare with.
    """
    env = {k: v for k, v in os.environ.items() if k != "CAM_GOLDEN"}        # compare, never record
    run = subprocess.run([sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", "-rfEs", GOLDEN_TEST], cwd=_ROOT, env=env,
                         capture_output=True, text=True, check=False)
    said = (run.stdout + run.stderr).strip().splitlines()
    if run.returncode != 0:
        # The summary's own lines name each part and what of it is another; with none (the test could not run), the run's last lines.
        named = [line for line in said if line.startswith(("FAILED", "ERROR"))]
        return "the planners' output is not the recorded one:\n" + "\n".join(named or said[-12:])
    if any(line.startswith("SKIPPED") for line in said):
        return ("the planners' output could not be compared: this machine's architecture has no record. Record it on unchanged "
                f"planners first (see {GOLDEN_TEST}).")
    return None


def write(proven_same_output: bool = False) -> None:
    """
    Records the planners as they are; refuses changed code under an unchanged VERSION. `proven_same_output`: unless the changed
    modules are all ones whose output the golden test records, and it still comes out the same on every recorded part.
    """
    stuck = changed_unstepped()
    if stuck:
        uncovered = [module for module in stuck if module not in SAME_OUTPUT]
        if not proven_same_output or uncovered:
            said = [p for p in problems() if "VERSION is still" in p]
            if proven_same_output:
                said.append(f"--same-output proves nothing for {', '.join(uncovered)}: no output of theirs is recorded.")
            raise SystemExit("\n".join(said))
        why = same_output()
        if why:
            raise SystemExit(why)
    LOCK.write_text(json.dumps(current(), indent=2, sort_keys=True) + "\n", encoding="utf-8")


if __name__ == "__main__":
    if "--write" in sys.argv[1:]:
        write(proven_same_output="--same-output" in sys.argv[1:])
        print(f"wrote {LOCK}")
    else:
        found = problems()
        print("\n".join(found) if found else f"{LOCK.name} is up to date")
        sys.exit(1 if found else 0)
