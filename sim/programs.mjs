// The example programs the simulator offers: panel programs (examples/<name>/program.oui,
// with an optional edit.oui) and the official standard-library examples
// (examples/standard/*.oui). Node only: the web demo gets them as JSON at build time.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { detectLibrary } from "../host/standard/index.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
// The example firmware each panel runs on (examples/device_host.h); other programs run on a bare device.
const DEVICES = { "studio-light": "studio", greenhouse: "greenhouse", "recording-timer": "recorder", "tic-tac-toe": "none", stackfall: "none" };

// Games written as OpenUI programs: tic-tac-toe's rules are OpenUI Lang; Stackfall draws a game the gateway's tools run.
const GAMES = new Set(["tic-tac-toe", "stackfall"]);
const TITLES = { "tic-tac-toe": "Tic-tac-toe" };

const title = (name) => name.replace(/^\d+-/, "").replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase()).replace(/\bKpi\b/, "KPI");

export function loadPrograms() {
  const dir = path.join(ROOT, "examples");
  const panels = readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(path.join(dir, d.name, "program.oui")))
    .map((d) => {
      const p = path.join(dir, d.name);
      const edit = path.join(p, "edit.oui");
      const text = readFileSync(path.join(p, "program.oui"), "utf8");
      const library = detectLibrary(text);
      return {
        id: d.name,
        title: (TITLES[d.name] ?? title(d.name)) + (library === "standard" ? " (standard library)" : ""),
        group: GAMES.has(d.name) ? "Games" : "Device panels",
        library,
        device: DEVICES[d.name] ?? (library === "lvgl" ? "studio" : "none"),
        text,
        edit: existsSync(edit) ? readFileSync(edit, "utf8") : null,
      };
    })
    .sort((a, b) => (a.id === "studio-light" ? -1 : b.id === "studio-light" ? 1 : a.group.localeCompare(b.group) || a.id.localeCompare(b.id)));
  const stdDir = path.join(dir, "standard");
  const standard = existsSync(stdDir)
    ? readdirSync(stdDir)
        .filter((f) => f.endsWith(".oui"))
        .sort()
        .map((f) => ({
          id: `standard/${f.replace(/\.oui$/, "")}`,
          title: title(f.replace(/\.oui$/, "")),
          group: "Standard OpenUI examples",
          library: "standard",
          device: "none",
          text: readFileSync(path.join(stdDir, f), "utf8"),
          edit: null,
        }))
    : [];
  return [...panels, ...standard];
}
