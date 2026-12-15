(function (root, factory) {
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.ContactRoomAnalysis=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';

  // Only the server's authorized, committed snapshot is an analysis input.
  // The surrounding live board may be partway through a move/rotation/attack.
  function resolve(state){
    const frame=state&&state.analysis;
    if(!frame||frame.allowed!==true)return{allowed:false,position:null,revision:null,reason:frame&&frame.allowed===false?'players-disabled':'unavailable'};
    const source=frame.position;
    if(!source||!Array.isArray(source.pieces)||!Array.isArray(source.firstTurn)||!Array.isArray(source.moved)||!Array.isArray(source.objectives)||!source.budget||(source.turn!==0&&source.turn!==1))return{allowed:false,position:null,revision:null,reason:'unavailable'};
    const position=JSON.parse(JSON.stringify(source));
    // A public game result is not a new engine calculation. The panel cancels
    // its Worker and displays the actual result, even if it ends mid-turn.
    if(frame.over===true&&frame.draw===true){
      position.over=true;position.draw=true;position.winner=null;
    }else if(frame.over===true&&(frame.winner===0||frame.winner===1)){
      position.over=true;position.winner=frame.winner;
    }
    return{allowed:true,position,revision:frame.revision,reason:null};
  }

  function create(options){
    const panel=options.panel,notice=options.notice,timingNote=options.timingNote;
    function clear(){
      panel.setAccess(false);panel.setPosition(null);
      if(notice){notice.hidden=true;notice.textContent='';}
      if(timingNote)timingNote.hidden=true;
    }
    function update(state,view){
      const access=resolve(state);
      if(!access.allowed){
        clear();
        if(notice&&access.reason==='players-disabled'){
          notice.textContent='Evaluation is disabled for players in this room.';
          notice.hidden=false;
        }
        return access;
      }
      if(notice){notice.hidden=true;notice.textContent='';}
      if(timingNote)timingNote.hidden=false;
      const {position}=access;
      const liveBudget=!position.over&&state.turn===position.turn?state.budget:null;
      const hold=!!liveBudget&&(liveBudget.moves!==position.budget.moves||
        liveBudget.rotate!==position.budget.rotate||liveBudget.attack!==position.budget.attack);
      panel.setAccess(true);panel.setPosition(position,{...view,hold});
      return access;
    }
    clear();
    return{update,clear};
  }
  return{resolve,create};
});
