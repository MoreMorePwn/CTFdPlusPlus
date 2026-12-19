/*
 * NCW site theme: "The dig", the scoreboard as a mine in cross-section.
 *
 * One shaft per account, deeper = more points. Every solve is a gem set in the
 * shaft wall at the depth it was found: coloured by category, a diamond for the
 * first solve of a challenge, a gold nugget for a bonus award. When a new solve
 * shows up the miner swings the pickaxe, the rock cracks, and a slot-machine style
 * win screen takes over the pit (see "win screen" below) before the gem flies up
 * to the score and the shaft gets deeper.
 *
 * Data: GET /api/v1/scoreboard/top/<n>, polled. New solves are found by comparing
 * each poll with the last one, so whatever the API hides (a frozen scoreboard,
 * hidden accounts) never shows up here either.
 *
 * Options, set before this script loads: window.CAVE_MINE = { lanes, poll, fetch, music }
 *   lanes  shafts shown (default 10)
 *   poll   milliseconds between polls (default 15000)
 *   fetch  accounts requested, 1-50 (default 50). First bloods are worked out
 *          from these accounts only, so they are exact up to 50 accounts.
 *
 * Without GSAP, with prefers-reduced-motion or in "Simplified" mode the mine
 * still updates; it just jumps to the new state.
 *
 * Scoreboard freeze (data-freeze and each poll's "freeze": the admin's freeze time): from that moment the mine is
 * a still picture for everyone, admins included. No win screens, sounds, count-ups,
 * sparkles or dig-in, and no idle motion (css: .cv-mine--frozen); "Live" turns to
 * "Frozen". It still repaints whatever the API returns, which is frozen as well.
 */
(function () {
  "use strict";

  const el = document.getElementById("cv-mine");
  if (!el) return;

  const cfg = Object.assign({ lanes: 10, poll: 15000, fetch: 50, music: 0.4 }, window.CAVE_MINE || {});
  cfg.music = Math.max(0, Math.min(1, Number(cfg.music) || 0));
  cfg.lanes = Math.max(1, Math.min(24, Number(cfg.lanes) || 10));
  cfg.fetch = Math.max(cfg.lanes, Math.min(50, Number(cfg.fetch) || 50));
  cfg.poll = Math.max(3000, Number(cfg.poll) || 15000);

  const root = document.documentElement;
  const init = window.init || {};
  const assets = window.CAVE_ASSETS || "/themes/ncwsite/static/";
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  const gsap = () => window.gsap;
  const still = () => !gsap() || reduce.matches || root.classList.contains("cv-simple");
  // Frozen: now (server time, from the Date header of each poll, so a visitor's wrong
  // clock does not matter) is past the freeze. The freeze time comes with the page and
  // again with every poll, so one set, moved or cleared later is picked up within a poll.
  // quiet(): nothing may move.
  let freezeAt = (Number(el.dataset.freeze) || 0) * 1000;
  let skew = 0;
  const frozen = () => freezeAt > 0 && Date.now() + skew >= freezeAt;
  const quiet = () => still() || frozen();
  const sound = (name, opts) => { const c = window.CAVE; if (c && c.sound) c.sound.play(name, opts); };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const rand = (a, b) => a + Math.random() * (b - a);
  const me = Number(init.userMode === "teams" ? init.teamId : init.userId) || null;

  let T = {};
  try { T = JSON.parse(el.dataset.strings || "{}"); } catch (e) { T = {}; }
  const say = (key, fallback) => T[key] || fallback;

  const pit = el.querySelector(".cv-mine__pit");
  const lanesEl = el.querySelector(".cv-mine__lanes");
  const rulerEl = el.querySelector(".cv-mine__ruler");
  const legendEl = el.querySelector(".cv-mine__legend");
  const stageEl = el.querySelector(".cv-mine__stage");
  const scrollEl = el.querySelector(".cv-mine__scroll");

  /* ---------------------------------------------------------------- sound --- */
  // The theme's sound is off until the visitor turns it on, and the navbar control is a
  // menu. This switch in the mine's header does it in one click, which is also the click
  // browsers require before a page may play audio.
  const soundBtn = el.querySelector(".cv-mine__sound");
  function paintSound() {
    const S = window.CAVE && window.CAVE.sound;
    if (!soundBtn || !S) return;
    const on = S.audible();
    soundBtn.setAttribute("aria-pressed", String(on));
    soundBtn.title = say("sound_hint", "Turn win-screen sounds on or off");
    soundBtn.querySelector("span").textContent = on ? say("sound_on", "Sound on") : say("sound_off", "Sound off");
    soundBtn.querySelector("i").className = "fas " + (on ? "fa-volume-high" : "fa-volume-xmark");
  }
  if (soundBtn) {
    soundBtn.addEventListener("click", () => {
      const S = window.CAVE && window.CAVE.sound;
      if (!S) return;
      const on = !S.audible();
      if (on && S.volume === 0) S.setVolume(60);
      S.setOn(on);
      if (on) S.play("win_total"); // so the click is heard to have worked
    });
    window.addEventListener("cave:sound", paintSound);
    document.addEventListener("DOMContentLoaded", paintSound);
    paintSound();
  }

  /* ----------------------------------------------------------------- gems --- */
  const OUT = 'stroke="#1b110b" stroke-width="1.1" stroke-linejoin="round"';
  const SHAPES = {
    hex: `<path fill="currentColor" ${OUT} d="M12 1.5 21 6.8v10.4L12 22.5 3 17.2V6.8z"/><path fill="#fff" opacity=".4" d="M12 1.5 21 6.8 12 12 3 6.8z"/><path opacity=".25" d="M21 6.8v10.4L12 22.5V12z"/><path fill="#fff" opacity=".9" d="m7 6.6 3-1.7-1 2.6z"/>`,
    step: `<path fill="currentColor" ${OUT} d="M7 2h10l5 5v10l-5 5H7l-5-5V7z"/><path fill="#fff" opacity=".34" d="M7 2h10l5 5-4 1.5L15.5 6h-7L6 8.5 2 7z"/><path fill="#fff" opacity=".2" d="M8.5 6h7L18 8.5v7L15.5 18h-7L6 15.5v-7z"/><path opacity=".25" d="m2 17 5 5h10l5-5-4-1.5-2.5 2.5h-7L6 15.5z"/><path fill="#fff" opacity=".9" d="m8.6 7.4 2.6-.2-2.4 2.3z"/>`,
    round: `<circle fill="currentColor" ${OUT} cx="12" cy="12" r="10.4"/><path fill="#fff" opacity=".36" d="M12 1.6A10.4 10.4 0 0 0 1.6 12H12z"/><path opacity=".24" d="M12 22.4A10.4 10.4 0 0 0 22.4 12H12z"/><circle fill="#fff" opacity=".2" cx="12" cy="12" r="5.6"/><path fill="#fff" opacity=".9" d="m6.6 6.9 2.9-1.4-1.2 2.7z"/>`,
    kite: `<path fill="currentColor" ${OUT} d="M12 1 21 10 12 23 3 10z"/><path fill="#fff" opacity=".42" d="M12 1 3 10h9z"/><path fill="#fff" opacity=".14" d="M12 1l9 9h-9z"/><path opacity=".26" d="M21 10 12 23V10z"/><path fill="#fff" opacity=".9" d="m8 7.6 2.5-2.4v2.6z"/>`,
    trillion: `<path fill="currentColor" ${OUT} d="M12 2 22.5 20.5h-21z"/><path fill="#fff" opacity=".36" d="M12 2v12L1.5 20.5z"/><path opacity=".12" d="M12 2l10.5 18.5L12 14z"/><path opacity=".3" d="M1.5 20.5 12 14l10.5 6.5z"/><path fill="#fff" opacity=".9" d="m9.6 9.2 1.6-2.8.2 3.2z"/>`,
    drop: `<path fill="currentColor" ${OUT} d="M12 1.5S4 11 4 15.5a8 8 0 0 0 16 0C20 11 12 1.5 12 1.5z"/><path fill="#fff" opacity=".36" d="M12 1.5S4 11 4 15.5c0 1 .2 2 .5 2.9L12 12z"/><path opacity=".22" d="m12 12 7.5 6.4c.3-.9.5-1.9.5-2.9C20 11 12 1.5 12 1.5z"/><ellipse fill="#fff" opacity=".9" cx="8.6" cy="13" rx="1.1" ry="2" transform="rotate(24 8.6 13)"/>`,
    cushion: `<rect fill="currentColor" ${OUT} x="2.5" y="2.5" width="19" height="19" rx="4.5"/><path fill="#fff" opacity=".36" d="M2.5 7A4.5 4.5 0 0 1 7 2.5h10A4.5 4.5 0 0 1 21.5 7L16 9H8z"/><path opacity=".26" d="M2.5 17A4.5 4.5 0 0 0 7 21.5h10a4.5 4.5 0 0 0 4.5-4.5L16 15H8z"/><rect fill="#fff" opacity=".2" x="8" y="9" width="8" height="6" rx="1"/><path fill="#fff" opacity=".9" d="m6 6.6 3-1-1.8 2.3z"/>`,
    marquise: `<path fill="currentColor" ${OUT} d="M12 1c6 5 8 8 8 11s-2 6-8 11C6 18 4 15 4 12s2-6 8-11z"/><path fill="#fff" opacity=".38" d="M12 1C6 6 4 9 4 12h8z"/><path opacity=".25" d="M20 12c0 3-2 6-8 11V12z"/><path fill="#fff" opacity=".9" d="m8.4 8.6 2.2-2.8.1 3z"/>`,
    diamond: `<path fill="currentColor" ${OUT} d="M6.5 3h11L23 9.5 12 22 1 9.5z"/><path fill="#fff" opacity=".75" d="M6.5 3h11L15 9.5H9z"/><path fill="#fff" opacity=".35" d="M6.5 3 9 9.5H1z"/><path opacity=".12" d="M17.5 3 23 9.5h-8z"/><path fill="#fff" opacity=".2" d="M1 9.5h8L12 22z"/><path fill="#fff" opacity=".55" d="M9 9.5h6L12 22z"/><path opacity=".2" d="M15 9.5h8L12 22z"/>`,
    nugget: `<path fill="currentColor" ${OUT} d="M5 9c1-4 5-6.5 8.5-5.5S16.5 6 19 7s4.5 5 2.5 8.5-6 5.5-10.5 5.5-7.5-2-8.5-5S4 11.5 5 9z"/><path fill="#fff" opacity=".5" d="M7 9.5c.8-2.5 3-4 5.5-3.8-2 .8-3.6 2.6-4 5z"/><path opacity=".22" d="M21.5 15.5C19.5 19 15.5 21 11 21c-3 0-5.6-.9-7.2-2.4C7 20 14 20 18 15z"/><circle fill="#fff" opacity=".8" cx="15.5" cy="10" r="1.1"/>`,
  };
  // Category gems. A category keeps the same gem for everyone: see gemFor().
  const GEMS = [
    { key: "ruby", shape: "hex", color: "#f0475a" },
    { key: "emerald", shape: "step", color: "#35c383" },
    { key: "sapphire", shape: "round", color: "#4a8dff" },
    { key: "amethyst", shape: "kite", color: "#a770ff" },
    { key: "topaz", shape: "trillion", color: "#ff9a2e" },
    { key: "aquamarine", shape: "drop", color: "#3fd3c9" },
    { key: "rose", shape: "cushion", color: "#ff78b2" },
    { key: "peridot", shape: "marquise", color: "#b5dc4a" },
  ];
  const DIAMOND = { key: "diamond", shape: "diamond", color: "#bff3ff" };
  const NUGGET = { key: "nugget", shape: "nugget", color: "#ffc93c" };
  const PLAIN = { key: "quartz", shape: "hex", color: "#d9d2c4" }; // solve with no visible category

  function gemSvg(gem, extra) {
    return `<svg class="cv-gem cv-gem--${gem.key}${extra ? " " + extra : ""}" viewBox="0 0 24 24" style="color:${gem.color}" aria-hidden="true" focusable="false">${SHAPES[gem.shape]}</svg>`;
  }
  function gemNode(gem, extra) {
    const t = document.createElement("template");
    t.innerHTML = gemSvg(gem, extra);
    return t.content.firstChild;
  }
  function hash(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }

  /* ---------------------------------------------------------------- model --- */
  // A "nice" ceiling for the depth scale: 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8 x 10^n.
  function niceCeil(x) {
    const pow = Math.pow(10, Math.floor(Math.log10(x)));
    const m = x / pow;
    const step = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(s => s >= m - 1e-9);
    return step * pow;
  }
  function scaleFor(top, prev) {
    const want = niceCeil(Math.max(top * 1.04, 100));
    // Keep the ruler steady: only rescale when the leader no longer fits or the scale is far too big.
    if (prev && top <= prev && top >= prev * 0.4) return prev;
    return want;
  }

  // The API's {"1": {...}, "2": {...}} -> everything the view needs.
  function build(data, bracket, prevScale) {
    const all = Object.keys(data || {}).map(k => Object.assign({ place: Number(k) }, data[k])).sort((a, b) => a.place - b.place);

    // First solve of each challenge and first appearance of each category, across every account fetched.
    const first = new Map();
    const seenCat = new Map();
    all.forEach(row => (row.solves || []).forEach(s => {
      if (s.challenge_id == null) return;
      const t = Date.parse(s.date) || 0;
      const f = first.get(s.challenge_id);
      if (!f || t < f.t) first.set(s.challenge_id, { t, id: row.id });
      if (s.category && (!seenCat.has(s.category) || t < seenCat.get(s.category))) seenCat.set(s.category, t);
    }));

    // Gems are handed out in the order categories first appeared, starting from a hash of
    // the name, so a category keeps its gem as the event goes on.
    const gems = new Map();
    const taken = new Set();
    Array.from(seenCat.entries())
      .sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1))
      .forEach(([cat]) => {
        let i = hash(cat) % GEMS.length;
        for (let n = 0; n < GEMS.length && taken.has(i); n++) i = (i + 1) % GEMS.length;
        taken.add(i);
        gems.set(cat, GEMS[i]);
      });

    let hasNugget = false;
    const rows = all.map(row => {
      const items = [];
      (row.solves || []).forEach(s => {
        const t = Date.parse(s.date) || 0;
        const value = Number(s.value) || 0;
        if (s.challenge_id == null) {
          if (value <= 0) return; // hint costs and penalties leave no gem
          hasNugget = true;
          items.push({ key: "a:" + s.date + ":" + value, gem: NUGGET, value, t, bonus: true });
        } else {
          const blood = first.get(s.challenge_id).id === row.id;
          items.push({
            key: "c:" + s.challenge_id, gem: blood ? DIAMOND : (gems.get(s.category) || PLAIN),
            value, t, blood, category: s.category || null, challenge: s.challenge_name || null,
          });
        }
      });
      items.sort((a, b) => a.t - b.t);
      const total = items.reduce((sum, it) => sum + Math.max(it.value, 0), 0);
      let run = 0;
      items.forEach((it, i) => {
        run += Math.max(it.value, 0);
        it.f = total > 0 ? run / total : (i + 1) / items.length;
      });
      return { id: row.id, name: row.name, url: row.account_url, score: Number(row.score) || 0, bracket: row.bracket_id, items };
    });

    const shown = rows.filter(r => (bracket ? r.bracket == bracket : true)).slice(0, cfg.lanes);
    const top = shown.reduce((m, r) => Math.max(m, r.score), 0);
    const maxValue = rows.reduce((m, r) => r.items.reduce((n, it) => (it.bonus ? n : Math.max(n, it.value)), m), 0);
    return { rows, shown, gems, hasNugget, maxValue, scale: scaleFor(top, prevScale) };
  }

  /* ----------------------------------------------------------------- view --- */
  const lanes = new Map(); // account id -> lane parts
  const PICK = '<svg class="cv-lane__pick" viewBox="0 0 28 28" aria-hidden="true" focusable="false"><path d="M5 25 19 9" stroke="#1b110b" stroke-width="4.6" stroke-linecap="round"/><path d="M5 25 19 9" stroke="#b98a52" stroke-width="2.6" stroke-linecap="round"/><path d="M9 4c6-2 12 0 16 5 1.6 2 2 4 1.5 6-2-4.5-5-7-9-8.5-3-1-5.5-1.2-8.5-.5z" fill="#cfd6dc" stroke="#1b110b" stroke-width="1.3" stroke-linejoin="round"/><path d="M11 4.6c5-1 9.5.6 12.5 4" fill="none" stroke="#fff" stroke-width=".9" opacity=".8" stroke-linecap="round"/></svg>';

  function makeLane(row) {
    const node = document.createElement("div");
    node.className = "cv-lane";
    const dog = row.id % 2 === 0;
    node.innerHTML =
      '<div class="cv-lane__head">' +
        '<span class="cv-lane__you"></span>' +
        '<span class="cv-lane__rank"><img alt=""><span></span></span>' +
        '<a class="cv-lane__name" tabindex="-1"></a>' +
        '<span class="cv-lane__score"></span>' +
      "</div>" +
      '<div class="cv-lane__dig">' +
        '<div class="cv-lane__hole"></div>' +
        '<div class="cv-lane__beam"></div>' +
        '<div class="cv-lane__gems"></div>' +
        '<div class="cv-lane__miner">' +
          '<img class="cv-lane__sprite" alt="" src="' + assets + "img/mine/miner-" + (dog ? "dog" : "explorer") + '.webp">' +
          PICK +
          '<i class="cv-lane__ore" data-crack="0"></i>' +
        "</div>" +
      "</div>";
    const lane = {
      id: row.id, node,
      rank: node.querySelector(".cv-lane__rank span"),
      chest: node.querySelector(".cv-lane__rank img"),
      name: node.querySelector(".cv-lane__name"),
      score: node.querySelector(".cv-lane__score"),
      dig: node.querySelector(".cv-lane__dig"),
      gems: node.querySelector(".cv-lane__gems"),
      miner: node.querySelector(".cv-lane__miner"),
      sprite: node.querySelector(".cv-lane__sprite"),
      pick: node.querySelector(".cv-lane__pick"),
      ore: node.querySelector(".cv-lane__ore"),
      shownScore: null, keys: new Set(),
    };
    node.querySelector(".cv-lane__you").textContent = say("you", "You");
    if (me && row.id === me) node.classList.add("is-me");
    lanesEl.appendChild(node);
    lanes.set(row.id, lane);
    return lane;
  }

  function setScore(lane, score, animate) {
    const from = lane.shownScore;
    lane.shownScore = score;
    if (lane.tween) { lane.tween.kill(); lane.tween = null; }
    if (!animate || from == null || from === score || quiet()) { lane.score.textContent = String(score); return; }
    const box = { v: from };
    lane.tween = gsap().to(box, { v: score, duration: 0.9, ease: "power2.out", onUpdate: () => { lane.score.textContent = String(Math.round(box.v)); } });
  }

  // Bring one lane to its state in `model`. `fresh`: keys of gems that should sparkle in.
  function paintLane(lane, row, index, model, opts) {
    const o = opts || {};
    const rank = index + 1;
    lane.node.style.setProperty("--i", index);
    lane.node.style.setProperty("--d", Math.max(0, Math.min(1, row.score / model.scale)).toFixed(4));
    lane.node.dataset.rank = String(rank);
    lane.rank.textContent = String(rank);
    if (rank <= 3) lane.chest.src = assets + "img/scenes/chest-" + rank + ".webp";
    lane.name.textContent = row.name;
    lane.name.title = row.name;
    if (row.url) lane.name.href = row.url;
    setScore(lane, row.score, o.count);

    // Gems: rebuilt only when the set changed, so their entrance animation does not replay.
    const keys = row.items.map(it => it.key + "|" + it.gem.key).join(",");
    if (keys !== lane.gemKeys) {
      const before = lane.keys;
      lane.gemKeys = keys;
      lane.keys = new Set(row.items.map(it => it.key));
      lane.gems.textContent = "";
      row.items.slice(-80).forEach(it => {
        const g = gemNode(it.gem);
        g.style.setProperty("--f", it.f.toFixed(4));
        if (o.sparkle && (o.sparkle === "all" || !before.has(it.key))) {
          g.classList.add("is-new");
          // Wait for the shaft to reach the gem: the intro digs lane by lane, a live solve takes one dig.
          g.style.setProperty("--in", (o.sparkle === "all" ? 0.5 + index * 0.06 + it.f * 0.7 : 0.8).toFixed(2) + "s");
        }
        lane.gems.appendChild(g);
      });
    } else {
      Array.from(lane.gems.children).forEach((g, i) => {
        const it = row.items.slice(-80)[i];
        if (it) g.style.setProperty("--f", it.f.toFixed(4));
      });
    }
  }

  function paintRuler(scale) {
    if (rulerEl.dataset.scale === String(scale)) return;
    rulerEl.dataset.scale = String(scale);
    rulerEl.textContent = "";
    [0.25, 0.5, 0.75, 1].forEach(f => {
      const tick = document.createElement("div");
      tick.className = "cv-mine__tick";
      tick.style.setProperty("--f", f);
      const label = document.createElement("span");
      label.textContent = Math.round(scale * f).toLocaleString();
      tick.appendChild(label);
      rulerEl.appendChild(tick);
    });
  }

  function paintLegend(model) {
    const parts = Array.from(model.gems.entries()).map(([cat, gem]) => [gem, cat]);
    parts.push([DIAMOND, say("first_blood", "First blood")]);
    if (model.hasNugget) parts.push([NUGGET, say("bonus", "Bonus")]);
    const sig = parts.map(p => p[0].key + ":" + p[1]).join("|");
    if (legendEl.dataset.sig === sig) return;
    legendEl.dataset.sig = sig;
    legendEl.textContent = "";
    parts.forEach(([gem, label]) => {
      const li = document.createElement("li");
      li.appendChild(gemNode(gem));
      li.appendChild(document.createTextNode(label));
      legendEl.appendChild(li);
    });
  }

  // Bring the whole mine to `model`. opts.intro: dig down from the surface.
  function paint(model, opts) {
    const o = opts || {};
    const n = model.shown.length;
    el.hidden = n === 0;
    if (!n) return;
    const cols = Math.max(n, Math.min(cfg.lanes, 5));
    pit.style.setProperty("--lanes", cols);
    pit.style.setProperty("--pad", ((cols - n) / 2).toFixed(2));
    paintRuler(model.scale);
    paintLegend(model);

    const keep = new Set(model.shown.map(r => r.id));
    lanes.forEach((lane, id) => {
      if (keep.has(id)) return;
      lanes.delete(id);
      lane.node.classList.add("is-leaving");
      setTimeout(() => lane.node.remove(), 450);
    });

    const intro = o.intro && !quiet();
    model.shown.forEach((row, index) => {
      const made = !lanes.has(row.id);
      const lane = lanes.get(row.id) || makeLane(row);
      if (made && intro) {
        // Start at the surface, then let the CSS transition dig down, one lane after another.
        lane.node.style.setProperty("--i", index);
        lane.node.style.setProperty("--d", 0);
        lane.node.style.setProperty("--delay", (0.15 + index * 0.07).toFixed(2) + "s");
        void lane.node.offsetHeight;
        setTimeout(() => lane.node.style.removeProperty("--delay"), 2600);
      }
      paintLane(lane, row, index, model, { count: o.count, sparkle: intro ? "all" : (o.sparkle && !made ? "new" : null) });
    });
  }

  /* ----------------------------------------------------------- win screen --- */
  // The slot-machine moment. When the rock cracks, the whole page is taken over by a
  // win screen: a flash, spinning rays, the tier slammed in letter by letter, the team,
  // the gem, the points rolling up, and a fountain of gems and coins. Bigger finds
  // run longer and throw more; a first blood adds chasing marquee bulbs.
  //   swings: pickaxe hits before the rock cracks (they speed up); hold: seconds the win
  //   screen stays; bits: things thrown; shake: px; roll: seconds the points roll; pops:
  //   fireworks; booms: explosions; bolts: lightning strikes; fire: height of the wall of
  //   flames (0 none, 1 full); embers: sparks rising from it; bell: the alarm bell rings;
  //   after: jingles chained once the points land
  //   bills: banknotes in the money rain; voice: the announcer calls it (win_voice)
  // Explosions, lightning and fire bring win_boom, win_thunder and win_fire with them,
  // the money rain win_cash.
  // Sound is laid on thick, slot-machine style. Build-up: dig on every swing, rising in
  // pitch, pebbles after each, win_riser under the last swings, win_crack as the rock
  // splits. Win screen: win_slam, the backing music or (without it) the tier's jingle
  // (win_nice ... win_blood), win_letter for every letter, win_tick rising while the
  // points roll, win_bell ringing, win_coins without a break, win_sparkle, win_pop with
  // every firework, then win_total, a second slam and the "after" jingles when the
  // points land. win_out as it leaves, win_bank as the gem reaches the score, and a few
  // last hits as the shaft digs deeper.
  const TIERS = {
    nice: { swings: 6, hold: 3.6, bits: 60, shake: 6, roll: 1.3, pops: 3, booms: 2, bolts: 0, fire: 0, embers: 14, after: [] },
    bonus: { swings: 6, hold: 3.6, bits: 60, shake: 6, roll: 1.3, pops: 3, booms: 2, bolts: 0, fire: 0, embers: 14, after: [] },
    big: { swings: 7, hold: 4.8, bits: 100, shake: 9, roll: 1.9, pops: 7, booms: 5, bolts: 2, fire: 0.5, embers: 40, after: ["win_bonus"] },
    mega: { swings: 8, hold: 6.0, bits: 150, shake: 12, roll: 2.6, pops: 12, booms: 9, bolts: 5, fire: 0.8, embers: 90, bell: true, after: ["win_big", "win_nice"] },
    blood: { swings: 10, hold: 9.0, bits: 260, shake: 16, roll: 3.8, pops: 24, booms: 18, bolts: 10, fire: 1, embers: 130, bills: 150, voice: true, bell: true, bulbs: true, after: ["win_mega", "win_big", "win_bonus"] },
  };
  function tierOf(item, model) {
    if (item.blood) return "blood";
    if (item.bonus) return "bonus";
    const share = model.maxValue > 0 ? item.value / model.maxValue : 0;
    return share >= 0.75 ? "mega" : share >= 0.4 ? "big" : "nice";
  }

  const showEl = document.createElement("div");
  showEl.className = "cv-mine__show";
  showEl.setAttribute("aria-hidden", "true");
  showEl.innerHTML =
    '<i class="cv-show__dim"></i><i class="cv-show__rays"></i><i class="cv-show__sky"></i>' +
    '<div class="cv-show__fire"></div><i class="cv-show__heat"></i>' +
    '<div class="cv-show__bulbs"><i></i><i></i><i></i><i></i></div>' +
    '<div class="cv-show__rain"></div><div class="cv-show__fx"></div>' +
    '<div class="cv-show__card">' +
      '<p class="cv-show__tier"></p>' +
      '<p class="cv-show__team"></p>' +
      '<div class="cv-show__prize"><span class="cv-show__gem"></span><span class="cv-show__pts"></span></div>' +
      '<p class="cv-show__meta"></p>' +
    "</div>" +
    '<i class="cv-show__flash"></i>';
  document.body.appendChild(showEl); // fixed over the whole page, not just the pit
  const showParts = {
    dim: showEl.querySelector(".cv-show__dim"), rays: showEl.querySelector(".cv-show__rays"),
    bulbs: showEl.querySelector(".cv-show__bulbs"), rain: showEl.querySelector(".cv-show__rain"),
    card: showEl.querySelector(".cv-show__card"), tier: showEl.querySelector(".cv-show__tier"),
    team: showEl.querySelector(".cv-show__team"), prize: showEl.querySelector(".cv-show__prize"),
    gem: showEl.querySelector(".cv-show__gem"), pts: showEl.querySelector(".cv-show__pts"),
    meta: showEl.querySelector(".cv-show__meta"), flash: showEl.querySelector(".cv-show__flash"),
    sky: showEl.querySelector(".cv-show__sky"), fire: showEl.querySelector(".cv-show__fire"),
    heat: showEl.querySelector(".cv-show__heat"), fx: showEl.querySelector(".cv-show__fx"),
  };
  // The wall of flames along the bottom: a tall dark row behind a short bright one.
  const FLAMES = 13;
  for (let row = 0; row < 2; row++) {
    for (let i = 0; i < FLAMES + row; i++) {
      const flame = document.createElement("i");
      flame.className = "cv-show__flame" + (row ? "" : " cv-show__flame--back");
      flame.style.left = ((i + (row ? 0 : 0.5)) / FLAMES * 100).toFixed(1) + "%";
      showParts.fire.appendChild(flame);
    }
  }

  // The win screen's own layers are shaken, never the page: a transform on <body> would
  // unpin the fixed navbar.
  function shake(px) {
    gsap().fromTo([showParts.card, showParts.rays, showParts.bulbs, stageEl], { x: px, y: -px / 2 }, { x: 0, y: 0, duration: 0.7, ease: "elastic.out(1.8, 0.16)" });
  }

  // A fountain from the bottom of the pit: up, over and back down.
  function fountain(count, gem, from) {
    const g = gsap();
    const W = showEl.clientWidth;
    const H = showEl.clientHeight;
    for (let i = 0; i < count; i++) {
      const bit = document.createElement("i");
      bit.className = "cv-show__bit";
      if (Math.random() < 0.45) bit.classList.add("cv-show__bit--coin");
      else bit.innerHTML = gemSvg(gem);
      showParts.rain.appendChild(bit);
      const x0 = W * (from + rand(-0.06, 0.06));
      // The side cannons (from near 0 or 1) throw inwards.
      const dx = W * (from < 0.3 ? rand(0.1, 0.7) : from > 0.7 ? rand(-0.7, -0.1) : rand(-0.55, 0.55));
      const up = rand(0.45, 0.8);
      const down = rand(0.55, 0.95);
      g.timeline({ delay: rand(0, 0.28), onComplete: () => bit.remove() })
        .fromTo(bit, { x: x0, y: H + 24, scale: rand(0.6, 1.5), rotation: rand(-90, 90) }, { y: H * rand(0.02, 0.55), duration: up, ease: "power2.out" }, 0)
        .to(bit, { y: H + 40, duration: down, ease: "power2.in" }, up)
        .to(bit, { x: x0 + dx, rotation: "+=" + rand(-540, 540), duration: up + down, ease: "none" }, 0);
    }
  }

  // Backing music: the solve music the admins uploaded (Admin > Config) plays under the
  // win screens, from the moment the first one of a batch lands until its last gem is
  // banked. It drops back while the next shaft is being dug and fades out at the end.
  // cfg.music is its level under the effects (0 turns it off). While it plays the tier
  // jingles are left out: two tunes at once only fight each other.
  const music = {
    on: false,
    sound() { return window.CAVE && window.CAVE.sound; },
    start() {
      const S = this.sound();
      if (!S || !S.playBacking || !cfg.music) return false;
      if (this.on && S.track) { S.trackLevel(cfg.music, 0.15); return true; }
      // A short track that ends while the screens are still running hands over to another.
      const next = () => { if (this.on) this.on = !!S.playBacking(cfg.music, next); };
      this.on = !!S.playBacking(cfg.music, next);
      return this.on;
    },
    duck() {
      const S = this.sound();
      if (this.on && S && S.track) S.trackLevel(cfg.music * 0.45, 0.5);
    },
    stop() {
      const S = this.sound();
      if (this.on && S && S.track) S.stopTrack(1.8);
      this.on = false;
    },
  };

  // A firework: a starburst somewhere on the screen, with a pop.
  const POP_COLOURS = ["#ffd25c", "#ff8a3c", "#ff5a7a", "#7fd1c7", "#b58cff", "#fff4e6", "#9fd36b"];
  function firework() {
    const g = gsap();
    const pop = document.createElement("i");
    pop.className = "cv-show__pop";
    pop.style.left = rand(8, 92) + "%";
    pop.style.top = rand(8, 88) + "%";
    pop.style.color = POP_COLOURS[Math.floor(Math.random() * POP_COLOURS.length)];
    showParts.rain.appendChild(pop);
    sound("win_pop", { rate: rand(0.8, 1.3), vol: 0.8 });
    g.timeline({ onComplete: () => pop.remove() })
      .fromTo(pop, { scale: 0.1, opacity: 1, rotation: rand(0, 90) }, { scale: rand(0.8, 1.6), duration: 0.45, ease: "power3.out" })
      .to(pop, { opacity: 0, duration: 0.4, ease: "power1.in" }, 0.25);
  }

  // Money rain: banknotes fluttering down from the top of the screen, turning over as they fall.
  function moneyRain(count) {
    const g = gsap();
    const W = showEl.clientWidth;
    const H = showEl.clientHeight;
    for (let i = 0; i < count; i++) {
      const bill = document.createElement("i");
      bill.className = "cv-show__bill";
      showParts.rain.appendChild(bill);
      const x0 = W * rand(0, 1);
      const fall = rand(1.8, 3.4);
      g.timeline({ delay: rand(0, 0.3), onComplete: () => bill.remove() })
        .fromTo(bill, { x: x0, y: -40, scale: rand(0.7, 1.6), rotation: rand(-40, 40), rotationX: rand(0, 360), transformPerspective: 500 },
          { y: H + 50, rotationX: "+=" + rand(2, 5) * 360, rotationY: rand(-200, 200), duration: fall, ease: "none" }, 0)
        .to(bill, { x: x0 + rand(-110, 110), rotation: "+=" + rand(-160, 160), duration: fall, ease: "sine.inOut" }, 0);
    }
  }

  // An explosion at (xp, yp) of the screen, size as a share of its short side: a
  // fireball, a shockwave ring and sparks thrown outwards, with a boom and a jolt.
  function explosion(xp, yp, size) {
    const g = gsap();
    const W = showEl.clientWidth;
    const H = showEl.clientHeight;
    const r = Math.min(W, H) * size;
    const ball = document.createElement("i");
    const ring = document.createElement("i");
    ball.className = "cv-show__boom";
    ring.className = "cv-show__ring";
    [ball, ring].forEach(node => {
      node.style.width = node.style.height = r.toFixed(0) + "px";
      showParts.fx.appendChild(node);
    });
    g.set([ball, ring], { x: W * xp, y: H * yp, xPercent: -50, yPercent: -50 });
    sound("win_boom", { rate: rand(0.75, 1.2), vol: Math.min(1, 0.45 + size * 1.6) });
    shake(3 + size * 22);
    g.timeline({ onComplete: () => { ball.remove(); ring.remove(); } })
      .fromTo(ball, { scale: 0.05, opacity: 1 }, { scale: 1, duration: 0.26, ease: "power3.out" }, 0)
      .to(ball, { scale: 1.3, opacity: 0, duration: 0.45, ease: "power1.in" }, 0.2)
      .fromTo(ring, { scale: 0.1, opacity: 0.95 }, { scale: 2.6, opacity: 0, duration: 0.75, ease: "power2.out" }, 0);
    const sparks = Math.round(6 + size * 22);
    for (let i = 0; i < sparks; i++) {
      const spark = document.createElement("i");
      spark.className = "cv-show__spark";
      showParts.fx.appendChild(spark);
      const angle = rand(0, Math.PI * 2);
      const far = r * rand(0.7, 2);
      g.fromTo(spark, { x: W * xp, y: H * yp, scale: rand(0.6, 1.6), opacity: 1 },
        { x: W * xp + Math.cos(angle) * far, y: H * yp + Math.sin(angle) * far + r * 0.35, opacity: 0, duration: rand(0.5, 1), ease: "power2.out", onComplete: () => spark.remove() });
    }
  }

  // A lightning strike: a jagged bolt from the top of the screen with a branch or two,
  // flickering twice, the sky lit behind it, and thunder.
  function bolt() {
    const g = gsap();
    let x = rand(8, 92);
    let y = 0;
    const end = rand(55, 100);
    let d = "M" + x.toFixed(1) + " 0";
    let forks = 0;
    while (y < end) {
      y += rand(4, 10);
      x += rand(-7, 7);
      d += " L" + x.toFixed(1) + " " + y.toFixed(1);
      if (forks < 3 && Math.random() < 0.22) {
        forks++;
        const dir = Math.random() < 0.5 ? -1 : 1;
        let bx = x;
        let by = y;
        for (let k = 0; k < 3; k++) {
          bx += dir * rand(3, 8);
          by += rand(3, 8);
          d += " L" + bx.toFixed(1) + " " + by.toFixed(1);
        }
        d += " M" + x.toFixed(1) + " " + y.toFixed(1);
      }
    }
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "cv-show__bolt");
    svg.setAttribute("viewBox", "0 0 100 100");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.innerHTML = '<path class="cv-show__bolt-glow" d="' + d + '"/><path class="cv-show__bolt-core" d="' + d + '"/>';
    showParts.fx.appendChild(svg);
    sound("win_thunder", { rate: rand(0.8, 1.25), vol: 0.9 });
    g.timeline({ onComplete: () => svg.remove() })
      .fromTo(svg, { opacity: 1 }, { opacity: 0.15, duration: 0.06 })
      .to(svg, { opacity: 1, duration: 0.04 })
      .to(svg, { opacity: 0, duration: 0.32, ease: "power1.in" }, "+=0.07");
    g.fromTo(showParts.sky, { opacity: 0.5 }, { opacity: 0, duration: 0.45, ease: "power2.out" });
  }

  // Embers drifting up from the fire.
  function embers(count) {
    const g = gsap();
    const W = showEl.clientWidth;
    const H = showEl.clientHeight;
    for (let i = 0; i < count; i++) {
      const ember = document.createElement("i");
      ember.className = "cv-show__ember";
      showParts.fx.appendChild(ember);
      const x0 = W * rand(0, 1);
      const life = rand(1.2, 2.6);
      g.fromTo(ember, { x: x0, y: H + 6, scale: rand(0.6, 1.8), opacity: 1 },
        { x: x0 + W * rand(-0.08, 0.08), y: H * rand(0.05, 0.7), opacity: 0, duration: life, delay: rand(0, 0.35), ease: "power1.out", onComplete: () => ember.remove() });
    }
  }

  // Raises the wall of flames to `level` (0-1) of its full height. Returns the function
  // that puts it out (the flames flicker on their own clock until then).
  function ignite(level) {
    const g = gsap();
    const P = showParts;
    P.fire.style.height = (level * 44).toFixed(0) + "%";
    const flames = Array.from(P.fire.children);
    const live = flames.map(flame => g.fromTo(flame,
      { scaleY: rand(0.5, 0.75), scaleX: rand(0.9, 1.1), skewX: rand(-7, 7) },
      { scaleY: rand(1, 1.3), scaleX: rand(0.9, 1.15), skewX: rand(-7, 7), duration: rand(0.16, 0.38), delay: rand(0, 0.3), ease: "sine.inOut", yoyo: true, repeat: -1 }));
    live.push(g.fromTo(P.fire, { yPercent: 100, opacity: 1 }, { yPercent: 0, duration: 0.55, ease: "power2.out" }));
    live.push(g.fromTo(P.heat, { opacity: 0.35 * level }, { opacity: level, duration: 0.45, ease: "sine.inOut", yoyo: true, repeat: -1 }));
    return () => {
      live.forEach(tween => tween.kill());
      // not "all": each flame keeps the inline left it was given when it was made
      g.set(flames.concat([P.fire, P.heat]), { clearProps: "transform,opacity" });
      P.fire.style.height = "";
    };
  }

  // Plays the win screen for one find; resolves when it has left the screen.
  function celebrate(ev, key, speed) {
    const g = gsap();
    const tier = TIERS[key];
    const hold = tier.hold * speed;
    const P = showParts;
    return new Promise(resolve => {
      showEl.className = "cv-mine__show is-on cv-mine__show--" + key;
      showEl.style.color = ev.item.gem.color;
      P.tier.textContent = "";
      Array.from(say("tier_" + key, key)).forEach(ch => {
        const span = document.createElement("span");
        span.textContent = ch === " " ? "\u00a0" : ch;
        span.dataset.ch = span.textContent;
        P.tier.appendChild(span);
      });
      // A long (translated) tier still has to fit the pit.
      P.tier.style.fontSize = "";
      const room = showEl.clientWidth * 0.9;
      if (P.tier.offsetWidth > room) P.tier.style.fontSize = (parseFloat(getComputedStyle(P.tier).fontSize) * room / P.tier.offsetWidth).toFixed(1) + "px";
      P.team.textContent = ev.name;
      P.gem.innerHTML = gemSvg(ev.item.gem);
      P.pts.textContent = "+0";
      P.meta.textContent = "";
      [ev.item.challenge, ev.item.category].filter(Boolean).forEach((text, i) => {
        const span = document.createElement("span");
        if (i || !ev.item.challenge) span.className = "cv-chip";
        span.textContent = text;
        P.meta.appendChild(span);
      });
      P.rain.textContent = "";
      const letters = P.tier.children;
      const box = { v: 0 };
      const rollAt = 0.55;
      const roll = Math.min(tier.roll * speed, hold - 1.6);
      const landAt = rollAt + roll; // the points land: everything after is the party

      const loud = key === "blood" || key === "mega";
      const backed = music.start();
      sound("win_slam", { vol: loud ? 1 : 0.7 });
      if (!backed) sound("win_" + key);
      shake(tier.shake);

      let douse = () => {};
      const waves = Math.max(3, Math.round(hold / 0.4));
      const per = Math.ceil(tier.bits / waves);
      const tl = g.timeline({
        onComplete: () => {
          showEl.className = "cv-mine__show";
          pit.classList.remove("is-show");
          g.set([showEl, P.tier, P.prize, P.pts, P.card, P.rays, P.bulbs, P.sky, stageEl], { clearProps: "all" });
          douse();
          P.rain.textContent = "";
          P.fx.textContent = "";
          resolve();
        },
      });
      tl.set(showEl, { opacity: 1 }, 0)
        .fromTo(P.flash, { opacity: 0.9 }, { opacity: 0, duration: 0.55, ease: "power2.out" }, 0)
        .fromTo(P.dim, { opacity: 0 }, { opacity: 1, duration: 0.25 }, 0)
        .add(() => pit.classList.add("is-show"), 0.3) // covered: stop drawing the shafts
        .add(() => pit.classList.remove("is-show"), hold)
        .fromTo(P.rays, { opacity: 0, scale: 0.3, rotation: 0 }, { opacity: 1, scale: 1, duration: 0.5, ease: "back.out(1.6)" }, 0)
        .to(P.rays, { rotation: 60 * hold, duration: hold + 0.3, ease: "none" }, 0)
        .fromTo(letters, { scale: 4, opacity: 0, y: -50, rotation: () => rand(-30, 30) }, { scale: 1, opacity: 1, y: 0, rotation: 0, duration: 0.34, ease: "back.out(2.2)", stagger: 0.035 }, 0.05)
        .fromTo(P.team, { y: 30, opacity: 0 }, { y: 0, opacity: 1, duration: 0.3, ease: "back.out(2)" }, 0.3)
        .fromTo(P.prize, { scale: 0 }, { scale: 1, duration: 0.4, ease: "back.out(2.4)" }, 0.38)
        .fromTo(P.meta, { opacity: 0 }, { opacity: 1, duration: 0.25 }, 0.5)
        .fromTo(P.gem, { rotation: -25 }, { rotation: 25, duration: 0.5, ease: "sine.inOut", yoyo: true, repeat: Math.max(1, Math.floor((hold - 0.9) / 0.5)) }, 0.4)
        .to(P.tier, { scale: 1.07, duration: 0.2, ease: "sine.inOut", yoyo: true, repeat: Math.max(1, (Math.floor((hold - 1.0) / 0.2) - 1) | 1) }, 0.55)
        .to(box, { v: ev.item.value, duration: roll, ease: "power1.out", onUpdate: () => { P.pts.textContent = "+" + Math.round(box.v); sound("win_tick", { rate: 0.7 + 1.5 * (box.v / (ev.item.value || 1)) }); } }, rollAt)
        .add(() => {
          P.pts.textContent = "+" + ev.item.value;
          g.fromTo(P.pts, { scale: 1.6 }, { scale: 1, duration: 0.5, ease: "elastic.out(1.4, 0.35)" });
          sound("win_total");
          sound("win_slam", { vol: loud ? 0.9 : 0.5 });
          shake(tier.shake * 0.7);
          g.fromTo(P.flash, { opacity: loud ? 0.55 : 0.3 }, { opacity: 0, duration: 0.6, ease: "power2.out" });
        }, landAt)
        .add(() => sound("win_out"), hold - 0.1)
        .to(showEl, { opacity: 0, duration: 0.3, ease: "power1.in" }, hold);

      // ---- the sound and firework spam, all on the same clock as the pictures
      const end = hold - 0.25;
      // every letter lands with a thud, rising in pitch
      for (let i = 0; i < letters.length; i++) tl.add(() => sound("win_letter", { rate: 0.8 + i * 0.07 }), 0.3 + i * 0.035);
      // coins never stop
      for (let t = 0.2; t < end; t += 0.17) tl.add(() => sound("win_coins", { vol: 0.5, rate: rand(0.85, 1.35) }), t);
      // sparkles over everything
      for (let t = 0.5; t < end; t += rand(0.18, 0.34)) tl.add(() => sound("win_sparkle", { vol: 0.35, rate: rand(1.7, 2.5) }), t);
      // the alarm bell rings while the points roll, and again when they land
      if (tier.bell) {
        const stop = key === "blood" ? Math.min(end, landAt + 1.6) : landAt;
        for (let t = rollAt, i = 0; t < stop; t += 0.115, i++) tl.add(() => sound("win_bell", { vol: 0.5, rate: i % 2 ? 1.12 : 1 }), t);
      }
      // fireworks: a few during the roll, most once the points have landed
      for (let i = 0; i < tier.pops; i++) tl.add(firework, i < tier.pops / 4 ? rand(0.4, landAt) : rand(landAt, end - 0.3));
      // once the points land: more jingles, and the letters bounce in a wave each time
      const bounce = at => {
        tl.to(letters, { y: -22, duration: 0.13, ease: "power2.out", yoyo: true, repeat: 1, stagger: 0.03 }, at);
        for (let i = 0; i < letters.length; i++) tl.add(() => sound("win_letter", { rate: 1.1 + i * 0.07, vol: 0.6 }), at + 0.13 + i * 0.03);
      };
      bounce(landAt + 0.05);
      tier.after.forEach((name, i) => {
        const at = landAt + 0.15 + i * 1.45;
        if (at > end - 0.7) return;
        tl.add(() => { if (!backed) sound(name); sound("win_slam", { vol: 0.45 }); shake(tier.shake * 0.4); }, at);
        if (i) bounce(at);
      });
      if (tier.bulbs) tl.fromTo(P.bulbs, { opacity: 0 }, { opacity: 1, duration: 0.2 }, 0.1);
      // ---- the announcer; the music steps back while the line is spoken
      if (tier.voice) {
        tl.add(() => { sound("win_voice"); music.duck(); }, 0.12);
        if (backed) tl.add(() => music.start(), 1.7);
      }
      // ---- money rain
      if (tier.bills) {
        const drops = Math.max(1, Math.round((end - 0.7) / 0.3));
        for (let k = 0; k < drops; k++) tl.add(() => moneyRain(Math.ceil(tier.bills / drops)), 0.35 + k * 0.3);
        for (let t = 0.4; t < end - 0.5; t += 0.5) tl.add(() => sound("win_cash", { vol: 0.7, rate: rand(0.85, 1.25) }), t);
      }
      // ---- fire, lightning and explosions
      if (tier.fire) {
        tl.add(() => { douse = ignite(tier.fire); }, 0.15);
        for (let t = 0.15; t < end - 0.5; t += 2.7) tl.add(() => sound("win_fire", { vol: 0.5 + 0.5 * tier.fire }), t);
      }
      for (let t = 0.3; t < end - 1; t += 0.4) tl.add(() => embers(Math.ceil(tier.embers / (hold / 0.4))), t);
      // it opens with a blast behind the lettering, and a strike for the big ones
      tl.add(() => explosion(0.5, 0.42, loud ? 0.5 : 0.3), 0.02);
      if (tier.bolts) tl.add(bolt, 0.12);
      for (let i = 1; i < tier.bolts; i++) tl.add(bolt, rand(0.6, end - 0.6));
      // a chain of explosions when the points land, the rest at random
      const chain = Math.ceil(tier.booms / 3);
      for (let i = 0; i < tier.booms; i++) {
        const at = i < chain ? landAt + 0.05 + i * 0.13 : rand(0.5, end - 0.4);
        tl.add(() => explosion(rand(0.08, 0.92), rand(0.1, 0.85), rand(0.14, loud ? 0.34 : 0.24)), at);
      }

      for (let w = 0; w < waves; w++) {
        tl.add(() => {
          fountain(per, ev.item.gem, 0.5);
          if (loud) { fountain(Math.ceil(per / 3), ev.item.gem, 0.08); fountain(Math.ceil(per / 3), ev.item.gem, 0.92); }
        }, 0.12 + w * ((hold - 1.0) / waves));
      }
    });
  }

  /* --------------------------------------------------------------- strike --- */
  // Centre of `node` in the lane's own coordinates.
  function spot(lane, node) {
    const a = lane.node.getBoundingClientRect();
    const b = node.getBoundingClientRect();
    return { x: b.left + b.width / 2 - a.left, y: b.top + b.height / 2 - a.top };
  }

  function chips(lane, count) {
    const g = gsap();
    const at = spot(lane, lane.ore);
    for (let i = 0; i < count; i++) {
      const c = document.createElement("i");
      c.className = "cv-mine__chip";
      c.style.left = at.x + "px";
      c.style.top = at.y + "px";
      lane.node.appendChild(c);
      const dx = rand(-30, 22);
      g.timeline({ onComplete: () => c.remove() })
        .to(c, { x: dx * 0.6, y: rand(-34, -12), rotation: rand(-180, 180), duration: 0.22, ease: "power2.out" })
        .to(c, { x: dx, y: rand(6, 16), opacity: 0, duration: 0.3, ease: "power2.in" });
    }
  }

  // Three swings, then the gem pops out, the win screen plays, and the gem flies up to the score.
  function strike(lane, ev, key, speed) {
    const g = gsap();
    const big = key === "blood" || key === "mega";
    const hold = TIERS[key].hold * speed + 0.15;
    return new Promise(resolve => {
      lane.node.classList.add("is-striking");
      pit.classList.add("is-spot");
      music.duck(); // a later find of the batch: the music waits for the crack
      // On a phone the pit scrolls sideways: bring the shaft into view.
      scrollEl.scrollTo({ left: Math.max(0, lane.node.offsetLeft - (scrollEl.clientWidth - lane.node.offsetWidth) / 2), behavior: "smooth" });
      const tl = g.timeline({
        onComplete: () => {
          lane.node.classList.remove("is-striking");
          pit.classList.remove("is-spot");
          lane.ore.dataset.crack = "0";
          g.set([lane.pick, lane.sprite, lane.dig], { clearProps: "transform" });
          resolve();
        },
      });
      g.set(lane.pick, { rotation: -12 });
      // The swings speed up towards the crack; pitch and debris rise with them.
      const N = Math.max(3, Math.round(TIERS[key].swings * speed));
      const pace = n => { const k = (n - 1) / (N - 1); return { k, up: 0.24 - 0.11 * k, down: 0.11 - 0.04 * k, rest: 0.09 - 0.07 * k }; };
      const riseFrom = Math.max(1, N - 4);
      let riseFor = 0;
      for (let n = riseFrom + 1; n <= N; n++) { const p = pace(n); riseFor += p.up + p.down + (n < N ? p.rest : 0); }
      for (let n = 1; n <= N; n++) {
        const p = pace(n);
        tl.to(lane.pick, { rotation: -64 - 12 * p.k, duration: p.up, ease: "power2.out" })
          .to(lane.pick, { rotation: 22, duration: p.down, ease: "power3.in" })
          .add(() => {
            sound("dig", { rate: 0.85 + 0.5 * p.k, vol: 0.7 + 0.3 * p.k });
            setTimeout(() => sound("move", { rate: rand(0.7, 1.3) }), 70); // pebbles scatter
            setTimeout(() => sound("move", { rate: rand(0.7, 1.3) }), 150);
            if (n === riseFrom) sound("win_riser", { dur: riseFor });
            lane.ore.dataset.crack = String(Math.max(1, Math.ceil((3 * n) / N)));
            chips(lane, 3 + Math.round(7 * p.k));
            g.fromTo(lane.sprite, { scaleY: 0.92, scaleX: 1.06 }, { scaleY: 1, scaleX: 1, duration: 0.18, ease: "back.out(3)" });
            g.fromTo(lane.dig, { x: (n % 2 ? 1 : -1) * (2 + 3 * p.k) }, { x: 0, duration: 0.25, ease: "elastic.out(1.4, 0.3)" });
          })
          .to({}, { duration: p.rest });
      }

      tl.add(() => {
        const at = spot(lane, lane.ore);
        const loot = document.createElement("div");
        loot.className = "cv-mine__loot" + (big ? " cv-mine__loot--big" : "");
        loot.style.left = at.x + "px";
        loot.style.top = at.y + "px";
        loot.style.color = ev.item.gem.color;
        loot.innerHTML = '<i class="cv-mine__burst"></i>' + gemSvg(ev.item.gem) + '<span class="cv-mine__plus"></span>';
        loot.querySelector(".cv-mine__plus").textContent = "+" + ev.item.value;
        lane.node.appendChild(loot);
        const gem = loot.querySelector(".cv-gem");
        const burst = loot.querySelector(".cv-mine__burst");
        const plus = loot.querySelector(".cv-mine__plus");
        const rise = big ? -88 : -70; // clear of the miner's hat
        const target = spot(lane, lane.score);

        sound("win_crack");
        chips(lane, big ? 18 : 12);
        lane.ore.dataset.crack = "0";
        celebrate(ev, key, speed);

        if (big) {
          const flash = document.createElement("i");
          flash.className = "cv-mine__flash";
          lane.node.appendChild(flash);
          g.timeline({ onComplete: () => flash.remove() })
            .to(flash, { opacity: 1, duration: 0.15 })
            .to(flash, { opacity: 0, duration: 1.1, ease: "power2.out" });
        }
        for (let i = 0; i < (big ? 12 : 6); i++) {
          const s = document.createElement("i");
          s.className = "cv-mine__spark";
          loot.appendChild(s);
          const a = rand(0, Math.PI * 2);
          const r = rand(big ? 26 : 16, big ? 62 : 38);
          g.fromTo(s, { x: 0, y: rise, scale: 0 }, {
            x: Math.cos(a) * r, y: rise + Math.sin(a) * r, scale: rand(0.6, 1.5), rotation: rand(-90, 90),
            duration: rand(0.5, 0.9), delay: 0.12 + rand(0, 0.25), ease: "power2.out",
            onComplete: () => g.to(s, { opacity: 0, scale: 0, duration: 0.25 }),
          });
        }

        g.timeline({ onComplete: () => loot.remove() })
          .fromTo(gem, { scale: 0, rotation: -120, y: 0 }, { scale: 1, rotation: 0, y: rise, duration: 0.5, ease: "back.out(2.6)" }, 0)
          .fromTo(burst, { scale: 0.2, opacity: 1, y: rise }, { scale: 1, opacity: 0, rotation: 60, duration: big ? 1.2 : 0.8, ease: "power2.out" }, 0.05)
          .fromTo(plus, { opacity: 0, y: rise + 12 }, { opacity: 1, y: rise - 6, duration: 0.3, ease: "power2.out" }, 0.2)
          .to(gem, { rotation: big ? 360 : 12, scale: big ? 1.15 : 1.05, duration: hold, ease: "sine.inOut" }, 0.5)
          .to(plus, { opacity: 0, y: rise - 22, duration: 0.3 }, 0.5 + hold - 0.2)
          .to(gem, { x: target.x - at.x, y: target.y - at.y, scale: 0.35, rotation: "+=200", duration: 0.6, ease: "power2.in" }, 0.5 + hold)
          .add(() => {
            if (ev.last) ev.land();
            // banked: coins, then a few last hits as the shaft digs deeper
            sound("win_bank");
            [120, 300, 480].forEach((ms, i) => setTimeout(() => { sound("dig", { rate: 1.25 - i * 0.1, vol: 0.55 }); sound("move"); }, ms));
            g.fromTo(lane.score, { scale: 1.5 }, { scale: 1, duration: 0.45, ease: "back.out(2.5)", clearProps: "transform" });
          });
      }).to({}, { duration: hold + 0.5 + 0.6 + 0.25 });
    });
  }

  /* ----------------------------------------------------------------- loop --- */
  const MAX_SHOWS = 6; // finds given a win screen per poll; the rest of a backlog just lands
  const seen = new Map(); // account id -> Set of item keys already accounted for
  let model = null;
  let bracket = null;
  let busy = false;
  let lastRaw = "";
  let lastData = null;

  function remember(m) {
    m.rows.forEach(row => seen.set(row.id, new Set(row.items.map(it => it.key))));
  }

  // New gems on the shaft lanes, oldest first. An account that was not in the last poll
  // at all (a team's very first solve: until then it is not on the scoreboard) counts
  // only what is newer than everything in that poll, so an account an admin unhides
  // does not replay its old finds.
  function diff(next) {
    const events = [];
    let since = -Infinity;
    if (model) model.rows.forEach(r => r.items.forEach(it => { if (it.t > since) since = it.t; }));
    next.shown.forEach(row => {
      const known = seen.get(row.id);
      row.items.forEach(item => {
        if (known ? !known.has(item.key) : item.t > since) events.push({ id: row.id, name: row.name, item });
      });
    });
    return events.sort((a, b) => a.item.t - b.item.t);
  }

  // Tell the Alpine table under the mine to refetch, so both show the same ranks.
  function refreshTable() {
    try {
      const host = document.getElementById("scoreboard");
      const data = host && window.Alpine && window.Alpine.$data(host);
      if (data && typeof data.update === "function") data.update();
    } catch (e) { /* the table refreshes on its own timer anyway */ }
  }

  async function show(next, events) {
    busy = true;
    try {
      if (model && next.scale !== model.scale) {
        // The leader outgrew the ruler: zoom out first, then dig.
        paint(Object.assign({}, model, { scale: next.scale }));
        await wait(900);
      }
      const index = new Map(next.shown.map((row, i) => [row.id, i]));
      let prevIndex = new Map((model ? model.shown : []).map((row, i) => [row.id, i]));
      // A find by an account with no shaft yet (its first solve, or it climbed onto the
      // lanes): open the lanes in their new order first, every lane as it stood before
      // these finds (a new team's shaft empty), so the pickaxe has somewhere to swing.
      if (events.some(ev => !lanes.has(ev.id))) {
        const found = new Set(events.map(ev => ev.id + "|" + ev.item.key));
        const before = new Map((model ? model.shown : []).map(row => [row.id, row]));
        const shown = next.shown.map(row => {
          if (before.has(row.id)) return before.get(row.id);
          const items = row.items.filter(it => !found.has(row.id + "|" + it.key));
          const gained = row.items.reduce((sum, it) => sum + (found.has(row.id + "|" + it.key) ? it.value : 0), 0);
          return Object.assign({}, row, { items, score: Math.max(0, row.score - gained) });
        });
        paint(Object.assign({}, next, { shown }));
        prevIndex = index;
        await wait(700); // the new shaft opens and the others slide over
      }
      // One find at a time, oldest first. In a backlog first bloods are kept, then the newest finds.
      const keep = new Set(events.filter(ev => ev.item.blood).slice(-MAX_SHOWS));
      for (let i = events.length - 1; i >= 0 && keep.size < MAX_SHOWS; i--) keep.add(events[i]);
      const acts = events.filter(ev => keep.has(ev));
      const speed = acts.length > 3 ? 0.7 : 1;
      const lastOf = new Map();
      acts.forEach(ev => lastOf.set(ev.id, ev));
      for (const ev of acts) {
        if (frozen()) break; // the freeze started mid-backlog: the rest just lands
        const lane = lanes.get(ev.id);
        const row = next.shown[index.get(ev.id)];
        // The lane keeps its old column until every find is shown; depth, gems and score land with its last gem.
        ev.last = lastOf.get(ev.id) === ev;
        ev.land = () => paintLane(lane, row, prevIndex.has(ev.id) ? prevIndex.get(ev.id) : index.get(ev.id), next, { count: true, sparkle: "new" });
        await strike(lane, ev, tierOf(ev.item, next), speed);
      }
      music.stop();
      if (!frozen()) await wait(350);
      paint(next, { count: true, sparkle: !quiet() });
    } finally {
      music.stop();
      model = next;
      remember(next);
      busy = false;
      refreshTable();
    }
  }

  function take(data, raw) {
    const first = !model;
    const next = build(data, bracket, model ? model.scale : null);
    const events = first ? [] : diff(next);
    const changed = raw !== lastRaw;
    lastRaw = raw;
    lastData = data;
    if (first) {
      paint(next, { intro: true });
      model = next;
      remember(next);
      return;
    }
    if (events.length && !quiet() && !document.hidden) { show(next, events); return; }
    paint(next, { count: true, sparkle: !quiet() });
    model = next;
    remember(next);
    if (changed) refreshTable();
  }

  // The "Live" badge reads "Frozen" (steady, no pulse) once the freeze starts.
  const liveEl = el.querySelector(".cv-mine__live");
  const liveText = liveEl ? liveEl.textContent : "";
  function markFrozen() {
    const on = frozen();
    if (el.classList.contains("cv-mine--frozen") === on) return;
    el.classList.toggle("cv-mine--frozen", on);
    if (liveEl) liveEl.textContent = on ? say("frozen", "Frozen") : liveText;
  }

  function poll() {
    if (busy) return;
    fetch((init.urlRoot || "") + "/api/v1/scoreboard/top/" + cfg.fetch, { credentials: "same-origin", headers: { Accept: "application/json" } })
      .then(r => {
        const date = Date.parse(r.headers.get("Date") || "");
        if (date) skew = date - Date.now();
        return r.ok ? r.text() : Promise.reject(r.status);
      })
      .then(text => {
        const body = JSON.parse(text);
        if (body && "freeze" in body) freezeAt = (Number(body.freeze) || 0) * 1000;
        markFrozen();
        if (busy || !body || !body.success) return;
        // compare the standings only: the freeze field is not a change on the board
        take(body.data, JSON.stringify(body.data));
      })
      .catch(() => { /* scores hidden, offline, or a bad response: keep what is on screen */ });
  }

  // Bracket pills (Alpine dispatches this from the scoreboard component).
  window.addEventListener("bracket-change", e => {
    bracket = e.detail || null;
    if (!model || busy || !lastData) return;
    model = build(lastData, bracket, null);
    paint(model);
  });

  document.addEventListener("visibilitychange", () => { if (!document.hidden) poll(); });
  markFrozen();
  setInterval(markFrozen, 1000); // the freeze can start between two polls
  poll();
  setInterval(() => { if (!document.hidden) poll(); }, cfg.poll);

  // For demos and tests. poll() forces a refresh; preview("blood" | "mega" | "big" | "nice" |
  // "bonus", lane) plays that win screen on a shaft (0 = the leader) without a real solve.
  // Not while frozen.
  function preview(key, laneIndex) {
    if (!model || busy || quiet() || !TIERS[key]) return false;
    const row = model.shown[laneIndex || 0];
    const lane = row && lanes.get(row.id);
    if (!lane) return false;
    const gem = key === "blood" ? DIAMOND : key === "bonus" ? NUGGET : GEMS[Math.floor(Math.random() * GEMS.length)];
    const value = { blood: 500, mega: 500, big: 300, nice: 100, bonus: 50 }[key];
    const ev = { id: row.id, name: row.name, last: false, item: { gem, value, blood: key === "blood", bonus: key === "bonus", challenge: key === "bonus" ? null : "Preview", category: key === "bonus" ? null : "Demo" } };
    busy = true;
    strike(lane, ev, key, 1).then(() => { music.stop(); busy = false; });
    return true;
  }
  window.CAVE_MINE_API = { poll, preview, state: () => model, frozen };
})();
