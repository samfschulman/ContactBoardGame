(function(root, factory){
  if(typeof module === 'object' && module.exports) module.exports = factory(require('../game'));
  else root.ContactRules = factory(root.ContactGame);
})(typeof globalThis !== 'undefined' ? globalThis : this, function(G){
'use strict';

if(!G) throw new Error('ContactGame must be loaded before ContactRules.');

// Deliberately excludes room, authentication, clocks and chat metadata. The
// engine and the server operate on the same canonical game-state contract.
function snapshot(state){
  if(!state || !Array.isArray(state.pieces)) throw new Error('Invalid game state.');
  return {
    pieces: state.pieces.map(p => ({
      id:p.id, owner:p.owner, type:p.type, r:p.r, c:p.c,
      facing:p.facing, removed:!!p.removed,
    })),
    turn:state.turn,
    firstTurn:[!!state.firstTurn[0], !!state.firstTurn[1]],
    budget:{moves:state.budget.moves, rotate:!!state.budget.rotate, attack:!!state.budget.attack},
    moved:state.moved.slice(),
    winner:state.winner == null ? null : state.winner,
    over:!!state.over,
    draw:!!state.draw,
    objectives:(state.objectives || G.OBJECTIVES).map(o => o.slice()),
  };
}

function actions(state){
  if(state.over) return [];
  const out=[];
  for(const p of state.pieces){
    if(p.removed || p.owner !== state.turn) continue;
    if(state.budget.moves > 0 && !state.moved.includes(p.id)){
      for(const [r,c] of G.moveOptions(state,p)) out.push({t:'move',id:p.id,r,c});
    }
    if(state.budget.attack){
      for(const [r,c] of G.attackOptions(state,p)) out.push({t:'attack',id:p.id,r,c});
    }
    if(state.budget.rotate){
      // Equivalent lancer facings need not be searched twice. The server still
      // accepts every cardinal facing, including a rotation to the same facing.
      const seen=new Set([G.shieldDirs(p).slice().sort().join(',')]);
      for(let dir=0;dir<4;dir++){
        const key=G.shieldDirs({...p,facing:dir}).sort().join(',');
        if(!seen.has(key)){seen.add(key);out.push({t:'rotate',id:p.id,dir});}
      }
    }
  }
  out.push({t:'endTurn'});
  return out;
}

function assertLegal(state,action){
  if(!action || typeof action !== 'object') throw new Error('Invalid action.');
  if(state.over) throw new Error('Game is over.');
  if(action.t === 'endTurn') return;
  const p=state.pieces.find(p => p.id === action.id);
  if(!p || p.removed || p.owner !== state.turn) throw new Error('Bad piece.');
  switch(action.t){
    case 'move':
      if(state.budget.moves <= 0) throw new Error('No moves left this turn.');
      if(state.moved.includes(p.id)) throw new Error('That piece already moved this turn.');
      if(!G.moveOptions(state,p).some(([r,c]) => r === action.r && c === action.c)) throw new Error('Illegal move.');
      break;
    case 'attack':
      if(!state.budget.attack) throw new Error('Attack already used this turn.');
      if(!G.attackOptions(state,p).some(([r,c]) => r === action.r && c === action.c)) throw new Error('Illegal attack.');
      break;
    case 'rotate':
      if(!state.budget.rotate) throw new Error('Rotation already used this turn.');
      if(!Number.isInteger(action.dir)) throw new Error('Rotation requires an integer facing.');
      break;
    default: throw new Error('Unknown action.');
  }
}

// The internal generated-action path shares untouched pieces/objectives to
// avoid allocating a whole army for each search node. Treat both states as
// immutable. Public calls validate and return a fully detached snapshot.
function applyAction(state,action,options){
  const validate=!options || options.validate !== false;
  if(validate) assertLegal(state,action);
  const next=validate ? snapshot(state) : {
    pieces:state.pieces.slice(), turn:state.turn,
    firstTurn:state.firstTurn.slice(), budget:{...state.budget},
    moved:state.moved.slice(), winner:state.winner, over:state.over, draw:!!state.draw,
    objectives:state.objectives,
  };
  if(action.t === 'endTurn'){
    G.endTurn(next);
    return next;
  }
  const index=next.pieces.findIndex(p => p.id === action.id);
  const p=next.pieces[index]={...next.pieces[index]};
  switch(action.t){
    case 'move':
      p.r=action.r;p.c=action.c;
      next.moved.push(p.id);next.budget.moves--;
      G.checkWin(next);
      break;
    case 'attack': {
      const targetIndex=next.pieces.findIndex(x => !x.removed && x.r === action.r && x.c === action.c);
      next.pieces[targetIndex]={...next.pieces[targetIndex],removed:true};
      p.r=action.r;p.c=action.c;next.budget.attack=false;
      G.checkWin(next);
      break;
    }
    case 'rotate':
      p.facing=((action.dir%4)+4)%4;next.budget.rotate=false;
      break;
    default: throw new Error('Unknown action.');
  }
  return next;
}

function stateKey(state){
  const pieces=state.pieces.slice().sort((a,b) => a.id-b.id).map(p =>
    [p.id,p.owner,p.type,p.removed?1:0,p.r,p.c,p.facing].join(',')).join(';');
  return [state.turn,state.firstTurn.map(Number).join(','),
    [state.budget.moves,+state.budget.rotate,+state.budget.attack].join(','),
    state.moved.slice().sort((a,b)=>a-b).join(','),
    state.over?1:0,state.winner == null?'':state.winner,state.draw?1:0,
    state.objectives.map(o=>o.join(',')).join(';'),pieces].join('|');
}

return {snapshot,actions,applyAction,stateKey,assertLegal};
});
