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
  let movementBoard;
  for(const p of state.pieces){
    if(p.removed || p.owner !== state.turn) continue;
    if(state.budget.moves > 0 && !state.moved.includes(p.id)){
      if(!movementBoard) movementBoard=G.movementBoard(state);
      for(const [r,c] of G.moveOptions(state,p,movementBoard)) out.push({t:'move',id:p.id,r,c});
    }
    if(state.budget.attack){
      if(!movementBoard) movementBoard=G.movementBoard(state);
      for(const [r,c] of G.attackOptions(state,p,movementBoard)) out.push({t:'attack',id:p.id,r,c});
    }
    if(state.budget.rotate){
      // Generate one action per distinct shield pattern, excluding the current pattern.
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
      if(!G.rotationChangesShields(p,action.dir)) throw new Error('Rotation must change shield directions.');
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

// A direct claim gains an objective without vacating another one.
function objectiveClaims(state){
  if(state.over || state.budget.moves<=0) return [];
  const square=(r,c)=>r*G.COLS+c;
  const board=G.movementBoard(state);
  const goals=state.objectives || G.OBJECTIVES;
  const targets=goals.filter(([r,c])=>!board[square(r,c)]);
  if(!targets.length) return [];
  const claims=[];
  for(const p of state.pieces){
    if(p.removed || p.owner!==state.turn || state.moved.includes(p.id) ||
      goals.some(([r,c])=>r===p.r && c===p.c)) continue;
    const withinReach=targets.filter(([r,c])=>Math.abs(p.r-r)+Math.abs(p.c-c)<=G.TYPES[p.type].pips);
    if(!withinReach.length) continue;
    for(const [r,c] of G.moveOptions(state,p,board)){
      if(withinReach.some(([gr,gc])=>r===gr && c===gc)) claims.push({t:'move',id:p.id,r,c});
    }
  }
  return claims;
}

// Find a win before the other player can act. A rotation can be placed just
// before its attack because facing never changes where a piece can move.
function findWinningTurn(state, check){
  if(state.over) return null;
  const goals=state.objectives || G.OBJECTIVES;
  const side=state.turn;
  const distance=(p,r,c)=>Math.abs(p.r-r)+Math.abs(p.c-c);
  const canReach=(p,r,c,extra=0)=>distance(p,r,c)<=G.TYPES[p.type].pips+extra;
  const onGoal=p=>goals.some(([r,c])=>p.r===r && p.c===c);

  function winningNeeds(position, remaining){
    const budget=position.budget;
    const board=G.movementBoard(position);
    const empty=[];
    let defended=null;
    for(const [r,c] of goals){
      const holder=board[r*G.COLS+c];
      if(!holder) {
        empty.push([r,c]);
        if(empty.length>budget.moves) return null;
      }
      else if(holder.owner!==side){
        if(!budget.attack || defended) return null;
        defended=holder;
      }
    }
    const minimum=empty.length+Number(!!defended);
    if(minimum>remaining) return null;

    const own=position.pieces.filter(p=>!p.removed && p.owner===side);
    if(own.length<goals.length) return null;
    const movers=budget.moves>0 ? own.filter(p=>!position.moved.includes(p.id)) : [];
    if(movers.length<empty.length) return null;
    // Ignore blockers for these lower bounds. A capture can shift an attacker
    // one square before it spends its normal move to reach an empty goal.
    const attackStep=Number(budget.attack);
    for(const [r,c] of empty){
      if(!movers.some(p=>canReach(p,r,c,attackStep))) return null;
    }
    if(defended){
      const shields=G.shieldDirs(defended);
      const reachable=G.DR.some((dr,d)=>{
        const r=defended.r-dr,c=defended.c-G.DC[d];
        if(!G.inB(r,c) || shields.includes((d+2)%4)) return false;
        const occupant=board[r*G.COLS+c];
        if(occupant && occupant.owner!==side) return false;
        const canFace=p=>budget.rotate || G.shieldDirs(p).includes(d);
        return Boolean(occupant && canFace(occupant)) ||
          movers.some(p=>canFace(p) && canReach(p,r,c));
      });
      if(!reachable) return null;
    }
    return {empty,defended,own,movers,minimum,board};
  }

  function find(position, remaining, needs){
    if(check) check();
    if(position.over) return position.winner===side ? [] : null;
    needs=needs || winningNeeds(position,remaining);
    if(!needs || needs.minimum>remaining) return null;
    if(!needs.minimum) return [];
    const {empty,defended,own,movers,minimum,board}=needs;
    const budget=position.budget;

    // If a goal is held by the enemy, the only capture must land there.
    if(budget.attack && remaining>empty.length){
      for(const p of own){
        if(empty.length===budget.moves && onGoal(p)) continue;
        const shields=G.shieldDirs(p);
        for(let dir=0;dir<G.DR.length;dir++){
          const r=p.r+G.DR[dir],c=p.c+G.DC[dir];
          if(!G.inB(r,c)) continue;
          const victim=defended || board[r*G.COLS+c];
          if(!victim || victim.owner===side || victim.r!==r || victim.c!==c || G.shieldDirs(victim).includes((dir+2)%4)) continue;
          const attack={t:'attack',id:p.id,r,c};
          let from=position,rotation=null;
          if(!shields.includes(dir)){
            if(!budget.rotate || remaining<=empty.length+1) continue;
            // Every piece has a shield on its front. No further friendly
            // attack is possible, so a single legal facing suffices here.
            rotation={t:'rotate',id:p.id,dir};
          }
          if(!empty.length && defended && !onGoal(p)) return rotation ? [rotation,attack] : [attack];
          if(rotation) from=applyAction(position,rotation,{validate:false});
          const next=applyAction(from,attack,{validate:false});
          const tail=find(next,remaining-(rotation ? 2 : 1));
          if(tail) return rotation ? [rotation,attack,...tail] : [attack,...tail];
        }
      }
    }

    const objectiveMoves=[], setupMoves=[];
    const spareMoves=budget.moves>empty.length && remaining>minimum;
    for(const p of movers){
      const holdsGoal=onGoal(p);
      if(!spareMoves && holdsGoal) continue;
      if(!spareMoves && !empty.some(([r,c])=>canReach(p,r,c))) continue;
      for(const [r,c] of G.moveOptions(position,p,board)){
        const move={t:'move',id:p.id,r,c};
        if(empty.some(([goalR,goalC])=>r===goalR && c===goalC)) {
          if(empty.length===1 && !defended && !holdsGoal) return [move];
          objectiveMoves.push(move);
        }
        else if(spareMoves) setupMoves.push(move);
      }
    }
    for(const move of objectiveMoves.concat(setupMoves)){
      const tail=find(applyAction(position,move,{validate:false}),remaining-1);
      if(tail) return [move,...tail];
    }
    return null;
  }

  if(check) check();
  const captureActions=state.budget.attack ? 1+Number(state.budget.rotate) : 0;
  const maxActions=state.budget.moves+captureActions;
  const needs=winningNeeds(state,maxActions);
  if(!needs) return null;
  for(let limit=needs.minimum;limit<=maxActions;limit++){
    const line=find(state,limit,needs);
    if(line) return line;
  }
  return null;
}

// A capture may need one movement into contact, one rotation, or both.
function captureSequences(state, check){
  if(state.over || !state.budget.attack) return [];
  const side=state.turn;
  const board=G.movementBoard(state);
  const square=(r,c)=>r*G.COLS+c;
  const goals=(state.objectives || G.OBJECTIVES).map(([r,c])=>square(r,c));
  const missing=goals.filter(goal=>board[goal]?.owner!==side);
  if(!missing.length) return [];

  const movers=state.budget.moves>0 ? state.pieces.filter(p=>
    !p.removed && p.owner===side && !state.moved.includes(p.id)) : [];
  const reachable=new Map();
  const sequences=[];
  for(const victim of state.pieces){
    if(victim.removed || victim.owner===side) continue;
    if(check) check();
    const shields=G.shieldDirs(victim);
    for(let dir=0;dir<G.DR.length;dir++){
      const r=victim.r-G.DR[dir],c=victim.c-G.DC[dir];
      if(!G.inB(r,c) || shields.includes((dir+2)%4)) continue;
      const source=square(r,c), occupant=board[source];
      if(occupant && occupant.owner!==side) continue;
      for(const p of occupant ? [occupant] : movers){
        const faces=G.shieldDirs(p).includes(dir);
        if(!faces && !state.budget.rotate) continue;
        const line=[];
        if(!occupant){
          if(Math.abs(p.r-r)+Math.abs(p.c-c)>G.TYPES[p.type].pips) continue;
          // A movement that takes the last objective ends the game before capture.
          if(missing.length===1 && missing[0]===source && !goals.includes(square(p.r,p.c))) continue;
          if(!reachable.has(p.id)){
            reachable.set(p.id,new Set(G.moveOptions(state,p,board).map(([row,col])=>square(row,col))));
          }
          if(!reachable.get(p.id).has(source)) continue;
          line.push({t:'move',id:p.id,r,c});
        }
        if(!faces) line.push({t:'rotate',id:p.id,dir});
        line.push({t:'attack',id:p.id,r:victim.r,c:victim.c});
        sequences.push(line);
      }
    }
  }
  return sequences;
}

return {snapshot,actions,applyAction,stateKey,assertLegal,findWinningTurn,captureSequences,objectiveClaims};
});
