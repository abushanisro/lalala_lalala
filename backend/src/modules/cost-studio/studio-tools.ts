import { HttpException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate, type ValidationError } from 'class-validator';

import { CHANGE_SETTINGS, appliedRevision, type CostChange } from './cost-change';
import { CostChangeBodyDto } from './dto/cost-change.dto';
import { MAX_CHANGES_PER_TURN, numbersIn, ungrounded } from './studio-turn';
import { CalculatorFieldOverridesService } from '../bom-items/services/calculator-field-overrides.service';
import { fitToBudget } from '../copilot/copilot.tools';
import { INTAKE_TOOLS, type IntakeToolRunner } from '../drawing-readings/intake-tools';
import { QueryRawMaterialsDto } from '../raw-materials/dto/raw-materials.dto';

import type { CostChangeResult, CostChangeService } from './cost-change.service';
import type { DatabaseService } from '../../common/database/database.service';
import type { BOMItemsService } from '../bom-items/bom-items.service';
import type { CostTableService } from '../bom-items/services/cost-table.service';
import type { RawMaterialsService } from '../raw-materials/raw-materials.service';
import type Anthropic from '@anthropic-ai/sdk';

/**
 * The tools of the chat beside a part. Reads call the services the pages call, as the person who is chatting. The one write tool,
 * change_cost_inputs, holds inputs only (no cost, price or rate) and goes through CostChangeService: a checkpoint, the owning
 * services, one Apply. ask_person ends the turn with a question for the person.
 */

/** The Master Data lookups of the intake's "Ask" that help here (the vendors are not part of a cost's inputs). */
const LOOKUPS = ['search_raw_materials', 'search_machine_rates', 'search_calculators', 'list_processes'];
const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object' as const, properties, required, additionalProperties: false as const });

// Order and text are part of the request's cached prefix: change deliberately.
export const STUDIO_TOOLS: Anthropic.Tool[] = [
  {
    name: 'get_part',
    description:
      "The part as it is costed now: its name, process, material grade, where it is made, the quantity a year, the production life, the batch size, the revision of its applied cost, the settings that can be changed with their values, and the part's own calculator values. Call it before any change, and to answer what the part is costed with.",
    input_schema: object({}),
  },
  {
    name: 'get_applied_cost',
    description:
      "The part's applied cost as the cost engines stored it, in USD: the cost per part and what it is made of, each operation with its machine, cycle time in seconds and cost per part, the material, and each tool with its investment and its cost per part. The only source of cost figures you may state.",
    input_schema: object({}),
  },
  ...INTAKE_TOOLS.filter(tool => LOOKUPS.includes(tool.name)),
  {
    name: 'change_cost_inputs',
    description:
      "Change inputs of the part's cost and have the cost engines compute it again (one costing per call; everything asked for goes in one call). It holds inputs only: a cost, a price, a rate or a cycle time cannot be set. A number must be one the person wrote or one a record states. A material grade must be written exactly as Raw Materials writes it. The result gives the cost per part before and after, as stored. The change can be undone by the person.",
    input_schema: object({
      reason: { type: 'string', description: "Why, in the person's own words (3 to 300 characters)." },
      scenario: object({
        materialGrade: { type: 'string', description: 'The material grade, exactly as Raw Materials writes it.' },
        annualVolume: { type: 'number', description: 'How many are made in a year.' },
        productionLifeYears: { type: 'number', description: 'For how many years it is made (0.1 to 100).' },
        batchSize: { type: ['integer', 'null'], description: 'A whole number fixes the batch size; null returns it to the one derived from the quantity a year.' },
        location: { type: 'string', description: 'Where the part is made, as get_part writes places.' },
      }),
      settings: {
        type: 'array', description: 'Process settings to set. null returns one to the engine\'s own.',
        items: object({ key: { type: 'string', enum: [...CHANGE_SETTINGS] }, value: { type: ['number', 'string', 'boolean', 'null'] } }, ['key', 'value']),
      },
      calculatorInputs: {
        type: 'array', description: "The part's own value for a field of a stored calculator (for example the cooling time of an injection cycle). null returns the field to its calculator.",
        items: object({ calculator: { type: 'string' }, field: { type: 'string' }, value: { type: ['number', 'null'] } }, ['calculator', 'field', 'value']),
      },
    }, ['reason']),
  },
  {
    name: 'ask_person',
    description: 'Ask the person one question when something they must decide is not said (a number, which grade, which field). Up to five short options. It ends your turn: their answer comes as the next message.',
    input_schema: object({ question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } } }, ['question', 'options']),
  },
];

export interface StudioToolServices { bomItems: BOMItemsService; costTables: CostTableService; changes: CostChangeService; database: DatabaseService; materials: RawMaterialsService; lookups: IntakeToolRunner }
export interface StudioToolCaller { userId: string; organizationId: string; accessToken: string }

/** What a tool gave the model, and what the page is told of it: a line of progress, and a change or a question when there is one. */
export interface StudioToolOutcome {
  content: string;
  isError?: boolean;
  /** One line for the page, said while the tool runs. */
  title: string;
  /** What it found or did, said when it is done. */
  detail?: string;
  change?: CostChangeResult & { summary: string };
  question?: { text: string; options: string[] };
}

type Row = Record<string, unknown>;

/**
 * Money as the preview beside the chat writes it: two decimals from a dollar up, three below it. Tool results carry money as this
 * text, so the model quotes what the person sees and never rounds a figure itself. Null for no figure.
 */
export function usd(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const digits = Math.abs(n) >= 1 || n === 0 ? 2 : 3;
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}
const moneyOf = <T extends object>(totals: T): Record<keyof T, string | null> => Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, usd(value)])) as Record<keyof T, string | null>;
const words = (value: unknown, max = 300): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const refusal = (title: string, why: string): StudioToolOutcome => ({ content: JSON.stringify({ applied: false, error: why }), isError: true, title, detail: why });

export const TOOL_TITLES: Record<string, string> = {
  get_part: 'Reading the part', get_applied_cost: 'Reading the applied cost', search_raw_materials: 'Looking up Raw Materials', search_machine_rates: 'Looking up HR Rates',
  search_calculators: 'Looking up Calculators', list_processes: 'Looking up Process', change_cost_inputs: 'Changing the cost inputs', ask_person: 'Asking you',
};

/** Runs the tool calls of one turn for one part, as the person who is chatting. */
export class StudioToolRunner {
  /** The numbers the person wrote in their message and the records read in this turn state: what a change's numbers must come from. */
  private readonly given: number[];
  private changes = 0;

  constructor(private readonly bomItemId: string, private readonly services: StudioToolServices, private readonly caller: StudioToolCaller, personSaid: string) {
    this.given = numbersIn(personSaid);
  }

  async run(name: string, rawInput: unknown): Promise<StudioToolOutcome> {
    const input = (typeof rawInput === 'object' && rawInput !== null ? rawInput : {}) as Row;
    const title = TOOL_TITLES[name] ?? name;
    try {
      const outcome = await this.call(name, input, title);
      if (!outcome.isError && name !== 'change_cost_inputs' && name !== 'ask_person') this.given.push(...numbersIn(outcome.content));
      return outcome;
    } catch (error) {
      const why = error instanceof HttpException ? messageOf(error) : 'It did not answer.';
      return refusal(title, why);
    }
  }

  private async call(name: string, input: Row, title: string): Promise<StudioToolOutcome> {
    const { userId, accessToken } = this.caller;
    if (name === 'get_part') {
      const item = await this.services.bomItems.findOne(this.bomItemId, userId, accessToken) as unknown as Row & { scenarioOverrides?: Row | null };
      const set = item.scenarioOverrides ?? {};
      const own = await CalculatorFieldOverridesService.rows(this.services.database.getUserClient(accessToken), this.bomItemId);
      return {
        title, detail: words(item['name'], 120),
        content: fitToBudget({
          name: item['name'], partNumber: item['partNumber'], process: set['processGroup'] ?? null, materialGrade: item['materialGrade'] ?? null, madeIn: set['location'] ?? null,
          quantityAYear: item['annualVolume'] ?? null, productionLifeYears: set['productionLifeYears'] ?? null, batchSize: set['batchSize'] ?? null,
          appliedRevision: appliedRevision(set),
          settings: Object.fromEntries(CHANGE_SETTINGS.map(key => [key, set[key] ?? null])),
          ownCalculatorValues: own.map(r => ({ calculator: r.calculator_name, field: r.field_name, value: Number(r.value), reason: r.reason })),
        }),
      };
    }
    if (name === 'get_applied_cost') {
      const table = await this.services.costTables.forItem(this.bomItemId, accessToken);
      const rows = table.rows.filter(r => r.kind !== 'group').map(r => ({
        kind: r.kind, name: r.name,
        ...Object.fromEntries(Object.entries({
          costPerPart: r.kind === 'phase' ? null : usd(r.values.pieceCost), material: r.kind === 'part' ? usd(r.values.materialCost) : null, process: r.kind === 'part' ? usd(r.values.processCost) : null,
          setup: usd(r.values.amortizedBatchSetup), toolingPerPart: usd(r.values.tooling), toolingInvestment: usd(r.values.capitalInvestment), cycleSeconds: r.values.laborTimeSec,
          machine: r.values.machineName, machineRatePerHour: usd(r.values.machineRate), partsPerCycle: r.values.partsPerCycle, quantityAYear: r.values.annualVolume,
          massKg: r.values.finishMassKg, materialPerKg: usd(r.values.materialUnitCost),
        }).filter(([, value]) => value !== null && value !== undefined && value !== '')),
        ...(r.status === 'attention' && r.statusNote ? { note: r.statusNote } : {}),
      }));
      return { title, detail: `${rows.filter(r => r.kind === 'process').length} operations`, content: fitToBudget({ currency: 'USD', unit: 'every cost is per part unless it says investment or per hour or per kg', rows }) };
    }
    if (LOOKUPS.includes(name)) {
      const looked = await this.services.lookups.run(name, input);
      return { title, detail: looked.looked, content: looked.content, ...(looked.isError ? { isError: true } : {}) };
    }
    if (name === 'ask_person') {
      const text = words(input['question']), options = (Array.isArray(input['options']) ? input['options'] : []).map(o => words(o, 120)).filter(o => o !== '').slice(0, 5);
      if (text === '') return refusal(title, 'A question needs its words.');
      return { title, detail: text, content: JSON.stringify({ asked: true }), question: { text, options } };
    }
    if (name === 'change_cost_inputs') return this.change(input, title);
    return refusal(title, `There is no tool called ${name}.`);
  }

  private async change(input: Row, title: string): Promise<StudioToolOutcome> {
    if (this.changes >= MAX_CHANGES_PER_TURN) return refusal(title, `At most ${MAX_CHANGES_PER_TURN} changes are made in one turn. Tell the person what was done and ask before going on.`);
    // The same checks as the route: only the fields a change has, each a value of its kind. A cost field does not exist.
    const change = plainToInstance(CostChangeBodyDto, input);
    const problems = await validate(change, { whitelist: true, forbidNonWhitelisted: true });
    if (problems.length > 0) return refusal(title, `The change is not one that can be made: ${reasonsOf(problems).slice(0, 4).join('; ')}.`);
    const invented = ungrounded(change as CostChange, this.given);
    if (invented.length > 0) {
      return refusal(title, `${invented.map(i => `${i.value} for ${i.what}`).join(', ')}: not a number the person wrote or a record states. Ask the person for it with ask_person.`);
    }
    const grade = change.scenario?.materialGrade;
    if (grade !== undefined) {
      const exact = await this.gradeAsWritten(grade);
      if ('error' in exact) return refusal(title, exact.error);
      (change.scenario as { materialGrade?: string }).materialGrade = exact.grade;
    }
    this.changes++;
    const result = await this.services.changes.change(this.bomItemId, change as CostChange, { userId: this.caller.userId, organizationId: this.caller.organizationId, token: this.caller.accessToken });
    return {
      title, detail: `Applied (revision ${result.revision})`,
      content: JSON.stringify({
        applied: true, currency: 'USD', costPerPartBefore: moneyOf(result.before), costPerPartAfter: moneyOf(result.after),
        changedRows: result.rows.map(r => ({ kind: r.kind, name: r.name, before: usd(r.before), after: usd(r.after) })), warnings: result.warnings,
      }),
      change: { ...result, summary: change.reason },
    };
  }

  /** The grade in Raw Materials' own spelling, or what to tell the model when there is none of that name. */
  private async gradeAsWritten(grade: string): Promise<{ grade: string } | { error: string }> {
    const list = await this.services.materials.findAll(Object.assign(new QueryRawMaterialsDto(), { search: grade, limit: 12 }), this.caller.userId, this.caller.accessToken);
    const names = [...new Set(list.items.map(m => words((m as unknown as Row)['material'])))].filter(Boolean);
    const exact = names.find(n => n.toLowerCase() === grade.trim().toLowerCase());
    if (exact) return { grade: exact };
    return { error: names.length > 0 ? `Raw Materials has no grade written "${grade}". Close ones: ${names.slice(0, 6).join('; ')}. Use one exactly as written, or ask the person which.` : `Raw Materials has no grade like "${grade}". Search it with search_raw_materials.` };
  }
}

/** Why a change is not valid, each reason with the field it is about ("scenario.toolingCost: property toolingCost should not exist"). */
function reasonsOf(problems: readonly ValidationError[], path = ''): string[] {
  return problems.flatMap(problem => {
    const at = path ? `${path}.${problem.property}` : problem.property;
    return [...Object.values(problem.constraints ?? {}).map(reason => `${at}: ${reason}`), ...reasonsOf(problem.children ?? [], at)];
  });
}

/** The message of a refused request, in the service's own words. */
function messageOf(error: HttpException): string {
  const response = error.getResponse();
  if (typeof response === 'object' && response !== null) {
    const { message, code } = response as { message?: unknown; code?: unknown };
    const said = Array.isArray(message) ? message.join('; ') : typeof message === 'string' ? message : error.message;
    return typeof code === 'string' ? `${said} (${code})` : said;
  }
  return error.message;
}
