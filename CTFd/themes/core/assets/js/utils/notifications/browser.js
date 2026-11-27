import Alpine from "alpinejs";
import CTFd from "../../index";

// Native browser (Web Notifications API) delivery of admin notifications.
//
// Notifications arrive through the /events stream and are rendered by
// CTFd.events.render(). We hook that call so an opted-in player also gets an
// OS-level notification, which shows even when the tab is in the background.
//
// Opt-in is per browser: permission must be requested from a user gesture
// (the toggle on the notifications page), never on page load.

const PREF_KEY = "ctfd:browser-notifications";
const SHOWN_KEY = "ctfd:browser-notifications:shown";
const MAX_SHOWN = 100;
const MAX_BODY = 300;

function storageGet(key) {
  try {
    return window.localStorage.getItem(key);
  } catch (e) {
    return null;
  }
}

function storageSet(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch (e) {
    // Storage may be blocked (private mode); notifications still work for this page
  }
}

export function getStatus() {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return "unsupported";
  }
  // The API only exists on HTTPS (and localhost)
  if (window.isSecureContext === false) {
    return "insecure";
  }
  if (Notification.permission === "denied") {
    return "denied";
  }
  if (Notification.permission === "granted" && storageGet(PREF_KEY) === "on") {
    return "enabled";
  }
  return "disabled";
}

function requestPermission() {
  return new Promise(resolve => {
    let settled = false;
    const done = permission => {
      if (!settled) {
        settled = true;
        resolve(permission || Notification.permission);
      }
    };
    try {
      // Older Safari only supports the callback form
      const result = Notification.requestPermission(done);
      if (result && typeof result.then === "function") {
        result.then(done, () => done(Notification.permission));
      }
    } catch (e) {
      done(Notification.permission);
    }
  });
}

function getIcon() {
  const link = document.querySelector("link[rel~='icon']");
  return link ? link.href : undefined;
}

function toPlainText(html) {
  if (!html) {
    return "";
  }
  let text = "";
  try {
    // DOMParser does not execute scripts or load resources
    const doc = new DOMParser().parseFromString(String(html), "text/html");
    text = doc.body ? doc.body.textContent || "" : "";
  } catch (e) {
    text = String(html);
  }
  text = text.replace(/\s+/g, " ").trim();
  if (text.length > MAX_BODY) {
    text = text.slice(0, MAX_BODY - 1).trimEnd() + "…";
  }
  return text;
}

function readShown() {
  try {
    const shown = JSON.parse(storageGet(SHOWN_KEY) || "[]");
    return Array.isArray(shown) ? shown : [];
  } catch (e) {
    return [];
  }
}

// Remember which notifications were already shown, for tabs that receive the
// event late (e.g. after reconnecting).
function claim(id) {
  if (id === undefined || id === null) {
    return true;
  }
  const key = String(id);
  const shown = readShown();
  if (shown.includes(key)) {
    return false;
  }
  shown.push(key);
  storageSet(SHOWN_KEY, JSON.stringify(shown.slice(-MAX_SHOWN)));
  return true;
}

// Every open tab receives the event at nearly the same moment, and
// localStorage is not synchronously shared between tab processes. A Web Lock
// held for a few seconds lets exactly one tab show the notification. The
// shared `tag` is a last resort: the browser replaces a notification with the
// same tag instead of showing a second one.
const LOCK_HOLD_MS = 10000;

function claimAcrossTabs(id, callback) {
  const once = () => {
    if (claim(id)) {
      callback();
    }
  };
  const locks = navigator.locks;
  if (id === undefined || id === null || !locks || !locks.request) {
    once();
    return;
  }
  locks
    .request(`ctfd-browser-notification-${id}`, { ifAvailable: true }, lock => {
      if (!lock) {
        // Another tab is showing this notification
        return null;
      }
      once();
      return new Promise(resolve => setTimeout(resolve, LOCK_HOLD_MS));
    })
    .catch(once);
}

function show(title, options) {
  try {
    const notification = new Notification(title, options);
    notification.onclick = () => {
      try {
        window.focus();
      } catch (e) {}
      notification.close();
    };
    return notification;
  } catch (e) {
    // e.g. Chrome on Android only allows notifications from a service worker
    return null;
  }
}

export function showBrowserNotification(data) {
  if (!data || getStatus() !== "enabled") {
    return null;
  }
  // "background" notifications are meant to be silent, only bumping the counter
  if (data.type === "background") {
    return null;
  }

  const title = String(data.title || "").trim() || document.title || "CTFd";
  const options = {
    body: toPlainText(data.html || data.content),
    tag: `ctfd-notification-${data.id}`,
    icon: getIcon(),
    silent: data.sound === false,
  };
  claimAcrossTabs(data.id, () => show(title, options));
  return true;
}

export async function enableBrowserNotifications() {
  const status = getStatus();
  if (status === "unsupported" || status === "insecure") {
    return status;
  }
  const permission = await requestPermission();
  if (permission !== "granted") {
    return getStatus();
  }
  storageSet(PREF_KEY, "on");
  show(document.title || "CTFd", {
    body: "Browser notifications are on. Notifications from the organizers will appear here.",
    tag: "ctfd-notification-enabled",
    icon: getIcon(),
  });
  return getStatus();
}

export function disableBrowserNotifications() {
  storageSet(PREF_KEY, "off");
  return getStatus();
}

function installRenderHook() {
  const events = CTFd.events;
  if (!events || events._browserNotificationsInstalled) {
    return;
  }
  const render = events.render;
  events.render = data => {
    try {
      showBrowserNotification(data);
    } catch (e) {}
    return render(data);
  };
  events._browserNotificationsInstalled = true;
}

export default () => {
  installRenderHook();

  CTFd._functions.events.eventBrowserNotification = showBrowserNotification;

  // <div x-data="browserNotifications"> ... </div>
  Alpine.data("browserNotifications", () => ({
    status: getStatus(),
    busy: false,

    init() {
      // Follow permission changes made in the browser's site settings
      try {
        navigator.permissions
          .query({ name: "notifications" })
          .then(permission => {
            permission.onchange = () => {
              this.status = getStatus();
            };
          })
          .catch(() => {});
      } catch (e) {}
    },

    get enabled() {
      return this.status === "enabled";
    },

    get available() {
      return this.status === "enabled" || this.status === "disabled";
    },

    async toggle() {
      if (this.busy) {
        return;
      }
      if (this.enabled) {
        this.status = disableBrowserNotifications();
        return;
      }
      this.busy = true;
      try {
        this.status = await enableBrowserNotifications();
      } finally {
        this.busy = false;
      }
    },
  }));
};
