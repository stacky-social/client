---
knowledge_type: decision
decision_status: accepted
visibility: public
title: A five-step tour introduces the post page on first open
recorded_on: 2026-12-07
---

# A five-step tour introduces the post page on first open

## Decision

The first time a participant opens a post, a six-step tour (about a minute) dims the page, lights one area per step and puts a short card beside it: the conversation, the related column, a highlight pair the reader tries, filtering by a phrase's topic, the category chips, and an AI "Modified" label. The cards hold a title and at most two sentences. "Skip tour" is on every step, Escape also skips, Back (from step 2 on) returns to the previous step, and the last button says "Done". Reply feedback is left out because all three pilot participants understood it without help, and it only appears once you start typing.

- **Steps 3 and 4 are hands-on** (revised 2026-12-08 after the first deployed run: lighting a pair the reader could not touch showed no bold, no tooltip and no grouping). The lit areas take the pointer and a "Try it" line under the text follows what the reader does. Step 3 lights a real span in a related card: pointing at it lights the same idea in the focus post (a second lit area and a connector), clicking it groups the posts on that point, × on the group undoes it. It starts from the related side because every related span is half of a pair, while a focus phrase may have no partner among the loaded cards (on `/EnergyTech/posts/cw-6VUOopTkxo6CR58U` the only single-topic phrase dims every related span, which is why the first version lit it alone). Step 4 lights the whole related column: pick a category, watch the list change, press × to clear. Leaving either step undoes a group or filter the reader left on, so later steps see the unfiltered page. Next and Skip stay available, so trying is never required.
- **Step 4 filters by topic** (added 2026-12-08: a participant noticed the focus post's "Filter by topic" list was not covered once step 3 moved to the related side). The whole focus post is lit and its clickable phrases get a dashed teal underline, because phrase emphasis is off at rest. Clicking a phrase (or picking from the list a multi-topic phrase opens on hover) filters the related column, which lights up with the chip's × ringed. A phrase whose topic no other post shares does nothing on click, so the hint asks for another. The tour is now six steps.
- **Small controls are ringed; lit areas scroll** (2026-12-08). The × a hint asks for (the group's, the category chip's) gets a pulsing teal ring (steady under `prefers-reduced-motion`). Over a hands-on step's lit area the wheel and touch scroll the page as usual, so the related column can be browsed while it is lit; elsewhere nothing moves under the tour. Step 5 is hands-on too: pointing at the ringed Modified label switches its card to the track-changes view.
- **Step 3 picks a span that can group** (2026-12-08). A related span whose topic no other related post carries ("0 more", now exposed as `data-topic-more` on the span) does nothing on click, so the step lights one with `data-topic-more > 0`. While it is hovered, the focus post's whole reading window (`focus-reveal`) is lit rather than the bold phrase alone, which cut through the surrounding lines. Step 5's chip row pulses until a category is picked, then its × does.
- **Card size.** Title 18px, text 16px, card 380px wide.
- **Missing targets drop their step.** If a step's target is absent (an ablation hides highlights, no card was AI-edited, no category chips), that step is left out. Every condition gets a tour that matches what it shows.
- **Starting.** The tour starts automatically on the first post a participant opens. `?tour=1` starts it even when it was seen before. `?tour=0` keeps it from starting for the rest of the tab session (the app drops unknown query parameters on its next URL write, so the flag lives in sessionStorage). The "?" in the top nav, shown on post pages, replays it. Automated browsers (`navigator.webdriver`) never get the automatic start, so the e2e suite is unaffected.
- **Study data.** Each run is appended to `crossweave:postTourLog:v1` in localStorage with: session id, post, trigger (`auto`/`url`/`replay`), the steps available, time on each step visit (Back makes a step repeat), the outcome (`completed`/`skipped`/`abandoned`), the step it ended on, and how a skip happened (`button`/`escape`). `getPostTourLog()` is the export seam, like `getSessionTrails()`. The log is **not** sent to PostHog: the tour log stays in the browser (decided 2026-12-07), and remote capture remains restricted to URL transitions until the protocol expands (see `sessionAnalytics.ts`). The seen flag (`crossweave:postTourSeen:v1`) is cleared with the participant state, so each participant sees the tour once.

## Implementation

`src/components/PostTour/PostTour.tsx` (mounted by the demo post page), `src/utils/postTour.ts`, `data-tour` hooks on the thread column and the category chip row, the `nav-tour` button in `TopNav.tsx`. Validated by `e2e/post-tour.spec.ts` (3 tests) against a production build.
