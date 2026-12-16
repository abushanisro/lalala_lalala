import { latheMillingLines, milledFeatureRows, type LatheMillingOp } from './lathe-milling';
import { prefixTrace, sumRuns, traceCalc, traceHasAssumption, traceInput } from './machining-trace';
import { measuredFromDrawing } from '../../shared/core/measured-from-drawing';
import { planSetups, type MillClampings, type SetupApproach, type SetupPlan } from '../setup-axis-rule';
import { nominalThreadDiameterMm, unifiedThreadSize } from '../thread-size';
import { cylindersToTurn, cylindersToTurnFromBlank, ringLabel, type BlankTurningStock, type TurnedCylinder, type TurnedRing } from './turned-diameters';
import { selectWorkholding, type WorkholdingReference, type WorkholdingSelection } from '../workholding/workholding-selection';
import {
  workholdingTooling, type MachiningWorkholdingItem, type WorkholdingCutTimer, type WorkholdingItemPrice, type WorkholdingShop,
} from '../workholding/workholding-tooling';
import type { ExternalThread, KnurlOp } from '../external-threads';
import { RATES_SOURCE_LABEL, isoCoarsePitchMm, HOLE_OP_UNLOAD_SEC, TIGHT_TOLERANCE_REAM_THRESHOLD_MM, MACHINE_REGISTRY, type SurfaceTreatmentDbRate } from '../../shared/core/default-rates.constants';
import { findRouteDataGaps, persistableCycleSec, resolveSetupMinutes, type RankableRoute, type RouteCompatibilityVerdict, type RouteDataGap, type SetupTimeResolution } from '../../shared/core/engine-kernel';
import type { DeepHoleCandidate } from '../operation/deep-hole-routing';
import { isRealHeatTreatmentCallout } from '../operation/wire-edm-routing';
import { wireEdmTime } from '../operation/wire-edm-time';
import {
  checkMachineCapability,
  type PartGeometryForCapability,
} from '../../shared/capability/machine-capability';
import type { MachineCapability } from '../../shared/capability/machine-selection/seed-registry';
import { liveToolingVerdict, type LiveToolWork } from '../capability/live-tooling';
import type { MHRRateInput } from '../../shared/core/cost-engine';
import { computeSustainability } from '../../shared/core/cost-engine';
import type { CalculationTraceStep, CostSummaryDto, FeatureOp, MachineSetupPlan, ProcessLineCost, SourceRef } from '../../../dto/cost-breakdown.dto';
import type { MachiningCapabilityRules } from '../capability-rules';
import { surfaceGrindTime, traverseGrindTime, type GrindingCamRules } from '../operation/grinding-time';
import { MACHINING_REFERENCE_DOMAIN, variableSeed } from '../calculators/machining-source-refs';
import type { StockFacing } from '../../stock/stock-facing';
import { featuresRef, type FeatureOccurrenceRef } from '../feature-occurrences';
import type { GearRoute } from '../operation/gear-routing';
import { cutterRunSeeds, finishingTableSeed, meanStockDepthSeed, removalRateSeed, stockFacingSeeds, type MillingFinishingRow, type OperationLine } from '../operation/operation-sequencer';
import type { TurnedGroove } from '../operation/turned-grooves';
import { timeOperations } from '../operation/time-operations';
import { runMachiningCalculator, runPlanned, type CalcRun, type CalcSeed, type MachiningCalculators, type PlannedRun } from '../calculators/machining-calculator';
import { camToolWearOf, toolWearOf, toolWearTotal, type CamToolCut, type MachiningToolUse, type ToolWearContext, type ToolWearJob } from '../tooling/tool-wear';
import { NO_TOOL_DATA } from '../tooling/tool-wear-operations';
import { CURRENCY_SYMBOLS } from '../../shared/core/default-rates.constants';
import { calculationRef, inputStep, resultStep, seedStep } from '../calculators/machining-source-refs';
import { calculatorDefaultSeed, type ReferenceCalcRun } from '../../shared/calculators/reference-calculator';
import { loadMachiningCalculatorSpec } from '../calculators/machining-calculator-spec';
import {
  keywayBroachingLookupSeeds, deburringLookupSeeds, deepBoreLookupSeeds, isWorkbookField, specLookupSeeds,
  grindingLookupSeeds, gunDrillingLookupSeeds, surfaceGrindingLookupSeeds, hobbingLookupSeeds, shavingLookupSeeds, rotaryBroachingLookupSeeds, jigBoringLookupSeeds, partingLookupSeeds,
  groovingLookupSeeds, rechuckLookupSeeds, wireEdmLookupSeeds, type LookupSeeds, type KeywayBroachReference, type SurfaceGrindingParams, type HobbingReference, type RotaryBroachReference,
} from '../calculators/machining-lookup-seeds';
import { rememberedMaterialClass } from '../material-class';
import { LATHE_CAM_LINES, type CamCatalogOperation, type CamOperation, type CamTime, type LatheCamLine, type LatheCamTime } from '../../cam/cam-time';

// ── Types ─────────────────────────────────────────────────────────────────────

export type MaterialClass =
  | 'aluminum' | 'mild_steel' | 'stainless'
  | 'titanium' | 'copper_alloy' | 'tool_steel' | 'plastic'
  // The cast irons by the matrix the reference workbook tabulates them by, and magnesium (migration 1201). A material is one of these by
  // its database record alone (material-class.ts): the name patterns below never give one.
  | 'gray_iron_ferritic' | 'gray_iron_pearlitic' | 'ductile_iron_ferritic' | 'ductile_iron_martensitic'
  | 'malleable_iron_ferritic' | 'malleable_iron_martensitic' | 'magnesium';

/**
 * A machine class discovered from the database (MachineDiscoveryService),
 * rather than one of a fixed set of TypeScript literals.
 *
 * Replaces the former CNCMachineClass literal union (Section G.2,
 * (an internal plan document)) — every
 * consumer that used to take a fixed 6-member union now takes this instead.
 * The dynamic discovery/route-comparison/registry rewrite (route builders,
 * requirement-builder, MHR_RATE_MACHINE_CLASSES, the MACHINING_CATEGORY_ALIAS
 * removal) is still pending — see the plan's H.2 for the remaining steps.
 *
 * Branded so a raw string literal can't silently satisfy the type by
 * accident — the only legal way to produce one is assertKnownMachineClass,
 * which checks it against a real, request-scoped, DB-discovered set and
 * throws instead of admitting an unrecognized value. This intentionally
 * gives up compile-time exhaustiveness checking (TypeScript can no longer
 * catch "a class is missing from an array" at build time, because the set
 * of valid classes is no longer knowable at build time) in exchange for a
 * loud runtime failure instead of a silent one — the same "explicit
 * reason, never fabricate" discipline the rate-resolution chain already
 * uses for a missing rate.
 */
export type MachineClassId = string & { readonly __machineClassIdBrand: 'MachineClassId' };

class UnknownMachineClassError extends Error {
  constructor(value: string) {
    super(`Unknown machine class "${value}" — not present in the current, DB-discovered set of valid machine classes.`);
    this.name = 'UnknownMachineClassError';
  }
}

/** The only legal way to construct a MachineClassId — see its doc comment. */
export function assertKnownMachineClass(value: string, knownClasses: ReadonlySet<string>): MachineClassId {
  if (!knownClasses.has(value)) {
    throw new UnknownMachineClassError(value);
  }
  return value as MachineClassId;
}

/** Why a cutting line is not timed when the part's cutting is timed by CAM only and it has no programs (user decision 2026-12-09). */
export const NO_CAM_PROGRAM = 'no CAM program: the cutting is timed from the part\'s CAM programs only, generated from its 3D model or its drawing';
/** Why the tapping is not timed when the part's programs do not tap its threads (no thread on the drawing they were planned from). */
/** Why the work the generated CAM programs leave uncut is not costed: its line names it (user decision 2026-12-10). */
export const CAM_NOT_GENERATED = 'the CAM programs generated from the 3D model do not cut';
export const NO_CAM_TAPPING = 'the CAM programs do not tap these threads (they were planned without them), and the cutting is timed from CAM only';

export interface MachiningCostInput {
  volume: number;          // mm³ (finish volume from CAD)
  surfaceArea: number;     // mm²
  maxLength: number;       // mm (bounding box)
  maxWidth: number;
  maxHeight: number;
  holeCount: number;
  // depth_mm: the group's real CAD hole depth (the deepest occurrence), when
  // the part's machining features carry one; absent for parts analysed
  // without it, where drilling discloses its depth assumption instead.
  /** Drilled holes by diameter; `occurrences` = the feature_graph_v2 occurrences counted (feature-occurrences.ts), what their inputs light. */
  holeGroups: Array<{ diameter_mm: number; count: number; depth_mm?: number; occurrences?: FeatureOccurrenceRef[] }>;
  pocketCount: number;
  materialGrade: string | null;
  materialCostPerKg: number;
  materialDensityKgM3: number;
  materialSource: 'db' | 'default';
  // pitchMm/depthMm/isThrough are real, already-extracted per-thread data
  // (CAD-detected tapped_hole.depth_mm, or a drawing-OCR'd pitch) that
  // bom-items.service.ts's resolveThreads() already resolves and passes
  // here. See tapThreadGroups below.
  /** Threads by size; `occurrences` = the tapped holes' feature_graph_v2 occurrences when they come from the CAD (not from a drawing). */
  /** liveCount: of count, the threads off the turning centreline, tapped with a live tool (feature-holes.ts). */
  threads: Array<{ size: string; count: number; pitchMm?: number; depthMm?: number; isThrough?: boolean; occurrences?: FeatureOccurrenceRef[]; liveCount?: number }>;
  /**
   * The drawing's external threads, each turned on its Ring (external-threads.ts splitExternalThreads): the Thread Turning line. Turned
   * families only; their callouts are not in `threads` (which a lathe taps).
   */
  externalThreads?: ExternalThread[];
  /** The drawing's knurls, each on its Ring (external-threads.ts knurlsOnRings): the Knurling line. Turned families only. */
  knurls?: KnurlOp[];
  tightestToleranceMm: number | null;
  gdtFeatureCount: number;
  batchSize: number;
  family: string;
  finishedWeightKg: number;   // net part weight (BOMItem.weight)
  mhrRate: MHRRateInput;      // machine-specific rate for the selected class
  tappingRate: MHRRateInput;
  deburrRate: MHRRateInput;
  inspectionRate: MHRRateInput; // CMM / inspection station — carries amortized MHR when a DB record exists
  // Surface treatment callout from the drawing / coating field ("Type III Hardcoat
  // Black Anodize"); null when the part has none.
  surfaceTreatment: string | null;
  // Digital Factory location — localizes fixture/tooling cost. Defaults to the
  // shared costing default so a missing value never silently prices in the wrong country.
  location?: string;
  // Turned part geometry from CAD (BOMItemsService.resolveTurnedGeometry):
  // the largest turned outer diameter and the length along the turning axis,
  // each with the CAD source it came from, and every turned outer diameter the
  // analysis recognised (rings: each is turned from the bar on its own diameter
  // and length; none = an analysis without them, turned as that one cylinder).
  // Absent for non-turned families.
  turnedGeometry?: {
    diameterMm: number;
    lengthMm: number;
    diameterSource: string;
    lengthSource: string;
    rings?: TurnedRing[];
    /**
     * The hole through the whole part on its turning axis, as the largest round that passes it (the CAD stock model's bore: a stepped
     * bore gives its smallest step). Null or absent: the part is solid on its axis somewhere along its length.
     */
    throughBoreMm?: number | null;
  } | null;
  // Real tblVirtualPartoffInsertCutData rows (MachiningLookupService.getPartoffTable()).
  partoffTable?: any[] | null;
  /**
   * The part's turned grooves (Ring:groove, operation/turned-grooves.ts), by size: a lathe plunges each with a grooving insert (the Plunging
   * line, timed by the Machining - Plunging calculator on tblGrooving). Absent or empty: none. A mill route mills them instead (the
   * sequencer's Groove Milling).
   */
  turnedGrooves?: readonly TurnedGroove[];
  // Real tblGrooving rows (MachiningLookupService.getGroovingTable()): the grooving inserts a groove is plunged with.
  groovingTable?: any[] | null;
  /**
   * The stock the part is cut from: a machined part's is the stock model's choice (costing/stock, stock-machining-cost-summary.ts
   * stockBlankResult), a multi-spindle's its own bar. Absent: no stock is chosen. The engine then prices no material and turns, parts and
   * loads nothing from a size of its own making: each is a named gap.
   */
  blankResult?: {
    form: string;          // 'round_bar' | 'rectangular_bar' | 'billet' | ...
    sizeLabel: string;
    billetVolMm3: number;  // the piece the machine starts from
    utilizationPct: number | null;
    barDiameterMm?: number; // the circle round a bar's corners: what a lathe turns down from
    /**
     * The stock bought per part (mm³), when it is more than the piece the machine starts from: the piece's share of a whole bar or plate,
     * with the bar's end, the cuts and the nest's gaps (costing/stock). The material is priced on it; what is machined away, and the bar
     * a lathe turns down from, stay the piece's. Absent: the piece is what is bought.
     */
    purchasedVolMm3?: number;
    /** What chose the stock, for a calculation's source text. */
    sizeSource?: string;
    /** The stock left on each end of the piece (the stock model's end allowance): what End Facing takes off each face. */
    endAllowanceMm?: number;
    /** A tube's bore: its part-off cuts the wall, not to the centre. */
    tubeIdMm?: number;
    /** What a mill faces off the piece before the part's features (stock/stock-facing.ts). Absent: nothing to face. */
    facing?: StockFacing;
    /** How the stock model arrived at the bar's diameter and its end allowance (calculations over its tables and variables), for the eye. */
    barDiameterRef?: SourceRef;
    endAllowanceRef?: SourceRef;
    /**
     * A near-net blank (a forging or a casting with its own model, costing/near-net): the stock it leaves over each turned diameter and
     * on the part's ends. A lathe turns each diameter down from the blank's surface over it, and no bar is asked for.
     */
    turningStock?: BlankTurningStock;
  };
  /**
   * What cut the piece off its stock before this machine (costing/stock-machining stockCutOffOf): 'saw' = it is loaded as a piece cut to
   * length, so the turning engine prices no Parting; 'parting' = the lathe parts it off the bar. Absent: the engine's own rule (a lathe
   * always parts off).
   */
  stockCutOff?: 'saw' | 'parting';
  // machinability_rating from raw_materials DB (75 = mild steel baseline).
  // Scales MRR: Al 6061 ≈ 150 → 2× faster; SS316 ≈ 35 → 0.47× slower.
  machinabilityRating?: number;
  /**
   * Loading, unloading and reorienting each part (the reference's individual part setup): the componentLoadTime rows,
   * the reference adjustment factor and repetitions, and the number of setups the part's tool axes need (null = not
   * derived, costed as one setup). Unset = the caller does not price it (no line).
   */
  partSetup?: {
    loadTable: any[] | null; adjustmentFactor: number | null; repetitions: number | null; setups: number | null;
    /**
     * The approach directions this machine is given to cut along (setup-axis-rule.ts partSetups), with the angle within which two
     * directions are one. A mill's setups are planned from them by its own axes (planSetups): a 3 axis mill clamps once per side, a
     * 4 axis mill once for all the sides square to its rotary axis, a 5 axis mill once for every side within its tilt of the side it
     * is held on. Absent, or on a machine the rule does not rank: `setups` is the number of clampings.
     */
    approaches?: readonly SetupApproach[] | null; angleToleranceDeg?: number | null;
    /**
     * The machining centre's own times for each setup of each part, seconds (variables clampingTime, unclampingTime,
     * workHolderBlowDownTime): clamping the part, unclamping it, and blowing the chips off the workholder. Null when not staged.
     */
    clampingSec?: number | null; unclampingSec?: number | null; blowDownSec?: number | null;
  } | null;
  /** The material's milling removal rate (tblMillingRemovalRate, mm^3/min); null or unset = not on file. */
  millingRemovalRateMm3PerMin?: number | null;
  /** The material's finishing end mill and how it runs (tblMillingFinishing): what finishes the surfaces of a part with no feature data. */
  millingFinishing?: MillingFinishingRow | null;
  /**
   * The machining variables' rapidTransferDistanceFactor (memory/machining/variables.csv, migration 639): x the part's box length, the
   * typical distance of a rapid move between the features the mill cuts. Null = not on file: the milling line's rapids are a named gap.
   */
  rapidTransferDistanceFactor?: number | null;
  // The part's sequenced operations (feature_graph_v2, operation-sequencer.ts): each feature's own, and on a milled route the
  // Bulk Milling of the stock around the part (stock-excess.ts). When absent, the whole stock-to-part volume is one Bulk Milling
  // operation ((stock volume − part volume) / MRR).
  /** The part's sequenced operations, planned before the machine is chosen: each route times them on its own machine (timeOperations). */
  featureOps?: OperationLine[];
  /**
   * The part's time by its CAM programs (costing/cam/cam-time.ts): when present, the milling, drilling and (when the programs tap)
   * tapping lines take it in place of the calculators' time, on every mill able to make the part (user decision 2026-12-08).
   */
  cam?: CamTime | null;
  /**
   * The part's time by its lathe programs (cam-time.ts latheCamTimeOf), on this route's lathe: each line its operations make (End
   * Facing, Rough and Finish Turning, Drilling, ID Turning, and what its live tools tap and mill) takes their time in place of the
   * calculators', the calculators' minutes kept beside it (user decision 2026-12-09, "CAM for every machine"). Read by the turning
   * engine only.
   */
  latheCam?: LatheCamTime | null;
  /**
   * The part's cutting is timed by CAM and by nothing else (user decisions 2026-12-09: "no CAM = not costed"): with no programs (`cam`
   * null on a mill, `latheCam` null on a lathe) the lines CAM times (a mill's milling, drilling and tapping; a lathe's LATHE_CAM_LINES)
   * are not timed by the calculators but named as gaps, so a calculator's time can never be quoted; with programs, a lathe line they
   * cut nothing of is no line. Unset: the calculators time what CAM does not (parts CAM is not asked for).
   */
  camOnly?: boolean;
  /** The part has only its 2D drawing: its sizes are the drawing's reading, and the summary's source lines say so (measured-from-drawing.ts). */
  fromDrawing?: boolean;
  /**
   * The sequenced operations on the features a lathe mills with a live tool: the part's keyways that are not broached, and its slots
   * (lathe-milling.ts). The turning engine prices each operation name as a line of the lathe; the milling engine does not read it
   * (featureOps holds them there). Unset or empty = the part has none.
   */
  latheMilling?: LatheMillingOp[];
  // The drawing callout costed by the reference surface-treatment engine
  // (BomItemsService.resolveSurfaceTreatmentDbRate). Null = the callout names no
  // reference process: no line, a warning.
  surfaceTreatmentDbRate?: SurfaceTreatmentDbRate | null;
  /** What the part's workholding is chosen from, for each setup on the route's machine. Absent: none is chosen or shown. */
  workholding?: MachiningWorkholdingInput | null;
  // Real process_calculator_mappings identity per machine class, resolved by the
  // caller (BomItemsService.resolveProcessIdentities()) — never hardcoded here.
  // Looked up per-line by that line's own rate.machineClass; a class missing from
  // this map is simply omitted from the line, not fabricated.
  processIdentityByMachineClass?: Record<string, { processGroup: string; processRoute: string; operation: string }>;
  // Real, hardness-matched tblDeburring linear edge speed (MachiningLookupService
  // .getDeburrParams), resolved once by the async caller. Replaces a
  // previously uncited flat 0.5 constant when present; falls back to it,
  // disclosed as a fallback, when the real rate isn't available.
  deburrLinearSpeedMmPerSec?: number | null;
  // The tblDeburring row that speed came from.
  deburrMatch?: { table: string; row: Record<string, string | number> } | null;
  // Gear/spline teeth the cad-engine recognised (machining_features AxiGroove):
  // tooth count, tip/root diameter and face width, all measured from the B-Rep.
  toothForms?: Array<{ tooth_count: number; tip_diameter_mm: number; root_diameter_mm?: number; face_width_mm: number }>;
  // Hob Machine rate (mhr_records 'hob_machine') for the Hobbing line.
  hobRate?: MHRRateInput;
  // tblHobbing / tblAnsiHobbing / defaultNumStarts — see hobbingLookupSeeds.
  hobbing?: HobbingReference | null;
  // How each gear is cut and finished (gear-routing.ts: tblGearQuality + the
  // drawing's gear callouts), the shaving reference and the Shaver rate.
  gearRoute?: GearRoute | null;
  shaving?: { rows: any[]; maxWorkpieceRpm: number | null } | null;
  shaverRate?: MHRRateInput;
  // Polygons (CAD polygon rings, kept only when the drawing carries a polygon
  // callout — bom-items.service.ts resolvePolygons). A socket is rotary
  // broached on the part's own machine after its pilot hole is drilled; a
  // boss (polygon turning) is reported, not priced.
  polygons?: Array<{ kind: 'socket' | 'boss'; sides: number; acrossFlatsMm: number; depthMm: number; count: number }>;
  rotaryBroach?: RotaryBroachReference | null;
  // Real sharp-edge length of the part, measured by the cad-engine from the
  // B-Rep (machining_features.edges.sharp_edge_length_mm, shared/edge_length.py).
  // sharpEdgeFaceIds: the faces meeting at those edges (edges.sharp_edge_face_ids), lit for the deburring line; absent for older analyses.
  // Absent for parts analysed before that measurement existed.
  sharpEdgeLengthMm?: number | null;
  sharpEdgeFaceIds?: number[] | null;
  // The machining calculators (calculators / calculator_fields, mapped per
  // operation in process_calculator_mappings), keyed by operation name. Every
  // machining cycle time is evaluated from these stored formulas; the engine
  // only supplies their inputs. See ../calculators/machining-calculator.ts.
  machiningCalculators?: MachiningCalculators | null;
  // Real tblInstallingTurningWorkholders rows (MachiningLookupService.getWorkholderTable()).
  workholderTable?: Array<{ Name?: string; 'Install And Remove Time (min)'?: number }> | null;
  // Deep-hole routing (Gun Drilling / Deep Bore Machine) -- new; see
  // deep-hole-routing.ts for the real L/D>5 threshold and the real,
  // disjoint diameter split (gun_drill: 3-50mm, deep_bore_machine: 50-
  // 600mm) between these two real, previously-unwired machine classes.
  // Candidates are pre-split by the caller (splitDeepHoleOccurrences) from
  // the SAME fgv2Features buildOperationSequence() reads, with those
  // occurrences already removed from what was passed to the sequencer --
  // never double-counted against the regular "Drill" op inside "CNC
  // Milling". Raw table/materials rows (not pre-matched params) so each
  // candidate's own real diameter is matched here, per-occurrence, exactly
  // like Reaming's reamTable above.
  gunDrillCandidates?: DeepHoleCandidate[];
  deepBoreCandidates?: DeepHoleCandidate[];
  gunDrillTable?: any[] | null;
  deepBoreMaterials?: any[] | null;
  gunDrillRate?: MHRRateInput;
  deepBoreRate?: MHRRateInput;
  // Cylindrical Grinding (new; turned parts only) -- real drawing-extracted
  // Ra (surface roughness, microns), same real field injectDrawingIntelligence
  // already reads for the milled path (di.surfaceFinishRa/surface_finish_ra),
  // now also threaded into the turned path. tblGtolProcessCapabilities.json
  // (1284 real rows) gives a real, sourced ceiling: Turning and Milling Fine
  // both bottom out at Ra 0.4um best-case (capability-rules.ts grindingRaTriggerUm)
  // -- a drawing calling for anything tighter genuinely cannot be met by
  // turning alone and needs real grinding. cylindricalGrindingParams is
  // resolved once per part (one material class, no per-occurrence diameter
  // variation the way Gun Drilling/Deep Bore need) via
  // MachiningLookupService.getCylindricalGrindingParams' real 2-hop
  // material-code bridge (tblCylindricalGrinding has no hardness column of
  // its own).
  tightestRaMicron?: number | null;
  cylindricalGrindingParams?: {
    workSpeedMMin: number; roughInfeedMm: number; finishInfeedMm: number;
    roughAxialFeedRevMm: number; finishAxialFeedRevMm: number; dataFound: boolean; materialCutCode?: string; toolType?: string;
  } | null;
  cylindricalGrindingRate?: MHRRateInput;
  // Jig Boring (new) -- a real, tighter tier ABOVE Reaming (see
  // capability-rules.ts). finishBoringTable is the
  // real tblBoringV2 "Finish Boring" rows (real hardness column, matched
  // the same way reamTable is), fetched once by the async caller.
  jigBoreTable?: any[] | null;
  jigBoreRate?: MHRRateInput;
  // Finishing-process thresholds and pass counts from the staged reference
  // data (capability-rules.ts: variables + tblGtolProcessCapabilities). Null
  // = not staged: no grinding / jig line is added and capabilityRulesMissing
  // names what is absent.
  capabilityRules?: MachiningCapabilityRules | null;
  /** The occurrences the inspection covers (inspectedFeatures over the part's feature_graph_v2): listed and lit on the inspection line. */
  inspectedFeatures?: Array<{ featureId: string; occurrenceIndex: number }>;
  capabilityRulesMissing?: string[];
  // Jig Grind (new) -- shares Jig Boring's real tolerance ceiling, routed
  // by a real, disclosed heat-treat-callout classifier instead (see
  // isRealHeatTreatmentCallout's own doc comment) -- mutually exclusive
  // with Jig Boring, never both on the same part.
  heatTreatment?: string | null;
  jigGrindRate?: MHRRateInput;
  // Internal Grinding -- applies to milled AND turned parts alike (unlike
  // Cylindrical Grinding, OD-only). Its own tblInternalGrinding values
  // (MachiningLookupService.getInternalGrindingParams, same material-code
  // bridge), and its own rate.
  internalGrindingParams?: GrindingParams | null;
  internalGrindingRate?: MHRRateInput;
  // Surface Grinding — every CAD planar face (a title-block Ra applies to
  // every surface), same Ra trigger as the other grinding lines. Faces are
  // grouped by size; lengthMm is the face's longest extent, widthMm its area
  // divided by that length.
  planarFaces?: Array<{ lengthMm: number; widthMm: number; count: number }>;
  surfaceGrindingParams?: SurfaceGrindingParams | null;
  surfaceGrindingRate?: MHRRateInput;
  // Keyway Broaching (new) -- real "keyway" occurrences pulled out of
  // fgv2Features by splitKeywayOccurrences() BEFORE buildOperationSequence
  // runs (same pre-filter pattern as gunDrillCandidates/deepBoreCandidates
  // above), each carrying its own real length/width/depth_mm. Genuinely
  // LINEAR stroke-based physics (time = stroke length / cutting speed),
  // not the rotary MRR every other feature-based op in this file uses --
  // see computeKeywayBroachingLine.
  keywayCandidates?: Array<{ lengthMm: number; widthMm: number; depthMm: number; count: number }>;
  // The reference keyway broaches (pull type / shim type) and positioning
  // times — see keywayBroachingLookupSeeds.
  keywayBroach?: KeywayBroachReference | null;
  broachRate?: MHRRateInput;
  // Wire EDM (new) -- real "slot" occurrences pulled out of fgv2Features by
  // splitWireEdmOccurrences() (wire-edm-routing.ts) ONLY when a real heat-
  // treat callout is present -- same pre-filter pattern as
  // keywayCandidates above, gated on isRealHeatTreatmentCallout instead of
  // being unconditional. Real per-material Roughing+Finishing
  // FeedRateMmPerMin physics (tblWireEDMing), applied as one rough pass +
  // one finish pass over the real cut-path length -- same 2-pass linear
  // shape as Keyway Broaching, not rotary MRR.
  wireEdmCandidates?: Array<{ lengthMm: number; widthMm?: number | null; thicknessMm?: number | null; opening?: string | null; count: number; occurrences?: FeatureOccurrenceRef[] }>;
  wireEdmParams?: {
    roughFeedRateMmPerMin: number; finishFeedRateMmPerMin: number; dataFound: boolean; materialCutCode?: string; toolType?: string;
  } | null;
  wireEdmRate?: MHRRateInput;
  /** The machining workbook's cutting data and tool prices, for the workbook-form calculators (migration 1137). */
  workbook?: MachiningWorkbookInput | null;
  // Real, distinct operation names per machine class (new) --
  // BOMItemsService.resolveMachiningOperationCategories, queried from
  // process_taxonomy_operations (migration 754, real
  // memory/machining/operations_full.json compound strings). Used by
  // resolveOperationName() below to confirm each line's own operation name
  // against the real catalog for that machine class instead of trusting a
  // string literal written in this file to still match it.
  realOperationCategories?: Record<string, string[]> | null;
  // Real, spindle-count-resolved multi-station splitting for Rough Turning
  // on a Simultaneous Turning machine (MachiningLookupService.
  // getMultiSpindleOpSplit('Ring', 'Rough Turning', mhrRate.numberSpindles),
  // migration 785 — tblMultiSpindleOpSplitting/Thresholds). null/absent for
  // every other machine class, or when the resolved machine has no real
  // spindle count on file. Only Rough Turning is covered — no real per-hole
  // depth is tracked for turned parts in this function (holeGroups here
  // carries diameter only), so the SimpleHole/Drilling|Pecking threshold
  // from the same real table is a disclosed gap, not silently applied.
  roughTurningOpSplit?: { shouldSplit: boolean; numberOfOperations: number; thresholdRatio: number | null; dataFound: boolean } | null;
}

export interface MachiningCapabilityResult {
  overallCapable: boolean;
  machineCapabilityWarnings: string[];
}

// ── Material class detection ──────────────────────────────────────────────────

/**
 * The machining class of a grade. Inside a costing, the class its database record gives it, which the costing resolved once and
 * remembered (material-class.ts): every reader of the class then agrees, wherever it sits. Otherwise the class is read off the grade's
 * name, with mild steel for no grade and for a name no pattern knows: what a grade no database material matched is costed as.
 */
export function detectMaterialClass(grade: string | null): MaterialClass {
  return rememberedMaterialClass(grade) ?? materialClassFromName(grade);
}

/** The class read off a grade's name alone. Kept for a grade the database does not hold; a database material's class is its record's. */
export function materialClassFromName(grade: string | null): MaterialClass {
  if (!grade) return 'mild_steel';
  const g = grade.toUpperCase();
  if (/ALUMIN|\bAL\s?\d|\bAL\b|\bAA\s?\d|6061|6063|6082|7075|7050|5052|5083|5754|2024|2011|3003|1100/.test(g)) return 'aluminum';
  // `\bSS\b` (not a bare `SS\b`, which matched the tail of BRASS) and the L grades.
  if (/\bSS\b|\bSS\s?\d|STAINLESS|\b30[34]L?\b|\b316L?\b|17-4|17-7|INCONEL|DUPLEX/.test(g)) return 'stainless';
  if (/\bTI\b|TI-6|GRADE 5|GRADE 2/.test(g)) return 'titanium';
  if (/BRASS|BRONZE|C36|C26|COPPER/.test(g)) return 'copper_alloy';
  if (/P20|H13|D2\b|M2\b|TOOL STEEL/.test(g)) return 'tool_steel';
  if (/DELRIN|POM|ACETAL|\bPA6\b|\bPA66\b|\bPA\d|\bNYLON\b|\bABS\b|\bPEEK\b|\bPTFE\b|\bULTEM\b|POLYCARBONATE|\bPC\b|\bPP\b|\bPE\b|\bHDPE\b|\bLDPE\b|PLASTIC/.test(g)) return 'plastic';
  return 'mild_steel';
}

// Real ops that buildOperationSequence() emits into the milling bucket's own
// featureOps array but that are billed as their OWN dedicated process line at
// their OWN dedicated rate elsewhere (Tapping at tappingRate, Deburring at
// deburrRate — see computeMillingCostSummary's own doc comment on this
// exact set, just below). Exported (not a local const) so
// bom-items.service.ts's buildMachiningFeatureBreakdown — which builds the
// UI-visible per-operation list for this SAME milling line — filters by
// the exact same real set instead of an independently hand-kept copy that can
// (and did) drift from this one.
export const MILLING_DOUBLE_BILLED_ELSEWHERE = new Set(['Tapping', 'Deburr']);

// The drilling a mill does (operation-sequencer.ts names): a line of its own on the mill, "Drilling", beside the milling line, as Tapping is.
// Its time is taken out of the milling line, never added on top: both lines are the same station calculator ("Machining - Milling") run on
// their own operations, so their tool changes and rapid moves are each operation's own and the two add up to the one line they were.
// Exported so the service's per-operation breakdown puts each operation under the line that times it.
export const MILLING_DRILLING_OPERATIONS = new Set(['Center Drilling', 'Drilling', 'Step Drilling']);

// The real process name for a machine class, per memory/machining/
// processes.csv's own 43-process catalog (e.g. "3 Axis Mill", "5 Axis Mill",
// "2 Axis Bar Feed Lathe with Sub Spindle") — MACHINE_REGISTRY's
// machineClassKeywords[0] for every Machining class is already exactly that
// real name (used elsewhere for MHR machine-name matching). Replaces the
// generic, class-blind "CNC Milling"/"CNC Setup" literals that used to name
// this line and its setup-fallback warning regardless of which real class
// was actually selected and costed — a 5-axis-mill part previously showed
// "CNC Milling", identical to a 3-axis-mill part, with no real process
// distinction. Falls back to the raw class id only if a class is somehow
// missing from the registry (never crashes on an unrecognized class).
export function realProcessName(machineClass: MachineClassId): string {
  const entry = (MACHINE_REGISTRY as Record<string, { machineClassKeywords: readonly string[] }>)[machineClass as unknown as string];
  return entry?.machineClassKeywords?.[0] ?? (machineClass as unknown as string);
}

// The "Machining - Milling" calculator input each sequenced operation counts toward (operation-sequencer.ts
// names, which are the reference catalog's). An operation not listed is "Other Operations Time".
const MILLING_TIME_INPUT: Record<string, string> = {
  'Facing': 'Facing Time',
  'Rough Milling': 'Rough Milling Time', 'Bulk Milling': 'Rough Milling Time',
  'Fine Finish Milling': 'Finish Milling Time',
  'Contouring': 'Contouring Time', 'Perimeter Milling': 'Contouring Time',
  'Slot Milling': 'Slot and Groove Milling Time', 'Groove Milling': 'Slot and Groove Milling Time', 'Obround Slot Milling': 'Slot and Groove Milling Time',
  'Center Drilling': 'Hole Making Time', 'Drilling': 'Hole Making Time', 'Step Drilling': 'Hole Making Time', 'Boring': 'Hole Making Time',
  'Countersinking': 'Hole Making Time',
  'Chamfering': 'Edge Treatment Time', 'Filleting': 'Edge Treatment Time', 'Concave Fillet Milling': 'Edge Treatment Time',
};

/** What the milling line's moves between operations are timed on: the machine, and the part's size for its rapid moves. */
export interface MillingMoves {
  mhrRate: MHRRateInput;
  location?: string | null;
  /** The part's box length (mm): the rapid transfer distance is rapidTransferDistanceFactor x it. */
  partBoxLengthMm: number | null;
  /** The part's CAD bounding box (mm), when known: what the box length is read from. */
  partBox?: { lengthMm: number; widthMm: number; heightMm: number } | null;
  rapidTransferDistanceFactor: number | null;
}

/** The operations one tool makes at every size (their runs time each hole at its own diameter). */
const ONE_TOOL_OPERATIONS: ReadonlySet<string> = new Set(['Center Drilling', 'Countersinking']);

// The cutter size an operation's calculator run states, by the field each calculator names it.
const CUTTER_FIELDS = ['Cutter Diameter', 'Tool Diameter', 'Hole Diameter', 'Step Diameter', 'Thread Diameter', 'Keyway Width', 'Initial Diameter', 'Final Diameter'];

/**
 * The cutters an operation uses: one per calculator run, by the operation and the cutter size the run states (a Ø6 and a Ø8 drill are two).
 * A run that states no cutter size uses one tool whatever the feature's size: one spot drill centres every hole, one chamfer mill breaks
 * every edge. An operation with no calculator run is told apart by its feature's diameter, the only size it carries.
 */
function cuttersOf(o: NonNullable<MachiningCostInput['featureOps']>[number]): string[] {
  // A spot drill and a 90 degree countersink are one tool for every hole: their runs state the hole's size for the speed, not a tool's.
  if (ONE_TOOL_OPERATIONS.has(o.name)) return [`${o.name}|`];
  if (!o.plan?.length) return [`${o.name}|${o.diameterMm ?? ''}`];
  return o.plan.map((p) => {
    const field = CUTTER_FIELDS.find((f) => p.seeds[f] != null);
    return `${o.name}|${field ? p.seeds[field]!.value : ''}`;
  });
}

/** The selected machine's rapid traverse rate (mhr_records.specs, migration 1141): the milling line's rapid moves are at it. */
export function rapidTraverseSeed(rate: MHRRateInput, location: string | null | undefined): Record<string, CalcSeed> {
  if (rate.rapidTraverseMmPerMin == null) return {};
  const column = 'specs.rapid_traverse_mm_per_min';
  const machineId = machineRecordId(rate);
  return {
    'Rapid Traverse Rate': {
      value: rate.rapidTraverseMmPerMin, source: `Machine: ${rate.machineName ?? 'selected machine'} ${column} (mhr_records)`,
      ...(machineId ? { ref: { kind: 'machine' as const, machineId, machineName: rate.machineName ?? '', machineClass: rate.machineClass, location: location ?? null, column } } : {}),
    },
  };
}

/**
 * The milling calculator's inputs: the part's sequenced operation times by group, with the operations behind each; then the moves
 * between them: the cutters the operations use (a tool change each), the features they cut (a rapid move to each), the part's box length
 * and the machining variable that make the rapid distance, and the machine's rapid traverse rate.
 */
function millingSeeds(featureOps: NonNullable<MachiningCostInput['featureOps']>, moves: MillingMoves): Record<string, CalcSeed> {
  const groups = new Map<string, { sec: number; ops: Set<string>; featureIds: Set<string> }>(
    [...new Set(Object.values(MILLING_TIME_INPUT)), 'Other Operations Time'].map((g) => [g, { sec: 0, ops: new Set<string>(), featureIds: new Set<string>() }]),
  );
  for (const o of featureOps) {
    if (MILLING_DOUBLE_BILLED_ELSEWHERE.has(o.name)) continue;
    const g = groups.get(MILLING_TIME_INPUT[o.name] ?? 'Other Operations Time')!;
    g.sec += o.timeSec;
    g.ops.add(o.name);
    for (const id of o.featureIds ?? []) g.featureIds.add(id);
  }
  // The operation sequence, one step per operation, under the time group each counts toward: what a group with no features opens.
  const sequenced = featureOps.filter((o) => !MILLING_DOUBLE_BILLED_ELSEWHERE.has(o.name));
  const sequenceRef = (field: string): SourceRef => calculationRef(`${field}: the operation sequence`, [
    ...sequenced.map((o) => inputStep(o.name, 's', o.timeSec, `Counts toward ${MILLING_TIME_INPUT[o.name] ?? 'Other Operations Time'}`)),
    resultStep(field, 's', groups.get(field)?.sec ?? 0, `Sum of the operations that count toward ${field} (none on this part: 0)`),
  ]);
  const groupSeeds = Object.fromEntries([...groups].map(([field, g]) => [field, {
    value: g.sec,
    source: g.ops.size > 0 ? `CAD features: ${[...g.ops].join(', ')} (operation sequence)` : 'CAD features: none of this group on the part',
    // The operations the time adds up, by their place in the sequence: their own steps follow the line's (sequencedSteps).
    sumOf: sequenced.flatMap((o, operation) => ((MILLING_TIME_INPUT[o.name] ?? 'Other Operations Time') === field
      ? [{
        operation, name: o.name, seconds: Math.round(o.timeSec * 1e4) / 1e4,
        ...(o.count != null ? { count: o.count } : {}),
        ...(o.timeFactor != null && o.timeFactor !== 1 ? { factor: o.timeFactor } : {}),
      }]
      : [])),
    // The features the time was computed on: the calculator input shows them on the model. A group of no feature (nothing of it on the
    // part, or an operation on the stock): the sequence its time is summed from.
    ref: g.featureIds.size > 0 ? { kind: 'features' as const, label: field, features: [...g.featureIds].map((featureId) => ({ featureId })) } : sequenceRef(field),
  }]));
  // The moves: only an operation that cuts (has a time) changes to its cutter and moves to its features.
  const cutting = featureOps.filter((o) => !MILLING_DOUBLE_BILLED_ELSEWHERE.has(o.name) && o.timeSec > 0);
  const tools = new Set(cutting.flatMap(cuttersOf));
  const visits = cutting.reduce((n, o) => n + (o.count ?? 1), 0);
  const toolsRef = calculationRef('Tools: one per operation and cutter size', [
    ...cutting.map((o) => inputStep(o.name, null, [...new Set(cuttersOf(o))].map((c) => c.split('|')[1] || 'one tool').join(', '), `Cutter size${cuttersOf(o).length === 1 ? '' : 's'} its calculator runs state`)),
    resultStep('Tools', null, tools.size, 'The distinct operation and cutter size pairs'),
  ]);
  const visitsRef = calculationRef('Feature Visits: the features the operations cut', [
    ...cutting.map((o) => inputStep(o.name, null, o.count ?? 1, 'CAD: the features (or holes) the operation cuts')),
    resultStep('Feature Visits', null, visits, 'Sum of the features each cutting operation visits'),
  ]);
  const box = moves.partBox;
  const boxRef: SourceRef | undefined = box ? calculationRef('Part Box Length', [
    inputStep('Bounding box length', 'mm', box.lengthMm, 'CAD: the part\'s bounding box'),
    inputStep('Bounding box width', 'mm', box.widthMm, 'CAD: the part\'s bounding box'),
    inputStep('Bounding box height', 'mm', box.heightMm, 'CAD: the part\'s bounding box'),
    resultStep('Part Box Length', 'mm', moves.partBoxLengthMm ?? 0, 'The bounding box length'),
  ]) : undefined;
  return {
    ...groupSeeds,
    'Tools': { value: tools.size, source: `Operation sequence: the cutters of ${[...new Set(cutting.map((o) => o.name))].join(', ') || 'no operation'}, one per operation and cutter size`, ref: toolsRef },
    'Feature Visits': { value: visits, source: 'Operation sequence: the features the operations cut', ref: visitsRef },
    ...(moves.partBoxLengthMm != null && moves.partBoxLengthMm > 0 ? { 'Part Box Length': { value: moves.partBoxLengthMm, source: 'CAD: the part\'s bounding box length', ...(boxRef ? { ref: boxRef } : {}) } } : {}),
    ...(moves.rapidTransferDistanceFactor != null && moves.rapidTransferDistanceFactor > 0
      ? { 'Rapid Transfer Distance Factor': variableSeed(moves.rapidTransferDistanceFactor, 'rapidTransferDistanceFactor') } : {}),
    ...rapidTraverseSeed(moves.mhrRate, moves.location),
  };
}

/**
 * The calculator steps of the operations a station line adds up, after the line's own: each under its operation's name and numbered by
 * its place in the sequence, as the line's time inputs list them (millingSeeds' sumOf). Two pockets rough milled are two operations.
 */
function sequencedSteps(ops: NonNullable<MachiningCostInput['featureOps']>): CalculationTraceStep[] {
  return ops.filter((o) => !MILLING_DOUBLE_BILLED_ELSEWHERE.has(o.name))
    .flatMap((o, operation) => prefixTrace(`${o.name} ·`, o.trace ?? []).map((s) => ({ ...s, operation })));
}

// ── Drill cycle time (real, material-aware physics) ──────────────────────────
// Replaces the previous flat per-diameter-bucket table (8/14/22/40 sec,
// identical regardless of material) with resolveDrillingSpeedFeed()'s real,
// sourced HSS surface-speed/feed data — the same function
// resolveHoleOperationCycleTimeSec (bom-items.service.ts) already uses for
// Counterboring/Countersinking. Standard RPM/feed drilling physics:
//   RPM = (surfaceSpeed_m_min × 1000) / (π × diameter_mm)
//   feed_mm_per_min = RPM × feed_mm_per_rev
//   cycleTimeSec = (depth_mm / feed_mm_per_min) × 60
// plus a fixed approach/retract/unload allowance (HOLE_OP_UNLOAD_SEC — same
// disclosed motion-overhead constant the counterbore/countersink path uses).
//
// holeGroups carries diameter+count but no real per-hole depth (unlike
// threads, which now do via resolveThreads' tapped_hole.depth_mm). Depth is
// estimated as 2.5× diameter — the same disclosed through-hole
// depth-to-diameter assumption already used by operation-sequencer.ts's
// feature-driven path (drillTimeSec's `diamMm * 2.5` fallback) — harmonized
// here rather than inventing a second, different ratio for the same
// situation.
const DRILL_DEPTH_TO_DIAMETER_RATIO = 2.5;

// Core rotary-cutting-tool physics (RPM/feed/depth → time), shared by every
// hole-family operation that resolves its own real speed/feed from a
// per-operation source: drilling (resolveDrillingSpeedFeed, material-family
// data), counterbore and reaming (real per-diameter tblCounterboring/
// tblReaming rows via MachiningLookupService, resolved by the caller —
// operation-sequencer.ts is a pure no-DB-calls function, so it receives
// already-resolved speed/feed values, not a material grade to re-derive
// them from). One formula, three real data sources, not three copies of
// the same physics.
export function computeRotaryCycleSec(
  diameterMm: number,
  surfaceSpeedMMin: number,
  feedMmPerRev: number,
  depthMm: number,
): number {
  if (diameterMm <= 0) return 0;
  const rpm = (surfaceSpeedMMin * 1000) / (Math.PI * diameterMm);
  const feedMmPerMin = rpm * feedMmPerRev;
  const machiningTimeSec = feedMmPerMin > 0 ? (depthMm / feedMmPerMin) * 60 : 0;
  return machiningTimeSec + HOLE_OP_UNLOAD_SEC;
}

interface DrillCycle {
  /** Seconds for the holes; null when a real input or the calculator is missing. */
  sec: number | null;
  /** The calculator run, with its inputs, to time the holes again on a route's machine (timeOperations). Absent when nothing could be planned. */
  plan?: PlannedRun;
  trace: CalculationTraceStep[];
  missing: string[];
  calculatorId: string | null;
  calculatorVersion: number | null;
  lookups: CalcRun['lookups'];
  /** The calculator's outputs (its Tool Cost per Part, INR, among them); absent when it did not run. */
  outputs?: Record<string, number>;
  /** The tool the run is cut with, as the job its wear is costed from; none for a run that was not timed. */
  toolJobs?: ToolWearJob[];
}

/**
 * Drilling time for `holes` holes of one diameter, evaluated by the
 * "Drilling" machining calculator: CAD diameter and depth, cutting speed and
 * feed from the real tblDrilling row (resolveDrillingParams). Missing CAD
 * depth or table row → no time, the missing input named.
 */
export function computeDrillCycle(
  diameterMm: number,
  materialGrade: string | null | undefined,
  depthMm: number | null | undefined,
  workbook: MachiningWorkbookInput | null | undefined,
  calculators: MachiningCalculators | null | undefined,
  holes = 1,
  occurrences?: readonly FeatureOccurrenceRef[],
  /** The machine the holes are drilled on (its spindle limit); none when they are planned before the machine is chosen. */
  machine: Record<string, CalcSeed> = {},
): DrillCycle {
  return workbookCycle('Drilling', workbook, calculators, detectMaterialClass(materialGrade ?? null), holeSeeds(diameterMm, depthMm, holes, occurrences), machine);
}

/** A workbook-form calculator run (hole making: Drilling, Reaming, Step Drilling, Boring; milling: Facing, Rough, Slot and Plunge Milling) on the workbook's data for the material, planned and run. */
export function workbookCycle(
  operation: string, workbook: MachiningWorkbookInput | null | undefined, calculators: MachiningCalculators | null | undefined,
  matClass: MaterialClass, seeds: Record<string, CalcSeed>, machine: Record<string, CalcSeed>,
): DrillCycle {
  const lookup = workbookSeeds(workbook, operation, null, matClass, seeds);
  const plan: PlannedRun = { operation, seeds: { ...seeds, ...lookup.seeds }, ...(lookup.missing.length > 0 ? { lookupMissing: lookup.missing } : {}) };
  return cycleOf(runPlanned(calculators, plan, machine), plan, calculators);
}

/** The largest hole the workbook's drills reach for the material (its drilling table's top band); null when it has none for it. */
export function largestDrillMm(workbook: MachiningWorkbookInput | null | undefined, matClass: MaterialClass): number | null {
  const groups = (workbook?.tables.tblCuttingMaterialGroup ?? []) as Array<{ MaterialClass?: string; DrillReamMaterial?: string }>;
  const group = groups.find((r) => r.MaterialClass === matClass)?.DrillReamMaterial;
  const rows = (workbook?.tables.tblDrillReamData ?? []) as Array<{ WorkMaterial?: string; Operation?: string; DiameterMaxMm?: number | string }>;
  const bands = rows.filter((r) => r.WorkMaterial === group && r.Operation === 'Drilling').map((r) => Number(r.DiameterMaxMm)).filter(Number.isFinite);
  return bands.length > 0 ? Math.max(...bands) : null;
}

/** The workbook's drilling-table row of the material's largest drill (its top band): where a bored hole's initial diameter is read. */
export function largestDrillRef(workbook: MachiningWorkbookInput | null | undefined, matClass: MaterialClass, largestMm: number): SourceRef | undefined {
  const groups = (workbook?.tables.tblCuttingMaterialGroup ?? []) as Array<{ MaterialClass?: string; DrillReamMaterial?: string }>;
  const group = groups.find((r) => r.MaterialClass === matClass)?.DrillReamMaterial;
  if (!group) return undefined;
  return { kind: 'lookup', domain: MACHINING_REFERENCE_DOMAIN, table: 'tblDrillReamData', column: 'DiameterMaxMm', row: { WorkMaterial: group, Operation: 'Drilling', DiameterMaxMm: largestMm } };
}

/**
 * Boring a hole the drills do not reach, from the largest drilled diameter to the hole's (Internal Boring on a lathe, Boring on a
 * mill: the workbook's Internal Boring sheet).
 */
export function computeBoreCycle(
  operation: 'ID Turning' | 'Boring', initialMm: number, finalMm: number, lengthMm: number | null | undefined, bores: number,
  matClass: MaterialClass, workbook: MachiningWorkbookInput | null | undefined, calculators: MachiningCalculators | null | undefined,
  occurrences?: readonly FeatureOccurrenceRef[], machine: Record<string, CalcSeed> = {},
  /** Where the bore starts when it is not the largest drill's hole: the blank's own bore, with the stock it leaves on the wall. */
  fromBlank?: { source: string; stockMm: number } | null,
): DrillCycle {
  const ref = featuresRef(`Ø${finalMm} holes`, occurrences);
  const withRef = (seed: CalcSeed): CalcSeed => (ref ? { ...seed, ref } : seed);
  const seeds: Record<string, CalcSeed> = {
    'Initial Diameter': fromBlank
      ? {
        value: initialMm, source: `${fromBlank.source}: the blank's own bore, ${r3(fromBlank.stockMm)} mm of stock on the radius of the Ø${finalMm} mm hole`,
        ref: calculationRef('Initial Diameter', [
          inputStep('Hole diameter', 'mm', finalMm, 'CAD: hole diameter', ref),
          inputStep('Stock on the radius', 'mm', fromBlank.stockMm, `${fromBlank.source}: the greatest stock on the hole's wall`, ref),
          resultStep('Initial Diameter', 'mm', initialMm, 'Hole diameter - 2 x Stock on the radius'),
        ]),
      }
      : {
        value: initialMm, source: `The largest drill of the workbook's drilling table for the material (Ø${initialMm} mm)`,
        ...(largestDrillRef(workbook, matClass, initialMm) ? { lookup: true, ref: largestDrillRef(workbook, matClass, initialMm)! } : {}),
      },
    'Final Diameter': withRef({ value: finalMm, source: 'CAD: hole diameter' }),
    'Bores': withRef({ value: bores, source: 'CAD: holes of this diameter' }),
    ...(lengthMm != null && lengthMm > 0 ? { 'Bore Length': withRef({ value: lengthMm, source: 'CAD: hole depth' }) } : {}),
  };
  return workbookCycle(operation, workbook, calculators, matClass, seeds, machine);
}

/** A planned run's result as a hole cycle: its time, steps, missing inputs and calculator, with the plan to time it again. */
function cycleOf(run: ReferenceCalcRun, plan: PlannedRun, calculators: MachiningCalculators | null | undefined): DrillCycle {
  return {
    sec: run.sec, trace: run.trace, missing: run.missing, calculatorId: run.calculatorId, calculatorVersion: run.calculatorVersion, lookups: run.lookups, plan,
    outputs: run.outputs, toolJobs: toolJobsOf(plan.calculators ?? calculators, plan.operation, run, plan.label),
  };
}

/**
 * The tool a timing run is cut with, as the job its wear is costed from (tooling/tool-wear.ts): the run itself, under the name of the
 * calculator that timed it. None for a run that was not timed, or of no calculator.
 */
export function toolJobsOf(
  calculators: MachiningCalculators | null | undefined, operation: string, run: CalcRun & { outputs?: Record<string, number>; inputs?: Record<string, number> },
  label?: string | null, featureIds?: readonly string[],
): ToolWearJob[] {
  const calculator = calculators?.[operation]?.name;
  if (!calculator || run.sec == null || !run.outputs) return [];
  const timed = { sec: run.sec, trace: run.trace, outputs: run.outputs, ...(run.inputs ? { inputs: run.inputs } : {}) };
  return [{ calculator, operation, run: timed, ...(label ? { label } : {}), ...(featureIds?.length ? { featureIds } : {}) }];
}

/** A group's tool jobs under the group's own name, with the features it cuts. */
function namedJobs(jobs: readonly ToolWearJob[] | undefined, label: string, occurrences?: readonly FeatureOccurrenceRef[]): ToolWearJob[] {
  const featureIds = [...new Set((occurrences ?? []).map((o) => o.featureId))];
  return (jobs ?? []).map((job) => ({ ...job, label, ...(featureIds.length > 0 ? { featureIds } : {}) }));
}

/** The hole open in an end of the piece when it is faced: the facing tool travels from the outside to it, not to the centre. */
export interface FacedEndBore {
  diameterMm: number;
  /** A tube's bore, a near-net blank's own bore, or the part's own through bore made in the first holding. */
  kind: 'tube' | 'blank' | 'part';
  /** For a blank's bore: the part's through bore it is forged or cast undersize of, and the stock on its radius. */
  partBoreMm?: number;
  stockMm?: number;
}

/**
 * The hole open in each end of a turned piece when it is faced, in the order the ends are faced. A solid bar's first end is faced to the
 * centre: nothing is drilled yet. A tube is open at both ends. A near-net blank that carries the part's through bore undersize is open
 * at its own bore (the part's bore less the stock on its wall). On the second end the part's own through bore is already made (it is
 * drilled and bored in the first holding), so the tool stops at it; a tube's bore is at least as wide where the part has one.
 * A bore as wide as the piece or wider is no bore to stop at, and a part with no through bore is faced to the centre on both ends.
 */
export function facedEndBores(args: {
  barDiameterMm: number; tubeBoreMm: number | null; partThroughBoreMm: number | null; blankBoreStockMm: number | null; fromBlank: boolean;
}): { first: FacedEndBore | null; second: FacedEndBore | null } {
  const usable = (mm: number | null): mm is number => mm != null && mm > 0 && mm < args.barDiameterMm;
  const part: FacedEndBore | null = usable(args.partThroughBoreMm) ? { diameterMm: args.partThroughBoreMm, kind: 'part' } : null;
  if (!args.fromBlank && usable(args.tubeBoreMm)) {
    const tube: FacedEndBore = { diameterMm: args.tubeBoreMm, kind: 'tube' };
    return { first: tube, second: part && part.diameterMm > tube.diameterMm ? part : tube };
  }
  if (args.fromBlank) {
    const blankBore = part && args.blankBoreStockMm != null && args.blankBoreStockMm >= 0 ? part.diameterMm - 2 * args.blankBoreStockMm : null;
    const first: FacedEndBore | null = part && usable(blankBore)
      ? { diameterMm: Math.round(blankBore * 1000) / 1000, kind: 'blank', partBoreMm: part.diameterMm, stockMm: args.blankBoreStockMm ?? 0 }
      : null;
    return { first, second: part ?? first };
  }
  return { first: null, second: part };
}

/**
 * The part's holes by what the near-net blank leaves of them (BlankTurningStock.boreStockMm, by hole instance):
 *   drilled  the holes the blank is solid at, and every hole when there is no blank: drilled as from any stock;
 *   bored    the holes the blank carries with stock on their wall, one group per diameter and stock: bored from the blank's own bore;
 *   carried  how many holes the blank carries in all (those bored, and those it made to size, which are not machined).
 * A group's holes are told apart by their own instances; a group that names none is drilled.
 */
export function holesByBlank(
  groups: readonly HoleGroup[], boreStockMm: Readonly<Record<string, number>> | null, source: string,
): { drilled: HoleGroup[]; bored: (HoleGroup & { fromBlank: { source: string; stockMm: number } })[]; carried: number } {
  if (!boreStockMm || Object.keys(boreStockMm).length === 0) return { drilled: [...groups], bored: [], carried: 0 };
  const drilled: HoleGroup[] = [];
  const bored = new Map<string, HoleGroup & { fromBlank: { source: string; stockMm: number } }>();
  let carried = 0;
  for (const g of groups) {
    const refs = g.occurrences ?? [];
    if (refs.length === 0) { drilled.push(g); continue; }
    const solid: FeatureOccurrenceRef[] = [];
    for (const ref of refs) {
      const hole = `${ref.featureId}#${ref.occurrenceIndex}`;
      if (!(hole in boreStockMm)) { solid.push(ref); continue; }
      const stock = boreStockMm[hole] ?? 0;
      carried += 1;
      if (stock <= 0) continue;
      const key = `${g.diameter_mm}|${stock}|${g.depth_mm ?? ''}`;
      const group = bored.get(key) ?? { diameter_mm: g.diameter_mm, count: 0, ...(g.depth_mm != null ? { depth_mm: g.depth_mm } : {}), occurrences: [], fromBlank: { source, stockMm: stock } };
      group.count += 1;
      group.occurrences = [...(group.occurrences ?? []), ref];
      bored.set(key, group);
    }
    // The holes of the group left to drill keep the group's size; a group with holes not named one by one keeps its count less those carried.
    if (solid.length > 0) drilled.push({ ...g, count: solid.length, occurrences: solid });
  }
  return { drilled, bored: [...bored.values()], carried };
}

/**
 * Drilling time for every hole on the part: one "Drilling" calculator run per
 * hole-diameter group. Groups without real inputs are left unpriced and named.
 */
function drillHoleGroups(
  holeGroups: Array<{ diameter_mm: number; count: number; depth_mm?: number; occurrences?: FeatureOccurrenceRef[] }>,
  holeCount: number,
  materialGrade: string | null | undefined,
  workbook: MachiningWorkbookInput | null | undefined,
  calculators: MachiningCalculators | null | undefined,
  machine: Record<string, CalcSeed>,
): { min: number; trace: CalculationTraceStep[]; missing: string[]; calculatorId: string | null; calculatorVersion: number | null; lookups: CalcRun['lookups']; toolJobs: ToolWearJob[]; oversize: HoleGroup[]; largestDrillMm: number | null; rows: FeatureOp[] } {
  const trace: CalculationTraceStep[] = [];
  // One row per hole size drilled, naming the holes and lighting exactly them (the line's breakdown in the process tree and the feature card).
  const rows: FeatureOp[] = [];
  const missing: string[] = [];
  const lookups: CalcRun['lookups'] = {};
  let totalSec = 0;
  let calculatorId: string | null = null;
  let calculatorVersion: number | null = null;
  const largest = largestDrillMm(workbook, detectMaterialClass(materialGrade ?? null));
  const oversize = largest == null ? [] : holeGroups.filter((g) => g.diameter_mm > largest);
  const toolJobs: ToolWearJob[] = [];
  if (holeGroups.length === 0) {
    if (holeCount > 0) missing.push(`per-diameter CAD hole data (${holeCount} hole${holeCount === 1 ? '' : 's'} counted, no diameters/depths)`);
    return { min: 0, trace, missing, calculatorId, calculatorVersion, lookups, toolJobs, oversize, largestDrillMm: largest, rows };
  }
  const multi = holeGroups.length > 1;
  for (const g of holeGroups) {
    // A hole the drills do not reach is drilled at the largest of them (and bored to size on its own line).
    const drillMm = oversize.includes(g) ? largest! : g.diameter_mm;
    const cycle = computeDrillCycle(drillMm, materialGrade, g.depth_mm, workbook, calculators, g.count, g.occurrences, machine);
    toolJobs.push(...namedJobs(cycle.toolJobs, `Ø${drillMm} mm ×${g.count}`, g.occurrences));
    calculatorId = cycle.calculatorId ?? calculatorId;
    calculatorVersion = cycle.calculatorVersion ?? calculatorVersion;
    Object.assign(lookups, cycle.lookups);
    if (cycle.sec == null) {
      missing.push(...cycle.missing.map((m) => `${m} (Ø${g.diameter_mm} mm × ${g.count})`));
      continue;
    }
    totalSec += cycle.sec;
    trace.push(...(multi ? prefixTrace(`Ø${g.diameter_mm} mm ·`, cycle.trace) : cycle.trace));
    if (cycle.sec > 0) {
      const refs = g.occurrences ?? [];
      rows.push({
        name: `Drilling // Hole Ø${g.diameter_mm} mm ×${g.count}`, timeSec: cycle.sec, featureType: 'drill', count: g.count,
        ...(refs.length > 0 ? { featureIds: [...new Set(refs.map((o) => o.featureId))], occurrenceRefs: refs.map((o) => ({ ...o })) } : {}),
      });
    }
  }
  if (multi && trace.length > 0) trace.push(traceCalc('Drilling cycle time', totalSec, 's', 'Sum of every hole-diameter group Cycle Time'));
  return { min: totalSec / 60, trace, missing, calculatorId, calculatorVersion, lookups, toolJobs, oversize, largestDrillMm: largest, rows };
}

/** The holes the drills do not reach, bored from the largest drill to size (Internal Boring on a lathe, Boring on a mill): one run per diameter. */
function boreHoleGroups(
  operation: 'ID Turning' | 'Boring', groups: readonly (HoleGroup & { fromBlank?: { source: string; stockMm: number } })[], largestDrillMm: number | null, matClass: MaterialClass,
  workbook: MachiningWorkbookInput | null | undefined, calculators: MachiningCalculators | null | undefined, machine: Record<string, CalcSeed>,
): { run: CalcRun; rows: FeatureOp[]; toolJobs: ToolWearJob[] } {
  // A hole the blank carries is bored from the blank's own bore; any other from the largest drill's hole.
  const runs = groups.map((g) => ({
    g,
    cycle: computeBoreCycle(
      operation, g.fromBlank ? Math.max(g.diameter_mm - 2 * g.fromBlank.stockMm, 0) : largestDrillMm ?? 0, g.diameter_mm, g.depth_mm, g.count,
      matClass, workbook, calculators, g.occurrences, machine, g.fromBlank ?? null,
    ),
  }));
  const summed = sumRuns(runs.map(({ g, cycle }) => ({ label: `Ø${g.diameter_mm} mm`, run: cycle })), `${operation} cycle time`);
  const toolJobs = runs.flatMap(({ g, cycle }) => namedJobs(cycle.toolJobs, `Ø${g.diameter_mm} mm ×${g.count}`, g.occurrences));
  const rows: FeatureOp[] = runs.filter(({ cycle }) => cycle.sec != null && cycle.sec > 0).map(({ g, cycle }) => ({
    name: `${operation} // Hole Ø${g.diameter_mm} mm ×${g.count}`, timeSec: cycle.sec!, featureType: 'boring', count: g.count,
    ...((g.occurrences ?? []).length > 0
      ? { featureIds: [...new Set(g.occurrences!.map((o) => o.featureId))], occurrenceRefs: g.occurrences!.map((o) => ({ ...o })) } : {}),
  }));
  return { run: summed, rows, toolJobs };
}

// Same disclosed depth-to-diameter assumption as drilling (DRILL_DEPTH_TO_DIAMETER_RATIO)
// — reused, not reinvented, when a counterbore/ream occurrence has no real depth of its own.
export { DRILL_DEPTH_TO_DIAMETER_RATIO };

type Identity = Record<string, { processGroup: string; processRoute: string; operation: string }> | undefined;
type HoleGroup = { diameter_mm: number; count: number; depth_mm?: number; occurrences?: FeatureOccurrenceRef[] };
type GrindingParams = { workSpeedMMin: number; roughInfeedMm: number; finishInfeedMm: number; roughAxialFeedRevMm: number; finishAxialFeedRevMm: number; dataFound: boolean; materialCutCode?: string; match?: { table: string; row: Record<string, string | number> } };

const smallestGroup = (groups: HoleGroup[]): HoleGroup =>
  groups.reduce((a, b) => (b.diameter_mm < a.diameter_mm ? b : a), groups[0]!);

/**
 * A secondary operation on its own machine (or the main machine): its
 * calculator run plus the machine's real per-machine setup_time_hr (not costed
 * when the machine has none), as one line.
 */
function secondaryLine(
  process: string,
  run: CalcRun,
  rate: MHRRateInput,
  batchSize: number,
  warnings: string[],
  identity: Identity,
  extraMissing: string[] = [],
  // false: the operation runs on the part's own machine (rotary broaching, the
  // part's loading and unloading), which is set up once — no second setup.
  ownSetup = true,
  // With ownSetup false: that machine's setup, taken by this line when it is
  // the machine's first with a cycle time (machineSetupOnce).
  hostSetup?: TakeMachineSetup,
): ProcessLineCost {
  const gap = [...extraMissing, ...run.missing];
  if (gap.length > 0) warnings.push(`${process} not priced — missing real input: ${gap.join('; ')}.`);
  const runMin = (run.sec ?? 0) / 60;
  if (!ownSetup) {
    const setup = hostSetup?.(runMin) ?? null;
    return withRun(makeLine(process, setup?.cost ?? 0, (runMin / 60) * rate.rate, runMin, rate, identity, setup?.disclosure), run, [], extraMissing);
  }
  const setupResolution = resolveSetupMinutes({
    process, machineSetupTimeHr: rate.setupTimeHr, machineName: rate.machineName,
  });
  if (setupResolution.warning) warnings.push(setupResolution.warning);
  const setupCost = (setupResolution.setupMin / Math.max(batchSize, 1) / 60) * rate.rate;
  const runCost = (runMin / 60) * rate.rate;
  return withRun(
    makeLine(process, setupCost, runCost, runMin, rate, identity, { setupTimeMin: setupResolution.setupMin, setupTimeSource: setupResolution.source }),
    run, setupTraceSteps(setupResolution, rate, batchSize), extraMissing,
  );
}

function grindingSeeds(
  diameterMm: number, diameterSource: string, lengthMm: number | null | undefined, lengthSource: string,
  surfaces: number, lookup: LookupSeeds,
): Record<string, CalcSeed> {
  const seeds: Record<string, CalcSeed> = {
    'Grind Diameter': { value: diameterMm, source: diameterSource },
    'Surfaces': { value: surfaces, source: 'CAD: surfaces to grind' },
    ...lookup.seeds,
  };
  if (lengthMm != null && lengthMm > 0) seeds['Grind Length'] = { value: lengthMm, source: lengthSource };
  return seeds;
}

// ── Reaming — tolerance-triggered finishing pass through the smallest real
// hole group (tight-tolerance requirements concentrate on the precision
// locating holes). tblReaming speed/feed for that diameter and material; the
// hole depth is the group's real CAD depth.
function computeReamingLine(
  calculators: MachiningCalculators | null | undefined,
  holeGroups: HoleGroup[],
  matClass: MaterialClass,
  workbook: MachiningWorkbookInput | null | undefined,
  rate: MHRRateInput,
  batchSize: number,
  warnings: string[],
  identity: Identity,
  hostSetup?: TakeMachineSetup,
  location?: string | null,
): ProcessLineCost {
  const g = smallestGroup(holeGroups);
  const run = workbookCycle('Reaming', workbook, calculators, matClass, holeSeeds(g.diameter_mm, g.depth_mm, g.count, g.occurrences), spindleLimitSeed(rate, location));
  const gap = run.missing;
  if (gap.length > 0) warnings.push(`Reaming not priced — missing real input: ${gap.join('; ')}.`);
  const min = (run.sec ?? 0) / 60;
  // Reaming runs on the part's primary machine (rate), which is set up once:
  // no reamer setup of its own is added, and on a mill it carries the
  // machine's setup when it is its first line with a cycle time (hostSetup).
  const setup = hostSetup?.(min) ?? null;
  return withRun(makeLine('Reaming', setup?.cost ?? 0, (min / 60) * rate.rate, min, rate, identity, setup?.disclosure), run, []);
}

// The finishing-process rules (capability-rules.ts), or null with one
// warning naming the absent reference values: no grinding / jig line is then
// decided, rather than decided on a number the database does not hold.
function capabilityRulesOrWarn(input: MachiningCostInput, warnings: string[]): MachiningCapabilityRules | null {
  if (input.capabilityRules) return input.capabilityRules;
  const w = `Grinding, jig boring and jig grinding not evaluated: capability reference data missing (${(input.capabilityRulesMissing ?? ['not loaded']).join('; ')}).`;
  if (!warnings.includes(w)) warnings.push(w);
  return null;
}

// ── Jig Boring — tier above reaming (rules.jigBorePositionToleranceMm):
// tblBoringV2 finish-boring physics repeated tblGtolProcessCapabilities'
// jig-boring pass count, on the smallest real hole group.
function computeJigBoreLine(
  calculators: MachiningCalculators | null | undefined,
  tightestToleranceMm: number | null | undefined,
  rules: MachiningCapabilityRules,
  holeGroups: HoleGroup[],
  matClass: MaterialClass,
  finishBoringTable: any[] | null | undefined,
  rate: MHRRateInput | undefined,
  batchSize: number,
  warnings: string[],
  identity: Identity,
): ProcessLineCost | null {
  if (tightestToleranceMm == null || tightestToleranceMm <= 0 || tightestToleranceMm > rules.jigBorePositionToleranceMm) return null;
  if (holeGroups.length === 0 || !rate) return null;
  const g = smallestGroup(holeGroups);
  const seeds = { ...holeSeeds(g.diameter_mm, g.depth_mm, g.count, g.occurrences), ...jigBoringLookupSeeds({ matClass, finishBoringTable, capabilityRules: rules }, { 'Hole Diameter': g.diameter_mm }).seeds };
  return secondaryLine('Jig Boring', runMachiningCalculator(calculators, 'Jig Boring', seeds), rate, batchSize, warnings, identity);
}

// ── Deep-hole routing (Gun Drilling / Deep Bore Machine) — each candidate is
// a real per-occurrence CAD signal (depth vs diameter, deep-hole-routing.ts);
// its speed/feed come from the shared lookup resolvers (machining-lookup-seeds.ts).
function computeDeepHoleLine(
  calculators: MachiningCalculators | null | undefined,
  processName: 'Gun Drilling' | 'Deep Bore Machine',
  candidates: DeepHoleCandidate[] | undefined,
  lookupSeeds: (diameterMm: number) => LookupSeeds,
  rate: MHRRateInput | undefined,
  batchSize: number,
  warnings: string[],
  identity: Identity,
): ProcessLineCost | null {
  if (!candidates?.length || !rate) return null;
  const runs = candidates.map((c) => {
    const seeds = { ...holeSeeds(c.diameterMm, c.depthMm, c.count), ...lookupSeeds(c.diameterMm).seeds };
    return { label: `Ø${c.diameterMm} mm × ${c.depthMm} mm`, run: runMachiningCalculator(calculators, processName, seeds) };
  });
  return secondaryLine(processName, sumRuns(runs, `${processName} cycle time`), rate, batchSize, warnings, identity);
}

// ── Cylindrical Grinding — turned OD, drawing Ra below turning/milling's
// best achievable (capability-rules.ts grindingRaTriggerUm).
function computeCylindricalGrindingLine(
  calculators: MachiningCalculators | null | undefined,
  tightestRaMicron: number | null | undefined,
  rules: MachiningCapabilityRules,
  partDiameterMm: number,
  partDiameterSource: string,
  partLengthMm: number,
  partLengthSource: string,
  params: GrindingParams | null | undefined,
  matClass: MaterialClass,
  rate: MHRRateInput | undefined,
  batchSize: number,
  warnings: string[],
  identity: Identity,
): ProcessLineCost | null {
  if (tightestRaMicron == null || tightestRaMicron <= 0 || tightestRaMicron >= rules.grindingRaTriggerUm) return null;
  if (!rate) return null;
  const cam = rules.grindingCam ?? null;
  const lookup = withGrindingStock(grindingLookupSeeds({ matClass, grindingParams: params, capabilityRules: rules }), cam?.cylindricalStockMm, 'cylindricalGrindingStock');
  const run = runMachiningCalculator(calculators, 'Cylindrical Grinding',
    grindingSeeds(partDiameterMm, partDiameterSource, partLengthMm, partLengthSource, 1, lookup));
  const calc = secondaryLine('Cylindrical Grinding', run, rate, batchSize, warnings, identity);
  return cam ? grindingCamLine('Cylindrical Grinding', [traverseGroup(`Ø${partDiameterMm} mm × ${partLengthMm} mm`, run, cam)], calc, rate, batchSize, identity) : calc;
}

// ── Internal Grinding — the smallest real bore, same Ra trigger; its real
// CAD depth is the ground length.
function computeInternalGrindingLine(
  calculators: MachiningCalculators | null | undefined,
  tightestRaMicron: number | null | undefined,
  rules: MachiningCapabilityRules,
  holeGroups: HoleGroup[],
  params: GrindingParams | null | undefined,
  matClass: MaterialClass,
  rate: MHRRateInput | undefined,
  batchSize: number,
  warnings: string[],
  identity: Identity,
): ProcessLineCost | null {
  if (tightestRaMicron == null || tightestRaMicron <= 0 || tightestRaMicron >= rules.grindingRaTriggerUm) return null;
  if (holeGroups.length === 0 || !rate) return null;
  // Every bore: a title-block Ra applies to every surface.
  const cam = rules.grindingCam ?? null;
  const runs = holeGroups.map((g) => ({
    label: `Ø${g.diameter_mm} mm bore`,
    run: runMachiningCalculator(calculators, 'Internal Grinding',
      grindingSeeds(g.diameter_mm, 'CAD: bore diameter', g.depth_mm, 'CAD: bore depth', g.count,
        withGrindingStock(grindingLookupSeeds({ matClass, internalGrindingParams: params, capabilityRules: rules }, undefined, 'tblInternalGrinding'),
          cam?.internalStockMm, 'internalGrindingStock'))),
  }));
  const calc = secondaryLine('Internal Grinding', sumRuns(runs, 'Internal grinding cycle time'), rate, batchSize, warnings, identity);
  return cam ? grindingCamLine('Internal Grinding', runs.map((r) => traverseGroup(r.label, r.run, cam)), calc, rate, batchSize, identity) : calc;
}

// ── Rotary Broaching — polygon sockets on the part's own machine: the pilot
// hole (variables pilotRotaryBroachHoleDiamPercentIncreaseHex / Square x across
// flats, pilotRotaryBroachHoleLengthPercentIncrease x depth) through the
// Drilling calculator, then the broach (tblRotaryBroaching).
function computeRotaryBroachingLine(
  input: MachiningCostInput,
  machineClass: string,
  matClass: MaterialClass,
  warnings: string[],
  hostSetup?: TakeMachineSetup,
): ProcessLineCost | null {
  const polygons = input.polygons ?? [];
  for (const p of polygons.filter((x) => x.kind === 'boss')) {
    warnings.push(`Polygon turning (${p.sides}-sided, ${p.acrossFlatsMm} mm across flats) not priced — tblPolygonTurning gives cutter speed and feed but not the cutter-to-workpiece speed ratio a cycle time needs.`);
  }
  const sockets = polygons.filter((x) => x.kind === 'socket');
  if (sockets.length === 0) return null;
  const ref = input.rotaryBroach;
  const runs = sockets.flatMap((p) => {
    const label = `${p.sides}-sided ${p.acrossFlatsMm} mm A/F socket`;
    const out: Array<{ label: string; run: CalcRun }> = [];
    const diaRatio = ref?.pilotDiameterRatio[p.sides];
    if (diaRatio == null || ref?.pilotLengthRatio == null) {
      out.push({ label: `${label} pilot hole`, run: { sec: null, trace: [], calculatorId: null, calculatorVersion: null, lookups: {},
        missing: [`a pilot-hole ratio for a ${p.sides}-sided polygon (variables give hex and square only)`] } });
    } else {
      const pilot = computeDrillCycle(p.acrossFlatsMm * diaRatio, input.materialGrade, p.depthMm * ref.pilotLengthRatio, input.workbook, input.machiningCalculators, p.count, undefined, spindleLimitSeed(input.mhrRate, input.location));
      out.push({ label: `${label} pilot Ø${(p.acrossFlatsMm * diaRatio).toFixed(2)} x ${(p.depthMm * ref.pilotLengthRatio).toFixed(2)} mm`,
        run: { sec: pilot.sec, trace: pilot.trace, missing: pilot.missing, calculatorId: pilot.calculatorId, calculatorVersion: pilot.calculatorVersion, lookups: pilot.lookups } });
    }
    const lookup = rotaryBroachingLookupSeeds({ matClass, rotaryBroach: ref }, { 'Across Flats': p.acrossFlatsMm, 'Polygon Depth': p.depthMm });
    const run = runMachiningCalculator(input.machiningCalculators, 'Rotary Broaching', {
      'Polygon Depth': { value: p.depthMm, source: 'CAD: polygon ring depth along its axis' },
      'Polygons': { value: p.count, source: 'CAD: polygon sockets of this size' },
      ...lookup.seeds,
    });
    if (run.missing.length > 0) run.missing.unshift(...lookup.missing);
    out.push({ label: `${label} broach`, run });
    return out;
  });
  return secondaryLine('Rotary Broaching', sumRuns(runs, 'Rotary broaching cycle time'), { ...input.mhrRate, machineClass }, input.batchSize, warnings, input.processIdentityByMachineClass, [], false, hostSetup);
}

// ── Surface Grinding — every CAD planar face, same Ra trigger as the other
// grinding lines; reciprocating traverse grinding (tblReciprocatingSurfaceGrinding).
function computeSurfaceGrindingLine(
  calculators: MachiningCalculators | null | undefined,
  tightestRaMicron: number | null | undefined,
  rules: MachiningCapabilityRules,
  faces: Array<{ lengthMm: number; widthMm: number; count: number }> | undefined,
  params: SurfaceGrindingParams | null | undefined,
  matClass: MaterialClass,
  rate: MHRRateInput | undefined,
  batchSize: number,
  warnings: string[],
  identity: Identity,
): ProcessLineCost | null {
  if (tightestRaMicron == null || tightestRaMicron <= 0 || tightestRaMicron >= rules.grindingRaTriggerUm) return null;
  if (!faces?.length || !rate) return null;
  const cam = rules.grindingCam ?? null;
  const lookup = withGrindingStock(surfaceGrindingLookupSeeds({ matClass, surfaceGrindingParams: params, capabilityRules: rules }), cam?.surfaceStockMm, 'surfaceGrindingStock');
  const runs = faces.map((f) => {
    const run = runMachiningCalculator(calculators, 'Surface Grinding', {
      'Grind Length': { value: f.lengthMm, source: 'CAD: planar face, longest extent' },
      'Grind Width': { value: f.widthMm, source: 'CAD: planar face area / its longest extent' },
      'Faces': { value: f.count, source: 'CAD: planar faces of this size' },
      ...lookup.seeds,
    });
    if (run.missing.length > 0) run.missing.unshift(...lookup.missing);
    return { label: `${f.lengthMm} × ${f.widthMm} mm face`, run };
  });
  const calc = secondaryLine('Surface Grinding', sumRuns(runs, 'Surface grinding cycle time'), rate, batchSize, warnings, identity);
  return cam ? grindingCamLine('Surface Grinding', runs.map((r) => surfaceGroup(r.label, r.run, cam, params?.wheelWidthMm ?? null)), calc, rate, batchSize, identity) : calc;
}

// ── Grinding CAM time (user decisions 2026-12-09, "CAM for every machine", "Mid values, editable"): the grinder's own cycle from the
// calculator run's resolved inputs (its Grinding Allowance is the project's stock, variables surfaceGrindingStock / internalGrindingStock
// / cylindricalGrindingStock, which a part can set as its own value), with the passes, overtravel and spark-out the calculator leaves out.
// grinding-time.ts holds the model; the calculator's time stays beside it (camTime.calculatorMin).

/** The lookup seeds with the project's grinding stock as the Grinding Allowance; as they are when it is not staged. */
function withGrindingStock<T extends { seeds: Record<string, CalcSeed> }>(lookup: T, stockMm: number | undefined, key: string): T {
  if (stockMm == null || !(stockMm > 0)) return lookup;
  return { ...lookup, seeds: { ...lookup.seeds, 'Grinding Allowance': variableSeed(stockMm, key) } };
}

interface GrindingCamGroup { label: string; run: CalcRun; count: number; eachS: number; steps: CalculationTraceStep[] }

/** A calculator run's resolved input values by field name (a part's own values included). */
function runInputs(run: CalcRun): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of run.trace) if (s.kind === 'input' && typeof s.value === 'number') out[s.fieldName] = s.value;
  return out;
}

function needAll<K extends string>(v: Record<string, number>, keys: readonly K[]): Record<K, number> | null {
  return keys.every((k) => Number.isFinite(v[k]) && v[k]! > 0) ? (v as Record<K, number>) : null;
}

const CAM_VARIABLES = 'variables (migration 1246, the project\'s value of 2026-12-09)';

function surfaceGroup(label: string, run: CalcRun, cam: GrindingCamRules, wheelWidthMm: number | null): GrindingCamGroup | null {
  const v = needAll(runInputs(run), ['Grind Length', 'Grind Width', 'Faces', 'Grinding Allowance', 'Table Speed', 'Rough Downfeed', 'Finish Downfeed', 'Crossfeed'] as const);
  if (!v) return null;
  const t = surfaceGrindTime({
    lengthMm: v['Grind Length'], widthMm: v['Grind Width'], stockMm: v['Grinding Allowance'],
    roughDownfeedMm: v['Rough Downfeed'], finishDownfeedMm: v['Finish Downfeed'], crossfeedMm: v['Crossfeed'], tableSpeedMMin: v['Table Speed'],
    wheelWidthMm, overtravelMm: cam.overtravelMm, sparkOutPasses: cam.sparkOutPasses,
  });
  return { label, run, count: v['Faces'], eachS: t.eachS, steps: [
    inputStep('Wheel Width', 'mm', wheelWidthMm ?? 0, wheelWidthMm != null ? 'tblGrinding: the wheel series\' width' : 'tblGrinding gives none: the strokes cover the face alone'),
    inputStep('Overtravel', 'mm', cam.overtravelMm, `grindingOvertravel, ${CAM_VARIABLES}`),
    inputStep('Spark-out Passes', null, cam.sparkOutPasses, `grindingSparkOutPasses, ${CAM_VARIABLES}`),
    resultStep('Rough Passes', null, t.plan.roughPasses, 'ceil((Grinding Allowance - Finish Stock) / Rough Downfeed)'),
    resultStep('Finish Passes', null, t.plan.finishPasses, 'ceil(Finish Stock / Finish Downfeed)'),
    resultStep('Strokes per Pass', null, t.strokes, 'ceil((Grind Width + Wheel Width) / Crossfeed): the wheel starts and ends clear of the face'),
    resultStep('Stroke Time', 's', t.strokeS, '(Grind Length + 2 x Overtravel) / Table Speed'),
    resultStep('Time per Face', 's', t.eachS, '(Rough + Finish + Spark-out Passes) x Strokes per Pass x Stroke Time'),
  ] };
}

function traverseGroup(label: string, run: CalcRun, cam: GrindingCamRules): GrindingCamGroup | null {
  const v = needAll(runInputs(run), ['Grind Diameter', 'Grind Length', 'Surfaces', 'Grinding Allowance', 'Work Speed', 'Rough Infeed', 'Finish Infeed', 'Rough Axial Feed', 'Finish Axial Feed'] as const);
  if (!v) return null;
  const t = traverseGrindTime({
    diameterMm: v['Grind Diameter'], lengthMm: v['Grind Length'], stockMm: v['Grinding Allowance'],
    roughInfeedMm: v['Rough Infeed'], finishInfeedMm: v['Finish Infeed'], roughAxialFeedMmRev: v['Rough Axial Feed'], finishAxialFeedMmRev: v['Finish Axial Feed'],
    workSpeedMMin: v['Work Speed'], sparkOutPasses: cam.sparkOutPasses,
  });
  return { label, run, count: v['Surfaces'], eachS: t.eachS, steps: [
    inputStep('Spark-out Passes', null, cam.sparkOutPasses, `grindingSparkOutPasses, ${CAM_VARIABLES}`),
    resultStep('Rough Passes', null, t.plan.roughPasses, 'ceil((Grinding Allowance - Finish Stock) / Rough Infeed)'),
    resultStep('Finish Passes', null, t.plan.finishPasses, 'ceil(Finish Stock / Finish Infeed)'),
    resultStep('Work Speed (rpm)', 'rpm', t.rpm, 'Work Speed x 1000 / (pi x Grind Diameter)'),
    resultStep('Rough Pass Time', 's', t.roughPassS, 'Grind Length / (rpm x Rough Axial Feed)'),
    resultStep('Finish Pass Time', 's', t.finishPassS, 'Grind Length / (rpm x Finish Axial Feed)'),
    resultStep('Time per Surface', 's', t.eachS, 'Rough Passes x Rough Pass Time + (Finish + Spark-out Passes) x Finish Pass Time'),
  ] };
}

/** The grinding line on its CAM time, the calculator's time beside it; the calculator's line as it is when a group lacks an input. */
function grindingCamLine(
  process: string,
  groups: ReadonlyArray<GrindingCamGroup | null>,
  calc: ProcessLineCost,
  rate: MHRRateInput,
  batchSize: number,
  identity: Identity,
): ProcessLineCost {
  if (groups.length === 0 || groups.some((g) => g == null)) return calc;
  const many = groups.length > 1;
  const lookups: CalcRun['lookups'] = {};
  const trace = groups.flatMap((g) => {
    Object.assign(lookups, g!.run.lookups);
    const at = many ? `${g!.label} ·` : '';
    return [
      ...prefixTrace(`${at}${many ? ' ' : ''}Calculator ·`.trim(), g!.run.trace),
      ...(many ? prefixTrace(at, g!.steps) : g!.steps),
      ...(many ? [resultStep(`${g!.label} · x ${g!.count}`, 's', g!.eachS * g!.count, `each ${Math.round(g!.eachS)} s`)] : []),
    ];
  });
  const totalS = groups.reduce((s, g) => s + g!.eachS * g!.count, 0);
  trace.push(resultStep(`${process} cycle time`, 's', totalS, 'The grinder\'s passes, strokes and spark-out for every surface'));
  // The calculator line already said what its setup needed; the CAM line's own words would repeat it.
  const line = secondaryLine(process, { sec: totalS, trace, missing: [], calculatorId: null, calculatorVersion: null, lookups }, rate, batchSize, [], identity);
  return {
    ...line,
    camTime: {
      source: 'generated', programs: [], machineName: rate.machineName ?? null,
      operations: groups.map((g) => ({ name: g!.label, program: process, timeSec: g!.eachS * g!.count, holes: 0 })),
      calculatorMin: calc.cycleTimeMin > 0 ? calc.cycleTimeMin : null, unreachedPct: 0,
    },
  };
}

// ── Jig Grind — hardened (real heat-treat callout) precision bore: traverse
// grinding repeated tblGtolProcessCapabilities' jig-grinding pass count.
function computeJigGrindLine(
  calculators: MachiningCalculators | null | undefined,
  rules: MachiningCapabilityRules,
  holeGroups: HoleGroup[],
  params: GrindingParams | null | undefined,
  matClass: MaterialClass,
  rate: MHRRateInput | undefined,
  batchSize: number,
  warnings: string[],
  identity: Identity,
): ProcessLineCost | null {
  if (holeGroups.length === 0 || !rate) return null;
  const g = smallestGroup(holeGroups);
  // Bore grinding: tblInternalGrinding values (memory/ has no jig-grinding
  // table of its own), repeated per tblGtolProcessCapabilities.
  const seeds = grindingSeeds(g.diameter_mm, 'CAD: bore diameter', g.depth_mm, 'CAD: bore depth', g.count, grindingLookupSeeds({ matClass, internalGrindingParams: params, capabilityRules: rules }, 'jig_grind', 'tblInternalGrinding'));
  return secondaryLine('Jig Grind', runMachiningCalculator(calculators, 'Jig Grind', seeds), rate, batchSize, warnings, identity);
}

// ── Keyway Broaching — the reference broach for each keyway's width and
// length (pull type single pass first, else shim type multipass).
function computeKeywayBroachingLine(
  calculators: MachiningCalculators | null | undefined,
  candidates: Array<{ lengthMm: number; widthMm: number; depthMm: number; count: number }> | undefined,
  keywayBroach: KeywayBroachReference | null | undefined,
  matClass: MaterialClass,
  rate: MHRRateInput | undefined,
  batchSize: number,
  warnings: string[],
  identity: Identity,
): ProcessLineCost | null {
  if (!candidates?.length || !rate) return null;
  const runs = candidates.map((c) => {
    const seeds: Record<string, CalcSeed> = {
      'Keyway Length': { value: c.lengthMm, source: 'CAD: keyway length' },
      'Keyway Width': { value: c.widthMm, source: 'CAD: keyway width' },
      'Keyways': { value: c.count, source: 'CAD: keyways of this size' },
    };
    const lookup = keywayBroachingLookupSeeds({ matClass, keywayBroach }, { 'Keyway Width': c.widthMm, 'Keyway Length': c.lengthMm });
    const run = runMachiningCalculator(calculators, 'Keyway Broaching', { ...seeds, ...lookup.seeds });
    if (run.missing.length > 0) run.missing.unshift(...lookup.missing);
    return { label: `${c.lengthMm} × ${c.widthMm} mm keyway`, run };
  });
  return secondaryLine('Keyway Broaching', sumRuns(runs, 'Keyway broaching cycle time'), rate, batchSize, warnings, identity);
}

// ── Wire EDM — hardened slots (real heat-treat callout): one roughing and one
// finishing wire pass over the real cut path (tblWireEDMing feed rates).
function computeWireEdmLine(
  calculators: MachiningCalculators | null | undefined,
  candidates: { lengthMm: number; widthMm?: number | null; thicknessMm?: number | null; opening?: string | null; count: number; occurrences?: FeatureOccurrenceRef[] }[] | undefined,
  params: { roughFeedRateMmPerMin: number; finishFeedRateMmPerMin: number; dataFound: boolean; materialCutCode?: string } | null | undefined,
  matClass: MaterialClass,
  rate: MHRRateInput | undefined,
  batchSize: number,
  warnings: string[],
  identity: Identity,
  raUm?: number | null,
): ProcessLineCost | null {
  if (!candidates?.length || !rate) return null;
  const calculatorLine = computeWireEdmCalculatorLine(calculators, candidates, params, matClass, rate, batchSize, warnings, identity);
  // CAM time (user decision 2026-12-09, "CAM for every machine"): each slot's cut path through its wall, on the machine's own technology
  // table (wire-edm-time.ts), when the machine has one and every slot states the wall it goes through. Else the calculator's time.
  const tech = rate.wireEdmTech ?? null;
  const known = candidates.every((c) => c.thicknessMm != null && c.thicknessMm > 0);
  if (!tech || !known) {
    if (!tech) warnings.push(`Wire EDM: ${rate.machineName ?? 'the machine'} has no technology table (HR Rates, wire_edm_tech): timed by the calculator.`);
    else warnings.push('Wire EDM: a slot does not state the wall it goes through: timed by the calculator.');
    return calculatorLine;
  }
  const time = wireEdmTime(candidates.map((c) => ({
    label: `${c.lengthMm} mm slot${c.widthMm != null ? ` x ${c.widthMm} mm` : ''} through ${c.thicknessMm} mm`,
    lengthMm: c.lengthMm, widthMm: c.widthMm ?? null, thicknessMm: c.thicknessMm!, opening: c.opening ?? null, count: c.count,
  })), raUm, tech);
  const what = `${rate.machineName ?? 'the wire EDM'}'s technology table (${tech.source}; ${tech.material}, ${tech.wire})`;
  // No maker publishes a factor for other metals against steel (research digest 1.4): the table's own figures are used, and said so.
  if (matClass !== 'tool_steel' && matClass !== 'mild_steel' && matClass !== 'stainless') {
    warnings.push(`Wire EDM: timed on ${what}; the part is ${matClass.replace(/_/g, ' ')}, for which no published rate is on file.`);
  }
  const steps: CalculationTraceStep[] = [
    inputStep('Cuts', null, time.cuts, time.cutsWhy),
    ...time.groups.flatMap((g) => [
      inputStep(`${g.label}: cut path`, 'mm', g.pathMm, `CAD: ${g.how}`),
      inputStep(`${g.label}: area rate at ${g.thicknessMm} mm`, 'mm²/min', g.areaRate, what),
      resultStep(`${g.label}: rough cut`, 's', g.roughS, 'cut path x thickness / area rate'),
      ...g.skimS.map((s, k) => resultStep(`${g.label}: skim ${k + 1}`, 's', s, `cut path / (rough feed x ${tech.skimFeedRatio[Math.min(k, tech.skimFeedRatio.length - 1)]}) (${what})`)),
      ...(g.threadingS > 0 ? [inputStep(`${g.label}: wire threading`, 's', g.threadingS, `a closed slot: a start hole, the wire threaded (${what})`)] : []),
      resultStep(`${g.label}: x ${g.count}`, 's', g.eachS * g.count, `each ${Math.round(g.eachS)} s, ${g.count} slot${g.count === 1 ? '' : 's'}`),
    ]),
    ...(time.partThreadingS > 0 ? [inputStep('Wire threading, once for the part', 's', time.partThreadingS, `every slot is open at an edge: the wire is threaded once (${what})`)] : []),
    resultStep('Wire EDM cycle time', 's', time.totalS, 'The slots\' cuts, skims and threading'),
  ];
  const camRun = { sec: time.totalS, trace: steps, missing: [], calculatorId: null, calculatorVersion: null, lookups: {} };
  const line = secondaryLine('Wire EDM', camRun, rate, batchSize, warnings, identity);
  const calculatorMin = calculatorLine?.cycleTimeMin ?? 0;
  const camLine: ProcessLineCost = {
    ...line,
    camTime: {
      source: 'generated', programs: [], machineName: rate.machineName ?? null,
      operations: time.groups.map((g) => ({ name: g.label, program: 'wire EDM', timeSec: g.eachS * g.count, holes: 0 })),
      calculatorMin: calculatorMin > 0 ? calculatorMin : null, unreachedPct: 0,
    },
  };
  const rows: FeatureOp[] = candidates.flatMap((c, i) => (c.occurrences?.length ? [{
    name: `Wire EDM // ${time.groups[i]!.label} ×${c.count}`, timeSec: time.groups[i]!.eachS * c.count, featureType: 'wire_edm', count: c.count,
    featureIds: [...new Set(c.occurrences.map((o) => o.featureId))], occurrenceRefs: c.occurrences.map((o) => ({ ...o })),
  }] : []));
  return rows.length > 0 ? withFeatureGroups(camLine, rows) : camLine;
}

/** The Wire EDM line by the reference calculator (Cut Length x (1/rough + 1/finish feed) x Cuts, tblWireEDMing feeds). */
function computeWireEdmCalculatorLine(
  calculators: MachiningCalculators | null | undefined,
  candidates: { lengthMm: number; count: number; occurrences?: FeatureOccurrenceRef[] }[],
  params: { roughFeedRateMmPerMin: number; finishFeedRateMmPerMin: number; dataFound: boolean; materialCutCode?: string } | null | undefined,
  matClass: MaterialClass,
  rate: MHRRateInput,
  batchSize: number,
  warnings: string[],
  identity: Identity,
): ProcessLineCost | null {
  const runs = candidates.map((c) => {
    const seeds: Record<string, CalcSeed> = {
      'Cut Length': { value: c.lengthMm, source: 'CAD: slot cut path length' },
      'Cuts': { value: c.count, source: 'CAD: slots of this length' },
      ...wireEdmLookupSeeds({ matClass, wireEdmParams: params }).seeds,
    };
    return { label: `${c.lengthMm} mm cut`, run: runMachiningCalculator(calculators, 'Wire EDM', seeds), candidate: c };
  });
  const line = secondaryLine('Wire EDM', sumRuns(runs, 'Wire EDM cycle time'), rate, batchSize, warnings, identity);
  // Each group of cuts is a row of the step, lighting its own slots in the 3D view.
  const rows: FeatureOp[] = runs.flatMap(({ label, run, candidate }) => (candidate.occurrences?.length ? [{
    name: `Wire EDM // ${label} ×${candidate.count}`, timeSec: run.sec ?? 0, featureType: 'wire_edm', count: candidate.count,
    featureIds: [...new Set(candidate.occurrences.map((o) => o.featureId))], occurrenceRefs: candidate.occurrences.map((o) => ({ ...o })),
  }] : []));
  return rows.length > 0 ? withFeatureGroups(line, rows) : line;
}

// ── Per-machine constants ─────────────────────────────────────────────────────
// SETUP_COUNT: how many setups (rechucks) a class needs for a part when the
// part's own sides were not read. A mill given the part's approach directions
// counts its clampings from its own axes instead (millClampings): that count is
// the route's setupCount, the Part Setup line's and the workholding's. A lathe's
// figure here stands. Used for the result's setupCount, NOT for setup cost: that is
// the selected machine's real mhr_records.setup_time_hr via
// resolveSetupMinutes(); with none on file, setup is not costed.
// Keyed by discovered machine-class string, not a compile-time union — see
// MachineClassId's doc comment. Still a hand-maintained data table (Phase 1
// interim tier, Section G.3 of the re-architecture plan); the target state
// promotes real setup-count/setup-min data onto process_taxonomy itself.
// Real, granular primary CNC classes — replaces the deleted 6-member
// cnc_3ax_vmc/cnc_4ax_vmc/cnc_5ax_mc/cnc_lathe/cnc_lathe_live/cnc_mill_turn
// keys (Machining Engine Re-Architecture). Each granular class inherits its
// coarse predecessor's numbers verbatim as an explicit, disclosed Phase-1
// placeholder (2_axis_lathe/3_axis_lathe <- cnc_lathe; both bar-feed-with-
// sub-spindle classes <- cnc_lathe_live) until real per-class setup data is
// sourced. cnc_mill_turn's numbers are not carried forward — 'MillTurn'
// resolves through the separate, already-real machining_millturn class, which
// DOES have its own real entry below (migration 738): all 7 real
// machining_millturn machines report the identical real setup_time_hr=0.75
// (45min), used only as the class-default fallback tier — every real machine
// on file already has this value, so this is a disclosed real default, not
// an invented one.
const SETUP_COUNT: Record<string, number> = {
  '3_axis_mill': 3, '4_axis_mill': 2, '5_axis_mill': 1,
  '2_axis_lathe': 2, '3_axis_lathe': 2,
  '2_axis_bar_feed_lathe_with_sub_spindle': 1, '3_axis_bar_feed_lathe_with_sub_spindle': 1,
  machining_millturn: 1,
  // A multi-spindle automatic completes every station in one continuous
  // index cycle — no rechucking between operations (that's the whole real
  // manufacturing advantage of the machine type), same as the bar-feed
  // lathe classes above.
  simultaneous_turning: 1,
};

// ── Machine capability envelopes ──────────────────────────────────────────────

const MACHINE_ENVELOPE: Record<string, { l: number; w: number; h: number; maxWeightKg: number }> = {
  '3_axis_mill':    { l: 600, w: 400, h: 400, maxWeightKg: 500 },
  '4_axis_mill':    { l: 500, w: 400, h: 400, maxWeightKg: 400 },
  '5_axis_mill':    { l: 400, w: 400, h: 400, maxWeightKg: 300 },
  '2_axis_lathe':   { l: 600, w: 300, h: 300, maxWeightKg: 200 },
  '3_axis_lathe':   { l: 600, w: 300, h: 300, maxWeightKg: 200 },
  '2_axis_bar_feed_lathe_with_sub_spindle': { l: 500, w: 250, h: 250, maxWeightKg: 150 },
  '3_axis_bar_feed_lathe_with_sub_spindle': { l: 500, w: 250, h: 250, maxWeightKg: 150 },
  // Real, distinct 5-axis mill-turn fleet (migrations 737/738/753, 7
  // machines — GILDEMEISTER GMX 400 LINEAR, Mazak Integrex e-410/500/650H-S
  // II/e650, INDEX RatioLine G200 — deliberately kept a SEPARATE
  // machine_class from the pre-existing 'cnc_mill_turn' bucket to avoid
  // conflating two genuinely different real machine populations, see
  // migration 738's own comment). Same archetype as cnc_mill_turn (a
  // simultaneous mill+turn center, not a simple bar-stock lathe), so it
  // reuses cnc_mill_turn's same generic envelope default — no real per-
  // machine workpiece capability data exists for either class (only real
  // machine FOOTPRINT dimensions, e.g. machine_length_mm/machine_width_mm —
  // a different real fact, not the part envelope), same disclosed gap.
  machining_millturn: { l: 600, w: 350, h: 350, maxWeightKg: 300 },
  // Real, conservative: the MINIMUM max_length_mm/max_diameter_mm across all
  // 14 real machines in simultaneous_turning_usa.csv (range 70-1000mm length,
  // 22-90mm diameter) — same "conservative class default from real per-
  // machine limits" discipline used elsewhere this session, not an invented
  // envelope. No real machine weight-capacity data exists for this class
  // either, so maxWeightKg reuses the same disclosed bar-feed-lathe default.
  simultaneous_turning: { l: 70, w: 22, h: 22, maxWeightKg: 150 },
};

// ── Helpers ──────────────────────────────────────────────────────────────────

// For minutes, percentages, weights and text only, never money. A line's money is per part and can be legitimately sub-cent
// (a 0.4 s turning pass): rounded to cents it read $0.00, and lines rounded one by one did not add up to the part's cost.
// Money is kept at full precision here, persisted at the columns' own precision, and rounded only where it is shown.
function r2(n: number): number { return Math.round(n * 100) / 100; }
function r3(n: number): number { return Math.round(n * 1000) / 1000; }

// Resolves each process line's operation NAME against the real
// process_taxonomy_operations catalog (BOMItemsService.
// resolveMachiningOperationCategories) for the specific machine class
// being billed, instead of trusting a string literal written in this file
// to still match the live catalog. `candidateName` is still needed as the
// lookup key (this engine's own real physics has to be attributed to SOME
// real operation, and that attribution is a real engineering judgment
// call, same as every other disclosed-mapping decision this session), but
// the VALUE actually returned and shown is the live catalog's own string
// when a real row exists for it -- never a fabricated name, and every
// candidate name used here (Rough Turning, Finish Turning, Drilling,
// Parting, Tapping, ...) was independently verified directly against
// memory/machining/operations_full.json before being written. When no
// real row is found for this machine class (migration 754 not yet run in
// this environment, or a genuinely uncatalogued operation), discloses a
// warning and keeps the engine's own verified name rather than blocking
// the quote or inventing a different one.
export function resolveOperationName(
  machineClass: string,
  candidateName: string,
  realOperationCategories: Record<string, string[]> | null | undefined,
  warnings: string[],
): string {
  const realNames = realOperationCategories?.[machineClass];
  if (!realNames || realNames.length === 0) return candidateName;
  const match = realNames.find((n) => n === candidateName);
  if (match) return match;
  warnings.push(
    `"${candidateName}" has no matching real operation_category on file for machine class "${machineClass}" in process_taxonomy_operations — showing this engine's own name, not database-confirmed.`,
  );
  return candidateName;
}

/**
 * Deburring line from real inputs only: the part's CAD sharp-edge length
 * travelled at the real tblDeburring edge speed for this material. Either
 * missing → the line reports the gap; nothing is estimated in its place.
 */
/** The componentLoadTime row for a part: the lightest, then smallest, row that holds its weight and its longest dimension. */
/**
 * The sides the part is cut from: the sides its CAM setups cut from when its programs state them (what is planned for the part, the
 * stock's faces included), else the approach directions of its features' tool axes (setup-axis-rule.ts partSetups).
 */
function sidesToCut(input: MachiningCostInput): { approaches: readonly SetupApproach[]; from: 'cam' | 'features' } | null {
  if (input.cam?.approaches.length) return { approaches: input.cam.approaches, from: 'cam' };
  return input.partSetup?.approaches?.length ? { approaches: input.partSetup.approaches, from: 'features' } : null;
}

/**
 * This mill's setups for the part, planned from the sides it is cut from (sidesToCut) and the machine's own axes: its class and, on a
 * 5 axis mill, the tilt its record states (setup-axis-rule.ts planSetups). Null when the sides are not known or the machine is not a
 * mill the rule ranks: SETUP_COUNT and `partSetup.setups` stand.
 */
function millSetupPlan(input: MachiningCostInput, rate: MHRRateInput): { plan: SetupPlan; sides: NonNullable<ReturnType<typeof sidesToCut>> } | null {
  const sides = sidesToCut(input);
  const plan = sides ? planSetups(sides.approaches, rate.machineClass, input.partSetup?.angleToleranceDeg ?? 0, { maxTiltDeg: rate.maxTiltDeg }) : null;
  return sides && plan ? { plan, sides } : null;
}

/** The plan as the route states it: each setup with the generated programs run in it (when the sides are the CAM programs'). */
function setupPlanOf(planned: NonNullable<ReturnType<typeof millSetupPlan>>, rate: MHRRateInput): MachineSetupPlan {
  const { plan, sides } = planned;
  const programOf = (at: number): string | null => (sides.approaches[at] as { program?: string } | undefined)?.program ?? null;
  return {
    from: sides.from,
    setups: plan.setups.map((s) => ({
      sides: s.planes.length, oblique: s.oblique,
      programs: s.planes.map(programOf).filter((name): name is string => name !== null),
    })),
    basis: plan.basis,
    assumed: plan.assumed,
    maxTiltDeg: rate.maxTiltDeg ?? null,
  };
}

/** The clampings of a plan and why, with what was taken of the machine said after the reason. */
const clampingsOf = (plan: SetupPlan): MillClampings => (
  { clampings: plan.setups.length, basis: plan.assumed ? `${plan.basis} (${plan.assumed})` : plan.basis }
);

export function componentLoadRow(rows: any[] | null | undefined, weightKg: number, maxDimMm: number): any | null {
  return [...(rows ?? [])]
    .filter((r) => Number(r.weight_kg) >= weightKg && Number(r.part_max_dimension_mm) >= maxDimMm)
    .sort((a, b) => Number(a.weight_kg) - Number(b.weight_kg) || Number(a.part_max_dimension_mm) - Number(b.part_max_dimension_mm))[0] ?? null;
}

/**
 * A Part Setup line's steps: the setups the machine needs, the average time one takes, and their product (user decision
 * 2026-12-16: the line says "setups x the average of a setup", not the reference calculator's ten fields).
 *
 * The time is the reference's own: its Part Setup arithmetic (`run`) loads, unloads, turns the piece over between setups and
 * clamps it each time, by the piece's weight and size. The average is that time over the setups, and that arithmetic opens
 * from the average's own source (its ref), field by field, so nothing of it is lost. A value of the part's own on one of those
 * fields still counts, and is named beside the average.
 */
function partSetupSteps(run: Pick<CalcRun, 'trace' | 'sec'>, sized: string | null): CalculationTraceStep[] {
  const counted = run.trace.find((s) => s.kind === 'input' && s.fieldName === 'Setups');
  const setups = typeof counted?.value === 'number' ? counted.value : Number(counted?.value);
  // No time, or no count of setups to average it over: the line's gap says what is missing, and no figure is made up.
  if (!counted || run.sec == null || !(setups > 0)) return counted ? [counted] : [];
  const average = run.sec / setups;
  const own = run.trace.filter((s) => s.override).map((s) => s.fieldName);
  const basis = `${sized ?? 'The piece\'s weight and size'}: loading it, unloading the part, turning it over between setups and clamping it each time `
    + `take ${durationText(run.sec)} in all, over ${setups} setup${setups === 1 ? '' : 's'}`
    + (own.length > 0 ? `; with this part's own value for ${own.join(', ')}` : '');
  // What stands behind the average: the reference arithmetic as it ran. Its fields are read here, not set here.
  const behind = run.trace.map(({ settable: _settable, ...step }) => step);
  return [
    counted,
    inputStep('Average Time per Setup', 's', average, basis, calculationRef('Average Time per Setup', [
      ...behind, resultStep('Average Time per Setup', 's', average, '{Cycle Time} / {Setups}'),
    ])),
    traceCalc('Cycle Time', run.sec, 's', '{Setups} * {Average Time per Setup}'),
  ];
}

/** A time in words a person reads: "8 min 13 s", "45 s". */
function durationText(seconds: number): string {
  const whole = Math.round(seconds);
  const min = Math.floor(whole / 60);
  return min > 0 ? `${min} min ${String(whole % 60).padStart(2, '0')} s` : `${whole} s`;
}

/**
 * The time the operator spends on each part at the machine besides cutting: loading the stock, unloading the part,
 * and turning it over between setups (the reference's "Part Setup" arithmetic). Billed at the machine's rate, in its setup.
 * The row is chosen by the stock weight, the heavier of what is loaded and unloaded.
 * The line states it as the setups times the average of one (partSetupSteps).
 */
function computePartSetupLine(
  input: MachiningCostInput, rate: MHRRateInput, stockWeightKg: number, warnings: string[], hostSetup: TakeMachineSetup, clamp: MillClampings | null = null,
): ProcessLineCost | null {
  const ps = input.partSetup;
  if (!ps) return null;
  const sides = sidesToCut(input);
  const maxDim = Math.max(input.maxLength, input.maxWidth, input.maxHeight);
  const row = stockWeightKg > 0 && maxDim > 0 ? componentLoadRow(ps.loadTable, stockWeightKg, maxDim) : null;
  // How the piece is handled, by its weight and size: the reference's loading table row, in words.
  let sized: string | null = null;
  // The setups the feature tool axes need (setup-axis-rule.ts): the features the part is cut on, as the analysis counts them.
  const setupsRef = (value: number, why: string): SourceRef => calculationRef('Setups', [
    inputStep('Feature tool axes', null, why, 'CAD: the tool axes of the part\'s machined features (setup-axis-rule.ts)'),
    resultStep('Setups', null, value, 'One setup per side the tool axes need, at least one'),
  ]);
  // On a mill the rule ranks, the clampings its own axes need for those sides (planSetups): what the operator loads and turns over.
  const clampingsRef = (found: MillClampings): SourceRef => calculationRef('Setups', [
    inputStep('Sides to cut', null, sides?.approaches.length ?? found.clampings, sides?.from === 'cam'
      ? 'CAM: the side each of the part\'s generated programs is cut from'
      : 'CAD: the approach directions of the part\'s machined features given to this machine (setup-axis-rule.ts)'),
    resultStep('Setups', null, found.clampings, found.basis),
  ]);
  const seeds: Record<string, CalcSeed> = {
    'Setups': clamp
      ? { value: clamp.clampings, source: `${sides?.from === 'cam' ? 'CAM programs' : 'CAD'} and the machine's axes: ${clamp.basis}`, ref: clampingsRef(clamp) }
      : ps.setups != null && ps.setups > 0
        ? { value: ps.setups, source: 'CAD: setups the feature tool axes need', ref: setupsRef(ps.setups, `${ps.setups} side${ps.setups === 1 ? '' : 's'} to cut`) }
        : { value: 1, source: 'Assumption: one setup (the CAD analysis carries no feature tool axes)', ref: setupsRef(1, 'none on the analysis (re-analyse the part for its tool axes)') },
  };
  if (row) {
    const src = `componentLoadTime: ${row.equipment === 'None' ? 'by hand' : row.equipment}, up to ${row.weight_kg} kg and ${row.part_max_dimension_mm} mm (stock ${r3(stockWeightKg)} kg, ${r2(maxDim)} mm)`;
    sized = `A ${r3(stockWeightKg)} kg, ${r2(maxDim)} mm piece is handled ${row.equipment === 'None' ? 'by hand' : `with ${row.equipment}`} (componentLoadTime: up to ${row.weight_kg} kg and ${row.part_max_dimension_mm} mm)`;
    const key = { equipment: row.equipment, weight_kg: row.weight_kg, part_max_dimension_mm: row.part_max_dimension_mm };
    const match = { table: 'componentLoadTime', row: key };
    const loadRef = (column: string): SourceRef => ({ kind: 'lookup', domain: MACHINING_REFERENCE_DOMAIN, table: 'componentLoadTime', column, row: key });
    seeds['Load Time'] = { value: Number(row.load_time_s), source: src, lookup: true, match, ref: loadRef('load_time_s') };
    seeds['Unload Time'] = { value: Number(row.unload_time_s), source: src, lookup: true, match, ref: loadRef('unload_time_s') };
    seeds['Reorientation Time'] = { value: Number(row.reorientation_time_s), source: src, lookup: true, match, ref: loadRef('reorientation_time_s') };
  }
  if (ps.adjustmentFactor != null) seeds['Adjustment Factor'] = variableSeed(ps.adjustmentFactor, 'partSetupTimeAdjustmentFactor');
  if (ps.repetitions != null) seeds['Repetitions'] = variableSeed(ps.repetitions, 'repetitionsOfIndividualPartSetup');
  // Each setup clamps the part, unclamps it and leaves chips on the workholder: the machining centre's own times for the three.
  if (ps.clampingSec != null) seeds['Clamping Time'] = variableSeed(ps.clampingSec, 'clampingTime');
  if (ps.unclampingSec != null) seeds['Unclamping Time'] = variableSeed(ps.unclampingSec, 'unclampingTime');
  if (ps.blowDownSec != null) seeds['Blow-down Time'] = variableSeed(ps.blowDownSec, 'workHolderBlowDownTime');
  const run = runMachiningCalculator(input.machiningCalculators, 'Part Setup', seeds);
  const extraMissing = row ? [] : [`a componentLoadTime row for a ${r3(stockWeightKg)} kg, ${r2(maxDim)} mm part`];
  const missing = [...extraMissing, ...run.missing];
  if (missing.length > 0) warnings.push(`Part Setup not priced — missing real input: ${missing.join('; ')}.`);
  // On the part's own machine: no second setup (it takes that machine's, when it is its first line with a time), and the line is
  // named for the operation, not the station.
  const runMin = (run.sec ?? 0) / 60;
  const setup = hostSetup(runMin);
  const line = withTrace(
    makeLine('Part Setup', setup?.cost ?? 0, (runMin / 60) * rate.rate, runMin, { ...rate, hostMachineClass: rate.hostMachineClass ?? rate.machineClass },
      input.processIdentityByMachineClass, setup?.disclosure),
    partSetupSteps(run, sized), missing,
  );
  // The reference arithmetic behind the average says how sure the time is and which reference rows it read, as when its fields
  // were the line's own steps.
  if (line.confidence === 'verified' && traceHasAssumption(run.trace)) line.confidence = 'derived';
  if (run.lookups && Object.keys(run.lookups).length > 0) line.lookupMatches = run.lookups;
  // The part is loaded and clamped whole: the step is of no one feature, and its row in the process tree lights the whole part.
  return { ...line, actsOnWholePart: true };
}

function computeDeburringLine(
  input: MachiningCostInput,
  deburrRate: MHRRateInput,
  matClass: MaterialClass,
  warnings: string[],
): ProcessLineCost | null {
  const seeds: Record<string, CalcSeed> = {};
  // The faces meeting at those edges (cad-engine edge_length.sharp_edge_faces): what the edge length lights on the model.
  const edgeFaces = input.sharpEdgeFaceIds?.length ? [...input.sharpEdgeFaceIds] : null;
  if (input.sharpEdgeLengthMm != null && input.sharpEdgeLengthMm > 0) {
    seeds['Sharp Edge Length'] = {
      value: input.sharpEdgeLengthMm, source: 'CAD: total length of sharp B-Rep edges (seams and tangent edges excluded)',
      ...(edgeFaces ? { ref: { kind: 'faces' as const, label: 'sharp edges', faceIds: edgeFaces } } : {}),
    };
  }
  Object.assign(seeds, deburringLookupSeeds({
    matClass,
    deburrParams: input.deburrLinearSpeedMmPerSec != null
      ? { linearSpeedMmPerSec: input.deburrLinearSpeedMmPerSec, dataFound: true, match: input.deburrMatch ?? undefined }
      : null,
  }).seeds);
  const run = runMachiningCalculator(input.machiningCalculators, 'Deburring', seeds);
  const why: string[] = [];
  if (!seeds['Sharp Edge Length']) why.push('CAD sharp-edge length (re-run CAD analysis to measure it)');
  if (!seeds['Edge Speed']) why.push(`tblDeburring edge speed for ${matClass}`);
  const missing = run.sec == null ? (why.length ? why : run.missing) : [];
  if (missing.length > 0) warnings.push(`Deburring not priced — missing real input: ${missing.join('; ')}.`);
  const min = (run.sec ?? 0) / 60;
  // Deburring is its own station: its own setup, resolved as Inspection's is.
  const setup = resolveSetupMinutes({ process: 'Deburring', machineSetupTimeHr: deburrRate.setupTimeHr, machineName: deburrRate.machineName });
  if (setup.warning) warnings.push(setup.warning);
  const setupCost = (setup.setupMin / 60) * deburrRate.rate / Math.max(input.batchSize, 1);
  const line = withRun(
    makeLine('Deburring', setupCost, (min / 60) * deburrRate.rate, min, deburrRate, input.processIdentityByMachineClass,
      { setupTimeMin: setup.setupMin, setupTimeSource: setup.source }),
    { ...run, missing }, setup.setupMin > 0 ? setupTraceSteps(setup, deburrRate, input.batchSize, input.location) : [],
  );
  // The sharp edges deburred, for the Process tree: a row that lights the faces they lie between when the analysis recorded them
  // (edges.sharp_edge_face_ids); an analysis before that still lists the row, without a highlight, until it is refreshed.
  return run.sec != null && input.sharpEdgeLengthMm != null && input.sharpEdgeLengthMm > 0
    ? withFeatureGroups(line, [{
      name: `Sharp edges (${Math.round(input.sharpEdgeLengthMm)} mm)`, timeSec: run.sec, featureType: 'deburring', count: 1, ...(edgeFaces ? { faceIds: edgeFaces } : {}),
    }])
    : line;
}

const EMPTY_RUN: CalcRun = { sec: null, trace: [], missing: [], calculatorId: null, calculatorVersion: null, lookups: {} };

/** What a line keeps of the calculation that timed it: one calculator run, or several summed (drillHoleGroups, tapThreadGroups). */
type LineRun = Pick<CalcRun, 'trace' | 'missing' | 'calculatorId' | 'calculatorVersion'> & { lookups?: CalcRun['lookups'] };

/** Attaches a calculator run (trace, gap, calculator identity) to a line. */
function withRun(
  line: ProcessLineCost,
  run: LineRun,
  extraTrace: CalculationTraceStep[] = [],
  extraMissing: string[] = [],
): ProcessLineCost {
  const out = withTrace(line, [...run.trace, ...extraTrace], [...run.missing, ...extraMissing]);
  if (run.calculatorId) {
    out.calculatorId = run.calculatorId;
    out.calculatorVersion = run.calculatorVersion ?? 1;
  }
  if (run.lookups && Object.keys(run.lookups).length > 0) out.lookupMatches = run.lookups;
  return out;
}

/** The HR Rates record (mhr_records.id) a rate was read from: the machine the selector chose, else the record the rate names; null for none. */
export function machineRecordId(rate: MHRRateInput): string | null {
  return rate.selection?.balanced?.candidate?.machineId ?? rate.mhrRecordId ?? null;
}

/** A line with the features it acts on (FeatureOp rows the Process tree lists and lights); unchanged when there are none. */
function withFeatureGroups(line: ProcessLineCost, groups: readonly FeatureOp[]): ProcessLineCost {
  return groups.length > 0 ? { ...line, featureBreakdown: [...(line.featureBreakdown ?? []), ...groups] } : line;
}

/** A turned cylinder's diameter and length as calculator seeds; a Ring's open its faces on the model. */
function turnedCylinderSeeds(cylinder: TurnedCylinder): Record<string, CalcSeed> {
  const faceIds = cylinder.ring?.faceIds ?? [];
  // A cylinder of no Ring (a part analysed without turned diameters): the CAD measurements it is taken from, step by step.
  const ref: SourceRef = faceIds.length > 0
    ? { kind: 'faces', label: cylinder.label, faceIds: [...faceIds] }
    : calculationRef(cylinder.label, [
      inputStep('Turned Diameter', 'mm', cylinder.diameterMm, cylinder.diameterSource),
      inputStep('Turned Length', 'mm', cylinder.lengthMm, cylinder.lengthSource),
    ]);
  return {
    'Turned Diameter': { value: cylinder.diameterMm, source: cylinder.diameterSource, ref },
    'Turned Length': { value: cylinder.lengthMm, source: cylinder.lengthSource, ref },
  };
}

/**
 * The approach and overrun a turning calculator adds to each pass: the calculator's own stored value (the Machining calculator workbook's
 * Turning sheet times a cut over its length plus 10 mm), seeded with where it comes from (the spec's note) and the calculator's table of
 * defaults for the eye. Nothing when the calculator has no such field.
 */
function approachSeed(calculators: MachiningCalculators | null | undefined, operation: string): Record<string, CalcSeed> {
  const seed = calculatorDefaultSeed(calculators, operation, 'Approach Length');
  return seed && seed.value > 0 ? { 'Approach Length': seed } : {};
}

/** The machining workbook's data (migration 1137) for its calculators, and the rupee rates its tool prices are converted with. */
export interface MachiningWorkbookInput {
  tables: Record<string, any[] | null | undefined>;
  /** The line's currency per rupee, and US dollars per rupee: the workbook prices its tools in INR. Null when the rate is not on file. */
  inrToLocal: number | null;
  inrToUsd: number | null;
  /** What tool wear is costed from, by the minutes each tool cuts. Absent: each calculator's own workbook figure (a tool price over a life in parts), as before. */
  tooling?: MachiningToolingInput | null;
}

/** An amount in a currency as a person reads it beside a line's total: its symbol and two places (₹9,880.12), four under one (₹0.0123). */
export function moneyIn(code: string, value: number): string {
  const symbol = CURRENCY_SYMBOLS[code] ?? `${code} `;
  const places = Math.abs(value) < 1 ? 4 : 2;
  return `${symbol}${value.toLocaleString('en-US', { minimumFractionDigits: places, maximumFractionDigits: places })}`;
}

/**
 * What a machined route's tool wear is costed from, by the minutes each tool cuts (tooling/tool-wear.ts): the reference tool rows and
 * the researched prices, the Tool Wear calculators, the part's material key and the costing location. The machine is each line's own.
 */
export interface MachiningToolingInput extends Omit<ToolWearContext, 'machine'> {
  /** The line's currency per US dollar: tool wear is costed in USD. Null when the rate is not on file. */
  usdToLocal: number | null;
  /** The line's currency (ISO code), the one its tool-wear note is written in. Absent: the note says US dollars. */
  localCurrency?: string | null;
}

/**
 * The inputs a workbook-form calculator reads from the workbook's tables (its spec fields with a material group, a band or a `where`),
 * picked by the material's group and by its other inputs: the depth of cut picks the band its speed and feed are read from. Its default
 * inputs count as given (Rough Depth of Cut 2 mm), the seeds override them.
 */
export function workbookSeeds(
  workbook: MachiningWorkbookInput | null | undefined, operation: string, machineClass: string | null, matClass: MaterialClass,
  seeds: Record<string, CalcSeed | undefined>,
): LookupSeeds {
  const calc = loadMachiningCalculatorSpec().calculators.find((c) => c.operation === operation && (machineClass == null || c.machineClasses.includes(machineClass)));
  const fields = (calc?.fields ?? []).filter(isWorkbookField);
  if (fields.length === 0) return { seeds: {}, missing: [] };
  const keys: Record<string, number> = {};
  for (const f of calc!.fields) if (typeof f.default === 'number') keys[f.name] = f.default;
  for (const [name, s] of Object.entries(seeds)) if (s) keys[name] = s.value;
  return specLookupSeeds(fields, { matClass, tables: workbook?.tables ?? {}, variables: {}, cutCode: null }, keys);
}

/** A machine record's top speeds, as mhr_records.specs holds them (migration 1136). */
export interface SpindleMachine {
  id: string | null;
  name: string | null;
  machineClass: string;
  maxSpindleRpm: number | null;
  liveToolingMaxRpm: number | null;
}

/** The mhr_records.specs column a cutting calculator's spindle cap reads: a lathe's live tool for milling on the lathe, else the spindle. */
export const spindleColumn = (liveTool: boolean) => liveTool ? 'specs.live_tooling_speed_rpm' : 'specs.spindle_speed_rpm';

/** A machine's top spindle speed, which a cutting calculator caps its spindle at, read from the machine's own record. */
export function machineSpindleSeed(machine: SpindleMachine, location: string | null | undefined, liveTool = false): Record<string, CalcSeed> {
  const value = liveTool ? machine.liveToolingMaxRpm : machine.maxSpindleRpm;
  if (value == null) return {};
  const column = spindleColumn(liveTool);
  return {
    'Max Spindle Speed': {
      value, source: `Machine: ${machine.name ?? 'selected machine'} ${column} (mhr_records)`,
      ...(machine.id ? { ref: { kind: 'machine' as const, machineId: machine.id, machineName: machine.name ?? '', machineClass: machine.machineClass, location: location ?? null, column } } : {}),
    },
  };
}

/** The selected machine's top spindle speed (mhr_records.specs, migration 1136), which a cutting calculator caps its spindle at. */
export function spindleLimitSeed(rate: MHRRateInput, location: string | null | undefined, liveTool = false): Record<string, CalcSeed> {
  return machineSpindleSeed({
    id: machineRecordId(rate), name: rate.machineName ?? null, machineClass: rate.machineClass,
    maxSpindleRpm: rate.maxSpindleRpm ?? null, liveToolingMaxRpm: rate.liveToolingMaxRpm ?? null,
  }, location, liveTool);
}

/**
 * What a machined part's workholding is chosen from (workholding/workholding-selection.ts), with what the choice needs to know of the
 * part that the engine is not otherwise given.
 */
export interface MachiningWorkholdingInput {
  reference: WorkholdingReference;
  /** The piece is a casting, a forging or a pressing: the part is machined after another process made its shape. */
  nearNet?: 'casting' | 'forging' | 'pressing' | null;
  /** The part's smallest wall is below the recommended minimum wall; null when its walls were not measured. */
  thinWall?: boolean | null;
  /** The material's cut-code family, as the reference keys it. */
  cutCodeFamily?: number | null;
  /**
   * What the items made for the one part are costed with (workholding-tooling.ts): the published prices, the toolroom's rate and
   * stock, and the parts the investment is spread over. Absent: the items are named on the summary, and not costed.
   */
  tooling?: {
    location: string;
    prices: readonly WorkholdingItemPrice[];
    shop: WorkholdingShop;
    /** US dollars per rupee; null when the rate is not on file. */
    inrToUsd: number | null;
    /** Annual volume x production life; null with no annual volume. */
    amortizationParts: number | null;
  } | null;
}

/**
 * The seconds a cut of a made workholding item takes (a mandrel's turning), by the app's own calculators on the workbook's cutting
 * data for the item's material: the same runs a part's own cuts are timed with, on the route's own machine.
 */
export function workholdingCutTimer(
  workbook: MachiningWorkbookInput | null | undefined, calculators: MachiningCalculators | null | undefined,
  /** The machine the item is cut on (its spindle limit): the route's own. */
  machine: Record<string, CalcSeed> = {},
): WorkholdingCutTimer {
  return (operation, material, seeds) => {
    const cycle = workbookCycle(operation, workbook, calculators, detectMaterialClass(material), { ...seeds, ...approachSeed(calculators, operation) }, machine);
    return { sec: cycle.sec, missing: cycle.missing };
  };
}

/**
 * The workholder of each setup on the route's machine, for the summary (`machiningWorkholding`). It names what holds the part and why;
 * it costs nothing here: the holders belong to the machine, and the items made for the one part are charged apart.
 */
function workholdingOf(
  input: MachiningCostInput, machineClass: string, rate: MHRRateInput, setups: number | null | undefined,
  turned: { diameterMm: number; lengthMm: number; throughBoreMm?: number | null } | null,
): { machiningWorkholding?: WorkholdingSelection; machiningTooling?: MachiningWorkholdingItem[] } {
  const w = input.workholding;
  if (!w) return {};
  const blank = input.blankResult;
  const box = [input.maxLength, input.maxWidth, input.maxHeight].filter((v) => Number.isFinite(v) && v > 0);
  const piece = { largestMm: box.length > 0 ? Math.max(...box) : null, barDiameterMm: blank?.barDiameterMm ?? null, tubeIdMm: blank?.tubeIdMm ?? null };
  const selection = selectWorkholding({
    machineClass,
    stock: blank ? { form: blank.form, ...piece } : null,
    nearNet: w.nearNet ?? null,
    setups: setups != null && setups > 0 ? setups : 1,
    turned,
    thinWall: w.thinWall ?? null,
    material: { cutCodeFamily: w.cutCodeFamily ?? null, grade: input.materialGrade ?? null },
  }, w.reference);
  if (!w.tooling) return { machiningWorkholding: selection };
  // The items made for the one part, costed: an investment kept out of the piece cost, as a die's or a mold's is.
  // A one-off item is made on the route's own machine: its setup time, when its record holds one.
  const ownSetup = resolveSetupMinutes({ process: machineClass, machineSetupTimeHr: rate.setupTimeHr, machineName: rate.machineName });
  const machineId = machineRecordId(rate);
  const machineSetup = ownSetup.source === 'machine' && ownSetup.setupMin > 0 ? {
    minutes: ownSetup.setupMin,
    source: `${rate.machineName ?? 'the route\'s machine'} setup_time_hr (mhr_records)`,
    ...(machineId ? { ref: { kind: 'machine' as const, machineId, machineName: rate.machineName ?? '', machineClass: rate.machineClass, location: input.location ?? null, column: 'setup_time_hr' } } : {}),
  } : null;
  const items = workholdingTooling({
    selection, location: w.tooling.location, prices: w.tooling.prices, shop: w.tooling.shop, inrToUsd: w.tooling.inrToUsd,
    amortizationParts: w.tooling.amortizationParts, piece, turned, machineSetup,
    time: workholdingCutTimer(input.workbook, input.machiningCalculators, spindleLimitSeed(rate, input.location)),
  });
  return { machiningWorkholding: selection, ...(items.length > 0 ? { machiningTooling: items } : {}) };
}

/** A machine's batch setup, with the workholder whose install time it is when that is the longer of the two. */
type HeldSetupResolution = SetupTimeResolution & { workholder?: { name: string; table: string | null; machineSetupMin: number } };

/**
 * A batch's setup on a machine, given the workholder of its first setup: the larger of the machine's own setup time and the holder's
 * install-and-remove time. Fitting the first holder is part of setting the machine up, so the two are not added; a holder that takes
 * longer to fit than the machine's setup allows (a 4-jaw chuck's 20 min on a lathe that sets up in 15) is the setup.
 */
function setupWithWorkholder(resolution: SetupTimeResolution, held: WorkholdingSelection | undefined): HeldSetupResolution {
  const first = held?.setups.find((s) => s.setup === 1);
  // A machine with no setup time on file keeps its named gap: the holder's time does not stand in for the machine's.
  if (resolution.source === 'none' || first?.workholder == null || first.installMin == null || !(first.installMin > resolution.setupMin)) return resolution;
  return { ...resolution, setupMin: first.installMin, source: 'workholder', workholder: { name: first.workholder, table: first.installTable, machineSetupMin: resolution.setupMin } };
}

/**
 * The machine a tapping line's worn taps are replaced on. Tapping on the route's own machine is priced at that machine's rate
 * (inheritCncTappingRate), and the tap is replaced there: its record and its time to replace a worn tool are that machine's.
 */
function tapMachine(tappingRate: MHRRateInput, host: MHRRateInput): MHRRateInput {
  if (!tappingRate.hostMachineClass) return tappingRate;
  return { ...tappingRate, selection: host.selection, mhrRecordId: host.mhrRecordId, wornToolChangeSec: host.wornToolChangeSec };
}

/**
 * A line's tool wear, from the tools its timing runs are cut with.
 *
 * With the tooling input, each tool's wear is costed by the minutes it cuts (toolWearOf: minutes in cut over tool life, times the cost
 * of one life, plus the time the machine stands for each worn tool), in US dollars, and the line carries the tools. A run that has no
 * cutting tool of its own (the inspection gauge), or whose tool no life is on file for (the knurling wheel), keeps the workbook's own
 * figure where its calculator still states one: a tool price over a life in parts, in rupees. Without the tooling input every run is
 * costed by that figure, as before. The wear is on the line's run and total cost in the line's currency, and in USD as its other cost.
 * A rate not on file is named, and nothing is charged at a rate of 1.
 *
 * A line timed by generated CAM programs is cut with the programs' own tools, not the calculators': each is costed for the time the
 * programs have it at feed (camToolCutsOf, camToolWearOf), and the calculators' cutting tools are left out. Only a workbook figure of a
 * run with no tool data (the knurling wheel) stays, in proportion to the line's time.
 */
function withToolCost(
  line: ProcessLineCost, jobs: readonly ToolWearJob[], workbook: MachiningWorkbookInput | null | undefined, rate: MHRRateInput, warnings: string[],
  timeScale?: number,
): ProcessLineCost {
  const tooling = workbook?.tooling;
  const rupeesOf = (job: ToolWearJob) => job.run.outputs['Tool Cost per Part'] ?? 0;
  const tools: MachiningToolUse[] = [];
  const camCuts = tooling ? camToolCutsOf(line) : null;
  let inr = 0;
  if (!tooling) inr = jobs.reduce((t, job) => t + rupeesOf(job), 0);
  else {
    const usdToLocal = tooling.usdToLocal;
    const machine = {
      id: machineRecordId(rate), name: rate.machineName, machineClass: rate.machineClass, wornToolChangeSec: rate.wornToolChangeSec ?? null,
      rateUsdPerHr: usdToLocal != null && usdToLocal > 0 ? rate.rate / usdToLocal : null,
    };
    for (const job of jobs) {
      const use = toolWearOf(job, { ...tooling, machine });
      if (use === null || (use.notCosted && job.calculator in NO_TOOL_DATA && rupeesOf(job) > 0)) inr += rupeesOf(job);
      else if (!camCuts) tools.push(use);
    }
    for (const cut of camCuts ?? []) {
      const use = camToolWearOf(cut, { ...tooling, machine });
      if (use) tools.push(use);
    }
  }
  // A CAM-timed line whose programs name no tools: the calculators' tools cut for the CAM program's minutes, not their own (wear is per
  // minute in cut). Unless the caller says, the line scales by its own minutes over the calculators' it carries.
  const ownScale = line.camTime?.calculatorMin ? camWearScale(line.cycleTimeMin, line.camTime.calculatorMin) : 1;
  const given = timeScale ?? ownScale;
  const scale = Number.isFinite(given) && given > 0 ? given : 1;
  const toolScale = camCuts ? 1 : scale;
  const unscaled = toolWearTotal(tools);
  const wear = { totalUsd: unscaled.totalUsd * toolScale, wearUsd: unscaled.wearUsd * toolScale, changeUsd: unscaled.changeUsd * toolScale };
  inr *= scale;
  const out: ProcessLineCost = tools.length > 0 ? { ...line, tools } : line;
  let local = 0;
  let usd = 0;
  const said: string[] = [];
  if (wear.totalUsd > 0) {
    if (tooling?.usdToLocal == null) warnings.push(`${line.process}: tool wear (${wear.totalUsd.toFixed(4)} USD per part) not costed, no USD exchange rate on file.`);
    else {
      local += wear.totalUsd * tooling.usdToLocal;
      usd += wear.totalUsd;
      const costed = tools.filter((t) => !t.notCosted).length;
      // Written in the line's own currency, the one its costs are shown in, to two places (a person reads it beside the line's total).
      const rate = tooling.usdToLocal;
      const inLocal = (v: number): string => moneyIn(tooling.localCurrency ?? 'USD', tooling.localCurrency ? v * rate : v);
      said.push(`tool wear ${inLocal(wear.wearUsd)} per part (${costed} tool${costed === 1 ? '' : 's'})`);
      if (wear.changeUsd > 0) said.push(`worn-tool changes ${inLocal(wear.changeUsd)}`);
    }
  }
  if (inr > 0) {
    if (workbook?.inrToLocal == null || workbook.inrToUsd == null) warnings.push(`${line.process}: tool cost (Rs ${inr.toFixed(2)} per part) not costed, no INR exchange rate on file.`);
    else {
      local += inr * workbook.inrToLocal;
      usd += inr * workbook.inrToUsd;
      said.push(`tool wear ${moneyIn(tooling?.localCurrency ?? 'INR', tooling?.localCurrency ? inr * workbook.inrToLocal : inr)} per part`);
    }
  }
  if (!(local > 0)) return out;
  if (camCuts && wear.totalUsd > 0) said.push('the CAM programs\' own tools, each for the time it is at feed');
  else if (scale !== 1) said.push(`the tools' wear scaled to the CAM program's time (x${scale.toFixed(2)} of the calculators' minutes)`);
  return {
    ...out,
    runCost: line.runCost + local,
    totalCost: line.totalCost + local,
    otherCostPerPart: local,
    otherCostPerPartUsd: usd,
    // Each tool's life, price and minutes in cut are the line's own tool steps; this names the charge they make.
    otherCostDetail: said.join('; '),
  };
}

/** The CAM operations of one line kind (milling, drilling, tapping). */
function camOperationsOf(cam: CamTime, kind: CamOperation['line']): CamOperation[] {
  return cam.operations.filter((o) => o.line === kind);
}

/** A CAM-timed line's steps: each operation's machine time as the program states it, then the line's time. */
function camSteps(cam: CamTime, kind: CamOperation['line'], lineMin: number, process: string): CalculationTraceStep[] {
  const what = cam.source === 'uploaded' ? 'the shop\'s NC program' : 'the NC program generated from the 3D model';
  const steps = camOperationsOf(cam, kind).map((o) => inputStep(
    `${o.program} · ${o.name}`, 's', o.timeSec,
    `CAM: ${what}${o.holes > 0 ? `, ${o.holes} hole${o.holes === 1 ? '' : 's'}` : ''}${cam.machineName ? `, timed on ${cam.machineName}` : ''}`,
  ));
  return [...steps, traceCalc(`${process} cycle time`, lineMin * 60, 's', kind === 'mill'
    ? 'The CAM programs\' milling operations, with the program time outside any operation'
    : 'The CAM programs\' operations of this line')];
}

/**
 * The CAM operations of one line family by the catalog operation each states (cad-engine cam/catalog.py), in the order each first
 * runs. Null unless every one of them states one: programs that state none (the shop's own, which name no catalog operation) are
 * costed as one line of the family, as before.
 */
function catalogGroupsOf(cam: CamTime, kind: CamOperation['line']): { operation: CamCatalogOperation; operations: CamOperation[] }[] | null {
  const ops = camOperationsOf(cam, kind);
  if (ops.length === 0) return null;
  const groups = new Map<CamCatalogOperation, CamOperation[]>();
  for (const o of ops) {
    if (!o.operation) return null;
    const list = groups.get(o.operation);
    if (list) list.push(o); else groups.set(o.operation, [o]);
  }
  return [...groups].map(([operation, operations]) => ({ operation, operations }));
}

/**
 * A cost line for each catalog operation the part's CAM programs state, on the route's own machine: the operation's machine time as
 * the programs give it, the wear of the tools its own operations cut with, and the model's faces it cuts. A line is then an operation
 * of the machining catalog (Rough Milling, Center Drilling, ...), never a name made here.
 *
 * `outsideMin`: the family's program time outside any operation (start, end, the last retract), which the first line carries.
 * `estimates`: milling the programs leave uncut that the generation estimated, each under the operation it states: in that
 * operation's line, or a line of its own where nothing of the operation is cut. One that states none (kept before it was stated) is
 * the first line's. The machine's setup for the batch goes to the first line that takes it (`take`), as it did.
 * `jobs`, `jobsScale`: the calculators' runs of the family and the family's time over theirs. A CAM line wears its programs' own
 * tools, so of the calculators' it keeps only a figure no tool data stands behind (withToolCost): the first line carries it, in the
 * proportion the family's one line carried it, so the lines together cost what that line cost.
 */
function catalogCamLines(args: {
  cam: CamTime; groups: NonNullable<ReturnType<typeof catalogGroupsOf>>; outsideMin: number; estimates: CamEstimates;
  rate: MHRRateInput; machineClass: string; input: MachiningCostInput; warnings: string[]; take: TakeMachineSetup;
  jobs: readonly ToolWearJob[]; jobsScale: number;
}): ProcessLineCost[] {
  const { cam, input, rate } = args;
  const what = cam.source === 'uploaded' ? 'the shop\'s NC program' : 'the NC program generated from the 3D model';
  // On this machine: Machining > the mill > the operation, as Drilling and Tapping on the mill are.
  const hosted = { ...rate, hostMachineClass: rate.hostMachineClass ?? rate.machineClass };
  const first = args.groups[0]?.operation ?? null;
  const cut = new Set(args.groups.map((g) => g.operation));
  const estimatedAs = (operation: CamCatalogOperation) => args.estimates.filter((e) => (e.operation ?? first) === operation);
  // Operations that are only estimated (nothing of them is cut) follow the ones that are cut, each once.
  const onlyEstimated = [...new Set(args.estimates.flatMap((e) => (e.operation && !cut.has(e.operation) ? [e.operation] : [])))];
  const lines: ProcessLineCost[] = [];
  let jobsCarried = false;
  for (const group of [...args.groups, ...onlyEstimated.map((operation) => ({ operation, operations: [] as CamOperation[] }))]) {
    const estimates = estimatedAs(group.operation);
    const outsideMin = group.operation === first ? Math.max(0, args.outsideMin) : 0;
    const cutMin = group.operations.reduce((s, o) => s + o.timeSec, 0) / 60;
    const min = cutMin + outsideMin + estimatedMinutes(estimates);
    if (min <= 0) continue;
    const setup = args.take(min);
    const line = makeLine(
      resolveOperationName(args.machineClass, group.operation, input.realOperationCategories, args.warnings),
      setup?.cost ?? 0, (min / 60) * rate.rate, min, hosted, input.processIdentityByMachineClass, setup?.disclosure,
    );
    const steps: CalculationTraceStep[] = [
      ...group.operations.map((o) => inputStep(
        `${o.program} · ${o.name}`, 's', o.timeSec,
        `CAM: ${what}${o.holes > 0 ? `, ${o.holes} hole${o.holes === 1 ? '' : 's'}` : ''}${cam.machineName ? `, timed on ${cam.machineName}` : ''}`,
      )),
      ...(outsideMin > 0 ? [inputStep('Program time outside any operation', 's', outsideMin * 60, 'CAM: the programs\' start, end and last retract')] : []),
      ...estimateSteps(estimates),
      traceCalc(`${line.process} cycle time`, min * 60, 's', estimates.length > 0
        ? 'The CAM programs\' operations of this catalog operation and the estimates of what they leave uncut of it, added'
        : 'The CAM programs\' operations of this catalog operation'),
    ];
    const faceIds = [...new Set(group.operations.flatMap((o) => o.faceIds ?? []))].sort((a, b) => a - b);
    // A line some program cuts carries its operations (its CAM time). One that is only estimated has no program: its steps are the
    // estimates and their bases, which is what its row opens on.
    const costed: ProcessLineCost = group.operations.length === 0 ? withTrace(line, steps) : {
      ...withTrace(line, steps),
      camTime: {
        source: cam.source, programs: [...new Set(group.operations.map((o) => o.program))], machineName: cam.machineName,
        operations: group.operations.map(({ name, program, timeSec, holes, cutSec, tool, operation, faceIds: faces }) => ({
          name, program, timeSec, holes, cutSec, tool, ...(operation ? { operation } : {}), ...(faces?.length ? { faceIds: faces } : {}),
        })),
        // No calculator times one catalog operation of a part: there is none to set beside the programs' time.
        calculatorMin: null, unreachedPct: cam.unreachedPct,
      },
    };
    // The faces it cuts are the line's row whoever times it: the process tree lights them. Counted in holes where its operations are
    // drilling cycles (a hole's wall may be more than one face), else in faces.
    const holes = group.operations.reduce((n, o) => n + o.holes, 0);
    const count = holes > 0 ? holes : faceIds.length;
    const rows: FeatureOp[] = [
      ...(faceIds.length > 0 ? [{
        name: `${count} ${holes > 0 ? 'hole' : 'face'}${count === 1 ? '' : 's'}`, timeSec: cutMin * 60, featureType: 'cam_operation', count, faceIds,
      }] : []),
      ...estimateFeatures(estimates),
    ];
    // The first line the programs cut carries the calculators' runs (see `jobs`); every line wears its own operations' tools.
    const carries = !jobsCarried && group.operations.length > 0;
    if (carries) jobsCarried = true;
    const worn = carries
      ? withToolCost(costed, args.jobs, input.workbook, rate, args.warnings, args.jobsScale)
      : withToolCost(costed, [], input.workbook, rate, args.warnings);
    lines.push(withFeatureGroups(worn, rows));
  }
  return lines;
}

export const CAM_ESTIMATED_EDM = 'EDM Electrode Burn, estimated';   // the reference's own name for the burn (cmToolMachiningRates)
export const CAM_WIRE_EDM_CORNERS = 'Wire EDM, inside corners';
/** Whether a line is the EDM work the CAM programs leave: the sinker estimate, or the corners a wire cuts. */
export const isCamEdmLine = (process: string): boolean => process.includes(CAM_ESTIMATED_EDM) || process.includes(CAM_WIRE_EDM_CORNERS);

type CamEstimates = CamTime['estimated'];
const estimatedMinutes = (list: CamEstimates): number => list.reduce((s, e) => s + e.minutes, 0);
/** Each estimate as an assumption step with its basis, so a line that holds one reads as derived, not measured. */
const estimateSteps = (list: CamEstimates): CalculationTraceStep[] =>
  list.map((e) => traceInput(e.what, e.minutes * 60, 's', `Assumption: CAM estimate, ${e.basis}`));
/** The faces an estimate is of (its inside corners), for the line to list and light; one of a volume names none. */
const estimateFeatures = (list: CamEstimates): FeatureOp[] => list.flatMap((e) => (e.faceIds && e.faceIds.length > 0
  ? [{ name: e.what, timeSec: e.minutes * 60, featureType: 'cam_estimate', count: 1, faceIds: [...e.faceIds] }] : []));
/** The milling the generated programs leave uncut that the generation estimated: the part's mill's own work. */
const estimatedMilling = (cam: Pick<CamTime, 'estimated'> | null | undefined): CamEstimates => (cam?.estimated ?? []).filter((e) => e.process === 'mill');

/**
 * What the generated programs leave uncut but the generation estimated (user decision 2026-12-11, "Estimate them"), where it is not
 * the route's own machine's work. The milling of it is never here: it is in the mill's own line, and on a lathe in its Bulk Milling
 * line (user asks 2026-12-12: one process line, not a second one of estimates beside it). What no cutter fits is a line at the EDM
 * machine's rate; with no EDM rate for the location it is a named gap on `millRate`'s machine. Inside corners open at both
 * ends are a wire's cut: timed on the wire machine's own technology table when it has one (wireCornerLine), not by the assumed rate.
 */
function camEstimateLines(
  cam: Pick<CamTime, 'estimated'>, millRate: MHRRateInput, edmRate: MHRRateInput | undefined,
  identity: MachiningCostInput['processIdentityByMachineClass'],
): ProcessLineCost[] {
  const lines: ProcessLineCost[] = [];
  const minutesOf = estimatedMinutes;
  const stepsOf = (list: CamEstimates, process: string, min: number): CalculationTraceStep[] => [
    ...estimateSteps(list),
    traceCalc(`${process} cycle time`, min * 60, 's', 'The estimates\' times added'),
  ];
  const featuresOf = estimateFeatures;
  const tech = edmRate?.wireEdmTech ?? null;
  const wired = edmRate && tech ? cam.estimated.filter((e) => e.process === 'edm' && e.wire) : [];
  if (edmRate && tech && wired.length > 0) lines.push(withFeatureGroups(wireCornerLine(wired, edmRate, tech, identity), featuresOf(wired)));
  const edm = cam.estimated.filter((e) => e.process === 'edm' && !wired.includes(e));
  if (edm.length > 0) {
    const min = minutesOf(edm);
    lines.push(withFeatureGroups(edmRate
      ? withTrace(makeLine(CAM_ESTIMATED_EDM, 0, (min / 60) * edmRate.rate, min, edmRate, identity), stepsOf(edm, CAM_ESTIMATED_EDM, min))
      : withTrace(makeLine(CAM_ESTIMATED_EDM, 0, 0, min, millRate, identity), stepsOf(edm, CAM_ESTIMATED_EDM, min),
        [`no EDM machine rate for this location to cost ${edm.map((e) => e.what).join('; ')}`]), featuresOf(edm)));
  }
  return lines;
}

/**
 * The inside corners a wire cuts (CamEstimate.wire), timed as a wire EDM CAM system times a cut (wire-edm-time.ts): each corner's path
 * through its thickness at the machine's area rate, its skims, and the wire threaded once for each opening the corners are in.
 */
function wireCornerLine(
  wired: CamEstimates, rate: MHRRateInput, tech: NonNullable<MHRRateInput['wireEdmTech']>, identity: MachiningCostInput['processIdentityByMachineClass'],
): ProcessLineCost {
  const what = `${rate.machineName ?? 'the wire EDM'}'s technology table (${tech.source}; ${tech.material}, ${tech.wire})`;
  const time = wireEdmTime(wired.flatMap((e) => (e.wire?.cuts ?? []).map((c) => ({
    label: `${c.count} corner${c.count === 1 ? '' : 's'} through ${c.thicknessMm} mm`,
    lengthMm: c.pathMm, widthMm: null, thicknessMm: c.thicknessMm, opening: null, count: c.count,
    path: { pathMm: c.pathMm, how: 'across one corner: in along one wall from where the smallest cutter leaves it, round the corner, out along the other' },
  }))), null, tech);
  // wireEdmTime threads the wire once for the part; each further opening is one more threading.
  const starts = wired.reduce((s, e) => s + (e.wire?.starts ?? 1), 0);
  const moreThreadingS = Math.max(0, starts - 1) * tech.threadingS;
  const totalS = time.totalS + moreThreadingS;
  const steps: CalculationTraceStep[] = [
    ...wired.map((e) => traceInput(e.what, e.minutes * 60, 's', `CAM: ${e.basis}`)),
    inputStep('Cuts', null, time.cuts, time.cutsWhy),
    ...time.groups.flatMap((g) => [
      inputStep(`${g.label}: cut path`, 'mm', g.pathMm, `CAM: ${g.how}`),
      inputStep(`${g.label}: area rate at ${g.thicknessMm} mm`, 'mm²/min', g.areaRate, what),
      resultStep(`${g.label}: rough cut`, 's', g.roughS, 'cut path x thickness / area rate'),
      ...g.skimS.map((s, k) => resultStep(`${g.label}: skim ${k + 1}`, 's', s, `cut path / (rough feed x ${tech.skimFeedRatio[Math.min(k, tech.skimFeedRatio.length - 1)]}) (${what})`)),
      resultStep(`${g.label}: x ${g.count}`, 's', g.eachS * g.count, `each ${Math.round(g.eachS)} s`),
    ]),
    inputStep('Wire threading', 's', time.partThreadingS + moreThreadingS, `${starts} opening${starts === 1 ? '' : 's'}, the wire threaded through each (${what})`),
    traceCalc(`${CAM_WIRE_EDM_CORNERS} cycle time`, totalS, 's', 'The corners\' cuts, skims and threading'),
  ];
  const min = totalS / 60;
  return withTrace(makeLine(CAM_WIRE_EDM_CORNERS, 0, (min / 60) * rate.rate, min, rate, identity), steps);
}

/** What a CAM-timed line carries: its programs and operations, and the calculators' minutes beside them. */
function camTimeOfLine(cam: CamTime, kind: CamOperation['line'], calculatorMin: number): NonNullable<ProcessLineCost['camTime']> {
  return {
    source: cam.source,
    programs: [...cam.programs],
    machineName: cam.machineName,
    operations: camOperationsOf(cam, kind).map(({ name, program, timeSec, holes, cutSec, tool, operation, faceIds }) => ({
      name, program, timeSec, holes, cutSec, tool,
      // What the planner states of it: the catalog's operation, and the model's faces it cuts (a program that states none: neither).
      ...(operation ? { operation } : {}), ...(faceIds?.length ? { faceIds } : {}),
    })),
    calculatorMin: calculatorMin > 0 ? calculatorMin : null,
    unreachedPct: cam.unreachedPct,
  };
}

/**
 * The tools a CAM-timed line is cut with, each with the operations it is at feed in: the programs' own tools (generated programs list
 * them). Null when the line is not cut by programs that say so: an operation at feed names no tool (the shop's own program), or the
 * line's time is a model's, not a program's (wire EDM, grinding). Its wear is then the calculators' tools', scaled to the line's time.
 */
function camToolCutsOf(line: ProcessLineCost): CamToolCut[] | null {
  const cutting = (line.camTime?.operations ?? []).filter((o) => (o.cutSec ?? 0) > 0);
  if (cutting.length === 0 || cutting.some((o) => !o.tool)) return null;
  const byTool = new Map<string, CamToolCut>();
  for (const o of cutting) {
    const tool = o.tool;
    if (!tool) continue;
    const key = `${tool.kind}|${tool.label}|${tool.diameterMm ?? ''}`;
    const cut = byTool.get(key) ?? { operation: line.process, ...tool, cuts: [] };
    byTool.set(key, { ...cut, cuts: [...cut.cuts, { program: o.program, name: o.name, cutSec: o.cutSec ?? 0 }] });
  }
  return [...byTool.values()];
}

/** The tools' wear on a CAM-timed line whose programs do not name their tools: the calculators' tools, for the CAM program's minutes. */
function camWearScale(camMin: number, calculatorMin: number): number {
  return calculatorMin > 0 && camMin > 0 ? camMin / calculatorMin : 1;
}

/** A lathe line timed by its lathe programs: each of its operations' machine time as the program states it, then the line's time. */
function latheCamSteps(cam: LatheCamTime, line: LatheCamLine, lineMin: number, process: string): CalculationTraceStep[] {
  const what = cam.source === 'uploaded' ? 'the shop\'s lathe program' : 'the lathe program generated from the 3D model';
  return [
    ...cam.operations.filter((o) => o.line === line).map((o) => inputStep(`${o.program} · ${o.name}`, 's', o.timeSec,
      `CAM: ${what}${cam.machineName ? `, timed on ${cam.machineName}` : ''}`)),
    traceCalc(`${process} cycle time`, lineMin * 60, 's', 'The lathe programs\' operations of this line, with the time of each program outside its operations on its first line'),
  ];
}

/** What a CAM-timed lathe line carries: its programs and operations, and the calculators' minutes beside them. */
function latheCamTimeOfLine(cam: LatheCamTime, line: LatheCamLine, calculatorMin: number): NonNullable<ProcessLineCost['camTime']> {
  return {
    source: cam.source,
    programs: [...cam.programs],
    machineName: cam.machineName,
    operations: cam.operations.filter((o) => o.line === line).map(({ name, program, timeSec, cutSec, tool }) => ({ name, program, timeSec, holes: 0, cutSec, tool })),
    calculatorMin: calculatorMin > 0 ? calculatorMin : null,
    unreachedPct: 0,
  };
}

/**
 * One turning line's work, from the calculator run of each cylinder the bar leaves to turn: the cylinders the operation cuts (a run with a
 * time) or cannot time (a run lacking an input), summed into the line's run, and each Ring cut as a row the Process tree lists and lights.
 * A cylinder the operation has nothing to do on (no rough pass on 0.2 mm of stock) is not part of the line.
 */
function turningWork(operation: string, runs: readonly { cylinder: TurnedCylinder; run: CalcRun }[]): { run: CalcRun; rings: FeatureOp[] } {
  const hasTime = (run: CalcRun): run is CalcRun & { sec: number } => run.sec != null && run.sec > 0;
  const worked = runs.filter(({ run }) => hasTime(run) || run.missing.length > 0);
  return {
    run: worked.length > 0 ? sumRuns(worked.map(({ cylinder, run }) => ({ label: cylinder.label, run })), `${operation} cycle time`) : EMPTY_RUN,
    rings: worked.flatMap(({ cylinder: { ring, label }, run }) => (ring && hasTime(run) ? [{
      name: `${operation} // ${label}`, timeSec: run.sec, featureType: 'Ring', count: 1,
      ...(ring.faceIds.length > 0 ? { faceIds: [...ring.faceIds] } : {}),
    }] : [])),
  };
}

/**
 * CAD hole diameter / depth / count as calculator seeds (depth omitted when CAD has none). With the holes' feature_graph_v2 occurrences,
 * each input opens exactly those holes on the model (a 'features' ref); without them the inputs carry no ref.
 */
function holeSeeds(diameterMm: number, depthMm: number | null | undefined, count: number, occurrences?: readonly FeatureOccurrenceRef[]): Record<string, CalcSeed> {
  const ref = featuresRef(`Ø${diameterMm} holes`, occurrences);
  const withRef = (seed: CalcSeed): CalcSeed => (ref ? { ...seed, ref } : seed);
  const seeds: Record<string, CalcSeed> = {
    'Hole Diameter': withRef({ value: diameterMm, source: 'CAD: hole diameter' }),
    'Holes': withRef({ value: count, source: 'CAD: holes of this diameter' }),
  };
  if (depthMm != null && depthMm > 0) seeds['Hole Depth'] = withRef({ value: depthMm, source: 'CAD: hole depth' });
  return seeds;
}

/** A machine's setup as the line that carries it is charged it: its cost per part, and the setup time the line states. */
interface MachineSetup {
  cost: number;
  disclosure: { setupTimeMin: number; setupTimeSource: SetupTimeResolution['source'] };
}

/**
 * A line's request for its machine's setup: given its cycle time, it gets the
 * setup when it is the machine's first line with one, and null otherwise.
 */
type TakeMachineSetup = (cycleMin: number, evenWithoutTime?: boolean) => MachineSetup | null;

/**
 * A machine is set up once for the batch, and the setup is charged on the first
 * of its lines that has a cycle time: a line with no work does not carry it (a
 * line of 0 s reads as "no cycle time was resolved" and the route as not fully
 * costed). `evenWithoutTime` is for the line that stays on the route as a named
 * gap: what cannot be priced still carries the setup. Lines ask in the order
 * they are built; `charged` tells whether any took it.
 */
function machineSetupOnce(setup: MachineSetup): { take: TakeMachineSetup; charged: () => boolean } {
  let charged = false;
  return {
    take: (cycleMin, evenWithoutTime = false) => {
      if (charged || !(cycleMin > 0 || evenWithoutTime)) return null;
      charged = true;
      return setup;
    },
    charged: () => charged,
  };
}

/** The batch a line is costed at: the part's resolved costing input, which the eye opens. */
export const BATCH_SIZE_REF: SourceRef = { kind: 'costingInput', field: 'batchSize' };

/**
 * Where a resolved setup time came from, as trace steps (see resolveSetupMinutes): the setup time opens the machine's HR Rates record at
 * its setup_time_hr (a machine with none on file shows it blank: the setup is not costed), the batch the part's costing inputs.
 */
function setupTraceSteps(
  resolution: HeldSetupResolution,
  machine: MHRRateInput,
  batchSize: number,
  location?: string | null,
): CalculationTraceStep[] {
  const machineName = machine.machineName;
  const batch = Math.max(batchSize, 1);
  // The first workholder takes longer to install than the machine takes to set up: the batch's setup is the holder's install time.
  if (resolution.source === 'workholder' && resolution.workholder) {
    const h = resolution.workholder;
    const table = h.table ?? 'the workholder install table';
    return [
      {
        ...traceInput('Setup time', resolution.setupMin, 'min',
          `Workholder: ${h.name} install-and-remove time (${table}), longer than the ${r2(h.machineSetupMin)} min setup of ${machineName ?? 'the machine'}`),
        ...(h.table ? { ref: { kind: 'lookup' as const, domain: MACHINING_REFERENCE_DOMAIN, table: h.table, column: 'Install And Remove Time (min)', row: { Name: h.name } } } : {}),
      },
      { ...traceInput('Batch size', batch, null, 'BOM: batch size'), ref: BATCH_SIZE_REF },
      traceCalc('Setup per part', resolution.setupMin / batch, 'min', 'Setup time / Batch size'),
    ];
  }
  const source =
    resolution.source === 'machine' ? `Machine: ${machineName ?? 'selected machine'} setup_time_hr (mhr_records)`
    : resolution.source === 'calculator' ? 'Calculator: setup modelled for this part'
    : resolution.source === 'operation_lookup' ? 'Lookup: per-operation setup time'
    : 'Assumption: class default setup (no setup time on the machine record)';
  const machineId = machineRecordId(machine);
  const setupRef: SourceRef = machineId
    ? { kind: 'machine', machineId, machineName: machineName ?? '', machineClass: machine.machineClass, location: location ?? null, column: 'setup_time_hr' }
    : calculationRef('Setup time', [
      inputStep('Machine setup_time_hr', 'min', resolution.setupMin, `${machineName ?? 'The machine'}: no HR Rates record is selected for this line, so no setup time is read (not costed)`),
      resultStep('Setup time', 'min', resolution.setupMin, 'The machine\'s setup_time_hr x 60'),
    ]);
  return [
    { ...traceInput('Setup time', resolution.setupMin, 'min', source), ref: setupRef },
    { ...traceInput('Batch size', batch, null, 'BOM: batch size'), ref: BATCH_SIZE_REF },
    traceCalc('Setup per part', resolution.setupMin / batch, 'min', 'Setup time / Batch size'),
  ];
}

/**
 * Attaches a line's calculation trace and the confidence it supports:
 * 'verified' when every input is measured or looked up, 'derived' when any
 * input is a disclosed assumption (see machining-trace.ts).
 */
function withTrace(line: ProcessLineCost, trace: CalculationTraceStep[], missing: string[] = []): ProcessLineCost {
  if (trace.length > 0) {
    line.calculationTrace = trace;
    line.confidence = traceHasAssumption(trace) ? 'derived' : 'verified';
  }
  if (missing.length > 0) {
    // Part of this line's work has no real input to price it with: shown as a
    // gap (and the line total excludes it), never filled with a stand-in value.
    line.physicsGap = {
      gapType: 'unsupported_operation',
      process: line.process,
      machineClass: line.machineClass,
      reason: `Not priced — missing real input: ${missing.join('; ')}.`,
    };
    line.confidence = 'unsupported';
  }
  return line;
}

function makeLine(
  process: string,
  setupCost: number,
  runCost: number,
  cycleTimeMin: number,
  rate: MHRRateInput,
  processIdentityByMachineClass?: Record<string, { processGroup: string; processRoute: string; operation: string }>,
  // Un-amortised setup minutes and the resolveSetupMinutes() tier they came
  // from. A line with no setup of its own (an operation on a machine whose
  // setup another line of the route already charges: finish turning after
  // rough turning, rigid tapping on the mill) states exactly that: 0 minutes,
  // source 'none'. Left unset it read as "setup not resolved" and the whole
  // route was refused as not fully costed.
  setupDisclosure: { setupTimeMin: number; setupTimeSource: SetupTimeResolution['source'] } = { setupTimeMin: 0, setupTimeSource: 'none' },
): ProcessLineCost {
  // An operation run on another machine (rate.hostMachineClass) takes that
  // machine's Process/Category, and its own name as the Operation — never the
  // operation class's identity (tapping's catalog row is Sheet Metal). No host
  // identity on file means no identity, not the wrong one.
  const hostClass = rate.hostMachineClass;
  const hostIdentity = hostClass ? processIdentityByMachineClass?.[hostClass] : undefined;
  const identity = hostClass
    ? (hostIdentity ? { processGroup: hostIdentity.processGroup, processRoute: hostIdentity.processRoute, operation: process } : undefined)
    : processIdentityByMachineClass?.[rate.machineClass];
  // The callers time the line at the machine's hour rate (rate.rate: its direct and indirect overhead). The operators who run the machine are charged on top, for
  // the same minutes: the machine's own labour rate times its own operator count (HR Rates). A machine with no operator count or no labour rate on file charges
  // no labour, and missingOperatorLabourWarnings() says so; a count is never assumed.
  const labourPerHr = rate.operators != null && rate.labourRate != null ? rate.labourRate * rate.operators : 0;
  // The labour is the machine's minutes again, read back from its unrounded cost: from a cost already rounded to cents it was rounded twice.
  const setupLabour = rate.rate > 0 ? (setupCost / rate.rate) * labourPerHr : 0;
  const runLabour = rate.rate > 0 ? (runCost / rate.rate) * labourPerHr : 0;
  return {
    process,
    ...(identity ? { processGroup: identity.processGroup, processRoute: identity.processRoute, operation: identity.operation } : {}),
    ...(hostClass ? { hostMachineClass: hostClass } : {}),
    // Unrounded (see r2): the route's total is the sum of these, and Apply stores them as they are.
    setupCost: setupCost + setupLabour,
    runCost: runCost + runLabour,
    totalCost: setupCost + setupLabour + runCost + runLabour,
    // The cycle's two parts, kept apart so the cost table need not guess the split.
    machineCostPerPart: runCost,
    laborCostPerPart: runLabour,
    operators: rate.operators ?? null,
    // The cycle at the precision it is stored at (process_cost_records.cycle_time, seconds to four decimals): four decimals of a minute
    // (0.006 s) turned a 0.0024 s a part XRF lot check (60 s over a 25 000 batch) into 0, a line "with no cycle time" saved as not costed.
    cycleTimeMin: persistableCycleSec(cycleTimeMin) / 60,
    hourlyRate: rate.rate,
    rateSource: rate.source,
    machineClass: rate.machineClass,
    machineName: rate.machineName,
    commodityCode: rate.commodityCode,
    labourRate: rate.labourRate ?? null,
    setupTimeMin: setupDisclosure.setupTimeMin,
    setupTimeSource: setupDisclosure.setupTimeSource,
  };
}

/** One sentence per machine whose lines carry no operator labour because HR Rates has no operator count or no labour rate for it. */
function missingOperatorLabourWarnings(lines: readonly ProcessLineCost[]): string[] {
  const machines = new Set(lines
    .filter((l) => l.rateSource === 'mhr_database' && l.totalCost > 0 && (l.operators == null || l.labourRate == null))
    .map((l) => `${l.machineName ?? l.machineClass}: no ${l.operators == null ? 'operator count' : 'labour rate'} on file`));
  return [...machines].map((m) => `${m}, operator labour not costed on its lines.`);
}

/**
 * One thread-size group through the "Tapping" calculator: nominal diameter
 * from the thread size (M8 -> 8 mm; a unified inch size 1/4-20 -> 6.35 mm,
 * #8-32 -> 4.166 mm), the part's pitch, else the pitch the size itself states
 * (a unified size's threads per inch: 25.4 / 20 = 1.27 mm), else the ISO 261
 * coarse pitch of a metric size; the part's thread depth, and tblTapping's
 * cutting speed. A size that is neither, or an off-series metric size with no
 * pitch, is left unpriced and named — never an assumed value.
 */
export function computeTapCycle(
  thread: { size: string; count: number; pitchMm?: number; depthMm?: number; occurrences?: readonly FeatureOccurrenceRef[] },
  matClass: MaterialClass,
  workbook: MachiningWorkbookInput | null | undefined,
  calculators: MachiningCalculators | null | undefined,
  machine: Record<string, CalcSeed> = {},
): DrillCycle {
  const none = (missing: string[]): DrillCycle => ({ sec: null, trace: [], missing, calculatorId: null, calculatorVersion: null, lookups: {} });
  const size = String(thread.size ?? '').trim();
  // A unified inch size states its own diameter and pitch (thread-size.ts); a metric size its diameter.
  const unified = unifiedThreadSize(size);
  const diameterMm = unified?.diameterMm ?? (/^M/i.test(size) ? nominalThreadDiameterMm(size) : null);
  if (diameterMm == null) return none([`a thread size that can be read: metric (M8, M8x1.25) or unified inch (1/4-20, #8-32); got "${thread.size}"`]);
  const pitchMm = thread.pitchMm != null && thread.pitchMm > 0 ? thread.pitchMm : (unified?.pitchMm ?? isoCoarsePitchMm(diameterMm));
  // The tapped holes on the model, when the threads came from the CAD: their inputs light exactly those holes. A thread the drawing names
  // and the CAD did not find tapped opens its callout: the size and count the drawing states.
  const holesRef = featuresRef(`${thread.size} tapped holes`, thread.occurrences)
    ?? calculationRef(`${thread.size} thread callout`, [
      inputStep('Thread size', null, thread.size, 'The drawing\'s thread callout (drawing analysis)'),
      inputStep('Threads', null, thread.count, 'The drawing\'s thread callout (drawing analysis): threads of this size'),
    ]);
  const seeds: Record<string, CalcSeed> = {
    'Thread Diameter': unified
      ? {
        value: diameterMm, source: `Thread size ${thread.size}: ${unified.diameterText} x 25.4`,
        ref: calculationRef(`Nominal diameter of ${thread.size}`, [
          inputStep('Thread size', null, thread.size, 'CAD/drawing: the thread callout', holesRef),
          resultStep('Thread Diameter', 'mm', diameterMm, `${unified.diameterText} x 25.4 mm (ASME B1.1 unified inch thread)`),
        ]),
      }
      : { value: diameterMm, source: `Thread size ${thread.size}`, ref: holesRef },
    'Threads': { value: thread.count, source: 'CAD/drawing: threads of this size', ref: holesRef },
  };
  if (pitchMm != null) {
    seeds['Thread Pitch'] = thread.pitchMm != null && thread.pitchMm > 0
      ? { value: pitchMm, source: 'CAD/drawing: thread pitch', ref: holesRef }
      : unified ? {
        value: pitchMm, source: `Thread size ${thread.size}: ${unified.threadsPerInch} threads per inch (25.4 / ${unified.threadsPerInch} mm)`,
        ref: calculationRef(`Pitch of ${thread.size}`, [
          inputStep('Threads per inch', null, unified.threadsPerInch, `Thread size ${thread.size}`, holesRef),
          resultStep('Thread Pitch', 'mm', pitchMm, '25.4 / Threads per inch'),
        ]),
      } : {
        value: pitchMm, source: `ISO 261 coarse pitch of M${diameterMm}`,
        ref: calculationRef(`ISO 261 coarse pitch of M${diameterMm}`, [
          inputStep('Nominal diameter', 'mm', diameterMm, `Thread size ${thread.size}`, holesRef),
          resultStep('Thread Pitch', 'mm', pitchMm, 'The coarse pitch of the nominal diameter in ISO 261 (no pitch on the CAD or the drawing)'),
        ]),
      };
  }
  if (thread.depthMm != null && thread.depthMm > 0) {
    seeds['Thread Depth'] = { value: thread.depthMm, source: 'CAD: tapped hole depth', ref: holesRef };
  } else {
    // No depth on file (a thread the drawing names and the CAD did not find tapped): the thread engagement a tapped hole is cut for, by
    // the material it is tapped in.
    const factor = THREAD_ENGAGEMENT[matClass];
    const depth = Math.round(factor * diameterMm * 1000) / 1000;
    seeds['Thread Depth'] = {
      value: depth,
      source: `Thread engagement rule: ${factor} x the ${diameterMm} mm nominal diameter in ${matClass.replace('_', ' ')} (${THREAD_ENGAGEMENT_SOURCE}); no tapped hole of this size in the CAD`,
      ref: calculationRef('Thread engagement depth', [
        inputStep('Nominal diameter', 'mm', diameterMm, `Thread size ${thread.size}`, holesRef),
        inputStep('Engagement factor', null, factor, `Thread engagement in ${matClass.replace('_', ' ')}: ${THREAD_ENGAGEMENT_SOURCE}`),
        resultStep('Thread Depth', 'mm', depth, 'Engagement factor x Nominal diameter'),
      ]),
    };
  }
  if (pitchMm == null) return none([`a thread pitch (M${diameterMm} is off the ISO 261 coarse series and none was given)`]);
  return workbookCycle('Tapping', workbook, calculators, matClass, seeds, machine);
}

/**
 * The thread engagement a tapped hole is cut for, as a multiple of the nominal diameter, by the material it is tapped in: the common
 * engineering rule of 1 x D in steel, 1.5 x D in cast iron and brass, 2 x D in aluminium (the softer the parent metal, the longer the
 * engagement that holds the screw). Titanium and the tool and stainless steels are at least as strong as steel; a plastic is softer than
 * aluminium and takes its 2 x D, and magnesium is no stronger than aluminium and takes it too. Used only for a thread with no depth on file.
 */
export const THREAD_ENGAGEMENT: Readonly<Record<MaterialClass, number>> = {
  mild_steel: 1, stainless: 1, tool_steel: 1, titanium: 1, copper_alloy: 1.5, aluminum: 2, plastic: 2,
  gray_iron_ferritic: 1.5, gray_iron_pearlitic: 1.5, ductile_iron_ferritic: 1.5, ductile_iron_martensitic: 1.5,
  malleable_iron_ferritic: 1.5, malleable_iron_martensitic: 1.5, magnesium: 2,
};
export const THREAD_ENGAGEMENT_SOURCE = 'Project Materials, Thread engagement; Tameson, Thread engagement chart: 1 x D steel, 1.5 x D cast iron and brass, 2 x D aluminium';

/** Tapping time for every thread on the part: one calculator run per thread-size group. */
function tapThreadGroups(
  threads: Array<{ size: string; count: number; pitchMm?: number; depthMm?: number; occurrences?: FeatureOccurrenceRef[] }>,
  matClass: MaterialClass,
  workbook: MachiningWorkbookInput | null | undefined,
  calculators: MachiningCalculators | null | undefined,
  machine: Record<string, CalcSeed>,
): { min: number; trace: CalculationTraceStep[]; missing: string[]; calculatorId: string | null; calculatorVersion: number | null; lookups: CalcRun['lookups']; groups: FeatureOp[]; toolJobs: ToolWearJob[] } {
  const trace: CalculationTraceStep[] = [];
  const missing: string[] = [];
  const lookups: CalcRun['lookups'] = {};
  const groups: FeatureOp[] = [];
  let totalSec = 0;
  // The taps' wear: one tap for each thread size.
  const toolJobs: ToolWearJob[] = [];
  let calculatorId: string | null = null;
  let calculatorVersion: number | null = null;
  const multi = threads.length > 1;
  for (const t of threads) {
    const cycle = computeTapCycle(t, matClass, workbook, calculators, machine);
    calculatorId = cycle.calculatorId ?? calculatorId;
    calculatorVersion = cycle.calculatorVersion ?? calculatorVersion;
    Object.assign(lookups, cycle.lookups);
    if (cycle.sec == null) {
      missing.push(...cycle.missing.map((x) => `${x} (${t.size} × ${t.count})`));
      continue;
    }
    totalSec += cycle.sec;
    toolJobs.push(...namedJobs(cycle.toolJobs, `${t.size} ×${t.count}`, t.occurrences));
    trace.push(...(multi ? prefixTrace(`${t.size} ·`, cycle.trace) : cycle.trace));
    // The tapped holes of this size, for the Process tree (only when the threads came from the CAD, so they name real holes).
    if (t.occurrences?.length) {
      groups.push({
        name: `${t.size} tapped ×${t.count}`, timeSec: cycle.sec, featureType: 'tapping', count: t.count,
        featureIds: [...new Set(t.occurrences.map((o) => o.featureId))], occurrenceRefs: t.occurrences.map((o) => ({ ...o })),
      });
    }
  }
  if (multi && trace.length > 0) trace.push(traceCalc('Tapping cycle time', totalSec, 's', 'Sum of every thread-size group Cycle Time'));
  return { min: totalSec / 60, trace, missing, calculatorId, calculatorVersion, lookups, groups, toolJobs };
}


// ── Inspection line (the machining workbook's Inspection sheet) ────────────────
// A batch is inspected by sample: 60 s a batch for its 5 sampled parts of every 50 it starts (the whole batch when smaller than its
// sample), the time shared over the parts the batch makes (user decision 2026-11-25; migration 1151). The holes the part has that are
// inspected (Special Inspection: Feature Inspection) are listed on the line for the Process tree and lit on the model.
function computeInspectionLine(
  inspected: ReadonlyArray<{ featureId: string; occurrenceIndex: number }>,
  inspectionRate: MHRRateInput,
  batchSize: number,
  calculators: MachiningCalculators | null | undefined,
  warnings: string[],
  processIdentityByMachineClass?: Record<string, { processGroup: string; processRoute: string; operation: string }>,
  /** The machining workbook's tables: the inspection gauge's price and life (tblCuttingToolCost), the line's tool cost. */
  workbook?: MachiningWorkbookInput | null,
  matClass: MaterialClass = 'mild_steel',
): ProcessLineCost {
  const batch = Math.max(batchSize, 1);
  const seeds: Record<string, CalcSeed> = {
    'Batch Size': { value: batch, source: 'BOM: the batch size, the batch the sample is taken from', ref: BATCH_SIZE_REF },
  };
  // The gauge's price and life, from the workbook's tool table (the same for every material).
  const gauge = workbookSeeds(workbook, 'Inspection', null, matClass, seeds);
  const run = runMachiningCalculator(calculators, 'Inspection', { ...seeds, ...gauge.seeds });
  if (run.missing.length > 0) warnings.push(`Inspection not priced — missing real input: ${run.missing.join('; ')}.`);
  const cycleMin = (run.sec ?? 0) / 60;
  // Real per-CMM mhr_records.setup_time_hr first, then the cited class
  // constant — see resolveSetupMinutes().
  const setupResolution = resolveSetupMinutes({
    process: 'Inspection',
    // The inspection station's reference record states its setup, and states 0: a recorded zero, not a gap.
    referenceSetupTimeHr: inspectionRate.referenceSetupTimeHr,
    machineSetupTimeHr: inspectionRate.setupTimeHr,
    machineName: inspectionRate.machineName,
  });
  if (setupResolution.warning) warnings.push(setupResolution.warning);
  const setupCost = (setupResolution.setupMin / 60) * inspectionRate.rate / batch;
  const runCost = (cycleMin / 60) * inspectionRate.rate;
  const line = withRun(makeLine('Inspection', setupCost, runCost, cycleMin, inspectionRate, processIdentityByMachineClass, {
    setupTimeMin: setupResolution.setupMin, setupTimeSource: setupResolution.source,
  }), run, setupTraceSteps(setupResolution, inspectionRate, batchSize));
  // The holes inspected (Special Inspection: Feature Inspection), for the Process tree: the batch's sample inspection covers them all.
  if (inspected.length > 0) {
    line.featureBreakdown = [{
      name: `Feature Inspection ×${inspected.length}`,
      timeSec: run.sec ?? 0,
      featureType: 'inspection',
      count: inspected.length,
      featureIds: [...new Set(inspected.map((o) => o.featureId))],
      occurrenceRefs: [...inspected],
    }];
  }
  // The inspection gauge's wear (the workbook's Rs 3500 over 10 000 parts), on the line as every workbook tool's.
  return run.sec != null ? withToolCost(line, toolJobsOf(calculators, 'Inspection', run), workbook, inspectionRate, warnings) : line;
}

// Surface treatment is now in its own module to avoid circular dep with cost-engine.ts.
import { computeSurfaceTreatmentLine } from '../../shared/process/cost-surface-treatment';
export { computeSurfaceTreatmentLine };

// ── Route complexity score (0–100) ───────────────────────────────────────────
// Inputs: raw feature counts + setup count per machine class.
// Used downstream for production scenario selection, AI recommendations, and
// quoting confidence bands. Each bucket contributes 0–20 points.

export function computeRouteComplexityScore(
  holeCount: number,
  pocketCount: number,
  threadCount: number,
  setupCount: number,
  gdtFeatureCount: number,
): number {
  const holeScore   = Math.min(holeCount   / 30, 1) * 20;
  const pocketScore = Math.min(pocketCount / 10, 1) * 20;
  const threadScore = Math.min(threadCount / 10, 1) * 20;
  const setupScore  = Math.min((setupCount - 1) / 2, 1) * 20;  // 1→0, 2→10, 3→20
  const gdtScore    = Math.min(gdtFeatureCount / 5, 1) * 20;
  return Math.round(holeScore + pocketScore + threadScore + setupScore + gdtScore);
}

// ── Machine capability check ──────────────────────────────────────────────────

// Root-caused 2026-09-16: this used to be the ONLY domain in the platform
// still doing a class-level bounding-box check instead of real per-machine
// capability hydration (checkMachineCapability, used by every Sheet Metal
// engine) — confirmed live: mhr_records never carried real per-machine
// work-envelope data for CNC machines at all until migration 755 staged it
// (max_diameter_mm/max_length_mm for the 4 real lathe categories,
// max_x_mm/max_y_mm/max_z_mm for the 3 real mill categories — the only 7
// of the 38 real Machining categories selector.ts can currently route a
// specific machine to). Now delegates to the same shared
// checkMachineCapability every other domain uses, via new CNC-specific
// branches added there (turning: partDiameterMm/partLengthMm vs
// maxDiameterMm/maxLengthMm; milling: partLengthMm/partWidthMm/
// partHeightMm vs maxXMm/maxYMm/maxZMm, the first real Z-axis check this
// function has ever had).
//
// realCapability/capabilitySource are optional and threaded through from
// the caller's already-resolved MachineCandidate (MHRRateInput.selection)
// — when absent (the two registry engines' pre-selection, class-only
// feasibility gate, before any specific machine is chosen; or physics
// selection disabled), this falls back to the previous class-level
// MACHINE_ENVELOPE default exactly as before — a real, disclosed
// "no specific machine selected yet" case, not a regression.
//
// Weight capacity has no real per-machine source anywhere in
// memory/machining/ (no max_workpiece_weight_kg-equivalent field exists in
// the real limits data for any of the 7 wired categories) — stays on the
// class-level MACHINE_ENVELOPE default for every caller, a disclosed gap,
// not fabricated per-machine data.
export function checkMachiningCapability(
  machineClass: MachineClassId,
  maxLength: number,
  maxWidth: number,
  maxHeight: number,
  weightKg: number,
  realCapability?: MachineCapability | null,
  capabilitySource?: 'imported' | 'seed' | 'default_class',
): MachiningCapabilityResult {
  const env = MACHINE_ENVELOPE[machineClass];
  const warnings: string[] = [];

  if (realCapability) {
    // Real granular turning classes — replaces the deleted cnc_lathe/
    // cnc_lathe_live coarse buckets.
    const isTurning =
      machineClass === '2_axis_lathe' || machineClass === '3_axis_lathe' ||
      machineClass === '2_axis_bar_feed_lathe_with_sub_spindle' || machineClass === '3_axis_bar_feed_lathe_with_sub_spindle';
    const geometry: PartGeometryForCapability = {
      sheetThicknessMm: 0,
      flatPatternLengthMm: null,
      flatPatternWidthMm: null,
      ...(isTurning
        ? {
            // Same bar-stock diameter/length convention already used
            // elsewhere in this file for turned parts (e.g. computeTurningCostSummary's
            // fallbackDiamMm = max(maxWidth, maxHeight)) — the turning axis
            // is maxLength, the cross-section swing is the larger of the
            // other two bounding-box dimensions.
            partDiameterMm: Math.max(maxWidth, maxHeight),
            partLengthMm: maxLength,
          }
        : {
            partLengthMm: maxLength,
            partWidthMm: maxWidth,
            partHeightMm: maxHeight,
          }),
    };
    const result = checkMachineCapability(machineClass, null, geometry, realCapability, capabilitySource);
    warnings.push(...result.reasons);
    const weightCapable = !(weightKg > 0 && weightKg > env.maxWeightKg);
    if (!weightCapable) {
      warnings.push(`Part weight (${r2(weightKg)} kg) exceeds machine weight capacity (${env.maxWeightKg} kg, class default — no real per-machine weight data exists yet).`);
    }
    return { overallCapable: result.capable && weightCapable, machineCapabilityWarnings: warnings };
  }

  // No real capability resolved — class-level default, same as before.
  if (maxLength > env.l || maxWidth > env.w || maxHeight > env.h) {
    warnings.push(
      `Part envelope (${maxLength}×${maxWidth}×${maxHeight} mm) exceeds machine working volume ` +
      `(${env.l}×${env.w}×${env.h} mm, class default — no specific machine selected yet).`,
    );
  }
  if (weightKg > 0 && weightKg > env.maxWeightKg) {
    warnings.push(
      `Part weight (${r2(weightKg)} kg) exceeds machine weight capacity (${env.maxWeightKg} kg).`,
    );
  }
  return { overallCapable: warnings.length === 0, machineCapabilityWarnings: warnings };
}

export interface LatheCapabilityResult extends MachiningCapabilityResult {
  /** The live-tool part of the warnings: what the machine cannot make, or that its live tooling is not on file. */
  liveToolWarnings: string[];
  /** The part is within the machine's envelope; and the machine has the live tool the part needs (true when it needs none, or it is not on file). */
  holdsThePart: boolean;
  hasTheLiveTool: boolean;
}

/**
 * Whether a lathe can make the part: the part within the machine's envelope (checkMachiningCapability) and, when the part needs a live
 * tool (cross and off-axis holes, milled keyways, slots and flats: live-tooling.ts), the machine having one. ONE definition for the cost summary
 * and the route comparison, so the route the Cost tab quotes is one the comparison calls capable.
 */
export function checkLatheCapability(
  machineClass: MachineClassId,
  part: { maxLength: number; maxWidth: number; maxHeight: number; weightKg: number; liveTool: LiveToolWork },
  machine: { name: string; capability?: MachineCapability | null; capabilitySource?: 'imported' | 'seed' | 'default_class' },
): LatheCapabilityResult {
  const envelope = checkMachiningCapability(
    machineClass, part.maxLength, part.maxWidth, part.maxHeight, part.weightKg, machine.capability, machine.capabilitySource,
  );
  const liveTooling = liveToolingVerdict(part.liveTool, machine.capability, machine.name);
  return {
    overallCapable: envelope.overallCapable && liveTooling.capable,
    machineCapabilityWarnings: [...envelope.machineCapabilityWarnings, ...liveTooling.warnings],
    liveToolWarnings: liveTooling.warnings,
    holdsThePart: envelope.overallCapable,
    hasTheLiveTool: liveTooling.capable,
  };
}

/**
 * What milling operations cost on a mill, as its line prices them: the station's "Machining - Milling" calculator on their times, with a
 * tool change for each cutter and a rapid move to each feature they cut, at the machine's rate with its operators' labour. Null when the
 * station's calculator is not on file or cannot time them.
 */
export function millingOperationsCost(
  machiningCalculators: MachiningCostInput['machiningCalculators'], machineClass: MachineClassId, ops: NonNullable<MachiningCostInput['featureOps']>,
  moves: MillingMoves,
): number | null {
  const { mhrRate } = moves;
  const run = runMachiningCalculator(machiningCalculators, realProcessName(machineClass), millingSeeds(ops, moves));
  if (run.sec == null) return null;
  const minutes = run.sec / 60;
  return makeLine(realProcessName(machineClass), 0, (minutes / 60) * mhrRate.rate, minutes, mhrRate).runCost;
}

/**
 * The drilling of hole groups as one sequenced operation of a mill (featureOps): the Drilling calculator's time on them on that mill's
 * spindle, with their drills as its tool wear. For a mill that is given its holes by group and not by the operation sequence: the mill
 * that follows a lathe with no live tool (the service's turnedWithMill). Null with no hole to drill.
 */
export function drillingOperationOf(
  input: Pick<MachiningCostInput, 'materialGrade' | 'workbook' | 'machiningCalculators' | 'location'>,
  holeGroups: MachiningCostInput['holeGroups'], rate: MHRRateInput,
): OperationLine | null {
  const count = holeGroups.reduce((sum, g) => sum + g.count, 0);
  if (count === 0) return null;
  const drilling = drillHoleGroups(holeGroups, count, input.materialGrade, input.workbook, input.machiningCalculators, spindleLimitSeed(rate, input.location));
  return {
    name: 'Drilling', timeSec: drilling.min * 60, source: 'feature', cadFeatureType: 'SimpleHole', count,
    trace: drilling.trace, toolJobs: drilling.toolJobs, rows: drilling.rows,
    ...(drilling.missing.length > 0 ? { missing: drilling.missing.join('; ') } : {}),
  };
}

/** Said on a quote whose part has no stock (input.blankResult): the engine prices no material and sizes no stock of its own. */
export const NO_STOCK_WARNING = 'No stock is chosen for the part: its material is not costed, and nothing is estimated in its place.';

// ── Milled cost summary ──────────────────────────────────────────────────

export function computeMillingCostSummary(given: MachiningCostInput, machineClass: MachineClassId): CostSummaryDto {
  const summary = millingCostSummary(given, machineClass);
  return given.fromDrawing ? measuredFromDrawing(summary) : summary;
}

function millingCostSummary(
  given: MachiningCostInput,
  machineClass: MachineClassId,
): CostSummaryDto {
  // The part's operations timed on this route's machine: a calculator caps its spindle at the machine's own limit.
  const input: MachiningCostInput = given.featureOps
    ? { ...given, featureOps: timeOperations(given.featureOps, given.machiningCalculators, spindleLimitSeed(given.mhrRate, given.location)) }
    : given;
  const {
    volume, surfaceArea, maxLength, maxWidth, maxHeight,
    holeCount, holeGroups, materialGrade, materialCostPerKg,
    materialDensityKgM3, materialSource, threads, tightestToleranceMm,
    gdtFeatureCount, batchSize, family, finishedWeightKg, mhrRate, tappingRate, deburrRate,
    inspectionRate, surfaceTreatment,
  } = input;

  const warnings: string[] = [];
  const processLines: ProcessLineCost[] = [];
  const matClass = detectMaterialClass(materialGrade);
  const location = input.location ?? '__default__';

  // ── Stock ─────────────────────────────────────────────────────────────────
  // The piece the mill starts from is the stock chosen for the part (input.blankResult). With none, nothing is estimated in its place:
  // the material is not costed, and the quote says so.
  const billetVolMm3 = input.blankResult?.billetVolMm3 ?? 0;
  const billetWeightKg = r3((billetVolMm3 / 1e9) * materialDensityKgM3);
  // The stock bought per part: the piece itself, or its share of the whole bar or plate when the stock model states one.
  const stockWeightKg = input.blankResult?.purchasedVolMm3 != null ? r3((input.blankResult.purchasedVolMm3 / 1e9) * materialDensityKgM3) : billetWeightKg;
  // Stock weight x cost/kg. No markup: the reference has none, and its only
  // scrap adjustment (per-material Scrap Cost Percent) is a resale CREDIT,
  // applied only when enableScrapMaterialCredit is true — false in
  // memory/Machining, Stock Maching and Multi-Spindle Maching.
  // The weight is to the gram, as shown and as Apply writes it on the material record (grossWeightKg), so the record and the quote price the
  // same weight; the money is not rounded (see r2).
  const materialCost = stockWeightKg * materialCostPerKg;

  if (!materialGrade) warnings.push('Material grade not set — default mild steel rates applied');
  if (!input.blankResult) warnings.push(NO_STOCK_WARNING);
  if (volume > 0 && billetVolMm3 > 0 && volume > billetVolMm3) {
    warnings.push(
      'CAD part volume exceeds the stock it is cut from — geometry or unit data is inconsistent; material cost and chip loss are unreliable until the model is re-analysed.',
    );
  }

  // ── Setup (amortised over batchSize, includes fixture amortization) ────────
  // Root cause (confirmed live, 2026-09-18): "Setup" is not a real
  // manufacturing operation in its own right — it's the one-time
  // workholding/fixturing/zero-setting overhead of using THIS machine for
  // the whole job, real but not a distinct process step. Showing it as its
  // own peer row in the Manufacturing Process tree (with the same machine
  // repeated on every row) misrepresented it as a 44th operation. Folded
  // into the first line this machine produces that has a cycle time (CNC
  // Milling, when it mills anything) instead —
  // the same convention every engine built later this session already uses
  // (Jig Boring/Cylindrical Grinding/Keyway Broaching/etc. each carry their
  // own setupCost + runCost on ONE line, never a separate "Setup" line).
  // Real per-machine mhr_records.setup_time_hr, else not costed — see
  // resolveSetupMinutes() (no per-operation machining_reference_data table
  // analogous to Sheet Metal's sm_lookup_op_setup_time exists yet).
  // The setups of the route: the clampings this mill's own axes need for the sides it is given, read from the part (millSetupPlan).
  // SETUP_COUNT's figure per class stands only when the part's sides were not read.
  const planned = millSetupPlan(input, mhrRate);
  const clamp = planned ? clampingsOf(planned.plan) : null;
  const setupCount = clamp?.clampings ?? SETUP_COUNT[machineClass];
  // The workholder of each setup, chosen first: the batch's setup is the larger of the machine's own and the first holder's install.
  const held = workholdingOf(input, machineClass, mhrRate, clamp?.clampings ?? input.partSetup?.setups ?? setupCount, null);
  const setupResolution = setupWithWorkholder(resolveSetupMinutes({
    process: realProcessName(machineClass),
    machineSetupTimeHr: mhrRate.setupTimeHr,
    machineName: mhrRate.machineName,
  }), held.machiningWorkholding);
  if (setupResolution.warning) warnings.push(setupResolution.warning);
  const setupMin = setupResolution.setupMin / Math.max(batchSize, 1);
  const setupCostVal = (setupMin / 60) * mhrRate.rate;
  // The mill's lines ask for its setup in the order they are built: the
  // milling line, the part's loading and unloading (Part Setup), then the
  // tapping, rotary broaching and reaming the mill does. The first with a
  // cycle time carries it; milling that cannot be priced keeps its line as a
  // named gap, which carries it (machineSetupOnce).
  const millSetup = machineSetupOnce({ cost: setupCostVal, disclosure: { setupTimeMin: setupResolution.setupMin, setupTimeSource: setupResolution.source } });

  // ── CNC Milling (roughing + all hole operations on the same machine) ─────
  // When feature_graph_v2 data is available (featureOps), use per-feature cycle
  // times from the operation sequencer — this is Fix 3 + Fix 4. The sequencer
  // already breaks out Drill, Tap, Pocket Rough/Finish per occurrence so we sum
  // all machining ops and bill them against the VMC rate. The stock the feature operations leave around the part is in the
  // sequence too, as one Bulk Milling operation (stock-excess.ts), so the whole piece is machined down to the part.
  // Without feature data: one Bulk Milling operation on the stock volume less the part volume.
  //
  // machinabilityRating scales MRR: Al 6061 ≈ 150 (2× mild steel baseline of 75).
  const machinabilityFactor = (input.machinabilityRating ?? 75) / 75;

  let cncMillingMin = 0;
  let millRun: CalcRun | null = null;
  // The drilling line (MILLING_DRILLING_OPERATIONS): its time, run, steps, what it lacks and its tool wear.
  let drillingLineMin = 0;
  let drillingRun: CalcRun | null = null;
  let drillingSteps: CalculationTraceStep[] = [];
  let drillingLacks: string[] = [];
  let drillingJobs: ToolWearJob[] = [];
  // Without feature data: the Drilling calculator's rows, one per hole size (with feature data the service attaches the operations).
  let drillingRows: FeatureOp[] = [];
  // Without feature data: what the bulk milling and the drilling lack of their real inputs.
  const unpricedWithoutFeatures: string[] = [];
  // Without feature data: the steps and the tool wear of the operations the line times (Facing, Bulk Milling, Drilling, Boring).
  let fallbackSteps: CalculationTraceStep[] = [];
  let fallbackJobs: ToolWearJob[] = [];
  if (Array.isArray(input.featureOps) && input.featureOps.length > 0) {
    // Root-caused live (2026-09-18): buildOperationSequence() (the feature
    // sequencer) emits its OWN "Tapping" entry for every tapped hole (real
    // tapping physics) and an unconditional flat "Deburr" 90s
    // placeholder for every part — but this function ALSO independently
    // computes real Tapping time (tapThreadGroups, the tblTapping
    // calculator, same threads) and real Deburring time
    // (tblDeburring-based deburrMin below), each billed as its OWN dedicated
    // process line at its OWN dedicated rate (tappingRate/deburrRate, not
    // mhrRate) — see MILLING_DOUBLE_BILLED_ELSEWHERE's own doc comment
    // above for why this exact set and why it's shared, not local.
    // The line's time is the "Machining - Milling" calculator of this machine's station: each catalog
    // operation group's time on the part's features, then a tool change for each cutter and a rapid move to
    // each feature, at this machine's rapid traverse rate.
    // The drilling operations are timed on the Drilling line, by the same station calculator on them alone (MILLING_DRILLING_OPERATIONS).
    const moves = {
      mhrRate, location: input.location, partBoxLengthMm: input.maxLength, rapidTransferDistanceFactor: input.rapidTransferDistanceFactor ?? null,
      partBox: { lengthMm: input.maxLength, widthMm: input.maxWidth, heightMm: input.maxHeight },
    };
    const millOps = input.featureOps.filter((o) => !MILLING_DRILLING_OPERATIONS.has(o.name));
    const drillOps = input.featureOps.filter((o) => MILLING_DRILLING_OPERATIONS.has(o.name));
    millRun = runMachiningCalculator(input.machiningCalculators, realProcessName(machineClass), millingSeeds(millOps, moves));
    cncMillingMin = (millRun.sec ?? 0) / 60;
    if (drillOps.length > 0) {
      drillingRun = runMachiningCalculator(input.machiningCalculators, realProcessName(machineClass), millingSeeds(drillOps, moves));
      drillingLineMin = (drillingRun.sec ?? 0) / 60;
      drillingSteps = sequencedSteps(drillOps);
      drillingLacks = [...new Set(drillOps.filter((o) => o.missing).map((o) => o.missing!))];
      drillingJobs = drillOps.flatMap((o) => o.toolJobs ?? []);
      drillingRows = drillOps.flatMap((o) => o.rows ?? []);
    }
  } else {
    // No feature graph (the CAD engine did not return feature_graph_v2): the stock piece's faces faced as the sequenced route faces them
    // (the stock model's facing, stock/stock-facing.ts), the rest of the stock-to-part volume one Bulk Milling operation, the holes drilled
    // and a hole the drills do not reach bored to size, each timed by its calculator on this mill's spindle.
    const machine = spindleLimitSeed(mhrRate, input.location);
    const facing = input.blankResult?.facing;
    const faced = facing ? workbookCycle('Facing', input.workbook, input.machiningCalculators, matClass, {
      ...stockFacingSeeds(facing),
    }, machine) : null;
    const facingMin = (faced?.sec ?? 0) / 60;
    const facingMissing = faced && faced.sec == null ? faced.missing : [];
    if (facingMissing.length > 0) warnings.push(`Facing not priced — missing real input: ${facingMissing.join('; ')}.`);
    // What Facing takes off the piece is not milled again in bulk.
    const materialRemovalMm3 = Math.max(0, billetVolMm3 - volume - (facing?.volumeMm3 ?? 0));
    const rate = input.millingRemovalRateMm3PerMin;
    const bulk = runMachiningCalculator(input.machiningCalculators, 'Bulk Milling', {
      'Removed Volume': {
        value: materialRemovalMm3, source: 'Stock volume less the CAD part volume',
        ref: calculationRef('Stock volume less the part', [
          inputStep('Stock piece volume', 'mm^3', billetVolMm3, `The stock chosen for the part: ${input.blankResult?.sizeLabel ?? 'none'}`, input.blankResult?.barDiameterRef),
          inputStep('Part volume', 'mm^3', volume, 'CAD: the part\'s volume'),
          ...(facing?.volumeMm3 ? [inputStep('Volume faced off the piece', 'mm^3', facing.volumeMm3, 'The Facing of the piece\'s faces (the stock model)')] : []),
          resultStep('Removed Volume', 'mm^3', materialRemovalMm3, `Stock piece volume - Part volume${facing?.volumeMm3 ? ' - Volume faced off the piece' : ''}`),
        ]),
      },
      ...meanStockDepthSeed(materialRemovalMm3, surfaceArea),
      ...(rate != null && rate > 0 ? { 'Material Removal Rate': removalRateSeed(matClass, rate, machinabilityFactor) } : {}),
    });
    const bulkMissing = !input.blankResult ? ['the stock the part is cut from'] : materialRemovalMm3 > 0 ? bulk.missing : [];
    if (bulkMissing.length > 0) warnings.push(`Bulk Milling not priced — missing real input: ${bulkMissing.join('; ')}.`);
    const roughingMin = materialRemovalMm3 > 0 ? (bulk.sec ?? 0) / 60 : 0;

    // Bulk Milling leaves the part's surfaces rough: each is finished once, by the finishing end mill of the material (the pass a part
    // with feature data gets face by face). The wall of a hole is not: it is drilled, or bored to size, on its own line.
    const holeWallMm2 = holeGroups.reduce((sum, g) => sum + (g.depth_mm != null && g.depth_mm > 0 ? Math.PI * g.diameter_mm * g.depth_mm * g.count : 0), 0);
    const finishAreaMm2 = Math.max(0, Math.round((surfaceArea - holeWallMm2) * 100) / 100);
    const cutter = input.millingFinishing ?? null;
    const surfaceRef = calculationRef('Surface to finish', [
      inputStep('Part surface area', 'mm^2', surfaceArea, 'CAD: the part\'s surface area'),
      inputStep('Hole walls', 'mm^2', Math.round(holeWallMm2 * 100) / 100, 'CAD: pi x diameter x depth of every hole with a depth, drilled or bored on its own line'),
      resultStep('Floor Area', 'mm^2', finishAreaMm2, 'Part surface area - Hole walls'),
    ]);
    const finish = materialRemovalMm3 > 0 && finishAreaMm2 > 0 ? runMachiningCalculator(input.machiningCalculators, 'Fine Finish Milling', {
      'Floor Area': { value: finishAreaMm2, source: "CAD: the part's surface area less the walls of its holes", ref: surfaceRef },
      'Wall Area': { value: 0, source: 'The walls are in the surface area: the whole surface is finished as one', ref: surfaceRef },
      'Faces': { value: 1, source: 'The part has no feature data: its surface is finished as one', ref: surfaceRef },
      ...(cutter ? { 'Tool Diameter': finishingTableSeed(matClass, cutter.toolDiameterMm, 'ToolDiameterMm'), ...cutterRunSeeds(cutter, matClass, machinabilityFactor) } : {}),
      ...machine,
    }) : null;
    const finishMissing = finish && finish.sec == null ? finish.missing : [];
    if (finishMissing.length > 0) warnings.push(`Fine Finish Milling not priced — missing real input: ${finishMissing.join('; ')}.`);
    const finishMin = (finish?.sec ?? 0) / 60;

    const drilling = drillHoleGroups(holeGroups, holeCount, materialGrade, input.workbook, input.machiningCalculators, machine);
    const drillingMin = drilling.min;
    if (drilling.missing.length > 0) warnings.push(`Drilling not priced for: ${drilling.missing.join('; ')}.`);
    // A hole the drills do not reach: drilled at the largest of them (above), then bored to size on the mill.
    const bores = drilling.oversize.length > 0 && drilling.largestDrillMm != null
      ? boreHoleGroups('Boring', drilling.oversize, drilling.largestDrillMm, matClass, input.workbook, input.machiningCalculators, machine)
      : null;
    const boringMin = (bores?.run.sec ?? 0) / 60;
    const boringMissing = bores ? bores.run.missing : [];
    if (boringMissing.length > 0) warnings.push(`Boring not priced for: ${boringMissing.join('; ')}.`);

    // The holes are drilled on the Drilling line (as with feature data); the milling line faces, mills in bulk and bores.
    cncMillingMin = facingMin + roughingMin + finishMin + boringMin;
    unpricedWithoutFeatures.push(...facingMissing, ...bulkMissing, ...finishMissing, ...boringMissing);
    fallbackSteps = [
      ...(faced ? prefixTrace('Facing ·', faced.trace) : []),
      ...(materialRemovalMm3 > 0 ? prefixTrace('Bulk Milling ·', bulk.trace) : []),
      ...(finish ? prefixTrace('Fine Finish Milling ·', finish.trace) : []),
      ...(bores ? prefixTrace('Boring ·', bores.run.trace) : []),
      traceCalc(`${realProcessName(machineClass)} cycle time`, cncMillingMin * 60, 's', 'Facing + Bulk Milling + Fine Finish Milling + Boring'),
    ];
    fallbackJobs = [
      ...(faced?.toolJobs ?? []),
      ...(materialRemovalMm3 > 0 ? toolJobsOf(input.machiningCalculators, 'Bulk Milling', bulk) : []),
      ...(finish && finish.sec != null ? toolJobsOf(input.machiningCalculators, 'Fine Finish Milling', finish) : []),
      ...(bores?.toolJobs ?? []),
    ];
    drillingLineMin = drillingMin;
    drillingSteps = [
      ...prefixTrace('Drilling ·', drilling.trace),
      traceCalc('Drilling cycle time', drillingMin * 60, 's', 'Each hole group drilled by the Drilling calculator'),
    ];
    drillingLacks = [...drilling.missing];
    drillingJobs = drilling.toolJobs;
    drillingRows = drilling.rows;
  }
  // ── CAM: the part's NC programs time the milling and the drilling (user decisions 2026-12-07 "CAM sets cost" and 2026-12-08 "every
  // capable mill": each mill able to make the part takes the programs' time, only its rate differs). The calculators' minutes stay
  // on the line beside it, for comparison. Drilling the programs do not do (no drilling operation) keeps the calculators' time.
  const cam = input.cam && (input.cam.millMin > 0 || input.cam.drillMin > 0) ? input.cam : null;
  const calcMillMin = cncMillingMin;
  const calcDrillMin = drillingLineMin;
  // CAM only, and no programs: nothing the calculators worked out is the time. Each cutting line with work to do is a gap that says so.
  const noCam = input.camOnly === true && cam == null;
  if (noCam) {
    if (cncMillingMin > 0 || unpricedWithoutFeatures.length > 0 || (millRun?.missing.length ?? 0) > 0) unpricedWithoutFeatures.splice(0, unpricedWithoutFeatures.length, NO_CAM_PROGRAM);
    cncMillingMin = 0;
    if (drillingLineMin > 0 || drillingLacks.length > 0) drillingLacks = [NO_CAM_PROGRAM];
    drillingLineMin = 0;
  }
  const camDrills = cam != null && cam.drillMin > 0;
  if (cam) {
    cncMillingMin = cam.millMin;
    if (camDrills) {
      drillingLineMin = cam.drillMin;
      drillingLacks = [];
    }
    if (cam.unreachedPct > 0) {
      warnings.push(`CAM: the generated programs do not reach ${cam.unreachedPct.toFixed(1)}% of the material to remove; that share is not in the machining time.`);
    }
    for (const note of cam.notes) warnings.push(`CAM: ${note}`);
    if (cam.skipped.length > 0) warnings.push(`CAM: ${cam.skipped.join(', ')} not read completely, so not used for the machining time.`);
  }
  // An operation the sequencer could not price leaves the line short of its time: the line is a named gap, so the
  // route is not fully costed and cannot be applied at a total that silently leaves the operation out. A line the CAM program times
  // lacks nothing of the calculators'.
  const unpricedOperations = cam ? [] : [...new Set((input.featureOps ?? [])
    .filter((o) => o.missing && !MILLING_DOUBLE_BILLED_ELSEWHERE.has(o.name) && !MILLING_DRILLING_OPERATIONS.has(o.name))
    .map((o) => o.missing!))];
  // Each operation this machine could not time, named once (its time is 0, never an estimate).
  for (const o of input.featureOps ?? []) {
    const camTimed = cam != null && (MILLING_DRILLING_OPERATIONS.has(o.name) ? camDrills : !MILLING_DOUBLE_BILLED_ELSEWHERE.has(o.name));
    if (o.missing && !camTimed) warnings.push(`${o.name} not priced — missing real input: ${o.missing}.`);
  }
  // What a line with no time at all lacks: the station's calculator or an operation's input; without feature data, the stock or the
  // cutting data. A mill with nothing to mill (stock that holds no more than the part, no holes) lacks nothing.
  const millLacks = cncMillingMin > 0 ? [] : noCam ? [...unpricedWithoutFeatures] : [...(millRun?.missing ?? []), ...unpricedOperations, ...unpricedWithoutFeatures];
  // The line is on the route when it has a time or names what it lacks: an unpriced mill line stays as a named gap,
  // never dropped, and carries the setup; a mill with nothing to mill has no milling line, and its setup goes to the
  // next of its lines that has a cycle time (it was charged on a line of 0 s, which read as a cycle time not resolved).
  // Named after the real, class-specific process (realProcessName — "3 Axis
  // Mill"/"4 Axis Mill"/"5 Axis Mill", per memory/machining/processes.csv),
  // not run through resolveOperationName -- it deliberately sums roughing +
  // all hole operations into one number (real per-operation Face/Rough/
  // Finish Milling split needs the power-limited MRR model, staged
  // variables.json + tblEngagementLengthPower, not yet built — a disclosed,
  // known-generic gap, not a fabricated name).
  // What the programs leave uncut that a cutter still fits is this machine's work too: its estimated time is in this line, each
  // estimate a step of its own after the programs' (one line for the mill, not a second one of estimates beside it).
  const leftToMill = estimatedMilling(cam);
  // Where the mill's own lines start in the route: its Part Setup goes there, before everything cut in that setup (below).
  const machiningStartsAt = processLines.length;
  const millLineMin = cncMillingMin + estimatedMinutes(leftToMill);
  if (millLineMin > 0 || millLacks.length > 0) {
    const setup = millSetup.take(cncMillingMin, true);
    const millLine = makeLine(
      realProcessName(machineClass), setup?.cost ?? 0, (millLineMin / 60) * mhrRate.rate, millLineMin, mhrRate,
      input.processIdentityByMachineClass, setup?.disclosure,
    );
    if (millRun?.missing.length && !noCam) warnings.push(`${millLine.process} not priced — missing real input: ${millRun.missing.join('; ')}.`);
    // The line's own steps (the operation groups), then each sequenced operation's calculator steps under its name.
    const operationSteps = sequencedSteps((input.featureOps ?? []).filter((o) => !MILLING_DRILLING_OPERATIONS.has(o.name)));
    // The tools of the operations the mill line times, on the mill line.
    // No CAM program: no tool is worn by a time the calculators worked out either.
    const millJobs = noCam ? [] : millRun
      ? (input.featureOps ?? []).filter((o) => !MILLING_DOUBLE_BILLED_ELSEWHERE.has(o.name) && !MILLING_DRILLING_OPERATIONS.has(o.name))
        .flatMap((o) => o.toolJobs ?? [])
      : fallbackJobs;
    // The programs state the catalog operation of each of their operations: each is a line of its own (catalogCamLines), the
    // machine's setup on the first of them. Programs that state none keep the one line named after the machine.
    const millGroups = cam ? catalogGroupsOf(cam, 'mill') : null;
    if (cam) {
      if (millGroups) {
        const inOperations = millGroups.reduce((s, g) => s + g.operations.reduce((t, o) => t + o.timeSec, 0), 0) / 60;
        processLines.push(...catalogCamLines({
          cam, groups: millGroups, outsideMin: cncMillingMin - inOperations, estimates: leftToMill, rate: mhrRate, machineClass, input, warnings,
          jobs: millJobs, jobsScale: camWearScale(cncMillingMin, calcMillMin),
          // The setup taken above for the machine's first line is the first catalog line's.
          take: (() => { let given = false; return () => { if (given) return null; given = true; return setup; }; })(),
        }));
      } else {
        const steps = leftToMill.length === 0 ? camSteps(cam, 'mill', cncMillingMin, millLine.process) : [
          ...camSteps(cam, 'mill', cncMillingMin, `${millLine.process}, CAM programs`),
          ...estimateSteps(leftToMill),
          traceCalc(`${millLine.process} cycle time`, millLineMin * 60, 's', 'The CAM programs\' time and the estimates of what they leave uncut, added'),
        ];
        const camLine = withFeatureGroups({ ...withTrace(millLine, steps), camTime: camTimeOfLine(cam, 'mill', calcMillMin) }, estimateFeatures(leftToMill));
        processLines.push(withToolCost(camLine, millJobs, input.workbook, mhrRate, warnings, camWearScale(cncMillingMin, calcMillMin)));
      }
      // What the generated programs leave uncut: a line of its own at no cost, named as not costed, so the part's total says it is
      // incomplete instead of reading as whole (user decision 2026-12-10).
      if (cam.notGenerated.length > 0) {
        processLines.push(withTrace(makeLine('Not cut by the CAM programs', 0, 0, 0, mhrRate, input.processIdentityByMachineClass), [],
          [`${CAM_NOT_GENERATED} ${cam.notGenerated.join('; ')}`]));
      }
      processLines.push(...camEstimateLines(cam, mhrRate, input.wireEdmRate, input.processIdentityByMachineClass));
    } else {
      const millLineCosted = noCam ? withTrace(millLine, [], millLacks)
        : millRun ? withRun(millLine, millRun, operationSteps, unpricedOperations) : withTrace(millLine, fallbackSteps, millLacks);
      processLines.push(withToolCost(millLineCosted, millJobs, input.workbook, mhrRate, warnings));
    }
  }
  // ── Drilling (on the mill, a line of its own: its time is out of the milling line above, not added to it) ──
  if (drillingLineMin > 0 || drillingLacks.length > 0) {
    // On this machine: Machining > the mill > Drilling, as Tapping on the mill is. It shares the machine's setup: it carries it only
    // when the milling line has no time of its own.
    const drillRate = { ...mhrRate, hostMachineClass: mhrRate.hostMachineClass ?? mhrRate.machineClass };
    const setup = millSetup.take(drillingLineMin);
    const drillLine = makeLine(
      resolveOperationName(machineClass, 'Drilling', input.realOperationCategories, warnings),
      setup?.cost ?? 0, (drillingLineMin / 60) * mhrRate.rate, drillingLineMin, drillRate, input.processIdentityByMachineClass, setup?.disclosure,
    );
    if (drillingLacks.length > 0) warnings.push(`${drillLine.process} not priced — missing real input: ${drillingLacks.join('; ')}.`);
    const drillGroups = cam && camDrills ? catalogGroupsOf(cam, 'drill') : null;
    if (cam && drillGroups) {
      // Spotting, drilling and peck drilling are three operations of the catalog: a line each, with the holes each makes.
      processLines.push(...catalogCamLines({
        cam, groups: drillGroups, outsideMin: 0, estimates: [], rate: mhrRate, machineClass, input, warnings,
        jobs: drillingJobs, jobsScale: camWearScale(drillingLineMin, calcDrillMin),
        take: (() => { let given = false; return () => { if (given) return null; given = true; return setup; }; })(),
      }));
    } else if (cam && camDrills) {
      const camLine = { ...withTrace(drillLine, camSteps(cam, 'drill', drillingLineMin, drillLine.process)), camTime: camTimeOfLine(cam, 'drill', calcDrillMin) };
      // The holes it drills are the line's rows whoever times it: which features a line makes is the part's, not the timing's.
      processLines.push(withFeatureGroups(withToolCost(camLine, drillingJobs, input.workbook, mhrRate, warnings, camWearScale(drillingLineMin, calcDrillMin)), drillingRows));
    } else {
      const drillCosted = noCam ? withTrace(drillLine, [], drillingLacks)
        : drillingRun ? withRun(drillLine, drillingRun, drillingSteps, drillingLacks) : withTrace(drillLine, drillingSteps, drillingLacks);
      processLines.push(withFeatureGroups(withToolCost(drillCosted, noCam ? [] : drillingJobs, input.workbook, mhrRate, warnings), noCam ? [] : drillingRows));
    }
  }
  if (cncMillingMin <= 0 && drillingLineMin <= 0 && !noCam) {
    warnings.push('Volume data unavailable — milling time estimated at 0');
  }

  // ── Part Setup (load, unload, reorient: on the machine, in its setup) ─────
  // The machine's first line (the owner's word, 2026-12-16): the part is loaded and clamped before anything is cut on it. It is
  // worked out here, after the milling and drilling lines whose setup it shares, and placed before them.
  const partSetupLine = computePartSetupLine(input, mhrRate, billetWeightKg, warnings, millSetup.take, clamp);
  if (partSetupLine) processLines.splice(machiningStartsAt, 0, partSetupLine);

  // ── Tapping ───────────────────────────────────────────────────────────────
  const threadCount = threads.reduce((s, t) => s + t.count, 0);
  // Tapped on the route's machine, or a tapping machine of its own: its spindle limit (the host's when the tapping rate has none).
  const tapping = tapThreadGroups(threads, matClass, input.workbook, input.machiningCalculators,
    spindleLimitSeed(tappingRate.maxSpindleRpm != null ? tappingRate : mhrRate, input.location));
  // The CAM program's tapping time when it taps the threads (from the drawing); otherwise the Tapping calculator's.
  const camTaps = cam != null && cam.tapMin > 0;
  // CAM only: threads the programs do not tap are not timed by the Tapping calculator; the line is a gap.
  const tapsWithoutCam = input.camOnly === true && !camTaps && (tapping.min > 0 || tapping.missing.length > 0);
  const tappingMin = cam != null && camTaps ? cam.tapMin : tapsWithoutCam ? 0 : tapping.min;
  if (tapping.missing.length > 0 && !camTaps && !tapsWithoutCam) warnings.push(`Tapping not priced for: ${tapping.missing.join('; ')}.`);
  if (tappingMin > 0 || tapsWithoutCam || (tapping.missing.length > 0 && !camTaps)) {
    // Tapping on the machining centre (hostMachineClass) shares that machine's
    // setup: it carries it only when it is the machine's first line with a
    // cycle time. A dedicated tapping machine uses its own real setup_time_hr,
    // or none — never a coded constant.
    const hostSetup = tappingRate.hostMachineClass ? millSetup.take(tappingMin) : null;
    const tapSetupResolution = tappingRate.hostMachineClass
      ? null
      : resolveSetupMinutes({ process: 'Tapping', machineSetupTimeHr: tappingRate.setupTimeHr, machineName: tappingRate.machineName });
    if (tapSetupResolution?.warning) warnings.push(tapSetupResolution.warning);
    const tapSetupMin = tapSetupResolution?.setupMin ?? 0;
    const tapSetup = hostSetup ? hostSetup.cost : (tapSetupMin / 60) * tappingRate.rate / Math.max(batchSize, 1);
    const tapRun = (tappingMin / 60) * tappingRate.rate;
    const tapLine = makeLine(
      resolveOperationName(tappingRate.hostMachineClass ?? tappingRate.machineClass, 'Tapping', input.realOperationCategories, warnings),
      tapSetup, tapRun, tappingMin, tappingRate, input.processIdentityByMachineClass,
      hostSetup ? hostSetup.disclosure : tapSetupResolution ? { setupTimeMin: tapSetupMin, setupTimeSource: tapSetupResolution.source } : undefined,
    );
    if (cam != null && camTaps) {
      const camLine = { ...withTrace(tapLine, camSteps(cam, 'tap', tappingMin, tapLine.process)), camTime: camTimeOfLine(cam, 'tap', tapping.min) };
      processLines.push(withFeatureGroups(withToolCost(camLine, tapping.toolJobs, input.workbook, tapMachine(tappingRate, mhrRate), warnings, camWearScale(tappingMin, tapping.min)), tapping.groups));
    } else if (tapsWithoutCam) {
      processLines.push(withTrace(tapLine, [], [cam ? NO_CAM_TAPPING : NO_CAM_PROGRAM]));
    } else {
      processLines.push(withFeatureGroups(withToolCost(withRun(tapLine, tapping), tapping.toolJobs, input.workbook, tapMachine(tappingRate, mhrRate), warnings), tapping.groups));
    }
  }

  // ── Deburring ────────────────────────────────────────────────────────────
  const deburrLine = computeDeburringLine(input, deburrRate, matClass, warnings);
  if (deburrLine) processLines.push(deburrLine);

  // ── Jig Boring / Jig Grind (new — a real, tighter tier ABOVE Reaming;
  // see capability-rules.ts). Mutually exclusive
  // at the same real tolerance ceiling: a real heat-treat callout routes to
  // Jig Grind instead of Jig Boring (see isRealHeatTreatmentCallout) —────
  const rules = capabilityRulesOrWarn(input, warnings);
  const needsJigGrind = rules != null && tightestToleranceMm != null && tightestToleranceMm > 0 &&
    tightestToleranceMm <= rules.jigBorePositionToleranceMm && isRealHeatTreatmentCallout(input.heatTreatment);
  if (needsJigGrind) {
    const jigGrindLine = computeJigGrindLine(
      input.machiningCalculators, rules, holeGroups, input.internalGrindingParams, matClass, input.jigGrindRate, batchSize, warnings, input.processIdentityByMachineClass,
    );
    if (jigGrindLine) processLines.push(jigGrindLine);
  } else if (rules) {
    const jigBoreLine = computeJigBoreLine(
      input.machiningCalculators, tightestToleranceMm, rules, holeGroups, matClass, input.jigBoreTable, input.jigBoreRate,
      batchSize, warnings, input.processIdentityByMachineClass,
    );
    if (jigBoreLine) processLines.push(jigBoreLine);
  }

  // ── Internal Grinding (new — bore/ID grinding; see MachiningCostInput's own
  // doc comment) ───────────────────────────────────────────────────────────
  const internalGrindingLine = rules && computeInternalGrindingLine(
    input.machiningCalculators, input.tightestRaMicron, rules, holeGroups, input.internalGrindingParams, matClass, input.internalGrindingRate,
    batchSize, warnings, input.processIdentityByMachineClass,
  );
  if (internalGrindingLine) processLines.push(internalGrindingLine);
  const surfaceGrindingLine = rules && computeSurfaceGrindingLine(
    input.machiningCalculators, input.tightestRaMicron, rules, input.planarFaces, input.surfaceGrindingParams, matClass, input.surfaceGrindingRate,
    batchSize, warnings, input.processIdentityByMachineClass,
  );
  if (surfaceGrindingLine) processLines.push(surfaceGrindingLine);
  const rotaryBroachingLine = computeRotaryBroachingLine(input, machineClass, matClass, warnings, millSetup.take);
  if (rotaryBroachingLine) processLines.push(rotaryBroachingLine);

  // ── Reaming (see computeReamCycleSec's own doc comment for why this is
  // tolerance-triggered rather than a distinct CAD feature, and why it
  // applies to the smallest real hole group). Excludes the Jig Boring
  // tier above (tightestToleranceMm > rules.jigBorePositionToleranceMm) —
  // that tighter tolerance band now gets a real, dedicated jig borer
  // instead of reaming, not both. With the part's CAM programs the reaming
  // is theirs (cam/generate.py precision, camPrecisionOf: the same rule,
  // drilled undersize and reamed in G85): a line here would time it twice.
  if (
    !cam &&
    tightestToleranceMm != null && tightestToleranceMm > (rules?.jigBorePositionToleranceMm ?? 0) &&
    tightestToleranceMm <= TIGHT_TOLERANCE_REAM_THRESHOLD_MM &&
    holeGroups.length > 0
  ) {
    processLines.push(computeReamingLine(
      input.machiningCalculators, holeGroups, matClass, input.workbook, mhrRate, batchSize, warnings, input.processIdentityByMachineClass, millSetup.take, input.location,
    ));
  }
  // Nothing on the mill has a cycle time (nothing to mill, load, tap, broach or ream): no line carries its setup, so it is
  // not charged, and the quote says so.
  if (!millSetup.charged() && setupCostVal > 0) {
    warnings.push(`${realProcessName(machineClass)}: setup not charged — nothing on the machine has a cycle time for this part.`);
  }

  // ── Gun Drilling / Deep Bore Machine (new — see deep-hole-routing.ts) ────
  // With the part's CAM programs these holes are theirs (user decision 2026-12-09 "all cutting is CAM-timed"): drilled from a pilot at
  // their depth's cutting data, or milled; a hole the programs do not cut is on the "Not cut by the CAM programs" line. Their own lines
  // would time the same holes a second time.
  const gunDrillLine = cam ? null : computeDeepHoleLine(
    input.machiningCalculators, 'Gun Drilling', input.gunDrillCandidates,
    (d) => gunDrillingLookupSeeds({ matClass, gunDrillTable: input.gunDrillTable }, { 'Hole Diameter': d }),
    input.gunDrillRate, batchSize, warnings, input.processIdentityByMachineClass,
  );
  if (gunDrillLine) processLines.push(gunDrillLine);

  const deepBoreLine = cam ? null : computeDeepHoleLine(
    input.machiningCalculators, 'Deep Bore Machine', input.deepBoreCandidates,
    (d) => deepBoreLookupSeeds({ matClass, deepBoreMaterials: input.deepBoreMaterials }, { 'Hole Diameter': d }),
    input.deepBoreRate, batchSize, warnings, input.processIdentityByMachineClass,
  );
  if (deepBoreLine) processLines.push(deepBoreLine);

  // ── Keyway Broaching (new — real "keyway" occurrences pre-filtered out of
  // fgv2Features by splitKeywayOccurrences; see MachiningCostInput's own doc
  // comment) ────────────────────────────────────────────────────────────────
  const keywayLine = computeKeywayBroachingLine(
    input.machiningCalculators, input.keywayCandidates, input.keywayBroach, matClass, input.broachRate, batchSize, warnings, input.processIdentityByMachineClass,
  );
  if (keywayLine) processLines.push(keywayLine);

  // ── Wire EDM (new — real "slot" occurrences pre-filtered out of
  // fgv2Features by splitWireEdmOccurrences ONLY when a real heat-treat
  // callout is present; see MachiningCostInput's own doc comment) ───────────────
  const wireEdmLine = computeWireEdmLine(
    input.machiningCalculators, input.wireEdmCandidates, input.wireEdmParams, matClass, input.wireEdmRate, batchSize, warnings, input.processIdentityByMachineClass,
    input.tightestRaMicron,
  );
  if (wireEdmLine) processLines.push(wireEdmLine);

  // ── Surface Treatment (anodize / plating — drawing callout) ──────────────
  const surfaceLine = computeSurfaceTreatmentLine(surfaceTreatment, surfaceArea, batchSize, location, warnings, input.surfaceTreatmentDbRate);
  if (surfaceLine) processLines.push(surfaceLine);

  // ── Inspection (batch-sampled; CMM amortization rides on the MHR rate) ───
  processLines.push(computeInspectionLine(
    input.inspectedFeatures ?? [], inspectionRate, batchSize,
    input.machiningCalculators, warnings, input.processIdentityByMachineClass, input.workbook, matClass,
  ));

  warnings.push(...missingOperatorLabourWarnings(processLines));
  // The sum of the unrounded lines (see r2). The minutes keep two decimals, the cost summary's time contract (applyPersistedRouteToSummary).
  const totalProcessCost = processLines.reduce((s, l) => s + l.totalCost, 0);
  const totalCost = materialCost + totalProcessCost;
  const totalMin = r2(processLines.reduce((s, l) => s + l.cycleTimeMin, 0));

  // Clamp to [0, 100]: >100% is physically impossible (billet smaller than part —
  // bad CAD data, warned above); a wrong 108% silently understates material.
  const utilizationPct = r2(
    billetWeightKg > 0 ? Math.min(100, Math.max(0, (finishedWeightKg / billetWeightKg) * 100)) : 0,
  );
  const chipScrapPct = r2(100 - utilizationPct);
  if (chipScrapPct > 65) {
    warnings.push(
      `Chip loss ${chipScrapPct.toFixed(0)}% — over 65% of the billet is machined away. ` +
      'Verify bounding box orientation and part weight; a near-net blank (extrusion/casting) may fit better.',
    );
  }

  const sustainability = computeSustainability(
    materialGrade, materialCostPerKg, finishedWeightKg, stockWeightKg, batchSize, processLines,
  );

  return {
    materialCost,
    materialGrade: materialGrade ?? 'Unknown',
    grossWeightKg: stockWeightKg,
    materialCostPerKg,
    materialSource,
    processLines,
    totalProcessCost,
    totalCost,
    cycleTimes: {
      laserMin:      r2(cncMillingMin),
      pressBrakeMin: r2(setupMin),
      tappingMin:    r2(tappingMin),
      deburrMin:     r2(deburrLine?.cycleTimeMin ?? 0),
      totalMin,
    },
    batchSize,
    family,
    warnings,
    ratesSource: RATES_SOURCE_LABEL,
    sustainability,
    setupCount,
    ...(planned ? { setupPlan: setupPlanOf(planned, mhrRate) } : {}),
    ...held,
    materialRemoval: {
      billetWeightKg,
      finishedWeightKg: r3(finishedWeightKg),
      utilizationPct,
      chipScrapPct,
    },
  };
}

// ── Turned cost summary ──────────────────────────────────────────────────

export function computeTurningCostSummary(input: MachiningCostInput, machineClass: MachineClassId): CostSummaryDto {
  const summary = turningCostSummary(input, machineClass);
  return input.fromDrawing ? measuredFromDrawing(summary) : summary;
}

function turningCostSummary(
  input: MachiningCostInput,
  machineClass: MachineClassId,
): CostSummaryDto {
  const {
    volume, maxLength, maxWidth, maxHeight, holeCount, holeGroups,
    materialGrade, materialCostPerKg, materialDensityKgM3, materialSource,
    threads, tightestToleranceMm, gdtFeatureCount, batchSize, family,
    finishedWeightKg, mhrRate, tappingRate, deburrRate,
    inspectionRate, surfaceTreatment,
  } = input;

  // Drilled hole count from grouped diameter data is accurate; raw holeCount includes
  // all cylindrical faces (OD steps, grooves, etc.) which inflates boring + inspection time.
  const drilledHoleCount = holeGroups.length > 0
    ? holeGroups.reduce((s, g) => s + g.count, 0)
    : holeCount;

  const warnings: string[] = [];
  const processLines: ProcessLineCost[] = [];
  const matClass = detectMaterialClass(materialGrade);

  // Detect stale sheet-metal material grade on a CNC part (auto-fill set it before
  // classification was corrected). Warn so the user knows to re-run auto-fill or
  // manually set the material — cost will be wrong until this is resolved.
  if (materialGrade && /sheet|plate/i.test(materialGrade)) {
    warnings.push(
      `Material "${materialGrade}" looks like a sheet/plate product form — this part is machined. ` +
      'Re-run Auto-Fill or set the material grade to a bar/billet grade for accurate cost.',
    );
  }

  const location = input.location ?? '__default__';

  // ── Bar stock ────────────────────────────────────────────────────────────
  // The piece the lathe starts from is the stock chosen for the part (input.blankResult). With none, nothing is estimated in its place:
  // the material is not costed, turning and parting name the missing bar, and the quote says so.
  const barVolMm3 = input.blankResult?.billetVolMm3 ?? 0;
  const barWeightKg = r3((barVolMm3 / 1e9) * materialDensityKgM3);
  // The stock bought per part: the piece itself, or its share of the whole bar when the stock model states one.
  const stockWeightKg = input.blankResult?.purchasedVolMm3 != null ? r3((input.blankResult.purchasedVolMm3 / 1e9) * materialDensityKgM3) : barWeightKg;
  // Stock weight x cost/kg — no markup (see the milling billet above).
  const materialCost = stockWeightKg * materialCostPerKg;

  if (!materialGrade) warnings.push('Material grade not set — default mild steel rates applied');
  if (!input.blankResult) warnings.push(NO_STOCK_WARNING);
  if (volume > 0 && barVolMm3 > 0 && volume > barVolMm3) {
    warnings.push(
      'CAD part volume exceeds the bar-stock volume — geometry or unit data is inconsistent; material cost and chip loss are unreliable until the model is re-analysed.',
    );
  }

  // ── Setup (amortised, includes fixture amortization) ────────────────────
  // Folded into the first real line (OD Turning) instead of its own row —
  // same rationale as the milling path, see its own doc comment above.
  // Real per-machine mhr_records.setup_time_hr, else not costed — see
  // resolveSetupMinutes().
  const setupCount = SETUP_COUNT[machineClass];
  // The workholder of each setup, chosen first: the batch's setup is the larger of the machine's own and the first holder's install,
  // and a second chucking is timed with the holder chosen for it.
  const held = workholdingOf(input, machineClass, mhrRate, setupCount, input.turnedGeometry
    ? { diameterMm: input.turnedGeometry.diameterMm, lengthMm: input.turnedGeometry.lengthMm, throughBoreMm: input.turnedGeometry.throughBoreMm ?? null } : null);
  const setupResolution = setupWithWorkholder(resolveSetupMinutes({
    process: realProcessName(machineClass),
    machineSetupTimeHr: mhrRate.setupTimeHr,
    machineName: mhrRate.machineName,
  }), held.machiningWorkholding);
  if (setupResolution.warning) warnings.push(setupResolution.warning);
  const setupMin = setupResolution.setupMin / Math.max(batchSize, 1);
  const setupCostVal = (setupMin / 60) * mhrRate.rate;
  const setupDisclosure = { setupTimeMin: setupResolution.setupMin, setupTimeSource: setupResolution.source };
  const setupTrace = setupTraceSteps(setupResolution, mhrRate, batchSize, input.location);

  // ── OD Turning ───────────────────────────────────────────────────────────
  // Real per-pass physics only (the Rough Turning and Finish Turning
  // calculators), run once per turned diameter: each Ring the CAD analysis
  // recognised (input.turnedGeometry.rings) is turned from the bar on its own
  // diameter and length, so a step below the part's largest diameter is
  // roughed for its own radial stock. Both calculators time a cut as the
  // Machining calculator workbook's Turning sheet does: spindle speed from the
  // diameter the cut starts at, the turned length plus the approach per pass.
  // The bar diameter is the real stock size chosen for the part; depth of cut
  // / speed / feed come from tblGeneralTurning. With no real turning data
  // there is no estimate: the line reports the gap.
  const materialRemovalMm3 = Math.max(0, barVolMm3 - volume);
  const turned = input.turnedGeometry;
  const partDiameterMm = turned?.diameterMm ?? Math.max(maxWidth, maxHeight);
  const partLengthMm = turned?.lengthMm ?? maxLength;
  const partDiameterSource = turned?.diameterSource ?? 'CAD: bounding-box cross-section';
  const partLengthSource = turned?.lengthSource ?? 'CAD: bounding-box length';
  // The diameter the lathe turns down from: the circle round the chosen bar's corners. A plate or a billet has none, and a part with no
  // stock has no bar at all: turning and parting report that gap rather than inventing a diameter.
  // A near-net blank is not a bar: each diameter is turned down from the blank's own surface over it (turningStock), and the largest of
  // those is the diameter the ends are faced across. It needs the part's turned diameters recognised, to know the stock over each.
  const turningStock = input.blankResult?.turningStock ?? null;
  const turnedRingsOfPart = turned?.rings ?? [];
  const turnedPart = { diameterMm: partDiameterMm, lengthMm: partLengthMm, diameterSource: partDiameterSource, lengthSource: partLengthSource, rings: turned?.rings };
  const blankDiameterMm = turningStock && turnedRingsOfPart.length > 0
    ? Math.max(...turnedRingsOfPart.map((ring) => ring.diameterMm + 2 * (turningStock.radialStockMm[ring.id] ?? 0)))
    : 0;
  const barDiameterMm = turningStock ? blankDiameterMm : input.blankResult?.barDiameterMm ?? 0;
  // What chose the stock (sizeSource), for the source text of a calculation that reads its size.
  const barDiameterSource = `${input.blankResult?.sizeSource ?? 'The stock chosen for the part'}: ${input.blankResult?.sizeLabel ?? 'none'}`;
  const barMissing = barDiameterMm > 0 ? null
    : turningStock
      ? `the part's turned diameters (none is recognised in its analysis, so the stock ${input.blankResult?.sizeLabel ?? 'the blank'} leaves over them is not known)`
      : input.blankResult
        ? `bar stock for this part (the stock chosen is ${input.blankResult.sizeLabel}, which a lathe does not turn from)`
        : 'bar stock for this part (no stock is chosen)';
  // What the bar leaves to turn: every Ring smaller than the bar, or the one
  // fallback cylinder of a part analysed without Rings. A Ring at the bar's
  // own diameter is left as supplied (turned-diameters.ts). What a near-net blank
  // leaves: every Ring it carries stock over.
  const cylinders = barMissing ? [] : turningStock ? cylindersToTurnFromBlank(turnedPart, turningStock) : cylindersToTurn(turnedPart, barDiameterMm);

  const roughExtraTrace: CalculationTraceStep[] = [];
  const turningMissing: string[] = [];
  if (barMissing) turningMissing.push(barMissing);
  // A diameter whose stock the blank's model did not give is not guessed: it is named, and turning is not priced until it is read.
  if (turningStock && !barMissing) {
    const notRead = turnedRingsOfPart.filter((ring) => turningStock.notReadRingIds.includes(ring.id));
    if (notRead.length > 0) turningMissing.push(`the stock the blank leaves over ${notRead.map(ringLabel).join(', ')} (not read from the blank's model)`);
  }
  // Each turning calculator in the workbook's form: its speed and feed from the workbook's Turning cutting conditions (the band holding
  // its depth of cut), its spindle capped at this machine's. A material the workbook has no row for is the run's named gap.
  const lathe = { ...spindleLimitSeed(mhrRate, input.location) };
  // How the stock model arrived at the bar (stockSizeRefs); a bar given without it (a multi-spindle's own) opens the stock it is.
  const stockRef = (field: string, value: number): SourceRef => calculationRef(`${field}: the stock chosen for the part`, [
    inputStep('Stock', null, input.blankResult?.sizeLabel ?? 'none', input.blankResult?.sizeSource ?? 'The stock chosen for the part'),
    resultStep(field, 'mm', value, field === 'Bar Diameter' ? 'The bar\'s diameter (the circle round its corners)' : 'The stock left on each end of the piece'),
  ]);
  // The largest diameter of a near-net blank, as the calculation the eye opens: its turned diameters with the stock over each.
  const blankDiameterRef = (): SourceRef => calculationRef('Blank diameter: the largest the blank carries over the part\'s turned diameters', [
    ...turnedRingsOfPart.flatMap((ring) => {
      const stock = turningStock?.radialStockMm[ring.id] ?? 0;
      return [inputStep(`${ringLabel(ring)}: stock on the radius`, 'mm', stock, turningStock?.source ?? '', ring.faceIds.length > 0 ? { kind: 'faces', label: ringLabel(ring), faceIds: [...ring.faceIds] } : undefined)];
    }),
    resultStep('Blank Diameter', 'mm', barDiameterMm, 'The largest of: turned diameter + 2 x the stock on its radius'),
  ]);
  const bar: Record<string, CalcSeed> = {
    'Bar Diameter': turningStock
      ? { value: barDiameterMm, source: `${turningStock.source}: the blank's largest diameter over the part's turned diameters`, ref: blankDiameterRef() }
      : { value: barDiameterMm, source: barDiameterSource, ref: input.blankResult?.barDiameterRef ?? stockRef('Bar Diameter', barDiameterMm) },
  };
  // The diameter a cylinder is turned down from: the bar's, or for a near-net blank the blank's own surface over that cylinder.
  const turnedFrom = (cylinder: TurnedCylinder): Record<string, CalcSeed> => {
    const from = cylinder.fromBlank;
    if (!from || !turningStock) return bar;
    const faces: SourceRef | undefined = cylinder.ring && cylinder.ring.faceIds.length > 0 ? { kind: 'faces', label: cylinder.label, faceIds: [...cylinder.ring.faceIds] } : undefined;
    return {
      'Bar Diameter': {
        value: from.diameterMm,
        source: `${turningStock.source}: the blank's surface over ${cylinder.label}, ${r3(from.radialStockMm)} mm of stock on the radius`,
        ref: calculationRef(`Diameter ${cylinder.label} is turned down from`, [
          inputStep('Turned Diameter', 'mm', cylinder.diameterMm, cylinder.diameterSource, faces),
          inputStep('Stock on the radius', 'mm', from.radialStockMm, `${turningStock.source}: the greatest stock in front of this diameter's faces`, faces),
          resultStep('Diameter turned down from', 'mm', from.diameterMm, 'Turned Diameter + 2 x Stock on the radius'),
        ]),
      },
    };
  };
  const workbookRun = (operation: string, seeds: Record<string, CalcSeed>) => {
    const all = { ...seeds, ...lathe, ...approachSeed(input.machiningCalculators, operation) };
    const lookups = workbookSeeds(input.workbook, operation, machineClass, matClass, all);
    const run = runMachiningCalculator(input.machiningCalculators, operation, { ...all, ...lookups.seeds });
    return lookups.missing.length > 0 ? { ...run, sec: null, missing: [...new Set([...lookups.missing, ...run.missing])] } : run;
  };
  const turnedRuns = cylinders.map((cylinder) => {
    const geometry = turnedCylinderSeeds(cylinder);
    return {
      cylinder,
      rough: workbookRun('Rough Turning', { ...geometry, ...turnedFrom(cylinder) }),
      finish: workbookRun('Finish Turning', { ...geometry, ...turnedFrom(cylinder) }),
    };
  });
  const rough = turningWork('Rough Turning', turnedRuns.map((r) => ({ cylinder: r.cylinder, run: r.rough })));
  const finish = turningWork('Finish Turning', turnedRuns.map((r) => ({ cylinder: r.cylinder, run: r.finish })));
  let roughTurningMin = (rough.run.sec ?? 0) / 60;
  const finishTurningMin = (finish.run.sec ?? 0) / 60;
  // The stations a multi-spindle shares the rough turning over (1 = not split).
  let roughStations = 1;

  // ── Multi-spindle station split (Simultaneous Turning only) ───────────────
  // Real, gated on the resolved machine's own real capability
  // (mhrRate.numberSpindles, migration 788) — never a machineClass string
  // check. When the real op-splitting table (migration 785) says this
  // feature/operation combination splits across N stations at this real
  // spindle count, AND the real removed-volume ratio crosses the real
  // threshold, roughTurningMin is divided by N: the work is spread across N
  // concurrent index positions, so the marginal per-part time contribution
  // for THIS operation shrinks by roughly that factor (this is the
  // real-data-driven approximation the source table supports — it does not
  // simulate full station-to-station scheduling/bottlenecking).
  //
  // Approximation, disclosed: the real table's threshold is defined against
  // a Ring FEATURE's own removed volume specifically, but turned-part
  // feature extraction in this function does not separately break out a
  // Ring feature's volume — materialRemovalMm3/barVolMm3 (the part's TOTAL
  // turning removal ratio) is used as the closest real, already-computed
  // proxy. Same "disclosed reuse of an adjacent real signal" precedent as
  // Parting reusing finish_turning physics above.
  if (input.roughTurningOpSplit?.dataFound && roughTurningMin > 0 && barVolMm3 > 0) {
    const removalRatio = materialRemovalMm3 / barVolMm3;
    if (input.roughTurningOpSplit.thresholdRatio != null && removalRatio >= input.roughTurningOpSplit.thresholdRatio) {
      const n = input.roughTurningOpSplit.numberOfOperations;
      if (n > 1) {
        roughStations = n;
        roughTurningMin = roughTurningMin / n;
        roughExtraTrace.push(
          traceInput('Stations sharing the rough turning', n, null,
            `tblMultiSpindleOpSplitting: ${mhrRate.numberSpindles} spindles, removal ratio ${(removalRatio * 100).toFixed(0)}% ≥ threshold`, true),
          traceCalc('Rough turning per part', roughTurningMin * 60, 's', 'Cycle Time / Stations sharing the rough turning'),
        );
        warnings.push(
          `Rough Turning split across ${n} stations (real removed-volume ratio ${(removalRatio * 100).toFixed(0)}% ≥ real threshold ${(input.roughTurningOpSplit.thresholdRatio * 100).toFixed(0)}%, per this machine's real ${mhrRate.numberSpindles}-spindle op-splitting data) — per-part time divided accordingly, not a full station-scheduling simulation.`,
        );
      }
    }
  }
  // Real per-part index-cycle overhead (drum index + transfer + stock feed +
  // speed sync, migration 788) — only present for a real Simultaneous
  // Turning machine (mhrRate.numberSpindles set); every other class leaves
  // these null and this line is skipped entirely, not zeroed.
  if (mhrRate.numberSpindles != null) {
    // Read from the selected machine's HR Rates record: the ref opens that record among its class's machines, at the column read.
    const machineId = machineRecordId(mhrRate);
    const machineSeed = (value: number | null | undefined, field: string): CalcSeed | undefined =>
      value != null ? {
        value, source: `Machine: ${mhrRate.machineName ?? 'selected machine'} ${field} (mhr_records)`,
        ...(machineId ? {
          ref: { kind: 'machine' as const, machineId, machineName: mhrRate.machineName ?? '', machineClass: mhrRate.machineClass, location: input.location ?? null, column: field },
        } : {}),
      } : undefined;
    const indexSeeds = Object.fromEntries(Object.entries({
      'Drum Index Time': machineSeed(mhrRate.drumIndexTimeS, 'drum_index_time_s'),
      'Transfer Time': machineSeed(mhrRate.transferTimeS, 'transfer_time_s'),
      'Stock Feed Time': machineSeed(mhrRate.stockFeedTimeS, 'stock_feed_time_s'),
      'Speed Synchronization Time': machineSeed(mhrRate.speedSynchronizationTimeS, 'speed_synchronization_time_s'),
    }).filter(([, v]) => v !== undefined)) as Record<string, CalcSeed>;
    if (Object.keys(indexSeeds).length > 0) {
      const run = runMachiningCalculator(input.machiningCalculators, 'Index Transfer', indexSeeds);
      const indexCycleMin = (run.sec ?? 0) / 60;
      processLines.push(withRun(makeLine(
        resolveOperationName(machineClass, 'Index Transfer', input.realOperationCategories, warnings),
        0, (indexCycleMin / 60) * mhrRate.rate, indexCycleMin, mhrRate, input.processIdentityByMachineClass,
      ), run));
    }
  }
  // The lathe's setup is charged once, on the first of its operations that
  // has a cycle time: rough turning, else finish turning, else drilling,
  // milling or parting (a bar that needs no roughing is still set up). A
  // turning line is emitted only when it has a time or names what it lacks:
  // no roughing to do is not missing data. Turning that cannot be priced
  // keeps its Rough Turning gap line, which carries the setup.
  const latheSetup = machineSetupOnce({ cost: setupCostVal, disclosure: setupDisclosure });
  // The part's lathe programs time the lines they make (user decision 2026-12-09); the calculators stay beside each, for comparison.
  const latheCam = input.latheCam ?? null;
  if (latheCam) {
    for (const note of latheCam.notes) warnings.push(`CAM: ${note}`);
    if (latheCam.skipped.length > 0) warnings.push(`CAM: ${latheCam.skipped.join(', ')} not read completely, so not used for the turning time.`);
  }
  const camTimed = new Set<string>(LATHE_CAM_LINES);
  // What the live tools' programs leave uncut that a cutter still fits is this machine's milling too: its estimated time is in the
  // Bulk Milling line, each estimate a step of its own after the programs' (user ask 2026-12-12, as on a mill: one line for the
  // process, not a second one of estimates beside it).
  const leftToMill = estimatedMilling(latheCam);
  const leftToMillMin = estimatedMinutes(leftToMill);
  /** Whether the lathe programs cut any of this line: it is then on the route, whatever the calculators make of it. */
  const camCuts = (operation: LatheCamLine): boolean => (latheCam?.minutes[operation] ?? 0) > 0;
  /**
   * One line of the lathe. Timed by the lathe programs when they cut it. CAM only (input.camOnly), a line CAM times is never timed
   * by its calculator: with programs that cut none of it there is no line (null), with no programs it is a gap that says so.
   */
  const latheLine = (
    operation: string, min: number, run: LineRun,
    extraTrace: CalculationTraceStep[] = [], extraMissing: string[] = [], setupEvenWithoutTime = false,
  ): ProcessLineCost | null => {
    const programsMin = latheCam?.minutes[operation as LatheCamLine];
    const estimateMin = latheCam && operation === 'Bulk Milling' ? leftToMillMin : 0;
    const camMin = estimateMin > 0 ? (programsMin ?? 0) + estimateMin : programsMin;
    if (input.camOnly === true && camTimed.has(operation) && !(camMin != null && camMin > 0)) {
      if (latheCam) {
        if (min > 0) warnings.push(`CAM: the lathe programs cut no ${operation}; the calculators' ${Math.round(min * 60)} s are not in the time.`);
        return null;
      }
      const setup = latheSetup.take(0, setupEvenWithoutTime);
      return withTrace(makeLine(
        resolveOperationName(machineClass, operation, input.realOperationCategories, warnings),
        setup?.cost ?? 0, 0, 0, mhrRate, input.processIdentityByMachineClass, setup?.disclosure,
      ), setup ? setupTrace : [], [NO_CAM_PROGRAM]);
    }
    if (latheCam && camMin != null && camMin > 0) {
      const camSetup = latheSetup.take(camMin, setupEvenWithoutTime);
      const line = makeLine(
        resolveOperationName(machineClass, operation, input.realOperationCategories, warnings),
        camSetup?.cost ?? 0, (camMin / 60) * mhrRate.rate, camMin, mhrRate,
        input.processIdentityByMachineClass, camSetup?.disclosure,
      );
      const steps = estimateMin > 0 ? [
        ...latheCamSteps(latheCam, operation as LatheCamLine, programsMin ?? 0, `${line.process}, CAM programs`),
        ...estimateSteps(leftToMill),
        traceCalc(`${line.process} cycle time`, camMin * 60, 's', 'The CAM programs\' time and the estimates of what they leave uncut, added'),
      ] : latheCamSteps(latheCam, operation as LatheCamLine, camMin, line.process);
      return { ...withTrace(line, camSetup ? [...steps, ...setupTrace] : steps), camTime: latheCamTimeOfLine(latheCam, operation as LatheCamLine, min) };
    }
    const setup = latheSetup.take(min, setupEvenWithoutTime);
    return withRun(makeLine(
      resolveOperationName(machineClass, operation, input.realOperationCategories, warnings),
      setup?.cost ?? 0, (min / 60) * mhrRate.rate, min, mhrRate,
      input.processIdentityByMachineClass, setup?.disclosure,
    ), run, setup ? [...extraTrace, ...setupTrace] : extraTrace, extraMissing);
  };
  /** Puts a lathe line on the route, with what is added to it (its tools' wear, its features); nothing when there is no line. */
  const pushLathe = (line: ProcessLineCost | null, dress: (line: ProcessLineCost) => ProcessLineCost = (l) => l): void => {
    if (line) processLines.push(dress(line));
  };
  // ── End facing ────────────────────────────────────────────────────────────
  // Both ends of the part faced square (the catalog's "End Machining//End", called End Facing in the app: build_reference_features.py OPERATION_NAMES): the end allowance the stock model left on each end roughed off and
  // finished in one pass. With no bar, the turning gap above says why.
  // A near-net blank's ends are faced over the stock the blank leaves on each (turningStock.endStockMm): an end the blank already made
  // is not faced, and a blank that made both leaves no facing at all. Ends whose stock was not read are named, not guessed.
  // The tool travels from the outside to the centre, or to the hole that is open in the end when it is faced (facedEnds): a tube's bore,
  // a forging's own bore, and on the second end the part's own through bore, which the first holding made.
  const blankEnds = turningStock && !barMissing ? (turningStock.endStockMm ?? null) : null;
  const endsWithStock = blankEnds ? blankEnds.filter((mm) => mm > 0) : [];
  if (turningStock && !barMissing && blankEnds && endsWithStock.length === 0) {
    warnings.push("The blank leaves no stock on the part's ends: they are left as the blank made them, and no end is faced.");
  } else if (!barMissing) {
    const endAllowance = input.blankResult?.endAllowanceMm;
    const stockSource = input.blankResult?.sizeSource ?? 'The stock chosen for the part';
    const facesDefault = calculatorDefaultSeed(input.machiningCalculators, 'End Facing', 'Faces') ?? { value: 2, source: 'Both ends of the part (Machining calculator workbook, Facing sheet: No of uses 2)' };
    const openBores = facedEndBores({
      barDiameterMm,
      tubeBoreMm: !turningStock ? (input.blankResult?.tubeIdMm ?? null) : null,
      partThroughBoreMm: turned?.throughBoreMm ?? null,
      blankBoreStockMm: turningStock ? (turningStock.throughBoreStockMm ?? null) : null,
      fromBlank: !!turningStock,
    });
    // The hole the facing tool stops at, with the calculation the eye opens: where the diameter comes from.
    const THROUGH_BORE_SOURCE = 'CAD: the hole through the whole part on its turning axis (the largest round that passes it)';
    const boreSeed = (bore: FacedEndBore | null): Record<string, CalcSeed> => {
      if (!bore) return {};
      if (bore.kind === 'tube') {
        return { 'Bore Diameter': {
          value: bore.diameterMm, source: `${stockSource}: the tube's bore (the facing tool stops at it)`,
          ref: calculationRef('Bore Diameter: the tube chosen for the part', [
            inputStep('Stock', null, input.blankResult?.sizeLabel ?? 'tube', stockSource),
            resultStep('Bore Diameter', 'mm', bore.diameterMm, 'The tube\'s bore'),
          ]),
        } };
      }
      if (bore.kind === 'blank') {
        const blankSource = turningStock?.source ?? stockSource;
        return { 'Bore Diameter': {
          value: bore.diameterMm,
          source: `${blankSource}: the blank's own bore, ${r3(bore.stockMm ?? 0)} mm of stock on the radius of the part's Ø${r3(bore.partBoreMm ?? 0)} mm through bore (the facing tool stops at it)`,
          ref: calculationRef('Bore Diameter: the blank\'s own bore', [
            inputStep('Part\'s through bore', 'mm', bore.partBoreMm ?? 0, THROUGH_BORE_SOURCE),
            inputStep('Stock on the radius', 'mm', bore.stockMm ?? 0, `${blankSource}: the greatest stock the blank leaves on the walls of the part's bores on its turning axis`),
            resultStep('Bore Diameter', 'mm', bore.diameterMm, 'Part\'s through bore - 2 x Stock on the radius'),
          ]),
        } };
      }
      return { 'Bore Diameter': {
        value: bore.diameterMm, source: `CAD: the part's own through bore, made in the first holding (the facing tool stops at it on the second end)`,
        ref: calculationRef('Bore Diameter: the part\'s own through bore', [
          inputStep('Through bore', 'mm', bore.diameterMm, THROUGH_BORE_SOURCE),
          resultStep('Bore Diameter', 'mm', bore.diameterMm, 'The bore is drilled and bored in the first holding: the end faced second is open at it'),
        ]),
      } };
    };
    // The stock faced off each end: the end allowance of the piece, or the greater of the stock a near-net blank leaves on its two ends.
    const facingStock: Record<string, CalcSeed> = turningStock
      ? (blankEnds ? {
        'Facing Stock': {
          value: Math.max(...endsWithStock),
          source: `${turningStock.source}: the stock the blank leaves on the part's ends (${blankEnds.map((mm) => `${r3(mm)} mm`).join(' and ')}); the greater is faced off`,
          ref: calculationRef('Facing Stock: the stock the blank leaves on the part\'s ends', [
            inputStep('Stock on one end', 'mm', blankEnds[0], `${turningStock.source}: the blank's extent past the part's along the turning axis`),
            inputStep('Stock on the other end', 'mm', blankEnds[1], `${turningStock.source}: the blank's extent past the part's along the turning axis`),
            resultStep('Facing Stock', 'mm', Math.max(...endsWithStock), 'The greater of the two ends'),
          ]),
        },
      } : {})
      : (endAllowance != null ? { 'Facing Stock': {
        value: endAllowance, source: `${stockSource}: the end allowance left on each end of the piece`,
        ref: input.blankResult?.endAllowanceRef ?? stockRef('Facing Stock', endAllowance),
      } } : {});
    // The ends faced: those a near-net blank leaves stock on, else the calculator's own count (the workbook's Facing sheet: both ends).
    const faces: CalcSeed | null = turningStock
      ? (blankEnds ? {
        value: endsWithStock.length, source: `${turningStock.source}: the ends of the part the blank leaves stock on`,
        ref: calculationRef('Faces: the ends of the part the blank leaves stock on', [
          inputStep('Stock on one end', 'mm', blankEnds[0], `${turningStock.source}: the blank's extent past the part's along the turning axis`),
          inputStep('Stock on the other end', 'mm', blankEnds[1], `${turningStock.source}: the blank's extent past the part's along the turning axis`),
          resultStep('Faces', null, endsWithStock.length, 'The ends that carry stock'),
        ]),
      } : null)
      : facesDefault;
    // The hole open in each end faced. One end only: the first holding's. Ends that are alike are one run, as the sheet has it; ends
    // that differ (the second is faced after the bore is made) are each timed on their own.
    const endBores = faces?.value === 2 ? [openBores.first, openBores.second] : [openBores.first];
    const sameBore = endBores.every((bore) => (bore?.diameterMm ?? 0) === (endBores[0]?.diameterMm ?? 0));
    const runs: { label: string; run: ReturnType<typeof workbookRun> }[] = sameBore
      ? [{ label: 'Both ends', run: workbookRun('End Facing', { ...bar, ...boreSeed(endBores[0] ?? null), ...facingStock, ...(faces ? { 'Faces': faces } : {}) }) }]
      : endBores.map((bore, i) => ({
        label: i === 0 ? 'First end' : 'Second end',
        run: workbookRun('End Facing', {
          ...bar, ...boreSeed(bore), ...facingStock,
          'Faces': { value: 1, source: 'This end of the part: the two ends are timed apart, the hole open in each differs' },
        }),
      }));
    const facingRun = sumRuns(runs, 'End Facing cycle time');
    // The ends of a blank whose turning axis is not one of the model's own axes: the stock on them was not read.
    const facing = turningStock && !blankEnds
      ? { ...facingRun, sec: null, missing: ["the stock the blank leaves on the part's ends (not read: the part's turning axis is not one of the model's own axes, or the blank was compared before the two models' exact extents were kept)"] }
      : facingRun;
    const facingMin = (facing.sec ?? 0) / 60;
    if (facing.missing.length > 0) warnings.push(`End facing not priced — missing real input: ${facing.missing.join('; ')}.`);
    // The facing insert's wear: each run's own minutes in cut.
    const facingJobs = facing.sec == null ? [] : runs.flatMap((r) => toolJobsOf(input.machiningCalculators, 'End Facing', r.run, runs.length > 1 ? r.label : null));
    pushLathe(latheLine('End Facing', facingMin, facing), (line) => withToolCost(line, facingJobs, input.workbook, mhrRate, warnings));
  }

  // Every turning gap once, whether the bar or a workbook input (a material with no turning row, a table not read, no spindle limit).
  const turningGaps = [...new Set([...turningMissing, ...rough.run.missing, ...finish.run.missing])];
  if (turningGaps.length > 0) warnings.push(`Turning not priced — missing real input: ${turningGaps.join('; ')}.`);
  if (roughTurningMin > 0 || turningMissing.length > 0 || rough.run.missing.length > 0 || camCuts('Rough Turning')) {
    // The turning inserts' wear: each turned diameter's cut, whatever number of stations shares the roughing.
    const roughJobs = turnedRuns.flatMap((r) => toolJobsOf(input.machiningCalculators, 'Rough Turning', r.rough, r.cylinder.label));
    pushLathe(latheLine('Rough Turning', roughTurningMin, rough.run, roughExtraTrace, turningMissing, true), (line) => withFeatureGroups(
      withToolCost(line, roughJobs, input.workbook, mhrRate, warnings),
      rough.rings.map((ring) => ({ ...ring, timeSec: ring.timeSec / roughStations })),
    ));
  }
  if (finishTurningMin > 0 || finish.run.missing.length > 0 || camCuts('Finish Turning')) {
    const finishJobs = turnedRuns.flatMap((r) => toolJobsOf(input.machiningCalculators, 'Finish Turning', r.finish, r.cylinder.label));
    pushLathe(latheLine('Finish Turning', finishTurningMin, finish.run),
      (line) => withFeatureGroups(withToolCost(line, finishJobs, input.workbook, mhrRate, warnings), finish.rings));
  }

  // ── Plunging ──────────────────────────────────────────────────────────────
  // The part's turned grooves (Ring:groove: "Plunging//Ring"), each plunged with a grooving insert as wide as the groove (the Machining -
  // Plunging calculator, the workbook's Cutoff sheet form), its speed and feed the material's tblGrooving rows, on this lathe's spindle.
  // One run per groove size; a groove whose depth, width or diameter the CAD does not state (a part analysed before geo_v89), or a material
  // with no grooving row, is a named gap on the line.
  if ((input.turnedGrooves ?? []).length > 0) {
    const mm = (v: number | null) => (v == null ? '?' : String(Math.round(v * 1000) / 1000));
    const runs = (input.turnedGrooves ?? []).map((g) => {
      const label = `Ø${mm(g.diameterMm)} groove ${mm(g.widthMm)} x ${mm(g.depthMm)} mm`;
      const ref = g.faceIds.length > 0 ? { ref: { kind: 'faces' as const, label, faceIds: [...g.faceIds] } } : {};
      if (g.lacks.length > 0) {
        const run: CalcRun = {
          ...EMPTY_RUN,
          missing: [`the CAD ${g.lacks.join(' and ')} of ${g.grooves > 1 ? `${g.grooves} grooves` : 'the groove'} (an analysis before geo_v89 has none: re-analyse the part)`],
        };
        return { g, label, run };
      }
      const seeds: Record<string, CalcSeed> = {
        'Groove Diameter': { value: g.diameterMm!, source: 'CAD: the groove\'s major diameter (the circle its round profile runs round)', ...ref },
        'Groove Depth': { value: g.depthMm!, source: 'CAD: the depth of the groove\'s round profile', ...ref },
        'Groove Width': { value: g.widthMm!, source: 'CAD: the chord width of the groove\'s round profile', ...ref },
        'Grooves': { value: g.grooves, source: 'CAD: grooves of this size', ...ref },
      };
      const lookup = groovingLookupSeeds({ matClass, groovingTable: input.groovingTable, ...(ref.ref ? { grooveRef: ref.ref } : {}) }, { 'Groove Width': g.widthMm!, 'Groove Depth': g.depthMm! });
      const run = workbookRun('Plunging', { ...seeds, ...lookup.seeds });
      return { g, label, run: lookup.missing.length > 0 ? { ...run, sec: null, missing: [...lookup.missing, ...run.missing.filter((m) => !m.startsWith('Plunging:'))] } : run };
    });
    const summed = sumRuns(runs.map(({ label, run }) => ({ label, run })), 'Plunging cycle time');
    if (summed.missing.length > 0) warnings.push(`Plunging not priced — missing real input: ${summed.missing.join('; ')}.`);
    const toolJobs = runs.flatMap(({ label, run }) => toolJobsOf(input.machiningCalculators, 'Plunging', run, label));
    const rows: FeatureOp[] = runs.flatMap(({ g, label, run }) => (run.sec != null && run.sec > 0 ? [{
      name: `Plunging // ${label}`, timeSec: run.sec, featureType: 'Ring', count: g.grooves,
      ...(g.featureIds.length > 0 ? { featureIds: [...g.featureIds] } : {}),
      ...(g.faceIds.length > 0 ? { faceIds: [...g.faceIds] } : {}),
    }] : []));
    pushLathe(latheLine('Plunging', (summed.sec ?? 0) / 60, summed), (line) => withFeatureGroups(withToolCost(line, toolJobs, input.workbook, mhrRate, warnings), rows));
  } else if (camCuts('Plunging')) {
    // The lathe programs plunge a groove the part's analysis lists none for (a neck between two shoulders, a recess in a bore).
    pushLathe(latheLine('Plunging', 0, EMPTY_RUN));
  }

  // ── Thread turning and knurling ───────────────────────────────────────────
  // The drawing's external threads, single-point turned on their Rings, and its knurls, rolled on theirs (external-threads.ts), each a run
  // of its workbook calculator (the Threading and Knurling sheets, migration 1138) on this lathe's spindle: one line per operation, each
  // run under its Ring's name, each Ring cut a row the Process tree lists and lights. With no bar the turning gap above says why.
  if (!barMissing) {
    const ringRef = (ring: TurnedRing | null): { ref?: SourceRef } => (ring && ring.faceIds.length > 0
      ? { ref: { kind: 'faces' as const, label: ringLabel(ring), faceIds: [...ring.faceIds] } } : {});
    /** A run whose op names what it lacks: those names (with any workbook row it lacks), not the calculator's bare field names. */
    const withNamedGaps = (operation: string, run: CalcRun & { outputs?: Record<string, number> }, missing: readonly string[]) =>
      (missing.length > 0 ? { ...run, sec: null, missing: [...missing, ...run.missing.filter((m) => !m.startsWith(`${operation}:`))] } : run);
    const ringOpLine = (operation: string, runs: ReadonlyArray<{ label: string; ring: TurnedRing | null; count: number; run: CalcRun & { outputs?: Record<string, number> } }>) => {
      if (runs.length === 0) {
        // No callout for it, but the lathe programs cut it (a thread the model draws as a helix, turned in its bore): its line.
        if (camCuts(operation as LatheCamLine)) pushLathe(latheLine(operation, 0, EMPTY_RUN));
        return;
      }
      const summed = sumRuns(runs.map(({ label, run }) => ({ label, run })), `${operation} cycle time`);
      if (summed.missing.length > 0) warnings.push(`${operation} not priced — missing real input: ${summed.missing.join('; ')}.`);
      const toolJobs = runs.flatMap(({ label, run }) => toolJobsOf(input.machiningCalculators, operation, run, label));
      const rows: FeatureOp[] = runs.flatMap(({ ring, count, run }) => (ring && run.sec != null && run.sec > 0 ? [{
        name: `${operation} // ${ringLabel(ring)}`, timeSec: run.sec, featureType: 'Ring', count,
        ...(ring.faceIds.length > 0 ? { faceIds: [...ring.faceIds] } : {}),
      }] : []));
      pushLathe(latheLine(operation, (summed.sec ?? 0) / 60, summed), (line) => withFeatureGroups(withToolCost(line, toolJobs, input.workbook, mhrRate, warnings), rows));
    };
    ringOpLine('Thread Turning', (input.externalThreads ?? []).map((t) => {
      const ref = ringRef(t.ring);
      // The drawing's callout the thread is read from (its size, pitch and count), with the turned diameter it is cut on.
      const callout = calculationRef(`${t.size} thread callout`, [
        inputStep('Thread callout', null, t.size, 'The drawing\'s thread callout (drawing analysis)'),
        ...(t.ring ? [inputStep('Turned diameter', 'mm', t.ring.diameterMm, 'CAD: the turned diameter the thread is cut on (Ring feature)', ref.ref)] : []),
        ...(t.pitchMm != null ? [inputStep('Pitch', 'mm', t.pitchMm, t.pitchSource)] : []),
        inputStep('Threads', null, t.threads, t.threadsSource),
      ]);
      const seeds: Record<string, CalcSeed> = {
        'Thread Diameter': { value: t.diameterMm, source: t.diameterSource, ref: ref.ref ?? callout },
        'Threads': { value: t.threads, source: t.threadsSource, ref: callout },
        ...(t.lengthMm != null ? { 'Thread Length': { value: t.lengthMm, source: t.lengthSource, ref: ref.ref ?? callout } } : {}),
        ...(t.pitchMm != null ? { 'Pitch': { value: t.pitchMm, source: t.pitchSource, ref: callout } } : {}),
      };
      return { label: t.label, ring: t.ring, count: t.threads, run: withNamedGaps('Thread Turning', workbookRun('Thread Turning', seeds), t.missing) };
    }));
    ringOpLine('Knurling', (input.knurls ?? []).map((k) => {
      const ref = ringRef(k.ring);
      // A knurl the drawing places on no turned diameter: its callout.
      const callout = calculationRef('Knurl callout', [
        inputStep('Knurl', null, k.label, 'The drawing\'s knurl callout (drawing analysis)'),
        ...(k.diameterMm != null ? [inputStep('Knurl Diameter', 'mm', k.diameterMm, k.diameterSource)] : []),
        ...(k.lengthMm != null ? [inputStep('Knurl Length', 'mm', k.lengthMm, k.lengthSource)] : []),
        ...(k.tpi != null && k.pitchMm == null ? [inputStep('TPI', null, k.tpi, k.tpiSource)] : []),
      ]);
      // The knurl's pitch, the run's feed: the callout's TPI, or its pitch in mm as 25.4 / pitch. None stated: the calculator's own TPI.
      const tpiRef = k.pitchMm != null
        ? calculationRef('Knurl TPI', [
          inputStep('Knurl pitch', 'mm', k.pitchMm, `Drawing: the knurl callout's pitch (${k.label})`, callout),
          resultStep('TPI', null, 25.4 / k.pitchMm, '25.4 / Knurl pitch'),
        ])
        : callout;
      const seeds: Record<string, CalcSeed> = {
        ...(k.diameterMm != null ? { 'Knurl Diameter': { value: k.diameterMm, source: k.diameterSource, ref: ref.ref ?? callout } } : {}),
        ...(k.lengthMm != null ? { 'Knurl Length': { value: k.lengthMm, source: k.lengthSource, ref: ref.ref ?? callout } } : {}),
        ...(k.tpi != null ? { TPI: { value: k.tpi, source: k.tpiSource, ref: tpiRef } } : {}),
      };
      return { label: k.label, ring: k.ring, count: 1, run: withNamedGaps('Knurling', workbookRun('Knurling', seeds), k.missing) };
    }));
  }

  // ── Drilling ──────────────────────────────────────────────────────────────
  // Real material-aware physics (same computeDrillCycleSec as the milled
  // path) — replaces the previous flat diameter-bucket table. Real catalog
  // name is "Drilling" (e.g. "2 Axis Bar Feed Lathe with Sub Spindle:
  // Drilling//SimpleHole") -- "Boring/Drilling" was never a real operation
  // string; this function only implements drill physics, not a distinct
  // boring model (real boring-tolerance work is handled by the separate
  // Jig Boring/Reaming tiers elsewhere in this function).
  // A hole the near-net blank already carries is not drilled from solid (holesByBlank): it is bored from the blank's own bore on the
  // ID Turning line below, and one the blank made to size is left alone.
  const byBlank = holesByBlank(holeGroups, turningStock?.boreStockMm ?? null, turningStock?.source ?? '');
  const drilling = drillHoleGroups(byBlank.drilled, byBlank.drilled.length > 0 || byBlank.carried === 0 ? drilledHoleCount : 0, materialGrade, input.workbook, input.machiningCalculators, spindleLimitSeed(mhrRate, input.location));
  const boringMin = drilling.min;
  if (boringMin > 0 || drilling.missing.length > 0 || camCuts('Drilling')) {
    if (drilling.missing.length > 0 && !camCuts('Drilling')) warnings.push(`Drilling not priced for: ${drilling.missing.join('; ')}.`);
    pushLathe(latheLine('Drilling', boringMin, drilling),
      (line) => withFeatureGroups(withToolCost(line, drilling.toolJobs, input.workbook, mhrRate, warnings), drilling.rows));
  }
  // The holes the drills do not reach, bored on the lathe from the largest drill to size (catalog "ID Turning").
  const boredOversize = drilling.largestDrillMm != null ? drilling.oversize : [];
  if (boredOversize.length > 0 || byBlank.bored.length > 0) {
    const bores = boreHoleGroups('ID Turning', [...boredOversize, ...byBlank.bored], drilling.largestDrillMm, matClass, input.workbook, input.machiningCalculators, spindleLimitSeed(mhrRate, input.location));
    if (bores.run.missing.length > 0 && !camCuts('ID Turning')) warnings.push(`ID Turning not priced — missing real input: ${bores.run.missing.join('; ')}.`);
    pushLathe(latheLine('ID Turning', (bores.run.sec ?? 0) / 60, bores.run),
      (line) => withFeatureGroups(withToolCost(line, bores.toolJobs, input.workbook, mhrRate, warnings), bores.rows));
  } else if (camCuts('ID Turning')) {
    // Bored by the programs where the calculators have no bore to turn (a hole they drill to size).
    pushLathe(latheLine('ID Turning', 0, EMPTY_RUN));
  }

  // ── Live-tool milling ─────────────────────────────────────────────────────
  // The part's keyways that are not broached, its slots and its flats: each
  // sequenced operation ("Obround Slot Milling" of a keyway; "Slot Milling"
  // of a slot; "Rough Milling" of a flat) is a line of the
  // lathe, timed by that operation's own calculator, with the features it
  // mills as its rows (lathe-milling.ts).
  // Whether this lathe has the live tool for them is the route's capability
  // (checkLatheCapability), not a cost. An operation the sequencer could not
  // time is a named gap on its line.
  // Timed on this lathe's driven-tool spindle (its live tooling speed limit), the spindle a lathe mills with.
  const latheMilled = input.latheMilling
    ? (timeOperations(input.latheMilling, input.machiningCalculators, spindleLimitSeed(mhrRate, input.location, true)) as LatheMillingOp[])
    : input.latheMilling;
  const millingLines = latheMillingLines(latheMilled);
  const camMillMin = latheCam?.minutes['Bulk Milling'] ?? 0;
  if (camMillMin > 0 || leftToMillMin > 0 || input.camOnly === true) {
    // CAM: the live tools' programs mill the part's milled shape as one (cam-time.ts LatheCamLine), so it is one line, Bulk Milling,
    // at their time; the operations' calculators stay beside it for comparison and give the end mills' wear, for the programs' minutes.
    const calcMin = millingLines.reduce((sum, m) => sum + (m.run.sec ?? 0), 0) / 60;
    const jobs = millingLines.flatMap((m) => m.toolJobs);
    if (camMillMin > 0 || leftToMillMin > 0 || millingLines.length > 0) {
      // Its rows are the keyways, slots and flats the live tools mill, each lighting the instances it is of, and what was estimated.
      pushLathe(latheLine('Bulk Milling', calcMin, EMPTY_RUN),
        (line) => withFeatureGroups(withToolCost(line, camMillMin > 0 ? jobs : [], input.workbook, mhrRate, warnings, camWearScale(camMillMin, calcMin)),
          [...milledFeatureRows(latheMilled), ...estimateFeatures(leftToMill)]));
    }
  } else {
    for (const milling of millingLines) {
      if (milling.run.missing.length > 0) warnings.push(`${milling.operation} not priced — missing real input: ${milling.run.missing.join('; ')}.`);
      // The end mills' wear, on the line as the mill line charges it.
      pushLathe(latheLine(milling.operation, (milling.run.sec ?? 0) / 60, milling.run),
        (line) => withFeatureGroups(withToolCost(line, milling.toolJobs, input.workbook, mhrRate, warnings), milling.rows));
    }
  }
  if (latheCam) {
    // What the live tools' programs leave uncut: named at no cost, or estimated, as on a mill.
    if (latheCam.notGenerated.length > 0) {
      processLines.push(withTrace(makeLine('Not cut by the CAM programs', 0, 0, 0, mhrRate, input.processIdentityByMachineClass), [],
        [`${CAM_NOT_GENERATED} ${latheCam.notGenerated.join('; ')}`]));
    }
    processLines.push(...camEstimateLines(latheCam, mhrRate, input.wireEdmRate, input.processIdentityByMachineClass));
  }

  // ── Tapping ───────────────────────────────────────────────────────────────
  const threadCount = threads.reduce((s, t) => s + t.count, 0);
  // Tapped on the route's machine, or a tapping machine of its own: its spindle limit (the host's when the tapping rate has none).
  const tapping = tapThreadGroups(threads, matClass, input.workbook, input.machiningCalculators,
    spindleLimitSeed(tappingRate.maxSpindleRpm != null ? tappingRate : mhrRate, input.location));
  // The live tools' tapping time when the lathe programs tap the threads; CAM only, threads they do not tap are a gap, as on a mill.
  const camTapMin = latheCam?.minutes.Tapping ?? 0;
  const camTaps = latheCam != null && camTapMin > 0;
  const tapsWithoutCam = input.camOnly === true && !camTaps && (tapping.min > 0 || tapping.missing.length > 0);
  const tappingMin = camTaps ? camTapMin : tapsWithoutCam ? 0 : tapping.min;
  if (tapping.missing.length > 0 && !camTaps && !tapsWithoutCam) warnings.push(`Tapping not priced for: ${tapping.missing.join('; ')}.`);
  if (tappingMin > 0 || tapsWithoutCam || (tapping.missing.length > 0 && !camTaps)) {
    // Tapping on the machining centre (hostMachineClass) shares that machine's
    // setup, already charged on its own line. A dedicated tapping machine uses
    // its own real setup_time_hr, or none — never a coded constant.
    const tapSetupResolution = tappingRate.hostMachineClass
      ? null
      : resolveSetupMinutes({ process: 'Tapping', machineSetupTimeHr: tappingRate.setupTimeHr, machineName: tappingRate.machineName });
    if (tapSetupResolution?.warning) warnings.push(tapSetupResolution.warning);
    const tapSetupMin = tapSetupResolution?.setupMin ?? 0;
    const tapSetup = (tapSetupMin / 60) * tappingRate.rate / Math.max(batchSize, 1);
    const tapRun = (tappingMin / 60) * tappingRate.rate;
    const tapLine = makeLine(
      resolveOperationName(tappingRate.hostMachineClass ?? tappingRate.machineClass, 'Tapping', input.realOperationCategories, warnings),
      tapSetup, tapRun, tappingMin, tappingRate, input.processIdentityByMachineClass,
      tapSetupResolution ? { setupTimeMin: tapSetupMin, setupTimeSource: tapSetupResolution.source } : undefined,
    );
    if (latheCam && camTaps) {
      const camLine = { ...withTrace(tapLine, latheCamSteps(latheCam, 'Tapping', tappingMin, tapLine.process)), camTime: latheCamTimeOfLine(latheCam, 'Tapping', tapping.min) };
      processLines.push(withFeatureGroups(withToolCost(camLine, tapping.toolJobs, input.workbook, tapMachine(tappingRate, mhrRate), warnings, camWearScale(tappingMin, tapping.min)), tapping.groups));
    } else if (tapsWithoutCam) {
      processLines.push(withTrace(tapLine, [], [latheCam ? NO_CAM_TAPPING : NO_CAM_PROGRAM]));
    } else {
      processLines.push(withFeatureGroups(withToolCost(withRun(tapLine, tapping), tapping.toolJobs, input.workbook, tapMachine(tappingRate, mhrRate), warnings), tapping.groups));
    }
  }

  // ── Secondary setup / rechucking (2-axis lathe only) ─────────────────────
  // A 2-axis lathe cannot do cross holes or radial milling in one setup.
  // The part must be unloaded and transferred to a drill press or VMC —
  // this transfer + re-clamping adds ~15 min to EVERY PART's cycle (not amortised setup).
  // Live-tooling and mill-turn complete all features in a single chucking → 0 penalty.
  // A second chucking is a second SETUP (once per batch), not per-part work:
  // the workholder install-and-remove time comes from the real
  // tblInstallingTurningWorkholders row and is spread over the batch.
  if (SETUP_COUNT[machineClass] > 1) {
    const seeds: Record<string, CalcSeed> = {
      'Batch Size': { value: Math.max(batchSize, 1), source: 'BOM: batch size', ref: BATCH_SIZE_REF },
      ...rechuckLookupSeeds({ matClass, workholderTable: input.workholderTable }, held.machiningWorkholding?.setups.find((u) => u.setup === 2)).seeds,
    };
    const run = runMachiningCalculator(input.machiningCalculators, 'Secondary Setup (Rechuck)', seeds);
    const rechuckMin = (run.sec ?? 0) / 60;
    // The part is turned round and held again, whole: the step is of no one feature, and its row in the process tree lights the whole part.
    processLines.push({
      ...withRun(
        makeLine('Secondary Setup (Rechuck)', 0, (rechuckMin / 60) * mhrRate.rate, rechuckMin, mhrRate, input.processIdentityByMachineClass),
        run,
      ),
      actsOnWholePart: true,
    });
  }

  // ── Parting ────────────────────────────────────────────────────────────
  // Real catalog operation "Parting//StockTrim". A part-off is a radial
  // plunge from the bar surface to its centre, so the cut depth is the real
  // bar radius. Insert, cutting speed and feed come from the real
  // tblVirtualPartoffInsertCutData row (resolvePartoffParams: this material,
  // narrowest insert whose DepthMaxMm reaches the cut). No real insert → gap.
  // A piece a band saw cut off its stock (stockCutOff 'saw') is not parted: the saw's own line prices that cut.
  if (input.stockCutOff !== 'saw') {
    const partingMissing: string[] = [];
    let partingRun: CalcRun & { outputs?: Record<string, number> } = EMPTY_RUN;
    let partingMin = 0;
    const partoff = barMissing ? null : partingLookupSeeds({ matClass, partoffTable: input.partoffTable }, { 'Bar Diameter': barDiameterMm });
    if (barMissing) {
      partingMissing.push(barMissing);
    } else if (partoff && partoff.missing.length > 0) {
      partingMissing.push(...partoff.missing);
    } else if (partoff) {
      const tubeId = input.blankResult?.tubeIdMm;
      partingRun = workbookRun('Parting', {
        ...bar,
        ...(tubeId != null ? { 'Bore Diameter': { value: tubeId, source: `${input.blankResult?.sizeSource ?? 'The stock chosen for the part'}: the tube's bore (the part-off cuts its wall)` } } : {}),
        ...partoff.seeds,
      });
      partingMin = (partingRun.sec ?? 0) / 60;
    }
    const partingGap = [...partingMissing, ...partingRun.missing];
    if (partingGap.length > 0) warnings.push(`Parting not priced — missing real input: ${partingGap.join('; ')}.`);
    pushLathe(latheLine('Parting', partingMin, partingRun, [], partingMissing),
      (line) => withToolCost(line, toolJobsOf(input.machiningCalculators, 'Parting', partingRun), input.workbook, mhrRate, warnings));
  }
  // Nothing is turned, drilled or parted on the machine (a bar at the part's
  // own diameter, cut off by a saw): no line of these carries the setup, so
  // it is not charged, and the quote says so.
  if (!latheSetup.charged() && setupCostVal > 0) {
    warnings.push(`${realProcessName(machineClass)}: setup not charged — no turning, drilling or parting on the machine has a cycle time for this part.`);
  }

  // ── Gear/spline teeth (AxiGroove → Hobbing) ────────────────────────────
  // One Hobbing calculator run per recognised tooth form. Module = tip
  // diameter / (teeth + 2) and tooth depth = (tip - root) / 2 (the standard
  // full-depth tooth; CAD gives no module); no root diameter = depth missing.
  const toothForms = input.toothForms ?? [];
  const route = input.gearRoute ?? null;
  if (toothForms.length > 0 && route) {
    warnings.push(`Gears: ${route.qualitySource}${route.quality ? ` -> tblGearQuality ${route.quality.new_agma_quality_number} (${route.quality.old_agma_quality_number}, DIN ${route.quality.din_quality_number})` : ' — not in tblGearQuality'}.`);
  }
  const gearSeeds = (t: (typeof toothForms)[number]) => {
    const module = t.tip_diameter_mm / (t.tooth_count + 2);
    const teeth: CalcSeed = { value: t.tooth_count, source: 'CAD: AxiGroove rotational symmetry order' };
    const tip: CalcSeed = { value: t.tip_diameter_mm, source: 'CAD: tooth form tip diameter' };
    // Module and tooth depth are computed from the CAD tooth form: their source is that calculation, step by step.
    const seeds: Record<string, CalcSeed> = {
      'Teeth': teeth,
      'Face Width': { value: t.face_width_mm, source: 'CAD: tooth face length along the axis' },
      'Module': {
        value: module, source: `CAD: tip diameter ${t.tip_diameter_mm} mm / (${t.tooth_count} teeth + 2)`,
        ref: calculationRef('Gear module (full-depth tooth)', [
          seedStep('Tip Diameter', 'mm', tip), seedStep('Teeth', null, teeth), resultStep('Module', 'mm', module, '{Tip Diameter} / ({Teeth} + 2)'),
        ]),
      },
    };
    if (t.root_diameter_mm != null && t.root_diameter_mm < t.tip_diameter_mm) {
      const depth = (t.tip_diameter_mm - t.root_diameter_mm) / 2;
      seeds['Tooth Depth'] = {
        value: depth, source: `CAD: (tip ${t.tip_diameter_mm} - root ${t.root_diameter_mm}) / 2`,
        ref: calculationRef('Gear tooth depth', [
          seedStep('Tip Diameter', 'mm', tip),
          seedStep('Root Diameter', 'mm', { value: t.root_diameter_mm, source: 'CAD: tooth form root diameter' }),
          resultStep('Tooth Depth', 'mm', depth, '({Tip Diameter} - {Root Diameter}) / 2'),
        ]),
      };
    }
    return { module, seeds };
  };
  const label = (t: (typeof toothForms)[number]) => `${t.tooth_count}-tooth form Ø${t.tip_diameter_mm} mm`;
  if (route?.cut === 'shaping' && toothForms.length > 0) {
    // The drawing names gear shaping. tblShaping gives three cut-type rows per
    // material with no definition of how they combine into a cycle, so shaping
    // is not priced; the teeth are not hobbed instead.
    warnings.push('Gear shaping (drawing callout) not priced — tblShaping does not define how its three cut types make up a shaping cycle.');
  } else if (input.hobRate && toothForms.length > 0) {
    const runs = toothForms.map((t) => {
      const { module, seeds } = gearSeeds(t);
      const lookup = hobbingLookupSeeds({ matClass, hobbing: input.hobbing }, { 'Module': module });
      const run = runMachiningCalculator(input.machiningCalculators, 'Hobbing', { ...seeds, ...lookup.seeds });
      if (run.missing.length > 0) run.missing.unshift(...lookup.missing);
      return { label: label(t), run };
    });
    const hobLine = secondaryLine('Hobbing', sumRuns(runs, 'Hobbing cycle time'), input.hobRate, batchSize, warnings, input.processIdentityByMachineClass);
    if (hobLine) processLines.push(hobLine);
  }
  if (route?.shave && input.shaverRate && toothForms.length > 0) {
    const lookup = shavingLookupSeeds({ matClass, shaving: input.shaving });
    const runs = toothForms.map((t) => {
      const run = runMachiningCalculator(input.machiningCalculators, 'Shaving', { ...gearSeeds(t).seeds, ...lookup.seeds });
      if (run.missing.length > 0) run.missing.unshift(...lookup.missing);
      return { label: label(t), run };
    });
    const shaveLine = secondaryLine('Shaving', sumRuns(runs, 'Shaving cycle time'), input.shaverRate, batchSize, warnings, input.processIdentityByMachineClass);
    if (shaveLine) {
      warnings.push(`Shaving: ${route.shaveSource}.`);
      processLines.push(shaveLine);
    }
  }
  if (route?.grind && toothForms.length > 0) {
    warnings.push(`Gear grinding required (tblGearQuality ${route.quality!.new_agma_quality_number}: must grind) — not priced: the Profile / Threaded Wheel gear grinding models are not built.`);
  }

  // ── Deburring (same real CAD-edge × tblDeburring computation as the milled path)
  const deburrLine = computeDeburringLine(input, deburrRate, matClass, warnings);
  if (deburrLine) processLines.push(deburrLine);

  // ── Jig Boring / Jig Grind — same real tier + real routing rule as the
  // milled path.
  const rules = capabilityRulesOrWarn(input, warnings);
  const needsJigGrind = rules != null && tightestToleranceMm != null && tightestToleranceMm > 0 &&
    tightestToleranceMm <= rules.jigBorePositionToleranceMm && isRealHeatTreatmentCallout(input.heatTreatment);
  if (needsJigGrind) {
    const jigGrindLine = computeJigGrindLine(
      input.machiningCalculators, rules, holeGroups, input.internalGrindingParams, matClass, input.jigGrindRate, batchSize, warnings, input.processIdentityByMachineClass,
    );
    if (jigGrindLine) processLines.push(jigGrindLine);
  } else if (rules) {
    const jigBoreLine = computeJigBoreLine(
      input.machiningCalculators, tightestToleranceMm, rules, holeGroups, matClass, input.jigBoreTable, input.jigBoreRate,
      batchSize, warnings, input.processIdentityByMachineClass,
    );
    if (jigBoreLine) processLines.push(jigBoreLine);
  }

  // ── Internal Grinding — same real bore/ID grinding trigger as the milled
  // path (a turned part's own bores use the same real holeGroups data).
  const internalGrindingLine = rules && computeInternalGrindingLine(
    input.machiningCalculators, input.tightestRaMicron, rules, holeGroups, input.internalGrindingParams, matClass, input.internalGrindingRate,
    batchSize, warnings, input.processIdentityByMachineClass,
  );
  if (internalGrindingLine) processLines.push(internalGrindingLine);
  const surfaceGrindingLine = rules && computeSurfaceGrindingLine(
    input.machiningCalculators, input.tightestRaMicron, rules, input.planarFaces, input.surfaceGrindingParams, matClass, input.surfaceGrindingRate,
    batchSize, warnings, input.processIdentityByMachineClass,
  );
  if (surfaceGrindingLine) processLines.push(surfaceGrindingLine);
  const rotaryBroachingLine = computeRotaryBroachingLine(input, machineClass, matClass, warnings);
  if (rotaryBroachingLine) processLines.push(rotaryBroachingLine);

  // ── Reaming — same tight-tolerance trigger as the milled path, using
  // drilledHoleCount's real holeGroups (not raw holeCount, same rationale
  // as the Boring/Drilling and Inspection sections above). Excludes the
  // Jig Boring tier above — see the milled path's identical comment.
  if (
    tightestToleranceMm != null && tightestToleranceMm > (rules?.jigBorePositionToleranceMm ?? 0) &&
    tightestToleranceMm <= TIGHT_TOLERANCE_REAM_THRESHOLD_MM &&
    holeGroups.length > 0
  ) {
    processLines.push(computeReamingLine(
      input.machiningCalculators, holeGroups, matClass, input.workbook, mhrRate, batchSize, warnings, input.processIdentityByMachineClass,
    ));
  }

  // ── Cylindrical Grinding (new; see MachiningCostInput's own doc comment for
  // the real Ra < grindingRaTriggerUm trigger). Turned
  // part's own real OD/length: max(maxWidth, maxHeight) is the diameter,
  // maxLength the ground length -- same bbox-to-cylinder convention the
  // turned bar-stock fallback already uses elsewhere in this function.
  const grindingLine = rules && computeCylindricalGrindingLine(
    input.machiningCalculators, input.tightestRaMicron, rules, partDiameterMm, partDiameterSource, partLengthMm, partLengthSource,
    input.cylindricalGrindingParams, matClass, input.cylindricalGrindingRate,
    batchSize, warnings, input.processIdentityByMachineClass,
  );
  if (grindingLine) processLines.push(grindingLine);

  // ── Keyway Broaching — a turned shaft's own real keyway occurrences,
  // same real pre-filter/candidate shape as the milled path.
  const keywayLine = computeKeywayBroachingLine(
    input.machiningCalculators, input.keywayCandidates, input.keywayBroach, matClass, input.broachRate, batchSize, warnings, input.processIdentityByMachineClass,
  );
  if (keywayLine) processLines.push(keywayLine);

  // ── Wire EDM — a turned part's own real hardened-slot occurrences, same
  // real pre-filter/candidate shape as the milled path.
  const wireEdmLine = computeWireEdmLine(
    input.machiningCalculators, input.wireEdmCandidates, input.wireEdmParams, matClass, input.wireEdmRate, batchSize, warnings, input.processIdentityByMachineClass,
    input.tightestRaMicron,
  );
  if (wireEdmLine) processLines.push(wireEdmLine);

  // ── Surface Treatment (anodize / plating — drawing callout) ──────────────
  const surfaceLine = computeSurfaceTreatmentLine(
    surfaceTreatment, input.surfaceArea, batchSize, location, warnings, input.surfaceTreatmentDbRate,
  );
  if (surfaceLine) processLines.push(surfaceLine);

  // ── Inspection (batch-sampled; CMM amortization rides on the MHR rate) ───
  // drilledHoleCount, not raw holeCount — the raw count includes OD steps/grooves
  // and would inflate the hole-sampling time for turned parts.
  processLines.push(computeInspectionLine(
    input.inspectedFeatures ?? [], inspectionRate, batchSize,
    input.machiningCalculators, warnings, input.processIdentityByMachineClass, input.workbook, matClass,
  ));

  warnings.push(...missingOperatorLabourWarnings(processLines));
  // The sum of the unrounded lines (see r2). The minutes keep two decimals, the cost summary's time contract (applyPersistedRouteToSummary).
  const totalProcessCost = processLines.reduce((s, l) => s + l.totalCost, 0);
  const totalCost = materialCost + totalProcessCost;
  const totalMin = r2(processLines.reduce((s, l) => s + l.cycleTimeMin, 0));

  // Clamped for the same reason as the milled engine: >100% = impossible data
  const utilizationPct = r2(
    barWeightKg > 0 ? Math.min(100, Math.max(0, (finishedWeightKg / barWeightKg) * 100)) : 0,
  );

  const sustainability = computeSustainability(
    materialGrade, materialCostPerKg, finishedWeightKg, stockWeightKg, batchSize, processLines,
  );

  return {
    materialCost,
    materialGrade: materialGrade ?? 'Unknown',
    grossWeightKg: stockWeightKg,
    materialCostPerKg,
    materialSource,
    processLines,
    totalProcessCost,
    totalCost,
    cycleTimes: {
      laserMin:      r2(roughTurningMin + finishTurningMin),
      pressBrakeMin: r2(setupMin),
      tappingMin:    r2(tappingMin),
      // Root-caused 2026-09-16: this reported boringMin under the
      // deburrMin key (there was no real deburring line on turned parts
      // to report here at all before). Now that a real Deburring line
      // exists (above), this reports its own real value — boring/drilling
      // time has no dedicated field in this summary DTO (same as Setup/
      // Facing+Parting/Reaming/Secondary Setup), same as the milled
      // function's own cycleTimes shape; the itemized processLines array
      // is the authoritative per-operation breakdown, this object is only
      // a legacy summary widget, and totalMin already sums everything
      // regardless of which named field a line does or doesn't have.
      deburrMin:     r2(deburrLine?.cycleTimeMin ?? 0),
      totalMin,
    },
    batchSize,
    family,
    warnings,
    ratesSource: RATES_SOURCE_LABEL,
    sustainability,
    setupCount,
    ...held,
    materialRemoval: {
      billetWeightKg: barWeightKg,
      finishedWeightKg: r3(finishedWeightKg),
      utilizationPct,
      chipScrapPct: r2(100 - utilizationPct),
    },
  };
}

// ── Route recommendation (single source of truth) ─────────────────────────────
// Cost Summary and Route Comparison MUST agree on which machine class a part is
// quoted on. Divergence here is a P0 — it reads as two different prices for the
// same part. Neither carries a rule of its own: each states every route it
// priced by the same facts (machiningRouteStanding, below), and the route is
// chosen by the comparison's rule (engine-kernel selectRecommendedRoute; the
// Cost tab through selectQuotedRoute, which adds the route Apply writes when
// none is recommended). pickRecommendedRoute was here: the Cost tab's own rule
// (the cheapest capable class, ties to fewer setups), which did not ask that
// the route be fully costed and broke ties another way than the comparison.

// The minimum milled machine class comes from the features' tool axes and the
// reference setup rule: requiredMilledClassFromToolAxes (../setup-axis-rule).
// requiredMilledMachineClass(difficultyLevel, pocketCount) was here, gating on
// invented difficulty / pocket-count thresholds.

const MILLED_CLASS_RANK: Record<string, number> = {
  '3_axis_mill': 0, '4_axis_mill': 1, '5_axis_mill': 2,
};

/** `required` null = no requirement could be derived: every class passes. */
export function meetsRequiredMilledClass(
  machineClass: MachineClassId,
  required: MachineClassId | null,
): boolean {
  if (required == null) return true;
  const rank = MILLED_CLASS_RANK[machineClass];
  const requiredRank = MILLED_CLASS_RANK[required];
  if (rank == null || requiredRank == null) return true; // lathe classes — not gated here
  return rank >= requiredRank;
}

/**
 * True when HR Rates holds a machine of the class at the location. A class with
 * none is priced at 0 per hour: it must never be the cheapest by that artefact
 * (the live $0.00 quote of 2026-09-18), so it is not a route the part can be
 * quoted on, in the Cost tab and in the comparison alike.
 */
export function hasMachineRate(rate: MHRRateInput): boolean {
  return rate.source !== 'no_db_rate';
}

/** A machining route as the route ranking reads it (engine-kernel RankableRoute), with the gaps and lines the ranking of an unrecommended route reads. */
export interface MachiningRouteStanding extends RankableRoute {
  totalCost: number;
  dataGaps: RouteDataGap[];
  processLines: ProcessLineCost[];
}

/**
 * What the route ranking reads of a machining route priced on one machine
 * class. The Cost tab's candidates and the comparison's routes are both stated
 * through this, so a route is judged on the same facts wherever it is ranked:
 *
 *   capable       the caller's verdict that the machine can make the part: its
 *                 envelope, the live tool or the milled class the features
 *                 need, a rate on file (hasMachineRate). It is the route's
 *                 feasibility too: a machining route has no other.
 *   fully costed  no line of the route is a data gap (findRouteDataGaps), on
 *                 the lines as quoted (the stock's lines included).
 *   compatible    what the operation catalog says of the machine for the part,
 *                 where the caller reads it.
 */
export function machiningRouteStanding(
  routeId: string,
  cost: Pick<CostSummaryDto, 'processLines' | 'totalCost' | 'cycleTimes'>,
  capable: boolean,
  compatibility?: RouteCompatibilityVerdict | null,
): MachiningRouteStanding {
  const dataGaps = findRouteDataGaps(cost.processLines);
  return {
    routeId,
    totalCost: cost.totalCost,
    cycleTimes: { totalMin: cost.cycleTimes.totalMin },
    capability: { overallCapable: capable },
    isFeasible: capable,
    dataComplete: dataGaps.length === 0,
    dataGaps,
    processLines: cost.processLines,
    ...(compatibility !== undefined ? { compatibility } : {}),
  };
}
