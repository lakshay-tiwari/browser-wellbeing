// User settings, stored in chrome.storage.local under "settings".

export const DEFAULT_SETTINGS = {
  idleThreshold: 60, // seconds without input before the user counts as idle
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
