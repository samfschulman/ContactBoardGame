(function(root, factory){
  if(typeof module === 'object' && module.exports) module.exports = factory();
  else root.ContactGame = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function(){
'use strict';

// ---------- Constants ----------
const ROWS = 13;
const COLS = 9;
const OBJECTIVES = [[6, 1], [6, 4], [6, 7]];
const DR = [-1, 0, 1, 0]; // N E S W
const DC = [0, 1, 0, -1];

const TYPES = {
  kicker: { pips: 2, shields: [0], name: 'Kicker' },
  sprinter: { pips: 3, shields: [0], name: 'Sprinter' },
  lancer: { pips: 2, shields: [0, 2], name: 'Lancer' },
  blocker: { pips: 1, shields: [0, 1], name: 'Blocker' },
  crusher: { pips: 1, shields: [0, 1, 3], name: 'Crusher' },
};

// Starting facing per NEAR-row position (board columns 1..7). 0=N,1=E,2=S,3=W.
// Default starting setup (also the shipped setup.json). Facing 0=N,1=E,2=S,3=W.
// Blockers carry explicit facings; others would default to facing the play area.
const DEFAULT_SETUP = {
  objectives: [[6, 1], [6, 4], [6, 7]],
  pieces: [
    { owner: 0, type: 'kicker', r: 1, c: 1, facing: 2 },
    { owner: 0, type: 'blocker', r: 1, c: 2, facing: 1 },
    { owner: 0, type: 'kicker', r: 1, c: 3, facing: 2 },
    { owner: 0, type: 'crusher', r: 1, c: 4, facing: 2 },
    { owner: 0, type: 'kicker', r: 1, c: 5, facing: 2 },
    { owner: 0, type: 'blocker', r: 1, c: 6, facing: 2 },
    { owner: 0, type: 'kicker', r: 1, c: 7, facing: 2 },
    { owner: 0, type: 'sprinter', r: 0, c: 2, facing: 2 },
    { owner: 0, type: 'lancer', r: 0, c: 3, facing: 2 },
    { owner: 0, type: 'sprinter', r: 0, c: 4, facing: 2 },
    { owner: 0, type: 'lancer', r: 0, c: 5, facing: 2 },
    { owner: 0, type: 'sprinter', r: 0, c: 6, facing: 2 },
    { owner: 1, type: 'kicker', r: 11, c: 1, facing: 0 },
    { owner: 1, type: 'blocker', r: 11, c: 2, facing: 0 },
    { owner: 1, type: 'kicker', r: 11, c: 3, facing: 0 },
    { owner: 1, type: 'crusher', r: 11, c: 4, facing: 0 },
    { owner: 1, type: 'kicker', r: 11, c: 5, facing: 0 },
    { owner: 1, type: 'blocker', r: 11, c: 6, facing: 3 },
    { owner: 1, type: 'kicker', r: 11, c: 7, facing: 0 },
    { owner: 1, type: 'sprinter', r: 12, c: 2, facing: 0 },
    { owner: 1, type: 'lancer', r: 12, c: 3, facing: 0 },
    { owner: 1, type: 'sprinter', r: 12, c: 4, facing: 0 },
    { owner: 1, type: 'lancer', r: 12, c: 5, facing: 0 },
    { owner: 1, type: 'sprinter', r: 12, c: 6, facing: 0 },
  ],
};

function validateSetup(s) {
  if (!s || typeof s !== 'object') throw new Error('setup must be an object');
  if (!Array.isArray(s.pieces) || s.pieces.length === 0) throw new Error('setup.pieces must be a non-empty array');
  const seen = new Set();
  s.pieces.forEach((p, i) => {
    if (!p || typeof p !== 'object') throw new Error('piece #' + i + ' must be an object');
    if (p.owner !== 0 && p.owner !== 1) throw new Error('piece #' + i + ': owner must be 0 or 1');
    if (!TYPES[p.type]) throw new Error('piece #' + i + ': unknown type "' + p.type + '"');
    if (!Number.isInteger(p.r) || p.r < 0 || p.r >= ROWS) throw new Error('piece #' + i + ': r out of bounds');
    if (!Number.isInteger(p.c) || p.c < 0 || p.c >= COLS) throw new Error('piece #' + i + ': c out of bounds');
    const k = p.r + ',' + p.c;
    if (seen.has(k)) throw new Error('piece #' + i + ': duplicate square ' + k);
    seen.add(k);
    if (p.facing !== undefined && (!Number.isInteger(p.facing) || p.facing < 0 || p.facing > 3))
      throw new Error('piece #' + i + ': facing must be 0-3');
  });
  if (s.objectives !== undefined) {
    if (!Array.isArray(s.objectives) || s.objectives.length === 0) throw new Error('objectives must be a non-empty array of [r,c]');
    const oSeen = new Set();
    s.objectives.forEach((o, i) => {
      if (!Array.isArray(o) || o.length !== 2) throw new Error('objective #' + i + ' must be [r,c]');
      if (!Number.isInteger(o[0]) || o[0] < 0 || o[0] >= ROWS || !Number.isInteger(o[1]) || o[1] < 0 || o[1] >= COLS)
        throw new Error('objective #' + i + ' out of bounds');
      const k = o[0] + ',' + o[1];
      if (oSeen.has(k)) throw new Error('objective #' + i + ' duplicate');
      oSeen.add(k);
    });
  }
  return true;
}

// ---------- Pure helpers ----------
const inB = (r, c) => r >= 0 && r < ROWS && c >= 0 && c < COLS;
const shieldDirs = p => TYPES[p.type].shields.map(s => (s + p.facing) % 4);

function rotationChangesShields(piece, dir) {
  if (!Number.isInteger(dir)) return false;
  const facing = ((dir % 4) + 4) % 4;
  const shift = (facing - piece.facing + 4) % 4;
  const shields = TYPES[piece.type].shields;
  return shields.some(shield => !shields.includes((shield + shift) % 4));
}

function occupied(s) {
  const set = new Set();
  for (const p of s.pieces) {
    if (!p.removed) set.add(p.r + ',' + p.c);
  }
  return set;
}

function pieceAt(s, r, c) {
  return s.pieces.find(p => !p.removed && p.r === r && p.c === c);
}

const SQUARES = ROWS * COLS;
const neighbors = Array.from({length: SQUARES}, (_, square) => {
  const r = Math.floor(square / COLS);
  const c = square % COLS;
  return DR.flatMap((dr, d) => {
    const nr = r + dr, nc = c + DC[d];
    return inB(nr, nc) ? [nr * COLS + nc] : [];
  });
});

function movementBoard(s) {
  const board = new Array(SQUARES);
  for (const p of s.pieces) {
    if (!p.removed) board[p.r * COLS + p.c] = p;
  }
  return board;
}

function moveOptions(s, piece, board = movementBoard(s)) {
  const pips = TYPES[piece.type].pips;
  const start = piece.r * COLS + piece.c;
  const queue = [start];
  const seen = new Uint8Array(SQUARES);
  seen[start] = 1;
  const out = [];
  let head = 0;
  for (let steps = 0; steps < pips && head < queue.length; steps++) {
    const end = queue.length;
    while (head < end) {
      for (const target of neighbors[queue[head++]]) {
        if (seen[target] || board[target]) continue;
        seen[target] = 1;
        out.push([Math.floor(target / COLS), target % COLS]);
        queue.push(target);
      }
    }
  }
  return out;
}

function attackOptions(s, piece, board = movementBoard(s)) {
  const out = [];
  const myShields = shieldDirs(piece);
  for (let d = 0; d < 4; d++) {
    const nr = piece.r + DR[d];
    const nc = piece.c + DC[d];
    if (!inB(nr, nc)) continue;
    const def = board[nr * COLS + nc];
    if (!def || def.owner === piece.owner) continue;
    if (!myShields.includes(d)) continue;
    if (shieldDirs(def).includes((d + 2) % 4)) continue;
    out.push([nr, nc]);
  }
  return out;
}

function checkWin(s) {
  for (const p of [0, 1]) {
    if (s.objectives.every(([r, c]) =>
      s.pieces.some(x => !x.removed && x.owner === p && x.r === r && x.c === c))) {
      s.winner = p;
      s.over = true;
      return true;
    }
  }
  return false;
}

function budgetFor(first) {
  return first ? { moves: 1, rotate: true, attack: true }
    : { moves: 2, rotate: true, attack: true };
}

function freshState(setup) {
  const s = setup || DEFAULT_SETUP;
  const pieces = s.pieces.map((p, i) => ({
    id: i, owner: p.owner, type: p.type, r: p.r, c: p.c,
    facing: (p.facing === undefined) ? (p.owner === 0 ? 2 : 0) : p.facing,
    removed: false,
  }));
  return {
    pieces, turn: 0, firstTurn: [true, false], budget: budgetFor(true),
    moved: [], winner: null, over: false, objectives: s.objectives || OBJECTIVES
  };
}

function endTurn(s) {
  if (s.over) return;
  s.firstTurn[s.turn] = false;
  s.turn = 1 - s.turn;
  s.budget = budgetFor(s.firstTurn[s.turn]);
  s.moved = [];
}

return {
  ROWS, COLS, OBJECTIVES, DR, DC, TYPES,
  inB, shieldDirs, rotationChangesShields, occupied, pieceAt,
  movementBoard, moveOptions, attackOptions, checkWin,
  budgetFor, freshState, endTurn,
  DEFAULT_SETUP, validateSetup,
};
});
