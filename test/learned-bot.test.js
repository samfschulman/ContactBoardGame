'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const Game = require('../game');
const Rules = require('../engine/rules');
const Classic = require('../engine/search');
const Learned = require('../engine/learned-bot');
const Board = require('../public/analysis-board-state');
const Notation = require('../public/notation');
const model = require('../public/contact-model.json');

function piece(owner, type, r, c, facing = 0) {
  return {owner, type, r, c, facing};
}

function position(pieces, objectives) {
  return {...Game.freshState({pieces, objectives}), firstTurn: [false, false], budget: Game.budgetFor(false)};
}

function playTurn(state, turn) {
  assert.equal(turn.player, state.turn);
  let next = state;
  for (const action of turn.actions) {
    assert.equal(next.over, false);
    assert.equal(next.turn, turn.player);
    next = Rules.applyAction(next, action);
  }
  assert.ok(next.over || next.turn !== turn.player);
  return next;
}

test('a verified forced win bypasses the paired-depth display gate without changing the board', () => {
  const state = position([
    piece(0, 'blocker', 3, 1, 3), piece(0, 'blocker', 3, 4, 1),
    piece(0, 'kicker', 7, 7, 3), piece(0, 'blocker', 6, 3, 2),
    piece(1, 'kicker', 0, 4, 1), piece(1, 'blocker', 4, 5, 1),
  ], [[3, 1], [3, 4], [3, 7]]);
  const before = Rules.stateKey(state);
  const updates = [];
  const result = Learned.create(model).analyze(state,
    {timeMs: 2000, maxDepth: 2, balancedReplies: true}, update => updates.push(update));

  assert.equal(result.forced, true);
  assert.equal(result.winningLine, 0);
  assert.equal(result.winIn, 2);
  assert.equal(result.completedDepth, 3);
  assert.deepEqual(updates, [result]);
  assert.deepEqual(result.bestTurn, result.pv[0].actions);
  const final = result.pv.reduce(playTurn, state);
  assert.equal(final.over, true);
  assert.equal(final.winner, 0);
  assert.equal(Rules.stateKey(state), before);
});

test('a narrow learned shortlist keeps a legal defense against an immediate objective win', () => {
  const state = position([
    piece(0, 'crusher', 5, 7, 2), piece(1, 'kicker', 4, 0),
    piece(1, 'kicker', 4, 3), piece(1, 'sprinter', 3, 7),
  ], [[4, 0], [4, 3], [4, 7]]);
  assert.ok(Rules.findWinningTurn(Rules.applyAction(state, {t: 'endTurn'}))?.length);
  const result = Learned.create(model, {policyLimit: 1}).analyze(state,
    {timeMs: 2000, maxDepth: 2, balancedReplies: true});
  const after = playTurn(state, {player: state.turn, actions: result.bestTurn});
  assert.equal(after.over, false);
  assert.equal(Rules.findWinningTurn(after), null);
});

test('disabling the model and proofs preserves Classic scores and moves', () => {
  const state = Game.freshState();
  const options = {timeMs: 5000, maxDepth: 2, balancedReplies: true};
  const classic = Classic.analyze(state, options);
  const baselineOnly = Learned.create(null, {proofs: false}).analyze(state, options);

  assert.equal(classic.completedDepth, 2);
  assert.equal(baselineOnly.completedDepth, classic.completedDepth);
  assert.equal(baselineOnly.score, classic.score);
  assert.deepEqual(baselineOnly.pv, classic.pv);
  assert.deepEqual(baselineOnly.bestTurn, classic.bestTurn);
});

test('playing the searched turn resumes exact analysis and then searches deeper', () => {
  let state = Game.freshState(require('../new_setup.json'));
  for (const moves of [['Kgh11'], ['Kcb3', 'Sc4']]) {
    for (const move of moves) {
      const action = Rules.actions(state).find(choice => Notation.formatAction(state, choice) === move);
      state = Rules.applyAction(state, action);
    }
    state = Rules.applyAction(state, {t: 'endTurn'});
  }

  const engine = Learned.create(model);
  const cache = {};
  const parent = engine.analyze(state, {timeMs: 15000, maxDepth: 4, cache});
  assert.equal(parent.completedDepth, 4);
  const reply = playTurn(state, parent.pv[0]);
  const coldProgress = [], warmProgress = [];
  const prior = {key: Rules.stateKey(reply), depth: 3, score: parent.score, pv: parent.pv.slice(1)};
  const cold = engine.analyze(reply, {timeMs: 15000, maxDepth: 4}, result => coldProgress.push(result));
  const warm = engine.analyze(reply, {timeMs: 15000, maxDepth: 4, cache, prior},
    result => warmProgress.push(result));
  assert.equal(cold.completedDepth, 4);
  assert.equal(warm.completedDepth, 4);
  assert.equal(warm.resumedDepth, 3);
  assert.deepEqual(warmProgress.map(result => result.completedDepth), [3, 4]);
  assert.equal(warmProgress[0].score, parent.score);
  assert.equal(warmProgress[0].score, coldProgress[2].score);
  assert.equal(warm.score, cold.score);
  assert.ok(warm.nodes < cold.nodes);
  assert.ok(warm.generated < cold.generated);

  const restartedProgress = [];
  const restarted = engine.analyze(reply, {timeMs: 15000, maxDepth: 3, prior: {...prior, score: 12345}},
    result => restartedProgress.push(result));
  assert.deepEqual(restartedProgress.map(result => result.completedDepth), [3]);
  assert.equal(restarted.resumedDepth, 0);
  assert.equal(restarted.score, coldProgress[2].score);
});

test('adding a turn of lookahead after Kg10 keeps the opening score near even', () => {
  const state = Game.freshState(require('../new_setup.json'));
  const move = Rules.actions(state).find(action => Notation.formatAction(state, action) === 'Kg10');
  const next = playTurn(state, {player: 0, actions: [move, {t: 'endTurn'}]});
  const engine = Learned.create(model);
  const options = {timeMs: 15000, maxDepth: 4};
  const parent = engine.analyze(state, options);
  const child = engine.analyze(next, options);
  assert.equal(parent.completedDepth, 4);
  assert.equal(child.completedDepth, 4);
  assert.ok(Math.abs(parent.score) < 5);
  assert.ok(Math.abs(child.score) < 5);
});

test('a spare opening move develops another piece on a turn with a capture', () => {
  let state = Board.preset('wide-three-lancers');
  const opening = [['Sf10'], ['Sf4', 'Le4'], ['Sg8', 'Le10'], ['Sf7', 'Le6']];
  for (const moves of opening) {
    for (const move of moves) {
      const action = Rules.actions(state).find(choice => Notation.formatAction(state, choice) === move);
      state = Rules.applyAction(state, action);
    }
    state = Rules.applyAction(state, {t: 'endTurn'});
  }

  const result = Learned.create(model).analyze(state, {timeMs: 5000, maxDepth: 3});
  assert.equal(result.completedDepth, 3);
  const actions = result.bestTurn;
  const moves = actions.filter(action => action.t === 'move');
  assert.equal(new Set(moves.map(action => action.id)).size, 2);
  assert.ok(actions.some(action => action.t === 'attack' && action.r === 6 && action.c === 5));
  assert.equal(result.pv.reduce(playTurn, state).over, false);
});

test('a capture plan under objective pressure compares development by different pieces', () => {
  const turns = [
    'Le10', 'Le4 Kg4', 'Kg10 Sf11', 'Sh3 Kc4', 'Kc10 Sb11',
    'Sb3 Kg6', 'Kc8 Kg8', 'Ki4 Sh5', 'Sb8 Ka10', 'Kc6 Sb5',
    'Sb6 Sb6< Sxc6 Kb7', 'Sa7 Sa7> Sxb7 Kh7', 'Sa7 Sxb7 Le8',
    'Kh8 Kh8< Kxg8', 'Sg9 Sxg8 Le7',
  ];
  let state = Board.preset('three-lancers');
  function moveByNotation(board, moves) {
    for (const move of moves.split(' ')) {
      const action = Rules.actions(board).find(choice => Notation.formatAction(board, choice) === move);
      assert.ok(action, 'Expected a legal action for ' + move);
      board = Rules.applyAction(board, action);
    }
    return board;
  }
  for (const moves of turns) {
    state = Rules.applyAction(moveByNotation(state, moves), {t: 'endTurn'});
  }
  const captured = moveByNotation(state, 'Sh8 Sh8< Sxg8');
  assert.equal(state.turn, 1);
  assert.equal(captured.budget.moves, 1);
  const stop = Rules.applyAction(captured, {t: 'endTurn'});
  const engine = Learned.create(model);
  const result = engine.analyze(state, {timeMs: 12000, maxDepth: 3});
  const replyToStop = engine.analyze(stop, {timeMs: 12000, maxDepth: 2});
  assert.equal(result.completedDepth, 3);
  assert.equal(replyToStop.completedDepth, 2);
  assert.ok(result.score < replyToStop.score);
  assert.equal(new Set(result.bestTurn.filter(action => action.t === 'move').map(action => action.id)).size, 2);
  assert.ok(result.bestTurn.some(action => action.t === 'attack' && action.r === 5 && action.c === 6));
  result.pv.reduce(playTurn, state);
});
