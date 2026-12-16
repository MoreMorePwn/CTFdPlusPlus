/*
 * ncwsite: the speedrun "wheel" picker, a prize wheel with rim bulbs, pegs, a hub and a
 * flapper pointer. Registered with the speedrun plugin's picker API and selected by
 * <meta name="speedrun-picker" content="wheel"> in base.html. Styles live in
 * css/speedrun.css (.sr-wheel__*). See CTFd/plugins/speedrun/README.md, "Theming the picker".
 *
 * frame(p) is a pure function of the spin progress p (0..1), so every client draws the
 * same angle at the same server time; the landing angle comes from ctx.seed.
 */
(function () {
  "use strict";

  var NS = "http://www.w3.org/2000/svg";
  var SEGMENTS = 8; // --sr-seg-1 .. --sr-seg-8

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
    var candidates = ctx.candidates;
    var n = candidates.length;
    var seg = 360 / n;
    var target = ctx.resultIndex;
    var id = "sr-wg" + ++uid + "-";

    // Land somewhere inside the target segment, never right on a peg; the same for everyone.
    var jitter = (ctx.rand(ctx.seed)() - 0.5) * 0.64; // -0.32 .. 0.32 of a segment
    var landAt = target * seg + seg / 2 + jitter * seg; // wheel angle under the pointer
    var turns = Math.max(3, Math.min(9, Math.round(ctx.durationMs / 1000) + 1));
    var finalRot = turns * 360 + (360 - landAt);

    var R = 100; // wheel face radius
    var wrap = document.createElement("div");
    wrap.className = "sr-wheel";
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

    // Rotor: segments, labels and pegs
    var rotor = svg("g", { class: "sr-wheel__rotor" });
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
    vb.appendChild(rotor);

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

    var lastPeg = null;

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

    return {
      frame: function (progress) {
        setRotation(finalRot * ctx.ease(progress), ctx.reducedMotion);
      },
      land: function () {
        setRotation(finalRot, true);
        wrap.classList.add("sr-wheel--landed");
        segNodes[target].classList.add("sr-wheel__seg--win");
      },
      destroy: function () {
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
    create: create,
  });
})();
