// TabTime background service worker.
//
// Tracks how long the focused tab of the focused Chrome window stays on each
// site. The running session lives in chrome.storage.session (so it survives
// the service worker being stopped) and is flushed into chrome.storage.local,
// keyed by local date: { "2026-12-21": { "youtube.com": 1234 } } (seconds).

import { dateKey, domainFromUrl, nextMidnight } from "./shared/util.js";
import { getSettings } from "./shared/settings.js";

const FLUSH_ALARM = "flush";
// If more time than this passed since we last looked (e.g. the computer was
// asleep and the alarm could not fire), don't credit the gap.
const MAX_GAP_MS = 3 * 60 * 1000;

// ---------------------------------------------------------------------------
// Serial queue: every state change runs one at a time, so overlapping events
// can't read and write storage on top of each other.
let queue = Promise.resolve();
function enqueue(fn) {
  const run = queue.then(fn);
  queue = run.catch((err) => console.error("TabTime:", err));
  return run;
}

// ---------------------------------------------------------------------------
// Session state: { domain, tabId, windowId, start, lastCheck } or null.

async function getCurrent() {
  const { current } = await chrome.storage.session.get("current");
  return current || null;
}

async function setCurrent(current) {
  await chrome.storage.session.set({ current: current || null });
}

/**
 * Adds whole seconds between startMs and endMs to `domain`, splitting the time
 * across local days if the span crosses midnight. Returns the timestamp up to
 * which time was credited (leftover milliseconds are carried, not lost).
 */
async function addTime(domain, startMs, endMs) {
  const seconds = Math.floor((endMs - startMs) / 1000);
  if (seconds <= 0) return startMs;
  const creditedEnd = startMs + seconds * 1000;

  const perDay = {};
  for (let t = startMs; t < creditedEnd; ) {
    const segEnd = Math.min(nextMidnight(t), creditedEnd);
    const key = dateKey(new Date(t));
    perDay[key] = (perDay[key] || 0) + (segEnd - t);
    t = segEnd;
  }

  const keys = Object.keys(perDay);
  const stored = await chrome.storage.local.get(keys);
  const updates = {};
  for (const key of keys) {
    const day = stored[key] || {};
    day[domain] = (day[domain] || 0) + Math.round(perDay[key] / 1000);
    updates[key] = day;
  }
  await chrome.storage.local.set(updates);
  return creditedEnd;
}

/**
 * Credits the running session up to `now` (or up to `until`, if given and
 * earlier, e.g. when the user went idle a while ago) and keeps it running.
 */
async function commit(now, until = now) {
  const cur = await getCurrent();
  if (!cur) return null;
  const end = Math.max(cur.start, Math.min(until, now, (cur.lastCheck || cur.start) + MAX_GAP_MS));
  const credited = await addTime(cur.domain, cur.start, end);
  const next = { ...cur, start: end < now ? now : credited, lastCheck: now };
  await setCurrent(next);
  return next;
}

/**
 * What should be tracked right now, or null. Nothing is tracked while the
 * screen is locked, or while the user is idle, unless the active tab is
 * playing audio (watching a video is real time spent).
 */
async function computeTarget() {
  const { idleThreshold } = await getSettings();
  const idleState = await chrome.idle.queryState(idleThreshold);
  if (idleState === "locked") return null;

  let win;
  try {
    win = await chrome.windows.getLastFocused({ windowTypes: ["normal", "popup"] });
  } catch {
    return null;
  }
  if (!win || !win.focused) return null;
  const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
  if (!tab) return null;
  const domain = domainFromUrl(tab.url);
  if (!domain) return null;
  if (idleState === "idle" && !tab.audible) return null;
  return { domain, tabId: tab.id, windowId: win.id };
}

/**
 * Credits elapsed time, then re-reads which tab/site is being looked at.
 * `idleSince`: when the user went idle, so the idle threshold itself is not
 * counted as browsing time.
 */
function refresh({ idleSince } = {}) {
  return enqueue(async () => {
    const now = Date.now();
    const target = await computeTarget();
    const cur = await commit(now, !target && idleSince ? idleSince : now);
    if (cur && target && cur.domain === target.domain && cur.tabId === target.tabId) {
      return; // still on the same site in the same tab
    }
    await setCurrent(target ? { ...target, start: now, lastCheck: now } : null);
  });
}

function ensureAlarm() {
  return chrome.alarms.get(FLUSH_ALARM).then((alarm) => {
    if (!alarm) return chrome.alarms.create(FLUSH_ALARM, { periodInMinutes: 1 });
  });
}

// ---------------------------------------------------------------------------
// Listeners (registered synchronously at top level, as MV3 requires).

chrome.tabs.onActivated.addListener(() => refresh());
chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  // URL changes, and audio starting/stopping (matters while idle).
  if (tab.active && (changeInfo.url || changeInfo.audible !== undefined)) refresh();
});
chrome.tabs.onRemoved.addListener(() => refresh());
chrome.windows.onFocusChanged.addListener(() => refresh());

chrome.idle.onStateChanged.addListener(async (state) => {
  if (state === "idle") {
    const { idleThreshold } = await getSettings();
    refresh({ idleSince: Date.now() - idleThreshold * 1000 });
  } else {
    refresh();
  }
});

async function applyIdleThreshold() {
  const { idleThreshold } = await getSettings();
  chrome.idle.setDetectionInterval(Math.max(15, Number(idleThreshold) || 60));
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.settings) {
    applyIdleThreshold();
    refresh();
  }
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === FLUSH_ALARM) refresh();
});

// Extension pages ask the worker to credit the running session before they
// read storage, so what they show includes the live, not-yet-flushed time.
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "flush") {
    refresh().then(
      async () => {
        const cur = await getCurrent();
        sendResponse({ ok: true, current: cur ? cur.domain : null });
      },
      (err) => sendResponse({ ok: false, error: String(err) })
    );
    return true; // async response
  }
  return false;
});

chrome.runtime.onInstalled.addListener(() => {
  ensureAlarm();
  refresh();
});
chrome.runtime.onStartup.addListener(() => {
  ensureAlarm();
  refresh();
});

applyIdleThreshold();

// Debug helper for the service worker console: `await tabtimeDump()`.
self.tabtimeDump = async () => {
  await refresh();
  const data = await chrome.storage.local.get(null);
  const session = await chrome.storage.session.get(null);
  console.log({ data, session });
  return { data, session };
};
// Resolves once every queued state change has finished (used by tests).
self.tabtimeIdle = () => enqueue(() => {});

ensureAlarm();
