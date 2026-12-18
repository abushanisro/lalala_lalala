import {
  DENSEST_METAL_KG_M3,
  MECHANICAL_OPERATIONS,
  USER_DEFINED_OPERATION,
} from './assembly-joints';
import { gap, type CostContext } from '../casting/casting-finishing';
import {
  machineText,
  machineValue,
  type SandMachine,
} from '../casting/sand/sand-machines';
import { type CostedStep, type StepOutcome } from '../casting/sand/sand-steps';
import {
  type CalcSeed,
  type ReferenceCalcRun,
  type ReferenceCalculatorDef,
} from '../shared/calculators/reference-calculator';
import { cell as n, fail, routeKit } from '../shared/calculators/route-kit';
import {
  derivedSeed,
  inputStep,
  resultStep,
  runRef,
  withSeedRef,
} from '../shared/calculators/seed-refs';

import type { AssemblyComponent, AssemblyJoint } from './assembly-joints';
import type { FeatureOp, ProcessLineCost } from '../../dto/cost-breakdown.dto';
import type { SandReference } from '../casting/sand/sand-reference';
import type { DomainCalculatorSpec } from '../shared/calculators/domain-calculator-spec';

export const ASSEMBLY_DOMAIN = 'assembly';
export const ASSEMBLY_PROCESS_GROUP = 'Assembly';

export const ASSEMBLY_PROCESS_CLASS: Readonly<Record<string, string>> = {
  'Pick and Place': 'pick_and_place',
  'Mechanical Assembly': 'mechanical_assembly',
  'Threaded Insert': 'threaded_insert',
  'Lock Bolt': 'lock_bolt',
  Rivet: 'rivet',
  'Manual MIG Welding': 'manual_mig_welding',
  'Robotic MIG Welding': 'robotic_mig_welding',
  'Manual TIG Welding': 'manual_tig_welding',
  'Robotic TIG Welding': 'robotic_tig_welding',
  'Manual Spot Welding': 'manual_spot_welding',
  'Robotic Spot Welding': 'robotic_spot_welding',
  'Electron Beam Welding': 'electron_beam_welding',
  'Laser Welding': 'laser_welding',
  'Ultrasonic Welding': 'assembly_ultrasonic_welding',
  'Adhesive Bonding': 'adhesive_bonding',
  'Fay Sealing': 'fay_sealing',
  'Fillet Sealing': 'fillet_sealing',
  'Cap Sealing': 'cap_sealing',
  'Weld Prep': 'weld_prep',
  'Weld Clean Up': 'weld_clean_up',
};
export const ASSEMBLY_ROUTE_CLASSES: readonly string[] = [
  ...new Set(Object.values(ASSEMBLY_PROCESS_CLASS)),
];

export const ASSEMBLY_ROUTES = [
  { key: 'manual', label: 'Manual assembly' },
  { key: 'robotic', label: 'Robotic welding' },
] as const;
export type AssemblyRouteKey = (typeof ASSEMBLY_ROUTES)[number]['key'];

const ARC_WELDS: Readonly<
  Partial<
    Record<string, { manual: string; robotic: string; kind: 'MIG' | 'TIG' | 'Spot' }>
  >
> = {
  'MIG Welding': {
    manual: 'Manual MIG Welding',
    robotic: 'Robotic MIG Welding',
    kind: 'MIG',
  },
  'TIG Welding': {
    manual: 'Manual TIG Welding',
    robotic: 'Robotic TIG Welding',
    kind: 'TIG',
  },
  'Spot Welding': {
    manual: 'Manual Spot Welding',
    robotic: 'Robotic Spot Welding',
    kind: 'Spot',
  },
};
const SEAM_WELDS = new Set([
  'MIG Welding',
  'TIG Welding',
  'Electron Beam Welding',
  'Laser Welding',
]);

export const CONSUMABLES_CALC = 'Assembly - Weld consumables';
export const BOND_MATERIAL_CALC = 'Assembly - Sealant and adhesive material';
const LOCK_BOLT_HANDLING_ROW = 'Screw Tighten - Manual';
const DFA_TABLE = 'assembly_tblDfaOperationTimes';
const TRAVEL_TABLE = 'tblWeldTravelSpeed_part1';

const r2 = (n: number) => Math.round(n * 100) / 100;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const isGap = (l: ProcessLineCost) => l.physicsGap != null;
const gapReason = (l: ProcessLineCost): string | null =>
  l.physicsGap && 'reason' in l.physicsGap
    ? l.physicsGap.reason
    : l.physicsGap
      ? 'not costed'
      : null;
type Row = Readonly<Record<string, unknown>>;

export interface AssemblyRouteInput {
  ref: SandReference;
  spec: DomainCalculatorSpec;
  calculators: Readonly<Record<string, ReferenceCalculatorDef>>;
  components: readonly AssemblyComponent[];
  joints: readonly AssemblyJoint[];
  assembly: {
    massKg: number | null;
    massRangeKg?: [number, number] | null;
    maxDimensionMm: number | null;
    sizeSource: string;
  };
  machinesByClass: Readonly<Record<string, readonly SandMachine[]>>;
  batchSize: number;
  costContext: CostContext;
  selfId?: string | null;
}

export interface AssemblyJointResult {
  jointId: string;
  process: string;
  cycleSec: number | null;
  consumablesUsd: number;
  reason: string | null;
}

export interface AssemblyRoute {
  key: AssemblyRouteKey;
  label: string;
  lines: ProcessLineCost[];
  joints: AssemblyJointResult[];
  adhesiveKg: number;
  consumablesUsd: number;
  runs: Record<string, ReferenceCalcRun>;
  totalUsd: number | null;
  complete: boolean;
  warnings: string[];
}

export interface AssemblyRouteGap {
  key: AssemblyRouteKey;
  label: string;
  reason: string;
}

function massWords(c: AssemblyComponent): string {
  if (c.massKg != null)
    return `${c.massKg} kg${c.massSource === 'volume' ? `, its volume at the density of ${c.material ?? 'its material'}` : ', its BOM weight'}`;
  return `at most ${c.massAtMostKg} kg: its material is not set, and its ${Math.round(c.volumeMm3 ?? 0).toLocaleString('en-US')} mm³ at the density of tungsten (${DENSEST_METAL_KG_M3.toLocaleString('en-US')} kg/m³, the densest metal) weigh no more`;
}

export function loadRowOfRange(
  ref: SandReference,
  [leastKg, mostKg]: readonly [number, number],
  maxDimensionMm: number,
): Row | null {
  const least = loadRow(ref, leastKg, maxDimensionMm);
  return least && least === loadRow(ref, mostKg, maxDimensionMm) ? least : null;
}

export function loadRow(
  ref: SandReference,
  massKg: number,
  maxDimensionMm: number,
): Row | null {
  const fits = ref
    .table('componentLoadTimes')
    .filter(
      (r) =>
        (n(r, 'Weight (kg)') ?? -1) >= massKg &&
        (n(r, 'Part Max Dimension (mm)') ?? -1) >= maxDimensionMm,
    );
  return (
    [...fits].sort(
      (a, b) =>
        n(a, 'Load Time (s)')! - n(b, 'Load Time (s)')! ||
        n(a, 'Weight (kg)')! - n(b, 'Weight (kg)')! ||
        n(a, 'Part Max Dimension (mm)')! - n(b, 'Part Max Dimension (mm)')!,
    )[0] ?? null
  );
}

export function passesRow(
  ref: SandReference,
  kind: 'MIG' | 'TIG',
  throatMm: number,
): Row | null {
  const rows = ref
    .table('tblNumWeldPasses')
    .filter((r) => r['Weld Process Type'] === kind)
    .sort((a, b) => n(a, 'Max Design Throat (mm)')! - n(b, 'Max Design Throat (mm)')!);
  return (
    [...rows].reverse().find((r) => n(r, 'Max Design Throat (mm)')! < throatMm) ??
    rows[0] ??
    null
  );
}

export function migRow(
  ref: SandReference,
  material: string,
  gas: string,
  passThroatMm: number,
  wireMm: number | null,
): Row | null {
  const rows = ref
    .table(TRAVEL_TABLE)
    .filter((r) => r['Material Type'] === material && r['Gas Type'] === gas);
  const throat = Math.min(
    ...rows
      .map((r) => n(r, 'Throat Thickness (mm)')!)
      .filter((t) => t >= passThroatMm - 1e-9),
  );
  const at = rows.filter((r) => n(r, 'Throat Thickness (mm)') === throat);
  return (
    (wireMm != null
      ? at.find((r) => n(r, 'Wire Diameter (mm)') === wireMm)
      : [...at].sort(
          (a, b) => n(b, 'Wire Diameter (mm)')! - n(a, 'Wire Diameter (mm)')!,
        )[0]) ?? null
  );
}

export function tigRow(
  ref: SandReference,
  material: string,
  passThroatMm: number,
): Row | null {
  const rows = ref
    .table('tblTigWeldingV2')
    .filter(
      (r) =>
        r.Material === material &&
        (n(r, 'Max Throat Thickness (mm)') ?? -1) >= passThroatMm - 1e-9,
    );
  return (
    [...rows].sort(
      (a, b) => n(a, 'Max Throat Thickness (mm)')! - n(b, 'Max Throat Thickness (mm)')!,
    )[0] ?? null
  );
}

export function mechanicalOperationTimes(
  ref: SandReference | null,
): { operation: string; timeS: number | null }[] {
  const rows = ref?.table(DFA_TABLE) ?? [];
  return MECHANICAL_OPERATIONS.map((operation) => ({
    operation,
    timeS:
      n(
        rows.find((r) => r.Operation === operation),
        'Total Time (s)',
      ) ?? null,
  }));
}

export function buildAssemblyRoutes(input: AssemblyRouteInput): {
  routes: AssemblyRoute[];
  gaps: AssemblyRouteGap[];
  missing: string[];
} {
  const { ref, components, batchSize } = input;
  const joints = input.joints.filter((j) => j.enabled);
  if (components.length === 0 && joints.length === 0) {
    return {
      routes: [],
      gaps: [],
      missing: [
        'the assembly has no components and no joints: add its parts under it in the BOM, or its joints in the Cost Guide',
      ],
    };
  }
  const robotic = joints.some((j) => ARC_WELDS[j.process]);
  const gaps: AssemblyRouteGap[] = robotic
    ? []
    : [
        {
          key: 'robotic',
          label: 'Robotic welding',
          reason: 'the assembly has no MIG, TIG or spot weld for a robot to make',
        },
      ];
  const routes = ASSEMBLY_ROUTES.filter((r) => r.key === 'manual' || robotic).map((r) =>
    buildRoute(input, r, joints),
  );
  return { routes, gaps, missing: [] };

  function buildRoute(
    inp: AssemblyRouteInput,
    route: (typeof ASSEMBLY_ROUTES)[number],
    enabled: readonly AssemblyJoint[],
  ): AssemblyRoute {
    const warnings: string[] = [];
    const runs: Record<string, ReferenceCalcRun> = {};
    const { variable, run, seed, lookupSeed, calcOf, timed, step } = routeKit({
      ref,
      spec: inp.spec,
      calculators: inp.calculators,
      machinesByClass: inp.machinesByClass,
      batchSize,
      costContext: inp.costContext,
      domain: ASSEMBLY_DOMAIN,
      domainLabel: 'Assembly',
      processGroup: ASSEMBLY_PROCESS_GROUP,
      processClass: ASSEMBLY_PROCESS_CLASS,
      partName: 'assembly',
    });
    const lines: ProcessLineCost[] = [];
    const jointResults: AssemblyJointResult[] = [];
    const add = (s: CostedStep, ops: FeatureOp[], wholePart = false) => {
      warnings.push(...s.warnings);
      lines.push({
        ...s.line,
        featureBreakdown: ops.map((o) => ({
          ...o,
          timeSec: o.timeSec || r2((s.line.cycleTimeMin ?? 0) * 60),
        })),
        ...(wholePart ? { actsOnWholePart: true } : {}),
      });
    };
    const isSelf = (componentId: string | null) =>
      componentId != null && componentId === inp.selfId;
    const featureRef = (label: string, featureIds: readonly string[]) => ({
      kind: 'features' as const,
      label,
      features: featureIds.map((featureId) => ({ featureId })),
    });
    const nameOf = (id: string | null) =>
      components.find((c) => c.id === id)?.name ?? 'its part';
    const jointSeed = (
      j: AssemblyJoint,
      value: number,
      source: string,
      field: string,
      unit: string | null,
      parts: Array<[string, string | null, number]>,
      formula: string,
    ): CalcSeed =>
      derivedSeed(value, source, `${j.label}: ${field.toLowerCase()}`, [
        inputStep(
          'Joint',
          null,
          `${j.process}${j.operation ? ` (${j.operation})` : ''}`,
          j.source === 'derived'
            ? `derived from the threaded holes of ${nameOf(j.componentId)} (its feature graph)`
            : "the assembly's joint table in the Cost Guide",
        ),
        ...parts.map(([label, u, v]) =>
          inputStep(
            label,
            u,
            v,
            j.source === 'derived'
              ? `${nameOf(j.componentId)}: its threaded holes`
              : `${j.label}: set in the joint table`,
          ),
        ),
        resultStep(field, unit, value, formula),
      ]);
    const factSeed = (
      value: number,
      source: string,
      field: string,
      fact: string,
      why: string,
    ): CalcSeed =>
      derivedSeed(value, source, field, [
        inputStep(fact, null, why, source),
        resultStep(field, null, value, why),
      ]);

    const bands = new Map<Row, AssemblyComponent[]>();
    const unloadable: AssemblyComponent[] = [];
    for (const c of components) {
      const row =
        c.maxDimensionMm == null
          ? null
          : c.massKg != null
            ? loadRow(ref, c.massKg, c.maxDimensionMm)
            : c.massAtMostKg != null
              ? loadRowOfRange(ref, [0, c.massAtMostKg], c.maxDimensionMm)
              : null;
      if (!row) unloadable.push(c);
      else bands.set(row, [...(bands.get(row) ?? []), c]);
    }
    const componentOp = (c: AssemblyComponent, sec = 0): FeatureOp => ({
      name: `${c.name} ×${c.quantity}`,
      featureType: 'AssemblyComponent',
      timeSec: sec,
      count: c.quantity,
      featureIds: [c.id],
      componentIds: [c.id],
    });
    for (const [row, group] of bands) {
      const quantity = group.reduce((s, c) => s + c.quantity, 0);
      const loadSeed = lookupSeed('componentLoadTimes', row, 'Load Time (s)', [
        'Equipment',
        'Weight (kg)',
        'Part Max Dimension (mm)',
      ]);
      const quantitySource = `${quantity} component instance(s) up to ${String(row['Weight (kg)'])} kg and ${String(row['Part Max Dimension (mm)'])} mm (${group.map((c) => `${c.name}: ${massWords(c)}`).join('; ')})`;
      const s = step(
        'Pick and Place',
        (m) =>
          timed(
            'Pick and Place',
            m,
            {
              quantity:
                group.length === 1 && isSelf(group[0]!.id)
                  ? {
                      value: quantity,
                      source: quantitySource,
                      ref: { kind: 'cad' as const, evidence: 'part_volume' as const },
                    }
                  : derivedSeed(
                      quantity,
                      quantitySource,
                      `Components up to ${String(row['Weight (kg)'])} kg and ${String(row['Part Max Dimension (mm)'])} mm`,
                      [
                        ...group.map((c) =>
                          inputStep(
                            c.name,
                            null,
                            c.quantity,
                            `BOM: its quantity under the assembly (${massWords(c)}; ${c.maxDimensionMm} mm, its bounding box)`,
                          ),
                        ),
                        resultStep(
                          'Quantity',
                          null,
                          quantity,
                          'the sum of their quantities',
                        ),
                      ],
                    ),
              unload_time_s: factSeed(
                0,
                'components are loaded; the finished assembly is unloaded on its own line',
                'Unload Time',
                'Unloaded',
                'the finished assembly is unloaded once, on its own Pick and Place line',
              ),
            },
            { 'componentLoadTimes.Load Time (s)': loadSeed },
          ),
        ['Any pick and place station'],
      );
      const each =
        (n(row, 'Load Time (s)') ?? 0) *
        (ref.number('handlingMultiplier') ?? 1) *
        (ref.number('cycleTimeAdjustmentFactor') ?? 1);
      add(
        s,
        group.map((c) => componentOp(c, r2(each * c.quantity))),
        group.length === 1 && isSelf(group[0]!.id),
      );
    }
    if (unloadable.length) {
      const noMass = (c: AssemblyComponent) =>
        c.volumeMm3 != null
          ? `its weight: set its material (its ${Math.round(c.volumeMm3).toLocaleString('en-US')} mm³ at the material's density gives it) or its weight in the BOM`
          : 'its weight: set it in the BOM, or its material and analyse its model';
      const why = unloadable.map(
        (c) =>
          `${c.name}: ${c.massKg == null ? noMass(c) : c.maxDimensionMm == null ? 'its size (its bounding box)' : `${c.massKg} kg and ${c.maxDimensionMm} mm are beyond componentLoadTimes`}`,
      );
      lines.push({
        ...gap(
          'Pick and Place',
          ASSEMBLY_PROCESS_GROUP,
          ASSEMBLY_PROCESS_CLASS['Pick and Place'],
          `the load time of ${why.join('; ')}`,
        ),
        featureBreakdown: unloadable.map((c) => componentOp(c)),
      });
    }
    if (components.length) {
      const a = inp.assembly;
      const row =
        a.maxDimensionMm == null
          ? null
          : a.massKg != null
            ? loadRow(ref, a.massKg, a.maxDimensionMm)
            : a.massRangeKg
              ? loadRowOfRange(ref, a.massRangeKg, a.maxDimensionMm)
              : null;
      const unloadOp: FeatureOp = {
        name: 'Finished assembly ×1',
        featureType: 'Assembly',
        timeSec: 0,
        count: 1,
      };
      if (!row) {
        lines.push({
          ...gap(
            'Pick and Place',
            ASSEMBLY_PROCESS_GROUP,
            ASSEMBLY_PROCESS_CLASS['Pick and Place'],
            a.massKg == null
              ? 'the unload time of the finished assembly: a component has no weight'
              : `the unload time of the ${r3(a.massKg)} kg, ${r2(a.maxDimensionMm ?? 0)} mm assembly: componentLoadTimes has no row for it`,
          ),
          featureBreakdown: [unloadOp],
        });
      } else {
        const s = step(
          'Pick and Place',
          (m) =>
            timed(
              'Pick and Place',
              m,
              {
                quantity: factSeed(
                  0,
                  'the finished assembly: nothing loaded',
                  'Quantity',
                  'Loaded',
                  'nothing: this line unloads the finished assembly, its components are loaded on their own lines',
                ),
                unload_time_s: (() => {
                  const u = lookupSeed('componentLoadTimes', row, 'Unload Time (s)', [
                    'Equipment',
                    'Weight (kg)',
                    'Part Max Dimension (mm)',
                  ]);
                  const mass =
                    a.massKg != null
                      ? `${r3(a.massKg)} kg`
                      : `${r3(a.massRangeKg![0])} to ${r3(a.massRangeKg![1])} kg (components with no material are counted from nothing up to their volume at the density of tungsten)`;
                  return (
                    u && {
                      ...u,
                      source: `${u.source}, for the finished assembly: ${mass}, ${a.sizeSource}`,
                    }
                  );
                })(),
              },
              {
                'componentLoadTimes.Load Time (s)': lookupSeed(
                  'componentLoadTimes',
                  row,
                  'Load Time (s)',
                  ['Equipment', 'Weight (kg)', 'Part Max Dimension (mm)'],
                ),
              },
            ),
          ['Any pick and place station'],
        );
        add(s, [unloadOp], components.length === 1 && isSelf(components[0]!.id));
      }
    }

    const dfa = (op: string) => ref.table(DFA_TABLE).find((r) => r.Operation === op);
    const defaultText = (name: string, fallback: string) => ref.text(name) ?? fallback;
    let adhesiveKg = 0;
    let consumablesUsd = 0;
    for (const j of enabled) {
      const process = ARC_WELDS[j.process]?.[route.key] ?? j.process;
      const jointOp: FeatureOp = {
        name: j.label,
        featureType: j.source === 'derived' ? 'AssemblyJointDerived' : 'AssemblyJoint',
        timeSec: 0,
        count: j.count,
        featureIds: j.featureIds,
        ...(j.componentId ? { componentIds: [j.componentId] } : {}),
      };
      const countSource = `${j.count} on the joint (${j.source === 'derived' ? 'from the threaded holes of its part' : 'the joint table'})`;
      const count: CalcSeed =
        isSelf(j.componentId) && j.featureIds.length > 0
          ? {
              value: j.count,
              source: countSource,
              ref: featureRef(j.label, j.featureIds),
            }
          : jointSeed(
              j,
              j.count,
              countSource,
              'Joints',
              null,
              [['Count', null, j.count]],
              '{Count}',
            );
      const onJoint = (
        field: string,
        unit: string,
        value: number,
        source: string,
        label: string,
      ) => jointSeed(j, value, source, field, unit, [[label, unit, value]], `{${label}}`);
      const perJoint = (
        field: string,
        unit: string,
        per: number,
        source: string,
        label: string,
      ) =>
        jointSeed(
          j,
          per * j.count,
          source,
          field,
          unit,
          [
            ['Count', null, j.count],
            [label, unit, per],
          ],
          `{Count} * {${label}}`,
        );
      const problems: string[] = [];
      const need = (what: string, v: number | null): boolean => {
        if (v != null && v > 0) return true;
        problems.push(`${j.label}: its ${what}`);
        return false;
      };
      let evaluate: ((m: SandMachine) => StepOutcome) | null = null;
      const criteria: string[] = [];

      if (j.process === 'Mechanical Assembly') {
        const op = j.operation ?? 'Screw Tighten - Manual';
        const row = dfa(op);
        const time =
          j.timeS != null
            ? onJoint(
                'Operation Time',
                's',
                j.timeS,
                `${op}: the time set on the joint (s)`,
                'Time per joint',
              )
            : lookupSeed(DFA_TABLE, row, 'Total Time (s)', ['Operation']);
        if (!time)
          problems.push(
            op === USER_DEFINED_OPERATION
              ? `${j.label}: its time per joint (an operation of your own has no table time)`
              : `${j.label}: ${op} has no verified DFA time in ${DFA_TABLE}: enter its time per joint`,
          );
        else
          evaluate = (m) =>
            timed(process, m, { joint_count: count, operation_time_s: time });
        criteria.push('Any assembly bench');
      } else if (j.process === 'Threaded Insert' || j.process === 'Cap Sealing') {
        evaluate = (m) => timed(process, m, { joint_count: count });
        criteria.push(
          j.process === 'Threaded Insert'
            ? 'An insert time'
            : 'An application time per cap',
        );
      } else if (j.process === 'Lock Bolt') {
        evaluate = (m) =>
          timed(
            process,
            m,
            { joint_count: count },
            {
              [`${DFA_TABLE}.Handling Time (s)`]: lookupSeed(
                DFA_TABLE,
                dfa(LOCK_BOLT_HANDLING_ROW),
                'Handling Time (s)',
                ['Operation'],
              ),
            },
          );
        criteria.push('A lock speed');
      } else if (j.process === 'Rivet') {
        if (j.timeS == null)
          problems.push(
            `${j.label}: a rivet's time: memory/Assembly's rivet machine and the DFA baseline give none, enter it on the joint`,
          );
        else
          evaluate = (m) =>
            timed(process, m, {
              joint_count: count,
              operation_time_s: onJoint(
                'Operation Time',
                's',
                j.timeS!,
                'the time set on the joint (s)',
                'Time per joint',
              ),
            });
        criteria.push('Any riveting station');
      } else if (j.process === 'MIG Welding' || j.process === 'TIG Welding') {
        const kind: 'MIG' | 'TIG' = j.process === 'MIG Welding' ? 'MIG' : 'TIG';
        const material =
          j.weldMaterial ??
          defaultText(
            kind === 'MIG'
              ? 'defaultMIGWeldingMaterialType'
              : 'defaultTIGWeldingMaterialType',
            'Steel',
          );
        const gas =
          j.gas ??
          defaultText(
            kind === 'MIG' ? 'defaultMigWeldingGasType' : 'defaultTigWeldingGasType',
            'Argon',
          );
        const position =
          j.position ?? defaultText('defaultWeldingAssemblyPosition', 'Flat');
        if (need('weld length', j.lengthMm) && need('throat', j.throatMm)) {
          const passes = passesRow(ref, kind, j.throatMm!);
          const p = n(passes ?? undefined, 'Num Passes');
          const passThroat = p ? j.throatMm! / p : j.throatMm!;
          const speedRow =
            kind === 'MIG'
              ? migRow(ref, material, gas, passThroat, j.wireDiameterMm)
              : tigRow(ref, material, passThroat);
          const positionFactor =
            kind === 'TIG'
              ? position === 'Horizontal'
                ? ref.number('tigWeldHorizontalSpeedMultiplier')
                : position === 'Overhead'
                  ? ref.number('tigWeldOverheadSpeedMultiplier')
                  : 1
              : 1;
          const densityRow = ref
            .table('tblTigWeldingV2')
            .find((r) => r.Material === material);
          if (!p) problems.push(`${j.label}: tblNumWeldPasses has no ${kind} row`);
          else if (!speedRow)
            problems.push(
              `${j.label}: ${kind === 'MIG' ? TRAVEL_TABLE : 'tblTigWeldingV2'} has no ${material}${kind === 'MIG' ? ` / ${gas}` : ''} row for a ${r2(passThroat)} mm pass`,
            );
          else if (positionFactor == null)
            problems.push(
              `${j.label}: the TIG speed multiplier for the ${position} position`,
            );
          else {
            const speed = n(speedRow, 'Travel Speed (mm / s)')! * positionFactor;
            const table = kind === 'MIG' ? TRAVEL_TABLE : 'tblTigWeldingV2';
            const speedSeed: CalcSeed = {
              ...lookupSeed(
                table,
                speedRow,
                'Travel Speed (mm / s)',
                kind === 'MIG'
                  ? [
                      'Material Type',
                      'Gas Type',
                      'Throat Thickness (mm)',
                      'Wire Diameter (mm)',
                    ]
                  : ['Material', 'Max Throat Thickness (mm)'],
              )!,
              value: speed,
              ...(positionFactor !== 1
                ? {
                    source: `${table} travel speed x ${positionFactor} for a ${position.toLowerCase()} weld`,
                  }
                : {}),
            };
            const length = j.lengthMm! * j.count;
            const engine = {
              weld_length_mm: perJoint(
                'Weld Length',
                'mm',
                j.lengthMm!,
                `${j.count} x ${j.lengthMm} mm of weld`,
                'Length per weld',
              ),
              weld_count: count,
              travel_speed_mm_s: speedSeed,
              efficiency:
                route.key === 'robotic'
                  ? factSeed(
                      1,
                      'a robot: efficiency 1',
                      'Efficiency',
                      'Welded by',
                      "a robot: it welds at its programmed speed, no operator efficiency (weldingEfficiencyFactor is the manual welder's)",
                    )
                  : (variable('weldingEfficiencyFactor') ?? undefined),
            };
            const passesSeed = lookupSeed('tblNumWeldPasses', passes, 'Num Passes', [
              'Weld Process Type',
              'Max Design Throat (mm)',
            ]);
            const spray =
              kind === 'MIG' &&
              ref.text('weldAntiSpatterSprayEnabled')?.toLowerCase() === 'true'
                ? [...ref.table('tblWeldAntiSpatterSpray')].sort(
                    (a, b) =>
                      n(a, 'Spray Cost (USD)')! /
                        (n(a, 'Volume (mL)')! * n(a, 'Relative Density (g / cm^3)')!) -
                      n(b, 'Spray Cost (USD)')! /
                        (n(b, 'Volume (mL)')! * n(b, 'Relative Density (g / cm^3)')!),
                  )[0]
                : ref.table('tblWeldAntiSpatterSpray')[0];
            const sprayOn =
              kind === 'MIG' &&
              ref.text('weldAntiSpatterSprayEnabled')?.toLowerCase() === 'true';
            evaluate = (m) => {
              const t = timed(process, m, engine, {
                'tblNumWeldPasses.Num Passes': passesSeed,
              });
              if (!t.ok) return t;
              const machineDensity =
                material === 'Steel' ? machineValue(m, 'weld_density_kg_per_m3') : null;
              const density: CalcSeed | undefined =
                machineDensity != null
                  ? {
                      value: machineDensity,
                      source: `machine ${m.name}: weld_density_kg_per_m3 (a steel weld)`,
                      ref: {
                        kind: 'machine',
                        machineId: m.id,
                        machineName: m.name,
                        machineClass: m.machineClass,
                        location: m.location,
                        column: 'weld_density_kg_per_m3',
                      },
                    }
                  : lookupSeed(
                      'tblTigWeldingV2',
                      densityRow,
                      'Material Density (kg / mm^3)',
                      ['Material'],
                    );
              const feed: CalcSeed | undefined =
                kind === 'MIG'
                  ? lookupSeed(TRAVEL_TABLE, speedRow, 'Wire Feed Speed (mm / s)', [
                      'Material Type',
                      'Gas Type',
                      'Throat Thickness (mm)',
                      'Wire Diameter (mm)',
                    ])
                  : machineValue(m, 'wire_feed_rate_mm_per_s') != null
                    ? {
                        value: machineValue(m, 'wire_feed_rate_mm_per_s')!,
                        source: `machine ${m.name}: wire_feed_rate_mm_per_s`,
                        ref: {
                          kind: 'machine',
                          machineId: m.id,
                          machineName: m.name,
                          machineClass: m.machineClass,
                          location: m.location,
                          column: 'wire_feed_rate_mm_per_s',
                        },
                      }
                    : undefined;
              const gasMultiplier =
                kind === 'TIG'
                  ? gas === 'Argon CO2 Mix'
                    ? ref.number('tigWeldArgonMixGasCostMultiplier')
                    : gas === 'Hydrogen'
                      ? ref.number('tigWeldHydrogenGasCostMultiplier')
                      : 1
                  : 1;
              const gasRow = lookupSeed(
                table,
                speedRow,
                'Gas Cost (USD / hr)',
                kind === 'MIG'
                  ? [
                      'Material Type',
                      'Gas Type',
                      'Throat Thickness (mm)',
                      'Wire Diameter (mm)',
                    ]
                  : ['Material', 'Max Throat Thickness (mm)'],
              );
              const sprayLookups = Object.fromEntries(
                [
                  'Spray Cost (USD)',
                  'Volume (mL)',
                  'Discharge Rate (g / s)',
                  'Relative Density (g / cm^3)',
                  'Spray Time Per Weld Length (s)',
                ].map((c) => [
                  `tblWeldAntiSpatterSpray.${c}`,
                  lookupSeed('tblWeldAntiSpatterSpray', spray, c, ['Spray Name']),
                ]),
              );
              const c = run(
                CONSUMABLES_CALC,
                m,
                {
                  arc_time_s: withSeedRef(
                    seed(t.run.outputs['Arc Time'], `the arc time (${calcOf(process)})`),
                    runRef(calcOf(process), t.run),
                  ),
                  weld_length_mm: engine.weld_length_mm,
                  wire_feed_speed_mm_s: feed,
                  wire_diameter_mm: lookupSeed(
                    table,
                    speedRow,
                    kind === 'MIG' ? 'Wire Diameter (mm)' : 'Filler Rod Diameter (mm)',
                    kind === 'MIG'
                      ? [
                          'Material Type',
                          'Gas Type',
                          'Throat Thickness (mm)',
                          'Wire Diameter (mm)',
                        ]
                      : ['Material', 'Max Throat Thickness (mm)'],
                  ),
                  weld_density_kg_m3: density,
                  gas_cost_usd_hr:
                    gasRow && gasMultiplier != null
                      ? {
                          ...gasRow,
                          value: gasRow.value * gasMultiplier,
                          ...(gasMultiplier !== 1
                            ? { source: `${gasRow.source} x ${gasMultiplier} for ${gas}` }
                            : {}),
                        }
                      : undefined,
                  spray_on:
                    kind === 'TIG'
                      ? factSeed(
                          0,
                          'no anti-spatter spray on a TIG weld',
                          'Spray On',
                          'Weld',
                          'a TIG weld spatters no filler wire: no anti-spatter spray',
                        )
                      : {
                          value: sprayOn ? 1 : 0,
                          source: sprayOn
                            ? `weldAntiSpatterSprayEnabled: ${String(spray?.['Spray Name'])}, the cheapest per gram`
                            : 'weldAntiSpatterSprayEnabled is off',
                          ref: {
                            kind: 'variable',
                            domain: ASSEMBLY_DOMAIN,
                            name: 'weldAntiSpatterSprayEnabled',
                          },
                        },
                },
                sprayLookups,
              );
              if ('reasons' in c) return fail(...c.reasons);
              runs[`${j.id} consumables`] = c.run;
              return { ...t, materialCostUsd: c.sec };
            };
            criteria.push(
              `A ${kind} welder (arc time standard, tacks, gun times${route.key === 'robotic' ? ', programming and weld heads' : ''}) and its wire cost`,
            );
          }
        }
      } else if (j.process === 'Spot Welding') {
        evaluate = (m) =>
          timed(process, m, {
            weld_count: jointSeed(
              j,
              j.count,
              `${j.count} spot welds`,
              'Spots',
              null,
              [['Spot welds', null, j.count]],
              '{Spot welds}',
            ),
          });
        criteria.push('A spot weld time and gun placement');
      } else if (j.process === 'Electron Beam Welding' || j.process === 'Laser Welding') {
        const ebw = j.process === 'Electron Beam Welding';
        const maxDepth = ref.number(ebw ? 'EBWMaximumWeldDepth' : 'LWMaximumWeldDepth');
        if (
          need('weld length', j.lengthMm) &&
          need('penetration (weld depth)', j.depthMm)
        ) {
          if (maxDepth != null && j.depthMm! > maxDepth)
            problems.push(
              `${j.label}: a ${j.depthMm} mm penetration is deeper than ${ebw ? 'EBWMaximumWeldDepth' : 'LWMaximumWeldDepth'} (${maxDepth} mm)`,
            );
          else {
            const { maxDimensionMm: size, massKg: mass } = inp.assembly;
            evaluate = (m) => {
              if (ebw) {
                const chamber = [
                  'working_length_mm',
                  'working_width_mm',
                  'working_height_mm',
                ].map((k) => machineValue(m, k));
                if (chamber.some((d) => d == null || !(d > 0)))
                  return fail(`machine ${m.name}: working chamber size`);
                const longest = Math.max(...(chamber as number[]));
                if (size != null && size > longest)
                  return fail(
                    `the assembly is ${size} mm long, its chamber takes ${longest} mm`,
                  );
                const maxKg = machineValue(m, 'max_weight_kg');
                if (mass != null && maxKg != null && maxKg > 0 && mass > maxKg)
                  return fail(`the assembly weighs ${mass} kg, it carries ${maxKg} kg`);
              }
              return timed(process, m, {
                weld_length_mm: perJoint(
                  'Weld Length',
                  'mm',
                  j.lengthMm!,
                  `${j.count} x ${j.lengthMm} mm of weld`,
                  'Length per weld',
                ),
                weld_depth_mm: onJoint(
                  'Weld Depth',
                  'mm',
                  j.depthMm!,
                  'the penetration set on the joint (mm)',
                  'Penetration',
                ),
                weld_count: count,
              });
            };
            criteria.push(
              `A beam power and maximum speed${ebw ? ', pump and vent times' : ''}`,
            );
            if (ebw)
              criteria.push(
                size != null
                  ? `A chamber that takes the ${size} mm assembly${mass != null ? ` and carries its ${mass} kg` : ''}`
                  : 'Its chamber is not checked: the size of the assembly is not known',
              );
            warnings.push(
              `${j.label}: the ${ebw ? 'electron beam' : 'laser'} weld speed rule is unverified (memory/Assembly gives the factors, not how they combine).`,
            );
          }
        }
      } else if (j.process === 'Ultrasonic Welding') {
        const type = j.operation ?? 'weld';
        const variableName =
          type === 'stake'
            ? 'defaultUltrasonicStakeTime'
            : type === 'insertion'
              ? 'defaultUltrasonicInsertionTime'
              : 'defaultUltrasonicWeldTime';
        const maxLength = ref.number('maxUltrasonicAllowableLength');
        const time = variable(variableName);
        if (j.lengthMm != null && maxLength != null && j.lengthMm > maxLength)
          problems.push(
            `${j.label}: a ${j.lengthMm} mm joint is longer than maxUltrasonicAllowableLength (${maxLength} mm)`,
          );
        else if (!time) problems.push(`${j.label}: Assembly variable ${variableName}`);
        else {
          const size = inp.assembly.maxDimensionMm;
          evaluate = (m) => {
            const rotary = machineText(m, 'table_configuration') === 'rotary';
            const table = rotary
              ? machineValue(m, 'max_table_diameter_mm')
              : Math.max(
                  machineValue(m, 'max_bench_table_length_mm') ?? 0,
                  machineValue(m, 'max_bench_table_width_mm') ?? 0,
                );
            if (table == null || !(table > 0))
              return fail(`machine ${m.name}: table size`);
            if (size != null && size > table)
              return fail(
                `the assembly is ${size} mm long, its ${rotary ? 'rotary' : 'bench'} table takes ${table} mm`,
              );
            return timed(process, m, { joint_count: count, ultrasonic_time_s: time });
          };
          criteria.push(
            size != null
              ? `A table that takes the ${size} mm assembly (a rotary table's diameter, a bench table's longer side)`
              : 'Its table is not checked: the size of the assembly is not known',
          );
        }
        criteria.push('An ultrasonic welder');
      } else if (j.process === 'Adhesive Bonding' || j.process === 'Fay Sealing') {
        if (need('bonded or sealed area', j.areaMm2)) {
          const area = perJoint(
            j.process === 'Adhesive Bonding' ? 'Bond Area' : 'Seal Area',
            'mm²',
            j.areaMm2!,
            `${j.count} x ${j.areaMm2} mm² faying area`,
            'Faying area per joint',
          );
          if (j.process === 'Adhesive Bonding') {
            const mass = run(BOND_MATERIAL_CALC, null, {
              bond_area_mm2: area,
              sealant_volume_mm3: factSeed(
                0,
                'no sealant on a bonded joint',
                'Sealant Volume',
                'Joint',
                'a bonded joint: adhesive, no sealant',
              ),
            });
            if ('run' in mass) {
              adhesiveKg += mass.sec;
              runs[`${j.id} adhesive`] = mass.run;
            }
            evaluate = (m) => timed(process, m, { bond_area_mm2: area });
          } else evaluate = (m) => timed(process, m, { seal_area_mm2: area });
          criteria.push('An application rate (m²/min)');
        }
      } else if (j.process === 'Fillet Sealing') {
        if (need('bead length', j.lengthMm)) {
          evaluate = (m) =>
            timed(process, m, {
              bead_length_mm: perJoint(
                'Bead Length',
                'mm',
                j.lengthMm!,
                `${j.count} x ${j.lengthMm} mm of bead`,
                'Bead per joint',
              ),
            });
          criteria.push('An application rate (s/mm)');
        }
      }

      if (!evaluate) {
        const reason = problems.join('; ') || `${j.label}: not costed`;
        lines.push({
          ...gap(
            process,
            ASSEMBLY_PROCESS_GROUP,
            ASSEMBLY_PROCESS_CLASS[process] ?? 'assembly',
            reason,
          ),
          featureBreakdown: [jointOp],
        });
        jointResults.push({
          jointId: j.id,
          process,
          cycleSec: null,
          consumablesUsd: 0,
          reason,
        });
        continue;
      }
      const s = step(process, evaluate, criteria);
      add(s, [jointOp]);
      const consumables = s.outcome?.materialCostUsd ?? 0;
      consumablesUsd += consumables;
      jointResults.push({
        jointId: j.id,
        process,
        cycleSec: s.outcome ? r2(s.outcome.sec) : null,
        consumablesUsd: r3(consumables),
        reason: gapReason(s.line),
      });

      if (SEAM_WELDS.has(j.process) && j.lengthMm != null) {
        const length = perJoint(
          'Weld Length',
          'mm',
          j.lengthMm,
          `${j.count} x ${j.lengthMm} mm of weld`,
          'Length per weld',
        );
        if (j.prep)
          add(
            step('Weld Prep', (m) => timed('Weld Prep', m, { weld_length_mm: length }), [
              'Grinding and wire brushing speeds',
            ]),
            [{ ...jointOp, name: `${j.label}: edges prepared` }],
          );
        if (j.cleanUp)
          add(
            step(
              'Weld Clean Up',
              (m) => timed('Weld Clean Up', m, { weld_length_mm: length }),
              ['A grinding speed'],
            ),
            [{ ...jointOp, name: `${j.label}: ground clean` }],
          );
      }
    }
    if (adhesiveKg > 0)
      warnings.push(
        `The bonded joints take ${r3(adhesiveKg)} kg of adhesive: memory/Assembly gives no adhesive price, so it is not charged.`,
      );

    const setUp = new Set<string>();
    const shared = lines.map((l) => {
      const id = l.mhrId ?? null;
      if (!id || isGap(l) || !(l.setupCost > 0)) return l;
      if (!setUp.has(id)) {
        setUp.add(id);
        return l;
      }
      return { ...l, setupCost: 0, totalCost: l.runCost, setupTimeMin: 0 };
    });
    if (shared.some((l, i) => l !== lines[i]))
      warnings.push(
        'A machine used for several lines is set up once per batch: its setup is on its first line only.',
      );
    const complete = !shared.some(isGap);
    return {
      key: route.key,
      label: route.label,
      lines: shared,
      joints: jointResults,
      adhesiveKg: r3(adhesiveKg),
      consumablesUsd: r3(consumablesUsd),
      runs,
      totalUsd: complete ? r2(shared.reduce((s, l) => s + l.totalCost, 0)) : null,
      complete,
      warnings,
    };
  }
}

export function chooseAssemblyRoute(
  routes: readonly AssemblyRoute[],
  gaps: readonly AssemblyRouteGap[],
  chosen: AssemblyRouteKey | null,
): { route: AssemblyRoute | null; note: string | null } {
  if (routes.length === 0) return { route: null, note: null };
  const money = (v: number) => `${v.toFixed(2)} USD`;
  const said = (r: AssemblyRoute) =>
    r.complete
      ? `${r.label} ${money(r.totalUsd!)}`
      : `${r.label} incomplete (${[...new Set(r.lines.filter(isGap).map((l) => l.process))].join(', ')})`;
  const others = (pick: AssemblyRoute) =>
    [
      ...routes.filter((r) => r !== pick).map(said),
      ...gaps.map((g) => `${g.label} not a route for this assembly (${g.reason})`),
    ].join('; ');
  const user = chosen ? routes.find((r) => r.key === chosen) : undefined;
  if (user)
    return {
      route: user,
      note: `Assembly: ${user.label} is set in the Cost Guide.${others(user) ? ` ${others(user)}.` : ''}`,
    };
  const complete = routes
    .filter((r) => r.complete)
    .sort((a, b) => a.totalUsd! - b.totalUsd!);
  const pick =
    complete[0] ??
    [...routes].sort(
      (a, b) => a.lines.filter(isGap).length - b.lines.filter(isGap).length,
    )[0];
  const why = complete[0]
    ? 'the cheapest complete route (its own work per assembly)'
    : 'no route is complete: the one with the fewest gaps';
  return {
    route: pick,
    note: `Assembly: ${pick.label} is quoted${pick.complete ? ` (${money(pick.totalUsd!)} per assembly)` : ''}, ${why}.${others(pick) ? ` ${others(pick)}.` : ''}`,
  };
}
