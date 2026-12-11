# The original proof

The flat-stack framebuffer proof this project started from, kept unchanged for its history: a Node script maps one flat `Stack` of `TextContent` and `Slider` to a private line protocol, and `panel.c` draws them with LVGL. It verified that a native Right key moves a slider from 40 to 41 before a late label arrives.

    make proof

The renderer that replaced it lives in `src/`, `host/` and `sim/`; see the top-level README.
