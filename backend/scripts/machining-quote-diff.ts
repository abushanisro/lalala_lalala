// The cost summary of saved parts, line by line, for comparing two branches before a change that moves machining quotes (tool wear by
// minutes in cut): run it on each branch against the same database and diff the two outputs.
//
//   ts-node --transpile-only -r tsconfig-paths/register scripts/machining-quote-diff.ts --user <user id> --items <id,id,...> [--location USA] [--out file.json]
//   ts-node ... machining-quote-diff.ts --diff before.json after.json
//
// The first form runs the application's own BomItemCostingService.getCostSummary in process (no HTTP server, no login: the user's
// database token is minted as the request guard would after a login) and prints, for each part and each of its lines, the process, the
// cycle time, the tool wear (otherCostPerPartUsd) and the line total. The second form prints the lines that differ between two such
// outputs.
//
// It reads only. Every database call it makes goes through fetch; a request that could write (anything but GET or HEAD, save a call of
// one of the database functions listed below, which only read) is refused before it is sent, and the part's entry says what was refused.
import { readFileSync, writeFileSync } from 'fs';

interface QuoteTool { label: string | null; tool: string | null; diameterMm: number | null; minutesInCut: number | null; toolLifeMin: number | null; toolLifeCostUsd: number | null; wearCostUsd: number; changeCostUsd: number; notCosted: string | null }
interface QuoteLine { process: string; machine: string | null; cycleTimeMin: number | null; otherCostPerPartUsd: number | null; otherCostDetail: string | null; totalCost: number | null; tools?: QuoteTool[] }
interface QuotePart { itemId: string; name: string | null; family: string | null; currency: string | null; total: number | null; lines: QuoteLine[]; error?: string }

const option = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

/** The database functions the cost summary calls that only read. A function not listed here is refused like any other write. */
const READ_FUNCTIONS: ReadonlySet<string> = new Set<string>(['get_organization_exchange_rates']);

/** Refuses any request that could write, before it leaves the process. */
function readOnlyFetch(): void {
  const real = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const method = (init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase();
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = new URL(url).pathname;
    const readFunction = method === 'POST' && READ_FUNCTIONS.has(path.slice(path.lastIndexOf('/rpc/') + 5)) && path.includes('/rpc/');
    if (method !== 'GET' && method !== 'HEAD' && !readFunction) throw new Error(`machining-quote-diff reads only: refused ${method} ${path}`);
    return real(input, init);
  }) as typeof fetch;
}

const key = (part: QuotePart, line: QuoteLine, index: number) => `${part.itemId} | ${index} | ${line.process}`;
const near = (a: number | null, b: number | null) => a === b || (a != null && b != null && Math.abs(a - b) < 5e-7);

function diff(beforeFile: string, afterFile: string): void {
  const before = JSON.parse(readFileSync(beforeFile, 'utf8')) as QuotePart[];
  const after = JSON.parse(readFileSync(afterFile, 'utf8')) as QuotePart[];
  const lines = (parts: QuotePart[]) => new Map(parts.flatMap((p) => p.lines.map((l, i) => [key(p, l, i), { part: p, line: l }] as const)));
  const a = lines(before);
  const b = lines(after);
  let changed = 0;
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(k)?.line;
    const y = b.get(k)?.line;
    if (x && y && near(x.cycleTimeMin, y.cycleTimeMin) && near(x.otherCostPerPartUsd, y.otherCostPerPartUsd) && near(x.totalCost, y.totalCost)) continue;
    changed++;
    const show = (l: QuoteLine | undefined) => (l ? `cycle ${l.cycleTimeMin ?? '-'} min, tool wear ${l.otherCostPerPartUsd ?? 0} USD, total ${l.totalCost ?? '-'}` : '(no such line)');
    console.log(`${(a.get(k) ?? b.get(k))!.part.name ?? ''} | ${k}\n  before: ${show(x)}\n  after:  ${show(y)}`);
  }
  for (const p of after) {
    const was = before.find((q) => q.itemId === p.itemId);
    if (was && !near(was.total, p.total)) console.log(`${p.name ?? p.itemId}: part total ${was.total} -> ${p.total} ${p.currency ?? ''}`);
  }
  console.log(`${changed} line(s) differ over ${after.length} part(s)`);
}

async function summaries(userId: string, itemIds: string[], location: string): Promise<QuotePart[]> {
  readOnlyFetch();
  // Loaded here, after the guard, so nothing of the application is imported for the --diff form.
  const { NestFactory } = await import('@nestjs/core');
  const { AppModule } = await import('../src/app.module');
  const { DatabaseService } = await import('../src/common/database/database.service');
  const { BomItemCostingService } = await import('../src/modules/bom-items/bom-item-costing.service');
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const token = app.get(DatabaseService).mintDbUserToken(userId);
    const costing = app.get(BomItemCostingService);
    // The cost summary does not carry the part's name: read once, for a list a person can follow.
    const { data: named } = await app.get(DatabaseService).getClient(token).from('bom_items').select('id, name').in('id', itemIds);
    const names = new Map(((named ?? []) as { id: string; name: string | null }[]).map((r) => [r.id, r.name]));
    const out: QuotePart[] = [];
    for (const itemId of itemIds) {
      try {
        const s = (await costing.getCostSummary(itemId, userId, token, undefined, location)) as unknown as Record<string, unknown>;
        const lines = (Array.isArray(s['processLines']) ? s['processLines'] : []) as Record<string, unknown>[];
        const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
        const text = (v: unknown) => (typeof v === 'string' ? v : null);
        out.push({
          itemId, name: names.get(itemId) ?? null, family: text(s['family']), currency: text(s['currency']), total: num(s['totalCost']),
          lines: lines.map((l) => ({
            process: String(l['process'] ?? ''), machine: text(l['machineName']), cycleTimeMin: num(l['cycleTimeMin']),
            otherCostPerPartUsd: num(l['otherCostPerPartUsd']), otherCostDetail: text(l['otherCostDetail']), totalCost: num(l['totalCost']),
            // The line's tools, when the engine lists them (tool wear by minutes in cut): what its tool wear is made of.
            ...(Array.isArray(l['tools']) ? {
              tools: (l['tools'] as Record<string, unknown>[]).map((t) => ({
                label: text(t['label']) ?? text(t['operation']), tool: text(t['toolSeries']) ?? text(t['toolType']), diameterMm: num(t['diameterMm']),
                minutesInCut: num(t['minutesInCut']), toolLifeMin: num(t['toolLifeMin']), toolLifeCostUsd: num(t['toolLifeCostUsd']),
                wearCostUsd: num(t['wearCostUsd']) ?? 0, changeCostUsd: num(t['changeCostUsd']) ?? 0, notCosted: text(t['notCosted']),
              })),
            } : {}),
          })),
        });
      } catch (error) {
        out.push({ itemId, name: names.get(itemId) ?? null, family: null, currency: null, total: null, lines: [], error: error instanceof Error ? error.message : String(error) });
      }
    }
    return out;
  } finally {
    await app.close();
  }
}

async function main(): Promise<void> {
  const d = process.argv.indexOf('--diff');
  if (d >= 0) {
    const [before, after] = [process.argv[d + 1], process.argv[d + 2]];
    if (!before || !after) throw new Error('usage: --diff before.json after.json');
    return diff(before, after);
  }
  const userId = option('user');
  const itemIds = (option('items') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!userId || itemIds.length === 0) throw new Error('usage: --user <user id> --items <id,id,...> [--location USA] [--out file.json]   or   --diff before.json after.json');
  const parts = await summaries(userId, itemIds, option('location') ?? 'USA');
  const json = JSON.stringify(parts, null, 2);
  const out = option('out');
  if (out) writeFileSync(out, `${json}\n`);
  else console.log(json);
  for (const p of parts) {
    if (p.error) console.error(`${p.itemId}: ${p.error}`);
    else for (const l of p.lines) console.error(`${p.name ?? p.itemId} | ${l.process} | cycle ${l.cycleTimeMin ?? '-'} min | tool wear ${l.otherCostPerPartUsd ?? 0} USD | total ${l.totalCost ?? '-'}`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
