// The gateway: runs the official OpenUI runtime (parser, evaluator, state,
// queries, mutations, actions) for one message at a time, keeps the device's
// LVGL tree in step with it over the line protocol, and turns device input
// events back into state changes and actions.
//
//   const gw = createGateway({ transport, onAction });
//   await gw.connect();
//   gw.begin(); gw.push(chunk); ...; gw.end();
import { mergeStatements, parseStructuredRules, validate } from "@openuidev/lang-core";
import { createRendererRuntime } from "@openuidev/lang-core/runtime";
import { CHARSETS } from "./glyphs.mjs";
import { lvglLibrary } from "./library.mjs";
import { decodeDeviceLine, encodeOp, byteLength } from "./protocol.mjs";
import { DeviceMirror, valueToken } from "./sync.mjs";
import { buildDeviceTree, pendingStatement, programValue } from "./tree.mjs";

// Widgets a user can operate as soon as they appear (the "first usable control").
const INTERACTIVE_KINDS = new Set(["slider", "knob", "switch", "check", "input", "select", "list", "button", "pad"]);
// How long a click's action may hold back the device events after it (a tool that never answers).
const CLICK_WAIT_MS = 2000;
const TIMELINE_MAX = 512;
const DEFAULT_LIMITS = { nodes: 128, depth: 12, text: 256, opts: 24, line: 1024, key: 31, charset: "ascii" };

/**
 * @param {object} options
 * @param {{send(text: string): void, onLine(cb: (line: string) => void): void, close?(): void}} options.transport
 * @param {import("@openuidev/lang-core").Library} [options.library]  components with native descriptors
 * @param {Record<string, (args: object) => Promise<unknown>> | object} [options.tools]  tool provider for Query/Mutation
 * @param {(event: object) => void} [options.onAction]  host events: continue_conversation, open_url, custom actions
 * @param {(errors: object[]) => void} [options.onError]  OpenUI error list (spec 8.3)
 * @param {(state: object) => void} [options.onStateUpdate]
 * @param {(entry: {dir: "out"|"in", line: string}) => void} [options.onWire]  every protocol line, for logs
 * @param {boolean} [options.diagnostics]  show unknown components and limit overflow on the device (default true)
 * @param {number} [options.windowBytes]  unacknowledged bytes allowed in flight (default 32768)
 */
export function createGateway(options) {
  return new Gateway(options);
}

export class Gateway {
  constructor(options = {}) {
    if (!options.transport) throw new Error("createGateway: a transport is required");
    this.options = options;
    this.library = options.library ?? lvglLibrary;
    this.transport = options.transport;
    this.diagnostics = options.diagnostics ?? true;
    this.windowBytes = options.windowBytes ?? 32768;
    this.device = null;
    this.limits = { ...DEFAULT_LIMITS };
    this.mirror = new DeviceMirror();
    this.batch = 0;
    this.inflight = []; // [{ batch, bytes }]
    this.dirty = false;
    this.lastSeq = 0; // last device event processed
    this.resetBatch = null; // events before this batch's ACK belong to an older message
    this.text = "";
    this.streaming = false;
    this.streamState = "idle";
    this.sentStreamState = null;
    this.runtime = null;
    this.view = null;
    this.tree = null;
    this.desired = { roots: [] };
    this.errors = [];
    this.fieldErrors = new Map();
    this.waiters = [];
    this.metrics = this._freshMetrics();
    this._eventBacklog = [];
    this._clickInFlight = null;
    this.transport.onLine((line) => this._onLine(line));
  }

  _freshMetrics() {
    return {
      startedAt: null, firstWidgetAt: null, firstInteractiveAt: null, endedAt: null,
      chars: 0, firstWidgetChars: null, firstInteractiveChars: null, timeline: [],
      renders: 0, batches: 0, ops: 0, bytes: 0, eventsIn: 0, staleDrops: 0,
    };
  }

  // ─── Connection ───

  /** Handshake: read the device's limits and widget kinds. */
  connect(timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._readyWaiter = null;
        reject(new Error("device did not answer HELLO"));
      }, timeoutMs);
      this._readyWaiter = (info) => {
        clearTimeout(timer);
        resolve(info);
      };
      this._write([encodeOp({ op: "HELLO" })]);
    });
  }

  close() {
    this._stopRuntime();
    this.transport.close?.();
  }

  // ─── Messages ───

  /** Start a new message: clears the device and the state of the previous one. */
  begin({ initialState } = {}) {
    this._stopRuntime();
    this.text = "";
    this.streaming = true;
    this.streamState = "streaming";
    this.initialState = initialState;
    this.fieldErrors.clear();
    this.errors = [];
    this.mirror.reset();
    this.resetPending = true;
    this._eventBacklog = [];
    this._clickInFlight = null;
    this.metrics = this._freshMetrics();
    this.metrics.startedAt = performance.now();
    this.runtime = createRendererRuntime({
      library: this.library,
      initialState: () => this.initialState,
      toolProvider: () => this.options.tools ?? null,
      callbacks: () => ({
        onAction: (e) => this.options.onAction?.(e),
        onError: (errors) => {
          this.errors = errors;
          this.options.onError?.(errors);
        },
        onStateUpdate: (s) => this.options.onStateUpdate?.(s),
      }),
    });
    this.mounted = false;
    this._unsubscribe = this.runtime.subscribe(() => this._schedule());
    this.render();
  }

  /** Append a chunk of OpenUI Lang. */
  push(chunk) {
    if (!this.runtime) this.begin();
    if (!this.streaming) throw new Error("push() after end(): call begin() for a new message");
    this.text += chunk;
    this.metrics.chars = this.text.length;
    this.render();
  }

  /** The host ends the stream (spec 4, rule 7): the pending tail is finalized, queries run. */
  end() {
    if (!this.runtime || !this.streaming) return;
    this.streaming = false;
    this.streamState = "done";
    this.metrics.endedAt = performance.now();
    this.render();
  }

  /** The feed was cut: finalize what arrived, as end() does, and tell the device. */
  cancel() {
    if (!this.runtime || !this.streaming) return;
    this.streaming = false;
    this.streamState = "cancelled";
    this.metrics.endedAt = performance.now();
    this.render();
  }

  /** begin + push + end for a complete program. */
  load(text, opts) {
    this.begin(opts);
    this.push(text);
    this.end();
  }

  /** Edit mode (spec 7): merge a finished patch into the current program by statement name. */
  edit(patch) {
    if (!this.runtime) throw new Error("edit() needs a message");
    if (this.streaming) throw new Error("edit() while streaming: end the message first");
    this.text = mergeStatements(this.text, patch);
    this.render();
    return this.text;
  }

  // ─── Rendering ───

  _schedule() {
    if (this._scheduled) return;
    this._scheduled = true;
    queueMicrotask(() => {
      this._scheduled = false;
      this.render();
    });
  }

  render() {
    if (!this.runtime) return;
    this.metrics.renders++;
    let out = this.runtime.render(this.text, this.streaming);
    if (!this.mounted) {
      this.mounted = true;
      this.runtime.mount();
    } else this.runtime.commit();
    out = this.runtime.render(this.text, this.streaming);
    this.view = out.view;
    this.tree = out.tree;
    this.desired = buildDeviceTree(out.tree.root, {
      library: this.library,
      view: out.view,
      streaming: this.streaming,
      pending: this.streaming ? pendingStatement(this.text) : null,
      limits: this.limits,
      fieldErrors: this.fieldErrors,
      diagnostics: this.diagnostics,
    });
    if (!this.streaming) this._persistDefaults();
    this.flush();
  }

  /** Inputs' literal defaults become form state once streaming ends (react-lang's useSetDefaultValue). */
  _persistDefaults() {
    const walk = (nodes) => {
      for (const n of nodes) {
        const f = n.meta?.field;
        if (f && !f.reactive && f.value !== undefined && f.value !== null && typeof f.value !== "object") {
          const existing = this.view.getFieldValue(f.formName, f.name);
          this.view.applyDefault({ formName: f.formName, componentType: f.componentType, name: f.name, existingValue: existing, defaultValue: f.value });
        }
        walk(n.children);
      }
    };
    walk(this.desired.roots);
  }

  // ─── Sending ───

  _write(lines) {
    const text = lines.join("\n") + "\n";
    for (const line of lines) this.options.onWire?.({ dir: "out", line });
    this.transport.send(text);
    return byteLength(text);
  }

  // ─── Link outages ───

  /** The link to the device is down: keep the program running, send nothing. */
  linkDown() {
    this.linkIsDown = true;
  }

  /**
   * The link is back. The device reports every input's current value first
   * (SYNC), so edits the user made while it was away are kept; then the
   * structure that changed meanwhile is sent. Call only after batches sent
   * before the outage were acknowledged (settled()), or after a RESET.
   */
  linkUp() {
    this.linkIsDown = false;
    if (!this.device) return;
    this.inflight = [];
    const batch = ++this.batch;
    const bytes = this._write([encodeOp({ op: "BEGIN", batch }), encodeOp({ op: "SYNC" }), encodeOp({ op: "END", batch })]);
    this.inflight.push({ batch, bytes });
    this.dirty = true;
  }

  /** Send the difference between the device and the latest desired tree, if the window allows. */
  flush() {
    if (!this.device) return;
    if (this.linkIsDown) {
      this.dirty = true;
      return;
    }
    const inflightBytes = this.inflight.reduce((a, b) => a + b.bytes, 0);
    if (this.inflight.length && inflightBytes >= this.windowBytes) {
      this.dirty = true;
      return;
    }
    this.dirty = false;
    const ops = [];
    if (this.resetPending) ops.push({ op: "RESET" });
    if (this.sentStreamState !== this.streamState) ops.push({ op: "STREAM", state: this.streamState });
    ops.push(...this.mirror.diff(this.desired.roots, this.lastSeq));
    if (this.pendingFocus) {
      const m = this.mirror.byKey.get(this.pendingFocus);
      if (m) ops.push({ op: "FOCUS", id: m.id });
      this.pendingFocus = null;
    }
    if (!ops.length) return this._notifyIdle();
    const batch = ++this.batch;
    if (this.resetPending) {
      this.resetPending = false;
      this.resetBatch = batch;
    }
    this.sentStreamState = this.streamState;
    const lines = [encodeOp({ op: "BEGIN", batch }), ...ops.map(encodeOp), encodeOp({ op: "END", batch })];
    const bytes = this._write(lines);
    this.inflight.push({ batch, bytes });
    const m = this.metrics;
    m.batches++;
    m.ops += ops.length;
    m.bytes += bytes;
    const now = performance.now();
    if (m.startedAt == null) return;
    // When each widget appeared, in time and in characters of the answer received.
    const chars = this.text.length;
    for (const o of ops) {
      if (o.op !== "NEW") continue;
      const usable = INTERACTIVE_KINDS.has(o.kind);
      if (m.firstWidgetAt == null) [m.firstWidgetAt, m.firstWidgetChars] = [now, chars];
      if (usable && m.firstInteractiveAt == null) [m.firstInteractiveAt, m.firstInteractiveChars] = [now, chars];
      if (m.timeline.length < TIMELINE_MAX) m.timeline.push({ ms: +(now - m.startedAt).toFixed(1), chars, id: o.id, kind: o.kind, key: o.name ?? "", label: o.label ?? "", usable });
    }
  }

  // ─── Receiving ───

  _onLine(line) {
    if (!line) return;
    this.options.onWire?.({ dir: "in", line });
    const msg = decodeDeviceLine(line);
    switch (msg.type) {
      case "READY":
        this.device = msg;
        this.limits = {
          nodes: msg.nodes ?? DEFAULT_LIMITS.nodes,
          depth: msg.depth ?? DEFAULT_LIMITS.depth,
          text: Math.min(msg.text ?? DEFAULT_LIMITS.text, Math.floor(((msg.line ?? 1024) - 64) / 4)),
          opts: msg.opts ?? DEFAULT_LIMITS.opts,
          line: msg.line ?? DEFAULT_LIMITS.line,
          key: 31,
          // A device that does not announce its fonts gets LVGL's built-in coverage.
          charset: CHARSETS.includes(msg.charset) ? msg.charset : DEFAULT_LIMITS.charset,
          // Older firmware lacks newer kinds: those components show a diagnostic instead of an ERR.
          kinds: Array.isArray(msg.kinds) && msg.kinds.length ? msg.kinds : undefined,
        };
        this.lastSeq = Math.max(this.lastSeq, msg.seq ?? 0);
        this._readyWaiter?.(msg);
        this._readyWaiter = null;
        this.flush();
        break;
      case "ACK": {
        const i = this.inflight.findIndex((b) => b.batch === msg.n);
        if (i >= 0) this.inflight.splice(0, i + 1);
        if (this.resetBatch != null && msg.n >= this.resetBatch) this.resetBatch = null;
        if (this.dirty) this.flush();
        else this._notifyIdle();
        break;
      }
      case "EV":
        this._onDeviceEvent(msg);
        break;
      case "ERR":
        this.options.onDeviceError?.(msg);
        this.deviceErrors = (this.deviceErrors ?? 0) + 1;
        break;
      case "PONG":
        this._pong?.(msg.n);
        break;
      default:
        break;
    }
  }

  /**
   * Device events apply in the order the device sent them, and a click's action runs to its
   * end before the events after it apply. Lines read together (a UART buffer, a browser frame)
   * are presses made one after another: without this, a second press would find the first
   * press's Mutation still loading and be rejected (spec 6.2), and a change that came after a
   * click would be visible to that click's action.
   */
  _onDeviceEvent(ev) {
    this.metrics.eventsIn++;
    if (this._clickInFlight) this._eventBacklog.push(ev);
    else this._applyDeviceEvent(ev);
  }

  _drainEvents(token) {
    if (this._clickInFlight !== token) return; // a new message started meanwhile
    this._clickInFlight = null;
    while (this._eventBacklog.length && !this._clickInFlight) this._applyDeviceEvent(this._eventBacklog.shift());
  }

  _applyDeviceEvent(ev) {
    if (this.resetBatch != null) {
      // Sent before the device cleared the previous message: not about this one.
      this.metrics.staleDrops++;
      return;
    }
    this.lastSeq = Math.max(this.lastSeq, ev.seq);
    const m = this.mirror.byId.get(ev.id);
    const node = m?.node;
    if (!node || !this.view) return;
    if (ev.event === "change" && node.meta.field) {
      const f = node.meta.field;
      let value = programValue(f, ev.value);
      if (f.wrap === "array") value = [value];
      if (f.path) {
        // One entry of a record (a checkbox of a group): keep the others.
        const cur = this._fieldValue(f);
        value = { ...(cur && typeof cur === "object" && !Array.isArray(cur) ? cur : {}), [f.path]: value };
      }
      // The device already shows this value: record it so the next diff does not echo it.
      this.mirror.noteDeviceValue(ev.id, valueToken({ type: f.type, v: f.type === "text" ? String(ev.value) : Number(ev.value) }));
      if (f.reactive) f.setValue(value);
      else this.view.setFieldValue(f.formName, f.componentType, f.name, value);
      if (this.fieldErrors.has(node.key)) this._validateField(node, value);
      this._schedule();
    } else if (ev.event === "click" && node.meta.click) {
      const token = {};
      this._clickInFlight = token;
      const timer = setTimeout(() => this._drainEvents(token), CLICK_WAIT_MS);
      timer?.unref?.();
      this._click(node).finally(() => {
        clearTimeout(timer);
        this._drainEvents(token);
      });
    }
  }

  _fieldNodes(formName) {
    const out = [];
    const walk = (nodes) => {
      for (const n of nodes) {
        if (n.meta?.field && n.meta.field.formName === formName && n.meta.field.rules) out.push(n);
        walk(n.children);
      }
    };
    walk(this.desired.roots);
    return out;
  }

  /** A field's current value: its $variable for a binding, else its form field or literal default. */
  _fieldValue(f) {
    if (f.reactive) return this.view.store.get(f.value.target);
    const v = this.view.getFieldValue(f.formName, f.name);
    return v === undefined ? f.value : v;
  }

  _validateField(node, value) {
    const rules = parseStructuredRules(node.meta.field.rules);
    const error = rules.length ? validate(value, rules) : undefined;
    if (error) this.fieldErrors.set(node.key, error);
    else this.fieldErrors.delete(node.key);
    return !error;
  }

  async _click(node) {
    const { label, action, formName } = node.meta.click;
    if (this.streaming) return; // buttons are disabled while streaming; a late click is ignored
    if (formName) {
      // Spec 5.4: a form submits only when every field passes.
      let firstInvalid = null;
      for (const field of this._fieldNodes(formName)) {
        const ok = this._validateField(field, this._fieldValue(field.meta.field));
        if (!ok && !firstInvalid) firstInvalid = field.key;
      }
      if (firstInvalid) {
        this.pendingFocus = firstInvalid;
        this.render();
        return;
      }
      this.render();
    }
    try {
      await this.view.triggerAction(label, formName, action);
    } catch (e) {
      this.options.onError?.([{ source: "runtime", code: "runtime-error", message: String(e?.message ?? e) }]);
    }
  }

  // ─── Lifecycle helpers ───

  _stopRuntime() {
    this._unsubscribe?.();
    this._unsubscribe = null;
    this.runtime?.unmount();
    this.runtime = null;
    this.view = null;
  }

  /** Work is outstanding: unacknowledged batches, or changes waiting for the link or the window. */
  _busy() {
    return this.inflight.length > 0 || (this.dirty && !this.linkIsDown) || !!this._scheduled;
  }

  _notifyIdle() {
    if (this._busy()) return;
    const waiters = this.waiters;
    this.waiters = [];
    for (const w of waiters) w();
  }

  /**
   * Resolves when the device has acknowledged everything and no render is
   * pending. Rejects after `timeoutMs` with what is still outstanding.
   */
  async settled({ rounds = 3, timeoutMs = 5000 } = {}) {
    for (let i = 0; i < rounds; i++) {
      await new Promise((r) => setTimeout(r, 0));
      if (this._busy()) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            this.waiters = this.waiters.filter((w) => w !== done);
            reject(new Error(`gateway not settled after ${timeoutMs} ms: ` + JSON.stringify({
              inflight: this.inflight, dirty: this.dirty, scheduled: !!this._scheduled, batch: this.batch })));
          }, timeoutMs);
          const done = () => {
            clearTimeout(timer);
            resolve();
          };
          this.waiters.push(done);
          this._notifyIdle();
        });
      }
    }
  }

  /** Round-trip time to the device in milliseconds. */
  ping() {
    const n = (this._pingN = (this._pingN ?? 0) + 1);
    const t0 = performance.now();
    return new Promise((resolve) => {
      this._pong = (k) => {
        if (k === n) resolve(performance.now() - t0);
      };
      this._write([encodeOp({ op: "PING", n })]);
    });
  }

  /** Every widget created since begin(): when (ms after the start, characters received) and what. */
  timeline() {
    return this.metrics.timeline.slice();
  }

  /** Summary for logs and benchmarks. */
  stats() {
    const m = this.metrics;
    const rel = (t) => (t == null || m.startedAt == null ? null : +(t - m.startedAt).toFixed(2));
    return {
      firstWidgetMs: rel(m.firstWidgetAt),
      firstInteractiveMs: rel(m.firstInteractiveAt),
      chars: m.chars,
      firstWidgetChars: m.firstWidgetChars,
      firstInteractiveChars: m.firstInteractiveChars,
      endMs: rel(m.endedAt),
      renders: m.renders,
      batches: m.batches,
      ops: m.ops,
      bytes: m.bytes,
      eventsIn: m.eventsIn,
      staleDrops: m.staleDrops,
      nodes: this.mirror.size,
      held: this.desired.held ?? 0,
      deviceErrors: this.deviceErrors ?? 0,
    };
  }
}
