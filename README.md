---
knowledge_type: "reference"
decision_status: "reference"
visibility: "public"
title: "crossweave"
---

# crossweave

**CrossWeave** is a dual-pane social feed that helps people read beyond their usual circle. It is the research client behind the paper
[*CrossWeave: Bridging Perspectives Across Online Communities with a Dual-Pane Design*](https://arxiv.org/abs/2610.10441)
(CSCW 2026 Companion, [arXiv:2610.10441](https://arxiv.org/abs/2610.10441)).

Social feeds mostly show us familiar voices, which narrows discussion and distorts our sense of what others think. CrossWeave keeps the familiar feed on the left and adds a side pane on the right. While you read a post, the pane surfaces relevant posts from *other* threads and communities, highlights exactly how they connect to what you are reading, and lets you "click across" to engage with authors outside your usual circle. When you write a reply, it shows relevant past content to help you post constructively.

> If you use CrossWeave in your research, please cite the paper: <https://arxiv.org/abs/2610.10441>

## What it looks like

### A familiar feed, with a related-posts pane

The left pane is an ordinary feed. The right pane shows posts from elsewhere that relate to the post you are reading, each tagged with the kind of contribution it makes (prediction, framing, disagreement, personal evidence, and so on). A bridge drawn between the panes ties the pane to the post it explains.

![The #AIWorkforce feed with the related-posts pane on the right](assets/readme/feed.png)

### Read a post alongside its replies and related posts

Open a post to see its replies next to the related pane. The highlighted passages in each related card are the parts that connect to your post, so you can see why a post was surfaced without reading it in full.

![A post detail view with replies and related posts](assets/readme/post-detail.png)

## Filtering and grouping

### Filter by contribution type

The chip bar at the top of the related pane counts the related posts by contribution type. Choosing a chip filters the pane to that type and narrows the replies to match (here, *Disagree*: 13 related posts and 1 reply). The filter is shown as a removable chip and a "Replies filtered" bar.

![Filtering related posts and replies by the Disagree type](assets/readme/filter-category.png)

### Filter by topic from the post itself

Phrases inside the post you are reading are linked to topics. Hovering one shows what it connects to, and clicking it filters the related pane to that topic (here, *Temporary Buildout Jobs*: 14 posts). The matching passages are bolded in each card, and clicking a phrase again moves to its next topic, then clears the filter.

![Filtering related posts by a topic phrase in the focus post](assets/readme/filter-topic.png)

### Group by "more like this"

Clicking a highlighted passage or a contribution-type icon on a related card does not hide anything. It gathers the related posts of that type around the one you clicked, under a labelled group header (here, personal evidence, 8 posts). The card you clicked stays where it is.

![Related posts grouped by contribution type](assets/readme/grouping.png)

### Group replies by type

Each reply carries its own type tags. Clicking one groups the replies of that type in a framed block (*Disagree (1)*) and filters the related pane to posts of the same type, so you can follow one kind of argument across the thread and the wider network.

![Replies grouped by type, with the related pane filtered to match](assets/readme/group-replies.png)

## AI feedback while you write

CrossWeave reads your draft as you type and responds before you post. The feedback has the same three parts everywhere: a short note on what works, one piece of advice, and **simulated replies** ("Possible Reply", clearly marked *SIMULATED*) that show how others might respond. The related pane meanwhile switches to posts relevant to your draft.

### On a new post

On Home, the composer shows feedback under the draft and the pane shows "Related to your draft".

![AI feedback and simulated replies on a new post draft](assets/readme/ai-post-feedback.png)

### On a reply to a post

The reply box under a post gives the same feedback, with the simulated replies hanging off your draft like a real thread.

![AI feedback and simulated replies on a reply draft](assets/readme/ai-reply-feedback.png)

> The feedback comes from a remote service (see [Connecting a live backend](#connecting-a-live-mastodon-compatible-backend-optional)). Without it the app still works and you can post as usual.

## Quick demo (no credentials needed)

The fastest way to see the app is the bundled demo feed — no OAuth registration,
no backend, no `.env.local`:

```bash
pnpm install
pnpm dev
```

Then open <http://localhost:3000/tag/AIWorkforce>. The feed calls a bundled simulated
backend (`/api/demo`) that serves cursor-paginated data from the local fixture
with realistic latency. Likes, bookmarks, and replies all work and persist
locally in your browser via localStorage — nothing leaves your machine.

To regenerate that fixture from a CrossWeave checkout:

```bash
CROSSWEAVE_LIVE_DEMO_DIR=/path/to/crossweave/live_demo_data pnpm demo:import
```

The importer automatically discovers every complete topic under
`prepared_data/`. Set `STRICT_SOURCE=1` to reject malformed source annotations
instead of reporting and omitting them.

## Prerequisites

- **Node.js 22.x** (see the `engines` field in `package.json`)
- **pnpm** (`npm install -g pnpm`)

## Running

```bash
pnpm dev     # Start the dev server at http://localhost:3000
pnpm build   # Production build
pnpm start   # Start the production server (after pnpm build)
pnpm lint    # Run ESLint via next lint
```

## Testing

```bash
pnpm test:e2e      # Playwright end-to-end suite (6 spec files, 18 tests)
pnpm test:e2e:ui   # Run the e2e suite in the Playwright UI
pnpm test:unit     # Unit tests (node --test tests/unit/)
```

The end-to-end suite consists of no-auth smoke and stress tests covering
release-critical flows. They use the app's local mock data
(`src/app/FakeData/listy-injection.json`) and require neither real OAuth nor a
live backend. The suite reuses a dev server already running on
`http://localhost:3002`; if none is running it starts one via
`pnpm dev --port 3002`. Set `E2E_BASE_URL` to point the suite at an
already-running server (for example a production build) instead — see
`playwright.config.ts` and `e2e/README.md`.

Unit tests are plain `node:test` suites in `tests/unit/` covering the
reply-sort, thread-filter, reply-relations, and experiment-flag helpers.

## Connecting a live Mastodon-compatible backend (optional)

Most of the app runs fully offline: the `#AIWorkforce` demo (whose legacy physical
route remains `/ChineseEVs`) plus the `/home`,
`/search`, `/user`, `/bookmarks`, and `/liked` feeds are backed by a local
store in your browser's localStorage. Only the legacy live-mode surfaces
(`/posts/[id]`, `/tag`, `/oldversion`, `/explore`, `/annotation`) call the
Mastodon-compatible backend, and signing in requires OAuth credentials:

1. **Configure environment variables.** Copy the example file and fill in your
   OAuth credentials:

   ```bash
   cp .env.example .env.local
   ```

   To obtain the OAuth credentials, register an application on your Mastodon
   instance under **Preferences → Development → New application**:

   - **Redirect URI:** `http://localhost:3000/callback`
   - **Scopes:** `read write follow`

   After creating the application, copy its client key and client secret into
   `.env.local`:

   ```
   NEXT_PUBLIC_MASTODON_OAUTH_CLIENT_ID=...
   NEXT_PUBLIC_MASTODON_OAUTH_CLIENT_SECRET=...
   ```

2. **Set the mode.** `NEXT_PUBLIC_MODE=development` makes the app use
   `http://localhost:3000` as its base URL (see `src/utils/DevMode.tsx`), which
   is what the OAuth redirect URI above expects.

3. **Sign in.** The landing page (`/`) handles Mastodon instance selection and
   starts the OAuth flow; `/callback` completes it.

## Glossary

Five terms recur throughout the UI, the docs, and the code:

- **Post** — a feed item.
- **Reply** — a threaded response under a post.
- **Related post** — an item in the right-hand panel connected to the focus
  post (the post currently being read). The panel is headed "Related
  responses" in today's UI; the canonical term is **related post**.
- **Stack** — a group of related posts (size ≥ 1).
- **Topic** — the label a relation carries, used for grouping related posts.

## Project structure

- `src/app/` — Next.js App Router routes, including the `(shell)` layout
  (sticky top nav + horizontally centered feed/aside group with a single
  ratio slider) and its `@aside` parallel route for the related-posts panel.
- `src/components/` — Reusable UI components (posts, related-posts panel,
  navigation, etc.).
- `src/services/` — Typed frontend API clients. `demoApiClient.ts` is the swap
  boundary between the bundled simulated route and a future live service.
- `src/app/api/demo/` — Simulated backend handlers with delay, cursor pagination,
  and backend-shaped AI enrichment metadata.
- `src/utils/` — Helpers (Mastodon actions, the localStorage-backed store,
  experiment flags, dev-mode base URL, and more).
- `src/app/FakeData/` — Local mock data used by the demo and the e2e tests.
- `e2e/` — Playwright smoke and stress tests.
- `tests/unit/` — `node:test` unit suites.

## Contributing

The repository lives at <https://github.com/stacky-social/client>. Please open an
issue or pull request there.

Branch naming, commit message, and pull request conventions are documented in
[`CLAUDE.md`](./CLAUDE.md) and under [`.claude/rules/`](./.claude/rules/). In
short: branch as `<author>/<type>/issue-<number>-<short-description>`, write
commits in the imperative mood and reference the issue number, and keep PRs
focused with a `Closes #<number>` reference in the body.

## Known limitations

Some hardening is still planned before this is fully production-ready: more
robust handling of the OAuth client secret, sanitizing rendered post HTML, and
broader accessibility coverage.

## Decisions and session continuity

The [decision database](knowledge/README.md) indexes repository documentation in
Obsidian Bases using Markdown properties. Open the repository root as a vault,
then open `knowledge/Decisions.base`. Historical local specs remain private;
current public decisions and validation are recorded under `knowledge/`.
