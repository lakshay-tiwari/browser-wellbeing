// User settings, stored in chrome.storage.local under "settings".

export const DEFAULT_SETTINGS = {
  idleThreshold: 60, // seconds without input before the user counts as idle
  summaryTime: "21:00", // local time of the daily summary notification
  notificationsEnabled: true,
  excludedSites: [], // domains that are never tracked (subdomains included)
  retentionDays: 90, // per-day data older than this is deleted
  showFavicons: true, // site icons are loaded from Google's favicon service
};

/** True if `domain` is an excluded site or a subdomain of one. */
export function isExcluded(domain, excludedSites = []) {
  return excludedSites.some((ex) => domain === ex || domain.endsWith(`.${ex}`));
}

export async function getSettings() {
  const { settings } = await chrome.storage.local.get("settings");
  return { ...DEFAULT_SETTINGS, ...(settings || {}) };
}

export async function saveSettings(patch) {
  const current = await getSettings();
  const next = { ...current, ...patch };
  await chrome.storage.local.set({ settings: next });
  return next;
}
