// Nonogram solver — original work, written for the make.fun Nonogram Solver Challenge.
//
// Strategy
// --------
// * Exact line solving by dynamic programming: for every row/column, the cells that
//   are the same in all placements consistent with its clue and the cells already
//   known. Propagated to a fixed point with a worklist, incrementally — only the
//   lines touched by a change are re-solved, so a single guess costs little.
// * Probing: after propagation stalls, every still-unknown cell is tried both ways
//   (with propagation); a value that contradicts is ruled out, and the other value
//   is forced. This is what cracks random planted puzzles, where plain line
//   solving alone leaves almost everything open.
// * Depth-first search on top, branching on a single cell of the most-constrained
//   unfinished line, with propagation (and probing at shallow depth) after each
//   guess. All budgets are counted in work units, never wall-clock time, so two
//   runs produce byte-identical output.
//
// The entry point is main() at the bottom: it reads /input/<id>/puzzle.txt and
// writes /output/<id>/solution.txt for every instance, in the stated format.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const DEBUG = process.env.NONO_DEBUG === '1';
function debug(...args) {
  if (DEBUG) console.error('[nono]', ...args);
}

// Deterministic work budgets, PER PUZZLE (reset for each instance). A single
// hard puzzle must not starve the rest of the set, and the total work must stay
// well inside the 60 s wall. One DFS node = one call into the recursive search;
// one probe = one trial propagation. Never the clock.
const NODE_BUDGET_PER_PUZZLE = 50000;
const PROBE_BUDGET_PER_PUZZLE = 100000;
let nodeBudget = NODE_BUDGET_PER_PUZZLE;
let probeBudget = PROBE_BUDGET_PER_PUZZLE;
if (process.env.NONO_BUDGET !== undefined) nodeBudget = Number(process.env.NONO_BUDGET);
let nodesUsed = 0;
let probesUsed = 0;

// ---------------------------------------------------------------- parsing
function parseClue(s) {
  s = (s ?? '').trim();
  if (s === '' || s === '0') return [];
  return s.split(/\s+/).map(Number);
}

function parsePuzzle(text) {
  const lines = text.split('\n');
  const [w, h] = lines[0].trim().split(/\s+/).map(Number);
  const rows = [];
  for (let i = 0; i < h; i++) rows.push(parseClue(lines[1 + i]));
  const cols = [];
  for (let j = 0; j < w; j++) cols.push(parseClue(lines[1 + h + j]));
  return { w, h, rows, cols };
}

// ---------------------------------------------------------------- line DP
// Scratch buffers, reused by every line solve (single-threaded, sequential use).
const MAXN = 128;
const MAXK = 64;
const P = new Uint8Array((MAXN + 1) * (MAXK + 1));
const S = new Uint8Array((MAXN + 1) * (MAXK + 1));
const lineBuf = new Uint8Array(MAXN);
const emptyPref = new Int16Array(MAXN + 1);
const fillPref = new Int16Array(MAXN + 1);

// Solve one line exactly: force every cell that is the same in all placements
// consistent with the clue and the cells already known. Mutates `line` in place.
// Returns 1 if any cell changed, 0 if nothing changed, -1 on contradiction.
function solveLine(line, clue) {
  const n = line.length;
  const k = clue.length;
  // The competition's puzzles are at most 70 a side with far fewer blocks per
  // line; if a line ever exceeded the scratch buffers, leave it untouched
  // rather than corrupting the DP. (Never happens for this competition.)
  if (n > MAXN || k > MAXK) return 0;
  const stride = k + 1;
  const at = (i, j) => i * stride + j;

  // Prefix sums over known cells, for O(1) block-consistency checks.
  for (let i = 0; i < n; i++) {
    emptyPref[i + 1] = emptyPref[i] + (line[i] === EMPTY ? 1 : 0);
    fillPref[i + 1] = fillPref[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a, b) => emptyPref[b] - emptyPref[a] === 0; // [a,b) has no known-empty

  // P[i][j]: first j blocks fit inside the first i cells.
  P[at(0, 0)] = 1;
  for (let i = 1; i <= n; i++) P[at(i, 0)] = line[i - 1] !== FILLED ? P[at(i - 1, 0)] : 0;
  for (let j = 1; j <= k; j++) {
    const b = clue[j - 1];
    P[at(0, j)] = 0;
    for (let i = 1; i <= n; i++) {
      // Cell i-1 may be skipped (left as a gap) only when it is not known-filled:
      // a filled cell must be covered by a block ending here.
      let v = line[i - 1] !== FILLED ? P[at(i - 1, j)] : 0;
      if (!v && i >= b && noEmpty(i - b, i)) {
        if (j === 1) {
          if (P[at(i - b, 0)]) v = 1;
        } else if (i - b - 1 >= 0 && line[i - b - 1] !== FILLED && P[at(i - b - 1, j - 1)]) {
          v = 1;
        }
      }
      P[at(i, j)] = v;
    }
  }
  if (!P[at(n, k)]) return -1;

  // S[i][j]: blocks j..k-1 fit inside cells [i..n).
  S[at(n, k)] = 1;
  for (let i = n - 1; i >= 0; i--) S[at(i, k)] = line[i] !== FILLED ? S[at(i + 1, k)] : 0;
  for (let j = k - 1; j >= 0; j--) {
    const b = clue[j];
    S[at(n, j)] = 0;
    for (let i = n - 1; i >= 0; i--) {
      // Cell i may be skipped only when it is not known-filled.
      let v = line[i] !== FILLED ? S[at(i + 1, j)] : 0;
      if (!v && i + b <= n && noEmpty(i, i + b)) {
        if (j === k - 1) {
          if (S[at(i + b, k)]) v = 1;
        } else if (i + b < n && line[i + b] !== FILLED && S[at(i + b + 1, j + 1)]) {
          v = 1;
        }
      }
      S[at(i, j)] = v;
    }
  }

  let changed = 0;
  for (let c = 0; c < n; c++) {
    if (line[c] !== UNKNOWN) continue;
    // Can cell c be empty? Some split: j blocks before c, the rest after c.
    let canEmpty = false;
    for (let j = 0; j <= k; j++) {
      if (P[at(c, j)] && S[at(c + 1, j)]) { canEmpty = true; break; }
    }
    // Can cell c be filled? Some block j starting at s covers c.
    let canFill = false;
    for (let j = 0; j < k && !canFill; j++) {
      const b = clue[j];
      const sMin = Math.max(0, c - b + 1);
      const sMax = Math.min(c, n - b);
      for (let s = sMin; s <= sMax; s++) {
        if (!noEmpty(s, s + b)) continue;
        let pre;
        if (j === 0) pre = P[at(s, 0)];
        else pre = s > 0 && line[s - 1] !== FILLED && P[at(s - 1, j)] ? 1 : 0;
        if (!pre) continue;
        const e = s + b;
        let suf;
        if (j === k - 1) suf = S[at(e, k)];
        else suf = e < n && line[e] !== FILLED && S[at(e + 1, j + 1)] ? 1 : 0;
        if (suf) { canFill = true; break; }
      }
    }
    if (!canFill && !canEmpty) return -1;
    if (canFill && !canEmpty) { line[c] = FILLED; changed = 1; }
    else if (canEmpty && !canFill) { line[c] = EMPTY; changed = 1; }
  }
  return changed;
}

// ---------------------------------------------------------------- propagation
// Worklist propagation over the grid. `initRows`/`initCols` are the lines to
// start from (all of them on the first call; only the lines a guess touched on
// later calls). Returns false on contradiction, true otherwise.
function propagate(grid, w, h, rows, cols, initRows, initCols) {
  const rowDirty = new Uint8Array(h);
  const colDirty = new Uint8Array(w);
  const rowStack = [];
  const colStack = [];
  for (const r of initRows) {
    if (!rowDirty[r]) { rowDirty[r] = 1; rowStack.push(r); }
  }
  for (const c of initCols) {
    if (!colDirty[c]) { colDirty[c] = 1; colStack.push(c); }
  }

  while (rowStack.length > 0 || colStack.length > 0) {
    while (rowStack.length > 0) {
      const r = rowStack.pop();
      rowDirty[r] = 0;
      for (let c = 0; c < w; c++) lineBuf[c] = grid[r * w + c];
      const view = lineBuf.subarray(0, w);
      const res = solveLine(view, rows[r]);
      if (res === -1) return false;
      if (res === 1) {
        for (let c = 0; c < w; c++) {
          if (view[c] !== grid[r * w + c]) {
            grid[r * w + c] = view[c];
            if (!colDirty[c]) { colDirty[c] = 1; colStack.push(c); }
          }
        }
      }
    }
    while (colStack.length > 0) {
      const c = colStack.pop();
      colDirty[c] = 0;
      for (let r = 0; r < h; r++) lineBuf[r] = grid[r * w + c];
      const view = lineBuf.subarray(0, h);
      const res = solveLine(view, cols[c]);
      if (res === -1) return false;
      if (res === 1) {
        for (let r = 0; r < h; r++) {
          if (view[r] !== grid[r * w + c]) {
            grid[r * w + c] = view[r];
            if (!rowDirty[r]) { rowDirty[r] = 1; rowStack.push(r); }
          }
        }
      }
    }
  }
  return true;
}

function allRows(h) {
  const a = new Array(h);
  for (let i = 0; i < h; i++) a[i] = i;
  return a;
}
function allCols(w) {
  const a = new Array(w);
  for (let i = 0; i < w; i++) a[i] = i;
  return a;
}

// ---------------------------------------------------------------- probing
// Try every unknown cell both ways with propagation. A value that contradicts
// forces the other value. Worklist-driven: forcing a cell only re-queues the
// still-unknown cells in its row and column, whose probe outcome could have
// changed — a full re-sweep after every forced cell would be far too slow.
// Returns false if the grid itself is contradictory.
function probe(grid, w, h, rows, cols) {
  const inQueue = new Uint8Array(w * h);
  const queue = [];
  for (let i = 0; i < w * h; i++) {
    if (grid[i] === UNKNOWN) { queue.push(i); inQueue[i] = 1; }
  }
  const enqueueRowCol = (r, c) => {
    for (let cc = 0; cc < w; cc++) {
      const idx = r * w + cc;
      if (grid[idx] === UNKNOWN && !inQueue[idx]) { inQueue[idx] = 1; queue.push(idx); }
    }
    for (let rr = 0; rr < h; rr++) {
      const idx = rr * w + c;
      if (grid[idx] === UNKNOWN && !inQueue[idx]) { inQueue[idx] = 1; queue.push(idx); }
    }
  };
  let head = 0;
  while (head < queue.length) {
    const idx = queue[head++];
    inQueue[idx] = 0;
    if (grid[idx] !== UNKNOWN) continue;
    if (probesUsed >= probeBudget) return true;
    const r = (idx / w) | 0;
    const c = idx % w;
    // Try FILLED: a contradiction forces EMPTY.
    probesUsed++;
    const t1 = grid.slice();
    t1[idx] = FILLED;
    if (!propagate(t1, w, h, rows, cols, [r], [c])) {
      grid[idx] = EMPTY;
      if (!propagate(grid, w, h, rows, cols, [r], [c])) return false;
      enqueueRowCol(r, c);
      continue;
    }
    // Try EMPTY: a contradiction forces FILLED.
    probesUsed++;
    const t2 = grid.slice();
    t2[idx] = EMPTY;
    if (!propagate(t2, w, h, rows, cols, [r], [c])) {
      grid[idx] = FILLED;
      if (!propagate(grid, w, h, rows, cols, [r], [c])) return false;
      enqueueRowCol(r, c);
    }
  }
  return true;
}

// ---------------------------------------------------------------- search
function isSolved(grid) {
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return false;
  return true;
}

function countUnknown(grid) {
  let n = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) n++;
  return n;
}

// Depth-first search. `dirtyRows`/`dirtyCols` are the lines a previous guess
// touched (all lines at the root). Returns a solved grid or null.
function search(grid, w, h, rows, cols, dirtyRows, dirtyCols, depth) {
  if (!propagate(grid, w, h, rows, cols, dirtyRows, dirtyCols)) return null;
  if (isSolved(grid)) return grid;
  if (nodeBudget <= 0) return null;
  nodeBudget--;
  nodesUsed++;

  // Branch on one unknown cell of the most-constrained unfinished line.
  let bestR = -1;
  let bestC = -1;
  let bestKnown = -1;
  for (let r = 0; r < h; r++) {
    let unk = 0;
    let known = 0;
    for (let c = 0; c < w; c++) {
      if (grid[r * w + c] === UNKNOWN) unk++;
      else known++;
    }
    if (unk > 0 && known > bestKnown) { bestKnown = known; bestR = r; bestC = -1; }
  }
  for (let c = 0; c < w; c++) {
    let unk = 0;
    let known = 0;
    for (let r = 0; r < h; r++) {
      if (grid[r * w + c] === UNKNOWN) unk++;
      else known++;
    }
    if (unk > 0 && known > bestKnown) { bestKnown = known; bestR = -1; bestC = c; }
  }

  let br = -1;
  let bc = -1;
  if (bestR >= 0) {
    for (let c = 0; c < w; c++) {
      if (grid[bestR * w + c] === UNKNOWN) { br = bestR; bc = c; break; }
    }
  } else if (bestC >= 0) {
    for (let r = 0; r < h; r++) {
      if (grid[r * w + bestC] === UNKNOWN) { br = r; bc = bestC; break; }
    }
  }
  if (br < 0) return null; // no unknown cell found (should not happen)

  for (const v of [FILLED, EMPTY]) {
    const next = grid.slice();
    next[br * w + bc] = v;
    const solved = search(next, w, h, rows, cols, [br], [bc], depth + 1);
    if (solved) return solved;
    if (nodeBudget <= 0) return null;
  }
  return null;
}

// ---------------------------------------------------------------- driver
function solvePuzzle(puzzle, id) {
  const { w, h, rows, cols } = puzzle;
  const t0 = DEBUG ? Date.now() : 0;
  // Fresh budgets for this instance.
  nodeBudget = NODE_BUDGET_PER_PUZZLE;
  probeBudget = PROBE_BUDGET_PER_PUZZLE;
  nodesUsed = 0;
  probesUsed = 0;
  const n0 = 0;
  const p0 = 0;
  const grid = new Uint8Array(w * h); // all UNKNOWN
  // Phase 1: propagate, then probe (the strongest pruner) to a fixed point.
  let solved = null;
  if (propagate(grid, w, h, rows, cols, allRows(h), allCols(w)) && probe(grid, w, h, rows, cols)) {
    if (isSolved(grid)) {
      solved = grid;
    } else if (countUnknown(grid) * 100 <= w * h * 85) {
      // Only spend search work when probing left the puzzle promising: a grid
      // still almost entirely unknown after probing is far beyond what this
      // depth-first search can crack, and burning the budget on it would
      // starve the remaining instances.
      solved = search(grid, w, h, rows, cols, allRows(h), allCols(w), 0);
    }
  }
  const out = solved ?? grid;
  if (DEBUG) {
    debug(id, `${w}x${h}`, solved ? 'solved' : 'UNSOLVED', `unknown=${countUnknown(out)}`, `nodes=${nodesUsed - n0}`, `probes=${probesUsed - p0}`, `ms=${Date.now() - t0}`);
  }
  const lines = [];
  for (let r = 0; r < h; r++) {
    let s = '';
    for (let c = 0; c < w; c++) {
      const v = out[r * w + c];
      s += v === FILLED ? '#' : '.';
    }
    lines.push(s);
  }
  return lines.join('\n') + '\n';
}

function main() {
  let ids;
  try {
    ids = readdirSync(INPUT).sort();
  } catch {
    return; // No input directory: nothing to answer.
  }
  for (const id of ids) {
    let text;
    try {
      text = readFileSync(join(INPUT, id, 'puzzle.txt'), 'utf8');
      const puzzle = parsePuzzle(text);
      const answer = solvePuzzle(puzzle, id);
      mkdirSync(join(OUTPUT, id), { recursive: true });
      writeFileSync(join(OUTPUT, id, 'solution.txt'), answer);
    } catch {
      // Never leave an instance unanswered: write a blank grid of the right size.
      try {
        const lines = text.split('\n');
        const [w, h] = lines[0].trim().split(/\s+/).map(Number);
        const rows = Array.from({ length: h }, () => '.'.repeat(w));
        mkdirSync(join(OUTPUT, id), { recursive: true });
        writeFileSync(join(OUTPUT, id, 'solution.txt'), rows.join('\n') + '\n');
      } catch {
        // Nothing more we can do for this instance.
      }
    }
  }
}

main();
