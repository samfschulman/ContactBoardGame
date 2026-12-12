(function(root,factory){
  if(typeof module==='object' && module.exports) module.exports=factory(require('../game'),require('../engine/rules'));
  else root.ContactAnalysisBoardState=factory(root.ContactGame,root.ContactRules);
})(typeof globalThis!=='undefined'?globalThis:this,function(Game,Rules){
  'use strict';
  if(!Game || !Rules) throw new Error('ContactGame and ContactRules must be loaded before ContactAnalysisBoardState.');
  const owns=(object,key)=>Object.prototype.hasOwnProperty.call(object,key);
  const white=(type,r,c,facing=0)=>({owner:1,type,r,c,facing});
  const whiteFront=Game.ROWS-2,whiteBack=Game.ROWS-1;
  function freeze(value){
    if(value && typeof value==='object' && !Object.isFrozen(value)){
      Object.values(value).forEach(freeze);Object.freeze(value);
    }
    return value;
  }
  function mirrored(whitePieces){
    return freeze({objectives:Game.OBJECTIVES.map(q=>q.slice()),
      pieces:whitePieces.map(p=>({...p})).concat(whitePieces.map(p=>({
        owner:0,type:p.type,r:Game.ROWS-1-p.r,c:Game.COLS-1-p.c,facing:(p.facing+2)%4
      }))) });
  }
  const ONE_LANCER=mirrored([
    white('sprinter',whiteFront,1),white('blocker',whiteFront,2),white('lancer',whiteFront,3),
    white('sprinter',whiteFront,4),white('kicker',whiteFront,5),white('blocker',whiteFront,6,3),white('sprinter',whiteFront,7),
    white('sprinter',whiteBack,2),white('kicker',whiteBack,3),white('crusher',whiteBack,4),
    white('kicker',whiteBack,5),white('sprinter',whiteBack,6)
  ]);
  // Exact new_setup.json, including White-first piece order and tackle facings.
  const THREE_FRONT=[white('kicker',whiteFront,0),white('blocker',whiteFront,1),white('kicker',whiteFront,2),
    white('lancer',whiteFront,4),white('kicker',whiteFront,6),white('blocker',whiteFront,7,3),white('kicker',whiteFront,8)];
  const THREE_LANCERS=mirrored(THREE_FRONT.concat([
    white('sprinter',whiteBack,2),white('lancer',whiteBack,3),white('crusher',whiteBack,4),white('lancer',whiteBack,5),white('sprinter',whiteBack,6)
  ]));
  const WIDE_THREE_LANCERS=mirrored(THREE_FRONT.concat([
    white('lancer',whiteBack,2),white('sprinter',whiteBack,3),white('crusher',whiteBack,4),white('sprinter',whiteBack,5),white('lancer',whiteBack,6)
  ]));
  const PRESETS=freeze([
    {id:'original',label:'Original',description:'The game’s original starting formation.'},
    {id:'one-lancer',label:'One lancer · fast wings',description:'The earlier one-lancer trial with five sprinters on each side.'},
    {id:'three-lancers',label:'Three lancers',description:'The formation from new_setup.json, with three lancers on each side.'},
    {id:'wide-three-lancers',label:'Wide three lancers',description:'The sketched three-lancer formation with back-row lancers outside the sprinters.'},
    {id:'empty',label:'Empty board',description:'An empty board with the same objective squares.'}
  ]);
  function square(r,c){
    if(!Number.isInteger(r) || !Number.isInteger(c) || !Game.inB(r,c)) throw new Error('Square is outside the board.');
  }
  function facing(value){
    if(!Number.isInteger(value) || value<0 || value>3) throw new Error('Facing must be an integer from 0 to 3.');
  }
  function attributes(piece){
    if(!piece || typeof piece!=='object') throw new Error('Invalid piece.');
    if(piece.owner!==0 && piece.owner!==1) throw new Error('Piece owner must be 0 or 1.');
    if(!owns(Game.TYPES,piece.type)) throw new Error('Unknown piece type.');
    square(piece.r,piece.c);facing(piece.facing);
  }
  // Unlike Game.validateSetup, editing intentionally accepts zero pieces.
  function validate(state){
    if(!state || typeof state!=='object' || !Array.isArray(state.pieces)) throw new Error('Invalid board state.');
    if(state.turn!==0 && state.turn!==1) throw new Error('Turn must be 0 or 1.');
    if(!Array.isArray(state.firstTurn) || state.firstTurn.length!==2 || state.firstTurn.some(x=>typeof x!=='boolean')) throw new Error('Invalid opening-turn context.');
    if(!state.budget || !Number.isInteger(state.budget.moves) || state.budget.moves<0 || state.budget.moves>2 || typeof state.budget.rotate!=='boolean' || typeof state.budget.attack!=='boolean') throw new Error('Invalid action budget.');
    if(!Array.isArray(state.moved) || state.moved.some(id=>!Number.isSafeInteger(id) || id<0)) throw new Error('Invalid moved-piece list.');
    if(state.winner!=null && state.winner!==0 && state.winner!==1) throw new Error('Invalid winner.');
    if(typeof state.over!=='boolean' || (state.draw!==undefined && typeof state.draw!=='boolean')) throw new Error('Invalid game outcome.');
    const ids=new Set(),squares=new Set();
    for(const piece of state.pieces){
      attributes(piece);
      if(!Number.isSafeInteger(piece.id) || piece.id<0 || ids.has(piece.id)) throw new Error('Piece IDs must be unique nonnegative integers.');
      if(piece.removed!==undefined && typeof piece.removed!=='boolean') throw new Error('Invalid removed-piece flag.');
      ids.add(piece.id);
      if(!piece.removed){
        const key=piece.r+','+piece.c;
        if(squares.has(key)) throw new Error('Two active pieces occupy the same square.');
        squares.add(key);
      }
    }
    const objectives=state.objectives || Game.OBJECTIVES;
    if(!Array.isArray(objectives) || objectives.length===0) throw new Error('At least one objective square is required.');
    const goalSquares=new Set();
    for(const goal of objectives){
      if(!Array.isArray(goal) || goal.length!==2) throw new Error('Invalid objective square.');
      square(goal[0],goal[1]);const key=goal.join(',');
      if(goalSquares.has(key)) throw new Error('Objective squares must be distinct.');
      goalSquares.add(key);
    }
    return true;
  }
  function reset(state){
    validate(state);const next=Rules.snapshot(state);
    next.firstTurn=[false,false];next.budget=Game.budgetFor(false);next.moved=[];
    next.winner=null;next.over=false;next.draw=false;return next;
  }
  function active(state,id){
    if(!Number.isSafeInteger(id) || id<0) throw new Error('Invalid piece ID.');
    const piece=state.pieces.find(p=>p.id===id && !p.removed);
    if(!piece) throw new Error('Piece not found.');return piece;
  }
  function removeAt(state,r,c,exceptId){
    for(const p of state.pieces) if(!p.removed && p.id!==exceptId && p.r===r && p.c===c) p.removed=true;
  }
  function presets(){return PRESETS.map(p=>({...p}));}
  function preset(id){
    let setup;
    switch(id){
      case 'original':setup=Game.DEFAULT_SETUP;break;
      case 'one-lancer':setup=ONE_LANCER;break;
      case 'three-lancers':setup=THREE_LANCERS;break;
      case 'wide-three-lancers':setup=WIDE_THREE_LANCERS;break;
      case 'empty':setup={pieces:[],objectives:Game.OBJECTIVES};break;
      default:throw new Error('Unknown board preset.');
    }
    const result=Rules.snapshot(Game.freshState(setup));validate(result);return result;
  }
  function setPiece(state,piece){
    if(!piece || typeof piece!=='object') throw new Error('Invalid piece.');
    const input={r:piece.r,c:piece.c,owner:piece.owner,type:piece.type,
      facing:piece.facing===undefined?(piece.owner===0?2:0):piece.facing};
    attributes(input);const next=reset(state),used=new Set(next.pieces.map(p=>p.id));let id=0;
    while(used.has(id)) id++;
    removeAt(next,input.r,input.c);next.pieces.push({...input,id,removed:false});return next;
  }
  function removePiece(state,r,c){square(r,c);const next=reset(state);removeAt(next,r,c);return next;}
  function movePiece(state,id,r,c){
    square(r,c);const next=reset(state),piece=active(next,id);
    removeAt(next,r,c,id);piece.r=r;piece.c=c;return next;
  }
  function rotatePiece(state,id,dir){facing(dir);const next=reset(state);active(next,id).facing=dir;return next;}
  function clear(state){const next=reset(state);next.pieces=[];return next;}
  function preparePlay(state,options){
    options=options || {};
    const turn=options.turn===undefined?state.turn:options.turn;
    if(turn!==0 && turn!==1) throw new Error('Turn must be 0 or 1.');
    if(options.opening!==undefined && typeof options.opening!=='boolean') throw new Error('Opening must be true or false.');
    const next=reset(state),opening=turn===0 && options.opening===true;
    next.turn=turn;next.firstTurn=[opening,false];next.budget=Game.budgetFor(opening);
    Game.checkWin(next);return next;
  }
  return {presets,preset,setPiece,removePiece,movePiece,rotatePiece,clear,preparePlay,validate};
});
