// Streaming quality on the native device: chunk boundaries, local input while
// later statements arrive, late forward references, held interactive widgets,
// cancellation, reset and a second session, edits, limits and an unplugged link.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chunkers } from "../host/replay.mjs";
import { device, findNode, program, stable } from "./helpers.mjs";

const STUDIO = program("studio-light");
let d;
before(async () => (d = await device()));
after(async () => d.close());

async function stream(chunks, onChunk) {
  d.gw.begin();
  for (let i = 0; i < chunks.length; i++) {
    d.gw.push(chunks[i]);
    if (onChunk) await onChunk(i);
    if (i % 32 === 31) await new Promise((r) => setImmediate(r));
  }
  d.gw.end();
  await d.settle();
}

test("one-character, irregular, whole-statement and whole-text replays build the same native tree", async () => {
  const trees = {};
  for (const mode of ["char", "irregular", "statement", "whole"]) {
    d.deviceErrors.length = 0;
    await stream(chunkers[mode](STUDIO, { seed: 11 }));
    trees[mode] = stable(await d.sim.dump());
    assert.equal(d.deviceErrors.length, 0, `${mode}: device rejected ${JSON.stringify(d.deviceErrors)}`);
  }
  assert.deepEqual(trees.char, trees.whole);
  assert.deepEqual(trees.irregular, trees.whole);
  assert.deepEqual(trees.statement, trees.whole);
  assert.equal(findNode(trees.whole, "status").text, "Output 40% at 4300 K");
});

test("a slider moved with a native key while later statements stream keeps its value and focus", async () => {
  let pressedAt = -1;
  await stream(chunkers.char(STUDIO), async (i) => {
    if (pressedAt < 0 && d.gw.mirror.byKey.has("brightness")) {
      pressedAt = i;
      await d.gw.settled();
      d.sim.key("right");
      d.sim.tick(30);
      await d.sim.sync();
      await d.gw.settled();
    }
  });
  assert(pressedAt > 0 && pressedAt < STUDIO.length - 200, `slider usable early (char ${pressedAt} of ${STUDIO.length})`);
  const tree = await d.sim.dump();
  const slider = findNode(tree, "brightness");
  assert.equal(slider.value, 41);
  assert.equal(slider.focused, true);
  assert.equal(findNode(tree, "status").text, "Output 41% at 4300 K", "the binding reached the program");
  assert.equal((await d.sim.host()).brightness, 41, "the firmware hook saw the edit");
  assert.equal(d.gw.view.store.get("$brightness"), 41);
});

test("interactive widgets wait for their statement; text streams in progressively", async () => {
  d.gw.begin();
  d.gw.push('root = Stack([t, s])\nt = Text("Hello wor');
  await d.settle(1);
  let tree = await d.sim.dump();
  assert.equal(findNode(tree, "t").text, "Hello wor", "partial text is shown");
  d.gw.push('ld")\ns = Slider("level", 0, 10');
  await d.settle(1);
  tree = await d.sim.dump();
  assert.equal(findNode(tree, "level"), null, "a half-written slider (max 10 of 100?) is held back");
  d.gw.push('0, 5, 40)\n');
  await d.settle(1);
  assert.equal(findNode(await d.sim.dump(), "level"), null, "still pending: the next line could continue it");
  d.gw.push("x = 1\n");
  await d.settle(1);
  const s = findNode(await d.sim.dump(), "level");
  assert.deepEqual([s.value, s.max, s.step], [40, 100, 5]);
  d.gw.end();
  await d.settle();
});

test("a late forward reference inserts before a focused, edited widget without recreating it", async () => {
  d.gw.begin();
  d.gw.push('$v = 10\nroot = Stack([head, knob, foot])\nknob = Slider("v", 0, 20, 1, $v, "Level")\nfoot = Text("end")\n');
  await d.settle();
  const at1 = await d.sim.find("v");
  d.sim.key("right", 3);
  d.sim.tick(30);
  await d.sim.sync();
  await d.settle();
  d.gw.push('head = Card([Text("A late header that pushes the slider down"), Text("and a second line")], "Header")\n');
  d.gw.end();
  await d.settle();
  const tree = await d.sim.dump();
  const at2 = await d.sim.find("v");
  assert(at2.y > at1.y, "the slider moved down");
  const s = findNode(tree, "v");
  assert.equal(s.value, 13);
  assert.equal(s.focused, true);
  assert.equal(tree[0].children[0].key, "head");
  assert.equal(d.gw.view.store.get("$v"), 13);
});

test("cutting the feed finalizes what arrived; a new message resets the device", async () => {
  d.gw.begin();
  d.gw.push(STUDIO.slice(0, STUDIO.indexOf("scenes = ") + 20));
  await d.settle(1);
  d.gw.cancel();
  await d.settle();
  assert.equal((await d.sim.host()).stream, "cancelled");
  let tree = await d.sim.dump();
  assert(findNode(tree, "brightness"), "received controls stay");
  assert.equal(findNode(tree, "save"), null, "the unreceived button is absent");
  assert.equal(d.deviceErrors.length, 0);
  // A new message: the device is cleared and the old message's state is gone.
  d.gw.load('root = Stack([Text("second session")])');
  await d.settle();
  tree = await d.sim.dump();
  assert.equal(tree.length, 1);
  assert.equal(tree[0].children.length, 1);
  assert.equal(tree[0].children[0].text, "second session");
  assert.equal(d.gw.view.store.get("$brightness"), undefined);
});

test("an edit patch changes a label and keeps the slider's value and focus", async () => {
  d.gw.load(STUDIO);
  await d.settle();
  await d.sim.click("power"); // focus by pointer, toggles off
  await d.settle();
  d.sim.key("prev"); // keypad navigation back to the temperature slider
  d.sim.key("right", 2);
  d.sim.tick(30);
  await d.sim.sync();
  await d.settle();
  assert.equal(d.gw.view.store.get("$kelvin"), 4500);
  const merged = d.gw.edit('warmth = Slider("warmth", 2700, 6500, 100, $kelvin, "Colour (K)", " K")\n');
  assert(merged.includes("Colour (K)"));
  await d.settle();
  const tree = await d.sim.dump();
  const w = findNode(tree, "warmth");
  assert.equal(w.label, "Colour (K)");
  assert.equal(w.value, 4500);
  assert.equal(w.focused, true);
  assert.equal(findNode(tree, "power").value, false, "the switch kept its edit too");
  assert.equal(findNode(tree, "status").text, "Output off");
});

test("with the gateway unplugged the panel keeps driving the light locally", async () => {
  d.gw.load(STUDIO);
  await d.settle();
  await d.sim.click("brightness");
  await d.settle();
  const before = d.gw.view.store.get("$brightness");
  d.sim.link(false);
  d.sim.key("right", 5);
  d.sim.tick(30);
  await d.sim.sync();
  const host = await d.sim.host();
  assert.equal(host.linked, false);
  assert.equal(host.brightness, before + 5, "firmware hook still ran");
  assert.equal(findNode(await d.sim.dump(), "brightness").value, before + 5);
  assert.equal(d.gw.view.store.get("$brightness"), before, "nothing reached the gateway");
  d.sim.link(true);
  d.sim.key("right");
  d.sim.tick(30);
  await d.sim.sync();
  await d.settle();
  assert.equal(d.gw.view.store.get("$brightness"), before + 6, "the next edit carries the full value");
});

test("an outage mid-stream: the device keeps working; on reconnect offline edits are kept and missed widgets arrive", async () => {
  const cut = STUDIO.indexOf("scenes = ");
  d.gw.begin();
  d.gw.push(STUDIO.slice(0, cut));
  await d.settle();
  d.gw.linkDown();
  d.sim.link(false);
  // Keypad navigation, not a click: a click on a slider's track also sets its value.
  while ((await d.sim.focus()).key !== "warmth") {
    d.sim.key("next");
    d.sim.tick(10);
  }
  d.sim.key("left", 4);
  d.sim.tick(30);
  await d.sim.sync();
  assert.equal((await d.sim.host()).kelvin, 3900, "local hook ran offline");
  d.gw.push(STUDIO.slice(cut));
  d.gw.end();
  await d.settle();
  assert.equal(findNode(await d.sim.dump(), "save"), null, "nothing new reached the device while unplugged");
  d.sim.link(true);
  d.gw.linkUp();
  await d.settle(6);
  const tree = await d.sim.dump();
  assert.equal(findNode(tree, "warmth").value, 3900, "offline edit kept");
  assert.equal(d.gw.view.store.get("$kelvin"), 3900, "and adopted by the program");
  assert.ok(findNode(tree, "save"), "missed widgets arrived");
  assert.equal(findNode(tree, "status").text, "Output 40% at 3900 K");
  assert.equal(d.deviceErrors.length, 0);
});
