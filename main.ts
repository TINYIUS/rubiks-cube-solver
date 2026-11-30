// Rubix — a Rubik's Cube solver for make.fun
// "Build the best Rubik's Cube solver, 29 November 2026" (rubiks-cube-solver-01-run-20261129)
//
// The program reads every scrambled cube under /input/<id>/cube.txt (a 54-letter
// facelet string in Kociemba's order, faces U, R, F, D, L, B) and writes one
// solution per cube to /output/<id>/solution.txt: moves separated by spaces,
// each a face letter with nothing, 2, or ' (half-turn metric: each counts one).
//
// Method: a two-phase solver in the style of Kociemba, written here from scratch.
// A cube is kept as cubies (corner/edge permutation and orientation). Phase 1
// drives the cube into the subgroup G1 (all corners and edges oriented, the four
// middle-slice edges back in the slice) using every face turn; phase 2 finishes
// it using only quarter turns of U and D and half turns of the other faces.
// Both phases are depth-first searches guided by pruning tables built at start-up
// by breadth-first search over small coordinates (corner twist, edge flip, slice
// position, corner permutation, edge permutation, slice permutation). For every
// cube several phase-1 routes are collected and each is finished in phase 2, and
// the shortest total is kept, so the answer is shorter than a single two-phase
// run. Search is cut off by a fixed node budget, never by the clock, so two runs
// of the program write the same bytes.
//
// Local run on the practice set:
//   mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube basics

const FACES = 'URFDLB';
const MOVE_NAMES = [
  'U', 'U2', "U'", 'R', 'R2', "R'",
  'F', 'F2', "F'", 'D', 'D2', "D'",
  'L', 'L2', "L'", 'B', 'B2', "B'",
];
// A move number is face * 3 + power: power 0 a quarter turn, 1 a half turn,
// 2 a counter-clockwise quarter turn. Faces in FACES order: U=0, R=1, F=2,
// D=3, L=4, B=5.

// The six clockwise quarter turns, as cubie permutation and orientation deltas.
// A turn m says: the cubie now at position `to` came from position m.cp[to]
// (corners) or m.ep[to] (edges), and its orientation gained m.co[to] (mod 3)
// or m.eo[to] (mod 2). Corners are numbered URF, UFL, ULB, UBR, DFR, DLF,
// DBL, DRB; edges UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR.
const BASE = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// The move that applies `a` and then `b`: the cubie landing at `to` after both
// came from b's source, which itself came from a's source at that spot.
function composeMove(a, b) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    cp[to] = a.cp[b.cp[to]];
    co[to] = (a.co[b.cp[to]] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    ep[to] = a.ep[b.ep[to]];
    eo[to] = (a.eo[b.ep[to]] + b.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

// All 18 moves: for each face, its quarter turn, then the half turn (the
// quarter turn composed with itself), then the counter-quarter turn.
const MOVES = [];
for (let f = 0; f < 6; f++) {
  let cur = BASE[f];
  for (let p = 0; p < 3; p++) {
    MOVES.push(cur);
    cur = composeMove(cur, BASE[f]);
  }
}

// A cube in cubie form: cp/co of 8 corners, ep/eo of 12 edges.
function solvedCubie() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function cloneCubie(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// Applies move `m` to the cubie state `c`, in place.
function applyMove(c, m) {
  const mv = MOVES[m];
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    cp[to] = c.cp[mv.cp[to]];
    co[to] = (c.co[mv.cp[to]] + mv.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    ep[to] = c.ep[mv.ep[to]];
    eo[to] = (c.eo[mv.ep[to]] + mv.eo[to]) % 2;
  }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}

function applyMoves(c, moves) {
  for (const m of moves) applyMove(c, m);
  return c;
}

// ------------------------------------------------------- small number helpers

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

// Binomial coefficients C(n, k) for n up to 12, k up to 4; 0 where n < k.
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push([]);
  for (let k = 0; k <= 4; k++) {
    if (k === 0) BINOM[n][k] = 1;
    else if (n < k) BINOM[n][k] = 0;
    else if (k === 1) BINOM[n][k] = n;
    else BINOM[n][k] = BINOM[n - 1][k - 1] + BINOM[n - 1][k];
  }
}

// The Lehmer code of a permutation `p` of 0..n-1: how many smaller entries
// sit to the right of each position, read as a factoradic number.
function permToIndex(p) {
  const n = p.length;
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    idx += smaller * FACT[n - 1 - i];
  }
  return idx;
}

// The permutation of 0..n-1 with Lehmer code `idx`.
function indexToPerm(idx, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = Math.floor(idx / f);
    idx -= q * f;
    p[i] = avail.splice(q, 1)[0];
  }
  return p;
}

// ------------------------------------------------------------ the coordinates
//
// Phase 1 watches three numbers: the corner twist (0..2186, the first seven
// corner orientations as base-3 digits), the edge flip (0..2047, the first
// eleven edge orientations as bits) and the slice (0..494, which four of the
// twelve edge slots hold the middle-slice edges FR, FL, BL, BR, ranked in
// colex order and counted down so the solved cube is 0). Phase 2 watches the
// permutation of the eight non-slice edges (0..40319) and the permutation of
// the four slice edges (0..23). Each coordinate is 0 on the solved cube.

function twistOf(co) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}

function coFromTwist(t) {
  const co = new Array(8).fill(0);
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    co[i] = t % 3;
    t = Math.floor(t / 3);
    sum += co[i];
  }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}

function flipOf(eo) {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + eo[i];
  return f;
}

function eoFromFlip(f) {
  const eo = new Array(12).fill(0);
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = f % 2;
    f = Math.floor(f / 2);
    sum += eo[i];
  }
  eo[11] = sum % 2;
  return eo;
}

// Rank of the four sorted slice-edge slots q0 < q1 < q2 < q3 in colex order,
// counted down from the solved combination: the solved cube, whose slice
// edges sit on the last four slots, has slice 0, like every other coordinate.
function sliceOf(ep) {
  const q = [];
  for (let slot = 0; slot < 12; slot++) if (ep[slot] >= 8) q.push(slot);
  return 494 - (BINOM[q[0]][1] + BINOM[q[1]][2] + BINOM[q[2]][3] + BINOM[q[3]][4]);
}

// The four slice-edge slots for a slice rank, ascending.
function slotsFromSlice(rank) {
  const colex = 494 - rank;
  const q = new Array(4);
  let r = colex;
  for (let k = 4; k >= 1; k--) {
    let s = k - 1;
    while (BINOM[s + 1][k] <= r) s++;
    q[k - 1] = s;
    r -= BINOM[s][k];
  }
  return q;
}

function cornerPermOf(cp) {
  return permToIndex(cp);
}

function edgePerm8Of(ep) {
  // The eight non-slice edge slots, in order UR, UF, UL, UB, DR, DF, DL, DB,
  // hold the eight non-slice edges; their Lehmer code is the coordinate.
  const p = [];
  for (let slot = 0; slot < 8; slot++) p.push(ep[slot]);
  return permToIndex(p);
}

function slicePermOf(ep) {
  const p = [];
  for (let slot = 8; slot < 12; slot++) p.push(ep[slot] - 8);
  return permToIndex(p);
}

// ------------------------------------------------- coordinate move tables
//
// For each coordinate, a table per move: newCoord = table[move][oldCoord].
// Each table is built by decoding the coordinate into a cubie state, turning
// that state with the move, and encoding the result again.

function buildTwistMoves() {
  const tabs = [];
  for (let m = 0; m < 18; m++) {
    const tab = new Uint16Array(2187);
    for (let t = 0; t < 2187; t++) {
      const c = solvedCubie();
      c.co = coFromTwist(t);
      applyMove(c, m);
      tab[t] = twistOf(c.co);
    }
    tabs.push(tab);
  }
  return tabs;
}

function buildFlipMoves() {
  const tabs = [];
  for (let m = 0; m < 18; m++) {
    const tab = new Uint16Array(2048);
    for (let f = 0; f < 2048; f++) {
      const c = solvedCubie();
      c.eo = eoFromFlip(f);
      applyMove(c, m);
      tab[f] = flipOf(c.eo);
    }
    tabs.push(tab);
  }
  return tabs;
}

function buildSliceMoves() {
  const tabs = [];
  for (let m = 0; m < 18; m++) {
    const tab = new Uint16Array(495);
    for (let s = 0; s < 495; s++) {
      const c = solvedCubie();
      const q = slotsFromSlice(s);
      // Rebuild the edge permutation from scratch: the slice edges, in
      // fixed order, on the ranked slots, and the non-slice edges, in fixed
      // order, on the rest. The slice coordinate only watches which slots
      // hold slice edges, so their order here does not matter.
      const ep = new Array(12);
      let n = 0;
      for (let slot = 0; slot < 12; slot++) {
        if (q.indexOf(slot) >= 0) ep[slot] = 8 + q.indexOf(slot);
        else ep[slot] = n++;
      }
      c.ep = ep;
      applyMove(c, m);
      tab[s] = sliceOf(c.ep);
    }
    tabs.push(tab);
  }
  return tabs;
}

// Phase 2 moves: quarter turns of U and D and half turns of R, L, F, B.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

function buildCornerPermMoves() {
  const tabs = [];
  for (const m of P2_MOVES) {
    const tab = new Uint16Array(40320);
    for (let p = 0; p < 40320; p++) {
      const c = solvedCubie();
      c.cp = indexToPerm(p, 8);
      applyMove(c, m);
      tab[p] = cornerPermOf(c.cp);
    }
    tabs.push(tab);
  }
  return tabs;
}

function buildEdgePerm8Moves() {
  const tabs = [];
  for (const m of P2_MOVES) {
    const tab = new Uint16Array(40320);
    for (let p = 0; p < 40320; p++) {
      const c = solvedCubie();
      const perm = indexToPerm(p, 8);
      for (let slot = 0; slot < 8; slot++) c.ep[slot] = perm[slot];
      applyMove(c, m);
      tab[p] = edgePerm8Of(c.ep);
    }
    tabs.push(tab);
  }
  return tabs;
}

function buildSlicePermMoves() {
  const tabs = [];
  for (const m of P2_MOVES) {
    const tab = new Uint16Array(24);
    for (let p = 0; p < 24; p++) {
      const c = solvedCubie();
      const perm = indexToPerm(p, 4);
      for (let i = 0; i < 4; i++) c.ep[8 + i] = 8 + perm[i];
      applyMove(c, m);
      tab[p] = slicePermOf(c.ep);
    }
    tabs.push(tab);
  }
  return tabs;
}

// ------------------------------------------------------------ pruning tables
//
// Breadth-first search from the solved coordinate over the move tables: the
// depth of a coordinate is the fewest moves that reach it, so it never
// overestimates how far the cube still is from the subgroup. Phase 1 tables
// search over all 18 moves; phase 2 tables over the 10 subgroup moves.

function bfsDepth(size, moveTabs) {
  const depth = new Int8Array(size).fill(-1);
  depth[0] = 0;
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const d = depth[cur];
    for (let k = 0; k < moveTabs.length; k++) {
      const nxt = moveTabs[k][cur];
      if (depth[nxt] < 0) {
        depth[nxt] = d + 1;
        queue[tail++] = nxt;
      }
    }
  }
  return depth;
}

// A combined pruning table for a pair of coordinates: the state is one
// number, a * sizeB + b, and a move steps both coordinates at once. The
// depth of the pair is far tighter than the deeper of the two alone, which
// is what keeps the phase-2 search small: the two coordinates together say
// much more about the distance than either does on its own.
function bfsPairDepth(sizeA, moveA, sizeB, moveB) {
  const n = sizeA * sizeB;
  const depth = new Int8Array(n).fill(-1);
  depth[0] = 0;
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / sizeB) | 0;
    const b = cur - a * sizeB;
    const d = depth[cur];
    for (let k = 0; k < moveA.length; k++) {
      const nxt = moveA[k][a] * sizeB + moveB[k][b];
      if (depth[nxt] < 0) {
        depth[nxt] = d + 1;
        queue[tail++] = nxt;
      }
    }
  }
  return depth;
}

// Tables are built once, at start-up, and shared by every cube of the set.
let TW_M = null;
let FL_M = null;
let SL_M = null;
let CP_M = null;
let EP_M = null;
let SP_M = null;
let TW_D = null;
let FL_D = null;
let SL_D = null;
let CP_D = null;
let EP_D = null;
let SP_D = null;
let CPSP_D = null;
let EPSP_D = null;
let TWSL_D = null;
let FLSL_D = null;

function buildTables() {
  TW_M = buildTwistMoves();
  FL_M = buildFlipMoves();
  SL_M = buildSliceMoves();
  CP_M = buildCornerPermMoves();
  EP_M = buildEdgePerm8Moves();
  SP_M = buildSlicePermMoves();
  TW_D = bfsDepth(2187, TW_M);
  FL_D = bfsDepth(2048, FL_M);
  SL_D = bfsDepth(495, SL_M);
  CP_D = bfsDepth(40320, CP_M);
  EP_D = bfsDepth(40320, EP_M);
  SP_D = bfsDepth(24, SP_M);
  // Phase 2's search leans on the paired tables: the corner permutation
  // together with the slice permutation, and the edge permutation together
  // with the slice permutation, each over the 10 subgroup moves.
  CPSP_D = bfsPairDepth(40320, CP_M, 24, SP_M);
  EPSP_D = bfsPairDepth(40320, EP_M, 24, SP_M);
  // Phase 1's search leans on its own paired tables: the corner twist
  // together with the slice, and the edge flip together with the slice,
  // each over all 18 moves. The deeper of the two is a far tighter bound
  // than the deepest of the three alone, so the search wastes little on
  // depths that hold no route into the subgroup.
  TWSL_D = bfsPairDepth(2187, TW_M, 495, SL_M);
  FLSL_D = bfsPairDepth(2048, FL_M, 495, SL_M);
}

// The phase-1 bound for a state: the deeper of the two paired tables.
function phase1Bound(tw, fl, sl) {
  return Math.max(TWSL_D[tw * 495 + sl], FLSL_D[fl * 495 + sl]);
}

// ------------------------------------------------------------------ searching
//
// Both phases are depth-first searches with iterative deepening, pruned by the
// tables: a state is abandoned when the deepest of its coordinates says more
// moves are needed than the search has left. Moves never repeat a face twice
// in a row. The budget counts search nodes, never the clock, so the search is
// the same on every run.

function phase1Collect(tw, fl, sl, limit, maxSolutions, rot, budget, out, callLimit) {
  const stopAt = Math.min(budget.limit, budget.used + (callLimit === undefined ? Infinity : callLimit));
  const path = new Int8Array(limit);
  let found = 0;
  function dfs(t, f, s, depth, prevFace) {
    if (found >= maxSolutions || budget.used >= stopAt) return;
    budget.used++;
    const h = phase1Bound(t, f, s);
    if (h > limit - depth) return;
    if (depth === limit) {
      if (t === 0 && f === 0 && s === 0) {
        out.push(Array.from(path));
        found++;
      }
      return;
    }
    for (let k = 0; k < 18; k++) {
      const m = (k + rot) % 18;
      const face = (m / 3) | 0;
      if (face === prevFace) continue;
      path[depth] = m;
      dfs(TW_M[m][t], FL_M[m][f], SL_M[m][s], depth + 1, face);
      if (found >= maxSolutions || budget.used >= stopAt) return;
    }
  }
  dfs(tw, fl, sl, 0, -1);
  return found;
}

// The shortest phase-2 finish for a subgroup state, or null when none fits
// inside `cap` moves. Depth-first, deepening from the pruning lower bound:
// the bound is the deeper of the two paired tables (corner permutation with
// the slice permutation, edge permutation with the slice permutation). The
// call's node allowance bounds the work: a route whose finishing levels
// resist is abandoned, not chased.
function phase2Solve(cp, ep, sp, cap, budget, callLimit) {
  const stopAt = Math.min(budget.limit, budget.used + (callLimit === undefined ? Infinity : callLimit));
  const h0 = Math.max(CPSP_D[cp * 24 + sp], EPSP_D[ep * 24 + sp]);
  for (let limit = h0; limit <= cap; limit++) {
    const path = new Int8Array(limit);
    let answer = null;
    function dfs(c, e, s, depth, prevFace) {
      if (answer !== null || budget.used >= stopAt) return;
      budget.used++;
      const h = Math.max(CPSP_D[c * 24 + s], EPSP_D[e * 24 + s]);
      if (h > limit - depth) return;
      if (depth === limit) {
        if (c === 0 && e === 0 && s === 0) answer = Array.from(path);
        return;
      }
      for (let k = 0; k < 10; k++) {
        const m = P2_MOVES[k];
        const face = (m / 3) | 0;
        if (face === prevFace) continue;
        path[depth] = m;
        dfs(CP_M[k][c], EP_M[k][e], SP_M[k][s], depth + 1, face);
        if (answer !== null || budget.used >= stopAt) return;
      }
    }
    dfs(cp, ep, sp, 0, -1);
    if (answer !== null) return answer;
    if (budget.used >= stopAt) return null;
  }
  return null;
}

// Any phase-2 finish for a subgroup state, found by one depth-first search
// capped at `cap` moves: the first route the search meets that finishes in
// time, not necessarily the shortest one. Used only as a last resort, when
// the shortest finish resisted every route tried, so the cube is answered
// somehow.
function phase2First(cp, ep, sp, cap, budget, callLimit) {
  const stopAt = Math.min(budget.limit, budget.used + (callLimit === undefined ? Infinity : callLimit));
  const path = new Int8Array(cap);
  let answer = null;
  function dfs(c, e, s, depth, prevFace) {
    if (answer !== null || budget.used >= stopAt) return;
    budget.used++;
    const h = Math.max(CPSP_D[c * 24 + s], EPSP_D[e * 24 + s]);
    if (h > cap - depth) return;
    if (c === 0 && e === 0 && s === 0) {
      answer = Array.from(path.slice(0, depth));
      return;
    }
    if (depth === cap) return;
    for (let k = 0; k < 10; k++) {
      const m = P2_MOVES[k];
      const face = (m / 3) | 0;
      if (face === prevFace) continue;
      path[depth] = m;
      dfs(CP_M[k][c], EP_M[k][e], SP_M[k][s], depth + 1, face);
      if (answer !== null || budget.used >= stopAt) return;
    }
  }
  dfs(cp, ep, sp, 0, -1);
  return answer;
}

// Merges neighbouring turns of one face (U U -> U2, U U' -> nothing, and so
// on), which also catches a merge across the phase 1 / phase 2 boundary.
function simplify(moves) {
  const out = [];
  const quarters = (m) => (m % 3 === 0 ? 1 : m % 3 === 1 ? 2 : 3);
  for (const m of moves) {
    const face = (m / 3) | 0;
    if (out.length > 0 && ((out[out.length - 1] / 3) | 0) === face) {
      const sum = (quarters(out[out.length - 1]) + quarters(m)) % 4;
      if (sum === 0) out.pop();
      else out[out.length - 1] = face * 3 + (sum === 1 ? 0 : sum === 2 ? 1 : 2);
    } else {
      out.push(m);
    }
  }
  return out;
}

// Solves one cube and returns its move numbers, shortest of the routes tried.
// `budget` is the cube's own node allowance. Every single attempt is capped
// on its own, so one hard route cannot eat the allowance and leave the cube
// unanswered: a route whose phase 2 resists is dropped and the next is tried,
// and a generous last attempt always produces some answer.
function solveCube(start, budget) {
  const tw = twistOf(start.co);
  const fl = flipOf(start.eo);
  const sl = sliceOf(start.ep);
  if (tw === 0 && fl === 0 && sl === 0 && isSolved(start)) return [];
  const h0 = phase1Bound(tw, fl, sl);

  // The smallest phase-1 depth that reaches the subgroup at all. The
  // pruning bound h0 is only a lower bound; the true depth is usually a
  // few moves above it, so probe upward until a route is found.
  let d1 = -1;
  for (let lim = h0; lim <= 14 && budget.used < budget.limit; lim++) {
    const probe = [];
    if (phase1Collect(tw, fl, sl, lim, 1, 0, budget, probe, 2000000) > 0) {
      d1 = lim;
      break;
    }
  }
  if (d1 < 0) return null;

  let best = null;
  const consider = (p1, callLimit) => {
    const mid = cloneCubie(start);
    applyMoves(mid, p1);
    const cp = cornerPermOf(mid.cp);
    const ep = edgePerm8Of(mid.ep);
    const sp = slicePermOf(mid.ep);
    const cap = best === null ? 18 : Math.min(18, best.length - p1.length);
    if (Math.max(CPSP_D[cp * 24 + sp], EPSP_D[ep * 24 + sp]) > cap) return;
    const p2 = phase2Solve(cp, ep, sp, cap, budget, callLimit);
    if (p2 === null) return;
    const total = simplify(p1.concat(p2));
    if (best === null || total.length < best.length) best = total;
  };

  // Routes at one phase-1 depth, gathered in batches whose move order is
  // rotated: one depth-first enumeration finds routes that share long
  // prefixes, so batches from different orders are genuinely different
  // routes, and different routes finish differently.
  const gather = (depth, total) => {
    const out = [];
    for (const rot of [0, 5, 10, 15]) {
      if (out.length >= total || budget.used >= budget.limit) break;
      phase1Collect(tw, fl, sl, depth, Math.ceil(total / 4), rot, budget, out, 2000000);
    }
    return out;
  };

  // Several phase-1 routes at the smallest depth, each finished in phase 2.
  // The first routes found are not always the ones that finish shortest.
  // The first route gets a generous allowance: a good answer early makes
  // every later cap tighter, and tighter caps are cheaper to search.
  const routes = gather(d1, 16);
  for (let i = 0; i < routes.length; i++) {
    consider(routes[i], i === 0 ? 3000000 : 1500000);
    if (best !== null && best.length <= 18) break;
    if (budget.used >= budget.limit) break;
  }

  // If the answer is still long, try deeper phase-1 routes: a longer first
  // phase can leave a much shorter second one.
  for (let extra = 1; extra <= 3 && budget.used < budget.limit; extra++) {
    if (best !== null && best.length <= 19) break;
    const more = gather(d1 + extra, 16);
    for (const r of more) {
      consider(r, 1500000);
      if (best !== null && best.length <= 18) break;
      if (budget.used >= budget.limit) break;
    }
  }

  // No answer yet: finish the first route found any way the search can,
  // with a wide cap and a generous allowance, so the cube is answered somehow.
  if (best === null && routes.length > 0) {
    const mid = cloneCubie(start);
    applyMoves(mid, routes[0]);
    const p2 = phase2First(
      cornerPermOf(mid.cp), edgePerm8Of(mid.ep), slicePermOf(mid.ep),
      20, budget, 8000000,
    );
    if (p2 !== null) best = simplify(routes[0].concat(p2));
  }
  if (best === null) {
    const fallback = [];
    phase1Collect(tw, fl, sl, d1, 1, 0, budget, fallback, 2000000);
    if (fallback.length > 0) {
      const mid = cloneCubie(start);
      applyMoves(mid, fallback[0]);
      const p2 = phase2First(
        cornerPermOf(mid.cp), edgePerm8Of(mid.ep), slicePermOf(mid.ep),
        20, budget, 8000000,
      );
      if (p2 !== null) best = simplify(fallback[0].concat(p2));
    }
  }
  return best;
}

// ------------------------------------------------------- reading the cube.txt
//
// The facelet string is Kociemba's: faces U, R, F, D, L, B, nine facelets
// each, read row by row as the face is seen from outside, U up for the side
// faces. A facelet index is 9 * face + position - 1:
//
//              U1 U2 U3
//              U4 U5 U6
//              U7 U8 U9
//    L1 L2 L3  F1 F2 F3  R1 R2 R3  B1 B2 B3
//    L4 L5 L6  F4 F5 F6  R4 R5 R6  B4 B5 B6
//    L7 L8 L9  F7 F8 F9  R7 R8 R9  B7 B8 B9
//              D1 D2 D3
//              D4 D5 D6
//              D7 D8 D9

function facelet(face, n) {
  return 9 * FACES.indexOf(face) + n - 1;
}

// The three facelets of each corner, in the order the corner's own colours
// are named: URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB.
const CORNER_FACELET = [
  [facelet('U', 9), facelet('R', 1), facelet('F', 3)],
  [facelet('U', 7), facelet('F', 1), facelet('L', 3)],
  [facelet('U', 1), facelet('L', 1), facelet('B', 3)],
  [facelet('U', 3), facelet('B', 1), facelet('R', 3)],
  [facelet('D', 3), facelet('F', 9), facelet('R', 7)],
  [facelet('D', 1), facelet('L', 9), facelet('F', 7)],
  [facelet('D', 7), facelet('B', 9), facelet('L', 7)],
  [facelet('D', 9), facelet('R', 9), facelet('B', 7)],
];
// The two facelets of each edge: UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR.
const EDGE_FACELET = [
  [facelet('U', 6), facelet('R', 2)],
  [facelet('U', 8), facelet('F', 2)],
  [facelet('U', 4), facelet('L', 2)],
  [facelet('U', 2), facelet('B', 2)],
  [facelet('D', 6), facelet('R', 8)],
  [facelet('D', 2), facelet('F', 8)],
  [facelet('D', 4), facelet('L', 8)],
  [facelet('D', 8), facelet('B', 8)],
  [facelet('F', 6), facelet('R', 4)],
  [facelet('F', 4), facelet('L', 6)],
  [facelet('B', 6), facelet('L', 4)],
  [facelet('B', 4), facelet('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The cube a facelet string names, or null when no cube can wear it: the
// centres must match their faces, every corner and edge must be one of the
// real pieces, none twice, and the string must round-trip exactly.
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubie();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}

// The facelet string of a cubie state.
function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) {
      out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) {
      out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
    }
  }
  return out.join('');
}

// ---------------------------------------------------------------------- main
//
// One run answers the whole set. The search budget is a fixed number of
// nodes, shared out between the ten cubes so no one cube can eat the lot,
// and every single attempt is capped on its own, so the run is deterministic
// and fits the wall: the budget, not the clock, decides how long the search
// runs.

const TOTAL_NODE_BUDGET = 200000000;

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  buildTables();
  const ids = readdirSync(I).sort();
  let spent = 0;
  for (let n = 0; n < ids.length; n++) {
    const id = ids[n];
    let facelets = null;
    try {
      facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    } catch {
      continue;
    }
    const start = fromFacelets(facelets);
    let moves = [];
    if (start !== null) {
      // This cube's share of what is left: at least enough for one solid
      // attempt, at most a share that leaves the later cubes their own.
      const left = TOTAL_NODE_BUDGET - spent;
      const share = Math.floor(left / (ids.length - n));
      const budget = { used: 0, limit: Math.min(25000000, Math.max(4000000, share)) };
      const solved = solveCube(start, budget);
      spent += budget.used;
      if (solved !== null) {
        // Never write a solution that does not solve the cube: replay it.
        const check = cloneCubie(start);
        applyMoves(check, solved);
        if (isSolved(check)) moves = solved;
      }
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(
      join(O, id, 'solution.txt'),
      moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n',
    );
  }
}

main();
