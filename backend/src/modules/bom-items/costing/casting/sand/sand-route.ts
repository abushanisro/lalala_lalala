import type {
  MachineChoiceDto,
  ProcessLineCost,
  SourceRef,
} from '../../../dto/cost-breakdown.dto';
import { machineChoice, roundPerPart } from '../machine-choice';
import type { DomainCalculatorSpec } from '../../shared/calculators/domain-calculator-spec';
import type {
  ReferenceCalcRun,
  ReferenceCalculatorDef,
} from '../../shared/calculators/reference-calculator';
import { roundLineCost, type CostContext } from '../casting-finishing';
import {
  coreboxTooling,
  coreLine,
  sandCores,
  type CoreboxTooling,
  type CoreRegion,
} from './sand-cores';
import {
  cleanStep,
  degateStep,
  finishStep,
  inspectStep,
  shakeoutStep,
  type SandFinishContext,
} from './sand-finishing-steps';
import { referenceYieldNote } from './sand-yield';
import {
  coreRefractoryLines,
  mouldRefractoryLines,
  PLANT_REFRACTORY,
  type RefractorySettings,
} from './sand-refractory';
import {
  designGating,
  GATING_CALCULATOR,
  RISERS_CALCULATOR,
  type GatingSystem,
  type SandFlask,
} from './sand-gating';
import {
  calculatedSeed,
  calculationRef,
  inputStep,
  resultStep,
  seedStep,
} from '../casting-source-refs';
import { ingateVelocityNote, RISER_EFFICIENCY_NOTE } from './sand-velocity';
import { machineValue, type SandMachine } from './sand-machines';
import type { SandReference } from './sand-reference';
import { SAND_DOMAIN, valuesProvider } from './sand-seeds';
import {
  cavitiesPerMould,
  coolStep,
  meltStep,
  mouldStep,
  pourStep,
  runStep,
  selectAndCost,
  type CostedStep,
  type HotBoxSettings,
  type SandMaterial,
  type SandRouteContext,
} from './sand-steps';

export const METAL_PER_CASTING = 'Sand Casting - Metal per casting';
export const MATERIAL_COST = 'Sand Casting - Material cost';

export const MOULDING_PROCESSES = [
  { process: 'Horizontal Automatic', machineClass: 'sand_casting_horizontal_automatic' },
  { process: 'Vertical Automatic', machineClass: 'sand_casting_vertical_automatic' },
  {
    process: 'Manual Std Moldmaking',
    machineClass: 'sand_casting_manual_std_moldmaking',
  },
  {
    process: 'Manual Floor Moldmaking',
    machineClass: 'sand_casting_manual_floor_moldmaking',
  },
  {
    process: 'Manual Pit Moldmaking',
    machineClass: 'sand_casting_manual_pit_moldmaking',
  },
] as const;

const PIT_CLASS = 'sand_casting_manual_pit_moldmaking';
const r2 = (n: number) => Math.round(n * 100) / 100;
const r4 = (n: number) => Math.round(n * 10000) / 10000;

export interface SandPartInput {
  volumeMm3: number;
  surfaceAreaMm2: number;
  dimsMm: readonly [number, number, number];
  wallNominalMm: number | null;
  partingLineMm: number | null;
  abovePartingMm: number | null;
  cores: readonly CoreRegion[];
}

export interface SandScenario {
  batchSize: number;
  cavities: number | null;
  mouldingClass: string | null;
  chosenCoreProcess: string | null;
  energyPricePerKwh: number | null;
  energyPriceSource?: string | null;
  energyPriceRef?: SourceRef | null;
  hotBox: HotBoxSettings;
  refractory?: RefractorySettings;
  lifetimeVolume: number | null;
}

export interface SandRouteInput {
  ref: SandReference;
  spec: DomainCalculatorSpec;
  calculators: Readonly<Record<string, ReferenceCalculatorDef>>;
  material: SandMaterial;
  part: SandPartInput;
  machinesByClass: Readonly<Record<string, readonly SandMachine[]>>;
  scenario: SandScenario;
  costContext: CostContext;
}

export interface SandRoute {
  mouldingProcess: string;
  mouldingMachine: string;
  cavities: number;
  lines: ProcessLineCost[];
  gating: GatingSystem;
  flask: SandFlask;
  coresMade: number;
  coresLeftSolid: number;
  material: {
    netKg: number;
    pouredKg: number;
    yieldPct: number;
    boughtKg: number | null;
    costUsd: number | null;
    runs: ReferenceCalcRun[];
  };
  tooling: { perPartUsd: number; items: CoreboxTooling[] };
  coreSandRuns: ReferenceCalcRun[];
  totalUsd: number | null;
  complete: boolean;
  warnings: string[];
}

type BuiltRoute = SandRoute;

interface Attempt {
  route: BuiltRoute | null;
  missing: string[];
}

const isGap = (l: ProcessLineCost) => l.physicsGap != null;

interface Shared {
  ctx: SandFinishContext;
  gating: GatingSystem;
  metal: ReferenceCalcRun;
  coresMade: number;
  coresLeftSolid: number;
  netKg: number;
  pouredKg: number;
  notes: string[];
  before: CostedStep[];
  after: CostedStep[];
  cores: ReturnType<typeof sandCores>['cores'];
}

function sharedFor(
  input: SandRouteInput,
  mould: SandMachine,
  cavities: number,
  cavitiesRef: SourceRef,
): { shared: Shared | null; missing: string[] } {
  const { ref, part, scenario } = input;
  const fail = (...missing: string[]) => ({ shared: null, missing });
  const density = input.material.columns['density_kg_m3'];
  if (density == null || !(density > 0))
    return fail(`${input.material.name}: density_kg_m3`);
  const [l, w, h] = part.dimsMm;
  const netKg = part.volumeMm3 * 1e-9 * density;

  const missingVars = ref.absent({ numbers: ['ingateGap'] });
  const flaskHeight = machineValue(mould, 'flask_height_mm');
  if (flaskHeight == null) missingVars.push(`machine ${mould.name}: flask_height_mm`);
  if (!(part.surfaceAreaMm2 > 0)) missingVars.push('the part surface area');
  if (missingVars.length) return fail(...missingVars);
  const modulus = part.volumeMm3 / part.surfaceAreaMm2;
  const thickness = part.wallNominalMm ?? 2 * modulus;
  const notes: string[] = [];
  if (part.wallNominalMm == null)
    notes.push(
      'Wall thickness not measured: the section is estimated as 2 x volume / surface.',
    );
  const ingates = Math.max(1, Math.ceil(l / ref.number('ingateGap')!));
  const above = part.abovePartingMm ?? h / 2;
  if (part.abovePartingMm == null)
    notes.push(
      'Height above the parting line not measured: half the draw depth is assumed.',
    );

  const base: SandRouteContext = {
    ref,
    spec: input.spec,
    calculators: input.calculators,
    material: input.material,
    part: { netKg, modulusMm: modulus, dimsMm: part.dimsMm, wallNominalMm: thickness },
    cavities,
    cavitiesRef,
    coresPerCasting: 0,
    poured: { perCastingKg: netKg, perMouldKg: netKg * cavities },
    energyPricePerKwh: scenario.energyPricePerKwh,
    energyPriceSource: scenario.energyPriceSource ?? null,
    energyPriceRef: scenario.energyPriceRef ?? null,
    hotBox: scenario.hotBox,
    batchSize: scenario.batchSize,
  };
  const lengthSeed = calculatedSeed(
    l,
    'longest side across the draw direction',
    'Part Length',
    [
      inputStep(
        'Part',
        'mm',
        part.dimsMm.map((v) => r2(v)).join(' x '),
        'CAD: the part across the draw direction (length, width) and along it (height)',
      ),
      resultStep('Part Length', 'mm', l, 'The longest side across the draw direction'),
    ],
  );
  const ingatesRef = calculationRef('Ingates', [
    seedStep('Part length', 'mm', lengthSeed),
    inputStep(
      'ingateGap',
      'mm',
      ref.number('ingateGap')!,
      'Sand casting variable ingateGap',
      { kind: 'variable', domain: SAND_DOMAIN, name: 'ingateGap' },
    ),
    resultStep('Ingates', null, ingates, 'ceil({Part length} / {ingateGap}), at least 1'),
  ]);
  const materialDensityRef: SourceRef = {
    kind: 'material',
    materialId: input.material.id,
    materialName: input.material.name,
    column: 'density_kg_m3',
  };
  const { system: gating, missing: gatingMissing } = designGating({
    netKg,
    volumeMm3: part.volumeMm3,
    modulusMm: modulus,
    densityKgM3: density,
    materialName: input.material.name,
    materialRef: materialDensityRef,
    materialType: input.material.materialType,
    cutCode: input.material.columns['cut_code'] ?? null,
    wallNominalMm: thickness,
    mould: {
      cavities,
      cavitiesRef,
      ingates,
      ingatesRef,
      partLengthMm: lengthSeed,
      copeHeightMm: calculatedSeed(
        flaskHeight! / 2,
        `half the flask height of ${mould.name}`,
        'Cope Height',
        [
          inputStep(
            'Flask height',
            'mm',
            flaskHeight!,
            `machine ${mould.name}: flask_height_mm`,
            {
              kind: 'machine',
              machineId: mould.id,
              machineName: mould.name,
              machineClass: mould.machineClass,
              location: mould.location,
              column: 'flask_height_mm',
            },
          ),
          resultStep(
            'Cope Height',
            'mm',
            flaskHeight! / 2,
            '{Flask height} / 2: the cope is the flask half above the parting plane',
          ),
        ],
      ),
      abovePartingMm:
        part.abovePartingMm != null
          ? calculatedSeed(
              above,
              'measured: casting top above the parting line',
              'Casting Height in Cope',
              [
                inputStep(
                  'Casting Height in Cope',
                  'mm',
                  above,
                  "CAD casting analysis: the casting's top above the parting plane",
                ),
              ],
            )
          : calculatedSeed(
              above,
              'estimate: half the draw depth',
              'Casting Height in Cope',
              [
                inputStep(
                  'Draw depth',
                  'mm',
                  h,
                  'CAD: the part along the draw direction',
                ),
                resultStep(
                  'Casting Height in Cope',
                  'mm',
                  above,
                  'Not measured: {Draw depth} / 2',
                ),
              ],
            ),
    },
    ref,
    spec: input.spec,
    calculators: input.calculators,
  });
  if (!gating) return fail(...gatingMissing);
  notes.push(
    ingateVelocityNote(
      input.material.materialType,
      gating.ingateVelocityMs,
      gating.chokeVelocityMs,
    ),
    RISER_EFFICIENCY_NOTE,
  );

  const metal = runStep(
    base,
    METAL_PER_CASTING,
    null,
    {
      gating_kg: {
        value: gating.gatingKg,
        source: 'Sand Casting - Gating system',
        ref: {
          kind: 'calculation',
          name: GATING_CALCULATOR,
          evidence: null,
          steps: gating.runs.gating.trace,
        },
      },
      risers_kg: {
        value: gating.risersKg,
        source: 'Sand Casting - Risers',
        ref: {
          kind: 'calculation',
          name: RISERS_CALCULATOR,
          evidence: null,
          steps: gating.runs.risers.trace,
        },
      },
    },
    {
      cad: valuesProvider({
        volume_mm3: { value: part.volumeMm3, source: 'part volume (mm³)' },
      }),
    },
    'Poured Weight',
  );
  if (!('run' in metal)) return fail(...metal.reasons);
  const pouredKg = metal.run.value!;
  const yieldNote = referenceYieldNote(
    ref,
    input.material.materialType,
    (100 * netKg) / pouredKg,
  );
  if (yieldNote) notes.push(yieldNote);
  const poured = {
    perCastingKg: pouredKg,
    perMouldKg: pouredKg * cavities,
    ref: {
      kind: 'calculation' as const,
      name: METAL_PER_CASTING,
      evidence: 'part_volume' as const,
      steps: metal.run.trace,
    },
  };

  const cored = sandCores({ ...base, poured }, part.cores);
  if (cored.missing.length) return fail(...cored.missing);
  const coresRef = calculationRef('Cores per casting', [
    inputStep(
      'Cores measured',
      null,
      part.cores.length,
      'CAD casting analysis: the cores the part needs (regions no straight pull of the pattern reaches)',
    ),
    ...(cored.thin > 0
      ? [
          inputStep(
            'minSandCastableHoleDia',
            'mm',
            ref.number('minSandCastableHoleDia') ?? NaN,
            'Sand casting variable minSandCastableHoleDia',
            { kind: 'variable', domain: SAND_DOMAIN, name: 'minSandCastableHoleDia' },
          ),
          inputStep(
            'Left solid',
            null,
            cored.thin,
            'Cores thinner than minSandCastableHoleDia: left solid and machined later',
          ),
        ]
      : []),
    resultStep(
      'Cores',
      null,
      cored.cores.length,
      cored.thin > 0
        ? '{Cores measured} - {Left solid}'
        : 'Every measured core is made of sand',
    ),
  ]);
  const coreSandKgPerMould = cored.cores.reduce((s, c) => s + c.kg, 0) * cavities;
  const ctx: SandFinishContext = {
    ...base,
    poured,
    coresPerCasting: cored.cores.length,
    coresRef,
    surfaceAreaMm2: part.surfaceAreaMm2,
    gates: {
      ingateAreaMm2: gating.ingateAreaMm2,
      ingateWidthMm: gating.ingateWidthMm,
      riserContactMm2: gating.riserContactMm2,
      riserDiameterMm: gating.riserDiameterMm,
      ingateAreaRef: {
        kind: 'calculation',
        name: GATING_CALCULATOR,
        evidence: null,
        steps: gating.runs.gating.trace,
      },
      riserContactRef: calculationRef('Riser Contact', [
        inputStep('Risers', null, gating.risers, 'One riser per ingate'),
        inputStep('Riser Diameter', 'mm', gating.riserDiameterMm, RISERS_CALCULATOR, {
          kind: 'calculation',
          name: RISERS_CALCULATOR,
          evidence: null,
          steps: gating.runs.risers.trace,
        }),
        resultStep(
          'Riser Contact',
          'mm²',
          gating.riserContactMm2,
          '{Risers} x pi x {Riser Diameter}^2 / 4',
        ),
      ]),
    },
    partingLine:
      part.partingLineMm != null
        ? {
            value: part.partingLineMm,
            source: 'measured silhouette along the draw direction',
            ref: { kind: 'cad', evidence: 'parting_perimeter' },
          }
        : {
            value: 2 * (l + w),
            source: 'estimate: box perimeter',
            ref: calculationRef('Parting Line', [
              inputStep(
                'Part length',
                'mm',
                l,
                'CAD: the part across the draw direction, its longer side',
              ),
              inputStep(
                'Part width',
                'mm',
                w,
                'CAD: the part across the draw direction, its shorter side',
              ),
              resultStep(
                'Parting Line',
                'mm',
                2 * (l + w),
                'Not measured: the box perimeter, 2 x ({Part length} + {Part width})',
              ),
            ]),
          },
    coreSandKgPerMould,
    coresCount: cored.cores.length,
  };
  if (part.partingLineMm == null)
    notes.push('Parting line not measured: the box perimeter is used.');

  const common = { batchSize: scenario.batchSize, costContext: input.costContext, ref };
  const machines = (c: string) => input.machinesByClass[c] ?? [];
  const step = (
    process: string,
    machineClass: string,
    evaluate: Parameters<typeof selectAndCost>[0]['evaluate'],
    criteria: string[],
  ): CostedStep =>
    selectAndCost({
      process,
      machineClass,
      machines: machines(machineClass),
      evaluate,
      criteria,
      ...common,
    });
  const wholePart = (s: CostedStep): CostedStep => ({
    ...s,
    line: { ...s.line, actsOnWholePart: true },
  });

  const before: CostedStep[] = [];
  const melt = wholePart(
    step('Melting', 'sand_casting_melting', (m) => meltStep(ctx, m), [
      'The furnace reaches the pouring temperature',
      "The furnace holds one mould's metal (furnaceCapacitySafetyFactor)",
      'A machine hour rate on file or from the HR Rates engine',
    ]),
  );
  before.push(melt);
  for (const core of cored.cores) {
    before.push(
      coreLine({
        ctx,
        core,
        machinesByClass: input.machinesByClass,
        batchSize: scenario.batchSize,
        costContext: input.costContext,
        chosenProcess: scenario.chosenCoreProcess,
      }).step,
    );
  }
  before.push(
    ...coreRefractoryLines(
      ctx,
      scenario.refractory ?? PLANT_REFRACTORY,
      cored.cores.map((c) => c.region),
      { machinesByClass: input.machinesByClass, ...common },
    ),
  );
  const after: CostedStep[] = [
    wholePart(
      step('Pour', 'sand_casting_pour', (m) => pourStep(ctx, m), [
        'The ladle holds one mould',
        'A pouring coefficient for the material',
      ]),
    ),
    wholePart(
      step(
        'Cooling',
        'sand_casting_cooling',
        (m) => coolStep(ctx, m, mould.machineClass === PIT_CLASS),
        ["Chvorinov's rule on the casting's modulus"],
      ),
    ),
    wholePart(
      step('Shakeout', 'sand_casting_shakeout', (m) => shakeoutStep(ctx, m), [
        "The machine takes one mould's metal and core sand",
      ]),
    ),
    step('Degating', 'sand_casting_degating', (m) => degateStep(ctx, m), [
      'A machine that cuts (a feed rate)',
      'It takes the part and cuts across the widest gate or riser',
    ]),
    wholePart(
      step('Cleaning', 'sand_casting_cleaning', (m) => cleanStep(ctx, m), [
        "It takes the part's weight, height and width",
      ]),
    ),
    wholePart(
      step('Finishing', 'sand_casting_finishing', (m) => finishStep(ctx, m), [
        'It takes the part',
        "A grinding speed factor for the material's cut code",
      ]),
    ),
    wholePart(
      step(
        'Visual Inspection',
        'sand_casting_visual_inspection',
        (m) => inspectStep(ctx, m),
        ['A machine hour rate on file'],
      ),
    ),
  ];
  return {
    missing: [],
    shared: {
      ctx,
      gating,
      metal: metal.run,
      coresMade: cored.cores.length,
      coresLeftSolid: cored.thin,
      netKg,
      pouredKg,
      notes,
      before,
      after,
      cores: cored.cores,
    },
  };
}

function routeOn(
  input: SandRouteInput,
  mould: SandMachine,
  mouldingProcess: string,
  cache: Map<string, ReturnType<typeof sharedFor>>,
): Attempt {
  const { ref, part, scenario } = input;
  const fail = (...missing: string[]): Attempt => ({
    route: null,
    missing: missing.map((m) => `${mould.name}: ${m}`),
  });
  const density = input.material.columns['density_kg_m3'];
  if (density == null || !(density > 0))
    return fail(`${input.material.name}: density_kg_m3`);
  const cav = cavitiesPerMould(
    ref,
    mould,
    part.dimsMm,
    part.volumeMm3 * 1e-9 * density,
    scenario.cavities,
  );
  if ('reasons' in cav) return fail(...cav.reasons);
  const cavities = cav.cavities;
  const key = `${machineValue(mould, 'flask_height_mm')}|${cavities}|${mould.machineClass === PIT_CLASS}|${JSON.stringify(cav.ref)}`;
  let built = cache.get(key);
  if (!built) {
    built = sharedFor(input, mould, cavities, cav.ref);
    cache.set(key, built);
  }
  if (!built.shared) return fail(...built.missing);
  const {
    ctx,
    gating,
    netKg,
    pouredKg,
    notes,
    before,
    after,
    cores,
    coresLeftSolid,
    metal: metalRun,
  } = built.shared;
  const cored = { cores, thin: coresLeftSolid };
  const mouldStepResult = selectAndCost({
    process: mouldingProcess,
    machineClass: mould.machineClass,
    machines: [mould],
    evaluate: (m) => mouldStep(ctx, m),
    criteria: ['The flask holds the part with its sand borders'],
    batchSize: scenario.batchSize,
    costContext: input.costContext,
    ref,
  });
  const flask = flaskOf(mould);
  const mouldCoating = mouldRefractoryLines(
    ctx,
    scenario.refractory ?? PLANT_REFRACTORY,
    flask.lengthMm * flask.widthMm * flask.heightMm,
    {
      machinesByClass: input.machinesByClass,
      batchSize: scenario.batchSize,
      costContext: input.costContext,
      ref,
    },
  );
  const steps: CostedStep[] = [...before, mouldStepResult, ...mouldCoating, ...after];
  const lines = steps.map((s) => s.line);
  const gaps = lines.filter(isGap);
  const finalYield =
    steps.reduce(
      (y, s) => y * (s.machine ? (machineValue(s.machine, 'good_part_yield') ?? 1) : 1),
      1,
    ) || 1;
  const perGood = (l: ProcessLineCost): ProcessLineCost =>
    isGap(l)
      ? l
      : {
          ...l,
          setupCost: roundLineCost(l.setupCost / finalYield),
          runCost: roundLineCost(l.runCost / finalYield),
          totalCost: roundLineCost(l.totalCost / finalYield),
          ...(l.otherCostPerPartUsd != null
            ? { otherCostPerPartUsd: roundPerPart(l.otherCostPerPartUsd / finalYield) }
            : {}),
          ...(l.machineCostPerPart != null
            ? { machineCostPerPart: roundPerPart(l.machineCostPerPart / finalYield) }
            : {}),
          ...(l.laborCostPerPart != null
            ? { laborCostPerPart: roundPerPart(l.laborCostPerPart / finalYield) }
            : {}),
        };
  const scaled = lines.map(perGood);
  const warnings = [...notes, ...steps.flatMap((s) => s.warnings)];
  if (cored.thin > 0)
    warnings.push(
      `${cored.thin} core${cored.thin > 1 ? 's' : ''} thinner than minSandCastableHoleDia: left solid and machined later.`,
    );
  warnings.push(
    'Patterns, core coating and core gluing are not costed; sand is not priced (no sand price in the reference data).',
    "Risers are sized by the standard modulus rule (riser modulus 1.2 x the casting's, height 1.5 x diameter, one per ingate); their places on the casting are not chosen.",
    'Furnace Factor is read as energy used / theoretical heat of the melt.',
  );

  let materialCost: number | null = null;
  let boughtKg: number | null = null;
  const runs: ReferenceCalcRun[] = [metalRun];
  const furnace = before[0]!.machine;
  if (furnace) {
    const yieldLoss = machineValue(furnace, 'yield_loss_factor');
    if (yieldLoss == null)
      warnings.push(
        `machine ${furnace.name}: yield_loss_factor is missing: the metal is not costed.`,
      );
    else {
      const m = runStep(
        ctx,
        MATERIAL_COST,
        null,
        {
          net_kg: calculatedSeed(netKg, 'metal per casting', 'Net Weight', [
            inputStep('Part volume', 'mm³', part.volumeMm3, 'CAD: the part volume', {
              kind: 'cad',
              evidence: 'part_volume',
            }),
            inputStep(
              'Density',
              'kg/m³',
              density,
              `${input.material.name}: density_kg_m3`,
              {
                kind: 'material',
                materialId: input.material.id,
                materialName: input.material.name,
                column: 'density_kg_m3',
              },
            ),
            resultStep('Net Weight', 'kg', netKg, '{Part volume} x 1e-9 x {Density}'),
          ]),
          poured_kg: {
            value: pouredKg,
            source: 'metal per casting',
            ...(ctx.poured.ref ? { ref: ctx.poured.ref } : {}),
          },
          furnace_yield_loss_factor: {
            value: yieldLoss,
            source: `machine ${furnace.name}`,
            ref: {
              kind: 'machine',
              machineId: furnace.id,
              machineName: furnace.name,
              machineClass: furnace.machineClass,
              location: furnace.location,
              column: 'yield_loss_factor',
            },
          },
          final_yield: calculatedSeed(
            finalYield,
            'good-part yields of the machines',
            'Final Yield',
            [
              ...steps
                .filter(
                  (st) =>
                    st.machine && machineValue(st.machine, 'good_part_yield') != null,
                )
                .map((st) =>
                  inputStep(
                    st.line.process,
                    null,
                    machineValue(st.machine!, 'good_part_yield')!,
                    `machine ${st.machine!.name}: good_part_yield`,
                    {
                      kind: 'machine',
                      machineId: st.machine!.id,
                      machineName: st.machine!.name,
                      machineClass: st.machine!.machineClass,
                      location: st.machine!.location,
                      column: 'good_part_yield',
                    },
                  ),
                ),
              resultStep(
                'Final Yield',
                null,
                finalYield,
                'The product of the good-part yields of the machines of the route (1 for a machine with none on file)',
              ),
            ],
          ),
        },
        {},
        'Material Cost',
      );
      if ('run' in m) {
        materialCost = m.run.value!;
        boughtKg = m.run.outputs['Bought Weight'] ?? null;
        runs.push(m.run);
      } else warnings.push(...m.reasons);
    }
  }

  const amortized = ref.text('disableInvestmentAmortization') !== 'true';
  const items: CoreboxTooling[] = [];
  if (cored.cores.length > 0 && scenario.lifetimeVolume == null) {
    warnings.push(
      'Core box tooling is not costed: it is amortised over annual volume x production life, and one of them is not set.',
    );
  } else {
    for (let i = 0; i < cored.cores.length; i += 1) {
      const t = coreboxTooling(ctx, scenario.lifetimeVolume!);
      if (t.tooling) items.push(t.tooling);
      else warnings.push(...t.missing);
    }
  }
  const toolingPerPart = amortized ? items.reduce((s, t) => s + t.perPartUsd, 0) : 0;

  const complete = gaps.length === 0 && materialCost != null;
  const processUsd = scaled.reduce((s, l) => s + l.totalCost, 0);
  const totalUsd = complete ? r2(materialCost! + processUsd + toolingPerPart) : null;
  return {
    missing: [],
    route: {
      mouldingProcess,
      mouldingMachine: mould.name,
      cavities,
      lines: scaled,
      gating,
      flask: flaskOf(mould),
      coresMade: cored.cores.length,
      coresLeftSolid: cored.thin,
      material: {
        netKg: r4(netKg),
        pouredKg: r4(pouredKg),
        yieldPct: r2((100 * netKg) / pouredKg),
        boughtKg,
        costUsd: materialCost != null ? r2(materialCost) : null,
        runs,
      },
      tooling: { perPartUsd: r4(toolingPerPart), items },
      coreSandRuns: cored.cores.map((c) => c.run),
      totalUsd,
      complete,
      warnings,
    },
  };
}

export function buildSandRoute(input: SandRouteInput): {
  route: SandRoute | null;
  missing: string[];
} {
  const classes = MOULDING_PROCESSES.filter(
    (p) =>
      !input.scenario.mouldingClass || p.machineClass === input.scenario.mouldingClass,
  );
  const attempts: Array<Attempt & { machine: string }> = [];
  const cache = new Map<string, ReturnType<typeof sharedFor>>();
  for (const p of classes) {
    for (const mould of input.machinesByClass[p.machineClass] ?? []) {
      attempts.push({ ...routeOn(input, mould, p.process, cache), machine: mould.name });
    }
  }
  const routes = attempts.flatMap((a) => (a.route ? [a.route] : []));
  const complete = routes
    .filter((r) => r.complete)
    .sort(
      (a, b) =>
        a.totalUsd! - b.totalUsd! || a.mouldingMachine.localeCompare(b.mouldingMachine),
    );
  const fewest = [...routes].sort(
    (a, b) => a.lines.filter(isGap).length - b.lines.filter(isGap).length,
  )[0];
  const best = complete[0] ?? fewest;
  if (best) {
    const choice = mouldingChoice(attempts, best);
    return {
      route: {
        ...best,
        lines: best.lines.map((l) =>
          l.process === best.mouldingProcess ? { ...l, machineChoice: choice } : l,
        ),
      },
      missing: [],
    };
  }
  const reasons = [...new Set(attempts.flatMap((a) => a.missing))];
  return {
    route: null,
    missing: reasons.length
      ? reasons.slice(0, 8)
      : ['no moulding machines of the sand process classes'],
  };
}

function mouldingChoice(
  attempts: ReadonlyArray<Attempt & { machine: string }>,
  chosen: BuiltRoute,
): MachineChoiceDto {
  return machineChoice({
    rule: 'Cheapest whole route per part (every moulding machine is tried with the whole route: cavities, cores, metal and every step)',
    criteria: [
      'The flask holds the part with its sand borders',
      'Every step of the route has a machine',
    ],
    evals: attempts.map((a) =>
      a.route?.complete
        ? { name: a.route.mouldingMachine, reasons: [], cost: a.route.totalUsd }
        : {
            name: a.machine,
            reasons: a.route
              ? ['a step of the route has no machine']
              : a.missing.slice(0, 1),
          },
    ),
    chosen: chosen.mouldingMachine,
  });
}

function flaskOf(mould: SandMachine): SandFlask {
  return {
    lengthMm: machineValue(mould, 'flask_length_mm') ?? 0,
    widthMm: machineValue(mould, 'flask_width_mm') ?? 0,
    heightMm: machineValue(mould, 'flask_height_mm') ?? 0,
  };
}
