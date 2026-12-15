/* Runs only in a Worker; the UI can terminate it immediately on a new position. */
'use strict';
importScripts('/analysis/game.js', '/analysis/rules.js', '/analysis/evaluate.js', '/analysis/search.js',
  '/analysis/tactics.js', '/analysis/neural.js', '/analysis/learned-bot.js');
let learnedEngine;
const cache = {};

async function loadLearnedEngine() {
  if (!learnedEngine) {
    const response = await fetch('/contact-model.json');
    if (!response.ok) throw new Error('Unable to load the Contact model.');
    learnedEngine = ContactLearnedBot.create(await response.json());
  }
  return learnedEngine;
}

self.onmessage = async function (event) {
  const message = event.data;
  if (!message || message.type !== 'analyze') return;
  const requestId = message.requestId;
  try {
    const state = ContactRules.snapshot(message.state);
    const engine = await loadLearnedEngine();
    const post = (type, result) => self.postMessage({ type, requestId, result });
    const options = {...message.options, cache};
    const result = engine.analyze(state, options, update => {
      if (update.completedDepth >= 2 || update.forced || (update.winningLine === state.turn && update.winIn === 1)) {
        post('progress', update);
      }
    });
    post('result', result);
  } catch (error) {
    self.postMessage({type:'error', requestId, error:error && error.message || 'Analysis failed.'});
  }
};
