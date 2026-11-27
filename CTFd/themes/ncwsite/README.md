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
- **Scoreboard**: the prize-pool chests as a podium (silver, gold, bronze),
  graph slab and ranked rows.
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
- `static/sfx`: no audio ships; everything is synthesized.
