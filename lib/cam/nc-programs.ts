export interface NcOperation {
  index: number;
  tool: string | null;
  label: string;
  firstLine: number;
  lastLine: number;
  totalS: number;
  cuttingS: number;
  rapidS: number;
  toolChangeS: number;
  dwellS: number;
  cuttingMm: number;
  holes?: number;
  setup?: string;
  indexS?: number;
  side?: string;
  retractS?: number;
  threadS?: number;
  feedMmMin?: number | null;
  rpm?: number | null;
  depthMm?: number | null;
  levels?: number | null;
}

export interface NcWarning {
  code: string;
  count: number;
  firstLine: number | null;
  text: string;
}

export interface NcTime {
  version: string;
  complete: boolean;
  units: string;
  totalS: number;
  cuttingS: number;
  rapidS: number;
  toolChangeS: number;
  dwellS: number;
  spindleS: number;
  indexS?: number;
  retractS?: number;
  threadS?: number;
  nominalS: number;
  cuttingMm: number;
  rapidMm: number;
  counts: {
    blocks: number;
    moves: number;
    arcs: number;
    toolChanges: number;
    holes: number;
    tableTurns?: number;
  };
  operations: NcOperation[];
  assumptions: string[];
  warnings: NcWarning[];
  generated?: NcGenerated;
}

export const SUPERSEDED_PLANNERS: ReadonlySet<string> = new Set(['cam-turn-1']);
export const isCurrentGenerated = (p: {
  result: { generated?: { version?: string } | null };
}): boolean =>
  !!p.result.generated && !SUPERSEDED_PLANNERS.has(p.result.generated.version ?? '');

export interface NcGenerated {
  version: string;
  setup: string;
  frame: string;
  setupIndex: number;
  setups: number;
  materialGroup: string;
  cuttingSources?: {
    value: string;
    figure: string;
    basis: string;
    source: string;
    check?: boolean;
  }[];
  tools: {
    number: number;
    kind: string;
    diameterMm: number | null;
    teeth: number | null;
    label: string;
    rpm: number;
    rpmTo?: number;
    rpmWanted?: number;
    feedMmMin: number;
    vc?: number;
    fz?: number;
    ap?: number;
    ae?: number;
    pitch?: number;
  }[];
  stockMm: number[];
  unreachedPct: number;
  holes: { drilled: number; found: number };
  assumptions: string[];
  warnings: string[];
  wire?: {
    operations: {
      slot: string;
      label: string;
      closed: boolean;
      pathMm: number;
      thicknessMm: number;
      passes: { name: string; feedMmMin: number }[];
    }[];
    notGenerated: { slot: string; label: string; reason: string }[];
  };
  source?: 'drawing';
  sides?: number;
}

export const GENERATED_PREFIX = 'model-setup-';
export const DRAWING_PREFIX = 'drawing-setup-';
export const isGeneratedProgram = (fileName: string): boolean =>
  fileName.startsWith(GENERATED_PREFIX) || fileName.startsWith(DRAWING_PREFIX);

export function programOnRoute(
  setup: string,
  routeMachines?: readonly { label: string }[] | null,
): { title: string; madeOn: string | null } {
  const live = /^LIVE TOOL (\d+)(.*)$/i.exec(setup);
  const second = routeMachines?.length === 2 ? routeMachines[1] : undefined;
  if (!live || !second) return { title: setup, madeOn: null };
  return {
    title: `${second.label.toUpperCase()} SETUP ${live[1] ?? ''}${live[2] ?? ''}`,
    madeOn: second.label,
  };
}

export function generatedTotal(
  programs: readonly NcProgram[],
): { setups: number; totalS: number; unreachedPct: number; fromDrawing: boolean } | null {
  const generated = programs.filter((p) => p.result.generated);
  if (generated.length === 0) return null;
  return {
    setups: generated.length,
    totalS: generated.reduce((sum, p) => sum + p.result.totalS, 0),
    unreachedPct: generated[0]?.result.generated?.unreachedPct ?? 0,
    fromDrawing: generated[0]?.result.generated?.source === 'drawing',
  };
}

export const isSetup = (p: NcProgram): p is NcSetup =>
  typeof (p as Partial<NcSetup>).number === 'number' &&
  Array.isArray((p as Partial<NcSetup>).sides);

export function setupsFollow(
  kept: readonly Pick<NcProgram, 'id'>[] | null | undefined,
  routeMachines: readonly { label: string }[] | null | undefined,
  plan: CamSetupPlan | null | undefined,
): string {
  return `${(kept ?? []).map((p) => p.id.slice(0, 8)).join('')}|${(routeMachines ?? []).map((m) => m.label).join('+')}|${(plan?.setups ?? []).map((x) => x.sides.toString()).join(',')}`;
}

export const hasModelMillPlan = (
  kept: readonly NcProgram[] | null | undefined,
): boolean =>
  !!kept &&
  kept.some(
    (p) =>
      p.kind === 'mill' &&
      !!p.result.generated &&
      p.result.generated.source !== 'drawing',
  );

export interface SetupEntry {
  program: NcProgram;
  title: string;
  ops: ReadonlyMap<number, number>;
}

export function allSetups(
  programs: readonly NcProgram[],
  routeMachines?: readonly { label: string }[] | null,
): { result: NcTime; setups: SetupEntry[] } | null {
  const generated = programs
    .filter((p) => p.result.generated)
    .sort(
      (a, b) =>
        (a.result.generated?.setupIndex ?? 0) - (b.result.generated?.setupIndex ?? 0),
    );
  const first = generated[0]?.result;
  if (!first?.generated) return null;
  const setups: SetupEntry[] = [];
  const operations: NcOperation[] = [];
  const tools = new Map<number, NcGenerated['tools'][number]>();
  for (const p of generated) {
    const title = isSetup(p)
      ? setupTitle(p.number, p.of)
      : programOnRoute(p.result.generated?.setup ?? p.fileName, routeMachines).title;
    const ops = new Map<number, number>();
    for (const o of p.result.operations) {
      ops.set(o.index, operations.length);
      operations.push({ ...o, index: operations.length, setup: title });
    }
    for (const t of p.result.generated?.tools ?? [])
      if (!tools.has(t.number)) tools.set(t.number, t);
    setups.push({ program: p, title, ops });
  }
  const sum = (
    key:
      | 'totalS'
      | 'cuttingS'
      | 'rapidS'
      | 'retractS'
      | 'toolChangeS'
      | 'dwellS'
      | 'spindleS'
      | 'indexS'
      | 'nominalS'
      | 'cuttingMm'
      | 'rapidMm',
  ) => generated.reduce((n, p) => n + (p.result[key] ?? 0), 0);
  const count = (key: keyof NcTime['counts']) =>
    generated.reduce((n, p) => n + (p.result.counts[key] ?? 0), 0);
  const turns = generated.some((p) => p.result.indexS !== undefined);
  const travel = generated.some((p) => p.result.retractS !== undefined);
  const unique = (lists: readonly (readonly string[])[]) => [...new Set(lists.flat())];
  return {
    setups,
    result: {
      version: first.version,
      complete: generated.every((p) => p.result.complete),
      units: first.units,
      totalS: sum('totalS'),
      cuttingS: sum('cuttingS'),
      rapidS: sum('rapidS'),
      toolChangeS: sum('toolChangeS'),
      dwellS: sum('dwellS'),
      spindleS: sum('spindleS'),
      ...(turns ? { indexS: sum('indexS') } : {}),
      ...(travel ? { retractS: sum('retractS') } : {}),
      nominalS: sum('nominalS'),
      cuttingMm: sum('cuttingMm'),
      rapidMm: sum('rapidMm'),
      counts: {
        blocks: count('blocks'),
        moves: count('moves'),
        arcs: count('arcs'),
        toolChanges: count('toolChanges'),
        holes: count('holes'),
        ...(turns ? { tableTurns: count('tableTurns') } : {}),
      },
      operations,
      assumptions: unique(generated.map((p) => p.result.assumptions)),
      warnings: generated.flatMap((p) => p.result.warnings),
      generated: {
        ...first.generated,
        setup: 'ALL SETUPS',
        setupIndex: 1,
        setups: generated.length,
        tools: [...tools.values()].sort((a, b) => a.number - b.number),
        assumptions: unique(generated.map((p) => p.result.generated?.assumptions ?? [])),
        warnings: unique(generated.map((p) => p.result.generated?.warnings ?? [])),
      },
    },
  };
}

export interface CamSetupPlan {
  from: 'cam' | 'features';
  setups: { sides: number; programs: string[]; oblique: boolean }[];
  basis: string;
  assumed: string | null;
  maxTiltDeg: number | null;
}

export function camPlanOf(
  machines: readonly { plan?: CamSetupPlan | null }[] | null | undefined,
): CamSetupPlan | null {
  return (
    (machines ?? [])
      .map((m) => m.plan)
      .find((plan): plan is CamSetupPlan => plan?.from === 'cam') ?? null
  );
}

export function workPlaneName(title: string): string {
  return title.replace(/^(?:.*\b)?SETUP \d+\s*-\s*/i, '').trim() || title;
}

export interface NcSetup extends NcProgram {
  number: number;
  of: number;
  sides: { programId: string; fileName: string; name: string }[];
}

export interface SetupGroup {
  id: string;
  index: number;
  oblique: boolean;
  sides: number;
  job: { result: NcTime; setups: SetupEntry[] };
}

export function setupJobs(
  setups: readonly NcSetup[],
  plan?: CamSetupPlan | null,
): SetupGroup[] {
  const same = plan?.setups.length === setups.length ? plan : null;
  return [...setups]
    .sort((a, b) => a.number - b.number)
    .map((setup) => ({
      id: setup.id,
      index: setup.number,
      oblique: same?.setups[setup.number - 1]?.oblique ?? false,
      sides: setup.sides.length,
      job: {
        result: setup.result,
        setups: [
          {
            program: setup,
            title: setupTitle(setup.number, setup.of),
            ops: new Map(setup.result.operations.map((o) => [o.index, o.index])),
          },
        ],
      },
    }));
}

export const setupTitle = (number: number, of: number): string =>
  `Setup ${number.toString()} of ${of.toString()}`;

export function joinToolpaths(
  parts: readonly { toolpath: Toolpath; ops: ReadonlyMap<number, number> }[],
  operations: readonly Pick<NcOperation, 'index' | 'tool' | 'label' | 'setup'>[],
): Toolpath | null {
  const first = parts[0]?.toolpath;
  if (!first || parts.some((p) => p.toolpath.frame !== 'model' || p.toolpath.revolve))
    return null;
  const runs: ToolpathRun[] = [];
  let offset = 0;
  let min: [number, number, number] | null = null,
    max: [number, number, number] | null = null;
  for (const { toolpath: tp, ops } of parts) {
    for (const r of tp.runs) {
      runs.push({
        ...r,
        op: ops.get(r.op) ?? r.op,
        tStart: r.tStart + offset,
        tEnd: r.tEnd + offset,
        times: r.times.map((t) => t + offset),
        toolAxis: r.toolAxis ?? tp.toolAxis ?? [0, 0, 1],
      });
    }
    offset += tp.totalS;
    if (tp.bounds) {
      min = min
        ? [
            Math.min(min[0], tp.bounds.min[0]),
            Math.min(min[1], tp.bounds.min[1]),
            Math.min(min[2], tp.bounds.min[2]),
          ]
        : [...tp.bounds.min];
      max = max
        ? [
            Math.max(max[0], tp.bounds.max[0]),
            Math.max(max[1], tp.bounds.max[1]),
            Math.max(max[2], tp.bounds.max[2]),
          ]
        : [...tp.bounds.max];
    }
  }
  return {
    version: first.version,
    frame: 'model',
    totalS: offset,
    operations: operations.map((o) => ({
      index: o.index,
      tool: o.tool,
      label: o.label,
      ...(o.setup ? { setup: o.setup } : {}),
    })),
    runs,
    points: parts.reduce((n, p) => n + p.toolpath.points, 0),
    thinned: parts.some((p) => p.toolpath.thinned),
    bounds: min && max ? { min, max } : null,
    revolve: null,
    toolAxis: first.toolAxis ?? [0, 0, 1],
  };
}

export function partSetupSeconds(
  lines:
    | readonly { process: string; cycleTimeMin: number | null | undefined }[]
    | null
    | undefined,
): number | null {
  const setup = (lines ?? []).filter(
    (l) =>
      l.process === 'Part Setup' &&
      Number.isFinite(l.cycleTimeMin) &&
      (l.cycleTimeMin ?? 0) > 0,
  );
  return setup.length > 0
    ? setup.reduce((s, l) => s + (l.cycleTimeMin ?? 0) * 60, 0)
    : null;
}

export type NcMachineValueBasis =
  'machine_data' | 'manufacturer' | 'assumption' | 'calculated';

export interface NcMachineValue {
  value: number | null;
  source: string;
  assumed: boolean;
  basis?: NcMachineValueBasis;
}

export interface NcProgram {
  id: string;
  fileName: string;
  kind: 'mill' | 'lathe' | 'wire';
  machine: {
    name: string;
    machineClass: string;
    location: string | null;
    sources: Record<string, NcMachineValue>;
  };
  result: NcTime;
  totalSeconds: number;
  createdAt: string;
}

export interface ToolpathRun {
  kind: 'rapid' | 'cut' | 'thread';
  op: number;
  tStart: number;
  tEnd: number;
  points: number[];
  times: number[];
  toolAxis?: [number, number, number];
}

export interface Toolpath {
  version: string;
  frame: 'xyz' | 'lathe_xz_radius' | 'model';
  totalS: number;
  operations: { index: number; tool: string | null; label: string; setup?: string }[];
  runs: ToolpathRun[];
  points: number;
  thinned: boolean;
  bounds: { min: [number, number, number]; max: [number, number, number] } | null;
  revolve?: { origin: [number, number, number]; axis: [number, number, number] } | null;
  toolAxis?: [number, number, number];
}

export function formatSeconds(s: number): string {
  if (!Number.isFinite(s) || s < 0) return 'Not set';
  if (s < 60) return `${(Math.round(s * 10) / 10).toString()} s`;
  const whole = Math.round(s);
  if (whole >= 3600) {
    const minutes = Math.round(whole / 60);
    return `${Math.floor(minutes / 60).toString()} h ${String(minutes % 60).padStart(2, '0')} min`;
  }
  return `${Math.floor(whole / 60).toString()} min ${String(whole % 60).padStart(2, '0')} s`;
}

export function machineOverCam(t: Pick<NcTime, 'totalS' | 'nominalS'>): number | null {
  return t.nominalS > 0 ? Math.round(((t.totalS - t.nominalS) / t.nominalS) * 100) : null;
}

const MACHINE_VALUE_NAMES: Readonly<
  Record<string, readonly [name: string, unit: string]>
> = {
  rapidMmMin: ['Rapid rate', 'mm/min'],
  maxFeedMmMin: ['Top feed', 'mm/min'],
  accelMmS2: ['Acceleration', 'mm/s²'],
  jerkMmS3: ['Jerk limit', 'mm/s³'],
  junctionDeviationMm: ['Cornering tolerance', 'mm'],
  toolChangeS: ['Tool change', 's'],
  indexS: ['Table turn', 's'],
  changeTravelMm: ['Way to tool change', 'mm'],
  spindleStartS: ['Spindle run-up', 's'],
  blockRatePerS: ['Block rate', '/s'],
};
const BASIS_NAMES: Readonly<Record<NcMachineValueBasis, string>> = {
  machine_data: 'Machine data',
  manufacturer: "Maker's figure",
  assumption: 'Assumption',
  calculated: 'Calculated',
};

export interface MachineValueRow {
  key: string;
  name: string;
  value: string;
  basis: string;
  source: string;
  assumed: boolean;
}

const CUTTING_BASIS_NAMES: Readonly<Record<string, string>> = {
  manufacturer: "Maker's figure",
  machine_data: 'Machine data',
  assumption: 'Assumption',
  calculated: 'Calculated',
};

export function cuttingBasisName(basis: string): string {
  return CUTTING_BASIS_NAMES[basis] ?? basis;
}

export function machineValueRows(p: Pick<NcProgram, 'machine'>): MachineValueRow[] {
  return Object.entries(p.machine.sources).map(([key, v]) => {
    const [name, unit] = MACHINE_VALUE_NAMES[key] ?? [key, ''];
    return {
      key,
      name,
      source: v.source,
      assumed: v.assumed,
      value:
        v.value == null
          ? 'none'
          : `${v.value.toLocaleString('en-US', { maximumFractionDigits: 2 })}${unit ? ` ${unit}` : ''}`,
      basis: BASIS_NAMES[v.basis ?? (v.assumed ? 'assumption' : 'machine_data')],
    };
  });
}

export function assumedValues(p: Pick<NcProgram, 'machine'>): string[] {
  return Object.entries(p.machine.sources)
    .filter(([, v]) => v.assumed)
    .map(([k]) => k);
}

export const OPERATION_COLOURS = [
  '#2563eb',
  '#16a34a',
  '#d97706',
  '#9333ea',
  '#dc2626',
  '#0891b2',
  '#65a30d',
  '#db2777',
] as const;
export const operationColour = (op: number): string =>
  OPERATION_COLOURS[
    ((op % OPERATION_COLOURS.length) + OPERATION_COLOURS.length) %
      OPERATION_COLOURS.length
  ] ?? '#2563eb';

export function toolAt(
  tp: Pick<Toolpath, 'runs'>,
  t: number,
): { position: [number, number, number]; run: number } | null {
  const runs = tp.runs;
  if (runs.length === 0) return null;
  const pointOf = (r: ToolpathRun, i: number): [number, number, number] => [
    r.points[3 * i] ?? 0,
    r.points[3 * i + 1] ?? 0,
    r.points[3 * i + 2] ?? 0,
  ];
  let lo = 0,
    hi = runs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((runs[mid]?.tStart ?? 0) <= t) lo = mid;
    else hi = mid - 1;
  }
  const r = runs[lo];
  if (!r) return null;
  if (t <= r.tStart || r.times.length === 0) return { position: pointOf(r, 0), run: lo };
  const times = r.times;
  if (t >= (times[times.length - 1] ?? r.tEnd))
    return { position: pointOf(r, times.length), run: lo };
  let a = 0,
    b = times.length - 1;
  while (a < b) {
    const m = (a + b) >> 1;
    if ((times[m] ?? 0) < t) a = m + 1;
    else b = m;
  }
  const t1 = times[a] ?? t;
  const t0 = a === 0 ? r.tStart : (times[a - 1] ?? r.tStart);
  const f = t1 > t0 ? (t - t0) / (t1 - t0) : 1;
  const p0 = pointOf(r, a),
    p1 = pointOf(r, a + 1);
  return {
    position: [
      p0[0] + (p1[0] - p0[0]) * f,
      p0[1] + (p1[1] - p0[1]) * f,
      p0[2] + (p1[2] - p0[2]) * f,
    ],
    run: lo,
  };
}

export function toViewer(
  p: readonly [number, number, number],
  modelCentre: readonly [number, number, number],
  shift: readonly [number, number, number],
): [number, number, number] {
  return [
    p[0] - modelCentre[0] + shift[0],
    p[1] - modelCentre[1] + shift[1],
    p[2] - modelCentre[2] + shift[2],
  ];
}

export interface ToolpathOverlay {
  toolpath: Toolpath;
  clock: { t: number };
  shift: [number, number, number];
  focus?: number | null;
}

export function operationStart(tp: Pick<Toolpath, 'runs'>, op: number): number | null {
  const run = tp.runs.find((r) => r.op === op);
  return run ? run.tStart : null;
}

export function operationName(o: Pick<NcOperation, 'index' | 'label' | 'holes'>): string {
  const name = o.label || `Operation ${(o.index + 1).toString()}`;
  return o.holes != null && o.holes > 0
    ? `${name} · ${o.holes.toString()} hole${o.holes === 1 ? '' : 's'}`
    : name;
}

export function sweptRings(
  tp: Pick<Toolpath, 'runs' | 'revolve'>,
  maxRings = 1200,
  segments = 48,
): { positions: number[]; ends: number[] } {
  const positions: number[] = [];
  const ends: number[] = [];
  const rev = tp.revolve;
  if (!rev) return { positions, ends };
  const [ox, oy, oz] = rev.origin;
  const len = Math.hypot(rev.axis[0], rev.axis[1], rev.axis[2]) || 1;
  const [ax, ay, az] = [rev.axis[0] / len, rev.axis[1] / len, rev.axis[2] / len];
  const cuts = tp.runs.filter((r) => r.kind === 'cut');
  const total = cuts.reduce((n, r) => n + r.points.length / 3, 0);
  const stride = Math.max(1, Math.ceil(total / maxRings));
  let k = 0;
  for (const run of cuts) {
    const n = run.points.length / 3;
    for (let i = 0; i < n; i++, k++) {
      if (k % stride !== 0) continue;
      const px = run.points[3 * i] ?? 0,
        py = run.points[3 * i + 1] ?? 0,
        pz = run.points[3 * i + 2] ?? 0;
      const along = (px - ox) * ax + (py - oy) * ay + (pz - oz) * az;
      const cx = ox + ax * along,
        cy = oy + ay * along,
        cz = oz + az * along;
      const ux = px - cx,
        uy = py - cy,
        uz = pz - cz;
      const r = Math.hypot(ux, uy, uz);
      if (r < 0.05) continue;
      const wx = ay * uz - az * uy,
        wy = az * ux - ax * uz,
        wz = ax * uy - ay * ux;
      const time = i === 0 ? run.tStart : (run.times[i - 1] ?? run.tEnd);
      for (let s = 0; s < segments; s++) {
        const a0 = (2 * Math.PI * s) / segments,
          a1 = (2 * Math.PI * (s + 1)) / segments;
        positions.push(
          cx + ux * Math.cos(a0) + wx * Math.sin(a0),
          cy + uy * Math.cos(a0) + wy * Math.sin(a0),
          cz + uz * Math.cos(a0) + wz * Math.sin(a0),
          cx + ux * Math.cos(a1) + wx * Math.sin(a1),
          cy + uy * Math.cos(a1) + wy * Math.sin(a1),
          cz + uz * Math.cos(a1) + wz * Math.sin(a1),
        );
        ends.push(time);
      }
    }
  }
  return { positions, ends };
}

export interface ToolShape {
  cutter: 'face' | 'end' | 'drill' | 'turn' | 'bore' | 'wire';
  diameterMm: number;
}

export function toolShape(label: string, lathe: boolean): ToolShape {
  const text = label.toUpperCase();
  const size =
    /(?:\bD|Ø|DIA\.?\s*|\bM)\s*(\d+(?:\.\d+)?)/.exec(text) ??
    /(\d+(?:\.\d+)?)\s*MM/.exec(text);
  const d = size ? Number(size[1]) : 10;
  const diameterMm = Number.isFinite(d) && d > 0 && d < 400 ? d : 10;
  if (/^WIRE\b/.test(text))
    return {
      cutter: 'wire',
      diameterMm: /^WIRE\s+D\s*\d/.test(text) ? diameterMm : 0.25,
    };
  if (/DRILL|TAP|REAM/.test(text)) return { cutter: 'drill', diameterMm };
  if (lathe) return { cutter: /BORE|\bID\b/.test(text) ? 'bore' : 'turn', diameterMm };
  if (text.includes('FACE') && !text.includes('END'))
    return { cutter: 'face', diameterMm };
  return { cutter: 'end', diameterMm };
}

export interface PointReadout {
  position: [number, number, number];
  kind: 'rapid' | 'cut' | 'thread';
  operation: { index: number; tool: string | null; label: string; setup?: string } | null;
  speedMmMin: number;
}

export function pointReadout(
  tp: Pick<Toolpath, 'runs' | 'operations'>,
  t: number,
): PointReadout | null {
  const at = toolAt(tp, t);
  if (!at) return null;
  const run = tp.runs[at.run];
  if (!run) return null;
  const dt = 0.05;
  const ahead = toolAt(tp, t + dt);
  const stuck = ahead?.position.every((v, i) => v === at.position[i]) ?? false;
  const behind = stuck ? toolAt(tp, Math.max(0, t - dt)) : null;
  const other = behind ?? ahead;
  const span = behind ? Math.min(dt, t) : dt;
  const dist = other
    ? Math.hypot(
        other.position[0] - at.position[0],
        other.position[1] - at.position[1],
        other.position[2] - at.position[2],
      )
    : 0;
  return {
    position: at.position,
    kind: run.kind,
    operation: tp.operations.find((o) => o.index === run.op) ?? null,
    speedMmMin: span > 0 ? Math.round((dist / span) * 60) : 0,
  };
}

export interface ToolSheetRow {
  tool: string;
  label: string | null;
  kind: string | null;
  diameterMm: number | null;
  teeth: number | null;
  rpm: number | null;
  rpmTo: number | null;
  rpmWanted: number | null;
  feedMmMin: number | null;
  vc: number | null;
  fz: number | null;
  ap: number | null;
  ae: number | null;
  operations: number;
  cuttingMm: number;
  cuttingS: number;
  totalS: number;
}

export function toolSheet(
  result: Pick<NcTime, 'operations' | 'generated'>,
): ToolSheetRow[] {
  const rows = new Map<string, ToolSheetRow>();
  for (const o of result.operations) {
    const key = o.tool ?? 'Not set';
    const row = rows.get(key) ?? {
      tool: key,
      label: null,
      kind: null,
      diameterMm: null,
      teeth: null,
      rpm: null,
      rpmTo: null,
      rpmWanted: null,
      feedMmMin: null,
      vc: null,
      fz: null,
      ap: null,
      ae: null,
      operations: 0,
      cuttingMm: 0,
      cuttingS: 0,
      totalS: 0,
    };
    row.operations += 1;
    row.cuttingMm += o.cuttingMm;
    row.cuttingS += o.cuttingS;
    row.totalS += o.totalS;
    rows.set(key, row);
  }
  for (const t of result.generated?.tools ?? []) {
    const row = rows.get(String(t.number));
    if (row) {
      Object.assign(row, {
        label: t.label,
        kind: t.kind,
        diameterMm: t.diameterMm,
        teeth: t.teeth,
        rpm: t.rpm,
        feedMmMin: t.feedMmMin,
      });
      row.rpmTo = t.rpmTo != null && t.rpmTo !== t.rpm ? t.rpmTo : null;
      row.rpmWanted = t.rpmWanted != null && t.rpmWanted > 0 ? t.rpmWanted : null;
      const positive = (v: number | undefined): number | null =>
        v != null && v > 0 ? v : null;
      Object.assign(row, {
        vc: t.vc ?? null,
        fz: t.fz ?? null,
        ap: positive(t.ap),
        ae: positive(t.ae),
      });
    }
  }
  return [...rows.values()].sort(
    (a, b) => Number(a.tool) - Number(b.tool) || a.tool.localeCompare(b.tool),
  );
}

const HOLE_TOOLS: ReadonlySet<string> = new Set(['spot', 'drill', 'tap', 'ream', 'bore']);
const EDGE_OPERATION = /^(CHAMFER|ROUND) /i;

const cutMm = (v: number): string => (v < 1 ? v.toFixed(2) : v.toFixed(1));

export interface CutText {
  text: string;
  title: string;
}

export function operationDepth(
  o: Pick<NcOperation, 'depthMm' | 'levels' | 'holes'>,
  tool: Pick<ToolSheetRow, 'kind' | 'ap'> | undefined,
): CutText {
  if (tool?.kind ? HOLE_TOOLS.has(tool.kind) : (o.holes ?? 0) > 0)
    return { text: 'n/a', title: 'A hole: the tool cuts its full diameter' };
  if (o.depthMm != null)
    return {
      text: cutMm(o.depthMm),
      title: `Measured from the program: the usual step down between levels over the same place${tool?.ap != null ? `. The tool is planned at up to ${cutMm(tool.ap)} mm` : ''}`,
    };
  if (tool?.kind === 'face' && tool.ap != null)
    return { text: cutMm(tool.ap), title: 'The planned facing depth' };
  if (tool?.ap != null)
    return {
      text: `≤ ${cutMm(tool.ap)}`,
      title: "The tool's planned limit: the program shows no step down to measure",
    };
  if (tool?.kind === 'ball')
    return { text: '3D', title: 'Follows a 3D surface: no level depth' };
  if (o.levels === 1)
    return { text: '1 pass', title: 'One level: no step down to measure' };
  return { text: 'Not set', title: 'The program shows no step down to measure' };
}

export function operationStepover(
  o: Pick<NcOperation, 'label'>,
  tool: Pick<ToolSheetRow, 'kind' | 'ae'> | undefined,
): CutText {
  if (tool?.kind && HOLE_TOOLS.has(tool.kind))
    return { text: 'n/a', title: 'A hole: the tool cuts its full diameter' };
  if (tool?.ae != null && (tool.kind === 'end' || tool.kind === 'face'))
    return { text: cutMm(tool.ae), title: 'The planned stepover' };
  if (tool?.ae != null && tool.kind === 'finish' && !EDGE_OPERATION.test(o.label))
    return { text: cutMm(tool.ae), title: 'The stock left on the walls for this pass' };
  return { text: 'Not set', title: 'No planned stepover is stated for this operation' };
}

export function spindleHeldFrom(
  row: Pick<ToolSheetRow, 'rpm' | 'rpmTo' | 'rpmWanted'>,
): number | null {
  if (row.rpm == null || row.rpmWanted == null || row.rpmTo != null) return null;
  return row.rpmWanted > row.rpm * 1.005 ? row.rpmWanted : null;
}

export function toolSpeedText(row: Pick<ToolSheetRow, 'rpm' | 'rpmTo' | 'feedMmMin'>): {
  rpm: string;
  feed: string;
} {
  const n = (v: number) => Math.round(v).toLocaleString();
  if (row.rpm == null)
    return { rpm: 'Not set', feed: row.feedMmMin != null ? n(row.feedMmMin) : 'Not set' };
  if (row.rpmTo == null)
    return {
      rpm: n(row.rpm),
      feed: row.feedMmMin != null ? n(row.feedMmMin) : 'Not set',
    };
  return {
    rpm: `${n(row.rpm)}–${n(row.rpmTo)}`,
    feed:
      row.feedMmMin != null && row.rpm > 0
        ? `${n(row.feedMmMin)}–${n((row.feedMmMin * row.rpmTo) / row.rpm)}`
        : 'Not set',
  };
}
