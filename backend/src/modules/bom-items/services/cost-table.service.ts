import { Injectable, InternalServerErrorException, Logger, NotFoundException } from '@nestjs/common';

import { DatabaseService } from '../../../common/database/database.service';
import { ExchangeRateService } from '../../../common/exchange-rate/exchange-rate.service';
import { QuoteRatesService } from '../../../common/quote-rates/quote-rates.service';
import { USD_DISPLAY, costDisplayOf, shownInAnotherCurrency, type CostDisplay } from '../costing/shared/core/display-currency';
import { processCostRowsInUsd } from '../costing/shared/core/persisted-process-cost';
import { buildCostTable, type CostTable, type LogisticsRecord, type MaterialRecord, type ProcessRecord, type ProcuredRecord, type ToolingRecord } from '../costing/shared/cost-table';

/**
 * The applied cost of a part as a table (see costing/shared/cost-table.ts): the active rows Apply Scenario wrote, read as the user (row-level security
 * decides whether the item is theirs) and laid out. No engine runs: it is as fast as five reads, and it shows what was applied, never an estimate.
 * The part's ex-works quote is laid over it: the quote rates of the factory the part's applied scenario names, for the part's organization.
 *
 * The table is in USD. The material, logistics, procured and tooling records are kept in USD; a route applied in a factory of another currency
 * keeps its operations in that currency (process_cost_records.currency, migration 707), so those rows are brought to USD with their
 * organization's budget rates, as the records API and the cost report do. Read as they stand, an India route's rupees were shown as dollars.
 *
 * `display` says how the part's scenario shows that cost: the currency it names and what a dollar is in it, by the rule the part's
 * cost summary uses (core/display-currency.ts). The figures stay in USD; whatever shows the table converts them with it.
 */
@Injectable()
export class CostTableService {
  private readonly logger = new Logger(CostTableService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly quoteRates: QuoteRatesService,
    private readonly exchangeRates: ExchangeRateService,
  ) {}

  async forItem(id: string, token: string): Promise<CostTable> {
    const client = this.database.getUserClient(token);
    const active = <T>(table: string, columns: string) =>
      client.from(table).select(columns).eq('bom_item_id', id).eq('is_active', true).then((r) => {
        if (r.error) throw new InternalServerErrorException(`Could not read ${table}: ${r.error.message}`);
        return (r.data ?? []) as unknown as T[];
      });

    const { data: item, error } = await client.from('bom_items').select('id, name, annual_volume, organization_id, scenario_overrides').eq('id', id).maybeSingle();
    if (error) throw new InternalServerErrorException(`Could not read the BOM item: ${error.message}`);
    if (!item) throw new NotFoundException(`BOM item ${id} not found`);

    const [storedProcesses, materials, logistics, procured, tooling] = await Promise.all([
      active<ProcessRecord & { currency?: string | null; organization_id?: string | null }>('process_cost_records', 'currency, organization_id, id, operation, process_name, process_group, machine_name, cycle_time, setup_cost_per_part, total_cost_per_part, op_nbr, created_at, parts_per_cycle, scrap, setup_time, batch_size, machine_rate, labor_rate, timing_source, setup_time_source, machine_cost_per_part, labor_cost_per_part, cycle_phases, calculator_id, calculator_run'),
      active<MaterialRecord>('raw_material_cost_records', 'id, material_name, unit_cost, net_usage, total_cost, material_utilization_rate'),
      active<LogisticsRecord>('packaging_logistics_cost_records', 'id, cost_name, total_cost'),
      active<ProcuredRecord>('procured_parts_cost_records', 'id, part_name, total_cost'),
      active<ToolingRecord>('tooling_cost_records', 'id, tooling_type, description, unit_cost, quantity, total_cost, total_tooling_investment, is_custom, catalog_source'),
    ]);

    // Every operation in USD: a row kept in its factory's currency is converted with its organization's rates (none are read when all are USD).
    const processes = await processCostRowsInUsd(storedProcesses, (organizationId) => this.exchangeRates.getSnapshot(token, organizationId));

    // Each line's calculator by name: a part's own value is kept per calculator name (calculator_field_overrides).
    const calculatorIds = [...new Set(processes.map((p) => p.calculator_id).filter((id): id is string => !!id))];
    const names = new Map<string, string>();
    if (calculatorIds.length > 0) {
      const { data, error: calcError } = await client.from('calculators').select('id, name').in('id', calculatorIds);
      if (calcError) throw new InternalServerErrorException(`Could not read the calculators: ${calcError.message}`);
      for (const c of (data ?? []) as { id: string; name: string }[]) names.set(c.id, c.name);
    }
    const withCalculators = processes.map((p) => ({ ...p, calculator_name: names.get(p.calculator_id ?? '') ?? null }));

    const row = item as { id: string; name: string; annual_volume: number | null; organization_id: string | null; scenario_overrides: Record<string, unknown> | null };
    // The factory the part is made in decides its quote rates. A part with none yet (never applied) has no quote.
    const place = row.scenario_overrides?.['location'];
    const location = typeof place === 'string' ? place.trim() : '';
    const factory = location ? await this.quoteRates.forFactory(token, row.organization_id, location) : null;
    const quote = factory ? { location: factory.location, source: factory.source, rates: factory.rates } : null;
    const display = await this.displayOf(row.scenario_overrides, token, row.organization_id);
    return buildCostTable({ part: { id: row.id, name: row.name, annualVolume: row.annual_volume }, processes: withCalculators, materials, logistics, procured, tooling, quote, display });
  }

  /**
   * How the part's scenario shows its cost. The organization's rates are read only when the scenario names another currency than the
   * dollar. A table is never refused over how it is shown: when the rates cannot say what a dollar is in that currency, it is shown in dollars.
   */
  private async displayOf(scenarioOverrides: Record<string, unknown> | null, token: string, organizationId: string | null): Promise<CostDisplay> {
    if (!shownInAnotherCurrency(scenarioOverrides)) return USD_DISPLAY;
    try {
      return costDisplayOf(scenarioOverrides, await this.exchangeRates.getSnapshot(token, organizationId));
    } catch (error) {
      this.logger.warn(`cost table shown in USD: its scenario's currency could not be converted (${error instanceof Error ? error.message : String(error)})`);
      return USD_DISPLAY;
    }
  }
}
