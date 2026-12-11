# One-minute demo script

Record the simulator (`make sim`, or the browser demo from `make web-serve` or its public link; browser full screen, about 1440 px wide so the source, the device and the log sit side by side). Settings before recording: program **Studio light**, chunking **one character**, speed **60 chars/s**. Keep the mouse visible. Captions are on-screen text; the voice-over is optional and fits in the time.

| Time | On screen | Action | Caption / voice-over |
| --- | --- | --- | --- |
| 0:00–0:05 | Empty device screen, source panel empty, badge "idle" | — | "OpenUI for LVGL: OpenUI Lang, rendered as native LVGL widgets on a microcontroller screen." |
| 0:05–0:15 | Source streams in, one character at a time; badge "REPLAY · throttled 60 chars/s" | Press **Stream** | "A throttled replay of a model's answer. Text appears as it streams; each control appears when its statement is complete." |
| 0:15–0:25 | The brightness slider appears; the lamp on the left is the firmware's output | Click the screen, press **→** five times, then turn the wheel | "I can use the slider before the answer finishes. The lamp is driven by a callback on the device." |
| 0:25–0:33 | The colour-temperature slider, the switch and the Scenes card arrive below | Keep pressing **→** | "New widgets arrive around it. Same widget, same focus, same value." |
| 0:33–0:41 | — | Press **Unplug gateway**, press **←** a few times, then **Replug** | "Unplug the gateway: the panel keeps driving the light. Replug: nothing I did is lost." |
| 0:41–0:47 | Fill-light card merges in | Press **Apply edit** | "Edit mode merges a patch; existing controls keep their state." |
| 0:47–0:55 | Greenhouse streams: title, tabs, a two-series line chart, the fan slider, vent switches; then the Watering tab shows a native table | Choose **Greenhouse (standard library)**, chunking **irregular**, speed 200, **Stream**; click the **Watering** tab on the device | "The standard OpenUI component library, all 82 components: charts, tables and tabs, drawn with LVGL's own widgets. Tabs switch on the device." |
| 0:55–1:00 | End card: the live demo link over the browser demo, then the `make check` summary | — | "All OpenUI 1.0 fixtures pass, including clicks and typing replayed as native input. Try it yourself: this runs in your browser, link below." |

Optional, if time allows (a 75-second cut): before the greenhouse, show the **Recording timer** (Start, REC, Save with an empty name, type a name, Save) for queries, mutations and form validation.

Optional live model shot: start the simulator with your own key (`OPENUI_LVGL_MODEL_URL=https://api.deepseek.com/v1 OPENUI_LVGL_MODEL=deepseek-chat OPENUI_LVGL_API_KEY=... make sim`), choose **Standard OpenUI** next to the prompt box and ask for, say, "a greenhouse panel with fan speed, a temperature chart and a watering schedule". Use this shot only if it was recorded live, and caption it "live model" only then. Never show the key on screen.

Do not show or say that it runs on a physical board, or that a live model was used, unless that has been done and recorded.
