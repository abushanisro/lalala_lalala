import { HttpException, Logger } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate, type ValidationError } from 'class-validator';

import { CHANGE_SETTINGS, appliedRevision, totalsOf, type CostChange } from './cost-change';
import { CostChangeBodyDto, MAX_TOLERANCE_CHANGES } from './dto/cost-change.dto';
import { MAX_SELECTED, entriesHolding, featureSources, partFeatures, type PartFeature } from './part-features';
import { appliedIsOlder, regionCostLines, regionNamed, regionOfPart, type RegionChoice, type RegionCost } from './part-region';
import { findRoute, pricedRoutes, type PricedRoutes, type RouteCost } from './route-cost';
import { MAX_CHANGES_IN_TURN, MAX_CHANGES_PER_TURN, numbersIn, ungrounded, type ShownFeatures } from './studio-turn';
import { SHOW_VIEW, SHOW_VIEW_TOOL, barsFrom, ungroundedInView, viewFrom, type AskedEntry, type EntryTone, type ListEntry, type StudioView, type ViewBlock } from './studio-view';
import { CURRENCY_SYMBOLS } from '../bom-items/costing/shared/core/default-rates.constants';
import { USD_DISPLAY, moneyIn, type CostDisplay } from '../bom-items/costing/shared/core/display-currency';
import { runWithFreshRequestCache } from '../bom-items/costing/shared/core/request-cache';
import { namedCostRegion, runAskingCostRegion } from '../bom-items/costing/shared/region/cost-region';
import { costedProcessGroups } from '../bom-items/costing/shared/core/part-family-process-group';
import { GTOL_CATEGORIES } from '../bom-items/costing/shared/tolerance/process-capability';
import { CalculatorFieldOverridesService } from '../bom-items/services/calculator-field-overrides.service';
import { fitToBudget } from '../copilot/copilot.tools';
import {
  GET_BLANK_COMPARISON, GET_INSPECTION_PLAN, GET_MEASURED_TIMES, PART_READ_DESCRIPTIONS, blankComparisonForModel, blankFaceGroups, inspectionGroups, inspectionPlanForModel,
  measuredTimesForModel, setupsOf, type BlankFaceGroup, type InspectionGroup,
} from '../copilot/part-reads';
import { timesInWords } from '../../common/ai/time-units';
import { quoteForModel } from '../../common/quote-rates/ex-works-quote';
import { INTAKE_TOOLS, type IntakeToolRunner } from '../drawing-readings/intake-tools';
import { isReferenceDomain, referenceDomainList } from '../processes/reference-domains';
import { QueryMHRDto } from '../mhr/dto/mhr.dto';
import { QueryRawMaterialsDto } from '../raw-materials/dto/raw-materials.dto';

import type { CostChangeResult, CostChangeService } from './cost-change.service';
import { MAX_DFM_ISSUES, type DfmIssue, type PartDfm } from './part-dfm';
import type { DfmService } from '../dfm/dfm.service';
import type { DfmReport } from '../dfm/dfm-report';
import { excludedOperationsOf } from '../bom-items/excluded-operations';
import { partDrawingCheck, type DrawingCheckOutcome, type PartDrawingCheck } from './part-drawing-check';
import { partDrawingReading } from './part-drawing-reading';
import { partTolerances, type PartTolerances, type ToleranceVerdict } from './part-tolerances';
import type { DatabaseService } from '../../common/database/database.service';
import type { QuoteRatesService } from '../../common/quote-rates/quote-rates.service';
import type { BomItemCostingService } from '../bom-items/bom-item-costing.service';
import type { BOMItemsService } from '../bom-items/bom-items.service';
import type { GaugeVerdict } from '../bom-items/costing/shared/inspection/gauge-selection';
import type { BlankModelService } from '../bom-items/services/blank-model.service';
import type { FeatureToleranceService, MachiningNeedView } from '../bom-items/services/feature-tolerance.service';
import type { CostRow } from '../bom-items/costing/shared/cost-table';
import type { CostTableService } from '../bom-items/services/cost-table.service';
import type { TimeActualsService } from '../bom-items/services/time-actuals.service';
import type { InspectionPlanService } from '../inspection-plan/inspection-plan.service';
import type { MaterialResolutionService } from '../bom-items/services/material-resolution.service';
import type { MhrRegionRatesService } from '../mhr/mhr-region-rates.service';
import type { MHRService } from '../mhr/mhr.service';
import type { ProcessesService } from '../processes/processes.service';
import type { RawMaterialsService } from '../raw-materials/raw-materials.service';
import type Anthropic from '@anthropic-ai/sdk';

/**
 * One cycle of an operation's machine, in seconds, where it is not the operation's time per part: the cycle makes several parts (a mold of
 * several cavities), so the stored time per part is the cycle over them. Read from the stored run, never worked out. Null when they are one.
 */
function machineCycle(row: CostRow): number | null {
  const cell = row.edits?.laborTimeSec;
  if (row.kind !== 'process' || cell?.kind !== 'calculator' || typeof cell.fieldSeconds !== 'number') return null;
  const perPart = Number(row.values.laborTimeSec);
  return Number.isFinite(perPart) && Math.abs(cell.fieldSeconds - perPart) > 1e-6 * Math.max(1, perPart) ? cell.fieldSeconds : null;
}

/**
 * The tools of the chat beside a part. Reads call the services the pages call, as the person who is chatting. The one tool that
 * changes the cost, change_cost_inputs, holds inputs only (no cost, price or rate) and goes through CostChangeService: a checkpoint,
 * the owning services, one Apply. set_display_currency changes how the cost is shown, never the cost. ask_person ends the turn with
 * a question for the person. show_view composes a view (studio-view.ts), a card in the conversation or what the panel beside the chat
 * shows: it changes nothing, every figure in it is the engines' or one a tool returned in the turn, and each entry of a list in it is
 * given the faces of exactly what it is about, so the person lights up one entry at a time. get_dfm_findings reads the part's
 * design-for-manufacturing findings from the engine of its process (part-dfm.service.ts), get_tolerances what is required of
 * its features and what its process makes of that (part-tolerances.ts), and get_drawing_check whether the part's drawing and its 3D
 * model state the same part (part-drawing-check.ts). get_blank_comparison, get_measured_times and get_inspection_plan read the part
 * machined from its near-net blank against stock, its measured cycle times against their estimates, and the instrument that checks each of
 * its tolerances, each from the service the part's own page asks (copilot/part-reads.ts words them).
 *
 * Money is written in the currency the part's scenario shows its cost in (the stored cost table's `display`), the way the panel beside
 * the chat writes it: the model quotes what the person sees and converts nothing.
 */

/** The Master Data lookups of the intake's "Ask": the chat beside a part reads the same records. */
const LOOKUPS = ['search_raw_materials', 'search_machine_rates', 'search_vendors', 'search_calculators', 'list_processes'];
/** How many variables and rows of the reference data one call gives: a call is narrowed with `search`, never paged. */
const MAX_REFERENCE_VARIABLES = 40, MAX_REFERENCE_TABLES = 80, MAX_REFERENCE_ROWS = 40;
const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object' as const, properties, required, additionalProperties: false as const });

export const LIST_PARTS = 'list_parts';
/** The tools that are about no one part (the Master Data, the reference data, the company's quote rates, a question, the list of parts). */
const OF_NO_PART = new Set([...LOOKUPS, 'get_quote_rates', 'search_reference_data', 'read_reference_table', 'ask_person', LIST_PARTS]);
/** Whether a tool is about one part: it then takes `part`, and can be called on any part of the BOM (studio-bom-tools.ts). */
export const ofOnePart = (name: string): boolean => !OF_NO_PART.has(name);
const PART = { type: 'string', description: "The part this call is about, by the id list_parts gives (p1, p2, ...). Leave it out for the part the person is looking at." };

// Order and text are part of the request's cached prefix: change deliberately.
const TOOLS: Anthropic.Tool[] = [
  {
    name: LIST_PARTS,
    description:
      "Every part of the BOM the person's part is in, which is the BOM beside the chat: for each its id (p1, p2, ...), its name and part number, whether it is the part the person is looking at, what it holds (a 3D model, a 2D drawing, or both) and so what it is costed from, its process, material grade, where it is made, the quantity a year, the production life, the batch size, and its applied cost (`appliedCost`: the cost per part, what of it is material, process and tooling, and the ex-works quote, in the currency the part is shown in). A part with no cost says so. Call it whenever the person speaks of another part, of both or all parts, of the BOM, or asks to compare parts or to make them alike. Every other tool of a part takes the id as `part`.",
    input_schema: object({ search: { type: 'string', description: 'A part name or part number to keep to, in a BOM of many parts.' } }),
  },
  {
    name: 'get_part',
    description:
      "The part as it is costed now: its name, process, material grade, where it is made (the country, and the region of it whose machine, labour and power rates the cost uses), the quantity a year, the production life, the batch size, the revision of its applied cost, the settings that can be changed with their values, and the part's own calculator values. Its measurement: the volume (mm³), surface area (mm²) and size it is costed from, and what they come from (its CAD file, or its 2D drawing's stated sizes, with the working), its material's density (kg/m³) and its mass (kg), the volume times the density. Call it before any change, to answer what the part is costed with, and for its volume, surface area, density or mass.",
    input_schema: object({}),
  },
  {
    name: 'get_applied_cost',
    description:
      "The part's applied cost as the cost engines stored it, written in the currency the part is shown in (`currency`: the currency of the country it is made in, rupees for India, unless another was set; `exchangeRate` says the rate it is shown at): the cost per part and what it is made of, each operation with its machine, cycle time and cost per part, the phases of its cycle, the material, and each tool with its investment and its cost per part. Every time is written in its unit already (\"38.4 s\", \"12.5 min\", \"2.89 h\"). cycle is the time per part. machineCycle, where an operation gives it, is one cycle of the machine, which makes more than one part (one shot of a mold of several cavities): the phases are parts of that cycle. It ends with exWorksQuote, the price the part is quoted at: the cost per part plus the material overhead, process overhead, rejection, SG&A, profit and packing of the factory it is made in, each with its rate. The only source of cost figures you may state.",
    input_schema: object({}),
  },
  ...INTAKE_TOOLS.filter(tool => LOOKUPS.includes(tool.name)),
  {
    name: 'get_quote_rates',
    description:
      "The ex-works quote rates of the person's company for every factory, in percent: material overhead (of the material cost), process overhead (of the process cost), and rejection, SG&A, profit and packing (each of the part cost), and whether a factory's rates are the company's own or the default. Use it when asked about the rates or the margin, or how the quote would differ at another factory.",
    input_schema: object({}),
  },
  {
    name: 'get_cost_by_region',
    description:
      "The part's cost in every region of the country it is made in, without changing the part: for each region the process cost per part of the route the part is costed on (setups included), as the cost engines price it now with that region's machine hour rates, labour rates and power price; the difference from the region the part is costed in; the cost per part there, which is the applied cost with that difference (material and tooling do not change with the region); and the region's power price and factory rent. The cheapest region is first. Use it when asked what the part costs in another region or city, which region is cheapest, or for the cost region by region. To cost the part in a region for good, set `scenario.region` with change_cost_inputs.",
    input_schema: object({}),
  },
  {
    name: 'get_machine_rates_by_region',
    description:
      "The machine hour rate and the operator's labour rate of machines in every region of the country the part is made in, in that country's currency, an hour: for each machine found, each region's machine rate, labour rate and the two together, the cheapest first. Search by machine name or kind (\"3 axis mill\", \"lathe small\", a machine get_applied_cost names). Use it for any question about what a machine costs an hour in a region or city, or how regions compare.",
    input_schema: object({ search: { type: 'string', description: 'The machine name or kind to look for.' }, processGroup: { type: 'string', description: 'A process group, to keep to its machines.' } }, ['search']),
  },
  {
    name: 'set_display_currency',
    description:
      "Show the part's cost in another currency (rupees, euros, dollars, ...): the panel beside the chat, the part's own page and every cost figure the tools return from then on are in it, converted at the live reference exchange rate (the organization's budget rate where there is no reference rate). It changes how the cost is shown, never the cost: nothing is costed again. The result gives the rate that was taken, and the cost per part and the ex-works quote in the new currency. Use it when the person asks to see the cost in a currency; USD returns it to dollars.",
    input_schema: object({ currency: { type: 'string', description: 'The ISO 4217 code of the currency: INR for rupees, EUR for euros, USD for dollars, ...' } }, ['currency']),
  },
  {
    name: 'change_cost_inputs',
    description:
      "Change inputs of the part's cost and have the cost engines compute it again (one costing per call; everything asked for goes in one call). It holds inputs only: a cost, a price or a rate cannot be set. A number must be one the person wrote or one a record states. A material grade must be written exactly as Raw Materials writes it. The result gives the cost per part before and after, as stored, and every operation's cycle with its phases after the change. The change can be undone by the person.",
    input_schema: object({
      reason: { type: 'string', description: "Why, in the person's own words (3 to 300 characters)." },
      operations: {
        type: 'array', maxItems: 20,
        description: "Operations to remove from the part's cost, or to put back, each by the exact name it has in get_applied_cost (\"Tapping\"). A removed operation is left out of the cost now and of every later costing, until it is put back: removing it is the person's decision that the part is not made with it, so do it when they ask, and never to make a cost smaller. removedOperations of get_applied_cost lists what is removed now.",
        items: object({ operation: { type: 'string', description: 'The operation, as get_applied_cost names it.' }, excluded: { type: 'boolean', description: 'true removes it; false puts it back.' } }, ['operation', 'excluded']),
      },
      recalculate: { type: 'boolean', description: "true costs the part again with its inputs as they are (the person asked to recalculate, refresh or re-run the cost): nothing is changed, and the cost engines compute it once more on the route applied. Leave it out when an input is changed." },
      scenario: object({
        materialGrade: { type: 'string', description: 'The material grade, exactly as Raw Materials writes it.' },
        annualVolume: { type: 'number', description: 'How many are made in a year.' },
        productionLifeYears: { type: 'number', description: 'For how many years it is made (0.1 to 100).' },
        batchSize: { type: ['integer', 'null'], description: 'A whole number fixes the batch size; null returns it to the one derived from the quantity a year.' },
        location: { type: 'string', description: 'The country the part is made in, as get_part writes places.' },
        region: { type: ['string', 'null'], description: "The region of that country the part is costed in, as get_cost_by_region names regions (\"Hosur\", \"Pune\"): its machine, labour and power rates are then the cost's. null returns it to the country's default region." },
      }),
      settings: {
        type: 'array', description: 'Process settings to set. null returns one to the engine\'s own.',
        items: object({ key: { type: 'string', enum: [...CHANGE_SETTINGS] }, value: { type: ['number', 'string', 'boolean', 'null'] } }, ['key', 'value']),
      },
      times: {
        type: 'array',
        description: "Set the cycle time of an operation, or of one phase of its cycle, in seconds: only where get_applied_cost marks that operation or phase canSetTime. `operation` and `phase` are the names get_applied_cost gives; phase null is the operation's whole cycle, which is one cycle of the machine (for a mold, one shot of all its cavities). seconds null returns the time to its calculator.",
        items: object({ operation: { type: 'string' }, phase: { type: ['string', 'null'] }, seconds: { type: ['number', 'null'] } }, ['operation', 'phase', 'seconds']),
      },
      calculatorInputs: {
        type: 'array', description: "The part's own value for another field of a stored calculator, in the field's own unit. null returns the field to its calculator. For a cycle or phase time use `times`.",
        items: object({ calculator: { type: 'string' }, field: { type: 'string' }, value: { type: ['number', 'null'] } }, ['calculator', 'field', 'value']),
      },
      processGroup: {
        type: 'string', enum: costedProcessGroups(),
        description: 'The process the part is made by. The part is analysed again for it and costed on the route its engine recommends. Its material may not be one of the new process: the result says what it was priced as.',
      },
      routeId: { type: 'string', description: "The id of one of the part's routes, from get_routes: the part is costed on it." },
      tolerances: {
        type: 'array',
        description: "Enter what is required of features of the part, as its Tolerance Editor does: the cost engines then judge each against the operation that makes it, and price a finer operation where one is needed. `features`: ids of features from get_part_features (f3) or of tolerance groups from get_tolerances (t1). `occurrence`: one of a single feature's, counted from 1; leave it out for all of them. `value`: the number as the person wrote it, with `unit` mm or um (microns) as they wrote it; for tolerance and diamTolerance it is the ± value (±0.01 mm is 0.01). The server puts it in the category's own unit. null returns it to what the drawing or the model states. Not in the same call as processGroup.",
        items: object({
          features: { type: 'array', items: { type: 'string' } }, occurrence: { type: ['integer', 'null'] },
          category: { type: 'string', enum: [...GTOL_CATEGORIES] }, value: { type: ['number', 'null'] }, unit: { type: 'string', enum: ['mm', 'um'] },
        }, ['features', 'category', 'value']),
      },
    }, ['reason']),
  },
  {
    name: 'get_routes',
    description:
      "The routes the part's process offers, as the cost engines price them now: each with its id, its name (the process and the machine), its cost per part without tooling, its cycle, its setups (a route over two machines gives each machine with the setups it takes, in setupsByMachine), whether it can make the part, and which one is applied and which one the engine recommends. Use it before changing the route, and when asked what other ways there are to make the part, how many setups a route takes, or how one machine compares with another (a 5 axis mill against a 3 axis mill with a 4 axis mill).",
    input_schema: object({}),
  },
  {
    name: 'get_route_cost',
    description:
      "One route of the part in full, as the cost engines price it now, without changing the part: whether the route can make the part and what the engines say against it, its cost per part without and with its tooling, the material, the cycle, every operation with its cycle and its setup, run and total cost per part, and the tool it needs with its investment. `route` is a route's id or its name (\"3 axis mill\"). Use it when asked what the part would cost on a route, or how two routes differ.",
    input_schema: object({ route: { type: 'string', description: "The route's id from get_routes, or its name." } }, ['route']),
  },
  {
    name: 'search_reference_data',
    description:
      "The reference data the cost engines read: for every process family (machining, sheet metal, plastic molding, casting, forging, ...) its variables with their values, and its lookup tables (machine capabilities, speeds and feeds, tool life, setup times, material factors, ...). Without `domain` it lists the domains. With `domain`, and `search` to narrow it, it gives that domain's variables and the names of its lookup tables; read a table with read_reference_table.",
    input_schema: object({ domain: { type: 'string', description: 'A domain key from the list this tool gives without a domain.' }, search: { type: 'string', description: 'Words a variable or table name holds.' } }),
  },
  {
    name: 'read_reference_table',
    description: "One lookup table of the reference data: its columns and its rows (at most 40; `search` keeps the rows that hold the words). `domain` and `table` are as search_reference_data gives them.",
    input_schema: object({ domain: { type: 'string' }, table: { type: 'string' }, search: { type: 'string', description: 'Words a row holds, to keep to those rows.' } }, ['domain', 'table']),
  },
  {
    name: 'get_part_features',
    description:
      "What of the part can be shown in its 3D model beside the chat: the features its analysis recognised (holes, pockets, bends, faces without draft, ...) and its faces by kind of surface, each with an id, its name and how many there are.",
    input_schema: object({}),
  },
  {
    name: 'show_features',
    description:
      "Light up features in the 3D model beside the chat and zoom to them. `ids` are ids from get_part_features (at most 12); an empty list clears the highlight. `occurrence` zooms in on one of them, counted from 1 (the second hole is 2), and needs exactly one id; null shows them all. It changes nothing of the part or its cost.",
    input_schema: object({ ids: { type: 'array', items: { type: 'string' } }, occurrence: { type: ['integer', 'null'] } }, ['ids', 'occurrence']),
  },
  {
    name: 'get_dfm_findings',
    description:
      "The part's design-for-manufacturing findings, from the engine of its own process (machining, forging, plastic molding or sand casting) judging its CAD analysis against the reference limits: each finding with an id (d1, d2, ...), its severity (critical, major or minor), what is wrong with the count and the worst measurement, the limit it crossed, what the reference advises, and how many places of the part it concerns; then how many checks are met and which could not be judged, with why. Use it when asked about DFM, manufacturability, design issues, risks, or what to take care of in the design. A finding's id goes in the `features` of a list entry in show_view: pressing that entry lights up that finding's places alone.",
    input_schema: object({}),
  },
  {
    name: 'get_tolerances',
    description:
      "What is required of the part's features and what follows from it: the features grouped by kind, each group with an id (t1, t2, ...), what is required of it and where that was read (the drawing, the CAD model, a value a person entered), the operation or process it is judged against, whether that holds it (held), adds operations to the cost (operation) or leaves it for review (review), and the tolerance engine's reason; then what a finer tolerance does to this part's cost, and how many features have nothing required. Use it when asked about tolerances, surface finish, GD&T, what a tolerance costs, or why. A group's id goes in the `features` of a list entry in show_view: pressing that entry lights up that group's features alone.",
    input_schema: object({}),
  },
  {
    name: 'get_drawing_check',
    description:
      "Whether the part's 2D drawing and its 3D model state the same part, from the engines' own comparison: each item with an id (c1, c2, ...), what the drawing states, what the model has, and how they stand (mismatch, to_place, only_drawing, only_model, placed or match), with the engine's reason and how many places it has in the 3D model. It holds the facts both files carry (threads, overall size, sheet thickness, bends) and every tolerance the drawing states, with the features it was placed on or why it was not placed. Call it when the person asks whether the drawing and the model match, what of the drawing is missing from the model, or to verify the CAD against the drawing. It changes nothing and compares nothing itself.",
    input_schema: object({}),
  },
  {
    name: 'get_drawing_reading',
    description:
      "What the part's 2D drawing states, as it was read: the material as written, the overall form and size, every hole callout (diameter, depth or through, how many, its thread when it has one, and the sheet and view it is called out on), how many holes are threaded, the machined features (pockets, bores, slots, steps, grooves) with their sizes, how many tolerances it states, its notes, and what the reader could not read clearly. Call it for any question about what is on the drawing (is a thread, a tapped hole, a material or a note on it?), and to say where an operation of a part costed from its drawing comes from: Tapping comes from the threaded holes, Drilling from the holes, milling from the form and the machined features. It changes nothing.",
    input_schema: object({}),
  },
  {
    name: GET_BLANK_COMPARISON,
    description: `${PART_READ_DESCRIPTIONS[GET_BLANK_COMPARISON]} An id of \`blank.faces\` goes in the \`features\` of a list entry in show_view: pressing that entry lights up those faces alone.`,
    input_schema: object({}),
  },
  {
    name: GET_MEASURED_TIMES,
    description: PART_READ_DESCRIPTIONS[GET_MEASURED_TIMES],
    input_schema: object({}),
  },
  {
    name: GET_INSPECTION_PLAN,
    description: `${PART_READ_DESCRIPTIONS[GET_INSPECTION_PLAN]} A group's id goes in the \`features\` of a list entry in show_view: pressing that entry lights up that group's features alone.`,
    input_schema: object({}),
  },
  SHOW_VIEW_TOOL,
  {
    name: 'ask_person',
    description: 'Ask the person one question when something they must decide is not said (a number, which grade, which field). Up to five short options. It ends your turn: their answer comes as the next message.',
    input_schema: object({ question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } } }, ['question', 'options']),
  },
];
export const STUDIO_TOOLS: Anthropic.Tool[] = TOOLS.map(tool => (ofOnePart(tool.name)
  ? { ...tool, input_schema: { ...tool.input_schema, properties: { ...(tool.input_schema.properties as Record<string, unknown>), part: PART } } }
  : tool));

export interface StudioToolServices {
  bomItems: BOMItemsService; costTables: CostTableService; changes: CostChangeService; database: DatabaseService; materials: RawMaterialsService; lookups: IntakeToolRunner;
  costing: BomItemCostingService; routes: { appliedRoute(id: string, token: string): Promise<{ routeId: string | null; custom: boolean }> };
  quoteRates: QuoteRatesService;
  /** The regions of a country with their power price and rent, and machines' rates in every region. */
  regions: Pick<MhrRegionRatesService, 'regions' | 'ratesOfMachines'>;
  /** HR Rates, to find the machines whose rates by region are asked for. */
  machines: Pick<MHRService, 'findAll'>;
  /** The staged reference data of every process family, as the Process page reads it. */
  processes: Pick<ProcessesService, 'getDomainVariables' | 'getReferenceLookup'>;
  /** The part's design-for-manufacturing findings, from the engine of its process. */
  dfm: Pick<DfmService, 'partReport'>;
  /** What is required of the part's features, and what its process makes of it. */
  tolerances: Pick<FeatureToleranceService, 'getMachiningNeed' | 'get' | 'drawingReadingView'>;
  /** The part's near-net blank as it is kept: its file, and the comparison with the part face by face. */
  blankModels: Pick<BlankModelService, 'get'>;
  /** The part's measured cycle times against their estimates, and the study over the organization's measured parts. */
  timeActuals: Pick<TimeActualsService, 'forItem' | 'study' | 'camPrograms'>;
  /** The measuring instrument for every tolerance of the part. */
  inspection: Pick<InspectionPlanService, 'plan'>;
  /** The density of the part's material, matched as the costing matches it: the part's mass is its volume times it. */
  densities: Pick<MaterialResolutionService, 'resolveDensityKgM3'>;
}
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
  /** What the 3D model beside the chat is to light up. */
  show?: ShownFeatures;
  /** The part's cost is shown in another currency now: what shows the part reads it again. */
  display?: { bomItemId: string; currency: string; symbol: string };
  /** What the panel beside the chat is to show. */
  view?: StudioView & { bomItemId: string };
}

type Row = Record<string, unknown>;

/**
 * Money in dollars as the preview beside the chat writes it: two decimals from a dollar up, three below it. Tool results carry money
 * as text written this way in the currency the part is shown in (moneyIn of the cost table's display), so the model quotes what the
 * person sees and never rounds or converts a figure itself. Null for no figure.
 */
export const usd = moneyIn(USD_DISPLAY);
type Money = (value: unknown) => string | null;
const moneyOf = <T extends object>(totals: T, money: Money): Record<keyof T, string | null> => Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, money(value)])) as Record<keyof T, string | null>;
/** The currency a tool result's money is in, with the rate behind it when that is not the dollar (the cost itself is kept in USD). */
const currencyOf = (display: CostDisplay): { currency: string; exchangeRate?: string } => ({ currency: display.currency, ...(display.note ? { exchangeRate: `${display.note}. The cost is kept in USD and shown in ${display.currency}.` } : {}) });
export const words = (value: unknown, max = 300): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
export const refusal = (title: string, why: string): StudioToolOutcome => ({ content: JSON.stringify({ applied: false, error: why }), isError: true, title, detail: why });

export const TOOL_TITLES: Record<string, string> = {
  [LIST_PARTS]: 'Reading the parts of the BOM', get_part: 'Reading the part', get_applied_cost: 'Reading the applied cost', search_raw_materials: 'Looking up Raw Materials', search_machine_rates: 'Looking up HR Rates',
  search_calculators: 'Looking up Calculators', list_processes: 'Looking up Process', change_cost_inputs: 'Changing the cost inputs', ask_person: 'Asking you',
  get_part_features: "Reading the part's features", show_features: 'Showing it in the 3D model', get_routes: "Reading the part's routes",
  get_quote_rates: 'Looking up the quote rates', get_cost_by_region: 'Costing the part in each region', get_machine_rates_by_region: 'Looking up the rates by region', set_display_currency: 'Changing the currency', search_vendors: 'Looking up Vendors',
  get_route_cost: 'Costing the route', search_reference_data: 'Looking up the reference data', read_reference_table: 'Reading a reference table',
  get_dfm_findings: 'Checking the design for manufacturing', get_tolerances: 'Reading the tolerances', get_drawing_check: 'Checking the drawing against the 3D model', get_drawing_reading: 'Reading the drawing', [SHOW_VIEW]: 'Composing the view',
  [GET_BLANK_COMPARISON]: 'Comparing the blank with stock', [GET_MEASURED_TIMES]: 'Reading the measured times', [GET_INSPECTION_PLAN]: 'Reading the inspection plan',
};

/** A finding's severity as a card's entry shows it. */
const SEVERITY_TONE: Record<DfmIssue['severity'], { tone: EntryTone; tag: string }> = {
  critical: { tone: 'critical', tag: 'Critical' }, major: { tone: 'warning', tag: 'Major' }, minor: { tone: 'info', tag: 'Minor' },
};
/** What a tolerance group comes to, as a card's entry shows it. */
const VERDICT_TONE: Record<ToleranceVerdict, { tone: EntryTone; tag: string }> = {
  held: { tone: 'success', tag: 'Held' }, operation: { tone: 'warning', tag: 'Adds an operation' }, review: { tone: 'warning', tag: 'Review' },
};
/** How the drawing and the model stand on one thing, as a card's entry shows it. */
const OUTCOME_TONE: Record<DrawingCheckOutcome, { tone: EntryTone; tag: string }> = {
  mismatch: { tone: 'critical', tag: 'Mismatch' }, to_place: { tone: 'warning', tag: 'To place' }, only_drawing: { tone: 'warning', tag: 'Only on the drawing' },
  only_model: { tone: 'info', tag: 'Only in the model' }, placed: { tone: 'success', tag: 'Placed' }, match: { tone: 'success', tag: 'Match' },
};
/** What the blank leaves on a kind of the part's faces, as a card's entry shows it. */
const BLANK_TONE: Record<BlankFaceGroup['state'], { tone: EntryTone; tag: string }> = {
  as_supplied: { tone: 'success', tag: 'Not machined' }, allowance: { tone: 'info', tag: 'Stock to machine' }, cut_from_solid: { tone: 'warning', tag: 'Cut from solid' },
  not_read: { tone: 'warning', tag: 'Not read' },
};
/** What the inspection plan makes of a group of checks, as a card's entry shows it. */
const GAUGE_TONE: Record<GaugeVerdict, { tone: EntryTone; tag: string }> = {
  recommended: { tone: 'success', tag: 'Recommended' }, review: { tone: 'warning', tag: 'Gauge study' }, none: { tone: 'critical', tag: 'No instrument' },
  not_covered: { tone: 'info', tag: 'Not covered' },
};
/**
 * An id of something the engines found of the part, which an entry may be linked to: a finding (d1), a tolerance group (t1), an item of
 * the drawing check (c1), a kind of face of the near-net blank (b1) or a group of the inspection plan (i1).
 */
const LINKED_ID = /^[bcdit]\d{1,3}$/;
/** What an entry is linked to: its places in the 3D model, and the tone and badge the engines give it. */
interface Linked { places: number[][]; badge: { tone: EntryTone; tag: string } }

/** What the tools of one turn share, whichever part of the BOM each is called on. */
export interface TurnLedger {
  /** The numbers the person wrote in their message and the records read in this turn state: what a change's numbers must come from. */
  given: number[];
  /** The figures of this turn's changes (the cost before and after): a view may show them; a later change may not take them as inputs. */
  changed: number[];
  /** The changes made in the turn, over every part. */
  changes: number;
}
export const turnLedger = (personSaid: string): TurnLedger => ({ given: numbersIn(personSaid, { seconds: true }), changed: [], changes: 0 });

/** Runs the tool calls of one turn for one part, as the person who is chatting. */
export class StudioToolRunner {
  private readonly given: number[];
  private readonly changed: number[];
  /** The changes this turn made of this part. */
  private changes = 0;
  /** The part's design-for-manufacturing findings, read once in the turn: a card's entries name them by the ids this reading gave. */
  private dfmRead: Promise<{ report: DfmReport; model: PartDfm }> | null = null;
  /** The comparison of the part's drawing with its 3D model, read once in the turn, for the same reason. */
  private drawingCheckRead: Promise<PartDrawingCheck & { hasDrawing: boolean; drawingOnly: boolean }> | null = null;
  /** The part's tolerances, read once in the turn, for the same reason. */
  private tolerancesRead: Promise<PartTolerances> | null = null;
  /** What the tolerance engine decided of every feature, which the tolerances are made from. Both are read again after a change, which may move any of them. */
  private needRead: Promise<{ need: MachiningNeedView; featureGraph: unknown }> | null = null;
  /** The part's faces by what its near-net blank leaves there, read once in the turn: a card's entries name them by these ids. */
  private blankFacesRead: Promise<{ attached: Awaited<ReturnType<BlankModelService['get']>>; groups: BlankFaceGroup[] }> | null = null;
  /** The part's inspection plan in groups, read once in the turn for the same reason, and again after a change (a tolerance moves it). */
  private inspectionRead: Promise<{ plan: Awaited<ReturnType<InspectionPlanService['plan']>>; groups: InspectionGroup[] }> | null = null;

  constructor(private readonly bomItemId: string, private readonly services: StudioToolServices, private readonly caller: StudioToolCaller, private readonly turn: TurnLedger) {
    this.given = turn.given;
    this.changed = turn.changed;
  }

  async run(name: string, rawInput: unknown): Promise<StudioToolOutcome> {
    const input = (typeof rawInput === 'object' && rawInput !== null ? rawInput : {}) as Row;
    const title = TOOL_TITLES[name] ?? name;
    try {
      const outcome = await this.call(name, input, title);
      if (!outcome.isError && name !== 'change_cost_inputs' && name !== 'ask_person' && name !== 'set_display_currency') this.given.push(...numbersIn(outcome.content, { seconds: true }));
      if (!outcome.isError && (name === 'change_cost_inputs' || name === 'set_display_currency')) this.changed.push(...numbersIn(outcome.content));
      return outcome;
    } catch (error) {
      const why = error instanceof HttpException ? messageOf(error) : 'It did not answer.';
      return refusal(title, why);
    }
  }

  /**
   * What the part is measured as: its volume, surface area and size, from its own CAD file or, with none, worked out from the sizes its
   * drawing states (with the working); its material's density, and its mass, the volume times that density. Null where it is not known.
   */
  private async measurement(item: Row): Promise<Row> {
    const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
    const summary = ((item['featureGraph'] as Row | null)?.['summary'] ?? null) as Row | null;
    const drawn = (summary?.['drawingMeasure'] ?? null) as { working?: unknown; assumptions?: unknown } | null;
    const volumeMm3 = num(item['volume']);
    const grade = typeof item['materialGrade'] === 'string' && item['materialGrade'] ? item['materialGrade'] : typeof item['material'] === 'string' ? item['material'] : '';
    const family = typeof item['familyClassification'] === 'string' ? item['familyClassification'] : 'unknown';
    const densityKgM3 = grade ? await this.services.densities.resolveDensityKgM3(this.caller.accessToken, grade, family) : null;
    const source = drawn ? 'its 2D drawing: worked out by hand from the sizes the drawing states (no 3D model is made)'
      : item['file3dPath'] ? "its own CAD file, as the analysis measured it" : volumeMm3 ? 'values entered for it' : 'nothing: it has no CAD file and no measured drawing';
    return {
      source,
      volumeMm3, surfaceAreaMm2: num(item['surfaceArea']),
      sizeMm: { length: num(item['maxLength']), width: num(item['maxWidth']), height: num(item['maxHeight']) },
      densityKgM3, densityOf: grade || null,
      massKg: volumeMm3 && densityKgM3 ? Number(((volumeMm3 / 1e9) * densityKgM3).toFixed(4)) : null,
      ...(drawn ? { working: drawn.working, assumptions: drawn.assumptions } : {}),
    };
  }

  private async call(name: string, input: Row, title: string): Promise<StudioToolOutcome> {
    const { userId, accessToken } = this.caller;
    if (name === 'get_part') {
      const item = await this.services.bomItems.findOne(this.bomItemId, userId, accessToken) as unknown as Row & { scenarioOverrides?: Row | null };
      const set = item.scenarioOverrides ?? {};
      const own = await CalculatorFieldOverridesService.rows(this.services.database.getUserClient(accessToken), this.bomItemId);
      // The region of the country whose rates the cost uses: the one the part names, else the country's default. None for a country costed with one set of rates.
      const madeIn = words(set['location']);
      const regions = madeIn ? await this.services.regions.regions(madeIn, accessToken).catch((): RegionChoice[] => []) : [];
      const region = regionOfPart(regions, namedCostRegion(set));
      return {
        title, detail: words(item['name'], 120),
        content: fitToBudget({
          name: item['name'], partNumber: item['partNumber'], process: set['processGroup'] ?? null, materialGrade: item['materialGrade'] ?? null, madeIn: set['location'] ?? null, region: region ? { name: region.name, ...(region.isDefault ? { theCountrysDefault: true } : {}) } : null,
          quantityAYear: item['annualVolume'] ?? null, productionLifeYears: set['productionLifeYears'] ?? null, batchSize: set['batchSize'] ?? null,
          appliedRevision: appliedRevision(set),
          settings: Object.fromEntries(CHANGE_SETTINGS.map(key => [key, set[key] ?? null])),
          ownCalculatorValues: own.map(r => ({ calculator: r.calculator_name, field: r.field_name, value: Number(r.value), reason: r.reason })),
          measurement: await this.measurement(item),
        }),
      };
    }
    if (name === 'get_applied_cost') {
      const table = await this.services.costTables.forItem(this.bomItemId, accessToken);
      const money = moneyIn(table.display);
      const rows = table.rows.filter(r => r.kind !== 'group').map(r => ({ row: r, machine: machineCycle(r) })).map(({ row: r, machine }) => ({
        kind: r.kind, name: r.name,
        ...Object.fromEntries(Object.entries({
          costPerPart: r.kind === 'phase' ? null : money(r.values.pieceCost), material: r.kind === 'part' ? money(r.values.materialCost) : null, process: r.kind === 'part' ? money(r.values.processCost) : null,
          setup: money(r.values.amortizedBatchSetup), toolingPerPart: money(r.values.tooling), toolingInvestment: money(r.values.capitalInvestment), cycleSeconds: r.values.laborTimeSec,
          machine: r.values.machineName, machineRatePerHour: money(r.values.machineRate), partsPerCycle: r.values.partsPerCycle, quantityAYear: r.values.annualVolume,
          massKg: r.values.finishMassKg, materialPerKg: money(r.values.materialUnitCost),
        }).filter(([, value]) => value !== null && value !== undefined && value !== '')),
        ...(machine !== null ? { machineCycleSeconds: machine } : {}),
        ...(r.edits?.laborTimeSec?.kind === 'calculator' ? { canSetTime: true } : {}),
        ...(r.status === 'attention' && r.statusNote ? { note: r.statusNote } : {}),
      }));
      // The price the part is quoted at: read from the table, which works it out from the stored cost and the factory's rates.
      const exWorks = table.quote
        ? quoteForModel(table.quote, money)
        : { unavailable: 'The part has no ex-works quote: no cost is applied, or the factory it is made in has no quote rates on file.' };
      // What a person removed from this part's cost: left out of every costing until it is put back (bom-items/excluded-operations.ts).
      const removed = excludedOperationsOf((await this.services.bomItems.findOne(this.bomItemId, userId, accessToken)).scenarioOverrides);
      return {
        title, detail: `${rows.filter(r => r.kind === 'process').length} operations`,
        content: fitToBudget({
          ...currencyOf(table.display), unit: 'every cost is per part unless it says investment or per hour or per kg', rows, exWorksQuote: exWorks,
          ...(removed.length > 0 ? { removedOperations: removed, removedNote: 'Removed from this cost by a person, and left out of every costing until put back (change_cost_inputs operations, excluded false). The cost above is without them: say so when the cost is read out.' } : {}),
        }),
      };
    }
    if (name === 'set_display_currency') return this.showIn(input, title);
    if (name === 'get_quote_rates') {
      const factories = await this.services.quoteRates.list(accessToken, this.caller.organizationId || null);
      return {
        title, detail: `${factories.length} ${factories.length === 1 ? 'factory' : 'factories'}`,
        content: fitToBudget({
          unit: 'percent; material overhead is of the material cost, process overhead of the process cost, the others of the part cost',
          factories: factories.map(f => ({ factory: f.location, ratesAre: f.source === 'organization' ? "the company's own" : 'the default', ...f.rates })),
        }),
      };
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
    if (name === 'get_part_features') {
      const features = await this.features();
      if (features.length === 0) return { title, detail: 'Nothing to show', content: JSON.stringify({ features: [], note: "The part's 3D model has no numbered faces, so nothing of it can be highlighted." }) };
      return {
        title, detail: `${features.length} to show`,
        content: fitToBudget({ features: features.map(f => ({ id: f.id, name: f.label, kind: f.kind, count: f.occurrences.length })) }),
      };
    }
    if (name === 'show_features') return this.show(input, title);
    if (name === 'get_dfm_findings') return this.dfmFindings(title);
    if (name === 'get_tolerances') return this.tolerancesOfPart(title);
    if (name === 'get_drawing_check') return this.drawingCheckOfPart(title);
    if (name === 'get_drawing_reading') return this.drawingReadingOfPart(title);
    if (name === GET_BLANK_COMPARISON) return this.blankComparison(title);
    if (name === GET_MEASURED_TIMES) return this.measuredTimes(title);
    if (name === GET_INSPECTION_PLAN) return this.inspectionPlanOfPart(title);
    if (name === 'get_routes') return this.routes(title);
    if (name === 'get_cost_by_region') return this.costByRegion(title);
    if (name === 'get_machine_rates_by_region') return this.ratesByRegion(input, title);
    if (name === 'get_route_cost') return this.routeCost(input, title);
    if (name === 'search_reference_data') return this.referenceData(input, title);
    if (name === 'read_reference_table') return this.referenceTable(input, title);
    if (name === SHOW_VIEW) return this.showView(input, title);
    if (name === 'change_cost_inputs') return this.change(input, title);
    return refusal(title, `There is no tool called ${name}.`);
  }

  /** The country the part is made in, its regions, and the one the part is costed in (null for a country with no regions). */
  private async partRegions(): Promise<{ location: string; regions: RegionChoice[]; own: RegionChoice | null }> {
    const { userId, accessToken } = this.caller;
    const item = await this.services.bomItems.findOne(this.bomItemId, userId, accessToken) as unknown as { scenarioOverrides?: Row | null };
    const location = words(item.scenarioOverrides?.['location']);
    const regions: RegionChoice[] = location ? await this.services.regions.regions(location, accessToken) : [];
    return { location, regions, own: regionOfPart(regions, namedCostRegion(item.scenarioOverrides)) };
  }

  /**
   * The part's cost in every region of its country: the route it is costed on is priced now by the cost engines at each region's rates,
   * and the part's applied cost is carried to each region by the difference in that process cost (its material and tooling are the
   * same in every region). Nothing is written: each costing asks for its region (runAskingCostRegion) and reads through a cache of its
   * own, so one region's rates are never another's.
   */
  private async costByRegion(title: string): Promise<StudioToolOutcome> {
    const { userId, accessToken } = this.caller;
    const { location, regions, own } = await this.partRegions();
    if (location === '') return refusal(title, 'The part has no place it is made in yet, so it has no cost by region. Ask where it is made.');
    if (regions.length === 0) return { title, detail: 'No regions', content: JSON.stringify({ madeIn: location, regions: [], note: `${location} has no regions on file: a part made there is costed with one set of rates.` }) };
    const applied = await this.services.routes.appliedRoute(this.bomItemId, accessToken);
    if (applied.custom) return refusal(title, "The part's route was built by hand in the Workflow Builder: the engines price their own routes by region, not that one. Its region is set on the part's own page.");
    if (!applied.routeId) return refusal(title, 'The part has no applied cost yet, so there is nothing to carry to another region. Cost it first.');
    const table = await this.services.costTables.forItem(this.bomItemId, accessToken);
    const stored = totalsOf(table);
    const costs: RegionCost[] = [];
    let currency: string | null = null;
    for (const region of regions) {
      try {
        const comparison = await runWithFreshRequestCache(() => runAskingCostRegion(region.isDefault ? null : region.region, () =>
          this.services.costing.getRouteComparison(this.bomItemId, userId, accessToken, undefined, location)));
        currency ??= words((comparison as unknown as { currency?: string }).currency) || null;
        const route = comparison.routes.find(r => r.routeId === applied.routeId);
        const process = typeof route?.totalProcessCost === 'number' && Number.isFinite(route.totalProcessCost) ? route.totalProcessCost : null;
        costs.push({ region, process, ...(process == null ? { failed: 'The engines do not price the route the part is costed on there.' } : {}) });
      } catch (error) {
        costs.push({ region, process: null, failed: error instanceof HttpException ? messageOf(error) : 'The cost engines did not price it.' });
      }
    }
    // The comparison writes money in the currency the part is shown in, as the stored table is shown; were they ever two, no total is carried over.
    const display = table.display;
    const sameCurrency = currency === null || currency === display.currency;
    const shown = (usd: number | null): number | null => (usd == null ? null : usd * display.fromUsd);
    const money = moneyIn({ currency: currency ?? display.currency, symbol: sameCurrency ? display.symbol : CURRENCY_SYMBOLS[currency ?? ''] ?? '', fromUsd: 1, note: null });
    const local = (value: number | null | undefined, code: string | null | undefined): string | null => (value == null ? null : `${CURRENCY_SYMBOLS[code ?? ''] ?? `${code ?? ''} `}${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
    const lines = regionCostLines(costs, own, sameCurrency ? shown(stored.total) : null);
    const storedProcess = stored.process == null ? null : (shown(stored.process) ?? 0) + (shown(stored.setup) ?? 0);
    const older = sameCurrency && appliedIsOlder(lines.find(line => line.own)?.process ?? null, storedProcess);
    return {
      title, detail: `${lines.length} ${lines.length === 1 ? 'region' : 'regions'} of ${location}`,
      content: fitToBudget({
        madeIn: location, costedInNow: own?.name ?? null, currency: currency ?? display.currency,
        whatTheFiguresAre: "process is the process cost per part of the route the part is costed on, setups included, as the cost engines price it now at each region's machine, labour and power rates. costPerPart is the part's applied cost per part with the difference in that process cost: its material and its tooling are the same in every region. The ex-works quote is not in it.",
        ...(older ? { theAppliedCostIsOlder: "The part's applied cost was computed before a rate or a time last changed, so its own region's process cost here is not the one in get_applied_cost. The difference between regions holds. Say so, and that any change applied to the part brings its applied cost up to date." } : {}),
        regions: lines.map(line => ({
          region: line.region.name, ...(line.own ? { thePartIsCostedHere: true } : {}), ...(line.region.isDefault ? { theCountrysDefault: true } : {}),
          costPerPart: money(line.costPerPart), process: money(line.process),
          ...(line.own || line.againstOwn == null ? {} : { againstTheRegionItIsCostedIn: `${line.againstOwn > 0.0005 ? '+' : line.againstOwn < -0.0005 ? '-' : ''}${money(Math.abs(line.againstOwn)) ?? ''}` }),
          powerPerKwh: local(line.region.electricityPerKwh, line.region.currency), factoryRentPerM2AMonth: local(line.region.rentPerM2Month, line.region.currency),
          ...(line.failed ? { notPriced: line.failed } : {}),
        })),
      }),
    };
  }

  /** A few machines' hour rate and operator rate in every region of the country the part is made in, the cheapest region first. */
  private async ratesByRegion(input: Row, title: string): Promise<StudioToolOutcome> {
    const { userId, accessToken } = this.caller;
    const search = words(input['search'], 120), processGroup = words(input['processGroup'], 80);
    if (search === '') return refusal(title, 'Give the machine name or kind to look for.');
    const { location, regions, own } = await this.partRegions();
    if (location === '') return refusal(title, 'The part has no place it is made in yet. Ask where it is made.');
    if (regions.length === 0) return { title, detail: 'No regions', content: JSON.stringify({ madeIn: location, machines: [], note: `${location} has no regions on file: its machines have one rate each (search_machine_rates).` }) };
    const list = await this.services.machines.findAll(plainToInstance(QueryMHRDto, { search, location, limit: 6, ...(processGroup ? { processGroup } : {}) }), userId, accessToken);
    const machines = list.records as unknown as Row[];
    const rates = await this.services.regions.ratesOfMachines(machines.map(m => String(m['id'])), accessToken);
    const nameOf = new Map(regions.map(r => [r.region, r]));
    const at = (value: number | null, currency: string): string | null => (value == null ? null : `${CURRENCY_SYMBOLS[currency] ?? `${currency} `}${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
    return {
      title, detail: `${machines.length} of ${list.total} ${list.total === 1 ? 'machine' : 'machines'}`,
      content: fitToBudget({
        madeIn: location, thePartIsCostedIn: own?.name ?? null, found: list.total, unit: 'Each rate is for one hour, in the currency written with it. together is the machine with one operator.',
        machines: machines.map(machine => {
          const own = rates.filter(r => r.machineId === String(machine['id']) && nameOf.has(r.region))
            .map(r => ({ r, together: r.machineRate + (r.labourRate ?? 0) })).sort((a, b) => a.together - b.together);
          return {
            machine: words(machine['machineName'], 120), processGroup: words(machine['processGroup']) || null, kind: words(machine['machineClass']) || null,
            ...(own.length === 0 ? { note: 'Not rated by region: it has one stored rate (search_machine_rates).' } : {}),
            regions: own.map(({ r, together }) => ({
              region: nameOf.get(r.region)?.name ?? r.region, ...(nameOf.get(r.region)?.isDefault ? { theCountrysDefault: true } : {}),
              machineAnHour: at(r.machineRate, r.currency), operatorAnHour: at(r.labourRate, r.currency), together: at(together, r.currency),
            })),
          };
        }),
      }),
    };
  }

  /**
   * The routes the part's process offers, priced by the cost engines as the part stands now, with the one that is applied and the one
   * the engine recommends. Money is written in the comparison's own currency; a route's cost is without its tooling.
   */
  private async routes(title: string): Promise<StudioToolOutcome> {
    const { userId, accessToken } = this.caller;
    const item = await this.services.bomItems.findOne(this.bomItemId, userId, accessToken) as unknown as { scenarioOverrides?: Row | null };
    const location = words(item.scenarioOverrides?.['location']);
    if (location === '') return refusal(title, 'The part has no place it is made in yet, so its routes are not priced. Ask where it is made.');
    const [comparison, applied] = await Promise.all([
      this.services.costing.getRouteComparison(this.bomItemId, userId, accessToken, undefined, location),
      this.services.routes.appliedRoute(this.bomItemId, accessToken),
    ]);
    const { currency, currencySymbol } = comparison as unknown as { currency?: string; currencySymbol?: string };
    const money = moneyIn({ currency: currency ?? 'USD', symbol: currencySymbol ?? '', fromUsd: 1, note: null });
    const routes = comparison.routes.map(route => ({
      id: route.routeId, name: route.routeLabel, costPerPartWithoutTooling: money(route.totalCost), cycleMinutes: Math.round(route.cycleTimes.totalMin * 1000) / 1000, ...setupsOf(route),
      canMakeThePart: route.isFeasible && route.capability.overallCapable && route.compatibility?.status !== 'incompatible', fullyCosted: route.dataComplete,
      ...(route.routeId === applied.routeId ? { applied: true } : {}), ...(route.routeId === comparison.recommendedRouteId ? { recommended: true } : {}),
      ...(route.capability.warnings[0] ? { note: route.capability.warnings[0] } : {}),
    }));
    return {
      title, detail: `${routes.length} ${routes.length === 1 ? 'route' : 'routes'}`,
      content: fitToBudget({
        currency: currency ?? 'USD', appliedRouteId: applied.routeId, ...(applied.custom ? { appliedRouteBuiltByHand: true } : {}), recommendedRouteId: comparison.recommendedRouteId,
        routes, ...(comparison.noCompatibleProcessMessage ? { note: comparison.noCompatibleProcessMessage } : {}),
      }),
    };
  }

  /** The part's routes in full, as the engines price them now, or why they are not priced. */
  private async priced(): Promise<{ priced: PricedRoutes } | { error: string }> {
    const { userId, accessToken } = this.caller;
    const item = await this.services.bomItems.findOne(this.bomItemId, userId, accessToken) as unknown as { scenarioOverrides?: Row | null };
    const location = words(item.scenarioOverrides?.['location']);
    if (location === '') return { error: 'The part has no place it is made in yet, so its routes are not priced. Ask where it is made.' };
    const [comparison, applied] = await Promise.all([
      this.services.costing.getRouteComparison(this.bomItemId, userId, accessToken, undefined, location),
      this.services.routes.appliedRoute(this.bomItemId, accessToken),
    ]);
    return { priced: pricedRoutes(comparison, applied.routeId) };
  }

  /** One route as a tool result states it: every figure written as the panel writes money, in the comparison's currency. */
  private static routeForModel(route: RouteCost, money: Money): Row {
    return {
      id: route.id, name: route.name, ...(route.applied ? { applied: true } : {}), ...(route.recommended ? { recommended: true } : {}),
      canMakeThePart: route.canMake, fullyCosted: route.fullyCosted,
      costPerPartWithoutTooling: money(route.costPerPart), costPerPartWithTooling: money(route.costPerPartWithTooling),
      material: money(route.material), process: money(route.process),
      cycleMinutes: route.cycleMinutes === null ? null : Math.round(route.cycleMinutes * 1000) / 1000, ...(route.setups !== null ? { setups: route.setups } : {}), ...(route.machines.length > 0 ? { setupsByMachine: route.machines } : {}),
      operations: route.operations.map(op => ({
        name: op.name, ...(op.group ? { group: op.group } : {}), cycleMinutes: op.cycleMinutes === null ? null : Math.round(op.cycleMinutes * 1000) / 1000,
        setup: money(op.setup), run: money(op.run), costPerPart: money(op.cost),
      })),
      ...(route.toolingInvestment !== null ? { tooling: { investment: money(route.toolingInvestment), perPart: money(route.toolingPerPart) } } : {}),
      ...(route.notes.length > 0 ? { theEnginesSay: route.notes } : {}),
    };
  }

  /** One route of the part in full, read from the engines' comparison. Nothing is applied. */
  private async routeCost(input: Row, title: string): Promise<StudioToolOutcome> {
    const all = await this.priced();
    if ('error' in all) return refusal(title, all.error);
    const found = findRoute(all.priced.routes, words(input['route'], 120));
    if ('error' in found) return refusal(title, found.error);
    const { currency, symbol } = all.priced;
    return {
      title, detail: found.route.name,
      content: fitToBudget({
        currency, unit: 'every cost is per part unless it says investment; nothing was changed',
        route: StudioToolRunner.routeForModel(found.route, moneyIn({ currency, symbol, fromUsd: 1, note: null })),
      }),
    };
  }

  /** The reference data the engines read: the domains, or one domain's variables and the names of its lookup tables. */
  private async referenceData(input: Row, title: string): Promise<StudioToolOutcome> {
    const domain = words(input['domain'], 80), search = words(input['search'], 120);
    if (domain === '') {
      const domains = referenceDomainList();
      return { title, detail: `${domains.length} domains`, content: fitToBudget({ domains: domains.map(d => ({ domain: d.key, name: d.label })), note: 'Give one as `domain` to read its variables and table names.' }) };
    }
    if (!isReferenceDomain(domain)) return refusal(title, `"${domain}" is not a reference data domain. Call this tool without a domain for the list.`);
    const listed = await this.services.processes.getDomainVariables(domain, this.caller.accessToken, search || undefined);
    const rows = listed.variables as { category?: unknown; key?: unknown; value?: unknown; unitType?: unknown; notes?: unknown }[];
    const tables = rows.filter(r => r.category === 'lookup_table').map(r => words(r.key, 160)).filter(Boolean);
    const variables = rows.filter(r => r.category !== 'lookup_table');
    return {
      title, detail: `${variables.length} ${variables.length === 1 ? 'variable' : 'variables'}, ${tables.length} ${tables.length === 1 ? 'table' : 'tables'}${search ? ` for "${search}"` : ''}`,
      content: fitToBudget({
        domain, ...(search ? { search } : {}),
        variables: variables.slice(0, MAX_REFERENCE_VARIABLES).map(r => ({ name: words(r.key, 160), value: r.value ?? null, ...(words(r.unitType, 40) ? { unit: words(r.unitType, 40) } : {}), category: words(r.category, 60), ...(words(r.notes, 200) ? { notes: words(r.notes, 200) } : {}) })),
        ...(variables.length > MAX_REFERENCE_VARIABLES ? { moreVariables: variables.length - MAX_REFERENCE_VARIABLES, narrowWith: 'search' } : {}),
        lookupTables: tables.slice(0, MAX_REFERENCE_TABLES),
        ...(tables.length > MAX_REFERENCE_TABLES ? { moreTables: tables.length - MAX_REFERENCE_TABLES } : {}),
      }),
    };
  }

  /** One lookup table of the reference data: its columns, and its rows (those that hold the words searched for). */
  private async referenceTable(input: Row, title: string): Promise<StudioToolOutcome> {
    const domain = words(input['domain'], 80), table = words(input['table'], 200), search = words(input['search'], 120).toLowerCase();
    if (!isReferenceDomain(domain)) return refusal(title, `"${domain}" is not a reference data domain. search_reference_data lists them.`);
    if (table === '') return refusal(title, 'Name the table, as search_reference_data lists it.');
    const read = await this.services.processes.getReferenceLookup(domain, table, this.caller.accessToken);
    const rows = search ? read.rows.filter(row => JSON.stringify(row).toLowerCase().includes(search)) : read.rows;
    return {
      title, detail: `${table}: ${rows.length} ${rows.length === 1 ? 'row' : 'rows'}`,
      content: fitToBudget({ domain, table: read.key, source: read.sourceVersion, columns: read.columns, rows: rows.slice(0, MAX_REFERENCE_ROWS), ...(rows.length > MAX_REFERENCE_ROWS ? { moreRows: rows.length - MAX_REFERENCE_ROWS, narrowWith: 'search' } : {}) }),
    };
  }

  /**
   * Puts a view in the panel beside the chat. What the chat wrote is checked first: a number in it that no tool returned in this turn
   * refuses the whole view. The blocks it only named are then filled from the engines' route comparison, as it prices the part now.
   */
  private async showView(input: Row, title: string): Promise<StudioToolOutcome> {
    const asked = viewFrom(input);
    if ('error' in asked) return refusal(title, asked.error);
    const invented = ungroundedInView(asked.view, [...this.given, ...this.changed]);
    if (invented.length > 0) {
      return refusal(title, `${invented.slice(0, 6).map(i => `${i.value} in ${i.where}`).join(', ')}: not ${invented.length === 1 ? 'a number' : 'numbers'} a tool returned in this turn. Write figures as the tools wrote them (read them again with a tool if they are from an earlier message), or leave them out.`);
    }
    const all = asked.view.blocks.some(block => block.kind === 'route' || block.kind === 'routes') ? await this.priced() : null;
    if (all && 'error' in all) return refusal(title, all.error);
    const blocks: ViewBlock[] = [];
    const filled: Row[] = [];
    let pressable = 0;
    for (const block of asked.view.blocks) {
      if (block.kind === 'list') {
        const entries = await this.entries(block.entries);
        if ('error' in entries) return refusal(title, entries.error);
        pressable += entries.entries.filter(entry => entry.shown !== null).length;
        blocks.push({ kind: 'list', title: block.title, entries: entries.entries });
        continue;
      }
      if (block.kind === 'route' || block.kind === 'routes') {
        if (!all) continue;
        const { currency, symbol, routes } = all.priced, money = moneyIn({ currency, symbol, fromUsd: 1, note: null });
        if (block.kind === 'routes') {
          // Side by side the routes are drawn without their operations: those are a route's own block.
          blocks.push({ kind: 'routes', currency, symbol, routes: routes.map(r => ({ ...r, operations: [] })) });
          filled.push({ kind: 'routes', currency, routes: routes.map(r => ({ name: r.name, canMakeThePart: r.canMake, costPerPartWithoutTooling: money(r.costPerPart), ...(r.applied ? { applied: true } : {}), ...(r.recommended ? { recommended: true } : {}) })) });
          continue;
        }
        const found = findRoute(routes, block.route);
        if ('error' in found) return refusal(title, found.error);
        blocks.push({ kind: 'route', currency, symbol, route: found.route });
        filled.push({ kind: 'route', currency, name: found.route.name, canMakeThePart: found.route.canMake, costPerPartWithoutTooling: money(found.route.costPerPart), costPerPartWithTooling: money(found.route.costPerPartWithTooling) });
      } else if (block.kind === 'bars') {
        const bars = barsFrom(block.items);
        if ('error' in bars) return refusal(title, bars.error);
        blocks.push({ kind: 'bars', title: block.title, items: bars.items });
      } else {
        blocks.push(block);
      }
    }
    const item = await this.services.bomItems.findOne(this.bomItemId, this.caller.userId, this.caller.accessToken) as unknown as { scenarioOverrides?: Row | null };
    const view: StudioView = { title: asked.view.title, place: asked.view.place, blocks, revision: appliedRevision(item.scenarioOverrides ?? {}) };
    const inChat = view.place === 'chat';
    return {
      title: inChat ? 'Making a card in the chat' : 'Putting it in the panel', detail: view.title,
      content: JSON.stringify({
        shown: true, place: view.place, title: view.title, blocks: blocks.map(block => block.kind), ...(filled.length > 0 ? { filledByTheApplication: filled } : {}),
        ...(pressable > 0 ? { entriesThePersonCanPress: pressable } : {}),
        note: `${inChat ? 'The card is in the chat now, right above your words' : 'The panel beside the chat shows it now'}. Say in a sentence or two what it shows; do not repeat its ${pressable > 0 ? 'entries or ' : ''}figures at length.${pressable > 0 ? ' Nothing is lit up yet: the person presses an entry to see it in the 3D model.' : ''}`,
      }),
      view: { bomItemId: this.bomItemId, ...view },
    };
  }

  /** The part's design-for-manufacturing findings, read once in the turn. */
  private async dfm(): Promise<PartDfm> {
    return (await this.dfmReport()).model;
  }

  /**
   * The part's unified DFM report (dfm/dfm.service.ts), read once in the turn: the 3D engine's result (`model`, whose ids d1.. light up
   * places) and the drawing's findings and open points. A part with no 3D model has a model result that is not judged.
   */
  private dfmReport(): Promise<{ report: DfmReport; model: PartDfm }> {
    this.dfmRead ??= this.services.dfm.partReport(this.bomItemId, { userId: this.caller.userId, token: this.caller.accessToken }).then(({ report, model }) => ({
      report,
      model: model ?? { engine: 'machining', judged: false, issues: [], passed: 0, notJudged: [], notes: ['The part has no 3D model: the checks that need the solid are not run.'], outcomes: [] },
    }));
    return this.dfmRead;
  }

  /** The findings as the model reads them: each with its id, in the engine's own words, and how many places it has in the 3D model. */
  private async dfmFindings(title: string): Promise<StudioToolOutcome> {
    const { model: dfm, report } = await this.dfmReport();
    // What the drawing says, worked by code from the reading and the memory/ capability tables: no place in the 3D model, so no id to light up.
    const drawing = report.findings.filter(f => f.path === '2d').slice(0, MAX_DFM_ISSUES).map(f => ({
      severity: f.severity, rule: f.check, issue: f.title, ...(f.limit ? { limit: f.limit } : {}), advice: f.recommendation, confidence: f.confidence,
      evidence: f.evidence.map(e => e.says).slice(0, 3),
    }));
    const fromTheDrawing = report.inputs.drawing ? {
      fromTheDrawing: { findings: drawing, ...(report.missing.length ? { missingOrUnsure: report.missing.slice(0, 12).map(m => ({ kind: m.kind, what: m.what, why: m.why })) } : {}) },
    } : {};
    if (!dfm.judged) {
      return {
        title, detail: report.inputs.drawing ? `Not judged on a 3D model; ${drawing.length} from the drawing` : 'Not judged',
        content: fitToBudget({
          checkedAs: dfm.engine, judged: false, why: dfm.notes.join(' ') || `The part has no analysis the ${dfm.engine} checks can judge.`, ...fromTheDrawing,
          note: "There are no 3D engine findings to state: walls, tool access, undercuts and draft are not judged without the solid, and must not be said to be fine. The drawing's findings may be listed (without `features`). What stands out of the part's own features (get_part_features) may be said as an observation, not as a finding.",
        }),
      };
    }
    const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
    return {
      title, detail: `${count(dfm.issues.length, 'finding', 'findings')}, ${count(dfm.passed, 'check', 'checks')} met`,
      content: fitToBudget({
        checkedAs: dfm.engine, judged: true,
        findings: dfm.issues.map(issue => ({
          id: issue.id, severity: issue.severity, rule: issue.rule, issue: issue.issue, ...(issue.limit ? { limit: issue.limit } : {}), ...(issue.advice ? { advice: issue.advice } : {}),
          placesInThe3DModel: issue.places.length,
        })),
        checksMet: dfm.passed, ...(dfm.notJudged.length > 0 ? { couldNotBeJudged: dfm.notJudged } : {}), ...(dfm.notes.length > 0 ? { notes: dfm.notes } : {}),
        ...fromTheDrawing,
        note: "To show them, make a list in show_view with one entry for each finding and the finding's id in the entry's `features`: the person then presses an entry to light up that finding alone. The drawing's findings have no id and no place in the 3D model: list them without `features`.",
      }),
    };
  }

  /**
   * The entries of a list as the page draws them: each with the faces of exactly what it names, so pressing it lights up that alone.
   * A feature id gives all its occurrences (or the one asked for); a finding's or a tolerance group's id gives its own places. Every id
   * must be one the part has: nothing is shown on a guess. An entry that names nothing, or whose finding has no place in the 3D model,
   * is drawn but cannot be pressed.
   */
  private async entries(asked: readonly AskedEntry[]): Promise<{ entries: ListEntry[] } | { error: string }> {
    const named = asked.flatMap(entry => entry.features);
    const features = named.length > 0 ? await this.features() : [];
    const linked = await this.linked(named);
    const entries: ListEntry[] = [];
    for (const entry of asked) {
      const links = entry.features.filter(id => LINKED_ID.test(id)), own = entry.features.filter(id => !LINKED_ID.test(id));
      const found = own.map(id => features.find(feature => feature.id === id));
      const unknown = [...links.filter(id => !linked.has(id)), ...own.filter((_, index) => !found[index])];
      if (unknown.length > 0) {
        return { error: `"${entry.title}": ${unknown.join(', ')} ${unknown.length === 1 ? 'is not an id' : 'are not ids'} of this part. A feature's id comes from get_part_features, a finding's from get_dfm_findings, a tolerance group's from get_tolerances, an item's of the drawing check from get_drawing_check, a kind of the blank's faces from get_blank_comparison, a group's of the inspection plan from get_inspection_plan: read them in this turn and use their ids.` };
      }
      const parts = found.filter((feature): feature is PartFeature => feature !== undefined), known = links.flatMap(id => linked.get(id) ?? []);
      const one = parts.length === 1 && known.length === 0 ? parts[0] : undefined;
      if (entry.occurrence !== null && (!one || !Number.isInteger(entry.occurrence) || entry.occurrence < 1 || entry.occurrence > one.occurrences.length)) {
        return { error: `"${entry.title}": ${one ? `"${one.label}" has ${one.occurrences.length}, so occurrence is a whole number from 1 to ${one.occurrences.length}` : 'occurrence needs exactly one feature id and no finding, tolerance group, drawing check item, kind of blank face or inspection group'}. Leave it out for all of them.` };
      }
      const single = one && entry.occurrence !== null ? one.occurrences[entry.occurrence - 1] : undefined;
      const faces = single ? [single] : [...parts.flatMap(feature => feature.occurrences), ...known.flatMap(link => link.places)];
      // What the person's next message is about: the features named, and those a link's places are of.
      const ids = [...new Set([...parts.map(feature => feature.id), ...(known.length > 0 ? entriesHolding(features, known.flatMap(link => link.places).flat()) : [])])].slice(0, MAX_SELECTED);
      // An entry that is one finding or one tolerance group is what the engine made of it, whatever the chat wrote: its tone and badge are the engine's.
      const badge = known.length === 1 && parts.length === 0 ? known[0]?.badge ?? null : null;
      entries.push({
        title: entry.title, text: entry.text, value: entry.value, tone: badge?.tone ?? entry.tone ?? 'info', tag: badge?.tag ?? entry.tag,
        shown: faces.length > 0 ? { label: entry.title, faces, occurrence: null, ids, ...(single || known.length > 0 ? { partial: true as const } : {}) } : null,
      });
    }
    return { entries };
  }

  /** What the ids of findings and tolerance groups among these are linked to. Each engine is read once in the turn, and only when one of its ids is named. */
  private async linked(ids: readonly string[]): Promise<Map<string, Linked>> {
    const found = new Map<string, Linked>();
    if (ids.some(id => id.startsWith('d') && LINKED_ID.test(id))) for (const issue of (await this.dfm()).issues) found.set(issue.id, { places: issue.places, badge: SEVERITY_TONE[issue.severity] });
    if (ids.some(id => id.startsWith('t') && LINKED_ID.test(id))) for (const group of (await this.tolerances()).groups) found.set(group.id, { places: group.places, badge: VERDICT_TONE[group.verdict] });
    if (ids.some(id => id.startsWith('c') && LINKED_ID.test(id))) for (const item of (await this.drawingCheck()).items) found.set(item.id, { places: item.places, badge: OUTCOME_TONE[item.outcome] });
    if (ids.some(id => id.startsWith('b') && LINKED_ID.test(id))) for (const group of (await this.blankFaces()).groups) found.set(group.id, { places: [group.faces], badge: BLANK_TONE[group.state] });
    if (ids.some(id => id.startsWith('i') && LINKED_ID.test(id))) for (const group of (await this.inspection()).groups) found.set(group.id, { places: group.places, badge: GAUGE_TONE[group.verdict] });
    return found;
  }

  /**
   * The part's drawing against its 3D model, read once in the turn: the facts both carry are the cost summary's own comparison, and the
   * drawing's tolerances are the tolerance engine's reading of the part. A cost summary that cannot be made (no place, no material yet)
   * leaves the facts out, and the tolerances are still read.
   */
  private drawingCheck(): Promise<PartDrawingCheck & { hasDrawing: boolean; drawingOnly: boolean }> {
    this.drawingCheckRead ??= (async () => {
      const { userId, accessToken } = this.caller;
      const item = await this.services.bomItems.findOne(this.bomItemId, userId, accessToken) as unknown as { featureGraph?: unknown; scenarioOverrides?: Row | null; drawingIntelligence?: unknown; file2dPath?: unknown };
      const location = words(item.scenarioOverrides?.['location']);
      const [view, facts] = await Promise.all([
        this.services.tolerances.get(this.bomItemId, accessToken),
        location === '' ? Promise.resolve([]) : this.services.costing.getCostSummary(this.bomItemId, userId, accessToken, undefined, location).then(summary => summary.drawingCadConsistency ?? [], () => []),
      ]);
      const check = partDrawingCheck(facts, view.detection, view.instances, item.featureGraph);
      const fromDrawing = view.detection.detected.some(d => d.origin === 'drawing') || view.detection.general !== null;
      const model = item as { file3dPath?: unknown; fileStepPath?: unknown };
      return {
        ...check, hasDrawing: fromDrawing || facts.length > 0 || item.drawingIntelligence != null || words(item.file2dPath) !== '',
        // A part with a drawing file and no model file: the state the part's page calls "Drawing only" (geometry-state.ts).
        drawingOnly: words(item.file2dPath) !== '' && words(model.file3dPath) === '' && words(model.fileStepPath) === '',
      };
    })();
    return this.drawingCheckRead;
  }

  /** The comparison as the model reads it: each item with its id, what each file states, how they stand, and the engine's reason. */
  private async drawingCheckOfPart(title: string): Promise<StudioToolOutcome> {
    const read = await this.drawingCheck();
    if (!read.hasDrawing) {
      return { title, detail: 'No drawing', content: fitToBudget({ checked: false, why: 'The part has no drawing: there is nothing to compare its 3D model with.', note: 'Say so. Do not compare the model with anything else.' }) };
    }
    // A part with only its drawing has no model to compare it with: "the model has no threads" would then read as a finding.
    if (read.drawingOnly) {
      return { title, detail: 'No 3D model', content: fitToBudget({ checked: false, why: 'The part has no 3D model: its drawing has nothing to be compared with.', note: 'Say so. What the drawing itself states (its holes and threads, its material, its notes) is in get_drawing_reading: call it for any question about the drawing.' }) };
    }
    // What only the model carries is something the drawing does not state: listed, not something that disagrees.
    const open = read.items.filter(item => item.outcome === 'mismatch' || item.outcome === 'to_place' || item.outcome === 'only_drawing').length;
    return {
      title, detail: read.items.length === 0 ? 'Nothing to compare' : open === 0 ? `${read.items.length} read, none to look at` : `${open} of ${read.items.length} to look at`,
      content: fitToBudget({
        checked: true,
        items: read.items.map(item => ({ id: item.id, what: item.what, drawing: item.drawing, model: item.model, outcome: item.outcome, why: item.why, placesInThe3DModel: item.places.length })),
        ...(read.generalTolerance ? { generalToleranceOnTheDrawing: read.generalTolerance } : {}),
        note: read.items.length > 0
          ? "To show them, make a list in show_view with one entry for each item and the item's id in the entry's `features`: the person then presses an entry to light up what it is about. Say first what does not agree (mismatch, to_place, only_drawing). An only_model item is something the drawing does not state: say that, it is not a disagreement. A match or a placed tolerance is the engines' statement, not a judgement of yours: do not add checks of your own."
          : 'The drawing and the model carry no fact the engines compare (no thread, bend, thickness, overall size or tolerance was read off the drawing). Say that nothing could be compared, not that they match.',
      }),
    };
  }

  /** What the part's drawing states, as it was read and kept with the part. */
  private async drawingReadingOfPart(title: string): Promise<StudioToolOutcome> {
    const view = await this.services.tolerances.drawingReadingView(this.bomItemId, this.caller.accessToken);
    if (!view) {
      return { title, detail: 'Not read', content: fitToBudget({ read: false, why: 'No reading of a drawing is kept with this part: it has no drawing, or its drawing has not been read yet.', note: "Say so. A drawing is read when the part is made from it, or by Refresh analysis on the part's own page. Do not say what a drawing states without this reading." }) };
    }
    const reading = partDrawingReading(view);
    return {
      title, detail: `${reading.holeCount} ${reading.holeCount === 1 ? 'hole' : 'holes'}, ${reading.threadedHoleCount} threaded`,
      content: fitToBudget({
        read: true, ...reading,
        note: 'This is what the drawing states. A hole with a `thread` is tapped, or takes a thread insert: threadedHoleCount of them, which is where Tapping in the cost comes from. An item under notReadClearly is for the person to check on the drawing. Say only what is here: a thread, a material or a note that is not here was not read off the drawing.',
      }),
    };
  }

  /** The part's near-net blank as it is kept, with the part's faces by what the blank leaves there: read once in the turn. */
  private blankFaces(): Promise<{ attached: Awaited<ReturnType<BlankModelService['get']>>; groups: BlankFaceGroup[] }> {
    this.blankFacesRead ??= this.services.blankModels.get(this.bomItemId, this.caller.userId, this.caller.accessToken).then(attached => ({ attached, groups: blankFaceGroups(attached) }));
    return this.blankFacesRead;
  }

  /**
   * The part machined from its near-net blank against the same part from stock, both priced by the cost engines as the part stands now.
   * Money is written in the comparison's own currency, as a route's is. A part with no usable blank gives its cost from stock and why.
   */
  private async blankComparison(title: string): Promise<StudioToolOutcome> {
    const { userId, accessToken } = this.caller;
    const item = await this.services.bomItems.findOne(this.bomItemId, userId, accessToken) as unknown as { scenarioOverrides?: { location?: unknown } | null };
    const location = words(item.scenarioOverrides?.location);
    if (location === '') return refusal(title, 'The part has no place it is made in yet, so it is not priced from its blank or from stock. Ask where it is made.');
    const [comparison, { attached, groups }] = await Promise.all([
      this.services.costing.blankCostComparison(this.bomItemId, userId, accessToken, undefined, location),
      this.blankFaces(),
    ]);
    const money = moneyIn({ currency: comparison.currency ?? 'USD', symbol: comparison.currencySymbol ?? '', fromUsd: 1, note: null });
    const read = blankComparisonForModel(comparison, attached, value => money(value));
    const costed = comparison.fromBlank !== null && comparison.blank !== null;
    return {
      title, detail: costed ? `From the blank and from stock${comparison.blank?.fileName ? ` (${words(comparison.blank.fileName, 80)})` : ''}` : attached.fileName ? 'The blank could not be used' : 'No blank attached',
      content: fitToBudget({
        ...read,
        ...(costed && groups.length > 0 ? { toShowIt: "Make a list in show_view with one entry for each kind of face and its id (b1, b2, ...) in the entry's `features`: the person then presses an entry to light up those faces alone." } : {}),
      }),
    };
  }

  /** The part's measured cycle times against their estimates, with the accuracy over every measured part of the organization. */
  private async measuredTimes(title: string): Promise<StudioToolOutcome> {
    const { accessToken } = this.caller;
    // The study is of every measured part: when it cannot be read, the part's own times are still told.
    // So are its CAM programs' times: when those cannot be read, it is told as a part with none.
    const [part, study, cam] = await Promise.all([
      this.services.timeActuals.forItem(this.bomItemId, accessToken), this.services.timeActuals.study(accessToken).catch(() => null),
      this.services.timeActuals.camPrograms(this.bomItemId, accessToken).catch(() => []),
    ]);
    const measured = part.lines.filter(line => line.measured !== null).length;
    return {
      title, detail: part.measurements.length === 0 ? 'Nothing measured yet' : `${measured} of ${part.lines.length} ${part.lines.length === 1 ? 'operation' : 'operations'} measured`,
      content: fitToBudget(measuredTimesForModel(part, study, cam)),
    };
  }

  /** The part's inspection plan in groups, read once in the turn. */
  private inspection(): Promise<{ plan: Awaited<ReturnType<InspectionPlanService['plan']>>; groups: InspectionGroup[] }> {
    this.inspectionRead ??= this.services.inspection.plan(this.bomItemId, this.caller.accessToken).then(plan => ({ plan, groups: inspectionGroups(plan) }));
    return this.inspectionRead;
  }

  /** The inspection plan as the model reads it: each group with its id, what is required, the instrument and the plan's verdict. */
  private async inspectionPlanOfPart(title: string): Promise<StudioToolOutcome> {
    const { plan, groups } = await this.inspection();
    const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
    return {
      title, detail: plan.missing ? 'Not planned' : plan.checks.length === 0 ? 'Nothing to check' : `${count(plan.checks.length, 'tolerance', 'tolerances')}, ${count(plan.instruments.length, 'instrument', 'instruments')}`,
      content: fitToBudget({
        ...inspectionPlanForModel(plan, groups),
        ...(groups.length > 0 ? { toShowIt: "Make a list in show_view with one entry for each group and the group's id (i1, i2, ...) in the entry's `features`: the person then presses an entry to light up that group's features alone." } : {}),
        ...(!plan.missing && plan.checks.length === 0 ? { toEnterOne: 'Here a tolerance is entered with change_cost_inputs "tolerances", on the features the person names.' } : {}),
      }),
    };
  }

  /** The part's tolerances, read once in the turn. */
  private tolerances(): Promise<PartTolerances> {
    this.tolerancesRead ??= this.need().then(({ need, featureGraph }) => partTolerances(need.profile, need.decisions, featureGraph));
    return this.tolerancesRead;
  }

  /** The tolerances as the model reads them: each group with its id, what is required and where it was read, and what the process makes of it. */
  private async tolerancesOfPart(title: string): Promise<StudioToolOutcome> {
    const read = await this.tolerances();
    const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
    return {
      title, detail: read.groups.length > 0 ? `${count(read.groups.reduce((n, group) => n + group.count, 0), 'feature', 'features')} with a requirement` : 'Nothing is required',
      content: fitToBudget({
        judgedAs: read.judgedAs, whatAFinerToleranceDoes: read.note,
        groups: read.groups.map(group => ({
          id: group.id, features: group.what, count: group.count, required: group.required, ...(group.madeBy ? { judgedAgainst: group.madeBy } : {}),
          verdict: group.verdict, ...(group.operations.length > 0 ? { operations: group.operations } : {}), why: group.why, placesInThe3DModel: group.places.length,
        })),
        featuresWithNothingRequired: read.unrequired,
        note: read.groups.length > 0
          ? "To show them, make a list in show_view with one entry for each group and the group's id in the entry's `features`: the person then presses an entry to light up that group alone."
          : "Nothing is required of any feature: the part's drawing and model state no tolerance the engine reads, and none was entered. Each feature comes out as the operation that makes it holds.",
      }),
    };
  }

  /** What the tolerance engine decided of every feature of the part, with the part's analysis: read once in the turn. */
  private need(): Promise<{ need: MachiningNeedView; featureGraph: unknown }> {
    this.needRead ??= (async () => {
      const [need, item] = await Promise.all([
        this.services.tolerances.getMachiningNeed(this.bomItemId, this.caller.accessToken),
        this.services.bomItems.findOne(this.bomItemId, this.caller.userId, this.caller.accessToken) as unknown as Promise<{ featureGraph?: unknown }>,
      ]);
      return { need, featureGraph: item.featureGraph };
    })();
    return this.needRead;
  }

  /**
   * The tolerances a change enters, each on the features it names, by their keys in the part's tolerances. A feature is one of the
   * part's list (f3; `occurrence` picks one of them) or the features of a tolerance group (t1): found by which feature of the part's
   * analysis it is, never by a face it shares with another. A value is the number the person wrote in the unit they wrote it in, put
   * in the category's own unit here, never by the model.
   */
  private async toleranceInputs(raw: unknown): Promise<{ entries: NonNullable<CostChange['tolerances']>; unkeyed: number } | { error: string }> {
    if (raw === undefined || raw === null) return { entries: [], unkeyed: 0 };
    if (!Array.isArray(raw) || raw.length > 20) return { error: 'tolerances is a list of at most 20 entries, each with features, a category and a value.' };
    if (raw.length === 0) return { entries: [], unkeyed: 0 };
    const { need, featureGraph } = await this.need();
    const sources = featureSources(featureGraph);
    const keyOf = new Map(need.decisions.map(d => [`${d.featureId}#${d.occurrenceIndex}`, d.featureKey]));
    const entries = new Map<string, { featureKey: string; category: string; value: number | null }>();
    let unkeyed = 0;
    for (const asked of raw as Row[]) {
      const ids = Array.isArray(asked?.['features']) ? [...new Set(asked['features'].map(id => words(id, 40)).filter(id => id !== ''))] : [];
      const category = words(asked?.['category'], 40), stated = asked?.['value'] ?? null, occurrence = asked?.['occurrence'] ?? null;
      if (ids.length === 0) return { error: 'Each tolerance names the features it is of: ids from get_part_features or get_tolerances.' };
      if (!(GTOL_CATEGORIES as readonly string[]).includes(category)) return { error: `"${category}" is not a kind of tolerance. It is one of: ${GTOL_CATEGORIES.join(', ')}.` };
      if (stated !== null && !(typeof stated === 'number' && Number.isFinite(stated) && stated > 0)) return { error: `${category}: the value is a number above zero, or null to return it to what the drawing or the model states.` };
      if (stated !== null && !this.given.some(g => Math.abs(g - stated) <= 1e-9 * Math.max(1, stated))) {
        return { error: `${stated} for ${category}: not a number the person wrote or a record states. Ask the person for it with ask_person.` };
      }
      // The category's own unit: microns for a roughness, degrees for a bend angle, millimetres for the rest.
      const own = category === 'roughness' || category === 'roughnessRz' ? 'um' : category === 'bendAngleTolerance' ? null : 'mm';
      const unit = asked?.['unit'] === 'um' || asked?.['unit'] === 'mm' ? asked['unit'] : own;
      const value = stated === null || own === null || unit === own ? stated : Number((unit === 'um' ? stated / 1000 : stated * 1000).toPrecision(12));
      if (value !== null) this.given.push(value);              // the same value in the category's own unit: given, as the number written was

      const keys: (string | null)[] = [];
      for (const id of ids) {
        if (/^t\d{1,3}$/.test(id)) {
          const group = (await this.tolerances()).groups.find(g => g.id === id);
          if (!group) return { error: `${id} is not a tolerance group of this part: read get_tolerances in this turn and use its ids.` };
          keys.push(...group.featureKeys, ...Array.from({ length: group.count - group.featureKeys.length }, () => null));
          continue;
        }
        const found = sources.get(id);
        if (!found) return { error: `${id} is not a feature of this part: a tolerance is entered on a feature from get_part_features (f1, f2, ...) or a tolerance group from get_tolerances (t1, ...), not on a kind of surface.` };
        if (occurrence !== null && (ids.length !== 1 || !Number.isInteger(occurrence) || (occurrence as number) < 1 || (occurrence as number) > found.length)) {
          return { error: ids.length !== 1 ? 'occurrence needs exactly one feature id. Leave it out for all of them.' : `${id} has ${found.length}, so occurrence is a whole number from 1 to ${found.length}. Leave it out for all of them.` };
        }
        const picked = occurrence !== null ? [found[(occurrence as number) - 1]] : found;
        keys.push(...picked.map(source => (source ? keyOf.get(`${source.featureId}#${source.occurrenceIndex}`) ?? null : null)));
      }
      const keyed = keys.filter((key): key is string => typeof key === 'string');
      unkeyed += keys.length - keyed.length;
      if (keyed.length === 0) return { error: `${ids.join(', ')}: the part's analysis gives ${keys.length === 1 ? 'this feature' : 'these features'} no lasting id, so a tolerance cannot be entered on ${keys.length === 1 ? 'it' : 'them'}.` };
      for (const featureKey of keyed) entries.set(`${featureKey}\u0000${category}`, { featureKey, category, value });
    }
    if (entries.size > MAX_TOLERANCE_CHANGES) return { error: `That is ${entries.size} tolerances in one change; at most ${MAX_TOLERANCE_CHANGES} are entered at once. Name fewer features.` };
    return { entries: [...entries.values()], unkeyed };
  }

  /** The tolerance groups that hold any of these features, as the engine judges them now: what a change of tolerances came to. */
  private async groupsOf(featureKeys: ReadonlySet<string>): Promise<PartTolerances['groups']> {
    return featureKeys.size === 0 ? [] : (await this.tolerances()).groups.filter(group => group.featureKeys.some(key => featureKeys.has(key)));
  }

  /** What of the part its 3D model can show, read from the part's stored analysis. */
  private async features(): Promise<PartFeature[]> {
    const item = await this.services.bomItems.findOne(this.bomItemId, this.caller.userId, this.caller.accessToken) as unknown as { featureGraph?: unknown };
    return partFeatures(item.featureGraph);
  }

  /** Lights up features of the part in the 3D model beside the chat. Every id must be one the part has: nothing is shown on a guess. */
  private async show(input: Row, title: string): Promise<StudioToolOutcome> {
    const refused = (why: string): StudioToolOutcome => ({ content: JSON.stringify({ shown: false, error: why }), isError: true, title, detail: why });
    const ids = Array.isArray(input['ids']) ? [...new Set(input['ids'].map(id => words(id, 40)).filter(id => id !== ''))] : null;
    if (ids === null || ids.length > MAX_SELECTED) return refused(`ids is a list of at most ${MAX_SELECTED} ids from get_part_features.`);
    if (ids.length === 0) return { title: 'Clearing the highlight', detail: 'Nothing is highlighted', content: JSON.stringify({ shown: [] }), show: { label: '', faces: [], occurrence: null, ids: [] } };
    const features = await this.features();
    const wanted = ids.map(id => features.find(f => f.id === id));
    const unknown = ids.filter((_, index) => !wanted[index]);
    const found = wanted.filter((f): f is PartFeature => f !== undefined);
    if (unknown.length > 0) return refused(`${unknown.join(', ')}: not ${unknown.length === 1 ? 'an id' : 'ids'} of this part. Read get_part_features and use its ids.`);
    const faces = found.flatMap(f => f.occurrences);
    const nth = input['occurrence'] === null || input['occurrence'] === undefined ? null : input['occurrence'];
    if (nth !== null && (found.length !== 1 || !Number.isInteger(nth) || (nth as number) < 1 || (nth as number) > faces.length)) {
      return refused(found.length !== 1 ? 'occurrence needs exactly one id.' : `"${found[0]?.label ?? ''}" has ${faces.length}: occurrence is a whole number from 1 to ${faces.length}, or null for all of them.`);
    }
    const label = found.map(f => f.label).join(', ');
    return {
      title, detail: nth === null ? label : `${label}: ${nth as number} of ${faces.length}`,
      content: JSON.stringify({ shown: found.map(f => ({ id: f.id, name: f.label, count: f.occurrences.length })), ...(nth === null ? {} : { occurrence: nth }) }),
      show: { label, faces, occurrence: nth === null ? null : (nth as number) - 1, ids: found.map(f => f.id) },
    };
  }

  /**
   * Shows the part's cost in another currency. The rate is taken by the application (CostChangeService.showIn); the result says it and
   * gives the cost per part and the quote in that currency, written as the panel writes them, so the answer needs no arithmetic.
   */
  private async showIn(input: Row, title: string): Promise<StudioToolOutcome> {
    const asked = words(input['currency'], 20);
    if (asked === '') return refusal(title, 'Give the currency as its three-letter code: INR for rupees, EUR for euros, USD for dollars.');
    const shown = await this.services.changes.showIn(this.bomItemId, asked, { userId: this.caller.userId, organizationId: this.caller.organizationId, token: this.caller.accessToken });
    // The currency is on file, but the organization's rates cannot say what a dollar is in it for this factory: the cost stays in dollars.
    if (shown.display.currency !== shown.asked) {
      return refusal(title, `The cost could not be shown in ${shown.asked}: the organization's exchange rates have no rate from the dollar to the currency of the factory the part is made in. It is shown in ${shown.display.currency}.`);
    }
    const money = moneyIn(shown.display);
    return {
      title, detail: `Shown in ${shown.display.currency}`,
      content: JSON.stringify({
        shown: true, ...currencyOf(shown.display), costPerPart: money(shown.totals.total), exWorksQuote: money(shown.totals.quote),
        note: 'The panel beside the chat shows this currency now, and every cost figure the tools return from now on is in it. Nothing was costed again.',
      }),
      display: { bomItemId: this.bomItemId, currency: shown.display.currency, symbol: shown.display.symbol },
    };
  }

  private async change(input: Row, title: string): Promise<StudioToolOutcome> {
    if (this.changes >= MAX_CHANGES_PER_TURN) return refusal(title, `At most ${MAX_CHANGES_PER_TURN} changes of one part are made in one turn. Tell the person what was done and ask before going on.`);
    if (this.turn.changes >= MAX_CHANGES_IN_TURN) return refusal(title, `At most ${MAX_CHANGES_IN_TURN} changes are made in one turn, over all the parts. Tell the person which parts were changed and which are left, and go on when they say so.`);
    // A cycle or phase time is one field of the calculator that computed the operation: found in the stored cost table, never guessed.
    const { times, tolerances, ...rest } = input;
    const timed = await this.timeInputs(times);
    if ('error' in timed) return refusal(title, timed.error);
    // A feature's key is of the part's analysis: a new process analyses the part again, so the two are separate changes.
    if (Array.isArray(tolerances) && tolerances.length > 0 && rest['processGroup'] !== undefined) return refusal(title, 'A tolerance and the process are changed in separate calls: change the process first, then read the features again.');
    const toleranced = await this.toleranceInputs(tolerances);
    if ('error' in toleranced) return refusal(title, toleranced.error);
    const merged = {
      ...rest,
      ...(timed.inputs.length > 0 ? { calculatorInputs: [...(Array.isArray(rest['calculatorInputs']) ? rest['calculatorInputs'] as unknown[] : []), ...timed.inputs] } : {}),
      ...(toleranced.entries.length > 0 ? { tolerances: toleranced.entries } : {}),
    };
    // The same checks as the route: only the fields a change has, each a value of its kind. A cost field does not exist.
    const change = plainToInstance(CostChangeBodyDto, merged);
    const problems = await validate(change, { whitelist: true, forbidNonWhitelisted: true });
    if (problems.length > 0) return refusal(title, `The change is not one that can be made: ${reasonsOf(problems).slice(0, 4).join('; ')}.`);
    const invented = ungrounded(change as CostChange, this.given);
    if (invented.length > 0) {
      return refusal(title, `${invented.map(i => `${i.value} for ${i.what}`).join(', ')}: not a number the person wrote or a record states. Ask the person for it with ask_person.`);
    }
    // A region is one of the country the part is (or is being) made in, written as its key; the default region is kept as none named.
    const askedRegion = change.scenario?.region;
    if (typeof askedRegion === 'string') {
      const country = change.scenario?.location ?? (await this.partRegions()).location;
      const regions = country ? await this.services.regions.regions(country, this.caller.accessToken) : [];
      const found = regionNamed(regions, askedRegion);
      if (!found) {
        return refusal(title, regions.length === 0 ? `${country || 'The part'} has no regions on file: it is costed with one set of rates.`
          : `"${words(askedRegion, 60)}" is not one region of ${country}. Its regions are: ${regions.map(r => r.name).join('; ')}. Ask the person which one with ask_person, or use the one they named.`);
      }
      (change.scenario as { region?: string | null }).region = found.isDefault ? null : found.region;
    }
    const grade = change.scenario?.materialGrade;
    if (grade !== undefined) {
      const exact = await this.gradeAsWritten(grade);
      if ('error' in exact) return refusal(title, exact.error);
      (change.scenario as { materialGrade?: string }).materialGrade = exact.grade;
    }
    this.changes++;
    this.turn.changes++;
    const result = await this.services.changes.change(this.bomItemId, change as CostChange, { userId: this.caller.userId, organizationId: this.caller.organizationId, token: this.caller.accessToken });
    // Each side as it was shown: the rate is taken again when the change moved the part to a factory of another currency.
    const before = moneyIn(result.display.before), after = moneyIn(result.display.after);
    // A change may move what the tolerance engine decides of any feature: it is read again, and its groups are numbered anew.
    this.needRead = null;
    this.tolerancesRead = null;
    this.inspectionRead = null;
    const judged = await this.groupsOf(new Set(toleranced.entries.map(entry => entry.featureKey)));
    const warnings = [...result.warnings, ...(toleranced.unkeyed > 0 ? [`${toleranced.unkeyed} of the features named ${toleranced.unkeyed === 1 ? 'has' : 'have'} no lasting id in the part's analysis: nothing was entered on ${toleranced.unkeyed === 1 ? 'it' : 'them'}.`] : [])];
    return {
      title, detail: `Applied (revision ${result.revision})`,
      content: JSON.stringify({
        applied: true, ...currencyOf(result.display.after), costPerPartBefore: moneyOf(result.before, before), costPerPartAfter: moneyOf(result.after, after),
        changedRows: result.rows.map(r => ({ kind: r.kind, name: r.name, before: before(r.before), after: after(r.after) })), warnings,
        ...(toleranced.entries.length > 0 ? {
          tolerancesEntered: toleranced.entries.length,
          // What the engine makes of the features now, in its own words. The ids are of this reading: one read before the change no longer holds.
          tolerancesNow: judged.map(group => ({
            id: group.id, features: group.what, count: group.count, required: group.required, ...(group.madeBy ? { judgedAgainst: group.madeBy } : {}),
            verdict: group.verdict, ...(group.operations.length > 0 ? { operations: group.operations } : {}), why: group.why,
          })),
        } : {}),
        cyclesAfter: timesInWords(await this.cycles()),
      }),
      change: { ...result, summary: change.reason },
    };
  }

  /**
   * The calculator fields behind the times a change sets, each with its value in the field's own unit (a field kept in minutes takes
   * seconds / 60: worked out here, never by the model). A time is set only where the stored cost table says its cell can be, which
   * is where the operation's engine reads a part's own calculator values. The seconds must be a number someone gave.
   */
  private async timeInputs(raw: unknown): Promise<{ inputs: { calculator: string; field: string; value: number | null }[] } | { error: string }> {
    if (raw === undefined || raw === null) return { inputs: [] };
    if (!Array.isArray(raw) || raw.length > 20) return { error: 'times is a list of at most 20 entries, each an operation, a phase or null, and seconds.' };
    if (raw.length === 0) return { inputs: [] };
    const table = await this.services.costTables.forItem(this.bomItemId, this.caller.accessToken);
    const operations = table.rows.filter(r => r.kind === 'process');
    const named = <T extends { name: string }>(rows: T[], name: string): T[] => {
      const wanted = name.trim().toLowerCase(), exact = rows.filter(r => r.name.trim().toLowerCase() === wanted);
      return exact.length > 0 ? exact : rows.filter(r => r.name.toLowerCase().includes(wanted));
    };
    const inputs: { calculator: string; field: string; value: number | null }[] = [];
    for (const entry of raw as Row[]) {
      const operation = words(entry['operation'], 200), phase = entry['phase'] === null || entry['phase'] === undefined ? null : words(entry['phase'], 200);
      const seconds = entry['seconds'] === null ? null : typeof entry['seconds'] === 'number' && Number.isFinite(entry['seconds']) && entry['seconds'] > 0 ? entry['seconds'] : undefined;
      if (operation === '' || seconds === undefined) return { error: 'Each time names an operation and gives seconds above zero, or null to return it to its calculator.' };
      const found = named(operations, operation);
      if (found.length !== 1) return { error: found.length === 0 ? `There is no operation called "${operation}". The operations are: ${operations.map(o => o.name).join('; ')}.` : `Several operations match "${operation}": ${found.map(o => o.name).join('; ')}. Name one exactly.` };
      const line = found[0];
      if (!line) return { error: `There is no operation called "${operation}".` };
      const phases = table.rows.filter(r => r.kind === 'phase' && r.parentId === line.id);
      const target = phase === null ? [line] : named(phases, phase);
      const row = target[0];
      if (target.length !== 1 || !row) return { error: `"${line.name}" has ${phases.length === 0 ? 'no phases on file' : `these phases: ${phases.map(p => p.name).join('; ')}`}. Name one exactly, or give null for the whole cycle.` };
      const cell = row.edits?.laborTimeSec;
      if (cell?.kind !== 'calculator') return { error: `The time of "${row.name}" cannot be set by hand: it is not a field of a calculator that takes a part's own value. Offer what drives it instead (the machine, the quantity, the part's features).` };
      if (seconds !== null && !this.given.some(g => Math.abs(g - seconds) <= 1e-9 * Math.max(1, seconds))) return { error: `${seconds} seconds for "${row.name}": not a number the person wrote or a record states. Ask the person for it with ask_person.` };
      const value = seconds === null ? null : Math.round((seconds / cell.secondsPerUnit) * 1e6) / 1e6;
      if (value !== null) this.given.push(value);          // the same time in the field's own unit: given, as its seconds were
      inputs.push({ calculator: cell.calculator, field: cell.field, value });
    }
    return { inputs };
  }

  /** Every operation's cycle and its phases as the cost engines stored them, in seconds: what a time change is answered with. */
  private async cycles(): Promise<{ operation: string; cycleSeconds: unknown; machineCycleSeconds?: number; phases: { phase: string; seconds: unknown }[] }[]> {
    const table = await this.services.costTables.forItem(this.bomItemId, this.caller.accessToken);
    return table.rows.filter(r => r.kind === 'process').map(line => ({ line, machine: machineCycle(line) })).map(({ line, machine }) => ({
      operation: line.name, cycleSeconds: line.values.laborTimeSec ?? null,
      ...(machine !== null ? { machineCycleSeconds: machine } : {}),
      phases: table.rows.filter(r => r.kind === 'phase' && r.parentId === line.id).map(p => ({ phase: p.name, seconds: p.values.laborTimeSec ?? null })),
    }));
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
export function messageOf(error: HttpException): string {
  const response = error.getResponse();
  // A server-side failure carries internal text (database or library errors): only one with an explicit code is meant for the reader.
  const coded = typeof response === 'object' && response !== null && typeof (response as { code?: unknown }).code === 'string';
  if (error.getStatus() >= 500 && !coded) {
    new Logger('StudioTools').warn(`A tool call failed with ${error.getStatus()}: ${error.message}`);
    return 'It did not answer.';
  }
  if (typeof response === 'object' && response !== null) {
    const { message, code } = response as { message?: unknown; code?: unknown };
    const said = Array.isArray(message) ? message.join('; ') : typeof message === 'string' ? message : error.message;
    return typeof code === 'string' ? `${said} (${code})` : said;
  }
  return error.message;
}
