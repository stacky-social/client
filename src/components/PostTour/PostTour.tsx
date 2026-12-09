"use client";

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useSearchParams } from "next/navigation";
import { TOP_NAV_HEIGHT } from "../NavBar/TopNav";
import { clearTopicInteraction, setFilterCategories } from "../../utils/highlightStore";
import {
  POST_TOUR_URL_PARAM,
  hasSeenPostTour,
  isPostTourSuppressed,
  markPostTourSeen,
  onPostTourReplay,
  recordPostTourRun,
  setPostTourSuppressed,
  type PostTourOutcome,
  type PostTourStepTiming,
  type PostTourTrigger,
} from "../../utils/postTour";
import classes from "./PostTour.module.css";

/**
 * First-visit tour of a post page: six short steps, each dimming the page,
 * lighting one area and placing a small card beside it. Steps whose target is
 * absent on this page (an ablation switched highlights off, no AI-edited card,
 * no category chips) are left out, so every condition gets an honest tour.
 *
 * Starts automatically the first time a participant opens a post, on
 * `?tour=1`, or from the "?" in the top nav; `?tour=0` keeps it from
 * starting automatically for the rest of the tab session. Each run is logged locally with
 * time per step and whether it was skipped (see utils/postTour.ts).
 */

type Box = { x: number; y: number; w: number; h: number };
type Hole = Box & { ring?: boolean };

/** An element, or a lookup for elements React may replace while the step is
 *  up. A lookup's elements are lit as one area. */
type Lit = Element | (() => Element[]);

const resolveLit = (lit: Lit): Element[] => (typeof lit === "function" ? lit() : [lit]);

type Target = {
  /** Elements lit by this step, re-measured every frame. */
  lit: Lit[];
  /** Elements that get an extra outline inside the lit area (a hands-on
   *  step's ring pulses: it marks the control the hint asks for). */
  ringed?: Lit[];
  /** Draw a connector between the first two lit areas (step 3). */
  link?: boolean;
  /** The lit areas take the pointer, so the reader can try the feature. */
  interactive?: boolean;
  /** "Try it" line under the text, re-read every frame as the reader acts. */
  hint?: () => string | null;
  /** Place the card by this lit area only (so it doesn't jump as others appear). */
  anchor?: number;
  cleanup?: () => void;
};

type StepDef = {
  id: string;
  title: string;
  text: string;
  /** Cheap check run when the tour starts: is there anything to light? */
  available: () => boolean;
  /** Called when the step opens; may adjust the page (scroll, hover). */
  enter: (signal: AbortSignal) => Promise<Target | null>;
};

const PAD = 6;
const CARD_GAP = 14;
const CARD_WIDTH = 380;
const READY_TIMEOUT_MS = 10_000;
const SETTLE_MS = 700;

const q = (selector: string, root: ParentNode = document) =>
  root.querySelector(selector) as HTMLElement | null;
const qa = (selector: string, root: ParentNode = document) =>
  Array.from(root.querySelectorAll(selector)) as HTMLElement[];

/** Next paint, or 50ms when frames are throttled (a background tab). */
const nextFrame = () => new Promise<void>((resolve) => {
  const timer = setTimeout(resolve, 50);
  requestAnimationFrame(() => {
    clearTimeout(timer);
    resolve();
  });
});
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function intersect(a: Box, b: Box): Box | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.w, b.x + b.w);
  const bottom = Math.min(a.y + a.h, b.y + b.h);
  return right - x > 1 && bottom - y > 1 ? { x, y, w: right - x, h: bottom - y } : null;
}

function toBox(rect: DOMRect): Box {
  return { x: rect.left, y: rect.top, w: rect.width, h: rect.height };
}

/** The part of `el` actually on screen: clipped by the viewport (below the
 *  nav), every clipping ancestor, and the related panel's sticky header. */
function visibleBox(el: Element): Box | null {
  let box: Box | null = toBox(el.getBoundingClientRect());
  box = intersect(box, { x: 0, y: TOP_NAV_HEIGHT, w: window.innerWidth, h: window.innerHeight - TOP_NAV_HEIGHT });
  for (let node = el.parentElement; node && box; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.overflowX !== "visible" || style.overflowY !== "visible") {
      box = intersect(box, toBox(node.getBoundingClientRect()));
    }
  }
  const header = q('[data-testid="related-sticky-header"]');
  // Cards scroll under the related panel's sticky header; the header itself
  // and anything containing it (the whole panel) are not clipped by it.
  const asideHeader = header && el.closest('[data-testid="col-aside"]')
    && !header.contains(el) && !el.contains(header)
    ? header
    : null;
  if (box && asideHeader) {
    const bottom = asideHeader.getBoundingClientRect().bottom;
    box = intersect(box, { x: box.x, y: bottom, w: box.w, h: window.innerHeight });
  }
  return box;
}

const pad = (box: Box, by = PAD): Box => ({ x: box.x - by, y: box.y - by, w: box.w + by * 2, h: box.h + by * 2 });

function union(boxes: Box[]): Box | null {
  if (boxes.length === 0) return null;
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  const right = Math.max(...boxes.map((b) => b.x + b.w));
  const bottom = Math.max(...boxes.map((b) => b.y + b.h));
  return { x, y, w: right - x, h: bottom - y };
}

/** Scroll the related panel (not the window) so `el` sits just under its header. */
function revealInAside(el: Element): void {
  const scroller = el.closest(".aside-scroll") as HTMLElement | null;
  if (!scroller) return;
  const header = q('[data-testid="related-sticky-header"]');
  const top = header?.getBoundingClientRect().bottom ?? scroller.getBoundingClientRect().top;
  scroller.scrollTop += el.getBoundingClientRect().top - top - 16;
}

/** On screen top to bottom. A sliver at the panel's edge doesn't count: a step
 *  that settled for one lit a card the reader could not see. */
function fullyVisible(el: Element): boolean {
  const box = visibleBox(el);
  return !!box && box.h >= el.getBoundingClientRect().height - 2;
}

const asideMarks = () => qa('[data-testid="col-aside"] [data-related-card] mark[data-range-id]');

/** Stable lookup: hover and grouping re-render spans, which can swap the elements. */
function asideMarkLookup(mark: HTMLElement): () => Element[] {
  const postId = mark.closest("[data-related-card]")?.querySelector("[data-post-id]")?.getAttribute("data-post-id");
  const rangeId = mark.getAttribute("data-range-id");
  return () => {
    const card = postId
      ? q(`[data-testid="col-aside"] [data-post-id="${postId}"]`)?.closest("[data-related-card]")
      : null;
    if (!card) return mark.isConnected ? [mark] : [];
    return qa(`mark[data-range-id="${rangeId}"]`, card).filter((m) => m.getBoundingClientRect().width > 0);
  };
}

/** The sticky copy of the group header, while it is showing. */
const STICKY_GROUP_BAR = '[data-related-group-sticky-bar][data-visible="true"]';
const groupHeader = () => q('[data-testid="col-aside"] [data-related-group-header]');
const groupBlock = (): Element[] => {
  const header = groupHeader();
  // A header scrolled under the panel's sticky header shows a sticky copy.
  return header
    ? [header, ...qa(`[data-testid="col-aside"] ${STICKY_GROUP_BAR}`),
      ...qa('[data-testid="col-aside"] [data-related-group-member="true"]')]
    : [];
};
/** The focus-post words a hovered related span points back to. */
/** While a related span is hovered, the focus post's reading window (not just
 *  the bold phrase: a tight cut through the lines around it read as a glitch). */
const focusCounterpart = (): Element[] => {
  const strong = qa('[data-focus-compact] mark[data-aside-highlight="strong"]');
  if (strong.length === 0) return [];
  const window = strong[0].closest('[data-testid="focus-reveal"]');
  return window ? [window] : strong;
};

/** Step 3, hands-on. Every related-card span is half of a pair: point at one
 *  and the focus post lights the same idea; click it to group the posts on
 *  that point; × undoes it. (Starting from the focus post fails on posts whose
 *  simple phrases have no partner among the loaded related cards.) */
async function enterHighlights(): Promise<Target | null> {
  // Only a span whose topic other related posts share can group ("0 more"
  // does nothing on click).
  const groupable = asideMarks().filter((m) => Number(m.dataset.topicMore ?? "0") > 0);
  let mark = groupable.find(fullyVisible);
  if (!mark) {
    mark = groupable[0] ?? asideMarks()[0];
    if (!mark) return null;
    revealInAside(mark.closest("[data-related-card]") ?? mark);
    await nextFrame();
  }
  const span = asideMarkLookup(mark);
  let pointed = false;
  let grouped = false;
  const onOver = (event: Event) => {
    if (span().some((el) => el.contains(event.target as Node))) pointed = true;
  };
  document.addEventListener("pointerover", onOver, true);
  return {
    lit: [
      () => {
        const block = groupBlock();
        if (block.length) grouped = true;
        return block.length ? block : span();
      },
      () => (groupHeader() ? [] : focusCounterpart()),
    ],
    link: true,
    interactive: true,
    anchor: 0,
    ringed: [() => qa(`[data-testid="col-aside"] [data-related-group-header] button[aria-label^="Dismiss"], ${STICKY_GROUP_BAR} [data-testid="related-group-sticky-dismiss"]`)],
    hint: () => {
      if (groupHeader()) return "Posts on this point now sit together. Press the ringed × to undo it.";
      if (grouped) return "That's it. Press Next.";
      if (!pointed) return "Try it: point at the lit words on the right.";
      return "The same idea lights up in the post on the left. Now click the words on the right.";
    },
    cleanup: () => {
      document.removeEventListener("pointerover", onOver, true);
      if (groupHeader()) clearTopicInteraction();
    },
  };
}

const topicFilterChip = () => q('[data-testid="col-aside"] [data-testid="aside-topic-filter"]');

/** Hands-on: the whole focus post is lit, so the reader can click any phrase
 *  (a phrase with several topics opens its list on hover). Clicking filters
 *  the related column, which lights up with the chip's × ringed. Some phrases'
 *  topics have no other posts and do nothing on click, so the hint says so. */
async function enterTopicFilter(): Promise<Target | null> {
  const focus = q('[data-tour="thread"] [data-focus-compact]');
  if (!focus) return null;
  let filtered = false;
  let missed = false;
  const onClick = (event: Event) => {
    const mark = (event.target as Element | null)?.closest?.("[data-focus-compact] mark[data-range-ids]");
    if (!mark) return;
    // Capture phase, before the phrase handles the click.
    const hadFilter = !!topicFilterChip();
    window.setTimeout(() => {
      missed = !hadFilter && !topicFilterChip();
    }, 400);
  };
  document.addEventListener("click", onClick, true);
  const column = q('[data-testid="col-aside"]');
  return {
    lit: [focus, () => (topicFilterChip() && column ? [column] : [])],
    ringed: [() => {
      const chip = topicFilterChip();
      return chip ? [chip.querySelector(".filter-summary-chip-clear") ?? chip] : [];
    }],
    interactive: true,
    anchor: 0,
    hint: () => {
      if (topicFilterChip()) {
        filtered = true;
        missed = false;
        return "The related posts now show only this topic. Press the ringed × to clear it.";
      }
      if (missed) return "No other posts share that phrase's topic. Try another underlined phrase.";
      if (filtered) return "That's it. Press Next.";
      return "Try it: click an underlined phrase. Point at one with several topics to pick from a list.";
    },
    cleanup: () => {
      document.removeEventListener("click", onClick, true);
      if (topicFilterChip()) clearTopicInteraction();
    },
  };
}

const categoryFilterChip = () => q('[data-testid="col-aside"] [data-testid^="aside-category-filter-"]');

const STEPS: StepDef[] = [
  {
    id: "conversation",
    title: "This conversation",
    text: "The post you opened, with direct replies to it underneath.",
    available: () => !!q('[data-tour="thread"]'),
    enter: async () => {
      const thread = q('[data-tour="thread"]');
      return thread ? { lit: [thread] } : null;
    },
  },
  {
    id: "related",
    title: "Posts from other conversations",
    text: "These are not replies. They come from other threads that touch the same ideas as the post on the left.",
    available: () => !!q('[data-testid="col-aside"] [data-related-card]'),
    enter: async () => {
      const aside = q('[data-testid="col-aside"]');
      return aside ? { lit: [aside] } : null;
    },
  },
  {
    id: "highlights",
    title: "Highlights connect the same idea",
    text: "Point at a highlight in a related post to see the same idea in the post you opened. Click it to group the posts on that point.",
    available: () => asideMarks().length > 0 && !!q("[data-focus-compact]"),
    enter: enterHighlights,
  },
  {
    id: "topic-filter",
    title: "Filter by topic",
    text: "Click an underlined phrase in the post you opened to show only the related posts on that topic.",
    available: () => !!q('[data-tour="thread"] [data-focus-compact] mark[role="button"]'),
    enter: enterTopicFilter,
  },
  {
    id: "categories",
    title: "Filter by type of contribution",
    text: "Pick Disagree, Evidence and so on to show only those posts, one category at a time.",
    available: () => !!q('[data-tour="category-chips"]'),
    enter: async () => {
      // The whole column, so the reader sees the list change under the chips.
      const column = q('[data-testid="col-aside"]');
      if (!column) return null;
      let picked = false;
      return {
        lit: [column],
        interactive: true,
        // The chip row pulses until a category is picked, then its ×.
        ringed: [() => {
          const chip = categoryFilterChip();
          if (!chip) return qa('[data-tour="category-chips"]');
          return [chip.querySelector(".filter-summary-chip-clear") ?? chip];
        }],
        hint: () => {
          if (categoryFilterChip()) {
            picked = true;
            return "Now press the ringed × to see every category again.";
          }
          return picked ? "That's it. Press Next." : "Try it: pick a category.";
        },
        cleanup: () => {
          if (categoryFilterChip()) setFilterCategories(new Set());
        },
      };
    },
  },
  {
    id: "ai-modified",
    title: "Wording adjusted by AI",
    text: "This excerpt was lightly edited so it reads clearly out of its original thread. Hover the label to see the author's original words.",
    available: () => qa('[data-testid="col-aside"] .ai-edit-badge').length > 0,
    enter: async () => {
      const badges = qa('[data-testid="col-aside"] .ai-edit-badge');
      const cardOf = (b: HTMLElement) => b.closest("[data-related-card]") ?? b;
      const badge = badges.find((b) => fullyVisible(cardOf(b))) ?? badges[0];
      if (!badge) return null;
      const card = cardOf(badge);
      if (!fullyVisible(card)) {
        revealInAside(card);
        await nextFrame();
      }
      // Hands-on: hovering the label switches the card to its track-changes view.
      const revealed = () => !!card.querySelector('[data-ai-edit-active="true"]');
      let seen = false;
      return {
        lit: [card],
        ringed: [badge],
        interactive: true,
        hint: () => {
          if (revealed()) {
            seen = true;
            return "The card now marks what the AI changed from the author's words.";
          }
          return seen ? "That's it. Press Done." : "Try it: point at the ringed Modified label.";
        },
      };
    },
  },
];

type Run = {
  trigger: PostTourTrigger;
  startedAt: string;
  startedPerf: number;
  stepsAvailable: string[];
  timings: PostTourStepTiming[];
  stepEnteredPerf: number;
};

type Layout = { holes: Hole[]; rings: Box[]; link: [Box, Box] | null; anchor: Box | null; hint: string | null };

const sameLayout = (a: Layout, b: Layout) => JSON.stringify(a) === JSON.stringify(b);

function placeCard(focus: Box | null, card: { w: number; h: number }): { left: number; top: number } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const margin = 12;
  const clampX = (x: number) => Math.min(Math.max(x, margin), vw - card.w - margin);
  const clampY = (y: number) => Math.min(Math.max(y, TOP_NAV_HEIGHT + margin), vh - card.h - margin);
  if (!focus) return { left: (vw - card.w) / 2, top: (vh - card.h) / 2 };
  const fits = {
    below: focus.y + focus.h + CARD_GAP + card.h <= vh - margin,
    above: focus.y - CARD_GAP - card.h >= TOP_NAV_HEIGHT + margin,
    left: focus.x - CARD_GAP - card.w >= margin,
    right: focus.x + focus.w + CARD_GAP + card.w <= vw - margin,
  };
  const centerX = focus.x + focus.w / 2 - card.w / 2;
  const centerY = focus.y + focus.h / 2 - card.h / 2;
  if (fits.below) return { left: clampX(centerX), top: focus.y + focus.h + CARD_GAP };
  if (fits.above) return { left: clampX(centerX), top: focus.y - CARD_GAP - card.h };
  if (fits.left) return { left: focus.x - CARD_GAP - card.w, top: clampY(centerY) };
  if (fits.right) return { left: focus.x + focus.w + CARD_GAP, top: clampY(centerY) };
  // Lit area fills the screen: sit over its bottom edge, centred.
  return { left: clampX(centerX), top: vh - card.h - margin * 2 };
}

export default function PostTour({ postId }: { postId: string }) {
  const searchParams = useSearchParams();
  const tourParam = searchParams?.get(POST_TOUR_URL_PARAM);
  const forced = tourParam === "1";
  const suppressed = tourParam === "0";

  const [steps, setSteps] = useState<StepDef[] | null>(null);
  const [index, setIndex] = useState(0);
  const [target, setTarget] = useState<Target | null>(null);
  const [layout, setLayout] = useState<Layout>({ holes: [], rings: [], link: null, anchor: null, hint: null });
  const [cardSize, setCardSize] = useState({ w: CARD_WIDTH, h: 180 });
  const runRef = useRef<Run | null>(null);
  const targetRef = useRef<Target | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const nextRef = useRef<HTMLButtonElement | null>(null);
  const startingRef = useRef(false);
  const holesRef = useRef<Box[]>([]);

  const open = steps !== null;
  const step = steps?.[index] ?? null;

  const closeStepTiming = useCallback(() => {
    const run = runRef.current;
    const current = steps?.[index];
    if (!run || !current) return;
    run.timings.push({ id: current.id, ms: Math.round(performance.now() - run.stepEnteredPerf) });
    run.stepEnteredPerf = performance.now();
  }, [steps, index]);

  const finish = useCallback((outcome: PostTourOutcome, skipMethod?: "button" | "escape") => {
    const run = runRef.current;
    if (!run) return;
    closeStepTiming();
    recordPostTourRun({
      postId,
      trigger: run.trigger,
      startedAt: run.startedAt,
      endedAt: new Date().toISOString(),
      stepsAvailable: run.stepsAvailable,
      steps: run.timings,
      outcome,
      endedAtStep: outcome === "completed" ? null : steps?.[index]?.id ?? null,
      ...(skipMethod ? { skipMethod } : {}),
      totalMs: Math.round(performance.now() - run.startedPerf),
    });
    runRef.current = null;
    targetRef.current?.cleanup?.();
    targetRef.current = null;
    setTarget(null);
    setSteps(null);
    setIndex(0);
  }, [closeStepTiming, postId, steps, index]);

  const start = useCallback(async (trigger: PostTourTrigger) => {
    if (runRef.current || startingRef.current) return;
    startingRef.current = true;
    try {
      // Wait for the post and its related panel to render and settle.
      const deadline = performance.now() + READY_TIMEOUT_MS;
      while (performance.now() < deadline) {
        if (q('[data-tour="thread"] [data-focus-compact]') && q('[data-testid="col-aside"] [data-related-card]')) break;
        await wait(200);
      }
      await wait(SETTLE_MS);
      const available = STEPS.filter((s) => s.available());
      if (available.length === 0) return;
      markPostTourSeen();
      runRef.current = {
        trigger,
        startedAt: new Date().toISOString(),
        startedPerf: performance.now(),
        stepsAvailable: available.map((s) => s.id),
        timings: [],
        stepEnteredPerf: performance.now(),
      };
      setIndex(0);
      setSteps(available);
    } finally {
      startingRef.current = false;
    }
  }, []);

  // First visit, or ?tour=1.
  useEffect(() => {
    if (forced) {
      setPostTourSuppressed(false);
      void start("url");
      return;
    }
    if (suppressed) setPostTourSuppressed(true);
    // Automated browsers (the e2e suite) never get the automatic tour; they
    // can still open it with ?tour=1 or the "?" button.
    // ?tour=0 keeps it off, even on a first visit (and leaves it unseen).
    if (suppressed || isPostTourSuppressed() || hasSeenPostTour() || navigator.webdriver) return;
    void start("auto");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [postId]);

  useEffect(() => onPostTourReplay(() => void start("replay")), [start]);

  // Hover tooltips and the topic picker would float above the tour (step 3
  // hovers a real phrase); hide them while it is open.
  // A hands-on step shows them again: the reader is the one hovering.
  useEffect(() => {
    if (!open) return;
    document.documentElement.dataset.postTour = target?.interactive ? "interactive" : "open";
    // Lets a step style the page (step "topic-filter" underlines the phrases).
    document.documentElement.dataset.postTourStep = step?.id ?? "";
  }, [open, target, step]);
  useEffect(() => {
    if (!open) return;
    return () => {
      delete document.documentElement.dataset.postTour;
      delete document.documentElement.dataset.postTourStep;
    };
  }, [open]);

  // Leaving the page mid-tour still records the run.
  const finishRef = useRef(finish);
  finishRef.current = finish;
  useEffect(() => () => {
    if (runRef.current) finishRef.current("abandoned");
  }, []);

  // Enter the current step: let it prepare the page, then light its target.
  useEffect(() => {
    if (!step) return;
    const controller = new AbortController();
    targetRef.current?.cleanup?.();
    targetRef.current = null;
    setTarget(null);
    // Deferred so a mount-unmount-mount (StrictMode, fast Next clicks) never
    // runs two steps' page changes at once: step 3's hover search clears the
    // hover of any other run.
    const timer = setTimeout(() => {
      void step.enter(controller.signal).then((next) => {
        if (controller.signal.aborted) {
          next?.cleanup?.();
          return;
        }
        targetRef.current = next;
        setTarget(next);
      });
    }, 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [step]);

  // Track the lit elements every frame: the page can still settle or reflow.
  useEffect(() => {
    if (!open) return;
    let frame = 0;
    let previous: Layout = { holes: [], rings: [], link: null, anchor: null, hint: null };
    const measure = () => {
      const lit = target?.lit.map((item) => union(
        resolveLit(item).map((el) => visibleBox(el)).filter((b): b is Box => !!b),
      )) ?? [];
      const anchorBox = target?.anchor !== undefined && lit[target.anchor] ? pad(lit[target.anchor] as Box) : null;
      const holes = lit.filter((b): b is Box => !!b).map((b) => pad(b));
      holesRef.current = holes;
      const rings = (target?.ringed ?? [])
        .flatMap((item) => resolveLit(item))
        .map((el) => visibleBox(el))
        .filter((b): b is Box => !!b)
        .map((b) => pad(b, target?.interactive ? 5 : 3));
      const link = target?.link && holes.length >= 2 ? [holes[0], holes[1]] as [Box, Box] : null;
      const hint = target?.hint?.() ?? null;
      const next: Layout = { holes, rings, link, anchor: anchorBox, hint };
      if (!sameLayout(previous, next)) {
        previous = next;
        setLayout(next);
      }
      frame = requestAnimationFrame(measure);
    };
    measure();
    return () => cancelAnimationFrame(frame);
  }, [open, target]);

  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const { width, height } = card.getBoundingClientRect();
    if (Math.abs(width - cardSize.w) > 1 || Math.abs(height - cardSize.h) > 1) {
      setCardSize({ w: width, h: height });
    }
  }, [open, index, cardSize.w, cardSize.h]);

  useEffect(() => {
    if (target) nextRef.current?.focus({ preventScroll: true });
  }, [target]);

  // While the tour is up the page itself doesn't scroll: scrolling the feed
  // column would freeze the related panel and move the lit areas. Outside a hands-on step the page
  // doesn't see the pointer either (the focus post drops a hover on any
  // outside pointermove, which would end step 3's search).
  useEffect(() => {
    const overlay = overlayRef.current;
    if (!open || !overlay) return;
    // Over a hands-on step's lit area scrolling works as usual.
    const inHole = (x: number, y: number) => !!targetRef.current?.interactive
      && holesRef.current.some((h) => x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h);
    // The related panel scrolls in every step, wherever the pointer is over
    // it. The dim layer and the tour card sit on top of it and would swallow
    // the gesture, so it is passed on by hand.
    const asideAt = (x: number, y: number): HTMLElement | null => {
      const scroller = q(".aside-scroll");
      const box = scroller && visibleBox(scroller);
      return box && x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h ? scroller : null;
    };
    let touchY: number | null = null;
    const onTouchStart = (event: TouchEvent) => {
      touchY = event.touches[0]?.clientY ?? null;
    };
    const block = (event: Event) => {
      const wheel = event instanceof WheelEvent ? event : null;
      const point = wheel ?? (event as TouchEvent).touches[0];
      if (point && inHole(point.clientX, point.clientY)) return;
      event.preventDefault();
      if (!point) return;
      let dy = 0;
      if (wheel) {
        // Pinch-zoom arrives as ctrl+wheel. Firefox can report lines, not px.
        if (!wheel.ctrlKey) dy = wheel.deltaY * (wheel.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1);
      } else {
        dy = (touchY ?? point.clientY) - point.clientY;
        touchY = point.clientY;
      }
      const scroller = dy !== 0 ? asideAt(point.clientX, point.clientY) : null;
      if (scroller) scroller.scrollTop += dy;
    };
    const contain = (event: Event) => {
      if (!targetRef.current?.interactive) event.stopPropagation();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        finishRef.current("skipped", "escape");
        return;
      }
      const onButton = event.target instanceof HTMLButtonElement;
      if (["PageDown", "PageUp", "ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)
        || (event.key === " " && !onButton)) {
        event.preventDefault();
      }
    };
    window.addEventListener("wheel", block, { passive: false, capture: true });
    window.addEventListener("touchstart", onTouchStart, { passive: true, capture: true });
    window.addEventListener("touchmove", block, { passive: false, capture: true });
    window.addEventListener("keydown", onKey, true);
    overlay.addEventListener("pointermove", contain);
    return () => {
      window.removeEventListener("wheel", block, { capture: true });
      window.removeEventListener("touchstart", onTouchStart, { capture: true });
      window.removeEventListener("touchmove", block, { capture: true });
      window.removeEventListener("keydown", onKey, true);
      overlay.removeEventListener("pointermove", contain);
    };
  }, [open]);

  const advance = () => {
    if (!steps) return;
    if (index >= steps.length - 1) {
      finish("completed");
      return;
    }
    closeStepTiming();
    setIndex(index + 1);
  };

  // Back re-enters the previous step from scratch (its try-it state resets);
  // the log records the revisit as another visit.
  const goBack = () => {
    if (!steps || index === 0) return;
    closeStepTiming();
    setIndex(index - 1);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Tab" && cardRef.current) {
      const focusable = qa("button", cardRef.current);
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    }
  };

  if (!open || !steps || !step || typeof document === "undefined") return null;

  const isLast = index === steps.length - 1;
  const focusBox = layout.anchor ?? union(layout.holes);
  // The dim layer takes the pointer except over a hands-on step's lit areas.
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const hitPath = `M0 0H${vw}V${vh}H0Z` + (target?.interactive
    ? layout.holes.map((h) => `M${h.x} ${h.y}h${h.w}v${h.h}h${-h.w}Z`).join("")
    : "");
  const cardPos = placeCard(focusBox, cardSize);
  const titleId = `post-tour-title-${step.id}`;

  return createPortal(
    <div
      ref={overlayRef}
      className={classes.overlay}
      data-testid="post-tour"
      data-tour-step={step.id}
      onKeyDown={onKeyDown}
    >
      <svg className={classes.scrim} width="100%" height="100%" aria-hidden>
        <defs>
          <mask id="post-tour-mask">
            <rect width="100%" height="100%" fill="white" />
            {layout.holes.map((hole, i) => (
              <rect key={i} x={hole.x} y={hole.y} width={hole.w} height={hole.h} rx={10} fill="black" />
            ))}
          </mask>
        </defs>
        <rect width="100%" height="100%" className={classes.dim} mask="url(#post-tour-mask)" />
        <path d={hitPath} fillRule="evenodd" className={classes.hit} />
        {layout.holes.map((hole, i) => (
          <rect
            key={i}
            x={hole.x}
            y={hole.y}
            width={hole.w}
            height={hole.h}
            rx={10}
            className={classes.holeEdge}
            data-testid="post-tour-hole"
          />
        ))}
        {layout.link && (() => {
          const [left, right] = layout.link[0].x <= layout.link[1].x ? layout.link : [layout.link[1], layout.link[0]];
          return (
            <line
              x1={left.x + left.w}
              y1={left.y + left.h / 2}
              x2={right.x}
              y2={right.y + right.h / 2}
              className={classes.link}
            />
          );
        })()}
        {layout.rings.map((ring, i) => (
          <rect
            key={i}
            x={ring.x}
            y={ring.y}
            width={ring.w}
            height={ring.h}
            rx={8}
            className={target?.interactive ? `${classes.ring} ${classes.pulse}` : classes.ring}
            data-testid="post-tour-ring"
          />
        ))}
      </svg>

      <div
        ref={cardRef}
        className={classes.card}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="post-tour-card"
        data-ready={target ? "true" : "false"}
        style={{ left: cardPos.left, top: cardPos.top, width: CARD_WIDTH }}
      >
        <h2 id={titleId} className={classes.title}>{step.title}</h2>
        <p className={classes.text}>{step.text}</p>
        {layout.hint && (
          <p className={classes.hint} aria-live="polite" data-testid="post-tour-hint">{layout.hint}</p>
        )}
        <div className={classes.footer}>
          <span className={classes.dots} aria-label={`Step ${index + 1} of ${steps.length}`}>
            {steps.map((s, i) => (
              <span key={s.id} className={classes.dot} data-done={i <= index || undefined} />
            ))}
          </span>
          <button type="button" className={classes.skip} onClick={() => finish("skipped", "button")}>
            Skip tour
          </button>
          {index > 0 && (
            <button type="button" className={classes.back} onClick={goBack} data-testid="post-tour-back">
              Back
            </button>
          )}
          <button ref={nextRef} type="button" className={classes.next} onClick={advance} data-testid="post-tour-next">
            {isLast ? "Done" : "Next"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
