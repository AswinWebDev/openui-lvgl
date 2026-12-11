// Replay a saved OpenUI program as a stream, at chosen chunk boundaries and
// speed. Independent of any model: the demo and the tests use only this.
import { split, tokenize } from "@openuidev/lang-core";

/** Deterministic PRNG (mulberry32), so an "irregular" replay is reproducible. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const chunkers = {
  /** One character per chunk (code points, so a multi-byte character is never split). */
  char: (text) => Array.from(text),
  /** Random chunk sizes between 1 and `max` characters, from a fixed seed. */
  irregular: (text, { seed = 7, max = 17 } = {}) => {
    const r = rng(seed);
    const chars = Array.from(text);
    const out = [];
    for (let i = 0; i < chars.length; ) {
      const n = 1 + Math.floor(r() * max);
      out.push(chars.slice(i, i + n).join(""));
      i += n;
    }
    return out;
  },
  /** One chunk per statement, each with its trailing newline, as a model emitting whole lines would. */
  statement: (text) => {
    const stmts = split(tokenize(text));
    const out = [];
    let at = 0;
    for (let i = 0; i < stmts.length; i++) {
      const next = i + 1 < stmts.length ? stmts[i + 1].start : text.length;
      if (next == null) continue;
      out.push(text.slice(at, next));
      at = next;
    }
    if (at < text.length) out.push(text.slice(at));
    return out.filter((c) => c.length);
  },
  /** The whole program in one chunk. */
  whole: (text) => [text],
};

/**
 * Stream `text` into a gateway.
 * @param {import("./gateway.mjs").Gateway} gateway
 * @param {string} text
 * @param {{ mode?: keyof chunkers, cps?: number, signal?: AbortSignal, onChunk?: (c: string, i: number) => void,
 *           seed?: number, end?: boolean }} [opts]
 *   cps: characters per second (0 = as fast as possible). signal: abort = cut the feed (gateway.cancel()).
 */
export async function replay(gateway, text, opts = {}) {
  const chunks = chunkers[opts.mode ?? "char"](text, { seed: opts.seed });
  gateway.begin();
  const cps = opts.cps ?? 0;
  for (let i = 0; i < chunks.length; i++) {
    if (opts.signal?.aborted) {
      gateway.cancel();
      return { chunks: i, cancelled: true };
    }
    gateway.push(chunks[i]);
    opts.onChunk?.(chunks[i], i);
    if (cps > 0) await new Promise((r) => setTimeout(r, (1000 * chunks[i].length) / cps));
    else if (i % 64 === 63) await new Promise((r) => setImmediate(r)); // let device replies in
  }
  if (opts.end !== false) gateway.end();
  return { chunks: chunks.length, cancelled: false };
}
