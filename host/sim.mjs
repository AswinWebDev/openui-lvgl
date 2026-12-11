// Spawn the native device simulator (build/oui-sim) and talk to it: protocol
// lines go through `transport` (hand it to createGateway), simulator commands
// (time, pointer, keys, encoder, dumps, snapshots) through the returned `sim`.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createSimDriver } from "./sim-driver.mjs";

export const SIM_BINARY = fileURLToPath(new URL("../build/oui-sim", import.meta.url));

/**
 * @param {object} [o]
 * @param {number} [o.width] @param {number} [o.height] @param {number} [o.nodes]
 * @param {boolean} [o.realtime] LVGL time follows the wall clock (interactive use)
 * @param {boolean} [o.keyboard] on-screen keyboard for text inputs
 * @param {(f: {x:number,y:number,w:number,h:number,data:string}) => void} [o.onFrame] dirty rectangles, RGB565 base64
 * @param {(text: string) => void} [o.onStderr]
 */
export function spawnSimulator(o = {}) {
  const binary = o.binary ?? SIM_BINARY;
  if (!existsSync(binary)) throw new Error(`${binary} not found: run make`);
  const args = [];
  if (o.width) args.push("--width", String(o.width));
  if (o.height) args.push("--height", String(o.height));
  if (o.nodes) args.push("--nodes", String(o.nodes));
  if (o.realtime) args.push("--realtime");
  if (o.keyboard) args.push("--keyboard");
  const child = spawn(binary, args, { stdio: ["pipe", "pipe", "pipe"] });
  const exited = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
  child.stdin.on("error", () => {}); // a closed pipe surfaces through `exited`
  const driver = createSimDriver({ write: (t) => child.stdin.write(t), end: () => child.stdin.end(), exited }, o);
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", driver.stdout);
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (t) => (o.onStderr ? o.onStderr(t) : process.stderr.write(t)));
  return { transport: driver.transport, sim: Object.assign(driver.sim, { child }) };
}
