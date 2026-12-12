// The demo's own features: the example firmware profiles, the streaming timeline the
// gateway records, and the "try this" check (a control changed mid-stream keeps its
// value and focus), run against the native device.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chunkers } from "../host/replay.mjs";
import { spawnSimulator } from "../host/sim.mjs";
import { LIBRARIES } from "../host/standard/index.mjs";
import { loadPrograms } from "../sim/programs.mjs";
import { createSession } from "../sim/session.mjs";
import { device, program } from "./helpers.mjs";

test("firmware profiles: each panel's example hardware follows its controls", async () => {
  const d = await device();
  try {
    assert.equal((await d.sim.host()).profile, "studio", "the studio light is the default product");
    d.sim.profile("greenhouse");
    let host = await d.sim.host();
    assert.equal(host.profile, "greenhouse");
    assert.deepEqual([host.fan, host.vent_north, host.vent_roof, host.pump], [4, false, true, false], "powers up as the program starts");

    d.gw.library = LIBRARIES.standard;
    d.gw.begin();
    d.gw.push(program("greenhouse"));
    d.gw.end();
    await d.settle();
    await d.sim.click("vents.north");
    await d.settle();
    d.sim.key("prev"); // back to the fan slider
    d.sim.key("right", 2);
    await d.settle();
    host = await d.sim.host();
    assert.equal(host.vent_north, true, "the north vent opened");
    assert.equal(host.fan, 6, "the fan sped up");

    // The pump answers its button with the gateway gone (a one-button program keeps it simple:
    // the greenhouse's own button sits on its second tab).
    d.gw.begin();
    d.gw.push('root = Stack([waterNow])\nwaterNow = Button("Water now", @ToAssistant("Water all zones now"), "primary")\n');
    d.gw.end();
    await d.settle();
    d.sim.link(false);
    await d.sim.click("waterNow");
    await d.sim.sync();
    host = await d.sim.host();
    assert.equal(host.pump, true, "watering started offline");
    assert.equal(host.waterings, 1);
    d.sim.tick(3100);
    await d.sim.sync();
    assert.equal((await d.sim.host()).pump, false, "the pump stops after its run time");
    d.sim.link(true);
  } finally {
    await d.close();
  }
});

test("firmware profiles: a bare device gives the panel the whole screen; unknown names change nothing", async () => {
  const d = await device();
  try {
    d.gw.begin();
    d.gw.push(program("studio-light"));
    d.gw.end();
    await d.settle();
    const withStrip = await d.sim.find("brightness");
    d.sim.profile("none");
    await d.settle();
    const bare = await d.sim.find("brightness");
    assert.equal((await d.sim.host()).profile, "none");
    assert.ok(bare.w > withStrip.w + 80, `the slider widens without the strip (${withStrip.w} -> ${bare.w})`);
    d.sim.profile("toaster");
    await assert.rejects(d.sim.sync(), /unknown profile toaster/, "the device reports the unknown name");
    assert.equal((await d.sim.host()).profile, "none", "and keeps its profile");
    d.sim.profile("recorder");
    await d.settle();
    assert.equal((await d.sim.host()).profile, "recorder");
  } finally {
    await d.close();
  }
});

test("timeline: the gateway records when each widget appeared, in characters of the answer", async () => {
  const d = await device();
  try {
    const src = program("studio-light");
    d.gw.begin();
    for (const c of chunkers.char(src)) d.gw.push(c);
    d.gw.end();
    await d.settle();
    const s = d.gw.stats();
    const tl = d.gw.timeline();
    assert.equal(s.chars, src.length);
    assert.ok(s.firstWidgetChars > 0 && s.firstWidgetChars <= s.firstInteractiveChars && s.firstInteractiveChars < src.length, JSON.stringify(s));
    const slider = tl.find((w) => w.key === "brightness");
    assert.ok(slider, "the brightness slider is on the timeline");
    assert.equal(slider.label, "Brightness");
    assert.equal(slider.usable, true);
    assert.equal(slider.chars, s.firstInteractiveChars, "it is the first usable control");
    // The slider can appear only once its statement is complete.
    assert.ok(slider.chars >= src.indexOf("brightness = Slider(") + 'brightness = Slider("brightness"'.length);
    assert.ok(tl.every((w, i) => i === 0 || w.chars >= tl[i - 1].chars), "in stream order");
    assert.equal(tl.length, (await d.sim.stats()).nodes, "one entry per widget on the device");
  } finally {
    await d.close();
  }
});

test("try this: a control changed mid-stream is checked on the device when the answer ends", async () => {
  const { transport, sim } = spawnSimulator({ realtime: true });
  const events = [];
  const session = createSession({
    transport,
    sim,
    screen: { w: 480, h: 320 },
    programs: loadPrograms(),
    broadcast: (type, data) => events.push({ type, data }),
  });
  try {
    await session.start();
    session.play({ program: "studio-light", mode: "char", cps: 500 });
    const until = async (cond, ms = 8000) => {
      const t0 = Date.now();
      while (!cond()) {
        if (Date.now() - t0 > ms) throw new Error("timed out");
        await new Promise((r) => setTimeout(r, 10));
      }
    };
    await until(() => session.gw.timeline().some((w) => w.key === "warmth"));
    assert.equal(session.sourceState().state, "streaming");
    await session.onInput({ type: "key", name: "right" }); // the brightness slider has the focus
    await session.onInput({ type: "key", name: "right" });
    await until(() => events.some((e) => e.type === "trial" && e.data.step === "verified"));
    const adjusted = events.find((e) => e.type === "trial" && e.data.step === "adjusted").data;
    const verified = events.find((e) => e.type === "trial" && e.data.step === "verified").data;
    assert.equal(adjusted.key, "brightness");
    assert.ok(adjusted.chars < adjusted.total, "the change was made while the answer was arriving");
    assert.equal(verified.key, "brightness");
    assert.equal(verified.shown, "42%");
    assert.equal(verified.keptValue, true);
    assert.equal(verified.keptFocus, true);
    assert.ok(verified.widgetsAfter >= 3, `widgets arrived after the change: ${verified.widgetsAfter}`);
    assert.equal((await sim.host()).brightness, 42, "the firmware followed the change");
  } finally {
    session.stop();
    session.gw.close();
    await sim.close();
  }
});
