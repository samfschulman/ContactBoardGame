const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const G = require('../game');
const R = require('../engine/rules');
const N = require('../engine/neural');

function samplePosition() {
  return G.freshState({
    objectives: [[5, 1], [5, 7]],
    pieces: [
      {owner: 0, type: 'sprinter', r: 1, c: 1, facing: 2},
      {owner: 1, type: 'kicker', r: 9, c: 6, facing: 0},
    ],
  });
}

test('training learns the action preference and outcome from encoded examples', () => {
  const state = samplePosition();
  const preferred = R.actions(state).find(action => action.t === 'move' && action.r === 4 && action.c === 1);
  const alternate = {t: 'endTurn'};
  assert.ok(preferred);
  const examples = Array.from({length: 24}, () => ({...N.example(state, preferred, alternate), outcome: 1}));
  const model = N.create(61);
  const before = N.measure(model, examples);
  const after = N.train(model, examples, {epochs: 20, seed: 19});
  const policy = N.createPolicy(model);
  assert.equal(after.accuracy, 1);
  assert.ok(after.policyLoss < before.policyLoss / 2);
  assert.ok(after.valueMse < before.valueMse / 2);
  assert.ok(policy(state, preferred) > policy(state, alternate));
  assert.ok(N.createValue(model)(state) > 0.5);

  const repeat = N.create(61);
  N.train(repeat, examples, {epochs: 20, seed: 19});
  assert.deepEqual(repeat, model);
});

test('color rotation preserves action rank and reverses the fixed-perspective value', () => {
  const state = samplePosition();
  const farRow = G.ROWS - 1, farCol = G.COLS - 1;
  const reversed = {
    ...state,
    turn: 1,
    firstTurn: [...state.firstTurn].reverse(),
    objectives: state.objectives.map(([r, c]) => [farRow - r, farCol - c]),
    pieces: state.pieces.map(piece => ({...piece, owner: 1 - piece.owner,
      r: farRow - piece.r, c: farCol - piece.c, facing: (piece.facing + 2) % 4})),
  };
  const move = {t: 'move', id: 0, r: 4, c: 1};
  const mirror = {...move, r: farRow - move.r, c: farCol - move.c};
  R.assertLegal(state, move);
  R.assertLegal(reversed, mirror);
  const model = N.create(27);
  const policy = N.createPolicy(model), value = N.createValue(model);
  assert.equal(policy(state, move), policy(reversed, mirror));
  assert.equal(value(state), -value(reversed));
});

test('serialized weights agree in the browser and Node', () => {
  const model = JSON.parse(JSON.stringify(N.create(37)));
  const state = samplePosition();
  const browser = vm.createContext({ContactGame: G});
  vm.runInContext(fs.readFileSync(require.resolve('../engine/neural'), 'utf8'), browser);
  const a = N.createPolicy(model), b = browser.ContactNeural.createPolicy(model);
  for (const action of R.actions(state)) assert.equal(a(state, action), b(state, action));
  assert.equal(N.createValue(model)(state), browser.ContactNeural.createValue(model)(state));
  assert.equal(N.validate(model), model);
  model.policy.weights[0] = null;
  assert.throws(() => N.createPolicy(model), /Invalid Contact neural weights/);
  model.policy.weights[0] = Number.MAX_VALUE;
  assert.throws(() => N.createPolicy(model), /Invalid Contact neural weights/);
  delete model.policy.weights[0];
  assert.throws(() => N.createPolicy(model), /Invalid Contact neural weights/);
});

test('the bundled weights score legal moves into the expanded home ranks', () => {
  const state = G.freshState({pieces: [
    {owner: 0, type: 'sprinter', r: 0, c: 0, facing: 2},
    {owner: 1, type: 'kicker', r: 11, c: 8, facing: 0},
  ]});
  const white = R.applyAction(state, {t: 'endTurn'});
  const move = R.actions(white).find(action => action.t === 'move' && action.r === 12 && action.c === 8);
  assert.ok(move);
  const model = require('../public/contact-model.json');
  assert.ok(Number.isFinite(N.createPolicy(model)(white, move)));
  assert.ok(Number.isFinite(N.createValue(model)(R.applyAction(white, move))));
});
