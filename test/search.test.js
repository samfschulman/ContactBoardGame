const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../game');
const R = require('../engine/rules');
const E = require('../engine/evaluate');
const S = require('../engine/search');

function position(pieces, objectives, extra) {
  return Object.assign(G.freshState({pieces,objectives}),{
    turn:0,firstTurn:[false,false],budget:{moves:2,rotate:true,attack:true},moved:[]
  },extra||{});
}
function playLine(state,line) {
  let next=R.snapshot(state);
  for(const turn of line) {
    assert.equal(turn.player,next.turn);
    for(const action of turn.actions) next=R.applyAction(next,action);
  }
  return next;
}
const p=(owner,type,r,c,facing=0)=>({owner,type,r,c,facing});

test('terminal scores preserve Black zero and White signs',()=>{
  const state=G.freshState();
  for(const winner of [0,1]) {
    const over=Object.assign({},state,{over:true,winner});
    assert.equal(E.evaluate(over).score,winner===0?E.WIN_SCORE:-E.WIN_SCORE);
    const result=S.analyze(over,{timeMs:100});
    assert.equal(result.winner,winner);assert.equal(result.terminal,true);
    assert.deepEqual(result.bestTurn,[]);assert.deepEqual(result.pv,[]);
  }
});

test('an agreed draw bypasses search, progress, and a custom evaluator',()=>{
  const state={...G.freshState(),over:true,draw:true,winner:null};
  const before=JSON.stringify(state);
  const result=S.analyze(state,{
    timeMs:100,maxDepth:8,evaluator(){throw new Error('terminal draw must bypass custom evaluation');}
  },()=>{throw new Error('terminal draw must not search');});
  assert.equal(result.score,0);assert.equal(result.terminal,true);
  assert.equal(result.draw,true);assert.equal(result.winner,null);
  assert.equal(result.nodes,0);assert.equal(result.generated,0);assert.equal(result.completedDepth,0);
  assert.deepEqual(result.bestTurn,[]);assert.deepEqual(result.pv,[]);
  assert.equal(JSON.stringify(state),before);
});

test('custom objectives are searched and a winning move ends the turn immediately',()=>{
  const state=position([p(0,'kicker',4,3),p(1,'kicker',9,8)],[[4,4]],{
    budget:{moves:1,rotate:false,attack:false}
  });
  const before=JSON.stringify(state);
  const result=S.analyze(state,{timeMs:3000,maxDepth:2,beamWidth:6,rootWidth:6,balancedReplies:true});
  assert.equal(result.score,E.WIN_SCORE);
  assert.equal(result.completedDepth,1);
  assert.deepEqual(result.bestTurn,[{t:'move',id:0,r:4,c:4}]);
  assert.equal(playLine(state,result.pv).winner,0);
  assert.equal(JSON.stringify(state),before);
});

test('partial turn search retains spent movement and remaining action budgets',()=>{
  const state=position([p(0,'kicker',3,4),p(0,'kicker',6,4),p(1,'kicker',9,8)],[[4,4]],{
    moved:[0],budget:{moves:1,rotate:false,attack:false}
  });
  const result=S.analyze(state,{timeMs:3000,maxDepth:2,beamWidth:8,rootWidth:8});
  assert.deepEqual(result.bestTurn,[{t:'move',id:1,r:4,c:4}]);
  assert.equal(playLine(state,result.pv).winner,0);
  assert.deepEqual(state.moved,[0]);
});

test('a two-piece objective win survives a one-candidate beam', () => {
  const goals = [[5, 1], [5, 4], [5, 7]];
  const state = position([
    p(0, 'crusher', 5, 1), p(0, 'kicker', 4, 4), p(0, 'kicker', 4, 7),
    p(1, 'kicker', 10, 8)
  ], goals);
  const settings = {
    timeMs: 3000, maxDepth: 1, beamWidth: 1, rootWidth: 1,
    evaluator(board) {
      // Prefer turns that leave the objectives empty for this ordering test.
      const occupied = goals.filter(([r, c]) => board.pieces.some(piece =>
        !piece.removed && piece.owner === 0 && piece.r === r && piece.c === c));
      return { score: -occupied.length };
    }
  };
  const result = S.analyze(state, settings);
  assert.equal(result.winningLine, 0);
  assert.equal(result.winIn, 1);
  assert.ok(result.score > 0);
  assert.deepEqual(result.bestTurn.map(action => action.t), ['move', 'move']);
  assert.deepEqual(result.bestTurn.map(action => action.id).sort(), [1, 2]);
  assert.equal(playLine(state, result.pv).winner, 0);

  const opening = { ...state, firstTurn: [true, false], budget: G.budgetFor(true) };
  assert.equal(S.analyze(opening, settings).winningLine, null);
});

test('an objective win can require a move, a rotation and a capture on the same turn', () => {
  const state = position([
    p(0, 'crusher', 5, 1), p(0, 'crusher', 5, 4), p(0, 'kicker', 3, 6),
    p(1, 'kicker', 5, 7, 2)
  ], [[5, 1], [5, 4], [5, 7]], { budget: { moves: 1, rotate: true, attack: true } });
  const settings = {
    timeMs: 3000, maxDepth: 1, beamWidth: 1, rootWidth: 1,
    evaluator(board) {
      const attacker = board.pieces[2];
      return { score: Math.abs(attacker.r - 5) + Math.abs(attacker.c - 7) };
    }
  };
  const result = S.analyze(state, settings);
  assert.equal(result.winningLine, 0);
  assert.equal(result.winIn, 1);
  assert.deepEqual(result.bestTurn.map(action => action.t).sort(), ['attack', 'move', 'rotate']);
  assert.deepEqual(result.bestTurn.at(-1), { t: 'attack', id: 2, r: 5, c: 7 });
  assert.equal(playLine(state, result.pv).winner, 0);

  assert.equal(S.analyze({ ...state, moved: [2] }, settings).winningLine, null);
  const rotationSpent = { ...state, budget: { ...state.budget, rotate: false } };
  assert.equal(S.analyze(rotationSpent, settings).winningLine, null);
});

test('a winning reply just past the nominal horizon is scored and included in the PV', () => {
  const state = position([
    p(0, 'crusher', 0, 0), p(1, 'kicker', 5, 1, 2),
    p(1, 'kicker', 5, 4, 2), p(1, 'kicker', 4, 7, 2)
  ], [[5, 1], [5, 4], [5, 7]], { budget: { moves: 0, rotate: false, attack: false } });
  const settings = { timeMs: 3000, beamWidth: 4, rootWidth: 4, innerWidth: 4 };
  const shallow = S.analyze(state, { ...settings, maxDepth: 1 });
  const deeper = S.analyze(state, { ...settings, maxDepth: 2 });
  assert.equal(shallow.winningLine, 1);
  assert.equal(shallow.winIn, 1);
  assert.ok(shallow.score < 0);
  assert.equal(shallow.score, deeper.score);
  assert.deepEqual(shallow.bestTurn, [{ t: 'endTurn' }]);
  assert.equal(shallow.pv.length, 2);
  assert.equal(playLine(state, shallow.pv).winner, 1);
});

test('a winning race keeps its distance across odd and even depths and scores faster wins higher', () => {
  const pieces = [p(0, 'kicker', 5, 0), p(1, 'blocker', 10, 8)];
  const shorter = position(pieces, [[5, 4]]);
  const longer = position(pieces, [[5, 6]]);
  const settings = { timeMs: 3000, beamWidth: 8, rootWidth: 6, innerWidth: 4 };
  const odd = S.analyze(shorter, { ...settings, maxDepth: 1 });
  const even = S.analyze(shorter, { ...settings, maxDepth: 2 });
  const slower = S.analyze(longer, { ...settings, maxDepth: 3 });

  assert.equal(odd.completedDepth, 1);
  assert.equal(even.completedDepth, 2);
  assert.equal(odd.winIn, 2);
  assert.equal(even.winIn, 2);
  assert.equal(odd.score, even.score);
  assert.equal(slower.winIn, 3);
  assert.ok(odd.score > slower.score);
  assert.equal(playLine(shorter, odd.pv).winner, 0);
  assert.equal(playLine(longer, slower.pv).winner, 0);
});

test('root width one keeps a safe defense over higher-scoring losing turns', () => {
  const state = position([
    p(0, 'crusher', 6, 7), p(1, 'kicker', 5, 1, 2),
    p(1, 'kicker', 5, 4, 2), p(1, 'kicker', 4, 7, 2)
  ], [[5, 1], [5, 4], [5, 7]]);
  const result = S.analyze(state, {
    timeMs: 3000, maxDepth: 1, beamWidth: 12, rootWidth: 1,
    evaluator(board) {
      const defender = board.pieces[0];
      return { score: defender.r === 5 && defender.c === 7 ? -100 : 100 };
    }
  });
  assert.equal(result.winningLine, null);
  assert.ok(result.bestTurn.some(action => action.t === 'move' && action.r === 5 && action.c === 7));
  const defended = playLine(state, [{ player: state.turn, actions: result.bestTurn }]);
  assert.equal(S.analyze(defended, { timeMs: 3000, maxDepth: 1 }).winningLine, null);
});

test('two-turn search blocks an immediate opponent objective win',()=>{
  const state=position([
    p(0,'crusher',6,7),p(1,'kicker',5,1,2),
    p(1,'kicker',5,4,2),p(1,'kicker',4,7,2)
  ],[[5,1],[5,4],[5,7]]);
  const before=JSON.stringify(state);
  const result=S.analyze(state,{timeMs:6000,maxDepth:2,beamWidth:12,rootWidth:12,innerWidth:10});
  assert.equal(result.completedDepth,2);
  assert.ok(result.bestTurn.some(a=>a.t==='move'&&a.id===0&&a.r===5&&a.c===7));
  assert.ok(result.score>-E.WIN_SCORE);
  const after=playLine(state,result.pv);
  assert.ok(!(after.over&&after.winner===1));
  assert.equal(JSON.stringify(state),before);
});

test('a capture after movement and rotation is evaluated beyond the last full-width turn',()=>{
  const state=position([p(0,'crusher',5,4,0),p(1,'kicker',7,5,1)],G.OBJECTIVES,{
    budget:{moves:0,rotate:false,attack:false},
  });
  const weights={objectives:0,proximity:0,mobility:0,safety:0,support:0};
  const result=S.analyze(state,{timeMs:1000,maxDepth:1,evaluationOptions:{weights}});
  assert.equal(result.completedDepth,1);
  assert.equal(result.score,-E.DEFAULT_PIECE_VALUES.kicker);
  assert.deepEqual(result.pv[1].actions.map(a=>a.t),['move','rotate','attack','endTurn']);
  const after=playLine(state,result.pv);
  assert.equal(after.pieces[0].removed,true);
  assert.equal(after.over,false);
});

test('the tactical search lets White answer a temporary objective lead', () => {
  let state = G.freshState(require('../new_setup.json'));
  const turns = [
    [[14, 3, 6]], [[2, 10, 1], [7, 9, 2]], [[14, 5, 6], [19, 3, 6]],
    [[2, 8, 1], [7, 7, 3]], [[14, 6, 7], [19, 4, 4]],
  ];
  for (const [index, moves] of turns.entries()) {
    for (const [id, r, c] of moves) state = R.applyAction(state, {t: 'move', id, r, c});
    if (index < turns.length - 1) state = R.applyAction(state, {t: 'endTurn'});
  }
  // The last regular ply ends just after Black claimed h7.
  state.budget = {moves: 0, rotate: false, attack: false};
  const staticScore = E.evaluate(state).score;
  assert.ok(staticScore > 0);

  const result = S.analyze(state, {timeMs: 5000, maxDepth: 1});
  assert.equal(result.completedDepth, 1);
  assert.ok(result.score < staticScore);
  assert.equal(result.pv[1].player, 1);
  const after = playLine(state, result.pv.slice(0, 2));
  assert.ok(after.pieces.some(piece => piece.owner === 1 && !piece.removed &&
    state.objectives.some(([r, c]) => r === piece.r && c === piece.c)));
});

test('completed fixed-depth analysis is deterministic and every PV action is legal',()=>{
  const state=position([p(0,'kicker',3,3),p(0,'blocker',4,5),p(1,'kicker',7,3)],[[5,4]]);
  const settings={timeMs:6000,maxDepth:2,beamWidth:5,rootWidth:4,innerWidth:4};
  const first=S.analyze(state,settings),second=S.analyze(state,settings);
  assert.equal(first.completedDepth,2);assert.equal(second.completedDepth,2);
  assert.equal(first.score,second.score);assert.deepEqual(first.pv,second.pv);
  assert.equal(first.nodes,second.nodes);
  playLine(state,first.pv);
  assert.equal(first.selective,true);
});

test('the learned shortlist compares a second developing move with ending the turn', () => {
  const state = position([
    p(0, 'kicker', 2, 1), p(0, 'kicker', 2, 7), p(1, 'blocker', 12, 4),
  ], [[6, 1], [6, 4], [6, 7]]);
  const settings = {
    timeMs: 5000, maxDepth: 1, rootWidth: 4, beamWidth: 4, policyLimit: 2, policyWeight: 1,
    actionPolicy(_state, action) {
      if (action.t === 'rotate') return 4;
      if (action.t !== 'move') return -8;
      if (action.id === 0) return action.r === 3 && action.c === 1 ? 8 : 6;
      return action.r === 3 && action.c === 7 ? 0 : -7;
    },
  };
  for (const secondMoveValue of [3, -3]) {
    const result = S.analyze(state, {...settings, evaluator(board) {
      const first = board.pieces[0].r === 3 && board.pieces[0].c === 1 ? 7 : 0;
      const second = board.pieces[1].r === 3 && board.pieces[1].c === 7 ? secondMoveValue : 0;
      return first + second;
    }});
    assert.equal(result.completedDepth, 1);
    assert.equal(result.score, 7 + Math.max(secondMoveValue, 0));
    const moved = result.bestTurn.filter(action => action.t === 'move').map(action => action.id);
    assert.deepEqual(moved.sort(), secondMoveValue > 0 ? [0, 1] : [0]);
    playLine(state, result.pv);
  }
});

test('reply-balanced progress on the opening scores only turns with a full opponent reply',()=>{
  const state=G.freshState(), updates=[];
  const result=S.analyze(state,{timeMs:5000,maxDepth:4,balancedReplies:true},update=>updates.push(update));
  assert.deepEqual(updates.map(update=>update.completedDepth),[2,4]);
  assert.equal(result.completedDepth,4);
  for(const update of updates){
    assert.equal(update.pv[1].player,1);
    assert.ok(update.pv[1].actions.some(action=>action.t==='move'));
    playLine(state,update.pv);
  }
});

test('running out of search before the next full reply retains the completed round',()=>{
  const state=G.freshState();
  const settings={timeMs:5000,balancedReplies:true};
  const capped=S.analyze(state,{...settings,maxDepth:3});
  const updates=[];
  const stopped=S.analyze(state,{...settings,maxDepth:4,maxNodes:capped.nodes+1},update=>updates.push(update));
  assert.equal(capped.completedDepth,2);
  assert.equal(stopped.aborted,true);
  assert.deepEqual(updates.map(update=>update.completedDepth),[2]);
  assert.equal(stopped.completedDepth,2);
  assert.equal(stopped.score,capped.score);
  assert.deepEqual(stopped.pv,capped.pv);
});

test('a time-limited search retains a legal fallback and reports completed depth',()=>{
  const state=G.freshState(),before=JSON.stringify(state),progress=[];
  const result=S.analyze(state,{timeMs:1,maxDepth:8,beamWidth:24,rootWidth:20},r=>progress.push(r));
  playLine(state,result.pv);
  assert.equal(result.depth,result.completedDepth);
  assert.equal(result.aborted,true);
  assert.equal(JSON.stringify(state),before);
  for(const update of progress) assert.ok(update.depth>=1);
});
