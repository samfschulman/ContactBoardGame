'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Game = require('../game');
const Rules = require('../engine/rules');
const { createServer } = require('../scripts/analysis-preview');

test('standalone preview serves its browser engine and setups without authentication', async t => {
  const server = createServer();
  await new Promise((resolve,reject) => {
    server.once('error',reject);
    server.listen(0,'127.0.0.1',resolve);
  });
  t.after(() => new Promise((resolve,reject) => server.close(error => error ? reject(error) : resolve())));
  const base = 'http://127.0.0.1:'+server.address().port;
  const get = route => fetch(base+route);

  await t.test('preview and app serve the same analysis editor with its browser dependencies', async () => {
    const response=await get('/');
    assert.equal(response.status,200);
    assert.match(response.headers.get('content-type'),/^text\/html/);
    const html=await response.text();
    for(const value of ['id="board-','/analysis-board.css','/analysis-board.js','/analysis-board-state.js','/notation.js','/analysis-panel.css','/analysis-panel.js','/analysis/game.js','/analysis/rules.js']) assert.ok(html.includes(value),value);
    assert.match(html,/experimental|not a winning percentage/);
    assert.equal(await(await get('/analysis-board.html')).text(),html);
    const main=await(await get('/index.html')).text();
    assert.match(main,/class="lobbyActions"[^]*?id="createBtn"[^]*?id="analysisBoardBtn"[^]*?href="\/analysis-board.html"/);
    const landing=await(await get('/landing.html')).text();
    assert.match(landing,/href="\/analysis-board.html">Start Analysis Board/);
    const scripts=[...main.matchAll(/<script src="([^"]+)"/g)].map(match=>match[1]);
    assert.ok(scripts.indexOf('/notation.js')<scripts.indexOf('/analysis-panel.js'));
  });

  const assets=[
    ['/analysis-panel.js','text/javascript'],
    ['/analysis-panel.css','text/css'],
    ['/analysis-worker.js','text/javascript'],
    ['/notation.js','text/javascript'],
    ['/analysis-board-state.js','text/javascript'],
    ['/analysis-board.js','text/javascript'],
    ['/analysis-board.css','text/css'],
    ['/analysis/game.js','text/javascript'],
    ['/analysis/rules.js','text/javascript'],
    ['/analysis/evaluate.js','text/javascript'],
    ['/analysis/search.js','text/javascript'],
    ['/analysis/neural.js','text/javascript'],
    ['/analysis/tactics.js','text/javascript'],
    ['/analysis/learned-bot.js','text/javascript'],
    ['/contact-model.json','application/json'],
    ['/pieces/lancer_black.png','image/png'],
    ['/pieces/sprinter_white.png','image/png']
  ];
  const sources={};
  for(const [route,type] of assets) await t.test('asset '+route, async () => {
    const response=await get(route);
    assert.equal(response.status,200,route);
    assert.ok(response.headers.get('content-type').startsWith(type),route+' MIME');
    assert.equal(response.headers.get('x-content-type-options'),'nosniff');
    assert.equal(response.headers.get('cache-control'),'no-store');
    const data=new Uint8Array(await response.arrayBuffer());
    assert.ok(data.length>0,route+' has content');
    if(type==='text/javascript') sources[route]=new TextDecoder().decode(data);
    if(type==='image/png') assert.deepEqual([...data.slice(0,8)],[137,80,78,71,13,10,26,10]);
  });

  await t.test('the exact served engine scripts load through browser globals', () => {
    const context=vm.createContext({performance:{now:()=>0}});
    for(const route of ['/analysis/game.js','/analysis/rules.js','/analysis/evaluate.js','/analysis/search.js']) vm.runInContext(sources[route],context,{filename:route});
    assert.equal(typeof context.ContactGame.freshState,'function');
    assert.equal(typeof context.ContactRules.actions,'function');
    assert.equal(typeof context.ContactEvaluation.evaluate,'function');
    assert.equal(typeof context.ContactEngine.analyze,'function');
    for(const route of ['/notation.js','/analysis-board-state.js','/analysis-panel.js'])vm.runInContext(sources[route],context,{filename:route});
    assert.equal(context.ContactNotation.coordinate(Game.ROWS-1,0),'a1');
    assert.equal(context.ContactNotation.coordinate(0,Game.COLS-1),'i13');
    assert.equal(context.ContactAnalysisBoardState.presets().length,5);
    assert.equal(typeof context.ContactAnalysisPanel.create,'function');
    const state=context.ContactGame.freshState();
    const result=context.ContactEvaluation.evaluate(state);
    assert.ok(Number.isFinite(result.score));
    assert.ok(context.ContactRules.actions(state).length>0);
    for(const dependency of ['/analysis/game.js','/analysis/rules.js','/analysis/evaluate.js','/analysis/search.js']) assert.ok(sources['/analysis-worker.js'].includes(dependency));
  });

  await t.test('the served worker reports the winner and distance for a winning reply', async () => {
    const messages=[];
    const context=vm.createContext({
      performance:{now:()=>0},
      self:{postMessage:message=>messages.push(message)},
      importScripts:(...routes)=>{
        for(const route of routes) vm.runInContext(sources[route],context,{filename:route});
      },
    });
    vm.runInContext(sources['/analysis-worker.js'],context);
    const state=Game.freshState({
      objectives:[[5,4]],
      pieces:[
        {owner:0,type:'blocker',r:0,c:0,facing:0},
        {owner:1,type:'kicker',r:6,c:4,facing:0},
      ],
    });
    state.budget={moves:0,rotate:false,attack:false};
    await context.self.onmessage({data:{type:'analyze',requestId:1,state,options:{maxDepth:2}}});
    assert.deepEqual(messages.filter(message=>message.type==='progress').map(message=>message.result.completedDepth),[2]);
    const reply=messages.at(-1);
    assert.equal(reply.type,'result');
    assert.equal(reply.result.winningLine,1);
    assert.equal(reply.result.winIn,1);
    assert.equal(reply.result.score,1-context.ContactEvaluation.WIN_SCORE);
  });

  await t.test('the self-play worker loads the weights and returns a replayable forced line', async () => {
    const messages=[];
    const context=vm.createContext({
      performance:{now:()=>0},
      fetch:get,
      self:{postMessage:message=>messages.push(message)},
      importScripts:(...routes)=>{
        for(const route of routes) vm.runInContext(sources[route],context,{filename:route});
      },
    });
    vm.runInContext(sources['/analysis-worker.js'],context);
    const state=Game.freshState({
      objectives:[[2,2],[2,4],[2,6]],
      pieces:[
        {owner:0,type:'crusher',r:2,c:2},
        {owner:0,type:'blocker',r:2,c:4},
        {owner:0,type:'kicker',r:6,c:6},
        {owner:1,type:'blocker',r:Game.ROWS-1,c:0},
      ],
    });
    state.firstTurn=[false,false];state.budget=Game.budgetFor(false);
    await context.self.onmessage({data:{type:'analyze',requestId:2,engine:'learned',state,options:{timeMs:500,maxDepth:2}}});
    const reply=messages.at(-1);
    assert.equal(reply.type,'result',reply.error);
    assert.equal(reply.result.forced,true);
    assert.equal(reply.result.winIn,2);
    let position=state;
    for(const turn of reply.result.pv){
      assert.equal(turn.player,position.turn);
      for(const action of turn.actions) position=Rules.applyAction(position,action);
    }
    assert.equal(position.winner,0);
  });

  for (const [failure, fetch] of [
    ['missing weights', async () => ({ok:false})],
    ['incompatible weights', async () => ({ok:true,json:async () => ({version:-1})})],
  ]) await t.test('the worker runs Classic when it receives '+failure, async () => {
    const messages=[];
    const context=vm.createContext({
      performance:{now:()=>0}, fetch,
      self:{postMessage:message=>messages.push(message)},
      importScripts:(...routes)=>{
        for(const route of routes) vm.runInContext(sources[route],context,{filename:route});
      },
    });
    vm.runInContext(sources['/analysis-worker.js'],context);
    const state=Game.freshState();
    await context.self.onmessage({data:{type:'analyze',requestId:1,state,options:{maxDepth:2}}});
    const classic=messages.at(-1).result;
    await context.self.onmessage({data:{type:'analyze',requestId:2,engine:'learned',state,options:{maxDepth:2}}});
    const reply=messages.at(-1);
    assert.equal(reply.type,'result',reply.error);
    assert.equal(reply.requestId,2);
    assert.equal(reply.result.engineFallback,true);
    assert.equal(reply.result.score,classic.score);
    assert.deepEqual(reply.result.pv,classic.pv);
  });

  for(const name of ['original','new']) await t.test('setup '+name+' produces the repository layout and a fresh turn budget', async () => {
    const response=await get('/preview/setup?name='+name);
    assert.equal(response.status,200);
    assert.match(response.headers.get('content-type'),/^application\/json/);
    assert.equal(response.headers.get('cache-control'),'no-store');
    const actual=await response.json();
    const setup=JSON.parse(fs.readFileSync(path.join(__dirname,'..',name+'_setup.json'),'utf8'));
    assert.deepEqual(actual,Game.freshState(setup));
    assert.equal(actual.turn,0);
    // The repository's authoritative opening grants an attack as well.
    assert.deepEqual(actual.budget,{moves:1,rotate:true,attack:true});
    assert.equal(actual.pieces.length,24);
  });

  await t.test('unknown, inherited-property setup names and private files are rejected without crashing', async () => {
    for(const name of ['missing','constructor','__proto__','toString']) {
      const response=await get('/preview/setup?name='+encodeURIComponent(name));
      assert.equal(response.status,404,name);
      await response.text();
    }
    for(const route of ['/not-found','/server.js','/auth.js','/..%2fpackage.json','/analysis/unknown.js']) {
      const response=await get(route);
      assert.equal(response.status,404,route);
      await response.text();
    }
    assert.equal((await get('/')).status,200,'server remains available');
  });

  await t.test('unsupported methods and malformed URI encodings have bounded responses', async () => {
    const post=await fetch(base+'/preview/setup?name=original',{method:'POST',body:'{}'});
    assert.equal(post.status,405);
    await post.text();
    const malformed=await get('/bad%ZZ');
    assert.equal(malformed.status,400);
    await malformed.text();
    assert.equal((await get('/preview/setup?name=original')).status,200);
  });
});
