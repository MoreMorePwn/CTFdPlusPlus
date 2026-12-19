# Sound effects

`js/ncwsite.js` reads `manifest.json` and plays the recordings listed there.
Any effect name that is missing from the manifest, or whose file fails to load,
falls back to the WebAudio synth voice in the JS. A list plays a random entry
each time:

```json
{
  "victory": ["treasure-1.mp3", "treasure-2.mp3"],
  "move": "pebble.mp3"
}
```

`victory` is the soundtrack for the correct-flag splash. It replaces the
splash, hit and stinger sounds, follows the volume slider and fades out
when the splash is dismissed. `splash`, `hit` and `stinger` only play if no
`victory` file loads.

Admins can override the victory track without touching this folder: tracks
uploaded in Admin > Config > Theme > Solve music replace the manifest's
`victory` entries (random pick, scaled by the volume set there).

## Current sounds

Every file is mono MP3 (44.1 kHz; 96 kbps, 128 kbps for `victory`). MP3 is
used because Safari's Ogg support is unreliable. Leading silence is trimmed,
each file has a short fade-out, and levels are matched so UI ticks sit far
below the splash: ticks peak around -10 dBFS (about -31 LUFS over 100 ms) and
the victory tracks measure about -16 LUFS integrated.

| Name | When it plays | File(s) | Made from |
| --- | --- | --- | --- |
| `move` | The torch selector moves to a menu item | `pebble-1..4.mp3` | Single die hits from `die-throw-1..4`, high-passed into pebble ticks (Casino Audio) |
| `hover` | The pointer enters a challenge tablet or roster row | `pebble-light-1..2.mp3` | The same die hits, high-passed further and quieter (Casino Audio) |
| `select` | A menu item, hint or form is confirmed | `knock.mp3` | `impactWood_light_002` (Impact Sounds) |
| `tab` | A tab in the challenge dialog or settings is clicked | `knock-light.mp3` | `impactWood_light_004`, quieter (Impact Sounds) |
| `back` | Reserved for cancel actions | `knock-low.mp3` | `impactWood_medium_002` (Impact Sounds) |
| `open` | A dialog or the mobile menu opens | `slab-open.mp3` | Part of `scrape-2` (Scrapes) |
| `close` | A dialog or the mobile menu closes | `slab-close.mp3` | Part of `scrape-1` (Scrapes) + `footstep_concrete_000` settling thud (Impact Sounds) |
| `type` | Typing in the flag field, auth forms or search | `chalk-1..3.mp3` | 60 ms grains of `scrape-2`, high-passed (Scrapes) |
| `toggle` | Sound, light/dark or Animated/Simplified is toggled | `latch.mp3` | `metalLatch` (RPG Audio) |
| `wipe` | Navigating to another page | `rope-rock.mp3` | `cloth3` (RPG Audio) over `move_boulder` (Moving Boulder) |
| `splash` | The splash opens (only without `victory`) | `boom.mp3` | `impactSoft_heavy_002` (Impact Sounds) |
| `hit` | The chest lands (only without `victory`) | `chest-coins.mp3` | `impactPlank_medium_002` + `impactWood_heavy_000` (Impact Sounds), `handleCoins` (RPG Audio) |
| `victory` | Soundtrack when a flag is correct (random pick) | `treasure-1.mp3`, `treasure-2.mp3` | `cloth1` fall + chest thump + `handleCoins` (RPG Audio, Impact Sounds), then `jingles_STEEL10` / `jingles_STEEL02` (Music Jingles) |
| `stinger` | The splash settles (only without `victory`) | `coins.mp3` | `handleCoins2` (RPG Audio) |
| `dismiss` | The splash is dismissed | `whoosh.mp3` | `cloth2` (RPG Audio) |
| `miss` | A wrong flag is submitted | `thud-nope.mp3` | `impactWood_heavy_003` (Impact Sounds) + `jingles_PIZZI04` falling minor third (Music Jingles) |
| `spin_start` | A speedrun category draw starts (any picker) | `whoosh.mp3` | reused, see `dismiss` |
| `spin_tick` | Each item/peg passing the pointer during the draw (throttled) | `knock-light.mp3` | reused, see `tab` |
| `spin_land` | The draw stops on a category | `latch.mp3` | reused, see `toggle` |
| `spin_reveal` | Chime right after it stops | `coins.mp3` | reused, see `stinger` |
| `hint` | A speedrun hint mark released new hints (with the gold "Hint unlocked" strip) | `hint.mp3` | Supplied by the event organisers: leading silence trimmed, made mono, brought down to -14.4 LUFS (peak -1.5 dBFS; the original was 10 dB hotter and clipping) with a 150 ms fade-out. **Not CC0**: source and licence not recorded, see `CREDITS.txt`. Not built by `build_sfx.py` |
| `spin_music` | The speedrun wheel's music: a pool of six 60 s tracks, one picked per spin and started part-way in so its drop lands with the wheel (drops, tempos and gains in `TRACKS`, `js/speedrun-wheel.js`). Only fetched once a speedrun event is running | `spin-music.mp3`, `spin-music-2.mp3` … `spin-music-6.mp3` | Supplied by the event organisers, unchanged. **Not CC0**: source and licence not recorded, see `CREDITS.txt`. Not built by `build_sfx.py` |
| `dig` | Each pickaxe hit on the scoreboard mine when a solve comes in (random pick, pitched up as the swings speed up) | `dig-1..5.mp3` | `impactMining_000..004` (Impact Sounds) |
| `win_riser` | Tension rising under the last swings | none: synthesized, so it can be any length | |
| `win_crack` | The rock splits open on the last hit | `win-crack.mp3` | `impactMining_003` and `impactMining_001` pitched down, `impactGlass_heavy_001`, `impactGlass_medium_002`, `impactSoft_heavy_002` (Impact Sounds) |
| `win_slam` | The scoreboard win screen lands, and again when the points land and with each bounce after | `win-slam.mp3` | `impactSoft_heavy_002` pitched down + `impactPunch_heavy_000` (Impact Sounds) + `boulder_drop` (Moving Boulder): a deep thump with no pitch |
| `win_nice`, `win_bonus`, `win_big`, `win_mega` | The win screen's jingle, by tier. Only when no solve music is uploaded (the music replaces them) | `win-nice.mp3`, `win-bonus.mp3`, `win-big.mp3`, `win-mega.mp3` | `Rise01`, `Coin01`, `Rise03`, `Rise07` + `Rise05` (Level up, power up, Coin get) |
| `win_blood` | The first-blood jackpot fanfare. Only when no solve music is uploaded | `win-blood.mp3` | `sboe` (Hyper-Ultra-Fanfare) |
| `win_coins` | The coin shower: about six a second for the whole win screen, at random pitches | `win-coins-1..3.mp3` | `handleCoins` (RPG Audio), `chips-handle-5`, `chips-handle-1` (Casino Audio) |
| `win_tick` | The points rolling up; played at a rising pitch (throttled) | `win-tick.mp3` | `chip-lay-1`, high-passed (Casino Audio) |
| `win_letter` | Each letter of the tier slamming down, rising in pitch | `win-letter.mp3` | `impactPunch_medium_000`, first 120 ms (Impact Sounds) |
| `win_bell` | The alarm bell, rung about nine times a second for mega finds and first bloods | `win-bell-1..2.mp3` | `impactBell_heavy_004`, `impactBell_heavy_002` (Impact Sounds) |
| `win_pop` | Each firework | `win-fw-1..4.mp3` | `fw_01`, `fw_03`, `fw_06`, `fw_04` (25 CC0 bang / firework SFX) |
| `win_sparkle` | Sparkles through the whole win screen | `win-pop-1..3.mp3` | `impactGlass_medium_000..002` over `impactPunch_medium_001..003` (Impact Sounds), played an octave up and quiet |
| `win_boom` | Each explosion on the win screen | `win-boom-1..3.mp3` | `synthetic_explosion_1` (Synthesized explosion); `cannon_02` + `bang_03`; `bang_01` + `cannon_01` pitched down (25 CC0 bang / firework SFX); each over `Muffled Distant Explosion` |
| `win_thunder` | Each lightning strike | `win-thunder-1..2.mp3` | `sfx100v2_thunder_01` (100 CC0 SFX #2); the second pitched down behind `bang_06` |
| `win_fire` | The wall of flames, layered end to end while it burns | `win-fire.mp3` | `fire-1` (Fire Crackling) over two slices of `fire` (Fireplace Sound loop), one pitched down as the roar |
| `win_cash` | Banknotes fluttering down in the first-blood money rain | `win-cash-1..2.mp3` | `card-fan-2`, `card-shuffle` (Casino Audio) |
| `win_voice` | The announcer calling "first blood" | `first-blood.mp3` | Supplied by the event organisers, trimmed and limited with ffmpeg. **Not CC0**: source and licence not recorded, see `CREDITS.txt`. Not built by `build_sfx.py` |
| `win_total` | The roll lands on the points | `win-total.mp3` | `impactBell_heavy_003` + `handleCoins2` (Impact Sounds, RPG Audio) |
| `win_out` | The win screen is swept away | `win-out.mp3` | `card-fan-1` + `chips-stack-3` (Casino Audio) + `handleCoins` (RPG Audio) |
| `win_bank` | The gem reaches the team's score | `win-bank.mp3` | `Coin01` (Level up, power up, Coin get) + `chips-stack-1` (Casino Audio) |

## Sources and licences

All source material is public domain under
[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). The files here
are edited (trimmed, filtered, layered, level-matched and re-encoded), which
CC0 allows. See `CREDITS.txt` for the credit line.

| Source | Author | URL | Licence |
| --- | --- | --- | --- |
| Impact Sounds (1.0) | Kenney | https://kenney.nl/assets/impact-sounds | CC0 |
| RPG Audio | Kenney | https://kenney.nl/assets/rpg-audio | CC0 |
| Casino Audio | Kenney | https://kenney.nl/assets/casino-audio | CC0 |
| Music Jingles | Kenney | https://kenney.nl/assets/music-jingles | CC0 |
| Scrapes (cinder block drags) | AntumDeluge | https://opengameart.org/content/scrapes | CC0 |
| Moving Boulder (`move_boulder`) | themightyglider | https://opengameart.org/node/115137 | CC0; derived from Freesound [513236](https://freesound.org/people/IDLauncher/sounds/513236/) and [522099](https://freesound.org/people/magnuswaker/sounds/522099/), both CC0 |
| Level up, power up, Coin get (13 Sounds) | WobbleBoxx Workshop | https://opengameart.org/content/level-up-power-up-coin-get-13-sounds | CC0 |
| Hyper-Ultra-Fanfare | Zane Little Music | https://opengameart.org/content/hyper-ultra-fanfare | CC0 |
| 25 CC0 bang / firework SFX | rubberduck | https://opengameart.org/content/25-cc0-bang-firework-sfx | CC0 |
| 100 CC0 SFX #2 | rubberduck | https://opengameart.org/content/100-cc0-sfx-2 | CC0 |
| Synthesized explosion | qubodup | https://opengameart.org/content/synthesized-explosion | CC0 |
| Muffled Distant Explosion | NenadSimic | https://opengameart.org/content/muffled-distant-explosion | CC0 |
| Fire Crackling | AntumDeluge | https://opengameart.org/content/fire-crackling | CC0 |
| Fireplace Sound loop | PagDev | https://opengameart.org/content/fireplace-sound-loop | CC0 |

## Replacing a sound

1. Put the new file in this folder. Use MP3 so Safari plays it, keep it short
   and mono, trim leading silence and keep UI ticks quiet.
2. Map the effect name to it in `manifest.json` (a string, or a list for
   random variants).
3. To go back to the synth voice for an effect, remove its entry from
   `manifest.json`. An empty `{}` makes everything synthesized.

Only add recordings you have the right to redistribute in a public
repository (CC0 or public domain is safest) and update the tables above and
`CREDITS.txt` when you do.
