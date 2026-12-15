'use strict';

const fs = require('node:fs');
const { parseArgs } = require('node:util');
const { performance } = require('node:perf_hooks');
const Game = require('../game');
const Rules = require('../engine/rules');
const Evaluation = require('../engine/evaluate');
const Neural = require('../engine/neural');
const Board = require('../public/analysis-board-state');

const END = { t: 'endTurn' };
const GENERATED = { validate: false };
const FAST = { fast: true };
const DATA_TIMEOUT = Symbol('data timeout');
const PRESETS = ['original', 'three-lancers', 'wide-three-lancers'];
const actionKey = ({ t, id, r, c, dir }) => [t, id, r, c, dir].join(',');
const signFor = side => side === 0 ? 1 : -1;

function seeded(seed) {
  let n = seed >>> 0 || 1;
  return () => {
    n ^= n << 13;
    n ^= n >>> 17;
    n ^= n << 5;
    return (n >>> 0) / 0x100000000;
  };
}

function shuffled(values, random) {
  const copy = values.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[j], copy[i]] = [copy[i], copy[j]];
  }
  return copy;
}

function opening(index, random, presets) {
  let state = Board.preset(presets[index % presets.length]);
  // Keep clean starts as well as varied openings separated by legal turn boundaries.
  if (random() < 0.5) return state;
  const turns = 1 + index % 3;
  for (let i = 0; i < turns && !state.over; i++) {
    while (!state.over && state.budget.moves) {
      const moves = Rules.actions(state).filter(action => action.t === 'move');
      if (!moves.length) break;
      state = Rules.applyAction(state, moves[Math.floor(random() * moves.length)], GENERATED);
    }
    if (!state.over) state = Rules.applyAction(state, END, GENERATED);
  }
  return state;
}

function rankAtomic(state, random, sample, learned) {
  const sign = signFor(state.turn);
  const moves = [];
  const forcing = [];
  const selected = [];
  for (const action of Rules.actions(state)) {
    if (action.t === 'attack' || action.t === 'endTurn' ||
      (action.t === 'move' && state.objectives.some(([r, c]) => r === action.r && c === action.c))) {
      forcing.push(action);
    } else if (action.t === 'move') moves.push(action);
    else selected.push(action);
  }

  // Most opening rotations leave the evaluated position unchanged. Keep a
  // separate sample so they do not crowd out plans involving movement.
  const options = [...forcing,
    ...shuffled(moves, random).slice(0, sample),
    ...shuffled(selected, random).slice(0, Math.ceil(sample / 3))];
  const ranks = options.map(action => {
    const child = Rules.applyAction(state, action, GENERATED);
    const position = sign * Evaluation.evaluate(child, FAST).score;
    const tieBreak = action.t === 'endTurn' ? 0.16 : random() * 0.3;
    return { action, child, rank: position + tieBreak, position };
  }).sort((a, b) => b.rank - a.rank);

  if (learned && ranks.length > 1 && !ranks[0].child.over) {
    // Apply the previous generation to the best plausible actions while
    // retaining the reply checks and branching diversity used for targets.
    const lead = ranks.slice(0, 6);
    const score = typeof learned.prepare === 'function'
      ? learned.prepare(state) : action => learned(state, action);
    for (const row of lead) row.rank += 2.5 * Math.tanh(score(row.action));
    lead.sort((a, b) => b.rank - a.rank);
    return lead.concat(ranks.slice(6));
  }
  return ranks;
}

function playGreedy(input, random, sample, check, learned, forced, firstRanks) {
  let state = input;
  const path = [];
  let ranks = firstRanks;
  while (!state.over && state.turn === input.turn) {
    check();
    const win = Rules.findWinningTurn(state, check);
    if (win?.length && !forced) {
      for (const action of win) {
        const next = Rules.applyAction(state, action, GENERATED);
        path.push({ state, action, ranks: null, exact: true });
        state = next;
      }
      break;
    }
    ranks ||= rankAtomic(state, random, sample, learned);
    const chosen = forced || ranks[0];
    path.push({ state, action: chosen.action, ranks });
    state = chosen.child;
    forced = null;
    ranks = null;
  }
  return { state, path };
}

function trainTurn(state, random, sample, check, learned) {
  // A tactical win takes precedence over exploration and model predictions.
  const win = Rules.findWinningTurn(state, check);
  if (win?.length) {
    const plan = playGreedy(state, random, sample, check, learned);
    return { actual: plan, preferred: plan, replies: [], trustworthy: true };
  }

  const root = rankAtomic(state, random, sample, learned);
  const starts = [];
  const pieces = new Set();
  for (const row of root) {
    if (row.action.t === 'endTurn' || pieces.has(row.action.id)) continue;
    starts.push(row);
    pieces.add(row.action.id);
    if (starts.length === 3) break;
  }
  starts.push(root.find(row => row.action.t === 'endTurn'));

  const sign = signFor(state.turn);
  const replySeed = Math.floor(random() * 0x100000000);
  function examine(plan) {
    if (plan.state.over) return { ...plan, score: sign * Evaluation.evaluate(plan.state).score, safe: true };
    if (Rules.findWinningTurn(plan.state, check)?.length) {
      return { ...plan, score: -Evaluation.WIN_SCORE, safe: false };
    }
    const reply = playGreedy(plan.state, seeded(replySeed), Math.max(6, Math.floor(sample * 0.65)), check, learned);
    const score = sign * (0.76 * Evaluation.evaluate(reply.state, FAST).score +
      0.24 * Evaluation.evaluate(plan.state, FAST).score);
    return { ...plan, score, safe: true };
  }

  const candidates = [];
  for (const forced of starts) {
    const plan = playGreedy(state, random, sample, check, learned, forced, root);
    candidates.push(plan);
    // Compare a second movement with ending at that exact prefix. Train
    // either answer when playing it out exposes a better or worse reply.
    const step = plan.path.findIndex(({ state, action }) => action.t === 'move' && state.moved.length);
    if (step > 0) {
      const prefix = plan.path[step].state;
      candidates.push({ state: Rules.applyAction(prefix, END, GENERATED),
        path: [...plan.path.slice(0, step), { state: prefix, action: END, ranks: plan.path[step].ranks }] });
    }
  }
  const replies = candidates.map(examine).sort((a, b) => b.score - a.score);

  const preferred = replies[0];
  const plausible = replies.filter(plan => plan.safe && plan.score > preferred.score - 6);
  const actual = random() < 0.13 && plausible.length > 1
    ? plausible[Math.floor(random() * plausible.length)] : preferred;
  return { actual, preferred, replies, trustworthy: preferred.safe };
}

function strongestRejected(state, action, alternatives, random) {
  const key = actionKey(action);
  if (alternatives?.length) {
    const shown = alternatives.find(row => actionKey(row.action) === key);
    const worse = alternatives.filter(row => actionKey(row.action) !== key &&
      (!shown || row.position < shown.position - 0.2));
    if (worse.length) return worse[random() < 0.7 ? 0 : Math.floor(random() * worse.length)].action;
  }
  if (action.t === 'endTurn') return null;
  // An early End Turn cannot preserve an immediate win in progress.
  return alternatives ? null : END;
}

function recordExamples(turn, random) {
  const { preferred, replies, trustworthy, actual } = turn;
  const records = [];
  for (let step = 0; step < preferred.path.length; step++) {
    const { state, action, ranks, exact } = preferred.path[step];
    let alternative = trustworthy && strongestRejected(state, action, ranks, random);
    if (trustworthy) {
      const key = actionKey(action);
      const refuted = replies.find(plan => plan !== preferred && plan.score < preferred.score - 0.4 &&
        plan.path[step]?.state === state && actionKey(plan.path[step].action) !== key);
      if (refuted) alternative = refuted.path[step].action;
    }
    if (!alternative && (step > 0 || preferred !== actual)) continue;
    if (alternative) {
      const example = Neural.example(state, action, alternative);
      if (exact) example.weight = 2;
      records.push({ example, valueTarget: preferred === actual });
    } else {
      records.push({ example: Neural.example(state, null, null), valueTarget: true });
    }
  }
  if (preferred !== actual) {
    records.push({ example: Neural.example(actual.path[0].state, null, null), valueTarget: true });
  }
  return records;
}

function collect(options, previousModel, offset, count, deadline) {
  const learned = previousModel ? Neural.createPolicy(previousModel) : null;
  const training = [], validation = [];
  const stats = { games: 0, wins: [0, 0], capped: 0, turns: 0, policy: 0, value: 0 };
  const check = () => { if (performance.now() >= deadline) throw DATA_TIMEOUT; };
  try {
    for (let i = offset; i < offset + count; i++) {
      check();
      const random = seeded(options.seed ^ Math.imul(i + 1, 0x9e3779b9));
      let state = opening(i, random, options.presets);
      const sample = [];
      let turns = 0;
      while (!state.over && turns < options.turnLimit) {
        check();
        const turn = trainTurn(state, random, options.sample, check, learned);
        sample.push(...recordExamples(turn, random));
        state = turn.actual.state;
        turns++;
      }

      const winner = state.over ? state.winner : null;
      if (winner === 0 || winner === 1) stats.wins[winner]++;
      else stats.capped++;
      const group = i % 8 === 5 ? validation : training;
      for (const { example, valueTarget } of sample) {
        if (valueTarget && (winner === 0 || winner === 1)) {
          example.outcome = signFor(winner);
          stats.value++;
        }
        if (example.preferred && example.alternate) stats.policy++;
        else if (!Object.hasOwn(example, 'outcome')) continue;
        group.push(example);
      }
      stats.games++;
      stats.turns += turns;
    }
  } catch (error) {
    if (error !== DATA_TIMEOUT) throw error;
  }
  return { training, validation, stats };
}

function main() {
  const { values } = parseArgs({ options: {
    output: { type: 'string' },
    report: { type: 'string' },
    resume: { type: 'string' },
    presets: { type: 'string', default: PRESETS.join(',') },
    games: { type: 'string', default: '1200' },
    seed: { type: 'string', default: '3219' },
    epochs: { type: 'string', default: '3' },
    seconds: { type: 'string', default: '120' },
    sample: { type: 'string', default: '11' },
    'turn-limit': { type: 'string', default: '70' },
    help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('node scripts/train-contact.js --output weights.json [--resume weights.json] [--presets original,three-lancers] [--report run.json] [--games 1200] [--seconds 120] [--seed 3219] [--epochs 3] [--sample 11] [--turn-limit 70]');
    console.log('--seconds caps self-play data generation. Model fitting runs after each phase.');
    return;
  }
  if (!values.output) throw new Error('Provide a model path with --output.');
  const presets = values.presets.split(',').map(preset => preset.trim());
  const playable = new Set(Board.presets().map(preset => preset.id).filter(id => id !== 'empty'));
  if (presets.some(id => !playable.has(id))) throw new Error('Provide a comma-separated list of playable preset IDs.');
  const options = {
    presets,
    games: positive('games', values.games, 2),
    seed: positive('seed', values.seed),
    epochs: positive('epochs', values.epochs),
    seconds: positive('seconds', values.seconds, 2),
    sample: positive('sample', values.sample, 4),
    turnLimit: positive('turn-limit', values['turn-limit'], 4),
  };

  const model = values.resume ? Neural.validate(JSON.parse(fs.readFileSync(values.resume, 'utf8'))) : Neural.create(options.seed);
  const reference = structuredClone(model);
  const started = performance.now();
  const firstCount = Math.floor(options.games * 0.4) || 1;
  const firstEnd = started + options.seconds * 460;
  const first = collect(options, values.resume ? model : null, 0, firstCount, firstEnd);
  if (first.training.length < 8) throw new Error('Too little self-play data. Increase --seconds or --games.');
  const baseline = measure(model, first.validation);
  const training = { epochs: options.epochs, seed: options.seed };
  const firstFit = Neural.train(model, first.training, training);
  const phaseOne = { ...first.stats, training: first.training.length, heldOut: first.validation.length,
    fit: firstFit, baseline, heldOutFit: measure(model, first.validation), seconds: (performance.now() - started) / 1e3 };
  console.log(JSON.stringify({ phase: 'bootstrap', ...phaseOne }));

  const followStart = performance.now();
  const followEnd = followStart + options.seconds * 1e3 - (Math.min(followStart, firstEnd) - started);
  const second = collect(options, model, first.stats.games, options.games - first.stats.games, followEnd);
  const replay = first.training.filter((_, i) => i % 3 === 0).concat(second.training);
  const secondFit = Neural.train(model, replay, { ...training, seed: options.seed + 1 });
  const phaseTwo = { ...second.stats, training: second.training.length, replay: replay.length, heldOut: second.validation.length,
    fit: secondFit, heldOutFit: measure(model, second.validation), seconds: (performance.now() - followStart) / 1e3 };
  console.log(JSON.stringify({ phase: 'learned self-play', ...phaseTwo }));

  const heldOut = first.validation.concat(second.validation);
  const referenceHeldOut = measure(reference, heldOut);
  const trainedHeldOut = measure(model, heldOut);
  const accepted = {
    policy: trainedHeldOut?.policyLoss < referenceHeldOut?.policyLoss,
    value: trainedHeldOut?.valueMse < referenceHeldOut?.valueMse,
  };
  if (!accepted.policy) model.policy = reference.policy;
  if (!accepted.value) model.value = reference.value;
  const summary = { options, phases: [phaseOne, phaseTwo], referenceHeldOut, trainedHeldOut, accepted, finalHeldOut: measure(model, heldOut),
    elapsedSeconds: (performance.now() - started) / 1e3 };
  fs.writeFileSync(values.output, JSON.stringify(model) + '\n');
  if (values.report) fs.writeFileSync(values.report, JSON.stringify(summary, null, 2) + '\n');
  console.log(JSON.stringify({ output: values.output, ...summary }));
}

function positive(name, raw, minimum = 1) {
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum) throw new Error('--' + name + ' must be an integer >= ' + minimum + '.');
  return value;
}

function measure(model, samples) {
  return samples.length ? Neural.measure(model, samples) : null;
}

if (require.main === module) {
  try { main(); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
