// What the compact Manufacturing Intelligence panel beside a chat shows, from the part's applied cost table (GET /bom-items/:id/cost-table)
// and the part itself. Pure. Every figure is one the cost engines stored: nothing is computed here but the sum of an operation's two
// stored parts (its process cost and its amortized setup), which is its cost per part as the full page shows it.
import type { CostRow, CostTable } from "@/lib/costing/cost-table";

type Value = number | string | null | undefined;
const num = (value: Value): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const words = (value: Value): string => (typeof value === "string" ? value.trim() : "");

export interface MiniSplit { key: "material" | "process" | "setup" | "tooling" | "logistics" | "other"; label: string; value: number }
export interface MiniOperation {
  id: string;
  name: string;
  /** The process group the operation belongs to. */
  group: string;
  machine: string;
  cycleSec: number | null;
  /** One cycle of the machine, where it makes several parts and so is not the time per part (a mold of several cavities). Else null. */
  machineCycleSec: number | null;
  /** Per part: the operation's process cost and its amortized setup. Null when the record states neither. */
  cost: number | null;
  /** Why the row needs a look ("This operation carries no cost."), or null. */
  attention: string | null;
  /** The parts of its cycle, as its calculator gave them. */
  phases: { name: string; seconds: number }[];
}
export interface MiniMaterial { id: string; name: string; cost: number | null }
export interface MiniTooling { id: string; name: string; perPart: number | null; investment: number | null; note: string | null }
export interface MiniMi {
  name: string;
  /** The piece part cost. Null: no cost has been applied. */
  total: number | null;
  /** The parts of the total that are not zero, in the order a cost is read. */
  split: MiniSplit[];
  materials: MiniMaterial[];
  materialUnitCost: number | null;
  finishMassKg: number | null;
  operations: MiniOperation[];
  tooling: MiniTooling[];
  investment: number | null;
  /** Why the part needs a look ("No cost has been applied yet."), or null. */
  attention: string | null;
}

const SPLIT: readonly { key: MiniSplit["key"]; column: string; label: string }[] = [
  { key: "material", column: "materialCost", label: "Material" },
  { key: "process", column: "processCost", label: "Process" },
  { key: "setup", column: "amortizedBatchSetup", label: "Setup" },
  { key: "tooling", column: "tooling", label: "Tooling" },
  { key: "logistics", column: "logistics", label: "Logistics" },
  { key: "other", column: "otherDirect", label: "Procured" },
];

/** One cycle of the operation's machine as its calculator stored it, when that is not the operation's time per part. */
function machineCycle(row: CostRow, perPart: number | null): number | null {
  const cell = row.edits?.laborTimeSec;
  const own = cell?.kind === "calculator" ? cell.fieldSeconds ?? null : null;
  return own !== null && perPart !== null && Math.abs(own - perPart) > 1e-6 * Math.max(1, perPart) ? own : null;
}

/** The panel's content from the stored cost table. Null while there is no table (still loading, or the part is gone). */
export function miniMiFrom(table: CostTable | null | undefined): MiniMi | null {
  const part = table?.rows.find(r => r.kind === "part");
  if (!table || !part) return null;
  const children = new Map<string, CostRow[]>();
  for (const row of table.rows) if (row.parentId) children.set(row.parentId, [...(children.get(row.parentId) ?? []), row]);
  const groupOf = new Map(table.rows.filter(r => r.kind === "group").flatMap(g => (children.get(g.id) ?? []).map(p => [p.id, g.name] as const)));
  const total = num(part.values.pieceCost);
  const costed = table.rows.some(r => r.kind !== "part" && r.kind !== "group" && r.kind !== "phase");
  return {
    name: part.name,
    total: costed ? total : null,
    split: SPLIT.flatMap(({ key, column, label }) => { const value = num(part.values[column]); return value !== null && value !== 0 ? [{ key, label, value }] : []; }),
    materials: table.rows.filter(r => r.kind === "material").map(r => ({ id: r.id, name: r.name, cost: num(r.values.materialCost) })),
    materialUnitCost: num(part.values.materialUnitCost),
    finishMassKg: num(part.values.finishMassKg),
    operations: table.rows.filter(r => r.kind === "process").map(r => {
      const process = num(r.values.processCost), setup = num(r.values.amortizedBatchSetup), cycleSec = num(r.values.laborTimeSec);
      return {
        id: r.id, name: r.name, group: groupOf.get(r.id) ?? "", machine: words(r.values.machineName), cycleSec, machineCycleSec: machineCycle(r, cycleSec),
        cost: process === null && setup === null ? null : (process ?? 0) + (setup ?? 0),
        attention: r.status === "attention" ? r.statusNote ?? "This operation needs a look." : null,
        phases: (children.get(r.id) ?? []).flatMap(ph => { const seconds = num(ph.values.laborTimeSec); return ph.kind === "phase" && seconds !== null ? [{ name: ph.name, seconds }] : []; }),
      };
    }),
    tooling: table.rows.filter(r => r.kind === "tooling").map(r => ({ id: r.id, name: r.name, perPart: num(r.values.tooling), investment: num(r.values.capitalInvestment), note: r.note ?? null })),
    investment: num(part.values.capitalInvestment),
    attention: part.status === "attention" ? part.statusNote ?? null : null,
  };
}

/** The part's own fields the panel reads: all are inputs a cost was applied with. */
export interface MiniItem {
  materialGrade?: string | null | undefined;
  annualVolume?: number | null | undefined;
  scenarioOverrides?: Record<string, unknown> | null | undefined;
  /** What the cost engine resolves each input to (the server's own resolver): the number used when none was set by hand. */
  resolvedCostingInputs?: { batchSize?: number | null; productionLifeYears?: number | null } | null | undefined;
}
export interface MiniInput { label: string; value: string }

/**
 * The inputs the cost was applied with, in words. A batch size or production life never set by hand is the number the engine
 * resolves it to (the batch size from the quantity a year), as the full page shows it; only when there is none does it say so.
 */
export function miniInputs(item: MiniItem): MiniInput[] {
  const set = item.scenarioOverrides ?? {};
  const text = (key: string): string => (typeof set[key] === "string" ? (set[key]).trim() : "");
  const count = (key: string): number | null => num(set[key] as Value);
  const resolved = item.resolvedCostingInputs ?? {};
  const life = count("productionLifeYears") ?? num(resolved.productionLifeYears);
  const batch = count("batchSize") ?? num(resolved.batchSize);
  return [
    { label: "Material", value: (item.materialGrade ?? "").trim() || "Not chosen" },
    { label: "Process", value: text("processGroup") || "Not chosen" },
    { label: "Made in", value: text("location") || "Not chosen" },
    { label: "Quantity a year", value: item.annualVolume != null ? item.annualVolume.toLocaleString("en-US") : "Not stated" },
    { label: "Production life", value: life !== null ? `${life} ${life === 1 ? "year" : "years"}` : "Engine's own" },
    { label: "Batch size", value: batch !== null ? batch.toLocaleString("en-US") : "From the quantity" },
  ];
}

/** The revision of the applied cost (it rises with every Apply): a new one reads the stored cost again. 0 before any Apply. */
export function appliedRevision(item: MiniItem | null | undefined): number {
  const applied = item?.scenarioOverrides?.appliedScenario;
  const revision = typeof applied === "object" && applied !== null ? (applied as { revision?: unknown }).revision : null;
  return typeof revision === "number" && Number.isFinite(revision) ? revision : 0;
}

/** Money as the panel writes it: two decimals from a dollar up, three below it, where two would round a real cost to nothing. */
export function money(value: number | null): string {
  if (value === null) return "—";
  const digits = Math.abs(value) >= 1 || value === 0 ? 2 : 3;
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

/** A cycle time in words: seconds below two minutes, else minutes. */
export function cycle(seconds: number | null): string {
  if (seconds === null) return "—";
  return seconds < 120 ? `${seconds.toLocaleString("en-US", { maximumFractionDigits: 1 })} s` : `${(seconds / 60).toLocaleString("en-US", { maximumFractionDigits: 1 })} min`;
}
