#!/usr/bin/env node
// openui-lvgl command line: run the simulator, replay a program headlessly,
// run the conformance suite or the streaming benchmark.
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const [cmd, ...rest] = process.argv.slice(2);
const run = (script, args) =>
  new Promise((resolve) => spawn(process.execPath, [root + script, ...args], { stdio: "inherit" }).on("exit", (c) => resolve(c ?? 1)));

const usage = `usage: openui-lvgl <command>
  sim [--port 8080] [--width 480 --height 320]   interactive simulator in the browser
  replay <file.oui> [--mode char|irregular|statement|whole] [--library lvgl|standard] [--snap out.ppm]
                                                 stream a program into a headless device and print its widget tree
                                                 (the library is detected from the component names unless given)
  conformance                                    OpenUI 1.0 fixtures (program, native mount, native interaction)
  bench                                          streaming measurements
  prompt [--library lvgl|standard]               print the system prompt for a model writing for the device`;

switch (cmd) {
  case "sim":
    process.exitCode = await run("sim/server.mjs", rest);
    break;
  case "conformance":
    process.exitCode = await run("conformance/run.mjs", rest);
    break;
  case "bench":
    process.exitCode = await run("bench/stream-bench.mjs", rest);
    break;
  case "prompt": {
    const lib = rest.includes("--library") ? rest[rest.indexOf("--library") + 1] : "lvgl";
    const { lvglPrompt } = await import("../host/library.mjs");
    const { standardPrompt } = await import("../host/standard/index.mjs");
    console.log(lib === "standard" ? standardPrompt() : lvglPrompt());
    break;
  }
  case "replay": {
    const file = rest.find((a) => !a.startsWith("--"));
    if (!file) {
      console.error(usage);
      process.exit(2);
    }
    const opt = (n, d) => (rest.includes(n) ? rest[rest.indexOf(n) + 1] : d);
    const { createGateway, spawnSimulator, replay, detectLibrary, LIBRARIES } = await import("../host/index.mjs");
    const source = readFileSync(file, "utf8");
    const library = LIBRARIES[opt("--library", detectLibrary(source))] ?? LIBRARIES.lvgl;
    const { transport, sim } = spawnSimulator();
    const gw = createGateway({ transport, library, onAction: (e) => console.error("action", JSON.stringify(e)), onError: (e) => e.length && console.error("errors", JSON.stringify(e)) });
    await gw.connect();
    await replay(gw, source, { mode: opt("--mode", "statement") });
    await gw.settled();
    sim.tick(50);
    console.log(JSON.stringify(await sim.dump(), null, 2));
    console.error("stats", JSON.stringify(gw.stats()));
    if (opt("--snap")) console.error("snapshot", await sim.snap(opt("--snap")));
    gw.close();
    await sim.close();
    break;
  }
  default:
    console.log(usage);
    process.exitCode = cmd ? 2 : 0;
}
