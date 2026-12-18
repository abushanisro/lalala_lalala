export interface WireEdmTech {
  source: string;
  material: string;
  wire: string;
  areaRate: [number, number][];
  skimFeedRatio: number[];
  threadingS: number;
}

const positive = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;

export function wireEdmTechOf(raw: unknown): WireEdmTech | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const areaRate = (Array.isArray(r.area_rate_mm2_min) ? r.area_rate_mm2_min : [])
    .map((p) => (Array.isArray(p) ? [positive(p[0]), positive(p[1])] : [null, null]))
    .filter((p): p is [number, number] => p[0] != null && p[1] != null)
    .sort((a, b) => a[0] - b[0]);
  const skimFeedRatio = (Array.isArray(r.skim_feed_ratio) ? r.skim_feed_ratio : [])
    .map(positive)
    .filter((v): v is number => v != null);
  const threadingS = positive(r.threading_s);
  if (areaRate.length === 0 || skimFeedRatio.length === 0 || threadingS == null)
    return null;
  return {
    source: typeof r.source === 'string' ? r.source : 'the machine record',
    material: typeof r.material === 'string' ? r.material : 'steel',
    wire: typeof r.wire === 'string' ? r.wire : 'brass',
    areaRate,
    skimFeedRatio,
    threadingS,
  };
}

export function areaRateAt(tech: WireEdmTech, thicknessMm: number): number {
  const pts = tech.areaRate;
  if (thicknessMm <= pts[0]![0]) return pts[0]![1];
  for (let i = 1; i < pts.length; i++) {
    const [t1, r1] = pts[i]!;
    const [t0, r0] = pts[i - 1]!;
    if (thicknessMm <= t1) return r0 + ((r1 - r0) * (thicknessMm - t0)) / (t1 - t0);
  }
  return pts[pts.length - 1]![1];
}

export function cutsFor(raUm: number | null | undefined): { cuts: number; why: string } {
  if (raUm == null || !(raUm > 0))
    return {
      cuts: 2,
      why: 'no finish asked on the part: one rough cut and one skim, as the reference calculator assumes',
    };
  if (raUm >= 2.7)
    return {
      cuts: 1,
      why: `Ra ${raUm} um: one rough cut gives Ra 2.7 um (Mitsubishi MV catalogue, SKD11 50 mm)`,
    };
  if (raUm >= 0.9)
    return {
      cuts: 2,
      why: `Ra ${raUm} um: one skim after the rough cut (between the catalogue's 1 cut, Ra 2.7, and 3 cuts, Ra 0.45)`,
    };
  if (raUm >= 0.45)
    return {
      cuts: 3,
      why: `Ra ${raUm} um: 3 cuts give Ra 0.45 um (Mitsubishi MV catalogue)`,
    };
  return {
    cuts: 4,
    why: `Ra ${raUm} um: 4 cuts give Ra 0.28 um (Mitsubishi MV catalogue)`,
  };
}

export const KERF_MM = 0.33;

export interface WireCut {
  label: string;
  lengthMm: number;
  widthMm: number | null;
  thicknessMm: number;
  opening: string | null;
  count: number;
  path?: { pathMm: number; how: string };
}

export function cutPathMm(cut: Pick<WireCut, 'lengthMm' | 'widthMm'>): {
  pathMm: number;
  how: string;
} {
  const w = cut.widthMm;
  if (w == null || w <= 2 * KERF_MM)
    return {
      pathMm: cut.lengthMm,
      how: `a slit${w != null ? ` ${w} mm wide` : ''}: one cut along its ${cut.lengthMm} mm`,
    };
  const straight = Math.max(cut.lengthMm - w, 0);
  return {
    pathMm: 2 * straight + Math.PI * w,
    how: `its outline, 2 x (${cut.lengthMm} - ${w}) + pi x ${w} mm`,
  };
}

export interface WireCutTime {
  label: string;
  count: number;
  pathMm: number;
  how: string;
  thicknessMm: number;
  areaRate: number;
  roughS: number;
  skimS: number[];
  threadingS: number;
  eachS: number;
}

export function wireCutTime(cut: WireCut, cuts: number, tech: WireEdmTech): WireCutTime {
  const { pathMm, how } = cut.path ?? cutPathMm(cut);
  const areaRate = areaRateAt(tech, cut.thicknessMm);
  const roughFeed = areaRate / cut.thicknessMm;
  const roughS = (pathMm / roughFeed) * 60;
  const skimS = Array.from({ length: Math.max(0, cuts - 1) }, (_, k) => {
    const ratio = tech.skimFeedRatio[Math.min(k, tech.skimFeedRatio.length - 1)]!;
    return (pathMm / (roughFeed * ratio)) * 60;
  });
  const threadingS = cut.opening === 'closed' ? tech.threadingS : 0;
  return {
    label: cut.label,
    count: cut.count,
    pathMm,
    how,
    thicknessMm: cut.thicknessMm,
    areaRate,
    roughS,
    skimS,
    threadingS,
    eachS: roughS + skimS.reduce((a, b) => a + b, 0) + threadingS,
  };
}

export function wireEdmTime(
  cuts: readonly WireCut[],
  raUm: number | null | undefined,
  tech: WireEdmTech,
): {
  groups: WireCutTime[];
  cuts: number;
  cutsWhy: string;
  partThreadingS: number;
  totalS: number;
} {
  const { cuts: n, why } = cutsFor(raUm);
  const groups = cuts.map((c) => wireCutTime(c, n, tech));
  const partThreadingS = groups.some((g) => g.threadingS > 0) ? 0 : tech.threadingS;
  const totalS = groups.reduce((s, g) => s + g.eachS * g.count, 0) + partThreadingS;
  return { groups, cuts: n, cutsWhy: why, partThreadingS, totalS };
}
