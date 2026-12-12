'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Game = require('../game');
const Rules = require('../engine/rules');
const BoardState = require('../public/analysis-board-state');
const Notation = require('../public/notation');
const Board = require('../public/analysis-board');

const clone = value => JSON.parse(JSON.stringify(value));

// Exercise the controller's real DOM event handlers with no UI dependency.
class FakeClassList {
  constructor() { this.names = new Set(); }
  add(...names) { names.forEach(name => this.names.add(name)); }
  remove(...names) { names.forEach(name => this.names.delete(name)); }
  contains(name) { return this.names.has(name); }
  toggle(name, force) {
    const enabled = force === undefined ? !this.names.has(name) : !!force;
    if (enabled) this.names.add(name); else this.names.delete(name);
    return enabled;
  }
}

class FakeElement {
  constructor(document, tagName = 'div') {
    this.ownerDocument = document;
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.listeners = new Map();
    this.attributes = new Map();
    this.dataset = {};
    this.style = {setProperty(name, value) { this[name] = String(value); }};
    this.classList = new FakeClassList();
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.value = '';
    this.textContent = '';
    this._innerHTML = '';
  }
  set className(value) { this.classList.names = new Set(String(value).split(/\s+/).filter(Boolean)); }
  get className() { return [...this.classList.names].join(' '); }
  set innerHTML(value) { this._innerHTML = String(value); this.replaceChildren(); }
  get innerHTML() { return this._innerHTML; }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === 'class') this.className = value;
    if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = String(value);
  }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }
  appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter(child => child !== this);
    this.parentNode = null;
  }
  contains(element) { return element === this || this.children.some(child => child.contains(element)); }
  append(...children) { children.forEach(child => this.appendChild(child)); }
  replaceChildren(...children) {
    this.children.forEach(child => { child.parentNode = null; });
    this.children = [];
    this.append(...children);
  }
  addEventListener(name, callback) {
    if (!this.listeners.has(name)) this.listeners.set(name, []);
    this.listeners.get(name).push(callback);
  }
  removeEventListener(name, callback) {
    this.listeners.set(name, (this.listeners.get(name) || []).filter(item => item !== callback));
  }
  dispatch(name, properties = {}) {
    const event = {type:name, target:this, currentTarget:this, preventDefault() {}, stopPropagation() {}, ...properties};
    for (const callback of this.listeners.get(name) || []) callback(event);
  }
  click() { if (!this.disabled) this.dispatch('click'); }
  matches(selector) {
    if (selector.startsWith('#')) return this.id === selector.slice(1);
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
    const attribute = selector.match(/^\[([^=\]]+)(?:=["']?([^"'\]]+)["']?)?\]$/);
    if (attribute) {
      const value = attribute[1].startsWith('data-')
        ? this.dataset[attribute[1].slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())]
        : this.getAttribute(attribute[1]);
      return attribute[2] === undefined ? value != null : value === attribute[2];
    }
    return this.tagName.toLowerCase() === selector.toLowerCase();
  }
  querySelectorAll(selector) {
    const result = [];
    for (const child of this.children) {
      if (child.matches(selector)) result.push(child);
      result.push(...child.querySelectorAll(selector));
    }
    return result;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  closest(selector) { return this.matches(selector) ? this : this.parentNode?.closest(selector) || null; }
}

function fixture(t, options = {}) {
  const nodes = new Map();
  const document = {
    hit: null,
    elementFromPoint() { return this.hit; },
    createElement(tagName) { return new FakeElement(document, tagName); },
    getElementById(id) {
      if (!nodes.has(id)) { const node = new FakeElement(document); node.id = id; nodes.set(id, node); }
      return nodes.get(id);
    },
    querySelector(selector) { return selector.startsWith('#') ? this.getElementById(selector.slice(1)) : null; },
    querySelectorAll() { return []; }
  };
  document.body = new FakeElement(document, 'body');
  document.addEventListener = (...args) => document.body.addEventListener(...args);
  document.removeEventListener = (...args) => document.body.removeEventListener(...args);
  const evaluations = [], panel = {
    setPosition(position, view) { evaluations.push({position:clone(position), view:clone(view || {})}); },
    destroy() {}
  };
  const controller = Board.create({document, Game, Rules, BoardState, Notation, panel, ...options});
  t.after(() => controller.destroy?.());
  const control = name => document.getElementById('board-' + name);
  return {controller, document, control, evaluations, panel};
}

function place(f, owner, type, r, c, facing) {
  f.controller.setTool({owner, type});
  f.controller.selectSquare(r, c);
  f.controller.setTool('select');
  f.controller.selectSquare(r, c);
  if (facing !== undefined) f.controller.rotateSelected(facing);
  return Game.pieceAt(f.controller.getState().position, r, c);
}

function startBlackPlay(f) {
  f.control('turn').value = '0';
  f.control('turn').dispatch('change');
  f.controller.startPlay();
}

function lastEvaluation(f) { return f.evaluations.at(-1); }

test('every new Black line starts with one move and later Black turns have two', t => {
  const f = fixture(t), c=f.controller;
  const turnControl=f.control('turn');
  turnControl.value='1';
  turnControl.dispatch('change');
  assert.equal(lastEvaluation(f).position.budget.moves,2);
  c.startPlay();
  c.editCurrent();

  startBlackPlay(f);
  const start=c.getState().position;
  assert.equal(start.budget.moves,1);
  assert.equal(lastEvaluation(f).position.budget.moves,1);
  const moves=Rules.actions(start).filter(action=>action.t==='move');
  assert.equal(c.play(moves[0]),true);
  assert.equal(c.play(moves.find(action=>action.id!==moves[0].id)),false);
  c.play({t:'endTurn'});
  c.play({t:'endTurn'});
  assert.equal(c.getState().position.turn,0);
  assert.equal(lastEvaluation(f).position.budget.moves,2);
});

test('the analysis board creates its panel permanently enabled in Edit and Play', t => {
  let panelOptions;
  const positions = [];
  const f = fixture(t, {panel:undefined, Panel:{create(options) {
    panelOptions = options;
    return {setPosition(position) { positions.push(clone(position)); }, destroy() {}};
  }}});
  assert.equal(panelOptions.alwaysEnabled, true);
  assert.equal(f.controller.getState().mode, 'edit');
  assert.equal(f.document.getElementById('analysis-board-app').dataset.mode, 'edit');
  assert.ok(positions.length > 0);
  const before = positions.length;
  f.controller.clearBoard();
  assert.ok(positions.length > before, 'an edit immediately supplies a new analysis position');
  place(f, 0, 'kicker', 3, 3, 2);
  startBlackPlay(f);
  assert.equal(f.controller.getState().mode, 'play');
  assert.equal(f.document.getElementById('analysis-board-app').dataset.mode, 'play');
  assert.equal(f.control('eval-bar').hidden, false);
});

test('Edit evaluates placements, free moves, rotation and deletion immediately', t => {
  const f = fixture(t), c = f.controller;
  c.clearBoard();
  assert.equal(c.getState().mode, 'edit');
  assert.equal(lastEvaluation(f).position.pieces.filter(p => !p.removed).length, 0);
  assert.equal(lastEvaluation(f).view.hold, false);
  const piece = place(f, 0, 'lancer', 3, 2, 1);
  assert.equal(Game.pieceAt(lastEvaluation(f).position, 3, 2).facing, 1);
  c.selectSquare(6, 7);
  assert.equal(Game.pieceAt(c.getState().position, 6, 7).id, piece.id);
  assert.equal(Game.pieceAt(lastEvaluation(f).position, 3, 2), undefined);
  assert.equal(Game.pieceAt(lastEvaluation(f).position, 6, 7).id, piece.id);
  f.document.body.dispatch('keydown', {key:'Delete'});
  assert.equal(Game.pieceAt(c.getState().position, 6, 7), undefined);
  assert.deepEqual(lastEvaluation(f).position.pieces, c.getState().position.pieces);
  assert.equal(f.control('eval-bar').hidden, false);
});

test('Edit drag places, moves and drops pieces off the board', t => {
  const f = fixture(t), c = f.controller, grid = f.control('grid');
  const app = f.document.getElementById('analysis-board-app');
  const square = (r, col) => grid.children.find(node => +node.dataset.row === r && +node.dataset.col === col);
  const pointer = {pointerId:3,button:0,isPrimary:true,pointerType:'touch',clientX:10,clientY:10};
  function drag(source, hit) {
    source.dispatch('pointerdown', pointer);
    f.document.hit = hit;
    const release = {...pointer,clientX:50,clientY:30};
    f.document.body.dispatch('pointermove', release);
    assert.ok(app.querySelector('.board-drag-piece'));
    f.document.body.dispatch('pointerup', release);
    assert.equal(app.querySelector('.board-drag-piece'), null);
  }
  c.clearBoard();
  const palettePiece = f.control('palette').querySelector('[data-piece-type="lancer"]');
  drag(palettePiece, square(3, 2));
  const placed = Game.pieceAt(c.getState().position, 3, 2);
  assert.equal(placed.type, 'lancer');
  assert.equal(placed.facing, 2);

  c.flip();
  drag(square(3, 2), square(6, 7));
  assert.equal(Game.pieceAt(c.getState().position, 3, 2), undefined);
  assert.equal(Game.pieceAt(c.getState().position, 6, 7).id, placed.id);
  drag(square(6, 7), f.control('palette'));
  assert.equal(Game.pieceAt(lastEvaluation(f).position, 6, 7), undefined);
});

test('a cancelled or gutter drop preserves the board and Play stays click-based', t => {
  const f = fixture(t), c = f.controller, grid = f.control('grid');
  const app = f.document.getElementById('analysis-board-app');
  c.clearBoard();
  place(f, 0, 'kicker', 3, 3, 2);
  const slot = () => grid.children[3 * Game.COLS + 3];
  const pointer = {pointerId:4,button:0,isPrimary:true,clientX:10,clientY:10};
  const release = {...pointer,clientX:50};
  const start = c.getState().position;

  slot().dispatch('pointerdown', pointer);
  f.document.hit = f.control('palette');
  f.document.body.dispatch('pointermove', release);
  f.document.body.dispatch('pointercancel', release);
  assert.equal(app.querySelector('.board-drag-piece'), null);
  assert.deepEqual(c.getState().position, start);

  slot().dispatch('pointerdown', pointer);
  f.document.hit = grid;
  f.document.body.dispatch('pointermove', release);
  f.document.body.dispatch('pointerup', release);
  assert.deepEqual(c.getState().position, start);

  startBlackPlay(f);
  const playState = c.getState().position;
  slot().dispatch('pointerdown', pointer);
  f.document.hit = f.control('palette');
  f.document.body.dispatch('pointermove', release);
  assert.equal(app.querySelector('.board-drag-piece'), null);
  f.document.body.dispatch('pointerup', release);
  assert.deepEqual(c.getState().position, playState);
});

test('Play keeps analyzing the last completed turn through moves and history navigation', t => {
  const f = fixture(t), c = f.controller;
  c.clearBoard();
  const piece = place(f, 0, 'kicker', 3, 3, 2);
  place(f, 1, 'kicker', 8, 6, 0);
  startBlackPlay(f);
  const baseline = c.getState().position;
  assert.equal(lastEvaluation(f).view.hold, false);
  const grid = f.control('grid');
  grid.children[3 * Game.COLS + 3].click();
  grid.children[4 * Game.COLS + 3].click();
  const moved = c.getState().position;
  assert.equal(Game.pieceAt(moved, 4, 3).id, piece.id);
  assert.equal(moved.budget.moves, 0);
  assert.deepEqual(moved.moved, [piece.id]);
  assert.deepEqual(lastEvaluation(f).position, baseline);
  assert.equal(lastEvaluation(f).view.hold, true);
  c.flip();
  assert.deepEqual(lastEvaluation(f).position, baseline);
  assert.deepEqual(lastEvaluation(f).view, {flipped:true,hold:true});
  f.control('end-turn').click();
  const ended = c.getState().position;
  assert.equal(ended.turn, 1);
  assert.equal(ended.budget.moves, 2);
  assert.deepEqual(ended.moved, []);
  assert.deepEqual(lastEvaluation(f).position, ended);
  assert.equal(lastEvaluation(f).view.hold, false);
  assert.equal(c.getState().historyLength, 3);
  f.control('back').click();
  assert.deepEqual(c.getState().position, moved);
  assert.deepEqual(lastEvaluation(f).position, baseline);
  assert.equal(lastEvaluation(f).view.hold, true);
  f.control('back').click();
  assert.deepEqual(c.getState().position, baseline);
  assert.equal(lastEvaluation(f).view.hold, false);
  f.control('forward').click();
  assert.deepEqual(c.getState().position, moved);
  assert.deepEqual(lastEvaluation(f).position, baseline);
  assert.equal(lastEvaluation(f).view.hold, true);
  f.control('forward').click();
  assert.deepEqual(c.getState().position, ended);
  assert.deepEqual(lastEvaluation(f).position, ended);
  assert.equal(lastEvaluation(f).view.hold, false);
  assert.equal(c.getState().canRedo, false);
});

test('a new action after Undo discards the future and Undo can return to the starting board', t => {
  const f = fixture(t), c = f.controller;
  c.clearBoard();
  const piece = place(f, 0, 'kicker', 2, 2, 2);
  startBlackPlay(f);
  const baseline = c.getState().position;
  c.play({t:'move', id:piece.id, r:3, c:2});
  c.play({t:'endTurn'});
  c.undo();
  assert.equal(c.getState().canRedo, true);
  c.play({t:'rotate', id:piece.id, dir:1});
  const branch = c.getState().position;
  assert.equal(branch.turn, 0);
  assert.equal(branch.budget.rotate, false);
  assert.deepEqual(lastEvaluation(f).position, baseline);
  assert.equal(lastEvaluation(f).view.hold, true);
  assert.equal(c.getState().canRedo, false);
  c.redo();
  assert.deepEqual(c.getState().position, branch);
  c.undo();
  c.undo();
  assert.deepEqual(c.getState().position, baseline);
  assert.deepEqual(lastEvaluation(f).position, baseline);
  assert.equal(c.getState().canUndo, false);
  assert.equal(c.getState().canRedo, true);
});

test('capture history survives entering Edit and adding a replacement uses a fresh ID', t => {
  const f = fixture(t), c = f.controller;
  c.clearBoard();
  const attacker = place(f, 0, 'kicker', 4, 4, 1);
  const victim = place(f, 1, 'sprinter', 4, 5, 2);
  startBlackPlay(f);
  const baseline = c.getState().position;
  c.play({t:'attack', id:attacker.id, r:4, c:5});
  const captured = c.getState().position;
  assert.equal(captured.pieces.find(p => p.id === victim.id).removed, true);
  assert.equal(captured.budget.attack, false);
  assert.deepEqual(lastEvaluation(f).position, baseline);
  assert.equal(lastEvaluation(f).view.hold, true);
  c.undo();
  assert.equal(Game.pieceAt(c.getState().position, 4, 5).id, victim.id);
  c.redo();
  assert.deepEqual(c.getState().position, captured);
  assert.deepEqual(lastEvaluation(f).position, baseline);
  c.editCurrent();
  const editing = c.getState().position;
  assert.equal(editing.pieces.find(p => p.id === victim.id).removed, true);
  assert.equal(Game.pieceAt(editing, 4, 5).id, attacker.id);
  assert.equal(lastEvaluation(f).position.budget.attack, true, 'Edit evaluates with fresh turn actions');
  assert.deepEqual(lastEvaluation(f).position.moved, []);
  const replacement = place(f, 1, 'sprinter', 4, 6, 0);
  assert.notEqual(replacement.id, victim.id);
  assert.notEqual(replacement.id, attacker.id);
  assert.equal(new Set(c.getState().position.pieces.map(p => p.id)).size, c.getState().position.pieces.length);
  assert.deepEqual(lastEvaluation(f).position, BoardState.preparePlay(c.getState().position,c.getState().setup));
});

test('the extended board renders and flips both corners and ranks without changing the position', t => {
  const f = fixture(t), c = f.controller;
  const app = f.document.getElementById('analysis-board-app');
  const grid = f.control('grid'), ranks = f.control('ranks'), files = f.control('files');
  const lastRow = Game.ROWS - 1, lastFile = Game.COLS - 1;
  c.clearBoard();
  const piece = place(f, 0, 'crusher', 0, 0, 2);
  const white = place(f, 1, 'kicker', lastRow, lastFile, 0);
  const before = c.getState().position;
  assert.equal(grid.children.length, 117);
  assert.equal(app.style['--board-rows'], String(Game.ROWS));
  assert.equal(app.style['--board-cols'], String(Game.COLS));
  assert.equal(ranks.children.length, Game.ROWS);
  assert.equal(files.children.length, Game.COLS);
  assert.equal(ranks.children[0].textContent, '13');
  assert.equal(ranks.children.at(-1).textContent, '1');
  assert.equal(files.children[0].textContent, 'a');
  assert.equal(files.children.at(-1).textContent, 'i');
  assert.match(grid.children[0].title, /^a13/);
  assert.match(grid.children.at(-1).title, /^i1/);
  assert.ok(grid.children.at(-1).classList.contains('is-home'));
  assert.ok(!grid.children[(Game.ROWS - 3) * Game.COLS].classList.contains('is-home'));
  for(const [r,col] of Game.OBJECTIVES) assert.ok(grid.children[r * Game.COLS + col].classList.contains('is-objective'));
  f.control('flip').click();
  assert.equal(c.getState().flipped, true);
  assert.deepEqual(c.getState().position, before);
  assert.equal(lastEvaluation(f).view.flipped, true);
  assert.equal(ranks.children[0].textContent, '1');
  assert.equal(files.children[0].textContent, 'i');
  assert.match(grid.children[0].title, /^i1/);
  assert.match(grid.children.at(-1).title, /^a13/);
  c.setTool('select');
  grid.children[0].click();
  assert.equal(c.getState().selectedId, white.id);
  grid.children.at(-1).click();
  assert.equal(c.getState().selectedId, piece.id);
  grid.children.at(-1).click();
  const target=grid.children.at(-2);
  assert.match(target.getAttribute('aria-label'), /rotate Crusher west/);
  target.click();
  assert.equal(Game.pieceAt(c.getState().position, 0, 0).facing, 1);
  assert.equal(Game.pieceAt(c.getState().position, lastRow, lastFile).facing, 0);
  assert.equal(c.selectSquare(Game.ROWS, 0), false);
});

test('move history groups actions into read-only turn rows and omits passes', t => {
  const f = fixture(t), c = f.controller;
  c.clearBoard();
  const black = place(f, 0, 'kicker', 9, 0, 0);
  const white = place(f, 1, 'kicker', 6, 8, 2);
  startBlackPlay(f);
  const history = f.control('history');
  const rows = () => history.querySelectorAll('.history-turn').map(row=>row.children.map(child=>child.textContent));
  assert.deepEqual(rows(), []);
  c.play({t:'move', id:black.id, r:8, c:0});
  c.play({t:'rotate', id:black.id, dir:1});
  assert.deepEqual(rows(), [['Black','Ka5 · Ka5>']]);
  c.play({t:'endTurn'});
  c.play({t:'endTurn'});
  c.play({t:'move', id:black.id, r:7, c:0});
  c.play({t:'endTurn'});
  c.play({t:'move', id:white.id, r:7, c:8});
  const line = [['Black','Ka5 · Ka5>'],['Black','Ka6'],['White','Ki6']];
  assert.deepEqual(rows(), line);
  assert.deepEqual(history.querySelectorAll('button'), []);
  c.flip();
  assert.deepEqual(rows(), line);
  f.control('back').click();
  assert.deepEqual(rows(), line.slice(0, -1));
  f.control('forward').click();
  assert.deepEqual(rows(), line);
});

test('a winning edited board can enter Play, return to Edit and resume after removing a goal holder', t => {
  const f = fixture(t), c = f.controller;
  c.clearBoard();
  for (const [r, column] of Game.OBJECTIVES) place(f, 0, 'kicker', r, column, 2);
  startBlackPlay(f);
  assert.equal(c.getState().position.over, true);
  assert.equal(c.getState().position.winner, 0);
  assert.equal(f.control('end-turn').disabled, true);
  c.editCurrent();
  c.setTool('erase');
  c.selectSquare(...Game.OBJECTIVES[0]);
  assert.equal(c.getState().position.over, false);
  assert.equal(c.getState().position.winner, null);
  startBlackPlay(f);
  assert.equal(c.getState().position.over, false);
  assert.equal(f.control('end-turn').disabled, false);
  f.control('end-turn').click();
  assert.equal(c.getState().position.turn, 1);
});

test('winning an objective game updates the eval immediately before End Turn', t => {
  const f = fixture(t), c = f.controller;
  c.clearBoard();
  const [first, second, last] = Game.OBJECTIVES;
  for (const [r, col] of [first, second]) place(f, 0, 'kicker', r, col, 2);
  const mover = place(f, 0, 'kicker', last[0]-1, last[1], 2);
  startBlackPlay(f);
  const baseline = c.getState().position;

  c.play({t:'move',id:mover.id,r:last[0],c:last[1]});
  const won = c.getState().position;
  assert.equal(won.over, true);
  assert.equal(won.winner, 0);
  assert.deepEqual(lastEvaluation(f).position, won);
  assert.equal(lastEvaluation(f).view.hold, false);
  c.undo();
  assert.deepEqual(lastEvaluation(f).position, baseline);
  c.redo();
  assert.deepEqual(lastEvaluation(f).position, won);
});

test('presets replace the board and old history; an empty preset evaluates and stays editable', t => {
  const f = fixture(t), c = f.controller;
  c.loadPreset('three-lancers');
  const three = c.getState().position;
  assert.equal(three.pieces.filter(p => !p.removed && p.owner === 0 && p.type === 'lancer').length, 3);
  startBlackPlay(f);
  c.play({t:'endTurn'});
  c.loadPreset('empty');
  assert.equal(c.getState().mode, 'edit');
  assert.equal(c.getState().position.pieces.length, 0);
  assert.equal(c.getState().canUndo, false);
  assert.equal(c.getState().canRedo, false);
  assert.deepEqual(lastEvaluation(f).position.objectives, Game.OBJECTIVES);
  assert.equal(c.startPlay(), false);
  assert.equal(c.getState().mode, 'edit');
  assert.match(f.control('notice').textContent, /at least one piece/i);
  place(f, 1, 'lancer', 8, 8, 0);
  assert.equal(Game.pieceAt(lastEvaluation(f).position, 8, 8).type, 'lancer');
});

test('an illegal play action leaves the line, position and evaluation intact', t => {
  const f = fixture(t), c = f.controller;
  c.clearBoard();
  const piece = place(f, 0, 'kicker', 2, 2, 2);
  startBlackPlay(f);
  const before = c.getState();
  assert.equal(c.play({t:'move', id:piece.id, r:9, c:8}), false);
  assert.deepEqual(c.getState().position, before.position);
  assert.deepEqual(c.getState().history, before.history);
  assert.equal(c.getState().historyIndex, before.historyIndex);
  assert.deepEqual(lastEvaluation(f).position, before.position);
  assert.match(f.control('notice').textContent, /illegal move/i);
});

test('a second click on a current-side piece previews and commits a flipped Play rotation', t => {
  const f = fixture(t), c = f.controller;
  c.clearBoard();
  const piece = place(f, 0, 'lancer', 4, 4, 2);
  place(f, 1, 'blocker', 4, 3, 0);
  startBlackPlay(f);
  c.flip();
  const baseline = c.getState().position;
  const grid = f.control('grid');
  const square = (r, c) => grid.children.find(node => +node.dataset.row === r && +node.dataset.col === c);

  square(4, 3).click();
  square(4, 3).click();
  assert.equal(grid.querySelectorAll('.is-rotate-target').length, 0, 'the other side cannot rotate');
  square(4, 4).click();
  assert.ok(grid.querySelectorAll('.is-move').length);
  square(4, 4).click();
  assert.equal(grid.querySelectorAll('.is-rotate-target').length, 2);
  assert.equal(grid.querySelectorAll('.is-move').length, 0);
  square(3, 4).click();
  assert.deepEqual(c.getState().position, baseline, 'a Lancer half-turn keeps its rotation budget');
  assert.equal(c.getState().historyLength,1);
  square(4, 4).click();

  const occupiedTarget = square(4, 3);
  assert.match(occupiedTarget.getAttribute('aria-label'), /rotate Lancer east/);
  occupiedTarget.dispatch('mouseenter');
  assert.equal(square(4, 4).querySelector('img').style.transform, 'rotate(90deg)');
  assert.deepEqual(c.getState().position, baseline);
  occupiedTarget.dispatch('mouseleave');
  assert.equal(square(4, 4).querySelector('img').style.transform, 'rotate(0deg)');

  occupiedTarget.click();
  const after = c.getState();
  assert.equal(Game.pieceAt(after.position, 4, 4).facing, 3);
  assert.equal(Game.pieceAt(after.position, 4, 3).owner, 1);
  assert.equal(after.position.budget.rotate, false);
  assert.deepEqual(after.history.at(-1).action, {t:'rotate',id:piece.id,dir:3});
  assert.deepEqual(lastEvaluation(f).position, baseline);
  assert.equal(lastEvaluation(f).view.hold, true);
  square(4, 4).click();
  square(4, 4).click();
  assert.equal(grid.querySelectorAll('.is-rotate-target').length, 0, 'only one rotation per turn');
});

test('Escape and a nonadjacent click cancel rotation without spending the action', t => {
  const f = fixture(t), c = f.controller;
  c.clearBoard();
  const piece = place(f, 0, 'kicker', 0, 0, 2);
  startBlackPlay(f);
  const grid = f.control('grid');
  const square = (r, c) => grid.children[r * Game.COLS + c];
  const baseline = c.getState().position;

  square(0, 0).click();
  square(0, 0).click();
  assert.equal(grid.querySelectorAll('.is-rotate-target').length, 1, 'only the effective in-bounds direction is shown');
  f.document.body.dispatch('keydown', {key:'Escape'});
  assert.equal(grid.querySelectorAll('.is-rotate-target').length, 0);
  assert.equal(c.getState().selectedId, piece.id);
  square(0, 0).click();
  square(0, 2).click();
  assert.equal(grid.querySelectorAll('.is-rotate-target').length, 0);
  assert.deepEqual(c.getState().position, baseline, 'the nonadjacent click cancels instead of moving');
  assert.equal(c.getState().historyLength, 1);

  square(0, 0).click();
  f.control('end-turn').click();
  assert.equal(grid.querySelectorAll('.is-rotate-target').length, 0);
  f.control('back').click();
  square(0, 0).click();
  assert.equal(grid.querySelectorAll('.is-rotate-target').length, 0, 'history navigation clears rotation selection');
});
