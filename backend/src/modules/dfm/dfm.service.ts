import { Injectable, Logger } from '@nestjs/common';

import {
  reportOf,
  type DfmCheck,
  type DfmFinding,
  type DfmReport,
  type MissingInfo,
} from './dfm-report';
import { drawingDfm, type MaterialMatch } from './drawing-dfm';
import { isAssemblyRow } from './assembly-interference';
import { AssemblyInterferenceService } from './assembly-interference.service';
import { modelDfm } from './model-dfm';
import {
  modelToleranceChecks,
  modelTolerances,
  type ModelTolerances,
} from './model-tolerances';
import { isMachiningFamily } from '../../domain/part-family';
import { BOMItemsService } from '../bom-items/bom-items.service';
import { MachiningDfmService } from '../bom-items/costing/machining/dfm/machining-dfm.service';
import { processGroupOfFamily } from '../bom-items/costing/shared/core/offered-process-groups';
import {
  MACHINING_ROUTE_GROUP,
  STOCK_MACHINING_PROCESS_GROUP,
  familiesOfProcessGroup,
} from '../bom-items/costing/shared/core/part-family-process-group';
import { ToleranceReferenceService } from '../bom-items/costing/shared/tolerance/tolerance-reference.service';
import { FeatureToleranceService } from '../bom-items/services/feature-tolerance.service';
import { PartDfmService } from '../cost-studio/part-dfm.service';
import { RawMaterialsService } from '../raw-materials/raw-materials.service';

import type { DrawingFactsInput } from './drawing-facts';
import type { PartDfm } from '../cost-studio/part-dfm';

export interface DfmCaller {
  userId: string;
  token: string;
}

export const isMachinedProcess = (processGroup: string | null): boolean =>
  !!processGroup &&
  familiesOfProcessGroup(processGroup).some((family) => isMachiningFamily(family));

@Injectable()
export class DfmService {
  private readonly logger = new Logger(DfmService.name);

  constructor(
    private readonly tolerances: ToleranceReferenceService,
    private readonly machining: MachiningDfmService,
    private readonly materials: RawMaterialsService,
    private readonly bomItems: BOMItemsService,
    private readonly featureTolerances: FeatureToleranceService,
    private readonly partDfm: PartDfmService,
    private readonly interference: AssemblyInterferenceService,
  ) {}

  async partReport(
    bomItemId: string,
    caller: DfmCaller,
  ): Promise<{ report: DfmReport; model: PartDfm | null }> {
    const item = (await this.bomItems.findOne(
      bomItemId,
      caller.userId,
      caller.token,
    )) as unknown as Record<string, unknown> & {
      scenarioOverrides?: Record<string, unknown> | null;
      featureGraph?: unknown;
    };
    const set = item.scenarioOverrides ?? {};
    const family =
      typeof item['familyClassification'] === 'string'
        ? item['familyClassification']
        : null;
    const named =
      typeof set['processGroup'] === 'string' && set['processGroup'] !== ''
        ? set['processGroup']
        : family
          ? processGroupOfFamily(family)
          : null;
    const process =
      named === MACHINING_ROUTE_GROUP ? STOCK_MACHINING_PROCESS_GROUP : named;
    const location = typeof set['location'] === 'string' ? set['location'] : null;
    const graph = item.featureGraph as
      { classification?: { source?: unknown } } | null | undefined;
    const modelFile = [item['fileStepPath'], item['file3dPath']].some(
      (p) => typeof p === 'string' && p !== '',
    );
    const hasModel =
      modelFile &&
      !!graph &&
      typeof graph === 'object' &&
      Object.keys(graph).length > 0 &&
      graph.classification?.source !== 'drawing';

    const assembly = isAssemblyRow(item['itemType']) && typeof item['bomId'] === 'string';
    const [view, model, clash, pmi] = await Promise.all([
      this.featureTolerances
        .drawingReadingView(bomItemId, caller.token)
        .catch(() => null),
      hasModel
        ? this.partDfm.forPart(bomItemId, {
            userId: caller.userId,
            accessToken: caller.token,
          })
        : Promise.resolve(null),
      assembly
        ? this.interference.check(bomItemId, item['bomId'] as string, caller.token)
        : Promise.resolve(null),
      hasModel ? this.modelTolerances(bomItemId, caller) : Promise.resolve(null),
    ]);
    const findings: Omit<DfmFinding, 'id'>[] = [];
    const checks: DfmCheck[] = [];
    const missing: MissingInfo[] = [];

    const three = model ? modelDfm(model) : null;
    if (view) {
      const ra = (
        item['drawingIntelligence'] as { surface_finish_ra?: unknown } | null | undefined
      )?.surface_finish_ra;
      const reading: DrawingFactsInput = {
        material: view.material,
        shape: view.shape,
        holes: view.holes,
        features: view.features,
        tolerances:
          pmi && 'tolerances' in pmi
            ? view.tolerances.filter((_, n) => !pmi.coveredReadings.has(n))
            : view.tolerances,
        generalTolerance: view.generalTolerance,
        unsure: view.unsure,
        questions: view.questions,
        ...(typeof ra === 'number' && ra > 0 ? { surfaceFinishRaUm: ra } : {}),
      };
      const [two] = await this.drawingReports(reading, [process], caller, location);
      const measured = new Set(
        (three?.checks ?? [])
          .filter((c) => c.status === 'passed' || c.status === 'failed')
          .map((c) => c.check),
      );
      const keep = (check: string, status?: DfmCheck['status']) =>
        !(hasModel && (measured.has(check) || status === 'unavailable'));
      findings.push(
        ...two!.findings.filter((f) => keep(f.check)).map(({ id: _id, ...f }) => f),
      );
      checks.push(...two!.checks.filter((c) => keep(c.check, c.status)));
      missing.push(...two!.missing);
    }
    if (three) {
      findings.push(...three.findings);
      checks.push(...three.checks);
    }
    if (pmi) {
      const judged =
        'tolerances' in pmi
          ? await this.pmiChecks(pmi, process, location)
          : { findings: [], missing: [], checks: [pmi.unread] };
      findings.push(...judged.findings);
      checks.push(...judged.checks);
      missing.push(...judged.missing, ...('tolerances' in pmi ? pmi.missing : []));
    }
    if (!three && !view && !clash) {
      checks.push({
        check: 'Inputs',
        name: 'A drawing or a 3D model to judge',
        path: '2d',
        status: 'not_evaluated',
        detail: 'The part has neither a read drawing nor a CAD analysis.',
      });
    }
    if (clash) {
      const kept = checks.filter((c) => c.check !== 'Interference');
      checks.splice(0, checks.length, ...kept, clash.check);
      findings.push(...clash.findings);
    }
    const measuredParts = !!clash && clash.check.status !== 'not_evaluated';
    return {
      report: reportOf({
        process,
        inputs: { drawing: !!view, model: hasModel || measuredParts },
        findings,
        checks,
        missing,
      }),
      model,
    };
  }

  private async modelTolerances(
    bomItemId: string,
    caller: DfmCaller,
  ): Promise<ModelTolerances | { unread: DfmCheck }> {
    try {
      const view = await this.featureTolerances.get(bomItemId, caller.token);
      return modelTolerances(
        view.detection,
        view.instances.map((i) => i.instance),
      );
    } catch (e) {
      this.logger.warn(
        `PMI tolerances for DFM failed: ${e instanceof Error ? e.message : String(e)}`,
      );
      return {
        unread: {
          check: 'ToleranceCapability',
          name: 'Tolerances the process holds',
          path: '3d',
          status: 'not_evaluated',
          detail: "The model's PMI could not be read.",
        },
      };
    }
  }

  private async pmiChecks(
    pmi: ModelTolerances,
    process: string | null,
    location: string | null,
  ) {
    const capability = await this.capability(location);
    return modelToleranceChecks(
      pmi,
      process,
      capability.reference,
      isMachinedProcess(process),
      capability.missing,
    );
  }

  private capability(location: string | null | undefined) {
    return this.tolerances.get(location).catch((e: unknown) => {
      this.logger.warn(
        `capability tables for DFM failed: ${e instanceof Error ? e.message : String(e)}`,
      );
      return {
        reference: null,
        missing: ['the capability tables could not be read just now'],
      };
    });
  }

  async drawingReports(
    reading: DrawingFactsInput,
    processGroups: readonly (string | null)[],
    caller: DfmCaller,
    location?: string | null,
    options: { material?: boolean } = {},
  ): Promise<DfmReport[]> {
    const [capability, machining] = await Promise.all([
      this.capability(location),
      processGroups.some(isMachinedProcess)
        ? this.machining.reference(reading.material ?? null).catch(() => null)
        : Promise.resolve(null),
    ]);
    return Promise.all(
      processGroups.map(async (process) =>
        drawingDfm({
          reading,
          process,
          machined: isMachinedProcess(process),
          capability: capability.reference,
          capabilityMissing: capability.missing,
          machining,
          material:
            options.material === false
              ? null
              : await this.material(reading.material ?? null, process, caller),
        }),
      ),
    );
  }

  private async material(
    stated: string | null,
    process: string | null,
    caller: DfmCaller,
  ): Promise<MaterialMatch | null> {
    if (!stated || !process) return null;
    try {
      const m = await this.materials.matchStated(
        stated,
        process,
        caller.userId,
        caller.token,
      );
      return {
        found: m.found,
        reason: m.reason,
        options: m.options.map((o) => o.material.materialGrade || o.material.material),
      };
    } catch (e) {
      this.logger.warn(
        `material match for DFM failed: ${e instanceof Error ? e.message : String(e)}`,
      );
      return null;
    }
  }
}
