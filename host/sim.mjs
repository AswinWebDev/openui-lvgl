// Spawn the native device simulator (build/oui-sim) and talk to it: protocol
// lines go through `transport` (hand it to createGateway), simulator commands
// (time, pointer, keys, encoder, dumps, snapshots) through the returned `sim`.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const SIM_BINARY = fileURLToPath(new URL("../build/oui-sim", import.meta.url));

/**
 * @param {object} [o]
 * @param {number} [o.width] @param {number} [o.height] @param {number} [o.nodes]
 * @param {boolean} [o.realtime] LVGL time follows the wall clock (interactive use)
 * @param {boolean} [o.keyboard] on-screen keyboard for text inputs
 * @param {(f: {x:number,y:number,w:number,h:number,data:string}) => void} [o.onFrame] dirty rectangles, RGB565 base64
 * @param {(text: string) => void} [o.onStderr]
 */
export function spawnSimulator(o = {}) {
  const binary = o.binary ?? SIM_BINARY;
  if (!existsSync(binary)) throw new Error(`${binary} not found: run make`);
  const args = [];
  if (o.width) args.push("--width", String(o.width));
  if (o.height) args.push("--height", String(o.height));
  if (o.nodes) args.push("--nodes", String(o.nodes));
  if (o.realtime) args.push("--realtime");
  if (o.keyboard) args.push("--keyboard");
  const child = spawn(binary, args, { stdio: ["pipe", "pipe", "pipe"] });
  let onLine = () => {};
  const waiting = []; // replies arrive in command order: [{ word, resolve }]
  let buf = "";
  let closed = false;
  const exited = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
  exited.then(() => {
    closed = true;
    for (const w of waiting.splice(0)) w.reject(new Error("simulator exited"));
  });

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (line.startsWith("!frame ")) {
        if (o.onFrame) {
          const [x, y, w, h, data] = line.slice(7).split(" ");
          o.onFrame({ x: +x, y: +y, w: +w, h: +h, data });
        }
      } else if (line.startsWith("!")) {
        const sp = line.indexOf(" ");
        const word = line.slice(1, sp < 0 ? undefined : sp);
        const rest = sp < 0 ? "" : line.slice(sp + 1);
        const i = waiting.findIndex((w) => w.word === word || word === "error");
        if (i >= 0) {
          const [w] = waiting.splice(i, 1);
          if (word === "error") w.reject(new Error(rest));
          else w.resolve(rest);
        }
      } else onLine(line);
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (t) => (o.onStderr ? o.onStderr(t) : process.stderr.write(t)));
  child.stdin.on("error", () => {}); // a closed pipe surfaces through `exited`

  const write = (text) => {
    if (!closed) child.stdin.write(text);
  };

  const transport = {
    send: write,
    onLine(cb) {
      onLine = cb;
    },
    close() {
      write("!quit\n");
    },
  };

  const command = (line) => write(line + "\n");
  const query = (line, word) =>
    new Promise((resolve, reject) => {
      if (closed) return reject(new Error("simulator exited"));
      waiting.push({ word, resolve, reject });
      command(line);
    });
  const quote = (s) => '"' + String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n") + '"';
  let syncN = 0;

  const sim = {
    child,
    exited,
    command,
    /** Advance simulated time (manual clock): LVGL timers, input devices and rendering run. */
    tick: (ms = 30) => command(`!tick ${ms}`),
    /** Wait until every line written so far has been processed. */
    sync: () => query(`!sync ${++syncN}`, "synced"),
    async dump() {
      return JSON.parse(await query("!dump", "dump"));
    },
    async stats() {
      return JSON.parse(await query("!stats", "stats"));
    },
    async host() {
      return JSON.parse(await query("!host", "host"));
    },
    async focus() {
      const [key, mode] = (await query("!focus", "focus")).split(" ");
      return { key: key === "-" ? null : key, editing: mode === "edit" };
    },
    async find(key) {
      const parts = (await query(`!find ${key}`, "found")).split(" ");
      if (parts[1] === "-") return null;
      const [x, y, w, h, textLength] = parts.slice(1).map(Number);
      return { x, y, w, h, textLength };
    },
    snap: (path) => query(`!snap ${path}`, "snapped"),
    frames: (on) => command(`!frames ${on ? 1 : 0}`),
    /** Unplug (false) or reconnect (true) the gateway link; the device keeps running. */
    link: (on) => command(`!link ${on ? 1 : 0}`),
    pointer: (x, y, pressed) => command(`!ptr ${Math.round(x)} ${Math.round(y)} ${pressed ? 1 : 0}`),
    /** Press and release keypad keys: right, left, up, down, enter, esc, next, prev, backspace, home, end. */
    key: (name, count = 1) => command(`!key ${name} ${count}`),
    text: (s) => command(`!text ${quote(s)}`),
    encoder: (diff) => command(`!enc ${diff}`),
    encoderButton: (pressed) => command(`!encbtn ${pressed ? 1 : 0}`),

    /** A native pointer click at the centre of the widget with this key. */
    async click(key, { ms = 40 } = {}) {
      const at = await sim.find(key);
      if (!at) throw new Error(`no widget with key ${key}`);
      sim.pointer(at.x, at.y, true);
      sim.tick(ms);
      sim.pointer(at.x, at.y, false);
      sim.tick(ms);
      return at;
    },
    /** Focus a text field with the pointer, then replace its text using native key events. */
    async type(key, text) {
      const at = await sim.click(key);
      sim.key("end");
      if (at.textLength) sim.key("backspace", at.textLength);
      if (text) sim.text(text);
      sim.tick(40);
    },
    async close() {
      if (!closed) write("!quit\n");
      child.stdin.end();
      await exited;
    },
  };
  return { transport, sim };
}
