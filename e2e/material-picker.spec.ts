import { test, expect } from '@playwright/test';

import { anyPartUrl } from './reference-parts';

// Read-only: the Material Database picker on a part lists every process group's materials;
// Ferrous and Non-Ferrous are separated by a Class filter and a Class column.

test('material picker: every process group is listed, Ferrous and Non-Ferrous separated', async ({ page }) => {
  await page.goto(await anyPartUrl(page)); // any part: the picker is the same on each
  await page.getByRole('button', { name: 'Browse' }).first().click();
  const dialog = page.getByRole('dialog').filter({ hasText: 'Material Database' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('tbody tr').first()).toBeVisible({ timeout: 60_000 });

  const groupSelect = dialog.locator('select').first();
  const classSelect = dialog.getByLabel('Material class');
  const optionCount = async (sel: typeof groupSelect) => (await sel.locator('option').allInnerTexts()).length;

  expect(await optionCount(groupSelect)).toBeGreaterThan(10);
  await expect(dialog.getByLabel('Show all process groups')).toHaveCount(0);

  expect(await classSelect.locator('option').allInnerTexts()).toEqual(expect.arrayContaining(['Ferrous', 'Non-Ferrous']));
  for (const cls of ['Ferrous', 'Non-Ferrous']) {
    await classSelect.selectOption(cls);
    await expect(dialog.locator('tbody tr').first()).toBeVisible({ timeout: 60_000 });
    await expect.poll(async () => {
      // The part's current material heads the list whatever the filter, so the selection stays on screen: it is not a filter result.
      const cells = await dialog.locator('tbody tr').evaluateAll((trs) => trs
        .filter((tr) => !(tr.querySelectorAll('td')[2]?.textContent.trim() ?? '').endsWith('Current')) // its "Current" badge
        .map((tr) => tr.querySelectorAll('td')[1]?.textContent?.trim()));
      return cells.length > 0 && cells.every((c) => c === cls);
    }).toBe(true);
  }
});
