// Browser side of the simulator: draws the device's RGB565 frames, shows the
// streamed source, and forwards pointer, keyboard and encoder input.
const $ = (id) => document.getElementById(id);
const canvas = $("screen");
const ctx = canvas.getContext("2d");
let W = 480, H = 320;
let source = { text: "", sent: 0, state: "idle", program: null, stream: 0 };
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
  $("tlFill").style.width = text ? `${Math.min(100, (100 * sent) / text.length)}%` : "0";
  trialOnSource();
  $("edit").disabled = !source.edit || state === "streaming";
  // Keep the caret in view by scrolling the source box only: scrollIntoView would also
  // scroll the page, pulling a phone user away from the device screen mid-stream.
  const pre = $("source");
  const caret = pre.querySelector(".caret, .pending");
  if (caret && state === "streaming") {
    const c = caret.getBoundingClientRect();
    const b = pre.getBoundingClientRect();
    if (c.bottom > b.bottom) pre.scrollTop += c.bottom - b.bottom + 8;
    else if (c.top < b.top) pre.scrollTop -= b.top - c.top + 8;
  }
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

// Share of the answer that had arrived: the replay speed is a setting, this is not.
function share(chars) {
  const total = source.text.length;
  if (chars == null || !total) return "—";
  const p = (100 * chars) / total;
  return p < 1 ? "<1%" : `${Math.round(p)}%`;
}

function firmwareCell(h) {
  const mmss = (ms) => `${String(Math.floor(ms / 60000)).padStart(2, "0")}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
  switch (h.profile) {
    case "greenhouse": {
      const vents = [h.vent_north && "N", h.vent_roof && "R"].filter(Boolean).join("+") || "shut";
      return [`fan ${h.fan} · vents ${vents}`, h.pump ? "greenhouse firmware · watering" : "greenhouse firmware state"];
    }
    case "recorder":
      return [`${h.recording ? "REC" : "standby"} ${mmss(h.rec_ms)}`, h.tally ? "recorder firmware · tally on" : "recorder firmware state"];
    case "none":
      return ["bare device", "no firmware hooks · panel uses the whole screen"];
    default:
      return [`${h.brightness}% · ${h.kelvin} K`, h.power ? "key light (firmware state)" : "key light OFF"];
  }
}

function renderMetrics(m) {
  const g = m.gateway, d = m.device, h = m.host;
  const kb = (b) => (b / 1024).toFixed(1) + " KiB";
  const ms = (v) => (v == null ? "—" : v.toFixed ? v.toFixed(0) + " ms" : v + " ms");
  const when = (v) => (v == null ? "" : source.kind === "replay" && source.cps > 0 ? `${ms(v)} into a replay at ${source.cps} chars/s` : `${ms(v)} after the first token`);
  const cells = [
    [`${share(g.firstWidgetChars)} of the answer`, "first widget appeared", when(g.firstWidgetMs)],
    [`${share(g.firstInteractiveChars)} of the answer`, "first usable control", when(g.firstInteractiveMs)],
    [`${g.ops} / ${kb(g.bytes)}`, "ops / bytes sent"],
    [`${d.nodes} / ${d.peak_nodes}`, "widgets now / peak"],
    [`${kb(d.heap_used)} / ${kb(d.heap_max)}`, `LVGL heap now / peak (of ${kb(d.heap_pool ?? d.heap_total)} pool)`],
    [m.inputToEventMs == null ? "—" : m.inputToEventMs + " ms", "last input → device event"],
    firmwareCell(h),
    [`${d.events} / ${d.rejected}`, "device events / rejected ops"],
  ];
  $("metrics").innerHTML = cells
    .map(([v, l, sub]) => `<div class="metric"><b>${esc(String(v))}</b>${sub ? `<small>${esc(sub)}</small>` : ""}<span>${esc(l)}</span></div>`)
    .join("");
}

// ─── Streaming timeline ───

let timeline = null;
function renderTimeline() {
  const track = $("tlTrack");
  track.querySelectorAll(".tl-dot, .tl-mark").forEach((n) => n.remove());
  const t = timeline && timeline.stream === source.stream ? timeline : null;
  if (!t) return ($("tlSummary").textContent = "");
  const total = Math.max(1, source.text.length || t.total);
  const at = (chars) => Math.min(100, (100 * chars) / total);
  const stacks = new Map();
  const frag = document.createDocumentFragment();
  for (const w of t.items) {
    const x = at(w.chars);
    const bucket = Math.round(x * 1.5);
    const k = stacks.get(bucket) ?? 0;
    stacks.set(bucket, k + 1);
    const dot = document.createElement("div");
    dot.className = "tl-dot" + (w.usable ? " usable" : "");
    dot.style.left = `${x}%`;
    dot.style.bottom = `${5 + (k % 4) * 10}px`;
    dot.title = `${w.label ? `"${w.label}" ` : ""}${w.kind}: appeared at ${share(w.chars)} of the answer (${(w.ms / 1000).toFixed(2)} s)`;
    frag.appendChild(dot);
  }
  // Inputs within 3% of each other share one mark (a drag sends several changes).
  const marks = [];
  for (const i of t.inputs) {
    const x = at(i.chars);
    const last = marks[marks.length - 1];
    if (last && x - last.x < 3) last.items.push(i);
    else marks.push({ x, items: [i] });
  }
  for (const m of marks) {
    const mark = document.createElement("div");
    mark.className = "tl-mark";
    mark.style.left = `${m.x}%`;
    mark.title = m.items.map((i) => `you ${i.event === "click" ? "pressed" : "changed"} ${i.label || "a control"} at ${share(i.chars)} of the answer`).join("\n");
    frag.appendChild(mark);
  }
  track.appendChild(frag);
  const usable = t.items.find((w) => w.usable);
  $("tlSummary").textContent = [
    `${t.items.length} widget${t.items.length === 1 ? "" : "s"}`,
    usable ? `first usable at ${share(usable.chars)}` : null,
    t.inputs.length ? `${t.inputs.length} input${t.inputs.length === 1 ? "" : "s"} mid-stream` : null,
  ].filter(Boolean).join(" · ");
}

// ─── Try this ───

let trial = { stream: null, adjusted: false, verified: false };
function steps(states) {
  ["t1", "t2", "t3"].forEach((id, i) => ($(id).className = states[i] ?? ""));
}
function trialResult(text, cls = "") {
  $("trialResult").textContent = text;
  $("trialResult").className = "trial-result " + cls;
}
function trialOnSource() {
  if (source.stream !== trial.stream && source.state === "streaming") {
    trial = { stream: source.stream, adjusted: false, verified: false };
    steps(["done", "active", ""]);
    trialResult("");
  }
  if (source.stream !== trial.stream || trial.adjusted) return;
  if (source.state === "done" || source.state === "cancelled") {
    steps(["done", "active", ""]);
    const controls = timeline?.stream === source.stream && timeline.items.some((w) => w.usable);
    trialResult(
      controls || !timeline
        ? "Finished before you changed a control: press ▶ Stream again and change one while it arrives (slower speed = more time)."
        : "This one only displays data: pick Studio light, Greenhouse or Form with validation to try it.",
      "hint",
    );
  }
}
function trialEvent(t) {
  if (t.stream !== source.stream) return;
  if (t.step === "adjusted") {
    trial.adjusted = true;
    steps(["done", "done", "active"]);
    trialResult(`You changed “${t.label}” at ${share(t.chars)} of the answer. The rest is still arriving: watch it stay put…`);
  } else if (t.step === "verified") {
    trial.verified = true;
    const more = `${t.widgetsAfter} more widget${t.widgetsAfter === 1 ? "" : "s"} arrived`;
    if (t.keptValue && t.keptFocus) {
      steps(["done", "done", "done"]);
      trialResult(`✓ “${t.label}” kept your value (${t.shown}) and its focus while ${more}. Checked on the device at the end.`, "ok");
    } else if (t.keptValue && t.movedFocus) {
      steps(["done", "done", "done"]);
      trialResult(`✓ “${t.label}” kept your value (${t.shown}) while ${more} (you moved the focus yourself).`, "ok");
    } else {
      steps(["done", "done", "failed"]);
      trialResult(`“${t.label}”: value ${t.keptValue ? "kept" : `now ${t.shown}`}, focus ${t.keptFocus ? "kept" : "moved"}. ${more}.`, "bad");
    }
  }
}
steps(["active", "", ""]);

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
  const prev = source.stream;
  Object.assign(source, JSON.parse(e.data));
  if (source.stream !== prev) renderTimeline();
  renderSource();
  showEditor();
});
es.addEventListener("metrics", (e) => renderMetrics(JSON.parse(e.data)));
es.addEventListener("timeline", (e) => {
  timeline = JSON.parse(e.data);
  renderTimeline();
  trialOnSource(); // the hint after a finished stream depends on whether any control appeared
});
es.addEventListener("trial", (e) => trialEvent(JSON.parse(e.data)));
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
$("play2").onclick = () => $("play").click();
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
