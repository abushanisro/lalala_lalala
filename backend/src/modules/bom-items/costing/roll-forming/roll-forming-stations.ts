import type { RollFormBend, RollFormPart } from './roll-forming-part';
import type { SandReference } from '../casting/sand/sand-reference';
import type { KitRow } from '../shared/calculators/route-kit';

export interface LevelPlan {
  level: number;
  bends: number;
  maxAngleDeg: number;
  flangeCarriedMm: number | null;
}

export interface StationPlan {
  bendCount: number;
  levels: LevelPlan[];
  levelSource: 'cad' | 'flats' | 'assumed';
  flangeSource: 'open strip' | 'closed section' | 'tube' | 'not measured';
  groups: BendGroup[];
  directionsMeasured: boolean;
  groupGapMm: number | null;
  liftAngleDeg: number;
  panel: boolean;
  panelThreshold: number | null;
  toleranceRow: KitRow | null;
  toleranceName: string | null;
}

export const toleranceKey = (s: unknown): string =>
  (typeof s === 'string' || typeof s === 'number' ? String(s) : '')
    .replace(/\+\/-\s*/g, '+/-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

export function toleranceRow(
  ref: SandReference,
  type: string,
  name: string | null,
): KitRow | null {
  if (!name) return null;
  return (
    ref
      .table('toleranceThresholds')
      .find(
        (r) =>
          toleranceKey(r['Tolerance Type']) === toleranceKey(type) &&
          toleranceKey(r['Tolerance Name']) === toleranceKey(name),
      ) ?? null
  );
}

export function bendLevels(part: Pick<RollFormPart, 'bends' | 'lastFlangeMm'>): {
  levels: number[];
  source: StationPlan['levelSource'];
} {
  const bends = part.bends;
  if (bends.every((b) => b.level != null))
    return { levels: bends.map((b) => b.level!), source: 'cad' };
  const flats = [...bends.map((b) => b.flangeBeforeMm), part.lastFlangeMm];
  if (bends.length > 0 && flats.every((f) => f != null)) {
    const widths = flats;
    const web = widths.indexOf(Math.max(...widths));
    return {
      levels: bends.map((_, i) => (i < web ? web - i : i - web + 1)),
      source: 'flats',
    };
  }
  return { levels: bends.map((b) => b.level ?? 1), source: 'assumed' };
}

export const pricedRadius = (b: RollFormBend, sharpRadiusMm: number | null): number =>
  b.sharp ? (sharpRadiusMm ?? 0) : (b.innerRadiusMm ?? 0);

export function webIndex(
  bends: readonly RollFormBend[],
  flats: readonly number[],
): number {
  const widest = (ws: readonly number[]) =>
    ws.reduce((best, w) => (flats[w] > flats[best] ? w : best), ws[0]);
  if (bends.length && bends.every((b) => b.level != null)) {
    const fits = flats
      .map((_, w) => w)
      .filter((w) => bends.every((b, i) => b.level === (i < w ? w - i : i - w + 1)));
    if (fits.length) return widest(fits);
  }
  return widest(flats.map((_, w) => w));
}

export interface BendGroup {
  first: number;
  last: number;
  rib: boolean;
  signedTurnDeg: number | null;
  level: number | null;
  spanMm: number | null;
}

export const isRing = (part: Pick<RollFormPart, 'bends' | 'section'>): boolean =>
  part.section.closed &&
  part.bends.length > 0 &&
  part.bends.every((b) => (b.flangeBeforeMm ?? 0) <= 1e-6);

type FlangePart = Pick<
  RollFormPart,
  'bends' | 'lastFlangeMm' | 'thicknessMm' | 'section' | 'tube' | 'stripWidthMm'
>;

export function flangesCarried(
  part: FlangePart,
  sharpRadiusMm: number | null,
): { carried: (number | null)[]; source: StationPlan['flangeSource'] } {
  const { bends } = part;
  if (isRing(part))
    return { carried: bends.map(() => part.stripWidthMm / 2), source: 'tube' };
  const flats = [
    ...bends.map((b) => b.flangeBeforeMm),
    part.section.closed ? 0 : part.lastFlangeMm,
  ];
  if (bends.length === 0 || flats.some((f) => f == null))
    return { carried: bends.map(() => null), source: 'not measured' };
  const f = flats as number[];
  const arcs = bends.map(
    (b) =>
      ((b.angleDeg * Math.PI) / 180) *
      (pricedRadius(b, sharpRadiusMm) + part.thicknessMm / 2),
  );
  const sum = (xs: readonly number[]) => xs.reduce((s, x) => s + x, 0);
  if (part.section.closed) {
    const seam = f[0] / 2 + (sum(f) + sum(arcs)) / 2;
    let at = 0;
    const carried = bends.map((_, i) => {
      const start = at + f[i];
      const end = start + arcs[i];
      at = end;
      return Math.max(0, (start + end) / 2 <= seam ? seam - end : start - seam);
    });
    return { carried, source: 'closed section' };
  }
  const web = webIndex(bends, f);
  const carried = bends.map((_, i) =>
    i < web
      ? sum(f.slice(0, i + 1)) + sum(arcs.slice(0, i))
      : sum(f.slice(i + 1)) + sum(arcs.slice(i + 1)),
  );
  return { carried, source: 'open strip' };
}

export function bendGroups(
  part: FlangePart,
  gapMm: number | null,
  levels: readonly number[],
  sharpRadiusMm: number | null,
): BendGroup[] {
  const { bends } = part;
  if (gapMm == null || isRing(part)) return [];
  const groups: BendGroup[] = [];
  let first = 0;
  const close = (i: number) => {
    if (i > first) {
      const members = bends.slice(first, i + 1);
      const measured = members.every((b) => b.direction != null);
      const signed = measured
        ? members.reduce((s, b) => s + b.direction! * b.angleDeg, 0)
        : null;
      const rib = signed != null && Math.abs(signed) <= 1;
      const inner = bends.slice(first + 1, i + 1).map((b) => b.flangeBeforeMm);
      const arcs = bends
        .slice(first + 1, i)
        .map(
          (b) =>
            ((b.angleDeg * Math.PI) / 180) *
            (pricedRadius(b, sharpRadiusMm) + part.thicknessMm / 2),
        );
      const span = inner.every((f) => f != null)
        ? inner.reduce((s, x) => s + x, 0) + arcs.reduce((s, x) => s + x, 0)
        : null;
      groups.push({
        first,
        last: i,
        rib,
        signedTurnDeg: signed,
        level: rib ? Math.min(...levels.slice(first, i + 1)) : null,
        spanMm: span,
      });
    }
  };
  for (let i = 0; i < bends.length; i++) {
    const next = bends[i + 1]?.flangeBeforeMm;
    if (i + 1 < bends.length && next != null && next <= gapMm + 1e-9) continue;
    close(i);
    first = i + 1;
  }
  return groups;
}

export function stationPlan(
  ref: SandReference,
  part: FlangePart,
  sharpRadiusMm: number | null,
): StationPlan {
  const lift = ref.number('rollFormingLiftAngle') ?? 15;
  const { levels: measured, source } = bendLevels(part);
  const { carried: toEdge, source: flangeSource } = flangesCarried(part, sharpRadiusMm);
  const max = ref.number('distanceBetweenGroupBendsMax');
  const gapMm =
    max != null ? max * (ref.number('distanceBetweenGroupBendsMultiplier') ?? 1) : null;
  const groups = bendGroups(part, gapMm, measured, sharpRadiusMm);
  const byBend = [...measured];
  const carried = [...toEdge];
  for (const g of groups.filter((x) => x.rib)) {
    for (let i = g.first; i <= g.last; i++) {
      byBend[i] = g.level!;
      carried[i] = g.spanMm;
    }
  }
  const levels = new Map<
    number,
    { bends: number; maxAngleDeg: number; flangeCarriedMm: number | null }
  >();
  part.bends.forEach((b, i) => {
    const level = byBend[i];
    const l = levels.get(level) ?? { bends: 0, maxAngleDeg: 0, flangeCarriedMm: null };
    const a = carried[i] ?? null;
    levels.set(level, {
      bends: l.bends + 1,
      maxAngleDeg: Math.max(l.maxAngleDeg, b.angleDeg),
      flangeCarriedMm:
        a == null ? l.flangeCarriedMm : Math.max(l.flangeCarriedMm ?? 0, a),
    });
  });
  const panelThreshold = ref.number('minNumBendsForPanelCrossSection');
  const toleranceName = ref.text('crossSectionTolerance');
  return {
    bendCount: part.bends.length,
    levels: [...levels.entries()]
      .sort(([a], [b]) => a - b)
      .map(([level, l]) => ({ level, ...l })),
    levelSource: source,
    flangeSource,
    groups,
    directionsMeasured: part.bends.some((b) => b.direction != null),
    groupGapMm: gapMm,
    liftAngleDeg: lift,
    panel: panelThreshold != null && part.bends.length >= panelThreshold,
    panelThreshold,
    toleranceRow: toleranceRow(ref, 'Cross Section', toleranceName),
    toleranceName,
  };
}
