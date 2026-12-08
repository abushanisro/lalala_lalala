/**
 * What a chat reads of a part beside its cost: the part machined from its near-net blank against the same part from stock, its
 * measured cycle times against their estimates, its inspection plan, and the setups of a route machine by machine. Each is the owning
 * service's own result, cut to what answers a question and worded for a model. Nothing is worked out here but counts and groups.
 *
 * The chat beside a part (cost-studio) and the copilot of the part's own page read the same functions, so the two say the same.
 * The tools' names and texts are here for the same reason; each chat adds how its own answers are shown.
 *
 * Pure: no service, no database.
 */
import { timeInWords } from '../../common/ai/time-units';

import { camTimeOf, DRAWING_PREFIX, isGeneratedProgram, type StoredNcProgram } from '../bom-items/costing/cam/cam-time';
import type { BlankCostComparison, StartingPieceQuote } from '../bom-items/costing/near-net/near-net-blank';
import type { TimeAccuracy, TimeAccuracyGroup } from '../bom-items/costing/shared/actuals/time-accuracy';
import type { GaugeVerdict } from '../bom-items/costing/shared/inspection/gauge-selection';
import type { RouteMachineSetups } from '../bom-items/dto/cost-breakdown.dto';
import type { BlankFace, BlankModelView } from '../bom-items/services/blank-model.service';
import type { ItemTimeActuals, MeasuredTime, TimeAccuracyReport } from '../bom-items/services/time-actuals.service';
import type { InspectionPlan, PlannedCheck } from '../inspection-plan/inspection-plan.service';

type Row = Record<string, unknown>;
/** How a chat writes money: as text in the currency the part is shown in, or the plain number where its figures are numbers. */
export type WriteMoney = (value: number) => string | number | null;

export const GET_BLANK_COMPARISON = 'get_blank_comparison';
export const GET_MEASURED_TIMES = 'get_measured_times';
export const GET_INSPECTION_PLAN = 'get_inspection_plan';

/** What each tool is and when it is called, as both chats describe it. Text of a request's cached start: change deliberately. */
export const PART_READ_DESCRIPTIONS = {
  [GET_BLANK_COMPARISON]:
    "The part machined from its near-net blank (a forging or a casting whose own CAD model is attached to the part) against the same part machined from stock, both priced by the cost engines now: the piece each starts from, the metal bought and machined off in kg, the material cost, the cost of the machining and what follows it, the minutes on the machines, the setups and the cost per part, and how the blank compares on each. `blank` says what the blank leaves on the part: how many of its faces are as the blank made them (not machined), carry stock to machine off, or bound a cut the blank does not have, each kind with an id (b1, b2, b3), the least, mean and greatest stock in mm, and how the blank's material is priced. When the part has no blank attached, or its blank could not be compared, it says so and gives the cost from stock. Call it when asked about a forging, a casting, a near-net blank, machining stock or allowance, how much metal is removed, or what machining from the forging saves.",
  [GET_MEASURED_TIMES]:
    "The measured cycle times of the part's operations against their estimates: each applied operation with its estimate, its latest measurement (the time, where it came from: a time study, the machine's log, an operator's report or a CAM simulation, the date and the shop machine) and how far the estimate is from it in percent (above zero: the estimate is longer than the part took); how close the estimates of this part were over all its measurements; and the same over every measured part of the organization, by machine class and by operation; and the part's CAM times (camTimes): each NC program, the shop's own, generated from the 3D model or planned from the 2D drawing, with the time the CAM simulation gave it and whether those programs set the machining cost. Every time is written in its unit already. Call it when asked about estimated against actual times, how accurate the cycle times are, what was measured on the shop floor, or the CAM or simulated times. An accuracy is only what measurements show: where none is recorded it says so, and no accuracy figure may then be stated.",
  [GET_INSPECTION_PLAN]:
    "The part's inspection plan: for every tolerance its features carry (entered by a person, set by the tolerance policy, or read from the model or the drawing), the measuring instrument that checks it, chosen from the instrument catalogue by the gauge rule (an instrument ten times finer than the tolerance; four times finer with a gauge study). The checks are grouped, each group with an id (i1, i2, ...): the features, what is required of them, the instrument, its accuracy in micrometres at the feature's size, the ratio of the tolerance to that accuracy, the verdict (recommended; review: to be proven by a gauge study; none: no instrument on file is fine enough; not_covered: no instrument measures this kind) and the reason; then the instruments the plan needs and the rule with its source. Call it when asked about gauges, inspection, measuring instruments, a CMM, or how a tolerance is checked. It chooses and explains an instrument; it prices nothing.",
} as const;

// ---------------------------------------------------------------------------------------------------------------- setups by machine

/** A route's setups, and its machines in the order they work with the setups each takes (a route over two mills gives both). */
export function setupsOf(route: { setupCount?: number | null; setupsByMachine?: readonly RouteMachineSetups[] | null }): { setups?: number; setupsByMachine?: { machine: string; setups: number }[] } {
  const setups = typeof route.setupCount === 'number' && Number.isFinite(route.setupCount) ? route.setupCount : null;
  const machines = (route.setupsByMachine ?? []).filter(m => Number.isFinite(m.setups)).map(m => ({ machine: m.label || m.machineClass, setups: m.setups }));
  return { ...(setups !== null ? { setups } : {}), ...(machines.length > 0 ? { setupsByMachine: machines } : {}) };
}

// ---------------------------------------------------------------------------------------------------------------- the near-net blank

/** The part's faces of one kind, by what the blank leaves there: what a list entry lights up. */
export interface BlankFaceGroup { id: string; state: BlankFace['state']; what: string; faces: number[] }

/** The kinds in the order they are numbered: b1 is always the faces left as the blank made them, whether or not the part has any. */
const BLANK_STATES: readonly { state: BlankFace['state']; what: string }[] = [
  { state: 'as_supplied', what: 'Left as the blank made them: not machined' },
  { state: 'allowance', what: 'Carry stock: machined down to size' },
  { state: 'cut_from_solid', what: 'Bound a cut the blank does not have: cut from solid metal' },
  { state: 'not_read', what: 'Could not be read against the blank: planned as machined' },
];

/** The part's faces by what its blank leaves there, each kind that has faces with its id. Empty when the blank's comparison is not usable. */
export function blankFaceGroups(view: Pick<BlankModelView, 'comparison'> | null | undefined): BlankFaceGroup[] {
  const comparison = view?.comparison;
  if (!comparison?.aligned || !Array.isArray(comparison.faces)) return [];
  const faces = comparison.faces;
  return BLANK_STATES.map(({ state, what }, index) => ({ id: `b${index + 1}`, state, what, faces: faces.filter(f => f.state === state).map(f => f.face_id).filter(id => Number.isInteger(id)) }))
    .filter(group => group.faces.length > 0);
}

const round = (value: number, digits: number): number => Math.round(value * 10 ** digits) / 10 ** digits;
const cm3 = (mm3: number): number => round(mm3 / 1000, 2);

/** One side of the comparison as a chat states it. */
function pieceForModel(piece: StartingPieceQuote, money: WriteMoney): Row {
  return {
    startsFrom: piece.startsFrom, boughtKg: piece.boughtKg, machinedOffKg: piece.removedKg, material: money(piece.materialCost),
    machiningAndWhatFollows: money(piece.processCost), timeOnTheMachines: timeInWords(piece.cycleTimeMin * 60), ...(piece.setups !== null ? { setups: piece.setups } : {}), costPerPart: money(piece.totalCost),
  };
}

/** A difference said in words, so that a figure below zero is never read as a saving: "$3.20 less from the blank". */
function fromTheBlank(saving: number | null, write: (value: number) => string): string | null {
  if (saving === null || !Number.isFinite(saving)) return null;
  return saving > 0 ? `${write(saving)} less from the blank` : saving < 0 ? `${write(-saving)} more from the blank` : 'the same';
}

const WHERE_A_BLANK_IS_ATTACHED = "A forging's or a casting's own STEP model is attached on the part's own page (Manufacturing Intelligence, the section \"Near-Net Blank\"); the part is then costed from it.";

/**
 * The comparison as a chat reads it. `attached` is the part's blank as it is kept: its file, and why it was not compared when it was
 * not. A part with no usable blank gives the cost from stock and says why. The kinds of face carry the ids of blankFaceGroups.
 */
export function blankComparisonForModel(comparison: BlankCostComparison, attached: Pick<BlankModelView, 'fileName' | 'comparison'> | null, money: WriteMoney): Row {
  const currency = comparison.currency ?? 'USD';
  const fromStock = pieceForModel(comparison.fromStock, money);
  if (!comparison.fromBlank || !comparison.blank) {
    const file = attached?.fileName ?? null;
    // Why the engine could not compare them, in its own words; its usual reason where it gave none.
    const said = attached?.comparison?.misalignment;
    const reason = typeof said === 'string' && said.trim() !== '' ? said : 'it is not in one coordinate frame with the part\'s own model, or the two could not be compared';
    return {
      hasBlank: file !== null, costedFromTheBlank: false, currency, fromStock,
      why: file === null
        ? 'The part has no blank model attached: it is costed from stock.'
        : `The part's blank model (${file}) could not be used: ${reason.replace(/\.$/, '')}. The part is costed from stock.`,
      note: file === null ? WHERE_A_BLANK_IS_ATTACHED : 'A blank exported in the same coordinate frame as the finished part is compared and costed. State no saving: none was computed.',
    };
  }
  const blank = comparison.blank, saving = comparison.saving;
  const written = (value: number): string => String(money(value));
  return {
    hasBlank: true, costedFromTheBlank: true, currency,
    unit: 'every cost is per part, without tooling; kg and times are for one part',
    fromBlank: pieceForModel(comparison.fromBlank, money), fromStock,
    ...(saving ? {
      theBlankAgainstStock: Object.fromEntries(Object.entries({
        costPerPart: fromTheBlank(saving.totalCost, written), material: fromTheBlank(saving.materialCost, written), machiningAndWhatFollows: fromTheBlank(saving.processCost, written),
        timeOnTheMachines: fromTheBlank(saving.cycleTimeMin, value => timeInWords(value * 60)), machinedOffKg: fromTheBlank(saving.removedKg, value => `${round(value, 3)} kg`),
      }).filter(([, value]) => value !== null)),
    } : {}),
    blank: {
      file: blank.fileName, blankVolumeCm3: cm3(blank.blankVolumeMm3), partVolumeCm3: cm3(blank.partVolumeMm3), machinedOffCm3: cm3(blank.removedVolumeMm3),
      faces: BLANK_STATES.map(({ state, what }, index) => ({ id: `b${index + 1}`, what, faces: { as_supplied: blank.faces.asSupplied, allowance: blank.faces.allowance, cut_from_solid: blank.faces.cutFromSolid, not_read: blank.faces.notRead }[state] }))
        .filter(kind => kind.faces > 0),
      ...(blank.allowanceMm ? { stockOnTheMachinedFacesMm: { least: round(blank.allowanceMm.min, 2), ...(blank.allowanceMm.mean !== null ? { mean: round(blank.allowanceMm.mean, 2) } : {}), greatest: round(blank.allowanceMm.max, 2) } } : {}),
      materialPricedAs: blank.priceBasis,
    },
    note: 'Both sides are the cost engines\' own costing of this part; the one difference between them is the piece the machine starts from. Each is on the route the engines recommend for it, which may not be the route the part\'s applied cost is on. Say how the blank\'s material is priced (materialPricedAs) when you state its cost.',
  };
}

// ---------------------------------------------------------------------------------------------------------------- measured times

const accuracyForModel = (a: TimeAccuracy): Row => ({
  measurements: a.measurements, meanDeviationPct: a.meanDeviationPct, meanSizeOfADeviationPct: a.meanAbsDeviationPct,
  estimatesWithin10Pct: a.within10Pct, estimatesWithin20Pct: a.within20Pct, estimatedSecondsInAll: a.estimatedSec, measuredSecondsInAll: a.actualSec,
});
const groupForModel = (group: TimeAccuracyGroup): Row => ({ of: group.key, ...accuracyForModel(group) });
const SOURCE_WORDS: Record<MeasuredTime['source'], string> = { time_study: 'a time study', machine_log: "the machine's log", operator_report: "an operator's report", cam_simulation: 'a CAM simulation' };
const MAX_ACCURACY_GROUPS = 12;

const WHERE_A_TIME_IS_RECORDED = "A measured time is recorded on the part's own page (Manufacturing Intelligence, the section \"Measured Times\"), against the operation it was measured on.";

const programFrom = (fileName: string): string => (fileName.startsWith(DRAWING_PREFIX)
  ? "planned from the part's 2D drawing (the part has no 3D model: an estimate from the drawing's sizes)"
  : isGeneratedProgram(fileName) ? "generated from the part's 3D model" : "the shop's own program, uploaded");

/**
 * The part's CAM times as a chat reads them: each NC program with where it came from and the time the CAD engine's motion model gave it
 * on its machine, and whether the machining cost is set by them. A CAM time is a simulation of the program, not a time measured on the
 * shop floor. Null when the part has no program.
 */
export function camTimesForModel(rows: readonly StoredNcProgram[]): Row | null {
  if (rows.length === 0) return null;
  const costedBy = camTimeOf(rows);
  return {
    programs: [...rows].sort((a, b) => a.file_name.localeCompare(b.file_name)).map(row => ({
      program: row.file_name, kind: row.kind, from: programFrom(row.file_name), ...(row.machine?.name ? { timedOn: row.machine.name } : {}),
      ...(typeof row.result?.total_s === 'number' && row.result.total_s > 0 ? { seconds: round(row.result.total_s, 1) } : { time: 'not timed' }),
      ...(row.result?.complete === false ? { complete: false } : {}),
      ...(typeof row.result?.generated?.unreachedPct === 'number' && row.result.generated.unreachedPct > 0 ? { materialNotReachedPct: round(row.result.generated.unreachedPct, 1) } : {}),
    })),
    setsTheMachiningCost: costedBy
      ? `Yes: the mill programs ${costedBy.programs.join(', ')} time the part's milling, drilling and tapping lines once its cost is applied (Apply on the part's page) after they were made.`
      : 'No: no complete, timed mill program, so the calculators time the machining.',
  };
}

/** The part's measured times as a chat reads them, with the study over every measured part of the organization (null when it was not read). */
export function measuredTimesForModel(part: ItemTimeActuals, study: TimeAccuracyReport | null, camPrograms: readonly StoredNcProgram[] = []): Row {
  const measuredHere = part.measurements.length;
  const measuredAnywhere = study?.overall?.measurements ?? 0;
  return {
    unit: 'times are for one part; deviationPct is (estimate - measured) / measured x 100: above zero the estimate is longer than the part took',
    operations: part.lines.map(line => ({
      operation: line.operation, ...(line.machineName ? { machine: line.machineName } : {}), estimatedSeconds: round(line.estimatedSec, 1),
      measured: line.measured
        ? {
          seconds: round(line.measured.actualSec, 1), from: SOURCE_WORDS[line.measured.source], on: line.measured.measuredOn,
          ...(line.measured.shopMachine ? { shopMachine: line.measured.shopMachine } : {}), ...(line.measured.partsMeasured ? { partsMeasured: line.measured.partsMeasured } : {}),
          ...(line.measured.note ? { note: line.measured.note } : {}),
        }
        : null,
      ...(line.deviationPct !== null ? { deviationPct: line.deviationPct } : {}), measurements: line.measurements,
    })),
    thisPart: part.accuracy ? accuracyForModel(part.accuracy) : null,
    camTimes: camTimesForModel(camPrograms) ?? "The part has no NC program: none uploaded, and none generated in its CAM tab (from the 3D model, or from the 2D drawing when there is no model). Opening the part's CAM tab generates them.",
    everyMeasuredPartOfTheOrganization: study?.overall
      ? {
        parts: study.parts, ...accuracyForModel(study.overall),
        byMachineClass: study.byMachineClass.slice(0, MAX_ACCURACY_GROUPS).map(groupForModel), byOperation: study.byOperation.slice(0, MAX_ACCURACY_GROUPS).map(groupForModel),
      }
      : null,
    note: measuredHere === 0 && measuredAnywhere === 0
      ? `No cycle time has been measured, of this part or of any other: how close the estimates are to the shop floor is not known yet. State no accuracy figure and no percentage. ${WHERE_A_TIME_IS_RECORDED}`
      : measuredHere === 0
        ? `No cycle time of this part has been measured. The accuracy given is of the organization's other measured parts, not of this one. ${WHERE_A_TIME_IS_RECORDED}`
        : `Every accuracy figure here is of the measurements on record and of nothing else: say how many measurements it rests on. ${WHERE_A_TIME_IS_RECORDED}`,
  };
}

// ---------------------------------------------------------------------------------------------------------------- the inspection plan

/** Checks of one kind that came to one instrument: what a list entry is about, with the faces of its features. */
export interface InspectionGroup {
  id: string;
  features: string;
  count: number;
  required: string;
  /** Where the requirement was read. */
  from: string;
  instrument: string | null;
  /** The instrument's accuracy at the features' sizes (the coarsest of them), micrometres. */
  accuracyUm: number | null;
  /** The tolerance over that accuracy (the least of them). */
  ratio: number | null;
  verdict: GaugeVerdict;
  why: string;
  source: string | null;
  /** The faces of each feature, for the 3D model. */
  places: number[][];
}

const kindOf = (check: PlannedCheck): string => check.featureType.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').trim();

/** The plan's checks grouped by what is required and what checks it, numbered i1, i2, ... in the plan's own order. */
export function inspectionGroups(plan: Pick<InspectionPlan, 'checks'>): InspectionGroup[] {
  const groups = new Map<string, PlannedCheck[]>();
  for (const check of plan.checks) {
    const key = [check.featureType, check.category, check.value, check.unit, check.requirementSource, check.gauge.instrument ?? '', check.gauge.verdict].join('\u0000');
    groups.set(key, [...(groups.get(key) ?? []), check]);
  }
  return [...groups.values()].map((checks, index): InspectionGroup => {
    const first = checks[0];
    const accuracies = checks.map(c => c.gauge.accuracyUm).filter((v): v is number => typeof v === 'number');
    const ratios = checks.map(c => c.gauge.ratio).filter((v): v is number => typeof v === 'number');
    return {
      id: `i${index + 1}`, features: checks.length === 1 ? first.label : kindOf(first), count: checks.length,
      required: `${first.category} ${first.value} ${first.unit}`, from: first.requirementSource,
      instrument: first.gauge.instrument, accuracyUm: accuracies.length > 0 ? Math.max(...accuracies) : null, ratio: ratios.length > 0 ? Math.min(...ratios) : null,
      verdict: first.gauge.verdict, why: first.gauge.reason, source: first.gauge.source,
      places: checks.map(c => c.faceIds).filter(faces => faces.length > 0),
    };
  });
}

const WHERE_A_TOLERANCE_IS_ENTERED = "A tolerance is entered in the Tolerance Editor of the part's own page (Manufacturing Intelligence, the GD&T tab); the plan follows it.";

/** The inspection plan as a chat reads it: its groups (inspectionGroups), the instruments it needs, and the rule it was made by. */
export function inspectionPlanForModel(plan: InspectionPlan, groups: readonly InspectionGroup[]): Row {
  if (plan.missing) return { planned: false, why: plan.missing, note: 'Say that the plan could not be made and why. Name no instrument.' };
  if (plan.checks.length === 0) {
    return { planned: true, checks: [], note: `No tolerance is on the part's features (none entered, none from its tolerance policy, its model or its drawing), so there is nothing to choose an instrument for. Name no instrument. ${WHERE_A_TOLERANCE_IS_ENTERED}` };
  }
  return {
    planned: true,
    checks: groups.map(group => ({
      id: group.id, features: group.features, count: group.count, required: group.required, requirementFrom: group.from,
      instrument: group.instrument, ...(group.accuracyUm !== null ? { accuracyUm: group.accuracyUm } : {}), ...(group.ratio !== null ? { toleranceOverAccuracy: group.ratio } : {}),
      verdict: group.verdict, why: group.why, ...(group.source ? { source: group.source } : {}), placesInThe3DModel: group.places.length,
    })),
    instrumentsNeeded: plan.instruments.map(i => ({ instrument: i.instrument, checks: i.checks, ...(i.needsStudy > 0 ? { toBeProvenByAGaugeStudy: i.needsStudy } : {}) })),
    tolerances: { withARecommendedInstrument: plan.summary.recommended, toBeProvenByAGaugeStudy: plan.summary.review, withNoInstrumentFineEnough: plan.summary.none, ofAKindNoInstrumentMeasures: plan.summary.notCovered },
    ...(plan.rule ? { rule: { recommendedFromRatio: plan.rule.recommended, gaugeStudyFromRatio: plan.rule.review, basis: plan.rule.basis } } : {}),
    note: 'An instrument, an accuracy and a verdict are the plan\'s own: state none that is not here. The catalogue holds the instruments on file, each at the accuracy its maker publishes; it is not a list of what a shop owns.',
  };
}
