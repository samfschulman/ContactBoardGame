(function(root,factory){
  'use strict';
  const api=factory(root);
  if(typeof module==='object'&&module.exports)module.exports=api;
  else{
    root.ContactAnalysisBoard=api;
    const start=()=>{if(!root.document.getElementById('analysis-board-app'))return;try{root.contactAnalysisBoard=api.create({document:root.document});}catch(error){const status=root.document.getElementById('board-status');if(status)status.textContent='Unable to load board: '+error.message;}};
    if(root.document.readyState==='loading')root.document.addEventListener('DOMContentLoaded',start,{once:true});else start();
  }
})(typeof globalThis!=='undefined'?globalThis:this,function(root){
  'use strict';
  function create(options){
    options=options||{};
    const doc=options.document||root.document,G=options.Game||root.ContactGame,R=options.Rules||root.ContactRules,B=options.BoardState||root.ContactAnalysisBoardState,N=options.Notation||root.ContactNotation;
    if(!G||!R||!B||!N)throw new Error('The board modules did not load.');
    const get=id=>{const node=doc.getElementById(id);if(!node)throw new Error('Missing board control '+id);return node;};
    const app=get('analysis-board-app');
    app.style.setProperty('--board-rows',G.ROWS);
    app.style.setProperty('--board-cols',G.COLS);
    const e={grid:get('board-grid'),ranks:get('board-ranks'),files:get('board-files'),status:get('board-status'),budget:get('board-budget'),notice:get('board-notice'),edit:get('board-mode-edit'),play:get('board-mode-play'),help:get('board-mode-help'),editor:get('board-editor'),turn:get('board-turn'),opening:get('board-opening'),preset:get('board-preset'),description:get('board-preset-description'),load:get('board-load'),clear:get('board-clear'),flip:get('board-flip'),select:get('board-select-tool'),erase:get('board-erase-tool'),palette:get('board-palette'),back:get('board-back'),forward:get('board-forward'),end:get('board-end-turn'),history:get('board-history')};
    const Panel=options.Panel||root.ContactAnalysisPanel;
    const panel=options.panel||(Panel&&Panel.create({root:get('board-analysis-panel'),bar:get('board-eval-bar'),alwaysEnabled:true}));
    if(!panel)throw new Error('The analysis panel did not load.');
    const presets=B.presets(),initialPreset=options.initialPreset||'three-lancers';
    let state=options.initialState?R.snapshot(options.initialState):B.preset(presets.some(p=>p.id===initialPreset)?initialPreset:presets[0].id);
    let mode='edit',tool='select',selectedId=null,flipped=false,history=[],historyIndex=0,notice='',noticeError=false;
    let setup={turn:state.turn,opening:!!state.firstTurn[0]};
    const pieceName=p=>G.TYPES[p.type].name;
    const playerName=owner=>owner===0?'Black':'White';
    const pieceAt=(r,c)=>state.pieces.find(p=>!p.removed&&p.r===r&&p.c===c);
    const selected=()=>state.pieces.find(p=>!p.removed&&p.id===selectedId)||null;
    const fromView=(r,c)=>flipped?[G.ROWS-1-r,G.COLS-1-c]:[r,c];
    const displayedFacing=facing=>(facing+(flipped?2:0))%4;
    const facingNames=['north','east','south','west'];
    const facingTransform=facing=>'rotate('+(displayedFacing(facing)*90)+'deg)';
    const adjacentDirection=(p,r,c)=>G.DR.findIndex((dr,dir)=>p.r+dr===r&&p.c+G.DC[dir]===c);
    let rotatingPosition=null;
    const coord=(r,c)=>N.coordinate(r,c);
    function message(text,error){notice=text||'';noticeError=!!error;}
    function attempt(callback){try{return callback();}catch(error){message(error.message||'Unable to change this position.',true);render();return false;}}
    function editState(next,text){state=next;rotatingPosition=null;history=[];historyIndex=0;message(text);render();return true;}
    let drag=null, suppressDragClick=false;
    const view=doc.defaultView;
    function startDrag(event,source,piece,fromBoard){
      if(mode!=='edit'||drag||event.button!==0||event.isPrimary===false)return;
      drag={id:event.pointerId,source,piece,fromBoard,position:state,x:event.clientX,y:event.clientY,
        startX:event.clientX,startY:event.clientY,ghost:null,target:null,scrollFrame:null};
      source.setPointerCapture?.(event.pointerId);
    }
    function dropSquare(hit){
      const square=hit?.closest('.board-square');
      return square?.parentNode===e.grid?square:null;
    }
    function highlightDrop(){
      const target=dropSquare(doc.elementFromPoint(drag.x,drag.y));
      if(target===drag.target)return;
      drag.target?.classList.remove('is-drop-target');
      target?.classList.add('is-drop-target');
      drag.target=target;
    }
    function scrollStep(){
      if(!view||!drag)return 0;
      const edge=Math.min(55,view.innerHeight/6);
      if(drag.y<edge)return -Math.min(16,(edge-drag.y)/3);
      if(drag.y>view.innerHeight-edge)return Math.min(16,(drag.y-view.innerHeight+edge)/3);
      return 0;
    }
    function scrollDuringDrag(){
      if(!drag)return;
      drag.scrollFrame=null;
      const step=scrollStep();
      if(!step)return;
      const previous=view.scrollY;
      view.scrollBy(0,step);
      highlightDrop();
      if(view.scrollY!==previous)drag.scrollFrame=view.requestAnimationFrame(scrollDuringDrag);
    }
    function moveDrag(event){
      if(!drag||event.pointerId!==drag.id)return;
      drag.x=event.clientX;drag.y=event.clientY;
      if(!drag.ghost){
        if(Math.hypot(drag.x-drag.startX,drag.y-drag.startY)<6)return;
        const {source,piece}=drag;
        const ghost=doc.createElement('img');
        ghost.className='board-drag-piece';
        ghost.src=source.querySelector('img').src;
        ghost.alt='';
        ghost.setAttribute('aria-hidden','true');
        ghost.style.transform=facingTransform(piece.facing);
        app.appendChild(ghost);
        source.classList.add('is-drag-source');
        drag.ghost=ghost;
      }
      event.preventDefault();
      drag.ghost.style.left=drag.x+'px';
      drag.ghost.style.top=drag.y+'px';
      highlightDrop();
      if(drag.scrollFrame===null&&scrollStep())drag.scrollFrame=view.requestAnimationFrame(scrollDuringDrag);
    }
    function clearDrag(){
      if(!drag)return;
      const current=drag;
      drag=null;
      current.target?.classList.remove('is-drop-target');
      current.source.classList.remove('is-drag-source');
      current.ghost?.remove();
      if(current.scrollFrame!==null)view.cancelAnimationFrame(current.scrollFrame);
      if(current.source.hasPointerCapture?.(current.id))current.source.releasePointerCapture(current.id);
    }
    function finishDrag(event){
      if(!drag||event.pointerId!==drag.id)return;
      const {piece,fromBoard,position,ghost}=drag;
      clearDrag();
      if(!ghost)return;
      suppressDragClick=true;
      if(mode!=='edit'||position!==state)return;
      const hit=doc.elementFromPoint(event.clientX,event.clientY);
      const target=dropSquare(hit);
      if(target){
        const r=Number(target.dataset.row),c=Number(target.dataset.col);
        if(fromBoard&&piece.r===r&&piece.c===c)return;
        attempt(()=>fromBoard?moveEditedPiece(piece,r,c):placeEditedPiece(piece,r,c));
      }else if(fromBoard&&hit&&!e.grid.contains(hit)){
        attempt(()=>removeEditedPiece(piece));
      }
    }
    function cancelPointerDrag(event){
      if(drag&&event.pointerId===drag.id)cancelActiveDrag();
    }
    function cancelActiveDrag(){
      if(!drag)return;
      suppressDragClick=true;
      clearDrag();
    }
    function clearClickSuppression(){
      suppressDragClick=false;
    }
    function ignoreDropClick(event){
      if(!suppressDragClick||(event.detail===0&&!event.pointerType))return;
      suppressDragClick=false;
      event.preventDefault();
      event.stopPropagation();
    }
    function renderPalette(){
      const focused=doc.activeElement;
      let nextFocus;
      e.palette.replaceChildren();
      for(const owner of [0,1]){
        const group=doc.createElement('div'),label=doc.createElement('p'),row=doc.createElement('div');
        label.className='palette-label';label.textContent=playerName(owner);row.className='palette-row';
        for(const type of ['sprinter','kicker','lancer','blocker','crusher']){
          const button=doc.createElement('button'),img=doc.createElement('img'),name=doc.createElement('span');
          const piece={owner,type,facing:owner===0?2:0};
          button.type='button';button.className='palette-piece';button.dataset.owner=String(owner);button.dataset.pieceType=type;
          button.setAttribute('aria-label','Place '+playerName(owner)+' '+pieceName({type}));
          button.setAttribute('aria-pressed',String(typeof tool==='object'&&tool.owner===owner&&tool.type===type));
          img.src='/pieces/'+type+'_'+(owner===0?'black':'white')+'.png';img.alt='';img.draggable=false;
          img.style.transform=facingTransform(piece.facing);
          name.textContent=pieceName({type});button.appendChild(img);button.appendChild(name);
          button.addEventListener('pointerdown',event=>startDrag(event,button,piece,false));
          button.addEventListener('click',()=>attempt(()=>setTool({owner,type})));row.appendChild(button);
          if(focused?.classList.contains('palette-piece')&&focused.dataset.owner===String(owner)&&
            focused.dataset.pieceType===type)nextFocus=button;
        }
        group.appendChild(label);group.appendChild(row);e.palette.appendChild(group);
      }
      nextFocus?.focus({preventScroll:true});
    }
    function renderHistory(){
      e.history.replaceChildren();
      if(mode!=='play')return;
      const turns=[];
      let turn=null;
      for(let index=1;index<=historyIndex;index++){
        const entry=history[index];
        if(entry.action.t==='endTurn'){turn=null;continue;}
        if(!turn){
          turn={player:entry.player,labels:[]};
          turns.push(turn);
        }
        turn.labels.push(entry.label);
      }
      if(!turns.length){
        const item=doc.createElement('li');
        item.className='history-empty';item.textContent='No moves yet.';e.history.appendChild(item);
        return;
      }
      for(const {player,labels} of turns){
        const item=doc.createElement('li'),name=doc.createElement('span'),actions=doc.createElement('span');
        item.className='history-turn';name.className='history-player';name.textContent=playerName(player);
        actions.textContent=labels.join(' · ');
        item.appendChild(name);item.appendChild(actions);e.history.appendChild(item);
      }
    }
    function render(){
      app.dataset.mode=mode;
      const p=selected(),canAct=mode==='play'&&p&&p.owner===state.turn&&!state.over;
      const rotating=p&&rotatingPosition===state&&(mode==='edit'||(canAct&&state.budget.rotate));
      const legal=canAct&&!rotating?R.actions(state).filter(a=>a.id===p.id):[];
      const focused=doc.activeElement;
      let selectedImage,nextFocus;
      e.grid.replaceChildren();e.grid.dataset.tool=typeof tool==='string'?tool:'place';e.grid.dataset.mode=mode;
      for(let vr=0;vr<G.ROWS;vr++)for(let vc=0;vc<G.COLS;vc++){
        const [r,c]=fromView(vr,vc),piece=pieceAt(r,c),button=doc.createElement('button');
        button.type='button';button.className='board-square';button.dataset.row=String(r);button.dataset.col=String(c);
        if(r<2||r>=G.ROWS-2)button.classList.add('is-home');
        const goal=state.objectives.some(([a,b])=>a===r&&b===c);if(goal)button.classList.add('is-objective');
        if(piece&&piece.id===selectedId)button.classList.add('is-selected');
        const action=legal.find(a=>(a.t==='move'||a.t==='attack')&&a.r===r&&a.c===c);
        if(action)button.classList.add(action.t==='move'?'is-move':'is-attack');
        const dir=rotating?adjacentDirection(p,r,c):-1;
        if(dir>=0){
          button.classList.add('is-rotate-target');
          const preview=()=>{if(selectedImage)selectedImage.style.transform=facingTransform(dir);};
          const restore=()=>{if(selectedImage)selectedImage.style.transform=facingTransform(p.facing);};
          button.addEventListener('mouseenter',preview);button.addEventListener('mouseleave',restore);
          button.addEventListener('focus',preview);button.addEventListener('blur',restore);
        }
        const description=dir>=0?coord(r,c)+' · rotate '+pieceName(p)+' '+facingNames[displayedFacing(dir)]:
          coord(r,c)+(goal?' objective':'')+(piece?' · '+playerName(piece.owner)+' '+pieceName(piece):' · empty');
        button.title=description;button.setAttribute('aria-label',description);button.setAttribute('aria-pressed',String(!!piece&&piece.id===selectedId));
        if(piece){
          button.dataset.pieceId=String(piece.id);
          const img=doc.createElement('img');img.src='/pieces/'+piece.type+'_'+(piece.owner===0?'black':'white')+'.png';
          img.alt='';img.draggable=false;img.style.transform=facingTransform(piece.facing);button.appendChild(img);
          if(piece.id===selectedId)selectedImage=img;
          button.addEventListener('pointerdown',event=>startDrag(event,button,piece,true));
        }
        if(focused?.classList.contains('board-square')&&focused.dataset.row===String(r)&&
          focused.dataset.col===String(c))nextFocus=button;
        button.addEventListener('click',()=>attempt(()=>selectSquare(r,c)));e.grid.appendChild(button);
      }
      e.ranks.replaceChildren();for(let vr=0;vr<G.ROWS;vr++){const node=doc.createElement('span');node.textContent=String(G.ROWS-fromView(vr,0)[0]);e.ranks.appendChild(node);}
      e.files.replaceChildren();for(let vc=0;vc<G.COLS;vc++){const node=doc.createElement('span');node.textContent=coord(0,fromView(0,vc)[1])[0];e.files.appendChild(node);}
      e.edit.setAttribute('aria-pressed',String(mode==='edit'));e.play.setAttribute('aria-pressed',String(mode==='play'));
      e.editor.hidden=mode!=='edit';e.turn.value=String(mode==='edit'?setup.turn:state.turn);e.turn.disabled=mode!=='edit';e.opening.checked=setup.opening;e.opening.disabled=mode!=='edit'||setup.turn!==0;
      e.help.textContent=mode==='edit'?'Drag pieces onto, around, or off the board. Select a piece twice, then choose an adjacent square to rotate.':'Select a piece to move or capture. Click it again to rotate.';
      e.status.textContent=mode==='edit'?'Edit position':state.over?(state.draw?'Draw':playerName(state.winner)+' wins'):playerName(state.turn)+' to play';
      e.budget.textContent=mode==='edit'?playerName(setup.turn)+' to move · '+state.pieces.filter(p=>!p.removed).length+' pieces':state.over?'Return to Edit or step back to explore.':'Moves '+state.budget.moves+' · Rotation '+(state.budget.rotate?'ready':'used')+' · Attack '+(state.budget.attack?'ready':'used');
      if(typeof tool==='object')e.help.textContent='Choose a square for the '+playerName(tool.owner)+' '+pieceName(tool)+'.';
      if(tool==='erase')e.help.textContent='Choose a piece to remove.';
      if(rotating)e.help.textContent='Choose an adjacent square to set the facing. Press Esc to cancel.';
      e.select.setAttribute('aria-pressed',String(tool==='select'));e.erase.setAttribute('aria-pressed',String(tool==='erase'));
      e.back.disabled=mode!=='play'||historyIndex<=0;e.forward.disabled=mode!=='play'||historyIndex>=history.length-1;e.end.disabled=mode!=='play'||state.over;
      e.notice.hidden=!notice;e.notice.textContent=notice;e.notice.classList.toggle('is-error',noticeError);
      renderPalette();renderHistory();
      const frame=mode==='play'?history[historyIndex]:null;
      const analysisState=frame?frame.analysisState:B.preparePlay(state,setup);
      const hold=!!frame && frame.state!==frame.analysisState;
      panel.setPosition(analysisState,{flipped,hold});
      nextFocus?.focus({preventScroll:true});
    }
    function setTool(next){if(mode!=='edit')return false;if(typeof next==='object'){if((next.owner!==0&&next.owner!==1)||!G.TYPES[next.type])throw new Error('Choose a valid piece.');tool={owner:next.owner,type:next.type};}else{if(next!=='select'&&next!=='erase')throw new Error('Unknown editing tool.');tool=next;}selectedId=null;rotatingPosition=null;message('');render();return true;}
    function placeEditedPiece(piece,r,c){
      const next=B.setPiece(state,{...piece,r,c});
      selectedId=G.pieceAt(next,r,c).id;
      tool='select';
      return editState(next,pieceName(piece)+' placed on '+coord(r,c)+'.');
    }
    function moveEditedPiece(piece,r,c){
      const next=B.movePiece(state,piece.id,r,c);
      selectedId=piece.id;
      tool='select';
      return editState(next,pieceName(piece)+' moved to '+coord(r,c)+'.');
    }
    function removeEditedPiece(piece){
      selectedId=null;
      return editState(B.removePiece(state,piece.r,piece.c),pieceName(piece)+' removed.');
    }
    function selectSquare(r,c){
      if(!Number.isInteger(r)||!Number.isInteger(c)||!G.inB(r,c))throw new Error('Choose a board square.');
      const target=pieceAt(r,c),p=selected();
      if(mode==='edit'){
        if(tool==='erase')return target?removeEditedPiece(target):false;
        if(typeof tool==='object')return placeEditedPiece(tool,r,c);
        if(rotatingPosition===state&&p){
          const dir=adjacentDirection(p,r,c);
          return dir>=0?rotateSelected(dir):cancelRotation();
        }
        if(target&&target.id===selectedId){
          rotatingPosition=state;message('');render();return true;
        }
        if(target){selectedId=target.id;message('');render();return true;}
        if(p)return moveEditedPiece(p,r,c);
        selectedId=null;message('');render();return true;
      }
      if(state.over)return false;
      if(rotatingPosition===state&&p){
        const dir=adjacentDirection(p,r,c);
        return dir>=0?play({t:'rotate',id:p.id,dir}):cancelRotation();
      }
      if(target&&target.id===selectedId&&state.budget.rotate){
        rotatingPosition=state;message('');render();return true;
      }
      if(p){const action=R.actions(state).find(a=>a.id===p.id&&(a.t==='move'||a.t==='attack')&&a.r===r&&a.c===c);if(action)return play(action);}
      selectedId=target&&target.owner===state.turn?target.id:null;message('');render();return true;
    }
    function cancelRotation(){
      rotatingPosition=null;message('');render();return true;
    }
    function setSetupOptions(turn,opening){
      if(mode!=='edit')return false;
      if(turn!==0&&turn!==1)throw new Error('Choose Black or White.');
      setup={turn,opening:!!opening};
      state=B.preparePlay(state,setup);
      message('');render();return true;
    }
    function resetHistory(){
      const initial=R.snapshot(state);
      history=[{state:initial,analysisState:initial,action:null}];
      historyIndex=0;
    }
    function startPlay(){
      if(mode==='play')return true;
      if(!state.pieces.some(p=>!p.removed)){message('Place at least one piece before entering Play.',true);render();return false;}
      state=B.preparePlay(state,setup);resetHistory();mode='play';tool='select';selectedId=null;message('');render();return true;
    }
    function editCurrent(){
      if(mode==='edit')return true;
      const opening=historyIndex===0?setup.opening:!!state.firstTurn[0];
      setup={turn:state.turn,opening};
      mode='edit';tool='select';selectedId=null;history=[];historyIndex=0;
      message('Edit the current position. Play will start a new line.');render();return true;
    }
    function play(action){
      if(mode!=='play')return false;
      const before=state,next=R.applyAction(before,action),position=R.snapshot(next);
      // Keep each history entry tied to its turn's committed analysis position.
      const analysisState=action.t==='endTurn'||next.over?position:history[historyIndex].analysisState;
      const label=action.t==='endTurn'?null:N.formatAction(before,action);
      const entry={state:position,analysisState,label,player:before.turn,action:{...action}};
      history=history.slice(0,historyIndex+1);history.push(entry);historyIndex=history.length-1;
      state=next;selectedId=null;message('');render();return true;
    }
    function jumpTo(index){if(mode!=='play'||!Number.isInteger(index)||index<0||index>=history.length)return false;historyIndex=index;state=R.snapshot(history[index].state);selectedId=null;message('');render();return true;}
    function rotateSelected(dir){if(mode!=='edit')return false;const p=selected();if(!p)return false;if(!Number.isInteger(dir)||dir<0||dir>3)throw new Error('Choose a cardinal facing.');return editState(B.rotatePiece(state,p.id,dir),pieceName(p)+' facing updated.');}
    function deleteSelected(){const p=selected();return mode==='edit'&&p?removeEditedPiece(p):false;}
    function loadPreset(id){state=B.preset(id);mode='edit';tool='select';selectedId=null;history=[];historyIndex=0;setup={turn:state.turn,opening:!!state.firstTurn[0]};e.preset.value=id;updateDescription();message('Preset loaded.');render();return true;}
    function clearBoard(){mode='edit';tool='select';selectedId=null;return editState(B.clear(state),'Board cleared. Choose a piece to start building.');}
    function flip(){flipped=!flipped;render();return true;}
    function updateDescription(){const meta=presets.find(p=>p.id===e.preset.value);e.description.textContent=meta?meta.description:'';}
    presets.forEach(p=>{const option=doc.createElement('option');option.value=p.id;option.textContent=p.label;e.preset.appendChild(option);});e.preset.value=presets.some(p=>p.id===initialPreset)?initialPreset:presets[0].id;updateDescription();
    e.edit.addEventListener('click',()=>attempt(editCurrent));e.play.addEventListener('click',()=>attempt(startPlay));e.select.addEventListener('click',()=>attempt(()=>setTool('select')));e.erase.addEventListener('click',()=>attempt(()=>setTool('erase')));
    e.turn.addEventListener('change',()=>attempt(()=>setSetupOptions(+e.turn.value,e.opening.checked)));e.opening.addEventListener('change',()=>attempt(()=>setSetupOptions(+e.turn.value,e.opening.checked)));
    e.load.addEventListener('click',()=>attempt(()=>loadPreset(e.preset.value)));e.preset.addEventListener('change',updateDescription);e.clear.addEventListener('click',()=>attempt(clearBoard));e.flip.addEventListener('click',()=>attempt(flip));
    e.back.addEventListener('click',()=>attempt(()=>jumpTo(historyIndex-1)));e.forward.addEventListener('click',()=>attempt(()=>jumpTo(historyIndex+1)));e.end.addEventListener('click',()=>attempt(()=>play({t:'endTurn'})));
    function keydown(event){
      if(event.target&&['INPUT','SELECT','TEXTAREA'].includes(event.target.tagName))return;
      if(event.key==='Escape'){
        if(drag){cancelActiveDrag();return;}
        if(rotatingPosition===state){cancelRotation();return;}
        selectedId=null;if(mode==='edit')tool='select';message('');render();
      }else if(mode==='edit'&&(event.key==='Delete'||event.key==='Backspace')&&selected()){
        event.preventDefault();attempt(deleteSelected);
      }
    }
    const documentListeners={pointerdown:clearClickSuppression,pointermove:moveDrag,pointerup:finishDrag,
      pointercancel:cancelPointerDrag,lostpointercapture:cancelPointerDrag,click:ignoreDropClick,keydown};
    for(const [name,listener] of Object.entries(documentListeners))doc.addEventListener(name,listener,true);
    view?.addEventListener('blur',cancelActiveDrag);
    render();
    return{
      getState(){return{mode,tool:typeof tool==='object'?{...tool}:tool,selectedId,flipped,position:R.snapshot(state),setup:{...setup},historyIndex,historyLength:history.length,canUndo:mode==='play'&&historyIndex>0,canRedo:mode==='play'&&historyIndex<history.length-1,history:history.map(entry=>({label:entry.label,player:entry.player,action:entry.action?{...entry.action}:null}))};},
      setTool:value=>attempt(()=>setTool(value)),selectSquare:(r,c)=>attempt(()=>selectSquare(r,c)),setSetupOptions:(turn,opening)=>attempt(()=>setSetupOptions(turn,opening)),startPlay:()=>attempt(startPlay),editCurrent:()=>attempt(editCurrent),play:action=>attempt(()=>play(action)),undo:()=>attempt(()=>jumpTo(historyIndex-1)),redo:()=>attempt(()=>jumpTo(historyIndex+1)),rotateSelected:dir=>attempt(()=>rotateSelected(dir)),deleteSelected:()=>attempt(deleteSelected),loadPreset:id=>attempt(()=>loadPreset(id)),clearBoard:()=>attempt(clearBoard),flip:()=>attempt(flip),
      destroy(){
        clearDrag();
        for(const [name,listener] of Object.entries(documentListeners))doc.removeEventListener(name,listener,true);
        view?.removeEventListener('blur',cancelActiveDrag);
        if(panel.destroy)panel.destroy();
      }
    };
  }
  return{create};
});
