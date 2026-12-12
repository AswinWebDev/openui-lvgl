// Lays the scenes out in time from the narration's real durations (or estimates, before
// any audio exists) and the device footage. The stage draws from this, and the audio mix
// places the voice, the music and the effects from it, so picture and sound share one clock.
import { readFileSync, existsSync } from "node:fs";
import { SCENES } from "./script.mjs";

const PAD = 0.35; // breath between lines
const FPS = 30;

export const estimate = (text) => text.split(/\s+/).length / 2.7 + 0.3; // seconds, at a brisk read

export function loadShots(dir) {
  const shots = {};
  for (const name of ["studio", "greenhouse", "std-kpi", "std-chart", "std-form", "ttt", "stackfall"]) {
    const f = `${dir}/${name}.json`;
    if (existsSync(f)) shots[name] = JSON.parse(readFileSync(f, "utf8"));
  }
  return shots;
}

/**
 * @param {{ durations: Record<string, number>, shots: Record<string, object>, esp?: { frames: number, fps: number } }} o
 */
export function buildTimeline({ durations, shots, esp }) {
  const studio = shots.studio;
  const firstKey = studio.frames.findIndex((f) => f.keys.length);
  const unplug = studio.frames.findIndex((f) => !f.linked);
  const replug = unplug + studio.frames.slice(unplug).findIndex((f) => f.linked);
  const scenes = [];
  const cues = [];
  const sfx = [];
  let t = 0;
  for (const sc of SCENES) {
    const s = { id: sc.id, start: t };
    let cursor = sc.id === "hook" ? 0.6 : PAD;
    // Footage this scene plays: frames [from, to) of a shot, at 1x.
    if (sc.shot === "studio") {
      s.from = sc.from === "unplug" ? Math.max(0, unplug - 12) : 0;
      s.to = sc.until === "unplug" ? unplug - 12 : studio.frames.length;
    }
    for (const line of sc.lines) {
      const dur = durations[line.id] ?? estimate(line.text);
      let at = cursor;
      if (line.at === "firstKey") at = Math.max(cursor, (firstKey - s.from) / FPS - 0.6); // speak as the light is turned
      cues.push({ id: line.id, start: +(t + at).toFixed(3), dur });
      cursor = at + dur + PAD;
    }
    let dur = Math.max(sc.min ?? 0, cursor + 0.25);
    if (s.to != null) dur = Math.max(dur, (s.to - s.from) / FPS);
    if (sc.id === "library") dur = Math.max(dur, 7);
    if (sc.id === "esp32" && esp) dur = Math.max(dur, Math.min(6.3, esp.frames / esp.fps));
    s.dur = +dur.toFixed(3);
    scenes.push(s);
    // Sound effects on the scene's own events.
    if (sc.id !== "hook") sfx.push({ id: "whoosh", start: Math.max(0, t - 0.35), gain: -10 });
    if (sc.id === "hook") sfx.push({ id: "burn", start: t + 3.2, gain: -9 });
    if (sc.id === "title") sfx.push({ id: "impact", start: t, gain: -6 });
    if (sc.shot === "studio")
      for (let i = s.from; i < s.to; i++) {
        const f = studio.frames[i];
        if (f.keys.length) sfx.push({ id: "click", start: +(t + (i - s.from) / FPS).toFixed(3), gain: -14 });
        if (i === unplug) sfx.push({ id: "unplug", start: +(t + (i - s.from) / FPS).toFixed(3), gain: -8 });
        if (i === replug) sfx.push({ id: "plug", start: +(t + (i - s.from) / FPS).toFixed(3), gain: -8 });
      }
    if (sc.id === "games" && shots.ttt) // a soft click on each tic-tac-toe tap; the shot plays from the scene's start
      shots.ttt.frames.forEach((f, i) => f.taps && sfx.push({ id: "click", start: +(t + i / FPS).toFixed(3), gain: -14 }));
    if (sc.id === "proof") sfx.push({ id: "tick", start: t + 0.4, gain: -16 });
    if (sc.id === "end") sfx.push({ id: "impact", start: t + 0.2, gain: -9 });
    t += s.dur;
  }
  return { fps: FPS, duration: +t.toFixed(3), scenes, cues, sfx, marks: { firstKey, unplug, replug } };
}
