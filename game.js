// ---------- Constants ----------
const ROWS = 11, COLS = 9;
const OBJECTIVES = [[5,1],[5,4],[5,7]];
const DR = [-1,0,1,0];            // N E S W
const DC = [0,1,0,-1];

const TYPES = {
  kicker:   { pips:2, shields:[0],       name:'Kicker'   },
  sprinter: { pips:3, shields:[0],       name:'Sprinter' },
  lancer:   { pips:2, shields:[0,2],     name:'Lancer'   },
  blocker:  { pips:1, shields:[0,1],     name:'Blocker'  },
  crusher:  { pips:1, shields:[0,1,3],   name:'Crusher'  },
};

// Starting facing per NEAR-row position (board columns 1..7). 0=N,1=E,2=S,3=W.
const NEAR_FACING = {
  0: [2, 1, 2, 2, 2, 2, 2],
  1: [0, 0, 0, 0, 0, 3, 0],
};

const BLACK_NEAR = ['kicker','blocker','kicker','crusher','kicker','blocker','kicker'];
const BLACK_BACK = ['sprinter','lancer','sprinter','lancer','sprinter'];

// ---------- Pure helpers ----------
const inB = (r,c) => r>=0 && r<ROWS && c>=0 && c<COLS;
const shieldDirs = p => TYPES[p.type].shields.map(s => (s + p.facing) % 4);

function occupied(s){
  const set = new Set();
  for(const p of s.pieces) if(!p.removed) set.add(p.r+','+p.c);
  return set;
}

function pieceAt(s,r,c){
  return s.pieces.find(p => !p.removed && p.r===r && p.c===c);
}

function moveOptions(s, piece){
  const pips = TYPES[piece.type].pips, occ = occupied(s);
  const out = [];
  const seen = new Set(piece.r+','+piece.c);
  const stack = [[piece.r, piece.c, 0]];
  while(stack.length){
    const [r, c, steps] = stack.pop();
    if(steps >= pips) continue;
    for(let d=0; d<4; d++){
      const nr = r+DR[d], nc = c+DC[d];
      if(!inB(nr,nc) || occ.has(nr+','+nc)) continue;
      const k = nr+','+nc;
      if(seen.has(k)) continue;
      seen.add(k); out.push([nr,nc]);
      stack.push([nr,nc, steps+1]);
    }
  }
  return out;
}

function attackOptions(s, piece){
  const out = [], myShields = shieldDirs(piece);
  for(let d=0; d<4; d++){
    const nr = piece.r+DR[d], nc = piece.c+DC[d];
    if(!inB(nr,nc)) continue;
    const def = pieceAt(s,nr,nc);
    if(!def || def.owner === piece.owner) continue;
    if(!myShields.includes(d)) continue;
    if(shieldDirs(def).includes((d+2)%4)) continue;
    out.push([nr,nc]);
  }
  return out;
}

function checkWin(s){
  for(const p of [0,1]){
    if(s.objectives.every(([r,c]) =>
      s.pieces.some(x => !x.removed && x.owner===p && x.r===r && x.c===c))){
      s.winner = p; s.over = true; return true;
    }
  }
  return false;
}

function hasAttack(s, player){
  return s.pieces.some(x => !x.removed && x.owner===player && attackOptions(s,x).length);
}

function budgetFor(p, first){
  return first ? {moves:1, rotate:true, attack:true}
               : {moves:2, rotate:true,  attack:true };
}

function freshState(){
  const pieces = []; let id = 0;
  const add = (owner, type, r, c, facing) =>
    pieces.push({id:id++, owner, type, r, c, facing, removed:false});
  BLACK_NEAR.forEach((t,c)=>add(0,t,1,c+1,NEAR_FACING[0][c]));
  BLACK_BACK.forEach((t,c)=>add(0,t,0,c+2,2));
  BLACK_NEAR.forEach((t,c)=>add(1,t,9,c+1,NEAR_FACING[1][c]));
  BLACK_BACK.forEach((t,c)=>add(1,t,10,c+2,0));
  return { pieces, turn:0, firstTurn:[true,false], budget:budgetFor(0,true),
           moved:[], winner:null, over:false, objectives:OBJECTIVES };
}

function endTurn(s){
  if(s.over) return;
  s.firstTurn[s.turn] = false;
  s.turn = 1 - s.turn;
  s.budget = budgetFor(s.turn, s.firstTurn[s.turn]);
  s.moved = [];
}

module.exports = {
  ROWS, COLS, OBJECTIVES, DR, DC, TYPES,
  inB, shieldDirs, occupied, pieceAt,
  moveOptions, attackOptions, checkWin, hasAttack,
  budgetFor, freshState, endTurn,
};
