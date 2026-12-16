// Tolerance and surface finish against what the process holds: the shared rule of both paths, on EngFacts. Pure.
//
// Data, all staged from memory/ (ToleranceReferenceService):
//   tblGtolProcessCapabilities     what each process holds per GD&T category (memory/Machining/lookup)
//   iso286_standard_tolerances     a tolerance at a size as an IT grade (memory/Standards/lookup)
//   operation_capability_process   which catalog operation has which capability (memory/Machining/lookup)
// and the machining catalog's operations per feature type (reference-features.generated.ts, from memory/Machining).
// The judgement is process-capability.ts processHolds, the same one the costing's machining need uses.

import { REFERENCE_FEATURE_OPERATIONS } from '../bom-items/costing/shared/reference-features.generated';
import { INSIDE_DIAMETER_GRINDING, type OperationLink } from '../bom-items/costing/shared/tolerance/machining-need';
import { processHolds, type CapabilityRow, type IsoToleranceRow } from '../bom-items/costing/shared/tolerance/process-capability';

import type { DfmCheck, DfmFinding, DfmSeverity, EngFacts, EngTolerance, MissingInfo } from './dfm-report';

export interface CapabilityReference { capability: readonly CapabilityRow[]; iso: readonly IsoToleranceRow[]; links: readonly OperationLink[] }

/** The catalog feature type whose operations can finish a tolerance on this kind of surface. */
const FEATURE_TYPE_OF: Readonly<Record<EngTolerance['on'], string>> = { hole: 'SimpleHole', outside_diameter: 'Ring', other: 'PlanarFace' };

const fmt = (n: number) => String(Number(n.toFixed(4)));

/** The capability processes of the catalog operations that finish this kind of surface, each with its operations. */
function finishersOf(on: EngTolerance['on'], links: readonly OperationLink[]): Map<string, string[]> {
  const ops = (REFERENCE_FEATURE_OPERATIONS.machining as Readonly<Record<string, readonly string[]>>)[FEATURE_TYPE_OF[on]] ?? [];
  const linkOf = new Map(links.map((l) => [l.operation, l.capabilityProcess]));
  const out = new Map<string, string[]>();
  for (const op of ops) {
    // An outside diameter is not ground inside or on a surface grinder (machining-need.ts reads the catalog the same way).
    if (on === 'outside_diameter' && (INSIDE_DIAMETER_GRINDING.has(op) || op.includes('Surface Grinder'))) continue;
    const process = linkOf.get(op);
    if (process) out.set(process, [...(out.get(process) ?? []), op]);
  }
  // Finishing operations named before roughing ones: a tolerance is held by the last pass.
  for (const [process, list] of out) out.set(process, [...list].sort((a, b) => Number(/^Rough/.test(a)) - Number(/^Rough/.test(b))));
  return out;
}

const describe = (t: EngTolerance) => (t.category === 'roughness' ? `Ra ${fmt(t.value)} µm` : t.evidence.says);

/**
 * Each tolerance of the facts against `process`. `machined`: the process is a machining process, so a finishing operation is ordinary
 * machining (minor); on another process (a casting, a forging) it is a machining operation the process does not include (major). When no
 * operation on file holds the tolerance either, it is critical.
 */
export function capabilityChecks(facts: EngFacts, process: string | null, ref: CapabilityReference | null, machined: boolean, refMissing: readonly string[] = []): { findings: Omit<DfmFinding, 'id'>[]; checks: DfmCheck[]; missing: MissingInfo[] } {
  const findings: Omit<DfmFinding, 'id'>[] = [];
  const checks: DfmCheck[] = [];
  const missing: MissingInfo[] = [];
  const groups: { check: string; name: string; items: EngTolerance[]; none: string }[] = [
    { check: 'ToleranceCapability', name: 'Tolerances the process holds', items: facts.tolerances.filter((t) => t.category !== 'roughness' && t.category !== 'roughnessRz'), none: 'No tolerance to judge.' },
    { check: 'SurfaceFinishCapability', name: 'Surface finish the process leaves', items: facts.tolerances.filter((t) => t.category === 'roughness' || t.category === 'roughnessRz'), none: 'No surface finish to judge.' },
  ];
  for (const g of groups) {
    const base = { check: g.check, name: g.name, path: facts.path };
    if (!process) { checks.push({ ...base, status: 'not_evaluated', detail: 'No process to judge against.' }); continue; }
    if (!ref) { checks.push({ ...base, status: 'not_evaluated', detail: `The capability tables are not staged: ${refMissing.join('; ') || 'unknown'}.` }); continue; }
    if (g.items.length === 0) { checks.push({ ...base, status: 'not_evaluated', detail: g.none }); continue; }
    let held = 0, short = 0;
    const undecided: string[] = [];
    for (const t of g.items) {
      const verdict = processHolds(process, { category: t.category, value: t.value }, t.sizeMm, ref.capability, ref.iso);
      if (verdict.held === true) { held++; continue; }
      if (verdict.held === null) {
        undecided.push(`${describe(t)}: ${verdict.detail}`);
        // A graded tolerance with no size to grade it by: the size is what is missing (a flatness on a face the drawing gives no size for).
        if (t.sizeMm == null || !(t.sizeMm > 0)) missing.push({ what: `The size of the surface ${describe(t)} is on`, why: verdict.detail, path: facts.path, kind: 'missing', holds: [g.check] });
        continue;
      }
      short++;
      const finishers = [...finishersOf(t.on, ref.links)]
        .map(([capabilityProcess, ops]) => ({ capabilityProcess, ops, v: processHolds(capabilityProcess, { category: t.category, value: t.value }, t.sizeMm, ref.capability, ref.iso) }))
        .filter((x) => x.v.held === true)
        // The coarsest process that still holds it first: the least it takes.
        .sort((a, b) => (bestOf(b.capabilityProcess, t, ref) ?? 0) - (bestOf(a.capabilityProcess, t, ref) ?? 0))
        .slice(0, 3);
      const severity: DfmSeverity = finishers.length === 0 ? 'critical' : machined ? 'minor' : 'major';
      const noun = g.check === 'SurfaceFinishCapability' ? 'finish' : 'tolerance';
      findings.push({
        check: g.check, path: facts.path, severity,
        title: `${t.count > 1 && !/^\d+\s*X\b/i.test(describe(t)) ? `${t.count}X ` : ''}${describe(t)}: finer than ${process} holds`,
        limit: verdict.detail,
        reference: 'tblGtolProcessCapabilities, iso286_standard_tolerances (memory/Machining, memory/Standards)',
        recommendation: finishers.length > 0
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

/** The finest grade (IT) or value a process holds in the tolerance's category: for ordering finishers coarsest first. */
function bestOf(process: string, t: EngTolerance, ref: CapabilityReference): number | null {
  return ref.capability.find((c) => c.process === process && c.category === t.category)?.best ?? null;
}

/** A capability process with the catalog operations that have it, the process's own name said once. */
const named = (process: string, ops: readonly string[]) => {
  const others = ops.filter((op) => op !== process).slice(0, 2);
  return others.length ? `${process} (${others.join(', ')})` : process;
};

/**
 * What to say when no catalog operation for the surface holds the requirement: the capability table's processes that do (they have no
 * operation in the machining catalog for it), or that none in the table does.
 */
function beyondCatalog(t: EngTolerance, ref: CapabilityReference, noun: string): string {
  const processes = [...new Set(ref.capability.filter((c) => c.category === t.category).map((c) => c.process))]
    .filter((p) => processHolds(p, { category: t.category, value: t.value }, t.sizeMm, ref.capability, ref.iso).held === true)
    .sort((a, b) => (bestOf(b, t, ref) ?? 0) - (bestOf(a, t, ref) ?? 0));
  return processes.length
    ? `No machining operation on file finishes it; the capability table holds it by ${processes.slice(0, 3).join(', ')}. Confirm the ${noun} is needed, or plan that process with the shop.`
    : `No process in the capability table holds it. Confirm the ${noun} is needed and open it up, or qualify a special process with the shop.`;
}
