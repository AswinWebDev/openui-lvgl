#!/usr/bin/env node
// Render the promo video: lay out the timeline from the narration, draw every frame of
// video/stage.html in headless Chrome (a fresh temporary profile, driven over the DevTools
// protocol with Node's own WebSocket), encode with ffmpeg, then mix narration, music and
// effects. Needs Chrome and ffmpeg; the ElevenLabs key is optional (without it: silent,
// with estimated timings).
//
//   node video/render.mjs                       the whole video -> build-video/openui-lvgl-promo.mp4
//   node video/render.mjs --stills 3,12.5,40    PNG stills at these seconds (for review)
//   node video/render.mjs --from 10 --to 20     a section, silent
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { effects, music, narration } from "./audio.mjs";
import { facts, LINKS, SCENES } from "./script.mjs";
import { buildTimeline, loadShots } from "./timeline.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const OUT = path.join(ROOT, "build-video");
const argv = process.argv.slice(2);
const opt = (n, d) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

// ─── Inputs ───
if (!existsSync(path.join(OUT, "device/studio.json"))) execFileSync("node", ["video/capture-device.mjs"], { cwd: ROOT, stdio: "inherit" });
const shots = loadShots(path.join(OUT, "device"));
const f = facts();
if (f.stdDone !== 82) throw new Error(`the narration says eighty-two components, COVERAGE.md says ${f.stdDone}: update video/script.mjs`);
const espManifest = path.join(OUT, "esp32/manifest.json");
const esp = existsSync(espManifest) ? JSON.parse(readFileSync(espManifest, "utf8")) : null;
const audioDir = path.join(OUT, "audio");
const silent = argv.includes("--silent") || argv.includes("--from");
const vo = silent ? null : await narration(audioDir);
const durations = vo ? Object.fromEntries(Object.entries(vo.lines).map(([id, l]) => [id, l.dur])) : {};
const timeline = buildTimeline({ durations, shots, esp });
writeFileSync(path.join(OUT, "timeline.json"), JSON.stringify(timeline, null, 1));
console.log(`timeline: ${timeline.duration.toFixed(1)} s, ${timeline.scenes.map((s) => `${s.id} ${s.dur.toFixed(1)}`).join(" · ")}`);
const DATA = {
  timeline,
  shots,
  facts: f,
  links: LINKS,
  lines: SCENES.flatMap((s) => s.lines),
  narration: vo ? Object.fromEntries(Object.entries(vo.lines).map(([id, l]) => [id, l.alignment])) : null,
  esp: esp ? { frames: esp.frames, fps: esp.fps } : null,
};

// ─── A server for the stage and the frames only (never the rest of the repository) ───
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".png": "image/png", ".json": "application/json" };
const server = createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const file = path.join(ROOT, path.normalize(p));
  const ok = (file.startsWith(path.join(ROOT, "video") + path.sep) || file.startsWith(OUT + path.sep)) && existsSync(file);
  if (!ok) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

// ─── Chrome over the DevTools protocol ───
const profile = mkdtempSync(path.join(OUT, "chrome-"));
const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
  "--disable-extensions", "--hide-scrollbars", "--force-device-scale-factor=1", "--window-size=1920,1080", "--disable-background-timer-throttling", "about:blank"], { stdio: "ignore" });
const portFile = path.join(profile, "DevToolsActivePort");
for (let i = 0; i < 200 && !existsSync(portFile); i++) await new Promise((r) => setTimeout(r, 50));
const [port] = readFileSync(portFile, "utf8").split("\n");
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let seq = 0;
const waiting = new Map();
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  if (m.id && waiting.has(m.id)) {
    const { resolve, reject } = waiting.get(m.id);
    waiting.delete(m.id);
    m.error ? reject(new Error(m.error.message)) : resolve(m.result);
  }
});
const cdp = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    waiting.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
const evaluate = async (expr) => {
  const r = await cdp("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(`stage: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  return r.result.value;
};
await cdp("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
await cdp("Page.enable");
await cdp("Page.navigate", { url: `${base}/video/stage.html` });
for (let i = 0; i < 100 && !(await evaluate("typeof renderFrame === 'function'").catch(() => false)); i++) await new Promise((r) => setTimeout(r, 50));
await evaluate(`window.DATA = ${JSON.stringify(DATA)}; true`);
const shoot = async (t, format = "jpeg") => {
  await evaluate(`renderFrame(${t})`);
  const r = await cdp("Page.captureScreenshot", { format, quality: format === "jpeg" ? 93 : undefined, captureBeyondViewport: false });
  return Buffer.from(r.data, "base64");
};

const cleanup = async () => {
  ws.close();
  const exited = new Promise((r) => chrome.once("exit", r));
  chrome.kill();
  await exited;
  server.close();
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
};

// ─── Stills, for review ───
if (opt("stills")) {
  const dir = path.join(OUT, "stills");
  mkdirSync(dir, { recursive: true });
  for (const t of opt("stills").split(",").map(Number)) {
    const file = path.join(dir, `t${t.toFixed(2)}.png`);
    writeFileSync(file, await shoot(t, "png"));
    console.log(file);
  }
  await cleanup();
  process.exit(0);
}

// ─── Frames → ffmpeg (skipped with --remix: the picture is kept, the sound is redone) ───
const remix = argv.includes("--remix") && existsSync(path.join(OUT, "picture.mp4"));
const from = Number(opt("from", 0));
const to = Math.min(Number(opt("to", timeline.duration)), timeline.duration);
const silentFile = path.join(OUT, silent ? "section.mp4" : "picture.mp4");
const enc = remix ? null : spawn("ffmpeg", ["-v", "error", "-y", "-f", "image2pipe", "-framerate", "30", "-c:v", "mjpeg", "-i", "-",
  "-c:v", "libx264", "-preset", "medium", "-crf", "16", "-pix_fmt", "yuv420p", "-movflags", "+faststart", silentFile], { stdio: ["pipe", "inherit", "inherit"] });
const frames = remix ? 0 : Math.round((to - from) * 30);
const t0 = Date.now();
for (let i = 0; i < frames; i++) {
  const buf = await shoot(from + i / 30);
  if (!enc.stdin.write(buf)) await new Promise((r) => enc.stdin.once("drain", r));
  if (i % 150 === 0) process.stdout.write(`\rframes ${i}/${frames} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
}
if (!remix) {
  enc.stdin.end();
  await new Promise((r) => enc.on("exit", r));
}
console.log(`\rframes ${frames}/${frames}: ${path.relative(ROOT, silentFile)}`);
await cleanup();
if (silent) process.exit(0);

// ─── Sound: narration, ducked music, effects ───
const musicFile = vo ? await music(audioDir, Math.max(70, Math.ceil(timeline.duration + 2))) : null; // a fixed bed, trimmed: re-cuts reuse it
const fx = vo ? await effects(audioDir) : {};
const final = path.join(OUT, "openui-lvgl-promo.mp4");
if (!vo) {
  execFileSync("ffmpeg", ["-v", "error", "-y", "-i", silentFile, "-c", "copy", final]);
  console.log(`${path.relative(ROOT, final)} (silent: no ElevenLabs key)`);
  process.exit(0);
}
const inputs = [];
const chains = [];
const add = (file) => (inputs.push("-i", file), inputs.length / 2 - 1);
const voIdx = timeline.cues.map((c) => {
  const i = add(vo.lines[c.id].file);
  const ms = Math.round(c.start * 1000);
  chains.push(`[${i}]adelay=${ms}|${ms},aformat=channel_layouts=stereo[v${i}]`);
  return `[v${i}]`;
});
chains.push(`${voIdx.join("")}amix=inputs=${voIdx.length}:normalize=0,volume=1.0[vo]`);
const fxLabels = [];
for (const s of timeline.sfx) {
  if (!fx[s.id]) continue;
  const i = add(fx[s.id]);
  const ms = Math.round(s.start * 1000);
  chains.push(`[${i}]volume=${s.gain}dB,adelay=${ms}|${ms},aformat=channel_layouts=stereo[f${i}]`);
  fxLabels.push(`[f${i}]`);
}
const D = timeline.duration.toFixed(3);
if (fxLabels.length) chains.push(`${fxLabels.join("")}amix=inputs=${fxLabels.length}:normalize=0[fx]`);
chains.push(`[vo]asplit=2[vo1][vokey]`);
let bed = null;
if (musicFile) {
  const i = add(musicFile);
  chains.push(`[${i}]atrim=0:${D},afade=t=in:d=0.8,afade=t=out:st=${(timeline.duration - 2.5).toFixed(2)}:d=2.5,volume=-13dB,aformat=channel_layouts=stereo[m]`);
  chains.push(`[m][vokey]sidechaincompress=threshold=0.03:ratio=9:attack=12:release=380[bed]`);
  bed = "[bed]";
} else chains.push(`[vokey]anullsink`);
const parts = ["[vo1]", ...(bed ? [bed] : []), ...(fxLabels.length ? ["[fx]"] : [])];
chains.push(`${parts.join("")}amix=inputs=${parts.length}:normalize=0,apad,atrim=0:${D},loudnorm=I=-14:TP=-1.2:LRA=9[out]`);
const mix = path.join(OUT, "mix.wav");
execFileSync("ffmpeg", ["-v", "error", "-y", ...inputs, "-filter_complex", chains.join(";"), "-map", "[out]", "-ar", "48000", mix], { stdio: "inherit" });
execFileSync("ffmpeg", ["-v", "error", "-y", "-i", silentFile, "-i", mix, "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart", final], { stdio: "inherit" });
console.log(`${path.relative(ROOT, final)}: ${timeline.duration.toFixed(1)} s, voice ${vo.voice} (${vo.model})${musicFile ? ", music" : ""}, ${Object.keys(fx).length} effects`);
