#!/usr/bin/env node
// Render the README screenshots from scripted scenarios on the native device
// simulator: every image is a real LVGL frame (RGB565, 480x320), scaled 2x.
//
//   node tools/snapshots.mjs [outdir=docs/images]
import { mkdirSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { createGateway } from "../host/gateway.mjs";
import { spawnSimulator } from "../host/sim.mjs";
import { createRecorder } from "../examples/recording-timer/recorder.mjs";
import { standardLibrary } from "../host/standard/index.mjs";

process.env.OPENUI_TELEMETRY_DISABLED = "1";
const out = process.argv[2] ?? "docs/images";
mkdirSync(out, { recursive: true });
const program = (n) => readFileSync(new URL(`../examples/${n}/program.oui`, import.meta.url), "utf8");

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (const b of buf) {
    c = (crc ^ b) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** PPM (P6) to PNG, scaled by an integer factor. */
function ppmToPng(ppm, scale = 2) {
  const header = ppm.subarray(0, 32).toString("latin1").split(/\s+/);
  const w = Number(header[1]), h = Number(header[2]);
  const data = ppm.subarray(ppm.length - w * h * 3);
  const W = w * scale, H = h * scale;
  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) {
    const row = y * (W * 3 + 1);
    for (let x = 0; x < W; x++) {
      const s = ((Math.floor(y / scale) * w + Math.floor(x / scale)) * 3);
      data.copy(raw, row + 1 + x * 3, s, s + 3);
    }
  }
  const chunk = (type, body) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length);
    const tb = Buffer.concat([Buffer.from(type), body]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(tb));
    return Buffer.concat([len, tb, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

async function scenario(name, fn, opts = {}) {
  const { transport, sim } = spawnSimulator();
  const gw = createGateway({ transport, ...opts });
  await gw.connect();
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
    await new Promise((r) => setTimeout(r, 1500));
    gw.render();
  },
  { tools: rec.tools },
);

// 4. Form validation: saving with an empty name focuses the field and shows the rule's message.
await scenario(
  "recorder-validation",
  async ({ gw, sim, settle }) => {
    gw.load(program("recording-timer"));
    await settle();
    await sim.click("saveTake");
  },
  { tools: createRecorder().tools },
);

// 5-9. The standard OpenUI library on the same device: a panel written with it, and the official examples.
const standard = (file) => readFileSync(new URL(`../examples/standard/${file}.oui`, import.meta.url), "utf8");
const STD = { library: standardLibrary };
await scenario("greenhouse-climate", async ({ gw, settle }) => {
  gw.load(program("greenhouse"));
  await settle();
}, STD);
await scenario("greenhouse-watering", async ({ gw, sim, settle }) => {
  gw.load(program("greenhouse"));
  await settle();
  sim.key("next"); // the second tab button
  sim.key("enter");
  sim.tick(40);
}, STD);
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
