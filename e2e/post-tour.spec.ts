import { expect, test } from '@playwright/test';

// The post-page tour. Automated browsers never get the automatic first-visit
// tour (navigator.webdriver), so these open it with ?tour=1 or the nav "?".
const postPath = '/AIWorkforce/posts/cw-408dJ1YRNhiM1YGC';

const readLog = (page: import('@playwright/test').Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('crossweave:postTourLog:v1') ?? '[]'));

test.describe('post tour', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('?tour=1 walks five steps, lights a real highlight pair, and logs the run', async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto(`${postPath}?tour=1`, { waitUntil: 'domcontentloaded' });
    const tour = page.getByTestId('post-tour');
    const next = page.getByTestId('post-tour-next');

    const expected = [
      ['conversation', 'This conversation'],
      ['related', 'Posts from other conversations'],
      ['highlights', 'Highlights connect the same idea'],
      ['categories', 'Filter by type of contribution'],
      ['ai-modified', 'Wording adjusted by AI'],
    ] as const;

    for (let index = 0; index < expected.length; index += 1) {
      const [id, title] = expected[index];
      await expect(tour).toHaveAttribute('data-tour-step', id, { timeout: 30_000 });
      await expect(page.getByRole('dialog', { name: title })).toBeVisible();
      await expect(page.getByTestId('post-tour-card')).toHaveAttribute('data-ready', 'true', { timeout: 30_000 });
      if (id === 'highlights') {
        // A focus phrase and the related span it lights, joined by a connector.
        await expect(page.getByTestId('post-tour-hole')).toHaveCount(2);
        await expect(tour.locator('line')).toHaveCount(1);
      } else {
        await expect(page.getByTestId('post-tour-hole')).toHaveCount(1);
      }
      await expect(next).toHaveText(index === expected.length - 1 ? 'Done' : 'Next');
      await next.click();
    }

    await expect(tour).toHaveCount(0);
    // Leaving step 3 drops its hover: no related span stays dimmed.
    const dimmed = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-testid="col-aside"] [data-related-card] mark[data-range-id]'))
        .filter((m) => /rgba\([^)]*,\s*0\.18\)/.test(getComputedStyle(m).backgroundColor)).length);
    expect(dimmed).toBe(0);

    const log = await readLog(page);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ outcome: 'completed', trigger: 'url', endedAtStep: null });
    expect(log[0].steps.map((s: { id: string }) => s.id)).toEqual(expected.map(([id]) => id));
  });

  test('Skip tour and Escape end the tour and are logged as skips', async ({ page }) => {
    await page.goto(`${postPath}?tour=1`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('post-tour')).toHaveAttribute('data-tour-step', 'conversation', { timeout: 30_000 });
    await page.getByTestId('post-tour-next').click();
    await expect(page.getByTestId('post-tour')).toHaveAttribute('data-tour-step', 'related');
    await page.getByRole('button', { name: 'Skip tour' }).click();
    await expect(page.getByTestId('post-tour')).toHaveCount(0);

    // The "?" in the top nav replays it.
    await page.getByTestId('nav-tour').click();
    await expect(page.getByTestId('post-tour')).toHaveAttribute('data-tour-step', 'conversation', { timeout: 30_000 });
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('post-tour')).toHaveCount(0);

    const log = await readLog(page);
    expect(log.map((r: { outcome: string; endedAtStep: string; skipMethod: string; trigger: string }) =>
      [r.outcome, r.endedAtStep, r.skipMethod, r.trigger])).toEqual([
      ['skipped', 'related', 'button', 'url'],
      ['skipped', 'conversation', 'escape', 'replay'],
    ]);
  });

  test('the automatic tour never starts under automation or with ?tour=0', async ({ page }) => {
    await page.goto(`${postPath}?tour=0`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('reply-scroll-region')).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(2_000);
    await expect(page.getByTestId('post-tour')).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('crossweave:postTourSeen:v1'))).toBeNull();
  });
});
