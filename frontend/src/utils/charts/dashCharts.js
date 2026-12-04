const KEY_PREFIX = 'adnexus.dashCharts';

/** Dashboard chart catalog — ids are stable for localStorage. */
export const DASH_CHARTS = [
  { id: 'revenueSpend', label: 'Revenue vs Ad Spend' },
  { id: 'trend', label: 'Revenue growth & impressions' },
  { id: 'ctr', label: 'CTR over time' },
  { id: 'clicks', label: 'Clicks trend' },
  { id: 'fill', label: 'Fill rate' },
  { id: 'unfilled', label: 'Unfilled impressions' },
  { id: 'yield', label: 'Yield quality' },
  { id: 'revenueShare', label: 'Top Domains by Revenue' },
  { id: 'deviceShare', label: 'Device share' },
  { id: 'countryShare', label: 'Top Countries by Revenue' },
  { id: 'dailyEcpm', label: 'Daily eCPM' },
  { id: 'impsCountry', label: 'Impressions by country' },
  { id: 'revenueEcpm', label: 'Revenue vs eCPM' },
];

/** Charts a first-time visitor sees by default — the rest stay one click away via ChartVisibilityMenu. */
const DEFAULT_HIDDEN_CHARTS = [
  'trend', 'ctr', 'clicks', 'fill', 'unfilled', 'yield',
  'deviceShare', 'dailyEcpm', 'impsCountry', 'revenueEcpm',
];

const VALID = new Set(DASH_CHARTS.map((c) => c.id));

function storageKey(userId) {
  return `${KEY_PREFIX}:${userId || 'anon'}`;
}

export function loadHiddenDashCharts(userId) {
  try {
    const raw = localStorage.getItem(storageKey(userId));
    // No saved preference yet (first visit) — start on the curated, business-overview default
    // rather than showing all 13 charts at once. Once a user saves any preference (even "show all",
    // saved as []), that choice is respected from then on.
    if (raw === null) return [...DEFAULT_HIDDEN_CHARTS];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_HIDDEN_CHARTS];
    return parsed.filter((id) => VALID.has(id));
  } catch {
    return [...DEFAULT_HIDDEN_CHARTS];
  }
}

export function saveHiddenDashCharts(userId, hiddenIds) {
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(hiddenIds.filter((id) => VALID.has(id))));
  } catch {
    /* ignore */
  }
}

const COMPARE_KEY = 'adnexus.compareMode';

export function loadComparePrefs(userId) {
  try {
    const parsed = JSON.parse(localStorage.getItem(`${COMPARE_KEY}:${userId || 'anon'}`));
    if (!parsed || typeof parsed !== 'object') return { mode: 'prior', startDate: '', endDate: '' };
    const mode = ['prior', 'lastWeek', 'lastMonth', 'custom'].includes(parsed.mode) ? parsed.mode : 'prior';
    return {
      mode,
      startDate: String(parsed.startDate || ''),
      endDate: String(parsed.endDate || ''),
    };
  } catch {
    return { mode: 'prior', startDate: '', endDate: '' };
  }
}

export function saveComparePrefs(userId, prefs) {
  try {
    localStorage.setItem(`${COMPARE_KEY}:${userId || 'anon'}`, JSON.stringify({
      mode: prefs.mode || 'prior',
      startDate: prefs.startDate || '',
      endDate: prefs.endDate || '',
    }));
  } catch {
    /* ignore */
  }
}
