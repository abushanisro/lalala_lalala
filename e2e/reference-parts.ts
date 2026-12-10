import { test, type Page } from '@playwright/test';

// The UI specs run against whatever data the signed-in account can see: stage, or a developer's local database. They used to open
// fixed stage ids only, which do not exist locally, so every spec timed out after four minutes (QA 2026-12-08, OBS-3). Each still
// opens its stage part when this account can see it; otherwise it finds the part by its drawing number or name through the app's
// own API, and skips with the reason when this account has no such part, so a run says exactly which data it lacked.
//
// A part that is found but holds other data than the stage reference (another analysis, another route) still fails: the specs
// check that data, and a skip would hide a regression.
//
// Locally, the dev-auth bypass acts as ADMIN_FALLBACK_EMAIL (backend .env): point it at the account that owns the reference
// parts to run these specs against them. E2E_PART_URLS may also map a part to a page, as JSON: {"830-001720-00": "/projects/…"}.

interface Item { id: string; bomId: string; name?: string; partNumber?: string }

const PAGE_SIZE = 100;
const MAX_PAGES = 20;

/**
 * GET through the app's API. Only `missingOk` statuses (an item this account cannot see) read as null: any other failure throws,
 * so a backend that is down or refusing fails the spec instead of skipping it as if the part were missing.
 */
async function getJson<T>(page: Page, path: string, missingOk: readonly number[] = []): Promise<T | null> {
  const res = await page.request.get(path);
  if (missingOk.includes(res.status())) return null;
  if (!res.ok()) throw new Error(`GET ${path} answered ${res.status()}: the app's API must be up to find the reference part`);
  return (await res.json()) as T;
}

function itemsOf(body: unknown): Item[] {
  if (Array.isArray(body)) return body as Item[];
  const b = body as { items?: Item[]; data?: Item[] | { items?: Item[] } } | null;
  if (Array.isArray(b?.items)) return b.items;
  if (Array.isArray(b?.data)) return b.data;
  return b?.data && Array.isArray(b.data.items) ? b.data.items : [];
}

function overrideFor(key: string): string | null {
  try {
    const map = JSON.parse(process.env.E2E_PART_URLS ?? '{}') as Record<string, string>;
    return map[key] ?? null;
  } catch {
    throw new Error('E2E_PART_URLS is not valid JSON');
  }
}

async function itemUrl(page: Page, item: Item): Promise<string | null> {
  const bom = await getJson<{ projectId?: string; data?: { projectId?: string } }>(page, `/api/v1/boms/${item.bomId}`);
  const projectId = bom?.projectId ?? bom?.data?.projectId;
  return projectId ? `/projects/${projectId}/bom/${item.bomId}/items/${item.id}/manufacturing-intelligence` : null;
}

/** Letters and digits only, lower case: "830-001720-00" and the name "830 001720 00" are the same part. */
const normalized = (s: string | undefined) => (s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Finds a part this account can see whose name or part number is `key`, ignoring case, spaces and punctuation. An import keeps
 * the drawing's number in the name and adds a suffix to the part number ("830-001720-0-20260821-279"), so both are compared.
 * The item search covers part numbers and descriptions but not names, so it is tried first and then the list is read.
 */
async function findItem(page: Page, key: string): Promise<Item | null> {
  const wanted = normalized(key);
  const matches = (i: Item) => normalized(i.partNumber) === wanted || normalized(i.name) === wanted;
  const searched = itemsOf(await getJson<unknown>(page, `/api/v1/bom-items?search=${encodeURIComponent(key)}&limit=${PAGE_SIZE}`));
  const hit = searched.find(matches);
  if (hit) return hit;
  for (let p = 1; p <= MAX_PAGES; p++) {
    const items = itemsOf(await getJson<unknown>(page, `/api/v1/bom-items?page=${p}&limit=${PAGE_SIZE}`));
    const found = items.find(matches);
    if (found) return found;
    if (items.length < PAGE_SIZE) break;
  }
  return null;
}

/**
 * The manufacturing-intelligence page of a reference part, or a skip naming the missing part.
 * `key` is the part's drawing number or name, as the spec's own comment names it; `stageItemId` the item the spec opens on stage.
 */
export async function referencePartUrl(page: Page, key: string, stageItemId?: string): Promise<string> {
  const override = overrideFor(key);
  if (override) return override;
  const stage = stageItemId ? await getJson<{ data?: Item } & Partial<Item>>(page, `/api/v1/bom-items/${stageItemId}`, [400, 403, 404]) : null;
  const stageItem = stage?.data ?? (stage?.id ? (stage as Item) : null);
  const item = stageItem ?? (await findItem(page, key));
  const url = item ? await itemUrl(page, item) : null;
  test.skip(!url, `Reference part "${key}" is not in the data this account can see (see e2e/reference-parts.ts).`);
  return url ?? ''; // test.skip above has thrown when there is none
}

/** Any part this account can see, for specs that only need a part page. */
export async function anyPartUrl(page: Page): Promise<string> {
  const items = itemsOf(await getJson<unknown>(page, `/api/v1/bom-items?limit=${PAGE_SIZE}`));
  for (const item of items) {
    const url = await itemUrl(page, item);
    if (url) return url;
  }
  test.skip(true, 'This account can see no BOM items to open a part page on.');
  return '';
}

/** Any BOM page this account can see, for specs that only need a BOM page. */
export async function anyBomUrl(page: Page): Promise<string> {
  const url = (await anyPartUrl(page)).replace(/\/items\/.*$/, '');
  return url;
}
