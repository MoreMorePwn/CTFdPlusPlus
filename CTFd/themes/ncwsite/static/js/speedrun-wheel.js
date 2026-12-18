/*
 * ncwsite: the speedrun "wheel" picker, a prize wheel with rim bulbs, pegs, a hub and a
 * flapper pointer. Registered with the speedrun plugin's picker API and selected by
 * <meta name="speedrun-picker" content="wheel"> in base.html. Styles live in
 * css/speedrun.css (.sr-wheel__*). See CTFd/plugins/speedrun/README.md, "Theming the picker".
 *
 * frame(p) is a pure function of the spin progress p (0..1), so every client draws the
 * same angle at the same server time; the landing angle comes from ctx.seed.
 *
 * The spin is set to its music (one of the static/sfx/spin-music*.mp3 tracks, picked per
 * spin, played by ncwsite.js): it lasts at least 13.38 s and lands exactly on the track's drop. Around
 * the wheel a music-video style circular wave (a closed glowing curve in three layers,
 * mirrored left and right, shaped by the music's spectrum through an AnalyserNode, or by
 * the beat clock when the sound is off) in gold, then in the colour under the pointer. The wheel and its lights hit on every
 * beat, hardest on the bar lines and through the heavy part of the track, lighter in the
 * build-up while the wheel creeps closer, doubling up in the last bar. On the landing a
 * fire in the winning section's colour (additive soft sprites with some turbulence, the
 * usual canvas fire recipe) erupts from the bottom of the screen behind the wheel, its
 * tallest tongues reaching the top, sparks burst off the rim, and the fire pumps
 * with the music. On the next beat a cut-in: the category name, huge, whips across the
 * screen on a dark strip; two beats later a title slam: a slanted banner in the same
 * colour hits with an impact frame (a white flash, an inverted frame, a shake), the name
 * blown up inside a glowing burst of light. Once all that has played, a click
 * anywhere but the wheel (or Escape) closes the overlay.
 */
(function () {
  "use strict";

  var NS = "http://www.w3.org/2000/svg";
  var SEGMENTS = 8; // --sr-seg-1 .. --sr-seg-8

  // The music: a pool of tracks (static/sfx, listed under spin_music in the manifest),
  // one per spin, picked from the spin's start time so everyone in the room hears the
  // same one. The wheel lands on each track's drop: ncwsite.js starts it (drop - spin
  // length) in, so any spin shorter than the drop plays straight through; longer ones
  // repeat the loopBars before it. bpm and grid (the time of one beat, to phase the
  // pulses) drive the wheel's beat; buildBeats is how long it creeps in before the drop.
  // Measured from the files (onsets, bass envelope, a fitted beat grid); gain evens out
  // their loudness (EBU R128, to the first track's -6.7 LUFS).
  var TRACKS = [
    // drop: the earliest strong drop after 13.4 s (the shortest spin), so the music starts
    // near the beginning (the "starts at" in each note is for the 13.38 s spin).
    { file: "spin-music.mp3", gain: 1.0, drop: 22.355, bpm: 130, grid: 22.355 }, // bass back after a 1 s break; starts 9.0 s in
    { file: "spin-music-2.mp3", gain: 2.72, drop: 15.522, bpm: 155, grid: 15.522 }, // bass back after a 1 s gap; 2.1 s in
    { file: "spin-music-3.mp3", gain: 0.95, drop: 17.174, bpm: 126.01, grid: 17.174 }, // silence, then the full drop; 3.8 s in
    { file: "spin-music-4.mp3", gain: 0.9, drop: 18.36, bpm: 134.657, grid: 18.36 }, // the steady part after a cut; 5.0 s in
    { file: "spin-music-5.mp3", gain: 1.66, drop: 25.535, bpm: 110.67, grid: 25.535 }, // bass back, +26 dB; 12.2 s in
    { file: "spin-music-6.mp3", gain: 1.78, drop: 14.023, bpm: 102.262, grid: 14.023 }, // the big hit after silence; 0.6 s in
  ];
  TRACKS.forEach(function (tr) {
    tr.loopBars = 2;
    tr.buildBeats = 16;
  });
  // A well-mixed integer hash of the start time, so consecutive spins land anywhere.
  function pickTrack(startedAt) {
    var h = Math.floor(Number(startedAt) || 0) >>> 0;
    h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
    h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
    h ^= h >>> 16;
    return TRACKS[(h >>> 0) % TRACKS.length];
  }
  window.CAVE_SPIN_MUSIC = { tracks: TRACKS, pick: pickTrack };
  // Shortest spin, the same for every track: 13.38 s (29 beats at 130 BPM, as before).
  var MIN_MS = 13385;
  // The wheel leaves at about V0 degrees a second and slows down along 1 - (1 - p)^POWER.
  var POWER = 3.2;
  var V0 = 3600;
  var AURA_FAST = "#ffd27a"; // aura colour while the sections are a blur

  // Rich, bright version of a section colour for the aura and the flame.
  function vivid(css) {
    var m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(css || "");
    if (!m) return { h: 40, main: AURA_FAST, hi: "#fff3c4" };
    var r = m[1] / 255, g = m[2] / 255, b = m[3] / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b), h = 0, d = max - min;
    if (d) {
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
      if (h < 0) h += 360;
    }
    var hh = h.toFixed(0);
    return { h: hh, main: "hsl(" + hh + ", 90%, 58%)", hi: "hsl(" + hh + ", 100%, 80%)" };
  }

  function simple() {
    return document.documentElement.classList.contains("cv-simple");
  }

  function svg(tag, attrs) {
    var n = document.createElementNS(NS, tag);
    for (var a in attrs) {
      if (Object.prototype.hasOwnProperty.call(attrs, a)) n.setAttribute(a, attrs[a]);
    }
    return n;
  }

  function truncate(s, max) {
    s = String(s);
    return s.length > max ? s.slice(0, max - 1) + "…" : s;
  }

  // Never put two equal colours side by side across the seam.
  function segmentColors(n) {
    var out = [];
    for (var i = 0; i < n; i++) out.push((i % SEGMENTS) + 1);
    if (n > 2 && out[n - 1] === out[0]) {
      for (var c = 1; c <= SEGMENTS; c++) {
        if (c !== out[0] && c !== out[n - 2] && c !== out[1]) {
          out[n - 1] = c;
          break;
        }
      }
    }
    return out;
  }

  var uid = 0;

  function create(ctx) {
    // This spin's track, and its beat: OFF puts the pulses on the track's beat grid when
    // its drop sits between two beats (0 when the drop is on a beat).
    var MUSIC = pickTrack(ctx.startedAt);
    var BEAT = 60 / MUSIC.bpm;
    var OFF = (((MUSIC.grid - MUSIC.drop) % BEAT) + BEAT) % BEAT;
    if (OFF > BEAT / 2) OFF -= BEAT;
    var candidates = ctx.candidates;
    var n = candidates.length;
    var seg = 360 / n;
    var target = ctx.resultIndex;
    var id = "sr-wg" + ++uid + "-";

    // Land a hair inside the target, right next to a peg: either it just crawled over the
    // peg into the target or it stopped just short of the next one. The same for everyone.
    var rnd = ctx.rand(ctx.seed);
    var crept = rnd() < 0.5;
    // 2.2 deg keeps the pointer's tip clear of the peg (radius about 1.2 deg).
    var edge = Math.min(seg * 0.3, Math.max(2.2, seg * (0.025 + rnd() * 0.035)));
    // The pointer meets falling wheel angles: it enters a segment at its upper edge.
    var landAt = crept ? (target + 1) * seg - edge : target * seg + edge; // wheel angle under the pointer
    var D = Math.max(0.001, ctx.durationMs / 1000);
    var turns = Math.max(10, Math.min(60, Math.round((V0 * D) / (POWER * 360))));
    var finalRot = turns * 360 + (360 - landAt);
    function ease(p) {
      p = Math.min(1, Math.max(0, p));
      return 1 - Math.pow(1 - p, POWER);
    }

    var R = 100; // wheel face radius
    var wrap = document.createElement("div");
    wrap.className = "sr-wheel";
    // Behind the wheel, the circular wave. The fire gets its own full-screen canvas in
    // the overlay when the wheel lands.
    var vizCanvas = document.createElement("canvas");
    vizCanvas.className = "sr-wheel__viz";
    wrap.appendChild(vizCanvas);
    var fireCanvas = null;
    var vb = svg("svg", { class: "sr-wheel__svg", viewBox: "-124 -130 248 254", "aria-hidden": "true", focusable: "false" });

    // Gradient colours come from CSS (.sr-wheel__stop--*), so the skin restyles them.
    var defs = svg("defs", {});
    function gradient(kind, name, attrs, stops) {
      var g = svg(kind, attrs);
      g.setAttribute("id", id + name);
      stops.forEach(function (s) {
        g.appendChild(svg("stop", s));
      });
      defs.appendChild(g);
    }
    gradient("radialGradient", "hub", { cx: "35%", cy: "30%", r: "80%" }, [
      { offset: "0", class: "sr-wheel__stop--hub-hi" },
      { offset: "1", class: "sr-wheel__stop--hub" },
    ]);
    gradient("radialGradient", "shade", { cx: "50%", cy: "50%", r: "50%" }, [
      { offset: "0.55", "stop-color": "#000", "stop-opacity": "0" },
      { offset: "1", "stop-color": "#000", "stop-opacity": "0.28" },
    ]);
    gradient("linearGradient", "rim", { x1: "0", y1: "0", x2: "0", y2: "1" }, [
      { offset: "0", class: "sr-wheel__stop--rim-hi" },
      { offset: "1", class: "sr-wheel__stop--rim" },
    ]);
    gradient("linearGradient", "ptr", { x1: "0", y1: "0", x2: "1", y2: "0" }, [
      { offset: "0", class: "sr-wheel__stop--ptr-hi" },
      { offset: "1", class: "sr-wheel__stop--ptr" },
    ]);
    // Motion blur while it spins fast (strength set per frame).
    var blurFilter = svg("filter", { x: "-10%", y: "-10%", width: "120%", height: "120%" });
    blurFilter.setAttribute("id", id + "blur");
    var blurNode = svg("feGaussianBlur", { stdDeviation: "0" });
    blurFilter.appendChild(blurNode);
    defs.appendChild(blurFilter);
    vb.appendChild(defs);

    vb.appendChild(svg("ellipse", { class: "sr-wheel__shadow", cx: 0, cy: 118, rx: 82, ry: 7 }));
    vb.appendChild(svg("circle", { class: "sr-wheel__rim", r: R + 14, fill: "url(#" + id + "rim)" }));
    vb.appendChild(svg("circle", { class: "sr-wheel__rim-inner", r: R + 2.5 }));

    var bulbs = svg("g", { class: "sr-wheel__bulbs" });
    for (var b = 0; b < 24; b++) {
      var ba = (b / 24) * Math.PI * 2;
      bulbs.appendChild(
        svg("circle", {
          class: "sr-wheel__bulb" + (b % 2 ? " sr-wheel__bulb--alt" : ""),
          cx: (Math.sin(ba) * (R + 8.3)).toFixed(2),
          cy: (-Math.cos(ba) * (R + 8.3)).toFixed(2),
          r: 2.6,
        }),
      );
    }
    vb.appendChild(bulbs);

    // Rotor: segments, labels and pegs. Two ghost copies trail it when it is fast.
    var spinner = svg("g", { class: "sr-wheel__spinner" });
    var rotor = svg("g", { class: "sr-wheel__rotor" });
    rotor.setAttribute("id", id + "rotor");
    var colors = segmentColors(n);
    var segNodes = [];
    var fontSize = n <= 4 ? 11 : n <= 6 ? 10 : n <= 9 ? 8.5 : n <= 14 ? 7 : 5.5;
    // Radial room between the hub and the label anchor; shrink long names, then truncate.
    var LABEL_ROOM = R - 13 - 23;
    var MIN_FONT = 6.5;
    var CHAR_W = 0.58;
    function labelFit(text) {
      var fs = Math.min(fontSize, LABEL_ROOM / (Math.max(1, text.length) * CHAR_W));
      if (fs >= MIN_FONT) return { size: fs, text: text };
      fs = Math.min(fontSize, MIN_FONT);
      return { size: fs, text: truncate(text, Math.max(4, Math.floor(LABEL_ROOM / (fs * CHAR_W)))) };
    }
    for (var i = 0; i < n; i++) {
      var a0 = (i * seg * Math.PI) / 180;
      var a1 = ((i + 1) * seg * Math.PI) / 180;
      var g = svg("g", { class: "sr-wheel__seg" });
      var shape;
      if (n === 1) {
        shape = svg("circle", { r: R });
      } else {
        shape = svg("path", {
          d:
            "M0 0 L" + (Math.sin(a0) * R).toFixed(3) + " " + (-Math.cos(a0) * R).toFixed(3) +
            " A" + R + " " + R + " 0 " + (seg > 180 ? 1 : 0) + " 1 " +
            (Math.sin(a1) * R).toFixed(3) + " " + (-Math.cos(a1) * R).toFixed(3) + " Z",
        });
      }
      shape.setAttribute("class", "sr-wheel__face");
      shape.setAttribute("style", "fill: var(--sr-seg-" + colors[i] + ")");
      g.appendChild(shape);

      // Radial labels anchored at the rim; those that end up on the left half once the
      // wheel has stopped are turned round so they read upright there.
      var mid = (i + 0.5) * seg;
      var rest = (((mid + finalRot) % 360) + 360) % 360;
      var flip = rest > 185 && rest < 345;
      var fit = labelFit(String(candidates[i]));
      var label = svg("text", {
        class: "sr-wheel__label",
        x: 0,
        y: 0,
        "font-size": fit.size.toFixed(2),
        "text-anchor": flip ? "start" : "end",
        "dominant-baseline": "central",
        transform: flip
          ? "rotate(" + (mid + 90).toFixed(3) + ") translate(" + -(R - 13) + " 0)"
          : "rotate(" + (mid - 90).toFixed(3) + ") translate(" + (R - 13) + " 0)",
      });
      label.textContent = fit.text; // names are text, never markup
      if (fit.text !== String(candidates[i])) {
        var full = svg("title", {});
        full.textContent = candidates[i];
        label.appendChild(full);
      }
      g.appendChild(label);
      rotor.appendChild(g);
      segNodes.push(g);
    }
    rotor.appendChild(svg("circle", { r: R, fill: "url(#" + id + "shade)", class: "sr-wheel__gloss" }));
    for (var p = 0; p < n && n > 1; p++) {
      var pa = (p * seg * Math.PI) / 180;
      rotor.appendChild(
        svg("circle", {
          class: "sr-wheel__peg",
          cx: (Math.sin(pa) * (R - 3.2)).toFixed(2),
          cy: (-Math.cos(pa) * (R - 3.2)).toFixed(2),
          r: 2.1,
        }),
      );
    }
    spinner.appendChild(rotor);
    var ghosts = [1, 2].map(function () {
      var gh = svg("use", { class: "sr-wheel__ghost", href: "#" + id + "rotor", opacity: "0" });
      spinner.appendChild(gh);
      return gh;
    });
    vb.appendChild(spinner);

    vb.appendChild(svg("circle", { class: "sr-wheel__hub-ring", r: 19 }));
    vb.appendChild(svg("circle", { class: "sr-wheel__hub", r: 15, fill: "url(#" + id + "hub)" }));
    vb.appendChild(svg("circle", { class: "sr-wheel__hub-cap", r: 4.5 }));

    // Flapper pointer pivoting just above the rim
    var pointer = svg("g", { class: "sr-wheel__pointer" });
    pointer.appendChild(
      svg("path", {
        class: "sr-wheel__pointer-body",
        d: "M0 -94 C-6 -100 -11 -105 -11 -112 A11 11 0 0 1 11 -112 C11 -105 6 -100 0 -94 Z",
        fill: "url(#" + id + "ptr)",
      }),
    );
    pointer.appendChild(svg("circle", { class: "sr-wheel__pointer-pin", cx: 0, cy: -112, r: 3.4 }));
    vb.appendChild(pointer);

    wrap.appendChild(vb);
    ctx.el.appendChild(wrap);
    // Section colours as drawn by the skin, brightened for the aura and the flame.
    var hues = segNodes.map(function (node) {
      return vivid(getComputedStyle(node.querySelector(".sr-wheel__face")).fill);
    });

    var lastPeg = null;
    var lastBlur = -1;
    var lastBeat = null;
    var lastAura = null;
    var auraCol = AURA_FAST;
    var kickNow = 0; // 0..1+, how hard the current beat hits (set by beat() and the loop)
    var landedAt = 0;
    var fire = null;
    var stopped = false;
    var still = ctx.reducedMotion || simple();

    // step: degrees turned per 60 Hz frame at this moment.
    function blur(step, deg) {
      var amount = step < 8 ? 0 : Math.min(1, (step - 8) / 30);
      var q = Math.round(amount * 20) / 20;
      if (q !== lastBlur) {
        lastBlur = q;
        blurNode.setAttribute("stdDeviation", (q * 2.2).toFixed(2));
        if (q > 0) spinner.setAttribute("filter", "url(#" + id + "blur)");
        else spinner.removeAttribute("filter");
        rotor.style.setProperty("--sr-wheel-label-op", (1 - 0.85 * q).toFixed(2));
        ghosts.forEach(function (gh, k) {
          gh.setAttribute("opacity", q ? ((0.34 / (k + 1)) * Math.min(1, q * 2)).toFixed(3) : "0");
        });
      }
      if (q > 0) {
        ghosts.forEach(function (gh, k) {
          gh.setAttribute("transform", "rotate(" + (-(k + 1) * step / 3).toFixed(2) + ")");
        });
      }
    }

    // t: seconds relative to the landing (negative while spinning). The lights alternate
    // on every beat; the wheel kicks a little on each and creeps closer over the last two bars.
    // t: seconds from the landing (the drop, on a bar line), so beat b = 0 is the drop.
    function beat(t) {
      t -= OFF;
      var b = Math.floor(t / BEAT + 1e-6);
      if (b !== lastBeat) {
        lastBeat = b;
        wrap.setAttribute("data-beat", String(((b % 2) + 2) % 2));
      }
      if (simple()) return;
      var frac = t / BEAT - b;
      var build = MUSIC.buildBeats * BEAT;
      var inBuild = t > -build;
      var creep = inBuild ? Math.pow((t + build) / build, 2) : 0;
      // How hard each beat hits: full in the heavy part, lighter at the start of the
      // build-up and growing back as it rises, a third harder on the bar lines.
      var strength = inBuild ? 0.4 + 0.6 * creep : 1;
      if ((((b % 4) + 4) % 4) === 0) strength *= 1.35;
      var f = frac;
      if (b >= -4) f = (frac * 2) % 1; // the last bar doubles up, like the roll into the drop
      var kick = Math.exp(-f * 4.5) * strength;
      var hit = kick > 0.5;
      if (hit !== wrap.hasAttribute("data-hit")) wrap.toggleAttribute("data-hit", hit);
      var scale = 1 + 0.05 * creep + 0.06 * kick;
      wrap.style.transform = "translateY(" + (6 * kick).toFixed(2) + "px) scale(" + scale.toFixed(4) + ")";
      kickNow = kick;
    }

    // The aura takes the colour of the section under the pointer once they pass slower
    // than 2.5 a second; faster than that it stays gold (no strobing colours).
    function auraColour(deg, segsPerSec) {
      var key = -1;
      if (n > 1 && segsPerSec < 2.5) key = Math.floor((((360 - (deg % 360)) % 360) / seg) + 1e-9) % n;
      else if (n === 1) key = 0;
      if (key === lastAura) return;
      lastAura = key;
      auraCol = key < 0 ? AURA_FAST : hues[key].main;
    }

    function setRotation(deg, still) {
      rotor.setAttribute("transform", "rotate(" + deg.toFixed(3) + ")");
      if (n < 2) return;
      // The flapper is pushed by the peg that just went past it.
      var frac = (((deg % seg) + seg) % seg) / seg;
      var tilt = !still && frac < 0.2 ? (1 - frac / 0.2) * 24 : 0;
      pointer.setAttribute("transform", tilt ? "rotate(" + tilt.toFixed(2) + " 0 -112)" : "");
      var pegIndex = Math.floor(deg / seg);
      if (!still && lastPeg !== null && pegIndex !== lastPeg) ctx.tick();
      lastPeg = pegIndex;
    }

    /* ---- the spectrum ring and the fire ---- */
    var BARS = 64; // per side
    var VIZ = 1.5; // the ring's canvas is 1.5 wheel widths wide, centred on the wheel
    var RIM = 114 / 248; // rim radius over the wheel's width
    var levels = new Float32Array(BARS);
    var freq = null;

    // Size a canvas's backing store to its box (times scale); false while it has no box.
    function fitCanvas(c, scale) {
      var w = Math.round(c.clientWidth * scale);
      var h = Math.round(c.clientHeight * scale);
      if (!w || !h) return false;
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
      return true;
    }

    function analyser() {
      var snd = window.CAVE && window.CAVE.sound;
      return snd && typeof snd.spinAnalyser === "function" ? snd.spinAnalyser() : null;
    }

    // Fill levels (0..1, bass first) from the music, or from the beat clock without it.
    // Returns how hard things should hit right now (0..1+).
    function listen(now) {
      var an = analyser();
      if (an) {
        if (!freq || freq.length !== an.frequencyBinCount) freq = new Uint8Array(an.frequencyBinCount);
        an.getByteFrequencyData(freq);
        var top = Math.min(freq.length - 1, 160);
        for (var i = 0; i < BARS; i++) {
          var lo = 1 + Math.floor(Math.pow(i / BARS, 1.8) * top);
          var hi = Math.max(lo + 1, 1 + Math.floor(Math.pow((i + 1) / BARS, 1.8) * top));
          var sum = 0;
          for (var k = lo; k < hi; k++) sum += freq[k];
          var v = sum / (hi - lo) / 255;
          levels[i] = Math.min(1, Math.pow(v, 1.7) * (0.8 + (0.6 * i) / BARS));
        }
        return Math.min(1.3, 1.5 * Math.max(0, (levels[0] + levels[1] + levels[2]) / 3 - 0.25));
      }
      var t = now / 1000;
      for (var j = 0; j < BARS; j++) {
        var shape = 1 - (0.75 * j) / BARS;
        var wob = 0.5 + 0.5 * Math.sin(t * (2.3 + (j % 7) * 0.9) + j * 1.7) * Math.sin(t * 1.1 + j * 0.45);
        var want = (0.08 + 0.7 * Math.min(1, kickNow) * shape) * (0.5 + 0.5 * wob);
        levels[j] += (want - levels[j]) * (want > levels[j] ? 0.6 : 0.18);
      }
      return kickNow;
    }

    var vizTurn = 0;
    var LAYERS = [
      { amp: 1, alpha: 0.16, turn: 0 },
      { amp: 0.72, alpha: 0.12, turn: 0.35 },
      { amp: 0.45, alpha: 0.1, turn: -0.5 },
    ];
    var rad = new Float32Array(BARS * 2);

    // The wave: a smooth closed curve whose distance from the rim follows the spectrum,
    // mirrored (bass at the bottom, treble under the pointer), in three layers.
    function drawViz(hit, dt) {
      var c = vizCanvas;
      if (!fitCanvas(c, Math.min(window.devicePixelRatio || 1, 1.5))) return;
      var g = c.getContext("2d");
      var w = c.width;
      var cx = w / 2;
      var cy = c.height / 2;
      var r0 = (w / VIZ) * RIM * 1.02 * (1 + 0.04 * hit);
      var room = w / 2 - r0 - 6;
      var n = BARS * 2;
      var step = (Math.PI * 2) / n;
      vizTurn += (dt || 0) * (0.25 + 0.6 * hit);
      g.clearRect(0, 0, w, c.height);
      g.globalCompositeOperation = "lighter";
      g.strokeStyle = auraCol;
      g.fillStyle = auraCol;
      g.lineJoin = "round";
      for (var L = 0; L < LAYERS.length; L++) {
        var lay = LAYERS[L];
        for (var k = 0; k < n; k++) {
          var i = k < BARS ? k : n - 1 - k;
          // a little smoothing across neighbours so it reads as a wave, not spikes
          var v = (levels[Math.max(0, i - 1)] + 2 * levels[i] + levels[Math.min(BARS - 1, i + 1)]) / 4;
          rad[k] = r0 + 2 + v * room * lay.amp;
        }
        var off = Math.PI / 2 + step / 2 + vizTurn * lay.turn;
        g.beginPath();
        var px = function (k2) {
          return cx + Math.cos(off + k2 * step) * rad[(k2 + n) % n];
        };
        var py = function (k2) {
          return cy + Math.sin(off + k2 * step) * rad[(k2 + n) % n];
        };
        g.moveTo((px(-1) + px(0)) / 2, (py(-1) + py(0)) / 2);
        for (var m = 0; m < n; m++) {
          g.quadraticCurveTo(px(m), py(m), (px(m) + px(m + 1)) / 2, (py(m) + py(m + 1)) / 2);
        }
        g.closePath();
        g.globalAlpha = lay.alpha * (1 + hit);
        g.fill();
        g.globalAlpha = 0.18;
        g.lineWidth = 9;
        g.stroke(); // glow
        g.globalAlpha = L === 0 ? 0.95 : 0.6;
        g.lineWidth = L === 0 ? 2.6 : 1.6;
        g.stroke();
      }
      g.globalAlpha = 1;
    }

    // Soft round sprite for the fire, drawn once per colour.
    function sprite(stops) {
      var c = document.createElement("canvas");
      c.width = c.height = 64;
      var g = c.getContext("2d");
      var gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
      stops.forEach(function (st) {
        gr.addColorStop(st[0], st[1]);
      });
      g.fillStyle = gr;
      g.fillRect(0, 0, 64, 64);
      return c;
    }

    // Particle fire across the whole overlay (.sr-pick__fire, fixed, full screen).
    var FIRE_RES = 0.5; // backing store resolution: fire is soft, so it can be coarse
    function makeFire(hue, live) {
      var h = hue.h;
      var hsla = function (s, l, a) {
        return "hsla(" + h + ", " + s + "%, " + l + "%, " + a + ")";
      };
      return {
        parts: [],
        acc: 0,
        t: 0,
        hot: sprite([[0, hsla(100, 95, 1)], [0.25, hsla(100, 75, 0.8)], [0.6, hsla(100, 55, 0.25)], [1, hsla(100, 50, 0)]]),
        spark: hsla(100, 72, 1),
        body: sprite([[0, hsla(95, 62, 0.8)], [0.35, hsla(95, 50, 0.45)], [0.7, hsla(90, 38, 0.12)], [1, hsla(90, 30, 0)]]),
        burst: live,
      };
    }

    // geo: {FW, FH} the canvas, {cx, cy, rim} the wheel in canvas pixels.
    function spawn(f, geo, kind, drive) {
      var rnd = Math.random;
      var FW = geo.FW;
      var FH = geo.FH;
      var p = { ph: rnd() * 6.3, age: 0, kind: kind };
      if (kind === "spark") {
        // off the wheel's rim, outwards
        var ang = rnd() * Math.PI * 2;
        var sp = (0.5 + rnd() * 0.7) * FH;
        p.x = geo.cx + Math.cos(ang) * geo.rim;
        p.y = geo.cy + Math.sin(ang) * geo.rim;
        p.vx = Math.cos(ang) * sp;
        p.vy = Math.sin(ang) * sp;
        p.life = 0.5 + rnd() * 0.6;
        p.r = (0.002 + rnd() * 0.002) * FH;
      } else if (kind === "ember") {
        p.x = rnd() * FW;
        p.y = FH * (0.85 + rnd() * 0.2);
        p.vx = (rnd() - 0.5) * 0.08 * FH;
        p.vy = -(0.12 + rnd() * 0.18) * FH;
        p.life = 2.5 + rnd() * 2.5;
        p.r = (0.004 + rnd() * 0.005) * FH;
      } else {
        // From the bottom edge. A slow wave along it makes taller tongues come and go: the
        // body fills about the lower two thirds, the tallest tongues reach the top.
        var u = rnd() * 1.1 - 0.05;
        var tongue = 0.5 + 0.5 * Math.sin(u * 11 + f.t * 1.4 + Math.sin(u * 4.7 - f.t * 0.9) * 1.6);
        var boost = kind === "burst" ? 1.6 : 1 + 0.35 * drive;
        p.nx = 0;
        p.ny = -1;
        p.x = u * FW;
        p.y = FH * (1.02 + rnd() * 0.03);
        p.vx = (rnd() - 0.5) * 0.06 * FH;
        p.vy = -(0.34 + rnd() * 0.2) * FH * boost;
        p.life = (0.9 + rnd() * 0.5) * (0.65 + 0.55 * tongue);
        p.r = (0.04 + rnd() * 0.045) * FH * (0.75 + 0.45 * tongue) * (kind === "burst" ? 1.25 : 1);
      }
      f.parts.push(p);
    }

    function stepFire(f, dt, drive, geo) {
      var FH = geo.FH;
      var aspect = geo.FW / FH;
      f.t += dt;
      if (f.burst) {
        f.burst = false;
        for (var b = 0; b < 300 * aspect; b++) spawn(f, geo, "burst", 1);
        for (var s2 = 0; s2 < 140; s2++) spawn(f, geo, "spark", 1);
      }
      f.acc += dt * aspect * (420 + 380 * Math.min(1.3, drive));
      while (f.acc >= 1 && f.parts.length < 2400) {
        f.acc -= 1;
        var roll = Math.random();
        spawn(f, geo, roll < 0.025 ? "ember" : roll < 0.025 + 0.02 * drive ? "spark" : "flame", drive);
      }
      f.acc = Math.min(f.acc, 1);
      var keep = [];
      for (var i = 0; i < f.parts.length; i++) {
        var p = f.parts[i];
        p.age += dt;
        if (p.age >= p.life) continue;
        if (p.kind === "spark") {
          p.vx *= 1 - 2 * dt;
          p.vy = p.vy * (1 - 2 * dt) + 0.25 * FH * dt;
        } else {
          if (p.kind === "ember") {
            p.vy -= 0.03 * FH * dt;
            p.vx += Math.sin(p.ph + p.age * 7) * 0.1 * FH * dt;
          } else {
            // the flame speeds up away from its edge; turbulence across it
            var wob = Math.sin(p.ph + p.age * 7) * 0.3 * FH * dt;
            p.vx -= p.ny * wob;
            p.vy += p.ny * 0.75 * FH * dt;
          }
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        keep.push(p);
      }
      f.parts = keep;
    }

    function drawFire(f) {
      var g = fireCanvas.getContext("2d");
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, fireCanvas.width, fireCanvas.height);
      g.globalCompositeOperation = "lighter";
      var sparks = [];
      for (var i = 0; i < f.parts.length; i++) {
        var p = f.parts[i];
        var a = p.age / p.life;
        if (p.kind === "spark") {
          sparks.push(p);
          continue;
        }
        var size;
        var img;
        if (p.kind === "ember") {
          size = p.r * 2 * (1 - 0.4 * a);
          img = f.hot;
          g.globalAlpha = (1 - a) * (0.5 + 0.5 * Math.sin(p.ph + p.age * 20));
        } else {
          // swells as it leaves, then shrinks away; white-hot first, then its colour
          size = p.r * 2 * (a < 0.2 ? 0.7 + 1.5 * a : 1.2 - 0.9 * (a - 0.2));
          img = a < 0.25 ? f.hot : f.body;
          g.globalAlpha = Math.min(1, (1 - a) * 1.5) * 0.32;
          // stretched along their flight, so they streak like tongues rather than puffs
          if (size > 0.5) g.drawImage(img, p.x - size / 2, p.y - size * 0.9, size, size * 1.8);
          continue;
        }
        if (size > 0.5) g.drawImage(img, p.x - size / 2, p.y - size / 2, size, size);
      }
      // sparks: short bright streaks along their flight
      if (sparks.length) {
        g.strokeStyle = f.spark;
        g.lineCap = "round";
        for (var k = 0; k < sparks.length; k++) {
          var q = sparks[k];
          g.globalAlpha = 1 - q.age / q.life;
          g.lineWidth = q.r * 2;
          g.beginPath();
          g.moveTo(q.x, q.y);
          g.lineTo(q.x - q.vx * 0.035, q.y - q.vy * 0.035);
          g.stroke();
        }
      }
      g.globalAlpha = 1;
    }

    // The fire's frame: steps, then draws. Returns false while the canvas has no box.
    function burnFrame(dt, drive) {
      if (!fireCanvas || !fitCanvas(fireCanvas, FIRE_RES)) return false;
      var box = fireCanvas.getBoundingClientRect();
      var wb = wrap.getBoundingClientRect();
      var k = fireCanvas.width / box.width;
      var geo = {
        FW: fireCanvas.width,
        FH: fireCanvas.height,
        cx: (wb.left + wb.width / 2 - box.left) * k,
        cy: (wb.top + wb.height * 0.512 - box.top) * k,
        rim: wb.width * RIM * k,
      };
      stepFire(fire, dt, drive, geo);
      drawFire(fire);
      return true;
    }

    // The category's icon (js/category-icons.js, matched loosely by name), or nothing.
    function categoryIcon(name) {
      return typeof window.CAVE_CATEGORY_ICON === "function" ? window.CAVE_CATEGORY_ICON(String(name)).svg : "";
    }

    /* ---- the reveal banner ---- */
    var reveal = null;
    var cutin = null;
    var canClose = false;
    var keyGuard = null;
    var openTimer = 0;
    var SLAM_MS = 700; // the banner's entrance (css/speedrun.css), all of it, about
    var shine = null;
    var revealTimer = 0;
    var cutinTimer = 0;

    // The cut-in: the name, as big as the screen allows, whips in from the left, drifts,
    // and whips out to the right on a dark strip, over two beats (css/speedrun.css).
    function showCutin(shell, hue) {
      if (stopped || cutin) return;
      var name = String(candidates[target]);
      cutin = document.createElement("div");
      cutin.className = "sr-cutin";
      cutin.setAttribute("aria-hidden", "true");
      cutin.style.setProperty("--sr-rv-h", hue.h);
      cutin.style.setProperty("--sr-cut-ms", Math.round(BEAT * 2000) + "ms");
      // as big as fits the width at the drift (about 0.56 em a character, condensed caps)
      var size = Math.min(window.innerHeight * 0.3, (window.innerWidth * 0.92) / (0.56 * Math.max(3, name.length) + 1.1));
      cutin.style.setProperty("--sr-cut-size", Math.round(size) + "px");
      cutin.innerHTML = '<div class="sr-cutin__strip"></div><div class="sr-cutin__name"><i class="sr-cutin__icon"></i><span></span></div>';
      cutin.querySelector(".sr-cutin__name span").textContent = name; // text, never markup
      cutin.querySelector(".sr-cutin__icon").innerHTML = categoryIcon(name); // our own SVG
      shell.appendChild(cutin);
      var snd = window.CAVE && window.CAVE.sound;
      if (snd) snd.play("dismiss", { vol: 1.8 });
    }

    // Uneven, soft rays of light, drawn once per size: random lengths, widths and
    // brightness, then blurred, so they read as light rather than a pattern.
    function makeRays(size, h) {
      var c = document.createElement("canvas");
      c.width = c.height = size;
      var g = c.getContext("2d");
      var R = size / 2;
      g.translate(R, R);
      for (var i = 0; i < 90; i++) {
        var a = Math.random() * Math.PI * 2;
        var w = (0.004 + Math.random() * 0.02) * Math.PI;
        var len = R * (0.42 + Math.pow(Math.random(), 1.6) * 0.58);
        var gr = g.createRadialGradient(0, 0, R * 0.2, 0, 0, len);
        gr.addColorStop(0, "hsla(" + h + ", 100%, 97%, " + (0.3 + Math.random() * 0.5).toFixed(2) + ")");
        gr.addColorStop(1, "hsla(" + h + ", 100%, 88%, 0)");
        g.fillStyle = gr;
        g.beginPath();
        g.moveTo(0, 0);
        g.arc(0, 0, len, a - w, a + w);
        g.closePath();
        g.fill();
      }
      var out = document.createElement("canvas");
      out.width = out.height = size;
      var o = out.getContext("2d");
      o.filter = "blur(" + Math.max(1, Math.round(size / 260)) + "px)";
      o.drawImage(c, 0, 0);
      return out;
    }

    // The light behind the name: rays turning both ways, a soft bloom, drifting specks.
    function drawShine(dt, kick) {
      var sh = shine;
      if (!sh || !fitCanvas(sh.canvas, Math.min(window.devicePixelRatio || 1, 1.25))) return;
      var c = sh.canvas;
      var S = c.width;
      if (sh.size !== S) {
        sh.size = S;
        sh.rays = makeRays(S, sh.h);
      }
      sh.t += dt;
      var g = c.getContext("2d");
      var cx = S / 2;
      var R0 = S / 2 / 2.2; // the bloom's radius: the burst's box is 1/2.2 of the canvas
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, S, S);
      g.globalCompositeOperation = "lighter";
      var k = Math.min(1.2, kick || 0);
      g.globalAlpha = 0.55 + 0.3 * k;
      g.setTransform(1, 0, 0, 1, cx, cx);
      g.rotate(sh.t * 0.06);
      g.drawImage(sh.rays, -cx, -cx);
      g.globalAlpha = 0.35 + 0.2 * k;
      g.setTransform(1, 0, 0, 1, cx, cx);
      g.rotate(-sh.t * 0.035 + 1.3);
      g.scale(0.82, 0.82);
      g.drawImage(sh.rays, -cx, -cx);
      // the bloom: solid white in the middle, falling off smoothly into a tinted halo
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalCompositeOperation = "source-over";
      g.globalAlpha = 1;
      var R = R0 * (1 + 0.04 * k);
      var gl = g.createRadialGradient(cx, cx, 0, cx, cx, R * 1.25);
      gl.addColorStop(0, "rgba(255, 255, 255, 1)");
      gl.addColorStop(0.58, "rgba(255, 255, 255, 1)");
      gl.addColorStop(0.66, "rgba(255, 255, 255, 0.96)");
      gl.addColorStop(0.73, "hsla(" + sh.h + ", 100%, 96%, 0.8)");
      gl.addColorStop(0.81, "hsla(" + sh.h + ", 100%, 88%, 0.45)");
      gl.addColorStop(0.9, "hsla(" + sh.h + ", 100%, 80%, 0.16)");
      gl.addColorStop(1, "hsla(" + sh.h + ", 100%, 75%, 0)");
      g.fillStyle = gl;
      g.fillRect(0, 0, S, S);
      // specks of colour drifting out through the light
      g.fillStyle = "hsl(" + sh.h + ", 85%, 48%)";
      for (var i = 0; i < sh.specks.length; i++) {
        var p = sh.specks[i];
        p.r += p.v * dt;
        if (p.r > 1.55) {
          p.r = 0.15;
          p.a = Math.random() * Math.PI * 2;
        }
        g.globalAlpha = (p.r < 1 ? 0.75 : Math.max(0, (1.55 - p.r) * 1.35)) * (0.6 + 0.4 * Math.sin(p.ph + sh.t * 5));
        g.beginPath();
        g.arc(cx + Math.cos(p.a) * p.r * R0, cx + Math.sin(p.a) * p.r * R0, p.s * (S / 900), 0, Math.PI * 2);
        g.fill();
      }
      g.globalAlpha = 1;
    }

    // The icon over the name, centred in the burst as one group, as big as it can be with
    // every corner inside the solid white (72% of the radius). The name wraps only between
    // words. Layout sizes only (offsetWidth/Height), so the pop-in's scale does not matter.
    function refit() {
      if (!reveal) return;
      var burst = reveal.querySelector(".sr-reveal__burst");
      var icon = reveal.querySelector(".sr-reveal__icon");
      var name = reveal.querySelector(".sr-reveal__name");
      var D = burst.clientWidth;
      if (!D) return;
      var rW = 0.36 * D;
      var wrapW = 0.66 * D;
      var hasIcon = !!icon.firstChild;
      name.style.maxWidth = wrapW + "px";
      var shape = function (fs) {
        var a = hasIcon ? Math.min(0.22 * D, Math.max(0.1 * D, fs * 0.95)) : 0;
        return { a: a, gap: hasIcon ? fs * 0.14 : 0 };
      };
      var fits = function (fs) {
        name.style.fontSize = fs + "px";
        if (name.scrollWidth > name.offsetWidth + 0.5) return false; // one word wider than the wrap
        var k = shape(fs);
        var w = name.offsetWidth + name.offsetHeight * 0.11; // the slant
        var h = name.offsetHeight;
        var top = -(k.a + k.gap + h) / 2;
        var nameTop = top + k.a + k.gap;
        var corners = [
          [k.a / 2, top],
          [k.a / 2, top + k.a],
          [w / 2, nameTop],
          [w / 2, nameTop + h],
        ];
        for (var i = 0; i < corners.length; i++) if (Math.hypot(corners[i][0], corners[i][1]) > rW) return false;
        return true;
      };
      var lo = 4;
      var hi = 0.5 * D;
      for (var i = 0; i < 18; i++) {
        var mid = (lo + hi) / 2;
        if (fits(mid)) lo = mid;
        else hi = mid;
      }
      var fs = Math.floor(lo * 10) / 10;
      name.style.fontSize = fs + "px";
      var k = shape(fs);
      icon.style.width = icon.style.height = k.a + "px";
      icon.style.marginBottom = k.gap + "px";
      icon.style.display = hasIcon ? "" : "none";
    }

    function showReveal(shell, hue) {
      if (stopped || reveal) return;
      reveal = document.createElement("div");
      reveal.className = "sr-reveal" + (still ? " sr-reveal--still" : "");
      reveal.setAttribute("aria-hidden", "true");
      reveal.style.setProperty("--sr-rv-h", hue.h);
      reveal.innerHTML =
        '<div class="sr-reveal__bars"></div>' +
        '<div class="sr-reveal__band">' +
        '<div class="sr-reveal__copy"><p class="sr-reveal__head"></p><p class="sr-reveal__strip"><span></span></p></div>' +
        '<div class="sr-reveal__burst"><canvas class="sr-reveal__fx"></canvas>' +
        '<div class="sr-reveal__group"><i class="sr-reveal__icon"></i><span class="sr-reveal__name"></span></div></div>' +
        "</div>" +
        '<i class="sr-reveal__flash"></i><i class="sr-reveal__invert"></i>';
      var kicker = shell.querySelector(".sr-pick__kicker");
      reveal.querySelector(".sr-reveal__head").textContent = "The wheel has spoken!";
      reveal.querySelector(".sr-reveal__strip span").textContent =
        ((kicker && kicker.textContent) || "").toUpperCase() + (kicker && kicker.textContent ? " \u00b7 " : "") + "NEXT CATEGORY";
      reveal.querySelector(".sr-reveal__name").textContent = String(candidates[target]); // text, never markup
      reveal.querySelector(".sr-reveal__icon").innerHTML = categoryIcon(candidates[target]); // our own SVG
      shell.appendChild(reveal);
      shell.classList.add("sr-pick--revealed");
      shine = { canvas: reveal.querySelector(".sr-reveal__fx"), h: hue.h, rays: null, size: 0, specks: [], t: 0 };
      for (var sp = 0; sp < 48; sp++) {
        shine.specks.push({
          a: Math.random() * Math.PI * 2,
          r: 0.15 + Math.random() * 1.3,
          v: 0.03 + Math.random() * 0.09,
          s: 0.8 + Math.random() * 1.8,
          ph: Math.random() * 6.3,
        });
      }
      if (still) requestAnimationFrame(function () {
        drawShine(0, 0);
      });
      refit();
      // web fonts can land after the first measure
      if (document.fonts && document.fonts.ready) document.fonts.ready.then(refit);
      window.addEventListener("resize", refit);
      if (cutin) {
        cutin.remove();
        cutin = null;
      }
      // Closable once every part of the entrance has finished (the endless ones, like the
      // turning rays, do not count), or after a safety timeout.
      var allow = function () {
        if (canClose || stopped) return;
        canClose = true;
        shell.classList.add("sr-pick--tap-close");
      };
      var entrance = reveal.getAnimations
        ? reveal.getAnimations({ subtree: true }).filter(function (an) {
            return isFinite(an.effect.getComputedTiming().endTime);
          })
        : [];
      if (still || !entrance.length || typeof Promise === "undefined") allow();
      else {
        Promise.all(entrance.map(function (an) {
          return an.finished.catch(function () {});
        })).then(allow);
        openTimer = setTimeout(allow, SLAM_MS * 3);
      }
      var snd = window.CAVE && window.CAVE.sound;
      if (snd && !still) {
        snd.play("win_boom", { vol: 1.5 });
        snd.play("spin_land", { vol: 1.6 });
        setTimeout(function () {
          snd.play("win_sparkle", { vol: 1.4 });
          snd.play("win_pop", { vol: 1.2 });
        }, 140);
      }
    }

    var lastT = 0;
    function loop(now) {
      if (stopped) return;
      var dt = lastT ? Math.min(0.05, (now - lastT) / 1000) : 1 / 60;
      lastT = now;
      if (landedAt) {
        // after the landing (beat 0, a bar line) the beat clock runs on from there
        var x = ((now - landedAt) / 1000 - OFF) / BEAT;
        var b = Math.floor(x);
        kickNow = Math.exp(-(x - b) * 4.5) * (b % 4 === 0 ? 1.3 : 1);
      }
      var drive = listen(now);
      drawViz(Math.min(1.2, drive), dt);
      if (fire) burnFrame(dt, drive);
      if (reveal) drawShine(dt, drive);
      requestAnimationFrame(loop);
    }

    // Reduced motion and Simplified mode: a still ring, and a still fire after the landing.
    function drawStill() {
      if (stopped) return;
      for (var i = 0; i < BARS; i++) levels[i] = 0.1 + 0.08 * Math.cos(i * 0.7);
      drawViz(0);
      if (fire) {
        for (var k = 0; k < 90; k++) burnFrame(1 / 60, 0.3);
      }
    }

    if (still) requestAnimationFrame(drawStill);
    else requestAnimationFrame(loop);

    return {
      frame: function (progress) {
        var deg = finalRot * ease(progress);
        setRotation(deg, ctx.reducedMotion);
        if (ctx.reducedMotion) return;
        var speed = (finalRot * POWER * Math.pow(1 - progress, POWER - 1)) / D; // degrees a second
        blur(speed / 60, deg);
        auraColour(deg, speed / seg);
        beat((progress - 1) * D);
      },
      land: function () {
        setRotation(finalRot, true);
        blur(0, finalRot);
        wrap.style.transform = "";
        wrap.removeAttribute("data-beat");
        wrap.removeAttribute("data-hit");
        wrap.classList.add("sr-wheel--landed");
        segNodes[target].classList.add("sr-wheel__seg--win");
        var shell = ctx.el.closest(".sr-pick");
        if (fire) return;
        // No close button in this theme: a click anywhere but the wheel closes it, but only
        // once the cut-in and the banner have played (canClose). Until then clicks and
        // Escape are swallowed before the plugin's own handlers see them.
        if (shell) {
          shell.addEventListener("click", function (e) {
            if (canClose) return;
            e.stopPropagation();
            e.preventDefault();
          }, true);
          shell.addEventListener("click", function (e) {
            if (stopped || !canClose || vb.contains(e.target)) return;
            var btn = shell.querySelector(".sr-pick__close");
            if (btn) btn.click();
          });
          keyGuard = function (e) {
            if (canClose || (e.key !== "Escape" && e.key !== "Esc")) return;
            e.stopPropagation();
            e.preventDefault();
          };
          window.addEventListener("keydown", keyGuard, true);
        }
        // Late joiners get the fire without the eruption; reduced motion and Simplified
        // mode a still picture of it.
        var live = !!shell && !still && !shell.classList.contains("sr-pick--late");
        auraCol = hues[target].main;
        landedAt = performance.now();
        fire = makeFire(hues[target], live);
        if (shell) {
          fireCanvas = document.createElement("canvas");
          fireCanvas.className = "sr-pick__fire";
          fireCanvas.setAttribute("aria-hidden", "true");
          var stage = shell.querySelector(".sr-pick__stage");
          shell.insertBefore(fireCanvas, stage && stage.parentNode === shell ? stage : shell.firstChild);
        }
        wrap.classList.add("sr-wheel--burning");
        if (still) requestAnimationFrame(drawStill);
        // Live: the cut-in on the next beat, the banner slams on the third. A late joiner
        // gets the banner at once.
        var hueNow = hues[target];
        if (shell) {
          if (live) {
            cutinTimer = setTimeout(function () {
              showCutin(shell, hueNow);
            }, BEAT * 1000);
          }
          revealTimer = setTimeout(function () {
            showReveal(shell, hueNow);
          }, live ? BEAT * 3000 : 0);
        }
      },
      destroy: function () {
        stopped = true;
        clearTimeout(revealTimer);
        clearTimeout(cutinTimer);
        clearTimeout(openTimer);
        if (keyGuard) window.removeEventListener("keydown", keyGuard, true);
        if (cutin) cutin.remove();
        window.removeEventListener("resize", refit);
        if (reveal) reveal.remove();
        if (fireCanvas) fireCanvas.remove();
        wrap.remove();
      },
    };
  }

  // Wheel wording for the banner and empty states, only while the wheel is the active picker.
  var meta = document.querySelector('meta[name="speedrun-picker"]');
  var cfg = window.SpeedrunConfig;
  var active = (cfg && cfg.picker) || (meta && meta.getAttribute("content"));
  if (active === "wheel") {
    var words = {
      drawIn: "Wheel spins in",
      spinning: "wheel spinning\u2026",
      choosing: "The wheel is choosing\u2026",
      emptySchedText: "The wheel picks the first category, then its challenges open here.",
    };
    if (window.Speedrun && window.Speedrun.strings) {
      for (var k in words) window.Speedrun.strings[k] = words[k];
    } else {
      var pre = window.SPEEDRUN_STRINGS || {};
      for (var w in pre) words[w] = pre[w];
      window.SPEEDRUN_STRINGS = words;
    }
  }

  (window.SpeedrunPickers = window.SpeedrunPickers || []).push({
    name: "wheel",
    titles: { spinning: "Spinning for wave {n}", landed: "The wheel picked" },
    minDurationMs: MIN_MS, // at least 13.38 s, ending on the drop
    create: create,
  });
})();
