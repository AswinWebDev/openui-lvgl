// The web demo's device (the C renderer, LVGL and the simulator front end compiled to
// WebAssembly by `make web`) is the same device: every example program builds the
// same native widget tree on it as on the native simulator. Skipped when the
// WebAssembly build is absent (it needs Emscripten).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createGateway } from "../host/gateway.mjs";
import { detectLibrary, LIBRARIES } from "../host/standard/index.mjs";
import { loadPrograms } from "../sim/programs.mjs";
import { loadWasmDevice } from "../sim/web/device-wasm.mjs";
import { device, stable } from "./helpers.mjs";

const MODULE = new URL("../build-web/oui-sim.mjs", import.meta.url);
const built = existsSync(fileURLToPath(MODULE));

async function treeOn(transport, sim, text, settle) {
  const gw = createGateway({ transport, library: LIBRARIES[detectLibrary(text)] });
  await gw.connect();
  gw.load(text);
  await settle(gw);
  const tree = stable(await sim.dump());
  gw.close();
  return { tree, device: gw.device };
}

test("the WebAssembly device builds the same widget trees as the native one", { skip: !built && "run make web first" }, async () => {
  const programs = loadPrograms();
  assert(programs.length >= 9);
  const wasm = await loadWasmDevice({ width: 480, height: 320, moduleUrl: MODULE.href });
  const settleWasm = async (gw) => {
    for (let i = 0; i < 6; i++) {
      await gw.settled();
      await new Promise((r) => setTimeout(r, 25)); // real time: LVGL runs every 5 ms
      await wasm.sim.sync();
    }
    await gw.settled();
  };
  try {
    for (const p of programs) {
      const native = await device({ library: LIBRARIES[p.library] });
      try {
        native.gw.load(p.text);
        await native.settle();
        const want = stable(await native.sim.dump());
        const got = await treeOn(wasm.transport, wasm.sim, p.text, settleWasm);
        assert.equal(got.device.version, 1);
        assert.deepEqual(got.tree, want, `${p.id}: the WebAssembly device differs`);
      } finally {
        await native.close();
      }
    }
  } finally {
    await wasm.sim.close();
  }
});

test("the web demo's page is assembled with its import map and the in-page backend", { skip: !built && "run make web first" }, () => {
  const html = readFileSync(new URL("../build-web/site/index.html", import.meta.url), "utf8");
  assert.match(html, /<base href="sim\/web\/">/);
  assert.match(html, /"@openuidev\/lang-core":"..\/..\/lib\/lang-core\/dist\/index.mjs"/);
  assert(html.indexOf("local.mjs") < html.indexOf("app.js"), "the backend is set up before the page script");
  const programs = JSON.parse(readFileSync(new URL("../build-web/site/sim/web/programs.json", import.meta.url), "utf8"));
  assert(programs.some((p) => p.id === "greenhouse" && p.library === "standard"));
});
