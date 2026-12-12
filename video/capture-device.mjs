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
import { COLS, ROWS, createStackfall, rotate } from "../examples/stackfall/stackfall.mjs";

process.env.OPENUI_TELEMETRY_DISABLED = "1";
const OUT = process.argv[2] ?? "build-video/device";
const FPS = 30;
const example = (p) => readFileSync(new URL(`../examples/${p}`, import.meta.url), "utf8");

/**
 * One shot: a fresh device, a program streamed at `cps` (video time), and a script of
 * actions keyed by frame number or by stream progress.
 */
async function shot(name, { device = "studio", text, mode = "char", cps = 60, lead = 10, tail = 30, script = [], find = [], tools, every }) {
  const dir = path.join(OUT, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const { transport, sim } = spawnSimulator();
  const gw = createGateway({ transport, tools });
  await gw.connect();
  gw.library = LIBRARIES[detectLibrary(text)];
  sim.profile(device);
  const tmp = path.join(tmpdir(), `oui-video-${process.pid}.ppm`);
  const frames = [];
  let n = 0;
  let sent = 0;
  let linked = true;
  const pressed = [];
  const taps = [];
  let release = null; // a pointer tap is held for three frames, as a finger would

  async function frame(extra = {}) {
    if (release && n >= release.at) {
      sim.pointer(release.x, release.y, false);
      release = null;
    }
    await new Promise((r) => setImmediate(r));
    sim.tick(n % 3 === 2 ? 34 : 33); // 100 ms every 3 frames
    await sim.sync();
    await new Promise((r) => setImmediate(r));
    await sim.snap(tmp);
    writeFileSync(path.join(dir, `${String(n).padStart(5, "0")}.png`), ppmToPng(readFileSync(tmp), 1));
    const host = await sim.host();
    frames.push({ chars: sent, linked, keys: pressed.splice(0), ...(taps.length ? { taps: taps.splice(0) } : {}), host, ...extra });
    n++;
  }
  // Actions: { at: frame | "NN%" of the stream | "+N" frames after the stream ended, do: fn }
  let endedAt = null;
  const due = (a) =>
    typeof a.at === "number" ? n >= a.at
    : a.at.endsWith("%") ? sent / text.length >= parseFloat(a.at) / 100
    : endedAt != null && n >= endedAt + parseInt(a.at.slice(1), 10);
  const key = (k, c = 1) => (sim.key(k, c), pressed.push(`${k}${c > 1 ? `*${c}` : ""}`));
  const tap = async (k) => {
    const at = await sim.find(k);
    sim.pointer(at.x, at.y, true);
    release = { x: at.x, y: at.y, at: n + 3 };
    taps.push({ key: k, x: at.x, y: at.y });
  };
  const run = async () => {
    for (const a of script)
      if (!a.done && due(a)) {
        a.done = true;
        await a.do({ sim, gw, key, tap, unplug, replug });
      }
    // A per-frame driver after the stream (a game's player): gets the frame number since the end.
    if (every && endedAt != null) await every({ sim, gw, key, tap, n: n - endedAt });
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
  cps: (p) => (p < 0.5 ? 60 : 220), // unhurried while the first control arrives and is used, then brisk
  lead: 10,
  script: [
    // The slider appears at about a third of the answer; turn it up from 40% to 72% from there.
    ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({ at: `${36 + i * 1.5}%`, do: ({ key }) => key("right", 4) })),
    { at: "+16", do: ({ unplug }) => unplug() },
    ...[0, 1, 2, 3, 4, 5].map((i) => ({ at: `+${30 + i * 8}`, do: ({ key }) => key("left", 4) })),
    { at: "+96", do: ({ replug }) => replug() },
  ],
  tail: 130,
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

// 6. Tic-tac-toe: streamed by statements, then played by taps. X forks; the computer can block
// only one line, and X completes the other. The opponent is the program's own OpenUI Lang.
await shot("ttt", {
  device: "none",
  text: example("tic-tac-toe/program.oui"),
  mode: "statement",
  cps: 2600,
  lead: 6,
  script: ["c0", "c8", "c6", "c7"].map((cell, i) => ({ at: `+${8 + i * 20}`, do: ({ tap }) => tap(cell) })),
  tail: 130,
});

// 7. Stackfall: streamed by statements, then played with the pad's arrow keys by a small greedy
// player (the moves go through the program's Mutation, as a person's would). The game's clock is
// video time, so gravity falls at the speed the video shows.
let frameNo = 0;
const game = createStackfall({ seed: STACKFALL_SEED(), now: () => (frameNo * 1000) / FPS });
await shot("stackfall", {
  device: "none",
  text: example("stackfall/program.oui"),
  mode: "statement",
  cps: 1500,
  lead: 6,
  tools: game.tools,
  every: player(game, (n) => (frameNo = n)),
  tail: 200,
});

// ─── A small Stackfall player: where to put each piece, and the keys that get it there ───

/** Every distinct turn of a piece (0-3 quarter turns), each normalised to row 0, column 0. */
function turnsOf(cells) {
  const out = [];
  let c = cells;
  for (let t = 0; t < 4; t++) {
    const key = c.map(String).sort().join(" ");
    if (!out.some((o) => o.key === key)) out.push({ turns: t, cells: c, key });
    c = rotate(c);
  }
  return out;
}

/** The best landing for the current piece: classic weights on height, lines, holes and bumpiness. */
function plan(board, cells) {
  let best = null;
  for (const t of turnsOf(cells)) {
    const w = Math.max(...t.cells.map(([, c]) => c)) + 1;
    for (let col = 0; col + w <= COLS; col++) {
      const fits = (row) => t.cells.every(([r, c]) => row + r < ROWS && board[(row + r) * COLS + col + c] === 0);
      if (!fits(0)) continue;
      let row = 0;
      while (fits(row + 1)) row++;
      const b = Uint8Array.from(board);
      for (const [r, c] of t.cells) b[(row + r) * COLS + col + c] = 1;
      let lines = 0;
      for (let y = 0; y < ROWS; y++) if (b.subarray(y * COLS, (y + 1) * COLS).every(Boolean)) lines++;
      const heights = [];
      let holes = 0;
      for (let x = 0; x < COLS; x++) {
        let top = ROWS;
        for (let y = 0; y < ROWS; y++) if (b[y * COLS + x]) { top = Math.min(top, y); }
        heights.push(ROWS - top);
        for (let y = top + 1; y < ROWS; y++) if (!b[y * COLS + x]) holes++;
      }
      const agg = heights.reduce((a, h) => a + h, 0);
      const bump = heights.slice(1).reduce((a, h, i) => a + Math.abs(h - heights[i]), 0);
      const score = 0.76 * lines - 0.51 * agg - 0.36 * holes - 0.18 * bump;
      if (!best || score > best.score) best = { score, turns: t.turns, col, lines };
    }
  }
  return best;
}

/**
 * Plays from the pad: one press every other frame to turn and move, then one per frame down
 * (a held arrow). `clock(n)` keeps the game's clock on video time.
 */
function player(g, clock) {
  let piece = null;
  let target = null;
  let rest = 0;
  return async ({ sim, key, n }) => {
    clock(n);
    if (n < 4) return;
    if (n < 10) {
      if ((await sim.focus()).key !== "move") key("next"); // Tab to the pad
      return;
    }
    if (g.state.state === "ready") return (n - 10) % 8 === 0 ? key("right") : undefined; // any press starts
    if (g.state.state !== "playing") return;
    if (g.state.piece !== piece) {
      piece = g.state.piece;
      target = plan(g.state.board, piece.cells);
      target.left = target.turns;
      rest = 3; // a beat between pieces
    }
    if (rest-- > 0) return;
    if (target.left > 0) {
      target.left--;
      key("up");
      rest = 1;
    } else if (piece.col !== target.col) {
      key(piece.col > target.col ? "left" : "right");
      rest = 1;
    } else key("down");
  };
}

/** A piece order in which the player clears a row with its fourth or fifth piece. */
function STACKFALL_SEED() {
  for (let seed = 1; seed < 2000; seed++) {
    const g = createStackfall({ seed, now: () => 0 });
    g.tools.stackfall_move({}); // tools are async but settle at once: the engine is synchronous inside
    for (let i = 0; i < 6 && g.state.state === "playing"; i++) {
      const p = g.state.piece;
      const t = plan(g.state.board, p.cells);
      const lines = g.state.lines;
      p.cells = turnsOf(p.cells).find((x) => x.turns === t.turns).cells;
      p.col = t.col;
      while (g.state.piece === p) g.tools.stackfall_move({ dir: "down" });
      if (g.state.lines > lines) {
        if (i === 3 || i === 4) return seed;
        break;
      }
    }
  }
  return 1;
}
