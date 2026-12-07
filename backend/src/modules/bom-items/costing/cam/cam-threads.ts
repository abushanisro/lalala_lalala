/**
 * The tapped threads a part's drawing calls for, as the CAD engine's NC program generation takes them (cad-engine cam/generate.py
 * Thread): a 3D model carries no thread, so the drawing says which holes are tapped. Each callout's nominal diameter and pitch are read
 * from its size: the pitch the callout writes, else a unified inch size's own (25.4 / threads per inch), else the ISO 261 coarse pitch
 * of a metric size. External threads (a turned or rolled thread on a shaft) are not tapped and are left out.
 */
import { drawingThreadsOf } from '../machining/feature-holes';
import { nominalThreadDiameterMm, unifiedThreadSize } from '../machining/thread-size';
import { isoCoarsePitchMm } from '../shared/core/default-rates.constants';

export interface CamThread {
  size: string;
  nominal_mm: number;
  pitch_mm: number;
  count: number;
  length_mm?: number;
}

export interface CamThreads {
  /** The threads to tap; empty when the drawing calls for none. */
  threads: CamThread[];
  /** Internal threads whose size could not be read (no nominal diameter or pitch): not sent, named in the generation's assumptions. */
  unread: string[];
}

/** The drawing's tapped threads, or null when the part has no read drawing (then nothing is said of threads, and none is tapped). */
export function camThreadsOf(drawingIntelligence: unknown): CamThreads | null {
  if (drawingIntelligence == null || typeof drawingIntelligence !== 'object') return null;
  const threads: CamThread[] = [];
  const unread: string[] = [];
  for (const t of drawingThreadsOf(drawingIntelligence)) {
    if (t.threadKind === 'external' || !t.size) continue;
    const nominal = nominalThreadDiameterMm(t.size);
    const pitch = t.pitchMm ?? unifiedThreadSize(t.size)?.pitchMm ?? (nominal != null ? isoCoarsePitchMm(nominal) : null);
    if (nominal == null || pitch == null || !(pitch > 0) || pitch >= nominal) {
      unread.push(t.size);
      continue;
    }
    threads.push({ size: t.size, nominal_mm: nominal, pitch_mm: pitch, count: Math.max(1, Math.round(t.count)), ...(t.lengthMm ? { length_mm: t.lengthMm } : {}) });
  }
  return { threads, unread };
}
