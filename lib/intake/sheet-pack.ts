import type { PackRow } from '@/lib/api/drawing-packs';
import type { DrawingReading } from '@/lib/api/drawing-readings';

import { planPart, type IntakePlan, type PlanPart } from './plan';

import type { IntakeEvent, IntakeResult, Made } from './run';

export const SHEET_METAL = 'Sheet Metal';
export const MACHINED = 'Stock Machining';
export const PACK_PARTS_AT_ONCE = 2;

export type PackPartState =
  'waiting' | 'reading' | 'costing' | 'costed' | 'not_costed' | 'failed';

export interface PackPart {
  key: string;
  file: string;
  state: PackPartState;
  detail: string;
  processGroup: string | null;
  grade: string | null;
  gradeWhy: string | null;
  itemId: string | null;
  row: PackRow | null;
}

export interface PackSettings {
  name: string;
  location: string;
  batchSize: number;
  annualVolume: number;
  test: boolean;
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);

export interface KeptPack {
  made: Made;
  settings: PackSettings;
  parts: PackPart[];
}

export function keptPackFrom(raw: string | null): KeptPack | null {
  if (!raw) return null;
  let kept: unknown;
  try {
    kept = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof kept !== 'object' || kept === null) return null;
  const { made, settings, parts } = kept as Record<string, unknown>;
  const ids = made as Partial<Record<keyof Made, unknown>> | null | undefined;
  if (!ids || !isId(ids.projectId) || !isId(ids.bomId)) return null;
  if (typeof settings !== 'object' || settings === null || !Array.isArray(parts))
    return null;
  const partsOk = parts.every((p: unknown) => {
    if (typeof p !== 'object' || p === null) return false;
    const { itemId, row } = p as { itemId?: unknown; row?: { itemId?: unknown } | null };
    return (itemId == null || isId(itemId)) && (row == null || isId(row.itemId));
  });
  if (!partsOk) return null;
  return {
    made: { projectId: ids.projectId, bomId: ids.bomId },
    settings: settings as PackSettings,
    parts: parts as PackPart[],
  };
}

export interface GradeChoice {
  grade: string | null;
  why: string;
}

export interface PackDeps {
  read(file: File): Promise<DrawingReading>;
  grade(stated: string, processGroup: string, partName: string): Promise<GradeChoice>;
  begin(plan: IntakePlan, onEvent: (event: IntakeEvent) => void): Promise<Made>;
  run(
    plan: IntakePlan,
    files: ReadonlyMap<string, File>,
    onEvent: (event: IntakeEvent) => void,
    made: Made,
  ): Promise<IntakeResult>;
  row(itemId: string, location: string): Promise<PackRow>;
}

const PDF = /\.pdf$/i;
const HIDDEN = /(^|\/)(__MACOSX|\.)/;

export async function drawingsOf(files: readonly File[]): Promise<File[]> {
  const out: File[] = [];
  for (const file of files) {
    if (PDF.test(file.name)) {
      out.push(file);
      continue;
    }
    if (!/\.zip$/i.test(file.name)) continue;
    const { default: JSZip } = await import('jszip');
    const zip = await JSZip.loadAsync(await file.arrayBuffer());
    for (const entry of Object.values(zip.files)) {
      if (entry.dir || !PDF.test(entry.name) || HIDDEN.test(entry.name)) continue;
      const bytes = await entry.async('arraybuffer');
      const name = entry.name.split('/').pop() ?? entry.name;
      out.push(new File([bytes], name, { type: 'application/pdf' }));
    }
  }
  const seen = new Map<string, number>();
  return out.map((file) => {
    const times = (seen.get(file.name) ?? 0) + 1;
    seen.set(file.name, times);
    if (times === 1) return file;
    const named = file.name.replace(PDF, ` (${times}).pdf`);
    return new File([file], named, { type: file.type });
  });
}

export function processOf(reading: DrawingReading): string {
  return reading.process?.family === 'machining' ? MACHINED : SHEET_METAL;
}

const waiting = (file: File): PackPart => ({
  key: file.name,
  file: file.name,
  state: 'waiting',
  detail: '',
  processGroup: null,
  grade: null,
  gradeWhy: null,
  itemId: null,
  row: null,
});

export function packPlan(settings: PackSettings, parts: PlanPart[]): IntakePlan {
  return {
    projectName: settings.name,
    bomName: settings.name,
    location: settings.location,
    annualVolume: settings.annualVolume,
    batchSize: settings.batchSize,
    parts,
    cadFiles: [],
  };
}

const messageOf = (error: unknown): string =>
  error instanceof Error && error.message ? error.message : 'The server did not answer.';

export async function runSheetPack(
  drawings: readonly File[],
  settings: PackSettings,
  deps: PackDeps,
  onPart: (part: PackPart) => void,
  onMade: (made: Made) => void,
  stopped: () => boolean = () => false,
): Promise<PackPart[]> {
  const parts = drawings.map(waiting);
  parts.forEach(onPart);
  const made = await deps.begin(packPlan(settings, []), () => undefined);
  onMade(made);
  const grades = new Map<string, Promise<GradeChoice>>();
  const gradeOf = (stated: string, processGroup: string, name: string) => {
    const key = `${processGroup}\u0000${stated.trim().toLowerCase()}`;
    let found = grades.get(key);
    if (!found) {
      found = deps.grade(stated, processGroup, name);
      grades.set(key, found);
    }
    return found;
  };
  const update = (at: number, change: Partial<PackPart>) => {
    const was = parts[at];
    if (!was) return;
    const next = { ...was, ...change };
    parts[at] = next;
    onPart(next);
  };
  const one = async (at: number) => {
    const file = drawings[at];
    if (!file) return;
    try {
      update(at, { state: 'reading', detail: 'Reading the drawing' });
      const reading = await deps.read(file);
      const read = planPart(file.name, reading, [SHEET_METAL, MACHINED]);
      if (!read) {
        update(at, {
          state: 'not_costed',
          detail: 'This file is not a drawing of a part.',
        });
        return;
      }
      const processGroup = processOf(reading);
      const choice = read.materialRead
        ? await gradeOf(read.materialRead, processGroup, read.name)
        : { grade: null, why: 'The drawing states no material.' };
      const part: PlanPart = {
        ...read,
        processGroup,
        grade: choice.grade,
        quantity: 1,
      };
      update(at, {
        state: 'costing',
        detail: `Costing as ${processGroup}`,
        processGroup,
        grade: choice.grade,
        gradeWhy: choice.why,
      });
      const result = await deps.run(
        packPlan(settings, [part]),
        new Map([[file.name, file]]),
        () => undefined,
        made,
      );
      const outcome = result.parts[0];
      const itemId = outcome?.itemId ?? null;
      const row = itemId
        ? await deps.row(itemId, settings.location).catch(() => null)
        : null;
      update(at, {
        state: outcome?.costed ? 'costed' : 'not_costed',
        detail: outcome?.detail ?? 'No outcome.',
        itemId,
        row,
      });
    } catch (error) {
      update(at, { state: 'failed', detail: messageOf(error) });
    }
  };
  let next = 0;
  const worker = async () => {
    for (let at = next++; at < drawings.length && !stopped(); at = next++) await one(at);
  };
  await Promise.all(
    Array.from({ length: Math.min(PACK_PARTS_AT_ONCE, drawings.length) }, worker),
  );
  return parts;
}
