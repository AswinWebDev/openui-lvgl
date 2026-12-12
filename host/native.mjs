// Native widget descriptors: how an OpenUI component maps onto the device's
// LVGL widget kinds. A library component carries one of these in its
// `component` field (lang-core stores it opaquely, as React stores a renderer):
//
//   defineComponent({ name: "Slider", props, description, component: lvgl.slider() })
//
// Every factory reads the conventional prop names by default and accepts a
// `map(props)` function to adapt a library that names its props differently.
import { fitText } from "./glyphs.mjs";

/** The device's widget kinds and the keyword values each enumerated prop accepts. */
export const DEVICE = {
  kinds: ["box", "text", "button", "slider", "knob", "switch", "check", "input", "select", "list",
    "progress", "led", "spinner", "metric", "diag", "divider", "chart", "pie", "table", "tabs", "matrix", "pad"],
  words: {
    dir: ["column", "row"],
    style: ["plain", "card", "panel", "bar"],
    align: ["start", "center", "end", "between", "around", "evenly"],
    cross: ["start", "center", "end"],
    textVariant: ["body", "title", "heading", "caption", "muted", "mono", "metric", "error", "success",
      "warning", "tag"],
    textAlign: ["left", "center", "right"],
    buttonVariant: ["primary", "secondary", "danger", "success", "ghost"],
    inputMode: ["text", "password", "number", "email", "multiline"],
    colors: ["red", "pink", "purple", "indigo", "blue", "cyan", "teal", "green", "lime", "yellow", "amber",
      "orange", "brown", "grey", "gray"],
  },
};

/** Props a freshly created widget already has; the gateway does not send these. */
export const DEVICE_DEFAULTS = {
  box: { dir: "column", gap: 8, style: "plain", title: "", wrap: false, align: "start", cross: "start" },
  text: { text: "", variant: "body", align: "left", color: "" },
  button: { label: "", variant: "primary", disabled: false },
  slider: { label: "", unit: "", range: [0, 100, 1, 0], disabled: false },
  knob: { label: "", unit: "", range: [0, 100, 1, 0], disabled: false },
  switch: { label: "", disabled: false },
  check: { label: "", disabled: false },
  input: { label: "", placeholder: "", mode: "text", error: "", disabled: false },
  select: { label: "", placeholder: "", opts: [], disabled: false },
  list: { label: "", opts: [], disabled: false },
  progress: { label: "", unit: "", range: [0, 100, 1, 0], value: 0 },
  led: { label: "", on: false, color: "" },
  spinner: { label: "" },
  metric: { label: "", value: "", color: "" },
  diag: { text: "" },
  divider: {},
  chart: { type: "line", points: 1, range: [0, 100], nseries: 0, labels: [], legend: [], height: 120 },
  pie: { donut: false },
  table: { cols: 1, rows: 0 },
  tabs: { titles: [], selected: 0 },
  matrix: { cols: 8, rows: 8, cell: 12, shape: "square", pal: [] },
  pad: { center: "OK", disabled: false },
};

/** Device-side bounds of the data kinds (src/oui_widgets.c). */
export const DATA_LIMITS = { series: 4, points: 64, slices: 8, cols: 8, rows: 64, matrix: 32, palette: 9, padCenter: 15 };

const pick = (v, allowed, fallback) => (typeof v === "string" && allowed.includes(v) ? v : fallback);

/** A value as display text: the spec's rule that primitives in a component position render as text. */
export function toText(v) {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  if (typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.map(toText).filter((s) => s !== "").join(", ");
  if (typeof v === "object" && v.type === "element") return "";
  try {
    return JSON.stringify(v);
  } catch {
    return "";
  }
}

const num = (v, d) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const str = (v) => (typeof v === "string" ? v : toText(v));
const decimals = (x) => {
  if (!Number.isFinite(x) || Number.isInteger(x)) return 0;
  const s = String(x);
  const e = s.indexOf("e-");
  if (e >= 0) return Math.min(6, Number(s.slice(e + 2)));
  const dot = s.indexOf(".");
  return dot < 0 ? 0 : Math.min(6, s.length - dot - 1);
};

/**
 * A numeric range in the device's fixed-point form: [min, max, step] scaled by
 * 10^dec, plus dec. Keeps the step count bounded and max >= min.
 */
export function scaleRange(min, max, step) {
  let lo = num(min, 0);
  let hi = num(max, 100);
  if (hi < lo) [lo, hi] = [hi, lo];
  let st = num(step, 0);
  if (!(st > 0)) st = hi - lo > 0 && hi - lo <= 1 ? (hi - lo) / 100 : 1;
  const dec = Math.max(decimals(lo), decimals(hi), decimals(st));
  const f = 10 ** dec;
  const smin = Math.round(lo * f);
  const smax = Math.round(hi * f);
  let sstep = Math.max(1, Math.round(st * f));
  if ((smax - smin) / sstep > 100000) sstep = Math.ceil((smax - smin) / 100000);
  return { range: [smin, smax, sstep, dec], factor: f };
}

/**
 * A node that has no component of its own, such as a table cell's text. `extra` may
 * carry a field ({ name, value, type, componentType, path?, wrap? }) or a click
 * ({ label, action }) for interactive parts of a composed component.
 */
export const vnode = (kind, props = {}, children = [], extra = {}) => ({ $vnode: true, kind, props, children, ...extra });

/** A composed part drawn by a native descriptor: its props are computed against the device's limits. */
export const part = (desc, data, extra = {}) => vnode(desc.kind, {}, [], { $device: (ctx) => desc.device(data, ctx), ...extra });

/** A missing chart point. */
const NONE = Object.freeze({ word: "none" });

/** 1, 2, 2.5 or 5 times a power of ten, at or above x: a readable top for a value axis. */
function niceCeil(x) {
  if (!(x > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(x));
  for (const k of [1, 2, 2.5, 5, 10]) if (k * p >= x - 1e-12) return k * p;
  return 10 * p;
}

const utf8Slice = (s, max) => {
  let out = "";
  let used = 0;
  for (const ch of String(s)) {
    const n = new TextEncoder().encode(ch).length;
    if (used + n > max) break;
    out += ch;
    used += n;
  }
  return out;
};

const descriptor = (d) => Object.freeze({ ...d, $native: true });

/** Container: Stack, Card, Form, Row, ... */
function box(defaults, map) {
  return descriptor({
    kind: "box",
    device(p) {
      const m = map ? map(p) : p;
      return {
        dir: pick(m.direction ?? m.dir, DEVICE.words.dir, defaults.dir ?? "column"),
        gap: Math.max(0, Math.min(64, Math.round(num(m.gap, defaults.gap ?? 8)))),
        style: pick(m.style ?? m.variant, DEVICE.words.style, defaults.style ?? "plain"),
        title: str(m.title ?? ""),
        wrap: m.wrap === true,
        align: pick(m.align, DEVICE.words.align, "start"),
        cross: pick(m.cross, DEVICE.words.cross, "start"),
      };
    },
    children: (p) => (map ? map(p) : p).children,
    form: defaults.form ? (p) => str((map ? map(p) : p).name) || undefined : undefined,
    /** Children of a row share its width unless they set their own. */
    childGrow: (p) => (pick((map ? map(p) : p).direction ?? (map ? map(p) : p).dir, DEVICE.words.dir, defaults.dir ?? "column") === "row" ? 1 : 0),
  });
}

export const lvgl = {
  stack: (map) => box({ dir: "column" }, map),
  row: (map) => box({ dir: "row" }, map),
  card: (map) => box({ dir: "column", style: "card" }, map),
  form: (map) => box({ dir: "column", form: true }, map),

  text: (map) =>
    descriptor({
      kind: "text",
      device(p) {
        const m = map ? map(p) : p;
        return {
          text: str(m.text),
          variant: pick(m.variant, DEVICE.words.textVariant, "body"),
          align: pick(m.align, DEVICE.words.textAlign, "left"),
          color: pick(m.color, DEVICE.words.colors, ""),
        };
      },
    }),

  tag: (map) =>
    descriptor({
      kind: "text",
      device(p) {
        const m = map ? map(p) : p;
        return { text: str(m.text), variant: "tag", align: "left", color: pick(m.color, DEVICE.words.colors, "") };
      },
    }),

  metric: (map) =>
    descriptor({
      kind: "metric",
      device(p) {
        const m = map ? map(p) : p;
        const unit = str(m.unit ?? "");
        return { label: str(m.label), value: str(m.value) + (unit ? " " + unit : ""), color: pick(m.color, DEVICE.words.colors, "") };
      },
    }),

  button: (map) =>
    descriptor({
      kind: "button",
      device(p, ctx) {
        const m = map ? map(p) : p;
        return {
          label: str(m.label),
          variant: pick(m.variant, DEVICE.words.buttonVariant, "primary"),
          // Actions wait for the stream to end (spec 4, rule 6); inputs do not.
          disabled: m.disabled === true || ctx.streaming,
        };
      },
      click: (p) => {
        const m = map ? map(p) : p;
        return { label: str(m.label), action: m.action ?? undefined };
      },
    }),

  slider: (map) => numeric("slider", map),
  knob: (map) => numeric("knob", map),

  switch: (map) => toggle("switch", map),
  checkbox: (map) => toggle("check", map),

  input: (map) =>
    descriptor({
      kind: "input",
      device(p, ctx) {
        const m = map ? map(p) : p;
        return {
          label: str(m.label ?? ""),
          placeholder: str(m.placeholder ?? ""),
          mode: pick(m.type ?? m.mode, DEVICE.words.inputMode, "text"),
          error: ctx.fieldError ?? "",
          disabled: m.disabled === true,
        };
      },
      field: (p) => {
        const m = map ? map(p) : p;
        return { name: str(m.name), value: m.value, type: "text", componentType: "input", rules: m.rules };
      },
    }),

  select: (map) => choice("select", map),
  list: (map) => choice("list", map),

  progress: (map) =>
    descriptor({
      kind: "progress",
      device(p) {
        const m = map ? map(p) : p;
        const { range, factor } = scaleRange(num(m.min, 0), num(m.max, 100), m.step);
        return { label: str(m.label ?? ""), unit: str(m.unit ?? ""), range, value: Math.round(num(m.value, 0) * factor) };
      },
    }),

  indicator: (map) =>
    descriptor({
      kind: "led",
      device(p) {
        const m = map ? map(p) : p;
        return { label: str(m.label ?? ""), on: !!m.on, color: pick(m.color, DEVICE.words.colors, "") };
      },
    }),

  spinner: (map) =>
    descriptor({
      kind: "spinner",
      device(p) {
        const m = map ? map(p) : p;
        return { label: str(m.label ?? "") };
      },
    }),

  divider: () => descriptor({ kind: "divider", device: () => ({}) }),

  /**
   * A chart: map(p) gives { type: "line"|"bar"|"area", labels: string[], series: [{ name, values }],
   * height? }. Values are scaled to one fixed-point factor; the value axis starts at zero
   * unless the data is negative and ends at a round number above the largest value.
   */
  chart: (map) =>
    descriptor({
      kind: "chart",
      device(p, ctx) {
        const m = map ? map(p) : p;
        const pointsMax = Math.min(DATA_LIMITS.points, (ctx.limits.opts ?? 24) * 2);
        const series = (Array.isArray(m.series) ? m.series : []).slice(0, DATA_LIMITS.series);
        const labels = (Array.isArray(m.labels) ? m.labels : []).map((l) => str(l));
        const points = Math.min(pointsMax, Math.max(labels.length, ...series.map((s) => (Array.isArray(s.values) ? s.values.length : 0)), 0));
        const all = series.flatMap((s) => (Array.isArray(s.values) ? s.values.slice(0, points) : [])).filter((v) => typeof v === "number" && Number.isFinite(v));
        const dec = Math.min(3, Math.max(0, ...all.map(decimals)));
        const f = 10 ** dec;
        const lo = Math.min(0, ...all);
        const hi = niceCeil(Math.max(lo + 1e-9, ...all));
        const out = {
          type: pick(m.type, ["line", "bar", "area"], "line"),
          points: Math.max(1, points),
          range: [Math.round(lo * f), Math.max(Math.round(lo * f) + 1, Math.round(hi * f))],
          nseries: series.length,
          labels: labels.slice(0, points).map((l) => utf8Slice(l, 16)),
          legend: series.length > 1 ? series.map((s) => utf8Slice(str(s.name), 24)) : [],
          height: Math.max(60, Math.min(240, Math.round(num(m.height, 120)))),
        };
        series.forEach((s, i) => {
          const vals = (Array.isArray(s.values) ? s.values : []).slice(0, points);
          out[`s${i}`] = vals.map((v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * f) : NONE));
        });
        return out;
      },
    }),

  /** A pie or donut: map(p) gives { labels: string[], values: number[], donut? }. */
  pie: (map) =>
    descriptor({
      kind: "pie",
      device(p) {
        const m = map ? map(p) : p;
        const labels = Array.isArray(m.labels) ? m.labels : [];
        const values = (Array.isArray(m.values) ? m.values : []).slice(0, DATA_LIMITS.slices).map((v) => (typeof v === "number" && v > 0 ? v : 0));
        const dec = Math.min(3, Math.max(0, ...values.map(decimals)));
        const f = 10 ** dec;
        return {
          donut: m.donut === true,
          slices: values.flatMap((v, i) => [utf8Slice(str(labels[i] ?? ""), 24), Math.min(2e9 / DATA_LIMITS.slices, Math.round(v * f))]),
        };
      },
    }),

  /**
   * A table: map(p) gives { columns: string[], rows: string[][] }. Row 0 on the device is
   * the header; each row is one property (r1, r2, ...) so a changed cell resends one row.
   */
  table: (map) =>
    descriptor({
      kind: "table",
      device(p, ctx) {
        const m = map ? map(p) : p;
        const columns = (Array.isArray(m.columns) ? m.columns : []).slice(0, DATA_LIMITS.cols).map((c) => str(c));
        const cols = Math.max(1, columns.length);
        // One row is one protocol line: share it between the cells, with room for quoting.
        const cell = Math.max(8, Math.floor(((ctx.limits.line ?? 1024) - 64) / cols / 2));
        const fit = (s) => utf8Slice(str(s), cell);
        const rows = (Array.isArray(m.rows) ? m.rows : []).slice(0, DATA_LIMITS.rows - 1);
        const out = { cols, rows: rows.length + 1, r0: columns.map(fit) };
        rows.forEach((r, i) => (out[`r${i + 1}`] = (Array.isArray(r) ? r : []).slice(0, cols).map(fit)));
        return out;
      },
    }),

  /** Tabs: map(p) gives { titles: string[], pages: children }; one child per tab. */
  tabs: (map) =>
    descriptor({
      kind: "tabs",
      device(p, ctx) {
        const m = map ? map(p) : p;
        return { titles: (Array.isArray(m.titles) ? m.titles : []).slice(0, ctx.limits.opts).map((t) => utf8Slice(str(t), 32)) };
      },
      children: (p) => (map ? map(p) : p).pages,
    }),

  /**
   * A grid of lit cells, drawn by the device without an object per cell: map(p) gives
   * { rows, palette?, cell?, shape? }. A row is a string, one character per cell ("0", "."
   * or a space is off, "1"-"9" a palette colour, any other character colour 1), or an array
   * of numbers. Rows are separate props, so a change resends only the rows that changed.
   */
  matrix: (map) =>
    descriptor({
      kind: "matrix",
      device(p) {
        const m = map ? map(p) : p;
        const src = Array.isArray(m.rows) ? m.rows : typeof m.rows === "string" ? m.rows.split("\n") : [];
        const rows = src.slice(0, DATA_LIMITS.matrix).map(matrixRow);
        const cols = Math.min(DATA_LIMITS.matrix, Math.max(1, ...rows.map((r) => r.length)));
        const palette = (Array.isArray(m.palette) ? m.palette : []).slice(0, DATA_LIMITS.palette).map((c) => (typeof c === "string" && (DEVICE.words.colors.includes(c) || /^#[0-9a-fA-F]{6}$/.test(c)) ? c : "grey"));
        const out = {
          cols,
          rows: Math.max(1, rows.length),
          cell: Math.max(4, Math.min(48, Math.round(num(m.cell, 12)))),
          shape: pick(m.shape, ["square", "dot"], "square"),
          pal: palette,
        };
        rows.forEach((r, i) => (out[`r${i}`] = r.padEnd(cols, "0").slice(0, cols)));
        return out;
      },
    }),

  /**
   * A direction pad: each press writes "up", "down", "left", "right" or "ok" to its field
   * and then clicks, so the program binds the direction and runs one action. map(p) gives
   * { name, value, action?, center?, disabled? }.
   */
  pad: (map) =>
    descriptor({
      kind: "pad",
      device(p, ctx) {
        const m = map ? map(p) : p;
        // Actions wait for the stream to end (spec 4, rule 6), as a button's do.
        const center = utf8Slice(fitText(str(m.center ?? "OK"), ctx.limits.charset ?? "ascii"), DATA_LIMITS.padCenter);
        return { center, disabled: m.disabled === true || ctx.streaming };
      },
      field: (p) => {
        const m = map ? map(p) : p;
        return { name: str(m.name), value: m.value, type: "text", componentType: "pad" };
      },
      click: (p) => {
        const m = map ? map(p) : p;
        return { label: str(m.label ?? m.name ?? ""), action: m.action ?? undefined };
      },
    }),

  /** A component that is data for its parent (SelectItem, Col, ...): never mounted on its own. */
  data: () => descriptor({ kind: null }),

  /** Anything else: a custom mapping returning { kind, props, children }. */
  custom: (fn) => descriptor({ kind: "custom", expand: fn }),
};

/** A matrix row as the device's digit string: "0" is off, "1"-"9" a palette colour. */
function matrixRow(r) {
  if (Array.isArray(r)) return r.slice(0, DATA_LIMITS.matrix).map((v) => (v === true ? "1" : String(Math.max(0, Math.min(9, Math.round(num(Number(v), 0))))))).join("");
  let out = "";
  for (const ch of str(r)) {
    if (out.length >= DATA_LIMITS.matrix) break;
    out += ch >= "0" && ch <= "9" ? ch : ch === "." || ch === " " ? "0" : "1";
  }
  return out;
}

function numeric(kind, map) {
  return descriptor({
    kind,
    device(p) {
      const m = map ? map(p) : p;
      const { range } = scaleRange(m.min, m.max, m.step);
      return {
        label: str(m.label ?? m.name ?? ""),
        unit: str(m.unit ?? ""),
        range,
        disabled: m.disabled === true,
      };
    },
    field: (p) => {
      const m = map ? map(p) : p;
      const { range, factor } = scaleRange(m.min, m.max, m.step);
      return { name: str(m.name), value: m.value, type: "number", componentType: kind, factor, range };
    },
  });
}

function toggle(kind, map) {
  return descriptor({
    kind,
    device(p) {
      const m = map ? map(p) : p;
      return { label: str(m.label ?? m.name ?? ""), disabled: m.disabled === true };
    },
    field: (p) => {
      const m = map ? map(p) : p;
      return { name: str(m.name), value: m.value, type: "bool", componentType: kind === "check" ? "checkbox" : kind };
    },
  });
}

/** Option items: SelectItem elements (props value, label), { value, label } objects or plain strings. */
function optionsOf(items) {
  const out = [];
  for (const it of Array.isArray(items) ? items : []) {
    const o = it && typeof it === "object" ? (it.type === "element" ? it.props : it) : null;
    if (o) {
      const v = str(o.value ?? o.label);
      out.push([v, str(o.label ?? o.value)]);
    } else if (typeof it === "string" || typeof it === "number") out.push([String(it), String(it)]);
  }
  return out;
}

function choice(kind, map) {
  return descriptor({
    kind,
    device(p, ctx) {
      const m = map ? map(p) : p;
      const opts = optionsOf(m.items ?? m.options).slice(0, ctx.limits.opts);
      const d = { label: str(m.label ?? ""), opts: opts.flat(), disabled: m.disabled === true };
      if (kind === "select") d.placeholder = str(m.placeholder ?? "");
      return d;
    },
    field: (p) => {
      const m = map ? map(p) : p;
      return { name: str(m.name), value: m.value, type: "text", componentType: kind };
    },
  });
}
