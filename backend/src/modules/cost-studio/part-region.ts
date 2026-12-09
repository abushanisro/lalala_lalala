/**
 * The region of its factory's country a part is costed in, as the chat reads and names it: which of the country's regions a person's
 * or the model's words mean, the region a part stands in, and a part's cost in every region set side by side.
 *
 * Pure: no database, no engine. The costs are the cost engines' own, handed in.
 */

/** A region of a location, as GET /machine-rates/regions gives it. */
export interface RegionChoice {
  region: string;
  name: string;
  cluster: string;
  state?: string;
  isDefault: boolean;
  currency?: string | null;
  electricityPerKwh?: number | null;
  rentPerM2Month?: number | null;
  asOf?: string | null;
}

const plain = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * The region `said` means, among the regions of a location: its key or its name as written (any case), else the one region whose key,
 * name, state or cluster holds every word said ("hosur", "chakan"). Null when no region or more than one fits: the caller says which
 * regions there are, and never picks one itself.
 */
export function regionNamed<T extends RegionChoice>(regions: readonly T[], said: string): T | null {
  const asked = plain(said);
  if (asked === '') return null;
  const exact = regions.filter(r => plain(r.region) === asked || plain(r.name) === asked);
  if (exact.length === 1) return exact[0] ?? null;
  const words = asked.split(' ');
  const holding = regions.filter(r => {
    const text = ` ${plain(`${r.region} ${r.name} ${r.state ?? ''} ${r.cluster}`)} `;
    return words.every(word => text.includes(` ${word} `));
  });
  return holding.length === 1 ? holding[0] ?? null : null;
}

/** The region a part is costed in: the one its scenario names when it is a region of its location, else the location's default. Null for a location with no regions. */
export function regionOfPart<T extends RegionChoice>(regions: readonly T[], named: string | null): T | null {
  return (named ? regions.find(r => r.region === named) : undefined) ?? regions.find(r => r.isDefault) ?? null;
}

/**
 * What a part's making costs in one region: the process cost per part of the route it is costed on (setups included), as the cost
 * engines priced it at that region's rates, in the currency the costs are shown in. Null where a costing gave none.
 */
export interface RegionCost { region: RegionChoice; process: number | null; failed?: string }

export interface RegionCostLine extends RegionCost {
  /** The region the part is costed in now. */
  own: boolean;
  /** This region's process cost less the part's own region's; null where either is missing. */
  againstOwn: number | null;
  /** The part's cost there: its applied cost per part with that difference. Material and tooling do not change with the region. */
  costPerPart: number | null;
}

/**
 * The regions' costs, the cheapest first (a region with no cost last), each against the part's own region. `appliedTotal` is the part's
 * applied cost per part in the same currency: a region's cost per part is that with the region's difference in the process cost.
 */
export function regionCostLines(costs: readonly RegionCost[], own: RegionChoice | null, appliedTotal: number | null): RegionCostLine[] {
  const ownProcess = costs.find(c => c.region.region === own?.region)?.process ?? null;
  return costs
    .map(c => {
      const againstOwn = c.process != null && ownProcess != null ? c.process - ownProcess : null;
      return { ...c, own: c.region.region === own?.region, againstOwn, costPerPart: againstOwn != null && appliedTotal != null ? appliedTotal + againstOwn : null };
    })
    .sort((a, b) => (a.process ?? Infinity) - (b.process ?? Infinity) || a.region.name.localeCompare(b.region.name));
}

/**
 * True when the applied cost was computed before a rate or a time last changed: the process cost the engines give now for the part's own
 * region is not the one stored (beyond a hundredth of it). The difference between regions still holds; the totals follow the applied cost.
 */
export function appliedIsOlder(processNow: number | null, processStored: number | null): boolean {
  if (processNow == null || processStored == null) return false;
  return Math.abs(processNow - processStored) > Math.max(0.01, Math.abs(processStored) * 0.01);
}

/** A region's place name as the chat writes it beside a country: "Hosur (Tamil Nadu)". */
export const regionLabel = (region: RegionChoice | null): string | null => (region ? region.name : null);
