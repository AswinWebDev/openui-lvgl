// The gateway <-> device line protocol (PROTOCOL.md): encoding operations and
// decoding what the device sends back. Pure functions, no I/O.

export const PROTOCOL_VERSION = 1;

const encoder = new TextEncoder();

/** UTF-8 byte length of a string. */
export const byteLength = (s) => encoder.encode(s).length;

/** Cut a string to at most `max` UTF-8 bytes on a character boundary, marking the cut with an ellipsis. */
export function truncateUtf8(s, max, ellipsis = "…") {
  if (byteLength(s) <= max) return s;
  const mark = byteLength(ellipsis);
  let out = "";
  let used = 0;
  for (const ch of s) {
    const n = byteLength(ch);
    if (used + n + mark > max) break;
    out += ch;
    used += n;
  }
  return out + ellipsis;
}

/** The longest prefix of s that fits in `max` UTF-8 bytes, without a marker. */
export function utf8Slice(s, max) {
  let out = "";
  let used = 0;
  for (const ch of String(s)) {
    const n = byteLength(ch);
    if (used + n > max) break;
    out += ch;
    used += n;
  }
  return out;
}

/** A protocol string token: double quotes, \" \\ \n \r \t and \xHH for other control bytes. */
export function quote(s) {
  let out = '"';
  for (const ch of String(s)) {
    const c = ch.codePointAt(0);
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (c === 0) out += " "; // NUL cannot cross the wire; the device would reject the line
    else if (c < 0x20 || c === 0x7f) out += "\\x" + c.toString(16).padStart(2, "0");
    else out += ch;
  }
  return out + '"';
}

/** A device prop value as tokens: strings are quoted, numbers and booleans are words. */
export function valueTokens(v) {
  if (Array.isArray(v)) return v.map((x) => valueTokens(x)).join(" ");
  if (typeof v === "boolean") return v ? "1" : "0";
  if (typeof v === "number") return String(Math.trunc(v));
  if (v && typeof v === "object" && "word" in v) return v.word; // an enumerated keyword
  return quote(v ?? "");
}

/** A keyword token (an enum value such as `row`), sent without quotes. */
export const word = (w) => ({ word: w });

/** Encode one operation object as a line (without the newline). */
export function encodeOp(op) {
  switch (op.op) {
    case "NEW":
      return `NEW ${op.id} ${op.parent} ${op.index} ${op.kind}`;
    case "SET":
      return `SET ${op.id} ${op.prop} ${op.token ?? valueTokens(op.value)}`;
    case "VAL":
      return `VAL ${op.id} ${op.token ?? valueTokens(op.value)} ${op.ack}`;
    case "MOVE":
      return `MOVE ${op.id} ${op.parent} ${op.index}`;
    case "DEL":
      return `DEL ${op.id}`;
    case "FOCUS":
      return `FOCUS ${op.id}`;
    case "BEGIN":
    case "END":
      return `${op.op} ${op.batch}`;
    case "RESET":
      return "RESET";
    case "SYNC":
      return "SYNC";
    case "STREAM":
      return `STREAM ${op.state}`;
    case "HELLO":
      return `HELLO ${PROTOCOL_VERSION}`;
    case "PING":
      return `PING ${op.n}`;
    default:
      throw new Error(`unknown op ${op.op}`);
  }
}

/** Split a device line into tokens, decoding quoted strings. Returns null if malformed. */
export function tokenize(line) {
  const out = [];
  let i = 0;
  while (i < line.length) {
    while (line[i] === " ") i++;
    if (i >= line.length) break;
    if (line[i] === '"') {
      let s = "";
      i++;
      for (;;) {
        if (i >= line.length) return null;
        const c = line[i++];
        if (c === '"') break;
        if (c !== "\\") {
          s += c;
          continue;
        }
        const e = line[i++];
        if (e === "n") s += "\n";
        else if (e === "r") s += "\r";
        else if (e === "t") s += "\t";
        else if (e === '"' || e === "\\") s += e;
        else if (e === "x") {
          const code = parseInt(line.slice(i, i + 2), 16);
          if (Number.isNaN(code)) return null;
          s += String.fromCharCode(code);
          i += 2;
        } else return null;
      }
      out.push({ s, quoted: true });
    } else {
      let j = i;
      while (j < line.length && line[j] !== " ") j++;
      out.push({ s: line.slice(i, j), quoted: false });
      i = j;
    }
  }
  return out;
}

/** Decode a line from the device into a message object, or { type: "unknown" }. */
export function decodeDeviceLine(line) {
  const t = tokenize(line);
  if (!t || t.length === 0) return { type: "unknown", line };
  const word0 = t[0].s;
  if (word0 === "READY") {
    const info = { type: "READY", version: Number(t[1]?.s) };
    for (const tok of t.slice(2)) {
      const eq = tok.s.indexOf("=");
      if (eq < 0) continue;
      const key = tok.s.slice(0, eq);
      const val = tok.s.slice(eq + 1);
      info[key] = key === "kinds" ? val.split(",") : key === "charset" ? val : Number(val);
    }
    return info;
  }
  if (word0 === "ACK" || word0 === "PONG") return { type: word0, n: Number(t[1]?.s) };
  if (word0 === "EV") {
    const ev = { type: "EV", seq: Number(t[1]?.s), id: Number(t[2]?.s), event: t[3]?.s };
    if (ev.event === "change") {
      const v = t[4];
      ev.value = v?.quoted ? v.s : Number(v?.s);
    }
    return ev;
  }
  if (word0 === "ERR") return { type: "ERR", code: t[1]?.s, op: t[2]?.s, id: Number(t[3]?.s) };
  return { type: "unknown", line };
}
