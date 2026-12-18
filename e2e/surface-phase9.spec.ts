import { test, expect } from '@playwright/test';

import { referencePartUrl } from './reference-parts';

test('Phase 9: Wet Coat Line is costed, Anodize says what it needs', async ({ page }) => {
  const writes: string[] = [];
  page.on('request', (req) => {
    if (
      req.url().includes(':4000') &&
      ['PUT', 'POST', 'PATCH', 'DELETE'].includes(req.method()) &&
      !/\/calculators\/[^/]+\/execute|\/calculators\/sheet-metal\/lookup|\/process-costs\/calculate$/.test(
        req.url(),
      )
    ) {
      writes.push(`${req.method()} ${req.url()}`);
    }
  });
  await page.goto(
    await referencePartUrl(page, '830-001720-00', '1b3e72f5-67d7-4776-a07d-a82c562a0484'),
  );
  await page
    .getByTitle(/View workflow|Open workflow builder/)
    .first()
    .click();

  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: /^Surface Treatment/ }).click();

  const wetCoat = dialog.locator('label').filter({ hasText: 'Wet Coat Line' });
  await expect(wetCoat).toContainText(/\$\d+\.\d{2}/);
  const anodize = dialog.locator('label').filter({ hasText: /^Anodize/ });
  await expect(anodize).toContainText('not costed');
  await expect(anodize).toHaveAttribute('title', /anodizing type/);

  expect(writes).toEqual([]);
});
