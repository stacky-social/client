---
knowledge_type: decision
decision_status: accepted
visibility: public
title: "Read more" only when the clamp hides text
recorded_on: 2026-11-19
---

# "Read more" only when the clamp hides text

## Decision

- A post shows the trailing "…" and "Read more" only when its clamp hides text: some text glyph lies outside the clamped box. A post whose text fits shows neither.
- `Post.tsx` still checks `scrollHeight - clientHeight > 1` first, because it is cheap and nothing can be hidden without it. When that check finds overflow, it confirms against the glyph bounds (`textGlyphBounds`). This applies in every state. Before, only the open reading window used glyphs.
- The topic phrases keep their `padding-block: 0.24em` (`[data-continuous-inline-highlight]`). It closes the dead pointer strip between wrapped lines, so removing it would bring back hover flicker.

## Root cause

The researchers reported short posts that showed "…" and a "Read more" that expanded to nothing. One example was the NYT "Trump Issues Tariffs on Key Ingredient for Electronics and Solar Panels" post. Each affected post had a highlighted topic phrase on its last line. That phrase's padding (3.84px at 16px) reaches about 2px below the line box. Inline padding does not change layout, but it does count toward `scrollHeight`, so a post that fit measured 2px over and was treated as truncated. On /home at 1440px, 28 of the 53 posts that showed "Read more" fit. With the padding removed by hand, none overflowed.

The October fix for related-span hovers (c198672, #224) already measured glyphs, but only while the focus post's reading window is open. The resting clamp still trusted `scrollHeight`.

## Validation

- `e2e/read-more-only-when-truncated.spec.ts` checks /home at 1440, 900, and 420px. Every post with "…" or "Read more" hides text, and every post that hides text has "Read more". The feed must include posts with padding-only overflow, so the test cannot pass vacuously. It also checks that the NYT post shows in full and that "Read more" makes the text taller. It fails on the parent commit.
- `e2e/ellipsis-whole-characters.spec.ts` and `e2e/focus-reveal-window.spec.ts` still pass against a production build.

Related: [Truncation ellipses hide whole characters](2026-10-12-ellipsis-whole-characters.md).
