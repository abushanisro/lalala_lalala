import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';

import { ProductAnalyticsService } from '../../../common/analytics/product-analytics.service';
import { AuditService } from '../../../common/audit/audit.service';
import { DatabaseService } from '../../../common/database/database.service';
import { currentFeatureGraphVersion } from '../analysis-status';
import { BOMItemsService } from '../bom-items.service';
import { BomItemCostingService } from '../bom-item-costing.service';
import { COST_REGION_KEY, loadCostRegions } from '../costing/shared/region/cost-region';
import { NO_COST_FEATURE } from '../costing/shared/core/engine-kernel';
import { CostOverridesService } from './cost-overrides.service';
import { AUTO_ROUTE_ID, CUSTOM_ROUTE_NOTE } from '../dto/apply-route.dto';
import type {
  AppliedScenarioState,
  ApplyScenarioDto,
  ScenarioApplicationResult,
  ScenarioFields,
  ScenarioKept,
} from '../dto/apply-scenario.dto';
import { MaterialCostSnapshotService } from './material-cost-snapshot.service';
import { ToolingCostSnapshotService } from './tooling-cost-snapshot.service';
import { BomItemCostService } from './bom-item-cost.service';
import { CostTableService } from './cost-table.service';
import { RouteApplicationService } from './route-application.service';
import { AnalysisStatusService } from './analysis-status.service';
import { NcProgramService } from './nc-program.service';
import { geometryStateOf } from '../../drawing-readings/geometry-state';

export interface ScenarioApplicationInput {
  bomItemId: string;
  userId: string;
  organizationId: string;
  token: string;
  request: ApplyScenarioDto;
  trigger?: 'person' | 'analysis';
}

export const APPLIED_SCENARIO_KEY = 'appliedScenario';

const ERROR_MAX = 500;

const UNSPECIFIED_MATERIAL =
  /^(?:|unknown|not specified|none|n\/?a|-+|refer(?: to)? notes?|see notes?|as per notes?)$/i;
const DRAWING_MATERIAL_MIN_CONFIDENCE = 0.5;

export function drawingMaterial(intelligence: unknown): string | null {
  const di = (intelligence ?? {}) as {
    material?: unknown;
    material_confidence?: unknown;
    materialConfidence?: unknown;
  };
  const text = typeof di.material === 'string' ? di.material.trim() : '';
  if (!text || UNSPECIFIED_MATERIAL.test(text)) return null;
  const confidence = Number(di.material_confidence ?? di.materialConfidence);
  return Number.isFinite(confidence) && confidence < DRAWING_MATERIAL_MIN_CONFIDENCE
    ? null
    : text;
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
    private readonly analysisStatuses?: AnalysisStatusService,
    private readonly ncPrograms?: NcProgramService,
    @Optional() private readonly analytics?: ProductAnalyticsService,
  ) {}

  private async requireWritable(request: ScenarioFields, token: string): Promise<void> {
    if (request.scenarioPatch && APPLIED_SCENARIO_KEY in request.scenarioPatch) {
      throw new BadRequestException(
        `scenarioPatch cannot set ${APPLIED_SCENARIO_KEY}: the apply owns it`,
      );
    }
    const namedRegion: unknown = request.scenarioPatch?.[COST_REGION_KEY];
    if (namedRegion !== undefined && namedRegion !== null && namedRegion !== '') {
      const regions = await loadCostRegions(
        this.database.getClient(token),
        request.location,
      );
      if (
        typeof namedRegion !== 'string' ||
        !regions.some((r) => r.region === namedRegion)
      ) {
        throw new BadRequestException(
          `'${String(namedRegion)}' is not a region of ${request.location}.`,
        );
      }
    }
  }

  private async writeFields(
    id: string,
    before: { materialGrade?: string | null; material?: string | null },
    request: ScenarioFields,
    grade: string | undefined,
    gradeSource: 'drawing' | 'manual',
    userId: string,
    token: string,
  ): Promise<void> {
    const itemPatch: Record<string, unknown> = {};
    if (request.annualVolume !== undefined)
      itemPatch['annualVolume'] = request.annualVolume;
    if (grade && grade !== (before.materialGrade ?? before.material ?? null)) {
      itemPatch['materialGrade'] = grade;
      itemPatch['materialSource'] = gradeSource;
    }
    if (Object.keys(itemPatch).length > 0)
      await this.bomItems.update(id, itemPatch as never, userId, token);

    await this.bomItems.patchScenarioOverrides(
      id,
      {
        location: request.location,
        ...(request.batchSize === null
          ? { batchSize: null }
          : request.batchSize !== undefined
            ? { batchSize: request.batchSize }
            : {}),
        ...(request.productionLifeYears !== undefined
          ? { productionLifeYears: request.productionLifeYears }
          : {}),
        ...(request.scenarioPatch ?? {}),
      },
      token,
    );
  }

  async keep(input: {
    bomItemId: string;
    userId: string;
    token: string;
    request: ScenarioFields;
  }): Promise<ScenarioKept> {
    const { bomItemId: id, userId, token, request } = input;
    await this.requireWritable(request, token);
    const before = await this.bomItems.findOne(id, userId, token);
    const named = request.materialGrade?.trim();
    await this.writeFields(
      id,
      before,
      request,
      named === '' ? undefined : named,
      'manual',
      userId,
      token,
    );
    const after = await this.bomItems.findOne(id, userId, token);
    const scenario: Record<string, unknown> = after.scenarioOverrides ?? {};
    const numberOf = (value: unknown): number | null =>
      typeof value === 'number' ? value : null;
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
    if (!organizationId)
      throw new BadRequestException(
        'No organization context: the apply cannot write records for the part.',
      );
    const user = { id: userId };

    await this.routes.requireAnalysis(id, user, token);

    const revision = await this.begin(id, request.expectedRevision, token);
    const startedAt = new Date().toISOString();
    const warnings: string[] = [];

    try {
      const before = await this.bomItems.findOne(id, userId, token);
      const fromDrawing =
        !request.materialGrade?.trim() &&
        !(before.materialGrade ?? before.material ?? '').trim()
          ? drawingMaterial(before.drawingIntelligence)
          : null;
      if (fromDrawing)
        warnings.push(
          `No material was set: costed in ${fromDrawing}, the material on the part's drawing (its title block).`,
        );
      const grade = request.materialGrade?.trim() || fromDrawing || undefined;
      await this.writeFields(
        id,
        before,
        request,
        grade,
        fromDrawing ? 'drawing' : 'manual',
        userId,
        token,
      );

      const camNote = await this.camCurrent({ id, userId, organizationId, token });
      if (camNote) warnings.push(camNote);

      let material: ScenarioApplicationResult['material'] = null;
      const hasParts = (await this.bomItems.findChildren(id, token)).length > 0;
      const item = await this.bomItems.findOne(id, userId, token);
      const partGrade = grade || (item.materialGrade ?? '').trim();
      if (partGrade || hasParts) {
        const summary = await this.costing.getCostSummary(
          id,
          userId,
          token,
          undefined,
          request.location,
          request.productionLifeYears,
        );
        if (summary.materialOfParts === true) {
          const retired = await this.materials.retireOwnMaterial(id, userId, token);
          if (retired > 0)
            warnings.push(
              `${item.name}'s material is its parts' (each part's is in the BOM roll-up): its own material record was retired.`,
            );
        } else if (partGrade) {
          const priced = summary.materialGrade.trim() || partGrade;
          if (priced !== partGrade)
            warnings.push(
              `"${partGrade}" is priced as "${priced}", a material of the part's process (the cost summary says why).`,
            );
          const snapshot = await this.materials.ensure({
            item,
            grade: priced,
            location: request.location,
            summary,
            userId,
            organizationId,
            token,
          });
          material = {
            grade: priced,
            action: snapshot.action,
            recordId: snapshot.recordId,
          };
        }
      }

      const routeBefore = await this.currentRouteId(id, token);
      let route: ScenarioApplicationResult['route'];
      try {
        route = await this.applyRoute(id, request, user, token, warnings);
      } catch (e: unknown) {
        if (routeBefore && !(await this.currentRouteId(id, token)))
          await this.toolingCosts.retire({ bomItemId: id, userId, token });
        throw e;
      }

      const afterRoute = await this.costing.getCostSummary(
        id,
        userId,
        token,
        undefined,
        request.location,
        request.productionLifeYears,
      );
      const tooling = await this.toolingCosts.ensure({
        bomItemId: id,
        summary: afterRoute,
        userId,
        organizationId,
        token,
      });

      const machineOverrides: ScenarioApplicationResult['machineOverrides'] = {
        saved: 0,
        failed: [],
      };
      for (const ov of request.machineOverrides ?? []) {
        try {
          await this.overrides.setMachineOverride(
            id,
            userId,
            token,
            ov.processKey,
            ov.mhrRecordId ?? null,
            request.location,
          );
          machineOverrides.saved += 1;
        } catch (e: unknown) {
          machineOverrides.failed.push({
            processKey: ov.processKey,
            message: e instanceof Error ? e.message : String(e),
          });
        }
      }

      const costed = await this.bomItems.findOne(id, userId, token);
      const costedFrom = await this.analysisStatuses?.costedFrom(costed, token);
      const geometry = geometryStateOf(costed);
      const scenario: AppliedScenarioState = {
        revision: revision + 1,
        status: 'applied',
        startedAt,
        appliedAt: new Date().toISOString(),
        analysisVersion: currentFeatureGraphVersion(),
        ...(costedFrom ? { costedFrom } : {}),
        geometry,
      };
      await this.bomItems.patchScenarioOverrides(
        id,
        { [APPLIED_SCENARIO_KEY]: scenario },
        token,
      );
      await this.audit.recordBestEffort({
        action: 'scenario_application.applied',
        targetType: 'bom_item',
        targetId: id,
        organizationId,
        meta: {
          revision: scenario.revision,
          route: route.routeId ?? route.mode,
          material: grade ?? null,
          trigger: input.trigger ?? 'person',
          geometry: geometry.state,
        },
      });
      try {
        await this.shownCosts.refreshUpward(id, userId, token, organizationId);
      } catch (e: unknown) {
        warnings.push(
          `The cost shown in the BOM was not refreshed (${e instanceof Error ? e.message : String(e)}); it is refreshed when the BOM is next recalculated.`,
        );
      }
      let quote: ScenarioApplicationResult['quote'] = null;
      try {
        quote = (await this.costTables.forItem(id, token)).quote;
        if (!quote)
          warnings.push(
            `No ex-works quote: there are no quote rates on file for ${request.location}.`,
          );
        else
          this.analytics?.capture(
            'quote_produced',
            { bom_item_id: id, quote: 'ex_works', location: request.location },
            { userId, organizationId },
          );
      } catch (e: unknown) {
        warnings.push(
          `The ex-works quote could not be read (${e instanceof Error ? e.message : String(e)}); the applied cost stands.`,
        );
      }
      return { scenario, material, tooling, route, machineOverrides, quote, warnings };
    } catch (e: unknown) {
      await this.fail(id, revision, startedAt, e, token);
      throw e;
    }
  }

  async reapply(
    input: Omit<ScenarioApplicationInput, 'request' | 'trigger'> & {
      familyChanged?: boolean;
    },
  ): Promise<ScenarioApplicationResult> {
    const item = await this.bomItems.findOne(input.bomItemId, input.userId, input.token);
    const scenario = (item.scenarioOverrides ?? {}) as Record<string, unknown>;
    const location =
      typeof scenario['location'] === 'string' ? scenario['location'].trim() : '';
    if (!location)
      throw new BadRequestException(
        'The part has no place it is made in: there is no saved cost to work out again.',
      );
    const revision = Number(
      (scenario[APPLIED_SCENARIO_KEY] as AppliedScenarioState | undefined)?.revision ?? 0,
    );
    const { familyChanged, ...part } = input;
    return this.apply({
      ...part,
      trigger: 'analysis',
      request: {
        location,
        expectedRevision: revision,
        route: { mode: familyChanged ? 'auto' : 'keep' },
      },
    });
  }

  private async applyRoute(
    id: string,
    request: ApplyScenarioDto,
    user: { id: string },
    token: string,
    warnings: string[],
  ): Promise<ScenarioApplicationResult['route']> {
    const { route, location } = request;
    const batchSize = request.batchSize ?? undefined;
    let mode = route.mode;
    let routeId: string | undefined;
    if (mode === 'keep') {
      routeId = await this.currentRouteId(id, token);
      if (!routeId) {
        mode = 'auto';
        warnings.push(
          "No route was applied yet, so the engine's recommendation was applied.",
        );
      }
    }
    if (mode === 'custom') {
      const applied = await this.routes.applyCustomRoute(
        id,
        {
          baseCuttingRouteId: route.baseCuttingRouteId!,
          steps: route.steps!,
          location,
          ...(batchSize ? { batchSize } : {}),
        },
        user as never,
        token,
      );
      if (applied.needsManualCycleTime.length > 0)
        warnings.push(
          `Set the cycle time of: ${applied.needsManualCycleTime.join(', ')}.`,
        );
      return {
        mode,
        routeId: null,
        routeLabel: applied.routeLabel,
        created: applied.created,
        operations: applied.operations,
      };
    }
    const wanted = mode === 'auto' ? AUTO_ROUTE_ID : (routeId ?? route.routeId!);
    const applied = await this.routes.applyRoute(
      id,
      { routeId: wanted, location, ...(batchSize ? { batchSize } : {}) },
      user as never,
      token,
      ...(mode === 'keep' ? [{ fallbackToRecommended: true }] : []),
    );
    if (applied.replacedRouteId) {
      warnings.push(
        `The applied route ${applied.replacedRouteId} ${applied.replacedBecause ?? 'is not a route for this part any more'}: the recommended ${applied.routeLabel} was applied.`,
      );
    }
    for (const reason of applied.noCostFeatures ?? [])
      warnings.push(`${NO_COST_FEATURE} (not costed, $0): ${reason}`);
    return {
      mode,
      routeId: applied.routeId,
      routeLabel: applied.routeLabel,
      created: applied.created,
      operations: applied.operations,
    };
  }

  private async currentRouteId(id: string, token: string): Promise<string | undefined> {
    return (await this.appliedRoute(id, token)).routeId ?? undefined;
  }

  private async camCurrent(input: {
    id: string;
    userId: string;
    organizationId: string;
    token: string;
  }): Promise<string | null> {
    if (!this.analysisStatuses || !this.ncPrograms) return null;
    const { id, userId, organizationId, token } = input;
    const status = await this.analysisStatuses.forItem(
      await this.bomItems.findOne(id, userId, token),
      token,
    );
    if (status.cam !== 'none' && status.cam !== 'stale') return null;
    try {
      await this.ncPrograms.generate({ id, userId, organizationId, token });
      return null;
    } catch (e: unknown) {
      return `Its CAM programs could not be generated (${e instanceof Error ? e.message : String(e)}): its cutting is not costed.`;
    }
  }

  async appliedRoute(
    id: string,
    token: string,
  ): Promise<{ routeId: string | null; custom: boolean }> {
    const { data, error } = await this.database
      .getUserClient(token)
      .from('process_cost_records')
      .select('notes')
      .eq('bom_item_id', id)
      .eq('is_active', true);
    if (error)
      throw new ConflictException(`Could not read the applied route: ${error.message}`);
    let routeId: string | null = null,
      custom = false;
    for (const row of (data ?? []) as Array<{ notes: string | null }>) {
      routeId ??= /^auto_fill_from_route:(.+)$/.exec(row.notes ?? '')?.[1] ?? null;
      if ((row.notes ?? '').startsWith(CUSTOM_ROUTE_NOTE)) custom = true;
    }
    return { routeId, custom };
  }

  private async begin(
    id: string,
    expectedRevision: number | undefined,
    token: string,
  ): Promise<number> {
    const { data, error } = await this.database
      .getUserClient(token)
      .rpc('begin_scenario_application', {
        p_id: id,
        p_expected_revision: expectedRevision ?? null,
      });
    if (error) {
      const message = error.message ?? '';
      if (message.includes('scenario_revision_conflict'))
        throw new ConflictException({
          code: 'scenario_revision_conflict',
          message: message.replace(/^.*?scenario_revision_conflict: /, ''),
        });
      if (message.includes('scenario_apply_in_progress'))
        throw new ConflictException({
          code: 'scenario_apply_in_progress',
          message: message.replace(/^.*?scenario_apply_in_progress: /, ''),
        });
      throw new ConflictException(`Could not start the apply: ${message}`);
    }
    return Number(data ?? 0);
  }

  private async fail(
    id: string,
    revision: number,
    startedAt: string,
    cause: unknown,
    token: string,
  ): Promise<void> {
    const raw = cause instanceof Error ? cause.message : String(cause);
    const state: AppliedScenarioState = {
      revision,
      status: 'failed',
      startedAt,
      failedAt: new Date().toISOString(),
      error: raw.slice(0, ERROR_MAX),
    };
    try {
      await this.bomItems.patchScenarioOverrides(
        id,
        { [APPLIED_SCENARIO_KEY]: state },
        token,
      );
    } catch (e: unknown) {
      this.logger.error(
        `Could not record the failed apply of ${id}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
}
