'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const Game=require('../game');
const Rules=require('../engine/rules');
const Board=require('../public/analysis-board-state');
const live=state=>state.pieces.filter(p=>!p.removed);
const at=(state,r,c)=>live(state).find(p=>p.r===r && p.c===c);
const whiteFront=Game.ROWS-2,whiteBack=Game.ROWS-1,lastFile=Game.COLS-1;
function freeze(value){
  if(value && typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}return value;
}

test('original and three-lancer presets exactly match their source setups',()=>{
  assert.deepEqual(Board.preset('original'),Rules.snapshot(Game.freshState(Game.DEFAULT_SETUP)));
  const json=JSON.parse(fs.readFileSync(path.join(__dirname,'..','new_setup.json'),'utf8'));
  assert.deepEqual(Board.preset('three-lancers'),Rules.snapshot(Game.freshState(json)));
  const first=Board.preset('original');first.pieces[0].facing=3;first.objectives[0][0]=0;
  assert.deepEqual(Board.preset('original'),Rules.snapshot(Game.freshState(Game.DEFAULT_SETUP)));
});

test('preset metadata and returned states are detached',()=>{
  const names=Board.presets();
  assert.deepEqual(names.map(p=>p.id),['original','one-lancer','three-lancers','wide-three-lancers','empty']);
  assert.ok(names.every(p=>p.label && p.description));
  names[0].label='changed';names.push({id:'invented'});
  assert.equal(Board.presets()[0].label,'Original');assert.equal(Board.presets().length,5);
});

test('alternative presets have exactly mirrored inventories and shield facings',()=>{
  for(const id of ['one-lancer','three-lancers','wide-three-lancers']){
    const state=Board.preset(id),white=live(state).filter(p=>p.owner===1),black=live(state).filter(p=>p.owner===0);
    assert.equal(white.length,12);assert.equal(black.length,12);
    assert.ok(white.every(p=>p.r===whiteFront || p.r===whiteBack));
    assert.ok(black.every(p=>p.r===0 || p.r===1));
    for(const p of white){
      const mirror=black.find(q=>q.r===whiteBack-p.r && q.c===lastFile-p.c);
      assert.ok(mirror);assert.equal(mirror.type,p.type);assert.equal(mirror.facing,(p.facing+2)%4);
      assert.deepEqual(Game.shieldDirs(mirror).sort(),Game.shieldDirs(p).map(d=>(d+2)%4).sort());
    }
    assert.equal(new Set(state.pieces.map(p=>p.id)).size,24);
  }
  const state=Board.preset('one-lancer'),counts={};
  for(const p of live(state).filter(p=>p.owner===1)) counts[p.type]=(counts[p.type]||0)+1;
  assert.deepEqual(counts,{sprinter:5,blocker:2,lancer:1,kicker:3,crusher:1});
  assert.equal(at(state,whiteFront,2).facing,0);assert.equal(at(state,whiteFront,6).facing,3);
});

test('wide three lancers follows the sketched front and back rows',()=>{
  const state=Board.preset('wide-three-lancers');
  assert.deepEqual(Array.from({length:Game.COLS},(_,c)=>at(state,whiteFront,c)?.type||null),[
    'kicker','blocker','kicker',null,'lancer',null,'kicker','blocker','kicker'
  ]);
  assert.deepEqual(Array.from({length:Game.COLS},(_,c)=>at(state,whiteBack,c)?.type||null),[
    null,null,'lancer','sprinter','crusher','sprinter','lancer',null,null
  ]);
  assert.equal(at(state,whiteFront,1).facing,0);assert.equal(at(state,whiteFront,7).facing,3);
});

test('painting and moving replace destinations without ID collisions or resurrection',()=>{
  const empty=freeze(Board.preset('empty'));
  const first=Board.setPiece(empty,{r:4,c:4,owner:0,type:'kicker'}),old=at(first,4,4);
  assert.equal(old.facing,2);assert.equal(empty.pieces.length,0);
  const second=Board.setPiece(first,{r:4,c:4,owner:1,type:'crusher'}),replacement=at(second,4,4);
  assert.notEqual(replacement.id,old.id);assert.equal(replacement.facing,0);
  assert.equal(second.pieces.find(p=>p.id===old.id).removed,true);
  const third=Board.setPiece(second,{r:whiteBack,c:lastFile,owner:0,type:'sprinter',facing:1});
  const destination=at(third,whiteBack,lastFile);
  const moved=Board.movePiece(third,replacement.id,whiteBack,lastFile);
  assert.equal(at(moved,whiteBack,lastFile).id,replacement.id);assert.equal(at(moved,4,4),undefined);
  assert.equal(moved.pieces.find(p=>p.id===destination.id).removed,true);
  assert.equal(new Set(moved.pieces.map(p=>p.id)).size,moved.pieces.length);
  assert.throws(()=>Board.movePiece(moved,old.id,0,0),/not found/);
  assert.equal(at(third,whiteBack,lastFile).id,destination.id);
});

test('all edit mutations clear stale outcomes and action context without changing the source',()=>{
  const state=Board.preset('original');
  Object.assign(state,{turn:1,over:true,draw:true,winner:1,moved:[0],budget:{moves:0,rotate:false,attack:false}});
  freeze(state);const before=JSON.stringify(state);
  for(const edit of [
    s=>Board.setPiece(s,{r:5,c:0,owner:1,type:'kicker',facing:0}),
    s=>Board.removePiece(s,1,1),s=>Board.movePiece(s,0,5,0),
    s=>Board.rotatePiece(s,0,3),s=>Board.clear(s)
  ]){
    const next=edit(state);
    assert.equal(next.over,false);assert.equal(next.winner,null);assert.equal(next.draw,false);
    assert.equal(next.turn,1);assert.deepEqual(next.firstTurn,[false,false]);assert.deepEqual(next.moved,[]);
    assert.deepEqual(next.budget,{moves:2,rotate:true,attack:true});assert.equal(Board.validate(next),true);
  }
  assert.equal(JSON.stringify(state),before);
});

test('erase, rotation, and clear preserve the editor state contract and custom objectives',()=>{
  const state=Board.preset('original');state.objectives=[[4,4],[6,4]];
  const removed=Board.removePiece(state,1,1);
  assert.equal(removed.pieces.find(p=>p.id===0).removed,true);assert.equal(state.pieces[0].removed,false);
  const rotated=Board.rotatePiece(state,0,1);assert.equal(rotated.pieces[0].facing,1);
  const cleared=Board.clear(state);assert.deepEqual(cleared.pieces,[]);assert.deepEqual(cleared.objectives,[[4,4],[6,4]]);
  cleared.objectives[0][0]=0;assert.equal(state.objectives[0][0],4);
  assert.equal(Board.validate(Board.preset('empty')),true);
});

test('preparePlay chooses fresh budgets and applies the opening restriction only to Black',()=>{
  const state=Board.preset('original');state.moved=[0];state.budget.moves=0;
  for(const [turn,opening,moves,firstTurn] of [
    [0,true,1,[true,false]],[0,false,2,[false,false]],[1,true,2,[false,false]],[1,false,2,[false,false]]
  ]){
    const next=Board.preparePlay(state,{turn,opening});
    assert.equal(next.turn,turn);assert.deepEqual(next.budget,{moves,rotate:true,attack:true});
    assert.deepEqual(next.firstTurn,firstTurn);assert.deepEqual(next.moved,[]);
  }
  const empty=Board.preparePlay(Board.preset('empty'),{turn:1,opening:true});
  assert.equal(empty.over,false);assert.deepEqual(empty.pieces,[]);
});

test('preparePlay recognizes either player already covering every objective',()=>{
  for(const owner of [0,1]){
    let state=Board.preset('empty');
    for(const [r,c] of state.objectives) state=Board.setPiece(state,{r,c,owner,type:'kicker'});
    assert.equal(state.over,false);
    const next=Board.preparePlay(state,{turn:1-owner,opening:false});
    assert.equal(next.over,true);assert.equal(next.winner,owner);assert.equal(next.draw,false);
    assert.equal(state.over,false);
  }
});

test('malformed edits reject without changing their source',()=>{
  const state=freeze(Board.preset('original')),before=JSON.stringify(state);
  const invalid=[
    ()=>Board.setPiece(state,{r:-1,c:0,owner:0,type:'kicker'}),
    ()=>Board.setPiece(state,{r:0,c:0,owner:2,type:'kicker'}),
    ()=>Board.setPiece(state,{r:0,c:0,owner:0,type:'__proto__'}),
    ()=>Board.setPiece(state,{r:0,c:0,owner:0,type:'kicker',facing:4}),
    ()=>Board.removePiece(state,Game.ROWS,0),()=>Board.movePiece(state,999,0,0),
    ()=>Board.movePiece(state,0,0.5,0),()=>Board.rotatePiece(state,0,-1),
    ()=>Board.preparePlay(state,{turn:2}),()=>Board.preparePlay(state,{opening:'true'}),
    ()=>Board.preset('unknown')
  ];
  for(const operation of invalid) assert.throws(operation);
  assert.equal(JSON.stringify(state),before);
  assert.throws(()=>Board.validate({...state,objectives:[]}),/objective/);
  assert.throws(()=>Board.validate({...state,pieces:[state.pieces[0],state.pieces[0]]}),/IDs/);
});

test('browser UMD exports the same presets and edit behavior as Node',()=>{
  const context={};vm.createContext(context);
  for(const file of ['game.js','engine/rules.js','public/analysis-board-state.js']){
    vm.runInContext(fs.readFileSync(path.join(__dirname,'..',file),'utf8'),context,{filename:file});
  }
  const browser=context.ContactAnalysisBoardState;
  assert.deepEqual(JSON.parse(JSON.stringify(browser.presets())),Board.presets());
  assert.deepEqual(JSON.parse(JSON.stringify(browser.preset('three-lancers'))),Board.preset('three-lancers'));
  const input={r:5,c:0,owner:0,type:'crusher',facing:1};
  assert.deepEqual(JSON.parse(JSON.stringify(browser.setPiece(browser.preset('empty'),input))),Board.setPiece(Board.preset('empty'),input));
});
