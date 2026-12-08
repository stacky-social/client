"use client";

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useCallback } from "react";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import { Anchor, Divider, Loader, Paper, Tabs, Text } from "@mantine/core";
import Link from "next/link";
import { notifications } from "@mantine/notifications";
import Post from "../../../../../components/Posts/Post";
import ReplySection from "../../../../../components/ReplySection";
import BackButton from "../../../../../components/BackButton";
import PostTour from "../../../../../components/PostTour/PostTour";
import ReplyLoadSentinel from "../../../../../components/ReplyLoadSentinel";
import ThreadedReplyList from "../../../../../components/ThreadedReplyList";
import { useRelatedStacks } from "../../../related-stacks-context";
import { useCompactFocus } from "../../../../../utils/useCompactFocus";
import { useUrlSync } from "../../../../../utils/useUrlSync";
import {
  getMockPost,
  getMockAncestors,
  getMockReplies,
  getMockRelatedStacks,
  getMockRecommended,
  getMockFocusRelations,
  getMockReplyRelations,
  getMockReplyCount,
  getMockPlainText,
  mockHasPost,
  type MockPostType,
} from "../../../../../utils/mockPostResolver";
import { resolveReplyCount } from "../../../../../utils/replyCount.mjs";
import type { Relation } from "../../../../../types/PostType";
import { getCurrentUser } from "../../../../../utils/getCurrentUser";
import { useLocalStore, useHydrated, getComments, type Post as StorePost } from "../../../../../utils/localStore";
import { useExperimentFlags } from "../../../../../utils/experimentFlags";
import { sortReplies } from "../../../../../utils/replySort.mjs";
import { allowedTabsFor, coerceTab, defaultTabFor } from "../../../../../utils/replyTabs.mjs";
import { filterReplies, clusterTopLevel, applyBaseOrder } from "../../../../../utils/threadFilter.mjs";
import { getMockReplyRank } from "../../../../../utils/mockPostResolver";
import { DEMO_CORPORA, getDemoCorpusByPath } from "../../../../../data/demoCorpora";
import ReplyFilterBar from "../../../../../components/ReplyFilterBar";
import { TOP_NAV_HEIGHT } from "../../../../../components/NavBar/TopNav";
import { CATEGORY_LABELS, getCategoryColors } from "../../../../../utils/categoryStyles";
import {
  useHighlightStore,
  setFilterCategories,
  clearResponseFilter,
  activateReplyTopic,
  clearTopicInteraction,
  setReplyTopicCounts,
  registerReplyTopicResolver,
  topicKeyOf,
  replyGrouping,
  replyTopicFilter,
  beginPanelInteraction,
  beginUndoablePanelInteractionIfDetail,
  setReplyBaseOrder,
  currentPanelScope,
  navigateFromPanelScope,
} from "../../../../../utils/highlightStore";
import { categoryKeyOf, relatedCountForCategory } from "../../../../../utils/typeGroupAnchor.mjs";
import {
  restoreFeedScrollSnapshot,
  saveFeedScrollSnapshot,
} from "../../../../../utils/feedScrollRestoration";

// Thread connector line style — mirrors /posts/[id]
const THREAD_LINE_COLOR = "#ccd1dc";
// Avatar center x = Paper.border (2) + paddingLeft (16) + half-avatar (19) = 37.
// Subtract 1 (half line width) so the 2px line is centered on the avatar.
const THREAD_LINE_LEFT = 36;

// WS3/T2 — X-style click-to-focus arrival animation. A reply/ancestor click
// stashes this intent (keyed by the DESTINATION post id) right before navigating;
// the destination consumes it on mount to pin the clicked post under the nav and
// play a brief settle/fade. Keyed so a stale intent never animates an unrelated
// load (deep link / browser Back never carry it).
const ANIMATE_INTENT_KEY = "stacky:focusAnimateIntent";

function hasArrivalIntent(id: string): boolean {
  try {
    const raw = sessionStorage.getItem(ANIMATE_INTENT_KEY);
    return !!raw && JSON.parse(raw)?.postId === id;
  } catch {
    return false;
  }
}
// Where the pinned focus post lands: just under the fixed top nav (matches
// the pinned focus post's TOP_NAV_HEIGHT + 8 offset).
const FOCUS_PIN_OFFSET = TOP_NAV_HEIGHT + 8;
// The arrival fade: rise from 6px below its resting spot, fading in.
const FOCUS_ENTER_TRANSLATE = 6;
const FOCUS_ENTER_OPACITY = 0.4;
const FOCUS_ENTER_TRANSITION =
  "transform 240ms ease-out, opacity 240ms ease-out";

function stripHtmlToPlain(html: string): string {
  if (typeof document !== "undefined") {
    const el = document.createElement("div");
    el.innerHTML = html;
    return el.textContent ?? el.innerText ?? "";
  }
  return html.replace(/<[^>]*>/g, "");
}

/** Resolve a store-backed post's parent chain (oldest → direct parent). */
function getStoreAncestors(id: string, posts: Record<string, StorePost>): MockPostType[] {
  const chain: StorePost[] = [];
  const seen = new Set<string>([id]);
  let cursor = posts[id]?.in_reply_to_id ?? null;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const parent = posts[cursor];
    if (!parent) break;
    chain.unshift(parent);
    cursor = parent.in_reply_to_id ?? null;
  }
  return chain as unknown as MockPostType[];
}

/** Resolve every locally stored descendant so reply-to-reply threads survive. */
function getStoreReplies(id: string, posts: Record<string, StorePost>): MockPostType[] {
  const children = new Map<string, StorePost[]>();
  for (const candidate of Object.values(posts)) {
    const parentId = candidate.in_reply_to_id;
    if (!parentId) continue;
    const bucket = children.get(parentId) ?? [];
    bucket.push(candidate);
    children.set(parentId, bucket);
  }
  const out: StorePost[] = [];
  const queue = [...(children.get(id) ?? [])];
  const seen = new Set<string>();
  while (queue.length > 0) {
    const child = queue.shift()!;
    if (seen.has(child.id)) continue;
    seen.add(child.id);
    out.push(child);
    queue.push(...(children.get(child.id) ?? []));
  }
  return out as unknown as MockPostType[];
}

/** The key a reply-origin interaction's anchor currently resolves to: the
 *  span's topic, or for a type group (groupBy 'category') its category. */
function replyKeyAtAnchor(
  relationsById: Map<string, Relation[]>,
  anchor: { postId: string; rangeIndex: number },
  groupBy?: "category",
): string | null {
  const rel = (relationsById.get(anchor.postId) ?? [])[anchor.rangeIndex];
  if (!rel) return null;
  return groupBy === "category" ? categoryKeyOf(rel.category) || null : rel.topic ?? null;
}

export default function MockPostView() {
  const params = useParams<{ id: string }>();
  const pathname = usePathname();
  const router = useRouter();
  const searchParamsObj = useSearchParams();
  const { id } = params;
  const { routeBase } = getDemoCorpusByPath(pathname) ?? DEMO_CORPORA["chinese-evs"];
  const { setFromPost, relatedStacks: ctxRelatedStacks } = useRelatedStacks();
  const flags = useExperimentFlags();
  const { filterCategories, responseFilter, topicInteraction, replyBaseOrderIds } = useHighlightStore();

  // Corpus data is already in the client bundle. Seed it synchronously instead
  // of first rendering a loader and waiting for a passive effect to copy the
  // same local maps into state. The load effect below still refreshes counts and
  // handles participant-created posts after localStorage hydration.
  const [post, setPost] = useState<MockPostType | null>(() => {
    const initialPost = getMockPost(id);
    return initialPost
      ? {
          ...initialPost,
          replies_count: resolveReplyCount(getMockReplyCount(id), 0),
        }
      : null;
  });
  const [ancestors, setAncestors] = useState<MockPostType[]>(() => getMockAncestors(id));
  const [replies, setReplies] = useState<MockPostType[]>(() => getMockReplies(id));
  const [recommendedPosts, setRecommendedPosts] = useState<MockPostType[]>(() => getMockRecommended(id));
  const [focusRelations, setFocusRelations] = useState<Relation[]>(() => getMockFocusRelations(id));
  // Default tab: "top" under the reply-sort-tabs flag (its default), "time" legacy.
  const [activeTab, setActiveTab] = useState<string>("top");
  const [visibleTopLevelReplies, setVisibleTopLevelReplies] = useState(5);
  useLayoutEffect(() => {
    const saved = Number(sessionStorage.getItem(`reply-visible:${id}`));
    setVisibleTopLevelReplies(Number.isFinite(saved) && saved >= 5 ? saved : 5);
  }, [id]);
  const [activePostId, setActivePostId] = useState<string | null>(() => mockHasPost(id) ? id : null);
  const [currentUser, setCurrentUser] = useState<any | null>(null);
  // Defer the (potentially large) reply thread one task so the focus post +
  // ancestors paint immediately and the heavy thread render doesn't block the
  // main thread as one giant synchronous task (fixes slow nav + the freeze).
  const [showThread, setShowThread] = useState(false);
  const [postedReplyId, setPostedReplyId] = useState<string | null>(null);
  const restoredRouteRef = useRef<string | null>(null);

  const replyScrollRef = useRef<HTMLDivElement>(null);
  const focusAnchorRef = useRef<HTMLDivElement>(null);
  // Focus geometry for arrival positioning and the bounded reply viewport.
  const focusWrapRef = useRef<HTMLDivElement | null>(null);
  // The hook measures the stuck focus post (and the gap below it) so the reply
  // budget stays exact, in the same layout pass as a compact change (#259).
  const {
    compact: focusCompact, setCompact: setFocusCompact, onReplyScroll, pinFocus,
    repliesScrollable, holdReplies,
  } = useCompactFocus(focusAnchorRef, replyScrollRef, FOCUS_PIN_OFFSET, focusWrapRef);

  const plainPostText = post ? stripHtmlToPlain(post.content) : null;

  // User-authored replies from the local store (reactive: a just-posted comment
  // re-renders this component immediately). Already in the right Post shape with
  // in_reply_to_id === id, so they slot in as top-level replies of the focus post.
  // Store comments live in localStorage; gate on mount so the thread matches the
  // server render, then merge them in.
  const hydrated = useHydrated();
  // Read the whole immutable snapshot by identity. This makes user-created
  // posts/replies resolvable after hydration and updates the thread immediately
  // when a new local reply is persisted.
  const localState = useLocalStore((snapshot) => snapshot);
  const storePost = hydrated ? localState.posts[id] : undefined;
  const userCommentsLive = useLocalStore(() => getComments(id));
  const userComments = hydrated ? userCommentsLive : [];

  useEffect(() => {
    if (!post || typeof window === "undefined") return;
    const route = `${window.location.pathname}${window.location.search}`;
    if (restoredRouteRef.current === route) return;
    restoredRouteRef.current = route;
    return restoreFeedScrollSnapshot(route);
  }, [id, post]);

  useLayoutEffect(() => {
    if (replyScrollRef.current && showThread) {
      // A click into this post (reply/ancestor, carrying the arrival intent)
      // opens it fresh: full focus post, replies from the top. Only a return
      // (Back, reload) restores where the reader left the replies.
      if (animatedForIdRef.current === id || hasArrivalIntent(id)) {
        sessionStorage.removeItem(`reply-scroll:${id}`);
        replyScrollRef.current.scrollTop = 0;
        setFocusCompact(false);
        return;
      }
      const restored = Number(sessionStorage.getItem(`reply-scroll:${id}`) ?? 0);
      replyScrollRef.current.scrollTop = restored;
      setFocusCompact(restored > 40);
      // A restored reply position means the reader was in the replies: pin the
      // page as reading them would have, once the compact layout commits, or
      // the reply region (sized for the stuck focus) ends below the viewport.
      if (restored > 0) {
        let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(pinFocus); });
        return () => cancelAnimationFrame(frame);
      }
    }
  }, [id, showThread, pinFocus]);

  // Merge seeded mock replies with the user's store comments so both appear in
  // the thread. De-dupe by id defensively (a store comment should never collide
  // with a seeded reply, but this guards against accidental overlap).
  const mergedReplies = useMemo(() => {
    if (userComments.length === 0) return replies;
    const seen = new Set(replies.map((r) => r.id));
    const extra = userComments.filter((c) => !seen.has(c.id));
    return [...replies, ...(extra as unknown as MockPostType[])];
  }, [replies, userComments]);

  const filteredReplies = useMemo(
    () => mergedReplies.filter((r) => r.in_reply_to_id === id),
    [mergedReplies, id]
  );
  const totalTopLevelReplies = filteredReplies.length;

  // Reply contributions: relations + deduped category badges per reply id.
  // Memoized maps keep prop references stable so React.memo on Post holds.
  const replyRelationsById = useMemo(() => {
    const m = new Map<string, Relation[]>();
    for (const r of mergedReplies) {
      const rels = getMockReplyRelations(r.id, id);
      if (rels.length > 0) m.set(r.id, rels);
    }
    return m;
  }, [mergedReplies, id]);

  const replyBadgesById = useMemo(() => {
    const m = new Map<string, string[]>();
    replyRelationsById.forEach((rels, rid) => {
      const cats: string[] = [];
      for (const r of rels) if (!cats.includes(r.category)) cats.push(r.category);
      m.set(rid, cats);
    });
    return m;
  }, [replyRelationsById]);

  // Branch-union relations: a top-level reply's own relations plus every
  // descendant's. Filters match against the whole branch, so a matching nested
  // reply keeps its branch visible (root as context) instead of being silently
  // hidden when only the root is inspected.
  const branchRelationsById = useMemo(() => {
    const childIds = new Map<string, string[]>();
    for (const r of mergedReplies) {
      const pid = r.in_reply_to_id;
      if (!pid) continue;
      const arr = childIds.get(pid) ?? [];
      arr.push(r.id);
      childIds.set(pid, arr);
    }
    const m = new Map<string, Relation[]>();
    for (const r of mergedReplies) {
      if (r.in_reply_to_id !== id) continue;
      const union: Relation[] = [];
      const stack = [r.id];
      const seen = new Set<string>();
      while (stack.length) {
        const rid = stack.pop()!;
        if (seen.has(rid)) continue;
        seen.add(rid);
        union.push(...(replyRelationsById.get(rid) ?? []));
        for (const cid of childIds.get(rid) ?? []) stack.push(cid);
      }
      if (union.length > 0) m.set(r.id, union);
    }
    return m;
  }, [mergedReplies, id, replyRelationsById]);

  // Focus-post mark coverage: related-post relations PLUS reply relations.
  // A reply can connect to a passage no related post covers (bs-011's was the
  // canary) — without merging, hovering that reply had no mark to light up in
  // the focus post or the pinned post. Gated with reply contributions: when
  // replies render plain, their regions don't mark the focus post either.
  const focusRelationsAll = useMemo(() => {
    if (!flags.replyContributions) return focusRelations;
    const merged = [...focusRelations];
    replyRelationsById.forEach((rels) => merged.push(...rels));
    return merged;
  }, [flags.replyContributions, focusRelations, replyRelationsById]);

  // Top-level order for the current sort mode (also the pagination order).
  // Only computed under the reply-sort-tabs flag; legacy tabs keep the
  // component-internal newest-first order.
  const sortOpts = useMemo(
    () => ({
      rankOf: (r: MockPostType) => getMockReplyRank(r.id),
      relationsOf: (r: MockPostType) => replyRelationsById.get(r.id) ?? [],
    }),
    [replyRelationsById]
  );
  // Publish a resolver so the aside's `setPanelFocus` restore-validation can
  // resolve a restored REPLY-origin interaction against THIS thread's reply
  // relations — the aside owns the single setPanelFocus call but only knows
  // related-card anchors. Registered during render (not in an effect) so it is
  // current before the aside's setPanelFocus layout-effect runs on a focus
  // switch; cross-slot effect order between the @aside slot and this page is
  // otherwise unguaranteed, and a stale resolver would wrongly drop the
  // interaction. Cleared on unmount below.
  registerReplyTopicResolver((anchor, groupBy) =>
    replyKeyAtAnchor(replyRelationsById, anchor, groupBy)
  );
  useEffect(() => () => registerReplyTopicResolver(null), []);

  // The reply pane owns the data needed to validate a reply-origin deep link.
  // Wait until the requested focus post (and its reply map) has loaded, then
  // heal a syntactically valid tuple whose claimed anchor/topic no longer
  // exists. Aside-origin tuples are validated by RelatedStacks after its data
  // arrives, so each pane validates only the anchor domain it understands.
  useEffect(() => {
    if (post?.id !== id || !topicInteraction || topicInteraction.origin !== "replies") return;
    const currentTopic = replyKeyAtAnchor(replyRelationsById, topicInteraction.anchor, topicInteraction.groupBy);
    if (currentTopic !== topicInteraction.topicKey) clearTopicInteraction();
  }, [id, post?.id, replyRelationsById, topicInteraction]);

  // ── Cross-pane grouping / filtering (T7) ─────────────────────────────────
  // The reply pane's role is DERIVED from the single shared `topicInteraction`:
  // a reply-origin interaction CLUSTERS this pane (replyGrouping → the cluster
  // rail below), an aside-origin interaction FILTERS it (replyTopicFilter → the
  // "Filtered by" chip). One primitive, one origin — never both at once. This
  // replaces the legacy local `replyAnchor` rerank (converted in
  // handleReplySpanClick) and the symmetric related→replies mirror (deleted in
  // T4). Category/passage FILTERS still apply to both panes via ReplyFilterBar.
  //
  // The filter half is gated by `crossPaneFiltering` (mirrors the aside's
  // filter branch in T4); reply-origin clustering stays gated by the reply
  // flags only, so it degrades to in-pane clustering when cross-pane is off.
  const crossFilterActive = flags.crossPaneFiltering && flags.replySortTabs;
  const focusTopicFilterActive = topicInteraction?.origin === "focus";
  const replyFilteringActive = crossFilterActive || focusTopicFilterActive;

  const replyGroupingInteraction = useMemo(
    () => replyGrouping(topicInteraction),
    [topicInteraction]
  );
  // A reply type tag groups by contribution type: the key is then a category.
  const replyGroupByCategory = replyGroupingInteraction?.groupBy === "category";
  const replyGroupTopic = useMemo(() => {
    if (!replyGroupingInteraction) return null;
    return replyKeyAtAnchor(replyRelationsById, replyGroupingInteraction.anchor, replyGroupingInteraction.groupBy);
  }, [replyGroupingInteraction, replyRelationsById]);

  // Aside-origin topic that would filter this reply list. Gated on the cross-pane
  // flag so it never acts when cross-pane filtering is off. An aside TYPE group
  // (a related card's contribution-type icon) filters by relation category
  // instead: its key is a category, never to be compared with reply topics.
  const replyFilterInteraction = useMemo(
    () => (replyFilteringActive ? replyTopicFilter(topicInteraction) : null),
    [replyFilteringActive, topicInteraction]
  );
  const replyFilterKey = replyFilterInteraction?.topicKey ?? null;
  const replyFilterByCategory = replyFilterInteraction?.groupBy === "category";

  // Precompute matches before applying the topic filter: if NO displayed branch
  // carries the topic, leave the list unfiltered and show no chip — an empty
  // reply list reads as "no replies" when the truth is "no replies on that
  // topic". Mirrors the aside's fail-safe (RelatedStacks displayStacks branch).
  const replyFilterMatch = useMemo(() => {
    if (!replyFilterKey) return null;
    const matchesRelation = (rel: Relation) =>
      replyFilterByCategory
        ? String(rel.category ?? "").trim().toLowerCase() === replyFilterKey
        : rel.topic === replyFilterKey;
    const hasMatch = filteredReplies.some((r) =>
      (branchRelationsById.get(r.id) ?? replyRelationsById.get(r.id) ?? []).some(matchesRelation)
    );
    return hasMatch ? { key: replyFilterKey, byCategory: replyFilterByCategory } : null;
  }, [replyFilterKey, replyFilterByCategory, filteredReplies, branchRelationsById, replyRelationsById]);
  const activeReplyTopicFilter = replyFilterMatch && !replyFilterMatch.byCategory ? replyFilterMatch.key : null;
  // A type group keeps every reply carrying that contribution type — the same
  // category test as a category filter, so it reuses that path. (The store
  // clears category filters when the group activates, so they never mix.)
  const activeReplyCategoryGroup = replyFilterMatch?.byCategory ? replyFilterMatch.key : null;
  const replyFilterCategories = useMemo(
    () => (activeReplyCategoryGroup ? new Set([activeReplyCategoryGroup]) : filterCategories),
    [activeReplyCategoryGroup, filterCategories]
  );
  // Chip label in the reply filter bar: the topic, or the contribution type.
  const replyFilterLabel = activeReplyTopicFilter
    ?? (activeReplyCategoryGroup ? CATEGORY_LABELS[activeReplyCategoryGroup] ?? activeReplyCategoryGroup : null);

  const displayedTopLevel = useMemo(() => {
    if (!replyFilteringActive) return filteredReplies;
    return filterReplies(
      filteredReplies,
      (r: MockPostType) => replyRelationsById.get(r.id) ?? [],
      { filterCategories: replyFilterCategories, responseFilter, topicFilter: activeReplyTopicFilter },
      (r: MockPostType) => branchRelationsById.get(r.id) ?? []
    );
  }, [replyFilteringActive, filteredReplies, replyRelationsById, branchRelationsById, replyFilterCategories, responseFilter, activeReplyTopicFilter]);

  // T8 filter auto-reveal: grandchildren (depth >= 2) are collapsed by default,
  // but a nested reply that MATCHES the active reply-list filter must not stay
  // hidden behind the collapsed count. Find every nested reply whose OWN
  // relations satisfy the active filter (mirrors filterReplies' per-reply test)
  // and force-reveal its ancestor chain so the match surfaces (root as context).
  const forceRevealParentIds = useMemo(() => {
    const anyFilter =
      replyFilteringActive && (replyFilterCategories.size > 0 || !!responseFilter || !!activeReplyTopicFilter);
    if (!anyFilter) return undefined;
    const cats = Array.from(replyFilterCategories);
    const matches = (rid: string) => {
      const rels = replyRelationsById.get(rid) ?? [];
      if (cats.length > 0) {
        const own = new Set<string>(rels.map((r) => r.category));
        if (!cats.every((c) => own.has(c))) return false;
      }
      if (responseFilter && !rels.some((r) => r.focusStart < responseFilter.end && responseFilter.start < r.focusEnd)) {
        return false;
      }
      if (activeReplyTopicFilter && !rels.some((r) => r.topic === activeReplyTopicFilter)) return false;
      return true;
    };
    const parentOf = new Map(mergedReplies.map((r) => [r.id, r.in_reply_to_id]));
    const reveal = new Set<string>();
    for (const r of mergedReplies) {
      if (r.in_reply_to_id === id) continue; // top-level already visible
      if (!matches(r.id)) continue;
      let cur: string | null | undefined = r.in_reply_to_id;
      const seen = new Set<string>();
      while (cur && cur !== id && !seen.has(cur)) {
        seen.add(cur);
        reveal.add(cur);
        cur = parentOf.get(cur);
      }
    }
    return reveal.size > 0 ? reveal : undefined;
  }, [replyFilteringActive, replyFilterCategories, responseFilter, activeReplyTopicFilter, mergedReplies, id, replyRelationsById]);

  // Reply-origin cluster (rail + growth). Gated on the reply flags AND
  // origin==='replies' (replyGrouping is null otherwise), so an aside-origin
  // interaction never grows a rail here — that pane is filtered, not grouped.
  const replyCluster =
    flags.replyReranking && flags.replySortTabs && replyGroupingInteraction && replyGroupTopic
      ? {
          anchorId: replyGroupingInteraction.anchor.postId,
          topic: replyGroupTopic,
          rangeIndex: replyGroupingInteraction.anchor.rangeIndex,
          byCategory: replyGroupByCategory,
        }
      : null;
  const replyClusterColor = replyCluster
    ? getCategoryColors(
        replyCluster.byCategory
          ? replyCluster.topic
          : (replyRelationsById.get(replyCluster.anchorId) ?? [])[replyCluster.rangeIndex]?.category ?? "uncategorized"
      )
    : null;
  // Rail label: the topic, or the contribution type's label.
  const replyClusterLabel = replyCluster
    ? replyCluster.byCategory
      ? CATEGORY_LABELS[replyCluster.topic] ?? replyCluster.topic
      : replyCluster.topic
    : null;

  const { topLevelOrder, clusterMemberIds } = useMemo(() => {
    if (!flags.replySortTabs) return { topLevelOrder: undefined, clusterMemberIds: null as Set<string> | null };
    const mode = activeTab === "top" || activeTab === "liked" ? activeTab : "time";
    // Permanence rule (tech plan): a cluster's rearrangement outlives its
    // dismissal. The persisted base order (last clustered arrangement) wins
    // over the sort until an explicit re-sort clears it (tab switch below).
    let order = applyBaseOrder(
      sortReplies(displayedTopLevel, mode, sortOpts).map((r: MockPostType) => r.id),
      replyBaseOrderIds
    );
    let memberIds: Set<string> | null = null;
    if (replyCluster) {
      const res = clusterTopLevel(
        order,
        (rid: string) => replyRelationsById.get(rid) ?? [],
        replyCluster.anchorId,
        replyCluster.topic,
        replyCluster.byCategory ? (r: Relation) => categoryKeyOf(r.category) : undefined
      );
      order = res.order;
      memberIds = res.memberIds;
    }
    return { topLevelOrder: order, clusterMemberIds: memberIds };
  }, [flags.replySortTabs, activeTab, displayedTopLevel, sortOpts, replyCluster, replyRelationsById, replyBaseOrderIds]);

  // Write-through: while a cluster is active, its arrangement IS the permanent
  // base — so any dismissal path (re-click, header ×, replacement by another
  // interaction) leaves the replies where the cluster put them. Equality-guarded
  // in the store, so steady state doesn't loop. Not undoable: Back-undo restores
  // the pre-gesture snapshot (including the old replyBaseOrderIds) instead.
  useEffect(() => {
    if (replyCluster && topLevelOrder) setReplyBaseOrder(topLevelOrder);
  }, [replyCluster, topLevelOrder]);
  const displayedTotal = topLevelOrder ? topLevelOrder.length : totalTopLevelReplies;

  // A newly submitted reply should never vanish below the current sort/window.
  // Switch to chronological order, include its row, then bring it into view and
  // briefly emphasize the card once React has committed the store update.
  const handleReplyPosted = useCallback((replyId: string) => {
    setActiveTab("time");
    setVisibleTopLevelReplies((visible) => Math.max(visible, totalTopLevelReplies + 1));
    setPostedReplyId(replyId);
  }, [totalTopLevelReplies]);

  useEffect(() => {
    if (!postedReplyId || !mergedReplies.some((reply) => reply.id === postedReplyId)) return;
    const frame = requestAnimationFrame(() => {
      const element = document.querySelector(`[data-post-id="${postedReplyId}"]`) as HTMLElement | null;
      if (!element) return;
      element.scrollIntoView({ behavior: "smooth", block: "center" });
      element.animate(
        [
          { boxShadow: "0 0 0 4px rgba(0, 35, 121, 0.28)" },
          { boxShadow: "0 0 0 0 rgba(0, 35, 121, 0)" },
        ],
        { duration: 1800, easing: "ease-out" },
      );
      setPostedReplyId(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [postedReplyId, mergedReplies]);

  // A cluster must form IN VIEW (visibility of system status): grow the visible
  // top-level window to cover the anchor plus at least its first 3 below-matches,
  // so the grouping pill never points at an off-screen block. Grows only —
  // Math.max keeps the effect convergent and never shrinks a user's expansion.
  useEffect(() => {
    if (!replyCluster || !topLevelOrder || !clusterMemberIds) return;
    const anchorIdx = topLevelOrder.indexOf(replyCluster.anchorId);
    if (anchorIdx < 0) return;
    const below = topLevelOrder.slice(anchorIdx + 1).filter((rid) => clusterMemberIds.has(rid));
    const needed = anchorIdx + 1 + Math.min(3, below.length);
    setVisibleTopLevelReplies((v) => Math.max(v, needed));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replyCluster?.anchorId, replyCluster?.topic, topLevelOrder, clusterMemberIds]);

  // T5/WS5b: the first and last cluster member ACTUALLY RENDERED (top-level order
  // sliced to the visible window) bound the reply cluster block. renderPost tags
  // each member with a horizontal top rule (on the first) and bottom rule (on the
  // last) so the block reads as one delimited unit, mirroring the aside.
  const { clusterFirstId, clusterLastId } = useMemo(() => {
    if (!replyCluster || !topLevelOrder || !clusterMemberIds) {
      return { clusterFirstId: null as string | null, clusterLastId: null as string | null };
    }
    const visibleMembers = topLevelOrder
      .slice(0, visibleTopLevelReplies)
      .filter((rid) => clusterMemberIds.has(rid));
    return {
      clusterFirstId: visibleMembers[0] ?? null,
      clusterLastId: visibleMembers[visibleMembers.length - 1] ?? null,
    };
  }, [replyCluster, topLevelOrder, clusterMemberIds, visibleTopLevelReplies]);

  // Topic → displayed-reply count, published to the store so the related
  // panel's "N more <topic>" tooltips count across both panes. Counts every
  // reply in the displayed branches — nested replies carry contributions too.
  const displayedReplyIds = useMemo(() => {
    const childIds = new Map<string, string[]>();
    for (const r of mergedReplies) {
      const pid = r.in_reply_to_id;
      if (!pid) continue;
      const arr = childIds.get(pid) ?? [];
      arr.push(r.id);
      childIds.set(pid, arr);
    }
    const stack = displayedTopLevel.map((r) => r.id);
    const seen = new Set<string>();
    while (stack.length) {
      const rid = stack.pop()!;
      if (seen.has(rid)) continue;
      seen.add(rid);
      for (const cid of childIds.get(rid) ?? []) stack.push(cid);
    }
    return seen;
  }, [displayedTopLevel, mergedReplies]);
  const replyTopicCountsMap = useMemo(() => {
    const m = new Map<string, number>();
    displayedReplyIds.forEach((rid) => {
      const topics = new Set(
        (replyRelationsById.get(rid) ?? []).map((x) => x.topic).filter(Boolean) as string[]
      );
      topics.forEach((t) => m.set(t, (m.get(t) ?? 0) + 1));
    });
    return m;
  }, [displayedReplyIds, replyRelationsById]);
  // Same count per contribution type, for the reply type tags' "N more <Type>".
  const replyCategoryCountsMap = useMemo(() => {
    const m = new Map<string, number>();
    displayedReplyIds.forEach((rid) => {
      const cats = new Set(
        (replyRelationsById.get(rid) ?? []).map((x) => categoryKeyOf(x.category)).filter(Boolean)
      );
      cats.forEach((c) => m.set(c, (m.get(c) ?? 0) + 1));
    });
    return m;
  }, [displayedReplyIds, replyRelationsById]);

  useEffect(() => {
    if (!crossFilterActive) {
      setReplyTopicCounts({});
      return;
    }
    const obj: Record<string, number> = {};
    replyTopicCountsMap.forEach((n, t) => {
      obj[t] = n;
    });
    setReplyTopicCounts(obj);
  }, [crossFilterActive, replyTopicCountsMap]);
  useEffect(() => () => setReplyTopicCounts({}), []);

  // Cross-pane tooltip count for reply spans: related posts + displayed replies
  // sharing the topic, minus the hovered reply itself. Related side counts
  // explicit topics only (the curated entries always carry them).
  const relatedTopicCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of ctxRelatedStacks ?? []) {
      const topics = new Set(
        (((s as any)?.topPost?.relations ?? []) as Relation[]).map((r) => r.topic).filter(Boolean) as string[]
      );
      topics.forEach((t) => m.set(t, (m.get(t) ?? 0) + 1));
    }
    return m;
  }, [ctxRelatedStacks]);
  const replyTopicCountFn = useCallback(
    (topic: string) =>
      Math.max(0, (relatedTopicCounts.get(topic) ?? 0) + (replyTopicCountsMap.get(topic) ?? 0) - 1),
    [relatedTopicCounts, replyTopicCountsMap]
  );

  // Dwell-tooltip reply counts for the FOCUS post: how many displayed top-level
  // branches respond to the hovered span union. Merged into "Click to show
  // N related posts · M replies" so a reply-only span never reads a misleading
  // "0 related posts" (honest counts across both panes).
  const replyCountForSpans = useCallback(
    (ranges: Array<{ fs: number; fe: number }>) => {
      if (!crossFilterActive) return 0;
      let n = 0;
      for (const r of displayedTopLevel) {
        // Branch-union match — the same rule the passage filter applies, so the
        // promised count equals exactly what the click reveals.
        const rels = branchRelationsById.get(r.id) ?? [];
        if (rels.some((rel) => ranges.some((u) => rel.focusStart < u.fe && u.fs < rel.focusEnd))) n++;
      }
      return n;
    },
    [crossFilterActive, displayedTopLevel, branchRelationsById]
  );

  // Reply span click: rerank in place. The clicked card is scroll-pinned so the
  // user never loses their place (same contract as the related panel's anchors).
  const replyPinRef = useRef<{ id: string; top: number } | null>(null);
  const columnRef = useRef<HTMLDivElement | null>(null);
  const handleReplySpanClick = useCallback(
    (replyId: string, rangeIndex: number) => {
      if (!flags.replyReranking) return;
      const rels = replyRelationsById.get(replyId) ?? [];
      // Topic key computed at the click site (the store can't derive it).
      const clickTopicKey = topicKeyOf(rels[rangeIndex]);
      const el = (replyScrollRef.current ?? document).querySelector(`[data-post-id="${replyId}"]`) as HTMLElement | null;
      replyPinRef.current = el ? { id: replyId, top: el.getBoundingClientRect().top } : null;

      const active = replyGroupingInteraction;
      const isSameSpan =
        active !== null &&
        !active.groupBy &&
        active.anchor.postId === replyId &&
        active.anchor.rangeIndex === rangeIndex;
      if (isSameSpan) {
        // Re-clicking the active span clears the interaction — BOTH panes reset
        // (clearTopicInteraction is the single primitive now: the reply cluster
        // dissolves here and the aside's "Filtered by" chip clears with it).
        // WS6: undoable — record the pre-clear snapshot first (null: reply
        // clustering doesn't rebase the aside base order).
        const scope = currentPanelScope();
        if (scope) beginPanelInteraction(scope, null);
        clearTopicInteraction();
        return;
      }
      // Topicless span → cannot start a topic interaction (grouping and the
      // cross-pane filter must key identically). Leave state as-is.
      if (clickTopicKey === null) return;
      // "0 more <topic>": no other post in either pane carries the topic, so a
      // group would hold only this reply. Do nothing, as the aside does.
      const clickTopic = rels[rangeIndex]?.topic ?? "";
      const others = flags.crossPaneFiltering
        ? replyTopicCountFn(clickTopic)
        : Math.max(0, (replyTopicCountsMap.get(clickTopic) ?? 0) - 1);
      if (others === 0) return;
      // R-REORDER-9 parity with the aside: re-picking the ALREADY-GROUPED topic
      // from a different span is a no-op — the block must not jump anchors. Only
      // the active anchor span toggles the group off (handled above).
      if (active !== null && !active.groupBy && clickTopicKey === replyGroupTopic) return;
      // Convert to the shared primitive: a reply-origin topic interaction
      // CLUSTERS this reply list (replyGrouping) and, under crossPaneFiltering,
      // FILTERS the aside to the same topic (asideTopicFilter, consumed in T4).
      // Replaces any active aside grouping (replace-not-stack, in the store).
      // WS6: undoable — snapshot the prior view before the mutation.
      const scope = currentPanelScope();
      if (scope) beginPanelInteraction(scope, null);
      activateReplyTopic({ topicKey: clickTopicKey, anchor: { postId: replyId, rangeIndex } });
    },
    [
      flags.replyReranking,
      flags.crossPaneFiltering,
      replyRelationsById,
      replyGroupingInteraction,
      replyGroupTopic,
      replyTopicCountFn,
      replyTopicCountsMap,
    ]
  );

  // Reply type tag: the reply-pane counterpart of the aside type icon. Like a
  // reply span's topic it is a REPLY-origin interaction (fo=replies), keyed by
  // contribution type (fg=category): the reply list GROUPS the replies of that
  // type around the clicked one, and the related panel FILTERS to posts
  // carrying the type. Same URL, Back-undo, and pin as handleReplySpanClick.
  // Any tag of the active type toggles the group off; "0 more <Type>" does
  // nothing, as a span does.
  const activeReplyTypeGroup = replyGroupByCategory ? replyGroupTopic : null;
  const replyTypeOthers = useCallback(
    (key: string) => {
      const replies = replyCategoryCountsMap.get(key) ?? 0;
      const related = flags.crossPaneFiltering ? relatedCountForCategory(ctxRelatedStacks as any, key) : 0;
      return Math.max(0, related + replies - 1);
    },
    [ctxRelatedStacks, replyCategoryCountsMap, flags.crossPaneFiltering]
  );
  const replyTypeTagState = useCallback(
    (cat: string) => {
      const key = categoryKeyOf(cat);
      const others = replyTypeOthers(key);
      const active = activeReplyTypeGroup === key;
      return { others, active, actionable: flags.replyReranking && (active || others > 0) };
    },
    [replyTypeOthers, activeReplyTypeGroup, flags.replyReranking]
  );
  const handleReplyTypeTagClick = useCallback(
    (replyId: string, cat: string) => {
      if (!flags.replyReranking) return;
      const key = categoryKeyOf(cat);
      if (!key) return;
      const active = activeReplyTypeGroup === key;
      if (!active && replyTypeOthers(key) === 0) return;
      const rels = replyRelationsById.get(replyId) ?? [];
      const rangeIndex = rels.findIndex((rel) => categoryKeyOf(rel.category) === key);
      if (!active && rangeIndex < 0) return;
      const el = (replyScrollRef.current ?? document).querySelector(`[data-post-id="${replyId}"]`) as HTMLElement | null;
      replyPinRef.current = el ? { id: replyId, top: el.getBoundingClientRect().top } : null;
      const scope = currentPanelScope();
      if (scope) beginPanelInteraction(scope, null);
      if (active) clearTopicInteraction();
      else activateReplyTopic({ topicKey: key, anchor: { postId: replyId, rangeIndex }, groupBy: "category" });
    },
    [flags.replyReranking, activeReplyTypeGroup, replyTypeOthers, replyRelationsById]
  );

  useLayoutEffect(() => {
    const pin = replyPinRef.current;
    replyPinRef.current = null;
    if (!pin) return;
    const el = (replyScrollRef.current ?? document).querySelector(`[data-post-id="${pin.id}"]`) as HTMLElement | null;
    if (!el) return;
    const delta = el.getBoundingClientRect().top - pin.top;
    holdReplies(delta);
  }, [topicInteraction, holdReplies]);

  // ── X-style click-to-focus: arrival pin + fade (WS3/T2) ──────────────────
  // When we land here from a reply/ancestor click, an animate-intent keyed to
  // this focus id is waiting in sessionStorage. Consume it (single-fire), pin
  // the focus wrapper just under the nav — OVERRIDING the route's normal scroll
  // position for this one navigation — and play a brief rise+fade. A deep link,
  // browser Back, or any other load has no matching intent, so it neither pins
  // nor animates and keeps the browser's default scroll behaviour.
  const [focusEnter, setFocusEnter] = useState<"idle" | "from" | "to">("idle");
  const animatedForIdRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!post) return;
    if (animatedForIdRef.current === id) return;
    let intent: { postId?: string } | null = null;
    try {
      const raw = sessionStorage.getItem(ANIMATE_INTENT_KEY);
      if (raw) intent = JSON.parse(raw);
    } catch {
      intent = null;
    }
    if (!intent || intent.postId !== id) {
      if (focusEnter !== "idle") setFocusEnter("idle");
      return;
    }
    // Consume so it fires exactly once (and never on a later Back to this id).
    sessionStorage.removeItem(ANIMATE_INTENT_KEY);
    animatedForIdRef.current = id;
    const anchor = focusWrapRef.current;
    if (!anchor) return;
    // Pin the focus post under the nav (scroll-compensation pattern, mirrors the
    // reply-pin useLayoutEffect above): translate the wrapper's current viewport
    // top to FOCUS_PIN_OFFSET, so ancestors sit above and replies below.
    const y = window.scrollY + anchor.getBoundingClientRect().top - FOCUS_PIN_OFFSET;
    window.scrollTo(0, Math.max(0, y));
    // Start from the pre-fade state; the effect below flips to "to" one frame
    // later so the CSS transition actually runs.
    setFocusEnter("from");
  }, [post, id, focusEnter]);

  // The first scroll can be clamped when the destination has little content
  // below its focus post. Once the arrival-only bottom runway is rendered,
  // compensate again so the clicked post really lands under the sticky nav.
  useLayoutEffect(() => {
    if (focusEnter === "idle") return;
    const anchor = focusWrapRef.current;
    if (!anchor) return;
    const delta = anchor.getBoundingClientRect().top - FOCUS_PIN_OFFSET;
    if (Math.abs(delta) > 0.5) {
      window.scrollTo(0, Math.max(0, window.scrollY + delta));
    }
  }, [focusEnter]);

  // Flip to the resting state after the "from" frame has painted so the fade
  // transition plays (useEffect fires post-paint; the rAF adds a safety frame).
  useEffect(() => {
    if (focusEnter !== "from") return;
    const raf = requestAnimationFrame(() => setFocusEnter("to"));
    return () => cancelAnimationFrame(raf);
  }, [focusEnter]);

  // Keep the active tab inside whichever tab set the flag selects. Depends on
  // activeTab too, so a foreign tab arriving AFTER a flag change (URL
  // hydration of a stale cross-condition link — audit F-1) degrades to the
  // active set's default instead of selecting a tab with no panel.
  useEffect(() => {
    const coerced = coerceTab(activeTab, flags.replySortTabs);
    if (coerced !== activeTab) setActiveTab(coerced);
  }, [flags.replySortTabs, activeTab]);

  // -------------------- Load mock + local study data --------------------
  useEffect(() => {
    const mockPost = getMockPost(id);
    const p = mockPost
      ? {
          ...mockPost,
          replies_count: resolveReplyCount(
            getMockReplyCount(id),
            userComments.length,
          ),
        }
      : (storePost as unknown as MockPostType | undefined) ?? null;
    if (!p) {
      setPost(null);
      return;
    }
    setPost(p);
    const isMockPost = !!mockPost;
    const threadAncestors = isMockPost
      ? getMockAncestors(id)
      : getStoreAncestors(id, localState.posts);
    const threadReplies = isMockPost
      ? getMockReplies(id)
      : getStoreReplies(id, localState.posts);
    setAncestors(threadAncestors);
    setReplies(threadReplies);
    setRecommendedPosts(isMockPost ? getMockRecommended(id) : []);
    setFocusRelations(isMockPost ? getMockFocusRelations(id) : []);
    {
      // D1 suppression: posts already visible in the thread (the focus post,
      // its ancestors, its replies) are dropped from the related panel so the
      // user never meets the same post in both panes. The context only ever
      // holds the suppressed list, which keeps chip/topic counts honest.
      const threadIds = new Set<string>([
        id,
        ...threadAncestors.map((a) => a.id),
        ...threadReplies.map((r) => r.id),
      ]);
      const visibleStacks = flags.suppressThreadPosts
        ? p.relatedStacks.filter((s: any) => !threadIds.has(s?.topPost?.id))
        : p.relatedStacks;
      // ?related={id}: arrived via a shared "pairing" link — emphasise that
      // related card in the aside. If the id isn't among this post's related
      // responses (stale/invalid link, or suppressed into the thread), still
      // show the post, but flag it.
      const relatedId = searchParamsObj?.get("related") ?? null;
      setFromPost(visibleStacks, id, { force: true, highlightPostId: relatedId });
      setActivePostId(id);
      if (relatedId && !visibleStacks.some((s: any) => s?.topPost?.id === relatedId)) {
        notifications.show({
          title: "Pairing unavailable",
          message: "That related response isn't available for this post anymore.",
          color: "yellow",
        });
      }
    }
    // Read currentUser from localStorage if present (ReplySection wants it; mock allows null).
    const user = getCurrentUser();
    if (user) setCurrentUser(user);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, flags.suppressThreadPosts, storePost, localState.posts, hydrated, userComments.length]);

  // Defer the reply thread to the next task so the focus post + ancestors
  // paint immediately instead of blocking on one big synchronous render.
  useEffect(() => {
    setShowThread(false);
    const t = setTimeout(() => setShowThread(true), 0);
    return () => clearTimeout(t);
  }, [id]);

  // -------------------- URL sync (H1/H2/H4/H5) --------------------
  useUrlSync({
    activeTab,
    setActiveTab,
    plainPostText,
    // Mock mode: tab switches don't require data fetches (data is already loaded).
    onHydratedTab: () => {},
    defaultTab: defaultTabFor(flags.replySortTabs),
    allowedTabs: allowedTabsFor(flags.replySortTabs),
  });

  // H5: seed BackButton sessionStorage from ?from= when opening a shared link.
  // The hint is unvalidated URL input and Back now NAVIGATES to what it finds,
  // so a bogus or stale id would strand the reader on a missing post. Only
  // record it when it resolves; otherwise Back falls back to the corpus feed.
  useEffect(() => {
    const fromId = searchParamsObj?.get("from");
    if (!fromId || !mockHasPost(fromId)) return;
    const key = `previousPath:${window.location.pathname}`;
    if (!sessionStorage.getItem(key)) {
      sessionStorage.setItem(key, `${routeBase}/posts/${fromId}`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleTabChange = (value: string | null) => {
    if (!value) return;
    beginUndoablePanelInteractionIfDetail(id);
    // Explicit re-sort: the user asked for a fresh ordering, so the permanent
    // cluster arrangement yields (permanence rule's one escape hatch besides
    // Back-undo). With a cluster still active, the write-through effect
    // re-persists its arrangement over the fresh sort on the next render.
    setReplyBaseOrder([]);
    setActiveTab(value);
  };

  // Stack icons are hidden on the focused view; related stacks live in the aside.
  const renderPost = (p: MockPostType, isFocusPost: boolean = false) => {
    // Replies (incl. dual-role related posts) get contribution spans + badges;
    // the focus post keeps its grey marks; ancestors stay passive by design.
    const showReplyContributions =
      !isFocusPost && flags.replyContributions && replyRelationsById.has(p.id);
    const postEl = (
    <Post
      key={p.id}
      id={p.id}
      text={p.content}
      author={p.account.username}
      account={p.account.acct || p.account.acc || p.account.username}
      avatar={p.account.avatar}
      repliesCount={p.replies_count}
      createdAt={p.created_at}
      stackCount={-1}
      favouritesCount={p.favourites_count}
      favourited={p.favourited}
      bookmarked={p.bookmarked}
      mediaAttachments={(p.media_attachments || []).map((m: any) => m.url)}
      initialCard={p.card ?? null}
      quotedPost={p.quotedPost ?? null}
      onStackIconClick={() => {}}
      setIsModalOpen={() => {}}
      setIsExpandModalOpen={() => {}}
      relatedStacks={[]}
      setActivePostId={setActivePostId}
      activePostId={activePostId}
      focusRelations={isFocusPost ? focusRelationsAll : []}
      contentRelations={showReplyContributions ? replyRelationsById.get(p.id) : undefined}
      categoryBadges={showReplyContributions ? replyBadgesById.get(p.id) : undefined}
      onCategoryBadgeClick={
        showReplyContributions ? (cat: string) => handleReplyTypeTagClick(p.id, cat) : undefined
      }
      categoryBadgeState={showReplyContributions ? replyTypeTagState : undefined}
      onContentSpanClick={
        showReplyContributions && flags.replyReranking && flags.replySortTabs
          ? (ri: number) => handleReplySpanClick(p.id, ri)
          : undefined
      }
      replyTopicCount={
        showReplyContributions && flags.crossPaneFiltering ? replyTopicCountFn : undefined
      }
      activeClusterTopic={
        showReplyContributions
          ? activeReplyTopicFilter ?? (replyCluster && !replyCluster.byCategory ? replyCluster.topic : null)
          : undefined
      }
      replyCountForSpans={isFocusPost ? replyCountForSpans : undefined}
      clampLines={isFocusPost ? 5 : 10}
      compact={isFocusPost && focusCompact}
      onExpandCompact={() => {
        if (replyScrollRef.current) replyScrollRef.current.scrollTop = 0;
        if (focusAnchorRef.current) window.scrollTo(0, Math.max(0, window.scrollY + focusAnchorRef.current.getBoundingClientRect().top - 72));
        setFocusCompact(false);
      }}
      // Keep every post/reply on the mock-backed detail route. Without this the
      // Post component falls back to the real /posts/[id] route, which requires a
      // Mastodon access token and renders a blank "Access token is missing" screen.
      onNavigate={(pid: string) => {
        sessionStorage.setItem(`previousPath:${routeBase}/posts/${pid}`, window.location.pathname + window.location.search);
        saveFeedScrollSnapshot();
        // WS3/T2: stash the arrival animation intent BEFORE navigating so the
        // destination pins this clicked post to the top and plays the fade
        // (X-style click-to-focus). Keyed by the destination id — a stale intent
        // never animates an unrelated load. The clicked card's current viewport
        // top is recorded for potential from-anchored motion (the fade itself is
        // a fixed rise; the top keeps the intent self-describing).
        try {
          const clicked = document.querySelector(`[data-post-id="${pid}"]`) as HTMLElement | null;
          sessionStorage.setItem(
            ANIMATE_INTENT_KEY,
            JSON.stringify({ postId: pid, top: clicked ? clicked.getBoundingClientRect().top : null })
          );
        } catch {
          /* sessionStorage unavailable — fall back to a normal (unanimated) nav */
        }
        // WS6: route through navigateFromPanelScope so a stranded undo sentinel is
        // collapsed (replace OVER it when it is the current entry, else push) —
        // Back from the destination returns here without a phantom extra Back.
        navigateFromPanelScope(`${routeBase}/posts/${pid}`, router);
      }}
    />
    );
    // Reply-cluster members render inside a connected rounded bracket, but that
    // bracket now lives in ThreadedReplyList (the clusterRail prop on the list
    // below), applied at the BRANCH level so the rail wraps each member's whole
    // subtree — post + its "Show N more" expander + any expanded children — and
    // never breaks at the expander. renderPost just returns the bare post.
    return postEl;
  };

  if (!mockHasPost(id) && !storePost) {
    if (!hydrated) return <Loader size="lg" />;
    return (
      <Paper withBorder radius="md" mt={20} p="lg">
        <Text size="sm">
          Post <code>{id}</code> was not found in this study session.
        </Text>
        <Text size="xs" c="dimmed" mt="xs">
          It may have been removed or created in a different participant session. Head back to the{" "}
          <Anchor component={Link} href="/home" size="xs">
            Home feed
          </Anchor>{" "}
          to pick a post that exists.
        </Text>
      </Paper>
    );
  }

  if (!post) return <Loader size="lg" />;

  return (
    <div
      style={{
        position: "relative",
        overflowAnchor: "none",
        // Only animated click-to-focus arrivals need extra scroll runway.
        // Deep links retain their natural short-page height.
        paddingBottom: focusEnter === "idle" ? undefined : "60vh",
      }}
      ref={columnRef}
      data-tour="thread"
    >
      <BackButton />
      <PostTour postId={id} />
      <div>
        <div style={{ display: "contents" }}>
          {/* Ancestors — thread connector line runs at the avatar column,
              BEHIND the Post's Paper (zIndex 0 < Paper's zIndex 5). The line
              is hidden inside each card and visible only in the gap between
              cards, matching the Twitter-style thread look (line connects
              cards without cutting across post bodies).

              paddingBottom on each wrapper holds the Post's marginBottom
              inside so the absolute line can span through to the next post;
              negative marginBottom cancels the extra height for layout. */}
          {ancestors.length > 0 && (
            <div style={{ position: "relative" }}>
              {ancestors.map((a) => (
                <div
                  key={a.id}
                  style={{
                    position: "relative",
                    paddingBottom: "3rem",
                    marginBottom: "-3rem",
                  }}
                >
                  <div
                    aria-hidden
                    style={{
                      position: "absolute",
                      left: THREAD_LINE_LEFT,
                      top: 0,
                      bottom: 0,
                      width: 2,
                      backgroundColor: THREAD_LINE_COLOR,
                      zIndex: 0,
                    }}
                  />
                  {renderPost(a)}
                </div>
              ))}
            </div>
          )}

          <div ref={focusAnchorRef} />
          {/* Focus post — WS3/T2 arrival fade: on a click-to-focus nav the
              wrapper rises from FOCUS_ENTER_TRANSLATE px + FOCUS_ENTER_OPACITY
              to its resting spot. "from"/"to" are only set when the animate
              intent fired; "idle" leaves it untouched for normal loads. */}
          <div
            style={{
              position: "sticky",
              top: TOP_NAV_HEIGHT + 8,
              zIndex: 20,
              background: "white",
              // Match the post card's corners: a square white backing showed
              // as a notch in the soft shadow around the rounded card.
              borderRadius: 10,
              transform:
                focusEnter === "from"
                  ? `translateY(${FOCUS_ENTER_TRANSLATE}px)`
                  : "translateY(0)",
              opacity: focusEnter === "from" ? FOCUS_ENTER_OPACITY : 1,
              transition: focusEnter === "to" ? FOCUS_ENTER_TRANSITION : undefined,
              willChange: focusEnter === "idle" ? undefined : "transform, opacity",
            }}
            ref={focusWrapRef} data-focus-compact={focusCompact ? "true" : "false"}
          >
            {renderPost(post, /* isFocusPost */ true)}
          </div>
        </div>

        <div
          ref={replyScrollRef}
          data-testid="reply-scroll-region"
          onScroll={(event) => {
            onReplyScroll();
            sessionStorage.setItem(`reply-scroll:${id}`, String(event.currentTarget.scrollTop));
            sessionStorage.setItem(`reply-visible:${id}`, String(visibleTopLevelReplies));
          }}
          // Sized for the STUCK focus post (sticky top + its height + the gap
          // below it), so its bottom meets the viewport bottom once the page is
          // pinned; useCompactFocus pins the page when the replies collapse the
          // focus or reach their end. A fixed 72px budget used to leave the
          // last reply up to ~52px below the viewport, unreachable because the
          // wheel is contained in this region.
          // Scrollable only while the focus is compact (and so pinned); while it
          // is full, input scrolls the page and the replies move with it
          // (useCompactFocus).
          style={{ paddingLeft: 6, marginLeft: -6, overflowAnchor: "none", overflowY: repliesScrollable ? "auto" : "hidden", overscrollBehaviorY: repliesScrollable ? "contain" : "auto", scrollbarGutter: "stable", maxHeight: `calc(100dvh - ${FOCUS_PIN_OFFSET}px - var(--cw-focus-budget, 316px))`, minHeight: 160 }}
        >
        <Divider my="md" />

        {showThread && (
          <div>
            <ReplySection
              postId={id}
              currentUser={currentUser}
              fetchPostAndReplies={() => {}}
              onReplyPosted={handleReplyPosted}
            />
          </div>
        )}

        {/* Visible filter state for the replies list — cross-pane filters only
            act when they are worn by the list they hide posts from. */}
        {showThread && replyFilteringActive && (
          <ReplyFilterBar
            filterCategories={filterCategories}
            responseFilter={responseFilter}
            topicFilter={replyFilterLabel}
            shown={displayedTotal}
            total={totalTopLevelReplies}
            onRemoveCategory={(cat) => {
              // WS6: a chip REMOVE is an undoable filter action — snapshot before
              // the mutation so Back re-adds the removed category.
              beginUndoablePanelInteractionIfDetail(id);
              const next = new Set(filterCategories);
              next.delete(cat);
              setFilterCategories(next);
            }}
            onClearResponse={() => {
              beginUndoablePanelInteractionIfDetail(id);
              clearResponseFilter();
            }}
            onClearTopic={() => {
              beginUndoablePanelInteractionIfDetail(id);
              clearTopicInteraction();
            }}
            onClearAll={() => {
              // One snapshot before clearing every dimension → one undo step
              // restores category + passage + topic together.
              beginUndoablePanelInteractionIfDetail(id);
              setFilterCategories(new Set());
              clearResponseFilter();
              clearTopicInteraction();
            }}
          />
        )}

        {showThread && mergedReplies.length > 0 && flags.replySortTabs && (
          <Paper
            style={{
              // Transparent so the bright-white application canvas shows
              // through around the white reply cards, matching the aside pane —
              // the left column read as a solid white block before.
              backgroundColor: "transparent",
              borderRadius: "0 0 8px 8px",
              fontFamily: "Roboto, sans-serif",
              fontSize: 14,
              marginTop: "1rem",
              width: "100%",
            }}
          >
            {/* T4: the top-of-thread "Replies grouped by:" pill is removed — reply
                grouping (legacy, local) is shown by the inline cluster rail only.
                T7 owns the shared "Filtered by" chip for reply-origin topics. */}

            {/* Tabs are suppressed for small threads (<=5 top-level replies):
                with a handful of comments a sort control is noise — show the
                thread newest-first, as a traditional interface would. */}
            {totalTopLevelReplies > 5 && (
              <Tabs color="#45a99e" value={activeTab} onChange={handleTabChange}>
                <Tabs.List style={{ marginBottom: "1rem" }} data-testid="reply-sort-tabs">
                  {([["top", "Top"], ["time", "Newest"], ["liked", "Most liked"]] as const).map(([val, label]) => (
                    <Tabs.Tab
                      key={val}
                      value={val}
                      style={{ fontWeight: activeTab === val ? "bold" : "normal" }}
                    >
                      {label}
                    </Tabs.Tab>
                  ))}
                </Tabs.List>
              </Tabs>
            )}
            {/* One list for every sort: rendering never varies with the tab —
                only the top-level order does (subtrees stay intact). */}
            <ThreadedReplyList
              replies={mergedReplies as any}
              rootId={id}
              renderPost={renderPost as any}
              visibleTopLevelCount={visibleTopLevelReplies}
              topLevelOrder={topLevelOrder}
              opAcct={post?.account?.acct || post?.account?.username}
              forceRevealParentIds={forceRevealParentIds}
              clusterRail={
                replyCluster && replyClusterColor
                  ? {
                      memberIds: clusterMemberIds ?? new Set<string>(),
                      firstId: clusterFirstId,
                      lastId: clusterLastId,
                      color: replyClusterColor,
                      topic: replyClusterLabel ?? replyCluster.topic,
                      count: clusterMemberIds ? clusterMemberIds.size : 0,
                      onDismiss: clearTopicInteraction,
                    }
                  : undefined
              }
            />
            {displayedTotal === 0 && (
              <Text size="sm" c="dimmed" p="md" data-testid="no-matching-replies">
                No replies match the active filters.
              </Text>
            )}
            <ReplyLoadSentinel visible={visibleTopLevelReplies} total={displayedTotal} onLoad={setVisibleTopLevelReplies} />
          </Paper>
        )}

        {showThread && mergedReplies.length > 0 && !flags.replySortTabs && (
          <Paper
            style={{
              backgroundColor: "transparent",
              borderRadius: "0 0 8px 8px",
              fontFamily: "Roboto, sans-serif",
              fontSize: 14,
              marginTop: "1rem",
              width: "100%",
            }}
          >
            <Tabs color="#45a99e" defaultValue="time" value={activeTab} onChange={handleTabChange}>
              <Tabs.List style={{ marginBottom: "1rem" }}>
                {(["time", "recommended", "stacked", "summary"] as const).map((tab) => (
                  <Tabs.Tab
                    key={tab}
                    value={tab}
                    style={{ fontWeight: activeTab === tab ? "bold" : "normal" }}
                  >
                    {tab[0].toUpperCase() + tab.slice(1)}
                  </Tabs.Tab>
                ))}
              </Tabs.List>

              <Tabs.Panel value="time">
                <ThreadedReplyList
                  replies={mergedReplies as any}
                  rootId={id}
                  renderPost={renderPost as any}
                  visibleTopLevelCount={visibleTopLevelReplies}
                />
                <ReplyLoadSentinel visible={visibleTopLevelReplies} total={totalTopLevelReplies} onLoad={setVisibleTopLevelReplies} />
              </Tabs.Panel>

              <Tabs.Panel value="recommended">
                {recommendedPosts.length > 0
                  ? recommendedPosts.map((p) => renderPost(p))
                  : <Text size="sm" c="dimmed" p="md">No recommended posts in mock data for this id.</Text>}
              </Tabs.Panel>

              <Tabs.Panel value="stacked">
                <Text size="sm" c="dimmed" p="md">
                  Stacked view is API-backed in the default route — not available in mock mode.
                </Text>
              </Tabs.Panel>

              <Tabs.Panel value="summary">
                <Text size="sm" c="dimmed" p="md">
                  Summary view is API-backed in the default route — not available in mock mode.
                </Text>
              </Tabs.Panel>
            </Tabs>
          </Paper>
        )}

        </div>
      </div>
    </div>
  );
}
