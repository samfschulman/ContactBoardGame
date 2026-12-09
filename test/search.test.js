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
  const result=S.analyze(state,{timeMs:3000,maxDepth:2,beamWidth:6,rootWidth:6});
  assert.equal(result.score,E.WIN_SCORE);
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

test('a time-limited search retains a legal fallback and reports completed depth',()=>{
  const state=G.freshState(),before=JSON.stringify(state),progress=[];
  const result=S.analyze(state,{timeMs:1,maxDepth:8,beamWidth:24,rootWidth:20},r=>progress.push(r));
  playLine(state,result.pv);
  assert.equal(result.depth,result.completedDepth);
  assert.equal(result.aborted,true);
  assert.equal(JSON.stringify(state),before);
  for(const update of progress) assert.ok(update.depth>=1);
});
