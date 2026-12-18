import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import { AuditService } from '../../common/audit/audit.service';
import { DatabaseService } from '../../common/database/database.service';
import { ScenarioFxService } from '../../common/fx/scenario-fx.service';
import { BOMItemsService } from '../bom-items/bom-items.service';
import {
  resolveScenarioCurrency,
  resolveScenarioFxSnapshot,
} from '../bom-items/costing/shared/physics/scenario-overrides';
import {
  EXCLUDED_OPERATIONS_KEY,
  MAX_EXCLUDED_OPERATIONS,
  excludedOperationsOf,
  operationKey,
  withOperationChanges,
} from '../bom-items/excluded-operations';
import { CalculatorFieldOverridesService } from '../bom-items/services/calculator-field-overrides.service';
import { CostTableService } from '../bom-items/services/cost-table.service';
import { FeatureToleranceService } from '../bom-items/services/feature-tolerance.service';
import { ScenarioApplicationService } from '../bom-items/services/scenario-application.service';

import { CheckpointStore } from './checkpoint.store';
import {
  appliedRevision,
  changedFields,
  changedRows,
  isEmpty,
  keptScenario,
  restorePlan,
  routeMoved,
  totalsOf,
  type CostChange,
  type CostInputs,
  type CostRowChange,
  type CostTotals,
} from './cost-change';
import { PartAnalysisService } from './part-analysis.service';

import type { CostDisplay } from '../bom-items/costing/shared/core/display-currency';
import {
  COST_REGION_KEY,
  namedCostRegion,
} from '../bom-items/costing/shared/region/cost-region';

export interface Caller {
  userId: string;
  organizationId: string;
  token: string;
}

export interface CostChangeResult {
  checkpointId: string;
  bomItemId: string;
  revision: number;
  before: CostTotals;
  after: CostTotals;
  display: { before: CostDisplay; after: CostDisplay };
  rows: CostRowChange[];
  warnings: string[];
}

export interface ShownCost {
  asked: string;
  display: CostDisplay;
  totals: CostTotals;
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const count = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

@Injectable()
export class CostChangeService {
  private readonly logger = new Logger(CostChangeService.name);

  constructor(
    private readonly bomItems: BOMItemsService,
    private readonly scenarios: ScenarioApplicationService,
    private readonly fields: CalculatorFieldOverridesService,
    private readonly costTables: CostTableService,
    private readonly store: CheckpointStore,
    private readonly database: DatabaseService,
    private readonly audit: AuditService,
    private readonly analysis: PartAnalysisService,
    private readonly currency: ScenarioFxService,
    private readonly tolerances: FeatureToleranceService,
  ) {}

  async change(
    bomItemId: string,
    change: CostChange,
    caller: Caller,
    expectedRevision?: number,
  ): Promise<CostChangeResult> {
    if (isEmpty(change))
      throw new BadRequestException({
        code: 'empty_change',
        message: 'The change sets nothing: give at least one input to change.',
      });
    const item = await this.bomItems.findOne(bomItemId, caller.userId, caller.token);
    const revision = appliedRevision(item.scenarioOverrides);
    if (expectedRevision !== undefined && expectedRevision !== revision) {
      throw new ConflictException({
        code: 'scenario_revision_conflict',
        message: `The part's cost was applied again since it was read (revision ${revision}, read ${expectedRevision}). Read it again.`,
      });
    }
    const location = change.scenario?.location ?? text(item.scenarioOverrides?.location);
    if (!location)
      throw new UnprocessableEntityException({
        code: 'no_location',
        message: 'The part has no place it is made in yet: say where it is made.',
      });

    const routeNow = await this.scenarios.appliedRoute(bomItemId, caller.token);
    if (routeNow.custom) {
      throw new ConflictException({
        code: 'custom_route',
        message:
          "The part's route was built by hand in the Workflow Builder. A change made here would replace it with the engine's own route, so the part is changed on its own page.",
      });
    }
    const kept = await this.inputsOf(item, caller.token, routeNow.routeId);
    const before = await this.costTables.forItem(bomItemId, caller.token);
    const removed = excludedOperationsOf(item.scenarioOverrides);
    const known = new Set([
      ...before.rows
        .filter((row) => row.kind === 'process')
        .map((row) => operationKey(row.name)),
      ...removed.map(operationKey),
    ]);
    const unknown = (change.operations ?? [])
      .filter((o) => o.excluded && !known.has(operationKey(o.operation)))
      .map((o) => o.operation);
    if (unknown.length > 0) {
      throw new UnprocessableEntityException({
        code: 'not_an_operation',
        message: `Not an operation of this part's cost: ${unknown.join(', ')}. Its operations are read from the part's cost.`,
      });
    }
    const removedAfter = withOperationChanges(removed, change.operations ?? []);
    if (removedAfter.length > MAX_EXCLUDED_OPERATIONS) {
      throw new UnprocessableEntityException({
        code: 'too_many_removed_operations',
        message: `At most ${MAX_EXCLUDED_OPERATIONS} operations can be removed from one part.`,
      });
    }
    const operationsPatch =
      change.operations === undefined
        ? {}
        : { [EXCLUDED_OPERATIONS_KEY]: removedAfter.length > 0 ? removedAfter : null };
    const checkpointId = await this.store.insert(
      {
        bomItemId,
        organizationId: caller.organizationId,
        userId: caller.userId,
        summary: change.reason,
        revisionBefore: revision,
        snapshot: kept,
      },
      caller.token,
    );
    const request = {
      bomItemId,
      userId: caller.userId,
      organizationId: caller.organizationId,
      token: caller.token,
    };
    try {
      const processGroup =
        change.processGroup !== undefined &&
        change.processGroup !== text(item.scenarioOverrides?.['processGroup'])
          ? change.processGroup
          : undefined;
      if (processGroup)
        await this.bomItems.patchScenarioOverrides(
          bomItemId,
          { processGroup },
          caller.token,
        );
      if (processGroup) await this.analysis.analyse(bomItemId, caller);
      for (const input of change.calculatorInputs ?? []) {
        if (input.value === null)
          await this.fields.clear(request, input.calculator, input.field);
        else
          await this.fields.set(
            request,
            input.calculator,
            input.field,
            input.value,
            change.reason,
          );
      }
      if ((change.tolerances ?? []).length > 0)
        await this.tolerances.setEntered(
          bomItemId,
          change.tolerances ?? [],
          caller.token,
        );
      const { annualVolume, productionLifeYears, batchSize } = change.scenario ?? {};
      const materialGrade = change.scenario?.materialGrade;
      const route = change.routeId
        ? { mode: 'route' as const, routeId: change.routeId }
        : processGroup
          ? { mode: 'auto' as const }
          : { mode: 'keep' as const };
      const shown = await this.followFactory(item.scenarioOverrides, location, caller);
      const moved = location !== text(item.scenarioOverrides?.location);
      const region =
        change.scenario?.region !== undefined
          ? { [COST_REGION_KEY]: change.scenario.region }
          : moved && namedCostRegion(item.scenarioOverrides)
            ? { [COST_REGION_KEY]: null }
            : {};
      const applied = await this.scenarios.apply({
        ...request,
        request: {
          location,
          expectedRevision: revision,
          route,
          ...(materialGrade !== undefined ? { materialGrade } : {}),
          ...(annualVolume !== undefined ? { annualVolume } : {}),
          ...(productionLifeYears !== undefined ? { productionLifeYears } : {}),
          ...(batchSize !== undefined ? { batchSize } : {}),
          scenarioPatch: {
            ...Object.fromEntries((change.settings ?? []).map((s) => [s.key, s.value])),
            ...region,
            ...shown.patch,
            ...operationsPatch,
          },
        },
      });
      const after = await this.costTables.forItem(bomItemId, caller.token);
      await this.store.finish(checkpointId, applied.scenario.revision, caller.token);
      await this.audit.recordBestEffort({
        action: 'cost_studio.change_applied',
        targetType: 'bom_item',
        targetId: bomItemId,
        organizationId: caller.organizationId,
        meta: {
          checkpointId,
          revision: applied.scenario.revision,
          fields: changedFields(change).join(', ').slice(0, 400),
          reason: change.reason,
        },
      });
      return {
        checkpointId,
        bomItemId,
        revision: applied.scenario.revision,
        before: totalsOf(before),
        after: totalsOf(after),
        display: { before: before.display, after: after.display },
        rows: changedRows(before, after),
        warnings: [...applied.warnings, ...shown.warnings],
      };
    } catch (error) {
      try {
        await this.putBack(bomItemId, kept, caller);
        await this.store.discard(checkpointId, caller.token);
      } catch (restoreError) {
        this.logger.error(
          `cost change on ${bomItemId} failed and its inputs could not be put back (checkpoint ${checkpointId} is kept): ${restoreError instanceof Error ? restoreError.message : String(restoreError)}`,
        );
      }
      throw error;
    }
  }

  async restore(
    checkpointId: string,
    caller: Caller,
    force = false,
  ): Promise<CostChangeResult> {
    const checkpoint = await this.store.get(checkpointId, caller.token);
    if (!checkpoint)
      throw new NotFoundException({
        code: 'checkpoint_not_found',
        message: 'There is no such checkpoint.',
      });
    if (checkpoint.restoredAt)
      throw new ConflictException({
        code: 'checkpoint_already_restored',
        message: 'This change was already undone.',
      });
    const { bomItemId } = checkpoint;
    const item = await this.bomItems.findOne(bomItemId, caller.userId, caller.token);
    const revision = appliedRevision(item.scenarioOverrides);
    const newest = (await this.store.list(bomItemId, caller.token)).find(
      (c) => c.restoredAt === null && c.revisionAfter !== null,
    );
    if (!force && newest?.revisionAfter !== revision) {
      throw new ConflictException({
        code: 'checkpoint_superseded',
        message:
          'The part was changed since, on its own page or in another tab. Undoing now discards that change too.',
      });
    }
    const before = await this.costTables.forItem(bomItemId, caller.token);
    const applied = await this.putBack(bomItemId, checkpoint.snapshot, caller);
    const after = await this.costTables.forItem(bomItemId, caller.token);
    await this.store.markRestoredFrom(
      bomItemId,
      checkpoint.createdAt,
      caller.userId,
      caller.token,
    );
    await this.audit.recordBestEffort({
      action: 'cost_studio.checkpoint_restored',
      targetType: 'bom_item',
      targetId: bomItemId,
      organizationId: caller.organizationId,
      meta: { checkpointId, revision: applied.revision, forced: force },
    });
    return {
      checkpointId,
      bomItemId,
      revision: applied.revision,
      before: totalsOf(before),
      after: totalsOf(after),
      display: { before: before.display, after: after.display },
      rows: changedRows(before, after),
      warnings: applied.warnings,
    };
  }

  async showIn(bomItemId: string, currency: string, caller: Caller): Promise<ShownCost> {
    const item = await this.bomItems.findOne(bomItemId, caller.userId, caller.token);
    const location = text(item.scenarioOverrides?.location);
    if (!location)
      throw new UnprocessableEntityException({
        code: 'no_location',
        message:
          'The part has no place it is made in yet, so it has no cost to show in a currency: say where it is made.',
      });
    const asked = await this.currency.known(currency, caller.token);
    if (!asked)
      throw new UnprocessableEntityException({
        code: 'unknown_currency',
        message: `"${currency.trim().slice(0, 20)}" is not a currency the application converts. Give its three-letter code (INR, EUR, USD, ...).`,
      });
    const settings = await this.currency.settingsFor(location, asked, {
      accessToken: caller.token,
      organizationId: caller.organizationId || null,
    });
    await this.bomItems.patchScenarioOverrides(bomItemId, { ...settings }, caller.token);
    const table = await this.costTables.forItem(bomItemId, caller.token);
    return { asked, display: table.display, totals: totalsOf(table) };
  }

  private async followFactory(
    overrides: Record<string, unknown> | null | undefined,
    location: string,
    caller: Caller,
  ): Promise<{ patch: Record<string, unknown>; warnings: string[] }> {
    const chosen = resolveScenarioCurrency(overrides),
      onFile = resolveScenarioFxSnapshot(overrides);
    const factory = this.currency.factoryCurrency(location);
    if (!chosen || chosen === 'USD') return { patch: {}, warnings: [] };
    if (
      onFile &&
      onFile.scenarioCurrency === chosen &&
      onFile.factoryCurrency === factory
    )
      return { patch: {}, warnings: [] };
    try {
      const settings = await this.currency.settingsFor(
        location,
        chosen,
        { accessToken: caller.token, organizationId: caller.organizationId || null },
        onFile?.rateType === 'budget' ? 'budget' : 'reference',
      );
      return {
        patch: { fxSnapshot: settings.fxSnapshot },
        warnings:
          onFile?.rateType === 'custom'
            ? [
                `The exchange rate entered by hand was for ${onFile.factoryCurrency}: ${settings.fxSnapshot.factoryCurrency} is converted to ${chosen} at the ${settings.fxSnapshot.rateType} rate.`,
              ]
            : [],
      };
    } catch (error) {
      this.logger.warn(
        `no exchange rate to keep ${chosen} for a part made in ${location}: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (chosen === factory) return { patch: {}, warnings: [] };
      return {
        patch: {},
        warnings: [
          `There is no exchange rate to ${chosen} for ${location}: the cost is shown in ${factory}, the factory's own currency.`,
        ],
      };
    }
  }

  private async inputsOf(
    item: {
      id: string;
      annualVolume?: number | null;
      materialGrade?: string | null;
      materialSource?: string | null;
      scenarioOverrides?: Record<string, unknown> | null;
    },
    token: string,
    routeId: string | null,
  ): Promise<CostInputs> {
    const rows = await CalculatorFieldOverridesService.rows(
      this.database.getUserClient(token),
      item.id,
    );
    return {
      annualVolume: item.annualVolume ?? null,
      materialGrade: text(item.materialGrade) || null,
      materialSource: text(item.materialSource) || null,
      scenario: keptScenario(item.scenarioOverrides),
      calculatorValues: rows.map((r) => ({
        calculator: r.calculator_name,
        field: r.field_name,
        value: Number(r.value),
        reason: r.reason,
      })),
      routeId,
      tolerances: await this.tolerances.entered(item.id, token),
    };
  }

  private async putBack(
    bomItemId: string,
    kept: CostInputs,
    caller: Caller,
  ): Promise<{ revision: number; warnings: string[] }> {
    const item = await this.bomItems.findOne(bomItemId, caller.userId, caller.token);
    const now = await this.inputsOf(
      item,
      caller.token,
      (await this.scenarios.appliedRoute(bomItemId, caller.token)).routeId,
    );
    const plan = restorePlan(kept, now);
    const revision = appliedRevision(item.scenarioOverrides);
    const rerouted = routeMoved(kept, now),
      processBack = 'processGroup' in plan.scenarioPatch;
    if (!plan.changed && !rerouted) return { revision, warnings: [] };
    if (processBack) {
      await this.bomItems.patchScenarioOverrides(
        bomItemId,
        { processGroup: plan.scenarioPatch['processGroup'] },
        caller.token,
      );
      await this.analysis.analyse(bomItemId, caller);
    }
    const route =
      rerouted || processBack
        ? kept.routeId
          ? { mode: 'route' as const, routeId: kept.routeId }
          : { mode: 'auto' as const }
        : { mode: 'keep' as const };
    const request = {
      bomItemId,
      userId: caller.userId,
      organizationId: caller.organizationId,
      token: caller.token,
    };
    for (const value of plan.clearValues)
      await this.fields.clear(request, value.calculator, value.field);
    for (const value of plan.setValues)
      await this.fields.set(
        request,
        value.calculator,
        value.field,
        value.value,
        value.reason,
      );
    if (plan.tolerances.length > 0)
      await this.tolerances.setEntered(bomItemId, plan.tolerances, caller.token);
    const itemPatch: Record<string, unknown> = {};
    if (kept.annualVolume === null && now.annualVolume !== null)
      itemPatch['annualVolume'] = null;
    const location = text(kept.scenario['location']);
    if (!location) {
      if (Object.keys(itemPatch).length > 0)
        await this.bomItems.update(
          bomItemId,
          itemPatch as never,
          caller.userId,
          caller.token,
        );
      if (Object.keys(plan.scenarioPatch).length > 0)
        await this.bomItems.patchScenarioOverrides(
          bomItemId,
          plan.scenarioPatch,
          caller.token,
        );
      return {
        revision,
        warnings: [
          'The part had no cost applied before this change: its inputs are back, and no cost was applied.',
        ],
      };
    }
    if (Object.keys(itemPatch).length > 0)
      await this.bomItems.update(
        bomItemId,
        itemPatch as never,
        caller.userId,
        caller.token,
      );
    const batchSize = count(kept.scenario['batchSize']),
      life = count(kept.scenario['productionLifeYears']);
    const shown = await this.followFactory(item.scenarioOverrides, location, caller);
    const applied = await this.scenarios.apply({
      ...request,
      request: {
        location,
        expectedRevision: revision,
        route,
        ...(kept.materialGrade && kept.materialGrade !== now.materialGrade
          ? { materialGrade: kept.materialGrade }
          : {}),
        ...(kept.annualVolume !== null ? { annualVolume: kept.annualVolume } : {}),
        batchSize,
        ...(life !== null ? { productionLifeYears: life } : {}),
        scenarioPatch: {
          ...Object.fromEntries(
            Object.entries(plan.scenarioPatch).filter(
              ([key]) =>
                !['location', 'batchSize', 'processGroup'].includes(key) &&
                !(key === 'productionLifeYears' && life !== null),
            ),
          ),
          ...shown.patch,
        },
      },
    });
    if (
      kept.materialGrade &&
      kept.materialGrade !== now.materialGrade &&
      kept.materialSource &&
      kept.materialSource !== 'manual'
    ) {
      await this.bomItems.update(
        bomItemId,
        { materialSource: kept.materialSource } as never,
        caller.userId,
        caller.token,
      );
    }
    const warnings = [...applied.warnings, ...shown.warnings];
    if (!kept.materialGrade && now.materialGrade)
      warnings.push(
        'The part had no material grade before this change: the grade is kept, as a cost needs one.',
      );
    return { revision: applied.scenario.revision, warnings };
  }
}
