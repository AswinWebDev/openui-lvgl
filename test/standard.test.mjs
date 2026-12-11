// The standard OpenUI component library (@openuidev/react-ui's openuiLibrary) on
// the native device: every component has a mapping, the official example
// programs stream onto LVGL widgets with no errors, and composed inputs (groups,
// range sliders, tabs) behave natively.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { chunkers } from "../host/replay.mjs";
import { STANDARD_COVERAGE, STANDARD_NAMES, standardLibrary } from "../host/standard/index.mjs";
import { device, findNode, stable } from "./helpers.mjs";

const DIR = new URL("../examples/standard/", import.meta.url);
const EXAMPLES = readdirSync(DIR).filter((f) => f.endsWith(".oui")).sort();

const kindsOf = (nodes, acc = new Set()) => {
  for (const n of nodes ?? []) {
    acc.add(n.kind);
    kindsOf(n.children, acc);
  }
  return acc;
};
const find = (nodes, pred) => {
  for (const n of nodes ?? []) {
    if (pred(n)) return n;
    const f = find(n.children, pred);
    if (f) return f;
  }
  return null;
};

async function stream(d, text, mode) {
  d.gw.begin();
  for (const c of chunkers[mode](text, { seed: 7 })) d.gw.push(c);
  d.gw.end();
  await d.settle();
}

test("all 82 standard components have a native mapping", () => {
  assert.equal(STANDARD_NAMES.length, 82);
  assert.deepEqual(Object.keys(standardLibrary.components).sort(), [...STANDARD_NAMES].sort());
  const missing = Object.entries(STANDARD_COVERAGE).filter(([, how]) => how === "missing");
  assert.deepEqual(missing, []);
});

test("the official examples stream onto native widgets: no errors, no rejected ops, no placeholders, streamed = whole", async () => {
  assert.equal(EXAMPLES.length, 6);
  const d = await device({ library: standardLibrary });
  try {
    const seen = new Set();
    for (const f of EXAMPLES) {
      const text = readFileSync(new URL(f, DIR), "utf8");
      const trees = {};
      for (const mode of ["char", "whole"]) {
        d.errors.length = 0;
        d.deviceErrors.length = 0;
        await stream(d, text, mode);
        trees[mode] = stable(await d.sim.dump());
        assert.deepEqual(d.errors, [], `${f} (${mode}): OpenUI errors`);
        assert.deepEqual(d.deviceErrors, [], `${f} (${mode}): device rejected an operation`);
      }
      assert.deepEqual(trees.char, trees.whole, `${f}: one-character stream differs from the whole program`);
      const kinds = kindsOf(trees.whole);
      assert(!kinds.has("diag"), `${f}: a component fell back to a diagnostic`);
      for (const k of kinds) seen.add(k);
    }
    for (const k of ["table", "chart", "tabs", "input", "select", "button", "list", "check"]) assert(seen.has(k), `no ${k} widget in the examples`);
  } finally {
    await d.close();
  }
});

test("charts, pies and tables carry the program's data", async () => {
  const d = await device({ library: standardLibrary });
  try {
    d.gw.load(`root = Stack([c, p, t])
c = LineChart(["Mon", "Tue", "Wed"], [Series("Temp", [21.5, null, 23])])
p = PieChart(["Low", "High"], [3, 1], "donut")
t = Table([Col("Room", ["Lab", "Office"]), Col("Temp", [21.5, 23])])`);
    await d.settle();
    const tree = await d.sim.dump();
    const chart = find(tree, (n) => n.kind === "chart");
    assert.equal(chart.type, "line");
    assert.deepEqual(chart.series, [[215, null, 230]], "values in fixed point, a gap for null");
    assert.equal(find(tree, (n) => n.kind === "pie").donut, true);
    assert.deepEqual(find(tree, (n) => n.kind === "table").cells, [["Room", "Temp"], ["Lab", "21.5"], ["Office", "23"]]);
    assert.deepEqual(d.deviceErrors, []);

    // Rows that go away and come back are sent again.
    d.gw.load(`root = Stack([t])
t = Table([Col("Room", ["Lab"]), Col("Temp", [21.5])])`);
    await d.settle();
    assert.deepEqual(find(await d.sim.dump(), (n) => n.kind === "table").cells, [["Room", "Temp"], ["Lab", "21.5"]]);
    d.gw.load(`root = Stack([t])
t = Table([Col("Room", ["Lab", "Office"]), Col("Temp", [21.5, 23])])`);
    await d.settle();
    assert.deepEqual(find(await d.sim.dump(), (n) => n.kind === "table").cells, [["Room", "Temp"], ["Lab", "21.5"], ["Office", "23"]]);
  } finally {
    await d.close();
  }
});

test("composed inputs write the standard shapes: a checkbox group a record, a slider an array", async () => {
  const d = await device({ library: standardLibrary });
  try {
    d.gw.load(`root = Stack([g, s, r])
g = CheckBoxGroup("days", [CheckBoxItem("Monday", "", "mon"), CheckBoxItem("Tuesday", "", "tue", true)], {}, $days)
s = Slider("fan", "discrete", 0, 10, 1, [3], "Fan", {}, $fan)
r = RadioGroup("mode", [RadioItem("Eco", "", "eco"), RadioItem("Boost", "", "boost")], "eco", {}, $mode)`);
    await d.settle();
    let tree = await d.sim.dump();
    assert.equal(find(tree, (n) => n.key === "days.tue").value, true, "defaultChecked shows");
    assert.equal(find(tree, (n) => n.kind === "slider").value, 3, "the slider shows the first element of its default");

    await d.sim.click("days.mon");
    await d.settle();
    assert.deepEqual(d.gw.view.store.get("$days"), { mon: true }, "a record of the checked items");

    const slider = find(tree, (n) => n.kind === "slider");
    d.sim.key("next"); // focus moves through the widgets; set the slider with the keypad
    await d.sim.click(slider.key);
    d.sim.key("right", 2);
    d.sim.tick(40);
    await d.settle();
    assert(Array.isArray(d.gw.view.store.get("$fan")), "the slider writes an array");
    assert.equal(d.gw.view.store.get("$fan").length, 1);
    assert.deepEqual(d.deviceErrors, []);
  } finally {
    await d.close();
  }
});

test("tabs switch on the device, with no round trip to the gateway", async () => {
  const d = await device({ library: standardLibrary });
  try {
    d.gw.load(`root = Stack([tabs])
tabs = Tabs([a, b])
a = TabItem("a", "Chart", [TextContent("first page")])
b = TabItem("b", "Table", [TextContent("second page")])`);
    await d.settle();
    let tabs = find(await d.sim.dump(), (n) => n.kind === "tabs");
    assert.deepEqual(tabs.titles, ["Chart", "Table"]);
    assert.equal(tabs.selected, 0);
    const before = d.gw.metrics.eventsIn;
    d.sim.key("next"); // focus the second tab button, then press it
    d.sim.key("enter");
    d.sim.tick(40);
    await d.settle();
    tabs = find(await d.sim.dump(), (n) => n.kind === "tabs");
    assert.equal(tabs.selected, 1);
    assert.equal(tabs.children[0].hidden, true);
    assert.equal(tabs.children[1].hidden, undefined);
    assert.equal(d.gw.metrics.eventsIn, before, "no event reached the gateway");
  } finally {
    await d.close();
  }
});
