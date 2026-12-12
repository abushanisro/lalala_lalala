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
import type { ExternalThread, KnurlOp } from '../machining/external-threads';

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

/**
 * What the engine takes of one thread (cad-engine main.py, /cam/generate): it refuses the whole request for one thread outside these,
 * and the part then has no programs and no cutting cost. A thread outside them is a misread (a drawing's "M65" read with a 14 mm
 * pitch), not a thread a tap cuts: it is left unread here, said in the generation's assumptions, and the rest of the part is planned.
 */
const ENGINE_TAKES = { nominalMm: [0.5, 200], pitchMm: [0.1, 10], lengthMm: [0, 2000], drillMm: [0.3, 200] } as const;
const within = (value: number, [low, high]: readonly [number, number]): boolean => value >= low && value <= high;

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
    if (nominal == null || pitch == null || pitch >= nominal || !within(nominal, ENGINE_TAKES.nominalMm) || !within(pitch, ENGINE_TAKES.pitchMm)) {
      unread.push(t.size);
      continue;
    }
    // A length or a drill the engine would refuse is left out: the thread is then planned at the depth and drill of its size.
    threads.push({
      size: t.size, nominal_mm: nominal, pitch_mm: pitch, count: Math.min(MAX_COUNT, Math.max(1, Math.round(t.count))),
      ...(t.lengthMm && within(t.lengthMm, ENGINE_TAKES.lengthMm) ? { length_mm: t.lengthMm } : {}),
      ...(t.drillMm && within(t.drillMm, ENGINE_TAKES.drillMm) ? { drill_mm: Math.round(t.drillMm * 1000) / 1000 } : {}),
    });
  }
  return { threads, unread };
}

/** What a drawing calls for on a turned diameter, as the engine's lathe planner takes it (cad-engine cam/turning.py, `features`). */
export interface CamTurnedFeature {
  kind: 'thread' | 'knurl';
  diameter_mm: number;
  pitch_mm?: number;
  length_mm?: number;
  count: number;
  label: string;
}

/**
 * What a part's route tells its CAM programs beyond its model and its tapped threads (BomItemCostingService.camRouteWorkOf): the
 * external threads its lathe turns and the knurls it rolls, which only the drawing states, and the features another process of the
 * route makes (a slot wire EDM cuts), each as the faces of the model it is. The programs cut the first and leave the second alone, so
 * each feature is costed once, by the process that makes it.
 */
export interface CamRouteWork {
  turned: CamTurnedFeature[];
  madeElsewhere: number[][];
}

/** The costing's external threads and knurls (external-threads.ts) as the lathe planner takes them; one with no diameter is left out (its line says what it lacks). */
export function camTurnedFeaturesOf(threads: readonly ExternalThread[], knurls: readonly KnurlOp[]): CamTurnedFeature[] {
  const positive = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
  return [
    ...threads.filter((t) => positive(t.diameterMm)).map((t): CamTurnedFeature => ({
      kind: 'thread', diameter_mm: t.diameterMm, count: Math.max(1, Math.round(t.threads) || 1), label: t.size,
      ...(positive(t.pitchMm) ? { pitch_mm: t.pitchMm } : {}), ...(positive(t.lengthMm) ? { length_mm: t.lengthMm } : {}),
    })),
    ...knurls.filter((k) => positive(k.diameterMm)).map((k): CamTurnedFeature => {
      const pitch = positive(k.pitchMm) ? k.pitchMm : positive(k.tpi) ? 25.4 / k.tpi : null;
      return {
        kind: 'knurl', diameter_mm: k.diameterMm as number, count: 1, label: k.label,
        ...(pitch != null ? { pitch_mm: Math.round(pitch * 1000) / 1000 } : {}), ...(positive(k.lengthMm) ? { length_mm: k.lengthMm } : {}),
      };
    }),
  ];
}

/** The model faces of feature_graph_v2 occurrences (their face_ids), one list per occurrence; an occurrence that lists none is left out. */
export function camFaceGroupsOf(features: readonly unknown[] | null | undefined, refs: readonly { featureId: string; occurrenceIndex: number }[]): number[][] {
  const byId = new Map((features ?? []).map((f) => [(f as { id?: unknown }).id, f as { occurrences?: { face_ids?: unknown }[] }]));
  return refs.flatMap(({ featureId, occurrenceIndex }) => {
    const faces = byId.get(featureId)?.occurrences?.[occurrenceIndex]?.face_ids;
    const ids = Array.isArray(faces) ? faces.filter((v): v is number => Number.isInteger(v) && v >= 0) : [];
    return ids.length > 0 ? [ids] : [];
  });
}

/**
 * What of the drawing, beyond its tapped threads, changes the programs (camRouteWorkOf): every thread it calls (one on a turned
 * diameter is turned), its knurls, and a heat treatment (it sends the part's slots to wire EDM). For the programs' fingerprint.
 */
export function camDrawingCalls(drawingIntelligence: unknown, heatTreatment: unknown): string[] {
  const knurls = (drawingIntelligence as { knurls?: unknown } | null | undefined)?.knurls;
  return [
    ...drawingThreadsOf(drawingIntelligence).map((t) => `thread:${t.size}:${t.count}:${t.threadKind ?? ''}:${t.lengthMm ?? ''}:${t.pitchMm ?? ''}`),
    ...(Array.isArray(knurls) && knurls.length > 0 ? [`knurls:${JSON.stringify(knurls)}`] : []),
    ...(typeof heatTreatment === 'string' && heatTreatment.trim() ? [`heat:${heatTreatment.trim()}`] : []),
  ];
}
