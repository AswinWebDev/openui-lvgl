import { createStreamingParser } from "@openuidev/lang-core";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

// The exercise deliberately uses three library components and one flat layout.
const components = {
  Stack: { children: { type: "array" } },
  TextContent: { text: { type: "string" } },
  Slider: { initial: { type: "integer" } }
};
const schema = { $defs: {}, properties: {} };
for (const [name, properties] of Object.entries(components)) {
  schema.$defs[name] = { type: "object", properties, required: Object.keys(properties) };
  schema.properties[name] = { $ref: "#/$defs/" + name };
}
const parser = createStreamingParser(schema);
const emitted = new Map();
function render(result) {
  if (result.root?.typeName !== "Stack") return;
  for (const child of result.root.props.children ?? []) {
    if (!child || child.partial || !child.componentId) continue;
    const id = child.componentId;
    let command;
    if (child.typeName === "TextContent" && typeof child.props.text === "string") {
      if (/[\r\n\0]/.test(child.props.text)) throw Error("Only single-line labels in this proof");
      command = "label " + id + " " + child.props.text;
    } else if (child.typeName === "Slider" && Number.isInteger(child.props.initial)) {
      command = "slider " + id + " " + child.props.initial;
    } else continue;
    if (emitted.get(id) === command) continue;
    emitted.set(id, command);
    console.log(command);
  }
}
if (process.argv.includes("--test")) {
  const source = readFileSync(new URL("./example.openui", import.meta.url), "utf8");
  const split = source.indexOf("later =");
  for (const char of source.slice(0, split)) render(parser.push(char));
  assert(emitted.has("brightness") && !emitted.has("later"));
  console.log("right brightness\nsnapshot before.ppm");
  for (const char of source.slice(split)) render(parser.push(char));
  render(parser.push("", true));
  assert(emitted.has("later"));
  console.log("verify brightness 41\nsnapshot after.ppm");
} else {
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) render(parser.push(chunk));
  render(parser.push("", true));
  console.log("snapshot result.ppm");
}
