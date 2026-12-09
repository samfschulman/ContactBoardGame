# Contact analysis engine

The analysis engine follows the rules implemented in this repository. It runs in
a browser Web Worker, searches sequences of complete player turns and displays
an experimental Black-positive advantage score. It is a selective search, not an
exhaustive solver or a calibrated winning-probability model.

## Try it locally

The standalone analysis sandbox needs only Node.js (tested with v24.22.3):

```sh
node scripts/analysis-preview.js
```

Open `http://127.0.0.1:8787`. Select either layout from Git, play both sides, undo
actions within the current turn, flip the board, and change thinking time. The
sandbox binds to loopback only and does not use the multiplayer login flow. Set
`ANALYSIS_PREVIEW_PORT` to change its port.

The existing multiplayer app still starts with `npm start` and its normal OIDC
configuration. The analysis panel is also integrated into that app. No new
runtime dependencies were added. Analysis is advisory: only the server can
change a multiplayer position.

## Multiplayer evaluation controls

The room creator can enable evaluation for both players using **Allow evaluation
for both players**. It defaults to off. When off, both player seats receive no
analysis snapshot and their analysis controls are unavailable. Spectators can
always show or hide their own evaluation live, independently of the room setting
and of other viewers. A permitted player's toggle is also a personal preference.
Starting a new game in the room preserves its evaluation setting.

The multiplayer panel analyzes the initial position, then only snapshots committed
by **End Turn**. Moving, rotating, attacking and undoing do not change its input or
restart its search. A spectator joining midway through a turn receives the same
last committed position. Re-enabling a viewer's toggle uses the latest committed
position. An actual game result cancels analysis and displays the winner or a
neutral **Draw** immediately; this does not analyze an unfinished turn. The
standalone sandbox intentionally analyzes partial turns to support experimentation.

The setting controls this app's built-in evaluation. Game positions and the engine
remain public; it cannot prevent a player from running a separate analysis tool.

## Modules and responsibilities

| Module | Responsibility |
| --- | --- |
| `game.js` | Existing piece definitions, legal movement/attacks, budgets and win conditions; shared Node/browser export. |
| `engine/rules.js` | Canonical snapshots, immutable action transitions, legal action generation, complete state keys. The server and search share these transitions. |
| `engine/evaluate.js` | Deterministic scoring: objectives, distinct-piece approach distances, material, mobility, capture exposure and support. |
| `engine/search.js` | Time-limited iterative deepening, complete-turn candidate generation, alpha-beta search and caches. |
| `public/analysis-worker.js` | Worker message boundary and progress/result delivery. |
| `public/analysis-panel.js` | UI controls, cancellation, stale-result rejection, score display, orientation and suggested lines. No playing rules. |
| `public/analysis-panel.css` | Evaluation bar and panel styling. |
| `room-analysis.js` | Server-side seat permissions and snapshots committed on End Turn. |
| `public/room-analysis.js` | Authorized room payload adapter; keeps the live board separate from analysis input. |
| `scripts/analysis-preview.*` | Local sandbox for inspecting the same engine independently of rooms/authentication. |

The server exposes the shared engine assets at `/analysis/`. The main browser
page submits a new analysis when it receives a changed, authorized committed
position. Chat, clocks, draw offers, player metadata and rotation-hover rendering
do not launch duplicate searches.
Starting a new search terminates the old Worker; request IDs provide an
additional guard against stale updates after a move, undo or room change.

## Rules and state contract

Analysis reads canonical coordinates and player IDs: **0 is Black, 1 is White**.
The browser's board flip affects presentation only. Snapshots include pieces,
objectives, whose turn it is, first-turn flags, remaining move/rotation/attack
budgets, already-moved IDs, and any authoritative game result.

One search ply is a **complete player turn**, including the remainder of a
partially played turn. Movement, rotation and attack may be ordered differently;
optional actions can be skipped. A capture changes the attacker's square but
does not itself consume a movement action. An already-used movement cannot be
reopened by capturing. The coded Black opening budget remains one movement,
one rotation **and an attack**, as requested. Objectives come from the current
state, including custom setups.

The search retains an end-turn fallback, evaluates successive completed depths,
and returns the deepest fully completed result when its time budget expires.
Partial deeper results do not overwrite completed results. Candidate turns are
beam-pruned before alpha-beta search, so displayed depth does not imply every
legal action sequence was examined. Large custom positions may complete less
lookahead in the same thinking time.

## Programmatic API

```js
const Game = require('./game');
const Rules = require('./engine/rules');
const Evaluation = require('./engine/evaluate');
const Engine = require('./engine/search');

const state = Game.freshState();
const result = Engine.analyze(state, {
  timeMs: 1000,
  maxDepth: 4,
  beamWidth: 10,
  rootWidth: 6,
  innerWidth: 4,
}, progress => {
  console.log(progress.completedDepth, progress.score);
});

console.log(result.score, result.bestTurn, result.pv);

// Generated actions use the same message shape as the app.
const next = Rules.applyAction(state, result.bestTurn[0]);
```

The browser UMD globals are `ContactGame`, `ContactRules`,
`ContactEvaluation`, `ContactEngine` and `ContactAnalysisPanel`. `analyze()` is
synchronous and should run in a Worker, rather than on the UI thread.

`result` includes the Black-positive raw score, `completedDepth`, node and
generated-action counts, elapsed time, whether the search was interrupted,
selectivity metadata, `bestTurn`, and a principal variation (`pv`). Each PV entry
contains a player and an ordered action list. Winning actions stop immediately;
other searched turns explicitly end with `{t:'endTurn'}`.

## Score interpretation and tuning

The UI divides the evaluator's raw score by ten for readability. Positive values
favor Black and negative values favor White regardless of board orientation.
The bar is a smooth visualization of that score, **not a winning percentage**.
Its scale is arbitrary and is not a chess centipawn or a proven exchange value.

Actual finished games display the authoritative winner, including time losses,
or a neutral draw accepted through the multiplayer draw-offer flow.
A terminal result in a searched continuation is labeled a **winning line**;
selective search does not establish that it is forced against every defense.

Evaluation weights and piece values live in the evaluation module. Search
parameters live in the search module/options. The Worker and UI do not need to
change when the evaluator is improved. Keep terminal wins strictly above any
nonterminal score. The current distance and exposure features are heuristics;
complete-turn search resolves the action sequences actually explored.

`ContactEvaluation.DEFAULT_WEIGHTS` and `DEFAULT_PIECE_VALUES` expose the frozen
defaults. Override known finite values per analysis without changing the module:

```js
const tuned = Engine.analyze(state, {
  timeMs: 1000,
  evaluationOptions: {
    weights: {objectives: 55, mobility: 0.08},
    pieceValues: {crusher: 9},
  },
});
```

For programmatic experiments, `options.evaluator(state, evaluationOptions)` can
replace the evaluator. It must be pure and return a finite score or an object
with a finite `score`. The engine still assigns authoritative terminal scores
and bounds nonterminal results. Function callbacks cannot be serialized through
Worker messages; deploy a replacement evaluation module for a browser plugin,
or send serializable `evaluationOptions` through the Worker adapter.

## Validation

Run all tests with:

```sh
node --test
```

Tests cover coded action budgets, shields, movement paths, captures before and
after movement, configured objectives, terminal winner zero, immutable states,
mid-turn search, legal suggested lines, opponent replies, time budgets,
Node/browser export parity, UI cancellation and stale-result handling, and
preview asset routes, room permissions, End Turn commitment, and agreed draws.
Transport-isolated tests execute the actual multiplayer handlers without OIDC or
network dependencies. Browser checks exercise both layouts, partial turns, undo,
board flipping, analysis enable/disable and actual Worker results. Multiplayer
OIDC authentication requires the deployment's existing account configuration.
