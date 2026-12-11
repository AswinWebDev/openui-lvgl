// Interactive desktop simulator: the native LVGL device (build/oui-sim, real
// time) and the gateway, with a browser page that shows the device screen,
// the incoming OpenUI source and the protocol, and sends pointer, keyboard and
// encoder input to the device. No dependencies beyond Node. The session logic is
// shared with the static web demo (sim/session.mjs).
//
//   node sim/server.mjs [--port 8080] [--width 480 --height 320]
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSimulator } from "../host/sim.mjs";
import { modelConfigFromEnv } from "../host/model.mjs";
import { loadPrograms } from "./programs.mjs";
import { createSession } from "./session.mjs";

process.env.OPENUI_TELEMETRY_DISABLED = "1";
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const WEB = path.join(ROOT, "sim/web");
const args = process.argv.slice(2);
const arg = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const PORT = Number(arg("--port", process.env.PORT ?? 8080));
const W = Number(arg("--width", 480));
const H = Number(arg("--height", 320));

// ─── Clients (server-sent events) ───

const clients = new Set();
function broadcast(type, data) {
  const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(msg);
}

// ─── Device, gateway and session ───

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

const session = createSession({
  transport,
  sim,
  screen: { w: W, h: H },
  programs: loadPrograms(),
  broadcast,
  watching: () => clients.size > 0,
  model: modelConfigFromEnv(),
});

// ─── HTTP ───

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};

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

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (req.method === "GET" && url.pathname === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      clients.add(res);
      req.on("close", () => clients.delete(res));
      const write = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
      write("init", session.init());
      write("frame", { x: 0, y: 0, w: W, h: H, data: fb.toString("base64") });
      write("source", session.sourceState());
      return;
    }
    if (req.method === "POST" && (url.pathname === "/input" || url.pathname === "/control")) {
      const m = await body(req);
      if (url.pathname === "/control" && m.cmd === "reload") session.setPrograms(loadPrograms());
      else await (url.pathname === "/input" ? session.onInput(m) : session.onControl(m));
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

await session.start();
server.listen(PORT, "127.0.0.1", () => {
  console.log(`OpenUI for LVGL simulator: http://localhost:${PORT}  (device ${W}x${H}, protocol v${session.gw.device.version})`);
  if (args.includes("--autoplay")) session.play({ program: session.init().programs[0]?.id, mode: "statement", cps: 60 });
});
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => sim.close().then(() => process.exit(0)));
