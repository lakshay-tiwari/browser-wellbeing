import test from "node:test";
import assert from "node:assert/strict";
import { loadBackground } from "./mock-chrome.mjs";
import { toCsv, toJson } from "../shared/export.js";

const MIN = 60 * 1000;

test("excluded sites (and subdomains) are never tracked", async () => {
  const env = await loadBackground();
  await chrome.storage.local.set({ settings: { excludedSites: ["bank.com"] } });
  env.addWindow(1);
  const t = env.openTab(1, "https://online.bank.com/");
  await env.settle();
  env.advance(MIN);
  env.navigate(t, "https://example.com/");
  await env.settle();
  env.advance(MIN);
  env.fireAlarm("flush");
  await env.settle();
  assert.deepEqual(env.local()["2026-12-21"], { "example.com": 60 });
});

test("incognito tabs are never tracked", async () => {
  const env = await loadBackground();
  env.addWindow(1);
  env.openTab(1, "https://secret.com/", { incognito: true });
  await env.settle();
  env.advance(MIN);
  env.fireAlarm("flush");
  await env.settle();
  assert.equal(env.local()["2026-12-21"], undefined);
});

test("prune removes days older than the retention setting", async () => {
  const env = await loadBackground();
  await chrome.storage.local.set({
    "2026-11-21": { "a.com": 1 }, // 31 days ago: removed
    "2026-11-22": { "a.com": 1 }, // 30th day back: kept
    "2026-12-21": { "a.com": 1 },
  });
  const res = await env.sendMessage({ type: "prune" });
  assert.equal(res.removed, 0, "default retention is 90 days");
  // Changing the setting prunes right away.
  await chrome.storage.local.set({ settings: { retentionDays: 30 } });
  await env.settle();
  assert.deepEqual(Object.keys(env.local()).filter((k) => /^\d/.test(k)).sort(), ["2026-11-22", "2026-12-21"]);
});

test("export to CSV/JSON and import back is lossless and idempotent", async () => {
  const env = await loadBackground();
  const storage = {
    "2026-12-20": { "youtube.com": 100, "my,odd.site": 5 },
    "2026-12-21": { "github.com": 50 },
    categoryOverrides: { "youtube.com": "productive" },
    limits: { "reddit.com": 20 },
    settings: { idleThreshold: 90 },
  };
  const csv = toCsv(storage);
  assert.equal(
    csv,
    'date,domain,category,seconds\r\n2026-12-20,youtube.com,Productive,100\r\n2026-12-20,"my,odd.site",Other,5\r\n2026-12-21,github.com,Productive,50\r\n'
  );
  const json = JSON.parse(JSON.stringify(toJson(storage)));
  assert.equal(json.app, "Browser Wellbeing");

  await chrome.storage.local.set({ "2026-12-21": { "github.com": 7, "x.com": 3 } });
  let res = await env.sendMessage({ type: "importData", data: json });
  assert.equal(res.ok, true);
  res = await env.sendMessage({ type: "importData", data: json });
  const local = env.local();
  assert.deepEqual(local["2026-12-21"], { "github.com": 50, "x.com": 3 });
  assert.deepEqual(local["2026-12-20"], { "youtube.com": 100 }); // invalid domain dropped
  assert.deepEqual(local.limits, { "reddit.com": 20 });
  assert.equal(local.settings.idleThreshold, 90);

  const bad = await env.sendMessage({ type: "importData", data: { hello: 1 } });
  assert.equal(bad.ok, false);
});

test("delete all clears everything and tracking restarts", async () => {
  const env = await loadBackground();
  env.addWindow(1);
  env.openTab(1, "https://example.com/");
  await env.settle();
  env.advance(MIN);
  env.fireAlarm("flush");
  await env.settle();
  await chrome.storage.local.set({ limits: { "a.com": 5 } });
  const res = await env.sendMessage({ type: "deleteAll" });
  assert.equal(res.ok, true);
  assert.equal(env.local()["2026-12-21"], undefined);
  assert.equal(env.local().limits, undefined);
  env.advance(30 * 1000);
  env.fireAlarm("flush");
  await env.settle();
  assert.deepEqual(env.local()["2026-12-21"], { "example.com": 30 });
});

test("messages from other extensions are ignored", async () => {
  const env = await loadBackground();
  const results = chrome.runtime.onMessage.fire({ type: "deleteAll" }, { id: "evil" }, () => {});
  assert.deepEqual(results, [false]);
});
