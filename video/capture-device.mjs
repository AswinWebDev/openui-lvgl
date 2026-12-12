#!/usr/bin/env node
// Device shots for the promo video: every frame is a real LVGL frame from the native
// simulator (480x320 RGB565), rendered on a manual clock at exactly 30 frames a second,
// while the gateway streams a program and scripted keys operate the panel.
//
//   node video/capture-device.mjs [outdir=build-video/device]
//
// Writes <outdir>/<shot>/NNNNN.png and <outdir>/<shot>.json: per frame, how much of the
// answer had arrived, the keys pressed, the firmware state; plus the source text and the
// streaming timeline, so the stage (video/stage.html) can draw the code and overlays in sync.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createGateway } from "../host/gateway.mjs";
import { chunkers } from "../host/replay.mjs";
import { spawnSimulator } from "../host/sim.mjs";
import { detectLibrary, LIBRARIES } from "../host/standard/index.mjs";
import { ppmToPng } from "../tools/ppm.mjs";

process.env.OPENUI_TELEMETRY_DISABLED = "1";
const OUT = process.argv[2] ?? "build-video/device";
const FPS = 30;
const example = (p) => readFileSync(new URL(`../examples/${p}`, import.meta.url), "utf8");

/**
 * One shot: a fresh device, a program streamed at `cps` (video time), and a script of
 * actions keyed by frame number or by stream progress.
 */
async function shot(name, { device = "studio", text, mode = "char", cps = 60, lead = 10, tail = 30, script = [], find = [] }) {
  const dir = path.join(OUT, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const { transport, sim } = spawnSimulator();
  const gw = createGateway({ transport });
  await gw.connect();
  gw.library = LIBRARIES[detectLibrary(text)];
  sim.profile(device);
  const tmp = path.join(tmpdir(), `oui-video-${process.pid}.ppm`);
  const frames = [];
  let n = 0;
  let sent = 0;
  let linked = true;
  const pressed = [];

  async function frame(extra = {}) {
    await new Promise((r) => setImmediate(r));
    sim.tick(n % 3 === 2 ? 34 : 33); // 100 ms every 3 frames
    await sim.sync();
    await new Promise((r) => setImmediate(r));
    await sim.snap(tmp);
    writeFileSync(path.join(dir, `${String(n).padStart(5, "0")}.png`), ppmToPng(readFileSync(tmp), 1));
    const host = await sim.host();
    frames.push({ chars: sent, linked, keys: pressed.splice(0), host, ...extra });
    n++;
  }
  // Actions: { at: frame | "NN%" of the stream | "+N" frames after the stream ended, do: fn }
  let endedAt = null;
  const due = (a) =>
    typeof a.at === "number" ? n >= a.at
    : a.at.endsWith("%") ? sent / text.length >= parseFloat(a.at) / 100
    : endedAt != null && n >= endedAt + parseInt(a.at.slice(1), 10);
  const run = async () => {
    for (const a of script)
      if (!a.done && due(a)) {
        a.done = true;
        await a.do({ sim, gw, key: (k, c = 1) => (sim.key(k, c), pressed.push(`${k}${c > 1 ? `*${c}` : ""}`)), unplug, replug });
      }
  };
  async function unplug() {
    await gw.settled().catch(() => {});
    gw.linkDown();
    sim.link(false);
    linked = false;
  }
  async function replug() {
    sim.link(true);
    gw.linkUp();
    linked = true;
  }

  for (let i = 0; i < lead; i++) await frame();
  gw.begin();
  const chunks = chunkers[mode](text, { seed: 11 });
  let budget = 0;
  while (chunks.length) {
    budget += (typeof cps === "function" ? cps(sent / text.length) : cps) / FPS;
    while (chunks.length && budget >= chunks[0].length) {
      const c = chunks.shift();
      budget -= c.length;
      gw.push(c);
      sent += c.length;
    }
    await run();
    await frame();
  }
  gw.end();
  endedAt = n;
  const hold = Math.max(tail, ...script.filter((a) => typeof a.at === "string" && a.at.startsWith("+")).map((a) => parseInt(a.at.slice(1), 10) + 20));
  for (let i = 0; i < hold; i++) {
    await run();
    await frame();
  }
  // Where some widgets ended up on the screen (centre x, y and size, in device pixels).
  const where = {};
  for (const k of find) where[k] = await sim.find(k);
  const meta = { name, fps: FPS, device, text, where, mode, cps: typeof cps === "function" ? "varies" : cps, frames, endedAt, timeline: gw.timeline(), focus: await sim.focus() };
  writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(meta));
  gw.close();
  await sim.close();
  rmSync(tmp, { force: true });
  console.log(`${name}: ${frames.length} frames (${(frames.length / FPS).toFixed(1)} s), ${meta.timeline.length} widgets`);
}

mkdirSync(OUT, { recursive: true });

// 1. The studio light: streamed one character at a time; the brightness slider is turned
// up while the rest of the panel arrives; then the gateway is unplugged and the light
// still answers; then it is plugged back in.
const studio = example("studio-light/program.oui");
await shot("studio", {
  text: studio,
  cps: (p) => (p < 0.36 ? 42 : 80), // unhurried until the first control, so the narration can land
  lead: 20,
  script: [
    // The slider appears at about a third of the answer; turn it up from 40% to 72% from there.
    ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({ at: `${36 + i * 1.6}%`, do: ({ key }) => key("right", 4) })),
    { at: "+20", do: ({ unplug }) => unplug() },
    ...[0, 1, 2, 3, 4, 5].map((i) => ({ at: `+${44 + i * 10}`, do: ({ key }) => key("left", 4) })),
    { at: "+128", do: ({ replug }) => replug() },
  ],
  tail: 165,
  find: ["brightness"],
});

// 2. The greenhouse (standard library): streamed by statements; then the fan is sped up
// on the device and the Watering tab opened.
await shot("greenhouse", {
  device: "greenhouse",
  text: example("greenhouse/program.oui"),
  mode: "statement",
  cps: 170,
  script: [
    { at: "+12", do: ({ key }) => key("next", 2) },
    ...[0, 1, 2].map((i) => ({ at: `+${24 + i * 6}`, do: ({ key }) => key("right") })),
    { at: "+62", do: ({ key }) => key("prev") },
    { at: "+68", do: ({ key }) => key("enter") },
  ],
  tail: 100,
});

// 3-5. The official standard-library examples on a bare device.
for (const [name, file, cps] of [
  ["std-kpi", "05-kpi-and-product-cards", 520],
  ["std-chart", "02-bar-chart", 160],
  ["std-form", "03-form-with-validation", 260],
])
  await shot(name, { device: "none", text: example(`standard/${file}.oui`), mode: "irregular", cps, tail: 30 });
