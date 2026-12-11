// Interactive desktop simulator: the native LVGL device (build/oui-sim, real
// time) and the gateway, with a browser page that shows the device screen,
// the incoming OpenUI source and the protocol, and sends pointer, keyboard and
// encoder input to the device. No dependencies beyond Node.
//
//   node sim/server.mjs [--port 8080] [--width 480 --height 320]
import { createServer } from "node:http";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createGateway } from "../host/gateway.mjs";
import { chunkers } from "../host/replay.mjs";
import { spawnSimulator } from "../host/sim.mjs";
import { lvglPrompt } from "../host/library.mjs";
import { modelConfigFromEnv, streamCompletion } from "../host/model.mjs";
import { createRecorder } from "../examples/recording-timer/recorder.mjs";

process.env.OPENUI_TELEMETRY_DISABLED = "1";
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const WEB = path.join(ROOT, "sim/web");
const args = process.argv.slice(2);
const arg = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const PORT = Number(arg("--port", process.env.PORT ?? 8080));
const W = Number(arg("--width", 480));
const H = Number(arg("--height", 320));

// ─── Programs ───

function loadPrograms() {
  const dir = path.join(ROOT, "examples");
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(path.join(dir, d.name, "program.oui")))
    .map((d) => {
      const p = path.join(dir, d.name);
      const edit = path.join(p, "edit.oui");
      return {
        id: d.name,
        title: d.name.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase()),
        text: readFileSync(path.join(p, "program.oui"), "utf8"),
        edit: existsSync(edit) ? readFileSync(edit, "utf8") : null,
      };
    })
    .sort((a, b) => (a.id === "studio-light" ? -1 : b.id === "studio-light" ? 1 : a.id.localeCompare(b.id)));
}
let programs = loadPrograms();

// ─── Clients (server-sent events) ───

const clients = new Set();
function broadcast(type, data) {
  const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(msg);
}

// ─── Device and gateway ───

const fb = Buffer.alloc(W * H * 2); // server copy of the screen, for clients that join late
const { transport, sim } = spawnSimulator({
  width: W,
  height: H,
  realtime: true,
  onFrame: (f) => {
    const raw = Buffer.from(f.data, "base64");
    for (let y = 0; y < f.h; y++) raw.copy(fb, ((f.y + y) * W + f.x) * 2, y * f.w * 2, (y + 1) * f.w * 2);
    broadcast("frame", f);
  },
});
sim.exited.then(({ code, signal }) => {
  console.error(`device simulator exited (${signal ?? code})`);
  process.exit(1);
});

const recorder = createRecorder();
let wireBuf = [];
let lastInputAt = null;
let lastLatency = null;
const gw = createGateway({
  transport,
  tools: recorder.tools,
  onAction: (e) => broadcast("action", e),
  onError: (errors) => broadcast("errors", errors),
  onDeviceError: (e) => broadcast("log", { level: "warn", text: `device rejected ${e.op} ${e.id}: ${e.code}` }),
  onWire: (w) => {
    if (w.dir === "in" && w.line.startsWith("EV ") && lastInputAt != null) {
      lastLatency = +(performance.now() - lastInputAt).toFixed(1);
      lastInputAt = null;
    }
    wireBuf.push(w);
    if (wireBuf.length > 400) wireBuf = wireBuf.slice(-400);
  },
});

// ─── Streaming a program ───

let session = { id: 0, program: null, text: "", sent: 0, mode: "statement", cps: 60, state: "idle", unplugged: false, kind: "replay" };
let abort = null;

function sourceState() {
  return {
    program: session.program,
    text: session.text,
    sent: session.sent,
    mode: session.mode,
    cps: session.cps,
    state: session.state,
    unplugged: session.unplugged,
    kind: session.kind,
    edit: !!programs.find((p) => p.id === session.program)?.edit,
  };
}

async function play({ program, text, mode = "statement", cps = 60 }) {
  abort?.abort();
  const ctl = new AbortController();
  abort = ctl;
  const p = programs.find((x) => x.id === program);
  const src = text ?? p?.text ?? "";
  if (session.unplugged) await replug();
  if (program === "recording-timer") recorder.reset();
  session = { ...session, id: session.id + 1, program: program ?? "custom", text: src, sent: 0, mode, cps, state: "streaming", kind: "replay" };
  const chunks = chunkers[mode](src, { seed: Date.now() & 0xffff });
  gw.begin();
  broadcast("source", sourceState());
  for (const c of chunks) {
    if (ctl.signal.aborted) return;
    gw.push(c);
    session.sent += c.length;
    broadcast("source", { sent: session.sent, state: session.state });
    if (cps > 0) await new Promise((r) => setTimeout(r, Math.max(1, (1000 * c.length) / cps)));
  }
  if (ctl.signal.aborted) return;
  gw.end();
  session.state = "done";
  broadcast("source", sourceState());
}

async function askModel(prompt) {
  const cfg = modelConfigFromEnv();
  if (!cfg) throw new Error("no model configured: set OPENUI_LVGL_MODEL_URL, OPENUI_LVGL_MODEL and OPENUI_LVGL_API_KEY");
  abort?.abort();
  const ctl = new AbortController();
  abort = ctl;
  session = { ...session, id: session.id + 1, program: "model", text: "", sent: 0, state: "streaming", kind: "model" };
  gw.begin();
  broadcast("source", sourceState());
  try {
    for await (const delta of streamCompletion({ ...cfg, system: lvglPrompt(), user: prompt, signal: ctl.signal })) {
      session.text += delta;
      session.sent = session.text.length;
      gw.push(delta);
      broadcast("source", { text: session.text, sent: session.sent, state: "streaming" });
    }
    gw.end();
    session.state = "done";
  } catch (e) {
    if (ctl.signal.aborted) return;
    gw.cancel();
    session.state = "cancelled";
    broadcast("log", { level: "error", text: `model: ${e.message}` });
  }
  broadcast("source", sourceState());
}

function cut() {
  if (session.state !== "streaming") return;
  abort?.abort();
  gw.cancel();
  session.state = "cancelled";
  broadcast("source", sourceState());
}

async function unplug() {
  if (session.unplugged) return;
  await gw.settled().catch(() => {});
  gw.linkDown();
  sim.link(false);
  session.unplugged = true;
  broadcast("source", { unplugged: true });
}

async function replug() {
  if (!session.unplugged) return;
  sim.link(true);
  gw.linkUp();
  session.unplugged = false;
  broadcast("source", { unplugged: false });
}

function applyEdit() {
  const p = programs.find((x) => x.id === session.program);
  if (!p?.edit || session.state === "streaming") return;
  session.text = gw.edit(p.edit);
  session.sent = session.text.length;
  session.state = "edited";
  broadcast("source", sourceState());
}

// ─── Metrics ───

setInterval(async () => {
  if (!clients.size) return;
  try {
    const [stats, host] = await Promise.all([sim.stats(), sim.host()]);
    broadcast("metrics", { gateway: gw.stats(), device: stats, host, inputToEventMs: lastLatency, screen: { w: W, h: H } });
    if (wireBuf.length) {
      broadcast("wire", wireBuf);
      wireBuf = [];
    }
  } catch {
    /* simulator restarting */
  }
}, 250);

// ─── HTTP ───

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" };

function body(req) {
  return new Promise((resolve, reject) => {
    let s = "";
    req.setEncoding("utf8");
    req.on("data", (c) => {
      s += c;
      if (s.length > 1 << 20) reject(new Error("body too large"));
    });
    req.on("end", () => {
      try {
        resolve(s ? JSON.parse(s) : {});
      } catch (e) {
        reject(e);
      }
    });
  });
}

const KEYS = new Set(["up", "down", "left", "right", "enter", "esc", "next", "prev", "backspace", "del", "home", "end"]);

async function onInput(m) {
  switch (m.type) {
    case "ptr":
      sim.pointer(Math.max(0, Math.min(W - 1, m.x)), Math.max(0, Math.min(H - 1, m.y)), !!m.pressed);
      if (!m.pressed) lastInputAt ??= performance.now(); // first input not yet answered by an event
      break;
    case "key":
      if (KEYS.has(m.name)) {
        sim.key(m.name);
        lastInputAt ??= performance.now(); // first input not yet answered by an event
      }
      break;
    case "text":
      if (typeof m.text === "string" && m.text.length <= 64) {
        sim.text(m.text);
        lastInputAt ??= performance.now(); // first input not yet answered by an event
      }
      break;
    case "enc":
      sim.encoder(Math.max(-8, Math.min(8, m.diff | 0)));
      lastInputAt ??= performance.now(); // first input not yet answered by an event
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
      play({ program: m.program, text: typeof m.text === "string" ? m.text : undefined, mode: chunkers[m.mode] ? m.mode : "statement", cps: Number(m.cps) || 0 });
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
      askModel(String(m.prompt ?? "").slice(0, 2000));
      break;
    case "reload":
      programs = loadPrograms();
      break;
    default:
      throw new Error("unknown command");
  }
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (req.method === "GET" && url.pathname === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      clients.add(res);
      req.on("close", () => clients.delete(res));
      const write = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
      write("init", {
        screen: { w: W, h: H },
        programs: programs.map(({ id, title, text }) => ({ id, title, length: text.length })),
        model: !!modelConfigFromEnv(),
        device: gw.device,
      });
      write("frame", { x: 0, y: 0, w: W, h: H, data: fb.toString("base64") });
      write("source", sourceState());
      return;
    }
    if (req.method === "POST" && (url.pathname === "/input" || url.pathname === "/control")) {
      const m = await body(req);
      await (url.pathname === "/input" ? onInput(m) : onControl(m));
      res.writeHead(204).end();
      return;
    }
    if (req.method === "GET") {
      const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      const full = path.join(WEB, path.normalize(file));
      if (!full.startsWith(WEB) || !existsSync(full)) return res.writeHead(404).end("not found");
      res.writeHead(200, { "content-type": TYPES[path.extname(full)] ?? "application/octet-stream", "cache-control": "no-store" });
      res.end(readFileSync(full));
      return;
    }
    res.writeHead(405).end();
  } catch (e) {
    res.writeHead(400, { "content-type": "text/plain" }).end(String(e.message ?? e));
  }
});

await gw.connect();
sim.frames(true);
server.listen(PORT, "127.0.0.1", () => {
  console.log(`OpenUI for LVGL simulator: http://localhost:${PORT}  (device ${W}x${H}, protocol v${gw.device.version})`);
  if (args.includes("--autoplay")) play({ program: programs[0]?.id, mode: "statement", cps: 60 });
});
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => sim.close().then(() => process.exit(0)));
