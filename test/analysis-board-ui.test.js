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
    createElement(tagName) { return new FakeElement(document, tagName); },
    getElementById(id) {
      if (!nodes.has(id)) { const node = new FakeElement(document); node.id = id; nodes.set(id, node); }
      return nodes.get(id);
    },
    querySelector(selector) { return selector.startsWith('#') ? this.getElementById(selector.slice(1)) : null; },
    querySelectorAll() { return []; }
  };
  document.body = new FakeElement(document, 'body');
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

function normalPlay(f) {
  f.control('turn').value = '0';
  f.control('opening').checked = false;
  f.control('opening').dispatch('change');
  f.controller.startPlay();
}

function lastEvaluation(f) { return f.evaluations.at(-1); }

test('the analysis board creates its panel permanently enabled in Edit and Play', t => {
  let panelOptions;
  const positions = [];
  const f = fixture(t, {panel:undefined, Panel:{create(options) {
    panelOptions = options;
    return {setPosition(position) { positions.push(clone(position)); }, destroy() {}};
  }}});
  assert.equal(panelOptions.alwaysEnabled, true);
  assert.equal(f.controller.getState().mode, 'edit');
  assert.ok(positions.length > 0);
  const before = positions.length;
  f.controller.clearBoard();
  assert.ok(positions.length > before, 'an edit immediately supplies a new analysis position');
  place(f, 0, 'kicker', 3, 3, 2);
  normalPlay(f);
  assert.equal(f.controller.getState().mode, 'play');
  assert.equal(f.control('eval-bar').hidden, false);
});

test('Edit evaluates placements, free moves, rotation and deletion immediately', t => {
  const f = fixture(t), c = f.controller;
  c.clearBoard();
  assert.equal(c.getState().mode, 'edit');
  assert.equal(lastEvaluation(f).position.pieces.filter(p => !p.removed).length, 0);
  const piece = place(f, 0, 'lancer', 3, 2, 1);
  assert.equal(Game.pieceAt(lastEvaluation(f).position, 3, 2).facing, 1);
  c.selectSquare(6, 7);
  assert.equal(Game.pieceAt(c.getState().position, 6, 7).id, piece.id);
  assert.equal(Game.pieceAt(lastEvaluation(f).position, 3, 2), undefined);
  assert.equal(Game.pieceAt(lastEvaluation(f).position, 6, 7).id, piece.id);
  f.control('delete').click();
  assert.equal(Game.pieceAt(c.getState().position, 6, 7), undefined);
  assert.deepEqual(lastEvaluation(f).position.pieces, c.getState().position.pieces);
  assert.equal(f.control('eval-bar').hidden, false);
});

test('DOM move, End Turn, Back and Forward restore complete action states', t => {
  const f = fixture(t), c = f.controller;
  c.clearBoard();
  const piece = place(f, 0, 'kicker', 3, 3, 2);
  place(f, 1, 'kicker', 8, 6, 0);
  normalPlay(f);
  const baseline = c.getState().position;
  const grid = f.control('grid');
  grid.children[3 * Game.COLS + 3].click();
  grid.children[4 * Game.COLS + 3].click();
  const moved = c.getState().position;
  assert.equal(Game.pieceAt(moved, 4, 3).id, piece.id);
  assert.equal(moved.budget.moves, 1);
  assert.deepEqual(moved.moved, [piece.id]);
  assert.deepEqual(lastEvaluation(f).position, moved);
  f.control('end-turn').click();
  const ended = c.getState().position;
  assert.equal(ended.turn, 1);
  assert.equal(ended.budget.moves, 2);
  assert.deepEqual(ended.moved, []);
  assert.equal(c.getState().historyLength, 3);
  f.control('back').click();
  assert.deepEqual(c.getState().position, moved);
  assert.deepEqual(lastEvaluation(f).position, moved);
  f.control('back').click();
  assert.deepEqual(c.getState().position, baseline);
  f.control('forward').click();
  assert.deepEqual(c.getState().position, moved);
  f.control('forward').click();
  assert.deepEqual(c.getState().position, ended);
  assert.equal(c.getState().canRedo, false);
});

test('a new action after Back discards the future and Restart restores the play baseline', t => {
  const f = fixture(t), c = f.controller;
  c.clearBoard();
  const piece = place(f, 0, 'kicker', 2, 2, 2);
  normalPlay(f);
  const baseline = c.getState().position;
  c.play({t:'move', id:piece.id, r:3, c:2});
  c.play({t:'endTurn'});
  c.undo();
  assert.equal(c.getState().canRedo, true);
  c.play({t:'rotate', id:piece.id, dir:1});
  const branch = c.getState().position;
  assert.equal(branch.turn, 0);
  assert.equal(branch.budget.rotate, false);
  assert.equal(c.getState().canRedo, false);
  c.redo();
  assert.deepEqual(c.getState().position, branch);
  c.restart();
  assert.deepEqual(c.getState().position, baseline);
  assert.equal(c.getState().historyLength, 1);
  assert.equal(c.getState().canUndo, false);
});

test('capture history survives entering Edit and adding a replacement uses a fresh ID', t => {
  const f = fixture(t), c = f.controller;
  c.clearBoard();
  const attacker = place(f, 0, 'kicker', 4, 4, 1);
  const victim = place(f, 1, 'sprinter', 4, 5, 2);
  normalPlay(f);
  c.play({t:'attack', id:attacker.id, r:4, c:5});
  const captured = c.getState().position;
  assert.equal(captured.pieces.find(p => p.id === victim.id).removed, true);
  assert.equal(captured.budget.attack, false);
  c.undo();
  assert.equal(Game.pieceAt(c.getState().position, 4, 5).id, victim.id);
  c.redo();
  assert.deepEqual(c.getState().position, captured);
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
  assert.deepEqual(lastEvaluation(f).position, c.getState().position);
});

test('flip maps displayed clicks and facings while preserving the canonical position', t => {
  const f = fixture(t), c = f.controller;
  c.clearBoard();
  const piece = place(f, 0, 'crusher', 0, 0, 2);
  const before = c.getState().position;
  f.control('flip').click();
  assert.equal(c.getState().flipped, true);
  assert.deepEqual(c.getState().position, before);
  assert.equal(lastEvaluation(f).view.flipped, true);
  c.setTool('select');
  f.control('grid').children[Game.ROWS * Game.COLS - 1].click();
  assert.equal(c.getState().selectedId, piece.id);
  assert.equal(f.control('facing').value, '0');
  f.control('facing').value = '1';
  f.control('facing').dispatch('change');
  f.control('rotate').click();
  assert.equal(Game.pieceAt(c.getState().position, 0, 0).facing, 3);
  assert.equal(Game.pieceAt(c.getState().position, 10, 8), undefined);
});

test('history uses absolute notation, stays stable on flip, and its buttons jump to positions', t => {
  const f = fixture(t), c = f.controller;
  c.clearBoard();
  const piece = place(f, 0, 'kicker', 9, 0, 0);
  normalPlay(f);
  const baseline = c.getState().position;
  c.play({t:'move', id:piece.id, r:8, c:0});
  c.play({t:'endTurn'});
  const history = c.getState().history;
  assert.ok(history.some(entry => entry.label.includes('Ka3')));
  const labels = history.map(entry => entry.label);
  c.flip();
  assert.deepEqual(c.getState().history.map(entry => entry.label), labels);
  const first = f.control('history').querySelectorAll('button').find(button => button.dataset.historyIndex === '0');
  assert.ok(first, 'a start-position history button is rendered');
  first.click();
  assert.deepEqual(c.getState().position, baseline);
  assert.equal(c.getState().historyIndex, 0);
  assert.equal(c.getState().canRedo, true);
  assert.deepEqual(lastEvaluation(f).position, baseline);
});

test('a winning edited board can enter Play, return to Edit and resume after removing a goal holder', t => {
  const f = fixture(t), c = f.controller;
  c.clearBoard();
  for (const [r, column] of Game.OBJECTIVES) place(f, 0, 'kicker', r, column, 2);
  normalPlay(f);
  assert.equal(c.getState().position.over, true);
  assert.equal(c.getState().position.winner, 0);
  assert.equal(f.control('end-turn').disabled, true);
  c.editCurrent();
  c.setTool('erase');
  c.selectSquare(...Game.OBJECTIVES[0]);
  assert.equal(c.getState().position.over, false);
  assert.equal(c.getState().position.winner, null);
  normalPlay(f);
  assert.equal(c.getState().position.over, false);
  assert.equal(f.control('end-turn').disabled, false);
  f.control('end-turn').click();
  assert.equal(c.getState().position.turn, 1);
});

test('presets replace the board and old history; an empty preset evaluates and stays editable', t => {
  const f = fixture(t), c = f.controller;
  c.loadPreset('three-lancers');
  const three = c.getState().position;
  assert.equal(three.pieces.filter(p => !p.removed && p.owner === 0 && p.type === 'lancer').length, 3);
  normalPlay(f);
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
  normalPlay(f);
  const before = c.getState();
  assert.equal(c.play({t:'move', id:piece.id, r:9, c:8}), false);
  assert.deepEqual(c.getState().position, before.position);
  assert.deepEqual(c.getState().history, before.history);
  assert.equal(c.getState().historyIndex, before.historyIndex);
  assert.deepEqual(lastEvaluation(f).position, before.position);
  assert.match(f.control('notice').textContent, /illegal move/i);
});
