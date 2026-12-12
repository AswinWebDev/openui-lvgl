# OpenUI for LVGL

**Stream OpenUI Lang to native LVGL widgets on an embedded touchscreen, and operate the panel before the answer finishes.**

Builder: Aswin Vinod. An entry for the Renderer track of [Burn The Chat](https://www.burnthechat.com/).

**[▶ Try it in your browser](https://aswinwebdev.github.io/openui-lvgl/)**: the real device (LVGL and the C renderer, compiled to WebAssembly) and the OpenUI gateway, running in the page. Press Stream, drag a slider before the answer finishes, and the page checks on the device that your value and focus survived the rest of the stream; a timeline shows how much of the answer had arrived when each widget appeared. Unplug the gateway, paste your own program. No install, no API key; it works on a phone.

![A studio light panel mid-stream: the brightness slider is already usable and moved to 48% while the rest of the program is still arriving](docs/images/studio-midstream.png)

A gateway runs the official OpenUI runtime ([`@openuidev/lang-core`](https://www.npmjs.com/package/@openuidev/lang-core) 1.3.0) and keeps a microcontroller's LVGL 9 widget tree in step with it over a small, bounded line protocol. The device creates real LVGL widgets (`lv_slider`, `lv_dropdown`, `lv_textarea`, `lv_switch`, `lv_chart`, `lv_table`, ...), keeps each one's identity, focus and the user's edits while later statements stream in, and drives its hardware from local callbacks that keep working when the gateway drops away.

It speaks the **standard OpenUI component library**: all 82 components of `openuiLibrary`, with upstream's exact signatures, drawn with native charts, tables, tabs, forms and cards. A program written for any standard OpenUI app, or by a model given the official prompt, runs on the device unchanged. A second, hardware-oriented library (sliders, knobs, indicators) drives control panels.

```
 model or replay                gateway (Node, host/)                          device (C, src/ + LVGL 9.2)
 ─────────────── OpenUI Lang ─▶ lang-core: parse, evaluate, state,  ── NEW/SET/VAL/MOVE/DEL ─▶ reconciler: native widgets,
   chunks                       queries, mutations, actions, edits     (bounded lines, acked)   identity, focus, local edits,
                                tree builder + mirror diff          ◀─ EV change / click ─────  limits, keypad/encoder/touch
                                                                                                 on_event ─▶ your hardware
```

## Results at a glance

Every number below is measured and reproducible with the command next to it. Device results come from the desktop simulator, which runs the same C renderer and LVGL build that firmware would, and from ESP32-S3 firmware built with ESP-IDF and run in Espressif's QEMU emulator; **nothing has been run on a physical board yet** (see [docs/HARDWARE.md](docs/HARDWARE.md)).

| What | Result | Reproduce |
| --- | --- | --- |
| OpenUI 1.0 conformance, program level (official fixtures, pinned) | **59/59** | `make conformance` → [COVERAGE.md](COVERAGE.md) |
| Native mount: the LVGL tree equals the evaluated program, streamed = batch | **58/58** | same |
| Native interaction: fixture clicks and typing replayed as LVGL pointer and keypad input | **12/12** | same |
| Standard OpenUI library (`openuiLibrary` of `@openuidev/react-ui` 0.20.3) | **82/82** components mapped: 73 native widgets, 9 data items drawn by their parent | `make test` → [COVERAGE.md](COVERAGE.md#component-coverage-on-the-device) |
| The package's official example programs on the device | **6/6** stream one character at a time with 0 OpenUI errors, 0 rejected ops, 0 placeholders, same tree as a whole load | `make test` (`test/standard.test.mjs`) |
| Device tests (protocol, limits, identity, focus, edit conflicts, charts, tables, tabs, LED matrix and direction pad, memory) | **185/185** checks, also under ASan + UBSan | `make test`, `make asan` |
| Gateway and integration tests (incl. a 300-seed diff property test, the demo's firmware profiles, timeline and mid-stream check, and both games played with native touch, keys and encoder) | **49/49** | `make test` |
| The browser demo's device is the same device | the WebAssembly build makes the **same widget tree as the native simulator for all 11 example programs** | `make web`, `make test` (`test/wasm.test.mjs`) |
| The renderer as a firmware library | a plain CMake firmware project builds LVGL + `openui_lvgl` with `add_subdirectory()` and completes the handshake | `make cmake-check` |
| Protocol fuzzing, ASan + UBSan | 20 000 iterations, 0 reports, heap back to baseline after each reset | `make asan` |
| First usable control in the studio panel | after **280 of 814** source characters with 1-character chunks (281 irregular, 350 whole statements) | `make bench` → [reports/BENCHMARKS.md](reports/BENCHMARKS.md) |
| Gateway + device cost per streamed chunk | **≤ 0.2 ms** with 1-character and irregular chunks; ≤ 0.5 ms per whole statement (Apple M4; this run's figures in [reports/BENCHMARKS.md](reports/BENCHMARKS.md)) | same |
| Largest official example (KPI and product cards, 1 907 chars, 61 widgets) | 0 rejected ops at every chunking, 65.9 KiB peak LVGL heap (64-bit simulator; the 32-bit WebAssembly build, closer to a microcontroller, shows 44.6 KiB in the browser demo) | same |
| Native key press → change event at the gateway | median **12.6 ms**, p95 19.2 ms (the device polls input every 16 ms) | same |
| Final tree identical for every chunking | yes, all three benchmarked programs | same |
| Renderer code size, Cortex-M4F `-Os` | **27.9 KiB** (28 617 bytes) code, 0 bytes static RAM | `make size` |
| ESP32-S3 firmware (ESP-IDF 5.5.6, `-Os`), run in Espressif's QEMU | boots, answers `HELLO` over its UART, builds the streamed studio panel (10 widgets, 0 rejected ops) and sends key presses made mid-stream back to the gateway. The renderer is **21.2 KiB** of it (20 289 B code, 1 470 B read-only data, 0 B RAM); the whole image is 531 KiB; peak LVGL heap 37.6 KiB. Emulated: no timing is claimed | `make esp32`, `make esp32-qemu` → [reports/esp32s3-qemu.json](reports/esp32s3-qemu.json) |
| RAM `oui_create()` reserves (defaults: 128 widgets) | 18.7 KiB (19 198 bytes) of the LVGL heap, 116 B per widget slot | `make size` |
| Peak LVGL heap, studio panel at 480×320 (incl. LVGL, theme, host UI) | 54.5 KiB (`LV_MEM_SIZE` 128 KiB) | `make bench` |

### The standard OpenUI library on a microcontroller

| | | |
| --- | --- | --- |
| ![A greenhouse panel: tabs, a two-series line chart, a fan slider and vent switches](docs/images/greenhouse-climate.png) | ![The same panel's watering tab: a native table and a button](docs/images/greenhouse-watering.png) | ![The official KPI and product cards example](docs/images/standard-kpi-cards.png) |
| A panel written with the standard library ([examples/greenhouse](examples/greenhouse/program.oui)) | Its second tab: switching is local to the device | The official KPI cards example |
| ![The official bar chart example: lv_chart with a legend](docs/images/standard-bar-chart.png) | ![The official form example: validated inputs and a dropdown](docs/images/standard-form.png) | ![The recording timer mid-take](docs/images/recorder-recording.png) |
| The official bar chart example | The official form example | The panel library: a Query, Mutations and a Form |

Every image is a real LVGL frame from the simulator (`node tools/snapshots.mjs`).

### Two games, written as OpenUI programs

| | |
| --- | --- |
| ![Tic-tac-toe on the device: X holds two open lines and the computer can block only one](docs/images/game-tic-tac-toe.png) | ![Stackfall on the device: an LED-matrix well with a piece falling, a direction pad and the next piece](docs/images/game-stackfall.png) |
| [Tic-tac-toe](examples/tic-tac-toe/program.oui): the rules and the computer opponent are OpenUI Lang (`@Each`, `@Filter`, `@Sort`, `@Set`), evaluated by the official runtime. Every move is a native click; the opponent blocks, takes its wins, and can be beaten with a fork | [Stackfall](examples/stackfall/program.oui), an original falling-block game (an 8×16 well, pieces of two to four cells). The program polls the game engine with a `Query`, which is the game's clock, and sends each pad press with a `Mutation`; the device draws the well on a native LED matrix and reads arrow keys, touch and an encoder |

Both stream in like any panel and are played on the device. Their rules run on the gateway, where OpenUI Lang is evaluated, so a game needs the link: unplugged, the board stops updating and presses no longer reach the rules, while the panels' light controls keep working because firmware drives them. The two device widgets Stackfall uses are general: `Matrix` is an LED dot matrix drawn without an object per cell (a tray or seat map, a status grid), and `Pad` is a direction pad (a camera head or an axis to jog).

## Quick start

Needs macOS or Linux (Windows: WSL2), a C compiler, GNU Make, curl, tar and Node.js 22 or newer. Verified on macOS 27 (Apple M4, Apple clang 21) from a clean clone of the public repository; on Linux, `.github/workflows/ci.yml` runs `make check`, `make cmake-check` and `make bench` on Ubuntu for every push.

    make deps    # pinned LVGL 9.2.2 (SHA-256 checked) and the locked npm packages; about 70 MB
    make         # builds the device simulator and the C tests (a few seconds)
    make sim     # interactive simulator: open http://localhost:8080
    make check   # all tests, the conformance suite and the sanitizer build

`make help` lists every target. Everything runs offline after `make deps`; no model or API key is needed.

The browser demo builds with [Emscripten](https://emscripten.org) (`brew install emscripten`, or the emsdk):

    make web        # build-web/site: a static folder (1.6 MiB, 510 KiB of WebAssembly)
    make web-serve  # serve it at http://localhost:8090, as a static host would

`.github/workflows/pages.yml` builds and publishes it with GitHub Pages on every push to `main` (enable Pages with "GitHub Actions" as the source).

The ESP32-S3 firmware ([examples/esp32s3-qemu](examples/esp32s3-qemu)) builds with [ESP-IDF](https://docs.espressif.com/projects/esp-idf/) 5.3 or newer and runs in Espressif's QEMU (`idf_tools.py install qemu-xtensa`), with the gateway on the emulated UART and the panel in a window:

    . $IDF_PATH/export.sh
    make esp32       # firmware, size reports and the QEMU flash image
    make esp32-qemu  # boot it in QEMU and stream the studio light to it

### Try the demo

In the simulator page, choose **Studio light**, pick a chunking (one character is the most demanding) and press **Stream**. The replay is deliberately throttled and labelled as a replay. The "Try this" strip above the screen walks through the core claim and ticks itself off: change a control while the answer arrives, and when the stream ends the page reads the device's widget tree and focus to confirm your value and focus were kept. The timeline under the screen places every widget at the share of the answer that had arrived when it appeared. Each panel program runs on its own example firmware (a key light, a greenhouse fan with vents and a pump, a recorder light); the standard examples run on a bare device that gives them the whole screen.

1. As soon as the brightness slider appears, click the device screen and press **→** (or turn the mouse wheel, which is the encoder). The lamp on the left changes at once: that is the firmware callback, on the device.
2. Keep pressing while the rest arrives: new cards are inserted above and below, and the slider keeps its value and focus.
3. **Cut feed** stops the stream: what arrived stays usable. **Unplug gateway** drops the link: the panel keeps driving the lamp; **Replug** sends what was missed and keeps your offline edits.
4. **Apply edit** merges an edit-mode patch (a fill-light card): existing widgets keep their values and focus.
5. Switch to **Recording timer**: the same renderer and library run a program with a polling Query, Mutations and a validated Form.
6. Under **Games**, pick **Tic-tac-toe** (tap a cell; the computer answers) or **Stackfall** (click the screen, then **←** **→** move the piece, **↑** turns it and **↓** drops it; or tap the pad; or push the encoder once and turn it).
7. Pick **Greenhouse (standard library)** or one of the **Standard OpenUI examples**: charts, tables, tabs and forms from the standard component library, streamed onto native widgets. Switch tabs on the device: it happens locally, without the gateway.
8. Pick **Your own program…**, paste any OpenUI program and press **Stream**. The library is chosen from the component names it uses.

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

`library: standardLibrary` (also exported) renders the standard OpenUI component library instead, and `detectLibrary(text)` picks one from a program's component names. `spawnSimulator()` gives the same `transport` for the desktop simulator, `replay()` streams a saved program at a chosen chunking and speed, and `standardPrompt()` / `lvglPrompt()` are system prompts for a model (`node bin/openui-lvgl.mjs prompt --library standard`): the upstream signatures, notes, examples and rules, plus what a small screen needs. [host/model.mjs](host/model.mjs) streams from any OpenAI-compatible endpoint (OpenAI, DeepSeek, Nebius, OpenRouter, a local Ollama, ...) when `OPENUI_LVGL_MODEL_URL`, `OPENUI_LVGL_MODEL` and `OPENUI_LVGL_API_KEY` are set; the simulator then shows an "Ask model" box. That adapter is tested against a local mock server only; no live model run is claimed.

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

`test/programs.test.mjs` runs a complete library written this way. The conformance run maps the official fixture library the same way ([conformance/fixture-library.mjs](conformance/fixture-library.mjs)), and [host/standard/index.mjs](host/standard/index.mjs) maps all 82 standard components, including composed ones (a checkbox group becomes native checkboxes that write one record).

### Device (C)

The renderer is two C11 files and one header, with no libc calls beyond `string.h`. Add it to an LVGL 9.2 project in whichever way the project builds:

- **CMake**: `add_subdirectory(openui-lvgl)` and link `openui_lvgl`; your project provides the `lvgl` target ([tools/cmake-consumer](tools/cmake-consumer/CMakeLists.txt) is a complete example, built by `make cmake-check`).
- **ESP-IDF**: put the repository in `components/` (it registers itself and requires the `lvgl` component; [idf_component.yml](idf_component.yml) for the component manager).
- **PlatformIO**: `lib_deps = https://github.com/AswinWebDev/openui-lvgl` ([library.json](library.json)).
- **Anything else**: compile `src/openui_lvgl.c` and `src/oui_widgets.c` with `include/` and `src/` on the include path.

The CMake path is built by `make cmake-check`, and the ESP-IDF component by `make esp32` ([examples/esp32s3-qemu](examples/esp32s3-qemu) uses this repository as a component through the component manager); the PlatformIO manifest has not been built here.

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

[examples/device_host.c](examples/device_host.c) is the example firmware glue (the lamp, fan and recorder previews in the simulator), and [examples/esp32s3-qemu/main/main.c](examples/esp32s3-qemu/main/main.c) a complete ESP32-S3 firmware around it: display flush, UART feed, keypad. The wire format is specified in [PROTOCOL.md](PROTOCOL.md).

## How streaming works

- **Identity.** Each widget is keyed by its OpenUI component id (the statement name, or `name.n` inside a statement), so it survives chunk boundaries, siblings arriving before it, re-ordering, and edit merges. The gateway diffs a mirror of the device tree and sends only `NEW`/`MOVE`/`SET`/`VAL`/`DEL`; a moved widget is the same LVGL object, with its focus and value.
- **Text streams, inputs wait.** Display widgets render partial text as it arrives. A slider, button, select or other input appears once its statement is complete (spec 4: a statement is complete when the next line begins), so nobody can grab a slider whose maximum is still "10" on its way to "100".
- **Local input first.** Inputs work while streaming. The device updates the widget and calls the firmware hook in the same LVGL cycle, coalesces changes to one event per input per poll, and sends pending changes before any click. Buttons stay disabled until the stream ends, because actions, queries and mutations wait for it (spec 4, rule 6).
- **No lost edits.** Each event carries a sequence number; a program value computed before the gateway saw the user's latest edit is ignored by the device. The gateway records what the device reports, so nothing is echoed back.
- **Bounded on both sides.** The gateway respects the limits the device announces (widgets, depth, string and line length, options) and degrades with an on-screen diagnostic. The device validates every operation anyway. A slow link never queues stale states: the diff always goes from what the device has to the newest tree, within an acknowledged byte window.
- **Outages.** If the link drops, the panel keeps working locally. On reconnect, `SYNC` brings the device's values to the gateway first, then the missed structure is sent.
- **Text fits the fonts.** Models write curly quotes, dashes, accented letters and emoji; LVGL's built-in fonts draw ASCII and draw a box for the rest. The device announces its fonts (`READY ... charset=ascii`) and the gateway maps text onto them: `–` becomes `-`, `é` becomes `e`, `✓` and `⚠` become LVGL's own symbols, and anything without a stand-in shows as `?` rather than silently disappearing.

## Repository

| Path | What |
| --- | --- |
| `include/`, `src/` | The device renderer: protocol, reconciler, 22 native widget kinds including chart, pie, table, tabs, an LED matrix and a direction pad (C11, LVGL 9.2, no libc needed) |
| `config/lv_conf.h` | The LVGL configuration used everywhere |
| `host/` | The gateway: runtime driving, tree builder, mirror diff, protocol, the panel library, font fitting, transports, replay, model adapter |
| `host/standard/` | The standard OpenUI library: ported signatures (generated by `tools/port-standard-library.py`) and the native mapping of all 82 components |
| `sim/` | Simulator: native LVGL process (`oui_sim.c`, also built to WebAssembly), the session shared by the local server and the browser demo (`session.mjs`), the page (`web/`) |
| `examples/` | Studio light (with an edit patch), recording timer (with its tools), greenhouse (standard library), two games (tic-tac-toe; Stackfall with its engine), the six official standard-library examples (`standard/`), example firmware glue, the ESP32-S3 firmware (`esp32s3-qemu/`) |
| `conformance/` | Runner for the pinned official fixtures (`upstream/`), the fixture library mapping, the feature matrix |
| `test/` | C device tests and fuzzer, JS unit, property and native integration tests |
| `bench/`, `reports/` | Streaming measurements and generated reports |
| `tools/` | Cortex-M size report, screenshot renderer, standard library port, web demo builder and static server, CMake consumer, the ESP32-S3 QEMU bridge (`esp32-qemu.mjs`) |
| `video/` | The promo video, generated: device shots captured frame by frame from the simulator, a stage page rendered in headless Chrome, narration and sound from ElevenLabs (`node video/render.mjs`; [video/README.md](video/README.md)) |
| `proof/` | The original flat-stack proof this started from (`make proof`) |
| `docs/` | Hardware status and porting, README images |

## Limits and what is not supported

What a microcontroller panel cannot do is shown, not hidden: images appear as a labelled placeholder (the device does not fetch URLs), markdown as plain paragraphs, an editable table read-only, stacked and radar charts as grouped bars. A component of a custom library without a native mapping shows a "Cannot show X" diagnostic and the rest renders. The full matrix of supported and unsupported behaviour, with how each is verified and which parts are inherited from lang-core, is in [COVERAGE.md](COVERAGE.md).

## Credits

Built by Aswin Vinod. Uses [LVGL](https://github.com/lvgl/lvgl) 9.2.2 (MIT) and [OpenUI](https://github.com/thesysdev/openui)'s `@openuidev/lang-core` 1.3.0 (MIT); the conformance fixtures in `conformance/upstream/` are OpenUI's, unchanged, under its MIT licence. The standard library's component signatures, groups, prompt rules and the example programs in `examples/standard/` come from `@openuidev/react-ui` 0.20.3 (MIT, Thesys Inc.; [host/standard/LICENSE.upstream](host/standard/LICENSE.upstream)).
