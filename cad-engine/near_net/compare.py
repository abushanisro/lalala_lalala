"""
Near-net machining: a finished part (the target) machined from the blank it arrives as (the source: a forging or a casting, its own
CAD model), compared surface by surface.

The two models must be in one coordinate frame, as a CAD assembly exports them. Then, for the finished part:

  aligned             the part lies inside the blank: its volume outside the blank is within the tolerance the misalignment
                      sensitivity (0 to 100) allows. Two models that are not aligned are reported with how far out they are and
                      nothing else is measured: an alignment is never guessed.
  removed_volume_mm3  the blank's volume less the part's: the metal machined off, exactly.
  faces               every face of the part (TopExp_Explorer order, the numbering of the part's own analysis), each one of:
      as_supplied       the face is the blank's own surface: there is no metal in front of it, the forging made it, nothing is cut.
      allowance         the blank carries stock over the face: `allowance_mm` is the thickness of that stock along the face's outward
                        normal (min, mean, max over the face; a min of 0 says part of the face is already the blank's surface).
                        A forging's allowance differs from surface to surface: this is where it is read.
      cut_from_solid    the material in front of the face ends at the part itself, not at the blank's surface: a hole, slot or
                        pocket the blank does not have. `stock_mm` is the width of the cut (a hole's diameter); there is no
                        allowance to speak of.
  allowance_mm        the least, the area-weighted mean and the greatest allowance over the faces with stock on them.
  allowance_volume_mm3  the stock on those faces (area x mean allowance, face by face). What is removed beyond it is the metal of the
                      cut-from-solid features and of the edges where two allowances meet (`other_removed_volume_mm3`).

These are measurements only. Which operations remove the metal, on which machine and in what time, is decided by the costing.
"""
from __future__ import annotations

import logging
import math
from typing import Any, Dict, List, Optional, Tuple

from injection_molding.recognition.mesh import FaceMesh, tessellate_faces
from shared.stable_face_id import build_stable_face_id_map

logger = logging.getLogger(__name__)

# near-net-2: the two boxes are the solids' exact extents (near-net-1 gave OpenCascade's loose box, wider than a round part).
VERSION = "near-net-2"

# How strict the alignment check is, 0 (lenient) to 100 (nothing of the part may lie outside the blank).
DEFAULT_SENSITIVITY = 82.0
# How much of the part may lie outside the blank at sensitivity 0: a tenth of its volume. At 100 nothing may.
MAX_OUTSIDE_FRACTION = 0.10
# Points per face the metal in front of it is read from (triangle centroids, along the outward normal).
RAYS_PER_FACE = 16

Vec = Tuple[float, float, float]


def solid_volume(shape: Any) -> float:
    from OCC.Core.BRepGProp import brepgprop  # type: ignore
    from OCC.Core.GProp import GProp_GProps  # type: ignore

    props = GProp_GProps()
    brepgprop.VolumeProperties(shape, props)
    return abs(float(props.Mass()))


def allowed_outside_fraction(sensitivity: float) -> float:
    """The share of the part's volume that may lie outside the blank at a sensitivity of 0 (lenient) to 100 (strict)."""
    s = min(100.0, max(0.0, float(sensitivity)))
    return MAX_OUTSIDE_FRACTION * (100.0 - s) / 100.0


def outside_volume(target: Any, source: Any) -> float:
    """The part's volume outside the blank (the part cut by the blank)."""
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut  # type: ignore

    cut = BRepAlgoAPI_Cut(target, source)
    cut.Build()
    if not cut.IsDone():
        raise RuntimeError("the boolean cut of the part by the blank failed")
    return solid_volume(cut.Shape())


def _bbox(shape: Any) -> List[float]:
    """
    The solid's own extents, [xmin, ymin, zmin, xmax, ymax, zmax]. Exact, with no gap added: the difference between the blank's box
    and the part's is read as stock (how far a forging runs past the part's end), so a loose box would be read as metal.
    """
    from OCC.Core.Bnd import Bnd_Box  # type: ignore
    from OCC.Core.BRepBndLib import brepbndlib  # type: ignore

    box = Bnd_Box()
    box.SetGap(0.0)
    brepbndlib.AddOptimal(shape, box, False, False)
    return [round(v, 3) for v in box.Get()]


def _spread(points: List[Any], k: int) -> List[Any]:
    if len(points) <= k:
        return points
    step = len(points) / k
    return [points[int(i * step)] for i in range(k)]


class _Rays:
    """The first surface a ray meets, for one shape (the shape is loaded once, every ray reuses it)."""

    def __init__(self, shape: Any, tol: float) -> None:
        from OCC.Core.IntCurvesFace import IntCurvesFace_ShapeIntersector  # type: ignore

        self._inter = IntCurvesFace_ShapeIntersector()
        self._inter.Load(shape, tol)

    def first_hit(self, origin: Vec, direction: Vec, beyond: float) -> Optional[float]:
        """The distance along the ray to the first surface farther than `beyond`; None when it meets none."""
        from OCC.Core.gp import gp_Dir, gp_Lin, gp_Pnt  # type: ignore

        self._inter.Perform(gp_Lin(gp_Pnt(*origin), gp_Dir(*direction)), beyond, 1.0e7)
        if not self._inter.IsDone():
            return None
        hits = [self._inter.WParameter(i) for i in range(1, self._inter.NbPnt() + 1)]
        hits = [w for w in hits if w > beyond]
        return min(hits) if hits else None


class _Inside:
    """Whether a point is inside one solid."""

    def __init__(self, shape: Any, tol: float) -> None:
        self._shape, self._tol = shape, tol

    def __call__(self, point: Vec) -> bool:
        from OCC.Core.BRepClass3d import BRepClass3d_SolidClassifier  # type: ignore
        from OCC.Core.gp import gp_Pnt  # type: ignore
        from OCC.Core.TopAbs import TopAbs_IN  # type: ignore

        return BRepClass3d_SolidClassifier(self._shape, gp_Pnt(*point), self._tol).State() == TopAbs_IN


def _stock_in_front(mesh: FaceMesh, blank: _Rays, part: _Rays, in_blank: _Inside, tol_mm: float, deflection: float) -> Optional[Dict[str, Any]]:
    """
    The metal in front of a face of the part, read along its outward normal from up to RAYS_PER_FACE points spread over it: how thick
    it is (0 where the face is the blank's own surface), and whether it ends at the blank's surface (stock on the face: an allowance)
    or at the part itself (the face bounds a cut made in solid metal). None when the face has no mesh to read from.

    A mesh point of a curved face lies a little under the true surface (by at most the mesh deflection), so a ray from it first meets
    the part's own surface: that first step is measured and taken off, and everything is read from the surface.
    """
    readings: List[Tuple[float, float, bool]] = []  # (thickness, weight, ends at the part)
    for t in _spread(list(mesh.triangles), RAYS_PER_FACE):
        own = part.first_hit(t.centroid, t.normal, -tol_mm)
        under = own if own is not None and own <= deflection + tol_mm else 0.0
        clear = under + max(2.0 * tol_mm, 0.02)  # just off the surface, on the outside of the part
        weight = max(t.area, 1e-12)
        probe = (t.centroid[0] + t.normal[0] * clear, t.centroid[1] + t.normal[1] * clear, t.centroid[2] + t.normal[2] * clear)
        if not in_blank(probe):
            readings.append((0.0, weight, False))  # no metal in front: here the face is the blank's own surface
            continue
        to_blank = blank.first_hit(t.centroid, t.normal, clear)
        to_part = part.first_hit(t.centroid, t.normal, clear)
        ends_at_part = to_part is not None and (to_blank is None or to_part < to_blank - tol_mm)
        reach = to_part if ends_at_part else to_blank
        if reach is None:
            continue  # inside the blank yet no surface ahead: an open shell, not read
        readings.append((max(0.0, float(reach) - under), weight, ends_at_part))
    if not readings:
        return None
    weight = sum(w for _, w, _ in readings)
    from_solid_weight = sum(w for _, w, at_part in readings if at_part)
    values = [v for v, _, _ in readings]
    return {
        "min": min(values),
        "mean": sum(v * w for v, w, _ in readings) / weight,
        "max": max(values),
        # The face bounds a cut in solid metal when most of it looks across the cut at the part itself.
        "cut_from_solid": from_solid_weight > weight / 2.0,
    }


def compare_models(target: Any, source: Any, sensitivity: float = DEFAULT_SENSITIVITY) -> Dict[str, Any]:
    """The comparison of the finished part with the blank it is machined from; see the module's docstring."""
    target_volume = solid_volume(target)
    source_volume = solid_volume(source)
    base: Dict[str, Any] = {
        "comparison_version": VERSION,
        "target_volume_mm3": round(target_volume, 3),
        "source_volume_mm3": round(source_volume, 3),
        "target_bbox": _bbox(target),
        "source_bbox": _bbox(source),
        "sensitivity": sensitivity,
    }
    if target_volume <= 0 or source_volume <= 0:
        return {**base, "aligned": False, "misalignment": "a model has no volume (not a closed solid)"}

    outside = outside_volume(target, source)
    allowed = allowed_outside_fraction(sensitivity)
    fraction = outside / target_volume
    base.update({"outside_volume_mm3": round(outside, 3), "outside_fraction": round(fraction, 6), "allowed_outside_fraction": round(allowed, 6)})
    if fraction > allowed:
        logger.info(f"[NearNet] not aligned: {fraction:.4%} of the part outside the blank (allowed {allowed:.4%})")
        return {
            **base, "aligned": False,
            "misalignment": (
                f"{fraction:.2%} of the finished part lies outside the blank (at most {allowed:.2%} at sensitivity {sensitivity:g}): "
                "the two models are not in one coordinate frame, or this is not the part's blank. Export both from the same assembly."
            ),
        }

    diagonal = math.dist(base["target_bbox"][:3], base["target_bbox"][3:])
    deflection = max(0.05, diagonal * 0.001)
    tol = max(0.01, diagonal * 1e-5)
    blank_rays, part_rays, in_blank = _Rays(source, tol), _Rays(target, tol), _Inside(source, tol)
    stable: Dict[int, str] = {}
    try:
        stable = build_stable_face_id_map(target)
    except Exception as e:  # the ids only serve matching; the comparison stands without them
        logger.warning(f"[NearNet] stable_face_id build failed: {e}")

    faces: List[Dict[str, Any]] = []
    for mesh in tessellate_faces(target, linear_deflection=deflection):
        face: Dict[str, Any] = {
            "face_id": mesh.index, "stable_face_id": stable.get(mesh.index), "surface": mesh.surface, "area_mm2": round(mesh.area, 3),
            "state": "as_supplied", "allowance_mm": None, "stock_mm": None,
        }
        stock = _stock_in_front(mesh, blank_rays, part_rays, in_blank, tol, deflection)
        if stock is None:
            face["state"] = "not_read"  # no mesh to read from: nothing is claimed about it
        elif stock["cut_from_solid"]:
            face.update({"state": "cut_from_solid", "stock_mm": round(stock["mean"], 3)})
        elif stock["max"] > tol:
            face.update({"state": "allowance", "allowance_mm": {k: round(stock[k], 3) for k in ("min", "mean", "max")}})
        faces.append(face)

    def of(state: str) -> List[Dict[str, Any]]:
        return [f for f in faces if f["state"] == state]

    measured = [f for f in of("allowance") if f["allowance_mm"]]
    allowance_area = sum(f["area_mm2"] for f in measured)
    allowance_volume = sum(f["area_mm2"] * f["allowance_mm"]["mean"] for f in measured)
    removed = max(0.0, source_volume - target_volume)
    logger.info(
        f"[NearNet] aligned: {len(of('as_supplied'))} faces as supplied, {len(of('allowance'))} with stock, "
        f"{len(of('cut_from_solid'))} cut from solid, removed {removed:.1f} mm3"
    )
    return {
        **base,
        "aligned": True,
        "misalignment": None,
        "face_tolerance_mm": round(tol, 4),
        "removed_volume_mm3": round(removed, 3),
        "faces": faces,
        "as_supplied_face_ids": [f["face_id"] for f in of("as_supplied")],
        "machined_face_ids": [f["face_id"] for f in faces if f["state"] != "as_supplied"],
        "as_supplied_area_mm2": round(sum(f["area_mm2"] for f in of("as_supplied")), 3),
        "machined_area_mm2": round(sum(f["area_mm2"] for f in faces if f["state"] != "as_supplied"), 3),
        "allowance_mm": (
            {
                "min": min(f["allowance_mm"]["min"] for f in measured),
                "mean": round(allowance_volume / allowance_area, 3) if allowance_area > 0 else None,
                "max": max(f["allowance_mm"]["max"] for f in measured),
            }
            if measured else None
        ),
        "allowance_volume_mm3": round(min(allowance_volume, removed), 3),
        "other_removed_volume_mm3": round(max(0.0, removed - allowance_volume), 3),
    }
