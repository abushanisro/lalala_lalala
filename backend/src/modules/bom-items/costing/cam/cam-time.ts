import type { SetupApproach } from '../machining/setup-axis-rule';

export const GENERATED_PREFIX = 'model-setup-';
export const DRAWING_PREFIX = 'drawing-setup-';
export const isGeneratedProgram = (fileName: string): boolean =>
  fileName.startsWith(GENERATED_PREFIX) || fileName.startsWith(DRAWING_PREFIX);

export interface MachineTiming {
  fingerprint: string;
  machineName: string;
  total_s: number;
  complete: boolean;
  spindleHeld: boolean;
  operations: StoredNcOperation[];
  setup?: SideSetup;
}

export interface SideSetup {
  number: number;
  of: number;
  program?: SetupProgramTiming;
}

export interface SetupProgramTiming {
  name: string;
  sides: string[];
  run: [number, number][];
  times: Record<string, unknown>;
}

export interface StoredNcOperation {
  label?: string | null;
  tool?: string | null;
  total_s?: number | null;
  cutting_s?: number | null;
  holes?: number | null;
  rapid_s?: number | null;
  retract_s?: number | null;
  tool_change_s?: number | null;
  index_s?: number | null;
  thread_s?: number | null;
}

const KEPT_FIELDS = [
  'label',
  'tool',
  'total_s',
  'cutting_s',
  'holes',
  'rapid_s',
  'retract_s',
  'tool_change_s',
  'index_s',
  'thread_s',
] as const;

export function keptOperation(o: StoredNcOperation): StoredNcOperation {
  return Object.fromEntries(KEPT_FIELDS.map((k) => [k, o[k] ?? null]));
}

function splitOfStored(o: StoredNcOperation): CamOperationSplit | undefined {
  if (o.rapid_s == null && o.tool_change_s == null && o.retract_s == null)
    return undefined;
  return {
    cuttingS: seconds(o.cutting_s),
    rapidS: seconds(o.rapid_s),
    retractS: seconds(o.retract_s),
    toolChangeS: seconds(o.tool_change_s),
    turnS: seconds(o.index_s),
    threadS: seconds(o.thread_s),
  };
}

export interface StoredNcProgram {
  file_name: string;
  kind: string;
  created_at?: string | null;
  machine?: { name?: string | null } | null;
  result: {
    total_s?: number | null;
    complete?: boolean | null;
    operations?: StoredNcOperation[] | null;
    generated?: {
      tools?:
        | {
            number?: number | string | null;
            kind?: string | null;
            label?: string | null;
            diameter_mm?: number | null;
            teeth?: number | null;
          }[]
        | null;
      version?: string | null;
      unreachedPct?: number | null;
      holes?: { drilled?: number; found?: number; tapped?: number } | null;
      warnings?: string[] | null;
      notGenerated?: string[] | null;
      estimated?: CamEstimate[] | null;
      operations?: { operation?: string | null; faces?: number[] | null }[] | null;
      setup?: string | null;
      axis?: number[] | null;
      frame?: string | null;
      setupIndex?: number | null;
    } | null;
    byMachine?: Partial<Record<string, MachineTiming>> | null;
  } | null;
}

export const CAM_FEATURE_VERSION = 'cam-feat-1';

export function laminateProgramsOf<T extends StoredNcProgram>(rows: readonly T[]): T[] {
  return rows.filter(
    (r) =>
      !isGeneratedProgram(r.file_name) ||
      r.result?.generated?.version === CAM_FEATURE_VERSION,
  );
}

export type CamLineKind = 'mill' | 'drill' | 'tap';

export interface CamEstimate {
  what: string;
  minutes: number;
  process: 'mill' | 'edm';
  basis: string;
  faceIds?: number[];
  operation?: CamCatalogOperation;
  wire?: {
    cuts: { pathMm: number; thicknessMm: number; count: number }[];
    starts: number;
  };
}

export interface CamOperationSplit {
  cuttingS: number;
  rapidS: number;
  retractS: number;
  toolChangeS: number;
  turnS: number;
  threadS: number;
}

export interface CamOperation {
  name: string;
  program: string;
  line: CamLineKind;
  timeSec: number;
  holes: number;
  split?: CamOperationSplit;
  operation?: CamCatalogOperation | null;
  faceIds?: number[];
  place: number;
  setup?: { number: number; index: number };
}

export const CAM_CATALOG_OPERATIONS = [
  'Facing',
  'Rough Milling',
  'General Mill Finishing',
  'Corner Picking',
  'Contouring',
  'Chamfer Milling',
  'Rounding',
  'Finish Dovetail Milling',
  'Center Drilling',
  'Drilling',
  'Pecking',
  'Rough Boring',
  'Finish Boring',
  'Reaming',
  'Tapping',
] as const;
export type CamCatalogOperation = (typeof CAM_CATALOG_OPERATIONS)[number];
const KNOWN_OPERATION: ReadonlySet<string> = new Set(CAM_CATALOG_OPERATIONS);
export const CAM_OPERATION_FAMILY: Record<CamCatalogOperation, CamLineKind> = {
  Facing: 'mill',
  'Rough Milling': 'mill',
  'General Mill Finishing': 'mill',
  'Corner Picking': 'mill',
  Contouring: 'mill',
  'Chamfer Milling': 'mill',
  Rounding: 'mill',
  'Finish Dovetail Milling': 'mill',
  'Rough Boring': 'mill',
  'Finish Boring': 'mill',
  Reaming: 'mill',
  'Center Drilling': 'drill',
  Drilling: 'drill',
  Pecking: 'drill',
  Tapping: 'tap',
};

export function isCamMillingLine(line: {
  camTime?: { operations: readonly { operation?: string }[] } | null;
}): boolean {
  return (line.camTime?.operations ?? []).some(
    (o) =>
      o.operation !== undefined &&
      KNOWN_OPERATION.has(o.operation) &&
      CAM_OPERATION_FAMILY[o.operation as CamCatalogOperation] === 'mill',
  );
}

function statedOf(
  result: NonNullable<StoredNcProgram['result']>,
): ({ operation: CamCatalogOperation | null; faceIds: number[] } | null)[] {
  const timed = result.operations ?? [];
  const stated = result.generated?.operations;
  if (!Array.isArray(stated) || stated.length !== timed.length)
    return timed.map(() => null);
  return stated.map((s) => ({
    operation:
      typeof s.operation === 'string' && KNOWN_OPERATION.has(s.operation)
        ? (s.operation as CamCatalogOperation)
        : null,
    faceIds: Array.isArray(s.faces)
      ? s.faces.filter((f): f is number => Number.isInteger(f) && f >= 0)
      : [],
  }));
}

export interface CamTime {
  source: 'uploaded' | 'generated';
  programs: string[];
  machineName: string | null;
  millMin: number;
  drillMin: number;
  tapMin: number;
  operations: CamOperation[];
  unreachedPct: number;
  notes: string[];
  notGenerated: string[];
  estimated: CamEstimate[];
  skipped: string[];
  approaches: CamApproach[];
}

export interface CamApproach extends SetupApproach {
  program: string;
  name: string | null;
}

const OWN_SIDE_FRAME = /^(?:top|bottom|front|back|left|right|side [+-][XY])$/;

function approachesOf(programs: readonly StoredNcProgram[]): CamApproach[] {
  const sides = programs.flatMap((p): CamApproach[] => {
    const g = p.result?.generated;
    const axis = g?.axis;
    if (!Array.isArray(axis) || axis.length !== 3 || !axis.every(Number.isFinite))
      return [];
    const principal = g?.frame
      ? OWN_SIDE_FRAME.test(g.frame)
      : axis.some((v) => Math.abs(Math.abs(v) - 1) < 1e-6);
    return [
      {
        axis: axis as [number, number, number],
        principal,
        program: p.file_name,
        name: g?.setup ?? null,
      },
    ];
  });
  return sides.length === 0 || sides.length !== programs.length ? [] : sides;
}

function inRunOrder<P extends StoredNcProgram>(programs: readonly P[]): P[] {
  const place = (p: P) => {
    const n = Number(p.result?.generated?.setupIndex);
    return Number.isFinite(n) && n > 0 ? n : Number.MAX_SAFE_INTEGER;
  };
  return [...programs].sort(
    (a, b) => place(a) - place(b) || a.file_name.localeCompare(b.file_name),
  );
}

const TAP = /\bTAP|TAPPING|\bG84\b/i;
const DRILL = /\bSPOT\b|\bCENT(?:RE|ER)\b|DRILL|\bPECK\b/i;

export function lineOfOperation(label: string): CamLineKind {
  if (TAP.test(label)) return 'tap';
  if (DRILL.test(label)) return 'drill';
  return 'mill';
}

function estimatesOf(list: readonly CamEstimate[] | null | undefined): CamEstimate[] {
  return (list ?? [])
    .filter(
      (e) =>
        (e.process === 'mill' || e.process === 'edm') &&
        Number.isFinite(e.minutes) &&
        e.minutes > 0,
    )
    .map((e) => {
      const faces = (e as { face_ids?: unknown }).face_ids;
      const faceIds = Array.isArray(faces)
        ? faces.filter((f): f is number => Number.isInteger(f))
        : [];
      const wire = wireCutOf((e as { wire?: unknown }).wire);
      const operation = (e as { operation?: unknown }).operation;
      return {
        what: String(e.what),
        minutes: e.minutes,
        process: e.process,
        basis: String(e.basis ?? ''),
        ...(faceIds.length > 0 ? { faceIds } : {}),
        ...(wire ? { wire } : {}),
        ...(typeof operation === 'string' && KNOWN_OPERATION.has(operation)
          ? { operation: operation as CamCatalogOperation }
          : {}),
      };
    });
}

function wireCutOf(raw: unknown): CamEstimate['wire'] | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { cuts?: unknown; starts?: unknown };
  const positive = (v: unknown): v is number =>
    typeof v === 'number' && Number.isFinite(v) && v > 0;
  const cuts = (Array.isArray(r.cuts) ? r.cuts : []).flatMap((c: unknown) => {
    const cut = (c ?? {}) as {
      path_mm?: unknown;
      thickness_mm?: unknown;
      count?: unknown;
    };
    return positive(cut.path_mm) && positive(cut.thickness_mm) && positive(cut.count)
      ? [{ pathMm: cut.path_mm, thicknessMm: cut.thickness_mm, count: cut.count }]
      : [];
  });
  return cuts.length > 0 ? { cuts, starts: positive(r.starts) ? r.starts : 1 } : null;
}

const splitField = (o: StoredNcOperation): { split?: CamOperationSplit } => {
  const split = splitOfStored(o);
  return split ? { split } : {};
};

const seconds = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;

export function camTimeOf(rows: readonly StoredNcProgram[]): CamTime | null {
  const mill = rows.filter(
    (r) => r.kind === 'mill' && r.result && seconds(r.result.total_s) > 0,
  );
  const uploaded = mill.filter((r) => !isGeneratedProgram(r.file_name));
  const usable = uploaded.filter((r) => r.result?.complete !== false);
  const skipped = uploaded
    .filter((r) => r.result?.complete === false)
    .map((r) => r.file_name);
  const chosen =
    usable.length > 0 ? usable : mill.filter((r) => isGeneratedProgram(r.file_name));
  if (chosen.length === 0) return null;
  const source = usable.length > 0 ? 'uploaded' : 'generated';
  const run = inRunOrder(chosen);

  const operations: CamOperation[] = [];
  let millSec = 0;
  let drillSec = 0;
  let tapSec = 0;
  for (const p of run) {
    const result = p.result;
    if (!result) continue;
    let inOps = 0;
    const stated = statedOf(result);
    for (const [at, o] of (result.operations ?? []).entries()) {
      const name = (o.label ?? '').trim() || (o.tool ? `Tool ${o.tool}` : 'Operation');
      const said = stated[at];
      const line = said?.operation
        ? CAM_OPERATION_FAMILY[said.operation]
        : lineOfOperation(name);
      const timeSec = seconds(o.total_s);
      inOps += timeSec;
      operations.push({
        name,
        program: p.file_name,
        place: at,
        line,
        timeSec,
        holes: Math.max(0, Math.round(Number(o.holes) || 0)),
        ...splitField(o),
        ...(said ? { operation: said.operation, faceIds: said.faceIds } : {}),
      });
      if (line === 'tap') tapSec += timeSec;
      else if (line === 'drill') drillSec += timeSec;
      else millSec += timeSec;
    }
    millSec += Math.max(0, seconds(result.total_s) - inOps);
  }
  const generated = chosen.map((p) => p.result?.generated).filter((g) => g != null);
  return {
    source,
    programs: run.map((p) => p.file_name),
    machineName: chosen[0]?.machine?.name ?? null,
    millMin: millSec / 60,
    drillMin: drillSec / 60,
    tapMin: tapSec / 60,
    operations,
    unreachedPct:
      source === 'generated'
        ? Math.max(0, ...generated.map((g) => Number(g.unreachedPct) || 0))
        : 0,
    notes:
      source === 'generated'
        ? [...new Set(generated.flatMap((g) => g.warnings ?? []))]
        : [],
    notGenerated:
      source === 'generated'
        ? [...new Set(generated.flatMap((g) => g.notGenerated ?? []))]
        : [],
    estimated: source === 'generated' ? estimatesOf(generated[0]?.estimated) : [],
    skipped,
    approaches: source === 'generated' ? approachesOf(run) : [],
  };
}

export function camTimeOn(
  rows: readonly StoredNcProgram[],
  machineId: string,
): CamTime | null {
  const base = camTimeOf(rows);
  if (!base) return null;
  const chosen = rows.filter(
    (r) => r.kind === 'mill' && base.programs.includes(r.file_name),
  );
  const timed = chosen.flatMap((r) => {
    const t = r.result?.byMachine?.[machineId];
    return t && t.total_s > 0 ? [{ r, t }] : [];
  });
  if (timed.length !== chosen.length) return null;
  const retimed: StoredNcProgram[] = timed.map(({ r, t }) => ({
    ...r,
    machine: { name: t.machineName },
    result: {
      ...r.result,
      total_s: t.total_s,
      complete: t.complete,
      operations: t.operations,
    },
  }));
  const on = camTimeOf(retimed);
  if (on?.programs.join('\n') !== base.programs.join('\n')) return null;
  const held = timed.some(({ t }) => t.spindleHeld);
  const setupOf = new Map<string, number>();
  const runIndex = new Map<string, number>();
  for (const { r, t } of timed) {
    if (!t.setup) continue;
    setupOf.set(r.file_name, t.setup.number);
    const program = t.setup.program;
    program?.run.forEach(([side, place], index) => {
      runIndex.set(`${program.sides[side] ?? ''}#${String(place)}`, index);
    });
  }
  const located = on.operations.map((o): CamOperation => {
    const number = setupOf.get(o.program);
    const index = runIndex.get(`${o.program}#${String(o.place)}`);
    return number !== undefined && index !== undefined
      ? { ...o, setup: { number, index } }
      : o;
  });
  return {
    ...on,
    operations: located,
    skipped: base.skipped,
    notes: [
      ...on.notes,
      ...(held
        ? [
            `spindle speeds above ${on.machineName ?? 'the machine'}'s top speed are run at it, their feeds slowed in proportion`,
          ]
        : []),
    ],
  };
}

export type LatheCamLine =
  | 'End Facing'
  | 'Rough Turning'
  | 'Finish Turning'
  | 'Drilling'
  | 'ID Turning'
  | 'Plunging'
  | 'Thread Turning'
  | 'Knurling'
  | 'Tapping'
  | 'Bulk Milling';
export const LATHE_CAM_LINES: readonly LatheCamLine[] = [
  'End Facing',
  'Rough Turning',
  'Finish Turning',
  'Drilling',
  'ID Turning',
  'Plunging',
  'Thread Turning',
  'Knurling',
  'Tapping',
  'Bulk Milling',
];
const LIVE_TOOL_LINE: Record<CamLineKind, LatheCamLine> = {
  drill: 'Drilling',
  tap: 'Tapping',
  mill: 'Bulk Milling',
};
const LIVE_TOOL_PROGRAM = /^LIVE TOOL\b/i;

export function latheLineOf(label: string, liveTool = false): LatheCamLine | null {
  if (liveTool) return LIVE_TOOL_LINE[lineOfOperation(label)];
  if (/\bGROOV/i.test(label)) return 'Plunging';
  if (/^THREAD\b/i.test(label)) return 'Thread Turning';
  if (/\bKNURL/i.test(label)) return 'Knurling';
  if (/\bBOR(?:E|ING)\b/i.test(label)) return 'ID Turning';
  if (/DRILL/i.test(label)) return 'Drilling';
  if (/\bFACE|FACING/i.test(label)) return 'End Facing';
  if (/\bFINISH\b/i.test(label) && /\bOD\b|TURN/i.test(label)) return 'Finish Turning';
  if (/\bROUGH\b/i.test(label) && /\bOD\b|TURN/i.test(label)) return 'Rough Turning';
  return null;
}

export interface LatheCamOperation {
  name: string;
  program: string;
  line: LatheCamLine | null;
  timeSec: number;
  place: number;
}

export interface LatheCamTime {
  source: 'uploaded' | 'generated';
  programs: string[];
  machineName: string | null;
  minutes: Partial<Record<LatheCamLine, number>>;
  operations: LatheCamOperation[];
  notes: string[];
  skipped: string[];
  notGenerated: string[];
  estimated: CamEstimate[];
}

export const SUPERSEDED_LATHE_PLANNERS: ReadonlySet<string> = new Set([
  'cam-turn-1',
  'cam-turn-2',
  'cam-turn-3',
  'cam-turn-4',
]);
const supersededLathe = (r: StoredNcProgram): boolean =>
  isGeneratedProgram(r.file_name) &&
  SUPERSEDED_LATHE_PLANNERS.has(String(r.result?.generated?.version ?? ''));

export function latheCamTimeOf(rows: readonly StoredNcProgram[]): LatheCamTime | null {
  const lathe = rows.filter(
    (r) => r.kind === 'lathe' && r.result && seconds(r.result.total_s) > 0,
  );
  const uploaded = lathe.filter((r) => !isGeneratedProgram(r.file_name));
  const usable = uploaded.filter((r) => r.result?.complete !== false);
  const skipped = uploaded
    .filter((r) => r.result?.complete === false)
    .map((r) => r.file_name);
  const chosen =
    usable.length > 0
      ? usable
      : lathe.filter((r) => isGeneratedProgram(r.file_name) && !supersededLathe(r));
  if (chosen.length === 0) return null;
  const minutes: Partial<Record<LatheCamLine, number>> = {};
  const add = (line: LatheCamLine, sec: number) => {
    minutes[line] = (minutes[line] ?? 0) + sec / 60;
  };
  const operations: LatheCamOperation[] = [];
  const notes: string[] = [];
  for (const p of [...chosen].sort((a, b) => a.file_name.localeCompare(b.file_name))) {
    const result = p.result;
    if (!result) continue;
    let inOps = 0;
    let first: LatheCamLine | null = null;
    const liveTool = LIVE_TOOL_PROGRAM.test(result.generated?.setup ?? '');
    for (const [place, o] of (result.operations ?? []).entries()) {
      const name = (o.label ?? '').trim() || (o.tool ? `Tool ${o.tool}` : 'Operation');
      const line = latheLineOf(name, liveTool);
      const timeSec = seconds(o.total_s);
      inOps += timeSec;
      operations.push({ name, program: p.file_name, place, line, timeSec });
      if (line) {
        add(line, timeSec);
        first ??= line;
      } else if (timeSec > 0)
        notes.push(
          `${p.file_name}: "${name}" is no lathe line the cost has (its ${Math.round(timeSec)} s are not in the time)`,
        );
    }
    const outside = Math.max(0, seconds(result.total_s) - inOps);
    if (outside > 0 && first) add(first, outside);
  }
  const generated = chosen.map((p) => p.result?.generated).filter((g) => g != null);
  return {
    source: usable.length > 0 ? 'uploaded' : 'generated',
    programs: chosen.map((p) => p.file_name).sort(),
    machineName: chosen[0]?.machine?.name ?? null,
    minutes,
    operations,
    notes: [
      ...notes,
      ...(usable.length > 0
        ? []
        : [...new Set(generated.flatMap((g) => g.warnings ?? []))]),
    ],
    skipped,
    notGenerated: usable.length > 0 ? [] : [...(generated[0]?.notGenerated ?? [])],
    estimated: usable.length > 0 ? [] : estimatesOf(generated[0]?.estimated),
  };
}

export function latheCamTimeOn(
  rows: readonly StoredNcProgram[],
  machineId: string,
): LatheCamTime | null {
  const base = latheCamTimeOf(rows);
  if (!base) return null;
  const chosen = rows.filter(
    (r) => r.kind === 'lathe' && base.programs.includes(r.file_name),
  );
  const timed = chosen.flatMap((r) => {
    const t = r.result?.byMachine?.[machineId];
    return t && t.total_s > 0 ? [{ r, t }] : [];
  });
  if (timed.length !== chosen.length) return null;
  const on = latheCamTimeOf(
    timed.map(({ r, t }) => ({
      ...r,
      machine: { name: t.machineName },
      result: {
        ...r.result,
        total_s: t.total_s,
        complete: t.complete,
        operations: t.operations,
      },
    })),
  );
  if (on?.programs.join('\n') !== base.programs.join('\n')) return null;
  const held = timed.some(({ t }) => t.spindleHeld);
  return {
    ...on,
    skipped: base.skipped,
    notes: [
      ...on.notes,
      ...(held
        ? [
            `spindle speeds above ${on.machineName ?? 'the lathe'}'s top speed are run at it, their feeds slowed in proportion`,
          ]
        : []),
    ],
  };
}

export function latheAndMillCam(
  rows: readonly StoredNcProgram[],
  latheId: string | null,
  millId: string | null,
): { lathe: LatheCamTime; mill: CamTime } | null {
  if (latheCamTimeOf(rows)?.source !== 'generated') return null;
  const live = (r: StoredNcProgram) =>
    r.kind === 'lathe' &&
    isGeneratedProgram(r.file_name) &&
    !supersededLathe(r) &&
    LIVE_TOOL_PROGRAM.test(r.result?.generated?.setup ?? '');
  const turning = rows.filter((r) => !live(r));
  const milling = rows.filter(live).map((r): StoredNcProgram => ({ ...r, kind: 'mill' }));
  const latheOwn = latheCamTimeOf(turning);
  const millOwn = camTimeOf(milling);
  if (!latheOwn || !millOwn) return null;
  const lathe = (latheId ? latheCamTimeOn(turning, latheId) : null) ?? {
    ...latheOwn,
    notes: [
      ...latheOwn.notes,
      `the lathe programs are not timed on this lathe: their time on ${latheOwn.machineName ?? 'their own lathe'} is used`,
    ],
  };
  const mill = (millId ? camTimeOn(milling, millId) : null) ?? {
    ...millOwn,
    notes: [
      `the programs of the work off the turning axis are not timed on this mill: their time on ${millOwn.machineName ?? 'their own machine'} is used`,
    ],
  };
  return {
    lathe: { ...lathe, estimated: [] },
    mill: {
      ...mill,
      notGenerated: [],
      notes: mill.notes.filter((n) => !lathe.notes.includes(n)),
    },
  };
}
