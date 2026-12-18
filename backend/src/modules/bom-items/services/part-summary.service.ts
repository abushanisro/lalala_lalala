import { Injectable } from '@nestjs/common';

import { DatabaseService } from '../../../common/database/database.service';
import { escapeLikePattern, quoteFilterValue } from '../../../common/db/postgrest-filter';
import { resolveCostingInputs } from '../costing/shared/physics/costing-inputs';
import { buildPartSummary, type PartSummary } from '../costing/shared/part-summary';
import { CostTableService } from './cost-table.service';

interface SummaryItem {
  id: string;
  materialGrade?: string | null;
  maxLength?: number | null;
  maxWidth?: number | null;
  maxHeight?: number | null;
  surfaceArea?: number | null;
  volume?: number | null;
  annualVolume?: number | null;
  scenarioOverrides?: Record<string, unknown> | null;
}

@Injectable()
export class PartSummaryService {
  constructor(
    private readonly costTables: CostTableService,
    private readonly database: DatabaseService,
  ) {}

  async forItem(item: SummaryItem, token: string): Promise<PartSummary> {
    const table = await this.costTables.forItem(item.id, token);
    const applied = table.rows.some((r) => r.kind !== 'part');
    const inputs = resolveCostingInputs({
      scenarioOverrides: item.scenarioOverrides ?? null,
      item: { annualVolume: item.annualVolume ?? null },
    });
    return buildPartSummary({
      item: {
        lengthMm: item.maxLength,
        widthMm: item.maxWidth,
        heightMm: item.maxHeight,
        surfaceAreaMm2: item.surfaceArea,
        volumeMm3: item.volume,
      },
      inputs: {
        batchSize: inputs.batchSize,
        location: inputs.location,
        annualVolume: inputs.annualVolume,
        productionLifeYears: inputs.productionLifeYears,
      },
      table: applied ? table : null,
      material: await this.material(token, item.id, item.materialGrade ?? null),
    });
  }

  private async appliedStock(token: string, itemId: string): Promise<string | null> {
    const { data } = await this.database
      .getUserClient(token)
      .from('raw_material_cost_records')
      .select('stock_label')
      .eq('bom_item_id', itemId)
      .eq('is_active', true)
      .not('stock_label', 'is', null)
      .limit(1);
    return (
      ((data ?? [])[0] as { stock_label?: string | null } | undefined)?.stock_label ??
      null
    );
  }

  private async material(token: string, itemId: string, grade: string | null) {
    const stock = await this.appliedStock(token, itemId);
    const onlyStock = stock
      ? { name: null, stockForm: stock, priceSource: null, priceVersion: null }
      : null;
    const g = grade?.trim();
    if (!g) return onlyStock;
    const client = this.database.getUserClient(token);
    const { data, error } = await client
      .from('raw_materials')
      .select('name, stock_form, price_source, price_version')
      .or(
        `name.ilike.${quoteFilterValue(escapeLikePattern(g))},grade.ilike.${quoteFilterValue(escapeLikePattern(g))}`,
      )
      .limit(5);
    if (error || !data || data.length === 0) return onlyStock;
    const rows = data as Array<{
      name: string;
      stock_form: string | null;
      price_source: string | null;
      price_version: string | null;
    }>;
    const exact = rows.filter((r) => r.name === g);
    const row = exact.length === 1 ? exact[0]! : rows.length === 1 ? rows[0]! : null;
    return row
      ? {
          name: row.name,
          stockForm: stock ?? row.stock_form,
          priceSource: row.price_source,
          priceVersion: row.price_version,
        }
      : onlyStock;
  }
}
