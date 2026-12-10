import { Injectable, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../../../common/database/database.service';
import { Logger } from '../../../common/logger/logger.service';
import { STOCK_FORMS } from '../dto/material-stock-price.dto';

export interface MaterialStockPrice {
  stockForm: string;
  location: string;
  pricePerKg: number;
  currencyCode: string;
  source: string;
  /** The month of the oldest index value in the price (YYYY-MM-DD); null for a price no index moves (migration 1223). */
  priceAsOf: string | null;
  /** Set when an index behind the price stopped being published on time: the price is the last known one. */
  staleSince: string | null;
}

// A stock price belongs to the reference alloy (name, falling back to the grade
// material name), the same key the price table and the costing lookup use. An
// edit here is therefore the price every row of that alloy is costed with.
@Injectable()
export class MaterialStockPricesService {
  constructor(
    private readonly database: DatabaseService,
    private readonly logger: Logger,
  ) {}

  stockForms(): readonly string[] {
    return STOCK_FORMS;
  }

  private async referenceOf(materialId: string, accessToken: string): Promise<string> {
    const { data, error } = await this.database
      .getUserClient(accessToken)
      .from('raw_materials')
      .select('grade, name')
      .eq('id', materialId)
      .maybeSingle();
    if (error) throw new InternalServerErrorException(`Failed to read material: ${error.message}`);
    if (!data) throw new NotFoundException(`Raw material ${materialId} not found`);
    return (data.name || data.grade) as string;
  }

  async listForMaterial(materialId: string, accessToken: string): Promise<MaterialStockPrice[]> {
    const reference = await this.referenceOf(materialId, accessToken);
    const { data, error } = await this.database
      .getUserClient(accessToken)
      .from('material_stock_prices')
      .select('stock_form, location, price_per_kg, currency_code, source, price_as_of, stale_since')
      .eq('reference_material', reference)
      .order('location', { ascending: true })
      .order('stock_form', { ascending: true });
    if (error) throw new InternalServerErrorException(`Failed to read stock prices: ${error.message}`);
    return (data ?? []).map((r: any) => ({
      stockForm: r.stock_form,
      location: r.location,
      pricePerKg: Number(r.price_per_kg),
      currencyCode: r.currency_code,
      source: r.source,
      priceAsOf: r.price_as_of ?? null,
      staleSince: r.stale_since ?? null,
    }));
  }

}
