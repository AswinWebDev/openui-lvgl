// The optional live-model adapter against a local mock of an OpenAI-compatible
// streaming endpoint (no network, no key). Verifies SSE parsing, the request it
// sends, error handling, and that its deltas drive the device like a replay.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { lvglPrompt } from "../host/library.mjs";
import { modelConfigFromEnv, streamCompletion } from "../host/model.mjs";
import { device, findNode } from "./helpers.mjs";

const PROGRAM = '$level = 30\nroot = Stack([title, level])\ntitle = Text("Fan", "title")\nlevel = Slider("fan", 0, 100, 10, $level, "Speed", "%")\n';
let server, url, lastRequest;

before(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      lastRequest = { headers: req.headers, body: JSON.parse(body) };
      if (lastRequest.body.model === "broken") {
        res.writeHead(500).end("nope");
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      // Split deltas mid-token and across SSE events and TCP writes, with a keep-alive comment.
      const deltas = PROGRAM.match(/[\s\S]{1,7}/g);
      let i = 0;
      const tick = () => {
        if (i < deltas.length) {
          const ev = `data: ${JSON.stringify({ choices: [{ delta: { content: deltas[i++] } }] })}\n\n`;
          res.write(ev.slice(0, 5));
          res.write(ev.slice(5) + (i === 3 ? ": keep-alive\n\n" : ""));
          setTimeout(tick, 1);
        } else res.end("data: [DONE]\n\n");
      };
      tick();
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${server.address().port}/v1`;
});
after(() => server.close());

test("configuration comes from the environment, or the adapter is off", () => {
  assert.equal(modelConfigFromEnv({}), null);
  assert.deepEqual(modelConfigFromEnv({ OPENUI_LVGL_MODEL_URL: "http://x/v1", OPENUI_LVGL_MODEL: "m" }), { baseURL: "http://x/v1", model: "m", apiKey: "" });
});

test("streams deltas into the gateway and onto the device", async () => {
  const d = await device();
  try {
    d.gw.begin();
    let text = "";
    for await (const delta of streamCompletion({ baseURL: url, model: "mock", apiKey: "k", system: lvglPrompt(), user: "a fan panel" })) {
      text += delta;
      d.gw.push(delta);
    }
    d.gw.end();
    await d.settle();
    assert.equal(text, PROGRAM);
    assert.equal(lastRequest.headers.authorization, "Bearer k");
    assert.equal(lastRequest.body.stream, true);
    assert.match(lastRequest.body.messages[0].content, /Slider\(name: string, min: number/);
    const s = findNode(await d.sim.dump(), "fan");
    assert.deepEqual([s.value, s.step, s.label], [30, 10, "Speed"]);
  } finally {
    await d.close();
  }
});

test("an HTTP error surfaces as an exception", async () => {
  await assert.rejects(async () => {
    for await (const _ of streamCompletion({ baseURL: url, model: "broken", system: "s", user: "u" })) void _;
  }, /HTTP 500/);
});
