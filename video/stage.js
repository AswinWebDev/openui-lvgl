// Draws the promo video at time t (seconds). video/render.mjs sets window.DATA:
//   { timeline, shots, facts, links, narration: { id: alignment }, esp: { frames, fps } | null }
// and calls `await renderFrame(t)` once per frame. Nothing here reads the clock.
"use strict";
const $ = (id) => document.getElementById(id);
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const ease = (x) => 1 - Math.pow(1 - clamp(x), 3);
const easeIO = (x) => ((x = clamp(x)), x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const lerp = (a, b, x) => a + (b - a) * x;
const pad = (n) => String(n).padStart(5, "0");
const esc = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
const FPS = 30;

let pending = [];
function setImg(img, src) {
  if (img.dataset.src === src) return;
  img.dataset.src = src;
  img.src = src;
  pending.push(img.decode().catch(() => {}));
}
const show = (el, o) => (el.style.opacity = String(clamp(o)));
const scene = (id) => DATA.timeline.scenes.find((s) => s.id === id);
const cue = (id) => DATA.timeline.cues.find((c) => c.id === id);
// Opacity of a span [a, b) with fades in and out.
const span = (t, a, b, fin = 0.4, fout = 0.4) => Math.min(clamp((t - a) / fin), clamp((b - t) / fout));

let built = false;
function build() {
  built = true;
  const f = DATA.facts;
  $("demoUrl").textContent = DATA.links.demo;
  $("repoUrl").textContent = DATA.links.repo;
  $("author").textContent = DATA.links.author;
  $("fine").textContent =
    "Footage: real LVGL frames from the desktop simulator and from ESP32-S3 firmware in Espressif's QEMU. " +
    "Streams are replays of fixed programs. No live model and no physical board are shown.";
  const proof = [
    [`${f.l1.pass}<i>/${f.l1.total}</i>`, "official OpenUI 1.0 fixtures, program level", true],
    [`${f.l1n.pass}<i>/${f.l1n.total}</i>`, "mounted as native LVGL widgets, streamed = batch", true],
    [`${f.l2.pass}<i>/${f.l2.total}</i>`, "interaction fixtures replayed as native input", true],
    [`${f.crashed}`, "crashes; the device validates every operation", false],
    [`${f.stdDone}<i>/${f.stdTotal}</i>`, "standard OpenUI components", false],
    [`${f.codeKiB}<i> KiB</i>`, "renderer code, Cortex-M4F -Os", false],
    [`${f.staticRam}<i> B</i>`, "static RAM: everything comes from LVGL's heap", false],
    ["ASan", "UBSan and a protocol fuzzer, in CI", false],
  ];
  $("proofGrid").innerHTML = proof.map(([v, l, hi]) => `<div class="stat${hi ? " hi" : ""}"><b>${v}</b><span>${l}</span></div>`).join("");
  const esp = f.esp;
  const espRows = esp?.build
    ? [
        [`${((esp.build.renderer.code + esp.build.renderer.rodata) / 1024).toFixed(1)} KiB`, `the renderer on the ESP32-S3, ${esp.build.renderer.ram} B of static RAM`],
        [`${Math.round(esp.build.app_bin / 1024)} KiB`, "whole firmware: renderer, LVGL, fonts, ESP-IDF"],
        [`${(esp.device.lvgl_max / 1024).toFixed(1)} KiB`, "peak LVGL heap for this panel"],
        [`${esp.device.peak_nodes}`, `widgets streamed over the UART, ${esp.device.rejected} rejected`],
      ]
    : [["—", "make esp32-qemu has not been run"]];
  $("espStats").innerHTML = espRows.map(([v, l]) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`).join("");
  $("names").innerHTML = "";
}

// ─── Code panel ───
function renderCode(text, chars, streaming) {
  const got = text.slice(0, chars);
  let at = got.length;
  if (streaming) {
    const m = [...got.matchAll(/(^|\n)(\$?[A-Za-z_]\w*\s*=)/g)].pop();
    if (m) at = m.index + m[1].length;
  }
  const pre = $("codePre");
  pre.innerHTML = `<span class="got">${esc(got.slice(0, at))}</span><span class="pending">${esc(got.slice(at))}</span>${streaming ? '<span class="caret"></span>' : ""}<span class="rest">${esc(text.slice(chars))}</span>`;
  // Keep the caret in the panel: scroll by whole lines, deterministically.
  const caret = pre.querySelector(".caret") ?? pre.querySelector(".pending");
  pre.style.transform = "translateY(0)";
  const limit = 720 - 54 - 60;
  const y = caret ? caret.offsetTop : 0;
  pre.style.transform = `translateY(${-Math.max(0, y - limit)}px)`;
}

// ─── The studio shot: stream, use it mid-stream, unplug ───
function studio(t) {
  const S = DATA.shots.studio;
  const a = scene("stream"), b = scene("unplug");
  const el = $("sc-studio");
  const end = b.start + b.dur;
  show(el, span(t, a.start, end));
  if (t < a.start - 0.5 || t > end + 0.5) return;
  const inB = t >= b.start;
  const sc = inB ? b : a;
  const fi = Math.min(sc.to - 1, sc.from + Math.floor(Math.max(0, t - sc.start) * FPS));
  const f = S.frames[fi];
  setImg($("img1"), `/build-video/device/studio/${pad(fi)}.png`);
  const total = S.text.length;
  const streaming = fi < S.endedAt;
  renderCode(S.text, f.chars, streaming);
  $("codeStat").textContent = `${f.chars} / ${total} chars`;
  // Timeline: a dot per widget as it appears; a white mark where the user acted.
  $("tlFill").style.width = `${(100 * f.chars) / total}%`;
  const dots = S.timeline.filter((w) => w.chars <= f.chars);
  const you = [];
  for (let i = 0; i <= fi; i++) if (S.frames[i].keys.length && i < S.endedAt) you.push(S.frames[i].chars);
  $("tlTrack").innerHTML =
    `<div class="fill" id="tlFill" style="width:${(100 * f.chars) / total}%"></div>` +
    dots.map((w, i) => `<div class="w${w.usable ? " u" : ""}" style="left:${(100 * w.chars) / total}%;top:${11 - 7 * (i % 2)}px"></div>`).join("") +
    (you.length ? `<div class="you" style="left:${(100 * you[0]) / total}%"></div>` : "");
  // Chips.
  const feed = $("feedChip");
  feed.className = "chip " + (streaming ? "live" : "ok");
  feed.innerHTML = streaming ? '<span class="dot"></span><b>REPLAY</b> · a fixed answer, streamed one character at a time' : '<span class="dot"></span><b>Answer complete</b>';
  const link = $("linkChip");
  link.className = "chip " + (f.linked ? "ok" : "bad");
  link.innerHTML = `<span class="dot"></span>${f.linked ? "gateway linked" : "gateway unplugged"}`;
  show($("veil"), f.linked ? 0 : 1);
  // First widget and first control, as shares of the answer.
  const share = (c) => `${Math.round((100 * c) / total)}%`;
  const first = S.timeline[0];
  const slider = S.timeline.find((w) => w.key === "brightness");
  const frameAt = (c) => S.frames.findIndex((x) => x.chars >= c);
  const fFirst = frameAt(first.chars), fSlider = frameAt(slider.chars);
  const keyFrames = S.frames.map((x, i) => (x.keys.length ? i : -1)).filter((i) => i >= 0);
  const streamKeys = keyFrames.filter((i) => i < S.endedAt);
  const lastStreamKey = streamKeys.at(-1);
  const c1 = $("call1");
  c1.innerHTML = `First widget at <span class="k">${share(first.chars)}</span> of the answer`;
  c1.style.left = "70px";
  c1.style.top = "826px";
  show(c1, fi >= fFirst && fi < fSlider ? Math.min(1, (fi - fFirst) / 8) : 0);
  const c2 = $("call2");
  const before = S.frames[Math.max(0, streamKeys[0] - 1)].host.brightness;
  const after = S.frames[lastStreamKey + 2]?.host.brightness;
  let c2o = 0;
  if (fi >= fSlider && fi < streamKeys[0]) {
    c2.innerHTML = `First control you can use: <span class="k">${share(slider.chars)}</span> of the answer`;
    c2o = Math.min(1, (fi - fSlider) / 8);
  } else if (fi >= streamKeys[0] && fi < S.endedAt) {
    c2.innerHTML = `Used mid-answer: <span class="k">${before}% → ${Math.max(before, S.frames[fi].host.brightness)}%</span>`;
    c2o = 1;
  }
  c2.style.left = "70px";
  c2.style.top = "826px";
  show(c2, c2o);
  // The slider's ring and the key that was pressed.
  const where = S.where.brightness;
  const ring = $("ring");
  const devX = 892, devY = 118, k = 2; // the screen's top-left on the stage, and its scale
  // Around the control: its label (above the bar) and the bar.
  Object.assign(ring.style, { left: `${devX + k * (where.x - where.w / 2) - 14}px`, top: `${devY + k * (where.y - 26) - 6}px`, width: `${k * where.w + 28}px`, height: `${k * 36 + 16}px` });
  const lastKey = [...keyFrames].reverse().find((i) => i <= fi);
  const since = lastKey == null ? 1e9 : fi - lastKey;
  show(ring, since < 24 ? 1 - since / 24 : 0);
  const key = $("key");
  if (lastKey != null && since < 14) {
    const name = S.frames[lastKey].keys[0];
    $("keyGlyph").textContent = name.startsWith("left") ? "←" : "→";
    $("keyCount").textContent = name.includes("*") ? `×${name.split("*")[1]}` : "";
    Object.assign(key.style, { left: "1700px", top: "150px", transform: `scale(${1 + 0.18 * Math.max(0, 1 - since / 4)}) translateY(${since < 4 ? 6 : 0}px)` });
    show(key, since < 10 ? 1 : 1 - (since - 10) / 4);
  } else show(key, 0);
  // When the answer is complete: the value and the focus were kept.
  const chk = $("checks");
  const unplugAt = S.frames.findIndex((x) => !x.linked);
  if (fi >= S.endedAt && fi < unplugAt) {
    const host = S.frames[fi].host;
    $("chk1").innerHTML = `✓ value kept: ${host.brightness}%`;
    $("chk2").innerHTML = `✓ focus kept: Brightness`;
    show(chk, Math.min(1, (fi - S.endedAt) / 6));
  } else if (fi >= unplugAt && !f.linked) {
    $("chk1").className = "chip bad";
    $("chk1").innerHTML = "Gateway unplugged: the firmware still drives the light";
    $("chk2").style.display = "none";
    show(chk, 1);
  } else if (fi >= unplugAt && f.linked) {
    $("chk1").className = "chip ok";
    $("chk1").innerHTML = `✓ Reconnected: nothing lost (${S.frames[fi].host.brightness}%)`;
    $("chk2").style.display = "none";
    show(chk, 1);
  } else show(chk, 0);
  if (fi < unplugAt) {
    $("chk1").className = "chip ok";
    $("chk2").style.display = "";
  }
  // The plug: out while unplugged.
  const plug = $("plug");
  const replugAt = unplugAt + S.frames.slice(unplugAt).findIndex((x) => x.linked);
  const out = fi < unplugAt ? 0 : fi < replugAt ? ease((fi - unplugAt) / 8) : 1 - ease((fi - replugAt) / 8);
  show(plug, fi >= unplugAt - 10 ? 1 : 0);
  plug.querySelector("#plugHead").setAttribute("x", String(110 - 50 * out));
  plug.querySelector("#plugPins").setAttribute("transform", `translate(${-50 * out} 0)`);
  plug.style.left = `${$("linkChip").offsetLeft + $("linkChip").offsetWidth + 86}px`;
  plug.style.top = "26px";
}

// ─── Hook: a wall of chat text, burned away ───
const WALL =
  "Sure! Here is how to set up your key light for an interview. First, set the brightness to around 40 percent so the subject is lit without glare. " +
  "Then adjust the colour temperature to roughly 4300 K to match daylight from a window. If your light supports scenes, save this as an \"Interview\" scene " +
  "so you can recall it later. You may also want to enable the tally light so the guest knows when you are recording. If the room is darker, increase " +
  "the brightness gradually in steps of 5 percent while checking the camera's exposure, and remember to switch the output off between takes to save power...";
function hook(t) {
  const s = scene("hook");
  show($("sc-hook"), span(t, s.start - 1, s.start + s.dur, 0.01, 0.4));
  const l = t - s.start;
  $("botText").textContent = WALL.slice(0, Math.floor(Math.max(0, l - 0.3) * 95));
  const burnAt = (cue("hook2")?.start ?? s.start + 3) - s.start - 0.5;
  const r = Math.max(0, (l - burnAt) / 1.1);
  const R = 1400 * easeIO(r);
  $("chat").style.webkitMaskImage = r > 0 ? `radial-gradient(circle at 50% 50%, transparent ${R}px, black ${R + 60}px)` : "none";
  const ring = $("burnRing");
  Object.assign(ring.style, { width: `${2 * R}px`, height: `${2 * R}px` });
  show(ring, r > 0 && r < 1 ? 0.9 * (1 - r) : 0);
  const q = $("hookQ");
  show(q, clamp((l - burnAt - 0.6) / 0.5));
  q.style.transform = `translateY(-50%) scale(${lerp(0.96, 1, ease((l - burnAt - 0.6) / 1.2))})`;
}

function title(t) {
  const s = scene("title");
  const l = t - s.start;
  show($("sc-title"), span(t, s.start, s.start + s.dur));
  const h = $("title").querySelector("h1");
  h.style.transform = `scale(${lerp(0.9, 1, ease(l / 0.9))})`;
  h.style.letterSpacing = `${lerp(-12, -5, ease(l / 1.2))}px`;
  show($("title").querySelector("p"), clamp((l - 0.5) / 0.5));
}

const NAMES = "Card TextContent Tabs LineChart BarChart PieChart Table Slider SwitchGroup CheckBoxGroup RadioGroup Select Input TextArea DatePicker Form Buttons Tag Callout Steps Accordion Carousel".split(" ");
function library(t) {
  const s = scene("library");
  const l = t - s.start;
  show($("sc-library"), span(t, s.start, s.start + s.dur));
  if (l < -0.5 || l > s.dur + 0.5) return;
  const f = DATA.facts;
  $("libCount").textContent = `${Math.round(f.stdDone * ease(l / 1.4))}/${f.stdTotal}`;
  const G = DATA.shots.greenhouse;
  const split = Math.min(5.2, s.dur * 0.55);
  const gi = Math.min(G.frames.length - 1, Math.floor(Math.max(0, l) * FPS * 2)); // 2x
  setImg($("img2"), `/build-video/device/greenhouse/${pad(gi)}.png`);
  show($("dev2"), span(l, -1, split, 0.01, 0.35));
  $("dev2").style.transform = `translateX(-50%) scale(${lerp(1, 0.94, ease((l - split + 0.4) / 0.4))})`;
  const trio = $("trio");
  show(trio, clamp((l - split + 0.1) / 0.35));
  const tl = Math.max(0, l - split);
  for (const [id, shot] of [["imgA", "std-kpi"], ["imgB", "std-chart"], ["imgC", "std-form"]]) {
    const n = DATA.shots[shot].frames.length;
    setImg($(id), `/build-video/device/${shot}/${pad(Math.min(n - 1, Math.floor(tl * FPS * 1.4)))}.png`);
  }
  const k = Math.floor(clamp(l / (s.dur * 0.85)) * NAMES.length);
  $("names").innerHTML = NAMES.map((n, i) => (i < k ? `<b>${n}</b>` : n)).join(" ");
}

// ─── Games: tic-tac-toe played by taps, Stackfall by the pad's arrow keys ───
function games(t) {
  const s = scene("games");
  if (!s) return;
  const l = t - s.start;
  show($("sc-games"), span(t, s.start, s.start + s.dur));
  if (l < -0.5 || l > s.dur + 0.5) return;
  const T = DATA.shots.ttt, S = DATA.shots.stackfall;
  const ti = Math.min(T.frames.length - 1, Math.floor(Math.max(0, l) * FPS));
  const si = Math.min(S.frames.length - 1, Math.floor(Math.max(0, l) * FPS));
  setImg($("imgT"), `/build-video/device/ttt/${pad(ti)}.png`);
  setImg($("imgS"), `/build-video/device/stackfall/${pad(si)}.png`);
  // A ring where the last tap landed, fading out.
  let tapAt = -1;
  for (let i = ti; i >= 0 && i > ti - 14; i--) if (T.frames[i].taps) { tapAt = i; break; }
  const tap = $("tapT");
  if (tapAt >= 0) {
    const p = T.frames[tapAt].taps[0], k = 768 / 480, since = ti - tapAt;
    Object.assign(tap.style, { left: `${18 + k * p.x}px`, top: `${18 + k * p.y}px`, transform: `scale(${0.7 + 0.5 * (since / 14)})` });
    show(tap, 1 - since / 14);
  } else show(tap, 0);
  // The keys the player pressed in the last few frames.
  const lit = new Set();
  for (let i = si; i >= 0 && i > si - 3; i--) for (const k of S.frames[i].keys) lit.add(k.split("*")[0]);
  for (const el of $("padKeys").children) el.className = lit.has(el.dataset.k) ? "on" : "";
}

function esp32(t) {
  const s = scene("esp32");
  const l = t - s.start;
  show($("sc-esp32"), span(t, s.start, s.start + s.dur));
  if (l < -0.5 || l > s.dur + 0.5) return;
  const e = DATA.esp;
  if (e) setImg($("imgE"), `/build-video/esp32/${pad(Math.min(e.frames - 1, Math.floor(Math.max(0, l) * e.fps)))}.png`);
  [...$("espStats").children].forEach((c, i) => {
    show(c, clamp((l - 0.4 - i * 0.35) / 0.4));
    c.style.transform = `translateX(${lerp(30, 0, ease((l - 0.4 - i * 0.35) / 0.5))}px)`;
  });
}

function proof(t) {
  const s = scene("proof");
  const l = t - s.start;
  show($("sc-proof"), span(t, s.start, s.start + s.dur));
  [...$("proofGrid").children].forEach((c, i) => {
    const x = (l - 0.25 - i * 0.16) / 0.45;
    show(c, clamp(x));
    c.style.transform = `translateY(${lerp(26, 0, ease(x))}px)`;
  });
}

function end(t) {
  const s = scene("end");
  const l = t - s.start;
  show($("sc-end"), span(t, s.start, s.start + s.dur + 5, 0.4, 0.01));
  const e = $("end");
  [...e.children].forEach((c, i) => {
    const x = (l - 0.1 - i * 0.22) / 0.45;
    show(c, clamp(x));
    c.style.transform = `translateY(${lerp(18, 0, ease(x))}px)`;
  });
}

// ─── Subtitles: the line being spoken, word by word ───
function words(cueId) {
  const line = DATA.lines.find((x) => x.id === cueId);
  const a = DATA.narration?.[cueId];
  const dur = DATA.timeline.cues.find((c) => c.id === cueId).dur;
  const shown = [...line.text.matchAll(/\S+/g)];
  // Timings come from the spoken text (`say`); its words map onto the shown ones by position.
  const spoken = [...(line.say ?? line.text).matchAll(/\S+/g)];
  return shown.map((m, i) => {
    const s = spoken[Math.min(spoken.length - 1, Math.round((i * spoken.length) / shown.length))];
    const start = a?.character_start_times_seconds?.length ? a.character_start_times_seconds[Math.min(s.index, a.character_start_times_seconds.length - 1)] : (s.index / (line.say ?? line.text).length) * dur;
    return { w: m[0], start };
  });
}
const wordCache = {};
function subtitles(t) {
  const c = DATA.timeline.cues.find((x) => t >= x.start - 0.05 && t < x.start + x.dur + 0.3);
  const el = $("subs");
  if (!c) return (el.innerHTML = "");
  const ws = (wordCache[c.id] ??= words(c.id));
  const lt = t - c.start;
  el.innerHTML = ws.map((w) => `<span class="w${w.start <= lt ? " on" : ""}">${esc(w.w)}</span>`).join(" ");
}

window.renderFrame = async function renderFrame(t) {
  if (!built) build();
  pending = [];
  const D = DATA.timeline.duration;
  $("bg").style.setProperty("--gx", `${50 + 22 * Math.sin(t / 7)}%`);
  $("bg").style.setProperty("--gy", `${40 + 14 * Math.cos(t / 9)}%`);
  hook(t);
  title(t);
  studio(t);
  library(t);
  games(t);
  esp32(t);
  proof(t);
  end(t);
  subtitles(t);
  show($("fade"), Math.max(1 - t / 0.5, (t - (D - 0.8)) / 0.8));
  await Promise.all(pending);
};
