// Daily time limits per site, stored in chrome.storage.local:
//   limits:     { "instagram.com": 30 }           (minutes per day)
//   limitState: { date, warned: {domain: true}, snoozeUsed: {domain: true},
//                 snoozeUntil: {domain: ms} }      (reset every day)

import { domainLevels } from "./categories.js";
import { dateKey } from "./util.js";

export const SNOOZE_MINUTES = 5;
export const WARN_FRACTION = 0.8;

export async function getLimits() {
  const { limits } = await chrome.storage.local.get("limits");
  return limits || {};
}

/** Sets a limit in minutes, or removes it when minutes is falsy. */
export async function setLimit(domain, minutes) {
  const limits = await getLimits();
  if (minutes > 0) limits[domain] = Math.round(minutes);
  else delete limits[domain];
  await chrome.storage.local.set({ limits });
  return limits;
}

/** The limit that applies to `domain` (its own, or a parent domain's). */
export function findLimit(domain, limits) {
  for (const level of domainLevels(domain)) {
    if (limits[level] > 0) return { domain: level, minutes: limits[level] };
  }
  return null;
}

/** Seconds spent today on `limitDomain` and its subdomains. */
export function usageFor(limitDomain, day) {
  let total = 0;
  for (const [domain, sec] of Object.entries(day || {})) {
    if (domain === limitDomain || domain.endsWith(`.${limitDomain}`)) total += sec;
  }
  return total;
}

export function emptyLimitState(date = dateKey()) {
  return { date, warned: {}, snoozeUsed: {}, snoozeUntil: {} };
}

/** Today's limit state (a fresh one if the stored one is from another day). */
export async function getLimitState() {
  const { limitState } = await chrome.storage.local.get("limitState");
  const today = dateKey();
  if (!limitState || limitState.date !== today) return emptyLimitState(today);
  return { ...emptyLimitState(today), ...limitState };
}

export async function saveLimitState(state) {
  await chrome.storage.local.set({ limitState: state });
}
