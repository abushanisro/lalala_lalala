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
PLANNERS: Dict[str, Tuple[str, ...]] = {
    "cam.generate": ("cam/generate.py", "cam/catalog.py", "cam/cutting_data.py", "cam/undercut_groove.py", "machining/undercut_groove.py",
                     "cam/turning.py", "cam/drawing_cam.py"),
    "cam.turning": ("cam/turning.py",),
    "cam.drawing_cam": ("cam/drawing_cam.py", "cam/catalog.py", "cam/cutting_data.py"),
    "cam.nc_time": _TIMING,
    "cam.setup_program": ("cam/setup_program.py",),
    "cam.wire_edm": ("cam/wire_edm.py",),
    "cam.feature_cam": ("cam/feature_cam.py",),
    "machining": tuple(sorted(f"machining/{p.name}" for p in (_ROOT / "machining").glob("*.py"))),
}
_BACKEND = {"cam.generate": "CAM_PLANNING_VERSION", "cam.feature_cam": "CAM_FEATURE_VERSION", "machining": "MACHINING_FEATURES_VERSION"}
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
    now, was = current(), recorded()
    return [module for module, state in now.items()
            if module in was and was[module]["code"] != state["code"] and was[module]["version"] == state["version"]]


def problems() -> List[str]:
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
    env = {k: v for k, v in os.environ.items() if k != "CAM_GOLDEN"}
    run = subprocess.run([sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", "-rfEs", GOLDEN_TEST], cwd=_ROOT, env=env,
                         capture_output=True, text=True, check=False)
    said = (run.stdout + run.stderr).strip().splitlines()
    if run.returncode != 0:
        named = [line for line in said if line.startswith(("FAILED", "ERROR"))]
        return "the planners' output is not the recorded one:\n" + "\n".join(named or said[-12:])
    if any(line.startswith("SKIPPED") for line in said):
        return ("the planners' output could not be compared: this machine's architecture has no record. Record it on unchanged "
                f"planners first (see {GOLDEN_TEST}).")
    return None


def write(proven_same_output: bool = False) -> None:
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
