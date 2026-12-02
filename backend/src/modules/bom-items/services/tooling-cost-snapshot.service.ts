import { BadRequestException, Injectable, Logger } from '@nestjs/common';

import { ToolingCostService } from '../../tooling-costs/services/tooling-cost.service';
import type { CostSummaryResponseDto } from '../dto/cost-breakdown.dto';
import { ROUTE_TOOLING_CURRENCY, ROUTE_TOOLING_NOTE_PREFIX, routeToolingItems, type RouteToolingItem } from '../costing/shared/route-tooling';

export interface ToolingSnapshotResult {
  /** kept: the part's tooling was already right. replaced: it was rewritten. none: the route needs no tooling and none is left. */
  action: 'kept' | 'replaced' | 'none';
  items: string[];
}

interface OwnedRecord {
  id: string; description: string; unitCost: number; amortizationParts: number; notes: string; costCurrencyBasis?: string;
  manufacturingProcess?: string | null; catalogSource?: string | null;
}

const sameMoney = (a: number, b: number) => Math.abs(a - b) < 0.005;

/**
 * The part's tooling records for the applied route: the mold (and, as the other families join, the die) the engine priced, written as tooling items so
 * the Cost Guide lists them and their amortisation is in the part's cost. Same shape as MaterialCostSnapshotService: the record is a snapshot of the
 * engine's cost summary. The records it writes carry ROUTE_TOOLING_NOTE_PREFIX; those, and only those, are replaced on the next apply, so a tool the
 * user added by hand is never touched. A record already right (same tool, investment and amortisation) is kept.
 *
 * Each record is written with the currency the engine priced the tool in (ROUTE_TOOLING_CURRENCY). A record with no declared currency
 * cannot be added into anything: the part's total in the BOM is then refused whole, and the BOM shows an old figure or none. So a record
 * of the engine's that was stored undeclared (every one was, before this was declared) is not "already right": it is written again.
 *
 * Each record also says where the tool belongs: its process (a tooling catalog domain) and, for a tool the engine priced from a catalog
 * row (a set of soft jaws), that row. Such a record is an item of the catalog, not a custom one, so the Cost Guide opens it on its
 * process and its item. A tool the engine worked out itself (a mold, a die) has no row: it stays marked as not from the catalog. A
 * record written before this was stored has neither, and is written again on the next apply.
 */
@Injectable()
export class ToolingCostSnapshotService {
  private readonly logger = new Logger(ToolingCostSnapshotService.name);

  constructor(private readonly tooling: ToolingCostService) {}

  async ensure(input: { bomItemId: string; summary: CostSummaryResponseDto; userId: string; organizationId: string; token: string }): Promise<ToolingSnapshotResult> {
    const { bomItemId, summary, userId, organizationId, token } = input;
    const wanted = routeToolingItems(summary);
    const { records } = await this.tooling.findAll({ bomItemId, page: 1, limit: 100 } as never, userId, token);
    const owned = (records as unknown as OwnedRecord[]).filter((r) => r.notes?.startsWith(ROUTE_TOOLING_NOTE_PREFIX));

    if (this.isUpToDate(owned, wanted)) return { action: wanted.length === 0 ? 'none' : 'kept', items: wanted.map((w) => w.description) };

    for (const r of owned) await this.tooling.remove(r.id, userId, token);
    for (const w of wanted) {
      const record = (catalogSource: string | null) => ({
        bomItemId, toolingType: w.toolingType, description: w.description, specifications: w.specifications,
        unitCost: w.investmentUsd, quantity: 1, amortizationParts: w.amortizationParts, usagePercentage: 100,
        // A tool priced from a catalog row is that item; one the engine worked out itself is not from the catalog.
        isCustom: catalogSource === null, manufacturingProcess: w.manufacturingProcess, catalogSource,
        notes: `${ROUTE_TOOLING_NOTE_PREFIX}${w.key}`, isActive: true,
      } as never);
      const write = (catalogSource: string | null) => this.tooling.create(record(catalogSource), userId, token, organizationId, { currency: ROUTE_TOOLING_CURRENCY });
      try {
        await write(w.catalogSource);
      } catch (e: unknown) {
        // The catalog no longer lists the row (the staged reference data moved on): the tool and its cost are still the engine's, so it
        // is written without the row rather than failing the apply.
        if (!(e instanceof BadRequestException) || w.catalogSource === null) throw e;
        this.logger.warn(`tooling ${w.key} of ${bomItemId}: catalog row ${w.catalogSource} was refused (${e.message}); written without it`);
        await write(null);
      }
    }
    return { action: wanted.length === 0 ? 'none' : 'replaced', items: wanted.map((w) => w.description) };
  }

  /** Removes the route tooling records (the part's applied route was removed); a tool the user added by hand is kept. */
  async retire(input: { bomItemId: string; userId: string; token: string }): Promise<string[]> {
    const { records } = await this.tooling.findAll({ bomItemId: input.bomItemId, page: 1, limit: 100 } as never, input.userId, input.token);
    const owned = (records as unknown as OwnedRecord[]).filter((r) => r.notes?.startsWith(ROUTE_TOOLING_NOTE_PREFIX));
    for (const r of owned) await this.tooling.remove(r.id, input.userId, input.token);
    return owned.map((r) => r.description);
  }

  private isUpToDate(owned: OwnedRecord[], wanted: RouteToolingItem[]): boolean {
    if (owned.length !== wanted.length) return false;
    const declared = (r: OwnedRecord) => r.costCurrencyBasis === 'local' || r.costCurrencyBasis === 'converted';
    // The row is compared only where the engine names one: a record written without it (the catalog refused the row) is not rewritten at every apply.
    const placed = (r: OwnedRecord, w: RouteToolingItem) => (r.manufacturingProcess ?? null) === w.manufacturingProcess
      && (w.catalogSource === null ? (r.catalogSource ?? null) === null : true);
    return wanted.every((w) => owned.some((r) => r.notes === `${ROUTE_TOOLING_NOTE_PREFIX}${w.key}` && r.description === w.description && sameMoney(r.unitCost, w.investmentUsd) && r.amortizationParts === w.amortizationParts && declared(r) && placed(r, w)));
  }
}
