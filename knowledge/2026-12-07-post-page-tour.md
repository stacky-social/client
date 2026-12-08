---
knowledge_type: decision
decision_status: accepted
visibility: public
title: A five-step tour introduces the post page on first open
recorded_on: 2026-12-07
---

# A five-step tour introduces the post page on first open

## Decision

The first time a participant opens a post, a five-step tour (about 45 seconds) dims the page, lights one area per step and puts a short card beside it: the conversation, the related column, a highlight pair, the category chips, and an AI "Modified" label. The cards hold a title and at most two sentences. "Skip tour" is on every step, Escape also skips, and the last button says "Done". Reply feedback is left out because all three pilot participants understood it without help, and it only appears once you start typing.

- **Step 3 uses a real pair.** The tour hovers a real single-topic phrase in the focus post (the same hover a reader makes). It lights that phrase and the related span the reverse cross-highlight brightens, and draws a connector between them. If no linked span exists, it lights the phrase on its own rather than show a false pair.
- **Missing targets drop their step.** If a step's target is absent (an ablation hides highlights, no card was AI-edited, no category chips), that step is left out. Every condition gets a tour that matches what it shows.
- **Starting.** The tour starts automatically on the first post a participant opens. `?tour=1` starts it even when it was seen before. `?tour=0` keeps it from starting for the rest of the tab session (the app drops unknown query parameters on its next URL write, so the flag lives in sessionStorage). The "?" in the top nav, shown on post pages, replays it. Automated browsers (`navigator.webdriver`) never get the automatic start, so the e2e suite is unaffected.
- **Study data.** Each run is appended to `crossweave:postTourLog:v1` in localStorage with: session id, post, trigger (`auto`/`url`/`replay`), the steps available, time on each step, the outcome (`completed`/`skipped`/`abandoned`), the step it ended on, and how a skip happened (`button`/`escape`). `getPostTourLog()` is the export seam, like `getSessionTrails()`. The log is **not** sent to PostHog: the tour log stays in the browser (decided 2026-12-07), and remote capture remains restricted to URL transitions until the protocol expands (see `sessionAnalytics.ts`). The seen flag (`crossweave:postTourSeen:v1`) is cleared with the participant state, so each participant sees the tour once.

## Implementation

`src/components/PostTour/PostTour.tsx` (mounted by the demo post page), `src/utils/postTour.ts`, `data-tour` hooks on the thread column and the category chip row, the `nav-tour` button in `TopNav.tsx`. Validated by `e2e/post-tour.spec.ts` (3 tests) against a production build.
