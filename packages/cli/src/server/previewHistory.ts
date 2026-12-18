import { basename } from "node:path";
import { terminalText } from "@hyperframes/core";
import {
  HISTORY_HELD_ELSEWHERE,
  HistoryBusyError,
  HistoryClosedError,
  historyCache,
  lockBusyOnWindows,
  namesLiveOwner,
  openProjectHistory,
  recordedHistoryDir,
  type HistoryHeldElsewhere,
  type ProjectHistory,
  type ReleaseBlocker,
} from "@hyperframes/studio-server";
import { createWaitingFile } from "./historyWaitingFile.js";
import { createWriteGate, type WriteGate } from "./writeGate.js";

/** Between these, a holder is told from its pid alone: proving which process has that pid can start another one. */
const JUDGE_HOLDER_EVERY_MS = 30_000;
const DRAIN_MS = 5_000;
const ANSWER_WITHIN_MS = 7_000;
const RESERVED_MS = 15_000;
const CLOSE_RETRY_MS = 200;

interface PreviewHistoryOptions {
  projectDir: string;
  historyRoot: string;
  ownerUrl: () => string | undefined;
}

type Away =
  | { why: "held"; pid: number | null; judgedAt: number }
  | { why: "handed_over"; until: number };

export type ReleaseAnswer =
  | { outcome: "released"; reservedMs: number }
  | { outcome: "releasing" }
  | { outcome: "busy"; reason: ReleaseBlocker | "requests" | "opening" }
  | { outcome: "not_holder"; reclaims: boolean };

export interface PreviewHistory {
  get(): Promise<ProjectHistory | HistoryHeldElsewhere | null>;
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

  const noteFailedOpen = (error: unknown) => {
    const pid = error instanceof HistoryBusyError ? error.pid : null;
    const busy = pid !== null || (away !== null && lockBusyOnWindows(error));
    if (!busy || !away)
      console.warn(`[studio] Project history is off: ${terminalText(String(error))}`);
    setAway(busy ? { why: "held", pid, judgedAt: performance.now() } : null);
    if (busy || error instanceof HistoryClosedError) histories.forget(projectDir);
  };
  const open = async (): Promise<ProjectHistory | null> => {
    try {
      const history = await openProjectHistory({
        projectDir,
        historyRoot,
        ownerWaitMs: away ? 0 : undefined,
        ownerUrl: ownerUrl(),
      });
      if (away) setAway(null);
      return history;
    } catch (error) {
      noteFailedOpen(error);
      return null;
    }
  };
  const histories = historyCache(open);

  const reserved = () => away?.why === "handed_over" && performance.now() < away.until;
  const sameHolder = async () => {
    if (away?.why !== "held" || away.pid === null) return false;
    if (performance.now() - away.judgedAt >= JUDGE_HOLDER_EVERY_MS) return false;
    const { pid } = away;
    const home = await historyHome();
    return home !== null && namesLiveOwner(home, pid);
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
    histories.forget(projectDir);
    setAway({ why: "handed_over", until: Number.POSITIVE_INFINITY });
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
    setAway({ why: "handed_over", until: performance.now() + RESERVED_MS });
    closing = null;
  };

  const handOver = async (history: ProjectHistory): Promise<ReleaseAnswer> => {
    const asked = performance.now();
    const opened = histories.peek(projectDir);
    const openGate = await gate.shutOnceQuiet(asked + DRAIN_MS);
    if (!openGate) return { outcome: "busy", reason: "requests" };
    try {
      const unsettled = await settledOrBlocked(history, asked + DRAIN_MS);
      if (histories.peek(projectDir) !== opened) return { outcome: "busy", reason: "opening" };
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
      if ((await sameHolder()) || reserved()) return HISTORY_HELD_ELSEWHERE;
      const history = await histories.get(projectDir);
      if (reserved()) return HISTORY_HELD_ELSEWHERE;
      return history ?? (away ? HISTORY_HELD_ELSEWHERE : null);
    },
    beginWrite: gate.begin,
    noteChange: (path) => {
      void histories.peek(projectDir)?.then((history) => history?.noteChange(path));
    },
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
      const history = await Promise.race([histories.peek(projectDir) ?? null, OPENING]);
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
      await Promise.all([waitingFile.update(), closing, histories.closeAll()]);
    },
  };
}
