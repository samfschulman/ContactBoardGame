'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const Game = require('../game');
const Rules = require('../engine/rules');
const Classic = require('../engine/search');
const Learned = require('../engine/learned-bot');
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
