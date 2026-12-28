import { getIdeavoAds } from "@t3tools/client-runtime/ideavo";
import { type EnvironmentId, type RunId } from "@t3tools/contracts/baseSchemas";
import { IDEAVO_PROVIDER_INSTANCE_ID, type IdeavoAdMessage } from "@t3tools/contracts/ideavo";
import { type OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { gravityContext } from "@gravity-ai/api";
import {
  type AdResponse,
  GravityAd,
  type GravityAdSlotProps,
  type GravityAdVariant,
} from "@gravity-ai/react";
import * as Option from "effect/Option";
import { useGT } from "gt-react";
import {
  createContext,
  type ReactNode,
  use,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { useOwnerWindow } from "~/lib/ownerWindow";
import { cn } from "~/lib/utils";
import type { TimelineEntry } from "../../session-logic";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { usePreparedConnection } from "../../state/session";
import {
  adPoolSnapshot,
  isAdSeen,
  markAdSeen,
  requestAd,
  shownAd,
  subscribeAdPool,
} from "./ideavoAdPool";
import type { TimelineRow } from "./timelineRowContext";

// Matches the Ideavo web chat: context size, refresh cadence and the SDK's in-view threshold.
const MAX_AD_CONTEXT_MESSAGES = 12;
const AD_REFRESH_INTERVAL = 60_000;
const IN_VIEW_RATIO = 0.5;
const PLACEMENT_ID = "core-chat";

interface AdTurn {
  // The user message that opened the turn; its slot keeps this key as the reply grows
  readonly key: string;
  readonly anchorId: string | null;
  readonly replyId: string | null;
  readonly turnContext: ReadonlyArray<IdeavoAdMessage>;
  readonly replyContext: ReadonlyArray<IdeavoAdMessage> | null;
  readonly live: boolean;
}

type AdRun = Pick<OrchestrationV2Run, "id" | "providerInstanceId">;

// Only Ideavo's own turns reach the ad service; a message with no run yet is the send in flight,
// which counts only when the composer sends it to Ideavo
function adTurns(
  entries: ReadonlyArray<TimelineEntry>,
  runs: ReadonlyArray<AdRun>,
  responding: boolean,
  sendsToIdeavo: boolean,
) {
  const providerByRun = new Map(runs.map((run) => [run.id, run.providerInstanceId] as const));
  const ranOnIdeavo = (runId: RunId | null) =>
    runId === null ? sendsToIdeavo : providerByRun.get(runId) === IDEAVO_PROVIDER_INSTANCE_ID;
  const history: IdeavoAdMessage[] = [];
  const turns: Array<Omit<AdTurn, "anchorId" | "live">> = [];
  let current: number | null = null;
  let lastUserId: string | null = null;
  for (const entry of entries) {
    if (entry.kind !== "message") continue;
    const { id, role, text, streaming, runId } = entry.message;
    const content = text.trim();
    if (role === "user") {
      lastUserId = id;
      current = null;
      if (!ranOnIdeavo(runId)) continue;
      if (content) history.push({ role, content });
      current = turns.length;
      turns.push({
        key: id,
        replyId: null,
        turnContext: content ? history.slice(-MAX_AD_CONTEXT_MESSAGES) : [],
        replyContext: null,
      });
    } else if (role === "assistant" && current !== null && runId !== null && ranOnIdeavo(runId)) {
      if (!streaming && content) history.push({ role, content });
      turns[current] = {
        ...turns[current]!,
        replyId: id,
        replyContext: streaming || !content ? null : history.slice(-MAX_AD_CONTEXT_MESSAGES),
      };
    }
  }
  return turns.map((turn): AdTurn => {
    const live = responding && turn.key === lastUserId;
    // No reply after the run (error or abort): the ad stays under the user message
    return { ...turn, live, anchorId: turn.replyId ?? (live ? null : turn.key) };
  });
}

interface IdeavoAds {
  readonly threadKey: string;
  readonly byAnchor: ReadonlyMap<string, AdTurn>;
  readonly latestKey: string | null;
  readonly liveTurn: AdTurn | null;
  readonly fetchAds: (context: ReadonlyArray<IdeavoAdMessage>) => Promise<ReadonlyArray<unknown>>;
}

const IdeavoAdsContext = createContext<IdeavoAds | null>(null);

function request(
  ads: IdeavoAds,
  turn: AdTurn,
  kind: "turn" | "reply" | "refresh",
  context = turn.replyContext ?? turn.turnContext,
) {
  if (context.length === 0) return;
  requestAd({
    threadKey: ads.threadKey,
    slotKey: turn.key,
    requestKey:
      kind === "turn"
        ? `turn:${turn.key}`
        : kind === "reply"
          ? `reply:${turn.replyId}`
          : `refresh:${turn.key}:${Date.now()}`,
    context,
    usePool: kind === "turn" || turn.key === ads.latestKey,
    latestSlotKey: ads.latestKey,
    fetchAds: ads.fetchAds,
  });
}

/** Gives the timeline's rows Gravity ads under each reply, as the Ideavo web chat does. */
export function IdeavoAdsProvider(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly responding: boolean;
  readonly runs: ReadonlyArray<AdRun>;
  readonly sendsToIdeavo: boolean;
  readonly entries: ReadonlyArray<TimelineEntry>;
  readonly children: ReactNode;
}) {
  const prepared = Option.getOrNull(usePreparedConnection(props.environmentId));
  const turns = adTurns(props.entries, props.runs, props.responding, props.sendsToIdeavo);
  const latest = turns.at(-1) ?? null;
  const ads: IdeavoAds | null =
    prepared === null
      ? null
      : {
          threadKey: `${props.environmentId}:${props.threadId}`,
          byAnchor: new Map(
            turns.flatMap((turn) =>
              turn.anchorId === null ? [] : [[turn.anchorId, turn] as const],
            ),
          ),
          latestKey: latest?.key ?? null,
          liveTurn: latest?.live ? latest : null,
          fetchAds: (context) => {
            const [first, ...rest] = context;
            if (!first) return Promise.resolve([]);
            const gravity = gravityContext({ sessionId: props.threadId, user: { userId: "core" } });
            return runEnvironmentSpeech(
              getIdeavoAds(prepared, {
                messages: [first, ...rest],
                gravityContext: { ...gravity },
              }),
            ).then(({ ads }) => ads);
          },
        };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the Ideavo service for an ad as soon as a turn is sent, so it is ready under the reply while it streams
  useEffect(() => {
    if (ads && latest?.live) request(ads, latest, "turn", latest.turnContext);
  });

  return <IdeavoAdsContext value={ads}>{props.children}</IdeavoAdsContext>;
}

/** The ad slot for a settled turn's row: under the reply, after its meta when that is its own row. */
export function IdeavoTimelineAd({ row }: { readonly row: TimelineRow }) {
  const ads = use(IdeavoAdsContext);
  if (ads === null || (row.kind !== "message" && row.kind !== "assistant-meta")) return null;
  const turn = ads.byAnchor.get(row.message.id);
  if (turn === undefined || turn.live) return null;
  // A reply without inline meta has it in a later row, which hosts the ad
  if (row.kind === "message" && row.message.role === "assistant" && !row.showAssistantMeta) {
    return null;
  }
  return <IdeavoAdSlot ads={ads} turn={turn} />;
}

/** The running turn's ad, kept after its last row while new work arrives under the reply. */
export function IdeavoLiveAd() {
  const ads = use(IdeavoAdsContext);
  const turn = ads?.liveTurn ?? null;
  if (ads === null || turn === null || turn.replyId === null) return null;
  return (
    <div className="messages-timeline-row-frame">
      <div className="chat-content-lane">
        <IdeavoAdSlot ads={ads} turn={turn} />
      </div>
    </div>
  );
}

function IdeavoAdSlot({ ads, turn }: { readonly ads: IdeavoAds; readonly turn: AdTurn }) {
  const pool = useSyncExternalStore(subscribeAdPool, adPoolSnapshot);
  const ad = shownAd(pool, ads.threadKey, turn.key);
  const isLatest = turn.key === ads.latestKey;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches this reply's ad from the Ideavo service once its row renders
  useEffect(() => {
    if (turn.replyId === null) request(ads, turn, "turn", turn.turnContext);
    else if (!turn.live && turn.replyContext) request(ads, turn, "reply");
  }, [ads, turn]);

  if (ad === null) return null;
  const slotContext = pool.threads.get(ads.threadKey)?.slots.get(turn.key)?.context ?? [];
  return (
    <ChatGravityAd
      ad={ad}
      isLatest={isLatest}
      {...(isLatest ? { onRefresh: () => request(ads, turn, "refresh") } : {})}
      onClick={() => request(ads, turn, "refresh", slotContext)}
    />
  );
}

// SDK styles are inline, so overriding a property it already sets needs `!`
const VARIANT_CLASSES: Partial<Record<string, { root: string; slots: GravityAdSlotProps }>> = {
  divider: {
    root: "bg-transparent!",
    // Divider's CTA is a text link; the theme gives every CTA a button fill
    slots: { cta: { className: "bg-transparent! text-primary!" } },
  },
  banner: {
    root: "px-3.5! py-2.5!",
    slots: {
      title: { className: "truncate" },
      text: { className: "line-clamp-2" },
      cta: { className: "px-3! py-[5px]! whitespace-nowrap" },
    },
  },
};

const SLOT_STYLES: GravityAdSlotProps = {
  container: {
    style: {
      width: "100%",
      maxWidth: "100%",
      background: "var(--card)",
      color: "var(--foreground)",
    },
  },
  brand: { style: { color: "color-mix(in srgb, var(--foreground) 80%, transparent)" } },
  label: { style: { background: "var(--muted)", color: "var(--muted-foreground)" } },
  title: { style: { color: "var(--foreground)" } },
  text: { style: { color: "var(--muted-foreground)" } },
  cta: { style: { background: "var(--foreground)", color: "var(--background)" } },
  contextHeader: { style: { color: "var(--muted-foreground)" } },
};

function withSlotClasses(classes: GravityAdSlotProps): GravityAdSlotProps {
  const merged: Record<string, { style?: object; className?: string }> = { ...SLOT_STYLES };
  for (const [slot, value] of Object.entries(classes)) {
    merged[slot] = { ...merged[slot], className: cn(merged[slot]?.className, value?.className) };
  }
  return merged as GravityAdSlotProps;
}

function ChatGravityAd(props: {
  readonly ad: AdResponse;
  readonly isLatest: boolean;
  readonly onRefresh?: () => void;
  readonly onClick: () => void;
}) {
  const gt = useGT();
  const { slotRef, onImpression } = useAdRotation(props.ad, props.onRefresh);
  const variant =
    (props.ad.variant as GravityAdVariant | undefined) ?? (props.isLatest ? "banner" : "divider");
  const tweaks = VARIANT_CLASSES[variant];
  return (
    <div className="px-1 pt-3">
      <div ref={slotRef} className="max-w-2xl" data-gravity-slot={PLACEMENT_ID}>
        <GravityAd
          ad={props.ad}
          variant={variant}
          onImpression={onImpression}
          onClickTracked={props.onClick}
          className={cn("border-border! [&>svg]:hidden", tweaks?.root)}
          labelText={gt`Ad`}
          slotProps={withSlotClasses(tweaks?.slots ?? {})}
        />
      </div>
    </div>
  );
}

// After the ad's impression, refreshes every interval while it is in view and the tab is visible
function useAdRotation(ad: AdResponse, onRefresh: (() => void) | undefined) {
  const view = useOwnerWindow();
  const slotRef = useRef<HTMLDivElement>(null);
  const [seenImpUrl, setSeenImpUrl] = useState<string>();
  const refresh = useEffectEvent(() => onRefresh?.());
  // A remounted row's ad keeps rotating; the SDK does not report the same impression twice
  const canRefresh = Boolean(onRefresh && ad.impUrl && (seenImpUrl === ad.impUrl || isAdSeen(ad)));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- times the ad's refresh against its visibility on screen and the tab's
  useEffect(() => {
    const element = slotRef.current;
    if (!canRefresh || !element) return;
    let due = false;
    let inView = false;
    let timer: ReturnType<typeof setTimeout>;
    const arm = () => {
      due = false;
      timer = setTimeout(() => {
        due = true;
        refreshIfDue();
      }, AD_REFRESH_INTERVAL);
    };
    const refreshIfDue = () => {
      if (!due || !inView || view.document.visibilityState !== "visible") return;
      refresh();
      // The ad stays when no new one comes back, so keep the timer going
      arm();
    };
    const observer = new IntersectionObserver(
      ([entry]) => {
        inView = Boolean(entry?.isIntersecting) && (entry?.intersectionRatio ?? 0) >= IN_VIEW_RATIO;
        refreshIfDue();
      },
      { threshold: [0, IN_VIEW_RATIO] },
    );
    observer.observe(element);
    view.document.addEventListener("visibilitychange", refreshIfDue);
    arm();
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      view.document.removeEventListener("visibilitychange", refreshIfDue);
    };
  }, [canRefresh, view]);

  const onImpression = () => {
    markAdSeen(ad);
    setSeenImpUrl(ad.impUrl);
  };
  return { slotRef, onImpression };
}
