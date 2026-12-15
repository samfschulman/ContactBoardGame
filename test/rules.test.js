'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const G=require('../game');
const R=require('../engine/rules');

function state(pieces,extra={}){
  return {...G.freshState({pieces,objectives:[[5,1],[5,4],[5,7]]}),...extra};
}
const piece=(owner,type,r,c,facing=0)=>({owner,type,r,c,facing});

test('coded opening permits one move, one rotation and one attack',()=>{
  assert.deepEqual(G.budgetFor(true),{moves:1,rotate:true,attack:true});
  assert.deepEqual(G.budgetFor(false),{moves:2,rotate:true,attack:true});
  const s=G.freshState();
  assert.deepEqual(s.budget,{moves:1,rotate:true,attack:true});
  const next=R.applyAction(s,{t:'endTurn'});
  assert.equal(next.turn,1);
  assert.deepEqual(next.budget,{moves:2,rotate:true,attack:true});
  assert.deepEqual(next.firstTurn,[false,false]);
  assert.deepEqual(s.firstTurn,[true,false]);
});

test('agreed draws remain terminal in snapshots, actions, and state keys',()=>{
  const s={...G.freshState(),over:true,draw:true,winner:null};
  const n=R.snapshot(s);
  assert.equal(n.draw,true);assert.equal(n.winner,null);assert.equal(n.over,true);
  assert.deepEqual(R.actions(n),[]);
  assert.throws(()=>R.applyAction(n,{t:'endTurn'}),/Game is over/);
  assert.notEqual(R.stateKey(n),R.stateKey({...n,draw:false}));
  const live={...G.freshState(),draw:true};
  assert.equal(R.applyAction(live,{t:'endTurn'}).draw,true);
  assert.deepEqual(R.applyAction(live,{t:'endTurn'},{validate:false}),R.applyAction(live,{t:'endTurn'}));
});

test('movement turns corners, is blocked by pieces, and consumes one distinct movement',()=>{
  const s=state([piece(0,'kicker',4,4),piece(0,'kicker',4,5),piece(1,'kicker',9,8)],{budget:{moves:2,rotate:true,attack:true}});
  assert(R.actions(s).some(a=>a.t==='move'&&a.id===0&&a.r===3&&a.c===3));
  assert.throws(()=>R.applyAction(s,{t:'move',id:0,r:4,c:6}),/Illegal move/);
  const n=R.applyAction(s,{t:'move',id:0,r:3,c:3});
  assert.equal(n.budget.moves,1);assert.deepEqual(n.moved,[0]);
  assert.throws(()=>R.applyAction(n,{t:'move',id:0,r:2,c:3}),/already moved/);
  assert(!R.actions(n).some(a=>a.t==='move'&&a.id===0));
  assert.equal(s.pieces[0].r,4);assert.deepEqual(s.moved,[]);
});

test('attack is shield gated and can precede a fresh movement',()=>{
  const s=state([piece(0,'kicker',4,4,1),piece(1,'kicker',4,5,0)]);
  const n=R.applyAction(s,{t:'attack',id:0,r:4,c:5});
  assert.equal(n.pieces[1].removed,true);assert.equal(n.pieces[0].c,5);
  assert.equal(n.budget.moves,1);assert.equal(n.budget.attack,false);assert.deepEqual(n.moved,[]);
  const moved=R.applyAction(n,{t:'move',id:0,r:5,c:5});
  assert.equal(moved.budget.moves,0);
  assert.equal(s.pieces[1].removed,false);
  const shielded=state([piece(0,'kicker',4,4,1),piece(1,'kicker',4,5,3)]);
  assert.throws(()=>R.applyAction(shielded,{t:'attack',id:0,r:4,c:5}),/Illegal attack/);
  assert.throws(()=>R.applyAction(state([piece(0,'kicker',4,4,0),piece(1,'kicker',4,5,0)]),{t:'attack',id:0,r:4,c:5}),/Illegal attack/);
});

test('move then capture cannot reopen the same piece movement',()=>{
  const s=state([piece(0,'sprinter',4,2,1),piece(1,'kicker',4,4,0)],{budget:{moves:2,rotate:true,attack:true}});
  const m=R.applyAction(s,{t:'move',id:0,r:4,c:3});
  const n=R.applyAction(m,{t:'attack',id:0,r:4,c:4});
  assert.equal(n.budget.moves,1);
  assert.throws(()=>R.applyAction(n,{t:'move',id:0,r:5,c:4}),/already moved/);
});

test('any integer facing is normalized; generated rotations deduplicate lancer shields',()=>{
  const s=state([piece(0,'lancer',4,4,0),piece(1,'kicker',9,8)]);
  assert.equal(R.actions(s).filter(a=>a.t==='rotate'&&a.id===0).length,1);
  const n=R.applyAction(s,{t:'rotate',id:0,dir:-1});
  assert.equal(n.pieces[0].facing,3);assert.equal(n.budget.rotate,false);
  assert.throws(()=>R.applyAction(n,{t:'rotate',id:0,dir:2}),/Rotation already/);
});

test('rotations that leave shields in place do not use the action budget',()=>{
  const s=state([piece(0,'lancer',4,4,0),piece(0,'sprinter',4,6,2),piece(1,'kicker',9,8)]);
  for(const [id,dir] of [[0,0],[0,-2],[1,6]]){
    assert.equal(G.rotationChangesShields(s.pieces[id],dir),false);
    assert.throws(()=>R.applyAction(s,{t:'rotate',id,dir}),/must change shield directions/);
  }
  assert.equal(s.budget.rotate,true);
  assert.deepEqual(s.pieces.slice(0,2).map(p=>p.facing),[0,2]);
  const next=R.applyAction(s,{t:'rotate',id:0,dir:1});
  assert.equal(next.budget.rotate,false);
  assert.deepEqual(G.shieldDirs(next.pieces[0]),[1,3]);
});

test('custom objectives and winner zero are preserved, with immediate move wins',()=>{
  const s=state([piece(0,'kicker',4,4),piece(1,'kicker',9,8)],{objectives:[[3,4]]});
  const n=R.applyAction(s,{t:'move',id:0,r:3,c:4});
  assert.equal(n.over,true);assert.equal(n.winner,0);
  assert.deepEqual(R.actions(n),[]);assert.equal(R.snapshot(n).winner,0);
  assert.throws(()=>R.applyAction(n,{t:'endTurn'}),/Game is over/);
});

test('an exact winning turn can attack, move the attacker, then refill its objective',()=>{
  const s=state([
    piece(0,'kicker',5,3),piece(0,'kicker',6,3),piece(0,'blocker',5,7),piece(1,'kicker',5,4)
  ],{objectives:[[5,4],[5,6],[5,7]],budget:{moves:2,rotate:true,attack:true}});
  const before=JSON.stringify(s);
  const line=R.findWinningTurn(s);
  assert.deepEqual(line,[
    {t:'rotate',id:0,dir:1},
    {t:'attack',id:0,r:5,c:4},
    {t:'move',id:0,r:5,c:6},
    {t:'move',id:1,r:5,c:4},
  ]);
  assert.equal(line.reduce((position,action)=>R.applyAction(position,action),s).winner,0);
  assert.equal(JSON.stringify(s),before);
  for(const spent of [{attack:false},{rotate:false},{moves:1}]){
    assert.equal(R.findWinningTurn({...s,budget:{...s.budget,...spent}}),null);
  }
});

test('an exact winning turn checks blocked paths and cannot reuse a spent mover',()=>{
  const s=state([
    piece(0,'kicker',5,2),piece(0,'blocker',5,3),piece(0,'blocker',5,7)
  ],{objectives:[[5,3],[5,4],[5,7]],budget:{moves:2,rotate:false,attack:false}});
  assert.equal(R.findWinningTurn({...s,budget:{...s.budget,moves:1}}),null);
  const line=R.findWinningTurn(s);
  assert.deepEqual(line,[{t:'move',id:1,r:5,c:4},{t:'move',id:0,r:5,c:3}]);
  const partial=R.applyAction(s,line[0]);
  assert.deepEqual(R.findWinningTurn(partial),[line[1]]);
  assert.equal(R.findWinningTurn({...partial,moved:[...partial.moved,0]}),null);
});

test('snapshot excludes network metadata and detaches pieces, objectives and turn context',()=>{
  const s=G.freshState();s.roomCode='SECRET';s.chatHistory=['hello'];
  const n=R.snapshot(s);assert.equal(n.roomCode,undefined);assert.equal(n.chatHistory,undefined);
  const originalObjectiveRow=s.objectives[0][0];
  n.pieces[0].r=7;n.objectives[0][0]=1;n.budget.moves=0;n.firstTurn[0]=false;n.moved.push(3);
  assert.equal(s.pieces[0].r,1);assert.equal(s.objectives[0][0],originalObjectiveRow);assert.equal(s.budget.moves,1);assert.equal(s.firstTurn[0],true);assert.deepEqual(s.moved,[]);
});

test('state key distinguishes side, remaining actions, moved IDs, first turn and objectives',()=>{
  const s=G.freshState(),key=R.stateKey(s);
  const mutate=[n=>n.turn=1,n=>n.budget.moves=0,n=>n.budget.rotate=false,n=>n.budget.attack=false,n=>n.moved=[0],n=>n.firstTurn[0]=false,n=>n.objectives=[[4,4]]];
  for(const f of mutate){const n=R.snapshot(s);f(n);assert.notEqual(R.stateKey(n),key);}
});

test('generated fast transitions agree with validated transitions without mutating input',()=>{
  const s=state([piece(0,'kicker',4,4,1),piece(0,'lancer',5,4),piece(1,'kicker',4,5,0)],{budget:{moves:2,rotate:true,attack:true}});
  const before=JSON.stringify(s);
  for(const a of R.actions(s)) assert.deepEqual(R.applyAction(s,a,{validate:false}),R.applyAction(s,a));
  assert.equal(JSON.stringify(s),before);
});

test('browser UMD and Node helpers produce the same state transitions',()=>{
  const ctx={};vm.createContext(ctx);
  for(const f of ['game.js','engine/rules.js'])vm.runInContext(fs.readFileSync(path.join(__dirname,'..',f),'utf8'),ctx,{filename:f});
  const s=G.freshState(),action={t:'move',id:0,r:3,c:1};
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.ContactRules.applyAction(s,action))),R.applyAction(s,action));
});
