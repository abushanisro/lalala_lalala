import { BadRequestException, ConflictException, Injectable, Logger } from '@nestjs/common';

import { AuditService } from '../../../common/audit/audit.service';
import { DatabaseService } from '../../../common/database/database.service';
import { currentFeatureGraphVersion, MISSING_ANALYSIS_TEXT } from '../analysis-status';
import { BOMItemsService } from '../bom-items.service';
import { BomItemCostingService } from '../bom-item-costing.service';
import { COST_REGION_KEY, loadCostRegions } from '../costing/shared/region/cost-region';
import { NO_COST_FEATURE } from '../costing/shared/core/engine-kernel';
import { CostOverridesService } from './cost-overrides.service';
import { AUTO_ROUTE_ID, CUSTOM_ROUTE_NOTE } from '../dto/apply-route.dto';
import type { AppliedScenarioState, ApplyScenarioDto, ScenarioApplicationResult, ScenarioFields, ScenarioKept } from '../dto/apply-scenario.dto';
import { MaterialCostSnapshotService } from './material-cost-snapshot.service';
import { ToolingCostSnapshotService } from './tooling-cost-snapshot.service';
import { BomItemCostService } from './bom-item-cost.service';
import { CostTableService } from './cost-table.service';
import { RouteApplicationService } from './route-application.service';
import { AnalysisStatusService } from './analysis-status.service';
import { NcProgramService } from './nc-program.service';
import { readGeometryState } from '../../drawing-readings/geometry-state.read';

export interface ScenarioApplicationInput {
  bomItemId: string;
  userId: string;
  organizationId: string;
  token: string;
  request: ApplyScenarioDto;
  /** Who asked: a person (the default), or the analysis run bringing the saved cost up to date with a new analysis (reapply). */
  trigger?: 'person' | 'analysis';
}

/** The state key on scenario_overrides. Only this service writes it. */
export const APPLIED_SCENARIO_KEY = 'appliedScenario';

const ERROR_MAX = 500;

/**
 * Apply Scenario as ONE backend operation, and the only owner of the applied scenario's state.
 *
 *   1. the part must already be analysed (RouteApplicationService.requireAnalysis): an apply never starts an analysis (it starts by itself, AnalysisRunService.start) and
 *      writes nothing on a part that is not analysed;
 *   2. begin_scenario_application (migration 969): one apply at a time per item, against the revision the caller saw; the state becomes 'applying';
 *   3. the scenario fields: annual volume and material grade on the item, every scenario key in one atomic merge;
 *   4. the material cost record, a snapshot of the engine's own cost summary at this scenario (MaterialCostSnapshotService);
 *   5. the route (RouteApplicationService: the engine's recommendation, a chosen route, a Workflow Builder route, or the one already applied);
 *      and the tooling that route needs (ToolingCostSnapshotService: the mold the engine priced);
 *   6. the machines picked in the Workflow Builder;
 *   7. the state becomes 'applied' with revision + 1, or 'failed' with the reason and the revision unchanged;
 *   8. what the BOM shows of the part is refreshed, and the part's ex-works quote is read: the applied cost with the scenario's factory's quote rates.
 *
 * It is not one database transaction: the writes go through the services that own them, several tables. A failure midway keeps the earlier writes and
 * says so ('failed' + the reason); every step is idempotent, so applying again converges. What can no longer happen is the browser showing
 * "applied" over a refused route, two applies interleaving, or a retry duplicating a record.
 */
/** What a drawing's title block may say when it names no material. */
const UNSPECIFIED_MATERIAL = /^(?:|unknown|not specified|none|n\/?a|-+|refer(?: to)? notes?|see notes?|as per notes?)$/i;
/** The lowest confidence the drawing reader gives a material it is taken from. */
const DRAWING_MATERIAL_MIN_CONFIDENCE = 0.5;

/** The material a part's drawing names, when it names one with enough confidence; else null. */
export function drawingMaterial(intelligence: unknown): string | null {
  const di = (intelligence ?? {}) as { material?: unknown; material_confidence?: unknown; materialConfidence?: unknown };
  const text = typeof di.material === 'string' ? di.material.trim() : '';
  if (!text || UNSPECIFIED_MATERIAL.test(text)) return null;
  const confidence = Number(di.material_confidence ?? di.materialConfidence);
  return Number.isFinite(confidence) && confidence < DRAWING_MATERIAL_MIN_CONFIDENCE ? null : text;
}

@Injectable()
export class ScenarioApplicationService {
  private readonly logger = new Logger(ScenarioApplicationService.name);

  constructor(
    private readonly bomItems: BOMItemsService,
    private readonly costing: BomItemCostingService,
    private readonly overrides: CostOverridesService,
    private readonly database: DatabaseService,
    private readonly materials: MaterialCostSnapshotService,
    private readonly toolingCosts: ToolingCostSnapshotService,
    private readonly routes: RouteApplicationService,
    private readonly audit: AuditService,
    private readonly shownCosts: BomItemCostService,
    private readonly costTables: CostTableService,
    /**
     * The part's analysis status: a machined part's CAM programs are generated again when what they were planned from changed (step 3b),
     * and what the applied cost is worked out from is recorded (step 7). Absent in narrow tests.
     */
    private readonly analysisStatuses?: AnalysisStatusService,
    private readonly ncPrograms?: NcProgramService,
  ) {}

  /** What both an apply and a keep refuse before anything is written: a patch of the apply's own state, a region its factory does not have. */
  private async requireWritable(request: ScenarioFields, token: string): Promise<void> {
    if (request.scenarioPatch && APPLIED_SCENARIO_KEY in request.scenarioPatch) {
      throw new BadRequestException(`scenarioPatch cannot set ${APPLIED_SCENARIO_KEY}: the apply owns it`);
    }
    // A region the part is to be costed in must be a region of its Digital Factory; null or blank clears it (the default region).
    const namedRegion: unknown = request.scenarioPatch?.[COST_REGION_KEY];
    if (namedRegion !== undefined && namedRegion !== null && namedRegion !== '') {
      const regions = await loadCostRegions(this.database.getClient(token), request.location);
      if (typeof namedRegion !== 'string' || !regions.some((r) => r.region === namedRegion)) {
        throw new BadRequestException(`'${String(namedRegion)}' is not a region of ${request.location}.`);
      }
    }
  }

  /** The scenario's fields, written to the part: how many and which material on the item, the rest among its scenario overrides. */
  private async writeFields(
    id: string, before: { materialGrade?: string | null; material?: string | null }, request: ScenarioFields, grade: string | undefined,
    gradeSource: 'drawing' | 'manual', userId: string, token: string,
  ): Promise<void> {
    const itemPatch: Record<string, unknown> = {};
    if (request.annualVolume !== undefined) itemPatch['annualVolume'] = request.annualVolume;
    // A different grade is an explicit pick: costing trusts it as such. The grade the part is already costed as keeps its source (a grade
    // read from the drawing does not become "manual" because Apply was pressed).
    if (grade && grade !== (before.materialGrade ?? before.material ?? null)) {
      itemPatch['materialGrade'] = grade;
      itemPatch['materialSource'] = gradeSource;
    }
    if (Object.keys(itemPatch).length > 0) await this.bomItems.update(id, itemPatch as never, userId, token);

    await this.bomItems.patchScenarioOverrides(
      id,
      {
        location: request.location,
        ...(request.batchSize === null ? { batchSize: null } : request.batchSize !== undefined ? { batchSize: request.batchSize } : {}),
        ...(request.productionLifeYears !== undefined ? { productionLifeYears: request.productionLifeYears } : {}),
        ...(request.scenarioPatch ?? {}),
      },
      token,
    );
  }

  /**
   * Keeps what was decided for a part with the part, before it is analysed: where it is made, its material, how many and for how long.
   * An apply writes the same fields the same way (writeFields), but only once the part is analysed, and an analysis can take minutes or
   * fail. Until then the decision lived only with whoever was going to apply it: a part whose analysis did not end showed no material
   * and the default factory, though both had been chosen (2026-12-14). Kept first, the part says what was decided whatever happens
   * next, its CAM programs are planned once, with its own material's cutting data (a part with no material is planned as steel and
   * planned again when the apply names its material), and an apply started from anywhere costs what was decided.
   *
   * Nothing is costed and the applied scenario's own state is untouched: a part that has a saved cost reads as out of date where the
   * kept fields change what it was worked out from, exactly as when they are changed on its page.
   */
  async keep(input: { bomItemId: string; userId: string; token: string; request: ScenarioFields }): Promise<ScenarioKept> {
    const { bomItemId: id, userId, token, request } = input;
    await this.requireWritable(request, token);
    const before = await this.bomItems.findOne(id, userId, token);
    const named = request.materialGrade?.trim();
    await this.writeFields(id, before, request, named === '' ? undefined : named, 'manual', userId, token);
    const after = await this.bomItems.findOne(id, userId, token);
    const scenario: Record<string, unknown> = after.scenarioOverrides ?? {};
    const numberOf = (value: unknown): number | null => (typeof value === 'number' ? value : null);
    const kept: ScenarioKept = {
      location: request.location,
      materialGrade: after.materialGrade ?? null,
      annualVolume: after.annualVolume ?? null,
      batchSize: numberOf(scenario.batchSize),
      productionLifeYears: numberOf(scenario.productionLifeYears),
    };
    return kept;
  }

  async apply(input: ScenarioApplicationInput): Promise<ScenarioApplicationResult> {
    const { bomItemId: id, userId, organizationId, token, request } = input;
    await this.requireWritable(request, token);
    // Resolved by OrganizationContextGuard on the route. A record written without it is invisible to its own organization (row-level security).
    if (!organizationId) throw new BadRequestException('No organization context: the apply cannot write records for the part.');
    const user = { id: userId };

    // 1. The part must be analysed; nothing is written, and the state is untouched, when it is not.
    await this.routes.requireAnalysis(id, user, token);

    // 2. One apply at a time, against the revision the caller saw.
    const revision = await this.begin(id, request.expectedRevision, token);
    const startedAt = new Date().toISOString();
    const warnings: string[] = [];

    try {
      // 3. The scenario fields.
      const before = await this.bomItems.findOne(id, userId, token);
      // A part with no material of its own whose drawing names one is costed in the drawing's material: its title block is the customer's
      // own statement of it (the page offers the same grade as "From drawing title block"). Said in the outcome; a grade picked here wins.
      const fromDrawing = !request.materialGrade?.trim() && !(before.materialGrade ?? before.material ?? '').trim() ? drawingMaterial(before.drawingIntelligence) : null;
      if (fromDrawing) warnings.push(`No material was set: costed in ${fromDrawing}, the material on the part's drawing (its title block).`);
      const grade = request.materialGrade?.trim() || fromDrawing || undefined;
      await this.writeFields(id, before, request, grade, fromDrawing ? 'drawing' : 'manual', userId, token);

      // 3b. A machined part's cutting is timed from its CAM programs only (user decision 2026-12-09). Programs planned with another material's
      // cutting data, or from another model or drawing measurement, are generated again first, so the quote is never of stale programs. A part
      // whose CAM cannot be generated is applied all the same: its cutting is not costed, and the outcome says why.
      const camNote = await this.camCurrent({ id, userId, organizationId, token });
      if (camNote) warnings.push(camNote);

      // 4. The material cost record, from the cost summary at this scenario. An assembly's or a weldment's material is its parts': with parts
      // under it in the BOM each part's record is in the roll-up, so it keeps none of its own (one written before, by an older Apply or as
      // another process, is retired: it would count the material twice). One with no parts under it is its own one component, and keeps its own.
      let material: ScenarioApplicationResult['material'] = null;
      const hasParts = (await this.bomItems.findChildren(id, token)).length > 0;
      const item = await this.bomItems.findOne(id, userId, token);
      // The grade the part is costed as, whether or not this Apply set it: another factory, quantity, route or stock changes the engine's material
      // too, and the record is the engine's material at this scenario after every Apply (it is kept when nothing of it moved).
      const partGrade = grade || (item.materialGrade ?? '').trim();
      if (partGrade || hasParts) {
        const summary = await this.costing.getCostSummary(id, userId, token, undefined, request.location, request.productionLifeYears);
        if (summary.materialOfParts === true) {
          const retired = await this.materials.retireOwnMaterial(id, userId, token);
          if (retired > 0) warnings.push(`${item.name}'s material is its parts' (each part's is in the BOM roll-up): its own material record was retired.`);
        } else if (partGrade) {
          // The record holds the material the summary priced: the grade, or the process's closest own material when the grade is not one of the
          // process's (MaterialResolutionService.gradeForProcess), so the material cost and the process costs are of the same material.
          const priced = summary.materialGrade.trim() || partGrade;
          if (priced !== partGrade) warnings.push(`"${partGrade}" is priced as "${priced}", a material of the part's process (the cost summary says why).`);
          const snapshot = await this.materials.ensure({ item, grade: priced, location: request.location, summary, userId, organizationId, token });
          material = { grade: priced, action: snapshot.action, recordId: snapshot.recordId };
        }
      }

      // 5. The route. When it is refused and the route applied before is gone with it (it was a route of the part's previous process:
      // RouteApplicationService.retireRouteOfAnotherProcess), that route's tooling goes too: a forging die is not in a molded part's cost.
      const routeBefore = await this.currentRouteId(id, token);
      let route: ScenarioApplicationResult['route'];
      try {
        route = await this.applyRoute(id, request, user, token, warnings);
      } catch (e: unknown) {
        if (routeBefore && !(await this.currentRouteId(id, token))) await this.toolingCosts.retire({ bomItemId: id, userId, token });
        throw e;
      }

      // 5b. The tooling the applied route needs (the mold), from the cost summary at this scenario.
      const afterRoute = await this.costing.getCostSummary(id, userId, token, undefined, request.location, request.productionLifeYears);
      const tooling = await this.toolingCosts.ensure({ bomItemId: id, summary: afterRoute, userId, organizationId, token });

      // 6. The machines picked in the Workflow Builder: a machine that cannot be saved is reported, and does not undo the route.
      const machineOverrides: ScenarioApplicationResult['machineOverrides'] = { saved: 0, failed: [] };
      for (const ov of request.machineOverrides ?? []) {
        try {
          await this.overrides.setMachineOverride(id, userId, token, ov.processKey, ov.mhrRecordId ?? null, request.location);
          machineOverrides.saved += 1;
        } catch (e: unknown) {
          machineOverrides.failed.push({ processKey: ov.processKey, message: e instanceof Error ? e.message : String(e) });
        }
      }

      // 7. Applied: revision + 1, with what the cost was worked out from (the analysis run applies it again when that changes).
      const costed = await this.bomItems.findOne(id, userId, token);
      const costedFrom = await this.analysisStatuses?.costedFrom(costed, token);
      // Where the geometry behind this cost came from, kept with the cost. A state that cannot be read never fails the apply: the cost
      // is then kept without it, and the part's page still shows the part's state as it is now.
      const geometry = await readGeometryState(this.database.getUserClient(token), costed).catch((failure: unknown) => {
        this.logger.warn(`The geometry state of ${id} could not be read for its applied cost: ${failure instanceof Error ? failure.message : String(failure)}`);
        return null;
      });
      const scenario: AppliedScenarioState = {
        revision: revision + 1, status: 'applied', startedAt, appliedAt: new Date().toISOString(), analysisVersion: currentFeatureGraphVersion(),
        ...(costedFrom ? { costedFrom } : {}),
        ...(geometry ? { geometry } : {}),
      };
      await this.bomItems.patchScenarioOverrides(id, { [APPLIED_SCENARIO_KEY]: scenario }, token);
      await this.audit.recordBestEffort({
        action: 'scenario_application.applied',
        targetType: 'bom_item',
        targetId: id,
        organizationId,
        meta: { revision: scenario.revision, route: route.routeId ?? route.mode, material: grade ?? null, trigger: input.trigger ?? 'person', geometry: geometry?.state ?? null },
      });
      // 8. What the BOM shows of the part is made current: its stored cost, and the rolled-up cost of every assembly above it.
      //    Writing the cost records only marks that figure as out of date; left so, the part showed 0.00 in its BOM and every
      //    total above it (the assembly's, the BOM's, the project's "Actual cost") was withheld until somebody asked for a
      //    recalculation. The costs themselves stand in the records whatever comes of this, so its failure is a warning.
      try {
        await this.shownCosts.refreshUpward(id, userId, token, organizationId);
      } catch (e: unknown) {
        warnings.push(`The cost shown in the BOM was not refreshed (${e instanceof Error ? e.message : String(e)}); it is refreshed when the BOM is next recalculated.`);
      }
      // 9. The ex-works quote of what was just applied: the stored cost and the quote rates of the scenario's factory (the part's organization's
      //    own, else the factory's default). It is read, never stored, so a later change of the rates shows without another apply.
      let quote: ScenarioApplicationResult['quote'] = null;
      try {
        quote = (await this.costTables.forItem(id, token)).quote;
        if (!quote) warnings.push(`No ex-works quote: there are no quote rates on file for ${request.location}.`);
      } catch (e: unknown) {
        warnings.push(`The ex-works quote could not be read (${e instanceof Error ? e.message : String(e)}); the applied cost stands.`);
      }
      return { scenario, material, tooling, route, machineOverrides, quote, warnings };
    } catch (e: unknown) {
      await this.fail(id, revision, startedAt, e, token);
      throw e;
    }
  }

  /**
   * Applies the part's saved scenario again as it stands: the same place, quantities, material and route (kept), so its cost is worked out
   * from the part's current analysis and CAM programs. What the analysis run does when those changed since the last apply (the status's
   * `applied_cost`), so nobody has to press Apply for a cost the app can work out by itself. Against the revision read here: an apply a
   * person starts meanwhile wins, and this one is refused (scenario_revision_conflict).
   *
   * `familyChanged`: the analysis has just changed the part's family (a part costed from its drawing as turned, given a solid the
   * analysis mills). The route kept was the one applied for the family the part was; it can still be one of the part's routes (a lathe
   * hosting a milled part's drilling), so it is not replaced as a route of another process is (applyRoute), and its cost had every
   * cutting line unpriced (2026-12-14). The route recommended for the family the part now is is applied instead.
   */
  async reapply(input: Omit<ScenarioApplicationInput, 'request' | 'trigger'> & { familyChanged?: boolean }): Promise<ScenarioApplicationResult> {
    const item = await this.bomItems.findOne(input.bomItemId, input.userId, input.token);
    const scenario = (item.scenarioOverrides ?? {}) as Record<string, unknown>;
    const location = typeof scenario['location'] === 'string' ? scenario['location'].trim() : '';
    if (!location) throw new BadRequestException('The part has no place it is made in: there is no saved cost to work out again.');
    const revision = Number((scenario[APPLIED_SCENARIO_KEY] as AppliedScenarioState | undefined)?.revision ?? 0);
    const { familyChanged, ...part } = input;
    return this.apply({ ...part, trigger: 'analysis', request: { location, expectedRevision: revision, route: { mode: familyChanged ? 'auto' : 'keep' } } });
  }

  private async applyRoute(
    id: string, request: ApplyScenarioDto, user: { id: string }, token: string, warnings: string[],
  ): Promise<ScenarioApplicationResult['route']> {
    const { route, location } = request;
    const batchSize = request.batchSize ?? undefined;
    let mode = route.mode;
    let routeId: string | undefined;
    if (mode === 'keep') {
      routeId = await this.currentRouteId(id, token);
      if (!routeId) {
        mode = 'auto';
        warnings.push('No route was applied yet, so the engine\'s recommendation was applied.');
      }
    }
    if (mode === 'custom') {
      const applied = await this.routes.applyCustomRoute(
        id, { baseCuttingRouteId: route.baseCuttingRouteId!, steps: route.steps!, location, ...(batchSize ? { batchSize } : {}) }, user as never, token,
      );
      if (applied.needsManualCycleTime.length > 0) warnings.push(`Set the cycle time of: ${applied.needsManualCycleTime.join(', ')}.`);
      return { mode, routeId: null, routeLabel: applied.routeLabel, created: applied.created, operations: applied.operations };
    }
    const wanted = mode === 'auto' ? AUTO_ROUTE_ID : (routeId ?? route.routeId!);
    // A kept route can belong to the part's earlier process (sheet metal before it became a sand casting): then the recommendation is applied.
    const applied = await this.routes.applyRoute(
      id, { routeId: wanted, location, ...(batchSize ? { batchSize } : {}) }, user as never, token, ...(mode === 'keep' ? [{ fallbackToRecommended: true }] : []),
    );
    if (applied.replacedRouteId) {
      warnings.push(`The applied route ${applied.replacedRouteId} is not a route for this part any more (its process changed): the recommended ${applied.routeLabel} was applied.`);
    }
    // What the route could not make or cost was applied as a $0 No Cost Feature: said, so the quote is never read as complete without it.
    for (const reason of applied.noCostFeatures ?? []) warnings.push(`${NO_COST_FEATURE} (not costed, $0): ${reason}`);
    return { mode, routeId: applied.routeId, routeLabel: applied.routeLabel, created: applied.created, operations: applied.operations };
  }

  /** The route id the active process records were written from (`auto_fill_from_route:<id>`), or null. */
  private async currentRouteId(id: string, token: string): Promise<string | undefined> {
    return (await this.appliedRoute(id, token)).routeId ?? undefined;
  }

  /**
   * The route the part's active operations were written from: the id of an engine route (`auto_fill_from_route:<id>`), and whether
   * they are instead a route a person built in the Workflow Builder (`auto_fill_from_custom_route:`). An Apply that keeps the route
   * cannot keep a hand-built one: it applies the engine's recommendation in its place, so a caller that must not replace it asks first.
   */
  /** Generates the part's CAM programs when it needs them and they are missing or stale; why not, when they cannot be. */
  private async camCurrent(input: { id: string; userId: string; organizationId: string; token: string }): Promise<string | null> {
    if (!this.analysisStatuses || !this.ncPrograms) return null;
    const { id, userId, organizationId, token } = input;
    const status = await this.analysisStatuses.forItem(await this.bomItems.findOne(id, userId, token), token);
    if (status.cam !== 'none' && status.cam !== 'stale') return null;
    try {
      await this.ncPrograms.generate({ id, userId, organizationId, token });
      return null;
    } catch (e: unknown) {
      return `Its CAM programs could not be generated (${e instanceof Error ? e.message : String(e)}): its cutting is not costed.`;
    }
  }

  async appliedRoute(id: string, token: string): Promise<{ routeId: string | null; custom: boolean }> {
    const { data, error } = await this.database.getUserClient(token).from('process_cost_records').select('notes').eq('bom_item_id', id).eq('is_active', true);
    if (error) throw new ConflictException(`Could not read the applied route: ${error.message}`);
    let routeId: string | null = null, custom = false;
    for (const row of (data ?? []) as Array<{ notes: string | null }>) {
      routeId ??= /^auto_fill_from_route:(.+)$/.exec(row.notes ?? '')?.[1] ?? null;
      if ((row.notes ?? '').startsWith(CUSTOM_ROUTE_NOTE)) custom = true;
    }
    return { routeId, custom };
  }

  /** begin_scenario_application, with its refusals as 409s the caller can act on. */
  private async begin(id: string, expectedRevision: number | undefined, token: string): Promise<number> {
    const { data, error } = await this.database.getUserClient(token).rpc('begin_scenario_application', {
      p_id: id,
      p_expected_revision: expectedRevision ?? null,
    });
    if (error) {
      const message = error.message ?? '';
      if (message.includes('scenario_revision_conflict')) throw new ConflictException({ code: 'scenario_revision_conflict', message: message.replace(/^.*?scenario_revision_conflict: /, '') });
      if (message.includes('scenario_apply_in_progress')) throw new ConflictException({ code: 'scenario_apply_in_progress', message: message.replace(/^.*?scenario_apply_in_progress: /, '') });
      throw new ConflictException(`Could not start the apply: ${message}`);
    }
    return Number(data ?? 0);
  }

  /** Records the failure on the item: the revision is unchanged and the earlier writes stay (see the class comment). Never throws: the original error matters. */
  private async fail(id: string, revision: number, startedAt: string, cause: unknown, token: string): Promise<void> {
    const raw = cause instanceof Error ? cause.message : String(cause);
    const state: AppliedScenarioState = { revision, status: 'failed', startedAt, failedAt: new Date().toISOString(), error: raw.slice(0, ERROR_MAX) };
    try {
      await this.bomItems.patchScenarioOverrides(id, { [APPLIED_SCENARIO_KEY]: state }, token);
    } catch (e: unknown) {
      this.logger.error(`Could not record the failed apply of ${id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
