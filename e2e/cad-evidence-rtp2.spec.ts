import { test, expect } from '@playwright/test';

import { referencePartUrl } from './reference-parts';

test('Rtp2 laser calculator: cut length and pierce popups match the engine numbers', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(
    await referencePartUrl(
      page,
      'Rtp2 Mag2 Backframe',
      'b035cccf-8fd2-45cf-97b6-9cce68d53d6a',
    ),
  );
  await page.getByRole('button', { name: 'Cost', exact: true }).first().click();
  await expect(
    page.getByRole('button', { name: /Laser Cutting.*·/ }).first(),
  ).toBeVisible({ timeout: 150_000 });
  await page.waitForTimeout(3000);

  await page.getByRole('button', { name: 'Edit', exact: true }).nth(1).click();
  const dialog = page.getByRole('dialog').first();
  await expect(dialog.getByText('1. Process')).toBeVisible();
  await dialog.getByTitle('Use Calculator').last().click();
  await expect(page.getByText('Calculator - cycleTime')).toBeVisible();
  const chooser = page.getByText('Choose a calculator');
  if (await chooser.count()) {
    await chooser.click();
    await page
      .getByRole('option', { name: /Laser Cutting/i })
      .first()
      .click();
  }
  await page.waitForTimeout(4000);

  const cutEye = page.getByTitle(/CAD faces/).nth(0);
  await expect(cutEye).toBeVisible();
  await cutEye.click();
  const popup = page.locator('div.fixed', { hasText: /^CAD evidence:/ });
  await expect(popup).toContainText('cut length = 5018.1 mm');
  await expect(popup).not.toContainText('the input holds');
  await expect(
    popup
      .locator('canvas')
      .or(
        popup.getByText(
          /The 3D model could not be loaded|Preparing 3D model|Model download failed/,
        ),
      ),
  ).toHaveCount(1);

  await page
    .getByTitle(/CAD faces/)
    .nth(1)
    .click();
  await expect(popup).toContainText('pierces = 128 count');
  await expect(popup).not.toContainText('the input holds');
  await expect(popup).toHaveCount(1);

  expect(errors).toEqual([]);
});
