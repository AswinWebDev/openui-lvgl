# The gateway ↔ device protocol (version 1)

The gateway (`host/`, Node) runs the OpenUI runtime and sends the device (`src/`, C on LVGL 9) the changes its widget tree needs. The device sends back user input. The protocol is line based so it works over a UART, USB CDC, a TCP socket or a pipe, and every limit is enforced by the device.

Reference implementations: encoder in `host/protocol.mjs` and `host/sync.mjs`, decoder in `src/openui_lvgl.c`.

## Framing and tokens

- One message per line, UTF-8, ended by `\n` (a preceding `\r` is ignored). A line longer than the device's `line` limit is dropped whole and answered with `ERR line`.
- Tokens are separated by single spaces. A **word** is printable ASCII without spaces or `"`. A **string** is double-quoted with the escapes `\"` `\\` `\n` `\r` `\t` and `\xHH`; raw control bytes and `\x00` are not allowed. Decoded strings longer than the device's `text` limit are rejected (`ERR text`).
- Integers are decimal, 32-bit signed. Booleans are the words `0` and `1`.
- Blank lines and lines starting with `#` are ignored.

## Gateway → device

| Line | Meaning |
| --- | --- |
| `HELLO 1` | Handshake. The device answers `READY`. |
| `BEGIN n` / `END n` | Batch markers. After `END n` the device re-orders keypad focus and answers `ACK n`. The gateway keeps at most a window of unacknowledged bytes in flight (default 32 KiB). |
| `RESET` | Delete every node (a new message). Events the device sent before it handled `RESET` are ignored by the gateway. |
| `NEW id parent index kind` | Create node `id` (1–65535) as child number `index` of `parent` (`0` is the mount point). `index` past the end appends. |
| `SET id prop value...` | Set a property (table below). |
| `VAL id value ack` | Set an input's value. `ack` is the last device event sequence number the gateway had processed when it computed the value; see "Edits and program values". |
| `MOVE id parent index` | Re-parent or re-order an existing node. The widget object is kept, with its focus and value. |
| `DEL id` | Delete a node and its subtree. |
| `FOCUS id` | Give keypad focus to a node's input and scroll it into view (used for the first invalid field of a form). |
| `STREAM state` | `streaming`, `done` or `cancelled`: shown by firmware, never affects the tree. |
| `SYNC` | After a link outage: the device reports the current value of every input, in tree order, as `change` events. |
| `PING n` | Answered with `PONG n`. |

## Device → gateway

| Line | Meaning |
| --- | --- |
| `READY 1 nodes=N depth=D text=T line=L opts=O w=W h=H seq=S charset=C kinds=k1,k2,...` | Limits and the widget kinds this firmware supports. `w`/`h` are the mount point's content size, `seq` the last event number, `charset` what the fonts can draw (`ascii`, `latin1` or `utf8`; absent means `ascii`). |
| `ACK n` | Batch `n` has been applied. |
| `EV seq id click` | A button or a pad was activated (pointer, keypad Enter or encoder push; a pad also by an arrow key). A pad sends its direction as a `change` first. |
| `EV seq id change value` | An input changed: a number (scaled integer, see `range`), `0`/`1`, or a string. Changes are coalesced: at most one per input per `oui_poll()` call, and pending changes are always sent before a click. |
| `ERR code op id` | An operation was rejected and nothing was changed. Codes: `syntax`, `op`, `id`, `exists`, `parent`, `depth`, `nodes`, `text`, `cycle`, `kind`, `prop`, `value`, `memory`, `line`. |
| `PONG n` | Reply to `PING`. |

## Widget kinds and properties

Every node accepts `key "text"` (the semantic id the firmware hook receives: the input's `name`, or the statement name), `hidden 0|1`, `disabled 0|1` and `grow n` (share of a row's width, 0–16). Enumerated values are words.

| Kind | Native LVGL widget | Properties | Value |
| --- | --- | --- | --- |
| `box` | `lv_obj` with flex layout | `dir column\|row`, `gap px`, `pad px`, `align start\|center\|end\|between\|around\|evenly`, `cross start\|center\|end`, `wrap 0\|1`, `style plain\|card\|panel\|bar`, `title "…"`, `scroll 0\|1` | — (the only container) |
| `text` | `lv_label` | `text "…"`, `variant body\|title\|heading\|caption\|muted\|mono\|metric\|error\|success\|warning\|tag`, `align left\|center\|right`, `color name\|#rrggbb` | — |
| `button` | `lv_button` | `label "…"`, `variant primary\|secondary\|danger\|success\|ghost` | `click` events |
| `slider` | `lv_slider` with label and value | `label`, `unit "…"`, `range min max step dec` | integer, scaled by 10^dec |
| `knob` | `lv_arc` | as `slider` | as `slider` |
| `switch` | `lv_switch` with label | `label` | `0`/`1` |
| `check` | `lv_checkbox` | `label` | `0`/`1` |
| `input` | `lv_textarea` (optional `lv_keyboard`) | `label`, `placeholder`, `mode text\|password\|number\|email\|multiline`, `maxlen n`, `error "…"` | string |
| `select` | `lv_dropdown` | `label`, `placeholder`, `opts "key" "label" …` | option key (string), `""` for none |
| `list` | `lv_list` | `label`, `opts "key" "label" …` | option key |
| `progress` | `lv_bar` | `label`, `unit`, `range min max step dec`, `value n` | — |
| `led` | `lv_led` | `label`, `on 0\|1`, `color` | — |
| `spinner` | `lv_spinner` | `label` | — |
| `metric` | two labels | `label`, `value "…"`, `color` | — |
| `diag` | bordered label | `text` | — (diagnostics) |
| `divider` | 1 px rule | — | — |
| `chart` | `lv_chart` with a legend | `type line\|bar\|area`, `points n` (≤ 64), `range min max`, `nseries n`, `s0`…`s3 v v …` (scaled integers, `none` for a gap), `labels "…" …`, `legend "…" …`, `height px` | — |
| `pie` | arcs drawn by the device | `slices "label" n "label" n …` (≤ 8), `donut 0\|1` | — |
| `table` | `lv_table` | `cols n` (≤ 8), `rows n` (rows to keep, header included), `r0`…`r63 "cell" …` (`r0` is the header) | — |
| `tabs` | tab buttons and pages | `titles "…" …`, `selected n`; a container: its children are the pages, one per title | — (switching is local) |
| `matrix` | one `lv_obj` that draws its cells (no object per cell) | `cols n`, `rows n` (each ≤ 32; a resize keeps the cells both sizes share), `cell px` (pitch, 4–48), `shape square\|dot`, `pal "color" …` (≤ 9; colours for the digits 1–9, defaults where missing), `r0`…`r31 "digits"` (one character per cell: `0`, `.` or a space is unlit, `1`–`9` a palette colour; a short row is padded with unlit cells). A changed row redraws only that row | — |
| `pad` | `lv_buttonmatrix`: four arrows round a centre button | `center "…"` (the centre label, < 16 bytes) | `up`, `down`, `left`, `right` or `ok`: each press sends `change` with its direction, then `click`. Arrow keys (and an encoder turned in edit mode) press a direction at once; Enter, an encoder push and the centre button press `ok`; holding an arrow repeats it. Any other text from `VAL` reads as no direction |

`range min max step dec` is fixed point: `range 0 100 5 2` is 0.00 to 1.00 in steps of 0.05. The device keeps at most 100 000 steps and `dec` ≤ 6.

## Edits and program values

Each node remembers the sequence number of the last change event it sent. A `VAL` whose `ack` is lower than that number, or that arrives while a change is still waiting to be sent, was computed before the gateway saw the user's latest edit, so the device keeps the edit and counts a stale value. A `VAL` with a current `ack` (from `@Set`, `@Reset`, or a binding that transforms the typed value) is applied. The gateway records each value the device reports, so the device's own edits are never echoed back. A programmatic value never produces a change event.

## Limits and validation

Defaults (all set in `oui_config_t`): 128 nodes, depth 12, strings of 256 bytes, lines of 1024 bytes, 24 options. The device checks ids, parents (only `box` accepts children), depth (including a moved subtree's height), cycles (`MOVE` under its own subtree), kinds, properties, value types and ranges, string sizes and line length. A rejected operation changes nothing; every line leaves a valid tree. The gateway reads the limits from `READY` and never exceeds them: it cuts long text on a character boundary, caps options, and replaces what does not fit with a diagnostic widget.

Fonts are a limit too. LVGL's built-in fonts draw ASCII, `°`, `•` and the `LV_SYMBOL_*` icons and show an empty box for anything else, while a model writes curly quotes, dashes, accented letters and emoji. The gateway fits display text to the announced `charset` before sending it: typography becomes its ASCII form (`–` to `-`, `…` to `...`), accents are dropped (`é` to `e`, kept with `latin1`), common icons and emoji become LVGL symbols (`✓` to `LV_SYMBOL_OK`, `⚠` to `LV_SYMBOL_WARNING`), decorative emoji with no symbol are left out, and any other character becomes `?` so the loss stays visible. Option keys and input values are not changed, so what the user picks or types reaches the program as written. Firmware that ships fuller fonts sets `oui_config_t.charset` to `OUI_CHARSET_LATIN1` or `OUI_CHARSET_UTF8`.

## Example

    > HELLO 1
    < READY 1 nodes=128 depth=12 text=256 line=1024 opts=24 w=348 h=300 seq=0 charset=ascii kinds=box,text,button,slider,...
    > BEGIN 1
    > RESET
    > STREAM streaming
    > NEW 1 0 0 box
    > SET 1 key "root"
    > NEW 2 1 0 slider
    > SET 2 key "brightness"
    > SET 2 label "Brightness"
    > SET 2 unit "%"
    > VAL 2 40 0
    > END 1
    < ACK 1
    < EV 1 2 change 41
    > BEGIN 2
    > NEW 3 1 0 text
    > SET 3 text "Studio light"
    > SET 3 variant title
    > END 2
    < ACK 2

The title arrived after the slider but is placed before it; the slider object, its focus and its value 41 are untouched.
