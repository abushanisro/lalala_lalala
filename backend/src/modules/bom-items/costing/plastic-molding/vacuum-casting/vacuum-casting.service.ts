import { Injectable } from '@nestjs/common';

import { loadVacuumCastingCalculatorSpec } from './calculators/vacuum-casting-calculator-spec';
import {
  parseCastingResin, resinFor, resolveVacuumCastingReference, VACUUM_CASTING_SOURCE_VERSION,
  type ReferenceRow, type VacuumCastingReference, type VacuumCastingRegion,
} from './vacuum-casting-reference';
import {
  buildVacuumCastingRoute, VACUUM_CASTING_CLASS, VACUUM_CASTING_ROUTE_CLASSES, VACUUM_CASTING_ROUTE_ID, wholeQuantity,
  type SiliconePrice, type StereolithographyInputs, type VacuumCastingPart, type VacuumCastingResin, type VacuumCastingRoute,
} from './vacuum-casting-route';
import { DatabaseService } from '../../../../../common/database/database.service';
import { escapeLikePattern, quoteFilterValue } from '../../../../../common/db/postgrest-filter';
import { CASTING_RESIN_FORM, isCastingResin } from '../../../../raw-materials/material-moldability';
import { CalculatorCatalogService } from '../../../services/calculator-catalog.service';
import { RAPID_PROTOTYPING } from '../../additive/additive-domain';
import { loadRapidPrototypingCalculatorSpec } from '../../additive/calculators/rapid-prototyping-calculator-spec';
import { lineToLocal } from '../../casting/sand/sand-cost';
import { SandMachineService } from '../../casting/sand/sand-machine.service';
import { resolveSandReference, type SandReference, type StagedLookup } from '../../casting/sand/sand-reference';
import { readStagedReference, rowsForRegion } from '../../casting/sand/sand-reference.service';
import { RATES_SOURCE_LABEL } from '../../shared/core/default-rates.constants';
import { findRouteDataGaps } from '../../shared/core/engine-kernel';
import { undercutCountFromDraftSummary } from '../draft-signals';
import { insertsOf } from '../insert/insert-molding';
import { partBboxLongestFirst, type MoldingSummary } from '../molding-input';
import { sideActionSignals } from '../side-action-signals';

import type { DbClient } from '../../../../../common/db/postgrest-client';
import type { RateSnapshot } from '../../../../../common/exchange-rate/exchange-rate.service';
import type { VacuumCastingBreakdown } from '../../../dto/cost-breakdown.dto';
import type { RouteResultDto } from '../../../dto/route-comparison.dto';
import type { CostContext } from '../../casting/casting-finishing';
import type { SandMachine } from '../../casting/sand/sand-machines';
import type { CapabilityReasonCode } from '../../shared/capability/machine-capability';

/** No inspection, scrap or yield terms: a casting's steps are costed as machine and operator time, like every step-costed route. */
const COST_CONTEXT: CostContext = { qairPerHr: 0, inspTimeMin: 0, samplingRate: 0, yieldPct: 1, netMatCost: 0, netWeightKg: 0, scrapPricePerKg: 0 };
const ROUTE_LABEL = 'Vacuum Casting';
/** The reference's manual insert load times (memory/Assembly molding, migration 863). */
const INSERT_REFERENCE = { sourceVersion: '2026-AssyMolding', label: 'Assembly Molding', stagedBy: 863 };

const r2 = (n: number) => Math.round(n * 100) / 100;
const positive = (v: unknown): number | null => { const n = v == null || v === '' ? NaN : Number(v); return Number.isFinite(n) && n > 0 ? n : null; };

export interface VacuumCastingRequest {
  client: DbClient;
  accessToken: string;
  location: string;
  /** The part: its measurements, the words its material is stated in (a flame rating is read from them), and its Cost Guide. */
  item: {
    volume?: number | null; surfaceArea?: number | null; maxLength?: number | null; maxWidth?: number | null; maxHeight?: number | null;
    material?: string | null; materialGrade?: string | null; description?: string | null; scenarioOverrides?: Record<string, unknown> | null;
  };
  summary: MoldingSummary;
  grade: string | null;
  /** The part's own material as Raw Materials has it: its type decides the resin that imitates it, its stock form says when it is a casting resin itself. */
  materialType: string | null;
  stockForm: string | null;
  batchSize: number;
  annualVolume: number | null;
  productionLifeYears: number;
  /** USD -> the location's currency. */
  usdToLocal: number;
  rates: RateSnapshot;
  comparisonWarnings: readonly string[];
}

type ReferenceRows = (ReferenceRow & { category: string })[];

/**
 * Prices a molded part as a vacuum casting, as one route of the Plastic Molding comparison: loads vacuum casting's reference rows
 * (migrations 1179 and 1181), its calculators (1182), the location's machines and the casting resin, builds the route
 * (vacuum-casting-route.ts) and returns it in the location's currency. A part that cannot be cast, or a figure that is not on file, makes
 * the route not feasible with the reason; nothing is substituted.
 */
@Injectable()
export class VacuumCastingService {
  constructor(
    private readonly database: DatabaseService,
    private readonly machines: SandMachineService,
    private readonly catalog: CalculatorCatalogService,
  ) {}

  private rows: ReferenceRows | null = null;
  private readonly staged = new Map<string, SandReference>();

  /** Vacuum casting's staged rows (read once; a read error is reported and not cached). Reference data every signed-in person may read. */
  private async referenceRows(client: DbClient): Promise<{ rows: ReferenceRows | null; missing: string[] }> {
    if (this.rows) return { rows: this.rows, missing: [] };
    const { data, error } = await client.from('machining_reference_data')
      .select('category, key, value, unit_type, source_region, raw').eq('source_version', VACUUM_CASTING_SOURCE_VERSION);
    if (error) return { rows: null, missing: [`vacuum casting reference data (${error.message})`] };
    const rows = (data as ReferenceRows | null) ?? [];
    if (rows.length === 0) return { rows: null, missing: [`vacuum casting reference data is not staged (source version ${VACUUM_CASTING_SOURCE_VERSION}, migrations 1179 and 1181)`] };
    this.rows = rows;
    return { rows, missing: [] };
  }

  /** Another domain's staged reference this route reads a figure of (read once). */
  private async stagedReference(of: { sourceVersion: string; label: string; stagedBy: number }): Promise<SandReference | null> {
    const hit = this.staged.get(of.sourceVersion);
    if (hit) return hit;
    const read = await readStagedReference(this.database, of.sourceVersion, of.label, of.stagedBy);
    if (read.reference) this.staged.set(of.sourceVersion, read.reference);
    return read.reference;
  }

  /**
   * The casting resin the part is cast in: the part's own material when it is a casting resin, else the resin the reference maps its
   * plastic to (a part stated as UL 94 V-0 takes the flame retardant resin whatever its plastic). Or why there is none.
   */
  private async resin(req: VacuumCastingRequest, reference: VacuumCastingReference): Promise<{ resin: VacuumCastingResin } | { reason: string }> {
    const own = isCastingResin(req.stockForm);
    const stated = [req.item.material, req.item.materialGrade, req.grade, req.item.description].filter((s): s is string => !!s).join(' ');
    const mapping = own ? null : resinFor(reference, req.materialType, stated);
    const name = own ? (req.grade ?? '').trim() : mapping?.resin ?? '';
    if (!name) {
      return {
        reason: req.materialType
          ? `No casting resin on record imitates ${req.materialType}: choose a casting resin in Material Grade to cost the part as a vacuum casting.`
          : 'The part has no material: choose its plastic, or a casting resin, in Material Grade.',
      };
    }
    const like = escapeLikePattern(name);
    const { data, error } = await req.client.from('raw_materials')
      .select('id, name, grade, density_kg_m3, cost_usa, cost_india, stock_form')
      .ilike('stock_form', `%${CASTING_RESIN_FORM}%`)
      .or(`name.ilike.${quoteFilterValue(like)},grade.ilike.${quoteFilterValue(like)}`)
      .limit(1);
    const row = (data as Record<string, unknown>[] | null)?.[0];
    if (error || !row) return { reason: `The casting resin "${name}" is not in Raw Materials (migration 1179).` };
    const { data: props } = await req.client.from('raw_material_properties').select('property_key, value_num, value_text').eq('raw_material_id', String(row.id));
    const properties = (props as { property_key: string; value_num: number | string | null; value_text: string | null }[] | null) ?? [];
    const india = req.location === 'India';
    const basis = properties.find((p) => p.property_key === (india ? 'vacuum_casting_price_india_basis' : 'vacuum_casting_price_usa_basis'))?.value_text ?? null;
    return {
      resin: {
        id: String(row.id), name: typeof row.name === 'string' && row.name ? row.name : name, densityKgM3: positive(row.density_kg_m3),
        costPerKgUsd: positive(india ? row.cost_india : row.cost_usa), priceBasis: basis, figures: parseCastingResin(properties),
        imitates: mapping ? { material: req.grade ?? req.materialType ?? 'the part\'s plastic', basis: mapping.basis } : null,
      },
    };
  }

  /** The region's list price of mould silicone, in USD. */
  private silicone(reference: VacuumCastingReference, region: VacuumCastingRegion, rates: RateSnapshot): SiliconePrice | { reason: string } {
    const listed = reference.siliconePricePerKg[region];
    if (listed.currency === 'USD') return { usdPerKg: listed.value, listPrice: listed.value, currency: 'USD', perUsd: 1, source: listed.source };
    const toUsd = rates.convertOptional(listed.currency, 'USD');
    if (toUsd == null || !(toUsd > 0)) return { reason: `no exchange rate on file for ${listed.currency}, the currency of the mould silicone's list price` };
    return { usdPerKg: listed.value * toUsd, listPrice: listed.value, currency: listed.currency, perUsd: Math.round((1 / toUsd) * 10000) / 10000, source: listed.source };
  }

  /** What a master pattern is printed with; null when the Rapid Prototyping reference or its stereolithography calculator is not in the database. */
  private async stereolithography(accessToken: string): Promise<StereolithographyInputs | null> {
    const [ref, calculators] = await Promise.all([this.stagedReference(RAPID_PROTOTYPING.reference), this.catalog.loadRapidPrototypingCalculators(accessToken)]);
    return ref && calculators[RAPID_PROTOTYPING.calc.resinCuring] ? { ref, spec: loadRapidPrototypingCalculatorSpec(), calculators } : null;
  }

  async route(req: VacuumCastingRequest): Promise<RouteResultDto> {
    const region: VacuumCastingRegion = req.location === 'India' ? 'India' : 'USA';
    const { rows, missing: rowsMissing } = await this.referenceRows(req.client);
    if (!rows) return notCostable(rowsMissing, 'SPEC_NOT_ON_FILE', req.comparisonWarnings);
    const variables = rows.filter((r) => r.category === 'variable');
    const lookups = rows.filter((r) => r.category === 'lookup_table');
    const { reference, missing } = resolveVacuumCastingReference(variables, lookups);
    if (!reference) return notCostable([`Vacuum casting reference data is incomplete: ${missing.join(', ')} (migration 1179).`], 'SPEC_NOT_ON_FILE', req.comparisonWarnings);

    const picked = await this.resin(req, reference);
    if ('reason' in picked) return notCostable([picked.reason], 'INPUT_MISSING', req.comparisonWarnings);
    const silicone = this.silicone(reference, region, req.rates);
    if ('reason' in silicone) return notCostable([silicone.reason], 'SPEC_NOT_ON_FILE', req.comparisonWarnings);

    const spec = loadVacuumCastingCalculatorSpec();
    const inserts = insertsOf([], req.item.scenarioOverrides, req.summary.insertCandidateCount);
    const [calculators, machinesByClass, stereolithography, insertRef] = await Promise.all([
      this.catalog.loadVacuumCastingCalculators(req.accessToken),
      this.machines.getMachinesByClass(req.client, VACUUM_CASTING_ROUTE_CLASSES, req.location),
      this.stereolithography(req.accessToken),
      inserts.length > 0 ? this.stagedReference(INSERT_REFERENCE) : Promise.resolve(null),
    ]);
    const absent = spec.calculators.filter((c) => !calculators[c.name]).map((c) => c.name);
    if (absent.length) return notCostable([`The vacuum casting calculators are not in the database (run migration 1182): ${absent.join(', ')}.`], 'SPEC_NOT_ON_FILE', req.comparisonWarnings);
    if (!(machinesByClass[VACUUM_CASTING_CLASS.machine] ?? []).length) {
      return notCostable([`HR Rates has no vacuum casting machine for ${req.location} (machine class ${VACUUM_CASTING_CLASS.machine}; migration 1181 adds them for the USA and India).`], 'NO_MACHINE_SELECTED', req.comparisonWarnings);
    }

    const sideActions = sideActionSignals(req.summary.plasticFeatureGraph);
    const part: VacuumCastingPart = {
      box: partBboxLongestFirst(req.item), volumeMm3: req.item.volume ?? 0, surfaceAreaMm2: req.item.surfaceArea ?? 0,
      wallMm: positive(req.summary.wallThicknessNominalMm), maxWallMm: positive(req.summary.wallThicknessMaxMm),
      undercuts: sideActions?.undercutFeatures ?? undercutCountFromDraftSummary(req.summary),
    };
    const built = buildVacuumCastingRoute({
      ref: resolveSandReference({ variables: rowsForRegion(variables, region), lookups: rowsForRegion(lookups, region) as StagedLookup[] }),
      reference, spec, calculators, part, resin: picked.resin, silicone, machinesByClass, insertRef, stereolithography, costContext: COST_CONTEXT,
      scenario: { batchSize: req.batchSize, ...wholeQuantity(req.annualVolume, req.productionLifeYears, req.batchSize), inserts },
    });
    if (!built.ok) return notCostable(built.reasons.map((r) => `Vacuum casting: ${r}.`), 'DIMENSIONS_UNAVAILABLE', req.comparisonWarnings);
    return routeResult(built.route, picked.resin, machinesByClass, req);
  }
}

/** The route that could not be priced: not feasible, with why. */
function notCostable(reasons: string[], code: CapabilityReasonCode, comparisonWarnings: readonly string[]): RouteResultDto {
  return {
    routeId: VACUUM_CASTING_ROUTE_ID, routeLabel: ROUTE_LABEL, processFamily: 'cutting', toolingVolumeNote: null, autoRoutable: true,
    processLines: [], materialCost: 0, abrasiveCost: 0, totalProcessCost: 0, totalCost: null, isFeasible: false, dataComplete: false, dataGaps: [],
    cycleTimes: { cuttingMin: 0, pressBrakeMin: 0, tappingMin: 0, deburrMin: 0, totalMin: 0 },
    badges: { lowestCost: false, fastest: false, bestQuality: false },
    capability: { cuttingCapable: false, pressBrakeCapable: false, overallCapable: false, confidence: 'low', estimatedTonnage: null, reasonCodes: [code], warnings: reasons },
    warnings: [...reasons, ...comparisonWarnings], ratesSource: RATES_SOURCE_LABEL,
  };
}

/** What the cost rests on that no source publishes, named: the time standards, an estimated resin price, a machine whose price or size is estimated. */
function estimatesOf(route: VacuumCastingRoute, resin: VacuumCastingResin, machinesByClass: Readonly<Record<string, readonly SandMachine[]>>): string[] {
  const used = new Set(route.lines.map((l) => l.mhrId).filter((id): id is string => !!id));
  const machines = Object.values(machinesByClass).flat().filter((m) => used.has(m.id));
  return [
    'The minutes of each manual step, the silicone around the master, the resin in the gate and cup, the share of the oven moulds take and the hand finishing of the master are estimates: no source publishes them.',
    ...(resin.priceBasis && /^estimate/i.test(resin.priceBasis) ? [`${resin.name}: its price. ${resin.priceBasis}`] : []),
    ...machines.filter((m) => m.specs.price_basis === 'estimate').map((m) => `${m.name}: its price is an estimate (no list price is published here).`),
    ...machines.filter((m) => m.specs.chamber_basis === 'estimate').map((m) => `${m.name}: its chamber size is an estimate.`),
    ...machines.filter((m) => m.specs.setup_basis === 'estimate' && (m.setupTimeHr ?? 0) > 0).map((m) => `${m.name}: its setup time is an estimate.`),
  ];
}

/** The priced route as the comparison lists it, in the location's currency (the route is built in USD, the units of HR Rates; its tooling stays in USD). */
function routeResult(route: VacuumCastingRoute, resin: VacuumCastingResin, machinesByClass: Readonly<Record<string, readonly SandMachine[]>>, req: VacuumCastingRequest): RouteResultDto {
  const k = req.usdToLocal;
  const lines = route.lines.map((l) => (k === 1 ? l : lineToLocal(l, k)));
  const gaps = findRouteDataGaps(lines);
  const materialCost = r2(route.material.costUsd * k);
  const totalProcessCost = r2(lines.reduce((s, l) => s + l.totalCost, 0));
  const totalMin = r2(lines.reduce((s, l) => s + l.cycleTimeMin, 0));
  const feasible = route.complete && gaps.length === 0;
  const why = gaps.map((g) => `${g.process}: ${g.reason}`);
  const breakdown: VacuumCastingBreakdown = {
    resin: { name: resin.name, imitates: resin.imitates?.material ?? null, basis: resin.imitates?.basis ?? null, priceBasis: resin.priceBasis, perCastingKg: route.material.massKg },
    cavities: route.cavities, layout: route.layout, mould: route.mould, mouldComplexity: route.complexity, mouldComplexityReason: route.complexityReason,
    castingsPerMould: route.castingsPerMould, moulds: route.moulds, mouldsCuredTogether: route.mouldsCuredTogether, quantity: route.quantity,
    quantitySource: route.quantitySource, timeInMouldMin: route.timeInMouldMin, toolingUsd: route.toolingUsd,
    costPerPartWithTooling: route.costPerPartWithToolingUsd != null ? r2(route.costPerPartWithToolingUsd * k) : null,
    tooling: route.tooling.map(({ key, description, detail, costUsd, perPartUsd, amortizationParts }) => ({ key, description, detail, costUsd, perPartUsd, amortizationParts })),
    estimates: estimatesOf(route, resin, machinesByClass),
  };
  const machine = lines.find((l) => l.machineClass === VACUUM_CASTING_CLASS.machine)?.machineName;
  return {
    routeId: VACUUM_CASTING_ROUTE_ID, routeLabel: machine ? `${ROUTE_LABEL} — ${machine}` : ROUTE_LABEL, processFamily: 'cutting', toolingVolumeNote: null, autoRoutable: true,
    processLines: lines, materialCost, abrasiveCost: 0, totalProcessCost,
    totalCost: feasible ? r2(materialCost + totalProcessCost) : null, isFeasible: feasible, dataComplete: gaps.length === 0, dataGaps: gaps,
    // ranked beside the molding routes on the cost a part with tooling (molding-recommendation.ts)
    costPerPartWithTooling: feasible ? breakdown.costPerPartWithTooling : null,
    cycleTimes: { cuttingMin: 0, pressBrakeMin: totalMin, tappingMin: 0, deburrMin: 0, totalMin },
    badges: { lowestCost: false, fastest: false, bestQuality: false },
    capability: {
      cuttingCapable: feasible, pressBrakeCapable: feasible, overallCapable: feasible, confidence: feasible ? 'medium' : 'low', estimatedTonnage: null,
      reasonCodes: feasible ? [] : ['NO_MACHINE_SELECTED'], warnings: feasible ? [] : why,
    },
    warnings: [
      ...(resin.imitates ? [`Cast in ${resin.name}, the casting resin that stands in for ${resin.imitates.material} (${resin.imitates.basis}). A vacuum casting is polyurethane, not ${resin.imitates.material}.`] : []),
      `Vacuum casting: ${route.moulds} silicone mould${route.moulds === 1 ? '' : 's'} of ${route.cavities} cavit${route.cavities === 1 ? 'y' : 'ies'} for ${route.quantity} parts (${route.castingsPerMould} castings a cavity; ${route.complexity}: ${route.complexityReason}).`,
      ...route.warnings, ...breakdown.estimates, ...req.comparisonWarnings,
    ],
    ratesSource: RATES_SOURCE_LABEL,
    vacuumCasting: breakdown,
  };
}
