import {
  exWorksQuote,
  type ExWorksQuote,
  type QuoteRates,
} from '../../../../common/quote-rates/ex-works-quote';

import { USD_DISPLAY, type CostDisplay } from './core/display-currency';

export type CostColumnKey =
  | 'annualVolume'
  | 'laborTimeSec'
  | 'operationNumber'
  | 'machineName'
  | 'partsPerCycle'
  | 'scrapPct'
  | 'setupTimeMin'
  | 'batchSize'
  | 'machineRate'
  | 'laborRate'
  | 'timingSource'
  | 'setupTimeSource'
  | 'finishMassKg'
  | 'materialComposition'
  | 'utilizationPct'
  | 'materialUnitCost'
  | 'materialCost'
  | 'processCost'
  | 'laborCost'
  | 'directOverhead'
  | 'amortizedBatchSetup'
  | 'logistics'
  | 'tooling'
  | 'otherDirect'
  | 'totalVariable'
  | 'materialOverhead'
  | 'processOverhead'
  | 'rejection'
  | 'sga'
  | 'profit'
  | 'packing'
  | 'pieceCost'
  | 'exWorksQuote'
  | 'capitalInvestment'
  | 'targetCost';

export type CostColumnGroup =
  | 'Manufacturing'
  | 'Process Source'
  | 'Material Info'
  | 'Variable Costs'
  | 'Period Costs'
  | 'Piece Part Cost'
  | 'Quote'
  | 'Capital Costs'
  | 'Cost Targets';
export type CostUnit =
  | 'usd'
  | 'usd_per_kg'
  | 'usd_per_hr'
  | 'minutes'
  | 'seconds'
  | 'kg'
  | 'percent'
  | 'count'
  | 'text';

export interface CostColumn {
  key: CostColumnKey;
  label: string;
  group: CostColumnGroup;
  unit: CostUnit;
  modelled: boolean;
  note?: string;
  basic: boolean;
}

export const COST_COLUMNS: readonly CostColumn[] = [
  {
    key: 'annualVolume',
    label: 'Annual Volume',
    group: 'Manufacturing',
    unit: 'count',
    modelled: true,
    basic: false,
  },
  {
    key: 'laborTimeSec',
    label: 'Labor Time (s)',
    group: 'Manufacturing',
    unit: 'seconds',
    modelled: true,
    basic: false,
    note: 'The cycle time per part of the operation.',
  },
  {
    key: 'finishMassKg',
    label: 'Finish Mass (kg)',
    group: 'Material Info',
    unit: 'kg',
    modelled: true,
    basic: false,
  },
  {
    key: 'materialComposition',
    label: 'Material Composition',
    group: 'Material Info',
    unit: 'text',
    modelled: true,
    basic: false,
  },
  {
    key: 'utilizationPct',
    label: 'Utilization (%)',
    group: 'Material Info',
    unit: 'percent',
    modelled: true,
    basic: false,
  },
  {
    key: 'materialUnitCost',
    label: 'Material Unit Cost (USD/kg)',
    group: 'Material Info',
    unit: 'usd_per_kg',
    modelled: true,
    basic: false,
  },
  {
    key: 'materialCost',
    label: 'Material Cost',
    group: 'Variable Costs',
    unit: 'usd',
    modelled: true,
    basic: true,
  },
  {
    key: 'processCost',
    label: 'Process Cost',
    group: 'Variable Costs',
    unit: 'usd',
    modelled: true,
    basic: true,
    note: "The operation's cost per part less its amortized setup: machine, labour, inspection and yield.",
  },
  {
    key: 'laborCost',
    label: 'Labor',
    group: 'Variable Costs',
    unit: 'usd',
    modelled: true,
    basic: false,
    note: "The operators' cost per part in the cycle (labour rate x operators x cycle time). Shown where the operation's engine states it apart from the machine; empty where it does not yet.",
  },
  {
    key: 'directOverhead',
    label: 'Direct Overhead',
    group: 'Variable Costs',
    unit: 'usd',
    modelled: true,
    basic: false,
    note: "The machine's cost per part in the cycle (machine rate x cycle time). Shown where the operation's engine states it apart from the labour; empty where it does not yet.",
  },
  {
    key: 'amortizedBatchSetup',
    label: 'Amortized Batch Setup',
    group: 'Variable Costs',
    unit: 'usd',
    modelled: true,
    basic: true,
  },
  {
    key: 'logistics',
    label: 'Logistics',
    group: 'Variable Costs',
    unit: 'usd',
    modelled: true,
    basic: false,
  },
  {
    key: 'tooling',
    label: 'Tooling (amortized)',
    group: 'Variable Costs',
    unit: 'usd',
    modelled: true,
    basic: false,
  },
  {
    key: 'otherDirect',
    label: 'Other Direct Costs',
    group: 'Variable Costs',
    unit: 'usd',
    modelled: true,
    basic: false,
    note: 'Procured parts.',
  },
  {
    key: 'totalVariable',
    label: 'Total Variable Costs',
    group: 'Variable Costs',
    unit: 'usd',
    modelled: true,
    basic: false,
  },
  {
    key: 'materialOverhead',
    label: 'Material Overhead',
    group: 'Period Costs',
    unit: 'usd',
    modelled: true,
    basic: false,
    note: "The factory's material overhead rate on the part's material cost. On the part's row; empty when the factory it is made in has no quote rates on file.",
  },
  {
    key: 'processOverhead',
    label: 'Process Overhead',
    group: 'Period Costs',
    unit: 'usd',
    modelled: true,
    basic: false,
    note: "The factory's process overhead rate on the part's process cost with its amortized setup. On the part's row.",
  },
  {
    key: 'rejection',
    label: 'Rejection',
    group: 'Period Costs',
    unit: 'usd',
    modelled: true,
    basic: false,
    note: "The factory's rejection rate on the piece part cost. On the part's row.",
  },
  {
    key: 'sga',
    label: 'SG&A',
    group: 'Period Costs',
    unit: 'usd',
    modelled: true,
    basic: false,
    note: "The factory's SG&A rate on the piece part cost. On the part's row.",
  },
  {
    key: 'profit',
    label: 'Profit',
    group: 'Period Costs',
    unit: 'usd',
    modelled: true,
    basic: false,
    note: "The factory's profit rate on the piece part cost. On the part's row.",
  },
  {
    key: 'packing',
    label: 'Packing',
    group: 'Period Costs',
    unit: 'usd',
    modelled: true,
    basic: false,
    note: "The factory's packing rate on the piece part cost. On the part's row.",
  },
  {
    key: 'pieceCost',
    label: 'Piece Part Cost',
    group: 'Piece Part Cost',
    unit: 'usd',
    modelled: true,
    basic: true,
    note: 'The part cost: the total variable cost. The period costs are added to it in the ex-works quote.',
  },
  {
    key: 'exWorksQuote',
    label: 'Ex-Works Quote',
    group: 'Quote',
    unit: 'usd',
    modelled: true,
    basic: false,
    note: 'The piece part cost plus the period costs, at the quote rates of the factory the part is made in.',
  },
  {
    key: 'capitalInvestment',
    label: 'Total Capital Investments',
    group: 'Capital Costs',
    unit: 'usd',
    modelled: true,
    basic: false,
    note: 'The tooling investment on file.',
  },
  {
    key: 'targetCost',
    label: 'Target Cost',
    group: 'Cost Targets',
    unit: 'usd',
    modelled: false,
    basic: false,
    note: 'Not modelled: no target cost is on file.',
  },
  {
    key: 'operationNumber',
    label: 'Op #',
    group: 'Process Source',
    unit: 'count',
    modelled: true,
    basic: false,
    note: "The operation's number in the route.",
  },
  {
    key: 'machineName',
    label: 'Machine',
    group: 'Process Source',
    unit: 'text',
    modelled: true,
    basic: false,
  },
  {
    key: 'partsPerCycle',
    label: 'Parts per Cycle',
    group: 'Process Source',
    unit: 'count',
    modelled: true,
    basic: false,
  },
  {
    key: 'scrapPct',
    label: 'Scrap (%)',
    group: 'Process Source',
    unit: 'percent',
    modelled: true,
    basic: false,
  },
  {
    key: 'setupTimeMin',
    label: 'Setup Time (min)',
    group: 'Process Source',
    unit: 'minutes',
    modelled: true,
    basic: false,
    note: 'Per batch.',
  },
  {
    key: 'batchSize',
    label: 'Batch Size',
    group: 'Process Source',
    unit: 'count',
    modelled: true,
    basic: false,
    note: 'The batch the setup is spread over.',
  },
  {
    key: 'machineRate',
    label: 'Machine Rate (USD/hr)',
    group: 'Process Source',
    unit: 'usd_per_hr',
    modelled: true,
    basic: false,
  },
  {
    key: 'laborRate',
    label: 'Labor Rate (USD/hr)',
    group: 'Process Source',
    unit: 'usd_per_hr',
    modelled: true,
    basic: false,
  },
  {
    key: 'timingSource',
    label: 'Cycle Time Source',
    group: 'Process Source',
    unit: 'text',
    modelled: true,
    basic: false,
    note: 'Where the cycle time came from; empty when the record does not say.',
  },
  {
    key: 'setupTimeSource',
    label: 'Setup Time Source',
    group: 'Process Source',
    unit: 'text',
    modelled: true,
    basic: false,
    note: 'Where the setup time came from; empty when the record does not say.',
  },
];

export type CostRowKind =
  | 'part'
  | 'material'
  | 'group'
  | 'process'
  | 'phase'
  | 'logistics'
  | 'procured'
  | 'tooling';
export type CostValue = number | string | null;

export type CellEdit =
  | { kind: 'scenario'; field: 'annualVolume' | 'batchSize' }
  | {
      kind: 'calculator';
      calculator: string;
      field: string;
      secondsPerUnit: number;
      fieldSeconds?: number;
    };

export const OWN_VALUE_GROUPS: ReadonlySet<string> = new Set([
  'Machining',
  'Plastic Molding',
]);

export interface CostRow {
  id: string;
  parentId: string | null;
  kind: CostRowKind;
  name: string;
  status: 'ok' | 'attention';
  statusNote?: string;
  note?: string;
  values: Partial<Record<CostColumnKey, CostValue>>;
  edits?: Partial<Record<CostColumnKey, CellEdit>>;
}

function toolingSourceNote(r: ToolingRecord): string | undefined {
  const m = r.catalog_source ? /^([^:]+):([^:]+):([0-9]+)$/.exec(r.catalog_source) : null;
  if (m) return `Priced from ${m[2]} row ${Number(m[3]) + 1} (${m[1]})`;
  return r.is_custom ? 'Custom item, not from the catalog' : undefined;
}

export interface CostTableQuoteRates {
  location: string;
  source: 'organization' | 'default';
  rates: QuoteRates;
}
export type CostTableQuote = CostTableQuoteRates & ExWorksQuote;

export interface CostTable {
  currency: 'USD';
  columns: readonly CostColumn[];
  rows: CostRow[];
  quote: CostTableQuote | null;
  display: CostDisplay;
}

type Num = number | string | null | undefined;
export interface ProcessRecord {
  id: string;
  operation: string | null;
  process_name: string | null;
  process_group: string | null;
  machine_name: string | null;
  cycle_time: Num;
  setup_cost_per_part: Num;
  total_cost_per_part: Num;
  op_nbr: Num;
  created_at: string;
  parts_per_cycle?: Num;
  scrap?: Num;
  setup_time?: Num;
  batch_size?: Num;
  machine_rate?: Num;
  labor_rate?: Num;
  timing_source?: string | null;
  setup_time_source?: string | null;
  machine_cost_per_part?: Num;
  labor_cost_per_part?: Num;
  cycle_phases?: unknown;
  calculator_id?: string | null;
  calculator_name?: string | null;
  calculator_run?: unknown;
}
export interface MaterialRecord {
  id: string;
  material_name: string | null;
  unit_cost: Num;
  net_usage: Num;
  total_cost: Num;
  material_utilization_rate: Num;
}
export interface LogisticsRecord {
  id: string;
  cost_name: string | null;
  total_cost: Num;
}
export interface ProcuredRecord {
  id: string;
  part_name: string | null;
  total_cost: Num;
}
export interface ToolingRecord {
  id: string;
  tooling_type: string | null;
  description: string | null;
  unit_cost: Num;
  quantity: Num;
  total_cost: Num;
  total_tooling_investment: Num;
  is_custom?: boolean | null;
  catalog_source?: string | null;
}

export interface CostTableInput {
  part: { id: string; name: string; annualVolume: number | null };
  processes: ProcessRecord[];
  materials: MaterialRecord[];
  logistics: LogisticsRecord[];
  procured: ProcuredRecord[];
  tooling: ToolingRecord[];
  quote?: CostTableQuoteRates | null;
  display?: CostDisplay;
}

const num = (v: Num): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const SUMMED: readonly CostColumnKey[] = [
  'materialCost',
  'processCost',
  'laborCost',
  'directOverhead',
  'amortizedBatchSetup',
  'logistics',
  'tooling',
  'otherDirect',
  'capitalInvestment',
];

function withTotals(values: CostRow['values']): CostRow['values'] {
  const total = (
    [
      'materialCost',
      'processCost',
      'amortizedBatchSetup',
      'logistics',
      'tooling',
      'otherDirect',
    ] as const
  ).reduce((s, k) => s + (num(values[k]) ?? 0), 0);
  return { ...values, totalVariable: total, pieceCost: total };
}

function ownValueCalculator(p: ProcessRecord): string | null {
  return p.calculator_name && OWN_VALUE_GROUPS.has(p.process_group?.trim() ?? '')
    ? p.calculator_name
    : null;
}

interface TraceStep {
  kind?: unknown;
  fieldName?: unknown;
  unit?: unknown;
  value?: unknown;
}
const traceOf = (run: unknown): TraceStep[] => {
  const trace = (run as { trace?: unknown } | null)?.trace;
  return Array.isArray(trace) ? (trace as TraceStep[]) : [];
};
const SECONDS_PER: Record<string, number> = { s: 1, sec: 1, min: 60 };

function timeFieldEdit(calculator: string, run: unknown, field: string): CellEdit | null {
  const step = [...traceOf(run)].reverse().find((s) => s.fieldName === field);
  const secondsPerUnit =
    SECONDS_PER[
      String(step?.unit ?? '')
        .trim()
        .toLowerCase()
    ];
  if (!secondsPerUnit) return null;
  const value = num(step?.value as Num);
  return {
    kind: 'calculator',
    calculator,
    field,
    secondsPerUnit,
    ...(value !== null ? { fieldSeconds: value * secondsPerUnit } : {}),
  };
}

function cycleField(run: unknown): string | null {
  const step = [...traceOf(run)]
    .reverse()
    .find(
      (s) =>
        s.kind === 'calculated' &&
        (s.fieldName === 'Cycle Time' || s.fieldName === 'Total Time'),
    );
  return typeof step?.fieldName === 'string' ? step.fieldName : null;
}

function phaseRows(p: ProcessRecord): CostRow[] {
  if (!Array.isArray(p.cycle_phases)) return [];
  const calculator = ownValueCalculator(p);
  return p.cycle_phases.flatMap((ph: unknown, i): CostRow[] => {
    const { name, seconds } = (ph ?? {}) as { name?: unknown; seconds?: unknown };
    if (
      typeof name !== 'string' ||
      typeof seconds !== 'number' ||
      !Number.isFinite(seconds)
    )
      return [];
    const edit = calculator ? timeFieldEdit(calculator, p.calculator_run, name) : null;
    return [
      {
        id: `phase:${p.id}:${i}`,
        parentId: `process:${p.id}`,
        kind: 'phase',
        name,
        status: 'ok',
        values: { laborTimeSec: seconds },
        ...(edit ? { edits: { laborTimeSec: edit } } : {}),
      },
    ];
  });
}

function sumOf(children: CostRow[]): CostRow['values'] {
  const out: CostRow['values'] = {};
  for (const key of SUMMED) {
    const present = children
      .map((c) => num(c.values[key]))
      .filter((v): v is number => v !== null);
    if (present.length > 0) out[key] = present.reduce((a, b) => a + b, 0);
  }
  return withTotals(out);
}

export function buildCostTable(input: CostTableInput): CostTable {
  const partId = `part:${input.part.id}`;
  const children: CostRow[] = [];

  const material = input.materials[0];
  for (const m of input.materials) {
    children.push({
      id: `material:${m.id}`,
      parentId: partId,
      kind: 'material',
      name: m.material_name || 'Material',
      status: (num(m.total_cost) ?? 0) > 0 ? 'ok' : 'attention',
      values: withTotals({ materialCost: num(m.total_cost) }),
    });
  }

  const byGroup = new Map<string, ProcessRecord[]>();
  for (const p of [...input.processes].sort(
    (a, b) =>
      (num(a.op_nbr) ?? 1e9) - (num(b.op_nbr) ?? 1e9) ||
      a.created_at.localeCompare(b.created_at),
  )) {
    const g = p.process_group?.trim() || 'Other';
    byGroup.set(g, [...(byGroup.get(g) ?? []), p]);
  }
  for (const [group, records] of byGroup) {
    const groupId = `group:${group}`;
    const rows: CostRow[] = records.map((p) => {
      const total = num(p.total_cost_per_part);
      const setup = num(p.setup_cost_per_part) ?? 0;
      const seconds = num(p.cycle_time);
      const calculator = ownValueCalculator(p);
      const cycleName = calculator ? cycleField(p.calculator_run) : null;
      const cycle =
        calculator && cycleName
          ? timeFieldEdit(calculator, p.calculator_run, cycleName)
          : null;
      return {
        id: `process:${p.id}`,
        parentId: groupId,
        kind: 'process',
        name: p.operation || p.process_name || 'Process',
        status: (total ?? 0) > 0 ? 'ok' : 'attention',
        ...((total ?? 0) > 0 ? {} : { statusNote: 'This operation carries no cost.' }),
        values: withTotals({
          processCost: total === null ? null : total - setup,
          laborCost: num(p.labor_cost_per_part),
          directOverhead: num(p.machine_cost_per_part),
          amortizedBatchSetup: num(p.setup_cost_per_part),
          ...(seconds !== null ? { laborTimeSec: seconds } : {}),
          operationNumber: num(p.op_nbr),
          machineName: p.machine_name || null,
          partsPerCycle: num(p.parts_per_cycle),
          scrapPct: num(p.scrap),
          setupTimeMin: num(p.setup_time),
          batchSize: num(p.batch_size),
          machineRate: num(p.machine_rate),
          laborRate: num(p.labor_rate),
          timingSource: p.timing_source || null,
          setupTimeSource: p.setup_time_source || null,
        }),
        edits: {
          batchSize: { kind: 'scenario', field: 'batchSize' },
          ...(cycle && seconds !== null ? { laborTimeSec: cycle } : {}),
        },
      };
    });
    children.push({
      id: groupId,
      parentId: partId,
      kind: 'group',
      name: group,
      status: rows.some((r) => r.status === 'attention') ? 'attention' : 'ok',
      values: sumOf(rows),
    });
    records.forEach((p, i) => {
      children.push(rows[i]!, ...phaseRows(p));
    });
  }

  for (const r of input.logistics) {
    children.push({
      id: `logistics:${r.id}`,
      parentId: partId,
      kind: 'logistics',
      name: r.cost_name || 'Packaging & logistics',
      status: 'ok',
      values: withTotals({ logistics: num(r.total_cost) }),
    });
  }
  for (const r of input.procured) {
    children.push({
      id: `procured:${r.id}`,
      parentId: partId,
      kind: 'procured',
      name: r.part_name || 'Procured part',
      status: 'ok',
      values: withTotals({ otherDirect: num(r.total_cost) }),
    });
  }
  for (const r of input.tooling) {
    const investment =
      num(r.total_tooling_investment) ??
      ((num(r.unit_cost) ?? 0) * (num(r.quantity) ?? 1) || null);
    children.push({
      id: `tooling:${r.id}`,
      parentId: partId,
      kind: 'tooling',
      name: r.description || r.tooling_type || 'Tooling',
      status: 'ok',
      ...(toolingSourceNote(r) ? { note: toolingSourceNote(r)! } : {}),
      values: withTotals({ tooling: num(r.total_cost), capitalInvestment: investment }),
    });
  }

  const leaves = children.filter((c) => c.kind !== 'group' && c.kind !== 'phase');
  const partValues = sumOf(leaves);
  const quote: CostTableQuote | null =
    input.quote && leaves.length > 0
      ? {
          ...input.quote,
          ...exWorksQuote(
            {
              material: num(partValues.materialCost) ?? 0,
              process:
                (num(partValues.processCost) ?? 0) +
                (num(partValues.amortizedBatchSetup) ?? 0),
              partCost: num(partValues.pieceCost) ?? 0,
            },
            input.quote.rates,
          ),
        }
      : null;
  const part: CostRow = {
    id: partId,
    parentId: null,
    kind: 'part',
    name: input.part.name,
    status:
      leaves.length === 0 || leaves.some((r) => r.status === 'attention')
        ? 'attention'
        : 'ok',
    ...(leaves.length === 0 ? { statusNote: 'No cost has been applied yet.' } : {}),
    edits: { annualVolume: { kind: 'scenario', field: 'annualVolume' } },
    values: {
      ...partValues,
      ...(quote
        ? {
            ...Object.fromEntries(quote.lines.map((line) => [line.key, line.amount])),
            exWorksQuote: quote.total,
          }
        : {}),
      annualVolume: input.part.annualVolume,
      ...(material
        ? {
            finishMassKg: num(material.net_usage),
            materialComposition: material.material_name,
            utilizationPct: num(material.material_utilization_rate),
            materialUnitCost: num(material.unit_cost),
          }
        : {}),
    },
  };

  return {
    currency: 'USD',
    columns: COST_COLUMNS,
    rows: [part, ...children],
    quote,
    display: input.display ?? USD_DISPLAY,
  };
}
