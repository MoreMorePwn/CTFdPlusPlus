# NCW site

A participant theme for CTFd++ built from the National Cyber Week website,
[ncw.cscbinus.org](https://ncw.cscbinus.org/) (CSC BINUS). The site is a descent
into a painted cave, chamber by chamber; this theme turns every CTFd page into
another chamber of that cave. Select `ncwsite` in Admin > Config > Theme. Admin
pages keep the admin theme.

It has the same feature set as `ncw2026`, restyled to the site's design
language rather than Persona 5.

## Design language (taken from the site)

- **Palette**: cave black `#0d0907`, parchment `#f1e9cf`, rust `#b23a2a`
  (buttons, active pills), ember `#ff8a3c`, torch `#ffb35c`, gold `#ffd25c`
  and the yellow/black hazard stripe.
- **Type**: Antropos for carved display titles, Saira Condensed ExtraBold for
  wide-tracked uppercase kickers and labels, Quicksand for body text.
- **Furniture**: "Chamber 02 / 05" kickers, torn-paper plaques tilted by two
  degrees, warm stone slabs with uneven corners, pill buttons and chips, jagged
  rock edges between sections, glowing ember nodes on a lava vein, speech
  bubbles from the explorer mascot (on the entrance it sits right over her head), a
  depth meter with pebble nodes and a boulder "Surface" button. Small round controls
  (mute, "+") are pebbles rather than circles (`--cv-pebble`). Loading states show a
  swinging miner's lantern (`loading()` in `macros/cave.html`, inline SVG, still in
  Simplified mode).
- **Motion**: carved letters drop into place, the cave mouth pulses, the fire
  flickers, motes drift, a torch follows the pointer, and the site's
  Animated / Simplified switch is in the navbar.

## What it does

- **Torch selector**: hovering or focusing the navbar, depth meter, challenge
  tunnels, buttons, brackets and settings tabs slides a flickering, torch-lit
  pill with an ember under it onto the item.
- **Rope-and-rock page transitions**: a rope drops and a slab of rock rises over
  the page; the next page lifts it away upward, so each click reads as climbing
  deeper. Navigation starts on click, so the request is already in flight. If
  the server is slow, the site's "NCW" loader with a burning crack and
  "Lighting the torches" appears on the rock. Downloads, new tabs, modals,
  `/api`, `/files` and hash links are excluded, and the curtain lifts itself if
  a script fails to load.
- **Correct-flag splash ("Treasure found!")**: the screen darkens, the gold
  chest drops and bounces, light shafts and embers burst out, the title carves
  itself in and a plaque shows the challenge name and points, with a random NCW
  mascot. It holds until the player clicks anywhere (or presses Enter, Space or
  Esc). A wrong flag flashes the input and shakes the hazard-striped dialog while
  its stripes march. Flag attempts are observed by wrapping `fetch`, so core's
  challenge code is untouched.
- **Sound effects**: CC0 recordings (mostly Kenney packs) voiced for a cave:
  pebble ticks, wooden knocks, stone slabs grinding, a rope-and-boulder
  whoosh, a chest thump with coins and a steel-drum treasure jingle. Any
  effect without a recording falls back to a WebAudio synth voice. They are
  **muted by default**. The speaker button in the navbar opens a volume
  dropdown with a mute toggle and a 10-flame scale (drag, click a flame, or
  use the arrow keys). Both settings are remembered per browser. Files,
  sources and licences are listed in `static/sfx/README.md`; recordings can be
  swapped without code changes.
- **Depth meter** (wide screens): one ember node per main chamber (entrance,
  challenges, scoreboard, users, teams), the current one glowing, and a depth
  gauge that counts from the previous page's depth to this one's.

Motion levels:

| Context | Behaviour |
| --- | --- |
| Desktop | Full choreography, torch light, parallax and idle loops |
| Phone or touch screen | Shorter, simpler motion; no torch, parallax or idle GSAP loops |
| `prefers-reduced-motion` or "Simplified" | No transitions or loops; the splash is a simple fade |
| GSAP blocked | Everything works; only the decoration is skipped |

## Pages

Every participant page has its own layout:

- **Home**: the site's cave entrance (painting, pulsing cave mouth that links to
  the challenges, explorer in the bush with a speech bubble, "Deeper" control),
  then the fire chamber with the countdown painted on the wall. The index
  page's content from Admin > Pages is not shown on the homepage; use other
  pages for rules or info.
- **Challenges**: tunnel menu and stone tablets per vein; solved tablets glow
  gold and carry a "Looted" chest tag. The challenge dialog is the site's
  "About NCW" plaque: hazard frame, rust title band, parchment body, grey stone
  submit band.
- **Scoreboard ("The dig")**: the standings drawn as a mine in cross-section, with the
  ranked rows below it. See "The dig" further down.
- **Login, register, reset password, confirm, team create/join/invite and
  enrollment**: the site's registration page: plaque title, an info tablet, the
  form slab and the explorer.
- **Notifications**: the site's FAQ chat: the explorer asks (title), base camp
  answers (message).
- **Users and teams**: numbered roster rows (numbering continues across pages) and a pill search bar;
  profiles get chips, place and score tiles, members, awards, solves on the
  lava-vein timeline and the stats graphs. Team captain tools and modals are
  core's.
- **Settings**, generic pages and **errors** ("uncharted tunnel" with the explorer puzzling
  over her map).

Every core feature keeps working, including solver uploads, AI sources, ratings,
hints, brackets, tokens and notifications. `{{ Plugins.styles }}` and
`{{ Plugins.scripts }}` stay in `base.html` for plugins such as ctfd-warden.
The cave is designed dark-first; light ("daylight") mode follows the core
theme switch and the OS preference. Core theme fallback must stay enabled (the
default).

## The dig (scoreboard)

`templates/scoreboard.html`, `static/js/mine.js` and `static/css/mine.css`.

- **One shaft per account**, the top 10 from left to right. Depth is score, read off
  the ruler on the left; the ruler rescales only when the leader outgrows it. The
  top three carry the gold, silver and bronze chests, and the viewer's own shaft is
  outlined and tagged "You".
- **Every solve is a gem** set in the shaft wall at the depth it was found. The
  colour and cut follow the challenge category (the legend above the pit says
  which), the first solve of a challenge is a **diamond**, and a positive award
  (for example a speedrun solve bonus) is a **gold nugget**. Hint costs and other
  negative awards only make the shaft shallower.
- **When a solve comes in** the other shafts dim and the miner swings the pickaxe 6
  to 10 times, faster and faster, until the rock cracks. Then a slot-machine style
  **win screen** takes over the whole page (above the navbar; it never takes
  clicks): a flash and a shake, spinning rays in the gem's colour, the tier slammed
  in letter by letter, the team, the gem, the points rolling up, the challenge and
  its category, a fountain of gems and coins and fireworks. On top of that come
  explosions (a fireball, a shockwave ring and sparks; one behind the lettering
  as it lands and a chain of them when the points land), lightning strikes that
  light the sky, and from "Big find!" up a wall of flames along the bottom with
  embers rising and heat glowing in from the edges. A first blood also gets a
  money rain (banknotes tumbling down from the top, `win_cash`) and an
  announcer calling it (`win_voice`, `static/sfx/first-blood.mp3`; the music
  steps back while the line is spoken). When the points land
  there is a second slam and the letters bounce in a wave. After it the gem flies
  up to the score, the shaft digs deeper and shafts that changed rank slide past
  each other.
- **Tiers** (longer and louder as they go up): "Nice find!" (3.6 s), "Big find!"
  (4.8 s) and "Mega find!" (6 s) for solves worth under 40%, 40-75% and over 75% of
  the most valuable solve so far; "Bonus!" (3.6 s) for awards; and "First blood!"
  (9 s), the jackpot, which adds chasing marquee bulbs, side cannons and the most
  fireworks. Finds are shown one at a time, oldest first. A backlog shows at most
  6 per poll (first bloods are never the ones dropped) and plays at 0.7 of the
  length. The lengths and counts are the `TIERS` table in `mine.js`.
- **Sound** is off until the visitor turns it on, like the rest of the theme. The
  "Sound off / Sound on" switch in the mine's header does it in one click (the
  navbar speaker opens the volume menu instead), and that click is also the one
  browsers require before a page may play audio, so a projector needs it once
  after every reload. With sound on it is laid on thick: a first blood starts
  about 240 sounds in 14 seconds.
  - Build-up: `dig` on every swing, rising in pitch, pebbles after each,
    `win_riser` under the last swings and `win_crack` as the rock splits.
  - Win screen: `win_slam` (a deep thump), `win_letter` for every letter,
    `win_tick` rising while the points roll, `win_bell` ringing for mega finds
    and first bloods, `win_coins` without a break, `win_sparkle`, and `win_pop`
    with every firework, `win_boom` with every explosion, `win_thunder` with
    every lightning strike and `win_fire` while the flames burn.
  - When the points land: `win_total` and another slam, then more slams as the
    letters bounce.
  - After it: `win_out` as the screen is swept away, `win_bank` as the gem
    reaches the score and a few last `dig` hits as the shaft deepens.
- **Backing music**: when the admins have uploaded solve music (Admin > Config >
  Sounds, the same tracks the correct-flag screen plays), one of them plays
  under the win screens. The tracks are a shuffled pool: every one plays once
  before any repeats, and a track that ends mid-batch hands over to the next.
  Every track is levelled to the same loudness after it is decoded (RMS -8
  dBFS, silence at its start skipped), on the correct-flag screen too, so
  uploads need no preparation. It starts as the first screen of a batch lands, drops
  back while the next shaft is being dug, and fades out after the last gem is
  banked; every batch starts the track from its beginning. Its level under the
  effects is `music` in `window.CAVE_MINE` (0.4 by default, 0 turns it off),
  multiplied by the admin's solve-music volume. Without uploaded music the win
  screen plays its own jingle instead: an arcade arpeggio per tier (`win_nice`,
  `win_bonus`, `win_big`, `win_mega`) or the `win_blood` fanfare, with more
  chained once the points land.
- To try a tier without a real solve, run `CAVE_MINE_API.preview("blood")` in the
  browser console on the scoreboard (also `"mega"`, `"big"`, `"nice"`, `"bonus"`;
  an optional second argument picks the shaft, 0 being the leader).
- **Data**: `GET /api/v1/scoreboard/top/50`, polled every 15 seconds; new solves
  are found by comparing polls, so nothing the API hides (a frozen scoreboard,
  hidden accounts) is shown. The ranking table refetches when the mine changes.
  Solves in that response carry `challenge_name` and `category` (both null for
  awards and for challenges that are not visible). First bloods are worked out from the accounts
  in the response, so they are exact for events with up to 50 accounts.
- **Options**: set `window.CAVE_MINE = { lanes: 10, poll: 15000, fetch: 50, music: 0.4 }`
  before `mine.js` loads (for example in the theme header) to change the number
  of shafts, the polling interval in milliseconds, or how many accounts are requested.
- In Simplified mode and with `prefers-reduced-motion` the mine still updates but
  jumps to the new state, with no win screen. On narrow screens the pit scrolls sideways.
- **Freeze**: once the scoreboard freeze time passes, the mine stops moving for
  everyone: no win screens, sounds, count-ups, sparkles or dig-in, and no idle
  motion (miners, pickaxes, lamps, ore glow). The "Live" badge turns into a steady
  ice-blue "Frozen". The freeze time comes with the page and with every poll (the
  `freeze` field of `/api/v1/scoreboard/top/<n>`), and the page uses the server's
  clock, so a freeze set, moved or cleared while the page is open takes effect within
  a second of its time (or at the next poll if it was set after that time). Scores
  still change silently if a solve dated before the freeze arrives late.
- The miners are built from the sticker art by `tools/build_mine_sprites.py`
  (needs Pillow); gems, pickaxe and rock are inline SVG and CSS.

## The wheel (speedrun)

In a speedrun event the category of each wave is drawn on a prize wheel
(`static/js/speedrun-wheel.js`, styles in `static/css/speedrun.css`), set to
its own music: one of six 60 s tracks (`static/sfx/spin-music*.mp3`, listed
under `spin_music` in the manifest), picked from the spin's start time so
everyone in the room hears the same one. Each track's drop, tempo and beat
grid were measured from the file and sit in `TRACKS` in the wheel's script,
with a gain that evens out their loudness (to -6.7 LUFS). Only the picked
track is decoded.

- **Length**: the wheel never spins shorter than 13.38 s (13 s rounded up to
  whole beats); a shorter *spin duration* on the Event admin page is stretched
  to it (`minDurationMs`, see the plugin's README). It always lands on its
  track's drop: the music starts (drop minus the spin length) into the track,
  and each track's drop is its earliest strong one after 13.4 s, so the music
  starts near the beginning (0.6 to 12 s in). Spins shorter than the drop
  (14 to 25.5 s, depending on the track) play straight through; longer ones
  repeat the two bars before the drop. The wheel pulses on the picked track's beat. Keep the
  *draw before each wave* setting (a rest draws that long before its wave; 120 s by default)
  and the lead-in longer than the spin plus about 7 s for the result.
- **Motion**: it leaves at about 3,600 degrees a second, blurs and drops its
  labels while it is a blur, and slows into a crawl.
- **Landing**: always a hair inside the drawn category, right next to a peg:
  either it just crept over the peg or it stopped just short of the next one.
  Everything is derived from the spin's seed, so every screen shows the same.
- **Wave**: a music-video style circular wave around the wheel: a glowing
  closed curve in three layers, mirrored left and right, its bulges following
  the music's spectrum (bass at the bottom) through a Web Audio
  `AnalyserNode`, or the beat when the sound is off. Gold while the sections
  are a blur, then the colour of the section under the pointer.
- **On the beat**: the wheel thumps (a zoom and a drop) and every light
  flashes on each beat: hardest on the bar lines and in the heavy part,
  lighter at the start of the build-up and growing as the wheel creeps closer,
  twice a beat in the last bar.
- **The result**: on the drop a wall of fire in the winning section's colour
  erupts from the bottom of the screen behind the wheel, its tallest tongues
  reaching the top (a canvas particle fire:
  soft additive sprites rising with turbulence) and sparks burst off the rim;
  the fire pumps with the music until the overlay closes. There is no Close
  button and no "Next: ... opens in" line: a click anywhere but the wheel (or
  Escape) closes it. Late joiners get
  it without the eruption; Simplified mode and reduced motion a still frame of
  it and of the wave, and no beat effects.
- **The reveal**: one beat after the landing a cut-in: a dark strip snaps
  open and the category's icon and name, as big as fits, whip in from the left,
  drift, and whip out to the right. Two beats later the title slam: a slanted
  band in the winning colour hits between black bars with an impact frame (a
  white flash, an inverted frame, a shake, a boom): a headline, a strip naming
  the wave, and a glowing burst of light (soft bloom, uneven turning rays,
  drifting specks, drawn on a canvas and pulsing on the beat) with the icon
  and the name centred inside it. They are sized by script to the largest that
  keeps every corner in the solid white, the name wrapping only between words,
  and refit when the window changes. On tall screens the burst sits under the
  headline. A late joiner gets the banner at once, without the cut-in.
- **Closing**: there is no Close button and no "Next: ... opens in" line.
  Once the cut-in and the banner have played, a click anywhere but the wheel
  (or Escape) closes it; clicks and Escape before that are ignored.
- **Hint unlocked**: when a hint mark releases new hints during a wave
  (`speedrun:hint`), wherever the player is on the site: the sound
  (`static/sfx/hint.mp3`, `hint` in the manifest) and the cut-in's thin cousin,
  a gold strip about a quarter of its height that snaps open mid-screen while
  "Hint 2 unlocked" (the hint's number) with a bulb and the category whips
  in from the left, drifts and whips out, a glint running along the strip,
  over 3 s. Clicks go through it and it sits above dialogs. A hidden tab gets
  the sound only; Simplified mode and reduced motion a still strip. It does
  not fire for hints released before the page loaded, nor at a mark where
  every challenge was already solved. An open challenge dialog shows the new
  hint once it is reopened.
- **Category icons** (`static/js/category-icons.js`):
  `window.CAVE_CATEGORY_ICON(name)` returns `{key, svg}`, matching names
  loosely, so "Binary Exploitation", "binex" and "Pwn" share the pwn icon, as
  do "Crypto"/"Cryptography", "OSINT"/"Recon", "Rev"/"Reverse Engineering",
  "Web3"/"Blockchain"/"Smart Contracts" and so on: web, pwn, crypto, reverse,
  forensics, osint, stego, blockchain, ai, mobile, hardware, network, cloud,
  game, code (ppc), shell (boot2root, pentest, jails), misc, and a flag for
  anything else. Line icons drawn for this theme, in `currentColor`.
- **Sound** (with the theme's sound on): the swoosh, a tick per peg (quieter
  under the music), the music, and the latch as it stops. The music is
  scheduled on the server clock (allowing for the output latency), so a page
  opened mid-spin, or sound turned on mid-spin, joins in time. It fades out
  when the overlay closes and is only downloaded once a speedrun event is
  running.

## Assets and licences

- `static/img/scenes`: cave paintings, the explorer mascot (three poses), chests,
  the fire and the cave-painting glyphs, taken unmodified from
  ncw.cscbinus.org (CSC BINUS, National Cyber Week). Pages sit on a plain
  cave-black (or daylight parchment) background; the site's blurred chamber
  backgrounds (`blur-*`) are no longer used by any template.
- `static/img/stickers`: the NCW mascot stickers, copied from the `ncw2026`
  theme (also from ncw.cscbinus.org).
- `static/img/logo`: the NCW eagle from the site's icon, resized for the
  favicon. An uploaded CTF logo or small icon in Admin > Config takes
  precedence over the "NCW" wordmark and the eagle favicon.
- `static/fonts`: Saira Condensed and Quicksand (SIL OFL 1.1) and Antropos by
  Lutz Baar (distributed by its author as a free font), all as served by the
  site. Licence notes are next to the fonts.
- `static/vendor`: GSAP 3.13.0 with CustomEase and CustomWiggle, under the GSAP
  Standard License (free, including commercial use). See `GSAP-LICENSE.md`.
- `static/img/mine`: the scoreboard miners, built from the stickers above by
  `tools/build_mine_sprites.py`.
- `static/sfx`: CC0 recordings with a synthesized fallback for every effect. Sources and
  licences are in `static/sfx/README.md` and `CREDITS.txt`.
