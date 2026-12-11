// The host side of the recording-timer example: the tools its Query and
// Mutations call. A real deployment would talk to a recorder here; this one
// keeps its state in memory.
export function createRecorder() {
  const s = { state: "idle", startedAt: 0, takes: [] };
  const elapsed = () => (s.state === "recording" ? Math.round((Date.now() - s.startedAt) / 100) / 10 : 0);
  return {
    state: s,
    reset() {
      s.state = "idle";
      s.startedAt = 0;
      s.takes = [];
    },
    tools: {
      recorder_status: async () => ({ state: s.state, elapsed: elapsed(), takes: s.takes.length }),
      recorder_start: async () => {
        if (s.state !== "recording") {
          s.state = "recording";
          s.startedAt = Date.now();
        }
        return { ok: true };
      },
      recorder_stop: async () => {
        s.state = "idle";
        return { ok: true };
      },
      recorder_save: async ({ name }) => {
        s.takes.push(String(name));
        return { saved: String(name), takes: s.takes.length };
      },
    },
  };
}
