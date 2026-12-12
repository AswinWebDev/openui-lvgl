// The host side of the Stackfall example: a falling-block game, exposed as the tools
// its OpenUI program calls. The program polls `stackfall_state` with a Query (that poll
// is the game's clock), draws the well and the next piece on native LED matrices, and
// sends each pad press with the `stackfall_move` Mutation.
//
// Stackfall is its own game: an 8 x 16 well, pieces of two to four cells, and an LED
// dot-matrix look. Rows that fill up are cleared; every eight rows raise the level and
// the speed.

export const COLS = 8;
export const ROWS = 16;

// Each piece: its cells as [row, col] and its colour (an index into the program's palette).
export const PIECES = [
  { name: "pair", cells: [[0, 0], [0, 1]], color: 1 },
  { name: "bar", cells: [[0, 0], [0, 1], [0, 2]], color: 2 },
  { name: "corner", cells: [[0, 0], [1, 0], [1, 1]], color: 3 },
  { name: "block", cells: [[0, 0], [0, 1], [1, 0], [1, 1]], color: 4 },
  { name: "tee", cells: [[0, 0], [0, 1], [0, 2], [1, 1]], color: 5 },
  { name: "step", cells: [[0, 0], [0, 1], [1, 1], [1, 2]], color: 6 },
  { name: "hook", cells: [[0, 0], [1, 0], [1, 1], [1, 2]], color: 7 },
];
const OVER_COLOR = 9; // the well greys out when the game ends
const POINTS = [0, 10, 30, 60, 100]; // per move, by rows cleared at once, times the level
const ROWS_PER_LEVEL = 8;

/** Milliseconds between gravity steps at a level. */
export const fallInterval = (level) => Math.max(140, 700 - (level - 1) * 70);

/** A small seeded generator (mulberry32), so a test can replay a game exactly. */
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Turn cells a quarter clockwise and move them back to row 0, column 0. */
export function rotate(cells) {
  const turned = cells.map(([r, c]) => [c, -r]);
  const minR = Math.min(...turned.map(([r]) => r));
  const minC = Math.min(...turned.map(([, c]) => c));
  return turned.map(([r, c]) => [r - minR, c - minC]);
}

/**
 * @param {object} [o]
 * @param {number} [o.seed]   piece order; a fixed seed replays the same game
 * @param {() => number} [o.now]  the clock in milliseconds (tests drive their own)
 */
export function createStackfall(o = {}) {
  const now = o.now ?? (() => Date.now());
  let rand = random(o.seed ?? Date.now());
  let bag = [];
  const s = { board: new Uint8Array(COLS * ROWS), piece: null, next: null, score: 0, lines: 0, level: 1, best: 0, state: "ready", lastFall: 0, overAt: 0, moves: 0 };

  // Every piece once per round, in a shuffled order: no long droughts.
  const deal = () => {
    if (!bag.length) {
      bag = PIECES.map((_, i) => i);
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
    }
    return bag.pop();
  };

  const fits = (cells, row, col) =>
    cells.every(([r, c]) => {
      const y = row + r, x = col + c;
      return x >= 0 && x < COLS && y < ROWS && (y < 0 || s.board[y * COLS + x] === 0);
    });

  function spawn() {
    const kind = s.next ?? deal();
    s.next = deal();
    const cells = PIECES[kind].cells.map((c) => [...c]);
    const width = Math.max(...cells.map(([, c]) => c)) + 1;
    s.piece = { kind, cells, row: 0, col: Math.floor((COLS - width) / 2) };
    if (!fits(cells, 0, s.piece.col)) {
      s.state = "over";
      s.overAt = now();
      s.best = Math.max(s.best, s.score);
    }
  }

  function lock() {
    const { cells, row, col, kind } = s.piece;
    for (const [r, c] of cells) if (row + r >= 0) s.board[(row + r) * COLS + col + c] = PIECES[kind].color;
    let cleared = 0;
    for (let y = ROWS - 1; y >= 0; y--) {
      let full = true;
      for (let x = 0; x < COLS; x++) if (!s.board[y * COLS + x]) full = false;
      if (!full) continue;
      s.board.copyWithin(COLS, 0, y * COLS); // everything above drops one row
      s.board.fill(0, 0, COLS);
      cleared++;
      y++; // look at the same row again: it now holds the row that was above
    }
    s.score += POINTS[cleared] * s.level;
    s.lines += cleared;
    s.level = 1 + Math.floor(s.lines / ROWS_PER_LEVEL);
    spawn();
  }

  /** One row down, or lock in place. */
  function fall() {
    const p = s.piece;
    if (fits(p.cells, p.row + 1, p.col)) p.row++;
    else lock();
  }

  /** Apply the gravity steps that are due. A long gap (nobody polling) pauses the game. */
  function advance() {
    if (s.state !== "playing") return;
    const t = now();
    const step = fallInterval(s.level);
    let due = Math.floor((t - s.lastFall) / step);
    if (due > 3) {
      s.lastFall = t;
      due = 1;
    } else s.lastFall += due * step;
    for (let i = 0; i < due && s.state === "playing"; i++) fall();
  }

  function newGame() {
    s.board.fill(0);
    s.score = 0;
    s.lines = 0;
    s.level = 1;
    s.next = null;
    s.state = "playing";
    s.lastFall = now();
    spawn();
  }

  function move(dir) {
    if (s.state === "ready" || (s.state === "over" && now() - s.overAt > 800)) {
      newGame(); // any press starts; after a loss, a short pause first so a held key does not restart
      return;
    }
    if (s.state !== "playing") return;
    const p = s.piece;
    s.moves++;
    if (dir === "left" || dir === "right") {
      const col = p.col + (dir === "left" ? -1 : 1);
      if (fits(p.cells, p.row, col)) p.col = col;
    } else if (dir === "up" || dir === "ok") {
      const cells = rotate(p.cells);
      for (const kick of [0, -1, 1, -2, 2]) {
        if (fits(cells, p.row, p.col + kick)) {
          p.cells = cells;
          p.col += kick;
          break;
        }
      }
    } else if (dir === "down") {
      fall();
      s.lastFall = now(); // a soft drop restarts the gravity step
    }
  }

  /** The well and the next piece as matrix rows: one digit per cell. */
  function view() {
    const cells = Array.from(s.board);
    if (s.piece && s.state !== "ready") {
      const { row, col, kind } = s.piece;
      for (const [r, c] of s.piece.cells) if (row + r >= 0 && cells[(row + r) * COLS + col + c] === 0) cells[(row + r) * COLS + col + c] = PIECES[kind].color;
    }
    if (s.state === "over") for (let i = 0; i < cells.length; i++) if (cells[i]) cells[i] = OVER_COLOR;
    const rows = [];
    for (let y = 0; y < ROWS; y++) rows.push(cells.slice(y * COLS, (y + 1) * COLS).join(""));
    const next = ["0000", "0000"];
    if (s.next != null && s.state === "playing") {
      const nx = PIECES[s.next];
      const grid = [[0, 0, 0, 0], [0, 0, 0, 0]];
      const width = Math.max(...nx.cells.map(([, c]) => c)) + 1;
      const off = Math.floor((4 - width) / 2);
      for (const [r, c] of nx.cells) grid[r][c + off] = nx.color;
      next[0] = grid[0].join("");
      next[1] = grid[1].join("");
    }
    return { rows, next, score: s.score, lines: s.lines, level: s.level, best: Math.max(s.best, s.score), state: s.state };
  }

  return {
    state: s,
    view,
    /** Back to a fresh "press to start" well; the best score is kept. A seed replays a game. */
    reset(seed) {
      if (seed !== undefined) rand = random(seed);
      bag = [];
      s.board.fill(0);
      s.piece = s.next = null;
      s.score = s.lines = s.moves = 0;
      s.level = 1;
      s.state = "ready";
    },
    tools: {
      stackfall_state: async () => {
        advance();
        return view();
      },
      stackfall_move: async ({ dir } = {}) => {
        advance();
        move(String(dir ?? ""));
        return { ok: true, state: s.state };
      },
      stackfall_new: async () => {
        newGame();
        return { ok: true };
      },
    },
  };
}

export default createStackfall;
