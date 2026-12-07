import { test } from '@playwright/test';

test('evaluate opens the toast', async ({ page }) => {
  await page.goto('http://127.0.0.1:4188/toast-evaluate.html');
  await page.evaluate(() => {
    document.getElementById('host')!.innerHTML = '<div id="toast-saved" role="status">Order saved</div>';
  });
  await page.locator('#toast-savd').click();
});
