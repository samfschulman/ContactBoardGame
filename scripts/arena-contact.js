'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { parseArgs } = require('node:util');
const Game = require('../game');
const Rules = require('../engine/rules');
const LearnedBot = require('../engine/learned-bot');
const Board = require('../public/analysis-board-state');

function seeded(seed) {
  let n = seed >>> 0 || 1;
  return () => {
    n ^= n << 13;
    n ^= n >>> 17;
    n ^= n << 5;
    return (n >>> 0) / 0x100000000;
  };
}

function heldOutOpening(index, seed, preset) {
  const random = seeded(seed ^ Math.imul(index + 1, 0x9e3779b9));
  let state = Board.preset(preset);
  // Vary the first few turns, then give both competitors exactly the same
  // resulting position with colors reversed.
  const setupTurns = index === 0 ? 0 : 1 + (index - 1) % 4;
  for (let turn = 0; turn < setupTurns && !state.over; turn++) {
    const moves = Rules.actions(state).filter(action => action.t === 'move');
    if (moves.length) state = Rules.applyAction(state, moves[Math.floor(random() * moves.length)]);
    if (!state.over) state = Rules.applyAction(state, { t: 'endTurn' });
  }
  return state;
}

function playTurn(state, result) {
  if (!Array.isArray(result.bestTurn) || !result.bestTurn.length) throw new Error('Engine returned no turn.');
  const player = state.turn;
  let next = state;
  for (const action of result.bestTurn) {
    if (next.over || next.turn !== player) throw new Error('Engine continued after a completed turn.');
    next = Rules.applyAction(next, action);
  }
  if (!next.over && next.turn === player) throw new Error('Engine turn did not end.');
  return next;
}

function stats() {
  return { wins: 0, losses: 0, draws: 0, capped: 0, turns: 0, searchedTwoTurns: 0, forced: 0, milliseconds: 0 };
}

function match(initial, learnedSide, engines, search, maxTurns, measurements) {
  let state = Rules.snapshot(initial);
  const turns = [];
  while (!state.over && turns.length < maxTurns) {
    const player = state.turn;
    const name = player === learnedSide ? 'learned' : 'baseline';
    const started = performance.now();
    const result = engines[name](state, search);
    const measured = measurements[name];
    measured.milliseconds += performance.now() - started;
    measured.turns++;
    if ((result.completedDepth || 0) >= 2) measured.searchedTwoTurns++;
    if (result.forced) measured.forced++;
    try {
      state = playTurn(state, result);
    } catch (error) {
      throw new Error(name + ' returned an invalid turn at ply ' + (turns.length + 1) + ': ' + error.message, { cause: error });
    }
    turns.push({ player, actions: result.bestTurn });
  }
  if (!state.over) {
    measurements.learned.capped++;
    measurements.baseline.capped++;
    return { learnedSide, result: 'capped', turns: turns.length };
  }
  if (state.winner == null) {
    measurements.learned.draws++;
    measurements.baseline.draws++;
    return { learnedSide, result: 'draw', turns: turns.length };
  }
  const winner = state.winner === learnedSide ? 'learned' : 'baseline';
  measurements[winner].wins++;
  measurements[winner === 'learned' ? 'baseline' : 'learned'].losses++;
  return { learnedSide, result: winner, winner: state.winner, turns: turns.length };
}

function numeric(name, raw, minimum = 1, integer = true) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < minimum || (integer && !Number.isSafeInteger(n))) {
    throw new Error('--' + name + ' must be ' + (integer ? 'an integer' : 'a number') + ' >= ' + minimum + '.');
  }
  return n;
}

function main() {
  const { values } = parseArgs({ options: {
    baseline: { type: 'string' },
    'baseline-weights': { type: 'string' },
    'baseline-label': { type: 'string' },
    weights: { type: 'string', default: path.resolve(__dirname, '../public/contact-model.json') },
    report: { type: 'string' },
    pairs: { type: 'string', default: '4' },
    'opening-offset': { type: 'string', default: '0' },
    'time-ms': { type: 'string', default: '75' },
    'max-depth': { type: 'string', default: '8' },
    'turn-limit': { type: 'string', default: '65' },
    seed: { type: 'string', default: '94027' },
    preset: { type: 'string', default: 'one-lancer' },
    'policy-weight': { type: 'string' },
    'policy-limit': { type: 'string' },
    'value-weight': { type: 'string' },
    'no-proofs': { type: 'boolean' },
    'one-sided': { type: 'boolean' },
    help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('node scripts/arena-contact.js [--baseline path/to/frozen-checkout] [--baseline-weights incumbent.json] [--weights weights.json] [--pairs 4] [--time-ms 75] [--max-depth 8] [--turn-limit 65] [--seed 94027] [--preset one-lancer] [--report result.json]');
    return;
  }
  const pairs = numeric('pairs', values.pairs);
  const openingOffset = numeric('opening-offset', values['opening-offset'], 0);
  const maxTurns = numeric('turn-limit', values['turn-limit']);
  const seed = numeric('seed', values.seed);
  const search = { timeMs: numeric('time-ms', values['time-ms']), maxDepth: numeric('max-depth', values['max-depth']),
    balancedReplies: !values['one-sided'] };
  const config = {};
  for (const [flag, property] of [['policy-weight', 'policyWeight'], ['policy-limit', 'policyLimit'], ['value-weight', 'valueWeight']]) {
    if (values[flag] !== undefined) config[property] = numeric(flag, values[flag], 0, flag === 'policy-limit');
  }
  if (values['no-proofs']) config.proofs = false;
  const baselineRoot = values.baseline ? path.resolve(values.baseline) : path.resolve(__dirname, '..');
  const baselineGame = require(path.join(baselineRoot, 'game.js'));
  if (baselineGame.ROWS !== Game.ROWS || baselineGame.COLS !== Game.COLS) {
    throw new Error('The baseline checkout must use the same board dimensions (' + Game.ROWS + ' rows by ' + Game.COLS + ' columns).');
  }
  const baseline = values['baseline-weights']
    ? require(path.join(baselineRoot, 'engine/learned-bot.js'))
      .create(JSON.parse(fs.readFileSync(values['baseline-weights'], 'utf8')), config).analyze
    : require(path.join(baselineRoot, 'engine/search.js')).analyze;
  const learned = LearnedBot.create(JSON.parse(fs.readFileSync(values.weights, 'utf8')), config).analyze;
  const engines = { baseline, learned };
  const measurements = { baseline: stats(), learned: stats() };
  const games = [];
  // Warm both implementations before measuring either, including the legal
  // rules paths each checkout independently loads.
  const warmup = Game.freshState();
  baseline(warmup, search);
  learned(warmup, search);
  const started = performance.now();
  for (let pair = 0; pair < pairs; pair++) {
    const opening = heldOutOpening(pair + openingOffset, seed, values.preset);
    for (const side of [pair % 2, 1 - pair % 2]) {
      const result = { pair: pair + 1, ...match(opening, side, engines, search, maxTurns, measurements) };
      games.push(result);
      console.log(JSON.stringify(result));
    }
  }
  const baselineLabel = values['baseline-label'] ||
    (values['baseline-weights'] ? 'Learned incumbent' : values.baseline ? 'external checkout' : 'Classic');
  const report = { baseline: baselineLabel, pairs, seed, openingOffset, preset: values.preset, search, maxTurns, config,
    measurements, games, elapsedSeconds: (performance.now() - started) / 1000 };
  if (values.report) fs.writeFileSync(values.report, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
}

if (require.main === module) {
  try { main(); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
