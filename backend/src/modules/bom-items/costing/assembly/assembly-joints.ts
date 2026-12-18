export const ASSEMBLY_JOINTS_KEY = 'assemblyJoints';

export const JOINT_PROCESSES = [
  'Mechanical Assembly',
  'Threaded Insert',
  'Lock Bolt',
  'Rivet',
  'MIG Welding',
  'TIG Welding',
  'Spot Welding',
  'Electron Beam Welding',
  'Laser Welding',
  'Ultrasonic Welding',
  'Adhesive Bonding',
  'Fay Sealing',
  'Fillet Sealing',
  'Cap Sealing',
] as const;
export type JointProcess = (typeof JOINT_PROCESSES)[number];

export const USER_DEFINED_OPERATION = 'User-Defined Operation';
export const MECHANICAL_OPERATIONS = [
  'Screw Tighten - Manual',
  'Screw Tighten - Power',
  'Snap Fit',
  'Press Fit',
  'Rivet',
  'Nut Insert',
  'Tab Bend',
  USER_DEFINED_OPERATION,
] as const;
export const ULTRASONIC_TYPES = ['weld', 'stake', 'insertion'] as const;
export const WELD_MATERIALS = ['Steel', 'Aluminum', 'Stainless Steel'] as const;
export const WELD_GASES = ['Argon', 'Argon CO2 Mix', 'Hydrogen'] as const;
export const WELD_POSITIONS = ['Flat', 'Horizontal', 'Overhead'] as const;

export interface AssemblyJoint {
  id: string;
  process: JointProcess;
  operation: string | null;
  count: number;
  lengthMm: number | null;
  throatMm: number | null;
  depthMm: number | null;
  areaMm2: number | null;
  weldMaterial: string | null;
  gas: string | null;
  position: string | null;
  wireDiameterMm: number | null;
  timeS: number | null;
  prep: boolean;
  cleanUp: boolean;
  componentId: string | null;
  featureIds: string[];
  label: string;
  source: 'derived' | 'engineer';
  enabled: boolean;
}

export interface AssemblyComponent {
  id: string;
  name: string;
  quantity: number;
  massKg: number | null;
  massSource: 'weight' | 'volume' | null;
  massAtMostKg: number | null;
  volumeMm3: number | null;
  material: string | null;
  maxDimensionMm: number | null;
  threadedHoles: { featureId: string; spec: string | null; occurrences: number }[];
}

const num = (v: unknown): number | null =>
  v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);
const positive = (v: unknown): number | null => {
  const n = num(v);
  return n != null && n > 0 ? n : null;
};
const text = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
type Row = Readonly<Record<string, unknown>>;

export function threadedHolesOf(
  featureGraph: unknown,
): AssemblyComponent['threadedHoles'] {
  const fg = (featureGraph ?? {}) as Row;
  const v2 = (fg.feature_graph_v2 ??
    (fg.machining_features as Row | undefined)?.feature_graph_v2) as Row | undefined;
  const features = Array.isArray(v2?.features) ? (v2.features as Row[]) : [];
  return features
    .filter(
      (f) => (f.feature_type ?? f.type) === 'SimpleHole' && f.variant === 'threaded',
    )
    .map((f) => {
      const occ = Array.isArray(f.occurrences) ? (f.occurrences as Row[]) : [];
      return {
        featureId: String(f.id),
        spec: text(occ[0]?.spec),
        occurrences: Math.max(occ.length, 1),
      };
    });
}

export const DENSEST_METAL_KG_M3 = 19300;

export function componentOf(
  child: {
    id: string;
    name: string;
    quantity?: number | null;
    weight?: number | null;
    volume?: number | null;
    materialGrade?: string | null;
    maxLength?: number | null;
    maxWidth?: number | null;
    maxHeight?: number | null;
    featureGraph?: unknown;
  },
  densityKgM3: number | null = null,
): AssemblyComponent {
  const dims = [child.maxLength, child.maxWidth, child.maxHeight]
    .map(positive)
    .filter((d): d is number => d != null);
  const weight = positive(child.weight);
  const volume = positive(child.volume);
  const fromVolume =
    weight == null && volume != null && densityKgM3 != null && densityKgM3 > 0
      ? (volume * densityKgM3) / 1e9
      : null;
  const massKg =
    weight ?? (fromVolume != null ? Math.round(fromVolume * 1e6) / 1e6 : null);
  return {
    id: child.id,
    name: child.name,
    quantity: positive(child.quantity) ?? 1,
    massKg,
    massSource: weight != null ? 'weight' : fromVolume != null ? 'volume' : null,
    massAtMostKg:
      massKg == null && volume != null
        ? Math.ceil(((volume * DENSEST_METAL_KG_M3) / 1e9) * 1e6) / 1e6
        : null,
    volumeMm3: volume,
    material: text(child.materialGrade),
    maxDimensionMm: dims.length ? Math.max(...dims) : null,
    threadedHoles: threadedHolesOf(child.featureGraph),
  };
}

const blank = (
  id: string,
  process: JointProcess,
  label: string,
  source: AssemblyJoint['source'],
): AssemblyJoint => ({
  id,
  process,
  operation: null,
  count: 1,
  lengthMm: null,
  throatMm: null,
  depthMm: null,
  areaMm2: null,
  weldMaterial: null,
  gas: null,
  position: null,
  wireDiameterMm: null,
  timeS: null,
  prep: false,
  cleanUp: false,
  componentId: null,
  featureIds: [],
  label,
  source,
  enabled: true,
});

export function deriveJoints(components: readonly AssemblyComponent[]): AssemblyJoint[] {
  return components.flatMap((c) =>
    c.threadedHoles.map((h) => ({
      ...blank(
        `screw:${c.id}:${h.featureId}`,
        'Mechanical Assembly',
        `${h.spec ?? 'Threaded hole'} screws ×${h.occurrences * c.quantity}`,
        'derived',
      ),
      operation: 'Screw Tighten - Manual',
      count: h.occurrences * c.quantity,
      componentId: c.id,
      featureIds: [h.featureId],
    })),
  );
}

const oneOf = <T extends string>(values: readonly T[], v: unknown): T | null => {
  const want = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return values.find((x) => x.toLowerCase() === want) ?? null;
};

export function parseJointRow(raw: unknown, index: number): AssemblyJoint | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Row;
  const process = oneOf(JOINT_PROCESSES, r.process);
  if (!process) return null;
  const id = text(r.id) ?? `joint-${index + 1}`;
  const operation =
    process === 'Mechanical Assembly'
      ? oneOf(MECHANICAL_OPERATIONS, r.operation)
      : process === 'Ultrasonic Welding'
        ? oneOf(ULTRASONIC_TYPES, r.operation)
        : null;
  return {
    ...blank(
      id,
      process,
      text(r.label) ??
        `${process === 'Mechanical Assembly' && operation ? operation : process} ${index + 1}`,
      'engineer',
    ),
    operation,
    count: Math.max(1, Math.round(positive(r.count) ?? 1)),
    lengthMm: positive(r.lengthMm),
    throatMm: positive(r.throatMm),
    depthMm: positive(r.depthMm),
    areaMm2: positive(r.areaMm2),
    weldMaterial: oneOf(WELD_MATERIALS, r.weldMaterial),
    gas: oneOf(WELD_GASES, r.gas),
    position: oneOf(WELD_POSITIONS, r.position),
    wireDiameterMm: positive(r.wireDiameterMm),
    timeS: positive(r.timeS),
    prep: r.prep === true,
    cleanUp: r.cleanUp === true,
    componentId: text(r.componentId),
    enabled: r.enabled !== false,
  };
}

export function mergeJoints(
  derived: readonly AssemblyJoint[],
  table: unknown,
): { joints: AssemblyJoint[]; ignored: string[] } {
  const rows = Array.isArray(table) ? table : [];
  const ignored: string[] = [];
  const parsed = rows
    .map((raw, i) => {
      const j = parseJointRow(raw, i);
      const named = (raw as Row | null)?.process;
      if (!j)
        ignored.push(
          `joint table row ${i + 1}: no known process ("${typeof named === 'string' ? named : ''}")`,
        );
      return j;
    })
    .filter((j): j is AssemblyJoint => j != null);
  const byId = new Map(parsed.map((j) => [j.id, j]));
  const joints = derived.map((d) => {
    const edit = byId.get(d.id);
    return edit
      ? {
          ...edit,
          componentId: d.componentId,
          featureIds: d.featureIds,
          label: edit.label.startsWith(`${edit.process} `) ? d.label : edit.label,
          source: 'derived' as const,
        }
      : d;
  });
  const derivedIds = new Set(derived.map((d) => d.id));
  return { joints: [...joints, ...parsed.filter((j) => !derivedIds.has(j.id))], ignored };
}
