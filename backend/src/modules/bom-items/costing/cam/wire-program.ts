/**
 * A part's wire EDM program: what it is written from, and what was recorded of it.
 *
 * The Wire EDM cost line works out each slot's passes (the rough cut and the skims, each with its feed along the outline) from the
 * machine's technology table and the wall the wire goes through (wire-edm-time.ts). The same passes are what the program is written
 * with (cad-engine cam/wire_edm.py), so the program and the cost are of one set of operations. Once a program is kept, the line's
 * time is the time of its recorded moves: the outline as the model has it, not the length a feature states.
 *
 * A recorded slot is used only while it is the slot the line would write now (the same wall and the same feeds): a part costed on
 * another machine, or to another finish, has other feeds, and its line says the program is to be written again.
 */
import type { WireCutTime } from '../machining/operation/wire-edm-time';

/** The file name a generated wire program is kept under: not a mill's or a lathe's generated program (cam-time.ts GENERATED_PREFIX). */
export const WIRE_PREFIX = 'wire-edm-';
export const isWireProgram = (fileName: string): boolean => fileName.startsWith(WIRE_PREFIX);

export interface WirePass { name: string; feedMmMin: number }

/** One slot the program cuts: its key (the model's feature and occurrence), the wall, and its passes in order. */
export interface WireSlotPlan {
  key: string;
  label: string;
  featureId: string;
  occurrenceIndex: number;
  thicknessMm: number;
  passes: WirePass[];
}

/** What a part's wire program is written from: its slots, and the machine's wire and threading time. */
export interface WirePlan {
  machineName: string | null;
  wire: string;
  threadingS: number;
  slots: WireSlotPlan[];
}

export const wireSlotKey = (featureId: string, occurrenceIndex: number): string => `${featureId}#${String(occurrenceIndex)}`;

/** The passes of one group of slots, as its time was worked out: the rough cut's feed, then each skim's. */
export function wirePassesOf(group: Pick<WireCutTime, 'areaRate' | 'thicknessMm' | 'skimS' | 'pathMm'>): WirePass[] {
  const rough = group.areaRate / group.thicknessMm;
  return [
    { name: 'rough', feedMmMin: round(rough) },
    // A skim's feed is the path over its time: the figure the time was worked out with.
    ...group.skimS.map((s, k) => ({ name: `skim ${String(k + 1)}`, feedMmMin: round(s > 0 ? (group.pathMm / s) * 60 : rough) })),
  ];
}

const round = (v: number): number => Math.round(v * 1000) / 1000;

/** The plan of a line's slots: one slot for each occurrence of each group that names its occurrences on the model. */
export function wirePlanOf(
  groups: readonly (Pick<WireCutTime, 'label' | 'areaRate' | 'thicknessMm' | 'skimS' | 'pathMm'>)[],
  occurrences: readonly (readonly { featureId: string; occurrenceIndex: number }[] | undefined)[],
  machine: { machineName: string | null; wire: string; threadingS: number },
): WirePlan {
  const slots = groups.flatMap((group, i) => (occurrences[i] ?? []).map((o) => ({
    key: wireSlotKey(o.featureId, o.occurrenceIndex), label: group.label, featureId: o.featureId, occurrenceIndex: o.occurrenceIndex,
    thicknessMm: group.thicknessMm, passes: wirePassesOf(group),
  })));
  return { ...machine, slots };
}

/** A kept wire program as far as the cost reads it (bom_item_nc_programs: file_name, kind, result). */
export interface KeptWireProgram {
  file_name: string;
  kind: string;
  result: {
    operations?: { index?: number; total_s?: number; cutting_s?: number; rapid_s?: number; thread_s?: number; cutting_mm?: number }[] | null;
    generated?: {
      version?: string | null;
      wire?: {
        operations?: { slot?: string; path_mm?: number; thickness_mm?: number; closed?: boolean; passes?: { name?: string; feed_mm_min?: number }[] }[] | null;
        notGenerated?: { slot?: string; reason?: string }[] | null;
      } | null;
    } | null;
  } | null;
}

/** One slot as its program recorded it: where it is in the program, and its time by what the machine does. */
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
  /** The slots a program could not be written for, with why (a floor, a taper, a wall of another thickness). */
  notGenerated: Map<string, string>;
  programs: string[];
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** What the part's kept wire programs recorded, by slot. Null with no wire program kept. */
export function recordedWireOf(rows: readonly KeptWireProgram[] | null | undefined): RecordedWire | null {
  const wire = (rows ?? []).filter((r) => r.kind === 'wire' && r.result?.generated?.wire);
  if (wire.length === 0) return null;
  const out: RecordedWire = { slots: new Map(), notGenerated: new Map(), programs: [] };
  for (const row of wire) {
    const stated = row.result?.generated?.wire?.operations ?? [];
    const timed = row.result?.operations ?? [];
    if (stated.length > 0) out.programs.push(row.file_name);
    stated.forEach((slot, place) => {
      // None for a slot the program's timing has no operation for.
      const time = timed.at(place);
      if (!slot.slot || !time) return;
      out.slots.set(slot.slot, {
        program: row.file_name, place, totalS: num(time.total_s), cuttingS: num(time.cutting_s), rapidS: num(time.rapid_s), threadS: num(time.thread_s),
        pathMm: num(slot.path_mm), thicknessMm: num(slot.thickness_mm),
        passes: (slot.passes ?? []).map((p) => ({ name: p.name ?? '', feedMmMin: num(p.feed_mm_min) })),
      });
    });
    for (const left of row.result?.generated?.wire?.notGenerated ?? []) {
      if (left.slot) out.notGenerated.set(left.slot, left.reason ?? 'no path could be written');
    }
  }
  return out;
}

/** Whether a recorded slot is the one the line would write now: the same wall, and the same passes at the same feeds. */
export function sameWireSlot(recorded: Pick<RecordedSlot, 'thicknessMm' | 'passes'>, planned: Pick<WireSlotPlan, 'thicknessMm' | 'passes'>): boolean {
  if (recorded.passes.length !== planned.passes.length) return false;
  // The wall is measured on the model by the program's writer, within what it allows of the stated one (cam/wire_edm.py WALL_TOL).
  if (Math.abs(recorded.thicknessMm - planned.thicknessMm) > Math.max(0.5, 0.05 * planned.thicknessMm)) return false;
  return recorded.passes.every((p, i) => Math.abs(p.feedMmMin - (planned.passes[i]?.feedMmMin ?? NaN)) <= 0.002 * Math.max(1, p.feedMmMin));
}
