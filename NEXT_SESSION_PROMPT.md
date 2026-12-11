# Next session: OpenUI for LVGL (Burn The Chat, Best Renderer)

You are continuing work for Aswin Vinod in `/Users/aswinvinod/Projects/openui-lvgl`.
Read `CLAUDE.md` first: its rules are binding. Above all, **keep development private**.
Do not publish, post, push, create a public repo or submit anything. Aswin does that.
Aswin's goal: **first place** in the Renderer track, not top three. He has **no board** (said so
on Dec 12), and he uses DeepSeek for any live model run. Never put an API key in anything public
(the web demo, the repo, the video).

## Verified state (Dec 12, 2026, end of session)

A clean copy of the working tree (tracked and new files) passed, from `make deps` onwards:

- `make check`: conformance L1 59/59, L1N 58/58, L2 12/12, 0 crashes; C device tests 148/148
  plain and under ASan/UBSan; JS tests 36/36 (34 + 2 WebAssembly tests that skip until `make web`
  has run); 20k fuzz iterations clean (a 200k ASan/UBSan run was also clean)
- `make cmake-check`: a CMake firmware project builds LVGL + `openui_lvgl`, handshakes, ACKs a batch
- `make web`: `build-web/site`, 1.6 MiB with 510 KiB of WebAssembly; `test/wasm.test.mjs` 2/2
  (the WebAssembly device builds the same widget tree as the native one for all 9 programs)
- `make size`: renderer 26 015 bytes of Cortex-M4F code, 0 static RAM, 19 198 bytes reserved
- `make bench`: numbers in `reports/BENCHMARKS.md`; the README quotes them (they jitter a little
  run to run: re-check the README rows against `reports/bench.json` after any re-run)

Re-verified Dec 12 before the local commit: `make check` (same counts, JS 36/36 with the two
WebAssembly tests running) and the browser demo at http://localhost:8090 streams Studio light.

Measured numbers live in `reports/`, `COVERAGE.md` and `docs/HARDWARE.md`. Do not invent numbers.
Re-run `make bench`, `make conformance` (part of `make check`), `make size` and
`node tools/snapshots.mjs` after code changes, and keep README/HARDWARE/SUBMISSION in step.

## Git: pushed to a private GitHub repository

On Dec 12 Aswin asked for a local commit, then for a remote to be created and pushed. The remote
`origin` is **https://github.com/AswinWebDev/openui-lvgl, created private** (CLAUDE.md: keep
development private). `main` is pushed and tracks `origin/main`; the local branch
`renderer-entry` holds the same commit and was not pushed. Making the repository public is
Aswin's call: on a free plan GitHub Pages needs a public repository, so the `web demo` workflow
cannot deploy until then. Push again only when Aswin asks. Before the public release he may want
to drop the private working files (`CLAUDE.md`, `NEXT_SESSION_PROMPT.md`,
`01_HACKATHON_BRIEF.md`, `RENDERER_BRIEF.md`): they are in the pushed history.

## Servers that may still be running (Browser pane previews; the app may stop them between turns)

- `simulator`: `node sim/server.mjs --port 8080`, http://localhost:8080 (preview server id
  `9883d02e-0d8c-4eca-ada5-e83ba59fe5c9`). Restart it after changing `sim/`, `host/` or the C code.
- `web-demo`: `node tools/serve-static.mjs build-web/site --port 8090`, http://localhost:8090
  (preview server id `8d47f961-bb70-479d-acc4-459f37e6ceb6`). Run `make web` (or
  `node tools/build-web.mjs` for page-only changes) before reloading it.
Use `preview_list` to see what is up; reuse rather than start duplicates. Both are in `.claude/launch.json`.

## What exists now (high level)

- Device: `src/` (C11, no libc beyond string.h), 20 widget kinds incl. `chart`, `pie`, `table`,
  `tabs`; READY announces `charset=`. Packaging: `CMakeLists.txt` (CMake + ESP-IDF),
  `idf_component.yml`, `library.json` (PlatformIO; IDF and PlatformIO not built here).
- Gateway: `host/` (lang-core 1.3.0); `host/standard/` = the standard OpenUI library, 82/82
  components (signatures ported by `tools/port-standard-library.py` from `@openuidev/react-ui`
  0.20.3, MIT); `host/glyphs.mjs` font fitting; `detectLibrary()` picks a library from a program.
- Simulator: `sim/oui_sim.c` (native and WebAssembly entry), `host/sim-driver.mjs` (shared driver),
  `sim/session.mjs` (session shared by `sim/server.mjs` and the browser's `sim/web/local.mjs`),
  `sim/web/device-wasm.mjs` (delivers device output on a microtask, like a serial link).
- Web demo: `make web`, `make web-serve`, `tools/build-web.mjs` (import map, `<base href>`),
  `.github/workflows/pages.yml` (GitHub Pages via emsdk). Phone layout in `sim/web/style.css`.
- Examples: `studio-light`, `recording-timer`, `greenhouse` (standard library), `standard/` (the
  six official example programs).
- Docs: README (the first link is the Pages URL https://aswinwebdev.github.io/openui-lvgl/),
  COVERAGE.md (generated; hand-written part in `conformance/features.md`), PROTOCOL.md,
  docs/HARDWARE.md, docs/SUBMISSION.md (entry text, posts, checklist), docs/VIDEO_SCRIPT.md.
- Tools installed on this Mac this session: Emscripten 7.0.5 and CMake 4.5 (Homebrew).

## Open items

Waiting on Aswin:
1. Decide when to make the repository public (and whether to drop the private working files
   first; they are in the pushed history, so dropping them for good means rewriting it).
2. Then enable GitHub Pages (Settings > Pages > Source: GitHub Actions), re-run the `web demo`
   workflow, and check the demo on a laptop and a phone.
3. Record the video (`docs/VIDEO_SCRIPT.md`; optional live DeepSeek shot run locally).
4. Confirm the MIT licence, recheck the integrations directory and leaderboard for LVGL, publish
   the posts, submit on the Renderer track before **Dec 20, 11:59 PM PT** (Dec 21, 1:29 PM IST).

Not verified: Linux/WSL2 builds (CI runs them on each push: check the Actions tab), the Pages
workflow itself (needs a public repository), ESP-IDF and PlatformIO builds, any physical board, and a live model (mock only).

Competitive context (leaderboard, Dec 11): 27 Renderer entries, none on a microcontroller. The
strongest advertise "all 82 standard components" (openui-solid, gpui-openui; openui-godot 88) and
openui-qt "72/72 conformance fixtures"; none advertises a browser demo of its native renderer.

## Ideas if Aswin asks for more (not started)

- A live-model shot for the video (local only, his key, standard-library prompt).
- Native scatter charts (lv_chart SCATTER), a collapsible Accordion, Modal as an overlay, a
  calendar for DatePicker (`LV_USE_CALENDAR`).
- A streaming timeline in the simulator (when each widget appeared and became usable).
- `make help` lists every target; `make check` takes about 5 s when everything is built.
