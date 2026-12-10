(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./rules'));
  else root.ContactTactics = factory(root.ContactRules);
}(typeof globalThis !== 'undefined' ? globalThis : this, function (Rules) {
  'use strict';

  const STOP = Symbol('tactical work limit');
  const END_TURN = {t: 'endTurn'};
  const GENERATED = {validate: false};

  function withBudget(options, run, fallback) {
    const maxNodes = Number.isFinite(options.maxNodes) ? Math.max(0, options.maxNodes) : 3000;
    let nodes = 0;
    function tick() {
      if (nodes >= maxNodes || options.shouldStop?.()) throw STOP;
      nodes++;
    }
    try {
      return run(tick);
    } catch (error) {
      if (error !== STOP) throw error;
      return fallback;
    }
  }

  // Exhaustive ordering only. Moves onto objectives and tactical relocations
  // are often the fastest way to find a proof witness or a parry.
  function orderedActions(state) {
    const pieces = new Map(state.pieces.filter(p => !p.removed).map(p => [p.id, p]));
    const onGoal = (r, c) => state.objectives.some(([row, col]) => row === r && col === c);
    function goalDistance(r, c) {
      let best = Infinity;
      for (const [row, col] of state.objectives) {
        best = Math.min(best, Math.abs(r - row) + Math.abs(c - col));
      }
      return best;
    }
    return Rules.actions(state).filter(action => action.t !== 'endTurn').map(action => {
      const piece = pieces.get(action.id);
      const holds = onGoal(piece.r, piece.c);
      if (action.t === 'rotate') return {action, order: holds ? 7 : -4};
      const takes = onGoal(action.r, action.c);
      const progress = goalDistance(piece.r, piece.c) - goalDistance(action.r, action.c);
      const order = (action.t === 'attack' ? 8 : 0) + (takes ? 12 : 0) - (holds ? 10 : 0) + progress;
      return {action, order};
    }).sort((left, right) => right.order - left.order).map(entry => entry.action);
  }

  function applyHint(state, actions) {
    if (!Array.isArray(actions) || !actions.length || actions.length > 5) return null;
    let next = state;
    try {
      for (const action of actions) {
        if (next.over || next.turn !== state.turn) return null;
        next = Rules.applyAction(next, action);
      }
    } catch {
      return null;
    }
    return next.over || next.turn !== state.turn ? next : null;
  }

  function* turns(state, tick, preferredTurn) {
    const prefixes = new Set();
    const endings = new Set();

    function* endpoint(next, actions) {
      const key = Rules.stateKey(next);
      if (!endings.has(key)) {
        endings.add(key);
        yield {state: next, turn: {player: state.turn, actions}};
      }
    }

    function* visit(position, actions) {
      tick();
      const key = Rules.stateKey(position);
      if (prefixes.has(key)) return;
      prefixes.add(key);
      if (position.over) {
        yield* endpoint(position, actions);
        return;
      }
      yield* endpoint(Rules.applyAction(position, END_TURN, GENERATED), [...actions, END_TURN]);
      for (const action of orderedActions(position)) {
        yield* visit(Rules.applyAction(position, action, GENERATED), [...actions, action]);
      }
    }

    tick();
    const hinted = applyHint(state, preferredTurn);
    if (hinted) yield* endpoint(hinted, preferredTurn);
    yield* visit(state, []);
  }

  // The opponent's turn has universal quantification. Only return a winning
  // witness after every distinct legal continuation has been accounted for.
  function proveWin(input, options = {}) {
    if (input.over) return null;
    const state = Rules.snapshot(input);
    const winner = state.turn;
    const maxTurns = Number.isFinite(options.maxTurns) ? Math.min(7, Math.floor(options.maxTurns)) : 3;
    if (maxTurns < 1) return null;
    return withBudget(options, tick => {
      const memo = new Map();

      function solve(position, remaining, isRoot = false) {
        tick();
        if (position.over) return position.winner === winner ? [] : null;
        if (remaining < 1) return null;
        const key = remaining + ':' + Rules.stateKey(position);
        if (memo.has(key)) return memo.get(key);
        const immediate = Rules.findWinningTurn(position, tick);
        let proof = null;
        if (immediate?.length) {
          if (position.turn === winner) proof = [{player: winner, actions: immediate}];
        } else if (position.turn === winner) {
          if (remaining >= 3) {
            for (const child of turns(position, tick, isRoot ? options.preferredTurn : null)) {
              const line = solve(child.state, remaining - 1);
              if (line) {
                proof = [child.turn, ...line];
                break;
              }
            }
          }
        } else if (remaining >= 2) {
          for (const child of turns(position, tick)) {
            const line = solve(child.state, remaining - 1);
            if (!line) {
              proof = null;
              break;
            }
            if (!proof || line.length + 1 > proof.length) proof = [child.turn, ...line];
          }
        }
        memo.set(key, proof);
        return proof;
      }

      const pv = solve(state, maxTurns, true);
      return pv ? {winner, turns: pv.length, pv} : null;
    }, null);
  }

  // One safe legal turn suffices. A loss verdict requires exhausting every
  // legal turn and verifying the immediate objective reply to each.
  function findDefense(input, options = {}) {
    const unknown = {status: 'unknown', pv: []};
    if (input.over) return unknown;
    const state = Rules.snapshot(input);
    return withBudget(options, tick => {
      const win = Rules.findWinningTurn(state, tick);
      if (win?.length) return {status: 'safe', pv: [{player: state.turn, actions: win}]};

      let exampleLoss;
      for (const child of turns(state, tick, options.preferredTurn)) {
        if (child.state.over) {
          if (child.state.winner !== 1 - state.turn) return {status: 'safe', pv: [child.turn]};
          exampleLoss ||= [child.turn];
          continue;
        }
        const reply = Rules.findWinningTurn(child.state, tick);
        if (!reply?.length) return {status: 'safe', pv: [child.turn]};
        exampleLoss ||= [child.turn, {player: child.state.turn, actions: reply}];
      }
      return exampleLoss ? {status: 'lost', pv: exampleLoss} : unknown;
    }, unknown);
  }

  return {proveWin, findDefense};
}));
