import test from "node:test";
import assert from "node:assert/strict";
import { loadBackground } from "./mock-chrome.mjs";
import { nextTimeOfDay, normalizeDomainInput } from "../shared/util.js";
import { findLimit, usageFor } from "../shared/limits.js";

const MIN = 60 * 1000;

async function tick(env, minutes) {
  for (let i = 0; i < minutes; i++) {
    env.advance(MIN);
    env.fireAlarm("flush");
    await env.settle();
  }
}

test("helpers", () => {
  assert.equal(normalizeDomainInput(" https://www.Instagram.com/reels "), "instagram.com");
  assert.equal(normalizeDomainInput("not a domain"), null);
  assert.deepEqual(findLimit("m.instagram.com", { "instagram.com": 30 }), { domain: "instagram.com", minutes: 30 });
  assert.equal(usageFor("instagram.com", { "instagram.com": 10, "m.instagram.com": 5, "notinstagram.com": 99 }), 15);
  const now = new Date(2026, 11, 21, 22, 0);
  assert.equal(nextTimeOfDay("21:00", now).getDate(), 22);
  assert.equal(nextTimeOfDay("23:30", now).getHours(), 23);
});

test("warns at 80%, blocks at 100%, snooze once for 5 minutes", async () => {
  const env = await loadBackground();
  await chrome.storage.local.set({ limits: { "instagram.com": 10 } });
  env.addWindow(1);
  const tab = env.openTab(1, "https://www.instagram.com/");
  await env.settle();

  await tick(env, 8);
  assert.equal(env.notifications.length, 1, "warning at 8 of 10 minutes");
  assert.match(env.notifications[0].id, /^limit-warn:instagram.com/);
  assert.ok(env.alarms.has("limitCheck"));

  await tick(env, 2);
  const blockedUrl = env.tabs.get(tab).url;
  assert.match(blockedUrl, /^chrome-extension:\/\/abc\/blocked\.html\?domain=instagram\.com&url=/);
  assert.equal(env.notifications.length, 1, "warning only once");

  // Time on the blocked page doesn't count.
  await tick(env, 3);
  assert.equal(env.local()["2026-12-21"]["instagram.com"], 600);

  // Snooze, go back: allowed for 5 minutes.
  const res = await env.sendMessage({ type: "snooze", domain: "instagram.com" });
  assert.equal(res.ok, true);
  env.navigate(tab, "https://www.instagram.com/");
  await env.settle();
  await tick(env, 4);
  assert.equal(env.tabs.get(tab).url, "https://www.instagram.com/");
  await tick(env, 1);
  assert.match(env.tabs.get(tab).url, /blocked\.html/);

  // Second snooze is refused.
  const again = await env.sendMessage({ type: "snooze", domain: "instagram.com" });
  assert.equal(again.ok, false);
});

test("opening a site that is already over its limit blocks immediately", async () => {
  const env = await loadBackground();
  await chrome.storage.local.set({ limits: { "reddit.com": 5 }, "2026-12-21": { "reddit.com": 400 } });
  env.addWindow(1);
  const tab = env.openTab(1, "https://old.reddit.com/r/all");
  await env.settle();
  assert.match(env.tabs.get(tab).url, /blocked\.html\?domain=reddit\.com/);
});

test("daily summary fires with total, top 3 and wasted time", async () => {
  const env = await loadBackground();
  await env.settle();
  const alarm = env.alarms.get("dailySummary");
  assert.ok(alarm, "summary alarm scheduled");
  assert.equal(new Date(alarm.when).getHours(), 21);
  await chrome.storage.local.set({
    "2026-12-21": { "youtube.com": 3600, "github.com": 1800, "reddit.com": 600, "a.com": 60 },
  });
  env.fireAlarm("dailySummary");
  await env.settle();
  const n = env.notifications.find((x) => x.id === "summary");
  assert.equal(n.title, "Today: 1h 41m online");
  assert.equal(n.message, "1. youtube.com (1h 0m)\n2. github.com (30m)\n3. reddit.com (10m)\nWasted time: 1h 10m");
});

test("summary time setting reschedules; notifications can be disabled", async () => {
  const env = await loadBackground();
  await env.settle();
  await chrome.storage.local.set({ settings: { summaryTime: "18:30", notificationsEnabled: false } });
  await env.settle();
  const when = new Date(env.alarms.get("dailySummary").when);
  assert.equal(`${when.getHours()}:${when.getMinutes()}`, "18:30");
  env.fireAlarm("dailySummary");
  await env.settle();
  assert.equal(env.notifications.length, 0);
});
