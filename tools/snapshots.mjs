#!/usr/bin/env node
// Render the README screenshots from scripted scenarios on the native device
// simulator: every image is a real LVGL frame (RGB565, 480x320), scaled 2x.
//
//   node tools/snapshots.mjs [outdir=docs/images]
import { mkdirSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createGateway } from "../host/gateway.mjs";
import { spawnSimulator } from "../host/sim.mjs";
import { createRecorder } from "../examples/recording-timer/recorder.mjs";
import { createStackfall } from "../examples/stackfall/stackfall.mjs";
import { standardLibrary } from "../host/standard/index.mjs";
import { ppmToPng } from "./ppm.mjs";

process.env.OPENUI_TELEMETRY_DISABLED = "1";
const out = process.argv[2] ?? "docs/images";
mkdirSync(out, { recursive: true });
const program = (n) => readFileSync(new URL(`../examples/${n}/program.oui`, import.meta.url), "utf8");

// `device`: the example firmware the program runs on, as in the simulator (examples/device_host.h).
async function scenario(name, fn, { device = "studio", ...opts } = {}) {
  const { transport, sim } = spawnSimulator();
  const gw = createGateway({ transport, ...opts });
  await gw.connect();
  sim.profile(device);
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise((r) => setTimeout(r, 0));
      await gw.settled();
      sim.tick(40);
      await sim.sync();
    }
  };
  await fn({ gw, sim, settle });
  await settle();
  sim.tick(400); // let animations finish
  const tmp = path.join(tmpdir(), `oui-${process.pid}-${name}.ppm`);
  await sim.snap(tmp);
  writeFileSync(path.join(out, `${name}.png`), ppmToPng(readFileSync(tmp)));
  unlinkSync(tmp);
  gw.close();
  await sim.close();
  console.log(`${out}/${name}.png`);
}

const STUDIO = program("studio-light");

// 1. Mid-stream: the brightness slider is usable and moved; the rest is still arriving.
await scenario("studio-midstream", async ({ gw, sim, settle }) => {
  gw.begin();
  gw.push(STUDIO.slice(0, STUDIO.indexOf("power = ") + 12));
  await settle();
  sim.key("right", 8);
  sim.tick(40);
  await sim.sync();
  await settle();
});

// 2. The finished panel, after the edit-mode patch added a fill light.
await scenario("studio-edited", async ({ gw, sim, settle }) => {
  gw.load(STUDIO);
  await settle();
  sim.key("right", 8);
  sim.tick(40);
  await settle();
  gw.edit(readFileSync(new URL("../examples/studio-light/edit.oui", import.meta.url), "utf8"));
});

// 3. The recording timer, recording, on the same renderer and library.
const rec = createRecorder();
await scenario(
  "recorder-recording",
  async ({ gw, sim, settle }) => {
    gw.load(program("recording-timer"));
    await settle();
    await sim.click("start");
    await settle();
    // The gateway's recorder counts wall-clock time, the firmware's take timer device time:
    // advance both together so the two readouts agree.
    for (let i = 0; i < 15; i++) {
      await new Promise((r) => setTimeout(r, 100));
      sim.tick(100);
    }
    gw.render();
  },
  { tools: rec.tools, device: "recorder" },
);

// 4. Form validation: saving with an empty name focuses the field and shows the rule's message.
await scenario(
  "recorder-validation",
  async ({ gw, sim, settle }) => {
    gw.load(program("recording-timer"));
    await settle();
    await sim.click("saveTake");
  },
  { tools: createRecorder().tools, device: "recorder" },
);

// 5-9. The standard OpenUI library on the same device: a panel written with it, and the official examples.
const standard = (file) => readFileSync(new URL(`../examples/standard/${file}.oui`, import.meta.url), "utf8");
const STD = { library: standardLibrary, device: "none" };
const GREENHOUSE = { library: standardLibrary, device: "greenhouse" };
await scenario("greenhouse-climate", async ({ gw, settle }) => {
  gw.load(program("greenhouse"));
  await settle();
}, GREENHOUSE);
await scenario("greenhouse-watering", async ({ gw, sim, settle }) => {
  gw.load(program("greenhouse"));
  await settle();
  sim.key("next"); // the second tab button
  sim.key("enter");
  sim.tick(40);
}, GREENHOUSE);
await scenario("standard-kpi-cards", async ({ gw, settle }) => {
  gw.load(standard("05-kpi-and-product-cards"));
  await settle();
}, STD);
await scenario("standard-bar-chart", async ({ gw, settle }) => {
  gw.load(standard("02-bar-chart"));
  await settle();
}, STD);
await scenario("standard-form", async ({ gw, settle }) => {
  gw.load(standard("03-form-with-validation"));
  await settle();
}, STD);

// 10-11. Games written as OpenUI programs (examples/tic-tac-toe, examples/stackfall).
await scenario("game-tic-tac-toe", async ({ sim, gw, settle }) => {
  gw.load(program("tic-tac-toe"));
  await settle();
  for (const cell of ["c0", "c8", "c6"]) {
    await sim.click(cell); // X forks: the computer can block only one line
    await settle();
  }
}, { device: "none" });

let clock = 0;
const stackfall = createStackfall({ seed: 2026, now: () => clock });
await scenario("game-stackfall", async ({ gw, sim, settle }) => {
  gw.load(program("stackfall"));
  await settle();
  // Drop eight pieces across the well, as a player would, then catch the ninth mid-fall.
  const move = (dir) => stackfall.tools.stackfall_move({ dir });
  await move("right"); // starts the game
  for (const [target, turns] of [[0, 0], [6, 1], [2, 0], [4, 1], [0, 1], [5, 0], [3, 0], [1, 1]]) {
    const piece = stackfall.state.piece;
    for (let i = 0; i < turns; i++) await move("up");
    for (let i = 0; i < 8 && piece.col !== target; i++) await move(piece.col > target ? "left" : "right");
    for (let i = 0; i < 20 && stackfall.state.piece === piece; i++) await move("down");
  }
  for (let i = 0; i < 4; i++) await move("down");
  for (let i = 0; i < 12 && (await sim.focus()).key !== "move"; i++) sim.key("next");
  await new Promise((r) => setTimeout(r, 250)); // the program's Query polls the engine every 0.1 s
  await settle();
}, { device: "none", tools: stackfall.tools });
