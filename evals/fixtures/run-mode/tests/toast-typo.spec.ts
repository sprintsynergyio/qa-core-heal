import { test } from '@playwright/test';

test('opens the saved toast', async ({ page }) => {
  await page.goto('http://127.0.0.1:4188/toast.html');
  await page.getByRole('button', { name: 'Show notice' }).click();
  // The toast is not in the DOM until the click. The id is one edit off.
  await page.locator('#toast-savd').click();
});
