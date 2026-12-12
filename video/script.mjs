// The promo video's script: the narration (one line per cue), the scenes it plays over,
// and the facts it shows. Numbers come from the measured reports, never from this file:
//   reports/conformance.json (make conformance), build/cm4/size.json (make size),
//   reports/esp32s3-qemu.json (make esp32-qemu), COVERAGE.md (the standard library count).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

export function facts() {
  const conf = JSON.parse(read("reports/conformance.json"));
  if (!existsSync(new URL("../build/cm4/size.json", import.meta.url))) execFileSync("bash", ["tools/size-report.sh"], { cwd: ROOT, stdio: "ignore" });
  const size = JSON.parse(read("build/cm4/size.json"));
  const std = /standard OpenUI library: (\d+) of (\d+) components/.exec(read("COVERAGE.md"));
  const espPath = new URL("../reports/esp32s3-qemu.json", import.meta.url);
  const esp = existsSync(espPath) ? JSON.parse(readFileSync(espPath, "utf8")) : null;
  return {
    l1: conf.tally.L1, l1n: conf.tally.L1N, l2: conf.tally.L2, crashed: conf.crashed,
    codeKiB: +(size.text / 1024).toFixed(1), staticRam: size.data + size.bss,
    stdDone: Number(std[1]), stdTotal: Number(std[2]),
    esp,
  };
}

/**
 * Scenes in order. `lines` are spoken over the scene (`say`, when given, is how the voice
 * should pronounce `text`; the subtitles show `text`) (cue = seconds into the scene, or
 * "after" the previous line); `min` is the shortest the scene may be, `shot` the device
 * footage it plays (video/capture-device.mjs).
 */
export const SCENES = [
  {
    id: "hook",
    min: 5.5,
    lines: [
      { id: "hook1", text: "Every AI answer looks the same: a wall of text in a chat box." },
      { id: "hook2", text: "What if the answer was a control panel, on a microcontroller?" },
    ],
  },
  { id: "title", min: 2.6, lines: [] }, // music and an impact; the name is spoken at the end
  {
    id: "stream",
    shot: "studio",
    // The answer streams in; the second line lands when the first control appears and gets used.
    lines: [
      { id: "stream", text: "An OpenUI Lang answer streams in, and LVGL builds native widgets as each statement completes.", say: "An Open U.I. Lang answer streams in, and L.V.G.L. builds native widgets as each statement completes." },
      { id: "use", text: "Don't wait for the end: turn the light up mid-answer. The slider keeps your value and your focus while the rest arrives.", at: "firstKey" },
    ],
    until: "unplug", // the footage continues in the next scene
  },
  {
    id: "unplug",
    shot: "studio",
    from: "unplug",
    lines: [{ id: "unplug", text: "Pull the gateway, and the firmware still drives the light. Plug it back in: nothing is lost." }],
  },
  {
    id: "library",
    shots: ["greenhouse", "std-kpi", "std-chart", "std-form"],
    lines: [{ id: "library", text: "The whole standard OpenUI library, all eighty-two components: charts, tables, tabs and forms, in LVGL's own widgets.", say: "The whole standard Open U.I. library, all eighty-two components: charts, tables, tabs and forms, in L.V.G.L.'s own widgets." }],
  },
  {
    id: "esp32",
    min: 6,
    lines: [{ id: "esp32", text: "And it's real firmware: the same C renderer on an ESP32-S3, here in Espressif's emulator.", say: "And it's real firmware: the same C renderer on an E.S.P. thirty-two S3, here in Espressif's emulator." }],
  },
  {
    id: "proof",
    min: 5,
    lines: [{ id: "proof", text: "Every official conformance case passes on native widgets, fuzzed and sanitizer-clean." }],
  },
  {
    id: "end",
    min: 5.5,
    lines: [{ id: "end", text: "OpenUI for LVGL. Try it in your browser: no board, no API key.", say: "Open U.I. for L.V.G.L. Try it in your browser: no board, no A.P.I. key." }],
  },
];

export const LINKS = {
  demo: "aswinwebdev.github.io/openui-lvgl",
  repo: "github.com/AswinWebDev/openui-lvgl",
  author: "Aswin Vinod",
};

// Sound design: generated once with ElevenLabs (video/audio.mjs) and placed by the timeline.
export const MUSIC = {
  prompt:
    "Modern cinematic electronic tech promo, 112 bpm. Starts minimal with a ticking synth pulse and soft pads, " +
    "builds with punchy drums and a bright arpeggio from the second bar, confident and optimistic, " +
    "a short breakdown two thirds in, then a big final chorus and a clean ending. No vocals.",
};
export const SFX = {
  whoosh: { text: "fast clean cinematic whoosh transition, airy, short", seconds: 1.2 },
  impact: { text: "deep cinematic sub boom impact with a short bright shimmer tail", seconds: 2.5 },
  click: { text: "single soft tactile UI click, quiet, close mic", seconds: 0.5 },
  unplug: { text: "cable being unplugged from a socket, short electronic power-down blip", seconds: 1.2 },
  plug: { text: "cable plugged into a socket with a short bright power-up chime", seconds: 1.2 },
  burn: { text: "paper catching fire with a soft whoosh, crackle, short", seconds: 2.5 },
  tick: { text: "subtle digital counter ticking, fast, quiet", seconds: 1.5 },
};
