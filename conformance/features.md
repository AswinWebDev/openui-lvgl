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

The default library (`host/library.mjs`) has 19 components, each mapped to a native LVGL 9.2 widget: Stack and Card and Form (flex containers), Text, Metric, Tag, Progress (`lv_bar`), Indicator (`lv_led`), Spinner, Divider, Button, Slider (`lv_slider`), Knob (`lv_arc`), Switch, Checkbox, Input (`lv_textarea`, with an optional on-screen `lv_keyboard`), Select (`lv_dropdown`), List (`lv_list`), SelectItem. Any other library can map its components with the same descriptors (`host/native.mjs`); the conformance run does exactly that for the fixture library.

### Not supported, and what happens instead

| Feature | Behaviour on the device |
| --- | --- |
| Images, charts, tables with sortable columns, tabs | Not in the default library. A component whose library entry has no native descriptor shows a diagnostic box ("Cannot show X") instead of blank space, and the rest renders. The fixture library's `Table` renders as a row of columns of text. |
| Components nested deeper than the device's `max_depth` (default 12) | The deepest container that still has children is replaced by a "Nested too deep" diagnostic. |
| More components than the device's node pool (default 128) | The first components in tree order are shown, then one "N more components not shown: device limit" diagnostic. |
| Strings longer than the device's `max_text` (default 256 bytes) | Cut on a UTF-8 boundary with "…" by the gateway; the device rejects anything longer. |
| Select or List options beyond `max_options` (default 24) | The first 24 are shown. |
| Non-integer slider values | Supported as fixed point: up to 6 decimals, at most 100 000 steps per range. |
