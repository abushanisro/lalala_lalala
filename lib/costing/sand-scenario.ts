export const SAND_SCENARIO_KEYS = {
  mouldingProcess: 'sandMouldingProcess',
  coreProcess: 'sandCoreProcess',
  energyPrice: 'energyPriceUsdPerKwh',
  cavities: 'cavityCount',
  hotBoxCoreboxTemp: 'hotBoxCoreboxTempC',
  hotBoxCureTemp: 'hotBoxCureTempC',
  hotBoxCuredDepth: 'hotBoxCuredDepthMm',
  refractoryCoat: 'sandRefractoryCoat',
  refractoryDryMethod: 'sandRefractoryDryMethod',
  refractoryDryMinutes: 'sandRefractoryDryMinutes',
  refractoryCoatPrice: 'refractoryCoatingUsdPerKg',
} as const;

export function sandOverrideCount(
  overrides: Readonly<Record<string, unknown>> | null | undefined,
): number {
  return Object.values(SAND_SCENARIO_KEYS).filter((k) => {
    const v = overrides?.[k];
    return (
      (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v !== '')
    );
  }).length;
}

export const REFRACTORY_COAT_CHOICES = [
  { value: 'none', label: 'Not coated' },
  { value: 'mould', label: 'The mould' },
  { value: 'cores', label: 'The cores' },
  { value: 'both', label: 'The mould and the cores' },
] as const;

export const REFRACTORY_DRY_METHODS = [
  { value: 'oven', label: 'Oven' },
  { value: 'air', label: 'Air dry' },
] as const;

export const REFRACTORY_GUIDANCE = {
  dryMinutes:
    "A load's drying time in minutes. Empty: the plant's (oven 19, air 60: defaultOvenDryAndCoolTime, defaultAirDryAndCoolTime). Published: ovens at about 95-205 C dry coated moulds and cores in 10-30 minutes; passive drying in the shop takes 10-20 hours; solvent-based coatings can be burned off in very little time. Take it from the coating's datasheet.",
  price:
    "The coating's price per kg. It is not in the reference data, so nothing is assumed: until you set it, the coating is costed for time and drying only.",
} as const;

export const HOT_BOX_GUIDANCE = {
  coreboxTemp:
    'The core box set point. Empty: 232 °C, the lower bound of the published 450-550 °F (US 5,365,995).',
  cureTemp:
    "The binder's cure temperature. Empty: 48.9 °C, the published 120 °F critical cure temperature (US 5,365,995); your resin's datasheet value wins.",
  curedDepth:
    "The depth of core cured before it is stripped (mm). Empty: 12.7 mm, the upper bound of the published 1/4-1/2 inch skin on massive cores (US 5,365,995); capped at half the core's section.",
} as const;

export const SAND_MOULDING_PROCESSES = [
  'Horizontal Automatic',
  'Vertical Automatic',
  'Manual Std Moldmaking',
  'Manual Floor Moldmaking',
  'Manual Pit Moldmaking',
] as const;

export const SAND_CORE_PROCESSES = [
  'Hot Box',
  'CO2 Cured',
  'No Bake',
  'Oil Core',
  'Shell',
] as const;

export type FieldCommit = number | null | 'invalid';

export function parsePositive(text: string): FieldCommit {
  const t = text.trim();
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? n : 'invalid';
}

export function parseCavities(text: string): FieldCommit {
  const n = parsePositive(text);
  return n === 'invalid' || n === null ? n : Number.isInteger(n) ? n : 'invalid';
}

export const choiceOf = (value: string): string | null => (value === '' ? null : value);
