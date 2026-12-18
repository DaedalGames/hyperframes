import { mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { replaceFileAtomicallyAsync } from "@hyperframes/core/atomic-file";

export interface Waiting {
  historyHome: string;
  url: string;
}

/** Tells a history's holder which preview waits for it. It says where to ask, never who may write. */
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
    written = join(now.historyHome, "waiting", `${process.pid}.json`);
    await mkdir(dirname(written), { recursive: true });
    const content = JSON.stringify({ protocol: 1, pid: process.pid, url: now.url });
    await replaceFileAtomicallyAsync(written, content, undefined, undefined, { durable: false });
  };
  return { update: () => (last = last.then(matchNow).catch(() => undefined)) };
}
