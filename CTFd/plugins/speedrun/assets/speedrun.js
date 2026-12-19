/*
 * Speedrun game format: player UI (banner, category picker overlay, challenges-page empty state).
 *
 * Plain script, no build step and no dependency on Alpine or a theme bundle, so it runs
 * in every participant theme that renders {{ Plugins.scripts }}. Everything it draws uses
 * BEM `sr-*` classes styled through `--sr-*` custom properties (see speedrun.css).
 *
 * Hooks for themes (all on `window`):
 *   speedrun:state   detail = state            every successful update
 *   speedrun:phase   detail = {state, previous} status / phase / wave / category changed
 *   speedrun:spin    detail = {spin, state, picker, startedAt, durationMs}        a picker overlay opened
 *   speedrun:tick    detail = {spin}                                              the picker passed an item (sound hook)
 *   speedrun:landed  detail = {spin, state, late, picker, startedAt, durationMs}  the picker stopped on the result
 *   speedrun:hint    detail = {state, previous, label, from, to, count, category}  hints just unlocked
 *                    in the open wave: label "Hint 2 unlocked" (strings hintOne/hintRange/hintNew), from/to
 *                    the hint numbers (null if unknown), count how many. Only while the page is open,
 *                    never for hints out before it loaded.
 *   (startedAt: server ms the spin started; durationMs: its length here, see minDurationMs)
 * window.Speedrun exposes {state, now(), refresh(), strings}; window.SpeedrunPickers is the
 * picker registry (see the "pickers" section and README.md, "Theming the picker").
 */
(function () {
  "use strict";

  if (window.Speedrun && window.Speedrun._loaded) {
    return;
  }

  var ROOT = (window.init && window.init.urlRoot) || "";
  var API = ROOT + "/api/v1/speedrun/state";
  var SLOW_POLL = 5000;
  var FAST_POLL = 1000;
  var NEAR_MS = 10000;
  var LANDED_HOLD_MS = 7000; // overlay stays up this long after a live landing
  var LATE_HOLD_MS = 4500; // ... and this long for a late joiner
  var SEEN_PREFIX = "sr-spin-seen:";
  var RELOAD_GUARD = "sr-board-reload";

  var S = {
    starting: "Starting in",
    notStarted: "Not started yet",
    waiting: "Waiting for the organisers",
    leadIn: "Lead-in",
    wave: "Wave",
    of: "of",
    rest: "Rest",
    next: "next",
    nextHint: "Next hint",
    hintOne: "Hint {n} unlocked",
    hintRange: "Hints {from}–{to} unlocked",
    hintNew: "New hint unlocked",
    paused: "Paused",
    over: "Event over",
    scoreboard: "See the scoreboard",
    spinning: "drawing…",
    drawIn: "Category drawn in",
    undrawn: "drawn soon",
    opensIn: "opens in",
    opensAt: "Wave 1 opens at {time}",
    spinFor: "Drawing the category for wave {n}",
    landedOn: "Wave {n} category",
    choosing: "Choosing…",
    close: "Close",
    emptyIdleTitle: "The run hasn't been scheduled yet",
    emptyIdleText: "Challenges appear here one category at a time once the speedrun starts.",
    emptySchedTitle: "The run starts soon",
    emptySchedText: "The first category is drawn at the start of the lead-in, then its challenges open here.",
    emptyLeadText: "Its challenges appear here when the wave opens.",
    emptyRestText: "Wave {k} is closed. Catch your breath.",
    emptyOverTitle: "That's the run!",
    emptyOverText: "Every category has been played. Nothing more can be solved.",
    pausedNote: "The clock is paused by the organisers.",
    pausedTitle: "The event is paused",
    pausedWave: "Timers are stopped; the wave resumes with {left} left.",
    pausedNext: "Timers are stopped; {next} opens {left} after the event resumes.",
    pausedNextUnknown: "Timers are stopped; the next wave opens {left} after the event resumes.",
    pausedText: "Challenges are hidden until the organisers resume the event.",
    bonus: "Bonus",
    bonusTitle: "Extra points for the first solves of each challenge",
    ordinals: ["1st", "2nd", "3rd"],
    region: "Speedrun status",
  };
  if (window.SPEEDRUN_STRINGS && typeof window.SPEEDRUN_STRINGS === "object") {
    for (var k in window.SPEEDRUN_STRINGS) {
      if (Object.prototype.hasOwnProperty.call(window.SPEEDRUN_STRINGS, k)) {
        S[k] = window.SPEEDRUN_STRINGS[k];
      }
    }
  }

  var state = null;
  var offset = 0; // server clock - local clock (ms)
  var samples = [];
  var pollTimer = null;
  var inflight = null;
  var refetchQueued = false;
  var phaseKey = null;
  var boardKey = null;
  var reloadPending = false;
  var reloading = false;
  var banner = null;
  var live = null;
  var empty = null;
  var overlay = null; // active picker overlay controller
  var tickTimer = null;
  var sseHooked = false;
  var reducedMotion = false;
  try {
    reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch (e) {}

  /* ---------------------------------------------------------------- helpers */

  function now() {
    return Date.now() + offset;
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }


  function fmt(ms) {
    if (ms == null || isNaN(ms)) return "--:--";
    var t = Math.max(0, Math.ceil(ms / 1000));
    var d = Math.floor(t / 86400);
    var h = Math.floor((t % 86400) / 3600);
    var m = Math.floor((t % 3600) / 60);
    var s = t % 60;
    var ss = (s < 10 ? "0" : "") + s;
    if (d > 0) return d + "d " + (h < 10 ? "0" : "") + h + ":" + (m < 10 ? "0" : "") + m + ":" + ss;
    if (h > 0) return h + ":" + (m < 10 ? "0" : "") + m + ":" + ss;
    return m + ":" + ss;
  }

  function sub(str, vars) {
    return String(str).replace(/\{(\w+)\}/g, function (_, key) {
      return vars[key] != null ? vars[key] : "";
    });
  }

  function emit(name, detail) {
    try {
      window.dispatchEvent(new CustomEvent(name, { detail: detail }));
    } catch (e) {}
  }

  function storageGet(key) {
    try {
      return window.sessionStorage.getItem(key);
    } catch (e) {
      return null;
    }
  }

  function storageSet(key, value) {
    try {
      window.sessionStorage.setItem(key, value);
    } catch (e) {}
  }

  function storageDel(key) {
    try {
      window.sessionStorage.removeItem(key);
    } catch (e) {}
  }

  function hashStr(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  /* --------------------------------------------------------- state helpers */

  function paused(st) {
    return st.status === "paused" && st.paused_at != null;
  }

  // Remaining time to an absolute server timestamp; frozen while paused.
  function until(st, ts) {
    if (ts == null) return null;
    var ref = paused(st) ? st.paused_at : now();
    return ts - ref;
  }

  // The spin's length on screen: the admin setting, or longer if the theme's picker asks
  // for a minimum (ncwsite's wheel lands on the drop of its music). Every client of a
  // theme picks the same picker, so the landing stays in sync.
  function spinDuration(spin) {
    var def = pickers[pickerName()] || pickers[DEFAULT_PICKER];
    return Math.max(0, spin.duration_ms || 0, (def && Number(def.minDurationMs)) || 0);
  }

  function spinEnd(spin) {
    return spin.started_at + spinDuration(spin);
  }

  function spinKey(spin) {
    return SEEN_PREFIX + spin.started_at + ":" + spin.category;
  }

  // Name of the upcoming category, hidden while the picker that draws it is still running.
  function revealedUpcoming(st) {
    var up = st.upcoming_category;
    if (!up) return null;
    var spin = st.spin;
    if (spin && spin.category === up && now() < spinEnd(spin)) return null;
    return up;
  }

  function waveTotal(st) {
    var w = st.wave || {};
    return w.total || null;
  }

  function computePhaseKey(st) {
    if (!st || !st.enabled) return "off";
    var w = st.wave || {};
    return [st.status, st.phase, w.index, w.category].join("|");
  }

  // What the challenge board shows; it only changes at a wave boundary (pause does not hide it).
  function computeBoardKey(st) {
    if (!st || !st.enabled) return "off";
    var w = st.wave || {};
    // While paused the server hides every challenge, so a paused wave is its own board.
    if (st.phase === "wave" && st.status === "paused") return "paused:" + w.index;
    if (st.phase === "wave" && st.status === "running") return "wave:" + w.index + ":" + w.category;
    return "closed";
  }

  // Boundaries the poller should be precise around.
  function boundaries(st) {
    var list = [st.phase_ends_at, st.lead_in_at, st.start_at, st.next_hint_at, st.draw_at];
    if (st.spin) list.push(st.spin.started_at, spinEnd(st.spin));
    return list.filter(function (x) {
      return typeof x === "number";
    });
  }

  /* --------------------------------------------------------------- polling */

  function fetchState() {
    if (inflight) {
      refetchQueued = true;
      return inflight;
    }
    var t0 = Date.now();
    inflight = fetch(API, {
      credentials: "same-origin",
      headers: { Accept: "application/json" },
      cache: "no-store",
    })
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(function (body) {
        var t1 = Date.now();
        if (!body || !body.success || !body.data) return;
        var data = body.data;
        if (typeof data.server_now === "number") {
          // Midpoint of the request is the best guess for when the server read its clock;
          // keep the sample with the smallest round trip among the recent ones.
          samples.push({ rtt: t1 - t0, off: data.server_now - (t0 + t1) / 2 });
          if (samples.length > 8) samples.shift();
          var best = samples[0];
          for (var i = 1; i < samples.length; i++) if (samples[i].rtt < best.rtt) best = samples[i];
          offset = best.off;
        }
        apply(data);
      })
      .catch(function () {})
      .then(function () {
        inflight = null;
        if (refetchQueued) {
          refetchQueued = false;
          fetchState();
        } else {
          schedule();
        }
      });
    return inflight;
  }

  function schedule() {
    clearTimeout(pollTimer);
    var delay = SLOW_POLL;
    if (state && state.enabled) {
      var t = now();
      var bs = boundaries(state);
      for (var i = 0; i < bs.length; i++) {
        var d = bs[i] - t;
        if (d > -2000 && d < NEAR_MS) {
          delay = FAST_POLL;
          break;
        }
      }
      if (paused(state)) delay = SLOW_POLL;
    } else if (state && !state.enabled) {
      delay = 30000;
    }
    if (document.hidden) delay = Math.max(delay, 15000);
    pollTimer = setTimeout(fetchState, delay);
  }

  // Ride on the page's existing EventSource (CTFd.events.source); never open a second one.
  function hookSSE(attempt) {
    if (sseHooked) return;
    var src = window.CTFd && window.CTFd.events && window.CTFd.events.source;
    if (src && typeof src.addEventListener === "function") {
      sseHooked = true;
      src.addEventListener(
        "speedrun",
        function () {
          fetchState();
        },
        false,
      );
      return;
    }
    if ((attempt || 0) < 10) {
      setTimeout(function () {
        hookSSE((attempt || 0) + 1);
      }, 500);
    }
  }

  /* ----------------------------------------------------------------- apply */

  function apply(st) {
    var previous = state;
    state = st;

    if (!st.enabled) {
      teardown();
      emit("speedrun:state", st);
      return;
    }

    var key = computePhaseKey(st);
    var changed = phaseKey !== null && key !== phaseKey;
    phaseKey = key;

    ensureBanner();
    updateOverlay();
    render();
    startTicker();

    emit("speedrun:state", st);
    if (changed) {
      announce(st);
      emit("speedrun:phase", { state: st, previous: previous });
    } else if (hintDropped(previous, st)) {
      // The numbers that came out: above the previous highest, up to the new highest. A
      // release that did not raise the highest (say a challenge made visible mid-wave)
      // has no single number.
      var before = typeof previous.latest_hint === "number" ? previous.latest_hint : 0;
      var to = typeof st.latest_hint === "number" && st.latest_hint > before ? st.latest_hint : null;
      var from = to === null ? null : before + 1;
      var label =
        to === null ? S.hintNew : from === to ? sub(S.hintOne, { n: to }) : sub(S.hintRange, { from: from, to: to });
      if (live) live.textContent = label + (st.wave.category ? " — " + st.wave.category : "");
      emit("speedrun:hint", {
        state: st,
        previous: previous,
        label: label,
        from: from,
        to: to,
        count: st.hints_released - previous.hints_released,
        category: st.wave.category,
      });
    }

    checkBoard(st);
  }

  // hints_released (the server's count for the open wave) went up within the same running
  // wave: a hint mark has just passed and released something.
  function hintDropped(previous, st) {
    return (
      !!previous &&
      st.phase === "wave" &&
      st.status === "running" &&
      typeof previous.hints_released === "number" &&
      typeof st.hints_released === "number" &&
      st.hints_released > previous.hints_released
    );
  }

  function teardown() {
    stopTicker();
    if (banner) {
      banner.remove();
      banner = null;
    }
    if (live) {
      live.remove();
      live = null;
    }
    if (empty) {
      empty.remove();
      empty = null;
    }
    if (overlay) overlay.destroy();
    document.documentElement.classList.remove("sr-has-banner");
    document.body.classList.remove("sr-has-banner", "sr-abs-footer");
  }

  function startTicker() {
    if (tickTimer) return;
    tickTimer = setInterval(render, 250);
  }

  function stopTicker() {
    clearInterval(tickTimer);
    tickTimer = null;
  }

  /* ---------------------------------------------------------------- banner */

  function ensureBanner() {
    if (banner) return;
    var body = document.body;
    // Themes with core's absolutely positioned sticky footer need it lifted above the bar.
    var footer = document.querySelector("footer.footer");
    if (footer && getComputedStyle(footer).position === "absolute") {
      body.style.setProperty("--sr-body-mb", getComputedStyle(body).marginBottom);
      body.classList.add("sr-abs-footer");
    }

    banner = el("div", "sr-banner");
    banner.setAttribute("role", "region");
    banner.setAttribute("aria-label", S.region);
    banner.innerHTML =
      '<div class="sr-banner__progress" aria-hidden="true"><span class="sr-banner__bar"></span></div>' +
      '<div class="sr-banner__inner">' +
      '<span class="sr-banner__chip"></span>' +
      '<span class="sr-banner__label"></span>' +
      '<span class="sr-banner__meta"></span>' +
      '<span class="sr-banner__timer" role="timer" aria-live="off"></span>' +
      "</div>";
    body.appendChild(banner);

    live = el("div", "sr-visually-hidden");
    live.setAttribute("aria-live", "polite");
    live.setAttribute("role", "status");
    body.appendChild(live);

    document.documentElement.classList.add("sr-has-banner");
    body.classList.add("sr-has-banner");

    var measure = function () {
      if (banner) {
        document.documentElement.style.setProperty("--sr-banner-h", banner.offsetHeight + "px");
      }
    };
    measure();
    if (window.ResizeObserver) new ResizeObserver(measure).observe(banner);
    else window.addEventListener("resize", measure);
  }

  function describe(st) {
    // -> {mod, chip, label, meta, target, progress:[start,end]}
    var w = st.wave || {};
    var total = waveTotal(st);
    var out = { mod: st.phase || st.status, chip: "", label: "", meta: "", target: null, span: null };
    var isPaused = paused(st);

    if (st.status === "ended" || st.phase === "ended") {
      out.mod = "ended";
      out.chip = S.over;
      out.label = "";
      out.meta = '<a class="sr-banner__link" href="' + ROOT + '/scoreboard">' + esc(S.scoreboard) + "</a>";
      return out;
    }
    if (st.status === "idle" || (!st.phase && st.status !== "scheduled")) {
      out.mod = "idle";
      out.chip = S.notStarted;
      out.label = S.waiting;
      return out;
    }
    if (st.status === "scheduled" || !st.phase) {
      out.mod = "scheduled";
      out.chip = S.starting;
      out.target = st.start_at;
      if (st.start_at != null) out.label = sub(S.opensAt, { time: clock(st.start_at) });
      var lead = until(st, st.lead_in_at);
      if (st.lead_in_at != null && lead > 0 && st.lead_in_at !== st.start_at) {
        out.meta = esc(S.drawIn) + ' <span class="sr-banner__num">' + fmt(lead) + "</span>";
      }
      return out;
    }

    out.span = [st.phase_started_at, st.phase_ends_at];
    out.target = st.phase_ends_at;

    if (st.phase === "lead_in") {
      out.chip = S.leadIn;
      var up = revealedUpcoming(st);
      out.label = cap(S.next) + ": " + (up || S.spinning);
    } else if (st.phase === "wave") {
      out.chip = S.wave + " " + (w.index || "?") + (total ? " " + S.of + " " + total : "");
      out.label = w.category || "";
      var nh = until(st, st.next_hint_at);
      var parts = [];
      if (st.next_hint_at != null && nh > 0) {
        parts.push(esc(S.nextHint) + ' <span class="sr-banner__num">' + fmt(nh) + "</span>");
      }
      var bonus = bonusHtml(st);
      if (bonus) parts.push(bonus);
      out.meta = parts.join('<span class="sr-banner__sep" aria-hidden="true"></span>');
    } else if (st.phase === "rest") {
      out.chip = S.rest;
      var nx = revealedUpcoming(st);
      // draw_at: the next category is drawn later in the rest (draw_seconds before the wave)
      var dr = st.draw_at != null && !nx ? until(st, st.draw_at) : 0;
      out.label = cap(S.next) + ": " + (nx || (dr > 0 ? S.undrawn : S.spinning));
      if (dr > 0) out.meta = esc(S.drawIn) + ' <span class="sr-banner__num">' + fmt(dr) + "</span>";
    }
    if (isPaused) {
      out.paused = true;
    }
    return out;
  }

  // Wall-clock time of a server timestamp, in the player's locale and time zone.
  function clock(ts) {
    try {
      return new Date(ts).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
    } catch (e) {
      return "";
    }
  }

  // "Bonus 1st +50 · 2nd +30 · 3rd +10" (a shorter "+50/+30/+10" on phones); "" when off.
  function bonusHtml(st) {
    var b = Array.isArray(st.solve_bonuses) ? st.solve_bonuses : [];
    var full = [];
    var short = [];
    for (var i = 0; i < 3; i++) {
      var v = Number(b[i]) || 0;
      short.push("+" + v);
      if (v > 0) full.push(esc(S.ordinals[i]) + ' <span class="sr-banner__num">+' + v + "</span>");
    }
    if (!full.length) return "";
    while (short.length > 1 && short[short.length - 1] === "+0") short.pop();
    return (
      '<span class="sr-banner__bonus" title="' + esc(S.bonusTitle) + '">' +
      '<span class="sr-banner__bonus-label">' + esc(S.bonus) + "</span> " +
      '<span class="sr-banner__bonus-full">' + full.join(" \u00b7 ") + "</span>" +
      '<span class="sr-banner__bonus-short sr-banner__num">' + short.join("/") + "</span></span>"
    );
  }

  function cap(s) {
    s = String(s || "");
    return s.charAt(0).toUpperCase() + s.slice(1);
  }

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function render() {
    if (!state || !state.enabled || !banner) return;
    var st = state;
    var d = describe(st);
    var cls = "sr-banner sr-banner--" + d.mod + (d.paused ? " sr-banner--paused" : "");
    if (banner.className !== cls) banner.className = cls;

    setText(banner.querySelector(".sr-banner__chip"), d.paused ? S.paused + " · " + d.chip : d.chip);
    var label = banner.querySelector(".sr-banner__label");
    setText(label, d.label);
    label.hidden = !d.label;
    label.title = d.label || "";
    var meta = banner.querySelector(".sr-banner__meta");
    if (meta.innerHTML !== d.meta) meta.innerHTML = d.meta;
    meta.hidden = !d.meta;

    var timer = banner.querySelector(".sr-banner__timer");
    var remaining = until(st, d.target);
    setText(timer, d.target != null ? fmt(remaining) : "");
    timer.hidden = d.target == null;
    timer.classList.toggle("sr-banner__timer--urgent", remaining != null && remaining > 0 && remaining <= 10000 && !d.paused);

    var bar = banner.querySelector(".sr-banner__bar");
    if (d.span && d.span[0] != null && d.span[1] != null && d.span[1] > d.span[0]) {
      var ref = paused(st) ? st.paused_at : now();
      var p = Math.min(1, Math.max(0, (ref - d.span[0]) / (d.span[1] - d.span[0])));
      bar.style.transform = "scaleX(" + p.toFixed(4) + ")";
    } else {
      bar.style.transform = "scaleX(0)";
    }

    renderEmpty(st);
    if (overlay) overlay.tick();
  }

  function setText(node, text) {
    if (node && node.textContent !== text) node.textContent = text;
  }

  function announce(st) {
    if (!live) return;
    var d = describe(st);
    live.textContent = [d.paused ? S.paused : "", d.chip, d.label].filter(Boolean).join(" — ");
  }

  /* ------------------------------------------------- challenges page panel */

  function boardElement() {
    return (
      document.querySelector('[x-data="ChallengeBoard"]') ||
      document.querySelector("[x-data^='ChallengeBoard']") ||
      (document.getElementById("challenge-window") && document.getElementById("challenge-window").parentElement)
    );
  }

  function isChallengesPage() {
    if (boardElement()) return true;
    var path = window.location.pathname.replace(/\/+$/, "");
    return path === ROOT + "/challenges";
  }

  function panelContent(st) {
    var w = st.wave || {};
    var total = waveTotal(st);
    if (st.status === "ended" || st.phase === "ended") {
      return {
        mod: "ended",
        kicker: S.over,
        title: S.emptyOverTitle,
        timer: "",
        text: S.emptyOverText,
        link: true,
      };
    }
    if (paused(st) && (st.phase === "wave" || st.phase === "rest" || st.phase === "lead_in")) {
      var left = fmt(st.phase_ends_at != null ? st.phase_ends_at - st.paused_at : null);
      var upNext = revealedUpcoming(st);
      var where =
        st.phase === "wave"
          ? S.wave + " " + (w.index || "?") + (total ? " " + S.of + " " + total : "") + (w.category ? " \u2014 " + w.category : "")
          : st.phase === "rest"
            ? S.rest
            : S.leadIn;
      return {
        mod: "paused",
        kicker: S.paused + " \u00b7 " + where,
        title: S.pausedTitle,
        timer:
          st.phase === "wave"
            ? sub(S.pausedWave, { left: left })
            : sub(upNext ? S.pausedNext : S.pausedNextUnknown, { next: upNext, left: left }),
        text: S.pausedText,
      };
    }
    if (st.phase === "wave") return null;
    if (st.status === "idle" || (!st.phase && st.status !== "scheduled")) {
      return { mod: "idle", kicker: S.notStarted, title: S.emptyIdleTitle, timer: "", text: S.emptyIdleText };
    }
    if (st.status === "scheduled" || !st.phase) {
      return {
        mod: "scheduled",
        kicker: S.starting,
        title: S.emptySchedTitle,
        timer: st.start_at != null ? S.wave + " 1 " + S.opensIn + " " + fmt(until(st, st.start_at)) : "",
        text: S.emptySchedText,
      };
    }
    var up = revealedUpcoming(st);
    var draw = st.draw_at != null && !up ? until(st, st.draw_at) : 0;
    var nextIndex = st.phase === "rest" ? (w.index || 0) + 1 : w.index || 1;
    var kicker =
      st.phase === "rest"
        ? S.rest + " — " + S.wave + " " + nextIndex + (total ? " " + S.of + " " + total : "")
        : S.leadIn + " — " + S.wave + " 1" + (total ? " " + S.of + " " + total : "");
    return {
      mod: st.phase === "rest" ? "rest" : "lead_in",
      kicker: kicker,
      title: up ? cap(S.next) + ": " + up : draw > 0 ? cap(S.next) + ": " + S.undrawn : S.choosing,
      timer:
        (draw > 0 ? S.drawIn + " " + fmt(draw) + " \u00b7 " : "") + cap(S.opensIn) + " " + fmt(until(st, st.phase_ends_at)),
      text: st.phase === "rest" ? sub(S.emptyRestText, { k: w.index || "" }) : S.emptyLeadText,
    };
  }

  // True once the theme's ChallengeBoard (Alpine) has loaded an empty list; null if unknown.
  function boardIsEmpty(board) {
    var stack = board && board._x_dataStack;
    var data = stack && stack[0];
    if (!data || !data.loaded || !Array.isArray(data.challenges)) return null;
    return data.challenges.length === 0;
  }

  function renderEmpty(st) {
    if (!isChallengesPage()) return;
    var c = panelContent(st);
    var board = boardElement();
    // Hide the theme's own "no challenges" board under the panel (admins still get theirs).
    if (board) board.classList.toggle("sr-board-hidden", !!c && boardIsEmpty(board) === true);
    if (!c) {
      if (empty) {
        empty.remove();
        empty = null;
      }
      return;
    }
    if (!empty) {
      empty = el("section", "sr-empty");
      empty.setAttribute("aria-live", "polite");
      empty.innerHTML =
        '<div class="sr-empty__glyph" aria-hidden="true"></div>' +
        '<p class="sr-empty__kicker"></p>' +
        '<h2 class="sr-empty__title"></h2>' +
        '<p class="sr-empty__timer" role="timer"></p>' +
        '<p class="sr-empty__text"></p>' +
        '<p class="sr-empty__paused"></p>' +
        '<a class="sr-empty__link" href="' + ROOT + '/scoreboard"></a>';
      var board = boardElement();
      if (board && board.parentNode) {
        board.parentNode.insertBefore(empty, board);
      } else {
        var main = document.querySelector("main") || document.body;
        var container = main.querySelector(".container") || main;
        container.appendChild(empty);
      }
    }
    var cls = "sr-empty sr-empty--" + c.mod;
    if (empty.className !== cls) empty.className = cls;
    setText(empty.querySelector(".sr-empty__kicker"), c.kicker);
    setText(empty.querySelector(".sr-empty__title"), c.title);
    var t = empty.querySelector(".sr-empty__timer");
    setText(t, c.timer);
    t.hidden = !c.timer;
    setText(empty.querySelector(".sr-empty__text"), c.text);
    var p = empty.querySelector(".sr-empty__paused");
    setText(p, S.pausedNote);
    p.hidden = !paused(st) || c.mod === "paused";
    var a = empty.querySelector(".sr-empty__link");
    setText(a, S.scoreboard);
    a.hidden = !c.link;
  }

  // Refresh the board when the visible category set changes.
  function checkBoard(st) {
    var key = computeBoardKey(st);
    if (!isChallengesPage()) {
      boardKey = key;
      return;
    }
    if (boardKey === null) {
      boardKey = key;
      // The page may have been rendered just before the phase changed: reload once.
      var started = st.phase_started_at;
      var loadedAt = (window.performance && performance.timeOrigin) || Date.now();
      var guard = storageGet(RELOAD_GUARD);
      if (typeof started === "number" && started > loadedAt + offset + 250 && guard !== key) {
        storageSet(RELOAD_GUARD, key);
        requestBoardRefresh();
      } else {
        storageDel(RELOAD_GUARD);
      }
      return;
    }
    if (key !== boardKey) {
      boardKey = key;
      storageSet(RELOAD_GUARD, key);
      requestBoardRefresh();
    }
  }

  function requestBoardRefresh() {
    if (overlay && overlay.isOpen()) {
      reloadPending = true;
      return;
    }
    doReload();
  }

  function doReload() {
    if (reloading) return;
    reloading = true;
    reloadPending = false;
    // Drop the "#<challenge>-<id>" hash the board sets for an open challenge: after the
    // reload that challenge is usually hidden and the theme would try to reopen it.
    if (window.location.hash) {
      window.location.replace(window.location.pathname + window.location.search);
    } else {
      window.location.reload();
    }
  }

  /* --------------------------------------------------------------- pickers */
  /*
   * The overlay shell (timing, sync, focus, title/caption/close) lives here; the visual
   * that "picks" the category is a picker. Themes register their own:
   *
   *   (window.SpeedrunPickers = window.SpeedrunPickers || []).push({
   *     name: "dice",
   *     titles: { spinning: "Rolling for wave {n}", landed: "Up next" },   // optional
   *     showsResult: false,  // true: the picker shows the name itself; the shell's line is hidden
   *     minDurationMs: 0,    // optional: never spin shorter than this (the admin's spin length otherwise)
   *     create: function (ctx) { ...; return { frame: fn(p), land: fn(), destroy: fn() }; }
   *   });
   *
   * and choose one with <meta name="speedrun-picker" content="dice"> (or
   * window.SpeedrunConfig = {picker: "dice"}). Unknown or missing: "shuffle".
   * ctx: el, candidates, resultIndex, result, seed, startedAt, rand(seed) -> () => [0,1),
   *      ease(p), reducedMotion, durationMs, tick().
   * frame(p) must be a pure function of p (0..1): all clients render the same thing at the
   * same server time and late joiners jump in mid-spin. See README.md, "Theming the picker".
   */

  var DEFAULT_PICKER = "shuffle";
  var pickers = {};

  function registerPicker(def) {
    if (def && typeof def.name === "string" && typeof def.create === "function") {
      pickers[def.name] = def;
    }
  }

  var queued = window.SpeedrunPickers;
  window.SpeedrunPickers = {
    register: registerPicker,
    push: registerPicker, // so `(window.SpeedrunPickers || []).push(def)` works before and after load
    get: function (name) {
      return pickers[name] || null;
    },
    names: function () {
      return Object.keys(pickers);
    },
  };

  function pickerName() {
    var cfg = window.SpeedrunConfig;
    if (cfg && typeof cfg.picker === "string" && cfg.picker) return cfg.picker;
    var meta = document.querySelector('meta[name="speedrun-picker"]');
    return (meta && meta.getAttribute("content")) || DEFAULT_PICKER;
  }

  // mulberry32: small, fast, good enough for visuals; same seed -> same sequence everywhere.
  function seededRandom(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Strong impulse, long friction-like deceleration.
  function easeOut(p) {
    p = Math.min(1, Math.max(0, p));
    return 1 - Math.pow(1 - p, 3.4);
  }

  // Seeded order of the candidates, never the same name twice in a row, ending on the result.
  function drawSequence(ctx, length) {
    var rnd = ctx.rand(ctx.seed);
    var names = ctx.candidates;
    var seq = [];
    while (seq.length < length - 1) {
      var bag = names.slice();
      for (var i = bag.length - 1; i > 0; i--) {
        var j = Math.floor(rnd() * (i + 1));
        var tmp = bag[i];
        bag[i] = bag[j];
        bag[j] = tmp;
      }
      for (var k = 0; k < bag.length && seq.length < length - 1; k++) {
        if (names.length > 1 && seq.length && seq[seq.length - 1] === bag[k]) continue;
        seq.push(bag[k]);
      }
    }
    if (names.length > 1 && seq[seq.length - 1] === ctx.result) seq[seq.length - 1] = seq[seq.length - 2] || seq[0];
    if (names.length > 1 && seq[seq.length - 1] === ctx.result) {
      for (var m = 0; m < names.length; m++) {
        if (names[m] !== ctx.result) {
          seq[seq.length - 1] = names[m];
          break;
        }
      }
    }
    seq.push(ctx.result);
    return seq;
  }

  /* Built-in "shuffle" (the default): one big name cycling through the candidates in a
     seeded order, slowing down, then the result pops. Chips below list every candidate. */
  registerPicker({
    name: "shuffle",
    showsResult: true,
    create: function (ctx) {
      var steps = Math.max(12, Math.min(40, Math.round(ctx.durationMs / 160))) + ctx.candidates.length;
      var seq = drawSequence(ctx, steps);
      var root = el("div", "sr-shuffle");
      var stageBox = el("div", "sr-shuffle__window");
      var name = el("div", "sr-shuffle__name");
      stageBox.appendChild(name);
      var chips = el("ul", "sr-shuffle__chips");
      var chipNodes = {};
      ctx.candidates.forEach(function (c) {
        var li = el("li", "sr-shuffle__chip", c);
        chips.appendChild(li);
        chipNodes[c] = li;
      });
      root.appendChild(stageBox);
      root.appendChild(chips);
      ctx.el.appendChild(root);
      var shown = -1;
      function show(i) {
        if (i === shown) return;
        if (shown >= 0 && chipNodes[seq[shown]]) chipNodes[seq[shown]].classList.remove("sr-shuffle__chip--on");
        shown = i;
        name.textContent = seq[i];
        // Long names get a smaller size so the card keeps its height while names flip.
        name.classList.toggle("sr-shuffle__name--long", seq[i].length > 14);
        name.classList.toggle("sr-shuffle__name--xlong", seq[i].length > 26);
        if (chipNodes[seq[i]]) chipNodes[seq[i]].classList.add("sr-shuffle__chip--on");
      }
      return {
        frame: function (p) {
          var i = Math.min(seq.length - 1, Math.floor(ctx.ease(p) * (seq.length - 1)));
          if (ctx.reducedMotion) {
            // Still state: no name yet, so nothing reads like a result before the reveal.
            name.textContent = "?";
            return;
          }
          if (i !== shown && shown >= 0) ctx.tick();
          show(i);
        },
        land: function () {
          show(seq.length - 1);
          root.classList.add("sr-shuffle--landed");
          chipNodes[ctx.result].classList.add("sr-shuffle__chip--win");
        },
        destroy: function () {
          root.remove();
        },
      };
    },
  });

  /* Built-in "slot": a vertical reel behind a pay line; it spins down and stops on the
     result. Positions are in item heights (CSS --sr-slot-item-h), so no measuring. */
  registerPicker({
    name: "slot",
    showsResult: true,
    titles: { spinning: "Spinning the reel for wave {n}" },
    create: function (ctx) {
      var loops = Math.max(3, Math.min(8, Math.round(ctx.durationMs / 1200)));
      var seq = drawSequence(ctx, loops * Math.max(ctx.candidates.length, 4) + 1);
      var last = seq.length - 1;
      var root = el("div", "sr-slot");
      var windowEl = el("div", "sr-slot__window");
      var reel = el("ol", "sr-slot__reel");
      seq.forEach(function (c) {
        reel.appendChild(el("li", "sr-slot__item", c));
      });
      // One more name under the result so the window is never empty below the pay line.
      if (ctx.candidates.length > 1) {
        reel.appendChild(el("li", "sr-slot__item", ctx.candidates[(ctx.resultIndex + 1) % ctx.candidates.length]));
      }
      windowEl.appendChild(reel);
      windowEl.appendChild(el("div", "sr-slot__payline"));
      root.appendChild(windowEl);
      ctx.el.appendChild(root);
      var items = reel.children;
      var lastIndex = -1;
      // pos = index of the item on the pay line (the middle of three visible rows)
      function place(pos) {
        reel.style.setProperty("--sr-slot-pos", pos.toFixed(4));
        var i = Math.round(pos);
        if (i !== lastIndex && lastIndex >= 0 && !ctx.reducedMotion) ctx.tick();
        lastIndex = i;
      }
      return {
        frame: function (p) {
          place(ctx.reducedMotion ? 0 : ctx.ease(p) * last);
        },
        land: function () {
          place(last);
          root.classList.add("sr-slot--landed");
          items[last].classList.add("sr-slot__item--win");
        },
        destroy: function () {
          root.remove();
        },
      };
    },
  });

  if (Array.isArray(queued)) queued.forEach(registerPicker);

  /* ---------------------------------------------------------------- overlay */

  function updateOverlay() {
    var st = state;
    var spin = st.spin;
    var relevant =
      spin &&
      spin.category &&
      Array.isArray(spin.candidates) &&
      spin.candidates.length > 0 &&
      (st.phase === "lead_in" || st.phase === "rest") &&
      st.status !== "ended";

    if (overlay && overlay.isOpen()) {
      if (relevant && overlay.key !== spinKey(spin)) {
        // A forced category replaced the revealed one: draw again.
        overlay.destroy();
      } else {
        if (!relevant && overlay.landed()) overlay.close();
        return;
      }
    }
    if (!relevant || !overlayAllowed()) return;
    if (storageGet(spinKey(spin))) return;
    if (overlay && overlay.key === spinKey(spin)) return; // closed already in this page
    overlay = createOverlay(spin, st);
  }

  // No full-screen overlay over sign-in style forms: someone typing a password keeps their focus.
  function overlayAllowed() {
    var path = window.location.pathname.slice(ROOT.length);
    return !/^\/(login|register|reset_password|confirm|setup|oauth|redirect|teams\/(new|join))(\/|$)/.test(path);
  }

  // Instantiate a picker; a theme picker that throws falls back to the default.
  function startPicker(def, ctx) {
    try {
      var p = def.create(ctx);
      if (p && typeof p.frame === "function" && typeof p.land === "function") return p;
      throw new Error("create() must return {frame, land, destroy}");
    } catch (e) {
      if (window.console) console.error("speedrun picker '" + def.name + "' failed:", e);
      ctx.el.textContent = "";
      if (def.name === DEFAULT_PICKER) throw e;
      return startPicker(pickers[DEFAULT_PICKER], ctx);
    }
  }

  function createOverlay(spin, st) {
    var candidates = spin.candidates.map(String);
    if (candidates.indexOf(String(spin.category)) === -1) candidates.push(String(spin.category));
    var key = spinKey(spin);
    var def = pickers[pickerName()] || pickers[DEFAULT_PICKER];
    var duration = spinDuration(spin);
    var start = spin.started_at;
    var end = start + duration;
    var titles = def.titles || {};

    var w = st.wave || {};
    var waveNo = st.phase === "rest" ? (w.index || 0) + 1 : w.index || 1;
    var total = waveTotal(st);

    /* --- shell --- */
    var root = el(
      "div",
      "sr-pick sr-pick--" + def.name.replace(/[^a-z0-9_-]/gi, "") + (def.showsResult ? " sr-pick--own-result" : ""),
    );
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-labelledby", "sr-pick-title");
    root.setAttribute("aria-describedby", "sr-pick-result");
    root.tabIndex = -1;
    root.innerHTML =
      '<div class="sr-pick__backdrop"></div>' +
      '<div class="sr-pick__stage">' +
      '<p class="sr-pick__kicker"></p>' +
      '<h2 class="sr-pick__title" id="sr-pick-title"></h2>' +
      '<div class="sr-pick__picker" aria-hidden="true"></div>' +
      '<p class="sr-pick__result" id="sr-pick-result" aria-live="polite"></p>' +
      '<p class="sr-pick__caption"></p>' +
      '<button type="button" class="sr-pick__close"></button>' +
      "</div>";
    root.querySelector(".sr-pick__kicker").textContent = S.wave + " " + waveNo + (total ? " " + S.of + " " + total : "");
    var titleEl = root.querySelector(".sr-pick__title");
    var resultEl = root.querySelector(".sr-pick__result");
    var captionEl = root.querySelector(".sr-pick__caption");
    var closeBtn = root.querySelector(".sr-pick__close");
    closeBtn.textContent = S.close;
    closeBtn.hidden = true;

    var open = true;
    var isLanded = false;
    var raf = 0;
    var holdTimer = 0;
    var lastTickAt = 0;
    var previousFocus = document.activeElement;
    var late = now() >= end;

    if (reducedMotion) root.classList.add("sr-pick--still");
    if (late) root.classList.add("sr-pick--late");
    document.body.appendChild(root);
    document.documentElement.classList.add("sr-pick-open");
    try {
      root.focus({ preventScroll: true });
    } catch (e) {
      root.focus();
    }

    var ctx = {
      el: root.querySelector(".sr-pick__picker"),
      candidates: candidates,
      resultIndex: candidates.indexOf(String(spin.category)),
      result: String(spin.category),
      seed: hashStr(start + ":" + spin.category),
      startedAt: start,
      rand: seededRandom,
      ease: easeOut,
      reducedMotion: reducedMotion,
      durationMs: duration,
      tick: function () {
        var t = Date.now();
        if (isLanded || t - lastTickAt < 40) return;
        lastTickAt = t;
        emit("speedrun:tick", { spin: spin });
      },
    };
    var picker = startPicker(def, ctx);

    function progressAt(t) {
      return duration <= 0 ? 1 : Math.min(1, Math.max(0, (t - start) / duration));
    }

    function frame() {
      raf = 0;
      if (!open) return;
      var t = now();
      if (t >= end) {
        land(false);
        return;
      }
      if (!reducedMotion) picker.frame(progressAt(t));
      raf = requestAnimationFrame(frame);
    }

    function land(isLate) {
      if (isLanded) return;
      isLanded = true;
      try {
        picker.land();
      } catch (e) {
        if (window.console) console.error(e);
      }
      root.classList.add("sr-pick--landed");
      titleEl.textContent = sub(titles.landed || S.landedOn, { n: waveNo });
      resultEl.textContent = spin.category;
      closeBtn.hidden = false;
      storageSet(key, "1");
      tick();
      try {
        closeBtn.focus({ preventScroll: true });
      } catch (e) {
        closeBtn.focus();
      }
      emit("speedrun:landed", {
        spin: spin,
        state: state,
        late: !!isLate,
        picker: def.name,
        startedAt: start,
        durationMs: duration,
      });
      holdTimer = setTimeout(close, isLate ? LATE_HOLD_MS : LANDED_HOLD_MS);
    }

    function tick() {
      if (!open || !isLanded || !state) return;
      var st2 = state;
      if (st2.phase === "lead_in" || st2.phase === "rest") {
        captionEl.textContent =
          cap(S.next) + ": " + spin.category + " — " + S.opensIn + " " + fmt(until(st2, st2.phase_ends_at));
      } else {
        captionEl.textContent = cap(S.next) + ": " + spin.category;
      }
    }

    function onKey(e) {
      if (e.key === "Escape" && isLanded) {
        e.preventDefault();
        close();
      } else if (e.key === "Tab") {
        // The close button is the only control; keep focus inside the dialog.
        e.preventDefault();
        (closeBtn.hidden ? root : closeBtn).focus();
      }
    }

    function teardownPicker() {
      try {
        if (picker && typeof picker.destroy === "function") picker.destroy();
      } catch (e) {}
    }

    function close() {
      if (!open) return;
      open = false;
      if (isLanded) storageSet(key, "1");
      clearTimeout(holdTimer);
      cancelAnimationFrame(raf);
      document.removeEventListener("keydown", onKey, true);
      root.classList.add("sr-pick--closing");
      document.documentElement.classList.remove("sr-pick-open");
      var removeNow = function () {
        teardownPicker();
        root.remove();
      };
      if (reducedMotion) removeNow();
      else setTimeout(removeNow, 260);
      if (previousFocus && typeof previousFocus.focus === "function" && document.contains(previousFocus)) {
        try {
          previousFocus.focus({ preventScroll: true });
        } catch (e) {}
      }
      if (reloadPending) doReload();
    }

    function destroy() {
      open = false;
      clearTimeout(holdTimer);
      cancelAnimationFrame(raf);
      document.removeEventListener("keydown", onKey, true);
      document.documentElement.classList.remove("sr-pick-open");
      teardownPicker();
      root.remove();
    }

    closeBtn.addEventListener("click", close);
    root.querySelector(".sr-pick__backdrop").addEventListener("click", function () {
      if (isLanded) close();
    });
    document.addEventListener("keydown", onKey, true);

    if (late) {
      land(true);
    } else {
      titleEl.textContent = sub(titles.spinning || S.spinFor, { n: waveNo });
      resultEl.textContent = reducedMotion ? S.choosing : "";
      // Reduced motion: one still frame, then the reveal at the landing time.
      picker.frame(reducedMotion ? 0 : progressAt(now()));
      emit("speedrun:spin", { spin: spin, state: st, picker: def.name, startedAt: start, durationMs: duration });
      raf = requestAnimationFrame(frame);
      // rAF is throttled in background tabs; make sure the landing still happens on time.
      setTimeout(function () {
        if (open && !isLanded) frame();
      }, Math.max(0, end - now()) + 50);
    }

    return {
      key: key,
      isOpen: function () {
        return open;
      },
      landed: function () {
        return isLanded;
      },
      tick: tick,
      close: close,
      destroy: destroy,
    };
  }

  /* ------------------------------------------------------------------ boot */

  function boot() {
    fetchState();
    hookSSE(0);
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) fetchState();
    });
  }

  window.Speedrun = {
    _loaded: true,
    get state() {
      return state;
    },
    now: now,
    refresh: fetchState,
    strings: S,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
