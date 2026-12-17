"""Build the ncwsite sfx set from the extracted CC0 sources.

Run: /usr/bin/python3 -I build_sfx.py SRC_DIR OUT_DIR [ONLY]

ONLY is an optional comma-separated list of file-name prefixes (for example
"dig-,win-"): only those files are written, the rest are left as they are.
"""
import json, os, subprocess, sys, tempfile
import numpy as np

SR = 44100
SRC, OUT = sys.argv[1], sys.argv[2]
ONLY = [p for p in sys.argv[3].split(",") if p] if len(sys.argv) > 3 else None
P = {
    "impact": os.path.join(SRC, "impact-sounds/x/Audio"),
    "rpg": os.path.join(SRC, "rpg-audio/x/Audio"),
    "casino": os.path.join(SRC, "casino-audio/x/Audio"),
    "jingles": os.path.join(SRC, "music-jingles/x/Audio"),
    "scrapes": os.path.join(SRC, "oga-scrapes/x"),
    "boulder": os.path.join(SRC, "oga-boulder/dl"),
    "arcade": os.path.join(SRC, "oga-wobble/x"),
    "fanfare": os.path.join(SRC, "oga-fanfare"),
    "bang": os.path.join(SRC, "oga-bang/x"),
    "sfx100": os.path.join(SRC, "oga-sfx100/x"),
    "explosion": os.path.join(SRC, "oga-explosion"),
    "muffled": os.path.join(SRC, "oga-muffled"),
    "fire": os.path.join(SRC, "oga-fire"),
    "fireplace": os.path.join(SRC, "oga-fireplace"),
}


def load(pack, name, start=0.0, dur=None, af=None):
    cmd = ["ffmpeg", "-v", "error", "-ss", f"{start:.4f}"]
    if dur:
        cmd += ["-t", f"{dur:.4f}"]
    cmd += ["-i", os.path.join(P[pack], name), "-ac", "1", "-ar", str(SR)]
    if af:
        cmd += ["-af", af]
    cmd += ["-f", "f32le", "-"]
    raw = subprocess.run(cmd, capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32).astype(np.float64)


def db(x):
    return 10 ** (x / 20)


def trim_lead(x, rel=-45):
    a = np.abs(x)
    idx = np.where(a > a.max() * db(rel))[0]
    s = max(0, idx[0] - int(0.002 * SR))
    return x[s:]


def trim_tail(x, rel=-55):
    a = np.abs(x)
    idx = np.where(a > a.max() * db(rel))[0]
    return x[: idx[-1] + 1]


def fades(x, fin=0.002, fout=0.008):
    x = x.copy()
    n = min(len(x), int(fin * SR))
    if n:
        x[:n] *= np.linspace(0, 1, n)
    n = min(len(x), int(fout * SR))
    if n:
        x[-n:] *= np.linspace(1, 0, n) ** 2
    return x


def cap(x, maxdur):
    n = int(maxdur * SR)
    return x[:n] if len(x) > n else x


def mix(*parts):
    """parts: (signal, offset_seconds, gain_db)"""
    end = max(int(o * SR) + len(s) for s, o, g in parts)
    y = np.zeros(end)
    for s, o, g in parts:
        i = int(o * SR)
        y[i : i + len(s)] += s * db(g)
    return y


def _kweight(x):
    """BS.1770 K-weighting (high shelf + RLB high-pass), coefficients as in pyloudnorm."""
    from scipy.signal import lfilter
    G, Q, fc = 3.99984385397, 0.7071752369554193, 1681.9744509555319
    A = 10 ** (G / 40.0); w0 = 2 * np.pi * fc / SR; al = np.sin(w0) / (2 * Q); c = np.cos(w0)
    b = [A * ((A + 1) + (A - 1) * c + 2 * np.sqrt(A) * al), -2 * A * ((A - 1) + (A + 1) * c),
         A * ((A + 1) + (A - 1) * c - 2 * np.sqrt(A) * al)]
    a = [(A + 1) - (A - 1) * c + 2 * np.sqrt(A) * al, 2 * ((A - 1) - (A + 1) * c),
         (A + 1) - (A - 1) * c - 2 * np.sqrt(A) * al]
    x = lfilter(b, a, x)
    Q, fc = 0.5003270373253953, 38.13547087613982
    w0 = 2 * np.pi * fc / SR; al = np.sin(w0) / (2 * Q); c = np.cos(w0)
    b = [(1 + c) / 2, -(1 + c), (1 + c) / 2]
    a = [1 + al, -2 * c, 1 - al]
    return lfilter(b, a, x)


def loudness(x, win=0.1):
    """Loudest K-weighted window (LUFS-like, -0.691 offset); short clips count as zero-padded."""
    k = _kweight(np.concatenate([x, np.zeros(int(win * SR))]))
    n = int(win * SR)
    c = np.concatenate([[0], np.cumsum(k ** 2)])
    ms = (c[n:] - c[:-n]).max() / n
    return -0.691 + 10 * np.log10(ms + 1e-20)


def loudest_window_rms(x):
    return db(loudness(x) + 0.691)


def level(x, rms_db, peak_ceiling=-1.0):
    g = db(rms_db) / loudest_window_rms(x)
    pk = np.abs(x).max() * g
    if pk > db(peak_ceiling):
        g *= db(peak_ceiling) / pk
    return x * g


results = []


def write(name, x, rms_db, kbps=96, fout=0.008, maxdur=None, keep_lead=False):
    if ONLY and not any(name.startswith(p) for p in ONLY):
        return
    if not keep_lead:
        x = trim_lead(x)
    x = trim_tail(x)
    if maxdur:
        x = cap(x, maxdur)
    x = fades(x, fout=fout)
    x = level(x, rms_db)
    path = os.path.join(OUT, name)
    with tempfile.NamedTemporaryFile(suffix=".f32") as t:
        t.write(x.astype(np.float32).tobytes())
        t.flush()
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", "1", "-i", t.name,
             "-c:a", "libmp3lame", "-b:a", f"{kbps}k", "-ar", str(SR), "-ac", "1",
             "-map_metadata", "-1", "-id3v2_version", "0", "-write_xing", "1", path],
            check=True)
    results.append((name, len(x) / SR, 20 * np.log10(np.abs(x).max()), rms_db, os.path.getsize(path)))


os.makedirs(OUT, exist_ok=True)

# move / hover: single die-on-table hits, high-passed so they read as pebble ticks
HP_PEBBLE = "highpass=f=700,highpass=f=700"
pebbles = [("die-throw-1.ogg", 0.155), ("die-throw-2.ogg", 0.216), ("die-throw-3.ogg", 0.072), ("die-throw-4.ogg", 0.120)]
for i, (f, t) in enumerate(pebbles, 1):
    write(f"pebble-{i}.mp3", load("casino", f, t, 0.12, HP_PEBBLE), -31, maxdur=0.09, fout=0.03)
# hover: lighter, brighter ticks (only the click, less body)
for i, (f, t) in enumerate([("die-throw-1.ogg", 0.155), ("die-throw-4.ogg", 0.120)], 1):
    write(f"pebble-light-{i}.mp3", load("casino", f, t, 0.1, "highpass=f=1600,highpass=f=1600"), -34, maxdur=0.06, fout=0.025)

# type: tiny grains of a block dragged on cinder block, high-passed into chalk grit
for i, t in enumerate([0.30, 0.52, 0.71], 1):
    x = load("scrapes", "scrape-2.ogg", t, 0.07, "highpass=f=1800,highpass=f=1800")
    x = fades(x, fin=0.006, fout=0.03)
    write(f"chalk-{i}.mp3", x, -37, maxdur=0.065, fout=0.02, keep_lead=True)

# select / tab / back: wooden knocks
write("knock.mp3", load("impact", "impactWood_light_002.ogg", af="highpass=f=90"), -25, maxdur=0.14, fout=0.05)
write("knock-light.mp3", load("impact", "impactWood_light_004.ogg", af="highpass=f=250"), -28, maxdur=0.10, fout=0.04)
write("knock-low.mp3", load("impact", "impactWood_medium_002.ogg", af="highpass=f=60"), -25, maxdur=0.20, fout=0.08)

# toggle: metal latch
write("latch.mp3", load("rpg", "metalLatch.ogg", af="highpass=f=150"), -25, maxdur=0.17, fout=0.05)

# open / close: stone block dragged over cinder block (+ settling thud on close)
x = load("scrapes", "scrape-2.ogg", 0.10, 0.50, "highpass=f=60,lowpass=f=7000")
x = fades(x, fin=0.04, fout=0.12)
write("slab-open.mp3", x, -24, maxdur=0.5, fout=0.12, keep_lead=True)
g = fades(load("scrapes", "scrape-1.ogg", 0.20, 0.36, "highpass=f=60,lowpass=f=6000"), fin=0.03, fout=0.10)
thud = load("impact", "footstep_concrete_000.ogg", af="highpass=f=40")
x = mix((g, 0, 0), (thud, 0.33, 2))
write("slab-close.mp3", x, -24, maxdur=0.55, fout=0.04, keep_lead=True)

# wipe: rope/cloth swish over a rolling boulder rumble
sw = load("rpg", "cloth3.ogg", af="highpass=f=100")
rb = fades(load("boulder", "move_boulder_0.ogg", 0, 0.68, "highpass=f=45"), fin=0.08, fout=0.25)
x = mix((sw, 0, 0), (rb, 0.05, -5))
write("rope-rock.mp3", x, -22, maxdur=0.85, fout=0.15)

# dismiss: quick cloth whoosh
write("whoosh.mp3", fades(load("rpg", "cloth2.ogg", 0.08, 0.36, "highpass=f=120"), fin=0.03), -25, maxdur=0.36, fout=0.1, keep_lead=True)

# splash: low boom as the splash opens
write("boom.mp3", load("impact", "impactSoft_heavy_002.ogg", af="highpass=f=35"), -17, maxdur=0.5, fout=0.15)

# hit: chest lands (plank crack + heavy wood) and coins spill
chest = mix((load("impact", "impactPlank_medium_002.ogg"), 0, 0), (load("impact", "impactWood_heavy_000.ogg"), 0, -2))
coins = load("rpg", "handleCoins.ogg", af="highpass=f=500")
coins = trim_lead(coins)
x = mix((chest, 0, 0), (coins, 0.03, -2))
write("chest-coins.mp3", x, -15, maxdur=0.8, fout=0.15)

# stinger: bright coins
write("coins.mp3", load("rpg", "handleCoins2.ogg", af="highpass=f=400"), -21, maxdur=0.35, fout=0.08)

# miss: dull wooden thud then a falling minor third on pizzicato strings
thud = load("impact", "impactWood_heavy_003.ogg", af="highpass=f=40")
nope = load("jingles", "Pizzicato jingles/jingles_PIZZI04.ogg")
x = mix((thud, 0, 0), (trim_lead(nope), 0.09, -7))
write("thud-nope.mp3", x, -20, maxdur=0.7, fout=0.08)

# victory: chest whooshes down, lands with coins, steel-drum jingle (two variants)
for i, j in enumerate(["jingles_STEEL10.ogg", "jingles_STEEL02.ogg"], 1):
    fall = fades(load("rpg", "cloth1.ogg", 0.10, 0.45, "highpass=f=150"), fin=0.05, fout=0.04)
    jing = trim_lead(load("jingles", "Steel jingles/" + j))
    jing = fades(jing, fout=0.12)
    x = mix((fall, 0.0, -6), (chest, 0.5, -1), (coins, 0.53, -4), (jing, 0.56, 0))
    write(f"treasure-{i}.mp3", x, -13, kbps=128, fout=0.12, keep_lead=True)

# ---- scoreboard mine (js/mine.js) ----------------------------------------------------
# dig: the pickaxe bites into rock (the full ring of the hit; mine.js raises the pitch as it speeds up)
for i in range(5):
    write(f"dig-{i + 1}.mp3", load("impact", f"impactMining_00{i}.ogg"), -23, maxdur=0.75, fout=0.25)

# win_crack: the rock splits open on the last hit. Two mining hits, breaking glass and a low boom.
crack = mix(
    (trim_lead(load("impact", "impactMining_003.ogg")), 0, 0),
    (trim_lead(load("impact", "impactMining_001.ogg", af="asetrate=44100*0.7,aresample=44100")), 0.02, -3),
    (trim_lead(load("impact", "impactGlass_heavy_001.ogg", af="highpass=f=600")), 0.03, -6),
    (trim_lead(load("impact", "impactGlass_medium_002.ogg", af="highpass=f=900")), 0.12, -10),
    (trim_lead(load("impact", "impactSoft_heavy_002.ogg", af="lowpass=f=700")), 0, -3),
)
write("win-crack.mp3", crack, -15, maxdur=1.0, fout=0.3)

# win_bell: one strike of the alarm bell; mine.js rings it many times a second
for i, f in enumerate(("impactBell_heavy_004.ogg", "impactBell_heavy_002.ogg"), 1):
    write(f"win-bell-{i}.mp3", load("impact", f, af="highpass=f=500"), -24, maxdur=0.32, fout=0.12)

# win_letter: one letter of the tier slams down
write("win-letter.mp3", load("impact", "impactPunch_medium_000.ogg", af="highpass=f=150"), -24, maxdur=0.12, fout=0.05)

# win_pop / win_sparkle: a firework pop (glass burst over a soft thump); the same files
# played an octave up and quiet are the sparkles
for i in range(3):
    pop = mix(
        (trim_lead(load("impact", f"impactGlass_medium_00{i}.ogg", af="highpass=f=1500")), 0, 0),
        (trim_lead(load("impact", f"impactPunch_medium_00{i + 1}.ogg", af="lowpass=f=500")), 0, -6),
    )
    write(f"win-pop-{i + 1}.mp3", pop, -22, maxdur=0.5, fout=0.2)

# win_slam: the win screen lands. A deep thump: a heavy soft hit pitched down, a punch
# and a boulder dropping. No metal and no pitch, so it sits under any music.
boom = trim_lead(load("impact", "impactSoft_heavy_002.ogg", af="asetrate=44100*0.72,aresample=44100,lowpass=f=700"))
punch = trim_lead(load("impact", "impactPunch_heavy_000.ogg", af="lowpass=f=2500"))
drop = trim_lead(load("boulder", "boulder_drop_0.ogg", af="lowpass=f=1800"))
write("win-slam.mp3", mix((boom, 0, 0), (punch, 0, -4), (drop, 0.01, -5)), -15, maxdur=0.9, fout=0.3)

# win_nice / win_big / win_mega / win_bonus: arcade "level up" arpeggios, bigger as the
# find gets bigger. Played only when there is no backing music (see mine.js).
write("win-nice.mp3", trim_lead(load("arcade", "Rise01.aif")), -21, kbps=128, maxdur=1.3, fout=0.3)
write("win-bonus.mp3", trim_lead(load("arcade", "Coin01.aif")), -22, kbps=128, maxdur=1.1, fout=0.4)
write("win-big.mp3", trim_lead(load("arcade", "Rise03.aif")), -20, kbps=128, maxdur=1.5, fout=0.3)
low = trim_lead(load("arcade", "Rise07.aif"))
high = trim_lead(load("arcade", "Rise05.aif"))
write("win-mega.mp3", mix((low, 0, 0), (high, 0.02, -3)), -19, kbps=128, maxdur=2.6, fout=0.5)

# win_blood: the jackpot fanfare (again only without backing music).
write("win-blood.mp3", trim_lead(load("fanfare", "sboe.wav")), -15, kbps=128, maxdur=5.6, fout=0.3)

# win_out: the win screen is swept away. A fan of cards for the swish, coins raked in.
swish = trim_lead(load("casino", "card-fan-1.ogg", af="highpass=f=300"))
rake = trim_lead(load("rpg", "handleCoins.ogg", af="highpass=f=400"))
stack = trim_lead(load("casino", "chips-stack-3.ogg", af="highpass=f=300"))
write("win-out.mp3", mix((swish, 0, 0), (rake, 0.06, -3), (stack, 0.3, -5)), -20, maxdur=0.95, fout=0.25)

# win_bank: the gem reaches the score. An arcade coin over a stack of chips.
coin = trim_lead(load("arcade", "Coin01.aif"))
write("win-bank.mp3", mix((coin, 0, 0), (trim_lead(load("casino", "chips-stack-1.ogg", af="highpass=f=300")), 0.02, -4)), -21, maxdur=0.8, fout=0.35)

# win_boom: an explosion on the win screen. Each is a bang over a low, muffled blast.
deep = trim_lead(load("muffled", "muffled.wav", dur=1.6))
write("win-boom-1.mp3", mix((trim_lead(load("explosion", "synthetic_explosion_1.flac")), 0, 0), (deep, 0, -4)), -15, maxdur=1.4, fout=0.5)
write("win-boom-2.mp3", mix((trim_lead(load("bang", "cannon_02.ogg")), 0, 0), (trim_lead(load("bang", "bang_03.ogg")), 0, -2), (deep, 0.01, -6)), -15, maxdur=1.5, fout=0.5)
write("win-boom-3.mp3", mix((trim_lead(load("bang", "bang_01.ogg")), 0, 0), (trim_lead(load("bang", "cannon_01.ogg", af="asetrate=44100*0.7,aresample=44100")), 0, -3), (deep, 0, -5)), -15, maxdur=1.4, fout=0.5)

# win_pop: a firework going off
for i, f in enumerate(("fw_01.ogg", "fw_03.ogg", "fw_06.ogg", "fw_04.ogg"), 1):
    write(f"win-fw-{i}.mp3", trim_lead(load("bang", f)), -21, maxdur=1.3, fout=0.4)

# win_thunder: a lightning strike. The second is the same clap pitched down behind a sharp crack.
clap = trim_lead(load("sfx100", "sfx100v2_thunder_01.ogg"), rel=-25)
write("win-thunder-1.mp3", clap, -17, maxdur=3.2, fout=1.2)
low = trim_lead(load("sfx100", "sfx100v2_thunder_01.ogg", af="asetrate=44100*0.78,aresample=44100"), rel=-25)
write("win-thunder-2.mp3", mix((low, 0.03, 0), (trim_lead(load("bang", "bang_06.ogg", af="highpass=f=500")), 0, -7)), -17, maxdur=3.4, fout=1.4)

# win_fire: the wall of flames. Crackling over a hearth, with soft edges so it can be layered end to end.
crackle = load("fire", "fire-1.ogg")
hearth = load("fireplace", "fire.wav", start=4.0, dur=3.5)
roar = load("fireplace", "fire.wav", start=10.0, dur=3.5, af="asetrate=44100*0.5,aresample=44100,lowpass=f=900")
write("win-fire.mp3", fades(mix((crackle, 0, 0), (hearth, 0, 2), (roar, 0, 6)), fin=0.35, fout=0.5), -22, maxdur=3.5, fout=0.5, keep_lead=True)

# win_cash: banknotes fluttering down in the first-blood money rain
write("win-cash-1.mp3", trim_lead(load("casino", "card-fan-2.ogg", af="highpass=f=400")), -24, maxdur=0.7, fout=0.2)
write("win-cash-2.mp3", load("casino", "card-shuffle.ogg", af="highpass=f=400"), -24, maxdur=0.9, fout=0.25)

# win_coins: one burst of the fountain (random pick per wave)
for i, (pack, f) in enumerate((("rpg", "handleCoins.ogg"), ("casino", "chips-handle-5.ogg"), ("casino", "chips-handle-1.ogg")), 1):
    write(f"win-coins-{i}.mp3", load(pack, f, af="highpass=f=500"), -25, maxdur=0.7, fout=0.15)

# win_tick: the points rolling up. One chip tick; mine.js raises its pitch as the roll goes on.
write("win-tick.mp3", load("casino", "chip-lay-1.ogg", af="highpass=f=1200"), -30, maxdur=0.06, fout=0.03)

# win_total: the roll lands. A bell ding with a handful of coins.
ding = trim_lead(load("impact", "impactBell_heavy_003.ogg", af="highpass=f=400"))
write("win-total.mp3", mix((ding, 0, 0), (trim_lead(load("rpg", "handleCoins2.ogg", af="highpass=f=400")), 0.04, -6)), -18, maxdur=0.65, fout=0.2)

for r in results:
    print(f"{r[0]:22s} {r[1]*1000:6.0f}ms peak={r[2]:6.1f}dBFS target={r[3]} size={r[4]}")
print("total", sum(r[4] for r in results))
