'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Game = require('../game');
const Rules = require('../engine/rules');
const RoomAnalysis = require('../public/room-analysis');

const clone = value => JSON.parse(JSON.stringify(value));
const key = position => Rules.stateKey(position);

function freezeDeep(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freezeDeep);
    Object.freeze(value);
  }
  return value;
}

function fixture() {
  const committed = Rules.snapshot(Game.freshState());
  return {
    committed,
    frame: {
      ...clone(committed),
      evaluationSettings: { playersEnabled: false },
      analysis: { allowed: true, revision: 7, position: clone(committed), over: false, winner: null },
    },
  };
}

class FakePanel {
  constructor() { this.calls = []; this.allowed = false; this.position = null; }
  setAccess(allowed) { this.calls.push(['setAccess', allowed]); this.allowed = allowed; }
  setPosition(position, view) { this.calls.push(['setPosition', position, view]); this.position = position; this.view = view; }
}

function controller() {
  const panel = new FakePanel();
  const notice = { hidden: true, textContent: '', style: {}, classList: { add() {}, remove() {}, toggle() {} } };
  return { panel, notice, adapter: RoomAnalysis.create({ panel, notice }) };
}

test('movement, rotation and capture hold the committed analysis until the last action is undone', () => {
  const { committed, frame } = fixture();
  const variants = [clone(frame), clone(frame), clone(frame), clone(frame)];
  variants[0].pieces[0].r += 1;
  variants[0].budget.moves = 0;
  variants[0].moved = [0];
  variants[1].pieces[0].facing = (variants[1].pieces[0].facing + 1) % 4;
  variants[1].budget.rotate = false;
  variants[2].pieces[12].removed = true;
  variants[2].pieces[0].r = variants[2].pieces[12].r;
  variants[2].pieces[0].c = variants[2].pieces[12].c;
  variants[2].budget.attack = false;
  variants[3].pieces = clone(frame.pieces); // A live undo returns a different frame to the original board.
  const { adapter, panel } = controller();
  for (const [index, variant] of variants.entries()) {
    const before = JSON.stringify(variant);
    freezeDeep(variant);
    const resolved = RoomAnalysis.resolve(variant);
    assert.equal(resolved.allowed, true);
    assert.equal(resolved.revision, 7);
    assert.equal(key(resolved.position), key(committed));
    adapter.update(variant, { flipped: true });
    assert.equal(panel.allowed, true);
    assert.equal(key(panel.position), key(committed));
    assert.equal(panel.view.flipped, true);
    assert.equal(panel.view.hold, index < 3);
    assert.equal(JSON.stringify(variant), before);
  }
});

test('an authorized spectator joining mid-turn receives the committed snapshot without reading live pieces', () => {
  const { committed, frame } = fixture();
  Object.defineProperty(frame, 'pieces', { get() { throw new Error('live pieces must not be read'); } });
  Object.defineProperty(frame, 'budget', { get() { throw new Error('live budget must not be read'); } });
  const resolved = RoomAnalysis.resolve(frame);
  assert.equal(resolved.allowed, true);
  assert.equal(key(resolved.position), key(committed));
  assert.notStrictEqual(resolved.position, frame.analysis.position);
  assert.notStrictEqual(resolved.position.pieces, frame.analysis.position.pieces);
});

test('missing permission and missing committed positions fail closed', () => {
  const cases = [null, {}, { analysis: null }, { analysis: {} }, { analysis: { allowed: false } },
    { analysis: { allowed: true } }, { analysis: { allowed: true, position: null } },
    { analysis: { allowed: true, position: {} } }];
  for (const frame of cases) {
    const resolved = RoomAnalysis.resolve(frame);
    assert.equal(resolved.allowed, false, JSON.stringify(frame));
    assert.equal(resolved.position, null);
    assert.ok(typeof resolved.reason === 'string' && resolved.reason.length > 0);
  }
  const analysis = { allowed: false };
  for (const field of ['position', 'over', 'winner']) Object.defineProperty(analysis, field, { get() { throw new Error(`denied ${field} must not be read`); } });
  assert.equal(RoomAnalysis.resolve({ analysis }).allowed, false);
});

test('locking access removes the previous board and result input rather than retaining it behind the notice', () => {
  const { frame } = fixture();
  const { adapter, panel, notice } = controller();
  adapter.update(frame);
  assert.ok(panel.position);
  panel.calls.length = 0;
  adapter.update({ ...frame, analysis: { allowed: false }, evaluationSettings: { playersEnabled: false } });
  assert.equal(panel.allowed, false);
  assert.equal(panel.position, null);
  assert.ok(panel.calls.some(call => call[0] === 'setAccess' && call[1] === false));
  assert.ok(panel.calls.some(call => call[0] === 'setPosition' && call[1] === null));
  assert.equal(notice.hidden, false);
  assert.ok(notice.textContent.length > 0);
});

test('terminal Black winner zero overlays metadata on a detached committed board without exposing live terminal pieces', () => {
  const { committed, frame } = fixture();
  frame.pieces[0].r = 5;
  frame.pieces[0].c = 4;
  frame.budget.moves = 0;
  frame.over = true;
  frame.winner = 1; // Only the server analysis metadata is authoritative to the adapter.
  frame.analysis.over = true;
  frame.analysis.winner = 0;
  freezeDeep(frame);
  const resolved = RoomAnalysis.resolve(frame);
  assert.equal(resolved.allowed, true);
  assert.equal(resolved.position.over, true);
  assert.equal(resolved.position.winner, 0);
  assert.deepEqual(resolved.position.pieces, committed.pieces);
  assert.equal(frame.analysis.position.over, false);
  assert.equal(frame.analysis.position.winner, null);
  const { adapter, panel } = controller();
  adapter.update(frame);
  assert.equal(panel.position.over, true, 'the panel must receive a terminal snapshot so it cancels search');
  assert.equal(panel.position.winner, 0);
  assert.equal(panel.view.hold, false);
  assert.deepEqual(panel.position.pieces, committed.pieces);

  const denied = { ...frame, analysis: { allowed: false, over: true, winner: 0 } };
  adapter.update(denied);
  assert.equal(panel.allowed, false);
  assert.equal(panel.position, null, 'denied clients receive no terminal engine snapshot');
});

test('live terminal metadata is ignored until an authorized analysis payload carries it', () => {
  const { frame } = fixture();
  frame.over = true;
  frame.winner = 0;
  const resolved = RoomAnalysis.resolve(frame);
  assert.equal(resolved.position.over, false);
  assert.equal(resolved.position.winner, null);
});

test('an agreed draw overlays the result without analyzing the unfinished live turn', () => {
  const { committed, frame } = fixture();
  frame.pieces[0].r += 1;
  frame.analysis.over = true;
  frame.analysis.draw = true;
  frame.analysis.winner = null;
  freezeDeep(frame);
  const resolved = RoomAnalysis.resolve(frame);
  assert.equal(resolved.position.over, true);
  assert.equal(resolved.position.draw, true);
  assert.equal(resolved.position.winner, null);
  assert.deepEqual(resolved.position.pieces, committed.pieces);
  assert.equal(frame.analysis.position.draw, false);
  const { adapter, panel } = controller();
  adapter.update(frame);
  assert.equal(panel.view.hold, false);
});

test('role or room clearing removes old access; re-enabling waits for a fresh authorized snapshot', () => {
  const { committed, frame } = fixture();
  const { adapter, panel } = controller();
  adapter.update(frame);
  adapter.clear();
  assert.equal(panel.allowed, false);
  assert.equal(panel.position, null);
  adapter.update({ evaluationSettings: { playersEnabled: true } });
  assert.equal(panel.allowed, false, 'a display setting cannot authorize a client before the next state frame');
  assert.equal(panel.position, null);
  adapter.update({ ...frame, analysis: { allowed: true, revision: 8, position: null } });
  assert.equal(panel.allowed, false);
  assert.equal(panel.position, null);
  const nextCommitted = Rules.applyAction(committed, { t: 'endTurn' });
  const fresh = { ...frame, ...clone(nextCommitted), analysis: { allowed: true, revision: 9, position: nextCommitted, over: false, winner: null } };
  adapter.update(fresh, { flipped: false });
  assert.equal(panel.allowed, true);
  assert.equal(key(panel.position), key(nextCommitted));
  assert.notEqual(key(panel.position), key(committed), 'the new committed turn/budget must be forwarded even if no piece moved');
  assert.equal(panel.view.flipped, false);
  assert.equal(panel.view.hold, false);
});

test('missing live budget still lets the panel analyze the authorized position', () => {
  const { committed, frame } = fixture();
  delete frame.budget;
  const { adapter, panel } = controller();
  adapter.update(frame);
  assert.equal(key(panel.position), key(committed));
  assert.equal(panel.view.hold, false);
});

test('browser UMD and Node adapters resolve the same committed position and deny absent permission', () => {
  const context = vm.createContext({ console });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/room-analysis.js'), 'utf8'), context);
  assert.ok(context.ContactRoomAnalysis);
  const { frame } = fixture();
  const browser = context.ContactRoomAnalysis.resolve(clone(frame));
  const node = RoomAnalysis.resolve(frame);
  assert.equal(browser.allowed, node.allowed);
  assert.equal(browser.revision, node.revision);
  assert.equal(key(browser.position), key(node.position));
  assert.equal(context.ContactRoomAnalysis.resolve({}).allowed, false);
});
