'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');
const Game = require('../game');
const Rules = require('../engine/rules');
const Evaluation = require('../engine/evaluate');
const Engine = require('../engine/search');

const actionKey = a => JSON.stringify([a.t, a.id ?? null, a.r ?? null, a.c ?? null, a.dir ?? null]);
const actionKeys = actions => actions.map(actionKey).sort();
const clone = value => JSON.parse(JSON.stringify(value));

function freezeDeep(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freezeDeep);
    Object.freeze(value);
  }
  return value;
}

function normalState(setup) {
  const s = Game.freshState(setup);
  s.firstTurn = [false, false];
  s.budget = { moves: 2, rotate: true, attack: true };
  return s;
}

function playLegal(state, action, label) {
  assert.ok(Rules.actions(state).some(a => actionKey(a) === actionKey(action)), `${label}: illegal ${JSON.stringify(action)}`);
  return Rules.applyAction(state, action);
}

function replayTurn(state, actions, label) {
  assert.ok(Array.isArray(actions) && actions.length > 0, `${label}: missing complete turn`);
  const player = state.turn;
  for (let i = 0; i < actions.length; i++) {
    assert.equal(state.turn, player, `${label}: actions continued after endTurn`);
    assert.equal(state.over, false, `${label}: actions continued after terminal victory`);
    state = playLegal(state, actions[i], label);
    if (actions[i].t === 'endTurn') assert.equal(i, actions.length - 1, `${label}: endTurn must finish the turn`);
  }
  if (!state.over) {
    assert.equal(actions.at(-1).t, 'endTurn', `${label}: a PV entry must complete a whole turn`);
    assert.equal(state.turn, 1 - player, `${label}: endTurn must switch player`);
  }
  return state;
}

function validateAnalysis(source, result) {
  assert.ok(Number.isFinite(result.score));
  assert.ok(Number.isInteger(result.nodes) && result.nodes >= 0);
  assert.ok(Number.isFinite(result.elapsedMs) && result.elapsedMs >= 0);
  assert.equal(result.selective, true);
  assert.ok(Array.isArray(result.pv));
  assert.ok(Array.isArray(result.bestTurn));
  let state = Rules.snapshot(source);
  for (let i = 0; i < result.pv.length; i++) {
    const turn = result.pv[i];
    assert.equal(turn.player, state.turn, `PV turn ${i}: wrong player`);
    state = replayTurn(state, turn.actions, `PV turn ${i}`);
    if (state.over) assert.equal(i, result.pv.length - 1, 'PV continued after victory');
  }
  if (result.pv.length) assert.deepEqual(result.bestTurn.map(actionKey), result.pv[0].actions.map(actionKey));
  else if (!source.over) replayTurn(Rules.snapshot(source), result.bestTurn, 'fallback best turn');
  return state;
}

test('random legal mid-turn snapshots produce legal whole-turn PVs without changing their source', () => {
  let seed = 0x7193ab;
  const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; };
  let state = Game.freshState();
  const snapshots = [];
  for (let step = 0; step < 24 && !state.over; step++) {
    const actions = Rules.actions(state);
    state = Rules.applyAction(state, actions[Math.floor(random() * actions.length)]);
    if (step % 4 === 1 && !state.over) snapshots.push(Rules.snapshot(state));
  }
  assert.ok(snapshots.length >= 4);
  for (const snapshot of snapshots) {
    const before = JSON.stringify(snapshot);
    const beforeKey = Rules.stateKey(snapshot);
    freezeDeep(snapshot);
    const result = Engine.analyze(snapshot, { timeMs: 100, maxDepth: 1, beamWidth: 5, rootWidth: 4 });
    validateAnalysis(snapshot, result);
    assert.equal(JSON.stringify(snapshot), before);
    assert.equal(Rules.stateKey(snapshot), beforeKey);
  }
});

test('analysis respects a partially spent root budget and already-moved pieces', () => {
  const state = normalState();
  const spentId = state.pieces.find(p => p.owner === state.turn && !p.removed).id;
  state.moved = [spentId];
  state.budget = { moves: 1, rotate: false, attack: false };
  const before = JSON.stringify(state);
  const result = Engine.analyze(state, { timeMs: 200, maxDepth: 2, beamWidth: 6, rootWidth: 5 });
  validateAnalysis(state, result);
  assert.ok(result.bestTurn.filter(a => a.t === 'move').length <= 1);
  assert.ok(result.bestTurn.every(a => a.t !== 'rotate' && a.t !== 'attack'));
  assert.ok(result.bestTurn.every(a => a.t !== 'move' || a.id !== spentId));
  assert.equal(JSON.stringify(state), before);
});

test('a small time budget returns a usable legal result promptly', () => {
  const state = normalState();
  const started = performance.now();
  const result = Engine.analyze(state, { timeMs: 15, maxDepth: 12, beamWidth: 48, rootWidth: 32 });
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 1000, `15 ms request took ${elapsed.toFixed(1)} ms`);
  assert.ok(result.elapsedMs < 1000);
  assert.ok((result.completedDepth ?? result.depth) < 12);
  validateAnalysis(state, result);
});

test('terminal Black winner zero and custom objectives survive the complete rules/search boundary', () => {
  const state = normalState({ objectives: [[2, 2], [2, 4]], pieces: [
    { owner: 0, type: 'kicker', r: 2, c: 2, facing: 2 },
    { owner: 0, type: 'crusher', r: 2, c: 4, facing: 2 },
    { owner: 1, type: 'sprinter', r: 9, c: 7, facing: 0 },
  ] });
  Game.checkWin(state);
  assert.equal(state.winner, 0);
  const before = JSON.stringify(state);
  const result = Engine.analyze(state, { timeMs: 100, maxDepth: 3 });
  assert.ok(result.score > 0);
  assert.ok(Math.abs(result.score) >= Evaluation.WIN_SCORE / 2);
  assert.deepEqual(result.pv, []);
  assert.deepEqual(result.bestTurn, []);
  assert.equal(result.completedDepth ?? result.depth, 0);
  assert.equal(JSON.stringify(state), before);

  const white = clone(state);
  white.pieces.forEach(p => { p.owner = 1 - p.owner; });
  white.turn = 1 - white.turn;
  white.winner = 1;
  const whiteResult = Engine.analyze(white, { timeMs: 100, maxDepth: 3 });
  assert.equal(whiteResult.score, -result.score);
});

test('evaluation changes sign when player identities, turn and winner are exchanged', () => {
  const state = normalState({ objectives: [[3, 1], [5, 4], [7, 7]], pieces: [
    { owner: 0, type: 'crusher', r: 5, c: 4, facing: 0 },
    { owner: 0, type: 'sprinter', r: 4, c: 2, facing: 1 },
    { owner: 0, type: 'blocker', r: 6, c: 4, facing: 3 },
    { owner: 1, type: 'kicker', r: 3, c: 1, facing: 2 },
    { owner: 1, type: 'lancer', r: 7, c: 6, facing: 1 },
  ] });
  state.budget = { moves: 1, rotate: false, attack: true };
  state.moved = [1];
  const swapped = clone(state);
  swapped.pieces.forEach(p => { p.owner = 1 - p.owner; });
  swapped.turn = 1 - swapped.turn;
  swapped.firstTurn.reverse();
  const a = Evaluation.evaluate(state).score;
  const b = Evaluation.evaluate(swapped).score;
  assert.ok(Math.abs(a + b) < 1e-8, `color-swapped scores were ${a} and ${b}`);
});

test('custom objective positions affect evaluation and end a searched turn immediately when the last square is occupied', () => {
  const state = normalState({ objectives: [[2, 2], [2, 4]], pieces: [
    { owner: 0, type: 'kicker', r: 2, c: 2, facing: 2 },
    { owner: 0, type: 'crusher', r: 3, c: 4, facing: 0 },
    { owner: 1, type: 'sprinter', r: 9, c: 7, facing: 0 },
  ] });
  const custom = Evaluation.evaluate(state);
  const standard = Evaluation.evaluate({ ...state, objectives: Game.OBJECTIVES });
  assert.ok(custom.breakdown.black.objectives > 0);
  assert.equal(standard.breakdown.black.objectives, 0);
  const result = Engine.analyze(state, { timeMs: 200, maxDepth: 1, beamWidth: 12, rootWidth: 8 });
  const final = validateAnalysis(state, result);
  assert.equal(final.over, true);
  assert.equal(final.winner, 0);
  assert.equal(result.score, Evaluation.WIN_SCORE);
  assert.notEqual(result.bestTurn.at(-1).t, 'endTurn', 'a winning action ends the turn without an extra endTurn');
});

test('two whole turns of lookahead defend the third objective against an immediate opponent win', () => {
  const state = normalState({ objectives: [[5, 1], [5, 4], [5, 7]], pieces: [
    { owner: 0, type: 'crusher', r: 6, c: 7, facing: 0 },
    { owner: 1, type: 'kicker', r: 5, c: 1, facing: 2 },
    { owner: 1, type: 'kicker', r: 5, c: 4, facing: 2 },
    { owner: 1, type: 'kicker', r: 4, c: 7, facing: 2 },
  ] });
  const progress = [];
  const result = Engine.analyze(state, { timeMs: 2000, maxDepth: 2, beamWidth: 24, rootWidth: 16 }, update => progress.push(clone(update)));
  const after = validateAnalysis(state, result);
  assert.equal(result.completedDepth ?? result.depth, 2);
  assert.ok(result.pv.length >= 2, 'two-turn result must include the opponent reply');
  const rootAfter = replayTurn(Rules.snapshot(state), result.bestTurn, 'defensive root turn');
  const defender = rootAfter.pieces.find(p => !p.removed && p.owner === 0 && p.r === 5 && p.c === 7);
  assert.ok(defender, 'Black must occupy the threatened objective');
  assert.notEqual(after.winner, 1);
  assert.ok(progress.length >= 2);
  for (let i = 0; i < progress.length; i++) {
    validateAnalysis(state, progress[i]);
    if (i) assert.ok((progress[i].completedDepth ?? progress[i].depth) > (progress[i - 1].completedDepth ?? progress[i - 1].depth));
  }
});

test('Node modules and browser UMD globals expose identical rules and evaluation', () => {
  const root = path.join(__dirname, '..');
  const context = vm.createContext({ console, performance, setTimeout, clearTimeout });
  for (const file of ['game.js', 'engine/rules.js', 'engine/evaluate.js', 'engine/search.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
  }
  assert.ok(context.ContactRules && context.ContactEvaluation && context.ContactEngine);
  const state = Game.freshState({ objectives: [[0, 0], [10, 8]], pieces: [
    { owner: 0, type: 'kicker', r: 4, c: 4, facing: 1 },
    { owner: 1, type: 'kicker', r: 4, c: 5, facing: 0 },
  ] });
  const browserState = context.ContactRules.snapshot(clone(state));
  assert.equal(context.ContactRules.stateKey(browserState), Rules.stateKey(state));
  assert.deepEqual(Array.from(actionKeys(context.ContactRules.actions(browserState))), actionKeys(Rules.actions(state)));
  assert.ok(Rules.actions(state).some(a => a.t === 'attack'), 'actual Git opening budget permits its one attack');
  assert.equal(context.ContactEvaluation.evaluate(browserState).score, Evaluation.evaluate(state).score);
  const attack = Rules.actions(state).find(a => a.t === 'attack');
  const nodeAfter = Rules.applyAction(state, attack);
  const browserAfter = context.ContactRules.applyAction(browserState, clone(attack));
  assert.equal(context.ContactRules.stateKey(browserAfter), Rules.stateKey(nodeAfter));
  nodeAfter.over = true; nodeAfter.winner = 0;
  browserAfter.over = true; browserAfter.winner = 0;
  assert.equal(context.ContactEngine.analyze(browserAfter, { timeMs: 50 }).score, Engine.analyze(nodeAfter, { timeMs: 50 }).score);
});
