import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../../../common/database/database.service';
import { type BoundingBox } from './blank-stock-candidates';

import {
  resolveStockAllowanceRule,
  stockAllowancePerSideMm,
  STOCK_MACHINING_SOURCE_VERSION,
  STOCK_ALLOWANCE_VARIABLE_KEYS,
  type StockAllowanceRule,
} from '../../machining/stock-allowance';

@Injectable()
export class BlankOptimizerService {
  constructor(private readonly database: DatabaseService) {}

  private get referenceDb() {
    return this.database.getPrivilegedClient(
      'reference-data: machining_reference_data, global shared',
    );
  }

  private allowanceRule: { rule: StockAllowanceRule | null; missing: string[] } | null =
    null;

  private async loadStockAllowanceRule(): Promise<{
    rule: StockAllowanceRule | null;
    missing: string[];
  }> {
    if (this.allowanceRule) return this.allowanceRule;
    const { data, error } = await this.referenceDb
      .from('machining_reference_data')
      .select('key, value')
      .eq('category', 'variable')
      .eq('source_version', STOCK_MACHINING_SOURCE_VERSION)
      .in('key', [...STOCK_ALLOWANCE_VARIABLE_KEYS]);
    if (error) return { rule: null, missing: [...STOCK_ALLOWANCE_VARIABLE_KEYS] };
    this.allowanceRule = resolveStockAllowanceRule(data ?? []);
    return this.allowanceRule;
  }

  async stockAllowanceFor(
    bbox: BoundingBox,
  ): Promise<{ allowancePerSideMm: number | null; missing: string[] }> {
    const { rule, missing } = await this.loadStockAllowanceRule();
    if (!rule) return { allowancePerSideMm: null, missing };
    return { allowancePerSideMm: stockAllowancePerSideMm(rule, bbox), missing: [] };
  }
}
