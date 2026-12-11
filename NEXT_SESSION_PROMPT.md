# Next session: OpenUI for LVGL (Burn The Chat, Best Renderer)

You are continuing work for Aswin Vinod in `/Users/aswinvinod/Projects/openui-lvgl`.
Read `CLAUDE.md` first: its rules are binding. Above all, **keep development private**.
Do not publish, post, push, create a public repo or submit anything. Aswin does that.

## State at handoff (2026-12-11, verified)

The build is complete. `make check` passed again at handoff:

- Official OpenUI 1.0 conformance: L1 59/59, L1N 58/58, L2 12/12, 0 crashes
- C device tests: 104/104, plain and with ASan/UBSan
- JS tests: 25/25
- Fuzzing: 20k iterations under ASan, clean

Measured numbers live in `reports/BENCHMARKS.md`, `reports/bench.json`, `COVERAGE.md`
and `docs/HARDWARE.md`. The README results table quotes them. Do not invent numbers.
Re-run `make bench` / `make conformance` if code changes.

Git: with Aswin's yes in chat (2026-12-11), the folder is a local git repository on branch
`main`, with one commit holding the whole project (223 files, about 610 KiB). There is **no
remote and nothing has been pushed**. Do not add a remote, push or publish: Aswin does that.
Commit further work locally only when Aswin asks. `.gitignore` excludes the build folders,
`node_modules/`, and the LVGL tarball and sources that `make deps` downloads.
Before the public release, Aswin may want to leave out the private working files
(`CLAUDE.md`, `NEXT_SESSION_PROMPT.md`, `01_HACKATHON_BRIEF.md`, `RENDERER_BRIEF.md`).

No simulator or preview server is running. Start one with `make sim` or the Browser pane's
`simulator` config in `.claude/launch.json`.

## Where things are

- `include/openui_lvgl.h`, `src/`: C device library (reconciler, 16 native widget kinds)
- `host/`: Node gateway (runs `@openuidev/lang-core` 1.3.0, diffs the tree, sends protocol lines)
- `sim/`: headless/realtime LVGL simulator (`oui_sim.c`) plus browser UI (`server.mjs`, `web/`)
- `examples/`: `studio-light` (primary demo, plus `edit.oui`), `recording-timer` (second
  program: query, mutations, form validation), `device_host.c` (example firmware glue)
- `conformance/`: runner and the vendored upstream fixtures (pinned commit in its README)
- `test/`: C tests, fuzzer, JS tests
- `PROTOCOL.md`: wire protocol. `docs/HARDWARE.md`: simulator vs hardware table and porting
  checklist. `docs/SUBMISSION.md`: entry text, post drafts, checklist.
  `docs/VIDEO_SCRIPT.md`: 60 s shot list.
- `proof/`: the original starter baseline (`make proof`, slider 40→41)

## Open items

Only Aswin can do these (all recorded in `docs/SUBMISSION.md` "Before saving the entry"):

1. Run on a physical board (biggest credibility gap; plan in `docs/HARDWARE.md`)
2. Record the video
3. Confirm the MIT licence in `LICENSE`
4. Create the public repo and release, recheck that LVGL is still absent from the
   integrations directory and leaderboard, and publish the posts
5. Submit on the Renderer track before **Dec 20, 11:59 PM PT** (Dec 21, 1:29 PM IST)

Re-checked in a later session the same day: `make check` and `make proof` passed again, no
source has changed since the `make bench` run, and the README numbers match `reports/`. Aswin then
said yes to git (see above).

Not yet verified: Linux/WSL2 (only macOS arm64 has run it; this Mac has no Docker or other Linux
VM to test in; `.github/workflows/ci.yml` will run on Ubuntu once pushed) and a live model endpoint (`host/model.mjs` is tested against a local
mock only).

## Useful if Aswin asks for more

- A board port: follow the porting checklist in `docs/HARDWARE.md`; keep the claims in
  `docs/SUBMISSION.md` "Claims to keep accurate" true.
- Keep the README, HARDWARE.md and SUBMISSION.md numbers in step with `reports/`.
- `make help` lists every target. `make check` runs in about 4 s when everything is built,
  and about 26 s from a clean copy after `make deps`.
