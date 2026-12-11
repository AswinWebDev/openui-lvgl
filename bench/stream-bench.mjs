#!/usr/bin/env node
// Streaming measurements for OpenUI for LVGL, on the native device simulator.
//
// For each example program and each chunking (one character, irregular 1-17
// characters, whole statements):
//   - characters received before the first widget and the first usable control
//     exist on the device (independent of machine speed);
//   - wall time and per-chunk cost of an unthrottled replay (gateway + device);
//   - protocol operations and bytes, against the source size;
//   - peak widgets and peak LVGL heap on the device;
//   - whether the final widget tree is identical for every chunking.
// Then, with the device on a real-time clock: the delay from a native key
// press to the change event reaching the gateway, over 60 presses.
//
//   node bench/stream-bench.mjs [--json reports/bench.json] [--md reports/BENCHMARKS.md]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { createGateway } from "../host/gateway.mjs";
import { chunkers } from "../host/replay.mjs";
import { spawnSimulator } from "../host/sim.mjs";
import { createRecorder } from "../examples/recording-timer/recorder.mjs";
import { standardLibrary } from "../host/standard/index.mjs";

process.env.OPENUI_TELEMETRY_DISABLED = "1";
const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const jsonOut = opt("--json", "reports/bench.json");
const mdOut = opt("--md", "reports/BENCHMARKS.md");
// Panel programs (examples/<id>/program.oui, LVGL panel library) and the largest official
// example of the standard OpenUI library (examples/standard/<name>.oui).
const PROGRAMS = ["studio-light", "recording-timer", "standard/05-kpi-and-product-cards"];
const sourceOf = (id) =>
  readFileSync(new URL(id.startsWith("standard/") ? `../examples/${id}.oui` : `../examples/${id}/program.oui`, import.meta.url), "utf8");
const MODES = ["char", "irregular", "statement"];
const INTERACTIVE = new Set(["slider", "knob", "switch", "check", "input", "select", "list", "button"]);

const strip = (nodes) => nodes.map(({ focused: _f, children, ...r }) => (children ? { ...r, children: strip(children) } : r));

async function measure(programId, mode) {
  const text = sourceOf(programId);
  const { transport, sim } = spawnSimulator();
  const recorder = createRecorder();
  let charsSent = 0;
  let firstWidgetChars = null;
  let firstControlChars = null;
  const gw = createGateway({
    transport,
    tools: recorder.tools,
    library: programId.startsWith("standard/") ? standardLibrary : undefined,
    onWire: (w) => {
      if (w.dir !== "out" || !w.line.startsWith("NEW ")) return;
      if (firstWidgetChars == null) firstWidgetChars = charsSent;
      if (firstControlChars == null && INTERACTIVE.has(w.line.split(" ")[4])) firstControlChars = charsSent;
    },
    onDeviceError: (e) => {
      throw new Error("device rejected " + JSON.stringify(e));
    },
  });
  await gw.connect();
  const chunks = chunkers[mode](text, { seed: 11 });
  const t0 = performance.now();
  gw.begin();
  for (let i = 0; i < chunks.length; i++) {
    charsSent += chunks[i].length;
    gw.push(chunks[i]);
    if (i % 64 === 63) await new Promise((r) => setImmediate(r));
  }
  gw.end();
  await gw.settled();
  const wallMs = performance.now() - t0;
  for (let i = 0; i < 3; i++) {
    sim.tick(30);
    await sim.sync();
    await gw.settled();
  }
  const dev = await sim.stats();
  const tree = strip(await sim.dump());
  const g = gw.stats();
  gw.close();
  await sim.close();
  return {
    program: programId,
    mode,
    sourceChars: text.length,
    sourceBytes: Buffer.byteLength(text),
    chunks: chunks.length,
    firstWidgetChars,
    firstControlChars,
    wallMs: +wallMs.toFixed(1),
    msPerChunk: +(wallMs / chunks.length).toFixed(3),
    renders: g.renders,
    batches: g.batches,
    ops: g.ops,
    wireBytes: g.bytes,
    wirePerSourceByte: +(g.bytes / Buffer.byteLength(text)).toFixed(2),
    deviceLines: dev.lines,
    deviceRejected: dev.rejected,
    widgets: dev.nodes,
    peakWidgets: dev.peak_nodes,
    heapPeakBytes: dev.heap_max,
    heapTotalBytes: dev.heap_total,
    tree,
  };
}

async function inputLatency(presses = 60) {
  const text = readFileSync(new URL("../examples/studio-light/program.oui", import.meta.url), "utf8");
  const { transport, sim } = spawnSimulator({ realtime: true });
  let waiting = null;
  const gw = createGateway({
    transport,
    onWire: (w) => {
      if (w.dir === "in" && w.line.startsWith("EV ") && waiting) {
        waiting(performance.now());
        waiting = null;
      }
    },
  });
  await gw.connect();
  gw.load(text);
  await gw.settled();
  await new Promise((r) => setTimeout(r, 200));
  const samples = [];
  for (let i = 0; i < presses; i++) {
    const done = new Promise((r) => (waiting = r));
    const t0 = performance.now();
    sim.key(i % 2 ? "left" : "right");
    const t1 = await Promise.race([done, new Promise((r) => setTimeout(() => r(null), 500))]);
    if (t1 != null) samples.push(t1 - t0);
    await new Promise((r) => setTimeout(r, 20 + (i % 7) * 3)); // spread presses across the device's 16 ms input period
  }
  gw.close();
  await sim.close();
  samples.sort((a, b) => a - b);
  const q = (p) => +samples[Math.min(samples.length - 1, Math.floor(p * samples.length))].toFixed(2);
  return { presses, answered: samples.length, minMs: q(0), medianMs: q(0.5), p95Ms: q(0.95), maxMs: q(1) };
}

const runs = [];
for (const p of PROGRAMS) for (const m of MODES) runs.push(await measure(p, m));
const sameTree = Object.fromEntries(
  PROGRAMS.map((p) => {
    const trees = runs.filter((r) => r.program === p).map((r) => r.tree);
    return [p, trees.every((t) => isDeepStrictEqual(t, trees[0]))];
  }),
);
const latency = await inputLatency();
const machine = {
  os: `${os.type()} ${os.release()} ${os.arch()}`,
  cpu: os.cpus()[0]?.model,
  cores: os.cpus().length,
  memoryGiB: Math.round(os.totalmem() / 2 ** 30),
  node: process.version,
  build: "clang -O2, LVGL 9.2.2, LV_COLOR_DEPTH 16, LV_MEM_SIZE 128 KiB, 480x320, 40-line partial render buffer",
};
const report = { generated: new Date().toISOString(), machine, sameTreeAcrossChunkings: sameTree, inputLatency: latency, runs: runs.map(({ tree: _t, ...r }) => r) };
mkdirSync(path.dirname(jsonOut), { recursive: true });
writeFileSync(jsonOut, JSON.stringify(report, null, 2) + "\n");

const kib = (b) => (b / 1024).toFixed(1);
const rows = report.runs.map(
  (r) =>
    `| ${r.program} | ${r.mode} | ${r.chunks} | ${r.firstWidgetChars} | ${r.firstControlChars} | ${r.wallMs} | ${r.msPerChunk} | ${r.ops} | ${r.wireBytes} (${r.wirePerSourceByte}×) | ${r.peakWidgets} | ${kib(r.heapPeakBytes)} | ${r.deviceRejected} |`,
);
const md = `# Streaming measurements

Generated by \`make bench\` (\`node bench/stream-bench.mjs\`) on ${report.generated.slice(0, 10)}. Raw data: [bench.json](bench.json).

Machine: ${machine.cpu}, ${machine.cores} cores, ${machine.memoryGiB} GiB, ${machine.os}, Node ${machine.node}.
Device build: ${machine.build}. The device is the desktop simulator running the same C renderer and LVGL build as firmware would; no physical board was measured.

Replays are unthrottled, so wall time is the gateway's and the device's processing cost. "First widget" and "first usable control" count the characters of OpenUI source received before the device created that widget, which does not depend on the machine: at a model's output rate of _r_ characters per second the control is usable after that many characters / _r_ seconds.

| Program | Chunking | Chunks | Chars to first widget | Chars to first usable control | Wall ms | ms per chunk | Ops | Wire bytes (× source) | Peak widgets | Peak LVGL heap KiB | Rejected ops |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
${rows.join("\n")}

Final widget tree identical for every chunking: ${Object.entries(sameTree).map(([p, ok]) => `${p} ${ok ? "yes" : "**no**"}`).join(", ")}.

Native input on the real-time device (key press → LVGL keypad read → widget → change event at the gateway), ${latency.answered}/${latency.presses} presses:
median ${latency.medianMs} ms, p95 ${latency.p95Ms} ms, min ${latency.minMs} ms, max ${latency.maxMs} ms. The device reads its keypad every 16 ms (LV_DEF_REFR_PERIOD), which bounds this delay; the widget and the firmware hook update in the same LVGL cycle that emits the event.
`;
writeFileSync(mdOut, md);
console.log(md);
