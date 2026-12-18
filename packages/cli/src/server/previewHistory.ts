import { basename } from "node:path";
import { terminalText } from "@hyperframes/core";
import {
  HISTORY_HELD_ELSEWHERE,
  createHeldHistory,
  liveHolder,
  namesLiveOwner,
  recordedHistoryDir,
  type HeldHistory,
  type HistoryHeldElsewhere,
  type HistoryState,
  type ProjectHistory,
  type ReleaseBlocker,
} from "@hyperframes/studio-server";
import { createWaitingFile } from "./historyWaitingFile.js";
import { createWriteGate, type WriteGate } from "./writeGate.js";

const DRAIN_MS = 5_000;
const ANSWER_WITHIN_MS = 7_000;
const RESERVED_MS = 15_000;
const CLOSE_RETRY_MS = 200;

interface PreviewHistoryOptions {
  projectDir: string;
  historyRoot: string;
  ownerUrl: () => string | undefined;
}

type Away = { why: "held" } | { why: "handed_over"; until: number; sawHolder: boolean };

export type ReleaseAnswer =
  | { outcome: "released"; reservedMs: number }
  | { outcome: "releasing" }
  | { outcome: "busy"; reason: ReleaseBlocker | "requests" | "opening" }
  | { outcome: "not_holder"; reclaims: boolean };

export interface PreviewHistory {
  get(): Promise<ProjectHistory | HistoryHeldElsewhere | null>;
  state(): Promise<HistoryState | null>;
  beginWrite: WriteGate["begin"];
  noteChange(path: string): void;
  /** `onAway` runs when this preview stops keeping the history; the returned call closes the tab. */
  tabOpened(onAway: () => void): () => void;
  /** For a caller already proven to be this user. */
  release(ask: { historyId: string; holderPid: number }): Promise<ReleaseAnswer>;
  close(): Promise<void>;
}

const OPENING = Promise.resolve("opening" as const);

function settledBy(deadline: number, done: Promise<boolean>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<boolean>((settle) => {
    timer = setTimeout(settle, Math.max(0, deadline - performance.now()), false);
  });
  return Promise.race([done, late]).finally(() => clearTimeout(timer));
}

/** A failed open stays off for this run; one another process was holding is tried again on the next request. */
export function createPreviewHistory(options: PreviewHistoryOptions): PreviewHistory {
  const { projectDir, historyRoot, ownerUrl } = options;
  const gate = createWriteGate();
  const tabs = new Set<() => void>();
  let away: Away | null = null;
  let stopped = false;
  let closing: Promise<void> | null = null;
  let handover: { historyId: string; answer: Promise<ReleaseAnswer> } | null = null;

  const historyHome = () => recordedHistoryDir(projectDir, historyRoot).catch(() => null);
  const waits = () => away !== null && tabs.size > 0 && !stopped;
  const waitingFile = createWaitingFile(async () => {
    const home = waits() ? await historyHome() : null;
    const url = ownerUrl();
    return home && url ? { historyHome: home, url } : null;
  });
  const setAway = (next: Away | null) => {
    const left = !away && next;
    away = next;
    if (left) for (const tell of tabs) tell();
    void waitingFile.update();
  };

  const inner: HeldHistory = createHeldHistory({ projectDir, historyRoot, ownerUrl });

  const holderNow = async () => {
    const home = await historyHome();
    const pid = home ? await liveHolder(home).catch(() => null) : null;
    return pid === process.pid ? null : pid;
  };
  /** True while the history is not ours to open: handed over and not yet taken and given back, or held by a live process. */
  const keepsOff = async () => {
    if (!away) return false;
    const pid = await holderNow();
    if (away.why === "handed_over" && performance.now() < away.until) {
      if (pid !== null) away.sawHolder = true;
      else if (away.sawHolder) {
        setAway({ why: "held" });
        return false;
      }
      return true;
    }
    return pid !== null;
  };

  const settledOrBlocked = async (
    history: ProjectHistory,
    deadline: number,
  ): Promise<ReleaseBlocker | "requests" | null> => {
    for (;;) {
      const blocker = history.releaseBlocker();
      if (blocker) return blocker;
      const flushed = history.flush().then(
        () => true,
        () => false,
      );
      if (!(await settledBy(deadline, flushed))) return "requests";
      if (gate.quiet()) return null;
      if (!(await gate.quietBy(deadline))) return "requests";
    }
  };

  const closeForAnother = async (history: ProjectHistory) => {
    inner.forget();
    setAway({ why: "handed_over", until: Number.POSITIVE_INFINITY, sawHolder: false });
    for (;;) {
      try {
        await history.close();
        break;
      } catch (error) {
        console.warn(
          `[studio] Project history closed with an error: ${terminalText(String(error))}`,
        );
        const home = await historyHome();
        if (stopped || !home || !(await namesLiveOwner(home, process.pid))) break;
        await new Promise((retry) => setTimeout(retry, CLOSE_RETRY_MS));
      }
    }
    setAway({ why: "handed_over", until: performance.now() + RESERVED_MS, sawHolder: false });
    closing = null;
  };

  const handOver = async (history: ProjectHistory): Promise<ReleaseAnswer> => {
    const asked = performance.now();
    const opened = inner.peek();
    const openGate = await gate.shutOnceQuiet(asked + DRAIN_MS);
    if (!openGate) return { outcome: "busy", reason: "requests" };
    try {
      const unsettled = await settledOrBlocked(history, asked + DRAIN_MS);
      if (inner.peek() !== opened) return { outcome: "busy", reason: "opening" };
      if (unsettled) return { outcome: "busy", reason: unsettled };
      const late = history.releaseBlocker();
      if (late) return { outcome: "busy", reason: late };
      closing = closeForAnother(history);
      const closed = await settledBy(
        asked + ANSWER_WITHIN_MS,
        closing.then(() => true),
      );
      return closed ? { outcome: "released", reservedMs: RESERVED_MS } : { outcome: "releasing" };
    } finally {
      openGate();
    }
  };

  const notHolder = async (historyId: string, holderPid: number): Promise<ReleaseAnswer> => {
    const home = await historyHome();
    const ours = home !== null && basename(home) === historyId;
    const taken = holderPid !== process.pid && away?.why === "handed_over" && !closing;
    if (ours && taken) setAway({ why: "held", pid: null, judgedAt: performance.now() });
    return { outcome: "not_holder", reclaims: ours && waits() };
  };

  return {
    get: async () => {
      if (await keepsOff()) return HISTORY_HELD_ELSEWHERE;
      const found = await inner.get();
      if (found === HISTORY_HELD_ELSEWHERE) {
        if (!away) setAway({ why: "held" });
      } else if (away) setAway(null);
      return found;
    },
    state: async () => {
      if (await keepsOff()) return { state: "held" };
      const found = await inner.state();
      if (found?.state === "held") {
        if (!away) setAway({ why: "held" });
      } else if (found?.state === "open") setAway(null);
      return found;
    },
    beginWrite: gate.begin,
    noteChange: inner.noteChange,
    tabOpened: (onAway) => {
      const tab = () => onAway();
      tabs.add(tab);
      void waitingFile.update();
      return () => {
        tabs.delete(tab);
        void waitingFile.update();
      };
    },
    release: async ({ historyId, holderPid }) => {
      if (holderPid !== process.pid) return notHolder(historyId, holderPid);
      const history = await Promise.race([inner.peek() ?? null, OPENING]);
      if (handover?.historyId === historyId) return handover.answer;
      if (history === "opening") return { outcome: "busy", reason: "opening" };
      if (history?.projectId !== historyId) return notHolder(historyId, holderPid);
      const answer = handOver(history);
      handover = { historyId, answer };
      void answer.then(() => closing).finally(() => (handover = null));
      return answer;
    },
    close: async () => {
      stopped = true;
      await Promise.all([waitingFile.update(), closing, inner.close()]);
    },
  };
}
