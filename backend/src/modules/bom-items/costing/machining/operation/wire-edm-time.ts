/**
 * Wire EDM time from the part's own slots and the machine's technology table (user decisions 2026-12-09, "CAM for every machine" and
 * "Per machine, seeded"): the time a wire EDM CAM system reports (GibbsCAM, ESPRIT, FeatureCAM all key it the same way: material,
 * thickness, wire, machine).
 *
 *   rough cut  = cut path x wall thickness / area rate at that thickness (mm^2/min, from the machine's table)
 *   each skim  = cut path / its own feed (mm/min): a share of the rough cut's linear feed (the machine's table)
 *   threading  = the machine's wire threading time, once per start hole (a closed slot needs one) and at least once per part
 *
 * The number of cuts follows the finish the part asks for (Mitsubishi MV catalogue, SKD11 50 mm: 1 cut Ra 2.7 um, 3 cuts Ra 0.45 um,
 * 4 cuts Ra 0.28 um); with no finish asked, one rough cut and one skim, the cuts the reference calculator assumed.
 * Research digest: ~/emithran-backups/research/cam-edm-grinding-2026-12-09.md. Pure: every figure comes in as data.
 */

/** A wire EDM machine's technology table (mhr_records.specs.wire_edm_tech, migration 1245). */
export interface WireEdmTech {
  /** Where the figures come from: "published typical ..." until the shop enters its machine's own. */
  source: string;
  /** The material and wire the table is for. */
  material: string;
  wire: string;
  /** Area cutting rate of the rough cut by workpiece thickness: [thickness mm, mm^2/min], ascending in thickness. */
  areaRate: [number, number][];
  /** Each skim pass's feed as a share of the rough cut's linear feed at the same thickness, in order (the last repeats). */
  skimFeedRatio: number[];
  /** Wire threading time per start (s). */
  threadingS: number;
}

const positive = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);

/** The table as kept in the machine's specs, or null when it is missing or not usable (the line then keeps its calculator). */
export function wireEdmTechOf(raw: unknown): WireEdmTech | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const areaRate = (Array.isArray(r.area_rate_mm2_min) ? r.area_rate_mm2_min : [])
    .map((p) => (Array.isArray(p) ? [positive(p[0]), positive(p[1])] : [null, null]))
    .filter((p): p is [number, number] => p[0] != null && p[1] != null)
    .sort((a, b) => a[0] - b[0]);
  const skimFeedRatio = (Array.isArray(r.skim_feed_ratio) ? r.skim_feed_ratio : []).map(positive).filter((v): v is number => v != null);
  const threadingS = positive(r.threading_s);
  if (areaRate.length === 0 || skimFeedRatio.length === 0 || threadingS == null) return null;
  return {
    source: typeof r.source === 'string' ? r.source : 'the machine record',
    material: typeof r.material === 'string' ? r.material : 'steel',
    wire: typeof r.wire === 'string' ? r.wire : 'brass',
    areaRate, skimFeedRatio, threadingS,
  };
}

/** The area rate at a thickness: straight between the table's points, its end values beyond them. */
export function areaRateAt(tech: WireEdmTech, thicknessMm: number): number {
  const pts = tech.areaRate;
  if (thicknessMm <= pts[0]![0]) return pts[0]![1];
  for (let i = 1; i < pts.length; i++) {
    const [t1, r1] = pts[i]!;
    const [t0, r0] = pts[i - 1]!;
    if (thicknessMm <= t1) return r0 + (r1 - r0) * (thicknessMm - t0) / (t1 - t0);
  }
  return pts[pts.length - 1]![1];
}

/** How many cuts give the finish asked (Ra um): the Mitsubishi MV catalogue's points, with no finish asked one rough cut and one skim. */
export function cutsFor(raUm: number | null | undefined): { cuts: number; why: string } {
  if (raUm == null || !(raUm > 0)) return { cuts: 2, why: 'no finish asked on the part: one rough cut and one skim, as the reference calculator assumes' };
  if (raUm >= 2.7) return { cuts: 1, why: `Ra ${raUm} um: one rough cut gives Ra 2.7 um (Mitsubishi MV catalogue, SKD11 50 mm)` };
  if (raUm >= 0.9) return { cuts: 2, why: `Ra ${raUm} um: one skim after the rough cut (between the catalogue's 1 cut, Ra 2.7, and 3 cuts, Ra 0.45)` };
  if (raUm >= 0.45) return { cuts: 3, why: `Ra ${raUm} um: 3 cuts give Ra 0.45 um (Mitsubishi MV catalogue)` };
  return { cuts: 4, why: `Ra ${raUm} um: 4 cuts give Ra 0.28 um (Mitsubishi MV catalogue)` };
}

/** A 0.25 mm wire cuts a kerf of about its diameter plus a spark gap each side: a slot no wider than two kerfs is one cut along it. */
export const KERF_MM = 0.33;

export interface WireCut {
  label: string;
  /** The slot's length, width and the wall it goes through (mm); opening: closed slots need a start hole. */
  lengthMm: number;
  widthMm: number | null;
  thicknessMm: number;
  opening: string | null;
  count: number;
  /** The wire's path when it is not a slot's (an inside corner's cut): stated as it is, with how it was worked out. */
  path?: { pathMm: number; how: string };
}

/** The wire's path round one slot: along it for a slit, else its outline (a slot with round ends: 2 (L - W) + pi W). */
export function cutPathMm(cut: Pick<WireCut, 'lengthMm' | 'widthMm'>): { pathMm: number; how: string } {
  const w = cut.widthMm;
  if (w == null || w <= 2 * KERF_MM) return { pathMm: cut.lengthMm, how: `a slit${w != null ? ` ${w} mm wide` : ''}: one cut along its ${cut.lengthMm} mm` };
  const straight = Math.max(cut.lengthMm - w, 0);
  return { pathMm: 2 * straight + Math.PI * w, how: `its outline, 2 x (${cut.lengthMm} - ${w}) + pi x ${w} mm` };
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
  /** One slot's time (s). */
  eachS: number;
}

/** One group of slots: its cuts timed on the machine's table. */
export function wireCutTime(cut: WireCut, cuts: number, tech: WireEdmTech): WireCutTime {
  const { pathMm, how } = cut.path ?? cutPathMm(cut);
  const areaRate = areaRateAt(tech, cut.thicknessMm);
  const roughFeed = areaRate / cut.thicknessMm;                       // mm/min along the path
  const roughS = (pathMm / roughFeed) * 60;
  const skimS = Array.from({ length: Math.max(0, cuts - 1) }, (_, k) => {
    const ratio = tech.skimFeedRatio[Math.min(k, tech.skimFeedRatio.length - 1)]!;
    return (pathMm / (roughFeed * ratio)) * 60;
  });
  const threadingS = cut.opening === 'closed' ? tech.threadingS : 0;
  return {
    label: cut.label, count: cut.count, pathMm, how, thicknessMm: cut.thicknessMm, areaRate,
    roughS, skimS, threadingS, eachS: roughS + skimS.reduce((a, b) => a + b, 0) + threadingS,
  };
}

/** The part's wire EDM time: each group of slots, and the wire threaded at least once for the part. */
export function wireEdmTime(cuts: readonly WireCut[], raUm: number | null | undefined, tech: WireEdmTech): {
  groups: WireCutTime[]; cuts: number; cutsWhy: string; partThreadingS: number; totalS: number;
} {
  const { cuts: n, why } = cutsFor(raUm);
  const groups = cuts.map((c) => wireCutTime(c, n, tech));
  // A part whose slots are all open at an edge still has the wire threaded once.
  const partThreadingS = groups.some((g) => g.threadingS > 0) ? 0 : tech.threadingS;
  const totalS = groups.reduce((s, g) => s + g.eachS * g.count, 0) + partThreadingS;
  return { groups, cuts: n, cutsWhy: why, partThreadingS, totalS };
}
