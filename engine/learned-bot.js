(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./search'), require('./evaluate'), require('./tactics'), require('./neural'));
  } else {
    root.ContactLearnedBot = factory(root.ContactEngine, root.ContactEvaluation, root.ContactTactics, root.ContactNeural);
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function (Search, Evaluation, Tactics, Neural) {
  'use strict';

  const now = () => performance.now();

  function create(model, config = {}) {
    const policy = model && Neural.createPolicy(model);
    const valueWeight = config.valueWeight ?? 3;
    const value = model && valueWeight && Neural.createValue(model);
    const leafValue = value ? position => valueWeight * value(position) : null;

    function analyze(state, options = {}, onProgress) {
      options = options || {};
      if (state.over) return Search.analyze(state, options, onProgress);
      const started = now();
      const timeMs = Math.max(1, Number(options.timeMs) || 500);
      const deadline = started + timeMs;
      const shouldStop = () => now() >= deadline || options.shouldStop?.();
      const pieces = state.pieces.filter(piece => !piece.removed);
      const objectives = state.objectives || [];
      const held = objectives.filter(([r, c]) => pieces.some(piece =>
        piece.owner === state.turn && piece.r === r && piece.c === c)).length;
      const nearWin = objectives.length > 0 && held >= objectives.length - 1;

      function provenResult(proof, winner) {
        const turns = proof.pv.length;
        const score = (winner === 0 ? 1 : -1) * (Evaluation.WIN_SCORE - turns + 1);
        return {
          score, depth: turns, completedDepth: turns, winningLine: winner, winIn: Math.ceil(turns / 2),
          pv: proof.pv, bestTurn: proof.pv[0].actions, forced: true, selective: false,
          terminal: false, winner: null, draw: false, elapsedMs: now() - started, aborted: false,
        };
      }

      // Reserve a small part of the clock for full legal replies in promising tactical positions.
      if (config.proofs !== false && timeMs >= 25 && (pieces.length <= 8 || nearWin)) {
        const proofDeadline = Math.min(deadline, started + Math.min(80, timeMs / 8));
        const proof = Tactics.proveWin(state, {
          maxTurns: 3, maxNodes: 2800, shouldStop: () => now() >= proofDeadline || shouldStop(),
        });
        if (proof) {
          const result = provenResult(proof, state.turn);
          onProgress?.(result);
          return result;
        }
      }

      const markImmediate = result => result.winningLine !== null && Math.abs(result.score) === Evaluation.WIN_SCORE ?
        { ...result, forced: true, selective: false } : result;
      let provedLoss;
      const result = Search.analyze(state, {
        ...options,
        timeMs: Math.max(1, deadline - now()),
        shouldStop,
        ...(policy ? { actionPolicy: policy, policyWeight: config.policyWeight ?? 1, policyLimit: config.policyLimit ?? 13 } : {}),
        ...(leafValue && !options.evaluator ? { leafValue } : {}),
        ...(config.proofs === false ? {} : {
          findDefense(position, preferredTurn) {
            const defenseDeadline = Math.min(deadline, now() + Math.min(120, timeMs / 3));
            const found = Tactics.findDefense(position, {
              preferredTurn, maxNodes: 4500, shouldStop: () => now() >= defenseDeadline || shouldStop(),
            });
            if (found.status === 'lost') provedLoss = found;
            return found;
          },
        }),
      }, onProgress && (update => onProgress(markImmediate(update))));
      if (provedLoss) return provenResult(provedLoss, 1 - state.turn);
      return markImmediate({ ...result, elapsedMs: now() - started });
    }

    return { analyze };
  }

  return { create };
}));
