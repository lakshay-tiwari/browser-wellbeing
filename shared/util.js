// Shared helpers used by the service worker and the extension pages.

/** Local-time date key, e.g. "2026-12-21" (not UTC). */
export function dateKey(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** True if a chrome.storage.local key is a per-day data key. */
export function isDateKey(key) {
  return DATE_KEY_RE.test(key);
}

/** Timestamp (ms) of the next local midnight after `ms`. */
export function nextMidnight(ms) {
  const d = new Date(ms);
  d.setHours(24, 0, 0, 0);
  return d.getTime();
}

/**
 * Turns a URL into the domain we track, or null if it should not be tracked.
 * Only http(s) pages count; "www." is stripped.
 */
export function domainFromUrl(url) {
  if (!url) return null;
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  let host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return null;
  if (host.startsWith("www.")) host = host.slice(4);
  return host;
}

/** 3725 -> "1h 2m", 720 -> "12m", 45 -> "45s". */
export function formatDuration(totalSeconds) {
  const s = Math.max(0, Math.round(totalSeconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}

/**
 * Cleans up a site typed by the user ("https://www.Instagram.com/foo",
 * "instagram.com") into the domain form we store ("instagram.com").
 * Returns null if it doesn't look like a domain.
 */
export function normalizeDomainInput(input) {
  let text = String(input || "").trim().toLowerCase();
  if (!text) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//.test(text)) text = `https://${text}`;
  const domain = domainFromUrl(text);
  if (!domain || !/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(domain)) return null;
  return domain;
}

/** "21:00" -> the next Date at that local time (today if still ahead, else tomorrow). */
export function nextTimeOfDay(hhmm, now = new Date()) {
  const [h, m] = String(hhmm || "21:00").split(":").map(Number);
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h || 0, m || 0, 0, 0);
  if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1);
  return d;
}
