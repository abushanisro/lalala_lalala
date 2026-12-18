import { readFileSync } from 'fs';
import { Logger } from '@nestjs/common';
import { join } from 'path';
import type { SourceRef } from '../../../dto/cost-breakdown.dto';
import {
  referencePackageRef,
  type PlasticReferencePackageFile,
} from '../../shared/served-reference-tables';

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

const logger = new Logger('InjectionMoldingReference');
const reportedMissing = new Set<string>();

export function readReferenceCsv(file: string): Array<Record<string, string>> {
  let text: string;
  try {
    text = readFileSync(join(__dirname, file), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    if (!reportedMissing.has(file)) {
      reportedMissing.add(file);
      logger.error(
        `Reference file ${file} is not in the build (${join(__dirname, file)}): its values are gaps. Check nest-cli.json assets.`,
      );
    }
    return [];
  }
  const [header, ...body] = parseCsv(text);
  return body
    .filter((r) => r.some((c) => c !== ''))
    .map((r) => Object.fromEntries(header!.map((h, i) => [h, r[i] ?? ''])));
}

export interface ReferenceValue {
  value: number;
  unit: string;
  confidence: string;
  source: string;
  ref: SourceRef;
}

function referenceValue(
  rows: ReadonlyArray<Record<string, string>>,
  keys: Record<string, string>,
  file: PlasticReferencePackageFile,
): ReferenceValue | null {
  const r = rows.find((x) => Object.entries(keys).every(([k, v]) => x[k] === v));
  const value = r ? Number(r['value']) : NaN;
  if (!r || r['value'] === '' || !Number.isFinite(value)) return null;
  return {
    value,
    unit: r['unit'] ?? '',
    confidence: r['confidence'] ?? '',
    source: `reference/${file}: ${r['source_name']}`,
    ref: referencePackageRef(file, 'value', keys),
  };
}

export function weightCheckReference(
  quality: ReadonlyArray<Record<string, string>> = readReferenceCsv(
    'quality-inspection-reference.csv',
  ),
  economics: ReadonlyArray<Record<string, string>> = readReferenceCsv(
    'equipment-economics-reference.csv',
  ),
) {
  const q = (p: string) =>
    referenceValue(
      quality,
      { operation: 'weight_check', parameter: p },
      'quality-inspection-reference.csv',
    );
  const e = (p: string) =>
    referenceValue(economics, { parameter: p }, 'equipment-economics-reference.csv');
  return {
    timePerCheckS: q('time_per_check'),
    samplingInterval: q('sampling_interval'),
    scalePriceUsd: q('scale_price'),
    lifeYr: e('life'),
    maintenancePct: e('annual_maintenance_factor'),
    installationPct: e('installation_factor'),
    salvagePct: e('salvage_factor'),
    uptimePct: e('uptime'),
    utilization: e('utilization'),
    scheduledHours: e('scheduled_hours'),
  };
}
export type WeightCheckReference = ReturnType<typeof weightCheckReference>;

export function insertPullTestReference(
  quality: ReadonlyArray<Record<string, string>> = readReferenceCsv(
    'quality-inspection-reference.csv',
  ),
  economics: ReadonlyArray<Record<string, string>> = readReferenceCsv(
    'equipment-economics-reference.csv',
  ),
) {
  const q = (p: string) =>
    referenceValue(
      quality,
      { operation: 'insert_pull_test', parameter: p },
      'quality-inspection-reference.csv',
    );
  const e = (p: string) =>
    referenceValue(economics, { parameter: p }, 'equipment-economics-reference.csv');
  return {
    sampleHandlingS: q('sample_handling_time'),
    insertSeatS: q('insert_seat_time'),
    pullDisplacementMm: q('pull_displacement'),
    pullSpeedMmPerMin: q('pull_speed'),
    approachReturnS: q('approach_return_time'),
    recordS: q('record_time'),
    testerPriceUsd: q('tester_price'),
    lifeYr: e('life'),
    maintenancePct: e('annual_maintenance_factor'),
    installationPct: e('installation_factor'),
    salvagePct: e('salvage_factor'),
    uptimePct: e('uptime'),
    utilization: e('utilization'),
    scheduledHours: e('scheduled_hours'),
  };
}
export type InsertPullTestReference = ReturnType<typeof insertPullTestReference>;

export interface DryingCondition {
  material: string;
  grade: string;
  tempC: string;
  timeH: string;
  confidence: string;
  source: string;
  row: { material: string; material_grade: string };
}
export interface DryerModel {
  model: string;
  throughputKgH: number;
  ratedKw: number | null;
  priceUsd: number | null;
  priceBasis: string;
  confidence: string;
  source: string;
}

export const dryingRef = (c: DryingCondition, column: string): SourceRef =>
  referencePackageRef('material-drying-reference.csv', column, c.row);
export const dryerRef = (d: DryerModel, column: string): SourceRef =>
  referencePackageRef('dryer-models-reference.csv', column, { model: d.model });

export function dryingConditionFor(
  grade: string | null,
  rows: ReadonlyArray<Record<string, string>> = readReferenceCsv(
    'material-drying-reference.csv',
  ),
): DryingCondition | null {
  const g = ` ${(grade ?? '').toLowerCase().replace(/[^a-z0-9%]+/g, ' ')} `;
  const glass = /\bglass\b|\bgf\b|\bgf\d+|\d+% glass/.test(g);
  const polymer = /\bpa ?11\b|\bnylon(?: type)? 11\b|\btype 11\b|\bpolyamide 11\b/.test(g)
    ? 'PA11'
    : /\bpa ?66\b|\bnylon(?: type)? 66\b|\btype 66\b|\bnylon 6 6\b/.test(g)
      ? 'PA66'
      : /\bpa ?6\b|\bnylon(?: type)? 6\b|\btype 6\b|\bpolyamide 6\b/.test(g)
        ? 'PA6'
        : /\bpolycarbonate\b|\bpc\b/.test(g)
          ? 'PC'
          : /\bpbt\b|\bpolybutylene terephthalate\b/.test(g)
            ? 'PBT'
            : /\bpet\b|\bpolyethylene terephthalate\b/.test(g)
              ? 'PET'
              : /\babs\b|\bacrylonitrile butadiene styrene\b/.test(g)
                ? 'ABS'
                : null;
  if (!polymer) return null;
  const key =
    glass && (polymer === 'PA6' || polymer === 'PA11') ? `${polymer} GF` : polymer;
  const r = rows.find((x) => x['material'] === key);
  if (!r) return null;
  const range = (lo: string, hi: string) => (lo === hi ? lo : `${lo}-${hi}`);
  return {
    material: key,
    grade: r['material_grade']!,
    tempC: range(r['drying_temp_c_min']!, r['drying_temp_c_max']!),
    timeH: range(r['drying_time_h_min']!, r['drying_time_h_max']!),
    confidence: r['confidence']!,
    source: `reference/material-drying-reference.csv: ${r['source_name']}`,
    row: { material: key, material_grade: r['material_grade']! },
  };
}

export function dryerModels(
  rows: ReadonlyArray<Record<string, string>> = readReferenceCsv(
    'dryer-models-reference.csv',
  ),
): DryerModel[] {
  const n = (s: string | undefined) => (s == null || s === '' ? null : Number(s));
  return rows.map((r) => ({
    model: r['model']!,
    throughputKgH: Number(r['nylon_throughput_kg_h']),
    ratedKw: n(r['rated_kw']),
    priceUsd: n(r['price_usd']),
    priceBasis: r['price_basis'] ?? '',
    confidence: r['confidence']!,
    source: `reference/dryer-models-reference.csv: ${r['source_name']}`,
  }));
}

export function equipmentEconomics(
  rows: ReadonlyArray<Record<string, string>> = readReferenceCsv(
    'equipment-economics-reference.csv',
  ),
) {
  const e = (p: string) =>
    referenceValue(rows, { parameter: p }, 'equipment-economics-reference.csv');
  return {
    lifeYr: e('life'),
    maintenancePct: e('annual_maintenance_factor'),
    installationPct: e('installation_factor'),
    salvagePct: e('salvage_factor'),
    uptimePct: e('uptime'),
    utilization: e('utilization'),
    scheduledHours: e('scheduled_hours'),
  };
}

export function gateWidthConstant(
  materialType: string | null | undefined,
  rows: ReadonlyArray<Record<string, string>> = readReferenceCsv(
    'gate-sizing-reference.csv',
  ),
): {
  n: number;
  family: string;
  confidence: string;
  source: string;
  ref: SourceRef;
} | null {
  const type = (materialType ?? '').trim().toLowerCase();
  const listed = (r: Record<string, string>) =>
    (r['material_types'] ?? '').split(';').map((t) => t.trim().toLowerCase());
  const row =
    (type ? rows.find((r) => listed(r).includes(type)) : undefined) ??
    rows.find((r) => listed(r).includes('*'));
  const n = Number(row?.['n']);
  return row && Number.isFinite(n) && n > 0
    ? {
        n,
        family: row['material_family']!,
        confidence: row['confidence']!,
        source: row['source_name']!,
        ref: referencePackageRef('gate-sizing-reference.csv', 'n', {
          material_family: row['material_family']!,
        }),
      }
    : null;
}

export interface SteelTreatment {
  steelGrade: string;
  deliveryCondition: string;
  hardening: boolean;
  stressRelief: boolean;
  confidence: string;
  reviewRequired: boolean;
  source: string;
}

export function steelTreatment(
  grade: string,
  rows: ReadonlyArray<Record<string, string>> = readReferenceCsv(
    'mold-steel-treatment-reference.csv',
  ),
): SteelTreatment | null {
  const r = rows.find((x) => x['steel_grade'] === grade);
  if (!r) return null;
  return {
    steelGrade: r['steel_grade']!,
    deliveryCondition: r['delivery_condition']!,
    hardening: r['heat_treatment_required'] === 'true',
    stressRelief: r['stress_relief_required'] === 'true',
    confidence: r['confidence']!,
    reviewRequired: r['review_required'] === 'true',
    source: r['source_name']!,
  };
}
