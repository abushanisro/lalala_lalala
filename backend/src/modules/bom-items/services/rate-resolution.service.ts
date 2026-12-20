import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../../../common/database/database.service';
import { CalculatorCatalogService } from './calculator-catalog.service';
import type { MHRRateInput } from '../costing/shared/core/cost-engine';
import {
  LOCATION_INFO,
  classifyInspectionResource,
  DEFAULT_COSTING_LOCATION,
} from '../costing/shared/core/default-rates.constants';
import type { MachineClass } from '../costing/shared/core/default-rates.constants';
import {
  MACHINE_RATE_COLUMNS,
  machineRateUsd,
} from '../costing/shared/capability/machine-selection/machine-rate-usd';
import { mhrRateFromCandidate } from '../costing/shared/capability/machine-selection/rate-from-candidate';
import {
  fetchMachinePool,
  selectMachine,
} from '../costing/shared/capability/machine-selection/selector';
import { selectionPolicyOf } from '../costing/shared/capability/machine-selection/selection-policy';
import { MachiningLookupService } from '../costing/machining/lookup/machining-lookup.service';
import { SheetMetalLookupService } from '../costing/sheet-metal/lookup/sheet-metal-lookup.service';
import type { MachineRequirement } from '../costing/shared/capability/machine-selection/physics';
import type { RateSnapshot } from '../../../common/exchange-rate/exchange-rate.service';
import { cachedRead } from '../costing/shared/core/request-cache';
import {
  currentCostRegion,
  regionRateOverlay,
  rowAtRegionRates,
} from '../costing/shared/region/cost-region';

export const MHR_RATE_MACHINE_CLASSES: readonly MachineClass[] = [
  'fiber_laser',
  'co2_laser',
  'laser_3d',
  'press_brake',
  'deburring',
  'tapping',
  'cmm',
  'turret_punch',
  'waterjet',
  'router_2axis',
  'oxyfuel_cut',
  'shear',
  'cut_to_length',
  'laser_punch',
  'plasma_cut',
  'plasma_punch',
  'standard_press',
  'tandem_press',
  'progressive_die_press',
  'roll_bending_2',
  'roll_bending_3',
  'roll_bending_4',
  '3_axis_mill',
  '4_axis_mill',
  '5_axis_mill',
  '2_axis_lathe',
  '3_axis_lathe',
  '2_axis_bar_feed_lathe_with_sub_spindle',
  '3_axis_bar_feed_lathe_with_sub_spindle',
  'injection_molding',
  'compression_molding',
  'structural_foam_molding',
  'reaction_injection_molding',
  'assembly_molding_insert_injection_molding',
  'drill_press',
  'pem_press',
  'hole_forming',
  'gun_drill',
  'deep_bore_machine',
  'manual_deburr',
  'manual_bench_cell',
  'cylindrical_grinder',
  'jig_bore',
  'jig_grind',
  'internal_grinder',
  'broach',
  'machining_millturn',
  'wire_edm',
  'hob_machine',
  'simultaneous_turning',
  'machining_inspection',
  'special_inspection',
];

export interface ProcessIdentity {
  processGroup: string;
  processRoute: string;
  operation: string;
  lhrProcessGroup: string | null;
  canonicalProcessId: string | null;
}

@Injectable()
export class RateResolutionService {
  private readonly logger = new Logger(RateResolutionService.name);

  constructor(
    private readonly databaseService: DatabaseService,
    private readonly calculatorCatalogService: CalculatorCatalogService,
    private readonly machiningLookupService: MachiningLookupService,
    private readonly sheetMetalLookupService: SheetMetalLookupService,
  ) {}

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
  ): Promise<{
    laser: MHRRateInput;
    fiberLaser: MHRRateInput;
    co2Laser: MHRRateInput;
    laser3d: MHRRateInput;
    pressBrake: MHRRateInput;
    deburring: MHRRateInput;
    tapping: MHRRateInput;
    inspection: MHRRateInput;
    drillPress: MHRRateInput;
    pemPress: MHRRateInput;
    holeForming: MHRRateInput;
    gunDrill: MHRRateInput;
    deepBoreMachine: MHRRateInput;
    manualDeburr: MHRRateInput;
    manualBenchCell: MHRRateInput;
    cylindricalGrinder: MHRRateInput;
    jigBore: MHRRateInput;
    jigGrind: MHRRateInput;
    internalGrinder: MHRRateInput;
    surfaceGrinder: MHRRateInput;
    shaver: MHRRateInput;
    broach: MHRRateInput;
    wireEdm: MHRRateInput;
    hobMachine: MHRRateInput;
    machiningInspection: MHRRateInput;
    specialInspection: MHRRateInput;
    turret: MHRRateInput;
    waterjet: MHRRateInput;
    router: MHRRateInput;
    oxyfuelCut: MHRRateInput;
    shear: MHRRateInput;
    cutToLength: MHRRateInput;
    laserPunch: MHRRateInput;
    plasmaCut: MHRRateInput;
    plasmaPunch: MHRRateInput;
    standardPress: MHRRateInput;
    tandemPress: MHRRateInput;
    progressiveDiePress: MHRRateInput;
    rollBending2: MHRRateInput;
    rollBending3: MHRRateInput;
    rollBending4: MHRRateInput;
    mill3ax: MHRRateInput;
    mill4ax: MHRRateInput;
    mill5ax: MHRRateInput;
    lathe2ax: MHRRateInput;
    lathe3ax: MHRRateInput;
    latheBarFeed2ax: MHRRateInput;
    latheBarFeed3ax: MHRRateInput;
    simultaneousTurning: MHRRateInput;
    machiningMillturn: MHRRateInput;
    injectionMolding: MHRRateInput;
    compressionMolding: MHRRateInput;
    structuralFoamMolding: MHRRateInput;
    reactionInjectionMolding: MHRRateInput;
    insertInjectionMolding: MHRRateInput;
    directLaborRate: number | null;
    qaInspectorRate: number | null;
  }> {
    const pool = await fetchMachinePool(
      this.databaseService.getClient(accessToken),
      location,
    );
    const policyOf = selectionPolicyOf(
      await this.machiningLookupService.getMachineSelectionVariables(),
      await this.sheetMetalLookupService.getMachineSelectionVariables(),
    );
    const requirements = physics?.requirements ?? {};
    const overrides = physics?.overrides ?? new Map<string, string>();
    const localCurrencyCode = (LOCATION_INFO[location] ?? LOCATION_INFO['Other']).code;
    const usdToLocal = fxRates.convertStrict('USD', localCurrencyCode);

    const get = (cls: MachineClass): MHRRateInput => {
      const selection = selectMachine({
        pool,
        location,
        machineClass: cls,
        requirement: requirements[cls] ?? { kind: 'generic' },
        overrideMachineId: overrides.get(cls) ?? null,
        policyOf,
      });
      return mhrRateFromCandidate(
        selection.balanced.candidate,
        cls,
        usdToLocal,
        selection,
      );
    };

    const fiberLaser = get('fiber_laser');
    const co2Laser = get('co2_laser');
    const laser =
      co2Laser.source === 'mhr_database' && fiberLaser.source !== 'mhr_database'
        ? co2Laser
        : fiberLaser;
    const inspection = get('cmm');
    const machiningInspection = get('machining_inspection');

    return {
      laser,
      fiberLaser,
      co2Laser,
      laser3d: get('laser_3d'),
      pressBrake: get('press_brake'),
      deburring: get('deburring'),
      tapping: get('tapping'),
      inspection,
      drillPress: get('drill_press'),
      pemPress: get('pem_press'),
      holeForming: get('hole_forming'),
      gunDrill: get('gun_drill'),
      deepBoreMachine: get('deep_bore_machine'),
      manualDeburr: get('manual_deburr'),
      manualBenchCell: get('manual_bench_cell'),
      cylindricalGrinder: get('cylindrical_grinder'),
      jigBore: get('jig_bore'),
      jigGrind: get('jig_grind'),
      internalGrinder: get('internal_grinder'),
      surfaceGrinder: get('reciprocating_surface_grinder'),
      shaver: get('shaver'),
      broach: get('broach'),
      wireEdm: get('wire_edm'),
      hobMachine: get('hob_machine'),
      machiningInspection,
      specialInspection: get('special_inspection'),
      turret: get('turret_punch'),
      waterjet: get('waterjet'),
      router: get('router_2axis'),
      oxyfuelCut: get('oxyfuel_cut'),
      shear: get('shear'),
      cutToLength: get('cut_to_length'),
      laserPunch: get('laser_punch'),
      plasmaCut: get('plasma_cut'),
      plasmaPunch: get('plasma_punch'),
      standardPress: get('standard_press'),
      tandemPress: get('tandem_press'),
      progressiveDiePress: get('progressive_die_press'),
      rollBending2: get('roll_bending_2'),
      rollBending3: get('roll_bending_3'),
      rollBending4: get('roll_bending_4'),
      mill3ax: get('3_axis_mill'),
      mill4ax: get('4_axis_mill'),
      mill5ax: get('5_axis_mill'),
      lathe2ax: get('2_axis_lathe'),
      lathe3ax: get('3_axis_lathe'),
      latheBarFeed2ax: get('2_axis_bar_feed_lathe_with_sub_spindle'),
      latheBarFeed3ax: get('3_axis_bar_feed_lathe_with_sub_spindle'),
      simultaneousTurning: get('simultaneous_turning'),
      machiningMillturn: get('machining_millturn'),
      injectionMolding: get('injection_molding'),
      compressionMolding: get('compression_molding'),
      structuralFoamMolding: get('structural_foam_molding'),
      reactionInjectionMolding: get('reaction_injection_molding'),
      insertInjectionMolding: get('assembly_molding_insert_injection_molding'),
      directLaborRate: null,
      qaInspectorRate: machiningInspection.labourRate ?? null,
    };
  }

  async resolveProcessIdentities(
    accessToken: string,
    machineClasses?: string[],
    family?: string,
  ): Promise<Record<string, ProcessIdentity>> {
    const classes = machineClasses ? [...new Set(machineClasses.filter(Boolean))] : null;
    if (classes && classes.length === 0) return {};

    try {
      const catalog =
        await this.calculatorCatalogService.loadCalculatorCatalog(accessToken);
      if (catalog.mappingsError) {
        this.logger.warn(
          `resolveProcessIdentities: ${catalog.mappingsError.message}`,
          'BOMItemsService',
        );
        return {};
      }
      const classFilter = classes ? new Set(classes) : null;
      const data = catalog.mappings.filter(
        (row: any) =>
          row.machine_class != null &&
          (!classFilter || classFilter.has(row.machine_class)),
      );

      const toIdentity = (row: any): ProcessIdentity => ({
        processGroup: row.process_group,
        processRoute: row.process_route,
        operation: row.operation,
        lhrProcessGroup: row.lhr_process_group ?? null,
        canonicalProcessId: row.canonical_process_id ?? null,
      });

      const targetClasses = classes ?? [
        ...new Set((data as any[]).map((r) => r.machine_class as string)),
      ];
      const result: Record<string, ProcessIdentity> = {};
      for (const cls of targetClasses) {
        const rows = (data as any[]).filter((r) => r.machine_class === cls);
        if (rows.length === 0) continue;
        const familyMatch = family
          ? rows.find(
              (r) =>
                Array.isArray(r.applicable_families) &&
                r.applicable_families.includes(family),
            )
          : undefined;
        result[cls] = toIdentity(familyMatch ?? rows[0]);
      }
      return result;
    } catch (err: any) {
      this.logger.warn(
        `resolveProcessIdentities failed: ${err.message}`,
        'BOMItemsService',
      );
      return {};
    }
  }

  async fetchMachineOverrides(
    bomItemId: string,
    accessToken: string,
    location: string,
  ): Promise<Map<string, string>> {
    const overrides = new Map<string, string>();
    const client = this.databaseService.getClient(accessToken);
    try {
      let { data, error } = await client
        .from('bom_item_machine_overrides')
        .select('process_key, mhr_record_id')
        .eq('bom_item_id', bomItemId)
        .eq('location', location);
      if (error && /column|schema cache/i.test(error.message)) {
        if (location !== DEFAULT_COSTING_LOCATION) return overrides;
        ({ data, error } = await client
          .from('bom_item_machine_overrides')
          .select('process_key, mhr_record_id')
          .eq('bom_item_id', bomItemId));
      }
      if (error) return overrides;
      for (const row of data ?? []) {
        if (row.process_key && row.mhr_record_id)
          overrides.set(row.process_key, row.mhr_record_id);
      }
    } catch {
      // Table missing (migration 326 pending) — no overrides
    }
    return overrides;
  }

  async fetchCostOverrides(
    bomItemId: string,
    accessToken: string,
    location: string,
  ): Promise<Map<string, number>> {
    const overrides = new Map<string, number>();
    try {
      const { data, error } = await this.databaseService
        .getClient(accessToken)
        .from('bom_item_cost_overrides')
        .select('field_key, value')
        .eq('bom_item_id', bomItemId)
        .eq('location', location);
      if (error) return overrides;
      for (const row of data ?? []) {
        const v = Number(row.value);
        if (row.field_key && Number.isFinite(v)) overrides.set(row.field_key, v);
      }
    } catch {
      // Table missing (migration 330 pending) — no overrides
    }
    return overrides;
  }

  async resolveCmmSpecificRate(
    accessToken: string,
    location: string,
    rates: RateSnapshot,
    warnings: string[],
  ): Promise<MHRRateInput> {
    const client = this.databaseService.getClient(accessToken);
    const usdToLocal = rates.convertStrict(
      'USD',
      (LOCATION_INFO[location] ?? LOCATION_INFO['Other']).code,
    );

    try {
      const realRows = await cachedRead(
        `mhr:cmm:${location}:${currentCostRegion(location)?.region ?? ''}`,
        async () => {
          const { data } = await client
            .from('mhr_records')
            .select(
              `id, machine_name, machine_class, ${MACHINE_RATE_COLUMNS}, commodity_code, setup_time_hr`,
            )
            .eq('machine_class', 'cmm')
            .eq('location', location);
          const overlay = await regionRateOverlay(client, location);
          return data
            ? (data as Record<string, unknown>[]).map((row) =>
                rowAtRegionRates(row, overlay),
              )
            : data;
        },
      );
      const realCmm = (realRows ?? [])
        .filter(
          (r: any) =>
            classifyInspectionResource(r.machine_class, r.machine_name) === 'CMM',
        )
        .map((r: any) => ({
          id: r.id as string,
          machineName: r.machine_name as string,
          rate: machineRateUsd(r, 'manual_when_flagged') * usdToLocal,
          commodityCode: r.commodity_code ?? null,
          setupTimeHr: r.setup_time_hr != null ? Number(r.setup_time_hr) || null : null,
        }))
        .filter((r) => r.rate > 0)
        .sort((a, b) => a.rate - b.rate)[0];
      if (realCmm) {
        return {
          rate: realCmm.rate,
          source: 'mhr_database',
          machineClass: 'cmm',
          machineName: realCmm.machineName,
          commodityCode: realCmm.commodityCode,
          mhrRecordId: realCmm.id,
          setupTimeHr: realCmm.setupTimeHr,
        };
      }
    } catch (err: any) {
      this.logger.error(
        `resolveCmmSpecificRate: CMM machine read failed for ${location}: ${err?.message ?? err}`,
      );
    }

    warnings.push(
      `No CMM machine in HR Rates for ${location} — the CMM-tier inspection check is not costed. ` +
        `Add the machine to memory/ and seed it to quote it.`,
    );
    return {
      rate: 0,
      source: 'no_db_rate',
      machineClass: 'cmm',
      machineName: null,
      commodityCode: null,
    };
  }

  async resolveGenericInspectionRate(
    accessToken: string,
    location: string,
    rates: RateSnapshot,
    warnings: string[],
  ): Promise<MHRRateInput> {
    const client = this.databaseService.getClient(accessToken);
    const usdToLocal = rates.convertStrict(
      'USD',
      (LOCATION_INFO[location] ?? LOCATION_INFO['Other']).code,
    );
    const gap: MHRRateInput = {
      rate: 0,
      source: 'no_db_rate',
      machineClass: 'cmm',
      machineName: null,
      commodityCode: null,
    };

    try {
      const realRows = await cachedRead(
        `mhr:cmm:${location}:${currentCostRegion(location)?.region ?? ''}`,
        async () => {
          const { data } = await client
            .from('mhr_records')
            .select(
              `id, machine_name, machine_class, ${MACHINE_RATE_COLUMNS}, commodity_code, setup_time_hr`,
            )
            .eq('machine_class', 'cmm')
            .eq('location', location);
          const overlay = await regionRateOverlay(client, location);
          return data
            ? (data as Record<string, unknown>[]).map((row) =>
                rowAtRegionRates(row, overlay),
              )
            : data;
        },
      );
      const realBench = (realRows ?? [])
        .filter(
          (r: any) =>
            classifyInspectionResource(r.machine_class, r.machine_name) !== 'CMM',
        )
        .map((r: any) => ({
          id: r.id as string,
          machineName: r.machine_name as string,
          rate: machineRateUsd(r, 'manual_when_flagged') * usdToLocal,
          commodityCode: r.commodity_code ?? null,
        }))
        .filter((r) => r.rate > 0)
        .sort((a, b) => a.rate - b.rate)[0];
      if (realBench) {
        return {
          rate: realBench.rate,
          source: 'mhr_database',
          machineClass: 'cmm',
          machineName: realBench.machineName,
          commodityCode: realBench.commodityCode,
          mhrRecordId: realBench.id,
        };
      }
      const benchRows = await cachedRead(
        `mhr:machining_inspection:${location}:${currentCostRegion(location)?.region ?? ''}`,
        async () => {
          const { data } = await client
            .from('mhr_records')
            .select(
              `id, machine_name, machine_class, ${MACHINE_RATE_COLUMNS}, commodity_code, setup_time_hr`,
            )
            .eq('machine_class', 'machining_inspection')
            .eq('location', location);
          const overlay = await regionRateOverlay(client, location);
          return data
            ? (data as Record<string, unknown>[]).map((row) =>
                rowAtRegionRates(row, overlay),
              )
            : data;
        },
      );
      const inspectionDefault = (benchRows ?? [])
        .map((r: any) => ({
          id: r.id as string,
          machineName: r.machine_name as string,
          rate: machineRateUsd(r, 'manual_when_flagged') * usdToLocal,
          commodityCode: r.commodity_code ?? null,
          setupTimeHr: r.setup_time_hr != null ? Number(r.setup_time_hr) || null : null,
        }))
        .filter((r) => r.rate > 0)
        .sort((x, y) => x.rate - y.rate)[0];
      if (inspectionDefault) {
        return {
          rate: inspectionDefault.rate,
          source: 'mhr_database',
          machineClass: 'machining_inspection',
          machineName: inspectionDefault.machineName,
          commodityCode: inspectionDefault.commodityCode,
          mhrRecordId: inspectionDefault.id,
          setupTimeHr: inspectionDefault.setupTimeHr,
        };
      }
    } catch (err: any) {
      this.logger.error(
        `resolveGenericInspectionRate: inspection machine read failed for ${location}: ${err?.message ?? err}`,
      );
    }

    warnings.push(
      `No inspection-bench machine in HR Rates for ${location} — visual/caliper/height_gauge inspection ` +
        `carries no machine cost. Add the machine to memory/ and seed it to cost it.`,
    );
    return gap;
  }
}
