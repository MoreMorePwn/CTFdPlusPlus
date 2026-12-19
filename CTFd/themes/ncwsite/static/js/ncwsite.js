/*
 * NCW site theme motion: the cave descent of ncw.cscbinus.org brought to CTFd.
 * Carved letters that drop into place, a torch-lit selector, the rope-and-rock
 * page transition, the "treasure found" splash on a correct flag and
 * synthesized cave sound effects (muted until the player opts in).
 *
 * Every effect is optional: without GSAP, with prefers-reduced-motion or in
 * "Simplified" mode the page stays fully usable and only decoration is skipped.
 */
(function () {
  "use strict";

  const doc = document;
  const root = doc.documentElement;
  const reduceQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  const liteQuery = window.matchMedia("(max-width: 767.98px), (pointer: coarse)");
  const assets = window.CAVE_ASSETS || "/themes/ncwsite/static/";
  const SPIN_LEVEL = 0.3; // the speedrun wheel's music, under its sounds
  const gsap = () => window.gsap;
  const lite = () => liteQuery.matches;

  const store = {
    get(key) {
      try { return window.localStorage.getItem(key); } catch (e) { return null; }
    },
    set(key, value) {
      try { window.localStorage.setItem(key, value); } catch (e) { /* private mode */ }
    },
    session(key, value) {
      try {
        if (value === undefined) return window.sessionStorage.getItem(key);
        if (value === null) window.sessionStorage.removeItem(key);
        else window.sessionStorage.setItem(key, value);
      } catch (e) { return null; }
      return null;
    },
  };

  // "Simplified" (the site's display-mode switch) behaves like prefers-reduced-motion.
  let simple = store.get("cv-motion") === "simple";
  const still = () => reduceQuery.matches || simple;
  const moving = () => !!gsap() && !still();

  // Who pops out of the treasure splash.
  const POSES = [
    "img/scenes/entrance-mascot.webp",
    "img/scenes/about-mascot.webp",
    "img/stickers/crown.webp",
    "img/stickers/trophy.webp",
    "img/stickers/money.webp",
    "img/stickers/gamer.webp",
    "img/stickers/laptop.webp",
  ];

  /* ------------------------------------------------------------ sound --- */
  // WebAudio synth voiced for a cave: pebble ticks, wooden knocks, stone slabs
  // grinding, a rope whoosh, a chest thump with coins and a kalimba sting.
  // Off by default. Any name listed in static/sfx/manifest.json is played from
  // that file instead, so recordings can be dropped in without code changes.
  const Sound = {
    on: store.get("cv-sound") === "on",
    volume: (() => {
      const v = parseInt(store.get("cv-volume"), 10);
      return Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : 80;
    })(),
    ctx: null,
    master: null,
    files: null,
    buffers: {},
    last: {},

    ensure() {
      if (!this.ctx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return null;
        this.ctx = new Ctx();
        // Every voice runs through one gain node so the volume slider scales them all.
        this.master = this.ctx.createGain();
        this.master.gain.value = this.level();
        // The scoreboard's win screen layers a dozen sounds at once; a compressor keeps
        // the sum from clipping. Single UI ticks sit far below its threshold.
        const squash = this.ctx.createDynamicsCompressor();
        squash.threshold.value = -14;
        squash.knee.value = 12;
        squash.ratio.value = 8;
        squash.attack.value = 0.003;
        squash.release.value = 0.18;
        this.master.connect(squash);
        squash.connect(this.ctx.destination);
        this.loadFiles();
      }
      // Browsers refuse to start audio before the first gesture; unlock() resumes it then.
      const ua = navigator.userActivation;
      if (this.ctx.state === "suspended" && (!ua || ua.hasBeenActive)) this.ctx.resume();
      return this.ctx;
    },

    unlock() {
      const wake = () => {
        if (this.audible()) this.ensure();
        if (this.ctx && this.ctx.state === "running") {
          ["pointerdown", "keydown", "touchend"].forEach(t => doc.removeEventListener(t, wake, true));
        }
      };
      ["pointerdown", "keydown", "touchend"].forEach(t => doc.addEventListener(t, wake, true));
    },

    // Offline contexts decode without a user gesture, so files are ready before the first click.
    decoder() {
      if (this.ctx) return this.ctx;
      const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      if (!this._offline && Offline) this._offline = new Offline(2, 1, 44100);
      return this._offline;
    },

    // Solve music uploaded by the admins (Admin > Config > Theme), exposed by base.html
    // as window.ctfdSolveMusic = {tracks: [urls], volume: 0-1}. When there are tracks
    // they replace the manifest's "victory" entries, and the volume scales only them.
    custom() {
      const m = window.ctfdSolveMusic || {};
      const tracks = Array.isArray(m.tracks) ? m.tracks.filter(u => typeof u === "string" && u) : [];
      const v = Number(m.volume);
      return { tracks, volume: Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1 };
    },

    decode(url) {
      return fetch(url, { credentials: "same-origin" })
        .then(r => (r.ok ? r.arrayBuffer() : Promise.reject(r.status)))
        .then(data => this.decoder().decodeAudioData(data));
    },

    fetchBuffer(name, url) {
      this.decode(url)
        .then(buffer => { (this.buffers[name] = this.buffers[name] || []).push(buffer); })
        .catch(() => {});
    },

    // Admin tracks can be up to 15 MB each, so only ONE is downloaded and decoded
    // at a time: a random one at load, and after it plays another random one for
    // the next solve. A track that fails is skipped; when every track failed, the
    // manifest's own "victory" entries are used instead.
    loadCustomVictory(avoid) {
      const failed = this.customFailed || (this.customFailed = new Set());
      const ok = this.custom().tracks.filter(u => !failed.has(u));
      if (!ok.length) return this.victoryFallback();
      // A shuffled bag: every track plays once before any of them repeats.
      let bag = (this.customBag || []).filter(u => ok.includes(u) && u !== avoid);
      if (!bag.length) bag = ok.length > 1 ? ok.filter(u => u !== avoid) : ok.slice();
      const url = bag[Math.floor(Math.random() * bag.length)];
      this.customBag = bag.filter(u => u !== url);
      this.decode(url)
        .then(buffer => { this.measure(buffer); this.buffers.victory = [buffer]; this.customUrl = url; })
        .catch(() => {
          failed.add(url);
          const have = this.buffers.victory && this.buffers.victory.length;
          if (!have) this.loadCustomVictory(avoid);
        });
    },

    // Admin tracks come at any loudness (one upload was 15 dB hotter than another), so
    // each is measured once after decoding and all play at the same level: cvTrim is the
    // gain that brings the track's RMS to -8 dBFS (the master compressor catches the
    // peaks of a quiet track that had to be raised), and cvLead skips silence at its start.
    measure(buffer) {
      try {
        const x = buffer.getChannelData(0);
        const y = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : x;
        const step = 4;
        const floor = 0.02;
        let first = -1;
        let last = 0;
        for (let i = 0; i < x.length; i += step) {
          if (x[i] > floor || x[i] < -floor) { if (first < 0) first = i; last = i; }
        }
        if (first < 0) return;
        let sum = 0;
        let n = 0;
        for (let i = first; i <= last; i += step) { sum += (x[i] * x[i] + y[i] * y[i]) / 2; n++; }
        const rms = Math.sqrt(sum / Math.max(1, n));
        buffer.cvTrim = Math.min(3, Math.max(0.2, 0.4 / Math.max(rms, 0.001)));
        buffer.cvLead = Math.max(0, first / buffer.sampleRate - 0.01);
      } catch (e) { /* played as it is */ }
    },

    victoryFallback() {
      if (this.useManifestVictory) return;
      this.useManifestVictory = true;
      if (this.trackGain) delete this.trackGain.victory;
      const map = this.manifest;
      if (map && map.victory) {
        [].concat(map.victory).forEach(file => this.fetchBuffer("victory", assets + "sfx/" + file));
      }
    },

    loadFiles() {
      if (this.files || !this.decoder()) return;
      this.files = {};
      const custom = this.custom();
      this.trackGain = {};
      if (custom.tracks.length) {
        this.files.victory = true;
        this.trackGain.victory = custom.volume;
        this.loadCustomVictory();
      }
      fetch(assets + "sfx/manifest.json", { credentials: "same-origin", cache: "no-cache" })
        .then(r => (r.ok ? r.json() : {}))
        .then(map => {
          this.manifest = map || {};
          Object.keys(map || {}).forEach(name => {
            if (name === "victory" && custom.tracks.length && !this.useManifestVictory) return;
            // A pool of 60 s tracks: only fetched once a speedrun event is running (see
            // bindSpeedrun), and decoded one at a time (loadSpinMusic, spinBuffer).
            if (name === "spin_music") {
              this.loadSpinMusic();
              return;
            }
            this.files[name] = true;
            [].concat(map[name]).forEach(file => this.fetchBuffer(name, assets + "sfx/" + file));
          });
        })
        .catch(() => {});
    },

    sample(name, vol, rate) {
      const list = this.buffers[name];
      if (!list || !list.length) return null;
      const src = this.ctx.createBufferSource();
      const gain = this.ctx.createGain();
      src.buffer = list[Math.floor(Math.random() * list.length)];
      gain.gain.value = vol * (src.buffer.cvTrim || 1); // see measure()
      if (rate) src.playbackRate.value = rate;
      src.connect(gain).connect(this.master);
      src.start(0, src.buffer.cvLead || 0);
      return { src, gain };
    },

    // level (optional, default 1) scales this one play, for music that sits under other sounds.
    playTrack(name, level) {
      if (!this.audible() || !this.ensure()) return false;
      const ua = navigator.userActivation;
      if (this.ctx.state !== "running" && ua && !ua.hasBeenActive) return false;
      this.stopTrack(0.05);
      const scale = this.trackGain && name in this.trackGain ? this.trackGain[name] : 1;
      const base = 0.75 * scale;
      this.track = this.sample(name, base * (level === undefined ? 1 : level));
      if (this.track) {
        const mine = this.track;
        mine.base = base * (mine.src.buffer.cvTrim || 1);
        mine.src.onended = () => { if (this.track === mine) this.track = null; };
      }
      // Swap in another random admin track for the next solve (one download).
      if (this.track && name === "victory" && this.customUrl && !this.useManifestVictory
          && this.custom().tracks.length > 1) {
        this.loadCustomVictory(this.customUrl);
      }
      return !!this.track;
    },

    // The admins' solve music as backing for something longer than one sound (the
    // scoreboard's win screens): a random track of the pool, and another one next time.
    // False when no admin track is loaded, so the caller can fall back to its own
    // jingles. onEnd runs when the track plays to its end (not when it is stopped).
    playBacking(level, onEnd) {
      if (!this.custom().tracks.length || this.useManifestVictory) return false;
      if (!this.playTrack("victory", level)) return false;
      const t = this.track;
      const ended = t.src.onended;
      t.src.onended = () => {
        const natural = this.track === t;
        ended();
        if (natural && onEnd) onEnd();
      };
      return true;
    },

    // Fade the playing track to level (1 = its normal volume) over secs.
    trackLevel(level, secs) {
      const t = this.track;
      if (!t) return;
      t.gain.gain.setTargetAtTime(t.base * level, this.ctx.currentTime, Math.max(0.01, (secs || 0.3) / 3));
    },

    stopTrack(fade) {
      const t = this.track;
      if (!t) return;
      this.track = null;
      const now = this.ctx.currentTime;
      const f = fade === undefined ? 0.4 : fade;
      t.gain.gain.setTargetAtTime(0, now, f / 4);
      t.src.stop(now + f);
    },

    tone(freq, dur, opts) {
      const o = Object.assign({ type: "sine", vol: 0.05, to: null, at: 0, attack: 0.003 }, opts);
      const ctx = this.ctx;
      const t = ctx.currentTime + o.at;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = o.type;
      osc.frequency.setValueAtTime(freq, t);
      if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t + dur);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(o.vol, t + o.attack);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(gain).connect(this.master);
      osc.start(t);
      osc.stop(t + dur + 0.02);
    },

    noise(dur, opts) {
      const o = Object.assign({ vol: 0.1, from: 800, to: 3000, q: 0.8, at: 0, type: "bandpass" }, opts);
      const ctx = this.ctx;
      const t = ctx.currentTime + o.at;
      const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
      const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      const src = ctx.createBufferSource();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      src.buffer = buffer;
      filter.type = o.type;
      filter.Q.value = o.q;
      filter.frequency.setValueAtTime(o.from, t);
      filter.frequency.exponentialRampToValueAtTime(o.to, t + dur);
      gain.gain.setValueAtTime(o.vol, t);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(filter).connect(gain).connect(this.master);
      src.start(t);
    },

    // Rapid-fire sounds (cursor, typing) are throttled so they never smear.
    gap: { move: 0.04, hover: 0.05, type: 0.035, tab: 0.05, spin_tick: 0.035, dig: 0.06, win_tick: 0.035, win_coins: 0.09, win_letter: 0.02, win_bell: 0.07, win_pop: 0.05, win_sparkle: 0.07, win_boom: 0.04, win_thunder: 0.1, win_fire: 0.8, win_cash: 0.2 },

    // Perceptual curve: 50% on the slider sounds like half as loud.
    level() {
      return this.on ? Math.pow(this.volume / 100, 1.7) : 0;
    },

    audible() {
      return this.on && this.volume > 0;
    },

    // opts (all optional): vol scales this one play (1 = normal); rate is the playback
    // speed of a recording, so 2 is an octave up (the synth voices use it as a pitch
    // factor); dur is the length in seconds of the voices that stretch (win_riser).
    play(name, opts) {
      if (!this.audible() || !this.ensure()) return;
      // Until the visitor has clicked or pressed a key the browser keeps audio suspended.
      // Sounds started now would all go off together at that first click, so drop them.
      const ua = navigator.userActivation;
      if (this.ctx.state !== "running" && ua && !ua.hasBeenActive) return;
      const now = this.ctx.currentTime;
      if (this.gap[name] && now - (this.last[name] || 0) < this.gap[name]) return;
      this.last[name] = now;
      const vol = opts && opts.vol != null ? opts.vol : 1;
      const rate = (opts && opts.rate) || 1;
      const dur = (opts && opts.dur) || 1.2;
      if (this.sample(name, 0.8 * vol, rate)) return;
      const n = (d, o) => this.noise(d, o);
      const t = (f, d, o) => this.tone(f, d, o);
      switch (name) {
        case "move": // a pebble skips across stone
          n(0.022, { vol: 0.08, from: 2600, to: 1900, q: 3 });
          t(1250, 0.05, { vol: 0.03, to: 820 });
          break;
        case "hover": // lighter pebble for tablets
          n(0.016, { vol: 0.045, from: 3200, to: 2600, q: 4 });
          t(900, 0.035, { type: "triangle", vol: 0.02 });
          break;
        case "select": // wooden marimba knock
          t(660, 0.16, { vol: 0.07 });
          t(1320, 0.07, { vol: 0.02 });
          t(990, 0.14, { type: "triangle", vol: 0.04, at: 0.06 });
          break;
        case "back":
          t(520, 0.14, { vol: 0.05, to: 300 });
          break;
        case "open": // a stone slab grinds aside, then settles
          n(0.3, { vol: 0.13, from: 180, to: 900, q: 0.6 });
          t(92, 0.28, { vol: 0.09, to: 64 });
          t(560, 0.1, { type: "triangle", vol: 0.035, at: 0.26 });
          break;
        case "close":
          n(0.2, { vol: 0.1, from: 900, to: 180, q: 0.6 });
          t(120, 0.2, { vol: 0.09, to: 60 });
          break;
        case "tab":
          t(1180, 0.035, { type: "triangle", vol: 0.04 });
          n(0.015, { vol: 0.04, from: 3600, to: 3000, q: 3 });
          break;
        case "type": // chalk on a cave wall
          n(0.022, { vol: 0.03, from: 5200, to: 4200, q: 1.2, type: "highpass" });
          t(1700 + Math.random() * 400, 0.015, { vol: 0.008 });
          break;
        case "toggle":
          t(523.25, 0.09, { vol: 0.05 });
          t(783.99, 0.12, { vol: 0.05, at: 0.07 });
          break;
        case "wipe": // the rope runs and the rock slides past
          n(0.45, { vol: 0.12, from: 2600, to: 280, q: 0.7 });
          t(190, 0.22, { type: "triangle", vol: 0.03, to: 140, at: 0.05 });
          break;
        case "splash": // deep drum boom, light swelling up
          t(70, 0.65, { vol: 0.35, to: 38 });
          n(0.6, { vol: 0.07, from: 300, to: 3200, q: 0.6 });
          break;
        case "hit": { // the chest lands, coins spill
          t(120, 0.32, { vol: 0.3, to: 50 });
          n(0.14, { vol: 0.14, from: 900, to: 200, q: 0.5 });
          for (let i = 0; i < 6; i++) t(2000 + Math.random() * 1400, 0.12, { type: "triangle", vol: 0.02, at: 0.08 + i * 0.05 + Math.random() * 0.03 });
          break;
        }
        case "stinger": { // kalimba arpeggio on a pentatonic scale, then a held chord
          [523.25, 587.33, 659.25, 783.99, 880, 1046.5].forEach((f, i) => t(f, 0.3, { vol: 0.045, at: i * 0.065 }));
          [261.63, 392, 523.25, 659.25].forEach(f => t(f, 1.1, { type: "triangle", vol: 0.03, at: 0.42, attack: 0.03 }));
          break;
        }
        case "dismiss":
          n(0.26, { vol: 0.12, from: 4000, to: 600, q: 0.6 });
          t(783.99, 0.22, { vol: 0.04 });
          break;
        case "spin_start": // the draw is pushed off: a short swoosh
          n(0.32, { vol: 0.09, from: 500, to: 2400, q: 0.7 });
          t(180, 0.25, { vol: 0.05, to: 320 });
          break;
        case "spin_tick": // a wooden peg flicks past the pointer
          n(0.014, { vol: 0.07, from: 3800, to: 3000, q: 5 });
          t(1500, 0.03, { type: "triangle", vol: 0.035, to: 1100 });
          break;
        case "spin_land": // the pointer clacks into its slot
          t(420, 0.12, { vol: 0.1, to: 260 });
          n(0.05, { vol: 0.08, from: 2200, to: 900, q: 1.5 });
          break;
        case "hint": // a lamp flickers on: two bright glints over a soft shimmer
          t(1046.5, 0.25, { type: "triangle", vol: 0.06 });
          t(1568, 0.35, { type: "triangle", vol: 0.05, at: 0.1 });
          t(2093, 0.6, { type: "sine", vol: 0.03, at: 0.2 });
          break;
        case "spin_reveal": // a bright chime for the drawn category
          t(988, 0.35, { type: "triangle", vol: 0.06 });
          t(1319, 0.4, { type: "triangle", vol: 0.05, at: 0.08 });
          t(1976, 0.5, { type: "sine", vol: 0.03, at: 0.16 });
          break;
        case "dig": // a pickaxe bites into rock
          n(0.05, { vol: 0.12, from: 2400, to: 700, q: 1.2 });
          t(1900 + Math.random() * 500, 0.06, { type: "triangle", vol: 0.04, to: 900 });
          t(140, 0.09, { vol: 0.08, to: 80 });
          break;
        // Scoreboard win screen (js/mine.js).
        case "win_slam": // the screen lands
          t(80, 0.5, { vol: 0.3 * vol, to: 40 });
          n(0.25, { vol: 0.12 * vol, from: 2400, to: 300, q: 0.6 });
          break;
        case "win_nice":
        case "win_bonus": // three rising steel-drum notes
          [659.25, 783.99, 1046.5].forEach((f, i) => t(f, 0.3, { type: "triangle", vol: 0.05, at: i * 0.09 }));
          break;
        case "win_big":
          [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => t(f, 0.35, { type: "triangle", vol: 0.055, at: i * 0.09 }));
          break;
        case "win_mega":
          [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, i) => t(f, 0.4, { type: "triangle", vol: 0.06, at: i * 0.1 }));
          [523.25, 783.99, 1046.5].forEach(f => t(f, 0.9, { vol: 0.035, at: 0.55, attack: 0.02 }));
          break;
        case "win_blood": { // jackpot: a ringing bell under a fanfare
          for (let i = 0; i < 9; i++) t(i % 2 ? 1760 : 2093, 0.12, { type: "triangle", vol: 0.05, at: 0.1 + i * 0.125 });
          [392, 523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, i) => t(f, 0.45, { type: "triangle", vol: 0.06, at: 0.2 + i * 0.12 }));
          [523.25, 659.25, 783.99, 1046.5].forEach(f => t(f, 1.4, { vol: 0.04, at: 1.0, attack: 0.03 }));
          t(70, 0.6, { vol: 0.3, to: 38 });
          break;
        }
        case "win_riser": // tension rising under the last pickaxe swings (synth only, any length)
          n(dur, { vol: 0.09 * vol, from: 250, to: 7000, q: 1.4 });
          t(160, dur, { type: "sawtooth", vol: 0.03 * vol, to: 1100, attack: dur * 0.5 });
          t(320, dur, { type: "triangle", vol: 0.03 * vol, to: 2200, attack: dur * 0.5 });
          break;
        case "win_crack": // the rock splits open
          t(60, 0.6, { vol: 0.35 * vol, to: 30 });
          n(0.35, { vol: 0.2 * vol, from: 5000, to: 400, q: 0.5 });
          n(0.12, { vol: 0.12 * vol, from: 7000, to: 3000, type: "highpass" });
          break;
        case "win_bell": // one strike of the alarm bell
          t(1975 * rate, 0.14, { type: "triangle", vol: 0.04 * vol });
          t(2960 * rate, 0.1, { vol: 0.015 * vol });
          break;
        case "win_letter": // a letter slams down
          t(200 * rate, 0.06, { vol: 0.12 * vol, to: 90 });
          n(0.03, { vol: 0.05 * vol, from: 1500, to: 500 });
          break;
        case "win_pop": // a firework pop
          n(0.12, { vol: 0.1 * vol, from: 6000 * rate, to: 1500, q: 0.7 });
          t(180, 0.1, { vol: 0.08 * vol, to: 70 });
          break;
        case "win_sparkle":
          t(2600 + Math.random() * 1800, 0.12, { type: "triangle", vol: 0.02 * vol });
          break;
        case "win_coins": // a handful of coins
          for (let i = 0; i < 5; i++) t(2200 + Math.random() * 1600, 0.09, { type: "triangle", vol: 0.018, at: i * 0.05 + Math.random() * 0.03 });
          break;
        case "win_tick": // the points rolling up
          t(1100 * rate, 0.035, { type: "square", vol: 0.018 * vol });
          break;
        case "win_boom": // an explosion
          t(70 * rate, 0.7, { vol: 0.4 * vol, to: 28 });
          n(0.5, { vol: 0.25 * vol, from: 4000, to: 200, q: 0.4 });
          break;
        case "win_thunder": // a crack, then the rumble rolling away
          n(0.08, { vol: 0.25 * vol, from: 8000, to: 2000, type: "highpass" });
          n(1.8, { vol: 0.22 * vol, from: 900 * rate, to: 80, q: 0.5, at: 0.04 });
          t(55, 1.6, { vol: 0.18 * vol, to: 35, at: 0.04 });
          break;
        case "win_cash": // banknotes fluttering
          n(0.25, { vol: 0.05 * vol, from: 2500 * rate, to: 5000, q: 0.6 });
          break;
        case "win_fire": // flames
          n(3, { vol: 0.07 * vol, from: 700, to: 500, q: 0.4 });
          break;
        case "win_out": // the win screen is swept away
          n(0.3, { vol: 0.08 * vol, from: 3200, to: 500, q: 0.8 });
          n(0.2, { vol: 0.04 * vol, from: 6000, to: 3000, type: "highpass", at: 0.08 });
          break;
        case "win_bank": // the gem is banked: an arcade coin
          t(1318, 0.08, { type: "square", vol: 0.03 * vol });
          t(1760, 0.32, { type: "square", vol: 0.03 * vol, at: 0.08 });
          break;
        case "win_total": // the roll lands: a ding
          t(1568, 0.5, { type: "triangle", vol: 0.07 });
          t(2349, 0.4, { type: "triangle", vol: 0.035, at: 0.02 });
          break;
        case "miss": // a dull thud and a low "nope"
          t(150, 0.18, { vol: 0.2, to: 70 });
          n(0.12, { vol: 0.08, from: 600, to: 150, q: 0.5 });
          t(220, 0.12, { type: "triangle", vol: 0.06, to: 180, at: 0.12 });
          t(165, 0.2, { type: "triangle", vol: 0.06, to: 120, at: 0.26 });
          break;
      }
    },

    setVolume(v) {
      this.volume = Math.min(100, Math.max(0, Math.round(v)));
      store.set("cv-volume", String(this.volume));
      if (this.master) this.master.gain.setTargetAtTime(this.level(), this.ctx.currentTime, 0.015);
      this.paint();
    },

    setOn(on) {
      this.on = on;
      store.set("cv-sound", on ? "on" : "off");
      if (on) this.ensure();
      if (this.master) this.master.gain.setTargetAtTime(this.level(), this.ctx.currentTime, 0.015);
      this.paint();
    },

    // Other controls (the scoreboard's own sound switch) follow the navbar's through this.
    announce() {
      window.dispatchEvent(new CustomEvent("cave:sound", { detail: { on: this.on, volume: this.volume } }));
    },

    paint() {
      this.announce();
      const box = doc.querySelector(".cv-volume");
      if (!box) return;
      const v = this.volume;
      const icon = !this.audible() ? "fa-volume-xmark" : v < 45 ? "fa-volume-low" : "fa-volume-high";
      box.querySelectorAll(".cv-sound .fas, .cv-volume__mute .fas").forEach(i => {
        i.classList.remove("fa-volume-xmark", "fa-volume-low", "fa-volume-high");
        i.classList.add(icon);
      });
      box.classList.toggle("is-muted", !this.on);
      box.querySelector(".cv-sound").classList.toggle("is-live", this.audible());
      box.querySelector(".cv-volume__mute").setAttribute("aria-pressed", String(!this.on));
      box.querySelector(".cv-volume__value").textContent = v + "%";
      const range = box.querySelector(".cv-volume__range");
      range.value = v;
      range.setAttribute("aria-valuetext", this.on ? v + "%" : v + "% (muted)");
      const lit = Math.round(v / 10);
      box.querySelectorAll(".cv-volume__bars i").forEach((bar, i) => {
        bar.classList.toggle("is-on", i < lit);
        bar.classList.toggle("is-peak", i === lit - 1);
      });
    },

    bindVolume() {
      const box = doc.querySelector(".cv-volume");
      if (!box) return;
      const range = box.querySelector(".cv-volume__range");
      const mute = box.querySelector(".cv-volume__mute");
      this.paint();
      range.addEventListener("input", () => {
        // Touching the slider is a clear "I want sound": unmute on the way.
        if (!this.on && Number(range.value) > 0) this.setOn(true);
        this.setVolume(Number(range.value));
        this.play("move");
        const peak = box.querySelector(".cv-volume__bars .is-peak");
        if (moving() && peak) gsap().fromTo(peak, { scaleY: 1.45 }, { scaleY: 1, duration: 0.3, ease: "back.out(3)", transformOrigin: "50% 100%", clearProps: "transform" });
      });
      range.addEventListener("change", () => this.play("select"));
      mute.addEventListener("click", () => {
        this.setOn(!this.on);
        if (this.on && this.volume === 0) this.setVolume(50);
        this.play("toggle");
      });
      box.addEventListener("shown.bs.dropdown", () => {
        if (!moving()) return;
        const g = gsap();
        g.timeline()
          .fromTo(box.querySelector(".cv-volume__menu"), { y: -10, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.22, ease: "power3.out", clearProps: "transform,opacity,visibility" })
          // The flames light one after another.
          .fromTo(box.querySelectorAll(".cv-volume__bars i"), { scaleY: 0 }, { scaleY: 1, transformOrigin: "50% 100%", duration: 0.3, stagger: 0.03, ease: "back.out(2.2)", clearProps: "transform" }, 0.05);
      });
    },

    // Speedrun category draw (any picker: wheel, slot, shuffle, custom). speedrun.js emits
    // speedrun:spin when a draw starts on screen, speedrun:tick each time an item passes the
    // pointer, and speedrun:landed when it stops. Late joiners only get landed with late=true,
    // so they hear nothing for a draw that already happened.
    // The wheel (speedrun-wheel.js) also gets its music, spin_music, timed so the drop
    // lands with the wheel; the ticks drop back under it and its own drop replaces the
    // reveal chime.
    bindSpeedrun() {
      window.addEventListener("speedrun:state", e => {
        if (!e.detail || !e.detail.enabled || this.wantSpinMusic) return;
        this.wantSpinMusic = true;
        this.loadSpinMusic();
      });
      window.addEventListener("speedrun:spin", e => {
        if (e.detail && e.detail.picker === "wheel") this.spinMusic(e.detail);
        this.spinStartSfx();
      });
      window.addEventListener("speedrun:tick", () => this.spinTickSfx());
      window.addEventListener("speedrun:landed", e => {
        if (e.detail && e.detail.late) return;
        this.spinLandSfx();
      });
      // The music fades out when the overlay closes (Close, Esc, or its own timer).
      new MutationObserver(() => {
        if (!doc.documentElement.classList.contains("sr-pick-open")) this.stopSpinMusic(1.2);
      }).observe(doc.documentElement, { attributes: true, attributeFilter: ["class"] });
    },

    // The spin's sounds sit on top of a loud, bass-heavy track, so they are bright and
    // layered, and the music ducks under the big ones.
    spinStartSfx() {
      if (!this.audible() || !this.ensure()) return;
      this.duckSpin(0.45, 0.45);
      this.play("spin_start", { vol: 1.8 });
      if (this.ctx.state !== "running") return;
      this.noise(0.55, { type: "bandpass", from: 400, to: 5200, q: 1.2, vol: 0.32 }); // a rising rush
      this.tone(210, 0.12, { type: "square", vol: 0.05, to: 90 }); // the lever's clack
      this.noise(0.03, { type: "highpass", from: 3000, to: 3000, q: 0.7, vol: 0.4 });
    },

    spinTickSfx() {
      if (!this.audible() || !this.ensure()) return;
      const now = this.ctx.currentTime;
      if (now - (this.lastClick || 0) < 0.035) return;
      this.lastClick = now;
      this.play("spin_tick", { vol: 1.1 });
      if (this.ctx.state !== "running") return;
      // the flapper's click: a short bright snap well above the music's bass
      this.noise(0.016, { type: "highpass", from: 4200, to: 4200, q: 0.7, vol: 0.42 });
      this.tone(2300, 0.022, { type: "triangle", vol: 0.07, to: 1700 });
    },

    spinLandSfx() {
      if (!this.audible() || !this.ensure()) return;
      this.duckSpin(0.35, 0.5);
      this.play("spin_land", { vol: 1.8 });
      this.play("win_boom", { vol: 1.3 });
      this.play("win_fire", { vol: 1.2 });
      setTimeout(() => this.play("spin_reveal", { vol: 1.5 }), 120);
      if (this.ctx.state !== "running") return;
      this.tone(58, 0.8, { vol: 0.4, to: 30 }); // sub thump under the drop
      this.noise(1.6, { type: "highpass", from: 6000, to: 2500, q: 0.5, vol: 0.16 }); // crash
    },

    // Dips the spin music to depth (0..1) for hold seconds, then lets it back up.
    duckSpin(depth, hold) {
      const s = this.spin;
      if (!s || !this.ctx) return;
      const g = s.gain.gain;
      const t = this.ctx.currentTime;
      g.cancelScheduledValues(t);
      g.setValueAtTime(g.value, t);
      g.linearRampToValueAtTime(s.level * depth, t + 0.02);
      g.setTargetAtTime(s.level, t + hold, 0.15);
    },

    // The spin music pool: every track's file is fetched (about 1 MB each, cached by the
    // browser) but kept compressed; only the one a spin plays is decoded (spinBuffer), since
    // 60 s decoded is about 20 MB each.
    loadSpinMusic() {
      const map = this.manifest;
      // No manifest yet: loadFiles() picks it up once it has one (wantSpinMusic is set).
      if (!this.wantSpinMusic || !this.files || !map || !map.spin_music || this.files.spin_music) return;
      this.files.spin_music = true;
      this.spinBytes = this.spinBytes || {};
      [].concat(map.spin_music).forEach(file => {
        fetch(assets + "sfx/" + file, { credentials: "same-origin" })
          .then(r => (r.ok ? r.arrayBuffer() : Promise.reject(r.status)))
          .then(bytes => { this.spinBytes[file] = bytes; })
          .catch(() => {});
      });
    },

    // The decoded track for file, or null while it is still loading or decoding (it
    // starts decoding it, dropping the previous one).
    spinBuffer(file) {
      const have = this.spinDecoded;
      if (have && have.file === file) return have.buffer;
      const bytes = this.spinBytes && this.spinBytes[file];
      if (!bytes) {
        this.loadSpinMusic();
        return null;
      }
      if (this.spinDecoding === file) return null;
      this.spinDecoding = file;
      // decodeAudioData takes the buffer over, so it gets a copy
      this.decoder().decodeAudioData(bytes.slice(0))
        .then(buffer => { this.spinDecoded = { file, buffer }; })
        .catch(() => {})
        .then(() => {
          if (this.spinDecoding === file) this.spinDecoding = null;
          if (this.spinWaiting) this.spinWaiting(); // a spin waiting for it starts now
        });
      return null;
    },

    // detail: the speedrun:spin event's. Plays this spin's track (CAVE_SPIN_MUSIC.pick in
    // speedrun-wheel.js, the same on every client) so that its drop falls exactly on the landing, on the server clock. A spin shorter
    // than the build-up starts the track part-way in; a longer one repeats the last bars of
    // the build-up (loopBars) as often as it takes. When it cannot start yet (track still
    // loading, no click on the page yet, sound off) it keeps trying until the landing, so a
    // page opened mid-spin, or sound turned on mid-spin, joins in time.
    spinMusic(detail) {
      this.stopSpinMusic(0.05);
      clearTimeout(this.spinRetry);
      const pool = window.CAVE_SPIN_MUSIC;
      const spin = detail.spin || {};
      const startedAt = Number(detail.startedAt !== undefined ? detail.startedAt : spin.started_at);
      const length = Number(detail.durationMs !== undefined ? detail.durationMs : spin.duration_ms);
      if (!pool || !pool.pick || !Number.isFinite(startedAt) || !Number.isFinite(length)) return;
      const m = pool.pick(startedAt); // the same track the wheel keeps the beat of
      const toLand = () => (startedAt + length - (window.Speedrun && window.Speedrun.now ? window.Speedrun.now() : Date.now())) / 1000;
      const attempt = () => {
        if (!doc.documentElement.classList.contains("sr-pick-open") || !(toLand() > 0.15)) return;
        clearTimeout(this.spinRetry);
        this.spinWaiting = null;
        if (this.startSpinMusic(m, toLand())) return;
        this.spinWaiting = attempt;
        this.spinRetry = setTimeout(attempt, 250);
      };
      attempt();
    },

    // One try; false when it cannot play yet.
    startSpinMusic(m, toLand) {
      if (!this.audible() || !this.ensure()) return false;
      const ua = navigator.userActivation;
      if (this.ctx.state !== "running" && ua && !ua.hasBeenActive) return false;
      const buffer = this.spinBuffer(m.file);
      if (!buffer) return false;
      const ctx = this.ctx;
      // Audio is heard its output latency after it is scheduled: aim the drop that much
      // earlier so it is heard as the wheel lands.
      const latency = Math.min(0.3, (ctx.outputLatency || 0) + (ctx.baseLatency || 0));
      const now = ctx.currentTime;
      const dt = Math.max(0.02, toLand - latency);
      const landAt = now + dt;
      const loop = (240 / m.bpm) * (m.loopBars || 2);
      let offset = m.drop - dt;
      if (offset < 0) offset += Math.ceil(-offset / loop) * loop; // lands on a loop boundary
      const level = SPIN_LEVEL * (m.gain || 1); // the tracks' loudness evened out
      const gain = ctx.createGain();
      // a short fade-in: the track usually starts mid-bar
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(level, now + 0.04);
      gain.connect(this.master);
      // for the wheel's spectrum ring (speedrun-wheel.js); not connected onwards
      const an = ctx.createAnalyser();
      an.fftSize = 512;
      an.smoothingTimeConstant = 0.7;
      an.minDecibels = -85;
      an.maxDecibels = -22;
      gain.connect(an);
      // a: the build-up, its last bars looping, cut at the landing; b: from the drop on.
      const a = ctx.createBufferSource();
      a.buffer = buffer;
      a.loop = true;
      a.loopStart = Math.max(0, m.drop - loop);
      a.loopEnd = m.drop;
      a.connect(gain);
      a.start(now, offset);
      a.stop(landAt);
      const b = ctx.createBufferSource();
      b.buffer = buffer;
      b.connect(gain);
      b.start(landAt, m.drop);
      const mine = { a, b, gain, an, level };
      b.onended = () => { if (this.spin === mine) this.spin = null; };
      this.spin = mine;
      return true;
    },

    // The playing spin music's AnalyserNode, or null.
    spinAnalyser() {
      return this.spin ? this.spin.an : null;
    },

    stopSpinMusic(fade) {
      clearTimeout(this.spinRetry);
      this.spinWaiting = null;
      const s = this.spin;
      if (!s) return;
      this.spin = null;
      const t = this.ctx.currentTime;
      s.gain.gain.setTargetAtTime(0, t, Math.max(0.01, fade / 3));
      [s.a, s.b].forEach(src => { try { src.stop(t + fade); } catch (e) { /* already stopped */ } });
    },

    // UI events that don't belong to a specific effect.
    bindUi() {
      doc.addEventListener("pointerover", e => {
        const card = e.target.closest(".cv-tablet, .cv-roster__row");
        if (card && !card.contains(e.relatedTarget) && e.pointerType !== "touch") this.play("hover");
      });
      doc.addEventListener("click", e => {
        if (e.target.closest(".cv-tabs .nav-link, .cv-camp__tabs .nav-link")) this.play("tab");
        else if (e.target.closest(".theme-switch, .cv-mode__opt")) this.play("toggle");
        else if (e.target.closest("details > summary")) this.play("select");
      });
      doc.addEventListener("input", e => {
        if (e.target.matches(".challenge-input, .cv-pass__card .form-control, .cv-search .form-control")) this.play("type");
      });
      doc.addEventListener("submit", () => this.play("select"));
      doc.addEventListener("hide.bs.modal", () => this.play("close"));
    },
  };

  /* --------------------------------------------------- carved letters --- */
  // Split a title into words and letters so they can drop into place one by one,
  // like the "National Cyber Week" heading on the site. Screen readers get the label.
  function carve(el) {
    if (el.dataset.cvDone) return;
    const text = (el.textContent || "").replace(/\s+/g, " ").trim();
    if (!text) return;
    el.dataset.cvDone = "1";
    el.dataset.cvText = text;
    el.setAttribute("aria-label", text);
    const frag = doc.createDocumentFragment();
    text.split(" ").forEach((word, wi, words) => {
      const w = doc.createElement("span");
      w.className = "cv-cw";
      w.setAttribute("aria-hidden", "true");
      Array.from(word).forEach(ch => {
        const s = doc.createElement("span");
        s.className = "cv-cl";
        s.textContent = ch;
        w.appendChild(s);
      });
      frag.appendChild(w);
      if (wi < words.length - 1) frag.appendChild(doc.createTextNode(" "));
    });
    el.textContent = "";
    el.appendChild(frag);
  }

  function carveAll(scope) {
    (scope || doc).querySelectorAll("[data-cv-carve]").forEach(carve);
  }

  // "fall": letters tumble in from above (carved titles). "rise": they surface inside a plaque.
  function lettersIn(el, opts) {
    if (!el || !moving()) return null;
    const g = gsap();
    const letters = el.querySelectorAll(".cv-cl");
    if (!letters.length) return null;
    const o = Object.assign({ mode: "fall", each: 0.035, delay: 0 }, opts);
    const each = lite() ? o.each * 0.6 : o.each;
    if (o.mode === "rise") {
      return g.fromTo(letters, { yPercent: 90, autoAlpha: 0 }, {
        yPercent: 0, autoAlpha: 1, duration: 0.4, ease: "power3.out", stagger: each, delay: o.delay,
        clearProps: "transform,opacity,visibility",
      });
    }
    return g.fromTo(letters, { yPercent: -130, rotation: () => g.utils.random(-18, 18), autoAlpha: 0 }, {
      yPercent: 0, rotation: 0, autoAlpha: 1, duration: lite() ? 0.4 : 0.6, ease: "back.out(1.7)",
      stagger: each, delay: o.delay, clearProps: "transform,opacity,visibility",
    });
  }

  /* --------------------------------------------------- torch selector --- */
  // A torch-lit pill slides to whatever is hovered or focused in a menu.
  function menu(list) {
    if (list.dataset.cvMenuReady) return;
    list.dataset.cvMenuReady = "1";
    const tag = /^(UL|OL)$/.test(list.tagName) ? "li" : "span";
    const glow = doc.createElement(tag);
    glow.className = "cv-glow";
    glow.setAttribute("aria-hidden", "true");
    list.insertBefore(glow, list.firstChild);
    let current = null;
    let shown = false;

    function select(item) {
      if (item === current) return;
      current = item;
      const lr = list.getBoundingClientRect();
      const ir = item.getBoundingClientRect();
      const box = {
        x: ir.left - lr.left + list.scrollLeft,
        y: ir.top - lr.top + list.scrollTop,
        width: ir.width,
        height: ir.height,
      };
      Sound.play("move");
      if (!moving()) {
        Object.assign(glow.style, {
          visibility: "visible",
          opacity: "1",
          transform: `translate(${box.x}px, ${box.y}px)`,
          width: box.width + "px",
          height: box.height + "px",
        });
        return;
      }
      const g = gsap();
      if (!shown) {
        shown = true;
        g.set(glow, Object.assign({ autoAlpha: 0, scale: 0.6 }, box));
        g.to(glow, { autoAlpha: 1, scale: 1, duration: 0.25, ease: "back.out(2.4)" });
      } else {
        g.to(glow, Object.assign({ autoAlpha: 1, scale: 1, duration: 0.28, ease: "power3.out", overwrite: "auto" }, box));
      }
      // The depth nodes keep their own CSS scale, so only pop ordinary items.
      if (!item.closest(".cv-depth")) {
        g.fromTo(item, { y: -2 }, { y: 0, duration: 0.3, ease: "back.out(3)", clearProps: "transform" });
      }
    }

    function clear() {
      current = null;
      shown = false;
      if (moving()) gsap().to(glow, { autoAlpha: 0, scale: 0.7, duration: 0.18, ease: "power2.in", overwrite: "auto" });
      else glow.style.visibility = "hidden";
    }

    const pick = e => {
      const item = e.target.closest("[data-cv-item]");
      if (item && list.contains(item) && item.offsetParent !== null) select(item);
    };
    list.addEventListener("pointerover", e => { if (e.pointerType !== "touch") pick(e); });
    list.addEventListener("focusin", pick);
    list.addEventListener("pointerleave", () => { if (!list.contains(doc.activeElement)) clear(); });
    list.addEventListener("focusout", e => { if (!list.contains(e.relatedTarget)) clear(); });
    list.addEventListener("click", e => { if (e.target.closest("[data-cv-item]")) Sound.play("select"); });
    list.addEventListener("scroll", clear, { passive: true });
  }

  function menus(scope) {
    (scope || doc).querySelectorAll("[data-cv-menu]").forEach(menu);
  }

  /* ------------------------------------------------- page transition --- */
  // Rock rises over the page along a rope; the next page lifts it away upward.
  // Navigation starts on click, so the request is in flight while the rock
  // rises. A slow response shows the site's "lighting the torches" loader.
  // The rope carries a lantern (and its glow) below its end, so hiding it by its own
  // height is not enough: lift it this much further.
  const ROPE_HIDE_PX = 210;
  const shaft = {
    el: null,
    rock: null,
    rope: null,

    init() {
      this.el = doc.querySelector(".cv-shaft");
      if (!this.el) return;
      this.rock = this.el.querySelector(".cv-shaft__rock");
      this.rope = this.el.querySelector(".cv-shaft__rope");
      const arriving = root.classList.contains("cv-arriving");
      store.session("cv-shaft", null);
      doc.addEventListener("click", e => this.onClick(e));
      window.addEventListener("pageshow", e => {
        // Back/forward cache: never come back to a lowered curtain.
        root.classList.remove("cv-is-leaving");
        if (e.persisted && gsap()) gsap().set(this.el, { autoAlpha: 0 });
      });
      if (!moving()) {
        root.classList.remove("cv-arriving");
        return;
      }
      const g = gsap();
      g.set(this.rock, { y: 0, yPercent: arriving ? 0 : 110 });
      g.set(this.rope, { y: arriving ? 0 : -ROPE_HIDE_PX, yPercent: arriving ? 0 : -100 });
      if (!arriving) return;
      g.set(this.el, { autoAlpha: 1 });
      root.classList.remove("cv-arriving");
      g.timeline({ defaults: { ease: "power3.inOut" } })
        .to(this.rock, { yPercent: -118, duration: lite() ? 0.36 : 0.52 })
        .to(this.rope, { yPercent: -100, y: -ROPE_HIDE_PX, duration: lite() ? 0.3 : 0.45, ease: "power2.in" }, 0.08)
        .set(this.el, { autoAlpha: 0 });
    },

    eligible(a, e) {
      if (!a || e.defaultPrevented || e.button !== 0) return false;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false;
      if (a.target && a.target !== "_self") return false;
      if (a.hasAttribute("download") || a.hasAttribute("data-bs-toggle") || a.getAttribute("role") === "button") return false;
      if (a.closest(".modal, .dropdown-menu, [x-data] [x-html], .cv-dialog")) return false;
      const href = a.getAttribute("href");
      if (!href || href.startsWith("#") || href.startsWith("javascript:")) return false;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin) return false;
      if (url.pathname === window.location.pathname && url.search === window.location.search && url.hash) return false;
      if (/\/(files|themes|api)\//.test(url.pathname)) return false;
      return true;
    },

    onClick(e) {
      const a = e.target.closest("a[href]");
      if (!this.eligible(a, e)) return;
      Sound.play("wipe");
      root.classList.add("cv-is-leaving");
      store.session("cv-depth-last", String(window.CAVE_DEPTH || 0));
      if (!moving()) return;
      const g = gsap();
      store.session("cv-shaft", "1");
      g.set(this.el, { autoAlpha: 1 });
      g.timeline()
        .fromTo(this.rope, { yPercent: -100, y: -ROPE_HIDE_PX }, { yPercent: 0, y: 0, duration: lite() ? 0.2 : 0.28, ease: "power2.out" })
        .fromTo(this.rock, { yPercent: 110 }, { yPercent: 0, duration: lite() ? 0.26 : 0.36, ease: "power3.in" }, 0.04);
      // Still here after a while (e.g. the link turned out to be a download): lift it.
      window.setTimeout(() => {
        root.classList.remove("cv-is-leaving");
        store.session("cv-shaft", null);
        g.timeline()
          .to(this.rock, { yPercent: -118, duration: 0.45, ease: "power3.inOut" })
          .to(this.rope, { yPercent: -100, y: -ROPE_HIDE_PX, duration: 0.35, ease: "power2.in" }, 0.05)
          .set(this.el, { autoAlpha: 0 });
      }, 8000);
    },
  };

  /* ---------------------------------------------------- flag splash --- */
  // The chest drops, light pours out, embers fly and "Treasure found!" carves
  // itself in. It holds until the player clicks anywhere (or Enter/Space/Esc).
  const splash = {
    el: null,
    tl: null,
    idle: null,

    init() {
      this.el = doc.querySelector(".cv-splash");
      if (!this.el) return;
      this.el.addEventListener("click", () => this.finish());
      // Capture phase, so Esc dismisses the splash without also closing the challenge modal.
      doc.addEventListener("keydown", e => {
        if (this.el.hidden || !["Escape", "Enter", " "].includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        this.finish();
      }, true);
    },

    hold() {
      this.el.classList.add("is-holding");
      if (!this.music) Sound.play("stinger");
      if (moving() && !lite()) {
        const g = gsap();
        this.idle = g.timeline({ repeat: -1, yoyo: true })
          .to(this.el.querySelector(".cv-splash__rays"), { scale: 1.06, autoAlpha: 0.6, duration: 1.6, ease: "sine.inOut" }, 0)
          .to(this.el.querySelector(".cv-splash__chest"), { y: -6, duration: 1.6, ease: "sine.inOut" }, 0);
      }
    },

    finish() {
      if (this.el.hidden) return;
      this.el.classList.remove("is-holding");
      if (this.idle) { this.idle.kill(); this.idle = null; }
      Sound.stopTrack();
      Sound.play("dismiss");
      if (this.tl) this.tl.play("outro");
      else this.hide();
    },

    hide() {
      Sound.stopTrack();
      this.music = false;
      this.el.hidden = true;
      this.el.classList.remove("is-holding");
      this.tl = null;
      this.el.querySelector(".cv-splash__embers").textContent = "";
      const g = gsap();
      if (g) g.set(this.el.querySelectorAll(".cv-splash > *, .cv-splash__copy > *"), { clearProps: "all" });
      // Hand focus back (e.g. to the submit button) so the challenge window keeps working with the keyboard.
      const back = this.returnFocus;
      this.returnFocus = null;
      if (back && doc.contains(back)) back.focus({ preventScroll: true });
    },

    burst(count) {
      const g = gsap();
      const box = this.el.querySelector(".cv-splash__embers");
      const w = window.innerWidth;
      const h = window.innerHeight;
      const sparks = [];
      for (let i = 0; i < count; i++) {
        const s = doc.createElement("i");
        box.appendChild(s);
        sparks.push(s);
      }
      return g.fromTo(sparks, { x: 0, y: 0, scale: () => g.utils.random(0.5, 1.5), autoAlpha: 1 }, {
        x: () => g.utils.random(-w * 0.45, w * 0.45),
        y: () => g.utils.random(-h * 0.5, h * 0.15),
        autoAlpha: 0,
        duration: () => g.utils.random(0.9, 1.8),
        ease: "power3.out",
        onComplete: () => sparks.forEach(s => s.remove()),
      });
    },

    show(name, value) {
      if (!this.el) return;
      const g = gsap();
      const el = this.el;
      const title = el.querySelector(".cv-splash__title");
      el.querySelector(".cv-splash__mascot").src = assets + POSES[Math.floor(Math.random() * POSES.length)];
      el.querySelector(".cv-splash__name").textContent = name || "";
      el.querySelector(".cv-splash__value").textContent = value ? "+" + value : "";
      carve(title);
      if (el.hidden) this.returnFocus = doc.activeElement;
      el.hidden = false;
      el.classList.remove("is-holding");
      if (this.idle) { this.idle.kill(); this.idle = null; }
      // A "victory" track from sfx/manifest.json if one loaded; synth otherwise.
      this.music = Sound.playTrack("victory");
      if (!this.music) Sound.play("splash");

      if (!g) { this.hold(); return; }
      if (this.tl) this.tl.kill();
      const q = s => el.querySelectorAll(s);

      if (still()) {
        this.tl = g.timeline({ onComplete: () => this.hide() })
          .fromTo(el, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.2 })
          .call(() => this.hold())
          .addPause()
          .addLabel("outro", "+=0.01")
          .to(el, { autoAlpha: 0, duration: 0.25 });
        return;
      }

      const small = lite();
      const tl = g.timeline({ defaults: { ease: "power3.out" }, onComplete: () => this.hide() });
      tl.set(el, { autoAlpha: 1 })
        .set(q(".cv-splash__flash"), { autoAlpha: 0 })
        .fromTo(q(".cv-splash__dark"), { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.25, ease: "none" })
        .fromTo(q(".cv-splash__glow"), { scale: 0.2, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.7 }, 0.05)
        .fromTo(q(".cv-splash__rays"), { scale: 0.4, rotation: -25, autoAlpha: 0 }, { scale: 1, rotation: 0, autoAlpha: 0.8, duration: 1 }, 0.1)
        .fromTo(q(".cv-splash__kicker"), { y: 20, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.35 }, 0.15)
        .addLabel("land", 0.2)
        .fromTo(q(".cv-splash__chest"), { y: () => -window.innerHeight * 0.55, rotation: -14, autoAlpha: 0 },
          { y: 0, rotation: 0, autoAlpha: 1, duration: small ? 0.5 : 0.7, ease: "bounce.out" }, "land")
        .add(() => { if (!this.music) Sound.play("hit"); }, small ? "land+=0.28" : "land+=0.36")
        .add(() => this.burst(small ? 14 : 30), small ? "land+=0.28" : "land+=0.36")
        .add(lettersIn(title, { each: 0.04 }) || g.timeline(), "land+=0.45")
        .fromTo(q(".cv-splash__plaque"), { y: 30, rotation: -12, autoAlpha: 0 },
          { y: 0, rotation: -2, autoAlpha: 1, duration: 0.45, ease: "back.out(2)", clearProps: "transform" }, ">-0.2");
      if (!small) {
        tl.fromTo(q(".cv-splash__mascot"), { xPercent: -70, autoAlpha: 0 }, { xPercent: 0, autoAlpha: 1, duration: 0.6, ease: "back.out(1.4)" }, "land+=0.5");
      } else {
        tl.set(q(".cv-splash__mascot"), { autoAlpha: 0 }, 0);
      }
      // Freeze on the finished frame until the player dismisses it.
      tl.call(() => this.hold())
        .addPause()
        .addLabel("outro", "+=0.01")
        .to(q(".cv-splash__copy"), { y: -50, autoAlpha: 0, duration: 0.25, ease: "power2.in" })
        .to(q(".cv-splash__mascot"), { xPercent: -60, autoAlpha: 0, duration: 0.25, ease: "power2.in" }, "<")
        .to(q(".cv-splash__flash"), { autoAlpha: 0.9, duration: 0.08, ease: "none" }, "<0.1")
        .set(q(".cv-splash__dark, .cv-splash__glow, .cv-splash__rays"), { autoAlpha: 0 })
        .to(q(".cv-splash__flash"), { autoAlpha: 0, duration: 0.35, ease: "power2.out" });
      this.tl = tl;
    },
  };

  function miss() {
    Sound.play("miss");
    const input = doc.querySelector("#challenge-window .challenge-input");
    const dialog = doc.querySelector("#challenge-window .cv-dialog");
    if (input) {
      input.classList.remove("cv-miss");
      void input.offsetWidth;
      input.classList.add("cv-miss");
    }
    if (dialog && moving()) {
      const g = gsap();
      // The hazard stripes march as the plaque shakes.
      g.fromTo(dialog, { backgroundPosition: "0px 0px" }, { backgroundPosition: "72px 0px", duration: 0.5, ease: "power2.out", clearProps: "backgroundPosition" });
      if (window.CustomWiggle) g.fromTo(dialog, { x: 0 }, { x: 10, duration: 0.45, ease: "cvshake", clearProps: "transform" });
    }
  }

  // Watch flag attempts without touching core's challenge code.
  function hookAttempts() {
    const original = window.fetch;
    if (!original || original.cvHooked) return;
    const hooked = function (input, init) {
      const result = original.apply(this, arguments);
      try {
        const url = typeof input === "string" ? input : (input && input.url) || "";
        const method = ((init && init.method) || (input && input.method) || "GET").toUpperCase();
        if (method === "POST" && /\/api\/v1\/challenges\/attempt(\?|$)/.test(url)) {
          result.then(res => res.clone().json()).then(body => {
            const status = body && body.data && body.data.status;
            if (status === "correct") {
              const nameEl = doc.querySelector("#challenge-window .challenge-name");
              const valueEl = doc.querySelector("#challenge-window .challenge-value");
              const name = nameEl ? nameEl.dataset.cvText || nameEl.textContent.trim() : "";
              const value = valueEl ? valueEl.textContent.trim() : "";
              splash.show(name, value);
            } else if (status === "incorrect") {
              miss();
            }
          }).catch(() => {});
        }
      } catch (e) { /* never break submissions */ }
      return result;
    };
    hooked.cvHooked = true;
    window.fetch = hooked;
  }

  /* -------------------------------------------------------- set pieces --- */
  function countUp(scope) {
    if (!moving()) return;
    const g = gsap();
    (scope || doc).querySelectorAll("[data-cv-count]").forEach(el => {
      const m = /^(\d+)(.*)$/.exec(el.textContent.trim());
      if (!m) return;
      const end = parseInt(m[1], 10);
      if (!end) return;
      const box = { v: 0 };
      el.textContent = "0" + m[2];
      g.to(box, { v: end, duration: lite() ? 0.6 : 1.1, delay: 0.35, ease: "power2.out", onUpdate: () => { el.textContent = Math.round(box.v) + m[2]; } });
    });
  }

  // Page headers: kicker slides, plaque swings in, letters surface, mascot climbs up.
  function stageIn() {
    if (!moving()) return;
    const g = gsap();
    const stage = doc.querySelector(".cv-chamber, .cv-pass__head, .cv-lost");
    if (!stage) return;
    const tl = g.timeline({ defaults: { ease: "power3.out" } });
    const kicker = stage.querySelector(".cv-kicker");
    const plaque = stage.querySelector(".cv-plaque-wrap");
    const cast = doc.querySelector(".cv-chamber__cast, .cv-pass__cast, .cv-lost__cast");
    const bubble = cast && cast.querySelector(".cv-bubble");
    if (kicker) tl.fromTo(kicker, { x: -30, autoAlpha: 0 }, { x: 0, autoAlpha: 1, duration: 0.4, clearProps: "transform,opacity,visibility" }, 0);
    const code = stage.querySelector(".cv-lost__code");
    if (code) tl.add(lettersIn(code, { each: 0.08 }) || g.timeline(), 0.05);
    if (plaque) {
      tl.fromTo(plaque, { y: -24, rotation: -11, autoAlpha: 0 }, { y: 0, rotation: -2, autoAlpha: 1, duration: 0.55, ease: "back.out(2)", clearProps: "transform,opacity,visibility" }, 0.08);
      tl.add(lettersIn(plaque.querySelector("[data-cv-carve]"), { mode: "rise", each: 0.025 }) || g.timeline(), 0.2);
    }
    const extra = stage.querySelectorAll(".cv-chamber__extra > *, .cv-lost__detail, .cv-lost .cv-actions");
    if (extra.length) tl.fromTo(extra, { y: 18, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.4, stagger: 0.07, clearProps: "transform,opacity,visibility" }, 0.3);
    if (cast) tl.fromTo(cast, { y: 50, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.6, ease: "back.out(1.4)", clearProps: "transform,opacity,visibility" }, 0.15);
    if (bubble) tl.fromTo(bubble, { scale: 0, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.45, ease: "back.out(2.5)", transformOrigin: "80% 100%", clearProps: "transform,opacity,visibility" }, 0.6);
    const slabs = doc.querySelectorAll(".cv-pass__note, .cv-pass__card, .cv-page__body, .cv-camp__tabs");
    if (slabs.length) tl.fromTo(slabs, { y: 30, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.5, stagger: 0.08, clearProps: "transform,opacity,visibility" }, 0.2);
  }

  // Landing: letters fall, the plaque swings, the explorer pops out of the bush.
  function entrance() {
    const screen = doc.querySelector(".cv-entrance");
    if (!screen || !moving()) return;
    const g = gsap();
    const q = s => screen.querySelectorAll(s);
    const small = lite();
    const tl = g.timeline({ defaults: { ease: "power3.out" } });
    tl.fromTo(q(".cv-entrance__art"), { scale: 1.08, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 1.1, ease: "power2.out", clearProps: "opacity,visibility" })
      .fromTo(q(".cv-entrance__kicker"), { y: 12, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.5, clearProps: "transform,opacity,visibility" }, 0.2)
      .add(lettersIn(screen.querySelector(".cv-entrance__title"), { each: 0.045 }) || g.timeline(), 0.3)
      .fromTo(q(".cv-entrance__tag"), { y: 30, rotation: -12, autoAlpha: 0 }, { y: 0, rotation: -2, autoAlpha: 1, duration: 0.55, ease: "back.out(2)", clearProps: "transform,opacity,visibility" }, ">-0.2")
      .fromTo(q(".cv-entrance__cast"), { y: 80, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.7, ease: "back.out(1.4)", clearProps: "opacity,visibility,transform" }, 0.6)
      .fromTo(q(".cv-entrance__bubble"), { scale: 0, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.45, ease: "back.out(2.5)", transformOrigin: "50% 100%", clearProps: "transform,opacity,visibility" }, 1.2)
      .fromTo(q(".cv-deeper"), { y: 30, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.45, clearProps: "transform,opacity,visibility" }, 1.1);

    if (small) return;
    // "Drag to look around": the painting drifts with the pointer, the explorer the other way.
    const art = q(".cv-entrance__art, .cv-entrance__mouth-wrap");
    const xa = g.quickTo(art, "x", { duration: 0.9, ease: "power3" });
    const ya = g.quickTo(art, "y", { duration: 0.9, ease: "power3" });
    const xc = g.quickTo(q(".cv-entrance__copy"), "x", { duration: 0.7, ease: "power3" });
    screen.addEventListener("pointermove", e => {
      if (e.pointerType !== "mouse" || still()) return;
      const nx = e.clientX / window.innerWidth - 0.5;
      const ny = e.clientY / window.innerHeight - 0.5;
      xa(nx * -24);
      ya(ny * -14);
      xc(nx * 10);
    });
  }

  function countdown() {
    const box = doc.querySelector("[data-cv-countdown]");
    if (!box) return;
    const start = Number(window.init && window.init.start) || 0;
    const end = Number(window.init && window.init.end) || 0;
    const label = box.querySelector(".cv-countdown__label");
    const cells = {};
    box.querySelectorAll("[data-unit]").forEach(b => { (cells[b.dataset.unit] = cells[b.dataset.unit] || []).push(b); });
    const pad = n => String(n).padStart(2, "0");
    let timer = null;

    function tick() {
      const now = Date.now() / 1000;
      let target = null;
      let text = box.dataset.labelOpen;
      if (start && now < start) { target = start; text = box.dataset.labelBefore; }
      else if (end && now < end) { target = end; text = box.dataset.labelDuring; }
      else if (end && now >= end) { text = box.dataset.labelAfter; }
      label.textContent = text;
      box.classList.toggle("is-over", target === null);
      if (target === null) {
        Object.keys(cells).forEach(k => cells[k].forEach(c => { c.textContent = "--"; }));
        if (timer) window.clearInterval(timer);
        return;
      }
      const left = Math.max(0, Math.floor(target - now));
      const parts = { d: Math.floor(left / 86400), h: Math.floor((left % 86400) / 3600), m: Math.floor((left % 3600) / 60), s: left % 60 };
      Object.keys(parts).forEach(k => {
        const v = pad(parts[k]);
        (cells[k] || []).forEach(c => {
          if (c.textContent === v) return;
          c.textContent = v;
          // Painted digits glow in like the site's digit-in; the small clock just updates.
          if (moving() && c.closest(".cv-mural")) gsap().fromTo(c, { yPercent: -35, scale: 0.8, autoAlpha: 0 }, { yPercent: 0, scale: 1, autoAlpha: 1, duration: 0.45, ease: "back.out(2)", clearProps: "transform,opacity,visibility" });
        });
      });
    }
    tick();
    timer = window.setInterval(tick, 1000);
  }

  // Tablets drop in whenever Alpine renders (or re-filters) the board.
  function board() {
    const tablets = doc.querySelector(".cv-board__tablets");
    if (!tablets) return;
    let queued = false;
    const deal = () => {
      queued = false;
      const fresh = Array.from(tablets.querySelectorAll(".cv-tablet:not([data-cv-in])")).filter(c => c.offsetParent !== null);
      fresh.forEach(c => { c.dataset.cvIn = "1"; });
      const heads = Array.from(tablets.querySelectorAll(".cv-vein__head:not([data-cv-in])")).filter(h => h.offsetParent !== null);
      heads.forEach(h => { h.dataset.cvIn = "1"; });
      if (!moving()) return;
      const g = gsap();
      if (heads.length) g.fromTo(heads, { x: -40, autoAlpha: 0 }, { x: 0, autoAlpha: 1, duration: 0.4, stagger: 0.06, ease: "power3.out", clearProps: "transform,opacity,visibility" });
      if (fresh.length) {
        g.fromTo(fresh, { y: lite() ? 18 : 40, rotation: () => g.utils.random(-5, 5), autoAlpha: 0 }, {
          y: 0, rotation: 0, autoAlpha: 1, duration: 0.45, ease: "back.out(1.6)",
          stagger: { each: lite() ? 0.02 : 0.035, grid: "auto" },
          clearProps: "transform,opacity,visibility",
        });
      }
    };
    const queue = () => { if (!queued) { queued = true; window.requestAnimationFrame(deal); } };
    new MutationObserver(queue).observe(tablets, { childList: true, subtree: true });
    doc.addEventListener("click", e => {
      if (!e.target.closest(".cv-catmenu__item")) return;
      tablets.querySelectorAll("[data-cv-in]").forEach(c => { delete c.dataset.cvIn; });
      window.setTimeout(queue, 0);
    });
  }

  // Scoreboard table rows slide in once Alpine fills them (the mine above is js/mine.js).
  function rankings() {
    const body = doc.querySelector(".cv-rank .cv-table tbody");
    if (!body) return;
    let queued = false;
    const run = () => {
      queued = false;
      if (!moving()) return;
      const rows = Array.from(body.querySelectorAll("tr:not([data-cv-in])"));
      rows.forEach(r => { r.dataset.cvIn = "1"; });
      if (rows.length) gsap().fromTo(rows.slice(0, 30), { x: -24, autoAlpha: 0 }, { x: 0, autoAlpha: 1, duration: 0.35, stagger: 0.025, ease: "power3.out", delay: 0.3, clearProps: "transform,opacity,visibility" });
    };
    const queue = () => { if (!queued) { queued = true; window.requestAnimationFrame(run); } };
    new MutationObserver(queue).observe(body, { childList: true, subtree: true });
    queue();
  }

  // Run an entrance once a block scrolls into view.
  function onSight(el, fn) {
    if (!("IntersectionObserver" in window)) { fn(); return; }
    const io = new IntersectionObserver(entries => {
      if (entries.some(en => en.isIntersecting)) { io.disconnect(); fn(); }
    }, { rootMargin: "0px 0px -10% 0px" });
    io.observe(el);
  }

  // Solve timeline: the vein glows down and each ember lights in turn.
  function trails() {
    if (!moving()) return;
    const g = gsap();
    doc.querySelectorAll("[data-cv-trail]").forEach(trail => {
      const vein = trail.querySelector(".cv-trail__vein");
      const stops = trail.querySelectorAll(".cv-trail__stop");
      if (!stops.length) return;
      g.set(vein, { scaleY: 0, transformOrigin: "50% 0" });
      g.set(stops, { autoAlpha: 0 });
      onSight(trail, () => {
        const tl = g.timeline();
        tl.to(vein, { scaleY: 1, duration: Math.min(1.4, 0.3 + stops.length * 0.12), ease: "power2.inOut", clearProps: "transform" });
        stops.forEach((s, i) => {
          const at = Math.min(i * 0.12, 1.2);
          tl.set(s, { autoAlpha: 1 }, at)
            .fromTo(s.querySelector(".cv-ember"), { scale: 0 }, { scale: 1, duration: 0.35, ease: "back.out(3)", clearProps: "transform" }, at)
            .fromTo(s.querySelector(".cv-trail__card"), { x: s.classList.contains("cv-trail__stop--alt") ? 30 : -30, autoAlpha: 0 }, { x: 0, autoAlpha: 1, duration: 0.4, ease: "power3.out", clearProps: "transform,opacity,visibility" }, at + 0.05);
        });
        tl.set(stops, { clearProps: "opacity,visibility" });
      });
    });
  }

  // Lists and bubbles arrive in a short cascade (capped so long pages stay snappy).
  function cascades() {
    if (!moving()) return;
    const g = gsap();
    const rows = Array.from(doc.querySelectorAll(".cv-roster__row")).slice(0, 30);
    if (rows.length) g.fromTo(rows, { y: 18, autoAlpha: 0, transition: "none" }, { y: 0, autoAlpha: 1, duration: 0.4, stagger: 0.035, delay: 0.25, ease: "power3.out", clearProps: "transform,opacity,visibility,transition" });
    const pairs = Array.from(doc.querySelectorAll(".cv-chat__pair")).slice(0, 8);
    pairs.forEach((p, i) => {
      g.timeline({ delay: 0.3 + i * 0.25 })
        .fromTo(p.querySelector(".cv-chat__q"), { x: -30, autoAlpha: 0 }, { x: 0, autoAlpha: 1, duration: 0.35, ease: "back.out(1.8)", clearProps: "transform,opacity,visibility" })
        .fromTo(p.querySelector(".cv-chat__a"), { x: 30, autoAlpha: 0 }, { x: 0, autoAlpha: 1, duration: 0.35, ease: "back.out(1.8)", clearProps: "transform,opacity,visibility" }, 0.18);
    });
    const tiles = doc.querySelectorAll(".cv-award, .cv-stats__bar");
    tiles.forEach(t => onSight(t, () => g.fromTo(t, { y: 24, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.45, ease: "power3.out", clearProps: "transform,opacity,visibility" })));
  }

  // Dialogs: the hazard plaque pops up, the name's letters fall onto the rust band.
  function dialogs() {
    doc.addEventListener("show.bs.modal", e => {
      Sound.play("open");
      const content = e.target.querySelector(".modal-content");
      if (!content) return;
      carveAll(content);
      menus(content);
      if (!moving()) return;
      const g = gsap();
      const dialog = content.classList.contains("cv-dialog") ? content : null;
      const tl = g.timeline({ defaults: { ease: "power3.out" } });
      tl.fromTo(content, { y: 40, scale: 0.94, rotation: dialog ? -1.5 : 0, autoAlpha: 0 }, { y: 0, scale: 1, rotation: 0, autoAlpha: 1, duration: 0.45, ease: "back.out(1.6)", clearProps: "transform,opacity,visibility" });
      if (!dialog) return;
      const name = dialog.querySelector(".cv-dialog__name");
      tl.fromTo(dialog.querySelector(".cv-dialog__category"), { x: -24, autoAlpha: 0 }, { x: 0, autoAlpha: 1, duration: 0.3, clearProps: "transform,opacity,visibility" }, 0.15)
        .add(lettersIn(name, { each: 0.025 }) || g.timeline(), 0.15)
        .fromTo(dialog.querySelector(".cv-dialog__value"), { scale: 0, rotation: -120 }, { scale: 1, rotation: 0, duration: 0.5, ease: "back.out(2.6)", clearProps: "transform" }, 0.3)
        .fromTo(dialog.querySelector(".cv-dialog__desc"), { y: 16, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.35, clearProps: "transform,opacity,visibility" }, 0.3);
    });
  }

  // Ember depth gauge: count from the depth of the previous page to this one.
  function depthMeter() {
    const label = doc.querySelector("[data-cv-depth]");
    if (!label) return;
    const here = Number(window.CAVE_DEPTH) || 0;
    const from = Number(store.session("cv-depth-last"));
    store.session("cv-depth-last", String(here));
    if (!moving() || !Number.isFinite(from) || from === here) return;
    const box = { v: from };
    label.textContent = "-" + from;
    gsap().to(box, { v: here, duration: 0.9, delay: 0.25, ease: "power2.out", onUpdate: () => { label.textContent = "-" + Math.round(box.v); } });
  }

  // The torch: a warm pool of light that follows the mouse on desktop.
  function torch() {
    const light = doc.querySelector(".cv-world__torch");
    if (!light || !moving() || lite()) return;
    const g = gsap();
    g.set(light, { x: window.innerWidth / 2, y: window.innerHeight * 0.4 });
    const xTo = g.quickTo(light, "x", { duration: 0.6, ease: "power3" });
    const yTo = g.quickTo(light, "y", { duration: 0.6, ease: "power3" });
    root.classList.add("cv-torchlit");
    window.addEventListener("pointermove", e => {
      if (e.pointerType !== "mouse" || still()) return;
      xTo(e.clientX);
      yTo(e.clientY);
    }, { passive: true });
  }

  // Animated / Simplified switch, saved per browser.
  function modeSwitch() {
    const opts = doc.querySelectorAll("[data-cv-mode]");
    const paint = () => opts.forEach(b => b.setAttribute("aria-pressed", String((b.dataset.cvMode === "simple") === simple)));
    paint();
    opts.forEach(b => b.addEventListener("click", () => {
      simple = b.dataset.cvMode === "simple";
      store.set("cv-motion", simple ? "simple" : "animated");
      root.classList.toggle("cv-simple", simple);
      if (simple) root.classList.remove("cv-torchlit");
      else torch();
      paint();
    }));
  }

  // Carve and wire up anything Alpine or Bootstrap injects later.
  function watchDom() {
    new MutationObserver(records => {
      for (const r of records) {
        r.addedNodes.forEach(n => {
          if (n.nodeType !== 1) return;
          if (n.matches && n.matches("[data-cv-carve]")) carve(n);
          if (n.querySelectorAll) {
            carveAll(n);
            menus(n);
          }
        });
      }
    }).observe(doc.body, { childList: true, subtree: true });
  }

  function mobileMenu() {
    const collapse = doc.getElementById("base-navbars");
    if (!collapse) return;
    collapse.addEventListener("hide.bs.collapse", () => Sound.play("close"));
    collapse.addEventListener("show.bs.collapse", () => {
      Sound.play("open");
      if (!moving()) return;
      gsap().fromTo(collapse.querySelectorAll(".cv-menu__item, .cv-tools__item, .cv-mode, .cv-nav__auth"), { x: -30, autoAlpha: 0 }, {
        x: 0, autoAlpha: 1, duration: 0.3, stagger: 0.03, ease: "power3.out", delay: 0.05,
        clearProps: "transform,opacity,visibility",
      });
    });
  }

  /* ----------------------------------------------------- speedrun hint --- */
  // A hint mark released something (speedrun.js emits speedrun:hint). Its sound, and the
  // category cut-in's thin cousin: a gold strip snaps open across the screen and
  // "Hint 2 unlocked" (detail.label) whips through it (css/speedrun.css). Clicks go straight through.
  // Hidden tab: the sound only. Simplified or reduced motion: the strip holds still.
  const HINT_MS = 3000; // about the length of sfx/hint.mp3
  const BULB = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M12 2.5a6.2 6.2 0 0 0-3.7 11.2c.8.6 1.2 1.4 1.2 2.3v.5h5v-.5c0-.9.4-1.7 1.2-2.3A6.2 6.2 0 0 0 12 2.5z"/>' +
    '<path d="M9.5 19.5h5"/><path d="M10.5 22h3"/><path d="M12 6.5a2.6 2.6 0 0 0-2.6 2.6"/></svg>';
  let hintShown = null;
  function hintDrops() {
    window.addEventListener("speedrun:hint", e => {
      const d = e.detail || {};
      Sound.play("hint");
      if (doc.hidden) return;
      if (hintShown) hintShown.remove();
      const word = d.label || "Hint unlocked";
      const cat = d.category ? String(d.category) : "";
      const el = doc.createElement("div");
      el.className = "cv-hint" + (still() ? " cv-hint--still" : "");
      el.setAttribute("aria-hidden", "true"); // speedrun.js tells screen readers
      el.style.setProperty("--cv-hint-ms", HINT_MS + "ms");
      // as big as a thin strip allows (7.5% of the height), smaller if the line is long
      const chars = word.length + 0.45 * cat.length + 2;
      const size = Math.max(18, Math.min(window.innerHeight * 0.075, (window.innerWidth * 0.9) / (0.56 * chars + 1.2)));
      el.style.setProperty("--cv-hint-size", Math.round(size) + "px");
      el.innerHTML = '<div class="cv-hint__strip"></div><div class="cv-hint__text"><i class="cv-hint__icon">' + BULB +
        '</i><span class="cv-hint__word"></span><span class="cv-hint__cat"></span></div>';
      el.querySelector(".cv-hint__word").textContent = word; // text, never markup
      el.querySelector(".cv-hint__cat").textContent = cat;
      doc.body.appendChild(el);
      hintShown = el;
      window.setTimeout(() => {
        el.remove();
        if (hintShown === el) hintShown = null;
      }, HINT_MS + 100);
    });
  }

  /* -------------------------------------------------------------- boot --- */
  hookAttempts();

  function boot() {
    const g = gsap();
    if (g && window.CustomEase && window.CustomWiggle) {
      g.registerPlugin(window.CustomEase, window.CustomWiggle);
      window.CustomWiggle.create("cvshake", { wiggles: 7, type: "easeOut" });
    }
    carveAll();
    menus();
    countdown();
    Sound.bindVolume();
    Sound.unlock();
    if (Sound.audible()) Sound.loadFiles();
    Sound.bindUi();
    Sound.bindSpeedrun();
    hintDrops();
    modeSwitch();
    shaft.init();
    splash.init();
    if (doc.querySelector(".cv-entrance")) entrance();
    else stageIn();
    countUp();
    depthMeter();
    torch();
    board();
    rankings();
    trails();
    cascades();
    dialogs();
    mobileMenu();
    watchDom();
    window.CAVE = { splash: (n, v) => splash.show(n, v), sound: Sound, carve, miss };
  }

  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
