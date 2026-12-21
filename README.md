# Browser Wellbeing

**Digital wellbeing for your browser.** Browser Wellbeing is a Chrome extension that tracks how much time you spend on each website, shows where your day went, and helps you cut back with daily limits. Manifest V3, plain JavaScript, no frameworks and no build step.

<p align="center">
  <img src="docs/screenshot-popup.png" alt="Popup with today's time per site and category" width="300">
</p>

| Dashboard (last 7 days, dark mode) | Settings |
| --- | --- |
| ![Dashboard with category donut, daily stacked bars and top sites](docs/screenshot-dashboard.png) | ![Settings page with tracking, notifications, exclusions, categories, limits and data export](docs/screenshot-settings.png) |

<sub>Screenshots use sample data.</sub>

## Features

- **Accurate time tracking.** Counts time only for the active tab of the focused Chrome window. Stops when Chrome loses focus, when you're idle (default 60 seconds, configurable) or when the screen locks. A tab playing audio keeps counting while you're idle, so watching a video counts.
- **Popup with today's stats.** Total time today, sites sorted by time with icons and share bars, top 10 with "Show all", live time for the site you're on now.
- **Categories.** Productive, Social, Entertainment, News, Shopping, Other. About 200 common sites are mapped out of the box; click any site in the popup to change its category. Shows your **wasted time** (Social + Entertainment + Shopping).
- **Dashboard.** Today, last 7 days or last 30 days: time by category (donut), daily totals stacked by category, top sites table, and comparisons such as "Social: 2h 10m today, 35% more than your 7-day average".
- **Daily limits.** Set a limit per site (for example instagram.com: 30 min). You get a notification at 80%, and at 100% the site is replaced by a "You've hit your limit" page, with one 5-minute extension per day.
- **Daily summary.** A notification at a time you choose (default 21:00) with your total time, top 3 sites and wasted time. Click it to open the dashboard.
- **Settings.** Idle threshold, summary time, notifications on/off, excluded sites, custom categories, limits, history retention (default 90 days), CSV/JSON export, JSON import, and delete all data.

## Install (developer mode)

1. Download or clone this repository.
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select this folder (the one with `manifest.json`).
5. Pin Browser Wellbeing from the puzzle-piece menu, then click its icon.

After changing the code, click the reload button on the Browser Wellbeing card in `chrome://extensions`.

## Privacy

All data stays on your device, in Chrome's local extension storage. Browser Wellbeing has no server, no analytics and no account, and never sends your browsing history anywhere.

- The only network requests are site icons, loaded from Google's public favicon service (`https://www.google.com/s2/favicons`), which sees the names of the sites shown. Turn off **Show site icons** in settings to make Browser Wellbeing fully offline.
- Private (incognito) windows are never tracked.
- You can export or permanently delete your data at any time from the settings page.

## How it works

| File | Role |
| --- | --- |
| `background.js` | Service worker: tracking, idle detection, limits, summary, pruning, import/delete |
| `popup.*` | Today's stats and category editing |
| `dashboard.*` | History, charts and limits |
| `options.*` | Settings page |
| `blocked.*` | Page shown when a site's daily limit is reached |
| `shared/` | Helpers shared by the worker and pages (dates, categories, limits, history, export) |
| `lib/chart.umd.min.js` | [Chart.js](https://www.chartjs.org/) 4.6.3, bundled locally (MIT) |

Data lives in `chrome.storage.local`, one key per local date:

```json
{ "2026-12-21": { "youtube.com": 1234, "github.com": 3600 } }
```

plus `settings`, `categoryOverrides`, `limits` and `limitState`. The session being timed right now is kept in `chrome.storage.session` and written out every minute, so nothing is lost when Chrome stops the service worker. Time crossing midnight is split between the two days, and a gap of more than 3 minutes without a check (for example the computer sleeping) is not counted.

To inspect data, open `chrome://extensions`, click **service worker** on the Browser Wellbeing card, and run `await wellbeingDump()` in the console.

## Tests

The logic is tested in Node with a mocked `chrome` API (Node 18 or newer, no dependencies):

```bash
npm test
```

## License

[MIT](LICENSE). Chart.js is MIT licensed; see `lib/chart.js-LICENSE.md`.
