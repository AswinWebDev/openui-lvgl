# Next session: OpenUI for LVGL (Burn The Chat, Best Renderer)

You are continuing work for Aswin Vinod in `/Users/aswinvinod/Projects/openui-lvgl`.
Read `CLAUDE.md` first. The repository is now **public** at Aswin's request (see Git below):
commit locally only when he asks, and push only when he asks, each time. Never post or submit.
Aswin's goal: **first place** in the Renderer track. He has **no board** (said so on Dec 12).
Never put an API key in anything public (the web demo, the repo, the video).

## Secrets

`.env` (git-ignored, mode 600) holds Aswin's ElevenLabs key, `ELEVENLABS_API_KEY=...`, for the
promo video's narration, music and effects (`video/audio.mjs` reads it). Aswin was advised to
rotate it once the video is final. Never print it or copy it anywhere.
ElevenLabs account: pay-as-you-go, 10 000 credits; about 550 used by Dec 12. All generated audio is
cached in `build-video/audio`, so re-renders cost nothing unless `video/script.mjs` changes.

## Verified state (Dec 12, 2026, end of session)

- `make check`: conformance L1 59/59, L1N 58/58, L2 12/12, 0 crashes; C device tests 148/148 plain
  and under ASan/UBSan; JS tests 40/40 (incl. `test/demo.test.mjs`, 4 new, and the 2 WebAssembly
  tests); 20k fuzz iterations clean.
- `make cmake-check` passes; `make size`: 26 015 B Cortex-M4F code, 0 static RAM, 19 198 B reserved.
- `make web`: 1.6 MiB, 514 KiB WebAssembly; `test/wasm.test.mjs` 2/2.
- `make esp32` (ESP-IDF 5.5.6) and `make esp32-qemu`: the ESP32-S3 firmware builds, boots in
  Espressif's QEMU, handshakes over UART0, builds the studio panel (10 widgets, 0 rejected) and
  sends 4 key-press changes mid-stream. Renderer 18 224 B code + 1 265 B rodata, 0 B RAM; image
  541 360 B; peak LVGL heap 38 456 B. `reports/esp32s3-qemu.json`. Emulated: never claim timing.
- Linux CI (ubuntu-latest) was green on the first push (2954990).
- `make bench` was NOT re-run this session (the renderer is unchanged; the gateway only gained
  timeline bookkeeping). Re-run it before the release commit and re-check the README rows.

## What changed on Dec 12 (second session; committed and pushed at Aswin's request)

1. **Demo** (`sim/`, `host/`, `examples/device_host.*`): firmware profiles per program (`!profile
   studio|greenhouse|recorder|none`: key light; fan with spinning blades, vents, pump; REC light
   with take timer; bare full-width device for the standard examples); a "Try this" strip whose
   Stream button works on phones and whose result line (under the screen, so nothing shifts under
   the pointer) reports the device-checked outcome of a mid-stream change (`session.mjs`
   `verifyTrial`: `!focus` + `!dump`); a streaming timeline (dots at the share of the answer that
   had arrived; white marks for the user's mid-stream input); metrics as shares of the answer; the
   source view no longer scrolls the whole page on phones. Gateway: `gw.timeline()`,
   `stats().firstWidgetChars/firstInteractiveChars/chars`; NEW ops carry `label`/`name`.
2. **ESP32-S3** (`examples/esp32s3-qemu/`, `tools/esp32-qemu.mjs`, `make esp32`, `make esp32-qemu`).
   The bridge waits for the firmware's `!boot` line before HELLO: bytes arriving while QEMU's UART
   driver installs stall it. Local component key must be `openui-lvgl` (folder name).
3. **Video** (`video/`): `node video/render.mjs` → `build-video/openui-lvgl-promo.mp4`, 65.6 s,
   1080p30, voice "George" (eleven_multilingual_v2, speed 1.1), ElevenLabs music bed and 7 effects,
   -14.5 LUFS. `--stills t1,t2`, `--remix` (sound only). Sent to Aswin in chat on Dec 12.
4. `OUI_VERSION` 0.2.0 → 0.3.0 (matches the manifests). README screenshots re-rendered on each
   program's own firmware. Docs updated: README, HARDWARE, SUBMISSION, VIDEO_SCRIPT, the two new
   READMEs (`examples/esp32s3-qemu/`, `video/`).

## Machine setup (this Mac)

- ESP-IDF 5.5.6 at `~/esp/esp-idf-v5.5.6`, tools in `~/esp/.espressif` (xtensa-esp-elf,
  esp-rom-elfs, qemu-xtensa, Python 3.12 venv). To save disk, openocd, gdb, riscv32 and ulp tools
  were deleted, so the official `export.sh` refuses to run: use `. ~/esp/env-min.sh` instead.
- Homebrew added: ffmpeg 9.1, ninja, sdl2, libgcrypt, libslirp. Disk is tight (about 9 GiB free).
- Headless QEMU uses SDL's dummy driver (`--headless`); this QEMU build has no VNC.

## Git and GitHub

https://github.com/AswinWebDev/openui-lvgl is public; Pages serves https://aswinwebdev.github.io/openui-lvgl/.
On Dec 12 Aswin asked to commit and push the second session's work: it is on `main` and pushed
(`git log -1`); Pages redeploys the demo from `main`. The private working files
(`CLAUDE.md`, this note, the two briefs) are in the public history (Aswin chose to go public as is).

## Servers (Browser pane previews; the app may stop them)

`simulator` (port 8080) and `web-demo` (port 8090), both in `.claude/launch.json`. Restart the
simulator after changing `sim/`, `host/` or C code; run `make web` before reloading the web demo.

## Open items

Waiting on Aswin:
1. Watch the video; upload it (YouTube or Loom) and add the link to the README and SUBMISSION.
2. Rotate the ElevenLabs key when the video is final.
3. Tag a release, recheck the integrations directory and leaderboard, publish the posts, submit
   before **Dec 20, 11:59 PM PT** (Dec 21, 1:29 PM IST).

Not verified: a physical board, WSL2, PlatformIO, a live model (mock only).

Competitive context (leaderboard, Dec 12): 25 Renderer entries, none on a microcontroller (closest:
harmony-openui, HarmonyOS). LVGL is still absent from the integrations directory. Upstream
`spec/fixtures` on main still has exactly 59 cases, the set we pin.

## Ideas if Aswin asks for more (not started)

- A real board: an ESP32-S3 with a display; `examples/esp32s3-qemu/main/main.c` needs only its
  LCD driver and touch/encoder in place of the QEMU panel and serial keypad.
- A live-model shot for the video (local only, his key).
- Native scatter charts, a collapsible Accordion, Modal as an overlay, a DatePicker calendar.
