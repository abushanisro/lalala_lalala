/**
 * The tapped threads a part's NC programs are planned with, as the CAD engine's generation takes them (cad-engine cam/generate.py Thread):
 * the part's threads by size, as its costing taps them (mergeThreads): a size the model's analysis read as tapped is the model's holes,
 * at each diameter it draws them at (`drill_mm`, which the engine matches and drills them at: a tap drill, or a thread insert's wider one),
 * with the drawing's pitch and length where it states them; a size only the drawing calls for is the drawing's. Each thread's nominal
 * diameter and pitch are read from its size: the pitch it writes, else a unified inch size's own (25.4 / threads per inch), else the ISO 261
 * coarse pitch of a metric size. External threads (a turned or rolled thread on a shaft) are not tapped and are left out.
 *
 * Until 2026-12-10 only a read drawing's threads were sent: a part with a model and no drawing was costed with its model's tapped holes
 * while its programs tapped nothing, so with its cutting timed from CAM only, its tapping was unresolved.
 */
import { drawingThreadsOf, tappedHolesOfModel, threadSizeKey } from '../machining/feature-holes';
import { nominalThreadDiameterMm, unifiedThreadSize } from '../machining/thread-size';
import { isoCoarsePitchMm } from '../shared/core/default-rates.constants';

export interface CamThread {
  size: string;
  nominal_mm: number;
  pitch_mm: number;
  count: number;
  length_mm?: number;
  /** The diameter the model draws these holes at, when they were read from the model. */
  drill_mm?: number;
}

export interface CamThreads {
  /** The threads to tap; empty when the drawing calls for none. */
  threads: CamThread[];
  /** Internal threads whose size could not be read (no nominal diameter or pitch): not sent, named in the generation's assumptions. */
  unread: string[];
}

/** The engine takes at most this many holes of one thread. */
const MAX_COUNT = 1000;

/**
 * The part's tapped threads, or null when neither a read drawing nor the model's analysis says anything of threads (then none is tapped,
 * and the generation says why).
 */
export function camThreadsOf(drawingIntelligence: unknown, featureGraph?: unknown): CamThreads | null {
  const read = drawingIntelligence != null && typeof drawingIntelligence === 'object';
  const drawn = read ? drawingThreadsOf(drawingIntelligence).filter((t) => t.threadKind !== 'external' && t.size) : [];
  const modelled = tappedHolesOfModel(featureGraph).filter((t) => t.size && t.count > 0);
  if (!read && modelled.length === 0) return null;

  const drawnBySize = new Map(drawn.map((d) => [threadSizeKey(d.size).key, d]));
  // The model's holes of one size and drill diameter together: an M6 tapped at its 5 mm drill and an M6 insert at 6.5 mm are two threads.
  const byHole = new Map<string, { size: string; count: number; drillMm?: number }>();
  for (const t of modelled) {
    const key = `${threadSizeKey(t.size).key}|${t.drillMm != null ? t.drillMm.toFixed(2) : ''}`;
    const entry = byHole.get(key) ?? { size: t.size, count: 0, ...(t.drillMm != null ? { drillMm: t.drillMm } : {}) };
    entry.count += t.count;
    byHole.set(key, entry);
  }
  const modelSizes = new Set(modelled.map((t) => threadSizeKey(t.size).key));
  const wanted = [
    ...[...byHole.values()].map((m) => {
      const d = drawnBySize.get(threadSizeKey(m.size).key);
      return { size: d?.size ?? m.size, count: m.count, pitchMm: d?.pitchMm, lengthMm: d?.lengthMm, drillMm: m.drillMm, written: m.size };
    }),
    ...drawn.filter((d) => !modelSizes.has(threadSizeKey(d.size).key))
      .map((d) => ({ size: d.size, count: d.count, pitchMm: d.pitchMm, lengthMm: d.lengthMm, drillMm: undefined, written: d.size })),
  ];

  const threads: CamThread[] = [];
  const unread: string[] = [];
  for (const t of wanted) {
    const nominal = nominalThreadDiameterMm(t.size) ?? nominalThreadDiameterMm(t.written);
    const pitch = t.pitchMm ?? threadSizeKey(t.written).pitchMm ?? unifiedThreadSize(t.size)?.pitchMm ?? (nominal != null ? isoCoarsePitchMm(nominal) : null);
    if (nominal == null || pitch == null || !(pitch > 0) || pitch >= nominal) {
      unread.push(t.size);
      continue;
    }
    threads.push({
      size: t.size, nominal_mm: nominal, pitch_mm: pitch, count: Math.min(MAX_COUNT, Math.max(1, Math.round(t.count))),
      ...(t.lengthMm ? { length_mm: t.lengthMm } : {}),
      ...(t.drillMm ? { drill_mm: Math.round(t.drillMm * 1000) / 1000 } : {}),
    });
  }
  return { threads, unread };
}
