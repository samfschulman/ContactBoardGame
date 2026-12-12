'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const G=require('../game'),R=require('../engine/rules'),N=require('../public/notation');
const piece=(id,type,r,c,owner=0,facing=0)=>({id,type,r,c,owner,facing,removed:false});
const position=pieces=>({...G.freshState(),pieces,budget:G.budgetFor(false),firstTurn:[false,false]});

test('notation coordinates put a1 on White home and support all thirteen ranks',()=>{
  assert.equal(N.coordinate(12,0),'a1');assert.equal(N.coordinate(0,8),'i13');
  assert.equal(N.coordinate(1,0),'a12');assert.equal(N.coordinate(6,4),'e7');
  assert.throws(()=>N.coordinate(13,0));assert.throws(()=>N.coordinate(0,-1));
});

test('all piece letters and attack x use the same fixed coordinates',()=>{
  for(const[type,letter]of Object.entries(N.LETTERS)){
    const s=position([piece(1,type,6,3)]);
    assert.equal(N.formatAction(s,{t:'move',id:1,r:5,c:3}),letter+'d8');
  }
  const s=position([piece(1,'lancer',6,3,0,0),piece(2,'kicker',5,3,1,1)]);
  assert.equal(N.formatAction(s,{t:'attack',id:1,r:5,c:3}),'Lxd8');
});

test('ambiguity uses source file, source rank, or both following chess rules',()=>{
  let s=position([piece(1,'kicker',6,2),piece(2,'kicker',6,4)]);
  assert.equal(N.formatAction(s,{t:'move',id:1,r:6,c:3}),'Kcd7');
  s=position([piece(1,'kicker',6,3),piece(2,'kicker',4,3)]);
  assert.equal(N.formatAction(s,{t:'move',id:1,r:5,c:3}),'K7d8');
  s=position([piece(1,'kicker',6,2),piece(2,'kicker',4,2),piece(3,'kicker',6,4)]);
  assert.equal(N.formatAction(s,{t:'move',id:1,r:5,c:3}),'Kc7d8');
});

test('spent movements, other colors and blocked routes do not cause false ambiguity',()=>{
  const s=position([piece(1,'kicker',6,2),piece(2,'kicker',6,4),piece(3,'kicker',5,3,1)]);
  s.moved=[2];
  assert.equal(N.formatAction(s,{t:'move',id:1,r:6,c:3}),'Kd7');
  const blocked=position([piece(1,'kicker',6,2),piece(2,'kicker',4,3),piece(3,'crusher',5,3,1)]);
  assert.equal(N.formatAction(blocked,{t:'move',id:1,r:6,c:3}),'Kd7');
});

test('capture ambiguity includes only attackers with the required shield direction',()=>{
  const s=position([piece(1,'kicker',6,2,0,1),piece(2,'kicker',6,4,0,3),piece(3,'sprinter',6,3,1,0)]);
  assert.equal(N.formatAction(s,{t:'attack',id:1,r:6,c:3}),'Kcxd7');
  s.pieces[1].facing=0;
  assert.equal(N.formatAction(s,{t:'attack',id:1,r:6,c:3}),'Kxd7');
});

test('rotation arrows are relative to the current facing, including wraparound',()=>{
  const s=position([piece(1,'crusher',8,4,0,0)]);
  assert.equal(N.formatAction(s,{t:'rotate',id:1,dir:3}),'Ce5<');
  assert.equal(N.formatAction(s,{t:'rotate',id:1,dir:1}),'Ce5>');
  assert.equal(N.formatAction(s,{t:'rotate',id:1,dir:2}),'Ce5V');
  s.pieces[0].facing=3;
  assert.equal(N.formatAction(s,{t:'rotate',id:1,dir:0}),'Ce5>');
});

test('whole lines follow capture relocation, rotation, budgets and turn changes without mutation',()=>{
  const s=position([piece(1,'kicker',6,3,0,1),piece(2,'sprinter',6,4,1,0),piece(3,'blocker',8,7,1,0)]);
  const before=JSON.stringify(s);
  const pv=[{player:0,actions:[{t:'attack',id:1,r:6,c:4},{t:'move',id:1,r:5,c:4},{t:'rotate',id:1,dir:0},{t:'endTurn'}]},
    {player:1,actions:[{t:'move',id:3,r:7,c:7},{t:'endTurn'}]}];
  assert.deepEqual(N.formatLine(pv,s),[{player:0,text:'Kxe7 · Ke8 · Ke8< · End turn'},{player:1,text:'Bh6 · End turn'}]);
  assert.equal(N.formatTurn(s,pv[0].actions),'Kxe7 · Ke8 · Ke8< · End turn');
  assert.equal(JSON.stringify(s),before);
});

test('browser globals and Node notation agree',()=>{
  const context=vm.createContext({});
  for(const file of ['game.js','engine/rules.js','public/notation.js'])vm.runInContext(fs.readFileSync(path.join(__dirname,'..',file),'utf8'),context);
  const s=position([piece(1,'sprinter',8,4)]),a={t:'move',id:1,r:5,c:4};
  assert.equal(context.ContactNotation.formatAction(s,a),N.formatAction(s,a));
});
