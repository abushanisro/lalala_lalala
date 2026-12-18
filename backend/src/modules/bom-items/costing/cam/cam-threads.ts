import {
  drawingThreadsOf,
  tappedHolesOfModel,
  threadSizeKey,
} from '../machining/feature-holes';
import { nominalThreadDiameterMm, unifiedThreadSize } from '../machining/thread-size';
import { isoCoarsePitchMm } from '../shared/core/default-rates.constants';
import type { ExternalThread, KnurlOp } from '../machining/external-threads';

export interface CamThread {
  size: string;
  nominal_mm: number;
  pitch_mm: number;
  count: number;
  length_mm?: number;
  drill_mm?: number;
}

export interface CamThreads {
  threads: CamThread[];
  unread: string[];
}

const ENGINE_TAKES = {
  nominalMm: [0.5, 200],
  pitchMm: [0.1, 10],
  lengthMm: [0, 2000],
  drillMm: [0.3, 200],
} as const;
const within = (value: number, [low, high]: readonly [number, number]): boolean =>
  value >= low && value <= high;

const MAX_COUNT = 1000;

export function camThreadsOf(
  drawingIntelligence: unknown,
  featureGraph?: unknown,
): CamThreads | null {
  const read = drawingIntelligence != null && typeof drawingIntelligence === 'object';
  const drawn = read
    ? drawingThreadsOf(drawingIntelligence).filter(
        (t) => t.threadKind !== 'external' && t.size,
      )
    : [];
  const modelled = tappedHolesOfModel(featureGraph).filter((t) => t.size && t.count > 0);
  if (!read && modelled.length === 0) return null;

  const drawnBySize = new Map(drawn.map((d) => [threadSizeKey(d.size).key, d]));
  const byHole = new Map<string, { size: string; count: number; drillMm?: number }>();
  for (const t of modelled) {
    const key = `${threadSizeKey(t.size).key}|${t.drillMm != null ? t.drillMm.toFixed(2) : ''}`;
    const entry = byHole.get(key) ?? {
      size: t.size,
      count: 0,
      ...(t.drillMm != null ? { drillMm: t.drillMm } : {}),
    };
    entry.count += t.count;
    byHole.set(key, entry);
  }
  const modelSizes = new Set(modelled.map((t) => threadSizeKey(t.size).key));
  const wanted = [
    ...[...byHole.values()].map((m) => {
      const d = drawnBySize.get(threadSizeKey(m.size).key);
      return {
        size: d?.size ?? m.size,
        count: m.count,
        pitchMm: d?.pitchMm,
        lengthMm: d?.lengthMm,
        drillMm: m.drillMm,
        written: m.size,
      };
    }),
    ...drawn
      .filter((d) => !modelSizes.has(threadSizeKey(d.size).key))
      .map((d) => ({
        size: d.size,
        count: d.count,
        pitchMm: d.pitchMm,
        lengthMm: d.lengthMm,
        drillMm: undefined,
        written: d.size,
      })),
  ];

  const threads: CamThread[] = [];
  const unread: string[] = [];
  for (const t of wanted) {
    const nominal = nominalThreadDiameterMm(t.size) ?? nominalThreadDiameterMm(t.written);
    const pitch =
      t.pitchMm ??
      threadSizeKey(t.written).pitchMm ??
      unifiedThreadSize(t.size)?.pitchMm ??
      (nominal != null ? isoCoarsePitchMm(nominal) : null);
    if (
      nominal == null ||
      pitch == null ||
      pitch >= nominal ||
      !within(nominal, ENGINE_TAKES.nominalMm) ||
      !within(pitch, ENGINE_TAKES.pitchMm)
    ) {
      unread.push(t.size);
      continue;
    }
    threads.push({
      size: t.size,
      nominal_mm: nominal,
      pitch_mm: pitch,
      count: Math.min(MAX_COUNT, Math.max(1, Math.round(t.count))),
      ...(t.lengthMm && within(t.lengthMm, ENGINE_TAKES.lengthMm)
        ? { length_mm: t.lengthMm }
        : {}),
      ...(t.drillMm && within(t.drillMm, ENGINE_TAKES.drillMm)
        ? { drill_mm: Math.round(t.drillMm * 1000) / 1000 }
        : {}),
    });
  }
  return { threads, unread };
}

export interface CamTurnedFeature {
  kind: 'thread' | 'knurl';
  diameter_mm: number;
  pitch_mm?: number;
  length_mm?: number;
  count: number;
  label: string;
}

export interface CamRouteWork {
  turned: CamTurnedFeature[];
  madeElsewhere: number[][];
}

export function camTurnedFeaturesOf(
  threads: readonly ExternalThread[],
  knurls: readonly KnurlOp[],
): CamTurnedFeature[] {
  const positive = (v: number | null | undefined): v is number =>
    typeof v === 'number' && Number.isFinite(v) && v > 0;
  return [
    ...threads
      .filter((t) => positive(t.diameterMm))
      .map((t): CamTurnedFeature => ({
        kind: 'thread',
        diameter_mm: t.diameterMm,
        count: Math.max(1, Math.round(t.threads) || 1),
        label: t.size,
        ...(positive(t.pitchMm) ? { pitch_mm: t.pitchMm } : {}),
        ...(positive(t.lengthMm) ? { length_mm: t.lengthMm } : {}),
      })),
    ...knurls
      .filter((k) => positive(k.diameterMm))
      .map((k): CamTurnedFeature => {
        const pitch = positive(k.pitchMm)
          ? k.pitchMm
          : positive(k.tpi)
            ? 25.4 / k.tpi
            : null;
        return {
          kind: 'knurl',
          diameter_mm: k.diameterMm as number,
          count: 1,
          label: k.label,
          ...(pitch != null ? { pitch_mm: Math.round(pitch * 1000) / 1000 } : {}),
          ...(positive(k.lengthMm) ? { length_mm: k.lengthMm } : {}),
        };
      }),
  ];
}

export function camFaceGroupsOf(
  features: readonly unknown[] | null | undefined,
  refs: readonly { featureId: string; occurrenceIndex: number }[],
): number[][] {
  const byId = new Map(
    (features ?? []).map((f) => [
      (f as { id?: unknown }).id,
      f as { occurrences?: { face_ids?: unknown }[] },
    ]),
  );
  return refs.flatMap(({ featureId, occurrenceIndex }) => {
    const faces = byId.get(featureId)?.occurrences?.[occurrenceIndex]?.face_ids;
    const ids = Array.isArray(faces)
      ? faces.filter((v): v is number => Number.isInteger(v) && v >= 0)
      : [];
    return ids.length > 0 ? [ids] : [];
  });
}

export function camDrawingCalls(
  drawingIntelligence: unknown,
  heatTreatment: unknown,
): string[] {
  const knurls = (drawingIntelligence as { knurls?: unknown } | null | undefined)?.knurls;
  return [
    ...drawingThreadsOf(drawingIntelligence).map(
      (t) =>
        `thread:${t.size}:${t.count}:${t.threadKind ?? ''}:${t.lengthMm ?? ''}:${t.pitchMm ?? ''}`,
    ),
    ...(Array.isArray(knurls) && knurls.length > 0
      ? [`knurls:${JSON.stringify(knurls)}`]
      : []),
    ...(typeof heatTreatment === 'string' && heatTreatment.trim()
      ? [`heat:${heatTreatment.trim()}`]
      : []),
  ];
}
