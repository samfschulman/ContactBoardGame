(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./notation'), require('../engine/rules'));
  else root.ContactAnalysisPanel = factory(root.ContactNotation, root.ContactRules);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Notation, Rules) {
  'use strict';
  const THINK_TIMES=Object.freeze([500,1000,3000,5000,10000,15000,30000,60000]);

  function snapshot(s) {
    return {
      pieces:s.pieces.map(p=>({id:p.id, owner:p.owner, type:p.type, r:p.r, c:p.c, facing:p.facing, removed:!!p.removed})),
      turn:s.turn, firstTurn:s.firstTurn.slice(), budget:{...s.budget}, moved:s.moved.slice(),
      winner:s.winner, over:!!s.over, ...(s.draw?{draw:true}:{}), objectives:s.objectives.map(q=>q.slice())
    };
  }
  const positionKey=Rules.stateKey;
  const depthOf=result=>result.completedDepth??result.depth??0;
  const hasWinningLine=result=>result.winningLine===0||result.winningLine===1;
  const coordinate=Notation.coordinate,formatLine=Notation.formatLine;
  function advantageText(score) {
    if (Math.abs(score)<4) return 'Roughly balanced';
    return (score>0?'Black':'White') + (Math.abs(score)>=60?' strongly favored':' favored');
  }

  function playTurn(state, turn) {
    if (!turn || turn.player!==state.turn || !turn.actions?.length) return null;
    let next=state;
    try {
      for(const action of turn.actions){
        if(next.over || next.turn!==state.turn)return null;
        next=Rules.applyAction(next,action);
      }
    }catch{return null;}
    return next.over || next.turn!==state.turn ? next : null;
  }

  function continuation(state, nextKey, result) {
    if(!state||!result||hasWinningLine(result)||result.engineFallback||depthOf(result)<2)return null;
    const [first,...pv]=result.pv||[];
    const next=playTurn(state,first);
    if(!next||next.over||positionKey(next)!==nextKey||!playTurn(next,pv[0]))return null;
    const depth=depthOf(result)-1;
    return {score:result.score,depth,completedDepth:depth,pv,bestTurn:pv[0].actions,inherited:true};
  }

  function create(options) {
    const host = options.root, bar = options.bar;
    const doc = host.ownerDocument;
    const makeWorker = options.workerFactory || (url=>new Worker(url));
    const workerUrl = options.workerUrl || '/analysis-worker.js';
    const storage = options.storage === undefined ? (()=>{try{return globalThis.localStorage;}catch{return null;}})() : options.storage;
    const delay = options.debounceMs === undefined ? 100 : options.debounceMs;
    const alwaysEnabled=options.alwaysEnabled===true;
    let worker=null, timer=null, requestId=0, state=null, key=null, flipped=false, result=null;
    let hold=false, pending=null, finished=false, previous=null, workerActive=false;
    let allowed=options.allowed === undefined ? true : !!options.allowed;
    let enabled=true, timeMs=1000, engine='learned';
    try {
      if(storage){
        if(!alwaysEnabled)enabled=storage.getItem('contact.analysis.enabled')!=='false';
        timeMs=+THINK_TIMES.find(t=>String(t)===storage.getItem('contact.analysis.time'))||1000;
        if(storage.getItem('contact.analysis.engine')==='classic')engine='classic';
      }
    } catch {}
    host.classList.add('contact-analysis');
    host.innerHTML='<div class="analysis-toolbar"><label class="analysis-toggle"><input type="checkbox" data-analysis="enabled"> Engine analysis</label><label class="analysis-time">Engine <select data-analysis="engine"><option value="learned">Learned</option><option value="classic">Classic</option></select></label><label class="analysis-time">Think <select data-analysis="time">'+THINK_TIMES.map(t=>'<option value="'+t+'">'+(t===60000?'1 min':(t/1000)+' s')+'</option>').join('')+'</select></label></div><div data-analysis="content"><div class="analysis-score-row"><span class="analysis-score" data-analysis="score">—</span><span class="analysis-status" data-analysis="status" aria-live="polite">Waiting for a position</span></div><div class="analysis-suggestion" data-analysis="suggestion"></div><details data-analysis="details"><summary>Suggested continuation</summary><ol data-analysis="line"></ol></details><div class="analysis-note">Positive favors Black. Selective search; this score is not a winning percentage.</div></div>';
    bar.classList.add('contact-eval-bar');
    bar.setAttribute('role','meter');bar.setAttribute('aria-label','Engine advantage');
    bar.setAttribute('aria-valuemin','-20');bar.setAttribute('aria-valuemax','20');
    bar.innerHTML='<div class="eval-segment eval-black"><span>B</span></div><div class="eval-segment eval-white"><span>W</span></div><div class="eval-marker"></div>';
    const get=name=>host.querySelector('[data-analysis="'+name+'"]');
    const controls={enabled:get('enabled'),engine:get('engine'),time:get('time'),content:get('content'),details:get('details'),score:get('score'),status:get('status'),suggestion:get('suggestion'),line:get('line')};
    host.querySelector('.analysis-toggle').hidden=alwaysEnabled;
    controls.enabled.checked=enabled;controls.time.value=String(timeMs);
    controls.engine.value=engine;
    const blackFill=bar.querySelector('.eval-black'),whiteFill=bar.querySelector('.eval-white'),marker=bar.querySelector('.eval-marker');
    function visibility() {
      const hidden=!allowed || !enabled;
      host.hidden=!allowed;bar.hidden=hidden;
      controls.enabled.disabled=!allowed||alwaysEnabled;controls.time.disabled=hidden;controls.engine.disabled=hidden;
      controls.content.hidden=hidden;controls.score.hidden=hidden;
      controls.suggestion.hidden=hidden;controls.details.hidden=hidden;
      bar.dataset.disabled=String(hidden);
    }
    function setBar(score, terminal, description = advantageText(score)) {
      let share=0.5 + 0.48*Math.tanh(score/80);
      if(terminal!==undefined&&terminal!==null)share=terminal===0?1:0;
      blackFill.style.visibility='';whiteFill.style.visibility='';marker.style.visibility='';
      blackFill.style.flexGrow=String(share);whiteFill.style.flexGrow=String(1-share);
      bar.dataset.flipped=String(flipped);
      bar.setAttribute('aria-valuenow',String(Math.max(-20,Math.min(20,score/10))));
      bar.setAttribute('aria-valuetext',terminal!==undefined&&terminal!==null?(terminal===0?'Black':'White')+' wins':description);
    }
    function setBarPending() {
      blackFill.style.visibility='hidden';whiteFill.style.visibility='hidden';marker.style.visibility='hidden';
      bar.removeAttribute('aria-valuenow');
      bar.setAttribute('aria-valuetext','Evaluation pending');
    }
    function stop(release=false) {
      if(timer!==null){clearTimeout(timer);timer=null;}
      if(worker&&(release||workerActive)){worker.terminate();worker=null;workerActive=false;}
      requestId++;
    }
    function showLine() {
      controls.line.replaceChildren();
      if(!allowed||!enabled||!state){controls.suggestion.textContent='';return;}
      const pv=result && result.pv && result.pv.length ? result.pv : result && result.bestTurn && result.bestTurn.length ? [{player:state.turn,actions:result.bestTurn}] : [];
      const lines=state?formatLine(pv,state,flipped):[];
      controls.suggestion.textContent=lines.length?'Suggested: '+lines[0].text:'';
      for(const line of lines){const li=doc.createElement('li');li.textContent=(line.player===0?'Black: ':'White: ')+line.text;controls.line.appendChild(li);}
    }
    function showStatus(fallback=false) {
      let status;
      if(result){
        const depth=depthOf(result), turns=depth+' turn'+(depth===1?'':'s');
        const summary=result.forced===true?'Forced win verified':result.inherited?'From suggested line · '+turns+' remaining':turns+' searched';
        status=(result.engineFallback===true?'Classic fallback · ':'')+summary+(!hold&&!finished?' · thinking…':'');
      }else{
        status=(fallback?'Classic fallback · ':'')+(previous?'Previous position · ':'')+(finished?'Reply search incomplete':previous?'analyzing…':'Analyzing…');
      }
      controls.status.textContent=status+(hold?' · updates after End Turn':'');
    }
    function verifiedWin(update) {
      return hasWinningLine(update)&&(update.forced===true||
        (depthOf(update)===1&&update.winIn===1&&update.winningLine===state.turn));
    }
    function canUse(update, current) {
      if(verifiedWin(update))return true;
      if(depthOf(update)<2 || (current&&verifiedWin(current)))return false;
      return !current||!!update.engineFallback!==!!current.engineFallback||depthOf(update)>=depthOf(current);
    }
    function showEvaluation(update, label='') {
      const winningLine=hasWinningLine(update),winner=update.winningLine===0?'Black':'White';
      const winText=winningLine ? winner+(update.forced===true?' forced win':' winning line')+(update.winIn ? ' in '+update.winIn : '') : '';
      controls.score.textContent=winText || (update.score>0?'+':'')+(update.score/10).toFixed(1);
      controls.score.title=label+(winningLine && update.winIn ? winText+(update.winIn===1?' turn':' turns') : advantageText(update.score));
      setBar(update.score,null,controls.score.title);
    }
    function display(update, complete) {
      if(!allowed||!enabled||!update||!Number.isFinite(update.score))return;
      if(result?.inherited&&!complete&&!verifiedWin(update))return;
      if(hold){
        if(!pending||canUse(update,pending.update))pending={update,complete};
        else if(complete)pending.complete=true;
        return;
      }
      finished=finished||complete;
      if(canUse(update,result)){
        result=update;previous=null;
        controls.status.classList.remove('analysis-error');
        showEvaluation(result);showLine();
      }else if(complete&&!result){
        previous=null;
        controls.score.textContent='—';controls.score.title='';setBarPending();
      }
      showStatus(update.engineFallback===true);
    }
    function refresh(inherited=null, previousResult=null, release=false) {
      stop(release||!allowed||!enabled||!state||state.over);result=null;pending=null;previous=null;finished=false;
      controls.line.replaceChildren();controls.suggestion.textContent='';
      controls.score.title='';controls.status.classList.remove('analysis-error');visibility();
      if(!allowed){controls.score.textContent='—';controls.status.textContent='Analysis unavailable';setBar(0,null);return;}
      if(!enabled){controls.score.textContent='—';controls.status.textContent='Analysis off';setBar(0,null);return;}
      if(!state){controls.score.textContent='—';controls.status.textContent='Waiting for a position';setBar(0,null);return;}
      if(state.over && state.draw){
        controls.score.textContent='Draw';controls.status.textContent='Game over';setBar(0,null);bar.setAttribute('aria-valuetext','Draw');return;
      }
      if(state.over && (state.winner===0||state.winner===1)){
        controls.score.textContent=(state.winner===0?'Black':'White')+' wins';controls.status.textContent='Game over';setBar(state.winner===0?10000:-10000,state.winner);return;
      }
      result=inherited;
      previous=inherited?null:previousResult;
      if(result){showEvaluation(result);showLine();}
      else if(previous){showEvaluation(previous,'Previous position · ');controls.score.textContent='…';}
      else{controls.score.textContent='…';setBarPending();}
      showStatus();
      const id=requestId;
      const prior=inherited ? {key,score:inherited.score,depth:inherited.depth,pv:inherited.pv} : null;
      timer=setTimeout(()=>{
        timer=null;
        if(id!==requestId||!state||!allowed||!enabled)return;
        function failed(error){
          if(id!==requestId||!allowed||!enabled)return;
          if(worker){worker.terminate();worker=null;}
          workerActive=false;
          controls.status.textContent=error||'Analysis unavailable';controls.status.classList.add('analysis-error');
        }
        try {
          worker=worker||makeWorker(workerUrl);
          workerActive=true;
          const currentWorker=worker;
          worker.onmessage=event=>{
            const msg=event.data;if(worker!==currentWorker||id!==requestId||!allowed||!enabled||!msg||msg.requestId!==id)return;
            if(msg.type==='result')workerActive=false;
            if(msg.type==='progress'||msg.type==='result')display(msg.result,msg.type==='result');
            else if(msg.type==='error')failed(msg.error);
          };
          worker.onerror=()=>{if(worker===currentWorker)failed();};
          worker.postMessage({type:'analyze',requestId:id,state:snapshot(state),options:{timeMs,...(prior?{prior}:{})},engine});
        } catch{failed();}
      },delay);
    }
    controls.enabled.addEventListener('change',()=>{if(!allowed||alwaysEnabled){controls.enabled.checked=enabled;visibility();return;}enabled=controls.enabled.checked;try{if(storage)storage.setItem('contact.analysis.enabled',String(enabled));}catch{}refresh();});
    controls.time.addEventListener('change',()=>{const chosen=+controls.time.value;if(!allowed||!THINK_TIMES.includes(chosen)){controls.time.value=String(timeMs);visibility();return;}timeMs=chosen;try{if(storage)storage.setItem('contact.analysis.time',String(timeMs));}catch{}refresh();});
    controls.engine.addEventListener('change',()=>{
      const chosen=controls.engine.value;
      if(!allowed||!enabled||(chosen!=='learned'&&chosen!=='classic')){
        controls.engine.value=engine;
        return;
      }
      if(chosen===engine)return;
      engine=chosen;
      try{if(storage)storage.setItem('contact.analysis.engine',engine);}catch{}
      refresh(null,null,true);
    });
    function setAccess(next) {
      next=!!next;
      if(next===allowed){visibility();return;}
      allowed=next;
      if(!allowed){state=null;key=null;flipped=false;hold=false;}
      refresh();
    }
    function setPosition(next, view) {
      if(!allowed)return;
      const nextFlip=!!(view&&view.flipped),newKey=next?positionKey(next):null;
      const changed=newKey!==key, flipChanged=nextFlip!==flipped, wasHeld=hold;
      const inherited=changed&&next ? continuation(state,newKey,result) : null;
      state=next;key=newKey;flipped=nextFlip;hold=!!(view&&view.hold);
      bar.dataset.flipped=String(flipped);
      if(changed)refresh(inherited,result);
      else if(wasHeld&&!hold&&pending){
        const {update,complete}=pending;
        pending=null;
        display(update,complete);
      }else{
        if(wasHeld!==hold&&state&&!state.over)showStatus();
        if(flipChanged&&result)showLine();
      }
    }
    refresh();
    return {setPosition,setAccess,destroy(){stop(true);state=null;key=null;result=null;previous=null;pending=null;},getState(){return{allowed,enabled,timeMs,requestId,key,result};}};
  }
  return {create,snapshot,positionKey,coordinate,formatLine,advantageText,THINK_TIMES};
});
