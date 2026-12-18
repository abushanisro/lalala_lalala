import { isoCoarsePitchMm } from '../shared/core/default-rates.constants';
import {
  normalizeThreadSpecs,
  type DrawnThread,
  type ThreadInput,
} from './feature-holes';
import { ringLabel, type TurnedRing } from './process/turned-diameters';
import { nominalThreadDiameterMm, unifiedThreadSize } from './thread-size';

export interface ExternalThread {
  size: string;
  label: string;
  diameterMm: number;
  diameterSource: string;
  lengthMm: number | null;
  lengthSource: string;
  pitchMm: number | null;
  pitchSource: string;
  threads: number;
  threadsSource: string;
  ring: TurnedRing | null;
  missing: string[];
}

export interface KnurlOp {
  label: string;
  diameterMm: number | null;
  diameterSource: string;
  lengthMm: number | null;
  lengthSource: string;
  tpi: number | null;
  tpiSource: string;
  pitchMm: number | null;
  ring: TurnedRing | null;
  missing: string[];
}

export interface KnurlCallout {
  pattern?: string | null;
  grade?: string | null;
  pitchMm?: number | null;
  tpi?: number | null;
  diameterMm?: number | null;
  lengthMm?: number | null;
  text?: string | null;
}

export const KNURL_LARGEST_RING_ASSUMPTION =
  'Assumption: the largest turned diameter; the knurl note names none';
export const UNMEASURED_THREAD_LENGTH_D = 1.5;

const r2 = (n: number) => Math.round(n * 100) / 100;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const INCH_MM = 25.4;

const sizeKey = (size: string) =>
  normalizeThreadSpecs([{ size, count: 1 }])[0]?.size ?? size.trim().toUpperCase();

export { nominalThreadDiameterMm, unifiedThreadSize };

function pitchOf(
  d: DrawnThread,
  nominalMm: number | null,
): { pitchMm: number | null; source: string } {
  if (d.pitchMm != null && d.pitchMm > 0 && d.pitchStated !== false) {
    return {
      pitchMm: d.pitchMm,
      source: `Drawing: pitch of the ${d.size} x ${d.pitchMm} callout`,
    };
  }
  const tpi = /-(\d{1,3})$/.exec(d.size.trim());
  if (tpi && !/^M/i.test(d.size.trim()) && Number(tpi[1]) > 0) {
    return {
      pitchMm: r3(INCH_MM / Number(tpi[1])),
      source: `Drawing: ${d.size}, ${tpi[1]} threads per inch (25.4 / ${tpi[1]} mm)`,
    };
  }
  const coarse =
    nominalMm != null && /^M/i.test(d.size.trim()) ? isoCoarsePitchMm(nominalMm) : null;
  return coarse != null
    ? {
        pitchMm: coarse,
        source: `ISO 261 coarse pitch of M${nominalMm} (the ${d.size} callout writes no pitch)`,
      }
    : { pitchMm: null, source: '' };
}

function majorDiameterWindow(
  nominalMm: number,
  pitchMm: number | null,
): { lo: number; hi: number } {
  return {
    lo: r3(nominalMm - Math.max(0.15, 0.3 * (pitchMm ?? 0))),
    hi: r3(nominalMm + 0.05),
  };
}

function ringsFor(
  rings: readonly TurnedRing[],
  nominalMm: number,
  window: { lo: number; hi: number },
  count: number,
): TurnedRing[] {
  return rings
    .filter((r) => r.diameterMm >= window.lo && r.diameterMm <= window.hi)
    .sort(
      (a, b) =>
        r2(Math.abs(a.diameterMm - nominalMm)) - r2(Math.abs(b.diameterMm - nominalMm)) ||
        b.lengthMm - a.lengthMm,
    )
    .slice(0, Math.max(1, count));
}

const classWords = (d: DrawnThread) =>
  d.toleranceClass ? ` tolerance class ${d.toleranceClass}` : '';

export function splitExternalThreads(
  drawn: readonly DrawnThread[],
  rings: readonly TurnedRing[],
  cadTapped: readonly ThreadInput[],
): { external: ExternalThread[]; internal: DrawnThread[] } {
  const tappedSizes = new Set(normalizeThreadSpecs(cadTapped).map((t) => t.size));
  const drawnInternal = new Set(
    drawn.filter((d) => d.threadKind === 'internal').map((d) => sizeKey(d.size)),
  );
  const external: ExternalThread[] = [];
  const internal: DrawnThread[] = [];
  const taken = new Set<TurnedRing>();
  for (const d of drawn) {
    if (d.threadKind === 'internal') {
      internal.push(d);
      continue;
    }
    const nominal = nominalThreadDiameterMm(d.size);
    if (nominal == null) {
      internal.push(d);
      continue;
    }
    const { pitchMm, source: pitchSource } = pitchOf(d, nominal);
    const window = majorDiameterWindow(nominal, pitchMm);
    const free = rings.filter((r) => !taken.has(r));
    const count = Math.max(1, d.count);
    const chosen = ringsFor(free, nominal, window, count);
    let why: string;
    if (d.threadKind === 'external') {
      why = `the drawing's ${d.size}${classWords(d)} callout is an external thread`;
    } else {
      const key = sizeKey(d.size);
      if (tappedSizes.has(key) || drawnInternal.has(key) || chosen.length === 0) {
        internal.push(d);
        continue;
      }
      why =
        `the ${d.size} callout states no class; the CAD has no ${key} tapped hole, the drawing calls no internal ${key}, and the turned ` +
        `diameter is at its major diameter (${window.lo}-${window.hi} mm)`;
    }
    chosen.forEach((r) => taken.add(r));
    const extra = count - chosen.length;
    const ringRuns: Array<TurnedRing | null> = chosen.length > 0 ? chosen : [null];
    ringRuns.forEach((ring, i) => {
      const threads =
        i === 0 && ring != null ? 1 + Math.max(0, extra) : ring == null ? count : 1;
      const length =
        d.lengthMm != null && d.lengthMm > 0
          ? {
              lengthMm: d.lengthMm,
              lengthSource: `Drawing: the ${d.size} callout's stated thread length`,
            }
          : ring != null
            ? ring.lengthMm > 0
              ? {
                  lengthMm: ring.lengthMm,
                  lengthSource:
                    'CAD: length of the turned diameter the thread is cut on (Ring feature)',
                }
              : { lengthMm: null, lengthSource: '' }
            : {
                lengthMm: r3(UNMEASURED_THREAD_LENGTH_D * nominal),
                lengthSource: `Assumption: ${UNMEASURED_THREAD_LENGTH_D} x the ${nominal} mm nominal diameter; the ${d.size} callout states no length and the CAD has no turned diameter at its size`,
              };
      const missing = [
        ...(length.lengthMm == null
          ? [
              `the ${d.size} thread's length (the callout states none and its turned diameter has no length in the CAD)`,
            ]
          : []),
        ...(pitchMm == null
          ? [
              `the ${d.size} thread's pitch (none written, and the size is off the ISO 261 coarse series)`,
            ]
          : []),
      ];
      external.push({
        size: d.size,
        label: ring ? `${d.size} // ${ringLabel(ring)}` : d.size,
        diameterMm: ring ? ring.diameterMm : nominal,
        diameterSource: ring
          ? `CAD: the turned diameter the thread is cut on (Ring feature); ${why}`
          : `Drawing: nominal diameter of ${d.size}; ${why}, and the CAD has no turned diameter at its size`,
        ...length,
        pitchMm,
        pitchSource,
        threads,
        threadsSource:
          ring == null
            ? `Drawing: ${count} x ${d.size}`
            : threads > 1
              ? `Drawing: ${count} x ${d.size}, ${chosen.length} turned diameter${chosen.length === 1 ? '' : 's'} at its size in the CAD: the other ${extra} cut on this one's length`
              : `Drawing: one ${d.size} thread on this turned diameter`,
        ring,
        missing,
      });
    });
  }
  return { external, internal };
}

export function knurlsOnRings(
  knurls: readonly KnurlCallout[],
  rings: readonly TurnedRing[],
): KnurlOp[] {
  return knurls.map((k, i) => {
    const text = (k.text ?? '').trim() || 'KNURL';
    const named = k.diameterMm != null && k.diameterMm > 0 ? k.diameterMm : null;
    let ring: TurnedRing | null = null;
    let diameterSource = '';
    if (named != null) {
      ring =
        rings
          .filter((r) => Math.abs(r.diameterMm - named) <= 0.2)
          .sort(
            (a, b) =>
              Math.abs(a.diameterMm - named) - Math.abs(b.diameterMm - named) ||
              b.lengthMm - a.lengthMm,
          )[0] ?? null;
      diameterSource = `Drawing: the diameter the knurl callout "${text}" names`;
    } else if (rings.length === 1) {
      ring = rings[0]!;
      diameterSource = `CAD: the part's one turned diameter (Ring feature); the knurl callout "${text}" names none`;
    } else if (rings.length > 1) {
      ring = [...rings].sort(
        (a, b) => b.diameterMm - a.diameterMm || b.lengthMm - a.lengthMm,
      )[0]!;
      diameterSource = `${KNURL_LARGEST_RING_ASSUMPTION} ("${text}"), the CAD's Ø${r2(ring.diameterMm)} of ${rings.length} turned diameters`;
    }
    const diameterMm = named ?? ring?.diameterMm ?? null;
    const length =
      k.lengthMm != null && k.lengthMm > 0
        ? {
            lengthMm: k.lengthMm,
            lengthSource: `Drawing: the knurl callout "${text}" states its length`,
          }
        : ring != null && ring.lengthMm > 0
          ? {
              lengthMm: ring.lengthMm,
              lengthSource: 'CAD: length of the turned diameter knurled (Ring feature)',
            }
          : { lengthMm: null, lengthSource: '' };
    const missing = [
      ...(diameterMm == null
        ? [
            `the diameter knurled (the knurl callout "${text}" names none and the CAD has no turned diameter)`,
          ]
        : []),
      ...(length.lengthMm == null
        ? [
            `the knurl's length (the knurl callout "${text}" states none${ring ? ' and its turned diameter has no length in the CAD' : ' and no turned diameter of the CAD is at its diameter'})`,
          ]
        : []),
    ];
    const pitchMm = k.pitchMm != null && k.pitchMm > 0 ? k.pitchMm : null;
    const pitch =
      k.tpi != null && k.tpi > 0
        ? {
            tpi: k.tpi,
            tpiSource: `Drawing: the knurl callout "${text}" states ${k.tpi} TPI`,
            pitchMm: null,
          }
        : pitchMm != null
          ? {
              tpi: 25.4 / pitchMm,
              tpiSource: `Drawing: the knurl callout "${text}" states a ${pitchMm} mm pitch: 25.4 / ${pitchMm} TPI`,
              pitchMm,
            }
          : { tpi: null, tpiSource: '', pitchMm: null };
    const label = ring
      ? ringLabel(ring)
      : named != null
        ? `Knurl Ø${named}`
        : `Knurl ${knurls.length > 1 ? i + 1 : ''}`.trim();
    return { label, diameterMm, diameterSource, ...length, ...pitch, ring, missing };
  });
}
