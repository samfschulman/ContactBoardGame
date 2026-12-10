/* Runs only in a Worker; the UI can terminate it immediately on a new position. */
'use strict';
importScripts('/analysis/game.js', '/analysis/rules.js', '/analysis/evaluate.js', '/analysis/search.js');
let learnedEngine;

async function loadLearnedEngine() {
  if (!learnedEngine) {
    importScripts('/analysis/tactics.js', '/analysis/neural.js', '/analysis/learned-bot.js');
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
    let engine = ContactEngine, engineFallback = false;
    if (message.engine === 'learned') {
      try {
        engine = await loadLearnedEngine();
      } catch {
        engineFallback = true;
      }
    }
    const post = (type, result) => self.postMessage({
      type, requestId, result: engineFallback ? {...result, engineFallback:true} : result,
    });
    const result = engine.analyze(state, {...message.options, balancedReplies:true}, update => post('progress', update));
    post('result', result);
  } catch (error) {
    self.postMessage({type:'error', requestId, error:error && error.message || 'Analysis failed.'});
  }
};
