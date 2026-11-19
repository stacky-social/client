import { expect, test, type Page } from '@playwright/test';

// A post shows "…" and "Read more" only when its clamp hides text. Topic
// phrases carry padding-block (a hover hit area) that reaches ~2px below the
// text box when a phrase sits on the post's last line. scrollHeight counted
// that padding as overflow, so short posts that fit (e.g. the NYT polysilicon
// headline) showed "…" and a "Read more" that expanded to nothing.

const NYT_POLYSILICON_ID = 'cw-EDRT9w2Eyda0DG8R';

type ClampReport = {
  id: string;
  readMore: boolean;
  ellipsis: boolean;
  /** Text glyphs extend past the clamped box: something is hidden. */
  hidesText: boolean;
  /** scrollHeight exceeds clientHeight: the old (false-positive) signal. */
  scrollOverflow: boolean;
};

async function clampReports(page: Page): Promise<ClampReport[]> {
  return page.evaluate(() => {
    const range = document.createRange();
    return Array.from(document.querySelectorAll<HTMLElement>('[data-testid="post"]')).flatMap((post) => {
      const box = post.querySelector<HTMLElement>('.post-text-clamp-shell .postClampedText');
      if (!box) return [];
      const rect = box.getBoundingClientRect();
      let top = Infinity;
      let bottom = -Infinity;
      const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        range.selectNodeContents(node);
        for (const glyph of Array.from(range.getClientRects())) {
          if (glyph.width <= 0) continue;
          top = Math.min(top, glyph.top);
          bottom = Math.max(bottom, glyph.bottom);
        }
      }
      return [{
        id: post.dataset.postId ?? '',
        readMore: Array.from(post.querySelectorAll('button')).some((b) => b.textContent === 'Read more'),
        ellipsis: Boolean(post.querySelector('[data-testid="post-clamp-ellipsis"]')),
        hidesText: Number.isFinite(top) && (top < rect.top - 0.5 || bottom > rect.bottom + 0.5),
        scrollOverflow: box.scrollHeight - box.clientHeight > 1,
      }];
    });
  });
}

/** Collect reports while scrolling the feed, so virtualized posts mount. */
async function collectFeed(page: Page, screens: number): Promise<Map<string, ClampReport>> {
  const seen = new Map<string, ClampReport>();
  for (let i = 0; i < screens; i += 1) {
    // The overflow measurement runs a frame after layout settles.
    await page.waitForTimeout(250);
    for (const report of await clampReports(page)) seen.set(report.id, report);
    const before = await page.evaluate(() => window.scrollY);
    const after = await page.evaluate(() => { window.scrollBy(0, 700); return window.scrollY; });
    if (after === before) break;
  }
  return seen;
}

test.describe('"Read more" only when the post is truncated', () => {
  for (const width of [1440, 900, 420]) {
    test(`Home feed at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.goto('/home');
      await expect(page.locator('[data-testid="post"]').first()).toBeVisible({ timeout: 30_000 });
      const reports = Array.from((await collectFeed(page, 25)).values());

      const falseTruncation = reports.filter((r) => (r.readMore || r.ellipsis) && !r.hidesText);
      expect(falseTruncation.map((r) => r.id), 'posts that fit but show "…"/"Read more"').toEqual([]);
      const missing = reports.filter((r) => r.hidesText && !r.readMore);
      expect(missing.map((r) => r.id), 'truncated posts without "Read more"').toEqual([]);

      // Guards: the feed holds both truncated posts and posts whose phrase
      // padding overflows the box without hiding text (the regression case).
      expect(reports.filter((r) => r.readMore).length, 'no truncated post — test proved nothing')
        .toBeGreaterThan(0);
      expect(reports.filter((r) => r.scrollOverflow && !r.hidesText).length,
        'no post with padding-only overflow — test proved nothing').toBeGreaterThan(0);
    });
  }

  test('the NYT polysilicon headline shows in full, without "…" or "Read more"', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/home');
    await expect(page.locator('[data-testid="post"]').first()).toBeVisible({ timeout: 30_000 });
    const report = (await collectFeed(page, 40)).get(NYT_POLYSILICON_ID);
    expect(report, 'NYT polysilicon post not found on /home').toBeTruthy();
    expect(report!.hidesText).toBe(false);
    expect(report!.ellipsis).toBe(false);
    expect(report!.readMore).toBe(false);
  });

  test('"Read more" reveals more text', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/home');
    const truncated = page.locator('[data-testid="post"]').filter({
      has: page.getByRole('button', { name: 'Read more', exact: true }),
    }).first();
    await expect(truncated).toBeVisible({ timeout: 30_000 });
    // Pin the post by id: once expanded it no longer matches the filter above.
    const id = await truncated.getAttribute('data-post-id');
    const post = page.locator(`[data-testid="post"][data-post-id="${id}"]`);
    const text = post.locator('.post-text-clamp-shell').first();
    const collapsed = await text.evaluate((el) => el.getBoundingClientRect().height);
    await post.getByRole('button', { name: 'Read more', exact: true }).click();
    await expect(post.getByRole('button', { name: 'Read less', exact: true })).toBeVisible();
    const expanded = await text.evaluate((el) => el.getBoundingClientRect().height);
    expect(expanded).toBeGreaterThan(collapsed + 10);
  });
});
