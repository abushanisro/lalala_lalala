import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../../../common/database/database.service';
import { cachedRead } from '../costing/shared/core/request-cache';
import { loadDieCastingCalculatorSpec } from '../costing/casting/calculators/die-casting-calculator-spec';
import type { ReferenceCalculators } from '../costing/shared/calculators/reference-calculator';
import { withDomainSpecNotes, type DomainCalculatorSpec } from '../costing/shared/calculators/domain-calculator-spec';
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
import { loadMachiningCalculatorSpec, withSpecNotes } from '../costing/machining/calculators/machining-calculator-spec';
import { TOOL_WEAR_CALCULATOR } from '../costing/machining/tooling/tool-wear-operations';
import type { MachiningCalculatorField } from '../costing/machining/calculators/machining-calculator';

@Injectable()
export class CalculatorCatalogService {
  private readonly logger = new Logger(CalculatorCatalogService.name);
  /** Domains whose missing calculators were already logged: said once per process, not on every request. */
  private readonly reportedMissing = new Set<string>();

  /**
   * A domain's calculators that the spec names and the database does not hold: the migration that creates them has not been applied to this database, so every line that needs
   * one is a named gap. Logged once, with what to do, so the cause is found in the log and not by reading a cost dialog.
   */
  private reportMissingCalculators(domain: string, expected: readonly string[], found: ReadonlySet<string>): void {
    const missing = expected.filter((name) => !found.has(name));
    if (missing.length === 0) return;
    const key = `${domain}:${missing.join('|')}`;
    if (this.reportedMissing.has(key)) return;
    this.reportedMissing.add(key);
    this.logger.warn(`${domain} calculators missing from this database: ${missing.join(', ')}. The migration that creates them has not been applied (npm run db:migrate); until then every line that needs one is a named gap.`);
  }

  constructor(private readonly databaseService: DatabaseService) {}

  /**
   * The calculator catalog for one request, in three queries instead of N.
   *
   * Root cause this removes (measured 2026-09-09): getCostSummary spent
   * essentially all of its 11-12s in PostgREST round trips -- 61 calls at
   * 250-500ms each against the hosted database, no CPU hot spot. 19 of those
   * were catalog reads issued one operation at a time by resolvePhysicsQuantity:
   * per operation a mapping lookup, then that calculator version, then that
   * calculator definition. A route with seven costed operations paid for
   * twenty-one sequential round trips to read a catalog of 18 rows.
   *
   * Memoising them was tried first and did nothing: every key is distinct
   * (verified -- 19 invocations, 19 distinct keys, 0 repeats), because each
   * lookup asks about a different machine class. The problem was never a
   * repeated read, it was N+1.
   *
   * So the whole working set is fetched once: 18 active mappings, the 14
   * calculators they reference, and the 241 field rows for those calculators.
   * Every per-operation lookup then resolves in memory. Sizes are from the live
   * database, not assumed, and the mapping filter is the same one the callers
   * applied per class -- only the round trip is gone.
   *
   * Cached per request (request-cache.ts), so a catalog migration is visible on
   * the next request and every consumer in one request shares one fetch.
   */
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
        .select('machine_class, operation, calculator_id, display_order, process_group, process_route, lhr_process_group, applicable_families, canonical_process_id')
        .eq('is_active', true)
        .order('display_order', { ascending: true });

      const ids = [...new Set((mappings ?? []).map((m: any) => m.calculator_id).filter(Boolean))];
      if (ids.length === 0) {
        return { mappings: mappings ?? [], mappingsError: error ?? null, calculators: [], fields: [] };
      }

      const [{ data: calculators }, { data: fields }] = await Promise.all([
        client.from('calculators').select('id, name, version, physics_key').in('id', ids),
        client
          .from('calculator_fields')
          .select('id, calculator_id, field_name, display_label, field_type, unit, default_value, display_order, data_source, source_table, source_field, input_config')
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

  /**
   * The die-casting calculators (migration 893), keyed by spec key: the global,
   * current calculator of each spec name with its fields. A calculator not in
   * the database is absent, so the line that needs it is a named gap.
   */
  loadDieCastingCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return cachedRead('die-casting-calculators', async () => {
      const spec = loadDieCastingCalculatorSpec();
      const client = this.databaseService.getClient(accessToken);
      const { data: calcs } = await client
        .from('calculators')
        .select('id, name, version')
        .in('name', spec.calculators.map((c) => c.name))
        .is('user_id', null)
        .is('retired_at', null);
      const ids = (calcs ?? []).map((c: any) => c.id);
      if (ids.length === 0) return {};
      const { data: fields } = await client
        .from('calculator_fields')
        .select('calculator_id, field_name, display_label, field_type, unit, default_value, display_order, data_source, source_table, source_field')
        .in('calculator_id', ids)
        .order('display_order');
      const out: ReferenceCalculators = {};
      for (const c of spec.calculators) {
        const row = (calcs ?? []).find((x: any) => x.name === c.name);
        const fs = (fields ?? []).filter((f: any) => f.calculator_id === row?.id);
        if (row && fs.length) out[c.key] = { calculatorId: row.id, name: row.name, version: row.version ?? 1, fields: fs };
      }
      return out;
    });
  }

  /**
   * The calculators of a domain spec (heat treatment, ...), keyed by catalog
   * operation: the global, current calculator of each spec name with its fields,
   * under every operation it computes. A calculator not in the database is
   * absent, so the line that needs it is a named gap (run the domain migration).
   */
  loadDomainCalculators(accessToken: string, spec: DomainCalculatorSpec): Promise<ReferenceCalculators> {
    return cachedRead(`domain-calculators:${spec.domain}`, async () => {
      const client = this.databaseService.getClient(accessToken);
      const { data: calcs } = await client
        .from('calculators')
        .select('id, name, version')
        .in('name', spec.calculators.map((c) => c.name))
        .is('user_id', null)
        .is('retired_at', null);
      const ids = (calcs ?? []).map((c: any) => c.id);
      const operational = spec.calculators.filter((c) => c.operations.length > 0).map((c) => c.name);
      if (ids.length === 0) {
        this.reportMissingCalculators(spec.domain, operational, new Set());
        return {};
      }
      const { data: fields } = await client
        .from('calculator_fields')
        .select('calculator_id, field_name, display_label, field_type, unit, default_value, display_order, data_source, source_table, source_field')
        .in('calculator_id', ids)
        .order('display_order');
      const out: ReferenceCalculators = {};
      for (const c of spec.calculators) {
        const row = (calcs ?? []).find((x: any) => x.name === c.name);
        const fs = (fields ?? []).filter((f: any) => f.calculator_id === row?.id);
        if (!row || fs.length === 0) continue;
        // Each field with where the value it states comes from (the spec's note; the database has no column for it).
        const def = { calculatorId: row.id, name: row.name, version: row.version ?? 1, fields: withDomainSpecNotes(spec, row.name, fs) };
        for (const op of c.operations) out[op] = def;
      }
      this.reportMissingCalculators(spec.domain, operational, new Set(Object.values(out).map((d) => d.name)));
      return out;
    });
  }

  /**
   * The sand-casting calculators (migration 956) keyed by their own name: helpers (sizing steps, machine variants) have no operation, so
   * they cannot be keyed by one. The global, current calculator of each spec name with its fields; one not in the database is absent, so the
   * step that needs it is a named gap.
   */
  loadSandCastingCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators('sand-casting-calculators', loadSandCastingCalculatorSpec(), accessToken);
  }

  /** The investment-casting calculators (migration 1046) keyed by their own name, as the sand ones are: one not in the database is absent. */
  loadInvestmentCastingCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators('investment-casting-calculators', loadInvestmentCastingCalculatorSpec(), accessToken);
  }

  /** The global, current database calculator of each calculator a domain spec names, with its fields, keyed by name; read once per request. */
  /** The forging calculators (migration 1050) keyed by their own name, as the sand ones are: one not in the database is absent. */
  loadForgingCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators('forging-calculators', loadForgingCalculatorSpec(), accessToken);
  }

  loadPowderMetalCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators('powder-metal-calculators', loadPowderMetalCalculatorSpec(), accessToken);
  }

  /** The composites calculators (migration 1065) keyed by their own name: one not in the database is absent. */
  loadCompositesCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators('composites-calculators', loadCompositesCalculatorSpec(), accessToken);
  }

  /** The assembly molding (insert molding) calculators (migration 1081), from the database. */
  loadAssemblyMoldingCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators('assembly-molding-calculators', loadAssemblyMoldingCalculatorSpec(), accessToken);
  }

  /** The assembly plastic molding (multi-shot) calculators (migration 1086), from the database. */
  loadAssemblyPlasticMoldingCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators('assembly-plastic-molding-calculators', loadAssemblyPlasticMoldingCalculatorSpec(), accessToken);
  }

  /** The assembly calculators (migration 1078), from the database. */
  loadAssemblyCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators('assembly-calculators', loadAssemblyCalculatorSpec(), accessToken);
  }

  /** The additive manufacturing calculators (migration 1073), from the database. */
  loadAdditiveCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators('additive-calculators', loadAdditiveCalculatorSpec(), accessToken);
  }

  /** The Rapid Prototyping calculators (migration 1105), from the database. */
  loadRapidPrototypingCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators('rapid-prototyping-calculators', loadRapidPrototypingCalculatorSpec(), accessToken);
  }

  /** The bar and tube fabrication calculators (migration 1091), from the database. */
  loadBarTubeCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators('bar-tube-calculators', loadBarTubeCalculatorSpec(), accessToken);
  }

  /** The Roto & Blow Molding calculators (migration 1108), from the database. */
  loadRotoBlowCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators('roto-blow-calculators', loadRotoBlowCalculatorSpec(), accessToken);
  }

  /**
   * The machining Tool Wear calculators (migration 1185), keyed by their own name: they compute no operation of their own, so no catalogue
   * row maps to them and the machining set (one calculator per operation) does not hold them. One not in the database is absent, and the
   * tool it would cost is then named as not costed.
   */
  loadMachiningToolWearCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return cachedRead('machining-tool-wear-calculators', async () => {
      const names = loadMachiningCalculatorSpec().calculators.map((c) => c.name).filter((name) => name.startsWith(TOOL_WEAR_CALCULATOR));
      const client = this.databaseService.getClient(accessToken);
      const { data: calcs } = await client.from('calculators').select('id, name, version').in('name', names).is('user_id', null).is('retired_at', null);
      const found = (calcs ?? []) as { id: string; name: string; version: number | null }[];
      if (found.length === 0) return {};
      const { data: fields } = await client
        .from('calculator_fields')
        .select('calculator_id, field_name, display_label, field_type, unit, default_value, display_order, data_source, source_table, source_field')
        .in('calculator_id', found.map((c) => c.id))
        .order('display_order');
      const rows = (fields ?? []) as (MachiningCalculatorField & { calculator_id: string })[];
      const out: ReferenceCalculators = {};
      for (const c of found) {
        const own = rows.filter((f) => f.calculator_id === c.id);
        if (own.length) out[c.name] = { calculatorId: c.id, name: c.name, version: c.version ?? 1, fields: withSpecNotes(c.name, own) };
      }
      return out;
    });
  }

  /** The vacuum casting calculators (migration 1182), from the database. */
  loadVacuumCastingCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators('vacuum-casting-calculators', loadVacuumCastingCalculatorSpec(), accessToken);
  }

  loadPcbCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators('pcb-calculators', loadPcbCalculatorSpec(), accessToken);
  }

  /** The Sheet Metal - Hydroforming calculators (migration 1110), from the database. */
  loadHydroformingCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators('hydroforming-calculators', loadHydroformingCalculatorSpec(), accessToken);
  }

  /** The Sheet Metal Roll Forming calculators (migration 1113), from the database. */
  loadRollFormingCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators('roll-forming-calculators', loadRollFormingCalculatorSpec(), accessToken);
  }

  /** The Stock Machining calculators (migration 1116), from the database. */
  loadStockMachiningCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators('stock-machining-calculators', loadStockMachiningCalculatorSpec(), accessToken);
  }

  /** The Multi-Spindle Machining calculators (migration 1095), from the database. */
  loadMultiSpindleCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators('multi-spindle-calculators', loadMultiSpindleCalculatorSpec(), accessToken);
  }

  /** The Part Assembly calculators (migration 1100), from the database. */
  loadPartAssemblyCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadSpecCalculators('part-assembly-calculators', loadPartAssemblyCalculatorSpec(), accessToken);
  }

  private loadSpecCalculators(cacheKey: string, spec: DomainCalculatorSpec, accessToken: string): Promise<ReferenceCalculators> {
    return cachedRead(cacheKey, async () => {
      const client = this.databaseService.getClient(accessToken);
      const { data: calcs } = await client
        .from('calculators')
        .select('id, name, version')
        .in('name', spec.calculators.map((c) => c.name))
        .is('user_id', null)
        .is('retired_at', null);
      const ids = (calcs ?? []).map((c: any) => c.id);
      if (ids.length === 0) return {};
      const { data: fields } = await client
        .from('calculator_fields')
        .select('calculator_id, field_name, display_label, field_type, unit, default_value, display_order, data_source, source_table, source_field')
        .in('calculator_id', ids)
        .order('display_order');
      const out: ReferenceCalculators = {};
      for (const c of spec.calculators) {
        const row = (calcs ?? []).find((x: any) => x.name === c.name);
        const fs = (fields ?? []).filter((f: any) => f.calculator_id === row?.id);
        // Each field with where the value it states comes from (the spec's note; the database has no column for it).
        if (row && fs.length) out[c.name] = { calculatorId: row.id, name: row.name, version: row.version ?? 1, fields: withDomainSpecNotes(spec, row.name, fs) };
      }
      return out;
    });
  }

  /**
   * The plastic-molding cycle-time calculators (migration 975) keyed by their own name: the LSR variant has no catalog operation, so they cannot all be keyed by one.
   * The global, current calculator of each spec name with its fields; one not in the database is absent, so the cycle that needs it is a named gap (run migration 975).
   */
  loadPlasticMoldingCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return cachedRead('plastic-molding-calculators', async () => {
      const spec = loadPlasticMoldingCalculatorSpec();
      const client = this.databaseService.getClient(accessToken);
      const { data: calcs } = await client
        .from('calculators')
        .select('id, name, version')
        .in('name', spec.calculators.map((c) => c.name))
        .is('user_id', null)
        .is('retired_at', null);
      const ids = (calcs ?? []).map((c: any) => c.id);
      if (ids.length === 0) {
        this.reportMissingCalculators('Plastic molding', spec.calculators.map((c) => c.name), new Set());
        return {};
      }
      const { data: fields } = await client
        .from('calculator_fields')
        .select('calculator_id, field_name, display_label, field_type, unit, default_value, display_order, data_source, source_table, source_field')
        .in('calculator_id', ids)
        .order('display_order');
      const out: ReferenceCalculators = {};
      for (const c of spec.calculators) {
        const row = (calcs ?? []).find((x: any) => x.name === c.name);
        const fs = (fields ?? []).filter((f: any) => f.calculator_id === row?.id);
        // Each field with where the value it states comes from (the spec's note; the database has no column for it).
        if (row && fs.length) out[c.name] = { calculatorId: row.id, name: row.name, version: row.version ?? 1, fields: withDomainSpecNotes(spec, row.name, fs) };
      }
      this.reportMissingCalculators('Plastic molding', spec.calculators.map((c) => c.name), new Set(Object.keys(out)));
      return out;
    });
  }

  loadHeatTreatmentCalculators(accessToken: string): Promise<ReferenceCalculators> {
    return this.loadDomainCalculators(accessToken, loadHeatTreatmentCalculatorSpec());
  }
}
