// TabTime background service worker.
//
// Tracks how long the focused tab of the focused Chrome window stays on each
// site. The running session lives in chrome.storage.session (so it survives
// the service worker being stopped) and is flushed into chrome.storage.local,
// keyed by local date: { "2026-12-21": { "youtube.com": 1234 } } (seconds).

import { dateKey, domainFromUrl, formatDuration, nextMidnight, nextTimeOfDay } from "./shared/util.js";
import { getSettings } from "./shared/settings.js";
import { getOverrides, totalsByCategory, wastedSeconds } from "./shared/categories.js";
import {
  SNOOZE_MINUTES,
  WARN_FRACTION,
  findLimit,
  getLimitState,
  getLimits,
  saveLimitState,
  usageFor,
} from "./shared/limits.js";

const FLUSH_ALARM = "flush";
const LIMIT_ALARM = "limitCheck";
const SUMMARY_ALARM = "dailySummary";
const ICON_URL = "icons/icon128.png";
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
  return { domain, tabId: tab.id, windowId: win.id, url: tab.url };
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
    const same = cur && target && cur.domain === target.domain && cur.tabId === target.tabId;
    if (!same) {
      await setCurrent(target ? { ...target, start: now, lastCheck: now } : null);
    }
    await checkLimits(target, now);
  });
}

// ---------------------------------------------------------------------------
// Daily limits

async function notify(id, title, message) {
  const { notificationsEnabled } = await getSettings();
  if (!notificationsEnabled) return;
  try {
    await chrome.notifications.create(id, {
      type: "basic",
      iconUrl: chrome.runtime.getURL(ICON_URL),
      title,
      message,
      priority: 1,
    });
  } catch (err) {
    console.warn("TabTime: notification failed", err);
  }
}

/**
 * Warns at 80% of a site's daily limit and sends the tab to blocked.html at
 * 100% (unless the one daily 5-minute snooze is running). Also schedules an
 * alarm for the moment the next threshold will be reached.
 */
async function checkLimits(target, now) {
  const limits = await getLimits();
  const match = target && findLimit(target.domain, limits);
  if (!match) {
    await chrome.alarms.clear(LIMIT_ALARM);
    return;
  }
  const key = dateKey(new Date(now));
  const { [key]: day = {} } = await chrome.storage.local.get(key);
  const used = usageFor(match.domain, day);
  const limitSec = match.minutes * 60;
  const state = await getLimitState();
  const snoozeUntil = state.snoozeUntil[match.domain] || 0;

  let nextCheck;
  if (used >= limitSec) {
    if (now >= snoozeUntil) {
      await blockTab(target, match.domain);
      await chrome.alarms.clear(LIMIT_ALARM);
      return;
    }
    nextCheck = snoozeUntil;
  } else {
    const warnAt = limitSec * WARN_FRACTION;
    if (used >= warnAt) {
      if (!state.warned[match.domain]) {
        state.warned[match.domain] = true;
        await saveLimitState(state);
        await notify(
          `limit-warn:${match.domain}`,
          `${formatDuration(limitSec - used)} left on ${match.domain}`,
          `You've used ${formatDuration(used)} of your ${formatDuration(limitSec)} daily limit.`
        );
      }
      nextCheck = now + (limitSec - used) * 1000;
    } else {
      nextCheck = now + (warnAt - used) * 1000;
    }
  }
  await chrome.alarms.create(LIMIT_ALARM, { when: Math.max(nextCheck, now + 1000) });
}

async function blockTab(target, limitDomain) {
  const url = chrome.runtime.getURL(
    `blocked.html?domain=${encodeURIComponent(limitDomain)}&url=${encodeURIComponent(target.url || "")}`
  );
  await setCurrent(null); // stop counting right away
  try {
    await chrome.tabs.update(target.tabId, { url });
  } catch (err) {
    console.warn("TabTime: could not block tab", err);
  }
}

/** Grants the once-a-day "5 more minutes" for a site. */
async function snooze(domain) {
  const state = await getLimitState();
  if (state.snoozeUsed[domain]) return { ok: false, reason: "used" };
  state.snoozeUsed[domain] = true;
  state.snoozeUntil[domain] = Date.now() + SNOOZE_MINUTES * 60 * 1000;
  await saveLimitState(state);
  return { ok: true, until: state.snoozeUntil[domain] };
}

// ---------------------------------------------------------------------------
// Daily summary notification

async function scheduleSummary({ force = false } = {}) {
  if (!force && (await chrome.alarms.get(SUMMARY_ALARM))) return;
  const { summaryTime } = await getSettings();
  await chrome.alarms.create(SUMMARY_ALARM, { when: nextTimeOfDay(summaryTime).getTime() });
}

async function sendSummary() {
  await refresh(); // include the running session
  const key = dateKey();
  const { [key]: day = {} } = await chrome.storage.local.get(key);
  const total = Object.values(day).reduce((a, b) => a + b, 0);
  if (total === 0) {
    await notify("summary", "TabTime: your day", "No browsing time recorded today.");
    return;
  }
  const top = Object.entries(day)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([d, sec], i) => `${i + 1}. ${d} (${formatDuration(sec)})`)
    .join("\n");
  const wasted = wastedSeconds(totalsByCategory(day, await getOverrides()));
  await notify(
    "summary",
    `Today: ${formatDuration(total)} online`,
    `${top}\nWasted time: ${formatDuration(wasted)}`
  );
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
  if (area !== "local") return;
  if (changes.settings) {
    applyIdleThreshold();
    const before = changes.settings.oldValue?.summaryTime;
    const after = changes.settings.newValue?.summaryTime;
    if (before !== after) scheduleSummary({ force: true });
    refresh();
  }
  if (changes.limits) refresh(); // a new limit may already be exceeded
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === FLUSH_ALARM || alarm.name === LIMIT_ALARM) {
    refresh();
  } else if (alarm.name === SUMMARY_ALARM) {
    sendSummary().finally(() => scheduleSummary({ force: true }));
  }
});

chrome.notifications.onClicked.addListener((id) => {
  if (id === "summary" || id.startsWith("limit-")) {
    chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html") });
    chrome.notifications.clear(id);
  }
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
  if (msg?.type === "snooze" && typeof msg.domain === "string") {
    enqueue(() => snooze(msg.domain)).then(sendResponse, (err) =>
      sendResponse({ ok: false, error: String(err) })
    );
    return true;
  }
  return false;
});

chrome.runtime.onInstalled.addListener(() => {
  ensureAlarm();
  scheduleSummary();
  refresh();
});
chrome.runtime.onStartup.addListener(() => {
  ensureAlarm();
  scheduleSummary();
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
scheduleSummary();
