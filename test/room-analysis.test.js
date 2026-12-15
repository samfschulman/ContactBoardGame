'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const Game=require('../game');
const Rules=require('../engine/rules');
const Analysis=require('../room-analysis');
const {RoomManager}=require('../rooms');

function fixture(playersEnabled=false) {
  const manager=new RoomManager();
  const room=manager.create('Test room','black','Black',Game.freshState());
  manager.join(room.code,'white','White',true);
  manager.join(room.code,'watcher','Watcher',false);
  room.settings={timeControl:{enabled:true,minutes:10,increment:2},evaluation:{playersEnabled}};
  Analysis.initialize(room);
  return {room,manager};
}
const view=(room,userId,extra={})=>Analysis.perViewer(room,{userId,...extra});
const deepFreeze=value=>{if(value&&typeof value==='object'){Object.freeze(value);for(const v of Object.values(value))deepFreeze(v);}return value;};

test('evaluation setting defaults off and only an explicit boolean true enables players',()=>{
  for(const raw of [undefined,null,false,true,0,1,'true',[],{}, {playersEnabled:false},{playersEnabled:1},{playersEnabled:'true'},Object.create({playersEnabled:true})]) {
    assert.deepEqual(Analysis.parseEvaluationSettings(raw),{playersEnabled:false});
  }
  assert.deepEqual(Analysis.parseEvaluationSettings({playersEnabled:true}),{playersEnabled:true});
});

test('disabled player evaluation applies equally to both seats while spectators can use it',()=>{
  const {room}=fixture(false);
  assert.deepEqual(view(room,'black'),{allowed:false});
  assert.deepEqual(view(room,'white'),{allowed:false});
  const spectator=view(room,'watcher');
  assert.equal(spectator.allowed,true);
  assert.deepEqual(spectator.position,Rules.snapshot(room.state));
  assert.equal(spectator.revision,0);
});

test('enabled player evaluation grants both seats and spectators the committed position',()=>{
  const {room}=fixture(true);
  for(const userId of ['black','white','watcher']) {
    const packet=view(room,userId);
    assert.equal(packet.allowed,true);
    assert.deepEqual(packet.position,Rules.snapshot(room.state));
    assert.equal(packet.over,false);
    assert.equal(packet.winner,null);
    assert.equal(packet.draw,false);
  }
});

test('current room membership overrides forged flags and stale spectator membership',()=>{
  const {room,manager}=fixture(false);
  assert.deepEqual(view(room,'black',{isPlayer:false,seatIndex:-1}),{allowed:false});
  assert.deepEqual(view(room,'outsider',{isPlayer:false,seatIndex:-1,roomCode:room.code}),{allowed:false});
  assert.deepEqual(view(room,null),{allowed:false});
  manager.leave(room.code,'white');
  manager.join(room.code,'watcher','Watcher',true);
  assert(room.spectators.some(p=>p.userId==='watcher'),'the old room manager can retain a spectator entry when taking a seat');
  assert.deepEqual(view(room,'watcher',{isPlayer:false,seatIndex:-1}),{allowed:false});
});

test('mid-turn move, rotation and undo do not replace the committed evaluation snapshot',()=>{
  const {room}=fixture(true);
  const initial=Rules.snapshot(room.state),revision=room.analysisRevision;
  const move=Rules.actions(room.state).find(a=>a.t==='move');
  const before=room.state;
  room.state=Rules.applyAction(room.state,move);
  assert.notDeepEqual(room.state,initial);
  assert.deepEqual(view(room,'black').position,initial);
  const rotate=Rules.actions(room.state).find(a=>a.t==='rotate');
  room.state=Rules.applyAction(room.state,rotate);
  assert.deepEqual(view(room,'watcher').position,initial);
  assert.equal(room.analysisRevision,revision);
  room.state=before; // Current-turn undo is a room-state replacement.
  assert.deepEqual(view(room,'white').position,initial);
  assert.equal(room.analysisRevision,revision);
});

test('an attack stays out of evaluation until the turn is committed',()=>{
  const {room}=fixture(true);
  room.state=Game.freshState({objectives:[[5,1],[5,4],[5,7]],pieces:[
    {owner:0,type:'kicker',r:4,c:4,facing:1},
    {owner:1,type:'kicker',r:4,c:5,facing:0},
  ]});
  Analysis.initialize(room);
  const before=view(room,'watcher').position;
  room.state=Rules.applyAction(room.state,{t:'attack',id:0,r:4,c:5});
  assert.equal(room.state.pieces[1].removed,true);
  assert.deepEqual(view(room,'watcher').position,before);
  assert.equal(view(room,'watcher').position.pieces[1].removed,false);
  room.state=Rules.applyAction(room.state,{t:'endTurn'});
  Analysis.commit(room);
  assert.equal(view(room,'watcher').position.pieces[1].removed,true);
  assert.equal(view(room,'watcher').position.turn,1);
});

test('End Turn commits a detached position with the next player and fresh action budget',()=>{
  const {room}=fixture(true);
  const initialPosition=deepFreeze(room.analysisPosition);
  const move=Rules.actions(room.state).find(a=>a.t==='move');
  room.state=Rules.applyAction(room.state,move);
  room.state=Rules.applyAction(room.state,{t:'endTurn'});
  Analysis.commit(room);
  const packet=view(room,'black');
  assert.equal(packet.revision,1);
  assert.equal(packet.position.turn,1);
  assert.deepEqual(packet.position.budget,{moves:2,rotate:true,attack:true});
  assert.deepEqual(packet.position.moved,[]);
  assert.deepEqual(packet.position,Rules.snapshot(room.state));
  assert.notEqual(room.analysisPosition,initialPosition);
  assert.equal(initialPosition.turn,0);
  packet.position.pieces[0].r=8;
  assert.notEqual(room.analysisPosition.pieces[0].r,8,'a returned packet cannot mutate the cached position');
});

test('joining or reconnecting mid-turn receives the last completed position',()=>{
  const {room,manager}=fixture(false);
  const initial=Rules.snapshot(room.state);
  room.state=Rules.applyAction(room.state,Rules.actions(room.state).find(a=>a.t==='move'));
  manager.join(room.code,'late','Late viewer',false);
  assert.deepEqual(view(room,'late').position,initial);
  manager.disconnect(room.code,'late');
  manager.join(room.code,'late','Late viewer',false);
  assert.deepEqual(view(room,'late').position,initial);
  assert.deepEqual(view(room,'black',{isPlayer:false}),{allowed:false});
});

test('new game initialization preserves policy and advances the revision',()=>{
  const {room}=fixture(true);
  room.state=Rules.applyAction(room.state,{t:'endTurn'});
  Analysis.commit(room);
  const settings=room.settings;
  room.state=Game.freshState();
  Analysis.initialize(room);
  assert.equal(room.settings,settings);
  assert.equal(room.settings.evaluation.playersEnabled,true);
  assert.equal(room.analysisRevision,2);
  assert.deepEqual(view(room,'white').position,Rules.snapshot(Game.freshState()));
});

test('game-result metadata is immediate but does not replace the committed position',()=>{
  const {room}=fixture(false);
  const initial=Rules.snapshot(room.state),revision=room.analysisRevision;
  room.state={...room.state,over:true,winner:0};
  const spectator=view(room,'watcher');
  assert.equal(spectator.over,true);
  assert.equal(spectator.winner,0);
  assert.deepEqual(spectator.position,initial);
  assert.equal(spectator.position.over,false);
  assert.equal(spectator.revision,revision);
  assert.deepEqual(view(room,'black'),{allowed:false});
});

test('an uninitialized room never falls back to analyzing its current partial turn',()=>{
  const {room}=fixture(false);
  delete room.analysisPosition;
  delete room.analysisRevision;
  room.state=Rules.applyAction(room.state,Rules.actions(room.state).find(a=>a.t==='move'));
  const packet=view(room,'watcher');
  assert.equal(packet.allowed,true);
  assert.equal(packet.position,null);
  assert.equal(packet.revision,null);
});

test('an agreed draw is immediate result metadata while the committed position stays frozen',()=>{
  const {room}=fixture(false);
  const initial=Rules.snapshot(room.state),revision=room.analysisRevision;
  room.state={...room.state,over:true,winner:null,draw:true};
  const spectator=view(room,'watcher');
  assert.equal(spectator.over,true);
  assert.equal(spectator.winner,null);
  assert.equal(spectator.draw,true);
  assert.equal(spectator.revision,revision);
  assert.deepEqual(spectator.position,initial);
  assert.equal(spectator.position.over,false);
  assert.deepEqual(view(room,'black'),{allowed:false});
  assert.deepEqual(view(room,'white'),{allowed:false});
});
