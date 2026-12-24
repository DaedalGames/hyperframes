// Runs in the page. The film's top edge carries the source frame number as 10 black/white blocks.
const q = new URLSearchParams(location.search),
  rows = (q.get("rows") || "1,2,4,5,6,8").split(",");
const CUTS = [
    [0, 4, 0],
    [4, 4, 10],
    [8, 4, 5],
  ],
  END = 12,
  FPS = 30;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const player = document.getElementById("p");
let win,
  doc,
  log = [],
  on = false;
const small = document.createElement("canvas");
small.width = 10;
small.height = 1;
const pen = small.getContext("2d", { willReadFrequently: true });
const shown = () => {
  // the frame number on screen, null for none
  const v = [...doc.querySelectorAll("video")].find(
    (v) =>
      win.getComputedStyle(v).visibility !== "hidden" && win.getComputedStyle(v).display !== "none",
  );
  // A page script may hide the real readyState.
  if (
    !v ||
    Object.getOwnPropertyDescriptor(win.HTMLMediaElement.prototype, "readyState").get.call(v) < 2
  )
    return null;
  pen.clearRect(0, 0, 10, 1);
  pen.drawImage(v, 0, 0, 1280, 100, 0, 0, 10, 1);
  const px = pen.getImageData(0, 0, 10, 1).data;
  let n = 0;
  if (!px[3]) return null;
  for (let i = 0; i < 10; i++) if (px[i * 4] > 127) n += 2 ** i;
  return n;
};
const want = (t) => {
  const c = CUTS.findLast((c) => t >= c[0] - 1e-6) || CUTS[0];
  return Math.floor((c[2] + t - c[0]) * FPS + 1e-3);
};
const film = () => win.__player.getTime();
const tick = () => {
  if (on) log.push([performance.now(), film(), shown(), player.paused ? 0 : 1]);
  requestAnimationFrame(tick);
};
const record = async (ms, act) => {
  log = [];
  on = true;
  const at = performance.now();
  act();
  await wait(ms);
  on = false;
  return { at, log };
};
const until = async (f, ms) => {
  const t = performance.now();
  while (!f()) {
    if (performance.now() - t > ms) return null;
    await new Promise(requestAnimationFrame);
  }
  return Math.round(performance.now() - t);
};
const settled = (t) => until(() => shown() === want(t), 10000);
// Longest time the picture stood still: with the clock running (the fault) and with the clock standing too (a wait).
const stands = (l) => {
  let fault = 0,
    held = 0,
    faults = 0,
    waits = 0,
    a = l[0],
    b = l[0];
  for (const s of l) {
    if (s[2] !== a[2] || s[2] === null) a = s;
    if (s[1] !== b[1]) b = s;
    const clock = s[0] - b[0],
      f = (s[1] - a[1]) * 1000;
    if (f > 150 && f > fault) {
      if (fault <= 150) faults++;
      fault = f;
    }
    if (clock > 150 && clock > held) held = clock;
  }
  let was = false;
  for (let i = 1, still = 0; i < l.length; i++) {
    still = l[i][1] === l[i - 1][1] ? still + l[i][0] - l[i - 1][0] : 0;
    if (still > 150 && !was) waits++;
    was = still > 150;
  }
  return { pictureStoodClockRanMs: Math.round(fault), bothStoodMs: Math.round(held), waits };
};
const go = async (t) => {
  player.pause();
  player.seek(t);
  return settled(t);
};
const R = {
  async 1() {
    const ms = [];
    for (const t of [1, 5, 9]) {
      await go(t);
      const f = shown();
      const { at, log } = await record(1500, () => player.play());
      const pic = log.find((s) => s[2] !== null && s[2] !== f),
        clk = log.find((s) => s[1] > t + 0.001);
      ms.push({
        from: t,
        pictureMs: pic && Math.round(pic[0] - at),
        clockMs: clk && Math.round(clk[0] - at),
      });
    }
    return ms;
  },
  async 2() {
    await go(0);
    win.__trace = 1;
    win.__touch?.push(["=== row 2"]);
    const { log } = await record((END + 1) * 1000 + (+q.get("extra") || 0), () => player.play());
    const run = log.filter((s) => s[1] > 0.05 && s[1] < END - 0.1),
      off = run.map((s) => (s[2] === null ? null : Math.abs(s[2] - want(s[1]))));
    return {
      samples: run.length,
      reached: log.at(-1)?.[1],
      ...stands(run),
      black: off.filter((o) => o === null).length,
      touched: (win.__touch || []).length,
      over3framesOff: off.filter((o) => o > 3).length,
      worstFramesOff: Math.max(...off.filter((o) => o !== null)),
    };
  },
  async 4() {
    await go(0.5);
    const lag = [];
    let right = 0;
    for (let i = 0; i < 24; i++) {
      const t = Math.round((0.7 + ((i * 7.3) % 10.8)) * FPS) / FPS + 0.5 / FPS;
      player.seek(t);
      const ms = await until(() => shown() === want(t), 3000);
      if (ms !== null) {
        right++;
        lag.push(ms);
      }
    }
    lag.sort((a, b) => a - b);
    return { right: `${right} of 24`, medianMs: lag[lag.length >> 1], worstMs: lag.at(-1) };
  },
  async 5() {
    const off = [];
    for (const t of [1, 5, 9]) {
      await go(t);
      player.play();
      await wait(700);
      player.pause();
      await wait(500);
      const f = shown(),
        c = film();
      const { log } = await record(500, () => player.play());
      const next = log.find((s) => s[2] !== null && s[2] !== f);
      off.push({
        pausedPictureOffFrames: f === null ? null : f - want(c),
        nextPicture: next ? next[2] - f : null,
      });
    }
    return off;
  },
  async 6() {
    const out = {};
    for (const [n, a, b] of [
      ["speed", () => (player.playbackRate = 1.5), () => (player.playbackRate = 1)],
      ["volume", () => (player.volume = 0.3), () => (player.volume = 1)],
    ]) {
      await go(0.5);
      player.play();
      await wait(1000);
      const { log } = await record(1200, a);
      b();
      let jump = 0;
      for (let i = 1; i < log.length; i++)
        jump = Math.max(
          jump,
          Math.abs(
            (log[i][1] - log[i - 1][1]) * 1000 -
              (log[i][0] - log[i - 1][0]) * (n === "speed" ? 1.5 : 1),
          ),
        );
      out[n] = { ...stands(log), clockJumpMs: Math.round(jump) };
    }
    return out;
  },
  async 8() {
    await go(END - 0.4);
    player.play();
    if ((await until(() => player.paused || film() >= END - 0.01, 5000)) === null)
      return { neverReachedItsEnd: film(), paused: player.paused, shown: shown() };
    await wait(400);
    const { at, log } = await record(2500, () => player.play());
    const c = log.find((s) => s[1] < 1 && s[1] > 0.03),
      p = log.find((s) => s[2] !== null && s[2] < 30 && s[2] > 0);
    return {
      clockMs: c && Math.round(c[0] - at),
      pictureMs: p && Math.round(p[0] - at),
      reached: log.at(-1)?.[1],
    };
  },
};
(async () => {
  const out = { ua: navigator.userAgent, rows: {} },
    t0 = performance.now();
  try {
    await until(() => player.ready, 40000);
    win = player.shadowRoot.querySelector("iframe").contentWindow;
    doc = win.document;
    out.readyMs = Math.round(performance.now() - t0);
    // An app may tell the page by message, and its page script listens for that. No type, so the runtime ignores it.
    for (const act of ["play", "pause", "seek"]) {
      const real = player[act].bind(player);
      player[act] = (...a) => {
        win.postMessage({ source: "hf-parent", action: act }, "*");
        return real(...a);
      };
    }
    out.firstPictureMs = out.readyMs + ((await until(() => shown() !== null, 40000)) ?? NaN);
    tick();
    for (const r of rows) {
      try {
        out.rows[r] = await R[r]();
      } catch (e) {
        out.rows[r] = "ERROR " + e.message;
      }
      player.pause();
      player.playbackRate = 1;
    }
  } catch (e) {
    out.error = String(e);
  }
  out.dbg = win?.__dbg;
  out.touch = (win?.__touch || []).map((x) => x.join(" "));
  document.title = "done";
  await fetch("/done", { method: "POST", body: JSON.stringify(out) });
})();
