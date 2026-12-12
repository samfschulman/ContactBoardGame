'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: sleep } = require('node:timers/promises');
const Game = require('../game');
const Rules = require('../engine/rules');
const Panel = require('../public/analysis-panel');

class FakeClassList {
  constructor() { this.values = new Set(); }
  add(...names) { names.forEach(name => this.values.add(name)); }
  remove(...names) { names.forEach(name => this.values.delete(name)); }
  contains(name) { return this.values.has(name); }
}

class FakeElement {
  constructor(doc) {
    this.ownerDocument = doc;
    this.classList = new FakeClassList();
    this.style = {};
    this.dataset = {};
    this.attributes = {};
    this.children = [];
    this.listeners = {};
    this.nodes = new Map();
    this.textContent = '';
    this.innerHTML = '';
    this.checked = false;
    this.disabled = false;
    this.value = '';
  }
  querySelector(selector) {
    if (!this.nodes.has(selector)) this.nodes.set(selector, new FakeElement(this.ownerDocument));
    return this.nodes.get(selector);
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name]; }
  removeAttribute(name) { delete this.attributes[name]; }
  appendChild(child) { this.children.push(child); return child; }
  replaceChildren(...children) { this.children = children; }
  addEventListener(name, callback) { (this.listeners[name] ||= []).push(callback); }
  dispatch(name) { for (const callback of this.listeners[name] || []) callback({ target:this }); }
}

function fixture(t, overrides = {}) {
  const doc = { createElement: () => new FakeElement(doc) };
  const root = new FakeElement(doc), bar = new FakeElement(doc), workers = [];
  const workerFactory = url => {
    const worker = {
      url, messages:[], terminated:false,
      postMessage(message) { this.messages.push(message); },
      terminate() { this.terminated = true; },
      reply(type, result, requestId = this.messages.at(-1).requestId) {
        this.onmessage({data:{type, result, requestId}});
      }
    };
    workers.push(worker);
    return worker;
  };
  const panel = Panel.create({root, bar, storage:null, debounceMs:0, workerFactory, ...overrides});
  t.after(() => panel.destroy());
  const control = name => root.querySelector('[data-analysis="'+name+'"]');
  return {panel, root, bar, workers, control, black:bar.querySelector('.eval-black'), white:bar.querySelector('.eval-white')};
}

const flush = () => sleep(5);
const clone = value => JSON.parse(JSON.stringify(value));

test('both boards default to 30 seconds and ignore the old engine preference', async t => {
  const saved=new Map([['contact.analysis.engine','classic']]);
  const storage={getItem:key=>saved.get(key),setItem(key,value){saved.set(key,value);}};
  const standalone=fixture(t,{alwaysEnabled:true,storage}), state=Game.freshState();
  standalone.panel.setPosition(state);
  await flush();
  const request=standalone.workers[0].messages[0];
  assert.doesNotMatch(standalone.root.innerHTML,/data-analysis="engine"|Classic/);
  assert.equal(standalone.control('time').value,'30000');
  assert.equal(request.options.timeMs,30000);
  assert.equal(request.engine,undefined);
  assert.deepEqual(request.state,Panel.snapshot(state));

  const room=fixture(t,{allowed:false,storage});
  room.panel.setPosition(state);
  assert.equal(room.control('time').disabled,true);
  room.panel.setAccess(true);
  room.panel.setPosition(state);
  await flush();
  assert.doesNotMatch(room.root.innerHTML,/data-analysis="engine"|Classic/);
  assert.equal(room.control('time').disabled,false);
  assert.equal(room.workers[0].messages[0].options.timeMs,30000);
});

test('a verified odd-depth forced win displays while the game is still in play', async t => {
  const f=fixture(t);
  f.panel.setPosition(Game.freshState());
  await flush();
  f.workers[0].reply('result',{score:99998,completedDepth:3,winningLine:0,winIn:2,forced:true,pv:[]});
  assert.equal(f.control('score').textContent,'Black forced win in 2');
  assert.equal(f.control('status').textContent,'Forced win verified');
  assert.equal(f.bar.getAttribute('aria-valuetext'),'Black forced win in 2 turns');
});

test('always-enabled analysis stays visible despite a saved off preference and cannot overwrite room preferences', async t => {
  const saved=new Map([['contact.analysis.enabled','false']]),writes=[];
  const storage={getItem:key=>saved.get(key),setItem(key,value){writes.push([key,value]);saved.set(key,value);}};
  const f=fixture(t,{alwaysEnabled:true,storage});
  f.panel.setPosition(Game.freshState());
  await flush();
  assert.equal(f.panel.getState().enabled,true);
  assert.equal(f.bar.hidden,false);
  assert.equal(f.root.querySelector('.analysis-toggle').hidden,true);
  assert.equal(f.control('enabled').disabled,true);
  assert.equal(f.workers.length,1);
  f.control('enabled').checked=false;
  f.control('enabled').dispatch('change');
  assert.equal(f.control('enabled').checked,true);
  assert.equal(f.bar.hidden,false);
  assert.deepEqual(writes,[]);
  assert.equal(saved.get('contact.analysis.enabled'),'false');
  // The option controls preference only; a denied room can never bypass access.
  f.panel.setAccess(false);
  assert.equal(f.bar.hidden,true);
  assert.equal(f.workers[0].terminated,true);
});

test('longer thinking options persist up to one minute and set the search time budget', async t => {
  const saved=new Map([['contact.analysis.time','60000']]);
  const storage={getItem:key=>saved.get(key),setItem(key,value){saved.set(key,value);}};
  const f=fixture(t,{storage});
  f.panel.setPosition(Game.freshState());
  await flush();
  assert.deepEqual(Panel.THINK_TIMES,[500,1000,3000,5000,10000,15000,30000,60000]);
  assert.equal(f.control('time').value,'60000');
  assert.equal(f.workers[0].messages[0].options.timeMs,60000);
  assert.equal(f.workers[0].messages[0].options.maxDepth,undefined);
  assert.match(f.root.innerHTML,/<option value="60000">1 min<\/option>/);
  f.control('time').value='15000';f.control('time').dispatch('change');
  await flush();
  assert.equal(f.workers[0].terminated,true);
  assert.equal(f.workers[1].messages[0].options.timeMs,15000);
  assert.equal(saved.get('contact.analysis.time'),'15000');
  f.control('time').value='99999';f.control('time').dispatch('change');
  assert.equal(f.panel.getState().timeMs,15000);
  assert.equal(f.control('time').value,'15000');
});

test('snapshot/key excludes clocks and chat, but includes remaining actions and moved pieces', () => {
  const state = Game.freshState();
  const before = clone(state);
  const key = Panel.positionKey(state);
  assert.equal(Panel.positionKey({...state, clocks:{times:[9000,8000]}, chatHistory:[{text:'hello'}], players:[{displayName:'A'}]}), key);
  assert.notEqual(Panel.positionKey({...state, budget:{...state.budget, moves:0}}), key);
  assert.notEqual(Panel.positionKey({...state, moved:[state.pieces[0].id]}), key);
  assert.notEqual(Panel.positionKey({...state, turn:1-state.turn}), key);
  assert.notEqual(Panel.positionKey({...state, firstTurn:[false,false]}), key);
  assert.deepEqual(state, before);
});

test('a finished worker is reused while stale results stay isolated and active searches are canceled', async t => {
  const f = fixture(t), initial = Game.freshState();
  f.panel.setPosition(initial, {flipped:false});
  await flush();
  assert.equal(f.workers.length, 1);
  const first = f.workers[0], firstId = first.messages[0].requestId;
  first.reply('result', {score:40, completedDepth:2, pv:[]});
  assert.equal(f.control('score').textContent, '-4.0');
  const action = Rules.actions(initial).find(a => a.t === 'move');
  const moved = Rules.applyAction(Rules.applyAction(initial, action), {t:'endTurn'});
  f.panel.setPosition(moved, {flipped:false});
  assert.equal(first.terminated, false);
  first.reply('result', {score:900, pv:[]});
  assert.equal(f.control('score').textContent, '…');
  assert.equal(f.bar.getAttribute('aria-valuenow'), '-4');
  assert.match(f.bar.getAttribute('aria-valuetext'), /^Previous position/);
  assert.equal(f.control('suggestion').textContent, '');
  await flush();
  assert.equal(f.workers.length,1);
  assert.equal(first.messages.length,2);
  assert.equal(first.messages[1].options.prior,undefined);
  first.reply('result', {score:800, pv:[]}, firstId);
  assert.equal(f.control('score').textContent, '…');
  first.reply('progress', {score:-30, completedDepth:2, pv:[]});
  assert.equal(f.control('score').textContent, '+3.0');
  f.panel.setPosition(initial, {flipped:false});
  assert.equal(first.terminated, true);
  first.reply('result', {score:700, pv:[]});
  await flush();
  assert.equal(f.workers.length, 2);
  assert.equal(f.control('score').textContent, '…');
  f.workers[1].reply('result', {score:10, completedDepth:2, pv:[]});
  assert.equal(f.control('score').textContent, '-1.0');
});

test('clock/chat-only updates preserve the running search and score', async t => {
  const f = fixture(t), state = Game.freshState();
  f.panel.setPosition(state, {flipped:false});
  await flush();
  const worker = f.workers[0], id = f.panel.getState().requestId;
  worker.reply('progress', {score:25, depth:2, pv:[]});
  f.panel.setPosition({...clone(state), clocks:{times:[5000,4000]}, chatHistory:[{text:'hello'}], spectators:[{displayName:'B'}]}, {flipped:false});
  await flush();
  assert.equal(f.workers.length, 1);
  assert.equal(worker.terminated, false);
  assert.equal(f.panel.getState().requestId, id);
  assert.equal(f.control('score').textContent, '-2.5');
});

test('flipping keeps White-positive scores, fixed notation, and the running search', async t => {
  const f = fixture(t), state = Game.freshState(), piece = state.pieces[0];
  const pv = [{player:0, actions:[{t:'move',id:piece.id,r:3,c:1},{t:'rotate',id:piece.id,dir:1}]}];
  f.panel.setPosition(state, {flipped:false});
  await flush();
  f.workers[0].reply('result', {score:40, completedDepth:2, pv});
  assert.equal(f.control('suggestion').textContent, 'Suggested: Kb10 · Rotate Kb10<');
  assert.equal(f.bar.getAttribute('aria-valuenow'), '-4');
  assert.equal(f.bar.getAttribute('aria-valuetext'), 'Black favored');
  assert.match(f.root.innerHTML,/Positive favors White/);
  assert.ok(+f.black.style.flexGrow > +f.white.style.flexGrow);
  const share = f.black.style.flexGrow;
  f.panel.setPosition(state, {flipped:true});
  await flush();
  assert.equal(f.workers.length, 1);
  assert.equal(f.workers[0].terminated, false);
  assert.equal(f.control('suggestion').textContent, 'Suggested: Kb10 · Rotate Kb10<');
  assert.equal(f.control('score').textContent, '-4.0');
  assert.equal(f.bar.getAttribute('aria-valuenow'), '-4');
  assert.equal(f.black.style.flexGrow, share);
  assert.equal(f.bar.dataset.flipped, 'true');
  f.workers[0].reply('result', {score:-40, completedDepth:2, pv});
  assert.equal(f.control('score').textContent, '+4.0');
  assert.equal(f.bar.getAttribute('aria-valuenow'), '4');
  assert.equal(f.bar.getAttribute('aria-valuetext'), 'White favored');
  assert.ok(+f.white.style.flexGrow > +f.black.style.flexGrow);
});

test('the opening suggestion rejects a line with two movements', async t => {
  const f=fixture(t),state=Game.freshState();
  const moves=Rules.actions(state).filter(action=>action.t==='move');
  const first=moves[0],second=moves.find(action=>action.id!==first.id),end={t:'endTurn'};
  f.panel.setPosition(state);
  await flush();
  const worker=f.workers[0];
  worker.reply('progress',{score:8,completedDepth:2,pv:[{player:0,actions:[first,second,end]}]});
  assert.equal(f.control('suggestion').textContent,'');
  assert.equal(f.control('line').children.length,0);
  worker.reply('result',{score:8,completedDepth:2,pv:[{player:0,actions:[first,end]}]});
  assert.match(f.control('suggestion').textContent,/Suggested:.*End turn/);
});

test('disable cancels analysis, stale callbacks stay ignored, and re-enable starts fresh', async t => {
  const f = fixture(t), state = Game.freshState();
  f.panel.setPosition(state);
  await flush();
  const first = f.workers[0];
  f.control('enabled').checked = false;
  f.control('enabled').dispatch('change');
  assert.equal(first.terminated, true);
  assert.equal(f.control('status').textContent, 'Analysis off');
  assert.equal(f.control('time').disabled, true);
  assert.equal(f.bar.dataset.disabled, 'true');
  assert.equal(f.root.hidden, false, 'the permitted viewer keeps the toggle');
  assert.equal(f.bar.hidden, true, 'off hides the actual bar');
  assert.equal(f.control('content').hidden, true);
  assert.equal(f.control('score').hidden, true);
  assert.equal(f.control('suggestion').hidden, true);
  assert.equal(f.control('details').hidden, true);
  first.reply('result', {score:999, pv:[]});
  assert.equal(f.control('score').textContent, '—');
  f.control('enabled').checked = true;
  f.control('enabled').dispatch('change');
  await flush();
  assert.equal(f.workers.length, 2);
  assert.equal(f.control('time').disabled, false);
  assert.equal(f.bar.dataset.disabled, 'false');
  assert.equal(f.bar.hidden, false);
  assert.equal(f.control('content').hidden, false);
  f.workers[1].reply('result', {score:20, completedDepth:2, pv:[]});
  assert.equal(f.control('score').textContent, '-2.0');
});

test('terminal Black winner zero is recognized without starting a worker', async t => {
  const f = fixture(t), state = Game.freshState();
  state.over = true; state.winner = 0;
  f.panel.setPosition(state);
  await flush();
  assert.equal(f.workers.length, 0);
  assert.equal(f.control('score').textContent, 'Black wins');
  assert.equal(f.control('status').textContent, 'Game over');
  assert.equal(f.black.style.flexGrow, '1');
  assert.equal(f.white.style.flexGrow, '0');
  assert.equal(f.bar.getAttribute('aria-valuetext'), 'Black wins');
  assert.equal(f.bar.getAttribute('aria-valuenow'), '-20');
});

test('a future selective winning line is not displayed as an already-finished game', async t => {
  const f = fixture(t);
  f.panel.setPosition(Game.freshState());
  await flush();
  f.workers[0].reply('result', {score:99998, winningLine:0, winIn:2, completedDepth:4, pv:[]});
  assert.equal(f.control('score').textContent, 'Black winning line in 2');
  assert.equal(f.control('status').textContent, '4 turns searched');
  assert.equal(f.bar.getAttribute('aria-valuetext'), 'Black winning line in 2 turns');
  assert.ok(+f.black.style.flexGrow < 1);
  assert.ok(+f.black.style.flexGrow > 0.9);
});

test('an agreed draw cancels search, ignores stale results and displays a neutral bar', async t => {
  const f = fixture(t), state = Game.freshState();
  f.panel.setPosition(state);
  await flush();
  const worker = f.workers[0];
  worker.reply('result', {score:80, completedDepth:2, pv:[]});
  const drawn = {...state, over:true, draw:true, winner:null};
  assert.notEqual(Panel.positionKey(drawn), Panel.positionKey({...drawn, draw:false}));
  f.panel.setPosition(drawn);
  assert.equal(worker.terminated, true);
  worker.reply('result', {score:100000, winningLine:0, pv:[]});
  await flush();
  assert.equal(f.workers.length, 1);
  assert.equal(f.control('score').textContent, 'Draw');
  assert.equal(f.control('status').textContent, 'Game over');
  assert.equal(f.control('suggestion').textContent, '');
  assert.equal(f.black.style.flexGrow, '0.5');
  assert.equal(f.white.style.flexGrow, '0.5');
  assert.equal(f.bar.getAttribute('aria-valuenow'), '0');
  assert.equal(f.bar.getAttribute('aria-valuetext'), 'Draw');
});

test('PV notation tracks an attack relocation, fresh movement, rotation, and later turns without mutating the board', () => {
  const state = {...Game.freshState(),pieces:[
    {id:0,owner:0,type:'kicker',r:4,c:3,facing:1,removed:false},
    {id:1,owner:1,type:'kicker',r:4,c:4,facing:0,removed:false},
    {id:2,owner:1,type:'kicker',r:1,c:8,facing:2,removed:false}
  ]};
  const before = clone(state);
  const pv = [
    {player:0,actions:[{t:'attack',id:0,r:4,c:4},{t:'move',id:0,r:6,c:4},{t:'rotate',id:0,dir:0},{t:'endTurn'}]},
    {player:1,actions:[{t:'move',id:2,r:3,c:8},{t:'endTurn'}]},
    {player:0,actions:[{t:'move',id:0,r:6,c:5},{t:'endTurn'}]}
  ];
  assert.deepEqual(Panel.formatLine(pv,state,false), [
    {player:0,text:'Kxe9 · Ke7 · Ke7< · End turn'},
    {player:1,text:'Ki10 · End turn'},
    {player:0,text:'Kf7 · End turn'}
  ]);
  assert.deepEqual(state,before);
});

test('worker errors retain the last searched score and old errors do not poison a new search', async t => {
  const f = fixture(t), initial = Game.freshState();
  f.panel.setPosition(initial);
  await flush();
  const first=f.workers[0];
  first.reply('progress',{score:20,depth:2,pv:[]});
  first.onerror(new Error('worker failed'));
  assert.equal(first.terminated,true);
  assert.equal(f.control('score').textContent,'-2.0');
  assert.equal(f.control('status').textContent,'Analysis unavailable');
  assert.equal(f.control('status').classList.contains('analysis-error'),true);
  f.panel.setPosition(initial,{hold:true});
  assert.equal(f.control('status').textContent,'Analysis unavailable');
  const moved=Rules.applyAction(initial,Rules.actions(initial).find(a=>a.t==='move'));
  f.panel.setPosition(moved);
  await flush();
  first.onerror(new Error('late failure'));
  assert.equal(f.control('status').textContent,'Previous position · analyzing…');
  const second=f.workers[1];
  second.onmessage({data:{type:'error',requestId:second.messages[0].requestId,error:'Search failed safely'}});
  assert.equal(f.control('status').textContent,'Search failed safely');
  assert.equal(second.terminated,true);
  second.reply('result',{score:-10,completedDepth:2,pv:[]});
  assert.equal(f.control('status').classList.contains('analysis-error'),true);
  f.panel.setPosition(Rules.applyAction(moved,{t:'endTurn'}));
  await flush();
  f.workers[2].reply('result',{score:-10,completedDepth:2,pv:[]});
  assert.equal(f.control('status').classList.contains('analysis-error'),false);
});

test('a one-sided search leaves the bar pending unless the current player can win immediately', async t => {
  const f=fixture(t);
  f.panel.setPosition(Game.freshState());
  await flush();
  const worker=f.workers[0];
  worker.reply('progress',{score:80,completedDepth:1,bestTurn:[{t:'endTurn'}]});
  assert.equal(f.control('score').textContent,'…');
  assert.equal(f.bar.getAttribute('aria-valuenow'),undefined);
  assert.equal(f.bar.getAttribute('aria-valuetext'),'Evaluation pending');
  assert.equal(f.black.style.visibility,'hidden');
  assert.equal(f.control('suggestion').textContent,'');
  worker.reply('result',{score:0,completedDepth:0,bestTurn:[{t:'endTurn'}]});
  assert.equal(f.control('score').textContent,'—');
  assert.equal(f.control('status').textContent,'Reply search incomplete');
  assert.equal(f.control('suggestion').textContent,'');
  worker.reply('result',{score:100000,completedDepth:1,winningLine:0,winIn:1});
  assert.equal(f.control('score').textContent,'Black winning line in 1');
});

test('a partial turn holds the displayed score and suggestion without restarting analysis', async t => {
  const f=fixture(t), state=Game.freshState();
  f.panel.setPosition(state);
  await flush();
  const worker=f.workers[0];
  const move=Rules.actions(state).find(a=>a.t==='move');
  worker.reply('progress',{score:20,completedDepth:2,bestTurn:[move,{t:'endTurn'}]});
  const suggestion=f.control('suggestion').textContent;
  f.panel.setPosition(state,{hold:true});
  worker.reply('progress',{score:-30,completedDepth:4,bestTurn:[{t:'endTurn'}]});
  await flush();
  assert.equal(f.control('score').textContent,'-2.0');
  assert.equal(f.control('suggestion').textContent,suggestion);
  assert.match(f.control('status').textContent,/updates after End Turn/);
  assert.equal(f.workers.length,1);
  assert.equal(worker.terminated,false);

  f.panel.setPosition(state,{hold:false});
  assert.equal(f.control('score').textContent,'+3.0');
  f.panel.setPosition(state,{hold:true});
  worker.reply('result',{score:50,completedDepth:6,pv:[]});
  const next=Rules.applyAction(Rules.applyAction(state,move),{t:'endTurn'});
  f.panel.setPosition(next,{hold:false});
  assert.equal(worker.terminated,false);
  assert.equal(f.control('score').textContent,'…');
  await flush();
  assert.deepEqual(worker.messages[1].state,Panel.snapshot(next));
});

test('a transposed suggested turn preserves its reply until fresh comparable analysis arrives', async t => {
  const f=fixture(t), start=Game.freshState(), end={t:'endTurn'};
  const move=Rules.actions(start).find(action=>action.t==='move');
  const rotate=Rules.actions(start).find(action=>action.t==='rotate');
  const next=[rotate,move,end].reduce((state,action)=>Rules.applyAction(state,action),start);
  const whiteMove=Rules.actions(next).find(action=>action.t==='move');
  const pv=[{player:0,actions:[move,rotate,end]}, {player:1,actions:[whiteMove,end]}, {player:0,actions:[end]}, {player:1,actions:[end]}];
  f.panel.setPosition(start);
  await flush();
  const worker=f.workers[0];
  worker.reply('result',{score:-5,completedDepth:4,pv});
  const blackShare=f.black.style.flexGrow;
  f.panel.setPosition(next);
  assert.equal(f.control('score').textContent,'+0.5');
  assert.equal(f.black.style.flexGrow,blackShare);
  assert.match(f.control('status').textContent,/From suggested line · 3 turns remaining/);
  assert.equal(f.control('line').children[0].textContent.startsWith('White: '),true);
  await flush();
  assert.deepEqual(worker.messages[1].options.prior,{key:Rules.stateKey(next),score:-5,depth:3,pv:pv.slice(1)});
  worker.reply('progress',{score:30,completedDepth:2,pv:pv.slice(1)});
  assert.equal(f.control('score').textContent,'+0.5');
  worker.reply('result',{score:30,completedDepth:2,pv:pv.slice(1)});
  assert.equal(f.control('score').textContent,'+0.5');
  assert.equal(f.control('status').textContent,'From suggested line · 3 turns remaining');

  const afterReply=[whiteMove,end].reduce((state,action)=>Rules.applyAction(state,action),next);
  f.panel.setPosition(afterReply);
  assert.equal(f.control('score').textContent,'+0.5');
  await flush();
  assert.deepEqual(worker.messages[2].options.prior,{key:Rules.stateKey(afterReply),score:-5,depth:2,pv:pv.slice(2)});
  worker.reply('progress',{score:12,completedDepth:3,pv:pv.slice(2)});
  assert.equal(f.control('score').textContent,'-1.2');
  assert.equal(f.control('status').textContent,'3 turns searched · thinking…');
  worker.reply('result',{score:12,completedDepth:3,pv:pv.slice(2)});
  assert.equal(f.control('score').textContent,'-1.2');
  assert.equal(f.control('status').textContent,'3 turns searched');
});

test('an invalid reply is not carried and verified wins bypass inherited score and depth limits', async t => {
  const invalid=fixture(t), valid=fixture(t);
  const start=Game.freshState(), end={t:'endTurn'}, next=Rules.applyAction(start,end);
  invalid.panel.setPosition(start);
  valid.panel.setPosition(start);
  await flush();
  const first={player:0,actions:[end]};
  invalid.workers[0].reply('result',{score:6,completedDepth:2,pv:[first,{player:1,actions:[end,end]}]});
  valid.workers[0].reply('result',{score:6,completedDepth:2,pv:[first,{player:1,actions:[end]}]});
  invalid.panel.setPosition(next);
  valid.panel.setPosition(next);
  assert.match(invalid.control('status').textContent,/^Previous position/);
  assert.equal(invalid.control('suggestion').textContent,'');
  assert.equal(valid.control('score').textContent,'-0.6');
  await flush();
  assert.equal(invalid.workers[0].messages[1].options.prior,undefined);
  const worker=valid.workers[0];
  assert.equal(worker.messages[1].options.prior.depth,1);
  worker.reply('progress',{score:-99998,completedDepth:3,winningLine:1,winIn:2,forced:true,pv:[]});
  assert.equal(valid.control('score').textContent,'White forced win in 2');
  worker.reply('result',{score:20,completedDepth:4,pv:[]});
  assert.equal(valid.control('score').textContent,'White forced win in 2');
  assert.equal(valid.control('status').textContent,'Forced win verified');
});

test('the first search result waits while an unfinished turn is on the board', async t => {
  const f=fixture(t), state=Game.freshState();
  f.panel.setPosition(state);
  await flush();
  f.panel.setPosition(state,{hold:true});
  f.workers[0].reply('result',{score:12,completedDepth:2,pv:[]});
  assert.equal(f.control('score').textContent,'…');
  assert.equal(f.bar.getAttribute('aria-valuetext'),'Evaluation pending');
  assert.match(f.control('status').textContent,/updates after End Turn/);
  f.panel.setPosition(state,{hold:false});
  assert.equal(f.control('score').textContent,'-1.2');
  assert.equal(f.control('status').textContent,'2 turns searched');
});

test('worker creation failure and clearing the position are handled without throwing', async t => {
  const f=fixture(t,{workerFactory(){throw new Error('Workers disabled');}});
  f.panel.setPosition(Game.freshState());
  await flush();
  assert.equal(f.control('status').textContent,'Analysis unavailable');
  f.panel.setPosition(null);
  assert.equal(f.control('status').textContent,'Waiting for a position');
  assert.equal(f.control('score').textContent,'—');
});

test('revoking access cancels the worker, erases evaluation data, and ignores late callbacks', async t => {
  const f=fixture(t), state=Game.freshState(), piece=state.pieces[0];
  f.panel.setPosition(state);
  await flush();
  const worker=f.workers[0];
  worker.reply('result',{score:85,depth:2,pv:[{player:0,actions:[{t:'move',id:piece.id,r:3,c:1}]}]});
  assert.ok(f.control('suggestion').textContent.includes('Kb10'));
  assert.equal(f.control('line').children.length,1);
  f.panel.setAccess(false);
  assert.equal(worker.terminated,true);
  assert.equal(f.panel.getState().allowed,false);
  assert.equal(f.panel.getState().key,null);
  assert.equal(f.panel.getState().result,null);
  assert.equal(f.control('line').children.length,0);
  assert.equal(f.control('suggestion').textContent,'');
  assert.equal(f.control('score').textContent,'—');
  assert.equal(f.control('score').title,'');
  assert.equal(f.bar.getAttribute('aria-valuenow'),'0');
  assert.equal(f.root.hidden,true);
  assert.equal(f.bar.hidden,true);
  assert.equal(f.control('enabled').disabled,true);
  assert.equal(f.control('time').disabled,true);
  worker.reply('result',{score:100000,winningLine:0,pv:[{player:0,actions:[]}]});
  worker.onerror(new Error('late denied error'));
  assert.equal(f.panel.getState().result,null);
  assert.equal(f.control('score').textContent,'—');
  assert.equal(f.control('line').children.length,0);
  assert.equal(f.root.hidden,true);
  assert.equal(f.bar.hidden,true);
});

test('an initially denied panel ignores board data and cannot be unlocked by stored or programmatic preferences', async t => {
  const saved=new Map([['contact.analysis.enabled','true'],['contact.analysis.time','1000']]), writes=[];
  const storage={getItem:name=>saved.get(name),setItem(name,value){writes.push([name,value]);saved.set(name,value);}};
  const f=fixture(t,{allowed:false,storage});
  assert.equal(f.panel.getState().allowed,false);
  assert.equal(f.panel.getState().enabled,true,'user preference and access are independent');
  assert.equal(f.root.hidden,true);
  assert.equal(f.bar.hidden,true);
  const rejected={get pieces(){throw new Error('A denied board must not even be read');}};
  assert.doesNotThrow(()=>f.panel.setPosition(rejected,{flipped:true}));
  f.control('enabled').checked=true;
  f.control('enabled').dispatch('change');
  f.control('time').value='5000';
  f.control('time').dispatch('change');
  saved.set('contact.analysis.enabled','true');
  saved.set('contact.analysis.time','5000');
  await flush();
  assert.equal(f.workers.length,0);
  assert.equal(f.panel.getState().allowed,false);
  assert.equal(f.panel.getState().key,null);
  assert.equal(f.panel.getState().result,null);
  assert.equal(f.panel.getState().timeMs,1000);
  assert.deepEqual(writes,[],'denied preference events do not change persisted settings');
  assert.equal(f.control('time').value,'1000');
  assert.equal(f.root.hidden,true);
  assert.equal(f.bar.hidden,true);
});

test('access revocation cancels a pending debounce and regrant never resurrects the old position', async t => {
  const f=fixture(t,{debounceMs:15}), initial=Game.freshState();
  f.panel.setPosition(initial);
  f.panel.setAccess(false);
  await sleep(25);
  assert.equal(f.workers.length,0);
  f.panel.setPosition({...initial,over:true,winner:0});
  f.panel.setAccess(true);
  await sleep(25);
  assert.equal(f.workers.length,0);
  assert.equal(f.panel.getState().key,null);
  assert.equal(f.panel.getState().result,null);
  assert.equal(f.control('score').textContent,'—');
  assert.equal(f.control('status').textContent,'Waiting for a position');
  assert.equal(f.root.hidden,false);
  assert.equal(f.bar.hidden,false);
  const moved=Rules.applyAction(initial,Rules.actions(initial).find(a=>a.t==='move'));
  f.panel.setPosition(moved);
  await sleep(25);
  assert.equal(f.workers.length,1);
  assert.deepEqual(f.workers[0].messages[0].state,Panel.snapshot(moved));
});

test('repeated permission updates do not restart an allowed search', async t => {
  const f=fixture(t);
  f.panel.setPosition(Game.freshState());
  await flush();
  const id=f.panel.getState().requestId;
  f.panel.setAccess(true);
  f.panel.setAccess(true);
  await flush();
  assert.equal(f.workers.length,1);
  assert.equal(f.workers[0].terminated,false);
  assert.equal(f.panel.getState().requestId,id);
  f.panel.setAccess(false);
  const deniedId=f.panel.getState().requestId;
  f.panel.setAccess(false);
  assert.equal(f.panel.getState().requestId,deniedId);
  assert.equal(f.root.hidden,true);
  assert.equal(f.bar.hidden,true);
});

test('terminal positions do not reveal an evaluation while access or the viewer toggle is off', async t => {
  const f=fixture(t,{allowed:false}), state=Game.freshState();
  state.over=true;state.winner=0;
  f.panel.setPosition(state);
  await flush();
  assert.equal(f.workers.length,0);
  assert.equal(f.control('score').textContent,'—');
  assert.equal(f.root.hidden,true);
  assert.equal(f.bar.hidden,true);
  f.panel.setAccess(true);
  f.control('enabled').checked=false;
  f.control('enabled').dispatch('change');
  f.panel.setPosition(state);
  await flush();
  assert.equal(f.workers.length,0);
  assert.equal(f.control('score').textContent,'—');
  assert.equal(f.control('score').hidden,true);
  assert.equal(f.control('content').hidden,true);
  assert.equal(f.bar.hidden,true);
  f.control('enabled').checked=true;
  f.control('enabled').dispatch('change');
  assert.equal(f.control('score').textContent,'Black wins');
  assert.equal(f.bar.hidden,false);
  assert.equal(f.bar.getAttribute('aria-valuetext'),'Black wins');
  assert.equal(f.workers.length,0);
});

test('re-enabling permitted analysis uses the latest supplied committed snapshot', async t => {
  const f=fixture(t), initial=Game.freshState();
  f.panel.setPosition(initial);
  await flush();
  f.control('enabled').checked=false;
  f.control('enabled').dispatch('change');
  const moved=Rules.applyAction(initial,Rules.actions(initial).find(a=>a.t==='move'));
  const committed=Rules.applyAction(moved,{t:'endTurn'});
  f.panel.setPosition(committed,{flipped:true});
  await flush();
  assert.equal(f.workers.length,1);
  assert.equal(f.workers[0].terminated,true);
  assert.equal(f.bar.hidden,true);
  f.control('enabled').checked=true;
  f.control('enabled').dispatch('change');
  await flush();
  assert.equal(f.workers.length,2);
  assert.deepEqual(f.workers[1].messages[0].state,Panel.snapshot(committed));
  assert.equal(f.workers[1].messages[0].state.turn,1);
  assert.equal(f.bar.dataset.flipped,'true');
  assert.equal(f.bar.hidden,false);
});
