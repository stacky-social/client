import { expect, test } from '@playwright/test';

// The post-page tour. Automated browsers never get the automatic first-visit
// tour (navigator.webdriver), so these open it with ?tour=1 or the nav "?".
const postPath = '/AIWorkforce/posts/cw-408dJ1YRNhiM1YGC';

const readLog = (page: import('@playwright/test').Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('crossweave:postTourLog:v1') ?? '[]'));

test.describe('post tour', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('?tour=1 walks six steps, lets the reader try highlights and filters, and logs the run', async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto(`${postPath}?tour=1`, { waitUntil: 'domcontentloaded' });
    const tour = page.getByTestId('post-tour');
    const next = page.getByTestId('post-tour-next');

    const expected = [
      ['conversation', 'This conversation'],
      ['related', 'Posts from other conversations'],
      ['highlights', 'Highlights connect the same idea'],
      ['topic-filter', 'Filter by topic'],
      ['categories', 'Filter by type of contribution'],
      ['ai-modified', 'Wording adjusted by AI'],
    ] as const;

    for (let index = 0; index < expected.length; index += 1) {
      const [id, title] = expected[index];
      await expect(tour).toHaveAttribute('data-tour-step', id, { timeout: 30_000 });
      await expect(page.getByRole('dialog', { name: title })).toBeVisible();
      await expect(page.getByTestId('post-tour-card')).toHaveAttribute('data-ready', 'true', { timeout: 30_000 });
      const hint = page.getByTestId('post-tour-hint');
      if (id === 'highlights') {
        // Hands-on: point at the lit related span, the focus post lights the
        // same idea (a second lit area and a connector), click to group, × to undo.
        await expect(hint).toHaveText(/point at the lit words/);
        const span = await page.getByTestId('post-tour-hole').first().boundingBox();
        if (!span) throw new Error('no lit span');
        await page.mouse.move(span.x + 20, span.y + span.height / 2);
        await expect(page.getByTestId('post-tour-hole')).toHaveCount(2, { timeout: 10_000 });
        await expect(tour.locator('line')).toHaveCount(1);
        await expect(hint).toHaveText(/Now click/);
        await page.mouse.click(span.x + 20, span.y + span.height / 2);
        await expect(hint).toHaveText(/sit together/, { timeout: 10_000 });
        // The small × the hint asks for is ringed.
        await expect(page.getByTestId('post-tour-ring')).toHaveCount(1);
        await page.locator('[data-related-group-header] button[aria-label^="Dismiss"]').click();
        await expect(hint).toHaveText(/That's it/);
      } else if (id === 'topic-filter') {
        // Click underlined phrases until one filters the related column (a
        // phrase whose topic no other post shares does nothing), then leave
        // the filter on: Next clears it.
        await expect(hint).toHaveText(/click an underlined phrase/);
        const phrases = page.locator('[data-tour="thread"] [data-focus-compact] mark[role="button"]');
        const chip = page.getByTestId('aside-topic-filter');
        for (let i = 0; i < await phrases.count() && await chip.count() === 0; i += 1) {
          await phrases.nth(i).click();
          await page.waitForTimeout(600);
        }
        await expect(chip).toHaveCount(1);
        await expect(hint).toHaveText(/only this topic/);
        await expect(page.getByTestId('post-tour-ring')).toHaveCount(1);
        await expect(page.getByTestId('post-tour-hole')).toHaveCount(2);
      } else if (id === 'categories') {
        await expect(page.getByTestId('aside-topic-filter')).toHaveCount(0);
        // Pick a category, then leave it on: Next clears it for step 5.
        await expect(hint).toHaveText(/pick a category/);
        await page.locator('[data-tour="category-chips"] > *').first().click();
        await expect(hint).toHaveText(/ringed ×/);
        await expect(page.getByTestId('post-tour-ring')).toHaveCount(1);
        // The lit column still scrolls under the pointer.
        const column = await page.getByTestId('post-tour-hole').first().boundingBox();
        if (!column) throw new Error('no lit column');
        await page.mouse.move(column.x + column.width / 2, column.y + column.height / 2);
        const before = await page.locator('.aside-scroll').evaluate((el) => el.scrollTop);
        await page.mouse.wheel(0, 400);
        await expect.poll(() => page.locator('.aside-scroll').evaluate((el) => el.scrollTop)).toBeGreaterThan(before);
      } else if (id === 'ai-modified') {
        // Pointing at the ringed label reveals the AI's edits in the card.
        await expect(hint).toHaveText(/point at the ringed Modified/);
        const badge = await page.getByTestId('post-tour-ring').first().boundingBox();
        if (!badge) throw new Error('no ringed badge');
        await page.mouse.move(badge.x + badge.width / 2, badge.y + badge.height / 2);
        await expect(hint).toHaveText(/now marks what the AI changed/);
      } else {
        await expect(page.getByTestId('post-tour-hole')).toHaveCount(1);
      }
      await expect(next).toHaveText(index === expected.length - 1 ? 'Done' : 'Next');
      await next.click();
    }

    await expect(tour).toHaveCount(0);
    // Nothing the reader tried in steps 3 and 4 is left on.
    await expect(page.locator('[data-related-group-header]')).toHaveCount(0);
    await expect(page.locator('[data-testid^="aside-category-filter-"]')).toHaveCount(0);
    await expect(page.getByTestId('aside-topic-filter')).toHaveCount(0);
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
    // Back returns to the previous step (and is absent on the first).
    await page.getByTestId('post-tour-back').click();
    await expect(page.getByTestId('post-tour')).toHaveAttribute('data-tour-step', 'conversation');
    await expect(page.getByTestId('post-tour-back')).toHaveCount(0);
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
    expect(log[0].steps.map((v: { id: string }) => v.id)).toEqual(['conversation', 'related', 'conversation', 'related']);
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

  // The AI-edited card started as a sliver at the bottom edge on this post.
  for (const height of [700, 900, 1080, 1153]) {
    test(`the last step shows its whole card and the panel scrolls anywhere (${height}px tall)`, async ({ page }) => {
      await page.setViewportSize({ width: 1720, height });
      await page.goto('/EnergyTech/posts/cw-wK7Yb2RKnk1I7MhF?tour=1', { waitUntil: 'domcontentloaded' });
      const title = page.getByTestId('post-tour').getByRole('heading');
      await expect(title).toBeVisible({ timeout: 30_000 });
      const scroller = page.locator('.aside-scroll');
      const scrollTop = () => scroller.evaluate((el) => el.scrollTop);
      const wheelOverPanel = async (fraction: number) => {
        const panel = await scroller.boundingBox();
        if (!panel) throw new Error('no related panel');
        await page.mouse.move(panel.x + panel.width / 2, panel.y + panel.height * fraction);
        const before = await scrollTop();
        await page.mouse.wheel(0, 120);
        await expect.poll(scrollTop).toBeGreaterThan(before);
        await page.mouse.wheel(0, -120);
        await expect.poll(scrollTop).toBe(before);
      };
      for (let i = 0; i < 10 && (await title.textContent()) !== 'Wording adjusted by AI'; i++) {
        // Every step, including the ones that only explain.
        await expect(page.getByTestId('post-tour-hole').first()).toBeVisible();
        await wheelOverPanel(0.5);
        await page.getByTestId('post-tour-next').click();
      }
      await expect(title).toHaveText('Wording adjusted by AI');

      const ring = page.getByTestId('post-tour-ring').first();
      await expect(ring).toBeVisible();
      const card = page.locator('[data-testid="col-aside"] [data-related-card]').filter({ has: page.locator('.ai-edit-badge') }).first();
      const box = await card.boundingBox();
      if (!box) throw new Error('no AI-edited card');
      expect(box.y).toBeGreaterThan(0);
      expect(box.y + box.height).toBeLessThanOrEqual(height + 2);

      for (const fraction of [0.3, 0.6, 0.9]) await wheelOverPanel(fraction);

      const badge = await ring.boundingBox();
      if (!badge) throw new Error('no ringed label');
      await page.mouse.move(badge.x + badge.width / 2, badge.y + badge.height / 2);
      await expect(page.getByTestId('post-tour-hint')).toHaveText(/now marks what the AI changed/);
    });
  }

  for (const feed of ['/AIWorkforce', '/home']) {
    test(`?tour=0 on ${feed} keeps the tour off posts opened from it`, async ({ page }) => {
      // Look like a participant's browser, so the automatic tour can start.
      await page.addInitScript(() => Object.defineProperty(navigator, 'webdriver', { get: () => false }));
      const openPost = async () => {
        const feedPost = page.locator('[data-post-id]').first();
        await expect(feedPost).toBeVisible({ timeout: 30_000 });
        await page.evaluate((url) => (window as unknown as { next: { router: { push: (u: string) => void } } }).next.router.push(url), postPath);
        await page.waitForURL(/\/posts\//);
        await expect(page.getByTestId('reply-scroll-region')).toBeVisible({ timeout: 30_000 });
      };

      await page.goto(`${feed}?tour=0`, { waitUntil: 'domcontentloaded' });
      await openPost();
      await page.waitForTimeout(4_000);
      await expect(page.getByTestId('post-tour')).toHaveCount(0);

      // Control: the same path without the flag does start it.
      await page.evaluate(() => sessionStorage.clear());
      await page.goto(feed, { waitUntil: 'domcontentloaded' });
      await openPost();
      await expect(page.getByTestId('post-tour')).toBeVisible({ timeout: 15_000 });
    });
  }
});
