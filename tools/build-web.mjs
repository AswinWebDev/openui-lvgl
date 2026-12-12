#!/usr/bin/env node
// Assemble the static web demo (`make web`): the simulator page, running the gateway
// and the session in the browser and the device as WebAssembly. The output folder
// is self-contained: serve it from any static host (GitHub Pages, Netlify, a USB
// stick with `python3 -m http.server`).
//
//   node tools/build-web.mjs [--out build-web/site]
//
// The layout mirrors the repository, so the modules' relative imports work unchanged;
// the page sits at the root with <base href="sim/web/">.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadPrograms } from "../sim/programs.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);
const OUT = path.resolve(ROOT, args.includes("--out") ? args[args.indexOf("--out") + 1] : "build-web/site");
const WASM = path.join(ROOT, "build-web");

for (const f of ["oui-sim.mjs", "oui-sim.wasm"])
  if (!existsSync(path.join(WASM, f))) throw new Error(`build-web/${f} missing: run make web`);

rmSync(OUT, { recursive: true, force: true });
const copy = (from, to = from) => {
  mkdirSync(path.dirname(path.join(OUT, to)), { recursive: true });
  cpSync(path.join(ROOT, from), path.join(OUT, to), { recursive: true });
};
/** Copy the files under `dir` whose names pass `keep`. */
const copyTree = (dir, to, keep) => {
  for (const name of readdirSync(path.join(ROOT, dir))) {
    const rel = path.join(dir, name);
    if (statSync(path.join(ROOT, rel)).isDirectory()) copyTree(rel, path.join(to, name), keep);
    else if (keep(name)) copy(rel, path.join(to, name));
  }
};

// The page and its modules, in the repository's layout.
for (const f of ["app.js", "style.css", "local.mjs", "device-wasm.mjs"]) copy(`sim/web/${f}`);
copy("sim/session.mjs");
copy("examples/recording-timer/recorder.mjs");
copy("examples/stackfall/stackfall.mjs");
copyTree("host", "host", (n) => n.endsWith(".mjs") || n === "LICENSE.upstream");
copy("build-web/oui-sim.mjs", "sim/web/oui-sim.mjs");
copy("build-web/oui-sim.wasm", "sim/web/oui-sim.wasm");

// The two npm dependencies, ES modules only, with their licences.
copyTree("node_modules/@openuidev/lang-core/dist", "lib/lang-core/dist", (n) => n.endsWith(".mjs") && n !== "postinstall.mjs");
copy("node_modules/@openuidev/lang-core/LICENSE", "lib/lang-core/LICENSE");
copyTree("node_modules/zod", "lib/zod", (n) => n.endsWith(".js"));
copy("node_modules/zod/LICENSE", "lib/zod/LICENSE");
copy("LICENSE");

// The example programs, as data.
writeFileSync(path.join(OUT, "sim/web/programs.json"), JSON.stringify(loadPrograms()));

// The page: the simulator's index.html, with an import map for the two packages, the
// in-page backend before app.js, and a line saying what this is.
let html = readFileSync(path.join(ROOT, "sim/web/index.html"), "utf8");
const importMap = {
  imports: {
    "@openuidev/lang-core": "../../lib/lang-core/dist/index.mjs",
    "@openuidev/lang-core/runtime": "../../lib/lang-core/dist/runtime.mjs",
    zod: "../../lib/zod/index.js",
    "zod/v4": "../../lib/zod/v4/index.js",
    "zod/v4/core": "../../lib/zod/v4/core/index.js",
  },
};
html = html
  .replace("<head>", `<head>\n<base href="sim/web/">`)
  .replace('<link rel="stylesheet" href="style.css">', `<link rel="stylesheet" href="style.css">\n<script type="importmap">${JSON.stringify(importMap)}</script>`)
  .replace('<script src="app.js"></script>', '<script type="module" src="local.mjs"></script>\n<script src="app.js" defer></script>')
  .replace(
    '<span class="dim">desktop simulator</span>',
    '<span class="dim">web demo · device compiled to WebAssembly, gateway in your browser</span>',
  );
for (const needle of ['<base href="sim/web/">', '"importmap"', "local.mjs", "WebAssembly"])
  if (!html.includes(needle)) throw new Error(`index.html changed: could not place ${needle}`);
writeFileSync(path.join(OUT, "index.html"), html);
writeFileSync(path.join(OUT, ".nojekyll"), ""); // GitHub Pages: serve the files as they are

const size = (dir) =>
  readdirSync(dir).reduce((n, f) => {
    const p = path.join(dir, f);
    return n + (statSync(p).isDirectory() ? size(p) : statSync(p).size);
  }, 0);
console.log(`${path.relative(ROOT, OUT)}: ${(size(OUT) / 1024 / 1024).toFixed(1)} MiB (wasm ${(statSync(path.join(WASM, "oui-sim.wasm")).size / 1024).toFixed(0)} KiB)`);
