// Rubik's Cube solver, two-phase (Kociemba) with a deeper, optimal-seeking phase 2.
//
// Approach: phase 1 by iterative deepening into the subgroup H = <U, D, R2, F2, L2, B2>,
// then phase 2 inside H by IDA* with strong pruning (corner-permutation and edge-permutation
// tables, move ordering by heuristic gain). Every phase-1 solution found is tried in phase 2,
// and the search keeps the shortest total found within a fixed NODE budget (never the clock),
// so two runs on one set are byte-identical. The solver also tries the cube under the two
// other whole-cube axis orientations and keeps the best of them.
//
// Written from scratch for this bounty: cubie model, coordinates, move tables and pruning
// tables are built at startup from the cube geometry below. Node 22, standard library only,
// no network, no clock, no environment reads.
//
// Usage (as the grader runs it): node main.ts, with /input/<id>/cube.txt and /output/<id>/.
// MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR override the directories (local runs).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const FACE_IDX = { U: 0, R: 1, F: 2, D: 3, L: 4, B: 5 };

// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB, DR, DF, DL, DB,
// FR, FL, BL, BR. A corner/edge is named by the faces it carries, in the order below.
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// Facelet index of face `f` (0..5), position n (1..9) in Kociemba's net order.
const fl = (f, n) => 9 * f + n - 1;
// For each corner position, its three facelets: [U/D facelet, then the other two clockwise].
const CORNER_FACELET = [
  [fl(0, 9), fl(1, 1), fl(2, 3)], [fl(0, 7), fl(2, 1), fl(4, 3)],
  [fl(0, 1), fl(4, 1), fl(5, 3)], [fl(0, 3), fl(5, 1), fl(1, 3)],
  [fl(3, 3), fl(2, 9), fl(1, 7)], [fl(3, 1), fl(4, 9), fl(2, 7)],
  [fl(3, 7), fl(5, 9), fl(4, 7)], [fl(3, 9), fl(1, 9), fl(5, 7)],
];
const EDGE_FACELET = [
  [fl(0, 6), fl(1, 2)], [fl(0, 8), fl(2, 2)], [fl(0, 4), fl(4, 2)], [fl(0, 2), fl(5, 2)],
  [fl(3, 6), fl(1, 8)], [fl(3, 2), fl(2, 8)], [fl(3, 4), fl(4, 8)], [fl(3, 8), fl(5, 8)],
  [fl(2, 6), fl(1, 4)], [fl(2, 4), fl(4, 6)], [fl(5, 6), fl(4, 4)], [fl(5, 4), fl(1, 6)],
];

// The six clockwise quarter turns, as cubie permutations and orientation deltas.
// `cp[to]` is the corner that moves INTO position `to`; `co[to]` the twist it gains there
// (0 = U/D sticker stays on U/D, 1/2 = it turns). Same reading for edges (eo is 0/1).
// Derived from the facelet geometry above: a quarter turn cycles the four corners and the
// four edges of its face, and twists/flips exactly the cubies that leave the U/D faces.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// A cube in cubie form, on plain arrays so the search can reuse scratch cubes.
function newCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

function copyCube(dst, src) {
  for (let i = 0; i < 8; i++) { dst.cp[i] = src.cp[i]; dst.co[i] = src.co[i]; }
  for (let i = 0; i < 12; i++) { dst.ep[i] = src.ep[i]; dst.eo[i] = src.eo[i]; }
  return dst;
}

// this = this * m (apply the basic turn m to the cube in place).
function cornerMultiply(c, m) {
  const cp = c.cp, co = c.co;
  const ncp = new Array(8), nco = new Array(8);
  for (let to = 0; to < 8; to++) { const from = m.cp[to]; ncp[to] = cp[from]; nco[to] = (co[from] + m.co[to]) % 3; }
  c.cp = ncp; c.co = nco;
}
function edgeMultiply(c, m) {
  const ep = c.ep, eo = c.eo;
  const nep = new Array(12), neo = new Array(12);
  for (let to = 0; to < 12; to++) { const from = m.ep[to]; nep[to] = ep[from]; neo[to] = (eo[from] + m.eo[to]) % 2; }
  c.ep = nep; c.eo = neo;
}
function applyBasic(c, face) { cornerMultiply(c, BASIC[face]); edgeMultiply(c, BASIC[face]); }

// Move number m = face*3 + power (0 quarter, 1 half, 2 counter-quarter).
function applyMove(c, m) {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyBasic(c, face);
}

// Allocation-free turns, for the phase-1 replays (tens of thousands per cube): the
// allocating version above would spend the search's time in the garbage collector.
const TMP_CP = new Array(8), TMP_CO = new Array(8), TMP_EP = new Array(12), TMP_EO = new Array(12);
function applyBasicInPlace(c, face) {
  const m = BASIC[face];
  const cp = c.cp, co = c.co, ep = c.ep, eo = c.eo;
  for (let to = 0; to < 8; to++) { const from = m.cp[to]; TMP_CP[to] = cp[from]; TMP_CO[to] = (co[from] + m.co[to]) % 3; }
  for (let to = 0; to < 8; to++) { cp[to] = TMP_CP[to]; co[to] = TMP_CO[to]; }
  for (let to = 0; to < 12; to++) { const from = m.ep[to]; TMP_EP[to] = ep[from]; TMP_EO[to] = (eo[from] + m.eo[to]) % 2; }
  for (let to = 0; to < 12; to++) { ep[to] = TMP_EP[to]; eo[to] = TMP_EO[to]; }
}
function applyMoveInPlace(c, m) {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyBasicInPlace(c, face);
}
function applyMoves(c, moves) { for (const m of moves) applyMove(c, m); }

function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

// The cube a 54-letter facelet string names, or null when it names none a cube can be in.
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = newCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j; c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j; c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------------------------------------------------------------- coordinates
// A coordinate is a number that names one aspect of a cube, with get/set on the cubie
// arrays. The twist (corner orientation, 3^7), flip (edge orientation, 2^11), FRtoBR
// (where the four slice edges sit, and in which order: C(12,4)*24), URFtoDLF (where six
// corners sit, and in which order: C(8,6)*720), URtoDF (where six non-slice edges sit,
// C(8,6)*720, meaningful once phase 1 has put the slice edges in place), URtoUL and
// UBtoDF (where three edges sit, C(12,3)*6 each; the two merge into URtoDF).

const CNK = (() => {
  const t = [];
  for (let n = 0; n <= 12; n++) { t[n] = []; for (let k = 0; k <= 12; k++) t[n][k] = 0; }
  for (let n = 0; n <= 12; n++) { t[n][0] = 1; t[n][n] = 1; for (let k = 1; k < n; k++) t[n][k] = t[n - 1][k - 1] + t[n - 1][k]; }
  return t;
})();
const cnk = (n, k) => (n < k || k < 0 ? 0 : CNK[n][k]);
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040];

// Combination index of sorted positions p[0..k-1] (combinadic): sum C(p[i], i+1).
function combIndex(pos) {
  let a = 0;
  for (let i = 0; i < pos.length; i++) a += cnk(pos[i], i + 1);
  return a;
}
// Positions (sorted ascending) of combination index a, choosing k out of n.
function combDecode(a, k, n) {
  const pos = new Array(k);
  for (let i = k - 1; i >= 0; i--) {
    let p = i; // smallest p with C(p, i+1) <= a, and p < pos[i+1]
    while (p + 1 < n && cnk(p + 1, i + 1) <= a) p++;
    pos[i] = p;
    a -= cnk(p, i + 1);
  }
  return pos;
}
// Lehmer index of seq (a permutation of `values`, in position order).
function permIndex(seq, values) {
  const rest = values.slice();
  let b = 0;
  for (let i = 0; i < seq.length; i++) {
    const j = rest.indexOf(seq[i]);
    b = b * (seq.length - i) + j;
    rest.splice(j, 1);
  }
  return b;
}
// The permutation of `values` with Lehmer index b.
function permDecode(b, values) {
  const rest = values.slice();
  const seq = new Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const f = FACT[values.length - 1 - i];
    const j = (b / f) | 0;
    b %= f;
    seq[i] = rest[j];
    rest.splice(j, 1);
  }
  return seq;
}

// --- twist / flip ---
function twistGet(c) { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + c.co[i]; return v; }
function twistSet(c, v) {
  let s = 0;
  for (let i = 6; i >= 0; i--) { c.co[i] = v % 3; s += c.co[i]; v = (v / 3) | 0; }
  c.co[7] = (3 - (s % 3)) % 3;
}
function flipGet(c) { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i]; return v; }
function flipSet(c, v) {
  let s = 0;
  for (let i = 10; i >= 0; i--) { c.eo[i] = v % 2; s += c.eo[i]; v = (v / 2) | 0; }
  c.eo[11] = (2 - (s % 2)) % 2;
}

// --- FRtoBR: positions of slice edges 8..11, and their order ---
// The combination counts positions from the END (position 11 is "first"), so the
// solved cube -- slice edges in positions 8..11 -- has index 0, and the pruning
// tables' breadth-first search from 0 measures distance to the solved slice.
function frtoBRGet(c) {
  const pos = [], val = [];
  for (let p = 0; p < 12; p++) if (c.ep[p] >= 8) { pos.push(p); val.push(c.ep[p]); }
  const q = [11 - pos[3], 11 - pos[2], 11 - pos[1], 11 - pos[0]];
  return combIndex(q) * 24 + permIndex(val, [8, 9, 10, 11]);
}
function frtoBRSet(c, idx) {
  const q = combDecode((idx / 24) | 0, 4, 12);
  const pos = [11 - q[3], 11 - q[2], 11 - q[1], 11 - q[0]];
  const val = permDecode(idx % 24, [8, 9, 10, 11]);
  const rest = [0, 1, 2, 3, 4, 5, 6, 7];
  let ri = 0;
  for (let p = 0; p < 12; p++) {
    const k = pos.indexOf(p);
    c.ep[p] = k >= 0 ? val[k] : rest[ri++];
  }
  for (let i = 0; i < 12; i++) c.eo[i] = 0;
}

// --- URFtoDLF: positions of corners 0..5, and their order ---
function urftoDLFGet(c) {
  const pos = [], val = [];
  for (let p = 0; p < 8; p++) if (c.cp[p] <= 5) { pos.push(p); val.push(c.cp[p]); }
  return combIndex(pos) * 720 + permIndex(val, [0, 1, 2, 3, 4, 5]);
}
function urftoDLFSet(c, idx) {
  const pos = combDecode((idx / 720) | 0, 6, 8);
  const val = permDecode(idx % 720, [0, 1, 2, 3, 4, 5]);
  const rest = [6, 7];
  let ri = 0;
  for (let p = 0; p < 8; p++) {
    const k = pos.indexOf(p);
    c.cp[p] = k >= 0 ? val[k] : rest[ri++];
  }
  for (let i = 0; i < 8; i++) c.co[i] = 0;
}

// --- URtoDF: positions of edges 0..5, and their order (valid in the subgroup H) ---
function urtoDFGet(c) {
  const pos = [], val = [];
  for (let p = 0; p < 12; p++) if (c.ep[p] <= 5) { pos.push(p); val.push(c.ep[p]); }
  return combIndex(pos) * 720 + permIndex(val, [0, 1, 2, 3, 4, 5]);
}
function urtoDFSet(c, idx) {
  const pos = combDecode((idx / 720) | 0, 6, 8);
  const val = permDecode(idx % 720, [0, 1, 2, 3, 4, 5]);
  const rest = [6, 7, 8, 9, 10, 11];
  let ri = 0;
  for (let p = 0; p < 12; p++) {
    const k = pos.indexOf(p);
    c.ep[p] = k >= 0 ? val[k] : rest[ri++];
  }
  for (let i = 0; i < 12; i++) c.eo[i] = 0;
}

// --- URtoUL / UBtoDF: positions of three edges, and their order ---
function mkEdge3Get(lo) {
  return (c) => {
    const pos = [], val = [];
    for (let p = 0; p < 12; p++) if (c.ep[p] >= lo && c.ep[p] <= lo + 2) { pos.push(p); val.push(c.ep[p]); }
    return combIndex(pos) * 6 + permIndex(val, [lo, lo + 1, lo + 2]);
  };
}
function mkEdge3Set(lo) {
  return (c, idx) => {
    const pos = combDecode((idx / 6) | 0, 3, 12);
    const val = permDecode(idx % 6, [lo, lo + 1, lo + 2]);
    const rest = [];
    for (let e = 0; e < 12; e++) if (e < lo || e > lo + 2) rest.push(e);
    let ri = 0;
    for (let p = 0; p < 12; p++) {
      const k = pos.indexOf(p);
      c.ep[p] = k >= 0 ? val[k] : rest[ri++];
    }
    for (let i = 0; i < 12; i++) c.eo[i] = 0;
  };
}
const urtoULGet = mkEdge3Get(0);
const ubtoDFGet = mkEdge3Get(3);
const urtoULSet = mkEdge3Set(0);
const ubtoDFSet = mkEdge3Set(3);

// Corner parity (even/odd permutation of the eight corners).
function cornerParity(c) {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
}

const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_FRTOBR = 11880;
const N_URFTODLF = 20160, N_URTODF = 20160, N_EDGE3 = 1320;

// Move table for one coordinate: table[i*18 + m] is the coordinate after move m.
function buildMoveTable(get, set, size) {
  const table = new Int32Array(size * 18);
  const c = newCube();
  for (let i = 0; i < size; i++) {
    set(c, i);
    for (let f = 0; f < 6; f++) {
      for (let p = 0; p < 3; p++) {
        applyBasic(c, f);
        table[i * 18 + f * 3 + p] = get(c);
      }
      applyBasic(c, f); // fourth turn restores the set state
    }
  }
  return table;
}

// ---------------------------------------------------------------- pruning tables
// A pruning table holds, for every value of a coordinate combination, a lower bound on
// the moves still needed: built by breadth-first search from the solved value, over the
// moves the phase allows. Phase 1 combines the slice with the twist and with the flip;
// phase 2 combines the slice with each permutation coordinate and the corner parity.

const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16]; // U U2 U' R2 F2 D D2 D' L2 B2
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// The moves allowed after a move of face `last` (6 = none yet): never the same face
// twice running, and opposite faces only in the order U D, R L, F B.
function nextMoves(last, phase2) {
  const out = [];
  const pool = phase2 ? MOVES2 : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
  for (const m of pool) {
    const f = (m / 3) | 0;
    if (last !== 6 && (f === last || f === last - 3)) continue;
    out.push(m);
  }
  return out;
}
const NEXT1 = Array.from({ length: 7 }, (_, last) => nextMoves(last, false));
const NEXT2 = Array.from({ length: 7 }, (_, last) => nextMoves(last, true));

// Corner parity flips on every quarter turn (a 4-cycle of corners), never on a half turn.
const PARITY_FLIP = new Uint8Array(18);
for (let m = 0; m < 18; m++) PARITY_FLIP[m] = (m % 3) !== 1 ? 1 : 0;

function buildPruning(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const i = queue[head++];
    const d = table[i];
    for (let k = 0; k < moves.length; k++) {
      const j = next(i, moves[k]);
      if (table[j] === 255) { table[j] = d + 1; queue[tail++] = j; }
    }
  }
  return table;
}

const T = {};
function initTables() {
  if (T.ready) return;
  T.twist = buildMoveTable(twistGet, twistSet, N_TWIST);
  T.flip = buildMoveTable(flipGet, flipSet, N_FLIP);
  T.frtoBR = buildMoveTable(frtoBRGet, frtoBRSet, N_FRTOBR);
  T.urftoDLF = buildMoveTable(urftoDLFGet, urftoDLFSet, N_URFTODLF);
  T.urtoDF = buildMoveTable(urtoDFGet, urtoDFSet, N_URTODF);
  const ALL18 = Array.from({ length: 18 }, (_, m) => m);
  // Slice transitions use the FRtoBR representative with permutation part 0: where the
  // slice edges sit after a move depends only on where they sat, never on their order.
  T.sliceTwist = buildPruning(N_SLICE * N_TWIST, ALL18, (i, m) => {
    const slice = i % N_SLICE, twist = (i / N_SLICE) | 0;
    return T.twist[twist * 18 + m] * N_SLICE + ((T.frtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceFlip = buildPruning(N_SLICE * N_FLIP, ALL18, (i, m) => {
    const slice = i % N_SLICE, flip = (i / N_SLICE) | 0;
    return T.flip[flip * 18 + m] * N_SLICE + ((T.frtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  // Combined twist x flip pruning: the exact distance in the (twist, flip) product
  // graph. It sees what the separate slice tables cannot -- twist and flip interfering
  // with each other -- and prunes phase-1 branches the other tables let through.
  // Built by breadth-first search over 2187 x 2048 states (dedicated loop: the generic
  // closure version costs a function call per transition here).
  T.twistFlip = (() => {
    const size = N_TWIST * N_FLIP;
    const table = new Uint8Array(size).fill(255);
    table[0] = 0;
    const queue = new Int32Array(size);
    let head = 0, tail = 0;
    queue[tail++] = 0;
    while (head < tail) {
      const i = queue[head++];
      const d = table[i];
      const twist = (i / N_FLIP) | 0, flip = i % N_FLIP;
      for (let m = 0; m < 18; m++) {
        const j = T.twist[twist * 18 + m] * N_FLIP + T.flip[flip * 18 + m];
        if (table[j] === 255) { table[j] = d + 1; queue[tail++] = j; }
      }
    }
    return table;
  })();
  // In phase 2 the slice edges never leave the middle layer, so their positions are
  // fixed and only their ORDER varies: the phase-2 tables are indexed by that order
  // (the FRtoBR coordinate itself, 0..23 in H) together with the permutation and parity.
  T.sliceURFtoDLFParity = buildPruning(24 * N_URFTODLF * 2, MOVES2, (i, m) => {
    const parity = i % 2, order = ((i / 2) | 0) % 24, urf = ((i / 2 / 24) | 0);
    return (T.urftoDLF[urf * 18 + m] * 24 + T.frtoBR[order * 18 + m]) * 2 + (parity ^ PARITY_FLIP[m]);
  });
  T.sliceURtoDFParity = buildPruning(24 * N_URTODF * 2, MOVES2, (i, m) => {
    const parity = i % 2, order = ((i / 2) | 0) % 24, urt = ((i / 2 / 24) | 0);
    return (T.urtoDF[urt * 18 + m] * 24 + T.frtoBR[order * 18 + m]) * 2 + (parity ^ PARITY_FLIP[m]);
  });
  T.ready = true;
}

// ---------------------------------------------------------------- the search
// Two-phase search with a fixed NODE budget (never the clock): phase 1 enumerates
// solutions into H by iterative deepening; every phase-1 solution is tried in phase 2
// (IDA* over the ten H moves, candidates ordered by their pruning value, best first),
// and the shortest total found is kept. Deterministic: same nodes, same answer.

const MAX_LEN = 22; // solutions longer than this are never kept

function solveCube(cube, nodeBudget, capLen = MAX_LEN + 1) {
  initTables();
  const flip0 = flipGet(cube);
  const twist0 = twistGet(cube);
  const slice0 = (frtoBRGet(cube) / 24) | 0;

  const path = new Int8Array(48);
  const scratch = newCube();
  let best = null;
  let bestLen = capLen;
  let spent = 0;
  let stop = false;

  // The phase-1 bound is the max of three tables; the twistFlip lookup is skipped
  // when the slice tables already prune (the common case on dead branches).
  const dist1 = (flip, twist, slice, togo) => {
    const a = T.sliceFlip[N_SLICE * flip + slice];
    const b = T.sliceTwist[N_SLICE * twist + slice];
    const m = a > b ? a : b;
    if (m > togo) return m;
    const c = T.twistFlip[N_FLIP * twist + flip];
    return c > m ? c : m;
  };
  const dist2 = (urt, urf, frtobr, parity) => {
    // In H frtobr is the order of the slice edges, 0..23.
    const a = T.sliceURtoDFParity[(24 * urt + frtobr) * 2 + parity];
    const b = T.sliceURFtoDLFParity[(24 * urf + frtobr) * 2 + parity];
    return a > b ? a : b;
  };

  // Phase-2 candidate scratch, one row per search depth: move, heuristic, next coords.
  const C_M = new Int8Array(48 * 10);
  const C_H = new Int8Array(48 * 10);
  const C_URT = new Int32Array(48 * 10);
  const C_URF = new Int32Array(48 * 10);
  const C_FR = new Int32Array(48 * 10);
  const C_PA = new Int8Array(48 * 10);

  function phase2(depth, togo, urt, urf, frtobr, parity, last) {
    if (++spent > nodeBudget) { stop = true; return false; }
    if (togo === 0) return urt === 0 && urf === 0 && frtobr === 0 && parity === 0;
    if (dist2(urt, urf, frtobr, parity) > togo) return false;
    const next = NEXT2[last];
    const row = depth * 10;
    let n = 0;
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      const urt2 = T.urtoDF[urt * 18 + m];
      const urf2 = T.urftoDLF[urf * 18 + m];
      const fr2 = T.frtoBR[frtobr * 18 + m];
      const pa2 = parity ^ PARITY_FLIP[m];
      const h = dist2(urt2, urf2, fr2, pa2);
      if (h > togo - 1) continue;
      // Insert sorted by heuristic (best first); ties keep the fixed move order.
      let j = n;
      while (j > 0 && C_H[row + j - 1] > h) {
        C_M[row + j] = C_M[row + j - 1]; C_H[row + j] = C_H[row + j - 1];
        C_URT[row + j] = C_URT[row + j - 1]; C_URF[row + j] = C_URF[row + j - 1];
        C_FR[row + j] = C_FR[row + j - 1]; C_PA[row + j] = C_PA[row + j - 1];
        j--;
      }
      C_M[row + j] = m; C_H[row + j] = h;
      C_URT[row + j] = urt2; C_URF[row + j] = urf2; C_FR[row + j] = fr2; C_PA[row + j] = pa2;
      n++;
    }
    for (let k = 0; k < n; k++) {
      path[depth] = C_M[row + k];
      if (phase2(depth + 1, togo - 1, C_URT[row + k], C_URF[row + k], C_FR[row + k], C_PA[row + k], (C_M[row + k] / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    copyCube(scratch, cube);
    for (let i = 0; i < d1; i++) applyMoveInPlace(scratch, path[i]);
    const urt = urtoDFGet(scratch);
    const urf = urftoDLFGet(scratch);
    const frtobr = frtoBRGet(scratch);
    const parity = cornerParity(scratch);
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urt, urf, frtobr, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urt, urf, frtobr, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last) {
    if (++spent > nodeBudget) { stop = true; return; }
    if (togo === 0) {
      if (dist1(flip, twist, slice, 0) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice, togo) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, T.flip[flip * 18 + m], T.twist[twist * 18 + m], (T.frtoBR[slice * 24 * 18 + m] / 24) | 0, (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return { moves: best, nodes: spent };
}

// ---------------------------------------------------------------- driver
// Orientations: the same cube solved with a different axis as the solver's "U/D"
// axis. T = relabel o rotate (a whole-cube rotation plus the colour relabelling that
// keeps the solved cube solved and the centres standard), so solving the transformed
// cube with the standard two-phase search is solving the original with the F/B axis
// (X) or the R/L axis (Z) as phase 1's axis. The perms and sigmas below were derived
// from the cubes' 3D geometry and verified against the kit's cube model (conjugation
// property, move maps, and the kit checker on mapped-back solutions).
// PERM[new position] = old position; SIGMA[old face] = new face letter (as an index).
const PERM_X = [53, 52, 51, 50, 49, 48, 47, 46, 45, 11, 14, 17, 10, 13, 16, 9, 12, 15, 0, 1, 2, 3, 4, 5, 6, 7, 8, 18, 19, 20, 21, 22, 23, 24, 25, 26, 42, 39, 36, 43, 40, 37, 44, 41, 38, 35, 34, 33, 32, 31, 30, 29, 28, 27];
const PERM_Z = [11, 14, 17, 10, 13, 16, 9, 12, 15, 29, 32, 35, 28, 31, 34, 27, 30, 33, 20, 23, 26, 19, 22, 25, 18, 21, 24, 38, 41, 44, 37, 40, 43, 36, 39, 42, 2, 5, 8, 1, 4, 7, 0, 3, 6, 51, 48, 45, 52, 49, 46, 53, 50, 47];
const SIGMA_X = [2, 1, 3, 5, 4, 0]; // U->F, R->R, F->D, D->B, L->L, B->U
const SIGMA_Z = [4, 0, 2, 1, 3, 5]; // U->L, R->U, F->F, D->R, L->D, B->B
// A move on a face of the transformed cube is a move on this face of the original.
const INV_FACE_X = [5, 1, 0, 2, 4, 3]; // U->B, R->R, F->U, D->F, L->L, B->D
const INV_FACE_Z = [1, 3, 2, 4, 0, 5]; // U->R, R->D, F->F, D->L, L->U, B->B
const ORIENT_PERM = [null, PERM_X, PERM_Z];
const ORIENT_SIGMA = [null, SIGMA_X, SIGMA_Z];
const ORIENT_INV_FACE = [null, INV_FACE_X, INV_FACE_Z];

function orientFacelets(s, orient) {
  const perm = ORIENT_PERM[orient], sigma = ORIENT_SIGMA[orient];
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[i] = FACES[sigma[FACES.indexOf(s[perm[i]])]];
  return out.join('');
}

// Solve the cube under orientation `orient` (0 = the U/D axis, 1 = F/B, 2 = R/L),
// returning the moves in the ORIGINAL cube's frame when one shorter than `capLen` is
// found inside the budget, or null otherwise.
function solveOriented(facelets, orient, nodeBudget, capLen) {
  const s = orient === 0 ? facelets : orientFacelets(facelets, orient);
  const cube = fromFacelets(s);
  if (cube === null) throw new Error('oriented cube.txt names no cube');
  const { moves } = solveCube(cube, nodeBudget, capLen);
  if (moves === null) return null;
  if (orient === 0) return moves;
  const inv = ORIENT_INV_FACE[orient];
  return moves.map((m) => inv[(m / 3) | 0] * 3 + (m % 3));
}

// How the per-cube node budget is split across the three orientations (sums to 1).
const ORIENT_SPLIT = [1 / 3, 1 / 3, 1 / 3];

function solveBest(facelets) {
  let best = null;
  let capLen = MAX_LEN + 1;
  for (let o = 0; o < 3; o++) {
    const moves = solveOriented(facelets, o, Math.floor(NODES_PER_CUBE * ORIENT_SPLIT[o]), capLen);
    if (moves !== null && moves.length < capLen) { best = moves; capLen = moves.length; }
  }
  return best;
}

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Nodes per cube. Tuned so ten cubes fit the 60 s wall on one CPU with margin (about
// 21-23 s measured on three sets at this budget; larger budgets hit a superlinear
// cliff on hard sets and risk the wall); the table build (~2.5 s) is shared across
// the set. Fixed: the search is bounded by nodes, never by the clock or the
// environment, so two runs on one set are byte-identical.
const NODES_PER_CUBE = 30_000_000;

function main() {
  initTables();
  const ids = readdirSync(INPUT_DIR).sort();
  for (const id of ids) {
    const facelets = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
    if (fromFacelets(facelets) === null) throw new Error(`${id}/cube.txt names no cube`);
    let moves = solveBest(facelets);
    if (moves === null) {
      // No solution inside the budget (should not happen): one more try with twice
      // the budget on the plain orientation; if that fails too, answer empty (valid
      // format, no points) rather than leaving the instance unanswered.
      moves = solveOriented(facelets, 0, NODES_PER_CUBE * 2);
    }
    mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
    writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
  }
}

main();
