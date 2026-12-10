/**
 * The machining class of a material, from its database record.
 *
 * The cutting data the machining engines work from is keyed by a material class (aluminum, mild_steel, stainless, ...). The class used
 * to be read off the grade's NAME (detectMaterialClass's patterns), with mild steel for any name it did not recognise: a copper alloy
 * named by its number was costed as mild steel, and a grey iron whose name held "Grade 2" as titanium.
 *
 * The database says what a material is: raw_materials.material_type ("Copper", "Gray Iron"), its class (Ferrous / Non-Ferrous /
 * Plastic & Rubber) and its cut code, whose whole number is the cut-code family. Which machining class each of those is, is data too:
 * the staged table material_machining_class (migration 1200), read here. A type the table says has no class of its own yet (cast iron,
 * magnesium, nickel alloys, composites: their cutting data is not reached by a class yet) is costed as it was, by its name, and the
 * cost says so.
 *
 * A costing resolves its material once and remembers the class for the grade (rememberMaterialClass). Every reader of the class in
 * that costing then gets the same answer (detectMaterialClass asks rememberedMaterialClass first), wherever in the engines it sits.
 * Outside a costing, or for a grade no database material matched, the name is read as before.
 */
import { requestScoped } from '../shared/core/request-cache';

import type { MaterialClass } from './process/cost-machining-engine';

export const MACHINING_CLASSES: readonly MaterialClass[] = [
  'aluminum', 'mild_steel', 'stainless', 'titanium', 'copper_alloy', 'tool_steel', 'plastic',
  'gray_iron_ferritic', 'gray_iron_pearlitic', 'ductile_iron_ferritic', 'ductile_iron_martensitic', 'malleable_iron_ferritic', 'malleable_iron_martensitic', 'magnesium',
];
const isMachiningClass = (v: unknown): v is MaterialClass => (MACHINING_CLASSES as readonly unknown[]).includes(v);

/** One row of material_machining_class: what it is about (a type, a type of one cut code or within a cut-code family, or a whole material class) and the class. */
export interface MaterialClassRule {
  materialType: string | null;
  materialClass: string | null;
  /** One cut code of the type (8.2: the pearlitic grey irons), where a family holds kinds the cutting data tells apart. */
  cutCode: number | null;
  cutCodeFamily: number | null;
  /** The machining class of its own; null when its cutting data is not reached by a class yet. */
  machiningClass: MaterialClass | null;
  basis: string;
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
const same = (a: string | null, b: string | null): boolean => a !== null && b !== null && a.toLowerCase() === b.toLowerCase();

/** The staged rows as rules. A row that names nothing, or a class the engines do not know, is left out. */
export function resolveMaterialClassRules(rows: ReadonlyArray<Record<string, unknown>> | null | undefined): MaterialClassRule[] {
  return (rows ?? []).flatMap((row): MaterialClassRule[] => {
    const materialType = text(row['Material Type']), materialClass = text(row['Material Class']);
    const family = row['Cut Code Family'] == null || row['Cut Code Family'] === '' ? null : Number(row['Cut Code Family']);
    const cutCode = row['Cut Code'] == null || row['Cut Code'] === '' ? null : Number(row['Cut Code']);
    if (cutCode !== null && !(Number.isFinite(cutCode) && cutCode > 0)) return [];
    const machiningClass = row['Machining Class'] == null || row['Machining Class'] === '' ? null : row['Machining Class'];
    if (materialType === null && materialClass === null) return [];
    if (family !== null && !Number.isInteger(family)) return [];
    if (machiningClass !== null && !isMachiningClass(machiningClass)) return [];
    return [{ materialType, materialClass, cutCode, cutCodeFamily: family, machiningClass, basis: text(row['Basis']) ?? '' }];
  });
}

/** What the database says of a material: its type, its class, and its cut code. */
export interface MaterialRecordFacts { materialType: string | null; materialClass: string | null; cutCode: number | null }

export interface MachiningClassOfRecord {
  /** The material's own machining class; null when the table says it has none yet. */
  matClass: MaterialClass | null;
  /** Why it has none, in the table's words; empty when it has one. */
  basis: string;
}

/**
 * The machining class of a database material: the rule of its type and its own cut code, else of its type within its cut-code
 * family, else of its type, else of its material class. Null when the table says nothing of it.
 */
export function machiningClassOfRecord(rules: readonly MaterialClassRule[], record: MaterialRecordFacts): MachiningClassOfRecord | null {
  const type = text(record.materialType), family = record.cutCode != null && Number.isFinite(record.cutCode) ? Math.trunc(record.cutCode) : null;
  const code = record.cutCode != null && Number.isFinite(record.cutCode) ? record.cutCode : null;
  const rule = (code !== null ? rules.find((r) => same(r.materialType, type) && r.cutCode !== null && Math.abs(r.cutCode - code) < 1e-9) : undefined)
    ?? (family !== null ? rules.find((r) => same(r.materialType, type) && r.cutCode === null && r.cutCodeFamily === family) : undefined)
    ?? rules.find((r) => same(r.materialType, type) && r.cutCode === null && r.cutCodeFamily === null)
    ?? rules.find((r) => r.materialType === null && r.cutCode === null && r.cutCodeFamily === null && same(r.materialClass, text(record.materialClass)));
  return rule ? { matClass: rule.machiningClass, basis: rule.machiningClass ? '' : rule.basis } : null;
}

/** What a cost says of a material the table gives no class of its own: which cutting data it was costed with, and why. */
export function standInNote(materialType: string | null, costedAs: MaterialClass, basis: string): string {
  return `${materialType ?? 'This material'} has no cutting data of its own yet${basis ? ` (${basis})` : ''}: it is machined here with the cutting data of ${costedAs.replace(/_/g, ' ')}, read from its name.`;
}

// ── What a costing resolved, for the rest of that costing ─────────────────────────────────────────────────────────────────────────

const REMEMBERED = Symbol('machining class of the grades this request resolved');
const keyOf = (grade: string): string => grade.trim().toLowerCase();

/** Remembers the class a grade was resolved to, for the rest of the request. Does nothing outside a request scope. */
export function rememberMaterialClass(grade: string | null | undefined, matClass: MaterialClass): void {
  if (typeof grade !== 'string' || grade.trim() === '') return;
  requestScoped(REMEMBERED, () => new Map<string, MaterialClass>())?.set(keyOf(grade), matClass);
}

/** The class this request resolved the grade to, or null: outside a request scope, or for a grade it did not resolve. */
export function rememberedMaterialClass(grade: string | null | undefined): MaterialClass | null {
  if (typeof grade !== 'string' || grade.trim() === '') return null;
  return requestScoped(REMEMBERED, () => new Map<string, MaterialClass>())?.get(keyOf(grade)) ?? null;
}
