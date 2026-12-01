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
