export type Slide = 'od' | 'end' | 'live';
export const SLIDES: readonly Slide[] = ['od', 'end', 'live'];
const SLIDE_NAME: Readonly<Record<Slide, string>> = {
  od: 'OD',
  end: 'end',
  live: 'live-tool',
};

export interface StationOp {
  name: string;
  seconds: number;
  slide: Slide;
  split?: number;
  parting?: boolean;
}

export interface SpindleLayout {
  spindles: number;
  od: readonly number[];
  end: readonly number[];
  live: readonly number[];
  back: readonly number[];
}

export interface PlannedOp {
  name: string;
  slide: Slide;
  seconds: number;
}

export interface PlannedStation {
  spindle: number;
  back: boolean;
  ops: PlannedOp[];
  seconds: number;
}

export interface StationPlan {
  stations: PlannedStation[];
  slowest: PlannedStation;
}

export function slideMakespan(durations: readonly number[], slides: number): number {
  if (durations.length === 0) return 0;
  if (slides <= 0) return Infinity;
  const total = durations.reduce((s, d) => s + d, 0);
  if (slides === 1) return total;
  if (durations.length <= slides) return Math.max(...durations);
  if (slides === 2 && durations.length <= 16) {
    let best = total;
    for (let mask = 0; mask < 1 << durations.length; mask++) {
      let a = 0;
      for (let i = 0; i < durations.length; i++) if (mask & (1 << i)) a += durations[i];
      best = Math.min(best, Math.max(a, total - a));
    }
    return best;
  }
  const loads = new Array<number>(slides).fill(0);
  for (const d of [...durations].sort((x, y) => y - x))
    loads[loads.indexOf(Math.min(...loads))] += d;
  return Math.max(...loads);
}

const SAME_TIME_S = 1e-9;

export function partitionOps(
  ops: readonly PlannedOp[],
  stations: readonly number[],
  slidesAt: (spindle: number) => number,
  lastTakesTail = false,
): { groups: PlannedOp[][]; seconds: number } | null {
  const n = ops.length;
  const f = stations.length;
  if (n === 0) return { groups: stations.map(() => []), seconds: 0 };
  if (f === 0) return null;
  const cost = (s: number, j: number, i: number) =>
    slideMakespan(
      ops.slice(j, i).map((o) => o.seconds),
      slidesAt(stations[s]),
    );
  const best = Array.from({ length: f + 1 }, () =>
    new Array<number>(n + 1).fill(Infinity),
  );
  const from = Array.from({ length: f + 1 }, () => new Array<number>(n + 1).fill(0));
  best[0][0] = 0;
  for (let s = 1; s <= f; s++) {
    for (let i = 0; i <= n; i++) {
      const tail = lastTakesTail && s === f && i === n;
      for (let j = 0; j <= (tail ? i - 1 : i); j++) {
        const v = Math.max(best[s - 1][j], cost(s - 1, j, i));
        if (v <= best[s][i] + SAME_TIME_S) {
          best[s][i] = Math.min(v, best[s][i]);
          from[s][i] = j;
        }
      }
    }
  }
  if (!Number.isFinite(best[f][n])) return null;
  const groups: PlannedOp[][] = new Array(f);
  for (let s = f, i = n; s >= 1; s--) {
    const j = from[s][i];
    groups[s - 1] = ops.slice(j, i);
    i = j;
  }
  return { groups, seconds: best[f][n] };
}

export const MAX_STATION_OPS = 200;

export function planStations(
  ops: readonly StationOp[],
  layout: SpindleLayout,
  times: { toolPositioningSec: number; partEjectSec: number },
): StationPlan | { missing: string } {
  const back = [...new Set(layout.back)].sort((a, b) => a - b);
  const front = Array.from({ length: layout.spindles }, (_, i) => i + 1).filter(
    (s) => !back.includes(s),
  );
  if (front.length === 0) return { missing: 'the machine has no front spindle' };
  const slidesOf = (slide: Slide) => (spindle: number) =>
    layout[slide].filter((s) => s === spindle).length;

  const expanded = ops
    .filter((o) => o.seconds > 0)
    .flatMap((o) => {
      const k = Math.max(1, Math.floor(o.split ?? 1));
      return Array.from({ length: k }, (_, p) => ({
        op: {
          name: k > 1 ? `${o.name} (${p + 1}/${k})` : o.name,
          slide: o.slide,
          seconds: o.seconds / k + times.toolPositioningSec,
        },
        parting: o.parting === true,
      }));
    });

  if (expanded.length > MAX_STATION_OPS)
    return {
      missing: `the part has ${expanded.length} operations to place on stations (at most ${MAX_STATION_OPS} are planned)`,
    };

  const opsAt = new Map<number, PlannedOp[]>(front.map((s) => [s, []]));
  const timeAt = new Map<number, number>(front.map((s) => [s, 0]));
  for (const slide of SLIDES) {
    const mine = expanded.filter((e) => e.op.slide === slide);
    const ordered = [
      ...mine.filter((e) => !e.parting),
      ...mine.filter((e) => e.parting),
    ].map((e) => e.op);
    if (ordered.length === 0) continue;
    const plan = partitionOps(
      ordered,
      front,
      slidesOf(slide),
      slide === 'od' && mine.some((e) => e.parting),
    );
    if (!plan)
      return {
        missing: `no ${SLIDE_NAME[slide]} slide for ${ordered.map((o) => o.name).join(', ')}`,
      };
    plan.groups.forEach((group, i) => {
      const spindle = front[i];
      opsAt.get(spindle)!.push(...group);
      timeAt.set(
        spindle,
        Math.max(
          timeAt.get(spindle)!,
          slideMakespan(
            group.map((o) => o.seconds),
            slidesOf(slide)(spindle),
          ),
        ),
      );
    });
  }

  const stations: PlannedStation[] = [
    ...front.map((spindle) => ({
      spindle,
      back: false,
      ops: opsAt.get(spindle)!,
      seconds: timeAt.get(spindle)!,
    })),
    ...back.map((spindle) => ({
      spindle,
      back: true,
      ops: [] as PlannedOp[],
      seconds: 0,
    })),
  ];
  stations.at(-1)!.seconds += times.partEjectSec;
  const slowest = stations.reduce((a, b) => (b.seconds > a.seconds ? b : a));
  return { stations, slowest };
}
