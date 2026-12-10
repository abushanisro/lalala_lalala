import { Injectable } from '@nestjs/common';

import { dfmEngineOf, dfmOfChecks, dfmOfRules, type PartDfm } from './part-dfm';
import { DatabaseService } from '../../common/database/database.service';
import { BomItemCostingService } from '../bom-items/bom-item-costing.service';
import { BOMItemsService } from '../bom-items/bom-items.service';
import { ForgingDfmService } from '../bom-items/costing/forging/dfm/forging-dfm.service';
import { MachiningDfmService } from '../bom-items/costing/machining/dfm/machining-dfm.service';
import { PlasticDfmService } from '../bom-items/costing/plastic-molding/dfm/plastic-dfm.service';

type Item = Record<string, unknown> & { featureGraph?: unknown };

/**
 * A part's design-for-manufacturing findings for the chat beside it: the engine of the part's own process judges it (the same one,
 * with the same inputs, as the part's own page asks), and its result is read as one list of issues (part-dfm.ts). Read as the person
 * who is chatting, so another organization's part is not found. Evaluated when asked: nothing is stored.
 */
@Injectable()
export class PartDfmService {
  constructor(
    private readonly bomItems: BOMItemsService,
    private readonly machining: MachiningDfmService,
    private readonly forging: ForgingDfmService,
    private readonly plastic: PlasticDfmService,
    private readonly costing: BomItemCostingService,
    private readonly database: DatabaseService,
  ) {}

  async forPart(bomItemId: string, caller: { userId: string; accessToken: string }): Promise<PartDfm> {
    const item = await this.bomItems.findOne(bomItemId, caller.userId, caller.accessToken) as unknown as Item;
    const graph = item.featureGraph as { classification?: { family?: unknown } } | null | undefined;
    const engine = dfmEngineOf(item['familyClassification'] ?? graph?.classification?.family);
    const grade = typeof item['materialGrade'] === 'string' && item['materialGrade'] !== '' ? item['materialGrade'] : null;
    if (engine === 'forging') {
      const threads = ((item['drawingIntelligence'] as { threads?: { count?: unknown }[] } | null | undefined)?.threads ?? []).reduce((n, thread) => n + (Number(thread.count) || 1), 0);
      const view = await this.forging.evaluate({ id: bomItemId, accessToken: caller.accessToken, client: this.database.getClient(caller.accessToken), featureGraph: item.featureGraph, grade, threads });
      return dfmOfChecks(engine, view, item.featureGraph);
    }
    if (engine === 'plastic molding') {
      const view = await this.plastic.evaluate({ featureGraph: item.featureGraph, grade, process: 'Injection Molding', client: this.database.getClient(caller.accessToken) });
      return dfmOfRules(engine, view, item.featureGraph, true);
    }
    if (engine === 'sand casting') return dfmOfRules(engine, await this.costing.getSandDfm(bomItemId, caller.userId, caller.accessToken), item.featureGraph, false);
    // The part's measured size and weight as they are stored, exactly as its own page hands them to the engine.
    const stored = (key: string): number | null | undefined => item[key] as number | null | undefined;
    const view = await this.machining.evaluate({ featureGraph: item.featureGraph, grade, part: { dimensionsMm: [stored('maxLength'), stored('maxWidth'), stored('maxHeight')], weightKg: stored('weight') } });
    return dfmOfChecks(engine, view, item.featureGraph);
  }
}
