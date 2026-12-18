import { test, expect } from '@playwright/test';

import { referencePartUrl } from './reference-parts';

test('bend group and Flat Pattern come from feature_graph_v2 and the summary', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(
    await referencePartUrl(page, '830-001720-00', '1b3e72f5-67d7-4776-a07d-a82c562a0484'),
  );

  const bendNode = page.getByText('R0.8 × 4', { exact: true }).first();
  await expect(bendNode).toBeVisible({ timeout: 60_000 });
  await bendNode.click();
  await expect(page.getByText('R0.8 mm × 4', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Press Brake', { exact: true }).first()).toBeVisible();

  await expect(page.getByText('Flat Pattern', { exact: true }).first()).toBeVisible();
  expect(errors).toEqual([]);
});
