"use client";

import { currentSessionId } from "./sessionAnalytics";

/** Set once the post-page tour has started in this browser (per participant). */
export const POST_TOUR_SEEN_KEY = "crossweave:postTourSeen:v1";
/** Local study log of every tour run: steps shown, time per step, outcome. */
export const POST_TOUR_LOG_KEY = "crossweave:postTourLog:v1";
/** `?tour=1` on a post page starts the tour even when it was seen before;
 *  `?tour=0` on any page stops the automatic start, even on a first visit. */
export const POST_TOUR_URL_PARAM = "tour";

const REPLAY_EVENT = "crossweave:post-tour-replay";
const MAX_LOG_ENTRIES = 200;

export type PostTourTrigger = "auto" | "url" | "replay";
export type PostTourOutcome = "completed" | "skipped" | "abandoned";

export interface PostTourStepTiming {
  id: string;
  /** Milliseconds the step was on screen. */
  ms: number;
}

export interface PostTourRun {
  sessionId: string;
  postId: string;
  trigger: PostTourTrigger;
  startedAt: string;
  endedAt: string;
  /** Step ids that had a target on this page, in order. */
  stepsAvailable: string[];
  /** Every step visit, in order. Back re-visits a step, so an id can repeat. */
  steps: PostTourStepTiming[];
  outcome: PostTourOutcome;
  /** Step on screen when the participant skipped or left. */
  endedAtStep: string | null;
  /** How a skip happened. */
  skipMethod?: "button" | "escape";
  totalMs: number;
}

const SUPPRESS_KEY = "crossweave:postTourSuppressed";

/** `?tour=0` holds for the rest of the tab session: the app drops unknown
 *  query params on its next URL write, so the next post would otherwise start
 *  the tour. `?tour=1` lifts it. */
export function setPostTourSuppressed(suppressed: boolean): void {
  try {
    if (suppressed) sessionStorage.setItem(SUPPRESS_KEY, "1");
    else sessionStorage.removeItem(SUPPRESS_KEY);
  } catch {
    // sessionStorage unavailable: the param still covers this page.
  }
}

/** Remember a `?tour=0` in the current URL. The shell calls this on load, so a
 *  link to a feed keeps the tour off the posts opened from it. */
export function suppressPostTourFromUrl(): void {
  const params = new URLSearchParams(window.location.search);
  if (params.get(POST_TOUR_URL_PARAM) === "0") setPostTourSuppressed(true);
}

export function isPostTourSuppressed(): boolean {
  try {
    return sessionStorage.getItem(SUPPRESS_KEY) === "1";
  } catch {
    return false;
  }
}

export function hasSeenPostTour(): boolean {
  try {
    return localStorage.getItem(POST_TOUR_SEEN_KEY) === "1";
  } catch {
    return false;
  }
}

export function markPostTourSeen(): void {
  try {
    localStorage.setItem(POST_TOUR_SEEN_KEY, "1");
  } catch {
    // Private mode / quota: the tour may show again, which is harmless.
  }
}

function readLog(): PostTourRun[] {
  try {
    const raw = localStorage.getItem(POST_TOUR_LOG_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function recordPostTourRun(run: Omit<PostTourRun, "sessionId">): void {
  const entry: PostTourRun = { sessionId: currentSessionId(), ...run };
  const next = [...readLog(), entry].slice(-MAX_LOG_ENTRIES);
  try {
    localStorage.setItem(POST_TOUR_LOG_KEY, JSON.stringify(next));
  } catch {
    // Logging must never break the page.
  }
}

/** Read-only export seam for study collection (mirrors getSessionTrails). */
export function getPostTourLog(): PostTourRun[] {
  if (typeof window === "undefined") return [];
  return readLog();
}

/** Ask the mounted post page to replay the tour (the nav's "?" button). */
export function requestPostTourReplay(): void {
  window.dispatchEvent(new Event(REPLAY_EVENT));
}

export function onPostTourReplay(listener: () => void): () => void {
  window.addEventListener(REPLAY_EVENT, listener);
  return () => window.removeEventListener(REPLAY_EVENT, listener);
}

/** Post detail pages that mount the tour (the demo corpora, not legacy /posts). */
export function isTourPostPath(pathname: string | null): boolean {
  return !!pathname && /^\/[^/]+\/posts\/[^/]+/.test(pathname);
}
