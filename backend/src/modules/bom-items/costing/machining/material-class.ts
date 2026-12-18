import { requestScoped } from '../shared/core/request-cache';

import type { MaterialClass } from './process/cost-machining-engine';

export const MACHINING_CLASSES: readonly MaterialClass[] = [
  'aluminum',
  'mild_steel',
  'stainless',
  'titanium',
  'copper_alloy',
  'tool_steel',
  'plastic',
  'gray_iron_ferritic',
  'gray_iron_pearlitic',
  'ductile_iron_ferritic',
  'ductile_iron_martensitic',
  'malleable_iron_ferritic',
  'malleable_iron_martensitic',
  'magnesium',
  'composite',
];
const isMachiningClass = (v: unknown): v is MaterialClass =>
  (MACHINING_CLASSES as readonly unknown[]).includes(v);

export interface MaterialClassRule {
  materialType: string | null;
  materialClass: string | null;
  cutCode: number | null;
  cutCodeFamily: number | null;
  machiningClass: MaterialClass | null;
  basis: string;
}

const text = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
const same = (a: string | null, b: string | null): boolean =>
  a !== null && b !== null && a.toLowerCase() === b.toLowerCase();

export function resolveMaterialClassRules(
  rows: ReadonlyArray<Record<string, unknown>> | null | undefined,
): MaterialClassRule[] {
  return (rows ?? []).flatMap((row): MaterialClassRule[] => {
    const materialType = text(row['Material Type']),
      materialClass = text(row['Material Class']);
    const family =
      row['Cut Code Family'] == null || row['Cut Code Family'] === ''
        ? null
        : Number(row['Cut Code Family']);
    const cutCode =
      row['Cut Code'] == null || row['Cut Code'] === '' ? null : Number(row['Cut Code']);
    if (cutCode !== null && !(Number.isFinite(cutCode) && cutCode > 0)) return [];
    const machiningClass =
      row['Machining Class'] == null || row['Machining Class'] === ''
        ? null
        : row['Machining Class'];
    if (materialType === null && materialClass === null) return [];
    if (family !== null && !Number.isInteger(family)) return [];
    if (machiningClass !== null && !isMachiningClass(machiningClass)) return [];
    return [
      {
        materialType,
        materialClass,
        cutCode,
        cutCodeFamily: family,
        machiningClass,
        basis: text(row['Basis']) ?? '',
      },
    ];
  });
}

export interface MaterialRecordFacts {
  materialType: string | null;
  materialClass: string | null;
  cutCode: number | null;
}

export interface MachiningClassOfRecord {
  matClass: MaterialClass | null;
  basis: string;
}

export function machiningClassOfRecord(
  rules: readonly MaterialClassRule[],
  record: MaterialRecordFacts,
): MachiningClassOfRecord | null {
  const type = text(record.materialType),
    family =
      record.cutCode != null && Number.isFinite(record.cutCode)
        ? Math.trunc(record.cutCode)
        : null;
  const code =
    record.cutCode != null && Number.isFinite(record.cutCode) ? record.cutCode : null;
  const rule =
    (code !== null
      ? rules.find(
          (r) =>
            same(r.materialType, type) &&
            r.cutCode !== null &&
            Math.abs(r.cutCode - code) < 1e-9,
        )
      : undefined) ??
    (family !== null
      ? rules.find(
          (r) =>
            same(r.materialType, type) &&
            r.cutCode === null &&
            r.cutCodeFamily === family,
        )
      : undefined) ??
    rules.find(
      (r) => same(r.materialType, type) && r.cutCode === null && r.cutCodeFamily === null,
    ) ??
    rules.find(
      (r) =>
        r.materialType === null &&
        r.cutCode === null &&
        r.cutCodeFamily === null &&
        same(r.materialClass, text(record.materialClass)),
    );
  return rule
    ? { matClass: rule.machiningClass, basis: rule.machiningClass ? '' : rule.basis }
    : null;
}

export function standInNote(
  materialType: string | null,
  costedAs: MaterialClass,
  basis: string,
): string {
  return `${materialType ?? 'This material'} has no cutting data of its own yet${basis ? ` (${basis})` : ''}: it is machined here with the cutting data of ${costedAs.replace(/_/g, ' ')}, read from its name.`;
}

const REMEMBERED = Symbol('machining class of the grades this request resolved');
const keyOf = (grade: string): string => grade.trim().toLowerCase();

export function rememberMaterialClass(
  grade: string | null | undefined,
  matClass: MaterialClass,
): void {
  if (typeof grade !== 'string' || grade.trim() === '') return;
  requestScoped(REMEMBERED, () => new Map<string, MaterialClass>())?.set(
    keyOf(grade),
    matClass,
  );
}

export function rememberedMaterialClass(
  grade: string | null | undefined,
): MaterialClass | null {
  if (typeof grade !== 'string' || grade.trim() === '') return null;
  return (
    requestScoped(REMEMBERED, () => new Map<string, MaterialClass>())?.get(
      keyOf(grade),
    ) ?? null
  );
}
