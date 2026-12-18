import { isMachiningFamily } from '../../../../../domain/part-family';
import type { InstanceRequirements, ResolvedRequirement } from './feature-tolerances';
import type { MachiningNeedResult } from './machining-need';

export interface ToleranceProcessProfile {
  process: string;
  capability: 'primary_process' | 'feature_operation' | 'not_validated';
  operation: 'machining_after_primary' | 'finer_operation' | 'none';
  cost: 'priced' | 'none';
  note: string;
}

const CASTING: Pick<ToleranceProcessProfile, 'capability' | 'operation' | 'cost'> = {
  capability: 'primary_process',
  operation: 'machining_after_primary',
  cost: 'priced',
};

const PROFILES: Readonly<Record<string, ToleranceProcessProfile>> = {
  sand_cast: {
    process: 'Sand Casting',
    ...CASTING,
    note: 'Judged by what sand casting holds; a feature it leaves short is machined after casting and priced.',
  },
  die_cast: {
    process: 'Die Casting',
    ...CASTING,
    note: 'Judged by what the die-casting process chosen for the part holds; a feature it leaves short is machined after casting and priced.',
  },
  investment_cast: {
    process: 'Investment Casting',
    ...CASTING,
    note: 'Judged by what investment casting holds; a feature it leaves short is machined after casting and priced. Its hole and wall limits are not staged, so whether a hole can be cast at all is left for review.',
  },
  forged: {
    process: 'Forging',
    ...CASTING,
    note: 'Judged by what forging holds (its row of the capability table); a feature it leaves short, and a hole too small to pierce or across the die direction, is machined after forging and priced.',
  },
  powder_metal: {
    process: 'Powder Metal',
    ...CASTING,
    note: 'Judged by what powder metal holds (its row of the capability table); a feature it leaves short, and a hole too small to press or across the press direction, is machined after pressing and priced.',
  },
  sheet_metal: {
    process: 'Sheet Metal',
    capability: 'not_validated',
    operation: 'none',
    cost: 'none',
    note: 'No validated tolerance capability yet: which sheet-metal operation makes each feature is not mapped to the capability table, so toleranced features are listed for review and add no cost.',
  },
  plastic_molded: {
    process: 'Plastic Molding',
    capability: 'not_validated',
    operation: 'none',
    cost: 'none',
    note: 'No validated tolerance capability yet: what a mould holds per feature, and what follows when it does not, is not modelled, so toleranced features are listed for review and add no cost.',
  },
};

const MACHINING: ToleranceProcessProfile = {
  process: 'Machining',
  capability: 'feature_operation',
  operation: 'finer_operation',
  cost: 'priced',
  note: 'Each feature is judged by the operation that makes it. A tolerance finer than that selects the cheapest finer operation that holds it (reaming, grinding), and its cost is added to the part.',
};

export function toleranceProfileOf(family: string): ToleranceProcessProfile {
  if (isMachiningFamily(family)) return MACHINING;
  return (
    PROFILES[family] ?? {
      process: family || 'unknown',
      capability: 'not_validated',
      operation: 'none',
      cost: 'none',
      note: `No validated tolerance capability for "${family || 'unknown'}" parts yet: toleranced features are listed for review and add no cost.`,
    }
  );
}

export type ToleranceDecisionKind =
  'no_requirement' | 'held' | 'add_operation' | 'needs_review';

export interface ToleranceDecision {
  featureKey: string | null;
  label: string;
  featureType: string;
  featureId: string | null;
  occurrenceIndex: number;
  faceIds: number[];
  decision: ToleranceDecisionKind;
  judgedAs: string | null;
  operations: string[];
  requirements: ResolvedRequirement[];
  reason: string;
}

export function evaluateToleranceDecisions(input: {
  profile: ToleranceProcessProfile;
  features: readonly InstanceRequirements[];
  need: MachiningNeedResult | null;
  notAssessedReason?: string | null;
}): ToleranceDecision[] {
  const { profile, need } = input;
  const base = (i: InstanceRequirements['instance']) => ({
    featureKey: i.key,
    label: i.label,
    featureType: i.featureType,
    featureId: i.featureId,
    occurrenceIndex: i.occurrenceIndex,
    faceIds: i.faceIds,
  });
  if (!need) {
    return input.features.map(({ instance, requirements }) => ({
      ...base(instance),
      requirements,
      judgedAs: null,
      operations: [],
      decision: requirements.length
        ? ('needs_review' as const)
        : ('no_requirement' as const),
      reason: requirements.length
        ? (input.notAssessedReason ?? profile.note)
        : 'No tolerance is required of this feature.',
    }));
  }
  return need.features.map((f): ToleranceDecision => {
    const common = {
      featureKey: f.featureKey,
      label: f.label,
      featureType: f.featureType,
      featureId: f.featureId,
      occurrenceIndex: f.occurrenceIndex,
      faceIds: f.faceIds,
      requirements: f.requirements,
      judgedAs: f.primaryProcess,
    };
    const operations = [
      ...(f.forming ? [f.forming.operation] : []),
      ...f.candidates.map((c) => c.operation),
    ];
    const why = f.reasons.join('; ');
    if (f.verdict === 'as_primary') {
      return f.requirements.length
        ? { ...common, decision: 'held', operations: [], reason: why }
        : {
            ...common,
            decision: 'no_requirement',
            operations: [],
            reason: why || 'No tolerance is required of this feature.',
          };
    }
    if (f.verdict === 'undecided')
      return { ...common, decision: 'needs_review', operations: [], reason: why };
    if (operations.length === 0)
      return { ...common, decision: 'needs_review', operations, reason: why };
    return {
      ...common,
      decision: profile.cost === 'priced' ? 'add_operation' : 'needs_review',
      operations,
      reason: why,
    };
  });
}
