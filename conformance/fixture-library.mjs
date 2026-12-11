// The conformance test library (spec/fixtures/1.0/library.json), mapped onto
// native LVGL widgets with the same descriptors the default library uses.
// Parsing uses library.json's schema unchanged, as the upstream runners do.
import { createLibrary, defineAction, defineComponent, defineFunction, markReactive } from "@openuidev/lang-core";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { lvgl, toText, vnode } from "../host/native.mjs";

export const FIXTURES_DIR = path.resolve(
  process.env.OPENUI_FIXTURES ?? fileURLToPath(new URL("./upstream/fixtures-1.0", import.meta.url)),
);

export const spec = JSON.parse(readFileSync(path.join(FIXTURES_DIR, "library.json"), "utf8"));

/** Native mapping of each test component. */
const NATIVE = {
  Stack: lvgl.stack(),
  Card: lvgl.card(),
  Text: lvgl.text(),
  Tag: lvgl.tag(),
  Metric: lvgl.metric(),
  Button: lvgl.button(),
  Form: lvgl.form(),
  Input: lvgl.input(),
  Select: lvgl.select(),
  SelectItem: lvgl.data(),
  // A table is a row of columns; each column is its header over its cells.
  Table: lvgl.custom((p) => vnode("box", { dir: "row", style: "card", gap: 12 }, p.columns ?? [])),
  Col: lvgl.custom((p) =>
    vnode("box", { dir: "column", gap: 2 }, [
      vnode("text", { text: toText(p.label), variant: "heading" }),
      ...(Array.isArray(p.data) ? p.data : []).map((d) => vnode("text", { text: toText(d) })),
    ]),
  ),
};

/** Implementations of library.json's functions, which a client supplies. */
const FUNCTIONS = { Upper: ({ text }) => String(text ?? "").toUpperCase() };

function propsOf(defs, bindable = new Set()) {
  const shape = Object.keys(defs?.properties ?? {}).map((key) => {
    const s = z.any();
    if (bindable.has(key)) markReactive(s);
    return [key, s];
  });
  return z.object(Object.fromEntries(shape));
}

export const fixtureLibrary = {
  ...createLibrary({
    components: Object.entries(spec.components).map(([name, { signature, description }]) =>
      defineComponent({
        name,
        description,
        props: propsOf(spec.schema.$defs[name], new Set([...signature.matchAll(/(\w+)\??: \$binding</g)].map((m) => m[1]))),
        component: NATIVE[name],
      }),
    ),
    functions: Object.entries(spec.schema.functions ?? {}).map(([name, f]) =>
      defineFunction({
        name,
        description: f.description ?? "",
        params: z.object(Object.fromEntries(Object.keys(f.params.properties ?? {}).map((k) => [k, z.any()]))),
        fn: FUNCTIONS[name],
      }),
    ),
    actions: Object.entries(spec.schema.actions ?? {}).map(([name, a]) =>
      defineAction({ name, description: a.description ?? "", params: propsOf(a.params) }),
    ),
    root: spec.root,
  }),
  toJSONSchema: () => spec.schema,
};
