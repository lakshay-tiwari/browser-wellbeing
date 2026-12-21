import { dateKey, formatDuration } from "./shared/util.js";
import { SNOOZE_MINUTES, getLimitState, getLimits, usageFor } from "./shared/limits.js";

const params = new URLSearchParams(location.search);
const domain = params.get("domain") || "";
const target = params.get("url") || "";

const $ = (id) => document.getElementById(id);

/** Only go back to real web pages (never javascript: or other schemes). */
function safeTarget() {
  try {
    const u = new URL(target);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

async function render() {
  const key = dateKey();
  const [limits, state, { [key]: day = {} }] = await Promise.all([
    getLimits(),
    getLimitState(),
    chrome.storage.local.get(key),
  ]);
  const minutes = limits[domain];
  const used = usageFor(domain, day);
  const snoozeBtn = $("snooze");
  document.title = `Limit reached: ${domain} · Browser Wellbeing`;
  $("title").textContent = `You've hit your limit for ${domain} today`;

  if (!minutes || used < minutes * 60) {
    // The limit was removed or a new day started: let the user through.
    $("title").textContent = `You can use ${domain} again`;
    $("usage").textContent = minutes
      ? `${formatDuration(used)} of your ${formatDuration(minutes * 60)} daily limit used.`
      : "There's no limit set for this site anymore.";
    snoozeBtn.textContent = `Continue to ${domain}`;
    snoozeBtn.disabled = !safeTarget();
    snoozeBtn.onclick = () => location.replace(safeTarget());
    return;
  }

  $("usage").textContent = `You spent ${formatDuration(used)} here today. Your daily limit is ${formatDuration(minutes * 60)}.`;
  if (state.snoozeUsed[domain]) {
    snoozeBtn.disabled = true;
    snoozeBtn.textContent = "Extra 5 minutes already used today";
    $("note").textContent = "Your limit resets at midnight.";
  } else {
    snoozeBtn.disabled = !safeTarget();
    snoozeBtn.onclick = snooze;
    $("note").textContent = `You can extend once a day, by ${SNOOZE_MINUTES} minutes.`;
  }
}

async function snooze() {
  $("snooze").disabled = true;
  const res = await chrome.runtime.sendMessage({ type: "snooze", domain });
  if (res?.ok && safeTarget()) {
    location.replace(safeTarget());
  } else {
    render();
  }
}

$("close").addEventListener("click", async () => {
  const tab = await chrome.tabs.getCurrent();
  if (tab?.id !== undefined) chrome.tabs.remove(tab.id);
  else window.close();
});

render();
