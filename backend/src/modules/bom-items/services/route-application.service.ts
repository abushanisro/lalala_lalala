import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ProductAnalyticsService } from '../../../common/analytics/product-analytics.service';
import { AuditService } from '../../../common/audit/audit.service';
import { DatabaseService } from '../../../common/database/database.service';
import { ExchangeRateService } from '../../../common/exchange-rate/exchange-rate.service';
import { BomItemCostingService } from '../bom-item-costing.service';
import { BOMItemsService } from '../bom-items.service';
import { excludedOperationsOf, withoutExcluded } from '../excluded-operations';
import { AnalysisStatusService } from './analysis-status.service';

interface User {
  id: string;
  email?: string;
  [key: string]: any;
}

import {
  calculatorRunColumns,
  NO_CALCULATION,
  type LookupMatches,
} from '../costing/shared/calculator-run';
import {
  catalogRowForLine,
  identityRows,
  type CatalogRow,
} from '../process-catalog/catalog-row-for-line';
import { blocksApply, MISSING_ANALYSIS_TEXT } from '../analysis-status';
import {
  ApplyRouteDto,
  AUTO_ROUTE_ID,
  CUSTOM_ROUTE_NOTE,
  type ApplyRouteResult,
  ApplyCustomRouteDto,
  type ApplyCustomRouteResult,
} from '../dto/apply-route.dto';
import type { CalculationTraceStep, PhysicsGap } from '../dto/cost-breakdown.dto';
import { LOCATION_INFO } from '../costing/shared/core/default-rates.constants';
import {
  findRouteDataGaps,
  isNoCostFeature,
  isPerPartCharge,
  lineDataGap,
  NO_COST_FEATURE,
  noCostFeatureLine,
  persistableCycleSec,
  selectAppliableRoute,
  type RouteDataGapLine,
} from '../costing/shared/core/engine-kernel';
import { RouteResultDto } from '../dto/route-comparison.dto';
import {
  PersistedLineCurrency,
  resolvePersistedCostCurrencyBasis,
} from '../costing/shared/core/persisted-currency-contract';
import { COST_ENGINE_CONTRACT_VERSION } from '../costing/shared/core/persisted-process-cost';
import { PlasticReferenceService } from '../costing/plastic-molding/lookup/plastic-reference.service';
import {
  MACHINE_RATE_COLUMNS,
  machineRateUsd,
  type MachineRateColumns,
} from '../costing/shared/capability/machine-selection/machine-rate-usd';

function noCostFeatureReasons(
  lines: readonly (RouteDataGapLine & { operation?: string })[],
): string[] {
  return [
    ...lines.filter(isNoCostFeature).map((l) => l.operation ?? l.process),
    ...findRouteDataGaps(lines).map((g) => `${g.process}: ${g.reason}`),
  ];
}

const OPERATION_MAX = 255;

function noCostFeatureColumns(operation: string): Record<string, unknown> {
  return {
    process_route: NO_COST_FEATURE,
    operation:
      operation.length > OPERATION_MAX
        ? `${operation.slice(0, OPERATION_MAX - 1)}…`
        : operation,
    mhr_id: null,
    benchmark_mhr_id: null,
    machine_rate: 0,
    labor_rate: 0,
    direct_rate: 0,
    line_hourly_rate: 0,
    line_labour_rate: null,
    setup_time: 0,
    cycle_time: null,
    charge_basis: 'per_part',
    setup_cost_per_part: 0,
    total_cycle_cost_per_part: 0,
    total_cost_per_part: 0,
    machine_cost_per_part: null,
    labor_cost_per_part: null,
    other_cost_per_part: null,
    ...NO_CALCULATION,
    setup_time_source: 'none',
  };
}

@Injectable()
export class RouteApplicationService {
  private readonly logger = new Logger(RouteApplicationService.name);

  constructor(
    private readonly bomItemsService: BOMItemsService,
    private readonly costing: BomItemCostingService,
    private readonly databaseService: DatabaseService,
    private readonly exchangeRateService: ExchangeRateService,
    private readonly audit: AuditService,
    private readonly analysisStatusService: AnalysisStatusService,
    private readonly plasticReference: PlasticReferenceService,
    @Optional() private readonly analytics?: ProductAnalyticsService,
  ) {}

  async requireAnalysis(id: string, user: User, token: string): Promise<void> {
    const status = await this.analysisStatusService.forItem(
      await this.bomItemsService.findOne(id, user.id, token),
      token,
    );
    const blocking = blocksApply(status.missing);
    if (blocking.length === 0) return;
    throw new ConflictException({
      code: 'analysis_not_ready',
      message: `This part is not analysed yet: ${blocking.map((m) => MISSING_ANALYSIS_TEXT[m]).join(', then ')}.`,
      missing: blocking,
    });
  }

  async applyRoute(
    id: string,
    dto: ApplyRouteDto,
    user: User,
    token: string,
    options: { fallbackToRecommended?: boolean } = {},
  ): Promise<ApplyRouteResult> {
    let appliedGroup: string = NO_COST_FEATURE;
    const result = await this.audit.auditedRowChange(
      'bom_items',
      id,
      'cost.applied',
      async () => {
        await this.requireAnalysis(id, user, token);
        const location = dto.location;

        const localOut: { routes?: RouteResultDto[]; localCurrency?: string } = {};
        const comparison = await this.costing.getRouteComparison(
          id,
          user.id,
          token,
          dto.batchSize,
          location,
          undefined,
          localOut,
        );
        const batchSize = comparison.resolvedInputs.batchSize;

        const recommended =
          comparison.recommendedRouteId ??
          selectAppliableRoute(comparison.routes)?.routeId ??
          null;
        const askedFor = dto.routeId === AUTO_ROUTE_ID ? recommended : dto.routeId;
        const kept = comparison.routes.find((r) => r.routeId === askedFor);
        const recommendedFeasible = comparison.routes.some(
          (r) => r.routeId === recommended && r.isFeasible,
        );
        const replacedBecause =
          !askedFor || options.fallbackToRecommended !== true || askedFor === recommended
            ? null
            : !kept
              ? 'is not a route for this part any more (its process changed)'
              : !kept.isFeasible && recommendedFeasible
                ? `is not feasible for this part (${kept.capability.warnings[0] ?? 'machine capability constraints not met'})`
                : null;
        const replaced = replacedBecause != null;
        const routeId = replaced ? recommended : askedFor;
        const retired = routeId
          ? null
          : await this.retireRouteOfAnotherProcess(
              id,
              comparison.routes.map((r) => r.routeId),
              token,
            );
        const retiredNote = retired
          ? ` The operations of the earlier route ${retired} were removed: they priced the part's previous process.`
          : '';
        if (!routeId) {
          throw new BadRequestException(
            `${comparison.noCompatibleProcessMessage ?? "The part's process has no route to apply."}${retiredNote}`,
          );
        }

        const route = comparison.routes.find((r) => r.routeId === routeId);
        if (!route) {
          throw new NotFoundException(
            `Route '${routeId}' not available for this part. ` +
              `Available: ${comparison.routes.map((r) => r.routeId).join(', ')}`,
          );
        }

        const notMade =
          route.capability.warnings[0] ??
          route.warnings?.[0] ??
          'machine capability constraints not met';
        const unmade = [
          ...(route.isFeasible
            ? []
            : [
                route.capability.reasonCodes.includes('INPUT_MISSING')
                  ? `${route.routeLabel} is not costed: ${notMade}`
                  : `${route.routeLabel} is not feasible for this part: ${notMade}`,
              ]),
          ...(route.compatibility?.incompatibilities ?? []).map(
            (i) => `${i.count} x ${i.featureType}: ${i.reason}`,
          ),
        ];

        const localRoute = localOut.routes?.find((r) => r.routeId === routeId);
        const localLines = localRoute?.processLines ?? [];
        if ((route.processLines ?? []).length > 0 && localLines.length === 0) {
          throw new BadRequestException(
            `Route '${routeId}' produced no pre-conversion process lines — cannot persist ` +
              `local-currency costs. No records were written.`,
          );
        }

        const processGroup =
          localLines.find((l) => l.processGroup && !l.stockStep)?.processGroup ??
          NO_COST_FEATURE;
        appliedGroup = processGroup;
        if (localLines.length === 0 && unmade.length === 0)
          unmade.push(
            `${route.routeLabel}: no operations to cost on this part (its cost is the material)`,
          );
        const lines = [
          ...localLines,
          ...unmade.map((reason) => noCostFeatureLine({ reason, processGroup })),
        ];
        const insertedOps = await this.writeProcessLinesAsRecords(
          id,
          lines,
          batchSize,
          location,
          user,
          token,
          `auto_fill_from_route:${routeId}`,
          {
            lineCurrency:
              localOut.localCurrency ?? LOCATION_INFO[location]?.code ?? 'USD',
            localCurrency:
              localOut.localCurrency ?? LOCATION_INFO[location]?.code ?? null,
            rateFromLocal: null,
          },
        );

        this.logger.log(
          `[apply-route] partId=${id} route=${routeId} wrote ${insertedOps.length} ops`,
        );
        const noCostFeatures = noCostFeatureReasons(lines);

        return {
          created: insertedOps.length,
          operations: insertedOps,
          routeLabel: route.routeLabel,
          routeId: routeId,
          ...(replacedBecause && askedFor
            ? { replacedRouteId: askedFor, replacedBecause }
            : {}),
          ...(noCostFeatures.length ? { noCostFeatures } : {}),
        };
      },
      { route: dto.routeId, custom: false },
    );
    this.analytics?.capture(
      'route_applied',
      { bom_item_id: id, process_group: appliedGroup, route: 'standard' },
      { userId: user.id },
    );
    return result;
  }

  async retireRouteOfAnotherProcess(
    id: string,
    offeredRouteIds: readonly string[],
    token: string,
  ): Promise<string | null> {
    const db = this.databaseService.getClient(token);
    const { data, error } = await db
      .from('process_cost_records')
      .select('notes')
      .eq('bom_item_id', id)
      .eq('is_active', true);
    if (error)
      throw new InternalServerErrorException(
        `Could not read the applied route: ${error.message}`,
      );
    const applied = ((data ?? []) as Array<{ notes: string | null }>)
      .map((r) => /^auto_fill_from_route:(.+)$/.exec(r.notes ?? '')?.[1])
      .find((routeId): routeId is string => !!routeId);
    if (!applied || offeredRouteIds.includes(applied)) return null;
    const { error: removeErr } = await db
      .from('process_cost_records')
      .delete()
      .eq('bom_item_id', id)
      .eq('is_active', true)
      .eq('notes', `auto_fill_from_route:${applied}`);
    if (removeErr)
      throw new InternalServerErrorException(
        `Could not remove the operations of the earlier route ${applied}: ${removeErr.message}`,
      );
    this.logger.log(
      `[apply-route] partId=${id} removed the operations of ${applied}: not a route for the part's process`,
    );
    return applied;
  }

  async applyCustomRoute(
    id: string,
    dto: ApplyCustomRouteDto,
    user: User,
    token: string,
  ): Promise<ApplyCustomRouteResult> {
    const result = await this.audit.auditedRowChange(
      'bom_items',
      id,
      'cost.applied',
      async () => {
        await this.requireAnalysis(id, user, token);
        const location = dto.location;

        const comparison = await this.costing.getRouteComparison(
          id,
          user.id,
          token,
          dto.batchSize,
          location,
        );
        const batchSize = comparison.resolvedInputs.batchSize;
        const rates = await this.exchangeRateService.getSnapshot(
          token,
          await this.bomItemsService.organizationOfItem(id, token),
        );
        const baseRoute = comparison.routes.find(
          (r) => r.routeId === dto.baseCuttingRouteId,
        );
        if (!baseRoute) {
          throw new NotFoundException(
            `Base cutting route '${dto.baseCuttingRouteId}' not available for this part. ` +
              `Available: ${comparison.routes.map((r) => r.routeId).join(', ')}`,
          );
        }
        if (!baseRoute.processLines?.length) {
          throw new BadRequestException(
            `Base cutting route '${dto.baseCuttingRouteId}' returned no process lines — cannot build a custom route from it`,
          );
        }

        const availableByName = new Map(
          baseRoute.processLines.map((l) => [l.process, l]),
        );
        const db = this.databaseService.getClient(token);
        const orderedLines: Array<{
          process: string;
          machineClass: string;
          machineName: string | null;
          hourlyRate: number;
          labourRate?: number | null;
          cycleTimeMin: number;
          machineSelection?: {
            balanced?: {
              candidate?: { machineId?: string | null; processGroup?: string | null };
            };
          };
        }> = [];
        const needsManualCycleTime: string[] = [];

        for (const step of dto.steps) {
          const real = availableByName.get(step.process);
          if (real) {
            orderedLines.push(real);
            continue;
          }
          if (!step.processGroup || !step.processRoute || !step.machineClass) {
            throw new BadRequestException(
              `'${step.process}' is not a real, geometry-computed operation for this part, and no real ` +
                `process identity (processGroup/processRoute/machineClass) was supplied to resolve it from the catalog. ` +
                `Geometry-computed operations available: ${[...availableByName.keys()].join(', ')}`,
            );
          }
          const { data: mappingRows } = await db
            .from('process_calculator_mappings')
            .select('id')
            .eq('process_group', step.processGroup)
            .eq('process_route', step.processRoute)
            .eq('operation', step.process)
            .eq('machine_class', step.machineClass)
            .eq('is_active', true)
            .limit(1);
          if (!mappingRows?.length) {
            throw new BadRequestException(
              `'${step.process}' (${step.processGroup} / ${step.processRoute} / ${step.machineClass}) is not a ` +
                `real, active operation in process_calculator_mappings.`,
            );
          }
          const rate = await this.resolveRealMachineRate(
            step.machineClass,
            location,
            token,
          );
          orderedLines.push({
            process: step.process,
            machineClass: step.machineClass,
            machineName: rate?.machineName ?? null,
            hourlyRate: rate?.rate ?? 0,
            labourRate: rate?.labourRate ?? null,
            cycleTimeMin: 0,
          });
          needsManualCycleTime.push(step.process);
        }

        const routeLabel = `Custom: ${dto.steps.map((s) => s.process).join(' + ')}`;
        const insertedOps = await this.writeProcessLinesAsRecords(
          id,
          orderedLines,
          batchSize,
          location,
          user,
          token,
          `${CUSTOM_ROUTE_NOTE}${id}`,
          {
            lineCurrency: 'USD',
            localCurrency: LOCATION_INFO[location]?.code ?? null,
            rateFromLocal: rates.toUsd(1, LOCATION_INFO[location]?.code ?? 'USD'),
          },
        );

        this.logger.log(
          `[apply-custom-route] partId=${id} wrote ${insertedOps.length} ops: ${insertedOps.join(', ')}` +
            (needsManualCycleTime.length
              ? ` (needs manual cycle time: ${needsManualCycleTime.join(', ')})`
              : ''),
        );

        return {
          created: insertedOps.length,
          operations: insertedOps,
          routeLabel,
          needsManualCycleTime,
        };
      },
      { custom: true },
    );
    this.analytics?.capture(
      'route_applied',
      {
        bom_item_id: id,
        process_group: dto.steps.find((step) => step.processGroup)?.processGroup ?? '',
        route: 'custom',
      },
      { userId: user.id },
    );
    return result;
  }

  private async resolveRealMachineRate(
    machineClass: string,
    location: string,
    token: string,
  ): Promise<{
    machineName: string | null;
    rate: number;
    labourRate: number | null;
  } | null> {
    const locInfo = LOCATION_INFO[location];
    if (!locInfo) {
      throw new BadRequestException(
        `Unknown Digital Factory location '${location}' — cannot resolve its machine rates.`,
      );
    }
    const db = this.databaseService.getClient(token);
    const { data: ownRows } = await db
      .from('mhr_records')
      .select(`machine_name, ${MACHINE_RATE_COLUMNS}, usd_lhr_total`)
      .eq('machine_class', machineClass)
      .eq('location', location);
    const cheapest = (ownRows ?? [])
      .map((row) => ({ row, rate: machineRateUsd(row as MachineRateColumns) }))
      .filter((machine) => machine.rate > 0)
      .sort((a, b) => a.rate - b.rate)[0];
    if (!cheapest) return null;
    const lhrUsd = Number(cheapest.row.usd_lhr_total ?? 0);
    return {
      machineName: cheapest.row.machine_name ?? null,
      rate: cheapest.rate,
      labourRate: lhrUsd > 0 ? lhrUsd : null,
    };
  }

  private async writeProcessLinesAsRecords(
    id: string,
    allLines: Array<{
      process: string;
      machineClass: string;
      hostMachineClass?: string;
      machineName?: string | null;
      hourlyRate: number;
      processGroup?: string;
      operation?: string;
      rateSource?: string;
      cycleTimeMin: number;
      machineSelection?: {
        balanced?: {
          candidate?: { machineId?: string | null; processGroup?: string | null };
        };
      };
      setupTimeMin?: number;
      operators?: number | null;
      physicsGap?: PhysicsGap | null;
      mhrId?: string | null;
      benchmarkMhrId?: string | number | null;
      setupCost?: number;
      runCost?: number;
      totalCost?: number;
      labourRate?: number | null;
      setupTimeSource?:
        'calculator' | 'machine' | 'operation_lookup' | 'workholder' | 'none';
      machineCostPerPart?: number;
      laborCostPerPart?: number;
      otherCostPerPartUsd?: number;
      otherCostPerPart?: number;
      calculationSnapshot?: object;
      calculatorId?: string;
      calculatorVersion?: number;
      calculationTrace?: CalculationTraceStep[];
      lookupMatches?: LookupMatches;
    }>,
    batchSize: number,
    location: string,
    user: User,
    token: string,
    notesTag: string,
    currencyContext: PersistedLineCurrency,
  ): Promise<string[]> {
    const excluded = excludedOperationsOf(
      (await this.bomItemsService.findOne(id, user.id, token)).scenarioOverrides,
    );
    const { kept, leftOut } = withoutExcluded(allLines, excluded);
    if (leftOut.length > 0)
      this.logger.log(
        `[apply-route] partId=${id} left out removed operations: ${leftOut.join(', ')}`,
      );
    const lines = kept;

    const db = this.databaseService.getClient(token);

    const machineGroupById = new Map<string, string>();
    {
      const ids = [
        ...new Set(
          lines
            .map((l) => l.mhrId)
            .filter((x): x is string => typeof x === 'string' && x.length > 0),
        ),
      ];
      if (ids.length > 0) {
        const { data: machines } = await db
          .from('mhr_records')
          .select('id, process_group, commodity_code')
          .in('id', ids);
        for (const m of (machines ?? []) as Array<{
          id: string;
          process_group: string | null;
          commodity_code: string | null;
        }>) {
          const g = m.process_group || m.commodity_code;
          if (g) machineGroupById.set(m.id, g);
        }
      }
    }

    for (const fingerprint of new Set(
      lines
        .map(
          (l) =>
            (
              l.calculationSnapshot as
                { referenceData?: { fingerprint?: string } } | undefined
            )?.referenceData?.fingerprint,
        )
        .filter((f): f is string => !!f),
    )) {
      try {
        await this.plasticReference.persistSnapshot(fingerprint);
      } catch (e: unknown) {
        this.logger.error(
          `[apply-route] reference rows ${fingerprint} not stored for bom_item ${id}: ${e instanceof Error ? e.message : String(e)}`,
        );
        throw new InternalServerErrorException(
          `Failed to apply the route: the reference data this calculation used could not be stored, so it could not be reproduced later. No changes were made.`,
        );
      }
    }

    const insertedOps: string[] = [];
    const rowsToInsert: Record<string, unknown>[] = [];
    let opNbr = 10;

    for (const line of lines) {
      const hierarchyClass = line.hostMachineClass ?? line.machineClass;
      const { data: hierarchyRows } = await db
        .from('process_calculator_mappings')
        .select('process_group, process_route, operation, display_order, is_active')
        .eq('machine_class', hierarchyClass)
        .order('display_order', { ascending: true });
      const classRows = identityRows((hierarchyRows ?? []) as CatalogRow[]);
      const hierarchyRow = catalogRowForLine(classRows, line.process);
      const operation = line.process;
      const lineMhrId =
        line.machineSelection?.balanced?.candidate?.machineId ?? line.mhrId ?? null;
      const gap = lineDataGap(line);
      const noCost = gap
        ? `${line.process}: ${gap.reason}`
        : isNoCostFeature(line)
          ? (line.operation ?? line.process)
          : null;
      const processGroup =
        line.machineSelection?.balanced?.candidate?.processGroup ??
        (lineMhrId ? machineGroupById.get(lineMhrId) : undefined) ??
        (hierarchyRow ?? classRows[0])?.process_group ??
        (noCost != null ? (line.processGroup ?? NO_COST_FEATURE) : undefined);
      if (!processGroup) {
        throw new InternalServerErrorException(
          `"${line.process}" (${hierarchyClass}) has no process group: its machine has none in HR Rates and the class has no process_calculator_mappings row.`,
        );
      }
      const processRoute = hierarchyRow?.process_route ?? null;
      const machineRate = line.hourlyRate;
      const cycleTimeSec = persistableCycleSec(line.cycleTimeMin);
      const perPart = isPerPartCharge(line);
      const labourRate = line.labourRate ?? 0;

      rowsToInsert.push({
        bom_item_id: id,
        user_id: user.id,
        op_nbr: opNbr,
        operation,
        process_group: processGroup,
        process_route: processRoute,
        location,
        machine_class: line.machineClass ?? null,
        machine_name: line.machineName ?? null,
        mhr_id:
          line.machineSelection?.balanced?.candidate?.machineId ?? line.mhrId ?? null,
        benchmark_mhr_id:
          !line.machineSelection?.balanced?.candidate?.machineId && !line.mhrId
            ? (line.benchmarkMhrId ?? null)
            : null,
        machine_rate: machineRate,
        labor_rate: labourRate,
        lhr_id: null,
        direct_rate: machineRate + labourRate,
        setup_manning: line.operators ?? 1,
        setup_time: perPart ? 0 : line.setupTimeMin!,
        batch_size: batchSize,
        heads: line.operators ?? 1,
        cycle_time: perPart ? null : cycleTimeSec,
        charge_basis: perPart ? 'per_part' : 'time',
        parts_per_cycle: 1,
        scrap: 0,
        currency: currencyContext.lineCurrency,
        cost_currency_basis: resolvePersistedCostCurrencyBasis(currencyContext),
        cost_currency_local: currencyContext.localCurrency,
        cost_fx_rate_from_local: currencyContext.rateFromLocal,
        is_active: true,
        notes: notesTag,
        setup_cost_per_part: line.setupCost ?? null,
        total_cycle_cost_per_part: line.runCost ?? null,
        total_cost_per_part: line.totalCost ?? null,
        calculation_breakdown: line.calculationSnapshot ?? null,
        machine_cost_per_part: line.machineCostPerPart ?? null,
        labor_cost_per_part: line.laborCostPerPart ?? null,
        other_cost_per_part:
          line.otherCostPerPart ??
          (currencyContext.lineCurrency === 'USD'
            ? (line.otherCostPerPartUsd ?? null)
            : null),
        ...calculatorRunColumns(line),
        line_hourly_rate: line.hourlyRate,
        line_labour_rate: line.labourRate ?? null,
        engine_version: COST_ENGINE_CONTRACT_VERSION,
        setup_time_source: line.setupTimeSource ?? null,
        ...(noCost != null ? noCostFeatureColumns(noCost) : {}),
      });

      insertedOps.push(noCost != null ? `${NO_COST_FEATURE}: ${noCost}` : line.process);
      opNbr += 10;
    }

    const { error: replaceErr } = await db.rpc('replace_active_process_cost_records', {
      p_bom_item_id: id,
      p_rows: rowsToInsert.map(({ bom_item_id, is_active, ...row }) => row),
    });
    if (replaceErr) {
      this.logger.error(
        `[apply-route] transactional replace failed for bom_item ${id}: ${replaceErr.message}`,
      );
      throw new InternalServerErrorException(
        `Failed to apply the route: ${replaceErr.message}. ` +
          `No changes were made - the previous routing is intact.`,
      );
    }

    return insertedOps;
  }
}
