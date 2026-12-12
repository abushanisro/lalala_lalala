/**
 * The material a CAD part's own name states: "100-200300-001-a01_K_ AL ALY_6061-T6" is aluminium 6061; "sleeve_single_slit_al6061-t6"
 * too; "SHAFT_SS_316L" is stainless 316L.
 *
 * Why it exists: a part imported from a STEP pack had no material when nothing but its name stated one (no drawing in the pack, no
 * material in the STEP file). With no material it has no weight, so the assembly it is in could not time its loading ("set its
 * material") and its own cost could not be made either (2026-12-10).
 *
 * A name is not a drawing: it holds part numbers, revisions, thread sizes and lengths (".500 LG", "4-20"), and the database's search
 * reads any of them as a designation ("500" is a cast iron grade). So a designation is taken only where a material word stands with
 * it ("AL 6061", "al6061", "SS 304"), the stated-material matcher must name exactly one material for it, and that material must be
 * of the kind the word says (an "AL" that matched a steel is refused). Anything less leaves the part without a material, as before.
 *
 * Pure: no database.
 */
import { matchStatedMaterial, type StatedCandidate } from './stated-material';

/** A material word of a part name, how it is said to the matcher, and the material types (raw_materials.material_type) it means. */
interface Cue { words: RegExp; say: string; kind: RegExp }

const CUES: readonly Cue[] = [
  { words: /^(al|aly|alu|alum|aluminum|aluminium)$/i, say: 'AL', kind: /^alumin/i },
  { words: /^(ss|sst|cres|stainless)$/i, say: 'SS', kind: /stainless/i },
  { words: /^(stl|steel)$/i, say: 'STEEL', kind: /steel/i },
  { words: /^(ti|titanium)$/i, say: 'TI', kind: /titan/i },
  { words: /^brass$/i, say: 'BRASS', kind: /brass/i },
  { words: /^bronze$/i, say: 'BRONZE', kind: /bronze/i },
  { words: /^(cu|copper)$/i, say: 'CU', kind: /copper|brass|bronze/i },
];

/** An alloy designation as names write it: 6061-T6, 304, 316L, 4140, 17-4PH, 6AL-4V. A temper after it is kept for the matcher. */
const DESIGNATION = /^(\d{3,4}[a-z]{0,2}|\d{1,2}-\d{1,2}ph|\d{1,2}al-?\d{1,2}v)(-[th]\d{1,4})?$/i;
/** A material word and its designation written as one: al6061-t6, ss304, ss316l, ti6al4v. */
const FUSED = /^(al|alu|ss|ti)-?(\d{3,4}[a-z]{0,2}|\d{1,2}al-?\d{1,2}v)(-[th]\d{1,4})?$/i;

export interface StatedInName { stated: string; kind: RegExp }

/** The material a part name states as a material word with its designation ("AL 6061-T6"); null when it states none that way. */
export function materialStatedInName(name: string): StatedInName | null {
  const words = name.split(/[\s_]+/).map((w) => w.replace(/^[^a-z0-9]+|[^a-z0-9]+$/gi, '')).filter(Boolean);
  const cueOf = (word: string): Cue | undefined => CUES.find((c) => c.words.test(word));
  for (const [i, word] of words.entries()) {
    const fused = FUSED.exec(word);
    const fusedCue = fused?.[1] ? cueOf(fused[1]) : undefined;
    if (fused?.[1] && fusedCue) return { stated: `${fusedCue.say} ${word.slice(fused[1].length).replace(/^-/, '')}`, kind: fusedCue.kind };
    const cue = cueOf(word);
    if (!cue) continue;
    // "AL ALY 6061-T6": other material words may stand between the first and the designation.
    let j = i + 1;
    while (j < words.length && j <= i + 2 && cueOf(words[j] ?? '')) j++;
    const designation = words[j];
    if (designation && DESIGNATION.test(designation)) return { stated: `${cue.say} ${designation}`, kind: cue.kind };
  }
  return null;
}

/**
 * The database material a part name states, among `metals`: the one the stated-material matcher names outright, and only when it is
 * of the kind the name's material word says. Null when the name states none, or the database does not settle on one.
 */
export function materialFromName<T extends StatedCandidate>(name: string, metals: readonly T[]): { material: T; stated: string } | null {
  const named = materialStatedInName(name);
  if (!named) return null;
  const { material } = matchStatedMaterial(named.stated, metals, []);
  return material && named.kind.test(material.materialType ?? '') ? { material, stated: named.stated } : null;
}
