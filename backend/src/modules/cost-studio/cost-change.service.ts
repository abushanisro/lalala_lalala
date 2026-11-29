import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, UnprocessableEntityException } from '@nestjs/common';

import { AuditService } from '../../common/audit/audit.service';
import { DatabaseService } from '../../common/database/database.service';
import { BOMItemsService } from '../bom-items/bom-items.service';
import { CalculatorFieldOverridesService } from '../bom-items/services/calculator-field-overrides.service';
import { CostTableService } from '../bom-items/services/cost-table.service';
import { ScenarioApplicationService } from '../bom-items/services/scenario-application.service';

import { CheckpointStore, type Checkpoint } from './checkpoint.store';
import {
  appliedRevision, changedFields, changedRows, isEmpty, keptScenario, modelMoved, restorePlan, routeMoved, totalsOf,
  type CostChange, type CostInputs, type CostRowChange, type CostTotals,
} from './cost-change';
import { MODEL_RECIPE_KEY } from './model-recipe';
import { PartModelService, type RebuiltModel } from './part-model.service';

export interface Caller { userId: string; organizationId: string; token: string }

/** What a change, or the undoing of one, did: the checkpoint, the applied revision, and the cost before and after as the engines stored it. */
export interface CostChangeResult {
  checkpointId: string;
  bomItemId: string;
  revision: number;
  /** In USD, as the cost is stored. Read from the cost table; nothing here is computed. */
  before: CostTotals;
  after: CostTotals;
  rows: CostRowChange[];
  warnings: string[];
  /** Set when the change built the part's 3D model again: what was built. */
  model?: RebuiltModel;
}

/** A checkpoint as the page lists it: what can be undone, without the kept inputs. */
export interface CheckpointView { id: string; bomItemId: string; createdAt: string; summary: string; revisionBefore: number; revisionAfter: number | null; restoredAt: string | null }

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const count = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/**
 * Changes the inputs of a part's cost from the chat beside it, and undoes such a change.
 *
 * Every write goes through the service that owns it, as the caller: the part's own calculator values (CalculatorFieldOverridesService),
 * its 3D model when the change builds it again (PartModelService: built, stored and analysed before the Apply), and one Apply
 * (ScenarioApplicationService), which writes the scenario and has the cost engines compute the cost. Before the first
 * write the inputs are kept as a checkpoint; undoing writes those inputs back the same way and runs one Apply. A cost is never
 * written or copied: before and after are read from the stored cost table.
 */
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
    private readonly models: PartModelService,
  ) {}

  async change(bomItemId: string, change: CostChange, caller: Caller, expectedRevision?: number): Promise<CostChangeResult> {
    if (isEmpty(change)) throw new BadRequestException({ code: 'empty_change', message: 'The change sets nothing: give at least one input to change.' });
    const item = await this.bomItems.findOne(bomItemId, caller.userId, caller.token);      // not theirs: not found
    const revision = appliedRevision(item.scenarioOverrides);
    if (expectedRevision !== undefined && expectedRevision !== revision) {
      throw new ConflictException({ code: 'scenario_revision_conflict', message: `The part's cost was applied again since it was read (revision ${revision}, read ${expectedRevision}). Read it again.` });
    }
    const location = change.scenario?.location ?? text(item.scenarioOverrides?.location);
    if (!location) throw new UnprocessableEntityException({ code: 'no_location', message: 'The part has no place it is made in yet: say where it is made.' });

    // A route a person built by hand is theirs: an Apply that keeps the route would put the engine's recommendation in its place.
    const routeNow = await this.scenarios.appliedRoute(bomItemId, caller.token);
    if (routeNow.custom) {
      throw new ConflictException({ code: 'custom_route', message: "The part's route was built by hand in the Workflow Builder. A change made here would replace it with the engine's own route, so the part is changed on its own page." });
    }
    const kept = await this.inputsOf(item, caller.token, routeNow.routeId);
    const before = await this.costTables.forItem(bomItemId, caller.token);
    const checkpointId = await this.store.insert({ bomItemId, organizationId: caller.organizationId, userId: caller.userId, summary: change.reason, revisionBefore: revision, snapshot: kept }, caller.token);
    const request = { bomItemId, userId: caller.userId, organizationId: caller.organizationId, token: caller.token };
    try {
      // The process and the model first: the Apply costs the part from its analysis, which must be that of the process it is made by
      // and of the model it has. A rebuild analyses the part itself; a new process alone is analysed here.
      const processGroup = change.processGroup !== undefined && change.processGroup !== text(item.scenarioOverrides?.['processGroup']) ? change.processGroup : undefined;
      if (processGroup) await this.bomItems.patchScenarioOverrides(bomItemId, { processGroup }, caller.token);
      const model = change.model ? await this.models.rebuild(bomItemId, change.model, caller) : undefined;
      if (processGroup && !model) await this.models.analyse(bomItemId, caller);
      for (const input of change.calculatorInputs ?? []) {
        if (input.value === null) await this.fields.clear(request, input.calculator, input.field);
        else await this.fields.set(request, input.calculator, input.field, input.value, change.reason);
      }
      const { annualVolume, productionLifeYears, batchSize } = change.scenario ?? {};
      // A model built again weighs something else. The Apply writes the material record when it is given a grade, so it is given the
      // part's own: the grade and where it came from stay as they are, and the material cost is that of the new model.
      // The same holds for another process: the material is priced as that process uses it.
      const materialGrade = change.scenario?.materialGrade ?? (model || processGroup ? text(item.materialGrade) || undefined : undefined);
      // The route that was asked for; with a new process, the one its engine recommends (the route applied before was the old process's).
      const route = change.routeId ? { mode: 'route' as const, routeId: change.routeId } : processGroup ? { mode: 'auto' as const } : { mode: 'keep' as const };
      const applied = await this.scenarios.apply({
        ...request,
        request: {
          location, expectedRevision: revision, route,
          ...(materialGrade !== undefined ? { materialGrade } : {}), ...(annualVolume !== undefined ? { annualVolume } : {}),
          ...(productionLifeYears !== undefined ? { productionLifeYears } : {}), ...(batchSize !== undefined ? { batchSize } : {}),
          // The recipe is kept with the settings: the next change of the model starts from it, and a checkpoint keeps it.
          scenarioPatch: { ...Object.fromEntries((change.settings ?? []).map(s => [s.key, s.value])), ...(change.model ? { [MODEL_RECIPE_KEY]: change.model } : {}) },
        },
      });
      const after = await this.costTables.forItem(bomItemId, caller.token);
      await this.store.finish(checkpointId, applied.scenario.revision, caller.token);
      await this.audit.recordBestEffort({
        action: 'cost_studio.change_applied', targetType: 'bom_item', targetId: bomItemId, organizationId: caller.organizationId,
        meta: { checkpointId, revision: applied.scenario.revision, fields: changedFields(change).join(', ').slice(0, 400), reason: change.reason },
      });
      return {
        checkpointId, bomItemId, revision: applied.scenario.revision, before: totalsOf(before), after: totalsOf(after), rows: changedRows(before, after), warnings: applied.warnings,
        ...(model ? { model } : {}),
      };
    } catch (error) {
      // The change did not go through: the inputs go back to what was kept, and there is then nothing to undo.
      try {
        await this.putBack(bomItemId, kept, caller);
        await this.store.discard(checkpointId, caller.token);
      } catch (restoreError) {
        this.logger.error(`cost change on ${bomItemId} failed and its inputs could not be put back (checkpoint ${checkpointId} is kept): ${restoreError instanceof Error ? restoreError.message : String(restoreError)}`);
      }
      throw error;
    }
  }

  /** Undoes a change: the inputs go back to what its checkpoint kept, and so does every later change of the part. */
  async restore(checkpointId: string, caller: Caller, force = false): Promise<CostChangeResult> {
    const checkpoint = await this.store.get(checkpointId, caller.token);
    if (!checkpoint) throw new NotFoundException({ code: 'checkpoint_not_found', message: 'There is no such checkpoint.' });
    if (checkpoint.restoredAt) throw new ConflictException({ code: 'checkpoint_already_restored', message: 'This change was already undone.' });
    const { bomItemId } = checkpoint;
    const item = await this.bomItems.findOne(bomItemId, caller.userId, caller.token);
    const revision = appliedRevision(item.scenarioOverrides);
    const newest = (await this.store.list(bomItemId, caller.token)).find(c => c.restoredAt === null && c.revisionAfter !== null);
    if (!force && newest?.revisionAfter !== revision) {
      throw new ConflictException({ code: 'checkpoint_superseded', message: 'The part was changed since, on its own page or in another tab. Undoing now discards that change too.' });
    }
    const before = await this.costTables.forItem(bomItemId, caller.token);
    const applied = await this.putBack(bomItemId, checkpoint.snapshot, caller);
    const after = await this.costTables.forItem(bomItemId, caller.token);
    await this.store.markRestoredFrom(bomItemId, checkpoint.createdAt, caller.userId, caller.token);
    await this.audit.recordBestEffort({
      action: 'cost_studio.checkpoint_restored', targetType: 'bom_item', targetId: bomItemId, organizationId: caller.organizationId,
      meta: { checkpointId, revision: applied.revision, forced: force },
    });
    return { checkpointId, bomItemId, revision: applied.revision, before: totalsOf(before), after: totalsOf(after), rows: changedRows(before, after), warnings: applied.warnings };
  }

  /** The changes of the part that can be undone or were, the newest first. */
  async checkpoints(bomItemId: string, caller: Pick<Caller, 'userId' | 'token'>): Promise<CheckpointView[]> {
    await this.bomItems.findOne(bomItemId, caller.userId, caller.token);
    return (await this.store.list(bomItemId, caller.token)).map(({ snapshot: _kept, createdBy: _by, ...shown }: Checkpoint) => shown);
  }

  /** The inputs the part's cost is applied with, as they are now. */
  private async inputsOf(item: {
    id: string; annualVolume?: number | null; materialGrade?: string | null; materialSource?: string | null; scenarioOverrides?: Record<string, unknown> | null;
    file3dPath?: string | null; fileStepPath?: string | null;
  }, token: string, routeId: string | null): Promise<CostInputs> {
    const rows = await CalculatorFieldOverridesService.rows(this.database.getUserClient(token), item.id);
    return {
      annualVolume: item.annualVolume ?? null, materialGrade: text(item.materialGrade) || null, materialSource: text(item.materialSource) || null,
      scenario: keptScenario(item.scenarioOverrides),
      calculatorValues: rows.map(r => ({ calculator: r.calculator_name, field: r.field_name, value: Number(r.value), reason: r.reason })),
      model: { file3dPath: item.file3dPath ?? null, fileStepPath: item.fileStepPath ?? null },
      routeId,
    };
  }

  /**
   * Writes kept inputs back through the services that own them, then runs one Apply so the cost is computed from them again. A part
   * that had no place it is made in when the inputs were kept had no cost: its settings go back, and nothing is applied.
   */
  private async putBack(bomItemId: string, kept: CostInputs, caller: Caller): Promise<{ revision: number; warnings: string[] }> {
    const item = await this.bomItems.findOne(bomItemId, caller.userId, caller.token);
    const now = await this.inputsOf(item, caller.token, (await this.scenarios.appliedRoute(bomItemId, caller.token)).routeId);
    const plan = restorePlan(kept, now);
    const revision = appliedRevision(item.scenarioOverrides);
    const moved = modelMoved(kept, now), rerouted = routeMoved(kept, now), processBack = 'processGroup' in plan.scenarioPatch;
    if (!plan.changed && !moved && !rerouted) return { revision, warnings: [] };
    // The process the part was made by goes back first, then the model it had (its files are still in the store): the part is analysed
    // for both before the Apply, which costs it from that analysis.
    if (processBack) await this.bomItems.patchScenarioOverrides(bomItemId, { processGroup: plan.scenarioPatch['processGroup'] }, caller.token);
    if (moved && kept.model) await this.models.use(bomItemId, kept.model, caller);
    else if (processBack) await this.models.analyse(bomItemId, caller);
    // The route the part was costed on: asked for by its id when the route or the process is another one now; with none kept, the engine's own.
    const route = rerouted || processBack ? (kept.routeId ? { mode: 'route' as const, routeId: kept.routeId } : { mode: 'auto' as const }) : { mode: 'keep' as const };
    const request = { bomItemId, userId: caller.userId, organizationId: caller.organizationId, token: caller.token };
    for (const value of plan.clearValues) await this.fields.clear(request, value.calculator, value.field);
    for (const value of plan.setValues) await this.fields.set(request, value.calculator, value.field, value.value, value.reason);
    const itemPatch: Record<string, unknown> = {};
    if (kept.annualVolume === null && now.annualVolume !== null) itemPatch['annualVolume'] = null;
    const location = text(kept.scenario['location']);
    if (!location) {
      if (Object.keys(itemPatch).length > 0) await this.bomItems.update(bomItemId, itemPatch as never, caller.userId, caller.token);
      if (Object.keys(plan.scenarioPatch).length > 0) await this.bomItems.patchScenarioOverrides(bomItemId, plan.scenarioPatch, caller.token);
      return { revision, warnings: ['The part had no cost applied before this change: its inputs are back, and no cost was applied.'] };
    }
    if (Object.keys(itemPatch).length > 0) await this.bomItems.update(bomItemId, itemPatch as never, caller.userId, caller.token);
    const batchSize = count(kept.scenario['batchSize']), life = count(kept.scenario['productionLifeYears']);
    const applied = await this.scenarios.apply({
      ...request,
      request: {
        location, expectedRevision: revision, route,
        // The grade when it was another one, and also when the model or the process is the earlier one again: its material record is written anew.
        ...(kept.materialGrade && (kept.materialGrade !== now.materialGrade || moved || processBack) ? { materialGrade: kept.materialGrade } : {}),
        ...(kept.annualVolume !== null ? { annualVolume: kept.annualVolume } : {}),
        batchSize, ...(life !== null ? { productionLifeYears: life } : {}),
        // The settings as they were: one that was added since is removed (null). The Apply's own fields above come last in its merge.
        scenarioPatch: Object.fromEntries(Object.entries(plan.scenarioPatch).filter(([key]) => !['location', 'batchSize', 'processGroup'].includes(key) && !(key === 'productionLifeYears' && life !== null))),
      },
    });
    // An Apply marks a grade it changes as picked by hand: where the grade came from goes back too.
    if (kept.materialGrade && kept.materialGrade !== now.materialGrade && kept.materialSource && kept.materialSource !== 'manual') {
      await this.bomItems.update(bomItemId, { materialSource: kept.materialSource } as never, caller.userId, caller.token);
    }
    const warnings = [...applied.warnings];
    if (!kept.materialGrade && now.materialGrade) warnings.push('The part had no material grade before this change: the grade is kept, as a cost needs one.');
    return { revision: applied.scenario.revision, warnings };
  }
}
