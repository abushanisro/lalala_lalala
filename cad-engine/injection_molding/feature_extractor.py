import logging
import math
from collections import defaultdict
from typing import Dict, List, Optional, Tuple, Any

from sheet_metal.feature_extractor import SheetMetalFeatureExtractor
from shared.draft_angle_geometry import analyze_draft_angles
from shared.error_reporting import report_failure
from injection_molding.recognition.core import recognize_core

logger = logging.getLogger(__name__)


class InjectionMoldedFeatureExtractor:

    def __init__(self):
        self._sm = SheetMetalFeatureExtractor()

    FILLET_MAX_RADIUS_MM = 2.0

    UNDRAFTED_DEG = 0.3
    MAX_DRAFT_DEG = 5.0

    def extract(
        self,
        shape: Any,
        bbox_dims: List[float],
        raw_cylinders_full: Optional[List[Tuple]] = None,
        sheet_geometry: Optional[Tuple[float, Any, float, Dict[str, Any]]] = None,
        pocket_count: int = 0,
        face_map: Optional[List[Dict]] = None,
        face_map_tri_total: int = 0,
        pull_direction_override: Optional[Tuple[float, float, float]] = None,
    ) -> Dict[str, Any]:
        if sheet_geometry is not None:
            modal_thickness, _dominant_face, thickness_conf, geom_debug = sheet_geometry
        else:
            modal_thickness, _dominant_face, thickness_conf, geom_debug = (
                self._sm._extract_sheet_metal_geometry(shape, bbox_dims, collect_modal_pairs=True)
            )
        modal_pairs = geom_debug.pop("modal_pairs", None) or []
        geom_debug.pop("modal_pair_face_ids", None)
        modal_pair_count = geom_debug.pop("modal_pair_count", 0)
        hist_debug = geom_debug.get("thickness_histogram", {})
        thin_band_max = max(modal_thickness * 2.0, 6.0)
        thin_bins = sorted(float(k) for k in hist_debug.keys() if float(k) <= thin_band_max)
        wall_min = thin_bins[0] if thin_bins else modal_thickness
        wall_max = thin_bins[-1] if thin_bins else modal_thickness
        wall_confidence = round(min(0.75, thickness_conf * 0.85), 3)

        wall_uniformity = self._analyze_wall_uniformity(hist_debug, modal_thickness)

        if raw_cylinders_full is None:
            try:
                raw_pairs = self._sm._collect_cylindrical_faces(shape)
                raw_cylinders_full = [(r, az) for r, az in raw_pairs]
            except Exception as e:
                logger.warning(f"[InjectionMolded] cylindrical face scan failed: {e}")
                raw_cylinders_full = []

        vertical = [c for c in raw_cylinders_full if len(c) > 1 and c[1] >= 0.5]
        fillets = [c for c in vertical if c[0] <= self.FILLET_MAX_RADIUS_MM]
        holes_or_bosses = [c for c in vertical if c[0] > self.FILLET_MAX_RADIUS_MM]

        hb_diam_counts: Dict[float, int] = defaultdict(int)
        for c in holes_or_bosses:
            hb_diam_counts[round(c[0] * 2, 1)] += 1
        hole_or_boss_groups = sorted(
            [{"diameter_mm": d, "count": n} for d, n in hb_diam_counts.items()],
            key=lambda x: x["diameter_mm"],
        )
        fillet_radii_mm = sorted(set(round(c[0], 2) for c in fillets))

        blind_features = self._detect_blind_features(shape, bbox_dims)

        inserts = self._detect_insert_candidates(
            blind_features.get("blind_feature_diameters_mm", [])
        )

        draft = self._analyze_draft_angles(shape, bbox_dims)

        wall_planes = draft.pop("_wall_face_planes", [])
        draft.pop("_pull_axis_idx", None)
        im_dfm_groups = draft.pop("_dfm_face_groups", None)
        ribs = self._detect_ribs(wall_planes, modal_thickness)

        recognition_core = self._recognition_core(shape, bbox_dims, pull_direction_override, ribs)

        logger.info(
            f"[InjectionMolded] wall={modal_thickness:.2f}mm "
            f"uniformity_ratio={wall_uniformity.get('wall_uniformity_ratio')} "
            f"thin_violations={wall_uniformity.get('thin_wall_violation_count')} "
            f"drafted={draft.get('drafted_face_count')} "
            f"undrafted={draft.get('undrafted_face_count')} "
            f"undercut={draft.get('undercut_face_count')} "
            f"parting_complexity={draft.get('parting_complexity')} "
            f"ribs={ribs.get('rib_count')} "
            f"through_holes={blind_features.get('through_hole_count')} "
            f"blind={blind_features.get('blind_feature_count')} "
            f"insert_candidates={inserts.get('insert_candidate_count')}"
        )

        return {
            "wall_thickness_nominal_mm": round(modal_thickness, 3),
            "wall_thickness_min_mm": round(wall_min, 3),
            "wall_thickness_max_mm": round(wall_max, 3),
            "wall_thickness_confidence": wall_confidence,
            "wall_geometry_debug": geom_debug,
            "wall_thickness_std_dev_mm": wall_uniformity["wall_thickness_std_dev_mm"],
            "thin_wall_violation_count": wall_uniformity["thin_wall_violation_count"],
            "thick_wall_violation_count": wall_uniformity["thick_wall_violation_count"],
            "wall_uniformity_ratio": wall_uniformity["wall_uniformity_ratio"],
            "hole_or_boss_count": len(holes_or_bosses),
            "hole_or_boss_groups": hole_or_boss_groups,
            "hole_or_boss_confidence": 0.55,
            "through_hole_count": blind_features["through_hole_count"],
            "blind_feature_count": blind_features["blind_feature_count"],
            "blind_feature_diameters_mm": blind_features["blind_feature_diameters_mm"],
            "blind_feature_confidence": blind_features["confidence"],
            "insert_candidate_count": inserts["insert_candidate_count"],
            "insert_candidates": inserts["insert_candidates"],
            "insert_confidence": inserts["insert_confidence"],
            "fillet_count": len(fillets),
            "fillet_radii_mm": fillet_radii_mm,
            "fillet_confidence": 0.60,
            "rib_count_proxy": pocket_count,
            "rib_count_confidence": 0.40,
            "rib_count": ribs["rib_count"],
            "rib_groups": ribs["rib_groups"],
            "rib_count_real_confidence": ribs["rib_confidence"],
            "undrafted_face_count": draft["undrafted_face_count"],
            "drafted_face_count": draft["drafted_face_count"],
            "overdrafted_face_count": draft["overdrafted_face_count"],
            "undercut_face_count": draft["undercut_face_count"],
            "total_wall_face_count": draft["total_wall_face_count"],
            "avg_draft_angle_deg": draft["avg_draft_angle_deg"],
            "parting_complexity": draft["parting_complexity"],
            "pull_axis": draft["pull_axis"],
            "draft_confidence": draft["draft_confidence"],
            "feature_graph_v2": self._build_im_feature_graph(
                im_dfm_groups, face_map or [], face_map_tri_total,
                inserts.get("insert_candidates", []),
                measurements=self._evidence_measurements(shape, modal_thickness, modal_pairs, modal_pair_count, face_map or []),
            ),
            "recognition_core": recognition_core,
            "extraction_version": "im_v6_recognition_core",
        }

    def _recognition_core(
        self, shape: Any, bbox_dims: List[float], pull_override: Optional[Tuple[float, float, float]], ribs: Dict[str, Any],
    ) -> Dict[str, Any]:
        try:
            return recognize_core(
                shape, bbox_dims, self.UNDRAFTED_DEG, self.MAX_DRAFT_DEG, pull_override,
                legacy_rib_groups=ribs.get("rib_groups", []), legacy_rib_confidence=float(ribs.get("rib_confidence", 0.0)),
            )
        except Exception:  # noqa: BLE001 - reported in the result (by id) and logged with its traceback, see above
            return {"version": "plastic_recognition_core_v1", "status": "failed", "error": report_failure("Plastic recognition", logger)}

    def _analyze_wall_uniformity(
        self,
        hist_debug: Dict[str, Any],
        nominal_mm: float,
    ) -> Dict[str, Any]:
        if not hist_debug or nominal_mm <= 0:
            return {
                "wall_thickness_std_dev_mm": None,
                "thin_wall_violation_count": 0,
                "thick_wall_violation_count": 0,
                "wall_uniformity_ratio": None,
            }

        bins: List[float] = []
        for k, v in hist_debug.items():
            bin_val = float(k)
            count = v.get("pairs", 1) if isinstance(v, dict) else 1
            bins.extend([bin_val] * max(count, 1))

        if not bins:
            return {
                "wall_thickness_std_dev_mm": None,
                "thin_wall_violation_count": 0,
                "thick_wall_violation_count": 0,
                "wall_uniformity_ratio": None,
            }

        mean = sum(bins) / len(bins)
        std_dev = math.sqrt(sum((b - mean) ** 2 for b in bins) / len(bins))

        unique_bins = {float(k) for k in hist_debug.keys()}
        thin_violations = sum(1 for b in unique_bins if 0.3 <= b < nominal_mm * 0.60)
        thick_violations = sum(1 for b in unique_bins if b > nominal_mm * 2.0)
        uniformity_ratio = round(std_dev / nominal_mm, 3) if nominal_mm > 0 else None

        return {
            "wall_thickness_std_dev_mm": round(std_dev, 3),
            "thin_wall_violation_count": thin_violations,
            "thick_wall_violation_count": thick_violations,
            "wall_uniformity_ratio": uniformity_ratio,
        }

    def _analyze_draft_angles(
        self,
        shape: Any,
        bbox_dims: List[float],
    ) -> Dict[str, Any]:
        return analyze_draft_angles(
            shape, bbox_dims,
            undrafted_threshold_deg=0.3,
            undercut_threshold_deg=5.0,
        )

    def _detect_ribs(
        self,
        wall_face_planes: List[Tuple[float, float, float, float, float]],
        nominal_wall_mm: float,
    ) -> Dict[str, Any]:
        if not wall_face_planes or nominal_wall_mm <= 0:
            return {"rib_count": 0, "rib_groups": [], "rib_confidence": 0.0}

        ANTIPARALLEL_THRESHOLD = 0.97
        rib_min = max(0.4, nominal_wall_mm * 0.30)
        rib_max = nominal_wall_mm * 0.85

        rib_pairs = 0
        rib_separations: List[float] = []
        rib_heights: List[Optional[float]] = []
        rib_lengths: List[Optional[float]] = []
        n_faces = len(wall_face_planes)

        for i in range(n_faces):
            nx1, ny1, nz1, off1, _area1 = wall_face_planes[i][:5]
            for j in range(i + 1, n_faces):
                nx2, ny2, nz2, off2, _area2 = wall_face_planes[j][:5]

                dot_nn = nx1 * nx2 + ny1 * ny2 + nz1 * nz2
                if dot_nn > -ANTIPARALLEL_THRESHOLD:
                    continue

                sep = abs(off1 + off2)
                if not (rib_min <= sep <= rib_max):
                    continue

                rib_pairs += 1
                rib_separations.append(round(sep, 2))

                ext1, ext2 = wall_face_planes[i][8:10], wall_face_planes[j][8:10]
                measured = None
                if len(ext1) == 2 and len(ext2) == 2 and all(math.isfinite(v) for v in (*ext1, *ext2)):
                    measured = round(max(0.0, min(ext1[1], ext2[1]) - max(ext1[0], ext2[0])), 2)
                rib_heights.append(measured)
                rib_lengths.append(round(min(_area1, _area2) / measured, 2) if measured else None)

        binned: Dict[float, int] = {}
        bin_heights: Dict[float, List[float]] = {}
        bin_ribs: Dict[float, List[Dict[str, float]]] = {}
        for s, h, length in zip(rib_separations, rib_heights, rib_lengths):
            bin_key = round(round(s / 0.5) * 0.5, 1)
            binned[bin_key] = binned.get(bin_key, 0) + 1
            bin_heights.setdefault(bin_key, [])
            bin_ribs.setdefault(bin_key, [])
            if h is not None:
                bin_heights[bin_key].append(h)
                if length is not None:
                    bin_ribs[bin_key].append({"height_mm": h, "length_mm": length, "thickness_mm": s})

        rib_groups = sorted(
            [{"thickness_mm": k, "count": v, "heights_mm": sorted(bin_heights[k]), "max_height_mm": max(bin_heights[k]) if bin_heights[k] else None,
              "ribs": sorted(bin_ribs[k], key=lambda r: (r["height_mm"], r["length_mm"]))}
             for k, v in binned.items()],
            key=lambda x: x["thickness_mm"],
        )
        confidence = 0.55 if rib_pairs > 0 else 0.35

        return {
            "rib_count": rib_pairs,
            "rib_groups": rib_groups,
            "rib_confidence": confidence,
        }

    def _detect_blind_features(
        self,
        shape: Any,
        bbox_dims: List[float],
    ) -> Dict[str, Any]:
        _FALLBACK = {"through_hole_count": 0, "blind_feature_count": 0, "confidence": 0.0}
        try:
            from OCC.Core.TopExp import TopExp_Explorer, topexp  # type: ignore
            from OCC.Core.TopAbs import TopAbs_FACE, TopAbs_EDGE  # type: ignore
            from OCC.Core.TopTools import (  # type: ignore
                TopTools_IndexedDataMapOfShapeListOfShape,
                TopTools_ListIteratorOfListOfShape,
            )
            from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
            from OCC.Core.GeomAbs import GeomAbs_Plane, GeomAbs_Cylinder  # type: ignore
            from OCC.Core.TopoDS import topods  # type: ignore
            from OCC.Core.BRepGProp import brepgprop  # type: ignore
            from OCC.Core.GProp import GProp_GProps  # type: ignore
        except ImportError:
            return _FALLBACK

        _bfd_area = [0.0, 0.0, 0.0]
        try:
            _bfd_pre = TopExp_Explorer(shape, TopAbs_FACE)
            while _bfd_pre.More():
                _bfd_f = topods.Face(_bfd_pre.Current())
                _bfd_adp = BRepAdaptor_Surface(_bfd_f)
                if _bfd_adp.GetType() == GeomAbs_Plane:
                    _bfd_n = _bfd_adp.Plane().Axis().Direction()
                    _bfd_c = [abs(float(_bfd_n.X())), abs(float(_bfd_n.Y())), abs(float(_bfd_n.Z()))]
                    _bfd_d = max(range(3), key=lambda ii: _bfd_c[ii])
                    if _bfd_c[_bfd_d] >= 0.70:
                        _bfd_gpr = GProp_GProps()
                        brepgprop.SurfaceProperties(_bfd_f, _bfd_gpr)
                        _bfd_area[_bfd_d] += _bfd_gpr.Mass()
                _bfd_pre.Next()
        except Exception:
            pass
        if max(_bfd_area) >= 1.0:
            pull_axis_idx = int(max(range(3), key=lambda ii: _bfd_area[ii]))
        else:
            pull_axis_idx = min(range(len(bbox_dims)), key=lambda i: bbox_dims[i])

        try:
            edge_face_map = TopTools_IndexedDataMapOfShapeListOfShape()
            topexp.MapShapesAndAncestors(shape, TopAbs_EDGE, TopAbs_FACE, edge_face_map)  # type: ignore
        except Exception as e:
            logger.warning(f"[InjectionMolded] blind detection edge map failed: {e}")
            return _FALLBACK
        through_count = 0
        blind_count = 0
        blind_diameters_mm: List[float] = []

        explorer = TopExp_Explorer(shape, TopAbs_FACE)
        while explorer.More():
            try:
                face = topods.Face(explorer.Current())
                adaptor = BRepAdaptor_Surface(face)
                if adaptor.GetType() != GeomAbs_Cylinder:
                    explorer.Next()
                    continue

                cyl = adaptor.Cylinder()
                radius = cyl.Radius()
                if radius <= self.FILLET_MAX_RADIUS_MM or radius > 50.0:
                    explorer.Next()
                    continue

                cyl_dir = cyl.Axis().Direction()
                ax = [float(cyl_dir.X()), float(cyl_dir.Y()), float(cyl_dir.Z())]
                ax_pull = abs(ax[pull_axis_idx])
                if ax_pull < 0.5:
                    explorer.Next()
                    continue

                cyl_cross_area = math.pi * radius * radius
                has_cap = False
                seen: set = set()

                edge_exp = TopExp_Explorer(face, TopAbs_EDGE)
                while edge_exp.More() and not has_cap:
                    edge = topods.Edge(edge_exp.Current())
                    idx = edge_face_map.FindIndex(edge)
                    if idx > 0:
                        it = TopTools_ListIteratorOfListOfShape(
                            edge_face_map.FindFromIndex(idx)
                        )
                        while it.More() and not has_cap:
                            adj = topods.Face(it.Value())
                            fh = hash(adj)
                            if fh not in seen and not adj.IsSame(face):
                                seen.add(fh)
                                try:
                                    adj_adp = BRepAdaptor_Surface(adj)
                                    if adj_adp.GetType() == GeomAbs_Plane:
                                        pn = adj_adp.Plane().Axis().Direction()
                                        dot = abs(
                                            float(pn.X()) * ax[0]
                                            + float(pn.Y()) * ax[1]
                                            + float(pn.Z()) * ax[2]
                                        )
                                        if dot > 0.70:
                                            props = GProp_GProps()
                                            brepgprop.SurfaceProperties(adj, props)
                                            if props.Mass() <= cyl_cross_area * 3.0:
                                                has_cap = True
                                except Exception:
                                    pass
                            it.Next()
                    edge_exp.Next()

                if has_cap:
                    blind_count += 1
                    blind_diameters_mm.append(round(radius * 2.0, 2))
                else:
                    through_count += 1
            except Exception:
                pass
            explorer.Next()

        return {
            "through_hole_count": through_count,
            "blind_feature_count": blind_count,
            "blind_feature_diameters_mm": sorted(blind_diameters_mm),
            "confidence": 0.60,
        }

    _THREADED_INSERT_OD_BANDS: List[Tuple[float, float, str]] = [
        (3.0,  4.3,  "M2"),
        (4.4,  5.7,  "M3"),
        (5.8,  7.1,  "M4"),
        (7.2,  8.6,  "M5"),
        (8.7, 10.1,  "M6"),
        (10.2, 13.0, "M8"),
    ]

    def _detect_insert_candidates(
        self,
        blind_feature_diameters_mm: List[float],
    ) -> Dict[str, Any]:
        per_spec: Dict[str, int] = {}
        for d in blind_feature_diameters_mm:
            for lo, hi, spec in self._THREADED_INSERT_OD_BANDS:
                if lo <= d <= hi:
                    per_spec[spec] = per_spec.get(spec, 0) + 1
                    break

        total = sum(per_spec.values())
        return {
            "insert_candidate_count": total,
            "insert_candidates": [
                {"spec": k, "count": v} for k, v in sorted(per_spec.items())
            ],
            "insert_confidence": 0.55,
        }

    def _build_im_feature_graph(
        self,
        dfm_groups: Dict[str, Any],
        face_map: List[Dict],
        face_map_tri_total: int,
        insert_candidates: List[Dict],
        measurements: Optional[Dict[str, Any]] = None,
    ) -> Optional[Dict[str, Any]]:
        try:
            features = []

            if dfm_groups:
                undercut_faces = dfm_groups.get("undercut", [])
                if undercut_faces:
                    features.append({
                        "id": "im_undercuts",
                        "feature_type": "im_undercut",
                        "severity": "high",
                        "label": "Undercuts",
                        "description": f"{len(undercut_faces)} face(s) with back-angle >5° — require slide or lifter",
                        "occurrences": [
                            {
                                "face_ids": [f["face_id"]],
                                "centroid": f["centroid"],
                                "back_angle_deg": f.get("back_angle_deg"),
                            }
                            for f in undercut_faces
                        ],
                    })

                undrafted_faces = dfm_groups.get("undrafted", [])
                if undrafted_faces:
                    features.append({
                        "id": "im_undrafted",
                        "feature_type": "im_undrafted",
                        "severity": "medium",
                        "label": "Undrafted Faces",
                        "description": f"{len(undrafted_faces)} face(s) with <0.3° draft — ejection risk",
                        "occurrences": [
                            {
                                "face_ids": [f["face_id"]],
                                "centroid": f["centroid"],
                                "angle_deg": f.get("angle_deg"),
                            }
                            for f in undrafted_faces
                        ],
                    })

            return {
                "metadata": {
                    "face_map": face_map,
                    "stl_tri_total": face_map_tri_total or None,
                },
                "features": features,
                **({"measurements": measurements} if measurements else {}),
            }
        except Exception as e:
            logger.warning(f"[InjectionMolded] feature_graph_v2 build failed: {e}")
            return None

    @staticmethod
    def _evidence_measurements(
        shape: Any,
        wall_mm: float,
        modal_pairs: List[Any],
        modal_pair_count: int,
        face_map: List[Dict],
    ) -> Dict[str, Any]:
        out: Dict[str, Any] = {}
        if modal_pairs:
            out["wall_thickness"] = {
                "value": round(float(wall_mm), 3),
                "unit": "mm",
                "method": "separation of the antiparallel planar face pairs that voted for the modal wall thickness (area-weighted, 0.05 mm bins)",
                "occurrences": [
                    {"kind": "wall_pair", "face_ids": [int(a), int(b)], "length_mm": float(d)} for a, b, d, _area in modal_pairs
                ],
                "reconciles": len(modal_pairs) == modal_pair_count,
            }
        face_ids = [int(f["face_id"]) for f in face_map if "face_id" in f]
        if face_ids:
            try:
                from OCC.Core.BRepGProp import brepgprop  # type: ignore
                from OCC.Core.GProp import GProp_GProps  # type: ignore

                props = GProp_GProps()
                brepgprop.VolumeProperties(shape, props)
                volume = abs(float(props.Mass()))
                if volume > 0:
                    out["part_volume"] = {
                        "value": round(volume, 2),
                        "unit": "mm3",
                        "method": "volume of the solid (every face bounds it)",
                        "occurrences": [{"kind": "body", "face_ids": face_ids}],
                        "reconciles": True,
                    }
            except Exception as e:
                logger.warning(f"[InjectionMolded] part volume evidence failed: {e}")
        return out
