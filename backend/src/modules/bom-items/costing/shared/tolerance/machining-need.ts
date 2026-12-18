import { REFERENCE_FEATURE_OPERATIONS } from '../reference-features.generated';
import { resolveCanonicalOperation } from '../../machining/process/canonical-operation';
import type { InstanceRequirements, ResolvedRequirement } from './feature-tolerances';
import {
  GTOL_CATEGORIES,
  processAchieves,
  processHolds,
  type Achieved,
  type CapabilityRow,
  type GtolCategory,
  type IsoToleranceRow,
} from './process-capability';

export interface OperationLink {
  operation: string;
  capabilityProcess: string;
}

export function resolveOperationLinks(
  rows: ReadonlyArray<Record<string, unknown>>,
): OperationLink[] {
  return rows
    .map((r) => ({
      operation: String(r['Operation'] ?? '').trim(),
      capabilityProcess: String(r['Capability Process'] ?? '').trim(),
    }))
    .filter((l) => l.operation && l.capabilityProcess);
}

type Formability =
  | { formable: true; detail: string }
  | { formable: false; detail: string }
  | { formable: null; detail: string };

interface MachiningCandidate {
  operation: string;
  capabilityProcess: string;
  detail: string[];
}

type FeatureVerdict = 'as_primary' | 'needs_machining' | 'undecided';

interface FeatureMachiningNeed {
  featureKey: string | null;
  label: string;
  featureType: string;
  faceIds: number[];
  featureId: string | null;
  occurrenceIndex: number;
  verdict: FeatureVerdict;
  primaryProcess: string | null;
  achieved: Achieved[];
  assumed: { process: string | null; holds: Achieved[] };
  reasons: string[];
  requirements: ResolvedRequirement[];
  forming: MachiningCandidate | null;
  candidates: MachiningCandidate[];
  rejected: Array<{ operation: string; reason: string }>;
  shortCategories: string[];
}

export interface MachiningNeedResult {
  primaryProcess: string;
  features: FeatureMachiningNeed[];
  machiningRequired: boolean;
}

const machiningOperationsFor = (featureType: string): readonly string[] =>
  (REFERENCE_FEATURE_OPERATIONS.machining as Readonly<Record<string, readonly string[]>>)[
    featureType
  ] ?? [];

const HOLE_TYPES = new Set(['SimpleHole', 'MultiStepHole']);

export const INSIDE_DIAMETER_GRINDING = new Set([
  'ID Finish Plunge Grinding',
  'ID Finish Traverse Grinding',
  'Internal Grinder',
]);
const NOT_FOR_A_RING: ReadonlySet<string> = new Set([
  ...INSIDE_DIAMETER_GRINDING,
  'Reciprocating Surface Grinder',
  'Rotary Surface Grinder',
]);

function achievedCategories(featureType: string): GtolCategory[] {
  if (HOLE_TYPES.has(featureType))
    return ['diamTolerance', 'positionTolerance', 'roughness'];
  return featureType === 'PlanarFace'
    ? ['tolerance', 'flatness', 'roughness']
    : ['tolerance', 'roughness'];
}

export function evaluateMachiningNeed(input: {
  primaryProcess: string;
  features: readonly InstanceRequirements[];
  capability: readonly CapabilityRow[];
  iso: readonly IsoToleranceRow[];
  links: readonly OperationLink[];
  formability?: (f: InstanceRequirements) => Formability | null;
  primaryProcessOf?: (f: InstanceRequirements) => string | null;
}): MachiningNeedResult {
  const linkOf = new Map(input.links.map((l) => [l.operation, l.capabilityProcess]));
  const features = input.features.map(({ instance, requirements }) => {
    const reasons: string[] = [];
    let short = false;
    let undecided = false;
    const shortCategories: string[] = [];

    const primary = input.primaryProcessOf
      ? input.primaryProcessOf({ instance, requirements })
      : input.primaryProcess;
    const form = input.formability?.({ instance, requirements }) ?? null;
    if (form) {
      reasons.push(form.detail);
      if (form.formable === false) short = true;
      if (form.formable === null) undecided = true;
    }
    if (primary == null && requirements.length > 0) {
      reasons.push(
        `no operation with a capability on file makes a ${instance.featureType}${instance.variant ? ` (${instance.variant})` : ''}: its tolerances are not judged`,
      );
      undecided = true;
    }
    for (const req of requirements) {
      if (primary == null) break;
      const h = processHolds(primary, req, instance.sizeMm, input.capability, input.iso);
      reasons.push(`${h.detail} [${req.source}]`);
      if (h.held === false) {
        short = true;
        if (!shortCategories.includes(req.category)) shortCategories.push(req.category);
      }
      if (h.held === null) undecided = true;
    }

    const candidates: MachiningCandidate[] = [];
    const rejected: FeatureMachiningNeed['rejected'] = [];
    let forming: MachiningCandidate | null = null;
    if (short) {
      if (form?.formable === false) {
        const label = resolveCanonicalOperation(
          instance.featureType,
          instance.variant,
          'milling',
        );
        const operation = label?.split(' // ')[0] ?? null;
        const cap = operation ? linkOf.get(operation) : undefined;
        if (!operation || !cap) {
          reasons.push(
            `no machining operation on file forms a ${instance.featureType}${instance.variant ? ` (${instance.variant})` : ''} from solid`,
          );
        } else {
          forming = {
            operation,
            capabilityProcess: cap,
            detail: ['forms the feature from solid (canonical-operation.ts)'],
          };
        }
      }
      const after = forming?.capabilityProcess ?? primary;
      const unmet =
        after == null
          ? []
          : requirements.filter(
              (r) =>
                processHolds(after, r, instance.sizeMm, input.capability, input.iso)
                  .held !== true,
            );
      if (unmet.length > 0) {
        for (const operation of machiningOperationsFor(instance.featureType)) {
          if (operation === forming?.operation) continue;
          if (instance.featureType === 'Ring' && NOT_FOR_A_RING.has(operation)) {
            rejected.push({
              operation,
              reason: `${operation} does not grind an outside diameter or a groove`,
            });
            continue;
          }
          const cap = linkOf.get(operation);
          if (input.primaryProcessOf && cap && cap === after) continue;
          if (!cap) {
            rejected.push({
              operation,
              reason: 'no capability process linked (operation_capability_process)',
            });
            continue;
          }
          const checks = requirements.map((r) =>
            processHolds(cap, r, instance.sizeMm, input.capability, input.iso),
          );
          const fail = checks.find((c) => c.held !== true);
          if (fail) rejected.push({ operation, reason: `${cap}: ${fail.detail}` });
          else
            candidates.push({
              operation,
              capabilityProcess: cap,
              detail: checks.map((c) => c.detail),
            });
        }
        if (candidates.length === 0)
          reasons.push(
            `no ${instance.featureType} finishing operation on file holds every requirement`,
          );
      }
    }

    const verdict: FeatureVerdict = short
      ? 'needs_machining'
      : undecided
        ? 'undecided'
        : 'as_primary';
    const madeBy = forming?.capabilityProcess ?? primary;
    return {
      featureKey: instance.key,
      label: instance.label,
      featureType: instance.featureType,
      faceIds: instance.faceIds,
      featureId: instance.featureId,
      occurrenceIndex: instance.occurrenceIndex,
      verdict,
      primaryProcess: primary,
      achieved:
        primary == null
          ? []
          : achievedCategories(instance.featureType).flatMap((c) => {
              const a = processAchieves(
                primary,
                c,
                instance.sizeMm,
                input.capability,
                input.iso,
              );
              return a ? [a] : [];
            }),
      assumed: {
        process: madeBy,
        holds:
          madeBy == null
            ? []
            : GTOL_CATEGORIES.flatMap((c) => {
                const a = processAchieves(
                  madeBy,
                  c,
                  instance.sizeMm,
                  input.capability,
                  input.iso,
                );
                return a && !(c === 'bendAngleTolerance' && a.grade !== null) ? [a] : [];
              }),
      },
      reasons,
      requirements,
      forming,
      candidates,
      rejected,
      shortCategories,
    };
  });
  return {
    primaryProcess: input.primaryProcess,
    features,
    machiningRequired: features.some((f) => f.verdict === 'needs_machining'),
  };
}
