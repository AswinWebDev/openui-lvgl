# Hardware: status and porting

## What has been run where

| Check | Desktop simulator (macOS arm64; Linux in CI) | ESP32-S3 firmware in Espressif's QEMU | Physical board |
| --- | --- | --- | --- |
| Device tests (`make test-c`), 185 checks | Pass, also under ASan + UBSan | — | Not run |
| Protocol fuzzer (`make asan`, `make fuzz`) | Pass, 20 000 (sanitized) and 50 000 iterations | — | Not run |
| Conformance L1N native mount, 58 cases | Pass | — | Not run |
| Conformance L2 native interaction, 12 cases | Pass | — | Not run |
| Native integration tests (streaming, programs, standard library, model adapter, WebAssembly equivalence, demo, games), 34 | Pass | — | Not run |
| The renderer as a CMake library in a firmware-shaped project (`make cmake-check`) | Builds, handshakes, acknowledges a batch | — | Not run |
| The renderer as an ESP-IDF component (`make esp32`, ESP-IDF 5.5.6) | — | Builds for the ESP32-S3 with LVGL 9.2.2 from the component registry: renderer 20 289 B code + 1 470 B read-only data, 0 B RAM; image 531 KiB | Not flashed |
| Stream a program to the firmware over its UART (`make esp32-qemu`) | — | Boots, answers `HELLO`, builds the studio panel (10 widgets, 0 rejected), sends 4 key-press changes made mid-stream; peak LVGL heap 37.6 KiB, 198 KB system heap free ([reports/esp32s3-qemu.json](../reports/esp32s3-qemu.json)) | Not run |
| Cross-compile for Cortex-M4F (`make size`) | 27.9 KiB code, 0 static RAM, no libc calls, compiled with clang `--target=thumbv7em-none-eabihf -Os` | — | Compile only: not linked, flashed or run |

No physical microcontroller has run this code yet. The ESP32-S3 results come from Espressif's QEMU: the firmware is the real Xtensa image ESP-IDF builds (bootloader, FreeRTOS, the UART driver, LVGL, the renderer), executed instruction by instruction, with a virtual RGB panel (`esp_lcd_qemu_rgb`) instead of a board's display driver and key presses injected over the serial line instead of a touch controller. Memory figures from it are the firmware's own; QEMU's timing says nothing about a board's, so none is claimed. The simulator is a faithful model of the device side: it compiles the same `src/` files against the same LVGL 9.2.2 build and `config/lv_conf.h` (RGB565, LVGL's own bounded heap, a 40-line partial render buffer as on a microcontroller), and it receives the protocol byte for byte as a UART would deliver it. What it cannot show is the speed of a real SPI display, a slower CPU, or a specific driver's behaviour.

## What runs where

| Gateway (a phone, a PC, a Raspberry Pi, a cloud function) | Device (the microcontroller) |
| --- | --- |
| Talks to the model, or replays a saved program | Receives protocol lines over UART, USB CDC, TCP or BLE |
| Parses and evaluates OpenUI Lang with `@openuidev/lang-core` | Creates, moves and deletes native LVGL widgets |
| Holds `$state`, runs Queries and Mutations against host tools, runs actions | Handles touch, keypad and encoder input locally |
| Diffs the program's tree against what the device has | Reports input as coalesced events; drives hardware through `on_event` |
| Validates forms before a submit | Enforces every limit; rejects anything malformed with `ERR` |

The device never parses OpenUI Lang, so the expression evaluator, the model connection and the tool calls stay off the microcontroller.

## Porting checklist

1. **LVGL 9.2.x** with a display and input driver for your board. Add the renderer with CMake (`add_subdirectory`, verified by `make cmake-check`), as an ESP-IDF component (`idf_component.yml`, verified by `make esp32`) or as a PlatformIO library (`library.json`, not built here). Start from `config/lv_conf.h`; the renderer needs `LV_USE_FLEX`, the widgets listed there (including `LV_USE_CHART` and `LV_USE_TABLE` for the data widgets), and Montserrat 12/14/16/20/28 (drop sizes you do not use and adjust `text_style` in `src/oui_widgets.c`). If your fonts cover more than ASCII, set `cfg.charset` to `OUI_CHARSET_LATIN1` or `OUI_CHARSET_UTF8` so the gateway stops simplifying text.
2. **Heap.** Budget `oui_create()`'s reservation (18.7 KiB with the defaults on Cortex-M; 116 bytes per widget slot, so 64 slots save 7.4 KiB) plus the widgets themselves. The example panels peaked at 54.4 KiB (studio light) and 55.5 KiB (recording timer) of LVGL heap at 480×320, and the largest official standard-library example (61 widgets) at 65.9 KiB, including LVGL's screen, theme and the host's preview strip; size `LV_MEM_SIZE` with headroom, as LVGL 9.2 does not check every allocation.
3. **Transport.** Feed whatever bytes arrive to `oui_feed()` from the thread that runs `lv_timer_handler()`; lines may be split across calls. Write each line from the `send` callback followed by `\n`. 921 600 baud UART is comfortable: the studio panel is about 1.1 KB of protocol for a whole-statement stream.
4. **Input.** Put your keypad or encoder in an `lv_group_t` and pass it as `cfg.group`; the renderer keeps OpenUI widgets first in the focus order, in tree order. For touch-only boards with text inputs, pass an `lv_keyboard` as `cfg.keyboard`.
5. **Main loop.** `oui_feed()` → `lv_timer_handler()` → `oui_poll()`. Never call `oui_feed()` from an LVGL event or from the `send`/`on_event` callbacks; such a call is refused.
6. **Hardware.** In `on_event`, act on `OUI_EVENT_CHANGE` by `ev->key` (the input's name). `ev->remote` marks values the program set rather than the user; use both to keep hardware equal to the panel.

## Suggested first board test

An ESP32-S3 board with a display: start from [examples/esp32s3-qemu](../examples/esp32s3-qemu), replace `panel_init()` and `flush_cb()` with the board's LCD driver and the keypad with its touch controller or encoder, and flash it. Run the gateway on the laptop with `lineTransport()` over the serial port (`tools/esp32-qemu.mjs` shows the whole host side), stream `examples/studio-light/program.oui`, and repeat the simulator demo with the board's encoder or touch. Record `oui_get_stats()` and `lv_mem_monitor()` after the stream and after a `RESET`, and compare with [reports/BENCHMARKS.md](../reports/BENCHMARKS.md).
