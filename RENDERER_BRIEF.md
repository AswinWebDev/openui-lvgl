# Burn The Chat — Renderer entry

**Builder:** Aswin Vinod  
**Working name:** OpenUI for LVGL  
**One-line pitch:** Stream OpenUI Lang to an embedded control panel that you can operate before the answer finishes.

## Why enter

Target Best Renderer at [Burn The Chat](https://www.burnthechat.com/). An LVGL developer should be able to install the adapter, stream an arbitrary supported OpenUI program and wire its events to their device. A studio-light control panel is the working example. The reusable native renderer is the submission.

On December 11, 2026 IST, LVGL was absent from the official integration directory and the Renderer-filtered public leaderboard snapshot reviewed for this brief. We found an existing public Godot renderer and a Blender entry on the leaderboard. Eligibility depends on the organizer's current directory. Check again before submission. Judge scores are private. Upvotes determine the separate Hottest Build award.

## The one-minute demonstration

Use a studio lighting desk to make native interaction legible to someone watching silently. Start with an empty LVGL screen and the incoming OpenUI source visible beside it. Throttle a replay deliberately and label it. The first brightness slider appears. Turn the encoder or press Right while a second group of controls is arriving. The light preview and value should change immediately. The new group arrives with the slider still focused, still at the chosen value. Disconnect the simulated feed and keep adjusting the light locally. Then feed a different OpenUI program to the same renderer, such as a recording timer. Show a real board only if tested. The desktop simulator should let a judge repeat the whole sequence without buying hardware or entering a key.

## Three equal scoring opportunities

| Criterion | What to ship | What to show |
|---|---|---|
| Spec coverage | Pin an OpenUI spec revision and fixture set. Publish a matrix of pass, fail and unsupported cases. Distinguish parser behavior inherited from upstream from native widget, state, action and layout behavior implemented here. | Run the fixtures and native integration tests from a clean checkout. Link individual results and disclose the denominator. |
| Streaming | Stable widget identity, partial input, late forward references, focus retention, and predictable stream-end handling. Support local input while later components are arriving. | Replay the same program at one-character, irregular and whole-statement boundaries. Record first usable widget and peak allocation for a disclosed screen size, build and machine. |
| Code quality | An installable adapter with host action callbacks, a small example, reproducible setup, clear dependencies and a bounded device-side protocol. | Show a second developer loading a different program with the same public API. A clean checkout must reproduce the demo. |

## Build order for Claude Code

1. Re-run the packaged proof. Verify that LVGL receives a native key event and that both snapshots differ. Treat this as the starting point for the renderer.
2. Extract the C widget reconciler into an embeddable library with create/feed/destroy and event callbacks. Keep dependencies and the host/device boundary explicit. The existing parser can run on a gateway. The target board consumes bounded updates, creates real LVGL widgets and handles local actions.
3. Replace the proof's flat additive protocol with validated tree updates. Handle nested parents, moves, deletion, type changes, stable IDs and limits on depth, text, node count and payload size. Keep user's focus and uncommitted edits on unrelated updates. Test stream cancellation, reset and a second session.
4. Implement actual text, cards/stacks, buttons, inputs, toggles, selectable lists, slider controls and action dispatch using the pinned library signatures. Exercise forward references, forms, state and end-of-stream errors against fixtures. Give unsupported components an explicit documented behavior.
5. Wire a desktop simulator with pointer and keyboard/encoder input. Keep the saved fixture replay independent from the optional live model adapter. Measure local input while streaming. If a compatible board is available, use the same renderer code to run the demo on it and state exactly which work runs on the gateway.
6. Ship install steps, runnable example, coverage report and a roughly one-minute video. Use a separate entry and separate public tagged post from the 3D sketchbook Application entry. Submit and finish edits by Dec 20, 2026, 11:59 PM PT (Dec 21, 1:29 PM IST). Aswin reviews and publishes any external submission.

## Evidence already captured

The included native framebuffer proof was run with LVGL 9.2.2 and the official OpenUI Lang core 1.3.0. A source replay arrived one character at a time. The native key event moved the slider from 40 to 41 before a late label arrived. The harness checked its final value and focus and generated two framebuffer images. The remaining milestones above require implementation and verification. No physical board, live model stream or official fixture pass count has been claimed.

## Sources

- [Organizer, tracks, judging and rules](https://www.burnthechat.com/)
- [Current integrations](https://www.openui.com/docs/integrations#renderers) and [buildathon leaderboard](https://www.burnthechat.com/leaderboard/)
- [OpenUI Lang specification](https://github.com/thesysdev/openui/blob/main/spec/language.md) and [upstream fixtures](https://github.com/thesysdev/openui/tree/main/spec/fixtures)
- [LVGL source and embedded toolkit](https://github.com/lvgl/lvgl)
- [Existing Godot renderer found during research](https://github.com/Xuefeng-Zhu/openui-godot)
