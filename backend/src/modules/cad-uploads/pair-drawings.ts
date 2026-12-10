/**
 * Which part of a pack each of its drawings is of, decided from the names alone.
 *
 * Why it exists: a pack sent for a quote holds each part's model and, beside it, the part's drawing. The import read the models
 * and listed every drawing as "not a STEP file", so the material, the finish and the weight the drawing states never reached the
 * part. A pack named "Vacuum Casting" with two polycarbonate covers was costed as an aluminium casting.
 *
 * A drawing is given to a part only when a rule says so, in this order, the first that answers deciding:
 *   1. same name: the drawing is named as a model file is ("805-01-00303_FRONT CVR.pdf" beside "805-01-00303_FRONT CVR.STEP"),
 *      in the same folder, else anywhere in the pack when only one model file has that name; then the same, with what says nothing
 *      about which part is meant taken out of both names (a revision, a sheet number, the word "drawing");
 *   2. name words: every word of a part's name is in the drawing's name, or every word of the drawing's name is in the part's
 *      ("Front Cover drawing rev B.pdf" for the part "Front Cover"). The part with the most words in common wins, and it must
 *      win alone;
 *   3. the only model: a drawing whose name says nothing, beside the only model file of its folder (else of the pack), when it is
 *      the only such drawing there.
 * Two parts that fit a drawing equally well are not chosen between: the drawing is left unpaired and the reason says which
 * they were. A part keeps one drawing; when two are of the same part, the one found by the earlier rule is kept (then a PDF
 * before a picture, then the shorter name).
 *
 * What a drawing is paired with: the line made from a model file (its part, or the assembly a file of several parts opens with),
 * or, by rule 2, one part inside such a file. A file of several parts is often one part and its hardware (a moulded cover with
 * its threaded inserts), and its drawing is then the drawing of that part too: when one part makes up nine tenths or more of the
 * material the file holds, by the volumes measured and the quantities used, the drawing is kept with that part as well as with the
 * assembly. Where no part is that much of it, or a part was not measured, it stays with the assembly alone.
 *
 * Drawings sent on their own: an assembly's models are often sent in one zip and its drawings in another. The second zip holds no
 * model, so its drawings are paired with the parts the BOM already holds (`linesOfBom`), by the same rules. Such a part also goes
 * by its own name and its part number (`sameAs`): a drawing named exactly as either is its drawing by rule 1, as one named as its
 * model file is. Its model lies in no folder of the zip, so no drawing is beside it: the folder steps of rules 1 and 3 are left
 * out, and the reasons say "of the BOM" where they say "of the pack" (`IN_BOM`).
 *
 * How: three maps built once from the pack's lines (name key -> model files, by folder and for the pack; word -> candidates), so
 * each drawing is answered by lookups of its own words. For d drawings and n lines of w words each: O((d + n) x w).
 *
 * Pure: no database, no network.
 */
import type { PlannedItem } from './plan-items';

export type PairedBy = 'same_name' | 'name_words' | 'only_model';

/**
 * What a drawing is of: the line a model file opens with (`file`), one part by its id (`definition`), or both: a file that is one
 * part, and a file of several whose main part is known. `name`: the name of the line it was paired with, to say it by.
 */
export interface DrawingTarget { file: string | null; definition: string | null; name: string }

export type DrawingPairing =
  | { path: string; paired: true; target: DrawingTarget; by: PairedBy }
  | { path: string; paired: false; reason: string };

/**
 * A line of the import as far as pairing reads it. `sameAs`: other names a drawing may carry to be this line's by the same-name
 * rule, beside its model file's. A pack's lines have none (the part numbers an import gives its lines are made from their names);
 * a part that is already in a BOM has its own name and its part number.
 */
export type PairableItem = Pick<PlannedItem, 'key' | 'parentKey' | 'name' | 'file' | 'definition' | 'quantity' | 'measured'> & { sameAs?: readonly string[] };

/** What drawings are paired among: the lines of their own pack, or the parts a BOM already holds. */
export interface PairedAmong {
  /**
   * Whether the model files lie in the folders the drawings lie in. True of a pack's own models, where a drawing beside a model is
   * that model's before any other of the name. False of the models of parts made earlier: they lie in no folder of this pack, so
   * no drawing is beside one of them.
   */
  beside: boolean;
  /** What several lines of one name are, in a reason: "2 <sameName> have its name". */
  sameName: string;
  /** What several lines that fit equally are: "its name fits 2 <parts> equally". */
  parts: string;
  /** The whole reason of a drawing no line answers to. */
  none: string;
}
export const IN_PACK: PairedAmong = { beside: true, sameName: 'model files of the pack', parts: 'parts of the pack', none: 'no part or model file of the pack shares its name' };
export const IN_BOM: PairedAmong = { beside: false, sameName: 'parts of the BOM', parts: 'parts of the BOM', none: 'no part of the BOM shares its name' };

/** A part a BOM already holds, as far as a drawing sent after it is paired with it. */
export interface BomPart {
  id: string;
  /** The assembly it hangs from, by that part's id; null at the top. */
  parentId: string | null;
  name: string;
  partNumber: string | null;
  quantity: number;
  /** The name its 3D model was sent under ("bracket.step"), when it has one. */
  modelFile: string | null;
  /** Where its 3D model is stored. Lines that are one part share one stored model, so a drawing of the part is kept with each. */
  modelPath: string | null;
}

/**
 * The parts of a BOM as lines to pair drawings with. A line's key is the part's id. A part goes by its model file, when it has
 * one, and by its own name and part number. Its `definition` is its id, or the id of the first line that shares its stored model:
 * an import stores a part used on several lines once, and its drawing belongs on each of them.
 */
export function linesOfBom(parts: readonly BomPart[]): PairableItem[] {
  const known = new Set(parts.map((part) => part.id));
  const firstWith = new Map<string, string>();
  for (const part of parts) if (part.modelPath !== null && !firstWith.has(part.modelPath)) firstWith.set(part.modelPath, part.id);
  return parts.map((part) => ({
    key: part.id,
    parentKey: part.parentId !== null && known.has(part.parentId) ? part.parentId : null,
    name: part.name,
    file: part.modelFile ?? '',
    definition: (part.modelPath === null ? undefined : firstWith.get(part.modelPath)) ?? part.id,
    quantity: part.quantity,
    measured: null,
    sameAs: [part.name, ...(part.partNumber ? [part.partNumber] : [])],
  }));
}

/** How much of the material of a file of several parts one part must be for the file's drawing to be that part's too. */
export const MAIN_PART_SHARE = 0.9;

/**
 * The part a file of several is mostly made of, by its id, or null when there is none: no part is MAIN_PART_SHARE of the volume
 * the file holds (each part's measured volume times how many of it the file uses), or a part of the file was not measured, so
 * how much each is of the whole is not known.
 */
function mainPartOf(opening: PairableItem, items: readonly PairableItem[], byKey: ReadonlyMap<string, PairableItem>): string | null {
  const held = new Map<string, number>();
  let all = 0;
  for (const item of items) {
    if (item.file !== opening.file || !item.definition) continue;
    if (!item.measured) return null;
    let count = item.quantity;
    for (let up = item.parentKey === null ? undefined : byKey.get(item.parentKey); up && up.key !== opening.key && up.file === opening.file; up = up.parentKey === null ? undefined : byKey.get(up.parentKey)) count *= up.quantity;
    const volume = item.measured.volume * count;
    held.set(item.definition, (held.get(item.definition) ?? 0) + volume);
    all += volume;
  }
  if (all <= 0) return null;
  for (const [definition, volume] of held) if (volume >= MAIN_PART_SHARE * all) return definition;
  return null;
}

interface Candidate {
  target: DrawingTarget;
  /** The names it goes by, each as its words: a model file's own name and the name of its line; for a part inside a file, its name. */
  names: string[][];
  /** The model file it is the line of; null for a part inside a file. */
  file: string | null;
  /** The other names a drawing may carry whole to be its drawing (a line's `sameAs`). */
  sameAs: readonly string[];
}

/**
 * The words of a name that are identifiers (a part number: they hold a digit), without a revision ("r2", "rev3", "v2"), which says which issue of a part, not which part.
 * Two names whose identifiers each hold one the other lacks ("p01" and "p29") are of two parts: a drawing is never given to the only model on the strength of having
 * no better home.
 */
/** A revision written short, as a word of its own: "r2", "rev3", "v2". */
const SHORT_REVISION = /^(?:r|rev|v)\d{1,3}$/;
const identifiers = (words: readonly string[]): string[] => words.filter((word) => /\d/.test(word) && !SHORT_REVISION.test(word));
function ofAnotherPart(drawingWords: readonly string[], names: readonly (readonly string[])[]): string | null {
  const theirs = new Set(names.flat());
  const mine = new Set(drawingWords);
  const extra = identifiers(drawingWords).filter((word) => !theirs.has(word));
  const lacked = identifiers([...theirs]).filter((word) => !mine.has(word));
  return extra.length > 0 && lacked.length > 0 ? extra[0]! : null;
}

const folderOf = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
/** A file's name without its folders and its extension. */
const stemOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.[A-Za-z0-9_]{1,5}$/, '');
/** Letters and digits only, lower case: names that differ in case, spaces or punctuation are one name. */
const rawKey = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '');

/**
 * A revision ("rev B", "REV1", "revision 02", "issue 3"), a sheet ("sheet 1 of 2", "pg3") and a copy number ("(1)") say which
 * paper, not which part. A revision is a number, or one letter with or without a number: "reverb" and "review" are words.
 */
const PAPER = /\b(?:rev|revision)\s*(?:\d{1,3}|[a-z]\d{0,2})\b|\b(?:issue|iss|ver|version)\s*\d{1,3}\b|\b(?:sheet|sht|page|pg)\s*\d{1,3}(?:\s*of\s*\d{1,3})?\b|\(\d+\)/g;
/** Words that say what kind of file it is, not which part. */
const KIND_WORDS = new Set(['drawing', 'drawings', 'drg', 'drw', 'dwg', 'draft', 'print', 'pdf', '2d', '3d', 'model', 'step', 'stp', 'cad', 'final', 'copy', 'of', 'the', 'and', 'for']);

/**
 * The words of a name that say which part it is, in order, each once: lower case, a camel-case name split where a capital starts a
 * word, without the paper's own marks and the words for a kind of file. "805-01-00303_FrontCover REV B (1)" -> 805, 01, 00303,
 * front, cover.
 */
export function partWords(name: string): string[] {
  const spaced = name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[^a-z0-9()]+/g, ' ');
  const words = spaced.replace(PAPER, ' ').replace(/[()]/g, ' ').split(' ').filter((word) => word !== '' && !KIND_WORDS.has(word));
  // A short revision ("r0", "r2", "v3") is the paper's issue too: a model at R0 and its drawing at R1 are one part. It is kept when it is the
  // name's only number, where it may be all that tells the part.
  const named = words.some((word) => /\d/.test(word) && !SHORT_REVISION.test(word));
  return [...new Set(named ? words.filter((word) => !SHORT_REVISION.test(word)) : words)];
}

/**
 * Whether words in common are enough to go by: at least one is a word of three letters or more ("lid", "box"), or of four
 * characters ("0030"). "m3", "01" and "a" alone name too many things: a section, a thread, a sheet.
 */
const telling = (words: readonly string[]): boolean => words.some((word) => word.length >= 4 || (word.length === 3 && /[a-z]/.test(word)));

/** A PDF before a picture, then the shorter name, then by name: which of two drawings of one part is kept, the same on every run. */
function better(a: string, b: string): boolean {
  const pdf = (path: string): number => (/\.pdf$/i.test(path) ? 0 : 1);
  return pdf(a) - pdf(b) < 0 || (pdf(a) === pdf(b) && (a.length < b.length || (a.length === b.length && a < b)));
}

const listed = (names: readonly string[]): string => (names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', '));
const fileName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

const RULE_ORDER: Record<PairedBy, number> = { same_name: 0, name_words: 1, only_model: 2 };

/**
 * Each drawing with the part it is of, or why it was given to none. `drawings` are paths in the pack ('/'-separated, as the
 * models' `file` paths are); `items` the lines of the import (planItems), or the parts a BOM already holds (linesOfBom), with
 * `among` saying which. The answer is in the order of `drawings`.
 */
export function pairDrawings(drawings: readonly string[], items: readonly PairableItem[], among: PairedAmong = IN_PACK): DrawingPairing[] {
  // The line of each model file: the one line read from it whose parent was not. A file that opens with several lines has none.
  const byKey = new Map(items.map((item) => [item.key, item]));
  const openings = new Map<string, PairableItem[]>();
  for (const item of items) {
    if (item.file === '') continue;
    const parent = item.parentKey === null ? undefined : byKey.get(item.parentKey);
    const lines = openings.get(item.file) ?? [];
    if (parent?.file !== item.file) lines.push(item);
    openings.set(item.file, lines);
  }
  const candidates: Candidate[] = [];
  const fileCandidate = new Map<string, number>();
  const lineOfFile = new Set<string>();
  for (const [file, lines] of openings) {
    const line = lines.length === 1 ? lines[0] : undefined;
    if (!line) continue;
    lineOfFile.add(line.key);
    fileCandidate.set(file, candidates.length);
    const definition = line.definition ?? mainPartOf(line, items, byKey);
    const sameAs = line.sameAs ?? [];
    candidates.push({ target: { file, definition, name: line.name }, names: [partWords(stemOf(file)), partWords(line.name), ...sameAs.map(partWords)], file, sameAs });
  }
  // The parts inside a file of several: one candidate a distinct part, however many times it is used.
  const lineParts = new Set(items.flatMap((item) => (lineOfFile.has(item.key) && item.definition ? [item.definition] : [])));
  const seen = new Set<string>();
  for (const item of items) {
    if (!item.definition || lineParts.has(item.definition) || seen.has(item.definition)) continue;
    seen.add(item.definition);
    const sameAs = item.sameAs ?? [];
    candidates.push({ target: { file: null, definition: item.definition, name: item.name }, names: [partWords(item.name), ...sameAs.map(partWords)], file: null, sameAs });
  }

  // name key -> the model files of that name, in a folder and in the pack; word -> the candidates one of whose names holds it.
  // A candidate is under a key once: a part named as its own model file is one line of that name, not two.
  const sameName = new Map<string, number[]>();
  const add = (key: string, candidate: number): void => {
    const under = sameName.get(key) ?? [];
    if (!under.includes(candidate)) sameName.set(key, [...under, candidate]);
  };
  const holding = new Map<string, Set<number>>();
  candidates.forEach((candidate, index) => {
    if (candidate.file !== null) {
      const stem = stemOf(candidate.file), folder = folderOf(candidate.file);
      for (const [kind, key] of [['raw', rawKey(stem)], ['words', partWords(stem).join(' ')]] as const) {
        if (key === '') continue;
        add(`${kind}\u0000in\u0000${folder}\u0000${key}`, index);
        add(`${kind}\u0000pack\u0000${key}`, index);
      }
    }
    // The other names it goes by are in no folder: a drawing named as one of them is its drawing wherever it lies.
    for (const name of candidate.sameAs) {
      for (const [kind, key] of [['raw', rawKey(name)], ['words', partWords(name).join(' ')]] as const) if (key !== '') add(`${kind}\u0000pack\u0000${key}`, index);
    }
    for (const word of new Set(candidate.names.flat())) holding.set(word, (holding.get(word) ?? new Set<number>()).add(index));
  });

  type Found = { candidate: number; by: PairedBy } | { reason: string } | null;      // null: the name says nothing of any part
  const named = (indexes: readonly number[]): string => listed(indexes.map((index) => candidates[index]?.target.name ?? ''));
  const find = (path: string): Found => {
    const stem = stemOf(path), folder = folderOf(path);
    for (const [kind, key] of [['raw', rawKey(stem)], ['words', partWords(stem).join(' ')]] as const) {
      if (key === '') continue;
      for (const where of among.beside ? [`in\u0000${folder}`, 'pack'] : ['pack']) {
        const files = sameName.get(`${kind}\u0000${where}\u0000${key}`) ?? [];
        if (files.length === 1) return { candidate: files[0], by: 'same_name' };
        if (files.length > 1) return { reason: `${files.length} ${among.sameName} have its name (${named(files)}), so it was not given to one of them` };
      }
    }
    // Rule 2: a candidate one of whose names is wholly in the drawing's name, or whose names hold the drawing's whole name.
    const words = partWords(stem);
    const mine = new Set(words);
    const touched = new Set<number>();
    for (const word of words) for (const index of holding.get(word) ?? []) touched.add(index);
    let most = 0;
    let best: number[] = [];
    for (const index of [...touched].sort((a, b) => a - b)) {
      const candidate = candidates[index];
      let strength = 0;
      for (const name of candidate.names) if (name.length > strength && telling(name) && name.every((word) => mine.has(word))) strength = name.length;
      const all = new Set(candidate.names.flat());
      if (words.length > strength && telling(words) && words.every((word) => all.has(word))) strength = words.length;
      if (strength === 0) continue;
      if (strength > most) { most = strength; best = [index]; } else if (strength === most) best.push(index);
    }
    if (best.length === 1) return { candidate: best[0], by: 'name_words' };
    if (best.length > 1) return { reason: `its name fits ${best.length} ${among.parts} equally (${named(best)}), so it was not given to one of them` };
    return null;
  };

  const found = new Map<string, Found>();
  for (const path of drawings) found.set(path, find(path));

  // Rule 3: a drawing whose name says nothing, alone of its kind beside the only model file of its folder, else of the pack.
  const modelFiles = [...openings.keys()];
  const mute = drawings.filter((path) => found.get(path) === null);
  const alone = <T>(list: readonly T[]): T | undefined => (list.length === 1 ? list[0] : undefined);
  for (const path of mute) {
    const folder = folderOf(path);
    const besideIt = among.beside ? alone(modelFiles.filter((file) => folderOf(file) === folder)) : undefined;
    const model = besideIt !== undefined && alone(mute.filter((other) => folderOf(other) === folder)) === path ? besideIt
      : alone(mute) === path ? alone(modelFiles) : undefined;
    const candidate = model === undefined ? undefined : fileCandidate.get(model);
    if (candidate === undefined) continue;
    const other = ofAnotherPart(partWords(stemOf(path)), candidates[candidate]?.names ?? []);
    if (other !== null) { found.set(path, { reason: `its number (${other}) is not the number of ${candidates[candidate]?.target.name ?? 'the part'}, the only part there is` }); continue; }
    found.set(path, { candidate, by: 'only_model' });
  }

  // A part keeps one drawing: the one found by the earlier rule, then the better file.
  const kept = new Map<number, { path: string; by: PairedBy }>();
  for (const path of drawings) {
    const hit = found.get(path);
    if (!hit || !('candidate' in hit)) continue;
    const holder = kept.get(hit.candidate);
    if (!holder || RULE_ORDER[hit.by] < RULE_ORDER[holder.by] || (hit.by === holder.by && better(path, holder.path))) kept.set(hit.candidate, { path, by: hit.by });
  }

  return drawings.map((path): DrawingPairing => {
    const hit = found.get(path);
    if (!hit) return { path, paired: false, reason: among.none };
    if ('reason' in hit) return { path, paired: false, reason: hit.reason };
    const candidate = candidates[hit.candidate], holder = kept.get(hit.candidate);
    if (holder && holder.path !== path) return { path, paired: false, reason: `${fileName(holder.path)} is the drawing kept with ${candidate.target.name}: a part keeps one drawing` };
    return { path, paired: true, target: candidate.target, by: hit.by };
  });
}

/**
 * The lines a paired drawing is attached to, by their keys, the line it was paired with first: the line its model file opens with
 * (the first line read from that file: lines come parents first), and every line that is the part (`definition`).
 */
export function linesOf(target: DrawingTarget, items: readonly Pick<PairableItem, 'key' | 'file' | 'definition'>[]): string[] {
  const lines: string[] = [];
  const opening = target.file === null ? undefined : items.find((item) => item.file === target.file);
  if (opening) lines.push(opening.key);
  if (target.definition !== null) for (const item of items) if (item.definition === target.definition && item.key !== opening?.key) lines.push(item.key);
  return lines;
}
