import { HttpException } from '@nestjs/common';

import { QueryCalculatorDto } from '../calculators/dto/calculator.dto';
import { fitToBudget } from '../copilot/copilot.tools';
import { QueryMHRDto } from '../mhr/dto/mhr.dto';
import { QueryProcessesDto } from '../processes/dto/processes.dto';
import { QueryRawMaterialsDto } from '../raw-materials/dto/raw-materials.dto';
import { QueryVendorsDto } from '../vendors/dto/vendor.dto';

import type { CalculatorsServiceV2 } from '../calculators/calculators.service';
import type { MHRService } from '../mhr/mhr.service';
import type { ProcessesService } from '../processes/processes.service';
import type { RawMaterialsService } from '../raw-materials/raw-materials.service';
import type { VendorsService } from '../vendors/vendors.service';
import type Anthropic from '@anthropic-ai/sdk';

/**
 * The tools "Ask" on the intake page answers with: read-only lookups in the organization's Master Data (Raw Materials, HR Rates,
 * Vendors, Process, Calculators). Each one calls the service the Master Data pages call, as the person who asked, so the model
 * sees exactly what that person may see and nothing else. A tool gives a few fields of a few records: enough to answer from,
 * never a whole table. Nothing here writes.
 *
 * Figures (a material's stored price, a machine's hour rate) are given as stored, with their unit and currency, for the model to
 * quote with the record's name. No tool computes a part's cost: that stays with the cost engines.
 */

/** How many records one lookup gives at most: the model is told to narrow the search when there are more. */
export const MAX_ROWS = 12;
const MAX_SEARCH_CHARS = 80;

const search = { type: 'string' as const, description: 'Words to search for. Leave out to list the first records.' };
const limit = { type: 'integer' as const, description: `How many records to return, 1 to ${MAX_ROWS}. Default 8.` };
const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object' as const, properties, required, additionalProperties: false as const });

// Order and text are part of the request's cached prefix: change deliberately.
export const INTAKE_TOOLS: Anthropic.Tool[] = [
  {
    name: 'search_raw_materials',
    description:
      'Raw Materials of this organization\'s Master Data: material name and grade, group and class, density, and the stored cost per kg with its currency (and the stored cost per country where one is kept). Use for any question about which materials or grades exist, what one costs per kg, or its density. Search by name, grade or family ("ABS", "6061", "stainless 304"). `processGroup` keeps to the materials linked to a process group, written exactly as list_processes or the person gives it (for example "Plastic Molding").',
    input_schema: object({ search, processGroup: { type: 'string', description: 'A process group, to keep to its materials.' }, limit }),
  },
  {
    name: 'search_machine_rates',
    description:
      'HR Rates of this organization\'s Master Data: machines with their location, process group, machine class, the machine hour rate in USD per hour, the labour rate in USD per hour, operators and setup time. Use for any question about what a machine or a process costs per hour, or which machines exist in a place. Search by machine name or kind ("injection", "5 axis", "press 300"). `location` is a place as HR Rates has it (for example "India", "USA").',
    input_schema: object({ search, location: { type: 'string', description: 'A location, to keep to its machines.' }, processGroup: { type: 'string', description: 'A process group, to keep to its machines.' }, limit }),
  },
  {
    name: 'search_vendors',
    description:
      'Vendors of this organization\'s Master Data: supplier name and code, city, state and country, type, status, and the processes, industries and certifications recorded for it. Use for any question about which suppliers the organization has, where they are, or who can do a process. Search by name, city, state or supplier code.',
    input_schema: object({ search, country: { type: 'string', description: 'A country, to keep to its vendors.' }, limit }),
  },
  {
    name: 'list_processes',
    description:
      'Process of this organization\'s Master Data: manufacturing processes with their category and description. Use for any question about which processes the platform knows or how one is named. Search by name ("molding", "turning"), or give a `category` to keep to it.',
    input_schema: object({ search, category: { type: 'string', description: 'A process category, to keep to its processes.' }, limit }),
  },
  {
    name: 'search_calculators',
    description:
      'Calculators of this organization\'s Master Data: each calculator\'s name, what it is for, its category and type, and the process groups it serves. Use to find which calculator works out a time or a cost. Give `calculatorId` (an id from an earlier result) to read one calculator in full: its input fields with units and defaults, and its formulas in order.',
    input_schema: object({ search, calculatorId: { type: 'string', description: 'The id of one calculator, to read its fields and formulas.' }, limit }),
  },
];

export interface IntakeToolServices { materials: RawMaterialsService; rates: MHRService; vendors: VendorsService; processes: ProcessesService; calculators: CalculatorsServiceV2 }
export interface IntakeToolCaller { userId: string; accessToken: string }
/** What a lookup gave the model, and one line saying what was looked up, for the person to see. */
export interface IntakeToolOutcome { content: string; isError?: boolean; looked: string }

type Row = Record<string, unknown>;
const text = (value: unknown): string => (typeof value === 'string' ? value.trim().slice(0, MAX_SEARCH_CHARS) : '');
const rowsOf = (value: unknown): number => { const n = Number(value); return Number.isInteger(n) && n >= 1 ? Math.min(n, MAX_ROWS) : 8; };
/** The named fields of a record that hold something: empty ones are left out, so the model is not shown a column of nulls. */
function fields(record: unknown, names: readonly string[]): Row {
  const row = (record ?? {}) as Row;
  return Object.fromEntries(names.flatMap(name => { const value = row[name]; return value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0) ? [] : [[name, value]]; }));
}
/** A list's query as the service takes it: its own query class, holding only what was asked for. */
const query = <T extends object>(Query: new () => T, asked: Partial<T>): T => Object.assign(new Query(), asked);
const said = (words: string, where: string): string => `${words ? `"${words}"` : 'all'}${where ? ` in ${where}` : ''}`;
const found = (shown: number, total: number): string => (total > shown ? `${shown} of ${total} records` : `${shown} ${shown === 1 ? 'record' : 'records'}`);

const MATERIAL = ['id', 'material', 'materialGrade', 'materialGroup', 'materialClass', 'materialType', 'densityKgM3', 'cost', 'currency', 'costUsa', 'costIndia', 'costChina', 'costGermany', 'costMexico', 'scrapFactor'];
const MACHINE = ['id', 'machineName', 'machineDescription', 'location', 'processGroup', 'machineClass', 'mhrUsdPerHour', 'usdLaborRatePerHr', 'usdLhrTotal', 'operators', 'setupTimeHr', 'powerKwhPerHour', 'currency'];
const VENDOR = ['id', 'name', 'supplier_code', 'city', 'state', 'country', 'vendor_type', 'status', 'process', 'industries', 'certifications'];
const PROCESS = ['id', 'processName', 'processCategory', 'description', 'machineType'];
const CALCULATOR = ['id', 'name', 'description', 'calc_category', 'calculator_type', 'process_groups'];

/** Runs one tool call as the person who asked. A lookup that fails is told to the model as an error, so it can say so and go on. */
export class IntakeToolRunner {
  constructor(private readonly services: IntakeToolServices, private readonly caller: IntakeToolCaller) {}

  async run(name: string, rawInput: unknown): Promise<IntakeToolOutcome> {
    const input = (typeof rawInput === 'object' && rawInput !== null ? rawInput : {}) as Row;
    try {
      return await this.lookUp(name, input);
    } catch (error) {
      const why = error instanceof HttpException ? error.message : 'The lookup did not answer.';
      return { content: JSON.stringify({ error: why }), isError: true, looked: `${name}: not read` };
    }
  }

  private async lookUp(name: string, input: Row): Promise<IntakeToolOutcome> {
    const { userId, accessToken } = this.caller;
    const words = text(input.search), take = rowsOf(input.limit);
    if (name === 'search_raw_materials') {
      const processGroup = text(input.processGroup);
      const list = await this.services.materials.findAll(query(QueryRawMaterialsDto, { limit: take, ...(words ? { search: words } : {}), ...(processGroup ? { processGroup } : {}) }), userId, accessToken);
      return {
        content: fitToBudget({ unit: 'cost is per kg in `currency`; costUsa and the other country costs are USD per kg', total: list.total, materials: list.items.map(m => fields(m, MATERIAL)) }),
        looked: `Raw Materials: ${said(words, processGroup)}, ${found(list.items.length, list.total)}`,
      };
    }
    if (name === 'search_machine_rates') {
      const location = text(input.location), processGroup = text(input.processGroup);
      const list = await this.services.rates.findAll(query(QueryMHRDto, { limit: take, ...(words ? { search: words } : {}), ...(location ? { location } : {}), ...(processGroup ? { processGroup } : {}) }), userId, accessToken);
      return {
        content: fitToBudget({ unit: 'mhrUsdPerHour is the machine hour rate in USD per hour; usdLaborRatePerHr and usdLhrTotal are labour rates in USD per hour; setupTimeHr is in hours', total: list.total, machines: list.records.map(m => fields(m, MACHINE)) }),
        looked: `HR Rates: ${said(words, [processGroup, location].filter(Boolean).join(', '))}, ${found(list.records.length, list.total)}`,
      };
    }
    if (name === 'search_vendors') {
      const country = text(input.country);
      const list = await this.services.vendors.findAll(query(QueryVendorsDto, { limit: take, ...(words ? { search: words } : {}), ...(country ? { country } : {}) }), userId, accessToken);
      const vendors: unknown[] = list.vendors;
      return { content: fitToBudget({ total: list.total, vendors: vendors.map(v => fields(v, VENDOR)) }), looked: `Vendors: ${said(words, country)}, ${found(vendors.length, list.total)}` };
    }
    if (name === 'list_processes') {
      const category = text(input.category);
      const list = await this.services.processes.findAll(query(QueryProcessesDto, { limit: take, ...(words ? { search: words } : {}), ...(category ? { category } : {}) }), userId, accessToken);
      return { content: fitToBudget({ total: list.count, processes: list.processes.map(p => fields(p, PROCESS)) }), looked: `Process: ${said(words, category)}, ${found(list.processes.length, list.count)}` };
    }
    if (name === 'search_calculators') {
      const id = text(input.calculatorId);
      if (id) {
        const one = await this.services.calculators.findOne(id, userId, accessToken) as Row;
        return {
          content: fitToBudget({
            calculator: fields(one, CALCULATOR),
            inputs: ((one.fields ?? []) as unknown[]).map(f => fields(f, ['field_name', 'display_label', 'field_type', 'unit', 'default_value'])),
            formulas: ((one.formulas ?? []) as unknown[]).map(f => fields(f, ['formula_name', 'display_label', 'formula_expression', 'output_unit'])),
          }),
          looked: `Calculators: ${text(one.name) || 'one calculator'} in full`,
        };
      }
      const list = await this.services.calculators.findAll(query(QueryCalculatorDto, { limit: take, summary: true, ...(words ? { search: words } : {}) }), userId, accessToken) as { calculators: unknown[]; total: number };
      return { content: fitToBudget({ total: list.total, calculators: list.calculators.map(c => fields(c, CALCULATOR)) }), looked: `Calculators: ${said(words, '')}, ${found(list.calculators.length, list.total)}` };
    }
    return { content: JSON.stringify({ error: `There is no tool called ${name}.` }), isError: true, looked: `${name}: no such lookup` };
  }
}
