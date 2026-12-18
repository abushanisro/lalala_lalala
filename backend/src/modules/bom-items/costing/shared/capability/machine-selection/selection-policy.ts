import { MEMORY_DOMAINS } from '../../../../../processes/reference-domains';
import { MACHINING_REFERENCE_SOURCE_VERSION } from '../../../machining/lookup/machining-lookup-tables';

export interface MachineSelectionPolicy {
  usePreferredMachines: boolean;
  preferVirtualMachines: boolean;
  spindlePowerBias: number | null;
  spindleSpeedBias: number | null;
}

export const NO_SELECTION_POLICY: MachineSelectionPolicy = {
  usePreferredMachines: false,
  preferVirtualMachines: false,
  spindlePowerBias: null,
  spindleSpeedBias: null,
};

export type SelectionPolicyOf = (processGroup: string | null) => MachineSelectionPolicy;

export const SELECTION_POLICY_KEYS = [
  'usePreferredMachines',
  'usePreferedMachines',
  'preferVirtualMachines',
  'spindlePowerBias',
  'spindleSpeedBias',
] as const;

export interface PolicyVariableRow {
  source_version: string | null;
  key: string;
  value: string | null;
}

const on = (value: string | null | undefined): boolean =>
  (value ?? '').trim().toLowerCase() === 'true';

const SHEET_METAL_GROUP = 'Sheet Metal';
const MACHINING_GROUP = 'Machining';

export function selectionPolicyOf(
  folderRows: readonly PolicyVariableRow[],
  sheetMetalRows: readonly { key: string; value: string | null }[],
): SelectionPolicyOf {
  const bias = (
    rows: readonly { key: string; value: string | null }[],
    key: string,
  ): number | null => {
    const text = rows.find((r) => r.key === key)?.value;
    const n = text == null || text.trim() === '' ? NaN : Number(text);
    return Number.isFinite(n) && n >= 0 && n <= 1 ? n : null;
  };
  const policyOfRows = (
    rows: readonly { key: string; value: string | null }[],
  ): MachineSelectionPolicy => ({
    usePreferredMachines: rows.some(
      (r) =>
        (r.key === 'usePreferredMachines' || r.key === 'usePreferedMachines') &&
        on(r.value),
    ),
    preferVirtualMachines: rows.some(
      (r) => r.key === 'preferVirtualMachines' && on(r.value),
    ),
    spindlePowerBias: bias(rows, 'spindlePowerBias'),
    spindleSpeedBias: bias(rows, 'spindleSpeedBias'),
  });
  const byVersion = new Map<string, PolicyVariableRow[]>();
  for (const r of folderRows) {
    if (r.source_version == null) continue;
    byVersion.set(r.source_version, [...(byVersion.get(r.source_version) ?? []), r]);
  }
  const versionOfGroup = new Map<string, string>([
    [MACHINING_GROUP, MACHINING_REFERENCE_SOURCE_VERSION],
    ...MEMORY_DOMAINS.flatMap((d): [string, string][] =>
      d.processGroup ? [[d.processGroup, d.sourceVersion]] : [],
    ),
  ]);
  const sheetMetal = policyOfRows(sheetMetalRows);
  return (processGroup) => {
    if (processGroup == null) return NO_SELECTION_POLICY;
    if (processGroup === SHEET_METAL_GROUP) return sheetMetal;
    const version = versionOfGroup.get(processGroup);
    return version ? policyOfRows(byVersion.get(version) ?? []) : NO_SELECTION_POLICY;
  };
}

export interface SelectionStep {
  rule: 'capable' | 'own' | 'virtual' | 'preferred' | 'spindle' | 'cheapest';
  count: number;
  text: string;
}

interface Flagged {
  preferred: boolean | null;
  virtual: boolean | null;
  own?: boolean;
  processGroup: string | null;
  spindlePowerKw?: number | null;
  maxSpindleRpm?: number | null;
}

export function biasFloor(bias: number, values: readonly number[]): number {
  const min = Math.min(...values),
    max = Math.max(...values);
  const avg = values.reduce((s, v) => s + v, 0) / values.length;
  return bias <= 0.5
    ? min + (avg - min) * (bias / 0.5)
    : avg + (max - avg) * ((bias - 0.5) / 0.5);
}

function spindleStep<T extends Flagged>(
  machines: readonly T[],
  policy: MachineSelectionPolicy,
): { kept: T[]; text: string } | null {
  const round = (n: number) => Math.round(n * 10) / 10;
  const floorOf = (bias: number | null, value: (m: T) => number | null | undefined) => {
    const values = machines.map(value).filter((v): v is number => v != null && v > 0);
    return bias != null && bias > 0 && values.length > 0 ? biasFloor(bias, values) : null;
  };
  const power = floorOf(policy.spindlePowerBias, (m) => m.spindlePowerKw);
  const speed = floorOf(policy.spindleSpeedBias, (m) => m.maxSpindleRpm);
  if (power == null && speed == null) return null;
  const at = (value: number | null | undefined, floor: number) =>
    value != null && value >= floor - 1e-9;
  const passesPower = (m: T) => power == null || at(m.spindlePowerKw, power);
  const passesSpeed = (m: T) => speed == null || at(m.maxSpindleRpm, speed);
  const floors = [
    ...(power != null
      ? [
          `${round(power)} kW of spindle power (spindlePowerBias ${policy.spindlePowerBias})`,
        ]
      : []),
    ...(speed != null
      ? [
          `${Math.round(speed).toLocaleString('en-US')} rpm (spindleSpeedBias ${policy.spindleSpeedBias})`,
        ]
      : []),
  ];
  const both = machines.filter((m) => passesPower(m) && passesSpeed(m));
  if (both.length > 0) {
    return both.length < machines.length
      ? {
          kept: both,
          text: `${both.length} of them ${both.length === 1 ? 'is' : 'are'} at or above ${floors.join(' and ')}`,
        }
      : null;
  }
  const either = machines.filter(
    (m) =>
      (power != null && at(m.spindlePowerKw, power)) ||
      (speed != null && at(m.maxSpindleRpm, speed)),
  );
  return either.length > 0 && either.length < machines.length
    ? {
        kept: either,
        text: `none of them is at or above both ${floors.join(' and ')}: the ${either.length} at or above either are kept`,
      }
    : null;
}

export function narrowByPolicy<T extends Flagged>(
  capable: readonly T[],
  policyOf: SelectionPolicyOf,
): { pool: T[]; steps: SelectionStep[] } {
  const families = new Map<string | null, T[]>();
  for (const c of capable)
    families.set(c.processGroup, [...(families.get(c.processGroup) ?? []), c]);
  const many = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;
  let ownKept = 0,
    virtualKept = 0,
    preferredKept = 0;
  const spindleTexts: string[] = [];
  const afterOwn = new Map<string | null, T[]>();
  const afterVirtual = new Map<string | null, T[]>(),
    afterPreferred = new Map<string | null, T[]>(),
    afterSpindle = new Map<string | null, T[]>();
  for (const [family, capableOfFamily] of families) {
    const policy = policyOf(family);
    const own = capableOfFamily.filter((c) => c.own === true);
    if (own.length > 0 && own.length < capableOfFamily.length) ownKept += own.length;
    const machines = own.length > 0 ? own : capableOfFamily;
    afterOwn.set(family, machines);
    const virtual = policy.preferVirtualMachines
      ? machines.filter((c) => c.virtual === true)
      : [];
    const amongVirtual = virtual.length > 0;
    if (amongVirtual && virtual.length < machines.length) virtualKept += virtual.length;
    const v = amongVirtual ? virtual : machines;
    afterVirtual.set(family, v);
    const preferred = policy.usePreferredMachines
      ? v.filter((c) => c.preferred === true)
      : [];
    const narrowed = preferred.length > 0 && preferred.length < v.length;
    if (narrowed) preferredKept += preferred.length;
    const p = narrowed ? preferred : v;
    afterPreferred.set(family, p);
    const spindle = amongVirtual ? null : spindleStep(p, policy);
    if (spindle) spindleTexts.push(spindle.text);
    afterSpindle.set(family, spindle ? spindle.kept : p);
  }
  const count = (m: Map<string | null, T[]>) =>
    [...m.values()].reduce((n, x) => n + x.length, 0);
  const steps: SelectionStep[] = [];
  if (ownKept > 0)
    steps.push({
      rule: 'own',
      count: count(afterOwn),
      text: `${many(ownKept, 'machine of your own', 'machines of your own')} the part fits come${ownKept === 1 ? 's' : ''} before the reference machines`,
    });
  if (virtualKept > 0)
    steps.push({
      rule: 'virtual',
      count: count(afterVirtual),
      text: `${many(virtualKept, 'virtual machine', 'virtual machines')} the part fits come${virtualKept === 1 ? 's' : ''} first (preferVirtualMachines)`,
    });
  if (preferredKept > 0)
    steps.push({
      rule: 'preferred',
      count: count(afterPreferred),
      text: `${many(preferredKept, 'preferred machine', 'preferred machines')} of them come${preferredKept === 1 ? 's' : ''} first (usePreferredMachines)`,
    });
  if (spindleTexts.length > 0)
    steps.push({
      rule: 'spindle',
      count: count(afterSpindle),
      text: spindleTexts.join('; '),
    });
  const left = new Set([...afterSpindle.values()].flat());
  return { pool: capable.filter((c) => left.has(c)), steps };
}
