// Games written as OpenUI programs, played with native LVGL input on the device:
// tic-tac-toe, whose rules and computer opponent are OpenUI Lang, and Stackfall, a
// falling-block game whose engine runs behind the program's Query and Mutations and
// whose well is drawn by the device's matrix widget and steered with its pad.
import assert from "node:assert/strict";
import { test } from "node:test";
import { COLS, PIECES, ROWS, createStackfall, fallInterval, rotate } from "../examples/stackfall/stackfall.mjs";
import { lvglLibrary } from "../host/library.mjs";
import { lvgl } from "../host/native.mjs";
import { buildDeviceTree } from "../host/tree.mjs";
import { device, findNode, program } from "./helpers.mjs";

const walk = (nodes, fn) => {
  for (const n of nodes ?? []) {
    fn(n);
    walk(n.children, fn);
  }
};
const metric = (tree, label) => {
  let v = null;
  walk(tree, (n) => n.kind === "metric" && n.label === label && (v = n.value));
  return v;
};
const textOf = (tree, key) => findNode(tree, key)?.text;

// ─── Tic-tac-toe: the rules and the opponent are OpenUI Lang ───

test("tic-tac-toe: the computer blocks and takes wins, a fork beats it, tallies survive a new game", async () => {
  const d = await device();
  try {
    d.gw.load(program("tic-tac-toe"));
    await d.settle();
    const board = () => d.gw.view.store.get("$board").map((c) => c || ".").join("");
    const play = async (cell) => {
      await d.sim.click(cell);
      await d.settle(6);
    };
    let tree = await d.sim.dump();
    assert.equal(textOf(tree, "status"), "Your move (X)");
    assert.equal(findNode(tree, "c4").label, " ");

    // X takes a corner; the computer answers in the centre, then the next free corner.
    await play("c0");
    assert.equal(board(), "X...O....");
    await play("c8");
    assert.equal(board(), "X.O.O...X");
    // X blocks the diagonal and threatens two lines at once: the computer can block only one.
    await play("c6");
    assert.equal(board(), "X.OOO.X.X", "blocks the first threat (cell 3), which also threatens 3-4-5");
    await play("c7");
    assert.equal(board(), "X.OOO.XXX", "no reply after X completes a line");
    tree = await d.sim.dump();
    assert.equal(textOf(tree, "status"), "X wins!");
    assert.equal(metric(tree, "X"), "1");
    for (const c of ["c1", "c5"]) assert.equal(findNode(tree, c).disabled, true, `${c} is closed after the win`);
    assert.equal(findNode(tree, "c6").label, "X");

    // New game: the board clears, the tally stays.
    await play("again");
    tree = await d.sim.dump();
    assert.equal(board(), ".........");
    assert.equal(metric(tree, "X"), "1");
    assert.equal(findNode(tree, "c0").disabled, undefined);

    // The computer blocks an open line, then takes its own win.
    await play("c0");
    await play("c1");
    assert.equal(board(), "XXO.O....", "blocks 0-1-2");
    await play("c3");
    assert.equal(board(), "XXOXO.O..", "completes 2-4-6 instead of blocking 0-3-6");
    tree = await d.sim.dump();
    assert.equal(textOf(tree, "status"), "O wins!");
    assert.equal(metric(tree, "O"), "1");
    assert.equal(d.gw.view.store.get("$oWins"), 1);

    // Two players: the switch is a native input; the computer stays out of the game.
    await play("again");
    await play("cpu");
    assert.equal(d.gw.view.store.get("$cpu"), false);
    await play("c4");
    assert.equal(textOf(await d.sim.dump(), "status"), "O to play");
    await play("c0");
    assert.equal(board(), "O...X....");
    assert.equal(findNode(await d.sim.dump(), "c0").variant, "danger", "O cells are red");
    assert.deepEqual(d.deviceErrors, []);
    assert.deepEqual(d.errors, []);
  } finally {
    await d.close();
  }
});

test("tic-tac-toe streams cell by cell; the board waits for the stream to end", async () => {
  const d = await device();
  try {
    const text = program("tic-tac-toe");
    d.gw.begin();
    d.gw.push(text.slice(0, text.indexOf("c5 = ")));
    await d.settle();
    let tree = await d.sim.dump();
    assert(findNode(tree, "c3"), "complete cells are on screen");
    assert.equal(findNode(tree, "c5"), null, "the cell being written is not");
    assert.equal(findNode(tree, "c3").disabled, true, "actions wait for the end of the stream");
    d.gw.push(text.slice(text.indexOf("c5 = ")));
    d.gw.end();
    await d.settle();
    tree = await d.sim.dump();
    assert.equal(findNode(tree, "c3").disabled, undefined);
    assert(findNode(tree, "cpu"), "the opponent switch arrived too");
    assert.deepEqual(d.deviceErrors, []);
  } finally {
    await d.close();
  }
});

// lang-core 1.3.0 evaluates a statement referenced from inside an @Each template with the
// outer loop variable in scope, and the outer binding wins over the referenced statement's
// own @Each of the same name (spec 3.5 scopes a loop variable to its template). The
// tic-tac-toe program gives every loop variable its own name. This test tells us when
// upstream changes, so COVERAGE.md can be updated.
test("upstream note: lang-core 1.3.0 leaks an @Each variable into referenced statements", async () => {
  const d = await device();
  try {
    d.gw.load(`root = Stack([t])\ninner = @Each([1, 2, 3], "i", i * 10)\nouter = @Each([7, 8], "i", inner)\nt = Text("" + @Each(outer, "o", "[" + o + "]"))\n`);
    await d.settle();
    assert.equal(textOf(await d.sim.dump(), "t"), "[70,70,70],[80,80,80]", "spec 3.5 gives [10,20,30],[10,20,30]");
  } finally {
    await d.close();
  }
});

// ─── Stackfall: the engine ───

test("stackfall engine: moves, rotation with wall kicks, line clears, levels and the end", () => {
  let t = 0;
  const g = createStackfall({ seed: 1, now: () => t });
  const s = g.state;
  assert.equal(g.view().state, "ready");
  g.tools.stackfall_move({ dir: "left" }); // any press starts
  assert.equal(s.state, "playing");
  assert.equal(g.view().rows.length, ROWS);
  assert(g.view().rows.every((r) => r.length === COLS && /^[0-9]+$/.test(r)));

  // Every piece once per round of seven.
  const fresh = createStackfall({ seed: 3, now: () => 0 });
  fresh.tools.stackfall_move({});
  const seen = [];
  for (let i = 0; i < 7; i++) {
    const p = fresh.state.piece;
    seen.push(p.kind);
    fresh.state.board.fill(0);
    p.row = ROWS - 1 - Math.max(...p.cells.map(([r]) => r));
    fresh.tools.stackfall_move({ dir: "down" }); // on the floor: locks, and the next piece comes
  }
  assert.equal(new Set(seen).size, 7, `one of each: ${seen}`);

  // Rotation: a bar turns upright; at the wall it is kicked back inside.
  const sorted = (cells) => cells.map(String).sort().join(" ");
  assert.equal(sorted(rotate([[0, 0], [0, 1], [0, 2]])), sorted([[0, 0], [1, 0], [2, 0]]));
  assert.equal(sorted(rotate(rotate(rotate(rotate(PIECES[6].cells))))), sorted(PIECES[6].cells), "four turns are a full turn");
  s.board.fill(0);
  s.piece = { kind: 1, cells: [[0, 0], [1, 0], [2, 0]], row: 3, col: COLS - 1 };
  g.tools.stackfall_move({ dir: "up" });
  assert.equal(sorted(s.piece.cells), sorted([[0, 0], [0, 1], [0, 2]]));
  assert.equal(s.piece.col, COLS - 3, "kicked two columns left");
  g.tools.stackfall_move({ dir: "right" });
  assert.equal(s.piece.col, COLS - 3, "the wall stops it");

  // A full row clears and everything above drops; points scale with rows and level.
  s.board.fill(0);
  for (let x = 0; x < COLS; x++) if (x !== 3 && x !== 4) s.board[(ROWS - 1) * COLS + x] = 2;
  s.board[(ROWS - 2) * COLS] = 5; // sits above the row that clears
  s.piece = { kind: 0, cells: PIECES[0].cells.map((c) => [...c]), row: ROWS - 2, col: 3 };
  s.score = 0;
  s.lines = 7;
  s.level = 1;
  g.tools.stackfall_move({ dir: "down" }); // to the floor
  assert.equal(s.score, 0);
  g.tools.stackfall_move({ dir: "down" }); // locks: the row is full
  assert.equal(s.score, 10);
  assert.equal(s.lines, 8);
  assert.equal(s.level, 2, "every eight rows is a level");
  assert.equal(s.board[(ROWS - 1) * COLS], 5, "the cell above dropped into the cleared row");
  assert.equal(s.board.slice((ROWS - 1) * COLS).filter(Boolean).length, 1);
  assert(fallInterval(2) < fallInterval(1));

  // Gravity follows the clock; a long gap pauses rather than replaying every step.
  s.board.fill(0);
  s.piece = { kind: 3, cells: PIECES[3].cells.map((c) => [...c]), row: 0, col: 3 };
  s.lastFall = t;
  t += fallInterval(s.level) * 2 + 1;
  g.tools.stackfall_state();
  assert.equal(s.piece.row, 2);
  t += 60_000;
  g.tools.stackfall_state();
  assert.equal(s.piece.row, 3, "one step after a minute away, not a hundred");

  // The well fills: the game ends, the well greys out, the best score is kept.
  s.board.fill(1);
  for (let y = 0; y < ROWS; y++) s.board[y * COLS] = 0; // a hole in every row: nothing clears
  s.score = 120;
  s.piece = { kind: 0, cells: [[0, 0], [0, 1]], row: 0, col: COLS - 2 };
  g.tools.stackfall_move({ dir: "down" }); // locks at the top; the next piece has no room
  const v = g.view();
  assert.equal(v.state, "over");
  assert(v.rows.every((r) => /^[09]+$/.test(r)), "every lit cell is grey");
  assert.equal(v.best, 120);
  g.tools.stackfall_move({ dir: "left" });
  assert.equal(s.state, "over", "a press right after the end does not restart");
  t += 1000;
  g.tools.stackfall_move({ dir: "left" });
  assert.equal(s.state, "playing");
  assert.equal(g.view().best, 120);
});

test("stackfall engine: a seed replays the same game", () => {
  const run = (seed) => {
    const g = createStackfall({ seed, now: () => 0 });
    g.tools.stackfall_move({});
    const order = [];
    for (let i = 0; i < 20; i++) {
      order.push(g.state.piece.kind);
      while (g.state.piece.row < ROWS && g.state.state === "playing") {
        const k = g.state.piece;
        g.tools.stackfall_move({ dir: "down" });
        if (g.state.piece !== k) break;
      }
      if (g.state.state !== "playing") break;
    }
    return order.join(",");
  };
  assert.equal(run(42), run(42));
  assert.notEqual(run(42), run(43));
});

// ─── Stackfall on the device ───

/** The well as the device draws it, in the engine's digits. */
const wellRows = (tree) => findNode(tree, "well").cells.map((r) => r.replace(/\./g, "0"));

test("stackfall on the device: keys, touch and an encoder steer the piece; the matrix follows the engine", async () => {
  let now = 1_000_000;
  const game = createStackfall({ seed: 11, now: () => now });
  const d = await device({ tools: game.tools });
  try {
    // Streamed one character at a time: the pad appears only once its statement is complete.
    const text = program("stackfall");
    d.gw.begin();
    let sawPadEarly = false;
    for (let i = 0; i < text.length; i++) {
      d.gw.push(text[i]);
      if (i % 40 === 0 || text[i] === "\n") {
        await d.settle(1);
        const pad = findNode(await d.sim.dump(), "move");
        if (pad && i < text.indexOf("push = ")) sawPadEarly = true;
        if (pad) assert.equal(pad.disabled, true, "the pad waits for the end of the stream, as buttons do");
      }
    }
    d.gw.end();
    await d.settle();
    assert.equal(sawPadEarly, false, "no pad before its statement ended");
    let tree = await d.sim.dump();
    assert.equal(findNode(tree, "well").cols, COLS);
    assert.equal(findNode(tree, "well").cells.length, ROWS);
    assert.equal(textOf(tree, "status"), "Press an arrow to start");
    assert.equal(findNode(tree, "move").center, "", "the program's ↻ is LVGL's refresh symbol");

    // Tab to the pad, then play with arrow keys, one press at a time as a person would.
    for (let i = 0; i < 12 && (await d.sim.focus()).key !== "move"; i++) {
      d.sim.key("next");
      d.sim.tick(20);
    }
    assert.equal((await d.sim.focus()).key, "move");
    const press = async (key) => {
      d.sim.key(key);
      d.sim.tick(20);
      await d.settle(4);
    };
    await press("right"); // starts the game
    assert.equal(game.state.state, "playing");
    tree = await d.sim.dump();
    assert.equal(textOf(tree, "status"), "Level 1");
    assert.deepEqual(wellRows(tree), game.view().rows, "the device draws the engine's well");
    const col0 = game.state.piece.col;
    await press("left");
    await press("left");
    assert.equal(game.state.piece.col, col0 - 2);
    await press("down");
    await press("down");
    assert.equal(game.state.piece.row, 2);
    const cells = JSON.stringify(game.state.piece.cells);
    await press("up");
    if (game.state.piece.kind !== 3) assert.notEqual(JSON.stringify(game.state.piece.cells), cells, "up rotates");
    assert.equal(d.gw.view.store.get("$move"), "up", "the pad's direction is bound to $move");
    assert.deepEqual(wellRows(await d.sim.dump()), game.view().rows);

    // Touch: the right arrow of the pad.
    const at = await d.sim.find("move");
    let col = game.state.piece.col;
    d.sim.pointer(at.x + 44, at.y, true);
    d.sim.tick(40);
    d.sim.pointer(at.x + 44, at.y, false);
    d.sim.tick(40);
    await d.settle(4);
    assert.equal(game.state.piece.col, col + 1, "a tap on the right arrow");

    // Encoder: a push enters edit mode, a turn moves the piece, a push in edit mode is the centre.
    d.sim.encoderButton(true);
    d.sim.tick(30);
    d.sim.encoderButton(false);
    d.sim.tick(30);
    await d.settle(2);
    col = game.state.piece.col;
    d.sim.encoder(-1);
    d.sim.tick(30);
    await d.settle(4);
    assert.equal(game.state.piece.col, col - 1, "turning the encoder left");
    const before = JSON.stringify(game.state.piece.cells);
    d.sim.encoderButton(true);
    d.sim.tick(30);
    d.sim.encoderButton(false);
    d.sim.tick(30);
    await d.settle(4);
    assert.equal(d.gw.view.store.get("$move"), "ok");
    if (game.state.piece.kind !== 3) assert.notEqual(JSON.stringify(game.state.piece.cells), before, "the centre rotates");

    // Gravity: the Query's 0.1 s poll is the clock.
    const row = game.state.piece.row;
    now += fallInterval(1);
    await new Promise((r) => setTimeout(r, 250));
    await d.settle(4);
    assert.equal(game.state.piece.row, row + 1);
    assert.deepEqual(wellRows(await d.sim.dump()), game.view().rows);

    // A cleared row: score and rows update on the device.
    const s = game.state;
    s.board.fill(0);
    for (let x = 0; x < COLS; x++) if (x !== 3 && x !== 4) s.board[(ROWS - 1) * COLS + x] = 2;
    s.piece = { kind: 0, cells: [[0, 0], [0, 1]], row: ROWS - 1, col: 3 };
    await press("down"); // on the floor: locks, and the bottom row is full
    tree = await d.sim.dump();
    assert.equal(metric(tree, "Score"), "10");
    assert.equal(metric(tree, "Rows"), "1");
    assert.equal(wellRows(tree)[ROWS - 1], "00000000", "the full row is gone");
    assert.deepEqual(d.deviceErrors, []);
    assert.deepEqual(d.errors, []);
  } finally {
    await d.close();
  }
});

test("matrix rows: only the rows that changed are sent; rows normalise to the device's digits", async () => {
  const lines = [];
  const d = await device({ onWire: (w) => w.dir === "out" && lines.push(w.line) });
  try {
    d.gw.load(`$on = false\nroot = Stack([m, s])\nm = Matrix([$on ? "11" : "..", "2 x"], ["red", "mauve"], 2)\ns = Switch("on", "On", $on)\n`);
    await d.settle();
    let tree = await d.sim.dump();
    assert.deepEqual(findNode(tree, "m").cells, ["..", "2.1"].map((r) => r.padEnd(3, ".")), "space and dot are off, a letter is colour 1");
    assert.equal(findNode(tree, "m").cell, 4, "the cell size is clamped to 4..48");
    assert(lines.some((l) => /^SET \d+ pal "red"$/.test(l)), "lang-core leaves out a colour the schema does not know");
    lines.length = 0;
    await d.sim.click("on");
    await d.settle();
    const sets = lines.filter((l) => / r\d /.test(l));
    assert.deepEqual(sets.map((l) => l.split(" ").slice(2).join(" ")), ['r0 "110"'], "one row resent");
    tree = await d.sim.dump();
    assert.deepEqual(findNode(tree, "m").cells, ["11.", "2.1"]);
    // Another library may pass rows as numbers: they clamp to 0..9, true is colour 1.
    const props = lvgl.matrix().device({ rows: [[0, 3, 12, -1, true], "abc"], palette: ["red", "mauve", "#a0b0c0"] }, { limits: d.gw.limits });
    assert.deepEqual([props.cols, props.rows, props.r0, props.r1], [5, 2, "03901", "11100"]);
    assert.deepEqual(props.pal, ["red", "grey", "#a0b0c0"], "a colour the device cannot name becomes grey");
  } finally {
    await d.close();
  }
});

test("a device without the matrix and pad kinds shows a diagnostic instead of rejecting them", async () => {
  const d = await device();
  try {
    d.gw.limits.kinds = d.gw.limits.kinds.filter((k) => k !== "matrix" && k !== "pad");
    d.gw.load(`$d = ""\nroot = Stack([Text("Old firmware"), Matrix(["11"]), Pad("d", $d)])\n`);
    await d.settle();
    const json = JSON.stringify(await d.sim.dump());
    assert(json.includes("Cannot show Matrix") && json.includes("Cannot show Pad"), json);
    assert.deepEqual(d.deviceErrors, []);
    // The same check without a device: the tree builder reads the announced kinds.
    const out = buildDeviceTree(null, { library: lvglLibrary, view: null, limits: { ...d.gw.limits, kinds: ["box"] } });
    assert.equal(out.count, 0);
  } finally {
    await d.close();
  }
});

test("presses read in one go each run their action: a Mutation still loading does not swallow the next", async () => {
  let now = 5_000_000;
  const game = createStackfall({ seed: 5, now: () => now });
  const moves = [];
  const tools = { ...game.tools, stackfall_move: async (a) => (moves.push(a.dir), await new Promise((r) => setTimeout(r, 15)), game.tools.stackfall_move(a)) };
  const d = await device({ tools });
  try {
    d.gw.load(program("stackfall"));
    await d.settle();
    for (let i = 0; i < 12 && (await d.sim.focus()).key !== "move"; i++) d.sim.key("next");
    d.sim.key("right"); // starts the game
    d.sim.tick(20);
    await d.settle(4);
    await new Promise((r) => setTimeout(r, 40));
    moves.length = 0;
    // Four presses in one input read: the device reports them in one batch of lines.
    d.sim.key("left");
    d.sim.key("left");
    d.sim.key("up");
    d.sim.key("down");
    d.sim.tick(20);
    for (let i = 0; i < 20 && moves.length < 4; i++) {
      await new Promise((r) => setTimeout(r, 25));
      await d.settle(1);
    }
    assert.deepEqual(moves, ["left", "left", "up", "down"], "every press ran, in order, with its own direction");
    assert.deepEqual(d.errors, []);
  } finally {
    await d.close();
  }
});
