# OpenUI for LVGL

**Stream OpenUI Lang to native LVGL widgets on an embedded touchscreen, and operate the panel before the answer finishes.**

Builder: Aswin Vinod. An entry for the Renderer track of [Burn The Chat](https://www.burnthechat.com/).

![A studio light panel mid-stream: the brightness slider is already usable and moved to 48% while the rest of the program is still arriving](docs/images/studio-midstream.png)

A gateway runs the official OpenUI runtime ([`@openuidev/lang-core`](https://www.npmjs.com/package/@openuidev/lang-core) 1.3.0) and keeps a microcontroller's LVGL 9 widget tree in step with it over a small, bounded line protocol. The device creates real LVGL widgets (`lv_slider`, `lv_dropdown`, `lv_textarea`, `lv_switch`, ...), keeps each one's identity, focus and the user's edits while later statements stream in, and drives its hardware from local callbacks that keep working when the gateway drops away.

```
 model or replay                gateway (Node, host/)                          device (C, src/ + LVGL 9.2)
 ─────────────── OpenUI Lang ─▶ lang-core: parse, evaluate, state,  ── NEW/SET/VAL/MOVE/DEL ─▶ reconciler: native widgets,
   chunks                       queries, mutations, actions, edits     (bounded lines, acked)   identity, focus, local edits,
                                tree builder + mirror diff          ◀─ EV change / click ─────  limits, keypad/encoder/touch
                                                                                                 on_event ─▶ your hardware
```

## Results at a glance

Every number below is measured and reproducible with the command next to it. All device results come from the desktop simulator, which runs the same C renderer and LVGL build that firmware would; **nothing has been run on a physical board yet** (see [docs/HARDWARE.md](docs/HARDWARE.md)).

| What | Result | Reproduce |
| --- | --- | --- |
| OpenUI 1.0 conformance, program level (official fixtures, pinned) | **59/59** | `make conformance` → [COVERAGE.md](COVERAGE.md) |
| Native mount: the LVGL tree equals the evaluated program, streamed = batch | **58/58** | same |
| Native interaction: fixture clicks and typing replayed as LVGL pointer and keypad input | **12/12** | same |
| Device tests (protocol, limits, identity, focus, edit conflicts, memory) | **104/104** checks, also under ASan + UBSan | `make test`, `make asan` |
| Gateway and integration tests (incl. a 300-seed diff property test) | **25/25** | `make test` |
| Protocol fuzzing, ASan + UBSan | 20 000 iterations, 0 reports, heap back to baseline after each reset | `make asan` |
| First usable control in the studio panel | after **280 of 814** source characters with 1-character chunks (281 irregular, 350 whole statements) | `make bench` → [reports/BENCHMARKS.md](reports/BENCHMARKS.md) |
| Gateway + device cost per streamed chunk | **≈0.1 ms** (Apple M4) | same |
| Native key press → change event at the gateway | median **12.7 ms**, p95 19.3 ms (the device polls input every 16 ms) | same |
| Final tree identical for every chunking | yes, both example programs | same |
| Renderer code size, Cortex-M4F `-Os` | **20.3 KiB** (20 799 bytes) code, 0 bytes static RAM | `make size` |
| RAM `oui_create()` reserves (defaults: 128 widgets) | 18.7 KiB (19 194 bytes) of the LVGL heap, 116 B per widget slot | `make size` |
| Peak LVGL heap, studio panel at 480×320 (incl. LVGL, theme, host UI) | 54.2 KiB (`LV_MEM_SIZE` 128 KiB) | `make bench` |

## Quick start

Needs macOS or Linux (Windows: WSL2), a C compiler, GNU Make, curl, tar and Node.js 22 or newer. Verified on macOS 27 (Apple M4, Apple clang 21, Node 22.22) from a clean copy; Linux is what `.github/workflows/ci.yml` runs on Ubuntu once the repository is pushed, and has not been run yet.

    make deps    # pinned LVGL 9.2.2 (SHA-256 checked) and the locked npm packages; about 70 MB
    make         # builds the device simulator and the C tests (a few seconds)
    make sim     # interactive simulator: open http://localhost:8080
    make check   # all tests, the conformance suite and the sanitizer build

`make help` lists every target. Everything runs offline after `make deps`; no model or API key is needed.

### Try the demo

In the simulator page, choose **Studio light**, pick a chunking (one character is the most demanding) and press **Stream**. The replay is deliberately throttled and labelled as a replay.

1. As soon as the brightness slider appears, click the device screen and press **→** (or turn the mouse wheel, which is the encoder). The lamp on the left changes at once: that is the firmware callback, on the device.
2. Keep pressing while the rest arrives: new cards are inserted above and below, and the slider keeps its value and focus.
3. **Cut feed** stops the stream: what arrived stays usable. **Unplug gateway** drops the link: the panel keeps driving the lamp; **Replug** sends what was missed and keeps your offline edits.
4. **Apply edit** merges an edit-mode patch (a fill-light card): existing widgets keep their values and focus.
5. Switch to **Recording timer**: the same renderer and library run a program with a polling Query, Mutations and a validated Form.

`Tab` moves focus, `Enter` presses, typing goes into text fields, and the on-page encoder buttons turn and push.

## Use it

### Gateway (JavaScript)

```js
import { createGateway, lvglLibrary, lineTransport } from "openui-lvgl";
import { SerialPort } from "serialport"; // your choice of transport; not a dependency

const gw = createGateway({
  transport: lineTransport(new SerialPort({ path: "/dev/ttyACM0", baudRate: 921600 })),
  library: lvglLibrary,                       // or your own library (below)
  tools: { recorder_start: async () => ({ ok: true }) }, // Query/Mutation tools
  onAction: (event) => console.log(event),    // continue_conversation, open_url, custom actions
  onError: (errors) => console.warn(errors),  // OpenUI error objects (spec 8.3)
});
await gw.connect();                           // reads the device's limits and widget kinds
gw.begin();
for await (const chunk of modelStream) gw.push(chunk);
gw.end();                                     // or gw.cancel() if the feed is cut
gw.edit(patch);                               // edit mode: merge a finished patch
```

`spawnSimulator()` gives the same `transport` for the desktop simulator, `replay()` streams a saved program at a chosen chunking and speed, and `lvglPrompt()` is the system prompt for a model (`node bin/openui-lvgl.mjs prompt`). [host/model.mjs](host/model.mjs) streams from any OpenAI-compatible endpoint when `OPENUI_LVGL_MODEL_URL`, `OPENUI_LVGL_MODEL` and `OPENUI_LVGL_API_KEY` are set; the simulator then shows an "Ask model" box. That adapter is tested against a local mock server only; no live model run is claimed.

### Your own components

Any OpenUI library works: give each component a native descriptor. Descriptors read the conventional prop names, or map yours:

```js
import { defineComponent, createLibrary } from "@openuidev/lang-core";
import { reactive } from "@openuidev/lang-core/runtime";
import { z } from "zod";
import { lvgl } from "openui-lvgl/native";

const Setpoint = defineComponent({
  name: "Setpoint",
  description: "Target temperature",
  props: z.object({ id: z.string(), lo: z.number(), hi: z.number(), target: reactive(z.number().optional()) }),
  component: lvgl.knob((p) => ({ name: p.id, min: p.lo, max: p.hi, step: 0.5, value: p.target, unit: " °C" })),
});
```

`test/programs.test.mjs` runs a complete library written this way. The conformance run maps the official fixture library the same way ([conformance/fixture-library.mjs](conformance/fixture-library.mjs)).

### Device (C)

Add `src/openui_lvgl.c`, `src/oui_widgets.c` and `include/` to an LVGL 9.2 project:

```c
#include "openui_lvgl.h"

static void on_event(oui_ui_t *ui, const oui_event_t *ev, void *user) {
    if (ev->kind == OUI_EVENT_CHANGE && strcmp(ev->key, "brightness") == 0)
        pwm_set_duty(ev->value);              /* runs on the device, gateway or not */
}
static void send_line(const char *line, size_t len, void *user) {
    uart_write(line, len); uart_write("\n", 1);
}

oui_config_t cfg;
oui_config_init(&cfg);                        /* limits: 128 widgets, depth 12, 256-byte strings */
cfg.parent = panel;                           /* an empty container on your screen */
cfg.group = keypad_group;                     /* keypad or encoder navigation */
cfg.send = send_line;
cfg.on_event = on_event;
oui_ui_t *ui = oui_create(&cfg);

for (;;) {                                    /* your main loop */
    size_t n = uart_read(buf, sizeof buf);
    oui_feed(ui, buf, n);                     /* partial lines are kept until complete */
    lv_timer_handler();
    oui_poll(ui);                             /* sends coalesced input changes */
}
```

[examples/device_host.c](examples/device_host.c) is the example firmware glue (the lamp and tally preview in the simulator). The wire format is specified in [PROTOCOL.md](PROTOCOL.md).

## How streaming works

- **Identity.** Each widget is keyed by its OpenUI component id (the statement name, or `name.n` inside a statement), so it survives chunk boundaries, siblings arriving before it, re-ordering, and edit merges. The gateway diffs a mirror of the device tree and sends only `NEW`/`MOVE`/`SET`/`VAL`/`DEL`; a moved widget is the same LVGL object, with its focus and value.
- **Text streams, inputs wait.** Display widgets render partial text as it arrives. A slider, button, select or other input appears once its statement is complete (spec 4: a statement is complete when the next line begins), so nobody can grab a slider whose maximum is still "10" on its way to "100".
- **Local input first.** Inputs work while streaming. The device updates the widget and calls the firmware hook in the same LVGL cycle, coalesces changes to one event per input per poll, and sends pending changes before any click. Buttons stay disabled until the stream ends, because actions, queries and mutations wait for it (spec 4, rule 6).
- **No lost edits.** Each event carries a sequence number; a program value computed before the gateway saw the user's latest edit is ignored by the device. The gateway records what the device reports, so nothing is echoed back.
- **Bounded on both sides.** The gateway respects the limits the device announces (widgets, depth, string and line length, options) and degrades with an on-screen diagnostic. The device validates every operation anyway. A slow link never queues stale states: the diff always goes from what the device has to the newest tree, within an acknowledged byte window.
- **Outages.** If the link drops, the panel keeps working locally. On reconnect, `SYNC` brings the device's values to the gateway first, then the missed structure is sent.

## Repository

| Path | What |
| --- | --- |
| `include/`, `src/` | The device renderer: protocol, reconciler, 16 native widget kinds (C11, LVGL 9.2) |
| `config/lv_conf.h` | The LVGL configuration used everywhere |
| `host/` | The gateway: runtime driving, tree builder, mirror diff, protocol, default library, transports, replay, model adapter |
| `sim/` | Desktop simulator: native LVGL process (`oui_sim.c`) and the browser front end (`server.mjs`, `web/`) |
| `examples/` | Studio light (with an edit patch), recording timer (with its tools), example firmware glue |
| `conformance/` | Runner for the pinned official fixtures (`upstream/`), the fixture library mapping, the feature matrix |
| `test/` | C device tests and fuzzer, JS unit, property and native integration tests |
| `bench/`, `reports/` | Streaming measurements and generated reports |
| `tools/` | Cortex-M size report, screenshot renderer |
| `proof/` | The original flat-stack proof this started from (`make proof`) |
| `docs/` | Hardware status and porting, submission copy, video script |

## Limits and what is not supported

Images, charts, tabs and data tables are not in the default library yet; a component without a native mapping shows a "Cannot show X" diagnostic and the rest renders. The full matrix of supported and unsupported behaviour, with how each is verified and which parts are inherited from lang-core, is in [COVERAGE.md](COVERAGE.md).

## Credits

Built by Aswin Vinod. Uses [LVGL](https://github.com/lvgl/lvgl) 9.2.2 (MIT) and [OpenUI](https://github.com/thesysdev/openui)'s `@openuidev/lang-core` 1.3.0 (MIT); the conformance fixtures in `conformance/upstream/` are OpenUI's, unchanged, under its MIT licence.
