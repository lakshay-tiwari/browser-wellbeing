// Builds Browser Wellbeing exports. Pure functions, so they can be tested.

import { isDateKey } from "./util.js";
import { categoryFor, CATEGORY_BY_ID } from "./categories.js";

export const EXPORT_FORMAT = 1;

function csvCell(value) {
  const s = String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** CSV with one row per date and site: date,domain,category,seconds. */
export function toCsv(storage) {
  const overrides = storage.categoryOverrides || {};
  const rows = [["date", "domain", "category", "seconds"]];
  const dates = Object.keys(storage).filter(isDateKey).sort();
  for (const date of dates) {
    const day = storage[date] || {};
    for (const domain of Object.keys(day).sort((a, b) => day[b] - day[a])) {
      rows.push([date, domain, CATEGORY_BY_ID[categoryFor(domain, overrides)].name, day[domain]]);
    }
  }
  return rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

/** Everything needed to restore Browser Wellbeing elsewhere (see importData in background.js). */
export function toJson(storage, now = new Date()) {
  const days = {};
  for (const key of Object.keys(storage).filter(isDateKey).sort()) days[key] = storage[key];
  return {
    app: "Browser Wellbeing",
    format: EXPORT_FORMAT,
    exportedAt: now.toISOString(),
    settings: storage.settings || {},
    categoryOverrides: storage.categoryOverrides || {},
    limits: storage.limits || {},
    days,
  };
}
