import type { CostAnalytics, CostElement } from "@/lib/api/cost-analytics";

import { COST_ELEMENTS } from "./cost-analytics";

/** The project fields the dashboard compares against: its name and its target BOM cost. */
export interface ProjectTargetInput {
  id: string;
  name: string;
  targetBomCost?: number | null | undefined;
  targetBomCostCurrency?: string | null | undefined;
}

export type TargetState = "set" | "none" | "unconverted";

export interface ProjectBomCost { id: string; name: string; parts: number; costed: number; unitCost: number; annualSpend: number }

export interface ProjectCostRow {
  id: string;
  name: string;
  parts: number;
  costed: number;
  /** Should-cost of one of each part in the project's BOMs, in the analytics currency. */
  unitCost: number;
  annualSpend: number;
  elements: Record<CostElement, number>;
  boms: ProjectBomCost[];
  /** The project's target BOM cost in the analytics currency; null when none is set or it cannot be converted. */
  target: number | null;
  targetState: TargetState;
  /** The target's own currency, when it is set. */
  targetCurrency: string | null;
  /** Target less should-cost: positive is headroom, negative is over target. */
  gap: number | null;
  /** The gap as a share of the target. */
  gapShare: number | null;
}

export interface ProjectCostSummary {
  rows: ProjectCostRow[];
  shouldCost: number;
  annualSpend: number;
  /** Of the projects with a target in a comparable currency. */
  targeted: number;
  target: number | null;
  shouldCostOfTargeted: number | null;
  gap: number | null;
  gapShare: number | null;
  overTarget: number;
  withoutTarget: number;
  targetUnconverted: number;
}

const emptyElements = (): Record<CostElement, number> =>
  Object.fromEntries(COST_ELEMENTS.map((k) => [k, 0])) as Record<CostElement, number>;

/**
 * A project's target in the analytics currency. Rates come from the analytics answer (`fxRates`, "1 unit of the key =
 * this many of `currency`"); a target in a currency with no rate there is left out rather than guessed.
 */
function targetIn(a: CostAnalytics, p: ProjectTargetInput): { target: number | null; state: TargetState; currency: string | null } {
  const amount = Number(p.targetBomCost);
  if (!Number.isFinite(amount) || amount <= 0) return { target: null, state: "none", currency: null };
  const given = p.targetBomCostCurrency?.trim().toUpperCase();
  const currency = given !== undefined && given.length > 0 ? given : a.currency;   // a blank currency means the workspace's
  if (currency === a.currency) return { target: amount, state: "set", currency };
  const rate = a.fxRates[currency];
  return rate && Number.isFinite(rate) && rate > 0
    ? { target: amount * rate, state: "set", currency }
    : { target: null, state: "unconverted", currency };
}

/**
 * Each project's should-cost, from the saved cost records the analytics endpoint totals per BOM (so a project shows its cost even
 * while one part's cached total is out of date), set beside the project's target BOM cost. Projects with neither a costed BOM nor a
 * target are left out. The costliest project comes first.
 */
export function projectCosts(a: CostAnalytics, projects: readonly ProjectTargetInput[]): ProjectCostSummary {
  const byId = new Map<string, ProjectCostRow>();
  const names = new Map(projects.map((p) => [p.id, p]));
  const row = (id: string, name: string): ProjectCostRow => {
    let r = byId.get(id);
    if (!r) {
      const project = names.get(id);
      const t = project ? targetIn(a, project) : { target: null, state: "none" as const, currency: null };
      r = {
        id, name: project?.name ?? name, parts: 0, costed: 0, unitCost: 0, annualSpend: 0, elements: emptyElements(), boms: [],
        target: t.target, targetState: t.state, targetCurrency: t.currency, gap: null, gapShare: null,
      };
      byId.set(id, r);
    }
    return r;
  };

  for (const b of a.boms) {
    if (!b.projectId) continue;
    const r = row(b.projectId, b.projectName ?? "Unnamed project");
    r.parts += b.parts;
    r.costed += b.costed;
    r.unitCost += b.unitCost;
    r.annualSpend += b.annualSpend;
    for (const k of COST_ELEMENTS) r.elements[k] += b.elements[k];
    r.boms.push({ id: b.id, name: b.name, parts: b.parts, costed: b.costed, unitCost: b.unitCost, annualSpend: b.annualSpend });
  }
  for (const p of projects) if (Number(p.targetBomCost) > 0) row(p.id, p.name);

  const rows = [...byId.values()];
  for (const r of rows) {
    r.boms.sort((x, y) => y.unitCost - x.unitCost);
    if (r.target != null && r.costed > 0) {
      r.gap = r.target - r.unitCost;
      r.gapShare = r.gap / r.target;
    }
  }
  rows.sort((x, y) => y.unitCost - x.unitCost || x.name.localeCompare(y.name));

  const compared = rows.filter((r) => r.gap != null);
  const target = compared.length ? compared.reduce((s, r) => s + (r.target ?? 0), 0) : null;
  const shouldCostOfTargeted = compared.length ? compared.reduce((s, r) => s + r.unitCost, 0) : null;
  const gap = target != null && shouldCostOfTargeted != null ? target - shouldCostOfTargeted : null;
  return {
    rows,
    shouldCost: rows.reduce((s, r) => s + r.unitCost, 0),
    annualSpend: rows.reduce((s, r) => s + r.annualSpend, 0),
    targeted: compared.length,
    target,
    shouldCostOfTargeted,
    gap,
    gapShare: gap != null && target ? gap / target : null,
    overTarget: compared.filter((r) => (r.gap ?? 0) < 0).length,
    withoutTarget: rows.filter((r) => r.costed > 0 && r.targetState === "none").length,
    targetUnconverted: rows.filter((r) => r.targetState === "unconverted").length,
  };
}

/** The workspace's savings in one figure, as the dashboard's Cost Savings tile reads it; nothing is shown that the user has not entered. */
export type SavingsFigure =
  /** Target BOM cost less should-cost, over the projects with a target: positive is headroom, negative is over target. */
  | { kind: "target"; amount: number; share: number | null; projects: number }
  /** A year's ask prices above should-cost, over the parts that have an ask price. */
  | { kind: "ask"; amount: number; parts: number }
  /** Neither a target nor an ask price yet: the should-cost of one set, to show what there is. */
  | { kind: "none"; shouldCost: number };

export function savingsFigure(a: CostAnalytics, s: ProjectCostSummary): SavingsFigure {
  if (s.gap != null) return { kind: "target", amount: s.gap, share: s.gapShare, projects: s.targeted };
  if (a.savings.parts > 0) return { kind: "ask", amount: a.savings.opportunityAnnual, parts: a.savings.partsAboveShouldCost };
  return { kind: "none", shouldCost: s.shouldCost };
}
