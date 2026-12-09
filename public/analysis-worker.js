/* Runs only in a Worker; the UI can terminate it immediately on a new position. */
'use strict';
importScripts('/analysis/game.js', '/analysis/rules.js', '/analysis/evaluate.js', '/analysis/search.js');
self.onmessage = function (event) {
  const message = event.data;
  if (!message || message.type !== 'analyze') return;
  const requestId = message.requestId;
  try {
    const state = ContactRules.snapshot(message.state);
    const initial = ContactEvaluation.evaluate(state);
    self.postMessage({type:'progress', requestId, result:{score:initial.score, depth:0, nodes:0, elapsedMs:0, pv:[], bestTurn:[], selective:true}});
    const result = ContactEngine.analyze(state, message.options || {}, update => {
      self.postMessage({type:'progress', requestId, result:update});
    });
    self.postMessage({type:'result', requestId, result});
  } catch (error) {
    self.postMessage({type:'error', requestId, error:error && error.message || 'Analysis failed.'});
  }
};
