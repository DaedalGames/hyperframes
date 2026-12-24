// Plays test films in real Safari through safaridriver and prints one JSON line per run.
import http from "node:http";
import fs from "node:fs";
import { spawn, execFileSync } from "node:child_process";
const [playerFile, ...runtimes] = process.argv.slice(2),
  player = fs.readFileSync(playerFile),
  page = fs.readFileSync(new URL("page.js", import.meta.url));
const films = {
  small: fs.readFileSync("film.mp4"),
  big: fs.readFileSync("film-4m.mp4"),
  webm: fs.readFileSync("clip.webm"),
};
const cutAt = (s) =>
  +execFileSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "packet=pts_time,pos", "-of", "csv=p=0", "clip.webm"],
    { encoding: "utf8" },
  )
    .split("\n")
    .map((l) => l.split(","))
    .find(([t]) => +t >= s)[1];
const clips = (f) =>
  [
    [0, 4, 0],
    [4, 4, 10],
    [8, 4, 5],
  ]
    .map(
      ([s, d, m], i) =>
        `<video id="v${i}" muted playsinline src="/${f}.mp4?${i}" data-start="${s}" data-duration="${d}" data-media-start="${m}" data-track-index="0" style="position:absolute;width:640px;height:360px"></video>`,
    )
    .join("");
const doc = (body, seconds) =>
  `<!doctype html><html><head><meta charset="utf-8"><script data-hyperframes-preview-runtime="1" src="/rt.js"></script></head><body style="margin:0;background:#000"><div id="main" data-composition-id="main" data-start="0" data-duration="${seconds}" data-width="640" data-height="360" style="position:relative;width:640px;height:360px;background:#000">${body}</div></body></html>`;
// The film's place every 100 ms, and the clip's own state, for the report's WebM case.
const watch = `<script>(async()=>{const p=document.getElementById('p');while(!p.ready)await new Promise(r=>setTimeout(r,20));const w=p.shadowRoot.querySelector('iframe').contentWindow,v=w.document.querySelector('video');p.play();const t0=performance.now(),rows=[];while(performance.now()-t0<12000){rows.push([Math.round(performance.now()-t0),+w.__player.getTime().toFixed(2),+v.currentTime.toFixed(2),v.seeking?1:0,v.readyState,v.buffered.length?+v.buffered.end(v.buffered.length-1).toFixed(2):0]);await new Promise(r=>setTimeout(r,100));}let held=0,from=rows[0];for(const r of rows){if(r[1]!==from[1])from=r;if(r[1]<3.95)held=Math.max(held,r[0]-from[0]);}fetch('/done',{method:'POST',body:JSON.stringify({ua:navigator.userAgent,longestStopMs:held,ended:rows.at(-1)[1],every500ms:rows.filter((_,i)=>i%5===0)})})})()</script>`;
let now = {},
  done;
http
  .createServer((q, r) => {
    const { pathname: p } = new URL(q.url, "http://x"),
      send = (t, b) => {
        r.writeHead(200, { "content-type": t, "cache-control": "no-store" });
        r.end(b);
      };
    if (p === "/done") {
      let b = "";
      q.on("data", (c) => (b += c));
      return q.on("end", () => {
        r.end();
        done(JSON.parse(b));
      });
    }
    if (p === "/")
      return send(
        "text/html",
        `<!doctype html><body style="margin:0"><hyperframes-player id="p" muted src="/film.html" style="display:block;width:640px;height:360px"></hyperframes-player><script src="/player.js"></script>${now.film === "webm" ? watch : '<script src="/page.js"></script>'}`,
      );
    if (p === "/film.html")
      return send(
        "text/html",
        now.film === "webm"
          ? doc(
              '<video src="/webm.webm" muted playsinline preload="auto" data-start="1.8" data-duration="2.2" data-media-start="0.4" data-track-index="1" style="width:100%"></video>',
              4,
            )
          : doc(clips(now.film), 12),
      );
    if (p === "/rt.js") return send("text/javascript", now.runtime);
    if (p === "/player.js") return send("text/javascript", player);
    if (p === "/page.js") return send("text/javascript", page);
    const film = films[p.slice(1).split(".")[0]];
    if (!film) {
      r.statusCode = 404;
      return r.end();
    }
    const m = /bytes=(\d+)-(\d*)/.exec(q.headers.range || ""),
      s = m ? +m[1] : 0,
      e = m && m[2] ? Math.min(+m[2], film.length - 1) : film.length - 1;
    r.writeHead(m ? 206 : 200, {
      "content-type": now.film === "webm" ? "video/webm" : "video/mp4",
      "accept-ranges": "bytes",
      "cache-control": "no-store",
      "content-length": e - s + 1,
      ...(m ? { "content-range": `bytes ${s}-${e}/${film.length}` } : {}),
    });
    if (now.cut) {
      if (s || e < now.cut) return r.end(film.subarray(s, e + 1));
      r.write(film.subarray(0, now.cut));
      return setTimeout(() => r.end(film.subarray(now.cut, e + 1)), 320);
    }
    if (!now.kbps) return r.end(film.subarray(s, e + 1));
    let at = s;
    const go = () => {
      if (r.destroyed) return;
      if (at > e) return r.end();
      const n = Math.min(e + 1, at + now.kbps * 12.5);
      r.write(film.subarray(at, n));
      at = n;
      setTimeout(go, 100);
    };
    go();
  })
  .listen(8099);
const driver = spawn("safaridriver", ["-p", "4555"], { stdio: "inherit" });
const wd = async (method, path, body) => {
  const res = await fetch("http://127.0.0.1:4555" + path, {
    method,
    headers: { "content-type": "application/json" },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(60000),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(JSON.stringify(j).slice(0, 400));
  return j.value;
};
for (let i = 0; i < 50; i++) {
  try {
    if ((await wd("GET", "/status")).ready) break;
  } catch {}
  await new Promise((r) => setTimeout(r, 300));
}
const cases = [
  { film: "webm", cut: cutAt(0.32), name: "webm loaded to 0.32 s" },
  { film: "webm", kbps: 1500, name: "webm trickles at 1.5 Mbit/s" },
  { film: "webm", kbps: 2500, name: "webm trickles at 2.5 Mbit/s" },
  { film: "webm", kbps: 5000, name: "webm trickles at 5 Mbit/s" },
  { film: "big", kbps: 8000, rows: "2", name: "cuts at 8 Mbit/s" },
  { film: "big", kbps: 4500, rows: "2", name: "cuts at 4.5 Mbit/s" },
  { film: "big", kbps: 3000, rows: "2", name: "cuts at 3 Mbit/s" },
  { film: "small", rows: "1,2,4,5,6,8", name: "all rows, no limit" },
];
for (const c of cases.filter((c) => c.film === process.env.FILM))
  for (const round of [1, 2, 3])
    for (const r of runtimes) {
      const [name, file] = r.split("=");
      now = { ...c, runtime: fs.readFileSync(file) };
      const result = new Promise((ok) => (done = ok));
      let session, res;
      try {
        session = (
          await wd("POST", "/session", { capabilities: { alwaysMatch: { browserName: "safari" } } })
        ).sessionId;
        await wd("POST", `/session/${session}/url`, {
          url: `http://127.0.0.1:8099/?rows=${c.rows ?? ""}&extra=9000`,
        });
        res = await Promise.race([
          result,
          new Promise((ok) => setTimeout(() => ok({ error: "no result after 90 s" }), 90000)),
        ]);
      } catch (e) {
        res = { error: String(e) };
      }
      if (session) await wd("DELETE", `/session/${session}`).catch(() => {});
      delete res.touch;
      console.log("RESULT " + JSON.stringify({ case: c.name, runtime: name, round, ...res }));
    }
driver.kill();
process.exit(0);
