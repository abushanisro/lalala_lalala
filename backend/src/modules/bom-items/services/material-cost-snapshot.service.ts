import { Injectable, InternalServerErrorException, Logger } from '@nestjs/common';

import { RawMaterialsService } from '../../raw-materials/raw-materials.service';
import { RawMaterialCostService } from '../../raw-materials/services/raw-material-cost.service';
import type { BOMItemResponseDto } from '../dto/bom-item-response.dto';
import type { CostSummaryResponseDto } from '../dto/cost-breakdown.dto';
import {
  deriveMaterialUsage,
  usageAtEngineCost,
  type DeriveMaterialUsageInput,
  type MaterialUsage,
} from '../costing/shared/material-usage';
import {
  explainMaterialUsage,
  type MaterialUsageExplanation,
} from '../costing/shared/material-usage-explanation';
import { CAD_FAMILY_TO_PROCESS_GROUP } from '../costing/shared/core/part-family-process-group';
import { TWO_MODEL_FAMILY } from '../costing/two-model/two-model-cost';

export interface MaterialSnapshotInput {
  item: BOMItemResponseDto;
  grade: string;
  location: string;
  summary: CostSummaryResponseDto;
  userId: string;
  organizationId: string;
  token: string;
}

export interface MaterialSnapshotResult {
  action: 'kept' | 'replaced';
  recordId: string | null;
  usage: MaterialUsage | null;
}

export const sourceComponentMaterialName = (sourceName: string) =>
  `Source component: ${sourceName}`;

const STALE_RELATIVE_DIFFERENCE = 0.01;

const relDiff = (stored: number, live: number) =>
  live > 0 ? Math.abs(stored - live) / live : 0;

@Injectable()
export class MaterialCostSnapshotService {
  private readonly logger = new Logger(MaterialCostSnapshotService.name);

  constructor(
    private readonly costRecords: RawMaterialCostService,
    private readonly materials: RawMaterialsService,
  ) {}

  async retireOwnMaterial(
    itemId: string,
    userId: string,
    token: string,
  ): Promise<number> {
    const { records } = await this.costRecords.findAll(
      { bomItemId: itemId, isActive: true, page: 1, limit: 10 },
      userId,
      token,
    );
    await this.retire(records, userId, token);
    return records.length;
  }

  private async retire(
    records: readonly { id: string }[],
    userId: string,
    token: string,
  ): Promise<void> {
    for (const r of records) {
      try {
        await this.costRecords.update(r.id, { isActive: false }, userId, token);
      } catch (e: unknown) {
        throw new InternalServerErrorException(
          `Could not retire the existing material cost record ${r.id}: ${e instanceof Error ? e.message : String(e)}. Nothing was added, to avoid a duplicate.`,
        );
      }
    }
  }

  async ensure(input: MaterialSnapshotInput): Promise<MaterialSnapshotResult> {
    const { item, grade, location, summary, userId, organizationId, token } = input;
    const { liveGross, liveNet } = liveWeights(summary);
    const usdPerKg = (summary.materialCostPerKg ?? 0) / (summary.usdToDisplayRate ?? 1);
    const engineUsd = (summary.materialCost ?? 0) / (summary.usdToDisplayRate ?? 1);

    const active =
      (
        await this.costRecords.findAll(
          { bomItemId: item.id, isActive: true, page: 1, limit: 10 } as never,
          userId,
          token,
        )
      ).records ?? [];

    if (summary.family === TWO_MODEL_FAMILY) {
      return summary.sourceComponent
        ? this.ensureSourceComponent(input, active)
        : { action: 'kept', recordId: null, usage: null };
    }

    const existing = active.find(
      (r) => (r.totalCost ?? 0) > 0 && r.materialName === grade,
    );
    const staleAgainstNesting =
      !!existing &&
      ((liveGross !== null &&
        relDiff(Number(existing.grossUsage ?? 0), liveGross) >
          STALE_RELATIVE_DIFFERENCE) ||
        (liveNet !== null &&
          relDiff(Number(existing.netUsage ?? 0), liveNet) > STALE_RELATIVE_DIFFERENCE));
    const staleAgainstLocation = !!existing && (existing.country ?? '') !== location;
    const staleAgainstCost =
      !!existing &&
      engineUsd > 0 &&
      usdPerKg > 0 &&
      relDiff(Number(existing.unitCost ?? 0), usdPerKg) <= 1e-6 &&
      relDiff(Number(existing.totalCost ?? 0), engineUsd) > STALE_RELATIVE_DIFFERENCE;
    const enginePrice = existing?.engineUnitCostUsd ?? null;
    const staleAgainstPrice =
      !!existing &&
      usdPerKg > 0 &&
      enginePrice != null &&
      enginePrice > 0 &&
      relDiff(Number(existing.unitCost ?? 0), enginePrice) <= 1e-6 &&
      relDiff(enginePrice, usdPerKg) > STALE_RELATIVE_DIFFERENCE;
    const stockLabel =
      summary.stockMachining?.stockLabel?.trim() ||
      summary.blankSpec?.sizeLabel?.trim() ||
      undefined;
    if (
      existing &&
      !staleAgainstNesting &&
      !staleAgainstLocation &&
      !staleAgainstCost &&
      !staleAgainstPrice
    ) {
      if (stockLabel && existing.stockLabel !== stockLabel)
        await this.costRecords.update(
          existing.id,
          { stockLabel } as never,
          userId,
          token,
        );
      return { action: 'kept', recordId: existing.id, usage: null };
    }

    await this.retire(active, userId, token);

    const material = await this.findMaterial(
      grade,
      processGroupOf(item, summary),
      userId,
      token,
    );
    const usage = deriveMaterialUsage(
      usageInput(item, summary, material?.densityKgM3 ?? null),
    );

    const created = await this.costRecords.create(
      {
        bomItemId: item.id,
        ...(material?.id ? { materialId: material.id } : {}),
        materialName: grade,
        materialGroup: material?.materialGroup,
        materialType: material?.materialType,
        materialDescription: material?.materialDescription,
        ...(stockLabel ? { stockLabel } : {}),
        country: location,
        netUsage: usage.netUsage,
        grossUsage: usage.grossUsage,
        scrap: usage.scrapPct,
        overhead: 0,
        reclaimRate: 0,
        unitCost: 0,
        isActive: true,
      } as never,
      userId,
      token,
      organizationId,
    );

    const looked = created.unitCost > 0;
    const differs =
      Math.abs(usdPerKg - created.unitCost) > 1e-6 * Math.max(usdPerKg, 1e-9);
    const takesEnginePrice =
      usdPerKg > 0 && differs && (!looked || summary.materialSource === 'db');
    if (takesEnginePrice) {
      const notes = looked
        ? `The unit cost is the cost engine's price per kg (${usdPerKg.toFixed(4)} USD), the price the quote used; raw_materials lists ${created.unitCost.toFixed(4)} USD for "${grade}" at ${location}.`
        : `No raw_materials price for "${grade}" at ${location}: the unit cost is the cost engine's price per kg (${usdPerKg.toFixed(4)} USD).`;
      this.logger.log(
        `Material record for "${grade}" at ${location}: the engine's ${usdPerKg.toFixed(4)} USD/kg${looked ? ` (raw_materials ${created.unitCost.toFixed(4)})` : ''}`,
      );
      await this.costRecords.update(
        created.id,
        { unitCost: usdPerKg, notes } as never,
        userId,
        token,
        'USD',
        usdPerKg,
      );
    }
    if (takesEnginePrice || (usdPerKg > 0 && !differs)) {
      const fit = usageAtEngineCost(usage, usdPerKg, engineUsd);
      const refit =
        fit.reclaimRate > 0 || Math.abs(fit.grossUsage - usage.grossUsage) >= 1e-4;
      const scrap =
        fit.grossUsage > 0
          ? Number(
              (((fit.grossUsage - usage.netUsage) / fit.grossUsage) * 100).toFixed(2),
            )
          : 0;
      const changes = refit
        ? { grossUsage: fit.grossUsage, scrap, reclaimRate: fit.reclaimRate }
        : {};
      if (!takesEnginePrice)
        await this.costRecords.update(
          created.id,
          changes as never,
          userId,
          token,
          undefined,
          usdPerKg,
        );
      else if (refit)
        await this.costRecords.update(created.id, changes as never, userId, token);
    }
    return { action: 'replaced', recordId: created.id, usage };
  }

  private async ensureSourceComponent(
    input: MaterialSnapshotInput,
    active: Array<{
      id: string;
      materialName?: string | null;
      totalCost?: number | null;
      country?: string | null;
    }>,
  ): Promise<MaterialSnapshotResult> {
    const { item, location, summary, userId, organizationId, token } = input;
    const source = summary.sourceComponent!;
    const usd = source.totalCost / (summary.usdToDisplayRate ?? 1);
    const name = sourceComponentMaterialName(source.name);
    const existing = active.find(
      (r) =>
        r.materialName === name &&
        (r.country ?? '') === location &&
        Math.abs((r.totalCost ?? 0) - usd) <=
          Math.max(0.005, usd * STALE_RELATIVE_DIFFERENCE),
    );
    if (existing && active.length === 1)
      return { action: 'kept', recordId: existing.id, usage: null };
    for (const r of active) {
      try {
        await this.costRecords.update(r.id, { isActive: false } as never, userId, token);
      } catch (e: unknown) {
        throw new InternalServerErrorException(
          `Could not retire the existing material cost record ${r.id}: ${e instanceof Error ? e.message : String(e)}. Nothing was added, to avoid a duplicate.`,
        );
      }
    }
    const created = await this.costRecords.create(
      {
        bomItemId: item.id,
        materialName: name,
        materialDescription: `2-Model Machining: machined from ${source.name}, at its ${source.basis === 'fully_burdened' ? 'fully burdened' : 'piece part'} cost (material ${source.materialCost.toFixed(2)}, process ${source.processCost.toFixed(2)}, tooling ${source.toolingCost.toFixed(2)}).`,
        country: location,
        uom: 'PC',
        netUsage: 1,
        grossUsage: 1,
        scrap: 0,
        overhead: 0,
        reclaimRate: 0,
        unitCost: usd,
        isActive: true,
      } as never,
      userId,
      token,
      organizationId,
    );
    return { action: 'replaced', recordId: created.id, usage: null };
  }

  async explain(
    item: BOMItemResponseDto,
    grade: string,
    summary: CostSummaryResponseDto,
    userId: string,
    token: string,
  ): Promise<MaterialUsageExplanation> {
    const material = grade
      ? await this.findMaterial(grade, processGroupOf(item, summary), userId, token)
      : null;
    return explainMaterialUsage({
      ...usageInput(item, summary, material?.densityKgM3 ?? null),
      calculatorRuns: summary.calculatorRuns ?? null,
      runnerSystem: summary.injectionMolding?.runnerSystemType ?? null,
    });
  }

  private async findMaterial(
    grade: string,
    processGroup: string | null,
    userId: string,
    token: string,
  ) {
    const exact = (m: { material?: string; materialGrade?: string }) =>
      m.materialGrade === grade ||
      m.material === grade ||
      `${m.material ?? ''} ${m.materialGrade ?? ''}`.trim() === grade;
    const search = async (group: string | null) => {
      const { items } = await this.materials.findAll(
        { search: grade, limit: 10, ...(group ? { processGroup: group } : {}) } as never,
        userId,
        token,
      );
      return items.find(exact) ?? items.find((m) => m.matchIsBest) ?? null;
    };
    try {
      return (processGroup ? await search(processGroup) : null) ?? (await search(null));
    } catch {
      return null;
    }
  }
}

function processGroupOf(
  item: BOMItemResponseDto,
  summary: CostSummaryResponseDto,
): string | null {
  const chosen = (item.scenarioOverrides as Record<string, unknown> | null | undefined)?.[
    'processGroup'
  ];
  if (typeof chosen === 'string' && chosen.trim()) return chosen.trim();
  return summary.family ? (CAD_FAMILY_TO_PROCESS_GROUP[summary.family] ?? null) : null;
}

function liveWeights(summary: CostSummaryResponseDto): {
  liveGross: number | null;
  liveNet: number | null;
} {
  return {
    liveGross: (summary.grossWeightKg ?? 0) > 0 ? summary.grossWeightKg : null,
    liveNet:
      (summary.blankSpec?.netWeightKg ?? 0) > 0 ? summary.blankSpec!.netWeightKg : null,
  };
}

function usageInput(
  item: BOMItemResponseDto,
  summary: CostSummaryResponseDto,
  densityKgM3: number | null,
): DeriveMaterialUsageInput {
  const { liveGross, liveNet } = liveWeights(summary);
  const featureGraph = item.featureGraph as
    | { classification?: { family?: string }; summary?: { sheetThicknessMm?: number } }
    | null
    | undefined;
  const family = summary.family ?? featureGraph?.classification?.family;
  return {
    blankSpec: summary.blankSpec,
    isSheetMetal:
      featureGraph?.classification?.family === 'sheet_metal' ||
      Number(featureGraph?.summary?.sheetThicknessMm ?? 0) > 0,
    engineGrossKg: liveGross,
    engineNetKg: liveNet,
    itemVolumeMm3: item.volume,
    densityKgM3,
    cadWeightKg: typeof item.weight === 'number' && item.weight > 0 ? item.weight : null,
    castingMetal: summary.castingMetal ?? null,
    moldingGrossKg: family === 'plastic_molded' ? liveGross : null,
  };
}
