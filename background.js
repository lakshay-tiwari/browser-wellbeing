// Browser Wellbeing background service worker.
//
// Tracks how long the focused tab of the focused Chrome window stays on each
// site. The running session lives in chrome.storage.session (so it survives
// the service worker being stopped) and is flushed into chrome.storage.local,
// keyed by local date: { "2026-12-21": { "youtube.com": 1234 } } (seconds).

import {
  dateKey,
  domainFromUrl,
  formatDuration,
  isDateKey,
  nextMidnight,
  nextTimeOfDay,
} from "./shared/util.js";
import { getSettings, isExcluded } from "./shared/settings.js";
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
const PRUNE_ALARM = "prune";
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
  queue = run.catch((err) => console.error("Browser Wellbeing:", err));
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
  const { idleThreshold, excludedSites } = await getSettings();
  const idleState = await chrome.idle.queryState(idleThreshold);
  if (idleState === "locked") return null;

  let win;
  try {
    win = await chrome.windows.getLastFocused({ windowTypes: ["normal", "popup"] });
  } catch {
    return null;
  }
  if (!win || !win.focused) return null;
  if (win.incognito) return null; // never track private browsing
  const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
  if (!tab || tab.incognito) return null;
  const domain = domainFromUrl(tab.url);
  if (!domain || isExcluded(domain, excludedSites)) return null;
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
    console.warn("Browser Wellbeing: notification failed", err);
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
    console.warn("Browser Wellbeing: could not block tab", err);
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
// Data housekeeping

/** Deletes per-day data older than settings.retentionDays. */
async function prune() {
  const { retentionDays } = await getSettings();
  const days = Math.max(1, Number(retentionDays) || 90);
  const now = new Date();
  const cutoff = dateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1));
  const keys = Object.keys(await chrome.storage.local.get(null));
  const old = keys.filter((k) => isDateKey(k) && k < cutoff);
  if (old.length) await chrome.storage.local.remove(old);
  return old.length;
}

const isFiniteSeconds = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;
const DOMAIN_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/;

/**
 * Imports a JSON export (see settings.js export). For the same date and
 * site the imported value replaces the stored one, so importing the same
 * file twice changes nothing. Settings, categories and limits are merged.
 */
async function importData(data) {
  if (!data || typeof data !== "object" || typeof data.days !== "object" || !data.days) {
    throw new Error("This file is not a Browser Wellbeing export.");
  }
  const updates = {};
  let entries = 0;
  const keys = Object.keys(data.days).filter(isDateKey);
  const stored = await chrome.storage.local.get(keys);
  for (const key of keys) {
    const day = { ...(stored[key] || {}) };
    for (const [domain, sec] of Object.entries(data.days[key] || {})) {
      if (!DOMAIN_RE.test(domain) || !isFiniteSeconds(sec)) continue;
      day[domain] = Math.round(sec);
      entries++;
    }
    updates[key] = day;
  }
  const pickValid = (obj, valid) =>
    Object.fromEntries(Object.entries(obj || {}).filter(([k, v]) => DOMAIN_RE.test(k) && valid(v)));
  const current = await chrome.storage.local.get(["settings", "categoryOverrides", "limits"]);
  if (data.categoryOverrides && typeof data.categoryOverrides === "object") {
    updates.categoryOverrides = {
      ...(current.categoryOverrides || {}),
      ...pickValid(data.categoryOverrides, (v) => typeof v === "string"),
    };
  }
  if (data.limits && typeof data.limits === "object") {
    updates.limits = {
      ...(current.limits || {}),
      ...pickValid(data.limits, (v) => Number.isFinite(v) && v > 0 && v <= 1440),
    };
  }
  if (data.settings && typeof data.settings === "object") {
    const { idleThreshold, summaryTime, notificationsEnabled, excludedSites, retentionDays, showFavicons } =
      data.settings;
    const s = {};
    if (Number.isFinite(idleThreshold) && idleThreshold >= 15) s.idleThreshold = idleThreshold;
    if (typeof summaryTime === "string" && /^\d{2}:\d{2}$/.test(summaryTime)) s.summaryTime = summaryTime;
    if (typeof notificationsEnabled === "boolean") s.notificationsEnabled = notificationsEnabled;
    if (typeof showFavicons === "boolean") s.showFavicons = showFavicons;
    if (Number.isFinite(retentionDays) && retentionDays >= 1) s.retentionDays = retentionDays;
    if (Array.isArray(excludedSites)) s.excludedSites = excludedSites.filter((d) => typeof d === "string" && DOMAIN_RE.test(d));
    updates.settings = { ...(current.settings || {}), ...s };
  }
  await chrome.storage.local.set(updates);
  return { days: keys.length, entries };
}

/** Deletes everything Browser Wellbeing has stored, and restarts tracking from zero. */
async function deleteAll() {
  await chrome.storage.local.clear();
  await chrome.storage.session.clear();
  await chrome.alarms.clear(LIMIT_ALARM);
  await scheduleSummary({ force: true });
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
    await notify("summary", "Browser Wellbeing: your day", "No browsing time recorded today.");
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

async function ensureAlarm() {
  if (!(await chrome.alarms.get(FLUSH_ALARM))) {
    await chrome.alarms.create(FLUSH_ALARM, { periodInMinutes: 1 });
  }
  if (!(await chrome.alarms.get(PRUNE_ALARM))) {
    await chrome.alarms.create(PRUNE_ALARM, { delayInMinutes: 1, periodInMinutes: 6 * 60 });
  }
}

// ---------------------------------------------------------------------------
// Listeners (registered synchronously at top level, as MV3 requires).

chrome.tabs.onActivated.addListener(() => refresh());
chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  // URL changes, and audio starting/stopping (matters while idle).
  if (tab.active && (changeInfo.url || changeInfo.audible !== undefined)) refresh();
});
chrome.tabs.onRemoved.addListener(() => refresh());
chrome.tabs.onReplaced.addListener(() => refresh()); // prerendered/discarded tabs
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
    if (changes.settings.oldValue?.retentionDays !== changes.settings.newValue?.retentionDays) {
      enqueue(prune);
    }
    refresh();
  }
  if (changes.limits) refresh(); // a new limit may already be exceeded
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === FLUSH_ALARM || alarm.name === LIMIT_ALARM) {
    refresh();
  } else if (alarm.name === SUMMARY_ALARM) {
    // A summary missed while Chrome was closed is stale by the next launch.
    const late = Date.now() - (alarm.scheduledTime || Date.now()) > 2 * 60 * 60 * 1000;
    (late ? Promise.resolve() : sendSummary()).finally(() => scheduleSummary({ force: true }));
  } else if (alarm.name === PRUNE_ALARM) {
    enqueue(prune);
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
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false; // only our own pages
  const reply = (promise) => {
    promise.then(
      (result) => sendResponse({ ok: true, ...result }),
      (err) => sendResponse({ ok: false, error: err?.message || String(err) })
    );
    return true; // async response
  };
  if (msg?.type === "importData") {
    return reply(enqueue(() => importData(msg.data)).then(async (r) => (await refresh(), r)));
  }
  if (msg?.type === "deleteAll") {
    return reply(enqueue(deleteAll).then(() => refresh()).then(() => ({})));
  }
  if (msg?.type === "prune") {
    return reply(enqueue(prune).then((removed) => ({ removed })));
  }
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

// Debug helper for the service worker console: `await wellbeingDump()`.
self.wellbeingDump = async () => {
  await refresh();
  const data = await chrome.storage.local.get(null);
  const session = await chrome.storage.session.get(null);
  console.log({ data, session });
  return { data, session };
};
// Resolves once every queued state change has finished (used by tests).
self.wellbeingIdle = () => enqueue(() => {});

ensureAlarm();
scheduleSummary();
