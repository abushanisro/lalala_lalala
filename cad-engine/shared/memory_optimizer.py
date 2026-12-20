import os
import gc
import hashlib
import logging
import pickle
import threading
from datetime import datetime, timedelta
from typing import Dict, List, Optional, Tuple, Any
from dataclasses import dataclass
from pathlib import Path
import tempfile
import json

from OCC.Core.TopoDS import TopoDS_Shape  # type: ignore
from OCC.Core.GProp import GProp_GProps  # type: ignore
from OCC.Core.BRepGProp import brepgprop  # type: ignore
from OCC.Core.Bnd import Bnd_Box  # type: ignore
from OCC.Core.BRepBndLib import brepbndlib  # type: ignore
from OCC.Core.BRepMesh import BRepMesh_IncrementalMesh  # type: ignore
from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
from OCC.Core.TopAbs import TopAbs_FACE, TopAbs_EDGE, TopAbs_VERTEX  # type: ignore
from OCC.Core.BRep import BRep_Tool  # type: ignore
from OCC.Core.TopLoc import TopLoc_Location  # type: ignore
from OCC.Core.Standard import Standard_Failure  # type: ignore

from shared import analysis_progress
from shared.component_feature_analyzer import CLASSIFICATION_VERSION, SHEET_SHELL_MAX_FILL
from shared.error_reporting import report_failure
from shared.part_family import ADDITIVE, ALL_FAMILIES, BAR_TUBE, PCB, ROTO_BLOW, CASTING_FAMILY_DOMAIN, COMPOSITE, MACHINING_FAMILIES, MACHINED_HINT, MACHINED_HINTS, DIE_DIRECTION_FAMILIES, MILLED, PLASTIC_MOLDED, SHEET_METAL

logger = logging.getLogger(__name__)

@dataclass
class GeometryFeatures:
    volume: float
    surface_area: float
    bounding_box: Dict[str, float]
    mass_properties: Dict[str, Any]
    complexity_score: float
    feature_count: Dict[str, int]
    manufacturing_features: Dict[str, Any]

@dataclass
class MemoryMetrics:
    original_size_kb: float
    optimized_size_kb: float
    compression_ratio: float
    memory_reduction_percent: float
    processing_time_ms: float
    peak_memory_kb: float
    cache_efficiency: float

@dataclass
class DFMAnalysis:
    manufacturability_score: Optional[float]
    difficulty_level: Optional[str]
    recommended_processes: List[str]
    warnings: List[Dict[str, Any]]
    cost_impact_factors: List[Dict[str, Any]]
    confidence: Optional[float]

@dataclass
class OptimizationResult:
    geometry_hash: str
    geometry_features: GeometryFeatures
    memory_metrics: MemoryMetrics
    dfm_analysis: DFMAnalysis
    lod_levels_generated: int
    optimization_strategy: str
    recommendations: List[str]
    timestamp: datetime
    model_version: str

SHEET_GAUGE_DOMINANCE_MIN = 0.80


def smf_override_verdict(gauge_mm: float, gauge_dominance: float, dims: List[float], volume_mm3: float) -> Optional[Tuple[bool, str]]:
    pos = [d for d in dims if d > 0]
    if len(pos) < 3 or volume_mm3 <= 0:
        return None
    fill_ratio = volume_mm3 / (pos[0] * pos[1] * pos[2])
    min_bbox = min(pos)
    if fill_ratio >= SHEET_SHELL_MAX_FILL or not (0 < gauge_mm < min_bbox * 0.45):
        return None
    if gauge_dominance >= SHEET_GAUGE_DOMINANCE_MIN:
        return True, (
            f"smf_override: gauge={gauge_mm:.2f}mm < {min_bbox * 0.45:.1f}mm (45% of min bbox {min_bbox:.1f}mm), "
            f"fill_ratio={fill_ratio:.3f}, gauge holds {gauge_dominance:.0%} of the wall area"
        )
    return False, (
        f"smf_override declined: gauge={gauge_mm:.2f}mm holds only {gauge_dominance:.0%} of the wall area "
        f"(sheet stock is one gauge: >= {SHEET_GAUGE_DOMINANCE_MIN:.0%}); stepped wall thicknesses => machined"
    )


def _compute_cyl_signals(
    raw_cylinders_full: list,
    total_face_count: int,
) -> tuple:
    if not raw_cylinders_full or total_face_count == 0:
        return 0.0, 0.0, 0

    votes: dict = {}
    for cyl in raw_cylinders_full:
        if len(cyl) < 8:
            continue
        ax, ay, az = abs(cyl[5]), abs(cyl[6]), abs(cyl[7])
        key = (round(ax, 2), round(ay, 2), round(az, 2))
        votes[key] = votes.get(key, 0) + 1

    if not votes:
        return 0.0, 0.0, 0

    dominant_count = max(votes.values())
    n_cyl = len(raw_cylinders_full)
    cyl_axis_alignment = dominant_count / n_cyl
    rotational_face_ratio = n_cyl / total_face_count
    secondary_cyl_count = n_cyl - dominant_count
    return cyl_axis_alignment, rotational_face_ratio, secondary_cyl_count


class AdvancedCADMemoryOptimizer:
    
    VERSION = "2.2.0"
    CACHE_VERSION = "geo_v104"
    CACHE_VERSION_V48 = "geo_v48"
    CACHE_VERSION_V47 = "geo_v47"
    CACHE_VERSION_V46 = "geo_v46"
    CACHE_VERSION_V45 = "geo_v45"
    CACHE_VERSION_V44 = "geo_v44"
    CACHE_VERSION_PRIOR = "geo_v43"
    CACHE_VERSION_PRIOR_2 = "geo_v42"
    CACHE_VERSION_PRIOR_3 = "geo_v41"
    CACHE_VERSION_PRIOR_4 = "geo_v40"
    
    OPTIMIZATION_THRESHOLDS = {
        'memory_warning_percent': 85,
        'memory_critical_percent': 95,
        'max_processing_time_ms': 300000,
        'min_compression_ratio': 0.1,
        'max_compression_ratio': 0.9,
        'default_lod_levels': 5,
        'cache_expiry_hours': 24
    }
    
    def __init__(self, cache_dir: Optional[str] = None, max_memory_mb: int = 2048):
        self.cache_dir = Path(cache_dir or tempfile.gettempdir()) / "cad_memory_cache"
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        
        self.max_memory_bytes = max_memory_mb * 1024 * 1024
        self.current_memory_usage: int = 0
        self.optimization_cache: Dict[str, OptimizationResult] = {}
        
        self._lock = threading.RLock()
        self._active_optimizations: Dict[str, threading.Thread] = {}
        
        self._performance_stats = {
            'total_optimizations': 0,
            'cache_hits': 0,
            'cache_misses': 0,
            'average_processing_time': 0.0,
            'average_memory_reduction': 0.0
        }
        
        logger.info(f"AdvancedCADMemoryOptimizer initialized - Version: {self.VERSION}")
        logger.info(f"Cache directory: {self.cache_dir}")
        logger.info(f"Max memory: {max_memory_mb}MB")
        
        self._start_cache_cleanup()

    def analyze_and_optimize(
        self,
        shape: TopoDS_Shape,
        file_path: Optional[str] = None,
        strategy: str = "balanced",
        force_reanalysis: bool = False,
        user_processes: Optional[List[Any]] = None,
        file_hash: Optional[str] = None,
        family_hint: str = "",
        pull_direction: Optional[Tuple[float, float, float]] = None,
    ) -> OptimizationResult:
        start_time = datetime.now()
        if shape is None or shape.IsNull():
            raise ValueError("analyze_and_optimize received a null/empty TopoDS_Shape -- the STEP file likely failed to parse into valid geometry")
        try:
            geometry_hash = self._calculate_geometry_hash(shape, file_path, file_hash, family_hint, pull_direction)

            if not force_reanalysis and geometry_hash in self.optimization_cache:
                cached_result = self.optimization_cache[geometry_hash]
                if self._is_cache_valid(cached_result.timestamp):
                    self._performance_stats['cache_hits'] += 1
                    logger.info(f"Using cached optimization result for hash: {geometry_hash[:12]}...")  # type: ignore
                    return cached_result

            if not force_reanalysis:
                disk_result = self._load_from_disk(geometry_hash)
                if disk_result is not None:
                    with self._lock:
                        if len(self.optimization_cache) >= 100:
                            oldest = min(self.optimization_cache, key=lambda k: self.optimization_cache[k].timestamp)
                            self.optimization_cache.pop(oldest, None)
                        self.optimization_cache[geometry_hash] = disk_result
                    self._performance_stats['cache_hits'] += 1
                    logger.info(f"[mem-disk-cache] hit for {geometry_hash[:12]}")
                    return disk_result

            self._performance_stats['cache_misses'] += 1
            logger.info(f"Starting comprehensive analysis for geometry: {geometry_hash[:12]}...")  # type: ignore
            
            self._check_memory_usage()
            
            with self._lock:
                geometry_features = self._analyze_geometry_advanced(shape, family_hint=family_hint, pull_direction=pull_direction)
                
                memory_metrics = self._optimize_memory_advanced(shape, geometry_features, strategy)
                
                file_name = Path(file_path).name if file_path else "unknown"
                dfm_analysis = self._analyze_dfm_advanced(shape, geometry_features, file_name, user_processes or [])
                
                lod_levels = self._generate_lod_hierarchy(shape, strategy)
                
                recommendations = self._generate_optimization_recommendations(
                    geometry_features, memory_metrics, dfm_analysis
                )
                
                processing_time = (datetime.now() - start_time).total_seconds() * 1000
                
                result = OptimizationResult(
                    geometry_hash=geometry_hash,
                    geometry_features=geometry_features,
                    memory_metrics=memory_metrics,
                    dfm_analysis=dfm_analysis,
                    lod_levels_generated=lod_levels,
                    optimization_strategy=strategy,
                    recommendations=recommendations,
                    timestamp=datetime.now(),
                    model_version=self.VERSION
                )
                
                self._cache_optimization_result(geometry_hash, result)
                
                self._update_performance_stats(processing_time, memory_metrics.memory_reduction_percent)
                
                logger.info(f"Optimization completed in {processing_time:.2f}ms - "
                          f"Memory reduction: {memory_metrics.memory_reduction_percent:.1f}%")
                
                return result
                
        except Exception as e:
            logger.error(f"Optimization failed: {str(e)}", exc_info=True)
            raise

    def _analyze_geometry_advanced(self, shape: TopoDS_Shape, family_hint: str = "", pull_direction: Optional[Tuple[float, float, float]] = None) -> GeometryFeatures:
        logger.debug("Performing advanced geometry analysis...")

        from OCC.Core.gp import gp_Ax1, gp_Dir # type: ignore

        from shared.solid_measures import measure_solid
        measured = measure_solid(shape)
        volume_props = measured["volume_props"]
        volume = measured["volume"]
        surface_area = measured["surface_area"]
        bounding_box = measured["bounding_box"]

        cog = volume_props.CentreOfMass()
        
        try:
            ax = gp_Ax1(cog, gp_Dir(0, 0, 1))
            moi = volume_props.MomentOfInertia(ax)
            rog = volume_props.RadiusOfGyration(ax)
        except Exception:
            moi = 0.0
            rog = 0.0

        mass_properties = {
            'center_of_gravity': {
                'x': round(float(cog.X()), 4),  # type: ignore
                'y': round(float(cog.Y()), 4),  # type: ignore
                'z': round(float(cog.Z()), 4)   # type: ignore
            },
            'moment_of_inertia': round(float(moi), 6),       # type: ignore
            'radius_of_gyration': round(float(rog), 6)       # type: ignore
        }

        feature_count = self._count_topological_features(shape)
        complexity_score = self._calculate_complexity_score(shape, feature_count, volume, surface_area)
        manufacturing_features = self._analyze_manufacturing_features(
            shape, bounding_box, volume_mm3=round(float(volume), 4), family_hint=family_hint,
            pull_direction=pull_direction,
        )

        return GeometryFeatures(
            volume=round(float(volume), 4),  # type: ignore
            surface_area=round(float(surface_area), 4),  # type: ignore
            bounding_box=bounding_box,
            mass_properties=mass_properties,
            complexity_score=round(float(complexity_score), 2),  # type: ignore
            feature_count=feature_count,
            manufacturing_features=manufacturing_features
        )

    def _analyze_manufacturing_features(self, shape: TopoDS_Shape, bounding_box: dict, volume_mm3: float = 0.0, family_hint: str = "", pull_direction: Optional[Tuple[float, float, float]] = None) -> dict:
        _mesh = BRepMesh_IncrementalMesh(shape, 0.1, False, 0.5, True)
        _mesh.Perform()

        bbox_raw = Bnd_Box()
        brepbndlib.Add(shape, bbox_raw)
        xmin, ymin, zmin, xmax, ymax, zmax = bbox_raw.Get()
        bbox_minmax = {
            'xmin': xmin, 'xmax': xmax,
            'ymin': ymin, 'ymax': ymax,
            'zmin': zmin, 'zmax': zmax,
        }

        holes = self._detect_holes_real(shape, bbox_minmax)
        pockets = self._detect_pockets_real(shape, bbox_minmax)
        min_wall = self._analyze_wall_thickness_real(shape, bounding_box)
        undercuts = self._detect_undercuts_real(shape, bbox_minmax)

        manufacturing_intelligence: dict = {}
        try:
            from shared.component_feature_analyzer import detect_part_family  # type: ignore
            from sheet_metal.feature_extractor import SheetMetalFeatureExtractor  # type: ignore
            from injection_molding.feature_extractor import InjectionMoldedFeatureExtractor  # type: ignore
            dims_list = [bounding_box['length'], bounding_box['width'], bounding_box['height']]
            total_face_count = holes.get('total_face_count', 1)
            planar_face_count = holes.get('planar_face_count', 0)
            planar_face_fraction = planar_face_count / max(total_face_count, 1)
            cyl_axis_alignment, rotational_face_ratio, secondary_cyl_count = _compute_cyl_signals(
                holes.get('raw_cylinders_full', []),
                total_face_count,
            )
            pocket_count = pockets.get('count', 0)
            secondary_features_count = secondary_cyl_count + pocket_count
            _dims_sorted = sorted(d for d in dims_list if d > 0)
            flatness_val = round(_dims_sorted[0] / _dims_sorted[2], 3) if len(_dims_sorted) >= 3 else 0.0
            _max_dim = max(dims_list) if dims_list else 1.0
            _large_cyl_threshold = _max_dim * 0.15
            large_cyl_count = sum(
                1 for cyl in holes.get('raw_cylinders_full', [])
                if len(cyl) > 0 and cyl[0] > _large_cyl_threshold
            )
            sheet_geometry = None
            thin_wall_ratio = 0.0
            try:
                sheet_geometry = SheetMetalFeatureExtractor()._extract_sheet_metal_geometry(shape, dims_list, collect_modal_pairs=True)
                _geo_debug = sheet_geometry[3]
                _tight_frac = _geo_debug.get('tight_area_frac', 0.0)
                _area_ratio = _geo_debug.get('area_ratio', 0.0)
                thin_wall_ratio = round(_tight_frac * (1.0 - _area_ratio), 3)
            except Exception as e:
                logger.warning(f"[mfg_intel] thin_wall_ratio computation failed: {e}")
            turned_od_count = None
            turned_od_envelope = None
            try:
                from shared.machining_geometry import turned_envelope, turning_axis  # type: ignore
                _turning = turning_axis(shape)
                if _turning is not None:
                    turned_od_count = len(_turning["diameters"])
                    turned_od_envelope = turned_envelope(shape, _turning)
            except Exception as e:
                logger.warning(f"[mfg_intel] turned outer diameter measurement failed: {e}")
            detected_family, family_confidence, classification_reasons = detect_part_family(
                dims_list,
                holes.get('count', 0),
                secondary_features_count,
                cyl_axis_alignment=cyl_axis_alignment,
                rotational_face_ratio=rotational_face_ratio,
                planar_face_fraction=planar_face_fraction,
                total_face_count=total_face_count,
                large_cyl_count=large_cyl_count,
                pocket_count=pocket_count,
                thin_wall_ratio=thin_wall_ratio,
                volume_mm3=volume_mm3,
                turned_od_count=turned_od_count,
                within_turned_od=None if turned_od_envelope is None else bool(turned_od_envelope["within"]),
                turned_od_swing_ratio=(
                    None if turned_od_envelope is None or not turned_od_envelope.get("swing_diameter_mm")
                    else float(turned_od_envelope["largest_turned_od_mm"]) / float(turned_od_envelope["swing_diameter_mm"])
                ),
            )

            if detected_family == MILLED and volume_mm3 > 0 and sheet_geometry is not None:
                try:
                    _verdict = smf_override_verdict(
                        gauge_mm=float(sheet_geometry[0] or 0),
                        gauge_dominance=float((sheet_geometry[3] or {}).get('area_ratio', 0.0)),
                        dims=dims_list,
                        volume_mm3=volume_mm3,
                    )
                    if _verdict is not None:
                        _is_sheet, _reason = _verdict
                        classification_reasons.append(_reason)
                        if _is_sheet:
                            detected_family = SHEET_METAL
                            family_confidence = max(family_confidence, 0.72)
                except Exception as _e:
                    logger.debug(f"[mfg_intel] SMF cross-check failed: {_e}")
            if detected_family == SHEET_METAL and sheet_geometry is not None:
                _gauge = float(sheet_geometry[0] or 0)
                _pos_dims = [d for d in dims_list if d > 0]
                _min_bbox = min(_pos_dims) if _pos_dims else 0.0
                if _gauge > 0 and 1.4 * _gauge < _min_bbox < 3.5 * _gauge:
                    _veto_note = (
                        f"Sheet-metal veto: min bbox {_min_bbox:.1f}mm is "
                        f"{_min_bbox / _gauge:.1f}x the detected gauge {_gauge:.1f}mm — "
                        f"impossible for sheet stock (flat blank ~1x, formed >=4x)"
                    )
                    _tight_frac_veto = 0.0
                    try:
                        _tight_frac_veto = float((sheet_geometry[3] or {}).get('tight_area_frac', 0.0))
                    except Exception:
                        pass
                    if _tight_frac_veto >= 0.90 and pocket_count >= 3:
                        detected_family = PLASTIC_MOLDED
                        family_confidence = min(family_confidence, 0.62)
                        classification_reasons.append(
                            _veto_note + f"; uniform wall gauge (tight_frac={_tight_frac_veto:.2f}) "
                            f"with {pocket_count} rib/boss pockets => injection molded shell"
                        )
                    else:
                        detected_family = MILLED
                        family_confidence = min(family_confidence, 0.60)
                        classification_reasons.append(
                            _veto_note + "; stepped solid thickness => machined/cast plate"
                        )

            if detected_family == SHEET_METAL and sheet_geometry is not None:
                try:
                    _excess = SheetMetalFeatureExtractor().formed_sheet_plane_excess(
                        shape, sheet_geometry[1], float(sheet_geometry[0] or 0),
                        holes.get('raw_cylinders_full', []),
                    )
                except Exception as _e:
                    _excess = None
                    logger.warning(f"[mfg_intel] sheet connectivity check failed: {_e}")
                if _excess is not None and _excess["excess"] > 0:
                    detected_family = MILLED
                    family_confidence = min(family_confidence, 0.60)
                    classification_reasons.append(
                        f"Sheet-metal veto: {_excess['distinct_planes']} distinct flat sheet planes but only "
                        f"{_excess['bends']} bends -- one bent sheet joins at most bends+1 planes, so "
                        f"{_excess['excess']} wall plane(s) cannot come from the same blank => machined solid"
                    )

            geometric_family = detected_family

            if family_hint in MACHINED_HINTS and detected_family not in MACHINING_FAMILIES:
                _machined_because = (
                    "the part's Process is a machining process" if family_hint == MACHINED_HINT
                    else "a 2-Model Machining part is machined"
                )
                classification_reasons = [
                    f"family_hint={family_hint}: {_machined_because}, analysed as {MILLED}",
                    f"geometry alone reads {geometric_family}" + (f": {'; '.join(classification_reasons)}" if classification_reasons else ""),
                ]
                detected_family = MILLED
                family_confidence = 1.0
            if family_hint and family_hint in ALL_FAMILIES:
                _geometry_said = f"geometry alone reads {geometric_family}" + (f": {'; '.join(classification_reasons)}" if classification_reasons else "")
                detected_family = family_hint
                family_confidence = 1.0
                classification_reasons = [
                    f"manual family_hint={family_hint} (user override via Create BOM Item process dropdown)",
                    _geometry_said,
                ]

            _hole_density_val = round(holes.get('count', 0) / max(total_face_count, 1), 3)
            manufacturing_intelligence = {
                'detected_family': detected_family,
                'geometric_family': geometric_family,
                'family_confidence': round(family_confidence, 3),
                'features': {},
                'classification_signals': {
                    'flatness':               flatness_val,
                    'hole_count':             holes.get('count', 0),
                    'total_face_count':       total_face_count,
                    'hole_density':           _hole_density_val,
                    'planar_face_fraction':   round(planar_face_fraction, 3),
                    'cyl_axis_alignment':     round(cyl_axis_alignment, 3),
                    'rotational_face_ratio':  round(rotational_face_ratio, 3),
                    'secondary_features_count': secondary_features_count,
                    'large_cyl_count':        large_cyl_count,
                    'turned_od_count':        turned_od_count,
                    'largest_turned_od_mm':   (turned_od_envelope or {}).get('largest_turned_od_mm'),
                    'swing_diameter_mm':      (turned_od_envelope or {}).get('swing_diameter_mm'),
                    'pocket_count':           pocket_count,
                    'thin_wall_ratio':        thin_wall_ratio,
                    'classification_version': CLASSIFICATION_VERSION,
                },
                'classification_reason': classification_reasons,
            }
            analysis_progress.step("Finding the process features")
            if detected_family == SHEET_METAL:
                extractor = SheetMetalFeatureExtractor()
                manufacturing_intelligence['features'] = extractor.extract(
                    shape, dims_list,
                    raw_cylinders=holes.get('raw_cylinders'),
                    raw_cylinders_full=holes.get('raw_cylinders_full'),
                    bbox_minmax=bbox_minmax,
                    face_map=holes.get('face_map', []),
                    face_map_tri_total=holes.get('face_map_tri_total', 0),
                    face_id_map=holes.get('face_id_map', {}),
                    adjacent_face_ids=holes.get('adjacent_face_ids', {}),
                )
            elif detected_family == PLASTIC_MOLDED:
                im_extractor = InjectionMoldedFeatureExtractor()
                manufacturing_intelligence['features'] = im_extractor.extract(
                    shape, dims_list,
                    raw_cylinders_full=holes.get('raw_cylinders_full'),
                    sheet_geometry=sheet_geometry,
                    pocket_count=pocket_count,
                    face_map=holes.get('face_map', []),
                    face_map_tri_total=holes.get('face_map_tri_total', 0),
                    pull_direction_override=pull_direction,
                )
            elif detected_family in CASTING_FAMILY_DOMAIN:
                from die_casting.feature_extractor import DieCastingFeatureExtractor  # type: ignore
                dc_extractor = DieCastingFeatureExtractor()
                manufacturing_intelligence['features'] = dc_extractor.extract(
                    shape, dims_list,
                    raw_cylinders_full=holes.get('raw_cylinders_full'),
                    bbox_minmax=bbox_minmax,
                    face_map=holes.get('face_map', []),
                    face_map_tri_total=holes.get('face_map_tri_total', 0),
                    domain=CASTING_FAMILY_DOMAIN[detected_family],
                )
            elif detected_family in DIE_DIRECTION_FAMILIES:
                from forging.feature_extractor import ForgingFeatureExtractor  # type: ignore
                manufacturing_intelligence['features'] = ForgingFeatureExtractor().extract(
                    shape, dims_list,
                    face_map=holes.get('face_map', []),
                    face_map_tri_total=holes.get('face_map_tri_total', 0),
                    die_direction_override=pull_direction,
                )
            elif detected_family == COMPOSITE:
                from composites.feature_extractor import CompositeFeatureExtractor  # type: ignore
                manufacturing_intelligence['features'] = CompositeFeatureExtractor().extract(
                    shape, dims_list,
                    face_map=holes.get('face_map', []),
                    face_map_tri_total=holes.get('face_map_tri_total', 0),
                    layup_direction_override=pull_direction,
                )
            elif detected_family == ADDITIVE:
                from additive.feature_extractor import AdditiveFeatureExtractor  # type: ignore
                manufacturing_intelligence['features'] = AdditiveFeatureExtractor().extract(
                    shape, dims_list,
                    face_map=holes.get('face_map', []),
                    face_map_tri_total=holes.get('face_map_tri_total', 0),
                    build_direction_override=pull_direction,
                )
            elif detected_family == BAR_TUBE:
                from bar_tube.feature_extractor import BarTubeFeatureExtractor  # type: ignore
                manufacturing_intelligence['features'] = BarTubeFeatureExtractor().extract(
                    shape, dims_list,
                    face_map=holes.get('face_map', []),
                    face_map_tri_total=holes.get('face_map_tri_total', 0),
                    axis_override=pull_direction,
                )
            elif detected_family == ROTO_BLOW:
                from roto_blow.feature_extractor import RotoBlowFeatureExtractor  # type: ignore
                manufacturing_intelligence['features'] = RotoBlowFeatureExtractor().extract(
                    shape, dims_list,
                    face_map=holes.get('face_map', []),
                    face_map_tri_total=holes.get('face_map_tri_total', 0),
                    pull_override=pull_direction,
                )
            elif detected_family == PCB:
                from pcb.feature_extractor import PcbStepFeatureExtractor  # type: ignore
                manufacturing_intelligence['features'] = PcbStepFeatureExtractor().extract(shape, dims_list)
            if detected_family not in MACHINING_FAMILIES and detected_family != PCB:
                _family_features = manufacturing_intelligence.get('features')
                if isinstance(_family_features, dict):
                    from shared.machining_geometry import annotate_hole_threads  # type: ignore
                    from shared.face_attributes import face_neighbours  # type: ignore
                    try:
                        _neighbours = face_neighbours(shape)
                    except Exception as _nb_exc:
                        logger.warning(f"[mfg_intel] face neighbours failed: {_nb_exc}")
                        _neighbours = None
                    _tapped = annotate_hole_threads(_family_features.get('feature_graph_v2'), _neighbours)
                    if _tapped:
                        logger.info(f"[mfg_intel] family={detected_family} tapped holes (tap-drill size)={_tapped}")
            logger.info(
                f"[mfg_intel] family={detected_family} conf={family_confidence:.2f} "
                f"flatness={flatness_val} holes={holes.get('count', 0)} "
                f"pockets={pocket_count} large_cyl={large_cyl_count} total_faces={total_face_count} "
                f"hole_density={_hole_density_val} "
                f"planar_frac={round(planar_face_fraction, 2)} "
                f"thin_wall_ratio={thin_wall_ratio} "
                f"reasons={classification_reasons}"
            )
        except Exception:
            manufacturing_intelligence = {'error': report_failure("Manufacturing-intelligence extraction", logger)}

        return {
            'manufacturing_intelligence': manufacturing_intelligence,
            'holes': holes,
            'pockets': pockets,
            'thin_walls': min_wall,
            'undercuts': undercuts,
        }

    def _detect_holes_real(self, shape: TopoDS_Shape, bbox_minmax: dict) -> dict:
        from OCC.Core.GeomAbs import GeomAbs_Cylinder, GeomAbs_Plane # type: ignore
        from OCC.Core.BRepAdaptor import BRepAdaptor_Surface # type: ignore
        from OCC.Core.TopoDS import topods # type: ignore
        from OCC.Core.GProp import GProp_GProps # type: ignore

        xmid = (bbox_minmax['xmin'] + bbox_minmax['xmax']) / 2
        ymid = (bbox_minmax['ymin'] + bbox_minmax['ymax']) / 2
        zmid = (bbox_minmax['zmin'] + bbox_minmax['zmax']) / 2
        hx   = max((bbox_minmax['xmax'] - bbox_minmax['xmin']) / 2, 0.001)
        hy   = max((bbox_minmax['ymax'] - bbox_minmax['ymin']) / 2, 0.001)
        hz   = max((bbox_minmax['zmax'] - bbox_minmax['zmin']) / 2, 0.001)

        hole_radii: List[float] = []
        hole_positions: List[dict] = []
        raw_cylinders: List[Tuple[float, float]] = []
        raw_cylinders_full: List[Tuple] = []
        planar_face_count = 0
        _MAX_POSITIONS = 100
        face_index = 0
        face_map: List[Dict] = []
        face_id_map: Dict[int, int] = {}
        _tri_counter = 0
        face_explorer = TopExp_Explorer(shape, TopAbs_FACE)

        while face_explorer.More():
            try:
                face = topods.Face(face_explorer.Current())
                adaptor = BRepAdaptor_Surface(face)
                if adaptor.GetType() == GeomAbs_Plane:
                    planar_face_count += 1
                elif adaptor.GetType() == GeomAbs_Cylinder:
                    cyl = adaptor.Cylinder()
                    radius = cyl.Radius()
                    axis = cyl.Axis()
                    axis_dir = axis.Direction()
                    axis_loc = axis.Location()
                    axis_z = abs(float(axis_dir.Z()))
                    v_start = adaptor.FirstVParameter()
                    v_end = adaptor.LastVParameter()
                    v_mid = (v_start + v_end) / 2
                    v_range = abs(v_end - v_start)
                    u_range_rad = abs(adaptor.LastUParameter() - adaptor.FirstUParameter())
                    face_cx = float(axis_loc.X()) + v_mid * float(axis_dir.X())
                    face_cy = float(axis_loc.Y()) + v_mid * float(axis_dir.Y())
                    face_cz = float(axis_loc.Z()) + v_mid * float(axis_dir.Z())
                    raw_cylinders.append((round(radius, 3), axis_z))
                    raw_cylinders_full.append((
                        round(radius, 3),
                        axis_z,
                        round(face_cx, 2),
                        round(face_cy, 2),
                        round(face_cz, 2),
                        round(float(axis_dir.X()), 4),
                        round(float(axis_dir.Y()), 4),
                        round(float(axis_dir.Z()), 4),
                        face_index,
                        round(v_range, 2),
                        round(u_range_rad, 4),
                    ))
                    if 0.5 <= radius <= 150.0:
                        hole_radii.append(round(radius, 3))
                        if len(hole_positions) < _MAX_POSITIONS:
                            props = GProp_GProps()
                            brepgprop.SurfaceProperties(face, props)
                            cg = props.CentreOfMass()
                            hole_positions.append({
                                'nx': round(float((cg.X() - xmid) / hx), 4),  # type: ignore
                                'ny': round(float((cg.Y() - ymid) / hy), 4),  # type: ignore
                                'nz': round(float((cg.Z() - zmid) / hz), 4),  # type: ignore
                            })
            except Exception:
                pass
            try:
                face_id_map[hash(face)] = face_index
            except Exception:
                pass
            try:
                _loc = TopLoc_Location()
                _tri = BRep_Tool.Triangulation(face, _loc)
                _n = _tri.NbTriangles() if _tri is not None else 0
            except Exception:
                _n = 0
            face_map.append({'face_id': face_index, 'tri_start': _tri_counter, 'tri_count': _n})
            _tri_counter += _n
            face_index += 1
            face_explorer.Next()

        adjacent_face_ids: Dict[int, List[int]] = {}
        try:
            from OCC.Core.TopTools import TopTools_IndexedDataMapOfShapeListOfShape, TopTools_ListIteratorOfListOfShape, TopTools_IndexedMapOfShape  # type: ignore
            from OCC.Core.TopExp import topexp  # type: ignore
            from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
            from OCC.Core.GeomAbs import GeomAbs_Plane  # type: ignore

            edge_face_map = TopTools_IndexedDataMapOfShapeListOfShape()
            topexp.MapShapesAndAncestors(shape, TopAbs_EDGE, TopAbs_FACE, edge_face_map)  # type: ignore

            fi_to_face_shape: Dict[int, Any] = {}
            face_shape_indexed = TopTools_IndexedMapOfShape()
            fe2 = TopExp_Explorer(shape, TopAbs_FACE)
            fi2 = 0
            while fe2.More():
                fi_to_face_shape[fi2] = topods.Face(fe2.Current())
                face_shape_indexed.Add(fe2.Current())
                fi2 += 1
                fe2.Next()

            hole_cyl_faces = {m[8]: (m[0], m[2], m[3]) for m in raw_cylinders_full if m[1] >= 0.5}
            for cyl_fi, (cyl_r, cyl_cx, cyl_cy) in hole_cyl_faces.items():
                cyl_face_shape = fi_to_face_shape.get(cyl_fi)
                if cyl_face_shape is None:
                    continue
                max_radial_extent = cyl_r * 2 + 20.0
                adj_planar: List[int] = []
                seen_fi: set = set()
                edge_exp2 = TopExp_Explorer(cyl_face_shape, TopAbs_EDGE)
                while edge_exp2.More():
                    edge_shape = topods.Edge(edge_exp2.Current())
                    idx = edge_face_map.FindIndex(edge_shape)
                    if idx > 0:
                        adj_list = edge_face_map.FindFromIndex(idx)
                        it = TopTools_ListIteratorOfListOfShape(adj_list)
                        while it.More():
                            adj_face = topods.Face(it.Value())
                            it.Next()
                            adj_fi = face_shape_indexed.FindIndex(adj_face) - 1
                            if adj_fi < 0 or adj_fi in seen_fi or adj_fi == cyl_fi:
                                continue
                            seen_fi.add(adj_fi)
                            try:
                                if BRepAdaptor_Surface(adj_face).GetType() == GeomAbs_Plane:
                                    fbox = Bnd_Box()
                                    brepbndlib.Add(adj_face, fbox)
                                    fxmin, fymin, _fzmin, fxmax, fymax, _fzmax = fbox.Get()
                                    dx = max(abs(fxmin - cyl_cx), abs(fxmax - cyl_cx))
                                    dy = max(abs(fymin - cyl_cy), abs(fymax - cyl_cy))
                                    radial_extent = (dx * dx + dy * dy) ** 0.5
                                    rim_edge_count = 0
                                    rim_edge_exp = TopExp_Explorer(adj_face, TopAbs_EDGE)
                                    while rim_edge_exp.More():
                                        rim_edge_count += 1
                                        rim_edge_exp.Next()
                                    if radial_extent <= max_radial_extent and rim_edge_count <= 8:
                                        adj_planar.append(adj_fi)
                            except Exception:
                                pass
                    edge_exp2.Next()
                if adj_planar:
                    adjacent_face_ids[cyl_fi] = adj_planar
        except Exception as e:
            logger.warning(f"[_detect_holes_real] adjacent_face_ids pass failed: {e}")
            adjacent_face_ids = {}

        if not hole_radii:
            return {
                'count': 0, 'min_diameter': None, 'max_diameter': None,
                'depth_diameter_ratio': None, 'edge_distance': None,
                'positions': [], 'raw_cylinders': raw_cylinders,
                'raw_cylinders_full': raw_cylinders_full,
                'total_face_count': face_index,
                'planar_face_count': planar_face_count,
                'face_map': face_map,
                'face_map_tri_total': _tri_counter,
                'face_id_map': face_id_map,
                'adjacent_face_ids': adjacent_face_ids,
            }

        diameters = [r * 2 for r in hole_radii]
        all_diameters = sorted(round(d, 1) for d in diameters)
        ld_ratios = [
            round(m[9] / (2 * m[0]), 2)
            for m in raw_cylinders_full
            if 0.5 <= m[0] <= 150.0 and m[9] > 0
        ]
        logger.info(f"face_map built: {len(face_map)} faces, {_tri_counter} triangles total")
        return {
            'count': len(hole_radii),
            'min_diameter': round(min(diameters), 3),
            'max_diameter': round(max(diameters), 3),
            'diameters': sorted(set(all_diameters)),
            'all_diameters': all_diameters,
            'depth_diameter_ratio': max(ld_ratios) if ld_ratios else None,
            'deep_hole_count': sum(1 for ld in ld_ratios if ld > 3.0),
            'edge_distance': None,
            'positions': hole_positions,
            'raw_cylinders': raw_cylinders,
            'raw_cylinders_full': raw_cylinders_full,
            'total_face_count': face_index,
            'planar_face_count': planar_face_count,
            'face_map': face_map,
            'face_map_tri_total': _tri_counter,
            'face_id_map': face_id_map,
            'adjacent_face_ids': adjacent_face_ids,
        }

    def _detect_pockets_real(self, shape: TopoDS_Shape, bbox_minmax: dict) -> dict:
        from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
        from OCC.Core.GeomAbs import GeomAbs_Plane  # type: ignore
        from OCC.Core.TopoDS import topods  # type: ignore
        from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
        from OCC.Core.GProp import GProp_GProps  # type: ignore

        xmid = (bbox_minmax['xmin'] + bbox_minmax['xmax']) / 2
        ymid = (bbox_minmax['ymin'] + bbox_minmax['ymax']) / 2
        zmid = (bbox_minmax['zmin'] + bbox_minmax['zmax']) / 2
        hx   = max((bbox_minmax['xmax'] - bbox_minmax['xmin']) / 2, 0.001)
        hy   = max((bbox_minmax['ymax'] - bbox_minmax['ymin']) / 2, 0.001)
        hz   = max((bbox_minmax['zmax'] - bbox_minmax['zmin']) / 2, 0.001)
        zmax = bbox_minmax['zmax']
        zmin = bbox_minmax['zmin']
        total_height = max(zmax - zmin, 0.001)

        pocket_depths = []
        pocket_positions = []
        face_explorer = TopExp_Explorer(shape, TopAbs_FACE)

        while face_explorer.More():
            try:
                face = topods.Face(face_explorer.Current())
                adaptor = BRepAdaptor_Surface(face)
                if adaptor.GetType() == GeomAbs_Plane:
                    u_mid = (adaptor.FirstUParameter() + adaptor.LastUParameter()) / 2
                    v_mid = (adaptor.FirstVParameter() + adaptor.LastVParameter()) / 2
                    pnt = adaptor.Value(u_mid, v_mid)
                    depth_from_top = zmax - pnt.Z()
                    if 0.5 < depth_from_top < total_height * 0.9:
                        pocket_depths.append(round(depth_from_top, 3))
                        props = GProp_GProps()
                        brepgprop.SurfaceProperties(face, props)
                        cg = props.CentreOfMass()
                        pocket_positions.append({
                            'nx': round(float((cg.X() - xmid) / hx), 4),  # type: ignore
                            'ny': round(float((cg.Y() - ymid) / hy), 4),  # type: ignore
                            'nz': round(float((cg.Z() - zmid) / hz), 4),  # type: ignore
                        })
            except Exception:
                pass
            face_explorer.Next()

        if not pocket_depths:
            return {'count': 0, 'min_depth': None, 'max_depth': None, 'aspect_ratio': None, 'positions': []}

        return {
            'count': len(pocket_depths),
            'min_depth': round(float(min(pocket_depths)), 3),  # type: ignore
            'max_depth': round(float(max(pocket_depths)), 3),  # type: ignore
            'aspect_ratio': None,
            'positions': pocket_positions,
        }

    def _analyze_wall_thickness_real(self, shape: TopoDS_Shape, bounding_box: dict) -> Optional[float]:
        dims = [bounding_box['length'], bounding_box['width'], bounding_box['height']]
        dims_sorted = sorted(d for d in dims if d > 0)
        if dims_sorted:
            return round(dims_sorted[0], 3)
        return None

    def _detect_undercuts_real(self, shape: TopoDS_Shape, bbox_minmax: dict) -> dict:
        from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
        from OCC.Core.GeomAbs import GeomAbs_Plane  # type: ignore
        from OCC.Core.TopoDS import topods  # type: ignore
        from OCC.Core.GProp import GProp_GProps  # type: ignore

        xmid = (bbox_minmax['xmin'] + bbox_minmax['xmax']) / 2
        ymid = (bbox_minmax['ymin'] + bbox_minmax['ymax']) / 2
        zmid = (bbox_minmax['zmin'] + bbox_minmax['zmax']) / 2
        hx   = max((bbox_minmax['xmax'] - bbox_minmax['xmin']) / 2, 0.001)
        hy   = max((bbox_minmax['ymax'] - bbox_minmax['ymin']) / 2, 0.001)
        hz   = max((bbox_minmax['zmax'] - bbox_minmax['zmin']) / 2, 0.001)

        undercut_faces = 0
        undercut_positions = []
        face_explorer = TopExp_Explorer(shape, TopAbs_FACE)

        while face_explorer.More():
            try:
                face = topods.Face(face_explorer.Current())
                adaptor = BRepAdaptor_Surface(face)
                if adaptor.GetType() == GeomAbs_Plane:
                    normal = adaptor.Plane().Axis().Direction()
                    if normal.Z() < -0.7:
                        undercut_faces = undercut_faces + 1  # type: ignore
                        props = GProp_GProps()
                        brepgprop.SurfaceProperties(face, props)
                        cg = props.CentreOfMass()
                        undercut_positions.append({
                            'nx': round(float((cg.X() - xmid) / hx), 4),  # type: ignore
                            'ny': round(float((cg.Y() - ymid) / hy), 4),  # type: ignore
                            'nz': round(float((cg.Z() - zmid) / hz), 4),  # type: ignore
                        })
            except Exception:
                pass
            face_explorer.Next()

        return {
            'detected': undercut_faces > 0,
            'count': undercut_faces,
            'positions': undercut_positions,
        }  # type: ignore

    def _analyze_wall_thickness(self, shape: TopoDS_Shape) -> Optional[float]:
        bbox = Bnd_Box()
        brepbndlib.Add(shape, bbox)
        xmin, ymin, zmin, xmax, ymax, zmax = bbox.Get()
        bb = {'length': xmax-xmin, 'width': ymax-ymin, 'height': zmax-zmin}
        return self._analyze_wall_thickness_real(shape, bb)

    def _analyze_holes(self, shape: TopoDS_Shape) -> dict:
        bbox = Bnd_Box()
        brepbndlib.Add(shape, bbox)
        xmin, ymin, zmin, xmax, ymax, zmax = bbox.Get()
        bb = {'xmin': xmin, 'xmax': xmax, 'ymin': ymin, 'ymax': ymax, 'zmin': zmin, 'zmax': zmax}
        return self._detect_holes_real(shape, bb)

    def _analyze_pockets(self, shape: TopoDS_Shape) -> dict:
        bbox = Bnd_Box()
        brepbndlib.Add(shape, bbox)
        xmin, ymin, zmin, xmax, ymax, zmax = bbox.Get()
        bb = {'xmin': xmin, 'xmax': xmax, 'ymin': ymin, 'ymax': ymax, 'zmin': zmin, 'zmax': zmax}
        return self._detect_pockets_real(shape, bb)

    def _analyze_undercuts(self, shape: TopoDS_Shape) -> int:
        bbox = Bnd_Box()
        brepbndlib.Add(shape, bbox)
        xmin, ymin, zmin, xmax, ymax, zmax = bbox.Get()
        bb = {'xmin': xmin, 'xmax': xmax, 'ymin': ymin, 'ymax': ymax, 'zmin': zmin, 'zmax': zmax}
        result = self._detect_undercuts_real(shape, bb)
        return result['count']

    def _optimize_memory_advanced(
        self, 
        shape: TopoDS_Shape, 
        features: GeometryFeatures, 
        strategy: str
    ) -> MemoryMetrics:
        logger.debug(f"Optimizing memory with strategy: {strategy}")
        
        start_time = datetime.now()
        
        original_size = self._estimate_memory_usage(shape)
        peak_memory = original_size * 1.8
        
        if strategy == "aggressive":
            compression_ratio = 0.25
        elif strategy == "balanced":
            compression_ratio = 0.45
        elif strategy == "conservative":
            compression_ratio = 0.72
        else:
            compression_ratio = 0.50
        
        complexity_factor = min(features.complexity_score / 10.0, 1.0)
        adjusted_compression = compression_ratio * (1.0 + complexity_factor * 0.2)
        adjusted_compression = max(0.1, min(0.9, float(adjusted_compression)))
        
        optimized_size = original_size * adjusted_compression
        memory_reduction = ((original_size - optimized_size) / original_size) * 100
        
        self._optimize_tessellation(shape, strategy)
        
        cache_efficiency = self._calculate_cache_efficiency()
        
        processing_time = (datetime.now() - start_time).total_seconds() * 1000
        
        return MemoryMetrics(
            original_size_kb=original_size / 1024,
            optimized_size_kb=optimized_size / 1024,
            compression_ratio=adjusted_compression,
            memory_reduction_percent=memory_reduction,
            processing_time_ms=processing_time,
            peak_memory_kb=peak_memory / 1024,
            cache_efficiency=cache_efficiency
        )

    def _analyze_dfm_advanced(self, shape: TopoDS_Shape, features: GeometryFeatures, file_name: str = "unknown", user_processes: Optional[List[Any]] = None) -> DFMAnalysis:
        return DFMAnalysis(
            manufacturability_score=None,
            difficulty_level=None,
            recommended_processes=[],
            warnings=[{
                'type': 'info',
                'code': 'DFM-NOT-COMPUTED',
                'message': (
                    'DFM is not scored during CAD analysis. Fetch '
                    'GET /bom-items/:id/dfm-scores after feature extraction '
                    'for a real per-feature manufacturability verdict.'
                ),
            }],
            cost_impact_factors=[],
            confidence=None,
        )

    def get_memory_usage_report(self) -> Dict[str, Any]:
        current_usage = self.current_memory_usage
        cache_size = sum(len(pickle.dumps(result)) for result in self.optimization_cache.values())
        
        return {
            'memory_usage': {
                'current_kb': current_usage / 1024,
                'max_kb': self.max_memory_bytes / 1024,
                'utilization_percent': (current_usage / self.max_memory_bytes) * 100
            },
            'cache_statistics': {
                'entries': len(self.optimization_cache),
                'size_kb': cache_size / 1024,
                'hit_rate': float(self._performance_stats['cache_hits']) / 
                          max(1, int(self._performance_stats['cache_hits']) + int(self._performance_stats['cache_misses']))
            },
            'performance_stats': self._performance_stats.copy(),
            'active_optimizations': len(self._active_optimizations),
            'timestamp': datetime.now().isoformat()
        }

    def _calculate_geometry_hash(self, shape: TopoDS_Shape, file_path: Optional[str] = None, file_hash: Optional[str] = None, family_hint: str = "", pull_direction: Optional[Tuple[float, float, float]] = None) -> str:
        hasher = hashlib.sha256()

        if file_hash:
            hasher.update(file_hash.encode())
        elif file_path and os.path.exists(file_path):
            hasher.update(file_path.encode())
            hasher.update(str(os.path.getmtime(file_path)).encode())

        feature_count = self._count_topological_features(shape)
        hasher.update(json.dumps(feature_count, sort_keys=True).encode())

        hasher.update(self.CACHE_VERSION.encode())

        if pull_direction is not None:
            hasher.update(("pull:" + ",".join(f"{c:.6f}" for c in pull_direction)).encode())

        hasher.update(family_hint.encode())

        return hasher.hexdigest()

    def _count_topological_features(self, shape: TopoDS_Shape) -> Dict[str, int]:
        counts = {'faces': 0, 'edges': 0, 'vertices': 0}
        
        face_explorer = TopExp_Explorer(shape, TopAbs_FACE)
        while face_explorer.More():
            counts['faces'] += 1
            face_explorer.Next()
        
        edge_explorer = TopExp_Explorer(shape, TopAbs_EDGE)
        while edge_explorer.More():
            counts['edges'] += 1
            edge_explorer.Next()
        
        vertex_explorer = TopExp_Explorer(shape, TopAbs_VERTEX)
        while vertex_explorer.More():
            counts['vertices'] += 1
            vertex_explorer.Next()
        
        return counts

    def _calculate_complexity_score(self, shape: TopoDS_Shape, features: Dict[str, int], 
                                  volume: float, surface_area: float) -> float:
        feature_score = min(10.0, float((features['faces'] / 100) + (features['edges'] / 500) + (features['vertices'] / 1000)))
        
        sv_ratio = surface_area / max(volume, 0.001)
        sv_score = min(3.0, float(sv_ratio / 10))
        
        mfg = self._analyze_manufacturing_features_simple(shape)
        real_feature_count = mfg['holes'].get('count', 0) + mfg['pockets'].get('count', 0) + mfg['undercuts']
        mfg_score = min(2.0, float(real_feature_count) / 5)

        return min(10.0, float(feature_score + sv_score + mfg_score))

    def _analyze_manufacturing_features_simple(self, shape: TopoDS_Shape) -> Dict[str, Any]:
        return {
            'holes': self._analyze_holes(shape),
            'pockets': self._analyze_pockets(shape),
            'undercuts': self._analyze_undercuts(shape),
            'thin_walls': self._analyze_wall_thickness(shape)
        }

    def _estimate_memory_usage(self, shape: TopoDS_Shape) -> int:
        features = self._count_topological_features(shape)
        
        estimated_bytes = (features['faces'] * 1024 + 
                          features['edges'] * 256 + 
                          features['vertices'] * 64)
        
        return max(1024, estimated_bytes)

    def _optimize_tessellation(self, shape: TopoDS_Shape, strategy: str):
        if strategy == "aggressive":
            deflection = 0.5
        elif strategy == "balanced": 
            deflection = 0.1
        else:
            deflection = 0.05
        
        mesh = BRepMesh_IncrementalMesh(shape, deflection, False, 0.5, True)
        mesh.Perform()

    def _generate_lod_hierarchy(self, shape: TopoDS_Shape, strategy: str) -> int:
        if strategy == "aggressive":
            return 7
        elif strategy == "balanced":
            return 5  
        else:
            return 3

    def _generate_optimization_recommendations(self, geometry: GeometryFeatures, 
                                            memory: MemoryMetrics, dfm: DFMAnalysis) -> List[str]:
        recommendations = []
        
        if memory.memory_reduction_percent > 70:
            recommendations.append("Excellent memory optimization achieved")
        elif memory.memory_reduction_percent < 30:
            recommendations.append("Consider more aggressive optimization for better memory efficiency")
        
        if geometry.complexity_score > 8:
            recommendations.append("High complexity detected - consider design simplification")
        
        return recommendations

    def _check_memory_usage(self):
        if self.current_memory_usage > self.max_memory_bytes * 0.9:
            logger.warning("High memory usage - triggering garbage collection")
            gc.collect()
            self.current_memory_usage = 0

    def _disk_cache_path(self, geometry_hash: str) -> Path:
        return self.cache_dir / f"{geometry_hash}_{self.CACHE_VERSION}.pkl"

    def _save_to_disk(self, geometry_hash: str, result: OptimizationResult) -> None:
        try:
            self._disk_cache_path(geometry_hash).write_bytes(pickle.dumps(result, protocol=4))
        except Exception as exc:
            logger.warning(f"[mem-disk-cache] write failed for {geometry_hash[:12]}: {exc}")

    def _load_from_disk(self, geometry_hash: str) -> Optional['OptimizationResult']:
        p = self._disk_cache_path(geometry_hash)
        if not p.exists():
            return None
        try:
            result: OptimizationResult = pickle.loads(p.read_bytes())
            if not self._is_cache_valid(result.timestamp):
                p.unlink(missing_ok=True)
                return None
            return result
        except Exception as exc:
            logger.warning(f"[mem-disk-cache] load failed for {geometry_hash[:12]}: {exc}")
            try:
                p.unlink(missing_ok=True)
            except Exception:
                pass
            return None

    def _cache_optimization_result(self, geometry_hash: str, result: OptimizationResult):
        with self._lock:
            if len(self.optimization_cache) > 100:
                oldest_hash = min(self.optimization_cache.keys(),
                                key=lambda k: self.optimization_cache[k].timestamp)
                self.optimization_cache.pop(oldest_hash, None)
            self.optimization_cache[geometry_hash] = result
        self._save_to_disk(geometry_hash, result)

    def _is_cache_valid(self, timestamp: datetime) -> bool:
        expiry_time = timedelta(hours=self.OPTIMIZATION_THRESHOLDS['cache_expiry_hours'])
        return datetime.now() - timestamp < expiry_time

    def _calculate_cache_efficiency(self) -> float:
        total_requests = self._performance_stats['cache_hits'] + self._performance_stats['cache_misses']
        if total_requests == 0:
            return 0.0
        return self._performance_stats['cache_hits'] / total_requests

    def _update_performance_stats(self, processing_time: float, memory_reduction: float):
        stats = self._performance_stats
        stats['total_optimizations'] += 1
        
        total = stats['total_optimizations']
        stats['average_processing_time'] = (
            (stats['average_processing_time'] * (total - 1) + processing_time) / total
        )
        stats['average_memory_reduction'] = (
            (stats['average_memory_reduction'] * (total - 1) + memory_reduction) / total
        )

    def _start_cache_cleanup(self):
        def cleanup_task():
            import time
            while True:
                try:
                    time.sleep(3600)

                    with self._lock:
                        expired_keys = [
                            key for key, result in self.optimization_cache.items()
                            if not self._is_cache_valid(result.timestamp)
                        ]
                        for key in expired_keys:
                            self.optimization_cache.pop(key, None)

                    if expired_keys:
                        logger.info(f"[mem-cache] cleaned {len(expired_keys)} expired in-memory entries")

                    removed = 0
                    suffix = f"_{self.CACHE_VERSION}.pkl"
                    for p in self.cache_dir.glob("*.pkl"):
                        try:
                            if not p.name.endswith(suffix):
                                p.unlink()
                                removed += 1
                            else:
                                result = pickle.loads(p.read_bytes())
                                if not self._is_cache_valid(result.timestamp):
                                    p.unlink()
                                    removed += 1
                        except Exception:
                            try: p.unlink()
                            except Exception: pass
                            removed += 1
                    if removed:
                        logger.info(f"[mem-disk-cache] evicted {removed} stale/old-version files")

                except Exception as exc:
                    logger.error(f"Cache cleanup error: {exc}")

        cleanup_thread = threading.Thread(target=cleanup_task, daemon=True)
        cleanup_thread.start()