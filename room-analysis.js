'use strict';

const Rules = require('./engine/rules');

// Player access is a room choice, not a per-connection claim. Spectators keep
// their own display toggle in the browser and never change this setting.
function parseEvaluationSettings(raw) {
  return {
    playersEnabled: !!raw && typeof raw === 'object' &&
      Object.hasOwn(raw, 'playersEnabled') && raw.playersEnabled === true,
  };
}

function commit(room) {
  if (!room || !room.state) throw new Error('A room position is required.');
  room.analysisPosition = Rules.snapshot(room.state);
  room.analysisRevision = Number.isSafeInteger(room.analysisRevision) && room.analysisRevision >= 0
    ? room.analysisRevision + 1 : 0;
  return room.analysisRevision;
}

// Called at creation and new-game reset. It deliberately keeps the room's
// evaluation setting and advances an existing revision rather than reusing it.
function initialize(room) {
  return commit(room);
}

function perViewer(room, connection) {
  const userId = connection && connection.userId;
  if (!room || !userId) return {allowed:false};
  const player = room.seats.some(seat => seat.userId && seat.userId === userId);
  const spectator = room.spectators.some(viewer => viewer.userId === userId);
  const settings = parseEvaluationSettings(room.settings && room.settings.evaluation);
  // A seated user is always treated as a player, even if a stale spectator
  // entry or a forged connection flag also says they are spectating.
  if ((player && !settings.playersEnabled) || (!player && !spectator)) return {allowed:false};
  return {
    allowed:true,
    revision:Number.isSafeInteger(room.analysisRevision) ? room.analysisRevision : null,
    position:room.analysisPosition ? Rules.snapshot(room.analysisPosition) : null,
    // An actual result can be displayed immediately without searching a
    // partially played position or replacing the committed analysis snapshot.
    over:!!(room.state && room.state.over),
    winner:room.state && (room.state.winner === 0 || room.state.winner === 1) ? room.state.winner : null,
    draw:!!(room.state && room.state.draw),
  };
}

module.exports = {parseEvaluationSettings, initialize, commit, perViewer};
