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
"""
from __future__ import annotations

import ast
import hashlib
import importlib
import json
import sys
from pathlib import Path
from typing import Dict, List, Tuple

_ROOT = Path(__file__).resolve().parent.parent
LOCK = Path(__file__).resolve().parent / "planner.lock.json"
_TIMING = ("cam/gcode.py", "cam/motion.py", "cam/nc_time.py", "cam/toolpath.py")
# Each versioned module and the files a change of which must step its VERSION.
PLANNERS: Dict[str, Tuple[str, ...]] = {
    # cam/catalog.py: the catalog operations the planners state. A name changed there changes what every stored program says it is.
    "cam.generate": ("cam/generate.py", "cam/catalog.py", "cam/undercut_groove.py", "machining/undercut_groove.py", "cam/turning.py",
                     "cam/drawing_cam.py"),
    "cam.turning": ("cam/turning.py",),
    "cam.drawing_cam": ("cam/drawing_cam.py", "cam/catalog.py"),
    "cam.nc_time": _TIMING,
    "machining": tuple(sorted(f"machining/{p.name}" for p in (_ROOT / "machining").glob("*.py"))),
}
# The backend's constant that must step with each (the others' versions travel in what they make).
_BACKEND = {"cam.generate": "CAM_PLANNING_VERSION", "machining": "MACHINING_FEATURES_VERSION"}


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


def problems() -> List[str]:
    """What is wrong between the planners' code and the lock, each in a sentence; empty when the lock is true."""
    now, was = current(), recorded()
    out: List[str] = []
    for module, state in now.items():
        kept = was.get(module)
        if kept is None:
            out.append(f"{module} is not in {LOCK.name}: run `python -m cam.planner_lock --write`")
        elif kept["code"] != state["code"] and kept["version"] == state["version"]:
            mirror = f" and the backend's {_BACKEND[module]}" if module in _BACKEND else ""
            out.append(f"{module}'s code changed and its VERSION is still {state['version']}: what was kept with it would never be "
                       f"made again. Step its VERSION{mirror}, then run `python -m cam.planner_lock --write`")
        elif kept != state:
            out.append(f"{module} is at {state['version']} and {LOCK.name} records {kept['version']}: run "
                       "`python -m cam.planner_lock --write`")
    return out


def write() -> None:
    """Records the planners as they are; refuses changed code under an unchanged VERSION."""
    stuck = [p for p in problems() if "VERSION is still" in p]
    if stuck:
        raise SystemExit("\n".join(stuck))
    LOCK.write_text(json.dumps(current(), indent=2, sort_keys=True) + "\n", encoding="utf-8")


if __name__ == "__main__":
    if "--write" in sys.argv[1:]:
        write()
        print(f"wrote {LOCK}")
    else:
        found = problems()
        print("\n".join(found) if found else f"{LOCK.name} is up to date")
        sys.exit(1 if found else 0)
