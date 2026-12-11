// openui-lvgl: stream OpenUI Lang to native LVGL widgets.
//
//   import { createGateway, lvglLibrary, spawnSimulator } from "openui-lvgl";
export { createGateway, Gateway } from "./gateway.mjs";
export { lvglLibrary, lvglPrompt } from "./library.mjs";
export { standardLibrary, standardPrompt, detectLibrary, LIBRARIES } from "./standard/index.mjs";
export { fitText } from "./glyphs.mjs";
export { lvgl, part, vnode, toText, DEVICE } from "./native.mjs";
export { spawnSimulator, SIM_BINARY } from "./sim.mjs";
export { lineTransport } from "./transport.mjs";
export { chunkers, replay } from "./replay.mjs";
export { decodeDeviceLine, encodeOp, quote, PROTOCOL_VERSION } from "./protocol.mjs";
