import { REFERENCE_FEATURE_OPERATIONS } from '../bom-items/costing/shared/reference-features.generated';
import {
  INSIDE_DIAMETER_GRINDING,
  type OperationLink,
} from '../bom-items/costing/shared/tolerance/machining-need';
import {
  processHolds,
  type CapabilityRow,
  type IsoToleranceRow,
} from '../bom-items/costing/shared/tolerance/process-capability';

import type {
  DfmCheck,
  DfmFinding,
  DfmSeverity,
  EngFacts,
  EngTolerance,
  MissingInfo,
} from './dfm-report';

export interface CapabilityReference {
  capability: readonly CapabilityRow[];
  iso: readonly IsoToleranceRow[];
  links: readonly OperationLink[];
}

const FEATURE_TYPE_OF: Readonly<Record<EngTolerance['on'], string>> = {
  hole: 'SimpleHole',
  outside_diameter: 'Ring',
  other: 'PlanarFace',
};

const fmt = (n: number) => String(Number(n.toFixed(4)));

function finishersOf(
  on: EngTolerance['on'],
  links: readonly OperationLink[],
): Map<string, string[]> {
  const ops =
    (
      REFERENCE_FEATURE_OPERATIONS.machining as Readonly<
        Record<string, readonly string[]>
      >
    )[FEATURE_TYPE_OF[on]] ?? [];
  const linkOf = new Map(links.map((l) => [l.operation, l.capabilityProcess]));
  const out = new Map<string, string[]>();
  for (const op of ops) {
    if (
      on === 'outside_diameter' &&
      (INSIDE_DIAMETER_GRINDING.has(op) || op.includes('Surface Grinder'))
    )
      continue;
    const process = linkOf.get(op);
    if (process) out.set(process, [...(out.get(process) ?? []), op]);
  }
  for (const [process, list] of out)
    out.set(
      process,
      [...list].sort((a, b) => Number(/^Rough/.test(a)) - Number(/^Rough/.test(b))),
    );
  return out;
}

const describe = (t: EngTolerance) =>
  t.category === 'roughness' ? `Ra ${fmt(t.value)} µm` : t.evidence.says;

export function capabilityChecks(
  facts: EngFacts,
  process: string | null,
  ref: CapabilityReference | null,
  machined: boolean,
  refMissing: readonly string[] = [],
): { findings: Omit<DfmFinding, 'id'>[]; checks: DfmCheck[]; missing: MissingInfo[] } {
  const findings: Omit<DfmFinding, 'id'>[] = [];
  const checks: DfmCheck[] = [];
  const missing: MissingInfo[] = [];
  const groups: { check: string; name: string; items: EngTolerance[]; none: string }[] = [
    {
      check: 'ToleranceCapability',
      name: 'Tolerances the process holds',
      items: facts.tolerances.filter(
        (t) => t.category !== 'roughness' && t.category !== 'roughnessRz',
      ),
      none: 'No tolerance to judge.',
    },
    {
      check: 'SurfaceFinishCapability',
      name: 'Surface finish the process leaves',
      items: facts.tolerances.filter(
        (t) => t.category === 'roughness' || t.category === 'roughnessRz',
      ),
      none: 'No surface finish to judge.',
    },
  ];
  for (const g of groups) {
    const base = { check: g.check, name: g.name, path: facts.path };
    if (!process) {
      checks.push({
        ...base,
        status: 'not_evaluated',
        detail: 'No process to judge against.',
      });
      continue;
    }
    if (!ref) {
      checks.push({
        ...base,
        status: 'not_evaluated',
        detail: `The capability tables are not staged: ${refMissing.join('; ') || 'unknown'}.`,
      });
      continue;
    }
    if (g.items.length === 0) {
      checks.push({ ...base, status: 'not_evaluated', detail: g.none });
      continue;
    }
    let held = 0,
      short = 0;
    const undecided: string[] = [];
    for (const t of g.items) {
      const verdict = processHolds(
        process,
        { category: t.category, value: t.value },
        t.sizeMm,
        ref.capability,
        ref.iso,
      );
      if (verdict.held === true) {
        held++;
        continue;
      }
      if (verdict.held === null) {
        undecided.push(`${describe(t)}: ${verdict.detail}`);
        if (t.sizeMm == null || !(t.sizeMm > 0))
          missing.push({
            what: `The size of the surface ${describe(t)} is on`,
            why: verdict.detail,
            path: facts.path,
            kind: 'missing',
            holds: [g.check],
          });
        continue;
      }
      short++;
      const finishers = [...finishersOf(t.on, ref.links)]
        .map(([capabilityProcess, ops]) => ({
          capabilityProcess,
          ops,
          v: processHolds(
            capabilityProcess,
            { category: t.category, value: t.value },
            t.sizeMm,
            ref.capability,
            ref.iso,
          ),
        }))
        .filter((x) => x.v.held === true)
        .sort(
          (a, b) =>
            (bestOf(b.capabilityProcess, t, ref) ?? 0) -
            (bestOf(a.capabilityProcess, t, ref) ?? 0),
        )
        .slice(0, 3);
      const severity: DfmSeverity =
        finishers.length === 0 ? 'critical' : machined ? 'minor' : 'major';
      const noun = g.check === 'SurfaceFinishCapability' ? 'finish' : 'tolerance';
      findings.push({
        check: g.check,
        path: facts.path,
        severity,
        title: `${t.count > 1 && !/^\d+\s*X\b/i.test(describe(t)) ? `${t.count}X ` : ''}${describe(t)}: finer than ${process} holds`,
        limit: verdict.detail,
        reference:
          'tblGtolProcessCapabilities, iso286_standard_tolerances (memory/Machining, memory/Standards)',
        recommendation:
          finishers.length > 0
            ? `${machined ? 'Finish it' : `Machine it after ${process}`} by ${finishers.map((f) => named(f.capabilityProcess, f.ops)).join(' or ')}; or open the ${noun} up if the function allows.`
            : beyondCatalog(t, ref, noun),
        confidence: t.evidence.knowledge === 'verified' ? 'verified' : 'inferred',
        evidence: [t.evidence],
        faces: [],
      });
    }
    const judged = held + short;
    const tail = undecided.length ? `; not judged: ${undecided.join('; ')}` : '';
    checks.push({
      ...base,
      status: short > 0 ? 'failed' : judged > 0 ? 'passed' : 'not_evaluated',
      detail: `${judged} of ${g.items.length} judged against ${process}: ${held} held, ${short} finer than it holds${tail}`,
    });
  }
  return { findings, checks, missing };
}

function bestOf(
  process: string,
  t: EngTolerance,
  ref: CapabilityReference,
): number | null {
  return (
    ref.capability.find((c) => c.process === process && c.category === t.category)
      ?.best ?? null
  );
}

const named = (process: string, ops: readonly string[]) => {
  const others = ops.filter((op) => op !== process).slice(0, 2);
  return others.length ? `${process} (${others.join(', ')})` : process;
};

function beyondCatalog(t: EngTolerance, ref: CapabilityReference, noun: string): string {
  const processes = [
    ...new Set(
      ref.capability.filter((c) => c.category === t.category).map((c) => c.process),
    ),
  ]
    .filter(
      (p) =>
        processHolds(
          p,
          { category: t.category, value: t.value },
          t.sizeMm,
          ref.capability,
          ref.iso,
        ).held === true,
    )
    .sort((a, b) => (bestOf(b, t, ref) ?? 0) - (bestOf(a, t, ref) ?? 0));
  return processes.length
    ? `No machining operation on file finishes it; the capability table holds it by ${processes.slice(0, 3).join(', ')}. Confirm the ${noun} is needed, or plan that process with the shop.`
    : `No process in the capability table holds it. Confirm the ${noun} is needed and open it up, or qualify a special process with the shop.`;
}
