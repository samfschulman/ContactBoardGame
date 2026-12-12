const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { EventEmitter } = require('events');
const session = require('express-session');
const { WebSocketServer } = require('ws');
const G = require('./game');
const Rules = require('./engine/rules');
const Notation = require('./public/notation');
const RoomAnalysis = require('./room-analysis');
const { RoomManager } = require('./rooms');
const { initAuth, authMiddleware, loginHandler, callbackHandler, logoutHandler, meHandler } = require('./auth');

const app = express();
const httpServer = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });
const PORT = process.env.PORT || 8080;
const rooms = new RoomManager();

// ---------- Setup file (optional custom starting layout) ----------
const SETUP_FILE = process.env.SETUP_FILE || path.join(__dirname, 'setup.json');
let setupCache = { mtime: 0, setup: null };

function loadSetup() {
  let st;
  try { st = fs.statSync(SETUP_FILE); } catch { return null; }   // no file = built-in default, silently
  try {
    if (setupCache.setup && st.mtimeMs === setupCache.mtime) return setupCache.setup;  // hot-reload on change
    const parsed = JSON.parse(fs.readFileSync(SETUP_FILE, 'utf8'));
    G.validateSetup(parsed);
    setupCache = { mtime: st.mtimeMs, setup: parsed };
    console.log('Using custom setup from ' + SETUP_FILE);
    return parsed;
  } catch (err) {
    console.warn('setup file ignored (' + err.message + '); using built-in default.');
    setupCache = { mtime: 0, setup: null };
    return null;
  }
}

// ---------- Session ----------
const sessionMiddleware = session({
  secret: process.env.SESSION_SECRET || 'dev-secret-change-me',
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
  },
});
app.use(sessionMiddleware);

// ---------- Auth middleware ----------
app.use(authMiddleware());

// ---------- Auth routes ----------
app.get('/auth/login',  loginHandler);
app.get('/auth/callback', callbackHandler);
app.get('/auth/logout', logoutHandler);
app.get('/auth/me',     meHandler);

// ---------- Landing vs app: single gate, logged-out users always land here ----------
app.get('/', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.sendFile(req.session && req.session.user
    ? path.join(__dirname, 'public', 'index.html')
    : path.join(__dirname, 'public', 'landing.html'));
});

// ---------- Static files ----------
app.get('/analysis/game.js', (req, res) => res.sendFile(path.join(__dirname, 'game.js')));
app.use('/analysis', express.static(path.join(__dirname, 'engine')));
app.use(express.static(path.join(__dirname, 'public')));
app.get('/healthz', (req, res) => res.send('ok'));
app.get('/api/matches', (req, res) => res.json(matchLog));

// ---------- Chess clock ----------
function parseSettings(raw) {
  const s = (raw && typeof raw === 'object') ? raw : {};
  const tc = (s.timeControl && typeof s.timeControl === 'object') ? s.timeControl : {};
  const minutes = Math.min(180, Math.max(1, parseInt(tc.minutes, 10) || 10));
  const increment = Math.min(30, Math.max(0, parseInt(tc.increment, 10) || 0));
  return {
    timeControl: { enabled: !!tc.enabled, minutes, increment },
    evaluation: RoomAnalysis.parseEvaluationSettings(s.evaluation),
  };
}
function clockConfig(room) {
  return (room.settings && room.settings.timeControl && room.settings.timeControl.enabled)
    ? room.settings.timeControl : null;
}
function initClocks(room) {
  const cfg = clockConfig(room);
  if (!cfg) { room.clocks = null; return; }
  const ms = cfg.minutes * 60000;
  room.clocks = { times: [ms, ms], runningFor: null, asOf: Date.now() };
}
// Clock may only run when: game is live, clock enabled, both players seated AND connected.
// Otherwise it pauses (null). Returns whose clock should be running.
function clockShouldRun(room) {
  if (!room.clocks || !room.state || room.state.over) return null;
  for (let i = 0; i < 2; i++) {
    const s = room.seats[i];
    if (!s.userId || !s.connected) return null;
  }
  // First turn: clock stays paused until the game's first move is made.
  // firstTurn[0] is only true during turn 0, and moved resets on every
  // turn transition, so this uniquely means "turn 0, no move yet."
  const st = room.state;
  if (st.firstTurn[0] && st.moved.length === 0) return null;
  return st.turn;
}
// Bank elapsed time into the running clock, then resume/pause per current conditions.
// Called before every broadcast so snapshots are always fresh.
function resyncClock(room) {
  if (!room.clocks) return;
  const now = Date.now();
  if (room.clocks.runningFor !== null) {
    const i = room.clocks.runningFor;
    room.clocks.times[i] = Math.max(0, room.clocks.times[i] - (now - room.clocks.asOf));
  }
  room.clocks.runningFor = clockShouldRun(room);
  room.clocks.asOf = now;
}
// Flag fall check, once per second across all rooms.
setInterval(() => {
  for (const room of rooms.rooms.values()) {
    if (!room.clocks || !room.state || room.state.over) continue;
    const runner = room.clocks.runningFor;
    if (runner === null) continue;
    const remaining = room.clocks.times[runner] - (Date.now() - room.clocks.asOf);
    if (remaining <= 0) {
      room.clocks.times[runner] = 0;
      room.state.winner = 1 - runner;
      room.state.over = true;
      pubRoom(room.code, { t: 'gameResult', winner: room.state.winner, byTime: true });
      recordResult(room, 'time');
      pubRoomState(room.code);
    }
  }
}, 1000);

// ---------- WebSocket ----------
wss.on('connection', (ws, req) => {
  handleWsConnection(ws, req);
});

httpServer.on('upgrade', (req, socket, head) => {
  // Express middleware does NOT run for WebSocket upgrade requests, so the
  // session middleware never populates req.session on its own. Run it manually
  // here (with a throwaway response object) so req.session.user is available
  // to the connection handler.
  const fakeRes = new EventEmitter();
  fakeRes.statusCode = 200;
  fakeRes.headersSent = false;
  fakeRes.setHeader = () => {};
  fakeRes.getHeader = () => '';
  fakeRes.removeHeader = () => {};
  fakeRes.writeHead = () => {};
  fakeRes.write = () => true;
  fakeRes.end = () => {};
  sessionMiddleware(req, fakeRes, () => {
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });
});

function handleWsConnection(ws, req) {
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }

    // ---------- HELLO / AUTH CHECK ----------
    if (m.t === 'hello') {
      const user = getSessionUser(ws, req);
      if (!user) {
        return pub(ws, { t: 'authRequired' });
      }

      const userId = user.id;
      const displayName = user.displayName;

      const existing = rooms.findByUser(userId);
      if (existing) {
        const seatIndex = existing.seats.findIndex(s => s.userId === userId);
        rooms.connect(existing.code, userId);
        ws._conn = { ws, userId, displayName, roomCode: existing.code, seatIndex, isPlayer: seatIndex >= 0 };
        pub(ws, { t: 'you', player: seatIndex >= 0 ? seatIndex : null, roomCode: existing.code, roomName: existing.name });
        pubRoomState(existing.code, true);
        pubLobby();
        return;
      }

      ws._conn = { ws, userId, displayName, roomCode: null, seatIndex: -1, isPlayer: false };
      pub(ws, { t: 'you', player: null, roomCode: null });
      pubLobby();
      return;
    }

    const c = ws._conn;
    if (!c || !c.userId) {
      return pub(ws, { t: 'authRequired' });
    }

    // ---------- LOBBY ----------
    if (m.t === 'listRooms') { pub(ws, { t: 'lobby', rooms: rooms.list() }); return; }

    if (m.t === 'createRoom') {
      const name = (m.name || '').trim() || c.displayName + "'s Game";
      const state = G.freshState(loadSetup());
      const room = rooms.create(name, c.userId, c.displayName, state);
      if (!room) return pub(ws, { t: 'msg', text: 'Could not create room.' });
      room.settings = parseSettings(m.settings);
      RoomAnalysis.initialize(room);
      initClocks(room);
      c.roomCode = room.code;
      c.seatIndex = 0;
      c.isPlayer = true;
      rooms.connect(room.code, c.userId);
      pub(ws, { t: 'you', player: 0, roomCode: room.code, roomName: room.name });
      pubRoomState(room.code, true);
      pubLobby();
      return;
    }

    if (m.t === 'joinRoom') {
      const code = m.code;
      const asPlayer = m.asPlayer !== false;
      const result = rooms.join(code, c.userId, c.displayName, asPlayer);
      if (!result) return pub(ws, { t: 'msg', text: 'Room not found.' });
      const { room, seatIndex } = result;
      c.roomCode = room.code;
      c.seatIndex = seatIndex;
      c.isPlayer = seatIndex >= 0;
      rooms.connect(room.code, c.userId);
      pub(ws, { t: 'you', player: c.isPlayer ? c.seatIndex : null, roomCode: room.code, roomName: room.name });
      pubRoomState(room.code, true);
      pubLobby();
      return;
    }

    if (m.t === 'leaveRoom') {
      if (!c.roomCode) return;
      const code = c.roomCode;
      const room = rooms.get(code);
      if (!room) { c.roomCode = null; c.isPlayer = false; c.seatIndex = -1; return; }

      const wasPlayer = c.isPlayer;
      const isOwner = c.userId === room.ownerUserId;

      if (isOwner) {
        if (room.state && !room.state.over) {
          const oppSeat = room.seats.findIndex(s => s.userId && s.userId !== c.userId);
          if (oppSeat >= 0) {
            room.state.winner = oppSeat;
            room.state.over = true;
            pubRoom(code, { t: 'gameResult', winner: oppSeat, byConcede: true });
            recordResult(room, 'concede');
          }
        }
        for (const conn of allConns()) {
          if (conn.roomCode === code) {
            conn.roomCode = null; conn.isPlayer = false; conn.seatIndex = -1;
            pub(conn.ws, { t: 'you', player: null, roomCode: null });
          }
        }
        rooms.destroy(code);
        pubLobby();
        return;
      }

      rooms.leave(code, c.userId);
      c.roomCode = null;
      c.isPlayer = false;
      c.seatIndex = -1;

      if (wasPlayer && room.state && !room.state.over) {
        const oppSeat = room.seats.findIndex(s => s.userId && s.userId !== c.userId);
        if (oppSeat >= 0) {
          room.state.winner = oppSeat;
          room.state.over = true;
          pubRoom(code, { t: 'gameResult', winner: oppSeat, byConcede: true });
          recordResult(room, 'concede');
        }
      }
      pubRoomState(code);
      pub(ws, { t: 'you', player: null, roomCode: null });
      pubLobby();
      return;
    }

    if (m.t === 'destroyRoom') {
      if (!c.roomCode) return;
      const code = c.roomCode;
      for (const conn of allConns()) {
        if (conn.roomCode === code) {
          conn.roomCode = null; conn.isPlayer = false; conn.seatIndex = -1;
          pub(conn.ws, { t: 'you', player: null, roomCode: null });
        }
      }
      rooms.destroy(code);
      pubLobby();
      return;
    }

    if (m.t === 'newGame') {
      if (!c.roomCode) return;
      const room = rooms.get(c.roomCode);
      if (!room) return;
      room.state = G.freshState(loadSetup());
      room.hist = [];
      room.moveHistory = [];
      RoomAnalysis.initialize(room);
      initClocks(room);
      room.drawOffer = null;
      pubRoomState(c.roomCode);
      pubLobby();
      return;
    }

    // ---------- CHAT (available to players AND spectators) ----------
    if (m.t === 'chat') {
      if (!c.roomCode) return;
      const room = rooms.get(c.roomCode);
      if (!room) return;
      const text = (m.text || '').trim().substring(0, 500);
      if (!text) return;
      const msg = {
        userId: c.userId,
        displayName: c.displayName,
        text: text,
        timestamp: Date.now(),
      };
      room.chatHistory.push(msg);
      if (room.chatHistory.length > 50) room.chatHistory.shift();
      pubRoom(c.roomCode, { t: 'chat', message: msg });
      return;
    }

    // ---------- GAME MESSAGES (players only) ----------
    if (!c.roomCode || !c.isPlayer) return;
    const room = rooms.get(c.roomCode);
    if (!room || !room.state) return;
    const state = room.state;
    const p = c.seatIndex;
    // ---------- DRAW OFFERS ----------
    if (m.t === 'offerDraw') {
      if (state.over) return;
      if (room.drawOffer) return note(c, 'A draw offer is already pending.');
      if (!room.seats[1 - p].userId) return note(c, 'No opponent to offer a draw to.');
      room.drawOffer = { by: p, byName: c.displayName };
      pubRoom(c.roomCode, { t: 'drawOffer', by: p, byName: c.displayName });
      pubRoomState(c.roomCode);
      return;
    }
    if (m.t === 'cancelDraw') {
      if (!room.drawOffer || room.drawOffer.by !== p) return;
      room.drawOffer = null;
      pubRoomState(c.roomCode);
      return;
    }
    if (m.t === 'respondDraw') {
      if (!room.drawOffer) return note(c, 'No pending draw offer.');
      if (p === room.drawOffer.by) return note(c, 'That offer is yours.');
      if (state.over) { room.drawOffer = null; return; }
      if (m.accept) {
        state.winner = null;
        state.draw = true;
        state.over = true;
        room.drawOffer = null;
        pubRoom(c.roomCode, { t: 'gameResult', winner: null, draw: true });
        recordResult(room, 'draw');
      } else {
        const byName = room.drawOffer.byName;
        room.drawOffer = null;
        pubRoom(c.roomCode, { t: 'drawDeclined', byName: byName });
      }
      pubRoomState(c.roomCode);
      return;
    }
    if (m.t === 'concede') {
      if (state.over) return;
      state.winner = 1 - p;
      state.over = true;
      pubRoom(c.roomCode, { t: 'gameResult', winner: state.winner, byConcede: true });
      recordResult(room, 'concede');
      pubRoomState(c.roomCode);
      return;
    }

    if (state.over) return;
    if (state.turn !== p) return note(c, 'Not your turn.');

    switch (m.t) {
      case 'select': {
        if (m.id === null) return pubRoom(c.roomCode, { t: 'options', id: null, moves: [], attacks: [], canRotate: false });
        const pc = state.pieces.find(x => x.id === m.id);
        if (!pc || pc.removed || pc.owner !== p) return note(c, 'Pick one of your pieces.');
        pubRoom(c.roomCode, {
          t: 'options', id: m.id,
          moves: state.budget.moves > 0 ? G.moveOptions(state, pc) : [],
          attacks: state.budget.attack ? G.attackOptions(state, pc) : [],
          canRotate: state.budget.rotate,
        });
        break;
      }
      case 'move': {
        const pc = state.pieces.find(x => x.id === m.id);
        if (!pc || pc.owner !== p || pc.removed) return note(c, 'Bad piece.');
        if (state.budget.moves <= 0) return note(c, 'No moves left this turn.');
        if (state.moved.includes(pc.id)) return note(c, 'That piece already moved this turn.');
        if (!G.moveOptions(state, pc).some(([r, c2]) => r === m.r && c2 === m.c)) return note(c, 'Illegal move.');
        applyPieceAction(room, m);
        recordResult(room);
        pubRoomState(c.roomCode);
        break;
      }
      case 'attack': {
        const pc = state.pieces.find(x => x.id === m.id);
        if (!pc || pc.owner !== p || pc.removed) return note(c, 'Bad piece.');
        if (!state.budget.attack) return note(c, 'Attack already used this turn.');
        if (!G.attackOptions(state, pc).some(([r, c2]) => r === m.r && c2 === m.c)) return note(c, 'Illegal attack.');
        applyPieceAction(room, m);
        recordResult(room);
        pubRoomState(c.roomCode);
        break;
      }
      case 'rotate': {
        const pc = state.pieces.find(x => x.id === m.id);
        if (!pc || pc.owner !== p || pc.removed) return note(c, 'Bad piece.');
        if (!state.budget.rotate) return note(c, 'Rotation already used this turn.');
        if (!Number.isInteger(m.dir)) return note(c, 'Rotation requires an integer facing.');
        applyPieceAction(room, m);
        pubRoomState(c.roomCode);
        break;
      }
      case 'undo': {
        if (!room.hist.length) return note(c, 'Nothing to undo.');
        room.state = room.hist.pop().position;
        pubRoomState(c.roomCode);
        break;
      }
      case 'endTurn': {
        const cfg = clockConfig(room);
        if (cfg && room.clocks && cfg.increment > 0) {
          room.clocks.times[state.turn] += cfg.increment * 1000;   // finisher's clock
        }
        room.state = Rules.applyAction(state, m, { validate:false });
        if (room.hist.length) room.moveHistory.push(currentTurnHistory(room));
        room.hist = [];
        RoomAnalysis.commit(room);
        pubRoomState(c.roomCode);
        break;
      }
    }
  });

  ws.on('close', () => cleanupConn(ws));
}

function applyPieceAction(room, action) {
  const before = room.state;
  const notation = Notation.formatAction(before, action);
  const next = Rules.applyAction(before, action, { validate:false });
  room.hist.push({ position: JSON.parse(JSON.stringify(before)), notation });
  room.state = next;
}

function currentTurnHistory(room) {
  return {
    player: room.hist[0].position.turn,
    actions: room.hist.map(entry => entry.notation),
  };
}

// ---------- Match results ----------
const matchLog = [];   // finished-game records (in-memory; lost on restart)
function recordResult(room, cause) {
  const s = room.state;
  if (!s || !s.over) return;
  const winnerSeat = (s.winner === null || s.winner === undefined) ? null : s.winner;
  const winnerName = winnerSeat === null ? null : (room.seats[winnerSeat] ? room.seats[winnerSeat].displayName : null);
  matchLog.push({
    roomName: room.name,
    players: room.seats.filter(x => x.userId).map(x => x.displayName),
    winnerSeat: winnerSeat,
    winnerName: winnerName,
    draw: !!s.draw,
    cause: cause || 'normal',
    at: Date.now(),
  });
}

// ---------- Helpers ----------
function allConns() {
  const out = [];
  wss.clients.forEach(ws => { if (ws._conn) out.push(ws._conn); });
  return out;
}

function pub(ws, msg) {
  if (ws.readyState === 1) ws.send(JSON.stringify(msg));
}
function pubRoom(code, msg) {
  for (const ws of wss.clients) {
    if (ws._conn && ws._conn.roomCode === code && ws.readyState === 1) ws.send(JSON.stringify(msg));
  }
}
function pubRoomState(code, withHistory) {
  const room = rooms.get(code);
  if (!room || !room.state) return;
  if (room.state.over) room.drawOffer = null;   // a finished game can't have a live offer
  resyncClock(room);
  const players = room.seats.map(s => ({
    displayName: s.displayName, connected: s.connected, userId: s.userId,
  }));
  const spectators = room.spectators.map(s => ({
    displayName: s.displayName, userId: s.userId,
  }));
  const state = Object.assign({}, room.state, {
      players,
      spectators,
      canUndo: room.hist.length > 0,
      moveHistory: room.hist.length ? room.moveHistory.concat(currentTurnHistory(room)) : room.moveHistory,
      roomCode: room.code,
      roomName: room.name,
      ownerUserId: room.ownerUserId,
      clocks: room.clocks,
      timeControl: clockConfig(room),
      evaluationSettings: RoomAnalysis.parseEvaluationSettings(room.settings && room.settings.evaluation),
      drawOffer: room.drawOffer,
      ...(withHistory ? { chatHistory: room.chatHistory } : {}),
  });
  for (const ws of wss.clients) {
    const connection = ws._conn;
    if (connection && connection.roomCode === code && ws.readyState === 1) {
      pub(ws, {
        t:'state',
        state:Object.assign({}, state, {analysis:RoomAnalysis.perViewer(room, connection)}),
      });
    }
  }
}
function note(conn, text) { pub(conn.ws, { t: 'msg', text }); }
function pubLobby() {
  for (const ws of wss.clients) {
    if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'lobby', rooms: rooms.list() }));
  }
}

// When the last connected player leaves, hold the room open briefly so they
// (or their opponent) can reconnect before it is disbanded.
const DISBAND_GRACE_MS = 15000;

function scheduleDisband(room) {
  if (room.disbandTimer) return;                     // already counting down
  room.disbandTimer = setTimeout(() => {
    room.disbandTimer = null;
    if (rooms.get(room.code) !== room) return;       // destroyed meanwhile (or code reused)
    const code = room.code;
    for (const conn of allConns()) {
      if (conn.roomCode === code) {
        conn.roomCode = null; conn.isPlayer = false; conn.seatIndex = -1;
        pub(conn.ws, { t: 'you', player: null, roomCode: null });
      }
    }
    rooms.destroy(code);
    pubLobby();
  }, DISBAND_GRACE_MS);
}

function cleanupConn(ws) {
  const c = ws._conn;
  if (!c) return;
  if (c.roomCode) {
    const room = rooms.get(c.roomCode);
    if (room) {
      rooms.disconnect(c.roomCode, c.userId);

      const hasConnectedPlayer = room.seats.some(s => s.userId && s.connected);
      if (!hasConnectedPlayer) {
        scheduleDisband(room);
        pubRoom(c.roomCode, { t: 'msg', text: 'Room closes in ' + (DISBAND_GRACE_MS / 1000) + ' seconds unless a player reconnects.' });
      } else {
        pubRoom(c.roomCode, {
          t: 'playerDisconnected',
          userId: c.userId,
          displayName: c.displayName,
        });
        pubRoomState(c.roomCode);
      }
    }
  }
  pubLobby();
}

function getSessionUser(ws, req) {
  if (req.session && req.session.user) {
    return req.session.user;
  }
  return null;
}

// ---------- Start ----------
async function start() {
  await initAuth();
  loadSetup();
  httpServer.listen(PORT, () => console.log('listening on ' + PORT));
}
start().catch(err => { console.error('Startup failed:', err); process.exit(1); });
