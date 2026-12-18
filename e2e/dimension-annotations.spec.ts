import { test, expect, type Page } from '@playwright/test';

import { referencePartUrl } from './reference-parts';

const SHEET_METAL = ['830-002023-00', '71cd6a44-904c-4691-9497-3d240f070b5e'] as const;
const MILLED = ['40-201-G', '896c87dc-2822-4a64-8c52-197cedd9be27'] as const;

const labels = (page: Page) =>
  page
    .locator('button[title*=": "]:not([data-testid])')
    .filter({ hasText: /^(\d+× )?(Ø|R|Slot )/ });

async function openWithDimensions(
  page: Page,
  [partNumber, stageItemId]: readonly [string, string],
) {
  await page.goto(await referencePartUrl(page, partNumber, stageItemId));
  const toggle = page.getByTestId('dimension-toggle');
  await expect(toggle).toBeVisible({ timeout: 180_000 });
  return toggle;
}

test('sheet metal: one Ø per hole and one R per bend, grouped, filterable, following the model', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const toggle = await openWithDimensions(page, SHEET_METAL);

  await expect(labels(page)).toHaveCount(0);
  await toggle.click();
  await expect(labels(page)).toHaveCount(5, { timeout: 30_000 });
  const texts = await labels(page).allTextContents();
  expect(texts.sort()).toEqual(['2× Ø3', '2× Ø3.5', '5× R0.5', '5× Ø4.8', 'Ø1.6'].sort());
  await page.screenshot({
    path: (process.env.SHOTS_DIR ?? 'test-results') + '/dimensions-all.png',
  });

  await toggle.click();
  await expect(labels(page)).toHaveCount(4);
  expect(
    (await labels(page).allTextContents()).every((t) => /Ø/.test(t) && !/R/.test(t)),
  ).toBe(true);
  await toggle.click();
  await expect(labels(page)).toHaveCount(1);
  expect(await labels(page).allTextContents()).toEqual(['5× R0.5']);
  await toggle.click();
  await expect(labels(page)).toHaveCount(0);

  await toggle.click();
  await expect(labels(page)).toHaveCount(5);
  const before = await labels(page).first().boundingBox();
  const canvas = page.locator('canvas').first();
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.12, box.y + box.height * 0.75);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.12 + 140, box.y + box.height * 0.75 + 40, {
    steps: 12,
  });
  await page.mouse.up();
  await page.mouse.wheel(0, -300);
  await page.waitForTimeout(500);
  await expect(labels(page)).toHaveCount(5);
  const after = await labels(page).first().boundingBox();
  expect(
    before &&
      after &&
      (Math.abs(before.x - after.x) > 2 || Math.abs(before.y - after.y) > 2),
  ).toBe(true);
  await page.screenshot({
    path: (process.env.SHOTS_DIR ?? 'test-results') + '/dimensions-rotated.png',
  });

  const first = labels(page).first();
  await first.click();
  await expect(first).toHaveCSS('color', 'rgb(251, 191, 36)');
  await page.waitForTimeout(600);
  await page.screenshot({
    path: (process.env.SHOTS_DIR ?? 'test-results') + '/dimensions-selected.png',
  });
  await first.click();
  await expect(first).toHaveCSS('color', 'rgb(45, 212, 191)');
  expect(errors).toEqual([]);
});

test('milled: a counterbored hole is one callout listing both diameters', async ({
  page,
}) => {
  const toggle = await openWithDimensions(page, MILLED);
  await toggle.click();
  await expect(labels(page).filter({ hasText: 'Ø27.6 / Ø24.8' })).toHaveCount(1, {
    timeout: 30_000,
  });
  await page.screenshot({
    path: (process.env.SHOTS_DIR ?? 'test-results') + '/dimensions-milled.png',
  });
});

const BSPLINE_PART = ['rmp-00015-c', 'b42dd401-2ceb-45e2-9781-b80c62ec7f9e'] as const;
test('B-spline part: holes and the large radius are found, grouped, and the toggle is offered', async ({
  page,
}) => {
  const toggle = await openWithDimensions(page, BSPLINE_PART);
  await toggle.click();
  const total = Number(/\((\d+)\)/.exec((await toggle.textContent()) ?? '')?.[1]);
  expect(total).toBeGreaterThan(0);
  await expect(labels(page)).toHaveCount(total, { timeout: 30_000 });
  const texts = await labels(page).allTextContents();
  expect(texts).toContain('R45.75 ±0.15');
  expect(texts).toContain('Ø40.08 ±0.1');
  expect(texts).toContain('4× R4.75 ±0.15');
  expect(texts).toContain('Slot 15 × 29');
  expect(texts.some((t) => /^\d+× R1\.5$/.test(t))).toBe(true);
  expect(texts.length).toBeLessThan(40);
  await page.screenshot({
    path: (process.env.SHOTS_DIR ?? 'test-results') + '/dimensions-bspline.png',
  });
});

test('PMI view: GD&T frames sit on the callouts the file names, the rest is listed, no datum references are invented', async ({
  page,
}) => {
  const toggle = await openWithDimensions(page, BSPLINE_PART);
  for (let i = 0; i < 4; i++) await toggle.click();
  await expect(toggle).toContainText('PMI');
  const frames = page.locator('[title*="from STEP PMI ("]');
  await expect(frames.first()).toBeVisible({ timeout: 30_000 });
  const text = (await frames.allTextContents()).join(' ');
  expect(text).toContain('⌖0.15');
  expect(text).toContain('⌭0.015');
  expect(await page.locator('[title^="Datum C"]').count()).toBe(1);
  const labelTexts = await page
    .locator('button[title*=": "]:not([data-testid])')
    .allTextContents();
  expect(labelTexts.some((t) => /R1\.5$/.test(t))).toBe(false);
  const panel = page.getByTestId('pmi-panel');
  await expect(panel).toContainText('⏥0.25');
  await expect(panel).toContainText('⌖0.05');
  await expect(panel).toContainText('Width 15');
  const review = page.getByTestId('pmi-review');
  await expect(review).toContainText('Engineer review');
  await expect(review).toContainText('Width2');
  await expect(review.getByTestId('pmi-review-state').first()).toBeVisible();
  await expect(page.locator('[title^="PMI Width 15 ±0.25"]').first()).toBeVisible();
  await page.getByTestId('pmi-panel-toggle').click();
  await expect(page.getByTestId('pmi-review')).toHaveCount(0);
  await page.getByTestId('pmi-panel-toggle').click();
  await expect(page.getByTestId('pmi-review')).toBeVisible();
  await expect(panel).toContainText(
    'Datum references (A-B-C) are not stored as data in this STEP',
  );
  expect(text).not.toMatch(/A-B-C/);
  await page.screenshot({
    path: (process.env.SHOTS_DIR ?? 'test-results') + '/pmi-view.png',
  });
});

test("PMI graphics view: the CAD's own drawn PMI is on the model, including the slot width tolerance", async ({
  page,
}) => {
  const toggle = await openWithDimensions(page, BSPLINE_PART);
  for (let i = 0; i < 5; i++) await toggle.click();
  await expect(toggle).toContainText('PMI graphics');
  await expect(toggle).toContainText('(20)');
  await page.waitForTimeout(1500);
  expect(await page.locator('button[title*=": "]:not([data-testid])').count()).toBe(0);
  await page.screenshot({
    path: (process.env.SHOTS_DIR ?? 'test-results') + '/pmi-graphics.png',
  });
});
