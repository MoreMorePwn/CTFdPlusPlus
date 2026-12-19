/* Admin -> Event (/admin/event): game format switch, then the active format's section
 * (Jeopardy timing or the Speedrun live state, controls and settings), then the shared
 * scoreboard freeze. Plain script on top of the admin theme (Bootstrap 4 + jQuery +
 * Font Awesome 6). Speedrun data goes through /api/v1/speedrun/admin, core timing keys
 * (start, end, view_after_ctf, paused, freeze) through PATCH /api/v1/configs. */
(function () {
  "use strict";

  var page = document.getElementById("sra");
  if (!page) return;

  var ROOT = page.getAttribute("data-url-root") || (window.init && window.init.urlRoot) || "";
  var API = ROOT + "/api/v1/speedrun";
  var offset = 0;
  var bestRtt = Infinity;
  var state = null;
  var settings = null;
  var categories = []; // [{name, count}]
  var EVENT = {};
  try {
    EVENT = JSON.parse(document.getElementById("sra-event").textContent) || {};
  } catch (e) {}
  var MODE = page.getAttribute("data-game-mode") || EVENT.game_mode || "jeopardy";
  var busy = false;

  function $(id) {
    return document.getElementById(id);
  }

  function nonce() {
    return (
      (window.CTFd && window.CTFd.config && window.CTFd.config.csrfNonce) ||
      (window.init && window.init.csrfNonce) ||
      ""
    );
  }

  function now() {
    return Date.now() + offset;
  }

  function api(method, path, body) {
    var opts = {
      method: method,
      credentials: "same-origin",
      headers: { Accept: "application/json", "CSRF-Token": nonce() },
      cache: "no-store",
    };
    if (body !== undefined) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
    var t0 = Date.now();
    return fetch(path, opts).then(function (r) {
      var t1 = Date.now();
      return r
        .json()
        .catch(function () {
          return { success: false, errors: ["HTTP " + r.status + " " + r.statusText] };
        })
        .then(function (json) {
          if (json && json.data && typeof json.data.server_now === "number" && t1 - t0 <= bestRtt + 50) {
            bestRtt = Math.min(bestRtt, t1 - t0);
            offset = json.data.server_now - (t0 + t1) / 2;
          }
          if (!r.ok || !json || json.success === false) {
            var errs = (json && (json.errors || json.message)) || ["HTTP " + r.status];
            if (!Array.isArray(errs)) errs = typeof errs === "object" ? flatten(errs) : [String(errs)];
            var e = new Error(errs.join(" "));
            e.errors = errs;
            throw e;
          }
          return json;
        });
    });
  }

  function flatten(obj) {
    var out = [];
    Object.keys(obj).forEach(function (k) {
      var v = obj[k];
      out.push(k + ": " + (Array.isArray(v) ? v.join(", ") : v));
    });
    return out;
  }

  /* ---------------------------------------------------------------- utils */

  function fmt(msLeft) {
    if (msLeft == null || isNaN(msLeft)) return "--:--";
    var t = Math.max(0, Math.ceil(msLeft / 1000));
    var h = Math.floor(t / 3600);
    var m = Math.floor((t % 3600) / 60);
    var s = t % 60;
    var ss = (s < 10 ? "0" : "") + s;
    return h > 0 ? h + ":" + (m < 10 ? "0" : "") + m + ":" + ss : m + ":" + ss;
  }

  function when(ts) {
    if (ts == null) return "–";
    var d = new Date(ts);
    return d.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  }

  function minutes(sec) {
    if (sec == null) return "";
    var m = sec / 60;
    return String(Math.round(m * 1000) / 1000);
  }

  function seconds(input) {
    var v = String(input.value).trim();
    if (v === "") return null;
    var n = Number(v);
    if (!isFinite(n) || n < 0) throw new Error((input.getAttribute("aria-label") || input.id) + ": enter a number of minutes");
    return Math.round(n * 60);
  }

  function show(el, text) {
    el.textContent = text;
    el.classList.toggle("d-none", !text);
  }

  function flash(okEl, errEl, text) {
    show(errEl, "");
    show(okEl, text);
    clearTimeout(okEl._t);
    okEl._t = setTimeout(function () {
      show(okEl, "");
    }, 3500);
  }

  function chip(text, cls) {
    var s = document.createElement("span");
    s.className = "badge sra-chip " + (cls || "badge-light");
    s.textContent = text;
    return s;
  }

  /* -------------------------------------------------------------- confirm */

  function confirmDialog(title, bodyHtml, okLabel, okClass) {
    return new Promise(function (resolve) {
      var jq = window.$ || window.jQuery;
      var modal = $("sra-confirm");
      if (!jq || !jq.fn || !jq.fn.modal) {
        resolve(window.confirm(title));
        return;
      }
      $("sra-confirm-title").textContent = title;
      $("sra-confirm-body").innerHTML = bodyHtml;
      var ok = $("sra-confirm-ok");
      ok.textContent = okLabel || "Confirm";
      ok.className = "btn " + (okClass || "btn-danger");
      var answered = false;
      function onOk() {
        answered = true;
        jq(modal).modal("hide");
      }
      ok.addEventListener("click", onOk);
      jq(modal)
        .one("shown.bs.modal", function () {
          ok.focus();
        })
        .one("hidden.bs.modal", function () {
          ok.removeEventListener("click", onOk);
          resolve(answered);
        })
        .modal("show");
    });
  }

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /* ---------------------------------------------------------------- time */

  // Unix seconds <-> the value of a datetime-local input (browser time zone).
  function toLocalInput(secs) {
    if (secs == null || secs === "" || isNaN(Number(secs))) return "";
    var d = new Date(Number(secs) * 1000);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
  }

  function fromLocalInput(value) {
    if (!value) return null;
    var d = new Date(value);
    return isNaN(d.getTime()) ? NaN : Math.floor(d.getTime() / 1000);
  }

  function zoneLabel() {
    var name = "";
    try {
      name = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
    } catch (e) {}
    var off = -new Date().getTimezoneOffset();
    var sign = off >= 0 ? "+" : "-";
    var a = Math.abs(off);
    var utc = "UTC" + sign + String(Math.floor(a / 60)).padStart(2, "0") + ":" + String(a % 60).padStart(2, "0");
    return name ? name + " (" + utc + ")" : utc;
  }

  function utcText(secs) {
    return new Date(secs * 1000).toISOString().replace(".000Z", "Z").replace("T", " ");
  }

  Array.prototype.forEach.call(document.querySelectorAll("[data-sra-tz]"), function (el) {
    el.textContent = el.textContent.replace(/\.?\s*$/, "") + ". Time zone: " + zoneLabel() + ".";
  });

  // Help line under a time field: keep the default text, add the UTC value.
  function utcHint(input) {
    var help = document.querySelector('[data-sra-utc="' + input.id + '"]');
    if (!help) return;
    if (help._base == null) help._base = help.textContent.trim();
    var secs = fromLocalInput(input.value);
    if (secs === null) help.textContent = help._base;
    else if (isNaN(secs)) help.textContent = "Invalid date.";
    else help.textContent = "Stored as UTC " + utcText(secs) + ".";
  }

  Array.prototype.forEach.call(document.querySelectorAll("[data-sra-time]"), function (input) {
    input.value = toLocalInput(EVENT[input.getAttribute("data-sra-time")]);
    utcHint(input);
    input.addEventListener("input", function () {
      utcHint(input);
    });
  });

  Array.prototype.forEach.call(document.querySelectorAll("[data-sra-clear]"), function (btn) {
    btn.addEventListener("click", function () {
      var input = $(btn.getAttribute("data-sra-clear"));
      input.value = "";
      utcHint(input);
      input.focus();
    });
  });

  function patchConfigs(body) {
    return fetch(ROOT + "/api/v1/configs", {
      method: "PATCH",
      credentials: "same-origin",
      headers: { Accept: "application/json", "Content-Type": "application/json", "CSRF-Token": nonce() },
      body: JSON.stringify(body),
    }).then(function (r) {
      return r
        .json()
        .catch(function () {
          return { success: false, errors: ["HTTP " + r.status + " " + r.statusText] };
        })
        .then(function (json) {
          if (!r.ok || !json || json.success === false) {
            var errs = (json && (json.errors || json.message)) || ["HTTP " + r.status];
            if (!Array.isArray(errs)) errs = typeof errs === "object" ? flatten(errs) : [String(errs)];
            throw new Error(errs.join(" "));
          }
          return json;
        });
    });
  }

  function timeValue(input) {
    var secs = fromLocalInput(input.value);
    if (secs !== null && isNaN(secs)) throw new Error("Enter a valid date and time.");
    return secs;
  }

  /* --------------------------------------------------------- game format */

  function switchFormat(target) {
    var err = $("sra-format-error");
    show(err, "");
    var title, body, okLabel, payload = { mode: target };
    if (target === "speedrun") {
      var cleared = [];
      if (EVENT.start) cleared.push("Start (" + when(EVENT.start * 1000) + ")");
      if (EVENT.end) cleared.push("End (" + when(EVENT.end * 1000) + ")");
      if (EVENT.paused) cleared.push("the CTF pause (the speedrun has its own Pause)");
      title = "Switch to Speedrun?";
      body =
        "<p>Players will see <strong>one category at a time</strong>, drawn at random, only during its timed wave. " +
        "Nothing is open until you schedule or start the speedrun on this page.</p>" +
        (cleared.length
          ? "<p>These Jeopardy settings will be <strong>cleared</strong>, because the speedrun schedule decides when challenges open:</p><ul><li>" +
            cleared.map(esc).join("</li><li>") + "</li></ul>"
          : "<p class='mb-0'>No Jeopardy Start/End time is set, so nothing else changes.</p>");
      okLabel = "Switch to Speedrun";
    } else {
      var status = (state && state.status) || EVENT.speedrun_status;
      var active = status === "scheduled" || status === "running" || status === "paused";
      title = "Switch to Jeopardy?";
      body =
        "<p>Every visible challenge becomes open at once (until you set Start and End times), and the speedrun banner and category draw disappear for players.</p>" +
        (active
          ? "<div class='alert alert-warning mb-0'>A speedrun is <strong>" + esc(status) + "</strong>. Switching first <strong>resets</strong> it " +
            "(back to idle, schedule and played categories cleared; solves and scores are kept).</div>"
          : "<p class='mb-0'>Speedrun settings are kept for later.</p>");
      okLabel = active ? "Reset and switch" : "Switch to Jeopardy";
      if (active) payload.reset = true;
    }
    confirmDialog(title, body, okLabel, target === "speedrun" ? "btn-primary" : active ? "btn-danger" : "btn-primary").then(function (ok) {
      if (!ok) return;
      api("POST", API + "/admin/game_mode", payload)
        .then(function () {
          window.location.reload();
        })
        .catch(function (e) {
          show(err, e.message);
        });
    });
  }

  Array.prototype.forEach.call(document.querySelectorAll("[data-sra-format]"), function (btn) {
    btn.addEventListener("click", function () {
      var target = btn.getAttribute("data-sra-format");
      if (target !== MODE) switchFormat(target);
    });
  });

  /* ------------------------------------------------------- jeopardy timing */

  if ($("sra-jeop")) {
    $("sra-jeop-view-after").checked = !!EVENT.view_after_ctf;
    $("sra-jeop-paused").checked = !!EVENT.paused;

    $("sra-jeop-form").addEventListener("submit", function (e) {
      e.preventDefault();
      var err = $("sra-jeop-error");
      var ok = $("sra-jeop-ok");
      show(err, "");
      var start, end;
      try {
        start = timeValue($("sra-jeop-start"));
        end = timeValue($("sra-jeop-end"));
      } catch (ex) {
        show(err, ex.message);
        return;
      }
      if (start !== null && end !== null && end <= start) {
        show(err, "End must be after Start.");
        return;
      }
      var btn = $("sra-jeop-save");
      btn.disabled = true;
      patchConfigs({
        start: start === null ? "" : String(start),
        end: end === null ? "" : String(end),
        view_after_ctf: $("sra-jeop-view-after").checked,
      })
        .then(function () {
          EVENT.start = start;
          EVENT.end = end;
          flash(ok, err, "Timing saved.");
        })
        .catch(function (ex) {
          show(err, ex.message);
        })
        .then(function () {
          btn.disabled = false;
        });
    });

    $("sra-jeop-paused").addEventListener("change", function () {
      var box = this;
      var err = $("sra-jeop-error");
      var ok = $("sra-jeop-ok");
      show(err, "");
      box.disabled = true;
      patchConfigs({ paused: box.checked })
        .then(function () {
          EVENT.paused = box.checked;
          flash(ok, err, box.checked ? "The CTF is paused." : "The CTF is running again.");
        })
        .catch(function (ex) {
          box.checked = !box.checked;
          show(err, ex.message);
        })
        .then(function () {
          box.disabled = false;
        });
    });
  }

  /* ------------------------------------------------------- shared: freeze */

  if ($("sra-freeze-save")) {
    $("sra-freeze-save").addEventListener("click", function () {
      var err = $("sra-freeze-error");
      var ok = $("sra-freeze-ok");
      show(err, "");
      var freeze;
      try {
        freeze = timeValue($("sra-freeze"));
      } catch (ex) {
        show(err, ex.message);
        return;
      }
      var btn = this;
      btn.disabled = true;
      patchConfigs({ freeze: freeze === null ? "" : String(freeze) })
        .then(function () {
          EVENT.freeze = freeze;
          flash(ok, err, freeze === null ? "Scoreboard freeze removed." : "Freeze time saved.");
        })
        .catch(function (ex) {
          show(err, ex.message);
        })
        .then(function () {
          btn.disabled = false;
        });
    });
  }

  /* ============================================================= speedrun */

  if (MODE === "speedrun" && $("sra-live-title")) initSpeedrun();

  function initSpeedrun() {
    /* ----------------------------------------------------------- live state */

    function loadState() {
      // /admin/state carries the admin extras (remaining pool, forced category, settings).
      return api("GET", API + "/admin/state")
        .catch(function (e) {
          if (/404|not found/i.test(e.message)) return api("GET", API + "/state");
          throw e;
        })
        .then(function (json) {
          // Admin action responses carry remaining/settings; keep them if the GET does not.
          var data = json.data;
          if (state && !data.remaining && state.remaining && state.version === data.version) {
            data.remaining = state.remaining;
          }
          setState(data);
          $("sra-sync").className = "ml-auto sra-dot sra-dot--ok";
          $("sra-sync").title = "Updated " + new Date().toLocaleTimeString();
        })
        .catch(function (e) {
          $("sra-sync").className = "ml-auto sra-dot sra-dot--err";
          $("sra-sync").title = e.message;
        });
    }

    function setState(data) {
      state = data;
      if (data.settings && !settings) {
        settings = data.settings;
      }
      renderState();
    }

    var STATUS_BADGE = {
      idle: ["Idle", "badge-secondary"],
      scheduled: ["Scheduled", "badge-info"],
      running: ["Running", "badge-success"],
      paused: ["Paused", "badge-warning"],
      ended: ["Ended", "badge-dark"],
    };

    function phaseLabel(st) {
      var w = st.wave || {};
      var total = w.total ? " of " + w.total : "";
      if (st.status === "ended" || st.phase === "ended") return "Event over";
      if (st.status === "idle") return "Not scheduled";
      if (st.status === "scheduled" || !st.phase) return "Waiting for the lead-in";
      if (st.phase === "lead_in") return "Lead-in — drawing wave 1" + total;
      if (st.phase === "wave") return "Wave " + w.index + total + " — " + (w.category || "?");
      if (st.phase === "rest") {
        if (st.upcoming_category) return "Rest — next: " + st.upcoming_category;
        return st.draw_at != null ? "Rest — next category drawn at " + when(st.draw_at) : "Rest — next: spinning";
      }
      return st.phase;
    }

    // Categories that can still be drawn (not played, not open, not revealed).
    function remainingList(st) {
      var cur = st.phase === "wave" && st.wave ? st.wave.category : null;
      if (Array.isArray(st.remaining)) {
        return {
          list: st.remaining.filter(function (c) {
            return c !== cur && c !== st.upcoming_category;
          }),
          exact: true,
        };
      }
      var taken = {};
      (st.played || []).forEach(function (c) {
        taken[c] = 1;
      });
      if (st.wave && st.wave.category) taken[st.wave.category] = 1;
      if (st.upcoming_category) taken[st.upcoming_category] = 1;
      var excluded = (settings && settings.excluded_categories) || [];
      return {
        list: categories
          .filter(function (c) {
            return !taken[c.name] && excluded.indexOf(c.name) === -1 && c.count !== 0;
          })
          .map(function (c) {
            return c.name;
          }),
        exact: false,
      };
    }

    function renderState() {
      var st = state;
      if (!st) return;

      var b = STATUS_BADGE[st.status] || [st.status, "badge-secondary"];
      var badge = $("sra-status");
      badge.textContent = b[0];
      badge.className = "badge sra-badge " + b[1];
      $("sra-paused").classList.toggle("d-none", st.status !== "paused");
      $("sra-phase-label").textContent = phaseLabel(st);

      var w = st.wave || {};
      $("sra-now-wave").textContent = w.index ? w.index + (w.total ? " of " + w.total : "") : "–";
      $("sra-category").textContent = (st.phase === "wave" && w.category) || "–";
      $("sra-upcoming").textContent =
        (st.upcoming_category || "–") + (st.forced_next ? " (forced next: " + st.forced_next + ")" : "");
      $("sra-start").textContent = when(st.start_at);
      $("sra-ends").textContent = when(st.phase_ends_at);

      // Timeline: played, current, upcoming, then the unknown remainder. `played` may already
      // contain the open wave's category, so entries are deduplicated by name.
      var tl = $("sra-timeline");
      tl.textContent = "";
      var items = [];
      var current = st.phase === "wave" && st.status !== "ended" ? w.category : null;
      (st.played || []).forEach(function (c) {
        if (c === current || c === st.upcoming_category) return;
        items.push([items.length + 1, c, "done"]);
      });
      if (current) items.push([items.length + 1, current, "current"]);
      if (st.upcoming_category) items.push([items.length + 1, st.upcoming_category, "next"]);
      var shown = items.length;
      var total = w.total || 0;
      for (var k = shown; k < total; k++) items.push([k + 1, "?", "todo"]);
      if (!items.length) {
        var li0 = document.createElement("li");
        li0.className = "text-muted small";
        li0.textContent = "No waves yet.";
        tl.appendChild(li0);
      }
      items.forEach(function (it) {
        var li = document.createElement("li");
        li.className = "sra-timeline__item sra-timeline__item--" + it[2];
        li.innerHTML =
          '<span class="sra-timeline__n">' + esc(it[0]) + "</span>" +
          '<span class="sra-timeline__name">' + esc(it[1]) + "</span>";
        li.title = { done: "Played", current: "Open now", next: "Revealed, opens next", todo: "Not picked yet" }[it[2]];
        tl.appendChild(li);
      });

      var rem = remainingList(st);
      var box = $("sra-remaining");
      box.textContent = "";
      if (!rem.list.length) box.appendChild(chip("none", "badge-light text-muted"));
      rem.list.forEach(function (c) {
        box.appendChild(chip(c, "badge-light"));
      });
      $("sra-remaining-note").textContent = rem.exact ? "" : "(estimated from visible categories)";

      // Buttons that make sense right now
      var s = st.status;
      setEnabled("start", s === "idle" || s === "scheduled");
      setEnabled("schedule", s === "idle" || s === "scheduled");
      setEnabled("pause", s === "running");
      setEnabled("resume", s === "paused");
      setEnabled("pass", s === "running" || s === "paused");
      setEnabled("extend", (s === "running" || s === "paused") && st.phase_ends_at != null);
      setEnabled("force", s !== "ended" && rem.list.concat(st.upcoming_category ? [st.upcoming_category] : []).length > 0);
      setEnabled("reset", s !== "idle");

      // Force select: categories that can still come up.
      var sel = $("sra-force-cat");
      var opts = rem.list.slice();
      var current = sel.value;
      var sig = opts.join("\u0001");
      if (sel._sig !== sig) {
        sel._sig = sig;
        sel.textContent = "";
        if (!opts.length) {
          var o0 = document.createElement("option");
          o0.value = "";
          o0.textContent = "No category left";
          sel.appendChild(o0);
        }
        opts.forEach(function (c) {
          var o = document.createElement("option");
          o.value = c;
          o.textContent = c;
          sel.appendChild(o);
        });
        if (opts.indexOf(current) !== -1) sel.value = current;
      }

      var lead = settings ? settings.lead_in_seconds : null;
      $("sra-start-hint").textContent =
        lead != null
          ? "Start now begins the lead-in immediately; wave 1 opens " + fmt(lead * 1000) + " later."
          : "";

      tick();
    }

    function setEnabled(action, on) {
      var btn = document.querySelector('[data-sra-action="' + action + '"]');
      if (btn) btn.disabled = !on || busy;
    }

    function tick() {
      var st = state;
      if (!st) return;
      var isPaused = st.status === "paused" && st.paused_at != null;
      var ref = isPaused ? st.paused_at : now();
      var target = null;
      var hint = "";
      if (st.status === "scheduled") {
        target = st.lead_in_at != null && st.lead_in_at > ref ? st.lead_in_at : st.start_at;
        hint = target === st.lead_in_at ? "until the lead-in (first draw)" : "until wave 1 opens";
      } else if (st.phase_ends_at != null && st.status !== "ended") {
        target = st.phase_ends_at;
        hint = { lead_in: "until wave 1 opens", wave: "until this wave closes", rest: "until the next wave opens" }[st.phase] || "";
        if (isPaused) hint += " (frozen while paused)";
      }
      $("sra-countdown").textContent = target != null ? fmt(target - ref) : "—";
      $("sra-countdown").classList.toggle("text-warning", isPaused);
      $("sra-countdown-hint").textContent = hint;
      $("sra-hint").textContent =
        st.next_hint_at != null ? fmt(st.next_hint_at - ref) + " (" + when(st.next_hint_at) + ")" : "–";
    }

    /* --------------------------------------------------------------- actions */

    var ACTIONS = {
      schedule: function () {
        var v = $("sra-schedule-at").value;
        if (!v) return Promise.reject(new Error("Pick a start time first."));
        var d = new Date(v); // datetime-local is local time
        if (isNaN(d.getTime())) return Promise.reject(new Error("Invalid date."));
        return Promise.resolve({ start_at: d.toISOString() });
      },
      start: function () {
        return Promise.resolve({});
      },
      pause: function () {
        return Promise.resolve({});
      },
      resume: function () {
        return Promise.resolve({});
      },
      pass: function () {
        var label = state ? phaseLabel(state) : "the current phase";
        return confirmDialog(
          "Pass the current phase?",
          "<p>This ends <strong>" + esc(label) + "</strong> now and moves the event to the next phase for everyone.</p>" +
            "<p class='mb-0 text-muted small'>A passed wave's category is closed for good.</p>",
          "Pass now",
          "btn-warning",
        ).then(function (ok) {
          return ok ? {} : null;
        });
      },
      extend: function () {
        var m = Number($("sra-extend-min").value);
        if (!isFinite(m) || m <= 0) return Promise.reject(new Error("Enter how many minutes to add."));
        return Promise.resolve({ seconds: Math.round(m * 60) });
      },
      force: function () {
        var cat = $("sra-force-cat").value;
        if (!cat) return Promise.reject(new Error("No category to force."));
        var replacing =
          state && (state.phase === "lead_in" || state.phase === "rest") && state.upcoming_category;
        return confirmDialog(
          "Force the next category?",
          "<p>The next wave will be <strong>" + esc(cat) + "</strong>.</p>" +
            (replacing
              ? "<p class='mb-0'>Players were already shown <strong>" + esc(state.upcoming_category) +
                "</strong>: it goes back into the pool and the draw runs again.</p>"
              : "<p class='mb-0'>The draw still plays and lands on it.</p>"),
          "Force " + cat,
          "btn-primary",
        ).then(function (ok) {
          return ok ? { category: cat } : null;
        });
      },
      reset: function () {
        return confirmDialog(
          "Reset the speedrun?",
          "<p>The event goes back to <strong>idle</strong>: the schedule, played categories and the current wave are cleared.</p>" +
            "<p class='mb-0'>Solves and scores are not touched.</p>",
          "Reset",
          "btn-danger",
        ).then(function (ok) {
          return ok ? {} : null;
        });
      },
    };

    var DONE = {
      schedule: "Scheduled.",
      start: "Started: the lead-in is running.",
      pause: "Paused.",
      resume: "Resumed.",
      pass: "Passed to the next phase.",
      extend: "Extended.",
      force: "Next category forced.",
      reset: "Reset to idle.",
    };

    function runAction(action) {
      var err = $("sra-control-error");
      var ok = $("sra-control-ok");
      show(err, "");
      Promise.resolve()
        .then(function () {
          return ACTIONS[action]();
        })
        .then(function (body) {
          if (body === null) return null; // cancelled
          busy = true;
          renderState();
          return api("POST", API + "/admin/" + action, body).then(function (json) {
            flash(ok, err, DONE[action] || "Done.");
            if (json.data) {
              if (json.data.settings) settings = json.data.settings;
              setState(json.data);
            }
          });
        })
        .catch(function (e) {
          show(err, e.message || String(e));
        })
        .then(function () {
          busy = false;
          renderState();
          loadState();
        });
    }

    Array.prototype.forEach.call(document.querySelectorAll("[data-sra-action]"), function (btn) {
      btn.addEventListener("click", function () {
        runAction(btn.getAttribute("data-sra-action"));
      });
    });

    $("sra-schedule-at").setAttribute("data-sra-utc-base", $("sra-schedule-utc").textContent);
    $("sra-schedule-at").addEventListener("input", function () {
      var secs = fromLocalInput(this.value);
      var base = this.getAttribute("data-sra-utc-base");
      $("sra-schedule-utc").textContent =
        secs === null ? base : isNaN(secs) ? "Invalid date." : base.replace(/\.$/, "") + " \u2014 UTC " + utcText(secs) + ".";
    });

    /* -------------------------------------------------------------- settings */

    function normCategories(raw) {
      if (!Array.isArray(raw)) {
        if (raw && typeof raw === "object") {
          return Object.keys(raw).map(function (k) {
            return { name: k, count: typeof raw[k] === "number" ? raw[k] : null };
          });
        }
        return [];
      }
      return raw.map(function (c) {
        if (typeof c === "string") return { name: c, count: null };
        var count = null;
        ["visible_challenges", "visible", "count", "challenges", "visible_count"].some(function (k) {
          if (typeof c[k] === "number") {
            count = c[k];
            return true;
          }
          return false;
        });
        var total = typeof c.total_challenges === "number" ? c.total_challenges : null;
        return { name: c.name || c.category, count: count, total: total };
      });
    }

    function loadSettings() {
      return api("GET", API + "/admin/settings")
        .then(function (json) {
          var data = json.data || {};
          settings = data.settings || data;
          categories = normCategories(data.categories);
          fillSettings();
          renderState();
        })
        .catch(function (e) {
          show($("sra-settings-error"), "Could not load settings: " + e.message);
        });
    }

    function fillSettings() {
      var s = settings;
      $("sra-set-lead").value = minutes(s.lead_in_seconds);
      $("sra-set-wave").value = minutes(s.wave_seconds);
      $("sra-set-rest").value = minutes(s.rest_seconds);
      $("sra-set-draw").value = minutes(s.draw_seconds != null ? s.draw_seconds : 120);
      $("sra-set-spin").value = s.spin_duration_ms != null ? s.spin_duration_ms / 1000 : "";
      $("sra-fastsolve").checked = !!s.disable_fast_solve_detector;
      // Older backends have no solve_bonuses: hide the inputs rather than send an unknown key.
      var hasBonus = Array.isArray(s.solve_bonuses);
      $("sra-bonus-group").hidden = !hasBonus;
      Array.prototype.forEach.call(document.querySelectorAll("[data-sra-bonus]"), function (input) {
        input.value = hasBonus ? Number(s.solve_bonuses[Number(input.getAttribute("data-sra-bonus"))]) || 0 : 0;
      });
      ["sra-set-lead", "sra-set-wave", "sra-set-rest", "sra-set-draw"].forEach(secsHint);

      var marks = $("sra-marks");
      marks.textContent = "";
      (s.hint_marks || []).forEach(function (m) {
        addMark(m);
      });
      renumberMarks();

      var tbody = $("sra-cats");
      tbody.textContent = "";
      var excluded = s.excluded_categories || [];
      var overrides = s.overrides || {};
      var names = categories.map(function (c) {
        return c.name;
      });
      // Keep categories that only exist in the settings (no visible challenge right now).
      excluded.concat(Object.keys(overrides)).forEach(function (n) {
        if (names.indexOf(n) === -1) {
          names.push(n);
          categories.push({ name: n, count: 0 });
        }
      });
      if (!categories.length) {
        var tr0 = document.createElement("tr");
        tr0.innerHTML = '<td colspan="5" class="text-muted">No categories yet. Create challenges first.</td>';
        tbody.appendChild(tr0);
      }
      categories.forEach(function (c, i) {
        var o = overrides[c.name] || {};
        var tr = document.createElement("tr");
        tr.setAttribute("data-cat", c.name);
        var id = "sra-cat-" + i;
        tr.innerHTML =
          '<th scope="row">' + esc(c.name) + "</th>" +
          '<td class="text-right">' + (c.count == null ? "–" : esc(c.count)) +
          (c.total != null && c.total !== c.count ? ' <span class="text-muted small">/ ' + esc(c.total) + "</span>" : "") + "</td>" +
          '<td class="text-center"><div class="custom-control custom-checkbox d-inline-block">' +
          '<input type="checkbox" class="custom-control-input" id="' + id + '-x" data-k="exclude">' +
          '<label class="custom-control-label" for="' + id + '-x"><span class="sr-only">Exclude ' + esc(c.name) + "</span></label></div></td>" +
          '<td><input type="number" class="form-control form-control-sm" min="0.05" step="any" data-k="wave" aria-label="Wave minutes for ' + esc(c.name) + '"></td>' +
          '<td><input type="number" class="form-control form-control-sm" min="0" step="any" data-k="rest" aria-label="Rest minutes after ' + esc(c.name) + '"></td>';
        tr.querySelector('[data-k="exclude"]').checked = excluded.indexOf(c.name) !== -1;
        var wv = tr.querySelector('[data-k="wave"]');
        var rv = tr.querySelector('[data-k="rest"]');
        wv.value = o.wave_seconds != null ? minutes(o.wave_seconds) : "";
        rv.value = o.rest_seconds != null ? minutes(o.rest_seconds) : "";
        wv.placeholder = minutes(s.wave_seconds);
        rv.placeholder = minutes(s.rest_seconds);
        tr.classList.toggle("sra-excluded", excluded.indexOf(c.name) !== -1);
        tbody.appendChild(tr);
      });

    }

    function secsHint(id) {
      var input = $(id);
      var out = document.querySelector('[data-sra-secs="' + id + '"]');
      if (!out) return;
      var n = Number(input.value);
      out.textContent = input.value !== "" && isFinite(n) ? "= " + Math.round(n * 60) + " s" : "";
    }

    ["sra-set-lead", "sra-set-wave", "sra-set-rest", "sra-set-draw"].forEach(function (id) {
      $(id).addEventListener("input", function () {
        secsHint(id);
      });
    });

    function addMark(sec) {
      var li = document.createElement("li");
      li.className = "sra-mark input-group input-group-sm";
      li.innerHTML =
        '<div class="input-group-prepend"><span class="input-group-text sra-mark__n"></span></div>' +
        '<input type="number" class="form-control" min="0" step="any" data-k="mark">' +
        '<div class="input-group-append"><span class="input-group-text">min</span>' +
        '<button type="button" class="btn btn-outline-danger" data-k="remove"><i class="fas fa-times" aria-hidden="true"></i><span class="sr-only">Remove mark</span></button></div>';
      var input = li.querySelector("input");
      if (sec != null) input.value = minutes(sec);
      li.querySelector('[data-k="remove"]').addEventListener("click", function () {
        li.remove();
        renumberMarks();
      });
      $("sra-marks").appendChild(li);
      renumberMarks();
      return input;
    }

    function renumberMarks() {
      var items = $("sra-marks").querySelectorAll(".sra-mark");
      Array.prototype.forEach.call(items, function (li, i) {
        li.querySelector(".sra-mark__n").textContent = "Hint " + (i + 1) + (i === items.length - 1 ? "+" : "");
        li.querySelector("input").setAttribute("aria-label", "Hint " + (i + 1) + " mark in minutes");
      });
      if (!items.length) {
        var empty = document.createElement("li");
        empty.className = "text-muted small sra-marks__none";
        empty.textContent = "No marks: hints are available as usual.";
        $("sra-marks").appendChild(empty);
      } else {
        var none = $("sra-marks").querySelector(".sra-marks__none");
        if (none) none.remove();
      }
    }

    $("sra-mark-add").addEventListener("click", function () {
      var none = $("sra-marks").querySelector(".sra-marks__none");
      if (none) none.remove();
      var inputs = $("sra-marks").querySelectorAll('[data-k="mark"]');
      var last = inputs.length ? Number(inputs[inputs.length - 1].value) || 0 : 0;
      var input = addMark(null);
      input.value = String(last + 10);
      input.focus();
    });

    $("sra-cats").addEventListener("change", function (e) {
      if (e.target.getAttribute("data-k") === "exclude") {
        e.target.closest("tr").classList.toggle("sra-excluded", e.target.checked);
      }
    });

    function collect() {
      var out = {
        lead_in_seconds: seconds($("sra-set-lead")),
        wave_seconds: seconds($("sra-set-wave")),
        rest_seconds: seconds($("sra-set-rest")),
        draw_seconds: seconds($("sra-set-draw")),
        disable_fast_solve_detector: $("sra-fastsolve").checked,
      };
      ["lead_in_seconds", "wave_seconds", "rest_seconds", "draw_seconds"].forEach(function (k) {
        if (out[k] == null) throw new Error("Lead-in, wave, rest and draw times are required.");
      });
      if (out.wave_seconds < 1) throw new Error("A wave must last at least one second.");
      var spin = Number($("sra-set-spin").value);
      if (!isFinite(spin) || spin < 0 || spin > 120) throw new Error("The draw animation must be between 0 and 120 seconds.");
      out.spin_duration_ms = Math.round(spin * 1000);

      var marks = [];
      Array.prototype.forEach.call($("sra-marks").querySelectorAll('[data-k="mark"]'), function (input) {
        var v = seconds(input);
        if (v != null) marks.push(v);
      });
      marks.sort(function (a, b) {
        return a - b;
      });
      out.hint_marks = marks;

      var excluded = [];
      var overrides = {};
      Array.prototype.forEach.call($("sra-cats").querySelectorAll("tr[data-cat]"), function (tr) {
        var name = tr.getAttribute("data-cat");
        if (tr.querySelector('[data-k="exclude"]').checked) excluded.push(name);
        var w = seconds(tr.querySelector('[data-k="wave"]'));
        var r = seconds(tr.querySelector('[data-k="rest"]'));
        if (w != null && w < 1) throw new Error(name + ": a wave must last at least one second.");
        if (w != null || r != null) overrides[name] = { wave_seconds: w, rest_seconds: r };
      });
      if (settings && Array.isArray(settings.solve_bonuses)) {
        out.solve_bonuses = Array.prototype.map.call(document.querySelectorAll("[data-sra-bonus]"), function (input) {
          var v = String(input.value).trim();
          var n = v === "" ? 0 : Number(v);
          if (!isFinite(n) || n < 0 || Math.floor(n) !== n) {
            throw new Error("Solve bonuses must be whole numbers of points, 0 or more.");
          }
          return n;
        });
      }
      out.excluded_categories = excluded;
      out.overrides = overrides;
      return out;
    }

    $("sra-settings").addEventListener("submit", function (e) {
      e.preventDefault();
      var err = $("sra-settings-error");
      var ok = $("sra-settings-ok");
      show(err, "");
      var body;
      try {
        body = collect();
      } catch (ex) {
        show(err, ex.message);
        return;
      }
      var btn = $("sra-save");
      btn.disabled = true;
      api("PATCH", API + "/admin/settings", body)
        .then(function (json) {
          var data = json.data || {};
          settings = data.settings || data;
          if (data.categories) categories = normCategories(data.categories);
          fillSettings();
          flash(ok, err, "Settings saved. Changes apply from the next phase.");
          renderState();
        })
        .catch(function (ex) {
          show(err, ex.message);
        })
        .then(function () {
          btn.disabled = false;
        });
    });


    /* ------------------------------------------------------------------ boot */

    Promise.all([loadSettings(), loadState()]).then(function () {
      if (state && state.start_at && !$("sra-schedule-at").value) {
        $("sra-schedule-at").value = toLocalInput(state.start_at / 1000);
      }
    });
    setInterval(tick, 1000);
    setInterval(function () {
      if (!document.hidden) loadState();
    }, 2000);
  }
})();
