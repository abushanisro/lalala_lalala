import {
  INSERT_MOLDING_ROUTES,
  insertLoading,
  type LoadingStep,
  type MoldInsert,
} from '../insert/insert-molding';
import { MULTI_SHOT_PROCESS_GROUP } from '../../shared/core/part-family-process-group';
import { gap } from '../../casting/casting-finishing';

import type {
  CalculationTraceStep,
  CostSummaryDto,
  ProcessLineCost,
  SourceRef,
} from '../../../dto/cost-breakdown.dto';
import { calc, inputStep, resultStep } from '../calculators/plastic-cycle-time-seeds';
import { runReferenceCalculator } from '../../shared/calculators/reference-calculator';
import type { CostContext } from '../../casting/casting-finishing';
import type { SandMachine } from '../../casting/sand/sand-machines';
import type { SandReference } from '../../casting/sand/sand-reference';
import type { DomainCalculatorSpec } from '../../shared/calculators/domain-calculator-spec';
import type { ReferenceCalculatorDef } from '../../shared/calculators/reference-calculator';
import type { InjectionMoldingCostInput } from '../process/cost-injection-molding-engine';

export { MULTI_SHOT_PROCESS_GROUP };

export const MULTI_SHOT_DOMAIN = 'assembly_plastic_molding';
export const MULTI_SHOT_PRESS_CLASS = 'assembly_plastic_molding_multi_shot_molding';
export const MULTI_SHOT_LOADER_CLASS = 'assembly_plastic_molding_pick_and_place';
export const COMPONENT_LOADING_CALC = 'Assembly Plastic Molding - Component loading';
export const MULTI_SHOT_CYCLE_CALC = 'Assembly Plastic Molding - Multi-shot cycle';

export const MULTI_SHOT_ROUTE_KEY = 'multiShotRoute';
export const MULTI_SHOT_SHOTS_KEY = 'multiShotShots';

export const MULTI_SHOT_DESIGN_HOURS_FACTOR = 1.2;

export const MULTI_SHOT_ROUTES = [
  {
    key: 'horizontal',
    label: 'Multi-shot · horizontal press',
    orientation: 'Horizontal',
  },
  { key: 'vertical', label: 'Multi-shot · vertical press', orientation: 'Vertical' },
] as const;
export type MultiShotRouteKey = (typeof MULTI_SHOT_ROUTES)[number]['key'];
export const multiShotRouteId = (key: string) => `ms-${key}`;
export const MULTI_SHOT_ROUTE_IDS: readonly string[] = MULTI_SHOT_ROUTES.map((r) =>
  multiShotRouteId(r.key),
);
export const multiShotRouteKeyOf = (routeId: string): MultiShotRouteKey | null =>
  MULTI_SHOT_ROUTES.find((r) => multiShotRouteId(r.key) === routeId)?.key ?? null;

export const COMPONENT_LOADING_STEP: LoadingStep = {
  process: 'Pick and Place',
  processGroup: MULTI_SHOT_PROCESS_GROUP,
  machineClass: MULTI_SHOT_LOADER_CLASS,
  calculator: COMPONENT_LOADING_CALC,
  domain: MULTI_SHOT_DOMAIN,
  loadTimeTable: 'tblComponentLoadTime',
  noun: 'component',
};

const num = (v: unknown): number | null =>
  v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);
const r2 = (n: number) => Math.round(n * 100) / 100;

type PressRecord = NonNullable<InjectionMoldingCostInput['pressTiming']> & {
  goodPartYield?: number | null;
};

export interface MultiShotPress {
  machine: SandMachine;
  orientation: string;
  units: number;
  stations: number;
  rotatingStack: boolean;
  indexSec: number;
  clampT: number;
  shotPerUnitG: number;
  timing: PressRecord | null;
}

export function multiShotPressOf(
  machine: SandMachine,
  typed: { maxTonnage: number | null; shotCapacityG: number | null },
  timing: PressRecord | null,
): MultiShotPress | null {
  const s = machine.specs;
  const units = num(s['injection_units']);
  const stations = num(s['stations']);
  const indexSec = num(s['tool_index_time_s']);
  if (
    units == null ||
    stations == null ||
    indexSec == null ||
    typed.maxTonnage == null ||
    typed.shotCapacityG == null
  )
    return null;
  return {
    machine,
    orientation: String(s['orientation'] ?? ''),
    units,
    stations,
    rotatingStack: s['rotating_stack'] === true,
    indexSec,
    clampT: typed.maxTonnage,
    shotPerUnitG: typed.shotCapacityG,
    timing,
  };
}

export interface MultiShotShot {
  name: string;
  source: 'bom' | 'part' | 'cost_guide';
  itemId: string | null;
  grade: string | null;
  volumePct: number | null;
  input: InjectionMoldingCostInput;
}

export interface ShotNeed {
  clampT: number | null;
  shotGppsG: number | null;
  reason: string | null;
}

export interface ShotEntry {
  grade: string;
  volumePct: number;
}

export function shotEntriesOf(
  overrides: Record<string, unknown> | null | undefined,
): ShotEntry[] {
  const raw = overrides?.[MULTI_SHOT_SHOTS_KEY];
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((e) => {
    const r = (e ?? {}) as Record<string, unknown>;
    const pct = num(r['volumePct']);
    return typeof r['grade'] === 'string' &&
      r['grade'].trim() &&
      pct != null &&
      pct > 0 &&
      pct < 100
      ? [{ grade: r['grade'].trim(), volumePct: pct }]
      : [];
  });
}

export function pressGaps(press: MultiShotPress, needs: readonly ShotNeed[]): string[] {
  const n = needs.length;
  const gaps: string[] = [];
  if (press.units < n)
    gaps.push(`${n} shots need ${n} injection units; it has ${press.units}`);
  if (press.stations < n)
    gaps.push(`${n} shots need ${n} mold stations; it has ${press.stations}`);
  const biggest = Math.max(...needs.map((s) => s.shotGppsG ?? 0));
  if (biggest > press.shotPerUnitG)
    gaps.push(`a shot of ${r2(biggest)} g GPPS is over a unit's ${press.shotPerUnitG} g`);
  const clamp = needs.reduce((t, s) => t + (s.clampT ?? 0), 0);
  if (clamp > press.clampT)
    gaps.push(
      `the shots inject together and need ${r2(clamp)} t of clamp; it has ${r2(press.clampT)} t`,
    );
  return gaps;
}

export interface MultiShotRoute {
  key: MultiShotRouteKey;
  label: string;
  summary: CostSummaryDto;
  complete: boolean;
  press: MultiShotPress | null;
  shotCycles: number[];
  cycleSec: number | null;
  loaderName: string | null;
  loadSecPerPart: number | null;
}

export const isGapLine = (l: ProcessLineCost) => l.physicsGap != null;

export interface CycleRefs {
  longest: SourceRef;
  load: SourceRef;
  index: SourceRef;
}

export type CycleRun = (
  longestShotSec: number,
  loadSec: number,
  indexSec: number,
  refs?: CycleRefs,
) => { sec: number; trace: CalculationTraceStep[] } | null;

export function multiShotCycleRun(
  calculators: Readonly<Record<string, ReferenceCalculatorDef>>,
): CycleRun {
  return (longest, load, index, refs) => {
    const val = (value: number, source: string, ref: SourceRef | undefined) => ({
      value,
      source,
      ...(ref ? { ref } : {}),
    });
    const run = runReferenceCalculator(
      calculators,
      MULTI_SHOT_CYCLE_CALC,
      {
        'Longest Shot Cycle': val(
          longest,
          "the longest of the shots' injection cycles on this press",
          refs?.longest,
        ),
        'Load Time': val(
          load,
          load > 0
            ? 'the component loading of the shot (Pick and Place)'
            : 'no components to load',
          refs?.load,
        ),
        'Tool Index Time': val(
          index,
          'the press: toolIndexTime (memory/Countries data, migration 1085)',
          refs?.index,
        ),
      },
      'Shot Cycle',
    );
    return run.value == null ? null : { sec: run.value, trace: run.trace };
  };
}

export function priceMultiShotRoutes(input: {
  shots: readonly MultiShotShot[];
  needs: readonly ShotNeed[];
  presses: readonly MultiShotPress[];
  components: readonly MoldInsert[];
  loading: {
    ref: SandReference;
    spec: DomainCalculatorSpec;
    calculators: Readonly<Record<string, ReferenceCalculatorDef>>;
    loaders: readonly SandMachine[];
    costContext: CostContext;
  };
  batchSize: number;
  mold: NonNullable<InjectionMoldingCostInput['multiShotMold']>;
  onPress: (shot: MultiShotShot, press: MultiShotPress) => InjectionMoldingCostInput;
  runEngine: (input: InjectionMoldingCostInput) => CostSummaryDto;
  cycle: CycleRun;
  toLocal: (line: ProcessLineCost) => ProcessLineCost;
  appendLines: (dto: CostSummaryDto, lines: ProcessLineCost[]) => CostSummaryDto;
}): MultiShotRoute[] {
  const method = (
    input.loading.ref.text('loadManualOrRobotic') ?? '6-Axis'
  ).toLowerCase();
  const loadRoute =
    INSERT_MOLDING_ROUTES.find((r) => r.loading === method) ?? INSERT_MOLDING_ROUTES[2];
  const loading =
    input.components.length > 0
      ? insertLoading({
          ...input.loading,
          inserts: input.components,
          route: loadRoute,
          batchSize: input.batchSize,
          step: COMPONENT_LOADING_STEP,
        })
      : null;
  const loadSec = loading?.secPerPart ?? 0;
  const loadTrace = loading?.step.line.calculationTrace ?? [];
  const withComponents = (i: InjectionMoldingCostInput): InjectionMoldingCostInput => ({
    ...i,
    inserts: input.components,
  });
  const loadRef = (cavities: number, cavitiesRef: SourceRef | undefined): SourceRef =>
    loading
      ? calc('Load Time: the component loading of the shot', [
          inputStep(
            'Component loading per part',
            's',
            loadSec,
            "Pick and Place: the loader's time per part",
            loadTrace.length > 0
              ? {
                  kind: 'calculation',
                  name: `${COMPONENT_LOADING_STEP.process}: ${loading.step.machine?.name ?? loadRoute.label}`,
                  evidence: null,
                  steps: loadTrace,
                }
              : undefined,
          ),
          inputStep(
            'Cavities per Mold',
            null,
            cavities,
            'The costed cavity count',
            cavitiesRef,
          ),
          resultStep(
            'Load Time',
            's',
            loadSec * cavities,
            '{Component loading per part} * {Cavities per Mold}',
          ),
        ])
      : calc('Load Time: no components', [
          inputStep(
            'Components loaded',
            null,
            0,
            "The part's BOM children that are not shots: none",
          ),
          resultStep('Load Time', 's', 0, 'No components to load'),
        ]);

  const priceOn = (press: MultiShotPress) => {
    const others = input.shots.slice(1).map((shot) => {
      let mold: number | null = null;
      let moldRef: SourceRef | null = null;
      const summary = input.runEngine({
        ...withComponents(input.onPress(shot, press)),
        shotCycle: (sec, _cavities, refs) => {
          mold = sec;
          moldRef = refs?.molding ?? null;
          return null;
        },
      });
      return {
        shot,
        summary,
        mold: mold as number | null,
        moldRef: moldRef as SourceRef | null,
      };
    });
    let first: number | null = null;
    let cycleSec: number | null = null;
    const base = input.runEngine({
      ...withComponents(input.onPress(input.shots[0]!, press)),
      multiShotMold: input.mold,
      shotCycle: (sec, cavities, refs) => {
        first = sec;
        const longest = Math.max(sec, ...others.map((o) => o.mold ?? 0));
        const m = press.machine;
        const run = input.cycle(longest, loadSec * cavities, press.indexSec, {
          longest: calc('Longest Shot Cycle: every station molds at once', [
            inputStep(
              `${input.shots[0]!.name} cycle`,
              's',
              sec,
              `${input.shots[0]!.name}: its injection cycle on this press`,
              refs?.molding,
            ),
            ...others.map((o) =>
              inputStep(
                `${o.shot.name} cycle`,
                's',
                o.mold ?? 0,
                `${o.shot.name}: its injection cycle on this press`,
                o.moldRef ?? undefined,
              ),
            ),
            resultStep(
              'Longest Shot Cycle',
              's',
              longest,
              "The longest of the shots' cycles",
            ),
          ]),
          load: loadRef(cavities, refs?.cavities),
          index: {
            kind: 'machine',
            machineId: m.id,
            machineName: m.name,
            machineClass: m.machineClass,
            location: m.location,
            column: 'tool_index_time_s',
          },
        });
        cycleSec = run?.sec ?? null;
        return run;
      },
    });
    const extra: ProcessLineCost[] = [];
    for (const o of others) {
      const molding = o.summary.processLines.find(
        (l) => l.machineClass === MULTI_SHOT_PRESS_CLASS,
      );
      if (molding?.physicsGap)
        extra.push({
          ...gap(
            `Multi-Shot Molding (${o.shot.name})`,
            MULTI_SHOT_PROCESS_GROUP,
            MULTI_SHOT_PRESS_CLASS,
            'reason' in molding.physicsGap ? molding.physicsGap.reason : 'not costed',
          ),
        });
      extra.push(
        ...o.summary.processLines
          .filter((l) => l.process === 'Material Drying')
          .map((l) => ({ ...l, process: `Material Drying (${o.shot.name})` })),
      );
    }
    if (loading) extra.push(input.toLocal(loading.step.line));
    let summary = input.appendLines(base, extra);
    const otherMaterial = others.reduce((t, o) => t + o.summary.materialCost, 0);
    summary = {
      ...summary,
      materialCost: summary.materialCost + otherMaterial,
      totalCost: summary.totalCost + otherMaterial,
    };
    return {
      summary,
      complete: !summary.processLines.some(isGapLine),
      press,
      shotCycles: [first, ...others.map((o) => o.mold)].map((s) =>
        s == null ? 0 : r2(s),
      ),
      cycleSec: cycleSec != null ? r2(cycleSec) : null,
    };
  };

  return MULTI_SHOT_ROUTES.map((route) => {
    const pool = input.presses.filter((p) => p.orientation === route.orientation);
    const capable = pool.filter((p) => pressGaps(p, input.needs).length === 0);
    const priced = capable
      .map(priceOn)
      .sort(
        (a, b) =>
          Number(b.complete) - Number(a.complete) ||
          a.summary.totalCost - b.summary.totalCost,
      );
    const best = priced[0];
    const loader = {
      loaderName: loading?.step.machine?.name ?? null,
      loadSecPerPart: loading?.secPerPart != null ? r2(loading.secPerPart) : null,
    };
    if (best) return { key: route.key, label: route.label, ...best, ...loader };
    const nearest = [...pool].sort(
      (a, b) =>
        pressGaps(a, input.needs).length - pressGaps(b, input.needs).length ||
        a.clampT - b.clampT,
    )[0];
    const why =
      pool.length === 0
        ? `no ${route.orientation.toLowerCase()} multi-shot press on file for this location`
        : `no ${route.orientation.toLowerCase()} press molds the ${input.shots.length} shots (nearest, ${nearest!.machine.name}: ${pressGaps(nearest!, input.needs).join('; ')})`;
    const base = input.runEngine(input.shots[0]!.input);
    const summary = input.appendLines(
      {
        ...base,
        processLines: base.processLines.filter(
          (l) =>
            l.machineClass !== MULTI_SHOT_PRESS_CLASS &&
            l.process !== 'Injection Molding',
        ),
      },
      [
        gap(
          'Multi-Shot Molding',
          MULTI_SHOT_PROCESS_GROUP,
          MULTI_SHOT_PRESS_CLASS,
          `${why[0]!.toUpperCase()}${why.slice(1)}.`,
        ),
      ],
    );
    return {
      key: route.key,
      label: route.label,
      summary,
      complete: false,
      press: null,
      shotCycles: [],
      cycleSec: null,
      ...loader,
    };
  });
}

export function chooseMultiShotRoute(
  routes: readonly MultiShotRoute[],
  chosen: string | null | undefined,
): MultiShotRoute {
  const set = routes.find((r) => r.key === chosen);
  if (set) return set;
  const complete = routes
    .filter((r) => r.complete)
    .sort((a, b) => a.summary.totalCost - b.summary.totalCost);
  return (
    complete[0] ??
    [...routes].sort(
      (a, b) =>
        a.summary.processLines.filter(isGapLine).length -
        b.summary.processLines.filter(isGapLine).length,
    )[0]!
  );
}
