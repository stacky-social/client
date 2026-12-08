---
knowledge_type: decision
decision_status: accepted
visibility: public
title: Topic post pages are prerendered at build time
recorded_on: 2026-12-08
---

# Topic post pages are prerendered at build time

## Decision

`/AIWorkforce`, `/ChineseEVs`, `/EnergyTech` and `/Tariffs` `posts/[id]` (and their `@aside` slots) export `generateStaticParams` from `demoPostIdsForTopic()` in `src/data/demoCorpora.ts`, so every corpus post is built as a static page. Ids outside the corpus (posts a participant writes) still render on demand.

## Why

On the Vercel preview, opening a post from the feed could take about 6 s. The routes rendered on demand, and the shell's store chain imports `demoCorpora.ts`, so each cold serverless function loaded a 40.7 MB chunk of fixture data before answering. Measured 2026-12-08: first request 6.5 s to first byte, warm requests about 0.15 s. Prerendered, the pages come from the CDN (locally `x-nextjs-cache: HIT`, about 9 ms to first byte; a feed click renders the post in about 165 ms).

## Implementation

The shared views moved to `ChineseEVs/posts/[id]/MockPostView.tsx` and `@aside/ChineseEVs/posts/[id]/MockPostAside.tsx` (client components). Each `page.tsx` is a small server component that lists its topic's ids and wraps the view in `Suspense`, because the view reads the URL (`useSearchParams`) and so renders in the browser. The build prerenders about 520 pages and took about a minute locally.

## Back and Forward on prerendered pages

Prerendering changed how Back and Forward reach `useUrlSync`. Next now restores the entry from its client cache and re-renders synchronously inside its own `popstate` listener. That listener often runs before ours, because it is registered when the router mounts. The URL-sync write effect then saw the restored clean URL while the filter was still in the store, and it wrote `?fc` straight back. That broke seven Back specs (`panel-back-undo`, `related-type-grouping:121`, `reply-type-tag-grouping:61`). Three changes in `src/utils/useUrlSync.ts` fix it:

- One `popstate` listener is registered when the module loads, so on a direct load it runs before Next's.
- The write effect remembers the search string it last read or wrote. If the URL changed without it, it skips that write instead of overwriting the URL.
- `popstate` bumps a tick that re-runs the hydration effects. While restoring, they wait until `useSearchParams` matches `location.search`, so a render that still holds the previous entry's params can't re-apply the filter.

Checked on a production build: Back and Forward restore correctly both on a direct load and after arriving from the feed. The full e2e suite shows no failures beyond the baseline (74ead47).
