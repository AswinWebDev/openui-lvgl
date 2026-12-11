// Other programs on the same public API: the recording timer (Query polling,
// Mutations, @Run, Form validation), a library a second developer defines with
// their own component names, and device limits.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createLibrary, defineComponent } from "@openuidev/lang-core";
import { reactive } from "@openuidev/lang-core/runtime";
import { z } from "zod";
import { lvgl } from "../host/native.mjs";
import { lvglLibrary } from "../host/library.mjs";
import { device, findNode, program } from "./helpers.mjs";

/** A fake recorder service: what a host would expose as tools. */
function recorder() {
  const s = { state: "idle", startedAt: 0, takes: [], calls: [] };
  const elapsed = () => (s.state === "recording" ? (Date.now() - s.startedAt) / 1000 : 0);
  return {
    s,
    tools: {
      recorder_status: async (a) => (s.calls.push(["status", a]), { state: s.state, elapsed: elapsed(), takes: s.takes.length }),
      recorder_start: async () => (s.calls.push(["start"]), (s.state = "recording"), (s.startedAt = Date.now() - 2500), { ok: true }),
      recorder_stop: async () => (s.calls.push(["stop"]), (s.state = "idle"), { ok: true }),
      recorder_save: async (a) => (s.calls.push(["save", a]), s.takes.push(a.name), { saved: a.name }),
    },
  };
}

test("recording timer: queries poll, buttons run mutations, the form validates before saving", async () => {
  const rec = recorder();
  const d = await device({ tools: rec.tools });
  try {
    d.gw.load(program("recording-timer"));
    await d.settle();
    let tree = await d.sim.dump();
    assert.equal(findNode(tree, "start").label, "Start");
    assert.equal(rec.s.calls.filter((c) => c[0] === "status").length >= 1, true, "the query ran at stream end");

    await d.sim.click("start");
    await d.settle(6);
    assert.deepEqual(rec.s.calls.filter((c) => c[0] === "start").length, 1);
    tree = await d.sim.dump();
    const tags = JSON.stringify(tree);
    assert(tags.includes('"text":"REC"'), "status tag shows REC after the re-run query");
    const elapsed = Number(JSON.parse(JSON.stringify(findNode(tree, "clock"))).children.find((c) => c.kind === "metric").value.split(" ")[0]);
    assert(elapsed >= 2.5, `elapsed ${elapsed}`);

    // Saving with an empty name: the required rule blocks the mutation and focuses the field.
    await d.sim.click("saveTake");
    await d.settle();
    tree = await d.sim.dump();
    assert.equal(findNode(tree, "name").error, "This field is required");
    assert.equal(findNode(tree, "name").focused, true);
    assert.equal(rec.s.calls.filter((c) => c[0] === "save").length, 0);
    assert.equal(d.actions.length, 0);

    // Type a name with native keys; the error clears as the field becomes valid.
    await d.sim.type("name", "Interview A");
    await d.settle();
    tree = await d.sim.dump();
    assert.equal(findNode(tree, "name").error, undefined);
    await d.sim.click("saveTake");
    await d.settle(6);
    assert.deepEqual(rec.s.calls.find((c) => c[0] === "save"), ["save", { name: "Interview A" }]);
    assert.equal(d.actions.at(-1).type, "continue_conversation");
    assert.equal(d.actions.at(-1).humanFriendlyMessage, "Saved take Interview A");
    assert.equal(d.actions.at(-1).formName, "take");

    // The tally switch is device-local hardware too.
    await d.sim.click("tally");
    await d.settle();
    assert.equal((await d.sim.host()).tally, true);
    assert.equal(d.gw.view.store.get("$tally"), true);

    // Query polling (refresh every second) keeps the clock moving with no user input.
    const before = findNode(await d.sim.dump(), "clock").children.find((c) => c.kind === "metric").value;
    await new Promise((r) => setTimeout(r, 1300));
    await d.settle();
    const later = findNode(await d.sim.dump(), "clock").children.find((c) => c.kind === "metric").value;
    assert.notEqual(later, before, "the elapsed time advanced by polling");
    assert.equal(d.deviceErrors.length, 0);
  } finally {
    await d.close();
  }
});

test("model text is fitted to the device's fonts; option keys reach the program unchanged", async () => {
  const d = await device();
  try {
    assert.equal(d.gw.limits.charset, "ascii", "the simulator announces LVGL's built-in fonts");
    d.gw.load(`root = Stack([t, m])
t = Text("Thermostat – Café ✓", "title")
m = Select("mode", [SelectItem("éco", "Éco …"), SelectItem("comfort", "Comfort ☀")], "Mode", $mode)`);
    await d.settle();
    const tree = await d.sim.dump();
    assert.equal(findNode(tree, "t").text, "Thermostat - Cafe \uF00C");
    assert.deepEqual(findNode(tree, "mode").options, ["éco", "comfort"], "option keys are unchanged");
    const opts = [...d.gw.mirror.byId.values()].find((m) => m.kind === "select").props.get("opts");
    assert.match(opts, /"éco" "Eco \.\.\." "comfort" "Comfort"/, `labels are fitted, keys are not: ${opts}`);
    assert.equal(d.deviceErrors.length, 0);
  } finally {
    await d.close();
  }
});

test("a quick tap whose press and release arrive between two input polls still reaches the widget", async () => {
  const d = await device();
  try {
    d.gw.load(program("studio-light"));
    await d.settle();
    const at = await d.sim.find("power");
    assert.equal((await d.sim.host()).power, true);
    // Press and release with no LVGL time in between, as a trackpad tap-to-click delivers them.
    d.sim.pointer(at.x, at.y, true);
    d.sim.pointer(at.x, at.y, false);
    await d.settle();
    assert.equal((await d.sim.host()).power, false, "the switch toggled on the device");
    assert.equal(d.gw.view.store.get("$on"), false, "the change reached the program");
    assert.equal(d.deviceErrors.length, 0);
  } finally {
    await d.close();
  }
});

test("a second developer's own library maps onto the same native widgets", async () => {
  // Different names and prop names, the same adapter and device.
  const Zone = defineComponent({
    name: "Zone",
    description: "A heating zone",
    props: z.object({ label: z.string(), controls: z.array(z.any()) }),
    component: lvgl.card((p) => ({ title: p.label, children: p.controls })),
  });
  const Setpoint = defineComponent({
    name: "Setpoint",
    description: "Target temperature",
    props: z.object({ id: z.string(), lo: z.number(), hi: z.number(), target: reactive(z.number().optional()) }),
    component: lvgl.knob((p) => ({ name: p.id, min: p.lo, max: p.hi, step: 0.5, value: p.target, label: "Target", unit: " °C" })),
  });
  const Mode = defineComponent({
    name: "Mode",
    description: "Heating mode",
    props: z.object({ id: z.string(), modes: z.array(z.string()), current: reactive(z.string().optional()) }),
    component: lvgl.select((p) => ({ name: p.id, items: p.modes, value: p.current, label: "Mode" })),
  });
  const Panel = defineComponent({
    name: "Panel",
    description: "Root",
    props: z.object({ zones: z.array(z.any()) }),
    component: lvgl.stack((p) => ({ children: p.zones, direction: "row" })),
  });
  const hvac = createLibrary({ components: [Panel, Zone, Setpoint, Mode], root: "Panel" });
  assert.notEqual(hvac, lvglLibrary);
  const d = await device({ library: hvac });
  try {
    d.gw.load(`$t = 21.5
$m = "eco"
root = Panel([lounge])
lounge = Zone("Lounge", [Setpoint("lounge_t", 16, 26, $t), Mode("lounge_m", ["eco", "comfort", "off"], $m)])
`);
    await d.settle();
    let tree = await d.sim.dump();
    const knob = findNode(tree, "lounge_t");
    assert.deepEqual([knob.kind, knob.value, knob.dec, knob.unit], ["knob", 215, 1, " °C"]);
    assert.equal(findNode(tree, "lounge_m").value, "eco");
    await d.sim.click("lounge_t");
    d.sim.key("right", 2);
    d.sim.tick(30);
    await d.sim.sync();
    await d.settle();
    assert.equal(d.gw.view.store.get("$t"), 22.5);
    assert.equal(d.deviceErrors.length, 0);
  } finally {
    await d.close();
  }
});

test("a program larger than the device's node pool degrades with a diagnostic, not errors", async () => {
  const d = await device({ simOptions: { nodes: 24 } });
  try {
    assert.equal(d.gw.device.nodes, 24);
    const items = Array.from({ length: 60 }, (_, i) => `i${i}`);
    d.gw.load(`root = Stack([${items.join(", ")}])\n` + items.map((n, i) => `${n} = Text("row ${i}")`).join("\n"));
    await d.settle();
    const tree = await d.sim.dump();
    const stats = await d.sim.stats();
    assert.equal(d.deviceErrors.length, 0, JSON.stringify(d.deviceErrors));
    assert(stats.nodes <= 24, `nodes ${stats.nodes}`);
    assert.match(tree.at(-1).text, /more components not shown: device limit/);
    // Deep nesting beyond the device's depth limit is cut with a marker too.
    const deep = Array.from({ length: 20 }, (_, i) => `s${i} = Stack([${i < 19 ? `s${i + 1}` : 'Text("bottom")'}])`).join("\n");
    d.gw.load(`root = s0\n${deep}`);
    await d.settle();
    assert.equal(d.deviceErrors.length, 0, JSON.stringify(d.deviceErrors));
    assert.match(JSON.stringify(await d.sim.dump()), /Nested too deep for this device/);
  } finally {
    await d.close();
  }
});
