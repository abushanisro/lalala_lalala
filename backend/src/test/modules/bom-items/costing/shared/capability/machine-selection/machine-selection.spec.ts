import {
  classifyLaserMaterial,
  laserRequirement,
  latheRequirement,
  pressBrakeRequirement,
  punchingRequirement,
  vmcRequirement,
  waterjetRequirement,
  shearRequirement,
  plasmaCutRequirement,
  laserPunchRequirement,
  pressFormingRequirement,
  rollBendingRequirement,
} from '../../../../../../../modules/bom-items/costing/shared/capability/machine-selection/physics';
import { classifyMachineRecord, fitScore, isCapable, selectMachine } from '../../../../../../../modules/bom-items/costing/shared/capability/machine-selection/selector';
import { NO_SELECTION_POLICY, biasFloor, selectionPolicyOf } from '../../../../../../../modules/bom-items/costing/shared/capability/machine-selection/selection-policy';
import type { MachineCandidate } from '../../../../../../../modules/bom-items/dto/machine-selection.dto';
import { EMPTY_CAPABILITY, lookupSeedCapability } from '../../../../../../../modules/bom-items/costing/shared/capability/machine-selection/seed-registry';
import type { MachineCapability } from '../../../../../../../modules/bom-items/costing/shared/capability/machine-selection/seed-registry';
import { BomItemCostingService } from '../../../../../../../modules/bom-items/bom-item-costing.service';

// buildPartRequirements also reads reference data for the laser power
// (Phase 2) and deburr time rates (Phase 4). These tests are about the other
// requirement kinds, so those lookups report "nothing on file".
function withNoLaserPowerData(svc: BomItemCostingService): BomItemCostingService {
  (svc as any).smLookup = { getMinLaserPowerRequirement: async () => null, getDeslagSecPerMmByMachine: async () => ({}) };
  (svc as any).machiningLookup = {
    getDeburrParams: async () => ({ linearSpeedMmPerSec: 0, dataFound: false }),
    getDeburrPassesPerEdge: async () => null,
  };
  return svc;
}

function candidate(overrides: {
  machineId?: string;
  machineName?: string;
  machineClass: MachineCandidate['machineClass'];
  hourlyRate: number;
  utilizationPct?: number;
  capability?: Partial<MachineCapability>;
  availabilityStatus?: MachineCandidate['availabilityStatus'];
  scheduledLoadPct?: number | null;
  processGroup?: string | null;
  preferred?: boolean | null;
  virtual?: boolean | null;
  own?: boolean;
  spindlePowerKw?: number | null;
  maxSpindleRpm?: number | null;
}): MachineCandidate {
  return {
    machineId: overrides.machineId ?? 'id-' + Math.random().toString(36).slice(2),
    machineName: overrides.machineName ?? 'Test Machine',
    commodityCode: null,
    processGroup: overrides.processGroup ?? null,
    machineClass: overrides.machineClass,
    hourlyRate: overrides.hourlyRate,
    utilizationPct: overrides.utilizationPct ?? 75,
    utilizationKnown: overrides.utilizationPct != null,
    scheduledLoadPct: overrides.scheduledLoadPct ?? null,
    availabilityStatus: overrides.availabilityStatus ?? 'available',
    nextAvailableAt: null,
    maintenanceWindowStart: null,
    maintenanceWindowEnd: null,
    capability: { ...EMPTY_CAPABILITY, ...(overrides.capability ?? {}) },
    capabilitySource: 'imported',
    capabilityVersion: 1,
    operators: null,
    laborRateUsdHr: null,
    pressCycleTimeS: null,
    handlingConstS: null,
    handlingMassCoeffSPerKg: null,
    cutToLengthCycleConstS: null,
    cutToLengthCycleMassCoeffSPerKg: null,
    cutToLengthCutSpeedS: null,
    numberSpindles: null,
    drumIndexTimeS: null,
    transferTimeS: null,
    stockFeedTimeS: null,
    speedSynchronizationTimeS: null,
    maxSpindleRpm: overrides.maxSpindleRpm ?? null,
    liveToolingMaxRpm: null, rapidTraverseMmPerMin: null, wornToolChangeSec: null,
    setupTimeHr: null,
    machinePowerKw: null,
  directOverheadRate: null,
  indirectOverheadRate: null,
    preferred: overrides.preferred ?? null,
    virtual: overrides.virtual ?? null,
    own: overrides.own ?? false,
    spindlePowerKw: overrides.spindlePowerKw ?? null,
  };
}

describe('physics', () => {
  it('classifies material grades into laser families', () => {
    expect(classifyLaserMaterial('SS304')).toBe('SS');
    expect(classifyLaserMaterial('AL6061-T6')).toBe('AL');
    expect(classifyLaserMaterial('CRCA')).toBe('MS');
    expect(classifyLaserMaterial('IS2062 Gr B')).toBe('MS');
    expect(classifyLaserMaterial('C110 Copper')).toBe('CU');
    expect(classifyLaserMaterial(null)).toBe('OTHER');
  });

  it('reads an alloy written by its elements by its base metal, the first one named', () => {
    // Ti-6Al-4V is titanium with 6 % aluminium. It was read as aluminium, so a titanium part was gated and cut on aluminium's limits.
    expect(classifyLaserMaterial('Ti-6Al-4V')).toBe('OTHER');
    expect(classifyLaserMaterial('Titanium, Ti-6Al-4V Grade 5')).toBe('OTHER');
    expect(classifyLaserMaterial('Ti-3Al-2.5V')).toBe('OTHER');
    expect(classifyLaserMaterial('Magnesium, Mg-Al-Zn AZ31B')).toBe('OTHER');
    // Aluminium named first is aluminium, whatever it is alloyed with.
    expect(classifyLaserMaterial('Al-Cu-Mg-Ni 2618')).toBe('AL');
    expect(classifyLaserMaterial('Aluminum, ANSI 6061')).toBe('AL');
    expect(classifyLaserMaterial('AA7075 (Al-Zn-Mg-Cu)')).toBe('AL');
    // A bronze or a brass is a copper alloy, with aluminium in its name or not.
    expect(classifyLaserMaterial('Aluminium Bronze')).toBe('CU');
    expect(classifyLaserMaterial('Nickel Aluminium Bronze C95800')).toBe('CU');
    // A nickel word after a steel one changes nothing: there is no aluminium token to decide.
    expect(classifyLaserMaterial('Mild Steel, nickel plated')).toBe('MS');
  });

  it('classifies the JIS carbon-steel sheet family as MS, coated or not', () => {
    // SECC is the most common grade in this deployment and used to classify as
    // OTHER, while CRCA and SPCC -- the same material class -- classified as MS.
    // The zinc coating does not change the base steel: G3313 SECC/SECD/SECE are
    // the electro-galvanized G3141 SPCC/SPCD/SPCE grades, and G3302 SGCC/SGCD
    // the hot-dip ones. The live raw_materials row for SECC carries
    // uts_mpa 270 / shearing_strength 216, which are mild-steel values.
    for (const grade of ['SPCC', 'SPCD', 'SPCE', 'SECC', 'SECD', 'SECE', 'SGCC', 'SGCD']) {
      expect(classifyLaserMaterial(grade)).toBe('MS');
    }
    // European/Indian mild-steel designations that were also falling through.
    expect(classifyLaserMaterial('DC01')).toBe('MS');
    expect(classifyLaserMaterial('E250')).toBe('MS');
    expect(classifyLaserMaterial('E350 - High Strength Plate')).toBe('MS');
  });

  it('does not swallow non-ferrous or stainless grades into MS', () => {
    // Guards the widened MS branch against over-matching -- the failure mode
    // that would silently quote a stainless or aluminium part on mild-steel
    // capability limits.
    expect(classifyLaserMaterial('SS304')).toBe('SS');
    expect(classifyLaserMaterial('SS316L')).toBe('SS');
    expect(classifyLaserMaterial('AA6061-T6')).toBe('AL');
    expect(classifyLaserMaterial('AL6101')).toBe('AL');
    expect(classifyLaserMaterial('Generic CuZn39Pb3')).toBe('CU');
    // Plastics must not become steel just because nothing else matched.
    expect(classifyLaserMaterial('Generic Polyamide 11')).toBe('OTHER');
    expect(classifyLaserMaterial('Acetal / Delrin - Natural')).toBe('OTHER');
  });

  // pressBrakeRequirement takes a plain resolved utsMpa (no grade string, no
  // lookup table) — physics.ts does no material classification of its own;
  // the real per-part UTS is resolved once from raw_materials by
  // BOMItemsService.resolveMaterialForFamily and passed in as a number. These
  // values are the same real per-grade UTS default-rates.ts's MATERIAL_UTS_MPA
  // table uses as ITS OWN documented last-resort fallback (E250=410, SS304=620,
  // AL6061=310 MPa) — chosen here to keep this test meaningful, not because
  // physics.ts knows about grades at all.
  // Bending calculator (calculators/009): theoretical = 3² × 1000 × 410 × 1.33
  // / (8 × 3) / 9810 = 20.84 t; recommended = × 1.25 = 26.05 t.
  it('requires the Bending calculator recommended force (3mm MS, 1m bend = 26.05t)', () => {
    const req = pressBrakeRequirement({ bendLengthMm: 1000, thicknessMm: 3, utsMpa: 410 });
    expect(req.tonnage).toBeCloseTo(26.05, 2);
  });

  it('scales tonnage with real per-grade UTS (SS304 > E250 > AL6061)', () => {
    const base = { bendLengthMm: 1000, thicknessMm: 3 };
    const ms = pressBrakeRequirement({ ...base, utsMpa: 410 }).tonnage;
    const ss = pressBrakeRequirement({ ...base, utsMpa: 620 }).tonnage;
    const al = pressBrakeRequirement({ ...base, utsMpa: 310 }).tonnage;
    expect(ss).toBeGreaterThan(ms);
    expect(al).toBeLessThan(ms);
  });

  it('returns zero tonnage for zero thickness instead of dividing by zero', () => {
    const req = pressBrakeRequirement({ bendLengthMm: 1000, thicknessMm: 0, utsMpa: 410 });
    expect(req.tonnage).toBe(0);
  });

  it('normalises VMC bbox so X ≥ Y (part can rotate on the table)', () => {
    const req = vmcRequirement({ bboxXMm: 100, bboxYMm: 300, bboxZMm: 50, finishedWeightKg: 2, materialMrrCm3PerMin: 60 });
    expect(req.xMm).toBe(300);
    expect(req.yMm).toBe(100);
  });
});

describe('seed-registry', () => {
  it('matches known machine models by name', () => {
    expect(lookupSeedCapability('Trumpf TruLaser 5030')?.maxThicknessMsMm).toBe(25);
    expect(lookupSeedCapability('Miyano BNC-20')?.maxDiameterMm).toBe(20);
    expect(lookupSeedCapability('Accurl HBP-40')?.maxTonnage).toBe(40);
    expect(lookupSeedCapability('Totally Unknown Machine')).toBeNull();
  });
});

describe('classifyMachineRecord', () => {
  // Reproduces production data: CNC gantry routers stored with machine_class
  // "Router 3axis" / "Router 5axis" — the axis-count text collides with the
  // '3AX'/'5AX' VMC keywords via plain substring match.
  it('never classifies a CNC router into a machining-center or lathe class', () => {
    const router5ax = {
      id: '1', machine_name: 'Virtual 5 Axis Router - Small', machine_class: 'Router 5axis',
      process_group: 'Sheet metal', commodity_code: 'Sheet metal',
      total_machine_hour_rate: 11.18, manual_mhr_value: 11.18, fully_burdened_local_per_hr: 11.18,
      capacity_utilization_rate: 85,
      operators: null,
      usd_lhr_total: null,
    };
    const router3ax = {
      id: '2', machine_name: 'Multicam 7000 Series CNC Router, Model 103', machine_class: 'Router 3axis',
      process_group: 'Sheet metal', commodity_code: 'Sheet metal',
      total_machine_hour_rate: 8.14, manual_mhr_value: 8.14, fully_burdened_local_per_hr: 8.14,
      capacity_utilization_rate: 85,
      operators: null,
      usd_lhr_total: null,
    };
    const thermwood = {
      id: '3', machine_name: "Thermwood Multipurpose 67, 5' x 5'", machine_class: 'Router 5axis',
      process_group: 'Sheet metal', commodity_code: 'Sheet metal',
      total_machine_hour_rate: 11.42, manual_mhr_value: 11.42, fully_burdened_local_per_hr: 11.42,
      capacity_utilization_rate: 85,
      operators: null,
      usd_lhr_total: null,
    };
    expect(classifyMachineRecord(router5ax)).toBeNull();
    expect(classifyMachineRecord(router3ax)).toBeNull();
    expect(classifyMachineRecord(thermwood)).toBeNull();
  });

  // FIXED (Machining Engine Re-Architecture): the 7 real granular categories
  // below are now real MachineClass members in their own right (see
  // MACHINE_REGISTRY, default-rates.constants.ts) — Tier 0's exact-match
  // path resolves each of them to ITSELF directly, no alias/coarsening
  // needed. MACHINING_CATEGORY_ALIAS (which used to coarsen these into
  // cnc_3ax_vmc/cnc_4ax_vmc/cnc_5ax_mc/cnc_lathe/cnc_lathe_live) has been
  // removed entirely, not just made dead code, since keeping it would have
  // silently thrown away the exact granularity this fix restores.
  it('classifies the 7 real Machining categories to themselves via Tier 0, and leaves the rest genuinely unclassified', () => {
    const real = (id: string, machineClass: string, machineName: string) => ({
      id, machine_name: machineName, machine_class: machineClass,
      process_group: 'Machining', commodity_code: null,
      total_machine_hour_rate: 40, manual_mhr_value: 40, fully_burdened_local_per_hr: 40,
      capacity_utilization_rate: 85, operators: null, usd_lhr_total: null,
    });
    expect(classifyMachineRecord(real('m1', '2_axis_lathe', 'Acra 2800 CET'))).toBe('2_axis_lathe');
    expect(classifyMachineRecord(real('m2', '3_axis_lathe', 'Boehringer VDF 400'))).toBe('3_axis_lathe');
    expect(classifyMachineRecord(real('m3', '2_axis_bar_feed_lathe_with_sub_spindle', 'Haas DS-30 with BAR3010SS Feeder'))).toBe('2_axis_bar_feed_lathe_with_sub_spindle');
    expect(classifyMachineRecord(real('m4', '3_axis_bar_feed_lathe_with_sub_spindle', 'Haas DS-30SSY with BAR3010SS Feeder'))).toBe('3_axis_bar_feed_lathe_with_sub_spindle');
    expect(classifyMachineRecord(real('m5', '3_axis_mill', 'Giddings & Lewis H60F'))).toBe('3_axis_mill');
    expect(classifyMachineRecord(real('m6', '4_axis_mill', 'Giddings & Lewis H60F w Rotary Table'))).toBe('4_axis_mill');
    expect(classifyMachineRecord(real('m7', '5_axis_mill', 'DMG MORI DMU 105 monoBLOCK'))).toBe('5_axis_mill');

    // Several more real Machining categories have since gained their own
    // dedicated cost engine and MACHINE_REGISTRY entry (gun_drill,
    // deep_bore_machine, manual_deburr, cylindrical_grinder, jig_bore,
    // jig_grind, internal_grinder, broach, machining_millturn —
    // 2026-09-17/2026-09-18) — they now correctly resolve to THEMSELVES via
    // Tier 0's exact-match path (a real class_key already equal to a real
    // MachineClass, no keyword aliasing needed), not via
    // MACHINING_CATEGORY_ALIAS. machining_millturn keeps its own real,
    // deliberately-renamed identity distinct from the pre-existing
    // cnc_mill_turn bucket (a different real machine population, see
    // migration 738's own comment) — Tier 0 exact match means the two
    // classes' shared 'MillTurn' keyword never actually needs to
    // disambiguate them.
    expect(classifyMachineRecord(real('m9', 'cylindrical_grinder', 'Flex Grind Schaudt M'))).toBe('cylindrical_grinder');
    expect(classifyMachineRecord(real('m8', 'broach', 'Pioneer VT1040'))).toBe('broach');
    expect(classifyMachineRecord(real('m10', 'machining_millturn', 'GILDEMEISTER GMX 400 LINEAR'))).toBe('machining_millturn');

    // The remaining real Machining categories still have no dedicated cost
    // engine to alias into yet — correctly stay unclassified (a disclosed
    // gap, not force-fit into an unrelated bucket).
    expect(classifyMachineRecord(real('m11', '3_axis_router', 'Multicam 7000 Series CNC Router, Model 103'))).toBeNull();
  });

  it('still classifies a real machining center correctly from a generic axis-count name (Tier 2 keyword fallback)', () => {
    const makino = {
      id: '4', machine_name: 'Makino V56i', machine_class: 'Milling_Center 3axis',
      process_group: 'Machining', commodity_code: 'Machining',
      total_machine_hour_rate: 45, manual_mhr_value: 45, fully_burdened_local_per_hr: 45,
      capacity_utilization_rate: 85,
      operators: null,
      usd_lhr_total: null,
    };
    const dmgMori5ax = {
      id: '5', machine_name: 'DMG MORI DMU 105 monoBLOCK', machine_class: 'Milling_Center 5axis',
      process_group: 'Machining', commodity_code: 'Machining',
      total_machine_hour_rate: 23.26, manual_mhr_value: 23.26, fully_burdened_local_per_hr: 23.26,
      capacity_utilization_rate: 85,
      operators: null,
      usd_lhr_total: null,
    };
    expect(classifyMachineRecord(makino)).toBe('3_axis_mill');
    expect(classifyMachineRecord(dmgMori5ax)).toBe('5_axis_mill');
  });

  it('never classifies a Press/Forming-family machine into press_brake (root-caused 2026-08-30 live bug: Aida UMX-600, a Progressive Die Press machine, was wrongly resolved for a Bend Brake/Shearning quote line)', () => {
    const progressiveDiePress = {
      id: '6', machine_name: 'Aida UMX-600', machine_class: 'Progressive Die Press',
      process_group: 'Sheet Metal', commodity_code: 'Sheet Metal',
      total_machine_hour_rate: 20.79, manual_mhr_value: 20.79, fully_burdened_local_per_hr: 20.79,
      capacity_utilization_rate: 85,
      operators: null,
      usd_lhr_total: null,
    };
    const standardPress = {
      id: '7', machine_name: 'Default Press', machine_class: 'Standard Press',
      process_group: 'Sheet Metal', commodity_code: 'Sheet Metal',
      total_machine_hour_rate: 15, manual_mhr_value: 15, fully_burdened_local_per_hr: 15,
      capacity_utilization_rate: 85,
      operators: null,
      usd_lhr_total: null,
    };
    const tandemPress = {
      id: '8', machine_name: 'Default Press', machine_class: 'Tandem Press',
      process_group: 'Sheet Metal', commodity_code: 'Sheet Metal',
      total_machine_hour_rate: 15, manual_mhr_value: 15, fully_burdened_local_per_hr: 15,
      capacity_utilization_rate: 85,
      operators: null,
      usd_lhr_total: null,
    };
    const turretPress = {
      id: '9', machine_name: 'Amada Vipros 255', machine_class: 'Turret Press',
      process_group: 'Sheet Metal', commodity_code: 'Sheet Metal',
      total_machine_hour_rate: 30, manual_mhr_value: 30, fully_burdened_local_per_hr: 30,
      capacity_utilization_rate: 85,
      operators: null,
      usd_lhr_total: null,
    };
    expect(classifyMachineRecord(progressiveDiePress)).not.toBe('press_brake');
    expect(classifyMachineRecord(standardPress)).not.toBe('press_brake');
    expect(classifyMachineRecord(tandemPress)).not.toBe('press_brake');
    expect(classifyMachineRecord(turretPress)).not.toBe('press_brake');
  });

  it('still classifies a real bend-brake machine correctly (e.g. machine_class "Bend Press Brake" from the real machine_library.json category name)', () => {
    const realBendBrake = {
      id: '10', machine_name: '11010 (Heller-hydraulic)', machine_class: 'Bend Press Brake',
      process_group: 'Sheet Metal', commodity_code: 'Sheet Metal',
      total_machine_hour_rate: 19.83, manual_mhr_value: 19.83, fully_burdened_local_per_hr: 19.83,
      capacity_utilization_rate: 85,
      operators: null,
      usd_lhr_total: null,
    };
    expect(classifyMachineRecord(realBendBrake)).toBe('press_brake');
  });
});

describe('isCapable', () => {
  it('rejects a press brake with insufficient tonnage', () => {
    const req = pressBrakeRequirement({ bendLengthMm: 2000, thicknessMm: 6, utsMpa: 410 });
    const small = candidate({ machineClass: 'press_brake', hourlyRate: 4, capability: { maxTonnage: 40, maxLengthMm: 2050, maxThicknessMm: 4 } });
    const big = candidate({ machineClass: 'press_brake', hourlyRate: 600, capability: { maxTonnage: 160, maxLengthMm: 3200, maxThicknessMm: 12 } });
    expect(isCapable(small, req)).toBe(false);
    expect(isCapable(big, req)).toBe(true);
  });

  // Real machine_library.csv press brakes: SPH-30C (Amada) 323.6 kN / 415 mm
  // bend length; 11010 (Heller-hydraulic) 1096 kN / 3048 mm.
  it('rejects a press brake whose bend length is shorter than the part bend', () => {
    const req = pressBrakeRequirement({ bendLengthMm: 600, thicknessMm: 1.6, utsMpa: 370 });
    const sph30c = candidate({ machineClass: 'press_brake', hourlyRate: 19.9, capability: { maxTonnage: 323.6 / 9.81, maxLengthMm: 415, maxThicknessMm: 5.8 } });
    const heller = candidate({ machineClass: 'press_brake', hourlyRate: 19.83, capability: { maxTonnage: 1096 / 9.81, maxLengthMm: 3048, maxThicknessMm: 14.5 } });
    expect(req.tonnage).toBeLessThan(323.6 / 9.81); // tonnage alone would pass
    expect(isCapable(sph30c, req)).toBe(false);
    expect(isCapable(heller, req)).toBe(true);
  });

  it('explains a press brake pick with the recommended force and the real bend length', () => {
    const heller = candidate({ machineId: 'heller', machineName: '11010 (Heller-hydraulic)', machineClass: 'press_brake', hourlyRate: 19.83, capability: { maxTonnage: 111.76, maxLengthMm: 3048, maxThicknessMm: 14.5 } });
    const result = selectMachine({
      pool: [heller], location: 'USA', machineClass: 'press_brake',
      requirement: pressBrakeRequirement({ bendLengthMm: 600, thicknessMm: 1.6, utsMpa: 270 }),
    });
    const why = result.balanced.reasons.join('; ');
    expect(why).toContain('recommended force = theoretical × 1.25');
    expect(why).toContain('≤ 111.8 t machine capacity');
    expect(why).toContain('Bend 600 mm ≤ 3048 mm bend length');
    expect(why).not.toContain('15% margin');
  });

  it('uses material-specific laser thickness columns', () => {
    const laser = candidate({
      machineClass: 'fiber_laser',
      hourlyRate: 1200,
      capability: { maxXMm: 3000, maxYMm: 1500, maxThicknessMsMm: 25, maxThicknessAlMm: 8 },
    });
    const alPart = laserRequirement({ thicknessMm: 20, materialGrade: 'AL6061', bedLengthMm: 400, bedWidthMm: 250 });
    const msPart = laserRequirement({ thicknessMm: 20, materialGrade: 'CRCA', bedLengthMm: 400, bedWidthMm: 250 });
    expect(isCapable(laser, alPart)).toBe(false); // 20mm AL > 8mm AL limit
    expect(isCapable(laser, msPart)).toBe(true);  // 20mm MS ≤ 25mm MS limit
  });

  it('filters a sliding-head lathe for parts above its diameter', () => {
    const bnc20 = candidate({ machineClass: '2_axis_lathe', hourlyRate: 300, capability: { maxDiameterMm: 20, maxLengthMm: 320 } });
    expect(isCapable(bnc20, latheRequirement({ maxDiameterMm: 50, maxLengthMm: 200 }))).toBe(false);
    expect(isCapable(bnc20, latheRequirement({ maxDiameterMm: 15, maxLengthMm: 200 }))).toBe(true);
  });

  it('rejects machines that are down or retired', () => {
    const down = candidate({ machineClass: 'fiber_laser', hourlyRate: 1000, availabilityStatus: 'down', capability: { maxThicknessMsMm: 25 } });
    const req = laserRequirement({ thicknessMm: 3, materialGrade: 'MS', bedLengthMm: 400, bedWidthMm: 250 });
    expect(isCapable(down, req)).toBe(false);
  });

  it('allows bed fit in either orientation', () => {
    const laser = candidate({ machineClass: 'fiber_laser', hourlyRate: 1200, capability: { maxXMm: 3000, maxYMm: 1500, maxThicknessMsMm: 25 } });
    // 1400×2900 fits rotated (2900×1.1 ≤ 3000 fails… use smaller): 1200×2500 fits as 2500×1200
    const req = laserRequirement({ thicknessMm: 3, materialGrade: 'MS', bedLengthMm: 1200, bedWidthMm: 2500 });
    expect(isCapable(laser, req)).toBe(true);
  });
});

// A plant is planned on the machines it has. Where one of the organization's own machines can make the part, the reference machines
// of that family are set aside, whatever their price or flags; where none of its own can, the reference machines answer as before.
describe('the organization\'s own machines come first', () => {
  const requirement = { kind: 'generic' } as never;
  const policyOf = (() => ({ preferVirtualMachines: true, usePreferredMachines: true, spindlePowerBias: null, spindleSpeedBias: null })) as never;
  const choose = (pool: MachineCandidate[], machineClass: MachineCandidate['machineClass']) => selectMachine({ pool, location: 'India', machineClass, requirement, policyOf });

  it('a capable own machine is chosen before a cheaper reference machine, and the reason says so', () => {
    const own = candidate({ machineName: 'Our 5 axis', machineClass: '5_axis_mill', hourlyRate: 60, own: true, processGroup: 'Machining' });
    const cheaper = candidate({ machineName: 'Reference 5 axis', machineClass: '5_axis_mill', hourlyRate: 20, virtual: true, preferred: true, processGroup: 'Machining' });
    const result = choose([cheaper, own], '5_axis_mill');
    expect(result.balanced.candidate.machineName).toBe('Our 5 axis');
    expect(result.steps?.find((step) => step.rule === 'own')?.text).toBe('1 machine of your own the part fits comes before the reference machines');
    expect(result.ranking?.find((r) => r.machineName === 'Our 5 axis')).toMatchObject({ own: true, inPool: true });
    expect(result.ranking?.find((r) => r.machineName === 'Reference 5 axis')).toMatchObject({ own: false, inPool: false });
    // the cheapest capable machine of all is still told, so the price of choosing one's own is visible
    expect(result.cheapest.candidate.machineName).toBe('Reference 5 axis');
  });

  it('among several own machines the cheapest is taken', () => {
    const a = candidate({ machineName: 'Our A', machineClass: '3_axis_mill', hourlyRate: 45, own: true, processGroup: 'Machining' });
    const b = candidate({ machineName: 'Our B', machineClass: '3_axis_mill', hourlyRate: 30, own: true, processGroup: 'Machining' });
    const reference = candidate({ machineName: 'Reference', machineClass: '3_axis_mill', hourlyRate: 10, processGroup: 'Machining' });
    expect(choose([a, reference, b], '3_axis_mill').balanced.candidate.machineName).toBe('Our B');
  });

  it('with no own machine of the class, the reference machines are chosen from exactly as before', () => {
    const virtual = candidate({ machineName: 'Virtual', machineClass: '3_axis_mill', hourlyRate: 40, virtual: true, processGroup: 'Machining' });
    const real = candidate({ machineName: 'Real', machineClass: '3_axis_mill', hourlyRate: 10, processGroup: 'Machining' });
    const result = choose([real, virtual], '3_axis_mill');
    expect(result.balanced.candidate.machineName).toBe('Virtual');
    expect(result.steps?.map((step) => step.rule)).not.toContain('own');
  });
});

describe('selectMachine', () => {
  const location = 'India';

  it('prefers a physically capable machine over a cheaper incapable one (Quattro bug)', () => {
    // Reproduces the production defect: machining-line record at ₹13/hr must not win
    // the fiber_laser class over a real laser at ₹1200/hr.
    const quattro = candidate({
      machineId: 'quattro', machineName: 'Quattro', machineClass: 'fiber_laser', hourlyRate: 13,
      capability: { maxXMm: 500, maxYMm: 400, maxThicknessMsMm: 0.5 },
    });
    const realLaser = candidate({
      machineId: 'amada', machineName: 'Amada LC-3015', machineClass: 'fiber_laser', hourlyRate: 1200,
      capability: { maxXMm: 3050, maxYMm: 1525, maxThicknessMsMm: 20 },
    });
    const result = selectMachine({
      pool: [quattro, realLaser],
      location,
      machineClass: 'fiber_laser',
      requirement: laserRequirement({ thicknessMm: 3, materialGrade: 'CRCA', bedLengthMm: 400, bedWidthMm: 250 }),
    });
    expect(result.balanced.candidate.machineId).toBe('amada');
    expect(result.confidence).toBeGreaterThan(0);
  });

  it('never recommends a CNC router for 5-axis machining, even though it is far cheaper', () => {
    // A router in the eligible pool (post-classification-fix it never gets here in
    // production, but if a caller ever constructs a router candidate directly this
    // locks in that isCapable/scoring alone would not save us — classification must).
    const router = candidate({
      machineId: 'router', machineName: 'Virtual 5 Axis Router - Small', machineClass: '5_axis_mill',
      hourlyRate: 11.18, capability: { maxXMm: 400, maxYMm: 400, maxZMm: 400, maxWorkpieceWeightKg: 300 },
    });
    const realMill = candidate({
      machineId: 'dmg', machineName: 'DMG MORI DMU 105 monoBLOCK', machineClass: '5_axis_mill',
      hourlyRate: 23.26, capability: { maxXMm: 1050, maxYMm: 1050, maxZMm: 1050, maxWorkpieceWeightKg: 1000 },
    });
    const req = vmcRequirement({ bboxXMm: 83, bboxYMm: 62.4, bboxZMm: 34.5, finishedWeightKg: 0.2, materialMrrCm3PerMin: 150 });
    // Both machines pass isCapable for this tiny part — this documents that capability
    // filtering alone can't distinguish a router from a mill; classifyMachineRecord must.
    expect(isCapable(router, req)).toBe(true);
    expect(isCapable(realMill, req)).toBe(true);
  });

  it('reports no machine — no rate, no capability — when nothing is capable', () => {
    const tiny = candidate({
      machineClass: 'press_brake', hourlyRate: 4,
      capability: { maxTonnage: 5, maxLengthMm: 500, maxThicknessMm: 1 },
    });
    const result = selectMachine({
      pool: [tiny],
      location,
      machineClass: 'press_brake',
      requirement: pressBrakeRequirement({ bendLengthMm: 2000, thicknessMm: 6, utsMpa: 410 }),
    });
    expect(result.balanced.candidate.machineId).toBeNull();
    expect(result.balanced.candidate.hourlyRate).toBe(0);
    expect(result.balanced.candidate.capability.maxTonnage).toBeNull();
    expect(result.confidence).toBe(0);
  });

  it('of the capable machines the lowest rate is chosen, whatever its load', () => {
    const cap = { maxXMm: 3000, maxYMm: 1500, maxThicknessMsMm: 25 };
    const cheap = candidate({ machineId: 'cheap', machineClass: 'fiber_laser', hourlyRate: 800, utilizationPct: 30, capability: cap });
    const ideal = candidate({ machineId: 'ideal', machineClass: 'fiber_laser', hourlyRate: 1400, utilizationPct: 75, capability: cap });
    const result = selectMachine({
      pool: [ideal, cheap],
      location,
      machineClass: 'fiber_laser',
      requirement: laserRequirement({ thicknessMm: 3, materialGrade: 'MS', bedLengthMm: 400, bedWidthMm: 250 }),
    });
    // A machine at the 75 % target load used to win on a weighted score; the machines are equally capable, so the cheaper one is taken.
    expect(result.balanced.candidate.machineId).toBe('cheap');
    expect(result.cheapest.candidate.machineId).toBe('cheap');
    expect(result.decision).toEqual({ winnerId: 'cheap', runnerUpId: 'ideal', decidingFactor: 'cost' });
    // Alternatives must not duplicate the chosen machine
    expect(result.alternatives.map((a) => a.machineId)).toEqual(['ideal']);
  });

  it('a tighter fit never beats a lower rate: fit only breaks a tie between equal rates', () => {
    const req = vmcRequirement({ bboxXMm: 350, bboxYMm: 250, bboxZMm: 180, finishedWeightKg: 10, materialMrrCm3PerMin: 60 });
    const snug = candidate({ machineId: 'snug', machineName: 'B snug', machineClass: '3_axis_mill', hourlyRate: 900, capability: { maxXMm: 500, maxYMm: 400, maxZMm: 300, maxWorkpieceWeightKg: 500 } });
    const huge = candidate({ machineId: 'huge', machineName: 'A huge', machineClass: '3_axis_mill', hourlyRate: 800, capability: { maxXMm: 4000, maxYMm: 3000, maxZMm: 2000, maxWorkpieceWeightKg: 9000 } });
    const pick = (pool: MachineCandidate[]) => selectMachine({ pool, location, machineClass: '3_axis_mill', requirement: req });
    expect(pick([snug, huge]).balanced.candidate.machineId).toBe('huge');
    const sameRate = pick([{ ...huge, hourlyRate: 900 }, snug]);
    expect(sameRate.balanced.candidate.machineId).toBe('snug');
    expect(sameRate.decision!.decidingFactor).toBe('fit');
    // Equal rate and fit: by name, so the order the machines were read in never decides.
    const twin = { ...snug, machineId: 'twin', machineName: 'A snug' };
    expect(pick([snug, twin]).balanced.candidate.machineId).toBe('twin');
    expect(pick([twin, snug]).decision).toEqual({ winnerId: 'twin', runnerUpId: 'snug', decidingFactor: 'name' });
  });

  it('honours a user override even outside the capability filter', () => {
    const small = candidate({ machineId: 'small', machineClass: '2_axis_lathe', hourlyRate: 300, capability: { maxDiameterMm: 20, maxLengthMm: 320 } });
    const big = candidate({ machineId: 'big', machineClass: '2_axis_lathe', hourlyRate: 700, capability: { maxDiameterMm: 356, maxLengthMm: 533 } });
    const result = selectMachine({
      pool: [small, big],
      location,
      machineClass: '2_axis_lathe',
      requirement: latheRequirement({ maxDiameterMm: 50, maxLengthMm: 200 }),
      overrideMachineId: 'small',
    });
    expect(result.overridden).toBe(true);
    expect(result.balanced.candidate.machineId).toBe('small');
    expect(result.balanced.reasons.some((r) => r.includes('Outside computed capability'))).toBe(true);
  });

  it('warns when the recommended machine is heavily booked', () => {
    const busy = candidate({
      machineId: 'busy', machineClass: 'fiber_laser', hourlyRate: 1200, scheduledLoadPct: 95,
      capability: { maxXMm: 3000, maxYMm: 1500, maxThicknessMsMm: 25 },
    });
    const result = selectMachine({
      pool: [busy],
      location,
      machineClass: 'fiber_laser',
      requirement: laserRequirement({ thicknessMm: 3, materialGrade: 'MS', bedLengthMm: 400, bedWidthMm: 250 }),
    });
    expect(result.availabilityWarning).toContain('booked');
  });

  it('fitScore rewards tighter machines and floors at 0.3', () => {
    const req = vmcRequirement({ bboxXMm: 350, bboxYMm: 250, bboxZMm: 180, finishedWeightKg: 10, materialMrrCm3PerMin: 60 });
    const snug = candidate({ machineClass: '3_axis_mill', hourlyRate: 900, capability: { maxXMm: 500, maxYMm: 400, maxZMm: 300, maxWorkpieceWeightKg: 500 } });
    const huge = candidate({ machineClass: '3_axis_mill', hourlyRate: 2000, capability: { maxXMm: 4000, maxYMm: 3000, maxZMm: 2000, maxWorkpieceWeightKg: 9000 } });
    expect(fitScore(snug, req)).toBeGreaterThan(fitScore(huge, req));
    expect(fitScore(huge, req)).toBeGreaterThanOrEqual(0.3);
  });
});

// P0.4 — turret punch and waterjet used to be assigned the SAME LaserRequirement
// as fiber/CO2 laser (thickness+bed only, no tonnage dimension at all), so a
// tonnage-incapable turret machine could rank/score identically to a capable
// one — the failure was only ever caught post-hoc by checkMachineCapability(),
// after a possibly-wrong machine had already been selected. These tests prove
// the fix at the RANKING step itself, not just the post-hoc capability check.
describe('P0.4 — turret punch / waterjet get their own real MachineRequirement kinds', () => {
  const location = 'India';

  // Shared small-part punching job used across tests A/C/E: cutLengthMm=200,
  // shear=300 MPa, thickness=1.5mm → estimateTurretPunchTonnage gives
  // (200*1.5*300)/9810*1.25 ≈ 11.47 t theoretical-with-margin, so a machine
  // needs ≥ 11.47*1.15 (TONNAGE_MARGIN) ≈ 13.19 t to be capable.
  const smallPunchJob = { cutLengthMm: 200, materialShearStrengthMpa: 300, thicknessMm: 1.5, bedLengthMm: 300, bedWidthMm: 200 };

  it('A — documents the LaserRequirement blind spot, then proves punchingRequirement fixes it', () => {
    const weakTurret = candidate({
      machineId: 'weak-turret', machineClass: 'turret_punch', hourlyRate: 40,
      capability: { maxTonnage: 5, maxThicknessMm: 3, maxXMm: 1250, maxYMm: 2500 },
    });
    const strongTurret = candidate({
      machineId: 'strong-turret', machineClass: 'turret_punch', hourlyRate: 45,
      capability: { maxTonnage: 20, maxThicknessMm: 3, maxXMm: 1250, maxYMm: 2500 },
    });

    // OLD behavior reproduction: both machines assigned the identical
    // LaserRequirement (thickness+bed only) — tonnage is invisible to both
    // isCapable and fitScore, so a 5t and a 20t turret score identically.
    const oldReq = laserRequirement({ thicknessMm: 1.5, materialGrade: 'CRCA', bedLengthMm: 300, bedWidthMm: 200 });
    expect(isCapable(weakTurret, oldReq)).toBe(true); // documents the defect
    expect(isCapable(strongTurret, oldReq)).toBe(true);
    expect(fitScore(weakTurret, oldReq)).toBe(fitScore(strongTurret, oldReq));

    // NEW behavior: punchingRequirement makes tonnage visible to both.
    const newReq = punchingRequirement(smallPunchJob);
    expect(newReq.tonnage).toBeCloseTo(11.47, 1);
    expect(isCapable(weakTurret, newReq)).toBe(false);  // 5t < 13.19t required
    expect(isCapable(strongTurret, newReq)).toBe(true); // 20t ≥ 13.19t required

    const result = selectMachine({ pool: [weakTurret, strongTurret], location, machineClass: 'turret_punch', requirement: newReq });
    expect(result.balanced.candidate.machineId).toBe('strong-turret');
  });

  it('B — waterjet: thickness/bed capable vs incapable using the new WaterjetRequirement', () => {
    const thin = candidate({ machineId: 'thin-wj', machineClass: 'waterjet', hourlyRate: 900, capability: { maxThicknessMm: 10, maxXMm: 3000, maxYMm: 1500 } });
    const thick = candidate({ machineId: 'thick-wj', machineClass: 'waterjet', hourlyRate: 1500, capability: { maxThicknessMm: 50, maxXMm: 3000, maxYMm: 1500 } });
    const req = waterjetRequirement({ thicknessMm: 25, bedLengthMm: 1000, bedWidthMm: 500 });
    expect(isCapable(thin, req)).toBe(false);
    expect(isCapable(thick, req)).toBe(true);
    const result = selectMachine({ pool: [thin, thick], location, machineClass: 'waterjet', requirement: req });
    expect(result.balanced.candidate.machineId).toBe('thick-wj');
  });

  it('C — among multiple capable turret machines, fitScore prefers the tighter-tonnage fit over an oversized one', () => {
    const snug = candidate({ machineId: 'snug', machineClass: 'turret_punch', hourlyRate: 40, capability: { maxTonnage: 15, maxThicknessMm: 3, maxXMm: 1250, maxYMm: 2500 } });
    const oversized = candidate({ machineId: 'oversized', machineClass: 'turret_punch', hourlyRate: 40, capability: { maxTonnage: 100, maxThicknessMm: 3, maxXMm: 1250, maxYMm: 2500 } });
    const req = punchingRequirement(smallPunchJob);
    expect(isCapable(snug, req)).toBe(true);
    expect(isCapable(oversized, req)).toBe(true);
    expect(fitScore(snug, req)).toBeGreaterThan(fitScore(oversized, req));
    const result = selectMachine({ pool: [snug, oversized], location, machineClass: 'turret_punch', requirement: req });
    expect(result.balanced.candidate.machineId).toBe('snug');
  });

  it('D — no capable turret machine in the pool reports no machine, never a substitute rate', () => {
    const tiny = candidate({ machineId: 'tiny', machineClass: 'turret_punch', hourlyRate: 30, capability: { maxTonnage: 2, maxThicknessMm: 3, maxXMm: 1250, maxYMm: 2500 } });
    const bigJob = { cutLengthMm: 2000, materialShearStrengthMpa: 400, thicknessMm: 4, bedLengthMm: 1000, bedWidthMm: 800 };
    const req = punchingRequirement(bigJob);
    expect(isCapable(tiny, req)).toBe(false); // sanity: this job genuinely exceeds tiny's 2t capacity
    const result = selectMachine({ pool: [tiny], location, machineClass: 'turret_punch', requirement: req });
    expect(result.balanced.candidate.machineId).toBeNull();
    expect(result.balanced.candidate.hourlyRate).toBe(0);
    expect(result.confidence).toBe(0);
  });

  it('E — a non-seed-registry turret machine with real imported capability is judged on its own numbers, not its name', () => {
    const req = punchingRequirement(smallPunchJob);
    const unknownModel = candidate({
      machineId: 'unknown-1', machineName: 'ACME XZ-9000 Prototype', machineClass: 'turret_punch', hourlyRate: 50,
      capability: { maxTonnage: 20, maxThicknessMm: 3, maxXMm: 1250, maxYMm: 2500 },
    });
    expect(unknownModel.capabilitySource).toBe('imported');
    expect(isCapable(unknownModel, req)).toBe(true);
    expect(fitScore(unknownModel, req)).toBeGreaterThan(0.3);
  });

  // F — P0.1's checkMachineCapability() needs zero code changes for P0.4 (it
  // takes no MachineRequirement at all — confirmed structurally decoupled from
  // ranking), so its own unmodified test file is the regression check here;
  // it is run alongside this file in every full-suite pass.
});

// P0.4 — end-to-end integration test: the real production chain
//   CAD geometry → buildPartRequirements() → PunchingRequirement/WaterjetRequirement
//   → selectMachine() → candidate ranking → selected machine → rate
// buildPartRequirements() is a private BOMItemsService method, but reading its
// body confirms it touches no injected dependency (no `this.xxxService` call
// anywhere in it) — it is a pure geometry+material → requirements mapper, only
// calling physics.ts builders + getEnginesForFamily/classifyLaserMaterial.
// Object.create bypasses the constructor (so no database/other DI wiring is
// needed) while still invoking the ACTUAL production method — not a
// hand-rebuilt PunchingRequirement/WaterjetRequirement standing in for it —
// so this proves the real production code path, not just physics.ts/selector.ts
// in isolation.
describe('P0.4 — integration: buildPartRequirements() feeds selectMachine() with the new kinds', () => {
  const location = 'India';

  function callBuildPartRequirements(input: Record<string, unknown>) {
    const svc = withNoLaserPowerData(Object.create(BomItemCostingService.prototype) as BomItemCostingService);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (svc as any).buildPartRequirements({ location: 'India', accessToken: 'test-token', ...input });
  }

  const partGeometry = {
    family: 'sheet_metal',
    grade: 'CRCA',
    sheetThicknessMm: 1.5,
    bendCount: 0,
    flatPatternAreaMm2: 300 * 200,
    flatLenMm: 300,
    flatWidMm: 200,
    bboxXMm: 300,
    bboxYMm: 200,
    bboxZMm: 1.5,
    weightKg: 0.5,
    utsMpa: 410,
    cutLengthMm: 200,
    // One hit of a turret: the perimeter of the largest punched hole, not the whole contour.
    punchHitPerimeterMm: 200,
    materialShearStrengthMpa: 300,
  };

  it('produces a real PunchingRequirement (not a shared LaserRequirement) for turret_punch', async () => {
    const requirements = await callBuildPartRequirements(partGeometry);
    expect(requirements.turret_punch?.kind).toBe('turret_punch');
    expect(requirements.turret_punch?.tonnage).toBeCloseTo(11.47, 1);
    // fiber/CO2 laser must still get the laser requirement, unmodified
    expect(requirements.fiber_laser?.kind).toBe('laser');
  });

  it('produces a real WaterjetRequirement (not a shared LaserRequirement) for waterjet', async () => {
    const requirements = await callBuildPartRequirements(partGeometry);
    expect(requirements.waterjet?.kind).toBe('waterjet');
    expect(requirements.waterjet?.thicknessMm).toBe(1.5);
    expect(requirements.waterjet?.bedLengthMm).toBe(300);
    expect(requirements.waterjet?.bedWidthMm).toBe(200);
  });

  it('the PunchingRequirement produced by the real production method correctly drives selectMachine() to reject an incapable turret and pick the capable one', async () => {
    const requirements = await callBuildPartRequirements(partGeometry);
    const weakTurret = candidate({
      machineId: 'weak-turret', machineClass: 'turret_punch', hourlyRate: 40,
      capability: { maxTonnage: 5, maxThicknessMm: 3, maxXMm: 1250, maxYMm: 2500 },
    });
    const strongTurret = candidate({
      machineId: 'strong-turret', machineClass: 'turret_punch', hourlyRate: 45,
      capability: { maxTonnage: 20, maxThicknessMm: 3, maxXMm: 1250, maxYMm: 2500 },
    });
    const result = selectMachine({
      pool: [weakTurret, strongTurret],
      location,
      machineClass: 'turret_punch',
      requirement: requirements.turret_punch,
    });
    expect(isCapable(weakTurret, requirements.turret_punch)).toBe(false);
    expect(result.balanced.candidate.machineId).toBe('strong-turret');
    expect(result.balanced.candidate.hourlyRate).toBe(45); // proves the RATE flows from the real selection, not a placeholder
  });

  it('the WaterjetRequirement produced by the real production method correctly drives selectMachine() to reject a too-thin-capacity waterjet and pick the capable one', async () => {
    const thickJob = { ...partGeometry, sheetThicknessMm: 25, flatPatternAreaMm2: 1000 * 500, flatLenMm: 1000, flatWidMm: 500 };
    const requirements = await callBuildPartRequirements(thickJob);
    const thin = candidate({ machineId: 'thin-wj', machineClass: 'waterjet', hourlyRate: 900, capability: { maxThicknessMm: 10, maxXMm: 3000, maxYMm: 1500 } });
    const thick = candidate({ machineId: 'thick-wj', machineClass: 'waterjet', hourlyRate: 1500, capability: { maxThicknessMm: 50, maxXMm: 3000, maxYMm: 1500 } });
    const result = selectMachine({
      pool: [thin, thick],
      location,
      machineClass: 'waterjet',
      requirement: requirements.waterjet,
    });
    expect(isCapable(thin, requirements.waterjet)).toBe(false);
    expect(result.balanced.candidate.machineId).toBe('thick-wj');
    expect(result.balanced.candidate.hourlyRate).toBe(1500);
  });

  it('a part with zero bends still only assigns press_brake when bendCount > 0 — turret/waterjet fix does not disturb unrelated requirement assignment', async () => {
    const requirements = await callBuildPartRequirements(partGeometry); // bendCount: 0
    expect(requirements.press_brake).toBeUndefined();
    expect(requirements.turret_punch).toBeDefined();
    expect(requirements.waterjet).toBeDefined();
  });

  describe('laser thickness fail-open (root-caused 2026-08-31 — systemic class-wide data gap)', () => {
    const req = laserRequirement({ thicknessMm: 3, materialGrade: 'CRCA', bedLengthMm: 1000, bedWidthMm: 500 });

    it('rejects a machine with unknown thickness data when at least one other real machine in the class HAS real data — unchanged fail-closed behavior', () => {
      const noData = candidate({ machineId: 'no-data', machineClass: 'fiber_laser', hourlyRate: 40 });
      const hasData = candidate({ machineId: 'has-data', machineClass: 'fiber_laser', hourlyRate: 60, capability: { maxThicknessMsMm: 12, maxXMm: 3000, maxYMm: 1500 } });
      expect(isCapable(noData, req)).toBe(false);
      const result = selectMachine({ pool: [noData, hasData], location, machineClass: 'fiber_laser', requirement: req });
      expect(result.balanced.candidate.machineId).toBe('has-data');
    });

    it('fails open (capable=true) when literally every real machine in the class has unknown thickness data', () => {
      const noData1 = candidate({ machineId: 'laser-1', machineClass: 'fiber_laser', hourlyRate: 40 });
      const noData2 = candidate({ machineId: 'laser-2', machineClass: 'fiber_laser', hourlyRate: 55 });
      const result = selectMachine({ pool: [noData1, noData2], location, machineClass: 'fiber_laser', requirement: req });

      // A real machine is selected — never the synthetic no-machine fallback.
      expect(result.balanced.candidate.machineId).not.toBeNull();
      expect(['laser-1', 'laser-2']).toContain(result.balanced.candidate.machineId);
      expect(result.balanced.candidate.hourlyRate).toBeGreaterThan(0);
      expect(result.balanced.reasons.some((r) => r.includes('capability assumed, not verified'))).toBe(true);
    });

    it('still fails a fail-open-eligible machine on bed size, even with unknown thickness data', () => {
      const tooSmallBed = candidate({ machineId: 'small-bed', machineClass: 'fiber_laser', hourlyRate: 40, capability: { maxXMm: 500, maxYMm: 300 } });
      expect(isCapable(tooSmallBed, req, { allowUnknownLaserThickness: true })).toBe(false);
    });
  });
});

// Machine Economics backlog, Part 1 — shear was previously assigned the SAME
// LaserRequirement as fiber/CO2 laser (bom-items.service.ts's buildPartRequirements,
// pre-fix), which combined with no real capability data on file for any shear
// machine meant laser's fail-closed null-thickness policy marked EVERY shear
// machine not capable — worse than an uninformative fallback. These tests
// prove the real fix: a dedicated ShearRequirement (per-material thickness +
// shear bed length), real seed-registry entries for all 10 real Shearing
// Machine machines, and real production wiring.
describe('Machine Economics — shear gets its own real ShearRequirement', () => {
  const location = 'India';

  it('rejects a machine whose real per-material thickness limit is below the job, accepts one above it', () => {
    const thin = candidate({
      machineId: 'thin-shear', machineClass: 'shear', hourlyRate: 40,
      capability: { maxThicknessMsMm: 3, maxThicknessSsMm: 2.5, maxThicknessAlMm: 4, maxThicknessCuMm: 4, maxLengthMm: 3000 },
    });
    const thick = candidate({
      machineId: 'thick-shear', machineClass: 'shear', hourlyRate: 60,
      capability: { maxThicknessMsMm: 13, maxThicknessSsMm: 11, maxThicknessAlMm: 20, maxThicknessCuMm: 20, maxLengthMm: 3000 },
    });
    const req = shearRequirement({ thicknessMm: 6, materialGrade: 'CRCA', cutLengthMm: 1000 });
    expect(isCapable(thin, req)).toBe(false);  // 3mm MS limit < 6mm job
    expect(isCapable(thick, req)).toBe(true);  // 13mm MS limit ≥ 6mm job
    const result = selectMachine({ pool: [thin, thick], location, machineClass: 'shear', requirement: req });
    expect(result.balanced.candidate.machineId).toBe('thick-shear');
  });

  it('checks the correct real material-family column — a stainless job rejects a machine whose SS limit (not MS limit) is too low', () => {
    const msStrongSsWeak = candidate({
      machineId: 'ms-strong', machineClass: 'shear', hourlyRate: 50,
      capability: { maxThicknessMsMm: 13, maxThicknessSsMm: 2, maxThicknessAlMm: 20, maxThicknessCuMm: 20, maxLengthMm: 3000 },
    });
    const req = shearRequirement({ thicknessMm: 6, materialGrade: 'SS304', cutLengthMm: 1000 });
    expect(req.materialFamily).toBe('SS');
    expect(isCapable(msStrongSsWeak, req)).toBe(false); // real SS limit (2mm) governs, not the MS limit (13mm)
  });

  it('rejects on real shear bed length even when thickness is within range', () => {
    const shortBed = candidate({
      machineId: 'short-bed', machineClass: 'shear', hourlyRate: 40,
      capability: { maxThicknessMsMm: 13, maxThicknessSsMm: 11, maxThicknessAlMm: 20, maxThicknessCuMm: 20, maxLengthMm: 1000 },
    });
    const req = shearRequirement({ thicknessMm: 3, materialGrade: 'CRCA', cutLengthMm: 2500 });
    expect(isCapable(shortBed, req)).toBe(false); // 1000mm bed < 2500mm cut × BED_MARGIN
  });

  it('a machine with no real spec data on file stays selectable (ungated on null, matching waterjet/turret_punch — shear has no confirmed systemic data gap the way laser did, so no fail-closed policy was invented for it), scored neutrally rather than fabricated as a confident fit', () => {
    const noData = candidate({ machineId: 'no-data-shear', machineClass: 'shear', hourlyRate: 40 });
    const req = shearRequirement({ thicknessMm: 6, materialGrade: 'CRCA', cutLengthMm: 1000 });
    expect(isCapable(noData, req)).toBe(true);
    expect(fitScore(noData, req)).toBe(0.5); // neutral — no real spec parts contributed to the fit average
    const result = selectMachine({ pool: [noData], location, machineClass: 'shear', requirement: req });
    expect(result.balanced.candidate.machineId).toBe('no-data-shear'); // still a real selection, not a crash
  });

  it('production wiring: buildPartRequirements() produces a real ShearRequirement for shear, not a shared LaserRequirement', async () => {
    const svc = withNoLaserPowerData(Object.create(BomItemCostingService.prototype) as BomItemCostingService);
    const requirements = await (svc as any).buildPartRequirements({
      family: 'sheet_metal',
      grade: 'CRCA',
      sheetThicknessMm: 3,
      bendCount: 0,
      flatPatternAreaMm2: 1200 * 800,
      flatLenMm: 1200,
      flatWidMm: 800,
      bboxXMm: 1200,
      bboxYMm: 800,
      bboxZMm: 3,
      weightKg: 5,
      utsMpa: 410,
    });
    expect(requirements.shear?.kind).toBe('shear');
    expect(requirements.shear?.thicknessMm).toBe(3);
    expect(requirements.shear?.cutLengthMm).toBe(1200); // max(flatLen, flatWid)
    // fiber/CO2 laser must still get the laser requirement, unmodified
    expect(requirements.fiber_laser?.kind).toBe('laser');
  });
});

// Machine Economics backlog, Part 1 — plasma_cut had the same LaserRequirement
// mis-assignment defect as shear, plus a real, separate mhr_records bug: its
// 13 real machines were tagged machine_class='plasma' (not the real
// registered PlasmaCuttingEngine's 'plasma_cut'), so classifyMachineRecord()
// silently dropped most of them from the pool entirely (fixed by migration
// 697, alongside the capability backfill). Real machine_library.json data has
// no thickness field for this class — bed size only (see
// PlasmaCutRequirement's own doc comment for why thickness stays ungated
// here rather than fabricating a power→thickness formula).
describe('Machine Economics — plasma_cut gets its own real PlasmaCutRequirement', () => {
  const location = 'India';

  it('rejects a machine whose real bed is too small, accepts one that fits', () => {
    const small = candidate({
      machineId: 'small-plasma', machineClass: 'plasma_cut', hourlyRate: 40,
      capability: { maxXMm: 2000, maxYMm: 1000, powerKw: 0.1 },
    });
    const large = candidate({
      machineId: 'large-plasma', machineClass: 'plasma_cut', hourlyRate: 80,
      capability: { maxXMm: 27000, maxYMm: 3100, powerKw: 100 },
    });
    const req = plasmaCutRequirement({ bedLengthMm: 6000, bedWidthMm: 2000 });
    expect(isCapable(small, req)).toBe(false);
    expect(isCapable(large, req)).toBe(true);
    const result = selectMachine({ pool: [small, large], location, machineClass: 'plasma_cut', requirement: req });
    expect(result.balanced.candidate.machineId).toBe('large-plasma');
  });

  it('a machine with no real bed data on file stays selectable (ungated), never a crash', () => {
    const noData = candidate({ machineId: 'no-data-plasma', machineClass: 'plasma_cut', hourlyRate: 40 });
    const req = plasmaCutRequirement({ bedLengthMm: 3000, bedWidthMm: 1500 });
    expect(isCapable(noData, req)).toBe(true);
    const result = selectMachine({ pool: [noData], location, machineClass: 'plasma_cut', requirement: req });
    expect(result.balanced.candidate.machineId).toBe('no-data-plasma');
  });

  it('production wiring: buildPartRequirements() produces a real PlasmaCutRequirement for plasma_cut, not a shared LaserRequirement', async () => {
    const svc = withNoLaserPowerData(Object.create(BomItemCostingService.prototype) as BomItemCostingService);
    const requirements = await (svc as any).buildPartRequirements({
      family: 'sheet_metal',
      grade: 'CRCA',
      sheetThicknessMm: 3,
      bendCount: 0,
      flatPatternAreaMm2: 1200 * 800,
      flatLenMm: 1200,
      flatWidMm: 800,
      bboxXMm: 1200,
      bboxYMm: 800,
      bboxZMm: 3,
      weightKg: 5,
      utsMpa: 410,
    });
    expect(requirements.plasma_cut?.kind).toBe('plasma_cut');
    expect(requirements.plasma_cut?.bedLengthMm).toBe(1200);
    expect(requirements.plasma_cut?.bedWidthMm).toBe(800);
    expect(requirements.fiber_laser?.kind).toBe('laser');
  });
});

// Machine Economics backlog, Part 1 — plasma_punch has no real dimensional
// capability data anywhere in the sourced reference data (confirmed via
// plasma-punch-engine.ts's own doc comment and machine_library.json's
// "Plasma Punch" category fields — power_watts only). Building a dedicated
// MachineRequirement kind here would have nothing real to gate on, so
// 'generic' is the honest, correct classification — but it was previously
// getting the laser-shaped `cutReq` instead (same false-rejection defect as
// shear/plasma_cut before their fixes).
describe('Machine Economics — plasma_punch correctly gets a generic requirement, not a shared LaserRequirement', () => {
  it('production wiring: buildPartRequirements() assigns kind:generic for plasma_punch', async () => {
    const svc = withNoLaserPowerData(Object.create(BomItemCostingService.prototype) as BomItemCostingService);
    const requirements = await (svc as any).buildPartRequirements({
      family: 'sheet_metal',
      grade: 'CRCA',
      sheetThicknessMm: 3,
      bendCount: 0,
      flatPatternAreaMm2: 1200 * 800,
      flatLenMm: 1200,
      flatWidMm: 800,
      bboxXMm: 1200,
      bboxYMm: 800,
      bboxZMm: 3,
      weightKg: 5,
      utsMpa: 410,
    });
    expect(requirements.plasma_punch?.kind).toBe('generic');
    expect(requirements.fiber_laser?.kind).toBe('laser');
  });

  it('a plasma_punch machine with no real capability data is always capable (generic has no dimensional gate)', () => {
    const noData = candidate({ machineId: 'no-data-pp', machineClass: 'plasma_punch', hourlyRate: 40 });
    expect(isCapable(noData, { kind: 'generic' })).toBe(true);
  });
});

// Machine Economics backlog, Part 1 — laser_punch has the richest real data
// of this backlog (real press_force_kn, real per-material thickness, real
// bed size — machine_library.json confirmed all 26 real "Laser Punch / Punch
// Press" machines have clean, unambiguous per-material thickness fields, no
// P0.7-style unlabeled-tier gap). Real capability backfilled directly into
// mhr_records via migration 699's sm_reference_data JOIN — never hardcoded.
describe('Machine Economics — laser_punch gets its own real LaserPunchRequirement', () => {
  const location = 'India';

  it('rejects a machine whose real tonnage capacity is below the job, accepts one above it', () => {
    const weak = candidate({
      machineId: 'weak-lp', machineClass: 'laser_punch', hourlyRate: 40,
      capability: { maxTonnage: 5, maxThicknessMsMm: 6, maxThicknessSsMm: 4, maxThicknessAlMm: 8, maxThicknessCuMm: 8, maxXMm: 2500, maxYMm: 1250 },
    });
    const strong = candidate({
      machineId: 'strong-lp', machineClass: 'laser_punch', hourlyRate: 90,
      capability: { maxTonnage: 30, maxThicknessMsMm: 6, maxThicknessSsMm: 4, maxThicknessAlMm: 8, maxThicknessCuMm: 8, maxXMm: 2500, maxYMm: 1250 },
    });
    // tonnage = (cutLengthMm × thicknessMm × shearStrengthMpa / 9810) × 1.25
    // = (50 × 3 × 400 / 9810) × 1.25 ≈ 7.64 t; ×TONNAGE_MARGIN(1.15) ≈ 8.79 t required
    const req = laserPunchRequirement({
      cutLengthMm: 50, materialShearStrengthMpa: 400, thicknessMm: 3, materialGrade: 'CRCA',
      bedLengthMm: 1200, bedWidthMm: 800,
    });
    expect(isCapable(weak, req)).toBe(false); // 5t capacity < 8.79t required
    expect(isCapable(strong, req)).toBe(true); // 30t capacity ≥ 8.79t required
    const result = selectMachine({ pool: [weak, strong], location, machineClass: 'laser_punch', requirement: req });
    expect(result.balanced.candidate.machineId).toBe('strong-lp');
  });

  it('checks the correct real material-family thickness column — a stainless job rejects a machine whose SS limit (not MS limit) is too low', () => {
    const msStrongSsWeak = candidate({
      machineId: 'ms-strong-lp', machineClass: 'laser_punch', hourlyRate: 50,
      capability: { maxTonnage: 30, maxThicknessMsMm: 6, maxThicknessSsMm: 1, maxThicknessAlMm: 8, maxThicknessCuMm: 8, maxXMm: 2500, maxYMm: 1250 },
    });
    const req = laserPunchRequirement({
      cutLengthMm: 50, materialShearStrengthMpa: 400, thicknessMm: 3, materialGrade: 'SS304',
      bedLengthMm: 1200, bedWidthMm: 800,
    });
    expect(req.materialFamily).toBe('SS');
    expect(isCapable(msStrongSsWeak, req)).toBe(false); // real SS limit (1mm) governs, not the MS limit (6mm)
  });

  it('rejects on real bed size even when tonnage and thickness are within range', () => {
    const smallBed = candidate({
      machineId: 'small-bed-lp', machineClass: 'laser_punch', hourlyRate: 40,
      capability: { maxTonnage: 30, maxThicknessMsMm: 6, maxThicknessSsMm: 4, maxThicknessAlMm: 8, maxThicknessCuMm: 8, maxXMm: 800, maxYMm: 500 },
    });
    const req = laserPunchRequirement({
      cutLengthMm: 50, materialShearStrengthMpa: 400, thicknessMm: 3, materialGrade: 'CRCA',
      bedLengthMm: 1200, bedWidthMm: 800,
    });
    expect(isCapable(smallBed, req)).toBe(false);
  });

  it('a machine with no real spec data on file stays selectable (ungated on null, same honest degrade as every other class), scored neutrally rather than fabricated as a confident fit', () => {
    const noData = candidate({ machineId: 'no-data-lp', machineClass: 'laser_punch', hourlyRate: 40 });
    const req = laserPunchRequirement({
      cutLengthMm: 50, materialShearStrengthMpa: 400, thicknessMm: 3, materialGrade: 'CRCA',
      bedLengthMm: 1200, bedWidthMm: 800,
    });
    expect(isCapable(noData, req)).toBe(true);
    const result = selectMachine({ pool: [noData], location, machineClass: 'laser_punch', requirement: req });
    expect(result.balanced.candidate.machineId).toBe('no-data-lp');
  });

  it('production wiring: buildPartRequirements() produces a real LaserPunchRequirement for laser_punch, not a shared LaserRequirement', async () => {
    const svc = withNoLaserPowerData(Object.create(BomItemCostingService.prototype) as BomItemCostingService);
    const requirements = await (svc as any).buildPartRequirements({
      family: 'sheet_metal',
      grade: 'CRCA',
      sheetThicknessMm: 3,
      bendCount: 0,
      flatPatternAreaMm2: 1200 * 800,
      flatLenMm: 1200,
      flatWidMm: 800,
      bboxXMm: 1200,
      bboxYMm: 800,
      bboxZMm: 3,
      weightKg: 5,
      utsMpa: 410,
    });
    expect(requirements.laser_punch?.kind).toBe('laser_punch');
    expect(requirements.laser_punch?.bedLengthMm).toBe(1200); // = flatLenMm
    expect(requirements.laser_punch?.bedWidthMm).toBe(800); // = flatWidMm
    expect(requirements.fiber_laser?.kind).toBe('laser');
  });
});

// Machine Economics backlog — forming-family completion (2026-09-04):
// buildPartRequirements() previously never looped the sheet_metal_forming
// engine family at all, so standard_press/tandem_press/progressive_die_press/
// roll_bending_2/3/4 always fell back to { kind: 'generic' } inside
// resolveMHRRates()'s selectMachine() call — zero tonnage/bed/thickness
// gating regardless of the part. Real capability backfilled directly into
// mhr_records via migration 701, from real sm_reference_data already staged
// for these classes (migrations 505/508/585) — never hardcoded.
describe('Machine Economics — standard_press/tandem_press get their own real PressRequirement', () => {
  const location = 'India';

  it('rejects a machine whose real tonnage capacity is below the job, accepts one above it', () => {
    const weak = candidate({
      machineId: 'weak-sp', machineClass: 'standard_press', hourlyRate: 40,
      capability: { maxTonnage: 5, maxThicknessMsMm: 25, maxThicknessSsMm: 23, maxThicknessAlMm: 31, maxThicknessCuMm: 31, maxXMm: 703, maxYMm: 701 },
    });
    const strong = candidate({
      machineId: 'strong-sp', machineClass: 'standard_press', hourlyRate: 90,
      capability: { maxTonnage: 200, maxThicknessMsMm: 25, maxThicknessSsMm: 23, maxThicknessAlMm: 31, maxThicknessCuMm: 31, maxXMm: 703, maxYMm: 701 },
    });
    // tonnage = (50 × 3 × 400 / 9810) × 1.25 ≈ 7.64 t; ×TONNAGE_MARGIN(1.15) ≈ 8.79 t required
    const req = pressFormingRequirement({
      cutLengthMm: 50, materialShearStrengthMpa: 400, thicknessMm: 3, materialGrade: 'CRCA',
      bedLengthMm: 600, bedWidthMm: 600,
    });
    expect(isCapable(weak, req)).toBe(false);
    expect(isCapable(strong, req)).toBe(true);
    const result = selectMachine({ pool: [weak, strong], location, machineClass: 'standard_press', requirement: req });
    expect(result.balanced.candidate.machineId).toBe('strong-sp');
  });

  it('checks the correct real material-family thickness column — a stainless job rejects a machine whose SS limit (not MS limit) is too low', () => {
    const msStrongSsWeak = candidate({
      machineId: 'ms-strong-tp', machineClass: 'tandem_press', hourlyRate: 50,
      capability: { maxTonnage: 200, maxThicknessMsMm: 30, maxThicknessSsMm: 1, maxThicknessAlMm: 38, maxThicknessCuMm: 38, maxXMm: 1500, maxYMm: 1200 },
    });
    const req = pressFormingRequirement({
      cutLengthMm: 50, materialShearStrengthMpa: 400, thicknessMm: 3, materialGrade: 'SS304',
      bedLengthMm: 600, bedWidthMm: 600,
    });
    expect(req.materialFamily).toBe('SS');
    expect(isCapable(msStrongSsWeak, req)).toBe(false); // real SS limit (1mm) governs, not the MS limit (30mm)
  });

  it('rejects on real bed size even when tonnage and thickness are within range', () => {
    const smallBed = candidate({
      machineId: 'small-bed-sp', machineClass: 'standard_press', hourlyRate: 40,
      capability: { maxTonnage: 200, maxThicknessMsMm: 25, maxThicknessSsMm: 23, maxThicknessAlMm: 31, maxThicknessCuMm: 31, maxXMm: 400, maxYMm: 300 },
    });
    const req = pressFormingRequirement({
      cutLengthMm: 50, materialShearStrengthMpa: 400, thicknessMm: 3, materialGrade: 'CRCA',
      bedLengthMm: 1200, bedWidthMm: 800,
    });
    expect(isCapable(smallBed, req)).toBe(false);
  });

  it('progressive_die_press only has real coverage for aluminum thickness — a stainless job stays ungated (no fabricated SS limit), an aluminum job is genuinely gated', () => {
    const alOnlyData = candidate({
      machineId: 'al-only-pd', machineClass: 'progressive_die_press', hourlyRate: 60,
      capability: { maxTonnage: 200, maxThicknessAlMm: 2, maxXMm: 2150, maxYMm: 1430 }, // maxThicknessSsMm/MsMm/CuMm real-absent (null)
    });
    const ssReq = pressFormingRequirement({
      cutLengthMm: 50, materialShearStrengthMpa: 400, thicknessMm: 3, materialGrade: 'SS304',
      bedLengthMm: 600, bedWidthMm: 600,
    });
    expect(isCapable(alOnlyData, ssReq)).toBe(true); // no real SS data on file for this class — ungated, not fabricated-false
    const alReq = pressFormingRequirement({
      cutLengthMm: 50, materialShearStrengthMpa: 400, thicknessMm: 3, materialGrade: 'AL6061',
      bedLengthMm: 600, bedWidthMm: 600,
    });
    expect(isCapable(alOnlyData, alReq)).toBe(false); // real AL limit (2mm) < 3mm job
  });

  it('a machine with no real spec data on file stays selectable (ungated on null, same honest degrade as every other class)', () => {
    const noData = candidate({ machineId: 'no-data-sp', machineClass: 'standard_press', hourlyRate: 40 });
    const req = pressFormingRequirement({
      cutLengthMm: 50, materialShearStrengthMpa: 400, thicknessMm: 3, materialGrade: 'CRCA',
      bedLengthMm: 600, bedWidthMm: 600,
    });
    expect(isCapable(noData, req)).toBe(true);
    const result = selectMachine({ pool: [noData], location, machineClass: 'standard_press', requirement: req });
    expect(result.balanced.candidate.machineId).toBe('no-data-sp');
  });

  it('production wiring: buildPartRequirements() produces real PressRequirements for standard_press/tandem_press/progressive_die_press, not the generic fallback', async () => {
    const svc = withNoLaserPowerData(Object.create(BomItemCostingService.prototype) as BomItemCostingService);
    const requirements = await (svc as any).buildPartRequirements({
      family: 'sheet_metal',
      grade: 'CRCA',
      sheetThicknessMm: 3,
      bendCount: 0,
      flatPatternAreaMm2: 1200 * 800,
      flatLenMm: 1200,
      flatWidMm: 800,
      bboxXMm: 1200,
      bboxYMm: 800,
      bboxZMm: 3,
      weightKg: 5,
      utsMpa: 410,
      materialShearStrengthMpa: 400,
    });
    expect(requirements.standard_press?.kind).toBe('press_forming');
    expect(requirements.tandem_press?.kind).toBe('press_forming');
    expect(requirements.progressive_die_press?.kind).toBe('press_forming');
    expect(requirements.standard_press?.bedLengthMm).toBe(1200); // = flatLenMm
    expect(requirements.standard_press?.bedWidthMm).toBe(800); // = flatWidMm
    expect(requirements.fiber_laser?.kind).toBe('laser'); // unrelated cutting classes unaffected
  });
});

describe('Machine Economics — roll_bending_2/3/4 get their own real RollBendingRequirement', () => {
  const location = 'India';

  it('rejects a machine whose real mild-steel thickness limit is below the job, accepts one above it', () => {
    const thin = candidate({
      machineId: 'thin-rb', machineClass: 'roll_bending_3', hourlyRate: 40,
      capability: { maxThicknessMsMm: 1, maxLengthMm: 2050 },
    });
    const thick = candidate({
      machineId: 'thick-rb', machineClass: 'roll_bending_3', hourlyRate: 60,
      capability: { maxThicknessMsMm: 5, maxLengthMm: 2050 },
    });
    const req = rollBendingRequirement({ thicknessMm: 3, rollLengthMm: 1500 });
    expect(isCapable(thin, req)).toBe(false); // 1mm MS limit < 3mm job
    expect(isCapable(thick, req)).toBe(true); // 5mm MS limit ≥ 3mm job
    const result = selectMachine({ pool: [thin, thick], location, machineClass: 'roll_bending_3', requirement: req });
    expect(result.balanced.candidate.machineId).toBe('thick-rb');
  });

  it('rejects on real roll working length even when thickness is within range', () => {
    const shortRoll = candidate({
      machineId: 'short-roll', machineClass: 'roll_bending_2', hourlyRate: 40,
      capability: { maxThicknessMsMm: 5, maxLengthMm: 300 },
    });
    const req = rollBendingRequirement({ thicknessMm: 2, rollLengthMm: 2000 });
    expect(isCapable(shortRoll, req)).toBe(false); // 300mm roll length < 2000mm × BED_MARGIN
  });

  it('a machine with no real spec data on file stays selectable (ungated on null), scored neutrally rather than fabricated as a confident fit', () => {
    const noData = candidate({ machineId: 'no-data-rb', machineClass: 'roll_bending_4', hourlyRate: 40 });
    const req = rollBendingRequirement({ thicknessMm: 3, rollLengthMm: 1500 });
    expect(isCapable(noData, req)).toBe(true);
    const result = selectMachine({ pool: [noData], location, machineClass: 'roll_bending_4', requirement: req });
    expect(result.balanced.candidate.machineId).toBe('no-data-rb');
  });

  it('production wiring: buildPartRequirements() produces real RollBendingRequirements for roll_bending_2/3/4, not the generic fallback', async () => {
    const svc = withNoLaserPowerData(Object.create(BomItemCostingService.prototype) as BomItemCostingService);
    const requirements = await (svc as any).buildPartRequirements({
      family: 'sheet_metal',
      grade: 'CRCA',
      sheetThicknessMm: 3,
      bendCount: 2,
      flatPatternAreaMm2: 1200 * 800,
      flatLenMm: 1200,
      flatWidMm: 800,
      bboxXMm: 1200,
      bboxYMm: 800,
      bboxZMm: 3,
      weightKg: 5,
      utsMpa: 410,
    });
    expect(requirements.roll_bending_2?.kind).toBe('roll_bending');
    expect(requirements.roll_bending_3?.kind).toBe('roll_bending');
    expect(requirements.roll_bending_4?.kind).toBe('roll_bending');
    expect(requirements.roll_bending_2?.rollLengthMm).toBe(1200); // = max(flatLenMm, flatWidMm)
    expect(requirements.press_brake?.kind).toBe('press_brake'); // unrelated bendCount>0 path unaffected
  });
});

// The two real Haas bar-feed lathes from the reported part (same Ø457/Ø406
// swing class, both at 95% utilization) differ only in hourly rate — the
// selection must say that the rate decided it, show every capable machine's
// scores, and list the machine too small for the part as rejected.
// The reference data's own order (memory/ variables usePreferredMachines, preferVirtualMachines; each machine's is_preferred and
// is_virtual_machine): of the machines that can do the part, the virtual ones first where the family prefers them, then the preferred
// ones, then the lowest rate. The mills are memory/Machining/machine/machiningusa.csv's 3 Axis Mills (travel, rate, flags).
describe('selectMachine — technical first, then the reference data\'s order, then cost', () => {
  const mill = (name: string, x: number, y: number, z: number, rate: number, flags: { preferred?: boolean; virtual?: boolean } = {}) => candidate({
    machineId: name, machineName: name, machineClass: '3_axis_mill', hourlyRate: rate, processGroup: 'Machining',
    capability: { maxXMm: x, maxYMm: y, maxZMm: z }, preferred: flags.preferred ?? false, virtual: flags.virtual ?? false,
  });
  const both = { preferred: true, virtual: true };
  const mills = [
    mill('Makino V22', 320, 280, 300, 25.24),
    mill('Okuma MB-46VA', 560, 460, 460, 25.71),
    mill('Virtual 3 Axis Mill - Small', 584.2, 406.4, 431.8, 27.8, both),
    mill('Virtual 3 Axis Mill - Medium', 1016, 541.78, 635, 30, both),
    mill('Virtual 3 Axis Mill - Large', 2032, 800.1, 764.54, 50.89, both),
    mill('Giddings & Lewis H70F', 6096, 2438, 1524, 37.53),
    mill('Haas VF10/50', 3048, 813, 762, 38.35),
  ];
  const machining = selectionPolicyOf([
    { source_version: '2026-03', key: 'usePreferredMachines', value: 'true' },
    { source_version: '2026-03', key: 'preferVirtualMachines', value: 'true' },
    { source_version: '2026-Forging', key: 'usePreferredMachines', value: 'true' },
    { source_version: '2026-StretchForm', key: 'usePreferedMachines', value: 'true' },
  ], [{ key: 'usePreferredMachines', value: 'true' }]);
  const part = (x: number, y: number, z: number) => vmcRequirement({ bboxXMm: x, bboxYMm: y, bboxZMm: z, finishedWeightKg: 1, materialMrrCm3PerMin: 0 });
  const choose = (req: ReturnType<typeof part>, policyOf = machining, pool = mills) => selectMachine({ pool, location: 'USA', machineClass: '3_axis_mill', requirement: req, policyOf });

  it('a small part goes on the smallest virtual mill it fits, not the cheapest real mill', () => {
    const r = choose(part(80, 60, 30));
    expect(r.balanced.candidate.machineName).toBe('Virtual 3 Axis Mill - Small');
    // Makino V22 is cheaper and capable: it is the cheapest of all, an alternative, and listed as capable outside the choice.
    expect(r.cheapest.candidate.machineName).toBe('Makino V22');
    expect(r.steps!.map((x) => [x.rule, x.count])).toEqual([['capable', 7], ['virtual', 3], ['cheapest', 1]]);
    expect(r.steps![1]!.text).toBe('3 virtual machines the part fits come first (preferVirtualMachines)');
    expect(r.ranking!.filter((x) => x.inPool).map((x) => x.machineName)).toEqual(['Virtual 3 Axis Mill - Small', 'Virtual 3 Axis Mill - Medium', 'Virtual 3 Axis Mill - Large']);
    expect(r.ranking!.filter((x) => !x.inPool).map((x) => x.machineName)).toEqual(['Makino V22', 'Okuma MB-46VA', 'Giddings & Lewis H70F', 'Haas VF10/50']);
    expect(r.alternatives.map((a) => a.machineName)).toEqual(['Virtual 3 Axis Mill - Medium', 'Virtual 3 Axis Mill - Large']);
    expect(r.decision).toEqual({ winnerId: 'Virtual 3 Axis Mill - Small', runnerUpId: 'Virtual 3 Axis Mill - Medium', decidingFactor: 'cost' });
  });

  it('a part too large for the small virtual mill goes on the next one that takes it', () => {
    // The part must fit with the envelope margin (x 1.2): 800 mm needs 960 mm of travel, 1,600 mm needs 1,920 mm.
    expect(choose(part(800, 400, 100)).balanced.candidate.machineName).toBe('Virtual 3 Axis Mill - Medium');
    const large = choose(part(1600, 600, 200));
    expect(large.balanced.candidate.machineName).toBe('Virtual 3 Axis Mill - Large');
    expect(large.decision!.decidingFactor).toBe('only_in_pool');
  });

  it('a part no virtual mill takes goes on the cheapest real mill that can do it', () => {
    const r = choose(part(2400, 600, 300));
    expect(r.balanced.candidate.machineName).toBe('Giddings & Lewis H70F');
    expect(r.steps!.map((x) => [x.rule, x.count])).toEqual([['capable', 2], ['cheapest', 1]]);
    expect(r.decision).toEqual({ winnerId: 'Giddings & Lewis H70F', runnerUpId: 'Haas VF10/50', decidingFactor: 'cost' });
    expect(r.rejected!.map((x) => x.machineName)).toContain('Virtual 3 Axis Mill - Large');
  });

  it('a capable machine is never passed over for an incapable preferred one', () => {
    const r = choose(part(5000, 2000, 1000));
    expect(r.balanced.candidate.machineName).toBe('Giddings & Lewis H70F');
    expect(r.decision!.decidingFactor).toBe('only_capable');
  });

  it('of the virtual machines the preferred ones come first (memory: Virtual 2 Axis Lathe - Small is virtual, not preferred)', () => {
    const lathe = (name: string, d: number, l: number, rate: number, flags: { preferred: boolean; virtual: boolean }) => candidate({
      machineId: name, machineName: name, machineClass: '2_axis_lathe', hourlyRate: rate, processGroup: 'Machining',
      capability: { maxDiameterMm: d, maxLengthMm: l }, ...flags,
    });
    const lathes = [
      lathe('Mazak 6T', 42, 195, 18.78, { preferred: false, virtual: false }),
      lathe('Virtual 2 Axis Lathe - Small', 304.8, 635, 21.39, { preferred: false, virtual: true }),
      lathe('Virtual 2 Axis Lathe - Medium', 609.6, 1270, 27.86, both),
      lathe('Virtual 2 Axis Lathe - Large', 1524, 3048, 49.02, both),
    ];
    const r = selectMachine({ pool: lathes, location: 'USA', machineClass: '2_axis_lathe', requirement: latheRequirement({ maxDiameterMm: 30, maxLengthMm: 100 }), policyOf: machining });
    expect(r.steps!.map((x) => [x.rule, x.count])).toEqual([['capable', 4], ['virtual', 3], ['preferred', 2], ['cheapest', 1]]);
    expect(r.balanced.candidate.machineName).toBe('Virtual 2 Axis Lathe - Medium');
  });

  it('a family that only uses preferred machines takes the cheapest preferred one (sheet metal)', () => {
    const cap = { maxXMm: 3000, maxYMm: 1500, maxThicknessMsMm: 25 };
    const laser = (name: string, rate: number, preferred: boolean | null) => candidate({ machineId: name, machineName: name, machineClass: 'fiber_laser', hourlyRate: rate, processGroup: 'Sheet Metal', capability: cap, preferred });
    const lasers = [laser('Real cheap', 30, false), laser('Fiber Laser - 2 kW', 45, true), laser('Fiber Laser - 4 kW', 60, true), laser('No flag', 20, null)];
    const req = laserRequirement({ thicknessMm: 3, materialGrade: 'MS', bedLengthMm: 400, bedWidthMm: 250 });
    const r = selectMachine({ pool: lasers, location: 'USA', machineClass: 'fiber_laser', requirement: req, policyOf: machining });
    expect(r.balanced.candidate.machineName).toBe('Fiber Laser - 2 kW');
    expect(r.steps!.map((x) => [x.rule, x.count])).toEqual([['capable', 4], ['preferred', 2], ['cheapest', 1]]);
    expect(r.steps![1]!.text).toBe('2 preferred machines of them come first (usePreferredMachines)');
    expect(r.cheapest.candidate.machineName).toBe('No flag');
  });

  it('with no policy (or a family with neither variable on file) nothing is narrowed: the cheapest capable machine', () => {
    expect(selectMachine({ pool: mills, location: 'USA', machineClass: '3_axis_mill', requirement: part(80, 60, 30) }).balanced.candidate.machineName).toBe('Makino V22');
    const unknownGroup = mills.map((m) => ({ ...m, processGroup: 'A group with no variables' }));
    expect(choose(part(80, 60, 30), machining, unknownGroup).balanced.candidate.machineName).toBe('Makino V22');
  });

  it('reads each family\'s policy from its own variables', () => {
    expect(machining('Machining')).toMatchObject({ usePreferredMachines: true, preferVirtualMachines: true });
    expect(machining('Sheet Metal')).toMatchObject({ usePreferredMachines: true, preferVirtualMachines: false });
    expect(machining('Forging')).toMatchObject({ usePreferredMachines: true, preferVirtualMachines: false });
    // The stretch forming folder spells the variable usePreferedMachines.
    expect(machining('Sheet Metal Stretch Forming')).toMatchObject({ usePreferredMachines: true, preferVirtualMachines: false });
    expect(machining('Powder Metal')).toEqual(NO_SELECTION_POLICY);
    expect(machining('Machining')).toMatchObject({ spindlePowerBias: null, spindleSpeedBias: null }); // not staged in these rows
    expect(machining(null)).toEqual(NO_SELECTION_POLICY);
    const off = selectionPolicyOf([{ source_version: '2026-03', key: 'usePreferredMachines', value: 'false' }], []);
    expect(off('Machining')).toEqual(NO_SELECTION_POLICY);
    expect(off('Sheet Metal')).toEqual(NO_SELECTION_POLICY);
  });

  it('an engineer\'s machine stands over the rule', () => {
    const r = selectMachine({ pool: mills, location: 'USA', machineClass: '3_axis_mill', requirement: part(80, 60, 30), policyOf: machining, overrideMachineId: 'Makino V22' });
    expect(r.balanced.candidate.machineName).toBe('Makino V22');
    expect(r.overridden).toBe(true);
    expect(r.decision!.decidingFactor).toBe('override');
  });
});

// The machining variables' spindle biases (memory/Machining/variables.csv: spindlePowerBias 0.5, spindleSpeedBias 0.5, "0 selects the
// cheapest hourly machine. 0.5 selects only machines more powerful / faster than the average"), put to real machines only. The drill
// presses and gun drills are memory/Machining/machine's own (spindle power kW, top speed rpm); the hour rates are the drill presses'.
describe('selectMachine — the spindle power and speed biases among real machines', () => {
  const spindle = (cls: MachineCandidate['machineClass'], name: string, rate: number, kw: number | null, rpm: number | null, flags: { preferred?: boolean; virtual?: boolean } = {}) => candidate({
    machineId: name, machineName: name, machineClass: cls, hourlyRate: rate, processGroup: 'Machining', spindlePowerKw: kw, maxSpindleRpm: rpm,
    preferred: flags.preferred ?? false, virtual: flags.virtual ?? false,
  });
  const policy = (power: string | null, speed: string | null) => selectionPolicyOf([
    { source_version: '2026-03', key: 'usePreferredMachines', value: 'true' },
    { source_version: '2026-03', key: 'preferVirtualMachines', value: 'true' },
    ...(power != null ? [{ source_version: '2026-03', key: 'spindlePowerBias', value: power }] : []),
    ...(speed != null ? [{ source_version: '2026-03', key: 'spindleSpeedBias', value: speed }] : []),
  ], []);
  const half = policy('0.5', '0.5');
  const drillPresses = [
    spindle('drill_press', 'Carlton 5 ft X 13 in', 17.28, 7.46, 1200), spindle('drill_press', 'Cincinnati HD 8 X 20', 18.05, 11.19, 2180),
    spindle('drill_press', 'Delta 15-331', 14.91, 2.24, 4700), spindle('drill_press', 'Delta 15-344', 15.03, 2.24, 4700),
    spindle('drill_press', 'Jet JDP- 20Vs', 14.7, 1.49, 3630), spindle('drill_press', 'Knuth R100', 19.75, 15, 1000),
    spindle('drill_press', 'Rigid', 15.79, 0.75, 3100), spindle('drill_press', 'Syderic SRD 350', 15.56, 0.82, 1500),
    spindle('drill_press', 'Weiler Vo75', 16.94, 7.5, 2000),
  ];
  const pick = (pool: MachineCandidate[], cls: MachineCandidate['machineClass'], policyOf = half) => selectMachine({ pool, location: 'USA', machineClass: cls, requirement: { kind: 'generic' }, policyOf });

  it('a bias sets a floor between the least and the most: the least at 0, the average at 0.5, the most at 1', () => {
    expect(biasFloor(0, [2, 4, 12])).toBe(2);
    expect(biasFloor(0.5, [2, 4, 12])).toBe(6);
    expect(biasFloor(1, [2, 4, 12])).toBe(12);
    expect(biasFloor(0.25, [2, 4, 12])).toBe(4);
    expect(half('Machining')).toMatchObject({ spindlePowerBias: 0.5, spindleSpeedBias: 0.5 });
    expect(policy('2', 'fast')('Machining')).toMatchObject({ spindlePowerBias: null, spindleSpeedBias: null }); // not a bias: no spindle step
  });

  it('keeps the machines at or above both averages, whatever the cheaper ones cost', () => {
    // Gun drills: average 9.47 kW and 6,250 rpm. Only the TechniDrill HS 375 CR (15 kW, 21,000 rpm) is at or above both.
    const gunDrills = [
      spindle('gun_drill', 'Honge XE 1200-CNC', 20, 4, 6000), spindle('gun_drill', 'Honge XL 10000', 30, 15, 4000), spindle('gun_drill', 'Honge XL 9999', 25, 7.4, 4000),
      spindle('gun_drill', 'Honge Xt 2500-CNC', 22, 6, 6000), spindle('gun_drill', 'TechniDrill HS 375 CR', 40, 15, 21000), spindle('gun_drill', 'TechniDrill TDS 100', 21, 7.46, 3000),
      spindle('gun_drill', 'TechniDrill TDS 200', 35, 18.64, 3000), spindle('gun_drill', 'TechniDrill TDS 50', 18, 2.24, 3000),
    ];
    const r = pick(gunDrills, 'gun_drill');
    expect(r.balanced.candidate.machineName).toBe('TechniDrill HS 375 CR');
    expect(r.steps!.map((x) => [x.rule, x.count])).toEqual([['capable', 8], ['spindle', 1], ['cheapest', 1]]);
    expect(r.steps![1]!.text).toBe('1 of them is at or above 9.5 kW of spindle power (spindlePowerBias 0.5) and 6,250 rpm (spindleSpeedBias 0.5)');
    expect(r.cheapest.candidate.machineName).toBe('TechniDrill TDS 50');
    expect(r.decision!.decidingFactor).toBe('only_in_pool');
  });

  it('when no machine is above both (no drill press of the data is), the machines at or above either are kept, then the cheapest', () => {
    // Average 5.41 kW and 2,668 rpm: four are more powerful, four faster, none both; the Syderic SRD 350 (0.82 kW, 1,500 rpm) is neither.
    const r = pick(drillPresses, 'drill_press');
    expect(r.steps!.map((x) => [x.rule, x.count])).toEqual([['capable', 9], ['spindle', 8], ['cheapest', 1]]);
    expect(r.steps![1]!.text).toBe('none of them is at or above both 5.4 kW of spindle power (spindlePowerBias 0.5) and 2,668 rpm (spindleSpeedBias 0.5): the 8 at or above either are kept');
    expect(r.balanced.candidate.machineName).toBe('Jet JDP- 20Vs');
    expect(r.ranking!.filter((x) => !x.inPool).map((x) => x.machineName)).toEqual(['Syderic SRD 350']);
  });

  it('one bias alone is its own floor: the power bias keeps the four more powerful drill presses', () => {
    const r = pick(drillPresses, 'drill_press', policy('0.5', '0'));
    expect(r.ranking!.filter((x) => x.inPool).map((x) => x.machineName)).toEqual(['Weiler Vo75', 'Carlton 5 ft X 13 in', 'Cincinnati HD 8 X 20', 'Knuth R100']);
    expect(r.balanced.candidate.machineName).toBe('Weiler Vo75');
    expect(r.steps![1]!.text).toBe('4 of them are at or above 5.4 kW of spindle power (spindlePowerBias 0.5)');
    // Bias 0 on both, or no bias on file: the cheapest hourly machine.
    expect(pick(drillPresses, 'drill_press', policy('0', '0')).balanced.candidate.machineName).toBe('Jet JDP- 20Vs');
    expect(pick(drillPresses, 'drill_press', policy(null, null)).steps!.map((x) => x.rule)).toEqual(['capable', 'cheapest']);
  });

  it('a machine with no spindle power on file is not at or above the floor', () => {
    const r = pick([spindle('drill_press', 'No power on file', 5, null, 9000), ...drillPresses], 'drill_press', policy('0.5', '0'));
    expect(r.ranking!.find((x) => x.machineName === 'No power on file')!.inPool).toBe(false);
    expect(r.balanced.candidate.machineName).toBe('Weiler Vo75');
  });

  it('the biases are not put to virtual machines: the smallest virtual mill the part fits is still chosen', () => {
    const mill = (name: string, x: number, y: number, z: number, rate: number, kw: number, rpm: number, virtual: boolean) => candidate({
      machineId: name, machineName: name, machineClass: '3_axis_mill', hourlyRate: rate, processGroup: 'Machining', capability: { maxXMm: x, maxYMm: y, maxZMm: z },
      spindlePowerKw: kw, maxSpindleRpm: rpm, preferred: virtual, virtual,
    });
    const mills = [
      mill('Makino V22', 320, 280, 300, 25.24, 8.4, 40000, false),
      mill('Virtual 3 Axis Mill - Small', 584.2, 406.4, 431.8, 27.8, 18.64, 10000, true),
      mill('Virtual 3 Axis Mill - Medium', 1016, 541.78, 635, 30, 18.64, 12000, true),
      mill('Virtual 3 Axis Mill - Large', 2032, 800.1, 764.54, 50.89, 22.4, 18000, true),
      mill('Giddings & Lewis H70F', 6096, 2438, 1524, 37.53, 37.29, 2500, false),
      mill('Haas VF10/50', 3048, 813, 762, 38.35, 22.4, 7500, false),
      mill('Mazak FH 12800', 2040, 1560, 1500, 86.86, 37.3, 7000, false),
    ];
    const part = (x: number, y: number, z: number) => vmcRequirement({ bboxXMm: x, bboxYMm: y, bboxZMm: z, finishedWeightKg: 1, materialMrrCm3PerMin: 0 });
    const small = selectMachine({ pool: mills, location: 'USA', machineClass: '3_axis_mill', requirement: part(80, 60, 30), policyOf: half });
    expect(small.balanced.candidate.machineName).toBe('Virtual 3 Axis Mill - Small');
    expect(small.steps!.map((x) => x.rule)).toEqual(['capable', 'virtual', 'cheapest']);
    // A part no virtual mill takes: among the real mills that do, the biases apply. H70F 37.29 kW / 2,500 rpm, Mazak 37.3 kW / 7,000 rpm:
    // average 37.3 kW and 4,750 rpm, so only the Mazak is at or above both, though the H70F costs less an hour.
    const big = selectMachine({ pool: mills, location: 'USA', machineClass: '3_axis_mill', requirement: part(1650, 1000, 400), policyOf: half });
    expect(big.ranking!.map((x) => x.machineName).sort()).toEqual(['Giddings & Lewis H70F', 'Mazak FH 12800']);
    expect(big.balanced.candidate.machineName).toBe('Mazak FH 12800');
    expect(big.steps!.map((x) => x.rule)).toEqual(['capable', 'spindle', 'cheapest']);
  });
});

describe('selectMachine — why a machine was selected', () => {
  const ds30 = candidate({ machineId: 'ds30', machineName: 'Haas DS-30 with BAR3010SS Feeder', machineClass: '2_axis_bar_feed_lathe_with_sub_spindle' as any, hourlyRate: 2841.505, utilizationPct: 95, capability: { maxDiameterMm: 457, maxLengthMm: 1524 } });
  const ds30ss = candidate({ machineId: 'ds30ss', machineName: 'Haas DS-30SS with BAR3010SS Feeder', machineClass: '2_axis_bar_feed_lathe_with_sub_spindle' as any, hourlyRate: 2866.555, utilizationPct: 95, capability: { maxDiameterMm: 457, maxLengthMm: 1524 } });
  const tiny = candidate({ machineId: 'tiny', machineName: 'Too small', machineClass: '2_axis_bar_feed_lathe_with_sub_spindle' as any, hourlyRate: 100, utilizationPct: 75, capability: { maxDiameterMm: 10, maxLengthMm: 1524 } });

  const result = selectMachine({
    pool: [ds30, ds30ss, tiny],
    location: 'USA',
    machineClass: '2_axis_bar_feed_lathe_with_sub_spindle' as any,
    requirement: latheRequirement({ maxDiameterMm: 17.6, maxLengthMm: 3 }),
  });

  it('lists every capable machine, cheapest first, with its rate and fit', () => {
    expect(result.ranking!.map((r) => r.machineId)).toEqual(['ds30', 'ds30ss']);
    const [a, b] = result.ranking!;
    expect(a!.fit).toBe(b!.fit);
    expect([a!.hourlyRate, b!.hourlyRate]).toEqual([2841.505, 2866.555]);
    expect([a!.inPool, b!.inPool]).toEqual([true, true]);
  });

  it('says the rate decided it, against the runner-up, and how the machine was chosen', () => {
    expect(result.decision).toEqual({ winnerId: 'ds30', runnerUpId: 'ds30ss', decidingFactor: 'cost' });
    expect(result.steps!.map((x) => [x.rule, x.count])).toEqual([['capable', 2], ['cheapest', 1]]);
    expect(result.steps![0]!.text).toBe('2 machines of 3 can do the part');
    expect(result.steps![1]!.text).toBe('the lowest machine hour rate of those 2');
  });

  it('lists the machine that cannot hold the part as rejected, not silently dropped', () => {
    expect(result.rejected!.map((r) => r.machineId)).toEqual(['tiny']);
  });
});

// ── Phase 2: fiber laser chosen by bed fit + source power ─────────────────────
// Power requirements are rows of sm_lookup_laser_cut (memory Lookup Table 5):
// Carbon Steel 8 mm -> lowest power with a row is 1000 W. Machines are real
// machine_library.csv fiber lasers (bed, power_watts).
// A machine holds the piece it is given: the one cut from the bought stock, larger and heavier than the part it leaves. Choosing by the
// finished part put a heavy plate on a mill sized for the light part cut from it.
describe('a machined part\'s machine is asked to take the piece cut from its bought stock', () => {
  function requirementsOf(input: Record<string, unknown>) {
    const svc = withNoLaserPowerData(Object.create(BomItemCostingService.prototype) as BomItemCostingService);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (svc as any).machineDiscoveryService = { getEligibleClasses: async (role: string) => (role === 'primary_milling' ? ['3_axis_mill'] : ['2_axis_lathe']) };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (svc as any).buildPartRequirements({
      location: 'India', accessToken: 'test-token', grade: 'Aluminum, ANSI 6061', sheetThicknessMm: 0, bendCount: 0, flatPatternAreaMm2: 0,
      flatLenMm: null, flatWidMm: null, utsMpa: 310, bboxXMm: 400, bboxYMm: 300, bboxZMm: 40, weightKg: 6, ...input,
    });
  }

  it('a mill: the plate piece\'s sizes and weight, not the finished part\'s', async () => {
    const piece = { sizesMm: [410, 310, 50], weightKg: 17.2, bar: null };
    expect((await requirementsOf({ family: 'milled', machinedPiece: piece }))['3_axis_mill']).toMatchObject({ kind: 'vmc', xMm: 410, yMm: 310, zMm: 50, weightKg: 17.2 });
    // No stock chosen for the part (one machined after a forging or a casting): the part itself.
    expect((await requirementsOf({ family: 'forged' }))['3_axis_mill']).toMatchObject({ kind: 'vmc', xMm: 400, yMm: 300, zMm: 40, weightKg: 6 });
    // The material's density is not known: the piece's sizes with the part's weight.
    expect((await requirementsOf({ family: 'milled', machinedPiece: { ...piece, weightKg: null } }))['3_axis_mill']).toMatchObject({ xMm: 410, weightKg: 6 });
  });

  it('a lathe: the bar the part is turned down from, as bought and cut', async () => {
    const turned = { family: 'turned', turnedGeometry: { diameterMm: 80, lengthMm: 20 } };
    const bar = { sizesMm: [90, 90, 26], weightKg: 0.45, bar: { diameterMm: 90, lengthMm: 26 } };
    expect((await requirementsOf({ ...turned, machinedPiece: bar }))['2_axis_lathe']).toEqual({ kind: 'lathe', diameterMm: 90, lengthMm: 26 });
    expect((await requirementsOf(turned))['2_axis_lathe']).toEqual({ kind: 'lathe', diameterMm: 80, lengthMm: 20 });
  });
});

describe('fiber laser selection by power and bed (Phase 2)', () => {
  const cs8 = { material: 'Carbon Steel', tableThicknessMm: 8, requiredW: 1000 };
  const req = (over: Partial<Parameters<typeof laserRequirement>[0]> = {}) => laserRequirement({
    thicknessMm: 8, materialGrade: 'SECC', bedLengthMm: 1200, bedWidthMm: 800, power: cs8, ...over,
  });
  const laser = (id: string, powerKw: number | null, bed: [number, number] | null, rate = 40) => candidate({
    machineId: id, machineName: id, machineClass: 'fiber_laser', hourlyRate: rate,
    capability: { powerKw, ...(bed ? { maxXMm: bed[0], maxYMm: bed[1] } : {}) },
  });
  const salvagnini2kW = laser('Salvagnini L3-30 2kW Fiber', 2, [3050, 1525]);
  const trumpf10kW = laser('Trumpf TruLaser 5030 10kW Fiber', 10, [3050, 1525]);
  const pool = [salvagnini2kW, trumpf10kW];
  const opts = { allowUnknownLaserBed: false };

  it('passes a machine with at least the required power', () => {
    expect(isCapable(salvagnini2kW, req(), opts)).toBe(true);
  });

  it('rejects a machine below the required power (8 mm CS on 0.5 kW)', () => {
    expect(isCapable(laser('weak', 0.5, [3050, 1525]), req(), opts)).toBe(false);
  });

  it('accepts a machine rated exactly at the required power (boundary)', () => {
    expect(isCapable(laser('exact', 1, [3050, 1525]), req(), opts)).toBe(true);
  });

  it('rejects a machine whose power is not on file when a power requirement exists', () => {
    expect(isCapable(laser('no-power', null, [3050, 1525]), req(), opts)).toBe(false);
  });

  it('rejects every laser when the part is thicker than any laser in the table cuts', () => {
    const tooThick = req({ thicknessMm: 70, power: { material: 'Carbon Steel', tableThicknessMm: null, requiredW: null } });
    expect(pool.some((m) => isCapable(m, tooThick, opts))).toBe(false);
  });

  it('rejects a part larger than the bed (either orientation)', () => {
    expect(isCapable(salvagnini2kW, req({ bedLengthMm: 3200, bedWidthMm: 1000 }), opts)).toBe(false);
    expect(isCapable(salvagnini2kW, req({ bedLengthMm: 1000, bedWidthMm: 2700 }), opts)).toBe(true); // rotated: 2700x1.1 <= 3050
  });

  it('rejects an unknown bed when the class has bed data, accepts it on a class-wide gap', () => {
    const noBed = laser('no-bed', 4, null);
    expect(isCapable(noBed, req(), { allowUnknownLaserBed: false })).toBe(false);
    expect(isCapable(noBed, req(), { allowUnknownLaserBed: true })).toBe(true);
  });

  it('without a power requirement (material not in the table) keeps the thickness-data rule', () => {
    const copper = req({ materialGrade: 'Copper C110', power: null });
    expect(isCapable(salvagnini2kW, copper, { allowUnknownLaserBed: false })).toBe(false); // no thickness data, no class gap
    expect(isCapable(salvagnini2kW, copper, { allowUnknownLaserBed: false, allowUnknownLaserThickness: true })).toBe(true);
  });

  it('ranks the least-oversized power higher at equal rate and load', () => {
    expect(fitScore(salvagnini2kW, req())).toBeGreaterThan(fitScore(trumpf10kW, req()));
  });

  it('selects by bed + power and explains it with the table row and machine power', () => {
    const result = selectMachine({ pool: [laser('weak', 0.5, [3050, 1525], 10), ...pool], location: 'USA', machineClass: 'fiber_laser', requirement: req() });
    expect(result.balanced.candidate.machineId).toBe('Salvagnini L3-30 2kW Fiber');
    const why = result.balanced.reasons.join('; ');
    expect(why).toContain('Carbon Steel 8 mm needs ≥ 1 kW (laser cut table, 8 mm row) ≤ 2 kW machine');
    expect(why).toContain('fits 3050×1525 mm bed');
    expect(why).not.toContain('capability assumed');
    expect(result.balanced.capabilityCheck).toMatchObject({ unit: 'kW', value: 1, limit: 2, supported: true });
  });
});

describe('Phase 2 wiring: buildPartRequirements attaches the laser power requirement', () => {
  it('asks the fiber rows for fiber_laser and the CO2 rows for co2_laser, and no other class', async () => {
    const calls: Array<[string | null, number, string]> = [];
    const svc = Object.create(BomItemCostingService.prototype) as BomItemCostingService;
    (svc as any).smLookup = {
      getMinLaserPowerRequirement: async (grade: string | null, t: number, tech: 'fiber' | 'co2') => {
        calls.push([grade, t, tech]);
        return { material: 'Carbon Steel', tableThicknessMm: 2, requiredW: tech === 'fiber' ? 500 : 2000 };
      },
      getDeslagSecPerMmByMachine: async () => ({}),
    };
    (svc as any).machiningLookup = {
      getDeburrParams: async () => ({ linearSpeedMmPerSec: 0, dataFound: false }),
      getDeburrPassesPerEdge: async () => null,
    };
    const requirements = await (svc as any).buildPartRequirements({
      location: 'India', accessToken: 'test-token', family: 'sheet_metal', grade: 'SECC', sheetThicknessMm: 1.6,
      bendCount: 0, flatPatternAreaMm2: 300 * 200, flatLenMm: 300, flatWidMm: 200, bboxXMm: 300, bboxYMm: 200,
      bboxZMm: 1.6, weightKg: 0.5, utsMpa: 270, cutLengthMm: 200, materialShearStrengthMpa: 216,
    });
    expect(requirements.fiber_laser.power).toEqual({ material: 'Carbon Steel', tableThicknessMm: 2, requiredW: 500 });
    expect(requirements.co2_laser.power.requiredW).toBe(2000);
    expect(calls.map((c) => c[2]).sort()).toEqual(['co2', 'fiber']);
    expect(calls.every(([g, t]) => g === 'SECC' && t === 1.6)).toBe(true);
    for (const [cls, r] of Object.entries(requirements)) {
      if (cls !== 'fiber_laser' && cls !== 'co2_laser') expect((r as any).power).toBeUndefined();
      // (the deburring requirement is the Phase 4 kind; it carries no power)
    }
  });
});

// ── Phase 4: Deslag + Manual Deburr on one line, ranked by cost per part ─────
// Real rates: every Deslag machine perimeter_allowance_s_per_mm = 0.01
// (machine_library.csv); Manual Deburr speed 13.6 mm/s is a real tblDeburring
// row, 1 pass (defaultNumDeburrPassesEdge). Burr edge 285.5 mm = the cut
// length of part 830-001720-00.
import { deburrCycleSec, deburrSecPerMm, type DeburrRequirement } from '../../../../../../../modules/bom-items/costing/shared/capability/machine-selection/physics';

describe('deburr line (Phase 4)', () => {
  const req: DeburrRequirement = {
    kind: 'deburr',
    burrEdgeLengthMm: 285.5,
    deslagSecPerMmByMachine: { 'default deslag': 0.01, 'flex - l 1109 s': 0.01 },
    manualDeburr: { secPerMm: 1 / 13.6, source: 'tblDeburring 13.6 mm/s (material code 1.3) × 1 pass' },
  };
  const deslag = (rate: number) => candidate({ machineId: 'deslag', machineName: 'Default Deslag', machineClass: 'deburring', hourlyRate: rate });
  const manual = (rate: number) => candidate({ machineId: 'manual', machineName: 'Default Manual Deburr', machineClass: 'manual_deburr' as any, hourlyRate: rate });

  it('each machine uses its own real time per mm (name match is case-insensitive)', () => {
    expect(deburrSecPerMm({ machineClass: 'deburring', machineName: '  DEFAULT DESLAG ' }, req)?.secPerMm).toBe(0.01);
    expect(deburrCycleSec(deslag(20), req)).toBeCloseTo(2.855, 3);
    expect(deburrCycleSec(manual(14.13), req)).toBeCloseTo(285.5 / 13.6, 3);
  });

  it('a machine with no rate on file is not capable (never a default rate)', () => {
    const unknown = candidate({ machineName: 'Unknown Deslag', machineClass: 'deburring', hourlyRate: 1 });
    expect(deburrSecPerMm(unknown, req)).toBeNull();
    expect(isCapable(unknown, req)).toBe(false);
    expect(isCapable(manual(14.13), { ...req, manualDeburr: null })).toBe(false);
  });

  it('draws from both Deslag and Manual Deburr, recommending the lowest cost per part', () => {
    // Deslag $20/hr x 2.855 s = $0.016; Manual $14.13/hr x 20.99 s = $0.082 -> Deslag
    const r = selectMachine({ pool: [deslag(20), manual(14.13)], location: 'USA', machineClass: 'deburring', requirement: req });
    expect(r.balanced.candidate.machineId).toBe('deslag');
    expect(r.alternatives.map((a) => a.machineId)).toContain('manual');
  });

  it("each family narrows its own machines: machining's virtual manual deburr never sets sheet metal's deslag machines aside", () => {
    const policyOf = selectionPolicyOf([
      { source_version: '2026-03', key: 'usePreferredMachines', value: 'true' },
      { source_version: '2026-03', key: 'preferVirtualMachines', value: 'true' },
    ], [{ key: 'usePreferredMachines', value: 'true' }]);
    const flex = candidate({ machineId: 'flex', machineName: 'Flex - L 1109 S', machineClass: 'deburring', hourlyRate: 15, processGroup: 'Sheet Metal', preferred: false });
    const preferredDeslag = candidate({ machineId: 'deslag', machineName: 'Default Deslag', machineClass: 'deburring', hourlyRate: 20, processGroup: 'Sheet Metal', preferred: true });
    const virtualManual = candidate({ machineId: 'manual', machineName: 'Default Manual Deburr', machineClass: 'manual_deburr' as any, hourlyRate: 14.13, processGroup: 'Machining', preferred: true, virtual: true });
    const r = selectMachine({ pool: [flex, preferredDeslag, virtualManual], location: 'USA', machineClass: 'deburring', requirement: req, policyOf });
    // Sheet metal keeps its preferred deslag machine (Flex is cheaper per part, not preferred); machining keeps its one machine; then the
    // lowest cost per part: Deslag 20 x 2.855 s against Manual 14.13 x 20.99 s.
    expect(r.ranking!.filter((x) => x.inPool).map((x) => x.machineId)).toEqual(['deslag', 'manual']);
    expect(r.balanced.candidate.machineId).toBe('deslag');
    expect(r.steps!.map((x) => [x.rule, x.count])).toEqual([['capable', 3], ['preferred', 2], ['cheapest', 1]]);
    expect(r.steps![2]!.text).toBe('the lowest cost per part (machine hour rate x its time) of those 2');
    expect(r.ranking![0]!.costPerPart).toBeCloseTo((20 * 2.855) / 3600, 6);
    expect(r.cheapest.candidate.machineId).toBe('flex');
  });

  it('always offers Manual Deburr even when every Deslag machine ranks ahead of it', () => {
    const fleet = [1, 2, 3, 4, 5].map((n) => candidate({ machineId: `d${n}`, machineName: 'Default Deslag', machineClass: 'deburring', hourlyRate: 14 + n / 100 }));
    const r = selectMachine({ pool: [...fleet, manual(14.13)], location: 'USA', machineClass: 'deburring', requirement: req });
    expect(r.balanced.candidate.machineClass).toBe('deburring');
    expect(r.alternatives.some((a) => a.machineId === 'manual')).toBe(true);
  });

  it('a cheaper hourly rate does not win when the machine is slower', () => {
    // Deslag $200/hr x 2.855 s = $0.159 > Manual $0.082 -> Manual wins on cost per part
    const r = selectMachine({ pool: [deslag(200), manual(14.13)], location: 'USA', machineClass: 'deburring', requirement: req });
    expect(r.balanced.candidate.machineId).toBe('manual');
  });

  it('a manual pick of Manual Deburr on the deburr line is honoured without a cross-class warning', () => {
    const r = selectMachine({ pool: [deslag(20), manual(14.13)], location: 'USA', machineClass: 'deburring', requirement: req, overrideMachineId: 'manual' });
    expect(r.balanced.candidate.machineId).toBe('manual');
    expect(r.balanced.reasons.join(' ')).toContain('Manually selected');
  });

  it('explains the pick with the arithmetic and the source', () => {
    const r = selectMachine({ pool: [deslag(20)], location: 'USA', machineClass: 'deburring', requirement: req });
    const why = r.balanced.reasons.join('; ');
    expect(why).toContain('285.5 mm burr edge × 0.0100 s/mm');
    expect(why).toContain('perimeter allowance (machine library)');
    expect(why).toContain('= 2.9 s');
  });
});

describe('selectMachine — a molding part that cannot be sized', () => {
  it('says the part cannot be sized for the machines that exist, with the reason, not that none can do it', () => {
    const press = candidate({ machineId: 'p1', machineName: 'Press 1', machineClass: 'injection_molding', hourlyRate: 40, capability: { maxTonnage: 100 } });
    const result = selectMachine({
      pool: [press],
      location: 'USA',
      machineClass: 'injection_molding',
      requirement: {
        kind: 'injection_molding', clampTonnageRequired: null, shotGppsG: null, projectedAreaMm2: 10_000, partLengthMm: 150, partWidthMm: 100,
        clampNotDerivableReason: 'Clamp force not derivable: Generic X has no reference injection pressure / flow length ratio.',
      } as never,
    });
    const reason = result.balanced.reasons[0]!;
    expect(reason).toMatch(/1 machine of this class is in HR Rates for USA, but the part cannot be sized/);
    expect(reason).toMatch(/Generic X has no reference injection pressure/);
    expect(reason).not.toMatch(/can do this part/);
  });

  it('names a shot that cannot be derived the same way', () => {
    const press = candidate({ machineId: 'p1', machineName: 'Press 1', machineClass: 'injection_molding', hourlyRate: 40, capability: { maxTonnage: 100 } });
    const result = selectMachine({
      pool: [press], location: 'USA', machineClass: 'injection_molding',
      requirement: { kind: 'injection_molding', clampTonnageRequired: 50, shotGppsG: null, projectedAreaMm2: 10_000, partLengthMm: 150, partWidthMm: 100, clampNotDerivableReason: null, estimatedToolHeightMm: null } as never,
    });
    expect(result.balanced.reasons[0]).toMatch(/the part cannot be sized for it.*Shot size not derivable/);
  });
});
