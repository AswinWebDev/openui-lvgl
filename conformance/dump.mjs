// Compare the gateway's intended device tree with what the device reports
// (oui_dump). expectedDump() predicts, from the desired nodes, exactly the
// fields src/oui_widgets.c writes for each widget kind.

const nonEmpty = (o, k, v) => {
  if (v !== "" && v !== undefined && v !== null) o[k] = v;
};

function numeric(props, value) {
  const [min, max, step, dec] = props.range ?? [0, 100, 1, 0];
  const steps = Math.floor((max - min) / step);
  let idx = Math.floor((value - min + Math.floor(step / 2)) / step);
  if (value < min) idx = 0;
  idx = Math.max(0, Math.min(steps, idx));
  return { min, max, step, dec, value: min + idx * step };
}

function expectNode(d) {
  const p = d.props;
  const o = { kind: d.kind };
  nonEmpty(o, "key", p.key);
  switch (d.kind) {
    case "box":
      o.dir = p.dir ?? "column";
      o.style = p.style ?? "plain";
      if (p.title) o.title = p.title;
      break;
    case "text":
      o.text = p.text ?? "";
      if (p.variant && p.variant !== "body") o.variant = p.variant;
      break;
    case "button":
      o.label = p.label ?? "";
      if (p.variant && p.variant !== "primary") o.variant = p.variant;
      break;
    case "slider":
    case "knob": {
      const n = numeric(p, d.value?.v ?? (p.range ?? [0])[0]);
      o.label = p.label ?? "";
      o.value = n.value;
      o.min = n.min;
      o.max = n.max;
      o.step = n.step;
      if (n.dec) o.dec = n.dec;
      nonEmpty(o, "unit", p.unit);
      break;
    }
    case "switch":
    case "check":
      o.label = p.label ?? "";
      o.value = !!d.value?.v;
      break;
    case "input":
      o.label = p.label ?? "";
      o.placeholder = p.placeholder ?? "";
      o.value = d.value?.v ?? "";
      if (p.mode && p.mode !== "text") o.mode = p.mode;
      nonEmpty(o, "error", p.error);
      break;
    case "select":
    case "list": {
      const keys = (p.opts ?? []).filter((_, i) => i % 2 === 0);
      const v = d.value?.v ?? "";
      o.label = p.label ?? "";
      o.value = keys.includes(v) ? v : "";
      o.options = keys;
      if (d.kind === "select" && !keys.includes(v)) o.shown = p.placeholder ?? "";
      break;
    }
    case "progress": {
      const n = numeric(p, p.value ?? 0);
      o.label = p.label ?? "";
      o.value = n.value;
      o.min = n.min;
      o.max = n.max;
      break;
    }
    case "led":
      o.label = p.label ?? "";
      o.on = !!p.on;
      break;
    case "spinner":
      o.label = p.label ?? "";
      break;
    case "metric":
      o.label = p.label ?? "";
      o.value = p.value ?? "";
      break;
    case "diag":
      o.text = p.text ?? "";
      break;
    default:
      break;
  }
  if (p.hidden) o.hidden = true;
  if (p.disabled) o.disabled = true;
  if (d.children?.length) o.children = d.children.map(expectNode);
  return o;
}

export const expectedDump = (roots) => roots.map(expectNode);

/** The device dump without transient state (focus). */
export function normalizeDump(nodes) {
  return nodes.map((n) => {
    const { focused: _f, children, ...rest } = n;
    return children ? { ...rest, children: normalizeDump(children) } : rest;
  });
}
