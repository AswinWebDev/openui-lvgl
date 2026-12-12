// The device simulator's line contract, independent of how the device runs: a
// native process (host/sim.mjs) or a WebAssembly module in a browser
// (sim/web/device-wasm.mjs). Protocol lines go through `transport` (hand it to
// createGateway); simulator commands (time, pointer, keys, encoder, dumps,
// snapshots) through `sim`.

/**
 * @param {{ write(text: string): void, end(): void, exited: Promise<{ code: number|null, signal: string|null }> }} endpoint
 *        the device's stdin, and a promise that settles when it stops
 * @param {{ onFrame?: (f: {x:number,y:number,w:number,h:number,data:string}) => void }} [o]
 * @returns {{ transport: object, sim: object, stdout: (chunk: string) => void }} call `stdout` with
 *          whatever the device writes to its standard output
 */
export function createSimDriver(endpoint, o = {}) {
  let onLine = () => {};
  const waiting = []; // replies arrive in command order: [{ word, resolve }]
  let buf = "";
  let closed = false;
  const exited = endpoint.exited;
  exited.then(() => {
    closed = true;
    for (const w of waiting.splice(0)) w.reject(new Error("simulator exited"));
  });

  /** Text the device wrote to its stdout: protocol lines, frames and '!' replies. */
  const stdout = (chunk) => {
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
  };

  const write = (text) => {
    if (!closed) endpoint.write(text);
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
    /** Switch the simulated product (examples/device_host.h): studio, greenhouse, recorder or none. */
    profile: (name) => command(`!profile ${name}`),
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
      endpoint.end();
      await exited;
    },
  };
  return { transport, sim, stdout };
}
