import {
  computeBoreCycle,
  computeDrillCycle,
  computeTapCycle,
  DRILL_DEPTH_TO_DIAMETER_RATIO,
  detectMaterialClass,
  workbookCycle,
  largestDrillMm,
  type MachiningWorkbookInput,
} from '../process/cost-machining-engine';
import { cuttingGroupOf } from '../../cam/cutting-group';
import {
  AP_MAX_MM,
  AP_SHARE,
  roughingDepthOfCutMm,
  widestRoughingEndMill,
} from '../../cam/planner-cutting-data';
import {
  runMachiningCalculator,
  type CalcRun,
  type CalcSeed,
  type MachiningCalculators,
  type PlannedRun,
} from '../calculators/machining-calculator';
import {
  calculationRef,
  graphFeatureRef,
  inputStep,
  MACHINING_REFERENCE_DOMAIN,
  resultStep,
  withSourceRef,
} from '../calculators/machining-source-refs';
import type {
  CalculationTraceStep,
  FeatureOp,
  SourceRef,
} from '../../../dto/cost-breakdown.dto';
import type { FeatureOccurrenceRef } from '../feature-occurrences';
import type { MaterialClass } from '../process/cost-machining-engine';
import { isTurnedDiameter, type StockExcess } from './stock-excess';
import type { StockFacing } from '../../stock/stock-facing';
import { holeAxes, holeUnder } from './countersunk-holes';

function drillOp(
  diamMm: number,
  depthMm: number,
  count: number,
  materialGrade: string | null | undefined,
  workbook: MachiningWorkbookInput | null,
  calculators: MachiningCalculators | null,
  occurrences?: readonly FeatureOccurrenceRef[],
): Pick<OperationLine, 'timeSec' | 'missing' | 'plan'> {
  const cycle = computeDrillCycle(
    diamMm,
    materialGrade,
    depthMm > 0 ? depthMm : undefined,
    workbook,
    calculators,
    count,
    occurrences,
  );
  const plan = cycle.plan ? { plan: [cycle.plan] } : {};
  return cycle.sec == null
    ? { timeSec: 0, missing: cycle.missing.join('; '), ...plan }
    : { timeSec: cycle.sec, ...plan };
}

function tapOp(
  spec: string | null | undefined,
  count: number,
  matClass: MaterialClass,
  pitchMm: number | undefined,
  depthMm: number | undefined,
  workbook: MachiningWorkbookInput | null,
  calculators: MachiningCalculators | null,
  occurrences?: readonly FeatureOccurrenceRef[],
): Pick<OperationLine, 'timeSec' | 'missing' | 'plan'> {
  if (!spec) return { timeSec: 0, missing: 'a thread size' };
  const cycle = computeTapCycle(
    {
      size: spec,
      count,
      pitchMm,
      depthMm: depthMm && depthMm > 0 ? depthMm : undefined,
      ...(occurrences?.length ? { occurrences } : {}),
    },
    matClass,
    workbook,
    calculators,
  );
  const plan = cycle.plan ? { plan: [cycle.plan] } : {};
  return cycle.sec == null
    ? { timeSec: 0, missing: cycle.missing.join('; '), ...plan }
    : { timeSec: cycle.sec, ...plan };
}

export interface MillingFinishingRow {
  toolDiameterMm: number;
  teeth: number;
  cuttingSpeedMPerMin: number;
  feedPerToothPerDiameter: number;
}

interface PocketFinishGroup {
  toolMm: number;
  floorMm2: number;
  wallMm2: number;
  pockets: number;
  occ: number[];
}

function pocketFinishGroups(
  occurrences: any[],
  standardToolMm: number,
): PocketFinishGroup[] | null {
  const groups = new Map<number, PocketFinishGroup>();
  for (const [i, o] of occurrences.entries()) {
    const [lengthMm, widthMm] = (
      Array.isArray(o.extents_mm) ? o.extents_mm.map(Number) : []
    ).sort((a: number, b: number) => b - a);
    if (!(lengthMm > 0 && widthMm > 0)) return null;
    const confined = o.width_confined !== false;
    const toolMm = confined
      ? Math.max(0.1, Math.min(standardToolMm, Math.floor(widthMm * 10) / 10))
      : standardToolMm;
    const floorMm2 = lengthMm * widthMm;
    const depthMm =
      o.depth_mm > 0 ? Number(o.depth_mm) : (o.material_removed_mm3 ?? 0) / floorMm2;
    const walledShare = typeof o.walled_fraction === 'number' ? o.walled_fraction : 1;
    const g = groups.get(toolMm) ?? {
      toolMm,
      floorMm2: 0,
      wallMm2: 0,
      pockets: 0,
      occ: [],
    };
    g.floorMm2 += floorMm2;
    if (!confined || widthMm > standardToolMm)
      g.wallMm2 += walledShare * 2 * (lengthMm + widthMm) * depthMm;
    g.pockets += 1;
    g.occ.push(i);
    groups.set(toolMm, g);
  }
  return [...groups.values()].sort((a, b) => b.toolMm - a.toolMm);
}

function cutterFor(
  widthMm: number,
  confined: boolean,
  standardToolMm: number,
  inPasses: boolean,
): number {
  const own = confined
    ? Math.max(0.1, Math.min(standardToolMm, Math.floor(widthMm * 10) / 10))
    : standardToolMm;
  return Math.max(
    own,
    widestRoughingEndMill(confined && inPasses ? widthMm / 2 : widthMm) ?? 0,
  );
}

interface CutGroup {
  lengthMm: number;
  widthMm: number;
  depthMm: number;
  depthSource: string;
  toolMm: number;
  cuts: number;
  occ: number[];
}

function cutGroups(
  occurrences: any[],
  size: (o: any) => {
    lengthMm: number;
    widthMm: number;
    depthMm: number;
    depthSource: string;
    confined: boolean;
  } | null,
  standardToolMm: number,
  inPasses: boolean,
): CutGroup[] | null {
  const groups = new Map<string, CutGroup>();
  for (const [i, o] of occurrences.entries()) {
    const z = size(o);
    if (!z || !(z.lengthMm > 0 && z.widthMm > 0 && z.depthMm > 0)) return null;
    const toolMm = cutterFor(z.widthMm, z.confined, standardToolMm, inPasses);
    const key = `${z.lengthMm}|${z.widthMm}|${z.depthMm}|${toolMm}`;
    const g = groups.get(key) ?? {
      lengthMm: z.lengthMm,
      widthMm: z.widthMm,
      depthMm: z.depthMm,
      depthSource: z.depthSource,
      toolMm,
      cuts: 0,
      occ: [],
    };
    g.cuts += 1;
    g.occ.push(i);
    groups.set(key, g);
  }
  return [...groups.values()];
}

function floorSize(o: any): {
  lengthMm: number;
  widthMm: number;
  depthMm: number;
  depthSource: string;
  confined: boolean;
} | null {
  const [lengthMm, widthMm] = (
    Array.isArray(o.extents_mm) ? o.extents_mm.map(Number) : []
  ).sort((a: number, b: number) => b - a);
  if (!(lengthMm > 0 && widthMm > 0)) return null;
  const measured = Number(o.depth_mm) > 0;
  const depthMm = measured
    ? Number(o.depth_mm)
    : Number(o.material_removed_mm3 ?? 0) / (lengthMm * widthMm);
  return {
    lengthMm,
    widthMm,
    depthMm,
    confined: o.width_confined !== false,
    depthSource: measured
      ? 'CAD: depth'
      : 'CAD: removed volume over the floor length x width (no measured depth)',
  };
}

function wallSlotSize(o: any): {
  lengthMm: number;
  widthMm: number;
  depthMm: number;
  depthSource: string;
  confined: boolean;
} | null {
  if (o.through_wall !== true) return null;
  const lengthMm = Number(o.length_mm);
  const widthMm = Number(o.width_mm);
  const depthMm = Number(o.depth_mm);
  return lengthMm > 0 && widthMm > 0 && depthMm > 0
    ? {
        lengthMm,
        widthMm,
        depthMm,
        depthSource: 'CAD: the thickness of the wall the slot goes through',
        confined: true,
      }
    : null;
}

function flatSize(o: any): {
  lengthMm: number;
  widthMm: number;
  depthMm: number;
  depthSource: string;
  confined: boolean;
} | null {
  const lengthMm = Number(o.length_mm);
  const widthMm = Number(o.width_mm);
  const depthMm = Number(o.depth_mm);
  return lengthMm > 0 && widthMm > 0 && depthMm > 0
    ? {
        lengthMm,
        widthMm,
        depthMm,
        depthSource: 'CAD: depth below the diameter',
        confined: false,
      }
    : null;
}

export function finishingTableSeed(
  matClass: MaterialClass,
  value: number,
  column: string,
  note = '',
): CalcSeed {
  const row = { MaterialClass: matClass };
  return {
    value,
    lookup: true,
    source: `tblMillingFinishing: ${matClass} ${column}${note}`,
    match: { table: 'tblMillingFinishing', row },
    ref: {
      kind: 'lookup',
      domain: MACHINING_REFERENCE_DOMAIN,
      table: 'tblMillingFinishing',
      column,
      row,
    },
  };
}

function machinabilityRef(
  name: string,
  base: CalcSeed,
  factor: number,
  value: number,
  unit: string,
): SourceRef {
  return calculationRef(name, [
    inputStep(`${name} (table)`, unit, base.value, base.source, base.ref),
    inputStep(
      'Machinability factor',
      null,
      factor,
      "The material's machinability rating over the mild-steel baseline of 75 (Raw Materials record)",
    ),
    resultStep(name, unit, value, `${name} (table) x Machinability factor`),
  ]);
}

export function cutterRunSeeds(
  finishing: MillingFinishingRow | null,
  matClass: MaterialClass,
  machinabilityFactor: number,
): Record<string, CalcSeed> {
  if (!finishing) return {};
  return {
    Teeth: finishingTableSeed(matClass, finishing.teeth, 'Teeth'),
    'Cutting Speed':
      machinabilityFactor === 1
        ? finishingTableSeed(
            matClass,
            finishing.cuttingSpeedMPerMin,
            'CuttingSpeedMPerMin',
            ` ${finishing.cuttingSpeedMPerMin} m/min x machinability factor ${machinabilityFactor}`,
          )
        : (() => {
            const seed = finishingTableSeed(
              matClass,
              finishing.cuttingSpeedMPerMin * machinabilityFactor,
              'CuttingSpeedMPerMin',
              ` ${finishing.cuttingSpeedMPerMin} m/min x machinability factor ${machinabilityFactor}`,
            );
            const base = finishingTableSeed(
              matClass,
              finishing.cuttingSpeedMPerMin,
              'CuttingSpeedMPerMin',
            );
            return {
              ...seed,
              ref: machinabilityRef(
                'Cutting Speed',
                base,
                machinabilityFactor,
                seed.value,
                'm/min',
              ),
            };
          })(),
    'Feed per Tooth per Diameter': finishingTableSeed(
      matClass,
      finishing.feedPerToothPerDiameter,
      'FeedPerToothPerDiameter',
    ),
  };
}

export function stockFacingSeeds(facing: StockFacing): Record<string, CalcSeed> {
  const from = `Stock: ${facing.basis}`;
  const faced = (field: string, unit: string | null, value: number): CalcSeed => ({
    value,
    source: from,
    ref: calculationRef(`Facing: ${field}`, [
      inputStep(
        'The stock piece faced',
        null,
        facing.basis,
        'The stock chosen for the part (the stock model: its size, and the part inside it)',
      ),
      resultStep(
        field,
        unit,
        value,
        `${field} of the piece's faces faced down to the part`,
      ),
    ]),
  });
  return {
    'Face Length': faced('Face Length', 'mm', facing.lengthMm),
    'Face Width': faced('Face Width', 'mm', facing.widthMm),
    'Stock Depth': faced('Stock Depth', 'mm', facing.depthMm),
    Faces: faced('Faces', null, facing.faces),
  };
}

export function removalRateSeed(
  matClass: MaterialClass,
  removalRateMm3PerMin: number,
  machinabilityFactor: number,
): CalcSeed {
  const row = { MaterialClass: matClass };
  const tableRef: SourceRef = {
    kind: 'lookup',
    domain: MACHINING_REFERENCE_DOMAIN,
    table: 'tblMillingRemovalRate',
    column: 'RemovalRateMm3PerMin',
    row,
  };
  const value = removalRateMm3PerMin * machinabilityFactor;
  return {
    value,
    lookup: true,
    source: `tblMillingRemovalRate: ${matClass} ${removalRateMm3PerMin} mm^3/min x machinability factor ${machinabilityFactor}`,
    match: { table: 'tblMillingRemovalRate', row },
    ref:
      machinabilityFactor === 1
        ? tableRef
        : machinabilityRef(
            'Material Removal Rate',
            {
              value: removalRateMm3PerMin,
              source: `tblMillingRemovalRate: ${matClass}`,
              ref: tableRef,
            },
            machinabilityFactor,
            value,
            'mm^3/min',
          ),
  };
}

export function meanStockDepthSeed(
  removedMm3: number,
  partAreaMm2: number | null | undefined,
): Record<string, CalcSeed> {
  if (!(removedMm3 > 0) || partAreaMm2 == null || !(partAreaMm2 > 0)) return {};
  const depth = Math.round((removedMm3 / partAreaMm2) * 1000) / 1000;
  return {
    'Mean Stock Depth': {
      value: depth,
      source: "The stock around the part over the part's surface area (CAD)",
      ref: calculationRef('Mean Stock Depth', [
        inputStep('Removed Volume', 'mm^3', removedMm3, 'The stock around the part'),
        inputStep(
          'Part surface area',
          'mm^2',
          partAreaMm2,
          "CAD: the part's surface area",
        ),
        resultStep('Mean Stock Depth', 'mm', depth, 'Removed Volume / Part surface area'),
      ]),
    },
  };
}

export const KEYWAY_MILLING = 'Obround Slot Milling';

interface KeywayGroup {
  lengthMm: number;
  widthMm: number;
  depthMm: number;
  keyways: number;
  lacks: string[];
  occ: number[];
}

function keywayGroups(
  occurrences: readonly { length_mm?: unknown; width_mm?: unknown; depth_mm?: unknown }[],
): KeywayGroup[] {
  const groups = new Map<string, KeywayGroup>();
  for (const [i, o] of occurrences.entries()) {
    const measured = {
      length: Number(o.length_mm),
      width: Number(o.width_mm),
      depth: Number(o.depth_mm),
    };
    const lacks = Object.entries(measured)
      .filter(([, mm]) => !(mm > 0))
      .map(([name]) => name);
    const key =
      lacks.length > 0
        ? `lacks ${lacks.join(' ')}`
        : `${measured.length}|${measured.width}|${measured.depth}`;
    const g = groups.get(key) ?? {
      lengthMm: measured.length,
      widthMm: measured.width,
      depthMm: measured.depth,
      keyways: 0,
      lacks,
      occ: [],
    };
    g.keyways += 1;
    g.occ.push(i);
    groups.set(key, g);
  }
  return [...groups.values()];
}

const listed = (names: readonly string[]): string =>
  names.join(', ').replace(/, ([^,]*)$/, ' and $1');

type TimedOp = Pick<
  OperationLine,
  'timeSec' | 'missing' | 'trace' | 'calculator' | 'plan'
>;

export const CONCAVE_FILLET_MILLING = 'Concave Fillet Milling';

interface EdgeLength {
  lengthMm: number;
  source: string;
  occ?: number;
}

const mm3dp = (v: number) => Math.round(v * 1000) / 1000;

export function toroidPath(
  o: any,
  majorDiameterMm: number,
  what: string,
): EdgeLength | null {
  const arc = Number(o?.path_length_mm);
  if (arc > 0) {
    const sweep = Number(o?.sweep_deg);
    return {
      lengthMm: mm3dp(arc),
      source: `CAD: the ${what}'s arc${sweep > 0 ? `, ${sweep} deg of its Ø${majorDiameterMm} mm major circle` : ''} (path_length_mm)`,
    };
  }
  if (majorDiameterMm > 0) {
    return {
      lengthMm: mm3dp(Math.PI * majorDiameterMm),
      source: `CAD: pi x Ø${majorDiameterMm} mm, the whole circle: the part was analysed before the arc was measured (geo_v89); re-analyse it for the real arc`,
    };
  }
  return null;
}

export function isConcaveToroidFillet(o: any, majorDiameterMm: number): boolean {
  return (
    o?.concave === true &&
    (Number(o?.path_length_mm) > 0 || o?.profile_deg != null || majorDiameterMm > 0)
  );
}

function edgeLengths(
  diameterMm: number,
  occurrences: readonly any[],
  n: number,
  what: 'chamfer' | 'round',
): (EdgeLength | null)[] {
  const circle = (o: any): EdgeLength | null =>
    what === 'round'
      ? toroidPath(o, diameterMm, 'round')
      : diameterMm > 0
        ? { lengthMm: mm3dp(Math.PI * diameterMm), source: `CAD: pi x Ø${diameterMm} mm` }
        : null;
  if (occurrences.length === 0) return Array.from({ length: n }, () => circle({}));
  return occurrences.map((o, occ) => {
    const round = circle(o);
    if (round) return { ...round, occ };
    const longest = Math.max(
      0,
      ...(Array.isArray(o?.extents_mm)
        ? o.extents_mm.map(Number).filter(Number.isFinite)
        : []),
    );
    return longest > 0
      ? { lengthMm: mm3dp(longest), source: "CAD: the edge face's longest extent", occ }
      : null;
  });
}

function combinedRuns(
  runs: readonly { label: string; run: TimedOp }[],
  lacks: readonly string[],
): TimedOp {
  const missing = [
    ...runs.flatMap((r) => (r.run.missing ? [r.run.missing] : [])),
    ...lacks,
  ];
  if (runs.length === 1 && lacks.length === 0) return runs[0]!.run;
  return {
    timeSec: runs.reduce((t, r) => t + r.run.timeSec, 0),
    ...(runs.length === 1 ? { trace: runs[0]!.run.trace } : {}),
    ...(runs[0]?.run.calculator ? { calculator: runs[0].run.calculator } : {}),
    plan: runs.flatMap((r) =>
      (r.run.plan ?? []).map((pl) => ({ ...pl, label: r.label })),
    ),
    ...(missing.length > 0 ? { missing: missing.join('; ') } : {}),
  };
}

export function toroidsWithoutArc(
  features: readonly unknown[] | null | undefined,
): number {
  let n = 0;
  for (const f of (features ?? []) as any[]) {
    const key = `${f?.feature_type}:${f?.variant}`;
    if (key !== 'Edge:round' && key !== 'Slot:groove' && key !== 'Ring:groove') continue;
    if (!(Number(f?.diameter_mm) > 0)) continue;
    for (const o of Array.isArray(f.occurrences) ? f.occurrences : [])
      if (!(Number(o?.path_length_mm) > 0)) n += 1;
  }
  return n;
}

function calcOp(
  calculators: MachiningCalculators | null,
  operation: string,
  seeds: Record<string, CalcSeed>,
): Pick<OperationLine, 'timeSec' | 'missing' | 'trace' | 'calculator' | 'plan'> {
  const run = runMachiningCalculator(calculators, operation, seeds);
  return {
    timeSec: run.sec ?? 0,
    trace: run.trace,
    plan: [{ operation, seeds }],
    ...(run.calculatorId
      ? {
          calculator: {
            id: run.calculatorId,
            version: run.calculatorVersion,
            lookups: run.lookups,
          },
        }
      : {}),
    ...(run.missing.length > 0 ? { missing: run.missing.join('; ') } : {}),
  };
}

export interface OperationLine {
  name: string;
  timeSec: number;
  source: 'feature' | 'fixed' | 'stock';
  cadFeatureType?: string;
  diameterMm?: number;
  count?: number;
  featureIds?: string[];
  faceIds?: number[];
  missing?: string;
  trace?: CalculationTraceStep[];
  calculator?: { id: string; version: number | null; lookups: CalcRun['lookups'] };
  plan?: PlannedRun[];
  timeFactor?: number;
  rows?: FeatureOp[];
}

const OP_ORDER: string[] = [
  'Facing',
  'Bulk Milling',
  'Fine Finish Milling',
  'Contouring',
  'Perimeter Milling',
  'Rough Milling',
  KEYWAY_MILLING,
  'Slot Milling',
  'Center Drilling',
  'Drilling',
  'Boring',
  'Ream',
  'Step Drilling',
  'Countersinking',
  'Chamfering',
  'Filleting',
  CONCAVE_FILLET_MILLING,
  'Groove Milling',
  'Tapping',
  'Deburr',
];

function opOrderIndex(name: string): number {
  const idx = OP_ORDER.findIndex((o) => name.startsWith(o));
  return idx >= 0 ? idx : OP_ORDER.length;
}

export interface SequenceOptions {
  matClass: MaterialClass;
  machinabilityFactor?: number;
  materialGrade?: string | null;
  workbook?: MachiningWorkbookInput | null;
  calculators?: MachiningCalculators | null;
  removalRateMm3PerMin?: number | null;
  finishing?: MillingFinishingRow | null;
  stockAround?: StockExcess | null;
  stockOps?: readonly OperationLine[];
  facing?: StockFacing | null;
}

export function buildOperationSequence(
  fgv2Features: unknown[] | null | undefined,
  options: SequenceOptions,
): OperationLine[] {
  const {
    matClass,
    machinabilityFactor = 1.0,
    materialGrade = null,
    workbook = null,
    calculators = null,
    removalRateMm3PerMin = null,
    finishing = null,
    stockAround = null,
    stockOps = [],
    facing = null,
  } = options;
  if (!Array.isArray(fgv2Features) || fgv2Features.length === 0) return [];
  const cuttingGroup = cuttingGroupOf(materialGrade);

  const ops: OperationLine[] = [];

  const mrrSeed: Record<string, CalcSeed> =
    removalRateMm3PerMin != null && removalRateMm3PerMin > 0
      ? {
          'Material Removal Rate': removalRateSeed(
            matClass,
            removalRateMm3PerMin,
            machinabilityFactor,
          ),
        }
      : {};
  const volumeOp = (operation: string, removedMm3: number, ref: SourceRef | undefined) =>
    calcOp(calculators, operation, {
      'Removed Volume': withSourceRef(
        { value: removedMm3, source: 'CAD: volume the features remove' },
        ref,
      ),
      ...mrrSeed,
    });
  const cutterRun = (): Record<string, CalcSeed> =>
    cutterRunSeeds(finishing, matClass, machinabilityFactor);
  const cutterSeeds = (
    toolMm: number,
    toolWhy: string,
    ref?: SourceRef,
  ): Record<string, CalcSeed> =>
    finishing
      ? {
          'Tool Diameter':
            toolMm === finishing.toolDiameterMm
              ? finishingTableSeed(matClass, toolMm, 'ToolDiameterMm')
              : withSourceRef({ value: toolMm, source: toolWhy }, ref),
          ...cutterRun(),
        }
      : {};
  const standardToolMm = finishing?.toolDiameterMm ?? Number.POSITIVE_INFINITY;
  const contourOp = (
    operation: string,
    wallMm2: number,
    surfaceMm2: number,
    faces: number,
    ref: SourceRef | undefined,
  ) =>
    calcOp(calculators, operation, {
      'Wall Area': withSourceRef(
        { value: wallMm2, source: 'CAD: area of the walls' },
        ref,
      ),
      'Surface Area': withSourceRef(
        { value: surfaceMm2, source: 'CAD: area of the free-form surfaces' },
        ref,
      ),
      Faces: withSourceRef({ value: faces, source: 'CAD: faces to contour' }, ref),
      ...cutterSeeds(standardToolMm, ''),
    });
  const faceFinishOp = (areaMm2: number, faces: number, ref: SourceRef | undefined) =>
    calcOp(calculators, 'Fine Finish Milling', {
      'Floor Area': withSourceRef(
        { value: areaMm2, source: 'CAD: area of the planar faces' },
        ref,
      ),
      'Wall Area': withSourceRef({ value: 0, source: 'A planar face has no wall' }, ref),
      Faces: withSourceRef({ value: faces, source: 'CAD: planar faces to finish' }, ref),
      ...cutterSeeds(standardToolMm, ''),
    });
  const pocketFinishOp = (g: PocketFinishGroup, ref: SourceRef | undefined) =>
    calcOp(calculators, 'Fine Finish Milling', {
      'Floor Area': withSourceRef(
        {
          value: g.floorMm2,
          source: `CAD: floor of ${g.pockets} pocket(s), length x width`,
        },
        ref,
      ),
      'Wall Area': withSourceRef(
        g.wallMm2 > 0
          ? {
              value: g.wallMm2,
              source:
                'CAD: pocket perimeter x depth (removed volume over the floor area)',
            }
          : {
              value: 0,
              source:
                'The cutter is as wide as the pocket: the walls are finished with the floor',
            },
        ref,
      ),
      Faces: withSourceRef({ value: g.pockets, source: 'CAD: pockets to finish' }, ref),
      ...cutterSeeds(
        g.toolMm,
        `CAD: pocket width ${g.toolMm} mm, narrower than the standard finishing cutter`,
        ref,
      ),
    });
  const keywayOp = (g: KeywayGroup, ref: SourceRef | undefined) =>
    calcOp(calculators, KEYWAY_MILLING, {
      'Keyway Length': withSourceRef(
        { value: g.lengthMm, source: 'CAD: keyway length' },
        ref,
      ),
      'Keyway Width': withSourceRef(
        { value: g.widthMm, source: 'CAD: keyway width, the diameter of the cutter' },
        ref,
      ),
      'Keyway Depth': withSourceRef(
        { value: g.depthMm, source: 'CAD: keyway depth' },
        ref,
      ),
      Keyways: withSourceRef(
        { value: g.keyways, source: 'CAD: keyways of this size' },
        ref,
      ),
      ...cutterRun(),
    });
  const workbookOp = (
    operation: string,
    seeds: Record<string, CalcSeed>,
  ): Pick<OperationLine, 'timeSec' | 'missing' | 'trace' | 'calculator' | 'plan'> => {
    const cycle = workbookCycle(operation, workbook, calculators, matClass, seeds, {});
    return {
      timeSec: cycle.sec ?? 0,
      trace: cycle.trace,
      ...(cycle.plan ? { plan: [cycle.plan] } : {}),
      ...(cycle.calculatorId
        ? {
            calculator: {
              id: cycle.calculatorId,
              version: cycle.calculatorVersion,
              lookups: cycle.lookups,
            },
          }
        : {}),
      ...(cycle.sec == null ? { missing: cycle.missing.join('; ') } : {}),
    };
  };
  const noEndMill = `the material's end mill (tblMillingFinishing has no row for ${matClass})`;
  const endMillSeeds = (
    toolMm: number,
    narrower: string,
    ref?: SourceRef,
  ): Record<string, CalcSeed> | null =>
    finishing
      ? {
          'Cutter Diameter':
            toolMm === finishing.toolDiameterMm
              ? finishingTableSeed(matClass, toolMm, 'ToolDiameterMm')
              : withSourceRef({ value: toolMm, source: narrower }, ref),
          Teeth: finishingTableSeed(matClass, finishing.teeth, 'Teeth'),
        }
      : null;
  const standardCutterSeed = (): Record<string, CalcSeed> =>
    finishing
      ? {
          'Standard Cutter Diameter': finishingTableSeed(
            matClass,
            finishing.toolDiameterMm,
            'ToolDiameterMm',
          ),
        }
      : {};
  const roughOp = (
    g: CutGroup,
    what: string,
    ref: SourceRef | undefined,
  ): Pick<OperationLine, 'timeSec' | 'missing' | 'trace' | 'calculator' | 'plan'> => {
    const cutter = endMillSeeds(
      g.toolMm,
      `CAD: ${what} width ${g.toolMm} mm, narrower than the material's end mill`,
      ref,
    );
    if (!cutter) return { timeSec: 0, missing: noEndMill };
    return workbookOp('Rough Milling', {
      'Cut Length': withSourceRef(
        { value: g.lengthMm, source: `CAD: ${what} length` },
        ref,
      ),
      'Cut Width': withSourceRef({ value: g.widthMm, source: `CAD: ${what} width` }, ref),
      'Cut Depth': withSourceRef({ value: g.depthMm, source: g.depthSource }, ref),
      Cuts: withSourceRef({ value: g.cuts, source: `CAD: ${what}s of this size` }, ref),
      ...cutter,
      ...standardCutterSeed(),
      'Depth of Cut': {
        value: roughingDepthOfCutMm(cuttingGroup, g.toolMm),
        source: `CAM cutting data: a D${g.toolMm} end mill roughs ${AP_SHARE[cuttingGroup]} x its diameter deep in ${cuttingGroup}, at most ${AP_MAX_MM} mm (cam/generate.py)`,
        ref: calculationRef('Depth of Cut', [
          inputStep(
            'Cutter Diameter',
            'mm',
            g.toolMm,
            'The widest roughing end mill that goes into the cut',
          ),
          inputStep(
            'Depth of cut over the diameter',
            null,
            AP_SHARE[cuttingGroup],
            `CAM cutting data: ${cuttingGroup}`,
          ),
          resultStep(
            'Depth of Cut',
            'mm',
            roughingDepthOfCutMm(cuttingGroup, g.toolMm),
            `min(${AP_MAX_MM}, Cutter Diameter x Depth of cut over the diameter)`,
          ),
        ]),
      },
    });
  };
  const slotOp = (
    g: CutGroup,
    ref: SourceRef | undefined,
  ): Pick<OperationLine, 'timeSec' | 'missing' | 'trace' | 'calculator' | 'plan'> => {
    const cutter = endMillSeeds(
      g.toolMm,
      `CAD: slot width ${g.toolMm} mm, narrower than the material's end mill`,
      ref,
    );
    if (!cutter) return { timeSec: 0, missing: noEndMill };
    const seeds: Record<string, CalcSeed> = {
      'Slot Length': withSourceRef(
        { value: g.lengthMm, source: 'CAD: slot length' },
        ref,
      ),
      'Slot Width': withSourceRef({ value: g.widthMm, source: 'CAD: slot width' }, ref),
      'Slot Depth': withSourceRef({ value: g.depthMm, source: g.depthSource }, ref),
      Slots: withSourceRef({ value: g.cuts, source: 'CAD: slots of this size' }, ref),
      ...cutter,
      ...standardCutterSeed(),
    };
    const uncapped = {
      'Max Spindle Speed': {
        value: 1e12,
        source: 'No machine yet: Slot and Plunge Milling compared with no spindle limit',
      },
    };
    const slotted = workbookCycle(
      'Slot Milling',
      workbook,
      calculators,
      matClass,
      seeds,
      uncapped,
    ).sec;
    const plunged = workbookCycle(
      'Plunge Milling',
      workbook,
      calculators,
      matClass,
      seeds,
      uncapped,
    ).sec;
    return workbookOp(
      plunged != null && (slotted == null || plunged < slotted)
        ? 'Plunge Milling'
        : 'Slot Milling',
      seeds,
    );
  };
  const stepOp = (
    diamMm: number,
    depthMm: number,
    n: number,
    ref: SourceRef | undefined,
  ) => {
    const depth =
      depthMm > 0
        ? withSourceRef({ value: depthMm, source: 'CAD: counterbore depth' }, ref)
        : {
            value: diamMm * DRILL_DEPTH_TO_DIAMETER_RATIO,
            source: `Assumption: no CAD depth, ${DRILL_DEPTH_TO_DIAMETER_RATIO} x the counterbore diameter`,
            ref: calculationRef('Counterbore depth (no CAD depth)', [
              inputStep(
                'Counterbore diameter',
                'mm',
                diamMm,
                'CAD: counterbore diameter',
                ref,
              ),
              inputStep(
                'Depth to diameter ratio',
                null,
                DRILL_DEPTH_TO_DIAMETER_RATIO,
                'The drilling depth rule (DRILL_DEPTH_TO_DIAMETER_RATIO): a hole with no CAD depth is taken 2.5 x its diameter deep',
              ),
              resultStep(
                'Step Depth',
                'mm',
                diamMm * DRILL_DEPTH_TO_DIAMETER_RATIO,
                'Counterbore diameter x Depth to diameter ratio',
              ),
            ]),
          };
    const seeds: Record<string, CalcSeed> = {
      'Step Diameter': withSourceRef(
        { value: diamMm, source: 'CAD: counterbore diameter' },
        ref,
      ),
      'Step Depth': depth,
      Holes: withSourceRef({ value: n, source: 'CAD: counterbores' }, ref),
    };
    const cycle = workbookCycle(
      'Step Drilling',
      workbook,
      calculators,
      matClass,
      seeds,
      {},
    );
    const plan = cycle.plan ? { plan: [cycle.plan] } : {};
    return cycle.sec == null
      ? { timeSec: 0, missing: cycle.missing.join('; '), ...plan }
      : { timeSec: cycle.sec, trace: cycle.trace, ...plan };
  };
  const largestDrill = largestDrillMm(workbook, matClass);
  const widerThanDrills = (diamMm: number): boolean =>
    largestDrill != null && diamMm > largestDrill;
  const boreOp = (
    diamMm: number,
    depthMm: number,
    n: number,
    occurrences?: readonly FeatureOccurrenceRef[],
    fromMm: number = largestDrill!,
  ) => {
    const cycle = computeBoreCycle(
      'Boring',
      fromMm,
      diamMm,
      depthMm,
      n,
      matClass,
      workbook,
      calculators,
      occurrences,
    );
    return cycle.sec == null
      ? {
          timeSec: 0,
          missing: cycle.missing.join('; '),
          plan: cycle.plan ? [cycle.plan] : undefined,
        }
      : { timeSec: cycle.sec, plan: cycle.plan ? [cycle.plan] : undefined };
  };
  const spotOp = (diamMm: number, n: number, ref: SourceRef | undefined) =>
    workbookOp('Center Drilling', {
      'Hole Diameter': withSourceRef(
        widerThanDrills(diamMm)
          ? {
              value: largestDrill!,
              source: `The largest drill, Ø${largestDrill} mm: the Ø${diamMm} mm hole is wider than the drills reach, so it is spotted for the drill that enters it and bored to size`,
            }
          : { value: diamMm, source: 'CAD: hole diameter' },
        ref,
      ),
      Holes: withSourceRef({ value: n, source: 'CAD: holes of this diameter' }, ref),
    });
  const countersinkOp = (
    countersinkMm: number,
    holeMm: number,
    holeWhy: string,
    n: number,
    ref: SourceRef | undefined,
    holeRef: SourceRef | undefined,
  ) =>
    workbookOp('Countersinking', {
      'Countersink Diameter': withSourceRef(
        { value: countersinkMm, source: 'CAD: countersink diameter' },
        ref,
      ),
      'Hole Diameter': withSourceRef({ value: holeMm, source: holeWhy }, holeRef),
      Holes: withSourceRef({ value: n, source: 'CAD: countersinks of this size' }, ref),
    });
  const edgeOp = (
    operation: string,
    edges: readonly (EdgeLength | null)[],
    refOf: (label: string, occ?: readonly number[]) => SourceRef | undefined,
  ): TimedOp => {
    const cutter = endMillSeeds(standardToolMm, '');
    if (!cutter) return { timeSec: 0, missing: noEndMill };
    const groups = new Map<
      string,
      { lengthMm: number; edges: number; source: string; occ: number[] }
    >();
    let unmeasured = 0;
    for (const e of edges) {
      if (!e) {
        unmeasured += 1;
        continue;
      }
      const key = `${e.lengthMm}|${e.source}`;
      const g = groups.get(key) ?? {
        lengthMm: e.lengthMm,
        edges: 0,
        source: e.source,
        occ: [],
      };
      g.edges += 1;
      if (e.occ != null) g.occ.push(e.occ);
      groups.set(key, g);
    }
    const runs = [...groups.values()].map((g) => {
      const ref = refOf(
        `${g.edges} edge${g.edges === 1 ? '' : 's'} of ${g.lengthMm} mm`,
        g.occ.length > 0 ? g.occ : undefined,
      );
      return {
        label: `Edge ${g.lengthMm} mm`,
        run: workbookOp(operation, {
          'Edge Length': withSourceRef({ value: g.lengthMm, source: g.source }, ref),
          Edges: withSourceRef(
            { value: g.edges, source: 'CAD: edges of this length' },
            ref,
          ),
          ...cutter,
        }),
      };
    });
    return combinedRuns(
      runs,
      unmeasured > 0
        ? [`the CAD length of ${unmeasured} edge${unmeasured === 1 ? '' : 's'}`]
        : [],
    );
  };
  const ballNoseOp = (
    operation: 'Groove Milling' | typeof CONCAVE_FILLET_MILLING,
    what: 'groove' | 'fillet',
    occs: readonly any[],
    majorDiameterMm: number,
    refOf: (label: string, occ: readonly number[]) => SourceRef | undefined,
  ): TimedOp => {
    const countField = what === 'groove' ? 'Grooves' : 'Fillets';
    const groups = new Map<
      string,
      { cutterMm: number; radiusMm: number; path: EdgeLength; n: number; occ: number[] }
    >();
    let noRadius = 0;
    let noPath = 0;
    for (const o of occs) {
      const radiusMm = Number(o?.radius_mm);
      const path = toroidPath(o, majorDiameterMm, what);
      if (!(radiusMm > 0)) {
        noRadius += 1;
        continue;
      }
      if (!path) {
        noPath += 1;
        continue;
      }
      const cutterMm = Math.round(2 * radiusMm * 1000) / 1000;
      const key = `${cutterMm}|${path.lengthMm}|${path.source}`;
      const g = groups.get(key) ?? { cutterMm, radiusMm, path, n: 0, occ: [] };
      g.n += 1;
      if (typeof o?.__occ === 'number') g.occ.push(o.__occ);
      groups.set(key, g);
    }
    const plural = (n: number) => `${n} ${what}${n === 1 ? '' : 's'}`;
    const lacks = [
      ...(noRadius > 0
        ? [
            `the CAD radius of ${plural(noRadius)} (the ball nose end mill is chosen by it)`,
          ]
        : []),
      ...(noPath > 0
        ? [`the CAD path length of ${plural(noPath)} (no arc and no major diameter)`]
        : []),
    ];
    const runs = [...groups.values()].map((g) => {
      const ref = refOf(`R${g.radiusMm} ${what}${g.n === 1 ? '' : 's'}`, g.occ);
      return {
        label: `R${g.radiusMm} ${what}, ${g.path.lengthMm} mm`,
        run: workbookOp(operation, {
          'Path Length': withSourceRef(
            { value: g.path.lengthMm, source: g.path.source },
            ref,
          ),
          [countField]: withSourceRef(
            { value: g.n, source: `CAD: ${what}s of this radius and path` },
            ref,
          ),
          'Cutter Diameter': withSourceRef(
            {
              value: g.cutterMm,
              source: `CAD: 2 x the ${what}'s radius (R${g.radiusMm} mm): a ball nose end mill of the ${what}'s own radius`,
            },
            ref,
          ),
        }),
      };
    });
    return combinedRuns(runs, lacks);
  };

  if (facing) {
    ops.push({
      name: 'Facing',
      ...workbookOp('Facing', stockFacingSeeds(facing)),
      source: 'fixed',
      count: facing.faces,
    });
  }

  if (stockAround && stockAround.excessMm3 > 0) {
    const mm3 = (v: number) => Math.round(v * 100) / 100;
    ops.push({
      name: 'Bulk Milling',
      ...calcOp(calculators, 'Bulk Milling', {
        'Removed Volume': {
          value: stockAround.excessMm3,
          source: `Stock around the part: the piece ${mm3(stockAround.pieceMm3)} mm^3 less the part ${mm3(stockAround.partMm3)} mm^3${stockAround.facedMm3 ? `, the ${mm3(stockAround.facedMm3)} mm^3 Facing takes off the piece` : ''} and the ${mm3(stockAround.featureRemovedMm3)} mm^3 its features remove`,
          ref: calculationRef('Stock around the part', [
            inputStep(
              'Stock piece volume',
              'mm^3',
              stockAround.pieceMm3,
              'The stock chosen for the part (the stock model)',
            ),
            inputStep(
              'Part volume',
              'mm^3',
              stockAround.partMm3,
              "CAD: the part's volume",
            ),
            inputStep(
              'Volume the features remove',
              'mm^3',
              stockAround.featureRemovedMm3,
              'CAD: the material_removed_mm3 of every feature the operations cut',
            ),
            ...(stockAround.facedMm3
              ? [
                  inputStep(
                    'Volume faced off the piece',
                    'mm^3',
                    stockAround.facedMm3,
                    "The Facing of the piece's faces (the stock model)",
                  ),
                ]
              : []),
            resultStep(
              'Removed Volume',
              'mm^3',
              stockAround.excessMm3,
              `Stock piece volume - Part volume - Volume the features remove${stockAround.facedMm3 ? ' - Volume faced off the piece' : ''}`,
            ),
          ]),
        },
        ...meanStockDepthSeed(stockAround.excessMm3, stockAround.partAreaMm2),
        ...mrrSeed,
      }),
      source: 'fixed',
    });
  }
  ops.push(...stockOps);

  const holes = holeAxes(fgv2Features as any[]);
  for (const f of fgv2Features as any[]) {
    const ft: string = f.feature_type;
    const variant: string = f.variant ?? 'default';
    const occurrences: any[] = Array.isArray(f.occurrences) ? f.occurrences : [];
    const count = occurrences.length || 1;
    const diamMm: number = f.diameter_mm ?? 0;

    const totalRemovedMm3: number = occurrences.reduce(
      (s: number, o: any) => s + (o.material_removed_mm3 ?? 0),
      0,
    );

    const totalAreaMm2: number = occurrences.reduce(
      (s: number, o: any) => s + (o.area_mm2 ?? 0),
      0,
    );

    const faceCount = occurrences.filter((o: any) => (o.area_mm2 ?? 0) > 0).length;

    const depthMm: number = occurrences[0]?.depth_mm ?? diamMm * 2.5;

    const threadSpec: string | null = occurrences[0]?.spec ?? null;
    const threadPitchMm: number | undefined = occurrences[0]?.pitch_mm ?? undefined;

    const firstOpOfFeature = ops.length;
    const refOf = (label: string, occ?: readonly number[]) =>
      graphFeatureRef(f, label, occ);
    const all = refOf(`${ft} ${variant}`.replace(' default', ''));
    const facesOf = (occ: readonly number[]): { faceIds?: number[] } => {
      const ids = [
        ...new Set(
          occ.flatMap((i) =>
            ((occurrences[i]?.face_ids ?? []) as unknown[]).filter(
              (id): id is number => typeof id === 'number',
            ),
          ),
        ),
      ];
      return ids.length > 0 ? { faceIds: ids } : {};
    };
    const occRefs = (occ?: readonly number[]): FeatureOccurrenceRef[] | undefined =>
      typeof f.id === 'string' && f.id
        ? (occ ?? occurrences.map((_: unknown, i: number) => i)).map(
            (occurrenceIndex) => ({ featureId: f.id as string, occurrenceIndex }),
          )
        : undefined;
    const drilledOps = (
      holeMm: number,
      holeDepthMm: number,
      n: number,
      occ: readonly FeatureOccurrenceRef[] | undefined,
      rest: Partial<OperationLine>,
    ): OperationLine[] =>
      widerThanDrills(holeMm)
        ? [
            {
              name: 'Drilling',
              ...drillOp(
                largestDrill!,
                holeDepthMm,
                n,
                materialGrade,
                workbook,
                calculators,
                occ,
              ),
              source: 'feature' as const,
              cadFeatureType: ft,
              ...rest,
            },
            {
              name: 'Boring',
              ...boreOp(holeMm, holeDepthMm, n, occ),
              source: 'feature' as const,
              cadFeatureType: ft,
              ...rest,
            },
          ]
        : [
            {
              name: 'Drilling',
              ...drillOp(
                holeMm,
                holeDepthMm,
                n,
                materialGrade,
                workbook,
                calculators,
                occ,
              ),
              source: 'feature' as const,
              cadFeatureType: ft,
              ...rest,
            },
          ];
    const instanceCount =
      variant === 'pcd_pattern'
        ? occurrences.reduce((s: number, o: any) => s + (o.hole_count ?? 1), 0)
        : count;

    switch (`${ft}:${variant}`) {
      case 'PocketV2:default':
        {
          const rough = cutGroups(occurrences, floorSize, standardToolMm, true);
          if (!rough)
            ops.push({
              name: 'Rough Milling',
              timeSec: 0,
              missing: 'the CAD length, width and depth of every pocket',
              source: 'feature',
              cadFeatureType: ft,
            });
          for (const g of rough ?? [])
            ops.push({
              name: 'Rough Milling',
              ...roughOp(
                g,
                'pocket',
                refOf(`${g.cuts} pocket${g.cuts === 1 ? '' : 's'}`, g.occ),
              ),
              source: 'feature',
              cadFeatureType: ft,
              count: g.cuts,
            });
        }
        {
          const groups = pocketFinishGroups(occurrences, standardToolMm);
          if (!groups)
            ops.push({
              name: 'Fine Finish Milling',
              timeSec: 0,
              missing: 'the CAD length and width of every pocket',
              source: 'feature',
              cadFeatureType: ft,
            });
          for (const g of groups ?? [])
            ops.push({
              name: 'Fine Finish Milling',
              ...pocketFinishOp(
                g,
                refOf(`${g.pockets} pocket${g.pockets === 1 ? '' : 's'}`, g.occ),
              ),
              source: 'feature',
              cadFeatureType: ft,
              count: g.pockets,
            });
        }
        break;

      case 'Slot:straight':
      case 'Slot:radial': {
        const slots = cutGroups(
          occurrences,
          (o) => {
            const z = o.through_wall === true ? wallSlotSize(o) : floorSize(o);
            return z && { ...z, confined: true };
          },
          standardToolMm,
          false,
        );
        if (!slots)
          ops.push({
            name: 'Slot Milling',
            timeSec: 0,
            missing: 'the CAD length, width and depth of every slot',
            source: 'feature',
            cadFeatureType: ft,
          });
        for (const g of slots ?? [])
          ops.push({
            name: 'Slot Milling',
            ...slotOp(g, refOf(`${g.cuts} slot${g.cuts === 1 ? '' : 's'}`, g.occ)),
            source: 'feature',
            cadFeatureType: ft,
            count: g.cuts,
            ...facesOf(g.occ),
          });
        break;
      }

      case 'Keyway:default':
        for (const g of keywayGroups(occurrences)) {
          const timed =
            g.lacks.length > 0
              ? {
                  timeSec: 0,
                  missing: `the CAD ${listed(g.lacks)} of ${g.keyways > 1 ? `${g.keyways} keyways` : 'the keyway'}`,
                }
              : keywayOp(
                  g,
                  refOf(`${g.keyways} keyway${g.keyways === 1 ? '' : 's'}`, g.occ),
                );
          ops.push({
            name: KEYWAY_MILLING,
            ...timed,
            source: 'feature',
            cadFeatureType: ft,
            count: g.keyways,
            ...facesOf(g.occ),
          });
        }
        break;

      case 'Flat:default': {
        const flats = cutGroups(occurrences, flatSize, standardToolMm, true);
        if (!flats) {
          ops.push({
            name: 'Rough Milling',
            timeSec: 0,
            missing: `the CAD length, width and depth of ${count > 1 ? `${count} flats` : 'the flat'}`,
            source: 'feature',
            cadFeatureType: ft,
          });
        }
        for (const g of flats ?? [])
          ops.push({
            name: 'Rough Milling',
            ...roughOp(
              g,
              'flat',
              refOf(`${g.cuts} flat${g.cuts === 1 ? '' : 's'}`, g.occ),
            ),
            source: 'feature',
            cadFeatureType: ft,
            count: g.cuts,
            ...facesOf(g.occ),
          });
        break;
      }

      case 'SimpleHole:through':
      case 'SimpleHole:blind':
      case 'SimpleHole:cross':
        if (diamMm > 0) {
          ops.push({
            name: 'Center Drilling',
            ...spotOp(diamMm, count, all),
            source: 'feature',
            cadFeatureType: ft,
            diameterMm: diamMm,
          });
          ops.push(
            ...drilledOps(diamMm, depthMm, count, occRefs(), { diameterMm: diamMm }),
          );
        }
        break;

      case 'SimpleHole:pcd_pattern': {
        const holes = occurrences.reduce(
          (s: number, o: any) => s + (o.hole_count ?? 1),
          0,
        );
        if (diamMm > 0 && holes > 0) {
          ops.push({
            name: 'Center Drilling',
            ...spotOp(diamMm, holes, all),
            source: 'feature',
            cadFeatureType: ft,
            diameterMm: diamMm,
          });
          ops.push(
            ...drilledOps(diamMm, depthMm, holes, occRefs(), { diameterMm: diamMm }),
          );
        }
        break;
      }

      case 'MultiStepHole:stepped': {
        let spots = 0;
        const spotDiameters = new Map<number, number[]>();
        let drillSec = 0;
        const stepMissing: string[] = [];
        const stepPlans: PlannedRun[] = [];
        let boreSec = 0;
        const boreMissing: string[] = [];
        const borePlans: PlannedRun[] = [];
        for (const [i, occ] of occurrences.entries()) {
          const steps: Array<{ diameter_mm: number; depth_mm: number }> = Array.isArray(
            occ.steps,
          )
            ? occ.steps
            : [];
          if (steps.length === 0) continue;
          spots += 1;
          const entry = Number(steps[0]!.diameter_mm);
          if (entry > 0)
            spotDiameters.set(entry, [...(spotDiameters.get(entry) ?? []), i]);
          for (const step of steps) {
            const wide = widerThanDrills(step.diameter_mm);
            const op = drillOp(
              wide ? largestDrill! : step.diameter_mm,
              step.depth_mm,
              1,
              materialGrade,
              workbook,
              calculators,
              occRefs([i]),
            );
            drillSec += op.timeSec;
            if (op.missing) stepMissing.push(op.missing);
            stepPlans.push(
              ...(op.plan ?? []).map((p) => ({
                ...p,
                label: `Step Ø${step.diameter_mm}`,
              })),
            );
            if (wide) {
              const bore = boreOp(step.diameter_mm, step.depth_mm, 1, occRefs([i]));
              boreSec += bore.timeSec;
              if (bore.missing) boreMissing.push(bore.missing);
              borePlans.push(
                ...(bore.plan ?? []).map((p) => ({
                  ...p,
                  label: `Step Ø${step.diameter_mm}`,
                })),
              );
            }
          }
        }
        if (spots > 0 || drillSec > 0) {
          for (const [entryMm, occ] of spotDiameters)
            ops.push({
              name: 'Center Drilling',
              ...spotOp(entryMm, occ.length, refOf(`Ø${entryMm} stepped holes`, occ)),
              source: 'feature',
              cadFeatureType: ft,
              diameterMm: entryMm,
            });
          ops.push({
            name: 'Drilling',
            timeSec: drillSec,
            source: 'feature',
            cadFeatureType: ft,
            ...(stepPlans.length ? { plan: stepPlans } : {}),
            ...(stepMissing.length ? { missing: stepMissing.join('; ') } : {}),
          });
          if (borePlans.length > 0 || boreMissing.length > 0) {
            ops.push({
              name: 'Boring',
              timeSec: boreSec,
              source: 'feature',
              cadFeatureType: ft,
              ...(borePlans.length ? { plan: borePlans } : {}),
              ...(boreMissing.length ? { missing: boreMissing.join('; ') } : {}),
            });
          }
        }
        break;
      }

      case 'SimpleHole:threaded':
        if (diamMm > 0) {
          ops.push({
            name: 'Center Drilling',
            ...spotOp(diamMm, count, all),
            source: 'feature',
            cadFeatureType: ft,
            diameterMm: diamMm,
          });
          ops.push(
            ...drilledOps(diamMm * 0.8, depthMm, count, occRefs(), {
              diameterMm: diamMm,
            }),
          );
          ops.push({
            name: 'Chamfering',
            ...edgeOp('Chamfering', edgeLengths(diamMm, [], count, 'chamfer'), (label) =>
              refOf(label),
            ),
            source: 'feature',
            cadFeatureType: ft,
            diameterMm: diamMm,
          });
          ops.push({
            name: 'Tapping',
            ...tapOp(
              threadSpec,
              count,
              matClass,
              threadPitchMm,
              depthMm,
              workbook,
              calculators,
              occRefs(),
            ),
            source: 'feature',
            cadFeatureType: ft,
            diameterMm: diamMm,
          });
        }
        break;

      case 'MultiStepHole:counterbore':
        if (diamMm > 0) {
          const ownBoreOcc = occurrences.flatMap((o: any, i: number) =>
            o.bore_spec ? [] : [i],
          );
          const ownBore = occurrences.length > 0 ? ownBoreOcc.length : count;
          if (ownBore > 0) {
            const boreOcc = occurrences.length > 0 ? ownBoreOcc : undefined;
            ops.push({
              name: 'Center Drilling',
              ...spotOp(
                diamMm,
                ownBore,
                refOf(`${ownBore} counterbored hole${ownBore === 1 ? '' : 's'}`, boreOcc),
              ),
              source: 'feature',
              cadFeatureType: ft,
              diameterMm: diamMm,
              count: ownBore,
            });
            ops.push(
              ...drilledOps(diamMm * 0.6, depthMm, ownBore, occRefs(boreOcc), {
                diameterMm: diamMm,
                count: ownBore,
              }),
            );
          }
          ops.push(
            widerThanDrills(diamMm)
              ? {
                  name: 'Boring',
                  ...boreOp(
                    diamMm,
                    depthMm,
                    count,
                    occRefs(),
                    Math.min(diamMm * 0.6, largestDrill!),
                  ),
                  source: 'feature',
                  cadFeatureType: ft,
                  diameterMm: diamMm,
                }
              : {
                  name: 'Step Drilling',
                  ...stepOp(diamMm, depthMm, count, all),
                  source: 'feature',
                  cadFeatureType: ft,
                  diameterMm: diamMm,
                },
          );
        }
        break;

      case 'Edge:countersink':
        if (diamMm > 0) {
          const under = new Map<
            string,
            { holeMm: number; why: string; n: number; occ: number[] }
          >();
          const mouth = (n: number, occ: readonly number[] | undefined): EdgeLength[] =>
            Array.from({ length: n }, (_, k) => ({
              lengthMm: mm3dp(Math.PI * diamMm),
              source: `CAD: pi x Ø${diamMm} mm, the countersink's mouth (wider than the countersink tools reach, so it is chamfer milled)`,
              ...(occ?.[k] != null ? { occ: occ[k] } : {}),
            }));
          let alone = occurrences.length > 0 ? 0 : count;
          const aloneOcc: number[] = [];
          for (const [i, o] of occurrences.entries()) {
            const hole = holeUnder(o, holes);
            if (!hole) {
              alone += 1;
              aloneOcc.push(i);
              continue;
            }
            const holeMm = hole.diameterMm ?? diamMm * 0.6;
            const why =
              hole.diameterMm !== null
                ? `CAD: the hole the countersink sits on, Ø${holeMm} mm`
                : 'The hole the countersink sits on has no diameter in the CAD: 0.6 x the countersink diameter';
            const group = under.get(why) ?? { holeMm, why, n: 0, occ: [] };
            group.n += 1;
            group.occ.push(i);
            under.set(why, group);
          }
          if (alone > 0) {
            const occ = occurrences.length > 0 ? aloneOcc : undefined;
            const ref = refOf(`${alone} countersink${alone === 1 ? '' : 's'}`, occ);
            const drilledRef = calculationRef('The hole drilled under the countersink', [
              inputStep(
                'Countersink diameter',
                'mm',
                diamMm,
                'CAD: countersink diameter',
                ref,
              ),
              inputStep(
                'Drilled share of the diameter',
                null,
                0.6,
                'The drilling under a countersink with no hole of its own in the CAD: 0.6 x its diameter',
              ),
              resultStep(
                'Hole Diameter',
                'mm',
                diamMm * 0.6,
                'Countersink diameter x Drilled share of the diameter',
              ),
            ]);
            ops.push({
              name: 'Center Drilling',
              ...spotOp(diamMm, alone, ref),
              source: 'feature',
              cadFeatureType: ft,
              diameterMm: diamMm,
              count: alone,
            });
            ops.push(
              ...drilledOps(diamMm * 0.6, depthMm, alone, occRefs(occ), {
                diameterMm: diamMm,
                count: alone,
              }),
            );
            ops.push(
              widerThanDrills(diamMm)
                ? {
                    name: 'Chamfering',
                    ...edgeOp('Chamfering', mouth(alone, occ), refOf),
                    source: 'feature',
                    cadFeatureType: ft,
                    diameterMm: diamMm,
                    count: alone,
                  }
                : {
                    name: 'Countersinking',
                    ...countersinkOp(
                      diamMm,
                      diamMm * 0.6,
                      'The hole drilled under the countersink: 0.6 x its diameter, as the drilling above takes it',
                      alone,
                      ref,
                      drilledRef,
                    ),
                    source: 'feature',
                    cadFeatureType: ft,
                    diameterMm: diamMm,
                    count: alone,
                  },
            );
          }
          for (const { holeMm, why, n, occ } of under.values()) {
            const ref = refOf(`${n} countersink${n === 1 ? '' : 's'}`, occ);
            ops.push(
              widerThanDrills(diamMm)
                ? {
                    name: 'Chamfering',
                    ...edgeOp('Chamfering', mouth(n, occ), refOf),
                    source: 'feature',
                    cadFeatureType: ft,
                    diameterMm: diamMm,
                    count: n,
                  }
                : {
                    name: 'Countersinking',
                    ...countersinkOp(diamMm, holeMm, why, n, ref, ref),
                    source: 'feature',
                    cadFeatureType: ft,
                    diameterMm: diamMm,
                    count: n,
                  },
            );
          }
        }
        break;

      case 'Edge:chamfer':
        ops.push({
          name: 'Chamfering',
          ...edgeOp(
            'Chamfering',
            edgeLengths(diamMm, occurrences, count, 'chamfer'),
            refOf,
          ),
          source: 'feature',
          cadFeatureType: ft,
          diameterMm: diamMm > 0 ? diamMm : undefined,
        });
        break;

      case 'Edge:round': {
        const inside: any[] = [],
          edges: any[] = [];
        const position = new Map<any, number>();
        occurrences.forEach((o, k) => {
          if (!position.has(o)) position.set(o, k);
          (isConcaveToroidFillet(o, diamMm) ? inside : edges).push(o);
        });
        const indexOf = (o: any) => position.get(o) ?? -1;
        if (edges.length > 0 || occurrences.length === 0) {
          const edgeRefOf = (label: string, occ?: readonly number[]) =>
            refOf(label, occ ? occ.map((k) => indexOf(edges[k])) : edges.map(indexOf));
          ops.push({
            name: 'Filleting',
            ...edgeOp(
              'Filleting',
              edgeLengths(diamMm, edges, count, 'round'),
              occurrences.length === 0 ? refOf : edgeRefOf,
            ),
            source: 'feature',
            cadFeatureType: ft,
            diameterMm: diamMm > 0 ? diamMm : undefined,
            count: edges.length || count,
          });
        }
        if (inside.length > 0) {
          ops.push({
            name: CONCAVE_FILLET_MILLING,
            ...ballNoseOp(
              CONCAVE_FILLET_MILLING,
              'fillet',
              inside.map((o) => ({ ...o, __occ: indexOf(o) })),
              diamMm,
              refOf,
            ),
            source: 'feature',
            cadFeatureType: ft,
            diameterMm: diamMm > 0 ? diamMm : undefined,
            count: inside.length,
          });
        }
        break;
      }

      case 'Slot:groove':
      case 'Ring:groove':
        ops.push({
          name: 'Groove Milling',
          ...ballNoseOp(
            'Groove Milling',
            'groove',
            occurrences.map((o, i) => ({ ...o, __occ: i })),
            diamMm,
            refOf,
          ),
          source: 'feature',
          cadFeatureType: ft,
          diameterMm: diamMm > 0 ? diamMm : undefined,
        });
        break;

      case 'Slot:dovetail':
        break;

      case 'PlanarFace:default':
        ops.push({
          name: 'Fine Finish Milling',
          ...faceFinishOp(totalAreaMm2, faceCount, all),
          source: 'feature',
          cadFeatureType: ft,
        });
        break;

      case 'CurvedWall:default':
      case 'CurvedSurface:default':
        ops.push({
          name: 'Contouring',
          ...(ft === 'CurvedWall'
            ? contourOp('Contouring', totalAreaMm2, 0, faceCount, all)
            : contourOp('Contouring', 0, totalAreaMm2, faceCount, all)),
          source: 'feature',
          cadFeatureType: ft,
        });
        break;

      case 'Cutout:default':
        ops.push({
          name: 'Perimeter Milling',
          ...contourOp('Perimeter Milling', totalAreaMm2, 0, faceCount, all),
          source: 'feature',
          cadFeatureType: ft,
        });
        break;

      default:
        if (totalRemovedMm3 > 0 && !isTurnedDiameter(f)) {
          ops.push({
            name: 'Bulk Milling',
            ...volumeOp('Bulk Milling', totalRemovedMm3, all),
            source: 'feature',
          });
        }
    }
    for (let i = firstOpOfFeature; i < ops.length; i++) {
      ops[i]!.count ??= instanceCount;
      if (typeof f.id === 'string' && f.id) ops[i]!.featureIds = [f.id];
    }
  }

  ops.push({ name: 'Deburr', timeSec: 90, source: 'fixed' });

  ops.sort((a, b) => opOrderIndex(a.name) - opOrderIndex(b.name));

  return ops;
}

export function totalCycleTimeSec(ops: OperationLine[]): number {
  return ops.reduce((s, o) => s + o.timeSec, 0);
}

export function injectDrawingIntelligence(
  ops: OperationLine[],
  di: Record<string, any> | null | undefined,
  materialGrade: string | null = null,
  workbook: MachiningWorkbookInput | null = null,
  calculators: MachiningCalculators | null = null,
): OperationLine[] {
  if (!di || ops.length === 0) return ops;

  const result = [...ops];

  const raValue = di.surfaceFinishRa?.value ?? di.surface_finish_ra ?? null;
  const raMicron = typeof raValue === 'number' ? raValue : parseFloat(raValue ?? '');
  if (isFinite(raMicron) && raMicron < 1.6 && raMicron > 0) {
    const finishIdx = result.findIndex(
      (o) =>
        o.name.includes('Finish') ||
        o.name.includes('Rough') ||
        o.name === KEYWAY_MILLING,
    );
    if (finishIdx >= 0) {
      result[finishIdx] = {
        ...result[finishIdx],
        timeSec: result[finishIdx].timeSec * 1.3,
        timeFactor: (result[finishIdx].timeFactor ?? 1) * 1.3,
      };
    }
  }

  const threads: any[] = Array.isArray(di.threads) ? di.threads : [];
  for (const t of threads) {
    const spec = t.spec ?? t.size ?? null;
    const count = t.count ?? 1;
    const alreadyHas = result.some((o) => o.name === 'Tapping');
    if (!alreadyHas && spec) {
      result.push({
        name: 'Tapping',
        ...tapOp(
          spec,
          count,
          detectMaterialClass(materialGrade),
          t.pitchMm,
          t.depthMm,
          workbook,
          calculators,
        ),
        source: 'feature',
      });
    }
  }

  result.sort((a, b) => opOrderIndex(a.name) - opOrderIndex(b.name));
  return result;
}
