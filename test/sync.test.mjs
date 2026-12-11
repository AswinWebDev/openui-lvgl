// The mirror diff, checked against a model of the device: random desired
// trees are diffed and the operations applied with the device's own rules
// (index clamping, subtree deletes, cycle refusal). The model must end up equal
// to the desired tree, every operation must be valid, and a second diff must
// be empty.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DeviceMirror } from "../host/sync.mjs";

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A model device applying ops exactly as src/openui_lvgl.c does; throws on an invalid op. */
class ModelDevice {
  constructor() {
    this.nodes = new Map(); // id -> { kind, parent, children: [], props: {}, value }
    this.roots = [];
  }
  list(pid) {
    return pid ? this.nodes.get(pid).children : this.roots;
  }
  apply(op) {
    const n = this.nodes;
    switch (op.op) {
      case "NEW": {
        assert(!n.has(op.id), `NEW ${op.id}: exists`);
        if (op.parent) assert.equal(n.get(op.parent)?.kind, "box", `NEW under non-container ${op.parent}`);
        n.set(op.id, { kind: op.kind, parent: op.parent, children: [], props: {}, value: undefined });
        const l = this.list(op.parent);
        l.splice(Math.min(op.index, l.length), 0, op.id);
        break;
      }
      case "MOVE": {
        const m = n.get(op.id);
        assert(m, `MOVE ${op.id}: unknown`);
        for (let a = op.parent; a; a = n.get(a).parent) assert.notEqual(a, op.id, "MOVE cycle");
        const old = this.list(m.parent);
        old.splice(old.indexOf(op.id), 1);
        m.parent = op.parent;
        const l = this.list(op.parent);
        l.splice(Math.min(op.index, l.length), 0, op.id);
        break;
      }
      case "DEL": {
        const m = n.get(op.id);
        assert(m, `DEL ${op.id}: unknown`);
        const l = this.list(m.parent);
        l.splice(l.indexOf(op.id), 1);
        const drop = (id) => {
          n.get(id).children.forEach(drop);
          n.delete(id);
        };
        drop(op.id);
        break;
      }
      case "SET":
        assert(n.has(op.id), `SET ${op.id}: unknown`);
        n.get(op.id).props[op.prop] = op.value;
        break;
      case "VAL":
        assert(n.has(op.id), `VAL ${op.id}: unknown`);
        n.get(op.id).value = op.value;
        break;
      default:
        throw new Error(op.op);
    }
  }
  /** The device tree in the shape of desired nodes (key from props). */
  shape(ids = this.roots) {
    return ids.map((id) => {
      const m = this.nodes.get(id);
      return { key: m.props.key, kind: m.kind, text: m.props.text ?? "", value: m.value, children: this.shape(m.children) };
    });
  }
}

const shapeOf = (nodes) =>
  nodes.map((d) => ({ key: d.key, kind: d.kind, text: d.props.text ?? "", value: d.value?.v, children: shapeOf(d.children) }));

/** A random tree over a small key space, so successive trees share, move and re-kind nodes. */
function randomTree(r, depth = 0, used = new Set()) {
  const count = depth === 0 ? 1 + Math.floor(r() * 2) : Math.floor(r() * 4);
  const out = [];
  for (let i = 0; i < count; i++) {
    let key;
    do key = "k" + Math.floor(r() * 30);
    while (used.has(key));
    used.add(key);
    const kind = depth < 3 && r() < 0.45 ? "box" : r() < 0.5 ? "text" : "slider";
    const node = { key, kind, props: { key, text: kind === "text" ? "t" + Math.floor(r() * 3) : undefined }, children: [] };
    if (kind === "slider") node.value = { type: "number", v: Math.floor(r() * 5) };
    if (kind === "box") node.children = randomTree(r, depth + 1, used);
    out.push(node);
  }
  return out;
}

test("random tree sequences converge on the device with valid operations", () => {
  for (let seed = 1; seed <= 300; seed++) {
    const r = rng(seed);
    const mirror = new DeviceMirror();
    const device = new ModelDevice();
    for (let step = 0; step < 12; step++) {
      const desired = randomTree(r);
      const ops = mirror.diff(desired, 0);
      for (const op of ops) device.apply(op);
      assert.deepEqual(device.shape(), shapeOf(desired), `seed ${seed} step ${step}`);
      assert.deepEqual(mirror.diff(desired, 0), [], `seed ${seed} step ${step}: second diff not empty`);
    }
  }
});

test("a widget keeps its id when siblings arrive before it, and when it moves", () => {
  const m = new DeviceMirror();
  const slider = { key: "b", kind: "slider", props: { key: "b" }, value: { type: "number", v: 40 }, children: [] };
  const root = (children) => [{ key: "root", kind: "box", props: { key: "root" }, children }];
  const first = m.diff(root([slider]), 0);
  const id = first.find((o) => o.op === "NEW" && o.kind === "slider").id;
  const header = { key: "h", kind: "text", props: { key: "h", text: "late header" }, children: [] };
  const ops = m.diff(root([header, slider]), 0);
  assert.equal(ops.filter((o) => o.op === "NEW").length, 1);
  assert(!ops.some((o) => o.op === "DEL"), "slider must not be deleted");
  assert.equal(m.byKey.get("b").id, id);
  const card = { key: "card", kind: "box", props: { key: "card" }, children: [slider] };
  const ops2 = m.diff(root([header, card]), 0);
  assert.deepEqual(ops2.filter((o) => o.id === id).map((o) => o.op), ["MOVE"]);
});

test("a kind change replaces the node but keeps its children", () => {
  const m = new DeviceMirror();
  const child = { key: "c", kind: "text", props: { key: "c", text: "x" }, children: [] };
  m.diff([{ key: "p", kind: "box", props: {}, children: [child] }], 0);
  const childId = m.byKey.get("c").id;
  const ops = m.diff([{ key: "p", kind: "text", props: {}, children: [] }, { key: "q", kind: "box", props: {}, children: [child] }], 0);
  assert.equal(m.byKey.get("c").id, childId, "child recreated");
  const del = ops.filter((o) => o.op === "DEL");
  assert.equal(del.length, 1);
  assert.ok(ops.indexOf(del[0]) > ops.findIndex((o) => o.op === "MOVE" && o.id === childId), "child moved out before delete");
});

test("values carry the gateway's acknowledged sequence number and are not echoed", () => {
  const m = new DeviceMirror();
  const node = (v) => [{ key: "s", kind: "slider", props: {}, value: { type: "number", v }, children: [] }];
  const ops = m.diff(node(40), 7);
  assert.deepEqual(ops.filter((o) => o.op === "VAL").map((o) => [o.value, o.ack]), [[40, 7]]);
  m.noteDeviceValue(m.byKey.get("s").id, "41");
  assert.deepEqual(m.diff(node(41), 8), [], "device already shows 41");
  assert.equal(m.diff(node(5), 9).find((o) => o.op === "VAL").ack, 9);
});
