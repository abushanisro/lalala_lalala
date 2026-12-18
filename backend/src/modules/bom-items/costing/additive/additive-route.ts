import type { FeatureOp, ProcessLineCost } from '../../dto/cost-breakdown.dto';
import type { CadEvidenceKey } from '../shared/cad-evidence';
import type { DomainCalculatorSpec } from '../shared/calculators/domain-calculator-spec';
import {
  runReferenceCalculator,
  type CalcSeed,
  type ReferenceCalcRun,
  type ReferenceCalculatorDef,
} from '../shared/calculators/reference-calculator';
import {
  batchSizeSeed,
  derivedSeed,
  inputStep,
  resultStep,
  runRef,
  seedStep,
  withSeedRef,
} from '../shared/calculators/seed-refs';
import type { CostContext } from '../casting/casting-finishing';
import { machineValue, type SandMachine } from '../casting/sand/sand-machines';
import type { SandReference } from '../casting/sand/sand-reference';
import {
  seedsFor,
  type SeedProvider,
  type SeedProviders,
} from '../casting/sand/sand-seeds';
import {
  selectAndCost,
  type CostedStep,
  type StepOutcome,
} from '../casting/sand/sand-steps';
import type {
  AdditiveDomain,
  AdditiveRouteDef,
  AdditiveRouteKey,
} from './additive-domain';
import { CLEANING_RULES, type CleaningFeature } from './feature-cleaning';

export type { AdditiveRouteKey } from './additive-domain';

export const BUILD_AXES = ['+z', '-z', '+x', '-x', '+y', '-y'] as const;
export type BuildAxis = (typeof BUILD_AXES)[number];
const DEFAULT_SELF_SUPPORTING_DEG = 45;

const r2 = (n: number) => Math.round(n * 100) / 100;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const fail = (...reasons: string[]): StepOutcome => ({ ok: false, reasons });
const isGap = (l: ProcessLineCost) => l.physicsGap != null;
type Row = Readonly<Record<string, unknown>>;

export interface BuildCandidate {
  buildHeightMm: number;
  footprintMm: readonly [number, number];
  byAngle: Readonly<
    Record<
      string,
      {
        overhangAreaMm2: number;
        overhangProjectedAreaMm2: number;
        supportVolumeMm3: number;
        plateContactAreaMm2: number;
        overhangRegions: number;
      }
    >
  >;
}

export interface AdditivePart {
  partVolumeMm3: number;
  surfaceAreaMm2: number;
  measuredAxis: BuildAxis;
  candidates: Readonly<Partial<Record<BuildAxis, BuildCandidate>>>;
  cleaningFeatures: readonly CleaningFeature[] | null;
}

export interface AdditiveMaterial {
  id: string;
  name: string;
  grade: string;
  materialType: string | null;
  process: string | null;
  densityKgM3: number | null;
  costPerKgUsd: number | null;
  tappedDensityKgM3: number | null;
  maxPowderCycles: number | null;
  recycleFraction: number | null;
}

export interface AdditiveScenario {
  batchSize: number;
  route: AdditiveRouteKey | null;
  buildAxis: BuildAxis | null;
}

export interface AdditiveRouteInput {
  domain: AdditiveDomain;
  ref: SandReference;
  spec: DomainCalculatorSpec;
  calculators: Readonly<Record<string, ReferenceCalculatorDef>>;
  material: AdditiveMaterial;
  part: AdditivePart;
  machinesByClass: Readonly<Record<string, readonly SandMachine[]>>;
  scenario: AdditiveScenario;
  costContext: CostContext;
}

export interface AdditiveBuild {
  axis: BuildAxis;
  source: 'engineer' | 'least_support';
  selfSupportingDeg: number;
  candidate: BuildCandidate;
}

export interface CleanedFeature {
  id: string;
  type: CleaningFeature['type'];
  label: string;
  size: number;
  measure: 'diameter' | 'volume';
  depthMm: number;
  timeSec: number;
}

export interface AdditiveRoute {
  key: AdditiveRouteKey;
  label: string;
  build: AdditiveBuild;
  lines: ProcessLineCost[];
  material: {
    costUsd: number;
    massKg: number;
    partKg: number;
    supportVolumeMm3: number;
    runs: Record<string, ReferenceCalcRun>;
  };
  partsPerBuild: number | null;
  layers: number | null;
  cleaned: CleanedFeature[];
  totalUsd: number | null;
  complete: boolean;
  warnings: string[];
}

export interface AdditiveRouteGap {
  key: AdditiveRouteKey;
  label: string;
  reason: string;
}

export function selfSupportingAngle(
  ref: SandReference,
  materialType: string | null,
): { deg: number; source: string } {
  const row = ref
    .table('tblSelfSupportingAngles')
    .find(
      (r) =>
        String(r['Material Type'] ?? '').toLowerCase() ===
        (materialType ?? '').toLowerCase(),
    );
  const deg = Number(row?.['Min Self Supporting Angle (deg)']);
  return Number.isFinite(deg) && deg > 0
    ? { deg, source: `tblSelfSupportingAngles (${materialType})` }
    : {
        deg: DEFAULT_SELF_SUPPORTING_DEG,
        source: `${DEFAULT_SELF_SUPPORTING_DEG} degrees: tblSelfSupportingAngles lists no ${materialType ?? 'material type'}`,
      };
}

export function chooseBuild(
  part: AdditivePart,
  angleDeg: number,
  forced: BuildAxis | null,
): AdditiveBuild | null {
  const key = String(Math.round(angleDeg));
  const measured = BUILD_AXES.filter((a) => part.candidates[a]?.byAngle[key]);
  if (measured.length === 0) return null;
  if (forced && part.candidates[forced]?.byAngle[key])
    return {
      axis: forced,
      source: 'engineer',
      selfSupportingDeg: angleDeg,
      candidate: part.candidates[forced]!,
    };
  const area = (a: BuildAxis) => part.candidates[a]!.byAngle[key]!.overhangAreaMm2;
  const least = Math.min(...measured.map(area));
  const near = measured.filter((a) => area(a) <= least + Math.max(1e-6, least * 0.02));
  const axis = near.sort(
    (a, b) =>
      part.candidates[a]!.buildHeightMm - part.candidates[b]!.buildHeightMm ||
      BUILD_AXES.indexOf(a) - BUILD_AXES.indexOf(b),
  )[0]!;
  return {
    axis,
    source: 'least_support',
    selfSupportingDeg: angleDeg,
    candidate: part.candidates[axis]!,
  };
}

export function buildAdditiveRoutes(input: AdditiveRouteInput): {
  routes: AdditiveRoute[];
  gaps: AdditiveRouteGap[];
  missing: string[];
} {
  const { domain, ref, part, scenario, material } = input;
  const C = domain.calc;
  const none = (...missing: string[]) => ({ routes: [], gaps: [], missing });
  const num = (name: string) => ref.number(name);
  const defaults = domain.defaultMaterial?.matches(material)
    ? domain.defaultMaterial
    : null;
  if (!defaults && (material.densityKgM3 == null || !(material.densityKgM3 > 0)))
    return none(`${material.name}: its density`);
  if (!defaults && (material.costPerKgUsd == null || !(material.costPerKgUsd > 0)))
    return none(`${material.name}: its price per kg (cost_usa)`);
  const angle = selfSupportingAngle(ref, material.materialType);
  const build = chooseBuild(part, angle.deg, scenario.buildAxis);
  if (!build)
    return none(
      `the build measurements at ${angle.deg} degrees: the part is measured for its build by its analysis, which starts by itself`,
    );
  const at = build.candidate.byAngle[String(Math.round(angle.deg))]!;
  const [footLong, footShort] = [
    Math.max(...build.candidate.footprintMm),
    Math.min(...build.candidate.footprintMm),
  ];
  const measuredHere =
    build.axis === part.measuredAxis &&
    Math.round(angle.deg) === DEFAULT_SELF_SUPPORTING_DEG;
  const buildWhy =
    build.source === 'engineer'
      ? 'the build direction set in the Cost Guide'
      : `the direction of least overhang at ${angle.deg} degrees (${angle.source})`;
  const cadSeed = (value: number, source: string, evidence: CadEvidenceKey): CalcSeed => {
    if (measuredHere) return { value, source, ref: { kind: 'cad', evidence } };
    const what = source.replace(/ \(.*\)$/, '');
    return derivedSeed(value, source, `${what}, built along ${build.axis}`, [
      inputStep('Build direction', null, build.axis, buildWhy),
      inputStep('Self-supporting angle', 'deg', angle.deg, angle.source),
      inputStep(
        'Measured',
        null,
        value,
        `CAD: the part measured built along ${build.axis} at ${angle.deg} degrees (cad-engine additive measurements)`,
      ),
      resultStep(what, null, value, `the measurement along ${build.axis}`),
    ]);
  };
  const cad: Record<string, CalcSeed | undefined> = {
    build_height: cadSeed(
      build.candidate.buildHeightMm,
      `build height along ${build.axis} (mm)`,
      'build_height',
    ),
    footprint_length: cadSeed(
      footLong,
      'footprint on the plate, long side (mm)',
      'footprint_length',
    ),
    footprint_width: cadSeed(
      footShort,
      'footprint on the plate, short side (mm)',
      'footprint_width',
    ),
    part_volume: {
      value: part.partVolumeMm3,
      source: "the solid's volume (mm³)",
      ref: { kind: 'cad', evidence: 'part_volume' },
    },
    surface_area: {
      value: part.surfaceAreaMm2,
      source: 'every face of the part (mm²)',
      ref: { kind: 'cad', evidence: 'part_surface' },
    },
    overhang_regions: cadSeed(
      at.overhangRegions,
      `overhanging faces needing support at ${angle.deg} degrees`,
      'overhang_area',
    ),
    overhang_area: cadSeed(
      at.overhangAreaMm2,
      `overhang flatter than ${angle.deg} degrees (mm²)`,
      'overhang_area',
    ),
    plate_contact_area: cadSeed(
      at.plateContactAreaMm2,
      'the faces on the plate and the overhang seen from below (mm²)',
      'plate_contact_area',
    ),
  };

  const named =
    (values: Readonly<Record<string, CalcSeed | undefined>>): SeedProvider =>
    (key) =>
      values[key.split(' (')[0]!.trim()] ?? values[key] ?? null;
  const variableSeed = (name: string): CalcSeed | null => {
    const value = num(name);
    return value == null
      ? null
      : {
          value,
          source: `${domain.name} variable ${name}${ref.unit(name) ? ` (${ref.unit(name)})` : ''}`,
          ref: { kind: 'variable', domain: domain.key, name },
        };
  };
  const variable: SeedProvider = (name) => variableSeed(name);
  let current: { density: CalcSeed | null; cost: CalcSeed | null } = {
    density: null,
    cost: null,
  };
  const materialSeeds = (
    r: AdditiveRouteDef,
  ): { density: CalcSeed | null; cost: CalcSeed | null } => {
    if (defaults) {
      const v = defaults.variables[r.key];
      return v
        ? { density: variableSeed(v.density), cost: variableSeed(v.cost) }
        : { density: null, cost: null };
    }
    const own = (value: number, label: string, column: string): CalcSeed => ({
      value,
      source: `${material.name}: ${label}`,
      ref: {
        kind: 'material',
        materialId: material.id,
        materialName: material.name,
        column,
      },
    });
    return {
      density: own(material.densityKgM3!, 'density (kg/m³)', 'density_kg_m3'),
      cost: own(material.costPerKgUsd!, 'price (USD/kg)', 'cost'),
    };
  };
  const materialProvider: SeedProvider = (column) =>
    column === 'density_kg_m3'
      ? current.density
      : column === 'cost'
        ? current.cost
        : null;
  type Run = { run: ReferenceCalcRun } | { reasons: string[] };
  const run = (
    calculator: string,
    machine: SandMachine | null,
    engine: Record<string, CalcSeed | undefined>,
    lookups: Record<string, CalcSeed | undefined> = {},
  ): Run => {
    const calc = input.spec.calculators.find((c) => c.name === calculator);
    if (!calc) return { reasons: [`${calculator} is not in the calculator spec`] };
    const providers: SeedProviders = {
      variable,
      cad: named(cad),
      engine: named(engine),
      lookup: named(lookups),
      scenario: named({ batch_size: batchSizeSeed(scenario.batchSize) }),
      material: materialProvider,
      machine: (key) => {
        const value = machine ? machineValue(machine, key) : null;
        return value == null || !machine
          ? null
          : {
              value,
              source: `machine ${machine.name}: ${key}`,
              ref: {
                kind: 'machine',
                machineId: machine.id,
                machineName: machine.name,
                machineClass: machine.machineClass,
                location: machine.location,
                column: key,
              },
            };
      },
    };
    const { seeds, missing } = seedsFor(calc, providers);
    if (missing.length) return { reasons: missing.map((m) => `${calculator}: ${m}`) };
    const result = runReferenceCalculator(
      input.calculators,
      calculator,
      seeds,
      calc.output ?? 'Cycle Time',
    );
    return result.value == null ? { reasons: result.missing } : { run: result };
  };
  const seed = (value: number, source: string): CalcSeed => ({ value, source });
  const lookupSeed = (
    table: string,
    row: Row | undefined,
    column: string,
    identity: readonly string[],
  ): CalcSeed | undefined => {
    if (!row || row[column] == null || !Number.isFinite(Number(row[column])))
      return undefined;
    const id = Object.fromEntries(identity.map((c) => [c, row[c] as string | number]));
    return {
      value: Number(row[column]),
      source: `${table} (${identity.map((c) => `${c} ${row[c]}`).join(', ')}): ${column}`,
      lookup: true,
      match: { table, row: id },
      ref: { kind: 'lookup', domain: domain.key, table, column, row: id },
    };
  };
  const machineRef = (m: SandMachine, key: string) => ({
    kind: 'machine' as const,
    machineId: m.id,
    machineName: m.name,
    machineClass: m.machineClass,
    location: m.location,
    column: key,
  });
  const allowanceStep = () =>
    seedStep(
      'Nesting allowance',
      'mm',
      variableSeed('nestingAllowance') ??
        seed(0, `${domain.name} variable nestingAllowance (none)`),
    );
  const tappedSeed = (): CalcSeed =>
    material.tappedDensityKgM3 != null
      ? {
          value: material.tappedDensityKgM3,
          source: `additive_tblMaterialBuild (Grade ${material.grade}): Tapped Density (kg / m^3)`,
          ref: {
            kind: 'lookup',
            domain: domain.key,
            table: 'additive_tblMaterialBuild',
            column: 'Tapped Density (kg / m^3)',
            row: { Grade: material.grade },
          },
        }
      : {
          ...current.density!,
          source: `${current.density!.source} (no tapped density on file)`,
        };
  const bedPowderSeed = (
    m: SandMachine,
    kg: number,
    heightSteps: ReturnType<typeof inputStep>[],
    heightMm: number,
    heightFormula: string,
  ): CalcSeed =>
    derivedSeed(
      r3(kg),
      `the bed's powder: its area times the build's height at the tapped density (${r3(kg)} kg)`,
      'Bed powder mass',
      [
        inputStep(
          'Bed length',
          'mm',
          machineValue(m, 'bed_length_mm') ?? 0,
          `machine ${m.name}: bed_length_mm`,
          machineRef(m, 'bed_length_mm'),
        ),
        inputStep(
          'Bed width',
          'mm',
          machineValue(m, 'bed_width_mm') ?? 0,
          `machine ${m.name}: bed_width_mm`,
          machineRef(m, 'bed_width_mm'),
        ),
        ...heightSteps,
        resultStep('Build height in the bed', 'mm', heightMm, heightFormula),
        seedStep('Tapped density', 'kg/m³', tappedSeed()),
        resultStep(
          'Bed Powder Mass',
          'kg',
          r3(kg),
          '{Bed length} * {Bed width} * {Build height in the bed} * {Tapped density} / 1e9',
        ),
      ],
    );
  const step = (
    process: string,
    machineClass: string,
    evaluate: (m: SandMachine) => StepOutcome,
    criteria: string[],
  ): CostedStep =>
    selectAndCost({
      process,
      machineClass,
      machines: input.machinesByClass[machineClass] ?? [],
      evaluate,
      criteria,
      batchSize: scenario.batchSize,
      costContext: input.costContext,
      ref,
      partName: 'part',
      processGroup: domain.processGroup,
    });
  const timed = (
    calculator: string,
    m: SandMachine,
    engine: Record<string, CalcSeed | undefined>,
    lookups: Record<string, CalcSeed | undefined> = {},
    extra: Record<string, unknown> = {},
  ): StepOutcome => {
    const r = run(calculator, m, engine, lookups);
    return 'run' in r
      ? ({
          ok: true,
          sec: r.run.value!,
          run: r.run,
          energyCostUsd: 0,
          notes: [],
          ...extra,
        } as StepOutcome)
      : fail(...r.reasons);
  };
  const consumables = (
    m: SandMachine,
    buildTime: number,
    parts: CalcSeed,
    from: string,
  ): number => {
    const time = seed(buildTime, `the build time (${from})`);
    const gas = run(C.gas, m, { build_time_s: time, parts_per_build: parts });
    const laser = C.laserUse
      ? run(C.laserUse, m, { build_time_s: time, parts_per_build: parts })
      : null;
    return (
      ('run' in gas ? gas.run.value! : 0) +
      (laser && 'run' in laser ? laser.run.value! : 0)
    );
  };

  const allowance = num('nestingAllowance') ?? 0;
  const nest = (
    m: SandMachine,
    buildHeight: number,
    stacks: boolean,
    baseHeight: number,
  ): { run: ReferenceCalcRun } | { reasons: string[] } => {
    const bedH = machineValue(m, 'bed_height_mm');
    if (bedH != null && buildHeight + baseHeight > bedH)
      return {
        reasons: [
          `the ${r2(buildHeight)} mm build is taller than its ${bedH} mm bed${baseHeight ? ` (with the ${baseHeight} mm base)` : ''}`,
        ],
      };
    const r = run(C.nesting, m, {
      build_height_mm: seed(buildHeight, 'the build height (mm)'),
      stacks: seed(
        stacks ? 1 : 0,
        stacks ? 'a powder bed stacks the parts' : 'one layer of parts on the plate',
      ),
      base_height_mm: seed(
        baseHeight,
        baseHeight ? (domain.slsBaseVariable ?? 'base layers') : 'no base layers',
      ),
    });
    if ('reasons' in r) return r;
    if (!((r.run.outputs['Parts per Layer'] ?? 0) >= 1))
      return {
        reasons: [
          `the ${r2(footLong)} x ${r2(footShort)} mm footprint (with the ${allowance} mm nesting allowance) does not fit its ${machineValue(m, 'bed_length_mm')} x ${machineValue(m, 'bed_width_mm')} mm bed`,
        ],
      };
    return r;
  };

  const cleaned: CleanedFeature[] = [];
  const cleanedRuns: ReferenceCalcRun[] = [];
  const cleaningRuns: string[] = [];
  if (domain.cleaning === 'features' && C.featureCleaning && part.cleaningFeatures) {
    for (const f of part.cleaningFeatures) {
      const rule = CLEANING_RULES[f.type];
      const v = (name: string) => variableSeed(name) ?? undefined;
      const r = run(C.featureCleaning, null, {
        base_time_s: v(rule.base),
        size: seed(
          f.size,
          rule.measure === 'diameter'
            ? `${f.id}: diameter (mm)`
            : `${f.id}: volume (mm³)`,
        ),
        size_small_limit: v(rule.size.smallLimit),
        size_large_limit: v(rule.size.largeLimit),
        size_small_multiplier: v(rule.size.small),
        size_medium_multiplier: v(rule.size.medium),
        size_large_multiplier: v(rule.size.large),
        depth_mm: seed(f.depthMm, `${f.id}: depth (mm)`),
        depth_small_limit: v(rule.depth.smallLimit),
        depth_large_limit: v(rule.depth.largeLimit),
        depth_small_multiplier: v(rule.depth.small),
        depth_medium_multiplier: v(rule.depth.medium),
        depth_large_multiplier: v(rule.depth.large),
      });
      if ('reasons' in r) {
        cleaningRuns.push(...r.reasons);
        continue;
      }
      cleaned.push({
        id: f.id,
        type: f.type,
        label: rule.label,
        size: r2(f.size),
        measure: rule.measure,
        depthMm: r2(f.depthMm),
        timeSec: r2(r.run.value!),
      });
      cleanedRuns.push(r.run);
    }
  }
  const featureSeconds = cleaned.reduce((s, f) => s + f.timeSec, 0);
  const cleaningStep = (): CostedStep =>
    step(
      'Cleaning',
      domain.classes.cleaning,
      (m) => {
        if (domain.cleaning === 'surface') return timed(C.cleaning, m, {});
        if (!part.cleaningFeatures)
          return fail(
            'the holes and voids to clean: the next analysis finds them, and it starts by itself',
          );
        if (cleaningRuns.length) return fail(...cleaningRuns);
        const featureTime = derivedSeed(
          r2(featureSeconds),
          `${cleaned.length} hole(s) and void(s): ${C.featureCleaning} each`,
          `Feature cleaning: ${cleaned.length} hole(s) and void(s)`,
          [
            ...cleaned.map((f, i) =>
              inputStep(
                `${f.label} ${f.id}`,
                's',
                f.timeSec,
                `${C.featureCleaning}: ${f.id}, ${f.measure} ${f.size}, depth ${f.depthMm} mm`,
                runRef(`${C.featureCleaning}: ${f.id}`, cleanedRuns[i]),
              ),
            ),
            resultStep(
              'Feature Time',
              's',
              r2(featureSeconds),
              "the sum of the holes' and voids' cleaning times",
            ),
          ],
        );
        return timed(C.cleaning, m, { feature_time_s: featureTime });
      },
      domain.cleaning === 'surface' ? ['A cleaning rate'] : ['Any cleaning station'],
    );

  const routes: AdditiveRoute[] = [];
  const gaps: AdditiveRouteGap[] = [];
  const warnings: string[] = [];
  const breakoffRates = ref.table('tblHandBreakoffRate');
  for (const r of domain.routes) {
    if (!defaults && material.process !== r.materialProcess) {
      gaps.push({
        key: r.key,
        label: r.label,
        reason: material.process
          ? `${material.name} is built by ${material.process}, not by ${r.process}`
          : `${material.name} has no build process`,
      });
      continue;
    }
    current = materialSeeds(r);
    if (!current.density || !current.cost) {
      gaps.push({
        key: r.key,
        label: r.label,
        reason: `${material.name}: no ${r.label} default price and density in the ${domain.name} variables`,
      });
      continue;
    }
    const density = current.density.value;
    const dmls = r.key === 'metal_sintering';
    const sls = r.key === 'laser_sintering';
    const baseSupport = dmls ? (num('baseSupportHeightPowerRemoval') ?? 0) : 0;
    const supportVolume = sls
      ? 0
      : at.supportVolumeMm3 + (dmls ? at.plateContactAreaMm2 * baseSupport : 0);
    const overhangSupports = cadSeed(
      at.supportVolumeMm3,
      'overhang supports (mm³)',
      'support_volume',
    );
    const supportSeed = dmls
      ? derivedSeed(
          supportVolume,
          `overhang supports and the ${baseSupport} mm support base under the part (mm³)`,
          'Support volume: the overhang supports and the support base',
          [
            seedStep('Overhang supports', 'mm³', overhangSupports),
            seedStep('Plate contact area', 'mm²', cad.plate_contact_area!),
            seedStep(
              'Support base height',
              'mm',
              variableSeed('baseSupportHeightPowerRemoval') ??
                seed(0, `${domain.name} variable baseSupportHeightPowerRemoval (none)`),
            ),
            resultStep(
              'Support Volume',
              'mm³',
              supportVolume,
              '{Overhang supports} + {Plate contact area} * {Support base height}',
            ),
          ],
        )
      : sls
        ? derivedSeed(
            0,
            'none: a powder bed holds the part',
            'Support volume: none in a powder bed',
            [
              inputStep(
                'Route',
                null,
                r.label,
                'the route builds in a powder bed, which holds the part',
              ),
              resultStep('Support Volume', 'mm³', 0, 'no supports'),
            ],
          )
        : overhangSupports;

    let partsPerBuild: number | null = null;
    let layers: number | null = null;
    let bedPowderKg = 0;
    let chosenBuild: SandMachine | null = null;
    let materialRun: ReferenceCalcRun | null = null;
    const slsBase = domain.slsBaseVariable ? (num(domain.slsBaseVariable) ?? 0) : 0;
    const buildStep = step(
      r.process,
      r.machineClass,
      (m) => {
        const refused = domain.machineBuilds(ref, m, material, r);
        if (refused) return fail(refused);
        const height = build.candidate.buildHeightMm + baseSupport;
        const n = nest(m, height, sls, sls ? slsBase : 0);
        if ('reasons' in n) return fail(...n.reasons);
        const perLayer = n.run.outputs['Parts per Layer']!;
        const parts = n.run.value!;
        const nestSeed = withSeedRef(
          seed(
            parts,
            `${parts} parts per build (${C.nesting}: ${perLayer} per layer${sls ? `, ${n.run.outputs['Parts Stacked']} stacked` : ''})`,
          ),
          runRef(`${C.nesting} on ${m.name}`, n.run),
        );
        const bedL = machineValue(m, 'bed_length_mm') ?? 0;
        const bedW = machineValue(m, 'bed_width_mm') ?? 0;
        if (dmls && C.complexity && C.metalMaterial && C.metalSintering) {
          const machineMin = machineValue(m, 'minimum_layer_thickness_mm');
          const tableMin = Number(
            ref
              .table('tblLayerThickness')
              .find((x) => x['Process Name'] === 'Metal Sintering')?.[
              'Minimum Layer Thickness (mm)'
            ],
          );
          const t = Math.max(machineMin ?? 0, Number.isFinite(tableMin) ? tableMin : 0);
          if (!(t > 0))
            return fail(
              'no layer thickness: the machine has no minimum and tblLayerThickness has no Metal Sintering row',
            );
          const cx = run(C.complexity, m, {});
          if ('reasons' in cx) return fail(...cx.reasons);
          const mat = run(C.metalMaterial, m, { support_volume_mm3: supportSeed });
          if ('reasons' in mat) return fail(...mat.reasons);
          const layerSeed = derivedSeed(
            t,
            `the machine's minimum layer, not below tblLayerThickness Metal Sintering (${t} mm)`,
            "Layer thickness: the machine's minimum, not below the table's",
            [
              inputStep(
                'Machine minimum layer',
                'mm',
                machineMin ?? 0,
                `machine ${m.name}: minimum_layer_thickness_mm`,
                machineRef(m, 'minimum_layer_thickness_mm'),
              ),
              inputStep(
                'Table minimum layer',
                'mm',
                Number.isFinite(tableMin) ? tableMin : 0,
                'tblLayerThickness: Metal Sintering, Minimum Layer Thickness (mm)',
                {
                  kind: 'lookup',
                  domain: domain.key,
                  table: 'tblLayerThickness',
                  column: 'Minimum Layer Thickness (mm)',
                  row: { 'Process Name': 'Metal Sintering' },
                },
              ),
              resultStep(
                'Layer Thickness',
                'mm',
                t,
                'max({Machine minimum layer}, {Table minimum layer})',
              ),
            ],
          );
          const out = timed(C.metalSintering, m, {
            layer_thickness_mm: layerSeed,
            melted_volume_mm3: withSeedRef(
              seed(
                mat.run.outputs['Melted Volume']!,
                `the part and its lattice supports (${C.metalMaterial})`,
              ),
              runRef(C.metalMaterial, mat.run),
            ),
            complexity_factor: withSeedRef(
              seed(
                cx.run.value!,
                `melt complexity (surface over volume ${r3(cx.run.outputs['Melting Modulus'] ?? 0)} per mm)`,
              ),
              runRef(C.complexity, cx.run),
            ),
            parts_per_build: nestSeed,
          });
          if (!out.ok) return out;
          const bedKg =
            (bedL *
              bedW *
              (out.run.outputs.Layers! * t) *
              (material.tappedDensityKgM3 ?? density)) /
            1e9;
          return {
            ...out,
            materialCostUsd: consumables(
              m,
              out.run.outputs['Build Time']!,
              nestSeed,
              C.metalSintering,
            ),
            parts,
            layers: out.run.outputs.Layers,
            materialRun: mat.run,
            nestRun: n.run,
            bedKg,
            bedSeed: bedPowderSeed(
              m,
              bedKg,
              [
                inputStep(
                  'Layers',
                  null,
                  out.run.outputs.Layers!,
                  `${C.metalSintering}: the build's layers`,
                  runRef(C.metalSintering, out.run),
                ),
                seedStep('Layer thickness', 'mm', layerSeed),
              ],
              out.run.outputs.Layers! * t,
              '{Layers} * {Layer thickness}',
            ),
          } as StepOutcome;
        }
        if (sls) {
          const t = num('slsLayerThickness') ?? 0;
          const stackedRows = Math.ceil(parts / Math.max(1, perLayer));
          const fill = Math.min(
            machineValue(m, 'bed_height_mm') ?? Infinity,
            stackedRows * (build.candidate.buildHeightMm + 2 * allowance) + slsBase,
          );
          const bedHeight = machineValue(m, 'bed_height_mm');
          const fillSeed = derivedSeed(
            fill,
            `${stackedRows} stacked row(s) of ${r2(build.candidate.buildHeightMm + 2 * allowance)} mm${slsBase ? ` over the ${slsBase} mm base layers` : ''}`,
            'Bed fill height: the stacked rows of parts over the base layers',
            [
              seedStep('Parts per build', null, nestSeed),
              inputStep(
                'Parts per layer',
                null,
                perLayer,
                `${C.nesting}: Parts per Layer`,
                runRef(`${C.nesting} on ${m.name}`, n.run),
              ),
              seedStep('Build height', 'mm', cad.build_height!),
              allowanceStep(),
              ...(domain.slsBaseVariable
                ? [
                    seedStep(
                      'Base layers',
                      'mm',
                      variableSeed(domain.slsBaseVariable) ??
                        seed(
                          0,
                          `${domain.name} variable ${domain.slsBaseVariable} (none)`,
                        ),
                    ),
                  ]
                : []),
              ...(bedHeight != null
                ? [
                    inputStep(
                      'Bed height',
                      'mm',
                      bedHeight,
                      `machine ${m.name}: bed_height_mm`,
                      machineRef(m, 'bed_height_mm'),
                    ),
                  ]
                : []),
              resultStep(
                'Bed Fill Height',
                'mm',
                fill,
                'min({Bed height}, ceil({Parts per build} / {Parts per layer}) * ({Build height} + 2 * {Nesting allowance}) + {Base layers})',
              ),
            ],
          );
          const out = timed(C.laserSintering, m, {
            bed_fill_height_mm: fillSeed,
            parts_per_build: nestSeed,
          });
          if (!out.ok) return out;
          const powder = domain.powderLookups
            ? ref
                .table('additive_tblMaterialBuild')
                .find((x) => x['Grade'] === material.grade)
            : undefined;
          const mat = run(
            C.polymerMaterial,
            m,
            { bed_fill_height_mm: fillSeed, parts_per_build: nestSeed },
            domain.powderLookups
              ? {
                  'additive_tblMaterialBuild.Tapped Density (kg / m^3)': lookupSeed(
                    'additive_tblMaterialBuild',
                    powder,
                    'Tapped Density (kg / m^3)',
                    ['Grade'],
                  ),
                  'additive_tblMaterialBuild.Recycle Percentage': lookupSeed(
                    'additive_tblMaterialBuild',
                    powder,
                    'Recycle Percentage',
                    ['Grade'],
                  ),
                  'additive_tblMaterialBuild.Max Powder Cycles': lookupSeed(
                    'additive_tblMaterialBuild',
                    powder,
                    'Max Powder Cycles',
                    ['Grade'],
                  ),
                }
              : {},
          );
          if ('reasons' in mat) return fail(...mat.reasons);
          const bedKg =
            (bedL * bedW * fill * (material.tappedDensityKgM3 ?? density)) / 1e9;
          return {
            ...out,
            materialCostUsd: consumables(
              m,
              out.run.outputs['Build Time']!,
              nestSeed,
              C.laserSintering,
            ),
            parts,
            layers: out.run.outputs.Layers,
            materialRun: mat.run,
            nestRun: n.run,
            bedKg,
            bedSeed: bedPowderSeed(
              m,
              bedKg,
              [seedStep('Bed fill height', 'mm', fillSeed)],
              fill,
              '{Bed fill height}',
            ),
          } as StepOutcome;
        }
        const printing = r.key === 'printing';
        const perRow = Math.max(1, Math.floor(bedL / (footLong + 2 * allowance)));
        const nestedLength = Math.min(
          bedL,
          Math.min(parts, perRow) * (footLong + 2 * allowance),
        );
        const nestedWidth = Math.min(
          bedW,
          Math.ceil(parts / perRow) * (footShort + 2 * allowance),
        );
        const lattice = num('printingLatticeSpacingFactor');
        const mat = run(C.resinMaterial, m, {
          support_volume_mm3: supportSeed,
          support_fill: printing
            ? lattice != null
              ? variableSeed('printingLatticeSpacingFactor')!
              : derivedSeed(
                  1,
                  `solid supports: the ${domain.name} variables hold no printingLatticeSpacingFactor`,
                  'Support fill: solid supports',
                  [
                    inputStep(
                      'printingLatticeSpacingFactor',
                      null,
                      'not set',
                      `the ${domain.name} variables hold no printingLatticeSpacingFactor`,
                      {
                        kind: 'variable',
                        domain: domain.key,
                        name: 'printingLatticeSpacingFactor',
                      },
                    ),
                    resultStep(
                      'Support Fill',
                      null,
                      1,
                      'solid supports: no lattice spacing to thin them',
                    ),
                  ],
                )
            : (variableSeed('slaSupportVolumeFraction') ??
              seed(0, `${domain.name} variable slaSupportVolumeFraction`)),
          support_density: printing
            ? (variableSeed('printingSupportMaterialDensity') ??
              seed(0, `${domain.name} variable printingSupportMaterialDensity`))
            : {
                ...current.density!,
                source: `${current.density!.source} (the supports are of the resin)`,
              },
          support_unit_cost: printing
            ? (variableSeed('printingSupportMaterialCost') ??
              seed(0, `${domain.name} variable printingSupportMaterialCost`))
            : {
                ...current.cost!,
                source: `${current.cost!.source} (the supports are of the resin)`,
              },
        });
        if ('reasons' in mat) return fail(...mat.reasons);
        const bedStep = (
          key: 'bed_length_mm' | 'bed_width_mm',
          label: string,
          value: number,
        ) =>
          inputStep(label, 'mm', value, `machine ${m.name}: ${key}`, machineRef(m, key));
        const out = printing
          ? timed(C.printing, m, {
              nested_length_mm: derivedSeed(
                nestedLength,
                `${Math.min(parts, perRow)} part(s) along the bed (mm)`,
                'Nested length: the parts along the bed',
                [
                  seedStep('Parts per build', null, nestSeed),
                  bedStep('bed_length_mm', 'Bed length', bedL),
                  seedStep('Footprint, long side', 'mm', cad.footprint_length!),
                  allowanceStep(),
                  resultStep(
                    'Nested Length',
                    'mm',
                    nestedLength,
                    'min({Bed length}, min({Parts per build}, floor({Bed length} / ({Footprint, long side} + 2 * {Nesting allowance}))) * ({Footprint, long side} + 2 * {Nesting allowance}))',
                  ),
                ],
              ),
              nested_width_mm: derivedSeed(
                nestedWidth,
                `${Math.ceil(parts / perRow)} row(s) across the bed (mm)`,
                'Nested width: the rows across the bed',
                [
                  seedStep('Parts per build', null, nestSeed),
                  bedStep('bed_length_mm', 'Bed length', bedL),
                  bedStep('bed_width_mm', 'Bed width', bedW),
                  seedStep('Footprint, long side', 'mm', cad.footprint_length!),
                  seedStep('Footprint, short side', 'mm', cad.footprint_width!),
                  allowanceStep(),
                  resultStep(
                    'Nested Width',
                    'mm',
                    nestedWidth,
                    'min({Bed width}, ceil({Parts per build} / floor({Bed length} / ({Footprint, long side} + 2 * {Nesting allowance}))) * ({Footprint, short side} + 2 * {Nesting allowance}))',
                  ),
                ],
              ),
              parts_per_build: nestSeed,
            })
          : timed(C.resinCuring, m, {
              support_volume_mm3: supportSeed,
              parts_per_build: nestSeed,
            });
        if (!out.ok) return out;
        const extra =
          printing || !C.laserUse
            ? 0
            : consumables(m, out.run.outputs['Build Time']!, nestSeed, C.resinCuring);
        return {
          ...out,
          ...(extra ? { materialCostUsd: extra } : {}),
          parts,
          layers: out.run.outputs.Layers,
          materialRun: mat.run,
          nestRun: n.run,
        } as StepOutcome;
      },
      [
        domain.buildCriterion,
        'The build fits its bed (footprint with the nesting allowance, height)',
      ],
    );
    const bo = buildStep.outcome as
      | (Extract<StepOutcome, { ok: true }> & {
          parts?: number;
          layers?: number;
          materialRun?: ReferenceCalcRun;
          nestRun?: ReferenceCalcRun;
          bedKg?: number;
          bedSeed?: CalcSeed;
        })
      | null;
    let nestRun: ReferenceCalcRun | null = null;
    let bedSeed: CalcSeed | null = null;
    if (bo) {
      partsPerBuild = bo.parts ?? null;
      layers = bo.layers ?? null;
      bedPowderKg = bo.bedKg ?? 0;
      chosenBuild = buildStep.machine;
      materialRun = bo.materialRun ?? null;
      nestRun = bo.nestRun ?? null;
      bedSeed = bo.bedSeed ?? null;
    }
    const partsSeed =
      partsPerBuild != null
        ? withSeedRef(
            seed(
              partsPerBuild,
              `${partsPerBuild} parts per build on ${chosenBuild?.name ?? 'the build machine'}`,
            ),
            runRef(
              `${C.nesting} on ${chosenBuild?.name ?? 'the build machine'}`,
              nestRun,
            ),
          )
        : derivedSeed(
            1,
            'one part (the build step has no machine)',
            'Parts per build: no build machine',
            [
              inputStep(
                'Build machine',
                null,
                'none',
                `no ${r.process} machine takes the part`,
              ),
              resultStep('Parts per Build', null, 1, 'one part'),
            ],
          );

    const { classes } = domain;
    const steps: Array<{
      s: CostedStep;
      kind: 'build' | 'support' | 'whole' | 'features';
    }> = [];
    if (dmls && classes.powderLoading && C.powderLoading) {
      steps.push({
        s: step(
          'Powder Loading',
          classes.powderLoading,
          (m) => timed(C.powderLoading!, m, { parts_per_build: partsSeed }),
          ['Any loader'],
        ),
        kind: 'whole',
      });
    }
    steps.push({ s: buildStep, kind: 'build' });
    if ((dmls || sls) && classes.sieving && C.sieving) {
      steps.push({
        s: step(
          'Sieving',
          classes.sieving,
          (m) =>
            timed(C.sieving!, m, {
              bed_powder_mass_kg:
                bedSeed ??
                seed(
                  r3(bedPowderKg),
                  `the bed's powder: its area times the build's height at the tapped density (${r3(bedPowderKg)} kg)`,
                ),
              parts_per_build: partsSeed,
            }),
          ['Any sieve'],
        ),
        kind: 'whole',
      });
    }
    if (dmls && classes.baseRemoval && C.baseRemoval)
      steps.push({
        s: step(
          'Power Tool Base Removal',
          classes.baseRemoval,
          (m) => timed(C.baseRemoval!, m, {}),
          ['A cutting rate'],
        ),
        kind: 'support',
      });
    if (r.breakoff && at.overhangRegions > 0 && classes.breakoff && C.breakoff) {
      const row = breakoffRates.find((x) => x['Process Name'] === r.breakoff);
      steps.push({
        s: step(
          'Breakoff',
          classes.breakoff,
          (m) =>
            timed(
              C.breakoff!,
              m,
              {},
              {
                'tblHandBreakoffRate.Hand Breakoff Rate (mm^2 / s)': lookupSeed(
                  'tblHandBreakoffRate',
                  row,
                  'Hand Breakoff Rate (mm^2 / s)',
                  ['Process Name'],
                ),
              },
            ),
          ['Any break-off bench'],
        ),
        kind: 'support',
      });
    }
    steps.push({
      s: cleaningStep(),
      kind: domain.cleaning === 'features' && cleaned.length ? 'features' : 'whole',
    });
    if (domain.cured(r, material)) {
      steps.push({
        s: step(
          'Part Curing',
          classes.partCuring,
          (m) => {
            const refused = domain.ovenCures(m, material);
            if (refused) return fail(refused);
            const n = nest(m, build.candidate.buildHeightMm, false, 0);
            if ('reasons' in n) return fail(...n.reasons);
            return timed(C.partCuring, m, {
              parts_per_load: withSeedRef(
                seed(
                  n.run.value!,
                  `${n.run.value} parts per oven load (${C.nesting} on the oven)`,
                ),
                runRef(`${C.nesting} on ${m.name}`, n.run),
              ),
            });
          },
          ['The oven takes the part'],
        ),
        kind: 'whole',
      });
    }

    const supportOps: FeatureOp[] =
      at.overhangRegions > 0
        ? [
            {
              name: 'Support structure',
              featureType: 'SupportStructure',
              timeSec: 0,
              count: at.overhangRegions,
              featureIds: ['support-structure'],
            },
          ]
        : [];
    const cleaningOps: FeatureOp[] = cleaned.map((f) => ({
      name: `${f.label} cleaning`,
      featureType: f.type === 'ComplexVoid' ? 'Void' : f.type,
      timeSec: f.timeSec,
      count: 1,
      featureIds: [f.id],
    }));
    const lines: ProcessLineCost[] = steps.map(({ s, kind }) =>
      kind === 'build'
        ? { ...s.line, formsPartFeatures: true }
        : kind === 'support' && supportOps.length
          ? {
              ...s.line,
              featureBreakdown: supportOps.map((o) => ({
                ...o,
                timeSec: r2((s.line.cycleTimeMin ?? 0) * 60),
              })),
            }
          : kind === 'features' && !isGap(s.line)
            ? { ...s.line, featureBreakdown: cleaningOps }
            : { ...s.line, actsOnWholePart: true },
    );
    const complete = !lines.some(isGap) && materialRun != null;
    const materialCost = materialRun?.value ?? 0;
    const massKg = materialRun
      ? (materialRun.outputs['Powder Mass'] ??
        (materialRun.outputs['Part Mass'] ?? 0) +
          (materialRun.outputs['Spent Powder Mass'] ?? 0) +
          (materialRun.outputs['Support Mass'] ?? 0))
      : 0;
    routes.push({
      key: r.key,
      label: r.label,
      build,
      lines,
      material: {
        costUsd: materialCost,
        massKg: r3(massKg),
        partKg: r3((part.partVolumeMm3 * density) / 1e9),
        supportVolumeMm3: r2(supportVolume),
        runs: materialRun ? { material: materialRun } : {},
      },
      partsPerBuild,
      layers,
      cleaned,
      totalUsd: complete
        ? r2(materialCost + lines.reduce((s, l) => s + l.totalCost, 0))
        : null,
      complete,
      warnings: [
        ...warnings,
        ...steps.flatMap(({ s }) => s.warnings),
        ...(materialRun
          ? []
          : [`${r.label}: the material is not costed (the build step has no machine).`]),
      ],
    });
  }
  return { routes, gaps, missing: [] };
}

export function chooseAdditiveRoute(
  domain: AdditiveDomain,
  routes: readonly AdditiveRoute[],
  gaps: readonly AdditiveRouteGap[],
  chosen: AdditiveRouteKey | null,
): { route: AdditiveRoute | null; note: string | null } {
  if (routes.length === 0) return { route: null, note: null };
  const money = (n: number) => `${n.toFixed(2)} USD`;
  const said = (r: AdditiveRoute) =>
    r.complete
      ? `${r.label} ${money(r.totalUsd!)}`
      : `${r.label} incomplete (${
          r.lines
            .filter(isGap)
            .map((l) => l.process)
            .join(', ') || 'material'
        })`;
  const others = (pick: AdditiveRoute) =>
    [
      ...routes.filter((r) => r !== pick).map(said),
      ...gaps.map((g) => `${g.label} not a route for this part (${g.reason})`),
    ].join('; ');
  const user = chosen ? routes.find((r) => r.key === chosen) : undefined;
  if (user)
    return {
      route: user,
      note: `${domain.name}: ${user.label} is set in the Cost Guide. ${others(user)}.`,
    };
  const complete = routes
    .filter((r) => r.complete)
    .sort((a, b) => a.totalUsd! - b.totalUsd!);
  const pick =
    complete[0] ??
    [...routes].sort(
      (a, b) => a.lines.filter(isGap).length - b.lines.filter(isGap).length,
    )[0]!;
  const why = complete[0]
    ? 'the cheapest complete route (material and process per part)'
    : 'no route is complete: the one with the fewest gaps';
  const own = pick.complete ? ` (${money(pick.totalUsd!)} per part)` : '';
  return {
    route: pick,
    note: `${domain.name}: ${pick.label} is quoted${own}, ${why}.${others(pick) ? ` ${others(pick)}.` : ''}`,
  };
}
