// QA-003 / migration 1244: a view in public runs as its owner unless it is created WITH (security_invoker = true), and then the base
// tables' row-level security does not apply through it: signed-in users read every organization's rows. CREATE OR REPLACE VIEW
// without the option also drops it from a view that had it. So every view a migration from 1244 on creates or replaces must say so.
// (1244 itself refuses to finish while any public view signed-in users can read runs as its owner; this catches it before a deploy.)
import * as fs from 'fs';
import * as path from 'path';

const MIGRATIONS = path.resolve(__dirname, '../../../migrations');
const FIRST_CHECKED = 1244;

/** Views a SQL text creates or replaces in public (or unqualified) without security_invoker in their WITH options. */
export function viewsRunningAsOwner(sql: string): string[] {
  const code = sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const statement = /\bcreate\s+(?:or\s+replace\s+)?(?:temp(?:orary)?\s+)?(?:recursive\s+)?view\s+((?:"?[\w]+"?\.)?"?[\w]+"?)\s*(?:\([^)]*\)\s*)?(?:with\s*\(([^)]*)\)\s*)?as\b/gi;
  const open: string[] = [];
  for (const m of code.matchAll(statement)) {
    const name = m[1].replace(/"/g, '');
    const schema = name.includes('.') ? name.split('.')[0].toLowerCase() : 'public';
    if (schema !== 'public') continue;
    if (!/\bsecurity_invoker\s*=\s*(true|on|1|yes)\b/i.test(m.at(2) ?? '')) open.push(name);
  }
  return open;
}

describe('views run as the caller (QA-003, migration 1244)', () => {
  it('finds a view created or replaced without security_invoker, and accepts one with it', () => {
    expect(viewsRunningAsOwner('CREATE VIEW public.a AS SELECT 1;')).toEqual(['public.a']);
    expect(viewsRunningAsOwner('create or replace view b as select 1;')).toEqual(['b']);
    expect(viewsRunningAsOwner('CREATE OR REPLACE VIEW public.c (x) AS SELECT 1;')).toEqual(['public.c']);
    expect(viewsRunningAsOwner('CREATE VIEW public.d WITH (security_barrier = true) AS SELECT 1;')).toEqual(['public.d']);
    expect(viewsRunningAsOwner('CREATE OR REPLACE VIEW public.e WITH (security_invoker = true) AS SELECT 1;')).toEqual([]);
    expect(viewsRunningAsOwner('CREATE VIEW f WITH (security_barrier, security_invoker = on) AS SELECT 1;')).toEqual([]);
    expect(viewsRunningAsOwner('CREATE MATERIALIZED VIEW public.g AS SELECT 1;')).toEqual([]);
    expect(viewsRunningAsOwner('CREATE VIEW kpi.h AS SELECT 1;')).toEqual([]);
    expect(viewsRunningAsOwner('-- CREATE VIEW public.i AS SELECT 1;\nSELECT 1;')).toEqual([]);
  });

  it(`every view a migration from ${FIRST_CHECKED} on creates in public runs as the caller`, () => {
    const offenders = fs
      .readdirSync(MIGRATIONS)
      .filter((f) => /^\d+_.*\.sql$/.test(f) && Number(f.split('_')[0]) >= FIRST_CHECKED)
      .flatMap((f) => viewsRunningAsOwner(fs.readFileSync(path.join(MIGRATIONS, f), 'utf8')).map((v) => `${f}: ${v}`));
    expect(offenders).toEqual([]);
  });

  it('migration 1244 turns on security_invoker for the fifteen views QA found open', () => {
    const sql = fs.readFileSync(path.join(MIGRATIONS, '1244_views_run_as_the_caller.sql'), 'utf8');
    const fixed = [...sql.matchAll(/^ALTER VIEW IF EXISTS public\.(\w+) SET \(security_invoker = true\);$/gm)].map((m) => m[1]);
    expect(fixed).toEqual([
      'bom_items_with_cad_analysis', 'child_part_cost_summary', 'manufactured_parts_costs', 'manufacturing_insights_summary',
      'material_lookup_view', 'metal_materials_summary', 'plastic_materials_summary', 'process_planning_with_bom_details',
      'purchased_parts_costs', 'rfq_email_stats', 'rfq_summary', 'rfq_tracking_summary', 'sm_material_usage_reference',
      'supplier_evaluation_summary', 'vendor_quote_comparison',
    ]);
  });
});
