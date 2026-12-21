// User settings, stored in chrome.storage.local under "settings".

export const DEFAULT_SETTINGS = {
  idleThreshold: 60, // seconds without input before the user counts as idle
  summaryTime: "21:00", // local time of the daily summary notification
  notificationsEnabled: true,
};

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
