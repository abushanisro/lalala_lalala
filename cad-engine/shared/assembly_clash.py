from __future__ import annotations

import logging
import math
import time
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple

from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Common
from OCC.Core.BRepBndLib import brepbndlib
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_Transform
from OCC.Core.BRepExtrema import BRepExtrema_DistShapeShape
from OCC.Core.BRepGProp import brepgprop
from OCC.Core.Bnd import Bnd_Box
from OCC.Core.Extrema import Extrema_ExtFlag_MIN
from OCC.Core.GProp import GProp_GProps
from OCC.Core.TopAbs import TopAbs_SOLID
from OCC.Core.TopExp import TopExp_Explorer
from OCC.Core.TopLoc import TopLoc_Location
from OCC.Core.TopTools import TopTools_ListOfShape
from OCC.Core.TopoDS import TopoDS_Shape
from OCC.Core.gp import gp_Mat, gp_Pnt, gp_Quaternion, gp_Trsf, gp_Vec

from shared.assembly import MAX_DEPTH, Assembly, Node, read_assembly
from shared.assembly_report import kept_roots
from shared.error_reporting import report_failure
from shared.exceptions import StepReadError

logger = logging.getLogger(__name__)

CLASH_VERSION = "clash_2"

CONTACT_TOL_MM = 0.01
MIN_INTERFERENCE_MM3 = 1e-3
MAX_INSTANCES = 600
MAX_PAIRS = 4000
TIME_BUDGET_S = 90.0
PARALLEL = True
MAX_CONTACTS_LISTED = 200


@dataclass
class Instance:
    definition: str
    name: str
    path: str
    root: int
    shape: TopoDS_Shape
    box: Bnd_Box


def _trsf(numbers: List[float]) -> gp_Trsf:
    r = numbers
    det = (r[0] * (r[4] * r[8] - r[5] * r[7]) - r[1] * (r[3] * r[8] - r[5] * r[6]) + r[2] * (r[3] * r[7] - r[4] * r[6]))
    sign = -1.0 if det < 0 else 1.0
    m = gp_Mat(*(sign * v for v in r[:9]))
    q = gp_Quaternion(m)
    q.Normalize()
    t = gp_Trsf()
    t.SetRotation(q)
    if sign < 0:
        mirror = gp_Trsf()
        mirror.SetMirror(gp_Pnt(0, 0, 0))
        t = mirror.Multiplied(t)
    t.SetTranslationPart(gp_Vec(r[9], r[10], r[11]))
    return t


def _has_solid(shape: TopoDS_Shape) -> bool:
    return TopExp_Explorer(shape, TopAbs_SOLID).More()


def _volume(shape: TopoDS_Shape) -> float:
    props = GProp_GProps()
    brepgprop.VolumeProperties(shape, props)
    return abs(props.Mass())


def placed_instances(assembly: Assembly) -> Tuple[List[Instance], List[Dict[str, Any]]]:
    instances: List[Instance] = []
    skipped: Dict[str, Dict[str, Any]] = {}

    def walk(node: Node, world: gp_Trsf, path: str, root: int) -> None:
        placements = node.placements or [None]
        for i, numbers in enumerate(placements):
            here = world.Multiplied(_trsf(numbers)) if numbers is not None else world
            label = f"{node.name} #{i + 1}" if len(placements) > 1 else node.name
            where = f"{path} > {label}" if path else label
            if node.kind == "assembly":
                for child in node.children:
                    walk(child, here, where, root)
            elif node.kind == "part":
                shape = assembly.shapes.get(node.definition)
                if shape is None or not _has_solid(shape):
                    skipped.setdefault(node.definition, {"definition": node.definition, "name": node.name, "reason": "no_solid"})
                    continue
                placed = shape.Moved(TopLoc_Location(here)) if here.ScaleFactor() > 0 else BRepBuilderAPI_Transform(shape, here, True).Shape()
                box = Bnd_Box()
                brepbndlib.Add(placed, box, True)
                box.Enlarge(CONTACT_TOL_MM)
                instances.append(Instance(node.definition, node.name, where, root, placed, box))

    for r, root in enumerate(assembly.roots):
        walk(root, gp_Trsf(), "", r)
    return instances, list(skipped.values())


def _common(a: TopoDS_Shape, b: TopoDS_Shape) -> BRepAlgoAPI_Common:
    args, tools = TopTools_ListOfShape(), TopTools_ListOfShape()
    args.Append(a)
    tools.Append(b)
    common = BRepAlgoAPI_Common()
    common.SetArguments(args)
    common.SetTools(tools)
    common.SetUseOBB(True)
    common.SetRunParallel(PARALLEL)
    common.Build()
    return common


def _distance(a: TopoDS_Shape, b: TopoDS_Shape) -> BRepExtrema_DistShapeShape:
    dist = BRepExtrema_DistShapeShape()
    dist.SetFlag(Extrema_ExtFlag_MIN)
    dist.SetMultiThread(PARALLEL)
    dist.LoadS1(a)
    dist.LoadS2(b)
    dist.Perform()
    return dist


def _box_numbers(box: Bnd_Box) -> Tuple[List[float], List[float]]:
    xmin, ymin, zmin, xmax, ymax, zmax = box.Get()
    return ([round((xmin + xmax) / 2, 4), round((ymin + ymax) / 2, 4), round((zmin + zmax) / 2, 4)],
            [round(xmax - xmin, 4), round(ymax - ymin, 4), round(zmax - zmin, 4)])


def _who(i: Instance) -> Dict[str, str]:
    return {"definition": i.definition, "name": i.name, "path": i.path}


def check_interference(assembly: Assembly, deadline: Optional[float] = None, contacts_wanted: bool = False) -> Dict[str, Any]:
    started = time.monotonic()
    deadline = deadline if deadline is not None else started + TIME_BUDGET_S
    instances, skipped = placed_instances(assembly)
    not_checked: List[Dict[str, Any]] = []
    if len(instances) > MAX_INSTANCES:
        not_checked.append({"reason": "too_many_instances", "count": len(instances) - MAX_INSTANCES,
                            "detail": f"Only the first {MAX_INSTANCES} part instances were compared."})
        instances = instances[:MAX_INSTANCES]

    candidates: List[Tuple[Instance, Instance]] = []
    pairs_apart = 0
    for a_index, a in enumerate(instances):
        for b in instances[a_index + 1:]:
            if a.root != b.root:
                continue
            if a.box.IsOut(b.box):
                pairs_apart += 1
            else:
                candidates.append((a, b))
    if len(candidates) > MAX_PAIRS:
        not_checked.append({"reason": "too_many_pairs", "count": len(candidates) - MAX_PAIRS,
                            "detail": f"Only {MAX_PAIRS} pairs whose boxes meet were compared."})
        candidates = candidates[:MAX_PAIRS]

    interferences: List[Dict[str, Any]] = []
    contacts: List[Dict[str, Any]] = []
    contact_count = clear = no_volume = 0
    failed: List[Dict[str, Any]] = []
    checked = 0
    for n, (a, b) in enumerate(candidates):
        if time.monotonic() > deadline:
            not_checked.append({"reason": "time_budget", "count": len(candidates) - n,
                                "detail": f"The time budget ({TIME_BUDGET_S:.0f} s) ran out."})
            break
        try:
            common = _common(a.shape, b.shape)
            if not common.IsDone():
                raise RuntimeError("Boolean common did not finish")
            shared = common.Shape()
            volume = _volume(shared) if not shared.IsNull() else 0.0
            checked += 1
            if volume > MIN_INTERFERENCE_MM3:
                box = Bnd_Box()
                brepbndlib.Add(shared, box, True)
                centre, extent = _box_numbers(box)
                interferences.append({"a": _who(a), "b": _who(b), "volume_mm3": round(volume, 4), "centre_mm": centre, "extent_mm": extent})
                continue
            no_volume += 1
            if not contacts_wanted:
                continue
            dist = _distance(a.shape, b.shape)
            if dist.IsDone() and dist.Value() <= CONTACT_TOL_MM:
                contact_count += 1
                if len(contacts) < MAX_CONTACTS_LISTED:
                    contacts.append({"a": _who(a), "b": _who(b)})
            else:
                clear += 1
        except Exception:
            failed.append({"a": _who(a), "b": _who(b), "detail": report_failure("Comparing two parts for interference", logger)})

    interferences.sort(key=lambda x: -x["volume_mm3"])
    complete = not not_checked and not failed
    return {
        "version": CLASH_VERSION,
        "units": "mm",
        "status": "complete" if complete else "partial",
        "tolerances": {"contact_mm": CONTACT_TOL_MM, "min_interference_mm3": MIN_INTERFERENCE_MM3},
        "instances": len(instances),
        "pairs": {"apart_by_box": pairs_apart, "compared": checked, "no_shared_volume": no_volume,
                  "contact": contact_count if contacts_wanted else None, "clear": clear if contacts_wanted else None, "failed": len(failed)},
        "contacts_measured": contacts_wanted,
        "interferences": interferences,
        "contacts": contacts,
        "not_checked": not_checked,
        "skipped_parts": skipped,
        "failed_pairs": failed,
        "seconds": round(time.monotonic() - started, 3),
    }


def interference_report(files: List[Tuple[str, str]], contacts_wanted: bool = False) -> Dict[str, Any]:
    assemblies: Dict[str, Assembly] = {}
    unreadable: List[str] = []
    for i, (name, path) in enumerate(files):
        try:
            assemblies[name] = read_assembly(path, prefix=f"{i}:")
        except StepReadError:
            unreadable.append(name)
    kept, _ = kept_roots(assemblies)
    shapes = {d: s for a in assemblies.values() for d, s in a.shapes.items()}
    report = check_interference(Assembly([root for _, root in kept], shapes), contacts_wanted=contacts_wanted)
    report["unreadable_files"] = unreadable
    if unreadable or not kept:
        report["status"] = "partial"
    return report


MAX_TREE_NODES = 5000


class TreeError(ValueError):
    pass


def _placements_of(raw: Any, where: str) -> List[List[float]]:
    if raw is None:
        return []
    if not isinstance(raw, list) or not all(isinstance(p, list) and len(p) == 12 and all(isinstance(v, (int, float)) and math.isfinite(v) for v in p) for p in raw):
        raise TreeError(f"{where}: placements must be lists of 12 finite numbers (rotation row by row, then translation in mm)")
    return [[float(v) for v in p] for p in raw]


def tree_assembly(tree: Any, files: Dict[str, str]) -> Tuple[Assembly, List[Dict[str, Any]]]:
    from shared.services import StepReader

    shapes: Dict[str, TopoDS_Shape] = {}
    missing: Dict[str, Dict[str, Any]] = {}
    count = 0

    def node(raw: Any, depth: int, where: str) -> Node:
        nonlocal count
        count += 1
        if count > MAX_TREE_NODES:
            raise TreeError(f"the tree holds more than {MAX_TREE_NODES} nodes")
        if depth > MAX_DEPTH:
            raise TreeError(f"the tree is nested deeper than {MAX_DEPTH} levels")
        if not isinstance(raw, dict):
            raise TreeError(f"{where}: a node must be an object")
        name = str(raw.get("name") or "part")[:200]
        kind = raw.get("kind")
        placements = _placements_of(raw.get("placements"), f"{where} > {name}")
        if kind == "assembly":
            children = raw.get("children") or []
            if not isinstance(children, list):
                raise TreeError(f"{where} > {name}: children must be a list")
            return Node(f"tree:{count}", name, "assembly", quantity=max(1, len(placements)), placements=placements,
                        children=[node(c, depth + 1, f"{where} > {name}" if where else name) for c in children])
        if kind != "part":
            raise TreeError(f"{where} > {name}: kind must be 'assembly' or 'part'")
        file = raw.get("file")
        definition = f"file:{file}" if isinstance(file, str) and file else f"missing:{count}"
        if definition not in shapes and definition not in missing:
            path = files.get(file) if isinstance(file, str) else None
            try:
                if path is None:
                    raise FileNotFoundError(file)
                shapes[definition] = StepReader().read(path)
            except Exception:
                missing[definition] = {"definition": definition, "name": name, "reason": "no_file" if path is None else "unreadable"}
        return Node(definition, name, "part", quantity=max(1, len(placements)), placements=placements)

    root = node(tree, 0, "")
    return Assembly([root], shapes), list(missing.values())


def tree_interference_report(tree: Any, files: Dict[str, str], contacts_wanted: bool = False) -> Dict[str, Any]:
    assembly, not_read = tree_assembly(tree, files)
    report = check_interference(assembly, contacts_wanted=contacts_wanted)
    if not_read:
        unread = {m["definition"] for m in not_read}
        report["skipped_parts"] = [p for p in report["skipped_parts"] if p["definition"] not in unread] + not_read
        report["status"] = "partial"
    report["unreadable_files"] = [m["name"] for m in not_read if m["reason"] == "unreadable"]
    return report
