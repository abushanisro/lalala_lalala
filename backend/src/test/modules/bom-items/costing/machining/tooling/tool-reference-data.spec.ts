// The reference data machining tool wear is costed from, beyond the reference export's own lookup tables: the time each cutting machine
// stands while a worn tool is replaced (migration 1183, from memory/machining/machine/*.csv) and the researched tool prices
// (migration 1184, memory/machining/tooling/tblToolPrice.csv). Tool wear is costed by the minutes a tool cuts (the project owner's
// decision of 2026-12-02): minutes in cut / tool life = lives used per part, times the price of one life, plus the worn-tool changes.
import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import { join } from 'path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { readCsv } = require('../../../../../../../migrations/scripts/lib/memory-machine-seed.js') as { readCsv: (path: string) => { rows: unknown[] } };

const BACKEND = join(__dirname, '../../../../../../..');
const MIGRATIONS = join(BACKEND, 'migrations');
const MEMORY = join(BACKEND, '../memory/machining');

interface ToolPriceRow {
  Region: 'USA' | 'India'; ToolType: string; ToolSeries: string; ToolMaterial: string; Construction: string;
  DiameterMinMm: number; DiameterMaxMm: number; Price: number; Currency: string; LivesPerTool: number; Regrinds: number;
  RegrindPrice: number | null; ToolLifeMin: number | null; LifeBasis: string | null; Brand: string | null; PartNumber: string | number | null;
  Seller: string; Source: string; RetrievedOn: string; Basis: string;
}

describe("the cutting machines' time to replace a worn tool (migration 1183)", () => {
  const file = join(MIGRATIONS, '1183_machining_worn_tool_change_time.sql');

  it('is what the generator writes from memory/machining/machine', () => {
    const committed = readFileSync(file, 'utf8');
    execFileSync('node', [join(BACKEND, 'scripts/generate-machining-worn-tool-change-migration.js')], { stdio: 'ignore' });
    expect(readFileSync(file, 'utf8')).toBe(committed);
  });

  it('writes each machine its own time by class and name, for every location', () => {
    const sql = readFileSync(file, 'utf8');
    expect(sql).toContain('($str$2_axis_bar_feed_lathe_with_sub_spindle$str$, $str$Haas DS-30 with BAR3010SS Feeder$str$, 60)');
    expect(sql).toContain('($str$wire_edm$str$, $str$Fanuc 0id$str$, 60)');
    expect(sql).toContain('($str$simultaneous_turning$str$, $str$Index MS16C-6$str$, 60)');
    expect(sql).toContain('219 machines in 18 classes');
    expect(sql).not.toMatch(/m\.location/);
    // one mill-turn's file gives five minutes, not one: each machine keeps its own figure
    expect(sql.match(/\$str\$machining_millturn\$str\$, \$str\$[^$]+\$str\$, 300\)/g)).toHaveLength(1);
  });

  it('gives no key to a machine whose file has no such time: bench and deburr cells, bevel gear cutters, grinders, gear machines', () => {
    const sql = readFileSync(file, 'utf8');
    for (const absent of ['Manual Bench Cell', 'Gleason']) expect(sql).not.toContain(absent);
    expect(sql).not.toMatch(/\(\$str\$[a-z0-9_]*(grinder|grind|hob_machine|broach|shaper|shaver)[a-z0-9_]*\$str\$,/);
  });
});

describe('the researched cutting tool prices (migration 1184, memory/machining/tooling/tblToolPrice.csv)', () => {
  const file = join(MIGRATIONS, '1184_machining_tool_prices.sql');
  const rows = readCsv(join(MEMORY, 'tooling/tblToolPrice.csv')).rows as ToolPriceRow[];
  const declared = new Set((readCsv(join(MEMORY, 'lookup/tblSystemToolDeclarations.csv')).rows as { ToolType: string }[]).map((r) => r.ToolType));

  it('is what the generator writes from memory/machining/tooling (it checks every row)', () => {
    const committed = readFileSync(file, 'utf8');
    execFileSync('node', [join(BACKEND, 'scripts/generate-machining-tooling-reference-migration.js')], { stdio: 'ignore' });
    expect(readFileSync(file, 'utf8')).toBe(committed);
  });

  it('is staged as one lookup_table row the lookup service reads by key, every row naming its own region', () => {
    const sql = readFileSync(file, 'utf8');
    expect(sql).toContain(`'lookup_table', 'USA', '2026-03', 'tblToolPrice', '${rows.length}',`);
    expect(new Set(rows.map((r) => r.Region))).toEqual(new Set(['USA', 'India']));
  });

  it('holds only prices read on a page: a URL, the day it was read, the seller and what the page says, in the region\'s own currency', () => {
    for (const r of rows) {
      expect(r.Source).toMatch(/^https:\/\//);
      expect(r.RetrievedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(r.Seller.length).toBeGreaterThan(1);
      expect(r.Basis.length).toBeGreaterThan(10);
      expect(r.Currency).toBe(r.Region === 'USA' ? 'USD' : 'INR');
      expect(r.Price).toBeGreaterThan(0);
    }
  });

  it('names tool types as the reference export does, and adds only the types it has no name for', () => {
    const own = new Set(rows.map((r) => r.ToolType).filter((t) => !declared.has(t)));
    for (const t of own) expect(['Center Drill', 'Countersink', 'Knurling Wheel', 'Push Type Keyway Broach', 'Router Bit', 'Band Saw Blade']).toContain(t);
  });

  it('counts a solid tool as used once unless a regrind price is on file, and an insert by its cutting edges', () => {
    for (const r of rows) {
      expect(Number.isInteger(r.LivesPerTool) && r.LivesPerTool >= 1).toBe(true);
      if (r.Construction !== 'Insert-Based') expect(r.LivesPerTool).toBe(1);
      if (r.Regrinds > 0) expect(r.RegrindPrice).toBeGreaterThan(0);
      else expect(r.RegrindPrice).toBeNull();
    }
  });

  it('gives a tool life only with the published basis it is from', () => {
    for (const r of rows) {
      expect(r.ToolLifeMin == null).toBe(r.LifeBasis == null);
      if (r.LifeBasis != null) expect(r.LifeBasis).toMatch(/https:\/\//);
    }
  });

  it('gives each size of a tool one price: the diameter bands of a tool do not overlap', () => {
    const tools = new Map<string, ToolPriceRow[]>();
    for (const r of rows) {
      const key = [r.Region, r.ToolType, r.ToolSeries, r.Construction].join('|');
      tools.set(key, [...(tools.get(key) ?? []), r]);
    }
    for (const [key, own] of tools) {
      const sorted = [...own].sort((a, b) => a.DiameterMinMm - b.DiameterMinMm);
      let below: ToolPriceRow | null = null;
      for (const r of sorted) {
        expect(r.DiameterMaxMm).toBeGreaterThanOrEqual(r.DiameterMinMm);
        if (below !== null && r.DiameterMinMm <= below.DiameterMaxMm) throw new Error(`${key}: two rows cover ${r.DiameterMinMm} mm`);
        below = r;
      }
    }
  });
});

// What a machined part's workholding is chosen and costed from (migration 1188, memory/machining/tooling): the rules, each with its
// source; the published prices of the items made for one part; and the values a dedicated fixture is costed with, as a part is.
describe('the workholding reference data (migration 1188)', () => {
  const file = join(MIGRATIONS, '1188_machining_workholding_reference.sql');
  interface Rule { Rule: string; MachineKind: string; Condition: string; Workholder: string | null; InstallTable: string | null; ChargedItem: string | null; Support: string | null; Source: string; SourceUrl: string | null }
  interface ItemPrice { Item: string; Region: string; SizeMinMm: number; SizeMaxMm: number; Price: number; Currency: string; PackQty: number; Seller: string; Source: string; RetrievedOn: string; Basis: string }
  interface Recipe { Key: string; Value: number | string; Unit: string; Source: string; SourceUrl: string | null }
  const rules = readCsv(join(MEMORY, 'tooling/tblWorkholdingRules.csv')).rows as Rule[];
  const prices = readCsv(join(MEMORY, 'tooling/tblWorkholdingItemPrices.csv')).rows as ItemPrice[];
  const recipe = readCsv(join(MEMORY, 'tooling/tblFixtureRecipe.csv')).rows as Recipe[];
  const installed = (table: string) => new Map((readCsv(join(MEMORY, `lookup/${table}.csv`)).rows as { Name: string; 'Install And Remove Time (min)': number }[]).map((r) => [r.Name, r['Install And Remove Time (min)']]));
  const value = (key: string) => recipe.find((r) => r.Key === key)?.Value;

  it('is what the generator writes from memory/machining/tooling, which leaves the tool prices of 1184 as they are', () => {
    const committed = readFileSync(file, 'utf8');
    const toolPrices = readFileSync(join(MIGRATIONS, '1184_machining_tool_prices.sql'), 'utf8');
    execFileSync('node', [join(BACKEND, 'scripts/generate-machining-tooling-reference-migration.js')], { stdio: 'ignore' });
    expect(readFileSync(file, 'utf8')).toBe(committed);
    expect(readFileSync(join(MIGRATIONS, '1184_machining_tool_prices.sql'), 'utf8')).toBe(toolPrices);
  });

  it('stages each table as one lookup_table row', () => {
    const sql = readFileSync(file, 'utf8');
    expect(sql).toContain(`'lookup_table', 'USA', '2026-03', 'tblWorkholdingRules', '${rules.length}',`);
    expect(sql).toContain(`'lookup_table', 'USA', '2026-03', 'tblWorkholdingItemPrices', '${prices.length}',`);
    expect(sql).toContain(`'lookup_table', 'USA', '2026-03', 'tblFixtureRecipe', '${recipe.length}',`);
  });

  it('names a workholder as the reference export does, with the install time that list gives it', () => {
    const milling = installed('tblInstallingMillingWorkholders');
    const turning = installed('tblInstallingTurningWorkholders');
    const chosen = (rule: string) => rules.find((r) => r.Rule === rule);
    for (const r of rules.filter((x) => x.InstallTable != null)) {
      expect((r.InstallTable === 'tblInstallingMillingWorkholders' ? milling : turning).has(String(r.Workholder))).toBe(true);
    }
    expect(milling.get(String(chosen('M1')?.Workholder))).toBe(18); // Plain Milling Vise
    expect(milling.get(String(chosen('M2')?.Workholder))).toBe(12); // Table Clamping
    expect(turning.get(String(chosen('T1')?.Workholder))).toBe(10); // Collet Chuck
    expect(turning.get(String(chosen('T4')?.Workholder))).toBe(25); // 3 Jaw Chuck with Soft Jaw
  });

  it('gives every rule its source, and charges only the items made for the one part', () => {
    for (const r of rules) {
      expect(r.Source.length).toBeGreaterThan(20);
      if (r.SourceUrl != null) expect(r.SourceUrl).toMatch(/^https:\/\//);
    }
    const charged = new Map(rules.filter((r) => r.ChargedItem != null).map((r) => [r.Rule, r.ChargedItem]));
    expect(Object.fromEntries(charged)).toEqual({ M4: 'dedicated_fixture', M5: 'soft_jaws', T4: 'soft_jaws', T5: 'mandrel', X1: 'machine_record_fixture' });
    // a vise, a chuck, a collet chuck and table clamps belong to the machine: no item
    for (const rule of ['M1', 'M2', 'M3', 'T1', 'T2', 'T3']) expect(charged.has(rule)).toBe(false);
  });

  it('supports a long turned part by its length over its diameter, as the published rule states', () => {
    expect(rules.filter((r) => r.Support != null).map((r) => [r.Rule, r.Support])).toEqual([['T6', 'none'], ['T7', 'tailstock centre'], ['T8', 'steady rest']]);
  });

  it('prices each item in the USA, read on a page, and soft jaws by the chuck they fit', () => {
    for (const p of prices) {
      expect(p.Source).toMatch(/^https:\/\//);
      expect(p.RetrievedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(p.Currency).toBe(p.Region === 'USA' ? 'USD' : 'INR');
    }
    const usa = (item: string) => prices.filter((p) => p.Region === 'USA' && p.Item === item);
    for (const item of ['lathe_soft_jaws', 'vise_soft_jaws', 'rest_button', 'round_locating_pin', 'strap_clamp_assembly']) expect(usa(item).length).toBeGreaterThan(0);
    expect(usa('lathe_soft_jaws').map((p) => [p.SizeMaxMm, p.Price, p.PackQty])).toEqual([[165, 68, 3], [210, 86, 3], [254, 93, 3], [305, 218, 3]]);
    // India lists soft jaws; a locator or a clamp set has no sized, priced Indian listing, so it reads the USA row
    expect([...new Set(prices.filter((p) => p.Region === 'India').map((p) => p.Item))]).toEqual(['lathe_soft_jaws']);
  });

  it('holds the 3-2-1 locators and the project owner\'s four decisions for a dedicated fixture', () => {
    expect([value('primaryLocators'), value('secondaryLocators'), value('tertiaryLocators')]).toEqual([3, 2, 1]);
    expect([value('clampsUpToThreshold'), value('clampsAboveThreshold'), value('clampCountThresholdVariable')]).toEqual([2, 4, 'maxViseSize']);
    expect([value('plateMarginPerClampedSideMm'), value('clampedSides')]).toEqual([88.9, 2]);
    expect(value('plateThicknessMm')).toBe(28);
    expect(value('indiaBuildRate')).toBe('mill');
  });
});
