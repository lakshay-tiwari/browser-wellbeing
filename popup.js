import { dateKey, formatDuration } from "./shared/util.js";

const TOP_N = 10;
const REFRESH_MS = 3000;

const els = {
  total: document.getElementById("total"),
  subtitle: document.getElementById("subtitle"),
  sites: document.getElementById("sites"),
  empty: document.getElementById("empty"),
  toggle: document.getElementById("toggle"),
  rowTemplate: document.getElementById("site-row"),
};

let showAll = false;
const rowCache = new Map(); // domain -> <li>, reused so favicons don't flicker
let lastData = { sites: [], current: null };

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
  img.src = faviconFor(domain);
  img.addEventListener("error", () => fallbackIcon(img, domain), { once: true });
  node.querySelector(".domain").textContent = domain;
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
    console.warn("TabTime: worker did not answer", err);
  }
  const key = dateKey();
  const { [key]: day = {} } = await chrome.storage.local.get(key);
  const sites = Object.entries(day)
    .filter(([, sec]) => sec > 0)
    .map(([domain, seconds]) => ({ domain, seconds }))
    .sort((a, b) => b.seconds - a.seconds);
  lastData = { sites, current };
  render();
}

function render() {
  const { sites, current } = lastData;
  const total = sites.reduce((sum, s) => sum + s.seconds, 0);

  els.total.textContent = `${formatDuration(total)} today`;
  els.subtitle.textContent =
    sites.length === 0
      ? new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })
      : `${sites.length} site${sites.length === 1 ? "" : "s"} · ${new Date().toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })}`;

  els.empty.hidden = sites.length > 0;

  const visible = showAll ? sites : sites.slice(0, TOP_N);
  const rows = visible.map((site) => {
    const node = rowCache.get(site.domain) || createRow(site.domain);
    node.querySelector(".time").textContent = formatDuration(site.seconds);
    const share = total ? (site.seconds / total) * 100 : 0;
    node.querySelector(".bar-fill").style.width = `${Math.max(share, 1)}%`;
    node.title = `${site.domain}: ${formatDuration(site.seconds)} (${Math.round(share)}% of today)`;
    node.classList.toggle("live", site.domain === current);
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

els.toggle.addEventListener("click", () => {
  showAll = !showAll;
  render();
});

load();
setInterval(load, REFRESH_MS);
