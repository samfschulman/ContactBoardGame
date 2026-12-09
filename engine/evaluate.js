(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../game'));
  else root.ContactEvaluation = factory(root.ContactGame);
}(typeof globalThis !== 'undefined' ? globalThis : this, function (G) {
  'use strict';
  const WIN_SCORE = 100000;
  const LIMIT = 20000;
  const DEFAULT_WEIGHTS = Object.freeze({objectives:48,proximity:5,mobility:0.065,safety:1.45,support:14,material:1});
  const DEFAULT_PIECE_VALUES = Object.freeze(Object.fromEntries(Object.keys(G.TYPES).map(type=>[
    type,3+1.5*G.TYPES[type].pips+1.25*G.TYPES[type].shields.length
  ])));
  function configured(defaults, overrides) {
    const result=Object.assign({},defaults);
    if(overrides) for(const key of Object.keys(defaults)) if(Number.isFinite(overrides[key])) result[key]=overrides[key];
    return result;
  }
  const ZERO = () => ({ material:0, objectives:0, proximity:0, mobility:0, safety:0, support:0, total:0 });
  const distance = (a,b) => Math.abs(a.r-b[0]) + Math.abs(a.c-b[1]);

  // Authoritative game-over state, including wins awarded by the server clock.
  function terminalWinner(state) {
    return state.over && (state.winner === 0 || state.winner === 1) ? state.winner : null;
  }
  function isTerminalDraw(state) {
    return !!(state.over && state.draw && state.winner == null);
  }

  function assignmentCost(pieces, goals) {
    if (!goals.length) return 0;
    const cost = (piece, goal) => {
      const d = distance(piece, goal), speed = G.TYPES[piece.type].pips;
      return Math.ceil(d/speed) + d*0.06;
    };
    // Default is three objectives. Keep custom setups bounded without assuming
    // that one piece can cover several objectives at the same time.
    if (goals.length <= 6) {
      const size = 1 << goals.length;
      let dp = new Float64Array(size); dp.fill(Infinity); dp[0] = 0;
      for (const piece of pieces) {
        const next = dp.slice();
        for (let mask=0; mask<size; mask++) if (Number.isFinite(dp[mask])) {
          for (let j=0; j<goals.length; j++) if (!(mask & (1<<j))) {
            const target = mask | (1<<j), value = dp[mask] + cost(piece, goals[j]);
            if (value < next[target]) next[target] = value;
          }
        }
        dp = next;
      }
      if (Number.isFinite(dp[size-1])) return dp[size-1];
      // Fewer surviving pieces than objectives: covering all is impossible
      // until the game ends, but retain finite scores below terminal values.
      let best = Infinity;
      for (let mask=0; mask<size; mask++) if (Number.isFinite(dp[mask])) {
        let count=0; for(let x=mask;x;x&=x-1) count++;
        best = Math.min(best, dp[mask] + 24*(goals.length-count));
      }
      return best;
    }
    // Large custom objective lists: deterministic greedy distinct assignment.
    const available = pieces.slice(); let result=0;
    for (const goal of goals) {
      let best=-1, value=Infinity;
      for (let i=0;i<available.length;i++) { const c=cost(available[i],goal); if(c<value){value=c;best=i;} }
      if(best<0) result+=24; else { result+=value; available.splice(best,1); }
    }
    return result;
  }

  function evaluate(state, options) {
    options = options || {};
    const terminal = terminalWinner(state);
    if (terminal !== null) return { score:terminal===0?WIN_SCORE:-WIN_SCORE, terminal:true, winner:terminal };
    if (isTerminalDraw(state)) return { score:0, terminal:true, winner:null, draw:true };
    const weights=configured(DEFAULT_WEIGHTS,options.weights);
    const pieceValues=configured(DEFAULT_PIECE_VALUES,options.pieceValues);
    const pieces = state.pieces.filter(p=>!p.removed);
    const bySide = [pieces.filter(p=>p.owner===0), pieces.filter(p=>p.owner===1)];
    const goals = state.objectives || G.OBJECTIVES;
    const occupied = new Map(pieces.map(p=>[p.r*G.COLS+p.c,p]));
    const shields = new Map(pieces.map(p=>[p.id,G.shieldDirs(p)]));
    const values = new Map(pieces.map(p=>[p.id,pieceValues[p.type]]));
    const breakdown = [ZERO(),ZERO()];
    const moved = new Set(state.moved || []);
    const moveCache = new Map();
    const movesFor = p => {
      if(!moveCache.has(p.id)) moveCache.set(p.id,G.moveOptions(state,p));
      return moveCache.get(p.id);
    };
    const budgetFor = side => side===state.turn ? state.budget : {moves:2,rotate:true,attack:true};
    for(let side=0;side<2;side++) {
      const part=breakdown[side], budget=budgetFor(side);
      for(const p of bySide[side]) {
        part.material += weights.material*values.get(p.id);
        if(!options.fast && budget.moves>0 && !(side===state.turn && moved.has(p.id))) part.mobility+=weights.mobility*movesFor(p).length;
      }
      part.proximity = -weights.proximity*assignmentCost(bySide[side],goals);
      for(const [r,c] of goals) {
        const holder=occupied.get(r*G.COLS+c);
        if(!holder || holder.owner!==side) continue;
        part.objectives+=weights.objectives;
        const dirs=shields.get(holder.id);
        if(dirs.length===3) {
          for(let d=0;d<4;d++) if(!dirs.includes(d)) {
            const rear=occupied.get((r+G.DR[d])*G.COLS+c+G.DC[d]);
            if(G.inB(r+G.DR[d],c+G.DC[d]) && rear && rear.owner===side) part.support+=weights.support;
          }
        }
      }
    }
    // At most one capture can actually be played. These independent exposure
    // penalties are ordering features; complete-turn search resolves tactics.
    for(const victim of pieces) {
      const enemy=1-victim.owner, budget=budgetFor(enemy);
      if(!budget.attack) continue;
      let danger=0;
      for(let d=0;d<4;d++) if(!shields.get(victim.id).includes(d)) {
        const r=victim.r+G.DR[d],c=victim.c+G.DC[d];
        if(!G.inB(r,c)) continue;
        const flank=occupied.get(r*G.COLS+c);
        if(flank && flank.owner===victim.owner) continue;
        for(const attacker of bySide[enemy]) {
          const faces=shields.get(attacker.id).includes((d+2)%4);
          if(!faces && !budget.rotate) continue;
          if(attacker.r===r && attacker.c===c) danger=Math.max(danger,faces?1:0.85);
          else if(!options.fast && !flank && budget.moves>0 && !(enemy===state.turn && moved.has(attacker.id))) {
            if(Math.abs(attacker.r-r)+Math.abs(attacker.c-c)>G.TYPES[attacker.type].pips) continue;
            if(movesFor(attacker).some(q=>q[0]===r&&q[1]===c)) danger=Math.max(danger,faces?0.65:0.55);
          }
        }
      }
      breakdown[victim.owner].safety-=weights.safety*values.get(victim.id)*danger;
    }
    for(const part of breakdown) part.total=part.material+part.objectives+part.proximity+part.mobility+part.safety+part.support;
    const score=Math.max(-LIMIT,Math.min(LIMIT,breakdown[0].total-breakdown[1].total));
    return { score, terminal:false, breakdown:{black:breakdown[0],white:breakdown[1]}, units:'heuristic advantage' };
  }
  return { evaluate, terminalWinner, isTerminalDraw, WIN_SCORE, DEFAULT_WEIGHTS, DEFAULT_PIECE_VALUES };
}));
