#!/usr/bin/env node
// OpenUI 1.0 conformance for OpenUI for LVGL.
//
// Runs every case of the pinned fixture set (spec/fixtures/1.0, Appendix B)
// through this project's gateway and the native LVGL device simulator:
//
//   L1  program   The canonical result (root, errors, unresolved, orphans,
//                 incomplete, state, statements) read from the gateway after the
//                 stream ends. Parsing and evaluation are @openuidev/lang-core's
//                 (inherited); the stream, edit and runtime driving are ours.
//                 Streaming cases are pushed chunk by chunk and also loaded
//                 whole; both must match.
//   L1N native    The tree the device actually built (dumped from LVGL) equals
//                 the widget mapping of the evaluated tree, and a streamed mount
//                 equals a batch mount. Implemented here.
//   L2  interact  interactions.json replayed as native input: pointer clicks on
//                 LVGL buttons and keypad typing into LVGL text areas. Host
//                 events, state and tool calls are compared. Implemented here.
//
// Comparison rules follow spec/fixtures/1.0/README.md; the summary and the
// multiset matching are ported from upstream's conformance.test.ts (MIT).
//
//   node conformance/run.mjs [--filter text] [--json reports/conformance.json] [--md COVERAGE.md]
import { evaluate, parseStructuredRules, validate } from "@openuidev/lang-core";
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { createGateway } from "../host/gateway.mjs";
import { spawnSimulator } from "../host/sim.mjs";
import { expectedDump, normalizeDump } from "./dump.mjs";
import { FIXTURES_DIR, fixtureLibrary, spec } from "./fixture-library.mjs";

process.env.OPENUI_TELEMETRY_DISABLED = "1";
// lang-core warns once per evaluation of an inline Query in a computed
// expression (evaluation/001 expects exactly that case to read null); count
// these instead of printing them.
let upstreamWarnings = 0;
const warn = console.warn;
console.warn = (...a) => (String(a[0]).startsWith("[openui]") ? upstreamWarnings++ : warn(...a));
const args = process.argv.slice(2);
const opt = (name, d) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : d;
};
const filter = opt("--filter", "");
const jsonOut = opt("--json", "reports/conformance.json");
const mdOut = opt("--md", "COVERAGE.md");
const quiet = args.includes("--quiet");
const wireLog = opt("--wire", ""); // record every gateway -> device line, for replaying a failure

const json = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
const same = (a, b) => isDeepStrictEqual(json(a), json(b));
const str = JSON.stringify;
const dirs = (...p) =>
  readdirSync(path.join(FIXTURES_DIR, ...p), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

// ─── Summary (fixtures README, "How the tree is summarized") ───

const actionParams = Object.fromEntries(
  Object.entries(spec.schema.actions ?? {}).map(([n, a]) => [n, Object.keys(a.params?.properties ?? {})]),
);

function summarizeAction(s, ev) {
  switch (s.type) {
    case "continue_conversation":
      return { action: "ToAssistant", args: s.context == null ? [s.message] : [s.message, s.context] };
    case "open_url":
      return { action: "OpenUrl", args: [s.url] };
    case "set":
      return { action: "Set", args: [s.target, ev(s.valueAST) ?? null] };
    case "reset":
      return { action: "Reset", args: s.targets };
    case "run":
      return { action: "Run", args: [s.statementId] };
    default: {
      const params = s.params ?? {};
      const keys = actionParams[s.name] ?? Object.keys(params);
      return { action: s.name, args: keys.map((k) => summarize(params[k], ev)) };
    }
  }
}

function summarize(v, ev) {
  if (v == null || typeof v !== "object") return v ?? null;
  if (Array.isArray(v)) return v.map((x) => summarize(x, ev));
  if (v.type === "element") {
    const props = Object.entries(v.props)
      .map(([k, pv]) => [k, summarize(pv, ev)])
      .filter(([, s]) => s !== null);
    return { type: v.typeName, props: Object.fromEntries(props) };
  }
  if (Array.isArray(v.steps)) return { actions: v.steps.map((s) => summarizeAction(s, ev)) };
  if (v.__reactive === "assign") return { $binding: v.target };
  return Object.fromEntries(Object.entries(v).map(([k, pv]) => [k, summarize(pv, ev)]));
}

// ─── Comparison ───

function claims(expected, actual) {
  const pool = [...actual];
  return [...expected]
    .sort((a, b) => Object.keys(b).length - Object.keys(a).length)
    .every((e) => {
      const i = pool.findIndex((a) => Object.entries(e).every(([k, v]) => same(v, a[k] ?? null)));
      return i !== -1 && pool.splice(i, 1).length === 1;
    });
}
const asSet = (xs) => (Array.isArray(xs) ? [...new Set(xs)].sort() : xs);
const COMPARE = {
  root: same,
  errors: (w, g) => w.length === g.length && claims(w, g),
  unresolved: (w, g) => same(asSet(w), asSet(g)),
  orphans: (w, g) => same(asSet(w), asSet(g)),
  incomplete: same,
  state: same,
  statements: same,
  errorObjects: (w, g) => claims(w, g),
};
const OPTIONAL = ["state", "statements", "errorObjects"];

/** The canonical result, read from the gateway after the stream ended. */
function canonical(gw, statements) {
  const result = gw.runtime.getParseResult();
  const ctx = gw.view.evaluationContext;
  const errorObjects = gw.errors.map((e) => ({ ...e }));
  return {
    root: summarize(gw.tree.root, (ast) => evaluate(ast, ctx)),
    errors: errorObjects.map(({ code, statementId }) => ({ code, statementId })),
    errorObjects,
    unresolved: result?.meta.unresolved ?? [],
    orphans: result?.meta.orphaned ?? [],
    incomplete: result?.meta.incomplete ?? false,
    state: json(result?.stateDeclarations ?? {}),
    statements,
  };
}

function diffCanonical(expected, actual) {
  return Object.entries(COMPARE)
    .filter(([k, ok]) => (k in expected || !OPTIONAL.includes(k)) && !ok(expected[k], actual[k]))
    .map(([k]) => `${k}: expected ${str(expected[k])}, got ${str(actual[k])}`);
}

// ─── Driving the gateway and the device ───

const { transport, sim } = spawnSimulator({ nodes: 256 });
const events = [];
const toolCalls = [];
const tools = {};
const gw = createGateway({
  transport,
  library: fixtureLibrary,
  diagnostics: false,
  tools,
  onAction: (e) => events.push(json(e)),
  onDeviceError: (e) => deviceErrors.push(e),
  onWire: wireLog ? (w) => w.dir === "out" && appendFileSync(wireLog, w.line + "\n") : undefined,
});
let deviceErrors = [];
await gw.connect();

/** Let tools, the runtime and the device settle: a few rounds of macrotasks, renders and acks. */
async function settle(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await new Promise((r) => setTimeout(r, 0));
    await gw.settled({ rounds: 1 });
    sim.tick(20);
    await sim.sync();
  }
  await gw.settled();
}

async function deviceTree() {
  await sim.sync();
  return normalizeDump(await sim.dump());
}

function resetCase() {
  events.length = 0;
  toolCalls.length = 0;
  deviceErrors = [];
  for (const k of Object.keys(tools)) delete tools[k];
}

// ─── Cases ───

const results = [];
const record = (id, level, diffs, extra = {}) => {
  const r = { id, level, status: diffs.length ? "fail" : "pass", diffs, ...extra };
  results.push(r);
  if (!quiet) console.log(`${r.status === "pass" ? "PASS" : "FAIL"} ${level.padEnd(3)} ${id}${diffs.length ? "\n      " + diffs.join("\n      ") : ""}`);
};

async function nativeCheck(id, label) {
  const want = expectedDump(gw.desired.roots);
  const got = await deviceTree();
  const diffs = same(want, got) ? [] : [`device tree differs:\n        expected ${str(want)}\n        got      ${str(got)}`];
  if (deviceErrors.length) diffs.push(`device rejected ${deviceErrors.length} op(s): ${str(deviceErrors.slice(0, 3))}`);
  return { diffs, tree: got, label };
}

async function runProgram(id, files) {
  const expected = JSON.parse(files["expected.json"]);
  resetCase();
  // Level 1 reads the tree "when the stream ends, before any query has returned":
  // with no tool provider, queries keep their defaults and nothing is fetched.
  gw.options.tools = null;
  if (files["chunks.json"]) {
    const chunks = JSON.parse(files["chunks.json"]);
    gw.begin();
    for (const c of chunks) gw.push(c);
    gw.end();
    await settle();
    const streamed = diffCanonical(expected, canonical(gw)).map((d) => `streamed ${d}`);
    const streamedNative = await nativeCheck(id, "streamed");
    resetCase();
    gw.load(chunks.join(""));
    await settle();
    const batch = diffCanonical(expected, canonical(gw)).map((d) => `batch ${d}`);
    record(id, "L1", [...streamed, ...batch]);
    const batchNative = await nativeCheck(id, "batch");
    const nd = [...streamedNative.diffs.map((d) => "streamed " + d), ...batchNative.diffs.map((d) => "batch " + d)];
    if (!same(streamedNative.tree, batchNative.tree)) nd.push("streamed and batch device trees differ");
    record(id, "L1N", nd, { widgets: countWidgets(batchNative.tree) });
    return;
  }
  if (files["patch.oui"] !== undefined) {
    gw.load(files["input.oui"]);
    await settle();
    const merged = gw.edit(files["patch.oui"]);
    await settle();
    const statements = merged.split("\n").flatMap((l) => /^(\$?\w+)\s*=(?!=)/.exec(l)?.[1] ?? []);
    record(id, "L1", diffCanonical(expected, canonical(gw, statements)));
    const n = await nativeCheck(id, "edited");
    record(id, "L1N", n.diffs, { widgets: countWidgets(n.tree) });
    return;
  }
  gw.load(files["input.oui"]);
  await settle();
  record(id, "L1", diffCanonical(expected, canonical(gw)));
  const n = await nativeCheck(id, "batch");
  record(id, "L1N", n.diffs, { widgets: countWidgets(n.tree) });
}

function countWidgets(tree) {
  let n = 0;
  const walk = (nodes) => nodes.forEach((x) => (n++, walk(x.children ?? [])));
  walk(tree ?? []);
  return n;
}

function runValidation(id, files) {
  const { cases } = JSON.parse(files["validation.json"]);
  const diffs = cases.flatMap(({ rules, value, valid }, i) => {
    const error = validate(value, parseStructuredRules(rules));
    return (error === undefined) === valid ? [] : [`case ${i} ${str(rules)} ${str(value)}: got ${str(error)}`];
  });
  record(id, "L1", diffs, { note: `${cases.length} rule checks` });
}

/** The device node whose program statement is `statementId`. */
function nodeIdOf(statementId) {
  for (const m of gw.mirror.byId.values()) if (m.node?.meta?.statementId === statementId) return m.id;
  return null;
}

async function runInteractions(id, program, { interactions: steps, expected }) {
  resetCase();
  const setTool = (name, result) => {
    tools[name] = async (a) => (toolCalls.push({ tool: name, args: json(a) }), json(result));
  };
  gw.options.tools = tools;
  let i = 0;
  for (; i < steps.length && "tool" in steps[i]; i++) setTool(steps[i].tool, steps[i].result);
  gw.load(program);
  await settle();
  const diffs = [];
  const inputs = [];
  for (; i < steps.length; i++) {
    const s = steps[i];
    if ("tool" in s) {
      setTool(s.tool, s.result);
      continue;
    }
    const [target, text] = "type" in s ? s.type : [s.click, ""];
    const nid = nodeIdOf(target);
    if (nid == null) {
      diffs.push(`step ${i}: nothing rendered for ${target}`);
      break;
    }
    if ("type" in s) {
      await sim.type(`#${nid}`, text); // pointer focus, then native keypad keys
      inputs.push(`type ${target}`);
    } else {
      await sim.click(`#${nid}`); // native pointer press + release
      inputs.push(`click ${target}`);
    }
    await settle();
  }
  const want = expected.events ?? [];
  const eventsOk = want.length === events.length && want.every((w, k) => Object.entries(w).every(([key, v]) => same(v, events[k][key])));
  if (!eventsOk) diffs.push(`events: expected ${str(want)}, got ${str(events)}`);
  for (const [key, v] of Object.entries(expected.state ?? {})) {
    const got = gw.view.store.get(key);
    if (!same(v, got)) diffs.push(`state ${key}: expected ${str(v)}, got ${str(got)}`);
  }
  const calls = toolCalls.filter((c, k) => k === 0 || !same(c, toolCalls[k - 1]));
  if (expected.toolCalls && !same(expected.toolCalls, calls)) diffs.push(`toolCalls: expected ${str(expected.toolCalls)}, got ${str(calls)}`);
  if (deviceErrors.length) diffs.push(`device rejected ops: ${str(deviceErrors.slice(0, 3))}`);
  record(id, "L2", diffs, { inputs });
}

const started = Date.now();
for (const area of dirs()) {
  for (const name of dirs(area)) {
    const id = `${area}/${name}`;
    if (filter && !id.includes(filter)) continue;
    const dir = path.join(FIXTURES_DIR, id);
    const files = Object.fromEntries(readdirSync(dir).map((f) => [f, readFileSync(path.join(dir, f), "utf8")]));
    try {
      if (files["validation.json"]) runValidation(id, files);
      else await runProgram(id, files);
      if (files["interactions.json"]) await runInteractions(id, files["input.oui"], JSON.parse(files["interactions.json"]));
    } catch (e) {
      record(id, "ERR", [String(e?.stack ?? e)]);
    }
  }
}
const deviceStats = await sim.stats();
await sim.close();

// ─── Report ───

const levels = ["L1", "L1N", "L2"];
const tally = Object.fromEntries(
  levels.map((l) => {
    const rs = results.filter((r) => r.level === l);
    return [l, { pass: rs.filter((r) => r.status === "pass").length, total: rs.length }];
  }),
);
const crashed = results.filter((r) => r.level === "ERR");
const pkg = JSON.parse(readFileSync(new URL("../node_modules/@openuidev/lang-core/package.json", import.meta.url), "utf8"));
const report = {
  generated: new Date().toISOString(),
  fixtures: path.relative(process.cwd(), FIXTURES_DIR),
  upstreamCommit: "1d57534909714a1006ad5614444a6bfb3532dc1d",
  langCore: pkg.version,
  platform: `${process.platform}-${process.arch}, node ${process.version}`,
  seconds: (Date.now() - started) / 1000,
  tally,
  crashed: crashed.length,
  upstreamWarnings,
  device: deviceStats,
  results,
};
mkdirSync(path.dirname(jsonOut), { recursive: true });
writeFileSync(jsonOut, JSON.stringify(report, null, 2) + "\n");
if (mdOut && !filter) writeFileSync(mdOut, coverageMarkdown(report));

console.log(
  `\nL1 program ${tally.L1.pass}/${tally.L1.total}  L1N native mount ${tally.L1N.pass}/${tally.L1N.total}  ` +
    `L2 native interaction ${tally.L2.pass}/${tally.L2.total}  crashed ${crashed.length}  (${report.seconds}s)`,
);
const failed = results.filter((r) => r.status !== "pass").length;
process.exit(failed ? 1 : 0);

function coverageMarkdown(r) {
  const link = (id) => `[${id}](conformance/upstream/fixtures-1.0/${id})`;
  const byId = new Map();
  for (const x of r.results) {
    if (!byId.has(x.id)) byId.set(x.id, {});
    byId.get(x.id)[x.level] = x;
  }
  const cell = (x) => (!x ? "—" : x.status === "pass" ? "pass" : "**fail**");
  const rows = [...byId.entries()].map(
    ([id, l]) => `| ${link(id)} | ${cell(l.L1)} | ${cell(l.L1N)} | ${cell(l.L2)} | ${l.L2?.inputs?.join(", ") ?? ""} |`,
  );
  const t = r.tally;
  return `# OpenUI 1.0 conformance: OpenUI for LVGL

Generated by \`make conformance\` (\`node conformance/run.mjs\`) on ${r.generated.slice(0, 10)}, ${r.platform}, in ${r.seconds.toFixed(1)} s.
Raw results with every diff: [reports/conformance.json](reports/conformance.json).

Fixture set: the official \`spec/fixtures/1.0\` at thesysdev/openui commit \`${r.upstreamCommit.slice(0, 12)}\`
(vendored unchanged in [conformance/upstream](conformance/upstream)), with \`@openuidev/lang-core\` ${r.langCore}.

| Level | What it checks | Who implements it | Result |
| --- | --- | --- | --- |
| L1 program | Canonical result after the stream ends: tree, errors, unresolved, orphans, incomplete, state, merged statements, validation rules. Streaming cases pushed chunk by chunk and loaded whole. | Parser and evaluator: \`@openuidev/lang-core\` (inherited). Streaming, edit merge driving and runtime lifecycle: this gateway. | **${t.L1.pass}/${t.L1.total}** |
| L1N native mount | The widget tree LVGL actually holds (dumped from the device) equals the native mapping of the evaluated tree; streamed and batch mounts are identical; no operation rejected. | This project: protocol, reconciler, LVGL widgets. | **${t.L1N.pass}/${t.L1N.total}** |
| L2 native interaction | Every \`interactions.json\` case replayed as native LVGL input (pointer press/release on buttons, keypad typing into text areas); host events, state and tool calls compared. | This project: device events, gateway event handling. Actions and state semantics: lang-core runtime. | **${t.L2.pass}/${t.L2.total}** |

Denominators: ${t.L1.total} cases have a level 1 check (one, \`state/005-validation-rules\`, is rule validation with no program, so it has no native mount: ${t.L1N.total} native mounts). ${t.L2.total} cases have \`interactions.json\`. Crashed cases: ${r.crashed}.

The simulator is the device here: the same C renderer and LVGL ${"9.2.2"} build that would run on a board, driven through its line protocol. No physical board was used for these results.

| Case | L1 | L1N | L2 | Native input replayed |
| --- | --- | --- | --- | --- |
${rows.join("\n")}

${readFileSync(new URL("./features.md", import.meta.url), "utf8")}`;
}
