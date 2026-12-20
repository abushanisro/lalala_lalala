import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';

import {
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';

import { packRowOf, type CostSummaryLike, type PackRow } from './drawing-pack-row';
import { DatabaseService } from '../../common/database/database.service';
import { QuoteRatesService } from '../../common/quote-rates/quote-rates.service';
import { BomItemCostingService } from '../bom-items/bom-item-costing.service';
import { BOMItemsService } from '../bom-items/bom-items.service';
import { FeatureToleranceService } from '../bom-items/services/feature-tolerance.service';
import { FileStorageService } from '../bom-items/services/file-storage.service';

export interface PackAiStep {
  useCase: string;
  runKind: 'production' | 'test';
  model: string;
  calls: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  webSearches: number;
  costUsd: number;
}

interface StepRow {
  use_case: string;
  run_kind: string;
  model: string;
  calls: number | string;
  uncached_input_tokens: number | string;
  cache_read_tokens: number | string;
  cache_write_tokens: number | string;
  output_tokens: number | string;
  web_searches: number | string;
  cost_usd: number | string;
}

const DEFAULT_LOCATION = 'India';

@Injectable()
export class DrawingPacksService {
  constructor(
    private readonly items: BOMItemsService,
    private readonly costing: BomItemCostingService,
    private readonly tolerances: FeatureToleranceService,
    private readonly files: FileStorageService,
    private readonly database: DatabaseService,
    private readonly quoteRates: QuoteRatesService,
  ) {}

  async row(
    itemId: string,
    userId: string,
    organizationId: string,
    token: string,
    location?: string,
  ): Promise<PackRow> {
    const item = await this.items.findOne(itemId, userId, token);
    const view = await this.tolerances.drawingReadingView(itemId, token);
    const kept = item.scenarioOverrides?.location;
    const where =
      location ?? (typeof kept === 'string' && kept ? kept : DEFAULT_LOCATION);
    const summary = await this.costing
      .getCostSummary(itemId, userId, token, undefined, where)
      .then((s) => s as unknown as CostSummaryLike)
      .catch(() => null);
    const factory = await this.quoteRates
      .forFactory(token, organizationId, where)
      .catch(() => null);
    return packRowOf(
      item,
      summary,
      view?.sheet ?? null,
      view?.weightG ?? null,
      factory
        ? { location: factory.location, rates: factory.rates, source: factory.source }
        : null,
    );
  }

  async aiSteps(
    bomId: string,
    organizationId: string,
    token: string,
  ): Promise<PackAiStep[]> {
    const result: { data: unknown; error: { code?: string; message: string } | null } =
      await this.database.getUserClient(token).rpc('ai_usage_bom_steps', {
        p_organization_id: organizationId,
        p_bom_id: bomId,
      });
    const { data, error } = result;
    if (error) {
      if (error.code === 'P0002')
        throw new NotFoundException('No such BOM in this organization.');
      throw new InternalServerErrorException(
        `The BOM's AI spend could not be read: ${error.message}`,
      );
    }
    return ((data ?? []) as StepRow[]).map((r) => ({
      useCase: r.use_case,
      runKind: r.run_kind === 'test' ? 'test' : 'production',
      model: r.model,
      calls: Number(r.calls),
      inputTokens: Number(r.uncached_input_tokens),
      cacheReadTokens: Number(r.cache_read_tokens),
      cacheWriteTokens: Number(r.cache_write_tokens),
      outputTokens: Number(r.output_tokens),
      webSearches: Number(r.web_searches),
      costUsd: Number(r.cost_usd),
    }));
  }

  async dxf(
    itemId: string,
    userId: string,
    token: string,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const item = await this.items.findOne(itemId, userId, token);
    if (!item.fileDxfPath)
      throw new NotFoundException('This part has no flat pattern DXF.');
    const stored = await this.files.download(item.fileDxfPath);
    if (!stored) throw new NotFoundException("The part's DXF is not in file storage.");
    const buffer = item.fileDxfPath.endsWith('.gz')
      ? await promisify(gunzip)(stored)
      : stored;
    const filename = (item.fileDxfPath.split('/').pop() ?? 'flat-pattern.dxf')
      .replace(/^\d{13}_/, '')
      .replace(/\.gz$/, '');
    return { buffer, filename };
  }
}
