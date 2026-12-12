// Turn an evaluated OpenUI element tree into the device tree: native widget
// kinds with props, current input values, and stable identity keys.
//
// Identity: a node's key is its component id (the statement name, or `name.n`
// for the n-th call inside a statement), so a widget keeps its identity while
// text streams in, while siblings arrive before or after it, and across edits.
// A component referenced from two places is evaluated separately at each
// (spec 2.3); later occurrences get a `~n` suffix.
import { resolveStateField } from "@openuidev/lang-core";
import { split, tokenize } from "@openuidev/lang-core";
import { scaleRange, toText, vnode } from "./native.mjs";
import { ellipsisFor, fitText } from "./glyphs.mjs";
import { truncateUtf8, utf8Slice } from "./protocol.mjs";

/** The statement a component id belongs to: `root.2` -> `root`. */
export const statementOf = (componentId) => (componentId ? componentId.split(".")[0] : undefined);

/**
 * Name of the statement still being written: the last statement of the text.
 * Spec 4, rule 1: a statement completes only once the next line has begun
 * (a following line that starts with `?` would extend it), so the last one is
 * pending until the stream ends.
 */
export function pendingStatement(text) {
  if (!text) return null;
  try {
    const stmts = split(tokenize(text));
    return stmts.length ? stmts[stmts.length - 1].id : null;
  } catch {
    return null;
  }
}

const isElement = (v) => v && typeof v === "object" && v.type === "element";
const hasContent = (v) => (Array.isArray(v) ? v.some(hasContent) : v != null && v !== false);

/**
 * @param root     evaluated root element (RendererTree.root)
 * @param env      { library, view, streaming, pending, limits: { nodes, depth, text, opts, key },
 *                   fieldErrors: Map<nodeKey, message>, diagnostics: boolean }
 * @returns { roots, count, dropped, fields: Map<key, field>, clicks: Map<key, click> }
 */
export function buildDeviceTree(root, env) {
  const { library, view, limits } = env;
  const seen = new Map();
  const result = { roots: [], count: 0, dropped: 0, held: 0, unknown: [] };
  // One slot stays free for the "not shown" diagnostic.
  const budget = Math.max(1, limits.nodes - 1);

  // Display text is fitted to the device's fonts, then cut to its string limit.
  const charset = limits.charset ?? "ascii";
  const text = (s) => truncateUtf8(fitText(s, charset), limits.text, ellipsisFor(charset));
  const fixProps = (props) => {
    for (const [k, v] of Object.entries(props)) {
      if (typeof v === "string") props[k] = text(v);
      else if (k === "opts" && Array.isArray(v))
        // [value, label, ...]: values are keys the device reports back, so only labels are fitted.
        props[k] = v.map((x, i) => (typeof x !== "string" ? x : i % 2 ? text(x) : truncateUtf8(x, limits.text)));
      else if (Array.isArray(v)) props[k] = v.map((x) => (typeof x === "string" ? text(x) : x));
    }
    return props;
  };

  function keyFor(base) {
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n === 0 ? base : `${base}~${n}`;
  }

  function diag(parentKey, message) {
    return { key: keyFor(`${parentKey}/!diag`), kind: "diag", props: { text: text(message), grow: 0 }, children: [], meta: {} };
  }

  /** Mount `value` (an element, vnode, primitive, or array) under parent; returns nodes. */
  function visit(value, parentKey, depth, formName, grow) {
    if (value == null) return []; // spec 3.2: null renders nothing
    if (Array.isArray(value)) return value.flatMap((v) => visit(v, parentKey, depth, formName, grow));
    if (result.count >= budget) {
      result.dropped++;
      return [];
    }
    if (depth > limits.depth) {
      result.dropped++; // unreachable in practice: containers at the last level are replaced below
      return [];
    }
    if (value && typeof value === "object" && value.$vnode) {
      if (depth === limits.depth && hasContent(value.children)) {
        result.dropped++;
        if (!env.diagnostics) return [];
        result.count++;
        return [diag(parentKey, "Nested too deep for this device")];
      }
      result.count++;
      const key = keyFor(`${parentKey}/${value.kind}`);
      // A composed part may compute its props against the device (a chart inside a card).
      const ctx = { streaming: env.streaming, limits };
      const raw = value.$device ? value.$device(ctx) : { ...value.props };
      const node = { key, kind: value.kind, props: fixProps(raw), children: [], meta: { formName } };
      if (node.props.grow === undefined) node.props.grow = grow;
      if (value.field) attachField(node, value.field, formName, "");
      if (value.click) node.meta.click = { ...value.click, formName };
      node.children = visit(value.children, key, depth + 1, formName, value.childGrow ?? 0);
      return [node];
    }
    if (!isElement(value)) {
      // Spec 3.2: strings, numbers and booleans in a component position render as text.
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
        return visit(vnode("text", { text: toText(value) }), parentKey, depth, formName, grow);
      }
      return [];
    }

    const el = value;
    const comp = library.components[el.typeName];
    const desc = comp?.component;
    const base = el.componentId ?? `${parentKey}/${el.typeName}`;
    const missingKind = desc?.$native && typeof desc.kind === "string" && desc.kind !== "custom" && limits.kinds && !limits.kinds.includes(desc.kind);
    if (!desc || !desc.$native || missingKind) {
      result.unknown.push(el.typeName);
      if (!env.diagnostics) return [];
      result.count++;
      return [diag(parentKey, `Cannot show ${el.typeName}`)];
    }
    if (desc.kind === null) return []; // data for a parent, e.g. SelectItem
    if (desc.kind === "custom") {
      const expanded = desc.expand(el.props, { streaming: env.streaming, limits });
      return visit(expanded, parentKey, depth, formName, grow);
    }

    // An input or button inside a statement that is still streaming would show
    // half-received props (max 1, then 10, then 100): it appears once its
    // statement is complete. Display widgets stream progressively.
    const interactive = !!(desc.field || desc.click);
    if (interactive && env.pending && statementOf(el.componentId) === env.pending) {
      result.held++;
      return [];
    }

    // The device's deepest level cannot hold children: a container there that
    // has any becomes a marker instead of silently losing its contents.
    if (depth === limits.depth && desc.children && hasContent(desc.children(el.props))) {
      result.dropped++;
      if (!env.diagnostics) return [];
      result.count++;
      return [diag(parentKey, "Nested too deep for this device")];
    }

    result.count++;
    const key = keyFor(base);
    const ctx = { streaming: env.streaming, limits, fieldError: env.fieldErrors?.get(key) };
    const props = fixProps(desc.device(el.props, ctx));
    if (props.grow === undefined) props.grow = grow;
    const node = { key, kind: desc.kind, props, children: [], meta: { statementId: el.statementId, componentId: el.componentId, formName } };

    if (desc.field) attachField(node, desc.field(el.props), formName, el.statementId);
    else node.props.key = utf8Slice(el.statementId ?? el.componentId ?? "", limits.key);
    if (desc.click) node.meta.click = { ...desc.click(el.props), formName };

    const childForm = desc.form ? desc.form(el.props) ?? formName : formName;
    const childGrow = desc.childGrow ? desc.childGrow(el.props) : 0;
    if (desc.children) node.children = visit(desc.children(el.props), key, depth + 1, childForm, childGrow);
    return [node];
  }

  /** Bind a device widget to a form field or $variable (spec 5.2, 5.3). */
  function attachField(node, f, formName, fallbackKey) {
    const field = resolveStateField(
      f.name,
      f.value,
      view.store,
      view.evaluationContext,
      (name) => view.getFieldValue(formName, name),
      (name, v) => view.setFieldValue(formName, f.componentType, name, v),
    );
    node.props.key = utf8Slice((f.path ? `${f.name}.${f.path}` : f.name) || fallbackKey || "", limits.key);
    node.meta.field = { ...f, formName, reactive: field.isReactive, setValue: field.setValue, current: field.value };
    node.value = deviceValue(f, field.value);
  }

  result.roots = visit(root, "", 1, undefined, 0);
  if (result.dropped && env.diagnostics && result.roots.length) {
    result.roots.push(diag("", `${result.dropped} more component${result.dropped === 1 ? "" : "s"} not shown: device limit`));
  }
  return result;
}

/**
 * A field's current value in the device's form: scaled integer, 0/1, or text. A field
 * may hold one entry of a record (`path`: a checkbox in a group) or the first element
 * of an array (`wrap: "array"`: a range slider with one thumb).
 */
export function deviceValue(f, v) {
  if (f.path) v = v && typeof v === "object" && !Array.isArray(v) ? v[f.path] : undefined;
  if (f.wrap === "array") v = Array.isArray(v) ? v[0] : v;
  if (v == null && f.fallback !== undefined) v = f.fallback; // e.g. defaultChecked, a default slider value
  if (f.type === "number") {
    const n = typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null;
    const [min] = f.range;
    return { type: "number", v: n == null ? min : Math.round(n * f.factor) };
  }
  if (f.type === "bool") return { type: "bool", v: v === true || v === "true" || v === 1 };
  return { type: "text", v: v == null ? "" : toText(v) };
}

/** The value a device event carries, back in the program's terms. */
export function programValue(f, raw) {
  if (f.type === "number") {
    const n = Number(raw) / f.factor;
    return Number(n.toFixed(f.range[3]));
  }
  if (f.type === "bool") return Number(raw) !== 0;
  return String(raw);
}

export { scaleRange };
