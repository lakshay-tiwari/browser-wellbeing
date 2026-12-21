import test from "node:test";
import assert from "node:assert/strict";
import { lastNDays, aggregate, insights, pickDays } from "../shared/history.js";

const today = new Date(2026, 11, 21, 15, 0);

test("lastNDays crosses month boundaries", () => {
  assert.deepEqual(lastNDays(3, new Date(2026, 2, 1)), ["2026-02-27", "2026-02-28", "2026-03-01"]);
  assert.equal(lastNDays(30, today).length, 30);
});

test("aggregate sums per site, category and day", () => {
  const days = { "2026-12-20": { "youtube.com": 100 }, "2026-12-21": { "youtube.com": 50, "github.com": 25 } };
  const a = aggregate(days, ["2026-12-20", "2026-12-21"]);
  assert.equal(a.total, 175);
  assert.equal(a.bySite["youtube.com"], 150);
  assert.equal(a.byCat.entertainment, 150);
  assert.equal(a.activeDays, 2);
  assert.deepEqual(a.perDay.map((d) => d.total), [100, 75]);
});

test("today insight compares with 7-day average", () => {
  const days = {};
  for (const k of lastNDays(8, today).slice(0, 7)) days[k] = { "reddit.com": 3600 };
  days["2026-12-21"] = { "reddit.com": 3600 * 1.35 };
  const lines = insights(days, 1, {}, today).map((i) => i.text);
  assert.ok(lines.includes("Social: 1h 21m today, 35% more than your 7-day average"), lines.join("\n"));
});

test("pickDays keeps only date keys", () => {
  assert.deepEqual(Object.keys(pickDays({ "2026-12-21": {}, settings: {} })), ["2026-12-21"]);
});
