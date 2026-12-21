import test from "node:test";
import assert from "node:assert/strict";
import { loadBackground } from "./mock-chrome.mjs";

const MIN = 60 * 1000;

test("credits time per domain, strips www, ignores chrome:// pages", async () => {
  const env = await loadBackground();
  env.addWindow(1);
  const t = env.openTab(1, "https://www.youtube.com/watch?v=1");
  await env.settle();
  env.advance(90 * 1000);
  env.navigate(t, "https://github.com/");
  await env.settle();
  env.advance(30 * 1000);
  env.navigate(t, "chrome://newtab/");
  await env.settle();
  env.advance(5 * MIN);
  env.fireAlarm("flush");
  await env.settle();
  assert.deepEqual(env.local()["2026-12-21"], { "youtube.com": 90, "github.com": 30 });
});

test("stops counting when Chrome loses focus and resumes on focus", async () => {
  const env = await loadBackground();
  env.addWindow(1);
  env.openTab(1, "https://example.com/");
  await env.settle();
  env.advance(10 * 1000);
  env.focusWindow(null);
  await env.settle();
  env.advance(10 * MIN);
  env.focusWindow(1);
  await env.settle();
  env.advance(20 * 1000);
  env.fireAlarm("flush");
  await env.settle();
  assert.equal(env.local()["2026-12-21"]["example.com"], 30);
});

test("periodic flush writes time without a tab change", async () => {
  const env = await loadBackground();
  env.addWindow(1);
  env.openTab(1, "https://news.ycombinator.com/");
  await env.settle();
  for (let i = 0; i < 3; i++) {
    env.advance(MIN);
    env.fireAlarm("flush");
    await env.settle();
  }
  assert.equal(env.local()["2026-12-21"]["news.ycombinator.com"], 180);
});

test("splits a session across midnight", async () => {
  const env = await loadBackground({ now: new Date(2026, 11, 21, 23, 59, 0).getTime() });
  env.addWindow(1);
  env.openTab(1, "https://reddit.com/");
  await env.settle();
  env.advance(30 * 1000);
  env.fireAlarm("flush");
  await env.settle();
  env.advance(90 * 1000);
  env.fireAlarm("flush");
  await env.settle();
  assert.equal(env.local()["2026-12-21"]["reddit.com"], 60);
  assert.equal(env.local()["2026-12-22"]["reddit.com"], 60);
});

test("does not credit a long gap such as the computer sleeping", async () => {
  const env = await loadBackground();
  env.addWindow(1);
  env.openTab(1, "https://example.com/");
  await env.settle();
  env.advance(8 * 60 * MIN); // no alarms fired: machine was asleep
  env.fireAlarm("flush");
  await env.settle();
  assert.ok(env.local()["2026-12-21"]["example.com"] <= 180);
});

test("switching tabs between windows tracks the focused window", async () => {
  const env = await loadBackground();
  env.addWindow(1);
  env.openTab(1, "https://a.com/");
  await env.settle();
  env.advance(20 * 1000);
  env.addWindow(2, false);
  env.openTab(2, "https://b.com/");
  env.focusWindow(2);
  await env.settle();
  env.advance(40 * 1000);
  env.fireAlarm("flush");
  await env.settle();
  assert.deepEqual(env.local()["2026-12-21"], { "a.com": 20, "b.com": 40 });
});
