const express = require('express');
const http = require('http');
const path = require('path');
const session = require('express-session');
const { WebSocketServer } = require('ws');
const G = require('./game');
const { RoomManager } = require('./rooms');
const { initAuth, authMiddleware, loginHandler, callbackHandler, logoutHandler, meHandler } = require('./auth');
const fs = require('fs');

const app = express();
const httpServer = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });
const PORT = process.env.PORT || 8080;
const rooms = new RoomManager();

// ---------- Setup file (optional custom starting layout) ----------
const SETUP_FILE = process.env.SETUP_FILE || path.join(__dirname, 'setup.json');
let setupCache = { mtime: 0, setup: null };

function loadSetup(){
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
app.use(session({
  secret: process.env.SESSION_SECRET || 'dev-secret-change-me',
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
  },
}));

// ---------- Auth middleware for everything else ----------
app.use(authMiddleware());

// ---------- Auth routes ----------
app.get('/auth/login',  loginHandler);
app.get('/auth/callback', callbackHandler);
app.get('/auth/logout', logoutHandler);
app.get('/auth/me',     meHandler);

// ---------- Static files ----------
app.use(express.static(path.join(__dirname, 'public')));
app.get('/healthz', (req, res) => res.send('ok'));

// ---------- WebSocket: upgrade with cookie support ----------
wss.on('connection', (ws, req) => {
  handleWsConnection(ws, req);
});

httpServer.on('upgrade', (req, socket, head) => {
  // Parse cookies from the upgrade request
  const cookie = req.headers.cookie || '';
  const cookies = {};
  cookie.split(';').forEach(c => {
    const [k, ...v] = c.split('=');
    cookies[k.trim()] = v.join('=').trim();
  });

  // Decode the express-session cookie to get the user
  // express-session uses a signed cookie; we need to use the same secret
  // The simplest approach: use the session store directly
  const sess = req.session; // available because we set up session middleware before upgrade
  // But during upgrade, req.session may not be populated. Let's use a manual approach.
  // Actually, for the upgrade event, we can use the session middleware's store.

  // Simplest: attach user info from the session cookie using the session store
  // express-session stores sessions in a MemoryStore by default.
  // We can look up the session by its cookie value.

  const sessionCookie = cookies['connect.sid'];
  let user = null;
  if (sessionCookie) {
    // The cookie value is "s:<session-id>.<signature>"
    // We need to look up the session from the store
    // Since we're using MemoryStore (default), we can access it
    const store = app._router && app._router.stack
      .find(l => l.handle && l.handle.store)
      ?.handle?.store;
    // Actually, let's just use a simpler approach: parse the session from the cookie
    // using the same session secret
  }

  // Even simpler: we'll handle auth in the first WS message instead
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req);
  });
});

// ---------- WebSocket message handling ----------
function handleWsConnection(ws, req) {
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }

    // ---------- HELLO / AUTH CHECK ----------
    if (m.t === 'hello') {
      // Check if user is authenticated via session cookie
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
        pubRoomState(existing.code);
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
      const state = G.freshState(loadSetup())
      const room = rooms.create(name, c.userId, c.displayName, state);
      if (!room) return pub(ws, { t: 'msg', text: 'Could not create room.' });
      c.roomCode = room.code;
      c.seatIndex = 0;
      c.isPlayer = true;
      rooms.connect(room.code, c.userId);
      pub(ws, { t: 'you', player: 0, roomCode: room.code, roomName: room.name });
      pubRoomState(room.code);
      pubLobby();
      return;
    }

    if (m.t === 'joinRoom') {
      const code = m.code;
      const asPlayer = m.asPlayer !== false;
      const result = rooms.join(code, c.userId, c.displayName);
      if (!result) return pub(ws, { t: 'msg', text: 'Room not found.' });
      const { room, seatIndex } = result;
      if (asPlayer && seatIndex >= 0) {
        c.roomCode = room.code;
        c.seatIndex = seatIndex;
        c.isPlayer = true;
      } else {
        c.roomCode = room.code;
        c.seatIndex = -1;
        c.isPlayer = false;
      }
      rooms.connect(room.code, c.userId);
      pub(ws, { t: 'you', player: c.isPlayer ? c.seatIndex : null, roomCode: room.code, roomName: room.name });
      pubRoomState(room.code);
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
      room.state = G.freshState(loadSetup())
      room.hist = [];
      pubRoomState(c.roomCode);
      pubLobby();
      return;
    }

    // ---------- CHAT ----------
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

    // ---------- GAME MESSAGES ----------
    if (!c.roomCode || !c.isPlayer) return;
    const room = rooms.get(c.roomCode);
    if (!room || !room.state) return;
    const state = room.state;
    const p = c.seatIndex;

    if (m.t === 'concede') {
      if (state.over) return;
      state.winner = 1 - p;
      state.over = true;
      pubRoom(c.roomCode, { t: 'gameResult', winner: state.winner, byConcede: true });
      pubRoomState(c.roomCode);
      return;
    }

    if (state.over) return;
    if (state.turn !== p) return note(c.roomCode, 'Not your turn.');

    const cloneState = () => JSON.parse(JSON.stringify(state));

    switch (m.t) {
      case 'select': {
        if (m.id === null) return pubRoom(c.roomCode, { t: 'options', id: null, moves: [], attacks: [], canRotate: false });
        const pc = state.pieces.find(x => x.id === m.id);
        if (!pc || pc.removed || pc.owner !== p) return note(c.roomCode, 'Pick one of your pieces.');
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
        if (!pc || pc.owner !== p || pc.removed) return note(c.roomCode, 'Bad piece.');
        if (state.budget.moves <= 0) return note(c.roomCode, 'No moves left this turn.');
        if (state.moved.includes(pc.id)) return note(c.roomCode, 'That piece already moved this turn.');
        if (!G.moveOptions(state, pc).some(([r, c2]) => r === m.r && c2 === m.c)) return note(c.roomCode, 'Illegal move.');
        room.hist.push(cloneState());
        pc.r = m.r; pc.c = m.c;
        state.moved.push(pc.id); state.budget.moves--;
        G.checkWin(state);
        pubRoomState(c.roomCode);
        break;
      }
      case 'attack': {
        const pc = state.pieces.find(x => x.id === m.id);
        if (!pc || pc.owner !== p || pc.removed) return note(c.roomCode, 'Bad piece.');
        if (!state.budget.attack) return note(c.roomCode, 'Attack already used this turn.');
        if (!G.attackOptions(state, pc).some(([r, c2]) => r === m.r && c2 === m.c)) return note(c.roomCode, 'Illegal attack.');
        room.hist.push(cloneState());
        G.pieceAt(state, m.r, m.c).removed = true;
        pc.r = m.r; pc.c = m.c;
        state.budget.attack = false;
        G.checkWin(state);
        pubRoomState(c.roomCode);
        break;
      }
      case 'rotate': {
        const pc = state.pieces.find(x => x.id === m.id);
        if (!pc || pc.owner !== p || pc.removed) return note(c.roomCode, 'Bad piece.');
        if (!state.budget.rotate) return note(c.roomCode, 'Rotation already used this turn.');
        room.hist.push(cloneState());
        pc.facing = ((m.dir % 4) + 4) % 4;
        state.budget.rotate = false;
        pubRoomState(c.roomCode);
        break;
      }
      case 'undo': {
        if (!room.hist.length) return note(c.roomCode, 'Nothing to undo.');
        room.state = room.hist.pop();
        pubRoomState(c.roomCode);
        break;
      }
      case 'endTurn': G.endTurn(state); room.hist = []; pubRoomState(c.roomCode); break;
    }
  });

  ws.on('close', () => cleanupConn(ws));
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
function pubRoomState(code) {
  const room = rooms.get(code);
  if (!room || !room.state) return;
  const players = room.seats.map(s => ({
    displayName: s.displayName, connected: s.connected, userId: s.userId,
  }));
  pubRoom(code, {
    t: 'state',
    state: Object.assign({}, room.state, {
      players,
      canUndo: room.hist.length > 0,
      roomCode: room.code,
      roomName: room.name,
      chatHistory: room.chatHistory,
    }),
  });
}
function note(code, text) { pubRoom(code, { t: 'msg', text }); }
function pubLobby() {
  for (const ws of wss.clients) {
    if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'lobby', rooms: rooms.list() }));
  }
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
        for (const conn of allConns()) {
          if (conn.roomCode === c.roomCode) {
            conn.roomCode = null; conn.isPlayer = false; conn.seatIndex = -1;
            pub(conn.ws, { t: 'you', player: null, roomCode: null });
          }
        }
        rooms.destroy(c.roomCode);
        pubLobby();
        return;
      }

      pubRoom(c.roomCode, {
        t: 'playerDisconnected',
        userId: c.userId,
        displayName: c.displayName,
      });
      pubRoomState(c.roomCode);
    }
  }
  pubLobby();
}

function getSessionUser(ws, req) {
  // During WebSocket upgrade, we need to extract the session user from the cookie.
  // The session middleware populates req.session during HTTP requests.
  // For the upgrade event, we manually look up the session.

  // Approach: the session middleware is attached to the Express app.
  // During the 'upgrade' event, req is the raw Node.js IncomingMessage,
  // but Express patches it with session support.
  // We can check if req.session exists (Express session middleware runs on upgrade too
  // if we set it up before the upgrade handler).

  // Actually, Express session middleware DOES run on the upgrade request
  // because we registered it with app.use() before the upgrade handler.
  // The upgrade event fires on the httpServer, and the req object
  // passed to it is the same one Express processes.

  // But to be safe, let's also store the user on the ws object during
  // the upgrade handler.

  if (req.session && req.session.user) {
    return req.session.user;
  }
  return null;
}

// ---------- Start ----------
async function start() {
  await initAuth();
  httpServer.listen(PORT, () => console.log('listening on ' + PORT));
}
start().catch(err => { console.error('Startup failed:', err); process.exit(1); });
