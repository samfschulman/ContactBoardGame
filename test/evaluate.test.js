const test=require('node:test');
const assert=require('node:assert/strict');
const G=require('../game');
const R=require('../engine/rules');
const E=require('../engine/evaluate');
const S=require('../engine/search');
const p=(owner,type,r,c,facing=0)=>({owner,type,r,c,facing});
function fixture(pieces,objectives) {
  return Object.assign(G.freshState({pieces,objectives}),{firstTurn:[false,false],budget:{moves:2,rotate:true,attack:true}});
}

test('exported defaults preserve the established unconfigured evaluation',()=>{
  assert.deepEqual(E.DEFAULT_WEIGHTS,{objectives:48,proximity:5,mobility:0.065,safety:1.45,support:14,material:1});
  assert.deepEqual(E.DEFAULT_PIECE_VALUES,{kicker:7.25,sprinter:8.75,lancer:8.5,blocker:7,crusher:8.25});
  assert.equal(Object.isFrozen(E.DEFAULT_WEIGHTS),true);
  assert.equal(Object.isFrozen(E.DEFAULT_PIECE_VALUES),true);
  const state=fixture([p(0,'kicker',0,0),p(1,'blocker',10,8)],[[5,4]]);
  const implicit=E.evaluate(state);
  assert.ok(Math.abs(implicit.score-20.445)<1e-9);
  assert.deepEqual(E.evaluate(state,{weights:E.DEFAULT_WEIGHTS,pieceValues:E.DEFAULT_PIECE_VALUES}),implicit);
  assert.equal(E.evaluate(G.freshState()).score,0);
});

test('individual finite weight and piece value overrides affect their features',()=>{
  const state=fixture([p(0,'crusher',5,4),p(0,'blocker',6,4),p(1,'kicker',0,0)],[[5,4]]);
  const normal=E.evaluate(state).score;
  assert.ok(Math.abs(E.evaluate(state,{weights:{objectives:58}}).score-normal-10)<1e-9);
  assert.ok(Math.abs(E.evaluate(state,{weights:{support:21}}).score-normal-7)<1e-9);
  assert.ok(Math.abs(E.evaluate(state,{pieceValues:{crusher:20}}).score-normal-11.75)<1e-9);
  const zero=Object.fromEntries(Object.keys(E.DEFAULT_WEIGHTS).map(k=>[k,0]));
  assert.equal(E.evaluate(state,{weights:zero}).score,0);
  assert.equal(E.DEFAULT_WEIGHTS.objectives,48);
  assert.equal(E.DEFAULT_PIECE_VALUES.crusher,8.25);
});

test('nonfinite, nonnumeric, and unknown overrides retain defaults',()=>{
  const state=fixture([p(0,'kicker',0,0),p(1,'blocker',10,8)],[[5,4]]);
  assert.deepEqual(E.evaluate(state,{
    weights:{objectives:Infinity,proximity:NaN,mobility:'4',unknown:123},
    pieceValues:{kicker:-Infinity,blocker:null,unknown:99}
  }),E.evaluate(state));
});

test('search forwards evaluationOptions to initial, ordering, and leaf evaluation',()=>{
  const state=fixture([p(0,'kicker',0,0),p(1,'blocker',10,8)],[[5,4]]);
  state.budget={moves:0,rotate:false,attack:false};
  const evaluationOptions={weights:{material:3,proximity:2,mobility:0},pieceValues:{kicker:12}};
  const next=R.applyAction(state,{t:'endTurn'});
  const result=S.analyze(state,{timeMs:1000,maxDepth:1,rootWidth:1,evaluationOptions});
  assert.equal(result.score,E.evaluate(next,evaluationOptions).score);
  const seen=[];
  const custom=S.analyze(state,{timeMs:1000,maxDepth:1,rootWidth:1,evaluationOptions,
    evaluator(s,opts){seen.push(opts);return {score:opts.fast?8:17};}
  });
  assert.equal(custom.score,17);
  assert.ok(seen.some(o=>o.fast===true));assert.ok(seen.some(o=>o.fast===false));
  for(const opts of seen) assert.equal(opts.weights.material,3);
});

test('custom evaluators cannot replace terminal authority or exceed its score range',()=>{
  const state=fixture([p(0,'kicker',4,3),p(1,'kicker',10,8)],[[4,4]]);
  state.budget={moves:1,rotate:false,attack:false};
  const won=S.analyze(state,{timeMs:1000,maxDepth:1,evaluator(){return {score:-999999};}});
  assert.equal(won.score,E.WIN_SCORE);
  const over=Object.assign({},state,{over:true,winner:0});
  assert.equal(S.analyze(over,{evaluator(){throw new Error('must not run');}}).score,E.WIN_SCORE);
  const finite=S.analyze(Object.assign({},state,{budget:{moves:0,rotate:false,attack:false}}),{
    timeMs:1000,maxDepth:1,evaluator(){return {score:999999};}
  });
  assert.ok(finite.score<E.WIN_SCORE);
  assert.throws(()=>S.analyze(state,{evaluator(){return {score:NaN};}}),/finite numeric score/);
});

test('an agreed draw has zero terminal value regardless of material and configured weights',()=>{
  const state=fixture([p(0,'crusher',5,4),p(0,'blocker',6,4),p(1,'kicker',0,0)],[[5,4]]);
  assert.notEqual(E.evaluate(state).score,0);
  const draw={...state,over:true,draw:true,winner:null};
  assert.deepEqual(E.evaluate(draw,{weights:{material:900,objectives:9999}}),{
    score:0,terminal:true,winner:null,draw:true
  });
  assert.equal(E.isTerminalDraw(draw),true);
  assert.equal(E.isTerminalDraw({...draw,over:false}),false);
  assert.equal(E.terminalWinner(draw),null);
});
