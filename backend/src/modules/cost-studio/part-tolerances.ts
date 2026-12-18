import { drawnFaces, featureTypeWords } from './part-features';

export type ToleranceVerdict = 'held' | 'operation' | 'review';

export interface ToleranceGroup {
  id: string;
  what: string;
  count: number;
  required: string[];
  madeBy: string | null;
  verdict: ToleranceVerdict;
  operations: string[];
  why: string;
  places: number[][];
  featureKeys: string[];
}

export interface PartTolerances {
  judgedAs: string;
  cost: 'priced' | 'reported' | 'none';
  note: string;
  groups: ToleranceGroup[];
  unrequired: number;
}

export const MAX_TOLERANCE_GROUPS = 24;
const MAX_PLACES = 200;
const ORDER: readonly ToleranceVerdict[] = ['operation', 'review', 'held'];

interface Requirement {
  category: string;
  value: number;
  source: string;
  origin?: { basis?: string };
}
interface Decision {
  featureKey?: string | null;
  featureType: string;
  faceIds: readonly number[];
  decision: 'no_requirement' | 'held' | 'add_operation' | 'needs_review';
  judgedAs: string | null;
  operations: readonly string[];
  requirements: readonly Requirement[];
  reason: string;
}
interface Profile {
  process: string;
  cost: 'priced' | 'reported' | 'none';
  note: string;
}

function stated(category: string, value: number): string {
  if (category === 'roughness') return `Ra ${value} µm`;
  if (category === 'roughnessRz') return `Rz ${value} µm`;
  if (category === 'tolerance') return `tolerance ±${value} mm`;
  if (category === 'diamTolerance') return `diameter ±${value} mm`;
  if (category === 'bendAngleTolerance') return `bend angle ±${value}°`;
  const name = category
    .replace(/Tolerance$/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase();
  return `${name} ${value} mm`;
}

function sourceOf(requirement: Requirement): string {
  if (requirement.source === 'manual') return 'entered';
  if (requirement.source === 'policy_uniform') return 'policy';
  if (requirement.source === 'cad_model' || requirement.source === 'cad_model_replaced')
    return 'CAD model';
  if (
    requirement.origin?.basis === 'drawing_note' ||
    requirement.origin?.basis === 'drawing_reading'
  )
    return 'drawing';
  return requirement.origin?.basis === 'engineer_approved'
    ? 'model, engineer approved'
    : 'model';
}

const verdictOf = (decision: Decision['decision']): ToleranceVerdict =>
  decision === 'held' ? 'held' : decision === 'add_operation' ? 'operation' : 'review';

export function partTolerances(
  profile: Profile,
  decisions: readonly Decision[],
  featureGraph: unknown,
): PartTolerances {
  const drawn = drawnFaces(featureGraph);
  const groups = new Map<string, Omit<ToleranceGroup, 'id'>>();
  for (const d of decisions) {
    if (d.decision === 'no_requirement') continue;
    const required = d.requirements.map(
      (r) => `${stated(r.category, r.value)} (${sourceOf(r)})`,
    );
    const key = [
      d.featureType,
      d.decision,
      d.judgedAs ?? '',
      d.operations.join('+'),
      required.join('+'),
    ].join('|');
    const group = groups.get(key) ?? {
      what: featureTypeWords(d.featureType),
      count: 0,
      required,
      madeBy: d.judgedAs,
      verdict: verdictOf(d.decision),
      operations: [...d.operations],
      why: d.reason,
      places: [],
      featureKeys: [],
    };
    const faces = d.faceIds.filter((face) => drawn.has(face));
    group.count += 1;
    if (d.featureKey) group.featureKeys.push(d.featureKey);
    if (faces.length > 0 && group.places.length < MAX_PLACES) group.places.push(faces);
    groups.set(key, group);
  }
  const ordered = ORDER.flatMap((verdict) =>
    [...groups.values()].filter((group) => group.verdict === verdict),
  ).slice(0, MAX_TOLERANCE_GROUPS);
  return {
    judgedAs: profile.process,
    cost: profile.cost,
    note: profile.note,
    groups: ordered.map((group, index) => ({ id: `t${index + 1}`, ...group })),
    unrequired: decisions.filter((d) => d.decision === 'no_requirement').length,
  };
}
