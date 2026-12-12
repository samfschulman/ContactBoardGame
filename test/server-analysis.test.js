'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {setImmediate:flush}=require('node:timers/promises');
const {EventEmitter}=require('node:events');
const Game=require('../game');
const Rules=require('../engine/rules');
const RoomAnalysis=require('../room-analysis');
const ClientAnalysis=require('../public/room-analysis');
const Evaluation=require('../engine/evaluate');
const Rooms=require('../rooms');
const Notation=require('../public/notation');

const clone=value=>JSON.parse(JSON.stringify(value));

// Only transports/authentication are mocked. The real server message handlers,
// RoomManager, game rules and per-viewer analysis policy run unchanged in a VM.
async function serverFixture(setup) {
  const root=path.resolve(__dirname,'..'),setupPath=path.join(root,'__server_test_setup__.json'),scheduledTimeouts=[];
  const staticMounts=new Map(),routes=new Map();
  const app={use(route,middleware){if(!middleware){middleware=route;route='/';}if(middleware.staticRoot)staticMounts.set(route,middleware.staticRoot);},get(route,handler){routes.set(route,handler);}};
  const express=()=>app;express.static=directory=>Object.assign(()=>{},{staticRoot:directory});
  const httpServer=new EventEmitter();
  httpServer.listen=(port,callback)=>{httpServer.listeningPort=port;if(callback)callback();};
  class MockWebSocket extends EventEmitter {
    constructor(){super();this.readyState=1;this.frames=[];}
    send(raw){this.frames.push(JSON.parse(raw));}
    receive(message){this.emit('message',JSON.stringify(message));}
    close(){this.readyState=3;this.emit('close');}
    lastState(){const frame=this.frames.findLast(frame=>frame.t==='state');assert.ok(frame,'expected a real server state frame');return frame.state;}
  }
  class MockWebSocketServer extends EventEmitter {
    constructor(){super();this.clients=new Set();}
    handleUpgrade(_request,socket,_head,callback){this.clients.add(socket.ws);callback(socket.ws);}
  }
  const session=()=>((req,_res,next)=>{req.session=req.session||{};if(req.testUser)req.session.user=req.testUser;next();});
  const auth={initAuth:async()=>{},authMiddleware:()=>()=>{},loginHandler(){},callbackHandler(){},logoutHandler(){},meHandler(){}};
  const mockFs={
    statSync(file){assert.equal(file,setupPath);if(setup)return{mtimeMs:1};const error=new Error('No custom test setup');error.code='ENOENT';throw error;},
    readFileSync(file){assert.equal(file,setupPath);return JSON.stringify(setup);},
  };
  const dependencies={express,http:{createServer:()=>httpServer},path,fs:mockFs,events:{EventEmitter},'express-session':session,ws:{WebSocketServer:MockWebSocketServer},'./game':Game,'./engine/rules':Rules,'./public/notation':Notation,'./room-analysis':RoomAnalysis,'./rooms':Rooms,'./auth':auth};
  const context=vm.createContext({
    require(name){assert.ok(Object.hasOwn(dependencies,name),'unexpected dependency '+name);return dependencies[name];},
    __dirname:root,
    process:{env:{PORT:'0',SETUP_FILE:setupPath,SESSION_SECRET:'test-fixture-only'},exit(code){throw new Error('Unexpected startup exit '+code);}},
    setInterval(){return 1;},
    setTimeout(callback,delay){const handle={callback,delay};scheduledTimeouts.push(handle);return handle;},
    clearTimeout(){},
    console:{log(){},warn(){},error(){}},
  });
  const source=fs.readFileSync(path.join(root,'server.js'),'utf8');
  vm.runInContext(source+'\n;globalThis.__serverFixture={rooms,wss};',context,{filename:'server.js'});
  await flush();
  assert.equal(httpServer.listeningPort,'0','mock startup completes without listening on a network port');
  const {rooms,wss}=context.__serverFixture;
  function connect(id,name=id) {
    const ws=new MockWebSocket(),request={testUser:id?{id,displayName:name}:null};
    httpServer.emit('upgrade',request,{ws},Buffer.alloc(0));
    ws.receive({t:'hello'});
    return ws;
  }
  function create(owner,playersEnabled) {
    const settings=playersEnabled===undefined?{}:{evaluation:{playersEnabled}};
    owner.receive({t:'createRoom',name:'Analysis boundary test',settings});
    const room=rooms.get(owner._conn.roomCode);assert.ok(room);return room;
  }
  function join(ws,room,asPlayer){ws.receive({t:'joinRoom',code:room.code,asPlayer});return ws;}
  return{rooms,wss,connect,create,join,scheduledTimeouts,staticMounts,routes};
}

function assertDenied(ws) {
  const packet=ws.lastState().analysis;
  assert.deepEqual(packet,{allowed:false});
  assert.equal(Object.hasOwn(packet,'position'),false);
  assert.equal(Object.hasOwn(packet,'revision'),false);
}

test('the multiplayer app mounts the worker, trained model and neural engine assets',async()=>{
  const {staticMounts}=await serverFixture();
  const publicRoot=staticMounts.get('/'),engineRoot=staticMounts.get('/analysis');
  assert.ok(publicRoot);
  assert.ok(engineRoot);
  const worker=fs.readFileSync(path.join(publicRoot,'analysis-worker.js'),'utf8');
  assert.match(worker,/fetch\('\/contact-model\.json'\)/);
  const model=JSON.parse(fs.readFileSync(path.join(publicRoot,'contact-model.json'),'utf8'));
  for(const file of ['neural.js','tactics.js','learned-bot.js']){
    assert.ok(worker.includes('/analysis/'+file));
    assert.ok(fs.existsSync(path.join(engineRoot,file)));
  }
  assert.ok(require('../engine/neural').validate(model));
});

test('the upstream landing route serves the appropriate page and disables caching',async()=>{
  const {routes}=await serverFixture();
  for(const [user,expected] of [[null,'landing.html'],[{id:'player'},'index.html']]){
    let filename;
    const response={set(name,value){assert.equal(name,'Cache-Control');assert.equal(value,'no-store');},
      sendFile(file){filename=path.basename(file);}};
    routes.get('/')({session:{user}},response);
    assert.equal(filename,expected);
  }
});

for(const action of ['move','attack']) test('a winning '+action+' on the new home row is recorded and published',async()=>{
  const last=Game.ROWS-1;
  const h=await serverFixture({objectives:[[6,1],[last,4]],pieces:[
    {owner:0,type:'blocker',r:0,c:0,facing:0},
    {owner:1,type:'blocker',r:6,c:1,facing:0},
    {owner:1,type:'kicker',r:last,c:3,facing:1},
    ...(action==='attack'?[{owner:0,type:'blocker',r:last,c:4,facing:0}]:[]),
  ]});
  const black=h.connect('black'),room=h.create(black,true);
  const white=h.join(h.connect('white'),room,true);
  black.receive({t:'endTurn'});
  const committed=clone(white.lastState().analysis.position);
  white.receive({t:action,id:2,r:last,c:4});
  assert.equal(room.state.over,true);
  assert.equal(room.state.winner,1);
  assert.equal(white.lastState().analysis.winner,1);
  assert.deepEqual(white.lastState().moveHistory,[{player:1,actions:[action==='attack'?'Kxe1':'Ke1']}]);
  assert.deepEqual(white.lastState().analysis.position,committed);
  let matches;
  h.routes.get('/api/matches')({}, {json(rows){matches=clone(rows);}});
  assert.equal(matches.length,1);
  assert.equal(matches[0].winnerSeat,1);
  assert.equal(matches[0].cause,'normal');
});

test('actual server defaults evaluation off for both players and permits registered spectators',async()=>{
  const h=await serverFixture();
  const unauthorized=h.connect(null);
  assert.equal(unauthorized.frames.at(-1).t,'authRequired');
  const black=h.connect('black'),room=h.create(black);
  const white=h.join(h.connect('white'),room,true);
  const spectator=h.join(h.connect('watcher'),room,false);
  assertDenied(black);assertDenied(white);
  assert.deepEqual(black.lastState().evaluationSettings,{playersEnabled:false});
  const analysis=spectator.lastState().analysis;
  assert.equal(analysis.allowed,true);
  assert.equal(analysis.revision,0);
  assert.deepEqual(analysis.position,clone(Rules.snapshot(room.state)));
  assert.equal(analysis.over,false);
  assert.equal(analysis.winner,null);
  // A seated player cannot claim spectator privileges by rejoining as one.
  black.receive({t:'joinRoom',code:room.code,asPlayer:false});
  assert.equal(black._conn.isPlayer,true);
  assertDenied(black);
  // A spectator cannot mutate or commit the board with game messages.
  const before=JSON.stringify(room.state),revision=room.analysisRevision;
  spectator.receive({t:'endTurn'});
  spectator.receive({t:'rotate',id:room.state.pieces[0].id,dir:0});
  assert.equal(JSON.stringify(room.state),before);
  assert.equal(room.analysisRevision,revision);
});

test('actual create-room setting enables the same committed analysis for both seats and spectators',async()=>{
  const h=await serverFixture(),black=h.connect('black'),room=h.create(black,true);
  const white=h.join(h.connect('white'),room,true),spectator=h.join(h.connect('watcher'),room,false);
  for(const ws of [black,white,spectator]) {
    const state=ws.lastState();
    assert.deepEqual(state.evaluationSettings,{playersEnabled:true});
    assert.equal(state.analysis.allowed,true);
    assert.equal(state.analysis.revision,0);
    assert.deepEqual(state.analysis.position,clone(Rules.snapshot(room.state)));
  }
});

test('server move/rotate/undo and late spectator join preserve analysis until End Turn commits',async()=>{
  const h=await serverFixture(),black=h.connect('black'),room=h.create(black,false);
  h.join(h.connect('white'),room,true);
  const spectator=h.join(h.connect('watcher'),room,false);
  const committed=clone(spectator.lastState().analysis.position),revision=room.analysisRevision;
  const move=Rules.actions(room.state).find(action=>action.t==='move');
  black.receive(move);
  const afterMove=clone(room.state);
  assert.notDeepEqual(Rules.snapshot(room.state),committed);
  assert.equal(spectator.lastState().canUndo,true);
  assert.deepEqual(spectator.lastState().analysis.position,committed);
  assert.equal(spectator.lastState().analysis.revision,revision);
  assertDenied(black);
  const rotate=Rules.actions(room.state).find(action=>action.t==='rotate');
  black.receive(rotate);
  assert.equal(room.state.budget.rotate,false);
  assert.deepEqual(spectator.lastState().analysis.position,committed);
  black.receive({t:'undo'});
  assert.deepEqual(clone(room.state),afterMove);
  assert.deepEqual(spectator.lastState().analysis.position,committed);
  const late=h.join(h.connect('late-watcher'),room,false);
  assert.equal(late.lastState().budget.moves,0,'late viewer sees the live board but no partial evaluation input');
  assert.deepEqual(late.lastState().analysis.position,committed);
  assert.equal(late.lastState().analysis.revision,revision);
  black.receive({t:'endTurn'});
  assert.equal(room.state.turn,1);
  assert.equal(room.analysisRevision,revision+1);
  for(const ws of [spectator,late]) {
    const state=ws.lastState();
    assert.equal(state.analysis.revision,revision+1);
    assert.equal(state.analysis.position.turn,1);
    assert.deepEqual(state.analysis.position,clone(Rules.snapshot(room.state)));
    assert.deepEqual(state.analysis.position.budget,{moves:2,rotate:true,attack:true});
    assert.deepEqual(state.analysis.position.moved,[]);
    assert.equal(state.canUndo,false);
  }
  assert.equal(committed.turn,0,'old serialized frames are detached');
  assertDenied(black);
});

test('server attack remains uncommitted until End Turn, including captured-piece flags',async()=>{
  const setup={objectives:[[5,1],[5,4],[5,7]],pieces:[
    {owner:0,type:'kicker',r:4,c:4,facing:1},
    {owner:1,type:'kicker',r:4,c:5,facing:0},
    {owner:0,type:'kicker',r:9,c:1,facing:0},
    {owner:1,type:'kicker',r:1,c:7,facing:2},
  ]};
  const h=await serverFixture(setup),black=h.connect('black'),room=h.create(black,true);
  const white=h.join(h.connect('white'),room,true),spectator=h.join(h.connect('watcher'),room,false);
  const before=clone(spectator.lastState().analysis.position),revision=room.analysisRevision;
  const attack=Rules.actions(room.state).find(action=>action.t==='attack');assert.ok(attack);
  black.receive(attack);
  assert.equal(room.state.pieces[1].removed,true);
  for(const ws of [black,white,spectator]) {
    assert.equal(ws.lastState().pieces[1].removed,true);
    assert.deepEqual(ws.lastState().analysis.position,before);
    assert.equal(ws.lastState().analysis.revision,revision);
  }
  black.receive({t:'endTurn'});
  for(const ws of [black,white,spectator]) {
    assert.equal(ws.lastState().analysis.position.pieces[1].removed,true);
    assert.equal(ws.lastState().analysis.revision,revision+1);
  }
});

test('room move history groups canonical piece actions and follows undo, joins and new games',async()=>{
  const h=await serverFixture({objectives:[[6,4]],pieces:[
    {owner:0,type:'kicker',r:3,c:2,facing:0},
    {owner:1,type:'kicker',r:3,c:4,facing:0},
    {owner:1,type:'sprinter',r:9,c:8,facing:0},
  ]});
  const black=h.connect('black'),room=h.create(black,false);
  const white=h.join(h.connect('white'),room,true),spectator=h.join(h.connect('watcher'),room,false);
  assert.deepEqual(spectator.lastState().moveHistory,[]);
  black.receive({t:'move',id:0,r:3,c:3});
  black.receive({t:'rotate',id:0,dir:1});
  black.receive({t:'attack',id:0,r:3,c:4});
  const expected=[{player:0,actions:['Kd10','Kd10>','Kxe10']}];
  for(const ws of [black,white,spectator]) assert.deepEqual(ws.lastState().moveHistory,expected);
  const late=h.join(h.connect('late'),room,false);
  assert.deepEqual(late.lastState().moveHistory,expected);
  black.receive({t:'undo'});
  assert.deepEqual(late.lastState().moveHistory,[{player:0,actions:['Kd10','Kd10>']}]);
  black.receive({t:'attack',id:0,r:3,c:4});
  black.receive({t:'endTurn'});
  white.receive({t:'endTurn'});
  assert.deepEqual(late.lastState().moveHistory,expected,'ending or passing does not create history rows');
  black.receive({t:'move',id:0,r:4,c:4});
  assert.deepEqual(late.lastState().moveHistory,[...expected,{player:0,actions:['Ke9']}]);
  black.close();
  const reconnected=h.connect('black');
  assert.deepEqual(reconnected.lastState().moveHistory,[...expected,{player:0,actions:['Ke9']}]);
  reconnected.receive({t:'newGame'});
  assert.deepEqual(late.lastState().moveHistory,[]);
  assert.deepEqual(reconnected.lastState().moveHistory,[]);
});

test('room rotations that leave shields in place preserve budget and move history',async()=>{
  const h=await serverFixture({objectives:[[6,4]],pieces:[
    {owner:0,type:'lancer',r:3,c:2,facing:0},
    {owner:1,type:'kicker',r:9,c:8,facing:0},
  ]});
  const black=h.connect('black'),room=h.create(black,false);
  const white=h.join(h.connect('white'),room,true);
  const before=clone(room.state);
  for(const dir of [0,2]) {
    black.receive({t:'rotate',id:0,dir});
    assert.match(black.frames.at(-1).text,/must change shield directions/);
    assert.deepEqual(clone(room.state),before);
    assert.deepEqual(white.lastState().moveHistory,[]);
    assert.equal(white.lastState().canUndo,false);
  }
  black.receive({t:'rotate',id:0,dir:1});
  assert.equal(room.state.budget.rotate,false);
  assert.deepEqual(white.lastState().moveHistory,[{player:0,actions:['Lc10>']}]);
});

test('actual new-game handler preserves room policy and advances its committed revision',async()=>{
  for(const playersEnabled of [false,true]) {
    const h=await serverFixture(),black=h.connect('black'),room=h.create(black,playersEnabled);
    const white=h.join(h.connect('white'),room,true),spectator=h.join(h.connect('watcher'),room,false);
    black.receive(Rules.actions(room.state).find(action=>action.t==='move'));
    black.receive({t:'endTurn'});
    white.receive(Rules.actions(room.state).find(action=>action.t==='move'));
    const revision=room.analysisRevision,settings=room.settings;
    assert.equal(room.state.turn,1);
    black.receive({t:'newGame'});
    assert.equal(room.settings,settings);
    assert.equal(room.settings.evaluation.playersEnabled,playersEnabled);
    assert.equal(room.analysisRevision,revision+1);
    assert.equal(room.state.turn,0);
    assert.deepEqual(clone(room.state),Game.freshState());
    assert.deepEqual(spectator.lastState().analysis.position,clone(Rules.snapshot(Game.freshState())));
    assert.equal(spectator.lastState().analysis.revision,revision+1);
    assert.equal(spectator.lastState().canUndo,false);
    if(playersEnabled) {
      for(const ws of [black,white]) {
        assert.equal(ws.lastState().analysis.allowed,true);
        assert.deepEqual(ws.lastState().analysis.position,clone(Rules.snapshot(Game.freshState())));
      }
    } else {assertDenied(black);assertDenied(white);}
  }
});

test('an agreed draw immediately neutralizes authorized analysis without committing a partial turn',async()=>{
  for(const playersEnabled of [false,true]) {
    const h=await serverFixture(),black=h.connect('black'),room=h.create(black,playersEnabled);
    const white=h.join(h.connect('white'),room,true),spectator=h.join(h.connect('watcher'),room,false);
    const committed=clone(spectator.lastState().analysis.position),revision=room.analysisRevision;
    black.receive(Rules.actions(room.state).find(action=>action.t==='move'));
    assert.notDeepEqual(Rules.snapshot(room.state),committed);
    black.receive({t:'offerDraw'});
    assert.equal(room.drawOffer.by,0);
    assert.equal(spectator.lastState().drawOffer.by,0);
    assert.deepEqual(spectator.lastState().analysis.position,committed);
    const spectatorFrames=spectator.frames.length;
    black.receive({t:'respondDraw',accept:true});
    assert.equal(room.state.over,false,'the offerer cannot accept their own draw');
    assert.equal(black.frames.at(-1).t,'msg','latest note is sent only to the relevant connection');
    assert.equal(spectator.frames.length,spectatorFrames);
    white.receive({t:'respondDraw',accept:true});
    assert.equal(room.state.over,true);
    assert.equal(room.state.draw,true);
    assert.equal(room.state.winner,null);
    assert.equal(room.drawOffer,null);
    assert.equal(room.analysisRevision,revision,'accepting a draw does not commit the partial move');
    for(const ws of [black,white,spectator]) {
      const result=ws.frames.findLast(frame=>frame.t==='gameResult');
      assert.deepEqual(result,{t:'gameResult',winner:null,draw:true});
      const state=ws.lastState();
      assert.equal(state.over,true);
      assert.equal(state.draw,true);
      assert.equal(state.winner,null);
      assert.equal(state.drawOffer,null);
      if(ws!==spectator&&!playersEnabled) {
        assertDenied(ws);
        assert.equal(ClientAnalysis.resolve(state).allowed,false);
        continue;
      }
      assert.equal(state.analysis.allowed,true);
      assert.equal(state.analysis.over,true);
      assert.equal(state.analysis.draw,true);
      assert.equal(state.analysis.winner,null);
      assert.equal(state.analysis.revision,revision);
      assert.deepEqual(state.analysis.position,committed,'the last completed position remains the analysis source');
      assert.equal(state.analysis.position.over,false);
      const resolved=ClientAnalysis.resolve(state);
      assert.equal(resolved.allowed,true);
      assert.equal(resolved.position.over,true);
      assert.equal(resolved.position.draw,true);
      assert.equal(resolved.position.winner,null);
      assert.deepEqual(resolved.position.pieces,committed.pieces,'result metadata cannot smuggle partial moves into analysis');
      assert.deepEqual(resolved.position.budget,committed.budget);
      assert.deepEqual(resolved.position.moved,committed.moved);
      const evaluated=Evaluation.evaluate(resolved.position);
      assert.equal(evaluated.score,0);
      assert.equal(evaluated.terminal,true);
      assert.equal(evaluated.draw,true);
    }
  }
});

test('disconnect grace and a player reconnection retain the committed analysis revision',async()=>{
  const h=await serverFixture(),black=h.connect('black'),room=h.create(black,false);
  const white=h.join(h.connect('white'),room,true),spectator=h.join(h.connect('watcher'),room,false);
  const committed=clone(spectator.lastState().analysis.position),revision=room.analysisRevision;
  black.receive(Rules.actions(room.state).find(action=>action.t==='move'));
  black.close();white.close();
  assert.equal(h.rooms.get(room.code),room,'a transient disconnect does not immediately destroy the room');
  assert.equal(h.scheduledTimeouts.length,1);
  assert.equal(h.scheduledTimeouts[0].delay,15000);
  const reconnected=h.connect('black');
  assert.equal(reconnected._conn.roomCode,room.code);
  assert.equal(room.seats[0].connected,true);
  assert.equal(room.disbandTimer,null);
  assert.equal(room.analysisRevision,revision);
  assertDenied(reconnected);
  assert.deepEqual(spectator.lastState().analysis.position,committed);
});
