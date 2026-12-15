(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../game'));
  else root.ContactNeural = factory(root.ContactGame);
}(typeof globalThis !== 'undefined' ? globalThis : this, function (G) {
  'use strict';

  const VERSION = 1;
  const HIDDEN = 12;
  const POSITION = 30;
  const ACTION = 29;
  const BOARD_SIZE = G.ROWS * G.COLS;
  const TYPES = Object.keys(G.TYPES);
  const TYPE_INDEX = Object.fromEntries(TYPES.map((type, i) => [type, i]));
  const ACTION_INDEX = { endTurn: 0, move: 1, attack: 2, rotate: 3 };
  const square = (r, c) => r * G.COLS + c;
  const row = at => Math.floor(at / G.COLS);
  const col = at => at % G.COLS;
  const NEIGHBORS = Array.from({length: BOARD_SIZE}, (_, at) =>
    G.DR.map((dr, d) => {
      const r = row(at) + dr, c = col(at) + G.DC[d];
      return G.inB(r, c) ? square(r, c) : -1;
    }));
  const DISTANCE = Array.from({length: BOARD_SIZE}, (_, a) =>
    Uint8Array.from({length: BOARD_SIZE}, (_, b) => Math.abs(row(a) - row(b)) + Math.abs(col(a) - col(b))));
  const MASKS = Object.fromEntries(TYPES.map(type => [type, Array.from({length: 4}, (_, facing) =>
    G.TYPES[type].shields.reduce((mask, side) => mask | (1 << ((side + facing) % 4)), 0))]));
  const softsign = value => value / (1 + Math.abs(value));
  const progress = (side, at) => (side === 0 ? row(at) : G.ROWS - 1 - row(at)) / (G.ROWS - 1);
  const boundedCount = (count, scale) => Math.min(count / scale, 1);

  function contacts(ctx, at, side, facing, vacated = -1) {
    let allies = 0, exposed = 0, threats = 0, attacks = 0, flanks = 0;
    for (let dir = 0; dir < 4; dir++) {
      const next = NEIGHBORS[at][dir];
      if (next < 0 || next === vacated) continue;
      const piece = ctx.board[next];
      if (!piece) continue;
      if (piece.owner === side) {
        allies++;
        continue;
      }
      const front = 1 << dir, back = 1 << ((dir + 2) % 4);
      const enemy = MASKS[piece.type][piece.facing];
      if (!(facing & front)) {
        exposed++;
        if (enemy & back) threats++;
      }
      if (!(enemy & back)) {
        flanks++;
        if (facing & front) attacks++;
      }
    }
    return {allies, exposed, threats, attacks, flanks};
  }

  // The rule engine produces immutable positions, so all actions at a node
  // can share its occupancy, objective distances and piece context.
  const prepared = new WeakMap();
  function prepare(state) {
    if (prepared.has(state)) return prepared.get(state);
    const board = G.movementBoard(state);
    const byId = new Map();
    const goals = (state.objectives || G.OBJECTIVES).map(([r, c]) => square(r, c));
    const onGoal = new Uint8Array(BOARD_SIZE);
    const side = state.turn;
    const context = {board, byId, onGoal, side, origin: new Map()};
    const ours = goals.filter(at => board[at]?.owner !== side);
    const theirs = goals.filter(at => board[at]?.owner !== 1 - side);
    const nearest = new Uint8Array(BOARD_SIZE);
    context.distanceToNeed = at => {
      if (!nearest[at]) {
        let best = 8;
        for (const goal of ours) best = Math.min(best, DISTANCE[at][goal]);
        nearest[at] = best + 1;
      }
      return nearest[at] - 1;
    };

    for (const goal of goals) onGoal[goal] = 1;
    const sides = [[], []];
    for (const piece of state.pieces) {
      if (piece.removed) continue;
      byId.set(piece.id, piece);
      sides[piece.owner].push(piece);
    }
    const input = new Float32Array(POSITION);
    const count = goals.length || 1;
    input.set([state.budget.moves / 2, +state.budget.rotate, +state.budget.attack,
      +state.firstTurn[side], +state.firstTurn[1 - side], state.moved.length / 2,
      boundedCount(goals.length, 6), goals.filter(at => !board[at]).length / count]);

    let i = 8;
    for (const owner of [side, 1 - side]) {
      const missing = owner === side ? ours : theirs;
      const pieces = sides[owner], types = new Uint8Array(TYPES.length);
      let advancement = 0, inContact = 0, exposed = 0;
      for (const piece of pieces) {
        types[TYPE_INDEX[piece.type]]++;
        const at = square(piece.r, piece.c);
        advancement += progress(owner, at);
        const links = contacts(context, at, owner, MASKS[piece.type][piece.facing]);
        inContact += links.attacks;
        exposed += links.exposed;
        if (owner === side) context.origin.set(piece.id, links);
      }
      let distance = 0, reachable = 0;
      for (const goal of missing) {
        let best = 8, inRange = false;
        for (const piece of pieces) {
          const at = square(piece.r, piece.c);
          if (onGoal[at]) continue;
          const d = DISTANCE[at][goal], speed = G.TYPES[piece.type].pips;
          best = Math.min(best, d / speed);
          if (d <= speed) inRange = true;
        }
        distance += best;
        reachable += +inRange;
      }
      for (const total of types) input[i++] = boundedCount(total, 4);
      input[i++] = (goals.length - missing.length) / count;
      input[i++] = distance / (count * 8);
      input[i++] = reachable / count;
      input[i++] = advancement / Math.max(1, pieces.length);
      input[i++] = boundedCount(inContact, 4);
      input[i++] = boundedCount(exposed, 4);
    }
    context.position = input;
    prepared.set(state, context);
    return context;
  }

  function encodeAction(ctx, action, out, offset) {
    out.fill(0, offset, offset + ACTION);
    out[offset + ACTION_INDEX[action.t]] = 1;
    if (action.t === 'endTurn') return;
    const piece = ctx.byId.get(action.id);
    if (!piece) throw new TypeError('Action must name a live piece.');
    const from = square(piece.r, piece.c);
    const moving = action.t === 'move' || action.t === 'attack';
    const to = moving ? square(action.r, action.c) : from;
    const facing = action.t === 'rotate' ? action.dir : piece.facing;
    const victim = action.t === 'attack' ? ctx.board[to] : null;
    const before = ctx.origin.get(piece.id);
    const after = contacts(ctx, to, ctx.side, MASKS[piece.type][facing], moving ? from : -1);
    out[offset + 4 + TYPE_INDEX[piece.type]] = 1;
    let i = offset + 9;
    out[i++] = G.TYPES[piece.type].pips / 3;
    out[i++] = ctx.onGoal[from];
    out[i++] = ctx.onGoal[to];
    out[i++] = ctx.distanceToNeed(from) / 8;
    out[i++] = ctx.distanceToNeed(to) / 8;
    out[i++] = (ctx.distanceToNeed(from) - ctx.distanceToNeed(to)) / 3;
    out[i++] = DISTANCE[from][to] / 3;
    out[i++] = progress(ctx.side, to) - progress(ctx.side, from);
    out[i++] = progress(ctx.side, to);
    out[i++] = Math.abs(col(to) - (G.COLS - 1) / 2) / ((G.COLS - 1) / 2);
    out[i++] = before.allies / 4;
    out[i++] = after.allies / 4;
    out[i++] = before.exposed / 4;
    out[i++] = after.exposed / 4;
    out[i++] = (after.threats - before.threats) / 4;
    out[i++] = before.attacks / 4;
    out[i++] = after.attacks / 4;
    out[i++] = (after.flanks - before.flanks) / 4;
    out[i++] = victim ? G.TYPES[victim.type].pips / 3 : 0;
    out[i++] = victim ? G.TYPES[victim.type].shields.length / 3 : 0;
  }

  function example(state, preferredAction, alternateAction) {
    const ctx = prepare(state);
    const encode = action => {
      if (!action) return null;
      const input = new Float32Array(POSITION + ACTION);
      input.set(ctx.position);
      encodeAction(ctx, action, input, POSITION);
      return input;
    };
    return {preferred: encode(preferredAction), alternate: encode(alternateAction), position: ctx.position,
      perspective: ctx.side === 0 ? 1 : -1};
  }

  function random(seed) {
    let a = (Number(seed) >>> 0) || 1;
    return () => {
      a ^= a << 13;
      a ^= a >>> 17;
      a ^= a << 5;
      return (a >>> 0) / 2 ** 32;
    };
  }

  function create(seed = 1) {
    const rng = random(seed);
    const network = inputs => ({
      weights: Array.from({length: HIDDEN * (inputs + 1)}, () => (rng() - 0.5) * 2.2 / Math.sqrt(inputs)),
      output: Array.from({length: HIDDEN + 1}, () => (rng() - 0.5) / Math.sqrt(HIDDEN)),
    });
    return {version: VERSION, policy: network(POSITION + ACTION), value: network(POSITION)};
  }

  function validate(model) {
    function usable(weights, length) {
      if (!Array.isArray(weights) || weights.length !== length) return false;
      // Leave room for weighted sums and reject missing entries in sparse arrays.
      const limit = Math.sqrt(Number.MAX_VALUE);
      for (const weight of weights) {
        if (!Number.isFinite(weight) || Math.abs(weight) > limit) return false;
      }
      return true;
    }
    const valid = (net, inputs) => net &&
      usable(net.weights, HIDDEN * (inputs + 1)) && usable(net.output, HIDDEN + 1);
    if (model?.version !== VERSION || !valid(model.policy, POSITION + ACTION) || !valid(model.value, POSITION)) {
      throw new TypeError('Invalid Contact neural weights.');
    }
    return model;
  }

  function forward(net, input, hidden) {
    const length = input.length, stride = length + 1;
    let output = net.output[HIDDEN];
    for (let h = 0; h < HIDDEN; h++) {
      const start = h * stride;
      let activation = net.weights[start + length];
      for (let i = 0; i < length; i++) activation += net.weights[start + i] * input[i];
      hidden[h] = softsign(activation);
      output += net.output[h] * hidden[h];
    }
    return output;
  }

  function createPolicy(model) {
    const source = validate(model).policy;
    const weights = Float64Array.from(source.weights), output = Float64Array.from(source.output);
    const input = new Float32Array(ACTION), stride = POSITION + ACTION + 1;
    const previous = new WeakMap();
    return (state, action) => {
      let entry = previous.get(state);
      if (!entry) {
        const ctx = prepare(state), partial = new Float64Array(HIDDEN);
        for (let h = 0; h < HIDDEN; h++) {
          const start = h * stride;
          let activation = weights[start + stride - 1];
          for (let i = 0; i < POSITION; i++) activation += weights[start + i] * ctx.position[i];
          partial[h] = activation;
        }
        entry = {ctx, partial};
        previous.set(state, entry);
      }
      encodeAction(entry.ctx, action, input, 0);
      let score = output[HIDDEN];
      for (let h = 0; h < HIDDEN; h++) {
        const start = h * stride + POSITION;
        let activation = entry.partial[h];
        for (let i = 0; i < ACTION; i++) activation += weights[start + i] * input[i];
        score += output[h] * softsign(activation);
      }
      return Math.max(-8, Math.min(8, score));
    };
  }

  function createValue(model) {
    const source = validate(model).value;
    const net = {weights: Float64Array.from(source.weights), output: Float64Array.from(source.output)};
    const hidden = new Float64Array(HIDDEN);
    return state => {
      if (state.over) return state.winner === 0 ? 1 : state.winner === 1 ? -1 : 0;
      const ctx = prepare(state);
      const value = Math.tanh(forward(net, ctx.position, hidden));
      return ctx.side === 0 ? value : -value;
    };
  }

  function measure(model, examples) {
    validate(model);
    const hidden = new Float64Array(HIDDEN);
    let pairs = 0, correct = 0, loss = 0, outcomes = 0, error = 0;
    for (const sample of examples) {
      if (sample.preferred && sample.alternate) {
        const difference = forward(model.policy, sample.preferred, hidden) -
          forward(model.policy, sample.alternate, hidden);
        pairs++;
        correct += difference === 0 ? 0.5 : +(difference > 0);
        loss += Math.max(0, -difference) + Math.log1p(Math.exp(-Math.abs(difference)));
      }
      if (Number.isFinite(sample.outcome) && sample.position) {
        const estimate = Math.tanh(forward(model.value, sample.position, hidden)) * sample.perspective;
        outcomes++;
        error += (estimate - sample.outcome) ** 2;
      }
    }
    return {pairs, accuracy: pairs ? correct / pairs : null, policyLoss: pairs ? loss / pairs : null,
      outcomes, valueMse: outcomes ? error / outcomes : null};
  }

  function train(model, examples, options = {}) {
    validate(model);
    const epochs = options.epochs ?? 4, rate = options.learningRate ?? 0.02;
    if (!Number.isInteger(epochs) || epochs < 1 || !Number.isFinite(rate) || rate <= 0) {
      throw new RangeError('Expected positive epochs and learning rate.');
    }
    const rng = random(options.seed ?? 1);
    const indices = Array.from({length: examples.length}, (_, i) => i);
    const good = new Float64Array(HIDDEN), bad = new Float64Array(HIDDEN);
    for (let epoch = 0; epoch < epochs; epoch++) {
      for (let i = indices.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [indices[i], indices[j]] = [indices[j], indices[i]];
      }
      for (const index of indices) {
        const sample = examples[index];
        const factor = Number.isFinite(sample.weight) ? Math.max(0, Math.min(3, sample.weight)) : 1;
        const step = rate * factor;
        if (sample.preferred && sample.alternate) {
          const net = model.policy, inputs = sample.preferred, other = sample.alternate;
          const difference = forward(net, inputs, good) - forward(net, other, bad);
          // Pairwise logistic likelihood of the preferred action.
          const update = step / (1 + Math.exp(Math.min(40, difference)));
          const stride = inputs.length + 1;
          for (let h = 0; h < HIDDEN; h++) {
            const start = h * stride, weight = net.output[h] * update;
            const a = weight * (1 - Math.abs(good[h])) ** 2;
            const b = weight * (1 - Math.abs(bad[h])) ** 2;
            for (let i = 0; i < inputs.length; i++) net.weights[start + i] += a * inputs[i] - b * other[i];
            net.weights[start + inputs.length] += a - b;
            net.output[h] += update * (good[h] - bad[h]);
          }
        }
        if (Number.isFinite(sample.outcome) && sample.position) {
          const net = model.value, input = sample.position;
          const value = Math.tanh(forward(net, input, good));
          const update = step * (sample.outcome * sample.perspective - value) * (1 - value * value);
          const stride = input.length + 1;
          for (let h = 0; h < HIDDEN; h++) {
            const start = h * stride;
            const gradient = update * net.output[h] * (1 - Math.abs(good[h])) ** 2;
            for (let i = 0; i < input.length; i++) net.weights[start + i] += gradient * input[i];
            net.weights[start + input.length] += gradient;
            net.output[h] += update * good[h];
          }
          net.output[HIDDEN] += update;
        }
      }
    }
    return measure(model, examples);
  }

  return {create, createPolicy, createValue, example, measure, train, validate};
}));
