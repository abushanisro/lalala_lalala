import * as fs from 'fs';
import * as path from 'path';

/**
 * The rows migration 1204 stages, read from the migration itself: the tests choose instruments from the catalogue the database
 * gets, so a changed figure there shows here.
 */
export function stagedRows(table: 'inspection_instruments' | 'inspection_gauge_rule'): Record<string, unknown>[] {
  const sql = fs.readFileSync(path.join(__dirname, '../../../../../../../migrations/1204_inspection_instruments.sql'), 'utf8');
  const start = sql.indexOf(`'{"table_name": "${table}"`);
  const end = sql.indexOf(`}'::jsonb`, start);
  if (start < 0 || end < 0) throw new Error(`migration 1204 does not stage ${table}`);
  const raw = JSON.parse(sql.slice(start + 1, end + 1).replace(/''/g, "'")) as { rows: Record<string, unknown>[] };
  return raw.rows;
}
