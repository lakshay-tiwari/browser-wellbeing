import { dateKey, formatDuration } from "./shared/util.js";
import { getSettings } from "./shared/settings.js";
import {
  CATEGORIES,
  CATEGORY_BY_ID,
  categoryFor,
  getOverrides,
  setOverride,
  totalsByCategory,
  wastedSeconds,
} from "./shared/categories.js";

const TOP_N = 10;
const REFRESH_MS = 3000;

const els = {
  total: document.getElementById("total"),
  subtitle: document.getElementById("subtitle"),
  sites: document.getElementById("sites"),
  empty: document.getElementById("empty"),
  toggle: document.getElementById("toggle"),
  summary: document.getElementById("summary"),
  chips: document.getElementById("chips"),
  wasted: document.getElementById("wasted"),
  rowTemplate: document.getElementById("site-row"),
};

let showAll = false;
let showFavicons = true;
const rowCache = new Map(); // domain -> <li>, reused so favicons don't flicker
let lastData = { sites: [], current: null, day: {}, overrides: {} };
let openDomain = null; // site whose category dropdown is open

function faviconFor(domain) {
  return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=32`;
}

function fallbackIcon(img, domain) {
  const span = document.createElement("span");
  span.className = "favicon fallback";
  span.textContent = domain.charAt(0);
  img.replaceWith(span);
}

function createRow(domain) {
  const node = els.rowTemplate.content.firstElementChild.cloneNode(true);
  const img = node.querySelector(".favicon");
  if (showFavicons) {
    img.src = faviconFor(domain);
    img.addEventListener("error", () => fallbackIcon(img, domain), { once: true });
  } else {
    fallbackIcon(img, domain);
  }
  node.querySelector(".domain").textContent = domain;

  const select = node.querySelector(".cat-select");
  for (const cat of CATEGORIES) select.add(new Option(cat.name, cat.id));
  select.addEventListener("change", async () => {
    await setOverride(domain, select.value);
    openDomain = null;
    await load();
  });

  const row = node.querySelector(".site-row");
  const toggleOpen = () => {
    openDomain = openDomain === domain ? null : domain;
    render();
    if (openDomain === domain) select.focus();
  };
  row.addEventListener("click", toggleOpen);
  row.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      toggleOpen();
    }
  });

  rowCache.set(domain, node);
  return node;
}

async function load() {
  let current = null;
  try {
    // Credit the running session first so today's numbers are live.
    const res = await chrome.runtime.sendMessage({ type: "flush" });
    current = res?.current ?? null;
  } catch (err) {
    console.warn("Browser Wellbeing: worker did not answer", err);
  }
  const key = dateKey();
  const { [key]: day = {} } = await chrome.storage.local.get(key);
  const overrides = await getOverrides();
  const sites = Object.entries(day)
    .filter(([, sec]) => sec > 0)
    .map(([domain, seconds]) => ({ domain, seconds }))
    .sort((a, b) => b.seconds - a.seconds);
  lastData = { sites, current, day, overrides };
  render();
}

function render() {
  const { sites, current, day, overrides } = lastData;
  const total = sites.reduce((sum, s) => sum + s.seconds, 0);

  els.total.textContent = `${formatDuration(total)} today`;
  els.subtitle.textContent =
    sites.length === 0
      ? new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })
      : `${sites.length} site${sites.length === 1 ? "" : "s"} · ${new Date().toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })}`;

  els.empty.hidden = sites.length > 0;
  renderSummary(day, overrides, sites.length > 0);

  const visible = showAll ? sites : sites.slice(0, TOP_N);
  const rows = visible.map((site) => {
    const node = rowCache.get(site.domain) || createRow(site.domain);
    node.querySelector(".time").textContent = formatDuration(site.seconds);
    const share = total ? (site.seconds / total) * 100 : 0;
    node.querySelector(".bar-fill").style.width = `${Math.max(share, 1)}%`;
    const tip = `${site.domain}: ${formatDuration(site.seconds)} (${Math.round(share)}% of today)`;
    node.classList.toggle("live", site.domain === current);

    const catId = categoryFor(site.domain, overrides);
    const cat = CATEGORY_BY_ID[catId];
    node.querySelector(".bar-fill").style.background = cat.color;
    const select = node.querySelector(".cat-select");
    if (document.activeElement !== select) select.value = catId;
    const open = openDomain === site.domain;
    node.classList.toggle("open", open);
    node.querySelector(".cat-editor").hidden = !open;
    node.querySelector(".site-row").setAttribute("aria-expanded", String(open));
    node.querySelector(".site-row").title =
      `${tip}\nCategory: ${cat.name} (click to change)`;
    return node;
  });
  els.sites.replaceChildren(...rows);

  if (sites.length > TOP_N) {
    els.toggle.hidden = false;
    els.toggle.textContent = showAll ? "Show top 10" : `Show all ${sites.length} sites`;
  } else {
    els.toggle.hidden = true;
  }
}

function renderSummary(day, overrides, hasData) {
  els.summary.hidden = !hasData;
  if (!hasData) return;
  const totals = totalsByCategory(day, overrides);
  const chips = CATEGORIES.filter((c) => totals[c.id] > 0)
    .sort((a, b) => totals[b.id] - totals[a.id])
    .map((c) => {
      const chip = document.createElement("span");
      chip.className = "chip";
      const dot = document.createElement("span");
      dot.className = "dot";
      dot.style.background = c.color;
      const label = document.createElement("span");
      label.className = "label";
      label.textContent = c.name;
      const time = document.createElement("span");
      time.textContent = formatDuration(totals[c.id]);
      chip.append(dot, label, time);
      return chip;
    });
  els.chips.replaceChildren(...chips);

  const wasted = wastedSeconds(totals);
  const strong = document.createElement("strong");
  strong.textContent = formatDuration(wasted);
  els.wasted.replaceChildren("Wasted time: ", strong);
  els.wasted.title = "Social + Entertainment + Shopping";
}

els.toggle.addEventListener("click", () => {
  showAll = !showAll;
  render();
});

document.getElementById("open-settings").addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
  window.close();
});

document.getElementById("open-dashboard").addEventListener("click", () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html") });
  window.close();
});

getSettings().then((s) => {
  showFavicons = s.showFavicons;
  load();
  setInterval(load, REFRESH_MS);
});
