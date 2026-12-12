#!/usr/bin/env node
// Stream an OpenUI program to the ESP32-S3 firmware (examples/esp32s3-qemu) running in
// Espressif's QEMU: the gateway talks to the emulated chip over its UART, exactly as it
// would over USB serial to a board. Build the firmware first (make esp32).
//
//   node tools/esp32-qemu.mjs [program.oui] [options]
//     --mode statement|irregular|char   chunking of the replay (default statement)
//     --cps N                           replay speed in characters per second (default 60)
//     --keys "35%:right*3,70%:next"     keys to inject when that share of the answer has arrived
//                                       (QEMU has no touchscreen; the firmware reads a keypad)
//     --frames DIR --fps N              save the virtual display as PPM frames (QEMU screendump)
//     --headless                        no window (SDL's dummy video driver; frames still capture)
//     --hold S                          seconds to keep running after the stream ends (default 2)
//     --report FILE                     write the measurements as JSON
//
// Prints what the firmware reports (!boot, !stats) and the gateway's view of the stream.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createGateway } from "../host/gateway.mjs";
import { chunkers } from "../host/replay.mjs";
import { detectLibrary, LIBRARIES } from "../host/standard/index.mjs";

process.env.OPENUI_TELEMETRY_DISABLED = "1";
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const BUILD = path.join(ROOT, "examples/esp32s3-qemu/build");
const DEVICES = { "studio-light": "studio", greenhouse: "greenhouse", "recording-timer": "recorder" };

const argv = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i < 0 ? dflt : argv[i + 1];
};
const flag = (name) => argv.includes(`--${name}`);
const programPath = argv.find((a, i) => !a.startsWith("--") && !argv[i - 1]?.startsWith("--")) ?? path.join(ROOT, "examples/studio-light/program.oui");
const mode = opt("mode", "statement");
const cps = Number(opt("cps", 60));
const hold = Number(opt("hold", 2));
const framesDir = opt("frames", null);
const fps = Number(opt("fps", 10));
const reportFile = opt("report", null);
const keys = (opt("keys", "") || "")
  .split(",")
  .filter(Boolean)
  .map((k) => {
    const m = /^(\d+(?:\.\d+)?)%:(\w+)(?:\*(\d+))?$/.exec(k.trim());
    if (!m) throw new Error(`--keys: cannot read "${k}" (want 35%:right*3)`);
    return { at: Number(m[1]) / 100, name: m[2], count: Number(m[3] ?? 1), sent: false };
  });

// ─── QEMU ───

function findQemu() {
  if (process.env.QEMU_XTENSA) return process.env.QEMU_XTENSA;
  const base = path.join(process.env.IDF_TOOLS_PATH ?? path.join(os.homedir(), ".espressif"), "tools/qemu-xtensa");
  if (existsSync(base))
    for (const v of readdirSync(base).sort().reverse()) {
      const bin = path.join(base, v, "qemu/bin/qemu-system-xtensa");
      if (existsSync(bin)) return bin;
    }
  throw new Error("qemu-system-xtensa not found: install it with idf_tools.py install qemu-xtensa, or set QEMU_XTENSA");
}

const flash = path.join(BUILD, "qemu_flash.bin");
const efuse = path.join(BUILD, "qemu_efuse.bin");
if (!existsSync(flash)) throw new Error(`${path.relative(ROOT, flash)} missing: run make esp32 first`);

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
const serialPort = await freePort();
const monitorPort = await freePort();

const qemuArgs = [
  "-M", "esp32s3",
  "-m", "32M",
  "-drive", `file=${flash},if=mtd,format=raw`,
  ...(existsSync(efuse) ? ["-drive", `file=${efuse},if=none,format=raw,id=efuse`, "-global", "driver=nvram.esp32s3.efuse,property=drive,value=efuse"] : []),
  "-global", "driver=timer.esp32s3.timg,property=wdt_disable,value=true",
  "-serial", `tcp:127.0.0.1:${serialPort},server=on,wait=on`,
  "-monitor", `tcp:127.0.0.1:${monitorPort},server=on,wait=off`,
  // The virtual panel needs a display backend: an SDL window, or SDL's dummy driver (headless).
  "-display", "sdl",
];
const qemu = spawn(findQemu(), qemuArgs, {
  stdio: ["ignore", "inherit", "inherit"],
  env: flag("headless") ? { ...process.env, SDL_VIDEODRIVER: "dummy" } : process.env,
});
let qemuExited = false;
qemu.on("exit", (code) => {
  qemuExited = true;
  if (!done) {
    console.error(`qemu exited (${code})`);
    process.exit(1);
  }
});
let done = false;

const connect = async (port) => {
  for (let i = 0; i < 100; i++) {
    try {
      return await new Promise((resolve, reject) => {
        const s = net.connect(port, "127.0.0.1", () => resolve(s));
        s.once("error", reject);
      });
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error(`cannot connect to qemu on port ${port}`);
};

// ─── The serial line: protocol lines to the gateway, firmware lines (!boot, !stats) here ───

const serial = await connect(serialPort);
const firmware = { boot: null, stats: null };
let statsWaiter = null;
let bootWaiter = null;
let onProtocolLine = () => {};
let lineBuf = "";
const PROTOCOL = /^(READY|ACK|EV|ERR|PONG)\b/;
serial.on("data", (chunk) => {
  lineBuf += chunk.toString("utf8");
  let nl;
  while ((nl = lineBuf.indexOf("\n")) >= 0) {
    const line = lineBuf.slice(0, nl).replace(/\r$/, "");
    lineBuf = lineBuf.slice(nl + 1);
    if (PROTOCOL.test(line)) onProtocolLine(line);
    else if (line.startsWith("!boot ")) {
      firmware.boot = line.slice(6);
      console.log(`firmware: ${firmware.boot}`);
      bootWaiter?.();
    } else if (line.startsWith("!stats ")) {
      firmware.stats = JSON.parse(line.slice(7));
      statsWaiter?.(firmware.stats);
    } else if (line.trim()) console.error(`\x1b[2mdevice: ${line}\x1b[0m`);
  }
});
const transport = {
  send: (text) => serial.write(text),
  onLine(cb) {
    onProtocolLine = cb;
  },
  close: () => serial.end(),
};
const firmwareStats = () =>
  new Promise((resolve) => {
    statsWaiter = resolve;
    serial.write("!stats\n");
  });

// ─── Frames from the virtual display ───

let monitor = null;
let frameTimer = null;
let frameNo = 0;
if (framesDir) {
  mkdirSync(framesDir, { recursive: true });
  monitor = await connect(monitorPort);
  monitor.on("data", () => {}); // HMP prompt and echoes
  frameTimer = setInterval(() => {
    const file = path.resolve(framesDir, `frame-${String(++frameNo).padStart(5, "0")}.ppm`);
    monitor.write(`screendump ${file}\n`);
  }, 1000 / fps);
}

// ─── Stream ───

const text = readFileSync(programPath, "utf8");
const library = detectLibrary(text);
const name = path.basename(path.dirname(programPath));
const device = DEVICES[name] ?? (library === "lvgl" ? "studio" : "none");
const gw = createGateway({ transport, onDeviceError: (e) => console.error(`device rejected ${e.op} ${e.id}: ${e.code}`) });
gw.library = LIBRARIES[library];
const t0 = performance.now();
// Talk only once the firmware says it is up: bytes sent while it boots are lost (and in QEMU,
// bytes arriving while the UART driver installs can stall it).
if (!firmware.boot) await new Promise((r) => (bootWaiter = r));
await gw.connect(10000);
const bootMs = performance.now() - t0;
console.log(`gateway: READY from the firmware ${(bootMs / 1000).toFixed(1)} s after power-on (QEMU boot)`);
serial.write(`!profile ${device}\n`);

gw.begin();
let sent = 0;
for (const c of chunkers[mode](text, { seed: 7 })) {
  gw.push(c);
  sent += c.length;
  for (const k of keys)
    if (!k.sent && sent / text.length >= k.at) {
      k.sent = true;
      serial.write(`!key ${k.name} ${k.count}\n`);
      console.log(`input: ${k.name} x${k.count} at ${Math.round((100 * sent) / text.length)}% of the answer`);
    }
  if (cps > 0) await new Promise((r) => setTimeout(r, (1000 * c.length) / cps));
}
gw.end();
await gw.settled().catch(() => {});
await new Promise((r) => setTimeout(r, hold * 1000));

const stats = await firmwareStats();
// The build's sizes (make esp32 writes them with idf.py size and size-components).
const build = (() => {
  const sizeFile = path.join(BUILD, "size.json");
  const compFile = path.join(BUILD, "size-components.json");
  if (!existsSync(sizeFile) || !existsSync(compFile)) return null;
  const layout = JSON.parse(readFileSync(sizeFile, "utf8")).layout;
  const diram = layout.find((l) => l.name === "DIRAM");
  const comp = JSON.parse(readFileSync(compFile, "utf8"))["libopenui-lvgl.a"];
  const mem = (t) => comp?.memory_types?.[t]?.size ?? 0;
  return {
    app_bin: statSync(path.join(BUILD, "openui_lvgl_esp32s3.bin")).size,
    static_ram: diram.parts[".bss"].size + diram.parts[".data"].size, // includes LVGL's heap pool
    renderer: { code: mem("Flash Code"), rodata: mem("Flash Data"), ram: mem("DIRAM") + mem("IRAM") },
  };
})();
const g = gw.stats();
const report = {
  date: new Date().toISOString().slice(0, 10),
  target: "ESP32-S3 in Espressif QEMU (emulated: timing is not a board's)",
  program: path.relative(ROOT, programPath),
  library,
  mode,
  cps,
  firmware: firmware.boot,
  build,
  device: stats,
  gateway: { ops: g.ops, bytes: g.bytes, nodes: g.nodes, firstWidgetChars: g.firstWidgetChars, firstInteractiveChars: g.firstInteractiveChars, chars: g.chars, deviceErrors: g.deviceErrors },
  keys: keys.map(({ at, name, count }) => ({ at, name, count })),
  frames: framesDir ? frameNo : 0,
};
console.log(JSON.stringify(report, null, 2));
if (reportFile) writeFileSync(reportFile, JSON.stringify(report, null, 2) + "\n");

done = true;
clearInterval(frameTimer);
gw.close();
serial.end();
monitor?.end();
if (!qemuExited) qemu.kill("SIGTERM");
