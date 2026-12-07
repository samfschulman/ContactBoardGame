const express = require('express');
const http = require('http');
const path = require('path');
const { WebSocketServer } = require('ws');

const app = express();
const httpServer = http.createServer(app);
const wss = new WebSocketServer({ server: httpServer });
const PORT = process.env.PORT || 8080;

// ---------- Rules data ----------
const ROWS = 11, COLS = 9;                       // 7 play rows + 2 home rows per side
const OBJECTIVES = [[5,1],[5,4],[5,7]];          // dead-center row
const DR = [-1,0,1,0];                           // N E S W
const DC = [0,1,0,-1];
// Base shield directions as drawn in the PNGs (facing 0 = N)
const TYPES = {
  kicker:   { pips:2, shields:[0],       name:'Kicker'   },
  sprinter: { pips:3, shields:[0],       name:'Sprinter' },
  lancer:   { pips:2, shields:[0,2],     name:'Lancer'   },
  blocker:  { pips:1, shields:[0,1],     name:'Blocker'  },
  crusher:  { pips:1, shields:[0,1,3],   name:'Crusher'  },
};
// Starting facing per NEAR-row position (board columns 1..7). 0=N,1=E,2=S,3=W.
// Blockers get a distinct orientation so each has one shield toward the play
// area ("ahead") and one shield toward the centre (away from the side board
// edge), mirrored left/right. All other pieces simply face the play area.
const NEAR_FACING = {
  0: [2, 1, 2, 2, 2, 2, 2],  // Black: left blocker f=1 -> {S,E}; right blocker f=2 -> {S,W}
  1: [0, 0, 0, 0, 0, 3, 0],  // White: left blocker f=0 -> {N,E}; right blocker f=3 -> {N,W}
};

const BLACK_NEAR = ['kicker','blocker','kicker','crusher','kicker','blocker','kicker']; // cols 1..7
const BLACK_BACK = ['sprinter','lancer','sprinter','lancer','sprinter'];                 // cols 2..6

// ---------- State ----------
let state = null;
let hist = [];                                  // per-turn snapshots for undo
const clone = s => JSON.parse(JSON.stringify(s)); // state is plain JSON; deep copy

function budgetFor(p, first){
  // first turn: only ONE move, but rotate/attack allowances remain
  return first ? {moves:1, rotate:true, attack:true}
               : {moves:2, rotate:true,  attack:true };
}
function freshState(){
  const pieces = []; let id = 0;
  const add = (owner, type, r, c, facing) =>
    pieces.push({id:id++, owner, type, r, c, facing, removed:false});
  BLACK_NEAR.forEach((t,c)=>add(0,t,1,c+1,NEAR_FACING[0][c]));
  BLACK_BACK.forEach((t,c)=>add(0,t,0,c+2,2));   // Black back row faces down (S)
  BLACK_NEAR.forEach((t,c)=>add(1,t,9,c+1,NEAR_FACING[1][c]));
  BLACK_BACK.forEach((t,c)=>add(1,t,10,c+2,0));  // White back row faces up (N)
  return { pieces, turn:0, firstTurn:[true,false], budget:budgetFor(0,true),
           moved:[], winner:null, over:false, objectives:OBJECTIVES };
}

// ---------- Rule helpers ----------
const inB = (r,c) => r>=0 && r<ROWS && c>=0 && c<COLS;
const shieldDirs = p => TYPES[p.type].shields.map(s => (s + p.facing) % 4);
function occupied(s){ const set = new Set(); for(const p of s.pieces) if(!p.removed) set.add(p.r+','+p.c); return set; }
function pieceAt(s,r,c){ return s.pieces.find(p => !p.removed && p.r===r && p.c===c); }

function moveOptions(s, piece){
  // Any square reachable by <= pips orthogonal steps through empty squares,
  // changing direction freely (no turn cap, reversing allowed but never useful).
  const pips = TYPES[piece.type].pips, occ = occupied(s);
  const out = [];
  const seen = new Set(piece.r+','+piece.c);
  const stack = [[piece.r, piece.c, 0]];
  while(stack.length){
    const [r, c, steps] = stack.pop();
    if(steps >= pips) continue;
    for(let d=0; d<4; d++){
      const nr = r+DR[d], nc = c+DC[d];
      if(!inB(nr,nc) || occ.has(nr+','+nc)) continue;   // off-board or blocked -> can't pass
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
    if(shieldDirs(def).includes((d+2)%4)) continue;   // defended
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
function hasAttack(p){
  return state.pieces.some(x => !x.removed && x.owner===p && attackOptions(state,x).length);
}
function endTurn(){
  if(state.over) return;
  state.firstTurn[state.turn] = false;
  state.turn = 1 - state.turn;
  state.budget = budgetFor(state.turn, state.firstTurn[state.turn]);
  state.moved = [];
  hist = [];
}
function maybeAutoEnd(){
  if(state.over) return;
  const b = state.budget;
  if(b.moves > 0) return;
  if(b.rotate) return;
  if(b.attack && hasAttack(state.turn)) return;   // attack still possible
  endTurn();
}

// ---------- Clients ----------
const clients = [];
const isCon = p => clients.some(c => c.player === p);
function pub(msg){ for(const c of clients) if(c.ws.readyState===1) c.ws.send(JSON.stringify(msg)); }
function pubState(){ pub({t:'state', state:Object.assign({}, state, {players:[isCon(0), isCon(1)], canUndo: hist.length>0})}); }
function note(text){ pub({t:'msg', text}); }

wss.on('connection', ws => {
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if(m.t === 'hello'){
      let player = null;
      if(!isCon(0)) player = 0; else if(!isCon(1)) player = 1;
      clients.push({ws, player});
      if(!state) state = freshState();
      if(player !== null) ws.send(JSON.stringify({t:'you', player}));
      pubState();
      return;
    }
    const me = clients.find(c => c.ws === ws);
    if(!me) return;
    if(m.t === 'newGame'){ state = freshState(); hist = []; pubState(); return; }
    if(me.player === null || state.over) return;
    const p = me.player;
    if(m.t === 'concede'){
      state.winner = 1 - p;
      state.over = true;
      pubState();
      return;
    }
    if(state.turn !== p) return note('Not your turn.');
    switch(m.t){
      case 'select': {
        if(m.id === null) return pub({t:'options', id:null, moves:[], attacks:[], canRotate:false});
        const pc = state.pieces.find(x => x.id === m.id);
        if(!pc || pc.removed || pc.owner !== p) return note('Pick one of your pieces.');
        pub({t:'options', id:m.id,
             moves: state.budget.moves > 0 ? moveOptions(state,pc) : [],
             attacks: state.budget.attack ? attackOptions(state,pc) : [],
             canRotate: state.budget.rotate});
        break;
      }
      case 'move': {
        const pc = state.pieces.find(x => x.id === m.id);
        if(!pc || pc.owner !== p || pc.removed) return note('Bad piece.');
        if(state.budget.moves <= 0) return note('No moves left this turn.');
        if(state.moved.includes(pc.id)) return note('That piece already moved this turn.');
        if(!moveOptions(state,pc).some(([r,c]) => r===m.r && c===m.c)) return note('Illegal move.');
        hist.push(clone());
        pc.r = m.r; pc.c = m.c;
        state.moved.push(pc.id); state.budget.moves--;
        if(!checkWin(state)) maybeAutoEnd();
        pubState();
        break;
      }
      case 'attack': {
        const pc = state.pieces.find(x => x.id === m.id);
        if(!pc || pc.owner !== p || pc.removed) return note('Bad piece.');
        if(!state.budget.attack) return note('Attack already used this turn.');
        if(!attackOptions(state,pc).some(([r,c]) => r===m.r && c===m.c)) return note('Illegal attack.');
        hist.push(clone());
        pieceAt(state, m.r, m.c).removed = true;
        pc.r = m.r; pc.c = m.c;
        state.budget.attack = false;
        if(!checkWin(state)) maybeAutoEnd();
        pubState();
        break;
      }
      case 'rotate': {
        const pc = state.pieces.find(x => x.id === m.id);
        if(!pc || pc.owner !== p || pc.removed) return note('Bad piece.');
        if(!state.budget.rotate) return note('Rotation already used this turn.');
        hist.push(clone());
        pc.facing = ((m.dir % 4) + 4) % 4;
        state.budget.rotate = false;
        pubState();
        break;
      }
      case 'undo': {
        if(!hist.length) return note('Nothing to undo.');
        state = hist.pop();
        pubState();
        break;
      }
      case 'endTurn': endTurn(); pubState(); break;
    }
  });
  ws.on('close', () => {
    const i = clients.findIndex(c => c.ws === ws);
    if(i >= 0) clients.splice(i,1);
    pubState();
  });
});

app.use(express.static(path.join(__dirname, 'public')));
app.get('/healthz', (req,res) => res.send('ok'));
httpServer.listen(PORT, () => console.log('listening on ' + PORT));
