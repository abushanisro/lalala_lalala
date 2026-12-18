import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import {
  GPPS_REFERENCE_MATERIAL,
  PLASTIC_LOOKUP_KEYS,
  resolvePlasticReference,
  type PlasticReference,
  type PlasticReferenceRows,
  SECONDARY_VARIABLE_KEYS,
  SECONDARY_LOOKUP_KEYS,
  MOLD_COMPONENT_VARIABLE_KEYS,
} from '../../../../../modules/bom-items/costing/plastic-molding/plastic-reference';
import type { MaterialClampProperties } from '../../../../../modules/bom-items/costing/plastic-molding/clamp-force';
import type { RealResinInputs } from '../../../../../modules/bom-items/costing/plastic-molding/process/cycle-time';

const MEMORY = join(__dirname, '../../../../../../../memory');
const DIR = join(MEMORY, 'plastic modeling');

function memoryFolder(name: string): string {
  const entry = readdirSync(MEMORY).find((e) => e.toLowerCase() === name.toLowerCase());
  if (!entry) throw new Error(`memory/ has no folder "${name}"`);
  return join(MEMORY, entry);
}

function parseCsv(text: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let row: string[] = [],
    cell = '',
    q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (q) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  const [header, ...body] = rows;
  return body.map((r) =>
    Object.fromEntries(header!.map((h, i) => [h.trim(), r[i] ?? ''])),
  );
}
const read = (rel: string) =>
  parseCsv(readFileSync(join(DIR, rel), 'utf-8').replace(/^\uFEFF/, ''));

export function realReferenceRows(): PlasticReferenceRows {
  const secondary = parseCsv(
    readFileSync(
      join(memoryFolder('secondary process'), 'variables_inherited.csv'),
      'utf-8',
    ).replace(/^\uFEFF/, ''),
  )
    .filter((r) =>
      (SECONDARY_VARIABLE_KEYS as readonly string[]).includes(r['Variable Name']!),
    )
    .map((r) => ({ key: r['Variable Name']!, value: r['String Value'] ?? null }));
  const components = parseCsv(
    readFileSync(
      join(memoryFolder('Assembly plastic molding'), 'plastic_molding_variables.csv'),
      'utf-8',
    ).replace(/^\uFEFF/, ''),
  )
    .filter((r) =>
      (MOLD_COMPONENT_VARIABLE_KEYS as readonly string[]).includes(r['Variable Name']!),
    )
    .map((r) => ({ key: r['Variable Name']!, value: r['String Value'] ?? null }));
  const variables = [
    ...read('variables/digital_factory_variables.csv').map((r) => ({
      key: r['variableName']!,
      value: r['stringValue'] ?? null,
    })),
    ...secondary,
    ...components,
  ];
  const fileOf = (k: string) =>
    k.startsWith('digital_factory_') ? `process/${k}.csv` : `lookup/${k}__records.csv`;
  const secondaryLookups = SECONDARY_LOOKUP_KEYS.map((k) => [
    k,
    parseCsv(
      readFileSync(
        join(memoryFolder('secondary process'), 'lookup', `${k}.csv`),
        'utf-8',
      ).replace(/^\uFEFF/, ''),
    ),
  ]);
  const lookups = Object.fromEntries([
    ...PLASTIC_LOOKUP_KEYS.map((k) => [k, read(fileOf(k))]),
    ...secondaryLookups,
  ]);
  const gps = read('materials_final.csv').find(
    (r) => r['name'] === GPPS_REFERENCE_MATERIAL,
  );
  const gppsMaterial = gps
    ? Object.fromEntries(
        Object.entries(gps).map(([k, v]) => [
          k,
          v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : v,
        ]),
      )
    : undefined;
  return { variables, lookups, ...(gppsMaterial ? { gppsMaterial } : {}) };
}

export function realPlasticReference(): PlasticReference {
  const { reference, missing } = resolvePlasticReference(realReferenceRows());
  if (!reference) throw new Error(`Plastic reference missing: ${missing.join('; ')}`);
  return reference;
}

export function realMaterialClamp(name: string): MaterialClampProperties {
  const row = read('materials_final.csv').find((r) => r['name'] === name);
  if (!row) throw new Error(`no reference material ${name}`);
  return {
    injectionPressureMaxMpa: Number(row['processingParameters.injectionPressureMaxMPa']),
    flowLengthRatio: Number(row['processingParameters.flowLengthRatio']),
    referenceMaterial: name,
  };
}

export function realPress(name: string): {
  maxTonnage: number;
  shotCapacityGrams: number;
  timing: { injectionRateMm3PerS: number | null; dryCycleTimeS: number | null };
  mhrUsd: number;
  goodPartYield: number;
} {
  const row = read('machine/injection_molding_machines.csv').find(
    (r) => r['name'] === name,
  );
  if (!row) throw new Error(`no press ${name}`);
  const n = (v: string | undefined) => (v == null || v === '' ? null : Number(v));
  return {
    maxTonnage: Number(row['limits.clampingForceKn']) / 9.80665,
    shotCapacityGrams: Number(row['limits.shotSizeGppsG']),
    timing: {
      injectionRateMm3PerS: n(row['rates.injectionRateMm3PerS']),
      dryCycleTimeS: n(row['time.dryCycleTimeS']),
    },
    mhrUsd:
      Number(row['accounting.directOverheadRateUsdPerHr']) +
      Number(row['accounting.indirectOverheadRateUsdPerHr']),
    goodPartYield: Number(row['yields.goodPartYield']),
  };
}

export function realResinInputs(name: string): RealResinInputs {
  const row = read('materials_final.csv').find((r) => r['name'] === name);
  if (!row) throw new Error(`no reference material ${name}`);
  const n = (k: string) => (row[k] === '' || row[k] == null ? null : Number(row[k]));
  return {
    meltingTempC: n('thermalProperties.meltingTempC'),
    moldTempC: n('thermalProperties.moldTempC'),
    ejectionTempC: n('thermalProperties.ejectDeflectionTempC'),
    specificHeatMeltJgC: n('physicalProperties.specificHeatOfMeltJgC'),
    thermalConductivityMeltWMK: n('physicalProperties.thermalConductivityOfMeltWattsMC'),
    densityOfMeltKgM3: n('physicalProperties.densityOfMeltKgM3'),
  };
}

export function allRealPresses(): Array<{
  name: string;
  maxTonnage: number;
  shotCapacityGrams: number;
  tieBarXMm: number;
  tieBarYMm: number;
  timing: { injectionRateMm3PerS: number | null; dryCycleTimeS: number | null };
  mhrUsd: number;
  goodPartYield: number;
}> {
  return read('machine/injection_molding_machines.csv').map((row) => ({
    name: row['name']!,
    maxTonnage: Number(row['limits.clampingForceKn']) / 9.80665,
    shotCapacityGrams: Number(row['limits.shotSizeGppsG']),
    tieBarXMm: Number(row['limits.tieBarDistanceHorMm']),
    tieBarYMm: Number(row['limits.tieBarDistanceVertMm']),
    timing: {
      injectionRateMm3PerS: row['rates.injectionRateMm3PerS']
        ? Number(row['rates.injectionRateMm3PerS'])
        : null,
      dryCycleTimeS: row['time.dryCycleTimeS'] ? Number(row['time.dryCycleTimeS']) : null,
    },
    mhrUsd:
      Number(row['accounting.directOverheadRateUsdPerHr']) +
      Number(row['accounting.indirectOverheadRateUsdPerHr']),
    goodPartYield: Number(row['yields.goodPartYield']),
  }));
}

export function realOperationCatalog(): Record<string, string[]> {
  const rows = parseCsv(
    readFileSync(join(DIR, 'process', 'digital_factory_operations.csv'), 'utf8'),
  );
  const byProcess: Record<string, string[]> = {};
  for (const r of rows) (byProcess[r.process!] ??= []).push(r.processName!);
  return byProcess;
}

export function realMaterialNames(): string[] {
  return read('materials_final.csv')
    .map((r) => r['name']!)
    .filter((n) => n);
}

export function realCureTimeMin(name: string): number | null {
  const row = read('materials_final.csv').find((r) => r['name'] === name);
  const v = row?.['processingParameters.cureTimeMin'];
  return v === undefined || v === '' ? null : Number(v);
}

export function realFillFactorRows(): Array<{
  attribute: string;
  number: number;
  factor: number;
}> {
  return read('lookup/injectionTimeAdjustmentFactors__records.csv').map((r) => ({
    attribute: r['attribute']!,
    number: Number(r['number']),
    factor: Number(r['adjustment_factor']),
  }));
}

export function realRimMachines(): Array<{
  name: string;
  injectionRateMm3PerS: number;
  dryCycleTimeS: number;
}> {
  return read('machine/reaction_injection_molding_machines.csv').map((r) => ({
    name: r['name']!,
    injectionRateMm3PerS: Number(r['rates.injectionRateMm3PerS']),
    dryCycleTimeS: Number(r['time.dryCycleTimeS']),
  }));
}

export function realDfmReference(): {
  severity: Array<Record<string, string>>;
  adviceRules: Array<Record<string, string>>;
  smallHoleDiamBorderMm: number | null;
  version: string;
} {
  const small = read('variables/digital_factory_variables.csv').find(
    (r) => r['variableName'] === 'smallHoleDiamBorder',
  );
  return {
    severity: read('lookup/manufacturabilitySeverity__records.csv'),
    adviceRules: read('lookup/adviceRules.csv'),
    smallHoleDiamBorderMm: small ? Number(small['stringValue']) : null,
    version: 'test',
  };
}
