// The default OpenUI component library for LVGL devices. Each component is a
// regular lang-core component (schema, description, prompt signature) whose
// `component` is a native widget descriptor from ./native.mjs.
//
// Positional order is the order of the zod object keys, so the most important
// props come first: that is what a model writes.
import { action, createLibrary, defineComponent } from "@openuidev/lang-core";
import { reactive } from "@openuidev/lang-core/runtime";
import { z } from "zod";
import { lvgl } from "./native.mjs";

const color = z.enum(["red", "orange", "amber", "yellow", "lime", "green", "teal", "cyan", "blue", "indigo", "purple", "pink", "grey"]);

/** Every component of the library; containers accept any of them as children. */
const C = {};
const anyChild = () => z.lazy(() => z.union(Object.values(C).filter((c) => !c.dataOnly).map((c) => c.ref)));

function component(name, description, shape, native, opts = {}) {
  const def = defineComponent({ name, description, props: z.object(shape), component: native });
  C[name] = Object.assign(def, { dataOnly: !!opts.dataOnly });
  return def;
}

const children = () => z.array(anyChild());

component(
  "Stack",
  "Lays out children in a column (default) or a row. The usual root.",
  {
    children: children(),
    direction: z.enum(["column", "row"]).optional(),
    gap: z.number().optional().describe("Space between children in pixels (default 8)"),
    align: z.enum(["start", "center", "end", "between"]).optional(),
    wrap: z.boolean().optional(),
  },
  lvgl.stack(),
);

component(
  "Card",
  "A panel that groups related controls, with an optional title.",
  { children: children(), title: z.string().optional(), variant: z.enum(["card", "panel", "plain"]).optional() },
  lvgl.card(),
);

component(
  "Form",
  "Groups inputs under a form name. Buttons inside submit only when every field's rules pass.",
  { name: z.string(), children: children() },
  lvgl.form(),
);

component(
  "Text",
  "A run of text.",
  {
    text: z.string(),
    variant: z.enum(["body", "title", "heading", "caption", "muted", "mono", "error", "success", "warning"]).optional(),
    align: z.enum(["left", "center", "right"]).optional(),
  },
  lvgl.text(),
);

component("Metric", "A large readout with a caption, e.g. a level or a timer.", {
  label: z.string(),
  value: z.union([z.number(), z.string()]),
  unit: z.string().optional(),
  color: color.optional(),
}, lvgl.metric());

component("Tag", "A small coloured status label.", { text: z.string(), color: color.optional() }, lvgl.tag());

component(
  "Button",
  "A push button. With no action it sends its label to the assistant.",
  {
    label: z.string(),
    action: action().optional(),
    variant: z.enum(["primary", "secondary", "danger", "success", "ghost"]).optional(),
    disabled: z.boolean().optional(),
  },
  lvgl.button(),
);

const numericShape = {
  name: z.string(),
  min: z.number(),
  max: z.number(),
  step: z.number().optional(),
  value: reactive(z.number().optional()),
  label: z.string().optional(),
  unit: z.string().optional().describe('Suffix shown after the value, e.g. "%" or " K"'),
};

component("Slider", "A horizontal slider for a number between min and max. Works with touch, keys and an encoder.", numericShape, lvgl.slider());
component("Knob", "A rotary dial for a number between min and max; suits an encoder.", numericShape, lvgl.knob());

component(
  "Switch",
  "An on/off switch with a label.",
  { name: z.string(), label: z.string().optional(), value: reactive(z.boolean().optional()) },
  lvgl.switch(),
);

component(
  "Checkbox",
  "A checkbox with a label.",
  { name: z.string(), label: z.string(), value: reactive(z.boolean().optional()) },
  lvgl.checkbox(),
);

component(
  "Input",
  "A text field. rules: { required, email, url, numeric, minLength, maxLength, min, max, pattern }.",
  {
    name: z.string(),
    placeholder: z.string().optional(),
    type: z.enum(["text", "password", "number", "email", "multiline"]).optional(),
    rules: z.record(z.string(), z.any()).optional(),
    value: reactive(z.string().optional()),
    label: z.string().optional(),
  },
  lvgl.input(),
);

const SelectItem = component(
  "SelectItem",
  "One option of a Select or List.",
  { value: z.string(), label: z.string() },
  lvgl.data(),
  { dataOnly: true },
);

component(
  "Select",
  "A drop-down choice.",
  {
    name: z.string(),
    items: z.array(SelectItem.ref),
    placeholder: z.string().optional(),
    value: reactive(z.string().optional()),
    label: z.string().optional(),
  },
  lvgl.select(),
);

component(
  "List",
  "A list of selectable rows; one can be chosen.",
  { name: z.string(), items: z.array(SelectItem.ref), value: reactive(z.string().optional()), label: z.string().optional() },
  lvgl.list(),
);

component(
  "Progress",
  "A progress or level bar (read-only).",
  { value: z.number(), max: z.number().optional(), label: z.string().optional(), unit: z.string().optional() },
  lvgl.progress(),
);

component(
  "Indicator",
  "A status light with a label.",
  { label: z.string(), on: z.boolean(), color: color.optional() },
  lvgl.indicator(),
);

component(
  "Matrix",
  "A grid of lit cells, like an LED matrix: a game board, a tray or seat map, a status grid. Each row is a string with one character per cell: 0 or . is off, 1-9 lights it in that palette colour.",
  {
    rows: z.array(z.string()),
    palette: z.array(color).optional().describe("Colours for the digits 1-9"),
    cell: z.number().optional().describe("Cell size in pixels (default 12)"),
    shape: z.enum(["square", "dot"]).optional(),
  },
  lvgl.matrix(),
);

component(
  "Pad",
  'A direction pad (arrows round a centre button) for jogging, steering or playing. Each press writes "up", "down", "left", "right" or "ok" to value, then runs action. Works with touch, arrow keys and an encoder.',
  {
    name: z.string(),
    value: reactive(z.string().optional()),
    action: action().optional(),
    center: z.string().optional().describe('Label of the centre button (default "OK")'),
  },
  lvgl.pad(),
);

component("Spinner", "A busy indicator.", { label: z.string().optional() }, lvgl.spinner());
component("Divider", "A thin horizontal rule.", {}, lvgl.divider());

/** The default library: root `Stack`. */
export const lvglLibrary = createLibrary({
  components: Object.values(C),
  componentGroups: [
    { name: "Layout", components: ["Stack", "Card", "Form", "Divider"] },
    { name: "Display", components: ["Text", "Metric", "Tag", "Progress", "Indicator", "Spinner", "Matrix"] },
    { name: "Input", components: ["Button", "Slider", "Knob", "Switch", "Checkbox", "Input", "Select", "SelectItem", "List", "Pad"] },
  ],
  root: "Stack",
});

/** System prompt for a model that should answer in this library (see host/model.mjs). */
export function lvglPrompt(preamble) {
  return lvglLibrary.prompt({
    preamble:
      preamble ??
      "You design control panels for a small embedded touchscreen (about 360x300 px). Keep panels compact: " +
        "a title, then cards of related controls. Prefer Slider, Knob, Switch and Select over free text.",
    bindings: true,
  });
}
