import type {
  CalcSeed,
  ReferenceCalcRun,
  ReferenceCalculatorDef,
} from '../../shared/calculators/reference-calculator';
import type { SandGatingLayout, SourceRef } from '../../../dto/cost-breakdown.dto';
import { calculationRef, inputStep, resultStep } from '../casting-source-refs';
import { runReferenceCalculator } from '../../shared/calculators/reference-calculator';
import type { DomainCalculatorSpec } from '../../shared/calculators/domain-calculator-spec';
import { SAND_DOMAIN, seedsFor, valuesProvider, variableProvider } from './sand-seeds';
import { stagedLookupKey, type SandReference } from './sand-reference';
import { copperAlloyPouringCoefficient, POURS_AS } from './sand-pouring-research';

const LB_PER_KG = 1 / 0.45359237;
const MAX_ITERATIONS = 50;
export const RISERS_CALCULATOR = 'Sand Casting - Risers';
export const GATING_CALCULATOR = 'Sand Casting - Gating system';

type Row = Readonly<Record<string, unknown>>;
const num = (v: unknown): number | null =>
  v === null || v === undefined || v === ''
    ? null
    : Number.isFinite(Number(v))
      ? Number(v)
      : null;

export interface GatingRatio {
  sprue: number;
  runner: number;
  ingate: number;
  systemType: string;
  description: string;
  efficiency: number;
}

export function selectGatingRatio(ref: SandReference): {
  ratio: GatingRatio | null;
  missing: string[];
} {
  const missing = ref.absent({
    numbers: ['sprueMultiplier', 'runnerMultiplier', 'ingateMultiplier'],
    tables: ['tblGatingRatios'],
  });
  if (missing.length) return { ratio: null, missing };
  const [s, r, i] = [
    ref.number('sprueMultiplier')!,
    ref.number('runnerMultiplier')!,
    ref.number('ingateMultiplier')!,
  ];
  const row = ref
    .table('tblGatingRatios')
    .find(
      (g) =>
        num(g['Sprue Multiplier']) === s &&
        num(g['Runner Multiplier']) === r &&
        num(g['Ingate Multiplier']) === i,
    );
  if (!row)
    return {
      ratio: null,
      missing: [`tblGatingRatios has no row for the plant's ratio ${s}:${r}:${i}`],
    };
  return {
    ratio: {
      sprue: s,
      runner: r,
      ingate: i,
      systemType: String(row['System Type']),
      description: String(row['Description']),
      efficiency: num(row['Efficiency Coefficient'])!,
    },
    missing: [],
  };
}

export function solidificationShrinkage(
  ref: SandReference,
  cutCode: number | null,
): { pct: number; source: string; ref: SourceRef } | null {
  if (cutCode == null || !Number.isFinite(cutCode)) return null;
  const family = Math.floor(cutCode);
  const row = ref
    .table('tblSolidificationShrinkage')
    .find((r) => num(r['Material Family']) === family);
  const pct = row ? num(row['Contraction Volume']) : null;
  return pct == null
    ? null
    : {
        pct,
        source: `tblSolidificationShrinkage, material family ${family} (cut code ${cutCode})`,
        ref: {
          kind: 'lookup',
          domain: SAND_DOMAIN,
          table: stagedLookupKey('tblSolidificationShrinkage'),
          column: 'Contraction Volume',
          row: { 'Material Family': family },
        },
      };
}

export function pouringCoefficient(
  ref: SandReference,
  materialType: string | null,
  pounds: number,
  inches: number | null,
): { value: number; source: string } | { missing: string } {
  if (!materialType)
    return {
      missing:
        'the material has no Material Type, which names its tblPouringCoefficients rows',
    };
  const table = ref.table('tblPouringCoefficients');
  const own = table.filter((r) => r['Material Name'] === materialType);
  if (own.length === 0) {
    const copper = copperAlloyPouringCoefficient(materialType, pounds);
    if (copper) return copper;
  }
  const family = own.length > 0 ? materialType : POURS_AS[materialType];
  const rows = own.length > 0 ? own : table.filter((r) => r['Material Name'] === family);
  if (!family || rows.length === 0)
    return { missing: `tblPouringCoefficients has no rows for ${materialType}` };
  const as =
    family === materialType
      ? ''
      : ` (${materialType} is not listed: poured as ${family}, sand-pouring-research.ts)`;
  const byWeight = rows.some((r) => r['Dimension'] === 'weight');
  const x = (r: Row) => (r['Dimension'] === 'weight' ? pounds : inches);
  const hit = rows.find((r) => {
    const v = x(r);
    return (
      v != null &&
      v >= (num(r['Min Dim']) ?? Infinity) &&
      v < (num(r['Max Dim']) ?? -Infinity)
    );
  });
  if (!hit)
    return {
      missing:
        byWeight || inches != null
          ? `tblPouringCoefficients has no ${family} band for ${pounds.toFixed(1)} lb`
          : `the section thickness is not measured, which the ${family} pouring coefficient is read by`,
    };
  const band =
    hit['Dimension'] === 'weight'
      ? `${pounds.toFixed(1)} lb poured per mould`
      : `${inches!.toFixed(2)} in section`;
  return {
    value: num(hit['Coefficient'])!,
    source: `tblPouringCoefficients ${family}, by ${band}${as}`,
  };
}

export interface GatingMould {
  cavities: number;
  cavitiesRef?: SourceRef;
  ingates: number;
  ingatesRef?: SourceRef;
  partLengthMm: CalcSeed;
  copeHeightMm: CalcSeed;
  abovePartingMm: CalcSeed;
}

export interface GatingInput {
  netKg: number;
  volumeMm3: number;
  modulusMm: number;
  densityKgM3: number;
  materialName: string;
  materialRef?: SourceRef;
  materialType: string | null;
  cutCode: number | null;
  wallNominalMm: number | null;
  mould: GatingMould;
  ref: SandReference;
  spec: DomainCalculatorSpec;
  calculators: Readonly<Record<string, ReferenceCalculatorDef>>;
}

export interface GatingSystem {
  ratio: string;
  systemType: string;
  pourTimeS: number;
  effectiveHeadMm: number;
  chokeAreaMm2: number;
  sprueDiameterMm: number;
  sprueHeightMm: number;
  wellDiameterMm: number;
  wellDepthMm: number;
  runnerWidthMm: number;
  runnerHeightMm: number;
  runnerLengthMm: number;
  ingates: number;
  ingateWidthMm: number;
  ingateHeightMm: number;
  ingateLengthMm: number;
  ingateAreaMm2: number;
  chokeVelocityMs: number;
  ingateVelocityMs: number;
  risers: number;
  riserDiameterMm: number;
  riserHeightMm: number;
  riserContactMm2: number;
  gatingKg: number;
  risersKg: number;
  runs: { risers: ReferenceCalcRun; gating: ReferenceCalcRun };
}

export function gatingLayout(g: GatingSystem): SandGatingLayout {
  return {
    sprueDiameterMm: g.sprueDiameterMm,
    sprueHeightMm: g.sprueHeightMm,
    wellDiameterMm: g.wellDiameterMm,
    wellDepthMm: g.wellDepthMm,
    runnerWidthMm: g.runnerWidthMm,
    runnerHeightMm: g.runnerHeightMm,
    runnerLengthMm: g.runnerLengthMm,
    ingates: g.ingates,
    ingateWidthMm: g.ingateWidthMm,
    ingateHeightMm: g.ingateHeightMm,
    ingateLengthMm: g.ingateLengthMm,
    risers: g.risers,
    riserDiameterMm: g.riserDiameterMm,
    riserHeightMm: g.riserHeightMm,
  };
}

export function designGating(input: GatingInput): {
  system: GatingSystem | null;
  missing: string[];
} {
  const fail = (...missing: string[]) => ({ system: null, missing });
  const { ref, mould } = input;
  const { ratio, missing: ratioMissing } = selectGatingRatio(ref);
  if (!ratio) return fail(...ratioMissing);
  const shrinkage = solidificationShrinkage(ref, input.cutCode);
  if (!shrinkage)
    return fail(
      `tblSolidificationShrinkage has no row for the material family of ${input.materialName} (cut code ${input.cutCode ?? 'missing'})`,
    );
  const head = mould.copeHeightMm.value - mould.abovePartingMm.value / 2;
  if (head <= 0)
    return fail(
      `the casting stands ${mould.abovePartingMm.value.toFixed(0)} mm above the parting plane, more than twice the cope's ${mould.copeHeightMm.value.toFixed(0)} mm`,
    );
  const risersSpec = input.spec.calculators.find((c) => c.name === RISERS_CALCULATOR);
  const gatingSpec = input.spec.calculators.find((c) => c.name === GATING_CALCULATOR);
  if (!risersSpec || !gatingSpec)
    return fail('the sand risers and gating calculators are not in the calculator spec');

  const material = valuesProvider({
    density_kg_m3: {
      value: input.densityKgM3,
      source: `${input.materialName}: density (kg/m³)`,
      ...(input.materialRef ? { ref: input.materialRef } : {}),
    },
  });
  const withRef = (seed: CalcSeed, ref: SourceRef | undefined): CalcSeed =>
    ref ? { ...seed, ref } : seed;
  const risersSeeds = seedsFor(risersSpec, {
    cad: valuesProvider({
      modulus_mm: {
        value: input.modulusMm,
        source: 'casting modulus: volume / surface (mm)',
      },
      volume_mm3: { value: input.volumeMm3, source: 'part volume (mm³)' },
    }),
    material,
    engine: valuesProvider({
      risers: withRef(
        { value: mould.ingates, source: 'one per ingate' },
        mould.ingatesRef,
      ),
      shrinkage_pct: {
        value: shrinkage.pct,
        source: shrinkage.source,
        ref: shrinkage.ref,
      },
    }),
  });
  if (risersSeeds.missing.length) return fail(...risersSeeds.missing);
  const risers = runReferenceCalculator(
    input.calculators,
    RISERS_CALCULATOR,
    risersSeeds.seeds,
    'Riser Weight',
  );
  if (risers.value == null) return fail(...risers.missing);
  const risersKg = risers.value;

  const inches = input.wallNominalMm != null ? input.wallNominalMm / 25.4 : null;
  let gatingKg = 0;
  for (let i = 0; i < MAX_ITERATIONS; i++) {
    const perMould = (input.netKg + risersKg + gatingKg) * mould.cavities;
    const coefficient = pouringCoefficient(
      ref,
      input.materialType,
      perMould * LB_PER_KG,
      inches,
    );
    if ('missing' in coefficient) return fail(coefficient.missing);
    const seeded = seedsFor(gatingSpec, {
      material,
      variable: variableProvider(ref),
      lookup: (key) => {
        if (key === 'tblPouringCoefficients.Coefficient')
          return { value: coefficient.value, source: coefficient.source, lookup: true };
        if (key === 'tblGatingRatios.Efficiency Coefficient')
          return {
            value: ratio.efficiency,
            source: `tblGatingRatios ${ratio.description}`,
            lookup: true,
          };
        return null;
      },
      engine: valuesProvider({
        poured_per_mould_kg: {
          value: perMould,
          source: 'net, risers and gating x cavities',
          ref: calculationRef('Poured per Mould', [
            inputStep(
              'Net weight',
              'kg',
              input.netKg,
              'Part volume x the material density',
            ),
            inputStep('Risers', 'kg', risersKg, RISERS_CALCULATOR, {
              kind: 'calculation',
              name: RISERS_CALCULATOR,
              evidence: null,
              steps: risers.trace,
            }),
            inputStep(
              'Gating',
              'kg',
              gatingKg,
              i === 0
                ? 'None yet: the first pass of the gating design'
                : 'The gating of the previous pass of the design (it settles)',
            ),
            inputStep(
              'Cavities',
              null,
              mould.cavities,
              'Cavities per mould',
              mould.cavitiesRef,
            ),
            resultStep(
              'Poured per Mould',
              'kg',
              perMould,
              '({Net weight} + {Risers} + {Gating}) x {Cavities}',
            ),
          ]),
        },
        cavities: withRef(
          { value: mould.cavities, source: 'layout, flask and sand borders' },
          mould.cavitiesRef,
        ),
        cope_height_mm: mould.copeHeightMm,
        above_parting_mm: mould.abovePartingMm,
        part_length_mm: mould.partLengthMm,
        ingates: withRef(
          {
            value: mould.ingates,
            source: 'part length / variable ingateGap, rounded up',
          },
          mould.ingatesRef,
        ),
      }),
    });
    if (seeded.missing.length) return fail(...seeded.missing);
    const run = runReferenceCalculator(
      input.calculators,
      GATING_CALCULATOR,
      seeded.seeds,
      'Gating Weight',
    );
    if (run.value == null) return fail(...run.missing);
    const settled = Math.abs(run.value - gatingKg) <= 1e-9 * Math.abs(run.value);
    gatingKg = run.value;
    if (!settled) continue;
    const out = (name: string) => run.outputs[name]!;
    const riserDiameter = risers.outputs['Riser Diameter']!;
    return {
      missing: [],
      system: {
        ratio: ratio.description,
        systemType: ratio.systemType,
        pourTimeS: out('Pour Time'),
        effectiveHeadMm: out('Effective Head'),
        chokeAreaMm2: out('Choke Area'),
        sprueDiameterMm: out('Sprue Diameter'),
        sprueHeightMm: out('Sprue Height'),
        wellDiameterMm: out('Well Diameter'),
        wellDepthMm: out('Well Depth'),
        runnerWidthMm: out('Runner Width'),
        runnerHeightMm: out('Runner Height'),
        runnerLengthMm: out('Runner Length'),
        ingates: mould.ingates,
        ingateWidthMm: out('Ingate Width'),
        ingateHeightMm: out('Ingate Height'),
        ingateLengthMm: out('Ingate Length'),
        ingateAreaMm2: out('Ingate Area'),
        chokeVelocityMs: out('Choke Velocity'),
        ingateVelocityMs: out('Ingate Velocity'),
        risers: mould.ingates,
        riserDiameterMm: riserDiameter,
        riserHeightMm: risers.outputs['Riser Height']!,
        riserContactMm2: (mould.ingates * Math.PI * riserDiameter * riserDiameter) / 4,
        gatingKg,
        risersKg,
        runs: { risers, gating: run },
      },
    };
  }
  return fail('the gating design does not settle');
}

export interface SandFlask {
  lengthMm: number;
  widthMm: number;
  heightMm: number;
}
