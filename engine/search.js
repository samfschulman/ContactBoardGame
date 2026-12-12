(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../game'), require('./rules'), require('./evaluate'));
  else root.ContactEngine = factory(root.ContactGame, root.ContactRules, root.ContactEvaluation);
}(typeof globalThis !== 'undefined' ? globalThis : this, function (G, R, E) {
  'use strict';

  const now = () => typeof performance !== 'undefined' ? performance.now() : Date.now();
  const STOP = {};
  const END_TURN = { t: 'endTurn' };
  const GENERATED = { validate: false };
  const MATE_THRESHOLD = E.WIN_SCORE - 64;
  const CAPTURED_OFFSET = G.ROWS * G.COLS * 4;
  const isMate = score => Math.abs(score) >= MATE_THRESHOLD;
  const signFor = player => player === 0 ? 1 : -1;
  const remember = (cache, key, value, limit) => {
    if (cache.size >= limit && !cache.has(key)) {
      const keep = Math.floor(limit * 0.75);
      for (const oldKey of cache.keys()) {
        cache.delete(oldKey);
        if (cache.size <= keep) break;
      }
    }
    cache.set(key, value);
    return value;
  };

  // Piece identities, types, colors and objectives are fixed within one search.
  // Captured pieces can never return, so their last position is irrelevant.
  function boardKey(state, keepCaptured = false) {
    let key = '';
    for (const p of state.pieces) {
      const squareAndFacing = 1 + (p.r * G.COLS + p.c) * 4 + p.facing;
      key += String.fromCharCode(p.removed ? (keepCaptured ? CAPTURED_OFFSET + squareAndFacing : 0) : squareAndFacing);
    }
    return key;
  }

  function turnKey(state, board) {
    const { turn, firstTurn, budget, moved, over, winner, draw } = state;
    return board + '|' + [turn, +firstTurn[0], +firstTurn[1], budget.moves, +budget.rotate,
      +budget.attack, +over, winner, +draw, ...moved.slice().sort((a, b) => a - b)].join(',');
  }

  function placementKey(board) {
    let key = '';
    for (let i = 0; i < board.length; i++) key += String.fromCharCode((board.charCodeAt(i) + 3) >> 2);
    return key;
  }

  // Keep some room for plans that use different pieces. Otherwise several
  // facings or neighboring destinations for one pair can fill the shortlist.
  function diverseMovePlans(ordered, width, minimumMoves) {
    if (width < 4 || ordered.length <= width) return ordered;
    const ordinarySlots = width - 2;
    const leads = ordered.slice(0, ordinarySlots);
    const alternatives = ordered.slice(ordinarySlots);
    const planKey = turn => {
      const movers = turn.actions.filter(action => action.t === 'move').map(action => action.id);
      return movers.length >= minimumMoves ? movers.sort((a, b) => a - b).join(',') : null;
    };
    const plans = new Set(leads.map(planKey));
    const selected = new Set();
    for (const turn of alternatives) {
      const plan = planKey(turn);
      if (plan === null || plans.has(plan)) continue;
      plans.add(plan);
      leads.push(turn);
      selected.add(turn);
      if (leads.length === width) break;
    }
    return leads.concat(alternatives.filter(turn => !selected.has(turn)));
  }

  function positionCaches(state, settings, profile, cache) {
    const empty = () => ({ turns: new Map(), wins: new Map(), captures: new Map(), claims: new Map(),
      fast: new Map(), quiet: new Map(), bounds: new Map() });
    if (!cache) return empty();
    // The compact node keys assume an unchanged roster and objective layout.
    // A worker may reuse evaluated positions only within the same setup and
    // search and scoring profile. Special root searches use their own table.
    const signature = JSON.stringify([state.pieces.map(p => [p.id, p.owner, p.type]), state.objectives, settings]);
    if (cache.signature !== signature || profile.some((part, i) => part !== cache.profile?.[i])) {
      Object.assign(cache, { signature, profile, positions: empty() });
    }
    return cache.positions;
  }

  function analyze(input, options = {}, onProgress) {
    options = options || {};
    const started = now();
    const timeMs = Math.max(1, Number(options.timeMs) || 500);
    const deadline = started + timeMs;
    const maxDepth = Math.max(1, Math.min(24, options.maxDepth || 24));
    const balancedReplies = options.balancedReplies === true;
    const beamWidth = Math.max(1, Math.min(80, options.beamWidth || 8));
    const rootWidth = Math.max(1, Math.min(80, options.rootWidth || 8));
    const innerWidth = Math.max(1, Math.min(80, options.innerWidth || rootWidth));
    const actionPolicy = typeof options.actionPolicy === 'function' ? options.actionPolicy : null;
    const policyWeight = options.policyWeight ?? 2;
    const policyLimit = options.policyLimit ?? 24;
    const state = R.snapshot(input);
    const customEvaluator = typeof options.evaluator === 'function';
    const leafValue = typeof options.leafValue === 'function' ? options.leafValue : null;
    const evaluator = customEvaluator ? options.evaluator : E.evaluate;
    const boardOf = s => boardKey(s, customEvaluator);
    const quietOptions = { ...options.evaluationOptions, fast: false };
    const fastOptions = { ...quietOptions, fast: true };
    const rootTable = new Map(), rootDefenseCache = new Map();
    const { turns: turnCache, wins: winCache, captures: captureCache, claims: claimCache,
      fast: fastScores, quiet: quietScores, bounds: table } =
      positionCaches(state, [policyLimit, policyWeight, quietOptions, innerWidth, beamWidth],
        [evaluator, leafValue, actionPolicy], options.cache);
    let nodes = 0, work = 0, generated = 0, pruned = 0, cacheHits = 0, resumedDepth = 0, aborted = false;

    function check(force = false) {
      if (force || (++work & 31) === 0) {
        if (now() >= deadline || (options.maxNodes && nodes >= options.maxNodes) ||
          (options.shouldStop && options.shouldStop())) throw STOP;
      }
    }

    function evaluateAt(s, fast) {
      if (s.over) return E.evaluate(s);
      const value = evaluator(s, fast ? fastOptions : quietOptions);
      let score = typeof value === 'number' ? value : value?.score;
      if (!fast && leafValue) score += leafValue(s);
      if (!Number.isFinite(score)) throw new TypeError('Evaluator must return a finite numeric score.');
      return { ...value, score: Math.max(-E.WIN_SCORE / 2, Math.min(E.WIN_SCORE / 2, score)), terminal: false };
    }

    function staticScore(s, fast, board = boardOf(s)) {
      const cache = fast ? fastScores : quietScores;
      const key = customEvaluator || (!fast && leafValue) ? turnKey(s, board) : board;
      if (cache.has(key)) return cache.get(key);
      return remember(cache, key, evaluateAt(s, fast).score, 32000);
    }

    const initial = evaluateAt(state, false);
    const initialWinner = E.terminalWinner(state);
    const fallback = state.over ? [] : [END_TURN];
    let completed = { score: initial.score, depth: 0, completedDepth: 0, bestTurn: fallback,
      pv: state.over ? [] : [{ player: state.turn, actions: fallback }] };

    function result() {
      const mate = !state.over && isMate(completed.score);
      const winningLine = mate ? (completed.score > 0 ? 0 : 1) : null;
      const winIn = mate ? Math.ceil((E.WIN_SCORE - Math.abs(completed.score) + 1) / 2) : null;
      return { ...completed, winningLine, winIn, nodes, generated, pruned, cacheHits, resumedDepth, elapsedMs: now() - started,
        aborted, selective: true, terminal: !!state.over, winner: initialWinner, draw: E.isTerminalDraw(state),
        requestedDepth: maxDepth, beamWidth, rootWidth, breakdown: initial.breakdown || null };
    }
    if (state.over) return result();

    // A completed search has already identified a concrete reply on the
    // principal variation. Keep that reply in contention when a new turn
    // starts. Revalidate the line and search it again against the new horizon.
    const priorTurns = new Map();
    const prior = options.prior;
    if (Array.isArray(prior?.pv) && prior.key === R.stateKey(state)) {
      let position = state;
      for (const turn of prior.pv.slice(0, maxDepth)) {
        if (position.over || turn?.player !== position.turn || !Array.isArray(turn.actions) ||
          turn.actions.length < 1 || turn.actions.length > 5) break;
        try {
          let child = position;
          for (const action of turn.actions) {
            if (child.turn !== position.turn) throw new Error('PV crosses a turn boundary');
            child = R.applyAction(child, action);
          }
          if (!child.over && child.turn === position.turn) break;
          const board = boardOf(child);
          const key = turnKey(position, boardOf(position));
          if (!priorTurns.has(key)) priorTurns.set(key, { state: child, key: turnKey(child, board), actions: turn.actions });
          position = child;
        } catch {
          break;
        }
      }
    }

    function immediateWin(s, key) {
      if (winCache.has(key)) return winCache.get(key);
      check();
      return remember(winCache, key, R.findWinningTurn(s, check), 32000);
    }

    function captureTurns(s, key) {
      if (captureCache.has(key)) return captureCache.get(key);
      const turns = R.captureSequences(s, check).map(actions => {
        check();
        const branch = actions.reduce((position, action) => R.applyAction(position, action, GENERATED), s);
        const board = boardOf(branch);
        const state = R.applyAction(branch, END_TURN, GENERATED);
        return { state, beforeEnd: branch, board, key: turnKey(state, board), actions: [...actions, END_TURN],
          capture: true, preference: 0, score: staticScore(state, true, board) };
      }).sort((a, b) => signFor(s.turn) * (b.score - a.score)).slice(0, 3);
      return remember(captureCache, key, turns, 4500);
    }

    function captureExtensions(s, captures) {
      const sign = signFor(s.turn);
      const byScore = (a, b) => sign * (b.score - a.score) || b.preference - a.preference;
      const preferenceFor = (position, action) => {
        const prior = actionPolicy?.(position, action);
        return Number.isFinite(prior) ? prior : 0;
      };
      const extensions = [];
      for (const capture of captures) {
        const position = capture.beforeEnd;
        if (!position.budget.moves) continue;
        const prefix = capture.actions.slice(0, -1);
        let prefixPreference = 0;
        if (actionPolicy) {
          let partial = s;
          for (const action of prefix) {
            prefixPreference += preferenceFor(partial, action);
            partial = R.applyAction(partial, action, GENERATED);
          }
        }
        let moves = R.actions(position).filter(action => action.t === 'move')
          .map(action => ({ action, prior: preferenceFor(position, action) }));
        if (actionPolicy && moves.length > policyLimit) {
          moves = moves.sort((a, b) => b.prior - a.prior).slice(0, policyLimit);
        }
        const continuations = moves.map(({ action, prior }) => {
          check();
          generated++;
          const state = R.applyAction(position, action, GENERATED);
          const board = boardOf(state);
          return { state, board, actions: [...prefix, action], capture,
            score: staticScore(state, true, board), preference: (prefixPreference + prior) / (prefix.length + 1) };
        });
        extensions.push(...continuations.sort(byScore).slice(0, 2));
      }
      return extensions.sort(byScore);
    }

    function claimTurns(s, key, captures) {
      const cacheKey = key + ':' + Boolean(captures.length);
      if (claimCache.has(cacheKey)) return claimCache.get(cacheKey);
      const byScore = (a, b) => signFor(s.turn) * (b.score - a.score);
      const claims = (position, prefix, capture = false) => R.objectiveClaims(position).map(action => {
        check();
        const state = R.applyAction(position, action, GENERATED);
        const board = boardOf(state);
        return { state, board, actions: [...prefix, action], capture, score: staticScore(state, true, board) };
      });
      const singles = claims(s, []).sort(byScore).slice(0, 3);
      const doubles = [];
      for (const turn of singles) {
        doubles.push(...claims(turn.state, turn.actions));
      }
      const combined = captures.flatMap(capture => claims(capture.beforeEnd, capture.actions.slice(0, -1), true));
      // Retain single claims alongside the best double claim. A second
      // occupation can expose a piece that was safe after the first move.
      const turns = [...singles, ...doubles.sort(byScore).slice(0, 1), ...combined.sort(byScore).slice(0, 1)].map(turn => {
        const state = R.applyAction(turn.state, END_TURN, GENERATED);
        return { ...turn, state, claim: true, key: turnKey(state, turn.board), actions: [...turn.actions, END_TURN] };
      });
      return remember(claimCache, cacheKey, turns, 4500);
    }

    function generateTurns(s, key, width, layerWidth, atRoot = false) {
      const initialBoard = boardOf(s);
      const passed = R.applyAction(s, END_TURN, GENERATED);
      const underThreat = !!immediateWin(passed, turnKey(passed, initialBoard));
      const cache = atRoot && underThreat ? rootDefenseCache : turnCache;
      const cacheKey = key + ':' + width + ':' + layerWidth;
      if (cache.has(cacheKey)) {
        cacheHits++;
        return cache.get(cacheKey);
      }
      const sign = signFor(s.turn);
      const actionCount = s.budget.moves + +s.budget.rotate + +s.budget.attack;
      const candidates = new Map();
      const develop = s.budget.moves === 2 && !underThreat && !s.pieces.some(piece => !piece.removed &&
        s.objectives.some(([r, c]) => r === piece.r && c === piece.c));

      function finish(node) {
        const prior = candidates.get(node.board);
        const length = node.actions.length + 1;
        if (prior && (prior.actions.length < length ||
          (prior.actions.length === length && prior.preference >= node.preference))) return prior;
        const state = R.applyAction(node.state, END_TURN, GENERATED);
        const candidate = { state, board: node.board, key: turnKey(state, node.board), actions: [...node.actions, END_TURN],
          preference: node.preference,
          score: customEvaluator ? staticScore(state, true, node.board) : node.score };
        candidates.set(node.board, candidate);
        return candidate;
      }

      function loses(candidate) {
        if (candidate.loses === undefined) candidate.loses = !!immediateWin(candidate.state, candidate.key);
        return candidate.loses;
      }

      let beam = [{ state: s, board: initialBoard, actions: [], preference: 0, score: staticScore(s, true, initialBoard) }];
      finish(beam[0]).loses = underThreat;
      let needFallback = atRoot && underThreat && !completed.depth;
      const byScore = (a, b) => sign * (b.score - a.score) +
        policyWeight * (b.preference - a.preference) || a.actions.length - b.actions.length;

      function actionChoices(position) {
        const actions = R.actions(position);
        if (!actionPolicy) return actions;
        const ranked = actions.map(action => {
          const logit = actionPolicy(position, action);
          return { action, preference: Number.isFinite(logit) ? logit : 0 };
        });
        const mean = ranked.reduce((sum, choice) => sum + choice.preference, 0) / ranked.length;
        let selected = ranked;
        if (!underThreat && ranked.length > policyLimit) {
          // Use the model's actual order for the cutoff. Clipping first can
          // turn different high scores into ties and lose its best actions.
          ranked.sort((a, b) => b.preference - a.preference);
          const movers = new Set();
          selected = ranked.filter(({ action }, index) => {
            const move = action.t === 'move';
            const keep = index < policyLimit || action.t === 'attack' || (move &&
              (position.objectives.some(([r, c]) => r === action.r && c === action.c) ||
              (develop && movers.size < 3 && !movers.has(action.id))));
            if (keep && move) movers.add(action.id);
            return keep;
          });
        }
        for (const choice of selected) choice.preference = Math.max(-4, Math.min(4, choice.preference - mean));
        return selected;
      }

      for (let layer = 0; layer < actionCount && beam.length; layer++) {
        check(true);
        const next = new Map();
        for (const node of beam) {
          for (const choice of actionChoices(node.state)) {
            const action = actionPolicy ? choice.action : choice;
            if (action.t === 'endTurn') continue;
            check();
            generated++;
            const child = R.applyAction(node.state, action, GENERATED);
            const board = boardOf(child);
            const childKey = turnKey(child, board);
            const average = actionPolicy ?
              (node.preference * node.actions.length + choice.preference) / (node.actions.length + 1) : 0;
            const previous = next.get(childKey);
            if (previous && previous.preference >= average) continue;
            const branch = { state: child, board, actions: [...node.actions, action], preference: average,
              score: staticScore(child, true, board) };
            // When passing loses, give partial turns that already parry the threat
            // room in the beam even if their positional score is worse.
            const candidate = finish(branch);
            branch.loses = atRoot && underThreat && loses(candidate);
            if (needFallback && !branch.loses) {
              completed = { ...completed, bestTurn: candidate.actions, pv: [{ player: s.turn, actions: candidate.actions }] };
              needFallback = false;
            }
            next.set(childKey, branch);
          }
        }
        const ordered = [...next.values()].sort(byScore);
        pruned += Math.max(0, ordered.length - layerWidth);
        if (underThreat && !atRoot) {
          // The final shortlist checks every contender before excluding all
          // defenses. Within the action beam, probe the leading prefixes first.
          const prefixes = ordered.slice(0, layerWidth * 2);
          for (const prefix of prefixes) prefix.loses = loses(candidates.get(prefix.board));
          beam = prefixes.sort((a, b) => a.loses - b.loses).slice(0, layerWidth);
        } else {
          if (underThreat) ordered.sort((a, b) => a.loses - b.loses);
          beam = (develop ? diverseMovePlans(ordered, layerWidth, 1) : ordered).slice(0, layerWidth);
        }
      }

      const ranked = [...candidates.values()].sort(byScore);
      const ordered = develop ? diverseMovePlans(ranked, width, 2) : ranked;
      const safe = [];
      const placements = new Set();
      const rotations = [];
      for (const candidate of ordered) {
        check();
        const placement = placementKey(candidate.board);
        if (placements.has(placement)) {
          rotations.push(candidate);
        } else if (!loses(candidate)) {
          safe.push(candidate);
          placements.add(placement);
        }
        if (safe.length === width) break;
      }
      // Keep different movement plans ahead of extra facings for the same plan.
      for (const candidate of rotations) {
        if (safe.length === width) break;
        check();
        if (!loses(candidate)) safe.push(candidate);
      }
      // A quiet step or rotation can enable a capture even when its prefix
      // scored too low to survive the action beam. Search one such complete
      // turn alongside the normal shortlist.
      if (width > 1 && s.budget.attack) {
        const captures = captureTurns(s, key);
        for (const capture of captures) {
          const candidate = candidates.get(capture.board) || capture;
          if (safe.includes(candidate)) break;
          if (loses(candidate)) continue;
          candidates.set(capture.board, candidate);
          safe.push(candidate);
          safe.sort(byScore);
          break;
        }

        // A capture can leave another piece free to move. Extend more than
        // one capture route: facing affects the reply, and an extra move can
        // prepare a recapture or develop a different part of the board.
        const attackKey = action => action.id + ':' + action.r + ':' + action.c;
        const fullCaptures = new Set();
        for (const candidate of safe) {
          const attack = candidate.actions.find(action => action.t === 'attack');
          if (attack && candidate.actions.filter(action => action.t === 'move').length === s.budget.moves) {
            fullCaptures.add(attackKey(attack));
          }
        }
        const extendable = captures.filter(capture =>
          !fullCaptures.has(attackKey(capture.actions.at(-2))));
        const extended = new Set();
        const searched = new Set(safe.map(candidate => candidate.key));
        for (const extension of captureExtensions(s, extendable)) {
          if (extended.size >= 2) break;
          if (extended.has(extension.capture)) continue;
          check();
          const candidate = finish(extension);
          if (searched.has(candidate.key)) {
            extended.add(extension.capture);
            continue;
          }
          if (loses(candidate)) continue;
          safe.push(candidate);
          searched.add(candidate.key);
          extended.add(extension.capture);
        }
        if (extended.size) safe.sort(byScore);
      }
      // An immediately losing turn cannot improve any safe line. Retain a
      // legal losing line when every generated option allows the reply.
      if (!safe.length && atRoot && typeof options.findDefense === 'function') {
        const rescue = options.findDefense(s, ordered[0].actions);
        if (rescue?.status === 'safe') {
          const actions = rescue.pv[0].actions;
          const defender = actions.reduce((position, action) => R.applyAction(position, action), s);
          const board = boardOf(defender);
          safe.push({ state: defender, board, key: turnKey(defender, board), actions,
            preference: 0, score: staticScore(defender, true, board) });
        }
      }
      const selected = safe.length ? safe : [ordered[0]];
      pruned += candidates.size - selected.length;
      return remember(cache, cacheKey, selected, 4500);
    }

    function winLine(s, actions, ply) {
      return { score: signFor(s.turn) * (E.WIN_SCORE - ply), pv: [{ player: s.turn, actions }] };
    }

    function quietSearch(s, key, alpha, beta, ply, capturesLeft, claimsLeft) {
      const win = immediateWin(s, key);
      if (win) return winLine(s, win, ply);

      const board = boardOf(s);
      if (!capturesLeft && !claimsLeft) return { score: staticScore(s, false, board), pv: [] };
      const pass = R.applyAction(s, END_TURN, GENERATED);
      const underThreat = immediateWin(pass, turnKey(pass, board));
      const sign = signFor(s.turn);
      let best = { score: underThreat ? -sign * Infinity : staticScore(s, false, board), pv: [] };
      const updateBounds = () => {
        if (sign > 0) alpha = Math.max(alpha, best.score);
        else beta = Math.min(beta, best.score);
        return alpha >= beta;
      };

      let candidates;
      if (underThreat) {
        // Passing loses. Search actual parries before evaluating the position.
        candidates = generateTurns(s, key, innerWidth, beamWidth);
      } else {
        if (updateBounds()) return best;
        // An unopposed objective claim can make a leaf evaluation jump as
        // much as a capture. Let either side contest the score before stopping.
        const captures = capturesLeft && s.budget.attack ? captureTurns(s, key) : [];
        candidates = [...captures, ...(claimsLeft && s.budget.moves ? claimTurns(s, key, captures) : [])]
          .sort((a, b) => sign * (b.score - a.score));
      }

      for (const candidate of candidates) {
        check(true);
        nodes++;
        const reply = quietSearch(candidate.state, candidate.key, alpha, beta, ply + 1,
          underThreat ? 0 : capturesLeft - (candidate.capture ? 1 : 0),
          underThreat ? 0 : claimsLeft - (candidate.claim ? 1 : 0));
        if (sign * (reply.score - best.score) > 0) {
          best = { score: reply.score, pv: [{ player: s.turn, actions: candidate.actions }, ...reply.pv] };
        }
        if (updateBounds()) break;
      }
      return best;
    }

    const rootBoard = boardOf(state);
    const rootKey = turnKey(state, rootBoard);
    const boundKey = (key, width, layerWidth) => key + ':' + width + ':' + layerWidth;
    let rootBeam = beamWidth;
    let rootBounds = rootTable;

    function chooseRootTable() {
      // Root defense can consider more alternatives than the same position
      // as a reply. Its bounds are only valid for this search.
      const passed = R.applyAction(state, END_TURN, GENERATED);
      if (immediateWin(passed, turnKey(passed, rootBoard))) return rootTable;
      const previous = priorTurns.get(rootKey);
      if (previous && !generateTurns(state, rootKey, rootWidth, rootBeam, true)
        .some(candidate => candidate.key === previous.key)) return rootTable;
      return table;
    }

    function search(s, key, depth, alpha, beta, ply) {
      check(true);
      nodes++;
      if (s.over) {
        const winner = E.terminalWinner(s);
        return { score: winner === null ? 0 : signFor(winner) * (E.WIN_SCORE - Math.max(0, ply - 1)), pv: [] };
      }
      if (depth === 0) return quietSearch(s, key, alpha, beta, ply, 2, 2);
      const win = immediateWin(s, key);
      if (win) return winLine(s, win, ply);

      const width = ply === 0 ? rootWidth : innerWidth;
      const layerWidth = ply === 0 ? rootBeam : beamWidth;
      const atRoot = ply === 0;
      const tableKey = boundKey(key, width, layerWidth);
      const bounds = atRoot ? rootBounds : table;
      const record = bounds.get(tableKey);
      const entry = record?.exact?.depth === depth ? record.exact : record?.deepest;
      // Reuse a bound at the same leaf horizon. A deeper entry can guide
      // ordering, but its score answers a different depth-limited question.
      if (entry && entry.depth === depth) {
        const score = isMate(entry.score) ? entry.score - Math.sign(entry.score) * ply : entry.score;
        if (entry.flag === 'exact' || (entry.flag === 'lower' && score >= beta) ||
          (entry.flag === 'upper' && score <= alpha)) {
          cacheHits++;
          return { score, pv: entry.pv };
        }
      }

      let candidates = generateTurns(s, key, width, layerWidth, atRoot);
      if (atRoot && !completed.depth) {
        const first = candidates[0];
        completed = { ...completed, bestTurn: first.actions, pv: [{ player: s.turn, actions: first.actions }] };
      }
      const previous = priorTurns.get(key);
      // An external continuation can extend the root shortlist. Interior
      // hints are for ordering, so they cannot change the bounds in the
      // reusable table for positions underneath the root.
      if (atRoot && previous && !candidates.some(candidate => candidate.key === previous.key) &&
        !immediateWin(previous.state, previous.key)) {
        candidates = [...candidates, previous];
      }
      const preferred = candidates.find(c => c.key === (record?.deepest.firstKey ?? previous?.key));
      if (preferred && preferred !== candidates[0]) {
        candidates = [preferred, ...candidates.filter(c => c !== preferred)];
      }

      const alphaOriginal = alpha, betaOriginal = beta, sign = signFor(s.turn);
      let best = -sign * Infinity, pv = [], firstKey;
      for (const candidate of candidates) {
        let next;
        if (firstKey && depth > 1 && Number.isFinite(best) && beta - alpha > 0.000001) {
          // The previous iteration's best turn gets the full window. A later
          // turn only needs a full search if it improves on that turn's bound.
          const scoutAlpha = sign > 0 ? alpha : beta - 0.000001;
          const scoutBeta = sign > 0 ? alpha + 0.000001 : beta;
          next = search(candidate.state, candidate.key, depth - 1, scoutAlpha, scoutBeta, ply + 1);
        }
        if (!next || (next.score > alpha && next.score < beta)) {
          next = search(candidate.state, candidate.key, depth - 1, alpha, beta, ply + 1);
        }
        if (sign * (next.score - best) > 0) {
          best = next.score;
          firstKey = candidate.key;
          pv = [{ player: s.turn, actions: candidate.actions }, ...next.pv];
        }
        if (sign > 0) alpha = Math.max(alpha, best);
        else beta = Math.min(beta, best);
        if (alpha >= beta) break;
      }
      const flag = best <= alphaOriginal ? 'upper' : best >= betaOriginal ? 'lower' : 'exact';
      const keepExact = flag === 'exact' && (!record?.exact || depth >= record.exact.depth);
      const keepDeepest = !record || depth >= record.deepest.depth;
      if (keepExact || keepDeepest) {
        const score = isMate(best) ? best + Math.sign(best) * ply : best;
        const updated = { depth, score, flag, pv, firstKey };
        // A speculative deeper search can leave only a bound. Keep the
        // last exact result as a starting point when play reaches this node.
        remember(bounds, tableKey, {
          deepest: keepDeepest ? updated : record.deepest,
          exact: keepExact ? updated : record?.exact,
        }, 24000);
      }
      return { score: best, pv };
    }

    try {
      check(true);
      if (!immediateWin(state, rootKey)) rootBounds = chooseRootTable();
      const retained = rootBounds === table && priorTurns.has(rootKey) ?
        table.get(boundKey(rootKey, rootWidth, rootBeam))?.exact : null;
      // A validated prior line only locates the position. The engine's own
      // completed bound supplies the score and the depth to resume from.
      if (retained && retained.depth <= maxDepth && (!balancedReplies || retained.depth % 2 === 0)) {
        resumedDepth = retained.depth;
      }
      // Playing during an active search cancels that worker. A new worker
      // can still start at the continuation's horizon and verify its score.
      const hintedDepth = !balancedReplies && priorTurns.has(rootKey) &&
        Number.isInteger(prior.depth) && prior.depth >= 2 && prior.depth <= maxDepth ? prior.depth : 1;
      for (let depth = resumedDepth || hintedDepth; depth <= maxDepth; depth++) {
        const found = search(state, rootKey, depth, -Infinity, Infinity, 0);
        const immediate = Math.abs(found.score) === E.WIN_SCORE;
        // The odd iteration improves move ordering. Its last ordinary turn
        // has no full-width reply, so keep the previous round's score and PV.
        if (!balancedReplies || depth % 2 === 0 || immediate) {
          completed = { score: found.score, depth, completedDepth: depth, pv: found.pv,
            bestTurn: found.pv[0]?.actions || fallback };
          if (onProgress) onProgress(result());
        }
        // No search can find a faster win than a legal win on this turn.
        if (immediate) break;
        // A losing line in a selective search merits a wider look at defenses.
        if (depth < maxDepth && isMate(found.score) && signFor(state.turn) * found.score < 0 && rootBeam < 80) {
          rootBeam = Math.min(80, rootBeam * 2);
          rootBounds = chooseRootTable();
        }
      }
    } catch (error) {
      if (error !== STOP) throw error;
      aborted = true;
    }

    return result();
  }

  return { analyze };
}));
