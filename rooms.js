const crypto = require('crypto');

function genRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L
  let code = '';
  for (let i = 0; i < 4; i++) code += chars[crypto.randomInt(chars.length)];
  return code;
}

class Room {
  constructor(code, name, hostUserId, hostDisplayName) {
    this.code = code;
    this.name = name;
    this.ownerUserId = hostUserId;
    this.settings = null;      // room options (time control, etc.)
    this.chatHistory = [];     // last 50 messages, shared across new games
    this.drawOffer = null;     // { by: seatIndex, byName } while pending
    this.state = null;         // set by caller (game.freshState())
    this.hist = [];            // current turn's undo snapshots and action notation
    this.moveHistory = [];     // completed turns containing piece actions
    this.seats = [
      { userId: hostUserId, displayName: hostDisplayName, connected: false },
      { userId: null, displayName: null, connected: false },
    ];
    this.spectators = [];      // [{ userId, displayName }]
    this.createdAt = Date.now();
    this.lastActivity = Date.now();
    this.disbandTimer = null;    // pending disband after last player disconnects
  }
}

class RoomManager {
  constructor() {
    this.rooms = new Map();      // code -> Room
    this.userRooms = new Map();  // userId -> room code (for reconnection lookup)
  }

  // Returns { room, seat } or null if code taken
  create(name, hostUserId, hostDisplayName, newState) {
    let code = genRoomCode();
    while (this.rooms.has(code)) code = genRoomCode();
    const room = new Room(code, name, hostUserId, hostDisplayName);
    room.state = newState;
    this.rooms.set(code, room);
    this.userRooms.set(hostUserId, code);
    return room;
  }

  get(code) { return this.rooms.get(code); }

  findByUser(userId) {
    const code = this.userRooms.get(userId);
    return code ? this.rooms.get(code) || null : null;
  }

  // Returns { room, seatIndex } or null
  join(code, userId, displayName, asPlayer = true) {
    const room = this.rooms.get(code);
    if (!room) return null;
    // Already seated? (reconnection)
    for (let i = 0; i < 2; i++) {
      if (room.seats[i].userId === userId) return { room, seatIndex: i };
    }
    // Free seat, but only if they actually want to play
    if (asPlayer) {
      for (let i = 0; i < 2; i++) {
        if (!room.seats[i].userId) {
          room.seats[i] = { userId, displayName, connected: true };
          this.userRooms.set(userId, code);
          return { room, seatIndex: i };
        }
      }
    }
    // Spectator
    if (!room.spectators.find(s => s.userId === userId)) {
      room.spectators.push({ userId, displayName });
    }
    return { room, seatIndex: -1 };
  }

  leave(code, userId) {
    const room = this.rooms.get(code);
    if (!room) return null;
    // Was a player?
    for (let i = 0; i < 2; i++) {
      if (room.seats[i].userId === userId) {
        room.seats[i] = { userId: null, displayName: null, connected: false };
        this.userRooms.delete(userId);
        return { room, wasPlayer: true, seatIndex: i };
      }
    }
    // Was a spectator?
    room.spectators = room.spectators.filter(s => s.userId !== userId);
    return { room, wasPlayer: false };
  }

  destroy(code) {
    const room = this.rooms.get(code);
    if (!room) return null;
    if (room.disbandTimer) { clearTimeout(room.disbandTimer); room.disbandTimer = null; }
    for (let i = 0; i < 2; i++) {
      if (room.seats[i].userId) this.userRooms.delete(room.seats[i].userId);
    }
    for (const s of room.spectators) this.userRooms.delete(s.userId);
    this.rooms.delete(code);
    return room;
  }

  disconnect(code, userId) {
    const room = this.rooms.get(code);
    if (!room) return;
    for (let i = 0; i < 2; i++) {
      if (room.seats[i].userId === userId) room.seats[i].connected = false;
    }
    room.spectators = room.spectators.filter(s => s.userId !== userId);
  }

  connect(code, userId) {
    const room = this.rooms.get(code);
    if (!room) return;
    for (let i = 0; i < 2; i++) {
      if (room.seats[i].userId === userId) room.seats[i].connected = true;
    }
    if (room.disbandTimer) { clearTimeout(room.disbandTimer); room.disbandTimer = null; }
    room.lastActivity = Date.now();
  }

  list() {
    const out = [];
    for (const room of this.rooms.values()) {
      out.push({
        code: room.code,
        name: room.name,
        players: room.seats.filter(s => s.userId).map(s => ({
          displayName: s.displayName, connected: s.connected,
        })),
        spectatorCount: room.spectators.length,
        over: room.state ? room.state.over : false,
        turn: room.state ? room.state.turn : null,
        settings: room.settings || null,
      });
    }
    return out;
  }
}

module.exports = { RoomManager, genRoomCode };
