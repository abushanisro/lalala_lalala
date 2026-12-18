import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../common/database/database.service';
import type { LookupResolution } from '../dto/cost-breakdown.dto';
import type { MHRRateInput } from '../costing/shared/core/cost-engine';
import { roundUpToStandardTonnageClass } from '../costing/sheet-metal/lookup/sheet-metal-lookup.service';

import type { MachineClass } from '../costing/shared/core/default-rates.constants';
import type { ProcessLineCost } from '../dto/cost-breakdown.dto';
import type { MachineRequirement } from '../costing/shared/capability/machine-selection/physics';
import { RateSnapshot } from '../../../common/exchange-rate/exchange-rate.service';
import { RateResolutionService } from './rate-resolution.service';
import { cachedRead } from '../costing/shared/core/request-cache';

@Injectable()
export class MachineRateService {
  constructor(
    private readonly databaseService: DatabaseService,
    private readonly rateResolutionService: RateResolutionService,
  ) {}

  resolveStrokeLookupTonnage(
    requiredTonnageEstimate: number,
    mhrRate?: MHRRateInput,
  ): number {
    const candidate = mhrRate?.selection?.balanced?.candidate as any;
    const selectedTonnage = candidate?.capability?.maxTonnage;
    const isRealCapability = candidate?.capabilitySource !== 'default_class';
    if (
      isRealCapability &&
      typeof selectedTonnage === 'number' &&
      Number.isFinite(selectedTonnage) &&
      selectedTonnage > 0
    ) {
      return selectedTonnage;
    }
    return roundUpToStandardTonnageClass(requiredTonnageEstimate);
  }

  describeStrokeTimeProvenance(
    thicknessMm: number,
    complexity: string,
    resolution: LookupResolution,
    roundedFromTonnage?: number | null,
  ): string {
    const queriedTonnage = resolution.queryParams.find(
      (p) => p.column === 'tonnage',
    )?.value;
    const tonnageNote = roundedFromTonnage
      ? `tonnage ${queriedTonnage}T (rounded from the real ${roundedFromTonnage}T value used for this lookup to the nearest standard press-brake class)`
      : `tonnage ${queriedTonnage}T`;
    const base = `sm_lookup_manual_stroke — thickness ${thicknessMm}mm, ${tonnageNote}, ${complexity} complexity`;
    if (resolution.policy === 'INTERPOLATE' && resolution.matchedRow) {
      const extrapolatedFrom =
        resolution.matchedRow.columns['extrapolated_from_thickness_mm'];
      if (extrapolatedFrom) {
        return (
          `${base} — ${thicknessMm}mm is outside the real seeded thickness range at this tonnage; ` +
          `extrapolated from the two nearest real ${extrapolatedFrom}mm rows on file, not a verified or bracketed-interpolated value`
        );
      }
      const between = resolution.matchedRow.columns['interpolated_between_thickness_mm'];
      return `${base} — no exact row at ${thicknessMm}mm; interpolated between real ${between}mm rows on file at this tonnage`;
    }
    return base;
  }

  async resolveMHRRates(
    accessToken: string,
    location: string,
    physics:
      | {
          requirements: Partial<Record<MachineClass, MachineRequirement>>;
          overrides: Map<string, string>;
        }
      | undefined,
    fxRates: RateSnapshot,
  ) {
    const rates = await this.rateResolutionService.resolveMHRRates(
      accessToken,
      location,
      physics,
      fxRates,
    );
    return {
      ...rates,
      machiningInspection: await this.withReferenceSetup(
        rates.machiningInspection,
        accessToken,
      ),
    };
  }

  async resolveCmmSpecificRate(
    accessToken: string,
    location: string,
    rates: RateSnapshot,
    warnings: string[],
  ) {
    return this.rateResolutionService.resolveCmmSpecificRate(
      accessToken,
      location,
      rates,
      warnings,
    );
  }

  async resolveGenericInspectionRate(
    accessToken: string,
    location: string,
    rates: RateSnapshot,
    warnings: string[],
  ) {
    return this.rateResolutionService.resolveGenericInspectionRate(
      accessToken,
      location,
      rates,
      warnings,
    );
  }

  async resolveProcessIdentities(
    accessToken: string,
    machineClasses?: string[],
    family?: string,
  ) {
    return this.rateResolutionService.resolveProcessIdentities(
      accessToken,
      machineClasses,
      family,
    );
  }

  async machiningReferenceSetupHr(
    machine: MHRRateInput,
    accessToken: string,
  ): Promise<number | null> {
    const id =
      (machine.selection?.balanced?.candidate as { machineId?: string } | undefined)
        ?.machineId ??
      machine.mhrRecordId ??
      null;
    if (!id) return null;
    const { data: row } = await cachedRead(
      `mhr:benchmark-key:${id}`,
      async () =>
        await this.databaseService
          .getUserClient(accessToken)
          .from('mhr_records')
          .select('benchmark_source_key')
          .eq('id', id)
          .maybeSingle(),
    );
    const key = (row as { benchmark_source_key?: string | null } | null)
      ?.benchmark_source_key;
    if (!key) return null;
    const { data } = await cachedRead(
      `machining-reference-machine:${key}`,
      async () =>
        await this.databaseService
          .getPrivilegedClient('reference-data: machining_reference_data, public-read')
          .from('machining_reference_data')
          .select('raw')
          .eq('category', 'machine')
          .eq('key', key)
          .limit(1),
    );
    const time = (
      data?.[0] as
        | { raw?: { time?: { setupTimeHr?: unknown; setup_time_hr?: unknown } } }
        | undefined
    )?.raw?.time;
    const v = time?.setupTimeHr ?? time?.setup_time_hr;
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  }

  private async withReferenceSetup(
    rate: MHRRateInput,
    accessToken: string,
  ): Promise<MHRRateInput> {
    return {
      ...rate,
      referenceSetupTimeHr: await this.machiningReferenceSetupHr(rate, accessToken),
    };
  }

  inheritCncTappingRate(tapping: MHRRateInput, primary: MHRRateInput): MHRRateInput {
    if (tapping.source === 'mhr_database') return tapping;
    return {
      rate: primary.rate,
      source: primary.source,
      machineClass: tapping.machineClass,
      hostMachineClass: primary.machineClass,
      machineName: primary.machineName,
      commodityCode: primary.commodityCode,
      labourRate: primary.labourRate ?? null,
      labourRateSource: primary.labourRateSource ?? 'no_lhr_rate',
      operators: primary.operators ?? null,
    };
  }

  appendRateWarnings(
    result: { processLines: ProcessLineCost[]; warnings: string[] },
    location: string,
  ): void {
    const noMachine = new Set<string>();
    for (const line of result.processLines) {
      if (line.rateSource === 'no_db_rate' && !line.physicsGap)
        noMachine.add(line.machineClass.replace(/_/g, ' '));
    }
    if (noMachine.size > 0) {
      result.warnings.push(
        `No suitable machine in HR Rates for ${location} for: ${[...noMachine].join(', ')} — these operations carry no machine cost. ` +
          `Either no machine of that class is on file (add it to memory/ and seed it), or none passes the capability check for this part ` +
          `(see the machine selection reasons).`,
      );
    }
  }
}
