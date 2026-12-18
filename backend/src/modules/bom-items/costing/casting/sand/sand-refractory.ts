import type { CostContext } from '../casting-finishing';
import type { CostedStep, SandRouteContext, StepOutcome } from './sand-steps';
import {
  cavitiesSource,
  coresSeed,
  energyBasisOf,
  runStep,
  selectAndCost,
} from './sand-steps';
import type { SourceRef } from '../../../dto/cost-breakdown.dto';
import type { CalcSeed } from '../../shared/calculators/reference-calculator';
import {
  batchSeed,
  calculatedSeed,
  calculationRef,
  costGuideSeed,
  inputStep,
  measuredRef,
  resultStep,
  seedStep,
} from '../casting-source-refs';
import type { SandFinishContext } from './sand-finishing-steps';
import { machineValue, type SandMachine } from './sand-machines';
import { sandVariableSeed, valuesProvider } from './sand-seeds';
import type { CoreRegion } from './sand-cores';

export const REFRACTORY_COAT = 'Sand Casting - Refractory coat';
export const REFRACTORY_DRYING = 'Sand Casting - Refractory drying';
export const CORE_ASSEMBLY = 'Sand Casting - Core assembly';

export const COAT_CHOICES = ['none', 'mould', 'cores', 'both'] as const;
export type RefractoryChoice = (typeof COAT_CHOICES)[number];
export const DRY_METHODS = ['oven', 'air'] as const;
export type DryMethod = (typeof DRY_METHODS)[number];

export interface RefractorySettings {
  coat: RefractoryChoice | null;
  dryMethod: DryMethod | null;
  dryMinutes: number | null;
  pricePerKg: number | null;
}

export const NO_REFRACTORY: RefractorySettings = {
  coat: 'none',
  dryMethod: null,
  dryMinutes: null,
  pricePerKg: null,
};
export const PLANT_REFRACTORY: RefractorySettings = {
  coat: null,
  dryMethod: null,
  dryMinutes: null,
  pricePerKg: null,
};

function coatOf(
  settings: RefractorySettings,
  ref: SandRouteContext['ref'],
): RefractoryChoice {
  return (
    settings.coat ??
    (ref.text('defaultCoreRefractoryCoatingInclusion') === 'true' ? 'cores' : 'none')
  );
}

const DRY_TIME_VARIABLE = {
  oven: 'defaultOvenDryAndCoolTime',
  air: 'defaultAirDryAndCoolTime',
} as const;

const CLASSES = {
  oven: 'sand_casting_refractory_coat_oven_dry',
  air: 'sand_casting_refractory_coat_air_dry',
} as const;
const WORK_CENTRE = CLASSES.air;
export const REFRACTORY_CLASSES: readonly string[] = Object.values(CLASSES);

const fail = (...reasons: string[]): StepOutcome => ({ ok: false, reasons });

function coating(
  ctx: SandRouteContext,
):
  | { rate: number; output: number; density: number; method: string; liquid: string }
  | { missing: string[] } {
  const method = ctx.ref.text('defaultMoldRefractoryCoatingMethod');
  const liquid = ctx.ref.text('defaultRefractoryBaseLiquid');
  if (!method || !liquid)
    return {
      missing: [
        'sand variable defaultMoldRefractoryCoatingMethod and defaultRefractoryBaseLiquid',
      ],
    };
  const row = ctx.ref
    .table('tblRefractoryCoating')
    .find((r) => String(r['Application Method']) === method);
  if (!row)
    return { missing: [`tblRefractoryCoating has no row for the method ${method}`] };
  const consumable = `${liquid} Refractory Coating`;
  const dens = ctx.ref
    .table('processConsumables')
    .find((r) => String(r['Consumable Name']) === consumable);
  if (!dens) return { missing: [`processConsumables has no row for ${consumable}`] };
  const rate = Number(row['Application Rate (m^2 / min)']);
  const output = Number(row['Average Output Volume (L / min)']);
  const density = Number(dens['Density (kg / m^3)']);
  if (![rate, output, density].every((v) => Number.isFinite(v) && v > 0))
    return {
      missing: [
        `the ${method} / ${consumable} rows have no usable rate, output and density`,
      ],
    };
  return { rate, output, density, method, liquid };
}

function crewed(machines: readonly SandMachine[], crew: number): SandMachine[] {
  return machines.map((m) => ({ ...m, operators: crew }));
}

export function coatStep(
  ctx: SandFinishContext,
  m: SandMachine,
  what: 'mould' | 'cores',
  areaMm2: number,
  price: number | null,
  areaRef?: SourceRef,
): StepOutcome {
  const c = coating(ctx);
  if ('missing' in c) return fail(...c.missing);
  const prepVariable =
    what === 'mould'
      ? 'defaultRefractoryCoatingMoldPreparationTime'
      : 'defaultRefractoryCoatingCorePreparationTime';
  const absent = ctx.ref.absent({
    numbers: ['defaultNumMoldRefractoryCoatingApplications', prepVariable],
  });
  if (absent.length) return fail(...absent);
  const r = runStep(
    ctx,
    REFRACTORY_COAT,
    m,
    {
      coat_area_mm2: {
        value: areaMm2,
        source:
          what === 'mould'
            ? "the part's surface (the mould's cavity; the gating channels are not counted)"
            : "the cores' surface, exact from their bodies (casting analysis)",
        ref:
          areaRef ??
          (what === 'mould'
            ? { kind: 'cad', evidence: 'part_surface' }
            : measuredRef(
                'Coated Area',
                'mm²',
                areaMm2,
                "CAD casting analysis: the cores' surface, exact from their bodies",
              )),
      },
      prep_hr: sandVariableSeed(ctx.ref, prepVariable),
      batch_size: batchSeed(ctx.batchSize, 'batch size of the scenario'),
    },
    {
      lookup: valuesProvider({
        'tblRefractoryCoating.Application Rate (m^2 / min)': {
          value: c.rate,
          source: `tblRefractoryCoating: ${c.method}`,
        },
        'tblRefractoryCoating.Average Output Volume (L / min)': {
          value: c.output,
          source: `tblRefractoryCoating: ${c.method}`,
        },
        'processConsumables.Density (kg / m^3)': {
          value: c.density,
          source: `processConsumables: ${c.liquid} Refractory Coating`,
        },
      }),
    },
  );
  if (!('run' in r)) return fail(...r.reasons);
  const mass = r.run.outputs['Coating Mass'];
  const notes = [
    `${what === 'mould' ? 'Mould' : 'Core'} coating: ${c.method}, ${c.liquid} coating (the plant's defaults); ${mass != null ? `${mass.toFixed(3)} kg of coating per casting` : ''}.`,
    ...(what === 'cores'
      ? [
          'The number of coats of a core is the plant default for the mould (defaultNumMoldRefractoryCoatingApplications): the data names none for cores.',
        ]
      : []),
  ];
  let materialCostUsd = 0;
  if (mass != null && price != null) materialCostUsd = mass * price;
  else if (mass != null)
    notes.push(
      `The coating (${mass.toFixed(3)} kg per casting) is not charged: its price is not set in the Cost Guide.`,
    );
  return {
    ok: true,
    sec: r.run.value!,
    run: r.run,
    energyCostUsd: 0,
    materialCostUsd,
    notes,
  };
}

export function dryStep(
  ctx: SandFinishContext,
  m: SandMachine,
  method: DryMethod,
  minutes: CalcSeed,
  item: { volume: CalcSeed; perCasting: CalcSeed },
): StepOutcome {
  const [itemVolumeMm3, itemsPerCasting] = [item.volume.value, item.perCasting.value];
  const oven = method === 'oven';
  const prepVariable = oven
    ? 'defaultRefractoryCoatingOvenDryPreparationTime'
    : 'defaultRefractoryCoatingAirDryPreparationTime';
  const absent = ctx.ref.absent({
    numbers: [
      prepVariable,
      ...(oven ? ['defaultRefractoryCoatOvenAvailableFactor'] : []),
    ],
  });
  if (absent.length) return fail(...absent);
  const bed = ['bed_length_mm', 'bed_width_mm', 'bed_height_mm'].map((k) =>
    machineValue(m, k),
  );
  if (bed.some((v) => v == null || !(v > 0)))
    return fail(`machine ${m.name}: bed length, width and height`);
  const factor = oven ? ctx.ref.number('defaultRefractoryCoatOvenAvailableFactor')! : 1;
  const priced = ctx.energyPricePerKwh != null;
  const r = runStep(
    ctx,
    REFRACTORY_DRYING,
    m,
    {
      item_volume_mm3: item.volume,
      items_per_casting: item.perCasting,
      available_factor: oven
        ? sandVariableSeed(
            ctx.ref,
            'defaultRefractoryCoatOvenAvailableFactor',
            factor,
            ' (racking space)',
          )
        : calculatedSeed(
            1,
            'an air-dry area has no racking factor in the data',
            'Available Factor',
            [
              inputStep(
                'Racking factor',
                null,
                'none',
                "The data gives an air-dry area no racking factor (defaultRefractoryCoatOvenAvailableFactor is the oven's)",
              ),
              resultStep('Available Factor', null, 1, 'The whole area is available: 1'),
            ],
          ),
      prep_hr: sandVariableSeed(ctx.ref, prepVariable),
      batch_size: batchSeed(ctx.batchSize, 'batch size of the scenario'),
    },
    { scenario: valuesProvider({ refractory_dry_minutes: minutes }) },
  );
  if (!('run' in r)) return fail(...r.reasons);
  const perLoad = r.run.outputs['Items per Load'];
  if (perLoad == null || perLoad < 1)
    return fail(
      `one item (${(itemVolumeMm3 / 1e9).toFixed(3)} m³) does not fit the bed less racking`,
    );
  const kwh = r.run.outputs['Energy'] ?? 0;
  const notes =
    kwh > 0 && !priced
      ? [
          `The drying energy (${kwh.toFixed(3)} kWh per casting) is not charged: no energy price for the location or in the Cost Guide.`,
        ]
      : [];
  return {
    ok: true,
    sec: r.run.value!,
    run: r.run,
    energyCostUsd: priced ? kwh * ctx.energyPricePerKwh! : 0,
    notes,
    ...(priced && kwh > 0 ? { energyBasis: energyBasisOf(ctx) } : {}),
  };
}

export function coreAssemblyStep(
  ctx: SandFinishContext,
  m: SandMachine,
  cores: number,
): StepOutcome {
  const absent = ctx.ref.absent({ numbers: ['singleCoreAssemblyTime'] });
  if (absent.length) return fail(...absent);
  const r = runStep(ctx, CORE_ASSEMBLY, m, {
    cores_per_casting: {
      ...coresSeed(ctx, 'cores made of sand in each casting'),
      value: cores,
    },
  });
  if (!('run' in r)) return fail(...r.reasons);
  return {
    ok: true,
    sec: r.run.value!,
    run: r.run,
    energyCostUsd: 0,
    notes: [
      "Core gluing is costed at the plant's work-centre rate with one operator; the time per glue (singleCoreAssemblyTime) is read in seconds.",
    ],
  };
}

interface Common {
  machinesByClass: Readonly<Record<string, readonly SandMachine[]>>;
  batchSize: number;
  costContext: CostContext;
  ref: SandRouteContext['ref'];
}

export function coreRefractoryLines(
  ctx: SandFinishContext,
  settings: RefractorySettings,
  cores: readonly CoreRegion[],
  common: Common,
): CostedStep[] {
  const out: CostedStep[] = [];
  const machines = (c: string) => common.machinesByClass[c] ?? [];
  const step = (
    process: string,
    cls: string,
    crew: number | null,
    evaluate: (m: SandMachine) => StepOutcome,
    criteria: string[],
  ): CostedStep =>
    selectAndCost({
      process,
      machineClass: cls,
      machines: crew == null ? machines(cls) : crewed(machines(cls), crew),
      evaluate,
      criteria,
      ...common,
    });
  const operators = ctx.ref.number('defaultMoldRefractoryCoatingNumOperators');
  const coat = coatOf(settings, ctx.ref);
  const coats = coat === 'cores' || coat === 'both';
  if (coats && cores.length > 0) {
    const areas = cores.map((c) => c.areaMm2);
    const area = areas.every((a): a is number => a != null)
      ? areas.reduce((s, a) => s + a, 0)
      : null;
    const areaRef =
      area == null
        ? undefined
        : calculationRef('Coated Area', [
            ...cores.map((c, i) =>
              inputStep(
                `Core ${i + 1}`,
                'mm²',
                c.areaMm2!,
                `CAD casting analysis: the surface of core ${i + 1}, exact from its body`,
              ),
            ),
            resultStep('Coated Area', 'mm²', area, 'The sum over the cores'),
          ]);
    out.push(
      step(
        'Core Refractory Coat',
        WORK_CENTRE,
        operators ?? 1,
        (m) =>
          area == null
            ? fail(
                'a core has no measured surface (no core body): re-run the casting analysis',
              )
            : coatStep(ctx, m, 'cores', area, settings.pricePerKg, areaRef),
        [
          'A work-centre rate on file',
          "The cores' surface is measured (casting analysis)",
        ],
      ),
    );
    const boxes = cores.reduce((s, c) => s + c.sizeMm[0] * c.sizeMm[1] * c.sizeMm[2], 0);
    out.push(
      dryLine(ctx, settings, step, 'cores', {
        volume: calculatedSeed(
          boxes,
          "the casting's cores together (their boxes)",
          'Item Volume',
          [
            ...cores.map((c, i) =>
              inputStep(
                `Core ${i + 1} box`,
                'mm³',
                c.sizeMm[0] * c.sizeMm[1] * c.sizeMm[2],
                `CAD casting analysis: core ${i + 1}'s box, ${c.sizeMm.map((v) => Math.round(v * 10) / 10).join(' x ')} mm`,
              ),
            ),
            resultStep(
              'Item Volume',
              'mm³',
              boxes,
              'The cores of one casting dried together: the sum of their boxes',
            ),
          ],
        ),
        perCasting: calculatedSeed(
          1,
          'one set of cores per casting',
          'Items per Casting',
          [
            seedStep(
              'Cores per casting',
              null,
              coresSeed(ctx, 'the sand cores of one casting'),
            ),
            resultStep(
              'Items per Casting',
              null,
              1,
              'The cores of a casting are dried as one set',
            ),
          ],
        ),
      }),
    );
  }
  if (cores.length > 1) {
    out.push(
      step(
        'Core assembly',
        WORK_CENTRE,
        1,
        (m) => coreAssemblyStep(ctx, m, cores.length),
        ['A work-centre rate on file', 'singleCoreAssemblyTime in the data'],
      ),
    );
  }
  return out;
}

export function mouldRefractoryLines(
  ctx: SandFinishContext,
  settings: RefractorySettings,
  flaskVolumeMm3: number,
  common: Common,
): CostedStep[] {
  const coat = coatOf(settings, ctx.ref);
  if (!(coat === 'mould' || coat === 'both')) return [];
  const machines = (c: string) => common.machinesByClass[c] ?? [];
  const step = (
    process: string,
    cls: string,
    crew: number | null,
    evaluate: (m: SandMachine) => StepOutcome,
    criteria: string[],
  ): CostedStep =>
    selectAndCost({
      process,
      machineClass: cls,
      machines: crew == null ? machines(cls) : crewed(machines(cls), crew),
      evaluate,
      criteria,
      ...common,
    });
  const operators = ctx.ref.number('defaultMoldRefractoryCoatingNumOperators');
  return [
    step(
      'Mold Refractory Coat',
      WORK_CENTRE,
      operators ?? 1,
      (m) => coatStep(ctx, m, 'mould', ctx.surfaceAreaMm2, settings.pricePerKg),
      ['A work-centre rate on file', "The part's surface is measured"],
    ),
    dryLine(ctx, settings, step, 'mould', {
      volume: calculatedSeed(
        flaskVolumeMm3,
        "a flask (the mould's two halves)",
        'Item Volume',
        [
          inputStep(
            'Flask',
            'mm³',
            flaskVolumeMm3,
            "The moulding machine's flask: flask_length_mm x flask_width_mm x flask_height_mm",
          ),
          resultStep(
            'Item Volume',
            'mm³',
            flaskVolumeMm3,
            "A mould is dried as its flask (the mould's two halves)",
          ),
        ],
      ),
      perCasting: calculatedSeed(
        1 / ctx.cavities,
        'one flask makes one casting per cavity',
        'Items per Casting',
        [
          seedStep('Cavities', null, cavitiesSource(ctx)),
          resultStep(
            'Items per Casting',
            null,
            1 / ctx.cavities,
            '1 / {Cavities}: one flask makes one casting per cavity',
          ),
        ],
      ),
    }),
  ];
}

type StepFn = (
  process: string,
  cls: string,
  crew: number | null,
  evaluate: (m: SandMachine) => StepOutcome,
  criteria: string[],
) => CostedStep;

function dryLine(
  ctx: SandFinishContext,
  settings: RefractorySettings,
  step: StepFn,
  what: 'mould' | 'cores',
  item: { volume: CalcSeed; perCasting: CalcSeed },
): CostedStep {
  const lineFor = (method: DryMethod): CostedStep => {
    const oven = method === 'oven';
    const cls = oven ? CLASSES.oven : CLASSES.air;
    const crewVariable = oven
      ? 'defaultRefractoryOvenDryNumberLaborers'
      : 'defaultRefractoryAirDryNumberLaborers';
    const process = `Refractory Coat ${oven ? 'Oven' : 'Air'} Dry (${what === 'mould' ? 'mould' : 'cores'})`;
    const plant = ctx.ref.number(DRY_TIME_VARIABLE[method]);
    const minutes: CalcSeed | null =
      settings.dryMinutes != null
        ? costGuideSeed(
            'Drying Time',
            'min',
            settings.dryMinutes,
            'sandRefractoryDryMinutes',
            `the plant's ${DRY_TIME_VARIABLE[method]}`,
            'drying time for a load, set in the Cost Guide (min)',
          )
        : plant != null
          ? sandVariableSeed(ctx.ref, DRY_TIME_VARIABLE[method], plant)
          : null;
    return step(
      process,
      cls,
      ctx.ref.number(crewVariable) ?? 1,
      (m) =>
        minutes == null
          ? fail(
              `no drying time: none set in the Cost Guide and no ${DRY_TIME_VARIABLE[method]} in the plant data`,
            )
          : dryStep(ctx, m, method, minutes, item),
      [
        'A work-centre rate on file',
        'The item fits the bed less racking',
        'A drying time (Cost Guide, else the plant data)',
      ],
    );
  };
  if (settings.dryMethod) return lineFor(settings.dryMethod);
  const both = DRY_METHODS.map(lineFor);
  const costed = both
    .filter((s) => s.line.physicsGap == null)
    .sort((a, b) => a.line.totalCost - b.line.totalCost);
  return costed[0] ?? both[0]!;
}
