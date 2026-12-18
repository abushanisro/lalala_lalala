import type { BlankSpecDto } from '../../dto/blank-spec.dto';
import type { CostSummaryDto, ProcessLineCost } from '../../dto/cost-breakdown.dto';
import { runView } from '../casting/casting-calculator-seeds';
import { computeSustainability } from '../shared/core/cost-engine';
import {
  DIES,
  FORGING_PROCESS_GROUP,
  type ForgingRoute,
  type ForgingRouteGap,
} from './forging-route';

const r2 = (n: number) => Math.round(n * 100) / 100;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

function uncosted(reason: string): ProcessLineCost {
  return {
    process: 'Forging',
    processGroup: FORGING_PROCESS_GROUP,
    processRoute: 'Forging',
    operation: 'Forging',
    setupCost: 0,
    runCost: 0,
    totalCost: 0,
    cycleTimeMin: 0,
    hourlyRate: 0,
    rateSource: 'no_db_rate',
    machineClass: 'forging',
    machineName: null,
    commodityCode: null,
    labourRate: null,
    physicsGap: {
      gapType: 'unsupported_operation',
      process: 'Forging',
      machineClass: 'forging',
      reason,
    },
  };
}

const RUN_NAMES: Record<string, [string, string]> = {
  forgedVolume: ['Forging - Forged volume', 'Mult Volume'],
  stock: ['Forging - Bar stock', 'Material Cost'],
  flashLand: ['Forging - Flash land', 'Flash Thickness'],
  pressForce: ['Forging - Press force', 'Required Force'],
  trimForce: ['Forging - Trim force', 'Required Force'],
  hammerEnergy: ['Forging - Hammer energy', 'Required Energy'],
  ringPreform: ['Forging - Ring preform', 'Preform Wall'],
};

export function forgingBlankSpec(
  route: ForgingRoute,
  finishedKg: number | null,
): BlankSpecDto {
  const gross = route.material.boughtKg;
  const net = Math.min(
    gross,
    finishedKg != null && finishedKg > 0 ? finishedKg : route.material.netKg,
  );
  const wasteKg = Math.max(0, gross - net);
  const trimmedKg = Math.max(
    net,
    route.flash ? route.material.netKg : route.material.forgedKg,
  );
  return {
    form: 'forging',
    sizeLabel: `${route.label}: ${r3(trimmedKg)} kg forging${route.flash && route.material.forgedKg > trimmedKg ? ` (${r3(route.material.forgedKg)} kg with its flash)` : ''}, from a Ø${route.barDiameterMm} mm bar × ${r2(route.multLengthMm)} mm mult`,
    forgedWeightKg: r3(trimmedKg),
    grossWeightKg: r3(gross),
    netWeightKg: r3(net),
    utilizationPct: gross > 0 ? r2((100 * net) / gross) : 0,
    wasteKg: r3(wasteKg),
    wasteCost: r2(wasteKg * route.material.costPerKgUsd),
  };
}

export function buildForgingCostSummary(input: {
  forging: {
    route: ForgingRoute | null;
    finishedKg?: number | null;
    routes: ForgingRoute[];
    gaps: ForgingRouteGap[];
    note: string | null;
    missing: string[];
    warnings: string[];
  };
  materialGrade: string | null;
  materialCostPerKg: number;
  materialSource: 'db' | 'default';
  batchSize: number;
  warnings: string[];
  ratesSource: string;
  secondaryMachining?: { lines: ProcessLineCost[]; warnings: string[] } | null;
}): CostSummaryDto {
  const { route } = input.forging;
  const warnings = [
    ...(input.forging.note ? [input.forging.note] : []),
    ...input.warnings,
    ...input.forging.warnings,
  ];
  if (!route)
    warnings.push(
      `Forging cannot be costed: ${input.forging.missing.join('; ') || 'no forging route could be built'}`,
    );
  const machining = input.secondaryMachining ?? null;
  if (machining) warnings.push(...machining.warnings);
  const processLines = [
    ...(route
      ? route.lines
      : [
          uncosted(
            `Forging cannot be costed: ${input.forging.missing.join('; ') || 'no forging route could be built'}`,
          ),
        ]),
    ...(machining?.lines ?? []),
  ];
  if (route && !route.complete)
    warnings.push(
      'The forging route is incomplete: a step no machine can do is shown as a named gap, and the total excludes it.',
    );
  const materialCost = route?.material.costUsd ?? 0;
  const totalProcessCost = processLines.reduce((s, l) => s + l.totalCost, 0);
  const netKg = route?.material.netKg ?? 0;
  const grossKg = route?.material.boughtKg ?? 0;
  const calculatorRuns = route
    ? Object.fromEntries([
        ...Object.entries(route.material.runs)
          .filter(([k]) => RUN_NAMES[k])
          .map(([k, r]) => [
            `Forging ${k}`,
            runView(RUN_NAMES[k]![0], RUN_NAMES[k]![1], r),
          ]),
        ...(route.tooling
          ? [['Forging dies', runView(DIES, 'Cost per Part', route.tooling.run)]]
          : []),
      ])
    : {};
  return {
    ...(route
      ? { blankSpec: forgingBlankSpec(route, input.forging.finishedKg ?? null) }
      : {}),
    materialCost: r2(materialCost),
    materialGrade: input.materialGrade ?? 'Unknown',
    grossWeightKg: r3(grossKg),
    materialCostPerKg: route ? route.material.costPerKgUsd : input.materialCostPerKg,
    materialSource: input.materialSource,
    processLines,
    totalProcessCost: r2(totalProcessCost),
    totalCost: r2(materialCost + totalProcessCost),
    cycleTimes: {
      laserMin: 0,
      pressBrakeMin: 0,
      tappingMin: 0,
      deburrMin: 0,
      totalMin: r3(processLines.reduce((s, l) => s + l.cycleTimeMin, 0)),
    },
    batchSize: input.batchSize,
    family: 'forged',
    sustainability: computeSustainability(
      input.materialGrade,
      route ? route.material.costPerKgUsd : input.materialCostPerKg,
      netKg,
      grossKg,
      input.batchSize,
      processLines,
    ),
    warnings: warnings.filter(Boolean),
    ratesSource: input.ratesSource,
    ...(Object.keys(calculatorRuns).length ? { calculatorRuns } : {}),
    ...(route
      ? { castingMetal: { partKg: netKg, chargedKg: route.material.boughtKg } }
      : {}),
    ...(route
      ? {
          forging: {
            route: route.key,
            routeLabel: route.label,
            complexity: route.complexity,
            barDiameterMm: route.barDiameterMm,
            multLengthMm: route.multLengthMm,
            heating: route.heating,
            hits: route.hits,
            forming: route.forming,
            trimForceKn: route.trimForceKn,
            flash: route.flash,
            complete: route.complete,
            options: [
              ...input.forging.routes.map((r) => ({
                route: r.key,
                label: r.label,
                complete: r.complete,
                totalCost: r.totalUsd,
                reason: r.complete
                  ? null
                  : `${r.lines
                      .filter((l) => l.physicsGap)
                      .map((l) => l.process)
                      .join(', ')} not costed`,
              })),
              ...input.forging.gaps.map((g) => ({
                route: g.key,
                label: g.label,
                complete: false,
                totalCost: null,
                reason: g.reason,
              })),
            ],
          },
        }
      : {}),
    ...(route?.tooling
      ? {
          forgingDies: {
            sets: route.tooling.dieSets,
            costUsd: route.tooling.toolingCostUsd,
            perPartUsd: route.tooling.perPartUsd,
            detail: `${route.tooling.dieSets} set(s): finishing die ${route.tooling.finishDieUsd} USD and trim die ${route.tooling.trimDieUsd} USD each`,
          },
        }
      : {}),
  };
}
