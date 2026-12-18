import type { SourceRef } from '../../../dto/cost-breakdown.dto';
import type { CadEvidenceKey } from '../../shared/cad-evidence';
import type { DomainSpecCalculator } from '../../shared/calculators/domain-calculator-spec';
import type { CalcSeed } from '../../shared/calculators/reference-calculator';
import { stagedLookupKey, type SandReference } from './sand-reference';

export const SAND_DOMAIN = 'sand_casting';

const CAD_EVIDENCE: Readonly<Record<string, CadEvidenceKey>> = {
  volume_mm3: 'part_volume',
  modulus_mm: 'part_volume',
  area_mm2: 'part_surface',
};

function refOf(kind: SourceKind, key: string, seed: CalcSeed): SourceRef | undefined {
  if (kind === 'variable') return { kind: 'variable', domain: SAND_DOMAIN, name: key };
  if (kind === 'lookup') {
    const dot = key.indexOf('.');
    if (dot < 0) return undefined;
    return {
      kind: 'lookup',
      domain: SAND_DOMAIN,
      table: stagedLookupKey(key.slice(0, dot)),
      column: key.slice(dot + 1),
      row: seed.match?.row ?? null,
    };
  }
  if (kind === 'cad' && CAD_EVIDENCE[key])
    return { kind: 'cad', evidence: CAD_EVIDENCE[key] };
  return undefined;
}

export type SourceKind =
  'cad' | 'material' | 'machine' | 'variable' | 'lookup' | 'scenario' | 'engine';

export type SeedProvider = (key: string) => CalcSeed | null | undefined;
export type SeedProviders = Partial<Record<SourceKind, SeedProvider>>;

const kindOf = (source: object): SourceKind => Object.keys(source)[0] as SourceKind;
const keyOf = (source: object): string => Object.values(source)[0] as string;

export function seedsFor(
  calc: DomainSpecCalculator,
  providers: SeedProviders,
): { seeds: Record<string, CalcSeed>; missing: string[] } {
  const seeds: Record<string, CalcSeed> = {};
  const missing: string[] = [];
  for (const f of calc.fields) {
    if (f.formula || !f.source) continue;
    const kind = kindOf(f.source);
    const key = keyOf(f.source);
    const seed = providers[kind]?.(key);
    if (seed && Number.isFinite(seed.value)) {
      const ref = seed.ref ?? refOf(kind, key, seed);
      seeds[f.name] = ref ? { ...seed, ref } : seed;
    } else missing.push(`${f.name} (${kind}: ${key})`);
  }
  return { seeds, missing };
}

export function variableProvider(ref: SandReference): SeedProvider {
  return (name) => {
    const value = ref.number(name);
    const unit = ref.unit(name) ? ` (${ref.unit(name)})` : '';
    const source = ref.overridden(name)
      ? `Your value for sand casting variable ${name}${unit}: the plant value is ${ref.plantValue(name) ?? 'none'}`
      : `Sand casting variable ${name}${unit}`;
    return value == null ? null : { value, source };
  };
}

export function sandVariableSeed(
  ref: SandReference,
  name: string,
  value: number = ref.number(name) ?? NaN,
  note = '',
): CalcSeed {
  const seed = variableProvider(ref)(name);
  return {
    value,
    source: `${seed?.source ?? `Sand casting variable ${name}`}${note}`,
    ref: { kind: 'variable', domain: SAND_DOMAIN, name },
  };
}

export function valuesProvider(
  values: Readonly<Record<string, CalcSeed | undefined>>,
): SeedProvider {
  return (key) => values[key] ?? null;
}
