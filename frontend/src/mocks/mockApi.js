/**
 * Local-only mock API for frontend UI work. Active ONLY when REACT_APP_MOCK=true and NODE_ENV !== 'production'.
 * Replaces the network layer of the two axios instances; the real login screen and Redux flow are untouched.
 * Unknown endpoints resolve with an empty success so pages render their empty states.
 */

import { mockRoiSummary, mockPublisherRoi, mockPublisherAdsAccounts, ROI_ACCOUNTS, ROI_CAMPAIGNS, ROI_COUNTRIES } from './roiData';
const MOCK_USERNAME = 'dashboard.mediamonetix';
const MOCK_PASSWORD = 'Mdmtx@3563ye';
const CLIENT_ID = '00000000-0000-4000-8000-000000000001';

export const MOCK_USER = {
  id: 'mock-admin-001',
  username: MOCK_USERNAME,
  email: 'dashboard@mediamonetix.com',
  role: 'admin',
  clientId: CLIENT_ID,
  permissions: null,
  isActive: true,
  lastLogin: null,
};

const MOCK_NETWORK = {
  id: CLIENT_ID,
  name: 'Demo Network',
  displayName: 'Demo Network',
  networkCode: '12345678',
  currency: 'USD',
};

const FULL_PERMS = {
  canAccessDashboard: true,
  canAccessReporting: true,
  canAccessDomainUser: true,
  canAccessRoi: false,
  canAccessMyAds: false,
  canLogin: true,
  canGenerateReports: true,
  canDownloadReports: true,
  canUseFilters: true,
  canUseReportBuilder: true,
  canSeeRevenue: true,
  canSeeImpressions: true,
  canSeeCTR: true,
  canSeeECPM: true,
  canSeeProgrammatic: true,
  allowedDomains: [],
  allowedSites: [],
  allowedAppIds: [],
  allowedAdUnits: [],
  dateRestriction: null,
};
const mockDomainUser = (n, username, password, perms) => ({
  id: `mock-user-${n}`,
  username,
  email: `${username}@example.com`,
  role: 'child',
  clientId: CLIENT_ID,
  networkName: MOCK_NETWORK.name,
  networkCode: MOCK_NETWORK.networkCode,
  permissions: { ...FULL_PERMS, ...perms },
  isActive: true,
  createdBy: 'admin',
  createdAt: `2026-0${n}-10T08:00:00.000Z`,
  lastLogin: `2026-11-2${n}T09:30:00.000Z`,
  password, // the admin list shows domain-user passwords in plain text
});

/** Shape of GET /users: an array (the Users table maps over it). */
const MOCK_USERS = [
  { ...MOCK_USER, networkName: MOCK_NETWORK.name, networkCode: MOCK_NETWORK.networkCode, createdAt: '2026-01-05T08:00:00.000Z' },
  mockDomainUser(1, 'financespher.team', 'Fs@4821pq', {
    allowedDomains: ['financespher.com'], allowedSites: ['finance11.financespher.com'], canAccessRoi: true,
  }),
  mockDomainUser(2, 'quizverse.ops', 'Qz@7710mn', { allowedDomains: ['quizverse.com'], canSeeECPM: false }),
  mockDomainUser(3, 'puzzle.apps', 'Pz@2294kd', { allowedAppIds: ['com.adnexus.puzzlequestsaga', 'com.adnexus.blockblastmaster'] }),
  mockDomainUser(4, 'regional.lead', 'Rl@9035xs', { canManageUsers: true, allowedDomains: ['dailynestly.com'], allowedSites: ['news24.dailynestly.com'] }),
];

const b64 = (o) => btoa(JSON.stringify(o)).replace(/=+$/, '');
// JWT-shaped so utils/auth/crossTabAuth can decode { id, sid } from it.
const MOCK_TOKEN = `${b64({ alg: 'none' })}.${b64({ id: MOCK_USER.id, sid: 'mock-session' })}.mock`;

function httpError(config, status, data) {
  const err = new Error(`Request failed with status code ${status}`);
  err.config = config;
  err.response = { status, data, headers: {}, config };
  return err;
}

function route(config) {
  const method = String(config.method || 'get').toLowerCase();
  const path = String(config.url || '').split('?')[0].replace(/^\/?(api\/)?/, '/');
  const hasToken = !!(config.headers && (config.headers.Authorization || config.headers.get?.('Authorization')));

  if (path === '/auth/login' && method === 'post') {
    let body = config.data;
    try { if (typeof body === 'string') body = JSON.parse(body); } catch { body = {}; }
    if (body?.username === MOCK_USERNAME && body?.password === MOCK_PASSWORD) {
      return { token: MOCK_TOKEN, user: MOCK_USER };
    }
    throw httpError(config, 401, { error: 'Invalid username or password.' });
  }
  if (path === '/auth/me' && method === 'get') {
    if (!hasToken) throw httpError(config, 401, { code: 'NOT_AUTHENTICATED', error: 'Not authenticated' });
    return MOCK_USER;
  }
  if (path === '/auth/me' && method === 'put') return MOCK_USER;
  if (path === '/auth/logout') return { ok: true };

  if (path === '/network/info') return { ...MOCK_NETWORK, isMock: false };
  if (path === '/clients/me') return { ...MOCK_NETWORK, networks: [MOCK_NETWORK], activeClientId: CLIENT_ID };
  if (path === '/clients/me/networks' || path === '/clients/me/accessible-networks') {
    return { networks: [MOCK_NETWORK], activeClientId: CLIENT_ID };
  }
  if (path === '/clients/me/active-network') return { activeClientId: CLIENT_ID };

  // Admin → AI tab: overview fixture (same shape the panel's unit test uses).
  if (path === '/ai/admin' && method === 'get') {
    const daily = Array.from({ length: 14 }, (_, i) => ({ day: `2026-11-${String(15 + i).padStart(2, '0')}`, calls: i, failures: i === 3 ? 1 : 0, tokens: i * 100 }));
    return {
      server: {
        enabled: true, defaultForAccounts: false,
        provider: {
          kind: 'anthropic', host: 'api.example.com', credentials: true,
          models: { fast: 'demo-fast', deep: 'demo-deep', chat: 'demo-chat' },
          thinking: { fast: false, deep: false, chat: false }, jsonMode: false,
          timeoutsSec: { fast: 90, deep: 120, chat: 90 },
        },
      },
      account: { enabled: true, reason: null, setting: true },
      limits: { requestsPerMinute: 10, userTokens: 1200, userLimit: 300000, clientTokens: 5000, clientLimit: 3000000 },
      jobs: { alerts: true, weeklyReport: false, prewarm: false },
      usage: {
        days: 7,
        features: [{ feature: 'preset-analysis', calls: 5, ok: 4, cache_hits: 3, failures: 1, p50_ms: 14000, p95_ms: 41000, input_tokens: 5000, output_tokens: 2000 }],
        totals: { calls: 5, failures: 1, cacheHits: 3, inputTokens: 5000, outputTokens: 2000, cost: 0, up: 2, down: 1 },
        daily,
      },
      tokens: {
        averagesDays: 90,
        averages: [{ feature: 'preset-analysis', requests: 4, avgInput: 1250, avgOutput: 500, avgTotal: 1750 }],
        series: { by: 'day', rows: daily.map((d) => ({ period: d.day, input: d.tokens, output: 0, tokens: d.tokens, requests: d.calls })) },
      },
      feedback: { up: 2, down: 1, recent: [] },
      failures: [],
    };
  }
  if (path === '/sheets/status') return { configured: true, serviceAccountEmail: 'sheets-export@demo-project.iam.gserviceaccount.com', connection: null };
  if (path === '/ads/my/accounts' && method === 'get') return { accounts: [] };
  // Admin → Google Ads tab: campaign mapping suggestions (empty but well-formed so the panel renders).
  if (path === '/ai/mapping-suggestions') return { stats: { unmappedCampaigns: 0, mappedCampaigns: 0 }, targets: [], suggestions: [] };
  if (path === '/ads/campaign-maps' && method === 'get') return { maps: [] };

  // Admin → Users list: array of users (admin + sample domain users / one sub-admin).
  if (path === '/users' && method === 'get') return MOCK_USERS;

  // Dashboard report fixture (UI testing only): deterministic, never used outside REACT_APP_MOCK dev mode.
  if (path === '/reports/dashboard/overview' || path === '/reports/dashboard') {
    const days = 14;
    const sites = ['example-news.com', 'sample-games.io', 'demo-recipes.net', 'test-sports.org'];
    const end = new Date('2026-11-28T00:00:00Z');
    const trend = [];
    const rows = [];
    for (let i = days - 1; i >= 0; i -= 1) {
      const d = new Date(end.getTime() - i * 86400000).toISOString().slice(0, 10);
      const wave = 1 + 0.18 * Math.sin((days - i) * 0.9);
      const impressions = Math.round(182000 * wave);
      const revenue = +(impressions * 0.0042).toFixed(2);
      trend.push({ date: d, revenue, impressions, clicks: Math.round(impressions * 0.012), ecpm: +((revenue / impressions) * 1000).toFixed(2), ctr: 0.012 });
      sites.forEach((site, k) => {
        const share = [0.4, 0.28, 0.2, 0.12][k];
        const imp = Math.round(impressions * share);
        rows.push({
          date: d, site, domain: site, impressions: imp, revenue: +(revenue * share).toFixed(2),
          ecpm: +((revenue / impressions) * 1000).toFixed(2), clicks: Math.round(imp * 0.012), viewableRate: 0.62 + k * 0.04,
        });
      });
    }
    const impressions = trend.reduce((a, t) => a + t.impressions, 0);
    const revenue = +trend.reduce((a, t) => a + t.revenue, 0).toFixed(2);
    const summary = { impressions, revenue, ecpm: +((revenue / impressions) * 1000).toFixed(2), viewability: 0.66, currency: 'USD' };
    return { status: 'ready', isMock: false, summary, trend, rows, pagination: { truncated: false } };
  }

  // Reporting: timezone list for switcher.
  if (path === '/reports/timezones') {
    return {
      networkTz: 'America/Los_Angeles',
      options: [
        { value: 'America/Los_Angeles', label: 'Los Angeles (network)', offset: 'UTC-8' },
        { value: 'America/New_York', label: 'New York', offset: 'UTC-5' },
        { value: 'Europe/London', label: 'London', offset: 'UTC+0' },
        { value: 'Asia/Kolkata', label: 'Kolkata', offset: 'UTC+5:30' },
      ],
      hourlyFrom: null,
      stale: false,
    };
  }

  // Reporting: filter catalog — domain/site/ad-unit/app lists for dropdowns.
  if (path === '/reports/filter-catalog') {
    return {
      domainRoots: ['financespher.com', 'quizverse.com', 'dailynestly.com', 'techpulse.io', 'gamearena.net'],
      siteHosts: [
        'finance11.financespher.com', 'markets.financespher.com',
        'quiz1.quizverse.com', 'trivia.quizverse.com',
        'news24.dailynestly.com', 'sports.dailynestly.com',
        'reviews.techpulse.io',
        'play.gamearena.net',
      ],
      sitesByDomain: {
        'financespher.com': ['finance11.financespher.com', 'markets.financespher.com'],
        'quizverse.com': ['quiz1.quizverse.com', 'trivia.quizverse.com'],
        'dailynestly.com': ['news24.dailynestly.com', 'sports.dailynestly.com'],
        'techpulse.io': ['reviews.techpulse.io'],
        'gamearena.net': ['play.gamearena.net'],
      },
      adUnitsByHost: {
        'finance11.financespher.com': ['finance11.financespher.com_header', 'finance11.financespher.com_sidebar', 'finance11.financespher.com_inter'],
        'quiz1.quizverse.com': ['quiz1.quizverse.com_banner', 'quiz1.quizverse.com_inter'],
        'news24.dailynestly.com': ['news24.dailynestly.com_top', 'news24.dailynestly.com_mid'],
        'reviews.techpulse.io': ['reviews.techpulse.io_header'],
        'play.gamearena.net': ['play.gamearena.net_rewarded', 'play.gamearena.net_inter'],
      },
      appPackages: ['com.adnexus.puzzlequestsaga', 'com.adnexus.blockblastmaster', 'com.adnexus.wordconnect'],
      noDomainsAssigned: false,
    };
  }

  // Reporting: detailed report — the main report table + summary + trend.
  if (path === '/reports/detailed') {
    const urlQs = String(config.url || '').split('?')[1] || '';
    const urlParams = Object.fromEntries(new URLSearchParams(urlQs));
    const bodyParams = typeof config.data === 'string' ? JSON.parse(config.data || '{}') : (config.data || {});
    const params = { ...urlParams, ...(config.params || {}), ...bodyParams };
    const sd = params.startDate || '2026-11-21';
    const ed = params.endDate || '2026-11-28';
    // eslint-disable-next-line no-console
    console.log('[mock] /reports/detailed', { sd, ed, params });
    const start = new Date(sd + 'T00:00:00Z');
    const end = new Date(ed + 'T00:00:00Z');
    const days = Math.max(1, Math.round((end - start) / 86400000) + 1);
    const domains = ['financespher.com', 'quizverse.com', 'dailynestly.com', 'techpulse.io', 'gamearena.net'];
    const siteMap = {
      'financespher.com': 'finance11.financespher.com',
      'quizverse.com': 'quiz1.quizverse.com',
      'dailynestly.com': 'news24.dailynestly.com',
      'techpulse.io': 'reviews.techpulse.io',
      'gamearena.net': 'play.gamearena.net',
    };
    const shares = [0.35, 0.25, 0.20, 0.12, 0.08];
    const rows = [];
    const trend = [];
    let totalRevenue = 0;
    let totalImpressions = 0;
    let totalClicks = 0;
    for (let d = 0; d < days; d++) {
      const dt = new Date(start.getTime() + d * 86400000).toISOString().slice(0, 10);
      const wave = 1 + 0.15 * Math.sin(d * 0.7);
      const dayImpressions = Math.round(245000 * wave);
      const dayRevenue = +(dayImpressions * 0.0048).toFixed(2);
      const dayClicks = Math.round(dayImpressions * 0.013);
      trend.push({
        date: dt,
        revenue: dayRevenue,
        impressions: dayImpressions,
        clicks: dayClicks,
        ecpm: +((dayRevenue / dayImpressions) * 1000).toFixed(2),
        ctr: +(dayClicks / dayImpressions).toFixed(4),
        fill_rate: 0.87 + Math.random() * 0.08,
      });
      totalRevenue += dayRevenue;
      totalImpressions += dayImpressions;
      totalClicks += dayClicks;
      domains.forEach((dom, k) => {
        const share = shares[k];
        const imp = Math.round(dayImpressions * share);
        const rev = +(dayRevenue * share).toFixed(2);
        const cl = Math.round(dayClicks * share);
        rows.push({
          date: dt,
          domain: dom,
          site_name: siteMap[dom],
          total_line_item_level_cpm_and_cpc_revenue: rev,
          total_line_item_level_impressions: imp,
          total_line_item_level_clicks: cl,
          total_line_item_level_ctr: imp > 0 ? +(cl / imp).toFixed(4) : 0,
          total_line_item_level_without_cpd_average_ecpm: imp > 0 ? +((rev / imp) * 1000).toFixed(2) : 0,
          total_fill_rate: +(0.84 + Math.random() * 0.12).toFixed(4),
          total_ad_server_impressions: imp,
          total_ad_server_clicks: cl,
        });
      });
    }
    return {
      status: 'ready',
      isMock: true,
      rows,
      trend,
      summary: {
        totalRevenue: +totalRevenue.toFixed(2),
        totalDomains: domains.length,
        offeredRecords: rows.length,
        impressions: totalImpressions,
        clicks: totalClicks,
        currency: 'USD',
      },
      coverage: { from: sd, to: ed, percent: 100 },
      pagination: { totalRows: rows.length, truncated: false },
    };
  }

  // Reporting: programmatic channel report.
  if (path === '/reports/programmatic') {
    const urlQs2 = String(config.url || '').split('?')[1] || '';
    const urlP2 = Object.fromEntries(new URLSearchParams(urlQs2));
    const bodyP2 = typeof config.data === 'string' ? JSON.parse(config.data || '{}') : (config.data || {});
    const params = { ...urlP2, ...(config.params || {}), ...bodyP2 };
    const sd = params.startDate || '2026-11-28';
    const ed = params.endDate || '2026-11-28';
    const start = new Date(sd + 'T00:00:00Z');
    const end = new Date(ed + 'T00:00:00Z');
    const days = Math.max(1, Math.round((end - start) / 86400000) + 1);
    const channels = ['AdX', 'Header Bidding', 'Open Bidding', 'Preferred Deals'];
    const rows = [];
    for (let d = 0; d < days; d++) {
      const dt = new Date(start.getTime() + d * 86400000).toISOString().slice(0, 10);
      channels.forEach((ch, k) => {
        const base = [120000, 65000, 42000, 18000][k];
        const imp = Math.round(base * (1 + 0.1 * Math.sin(d)));
        const rev = +(imp * [0.0052, 0.0044, 0.0038, 0.0065][k]).toFixed(2);
        rows.push({
          date: dt,
          programmatic_channel_name: ch,
          total_line_item_level_cpm_and_cpc_revenue: rev,
          total_line_item_level_impressions: imp,
          total_line_item_level_clicks: Math.round(imp * 0.011),
          total_line_item_level_ctr: 0.011,
          total_line_item_level_without_cpd_average_ecpm: +((rev / imp) * 1000).toFixed(2),
        });
      });
    }
    return {
      status: 'ready',
      isMock: true,
      rows,
      summary: {
        totalRevenue: +rows.reduce((a, r) => a + r.total_line_item_level_cpm_and_cpc_revenue, 0).toFixed(2),
        offeredRecords: rows.length,
        currency: 'USD',
      },
      pagination: { totalRows: rows.length, truncated: false },
    };
  }

  // Reporting country filter: array of { id, name }.
  if (path === '/reports/countries') {
    return [
      [1, 'United States'], [2, 'India'], [3, 'United Kingdom'], [4, 'Germany'], [5, 'Brazil'],
      [6, 'Indonesia'], [7, 'Canada'], [8, 'Australia'], [9, 'France'], [10, 'Philippines'],
    ].map(([id, name]) => ({ id, name }));
  }

  // Reporting — available timezones.
  if (path === '/reports/timezones') {
    return { options: [{ value: 'America/New_York', label: 'Eastern (ET)', offset: -5 }, { value: 'America/Los_Angeles', label: 'Pacific (PT)', offset: -8 }, { value: 'Europe/London', label: 'London (GMT)', offset: 0 }, { value: 'Asia/Kolkata', label: 'India (IST)', offset: 5.5 }, { value: 'Asia/Singapore', label: 'Singapore (SGT)', offset: 8 }], networkTz: 'Asia/Singapore', hourlyFrom: null };
  }

  // ROI fixtures (additive; mock mode only).
  if (path === '/roi/summary') return mockRoiSummary(config.params || {});
  if (path === '/roi/fx-rates') return { rates: { USD: 1, INR: 83.5 } };
  if (path === '/ads/roi-accounts') return { accounts: ROI_ACCOUNTS };
  if (path === '/ads/roi-campaigns') return { campaigns: ROI_CAMPAIGNS };
  if (path === '/ads/roi-countries') return { countries: ROI_COUNTRIES };
  if (path === '/ads/roi-related-targets') {
    return { apps: [{ id: 'com.novagames.puzzlequest', label: 'Puzzle Quest Saga' }, { id: 'com.novagames.wordconnect', label: 'Word Connect Pro' }, { id: 'com.pixelapps.racingrivals', label: 'Racing Rivals 3D' }] };
  }
  if (path === '/ads/roi-sites') return { sites: [{ id: 'finance11.example.com', label: 'finance11.example.com' }, { id: 'news2.example.com', label: 'news2.example.com' }] };
  if (path === '/admob/roi/ads-accounts' || path === '/adsense/roi/ads-accounts') return mockPublisherAdsAccounts();
  if (path === '/admob/roi' && method === 'get') return mockPublisherRoi(config.params || {}, 'admob');
  if (path === '/adsense/roi' && method === 'get') return mockPublisherRoi(config.params || {}, 'adsense');

  // AdMob / AdSense dashboards & reporting: flag the response as "sample" so the pages
  // show their own built-in sample data (productSampleData.js) instead of rendering empty.
  if (method === 'get' && /^\/(admob|adsense)\/(overview|kpis|trend|breakdowns|table)$/.test(path)) {
    return { isSample: true, rows: [] };
  }

  // Anything else: empty success.
  return method === 'get' ? {} : { ok: true };
}

export function installMockApi(...instances) {
  const adapter = async (config) => {
    const data = route(config);
    await new Promise((r) => setTimeout(r, 120));
    return { data, status: 200, statusText: 'OK', headers: {}, config, request: {} };
  };
  instances.forEach((inst) => { inst.defaults.adapter = adapter; });
  // eslint-disable-next-line no-console
  console.info('[mock] REACT_APP_MOCK=true — API calls are served locally. Login:', MOCK_USERNAME);
}

export const MOCK_ENABLED = process.env.REACT_APP_MOCK === 'true' && process.env.NODE_ENV !== 'production';
