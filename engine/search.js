(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./rules'),require('./evaluate'));
  else root.ContactEngine = factory(root.ContactRules,root.ContactEvaluation);
}(typeof globalThis !== 'undefined' ? globalThis : this, function (R,E) {
  'use strict';
  const now=()=>typeof performance!=='undefined'?performance.now():Date.now();
  const STOP={stopped:true};
  function analyze(input, options, onProgress) {
    options=options||{};
    const started=now(), timeMs=Math.max(1,Number(options.timeMs)||500);
    const deadline=started+timeMs;
    const maxDepth=Math.max(1,Math.min(8,options.maxDepth||4));
    const beamWidth=Math.max(1,Math.min(80,options.beamWidth||12));
    const rootWidth=Math.max(1,Math.min(80,options.rootWidth||8));
    const innerWidth=Math.max(1,Math.min(80,options.innerWidth||Math.max(4,Math.ceil(rootWidth*0.75))));
    const state=R.snapshot(input);
    const evaluationOptions=options.evaluationOptions||{};
    const evaluator=typeof options.evaluator==='function'?options.evaluator:E.evaluate;
    const table=new Map(), turnCache=new Map(), evalCache=new Map();
    let nodes=0, work=0, generated=0, pruned=0, cacheHits=0, aborted=false;
    function check(force) {
      if(force || (++work&31)===0) {
        if(now()>=deadline || (options.maxNodes && nodes>=options.maxNodes) || (options.shouldStop && options.shouldStop())) throw STOP;
      }
    }
    function staticScore(s, fast) {
      const key=(fast?'f:':'e:')+R.stateKey(s);
      if(evalCache.has(key)) return evalCache.get(key);
      const value=evaluateAt(s,fast).score;
      if(evalCache.size<16000) evalCache.set(key,value);
      return value;
    }
    function evaluateAt(s,fast) {
      if(E.terminalWinner(s)!==null || E.isTerminalDraw(s)) return E.evaluate(s);
      const value=evaluator(s,Object.assign({},evaluationOptions,{fast:!!fast}));
      if(!value || !Number.isFinite(value.score)) throw new TypeError('Evaluator must return a finite numeric score.');
      return Object.assign({},value,{score:Math.max(-E.WIN_SCORE/2,Math.min(E.WIN_SCORE/2,value.score)),terminal:false});
    }
    const initial=evaluateAt(state,false);
    const initialTerminal=E.terminalWinner(state);
    let completed={score:initial.score,depth:0,completedDepth:0,pv:state.over?[]:[{player:state.turn,actions:[{t:'endTurn'}]}],bestTurn:state.over?[]:[{t:'endTurn'}]};
    function result() {
      return Object.assign({},completed,{nodes,generated,pruned,cacheHits,elapsedMs:now()-started,aborted,selective:true,terminal:!!state.over,winner:initialTerminal,draw:E.isTerminalDraw(state),requestedDepth:maxDepth,beamWidth,rootWidth,breakdown:initial.breakdown||null});
    }
    if(state.over) return result();

    function generateTurns(s,width) {
      const cacheKey=R.stateKey(s)+'|'+width;
      if(turnCache.has(cacheKey)){cacheHits++;return turnCache.get(cacheKey);}
      const side=s.turn, sign=side===0?1:-1;
      const actionCount=Math.max(0,s.budget.moves)+(s.budget.rotate?1:0)+(s.budget.attack?1:0);
      let beam=[{state:s,actions:[],score:staticScore(s,true)}];
      const candidates=new Map();
      function finish(node) {
        let endState=node.state, actions=node.actions;
        if(!endState.over){endState=R.applyAction(endState,{t:'endTurn'},{validate:false});actions=actions.concat({t:'endTurn'});}
        const key=R.stateKey(endState);
        const prior=candidates.get(key);
        const value=staticScore(endState,true);
        if(!prior || actions.length<prior.actions.length) candidates.set(key,{state:endState,actions,score:value});
      }
      finish(beam[0]);
      for(let layer=0;layer<actionCount && beam.length;layer++) {
        check(true);
        const next=new Map();
        for(const node of beam) {
          for(const action of R.actions(node.state)) {
            if(action.t==='endTurn') continue;
            check(false);generated++;
            const child=R.applyAction(node.state,action,{validate:false});
            const actions=node.actions.concat(action);
            const nodeChild={state:child,actions,score:staticScore(child,true)};
            finish(nodeChild);
            if(child.over && child.winner===side) {
              const winning=[{state:child,actions,score:child.winner===0?E.WIN_SCORE:-E.WIN_SCORE}];
              turnCache.set(cacheKey,winning);
              return winning;
            }
            if(child.over) continue;
            const key=R.stateKey(child), prior=next.get(key);
            if(!prior || actions.length<prior.actions.length) next.set(key,nodeChild);
          }
        }
        const ordered=Array.from(next.values()).sort((a,b)=>sign*(b.score-a.score)||a.actions.length-b.actions.length);
        pruned+=Math.max(0,ordered.length-beamWidth);
        beam=ordered.slice(0,beamWidth);
      }
      const ordered=Array.from(candidates.values()).sort((a,b)=>sign*(b.score-a.score)||a.actions.length-b.actions.length);
      // Terminal winning actions survive pruning and are ordered first.
      const selected=ordered.slice(0,width);
      pruned+=Math.max(0,ordered.length-width);
      if(turnCache.size<2500) turnCache.set(cacheKey,selected);
      return selected;
    }

    function search(s, depth, alpha, beta, root) {
      check(true);nodes++;
      if(s.over) return {score:E.evaluate(s).score,pv:[]};
      if(depth===0) return {score:staticScore(s,false),pv:[]};
      const width=root?rootWidth:innerWidth;
      const key=R.stateKey(s)+'|'+width;
      const entry=table.get(key), alphaOriginal=alpha,betaOriginal=beta;
      if(entry && entry.depth>=depth) {
        cacheHits++;
        if(entry.flag==='exact') return {score:entry.score,pv:entry.pv};
        if(entry.flag==='lower') alpha=Math.max(alpha,entry.score);
        else beta=Math.min(beta,entry.score);
        if(alpha>=beta) return {score:entry.score,pv:entry.pv};
      }
      let candidates=generateTurns(s,width);
      if(entry && entry.firstKey) candidates=candidates.slice().sort((a,b)=>(R.stateKey(b.state)===entry.firstKey?1:0)-(R.stateKey(a.state)===entry.firstKey?1:0));
      if(!candidates.length) return {score:staticScore(s,false),pv:[]};
      let best=s.turn===0?-Infinity:Infinity, pv=[],firstKey=null;
      for(const candidate of candidates) {
        check(true);
        const reply=search(candidate.state,depth-1,alpha,beta,false);
        if((s.turn===0 && reply.score>best)||(s.turn===1 && reply.score<best)) {
          best=reply.score;firstKey=R.stateKey(candidate.state);
          pv=[{player:s.turn,actions:candidate.actions}].concat(reply.pv);
        }
        if(s.turn===0) alpha=Math.max(alpha,best); else beta=Math.min(beta,best);
        if(alpha>=beta) break;
      }
      const flag=best<=alphaOriginal?'upper':best>=betaOriginal?'lower':'exact';
      if(table.size<16000)table.set(key,{depth,score:best,flag,pv,firstKey});
      return {score:best,pv};
    }
    for(let depth=1;depth<=maxDepth;depth++) {
      try {
        const found=search(state,depth,-Infinity,Infinity,true);
        completed={score:found.score,depth,completedDepth:depth,pv:found.pv,bestTurn:found.pv.length?found.pv[0].actions:[]};
        if(onProgress) onProgress(result());
      } catch(error) { if(error!==STOP) throw error;aborted=true;break; }
    }
    return result();
  }
  return { analyze };
}));
