import test from "node:test";
import assert from "node:assert/strict";
import { loadBackground } from "./mock-chrome.mjs";

const MIN = 60 * 1000;

test("going idle stops counting and does not count the idle threshold", async () => {
  const env = await loadBackground();
  await env.settle();
  assert.equal(env.idleInterval, 60);
  env.addWindow(1);
  env.openTab(1, "https://example.com/");
  await env.settle();
  env.advance(2 * MIN); // last input at 1:00, idle detected at 2:00
  env.setIdle("idle");
  await env.settle();
  env.advance(5 * MIN);
  env.fireAlarm("flush");
  await env.settle();
  assert.equal(env.local()["2026-12-21"]["example.com"], 60);
  env.setIdle("active");
  await env.settle();
  env.advance(30 * 1000);
  env.fireAlarm("flush");
  await env.settle();
  assert.equal(env.local()["2026-12-21"]["example.com"], 90);
});

test("audible tab keeps counting while idle, stops when audio stops", async () => {
  const env = await loadBackground();
  env.addWindow(1);
  const t = env.openTab(1, "https://youtube.com/watch?v=x", { audible: true });
  await env.settle();
  env.advance(MIN);
  env.setIdle("idle");
  await env.settle();
  for (let i = 0; i < 3; i++) { env.advance(MIN); env.fireAlarm("flush"); await env.settle(); }
  assert.equal(env.local()["2026-12-21"]["youtube.com"], 240);
  env.setAudible(t, false);
  await env.settle();
  env.advance(5 * MIN);
  env.fireAlarm("flush");
  await env.settle();
  assert.equal(env.local()["2026-12-21"]["youtube.com"], 240);
});

test("locked screen stops counting even with audio", async () => {
  const env = await loadBackground();
  env.addWindow(1);
  env.openTab(1, "https://youtube.com/", { audible: true });
  await env.settle();
  env.advance(MIN);
  env.setIdle("locked");
  await env.settle();
  env.advance(10 * MIN);
  env.fireAlarm("flush");
  await env.settle();
  assert.equal(env.local()["2026-12-21"]["youtube.com"], 60);
});

test("idle threshold is read from settings", async () => {
  const env = await loadBackground();
  await chrome.storage.local.set({ settings: { idleThreshold: 120 } });
  await env.settle();
  assert.equal(env.idleInterval, 120);
});
