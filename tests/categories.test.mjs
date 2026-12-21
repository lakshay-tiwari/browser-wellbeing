import test from "node:test";
import assert from "node:assert/strict";
import { installMockChrome } from "./mock-chrome.mjs";
import { categoryFor, setOverride, getOverrides, totalsByCategory, wastedSeconds, lookupDomain } from "../shared/categories.js";

test("default categories, subdomains, unknown sites", () => {
  assert.equal(categoryFor("youtube.com"), "entertainment");
  assert.equal(categoryFor("instagram.com"), "social");
  assert.equal(categoryFor("x.com"), "social");
  assert.equal(categoryFor("github.com"), "productive");
  assert.equal(categoryFor("gist.github.com"), "productive");
  assert.equal(categoryFor("en.wikipedia.org"), "productive");
  assert.equal(categoryFor("docs.google.com"), "productive");
  assert.equal(categoryFor("google.com"), "other");
  assert.equal(categoryFor("some-unknown-site.dev"), "other");
  assert.equal(categoryFor("localhost"), "other");
});

test("user overrides win and persist in storage", async () => {
  installMockChrome();
  await setOverride("youtube.com", "productive");
  assert.deepEqual(await getOverrides(), { "youtube.com": "productive" });
  assert.equal(categoryFor("youtube.com", await getOverrides()), "productive");
  await setOverride("youtube.com", null);
  assert.equal(categoryFor("youtube.com", await getOverrides()), "entertainment");
});

test("category totals and wasted time", () => {
  const t = totalsByCategory({ "youtube.com": 100, "reddit.com": 50, "amazon.in": 10, "github.com": 300, "foo.bar": 5 });
  assert.equal(t.entertainment, 100);
  assert.equal(t.productive, 300);
  assert.equal(t.other, 5);
  assert.equal(wastedSeconds(t), 160);
});

test("lookupDomain matches parents", () => {
  assert.equal(lookupDomain("m.instagram.com", { "instagram.com": 30 }), 30);
  assert.equal(lookupDomain("notinstagram.com", { "instagram.com": 30 }), undefined);
});
