import { BadRequestException, Injectable, Logger } from '@nestjs/common';

import { ToolingCostService } from '../../tooling-costs/services/tooling-cost.service';
import type { CostSummaryResponseDto } from '../dto/cost-breakdown.dto';
import {
  ROUTE_TOOLING_CURRENCY,
  ROUTE_TOOLING_NOTE_PREFIX,
  routeToolingItems,
  type RouteToolingItem,
} from '../costing/shared/route-tooling';

export interface ToolingSnapshotResult {
  action: 'kept' | 'replaced' | 'none';
  items: string[];
}

interface OwnedRecord {
  id: string;
  description: string;
  unitCost: number;
  amortizationParts: number;
  notes: string;
  costCurrencyBasis?: string;
  manufacturingProcess?: string | null;
  catalogSource?: string | null;
}

const sameMoney = (a: number, b: number) => Math.abs(a - b) < 0.005;

@Injectable()
export class ToolingCostSnapshotService {
  private readonly logger = new Logger(ToolingCostSnapshotService.name);

  constructor(private readonly tooling: ToolingCostService) {}

  async ensure(input: {
    bomItemId: string;
    summary: CostSummaryResponseDto;
    userId: string;
    organizationId: string;
    token: string;
  }): Promise<ToolingSnapshotResult> {
    const { bomItemId, summary, userId, organizationId, token } = input;
    const wanted = routeToolingItems(summary);
    const { records } = await this.tooling.findAll(
      { bomItemId, page: 1, limit: 100 } as never,
      userId,
      token,
    );
    const owned = (records as unknown as OwnedRecord[]).filter((r) =>
      r.notes?.startsWith(ROUTE_TOOLING_NOTE_PREFIX),
    );

    if (this.isUpToDate(owned, wanted))
      return {
        action: wanted.length === 0 ? 'none' : 'kept',
        items: wanted.map((w) => w.description),
      };

    for (const r of owned) await this.tooling.remove(r.id, userId, token);
    for (const w of wanted) {
      const record = (catalogSource: string | null) =>
        ({
          bomItemId,
          toolingType: w.toolingType,
          description: w.description,
          specifications: w.specifications,
          unitCost: w.investmentUsd,
          quantity: 1,
          amortizationParts: w.amortizationParts,
          usagePercentage: 100,
          isCustom: catalogSource === null,
          manufacturingProcess: w.manufacturingProcess,
          catalogSource,
          notes: `${ROUTE_TOOLING_NOTE_PREFIX}${w.key}`,
          isActive: true,
        }) as never;
      const write = (catalogSource: string | null) =>
        this.tooling.create(record(catalogSource), userId, token, organizationId, {
          currency: ROUTE_TOOLING_CURRENCY,
        });
      try {
        await write(w.catalogSource);
      } catch (e: unknown) {
        if (!(e instanceof BadRequestException) || w.catalogSource === null) throw e;
        this.logger.warn(
          `tooling ${w.key} of ${bomItemId}: catalog row ${w.catalogSource} was refused (${e.message}); written without it`,
        );
        await write(null);
      }
    }
    return {
      action: wanted.length === 0 ? 'none' : 'replaced',
      items: wanted.map((w) => w.description),
    };
  }

  async retire(input: {
    bomItemId: string;
    userId: string;
    token: string;
  }): Promise<string[]> {
    const { records } = await this.tooling.findAll(
      { bomItemId: input.bomItemId, page: 1, limit: 100 } as never,
      input.userId,
      input.token,
    );
    const owned = (records as unknown as OwnedRecord[]).filter((r) =>
      r.notes?.startsWith(ROUTE_TOOLING_NOTE_PREFIX),
    );
    for (const r of owned) await this.tooling.remove(r.id, input.userId, input.token);
    return owned.map((r) => r.description);
  }

  private isUpToDate(owned: OwnedRecord[], wanted: RouteToolingItem[]): boolean {
    if (owned.length !== wanted.length) return false;
    const declared = (r: OwnedRecord) =>
      r.costCurrencyBasis === 'local' || r.costCurrencyBasis === 'converted';
    const placed = (r: OwnedRecord, w: RouteToolingItem) =>
      (r.manufacturingProcess ?? null) === w.manufacturingProcess &&
      (w.catalogSource === null ? (r.catalogSource ?? null) === null : true);
    return wanted.every((w) =>
      owned.some(
        (r) =>
          r.notes === `${ROUTE_TOOLING_NOTE_PREFIX}${w.key}` &&
          r.description === w.description &&
          sameMoney(r.unitCost, w.investmentUsd) &&
          r.amortizationParts === w.amortizationParts &&
          declared(r) &&
          placed(r, w),
      ),
    );
  }
}
