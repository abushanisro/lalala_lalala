/**
 * A search of the process catalogue by words, for the New page's planner and its Ask box.
 *
 * Why it exists: the planner's Process lookup searched the old `processes` table, a list each person once imported machines into.
 * For "casting" it answered with 2 stray rows while the catalogue held 89 casting processes in four groups, so the planner reasoned
 * about what the platform can make from next to nothing. The catalogue is `process_calculator_mappings`: every process of every
 * group, and whether it has a calculator behind it.
 *
 * What a planner needs to know of a search is not only what matched but what did not. "vacuum casting" matches no process: the
 * answer says so, and says what each word matched by itself ("casting": four groups; "vacuum": vacuum bagging and vacuum heat
 * treatment), so the absence is seen and not guessed at.
 *
 * How it matches: the search and the names are reduced to plain lower-case words in one spelling (mould is mold, aluminium is
 * aluminum). A word of the search matches an entry when it is in the entry's group or process name ("cast" is in "Die Casting").
 * Entries holding every word come first; with none, the entries holding the most words, and the note. One pass over the catalogue
 * for a search (a few hundred entries): no index is kept, because the catalogue is read fresh for each lookup.
 *
 * Pure: no database, no network.
 */

/** One row of the catalogue as it is read: a process (`process_route`) of a group, with whether a calculator is live for it. */
export interface CatalogueRow { processGroup: string; process: string; active: boolean }

/** A process of the catalogue. `modelled`: at least one of its rows has a live calculator, so a cost engine can use it. */
export interface CatalogueEntry { processGroup: string; process: string; modelled: boolean }

export interface CatalogueSearch {
  /** The entries found, the best first, up to the limit asked for. */
  processes: CatalogueEntry[];
  /** How many entries matched in all. */
  total: number;
  /** The words of the search that are in no process and no group name at all. */
  unmatched: string[];
  /** Said when no process holds every word of the search: what each word matched by itself. */
  note?: string;
}

/** Words that say nothing about which process is meant. */
const NO_WORDS = new Set(['a', 'an', 'the', 'of', 'for', 'and', 'or', 'in', 'on', 'to', 'by', 'with', 'process', 'processes']);
/** One spelling for both sides of the match. */
const SPELLINGS: readonly (readonly [RegExp, string])[] = [[/mould/g, 'mold'], [/aluminium/g, 'aluminum'], [/colour/g, 'color'], [/fibre/g, 'fiber']];

/** Plain lower-case words in one spelling: "Die-Casting (HPDC)" -> "die casting hpdc". */
export function plainWords(text: string): string {
  let plain = text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  for (const [from, to] of SPELLINGS) plain = plain.replace(from, to);
  return plain;
}

/** The words of a search that count, each once, in the order given. */
export function searchWords(search: string): string[] {
  return [...new Set(plainWords(search).split(' ').filter(word => word !== '' && !NO_WORDS.has(word)))];
}

/** The catalogue's rows as its processes: one entry a group and process, modelled when any of its rows is live. In the catalogue's order. */
export function catalogueEntries(rows: readonly CatalogueRow[]): CatalogueEntry[] {
  const entries = new Map<string, CatalogueEntry>();
  for (const row of rows) {
    const processGroup = row.processGroup.trim(), process = row.process.trim();
    if (!processGroup || !process) continue;
    const key = `${processGroup}\u0000${process}`;
    const entry = entries.get(key);
    if (entry) entry.modelled ||= row.active;
    else entries.set(key, { processGroup, process, modelled: row.active });
  }
  return [...entries.values()];
}

const groupsOf = (entries: readonly CatalogueEntry[]): string[] => [...new Set(entries.map(entry => entry.processGroup))];
const some = (names: readonly string[], most: number): string => (names.length > most ? `${names.slice(0, most).join(', ')} and ${names.length - most} more` : names.join(', '));

/**
 * The processes a search finds. `processGroup` keeps to one group (its own spelling, any case); `limit` is how many to give.
 * With no words, the group's processes (or the catalogue's) in their own order.
 */
export function searchCatalogue(entries: readonly CatalogueEntry[], search: string, options: { processGroup?: string; limit: number }): CatalogueSearch {
  const group = options.processGroup?.trim().toLowerCase();
  const within = group ? entries.filter(entry => entry.processGroup.toLowerCase() === group) : entries;
  if (group && within.length === 0) {
    return { processes: [], total: 0, unmatched: [], note: `There is no process group named "${options.processGroup?.trim() ?? ''}". The catalogue's groups: ${groupsOf(entries).join(', ')}.` };
  }
  const words = searchWords(search);
  if (words.length === 0) return { processes: within.slice(0, options.limit), total: within.length, unmatched: [] };

  // For each entry: which words of the search its process name holds, and which its group name holds.
  const scored = within.map((entry, order) => {
    const process = plainWords(entry.process), ofGroup = plainWords(entry.processGroup);
    const inProcess = words.filter(word => process.includes(word)).length;
    const held = words.filter(word => process.includes(word) || ofGroup.includes(word)).length;
    return { entry, order, held, inProcess };
  });
  const byWord = new Map(words.map(word => [word, within.filter(entry => plainWords(`${entry.processGroup} ${entry.process}`).includes(word))]));
  const unmatched = words.filter(word => (byWord.get(word) ?? []).length === 0);

  // Every word held first; a word in the process's own name counts before one in its group's; a modelled process before one that is not.
  const best = (a: typeof scored[number], b: typeof scored[number]): number =>
    b.held - a.held || b.inProcess - a.inProcess || Number(b.entry.modelled) - Number(a.entry.modelled) || a.order - b.order;
  const all = scored.filter(score => score.held === words.length).sort(best);
  if (all.length > 0) return { processes: all.slice(0, options.limit).map(score => score.entry), total: all.length, unmatched };

  const any = scored.filter(score => score.held > 0).sort(best);
  const each = words.map(word => {
    const found = byWord.get(word) ?? [];
    if (found.length === 0) return `"${word}" is in no process or group name`;
    const groups = groupsOf(found);
    return found.length <= 4
      ? `"${word}" is in ${found.map(entry => `${entry.process} (${entry.processGroup})`).join(', ')}`
      : `"${word}" is in ${found.length} processes of ${groups.length === 1 ? `the group ${groups[0] ?? ''}` : `${groups.length} groups: ${some(groups, 6)}`}`;
  });
  const lead = `No process${group ? ` in ${within[0]?.processGroup ?? ''}` : ''} is named "${search.trim()}"`;
  return {
    processes: any.slice(0, options.limit).map(score => score.entry), total: any.length, unmatched,
    note: words.length === 1 ? `${lead}: ${each[0] ?? ''}.` : `${lead}: none holds ${words.length === 2 ? 'both words' : 'every word'}. ${each.join('; ')}.`,
  };
}
