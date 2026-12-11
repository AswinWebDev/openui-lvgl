# Submission copy for Aswin

Drafts for the Burn The Chat Renderer entry. Nothing here has been posted or submitted; Aswin publishes and submits. Recheck the [official site](https://www.burnthechat.com/) for rules and deadlines first.

## Deadline

Submissions and edits close **Dec 20, 2026, 11:59 PM PT (Dec 21, 1:29 PM IST)**. Changing the track, the repository link or the demo after saving needs a new public post and another review, so publish the repository, release and video before saving the entry.

## Eligibility check (redo before submitting)

On Dec 11, 2026 (IST), LVGL did not appear in the [OpenUI integrations directory](https://www.openui.com/docs/integrations) (official or community renderers), nor among the 22 Renderer entries on the [leaderboard](https://www.burnthechat.com/leaderboard/). The rule: a renderer stack already on that directory is taken. Check both pages again on submission day.

## Entry fields

**Project name:** OpenUI for LVGL

**One-line description:** Stream OpenUI Lang to native LVGL widgets on embedded touchscreens, and operate the panel before the answer finishes.

**Track:** Renderer

**Repository:** `https://github.com/<account>/openui-lvgl` (to create; suggested first release tag `v0.2.0`)

**Demo video:** (to record, about one minute; script in [VIDEO_SCRIPT.md](VIDEO_SCRIPT.md))

**Simulator:** runs locally with `make sim`; there is no hosted link.

**Description:**

> OpenUI for LVGL renders OpenUI Lang as native LVGL 9 widgets on microcontroller displays. A gateway runs the official OpenUI runtime (lang-core 1.3.0) and streams a bounded, validated line protocol to the device, where a small C library (20.3 KiB of code on a Cortex-M4F) creates real sliders, dropdowns, switches and text fields. Widgets keep their identity, focus and the user's edits while later statements stream in, so you can turn the encoder before the answer finishes. Firmware drives hardware from local callbacks that keep working if the gateway disconnects.
>
> It passes all 59 official OpenUI 1.0 program fixtures, mounts all 58 rendered programs natively (streamed and batch identical), and replays all 12 interaction fixtures as real LVGL pointer and keypad input. A desktop simulator lets anyone stream the studio-light example, press keys mid-stream, cut the feed, unplug the gateway and apply an edit, with no hardware or API key. Tested on the simulator only so far; not yet on a physical board.

**Install steps:**

    git clone https://github.com/<account>/openui-lvgl && cd openui-lvgl
    make deps && make
    make sim          # open http://localhost:8080
    make check        # tests, conformance, sanitizer build

**Working example:** `examples/studio-light/program.oui` in the simulator (`make sim`), or headless: `node bin/openui-lvgl.mjs replay examples/studio-light/program.oui`.

## Public post drafts

Each entry needs its own public post. This one is separate from the 3D sketchbook Application entry.

**X (tag @openuidev; 226 characters + two links counted as 23 each = 274 of 280):**

> OpenUI for LVGL: OpenUI Lang streamed to native LVGL widgets on a microcontroller. Use a slider mid-answer; it keeps its value and focus as the rest arrives. Passes every OpenUI 1.0 conformance fixture. #BurnTheChat @openuidev
> [repo link] [video link]

**LinkedIn (tag OpenUI):**

> For Burn The Chat's Renderer track I built OpenUI for LVGL: generative UI for embedded displays. A gateway runs OpenUI's official runtime and streams a small, bounded protocol to a microcontroller, which builds real LVGL sliders, dropdowns and switches as the model writes. You can operate the panel while it streams, the device keeps working if the gateway drops, and every OpenUI 1.0 conformance fixture passes, including the interaction cases replayed as native touch and key input. Desktop simulator included, no hardware needed. Built with OpenUI's lang-core and LVGL 9.2.
> [repo link] [video link]

## Before saving the entry

- [ ] On a clean clone: `make deps && make check` passes; `make sim` works.
- [ ] `make conformance` and `make bench` regenerated COVERAGE.md and reports/ on the release commit.
- [ ] Repository public, release tagged, licence confirmed (the repo currently carries MIT, matching LVGL and OpenUI; change it if you prefer).
- [ ] Video uploaded (YouTube or Loom) and linked in the README.
- [ ] Integrations directory and leaderboard rechecked for LVGL.
- [ ] Entry saved with the Renderer track; public post published and verified under **My submissions**.

## Claims to keep accurate

- Hardware: simulator only. Cortex-M numbers are from a compile, not a board.
- Live model: the adapter is tested against a local mock server only.
- Conformance: the parser and evaluator are lang-core's; the native mount and native interaction levels are this project's. COVERAGE.md says which is which.
