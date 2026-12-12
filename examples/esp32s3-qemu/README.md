# OpenUI for LVGL on an ESP32-S3

The device side as real ESP32-S3 firmware, built with ESP-IDF and run in Espressif's QEMU:
the same renderer (`src/`), LVGL 9.2.2 and example firmware glue (`examples/device_host.c`)
as the desktop simulator, compiled for Xtensa.

| | In QEMU | On a board |
| --- | --- | --- |
| Display | `esp_lcd_qemu_rgb`, the emulator's virtual RGB panel, 480×320 RGB565, through a 40-line partial buffer | your LCD driver in `panel_init()` and `flush_cb()` |
| Gateway link | UART0: protocol lines in and out, fed to `oui_feed()` as they arrive | the same, or USB CDC |
| Input | a keypad fed by `!key right 3` lines on the serial port (QEMU has no touchscreen) | your touch controller or encoder |

## Build and run

Needs ESP-IDF 5.3 or newer (verified with 5.5.6) and its QEMU (`python $IDF_PATH/tools/idf_tools.py install qemu-xtensa`; on macOS also `brew install sdl2 libgcrypt libslirp`). From the repository root:

    . $IDF_PATH/export.sh
    make esp32         # build, size reports, build/qemu_flash.bin
    make esp32-qemu    # boot it in QEMU (a window shows the panel) and stream the studio light

`make esp32-qemu` runs [tools/esp32-qemu.mjs](../../tools/esp32-qemu.mjs): it starts QEMU with the
UART on a local TCP port, waits for the firmware's `!boot` line, connects the ordinary gateway
(`createGateway`) to that port, streams the program, injects a few key presses mid-stream, and
writes [reports/esp32s3-qemu.json](../../reports/esp32s3-qemu.json): the build's sizes, the
firmware's own heap and renderer statistics, and the gateway's view. Options: another program
(`node tools/esp32-qemu.mjs examples/greenhouse/program.oui`), `--mode char|irregular|statement`,
`--cps`, `--keys "40%:right*4"`, `--headless`, `--frames DIR --fps N` (the panel's frames, via
QEMU's `screendump`).

The repository root is the ESP-IDF component; `main/idf_component.yml` pulls it in by path
together with `lvgl/lvgl` 9.2.2 and `espressif/esp_lcd_qemu_rgb` from the component registry. A
local component is named after its folder, so the dependency key is `openui-lvgl`, the name
`git clone` gives the repository; rename the key if your copy lives in another folder.
`sdkconfig.defaults` configures LVGL as `config/lv_conf.h` configures the simulator.

## Measured (Dec 12, 2026)

ESP-IDF 5.5.6, `-Os`, LVGL 9.2.2, 128 KiB LVGL heap:

| | |
| --- | --- |
| Renderer (`libopenui-lvgl.a`) | 18 224 B code, 1 265 B read-only data, 0 B static RAM |
| Whole application image | 541 360 B (529 KiB) |
| Static RAM (DIRAM `.bss` + `.data`) | 147 204 B, of which 128 KiB is LVGL's heap pool |
| Studio light streamed one character at a time | 10 widgets, 0 rejected operations, 4 change events from key presses made mid-stream |
| Peak LVGL heap during that stream | 38 456 B (varies by a few bytes with when the key presses land) |
| System heap free after setup | 198 068 B |

All of this ran in an emulator: QEMU executes the real firmware image, so sizes and heap use are
the firmware's own, but its timing is not a board's and none is claimed. No physical board has
run this firmware.
