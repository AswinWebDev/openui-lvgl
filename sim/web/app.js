// Browser side of the simulator: draws the device's RGB565 frames, shows the
// streamed source, and forwards pointer, keyboard and encoder input.
const $ = (id) => document.getElementById(id);
const canvas = $("screen");
const ctx = canvas.getContext("2d");
let W = 480, H = 320;
let source = { text: "", sent: 0, state: "idle", program: null };
let programs = [];

// The page talks to a backend: the Node simulator server (events over SSE, commands
// over POST) or, in the static web demo, a session running in this page with the
// device compiled to WebAssembly (sim/web/local.mjs sets window.ouiBackend).
const backend =
  window.ouiBackend ??
  (() => {
    const events = new EventSource("/events");
    return {
      addEventListener: (type, cb) => events.addEventListener(type, cb),
      post: (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    };
  })();
const post = (path, body) => backend.post(path, body);
// Input goes out one request at a time, so the device sees presses, moves and
// releases in the order they happened (parallel requests can overtake each other).
let inputChain = Promise.resolve();
const input = (m) => (inputChain = inputChain.then(() => post("/input", m)).catch(() => {}));
const control = (m) => post("/control", m);

// ─── Frames ───

function drawFrame({ x, y, w, h, data }) {
  const bin = atob(data);
  const img = ctx.createImageData(w, h);
  const px = img.data;
  for (let i = 0, j = 0; i + 1 < bin.length; i += 2, j += 4) {
    const p = bin.charCodeAt(i) | (bin.charCodeAt(i + 1) << 8);
    px[j] = ((p >> 11) & 31) * 255 / 31;
    px[j + 1] = ((p >> 5) & 63) * 255 / 63;
    px[j + 2] = (p & 31) * 255 / 31;
    px[j + 3] = 255;
  }
  ctx.putImageData(img, x, y);
}

// ─── Source view ───

const esc = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);

function renderSource() {
  const { text, sent, state, kind } = source;
  const got = text.slice(0, sent);
  // The statement still being written: from the last line start at column 0 that begins a statement.
  let pendingAt = got.length;
  if (state === "streaming") {
    const m = [...got.matchAll(/(^|\n)(\$?[A-Za-z_]\w*\s*=)/g)].pop();
    if (m) pendingAt = m.index + m[1].length;
  }
  const rest = kind === "replay" ? text.slice(sent) : "";
  $("source").innerHTML =
    `<span class="got">${esc(got.slice(0, pendingAt))}</span><span class="pending">${esc(got.slice(pendingAt))}</span>` +
    (state === "streaming" ? '<span class="caret"></span>' : "") +
    `<span class="rest">${esc(rest)}</span>`;
  const lib = source.library === "standard" ? "standard OpenUI library" : "LVGL panel library";
  $("sourceStat").textContent = text ? `${lib} · ${sent} / ${text.length} chars` : "";
  const fb = $("feedBadge");
  const label = { idle: "idle", streaming: kind === "model" ? "LIVE MODEL · streaming" : `REPLAY · throttled ${source.cps} chars/s`, done: "stream ended", cancelled: "feed cut", edited: "edited (merge)" };
  fb.textContent = label[state] ?? state;
  fb.className = "badge" + (state === "streaming" ? " live" : state === "cancelled" ? " bad" : "");
  const lb = $("linkBadge");
  lb.textContent = source.unplugged ? "gateway unplugged" : "gateway linked";
  lb.className = "badge " + (source.unplugged ? "bad" : "ok");
  $("unplug").textContent = source.unplugged ? "⏏ Replug gateway" : "⏏ Unplug gateway";
  $("unplug").title = source.unplugged
    ? "Reconnect the gateway: the device reports its values, then receives what it missed"
    : "Drop the gateway link; the device keeps running";
  $("unplug").classList.toggle("on", !!source.unplugged);
  $("cut").disabled = state !== "streaming";
  $("edit").disabled = !source.edit || state === "streaming";
  const pre = $("source");
  const caret = pre.querySelector(".caret, .pending");
  if (caret && state === "streaming") caret.scrollIntoView({ block: "nearest" });
}

// ─── Logs ───

function logEntry(el, type, body) {
  const div = document.createElement("div");
  div.className = "entry";
  div.innerHTML = `<span class="type">${esc(type)}</span> <span class="dim">${new Date().toLocaleTimeString()}</span>`;
  if (body !== undefined) {
    const pre = document.createElement("pre");
    pre.textContent = typeof body === "string" ? body : JSON.stringify(body, null, 1);
    div.appendChild(pre);
  }
  el.prepend(div);
  while (el.childNodes.length > 200) el.lastChild.remove();
}

function appendWire(entries) {
  const el = $("wire");
  const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 20;
  const frag = document.createDocumentFragment();
  for (const w of entries) {
    const d = document.createElement("div");
    d.className = w.dir;
    d.textContent = (w.dir === "out" ? "→ " : "← ") + w.line;
    frag.appendChild(d);
  }
  el.appendChild(frag);
  while (el.childNodes.length > 1500) el.firstChild.remove();
  if (atBottom) el.scrollTop = el.scrollHeight;
}

function renderMetrics(m) {
  const g = m.gateway, d = m.device, h = m.host;
  const kb = (b) => (b / 1024).toFixed(1) + " KiB";
  const ms = (v) => (v == null ? "—" : v.toFixed ? v.toFixed(0) + " ms" : v + " ms");
  const cells = [
    [ms(g.firstWidgetMs), "first widget after stream start"],
    [ms(g.firstInteractiveMs), "first usable control"],
    [`${g.ops} / ${kb(g.bytes)}`, "ops / bytes sent"],
    [`${d.nodes} / ${d.peak_nodes}`, "widgets now / peak"],
    [`${kb(d.heap_used)} / ${kb(d.heap_max)}`, `LVGL heap now / peak (of ${kb(d.heap_pool ?? d.heap_total)} pool)`],
    [m.inputToEventMs == null ? "—" : m.inputToEventMs + " ms", "last input → device event"],
    [`${h.brightness}% · ${h.kelvin} K`, h.power ? "key light (firmware state)" : "key light OFF"],
    [`${d.events} / ${d.rejected}`, "device events / rejected ops"],
  ];
  $("metrics").innerHTML = cells.map(([v, l]) => `<div class="metric"><b>${esc(String(v))}</b><span>${esc(l)}</span></div>`).join("");
}

// ─── Events from the server ───

const es = backend;
es.addEventListener("init", (e) => {
  const m = JSON.parse(e.data);
  W = m.screen.w;
  H = m.screen.h;
  canvas.width = W;
  canvas.height = H;
  programs = m.programs;
  const groups = [...new Set(programs.map((p) => p.group ?? "Programs"))];
  $("program").innerHTML =
    groups
      .map((g) => `<optgroup label="${esc(g)}">${programs.filter((p) => (p.group ?? "Programs") === g).map((p) => `<option value="${esc(p.id)}">${esc(p.title)}</option>`).join("")}</optgroup>`)
      .join("") + '<optgroup label="Your own"><option value="custom">Your own program…</option></optgroup>';
  showEditor();
  $("modelBox").classList.toggle("hidden", !m.model);
  $("deviceBadge").textContent = m.device ? `LVGL device ${W}×${H} · ${m.device.nodes} nodes · protocol v${m.device.version}` : "device";
});
es.addEventListener("frame", (e) => drawFrame(JSON.parse(e.data)));
es.addEventListener("source", (e) => {
  Object.assign(source, JSON.parse(e.data));
  renderSource();
  showEditor();
});
es.addEventListener("metrics", (e) => renderMetrics(JSON.parse(e.data)));
es.addEventListener("wire", (e) => appendWire(JSON.parse(e.data)));
es.addEventListener("action", (e) => {
  const a = JSON.parse(e.data);
  logEntry($("events"), a.type, { message: a.humanFriendlyMessage, params: a.params, formName: a.formName, formState: a.formState });
});
let errorsShown = false;
es.addEventListener("errors", (e) => {
  const list = JSON.parse(e.data);
  if (list.length) logEntry($("errors"), `${list.length} OpenUI error(s)`, list.map((x) => `${x.code} ${x.statementId ?? ""}: ${x.message}`).join("\n"));
  else if (errorsShown) logEntry($("errors"), "errors cleared");
  errorsShown = list.length > 0;
});
es.addEventListener("log", (e) => {
  const l = JSON.parse(e.data);
  logEntry($("errors"), l.level, l.text);
});

// ─── Controls ───

$("cps").addEventListener("input", () => ($("cpsLabel").textContent = $("cps").value));
// "Your own program": an editor in place of the source view until the stream starts.
const custom = () => $("program").value === "custom";
function showEditor() {
  const editing = custom() && source.state !== "streaming";
  $("custom").classList.toggle("hidden", !editing);
  $("source").classList.toggle("hidden", editing);
}
$("program").addEventListener("change", () => {
  showEditor();
  if (custom()) $("custom").focus();
});
$("play").onclick = () => {
  const m = { cmd: "play", program: $("program").value, mode: $("mode").value, cps: Number($("cps").value) };
  if (custom()) {
    if (!$("custom").value.trim()) return $("custom").focus();
    m.text = $("custom").value;
  }
  control(m);
  canvas.focus();
};
$("cut").onclick = () => control({ cmd: "cut" });
$("unplug").onclick = () => control({ cmd: "unplug", on: !source.unplugged });
$("edit").onclick = () => control({ cmd: "edit" });
$("ask").onclick = () => control({ cmd: "ask", prompt: $("prompt").value, library: $("modelLib").value });
for (const t of document.querySelectorAll(".tab")) {
  t.onclick = () => {
    document.querySelectorAll(".tab, .log").forEach((x) => x.classList.remove("active"));
    t.classList.add("active");
    $(t.dataset.tab).classList.add("active");
  };
}

// ─── Input ───

function devicePoint(e) {
  const r = canvas.getBoundingClientRect();
  return { x: Math.round(((e.clientX - r.left) / r.width) * W), y: Math.round(((e.clientY - r.top) / r.height) * H) };
}
let pressed = false;
let moveQueued = null;
canvas.addEventListener("pointerdown", (e) => {
  canvas.focus();
  canvas.setPointerCapture(e.pointerId);
  pressed = true;
  input({ type: "ptr", ...devicePoint(e), pressed: true });
});
canvas.addEventListener("pointermove", (e) => {
  if (!pressed) return;
  const p = devicePoint(e);
  if (!moveQueued)
    requestAnimationFrame(() => {
      if (moveQueued) input({ type: "ptr", ...moveQueued, pressed: true });
      moveQueued = null;
    });
  moveQueued = p;
});
const release = (e) => {
  if (!pressed) return;
  pressed = false;
  moveQueued = null; // a move still waiting for its frame must not re-press after the release
  input({ type: "ptr", ...devicePoint(e), pressed: false });
};
canvas.addEventListener("pointerup", release);
canvas.addEventListener("pointercancel", release);

const KEYMAP = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", Enter: "enter", Escape: "esc", Backspace: "backspace", Delete: "del", Home: "home", End: "end" };
canvas.addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  let name = KEYMAP[e.key];
  if (e.key === "Tab") name = e.shiftKey ? "prev" : "next";
  if (name) input({ type: "key", name });
  else if (e.key.length === 1) input({ type: "text", text: e.key });
  else return;
  e.preventDefault();
});
// Pasted text goes to the focused text field as typed characters (the device's limits still apply).
canvas.addEventListener("paste", (e) => {
  const text = e.clipboardData?.getData("text/plain") ?? "";
  for (let i = 0; i < text.length; i += 64) input({ type: "text", text: text.slice(i, i + 64) });
  e.preventDefault();
});
let wheelAcc = 0;
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  wheelAcc += e.deltaY;
  const steps = Math.trunc(wheelAcc / 40);
  if (steps) {
    wheelAcc -= steps * 40;
    input({ type: "enc", diff: Math.max(-8, Math.min(8, steps)) });
  }
}, { passive: false });
canvas.addEventListener("auxclick", (e) => e.button === 1 && e.preventDefault());
for (const b of document.querySelectorAll("[data-enc]")) b.onclick = () => input({ type: "enc", diff: Number(b.dataset.enc) });
$("encPush").onpointerdown = () => input({ type: "encbtn", pressed: true });
$("encPush").onpointerup = () => input({ type: "encbtn", pressed: false });
