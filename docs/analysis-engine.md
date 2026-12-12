# Contact analysis engine

The analysis engine runs in a browser Web Worker. It searches sequences of
complete player turns and displays an advantage score in Kicker material units.
Positive scores favor White and negative scores favor Black. The analysis
board and multiplayer rooms use the **Learned** engine.

The bundled policy was fine-tuned on 601 self-play games on the 13×9 board
using the original, three-lancer, and wide three-lancer setups. Training
compares complete turns, including whether a second movement is better than
ending at the same position. The prior value head contributes a small outcome
estimate when scoring the end of a searched line. A bounded rules search
verifies all legal replies before displaying
**Forced win**. Longer selective lines appear as **Winning line**. The analysis
panel shows an error if the worker cannot load the trained model.

## Try it locally

The standalone analysis sandbox needs only Node.js (tested with v24.22.3):

```sh
node scripts/analysis-preview.js
```

Open `http://127.0.0.1:8787`. Choose a preset, edit a position, play both sides,
use **Undo** and **Redo**, flip the board, and change thinking time. The sandbox
binds to loopback only and does not use the multiplayer login flow. Set
`ANALYSIS_PREVIEW_PORT` to change its port.

The existing multiplayer app still starts with `npm start` and its normal OIDC
configuration. The analysis panel is also integrated into that app. No new
runtime dependencies were added. Analysis is advisory: only the server can
change a multiplayer position.

## Analysis board

**Start Analysis Board** beside **Create Room** opens `/analysis-board.html`.
The analysis board is also available from the login screen and needs no room or
sign-in. Everything on this board stays in the browser.

In **Edit** mode, drag either color's pieces from the palette onto the board.
Drag a piece between squares to move it or off the board to remove it. To
rotate a piece, select it, click or tap it again, and choose an adjacent square.
There are no inventory limits. Choose the side to play. A new line starting
with Black begins with one movement action.

Presets include the original layout, the Git three-lancer layout, the wider
three-lancer layout from the sketch, the earlier one-lancer trial with fast wings,
and an empty board. Loading a preset or clearing the board starts a new position.

**Play** mode follows the shared game rules for both sides. Select a piece to
see its moves and captures. Click the selected piece again to choose a rotation,
then click an adjacent square to face it. Only directions that change the
piece’s shields spend the rotation action. **Undo** and **Redo** step through
actions, including End Turn. Playing a different action after undoing starts a
new continuation. Switching to Edit lets you change the displayed position.

The evaluation bar stays beside the board, and the engine panel sits in the
left column. The right column holds the mode switch at the top. Edit shows
Pieces and Starting position below it. Play shows move history there.
The evaluation updates as you arrange pieces in Edit. During Play, analysis holds while you move,
rotate, or capture and updates after **End Turn**.
An actual game result appears immediately. Multiplayer rooms retain their
separate evaluation permissions.

The thinking-time menu defaults to 30 seconds and also offers 0.5, 1, 3, 5, 10
and 15 seconds, plus one minute.
The engine deepens until the time budget expires or it reaches the 24-turn
safety limit. It needs at least two completed turns to score a new position
with a full reply. When a played turn reaches the first position in the
suggested continuation, the panel carries forward the score and reply
already searched for that position while the engine looks deeper. An exact
forced result can appear as soon as the rules search finishes its proof.

### Notation and move history

Coordinates follow White's perspective. `a1` is on White's home row, `i13` is
the opposite corner, and the standard objectives are `b7`, `e7`, and `h7`.
Coordinates stay fixed when the view flips. The piece
letters are `S` (Sprinter), `K` (Kicker), `L` (Lancer), `C` (Crusher) and `B`
(Blocker, also called Tackle). Moves use the destination, such as `Ke4`.
Captures add `x`, such as `Lxe5`. If several eligible pieces can reach the same
square, source file, source rank, or both disambiguate them using chess rules.
Pieces that already moved or cannot legally perform that action do not count.

Rotations identify the piece's current square and append `<` for counterclockwise,
`>` for clockwise, or `V` for a half turn: `Ce3<`, `Ce3>`, `Ce3V`. These directions
are relative to the piece's previous facing, regardless of the board view.

Play history and engine suggestions use the same `public/notation.js` module.
The move history groups each player's moves, captures, and rotation on one row
per turn. Turns without a piece action are omitted. About six turns are
visible before the history scrolls. Multiplayer rooms show evaluation below
the move counters on the left and chat below move history on the right.

## Multiplayer evaluation controls

The room creator can enable evaluation for both players using **Allow evaluation
for both players**. It defaults to off. When off, both player seats receive no
analysis snapshot and their analysis controls are unavailable. Spectators can
always show or hide their own evaluation live, independently of the room setting
and of other viewers. A permitted player's toggle is also a personal preference.
Starting a new game in the room preserves its evaluation setting.

The multiplayer panel analyzes the initial position, then only snapshots committed
by **End Turn**. Moving, rotating, attacking and undoing do not change its input or
restart its search. Any visible result stays in place during an unfinished turn.
A spectator joining midway through a turn receives the last committed position.
Re-enabling a viewer's toggle uses that position. An actual game result cancels
analysis and displays the winner or a neutral **Draw** immediately.

The setting controls this app's built-in evaluation. Game positions and the engine
remain public; it cannot prevent a player from running a separate analysis tool.

## Modules and responsibilities

| Module | Responsibility |
| --- | --- |
| `game.js` | Existing piece definitions, legal movement/attacks, budgets and win conditions; shared Node/browser export. |
| `engine/rules.js` | Canonical snapshots, immutable action transitions, legal action generation, exact win-in-one-turn detection and capture sequences. |
| `engine/evaluate.js` | Turn-independent scoring based on objectives, distinct-piece approach distances, material, mobility, capture exposure and shield support. |
| `engine/search.js` | Time-limited iterative deepening, alpha-beta search, optional learned move ordering, and tactical search at the depth limit. |
| `engine/neural.js`, `public/contact-model.json` | Neural action preferences, outcome estimates and the bundled weights. |
| `engine/learned-bot.js`, `engine/tactics.js` | Learned search configuration, exact proofs and defensive checks. |
| `public/analysis-worker.js` | Worker message boundary and progress/result delivery. |
| `public/analysis-panel.js` | UI controls, cancellation, stale-result rejection, score display, orientation and suggested lines. No playing rules. |
| `public/analysis-panel.css` | Evaluation bar and panel styling. |
| `room-analysis.js` | Server-side seat permissions and snapshots committed on End Turn. |
| `public/room-analysis.js` | Authorized room payload adapter; keeps the live board separate from analysis input. |
| `public/analysis-board-state.js` | Pure preset and free-edit operations; prepares a clean position for legal play. |
| `public/analysis-board.html`, `.js`, `.css` | Analysis-board editor, legal play, navigation, history and responsive layout. |
| `public/notation.js` | Fixed coordinates, action notation, legal disambiguation and suggested-line formatting. |
| `scripts/analysis-preview.*` | Local sandbox for inspecting the same engine independently of rooms/authentication. |

The server exposes the shared engine assets at `/analysis/`. The main browser
page submits a new analysis when it receives a changed, authorized committed
position. Chat, clocks, draw offers, player metadata and rotation-hover rendering
do not launch duplicate searches.
A new position cancels an in-flight search. On a played continuation, a worker
that finished can resume from an exact stored result and deepen it. A new worker
uses the verified continuation to target the previous horizon. Compatible
positions also reuse generated turns, win checks, and static evaluations.
Request IDs guard against stale updates after a move, undo or room change.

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

The search returns the deepest completed result and retains a legal suggestion
if time expires before the first depth finishes. It checks for legal same-turn
wins before pruning and screens generated turns for immediate winning replies.
At the depth limit it continues through a small set of legal captures, direct
claims on empty objectives, and turns that combine the two. Separate budgets
leave room for a capture and recapture after a claim. Exact objective threats
give the defender a turn to respond. The static evaluation also gives partial
credit for approaching an objective, measured using different pieces for
different goals. The main search keeps a shortlist of distinct placements and
safe defenses. When a shortlisted turn leaves movement available, it also
compares extensions by several pieces against ending the turn. Large custom
positions may complete less lookahead in the same thinking time.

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
  balancedReplies: true,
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
Programmatic callers can opt into paired-depth results with
`balancedReplies: true`. With it enabled, the engine reports the deepest
completed turn pair or a verified
current-turn win. If no pair finishes, `completedDepth` remains zero and the
returned score is the static fallback.

`result` includes the Black-positive raw score, `completedDepth`, node and
generated-action counts, elapsed time, whether the search was interrupted,
selectivity metadata, `bestTurn`, and a principal variation (`pv`). When the
line ends in a win, `winningLine` is the winning player ID and `winIn` counts
that player's turns in the line. Each PV entry contains a player and an ordered
action list. Winning actions stop immediately. Other searched turns explicitly
end with `{t:'endTurn'}`.

## Score interpretation and tuning

The UI divides the raw score by ten, so a Kicker is worth 1.0 before positional
adjustments. Positive values favor Black and negative values favor White
regardless of board orientation. The static evaluator uses the same features
for both players, independent of whose turn it is. Search accounts for the
initiative and remaining legal actions.

Actual finished games display the authoritative winner, including time losses,
or a neutral draw accepted through the multiplayer draw-offer flow.
A searched terminal result shows the winner and distance. A win on the current
turn has a verified legal sequence. Longer lines use selective defenses and may
change with deeper analysis.

Evaluation weights and piece values live in the evaluation module. Search
parameters live in the search module and its options. Terminal scores are
reserved above the positional score range. Search prefers sooner wins and
later losses.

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

Run the tactical suite or compare both engines in paired games from the same
openings and with the same time per turn.

```sh
node scripts/evaluate-contact-tactics.js
node scripts/arena-contact.js --pairs 5 --time-ms 500 --preset three-lancers
```

Pass `--baseline` with a path to another checkout with the same board
dimensions. The earlier comparison against `212c8ed` used the 11-row board.
Run the commands above to compare Learned and Classic on the expanded board.

To produce a new checkpoint for independent evaluation, run
`node scripts/train-contact.js --resume public/contact-model.json --output candidate.json`.
The benchmark scripts accept the candidate path through `--weights` and the
browser loads the bundled weights from `public/contact-model.json`.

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
