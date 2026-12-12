import { HttpException } from '@nestjs/common';
import type Anthropic from '@anthropic-ai/sdk';
import type { BomItemCostingService } from '../bom-items/bom-item-costing.service';
import { modelData, modelText } from '../../common/ai/model-text';
import { timesInWords } from '../../common/ai/time-units';
import { MAX_PREFERENCE_CHARS, MAX_PROPOSAL_ENTRIES, type CopilotMemoryService, type MemoryProposal } from './copilot-memory.service';
import {
  GET_BLANK_COMPARISON, GET_INSPECTION_PLAN, GET_MEASURED_TIMES, PART_READ_DESCRIPTIONS, blankComparisonForModel, inspectionGroups, inspectionPlanForModel, measuredTimesForModel, setupsOf,
} from './part-reads';
import type { BOMItemResponseDto } from '../bom-items/dto/bom-item-response.dto';
import type { CostSummaryResponseDto, ProcessLineCost } from '../bom-items/dto/cost-breakdown.dto';
import type { RouteComparisonResponseDto } from '../bom-items/dto/route-comparison.dto';
import type { BomItemCostDto, CostAggregationService } from '../costing/cost-aggregation.service';
import { exWorksQuote, quoteForModel, type QuoteBases } from '../../common/quote-rates/ex-works-quote';
import type { FactoryQuoteRates, QuoteRatesService } from '../../common/quote-rates/quote-rates.service';
import { costGapsOf } from '../bom-items/costing/shared/core/cost-gaps';
import type { BlankCostComparison } from '../bom-items/costing/near-net/near-net-blank';
import type { BlankModelService } from '../bom-items/services/blank-model.service';
import type { TimeActualsService } from '../bom-items/services/time-actuals.service';
import type { InspectionPlanService } from '../inspection-plan/inspection-plan.service';

/** Hard ceiling on one tool result. Past this, lists are halved and `truncated` is set, never cut mid-JSON. */
export const TOOL_RESULT_MAX_CHARS = 12_000;
const WARNING_MAX_CHARS = 400;
const MAX_WARNINGS = 15;
const DETAIL_FIELD_MAX_CHARS = 3_000;
export const MAX_WHAT_IF_SCENARIOS = 4;

const NO_INPUT = { type: 'object' as const, properties: {}, additionalProperties: false as const };

// Order and text are part of the cached prompt prefix: change deliberately.
export const COPILOT_TOOLS: Anthropic.Tool[] = [
  {
    name: 'get_saved_quote',
    description:
      'The quote the engineer has saved for this part, i.e. the figures the Cost Guide shows: material records, each saved process line (operation, machine, machine and labour rate, the cycle time used and where it came from, setup, batch and location it was saved at, cost per part), tooling, packaging, procured parts and the manufacturing total in USD. It ends with exWorksQuote, the final quote: that manufacturing total as the part cost, plus material overhead, process overhead, rejection, SG&A, profit and packing at the quote rates of the factory being viewed, each with its rate and the amount it is a percentage of. Use this first for any question about what the part costs or is quoted at; it is the number the user is looking at.',
    input_schema: NO_INPUT,
  },
  {
    name: 'get_cost_summary',
    description:
      'The part\'s quote as the platform computed it: material, every process line (index, machine, setup/run/total cost, cycle time, rate source, physicsGap, confidence), totals, currency, costStatus, missingInputs, warnings and the resolved batch size / location / production life with where each came from. Use for any cost question.',
    input_schema: NO_INPUT,
  },
  {
    name: 'get_process_line_detail',
    description:
      'Everything behind ONE process line of the cost summary: calculation trace, per-feature breakdown, machine selection reasoning, lookup rows used. lineIndex is the "index" of a line returned by get_cost_summary.',
    input_schema: {
      type: 'object',
      properties: { lineIndex: { type: 'integer', minimum: 0, description: 'index of the line in get_cost_summary' } },
      required: ['lineIndex'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_route_comparison',
    description:
      'The alternative manufacturing routes the platform costed for this part (route label, family, feasibility, data gaps, totals, cycle times, setups, badges, warnings) and which one it recommends. `setups` is how many times the part is clamped on the route; a route over two machines gives each machine with the setups it takes (setupsByMachine). Use for "which route / why this process" questions, how many setups a route takes, and how one machine compares with another (a 5 axis mill against a 3 axis mill with a 4 axis mill).',
    input_schema: NO_INPUT,
  },
  {
    name: 'get_part_features',
    description:
      'The manufacturing features recognised on the CAD model: for each group its type (SimpleHole, StraightBend, ComplexHole, Blank, Lance, ...), variant, size, how many occurrences, and the catalog operation it maps to, plus the DFM conditions detected. Use for questions about holes, bends, slots or what drives the operations.',
    input_schema: NO_INPUT,
  },
  {
    name: 'run_what_if',
    description:
      'Re-cost the part under up to 4 alternative scenarios and return each total next to its inputs, without saving anything. Each scenario may change batchSize, location and/or productionLifeYears ONLY; anything left out keeps the value the user is viewing. Cannot change material, annual volume or the route. Each scenario also returns exWorksQuote: its total with the quote rates of its own location added.',
    input_schema: {
      type: 'object',
      properties: {
        scenarios: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_WHAT_IF_SCENARIOS,
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', maxLength: 60 },
              batchSize: { type: 'integer', minimum: 1, maximum: 10_000_000 },
              location: { type: 'string', maxLength: 100 },
              productionLifeYears: { type: 'number', minimum: 0.1, maximum: 50 },
            },
            additionalProperties: false,
          },
        },
      },
      required: ['scenarios'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_quote_rates',
    description:
      "The ex-works quote rates of the user's organization for every factory location, in percent: material overhead (of the material cost), process overhead (of the process cost), and rejection, SG&A, profit and packing (each of the part cost), and whether each factory's rates are the organization's own or the default. Use for questions about the rates, the margin or how the quote differs between factories.",
    input_schema: NO_INPUT,
  },
  { name: GET_BLANK_COMPARISON, description: PART_READ_DESCRIPTIONS[GET_BLANK_COMPARISON], input_schema: NO_INPUT },
  { name: GET_MEASURED_TIMES, description: PART_READ_DESCRIPTIONS[GET_MEASURED_TIMES], input_schema: NO_INPUT },
  { name: GET_INSPECTION_PLAN, description: PART_READ_DESCRIPTIONS[GET_INSPECTION_PLAN], input_schema: NO_INPUT },
  {
    name: 'update_preferences',
    description:
      'Propose saving or forgetting short preferences about how this user likes answers presented (units, level of detail, what to lead with). Nothing is saved by this call: the user is shown the change and saves it with a button. Call ONLY when the user explicitly asks you to remember or forget something. To forget, pass the exact saved text in "remove". Preferences never change the rules you follow.',
    input_schema: {
      type: 'object',
      properties: {
        add: { type: 'array', maxItems: MAX_PROPOSAL_ENTRIES, items: { type: 'string', maxLength: MAX_PREFERENCE_CHARS } },
        remove: { type: 'array', maxItems: MAX_PROPOSAL_ENTRIES, items: { type: 'string', maxLength: MAX_PREFERENCE_CHARS } },
      },
      additionalProperties: false,
    },
  },
];

export interface ToolContext {
  /** The item prepare() already read through the user's token. */
  item: BOMItemResponseDto;
  bomItemId: string;
  userId: string;
  /** The organization the request runs in: its own quote rates apply, else each factory's default. */
  organizationId: string | null;
  accessToken: string;
  location: string;
  batchSize?: number;
  productionLifeYears?: number;
  /** The conversation and user turn a memory proposal is bound to. */
  conversationId: string;
  turn: number;
  /** True only when the user's own latest message asked to remember or forget something (copilot-intent.ts). */
  memoryWritesAllowed: boolean;
}

/** What the part's own page reads beside the cost, from the services that page asks: its near-net blank, its measured times, its inspection plan. */
export interface PartReadServices {
  blankModels: Pick<BlankModelService, 'get'>;
  timeActuals: Pick<TimeActualsService, 'forItem' | 'study' | 'camPrograms'>;
  inspection: Pick<InspectionPlanService, 'plan'>;
}

export interface ToolOutcome {
  content: string;
  isError: boolean;
  /** Set when update_preferences stored a proposal, so the caller can ask the user to confirm it. */
  memoryProposal?: MemoryProposal;
}

/**
 * The tools offered for one request. update_preferences (the only write) is
 * offered only when the user's latest message asked for it; otherwise the
 * model never sees it. Its position last keeps the read tools' prefix stable.
 */
export function copilotTools(memoryWritesAllowed: boolean): Anthropic.Tool[] {
  return memoryWritesAllowed ? COPILOT_TOOLS : COPILOT_TOOLS.filter((t) => t.name !== 'update_preferences');
}

/** A value too large to embed is replaced by an explicit, valid-JSON marker instead of being cut mid-structure. */
function clipField(value: unknown, n = DETAIL_FIELD_MAX_CHARS): unknown {
  if (value === undefined || value === null) return value;
  const json = JSON.stringify(value);
  return json.length <= n ? value : { truncated: true, preview: json.slice(0, n) };
}

/**
 * Every tool result the model reads goes through here: database text (part
 * names, materials, machine names, warnings) is made plain one-line text
 * (common/ai/model-text), then the result is kept under TOOL_RESULT_MAX_CHARS
 * by halving the longest top-level list until it fits. Every time in it is written by the time rule (common/ai/time-units). The model is told
 * (`truncated: true`) when that happened.
 */
export function fitToBudget(result: Record<string, unknown>): string {
  let out = timesInWords(modelData(result)) as Record<string, unknown>;
  for (let i = 0; i < 20; i++) {
    const json = JSON.stringify(out);
    if (json.length <= TOOL_RESULT_MAX_CHARS) return json;
    const longest = Object.entries(out)
      .filter(([, v]) => Array.isArray(v) && v.length > 1)
      .sort(([, a], [, b]) => (b as unknown[]).length - (a as unknown[]).length)[0];
    if (!longest) break;
    const [key, list] = longest;
    out = { ...out, [key]: (list as unknown[]).slice(0, Math.ceil((list as unknown[]).length / 2)), truncated: true };
  }
  return JSON.stringify({ truncated: true, error: 'result too large to return' });
}

function compactWarnings(warnings: string[] | undefined): string[] {
  return (warnings ?? []).slice(0, MAX_WARNINGS).map((w) => modelText(w, WARNING_MAX_CHARS));
}

function compactLine(line: ProcessLineCost, index: number) {
  return {
    index,
    process: line.process,
    operation: line.operation,
    machineName: line.machineName,
    setupCost: line.setupCost,
    runCost: line.runCost,
    totalCost: line.totalCost,
    cycleTimeMin: line.cycleTimeMin,
    setupTimeMin: line.setupTimeMin,
    rateSource: line.rateSource,
    physicsGap: clipField(line.physicsGap, 600),
    confidence: line.confidence,
  };
}

/**
 * The Cost Guide's own rule (lib/costing/stored-process-lines.ts, mirrored here
 * because frontend and backend are separate builds): a saved row keeps its
 * machine and rates, setup is re-amortised over the batch being viewed, and the
 * cycle time is the engine's current one for the same machine class and
 * operation when there is one, because a saved cycle goes stale as geometry
 * logic improves. Without a live match the saved cycle is used.
 */
export function compactSavedQuote(
  q: BomItemCostDto,
  liveLines: readonly ProcessLineCost[],
  batchSize: number | undefined,
  location: string,
): Record<string, unknown> {
  const processLines = q.processLines.map((p) => {
    const batch = Math.max(batchSize ?? p.batchSize, 1);
    const sameClass = p.machineClass ? liveLines.filter((l) => l.machineClass === p.machineClass) : [];
    const op = (p.operation ?? '').trim().toLowerCase();
    const live = sameClass.find((l) => l.process.trim().toLowerCase() === op) ?? (sameClass.length === 1 ? sameClass[0] : undefined);
    const cycleSec = live ? live.cycleTimeMin * 60 : p.cycleTimeSec;
    const heads = Math.max(p.heads, 1);
    const setupPerPart = ((p.setupTimeMin / 60) * (p.machineRate + p.laborRate * Math.max(p.setupManning, 1))) / batch;
    const cyclePerPart = ((cycleSec / 3600) * (p.machineRate + p.laborRate * heads)) / Math.max(p.partsPerCycle, 1);
    return {
      op: p.opNbr,
      operation: p.operation,
      processGroup: p.processGroup,
      machine: p.machineName,
      machineRatePerHr: p.machineRate,
      labourRatePerHr: p.laborRate,
      cycleSec,
      cycleSource: live ? 'engine_current' : 'saved',
      savedCycleSec: p.cycleTimeSec,
      setupMin: p.setupTimeMin,
      savedAtBatch: p.batchSize,
      savedAtLocation: p.location,
      locationDiffersFromView: Boolean(p.location && p.location !== location),
      setupCostPerPart: setupPerPart,
      cycleCostPerPart: cyclePerPart,
      totalCostPerPart: (setupPerPart + cyclePerPart) * (1 + p.scrap / 100),
    };
  });
  const processCost = processLines.reduce((sum, l) => sum + l.totalCostPerPart, 0);
  return {
    currency: 'USD',
    batchSize: batchSize ?? 'as saved on each line',
    materials: q.materialLines.map((m) => ({
      name: m.materialName,
      unitCostPerKg: m.unitCost,
      grossUsageKg: m.grossUsage,
      netUsageKg: m.netUsage,
      utilisationPct: m.materialUtilizationRate,
      scrapPct: m.scrap,
      overheadPct: m.overhead,
      reclaimValue: m.reclaimValue,
      totalCost: m.totalCost,
    })),
    rawMaterialCost: q.rawMaterialCost,
    processCost,
    toolingCost: q.toolingCost,
    packagingCost: q.packagingCost,
    procuredPartCost: q.procuredPartCost,
    manufacturingCost: q.rawMaterialCost + processCost + q.toolingCost + q.packagingCost + q.procuredPartCost,
    processLines,
  };
}

export function compactCostSummary(cs: CostSummaryResponseDto): Record<string, unknown> {
  return {
    currency: cs.currency,
    family: cs.family,
    costStatus: cs.costStatus,
    scenarioReady: cs.scenarioReady,
    missingInputs: cs.missingInputs,
    incompleteProcesses: cs.incompleteProcesses,
    materialGrade: cs.materialGrade,
    materialCost: cs.materialCost,
    grossWeightKg: cs.grossWeightKg,
    totalProcessCost: cs.totalProcessCost,
    totalCost: cs.totalCost,
    batchSize: cs.batchSize,
    ...setupsOf(cs),
    // Set when the part is machined from its near-net blank (a forging or a casting): get_blank_comparison gives it against stock.
    ...(cs.nearNetBlank ? { machinedFromItsBlank: cs.nearNetBlank.fileName ?? true } : {}),
    resolvedInputs: cs.resolvedInputs,
    drawingCadConsistency: clipField(cs.drawingCadConsistency, 1_500),
    // What the quote leaves uncosted, not every engine note on where a figure came from (user decision 2026-12-09).
    costGaps: compactWarnings(cs.costGaps ?? costGapsOf(cs)),
    lines: (cs.processLines ?? []).map(compactLine),
  };
}

export function compactLineDetail(line: ProcessLineCost, index: number): Record<string, unknown> {
  return {
    index,
    process: line.process,
    operation: line.operation,
    machineClass: line.machineClass,
    machineName: line.machineName,
    hourlyRate: line.hourlyRate,
    rateSource: line.rateSource,
    labourRate: line.labourRate,
    labourRateSource: line.labourRateSource,
    operators: line.operators,
    setupTimeSource: line.setupTimeSource,
    physicsGap: clipField(line.physicsGap),
    confidence: line.confidence,
    capabilityConfidence: line.capabilityConfidence,
    machineSelection: clipField(line.machineSelection),
    featureBreakdown: clipField(line.featureBreakdown),
    lookupMatches: clipField(line.lookupMatches),
    calculationTrace: clipField(line.calculationTrace),
  };
}

export function compactRouteComparison(rc: RouteComparisonResponseDto): Record<string, unknown> {
  return {
    currency: rc.currency,
    recommendedRouteId: rc.recommendedRouteId,
    batchSize: rc.batchSize,
    materialGrade: rc.materialGrade,
    materialCost: rc.materialCost,
    resolvedInputs: rc.resolvedInputs,
    comparisonWarnings: compactWarnings(rc.comparisonWarnings),
    routes: (rc.routes ?? []).map((r) => ({
      routeId: r.routeId,
      routeLabel: r.routeLabel,
      processFamily: r.processFamily,
      isFeasible: r.isFeasible,
      autoRoutable: r.autoRoutable,
      dataComplete: r.dataComplete,
      dataGaps: r.dataGaps,
      producesBlank: r.producesBlank,
      toolingVolumeNote: r.toolingVolumeNote,
      totalProcessCost: r.totalProcessCost,
      totalCost: r.totalCost,
      cycleTimes: r.cycleTimes,
      ...setupsOf(r),
      badges: r.badges,
      costGaps: compactWarnings(costGapsOf(r)).slice(0, 5),
      machineCapabilityWarnings: compactWarnings(r.machineCapabilityWarnings).slice(0, 5),
    })),
  };
}

interface RawFeature {
  id?: string;
  feature_type?: string;
  variant?: string;
  diameter_mm?: number;
  radius_mm?: number;
  canonical_operation?: string;
  occurrences?: unknown[];
}

export function compactFeatures(item: BOMItemResponseDto): Record<string, unknown> {
  const fg = (item.featureGraph ?? {}) as {
    feature_graph_v2?: { features?: RawFeature[]; conditions?: unknown };
    summary?: { bendCount?: number; holeCount?: number; slotCount?: number };
  };
  const v2 = fg.feature_graph_v2;
  if (!v2?.features) return { error: 'No CAD feature analysis is stored for this part yet.' };
  return {
    summary: { bendCount: fg.summary?.bendCount, holeCount: fg.summary?.holeCount, slotCount: fg.summary?.slotCount },
    features: v2.features.map((f) => ({
      id: f.id,
      type: f.feature_type,
      variant: f.variant,
      occurrences: f.occurrences?.length ?? 0,
      diameterMm: f.diameter_mm,
      radiusMm: f.radius_mm,
      canonicalOperation: f.canonical_operation,
    })),
    conditions: clipField(v2.conditions, 2_000),
  };
}

interface WhatIfScenario {
  label?: string;
  batchSize?: number;
  location?: string;
  productionLifeYears?: number;
}

/** The tool schema is advisory to the model; the limits are enforced here. */
export function parseScenarios(input: unknown): WhatIfScenario[] | string {
  const list = (input as { scenarios?: unknown } | null)?.scenarios;
  if (!Array.isArray(list) || list.length < 1 || list.length > MAX_WHAT_IF_SCENARIOS) {
    return `scenarios must be a list of 1 to ${MAX_WHAT_IF_SCENARIOS}`;
  }
  const out: WhatIfScenario[] = [];
  for (const raw of list) {
    const s = raw as Record<string, unknown>;
    if (!s || typeof s !== 'object') return 'each scenario must be an object';
    const unknownKey = Object.keys(s).find((k) => !['label', 'batchSize', 'location', 'productionLifeYears'].includes(k));
    if (unknownKey) return `scenario field "${unknownKey}" is not supported (only batchSize, location, productionLifeYears)`;
    const { batchSize, productionLifeYears, location, label } = s;
    if (batchSize !== undefined && !(Number.isInteger(batchSize) && (batchSize as number) >= 1 && (batchSize as number) <= 10_000_000)) return 'batchSize must be an integer from 1 to 10,000,000';
    if (productionLifeYears !== undefined && !(typeof productionLifeYears === 'number' && productionLifeYears >= 0.1 && productionLifeYears <= 50)) return 'productionLifeYears must be a number from 0.1 to 50';
    if (location !== undefined && !(typeof location === 'string' && location.length >= 1 && location.length <= 100)) return 'location must be a string of 1 to 100 characters';
    if (label !== undefined && !(typeof label === 'string' && label.length <= 60)) return 'label must be at most 60 characters';
    out.push(s as WhatIfScenario);
  }
  return out;
}

/** Only HTTP errors below 500 carry a message that is safe to show the model; anything else is an internal failure. */
function toolErrorMessage(err: unknown): string {
  if (err instanceof HttpException && err.getStatus() < 500) {
    return err.getStatus() === 404 ? 'This part was not found or you do not have access to it.' : err.message;
  }
  return 'The platform could not compute this result right now.';
}

const RESULT_CACHE_TTL_MS = 45_000;
const RESULT_CACHE_MAX_ENTRIES = 50;

/**
 * Short-lived cache of the platform's slow cost computations. The key must carry
 * the user (row-level security decides what each user sees) and every costing
 * input. A cost edited within the TTL is not reflected until it expires; that
 * bounded staleness is what makes follow-up questions fast. Failures are never
 * cached, and concurrent callers share one in-flight computation.
 */
export class ResultCache {
  private readonly entries = new Map<string, { at: number; value: Promise<unknown> }>();

  constructor(private readonly ttlMs = RESULT_CACHE_TTL_MS, private readonly maxEntries = RESULT_CACHE_MAX_ENTRIES) {}

  get<T>(key: string, compute: () => Promise<T>): Promise<T> {
    const hit = this.entries.get(key);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.value as Promise<T>;
    const value = compute();
    this.entries.delete(key);
    this.entries.set(key, { at: Date.now(), value });
    value.catch(() => {
      if (this.entries.get(key)?.value === value) this.entries.delete(key);
    });
    while (this.entries.size > this.maxEntries) this.entries.delete(this.entries.keys().next().value as string);
    return value;
  }
}

/**
 * One instance per chat request: the cost summary and route comparison are
 * computed at most once per request however many times the model asks, and
 * every call goes through the user's own token (RLS decides what is visible).
 */
export class CopilotToolRunner {
  private costSummary?: Promise<CostSummaryResponseDto>;
  private routeComparison?: Promise<RouteComparisonResponseDto>;
  private factoryRates?: Promise<FactoryQuoteRates[]>;

  constructor(
    private readonly ctx: ToolContext,
    private readonly costing: BomItemCostingService,
    private readonly memory: CopilotMemoryService,
    private readonly costAggregation: CostAggregationService,
    private readonly results: ResultCache,
    private readonly quoteRates: QuoteRatesService,
    private readonly reads: PartReadServices,
  ) {}

  async run(name: string, input: unknown): Promise<ToolOutcome> {
    if (name === 'update_preferences') return this.updatePreferences(input);
    try {
      return { content: await this.dispatch(name, input), isError: false };
    } catch (err) {
      return { content: JSON.stringify(modelData({ error: toolErrorMessage(err) })), isError: true };
    }
  }

  private async dispatch(name: string, input: unknown): Promise<string> {
    switch (name) {
      case 'get_saved_quote':
      {
        const [saved, routes] = await Promise.all([
          this.costAggregation.computeBomItemCost(this.ctx.bomItemId, this.ctx.accessToken),
          this.getRouteComparison(),
        ]);
        const live = routes.routes.flatMap((r) => r.processLines ?? []);
        const quote = compactSavedQuote(saved, live, this.ctx.batchSize, this.ctx.location);
        const bases = { material: Number(quote['rawMaterialCost']), process: Number(quote['processCost']), partCost: Number(quote['manufacturingCost']) };
        return fitToBudget({ ...quote, exWorksQuote: await this.exWorksQuote(bases, this.ctx.location) });
      }
      case 'get_quote_rates':
        return fitToBudget({
          unit: 'percent; material overhead is of the material cost, process overhead of the process cost, the others of the part cost',
          viewedFactory: this.ctx.location,
          factories: (await this.rates()).map((f) => ({ factory: f.location, ratesAre: f.source === 'organization' ? "the organization's own" : 'the default', ...f.rates })),
        });
      case 'get_cost_summary':
        return fitToBudget(compactCostSummary(await this.getCostSummary()));
      case 'get_process_line_detail': {
        const lineIndex = (input as { lineIndex?: unknown } | null)?.lineIndex;
        if (typeof lineIndex !== 'number' || !Number.isInteger(lineIndex) || lineIndex < 0) {
          return JSON.stringify({ error: 'lineIndex must be a non-negative integer from get_cost_summary' });
        }
        const lines = (await this.getCostSummary()).processLines ?? [];
        const line = lines[lineIndex];
        if (!line) return JSON.stringify({ error: `no process line ${lineIndex}; the part has ${lines.length} lines` });
        return fitToBudget(compactLineDetail(line, lineIndex));
      }
      case 'get_route_comparison':
        return fitToBudget(compactRouteComparison(await this.getRouteComparison()));
      case 'get_part_features':
        return fitToBudget(compactFeatures(this.ctx.item));
      case 'run_what_if':
        return this.runWhatIf(input);
      case GET_BLANK_COMPARISON: {
        // Both sides are priced with the inputs being viewed; figures are numbers in the comparison's own currency, as every tool's here.
        const [comparison, attached] = await Promise.all([this.getBlankComparison(), this.reads.blankModels.get(this.ctx.bomItemId, this.ctx.userId, this.ctx.accessToken)]);
        return fitToBudget(blankComparisonForModel(comparison, attached, (value) => value));
      }
      case GET_MEASURED_TIMES: {
        // The study is of every measured part: when it cannot be read, the part's own times are still told.
        // So are its CAM programs' times: when those cannot be read, it is told as a part with none.
        const [part, study, cam] = await Promise.all([
          this.reads.timeActuals.forItem(this.ctx.bomItemId, this.ctx.accessToken), this.reads.timeActuals.study(this.ctx.accessToken).catch(() => null),
          this.reads.timeActuals.camPrograms(this.ctx.bomItemId, this.ctx.accessToken).catch(() => []),
        ]);
        return fitToBudget(measuredTimesForModel(part, study, cam));
      }
      case GET_INSPECTION_PLAN: {
        const plan = await this.reads.inspection.plan(this.ctx.bomItemId, this.ctx.accessToken);
        return fitToBudget(inspectionPlanForModel(plan, inspectionGroups(plan)));
      }
      default:
        return JSON.stringify({ error: `unknown tool ${name}` });
    }
  }

  /**
   * Proposes a memory change; writes nothing. Refused unless the user's own
   * latest message asked to remember or forget something: the tool is not even
   * offered otherwise, and this check holds if a model emits it anyway. The
   * change is saved only when the user presses Save on the confirmation
   * (POST /copilot/memory/proposals/:id/confirm).
   */
  private async updatePreferences(input: unknown): Promise<ToolOutcome> {
    const error = (message: string): ToolOutcome => ({ content: JSON.stringify({ error: message }), isError: true });
    if (!this.ctx.memoryWritesAllowed) {
      return error('update_preferences is only available when the user asks to remember or forget something');
    }
    const { add = [], remove = [] } = (input ?? {}) as { add?: unknown; remove?: unknown };
    const strings = (v: unknown) => Array.isArray(v) && v.length <= MAX_PROPOSAL_ENTRIES && v.every((s) => typeof s === 'string');
    if (!strings(add) || !strings(remove) || (add as string[]).length + (remove as string[]).length === 0) {
      return error(`add and remove must each be up to ${MAX_PROPOSAL_ENTRIES} strings, and at least one is required`);
    }
    try {
      const { userId, accessToken, conversationId, turn } = this.ctx;
      const proposal = await this.memory.propose(userId, accessToken, conversationId, turn, add as string[], remove as string[]);
      return {
        content: JSON.stringify({
          status: 'awaiting_user_confirmation',
          add: proposal.add,
          remove: proposal.remove,
          note: 'Nothing is saved yet. The user is shown this change with Save and Dismiss buttons; tell them to press Save to keep it.',
        }),
        isError: false,
        memoryProposal: proposal,
      };
    } catch (err) {
      if (err instanceof HttpException && err.getStatus() < 500) return error(err.message);
      return error('Saved preferences are unavailable right now.');
    }
  }

  /** Each scenario goes through the same cost-summary resolver the UI uses; nothing is persisted. One failing scenario does not hide the others. */
  private async runWhatIf(input: unknown): Promise<string> {
    const scenarios = parseScenarios(input);
    if (typeof scenarios === 'string') return JSON.stringify({ error: scenarios });
    const { bomItemId, userId, accessToken } = this.ctx;
    const results = await Promise.all(
      scenarios.map(async (sc, i) => {
        const label = sc.label ?? `scenario ${i + 1}`;
        try {
          const cs = await this.costing.getCostSummary(
            bomItemId,
            userId,
            accessToken,
            sc.batchSize ?? this.ctx.batchSize,
            sc.location ?? this.ctx.location,
            sc.productionLifeYears ?? this.ctx.productionLifeYears,
          );
          return {
            label,
            resolvedInputs: cs.resolvedInputs,
            currency: cs.currency,
            costStatus: cs.costStatus,
            missingInputs: cs.missingInputs,
            materialCost: cs.materialCost,
            totalProcessCost: cs.totalProcessCost,
            totalCost: cs.totalCost,
            exWorksQuote: await this.exWorksQuote({ material: cs.materialCost, process: cs.totalProcessCost, partCost: cs.totalCost }, sc.location ?? this.ctx.location),
            costGapCount: (cs.costGaps ?? costGapsOf(cs)).length,
          };
        } catch (err) {
          return { label, error: toolErrorMessage(err) };
        }
      }),
    );
    return fitToBudget({ scenarios: results });
  }

  /** The organization's effective quote rates for every factory, read once per request. */
  private rates(): Promise<FactoryQuoteRates[]> {
    this.factoryRates ??= this.quoteRates.list(this.ctx.accessToken, this.ctx.organizationId);
    return this.factoryRates;
  }

  /** The ex-works quote of the given totals at one factory's rates, as a tool result states it; says so when that factory has no rates on file. */
  private async exWorksQuote(bases: QuoteBases, location: string): Promise<Record<string, unknown>> {
    const factory = (await this.rates()).find((f) => f.location === location);
    if (!factory) return { unavailable: `No quote rates are on file for the factory "${location}", so there is no ex-works quote.` };
    return quoteForModel({ ...exWorksQuote(bases, factory.rates), location: factory.location, source: factory.source }, (amount) => amount);
  }

  private getCostSummary(): Promise<CostSummaryResponseDto> {
    const { bomItemId, userId, accessToken, batchSize, location, productionLifeYears } = this.ctx;
    this.costSummary ??= this.results.get(
      `cost|${userId}|${bomItemId}|${batchSize}|${location}|${productionLifeYears}`,
      () => this.costing.getCostSummary(bomItemId, userId, accessToken, batchSize, location, productionLifeYears),
    );
    return this.costSummary;
  }

  private getBlankComparison(): Promise<BlankCostComparison> {
    const { bomItemId, userId, accessToken, batchSize, location, productionLifeYears } = this.ctx;
    return this.results.get(
      ['blank', userId, bomItemId, batchSize, location, productionLifeYears].join('|'),
      () => this.costing.blankCostComparison(bomItemId, userId, accessToken, batchSize, location, productionLifeYears),
    );
  }

  private getRouteComparison(): Promise<RouteComparisonResponseDto> {
    const { bomItemId, userId, accessToken, batchSize, location, productionLifeYears } = this.ctx;
    this.routeComparison ??= this.results.get(
      `route|${userId}|${bomItemId}|${batchSize}|${location}|${productionLifeYears}`,
      () => this.costing.getRouteComparison(bomItemId, userId, accessToken, batchSize, location, productionLifeYears),
    );
    return this.routeComparison;
  }
}
