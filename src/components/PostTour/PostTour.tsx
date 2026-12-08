"use client";

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useSearchParams } from "next/navigation";
import { TOP_NAV_HEIGHT } from "../NavBar/TopNav";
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
 * First-visit tour of a post page: five short steps, each dimming the page,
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
  /** Elements that get an extra outline inside the lit area. */
  ringed?: Element[];
  /** Draw a connector between the first two lit areas (step 3). */
  link?: boolean;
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
const CARD_WIDTH = 340;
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

/** Alpha of a related-card span's background (1 when it is opaque). */
function markAlpha(mark: Element): number {
  const match = /rgba?\(([^)]+)\)/.exec(getComputedStyle(mark).backgroundColor);
  const parts = match ? match[1].split(",") : [];
  return parts.length === 4 ? Number(parts[3]) : 1;
}

function clearFocusHover(): void {
  // The focus post clears its hover (and the aside's reverse highlight) on a
  // pointermove outside itself.
  document.body.dispatchEvent(new PointerEvent("pointermove", { bubbles: true }));
}

const focusMarks = () => qa('[data-focus-compact] mark[data-range-ids]');
const asideMarks = () => qa('[data-testid="col-aside"] [data-related-card] mark[data-range-id]');

/** While a focus span is hovered, the related panel dims every span it does
 *  not link to (alpha 0.18) and brightens the ones it does (opaque). Wait for
 *  that render, then return the brightened spans (empty if none). */
async function waitForReverseHighlight(timeoutMs = 2500): Promise<HTMLElement[]> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    await nextFrame();
    if (asideMarks().some((m) => markAlpha(m) < 0.5)) {
      // Spans fade over 200ms (RelatedStacks' background transition); read
      // them once they have settled.
      await wait(260);
      return asideMarks().filter((m) => markAlpha(m) > 0.95);
    }
  }
  return [];
}

function hoverMark(mark: HTMLElement): void {
  const rect = mark.getBoundingClientRect();
  mark.dispatchEvent(new MouseEvent("mouseover", {
    bubbles: true,
    clientX: rect.left + Math.min(rect.width / 2, 12),
    clientY: rect.top + rect.height / 2,
  }));
}

/** Stable lookups: the hover re-renders spans, which can swap the elements. */
function focusMarkLookup(mark: HTMLElement): Lit {
  // The whole phrase: neighbouring spans that carry one of its ranges (a
  // phrase is split wherever another topic overlaps it).
  const ids = new Set((mark.dataset.rangeIds ?? "").split(" ").filter(Boolean));
  const start = Number(mark.dataset.fs);
  return () => {
    const marks = focusMarks();
    const at = marks.findIndex((m) => Number(m.dataset.fs) === start);
    if (at < 0) return mark.isConnected ? [mark] : [];
    const shares = (m: HTMLElement) => (m.dataset.rangeIds ?? "").split(" ").some((id) => ids.has(id));
    let first = at;
    let last = at;
    while (first > 0 && shares(marks[first - 1])) first -= 1;
    while (last < marks.length - 1 && shares(marks[last + 1])) last += 1;
    return marks.slice(first, last + 1);
  };
}

function asideMarkLookup(mark: HTMLElement): Lit {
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

/** Hover a real focus-post highlight and find the related-panel span it lights. */
async function findHighlightPair(signal: AbortSignal): Promise<Target | null> {
  // Single-topic phrases only: hovering a multi-topic one opens a picker.
  const candidates = focusMarks()
    .filter((mark) => !/^Choose/.test(mark.getAttribute("aria-label") ?? ""))
    .filter((mark) => visibleBox(mark))
    // Dedupe by range set: adjacent marks of one phrase light the same spans.
    .filter((mark, i, all) => all.findIndex((m) => m.dataset.rangeIds === mark.dataset.rangeIds) === i)
    .slice(0, 4);
  let offscreen: { focus: HTMLElement; aside: HTMLElement } | null = null;
  for (const mark of candidates) {
    hoverMark(mark);
    const lit = await waitForReverseHighlight();
    if (signal.aborted) {
      clearFocusHover();
      return null;
    }
    const shown = lit.find((m) => visibleBox(m));
    if (shown) {
      return { lit: [focusMarkLookup(mark), asideMarkLookup(shown)], link: true, cleanup: clearFocusHover };
    }
    if (!offscreen && lit[0]) offscreen = { focus: mark, aside: lit[0] };
    clearFocusHover();
    await nextFrame();
  }
  if (offscreen) {
    const { focus, aside } = offscreen;
    revealInAside(aside.closest("[data-related-card]") ?? aside);
    hoverMark(focus);
    await waitForReverseHighlight();
    if (signal.aborted) {
      clearFocusHover();
      return null;
    }
    return { lit: [focusMarkLookup(focus), asideMarkLookup(aside)], link: true, cleanup: clearFocusHover };
  }
  // No linked span found: light a phrase on its own rather than a false pair.
  const first = candidates[0];
  return first ? { lit: [first] } : null;
}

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
    text: "Hover a highlight to see where the idea appears on the other side. Click it to see every post on that point.",
    available: () => focusMarks().length > 0 && asideMarks().length > 0,
    enter: findHighlightPair,
  },
  {
    id: "categories",
    title: "Filter by type of contribution",
    text: "Pick Disagree, Evidence and so on to show only those posts. One category at a time. Press × to see everything again.",
    available: () => !!q('[data-tour="category-chips"]'),
    enter: async () => {
      const chips = q('[data-tour="category-chips"]');
      return chips ? { lit: [chips] } : null;
    },
  },
  {
    id: "ai-modified",
    title: "Wording adjusted by AI",
    text: "This excerpt was lightly edited so it reads clearly out of its original thread. Hover the label to see the author's original words.",
    available: () => qa('[data-testid="col-aside"] .ai-edit-badge').length > 0,
    enter: async () => {
      const badges = qa('[data-testid="col-aside"] .ai-edit-badge');
      let badge = badges.find((b) => visibleBox(b));
      if (!badge && badges[0]) {
        badge = badges[0];
        revealInAside(badge.closest("[data-related-card]") ?? badge);
        await nextFrame();
      }
      if (!badge) return null;
      const card = badge.closest("[data-related-card]") ?? badge;
      return { lit: [card], ringed: [badge] };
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

type Layout = { holes: Hole[]; rings: Box[]; link: [Box, Box] | null };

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
  const [layout, setLayout] = useState<Layout>({ holes: [], rings: [], link: null });
  const [cardSize, setCardSize] = useState({ w: CARD_WIDTH, h: 180 });
  const runRef = useRef<Run | null>(null);
  const targetRef = useRef<Target | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const nextRef = useRef<HTMLButtonElement | null>(null);
  const startingRef = useRef(false);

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
  useEffect(() => {
    if (!open) return;
    document.documentElement.dataset.postTour = "open";
    return () => {
      delete document.documentElement.dataset.postTour;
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
    let previous: Layout = { holes: [], rings: [], link: null };
    const measure = () => {
      const lit = target?.lit.map((item) => union(
        resolveLit(item).map((el) => visibleBox(el)).filter((b): b is Box => !!b),
      )) ?? [];
      const holes = lit.filter((b): b is Box => !!b).map((b) => pad(b));
      const rings = (target?.ringed ?? [])
        .map((el) => visibleBox(el))
        .filter((b): b is Box => !!b)
        .map((b) => pad(b, 3));
      const link = target?.link && holes.length >= 2 ? [holes[0], holes[1]] as [Box, Box] : null;
      const next: Layout = { holes, rings, link };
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

  // While the tour is up the page doesn't scroll or see the pointer: scrolling
  // would freeze the related panel, and the focus post drops the step-3 hover
  // on any outside pointermove.
  useEffect(() => {
    const overlay = overlayRef.current;
    if (!open || !overlay) return;
    const block = (event: Event) => event.preventDefault();
    const contain = (event: Event) => event.stopPropagation();
    overlay.addEventListener("wheel", block, { passive: false });
    overlay.addEventListener("touchmove", block, { passive: false });
    overlay.addEventListener("pointermove", contain);
    return () => {
      overlay.removeEventListener("wheel", block);
      overlay.removeEventListener("touchmove", block);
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

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      finish("skipped", "escape");
      return;
    }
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
      return;
    }
    // Keep scroll keys from moving the page under the tour.
    if ([" ", "PageDown", "PageUp", "ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)
      && !(event.target instanceof HTMLButtonElement && (event.key === " "))) {
      event.preventDefault();
    }
  };

  if (!open || !steps || !step || typeof document === "undefined") return null;

  const isLast = index === steps.length - 1;
  const focusBox = union(layout.holes);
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
        {layout.link && (
          <line
            x1={layout.link[0].x + layout.link[0].w}
            y1={layout.link[0].y + layout.link[0].h / 2}
            x2={layout.link[1].x}
            y2={layout.link[1].y + layout.link[1].h / 2}
            className={classes.link}
          />
        )}
        {layout.rings.map((ring, i) => (
          <rect key={i} x={ring.x} y={ring.y} width={ring.w} height={ring.h} rx={8} className={classes.ring} />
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
        <div className={classes.footer}>
          <span className={classes.dots} aria-label={`Step ${index + 1} of ${steps.length}`}>
            {steps.map((s, i) => (
              <span key={s.id} className={classes.dot} data-done={i <= index || undefined} />
            ))}
          </span>
          <button type="button" className={classes.skip} onClick={() => finish("skipped", "button")}>
            Skip tour
          </button>
          <button ref={nextRef} type="button" className={classes.next} onClick={advance} data-testid="post-tour-next">
            {isLast ? "Done" : "Next"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
