// The interactive simulator's session: one gateway driving one device, a program
// streamed as a throttled replay (or from a model), and the page's controls (cut,
// unplug, edit) and input. Environment-neutral: the Node server (sim/server.mjs)
// runs it against the native device process, the static web demo
// (sim/web/local.mjs) against the device compiled to WebAssembly.
import { createGateway } from "../host/gateway.mjs";
import { decodeDeviceLine } from "../host/protocol.mjs";
import { lvglPrompt } from "../host/library.mjs";
import { streamCompletion } from "../host/model.mjs";
import { chunkers } from "../host/replay.mjs";
import { detectLibrary, LIBRARIES, standardPrompt } from "../host/standard/index.mjs";
import { createRecorder } from "../examples/recording-timer/recorder.mjs";
import { createStackfall } from "../examples/stackfall/stackfall.mjs";

const PROMPTS = { lvgl: () => lvglPrompt(), standard: () => standardPrompt() };
const KEYS = new Set(["up", "down", "left", "right", "enter", "esc", "next", "prev", "backspace", "del", "home", "end"]);
// The latency readout times input to the next device event. Input made while the link is
// down, or input that produced no event within this window (a tap on a label), is not
// timed, so a later event cannot report a stale, inflated delay.
const INPUT_WINDOW_MS = 250; // the device answers within a few 16 ms polls

/**
 * @param {object} o
 * @param {object} o.transport  the device's protocol transport
 * @param {object} o.sim        the device's simulator commands (host/sim-driver.mjs)
 * @param {{w:number,h:number}} o.screen
 * @param {Array<{id,title,group,library,text,edit}>} o.programs
 * @param {(type: string, data: unknown) => void} o.broadcast  events for the page
 * @param {() => boolean} [o.watching]  whether anyone is looking (metrics are skipped otherwise)
 * @param {object|null} [o.model]  { baseURL, model, apiKey } for "Ask model", or null
 */
export function createSession(o) {
  const { sim, broadcast } = o;
  const W = o.screen.w;
  const H = o.screen.h;
  let programs = o.programs;
  const recorder = createRecorder();
  const stackfall = createStackfall();
  let wireBuf = [];
  let lastInputAt = null;
  let lastLatency = null;
  let state = { id: 0, program: null, text: "", sent: 0, mode: "statement", cps: 60, state: "idle", unplugged: false, kind: "replay" };
  let abort = null;
  // The demo's "try this": a control operated while the answer is still arriving, checked
  // on the device when the stream ends (same value, still focused). Also feeds the timeline.
  let trial = { id: 0, t0: 0, inputs: [], adjusted: null };
  let timelineSent = { id: -1, n: -1, inputs: -1 };

  const markInput = () => {
    if (state.unplugged) return;
    const now = performance.now();
    if (lastInputAt == null || now - lastInputAt > INPUT_WINDOW_MS) lastInputAt = now; // first input not yet answered
  };

  const gw = createGateway({
    transport: o.transport,
    tools: { ...recorder.tools, ...stackfall.tools },
    onAction: (e) => broadcast("action", e),
    onError: (errors) => broadcast("errors", errors),
    onDeviceError: (e) => broadcast("log", { level: "warn", text: `device rejected ${e.op} ${e.id}: ${e.code}` }),
    onWire: (w) => {
      if (w.dir === "in" && w.line.startsWith("EV ") && state.state === "streaming") noteStreamInput(w.line);
      if (w.dir === "in" && w.line.startsWith("EV ") && lastInputAt != null) {
        const ms = performance.now() - lastInputAt;
        lastInputAt = null;
        if (ms <= INPUT_WINDOW_MS) lastLatency = +ms.toFixed(1);
      }
      wireBuf.push(w);
      if (wireBuf.length > 400) wireBuf = wireBuf.slice(-400);
    },
  });

  function noteStreamInput(line) {
    const ev = decodeDeviceLine(line);
    if (ev.type !== "EV" || trial.id !== state.id) return;
    const w = gw.timeline().find((t) => t.id === ev.id);
    const at = { chars: state.sent, ms: +(performance.now() - trial.t0).toFixed(1), label: w?.label || w?.key || w?.kind || "", event: ev.event };
    if (trial.inputs.length < 64) trial.inputs.push(at);
    if (ev.event !== "change" || !w?.key) return;
    const first = !trial.adjusted;
    trial.adjusted = { id: ev.id, key: w.key, label: w.label || w.key, kind: w.kind, value: ev.value, chars: state.sent, widgetsBefore: gw.timeline().length, movedFocus: false };
    if (first) broadcast("trial", { step: "adjusted", stream: state.id, ...trial.adjusted, total: state.text.length });
  }

  // When the stream ends: is the control the user operated still focused, with their value?
  async function verifyTrial(id) {
    const a = trial.adjusted;
    if (!a || trial.id !== id) return;
    try {
      await gw.settled().catch(() => {});
      const [focus, tree] = await Promise.all([sim.focus(), sim.dump()]);
      const node = findKey(tree, a.key);
      const widgetsAfter = gw.timeline().length - a.widgetsBefore;
      broadcast("trial", {
        step: "verified", stream: id, key: a.key, label: a.label, kind: a.kind, shown: shownValue(node), sentValue: a.value,
        keptValue: node != null && same(node.value, a.value), keptFocus: focus.key === a.key, movedFocus: a.movedFocus, widgetsAfter, chars: a.chars, total: state.text.length,
      });
    } catch {
      /* the device restarted */
    }
  }

  function sourceState() {
    return {
      program: state.program,
      text: state.text,
      sent: state.sent,
      mode: state.mode,
      cps: state.cps,
      state: state.state,
      unplugged: state.unplugged,
      kind: state.kind,
      library: state.library ?? "lvgl",
      stream: state.id,
      edit: !!programs.find((p) => p.id === state.program)?.edit,
    };
  }

  async function play({ program, text, mode = "statement", cps = 60 }) {
    abort?.abort();
    const ctl = new AbortController();
    abort = ctl;
    const p = text === undefined ? programs.find((x) => x.id === program) : null;
    const src = text ?? p?.text ?? "";
    const library = p?.library ?? detectLibrary(src);
    gw.library = LIBRARIES[library];
    if (state.unplugged) await replug();
    if (program === "recording-timer") recorder.reset();
    if (program === "stackfall") stackfall.reset();
    state = { ...state, id: state.id + 1, program: p ? program : "custom", library, text: src, sent: 0, mode, cps, state: "streaming", kind: "replay" };
    trial = { id: state.id, t0: performance.now(), inputs: [], adjusted: null };
    // Each panel program runs on its own example firmware; other programs on a bare device.
    sim.profile?.(p?.device ?? (library === "lvgl" ? "studio" : "none"));
    const chunks = chunkers[mode](src, { seed: Date.now() & 0xffff });
    gw.begin();
    broadcast("source", sourceState());
    for (const c of chunks) {
      if (ctl.signal.aborted) return;
      gw.push(c);
      state.sent += c.length;
      broadcast("source", { sent: state.sent, state: state.state });
      if (cps > 0) await new Promise((r) => setTimeout(r, Math.max(1, (1000 * c.length) / cps)));
    }
    if (ctl.signal.aborted) return;
    gw.end();
    state.state = "done";
    broadcast("source", sourceState());
    verifyTrial(state.id);
  }

  async function askModel(prompt, library = "standard") {
    if (!o.model) throw new Error("no model configured: set OPENUI_LVGL_MODEL_URL, OPENUI_LVGL_MODEL and OPENUI_LVGL_API_KEY");
    abort?.abort();
    const ctl = new AbortController();
    abort = ctl;
    if (!LIBRARIES[library]) library = "standard";
    gw.library = LIBRARIES[library];
    if (state.unplugged) await replug();
    state = { ...state, id: state.id + 1, program: "model", library, text: "", sent: 0, state: "streaming", kind: "model" };
    trial = { id: state.id, t0: performance.now(), inputs: [], adjusted: null };
    sim.profile?.(library === "lvgl" ? "studio" : "none");
    gw.begin();
    broadcast("source", sourceState());
    try {
      for await (const delta of streamCompletion({ ...o.model, system: PROMPTS[library](), user: prompt, signal: ctl.signal })) {
        state.text += delta;
        state.sent = state.text.length;
        gw.push(delta);
        broadcast("source", { text: state.text, sent: state.sent, state: "streaming" });
      }
      gw.end();
      state.state = "done";
      verifyTrial(state.id);
    } catch (e) {
      if (ctl.signal.aborted) return;
      gw.cancel();
      state.state = "cancelled";
      broadcast("log", { level: "error", text: `model: ${e.message}` });
    }
    broadcast("source", sourceState());
  }

  function cut() {
    if (state.state !== "streaming") return;
    abort?.abort();
    gw.cancel();
    state.state = "cancelled";
    broadcast("source", sourceState());
  }

  async function unplug() {
    if (state.unplugged) return;
    await gw.settled().catch(() => {});
    gw.linkDown();
    sim.link(false);
    state.unplugged = true;
    lastInputAt = null;
    broadcast("source", { unplugged: true });
  }

  async function replug() {
    if (!state.unplugged) return;
    sim.link(true);
    gw.linkUp();
    state.unplugged = false;
    broadcast("source", { unplugged: false });
  }

  function applyEdit() {
    const p = programs.find((x) => x.id === state.program);
    if (!p?.edit || state.state === "streaming") return;
    state.text = gw.edit(p.edit);
    state.sent = state.text.length;
    state.state = "edited";
    broadcast("source", sourceState());
  }

  // Metrics and the protocol log, four times a second while someone watches.
  const metrics = setInterval(async () => {
    if (o.watching && !o.watching()) return;
    try {
      const [stats, host] = await Promise.all([sim.stats(), sim.host()]);
      broadcast("metrics", { gateway: gw.stats(), device: stats, host, inputToEventMs: lastLatency, screen: { w: W, h: H } });
      const tl = gw.timeline();
      if (timelineSent.id !== state.id || timelineSent.n !== tl.length || timelineSent.inputs !== trial.inputs.length) {
        timelineSent = { id: state.id, n: tl.length, inputs: trial.inputs.length };
        broadcast("timeline", { stream: state.id, total: state.text.length, kind: state.kind, cps: state.cps, items: tl, inputs: trial.inputs });
      }
      if (wireBuf.length) {
        broadcast("wire", wireBuf);
        wireBuf = [];
      }
    } catch {
      /* the device is restarting */
    }
  }, 250);

  async function onInput(m) {
    // After the "try this" change, a Tab or a press elsewhere is the user moving focus, not the stream.
    if (trial.adjusted && ((m.type === "key" && (m.name === "next" || m.name === "prev")) || (m.type === "ptr" && m.pressed))) trial.adjusted.movedFocus = true;
    switch (m.type) {
      case "ptr":
        sim.pointer(Math.max(0, Math.min(W - 1, m.x)), Math.max(0, Math.min(H - 1, m.y)), !!m.pressed);
        if (!m.pressed) markInput();
        break;
      case "key":
        if (KEYS.has(m.name)) {
          sim.key(m.name);
          markInput();
        }
        break;
      case "text":
        if (typeof m.text === "string" && m.text.length <= 64) {
          sim.text(m.text);
          markInput();
        }
        break;
      case "enc":
        sim.encoder(Math.max(-8, Math.min(8, m.diff | 0)));
        markInput();
        break;
      case "encbtn":
        sim.encoderButton(!!m.pressed);
        break;
      default:
        throw new Error("unknown input");
    }
  }

  async function onControl(m) {
    switch (m.cmd) {
      case "play":
        play({ program: m.program, text: typeof m.text === "string" ? m.text.slice(0, 20000) : undefined, mode: chunkers[m.mode] ? m.mode : "statement", cps: Number(m.cps) || 0 });
        break;
      case "cut":
        cut();
        break;
      case "unplug":
        await (m.on ? unplug() : replug());
        break;
      case "edit":
        applyEdit();
        break;
      case "ask":
        askModel(String(m.prompt ?? "").slice(0, 2000), m.library);
        break;
      default:
        throw new Error("unknown command");
    }
  }

  return {
    gw,
    sim,
    /** Connect to the device and start sending screen updates. */
    async start() {
      await gw.connect();
      sim.frames(true);
    },
    /** What a page needs when it connects. */
    init: () => ({
      screen: { w: W, h: H },
      programs: programs.map(({ id, title, group, library, text }) => ({ id, title, group, library, length: text.length })),
      model: !!o.model,
      device: gw.device,
    }),
    sourceState,
    onInput,
    onControl,
    play,
    setPrograms(list) {
      programs = list;
    },
    stop() {
      clearInterval(metrics);
      abort?.abort();
    },
  };
}

function findKey(nodes, key) {
  for (const n of nodes ?? []) {
    if (n.key === key) return n;
    const hit = findKey(n.children, key);
    if (hit) return hit;
  }
  return null;
}

// Device values: numbers are scaled by 10^dec, toggles are true/false in the dump and 0/1 on the wire.
const same = (a, b) => (typeof a === "boolean" ? Number(a) : a) === (typeof b === "boolean" ? Number(b) : b);
function shownValue(n) {
  if (!n) return null;
  if (typeof n.value === "boolean") return n.value ? "on" : "off";
  if (typeof n.value === "number") return (n.dec ? (n.value / 10 ** n.dec).toFixed(n.dec) : String(n.value)) + (n.unit ?? "");
  return n.value == null ? null : `"${n.value}"`;
}
