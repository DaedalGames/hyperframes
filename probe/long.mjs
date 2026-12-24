import http from "http";
import fs from "fs";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";
const here = path.dirname(fileURLToPath(import.meta.url)),
  a = process.argv.slice(2),
  opt = (n, d) => {
    const i = a.indexOf("--" + n);
    return i < 0 ? d : a[i + 1];
  };
if (!a[0] || a[0].startsWith("--")) {
  console.error(
    "usage: node long.mjs RUNTIME.js [--mbit 12] [--alone] [--stands F] [--player P] [--gap 400] [--chrome]",
  );
  process.exit(2);
}
const rt = fs.readFileSync(a[0]),
  pl = fs.readFileSync(opt("player", path.join(here, "player-0.10.57.js"))),
  clip = fs.readFileSync(path.join(here, "films", opt("clip", "film-4m.mp4")));
const D = 4.82,
  N = 33,
  AT = 62,
  mbit = +opt("mbit", 12),
  at = Math.floor(AT / D),
  list = [...Array(N).keys()].filter((k) => !a.includes("--alone") || k === at);
const vids = list
  .map(
    (k) =>
      `<video id="v${k}" class="clip" muted playsinline src="/c.mp4?f=${k % 10}&k=${k}" data-start="${(k * D).toFixed(2)}" data-duration="${D}" data-media-start="${[0, 5.08, 10.2, 14][Math.floor(k / 10)]}" data-track-index="0" style="position:absolute;width:640px;height:360px"></video>`,
  )
  .join("");
const stands = opt("stands")
  ? /waitsForStanding = `([\s\S]*)`;/.exec(fs.readFileSync(opt("stands"), "utf8"))[1]
  : "";
const film = `<!doctype html><html><head><meta charset="utf-8">${stands}<script data-hyperframes-preview-runtime="1" src="/rt.js"></script></head><body style="margin:0;background:#000"><div id="main" data-composition-id="main" data-start="0" data-duration="${(N * D).toFixed(2)}" data-width="640" data-height="360" style="position:relative;width:640px;height:360px;background:#000">${vids}</div></body></html>`;
const page = `<!doctype html><body style="margin:0"><hyperframes-player id="p" muted src="/film.html" style="display:block;width:640px;height:360px"></hyperframes-player><script src="/player.js"></script>`;
const open = new Set(),
  got = {},
  reqs = [];
let turn = 0;
const t0 = Date.now(),
  now = () => (Date.now() - t0) / 1000;
setInterval(() => {
  let left = (mbit * 125000) / 50;
  const q = [...open];
  if (!q.length) return;
  for (let i = 0, idle = 0; left > 0 && idle < q.length; i++) {
    const o = q[(turn + i) % q.length];
    if (o.done || o.r.destroyed || o.r.writableNeedDrain) {
      idle++;
      continue;
    }
    idle = 0;
    const n = Math.min(4096, left, o.e + 1 - o.at);
    o.r.write(clip.subarray(o.at, o.at + n));
    o.at += n;
    left -= n;
    got[o.k] = (got[o.k] || 0) + n;
    if (o.at > o.e) {
      o.done = 1;
      o.r.end();
      open.delete(o);
    }
  }
  turn++;
}, 20);
const srv = http
  .createServer((q, r) => {
    const u = new URL(q.url, "http://x"),
      send = (t, b) => {
        r.writeHead(200, { "content-type": t, "cache-control": "no-store" });
        r.end(b);
      };
    if (u.pathname === "/") return send("text/html", page);
    if (u.pathname === "/film.html") return send("text/html", film);
    if (u.pathname === "/rt.js") return send("text/javascript", rt);
    if (u.pathname === "/player.js") return send("text/javascript", pl);
    if (u.pathname !== "/c.mp4") {
      r.statusCode = 404;
      return r.end();
    }
    const m = /bytes=(\d+)-(\d*)/.exec(q.headers.range || ""),
      s = m ? +m[1] : 0,
      e = m && m[2] ? Math.min(+m[2], clip.length - 1) : clip.length - 1,
      k = +u.searchParams.get("k");
    r.writeHead(m ? 206 : 200, {
      "content-type": "video/mp4",
      "accept-ranges": "bytes",
      "cache-control": "no-store",
      "content-length": e - s + 1,
      ...(m ? { "content-range": `bytes ${s}-${e}/${clip.length}` } : {}),
    });
    const o = { r, at: s, e, k };
    open.add(o);
    reqs.push([now().toFixed(1), k, ((s / clip.length) * 20).toFixed(1)]);
    r.on("close", () => open.delete(o));
  })
  .listen(0);
await new Promise((r) => srv.on("listening", r));
const safari = a.includes("--safari"),
  url = `http://127.0.0.1:${srv.address().port}/`,
  W = `(document.getElementById('p').shadowRoot?.querySelector('iframe')||document.querySelector('iframe')).contentWindow`;
let ev, close;
if (safari) {
  const wd = async (method, p, body) => {
    const x = await fetch("http://127.0.0.1:4555" + p, {
        method,
        headers: { "content-type": "application/json" },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(90000),
      }),
      j = await x.json();
    if (!x.ok) throw new Error(JSON.stringify(j).slice(0, 300));
    return j.value;
  };
  const { sessionId } = await wd("POST", "/session", {
      capabilities: { alwaysMatch: { browserName: "safari" } },
    }),
    at = "/session/" + sessionId;
  close = () => wd("DELETE", at);
  await wd("POST", at + "/timeouts", { script: 80000, pageLoad: 60000 });
  await wd("POST", at + "/url", { url });
  ev = (f, ...x) =>
    wd("POST", at + "/execute/async", {
      script:
        'const d=arguments[arguments.length-1];Promise.resolve((0,eval)(arguments[0])).then(v=>d(v??null),e=>d("ERR "+e))',
      args: [typeof f === "string" ? f : `(${f})(...${JSON.stringify(x)})`],
    });
} else {
  const find = (d) =>
    fs
      .readdirSync(d, { withFileTypes: true })
      .flatMap((f) =>
        f.isDirectory()
          ? find(path.join(d, f.name))
          : f.name === "chrome-headless-shell"
            ? [path.join(d, f.name)]
            : [],
      );
  const { launch } = createRequire(
    process.env.HOME + "/dev/hfoss-wt/ossrel-rel01061/packages/player/package.json",
  )("puppeteer-core");
  const b = await launch({
    executablePath:
      process.env.CHROME_PATH || find(process.env.HOME + "/.cache/hyperframes/chrome")[0],
    args: [
      "--no-sandbox",
      "--autoplay-policy=no-user-gesture-required",
      ...(a.includes("--chrome")
        ? []
        : [
            "--user-agent=Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
          ]),
    ],
  });
  const pg = await b.newPage();
  pg.on("pageerror", (e) => console.error("PAGE " + e.message));
  await pg.goto(url);
  ev = (f, ...x) => pg.evaluate(f, ...x);
  close = () => b.close();
}
for (const until = Date.now() + 40000; ; ) {
  if (
    await ev(
      `(()=>{try{const w=${W};return !!(w&&w.__player&&(!w.document.getElementById('v0')||w.document.getElementById('v0').readyState>=2))}catch{return false}})()`,
    )
  )
    break;
  if (Date.now() > until) {
    console.log(
      JSON.stringify({ label: opt("label", ""), mbit, error: "no first picture in 40 s" }),
    );
    await close();
    process.exit(0);
  }
  await new Promise((r) => setTimeout(r, 50));
}
await new Promise((r) => setTimeout(r, +opt("settle", 1000)));
const before = { ...got },
  tap = now();
await ev((t) => document.getElementById("p").seek(t), AT);
await new Promise((r) => setTimeout(r, +opt("gap", 400)));
await ev(() => void document.getElementById("p").play());
const line = await ev(
  `new Promise(d=>{const w=${W},v=w.document.getElementById('v${at}'),o=[],vs=[...w.document.querySelectorAll('video')],s=performance.now();const f=()=>{const n=performance.now()-s;const t=w.__player.getTime(),c=vs[Math.floor(t/${D})];o.push([n,t,v.readyState,c&&!c.seeking&&c.readyState>1?c.currentTime:-1]);n>${opt("watch", 22)}*1000?d(o):requestAnimationFrame(f)};f()})`,
);
let run = null,
  stands_ = [],
  last = line[0];
for (const x of line) {
  if (x[1] - last[1] > 0.005) {
    if (run === null) run = x[0];
    else if (x[0] - last[0] > 250)
      stands_.push(
        `${(last[0] / 1000).toFixed(1)}s for ${((x[0] - last[0]) / 1000).toFixed(1)}s at ${last[1].toFixed(1)}`,
      );
    last = x;
  }
}
let clockRanMs = 0;
for (let i = 1; i < line.length; i++)
  if (line[i][1] - line[i - 1][1] > 0.005 && Math.abs(line[i][3] - line[i - 1][3]) < 0.001)
    clockRanMs += line[i][0] - line[i - 1][0];
const end = line.at(-1),
  mb = (o) =>
    Object.entries(o)
      .filter(([, n]) => n > 1e5)
      .map(([k, n]) => `v${k}:${(n / 1e6).toFixed(1)}`)
      .join(" ");
console.log(
  JSON.stringify({
    label: opt("label", ""),
    mbit,
    firstPicture: +tap.toFixed(1),
    clockMovesAfter: run === null ? null : +(run / 1000).toFixed(2),
    standsAgain: stands_,
    pictureStoodClockRanMs: Math.round(clockRanMs),
    endsAt: +end[1].toFixed(1),
    stillAt: end[0] - last[0] > 250 ? +((end[0] - last[0]) / 1000).toFixed(1) : 0,
    mbBeforeTap: mb(before),
    mbAll: mb(got),
    needleClip: "v" + at,
    needleReqs: reqs
      .filter((x) => x[1] === at)
      .map((x) => x[0] + "@" + x[2])
      .slice(0, 8),
  }),
);
await close();
process.exit(0);
