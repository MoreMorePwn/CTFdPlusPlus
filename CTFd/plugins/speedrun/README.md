# Speedrun game format

A second game format next to classic jeopardy. The event is a sequence of
**waves**. Each wave opens exactly one category, drawn at random by a
picker that everyone watches at the same moment (a name shuffle by default;
themes can swap it, see [Theming the picker](#theming-the-picker)). Every category is played once. The event ends after
the last category's wave.

```
           T-L                 T              T+y          T+y+z
  idle ─────┼──── lead-in ─────┼──── wave 1 ───┼──── rest ───┼──── wave 2 ── … ── ended
            │  spin: wave 1    │  category #1  │ spin: wave 2│  category #2
```

* **Lead-in** (`L`): starts at `T - L`. The picker draws wave 1. Nothing is open.
* **Wave** (`y`): only the drawn category is visible and solvable. When the
  wave closes, the category is hidden and closed for good.
* **Rest** (`z`): the picker draws the next category `draw_seconds` (default
  120) before the next wave opens, so players don't know it for most of the
  rest. A rest no longer than that draws as soon as it starts. Until the draw
  the state has `draw_at` (when it starts) and no upcoming category, and the
  banner reads "Category drawn in 7:50". Nothing is open.
* **Ended**: there are no eligible categories left at the end of a wave. You
  see "Event over" and the final scoreboard. Nothing can be solved.

Points, scoreboard and freeze work as in jeopardy. Users mode and teams mode
are both supported. Admins bypass every gate: they see and can solve
everything at all times.

## Setup

1. Pick the format:
   * on a fresh install, choose **Game Format: Speedrun** under the *Mode* tab
     of the setup wizard, or
   * on an existing install, go to *Admin → Config → Plugins → Speedrun*, or
     use the *Game format* control on the Speedrun admin page.

   The default is `jeopardy`, so existing events don't change.
2. Create challenges as usual. The category is the wave. A category is eligible
   when it has at least one **drawable** challenge at the moment of a spin:
   * visible (state `visible`)
   * already released (no `scheduled_at`, or a `scheduled_at` that has passed)
   * not restricted to a module/audience (no `module_id`)

   Challenges **without a category** and **module/audience-restricted**
   challenges are never drawn in speedrun. A category made only of them is never
   drawn and is not named anywhere in the public state.
   Scheduled challenges join the pool once their release time has passed.
3. Open *Admin → Event* (`/admin/event`) and set:
   * wave, rest and lead-in lengths, plus optional per-category wave/rest
     overrides. The rest after a wave uses that wave category's rest override.
   * excluded categories
   * hint marks
   * draw animation length (`spin_duration_ms`; a theme's picker can stretch
     it, ncwsite's wheel never spins shorter than 13.38 s)
   * the fast-solve detector toggle
4. Either **schedule** a start time `T`, or click **start now**. Start now
   begins the lead-in immediately, and wave 1 opens at `now + L`.

Leave CTFd's own start/end times empty, or make them cover the whole run. The
speedrun gates apply on top of CTFd's normal time and visibility rules.

## Hints

`hint_marks = [y1, y2, …]` are offsets in seconds from the start of each wave.
Hint `n` of a challenge (hints ordered by id, `n` 0-based) stays hidden until
the wave clock reaches `marks[min(n, len(marks)-1)]`. After that it behaves
like a normal CTFd hint: free hints unlock for free, and paid hints cost their
price.

**A hint is never released if the challenge was already solved before that
hint's mark.** Solves by admins, hidden or banned accounts (users, or teams in
teams mode) don't count. Hints released before the first solve stay released.
An empty `hint_marks` list keeps hints exactly as in jeopardy.

Unreleased hints are left out of the challenge's hint list. `GET
/api/v1/hints/<id>` and unlock attempts for them return 404.

## Solve bonuses

`solve_bonuses = [first, second, third]` (default `[0, 0, 0]`) gives extra
points to the first three **eligible** solvers of each challenge. Eligible
means non-admin, non-hidden and non-banned. The solver is the team in teams
mode and the user in users mode. Solvers are ordered by solve date, then id.

The bonus is a normal CTFd Award, so it counts on the scoreboard and respects
the freeze:
* name: `"1st solve: <challenge>"`
* category: `Speedrun bonus`
* given to the solver's `user_id`, plus the `team_id` in teams mode

A rank whose bonus is 0 creates no award. Bonuses only apply while
`game_mode = speedrun`.

Claims are stored in `speedrun_solve_bonus`, which is unique on
(challenge, rank) and on (challenge, account). This makes the bonus
idempotent under retries and concurrent solves.

The rank is the account's real position among the challenge's eligible
solvers. That position counts every eligible solve, including solves made
before speedrun mode was switched on or before bonuses were configured. So
turning bonuses on mid-wave never hands "1st solve" to the third solver. In
speedrun mode, ranks are recorded even when every bonus is 0.

If two near-simultaneous solves are saved out of order and a solve's exact
rank was already claimed, that solve takes the lowest free rank instead.
Deadlocks and lock wait timeouts (MariaDB/InnoDB, Postgres) are retried.

The public state exposes `solve_bonuses` so the UI can show "1st solve +50".

## Admin controls

| Action | Effect |
|---|---|
| schedule `{start_at}` | Sets `T` (ISO 8601 or unix ms, in the future and within a year). Refused when no category is eligible. Only works while idle or scheduled. If `T - L` has already passed, the lead-in starts now. |
| start | The lead-in starts now and wave 1 opens at `now + L`. Refused when no category is eligible. |
| pass | Ends the current phase now and moves to the next one. While scheduled, the lead-in starts now. While paused, it resumes first. In a rest before its draw, it skips to the draw instead: the picker spins now and the wave opens `draw_seconds` later (pass again to open it at once). |
| pause / resume | Freezes the phase clock **and** hint marks. On resume, the current phase start and end move later by the paused duration. While paused, **everything is hidden** from players, exactly like a rest: the challenge list is empty, and detail, attempts, files, hints and unlocks return 404. Admins are unaffected. |
| extend `{seconds}` | Pushes the current phase end back. While scheduled, it moves `T`. |
| force `{category}` | During a wave, before the start, while scheduled, or in a rest before its draw, the next spin lands on that category. During a lead-in or rest whose category was already revealed, it is replaced and a new spin starts now. The category must be in the pool: not played yet, not excluded, and with drawable challenges. |
| reset | Back to idle. Clears the schedule, the played list and the current wave. Solves are untouched. |
| game_mode `{mode}` | Switches between `jeopardy` and `speedrun`. |

## Engine

* **Single row** `speedrun_state` (id=1), created by the plugin migration.
* **Lazy and server-authoritative:** every state read and every gate check
  advances the state machine to `now`. It applies each transition whose boundary
  is `<= now`. The new phase starts at the previous phase's **scheduled** end, so
  boundaries stay exact even when nobody made a request at the boundary time.
  No background thread is needed.
* **Random picks** happen once per spin and are stored.
* **Concurrency:** each process holds a lock. The row is read `SELECT … FOR
  UPDATE` where the database supports it. `version` is an optimistic-lock
  counter (`UPDATE … WHERE version = n`), so with several workers a transition
  and its pick are committed exactly once.
* **On every change:** `version` goes up, the challenge caches are cleared, and
  an SSE event `type="speedrun"` is published with the public state.
* **Fast-solve detector:** when `game_mode = speedrun` and
  `disable_fast_solve_detector` is true (the default), the anti-cheat fast-solve
  detector (`_detect_solve_timing`) is skipped.

## Configuration keys

* `game_mode`: `"jeopardy"` | `"speedrun"`
* `speedrun_settings` (JSON):

```json
{"wave_seconds": 1800, "rest_seconds": 300, "lead_in_seconds": 120, "draw_seconds": 120,
 "overrides": {"Crypto": {"wave_seconds": 2400, "rest_seconds": null}},
 "excluded_categories": [], "hint_marks": [600, 1200, 1800],
 "spin_duration_ms": 6000, "disable_fast_solve_detector": true,
 "solve_bonuses": [0, 0, 0]}
```

## HTTP API

* `GET /api/v1/speedrun/state`: public. Returns the countdown and timeline
  state. It only names the current category, the played ones, the revealed
  upcoming category and the draw's candidates. Full admins also get
  `remaining`, `forced_next` and `settings`.
* `GET /api/v1/speedrun/admin/state`: the state plus admin extras. Admin only.
* `GET|PATCH /api/v1/speedrun/admin/settings`: returns the settings, `game_mode`
  and every category with its challenge counts. Admin only. `PATCH` accepts
  partial settings, and also `game_mode`.
* `POST /api/v1/speedrun/admin/<action>`: the actions above. Returns the state
  plus admin extras. Invalid transitions return `400 {"success": false,
  "errors": [...]}`. Admin only.

The admin endpoints need a `CSRF-Token` header, like the rest of the admin API.
Assistants need the `config` permission (for both the Event page and the admin
API). The generic configs API (`/api/v1/configs`) refuses `game_mode`. Change
it on the Event page instead, so the switch rules always apply: a run must be
reset first, and the jeopardy start/end/pause are cleared.

## Core hooks used

The plugin needs no speedrun-specific code in core. It registers through:

* `CTFd.utils.challenges.gates`: `register_challenge_gate(fn)` and
  `register_hint_gate(fn)`, per app. Non-admin requests consult them for:
  * the challenge list, detail, attempt, solves, rating and solution
    (`CTFd/api/v1/challenges.py`)
  * hints (`CTFd/api/v1/hints.py`)
  * unlocks (`CTFd/api/v1/unlocks.py`)
  * challenge and solution file downloads (`CTFd/views.py`)

  A gated object answers 404, as if it didn't exist.
* `CTFd.utils.challenges.solve_listeners.register_solve_listener(fn)`:
  `fn(challenge, user, team)` is called after a correct solve is committed in
  the attempt flow. The solve bonuses use it.
* `CTFd.utils.anti_cheat.register_detector_suppressor(fn)`: skips a built-in
  detector.
* The `game_mode` field of the setup wizard.

## Front end

`assets/speedrun.js` and `assets/speedrun.css` are injected on every page.
They hide themselves when `enabled` is false. They render the banner, the
category picker overlay and the challenge-board empty states. `templates/speedrun/admin.html`
and `assets/admin.js` make up the admin page.

## Theming the picker

When a category is drawn, `speedrun.js` opens a full-screen overlay. The
overlay shell (title, result line, "Next: X opens in m:ss" caption, Close
button, focus trap, Esc) and all the timing are the plugin's: the server
clock, the spin start and duration, late joiners, once per spin per tab, and
reduced motion. The animation in the middle is a **picker**, and a theme can
choose or bring its own.

### Choosing a picker

Put this in the theme's `base.html` `<head>`:

```html
<meta name="speedrun-picker" content="slot">
```

or set `window.SpeedrunConfig = {picker: "slot"}` before the page's scripts
run. A missing or unknown name falls back to the default.

| Name | Where | Looks like |
| --- | --- | --- |
| `shuffle` | plugin, **default** | One big name cycling through the candidates in a seeded order, slowing down, then the result pops; chips list every candidate. |
| `slot` | plugin | A slot-machine reel behind a pay line that spins down and stops on the result. |
| `wheel` | ncwsite theme only | The prize wheel (`themes/ncwsite/static/js/speedrun-wheel.js`). |

The built-ins are styled with `--sr-*` variables (`--sr-pick-highlight`,
`--sr-pick-card-bg`, `--sr-pick-card-border`, `--sr-pick-name-size`,
`--sr-slot-item-h`, `--sr-slot-frame`, `--sr-slot-bg`, ...; see
`assets/speedrun.css`).

### Writing a picker

Register it from any script. Load order does not matter: before
`speedrun.js` runs, `window.SpeedrunPickers` is a plain array it picks up;
afterwards it is the registry, and `push` is an alias of `register`.

```js
(window.SpeedrunPickers = window.SpeedrunPickers || []).push({
  name: "dice",                                   // what <meta name="speedrun-picker"> selects
  titles: { spinning: "Rolling for wave {n}", landed: "Wave {n}" }, // optional
  showsResult: true,          // optional: you draw the result, the shell's result line is hidden
  minDurationMs: 0,           // optional: never spin shorter than this
  create: function (ctx) {
    var face = document.createElement("div");
    face.className = "my-dice";
    ctx.el.appendChild(face);
    var rnd = ctx.rand(ctx.seed);                 // same sequence on every client
    var order = ctx.candidates.map(function () { return Math.floor(rnd() * ctx.candidates.length); });
    return {
      frame: function (p) {                       // p: 0..1, a pure function of p
        var step = Math.floor(ctx.ease(p) * 24);
        face.textContent = ctx.candidates[order[step % order.length]];   // textContent, never innerHTML
        face.style.transform = ctx.reducedMotion ? "" : "rotate(" + step * 90 + "deg)";
      },
      land: function () {
        face.textContent = ctx.result;
        face.style.transform = "";
        face.classList.add("my-dice--landed");
      },
      destroy: function () { face.remove(); },
    };
  },
});
```

`create(ctx)` receives:

| Field | Meaning |
| --- | --- |
| `el` | Empty container inside the overlay; draw in here. It is already in the document. |
| `candidates` | Category names in the server's order (strings). |
| `resultIndex`, `result` | Index and name of the drawn category. |
| `seed` | Integer derived from the spin (start time + category): identical on every client. |
| `startedAt` | Server time the spin started, in ms (the same as the events' `detail.startedAt`). |
| `rand(seed)` | Seeded PRNG factory: `var r = ctx.rand(ctx.seed); r()` gives the same `[0, 1)` sequence everywhere. Never use `Math.random()`. |
| `ease(p)` | The default deceleration curve (strong start, long slow-down). |
| `durationMs` | Spin length: the admin's spin length, or the picker's `minDurationMs` when that is longer. |
| `reducedMotion` | `prefers-reduced-motion: reduce` is on. |
| `tick()` | Call when the picker passes an item; it fires the throttled `speedrun:tick` window event that themes use for sounds. |

It returns `{frame(p), land(), destroy()}`:

* **`frame(p)` must be a pure function of `p`** (0..1, the spin progress on
  the server clock). It is called on every animation frame, and a client
  that opens the page mid-spin starts at the current `p`, so every screen
  shows the same thing at the same moment. Keep no state that depends on how
  many frames were drawn (a counter, an accumulated angle); derive everything
  from `p`, `seed` and the candidates.
* **`land()`** shows the final result. It is called once, at the end of the
  spin. A late joiner (the page opens after the spin ended) gets `create()`
  followed directly by `land()`, without any `frame()`.
* **`destroy()`** removes what the picker added (listeners, timers, nodes).
* **Reduced motion**: the shell calls `frame(0)` once, shows "Choosing...",
  and calls `land()` at the landing time. Draw a still state and avoid
  transitions in `land()` when `ctx.reducedMotion` is true.
* **Escaping**: category names come from admins; put them in the DOM with
  `textContent` (or SVG `<text>` nodes), never `innerHTML`.
* If `create()` throws or returns something without `frame`/`land`, the
  error is logged and the default `shuffle` is used, so a broken theme picker
  never blocks the draw.

* **`minDurationMs`** (optional, on the definition) is the shortest spin the
  picker accepts; a shorter admin setting is stretched to it. ncwsite's wheel
  asks for 13.38 s, so it always lands on the drop of its music. The stretched
  length counts everywhere on the page, so the status bar does not name the
  next category before the picker lands.

Window events for sounds or effects: `speedrun:spin` and `speedrun:landed`
(`detail.picker` is the picker's name; `detail.startedAt` is the server time
the spin started, in ms, and `detail.durationMs` its length after
`minDurationMs`) and `speedrun:tick`. `speedrun:hint` fires when a hint mark
has just released hints in the open wave: `detail.label` is "Hint 2 unlocked"
(or "Hints 3–4 unlocked" when the last mark releases several, "New hint
unlocked" when there is no single number; strings `hintOne`, `hintRange`,
`hintNew`), `detail.from`/`detail.to` the hint numbers (1-based, null when
unknown), `detail.count` how many hints came out and `detail.category` the
wave's category. It comes from two state fields: `hints_released`, how many of
the wave's hints are out (null outside a running wave), and `latest_hint`, the
highest hint number among them. A mark that released nothing (every challenge
already solved) stays quiet, and hints out before the page loaded never fire
it. Screen readers hear the label and the category. To time something against the spin, use
`window.Speedrun.now()`, the server clock.

