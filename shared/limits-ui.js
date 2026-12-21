// "Daily limits" editor, shared by the dashboard and the settings page.
// Usage: mountLimitsEditor(document.getElementById("limits"));

import { dateKey, formatDuration, isDateKey, normalizeDomainInput } from "./util.js";
import { getLimits, setLimit, usageFor } from "./limits.js";

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
}

export function mountLimitsEditor(container) {
  const listId = `known-sites-${Math.random().toString(36).slice(2)}`;
  const domainInput = el("input", {
    type: "text",
    placeholder: "instagram.com",
    required: true,
    autocomplete: "off",
    className: "input",
    ariaLabel: "Site",
  });
  domainInput.setAttribute("list", listId);
  const minutesInput = el("input", {
    type: "number",
    min: "1",
    max: "1440",
    step: "1",
    value: "30",
    required: true,
    className: "input minutes",
    ariaLabel: "Minutes per day",
  });
  const datalist = el("datalist", { id: listId });
  const error = el("p", { className: "form-error", hidden: true });
  const form = el("form", { className: "limit-form" }, [
    domainInput,
    minutesInput,
    el("span", { className: "unit", textContent: "min / day" }),
    el("button", { type: "submit", className: "button", textContent: "Set limit" }),
    datalist,
  ]);
  const tbody = el("tbody");
  const table = el("table", { className: "limits-table" }, [
    el("thead", {}, [
      el("tr", {}, [
        el("th", { textContent: "Site" }),
        el("th", { className: "num", textContent: "Limit" }),
        el("th", { className: "num", textContent: "Used today" }),
        el("th", { className: "bar-cell", textContent: "" }),
        el("th", { textContent: "" }),
      ]),
    ]),
    tbody,
  ]);
  const empty = el("p", { className: "muted", textContent: "No limits yet. Add one above." });
  container.replaceChildren(form, error, el("div", { className: "table-scroll" }, [table]), empty);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const domain = normalizeDomainInput(domainInput.value);
    const minutes = Number(minutesInput.value);
    if (!domain) {
      error.textContent = "Enter a site like instagram.com";
      error.hidden = false;
      return;
    }
    if (!(minutes >= 1 && minutes <= 1440)) {
      error.textContent = "Minutes must be between 1 and 1440.";
      error.hidden = false;
      return;
    }
    error.hidden = true;
    await setLimit(domain, minutes);
    domainInput.value = "";
    render();
  });

  async function render() {
    const storage = await chrome.storage.local.get(null);
    const limits = await getLimits();
    const today = storage[dateKey()] || {};

    const known = new Set();
    for (const [k, v] of Object.entries(storage)) if (isDateKey(k)) Object.keys(v || {}).forEach((d) => known.add(d));
    datalist.replaceChildren(...[...known].sort().map((d) => el("option", { value: d })));

    const entries = Object.entries(limits).sort((a, b) => a[0].localeCompare(b[0]));
    empty.hidden = entries.length > 0;
    table.hidden = entries.length === 0;
    tbody.replaceChildren(
      ...entries.map(([domain, minutes]) => {
        const used = usageFor(domain, today);
        const pct = Math.min(100, (used / (minutes * 60)) * 100);
        const bar = el("span", { className: "limit-bar" }, [el("span")]);
        bar.firstChild.style.width = `${pct}%`;
        if (pct >= 100) bar.classList.add("over");
        else if (pct >= 80) bar.classList.add("warn");
        const remove = el("button", { type: "button", className: "button ghost", textContent: "Remove" });
        remove.addEventListener("click", async () => {
          await setLimit(domain, 0);
          render();
        });
        const edit = el("button", { type: "button", className: "button ghost", textContent: "Edit" });
        edit.addEventListener("click", () => {
          domainInput.value = domain;
          minutesInput.value = String(minutes);
          minutesInput.focus();
        });
        return el("tr", {}, [
          el("td", { textContent: domain, title: domain }),
          el("td", { className: "num", textContent: formatDuration(minutes * 60) }),
          el("td", { className: "num", textContent: formatDuration(used) }),
          el("td", { className: "bar-cell" }, [bar]),
          el("td", { className: "row-actions" }, [edit, remove]),
        ]);
      })
    );
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && (changes.limits || changes[dateKey()])) render();
  });
  render();
  return { render };
}
