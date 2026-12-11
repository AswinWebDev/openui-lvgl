// Optional live model adapter: stream an OpenAI-compatible chat completion
// (OpenAI, Nebius Token Factory, OpenRouter, a local Ollama or vLLM server, ...)
// and yield the text deltas, ready for gateway.push(). The saved replays, the
// tests and the demo never need it.
//
//   OPENUI_LVGL_MODEL_URL=https://api.example.com/v1  OPENUI_LVGL_MODEL=model-id  OPENUI_LVGL_API_KEY=...

/** Read the model configuration from the environment, or null if it is not set. */
export function modelConfigFromEnv(env = process.env) {
  const baseURL = env.OPENUI_LVGL_MODEL_URL;
  const model = env.OPENUI_LVGL_MODEL;
  if (!baseURL || !model) return null;
  return { baseURL, model, apiKey: env.OPENUI_LVGL_API_KEY ?? "" };
}

/**
 * Stream a completion. Yields text deltas as they arrive.
 * @param {{ baseURL: string, model: string, apiKey?: string, system: string, user: string,
 *           signal?: AbortSignal, temperature?: number, fetch?: typeof fetch }} o
 */
export async function* streamCompletion(o) {
  const doFetch = o.fetch ?? fetch;
  const res = await doFetch(o.baseURL.replace(/\/$/, "") + "/chat/completions", {
    method: "POST",
    signal: o.signal,
    headers: {
      "content-type": "application/json",
      accept: "text/event-stream",
      ...(o.apiKey ? { authorization: `Bearer ${o.apiKey}` } : {}),
    },
    body: JSON.stringify({
      model: o.model,
      stream: true,
      temperature: o.temperature ?? 0.2,
      messages: [
        { role: "system", content: o.system },
        { role: "user", content: o.user },
      ],
    }),
  });
  if (!res.ok || !res.body) throw new Error(`model request failed: HTTP ${res.status}`);
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).replace(/\r$/, "");
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      let msg;
      try {
        msg = JSON.parse(data);
      } catch {
        continue; // keep-alive or a partial vendor extension
      }
      if (msg.error) throw new Error(`model error: ${msg.error.message ?? JSON.stringify(msg.error)}`);
      const delta = msg.choices?.[0]?.delta?.content;
      if (typeof delta === "string" && delta) yield delta;
    }
  }
}
