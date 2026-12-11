# One-minute demo script

Record the simulator (`make sim`, browser full screen, about 1440 px wide so the source, the device and the log sit side by side). Settings before recording: program **Studio light**, chunking **one character**, speed **60 chars/s**. Keep the mouse visible. Captions are on-screen text; the voice-over is optional and fits in the time.

| Time | On screen | Action | Caption / voice-over |
| --- | --- | --- | --- |
| 0:00–0:05 | Empty device screen, source panel empty, badge "idle" | — | "OpenUI for LVGL: OpenUI Lang, rendered as native LVGL widgets on a microcontroller screen." |
| 0:05–0:15 | Source streams in, one character at a time; badge "REPLAY · throttled 60 chars/s" | Press **Stream** | "A throttled replay of a model's answer. Text appears as it streams; each control appears when its statement is complete." |
| 0:15–0:25 | The brightness slider appears; the lamp on the left is the firmware's output | Click the screen, press **→** five times, then turn the wheel | "I can use the slider before the answer finishes. The lamp is driven by a callback on the device." |
| 0:25–0:33 | The colour-temperature slider, the switch and the Scenes card arrive below | Keep pressing **→** | "New widgets arrive around it. Same widget, same focus, same value." |
| 0:33–0:41 | — | Press **Unplug gateway**, press **←** a few times, then **Replug** | "Unplug the gateway: the panel keeps driving the light. Replug: nothing I did is lost." |
| 0:41–0:47 | Fill-light card merges in | Press **Apply edit** | "Edit mode merges a patch; existing controls keep their state." |
| 0:47–0:55 | Recording timer streams; press Start; REC tag and elapsed time; press Save with an empty name, then type one | Choose **Recording timer**, **Stream**, click **Start**, **Save take**, type, **Save take** | "A different program, the same renderer: polling queries, mutations and form validation." |
| 0:55–1:00 | Terminal: `make check` summary, or the COVERAGE.md table | — | "All OpenUI 1.0 fixtures pass, including clicks and typing replayed as native input. Simulator tested; a board is next." |

Do not show or say that it runs on a physical board, or that a live model was used, unless that has been done and recorded.
