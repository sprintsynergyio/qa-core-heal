import { test } from '@playwright/test';

test('opens two saved toasts', async ({ page }) => {
  await page.goto('http://127.0.0.1:4188/toast-ambiguous.html');
  await page.locator('#show-toast').click();
  // Both ids are one edit from #toast-save. Replay must refuse, not pick one.
  await page.locator('#toast-save').click();
});
