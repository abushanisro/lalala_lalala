import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../../../common/database/database.service';
import { cachedRead } from '../costing/shared/core/request-cache';
import { loadDieCastingCalculatorSpec } from '../costing/casting/calculators/die-casting-calculator-spec';
import type { ReferenceCalculators } from '../costing/shared/calculators/reference-calculator';
import {
  withDomainSpecNotes,
  type DomainCalculatorSpec,
} from '../costing/shared/calculators/domain-calculator-spec';
import { loadHeatTreatmentCalculatorSpec } from '../costing/heat/calculators/heat-treatment-calculator-spec';
import { loadSandCastingCalculatorSpec } from '../costing/casting/sand/calculators/sand-casting-calculator-spec';
import { loadInvestmentCastingCalculatorSpec } from '../costing/casting/investment/calculators/investment-casting-calculator-spec';
import { loadPowderMetalCalculatorSpec } from '../costing/powder-metal/calculators/powder-metal-calculator-spec';
import { loadCompositesCalculatorSpec } from '../costing/composites/calculators/composites-calculator-spec';
import { loadAdditiveCalculatorSpec } from '../costing/additive/calculators/additive-calculator-spec';
import { loadRapidPrototypingCalculatorSpec } from '../costing/additive/calculators/rapid-prototyping-calculator-spec';
import { loadBarTubeCalculatorSpec } from '../costing/bar-tube/calculators/bar-tube-calculator-spec';
import { loadRotoBlowCalculatorSpec } from '../costing/roto-blow/calculators/roto-blow-calculator-spec';
import { loadVacuumCastingCalculatorSpec } from '../costing/plastic-molding/vacuum-casting/calculators/vacuum-casting-calculator-spec';
import { loadPcbCalculatorSpec } from '../costing/pcb/calculators/pcb-calculator-spec';
import { loadMultiSpindleCalculatorSpec } from '../costing/multi-spindle/calculators/multi-spindle-calculator-spec';
import { loadPartAssemblyCalculatorSpec } from '../costing/part-assembly/calculators/part-assembly-calculator-spec';
import { loadAssemblyCalculatorSpec } from '../costing/assembly/calculators/assembly-calculator-spec';
import { loadAssemblyMoldingCalculatorSpec } from '../costing/plastic-molding/insert/calculators/assembly-molding-calculator-spec';
import { loadAssemblyPlasticMoldingCalculatorSpec } from '../costing/plastic-molding/multi-shot/calculators/assembly-plastic-molding-calculator-spec';
import { loadForgingCalculatorSpec } from '../costing/forging/calculators/forging-calculator-spec';
import { loadHydroformingCalculatorSpec } from '../costing/hydroforming/calculators/hydroforming-calculator-spec';
import { loadRollFormingCalculatorSpec } from '../costing/roll-forming/calculators/roll-forming-calculator-spec';
import { loadStockMachiningCalculatorSpec } from '../costing/stock-machining/calculators/stock-machining-calculator-spec';
import { loadPlasticMoldingCalculatorSpec } from '../costing/plastic-molding/calculators/plastic-molding-calculator-spec';

@Injectable()
export class CalculatorCatalogService {
  private readonly logger = new Logger(CalculatorCatalogService.name);
  private readonly reportedMissing = new Set<string>();

  private reportMissingCalculators(
    domain: string,
    expected: readonly string[],
    found: ReadonlySet<string>,
  ): void {
    const missing = expected.filter((name) => !found.has(name));
    if (missing.length === 0) return;
    const key = `${domain}:${missing.join('|')}`;
    if (this.reportedMissing.has(key)) return;
    this.reportedMissing.add(key);
    this.logger.warn(
      `${domain} calculators missing from this database: ${missing.join(', ')}. The migration that creates them has not been applied (npm run db:migrate); until then every line that needs one is a named gap.`,
    );
  }

  constructor(private readonly databaseService: DatabaseService) {}

  loadCalculatorCatalog(accessToken: string): Promise<{
    mappings: any[];
    mappingsError: { message: string } | null;
    calculators: any[];
    fields: any[];
  }> {
    return cachedRead('calculator-catalog', async () => {
      const client = this.databaseService.getClient(accessToken);
      const { data: mappings, error } = await client
        .from('process_calculator_mappings')
        .select(
          'machine_class, operation, calculator_id, display_order, process_group, process_route, lhr_process_group, applicable_families, canonical_process_id',
        )
        .eq('is_active', true)
        .order('display_order', { ascending: true });

      const ids = [
        ...new Set((mappings ?? []).map((m: any) => m.calculator_id).filter(Boolean)),
      ];
      if (ids.length === 0) {
        return {
          mappings: mappings ?? [],
          mappingsError: error ?? null,
          calculators: [],
          fields: [],
        };
      }

      const [{ data: calculators }, { data: fields }] = await Promise.all([
        client.from('calculators').select('id, name, version, physics_key').in('id', ids),
        client
          .from('calculator_fields')
          .select(
            'id, calculator_id, field_name, display_label, field_type, unit, default_value, display_order, data_source, source_table, source_field, input_config',
          )
          .in('calculator_id', ids)
          .order('display_order'),
      ]);

      return {
        mappings: mappings ?? [],
        mappingsError: error ?? null,
        calculators: calculators ?? [],
        fields: fields ?? [],
      };
    });
  }

  loadDieCastingCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return cachedRead('die-casting-calculators', async () => {
      const spec = loadDieCastingCalculatorSpec();
      const client = this.databaseService.getClient(accessToken);
      const { data: calcs } = await client
        .from('calculators')
        .select('id, name, version')
        .in(
          'name',
          spec.calculators.map((c) => c.name),
        )
        .is('user_id', null)
        .is('retired_at', null);
      const ids = (calcs ?? []).map((c: any) => c.id);
      if (ids.length === 0) return {};
      const { data: fields } = await client
        .from('calculator_fields')
        .select(
          'calculator_id, field_name, display_label, field_type, unit, default_value, display_order, data_source, source_table, source_field',
        )
        .in('calculator_id', ids)
        .order('display_order');
      const out: ReferenceCalculators = {};
      for (const c of spec.calculators) {
        const row = (calcs ?? []).find((x: any) => x.name === c.name);
        const fs = (fields ?? []).filter((f: any) => f.calculator_id === row?.id);
        if (row && fs.length)
          out[c.key] = {
            calculatorId: row.id,
            name: row.name,
            version: row.version ?? 1,
            fields: fs,
          };
      }
      return out;
    });
  }

  loadDomainCalculators(
    accessToken: string,
    spec: DomainCalculatorSpec,
  ): Promise<ReferenceCalculators> {
    return cachedRead(`domain-calculators:${spec.domain}`, async () => {
      const client = this.databaseService.getClient(accessToken);
      const { data: calcs } = await client
        .from('calculators')
        .select('id, name, version')
        .in(
          'name',
          spec.calculators.map((c) => c.name),
        )
        .is('user_id', null)
        .is('retired_at', null);
      const ids = (calcs ?? []).map((c: any) => c.id);
      const operational = spec.calculators
        .filter((c) => c.operations.length > 0)
        .map((c) => c.name);
      if (ids.length === 0) {
        this.reportMissingCalculators(spec.domain, operational, new Set());
        return {};
      }
      const { data: fields } = await client
        .from('calculator_fields')
        .select(
          'calculator_id, field_name, display_label, field_type, unit, default_value, display_order, data_source, source_table, source_field',
        )
        .in('calculator_id', ids)
        .order('display_order');
      const out: ReferenceCalculators = {};
      for (const c of spec.calculators) {
        const row = (calcs ?? []).find((x: any) => x.name === c.name);
        const fs = (fields ?? []).filter((f: any) => f.calculator_id === row?.id);
        if (!row || fs.length === 0) continue;
        const def = {
          calculatorId: row.id,
          name: row.name,
          version: row.version ?? 1,
          fields: withDomainSpecNotes(spec, row.name, fs),
        };
        for (const op of c.operations) out[op] = def;
      }
      this.reportMissingCalculators(
        spec.domain,
        operational,
        new Set(Object.values(out).map((d) => d.name)),
      );
      return out;
    });
  }

  loadSandCastingCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators(
      'sand-casting-calculators',
      loadSandCastingCalculatorSpec(),
      accessToken,
    );
  }

  loadInvestmentCastingCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators(
      'investment-casting-calculators',
      loadInvestmentCastingCalculatorSpec(),
      accessToken,
    );
  }

  loadForgingCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators(
      'forging-calculators',
      loadForgingCalculatorSpec(),
      accessToken,
    );
  }

  loadPowderMetalCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators(
      'powder-metal-calculators',
      loadPowderMetalCalculatorSpec(),
      accessToken,
    );
  }

  loadCompositesCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators(
      'composites-calculators',
      loadCompositesCalculatorSpec(),
      accessToken,
    );
  }

  loadAssemblyMoldingCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators(
      'assembly-molding-calculators',
      loadAssemblyMoldingCalculatorSpec(),
      accessToken,
    );
  }

  loadAssemblyPlasticMoldingCalculators(
    accessToken: string,
  ): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators(
      'assembly-plastic-molding-calculators',
      loadAssemblyPlasticMoldingCalculatorSpec(),
      accessToken,
    );
  }

  loadAssemblyCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators(
      'assembly-calculators',
      loadAssemblyCalculatorSpec(),
      accessToken,
    );
  }

  loadAdditiveCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators(
      'additive-calculators',
      loadAdditiveCalculatorSpec(),
      accessToken,
    );
  }

  loadRapidPrototypingCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators(
      'rapid-prototyping-calculators',
      loadRapidPrototypingCalculatorSpec(),
      accessToken,
    );
  }

  loadBarTubeCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators(
      'bar-tube-calculators',
      loadBarTubeCalculatorSpec(),
      accessToken,
    );
  }

  loadRotoBlowCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators(
      'roto-blow-calculators',
      loadRotoBlowCalculatorSpec(),
      accessToken,
    );
  }

  loadVacuumCastingCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators(
      'vacuum-casting-calculators',
      loadVacuumCastingCalculatorSpec(),
      accessToken,
    );
  }

  loadPcbCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators(
      'pcb-calculators',
      loadPcbCalculatorSpec(),
      accessToken,
    );
  }

  loadHydroformingCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators(
      'hydroforming-calculators',
      loadHydroformingCalculatorSpec(),
      accessToken,
    );
  }

  loadRollFormingCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators(
      'roll-forming-calculators',
      loadRollFormingCalculatorSpec(),
      accessToken,
    );
  }

  loadStockMachiningCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators(
      'stock-machining-calculators',
      loadStockMachiningCalculatorSpec(),
      accessToken,
    );
  }

  loadMultiSpindleCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators(
      'multi-spindle-calculators',
      loadMultiSpindleCalculatorSpec(),
      accessToken,
    );
  }

  loadPartAssemblyCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators(
      'part-assembly-calculators',
      loadPartAssemblyCalculatorSpec(),
      accessToken,
    );
  }

  private loadSpecCalculators(
    cacheKey: string,
    spec: DomainCalculatorSpec,
    accessToken: string,
  ): Promise<ReferenceCalculators> {
    return cachedRead(cacheKey, async () => {
      const client = this.databaseService.getClient(accessToken);
      const { data: calcs } = await client
        .from('calculators')
        .select('id, name, version')
        .in(
          'name',
          spec.calculators.map((c) => c.name),
        )
        .is('user_id', null)
        .is('retired_at', null);
      const ids = (calcs ?? []).map((c: any) => c.id);
      if (ids.length === 0) return {};
      const { data: fields } = await client
        .from('calculator_fields')
        .select(
          'calculator_id, field_name, display_label, field_type, unit, default_value, display_order, data_source, source_table, source_field',
        )
        .in('calculator_id', ids)
        .order('display_order');
      const out: ReferenceCalculators = {};
      for (const c of spec.calculators) {
        const row = (calcs ?? []).find((x: any) => x.name === c.name);
        const fs = (fields ?? []).filter((f: any) => f.calculator_id === row?.id);
        if (row && fs.length)
          out[c.name] = {
            calculatorId: row.id,
            name: row.name,
            version: row.version ?? 1,
            fields: withDomainSpecNotes(spec, row.name, fs),
          };
      }
      return out;
    });
  }

  loadPlasticMoldingCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return cachedRead('plastic-molding-calculators', async () => {
      const spec = loadPlasticMoldingCalculatorSpec();
      const client = this.databaseService.getClient(accessToken);
      const { data: calcs } = await client
        .from('calculators')
        .select('id, name, version')
        .in(
          'name',
          spec.calculators.map((c) => c.name),
        )
        .is('user_id', null)
        .is('retired_at', null);
      const ids = (calcs ?? []).map((c: any) => c.id);
      if (ids.length === 0) {
        this.reportMissingCalculators(
          'Plastic molding',
          spec.calculators.map((c) => c.name),
          new Set(),
        );
        return {};
      }
      const { data: fields } = await client
        .from('calculator_fields')
        .select(
          'calculator_id, field_name, display_label, field_type, unit, default_value, display_order, data_source, source_table, source_field',
        )
        .in('calculator_id', ids)
        .order('display_order');
      const out: ReferenceCalculators = {};
      for (const c of spec.calculators) {
        const row = (calcs ?? []).find((x: any) => x.name === c.name);
        const fs = (fields ?? []).filter((f: any) => f.calculator_id === row?.id);
        if (row && fs.length)
          out[c.name] = {
            calculatorId: row.id,
            name: row.name,
            version: row.version ?? 1,
            fields: withDomainSpecNotes(spec, row.name, fs),
          };
      }
      this.reportMissingCalculators(
        'Plastic molding',
        spec.calculators.map((c) => c.name),
        new Set(Object.keys(out)),
      );
      return out;
    });
  }

  loadHeatTreatmentCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadDomainCalculators(accessToken, loadHeatTreatmentCalculatorSpec());
  }
}
