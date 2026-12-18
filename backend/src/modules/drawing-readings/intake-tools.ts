import { HttpException } from '@nestjs/common';

import { costedProcessGroups } from '../bom-items/costing/shared/core/part-family-process-group';
import { QueryCalculatorDto } from '../calculators/dto/calculator.dto';
import { fitToBudget } from '../copilot/copilot.tools';
import { QueryMHRDto } from '../mhr/dto/mhr.dto';
import { catalogueEntries, searchCatalogue } from '../processes/process-catalogue-search';
import { QueryRawMaterialsDto } from '../raw-materials/dto/raw-materials.dto';
import { QueryVendorsDto } from '../vendors/dto/vendor.dto';

import type { BOMItemsService } from '../bom-items/bom-items.service';
import type { BOMsService } from '../boms/boms.service';
import type { CalculatorsServiceV2 } from '../calculators/calculators.service';
import type { MHRService } from '../mhr/mhr.service';
import type { ProcessesService } from '../processes/processes.service';
import type { RawMaterialsService } from '../raw-materials/raw-materials.service';
import type { VendorsService } from '../vendors/vendors.service';
import type Anthropic from '@anthropic-ai/sdk';

export const MAX_ROWS = 12;
const MAX_SEARCH_CHARS = 80;

const search = {
  type: 'string' as const,
  description: 'Words to search for. Leave out to list the first records.',
};
const limit = {
  type: 'integer' as const,
  description: `How many records to return, 1 to ${MAX_ROWS}. Default 8.`,
};
const object = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object' as const,
  properties,
  required,
  additionalProperties: false as const,
});

export const INTAKE_TOOLS: Anthropic.Tool[] = [
  {
    name: 'search_raw_materials',
    description:
      'Raw Materials of this organization\'s Master Data: material name and grade, group and class, density, and the stored cost per kg with its currency (and the stored cost per country where one is kept). Use for any question about which materials or grades exist, what one costs per kg, or its density. Search by name, grade or family ("ABS", "6061", "stainless 304"). `processGroup` keeps to the materials linked to a process group, written exactly as list_processes or the person gives it (for example "Plastic Molding").',
    input_schema: object({
      search,
      processGroup: {
        type: 'string',
        description: 'A process group, to keep to its materials.',
      },
      limit,
    }),
  },
  {
    name: 'search_machine_rates',
    description:
      'HR Rates of this organization\'s Master Data: machines with their location, process group, machine class, the machine hour rate in USD per hour, the labour rate in USD per hour, operators and setup time. Use for any question about what a machine or a process costs per hour, or which machines exist in a place. Search by machine name or kind ("injection", "5 axis", "press 300"). `location` is a place as HR Rates has it (for example "India", "USA").',
    input_schema: object({
      search,
      location: { type: 'string', description: 'A location, to keep to its machines.' },
      processGroup: {
        type: 'string',
        description: 'A process group, to keep to its machines.',
      },
      limit,
    }),
  },
  {
    name: 'search_vendors',
    description:
      "Vendors of this organization's Master Data: supplier name and code, city, state and country, type, status, and the processes, industries and certifications recorded for it. Use for any question about which suppliers the organization has, where they are, or who can do a process. Search by name, city, state or supplier code.",
    input_schema: object({
      search,
      country: { type: 'string', description: 'A country, to keep to its vendors.' },
      limit,
    }),
  },
  {
    name: 'list_processes',
    description:
      'Process of this organization\'s Master Data: the process catalogue, every process with its process group and whether it is modelled (a calculator works out its time or cost). Use for any question about which processes the platform knows, what one is called here, or whether a process someone names exists. Search by words ("molding", "vacuum casting"); a process must hold every word. When none does, the answer says so and what each word is in by itself: read that note before you say a process is or is not there. Give a `processGroup` to keep to one group; with no words its processes are listed.',
    input_schema: object({
      search,
      processGroup: {
        type: 'string',
        description: 'A process group, to keep to its processes.',
      },
      limit,
    }),
  },
  {
    name: 'search_calculators',
    description:
      "Calculators of this organization's Master Data: each calculator's name, what it is for, its category and type, and the process groups it serves. Use to find which calculator works out a time or a cost. Give `calculatorId` (an id from an earlier result) to read one calculator in full: its input fields with units and defaults, and its formulas in order.",
    input_schema: object({
      search,
      calculatorId: {
        type: 'string',
        description: 'The id of one calculator, to read its fields and formulas.',
      },
      limit,
    }),
  },
  {
    name: 'read_your_work',
    description:
      'A BOM or a part of this organization that the person picked to compare with (listed in the card by its id, such as "bom:…" or "part:…"): for a part, its name, part number, quantity, annual volume, process group, material grade, true size in mm and the unit cost its cost engines stored, with its currency; for a BOM, its total and each of its parts the same way. Use it to compare the new parts with these, and to reuse a picked part\'s process and material where a new part is alike. Only the ids the card lists can be read.',
    input_schema: object(
      { id: { type: 'string', description: 'An id exactly as the card lists it.' } },
      ['id'],
    ),
  },
];

export interface IntakeToolServices {
  materials: RawMaterialsService;
  rates: MHRService;
  vendors: VendorsService;
  processes: ProcessesService;
  calculators: CalculatorsServiceV2;
  work?: { boms: BOMsService; items: BOMItemsService };
}
export interface IntakeToolCaller {
  userId: string;
  accessToken: string;
  picked?: readonly string[];
}
export interface IntakeToolOutcome {
  content: string;
  isError?: boolean;
  looked: string;
  found?: string;
}

type Row = Record<string, unknown>;
const text = (value: unknown): string =>
  typeof value === 'string' ? value.trim().slice(0, MAX_SEARCH_CHARS) : '';
const rowsOf = (value: unknown): number => {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 ? Math.min(n, MAX_ROWS) : 8;
};
function fields(record: unknown, names: readonly string[]): Row {
  const row = (record ?? {}) as Row;
  return Object.fromEntries(
    names.flatMap((name) => {
      const value = row[name];
      return value === null ||
        value === undefined ||
        value === '' ||
        (Array.isArray(value) && value.length === 0)
        ? []
        : [[name, value]];
    }),
  );
}
const query = <T extends object>(Query: new () => T, asked: Partial<T>): T =>
  Object.assign(new Query(), asked);
const said = (words: string, where: string): string =>
  `${words ? `"${words}"` : 'all'}${where ? ` in ${where}` : ''}`;
const found = (shown: number, total: number): string =>
  total > shown
    ? `${shown} of ${total} records`
    : `${shown} ${shown === 1 ? 'record' : 'records'}`;
function named(
  records: readonly unknown[],
  name: (record: Row) => string,
  most = 6,
): string {
  const names = records.map((record) => name((record ?? {}) as Row)).filter(Boolean);
  return names.length > most
    ? `${names.slice(0, most).join('; ')} and ${names.length - most} more`
    : names.join('; ');
}

const MATERIAL = [
  'id',
  'material',
  'materialGrade',
  'materialGroup',
  'materialClass',
  'materialType',
  'densityKgM3',
  'cost',
  'currency',
  'costUsa',
  'costIndia',
  'costChina',
  'costGermany',
  'costMexico',
  'scrapFactor',
];
const MACHINE = [
  'id',
  'machineName',
  'machineDescription',
  'location',
  'processGroup',
  'machineClass',
  'mhrUsdPerHour',
  'usdLaborRatePerHr',
  'usdLhrTotal',
  'operators',
  'setupTimeHr',
  'powerKwhPerHour',
  'currency',
];
const VENDOR = [
  'id',
  'name',
  'supplier_code',
  'city',
  'state',
  'country',
  'vendor_type',
  'status',
  'process',
  'industries',
  'certifications',
];
const CALCULATOR = [
  'id',
  'name',
  'description',
  'calc_category',
  'calculator_type',
  'process_groups',
];

export class IntakeToolRunner {
  constructor(
    private readonly services: IntakeToolServices,
    private readonly caller: IntakeToolCaller,
  ) {}

  async run(name: string, rawInput: unknown): Promise<IntakeToolOutcome> {
    const input = (
      typeof rawInput === 'object' && rawInput !== null ? rawInput : {}
    ) as Row;
    try {
      return await this.lookUp(name, input);
    } catch (error) {
      const why =
        error instanceof HttpException ? error.message : 'The lookup did not answer.';
      return {
        content: JSON.stringify({ error: why }),
        isError: true,
        looked: `${name}: not read`,
        found: why,
      };
    }
  }

  private async lookUp(name: string, input: Row): Promise<IntakeToolOutcome> {
    const { userId, accessToken } = this.caller;
    const words = text(input.search),
      take = rowsOf(input.limit);
    if (name === 'search_raw_materials') {
      const processGroup = text(input.processGroup);
      const list = await this.services.materials.findAll(
        query(QueryRawMaterialsDto, {
          limit: take,
          ...(words ? { search: words } : {}),
          ...(processGroup ? { processGroup } : {}),
        }),
        userId,
        accessToken,
      );
      if (processGroup && list.processMaterialGroups?.length === 0) {
        const linked = [
          ...new Set(
            (await this.services.materials.processMaterialGroups(accessToken)).map(
              (link) => link.processGroup,
            ),
          ),
        ].sort((a, b) => a.localeCompare(b));
        return {
          content: JSON.stringify({
            error: `No materials are on record for a process group named "${processGroup}", so nothing was searched. Process groups with materials: ${linked.join(', ')}.`,
          }),
          isError: true,
          looked: `Raw Materials: ${said(words, processGroup)}, not a process group with materials`,
          found: `no materials are on record for a process group named "${processGroup}"`,
        };
      }
      return {
        content: fitToBudget({
          unit: 'cost is per kg in `currency`; costUsa and the other country costs are USD per kg',
          total: list.total,
          materials: list.items.map((m) => fields(m, MATERIAL)),
        }),
        looked: `Raw Materials: ${said(words, processGroup)}, ${found(list.items.length, list.total)}`,
        found: named(list.items, (m) => text(m.material)),
      };
    }
    if (name === 'search_machine_rates') {
      const location = text(input.location),
        processGroup = text(input.processGroup);
      const list = await this.services.rates.findAll(
        query(QueryMHRDto, {
          limit: take,
          ...(words ? { search: words } : {}),
          ...(location ? { location } : {}),
          ...(processGroup ? { processGroup } : {}),
        }),
        userId,
        accessToken,
      );
      return {
        content: fitToBudget({
          unit: 'mhrUsdPerHour is the machine hour rate in USD per hour; usdLaborRatePerHr and usdLhrTotal are labour rates in USD per hour; setupTimeHr is in hours',
          total: list.total,
          machines: list.records.map((m) => fields(m, MACHINE)),
        }),
        looked: `HR Rates: ${said(words, [processGroup, location].filter(Boolean).join(', '))}, ${found(list.records.length, list.total)}`,
        found: named(list.records, (m) =>
          [text(m.machineName), text(m.location)].filter(Boolean).join(', '),
        ),
      };
    }
    if (name === 'search_vendors') {
      const country = text(input.country);
      const list = await this.services.vendors.findAll(
        query(QueryVendorsDto, {
          limit: take,
          ...(words ? { search: words } : {}),
          ...(country ? { country } : {}),
        }),
        userId,
        accessToken,
      );
      const vendors: unknown[] = list.vendors;
      return {
        content: fitToBudget({
          total: list.total,
          vendors: vendors.map((v) => fields(v, VENDOR)),
        }),
        looked: `Vendors: ${said(words, country)}, ${found(vendors.length, list.total)}`,
        found: named(vendors, (v) => text(v.name)),
      };
    }
    if (name === 'list_processes') {
      const processGroup = text(input.processGroup);
      const list = searchCatalogue(
        catalogueEntries(await this.services.processes.catalogue(accessToken)),
        words,
        { limit: take, ...(processGroup ? { processGroup } : {}) },
      );
      const costed = new Set(costedProcessGroups());
      return {
        content: fitToBudget({
          meaning:
            '`modelled`: a calculator works out the process. `groupHasCostEngine`: a part can be planned with that process group and is costed.',
          total: list.total,
          ...(list.note ? { note: list.note } : {}),
          ...(list.unmatched.length > 0 ? { wordsInNoProcess: list.unmatched } : {}),
          processes: list.processes.map((process) => ({
            ...process,
            groupHasCostEngine: costed.has(process.processGroup),
          })),
        }),
        looked: `Process: ${said(words, processGroup)}, ${found(list.processes.length, list.total)}${list.note ? `, none named ${words ? `"${words}"` : 'so'}` : ''}`,
        found:
          list.note ??
          named(
            list.processes,
            (process) => `${text(process.processGroup)} / ${text(process.process)}`,
          ),
      };
    }
    if (name === 'search_calculators') {
      const id = text(input.calculatorId);
      if (id) {
        const one = (await this.services.calculators.findOne(
          id,
          userId,
          accessToken,
        )) as Row;
        return {
          content: fitToBudget({
            calculator: fields(one, CALCULATOR),
            inputs: ((one.fields ?? []) as unknown[]).map((f) =>
              fields(f, [
                'field_name',
                'display_label',
                'field_type',
                'unit',
                'default_value',
              ]),
            ),
            formulas: ((one.formulas ?? []) as unknown[]).map((f) =>
              fields(f, [
                'formula_name',
                'display_label',
                'formula_expression',
                'output_unit',
              ]),
            ),
          }),
          looked: `Calculators: ${text(one.name) || 'one calculator'} in full`,
          found: 'its inputs and its formulas',
        };
      }
      const list = (await this.services.calculators.findAll(
        query(QueryCalculatorDto, {
          limit: take,
          summary: true,
          ...(words ? { search: words } : {}),
        }),
        userId,
        accessToken,
      )) as { calculators: unknown[]; total: number };
      return {
        content: fitToBudget({
          total: list.total,
          calculators: list.calculators.map((c) => fields(c, CALCULATOR)),
        }),
        looked: `Calculators: ${said(words, '')}, ${found(list.calculators.length, list.total)}`,
        found: named(list.calculators, (c) => text(c.name)),
      };
    }
    if (name === 'read_your_work') return this.readWork(text(input.id));
    return {
      content: JSON.stringify({ error: `There is no tool called ${name}.` }),
      isError: true,
      looked: `${name}: no such lookup`,
    };
  }

  private async readWork(id: string): Promise<IntakeToolOutcome> {
    const { userId, accessToken, picked = [] } = this.caller;
    const work = this.services.work;
    const ref = PICKED_ID.exec(id);
    if (!work || !ref || !picked.includes(id)) {
      return {
        content: JSON.stringify({
          error:
            'Only a BOM or a part the person picked can be read: use an id exactly as the card lists it.',
        }),
        isError: true,
        looked: 'Your work: not picked',
      };
    }
    const [, kind = '', uuid = ''] = ref;
    if (kind === 'part') {
      const item = (await work.items.findOne(
        uuid,
        userId,
        accessToken,
      )) as unknown as Row;
      const listed =
        typeof item.bomId === 'string'
          ? await work.items.findAll(
              item.bomId,
              undefined,
              undefined,
              1,
              MAX_WORK_PARTS,
              userId,
              accessToken,
            )
          : null;
      const costed =
        (listed?.items as unknown as Row[] | undefined)?.find((row) => row.id === uuid) ??
        item;
      return {
        content: fitToBudget({ unit: SIZES_AND_COSTS, part: partOf(costed) }),
        looked: `Your work: part ${text(item.name) || uuid}`,
      };
    }
    const bom = (await work.boms.findOne(uuid, userId, accessToken)) as unknown as Row;
    const listed = await work.items.findAll(
      uuid,
      undefined,
      undefined,
      1,
      MAX_WORK_PARTS,
      userId,
      accessToken,
    );
    const parts = (listed.items as unknown as Row[])
      .filter((row) => row.itemType !== 'assembly')
      .map(partOf);
    return {
      content: fitToBudget({
        unit: SIZES_AND_COSTS,
        bom: fields(bom, ['name', 'totalCost', 'currency', 'status']),
        parts,
      }),
      looked: `Your work: BOM ${text(bom.name) || uuid}, ${found(parts.length, parts.length)}`,
    };
  }
}

const PICKED_ID =
  /^(bom|part):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const MAX_WORK_PARTS = 80;
const SIZES_AND_COSTS =
  "sizeMm is the part's overall size, largest first; unitCost is what its cost engines stored for one part, in `currency`; a part with no unitCost was not costed";

function partOf(row: Row): Row {
  const sides = [
    row.maxLength ?? row.length,
    row.maxWidth ?? row.width,
    row.maxHeight ?? row.height,
  ]
    .map(Number)
    .filter((side) => Number.isFinite(side) && side > 0)
    .sort((a, b) => b - a);
  const overrides = (row.scenarioOverrides ?? {}) as Row;
  return fields(
    {
      name: row.name,
      partNumber: row.partNumber,
      itemType: row.itemType,
      quantity: row.quantity,
      annualVolume: row.annualVolume,
      processGroup:
        typeof overrides.processGroup === 'string' ? overrides.processGroup : undefined,
      materialGrade: row.materialGrade ?? row.material,
      sizeMm:
        sides.length === 3 ? sides.map((side) => Math.round(side * 10) / 10) : undefined,
      unitCost:
        typeof row.computedCost === 'number' && row.computedCost > 0
          ? row.computedCost
          : undefined,
      currency: row.computedCostCurrency,
      hasDrawing: row.file2dPath ? true : undefined,
      hasModel: row.file3dPath ? true : undefined,
    },
    [
      'name',
      'partNumber',
      'itemType',
      'quantity',
      'annualVolume',
      'processGroup',
      'materialGrade',
      'sizeMm',
      'unitCost',
      'currency',
      'hasDrawing',
      'hasModel',
    ],
  );
}

export interface PickedWork {
  id: string;
  name: string;
}
export const MAX_PICKED = 5;

export function pickedFrom(raw: unknown): PickedWork[] {
  let given: unknown = raw;
  if (typeof raw === 'string') {
    try {
      given = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(given)) return [];
  const seen = new Set<string>();
  return given
    .flatMap((pick): PickedWork[] => {
      const id =
        typeof (pick as Row | null)?.id === 'string'
          ? ((pick as Row).id as string).trim()
          : '';
      const name = text((pick as Row | null)?.name) || id;
      if (!PICKED_ID.test(id) || seen.has(id)) return [];
      seen.add(id);
      return [{ id, name }];
    })
    .slice(0, MAX_PICKED);
}

export function pickedCard(picked: readonly PickedWork[]): string[] {
  if (picked.length === 0) return [];
  return [
    'What the person picked from their own work, to compare with (read each with read_your_work before you use it):',
    ...picked.map(
      (pick) =>
        `- [${pick.id}] ${pick.name} (${pick.id.startsWith('bom:') ? 'a BOM' : 'a part'})`,
    ),
    'Compare the new parts with these side by side: what each is, its size, its process and material, and its stored cost (each cost exactly as read_your_work gives it, with its currency, naming the part it belongs to; never a cost of your own). Where a new part is like a picked one, recommend making it the same way (its process group and material grade) and say which part that comes from.',
  ];
}
