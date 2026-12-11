// The static web demo's backend: the simulator session (sim/session.mjs) runs in
// this page, with the device compiled to WebAssembly. Nothing leaves the browser:
// programs are replays, there is no server and no API key.
//
// It must run before app.js, which reads window.ouiBackend.
import { createSession } from "../session.mjs";
import { loadWasmDevice } from "./device-wasm.mjs";

const W = 480;
const H = 320;
const listeners = new Map();
const dispatch = (type, data) => {
  const event = { data: JSON.stringify(data) };
  for (const cb of listeners.get(type) ?? []) cb(event);
};

let session = null;
const ready = (async () => {
  const programs = await (await fetch("programs.json")).json();
  // The page sizes its canvas on "init": frames drawn before that wait for it.
  let early = [];
  const onFrame = (f) => (early ? early.push(f) : dispatch("frame", f));
  const { transport, sim } = await loadWasmDevice({ width: W, height: H, onFrame });
  session = createSession({ transport, sim, screen: { w: W, h: H }, programs, broadcast: dispatch, model: null });
  await session.start();
  await sim.sync(); // the first full frame has been drawn
  dispatch("init", session.init());
  for (const f of early) dispatch("frame", f);
  early = null;
  dispatch("source", session.sourceState());
  document.documentElement.classList.add("ready");
})().catch((e) => {
  console.error(e);
  dispatch("log", { level: "error", text: `The device did not start: ${e.message}` });
  document.documentElement.classList.add("failed");
});

window.ouiBackend = {
  addEventListener(type, cb) {
    if (!listeners.has(type)) listeners.set(type, []);
    listeners.get(type).push(cb);
  },
  async post(path, body) {
    await ready;
    if (!session) return;
    if (path === "/input") await session.onInput(body);
    else if (path === "/control") await session.onControl(body);
  },
};
