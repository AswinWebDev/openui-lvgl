import { readFileSync } from "node:fs";
import { createGateway } from "../host/gateway.mjs";
import { spawnSimulator } from "../host/sim.mjs";

process.env.OPENUI_TELEMETRY_DISABLED = "1";

export const program = (name) => readFileSync(new URL(`../examples/${name}/program.oui`, import.meta.url), "utf8");

/** A gateway connected to a fresh native simulator. */
export async function device(options = {}) {
  const { simOptions, ...gwOptions } = options;
  const { transport, sim } = spawnSimulator(simOptions);
  const actions = [];
  const deviceErrors = [];
  const errors = [];
  const gw = createGateway({
    transport,
    onAction: (e) => actions.push(JSON.parse(JSON.stringify(e))),
    onDeviceError: (e) => deviceErrors.push(e),
    onError: (e) => errors.push(...e),
    ...gwOptions,
  });
  await gw.connect();
  const settle = async (rounds = 4) => {
    for (let i = 0; i < rounds; i++) {
      await new Promise((r) => setTimeout(r, 0));
      await gw.settled({ rounds: 1 });
      sim.tick(20);
      await sim.sync();
    }
    await gw.settled();
  };
  const close = async () => {
    gw.close(); // unmounts the runtime: stops query polling timers
    await sim.close();
  };
  return { gw, sim, actions, deviceErrors, errors, settle, close };
}

/** Find a node in a device dump by key. */
export function findNode(nodes, key) {
  for (const n of nodes ?? []) {
    if (n.key === key) return n;
    const f = findNode(n.children, key);
    if (f) return f;
  }
  return null;
}

/** Strip transient state for comparisons. */
export const stable = (nodes) =>
  nodes.map(({ focused: _f, children, ...rest }) => (children ? { ...rest, children: stable(children) } : rest));
