# The promo video, generated

`node video/render.mjs` makes `build-video/openui-lvgl-promo.mp4` (under a minute, 1920×1080, 30 fps; the rules ask for a demo video "of about a minute")
from the code in this folder. Nothing in it is screen-recorded or drawn by hand:

1. **Device shots** ([capture-device.mjs](capture-device.mjs)): the native simulator runs on a manual
   clock at exactly 30 frames a second while the gateway streams a program and a script presses
   keys, unplugs and replugs the gateway. Every frame is a real LVGL frame (`!snap`), saved with
   what had arrived, the keys pressed and the firmware's state. The games are played the same
   way: tic-tac-toe by pointer taps on its cells, Stackfall by a small greedy player pressing the
   pad's arrow keys (each press goes through the program's Mutation; the engine's clock is video
   time, and the seed is one where the player clears a row with its fourth or fifth piece).
2. **ESP32-S3 shot**: frames from the ESP32-S3 firmware in Espressif's QEMU, saved by
   `tools/esp32-qemu.mjs --frames` (see [examples/esp32s3-qemu](../examples/esp32s3-qemu)).
3. **Narration, music, effects** ([audio.mjs](audio.mjs)): ElevenLabs text-to-speech (with
   per-character timings, used for the subtitles), music and sound effects. Cached in
   `build-video/audio` by request, so a re-render costs nothing until the script changes.
4. **Timeline** ([timeline.mjs](timeline.mjs)): scenes are laid out from the narration's real
   lengths and the footage; the picture and the sound mix both read it.
5. **Stage** ([stage.html](stage.html), [stage.js](stage.js)): one page that draws the whole video
   as a function of time. [render.mjs](render.mjs) drives headless Chrome over the DevTools
   protocol (a fresh temporary profile), pipes every frame into ffmpeg, then mixes the
   narration, a ducked music bed and the effects, normalised to -14 LUFS.

The words are in [script.mjs](script.mjs). The numbers on screen are read from the measured
reports (`reports/conformance.json`, `build/cm4/size.json`, `reports/esp32s3-qemu.json`,
`COVERAGE.md`), never typed in.

## Run it

Needs Google Chrome, ffmpeg and, for sound, an ElevenLabs API key in `.env` at the repository
root (`ELEVENLABS_API_KEY=...`; git ignores the file). Without a key the video renders silent.

    node video/capture-device.mjs                  # device shots (about 20 s)
    node video/render.mjs --stills 3,20,45         # PNG stills for review
    node video/render.mjs                          # the video (about 2 minutes)
    node video/render.mjs --remix                  # sound only, keeping the picture

`ELEVENLABS_VOICE` picks another voice by name or id; `ELEVENLABS_MODEL` another model.
