// Nonogram solver — written from scratch for make.fun nonogram-solver-01-run-20261202.
//
// Method, in three layers:
//   1. Exact line solving. For one row or column, a forward/backward dynamic
//      program over its block clues decides, for every cell, whether some
//      placement consistent with the cells already known fills it and whether
//      some placement leaves it empty. A cell forced in every placement is
//      fixed. Rows and columns propagate to a fixed point through a dirty queue.
//   2. Probing. When propagation stalls, take the line with the fewest unknown
//      cells and try each unknown cell both ways (filled / empty) with full
//      propagation; a value that contradicts is ruled out, so the other is fixed.
//   3. Depth-first branching. When probing stalls, branch over every placement
//      of the line with the fewest placements (enumerated exactly), or over a
//      single cell when a line has too many placements, recursing with layer 1.
// All search budgets are counted in work units (line solves), never in wall
// clock time, so two runs of the program write identical bytes. The program
// never reads the clock, the environment (other than the two documented input
// and output directory variables, as the kit starter does), or any file outside
// /input and /output. Every instance always gets a well-formed answer file,
// even if its search budget runs out (unknown cells are then left empty).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = -1;
const EMPTY = 0;
const FILLED = 1;
const COUNT_CAP = 100000;
const ENUM_LIMIT = 96;
const PROBE_ROUNDS = 12;
// Work budget per puzzle, in line-solve cost units (length x (clues + 1)).
// Sized from local measurement so that even ten exhausted budgets stay well
// inside the 60-second wall for the whole set.
const BUDGET_UNITS = 40000000;

function parsePuzzle(text) {
  const lines = text.split('\n');
  const first = lines[0].trim().split(/\s+/).map(Number);
  const width = first[0];
  const height = first[1];
  const clue = (l) => {
    const t = (l ?? '').trim();
    if (t === '' || t === '0') return [];
    return t.split(/\s+/).map(Number);
  };
  const rows = [];
  const cols = [];
  for (let y = 0; y < height; y++) rows.push(clue(lines[1 + y]));
  for (let x = 0; x < width; x++) cols.push(clue(lines[1 + height + x]));
  return { width, height, rows, cols };
}

class Puzzle {
  constructor(width, height, rows, cols) {
    this.width = width;
    this.height = height;
    this.rows = rows;
    this.cols = cols;
    this.nLines = height + width;
    this.maxN = Math.max(width, height);
    let maxK = 0;
    for (const c of rows) maxK = Math.max(maxK, c.length);
    for (const c of cols) maxK = Math.max(maxK, c.length);
    this.maxK = maxK;
    const cells = (this.maxN + 1) * (maxK + 1);
    this.pref = new Uint8Array(cells);
    this.suff = new Uint8Array(cells);
    this.cnt = new Float64Array(cells);
    this.canF = new Uint8Array(this.maxN);
    this.canE = new Uint8Array(this.maxN);
    this.bad = new Int32Array(this.maxN + 1);
    this.line = new Int8Array(this.maxN);
    this.forced = new Int8Array(this.maxN);
    this.inQueue = new Uint8Array(this.nLines);
    this.work = 0;
    this.budget = BUDGET_UNITS;
    this.unknown = 0;
  }

  lineIndex(isRow, i) {
    return isRow ? i : this.height + i;
  }

  // Prepare the per-line scratch tables (canF / canE / bad) for a line.
  prep(line, n) {
    const { canF, canE, bad } = this;
    bad[0] = 0;
    for (let i = 0; i < n; i++) {
      canF[i] = line[i] !== EMPTY ? 1 : 0;
      canE[i] = line[i] !== FILLED ? 1 : 0;
      bad[i + 1] = bad[i] + (canF[i] ? 0 : 1);
    }
  }

  fits(s, e) {
    return this.bad[e] - this.bad[s] === 0;
  }

  // Exact line solve. Writes forced cells into `line` (UNKNOWN stays unknown).
  // Returns -1 on contradiction, 0 if nothing changed, 1 if cells were fixed.
  lineSolve(line, clue) {
    const n = line.length;
    const k = clue.length;
    const W = k + 1;
    const { pref, suff, canE } = this;
    this.work += n * W;
    if (this.work > this.budget) return -2;
    this.prep(line, n);
    const size = (n + 1) * W;
    pref.fill(0, 0, size);
    pref[0] = 1;
    for (let b = 0; b <= k; b++) {
      for (let i = 1; i <= n; i++) {
        let v = 0;
        if (canE[i - 1] && pref[(i - 1) * W + b]) v = 1;
        if (b > 0) {
          const cb = clue[b - 1];
          const s = i - cb;
          if (s >= 0 && this.fits(s, i)) {
            if (s === 0) {
              if (b === 1) v = 1;
            } else if (canE[s - 1] && pref[(s - 1) * W + (b - 1)]) {
              v = 1;
            }
          }
        }
        pref[i * W + b] = v;
      }
    }
    if (!pref[n * W + k]) return -1;
    suff.fill(0, 0, size);
    suff[n * W + k] = 1;
    for (let b = k; b >= 0; b--) {
      for (let i = n - 1; i >= 0; i--) {
        let v = 0;
        if (canE[i] && suff[(i + 1) * W + b]) v = 1;
        if (b < k) {
          const cb = clue[b];
          const e = i + cb;
          if (e <= n && this.fits(i, e)) {
            if (e === n) {
              if (b === k - 1) v = 1;
            } else if (canE[e] && suff[(e + 1) * W + (b + 1)]) {
              v = 1;
            }
          }
        }
        suff[i * W + b] = v;
      }
    }
    let changed = 0;
    for (let i = 0; i < n; i++) {
      if (line[i] !== UNKNOWN) continue;
      let pe = 0;
      if (canE[i]) {
        for (let b = 0; b <= k; b++) {
          if (pref[i * W + b] && suff[(i + 1) * W + b]) {
            pe = 1;
            break;
          }
        }
      }
      let pf = 0;
      for (let b = 0; b < k && !pf; b++) {
        const cb = clue[b];
        for (let s = i - cb + 1; s <= i; s++) {
          if (s < 0 || s + cb > n) continue;
          if (!this.fits(s, s + cb)) continue;
          const before = s === 0 ? b === 0 : canE[s - 1] && pref[(s - 1) * W + b];
          if (!before) continue;
          const e = s + cb;
          const after = e === n ? b === k - 1 : canE[e] && suff[(e + 1) * W + (b + 1)];
          if (after) {
            pf = 1;
            break;
          }
        }
      }
      if (!pe && !pf) return -1;
      if (pf && !pe) {
        line[i] = FILLED;
        changed = 1;
      } else if (pe && !pf) {
        line[i] = EMPTY;
        changed = 1;
      }
    }
    return changed;
  }

  // Number of placements of a line consistent with its known cells, capped.
  countPlacements(line, clue) {
    const n = line.length;
    const k = clue.length;
    const W = k + 1;
    const { cnt, canE } = this;
    this.work += n * W;
    if (this.work > this.budget) return -2;
    this.prep(line, n);
    const size = (n + 1) * W;
    cnt.fill(0, 0, size);
    cnt[0] = 1;
    for (let b = 0; b <= k; b++) {
      for (let i = 1; i <= n; i++) {
        let v = 0;
        if (canE[i - 1]) v += cnt[(i - 1) * W + b];
        if (b > 0) {
          const cb = clue[b - 1];
          const s = i - cb;
          if (s >= 0 && this.fits(s, i)) {
            if (s === 0) {
              if (b === 1) v += 1;
            } else if (canE[s - 1]) {
              v += cnt[(s - 1) * W + (b - 1)];
            }
          }
        }
        cnt[i * W + b] = v > COUNT_CAP ? COUNT_CAP : v;
      }
    }
    return cnt[n * W + k];
  }

  // All placements of a line (full cell arrays), or null when there are more
  // than `limit` of them. Only called when countPlacements already said the
  // count fits, so enumeration always terminates quickly.
  enumerate(line, clue, limit) {
    const n = line.length;
    const k = clue.length;
    const { canF, canE } = this;
    this.prep(line, n);
    const out = [];
    const cur = new Int8Array(n).fill(EMPTY);
    const suffix = new Int32Array(k + 1);
    for (let b = k - 1; b >= 0; b--) suffix[b] = suffix[b + 1] + clue[b] + 1;
    const rec = (b, pos) => {
      if (out.length >= limit) return;
      if (b === k) {
        for (let i = pos; i < n; i++) if (!canE[i]) return;
        out.push(cur.slice());
        return;
      }
      const cb = clue[b];
      const last = n - suffix[b] + 1;
      for (let s = pos; s <= last; s++) {
        let ok = true;
        for (let i = pos; i < s; i++) {
          if (!canE[i]) {
            ok = false;
            break;
          }
        }
        if (!ok) break;
        if (!this.fits(s, s + cb)) continue;
        if (s + cb < n && !canE[s + cb]) continue;
        for (let i = s; i < s + cb; i++) cur[i] = FILLED;
        rec(b + 1, s + cb + 1);
        for (let i = s; i < s + cb; i++) cur[i] = EMPTY;
        if (out.length >= limit) return;
      }
    };
    rec(0, 0);
    return out;
  }

  readLine(grid, isRow, i) {
    const { width, height, line } = this;
    if (isRow) {
      for (let x = 0; x < width; x++) line[x] = grid[i * width + x];
      return line.subarray(0, width);
    }
    for (let y = 0; y < height; y++) line[y] = grid[y * width + i];
    return line.subarray(0, height);
  }

  // Write a solved line back; returns the number of newly fixed cells.
  writeLine(grid, isRow, i, solved) {
    const { width } = this;
    let fixed = 0;
    if (isRow) {
      for (let x = 0; x < width; x++) {
        const v = solved[x];
        if (grid[i * width + x] === UNKNOWN && v !== UNKNOWN) {
          grid[i * width + x] = v;
          fixed++;
        }
      }
    } else {
      for (let y = 0; y < this.height; y++) {
        const v = solved[y];
        if (grid[y * width + i] === UNKNOWN && v !== UNKNOWN) {
          grid[y * width + i] = v;
          fixed++;
        }
      }
    }
    return fixed;
  }

  // Propagate to a fixed point over the lines in `seeds` (and any line that
  // changes afterwards). Returns 'solved' | 'ok' | 'bad' | 'abort'.
  propagate(grid, seeds) {
    const { inQueue } = this;
    const queue = [];
    let head = 0;
    for (const s of seeds) {
      if (!inQueue[s]) {
        inQueue[s] = 1;
        queue.push(s);
      }
    }
    while (head < queue.length) {
      const li = queue[head++];
      inQueue[li] = 0;
      const isRow = li < this.height;
      const i = isRow ? li : li - this.height;
      const clue = isRow ? this.rows[i] : this.cols[i];
      const line = this.readLine(grid, isRow, i);
      const r = this.lineSolve(line, clue);
      if (r === -1) return 'bad';
      if (r === -2) return 'abort';
      if (r === 1) {
        const fixed = this.writeLine(grid, isRow, i, line);
        this.unknown -= fixed;
        if (this.unknown === 0) return 'solved';
        // Enqueue every crossing line.
        if (isRow) {
          for (let x = 0; x < this.width; x++) {
            const cj = this.height + x;
            if (!inQueue[cj]) {
              inQueue[cj] = 1;
              queue.push(cj);
            }
          }
        } else {
          for (let y = 0; y < this.height; y++) {
            if (!inQueue[y]) {
              inQueue[y] = 1;
              queue.push(y);
            }
          }
        }
      }
    }
    return this.unknown === 0 ? 'solved' : 'ok';
  }

  allLines() {
    const out = [];
    for (let i = 0; i < this.nLines; i++) out.push(i);
    return out;
  }

  // Count unknown cells on one line.
  lineUnknown(grid, isRow, i) {
    let c = 0;
    if (isRow) {
      for (let x = 0; x < this.width; x++) if (grid[i * this.width + x] === UNKNOWN) c++;
    } else {
      for (let y = 0; y < this.height; y++) if (grid[y * this.width + i] === UNKNOWN) c++;
    }
    return c;
  }

  // One probing round: try every unknown cell of the most constrained line
  // both ways. Returns 'progress' | 'none' | 'bad' | 'abort' | 'solved'.
  // As a side effect it also records, in this.branchCell, the unknown cell
  // whose two trial values together constrain the grid most (largest
  // smaller fixed-count) — the best cell to branch on if probing stalls.
  probe(grid) {
    this.branchCell = null;
    let best = -1;
    let bestUnknown = Infinity;
    let bestIsRow = true;
    let bestI = 0;
    for (let y = 0; y < this.height; y++) {
      const u = this.lineUnknown(grid, true, y);
      if (u > 0 && u < bestUnknown) {
        bestUnknown = u;
        best = y;
        bestIsRow = true;
        bestI = y;
      }
    }
    for (let x = 0; x < this.width; x++) {
      const u = this.lineUnknown(grid, false, x);
      if (u > 0 && u < bestUnknown) {
        bestUnknown = u;
        best = this.height + x;
        bestIsRow = false;
        bestI = x;
      }
    }
    if (best < 0) return 'solved';
    const { width } = this;
    const cells = [];
    if (bestIsRow) {
      for (let x = 0; x < width; x++) if (grid[bestI * width + x] === UNKNOWN) cells.push([bestI * width + x, bestI, x]);
    } else {
      for (let y = 0; y < this.height; y++) if (grid[y * width + bestI] === UNKNOWN) cells.push([y * width + bestI, y, bestI]);
    }
    for (const [pos, y, x] of cells) {
      let fixedByValue = null;
      for (const v of [FILLED, EMPTY]) {
        const trial = grid.slice();
        trial[pos] = v;
        const savedUnknown = this.unknown;
        this.unknown = savedUnknown - 1;
        const r = this.propagate(trial, [y, this.height + x]);
        if (r === 'bad') {
          grid[pos] = 1 - v;
          this.unknown = savedUnknown - 1;
          return 'progress';
        }
        if (r === 'abort') {
          this.unknown = savedUnknown;
          return 'abort';
        }
        if (r === 'solved') {
          grid.set(trial);
          this.unknown = 0;
          return 'solved';
        }
        const fixed = savedUnknown - 1 - this.unknown;
        if (fixedByValue === null) fixedByValue = [fixed, 0];
        else fixedByValue[1] = fixed;
        this.unknown = savedUnknown;
      }
      // Both values survive: remember the most constraining cell as a
      // branching candidate (lookahead: the value that fixes more goes first).
      const lo = Math.min(fixedByValue[0], fixedByValue[1]);
      const hi = Math.max(fixedByValue[0], fixedByValue[1]);
      if (!this.branchCell || lo > this.branchCell.lo || (lo === this.branchCell.lo && hi > this.branchCell.hi)) {
        this.branchCell = {
          pos,
          y,
          x,
          lo,
          hi,
          first: fixedByValue[0] >= fixedByValue[1] ? FILLED : EMPTY,
        };
      }
    }
    return 'none';
  }

  // Pick the unsolved line with the fewest unknown cells, count only its
  // placements (counting every line each node would burn the whole budget).
  pickBranch(grid) {
    let best = null;
    for (let y = 0; y < this.height; y++) {
      const u = this.lineUnknown(grid, true, y);
      if (u > 0 && (!best || u < best.unknown)) best = { isRow: true, i: y, unknown: u };
    }
    for (let x = 0; x < this.width; x++) {
      const u = this.lineUnknown(grid, false, x);
      if (u > 0 && (!best || u < best.unknown)) best = { isRow: false, i: x, unknown: u };
    }
    if (!best) return null;
    const line = this.readLine(grid, best.isRow, best.i);
    const clue = best.isRow ? this.rows[best.i] : this.cols[best.i];
    const c = this.countPlacements(line, clue);
    if (c === -2) return { abort: true };
    return { ...best, count: c };
  }

  dfs(grid) {
    let r = this.propagate(grid, this.allLines());
    if (r !== 'ok') return r;
    for (let round = 0; round < PROBE_ROUNDS; round++) {
      const pr = this.probe(grid);
      if (pr === 'bad' || pr === 'abort') return pr;
      if (pr === 'solved') return 'solved';
      if (pr === 'none') break;
      r = this.propagate(grid, this.allLines());
      if (r !== 'ok') return r;
    }
    if (this.unknown === 0) return 'solved';
    const pick = this.pickBranch(grid);
    if (!pick) return 'solved';
    if (pick.abort) return 'abort';
    const { isRow, i } = pick;
    const clue = isRow ? this.rows[i] : this.cols[i];
    if (pick.count <= ENUM_LIMIT) {
      const line = this.readLine(grid, isRow, i);
      const placements = this.enumerate(line, clue, ENUM_LIMIT + 1);
      for (const p of placements) {
        const trial = grid.slice();
        const savedUnknown = this.unknown;
        const fixed = this.writeLine(trial, isRow, i, p);
        this.unknown = savedUnknown - fixed;
        const res = this.dfs(trial);
        if (res === 'solved') {
          grid.set(trial);
          this.unknown = 0;
          return 'solved';
        }
        if (res === 'abort') {
          this.unknown = savedUnknown;
          return 'abort';
        }
        this.unknown = savedUnknown;
      }
      return 'bad';
    }
    // Too many placements: branch on one cell — the most constraining cell
    // probing found (if it is still unknown), else the first unknown cell
    // of the chosen line. The value that fixed more during probing goes first.
    let pos = -1;
    let y = 0;
    let x = 0;
    let order = [FILLED, EMPTY];
    const bc = this.branchCell;
    if (bc && grid[bc.pos] === UNKNOWN) {
      pos = bc.pos;
      y = bc.y;
      x = bc.x;
      order = [bc.first, 1 - bc.first];
    } else if (isRow) {
      for (let xx = 0; xx < this.width; xx++) {
        if (grid[i * this.width + xx] === UNKNOWN) {
          pos = i * this.width + xx;
          y = i;
          x = xx;
          break;
        }
      }
    } else {
      for (let yy = 0; yy < this.height; yy++) {
        if (grid[yy * this.width + i] === UNKNOWN) {
          pos = yy * this.width + i;
          y = yy;
          x = i;
          break;
        }
      }
    }
    for (const v of order) {
      const trial = grid.slice();
      trial[pos] = v;
      const savedUnknown = this.unknown;
      this.unknown = savedUnknown - 1;
      const res = this.dfs(trial);
      if (res === 'solved') {
        grid.set(trial);
        this.unknown = 0;
        return 'solved';
      }
      if (res === 'abort') {
        this.unknown = savedUnknown;
        return 'abort';
      }
      this.unknown = savedUnknown;
    }
    return 'bad';
  }

  solve() {
    const grid = new Int8Array(this.width * this.height).fill(UNKNOWN);
    this.unknown = grid.length;
    this.work = 0;
    const r = this.dfs(grid);
    return { status: r, grid, work: this.work };
  }
}

function gridText(puzzle, grid) {
  const out = [];
  for (let y = 0; y < puzzle.height; y++) {
    let row = '';
    for (let x = 0; x < puzzle.width; x++) {
      row += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    }
    out.push(row);
  }
  return out.join('\n') + '\n';
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const puzzle = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const solver = new Puzzle(puzzle.width, puzzle.height, puzzle.rows, puzzle.cols);
  const { status, grid } = solver.solve();
  void status;
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
}
