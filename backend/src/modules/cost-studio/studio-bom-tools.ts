import { HttpException } from '@nestjs/common';

import { totalsOf } from './cost-change';
import { LIST_PARTS, StudioToolRunner, TOOL_TITLES, messageOf, ofOnePart, refusal, turnLedger, words, type StudioToolCaller, type StudioToolOutcome, type StudioToolServices, type TurnLedger } from './studio-tools';
import { numbersIn } from './studio-turn';
import { moneyIn } from '../bom-items/costing/shared/core/display-currency';
import { namedCostRegion } from '../bom-items/costing/shared/region/cost-region';
import { fitToBudget } from '../copilot/copilot.tools';

import type { BomItemOutline } from '../bom-items/bom-items.service';

/** The most parts of one BOM that are given an id; how many one list gives (a longer BOM is narrowed with `search`); how many costs are read at once. */
const MAX_BOM_PARTS = 500, MAX_PARTS_LISTED = 40, COSTS_READ_AT_ONCE = 6;
/** The most parts named when an id is none of the BOM's. */
const MOST_NAMED = 12;

/** A part of the BOM with the id the chat names it by in this turn: p1 is the BOM's oldest. */
type BomPart = BomItemOutline & { key: string };

/** What a part holds, and so what it is costed from. */
const holdsOf = (part: BomItemOutline): string => (part.has3d && part.has2d ? 'a 3D model and a 2D drawing: costed from the 3D model, with what the drawing states'
  : part.has3d ? 'a 3D model and no drawing: costed from the 3D model'
  : part.has2d ? 'a 2D drawing and no 3D model: costed from the sizes its drawing states' : 'no file');

/**
 * The tools of one turn of the chat beside a BOM. The person is looking at one part; the chat reaches every part of that part's BOM:
 * list_parts names them (p1, p2, ...) with what each is costed with and its applied cost, and every tool of a part takes that id as
 * `part`. Each part has its own runner (studio-tools.ts), as the person who is chatting, so a part of another BOM or another
 * organization is never reached. The numbers a change may take, and the count of changes, are the turn's, over all its parts: a
 * quantity read on one part can be set on another. What is done to another part is told with that part's name.
 */
export class StudioBomTools {
  private readonly turn: TurnLedger;
  private readonly runners = new Map<string, StudioToolRunner>();
  /** The BOM's parts, read once in the turn: the ids are of this reading. */
  private partsRead: Promise<BomPart[]> | null = null;

  constructor(private readonly bomItemId: string, private readonly bomId: string | null, private readonly services: StudioToolServices, private readonly caller: StudioToolCaller, personSaid: string) {
    this.turn = turnLedger(personSaid);
  }

  async run(name: string, rawInput: unknown): Promise<StudioToolOutcome> {
    const { part: asked, ...input } = (typeof rawInput === 'object' && rawInput !== null ? rawInput : {}) as Record<string, unknown>;
    const title = TOOL_TITLES[name] ?? name;
    const named = typeof asked === 'string' ? asked.trim().toLowerCase() : '';
    try {
      if (name === LIST_PARTS) return await this.list(input, title);
      if (named === '' || !ofOnePart(name)) return await this.of(this.bomItemId).run(name, input);
      const parts = await this.parts();
      const part = parts.find(p => p.key === named);
      if (!part) {
        return refusal(title, `"${words(asked, 40)}" is no part of this BOM. Its parts are: ${parts.slice(0, MOST_NAMED).map(p => `${p.key} ${p.name}`).join('; ')}${parts.length > MOST_NAMED ? `; and ${parts.length - MOST_NAMED} more (list_parts)` : ''}.`);
      }
      if (part.id === this.bomItemId) return await this.of(part.id).run(name, input);
      if (name === 'show_features') return refusal(title, `The 3D model beside the chat is of the part the person is looking at. ${part.name} is shown when they open it in the BOM beside the chat.`);
      const { show: _show, ...outcome } = await this.of(part.id).run(name, input);
      return {
        ...outcome, detail: outcome.detail ? `${part.name}: ${outcome.detail}` : part.name,
        ...(outcome.change ? { change: { ...outcome.change, summary: `${part.name}: ${outcome.change.summary}` } } : {}),
      };
    } catch (error) {
      return refusal(title, error instanceof HttpException ? messageOf(error) : 'It did not answer.');
    }
  }

  private of(itemId: string): StudioToolRunner {
    const runner = this.runners.get(itemId) ?? new StudioToolRunner(itemId, this.services, this.caller, this.turn);
    this.runners.set(itemId, runner);
    return runner;
  }

  private parts(): Promise<BomPart[]> {
    this.partsRead ??= (this.bomId ? this.services.bomItems.outlineOfBom(this.bomId, this.caller.accessToken, MAX_BOM_PARTS) : Promise.resolve([]))
      .then(outline => outline.map((part, at) => ({ ...part, key: `p${at + 1}` })));
    return this.partsRead;
  }

  /** Every part of the BOM with what it is costed with and its applied cost, as stored: nothing is costed. */
  private async list(input: Record<string, unknown>, title: string): Promise<StudioToolOutcome> {
    const parts = await this.parts();
    const search = words(input['search'], 80).toLowerCase();
    const found = search === '' ? parts : parts.filter(part => `${part.name} ${part.partNumber}`.toLowerCase().includes(search));
    const listed = found.slice(0, MAX_PARTS_LISTED);
    const costs: unknown[] = [];
    for (let at = 0; at < listed.length; at += COSTS_READ_AT_ONCE) costs.push(...await Promise.all(listed.slice(at, at + COSTS_READ_AT_ONCE).map(part => this.costOf(part))));
    const content = fitToBudget({
      unit: 'every cost is per part, in the currency its part is shown in',
      partsInTheBom: parts.length,
      parts: listed.map((part, at) => {
        const set = part.scenarioOverrides ?? {};
        return {
          id: part.key, name: part.name, partNumber: part.partNumber || null, ...(part.id === this.bomItemId ? { thePersonIsLookingAtIt: true } : {}),
          holds: holdsOf(part), process: set['processGroup'] ?? null, materialGrade: part.materialGrade, madeIn: set['location'] ?? null, region: namedCostRegion(set) ?? "the country's default",
          quantityAYear: part.annualVolume, productionLifeYears: set['productionLifeYears'] ?? null, batchSize: set['batchSize'] ?? null,
          appliedCost: costs[at],
        };
      }),
      ...(found.length > listed.length ? { notListed: `${found.length - listed.length} more parts: narrow the list with search.` } : {}),
    });
    // What the parts' records state is given: a quantity read on one part may be set on another.
    this.turn.given.push(...numbersIn(content, { seconds: true }));
    return { title, detail: `${parts.length} ${parts.length === 1 ? 'part' : 'parts'}`, content };
  }

  /** A part's applied cost as its cost table states it, written as the panel beside the chat writes it. A part that cannot be read is said, not left out. */
  private async costOf(part: BomPart): Promise<unknown> {
    try {
      const table = await this.services.costTables.forItem(part.id, this.caller.accessToken);
      const totals = totalsOf(table), money = moneyIn(table.display);
      if (totals.total === null) return 'No cost is applied to it.';
      return { currency: table.display.currency, costPerPart: money(totals.total), material: money(totals.material), process: money(totals.process), toolingPerPart: money(totals.tooling), exWorksQuote: money(totals.quote) };
    } catch {
      return 'Its cost could not be read.';
    }
  }
}
