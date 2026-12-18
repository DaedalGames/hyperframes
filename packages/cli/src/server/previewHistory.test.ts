import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  HISTORY_HELD_ELSEWHERE,
  openProjectHistory,
  type ProjectHistory,
} from "@hyperframes/studio-server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createPreviewHistory, type PreviewHistory } from "./previewHistory.js";

const you = { kind: "person", name: "You" } as const;
const url = "http://127.0.0.1:4001/api/projects/p/history";
const cleanup: Array<() => unknown> = [];
let projectDir: string;
let historyRoot: string;
let preview: PreviewHistory;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["performance"] });
  const root = mkdtempSync(join(tmpdir(), "hf-preview-history-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  projectDir = mkdtempSync(join(root, "project-"));
  historyRoot = join(root, "history");
  writeFileSync(file(), "A");
  preview = createPreviewHistory({ projectDir, historyRoot, ownerUrl: () => url });
  cleanup.push(() => preview.close());
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const step of cleanup.splice(0).reverse()) await step();
});

const file = () => join(projectDir, "index.html");
const read = () => readFileSync(file(), "utf-8");
const pass = (ms: number) => vi.advanceTimersByTime(ms);
const untilAsked = () => new Promise((settle) => setImmediate(settle));
const waitingFile = (historyId: string) =>
  join(historyRoot, historyId, "waiting", `${process.pid}.json`);

async function ours(): Promise<ProjectHistory> {
  const history = await preview.get();
  if (!history || history === HISTORY_HELD_ELSEWHERE) throw new Error("the preview has no history");
  return history;
}

const release = (historyId: string, holderPid = process.pid) =>
  preview.release({ historyId, holderPid });

async function otherApp(): Promise<ProjectHistory> {
  const history = await openProjectHistory({ projectDir, historyRoot, ownerWaitMs: 0 });
  cleanup.push(() => history.close());
  return history;
}

async function edit(history: ProjectHistory, content: string, label: string) {
  const ended = await preview.beginWrite("write");
  writeFileSync(file(), content);
  ended();
  await history.claim(you, label, ["index.html"]);
}

it("gives the history up and takes it back any number of times, and undo works after each", async () => {
  for (const round of [1, 2, 3]) {
    const history = await ours();
    await edit(history, `B${round}`, `Edit ${round}`);
    pass(500);
    expect(await release(history.projectId)).toEqual({ outcome: "released", reservedMs: 15_000 });

    const other = await otherApp();
    expect(await preview.get()).toBe(HISTORY_HELD_ELSEWHERE);
    pass(15_000);
    expect(await preview.get()).toBe(HISTORY_HELD_ELSEWHERE);
    await other.close();

    const back = await ours();
    expect(back.next("back", you)?.label).toBe(`Edit ${round}`);
    expect(await back.step("back", you)).toMatchObject({ ok: true });
    expect(read()).toBe("A");
  }
});

it("waits for a save and the claim that names it, and holds a write that comes later until after", async () => {
  const history = await ours();
  const saved = await preview.beginWrite("write");
  const answer = release(history.projectId);
  await untilAsked();
  let wrote = false;
  const later = preview.beginWrite("write").then((ended) => {
    wrote = true;
    ended();
  });
  writeFileSync(file(), "B");
  saved();
  const claimed = await preview.beginWrite("claim");
  await history.claim(you, "Moved Title", ["index.html"]);
  claimed();
  expect(wrote).toBe(false);

  pass(500);
  expect(await answer).toMatchObject({ outcome: "released" });
  await later;
  expect((await otherApp()).list().map((entry) => entry.label)).toEqual(["Moved Title"]);
});

it("keeps the history when the writes in progress do not end in time", async () => {
  const history = await ours();
  const saved = await preview.beginWrite("write");
  const answer = release(history.projectId);
  await untilAsked();
  pass(5_000);
  expect(await answer).toEqual({ outcome: "busy", reason: "requests" });
  saved();
  expect(await preview.get()).toBe(history);
  (await preview.beginWrite("write"))();
});

it("keeps the history when what it has seen cannot be saved", async () => {
  const history = await ours();
  vi.spyOn(history, "flush").mockRejectedValue(new Error("disk full"));
  expect(await release(history.projectId)).toEqual({ outcome: "busy", reason: "requests" });
  expect(await preview.get()).toBe(history);
});

it("does not cut another writer's turn short, and gives up with the person's held edit saved", async () => {
  const history = await ours();
  const turn = await history.beginWindow({ kind: "agent", name: "Agent" }, "Turn");
  expect(await release(history.projectId)).toEqual({ outcome: "busy", reason: "turn_open" });
  await turn.close();

  writeFileSync(file(), "B");
  await history.claim(you, "Dragged", ["index.html"], { coalesceKey: "drag", idleMs: Infinity });
  expect(await release(history.projectId)).toMatchObject({ outcome: "released" });
  expect((await otherApp()).list().map((entry) => entry.label)).toEqual(["Dragged"]);
});

it("notices a turn that opened while it waited", async () => {
  const history = await ours();
  vi.spyOn(history, "releaseBlocker").mockReturnValueOnce(null).mockReturnValueOnce("turn_open");
  expect(await release(history.projectId)).toEqual({ outcome: "busy", reason: "turn_open" });
  expect(await preview.get()).toBe(history);
});

it("keeps the history it opened meanwhile for a project that replaced the first", async () => {
  const history = await ours();
  const saved = await preview.beginWrite("write");
  const answer = release(history.projectId);
  await untilAsked();
  vi.spyOn(history, "replacedNow").mockResolvedValueOnce(true);
  const reopened = await ours();
  saved();
  pass(500);
  expect(await answer).toEqual({ outcome: "busy", reason: "opening" });
  expect(await preview.get()).toBe(reopened);
});

it("says it is still opening", async () => {
  const opening = preview.get();
  await untilAsked();
  expect(await release("any")).toEqual({ outcome: "busy", reason: "opening" });
  await opening;
});

it("says it is still closing when the close is slow, and the same to one who asks again", async () => {
  const history = await ours();
  const { projectId } = history;
  const close = history.close.bind(history);
  let finish = () => {};
  vi.spyOn(history, "flush").mockResolvedValue();
  vi.spyOn(history, "close").mockImplementation(async () => {
    await new Promise<void>((done) => (finish = done));
    await close();
  });
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  const answer = release(projectId);
  await untilAsked();
  await vi.advanceTimersByTimeAsync(7_000);
  expect(await answer).toEqual({ outcome: "releasing" });
  expect(await release(projectId)).toEqual({ outcome: "releasing" });
  expect(await preview.get()).toBe(HISTORY_HELD_ELSEWHERE);
  vi.useFakeTimers({ toFake: ["performance"] });
  finish();
  await preview.close();
  await otherApp();
});

it("gives the history up even when closing it fails", async () => {
  const history = await ours();
  const close = history.close.bind(history);
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(history, "close").mockImplementation(async () => {
    await close();
    throw new Error("disk full");
  });
  expect(await release(history.projectId)).toMatchObject({ outcome: "released" });
  expect(warned).toHaveBeenCalledWith(expect.stringContaining("disk full"));
  await otherApp();
});

it("leaves the freed history alone for 15 s, then takes it back if nobody did", async () => {
  const { projectId } = await ours();
  await release(projectId);
  expect(await release(projectId)).toEqual({ outcome: "not_holder", reclaims: false });
  pass(14_999);
  expect(await preview.get()).toBe(HISTORY_HELD_ELSEWHERE);
  pass(1);
  expect((await ours()).projectId).toBe(projectId);
});

it("takes the history back at once when the next holder says it has had its turn", async () => {
  const { projectId } = await ours();
  await release(projectId);
  const nextHolder = process.pid + 1;
  expect(await release("another-project", nextHolder)).toEqual({
    outcome: "not_holder",
    reclaims: false,
  });
  expect(await preview.get()).toBe(HISTORY_HELD_ELSEWHERE);
  await release(projectId, nextHolder);
  expect((await ours()).projectId).toBe(projectId);
});

it("tells where it waits for the history only while a tab is open, and that it would take it back", async () => {
  const { projectId } = await ours();
  const nextHolder = process.pid + 1;
  const tellTab = vi.fn();
  const closeTab = preview.tabOpened(tellTab);
  expect(await release(projectId, nextHolder)).toEqual({ outcome: "not_holder", reclaims: false });

  await release(projectId);
  expect(tellTab).toHaveBeenCalledTimes(1);
  const other = await otherApp();
  await vi.waitFor(() =>
    expect(JSON.parse(readFileSync(waitingFile(projectId), "utf-8"))).toEqual({
      protocol: 1,
      pid: process.pid,
      url,
    }),
  );
  expect(await release(projectId, nextHolder)).toEqual({ outcome: "not_holder", reclaims: true });

  closeTab();
  await vi.waitFor(() => expect(existsSync(waitingFile(projectId))).toBe(false));
  expect(await release(projectId, nextHolder)).toEqual({ outcome: "not_holder", reclaims: false });

  preview.tabOpened(tellTab);
  await vi.waitFor(() => expect(existsSync(waitingFile(projectId))).toBe(true));
  await other.close();
  await ours();
  await vi.waitFor(() => expect(existsSync(waitingFile(projectId))).toBe(false));
});

it("stops waiting when the preview stops", async () => {
  const other = await otherApp();
  preview.tabOpened(() => {});
  expect(await preview.get()).toBe(HISTORY_HELD_ELSEWHERE);
  await vi.waitFor(() => expect(existsSync(waitingFile(other.projectId))).toBe(true));
  await preview.close();
  expect(existsSync(waitingFile(other.projectId))).toBe(false);
});
