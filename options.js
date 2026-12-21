import { dateKey, normalizeDomainInput } from "./shared/util.js";
import { getSettings, saveSettings } from "./shared/settings.js";
import { CATEGORIES, CATEGORY_BY_ID, getOverrides, setOverride } from "./shared/categories.js";
import { mountLimitsEditor } from "./shared/limits-ui.js";
import { toCsv, toJson } from "./shared/export.js";

const $ = (id) => document.getElementById(id);

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
}

let savedTimer;
function flashSaved(text = "Saved") {
  $("saved").textContent = text;
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => ($("saved").textContent = ""), 1500);
}

function showError(id, text) {
  $(id).textContent = text;
  $(id).hidden = !text;
}

// ---------------------------------------------------------------------------
// General settings

async function initGeneral() {
  await initGeneralValues();

  const bindNumber = (id, key, min, max) => {
    $(id).addEventListener("change", async () => {
      const v = Math.round(Number($(id).value));
      if (!Number.isFinite(v)) return;
      const clamped = Math.min(max, Math.max(min, v));
      $(id).value = clamped;
      await saveSettings({ [key]: clamped });
      flashSaved();
    });
  };
  bindNumber("idle-threshold", "idleThreshold", 15, 3600);
  bindNumber("retention-days", "retentionDays", 7, 3650);

  const bindCheck = (id, key) => {
    $(id).addEventListener("change", async () => {
      await saveSettings({ [key]: $(id).checked });
      flashSaved();
    });
  };
  bindCheck("show-favicons", "showFavicons");
  bindCheck("notifications-enabled", "notificationsEnabled");

  $("summary-time").addEventListener("change", async () => {
    const v = $("summary-time").value;
    if (!/^\d{2}:\d{2}$/.test(v)) return;
    await saveSettings({ summaryTime: v });
    flashSaved();
  });
}

// ---------------------------------------------------------------------------
// Excluded sites

async function renderExcluded() {
  const { excludedSites } = await getSettings();
  $("excluded-list").replaceChildren(
    ...(excludedSites.length
      ? excludedSites.map((domain) => {
          const remove = el("button", { type: "button", textContent: "×", title: `Track ${domain} again` });
          remove.setAttribute("aria-label", `Remove ${domain}`);
          remove.addEventListener("click", async () => {
            const { excludedSites: list } = await getSettings();
            await saveSettings({ excludedSites: list.filter((d) => d !== domain) });
            renderExcluded();
          });
          return el("li", {}, [domain, remove]);
        })
      : [el("li", { className: "muted", textContent: "No excluded sites." })])
  );
}

$("exclude-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const domain = normalizeDomainInput($("exclude-input").value);
  if (!domain) return showError("exclude-error", "Enter a site like example.com");
  showError("exclude-error", "");
  const { excludedSites } = await getSettings();
  if (!excludedSites.includes(domain)) {
    await saveSettings({ excludedSites: [...excludedSites, domain].sort() });
  }
  $("exclude-input").value = "";
  renderExcluded();
});

// ---------------------------------------------------------------------------
// Categories

for (const c of CATEGORIES) $("category-select").add(new Option(c.name, c.id));

async function renderCategories() {
  const overrides = await getOverrides();
  const entries = Object.entries(overrides).sort((a, b) => a[0].localeCompare(b[0]));
  $("category-empty").hidden = entries.length > 0;
  $("category-table").hidden = entries.length === 0;
  $("category-body").replaceChildren(
    ...entries.map(([domain, catId]) => {
      const select = el("select", { className: "select" });
      for (const c of CATEGORIES) select.add(new Option(c.name, c.id));
      select.value = CATEGORY_BY_ID[catId] ? catId : "other";
      select.setAttribute("aria-label", `Category for ${domain}`);
      select.addEventListener("change", async () => {
        await setOverride(domain, select.value);
        renderCategories();
      });
      const reset = el("button", { type: "button", className: "button ghost", textContent: "Use default" });
      reset.addEventListener("click", async () => {
        await setOverride(domain, null);
        renderCategories();
      });
      return el("tr", {}, [
        el("td", { textContent: domain }),
        el("td", {}, [select]),
        el("td", { className: "row-actions" }, [reset]),
      ]);
    })
  );
}

$("category-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const domain = normalizeDomainInput($("category-domain").value);
  if (!domain) return showError("category-error", "Enter a site like example.com");
  showError("category-error", "");
  await setOverride(domain, $("category-select").value);
  $("category-domain").value = "";
  renderCategories();
});

// ---------------------------------------------------------------------------
// Export / import / delete

function setStatus(text, isError = false) {
  $("data-status").textContent = text;
  $("data-status").classList.toggle("error", isError);
}

async function snapshot() {
  try {
    await chrome.runtime.sendMessage({ type: "flush" });
  } catch {
    /* export what's stored */
  }
  return chrome.storage.local.get(null);
}

function download(filename, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = el("a", { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$("export-csv").addEventListener("click", async () => {
  download(`browser-wellbeing-${dateKey()}.csv`, toCsv(await snapshot()), "text/csv");
  setStatus("CSV exported.");
});

$("export-json").addEventListener("click", async () => {
  download(`browser-wellbeing-${dateKey()}.json`, JSON.stringify(toJson(await snapshot()), null, 2), "application/json");
  setStatus("JSON exported.");
});

$("import-file").addEventListener("change", async () => {
  const file = $("import-file").files[0];
  $("import-file").value = "";
  if (!file) return;
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    return setStatus("That file isn't valid JSON.", true);
  }
  const res = await chrome.runtime.sendMessage({ type: "importData", data });
  if (!res?.ok) return setStatus(res?.error || "Import failed.", true);
  setStatus(`Imported ${res.entries} entries across ${res.days} day${res.days === 1 ? "" : "s"}.`);
  await refreshAll();
});

$("delete-all").addEventListener("click", async () => {
  const sure = confirm(
    "Delete all Browser Wellbeing data?\n\nThis removes all history, settings, categories and limits from this browser. It cannot be undone."
  );
  if (!sure) return;
  const res = await chrome.runtime.sendMessage({ type: "deleteAll" });
  if (!res?.ok) return setStatus(res?.error || "Could not delete data.", true);
  setStatus("All data deleted.");
  await refreshAll();
});

// ---------------------------------------------------------------------------

const limitsEditor = mountLimitsEditor($("limits"));

async function refreshAll() {
  await Promise.all([initGeneralValues(), renderExcluded(), renderCategories(), limitsEditor.render()]);
}

async function initGeneralValues() {
  const s = await getSettings();
  $("idle-threshold").value = s.idleThreshold;
  $("retention-days").value = s.retentionDays;
  $("show-favicons").checked = s.showFavicons;
  $("notifications-enabled").checked = s.notificationsEnabled;
  $("summary-time").value = s.summaryTime;
}

initGeneral();
renderExcluded();
renderCategories();
