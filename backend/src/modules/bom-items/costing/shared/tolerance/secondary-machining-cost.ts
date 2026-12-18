import type {
  FeatureOp,
  ProcessLineCost,
  SourceRef,
} from '../../../dto/cost-breakdown.dto';
import type { MHRRateInput } from '../core/cost-engine';
import { MACHINE_REGISTRY } from '../core/default-rates.constants';
import {
  eMithranTerms,
  resolveSetupMinutes,
  type EMithranTermsArgs,
} from '../core/engine-kernel';
import {
  runMachiningCalculator,
  type CalcRun,
  type CalcSeed,
  type MachiningCalculators,
} from '../../machining/calculators/machining-calculator';
import {
  machiningLookupSeeds,
  type MachiningLookupContext,
} from '../../machining/calculators/machining-lookup-seeds';
import {
  cutterRunSeeds,
  finishingTableSeed,
} from '../../machining/operation/operation-sequencer';
import {
  spindleLimitSeed,
  workbookSeeds,
} from '../../machining/process/cost-machining-engine';
import { sumRuns } from '../../machining/process/machining-trace';
import { runOnLine } from '../calculators/reference-calculator';

import { INSIDE_DIAMETER_GRINDING, type MachiningNeedResult } from './machining-need';
import { variableSeed } from '../../machining/calculators/machining-source-refs';

import type { FeatureInstance } from './feature-tolerances';

const HOLE_CALCULATORS = new Set([
  'Drilling',
  'Reaming',
  'Step Drilling',
  'Jig Boring',
  'Gun Drilling',
  'Deep Bore Machine',
]);
const WORKBOOK_HOLE_CALCULATORS = new Set(['Drilling', 'Reaming', 'Step Drilling']);

type MachineForCalculator = (calculator: string) => MHRRateInput | undefined;

interface PricedCandidate {
  operation: string;
  calculator: string;
  machine: MHRRateInput;
  sec: number;
  runCost: number;
  run: CalcRun;
}

interface FeatureMachiningChoice {
  label: string;
  featureType: string;
  chosen: PricedCandidate[];
  priced: Array<
    Omit<PricedCandidate, 'run' | 'machine'> & { machineName: string | null }
  >;
  unpriced: Array<{ operation: string; reason: string }>;
}

interface SecondaryMachiningResult {
  lines: ProcessLineCost[];
  features: FeatureMachiningChoice[];
  warnings: string[];
}

function machineClassName(machineClass: string): string {
  const entry = (
    MACHINE_REGISTRY as Record<string, { machineClassKeywords?: readonly string[] }>
  )[machineClass];
  return entry?.machineClassKeywords?.[0] ?? machineClass;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

function instanceRef(inst: FeatureInstance): SourceRef | undefined {
  if (inst.featureId)
    return {
      kind: 'features',
      label: inst.label,
      features: [{ featureId: inst.featureId, occurrenceIndex: inst.occurrenceIndex }],
    };
  return inst.faceIds.length > 0
    ? { kind: 'faces', label: inst.label, faceIds: [...inst.faceIds] }
    : undefined;
}

const MILLED_SURFACE_CALCULATORS: ReadonlySet<string> = new Set([
  'Fine Finish Milling',
  'Contouring',
]);

function seedsFor(
  calculator: string,
  inst: FeatureInstance,
  ctx: MachiningLookupContext,
): { seeds: Record<string, CalcSeed>; missing: string[] } {
  const missing: string[] = [];
  const seeds: Record<string, CalcSeed> = {};
  const ref = instanceRef(inst);
  const cad = (value: number, source: string): CalcSeed => ({
    value,
    source,
    ...(ref ? { ref } : {}),
  });
  if (HOLE_CALCULATORS.has(calculator)) {
    if (inst.sizeMm == null)
      return { seeds, missing: ['the hole has no measured diameter'] };
    const [dia, depth] =
      calculator === 'Step Drilling'
        ? ['Step Diameter', 'Step Depth']
        : ['Hole Diameter', 'Hole Depth'];
    seeds[dia] = cad(inst.sizeMm, `CAD: ${inst.label} diameter`);
    seeds['Holes'] = cad(1, `CAD: ${inst.label}`);
    if (inst.depthMm != null)
      seeds[depth] = cad(inst.depthMm, `CAD: ${inst.label} depth`);
  } else if (calculator === 'Surface Grinding') {
    const [len, wid] = inst.extentsMm ?? [];
    if (!(len! > 0) || !(wid! > 0))
      return { seeds, missing: ['the face has no measured length and width'] };
    seeds['Grind Length'] = cad(len!, `CAD: ${inst.label} oriented-box length`);
    seeds['Grind Width'] = cad(wid!, `CAD: ${inst.label} oriented-box width`);
    seeds['Faces'] = cad(1, `CAD: ${inst.label}`);
  } else if (calculator === 'Internal Grinding') {
    if (inst.sizeMm == null || inst.sizeSource !== 'diameter_mm' || inst.depthMm == null)
      return { seeds, missing: ['the bore has no measured diameter and depth'] };
    seeds['Grind Diameter'] = cad(inst.sizeMm, `CAD: ${inst.label} diameter`);
    seeds['Grind Length'] = cad(inst.depthMm, `CAD: ${inst.label} depth`);
    seeds['Surfaces'] = cad(1, `CAD: ${inst.label}`);
  } else if (calculator === 'Cylindrical Grinding') {
    if (
      inst.featureType !== 'Ring' ||
      inst.sizeMm == null ||
      inst.sizeSource !== 'diameter_mm' ||
      inst.depthMm == null
    ) {
      return {
        seeds,
        missing: [
          'the feature is not a turned diameter with a measured diameter and length',
        ],
      };
    }
    seeds['Grind Diameter'] = cad(inst.sizeMm, `CAD: ${inst.label} diameter`);
    seeds['Grind Length'] = cad(inst.depthMm, `CAD: ${inst.label} length`);
    seeds['Surfaces'] = cad(1, `CAD: ${inst.label}`);
  } else if (MILLED_SURFACE_CALCULATORS.has(calculator)) {
    if (inst.areaMm2 == null)
      return { seeds, missing: [`${inst.label} has no measured area`] };
    if (!ctx.finishing)
      return {
        seeds,
        missing: [`tblMillingFinishing has no end mill for ${ctx.matClass}`],
      };
    const wall = inst.featureType === 'CurvedWall';
    if (calculator === 'Fine Finish Milling') {
      seeds['Floor Area'] = cad(inst.areaMm2, `CAD: area of ${inst.label}`);
      seeds['Wall Area'] = cad(0, 'A planar face has no wall');
    } else {
      seeds['Wall Area'] = cad(
        wall ? inst.areaMm2 : 0,
        wall ? `CAD: area of ${inst.label}` : 'The feature is a surface, not a wall',
      );
      seeds['Surface Area'] = cad(
        wall ? 0 : inst.areaMm2,
        wall
          ? 'The feature is a wall, not a free-form surface'
          : `CAD: area of ${inst.label}`,
      );
    }
    seeds['Faces'] = cad(1, `CAD: ${inst.label}`);
    seeds['Tool Diameter'] = finishingTableSeed(
      ctx.matClass,
      ctx.finishing.toolDiameterMm,
      'ToolDiameterMm',
    );
    Object.assign(
      seeds,
      cutterRunSeeds(ctx.finishing, ctx.matClass, ctx.machinabilityFactor ?? 1),
    );
  } else {
    return {
      seeds,
      missing: [
        `the ${calculator} calculator's inputs are not measured for a ${inst.featureType}`,
      ],
    };
  }
  const lookup = WORKBOOK_HOLE_CALCULATORS.has(calculator)
    ? workbookSeeds(ctx.workbook, calculator, null, ctx.matClass, seeds)
    : machiningLookupSeeds(calculator, ctx, { 'Hole Diameter': inst.sizeMm ?? NaN });
  if (lookup) {
    Object.assign(seeds, lookup.seeds);
    missing.push(...lookup.missing);
  }
  return { seeds, missing };
}

const SOURCE_LABEL: Record<string, string> = {
  manual: 'entered on the feature',
  policy_uniform: 'tolerance policy (uniform values)',
  cad_model: 'model PMI (CAD policy)',
  cad_model_replaced: 'model PMI, replaced by the policy value',
  auto_detected: 'model PMI (detected)',
};

const BASIS_WORDS: Partial<Record<string, string>> = {
  drawing_note: "the drawing's surface finish note",
  drawing_reading: 'the drawing',
};

const NO_OWN_HANDLING =
  'The part is handled for the machining this follows: no handling of its own';

export function machiningBasis(
  f: MachiningNeedResult['features'][number],
): NonNullable<FeatureOp['basis']> {
  if (f.requirements.length === 0) {
    return {
      requirement: 'none',
      source: `${f.forming ? 'formability' : 'assessment'} of the primary process`,
      reason: f.reasons.join('; '),
    };
  }
  return {
    requirement: f.requirements
      .map(
        (r) =>
          `${r.category} ${r.value}${r.origin ? ` (${r.origin.stated}, ${r.origin.annotationRef})` : ''}`,
      )
      .join('; '),
    source: [
      ...new Set(
        f.requirements.map(
          (r) =>
            (r.origin && BASIS_WORDS[r.origin.basis]) ??
            `${SOURCE_LABEL[r.source] ?? r.source}${r.origin ? `, ${r.origin.basis === 'native_pmi' ? 'native' : 'engineer approved'}` : ''}`,
        ),
      ),
    ].join('; '),
    reason: f.reasons.join('; '),
  };
}

export function priceSecondaryMachining(input: {
  need: MachiningNeedResult;
  instances: readonly FeatureInstance[];
  calculators: MachiningCalculators | null;
  lookupContext: MachiningLookupContext;
  machineFor: MachineForCalculator;
  batchSize: number;
  costContext: Omit<
    EMithranTermsArgs,
    'mhrPerHr' | 'dlrPerHr' | 'setupNDL' | 'cycleNDL' | 'cycleTimeMin' | 'setupTimeMin'
  >;
  disclosures?: string[];
  identityFor?: (
    machineClass: string,
  ) => { processGroup: string; processRoute: string; operation: string } | undefined;
  deburr?: { machine: MHRRateInput; passes?: number | null };
  bench?: {
    machine: MHRRateInput;
    steps: Array<{ operation: string; sec: number | null; source: string }>;
    referenceSetupTimeHr?: number | null;
  };
  handling?: Record<string, { sec: number; name: string }>;
  alreadySetUp?: readonly string[];
  needs?: string;
  gapUnpriced?: boolean;
}): SecondaryMachiningResult {
  const byKey = new Map(input.instances.filter((i) => i.key).map((i) => [i.key!, i]));
  const byLabel = new Map(input.instances.map((i) => [i.label, i]));
  const warnings: string[] = [];
  const features: FeatureMachiningChoice[] = [];

  for (const f of input.need.features.filter((x) => x.verdict === 'needs_machining')) {
    const inst =
      (f.featureKey ? byKey.get(f.featureKey) : undefined) ?? byLabel.get(f.label)!;
    const priced: PricedCandidate[] = [];
    const unpriced: FeatureMachiningChoice['unpriced'] = [];
    const price = (c: {
      operation: string;
      capabilityProcess: string;
    }): PricedCandidate | null => {
      const ofProcess = INSIDE_DIAMETER_GRINDING.has(c.operation)
        ? 'Internal Grinding'
        : c.capabilityProcess;
      const calculator = input.calculators?.[c.operation]
        ? c.operation
        : input.calculators?.[ofProcess]
          ? ofProcess
          : null;
      if (!calculator) {
        unpriced.push({
          operation: c.operation,
          reason: `no calculator for ${c.operation} or ${ofProcess}`,
        });
        return null;
      }
      const machine = input.machineFor(calculator);
      if (!machine || machine.source !== 'mhr_database') {
        unpriced.push({
          operation: c.operation,
          reason: `no HR Rates machine for ${calculator}`,
        });
        return null;
      }
      const parts =
        inst.steps?.length && HOLE_CALCULATORS.has(calculator)
          ? inst.steps.map((st) => ({
              ...inst,
              sizeMm: st.diameterMm,
              depthMm: st.depthMm > 0 ? st.depthMm : null,
              label: `${inst.label} step Ø${st.diameterMm}`,
            }))
          : [inst];
      const runs = parts.map((part) => {
        const { seeds, missing: m } = seedsFor(calculator, part, input.lookupContext);
        return {
          run: runMachiningCalculator(input.calculators, calculator, {
            ...seeds,
            ...spindleLimitSeed(machine, null),
          }),
          missing: m,
        };
      });
      const missing = runs.flatMap((r) =>
        r.run.sec == null ? [...r.missing, ...r.run.missing] : [],
      );
      const run: CalcRun = {
        ...runs[0]!.run,
        sec: runs.every((r) => r.run.sec != null)
          ? runs.reduce((t, r) => t + r.run.sec!, 0)
          : null,
        trace: runs.flatMap((r) => r.run.trace),
        missing,
      };
      if (run.sec == null) {
        unpriced.push({
          operation: c.operation,
          reason: [...missing, ...run.missing].join('; '),
        });
        return null;
      }
      const ops = machine.operators ?? null;
      const runCost =
        ((machine.rate + (ops != null ? (machine.labourRate ?? 0) * ops : 0)) * run.sec) /
        3600;
      const p = {
        operation: c.operation,
        calculator,
        machine,
        sec: run.sec,
        runCost,
        run,
      };
      priced.push(p);
      return p;
    };

    const chosen: PricedCandidate[] = [];
    let complete = true;
    if (f.forming) {
      const p = price(f.forming);
      if (p) chosen.push(p);
      else complete = false;
    }
    if (f.candidates.length > 0) {
      const elsewhere = (p: PricedCandidate) =>
        input.alreadySetUp?.includes(p.machine.machineClass) ? 0 : 1;
      const finishing = f.candidates
        .map(price)
        .filter((p): p is PricedCandidate => p != null)
        .sort((a, b) => elsewhere(a) - elsewhere(b) || a.runCost - b.runCost);
      if (finishing[0]) chosen.push(finishing[0]);
      else complete = false;
    }
    if (!complete || chosen.length === 0) {
      warnings.push(
        `${f.label} needs ${input.needs ?? 'machining'} but ${chosen.length ? 'not every operation' : 'no operation'} could be priced: ${unpriced.map((u) => `${u.operation} (${u.reason})`).join('; ') || 'no operation on file'}.`,
      );
    }
    features.push({
      label: f.label,
      featureType: f.featureType,
      chosen: complete ? chosen : [],
      priced: priced.map(({ run: _r, machine, ...p }) => ({
        ...p,
        machineName: machine.machineName,
      })),
      unpriced,
    });
  }

  type Pick = { f: FeatureMachiningChoice; op: PricedCandidate; inst: FeatureInstance };
  const groups = new Map<
    string,
    { machine: MHRRateInput; operation: string; picks: Pick[] }
  >();
  for (const f of features) {
    for (const op of f.chosen) {
      const k = `${op.machine.machineClass}|${op.operation}`;
      const g = groups.get(k) ?? {
        machine: op.machine,
        operation: op.operation,
        picks: [],
      };
      g.picks.push({ f, op, inst: byLabel.get(f.label)! });
      groups.set(k, g);
    }
  }
  const basisOf = new Map(
    input.need.features
      .filter((x) => x.verdict === 'needs_machining')
      .map((x) => [x.label, machiningBasis(x)]),
  );
  const lines: ProcessLineCost[] = [];
  const setupCharged = new Set<string>(input.alreadySetUp);
  const lineFor = (
    machine: MHRRateInput,
    operation: string,
    sec: number,
    breakdown: FeatureOp[],
    referenceSetupTimeHr?: number | null,
    runs: readonly { label: string; run: CalcRun }[] = [],
  ): ProcessLineCost => {
    const firstOnMachine = !setupCharged.has(machine.machineClass);
    setupCharged.add(machine.machineClass);
    const handling = firstOnMachine ? input.handling?.[machine.machineClass] : undefined;
    if (handling) {
      sec += handling.sec;
      breakdown = [
        ...breakdown,
        { name: handling.name, featureType: 'Part', timeSec: r2(handling.sec), count: 1 },
      ];
    }
    const setup = firstOnMachine
      ? resolveSetupMinutes({
          process: operation,
          referenceSetupTimeHr,
          machineSetupTimeHr: machine.setupTimeHr,
          machineName: machine.machineName,
        })
      : { setupMin: 0, source: 'none' as const };
    if (firstOnMachine && 'warning' in setup && setup.warning)
      warnings.push(setup.warning);
    const ops = machine.operators ?? null;
    if (ops == null && firstOnMachine)
      warnings.push(
        `${machine.machineName ?? machine.machineClass}: no operator count on file, labour not costed on its lines.`,
      );
    const terms = eMithranTerms({
      ...input.costContext,
      mhrPerHr: machine.rate,
      dlrPerHr: ops != null ? (machine.labourRate ?? 0) : 0,
      setupNDL: ops ?? 0,
      cycleNDL: ops ?? 0,
      cycleTimeMin: sec / 60,
      setupTimeMin: setup.setupMin / Math.max(input.batchSize, 1),
    });
    const identity = input.identityFor?.(machine.machineClass);
    const candidate = machine.selection?.balanced?.candidate as
      { machineId?: string } | undefined;
    return {
      process: operation,
      processGroup: identity?.processGroup ?? 'Machining',
      processRoute: identity?.processRoute ?? machineClassName(machine.machineClass),
      operation,
      setupCost: r2(terms.setupCost),
      runCost: r2(terms.total - terms.setupCost),
      totalCost: r2(terms.total),
      cycleTimeMin: r3(sec / 60),
      setupTimeMin: r3(setup.setupMin),
      setupTimeSource: setup.source,
      operators: ops,
      hourlyRate: machine.rate,
      rateSource: 'mhr_database',
      machineClass: machine.machineClass,
      machineName: machine.machineName,
      commodityCode: machine.commodityCode,
      labourRate: machine.labourRate ?? null,
      ...(machine.selection ? { machineSelection: machine.selection } : {}),
      ...(candidate?.machineId ? { mhrId: candidate.machineId } : {}),
      featureBreakdown: breakdown,
      ...(runs.length > 0 ? runOnLine(sumRuns(runs, `${operation} cycle time`)) : {}),
    };
  };
  const occRef = (inst: FeatureInstance | undefined) =>
    inst?.featureId
      ? {
          occurrenceRefs: [
            { featureId: inst.featureId, occurrenceIndex: inst.occurrenceIndex },
          ],
        }
      : {};
  for (const { machine, operation, picks } of groups.values()) {
    const sec = picks.reduce((t, p) => t + p.op.sec, 0);
    lines.push(
      lineFor(
        machine,
        operation,
        sec,
        picks.map(({ f, op, inst }) => ({
          name: f.label,
          featureType: f.featureType,
          timeSec: r2(op.sec),
          count: 1,
          ...occRef(inst),
          basis: basisOf.get(f.label),
        })),
        undefined,
        picks.map(({ f, op }) => ({ label: f.label, run: op.run })),
      ),
    );
  }

  if (input.gapUnpriced) {
    const unpricedBy = new Map<string, { labels: string[]; reasons: Set<string> }>();
    for (const f of features.filter((x) => x.chosen.length === 0)) {
      const op = f.unpriced[0]?.operation ?? 'Machining';
      const g = unpricedBy.get(op) ?? { labels: [], reasons: new Set<string>() };
      g.labels.push(f.label);
      for (const u of f.unpriced) g.reasons.add(u.reason);
      unpricedBy.set(op, g);
    }
    for (const [operation, g] of unpricedBy) {
      const reason = `${g.labels.length} feature${g.labels.length === 1 ? '' : 's'} need${g.labels.length === 1 ? 's' : ''} ${operation} and could not be priced (${[...g.reasons].join('; ').slice(0, 400)}): ${g.labels.slice(0, 12).join(', ')}${g.labels.length > 12 ? ', ...' : ''}`;
      lines.push({
        process: operation,
        processGroup: 'Machining',
        processRoute: 'Machining',
        operation,
        setupCost: 0,
        runCost: 0,
        totalCost: 0,
        cycleTimeMin: 0,
        hourlyRate: 0,
        rateSource: 'no_db_rate',
        machineClass: 'machining',
        machineName: null,
        commodityCode: null,
        labourRate: null,
        physicsGap: {
          gapType: 'unsupported_operation',
          process: operation,
          machineClass: 'machining',
          reason,
        },
      });
    }
  }

  const machined = features
    .filter((f) => f.chosen.length > 0)
    .map((f) => byLabel.get(f.label)!)
    .filter(Boolean);
  if (machined.length > 0 && input.deburr) {
    const edges = input.instances.filter(
      (i) => i.featureType === 'SharpEdge' && i.lengthMm != null,
    );
    const rows: FeatureOp[] = [];
    const runs: { label: string; run: CalcRun }[] = [];
    let sec = 0;
    const gaps: string[] = [];
    for (const inst of machined) {
      const faces = new Set(inst.faceIds);
      const touching = edges.filter((e) => e.faceIds.some((id) => faces.has(id)));
      const lengthMm = touching.reduce((t, e) => t + e.lengthMm!, 0);
      if (lengthMm <= 0) continue;
      const lookup = machiningLookupSeeds('Deburring', input.lookupContext, {});
      const edgeFaces = [...new Set(touching.flatMap((e) => e.faceIds))];
      const run = runMachiningCalculator(input.calculators, 'Deburring', {
        'Burr Edge Length': {
          value: lengthMm,
          source: `CAD: sharp edges touching ${inst.label}`,
          ...(edgeFaces.length
            ? {
                ref: {
                  kind: 'faces' as const,
                  label: `sharp edges touching ${inst.label}`,
                  faceIds: edgeFaces,
                },
              }
            : {}),
        },
        ...(input.deburr.passes != null
          ? { Passes: variableSeed(input.deburr.passes, 'defaultNumDeburrPassesEdge') }
          : {}),
        'Deburr Setups': { value: 0, source: NO_OWN_HANDLING },
        'Handling Time': { value: 0, source: NO_OWN_HANDLING },
        ...(lookup?.seeds ?? {}),
      });
      if (run.sec == null) {
        gaps.push(...(lookup?.missing ?? []), ...run.missing);
        continue;
      }
      sec += run.sec;
      runs.push({ label: inst.label, run });
      rows.push({
        name: inst.label,
        featureType: inst.featureType,
        timeSec: r2(run.sec),
        count: 1,
        ...occRef(inst),
      });
    }
    if (gaps.length)
      warnings.push(
        `Deburring after machining not fully priced: ${[...new Set(gaps)].join('; ')}.`,
      );
    if (rows.length === 0 && gaps.length === 0)
      warnings.push(
        'Deburring after machining: no CAD sharp edge touches a machined feature (re-run analysis if edges are missing).',
      );
    if (rows.length > 0) {
      if (input.deburr.machine.source === 'mhr_database')
        lines.push(
          lineFor(input.deburr.machine, 'Deburring', sec, rows, undefined, runs),
        );
      else
        warnings.push(
          'Deburring after machining not costed: no deburr machine in HR Rates.',
        );
    }
  }

  if (machined.length > 0 && input.bench) {
    const m = input.bench.machine;
    for (const step of input.bench.steps) {
      if (step.sec == null) {
        lines.push({
          process: step.operation,
          processGroup: input.identityFor?.(m.machineClass)?.processGroup ?? 'Machining',
          processRoute:
            input.identityFor?.(m.machineClass)?.processRoute ??
            machineClassName(m.machineClass),
          operation: step.operation,
          setupCost: 0,
          runCost: 0,
          totalCost: 0,
          cycleTimeMin: 0,
          hourlyRate: 0,
          rateSource: 'no_db_rate',
          machineClass: m.machineClass,
          machineName: m.machineName,
          commodityCode: null,
          labourRate: null,
          physicsGap: {
            gapType: 'unsupported_operation',
            process: step.operation,
            machineClass: m.machineClass,
            reason: step.source,
          },
        });
        warnings.push(`${step.operation} not priced: ${step.source}`);
        continue;
      }
      if (m.source !== 'mhr_database') {
        warnings.push(
          `${step.operation} not costed: no ${machineClassName(m.machineClass)} in HR Rates.`,
        );
        continue;
      }
      lines.push(
        lineFor(
          m,
          step.operation,
          step.sec,
          [{ name: 'Part', featureType: 'Part', timeSec: r2(step.sec), count: 1 }],
          input.bench.referenceSetupTimeHr,
        ),
      );
    }
  }

  warnings.push(...(input.disclosures ?? []));
  return { lines, features, warnings };
}
