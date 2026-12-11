# Submission copy for Aswin

Drafts for the Burn The Chat Renderer entry. Nothing here has been posted or submitted; Aswin publishes and submits. Recheck the [official site](https://www.burnthechat.com/) for rules and deadlines first.

## Deadline

Submissions and edits close **Dec 20, 2026, 11:59 PM PT (Dec 21, 1:29 PM IST)**. Changing the track, the repository link or the demo after saving needs a new public post and another review, so publish the repository, release and video before saving the entry.

## Eligibility check (redo before submitting)

On Dec 11, 2026 (IST), LVGL did not appear in the [OpenUI integrations directory](https://www.openui.com/docs/integrations) (official or community renderers), nor among the 27 Renderer entries on the [leaderboard](https://www.burnthechat.com/leaderboard/) (none targets a microcontroller). The rule: a renderer stack already on that directory is taken. Check both pages again on submission day.

## Entry fields

**Project name:** OpenUI for LVGL

**One-line description:** Stream OpenUI Lang to native LVGL widgets on embedded touchscreens, and operate the panel before the answer finishes.

**Track:** Renderer

**Repository:** `https://github.com/AswinWebDev/openui-lvgl` (created private on Dec 12; make it public before submitting; suggested first release tag `v0.3.0`)

**Demo video:** (to record, about one minute; script in [VIDEO_SCRIPT.md](VIDEO_SCRIPT.md))

**Live demo:** `https://aswinwebdev.github.io/openui-lvgl/` once the repository is public and GitHub Pages is enabled (Settings > Pages > Source: GitHub Actions; on a free plan Pages needs a public repository; `.github/workflows/pages.yml` builds and deploys it). It runs entirely in the browser (the device as WebAssembly, the gateway in the page), needs no API key, and works on a phone. Put this link in the entry and in both posts: it is how most judges will actually try it.

**Description:**

> OpenUI for LVGL renders OpenUI Lang as native LVGL 9 widgets on microcontroller displays. A gateway runs the official OpenUI runtime (lang-core 1.3.0) and streams a bounded, validated line protocol to the device, where a small C library (25.4 KiB of code on a Cortex-M4F, no libc) creates real charts, tables, tabs, sliders, dropdowns, switches and text fields. Widgets keep their identity, focus and the user's edits while later statements stream in, so you can turn the encoder before the answer finishes. Firmware drives hardware from local callbacks that keep working if the gateway disconnects.
>
> It renders the standard OpenUI component library, all 82 components with upstream's exact signatures, so a program written for any standard OpenUI app runs on the device; the package's six official example programs stream onto native widgets with no errors. Try it in your browser: the same C renderer and LVGL, compiled to WebAssembly (it builds the same widget trees as the native build), with the gateway running in the page. It passes all 59 official OpenUI 1.0 program fixtures, mounts all 58 rendered programs natively (streamed and batch identical), and replays all 12 interaction fixtures as real LVGL pointer and keypad input. A desktop simulator lets anyone stream the examples or paste their own program, press keys mid-stream, cut the feed, unplug the gateway and apply an edit, with no hardware or API key. Tested on the simulator only so far; not yet on a physical board.

**Install steps:**

    git clone https://github.com/AswinWebDev/openui-lvgl && cd openui-lvgl
    make deps && make
    make sim          # open http://localhost:8080
    make check        # tests, conformance, sanitizer build

**Working example:** the live demo link; locally `examples/studio-light/program.oui` and `examples/greenhouse/program.oui` (standard library) in the simulator (`make sim`), or headless: `node bin/openui-lvgl.mjs replay examples/greenhouse/program.oui`. For firmware: `make cmake-check` builds a CMake project that uses the renderer as a library.

## Public post drafts

Each entry needs its own public post. This one is separate from the 3D sketchbook Application entry.

**X (tag @openuidev; 198 characters + two links counted as 23 each = 246 of 280):**

> OpenUI for LVGL: OpenUI Lang streamed to native LVGL widgets on a microcontroller. All 82 standard components, charts and tables included. Try it in your browser, no install. #BurnTheChat @openuidev
> [demo link] [video link]

**LinkedIn (tag OpenUI):**

> For Burn The Chat's Renderer track I built OpenUI for LVGL: generative UI for embedded displays. A gateway runs OpenUI's official runtime and streams a small, bounded protocol to a microcontroller, which builds real LVGL charts, tables, tabs, sliders and switches as the model writes. It speaks the standard OpenUI component library (all 82 components), you can operate the panel while it streams, the device keeps working if the gateway drops, and every OpenUI 1.0 conformance fixture passes, including the interaction cases replayed as native touch and key input. Try it in your browser: the same C renderer compiled to WebAssembly, no install and no API key. Built with OpenUI's lang-core and LVGL 9.2.
> [demo link] [repo link] [video link]

## Before saving the entry

- [ ] On a clean clone: `make deps && make check` passes; `make sim` works.
- [ ] GitHub Pages enabled (Source: GitHub Actions), the `web demo` workflow green, the link opens on a laptop and a phone.
- [ ] `make conformance` and `make bench` regenerated COVERAGE.md and reports/ on the release commit.
- [ ] Repository public, release tagged, licence confirmed (the repo currently carries MIT, matching LVGL and OpenUI; change it if you prefer).
- [ ] Video uploaded (YouTube or Loom) and linked in the README.
- [ ] Integrations directory and leaderboard rechecked for LVGL.
- [ ] Entry saved with the Renderer track; public post published and verified under **My submissions**.

## Claims to keep accurate

- Hardware: simulator only. Cortex-M numbers are from a compile, not a board.
- Live model: the adapter is tested against a local mock server only.
- Conformance: the parser and evaluator are lang-core's; the native mount and native interaction levels are this project's. COVERAGE.md says which is which.
- Standard library: 82/82 components are mapped; images are placeholders, markdown is plain text, EditableTable is read-only, stacked and radar charts are drawn as grouped bars. Say "renders", not "pixel-identical to the web".
