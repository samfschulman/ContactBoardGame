(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory(require('../game'),require('../engine/rules'));
  else root.ContactNotation=factory(root.ContactGame,root.ContactRules);
})(typeof globalThis!=='undefined'?globalThis:this,function(G,R){
  'use strict';
  const LETTERS=Object.freeze({sprinter:'S',kicker:'K',lancer:'L',crusher:'C',blocker:'B'});
  const ACTION_LABELS=Object.freeze({rotate:'Rotate ',attack:'Capture '});
  const fileLetter=c=>String.fromCharCode(97+c);
  function coordinate(r,c){
    if(!G.inB(r,c)||!Number.isInteger(r)||!Number.isInteger(c))throw new Error('Square is outside the board.');
    // Canonical rows run from Black's home to White's home. Notation never flips.
    return fileLetter(c)+(G.ROWS-r);
  }
  function rotationArrow(from,to){
    const delta=(((to-from)%4)+4)%4;
    return delta===1?'>':delta===2?'V':delta===3?'<':'';
  }
  function formatAction(state,action){
    if(action.t==='endTurn')return 'End turn';
    const piece=state.pieces.find(p=>p.id===action.id&&!p.removed);
    if(!piece||!Object.hasOwn(LETTERS,piece.type))throw new Error('No piece for notation.');
    const letter=LETTERS[piece.type];
    if(action.t==='rotate'){
      const arrow=rotationArrow(piece.facing,action.dir);
      return letter+coordinate(piece.r,piece.c)+(arrow||' (no change)');
    }
    if(action.t!=='move'&&action.t!=='attack')throw new Error('Unknown notation action.');
    // Only pieces which could perform this action NOW cause ambiguity. Spent
    // movement, shields, blocking pieces and the remaining budget all matter.
    const candidates=new Set(R.actions(state).filter(a=>a.t===action.t&&a.r===action.r&&a.c===action.c).map(a=>a.id));
    const others=state.pieces.filter(p=>!p.removed&&p.id!==piece.id&&p.owner===piece.owner&&p.type===piece.type&&candidates.has(p.id));
    let qualifier='';
    if(others.length){
      const file=fileLetter(piece.c),rank=String(G.ROWS-piece.r);
      qualifier=others.every(p=>p.c!==piece.c)?file:others.every(p=>p.r!==piece.r)?rank:file+rank;
    }
    return letter+qualifier+(action.t==='attack'?'x':'')+coordinate(action.r,action.c);
  }
  function formatTurn(state,actions,{labelSpecialActions=false}={}){
    let next=R.snapshot(state);
    const text=[];
    for(const action of actions||[]){
      const label=labelSpecialActions?(ACTION_LABELS[action.t]??''):'';
      text.push(label+formatAction(next,action));
      next=R.applyAction(next,action,{validate:false});
    }
    return text.join(' · ')||'End turn';
  }
  function formatLine(pv,state){
    let next=R.snapshot(state);
    return(pv||[]).map(turn=>{
      const text=[];
      for(const action of turn.actions||[]){
        text.push(formatAction(next,action));
        next=R.applyAction(next,action,{validate:false});
      }
      return{player:turn.player,text:text.join(' · ')||'End turn'};
    });
  }
  return{LETTERS,coordinate,rotationArrow,formatAction,formatTurn,formatLine};
});
