/**
 * The database material a material is stated to be: "AL 6061-T6" on a drawing, "SS 304", "C45", "1.4301".
 *
 * Why it exists: the New page matched a drawing's material to a grade by a rule of its own (every number of three digits or more in the
 * grade's name, the shortest name winning), and the database's own search found nothing for a material written the way a drawing writes
 * it. Two answers for one material, and neither read the database's standards, aliases or properties.
 *
 * Here the stated text is reduced to the designations it carries, each is ranked over the process's materials by the database's own
 * ranking (material-search-ranking.ts: identity, alias, designation, cross-standard), and a material is taken only when it carries the
 * designation as written and the ranking names one best. Anything less is not decided here: the materials it could be are offered, and
 * the person chooses. A material the database holds, but not for this process, is answered with the process's materials closest to it
 * by type and by the properties both have on file.
 *
 * Pure: no database, no model call. Every material and every figure in the answer is a row the caller read from the database.
 */
import { pickUnambiguousBest, rankMaterialMatches, type RankableMaterial } from './material-search-ranking';

/** A database material as a stated one is matched to it: what the ranking reads, and the properties similar materials are told by. */
export interface StatedCandidate extends RankableMaterial {
  materialType?: string | null;
  ultimateTensileStrength?: number | null;
  yieldTensileStrength?: number | null;
  hardness?: number | null;
  hardnessSystem?: string | null;
}

export interface StatedOption<T> { material: T; why: string }

export interface StatedMaterialMatch<T> {
  /**
   * in_process: the process's materials hold it. elsewhere: the database holds it, for another process. nowhere: the database does
   * not hold it (or the text names no designation to find it by).
   */
  found: 'in_process' | 'elsewhere' | 'nowhere';
  /** The material it is, when exactly one of the process's materials is it. Null when several could be, or none is. */
  material: T | null;
  /** How it was found, or why nothing was taken: said to the person. */
  reason: string;
  /** What is offered instead of a decision: the materials it could be (in_process), or the process's materials closest to it (elsewhere). */
  options: StatedOption<T>[];
}

/** The ranking's tiers that say "this is that material": a partial or a descriptive match is a search result, not an identity. */
const IDENTITY_TIERS: ReadonlySet<string> = new Set(['exact', 'alias', 'designation', 'standard']);
/** A temper or a condition written after an alloy: no part of which material it is ("6061-T6" is 6061). */
const TEMPER = /^(t\d{1,4}|h\d{2,3})$/i;
/** A number this long names an alloy by itself ("6061", "304", "4140"); a shorter one needs its letters ("C45" is not "Grade 45"). */
const NUMBER_NAMES_ALONE = 3;
const MAX_OPTIONS = 5;

/** A text as designation tokens: lower case, split on everything but letters, digits and a dot inside a number ("1.4301" stays whole). */
const tokens = (text: string): string[] => text.toLowerCase().replace(/(\d)\.(?=\d)/g, '$1§').split(/[^a-z0-9§]+/).filter(Boolean).map((t) => t.replace(/§/g, '.'));

/**
 * The designations a stated material carries: its words that bear a digit, without a temper. "AL 6061-T6" carries 6061; "EN AW-6082 T6"
 * carries AW-6082; "C 45" carries C45 (a letter or two before a short number is part of the name). A single digit standing alone names
 * nothing ("6061 T6 0 Cold Formed", as a CAD system writes a condition).
 */
export function designationUnits(stated: string): string[] {
  const words = stated.split(/[\s,;/()]+/).filter(Boolean);
  const units: string[] = [];
  words.forEach((word, i) => {
    const unit = word.split('-').filter((part) => !TEMPER.test(part)).join('-').replace(/^[^a-z0-9]+|[^a-z0-9]+$/gi, '');
    if (!/\d/.test(unit) || TEMPER.test(unit)) return;
    const before = words[i - 1] ?? '';
    const short = /^\d{1,2}$/.test(unit) && /^[a-z]{1,2}$/i.test(before);
    if (short) units.push(`${before}${unit}`);
    else if (!/^\d$/.test(unit)) units.push(unit);
  });
  return [...new Set(units)];
}

/** What a material is known by: its names, its standards and its description, as tokens. */
const namesOf = (row: StatedCandidate): string[] =>
  tokens([row.material, row.materialGrade, row.astmStandard, row.dinStandard, row.enStandard, row.jisStandard, row.materialDescription].filter(Boolean).join(' | '));

/**
 * Whether a material carries a designation as written: its tokens in a row ("c" "45" is C45; "ti" "6al" "4v" is Ti-6Al-4V), or, for
 * a number long enough to name an alloy alone, that number whatever standard's letters stand before it (6061 in "AA6061"). A suffix
 * the designation states is part of it (316L is not 316); one it does not state may be a variant of it (304 may be 304L).
 */
function carries(names: readonly string[], unit: string): boolean {
  const wanted = tokens(unit).join('');
  for (let i = 0; i < names.length; i++) {
    let run = '';
    for (let j = i; j < names.length && j < i + 4; j++) {
      run += names[j];
      if (run === wanted) return true;
    }
  }
  const [core = '', number = '', suffix = ''] = /^[a-z]*(\d+(?:\.\d+)?)([a-z]*)$/.exec(wanted)?.slice(0).map((part, i) => (i === 0 ? part.replace(/^[a-z]+/, '') : part)) ?? [];
  if (number.replace('.', '').length < NUMBER_NAMES_ALONE) return false;
  return names.some((name) => {
    const theirs = name.replace(/^[a-z]+/, '');
    return theirs === core || (suffix === '' && theirs.startsWith(number) && /^[a-z]+$/.test(theirs.slice(number.length)));
  });
}

const figure = (value: number | null | undefined): number | null => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null);

/** The properties two materials are compared by, with the words and the unit each is said in. */
const PROPERTIES: ReadonlyArray<{ words: string; unit: string; of: (row: StatedCandidate) => number | null }> = [
  { words: 'density', unit: 'kg/m³', of: (row) => figure(row.densityKgM3) },
  { words: 'tensile strength', unit: 'MPa', of: (row) => figure(row.ultimateTensileStrength) },
  { words: 'yield strength', unit: 'MPa', of: (row) => figure(row.yieldTensileStrength) },
];

/**
 * The materials closest to one, the closest first: of its own type where it has one on file, by how far apart the properties both have
 * on file are (each as a share of the larger). Hardness counts only between two figures of one scale. A material that shares no
 * property with it is still offered, after those that do, and says so.
 */
export function similarMaterials<T extends StatedCandidate>(reference: StatedCandidate, candidates: readonly T[], limit = MAX_OPTIONS): StatedOption<T>[] {
  const type = reference.materialType?.trim().toLowerCase() || null;
  const ofType = type ? candidates.filter((c) => c.materialType?.trim().toLowerCase() === type) : [];
  const pool = ofType.length > 0 ? ofType : candidates;
  const hardnessOf = (row: StatedCandidate) => (row.hardnessSystem && row.hardnessSystem === reference.hardnessSystem ? figure(row.hardness) : null);
  const compared = [...PROPERTIES, { words: 'hardness', unit: reference.hardnessSystem ?? '', of: hardnessOf }];
  return pool.map((material) => {
    const shared = compared.flatMap((p) => {
      const mine = p.of(material), theirs = p.of(reference);
      return mine != null && theirs != null ? [{ ...p, mine, theirs, apart: Math.abs(mine - theirs) / Math.max(mine, theirs) }] : [];
    });
    const apart = shared.length > 0 ? shared.reduce((sum, p) => sum + p.apart, 0) / shared.length : Number.POSITIVE_INFINITY;
    const kind = ofType.length > 0 ? `Same type (${reference.materialType?.trim()})` : 'Another type';
    const why = shared.length > 0
      ? `${kind}: ${shared.map((p) => `${p.words} ${p.mine} against ${p.theirs} ${p.unit}`.trim()).join(', ')}.`
      : `${kind}: no property on file to compare.`;
    return { material, why, apart, shared: shared.length };
  })
    .sort((a, b) => a.apart - b.apart || b.shared - a.shared || (a.material.material ?? '').localeCompare(b.material.material ?? ''))
    .slice(0, limit)
    .map(({ material, why }) => ({ material, why }));
}

/**
 * The materials of a list that a query names: ranked as the database's search ranks them, kept when the ranking says "this is that
 * material" and the material carries one of `units` as written (an alias of the database's own table needs no such proof).
 */
function identities<T extends StatedCandidate>(query: string, units: readonly string[], rows: readonly T[], aliasRowIds: ReadonlySet<string>) {
  const ranked = rankMaterialMatches(query, rows, { aliasRowIds: aliasRowIds.size > 0 ? new Set(aliasRowIds) : undefined });
  return ranked.filter((r) => IDENTITY_TIERS.has(r.tier) && (r.tier === 'alias' || units.length === 0 || units.some((unit) => carries(namesOf(r.row), unit))));
}

/**
 * The stated material among the process's materials, or what to offer in its place. `elsewhere` is the database's other materials (any
 * process), where the stated one is looked for when the process has none of it. `aliasRowIds`: the materials the database's alias
 * table names for the stated text or one of its designations.
 */
export function matchStatedMaterial<T extends StatedCandidate>(
  stated: string, ofProcess: readonly T[], elsewhere: readonly T[], aliasRowIds: ReadonlySet<string> = new Set(),
): StatedMaterialMatch<T> {
  const text = stated.trim();
  const units = designationUnits(text);
  // Each designation is searched as written, and by its number when a standard's letters stand before it ("AA7075" is 7075 too: the
  // database names it "ANSI 7075").
  const searches = units.flatMap((unit) => [unit, ...(/^[a-z]+-?(\d{3,}[a-z]?)$/i.exec(unit)?.slice(1) ?? [])].map((query) => ({ query, unit })));
  const find = (rows: readonly T[]) => {
    // The text as a whole first: a material named outright ("SS304", "Ti-6Al-4V") is that material.
    const whole = identities(text, units, rows, aliasRowIds);
    const named = pickUnambiguousBest(whole).best;
    if (named) return { best: named, tied: [] as typeof whole };
    // Then each designation it carries. Two designations that are two materials ("6061 or 6082") decide nothing.
    const found = searches.map(({ query, unit }) => { const kept = identities(query, [unit], rows, aliasRowIds); return { kept, best: pickUnambiguousBest(kept).best }; });
    const bests = [...new Map(found.flatMap((f) => (f.best ? [[f.best.row, f.best] as const] : []))).values()];
    if (bests.length === 1) return { best: bests[0]!, tied: [] as typeof whole };
    return { best: null, tied: bests.length > 1 ? bests : found.find((f) => f.kept.length > 0)?.kept ?? whole };
  };

  if (units.length === 0 && identities(text, units, ofProcess, aliasRowIds).length === 0 && identities(text, units, elsewhere, aliasRowIds).length === 0) {
    return { found: 'nowhere', material: null, reason: `"${text}" names no grade to look up in the database.`, options: [] };
  }
  const here = find(ofProcess);
  if (here.best) return { found: 'in_process', material: here.best.row, reason: `Found in the database: ${here.best.reason}.`, options: [] };
  if (here.tied.length > 0) {
    return {
      found: 'in_process', material: null,
      reason: `The database holds more than one material that "${text}" could be, and they differ: choose the one that is meant.`,
      options: here.tied.slice(0, MAX_OPTIONS).map((r) => ({
        material: r.row, why: `${r.reason}${figure(r.row.densityKgM3) != null ? `; density ${r.row.densityKgM3} kg/m³` : ''}.`.replace(/^./, (c) => c.toUpperCase()),
      })),
    };
  }
  const there = find(elsewhere);
  const reference = there.best?.row ?? there.tied[0]?.row ?? null;
  if (!reference) return { found: 'nowhere', material: null, reason: `"${text}" is not in the database.`, options: [] };
  return {
    found: 'elsewhere', material: null,
    reason: `"${text}" is in the database as ${reference.material ?? 'a material'} (${reference.materialGroup ?? 'another group'}), which is not a material of this process. These are the process's materials closest to it.`,
    options: similarMaterials(reference, ofProcess),
  };
}
