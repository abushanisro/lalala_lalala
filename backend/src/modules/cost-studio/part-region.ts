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

const plain = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

export function regionNamed<T extends RegionChoice>(
  regions: readonly T[],
  said: string,
): T | null {
  const asked = plain(said);
  if (asked === '') return null;
  const exact = regions.filter(
    (r) => plain(r.region) === asked || plain(r.name) === asked,
  );
  if (exact.length === 1) return exact[0] ?? null;
  const words = asked.split(' ');
  const holding = regions.filter((r) => {
    const text = ` ${plain(`${r.region} ${r.name} ${r.state ?? ''} ${r.cluster}`)} `;
    return words.every((word) => text.includes(` ${word} `));
  });
  return holding.length === 1 ? (holding[0] ?? null) : null;
}

export function regionOfPart<T extends RegionChoice>(
  regions: readonly T[],
  named: string | null,
): T | null {
  return (
    (named ? regions.find((r) => r.region === named) : undefined) ??
    regions.find((r) => r.isDefault) ??
    null
  );
}

export interface RegionCost {
  region: RegionChoice;
  process: number | null;
  failed?: string;
}

export interface RegionCostLine extends RegionCost {
  own: boolean;
  againstOwn: number | null;
  costPerPart: number | null;
}

export function regionCostLines(
  costs: readonly RegionCost[],
  own: RegionChoice | null,
  appliedTotal: number | null,
): RegionCostLine[] {
  const ownProcess = costs.find((c) => c.region.region === own?.region)?.process ?? null;
  return costs
    .map((c) => {
      const againstOwn =
        c.process != null && ownProcess != null ? c.process - ownProcess : null;
      return {
        ...c,
        own: c.region.region === own?.region,
        againstOwn,
        costPerPart:
          againstOwn != null && appliedTotal != null ? appliedTotal + againstOwn : null,
      };
    })
    .sort(
      (a, b) =>
        (a.process ?? Infinity) - (b.process ?? Infinity) ||
        a.region.name.localeCompare(b.region.name),
    );
}

export function appliedIsOlder(
  processNow: number | null,
  processStored: number | null,
): boolean {
  if (processNow == null || processStored == null) return false;
  return (
    Math.abs(processNow - processStored) > Math.max(0.01, Math.abs(processStored) * 0.01)
  );
}
