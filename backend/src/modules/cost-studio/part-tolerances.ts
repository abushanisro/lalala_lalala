/**
 * A part's tolerances as the chat beside it reads them: its features grouped by what is required of them and what the part's
 * process makes of that (held, a finer operation, left for review), each group in the tolerance engine's own words and with the
 * faces of its features, as the part's 3D model numbers them. Nothing is judged here: the engine's decisions are put in one shape.
 *
 * Pure: no engine, no database.
 */
import { drawnFaces, featureTypeWords } from './part-features';

export type ToleranceVerdict = 'held' | 'operation' | 'review';

export interface ToleranceGroup {
  /** Names the group within this reading of the part ("t1", "t2"), what needs a look first: what a card's entry is linked to. */
  id: string;
  /** The kind of feature, in words: "Planar faces". */
  what: string;
  count: number;
  /** What is required of each, with where it was read: "Ra 1.6 µm (drawing)". */
  required: string[];
  /** The process each was judged against (the operation that makes it, or the part's primary process); null when none was. */
  madeBy: string | null;
  /** held: that process holds it. operation: the operations below are added to the cost. review: it is not decided, or a finer operation is named and not costed. */
  verdict: ToleranceVerdict;
  operations: string[];
  /** The engine's reason, as it wrote it. */
  why: string;
  /** The faces of each feature of the group. */
  places: number[][];
  /** The group's features by their key in the part's tolerances, where they have one: what a tolerance is entered on. */
  featureKeys: string[];
}

export interface PartTolerances {
  /** The process the part's tolerances are judged as, and what a finer tolerance does to its cost, in the engine's own sentence. */
  judgedAs: string;
  cost: 'priced' | 'reported' | 'none';
  note: string;
  groups: ToleranceGroup[];
  /** How many features have nothing required of them. */
  unrequired: number;
}

/** A longer list is one nobody reads. */
export const MAX_TOLERANCE_GROUPS = 24;
const MAX_PLACES = 200;
const ORDER: readonly ToleranceVerdict[] = ['operation', 'review', 'held'];

interface Requirement { category: string; value: number; source: string; origin?: { basis?: string } }
interface Decision {
  featureKey?: string | null; featureType: string; faceIds: readonly number[]; decision: 'no_requirement' | 'held' | 'add_operation' | 'needs_review';
  judgedAs: string | null; operations: readonly string[]; requirements: readonly Requirement[]; reason: string;
}
interface Profile { process: string; cost: 'priced' | 'reported' | 'none'; note: string }

/** A category as a drawing writes it, with its unit. */
function stated(category: string, value: number): string {
  if (category === 'roughness') return `Ra ${value} µm`;
  if (category === 'roughnessRz') return `Rz ${value} µm`;
  if (category === 'tolerance') return `tolerance ±${value} mm`;
  if (category === 'diamTolerance') return `diameter ±${value} mm`;
  if (category === 'bendAngleTolerance') return `bend angle ±${value}°`;
  const name = category.replace(/Tolerance$/, '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return `${name} ${value} mm`;
}

/** Where a requirement was read, in a word or two. */
function sourceOf(requirement: Requirement): string {
  if (requirement.source === 'manual') return 'entered';
  if (requirement.source === 'policy_uniform') return 'policy';
  if (requirement.source === 'cad_model' || requirement.source === 'cad_model_replaced') return 'CAD model';
  if (requirement.origin?.basis === 'drawing_note' || requirement.origin?.basis === 'drawing_reading') return 'drawing';
  return requirement.origin?.basis === 'engineer_approved' ? 'model, engineer approved' : 'model';
}

const verdictOf = (decision: Decision['decision']): ToleranceVerdict => (decision === 'held' ? 'held' : decision === 'add_operation' ? 'operation' : 'review');

/**
 * The part's toleranced features, grouped: features of one kind with the same requirements, judged against the same process with
 * the same outcome, are one group. Only faces the 3D model draws are given as places. Features with nothing required are counted.
 */
export function partTolerances(profile: Profile, decisions: readonly Decision[], featureGraph: unknown): PartTolerances {
  const drawn = drawnFaces(featureGraph);
  const groups = new Map<string, Omit<ToleranceGroup, 'id'>>();
  for (const d of decisions) {
    if (d.decision === 'no_requirement') continue;
    const required = d.requirements.map((r) => `${stated(r.category, r.value)} (${sourceOf(r)})`);
    const key = [d.featureType, d.decision, d.judgedAs ?? '', d.operations.join('+'), required.join('+')].join('|');
    const group = groups.get(key) ?? {
      what: featureTypeWords(d.featureType), count: 0, required, madeBy: d.judgedAs, verdict: verdictOf(d.decision), operations: [...d.operations], why: d.reason, places: [],
      featureKeys: [],
    };
    const faces = d.faceIds.filter((face) => drawn.has(face));
    group.count += 1;
    if (d.featureKey) group.featureKeys.push(d.featureKey);
    if (faces.length > 0 && group.places.length < MAX_PLACES) group.places.push(faces);
    groups.set(key, group);
  }
  const ordered = ORDER.flatMap((verdict) => [...groups.values()].filter((group) => group.verdict === verdict)).slice(0, MAX_TOLERANCE_GROUPS);
  return {
    judgedAs: profile.process, cost: profile.cost, note: profile.note,
    groups: ordered.map((group, index) => ({ id: `t${index + 1}`, ...group })),
    unrequired: decisions.filter((d) => d.decision === 'no_requirement').length,
  };
}
