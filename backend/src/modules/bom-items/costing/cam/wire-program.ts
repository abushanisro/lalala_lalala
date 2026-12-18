import type { WireCutTime } from '../machining/operation/wire-edm-time';

export const WIRE_PREFIX = 'wire-edm-';
export const isWireProgram = (fileName: string): boolean =>
  fileName.startsWith(WIRE_PREFIX);

export interface WirePass {
  name: string;
  feedMmMin: number;
}

export interface WireSlotPlan {
  key: string;
  label: string;
  featureId: string;
  occurrenceIndex: number;
  thicknessMm: number;
  passes: WirePass[];
}

export interface WirePlan {
  machineName: string | null;
  wire: string;
  threadingS: number;
  slots: WireSlotPlan[];
}

export const wireSlotKey = (featureId: string, occurrenceIndex: number): string =>
  `${featureId}#${String(occurrenceIndex)}`;

export function wirePassesOf(
  group: Pick<WireCutTime, 'areaRate' | 'thicknessMm' | 'skimS' | 'pathMm'>,
): WirePass[] {
  const rough = group.areaRate / group.thicknessMm;
  return [
    { name: 'rough', feedMmMin: round(rough) },
    ...group.skimS.map((s, k) => ({
      name: `skim ${String(k + 1)}`,
      feedMmMin: round(s > 0 ? (group.pathMm / s) * 60 : rough),
    })),
  ];
}

const round = (v: number): number => Math.round(v * 1000) / 1000;

export function wirePlanOf(
  groups: readonly Pick<
    WireCutTime,
    'label' | 'areaRate' | 'thicknessMm' | 'skimS' | 'pathMm'
  >[],
  occurrences: readonly (
    readonly { featureId: string; occurrenceIndex: number }[] | undefined
  )[],
  machine: { machineName: string | null; wire: string; threadingS: number },
): WirePlan {
  const slots = groups.flatMap((group, i) =>
    (occurrences[i] ?? []).map((o) => ({
      key: wireSlotKey(o.featureId, o.occurrenceIndex),
      label: group.label,
      featureId: o.featureId,
      occurrenceIndex: o.occurrenceIndex,
      thicknessMm: group.thicknessMm,
      passes: wirePassesOf(group),
    })),
  );
  return { ...machine, slots };
}

export interface KeptWireProgram {
  file_name: string;
  kind: string;
  result: {
    operations?:
      | {
          index?: number;
          total_s?: number;
          cutting_s?: number;
          rapid_s?: number;
          thread_s?: number;
          cutting_mm?: number;
        }[]
      | null;
    generated?: {
      version?: string | null;
      wire?: {
        operations?:
          | {
              slot?: string;
              path_mm?: number;
              thickness_mm?: number;
              closed?: boolean;
              passes?: { name?: string; feed_mm_min?: number }[];
            }[]
          | null;
        notGenerated?: { slot?: string; reason?: string }[] | null;
      } | null;
    } | null;
  } | null;
}

export interface RecordedSlot {
  program: string;
  place: number;
  totalS: number;
  cuttingS: number;
  rapidS: number;
  threadS: number;
  pathMm: number;
  thicknessMm: number;
  passes: WirePass[];
}

export interface RecordedWire {
  slots: Map<string, RecordedSlot>;
  notGenerated: Map<string, string>;
  programs: string[];
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export function recordedWireOf(
  rows: readonly KeptWireProgram[] | null | undefined,
): RecordedWire | null {
  const wire = (rows ?? []).filter((r) => r.kind === 'wire' && r.result?.generated?.wire);
  if (wire.length === 0) return null;
  const out: RecordedWire = { slots: new Map(), notGenerated: new Map(), programs: [] };
  for (const row of wire) {
    const stated = row.result?.generated?.wire?.operations ?? [];
    const timed = row.result?.operations ?? [];
    if (stated.length > 0) out.programs.push(row.file_name);
    stated.forEach((slot, place) => {
      const time = timed.at(place);
      if (!slot.slot || !time) return;
      out.slots.set(slot.slot, {
        program: row.file_name,
        place,
        totalS: num(time.total_s),
        cuttingS: num(time.cutting_s),
        rapidS: num(time.rapid_s),
        threadS: num(time.thread_s),
        pathMm: num(slot.path_mm),
        thicknessMm: num(slot.thickness_mm),
        passes: (slot.passes ?? []).map((p) => ({
          name: p.name ?? '',
          feedMmMin: num(p.feed_mm_min),
        })),
      });
    });
    for (const left of row.result?.generated?.wire?.notGenerated ?? []) {
      if (left.slot)
        out.notGenerated.set(left.slot, left.reason ?? 'no path could be written');
    }
  }
  return out;
}

export function sameWireSlot(
  recorded: Pick<RecordedSlot, 'thicknessMm' | 'passes'>,
  planned: Pick<WireSlotPlan, 'thicknessMm' | 'passes'>,
): boolean {
  if (recorded.passes.length !== planned.passes.length) return false;
  if (
    Math.abs(recorded.thicknessMm - planned.thicknessMm) >
    Math.max(0.5, 0.05 * planned.thicknessMm)
  )
    return false;
  return recorded.passes.every(
    (p, i) =>
      Math.abs(p.feedMmMin - (planned.passes[i]?.feedMmMin ?? NaN)) <=
      0.002 * Math.max(1, p.feedMmMin),
  );
}
