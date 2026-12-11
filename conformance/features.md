## Specification features: where each is implemented

"Inherited" means the behaviour comes from `@openuidev/lang-core` 1.3.0 (the official parser, evaluator and renderer runtime) and this project calls it unchanged. "Here" means code in this repository. The last column says how it is verified.

| Spec section | Feature | Implemented by | Status | Verified by |
| --- | --- | --- | --- | --- |
| 1.2–1.6 | Fences, comments, lexing, statements, expressions, precedence | Inherited (parser) | Supported | L1 `grammar/*` |
| 2.1–2.4 | Statement kinds, entry and `no-root`, references, hoisting, cycles, duplicates | Inherited | Supported | L1 `entry/*`, `evaluation/*` |
| 3.1–3.6 | Coercion, operators, member access, built-ins, `@Each`, custom functions | Inherited (evaluator); function `Upper` supplied here for the test library | Supported | L1 `evaluation/*`, `errors/*-function-*` |
| 4 rules 1–5 | Chunked input, pending tail, implicit closing, reconciliation | Inherited (streaming parser) | Supported | L1 `streaming/*` (pushed per chunk and batch) |
| 4 | Stable widget identity while streaming, late forward references, moves without re-creating widgets | Here: component-id keys (`host/tree.mjs`), mirror diff (`host/sync.mjs`), reconciler (`src/openui_lvgl.c`) | Supported | L1N streamed = batch; `test/streaming.test.mjs`; `test/sync.test.mjs` property test |
| 4 rule 6 | Inputs usable while streaming; queries, mutations and actions wait for the end | Here: buttons disabled while streaming, interactive widgets held until their statement completes | Supported | `test/streaming.test.mjs` |
| 4 rule 7 | Host ends the stream; cut feed finalizes what arrived | Here: `end()`, `cancel()` | Supported | `test/streaming.test.mjs` |
| 5.1–5.2 | State store, auto-declared state, two-way binding | Inherited store and evaluation; binding writes from native widget events here | Supported | L1 `state/001`, L2 `state/002` |
| 5.3 | Form scope and page-level fields | Inherited field access; form context from `Form` containers here | Supported | L2 `state/003`, `state/004` |
| 5.4 | Validation rules; a form submits only when every field passes | Inherited `validate`; submit blocking, error display and focusing the first invalid field here | Supported | L1 `state/005`; `test/programs.test.mjs` |
| 6.1–6.2 | Query lifecycle and refresh, mutation lifecycle | Inherited query manager; tool provider from the host | Supported | L2 `actions/006–008`; recording-timer test |
| 6.3 | Actions: `@Set`, `@Reset`, `@Run`, `@ToAssistant`, `@OpenUrl`, custom actions, one action, form state per step | Inherited action runner; triggered by native button clicks here | Supported | L2 `actions/001–004`, `009`, `010` |
| 6.4 | Tool resolution, `tool-not-found` without crashing | Inherited | Supported | L2 `actions/008` |
| 7 | Edit mode: merge by name, delete, garbage collection, fenced patches | Inherited `mergeStatements`; widgets and user state kept across the merge here | Supported | L1 `editing/*`; edit test in `test/streaming.test.mjs` |
| 8.1–8.4 | Drop-and-render recovery, error codes, error objects | Inherited | Supported | L1 `errors/*` |
| 8 / 10 | A hook for unknown components instead of blank space | Here: on-device diagnostic widget (option `diagnostics`) | Supported | `test/programs.test.mjs` (limits) |
| 9.2 | Serialization round trip | Inherited `jsonToOpenUI` | Supported | L1 `grammar/010-roundtrip-tree` |
| 10 | Generated content never crashes the host | Here: bounded, validated protocol; every op validated on the device | Supported | `test/c/test_device.c` (rejections), `test/c/fuzz_device.c` under ASan/UBSan |

### Component coverage on the device

**The standard OpenUI library: 82 of 82 components.** `host/standard/` renders `openuiLibrary`, the standard component library of `@openuidev/react-ui` 0.20.3 that the official prompt teaches models. Its signatures are ported unchanged (`tools/port-standard-library.py` reads the package as text and writes `host/standard/schemas.mjs`), so a program written for any standard OpenUI app parses and validates exactly as on the web. Every component is mapped: 73 draw native widgets and 9 are data items drawn by their parent.

| Group | Components | Native LVGL widgets |
| --- | --- | --- |
| Layout | Stack, Card, Tabs + TabItem, Accordion + AccordionItem, Steps + StepsItem, Carousel, Separator, Modal | flex containers; Tabs is a native tab strip that switches pages on the device with no round trip; Carousel scrolls sideways |
| Content | CardHeader, TextContent, MarkDownRenderer, Callout, TextCallout, CodeBlock, InlineHeader, Image, ImageBlock, ImageGallery | `lv_label` in title, heading, body, caption, mono and status variants |
| Tables | Table + Col, EditableTable | `lv_table` with a styled header row and zebra rows; a column of buttons keeps them clickable as rows of widgets |
| Charts | BarChart, LineChart, AreaChart, RadarChart, HorizontalBarChart, PieChart, RadialChart, SingleStackedBarChart, ScatterChart + Series, Slice, ScatterSeries, Point | `lv_chart` (bar, line) with legend and axis labels; pie and donut drawn with `lv_arc`; shares as `lv_bar` rows |
| Forms | Form, FormControl, Label, Input, TextArea, Select + SelectItem, DatePicker, Slider, CheckBoxGroup + CheckBoxItem, RadioGroup + RadioItem, SwitchGroup + SwitchItem, Chips + ChipItem, OptionCards + OptionCard | `lv_textarea`, `lv_dropdown`, `lv_slider`, `lv_checkbox`, `lv_switch`, `lv_list`; group values keep the standard shapes (a record for check and switch groups, an array for Slider) |
| Buttons | Button, Buttons, IconButton | `lv_button`; lucide icon names become LVGL symbols |
| Data display, cards | Tag, TagBlock, Icon, EntityList, ListBlock + ListItem, Text, BoldText, IconText, ImageText, ImageTextLarge, MetricIndicatorInline, MetricIndicatorWithStrikethrough, the five card blocks and their items | labels, tags and cards; grids two cards per row, carousels scroll |

Verified by `test/standard.test.mjs`: the six official example programs of the package (`examples/standard/`) stream onto the device one character at a time with no OpenUI errors, no rejected operation, no diagnostic placeholder, and the same final widget tree as loading the whole program; charts, pies and tables carry the program's data; a checkbox group writes a record, a slider an array; tabs switch locally.

**The LVGL panel library** (`host/library.mjs`) has 19 components for control panels, each mapped to a native LVGL 9.2 widget: Stack and Card and Form (flex containers), Text, Metric, Tag, Progress (`lv_bar`), Indicator (`lv_led`), Spinner, Divider, Button, Slider (`lv_slider`), Knob (`lv_arc`), Switch, Checkbox, Input (`lv_textarea`, with an optional on-screen `lv_keyboard`), Select (`lv_dropdown`), List (`lv_list`), SelectItem. Any other library can map its components with the same descriptors (`host/native.mjs`); the conformance run does exactly that for the fixture library.

### Not supported, and what happens instead

| Feature | Behaviour on the device |
| --- | --- |
| Images (Image, ImageBlock, ImageGallery, image cards) | A labelled placeholder with the alt text: the device does not fetch or decode URLs. |
| Markdown | Shown as plain paragraphs: headings, bullets and emphasis markers are simplified, links show their text. |
| EditableTable | Shown read-only as a native table. |
| Stacked bar charts, radar charts, scatter charts | Stacked bars are drawn grouped, radar as grouped bars, scatter as one line per series ordered by x. |
| Modal, Callout auto-dismiss | An open Modal is drawn inline as a titled card, not as an overlay; a Callout stays until the program hides it. |
| A shared `action` on a card block | Not clickable; buttons inside the cards are. |
| Characters the device's fonts cannot draw | The device announces its fonts in `READY` (`charset=ascii` for LVGL's built-in fonts). The gateway maps typography to ASCII (`–` to `-`, `…` to `...`), drops accents (kept with `latin1`), turns common icons and emoji into LVGL symbols (`✓`, `⚠`, `▶`, `🔋`, ...), leaves out decorative emoji and shows `?` for anything else. Option keys and input values are not changed. |
| A component with no native descriptor (a custom library) | A diagnostic box ("Cannot show X") instead of blank space, and the rest renders. |
| Components nested deeper than the device's `max_depth` (default 12) | The deepest container that still has children is replaced by a "Nested too deep" diagnostic. |
| More components than the device's node pool (default 128) | The first components in tree order are shown, then one "N more components not shown: device limit" diagnostic. |
| Strings longer than the device's `max_text` (default 256 bytes) | Cut on a UTF-8 boundary with `...` (`…` for a `utf8` device) by the gateway; the device rejects anything longer. |
| Select or List options beyond `max_options` (default 24) | The first 24 are shown. |
| Charts beyond 4 series or 48 points, tables beyond 8 columns or 63 rows | The first series, points, columns and rows are shown. |
| Non-integer slider and chart values | Supported as fixed point: up to 6 decimals for sliders (3 for charts), at most 100 000 steps per range. |
