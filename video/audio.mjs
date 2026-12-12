// Narration, music and sound effects for the promo video, generated with the ElevenLabs API.
// The key comes from ELEVENLABS_API_KEY in the environment or in .env at the repository root
// (git-ignored); it is sent only to api.elevenlabs.io and never written anywhere else.
// Every clip is cached in build-video/audio by a hash of its request, so a re-render costs
// nothing unless the script changes.
//
//   ELEVENLABS_VOICE   voice name or id (default: the first of George, Brian, Daniel, Adam)
//   ELEVENLABS_MODEL   text-to-speech model (default eleven_multilingual_v2)
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MUSIC, SCENES, SFX } from "./script.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const API = "https://api.elevenlabs.io";

export function apiKey() {
  if (process.env.ELEVENLABS_API_KEY) return process.env.ELEVENLABS_API_KEY.trim();
  const env = path.join(ROOT, ".env");
  if (!existsSync(env)) return null;
  const m = /^\s*ELEVENLABS_API_KEY\s*=\s*"?([^"\n\r]+)"?\s*$/m.exec(readFileSync(env, "utf8"));
  return m ? m[1].trim() : null;
}

const hash = (o) => createHash("sha1").update(JSON.stringify(o)).digest("hex").slice(0, 12);
export const probe = (file) =>
  Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]).toString().trim());

async function call(key, route, body, { json = false, method = "POST" } = {}) {
  const res = await fetch(API + route, {
    method,
    headers: { "xi-api-key": key, ...(body ? { "content-type": "application/json" } : {}), accept: json ? "application/json" : "audio/mpeg" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 300);
    const err = new Error(`ElevenLabs ${route}: ${res.status} ${detail}`);
    err.status = res.status;
    throw err;
  }
  return json ? res.json() : Buffer.from(await res.arrayBuffer());
}

async function pickVoice(key) {
  const want = process.env.ELEVENLABS_VOICE;
  const { voices } = await call(key, "/v1/voices", null, { json: true, method: "GET" });
  if (want) {
    const v = voices.find((x) => x.voice_id === want || x.name.toLowerCase().startsWith(want.toLowerCase()));
    if (!v) throw new Error(`ELEVENLABS_VOICE=${want}: no such voice on this account`);
    return v;
  }
  for (const name of ["George", "Brian", "Daniel", "Adam"]) {
    const v = voices.find((x) => x.name.toLowerCase().startsWith(name.toLowerCase()));
    if (v) return v;
  }
  return voices[0];
}

/** Generate (or reuse) the narration; returns { voice, model, lines: { id: { file, dur, alignment } } }. */
export async function narration(outDir) {
  const key = apiKey();
  if (!key) return null;
  mkdirSync(outDir, { recursive: true });
  const voice = await pickVoice(key);
  const model = process.env.ELEVENLABS_MODEL ?? "eleven_multilingual_v2";
  const settings = { stability: 0.42, similarity_boost: 0.8, style: 0.3, use_speaker_boost: true, speed: 1.1 };
  const all = SCENES.flatMap((s) => s.lines);
  const lines = {};
  for (const [i, line] of all.entries()) {
    const body = {
      text: line.say ?? line.text,
      model_id: model,
      voice_settings: settings,
      previous_text: all[i - 1] && (all[i - 1].say ?? all[i - 1].text),
      next_text: all[i + 1] && (all[i + 1].say ?? all[i + 1].text),
    };
    const id = `vo-${line.id}-${hash({ voice: voice.voice_id, body })}`;
    const file = path.join(outDir, `${id}.mp3`);
    const meta = path.join(outDir, `${id}.json`);
    if (!existsSync(file)) {
      const r = await call(key, `/v1/text-to-speech/${voice.voice_id}/with-timestamps?output_format=mp3_44100_128`, body, { json: true });
      writeFileSync(file, Buffer.from(r.audio_base64, "base64"));
      writeFileSync(meta, JSON.stringify(r.alignment ?? null));
      console.log(`narration: ${line.id}`);
    }
    lines[line.id] = { file, dur: probe(file), alignment: JSON.parse(readFileSync(meta, "utf8")) };
  }
  return { voice: voice.name, model, lines };
}

/** Music bed of `seconds`, or null if the account cannot compose music. */
export async function music(outDir, seconds) {
  const key = apiKey();
  if (!key) return null;
  const body = { prompt: MUSIC.prompt, music_length_ms: Math.round(seconds * 1000) };
  const file = path.join(outDir, `music-${hash(body)}.mp3`);
  if (!existsSync(file)) {
    try {
      writeFileSync(file, await call(key, "/v1/music", body));
      console.log(`music: ${seconds.toFixed(1)} s`);
    } catch (e) {
      console.warn(`music skipped: ${e.message}`);
      return null;
    }
  }
  return file;
}

/** Sound effects by id (video/script.mjs SFX); missing ones are skipped. */
export async function effects(outDir) {
  const key = apiKey();
  if (!key) return {};
  const out = {};
  for (const [id, s] of Object.entries(SFX)) {
    const body = { text: s.text, duration_seconds: s.seconds, prompt_influence: 0.6 };
    const file = path.join(outDir, `sfx-${id}-${hash(body)}.mp3`);
    if (!existsSync(file)) {
      try {
        writeFileSync(file, await call(key, "/v1/sound-generation", body));
        console.log(`sound effect: ${id}`);
      } catch (e) {
        console.warn(`sound effect ${id} skipped: ${e.message}`);
        continue;
      }
    }
    out[id] = file;
  }
  return out;
}
