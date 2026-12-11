// Fitting model text to the device's fonts. A model writes typographic quotes,
// dashes, accented letters and emoji; LVGL's built-in fonts hold ASCII, the
// degree sign, the bullet and LVGL's own symbols, and draw an empty box for
// anything else. The device announces what its fonts cover (READY charset=...)
// and the gateway maps each string onto it before sending:
//
//   ascii   (default) ASCII, ° and •, plus LVGL symbols for common icons and emoji
//   latin1  as ascii, and keeps the Latin-1 letters (é, ü, ñ, ...) and signs
//   utf8    the firmware's fonts cover what it needs: text is sent unchanged

/** LVGL symbol code points (lv_symbol_def.h), present in every built-in font. */
const SYM = {
  audio: "\uF001", video: "\uF008", list: "\uF00B", ok: "\uF00C", close: "\uF00D", power: "\uF011",
  settings: "\uF013", home: "\uF015", download: "\uF019", refresh: "\uF021", mute: "\uF026",
  volume: "\uF028", image: "\uF03E", tint: "\uF043", prev: "\uF048", play: "\uF04B", pause: "\uF04C",
  stop: "\uF04D", next: "\uF051", eject: "\uF052", left: "\uF053", right: "\uF054", plus: "\uF067",
  minus: "\uF068", eye: "\uF06E", eyeClosed: "\uF070", warning: "\uF071", shuffle: "\uF074", up: "\uF077",
  down: "\uF078", loop: "\uF079", folder: "\uF07B", upload: "\uF093", call: "\uF095", cut: "\uF0C4",
  copy: "\uF0C5", save: "\uF0C7", bars: "\uF0C9", envelope: "\uF0E0", charge: "\uF0E7", paste: "\uF0EA",
  bell: "\uF0F3", keyboard: "\uF11C", gps: "\uF124", file: "\uF158", wifi: "\uF1EB", battery: "\uF240",
  batteryEmpty: "\uF244", usb: "\uF287", bluetooth: "\uF293", trash: "\uF2ED", edit: "\uF304",
  sdCard: "\uF7C2",
};
const SYMBOLS = new Set(Object.values(SYM));

/** Characters a model commonly writes, and what each becomes. Checked before any other rule. */
const MAP = new Map(
  Object.entries({
    // Punctuation and typography
    "\u2010": "-", "\u2011": "-", "\u2012": "-", "\u2013": "-", "\u2014": "-", "\u2015": "-", "\u2212": "-",
    "\u2018": "'", "\u2019": "'", "\u201A": "'", "\u201B": "'", "\u2032": "'", "\u00B4": "'", "`": "`",
    "\u201C": '"', "\u201D": '"', "\u201E": '"', "\u201F": '"', "\u2033": '"', "\u00AB": '"', "\u00BB": '"',
    "\u2039": "'", "\u203A": "'", "\u00B7": "\u2022", "\u2219": "\u2022", "\u25CF": "\u2022", "\u25E6": "\u2022",
    "\u2043": "-", "\u2044": "/", "\u00D7": "x", "\u00F7": "/", "\u00B1": "+/-", "\u2264": "<=", "\u2265": ">=",
    "\u2260": "!=", "\u2248": "~", "\u221E": "inf", "\u00A0": " ", "\u2009": " ", "\u202F": " ", "\u2002": " ",
    "\u2003": " ", "\u00AD": "", "\u200B": "", "\u200C": "", "\u200D": "", "\uFE0F": "", "\uFE0E": "",
    "\u2192": "->", "\u2190": "<-", "\u21D2": "=>", "\u2194": "<->", "\u2191": SYM.up, "\u2193": SYM.down,
    "\u25B2": SYM.up, "\u25BC": SYM.down, "\u25B6": SYM.play, "\u25BA": SYM.play, "\u23F5": SYM.play,
    "\u25C0": SYM.left, "\u23F8": SYM.pause, "\u23F9": SYM.stop, "\u23ED": SYM.next, "\u23EE": SYM.prev,
    "\u23CF": SYM.eject, "\u00A9": "(c)", "\u00AE": "(R)", "\u2122": "TM", "\u2026": "...",
    // Signs and units
    "\u20AC": "EUR ", "\u00A3": "GBP ", "\u00A5": "JPY ", "\u20B9": "Rs ", "\u00A2": "c", "\u00B5": "u",
    "\u03BC": "u", "\u2126": "Ohm", "\u03A9": "Ohm", "\u2103": "\u00B0C", "\u2109": "\u00B0F",
    "\u00BD": "1/2", "\u00BC": "1/4", "\u00BE": "3/4", "\u00B2": "2", "\u00B3": "3", "\u00B9": "1",
    // Letters that do not decompose
    "\u00DF": "ss", "\u00E6": "ae", "\u00C6": "AE", "\u0153": "oe", "\u0152": "OE", "\u00F8": "o", "\u00D8": "O",
    "\u0111": "d", "\u0110": "D", "\u0142": "l", "\u0141": "L", "\u00FE": "th", "\u00DE": "Th", "\u00F0": "d",
    "\u00D0": "D", "\u0131": "i",
    // Icons and emoji onto LVGL symbols
    "\u2713": SYM.ok, "\u2714": SYM.ok, "\u2611": SYM.ok, "\u2705": SYM.ok, "\u2717": SYM.close,
    "\u2718": SYM.close, "\u2715": SYM.close, "\u2716": SYM.close, "\u274C": SYM.close, "\u2612": SYM.close,
    "\u26A0": SYM.warning, "\u2757": "!", "\u2753": "?", "\u2699": SYM.settings, "\u26A1": SYM.charge,
    "\u23FB": SYM.power, "\u23FC": SYM.power, "\u23FD": SYM.power, "\u270E": SYM.edit, "\u270F": SYM.edit,
    "\u2709": SYM.envelope, "\u260E": SYM.call, "\u2795": SYM.plus, "\u2796": SYM.minus, "\u27A1": "->",
    "\u2B05": "<-", "\u2B06": SYM.up, "\u2B07": SYM.down, "\u21BB": SYM.refresh, "\u27F3": SYM.refresh,
    "\u{1F3E0}": SYM.home, "\u{1F3E1}": SYM.home, "\u{1F514}": SYM.bell, "\u{1F515}": SYM.mute,
    "\u{1F4F6}": SYM.wifi, "\u{1F50B}": SYM.battery, "\u{1FAAB}": SYM.batteryEmpty, "\u{1F50C}": SYM.charge,
    "\u{1F504}": SYM.refresh, "\u{1F501}": SYM.loop, "\u{1F500}": SYM.shuffle, "\u{1F4DD}": SYM.edit,
    "\u{1F5D1}": SYM.trash, "\u{1F4BE}": SYM.save, "\u{1F4C1}": SYM.folder, "\u{1F4C2}": SYM.folder,
    "\u{1F4C4}": SYM.file, "\u{1F4CB}": SYM.paste, "\u{1F4CE}": SYM.file, "\u{1F4F7}": SYM.image,
    "\u{1F5BC}": SYM.image, "\u{1F3A5}": SYM.video, "\u{1F3AC}": SYM.video, "\u{1F3B5}": SYM.audio,
    "\u{1F3B6}": SYM.audio, "\u{1F50A}": SYM.volume, "\u{1F509}": SYM.volume, "\u{1F507}": SYM.mute,
    "\u{1F4CD}": SYM.gps, "\u{1F4CC}": SYM.gps, "\u{1F441}": SYM.eye, "\u{1F4E7}": SYM.envelope,
    "\u{1F4E9}": SYM.envelope, "\u{1F4DE}": SYM.call, "\u{1F4F1}": SYM.call, "\u2328": SYM.keyboard,
    "\u{1F4A7}": SYM.tint, "\u{1F4E5}": SYM.download, "\u{1F4E4}": SYM.upload, "\u{1F4BF}": SYM.sdCard,
  }),
);

const ASCII_EXTRA = new Set(["\u00B0", "\u2022"]); // ° and • are in every built-in font
const isAscii = (cp) => cp >= 0x20 && cp <= 0x7e;
const isLatin1 = (cp) => cp >= 0xa0 && cp <= 0xff;
const PICTOGRAPH = /\p{Extended_Pictographic}/u;
const MARK = /\p{M}/u;

/** The charsets a device may announce. Anything else is treated as ascii. */
export const CHARSETS = ["ascii", "latin1", "utf8"];

/**
 * Map text onto the glyphs a device can draw. Pure and idempotent: fitting
 * fitted text changes nothing. Characters with no reasonable stand-in become
 * "?", so a loss stays visible; decorative emoji with none are left out.
 */
export function fitText(s, charset = "ascii") {
  if (typeof s !== "string" || s === "" || charset === "utf8") return s;
  const latin1 = charset === "latin1";
  let out = "";
  let dropped = false;
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (isAscii(cp) || ASCII_EXTRA.has(ch) || SYMBOLS.has(ch) || ch === "\n" || ch === "\t") {
      out += ch;
      continue;
    }
    if (latin1 && isLatin1(cp)) {
      out += ch;
      continue;
    }
    const mapped = MAP.get(ch);
    if (mapped !== undefined) {
      out += mapped;
      continue;
    }
    // Compatibility forms (full-width letters, ligatures, ...) and accented letters:
    // decompose, then keep what the font has, dropping the combining marks.
    const plain = ch.normalize("NFKD");
    if (plain !== ch) {
      let base = "";
      for (const c of plain) {
        if (MARK.test(c)) continue;
        const ccp = c.codePointAt(0);
        base += isAscii(ccp) || ASCII_EXTRA.has(c) ? c : (MAP.get(c) ?? (latin1 && isLatin1(ccp) ? c : "?"));
      }
      if (base !== "" && !/^\?+$/.test(base)) {
        out += base;
        continue;
      }
    }
    if (MARK.test(ch)) continue; // a stray combining mark
    if (PICTOGRAPH.test(ch)) {
      dropped = true; // decoration with no symbol: leave it out
      continue;
    }
    out += "?";
  }
  if (!dropped) return out;
  // A left-out pictograph can leave a doubled, leading or trailing space behind.
  out = out.replace(/ {2,}/g, " ");
  if (!s.startsWith(" ")) out = out.replace(/^ +/, "");
  if (!s.endsWith(" ")) out = out.replace(/ +$/, "");
  return out;
}

/** The ellipsis that marks a cut, in characters the device can draw. */
export const ellipsisFor = (charset) => (charset === "utf8" ? "\u2026" : "...");
