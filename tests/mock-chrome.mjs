// Minimal in-memory mock of the chrome.* APIs Browser Wellbeing uses, for Node tests.
// Usage: const env = installMockChrome(); await import("../background.js?x=1");

class Ev {
  constructor() { this.fns = []; }
  addListener(fn) { this.fns.push(fn); }
  removeListener(fn) { this.fns = this.fns.filter((f) => f !== fn); }
  hasListener(fn) { return this.fns.includes(fn); }
  fire(...args) { return this.fns.map((f) => f(...args)); }
}

function storageArea(onChanged, areaName) {
  let data = {};
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  return {
    _data: () => data,
    async get(keys) {
      if (keys == null) return clone(data);
      if (typeof keys === "string") keys = [keys];
      const out = {};
      if (Array.isArray(keys)) {
        for (const k of keys) if (k in data) out[k] = clone(data[k]);
      } else {
        for (const [k, def] of Object.entries(keys)) out[k] = k in data ? clone(data[k]) : def;
      }
      return out;
    },
    async set(items) {
      const changes = {};
      for (const [k, v] of Object.entries(items)) {
        changes[k] = { oldValue: data[k], newValue: clone(v) };
        data[k] = clone(v);
      }
      onChanged.fire(changes, areaName);
    },
    async remove(keys) {
      if (typeof keys === "string") keys = [keys];
      for (const k of keys) delete data[k];
    },
    async clear() { data = {}; },
  };
}

export function installMockChrome({ now = new Date(2026, 11, 21, 10, 0, 0).getTime() } = {}) {
  const clock = { now };
  const RealDate = globalThis.__RealDate || (globalThis.__RealDate = Date);
  class FakeDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(clock.now);
      else super(...args);
    }
    static now() { return clock.now; }
  }
  globalThis.Date = FakeDate;

  const windows = new Map(); // id -> { id, focused, type }
  const tabs = new Map(); // id -> { id, windowId, active, url, audible, incognito }
  let nextTabId = 1;
  const alarms = new Map();
  const notifications = [];
  const storageChanged = new Ev();
  let idleState = "active";

  const chrome = {
    storage: {
      onChanged: storageChanged,
      local: storageArea(storageChanged, "local"),
      session: storageArea(storageChanged, "session"),
    },
    tabs: {
      onActivated: new Ev(), onUpdated: new Ev(), onRemoved: new Ev(), onCreated: new Ev(), onReplaced: new Ev(),
      async query(q) {
        return [...tabs.values()].filter((t) =>
          (q.active === undefined || t.active === q.active) &&
          (q.windowId === undefined || t.windowId === q.windowId) &&
          (q.audible === undefined || !!t.audible === q.audible)
        ).map((t) => ({ ...t }));
      },
      async get(id) {
        if (!tabs.has(id)) throw new Error("No tab with id " + id);
        return { ...tabs.get(id) };
      },
      async update(id, props) {
        const t = tabs.get(id);
        if (!t) throw new Error("No tab with id " + id);
        Object.assign(t, props);
        if (props.url) chrome.tabs.onUpdated.fire(id, { url: props.url }, { ...t });
        return { ...t };
      },
      async create(props) { env.created.push(props); return { id: 999, ...props }; },
    },
    windows: {
      WINDOW_ID_NONE: -1,
      onFocusChanged: new Ev(),
      async getLastFocused() {
        const focused = [...windows.values()].find((w) => w.focused);
        if (focused) return { ...focused };
        const any = [...windows.values()][0];
        if (!any) throw new Error("no windows");
        return { ...any };
      },
    },
    alarms: {
      onAlarm: new Ev(),
      async create(name, info) { alarms.set(name, { name, ...info }); },
      async get(name) { return alarms.get(name); },
      async clear(name) { return alarms.delete(name); },
      async getAll() { return [...alarms.values()]; },
    },
    idle: {
      onStateChanged: new Ev(),
      setDetectionInterval(s) { env.idleInterval = s; },
      async queryState() { return idleState; },
    },
    notifications: {
      onClicked: new Ev(),
      async create(id, opts) { notifications.push({ id, ...opts }); return id; },
      async clear() { return true; },
    },
    runtime: {
      id: "abc",
      onInstalled: new Ev(), onStartup: new Ev(), onMessage: new Ev(),
      getURL: (p) => "chrome-extension://abc/" + p.replace(/^\//, ""),
      async openOptionsPage() { env.optionsOpened = true; },
    },
  };

  const env = {
    chrome, clock, windows, tabs, alarms, notifications, created: [],
    advance(ms) { clock.now += ms; },
    addWindow(id, focused = true) {
      for (const w of windows.values()) if (focused) w.focused = false;
      windows.set(id, { id, focused, type: "normal" });
    },
    openTab(windowId, url, { active = true, audible = false, incognito = false } = {}) {
      const id = nextTabId++;
      if (active) for (const t of tabs.values()) if (t.windowId === windowId) t.active = false;
      tabs.set(id, { id, windowId, active, url, audible, incognito });
      if (active) chrome.tabs.onActivated.fire({ tabId: id, windowId });
      return id;
    },
    activate(id) {
      const tab = tabs.get(id);
      for (const t of tabs.values()) if (t.windowId === tab.windowId) t.active = false;
      tab.active = true;
      chrome.tabs.onActivated.fire({ tabId: id, windowId: tab.windowId });
    },
    navigate(id, url) {
      const tab = tabs.get(id);
      tab.url = url;
      chrome.tabs.onUpdated.fire(id, { url }, { ...tab });
    },
    setAudible(id, audible) {
      const tab = tabs.get(id);
      tab.audible = audible;
      chrome.tabs.onUpdated.fire(id, { audible }, { ...tab });
    },
    focusWindow(id) {
      for (const w of windows.values()) w.focused = w.id === id;
      chrome.windows.onFocusChanged.fire(id === null ? -1 : id);
    },
    setIdle(state) { idleState = state; chrome.idle.onStateChanged.fire(state); },
    fireAlarm(name) { chrome.alarms.onAlarm.fire({ name, scheduledTime: clock.now }); },
    async sendMessage(msg) {
      return new Promise((resolve) => {
        let answered = false;
        const respond = (r) => { answered = true; resolve(r); };
        const results = chrome.runtime.onMessage.fire(msg, { id: "abc" }, respond);
        if (!results.includes(true) && !answered) resolve(undefined);
      });
    },
    local: () => chrome.storage.local._data(),
    session: () => chrome.storage.session._data(),
  };

  globalThis.chrome = chrome;
  globalThis.self = globalThis;
  return env;
}

let counter = 0;
/** Fresh copy of background.js wired to a fresh mock. */
export async function loadBackground(opts) {
  const env = installMockChrome(opts);
  await import(new URL(`../background.js?i=${++counter}`, import.meta.url));
  env.settle = async () => {
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setTimeout(r, 0));
      await self.wellbeingIdle();
    }
  };
  return env;
}
