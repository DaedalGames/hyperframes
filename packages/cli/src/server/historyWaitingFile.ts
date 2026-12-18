import { mkdir, readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { replaceFileAtomicallyAsync } from "@hyperframes/core/atomic-file";

export interface Waiting {
  historyHome: string;
  url: string;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function clearDead(dir: string): Promise<void> {
  for (const name of await readdir(dir).catch(() => [])) {
    const pid = /^(\d+)\.json$/.exec(name)?.[1];
    if (pid && Number(pid) !== process.pid && !alive(Number(pid))) {
      await rm(join(dir, name), { force: true });
    }
  }
}

/** Tells a history's holder which preview waits for it. It says where to ask, never who may write; a reader checks that the pid is alive and the url is loopback. */
export function createWaitingFile(waiting: () => Promise<Waiting | null>) {
  let last = Promise.resolve();
  let written: string | null = null;

  const matchNow = async () => {
    const now = await waiting();
    if (!now) {
      if (written) await rm(written, { force: true });
      written = null;
      return;
    }
    const next = join(now.historyHome, "waiting", `${process.pid}.json`);
    if (written && written !== next) await rm(written, { force: true });
    written = next;
    await mkdir(dirname(written), { recursive: true });
    await clearDead(dirname(written));
    const content = JSON.stringify({ protocol: 1, pid: process.pid, url: now.url });
    await replaceFileAtomicallyAsync(written, content, undefined, undefined, { durable: false });
  };
  return { update: () => (last = last.then(matchNow).catch(() => undefined)) };
}
