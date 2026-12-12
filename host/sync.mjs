// Keep a mirror of the device's widget tree and turn the difference between it
// and a desired tree into protocol operations.
//
// The diff is state based: it compares the latest desired tree with what the
// device already has, so a slow link never queues stale intermediate states;
// the next batch simply carries the newest difference.
//
// Order of operations in a batch:
//   1. top-down: create, move and update every desired node (a parent is placed
//      before its children, so a node never moves under its own subtree);
//   2. delete what is no longer desired (top-most nodes only; the device deletes
//      their subtrees). Indices in step 1 count the not-yet-deleted siblings,
//      exactly as the device sees them at that moment.
import { DEVICE_DEFAULTS } from "./native.mjs";
import { valueTokens, word } from "./protocol.mjs";

// A short human name for a new widget (timelines and logs only; never sent to the device).
const labelOf = (d) => {
  const p = d.props ?? {};
  const t = [p.label, p.title, p.text].find((v) => typeof v === "string" && v.trim());
  return t ? t.trim().slice(0, 32) : "";
};

const COMMON_DEFAULTS = { grow: 0, disabled: false, hidden: false };

/** Props sent as bare keywords rather than quoted strings. */
const WORD_PROPS = new Set(["dir", "style", "align", "cross", "variant", "mode", "color", "type", "shape"]);

/** The wire form of a prop value; also the mirror's comparison key. */
export function propToken(prop, v) {
  if (WORD_PROPS.has(prop) && typeof v === "string" && v !== "") return valueTokens(word(v));
  return valueTokens(v);
}

export function valueToken(value) {
  if (value.type === "bool") return value.v ? "1" : "0";
  if (value.type === "number") return String(Math.trunc(value.v));
  return valueTokens(String(value.v));
}

export class DeviceMirror {
  constructor() {
    this.reset();
  }

  reset() {
    this.byKey = new Map(); // key -> mirror node
    this.byId = new Map(); // id -> mirror node
    this.roots = []; // device order of top-level nodes
    this.nextId = 1;
  }

  get size() {
    return this.byId.size;
  }

  allocId() {
    for (let tries = 0; tries < 65535; tries++) {
      const id = this.nextId;
      this.nextId = this.nextId >= 65535 ? 1 : this.nextId + 1;
      if (!this.byId.has(id)) return id;
    }
    throw new Error("no free node id");
  }

  /** Record a value the device reported (the user's edit), so it is not echoed back. */
  noteDeviceValue(id, token) {
    const m = this.byId.get(id);
    if (m) m.valueToken = token;
  }

  /**
   * Diff `roots` (desired device nodes) against the mirror.
   * @param ack the last device event sequence number the gateway has processed
   * @returns protocol operation objects, mirror updated to match
   */
  diff(roots, ack) {
    const ops = [];
    const alive = new Set();
    const doomed = [];

    const reconcile = (parent, desired) => {
      const list = parent ? parent.children : this.roots;
      const parentId = parent ? parent.id : 0;
      desired.forEach((d, i) => {
        let m = this.byKey.get(d.key);
        if (m && m.kind !== d.kind) {
          // Same identity, different widget: replace it, keep its surviving children.
          doomed.push(m);
          this.byKey.delete(d.key);
          m = null;
        }
        if (!m) {
          m = { id: this.allocId(), key: d.key, kind: d.kind, parent, children: [], props: new Map(), valueToken: null };
          ops.push({ op: "NEW", id: m.id, parent: parentId, index: i, kind: d.kind, label: labelOf(d), name: typeof d.props?.key === "string" ? d.props.key : "" });
          list.splice(i, 0, m);
          this.byKey.set(d.key, m);
          this.byId.set(m.id, m);
          const defaults = { ...COMMON_DEFAULTS, ...(DEVICE_DEFAULTS[d.kind] ?? {}) };
          for (const [prop, v] of Object.entries(defaults)) m.props.set(prop, propToken(prop, v));
        } else if (m.parent !== parent) {
          const old = m.parent ? m.parent.children : this.roots;
          old.splice(old.indexOf(m), 1);
          list.splice(i, 0, m);
          m.parent = parent;
          ops.push({ op: "MOVE", id: m.id, parent: parentId, index: i });
        } else {
          const cur = list.indexOf(m);
          if (cur !== i) {
            list.splice(cur, 1);
            list.splice(i, 0, m);
            ops.push({ op: "MOVE", id: m.id, parent: parentId, index: i });
          }
        }
        alive.add(m);
        m.node = d;
        for (const [prop, v] of Object.entries(d.props)) {
          if (v === undefined) continue;
          const token = propToken(prop, v);
          if (m.props.get(prop) !== token) {
            m.props.set(prop, token);
            ops.push({ op: "SET", id: m.id, prop, value: v, token });
          }
        }
        // A per-item prop no longer wanted (a dropped table row r5, chart series s2) is
        // forgotten, so that it is sent again if it comes back.
        for (const prop of m.props.keys()) {
          if (d.props[prop] === undefined && !(prop in COMMON_DEFAULTS) && !(prop in (DEVICE_DEFAULTS[d.kind] ?? {})) && prop !== "key")
            m.props.delete(prop);
        }
        if (d.value) {
          const token = valueToken(d.value);
          if (m.valueToken !== token) {
            m.valueToken = token;
            ops.push({ op: "VAL", id: m.id, value: d.value.v, token, ack });
          }
        }
        reconcile(m, d.children ?? []);
      });
    };
    reconcile(null, roots);

    // Delete the nodes nobody wants any more, top-most first.
    const dead = [...doomed];
    for (const m of this.byId.values()) if (!alive.has(m) && !doomed.includes(m)) dead.push(m);
    const deadSet = new Set(dead);
    for (const m of dead) {
      if (m.parent && deadSet.has(m.parent)) continue; // goes with its parent
      ops.push({ op: "DEL", id: m.id });
      const list = m.parent ? m.parent.children : this.roots;
      const at = list.indexOf(m);
      if (at >= 0) list.splice(at, 1);
    }
    for (const m of dead) {
      this.byId.delete(m.id);
      if (this.byKey.get(m.key) === m) this.byKey.delete(m.key);
    }
    return ops;
  }
}
