import { dateKey, formatDuration } from "./shared/util.js";
import { CATEGORIES, CATEGORY_BY_ID, categoryFor, getOverrides, wastedSeconds } from "./shared/categories.js";
import { aggregate, insights, lastNDays, pickDays } from "./shared/history.js";
import { mountLimitsEditor } from "./shared/limits-ui.js";
import { getSettings } from "./shared/settings.js";

/* global Chart */

const $ = (id) => document.getElementById(id);
const RANGE_TITLES = { 1: "Today", 7: "Last 7 days", 30: "Last 30 days" };

let range = Number(location.hash.slice(1)) || 1;
if (!RANGE_TITLES[range]) range = 1;

let showFavicons = true;
let donutChart = null;
let barChart = null;

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function faviconImg(domain) {
  if (!showFavicons) {
    const span = document.createElement("span");
    span.className = "fallback";
    span.textContent = domain.charAt(0);
    return span;
  }
  const img = document.createElement("img");
  img.alt = "";
  img.src = `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=32`;
  img.addEventListener(
    "error",
    () => {
      const span = document.createElement("span");
      span.className = "fallback";
      span.textContent = domain.charAt(0);
      img.replaceWith(span);
    },
    { once: true }
  );
  return img;
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
}

function shortDate(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

async function loadData() {
  try {
    await chrome.runtime.sendMessage({ type: "flush" });
  } catch {
    /* worker not ready: show what's stored */
  }
  const [storage, overrides] = await Promise.all([chrome.storage.local.get(null), getOverrides()]);
  return { days: pickDays(storage), overrides, storage };
}

async function render() {
  const { days, overrides } = await loadData();
  const keys = lastNDays(range);
  const agg = aggregate(days, keys, overrides);

  document.querySelectorAll(".segmented button").forEach((b) => {
    b.setAttribute("aria-selected", String(Number(b.dataset.range) === range));
  });
  $("range-title").textContent = RANGE_TITLES[range];
  document.title = `Browser Wellbeing: ${RANGE_TITLES[range]}`;

  renderStats(agg);
  renderInsights(days, overrides);
  renderDonut(agg);
  renderBars(agg, overrides);
  renderTable(agg, overrides);
  animate = false;
}

function renderStats(agg) {
  const wasted = wastedSeconds(agg.byCat);
  const productive = agg.byCat.productive;
  const share = (s) => (agg.total ? `${Math.round((s / agg.total) * 100)}% of total` : "–");
  const cards = [
    {
      label: range === 1 ? "Total today" : "Total time",
      value: formatDuration(agg.total),
      hint: range === 1 ? `${Object.keys(agg.bySite).length} sites` : `${agg.activeDays} active day${agg.activeDays === 1 ? "" : "s"}`,
    },
  ];
  if (range > 1) {
    cards.push({
      label: "Daily average",
      value: formatDuration(agg.activeDays ? agg.total / agg.activeDays : 0),
      hint: "on days you browsed",
    });
  }
  cards.push(
    { label: "Wasted time", value: formatDuration(wasted), hint: share(wasted), cls: "wasted" },
    { label: "Productive", value: formatDuration(productive), hint: share(productive), cls: "productive" }
  );
  $("stats").replaceChildren(
    ...cards.map((c) =>
      el("div", { className: `stat ${c.cls || ""}` }, [
        el("div", { className: "label", textContent: c.label }),
        el("div", { className: "value", textContent: c.value }),
        el("div", { className: "hint", textContent: c.hint }),
      ])
    )
  );
}

function renderInsights(days, overrides) {
  const list = insights(days, range, overrides);
  const arrows = { up: "▲", down: "▼", flat: "＝" };
  if (!list.length) {
    $("insights").replaceChildren(
      el("li", {
        className: "empty-note",
        textContent:
          range === 1
            ? "Comparisons appear once Browser Wellbeing has a few days of history."
            : `Comparisons appear once there are two ${range}-day periods of history.`,
      })
    );
    return;
  }
  $("insights").replaceChildren(
    ...list.map((i) => {
      const li = el("li");
      li.append(el("span", { className: "arrow", textContent: arrows[i.direction] || "•" }));
      if (i.category) {
        const dot = el("span", { className: "dot" });
        dot.style.background = CATEGORY_BY_ID[i.category].color;
        li.append(dot);
      }
      li.append(el("span", { textContent: i.text }));
      return li;
    })
  );
}

function chartDefaults() {
  Chart.defaults.color = cssVar("--muted");
  Chart.defaults.borderColor = cssVar("--line");
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
}

// Animate only the first draw; periodic refreshes redraw silently.
let animate = true;

function renderDonut(agg) {
  const cats = CATEGORIES.filter((c) => agg.byCat[c.id] > 0);
  const data = {
    labels: cats.map((c) => c.name),
    datasets: [
      {
        data: cats.map((c) => agg.byCat[c.id]),
        backgroundColor: cats.map((c) => c.color),
        borderColor: cssVar("--card"),
        borderWidth: 2,
      },
    ],
  };
  if (donutChart) donutChart.destroy();
  donutChart = new Chart($("donut"), {
    type: "doughnut",
    data,
    options: {
      cutout: "68%",
      maintainAspectRatio: false,
      animation: animate ? undefined : false,
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: (ctx) => ` ${ctx.label}: ${formatDuration(ctx.parsed)}` } },
      },
    },
  });

  $("legend").replaceChildren(
    ...(cats.length
      ? cats
          .sort((a, b) => agg.byCat[b.id] - agg.byCat[a.id])
          .map((c) => {
            const sw = el("span", { className: "swatch" });
            sw.style.background = c.color;
            const pct = Math.round((agg.byCat[c.id] / agg.total) * 100);
            return el("li", {}, [
              sw,
              el("span", { className: "name", textContent: c.name }),
              el("span", { className: "val", textContent: `${formatDuration(agg.byCat[c.id])} · ${pct}%` }),
            ]);
          })
      : [el("li", { className: "val", textContent: "No data yet." })])
  );
}

function renderBars(agg, overrides) {
  const hours = (s) => Math.round((s / 3600) * 100) / 100;
  let labels;
  let datasets;
  let indexAxis = "x";

  if (range === 1) {
    // A single day as one bar isn't useful: show today's top sites instead.
    $("bar-title").textContent = "Top sites today";
    const top = Object.entries(agg.bySite).sort((a, b) => b[1] - a[1]).slice(0, 10);
    labels = top.map(([d]) => d);
    datasets = [
      {
        data: top.map(([, s]) => hours(s)),
        backgroundColor: top.map(([d]) => CATEGORY_BY_ID[categoryFor(d, overrides)].color),
        borderRadius: 4,
      },
    ];
    indexAxis = "y";
  } else {
    $("bar-title").textContent = "Daily total by category";
    labels = agg.perDay.map((d) => (range === 7 ? shortDate(d.key) : d.key.slice(5)));
    datasets = CATEGORIES.map((c) => ({
      label: c.name,
      data: agg.perDay.map((d) => hours(d.byCat[c.id])),
      backgroundColor: c.color,
      borderRadius: 3,
      stack: "time",
    })).filter((ds) => ds.data.some((v) => v > 0));
  }

  const valueAxis = {
    beginAtZero: true,
    stacked: range > 1,
    ticks: { callback: (v) => (v === 0 ? "0" : formatDuration(v * 3600)) },
    grid: { color: cssVar("--line") },
  };
  const categoryAxis = { stacked: range > 1, grid: { display: false } };

  if (barChart) barChart.destroy();
  barChart = new Chart($("bars"), {
    type: "bar",
    data: { labels, datasets },
    options: {
      indexAxis,
      maintainAspectRatio: false,
      animation: animate ? undefined : false,
      scales: indexAxis === "x" ? { x: categoryAxis, y: valueAxis } : { y: categoryAxis, x: valueAxis },
      plugins: {
        legend: { display: range > 1, position: "bottom", labels: { boxWidth: 10, boxHeight: 10 } },
        tooltip: {
          callbacks: {
            label: (ctx) => {
              const h = indexAxis === "x" ? ctx.parsed.y : ctx.parsed.x;
              return ` ${ctx.dataset.label ? ctx.dataset.label + ": " : ""}${formatDuration(h * 3600)}`;
            },
            footer: (items) => {
              if (range === 1) return "";
              const sum = items[0] ? agg.perDay[items[0].dataIndex].total : 0;
              return `Total: ${formatDuration(sum)}`;
            },
          },
          mode: range > 1 ? "index" : "nearest",
        },
      },
    },
  });
}

function renderTable(agg, overrides) {
  const rows = Object.entries(agg.bySite)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 50);
  $("avg-col").hidden = range === 1;
  $("sites-empty").hidden = rows.length > 0;
  const max = rows[0]?.[1] || 1;
  $("sites-body").replaceChildren(
    ...rows.map(([domain, sec], i) => {
      const cat = CATEGORY_BY_ID[categoryFor(domain, overrides)];
      const dot = el("span", { className: "dot" });
      dot.style.background = cat.color;
      const bar = el("span", { className: "share-bar" }, [el("span")]);
      bar.firstChild.style.width = `${(sec / max) * 100}%`;
      bar.firstChild.style.background = cat.color;
      const cells = [
        el("td", { className: "num", textContent: String(i + 1) }),
        el("td", {}, [el("div", { className: "site-cell", title: domain }, [faviconImg(domain), el("span", { textContent: domain })])]),
        el("td", {}, [el("span", { className: "cat-pill" }, [dot, cat.name])]),
        el("td", { className: "num", textContent: formatDuration(sec) }),
        el("td", { className: "num" }, [`${Math.round((sec / agg.total) * 100)}%`, bar]),
      ];
      if (range > 1) {
        cells.push(el("td", { className: "num", textContent: formatDuration(sec / range) }));
      }
      return el("tr", {}, cells);
    })
  );
}

// ---------------------------------------------------------------------------

document.querySelectorAll(".segmented button").forEach((btn) => {
  btn.addEventListener("click", () => {
    range = Number(btn.dataset.range);
    history.replaceState(null, "", `#${range}`);
    animate = true;
    render();
  });
});

matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  chartDefaults();
  render();
});

mountLimitsEditor($("limits"));

chartDefaults();
getSettings().then((s) => {
  showFavicons = s.showFavicons;
  render();
});
// Keep today's numbers current while the dashboard is open.
let lastDay = dateKey();
setInterval(() => {
  if (document.visibilityState === "visible" && (range === 1 || dateKey() !== lastDay)) {
    lastDay = dateKey();
    render();
  }
}, 60 * 1000);
