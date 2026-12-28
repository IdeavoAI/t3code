import { type IdeavoAdMessage } from "@t3tools/contracts/ideavo";
import type { AdResponse } from "@gravity-ai/react";

// Mirrors the Ideavo web chat's ad pool. Module-level so ads outlive virtualized rows remounting.

export interface AdSlot {
  readonly ad: AdResponse;
  readonly context: ReadonlyArray<IdeavoAdMessage>;
}

interface ThreadAds {
  readonly slots: ReadonlyMap<string, AdSlot>;
  // Newest first; the pool lends these to a slot whose own request came back empty
  readonly received: ReadonlyArray<AdResponse>;
}

export interface AdPoolState {
  readonly threads: ReadonlyMap<string, ThreadAds>;
  // impUrl -> the slot that took it from the pool
  readonly taken: ReadonlyMap<string, string>;
}

const EMPTY_THREAD: ThreadAds = { slots: new Map(), received: [] };
let state: AdPoolState = { threads: new Map(), taken: new Map() };
const requested = new Set<string>();
const seenImpUrls = new Set<string>();
const listeners = new Set<() => void>();

export const subscribeAdPool = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const adPoolSnapshot = () => state;

export const markAdSeen = (ad: AdResponse) => {
  if (ad.impUrl) seenImpUrls.add(ad.impUrl);
};

export const isAdSeen = (ad: AdResponse) => Boolean(ad.impUrl && seenImpUrls.has(ad.impUrl));

const slotId = (threadKey: string, slotKey: string) => `${threadKey}\0${slotKey}`;

/** The slot's ad, unless the pool lent that ad to another slot. */
export function shownAd(pool: AdPoolState, threadKey: string, slotKey: string) {
  const ad = pool.threads.get(threadKey)?.slots.get(slotKey)?.ad;
  if (!ad) return null;
  const taker = ad.impUrl ? pool.taken.get(ad.impUrl) : undefined;
  return taker === undefined || taker === slotId(threadKey, slotKey) ? ad : null;
}

function update(threadKey: string, change: (thread: ThreadAds) => ThreadAds, taken = state.taken) {
  const threads = new Map(state.threads);
  threads.set(threadKey, change(state.threads.get(threadKey) ?? EMPTY_THREAD));
  state = { threads, taken };
  listeners.forEach((listener) => listener());
}

function takeUnseenAd(threadKey: string, slotKey: string, latestImpUrl: string | undefined) {
  const ad = (state.threads.get(threadKey) ?? EMPTY_THREAD).received.find(
    (candidate) =>
      candidate.impUrl &&
      candidate.impUrl !== latestImpUrl &&
      !seenImpUrls.has(candidate.impUrl) &&
      !state.taken.has(candidate.impUrl),
  );
  if (!ad?.impUrl) return null;
  state = { ...state, taken: new Map(state.taken).set(ad.impUrl, slotId(threadKey, slotKey)) };
  return ad;
}

export interface AdRequest {
  readonly threadKey: string;
  readonly slotKey: string;
  readonly requestKey: string;
  readonly context: ReadonlyArray<IdeavoAdMessage>;
  readonly usePool: boolean;
  readonly latestSlotKey: string | null;
  readonly fetchAds: (context: ReadonlyArray<IdeavoAdMessage>) => Promise<ReadonlyArray<unknown>>;
}

/** Fetches once per request key; a slot shows the ad from whichever of its requests returned last. */
export function requestAd(request: AdRequest) {
  const { threadKey, slotKey } = request;
  const id = `${slotId(threadKey, request.requestKey)}`;
  if (requested.has(id)) return;
  requested.add(id);
  const shown = state.threads.get(threadKey)?.slots.get(slotKey)?.ad;
  // The pool never replaces an ad nobody has seen yet
  const usePool = request.usePool && (!shown || isAdSeen(shown));
  void request.fetchAds(request.context).then(
    (ads) => settle(request, usePool, (ads[0] as AdResponse | undefined) ?? null),
    () => settle(request, usePool, null),
  );
}

function settle(request: AdRequest, usePool: boolean, fetched: AdResponse | null) {
  const { threadKey, slotKey, context } = request;
  const latestImpUrl = request.latestSlotKey
    ? state.threads.get(threadKey)?.slots.get(request.latestSlotKey)?.ad.impUrl
    : undefined;
  const ad = fetched ?? (usePool ? takeUnseenAd(threadKey, slotKey, latestImpUrl) : null);
  if (!ad) return;
  update(threadKey, (thread) => ({
    slots: new Map(thread.slots).set(slotKey, { ad, context }),
    received: fetched ? [fetched, ...thread.received] : thread.received,
  }));
}
