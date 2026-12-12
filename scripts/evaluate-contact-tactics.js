'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {parseArgs} = require('node:util');
const Game = require('../game');
const Rules = require('../engine/rules');
const LearnedBot = require('../engine/learned-bot');

function piece(owner, type, r, c, facing = 0) {
  return {owner, type, r, c, facing};
}

function position(pieces, objectives, player = 0, budget = Game.budgetFor(false)) {
  return {...Game.freshState({pieces, objectives}), turn: player, firstTurn: [false, false], budget};
}

// The training collector starts from full-army opening formations. These
// hand-composed sparse positions use custom objective layouts.
function fixtures() {
  const race = [
    piece(0, 'crusher', 2, 1), piece(0, 'blocker', 2, 3), piece(0, 'kicker', 6, 7),
    piece(1, 'blocker', 10, 0),
  ];
  const goals = [[4, 0], [4, 3], [4, 7]];
  const threat = [
    piece(0, 'crusher', 5, 7, 2), piece(1, 'kicker', 4, 0), piece(1, 'kicker', 4, 3),
    piece(1, 'sprinter', 3, 7),
  ];
  return [
    {name: 'White steps onto its last objective', kind: 'winNow', state: position([
      piece(0, 'blocker', 0, 0), piece(1, 'kicker', 8, 8),
    ], [[8, 7]], 1)},
    {name: 'Move and rotate before a winning capture', kind: 'winNow', state: position([
      piece(0, 'kicker', 5, 4, 3), piece(1, 'kicker', 6, 6, 2), piece(0, 'blocker', 2, 0),
    ], [[2, 0], [6, 6]])},
    {name: 'Two pieces must claim goals this turn', kind: 'winNow', state: position([
      piece(0, 'blocker', 3, 4), piece(0, 'kicker', 5, 1), piece(0, 'sprinter', 1, 8),
      piece(1, 'crusher', 10, 2),
    ], [[3, 1], [3, 4], [3, 8]])},
    {name: 'Advance a runner and win on the next turn', kind: 'winNext', state: position(race, [[2, 1], [2, 3], [2, 7]])},
    {name: 'Relocate a goal holder to force the follow-up win', kind: 'winNext', state: position([
      piece(0, 'blocker', 3, 1, 3), piece(0, 'blocker', 3, 4, 1), piece(0, 'kicker', 7, 7, 3),
      piece(0, 'blocker', 6, 3, 2), piece(1, 'kicker', 0, 4, 1), piece(1, 'blocker', 4, 5, 1),
    ], [[3, 1], [3, 4], [3, 7]])},
    {name: 'A second runner cuts off the strongest defensive reply', kind: 'winNext', state: position([
      piece(0, 'kicker', 3, 1, 1), piece(0, 'crusher', 3, 4, 3), piece(0, 'kicker', 7, 7, 1),
      piece(0, 'lancer', 8, 7), piece(0, 'crusher', 8, 6), piece(1, 'crusher', 2, 8, 3),
      piece(1, 'crusher', 6, 8, 3),
    ], [[3, 1], [3, 4], [3, 7]])},
    {name: 'The opponent can refute the suggested goal race', kind: 'unforced', state: position([
      piece(0, 'kicker', 6, 0), piece(1, 'blocker', 7, 4),
    ], [[6, 4]])},
    {name: 'Occupancy alone loses; orient the blocker at the objective', kind: 'defense', state: position(threat, goals)},
    {name: 'An immediate counter-capture defuses the objective threat', kind: 'defense', state: position([
      piece(0, 'crusher', 2, 7, 1), piece(1, 'blocker', 3, 1), piece(1, 'blocker', 3, 3),
      piece(1, 'kicker', 2, 8),
    ], [[3, 1], [3, 3], [3, 8]], 0, {moves: 0, rotate: false, attack: true})},
    {name: 'A remote defender cannot prevent a win on the next turn', kind: 'loss', state: position([
      piece(0, 'blocker', 10, 0), ...threat.slice(1),
    ], goals)},
  ];
}

function playTurn(state, turn) {
  if (!Array.isArray(turn) || !turn.length) throw new Error('missing turn');
  let next = state;
  for (const action of turn) {
    if (next.over || next.turn !== state.turn) throw new Error('turn continued after ending');
    next = Rules.applyAction(next, action);
  }
  if (!next.over && next.turn === state.turn) throw new Error('turn did not finish');
  return next;
}

// Independently enumerate legal end positions for the two narrow oracles.
// Their sparse fixtures keep the brute-force verification tractable.
function* endings(state, seen = new Set()) {
  const key = Rules.stateKey(state);
  if (seen.has(key)) return;
  if (seen.size >= 50000) throw new Error('tactical fixture is too large for its full oracle');
  seen.add(key);
  if (state.over) {
    yield state;
    return;
  }
  for (const action of Rules.actions(state)) {
    const next = Rules.applyAction(state, action);
    if (next.over || action.t === 'endTurn') yield next;
    else yield* endings(next, seen);
  }
}

function safe(position, player) {
  return position.over ? position.winner !== 1 - player : !Rules.findWinningTurn(position)?.length;
}

function winsThisOrNextTurn(after, player) {
  if (after.over) return after.winner === player;
  if (!safe(after, player)) return false;
  for (const reply of endings(after)) {
    if (reply.over ? reply.winner !== player : !Rules.findWinningTurn(reply)?.length) return false;
  }
  return true;
}

function verifyFixture(state, kind) {
  if (kind === 'winNow') return Boolean(Rules.findWinningTurn(state)?.length);
  if (Rules.findWinningTurn(state)?.length) return false;
  const pass = Rules.applyAction(state, {t: 'endTurn'});
  if (kind === 'defense' || kind === 'loss') {
    if (safe(pass, state.turn)) return false;
    for (const next of endings(state)) {
      if (safe(next, state.turn)) return kind === 'defense';
    }
    return kind === 'loss';
  }
  for (const next of endings(state)) {
    if (winsThisOrNextTurn(next, state.turn)) return kind === 'winNext';
  }
  return kind === 'unforced';
}

function inspect(state, kind, result) {
  const after = playTurn(state, result.bestTurn);
  const player = state.turn;
  const allowedReplyWin = !safe(after, player);
  let solved;
  switch (kind) {
    case 'winNow': solved = after.over && after.winner === player; break;
    case 'winNext': solved = winsThisOrNextTurn(after, player); break;
    case 'unforced': solved = result.winningLine !== player; break;
    case 'defense': solved = !allowedReplyWin; break;
    case 'loss': solved = result.winningLine === 1 - player && result.winIn === 1 && allowedReplyWin; break;
  }

  let falseProof = false;
  if (result.forced) {
    if (result.winningLine === player) {
      falseProof = !winsThisOrNextTurn(after, player);
    } else {
      for (const turn of endings(state)) {
        if (safe(turn, player)) { falseProof = true; break; }
      }
    }
    let replay = state;
    for (const turn of result.pv) {
      if (turn.player !== replay.turn) throw new Error('incorrect player in proven line');
      replay = playTurn(replay, turn.actions);
    }
    falseProof ||= !replay.over || replay.winner !== result.winningLine;
  }
  return {
    solved, forced: result.forced === true, falseProof,
    allowedReplyWin, winningLine: result.winningLine, winIn: result.winIn,
    bestTurn: result.bestTurn, elapsedMs: Number(result.elapsedMs?.toFixed(2)),
  };
}

function main() {
  const {values} = parseArgs({options: {
    baseline: {type: 'string'},
    weights: {type: 'string', default: path.resolve(__dirname, '../public/contact-model.json')},
    'time-ms': {type: 'string', default: '350'},
    report: {type: 'string'},
    help: {type: 'boolean'},
  }});
  if (values.help) {
    console.log('node scripts/evaluate-contact-tactics.js [--baseline path/to/frozen-checkout] [--weights weights.json] [--time-ms 350] [--report result.json]');
    return;
  }
  const baselineRoot = values.baseline ? path.resolve(values.baseline) : path.resolve(__dirname, '..');
  const timeMs = Number(values['time-ms']);
  if (!Number.isFinite(timeMs) || timeMs < 1) throw new Error('--time-ms must be positive.');
  const baselineGame = require(path.join(baselineRoot, 'game.js'));
  if (baselineGame.ROWS !== Game.ROWS || baselineGame.COLS !== Game.COLS) {
    throw new Error('The baseline checkout must use the same board dimensions (' + Game.ROWS + ' rows by ' + Game.COLS + ' columns).');
  }
  const baseline = require(path.join(baselineRoot, 'engine/search.js')).analyze;
  const learned = LearnedBot.create(JSON.parse(fs.readFileSync(values.weights, 'utf8'))).analyze;
  const options = {timeMs, maxDepth: 4, balancedReplies: true};
  const cases = fixtures().map(({name, kind, state}, index) => {
    if (!verifyFixture(state, kind)) throw new Error('Ground truth failed for ' + name);
    const results = {name, kind};
    for (const [label, search] of index % 2 ? [['learned', learned], ['baseline', baseline]] : [['baseline', baseline], ['learned', learned]]) {
      try {
        results[label] = inspect(state, kind, search(state, options));
      } catch (error) {
        results[label] = {solved: false, error: error.message};
      }
    }
    return results;
  });
  const metrics = {};
  for (const label of ['baseline', 'learned']) {
    const results = cases.map(entry => entry[label]);
    metrics[label] = {
      solved: results.filter(result => result.solved).length,
      verifiedProofs: results.filter(result => result.forced && !result.falseProof).length,
      falseProofs: results.filter(result => result.falseProof).length,
      errors: results.filter(result => result.error).length,
    };
  }
  const report = {baseline: values.baseline ? 'external checkout' : 'Classic', options, metrics, cases};
  if (values.report) fs.writeFileSync(values.report, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
  if (Object.values(metrics).some(metric => metric.errors || metric.falseProofs)) process.exitCode = 1;
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
