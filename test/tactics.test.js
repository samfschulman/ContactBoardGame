const test = require('node:test');
const assert = require('node:assert/strict');
const Game = require('../game');
const Rules = require('../engine/rules');
const Tactics = require('../engine/tactics');

function piece(owner, type, r, c, facing = 0) {
  return {owner, type, r, c, facing};
}

function position(pieces, objectives) {
  const state = Game.freshState({pieces, objectives});
  state.firstTurn = [false, false];
  state.budget = {moves: 2, rotate: true, attack: true};
  return state;
}

function play(state, line) {
  let next = Rules.snapshot(state);
  for (const turn of line) {
    assert.equal(next.turn, turn.player);
    for (const action of turn.actions) next = Rules.applyAction(next, action);
  }
  return next;
}

test('proves the current turn wins with only those actions', () => {
  const state = position([piece(0, 'kicker', 4, 3), piece(1, 'crusher', 0, 0)], [[4, 4]]);
  const proof = Tactics.proveWin(state, {maxTurns: 1});
  assert.equal(proof.turns, 1);
  assert.equal(proof.winner, 0);
  assert.equal(proof.pv[0].actions.at(-1).t, 'move');
  assert.equal(play(state, proof.pv).winner, 0);
});

test('proves a setup turn and immediate win after every opponent reply', () => {
  const state = position([
    piece(0, 'crusher', 2, 2), piece(0, 'blocker', 2, 4), piece(0, 'kicker', 6, 6),
    piece(1, 'blocker', 10, 0)
  ], [[2, 2], [2, 4], [2, 6]]);
  const before = Rules.stateKey(state);
  const hint = [{t: 'move', id: 2, r: 4, c: 6}, {t: 'endTurn'}];
  const proof = Tactics.proveWin(state, {maxTurns: 3, preferredTurn: hint});
  assert.equal(proof.turns, 3);
  assert.deepEqual(proof.pv[0].actions, hint);
  assert.equal(play(state, proof.pv).winner, 0);
  assert.equal(Tactics.proveWin(state, {maxTurns: 2}), null);
  assert.equal(Rules.stateKey(state), before);
});

test('opponent replies refute a three-turn win suggested by an opponent pass', () => {
  const state = position([piece(0, 'kicker', 5, 0), piece(1, 'blocker', 6, 4)], [[5, 4]]);
  const hint = [{t: 'move', id: 0, r: 5, c: 2}, {t: 'endTurn'}];
  const opponentTurn = play(state, [{player: 0, actions: hint}]);
  const opponentPass = Rules.applyAction(opponentTurn, {t: 'endTurn'});
  assert.ok(Rules.findWinningTurn(opponentPass)?.length);
  assert.ok(Rules.findWinningTurn(opponentTurn)?.length);
  assert.equal(Tactics.proveWin(state, {maxTurns: 3, preferredTurn: hint}), null);
});

test('a defense rescues a losing suggested turn, while a forced loss has a legal witness', () => {
  const goals = [[5, 1], [5, 4], [5, 7]];
  const state = position([
    piece(0, 'crusher', 6, 7), piece(1, 'kicker', 5, 1, 2),
    piece(1, 'kicker', 5, 4, 2), piece(1, 'kicker', 4, 7, 2),
  ], goals);
  const passed = Rules.applyAction(state, {t: 'endTurn'});
  assert.ok(Rules.findWinningTurn(passed)?.length);
  const defense = Tactics.findDefense(state, {preferredTurn: [{t: 'endTurn'}]});
  assert.equal(defense.status, 'safe');
  const defended = play(state, defense.pv);
  assert.equal(defended.turn, 1);
  assert.equal(Rules.findWinningTurn(defended), null);

  const spent = {...state, budget: {moves: 0, rotate: false, attack: false}};
  const doomed = Tactics.findDefense(spent);
  assert.equal(doomed.status, 'lost');
  assert.equal(play(spent, doomed.pv).winner, 1);
});

test('exhausted tactical budget gives no proof or defense verdict', () => {
  const state = position([piece(0, 'kicker', 5, 0), piece(1, 'blocker', 6, 4)], [[5, 4]]);
  assert.equal(Tactics.proveWin(state, {maxNodes: 1}), null);
  assert.equal(Tactics.findDefense(state, {maxNodes: 1}).status, 'unknown');
  assert.equal(Tactics.proveWin(state, {shouldStop: () => true}), null);
  assert.equal(Tactics.findDefense({...state, over: true, winner: 1}).status, 'unknown');
});
