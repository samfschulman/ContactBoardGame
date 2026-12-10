(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./notation'));
  else root.ContactAnalysisPanel = factory(root.ContactNotation);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Notation) {
  'use strict';
  const THINK_TIMES=Object.freeze([500,1000,3000,5000,10000,15000,30000,60000]);

  function snapshot(s) {
    return {
      pieces:s.pieces.map(p=>({id:p.id, owner:p.owner, type:p.type, r:p.r, c:p.c, facing:p.facing, removed:!!p.removed})),
      turn:s.turn, firstTurn:s.firstTurn.slice(), budget:{...s.budget}, moved:s.moved.slice(),
      winner:s.winner, over:!!s.over, ...(s.draw?{draw:true}:{}), objectives:s.objectives.map(q=>q.slice())
    };
  }
  function positionKey(s) { return JSON.stringify(snapshot(s)); }
  const coordinate=Notation.coordinate,formatLine=Notation.formatLine;
  function advantageText(score) {
    if (Math.abs(score)<4) return 'Roughly balanced';
    return (score>0?'Black':'White') + (Math.abs(score)>=60?' strongly favored':' favored');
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
    let hold=false, pending=null, finished=false;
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
    const blackFill=bar.querySelector('.eval-black'),whiteFill=bar.querySelector('.eval-white');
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
      blackFill.style.flexGrow=String(share);whiteFill.style.flexGrow=String(1-share);
      bar.dataset.flipped=String(flipped);
      bar.setAttribute('aria-valuenow',String(Math.max(-20,Math.min(20,score/10))));
      bar.setAttribute('aria-valuetext',terminal!==undefined&&terminal!==null?(terminal===0?'Black':'White')+' wins':description);
    }
    function stop() {
      if(timer!==null){clearTimeout(timer);timer=null;}
      if(worker){worker.terminate();worker=null;}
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
    function showStatus() {
      const depth=result.completedDepth??result.depth;
      const summary=result.forced===true?'Forced win verified':depth+' turn'+(depth===1?'':'s')+' searched';
      controls.status.textContent=(result.engineFallback===true?'Classic fallback · ':'')+summary+
        (hold?' · updates after End Turn':finished?'':' · thinking…');
    }
    function display(update, complete) {
      if(!allowed||!enabled||!update || !Number.isFinite(update.score))return;
      const depth=update.completedDepth??update.depth??0;
      const winningLine=update.winningLine===0||update.winningLine===1;
      const forced=winningLine&&update.forced===true;
      const immediate=depth===1&&winningLine&&update.winIn===1&&update.winningLine===state.turn;
      if(!immediate && !forced && (depth<2 || depth%2!==0)){
        if(complete&&!result){
          controls.score.textContent='—';
          controls.status.textContent=(update.engineFallback===true?'Classic fallback · ':'')+'Reply search incomplete';
          setBar(0,null,'Evaluation pending a full reply');
        }
        return;
      }
      if(hold&&result){pending={update,complete};return;}
      result=update;finished=complete;
      const winner=update.winningLine===0?'Black':'White';
      const winText=winningLine ? winner+(forced?' forced win':' winning line')+(update.winIn ? ' in '+update.winIn : '') : '';
      controls.score.textContent=winText || (update.score>0?'+':'')+(update.score/10).toFixed(1);
      controls.score.title=winningLine && update.winIn ? winText+(update.winIn===1?' turn':' turns') : advantageText(update.score);
      showStatus();
      controls.status.classList.remove('analysis-error');
      setBar(update.score,null,controls.score.title);showLine();
    }
    function refresh() {
      stop();result=null;pending=null;controls.line.replaceChildren();controls.suggestion.textContent='';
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
      controls.score.textContent='…';controls.status.textContent='Analyzing…';setBar(0,null);
      const id=requestId;
      timer=setTimeout(()=>{
        timer=null;
        if(id!==requestId||!state||!allowed||!enabled)return;
        try {
          worker=makeWorker(workerUrl);
          worker.onmessage=event=>{
            const msg=event.data;if(id!==requestId||!allowed||!enabled||!msg||msg.requestId!==id)return;
            if(msg.type==='progress'||msg.type==='result')display(msg.result,msg.type==='result');
            else if(msg.type==='error'){controls.status.textContent=msg.error||'Analysis unavailable';controls.status.classList.add('analysis-error');}
          };
          worker.onerror=()=>{if(id===requestId&&allowed&&enabled){controls.status.textContent='Analysis unavailable';controls.status.classList.add('analysis-error');}};
          worker.postMessage({type:'analyze',requestId:id,state:snapshot(state),options:{timeMs},engine});
        } catch(error){controls.status.textContent='Analysis unavailable';controls.status.classList.add('analysis-error');}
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
      refresh();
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
      state=next;key=newKey;flipped=nextFlip;hold=!!(view&&view.hold);
      bar.dataset.flipped=String(flipped);
      if(changed)refresh();
      else if(wasHeld&&!hold&&pending){
        const {update,complete}=pending;
        pending=null;
        display(update,complete);
      }else if(result){
        if(wasHeld!==hold)showStatus();
        if(flipChanged)showLine();
      }
    }
    refresh();
    return {setPosition,setAccess,destroy(){stop();state=null;key=null;result=null;pending=null;},getState(){return{allowed,enabled,timeMs,requestId,key,result};}};
  }
  return {create,snapshot,positionKey,coordinate,formatLine,advantageText,THINK_TIMES};
});
