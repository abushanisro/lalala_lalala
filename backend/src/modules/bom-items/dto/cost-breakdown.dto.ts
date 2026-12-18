import type { WorkholdingSelection } from '../costing/machining/workholding/workholding-selection';
import type { MachiningWorkholdingItem } from '../costing/machining/workholding/workholding-tooling';
import type { NearNetBlankSummary } from '../costing/near-net/near-net-blank';
import type { LhrRateSource } from '../costing/shared/core/cost-engine';
import type { CostingInputs } from '../costing/shared/physics/costing-inputs';
import type { CatalogOperation } from '../costing/sheet-metal/operation/catalog-operation-resolver';
import type { GdtCallout } from '../costing/shared/physics/gdt-callouts';
import type { FactMismatch } from '../costing/shared/physics/drawing-cad-consistency';
import type { RouteFeatureRecognition } from '../costing/plastic-molding/operation/route-feature-recognition';

/**
 * The costing inputs this response was actually computed at, together with where
 * each one came from. Echoed rather than left implicit so the UI seeds its own
 * state from the values the engine used, instead of keeping a second copy with
 * its own default that can silently disagree — see costing-inputs.ts for why
 * that was the root cause worth removing.
 */
export type ResolvedCostingInputsDto = CostingInputs;

export interface ProcessCO2 {
  process: string;       // "Laser Cutting"
  machineClass: string;  // "fiber_laser"
  energyKwh: number;
  co2Kg: number;
  // machine: the line's own machine power (mhr_records.machine_power_kw); lookup: ENERGY_KWH_PER_HR has this
  // machine class; default: neither, and DEFAULT_ENERGY_KWH_PER_HR was assumed (same convention as materialCo2Source).
  energySource: 'machine' | 'lookup' | 'default';
}

interface CO2Contributor {
  label: string;   // "Material Production" | process name
  co2Kg: number;
  pct: number;     // share of totalCo2Kg, 0–100
}

interface ScoreBreakdown {
  materialEfficiency: number;  // 0–30
  carbonIntensity: number;     // 0–30
  recyclability: number;       // 0–20
  processEnergy: number;       // 0–20
}

export interface SustainabilitySummaryDto {
  netWeightKg: number;
  scrapKg: number;
  wasteCostInr: number;            // scrapKg × materialCostPerKg
  materialUtilizationPct: number;  // 0–100
  materialCo2Kg: number;
  materialCo2PerKg: number;           // embodied carbon factor used (kg CO₂e / kg material)
  materialCo2Source: 'lookup' | 'default';
  processCo2Breakdown: ProcessCO2[];
  totalProcessEnergyKwh: number;
  totalProcessCo2Kg: number;
  totalCo2Kg: number;
  co2PerKgPart: number;
  co2Contributors: CO2Contributor[];  // sorted descending by co2Kg
  recyclabilityPct: number;
  sustainabilityScore: number;        // 0–100
  scoreBreakdown: ScoreBreakdown;
  opportunities: string[];
  factorsSource: string;
}

// Slim summary for RouteResultDto — enables cost + cycle time + CO₂ side-by-side display
export interface RouteResultSustainability {
  totalCo2Kg: number;
  totalProcessEnergyKwh: number;
  wasteCostInr: number;
  sustainabilityScore: number;
}

import type { CapabilityCheck, MachineSelectionResult } from './machine-selection.dto';
import type { BlankSpecDto } from './blank-spec.dto';
import type { CadEvidenceKey } from '../costing/shared/cad-evidence';

/** One operation in a feature-level breakdown (eMithran-style sub-operations). */
export interface FeatureOp {
  name: string;        // "Drill Ø8.0mm ×3", "Tapping M8 ×2", "Pocket Mill ×2"
  timeSec: number;     // physics-computed cycle seconds for this group
  featureType: string; // 'drill' | 'tapping' | 'pocket' | 'laser_cut' | 'pierce' | 'bend' | …
  count: number;       // number of occurrences collapsed into this entry
  // feature_graph_v2 ids of the exact features this entry machines. When
  // present the UI highlights precisely these, not every feature of the type.
  featureIds?: string[];
  // The exact occurrences (feature_graph_v2 entry id + occurrence index) this
  // entry machines, when it is one or some occurrences of an entry rather
  // than all of them (machining a cast part's toleranced features).
  occurrenceRefs?: Array<{ featureId: string; occurrenceIndex: number }>;
  /** CAD faces (face_map ids) the entry acts on: those no feature lists (the faces meeting at the sharp edges deburred), or those of the instances it is of where it is some of a feature's (the slots a line mills). */
  faceIds?: number[];
  /** An assembly row: the BOM items (parts, or sub-assemblies) it concerns, which the assembly view highlights: a component row's own, a joint's part. */
  componentIds?: string[];
  /**
   * Why this feature is machined after the primary process (secondary-machining-cost.ts): the requirement, where it was read, and what the primary process
   * holds instead. Absent on every other entry.
   */
  basis?: { requirement: string; source: string; reason: string };
}

/**
 * Where a calculator input's value was read, so the UI can open that source and highlight it: the reference-table row (and the column the
 * value is in), the machine or material record and its column, the CAD faces it was measured on, or the calculation that produced it with
 * its own steps. Set by the engine that seeds the input; an input without one has nothing to open.
 */
export type SourceRef =
  /** A named variable of a reference-data domain (memory/<domain>/..._variables.csv, staged). */
  | { kind: 'variable'; domain: string; name: string }
  /** A staged reference lookup table: its row when the engine knows which one, and the column the value is in. */
  | { kind: 'lookup'; domain: string; table: string; column: string; row: Record<string, string | number> | null }
  /** A machine's HR Rates record (mhr_records): the column (or spec key) the value is in. Its class and location when the engine has them (the viewer needs only the id). */
  | { kind: 'machine'; machineId: string; machineName: string; machineClass?: string; location?: string | null; column: string }
  /** A material's Raw Materials record: the column the value is in. */
  | { kind: 'material'; materialId: string; materialName: string; column: string }
  /** Measured on the part's CAD faces (costing/shared/cad-evidence.ts). */
  | { kind: 'cad'; evidence: CadEvidenceKey }
  /**
   * Particular features of the part's feature graph (feature_graph_v2 ids, with the occurrence when one instance is meant): the CAD faces of
   * exactly those features, e.g. the holes a hole count counted or the tapped holes a thread count counted.
   */
  | { kind: 'features'; label: string; features: Array<{ featureId: string; occurrenceIndex?: number }> }
  /** Particular CAD faces (face_map ids) a value was measured along, when no feature lists them: the faces meeting at the sharp edges deburred. */
  | { kind: 'faces'; label: string; faceIds: number[] }
  /** Computed by another calculator: its steps (each with its own source), and the CAD faces it rests on when there are any. */
  | { kind: 'calculation'; name: string; evidence: CadEvidenceKey | null; steps: CalculationTraceStep[] }
  /** A sheet-metal reference table served by name (SheetMetalSourceTable): the row the value came from, and the column it is in. */
  | { kind: 'smTable'; table: SheetMetalSourceTable; column: string; row: Record<string, string | number> | null }
  /**
   * The calculator's own value for the field (calculator_fields.default_value), as no other source gave one: the calculator's table of input
   * defaults, each with where it comes from (the spec's note: a workbook sheet, a published source), the field's row outlined. A default
   * whose source is not yet stated has none (the panel says so).
   */
  | { kind: 'calculatorField'; calculator: string; field: string; defaults: CalculatorFieldDefault[] }
  /** One of the part's resolved costing inputs (the batch, the annual volume, the production life, the location): the panel lists them, this one outlined. */
  | { kind: 'costingInput'; field: CostingInputField };

/** The costing inputs every line of a part is costed at (the cost summary's resolvedInputs). */
export type CostingInputField = 'batchSize' | 'annualVolume' | 'productionLifeYears' | 'location';

/** One input field of a calculator with a default value, and where that value comes from (null: not yet sourced). */
export interface CalculatorFieldDefault {
  field: string;
  value: number | string | null;
  unit: string | null;
  source: string | null;
}

/**
 * The sheet-metal reference tables a calculator input can be read from, each served whole to the calculator dialog: the sm_lookup_* cost
 * tables and inspection_operation_defaults by GET /processes/sm-lookup-tables/by-name/:table (sm-lookup-bridge.config.ts allowlist), and the
 * machine-library tables of sm_reference_data by their own endpoints (turret-reference-tables.ts, ProcessesService): turret_machines
 * (/turret-machines-table), waterjet_machines (/waterjet-machines-table), deslag_allowance (/deslag-allowance-table), stroke_rate_factor
 * (/stroke-rate-factor-table, Lookup Table 1) and press_brake_machines (/press-brake-machines-table). Row keys are the served table's own column names.
 */
export const SHEET_METAL_LIBRARY_TABLES = ['turret_machines', 'waterjet_machines', 'deslag_allowance', 'stroke_rate_factor', 'press_brake_machines'] as const;
export type SheetMetalSourceTable =
  | (typeof SHEET_METAL_LIBRARY_TABLES)[number]
  | 'inspection_operation_defaults'
  | `sm_lookup_${string}`;

export interface CalculationTraceStep {
  fieldName: string;         // real calculator_fields.field_name, e.g. "Cutting Speed"
  displayLabel: string;      // real calculator_fields.display_label, e.g. "Cutting Speed (m/min)"
  kind: 'input' | 'calculated';
  value: number | string | null;
  unit?: string | null;
  // 'input' steps: where this real value came from (CAD extraction, a named
  // sm_lookup_* table row, the currently selected machine, etc.).
  // 'calculated' steps: the real formula string as stored on the DB calculator
  // (e.g. "{Cutting Length} / ({Cutting Speed} * 1000)"), evaluated in order.
  source?: string;
  formula?: string;
  // Manufacturing Physics Calculator architecture: 'lookup' when this step's
  // value came from a real sm_lookup_* DB row (subject to that table's
  // resolution policy and real coverage gaps); 'physics' when it's a
  // deterministic formula over already-known values (always computable given
  // valid inputs — never itself "missing lookup data"). Optional/undefined
  // for calculators not yet migrated onto resolvePhysicsQuantity.
  stepType?: 'physics' | 'lookup';
  // 'input' steps whose value was measured on CAD faces: which measurement
  // (see costing/shared/cad-evidence.ts), so the UI can show those faces.
  evidence?: CadEvidenceKey;
  /** 'input' steps: where the value was read, structured (see SourceRef), for the input's eye in the calculator dialog. */
  ref?: SourceRef;
  /**
   * A line that ran one calculator per group (a thread size, a hole diameter): the group this step belongs to ("M2"), and the calculator's
   * own field name (fieldName carries the group prefix, "M2 · Thread Diameter").
   */
  group?: string;
  groupField?: string;
  /** Plastic molding: the registered formula (costing/plastic-molding/formula-registry.ts) that produced a calculated step, its version and validation state. */
  formulaId?: string;
  formulaVersion?: number;
  state?: 'VALIDATED' | 'ASSUMED' | 'UNSUPPORTED';
  /** The part's own value replaced this step (calculator_field_overrides, migration 1011): what the calculator would have used, and why it was changed. */
  override?: { original: number | null; reason: string };
  /**
   * An 'input' step that adds up the times of operations timed by calculators of their own (a mill line's sequenced operations): each
   * operation in the line's order, with its time on the line and the features it cuts. An operation's own steps are the line's steps
   * whose `operation` is its number here.
   */
  sumOf?: SummedOperation[];
  /** A step of one operation of the line's sequence (see `sumOf`): which one. Two pockets rough milled are two operations of one name. */
  operation?: number;
  /**
   * The part can be given its own value for this step (calculator_field_overrides, migration 1011): the stored calculator and its field.
   * Set where the costing lays the part's values over the calculator, on a value that is a parameter (the calculator's own value, a
   * reference-table row, a variable, a machine or material record), not a measurement of the part or a result worked out from others.
   */
  settable?: { calculator: string; field: string };
}

/** One operation a line input adds up (CalculationTraceStep.sumOf). */
export interface SummedOperation {
  /** The operation's place in the line's sequence: its steps carry the same number (CalculationTraceStep.operation). */
  operation: number;
  name: string;
  /** Its time on this line's machine (s), as the input adds it. */
  seconds: number;
  /** The features (or holes) it cuts, when the sequence counts them. */
  count?: number;
  /** A factor the drawing put on its calculated time (a fine surface finish), already in `seconds`; absent when there is none. */
  factor?: number;
}

// Every lookup table declares exactly one policy (lookup_table_policy,
// migration 427) — governs whether a miss may be bridged by controlled
// interpolation/range-bucketing or must surface as a real gap. See the
// Manufacturing Physics Calculator plan's rule 4 for the full definition of
// each tier.
export type LookupPolicyType = 'EXACT_MATCH' | 'INTERPOLATE' | 'RANGE' | 'FORMULA';

// One real query parameter used to search a lookup table — the actual
// column name and value, not a human-readable sentence a UI has to parse
// back apart.
export interface LookupQueryParam {
  column: string;
  value: string | number;
  unit?: string;
}

// A real row from the lookup table — either the exact match, or a
// candidate "nearest" row surfaced when there's no exact match (never
// fabricated: always a literal row that exists in the table today).
export interface LookupTableRow {
  columns: Record<string, string | number>;
  // For a nearest-row candidate: how many of the query's real dimensions it
  // agrees with, out of how many total — lets the UI say "matches 2 of 3
  // dimensions" instead of just dumping the row. Omitted on the exact match
  // itself (matches every dimension by definition).
  matchedDimensions?: number;
  totalDimensions?: number;
}

// The full, structured account of one lookup-table query: what table, what
// policy governs it, exactly what was searched for, what (if anything)
// matched, and what real rows exist nearby. This is the single source of
// truth for "why didn't this resolve" — the UI renders these fields
// directly; it never re-derives them by parsing a formatted sentence. Also
// the shape the Lookup Coverage Dashboard aggregates over (same real
// queryParams/matchedRow facts, just rolled up across parts instead of
// shown for one).
export interface LookupResolution {
  table: string;
  policy: LookupPolicyType;
  queryParams: LookupQueryParam[];
  matchedRow: LookupTableRow | null;
  nearestRows: LookupTableRow[];
}

// Confirms a real input the calculator used was present and valid — i.e.
// explicitly NOT part of the problem. Exists so a lookup gap's report can
// show "these real inputs resolved fine" separately from "this specific
// lookup failed" — a real bug earlier in this architecture's life listed
// every OTHER resolved input as if it were part of the missing data.
export interface ValidatedInput {
  fieldName: string;
  value: string | number;
  source: string;
}

// Two distinct gap types, with different owners/triage — see
// resolvePhysicsQuantity's own doc comment (bom-items.service.ts).
export interface LookupGap {
  gapType: 'missing_lookup';
  process: string;
  machineClass: string;
  // Every other real input the calculator used, confirmed present/valid —
  // rendered separately from lookupResolution so it's never mistaken for
  // part of the gap.
  inputValidation: ValidatedInput[];
  // The one lookup that actually failed, fully structured — see
  // LookupResolution's own doc comment.
  lookupResolution: LookupResolution;
  // Ready-to-display next step, built FROM lookupResolution's real
  // queryParams (not a separate free-text field someone can drift out of
  // sync with the structured data) — e.g. "Add a real, sourced row to
  // sm_lookup_manual_stroke for thickness_mm=2, tonnage=1, complexity=simple."
  requiredAction: string;
  suggestedSources?: string[];
  priority: 'low' | 'medium' | 'high';
}
export interface UnsupportedOperationGap {
  gapType: 'unsupported_operation';
  process: string;
  machineClass: string;
  reason: string;
  requiredCapability?: string;
  /** What to do, when it is not new engineering: e.g. the migrations to apply when a stored calculator is not in the database. Shown instead of the engineering-task wording. */
  requiredAction?: string;
}
export type PhysicsGap = LookupGap | UnsupportedOperationGap;

// How much this result should be trusted:
//   'verified'    — every input was real CAD/BOM data or an exact/lookup-table
//                    hit (sm_lookup_* row, EXACT_MATCH policy) for this
//                    specific part — nothing assumed.
//   'derived'      — the calculator resolved a real number, but at least one
//                    input came from a disclosed engineering-standard
//                    assumption (a fallback depth, a published-but-generic
//                    speed/feed table, a standard angle) rather than a
//                    part-specific measurement or exact lookup — real,
//                    sourced, but not exact for this part.
//   'unsupported'  — no calculator registered, or the calculator couldn't
//                    resolve the requested output at all (see `gap`).
export type ConfidenceLevel = 'verified' | 'derived' | 'unsupported';

// A coarser, five-state summary of HOW a ManufacturingPhysicsResult was
// produced — independent of ConfidenceLevel (which grades how much to TRUST
// the result once produced). Derived from the same gap/inputs/outputs the
// resolver already has, never a separate flag a caller sets by hand.
//   'resolved'              — every value came from a real CAD/BOM input, an
//                              exact lookup hit, or a deterministic formula.
//   'nearest_match'         — resolved, but at least one lookup-sourced input
//                              was a disclosed nearest-neighbor substitution
//                              rather than an exact hit.
//   'missing_lookup'        — mirrors LookupGap.gapType exactly; see `gap`.
//   'unsupported_operation' — mirrors UnsupportedOperationGap.gapType exactly
//                              (also used when the process was never asked —
//                              e.g. a zero-count feature — same convention
//                              ConfidenceLevel already follows for that case).
//   'invalid_input'         — a provided numeric input, or a computed
//                              intermediate/output value, was not a finite
//                              number (NaN/Infinity — e.g. a divide-by-zero
//                              in the calculator's own formula). A bad value,
//                              not a missing lookup row — `gap` stays null.
export type ResolutionStatus = 'resolved' | 'nearest_match' | 'missing_lookup' | 'unsupported_operation' | 'invalid_input';

// The single, standardized return shape every Manufacturing Physics
// Calculator resolution (resolvePhysicsQuantity, bom-items.service.ts)
// produces — every process's calculator call returns exactly this, not a
// bespoke per-process result. `trace` is the full ordered evaluation
// sequence (inputs interleaved with calculated fields, in real
// display_order) — the right shape for an on-screen/exported trace panel;
// `inputs`/`lookupTrace`/`formulas`/`intermediateResults` are the same data
// re-sliced into the specific views the architecture calls for, so a
// consumer that only wants "what did this pull from a lookup table" doesn't
// have to filter `trace` itself.
export interface ManufacturingPhysicsResult {
  calculatorId: string | null;
  // calculators.version (migration 428) — bumped when a calculator's
  // fields/formulas change; never edited in place.
  calculatorVersion: number | null;
  // Reserved for a future per-field/per-formula version (e.g. a
  // calculator_fields.formula_version column) finer-grained than the whole
  // calculator's version — no such column exists yet, so this mirrors
  // calculatorVersion today rather than fabricating an independent number.
  // Kept as its own field so that finer-grained versioning can populate it
  // later without an interface change.
  formulaVersion: number | null;
  // Every real input value actually used (kind === 'input' trace steps) —
  // CAD/BOM data and lookup-sourced values alike, each with its real source.
  inputs: CalculationTraceStep[];
  // The subset of inputs whose value came from a named sm_lookup_* table
  // (stepType === 'lookup') — what this result depended on the DB for.
  lookupTrace: CalculationTraceStep[];
  // Every calculated field, in evaluation order, with its real DB formula
  // string (kind === 'calculated' trace steps).
  formulas: CalculationTraceStep[];
  // Every calculated field's numeric value, keyed by field name — includes
  // the caller's requested target field(s) as well as whatever intermediate
  // fields the calculator evaluated on the way there (e.g. Spindle RPM before
  // Machining Time).
  intermediateResults: Record<string, number>;
  // The caller's requested target field(s) only — undefined (never a
  // fallback number) for any that didn't resolve.
  outputs: Record<string, number | undefined>;
  // Human-readable, ready-to-display warning strings — generated once here
  // from `gap` (when present) so every caller doesn't re-derive the same
  // "missing_lookup vs unsupported_operation" message formatting.
  warnings: string[];
  // fieldName -> source string, lifted from `inputs` for quick lookup
  // without re-scanning the trace array.
  provenance: Record<string, string>;
  // Full ordered trace — see doc comment above.
  trace: CalculationTraceStep[];
  // Present instead of a fabricated fallback when a target output couldn't
  // resolve — see LookupGap/UnsupportedOperationGap.
  gap: PhysicsGap | null;
  // See ConfidenceLevel's own doc comment. Inferred from `gap` + each input
  // step's disclosed source text (whether it reads as a real measurement/
  // exact lookup vs. a disclosed standard/assumption) — not a separate,
  // independently-tracked field a caller sets by hand, so it can never drift
  // out of sync with what the trace actually shows.
  confidence: ConfidenceLevel;
  // See ResolutionStatus's own doc comment.
  resolutionStatus: ResolutionStatus;
}

export interface ProcessLineCost {
  process: string;       // "Laser Cutting", "Press Brake", "Tapping", "Deburring" — cosmetic display label only
  // Real process_calculator_mappings identity for this line, when the engine can state it
  // unambiguously (e.g. the laser line always means fiber/CO2 laser cutting specifically).
  // Absent on engines not yet updated to populate it — consumers must fall back to deriving
  // group/route from machineClass rather than reusing `process` as both route and operation
  // (that produced a real bug: process_cost_records saved with processRoute === operation ===
  // the bare display label, which never matches a real mapping row).
  processGroup?: string;
  processRoute?: string;
  operation?: string;
  // See MHRRateInput.hostMachineClass — the machine class this operation
  // actually runs on when it differs from machineClass. Persisting a line
  // resolves its Process/Category/Operation from this class's catalog rows.
  hostMachineClass?: string;
  // Sheet metal: the reference-catalog operations this step performs on the
  // part's own CAD features ("Punching // SimpleHole ×14"), from
  // catalog-operation-resolver.ts. Display and trace only — costing is unchanged.
  catalogOperations?: CatalogOperation[];
  // The step acts on the whole part (a sand casting's melting, pouring, cooling, shakeout, cleaning, finishing and inspection): the process
  // tree shows the part as the step's feature and highlights all of it. Display only.
  actsOnWholePart?: boolean;
  // Machining: how many of its machine's setups the features this line makes are reached in, and why (line-setups.ts). Absent when the line's
  // features state no approach of their own (a turned diameter, an edge), or it runs on no machine of the route: nothing is guessed.
  setups?: { count: number; basis: string };
  // The step forms the part's shape (a forging's press or hammer, a powder metal part's compaction): the process tree lists every feature of the
  // part's analysis under it, each highlighting its faces. Display only.
  formsPartFeatures?: boolean;
  // The real GD&T callouts this line (Inspection) covers — see gdt-callouts.ts.
  // Only the STEP-model source can carry a real faceIds link (drawing-sourced
  // callouts are always faceIds: []) — highlight only when faceIds is non-empty.
  gdtCallouts?: GdtCallout[];
  setupCost: number;     // INR — amortised over batchSize
  runCost: number;       // INR — pure cycle cost per piece
  totalCost: number;     // setupCost + runCost
  cycleTimeMin: number;  // machine cycle time in minutes (setup excluded)
  // Raw, un-amortised setup time in minutes — distinct from setupCost (which
  // is already divided by batchSize). Optional: not every producer populates
  // it yet; consumers must not assume presence. Added for P0.2 so an applied
  // process_cost_records row's setup_time can be verified end-to-end against
  // Cost Summary, not just its already-amortised dollar cost.
  setupTimeMin?: number;
  /**
   * Which real source `setupTimeMin` came from — 'calculator' is a real DB
   * calculator that modelled THIS part, 'machine' is this machine's own
   * mhr_records.setup_time_hr, 'operation_lookup' the per-operation
   * sm_lookup_op_setup_time row, 'workholder' the install-and-remove time of the
   * first setup's workholder where that is longer than the machine's own setup
   * (machining; process_cost_records allows it from migration 1190),
   * 'class_default' the cited per-class constant.
   * Disclosed rather than inferred so the UI never presents a class default as
   * if it were the selected machine's real setup time. See resolveSetupMinutes().
   */
  setupTimeSource?: 'calculator' | 'machine' | 'operation_lookup' | 'workholder' | 'none';
  /**
   * Real per-machine operator headcount (mhr_records.operators, via the selected
   * MachineCandidate) that this line was costed with. Surfaced so apply-route can
   * persist the real crew size instead of the literal 1 it wrote for every
   * machine, and so the UI can show what the setup cost was actually manned at.
   */
  operators?: number | null;
  /** The cycle's cost split into machine time and operator labour, for engines that charge both. With `setupCost` (machine and labour together) they add up to `totalCost` (before rounding). */
  machineCostPerPart?: number;
  laborCostPerPart?: number;
  /** What the line charges beyond machine and crew time (energy, a consumable), USD per part, in `runCost` and `totalCost`. In USD on purpose:
   *  never converted with the line's money, so `otherCostDetail` can say it in USD wherever the line is shown. */
  otherCostPerPartUsd?: number;
  /** The same charge in the line's own currency, set when the line is converted from USD (lineToLocal): what
   *  process_cost_records.other_cost_per_part stores, in the row's currency like total_cost_per_part. A USD line's is `otherCostPerPartUsd`. */
  otherCostPerPart?: number;
  /** What `otherCostPerPartUsd` is, e.g. "energy 0.0029 USD per casting". */
  otherCostDetail?: string;
  // local currency/hr — the MACHINE hour rate, and only that.
  //
  // This said "fully burdened MHR (machine + labour)", which is not what any
  // producer puts here: eMithranTerms takes mhrPerHr and dlrPerHr as two
  // separate arguments (machineCost = mhrPerHr/60 * cycleTimeMin, laborCost =
  // dlrPerHr/60 * cycleNDL * cycleTimeMin), and every registered engine sets
  // this from MHRRateInput.rate, which is the machine rate, with labourRate
  // carried separately below.
  //
  // The comment mattered: it is the assumption buildLineFromAppliedRecord was
  // reading direct_rate (machine + labour) under, so an applied line reported
  // 62.52/hr for an operation the engine had costed at 15.85/hr. See migration
  // 718 and line_hourly_rate.
  hourlyRate: number;
  // 'tooling_amortization': not a machine-rate line at all — hourlyRate is 0
  // and the line's whole cost is a real, itemized hard-tooling investment
  // (see progressive-die-tooling-engine.ts) amortised over annualVolume ×
  // productionLifeYears. Kept distinct from 'no_db_rate' (a genuine $0 gap)
  // so appendRateWarnings never reports a real, non-zero tooling cost as
  // "no rate on file".
  // 'consumable_allowance': likewise not a machine rate — a real seeded
  // allowance (turret material handling, waterjet nozzle wear) charged as its
  // own line with hourlyRate 0.
  /** 'no_cost_feature': what the process does not cost (engine-kernel noCostFeatureLine): $0, its reason in `operation`. */
  rateSource: 'mhr_database' | 'no_db_rate' | 'tooling_amortization' | 'consumable_allowance' | 'no_cost_feature';
  machineClass: string;        // e.g. 'fiber_laser' — maps to MACHINE_REGISTRY key
  machineName: string | null;  // DB machine_name; null when source is 'default_rate'
  commodityCode: string | null; // DB commodity_code; null when source is 'default_rate'
  // Labour hour rate from lhr_benchmark_rates for this location + process group.
  //
  // NOT included in hourlyRate — the two are separate terms in eMithranTerms and
  // are charged separately. The previous comment here claimed the opposite
  // ("already included in hourlyRate (fully burdened)"), which is what made
  // adding it to hourlyRate look like disclosure rather than double counting.
  labourRate?: number | null;
  // Which of resolveLHRRates' 4 passes actually resolved labourRate above —
  // mirrors rateSource's own provenance visibility, for the labor side.
  labourRateSource?: LhrRateSource | null;
  // Physics-based selection result (recommendation + alternatives + profiles).
  // Attached by BOMItemsService when ENABLE_PHYSICS_MACHINE_SELECTION is on.
  machineSelection?: MachineSelectionResult;
  // Why this line runs on its machine, for engines that choose by a fixed rule
  // (the casting route, costing/casting/machine-choice.ts): the rule, the
  // criteria, and every machine looked at -- chosen, capable or rejected.
  machineChoice?: MachineChoiceDto;
  // Real mhr_records id / 'bm-mhr-<id>' benchmark id for this line's resolved
  // resource — set directly (not via machineSelection) on classes priced
  // through a flat single-resource resolver instead of the full candidate-
  // list machine selection (currently just Inspection — see
  // resolveCmmSpecificRate/resolveGenericInspectionRate). Lets the frontend
  // persist a real machine link for these lines instead of always saving
  // "not linked to a machine" even when a real, priced resource was used.
  mhrId?: string | null;
  benchmarkMhrId?: string | null;
  /**
   * Set on a line the part's stock puts before its first machine under another process group than Stock Machining: the cutting of a plate
   * part out of its plate by a Sheet Metal cutting process (Plate Cutting with Drop-off, costing/stock/plate-roughing.ts). Such a line is
   * a step of the stock, like the Band Saw: it makes none of the part's features, and the part's first machine is the one after it.
   */
  stockStep?: boolean;
  // eMithran-style per-feature operation breakdown. Present on CNC Milling (per hole/pocket/tap),
  // Laser Cutting (cut path + pierces), and Press Brake (per bend group). Absent on Setup/Deburr/Inspect.
  featureBreakdown?: FeatureOp[];
  /**
   * Set when the line's time is the part's CAM programs' (costing/cam/cam-time.ts), not the cycle-time calculators': the programs, the
   * machine they were timed on and each operation's machine time. Its calculation trace lists those operations.
   */
  camTime?: {
    source: 'uploaded' | 'generated';
    programs: string[];
    machineName: string | null;
    /**
     * `operation`: the machining catalog's operation it is, as its planner states it (costing/cam/cam-time.ts CAM_CATALOG_OPERATIONS);
     * `faceIds`: the model's faces it cuts, where the planner states them. Absent for a program that states neither.
     * `place`: its place among the operations of its kept program (`program`), from 0. `setup`: on a mill that cuts the part in
     * setups, the setup it runs in (from 1) and its place among that setup's operations in the order they run. Together they say
     * which timed operation it is, so the page can play it on the model. Absent on a line no kept program times (a grinder's passes).
     */
    operations: Array<{
      name: string; program: string; timeSec: number; holes: number;
      operation?: string; faceIds?: number[];
      place?: number; setup?: { number: number; index: number };
      /** What its machine time is made of on the machine that times it (seconds); absent on a time kept before the parts were. */
      split?: { cuttingS: number; rapidS: number; retractS: number; toolChangeS: number; turnS: number; threadS: number };
    }>;
    /** The calculators' time for the same line, for comparison (min); null when they had none. */
    calculatorMin: number | null;
    unreachedPct: number;
  };
  /**
   * A Wire EDM line: what its NC program is written from (costing/cam/wire-program.ts). Each slot the model places, the wall the wire
   * goes through and its passes in order (the rough cut, then each skim) with the feed along its outline, as the line's time worked
   * them out from the machine's technology table: the program and the cost are of one set of operations.
   */
  wirePlan?: {
    machineName: string | null;
    wire: string;
    threadingS: number;
    slots: { key: string; label: string; featureId: string; occurrenceIndex: number; thicknessMm: number; passes: { name: string; feedMmMin: number }[] }[];
  };
  // Casting: the catalog operation each detected feature receives on this
  // line ("As Cast // SimpleHole", "No Coring // SimpleHole", ...), from
  // casting-feature-operations.ts. operation null = undetermined, with why.
  featureOperations?: Array<{
    operation: string | null;
    featureType: string;
    instances: Array<{ label: string; featureId: string | null; occurrenceIndex: number }>;
    reason: string;
  }>;
  // Full end-to-end audit trail for how this line's cycle time was computed:
  // every real input value (with its provenance — CAD extraction, a specific
  // sm_lookup_* DB table row, or the currently selected machine), then every
  // calculated field in evaluation order with its real DB-stored formula
  // string and the value it evaluated to. Present only for processes wired to
  // a real DB calculator — absent elsewhere, not a fabricated placeholder.
  // Shown in the Cost tab's calculation trace and the calculator dialog.
  calculationTrace?: CalculationTraceStep[];
  /** Plastic molding: the dataset, engine and formula versions this line was calculated with; persisted into process_cost_records.calculation_breakdown (migration 972). */
  calculationSnapshot?: import('../costing/plastic-molding/calculation-snapshot').CalculationSnapshot;
  // Machining calculators: per input field, the machining_reference_data
  // lookup table and the row(s) its value came from (every column/value in
  // `row` identifies them) — the dialog's lookup-table viewer outlines them.
  lookupMatches?: Record<string, { table: string; row: Record<string, string | number> }>;
  // Manufacturing Physics Calculator architecture: which real, registry-
  // resolved calculator (and version — see migration 428) computed this
  // line's cycle time, when resolved via resolvePhysicsQuantity. Absent for
  // processes not yet migrated onto that pipeline.
  calculatorId?: string;
  /** The stored calculator's name: what a part's own field values are keyed by (calculator_field_overrides, migration 1011). Set where the engine applies them. */
  calculatorName?: string;
  calculatorVersion?: number;
  // Present instead of a fabricated fallback number when resolvePhysicsQuantity
  // couldn't resolve this line's cycle time — the line still appears (never
  // silently omitted), but cycleTimeMin/totalCost reflect the gap (0/null),
  // not a guessed value. See LookupGap/UnsupportedOperationGap.
  physicsGap?: PhysicsGap;
  // See ConfidenceLevel's own doc comment — lifted from the resolvePhysicsQuantity
  // result that computed this line. Absent for processes not yet migrated onto
  // that pipeline (never fabricated as 'verified' by omission).
  confidence?: ConfidenceLevel;
  // A genuinely separate axis from `confidence` above: that field grades the
  // PROCESS PARAMETERS (did cycle time come from a real sm_lookup_* row);
  // this one grades the SELECTED MACHINE's own capability data
  // (machine-selection/selector.ts's capabilitySource: 'imported' → verified,
  // 'seed'/'benchmark' → derived, 'default_class'/unset → unsupported). A
  // line can have verified process parameters while running on a machine
  // with no real capability on file at all — e.g. a real sm_lookup_laser_cut
  // hit for a press-brake bend, priced against a machine whose "60T" is
  // MACHINE_CLASS_DEFAULTS, not that specific machine's real rating.
  capabilityConfidence?: ConfidenceLevel;
  // Explanation for a SAVED process row's own machine, keyed by mhrId, for when
  // that machine differs from the live balanced/cheapest/fastest picks above
  // (utilization/cost scores can drift after the row was saved). Lets the UI
  // show honest reasoning for whichever machine a saved row actually names,
  // instead of suppressing the explanation entirely or misattributing the
  // live pick's reasoning to a different machine.
  savedMachineExplanations?: Record<string, { reasons: string[]; capabilityCheck: CapabilityCheck | null }>;
}

// 'incomplete' whenever any processLines entry carries a physicsGap (a
// process the Manufacturing Physics Calculator pipeline couldn't resolve —
// missing lookup data or an unsupported operation, never a guessed number).
// totalCost/totalProcessCost below still sum whatever DID resolve, for
// engineering inspection — but that sum is a partial figure, not a real
// quote, and callers (frontend export/finalize-quote actions) must gate on
// this rather than presenting totalCost as if every process priced cleanly.
export type CostStatus = 'complete' | 'incomplete';

/** How far a plastic quote can be trusted (costing/plastic-molding/quote-validation.ts). */
export interface QuoteValidationDto {
  state: 'VALIDATED' | 'ASSUMED' | 'UNSUPPORTED';
  complete: boolean;
  formulas: Array<{ id: string; version: number; name: string; state: 'VALIDATED' | 'ASSUMED' | 'UNSUPPORTED' }>;
  assumptions: string[];
  unsupported: Array<{ id: string; name: string; stagedData: string }>;
}

/** A tool of a vacuum casting: an investment in USD, kept out of the piece cost, spread over the parts it is made for. */
export interface VacuumCastingToolDto {
  key: string;
  description: string;
  detail: string;
  costUsd: number | null;
  perPartUsd: number | null;
  amortizationParts: number;
}

/** A part priced as a vacuum casting: what the route decided, and what it rests on. */
export interface VacuumCastingBreakdown {
  /** The casting resin the part is cast in, and the plastic it stands in for when the part's own material is a thermoplastic. */
  resin: { name: string; imitates: string | null; basis: string | null; priceBasis: string | null; perCastingKg: number };
  /** The castings one mould gives a pour, and their grid in the mould. */
  cavities: number;
  layout: { columns: number; rows: number };
  /** One mould: its block and its silicone. */
  mould: { lengthMm: number; widthMm: number; heightMm: number; siliconeKg: number; costUsd: number };
  /** How hard the part and the resin are on silicone (vcMouldLife), why, and the castings a cavity of one mould gives. */
  mouldComplexity: string;
  mouldComplexityReason: string;
  castingsPerMould: number;
  /** The moulds the whole quantity needs, and how many of them cure together in the oven. */
  moulds: number;
  mouldsCuredTogether: number | null;
  /** The whole quantity the moulds are counted for and the tooling is spread over, and where it is from. */
  quantity: number;
  quantitySource: 'annual_volume' | 'batch';
  /** Minutes a casting stays in the mould in the oven (the resin's data sheet, by the part's wall). */
  timeInMouldMin: number;
  /** The whole tooling, USD; null when a tool has no price. */
  toolingUsd: number | null;
  /** The piece cost with the tooling spread over the quantity, in the route's currency; null when either is not known. */
  costPerPartWithTooling: number | null;
  tooling: VacuumCastingToolDto[];
  /** The time standards and prices the cost rests on that no source publishes: each is an estimate. */
  estimates: string[];
}

/**
 * A mill's setups for the part, planned from the machine's own axes (setup-axis-rule.ts planSetups): each clamping with the sides cut in
 * it. What puts a setup's operations together: a generated program cuts from one side, and a setup holds the programs of its sides.
 */
export interface MachineSetupPlan {
  /** Where the sides were read from: the part's generated CAM programs, or its features' tool axes. */
  from: 'cam' | 'features';
  /** The setups in the order they are run. */
  setups: {
    /** The sides of the part cut in this clamping. */
    sides: number;
    /** The generated programs run in it, by file name, in the order they are run; empty when the sides are the features'. */
    programs: string[];
    /** The part is held on a side that is not one of its own perpendicular sides (an angle fixture). */
    oblique: boolean;
  }[];
  /** Why there are that many setups, in words. */
  basis: string;
  /** What was taken of the machine that its record does not state (a 5 axis mill's tilt); null when nothing was. */
  assumed: string | null;
  /** The tilt the machine's record states (degrees, mhr_records.specs.max_tilt_angle_deg); null when it states none. */
  maxTiltDeg: number | null;
}

/** One machine of a milled route and the setups (clampings of the part) it takes there, with its plan where one was made. */
export interface RouteMachineSetups { machineClass: string; label: string; setups: number; plan?: MachineSetupPlan }

export interface CostSummaryDto {
  // Scenario readiness gate — explicitly false when required inputs are missing.
  // Absent (undefined) or true means ready. Frontend blocks cost display on false.
  scenarioReady?: boolean;
  missingInputs?: string[];  // e.g. ['materialGrade']

  // See CostStatus's own doc comment. Optional on the same convention as
  // currency/toUsdRate below — the per-family engines (cost-engine.ts,
  // cost-machining-engine.ts, cost-injection-molding-engine.ts) build this DTO
  // before normalizeCostSummaryToCurrency fills it in; always present by the time
  // a getCostSummary response reaches a caller.
  costStatus?: CostStatus;
  // Process names with an unresolved physicsGap, when costStatus is
  // 'incomplete' — a quick list for the UI without re-scanning processLines.
  incompleteProcesses?: string[];
  /**
   * Every operation of the route that failed to cost, by name: the lines that carry a physics gap (incompleteProcesses) and the routed
   * operations an engine leaves out of the cost entirely (no line at all). What the Summary banner counts; set by
   * normalizeCostSummaryToCurrency. A warning that merely mentions "not costed" (a scope note) is not a failed operation.
   */
  uncostedOperations?: string[];
  /** Why an operation the route leaves out of the cost is not costed, by its name in uncostedOperations, where the engine says. */
  uncostedReasons?: Record<string, string>;
  /**
   * What the quote leaves uncosted, in short lines (costing/shared/core/cost-gaps.ts costGapsOf): an operation that cannot be costed,
   * one the route leaves out, a material with no price, an input it cannot be priced without. The only notes shown beside a cost (the
   * cost panel, the chat); `warnings` keeps every engine note, a source or a rule disclosed included. Set by getCostSummary.
   */
  costGaps?: string[];

  // Does the 2D drawing describe the same part as the 3D CAD model? A
  // part-level fact (not per process line) — see
  // costing/shared/physics/drawing-cad-consistency.ts.
  drawingCadConsistency?: FactMismatch[];

  /** Molding only: what the applied route's own process can do with the part's recognised features (informational; changes no cost). */
  featureRecognition?: RouteFeatureRecognition | null;

  // Material
  materialCost: number;
  materialGrade: string;
  grossWeightKg: number;
  materialCostPerKg: number;
  materialSource: 'db' | 'default';

  // Process lines (one entry per active process)
  processLines: ProcessLineCost[];
  totalProcessCost: number;

  // Grand total
  totalCost: number;

  // Cycle time breakdown (minutes)
  cycleTimes: {
    laserMin: number;
    pressBrakeMin: number;
    tappingMin: number;
    deburrMin: number;
    totalMin: number;
  };

  // Scenario context
  batchSize: number;
  family: string;
  /**
   * CNC: the route's setups, each a clamping of the part. On a mill given the part's sides it is what its own axes need for them
   * (setup-axis-rule.ts clampingsOnMill); with the sides not read, and on a lathe, the class's usual figure. A route made on two
   * machines adds both (setupsByMachine).
   */
  setupCount?: number;
  /** A mill's setups as planned from its own axes, each with the sides (and the generated programs) of that clamping: what `setupCount` counts. Absent where the sides were not read. */
  setupPlan?: MachineSetupPlan;
  /** The route's machines in the order they work, each with the setups it takes: a mill's clampings, a lathe's chuckings. One entry for a route made on one machine. */
  setupsByMachine?: RouteMachineSetups[];
  /**
   * Machining: the workholder each setup of the part is held in on the route's machine, the rule that chose it and that rule's source
   * (costing/machining/workholding, tblWorkholdingRules), with the items made for the one part that a setup needs. It names; it costs
   * nothing: the holders belong to the machine.
   */
  machiningWorkholding?: WorkholdingSelection;
  /**
   * Machining: the workholding made for the one part (soft jaws, a mandrel), each an investment in USD kept out of the piece cost and
   * spread over the job's parts, as hydroformingTooling (costing/machining/workholding/workholding-tooling.ts).
   */
  machiningTooling?: MachiningWorkholdingItem[];
  /**
   * Machining from the part's own near-net blank (a forging or casting with its CAD model, costing/near-net): the blank's and the part's
   * volume, the metal machined off, the part's faces by what the blank leaves there, and the stock on the faces that carry some.
   * Absent when the part is machined from stock.
   */
  nearNetBlank?: NearNetBlankSummary;

  // Blank stock selected for this part — visible in the Cost Guide Panel.
  // CNC: the stock the stock model chose (costing/stock): bar, plate, tube or billet; a multi-spindle's its own bar.
  // Sheet metal: flat blank area × thickness.
  blankSpec?: BlankSpecDto;

  // CNC: billet/bar stock vs finish weight breakdown
  materialRemoval?: {
    billetWeightKg: number;
    finishedWeightKg: number;
    utilizationPct: number;   // 0–100 (net/billet × 100)
    chipScrapPct: number;     // 100 - utilizationPct
  };

  // Transparency
  warnings: string[];
  ratesSource: string;

  // Provenance of cost-critical geometry inputs (sheet metal only) — which
  // source supplied each value, for quote debugging. 'cad' = measured geometry,
  // 'drawing' = drawing intelligence, 'estimated' = inferred from route,
  // 'reconstructed' = derived (volume ÷ thickness).
  geometryProvenance?: {
    bendSource: 'cad' | 'drawing' | 'estimated';
    blankAreaSource: 'cad' | 'reconstructed';
  };

  // Display currency (set by getCostSummary; undefined = legacy INR response).
  // Defaults to USD when the scenario has no saved FX snapshot (Currency &
  // Ask Price widget) for this item's current factory currency — see
  // normalizeCostSummaryToCurrency/resolveDisplayCurrency in bom-items.service.ts.
  currency?: string;         // ISO 4217 code of the CURRENT display currency, e.g. 'INR', 'USD', 'EUR', 'CNY'
  currencySymbol?: string;   // display symbol for `currency`: '₹', '$', '€', '¥'
  toUsdRate?: number;        // amount_local × toUsdRate = amount in `currency` (name predates scenario currencies; no longer always USD)
  // amount_usd × usdToDisplayRate = amount in `currency`. DIFFERENT from toUsdRate
  // above (which converts the factory's own native-currency figures already
  // embedded in this DTO) — this one is for the frontend to convert fields it
  // reads from OTHER, always-USD-denominated tables (raw_material_cost_records.
  // unit_cost, packaging/procured/tooling totals, process_cost_records rates).
  // Conflating the two is exactly how a real $1.175/kg got relabeled ₹1.175/kg
  // instead of converted — see bom-items.service.ts's resolveDisplayCurrency.
  usdToDisplayRate?: number;

  // Persistent eMithran-style manual overrides applied to this response, keyed
  // by 'mat_rate' | '<process>::rate' | '<process>::cycleMin'. materialCost /
  // processLines above already reflect these — this map is purely so the UI
  // can render the amber "overridden" state and a reset-to-computed control
  // without re-deriving which fields were touched.
  costOverrides?: Record<string, number>;

  // Manufacturing sustainability (computed from same inputs, zero extra DB queries)
  sustainability: SustainabilitySummaryDto;

  // Routed process tree (injection molding today; other families as their
  // routing engines migrate to the tree structure). Each operation carries the
  // rule that selected it — the route's audit trail, line by line.
  processTree?: import('../costing/plastic-molding/process/process-tree').IMProcessTree;

  // Injection-molding-specific piece-cost breakdown (separate from tooling).
  // Present only when family === 'plastic_molded'.
  injectionMolding?: InjectionMoldingBreakdown;
  /** Plastic molding: the formulas this quote used, their validation states and assumptions, and what it leaves out (see QuoteValidationDto). */
  validation?: QuoteValidationDto;

  // High pressure die casting: cavities per die and the clamp / shot they set.
  // Present only when a die-cast part reached the HPDC engine's cavity step.
  dieCasting?: DieCastingBreakdown;
  /** A casting's metal per part: the part itself and what it is charged with (die casting: x the yield loss factor; sand: the metal bought). The material record is written from it. */
  castingMetal?: { partKg: number; chargedKg: number };
  /** Sand casting: how the route was chosen, for the Cost Guide (the user's choices stay unset until made). */
  sandCasting?: SandCastingBreakdown;
  /** Forging: what the closed-die route decided (complexity, bar, blows, forces, flash). */
  forging?: ForgingBreakdown;
  /** The forging dies (finishing and trim), USD: separate from the piece cost, like the die. */
  forgingDies?: { sets: number; costUsd: number; perPartUsd: number | null; detail: string };
  /**
   * The first article inspection of a molded part number (formula registry F-39): a one-off on the CMM, USD, kept out of the piece cost like the
   * tooling. Null cost with the reason when it cannot be priced.
   */
  firstArticleInspection?: { costUsd: number | null; perPartUsd: number | null; detail: string; machineName: string | null };
  /** Investment casting: the tree the route built and its shell. */
  investmentCasting?: InvestmentCastingBreakdown;
  /** Powder metal: what the press-and-sinter route decided (green density, compaction, fill, sintering belt). */
  powderMetal?: PowderMetalBreakdown;
  /**
   * 2-Model Machining: the source component the part is machined from (another item of the BOM), its cost in its own categories (the part's
   * currency) and the basis (fully burdened: material, process and tooling per part; piece part: material and process), with the features
   * left as supplied and the volume machined off.
   */
  sourceComponent?: {
    itemId: string; name: string; basis: 'fully_burdened' | 'piece_part';
    materialCost: number; processCost: number; toolingCost: number; totalCost: number;
    asSuppliedFeatures: number; removedVolumeMm3: number | null;
    /** No blank model: the blank is derived from the part (two-model/derived-blank.ts), made by blankProcess, with its allowance metal. */
    derived?: boolean; blankProcess?: string; allowanceVolumeMm3?: number;
    /** Faces left as supplied: the features the derived blank's casting holds (its machining need). */
    asSuppliedFaceIds?: number[];
  };
  /** Composites: the ply stack read from the laminate, the core, the layup route quoted and every route. */
  composites?: CompositesBreakdown;
  /** Additive Manufacturing: the build (direction, height, supports, parts per build), the route quoted and every route. */
  additive?: AdditiveBreakdown;
  /** Bar and Tube Fabrication: the stock (form, section, length, parts per stock), the bends, ends and openings, the route quoted and every route. */
  barTube?: BarTubeBreakdown;
  /** Multi-Spindle Machining: the bar, the machine and its station plan (the slowest station sets the cycle), the route quoted and every route. */
  multiSpindle?: MultiSpindleBreakdown;
  /**
   * A machined part's stock (Machining and Stock Machining alike, one stock model): the stock the part is cut from (form, size, piece,
   * yield), every other form priced beside it and, for a Stock Machining part, the band saw that cuts it.
   */
  stockMachining?: StockMachiningBreakdown;
  /** Roto & Blow Molding: the shell (envelope, wall, inside, spout), its features' operations, parts per shot or arm, the route quoted and every route. */
  rotoBlow?: RotoBlowBreakdown;
  /** PCB: the board and where each value came from, its stack-up, its panel nest, the finish and the other finishes priced beside it, the route quoted and every route. */
  pcb?: PcbBreakdown;
  /** PCB: the stamping die, the bed-of-nails fixture or the flying-probe program the quoted route needs, USD, kept out of the piece cost; costUsd null when not priced. */
  pcbTooling?: Array<{ key: string; description: string; detail: string; costUsd: number | null; perPartUsd: number | null; amortizationParts: number | null }>;
  /** Roto & Blow Molding: the molds and trim tooling the quoted route needs, USD, kept out of the piece cost; costUsd null when its calculator cannot price it. */
  rotoBlowTooling?: Array<{ key: string; description: string; detail: string; costUsd: number | null; perPartUsd: number | null }>;
  /** Vacuum casting (the applied route of a molded part): the resin, the mould's cavities and life, the moulds the quantity needs, and the cost a part with the tooling. */
  vacuumCasting?: VacuumCastingBreakdown;
  /** Vacuum casting: the master patterns and the silicone moulds, USD, kept out of the piece cost and spread over the whole quantity; costUsd null when not priced. */
  vacuumCastingTooling?: VacuumCastingToolDto[];
  /** Sheet Metal - Hydroforming: memory's route rule, the draws, the blank and its nest, the press, the tray, the route quoted and every route. */
  hydroforming?: HydroformingBreakdown;
  /**
   * Sheet Metal - Hydroforming: the hydroform tool and the offline blanking die, USD, kept out of the piece cost. costUsd is the tools the job
   * wears out (one tool x tools a set x sets), what Apply writes, spread over amortizationParts; toolCostUsd one tool. Both null when not costed
   * (costUsd and amortizationParts also with no volume).
   */
  hydroformingTooling?: { key: string; description: string; detail: string; costUsd: number | null; toolCostUsd: number | null; perPartUsd: number | null; amortizationParts: number | null }[];
  /** Sheet Metal Roll Forming: the strip, the roll stations, the mill, the line speed and what limits it, the coil, the punching, the route quoted and every route. */
  rollForming?: RollFormingBreakdown;
  /**
   * Sheet Metal Roll Forming: the mill's rolls and the press dies, USD, kept out of the piece cost. costUsd is the tools the job wears out (one
   * tool x copies), what Apply writes, spread over amortizationParts; toolCostUsd one tool. Both null when not costed (costUsd and
   * amortizationParts also with no volume).
   */
  rollFormingTooling?: { key: string; description: string; detail: string; costUsd: number | null; toolCostUsd: number | null; perPartUsd: number | null; amortizationParts: number | null }[];
  /** Bar and tube: the tools the quoted route needs for this part (extrusion die, bend die sets), USD, kept out of the piece cost; costUsd null when no source prices one. */
  barTubeTooling?: Array<{ key: string; description: string; detail: string; costUsd: number | null; perPartUsd: number | null }>;
  /** Assembly: its components and joints, the route quoted and every route. The components' own costs are not in the summary (the BOM roll-up adds them). */
  assembly?: AssemblyBreakdown;
  /**
   * The part's material is its parts': an assembly or a weldment costed from its BOM children has no material record of its own (each part's
   * is in the BOM roll-up), so Apply keeps none and the Cost tab counts its own costs without one.
   */
  materialOfParts?: boolean;
  /** A weldment (Process Part Assembly): its welding route, components, welds and the routes compared (costing/part-assembly). */
  partAssembly?: PartAssemblyBreakdown;
  /** Assembly Molding (insert molding): the inserts, how they are loaded, the press and its shot, the route quoted and every route. */
  insertMolding?: InsertMoldingBreakdown;
  multiShot?: MultiShotBreakdown;
  /** The wax pattern die of an investment casting, USD: separate from the piece cost, like the die. */
  patternTooling?: { tools: number; costUsd: number; perPartUsd: number | null; detail: string };

  // The die-casting die, amortised over its life (die-tooling.ts). USD, like
  // the injection-molding tooling: separate from the piece cost.
  dieTooling?: DieToolingDto;

  // Heat treatment, surface treatment and other secondary processes, shared by
  // every family (costing/shared/secondary-operations.ts): every option with its
  // cost, and which are selected. Selected ones are lines in processLines.
  secondaryOperations?: SecondaryOperationsDto;

  // Coreboxes for the sand cores of a gravity die casting (coremaking.ts), USD,
  // separate from the piece cost like the die.
  coreboxTooling?: { boxes: number; costUsd: number; perPartUsd: number | null; detail: string };

  // Calculators behind values that are not process lines (die casting: Net /
  // Gross Material Usage, Shot Volume, Clamp Force, Trim Force, Die Build, Die
  // Cost, Die Life, Corebox), keyed by calculator key.
  calculatorRuns?: Record<string, CalculatorRunDto>;

  // Die casting: which process (HPDC / GDC) this summary prices and why, with
  // the other process's cost for comparison (bom-items.service casting branch).
  dieCastingProcess?: DieCastingProcessChoiceDto;

  // Molded parts: what each CAD cost driver is worth, by running the engine again with only that driver moved one step (plastic-molding/cost-driver-sensitivity.ts).
  // Amounts are per part, in this summary's currency.
  driverImpacts?: Array<{
    driver: string;
    step: string;
    unit: string;
    baselineValue: number;
    variantValue: number;
    deltaPerPart: number;
    lines: Array<{ line: string; deltaPerPart: number }>;
  }>;

  // Tooling cost — always separate from pieceCostUsd.
  // Present only when family === 'plastic_molded' and annualVolume / productionLifeYears provided.
  tooling?: ToolingCostDto;
}

/**
 * One calculator run that is not a process line of its own (material usage,
 * shot volume, clamp force, trim force, die tooling): the calculator, its trace
 * (inputs with their source, formulas with their values), the lookup rows its
 * inputs came from, and its output.
 */
export interface CalculatorRunDto {
  calculatorId: string | null;
  calculatorVersion: number | null;
  name: string;
  output: string;
  value: number | null;
  trace: CalculationTraceStep[];
  lookupMatches: Record<string, { table: string; row: Record<string, string | number> }>;
  missing: string[];
}

/**
 * The designed gating system and risers of one casting (calculators "Sand Casting - Gating system" and "- Risers"): the sizes in mm the viewer lays out
 * around the part. Designed, not extracted: the part's CAD holds none of it.
 */
export interface SandGatingLayout {
  sprueDiameterMm: number;
  sprueHeightMm: number;
  wellDiameterMm: number;
  wellDepthMm: number;
  runnerWidthMm: number;
  runnerHeightMm: number;
  runnerLengthMm: number;
  ingates: number;
  ingateWidthMm: number;
  ingateHeightMm: number;
  ingateLengthMm: number;
  risers: number;
  riserDiameterMm: number;
  riserHeightMm: number;
}

/** What the forging engine decided: the route it quotes and what each route came to. */
export interface ForgingBreakdown {
  /** The quoted route (forging-route.ts FORGING_ROUTES key) and its name. */
  route: string;
  routeLabel: string;
  /** The part complexity score (1 to 12): the Cost Guide's, else the data's least 3D score. */
  complexity: number;
  barDiameterMm: number;
  multLengthMm: number;
  heating: 'induction' | 'furnace';
  /** Blows (or, on a mechanical press, stations) of the forming step. */
  hits: number;
  /** What the forming step needs: a force (kN) or, on a hammer, a blow energy (J). On an open die press, the force on the press chosen (it depends on its ram speed). */
  forming: { quantity: 'force_kn' | 'energy_j'; value: number };
  trimForceKn: number | null;
  flash: { thicknessMm: number; widthMm: number; volumeMm3: number } | null;
  /** False while a step no machine can do is a gap. */
  complete: boolean;
  /** Every route: its total per part (summary currency, tooling included) when complete, or why it is not a route for the part. */
  options: Array<{ route: string; label: string; complete: boolean; totalCost: number | null; reason: string | null }>;
}

/** What the composites route decided: the plies read from the laminate's thickness, the core, the autoclave load and the layup route. */
/** What the assembly route decided: the components loaded, every joint (derived from the children or set in the Cost Guide) and the route. */
/** What the insert molding route decided: the inserts loaded every shot, the loader, the insert press and its shot (overlapped on a table). */
/** A multi-shot molded part (Assembly Plastic Molding): its shots, its loaded components, the press and the multi-shot cycle, and every route. */
export interface MultiShotBreakdown {
  /** The quoted route (multi-shot.ts MULTI_SHOT_ROUTES key) and its name. */
  route: string;
  routeLabel: string;
  complete: boolean;
  /** The shots in mold order: a BOM child each, or the part and the Cost Guide's materials (each a share of the part's volume). */
  shots: Array<{
    name: string; source: 'bom' | 'part' | 'cost_guide'; itemId: string | null; grade: string | null; volumePct: number | null; volumeMm3: number;
    /** Its injection cycle on the quoted press (s), and what it needs of a press (clamp t, GPPS shot g); null when not known. */
    cycleSec: number | null; clampT: number | null; shotGppsG: number | null;
  }>;
  /** The pre-made components loaded every shot (the BOM children that are not shots), by Pick and Place. */
  components: Array<{ id: string | null; name: string; perPart: number; massKg: number | null }>;
  press: { name: string | null; orientation: string | null; units: number | null; stations: number | null; rotatingStack: boolean; indexSec: number | null; reasons: string[] };
  /** The multi-shot cycle: max(the longest shot, the loading) + the tool index time (s). */
  cycleSec: number | null;
  loaderName: string | null;
  loadSecPerPart: number | null;
  options: Array<{ route: string; label: string; complete: boolean; totalCost: number | null; reason: string | null }>;
}

export interface InsertMoldingBreakdown {
  /** The quoted route (insert-molding.ts INSERT_MOLDING_ROUTES key) and its name. */
  route: string;
  routeLabel: string;
  complete: boolean;
  /** The inserts: the part's BOM children, or the Cost Guide's count and weight. */
  inserts: Array<{ id: string | null; name: string; perPart: number; massKg: number | null; source: 'bom' | 'cost_guide' | 'cad' }>;
  /** The insert candidates the CAD recognised (bosses and holes sized for inserts): a starting count to offer, never costed by itself. */
  cadInsertCandidates: number | null;
  loaderName: string | null;
  loadSecPerPart: number | null;
  press: { name: string | null; tableConfiguration: string | null; tablePress: boolean; reasons: string[] };
  /** The injection cycle of a shot and the shot itself (the longer of molding and loading on a table press, their sum without one). */
  moldingCycleSec: number | null;
  shotSec: number | null;
  /** A table press holds a second lower mold half; the tooling model has no separate core half, so it is named here, not priced. */
  toolingNote: string | null;
  /** Every route: its total per part (summary currency) when complete, or what keeps it from being one. */
  options: Array<{ route: string; label: string; complete: boolean; totalCost: number | null; reason: string | null }>;
}

export interface AssemblyBreakdown {
  /** The quoted route (assembly-route.ts ASSEMBLY_ROUTES key) and its name; null when none could be built. */
  route: string | null;
  routeLabel: string | null;
  complete: boolean;
  /** Each BOM child, loaded by Pick and Place: its instances, one instance's mass and largest dimension, and the threaded holes it takes screws in. */
  /** massAtMostKg: with no mass known (no BOM weight, no material), the most it can weigh, its volume at tungsten's density; else null. */
  components: Array<{ id: string; name: string; quantity: number; massKg: number | null; massSource: 'weight' | 'volume' | null; massAtMostKg: number | null; maxDimensionMm: number | null; threadedHoles: number }>;
  /** Every joint, with what it came to on the quoted route (its line's process, cycle and consumables) or why it is not costed. */
  joints: Array<{
    id: string; process: string; routeProcess: string | null; operation: string | null; label: string; count: number;
    source: 'derived' | 'engineer'; enabled: boolean; componentId: string | null; featureIds: string[];
    lengthMm: number | null; throatMm: number | null; depthMm: number | null; areaMm2: number | null;
    weldMaterial: string | null; gas: string | null; position: string | null; wireDiameterMm: number | null; timeS: number | null;
    prep: boolean; cleanUp: boolean; cycleSec: number | null; consumablesCost: number | null; reason: string | null;
  }>;
  /**
   * Each Mechanical Assembly operation (press fit, snap fit, ...) and the time the fastening time table gives it (s per joint); null where the
   * table has none, so a joint of it is costed by the time set on it. Absent when the reference data could not be read.
   */
  operationTimes?: { operation: string; timeS: number | null }[];
  /** The weld consumables on the weld lines (summary currency), and the adhesive the bonds take (kg, reported: memory/Assembly gives no price). */
  consumablesCost: number;
  adhesiveKg: number;
  /** Every route: its total per assembly (summary currency) when complete, or why it is not a route for the assembly. */
  options: Array<{ route: string; label: string; complete: boolean; totalCost: number | null; reason: string | null }>;
}

export interface PartAssemblyBreakdown {
  /** The quoted route (part-assembly-route.ts PART_ASSEMBLY_ROUTES key) and its name; null when none could be built. */
  route: string | null;
  routeLabel: string | null;
  complete: boolean;
  /** Each component welded (a BOM child, or the part itself): its instances, one instance's mass and where it came from. */
  components: { id: string; name: string; quantity: number; massKg: number | null; massSource: 'weight' | 'volume' | null; maxDimensionMm: number | null }[];
  /** The finished weldment's mass (kg; null when a component has none), the plate thickness a weld without one takes, and the material. */
  weldmentMassKg: number | null;
  thicknessMm: number | null;
  thicknessSource: string;
  material: string | null;
  cutCodeFamily: string | null;
  /** Every weld of the weld table, with what it came to on the quoted route (its line's process, cycle and wire) or why it is not costed. */
  welds: {
    id: string; process: string; routeProcess: string | null; operation: string; feature: string; label: string; count: number | null;
    lengthMm: number | null; sizeMm: number | null; thicknessMm: number | null; areaMm2: number | null; depthMm: number | null;
    bevel: boolean; grind: boolean; finishGrind: boolean; wireBrush: boolean; enabled: boolean;
    cycleSec: number | null; wireKg: number | null; reason: string | null;
  }[];
  /** The MIG wire on the weld lines (summary currency). */
  wireCost: number;
  /** Every route: its total per weldment (summary currency) when complete, or why it is not a route for the weldment. */
  options: { route: string; label: string; complete: boolean; totalCost: number | null; reason: string | null }[];
}

/** A hydroformed part's Cost Summary section (costing/hydroforming). Lengths in mm, areas in mm², masses in kg, money in the summary's currency. */
export interface HydroformingBreakdown {
  /** The quoted route (hydroforming-route.ts HYDROFORMING_ROUTES key: deep-draw, fluid-cell) and its name. */
  route: string;
  routeLabel: string;
  /** Memory's rule: depth over width against fluidCellFormingRatioThreshold, and the route it gives. */
  rule: { route: string; ratio: number; depthMm: number; widthMm: number; threshold: number; basis: string };
  draws: number;
  drawRatiosPct: number[];
  blank: { method: string; areaMm2: number; addendumMm: number; massKg: number };
  nest: { method: string; partsPerSheet: number; utilizationPct: number; sheetLengthMm: number; sheetWidthMm: number } | null;
  press: { name: string; formingCycleTimeS: number } | null;
  /** Fluid Cell: the parts formed a cycle, the Cost Guide's ask (null: the data's default) and how many fit the tray; null on Deep Draw. */
  partsPerTray: { value: number; requested: number | null; max: number | null } | null;
  handAdjustingLengthMm: number;
  throwPadAreaMm2: number;
  cappingTools: number;
  /** Every hole is pierced with the blank (memory's Offline Blank); inFormedWalls of them go through a wall the forming then shapes. */
  holes: { pierced: number; inFormedWalls: number };
  intensifier: boolean;
  complete: boolean;
  options: { route: string; label: string; complete: boolean; totalCost: number | null; reason: string | null }[];
}

/** A roll formed part's Cost Summary section (costing/roll-forming). Lengths in mm, masses in kg, speeds in mm/s, money in the summary's currency. */
export interface RollFormingBreakdown {
  /** The quoted route (roll-forming-route.ts ROLL_FORMING_ROUTES key: scissor, blade) and its name. */
  route: string;
  routeLabel: string;
  /** Memory's cut-off rule: a closed section by blade, an open one by scissor (or cutOffOperationType when the data sets one). */
  rule: { route: string; closed: boolean; basis: string };
  section: {
    heightMm: number; widthMm: number; closed: boolean; bends: number; curveRadiusMm: number | null;
    /** A closed section's outside sizes (a round tube's diameter) and wall; null for an open section. */
    tube: { outerDiameterMm: number | null; outerWidthMm: number | null; outerHeightMm: number | null; wallMm: number | null } | null;
    /** Bends modelled with no radius, priced at the material's minimum bend radius (minBendRadii x t), and how much that changes the strip (mm, negative when narrower); null when none is. */
    sharpBends: { count: number; pricedRadiusMm: number | null; stripChangeMm: number; basis: string } | null;
  };
  /** Where the material's price per kg was read (the group's cost_usa, or in India another group's cost_india of the same material). */
  materialPriceSource: string | null;
  /** The strip a part uses: its width (the section's stretch-out), the part and the feed (the part plus the slug), and their masses. */
  strip: { widthMm: number; measuredWidthMm: number; thicknessMm: number; lengthMm: number; feedLengthMm: number; slugMm: number; massKg: number; partMassKg: number };
  /**
   * The roll stations on the chosen mill: each level's passes (its largest angle in passes of degreesPerPass: rollFormingLiftAngle, or less
   * when governedBy 'flange length', the longest flange the level carries over the mill's stand spacing), the lead-in and finishing passes,
   * the rule's total and the Cost Guide's (override).
   */
  stations: {
    forming: number; leadIn: number; finishing: number; rule: number; total: number; override: number | null; panel: boolean; levelSource: string;
    /** How the carried flanges were found: 'open strip', 'closed section', 'tube' or 'not measured'. */
    flangeSource: string;
    /** The chosen mill's stand spacing (horizontal center length, mm); null with no mill. */
    standSpacingMm: number | null;
    /**
     * The groups of bends within distanceBetweenGroupBendsMax of each other (bend indices across the strip): a rib (its turns cancel) is formed
     * as one unit at its inner bend's level and carries only its span; any other group is formed as flanges. directionsMeasured false: no
     * bend direction was measured, so no group can be found a rib.
     */
    groups: { firstBend: number; lastBend: number; rib: boolean; level: number | null; spanMm: number | null; signedTurnDeg: number | null }[];
    directionsMeasured: boolean;
    levels: { level: number; bends: number; maxAngleDeg: number; flangeCarriedMm: number | null; passes: number; degreesPerPass: number; governedBy: 'lift angle' | 'flange length' }[];
  };
  mill: { name: string; stands: number | null; shaftDiameterMm: number | null; type: string | null; curveUnit: boolean; requiredShaftMm: number | null } | null;
  /** The line's speed, the limit that sets it, and every limit. */
  lineSpeed: { mmPerS: number; limiting: string | null; multiplier: number; speedsTried: number; caps: { name: string; mmPerS: number }[] } | null;
  /** The coil: its mass, the parts it makes, the change (by coilSetupMethod: threading, end weld or an accumulator) and its share of a part (s). */
  coil: { massKg: number; partsPerCoil: number; changeTimeS: number; perPartS: number; method: string; setupMethod: string } | null;
  dieSharpeningPerPartS: number;
  flattener: { needed: boolean; reason: string };
  /** The features punched in the flat strip (a die station per kind) and those that are No Cost Features, with why. */
  punching: { dieStations: string[]; punched: number; notPunched: { featureType: string; count: number; reason: string }[]; minHoleMm: number | null } | null;
  welding: { process: string; machine: string | null; source: 'rule' | 'cost guide' } | null;
  forcesKn: { punch: number | null; cutOff: number | null };
  feasible: boolean;
  complete: boolean;
  /** Both routes: the total per part (summary currency) when complete, or why not. */
  options: { route: string; label: string; complete: boolean; totalCost: number | null; reason: string | null }[];
}

/** A board value and where it came from: the board files, the 3D model, the Cost Guide, the reference default, or derived. */
export interface PcbFactDto<T> { value: T; basis: 'board_files' | 'cad_model' | 'cost_guide' | 'reference_default' | 'derived'; source: string }

export interface PcbBreakdown {
  /** The quoted route (pcb-route.ts PCB_ROUTES key) and its name; null when no route could be built. */
  route: string | null;
  routeLabel: string | null;
  board: {
    lengthMm: PcbFactDto<number>; widthMm: PcbFactDto<number>; areaMm2: PcbFactDto<number>; thicknessMm: PcbFactDto<number>; layers: PcbFactDto<number>;
    outerCopperOz: PcbFactDto<number>; innerCopperOz: PcbFactDto<number> | null; finish: PcbFactDto<string>;
    soldermaskSides: PcbFactDto<number>; silkscreenSides: PcbFactDto<number>; testPoints: PcbFactDto<number> | null;
    holes: Array<{ diameterMm: number; plated: boolean; count: number }>;
    holesSource: string;
  };
  finishLabel: string;
  /** The layer build-up (tblLayerMaterialType, tblDielectricThickness). */
  stackup: { sequence: string[]; cores: number; foils: number; innerCores: number; prepregSpaces: number; coreDielectricMm: number | null; laminated: boolean } | null;
  /** The boards one working panel carries, through the array. */
  nest: { boardsPerPanel: number; arraysPerPanel: number; boardsPerArray: number; panelMm: number[]; utilization: number; note: string } | null;
  /** The laminates the board takes (per square metre) and how many of each. */
  materials: Array<{ name: string; count: number; usdPerM2: number; detail: string }>;
  /** The finishes the board does not specify, priced beside it on the quoted route (summary currency), or why not. */
  finishOptions: Array<{ finish: string; label: string; totalCost: number | null; reason: string | null }>;
  complete: boolean;
  /** Every route: the total per board (summary currency) when complete, or why it is not a route for the board. */
  options: Array<{ route: string; label: string; complete: boolean; totalCost: number | null; reason: string | null }>;
  /** The board's assembly (pcb-assembly.ts): whether it is included and why, the processes included, the counts it is priced from and the choices made. */
  assembly: PcbAssemblyBreakdown | null;
}

export interface PcbAssemblyBreakdown {
  included: boolean;
  /** The Cost Guide's setting: auto (included when the board has parts to place or BOM children), include, or bare (the board only). */
  mode: 'auto' | 'include' | 'bare';
  basis: string;
  /** "Processes included": each group (Bare board fab, SMT top, SMT bottom, THT, Test, Depanel) with its steps, decided automatically or set by the user. */
  processes: Array<{ group: string; steps: string[]; basis: 'auto' | 'user' }>;
  counts: { placements: number; placementsTop: number; placementsBottom: number; feeders: number; sides: string[]; thtParts: number; joints: number; nets: number | null; bomComponents: number };
  /** The SMT line: the placers it runs in series (the cheapest line of 1 to the most a line study runs) and its takt per board (s). */
  smtLine: { placers: number; maxPlacers: number; taktSec: number } | null;
  /** Through-hole soldering: the method quoted and each method's cost per board (summary currency), or why it cannot. */
  thtSolder: { chosen: string | null; basis: 'auto' | 'user'; options: Array<{ key: string; label: string; costPerBoard: number | null; reason: string | null }> } | null;
  /** The assembly test: in-circuit (with its fixture) or flying probe, each per board over the job (summary currency), or why it cannot. */
  test: { chosen: string | null; basis: 'auto' | 'user'; options: Array<{ key: string; label: string; costPerBoard: number | null; reason: string | null }> } | null;
}

export interface RotoBlowBreakdown {
  /** The quoted route (roto-blow-route.ts ROTO_BLOW_ROUTES key: blow, roto) and its name. */
  route: string;
  routeLabel: string;
  /** The part's envelope across the parting plane (long, short) and along the pull (mm). */
  envelopeMm: number[];
  wallMm: number;
  /** The air the shell closes in (mm³). */
  insideVolumeMm3: number;
  partingLineMm: number | null;
  spouts: Array<{ id: string; diameterMm: number }>;
  /** Parts per shot (blow: cavities x stations) or per carousel arm (roto); null when no machine takes the part. */
  partsPerCycle: number | null;
  coolingTimeS: number | null;
  materialMassKg: number;
  partMassKg: number;
  /** Every feature's operation on the quoted route (roto-blow-features.ts) and why. */
  features: Array<{ id: string; featureType: string; operation: string; process: string; reason: string }>;
  complete: boolean;
  /** Both routes: the total per part (summary currency) when complete, or why it is not a route for the part. */
  options: Array<{ route: string; label: string; complete: boolean; totalCost: number | null; reason: string | null }>;
}

export interface BarTubeBreakdown {
  /** The quoted route (bar-tube-route.ts BAR_TUBE_ROUTES key) and its name. */
  route: string;
  routeLabel: string;
  /** The stock as the cad-engine measured it (bar_tube/feature_extractor.py): its form and section. */
  stockForm: string;
  sectionWidthMm: number;
  sectionHeightMm: number;
  wallMm: number | null;
  sectionAreaMm2: number;
  developedLengthMm: number;
  partsPerStock: number | null;
  /** The stock bought per part (its share of a stock length) and the part's own mass. */
  materialMassKg: number;
  partMassKg: number;
  /** USD/kg of the stock form at the location (material_stock_prices), and why the stock is not costed when it is not. */
  stockPricePerKg: number | null;
  stockMissing: string | null;
  bends: Array<{ clrMm: number; angleDeg: number }>;
  holeCount: number;
  openingCount: number;
  ends: Array<{ end: string; variant: string; cutAngleDeg: number | null }>;
  forms: Array<{ end: string; variant: string }>;
  /** Each bend's method (the cheapest that can make it), its tool key (rotary draw) and whether it needs a mandrel; why when no method can. */
  bendPlan: Array<{ index: number; clrMm: number; angleDeg: number; method: string | null; toolKey: string | null; mandrel: boolean; reason: string | null }>;
  /** A part cut from plate: its thickness and blank. */
  plate: { thicknessMm: number; blankLengthMm: number; blankWidthMm: number; cutLengthMm: number } | null;
  complete: boolean;
  /** Every route: its total per part (summary currency) when complete, or why it is not a route for the part. */
  options: Array<{ route: string; label: string; complete: boolean; totalCost: number | null; reason: string | null }>;
}

export interface MultiSpindleBreakdown {
  /** The quoted route (multi-spindle-route.ts MULTI_SPINDLE_ROUTES key: 6, 8, twin) and its name. */
  route: string;
  routeLabel: string;
  /** The machine the route runs on and its spindles; its cycle is the slowest station plus the index (s). */
  machineName: string | null;
  spindles: number;
  cycleSec: number | null;
  indexSec: number | null;
  /** Every station in order (the back-work ones last): its operations, each on its slide, and its time; the slowest sets the cycle. */
  stations: Array<{ spindle: number; backWork: boolean; seconds: number; slowest: boolean; operations: Array<{ name: string; slide: string; seconds: number }> }>;
  /** The operations split across stations, and why (tblMultiSpindleOpSplitting). */
  splits: string[];
  /** The bar (tblPreferredSizes inch sizes in USA, metric elsewhere): its form, size and the table's name for it, what the part needed. */
  bar: {
    form: string; sizeMm: number; sizeLabel: string; unitSystem: string; snapped: boolean; requiredMm: number; allowancePerSideMm: number;
    partingWidthMm: number; facingStockMm: number; lengthPerPartMm: number; barLengthMm: number; remnantMm: number;
  };
  partsPerBar: number | null;
  /** The bar bought per part (its share of a whole bar) and the part's own mass. */
  materialMassKg: number | null;
  partMassKg: number | null;
  /** USD/kg of the bar form at the location (material_stock_prices), and why the bar is not costed when it is not. */
  stockPricePerKg: number | null;
  stockMissing: string | null;
  complete: boolean;
  /** Every route: its total per part (summary currency) when its machine fits, or why it is not a route for the part. */
  options: Array<{ route: string; label: string; complete: boolean; totalCost: number | null; reason: string | null }>;
}

/**
 * A machined part's stock section of the Cost Summary (costing/stock, costing/stock-machining): the stock bought for it and, for a Stock
 * Machining part, the band saw that cuts it to pieces, before the Machining route cuts the part. A part of any other Process buys the same
 * stock; its sawing is not costed, and sawMissing says so. Lengths in mm, masses in kg, times in s, money in the summary's currency.
 */
export interface StockMachiningBreakdown {
  /** The form the part's shape asks for (stock-selection.ts autoStockForm), and why. */
  rule: { form: string; basis: string };
  /** The stock the quote prices; null when no form holds the part. */
  stock: {
    form: string;
    sizeLabel: string;
    /**
     * The section as bought, and what the part needed before the size snapped to a preferred one. a: a bar's diameter, width across flats,
     * side or width, a plate's thickness, a tube's outside diameter. b: a rectangular bar's height, a tube's bore; null otherwise.
     */
    boughtAMm: number; boughtBMm: number | null; requiredAMm: number; requiredBMm: number | null;
    /** The stock left on each side of the section, and faced off each end. */
    allowancePerSideMm: number; endAllowanceMm: number;
    snapped: boolean;
    /** The preferred sizes the stock is bought in: US (inch) or metric. */
    unitSystem: string;
    /** The piece cut for one part, which the machine starts from. A bar's piece has a length only. */
    piece: { lengthMm: number; widthMm: number | null; thicknessMm: number | null };
    /** The stock lost between two parts, and what cuts it: the band saw's kerf, or a bar-fed lathe's parting tool. */
    cutWidthMm: number; cutOff: 'saw' | 'parting';
    /** The parts one bar or plate makes, the bars or plates the batch needs, and the stock as bought (a plate has a width). */
    partsPerStock: number; stocksForBatch: number; stockLengthMm: number; stockWidthMm: number | null;
    /** A plate cut to the blank, when the blank is larger than the standard plate. */
    virtualPlate: boolean;
    /** The end of a bar that makes no part; null for plate. */
    barEndMm: number | null;
    utilizationPct: number;
    /** The stock bought per part (the piece's share of a whole bar or plate), the piece, and the finished part; null without a density. */
    purchasedKg: number | null; pieceKg: number | null; partKg: number | null;
  } | null;
  /** Why the chosen stock is not the rule's or the Cost Guide's form, when it is not. */
  fallback: string | null;
  /** Every form: its stock with what it costs a part (the stock bought, and its sawing when the saw is costed), or why it is not offered. */
  options: { form: string; sizeLabel: string | null; unavailable: string | null; materialCost: number | null; sawCost: number | null; chosen: boolean }[];
  /**
   * How a part cut from PLATE is separated from the plate and roughed out (costing/stock/plate-roughing.ts): the technique the quote
   * prices and every other beside it. Present only for plate stock on a mill's route: bar stock has one technique, and no choice.
   */
  roughing?: {
    /** The quoted technique (all_bulk_milling, perimeter_milling_dropoff, plate_cutting_dropoff) and its name. */
    technique: string;
    label: string;
    /** Whether the Cost Guide set it (scenario key stockRoughingTechnique), or it is the data's defaultRoughingTechnique. */
    source: 'cost_guide' | 'default';
    defaultTechnique: string;
    /** Why the technique asked for is not the quoted one, when it is not. */
    fallback: string | null;
    /** Every technique: what it costs a part, or why it cannot be used. */
    options: {
      technique: string;
      label: string;
      chosen: boolean;
      unavailable: string | null;
      /** The parts one plate makes by the technique's nest, and the plate bought per part. */
      partsPerPlate: number | null;
      materialCost: number | null;
      /**
       * What separates the part from the plate: the Band Saw, the mill's Perimeter Milling, or a plate cutting process. Its machine and
       * that machine's HR Rates class (the mill's own cut names none: it runs on the mill that makes the part), its time per part (s)
       * and what it costs a part; `cost` is null where it is not costed (a saw the part's Process does not cost).
       */
      separation: { process: string; machineClass: string | null; machineName: string | null; cost: number | null; timeSec: number | null } | null;
      /** What is left round the part for the mill to remove in bulk (mm³): the technique's piece less the part and what its features remove. */
      bulkVolumeMm3: number | null;
      /** Plate Cutting with Drop-off: every cutting process with its own nest, the plate and the cut it costs a part, or why it is not priced. */
      processes: {
        process: string; chosen: boolean; unavailable: string | null; machineClass: string | null; machineName: string | null; partsPerPlate: number | null;
        materialCost: number | null; cutCost: number | null;
      }[];
    }[];
  };
  /** The saw that cuts the piece: its bundle (the bars cut at once, and what set it), the cutting rate and the cycle's parts. */
  saw: {
    machineName: string; bundleBars: number; bundleBasis: string; cuttingRateMm2Min: number;
    cutSec: number; feedSec: number; loadSec: number; unloadSec: number; cycleSec: number;
  } | null;
  /**
   * Why there is no saw: a bar-fed lathe parts the piece off, the part's Process costs no sawing (any but Stock Machining), a drop-off
   * roughing technique cuts the part out of the plate, or what keeps the saw from being costed. Null with a saw.
   */
  sawMissing: string | null;
  /** The chips sold back: whether the credit is on (enableScrapMaterialCredit, or the Cost Guide's), the material's Scrap Cost Percent, and the credit taken per part. */
  scrapCredit: { enabled: boolean; percent: number | null; credit: number };
  /** Where the part's envelope came from: the cad-engine's stock measurement, or its bounding box (an analysis made before the measurement). */
  partSource: 'measured' | 'bounding box';
  /** The part's faces left as the stock supplies them (the stock carries no allowance there), which the mill does not finish; and its two end faces, where the cuts lie. */
  asSuppliedFaceIds: { curvedWall: number[]; planarFace: number[] };
  endFaceIds: number[];
  /** The stock as the material record names it. */
  stockLabel: string | null;
  notes: string[];
}

export interface AdditiveBreakdown {
  /** The process group it is priced in: Additive Manufacturing or Rapid Prototyping (additive-domain.ts). */
  processGroup: string;
  /** The quoted route (an additive-domain.ts route key) and its name. */
  route: string;
  routeLabel: string;
  /** The build direction (+z, -z, +x, ...), set in the Cost Guide or the one of least support at the material's self-supporting angle. */
  buildDirection: string;
  buildDirectionSource: 'engineer' | 'least_support';
  selfSupportingDeg: number;
  buildHeightMm: number;
  footprintMm: number[];
  overhangAreaMm2: number;
  /** The supports' volume (the overhang's columns and, under a metal part, its support base). */
  supportVolumeMm3: number;
  plateContactAreaMm2: number;
  partsPerBuild: number | null;
  layers: number | null;
  materialMassKg: number;
  complete: boolean;
  /** Every route: its total per part (summary currency) when complete, or why it is not a route for the part. */
  options: Array<{ route: string; label: string; complete: boolean; totalCost: number | null; reason: string | null }>;
  /** Rapid Prototyping: each hole and void cleaning timed (size: a diameter in mm or a volume in mm³, as `measure` says). Empty for Additive Manufacturing. */
  cleaning: Array<{ id: string; type: string; label: string; measure: 'diameter' | 'volume'; size: number; depthMm: number; timeSec: number }>;
}

export interface CompositesBreakdown {
  /** The quoted route (composites-route.ts COMPOSITES_ROUTES key) and its name. */
  route: string;
  routeLabel: string;
  /** The laminate at its thickest (core excluded) and the cured ply thickness of the material it is divided by. */
  laminateMm: number;
  plyThicknessMm: number;
  /** From the thickness map, or the ply count set in the Cost Guide. */
  plySource: 'geometry' | 'scenario';
  plies: Array<{ index: number; areaMm2: number; perimeterMm: number; level: number }>;
  core: { areaMm2: number; perimeterMm: number; depthMm: number } | null;
  /** Parts sharing one autoclave cycle (a share of its length when the autoclave is shared). */
  partsPerLoad: number | null;
  /** Prepreg bought (m²) and the plies' mass (kg). */
  boughtAreaM2: number;
  plyMassKg: number;
  complete: boolean;
  /** Every route: its total per part (summary currency) when complete, or why it is not a route for the part. */
  options: Array<{ route: string; label: string; complete: boolean; totalCost: number | null; reason: string | null }>;
}

/** What the powder metal route decided: the green density the part is pressed to, the compaction, the fill and the sintering belt. */
export interface PowderMetalBreakdown {
  routeLabel: string;
  greenDensityKgM3: number;
  /** The powder's own green density, or the Cost Guide's. */
  greenDensitySource: 'material' | 'scenario';
  compactionPressureMpa: number;
  pressForceKn: number;
  fillHeightMm: number;
  compressionRatio: number;
  /** The sintering belt of the furnace chosen; null when no furnace takes the part. */
  belt: { speedMmPerMin: number; partsAcross: number; partsPerMetre: number } | null;
  /** False while a step no machine can do is a gap. */
  complete: boolean;
}

/** What the investment casting route decided: the wax tree every shared step is divided over, and the shell's dips. */
export interface InvestmentCastingBreakdown {
  patternsPerTree: number;
  layers: number;
  treeHeightMm: number;
  treeWidthMm: number;
  /** Trees the batch needs. */
  treesInBatch: number;
  primaryDips: number;
  backupDips: number;
  gatesPerPattern: number;
  /** The shell's drying time per tree (hours): lead time, not a cost line of the route. Null when it could not be calculated. */
  dryingHoursPerTree: number | null;
  /** False while a step no machine can do is a gap. */
  complete: boolean;
}

/** What the sand route decided: the moulding process and machine, the cavities per mould and the cores. */
export interface SandCastingBreakdown {
  mouldingProcess: string;
  mouldingMachine: string;
  cavities: number;
  coresMade: number;
  /** Cores too thin to cast: left solid and machined later. */
  coresLeftSolid: number;
  /** False while a step no machine can do is a gap. */
  complete: boolean;
  /** Where the part was measured: the casting worker's analysis of the exact solid, or the cad-engine. */
  measuredBy: 'casting analysis' | 'cad-engine';
  /** The designed gating system and risers, to draw around the part. */
  gating: SandGatingLayout;
  /** The moulding machine's flask (mm), to draw the mould (cope above the parting plane, drag below) around the part. */
  flask: { lengthMm: number; widthMm: number; heightMm: number };
}

export interface MachineChoiceDto {
  /** How the machine was chosen among the capable ones. */
  rule: string;
  /** What a machine had to meet to be capable. */
  criteria: string[];
  chosen: string | null;
  capableCount: number;
  /** Every machine of the class that was checked against the criteria. */
  checkedCount: number;
  /** The chosen machine first, then the next cheapest capable ones: at most 3. When none is capable, up to 3 rejected with the criteria they failed. */
  candidates: Array<{ name: string; status: 'chosen' | 'capable' | 'rejected'; perPartCost: number | null; reasons: string[] }>;
}

export interface SecondaryOptionDto {
  process: string;
  status: 'costed' | 'not_applicable' | 'gap';
  /** Cost per part in the summary currency; null when not costed. */
  costPerPart: number | null;
  reason: string;
  /** Named by the drawing (heat-treatment / surface-treatment callout). */
  fromDrawing: boolean;
  selected: boolean;
  /** The machine the cost was computed on (mhr_records); null when none is on file. */
  machineName: string | null;
  /** Cycle time per part in seconds; null when not costed. */
  cycleTimeSec: number | null;
  /** The price rests on a published figure or a stated rule that is not reference data (the reason and the cost trace name it). Absent for a reference-priced line. */
  provisional?: boolean;
}

export interface SecondaryOperationsDto {
  /** 'scenario': the engineer's saved choice; 'drawing': the drawing callouts (nothing saved yet). */
  source: 'scenario' | 'drawing';
  heat: SecondaryOptionDto[];
  surface: SecondaryOptionDto[];
  other: SecondaryOptionDto[];
  dataWarnings: string[];
}

export interface DieCastingProcessOptionDto {
  process: string;
  /** null when feasibility could not be decided (a measurement or reference row missing). */
  feasible: boolean | null;
  /** Why not feasible / undecided, or what was checked. */
  detail: string;
  /** Piece cost (material + every line) in the summary currency; null when the casting line is not costed. */
  pieceCost: number | null;
  /** Die tooling per part, converted to the summary currency; null when not amortised. */
  toolingPerPart: number | null;
  /** What the choice compares, on the choice basis (see DieCastingProcessChoiceDto.basis). */
  total: number | null;
}

export interface DieCastingProcessChoiceDto {
  chosen: string;
  /** 'user': Cost Guide; 'auto': cheapest feasible; 'none_feasible': no process is feasible (the first is shown). */
  chosenBy: 'user' | 'auto' | 'none_feasible';
  /** What `total` compares: piece + die tooling per part when every costed option
   *  has an amortised die, else piece cost alone for all. */
  basis: 'piece_and_tooling' | 'piece_only';
  options: DieCastingProcessOptionDto[];
}

export interface DieToolingDto {
  ok: boolean;
  reason: string | null;
  dieSizeMm: [number, number, number] | null;
  /** The machine clamping force the die borders were sized for; null for a gravity die. */
  pressForceKn: number | null;
  complexity: 'Simple' | 'Average' | 'Complex';
  featureCount: number;
  steelKg: number | null;
  steelUsd: number | null;
  designHr: number | null;
  machiningHr: number | null;
  assemblyHr: number | null;
  ejectorPins: number | null;
  ejectorPinsUsd: number | null;
  labourUsd: number | null;
  markupPct: number;
  dieCostUsd: number | null;
  shotsPerDie: number | null;
  diesRequired: number | null;
  totalToolingUsd: number | null;
  perPartUsd: number | null;
  trace: Array<{ label: string; value: string }>;
}

interface DieCastingBreakdown {
  cavityCount: number;
  // 'user': the Cost Guide cavity count; 'default': variables defaultNumCavities;
  // 'large_part': forced to one by largePartThreshold; 'unverified': the
  // requested count has no layout or could not be checked (the HPDC line carries a physicsGap).
  cavityConstrainedBy: 'user' | 'default' | 'large_part' | 'unverified';
  /** Every layoutNumCav cavity count. */
  cavityLayouts: number[];
  /** variables defaultNumCavities. */
  defaultCavityCount: number;
  /** Required clamp for every cavity (kN); null when not derivable. */
  requiredClampKn: number | null;
  /** Parts + overflow metal per shot (mm3); null when not derivable. */
  shotVolumeMm3: number | null;
  /** Metal per part (kg): the part itself, what is charged (part x Yield Loss
   *  Factor), what is melted (the part share of the shot) and what returns to
   *  the furnace (melted - part). Runner and biscuit are not in the shot. */
  metal: {
    partKg: number;
    chargedKg: number;
    yieldLossFactor: number | null;
    meltedKg: number | null;
    returnedKg: number | null;
  };
}

/** One mold layout priced on the press that holds it: the piece cost, the mold's cost per part, and their sum (USD). */
export interface CavityOption {
  cavityCount: number;
  machineName: string | null;
  clampMachineT: number;
  pieceCostUsd: number;
  moldCostPerPartUsd: number | null;
  costPerPartUsd: number;
  chosen: boolean;
}

export interface InjectionMoldingBreakdown {
  moldingSubtype: 'standard' | 'lsr' | 'insert' | 'overmold' | 'gas_assisted' | 'two_shot' | 'unscrewing';
  cavityCount: number;
  // 'user': the Cost Guide cavity count; 'default': the reference defaultNumCavities;
  // 'lowest_cost': the reference layout with the lowest cost per part, mold included (cavityOptions);
  // 'unverified': the press / clamp / layout check failed (the molding line carries a physicsGap).
  cavityConstrainedBy: 'clamp' | 'shot_capacity' | 'economic' | 'default' | 'user' | 'lowest_cost' | 'unverified';
  /** The reference mold layouts (layoutNumCav) a cavity count may take. */
  cavityLayouts: number[];
  /** With 'lowest_cost': each layout a press holds, at its cheapest press, cheapest first (the one costed is `chosen`). */
  cavityOptions?: CavityOption[];
  /** With 'default' where the layouts could have been compared: why they were not (no mold price, and what it lacks). */
  cavityNote?: string;
  /** The reference defaultNumCavities. */
  defaultCavityCount: number | null;
  runnerSystemType: 'hot' | 'cold';
  runnerScrapKg: number;
  gateType: string;
  undercutCount: number | null;
  partingComplexity: number | null;
  cycleTimeSec: number;           // Menges (thermoplastic) or Arrhenius (LSR)
  cavityCycleTimeSec: number;     // cycleTime / cavityCount
  costConfidence: number;         // 0.0–1.0

  // Clamp-force / shot sizing against the selected press, computed by the
  // engine with the reference clamp model (clamp-force.ts). Null when the
  // projected area, the material's reference clamp properties or the press
  // are not on file (clampTrace then says which).
  /** Projected area used for clamp force and tooling. */
  projectedAreaCm2?: number | null;
  /** Reference flow class of the material (flow length ratio thresholds). */
  flowClass?: 'easy' | 'medium' | 'hard' | null;
  /** Cavity pressure: adjusted injection pressure x the flow class's clamp-force percentage. */
  cavityPressureMpa?: number | null;
  /** The clamp calculation written out, or why it could not be made. */
  clampTrace?: string | null;
  /** Projected area x cavities x cavity pressure x clampForceSafetyFactor, tonnes. */
  clampRequiredT?: number | null;
  /** The selected machine's own real clamp tonnage (mhr_records / seed capability). */
  clampMachineT?: number | null;
  /** clampRequiredT / clampMachineT × 100. */
  clampUtilPct?: number | null;
  /** Required shot weight: shot weight per part x cavities x shotSizeSafetyFactor. */
  shotRequiredG?: number | null;
  /** The selected machine's own real shot capacity. */
  shotMachineG?: number | null;
  /** shotRequiredG / shotMachineG × 100. */
  shotUtilPct?: number | null;
}

export interface ToolingCostDto {
  moldClass: 'Class101' | 'Class102' | 'Class103' | 'Class104' | 'Class105';
  moldLifeShotRating: number;
  moldCostUsd: number;
  moldCostPerPartUsd: number;
  annualVolume: number;
  productionLifeYears: number;
  /** Real, itemized purchased-component BOM subtotal moldCostUsd is derived from (mold-tooling-engine.ts). */
  moldBomSubtotalUsd?: number;
  /** Real components this mold needs but with no fixable cost/qty on file (e.g. Ejector Pin). */
  moldMissingComponents?: string[];
  /** Design/machining/assembly hours to build one mold; priced into moldLabourCostUsd where a toolroom rate exists. */
  moldEstimatedDesignHrs?: number;
  moldEstimatedMachiningHrs?: number;
  moldEstimatedAssemblyHrs?: number;
  moldEstimatedAssemblyOperators?: number;
  /** Toolroom labour for one mold (hours x reference USA rates); null where no rate is on file for the location. */
  moldLabourCostUsd?: number | null;
  /** Shots one mold lasts (tblToolLife by material type, or the reference default). */
  moldToolLifeShots?: number;
  /** Molds the job wears out: ceil(lifetime shots / moldToolLifeShots). moldCostUsd covers all of them. */
  moldsRequired?: number;
  /** The mold base plate steel in one mold, USD (formula registry F-25). */
  moldBaseSteelUsd?: number;
  /** The cavity and core machining and their polish in one mold, USD (formula registry F-26). */
  moldCavityMachiningUsd?: number;
  moldPolishUsd?: number;
  /** The mold assembly extras in one mold, USD (formula registry F-27): the ejector pins (with their assembly), the sprue bushing and locating ring, the try-out. */
  moldEjectorSystemUsd?: number;
  moldSprueAndLocatingRingUsd?: number;
  moldTryoutUsd?: number;
  /** The slide and lifter blocks in one mold, USD (formula registry F-28): steel, machining and CMM inspection. */
  moldSideActionUsd?: number;
  /** The heat treatment of one mold's steel, USD (formula registry F-29): hardening the cavity, core and side-action steel, stress relief of the rest. */
  moldHeatTreatmentUsd?: number;
  /** The cooling lines of one mold, USD (formula registry F-30): drilling, hoses, fittings, manifolds. */
  moldCoolingUsd?: number;
  /** The rib inserts of one mold and their EDM, USD (formula registry F-31). */
  moldRibInsertUsd?: number;
  /** The hot drops of a hot-runner mold, USD (formula registry F-33): one per gate. */
  moldHotDropUsd?: number;
  /** The water baffles of one mold, USD (formula registry F-37): the baffles, their assembly and tapping. */
  moldBaffleUsd?: number;
  /** The tooling calculator's run (migration 1012): every input with its source and every formula with its value. */
  calculationTrace?: CalculationTraceStep[];
  /** The tooling calculator's name: a part's own field values are set by it (calculator_field_overrides). */
  calculatorName?: string;
}

/**
 * What the cost-summary endpoint returns: an engine result plus the costing
 * inputs it was computed at.
 *
 * Deliberately a separate type rather than a field on CostSummaryDto. The
 * engines (cost-engine, cost-machining-engine, cost-injection-molding-engine) build a
 * CostSummaryDto from parameters they are handed; they never perform input
 * resolution and have nothing truthful to put in this field. Only the service
 * entry point that called resolveCostingInputs does, so only it can widen an
 * engine result into a response — which is exactly what the type says.
 */
export interface CostSummaryResponseDto extends CostSummaryDto {
  resolvedInputs: ResolvedCostingInputsDto;
}
