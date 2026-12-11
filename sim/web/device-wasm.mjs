// The device in a browser: the same C renderer, LVGL build and simulator front end
// (sim/oui_sim.c) compiled to WebAssembly by `make web`, behind the same driver
// as the native process (host/sim-driver.mjs). Real time: LVGL runs every 5 ms.
import { createSimDriver } from "../../host/sim-driver.mjs";

/**
 * @param {object} o
 * @param {number} o.width @param {number} o.height @param {number} [o.nodes]
 * @param {(f: {x:number,y:number,w:number,h:number,data:string}) => void} [o.onFrame]
 * @param {string} [o.moduleUrl] the Emscripten loader (oui-sim.mjs)
 */
export async function loadWasmDevice(o) {
  const { default: createModule } = await import(o.moduleUrl ?? "./oui-sim.mjs");
  // Device output is collected during a call into the module and delivered afterwards,
  // asynchronously, as a serial link would: the gateway answers some lines at once (the
  // renderer rightly refuses a feed that re-enters it), and it records a batch as in
  // flight only after sending it, so an ACK must not arrive during the send.
  const outbox = [];
  const inbox = [];
  let busy = false;
  let delivering = false;
  let driver = null;
  const module = await createModule({
    print: (line) => outbox.push(line + "\n"),
    printErr: (line) => console.warn("device:", line),
  });

  function deliver() {
    delivering = false;
    while (outbox.length && driver) driver.stdout(outbox.shift());
  }

  function pump() {
    if (busy) return;
    busy = true;
    try {
      while (inbox.length) inbox.shift()();
    } finally {
      busy = false;
    }
    if (outbox.length && !delivering) {
      delivering = true;
      queueMicrotask(deliver);
    }
  }

  const encoder = new TextEncoder();
  const feed = (text) => {
    const bytes = encoder.encode(text);
    const ptr = module._malloc(bytes.length);
    module.HEAPU8.set(bytes, ptr);
    module._sim_input(ptr, bytes.length);
    module._free(ptr);
  };

  let stop;
  const exited = new Promise((resolve) => (stop = resolve));
  let timer = null;
  driver = createSimDriver(
    {
      write: (text) => {
        inbox.push(() => feed(text));
        pump();
      },
      end: () => {
        clearInterval(timer);
        stop({ code: 0, signal: null });
      },
      exited,
    },
    o,
  );

  const rc = module._sim_start(o.width, o.height, o.nodes ?? 128);
  if (rc) throw new Error(`the device did not start (${rc})`);
  pump();
  timer = setInterval(() => {
    inbox.push(() => module._sim_step());
    pump();
  }, 5);
  return { transport: driver.transport, sim: driver.sim, module };
}
