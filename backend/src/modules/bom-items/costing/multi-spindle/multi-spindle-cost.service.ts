import { Injectable } from '@nestjs/common';

import { loadMultiSpindleCalculatorSpec } from './calculators/multi-spindle-calculator-spec';
import {
  quoteMultiSpindle,
  type MultiSpindleMaterial,
  type MultiSpindlePart,
  type MultiSpindleQuote,
} from './multi-spindle-quote';
import {
  MULTI_SPINDLE_MACHINE_CLASS,
  MULTI_SPINDLE_MACHINE_COLUMNS,
  MULTI_SPINDLE_PROCESS_GROUP,
  MULTI_SPINDLE_ROUTES,
  type MultiSpindleRouteKey,
  type SplitRule,
  type SplitRules,
} from './multi-spindle-route';
import {
  multiSpindleStockReference,
  selectBar,
  unitSystemFor,
  type BarForm,
  type SelectedBar,
} from './multi-spindle-stock';
import { DatabaseService } from '../../../../common/database/database.service';
import { CalculatorCatalogService } from '../../services/calculator-catalog.service';
import { SandMachineService } from '../casting/sand/sand-machine.service';
import { readStagedReference } from '../casting/sand/sand-reference.service';
import { MachiningLookupService } from '../machining/lookup/machining-lookup.service';
import {
  computeDrillCycle,
  computeTapCycle,
  computeTurningCostSummary,
  spindleLimitSeed,
  detectMaterialClass,
  type MachineClassId,
  type MachiningCostInput,
} from '../machining/process/cost-machining-engine';
import { cylindersToTurn } from '../machining/process/turned-diameters';

import type { HoleGroupWork, ThreadGroupWork } from './multi-spindle-work';
import type { DbClient } from '../../../../common/db/postgrest-client';
import type { CostContext } from '../casting/casting-finishing';
import type { SandReference } from '../casting/sand/sand-reference';
import type { LiveToolHole } from '../machining/capability/live-tooling';
import type { MHRRateInput } from '../shared/core/cost-engine';
import type { SandMachine } from '../casting/sand/sand-machines';

const SOURCE_VERSION = '2026-Multi-Spindle';

export const MULTI_SPINDLE_ROUTE_KEY = 'multiSpindleRoute';

export const BAR_FORM_OF_STOCK: Readonly<Record<string, BarForm>> = {
  round_bar: 'round',
  hex_bar: 'hex',
  square_bar: 'square',
};

const SAME_DIAMETER_MM = 0.05;

export function partOutsideMm(
  form: BarForm,
  turned: { diameterMm: number; lengthMm: number },
  boxSidesMm: readonly number[],
): number {
  if (form === 'round') return turned.diameterMm;
  const axis = boxSidesMm.reduce(
    (best, d, i) =>
      Math.abs(d - turned.lengthMm) < Math.abs(boxSidesMm[best] - turned.lengthMm)
        ? i
        : best,
    0,
  );
  const across = boxSidesMm.filter((_, i) => i !== axis);
  return across.length ? (form === 'hex' ? Math.min(...across) : Math.max(...across)) : 0;
}

export function timeHoleGroups(input: {
  groups: MachiningCostInput['holeGroups'];
  liveHoles: readonly LiveToolHole[];
  drill: (
    diameterMm: number,
    depthMm: number | null,
    holes: number,
    occurrences?: MachiningCostInput['holeGroups'][number]['occurrences'],
  ) => { sec: number | null; missing: string[] };
}): HoleGroupWork[] {
  const live = input.liveHoles.map((h) => ({ diameterMm: h.diameterMm, left: h.count }));
  const take = (diameterMm: number, count: number) => {
    let taken = 0;
    for (const h of live) {
      if (taken >= count || Math.abs(h.diameterMm - diameterMm) > SAME_DIAMETER_MM)
        continue;
      const n = Math.min(h.left, count - taken);
      h.left -= n;
      taken += n;
    }
    return taken;
  };
  const timed = (
    diameterMm: number,
    depthMm: number | null,
    endCount: number,
    liveCount: number,
    occurrences?: MachiningCostInput['holeGroups'][number]['occurrences'],
  ): HoleGroupWork => {
    const end =
      endCount > 0
        ? input.drill(
            diameterMm,
            depthMm,
            endCount,
            liveCount === 0 ? occurrences : undefined,
          )
        : { sec: 0, missing: [] };
    const tool =
      liveCount > 0
        ? input.drill(
            diameterMm,
            depthMm,
            liveCount,
            endCount === 0 ? occurrences : undefined,
          )
        : { sec: 0, missing: [] };
    return {
      diameterMm,
      depthMm,
      endCount,
      endSec: end.sec ?? 0,
      liveCount,
      liveSec: tool.sec ?? 0,
      missing: [...end.missing, ...tool.missing],
    };
  };
  return input.groups
    .filter((g) => g.diameter_mm > 0 && g.count > 0)
    .map((g) => {
      const liveCount = take(g.diameter_mm, g.count);
      return timed(
        g.diameter_mm,
        g.depth_mm ?? null,
        g.count - liveCount,
        liveCount,
        g.occurrences,
      );
    });
}

export function timeThreadGroups(input: {
  threads: MachiningCostInput['threads'];
  tap: (
    thread: MachiningCostInput['threads'][number],
    count: number,
  ) => { sec: number | null; missing: string[] };
}): ThreadGroupWork[] {
  return input.threads
    .filter((t) => t.count > 0)
    .map((t) => {
      const liveCount = Math.min(t.count, Math.max(0, t.liveCount ?? 0));
      const endCount = t.count - liveCount;
      const end = endCount > 0 ? input.tap(t, endCount) : { sec: 0, missing: [] };
      const tool = liveCount > 0 ? input.tap(t, liveCount) : { sec: 0, missing: [] };
      return {
        size: t.size,
        endCount,
        endSec: end.sec ?? 0,
        liveCount,
        liveSec: tool.sec ?? 0,
        missing: [...end.missing, ...tool.missing],
      };
    });
}

export interface MultiSpindleCostRequest {
  client: DbClient;
  accessToken: string;
  location: string;
  turning: Omit<MachiningCostInput, 'mhrRate' | 'tappingRate'>;
  turningRate: MHRRateInput;
  tappingRate: MHRRateInput;
  liveHoles: readonly LiveToolHole[];
  form: BarForm;
  material: MultiSpindleMaterial;
  forceRoute?: string;
  overrides: Record<string, unknown> | null | undefined;
  batchSize: number;
  usdToLocal: number;
  costContext: CostContext;
}

export interface MultiSpindleCostResult {
  quote: MultiSpindleQuote | null;
  bar: SelectedBar | null;
  part: MultiSpindlePart | null;
  missing: string[];
  warnings: string[];
}

@Injectable()
export class MultiSpindleCostService {
  constructor(
    private readonly database: DatabaseService,
    private readonly machines: SandMachineService,
    private readonly catalog: CalculatorCatalogService,
    private readonly lookup: MachiningLookupService,
  ) {}

  private cached: SandReference | null = null;
  private rules: SplitRules | null = null;

  async reference(): Promise<{ reference: SandReference | null; missing: string[] }> {
    if (this.cached) return { reference: this.cached, missing: [] };
    const read = await readStagedReference(
      this.database,
      SOURCE_VERSION,
      MULTI_SPINDLE_PROCESS_GROUP,
      787,
    );
    if (read.reference) this.cached = read.reference;
    return read;
  }

  async splitRules(): Promise<SplitRules> {
    if (this.rules) return this.rules;
    const pairs = [
      ['Ring', 'Rough Turning'],
      ['SimpleHole', 'Drilling'],
    ] as const;
    const counts = [...new Set(MULTI_SPINDLE_ROUTES.map((r) => r.spindles))];
    const found = await Promise.all(
      pairs.flatMap(([feature, operation]) =>
        counts.map(async (spindles) => {
          const s = await this.lookup.getMultiSpindleOpSplit(
            feature,
            operation,
            spindles,
          );
          const rule: SplitRule | null =
            s.dataFound && s.thresholdRatio != null
              ? { passes: s.numberOfOperations, threshold: s.thresholdRatio }
              : null;
          return [`${feature}|${operation}|${spindles}`, rule] as const;
        }),
      ),
    );
    const byKey = new Map<string, SplitRule | null>(found);
    const rules: SplitRules = (feature, operation, spindles) =>
      byKey.get(`${feature}|${operation}|${spindles}`) ?? null;
    this.rules = rules;
    return rules;
  }

  async price(req: MultiSpindleCostRequest): Promise<MultiSpindleCostResult> {
    const none = (
      bar: SelectedBar | null,
      part: MultiSpindlePart | null,
      ...missing: string[]
    ): MultiSpindleCostResult => ({ quote: null, bar, part, missing, warnings: [] });
    const turned = req.turning.turnedGeometry;
    if (!turned)
      return none(
        null,
        null,
        "the part's turned diameter and length (the part is measured by its analysis, which starts by itself)",
      );
    const part: MultiSpindlePart = {
      lengthMm: turned.lengthMm,
      volumeMm3: req.turning.volume,
    };
    const [{ reference, missing: refMissing }, calculators, byClass, rules] =
      await Promise.all([
        this.reference(),
        this.catalog.loadMultiSpindleCalculators(req.accessToken),
        this.machines.getMachinesByClass(
          req.client,
          [MULTI_SPINDLE_MACHINE_CLASS],
          req.location,
          MULTI_SPINDLE_MACHINE_COLUMNS,
        ),
        this.splitRules(),
      ]);
    if (!reference) return none(null, part, ...refMissing);
    const { reference: stockRef, missing: stockMissing } =
      multiSpindleStockReference(reference);
    if (!stockRef) return none(null, part, ...stockMissing);
    const spec = loadMultiSpindleCalculatorSpec();
    const absent = spec.calculators
      .filter((c) => !calculators[c.name])
      .map((c) => c.name);
    if (absent.length)
      return none(
        null,
        part,
        `the Multi-Spindle Machining calculators are not in the database (run migration 1095): ${absent.join(', ')}`,
      );
    const machines = byClass[MULTI_SPINDLE_MACHINE_CLASS] ?? [];
    if (machines.length === 0)
      return none(
        null,
        part,
        `HR Rates has no multi-spindle machines (class ${MULTI_SPINDLE_MACHINE_CLASS}) for ${req.location}`,
      );

    const outsideMm = partOutsideMm(req.form, turned, [
      req.turning.maxLength,
      req.turning.maxWidth,
      req.turning.maxHeight,
    ]);
    const bar = selectBar(
      { outsideMm, form: req.form, lengthMm: part.lengthMm },
      stockRef,
      unitSystemFor(req.location),
    );
    if ('missing' in bar) return none(null, part, bar.missing);

    const matClass = detectMaterialClass(req.turning.materialGrade);
    const timeOn = (rate: MHRRateInput) => {
      const engine = computeTurningCostSummary(
        {
          ...req.turning,
          mhrRate: { ...rate, numberSpindles: null },
          tappingRate: req.tappingRate,
          roughTurningOpSplit: null,
          blankResult: {
            form: `${bar.form}_bar`,
            sizeLabel: bar.sizeLabel,
            billetVolMm3: bar.sectionAreaMm2 * (part.lengthMm + bar.facingStockMm),
            utilizationPct: null,
            barDiameterMm: bar.circumscribedMm,
          },
        },
        MULTI_SPINDLE_MACHINE_CLASS as MachineClassId,
      );
      const spindle = spindleLimitSeed(rate, req.turning.location);
      const holes = timeHoleGroups({
        groups: req.turning.holeGroups,
        liveHoles: req.liveHoles,
        drill: (d, depth, n, occurrences) =>
          computeDrillCycle(
            d,
            req.turning.materialGrade,
            depth,
            req.turning.workbook,
            req.turning.machiningCalculators,
            n,
            occurrences,
            spindle,
          ),
      });
      const threads = timeThreadGroups({
        threads: req.turning.threads,
        tap: (t, count) =>
          computeTapCycle(
            { ...t, count },
            matClass,
            req.turning.workbook,
            req.turning.machiningCalculators,
            spindle,
          ),
      });
      return { engine, holes, threads };
    };
    const timings = new Map<string, ReturnType<typeof timeOn>>();
    const timingFor = (m: SandMachine | null) => {
      const spindleRpm = m ? Number(m.specs.spindle_speed_rpm) : NaN;
      const liveRpm = m ? Number(m.specs.live_tooling_speed_rpm) : NaN;
      const rate: MHRRateInput =
        m && Number.isFinite(spindleRpm) && spindleRpm > 0
          ? {
              ...req.turningRate,
              machineName: m.name,
              mhrRecordId: m.id,
              maxSpindleRpm: spindleRpm,
              liveToolingMaxRpm: Number.isFinite(liveRpm) && liveRpm > 0 ? liveRpm : null,
            }
          : req.turningRate;
      const key =
        rate === req.turningRate
          ? 'rate'
          : `${rate.maxSpindleRpm}|${rate.liveToolingMaxRpm}|${m!.id}`;
      const held = timings.get(key);
      if (held) return held;
      const timed = timeOn(rate);
      timings.set(key, timed);
      return timed;
    };
    const engineFor = (m: SandMachine | null) => {
      const { engine, holes, threads } = timingFor(m);
      return {
        lines: engine.processLines,
        liveMilling: [...new Set((req.turning.latheMilling ?? []).map((op) => op.name))],
        holes,
        threads,
        turned: cylindersToTurn(turned, bar.circumscribedMm),
      };
    };

    const keyOf = (v: unknown): MultiSpindleRouteKey | null =>
      MULTI_SPINDLE_ROUTES.find((r) => r.key === v)?.key ?? null;
    const quote = quoteMultiSpindle({
      ref: reference,
      spec,
      calculators,
      machines,
      rules,
      bar,
      part,
      material: req.material,
      engineFor,
      chosen: keyOf(req.forceRoute) ?? keyOf(req.overrides?.[MULTI_SPINDLE_ROUTE_KEY]),
      batchSize: req.batchSize,
      costContext: req.costContext,
      usdToLocal: req.usdToLocal,
    });
    return {
      quote,
      bar,
      part,
      missing: [],
      warnings: [
        ...new Set([
          ...timingFor(quote.route?.machine ?? null).engine.warnings,
          ...quote.warnings,
        ]),
      ],
    };
  }
}
