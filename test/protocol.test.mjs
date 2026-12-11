import assert from "node:assert/strict";
import { test } from "node:test";
import { byteLength, decodeDeviceLine, encodeOp, quote, tokenize, truncateUtf8, utf8Slice } from "../host/protocol.mjs";
import { chunkers } from "../host/replay.mjs";
import { fitText } from "../host/glyphs.mjs";
import { scaleRange, toText } from "../host/native.mjs";

test("quote and tokenize round-trip any text", () => {
  const samples = ['plain', 'with "quotes" and \\ backslash', "tab\tnew\nline\rcr", "ctrl \x01\x1f\x7f", "émoji 🎛️ 中文", ""];
  for (const s of samples) {
    const t = tokenize(`EV 1 2 change ${quote(s)}`);
    assert.equal(t[4].s, s);
    assert.equal(t[4].quoted, true);
    assert(!quote(s).includes("\n"), "a quoted string never contains a raw newline");
  }
  assert.equal(quote("a\u0000b"), '"a b"', "NUL cannot cross the wire");
});

test("device lines decode", () => {
  assert.deepEqual(decodeDeviceLine("EV 12 3 change 41"), { type: "EV", seq: 12, id: 3, event: "change", value: 41 });
  assert.deepEqual(decodeDeviceLine('EV 13 4 change "a \\"b\\""'), { type: "EV", seq: 13, id: 4, event: "change", value: 'a "b"' });
  assert.deepEqual(decodeDeviceLine("EV 14 5 click"), { type: "EV", seq: 14, id: 5, event: "click" });
  assert.deepEqual(decodeDeviceLine("ERR depth NEW 9"), { type: "ERR", code: "depth", op: "NEW", id: 9 });
  const r = decodeDeviceLine("READY 1 nodes=128 depth=12 text=256 line=1024 opts=24 w=348 h=300 seq=4 kinds=box,text");
  assert.equal(r.nodes, 128);
  assert.deepEqual(r.kinds, ["box", "text"]);
  assert.equal(decodeDeviceLine("garbage \"unterminated").type, "unknown");
});

test("ops encode with keywords bare and strings quoted", () => {
  assert.equal(encodeOp({ op: "NEW", id: 3, parent: 1, index: 0, kind: "slider" }), "NEW 3 1 0 slider");
  assert.equal(encodeOp({ op: "SET", id: 3, prop: "range", value: [0, 100, 1, 0] }), "SET 3 range 0 100 1 0");
  assert.equal(encodeOp({ op: "SET", id: 3, prop: "opts", value: ["a", "Alpha"] }), 'SET 3 opts "a" "Alpha"');
  assert.equal(encodeOp({ op: "VAL", id: 3, value: "hi", ack: 4 }), 'VAL 3 "hi" 4');
});

test("text is fitted to the device's fonts: typography, accents, symbols, and a visible ? for the rest", () => {
  assert.equal(fitText("Thermostat – Café", "ascii"), "Thermostat - Cafe");
  assert.equal(fitText("“ok” … 21 ℃ · 3×4 ≥ 2", "ascii"), '"ok" ... 21 \u00B0C \u2022 3x4 >= 2');
  assert.equal(fitText("Ready ✓", "ascii"), "Ready \uF00C", "a check mark becomes LV_SYMBOL_OK");
  assert.equal(fitText("Launch 🚀 now", "ascii"), "Launch now", "a decorative emoji with no symbol is left out");
  assert.equal(fitText("東京", "ascii"), "??", "letters the font cannot draw stay visible as ?");
  assert.equal(fitText("naïve Straße", "latin1"), "naïve Straße", "latin1 keeps Latin-1 letters");
  assert.equal(fitText("anything 東京 ✓", "utf8"), "anything 東京 ✓", "utf8 sends text unchanged");
  for (const s of ["Café – “x” ✓ 🚀 東", "plain", "21℃ ±2", " lead and trail "])
    assert.equal(fitText(fitText(s)), fitText(s), `idempotent: ${s}`);
  assert.equal(fitText("plain ASCII 40% at 4300 K"), "plain ASCII 40% at 4300 K");
  assert.equal(truncateUtf8("abcdefghijklmnop", 10, "..."), "abcdefg...");
});

test("UTF-8 truncation never splits a character", () => {
  const s = "ab🎛️cd中文".repeat(20);
  for (let max = 8; max < 60; max++) {
    const t = truncateUtf8(s, max);
    assert(byteLength(t) <= max, `${max}: ${byteLength(t)}`);
    assert(!t.includes("�"));
    assert(byteLength(utf8Slice(s, max)) <= max);
  }
  assert.equal(truncateUtf8("short", 10), "short");
});

test("numeric ranges scale to bounded fixed point", () => {
  assert.deepEqual(scaleRange(0, 100, 1).range, [0, 100, 1, 0]);
  assert.deepEqual(scaleRange(0, 1, 0.05).range, [0, 100, 5, 2]);
  assert.deepEqual(scaleRange(2700, 6500, 100).range, [2700, 6500, 100, 0]);
  assert.deepEqual(scaleRange(10, 0, 1).range, [0, 10, 1, 0], "reversed bounds are swapped");
  const huge = scaleRange(0, 1e9, 1).range;
  assert((huge[1] - huge[0]) / huge[2] <= 100000, "step count is bounded");
});

test("primitives render as text (spec 3.2)", () => {
  assert.equal(toText(42), "42");
  assert.equal(toText(false), "false");
  assert.equal(toText(null), "");
  assert.equal(toText(["a", 1, null]), "a, 1");
});

test("chunkers cover the text exactly", () => {
  const text = 'root = Stack([a, b])\na = Text("héllo 🎛️")\nb = Text("x" + \n "y")\n';
  for (const [name, f] of Object.entries(chunkers)) assert.equal(f(text).join(""), text, name);
  assert(chunkers.statement(text).length >= 3);
  assert.deepEqual(chunkers.irregular(text, { seed: 3 }), chunkers.irregular(text, { seed: 3 }), "deterministic");
});
