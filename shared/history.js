// Pure helpers that turn stored per-day data into ranges, totals and
// comparisons. No chrome.* calls here, so they're easy to test.

import { dateKey, isDateKey, formatDuration } from "./util.js";
import { CATEGORIES, CATEGORY_BY_ID, categoryFor } from "./categories.js";

/** The `n` date keys ending with `end` (inclusive), oldest first. */
export function lastNDays(n, end = new Date()) {
  const keys = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(end.getFullYear(), end.getMonth(), end.getDate() - i);
    keys.push(dateKey(d));
  }
  return keys;
}

/** Only the { "YYYY-MM-DD": {...} } entries of a storage dump. */
export function pickDays(storage) {
  const days = {};
  for (const [k, v] of Object.entries(storage || {})) if (isDateKey(k) && v) days[k] = v;
  return days;
}

export function dayTotal(day) {
  return Object.values(day || {}).reduce((a, b) => a + b, 0);
}

/**
 * Totals for the given date keys:
 * { total, bySite: {domain: s}, byCat: {cat: s}, perDay: [{ key, total, byCat }], activeDays }
 */
export function aggregate(days, keys, overrides = {}) {
  const bySite = {};
  const byCat = Object.fromEntries(CATEGORIES.map((c) => [c.id, 0]));
  const perDay = [];
  let total = 0;
  let activeDays = 0;
  for (const key of keys) {
    const day = days[key] || {};
    const dayByCat = Object.fromEntries(CATEGORIES.map((c) => [c.id, 0]));
    let dTotal = 0;
    for (const [domain, sec] of Object.entries(day)) {
      const cat = categoryFor(domain, overrides);
      bySite[domain] = (bySite[domain] || 0) + sec;
      byCat[cat] += sec;
      dayByCat[cat] += sec;
      dTotal += sec;
    }
    if (dTotal > 0) activeDays++;
    total += dTotal;
    perDay.push({ key, total: dTotal, byCat: dayByCat });
  }
  return { total, bySite, byCat, perDay, activeDays };
}

function percentChange(value, baseline) {
  if (!baseline) return null;
  return Math.round(((value - baseline) / baseline) * 100);
}

function describeChange(pct, what) {
  if (pct === null) return null;
  if (Math.abs(pct) < 5) return `about the same as ${what}`;
  return `${Math.abs(pct)}% ${pct > 0 ? "more" : "less"} than ${what}`;
}

/**
 * Plain-language comparisons, e.g.
 * "Social: 2h 10m today, 35% more than your 7-day average".
 * rangeDays: 1 (today) or N (the last N days vs the N days before).
 * Returns [{ text, direction: "up" | "down" | "flat" | null, category }].
 */
export function insights(days, rangeDays, overrides = {}, today = new Date()) {
  const out = [];
  const push = (label, value, baseline, suffix, what, category) => {
    const pct = percentChange(value, baseline);
    const change = describeChange(pct, what);
    if (!change) return;
    out.push({
      text: `${label}: ${formatDuration(value)}${suffix}, ${change}`,
      direction: pct === null ? null : Math.abs(pct) < 5 ? "flat" : pct > 0 ? "up" : "down",
      category,
    });
  };

  if (rangeDays === 1) {
    const todayKey = dateKey(today);
    const cur = aggregate(days, [todayKey], overrides);
    const prevKeys = lastNDays(8, today).slice(0, 7);
    const prev = aggregate(days, prevKeys, overrides);
    const n = prev.activeDays;
    if (!n) return out;
    const what = "your 7-day average";
    push("Total", cur.total, prev.total / n, " today", what, null);
    for (const c of CATEGORIES) {
      if (cur.byCat[c.id] === 0 && prev.byCat[c.id] === 0) continue;
      push(c.name, cur.byCat[c.id], prev.byCat[c.id] / n, " today", what, c.id);
    }
  } else {
    const keys = lastNDays(rangeDays * 2, today);
    const prev = aggregate(days, keys.slice(0, rangeDays), overrides);
    const cur = aggregate(days, keys.slice(rangeDays), overrides);
    if (!prev.activeDays || !cur.activeDays) return out;
    const what = `the previous ${rangeDays} days`;
    push("Daily average", cur.total / cur.activeDays, prev.total / prev.activeDays, " a day", what, null);
    for (const c of CATEGORIES) {
      if (cur.byCat[c.id] === 0 && prev.byCat[c.id] === 0) continue;
      push(c.name, cur.byCat[c.id] / cur.activeDays, prev.byCat[c.id] / prev.activeDays, " a day", what, c.id);
    }
  }
  return out;
}

export function categoryName(id) {
  return CATEGORY_BY_ID[id]?.name ?? "Other";
}
