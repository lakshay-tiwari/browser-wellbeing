// Site categories: defaults for common sites, plus user overrides stored in
// chrome.storage.local under "categoryOverrides" ({ domain: categoryId }).

export const CATEGORIES = [
  { id: "productive", name: "Productive", color: "#16a34a" },
  { id: "social", name: "Social", color: "#3b82f6" },
  { id: "entertainment", name: "Entertainment", color: "#e11d48" },
  { id: "news", name: "News", color: "#f59e0b" },
  { id: "shopping", name: "Shopping", color: "#a855f7" },
  { id: "other", name: "Other", color: "#94a3b8" },
];

export const CATEGORY_BY_ID = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]));

/** Categories that count as "wasted time". */
export const WASTED_CATEGORIES = ["social", "entertainment", "shopping"];

const DEFAULTS_BY_CATEGORY = {
  productive: [
    "github.com", "gitlab.com", "bitbucket.org", "stackoverflow.com", "stackexchange.com",
    "superuser.com", "serverfault.com", "askubuntu.com", "developer.mozilla.org",
    "docs.python.org", "learn.microsoft.com", "docs.microsoft.com", "developer.chrome.com",
    "developer.apple.com", "developer.android.com", "web.dev", "devdocs.io", "npmjs.com",
    "pypi.org", "crates.io", "pkg.go.dev", "go.dev", "rust-lang.org", "nodejs.org",
    "readthedocs.io", "readthedocs.org", "w3schools.com", "geeksforgeeks.org", "leetcode.com",
    "docs.google.com", "drive.google.com", "sheets.google.com", "slides.google.com",
    "calendar.google.com", "mail.google.com", "meet.google.com", "notion.so", "notion.site",
    "trello.com", "asana.com", "atlassian.net", "atlassian.com", "linear.app", "figma.com",
    "miro.com", "slack.com", "zoom.us", "teams.microsoft.com", "outlook.office.com",
    "outlook.live.com", "office.com", "overleaf.com", "wikipedia.org", "coursera.org",
    "edx.org", "khanacademy.org", "udemy.com", "chatgpt.com", "claude.ai", "anthropic.com",
    "gemini.google.com", "vercel.com", "netlify.com", "cloud.google.com", "aws.amazon.com",
    "console.aws.amazon.com", "portal.azure.com", "codepen.io", "codesandbox.io",
    "replit.com", "kaggle.com", "huggingface.co", "arxiv.org", "scholar.google.com",
  ],
  social: [
    "facebook.com", "instagram.com", "x.com", "twitter.com", "reddit.com", "linkedin.com",
    "tiktok.com", "snapchat.com", "pinterest.com", "tumblr.com", "threads.net",
    "bsky.app", "mastodon.social", "discord.com", "web.whatsapp.com", "whatsapp.com",
    "messenger.com", "web.telegram.org", "quora.com", "vk.com",
  ],
  entertainment: [
    "youtube.com", "m.youtube.com", "netflix.com", "twitch.tv", "primevideo.com",
    "hulu.com", "disneyplus.com", "hotstar.com", "max.com", "hbomax.com", "spotify.com",
    "open.spotify.com", "music.youtube.com", "soundcloud.com", "vimeo.com",
    "dailymotion.com", "crunchyroll.com", "9gag.com", "imgur.com", "steampowered.com",
    "store.steampowered.com", "epicgames.com", "roblox.com", "chess.com", "lichess.org",
    "imdb.com", "jiocinema.com", "sonyliv.com",
  ],
  news: [
    "news.google.com", "news.ycombinator.com", "bbc.com", "bbc.co.uk", "cnn.com",
    "nytimes.com", "theguardian.com", "washingtonpost.com", "reuters.com", "apnews.com",
    "bloomberg.com", "wsj.com", "ft.com", "economist.com", "aljazeera.com", "npr.org",
    "foxnews.com", "nbcnews.com", "cnbc.com", "theverge.com", "techcrunch.com",
    "arstechnica.com", "wired.com", "engadget.com", "timesofindia.indiatimes.com",
    "indiatimes.com", "hindustantimes.com", "ndtv.com", "thehindu.com",
    "indianexpress.com", "medium.com", "substack.com",
  ],
  shopping: [
    "amazon.com", "amazon.in", "amazon.co.uk", "amazon.de", "ebay.com", "etsy.com",
    "walmart.com", "target.com", "bestbuy.com", "aliexpress.com", "alibaba.com",
    "temu.com", "shein.com", "flipkart.com", "myntra.com", "ajio.com", "meesho.com",
    "ikea.com", "zara.com", "hm.com", "nike.com", "shopify.com", "costco.com",
  ],
};

export const DEFAULT_CATEGORY_MAP = Object.fromEntries(
  Object.entries(DEFAULTS_BY_CATEGORY).flatMap(([cat, domains]) => domains.map((d) => [d, cat]))
);

/** "a.b.example.com" -> ["a.b.example.com", "b.example.com", "example.com"]. */
export function domainLevels(domain) {
  const parts = domain.split(".");
  const levels = [];
  for (let i = 0; i < parts.length - 1; i++) levels.push(parts.slice(i).join("."));
  return levels.length ? levels : [domain];
}

/**
 * Looks `domain` up in a { domain: value } map, also matching parent domains
 * (so "en.wikipedia.org" matches "wikipedia.org"). Most specific wins.
 */
export function lookupDomain(domain, map) {
  for (const level of domainLevels(domain)) {
    if (Object.prototype.hasOwnProperty.call(map, level)) return map[level];
  }
  return undefined;
}

/** Category id for a domain. User overrides beat defaults at the same level. */
export function categoryFor(domain, overrides = {}) {
  for (const level of domainLevels(domain)) {
    const own = overrides[level];
    if (own && CATEGORY_BY_ID[own]) return own;
    const def = DEFAULT_CATEGORY_MAP[level];
    if (def) return def;
  }
  return "other";
}

export async function getOverrides() {
  const { categoryOverrides } = await chrome.storage.local.get("categoryOverrides");
  return categoryOverrides || {};
}

/** Sets (or, with categoryId null, removes) the user's category for a domain. */
export async function setOverride(domain, categoryId) {
  const overrides = await getOverrides();
  if (categoryId) overrides[domain] = categoryId;
  else delete overrides[domain];
  await chrome.storage.local.set({ categoryOverrides: overrides });
  return overrides;
}

/** { categoryId: seconds } for a { domain: seconds } day object. */
export function totalsByCategory(day, overrides = {}) {
  const totals = Object.fromEntries(CATEGORIES.map((c) => [c.id, 0]));
  for (const [domain, sec] of Object.entries(day || {})) {
    totals[categoryFor(domain, overrides)] += sec;
  }
  return totals;
}

export function wastedSeconds(categoryTotals) {
  return WASTED_CATEGORIES.reduce((sum, id) => sum + (categoryTotals[id] || 0), 0);
}
