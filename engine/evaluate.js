(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../game'));
  else root.ContactEvaluation = factory(root.ContactGame);
}(typeof globalThis !== 'undefined' ? globalThis : this, function (G) {
  'use strict';
  const WIN_SCORE = 100000;
  const LIMIT = 20000;
  // Travel is measured in hundredths of a movement action.
  const OBJECTIVE_APPROACH = 450;
  const DEFAULT_WEIGHTS = Object.freeze({
    objectives: 14, proximity: 3.2, mobility: 0.075, safety: 0.7, support: 6, material: 1,
  });
  const DEFAULT_PIECE_VALUES = Object.freeze({
    kicker: 10, sprinter: 12, lancer: 11, blocker: 9, crusher: 12,
  });
  const SQUARES = G.ROWS * G.COLS;
  const index = (r, c) => r * G.COLS + c;
  const NEIGHBORS = Array.from({length: SQUARES}, (_, square) =>
    G.DR.map((dr, dir) => {
      const r = Math.floor(square / G.COLS) + dr;
      const c = square % G.COLS + G.DC[dir];
      return G.inB(r, c) ? index(r, c) : -1;
    }));
  const SHIELDS = Object.fromEntries(Object.entries(G.TYPES).map(([type, rule]) =>
    [type, Array.from({length: 4}, (_, facing) =>
      rule.shields.reduce((mask, shield) => mask | (1 << ((shield + facing) % 4)), 0))]));

  // Distances in hundredths of a movement action. The fractional component
  // gives credit for progress within the same move while favoring fast pieces.
  const TRAVEL = Array.from({length: 4}, (_, speed) => {
    const costs = new Uint16Array(SQUARES * SQUARES);
    if (speed === 0) return costs;
    for (let from = 0; from < SQUARES; from++) {
      for (let to = 0; to < SQUARES; to++) {
        const distance = Math.abs(Math.floor(from / G.COLS) - Math.floor(to / G.COLS))
          + Math.abs(from % G.COLS - to % G.COLS);
        costs[from * SQUARES + to] = Math.ceil(distance / speed) * 64 + distance * (36 / speed);
      }
    }
    return costs;
  });
  const POPCOUNT = new Uint8Array(64);
  for (let n = 1; n < POPCOUNT.length; n++) POPCOUNT[n] = POPCOUNT[n >> 1] + (n & 1);
  const EMPTY_BREAKDOWN = () => ({
    material: 0, objectives: 0, proximity: 0, mobility: 0, safety: 0, support: 0, total: 0,
  });

  function configured(defaults, overrides) {
    if (!overrides) return defaults;
    const result = {...defaults};
    for (const key of Object.keys(defaults)) {
      if (Number.isFinite(overrides[key])) result[key] = overrides[key];
    }
    return result;
  }

  // Authoritative game-over state, including wins awarded by the server clock.
  function terminalWinner(state) {
    return state.over && (state.winner === 0 || state.winner === 1) ? state.winner : null;
  }
  function isTerminalDraw(state) {
    return !!(state.over && state.draw && state.winner == null);
  }

  function approachCost(travel, offset, goal) {
    if (!goal.flanks) return travel[offset + goal.square];
    // A hostile holder has to be taken from an exposed side. If every flank
    // is sealed, assume at least one additional action to open a route.
    let nearest = Infinity;
    for (const square of goal.flanks) nearest = Math.min(nearest, travel[offset + square]);
    return goal.surcharge + (Number.isFinite(nearest) ? nearest : travel[offset + goal.square] + 100);
  }

  function goalReadiness(travel, offset, goal) {
    return Math.max(0, 1 - travel[offset + goal.square] / OBJECTIVE_APPROACH);
  }

  function assignGoals(board, available, goals) {
    if (goals.length === 0) return [0, 0, 0];
    const missingCost = 2200;
    if (goals.length > 6) {
      // Bound the work for custom setups with many objectives.
      const unused = available.slice();
      let total = 0, readiness = 0;
      for (const goal of goals) {
        let chosen = -1, best = Infinity;
        for (let i = 0; i < unused.length; i++) {
          const square = unused[i], speed = G.TYPES[board[square].type].pips;
          const cost = approachCost(TRAVEL[speed], square * SQUARES, goal);
          if (cost < best) { best = cost; chosen = i; }
        }
        total += chosen < 0 ? missingCost : best;
        if (chosen >= 0) {
          const square = unused[chosen];
          readiness += goalReadiness(TRAVEL[G.TYPES[board[square].type].pips], square * SQUARES, goal);
          unused.splice(chosen, 1);
        }
      }
      return [total / 100, readiness, available.length - unused.length];
    }
    const all = (1 << goals.length) - 1;
    const dp = new Float64Array(all + 1);
    const readiness = new Float64Array(all + 1);
    const costs = new Float64Array(goals.length);
    const credits = new Float64Array(goals.length);
    dp.fill(Infinity);
    dp[0] = 0;
    for (const square of available) {
      const speed = G.TYPES[board[square].type].pips;
      const offset = square * SQUARES;
      for (let j = 0; j < goals.length; j++) {
        costs[j] = approachCost(TRAVEL[speed], offset, goals[j]);
        credits[j] = goalReadiness(TRAVEL[speed], offset, goals[j]);
      }
      // Assigning one piece always increases the mask. Iterate down so the
      // same piece never gets assigned to more than one goal.
      for (let mask = all - 1; mask >= 0; mask--) {
        const assigned = dp[mask];
        if (assigned === Infinity) continue;
        for (let open = all ^ mask; open; open &= open - 1) {
          const bit = open & -open;
          const goal = 31 - Math.clz32(bit);
          const next = mask | bit, value = assigned + costs[goal];
          const credit = readiness[mask] + credits[goal];
          if (value < dp[next] || (value === dp[next] && credit > readiness[next])) {
            dp[next] = value;
            readiness[next] = credit;
          }
        }
      }
    }
    if (dp[all] !== Infinity) return [dp[all] / 100, readiness[all], goals.length];
    let best = Infinity, bestReadiness = 0, assigned = 0;
    for (let mask = 0; mask < all; mask++) {
      const cost = dp[mask] + missingCost * (goals.length - POPCOUNT[mask]);
      if (cost < best || (cost === best && readiness[mask] > bestReadiness)) {
        best = cost;
        bestReadiness = readiness[mask];
        assigned = POPCOUNT[mask];
      }
    }
    return [best / 100, bestReadiness, assigned];
  }

  function movementReach(board, sideSquares, shieldMasks, weights, breakdown) {
    const reach = [new Uint8Array(SQUARES), new Uint8Array(SQUARES)];
    const seen = new Uint8Array(SQUARES);
    const queue = new Int16Array(SQUARES);
    let stamp = 0;
    for (let side = 0; side < 2; side++) {
      let mobility = 0;
      for (const square of sideSquares[side]) {
        const speed = G.TYPES[board[square].type].pips;
        const directions = shieldMasks[square];
        let head = 0, tail = 1;
        queue[0] = square;
        seen[square] = ++stamp;
        // Each breadth-first layer uses one pip along a shortest legal path.
        for (let step = 0; step < speed && head < tail; step++) {
          const end = tail;
          while (head < end) {
            for (const next of NEIGHBORS[queue[head++]]) {
              if (next < 0 || board[next] || seen[next] === stamp) continue;
              seen[next] = stamp;
              queue[tail++] = next;
              reach[side][next] |= directions;
            }
          }
        }
        mobility += tail - 1;
      }
      breakdown[side].mobility = weights.mobility * mobility;
    }
    return reach;
  }

  function evaluate(state, options) {
    const terminal = terminalWinner(state);
    if (terminal !== null) return {score: terminal === 0 ? WIN_SCORE : -WIN_SCORE, terminal: true, winner: terminal};
    if (isTerminalDraw(state)) return {score: 0, terminal: true, winner: null, draw: true};

    options = options || {};
    const weights = configured(DEFAULT_WEIGHTS, options.weights);
    const pieceValues = configured(DEFAULT_PIECE_VALUES, options.pieceValues);
    const board = new Array(SQUARES);
    const shieldMasks = new Uint8Array(SQUARES);
    const sideSquares = [[], []];
    const breakdown = [EMPTY_BREAKDOWN(), EMPTY_BREAKDOWN()];
    for (const p of state.pieces) {
      if (p.removed) continue;
      const square = index(p.r, p.c);
      board[square] = p;
      shieldMasks[square] = SHIELDS[p.type][p.facing];
      sideSquares[p.owner].push(square);
      breakdown[p.owner].material += pieceValues[p.type] * weights.material;
    }

    const onGoal = new Uint8Array(SQUARES);
    const targets = [[], []];
    for (const [r, c] of state.objectives || G.OBJECTIVES) {
      const square = index(r, c);
      const holder = board[square];
      onGoal[square] = 1;
      if (!holder) {
        const goal = {square, flanks: null};
        targets[0].push(goal);
        targets[1].push(goal);
        continue;
      }
      const part = breakdown[holder.owner];
      const flanks = [];
      for (let dir = 0; dir < 4; dir++) {
        const neighbor = NEIGHBORS[square][dir];
        if (neighbor < 0 || (shieldMasks[square] & (1 << dir)) || board[neighbor]?.owner === holder.owner) continue;
        flanks.push(neighbor);
      }
      part.objectives += weights.objectives;
      part.support += weights.support * (4 - flanks.length) / 4;
      targets[1 - holder.owner].push({square, flanks, surcharge: 100 + 40 * (4 - flanks.length)});
    }

    // Score each board for both sides under the same conditions. An action
    // budget belongs to search, including when analyzing a partially played turn.
    const reach = options.fast ? null : movementReach(board, sideSquares, shieldMasks, weights, breakdown);
    for (let side = 0; side < 2; side++) {
      const part = breakdown[side];
      const available = sideSquares[side].filter(square => !onGoal[square]);
      // A piece already assigned to approach an objective earns some of its
      // value before the last move. Score the remaining travel separately so
      // the approach and the eventual occupation only count once.
      const [cost, readiness, assigned] = assignGoals(board, available, targets[side]);
      const creditedTravel = OBJECTIVE_APPROACH / 100 * (assigned - readiness);
      part.proximity = weights.objectives * readiness - weights.proximity * (cost - creditedTravel);
      let totalThreat = 0, largestThreat = 0;
      for (const square of sideSquares[side]) {
        let danger = 0;
        for (let dir = 0; dir < 4 && danger < 1; dir++) {
          if (shieldMasks[square] & (1 << dir)) continue;
          const flank = NEIGHBORS[square][dir];
          if (flank < 0) continue;
          const facesVictim = 1 << ((dir + 2) % 4);
          const attacker = board[flank];
          if (attacker) {
            if (attacker.owner === side) continue;
            danger = Math.max(danger, shieldMasks[flank] & facesVictim ? 1 : 0.7);
          } else if (reach && reach[1 - side][flank]) {
            danger = Math.max(danger, reach[1 - side][flank] & facesVictim ? 0.45 : 0.3);
          }
        }
        const risk = danger * (pieceValues[board[square].type] + onGoal[square] * weights.objectives * 0.35);
        totalThreat += risk;
        largestThreat = Math.max(largestThreat, risk);
      }
      // The opponent can take one piece per turn. A second weakness matters,
      // but a crowd of attackable pieces does not imply they all disappear.
      const additionalThreat = Math.min(largestThreat, (totalThreat - largestThreat) * 0.2);
      part.safety = -weights.safety * (largestThreat + additionalThreat);
      part.total = part.material + part.objectives + part.proximity + part.mobility + part.safety + part.support;
    }
    const difference = breakdown[0].total - breakdown[1].total;
    const score = Math.abs(difference) < 1e-9 ? 0 : Math.max(-LIMIT, Math.min(LIMIT, difference));
    return {score, terminal: false, breakdown: {black: breakdown[0], white: breakdown[1]}, units: 'heuristic advantage'};
  }

  return {evaluate, terminalWinner, isTerminalDraw, WIN_SCORE, DEFAULT_WEIGHTS, DEFAULT_PIECE_VALUES};
}));
