import { test, expect } from '@playwright/test';

import { referencePartUrl } from './reference-parts';

test('Press Brake calculator shows the UTS the quote used, with its source', async ({
  page,
}) => {
  await page.goto(
    await referencePartUrl(
      page,
      'Rtp2 Mag2 Backframe',
      'b035cccf-8fd2-45cf-97b6-9cce68d53d6a',
    ),
  );
  await page.getByRole('button', { name: 'Cost', exact: true }).first().click();
  await expect(page.getByText('Direct Process Costs').first()).toBeVisible();
  await page.waitForTimeout(8000);

  await page
    .getByRole('button', { name: /Press Brake.*·/ })
    .first()
    .click();
  await page.getByTitle('Open in process calculator').first().click();
  await expect(page.getByText('Calculator - cycleTime')).toBeVisible();

  await expect(page.locator('input#UTS')).toHaveValue('310');
  await expect(
    page.getByText(/raw_materials — "Aluminum, ANSI 6061" ultimate tensile strength/),
  ).toBeVisible();
  await expect(page.getByText('(Mpa) (Mpa)')).toHaveCount(0);
});
