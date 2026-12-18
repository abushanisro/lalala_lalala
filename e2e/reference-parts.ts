import { test, type Page } from '@playwright/test';

interface Item {
  id: string;
  bomId: string;
  name?: string;
  partNumber?: string;
}

const PAGE_SIZE = 100;
const MAX_PAGES = 20;

async function getJson<T>(
  page: Page,
  path: string,
  missingOk: readonly number[] = [],
): Promise<T | null> {
  const res = await page.request.get(path);
  if (missingOk.includes(res.status())) return null;
  if (!res.ok())
    throw new Error(
      `GET ${path} answered ${res.status()}: the app's API must be up to find the reference part`,
    );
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
  const bom = await getJson<{ projectId?: string; data?: { projectId?: string } }>(
    page,
    `/api/v1/boms/${item.bomId}`,
  );
  const projectId = bom?.projectId ?? bom?.data?.projectId;
  return projectId
    ? `/projects/${projectId}/bom/${item.bomId}/items/${item.id}/manufacturing-intelligence`
    : null;
}

const normalized = (s: string | undefined) =>
  (s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

async function findItem(page: Page, key: string): Promise<Item | null> {
  const wanted = normalized(key);
  const matches = (i: Item) =>
    normalized(i.partNumber) === wanted || normalized(i.name) === wanted;
  const searched = itemsOf(
    await getJson<unknown>(
      page,
      `/api/v1/bom-items?search=${encodeURIComponent(key)}&limit=${PAGE_SIZE}`,
    ),
  );
  const hit = searched.find(matches);
  if (hit) return hit;
  for (let p = 1; p <= MAX_PAGES; p++) {
    const items = itemsOf(
      await getJson<unknown>(page, `/api/v1/bom-items?page=${p}&limit=${PAGE_SIZE}`),
    );
    const found = items.find(matches);
    if (found) return found;
    if (items.length < PAGE_SIZE) break;
  }
  return null;
}

export async function referencePartUrl(
  page: Page,
  key: string,
  stageItemId?: string,
): Promise<string> {
  const override = overrideFor(key);
  if (override) return override;
  const stage = stageItemId
    ? await getJson<{ data?: Item } & Partial<Item>>(
        page,
        `/api/v1/bom-items/${stageItemId}`,
        [400, 403, 404],
      )
    : null;
  const stageItem = stage?.data ?? (stage?.id ? (stage as Item) : null);
  const item = stageItem ?? (await findItem(page, key));
  const url = item ? await itemUrl(page, item) : null;
  test.skip(
    !url,
    `Reference part "${key}" is not in the data this account can see (see e2e/reference-parts.ts).`,
  );
  return url ?? '';
}

export async function anyPartUrl(page: Page): Promise<string> {
  const items = itemsOf(
    await getJson<unknown>(page, `/api/v1/bom-items?limit=${PAGE_SIZE}`),
  );
  for (const item of items) {
    const url = await itemUrl(page, item);
    if (url) return url;
  }
  test.skip(true, 'This account can see no BOM items to open a part page on.');
  return '';
}

export async function anyBomUrl(page: Page): Promise<string> {
  const url = (await anyPartUrl(page)).replace(/\/items\/.*$/, '');
  return url;
}
