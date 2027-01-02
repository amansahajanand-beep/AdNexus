const crypto = require('crypto');
const { cache } = require('../gam/client');
const logger = require('../utils/logger');
const {
  scopeRowsToUser,
  trendFromRows,
  buildVisibility,
  canAccessPage,
  scopeCatalogOptionsForUser,
  getUserInventoryScope,
  getInventoryScopeCacheKey,
  userHasAssignedInventory,
  resolveScopedSqlInventoryOpts,
  rowMatchesAllowedAdUnits,
} = require('../utils/permissions');
const { todayInTZ, dateRangeInTZ, dateRangeYMDInTZ, listCalendarMonthsNewestFirst, shiftYMD } = require('../utils/datetime');
const { resolveAppFields, buildAppPackageMapsFromGamRows, buildAppPackageMapsFromMobileApps, mergeAppPackageMapData, mapsToPlain, packageListFromMapData, enrichRowsWithAppPackages, rehydrateAppPackageMaps, isLikelyAppPackage, isMobileAppRow } = require('../utils/appIdentity');
const { domainFromAdUnit, enrichReportRow, resolveInventoryFields, rootDomainFromHost, pickSiteHost, adUnitAlignsWithSiteHost } = require('../utils/adUnit');
const {
  findCachedInventoryRows,
  dedupeCatalogRows,
  enrichCatalogRow,
  CATALOG_CACHE_KEY,
  catalogCacheKey,
  mapGamRowInventory,
  buildAdUnitNameToIdMap,
  buildReportSiteMap,
  mergeUrlScanIntoCatalog,
  buildAdUnitsByHost,
  augmentAdUnitsByHost,
  findCachedAdUnitsByHost,
  applyCatalogSiteHosts,
  supplementCatalogWithSites,
  buildCatalogFilterOptions,
  collectHostsFromRawReport,
  buildDomainUserSiteContext,
  buildAssignedAdUnitHostMap,
  buildAdUnitSiteMapFromUrlScan,
  buildFilterAdUnitHostMap,
  fillAssignedSiteHostsForRows,
  sanitizeRowsSiteHosts,
} = require('../utils/inventoryCatalog');
const { fetchGAMInventoryData } = require('../utils/gamInventoryServices');
const { paginateRows, parsePaginationQuery } = require('../utils/pagination');
const { applyDateRestrictionToFilters } = require('../utils/dateRestriction');
const {
  aggregateDomainUserRows,
  filterDomainUserRows,
  summarizeDomainUserRows,
  enrichRowsWithCatalogSites,
} = require('../utils/domainUserAggregate');
const { readReportRangeFromStore } = require('./reportReadService');
const { singleflight } = require('../utils/singleflight');
const {
  rowMatchesInventoryFilters,
  hasInventoryFilters,
  filterRowsByInventory,
  toFilterArray,
  lookupCatalogAdUnitHost,
  inventoryFilterFamilyLabels,
} = require('../utils/inventoryFilters');
const { normalizeReportRows, rowsHaveMetrics } = require('../utils/rowNormalize');
const { kvGet, kvSet } = require('../utils/kvCache');
const {
  catalogIdToGamEnum,
  attachMetricsToRows,
  attachDimensionsToRows,
  parseMetricsFromGamRow,
  parseDimensionsFromGamRow,
  parseAllDimensionsFromGamRow,
  syncLegacyFields,
  pickRowRevenueDollars,
} = require('../utils/gamReportMetrics');

const { classifyReportingQuery, isGrainMetric } = require('../utils/warehouseGrain');
const { isMockClient, getClientId, getClient } = require('../utils/clientContext');
const {
  getToken,
  runReportAndDownload,
  fetchWithDedup,
  REPORT_CACHE_TTL,
} = require('./gamHelpers');

/** "No data" answers are cached briefly only — GAM may fill the same query later. */
const NO_DATA_RESPONSE_TTL = 60;

// ─── Redis + PostgreSQL helpers (graceful — if not configured, fall through to GAM) ─
let _redis = null, _db = null, _syncSvc = null, _gamSyncQueue = null;
function getRedis() {
  if (!_redis) try { _redis = require('../redisClient'); } catch (_) {}
  return _redis;
}
function getDB() {
  if (!_db) try { _db = require('../db'); } catch (_) {}
  return _db;
}
function getSyncSvc() {
  if (!_syncSvc) try { _syncSvc = require('./gamSyncService'); } catch (_) {}
  return _syncSvc;
}
function getQueue() {
  if (!_gamSyncQueue) try { _gamSyncQueue = require('../queues/gamSync').gamSyncQueue; } catch (_) {}
  return _gamSyncQueue;
}

function isSyncQueueLive() {
  try {
    const { isSyncQueueEnabled } = require('../queues/gamSync');
    return typeof isSyncQueueEnabled === 'function' ? isSyncQueueEnabled() : false;
  } catch (_) {
    return false;
  }
}

/** Reuse in-flight jobs; drop failed/completed so a cold miss can retry the same jobId. */
async function reuseOrClearJob(queue, jobId) {
  if (!queue?.getJob || !jobId) return false;
  const existing = await queue.getJob(jobId);
  if (!existing) return false;
  if (typeof existing.getState !== 'function') {
    // Disabled stub queue — never treat as a real in-flight job.
    return false;
  }
  const state = await existing.getState().catch(() => null);
  if (state === 'active' || state === 'waiting' || state === 'delayed' || state === 'paused') {
    return true;
  }
  try {
    await existing.remove();
  } catch (_) { /* ignore */ }
  return false;
}

/**
 * GET|POST /api/reports/range?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD
 * Returns rows from Redis or Postgres, or queues an on-demand job when no data exists.
 */
function buildRangeResponse(allRows, filters, user, currency, isMock) {
  const rows = prepareScopedReportRows(allRows, filters, user);
  const trend = trendFromRows(rows);
  const summary = deriveDashboardSummary(rows, trend, currency, isMock);
  const pagination = { totalRows: rows.length, allRows: true };
  return applyVisibility({ summary, rows, trend, isMock, pagination }, user, {});
}

async function handleRangeReport(req, res) {
  const { startDate, endDate } = req.query || {};
  if (!startDate || !endDate) return res.status(400).json({ error: 'startDate and endDate are required (YYYY-MM-DD)' });
  try {
    logger.info('handleRangeReport called', { startDate, endDate, userId: req.user?.id });
    if (isMockClient()) {
      const base = mockDetailed(req.query);
      return res.json(buildRangeResponse(base.rows, req.query, req.user, 'USD', true));
    }

      const { rows: allRows } = await readReportRangeFromStore(startDate, endDate, req.user?.id);
      const currency = process.env.GAM_CURRENCY || null;
      const preparedRows = Array.isArray(allRows) ? normalizeReportRows(allRows) : [];
      logger.info('handleRangeReport normalized rows', { normalizedCount: preparedRows.length });
      return res.json(buildRangeResponse(preparedRows, req.query, req.user, currency, false));
  } catch (e) {
    logger.error('Range report error:', e.message);
    return res.status(500).json({ error: 'Failed to fetch report range' });
  }
}
// ─── Mock data generators ─────────────────────────────────────────────────────
function mockSummary() {
  return {
    revenue: (Math.random() * 200000 + 300000).toFixed(2),
    impressions: Math.floor(Math.random() * 500000000 + 2000000000),
    clicks: Math.floor(Math.random() * 5000000 + 7000000),
    ctr: (Math.random() * 0.1 + 0.28).toFixed(4),
    fillRate: (Math.random() * 5 + 83).toFixed(1),
    ecpm: (Math.random() * 50 + 150).toFixed(2),
    revenueChange: +(Math.random() * 20 - 5).toFixed(1),
    impressionsChange: +(Math.random() * 15 - 3).toFixed(1),
    clicksChange: +(Math.random() * 10 - 4).toFixed(1),
    ctrChange: +(Math.random() * 0.05 - 0.01).toFixed(2),
    fillRateChange: +(Math.random() * 4 - 1).toFixed(1),
    ecpmChange: +(Math.random() * 10 - 2).toFixed(1),
    isMock: true
  };
}

function mockTrend(days, metric) {
  const result = [];
  const now = new Date();
  let base = metric === 'revenue' ? 12000 : metric === 'impressions' ? 90000000 : 0.003;
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    const dateStr = d.toISOString().slice(0, 10);
    base = base * (1 + (Math.random() * 0.1 - 0.04));
    result.push({ date: dateStr, value: +base.toFixed(metric === 'ctr' ? 5 : 0) });
  }
  return result;
}

function mockAdTypes() {
  return [
    { name: 'Display', revenue: 198450, impressions: 1120000000 },
    { name: 'Video', revenue: 147200, impressions: 872000000 },
    { name: 'Native', revenue: 84600, impressions: 510000000 },
    { name: 'Mobile', revenue: 52300, impressions: 340000000 },
    { name: 'Interstitial', revenue: 31800, impressions: 180000000 },
  ];
}

function mockAdvertisers() {
  return [
    { name: 'Flipkart', revenue: 124000, impressions: 284000000, clicks: 912000 },
    { name: 'Amazon India', revenue: 101000, impressions: 196000000, clicks: 620000 },
    { name: 'HDFC Bank', revenue: 78000, impressions: 142000000, clicks: 398000 },
    { name: 'Swiggy', revenue: 52000, impressions: 98000000, clicks: 288000 },
    { name: "Byju's", revenue: 46000, impressions: 89000000, clicks: 242000 },
    { name: 'MakeMyTrip', revenue: 39000, impressions: 76000000, clicks: 198000 },
    { name: 'OnePlus India', revenue: 35000, impressions: 68000000, clicks: 188000 },
    { name: 'LIC', revenue: 28000, impressions: 52000000, clicks: 134000 },
  ];
}

// ─── REAL API helpers ─────────────────────────────────────────────────────────

// GAM transport: getToken / gamSOAP / runReportAndDownload / fetchWithDedup live in services/gamHelpers

// Date range anchored on "today" in the app timezone (Asia/Singapore).
function getDateRange(days) {
  return dateRangeInTZ(days);
}

// Normalize a query param that may arrive as a single value, a repeated key
// (Express → array), or be absent, into a clean array of trimmed strings.
function asArray(v) {
  if (v == null) return [];
  return (Array.isArray(v) ? v : [v]).map(s => String(s).trim()).filter(Boolean);
}

/**
 * Report column ids arrive as a repeated key (an array) from the browser, but in-process callers such as the AI
 * services join them with commas. Column ids never contain a comma, so both spellings mean the same list.
 */
function splitIdList(v) {
  if (v == null) return v;
  const list = Array.isArray(v) ? v : [v];
  if (!list.some((s) => String(s).includes(','))) return v;
  return list.flatMap((s) => String(s).split(',')).map((s) => s.trim()).filter(Boolean);
}

function inclusiveDayCount(startDate, endDate) {
  const startMs = new Date(`${startDate}T12:00:00`).getTime();
  const endMs = new Date(`${endDate}T12:00:00`).getTime();
  return Math.max(1, Math.round((endMs - startMs) / 86400000) + 1);
}

function enrichRowsWithCountryFilter(rows, countryIds) {
  const ids = asArray(countryIds).map(String).filter(Boolean);
  if (!ids.length) return rows;
  const list = cache.get('report_countries') || [];
  const names = ids
    .map((id) => list.find((c) => String(c.id) === id)?.name)
    .filter(Boolean);
  if (!names.length) return rows;
  const label = names.length === 1 ? names[0] : names.join(', ');
  return rows.map((row) => {
    if (row.country || row.dimensions?.country_name) return row;
    return {
      ...row,
      country: label,
      dimensions: { ...(row.dimensions || {}), country_name: label },
    };
  });
}

/** Narrow Postgres rows by country id and/or name (GAM uses criteria ids). */
function filterRowsByCountrySelection(rows, country) {
  const ids = asArray(country).map(String).filter(Boolean);
  if (!ids.length) return rows;
  const list = cache.get('report_countries') || [];
  const names = new Set();
  for (const id of ids) {
    const fromList = list.find((c) => String(c.id) === id)?.name;
    if (fromList) names.add(String(fromList).toLowerCase());
    else if (!/^\d+$/.test(id)) names.add(id.toLowerCase());
  }
  if (!names.size) return null; // cannot map → caller should skip DB
  return rows.filter((r) => {
    const c = String(r.country || r.COUNTRY_NAME || r.country_name || '').toLowerCase();
    return c && names.has(c);
  });
}

function resolveCountryNamesForDb(country) {
  const ids = asArray(country).map(String).filter(Boolean);
  if (!ids.length) return [];
  const list = cache.get('report_countries') || [];
  const names = [];
  for (const id of ids) {
    const fromList = list.find((c) => String(c.id) === id)?.name;
    if (fromList) names.push(String(fromList));
    else if (!/^\d+$/.test(id)) names.push(id);
  }
  return names;
}

/** Build SQL LIKE patterns so inventory filters run in Postgres, not on 100k+ JS rows. */
function buildAdUnitSqlPatterns(filters = {}) {
  const patterns = new Set();
  const addHost = (raw) => {
    const h = String(raw || '').trim().toLowerCase();
    if (!h) return;
    // One contains-pattern per host (avoid 3x explosion which made LIKE ANY tiny-scan slow).
    patterns.add(`%${h}%`);
  };
  for (const d of toFilterArray(filters.domain)) addHost(d);
  for (const s of toFilterArray(filters.site)) addHost(s);
  return [...patterns];
}

function buildExactAdUnitNames(filters = {}) {
  return toFilterArray(filters.domainName)
    .map((s) => String(s || '').trim())
    .filter(Boolean);
}

function buildDomainSiteFilters(filters = {}) {
  return {
    domains: toFilterArray(filters.domain).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean),
    sites: toFilterArray(filters.site).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean),
  };
}

/**
 * Redis/memory already checked by callers.
 * Postgres-first lean read: report_present (today) + report_daily (past).
 * Inventory/country filters are pushed into SQL when possible.
 */
async function tryLoadReportRowsFromDb(startDate, endDate, { country, domain, site, domainName, domainId } = {}) {
  const svc = getSyncSvc();
  if (!svc?.fetchLeanRowsFromDB && !svc?.fetchFromDB) return null;

  // Prefer complete coverage, but still serve whatever lean rows exist so a
  // mid-sync gap never forces a ~70s live GAM round-trip for the dashboard.
  const covered = svc.hasCompleteDbCoverage
    ? await svc.hasCompleteDbCoverage(startDate, endDate)
    : false;

  const countryNames = resolveCountryNamesForDb(country);
  if (asArray(country).length && !countryNames.length) return null;

  const adUnitNames = buildExactAdUnitNames({ domainName });
  const { domains, sites } = buildDomainSiteFilters({ domain, site });
  const apps = toFilterArray(domainId).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);
  const adUnitPatterns = (!domains.length && !sites.length && !adUnitNames.length && !apps.length)
    ? buildAdUnitSqlPatterns({ domain, site })
    : [];

  const t0 = Date.now();
  let rows;
  if (svc.fetchLeanRowsFromDB) {
    rows = await svc.fetchLeanRowsFromDB(startDate, endDate, {
      countryNames,
      adUnitNames,
      domains,
      sites,
      apps,
      adUnitPatterns,
    });
    if (svc.rowsHaveLeanMetrics ? !svc.rowsHaveLeanMetrics(rows) : !rowsHaveMetrics(rows)) {
      return null;
    }
  } else {
    const dbRows = await svc.fetchFromDB(startDate, endDate);
    if (!dbRows.length) return null;
    rows = normalizeReportRows(dbRows.map((row) => ({
      ...row.dimensions,
      ...row.metrics,
      report_date: row.report_date,
    })));
    if (!rowsHaveMetrics(rows)) return null;
    if (countryNames.length) {
      const filtered = filterRowsByCountrySelection(rows, country);
      if (filtered == null || !filtered.length) return null;
      rows = filtered;
    }
  }

  if (!covered) {
    logger.info(
      `Postgres lean load ${startDate}..${endDate} → ${rows.length} rows in ${Date.now() - t0}ms`
      + ' (partial coverage — serving DB anyway to avoid GAM)'
    );
  } else {
    logger.info(
      `Postgres lean load ${startDate}..${endDate} → ${rows.length} rows in ${Date.now() - t0}ms`
      + ((domains.length || sites.length || adUnitPatterns.length || adUnitNames.length || apps.length)
        ? ' (SQL inventory filter)' : '')
    );
  }
  return rows;
}

function buildCountryFilter(country) {
  const ids = asArray(country)
    .map((c) => parseInt(c, 10))
    .filter((n) => Number.isFinite(n));
  if (!ids.length) return '';
  if (ids.length === 1) {
    return `\n    <statement><query>WHERE COUNTRY_CRITERIA_ID = ${ids[0]}</query></statement>`;
  }
  return `\n    <statement><query>WHERE COUNTRY_CRITERIA_ID IN (${ids.join(',')})</query></statement>`;
}

// Stable cache key for a filter set (arrays sorted so order doesn't matter).
let _cacheGenMemo = { clientId: null, value: 0, at: 0 };

/** Prefix memory/Redis keys with active network client_id (never share across networks). */
function withTenantCacheKey(key) {
  try {
    const { tenantKey } = require('../utils/clientContext');
    return tenantKey(String(key || ''));
  } catch (_) {
    return String(key || '');
  }
}

/**
 * Cache-key part for "who sees this payload": users with the same role, inventory scope and
 * visibility flags get identical responses, so they share one cache entry instead of one each.
 */
function userCacheScope(user) {
  if (!user) return 'anon';
  try {
    const raw = [
      user.role || '',
      getInventoryScopeCacheKey(user),
      JSON.stringify(buildVisibility(user)),
    ].join('#');
    return `u${crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16)}`;
  } catch (_) {
    return String(user.id || 'anon');
  }
}

async function currentCacheGen() {
  const { getClientId, tenantKey } = require('../utils/clientContext');
  const cid = getClientId() || 'none';
  if (_cacheGenMemo.clientId === cid && Date.now() - _cacheGenMemo.at < 5000) {
    return _cacheGenMemo.value;
  }
  try {
    const { getCacheGeneration } = require('../redisClient');
    _cacheGenMemo = {
      clientId: cid,
      value: await getCacheGeneration(tenantKey('')) || 0,
      at: Date.now(),
    };
  } catch (_) {
    _cacheGenMemo = { clientId: cid, value: 0, at: Date.now() };
  }
  return _cacheGenMemo.value;
}

function filterCacheKey({
  startDate, endDate, country, domainId, domainName, domain, site,
  reportDimensions, reportMetrics,
}) {
  // Upstash Redis rejects keys > 32KB. Full assigned domain/site/app lists
  // easily exceed that when joined with "|", so hash any oversized part.
  const part = (v) => {
    const sorted = asArray(v).map((x) => String(x)).slice().sort();
    const joined = sorted.join('|');
    if (Buffer.byteLength(joined, 'utf8') <= 512) return joined;
    return `h${crypto.createHash('sha256').update(joined).digest('hex').slice(0, 24)}x${sorted.length}`;
  };
  return [
    startDate, endDate, part(country),
    part(domainId), part(domainName), part(domain), part(site),
    part(reportDimensions), part(reportMetrics),
  ].join('_');
}

// ─── Detailed report (mock generator) ─────────────────────────────────────────
// Each entry is one inventory combination so the four levels are clearly
// distinct in mock mode:
//   appId   → App ID    (MOBILE_APP_NAME)
//   site    → Ad Unit   (AD_UNIT_NAME, full name with id)
//   siteUrl / gamSite → Site      (SITE_NAME / subdomain host)
//   gamDomain         → Domain name (GAM DOMAIN / top private domain)
const MOCK_SITES = [
  { appId: 'com.arena.hub',     site: 'arenahubply.com_inter (23353334942)', siteUrl: 'arenahubply.com',     country: 'India' },
  { appId: 'com.arena.hub',     site: 'arenahubply.com_d1 (23353334943)',    siteUrl: 'm.arenahubply.com',   country: 'India' },
  { appId: 'com.arena.hub',     site: 'arenahubply.com_d2 (23353334944)',    siteUrl: 'amp.arenahubply.com', country: 'United States' },
  { appId: 'com.freez.games',   site: 'Freezgames.com_inter (23339683599)',  siteUrl: 'freezgames.com',      country: 'United States' },
  { appId: 'com.freez.games',   site: 'Freezgames.com_rewarded (23339683600)', siteUrl: 'play.freezgames.com', country: 'United Kingdom' },
  { appId: 'com.news.dailyfeed', site: 'newsdaily.com_top (23341110021)',    siteUrl: 'newsdaily.com',       country: 'India' },
  { appId: 'com.news.dailyfeed', site: 'newsdaily.com_side (23341110022)',   siteUrl: 'in.newsdaily.com',    country: 'United Arab Emirates' },
  { appId: 'com.shop.dealsnow', site: 'dealsnow.com_home (23344550010)',     siteUrl: 'dealsnow.com',        country: 'United Kingdom' },
  { appId: 'com.video.streamhub', site: 'streamhub.com_pre (23346770088)',   siteUrl: 'watch.streamhub.com', country: 'India' },
];

function eachDate(startDate, endDate) {
  const out = [];
  const s = new Date(startDate + 'T00:00:00Z');
  const e = new Date(endDate + 'T00:00:00Z');
  for (let d = new Date(s); d <= e; d.setUTCDate(d.getUTCDate() + 1)) {
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

function mockDetailed({
  startDate, endDate, country, domainId, domainName, domain, site,
  reportDimensions, reportMetrics,
}) {
  const apps = asArray(domainId);       // App ID  (MOBILE_APP_NAME)
  const adUnits = asArray(domainName);  // Ad Unit (AD_UNIT_NAME)
  const domains = asArray(domain);      // Domain  (root of ad-unit name)
  const siteUrls = asArray(site);       // Site    (DOMAIN dimension)

  let sites = MOCK_SITES.slice();
  if (country) {
    const countries = asArray(country).map((c) => c.toLowerCase());
    sites = sites.filter((s) => countries.includes(s.country.toLowerCase()));
  }
  if (apps.length) sites = sites.filter(s => apps.includes(s.appId));
  if (adUnits.length) sites = sites.filter(s => adUnits.includes(s.site));
  if (domains.length) {
    sites = sites.filter(s => domains.includes(resolveInventoryFields(s.site, s.siteUrl).domainName));
  }
  if (siteUrls.length) {
    sites = sites.filter(s => siteUrls.includes(resolveInventoryFields(s.site, s.siteUrl).siteName));
  }

  const dates = eachDate(startDate, endDate);
  const rows = [];
  const trendMap = {};

  dates.forEach(date => {
    sites.forEach(s => {
      const impression = Math.floor(Math.random() * 6000 + 1500);
      const revenue = +(impression * (Math.random() * 0.004 + 0.001)).toFixed(2);
      const ectr = +(Math.random() * 1.2 + 0.2).toFixed(2);
      const ctr = +(Math.random() * 1.0 + 0.1).toFixed(2);
      const adxMatchRate = +(Math.random() * 25 + 70).toFixed(2);
      const fillRate = +(Math.random() * 30 + 60).toFixed(2);
      const viewableRate = +(Math.random() * 35 + 45).toFixed(2);
      const ecpm = impression > 0 ? +((revenue / impression) * 1000).toFixed(2) : 0;
      const inv = resolveInventoryFields(s.site, s.siteUrl);
      const dimensions = {};
      asArray(reportDimensions).forEach((dimId) => {
        if (dimId === 'date') dimensions.date = date;
        else if (dimId === 'mobile_app_name') dimensions.mobile_app_name = s.appId;
        else if (dimId === 'ad_unit_name') dimensions.ad_unit_name = s.site;
        else if (dimId === 'domain') dimensions.domain = inv.domainName;
        else if (dimId === 'site_name') dimensions.site_name = inv.siteName;
        else if (dimId === 'url_name') dimensions.url_name = s.siteUrl;
        else dimensions[dimId] = `${dimId}:${s.site}`;
      });
      rows.push(enrichReportRow({
        date, appId: s.appId, site: s.site, siteUrl: s.siteUrl, country: s.country,
        gamDomain: rootDomainFromHost(s.siteUrl) || domainFromAdUnit(s.site),
        gamSite: s.siteUrl,
        revenue, impression, ectr, ctr, adxMatchRate, fillRate, viewableRate, ecpm,
        dimensions,
      }));
      trendMap[date] = (trendMap[date] || 0) + revenue;
    });
  });

  const enriched = attachDimensionsToRows(
    attachMetricsToRows(rows.map(syncLegacyFields), asArray(reportMetrics), { fillMissing: true }),
    asArray(reportDimensions)
  );
  const totalRevenue = +enriched.reduce((a, r) => a + r.revenue, 0).toFixed(2);
  const domainKeys = new Set();
  for (const r of enriched) {
    const domain = String(r.domainName || r.domain || r.gamDomain || '').trim().toLowerCase();
    const app = String(r.appId || r.appPackage || '').trim().toLowerCase();
    if (domain) domainKeys.add(`web:${domain}`);
    if (app) domainKeys.add(`app:${app}`);
  }
  const totalDomains = domainKeys.size;
  const trend = dates.map(date => ({ date, earning: +(trendMap[date] || 0).toFixed(2) }));

  return {
    summary: { totalRevenue, totalDomains, offeredRecords: enriched.length, currency: 'USD' },
    rows: enriched,
    trend,
    isMock: true,
    reportDimensions: asArray(reportDimensions),
    reportMetrics: asArray(reportMetrics),
  };
}

// ─── Shared helpers ───────────────────────────────────────────────────────────

// GAM dimension sets in order from most-to-least specific.
// Fewer sets = fewer costly retries when a set fails. Keep only the 3 most
// reliable combos; DOMAIN is excluded from early attempts (often unsupported).
const DETAILED_REPORT_DIMENSIONS = [
  // Prefer sets GAM accepts with country + device (DOMAIN+URL_NAME combo often fails).
  ['DATE', 'COUNTRY_NAME', 'DEVICE_CATEGORY_NAME', 'MOBILE_APP_NAME', 'SITE_NAME', 'AD_UNIT_NAME', 'AD_UNIT_ID'],
  ['DATE', 'COUNTRY_NAME', 'DEVICE_CATEGORY_NAME', 'AD_UNIT_NAME', 'AD_UNIT_ID'],
  ['DATE', 'COUNTRY_NAME', 'DEVICE_CATEGORY_NAME', 'AD_UNIT_NAME'],
  ['DATE', 'COUNTRY_NAME', 'DEVICE_CATEGORY_NAME', 'MOBILE_APP_NAME', 'DOMAIN', 'SITE_NAME', 'AD_UNIT_NAME', 'AD_UNIT_ID'],
  ['DATE', 'COUNTRY_NAME', 'MOBILE_APP_NAME', 'SITE_NAME', 'AD_UNIT_NAME', 'AD_UNIT_ID'],
  ['DATE', 'COUNTRY_NAME', 'AD_UNIT_NAME', 'AD_UNIT_ID'],
  ['DATE', 'DEVICE_CATEGORY_NAME', 'AD_UNIT_NAME'],
  ['DATE', 'MOBILE_APP_NAME', 'SITE_NAME', 'AD_UNIT_NAME', 'AD_UNIT_ID'],
  ['DATE', 'MOBILE_APP_NAME', 'AD_UNIT_NAME', 'AD_UNIT_ID'],
  ['DATE', 'AD_UNIT_NAME'],
];

/** Dimension sets that return line-item revenue (skip URL_NAME-only combos with empty metrics). */
const DOMAIN_USER_DIMENSION_SETS = [
  ['DATE', 'COUNTRY_NAME', 'DEVICE_CATEGORY_NAME', 'MOBILE_APP_NAME', 'SITE_NAME', 'AD_UNIT_NAME', 'AD_UNIT_ID'],
  ['DATE', 'COUNTRY_NAME', 'DEVICE_CATEGORY_NAME', 'MOBILE_APP_NAME', 'DOMAIN', 'SITE_NAME', 'AD_UNIT_NAME', 'AD_UNIT_ID'],
  ['DATE', 'COUNTRY_NAME', 'DEVICE_CATEGORY_NAME', 'MOBILE_APP_NAME', 'AD_UNIT_NAME', 'AD_UNIT_ID'],
  ['DATE', 'COUNTRY_NAME', 'DEVICE_CATEGORY_NAME', 'AD_UNIT_NAME'],
  ['DATE', 'MOBILE_APP_RESOLVED_ID', 'MOBILE_APP_NAME', 'DOMAIN', 'SITE_NAME', 'AD_UNIT_NAME', 'AD_UNIT_ID'],
  ['DATE', 'MOBILE_APP_NAME', 'DOMAIN', 'SITE_NAME', 'AD_UNIT_NAME', 'AD_UNIT_ID'],
  ['DATE', 'MOBILE_APP_RESOLVED_ID', 'MOBILE_APP_NAME', 'AD_UNIT_NAME', 'AD_UNIT_ID'],
  ['DATE', 'MOBILE_APP_NAME', 'AD_UNIT_NAME', 'AD_UNIT_ID'],
  ['DATE', 'AD_UNIT_NAME'],
];

// Filter dropdown catalogue — prefer DOMAIN + URL_NAME for correct root domain / subdomain lists.
const CATALOG_REPORT_DIMENSIONS = ['DATE', 'MOBILE_APP_NAME', 'DOMAIN', 'URL_NAME', 'SITE_NAME', 'AD_UNIT_NAME', 'AD_UNIT_ID'];
const CATALOG_REPORT_DIMENSIONS_FALLBACK = ['DATE', 'MOBILE_APP_NAME', 'URL_NAME', 'SITE_NAME', 'AD_UNIT_NAME', 'AD_UNIT_ID'];
/** GAM report scans for App + App ID (package) — merge all successful runs. */
const APP_PACKAGE_SCAN_DIMENSIONS_LIST = [
  ['DATE', 'MOBILE_APP_RESOLVED_ID', 'MOBILE_APP_NAME'],
  ['MOBILE_APP_RESOLVED_ID', 'MOBILE_APP_NAME'],
  ['DATE', 'MOBILE_APP_RESOLVED_ID'],
];
const APP_PACKAGE_SCAN_DAYS = 90;
const APP_PACKAGE_SCAN_METRICS = ['TOTAL_LINE_ITEM_LEVEL_IMPRESSIONS'];
// Extra GAM scans for URL_NAME (often empty alongside MOBILE_APP_NAME on this network).
const SITE_URL_SCAN_DIMENSIONS_LIST = [
  ['DATE', 'SITE_NAME', 'COUNTRY_NAME'],
  ['DATE', 'SITE_NAME'],
  ['DATE', 'DOMAIN', 'SITE_NAME', 'URL_NAME'],
  ['DATE', 'DOMAIN', 'SITE_NAME', 'URL_NAME', 'AD_UNIT_NAME'],
  ['DATE', 'URL_NAME', 'SITE_NAME', 'AD_UNIT_NAME'],
];

const BASE_DETAIL_METRICS = [
  'TOTAL_LINE_ITEM_LEVEL_CPM_AND_CPC_REVENUE',
  'TOTAL_LINE_ITEM_LEVEL_IMPRESSIONS',
  'TOTAL_LINE_ITEM_LEVEL_CLICKS',
  'TOTAL_LINE_ITEM_LEVEL_CTR',
  'TOTAL_INVENTORY_LEVEL_UNFILLED_IMPRESSIONS',
];

const DEFAULT_DETAIL_METRICS = [
  ...BASE_DETAIL_METRICS,
  'TOTAL_ACTIVE_VIEW_VIEWABLE_IMPRESSIONS_RATE',
];

function buildDetailedReportQuery(startDate, endDate, countryFilter, dimensions, metrics = DEFAULT_DETAIL_METRICS) {
  const sd = startDate.split('-');
  const ed = endDate.split('-');
  const dimXML = dimensions.map((d) => `<dimensions>${d}</dimensions>`).join('\n    ');
  const colXML = [...new Set(metrics)].map((c) => `<columns>${c}</columns>`).join('\n    ');
  return `
    ${dimXML}
    <adUnitView>FLAT</adUnitView>
    ${colXML}
    <startDate><year>${sd[0]}</year><month>${+sd[1]}</month><day>${+sd[2]}</day></startDate>
    <endDate><year>${ed[0]}</year><month>${+ed[1]}</month><day>${+ed[2]}</day></endDate>
    <dateRangeType>CUSTOM_DATE</dateRangeType>${countryFilter}`;
}

function resolveDimensionSets(reportDimensions, opts = {}) {
  const custom = asArray(reportDimensions).map(catalogIdToGamEnum).filter(Boolean);
  const sets = [];
  const seen = new Set();
  const add = (dims) => {
    const list = [...new Set(dims.filter(Boolean))];
    if (!list.length) return;
    const key = list.join(',');
    if (seen.has(key)) return;
    seen.add(key);
    sets.push(list);
  };

  // Reporting custom queries: only try the user's dimensions (progressive shrink).
  // Do not inject unrelated default inventory dims — that would show non-requested data.
  const compatOnly = Boolean(opts.compatOnly);
  const wantsCountry = custom.includes('COUNTRY_NAME');
  const wantsSite = custom.includes('SITE_NAME') || custom.includes('URL_NAME');
  const wantsDomain = custom.includes('DOMAIN');
  const wantsApp = custom.includes('MOBILE_APP_RESOLVED_ID') || custom.includes('MOBILE_APP_NAME');

  if (custom.length) {
    // Country reports: try GAM-compatible sets FIRST.
    // DOMAIN+SITE+COUNTRY often fails COLUMNS_NOT_SUPPORTED and fastMode then
    // falls back to Site-only — which is why Country disappeared from results.
    if (wantsCountry) {
      if (wantsApp) {
        add(['DATE', 'COUNTRY_NAME', 'MOBILE_APP_RESOLVED_ID']);
        add(['DATE', 'COUNTRY_NAME', 'MOBILE_APP_NAME', 'MOBILE_APP_RESOLVED_ID']);
        add(['DATE', 'COUNTRY_NAME', 'MOBILE_APP_NAME']);
      }
      if (wantsSite) add(['DATE', 'SITE_NAME', 'COUNTRY_NAME']);
      if (wantsDomain) add(['DATE', 'DOMAIN', 'COUNTRY_NAME']);
      add(['DATE', 'COUNTRY_NAME']);
      // Full request last — may fail; country-safe sets above already preferred.
      add(custom.includes('DATE') ? custom : ['DATE', ...custom]);
    } else {
      add(custom);
      if (!custom.includes('DATE')) add(['DATE', ...custom]);
    }
    for (const n of [10, 8, 6, 4, 3, 2]) {
      if (custom.length > n) add(custom.slice(0, n));
    }
    const inventory = custom.filter((d) => !/PROGRAMMATIC|DEMAND_CHANNEL|ADVERTISER/i.test(d));
    if (inventory.length && inventory.length !== custom.length) add(inventory);
    if (inventory.length > 6) add(inventory.slice(0, 6));
    const singles = custom.filter((d) => d !== 'DATE').slice(0, 8);
    for (const d of singles) {
      add(['DATE', d]);
      add([d]);
    }
    if (custom.includes('DATE')) add(['DATE']);
  } else if (opts.useDomainUserSets) {
    for (const fallback of DOMAIN_USER_DIMENSION_SETS) add(fallback);
  }
  if (!compatOnly || !custom.length) {
    for (const fallback of DETAILED_REPORT_DIMENSIONS) add(fallback);
  }
  return sets.length ? sets : DETAILED_REPORT_DIMENSIONS;
}

// Friendly labels for GAM enums (must match frontend gamReportCatalogData labels).
const GAM_DIM_LABEL = {
  DATE: 'Date', MOBILE_APP_RESOLVED_ID: 'App ID', MOBILE_APP_NAME: 'App names', AD_UNIT_NAME: 'Ad unit', SITE_NAME: 'Site',
  DOMAIN: 'Domain', URL_NAME: 'URL', WEB_PROPERTY_CODE: 'Web Property Code',
  PROGRAMMATIC_CHANNEL_NAME: 'Programmatic channel', DEMAND_CHANNEL_NAME: 'Demand channel',
  CHANNEL_NAME: 'Channel', ADVERTISER_NAME: 'Advertiser', ORDER_NAME: 'Order',
  LINE_ITEM_NAME: 'Line item', CREATIVE_NAME: 'Creative', COUNTRY_NAME: 'Country',
  DEVICE_CATEGORY_NAME: 'Device category', BROWSER_NAME: 'Browser',
  OPERATING_SYSTEM_NAME: 'OS', CUSTOM_TARGETING_VALUE_ID: 'Custom targeting',
  AD_TECHNOLOGY_PROVIDER_DOMAIN: 'Ad tech provider',
  ADVERTISER_DOMAIN_NAME: 'Advertiser domain',
};

const GAM_MET_LABEL = {
  TOTAL_LINE_ITEM_LEVEL_CPM_AND_CPC_REVENUE: 'Revenue',
  TOTAL_LINE_ITEM_LEVEL_IMPRESSIONS: 'Impressions',
  TOTAL_LINE_ITEM_LEVEL_CLICKS: 'Clicks',
  TOTAL_LINE_ITEM_LEVEL_CTR: 'CTR',
  TOTAL_INVENTORY_LEVEL_UNFILLED_IMPRESSIONS: 'Unfilled impressions',
  PROGRAMMATIC_ELIGIBLE_IMPRESSIONS: 'Eligible impressions',
  PROGRAMMATIC_MATCHED_IMPRESSIONS: 'Matched impressions',
  PROGRAMMATIC_REVENUE: 'Programmatic revenue',
  TOTAL_ACTIVE_VIEW_VIEWABLE_IMPRESSIONS: 'Viewable impressions',
  TOTAL_ACTIVE_VIEW_VIEWABLE_IMPRESSIONS_RATE: 'Viewable rate',
  TOTAL_ACTIVE_VIEW_MEASURABLE_IMPRESSIONS_RATE: 'Measurable rate',
  TOTAL_LINE_ITEM_LEVEL_ALL_REVENUE: 'Total revenue',
  TOTAL_LINE_ITEM_LEVEL_WITHOUT_CPD_AVERAGE_ECPM: 'Total average eCPM',
  TOTAL_AD_REQUESTS: 'Total ad requests',
  TOTAL_UNMATCHED_AD_REQUESTS: 'Total unmatched ad requests',
  TOTAL_RESPONSES_SERVED: 'Total responses served',
  TOTAL_FILL_RATE: 'Total fill rate',
  TOTAL_CODE_SERVED_COUNT: 'Total code served count',
  TOTAL_PROGRAMMATIC_ELIGIBLE_AD_REQUESTS: 'Programmatic eligible ad requests',
  TOTAL_AVERAGE_ECPM: 'Total average eCPM',
  TOTAL_REVENUE: 'Total revenue',
};

/** GAM does not allow Total ad requests (and siblings) with App ID / App name. */
const APP_REPORT_DIMS = new Set(['MOBILE_APP_RESOLVED_ID', 'MOBILE_APP_NAME']);

/**
 * Closest GAM column that still breaks down by App ID.
 * Network totals differ from Total ad requests — label must stay honest.
 */
const APP_AD_REQUEST_SUBSTITUTIONS = {
  total_ad_requests: {
    toId: 'total_programmatic_eligible_ad_requests',
    toApi: 'TOTAL_PROGRAMMATIC_ELIGIBLE_AD_REQUESTS',
    fromLabel: 'Total ad requests',
    toLabel: 'Programmatic eligible ad requests',
  },
};

/**
 * Metrics GAM may reject with inventory dims, or that are not stored in lean grain.
 * Prefer storing real Ad Exchange / Ad Server / AdSense in report_grain.metrics
 * (see EXTENDED_GRAIN_METRICS). Keep aliases only for niche ids still missing.
 *
 * Labels stay honest via reportWarningSubstitutions when a rewrite still runs.
 */
const UNFILLED_METRIC_ID = 'total_inventory_level_unfilled_impressions';
const TARGETED_METRIC_ID = 'total_line_item_level_targeted_impressions';
// Asked for by the user but served from the stored Unfilled metric (see rewriteUnsupportedMetricsToWarehouse).
const FILL_DERIVED_IDS = new Set(['total_fill_rate', TARGETED_METRIC_ID]);

/**
 * Metric ids the page should keep. The warehouse rewrite swaps Fill rate / Targeted impressions for the stored Unfilled
 * metric, and the page restricts its columns to this list whenever a response carries a warning: report the ids the
 * user asked for, not the stand-in, or those columns vanish and an unrequested Unfilled column appears.
 */
function metricIdsForPage(ids = [], askedIds = []) {
  const asked = new Set((askedIds || []).map((m) => String(m).toLowerCase()));
  const out = (ids || []).filter((id) => String(id).toLowerCase() !== UNFILLED_METRIC_ID || asked.has(UNFILLED_METRIC_ID));
  for (const id of askedIds || []) {
    const k = String(id).toLowerCase();
    if (FILL_DERIVED_IDS.has(k) && !out.some((o) => String(o).toLowerCase() === k)) out.push(id);
  }
  return out;
}

const WAREHOUSE_METRIC_ALIASES = {
  // Niche Ad Exchange variants not yet in EXTENDED_GRAIN_METRICS
  ad_exchange_lift_earnings: {
    toId: 'ad_exchange_line_item_level_revenue',
    fromLabel: 'Ad Exchange lift earnings',
    toLabel: 'Ad Exchange revenue',
  },
};

function hasAppReportDimension(dimensionIds = []) {
  return asArray(dimensionIds).some((id) => APP_REPORT_DIMS.has(catalogIdToGamEnum(id)));
}

/**
 * When App ID/name is selected, rewrite Total ad requests to Programmatic eligible
 * ad requests so GAM accepts the query and the table still gets an ad-request column.
 */
function rewriteMetricsForAppDimensions(dimensionIds = [], metricIds = []) {
  if (!hasAppReportDimension(dimensionIds)) {
    return { metricIds: asArray(metricIds), substitutions: [] };
  }
  const substitutions = [];
  const out = [];
  const seen = new Set();
  for (const id of asArray(metricIds)) {
    const sub = APP_AD_REQUEST_SUBSTITUTIONS[String(id || '').toLowerCase()];
    if (sub) {
      substitutions.push({
        from: String(id).toLowerCase(),
        to: sub.toId,
        fromLabel: sub.fromLabel,
        toLabel: sub.toLabel,
      });
      if (!seen.has(sub.toId)) {
        seen.add(sub.toId);
        out.push(sub.toId);
      }
      continue;
    }
    const key = String(id || '').toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(id);
    }
  }
  return { metricIds: out, substitutions };
}

/**
 * When dimensions are all warehouse grain dims but metrics are not (e.g. Ad Exchange
 * with Country), map metrics onto SAFE warehouse columns so Reporting can answer
 * from report_grain instead of waiting on an adhoc GAM job GAM may reject.
 */
function rewriteUnsupportedMetricsToWarehouse(dimensionIds = [], metricIds = []) {
  const { isGrainDimension, isGrainMetric } = require('../utils/warehouseGrain');
  const dims = asArray(dimensionIds);
  const mets = asArray(metricIds);
  if (!mets.length) {
    return { metricIds: mets, substitutions: [], skippedUnmapped: [], composed: false };
  }

  const dimApis = dims.map((id) => catalogIdToGamEnum(id)).filter(Boolean);
  const allDimsGrain = !dimApis.length || dimApis.every(
    (d) => d === 'DATE' || isGrainDimension(d)
  );
  if (!allDimsGrain) {
    return { metricIds: mets, substitutions: [], skippedUnmapped: [], composed: false };
  }

  const alreadyGrain = mets.every((id) => {
    const api = catalogIdToGamEnum(id);
    return !api || isGrainMetric(api);
  });
  if (alreadyGrain) {
    return { metricIds: mets, substitutions: [], skippedUnmapped: [], composed: false };
  }

  const substitutions = [];
  const skippedUnmapped = [];
  const out = [];
  const seen = new Set();

  for (const id of mets) {
    const key = String(id || '').toLowerCase();
    const api = catalogIdToGamEnum(id);
    if (api && isGrainMetric(api)) {
      if (!seen.has(key)) {
        seen.add(key);
        out.push(id);
      }
      continue;
    }
    // Total fill rate is not stored, but unfilled impressions are: the rate is derived from
    // impressions + unfilled in stampWarehouseMetricsOnRows (no value copy, so no substitution).
    // Total targeted impressions = impressions + unfilled (GAM does not return the column for any dimension).
    if (key === 'total_fill_rate' || key === TARGETED_METRIC_ID) {
      if (!seen.has(UNFILLED_METRIC_ID)) {
        seen.add(UNFILLED_METRIC_ID);
        out.push(UNFILLED_METRIC_ID);
      }
      continue;
    }
    const alias = WAREHOUSE_METRIC_ALIASES[key];
    if (alias) {
      substitutions.push({
        from: key,
        to: alias.toId,
        fromLabel: alias.fromLabel,
        toLabel: alias.toLabel,
      });
      if (!seen.has(alias.toId)) {
        seen.add(alias.toId);
        out.push(alias.toId);
      }
      continue;
    }
    skippedUnmapped.push(metricLabelForId(id));
  }

  // Nothing mapped — keep originals so adhoc/GAM can still try.
  if (!out.length) {
    return { metricIds: mets, substitutions: [], skippedUnmapped: [], composed: false };
  }

  return {
    metricIds: out,
    substitutions,
    skippedUnmapped,
    composed: substitutions.length > 0 || skippedUnmapped.length > 0,
  };
}

/** Ensure grain aggregate rows expose catalog metric ids the Reporting table reads. */
function stampWarehouseMetricsOnRows(rows = []) {
  return (rows || []).map((row) => {
    const imp = Math.round(Number(row.impression ?? row.impressions) || 0);
    const rev = Number(row.revenue) || 0;
    const clicks = Math.round(Number(row.clicks) || 0);
    const metrics = { ...(row.metrics || {}) };
    if (metrics.total_line_item_level_impressions == null) {
      metrics.total_line_item_level_impressions = imp;
    }
    if (metrics.total_line_item_level_clicks == null) {
      metrics.total_line_item_level_clicks = clicks;
    }
    if (metrics.total_line_item_level_all_revenue == null) {
      metrics.total_line_item_level_all_revenue = rev;
    }
    if (metrics.total_line_item_level_cpm_and_cpc_revenue == null) {
      metrics.total_line_item_level_cpm_and_cpc_revenue = rev;
    }
    if (metrics.total_line_item_level_ctr == null && imp > 0) {
      metrics.total_line_item_level_ctr = +((clicks / imp) * 100).toFixed(4);
    }
    if (metrics.total_line_item_level_without_cpd_average_ecpm == null && imp > 0 && rev > 0) {
      metrics.total_line_item_level_without_cpd_average_ecpm = +((rev / imp) * 1000).toFixed(4);
    }
    if (metrics.total_fill_rate == null) {
      const unfilledRaw = metrics[UNFILLED_METRIC_ID] ?? row.unfilled;
      const unfilled = Number(unfilledRaw);
      if (unfilledRaw != null && unfilledRaw !== '' && Number.isFinite(unfilled) && imp + unfilled > 0) {
        metrics.total_fill_rate = +((imp / (imp + unfilled)) * 100).toFixed(2);
      }
    }
    if (metrics[TARGETED_METRIC_ID] == null) {
      const unfilledRaw = metrics[UNFILLED_METRIC_ID] ?? row.unfilled;
      if (unfilledRaw != null && unfilledRaw !== '' && Number.isFinite(Number(unfilledRaw))) {
        metrics[TARGETED_METRIC_ID] = imp + Number(unfilledRaw);
      }
    }
    if (row.viewableRate != null && metrics.total_active_view_viewable_impressions_rate == null) {
      metrics.total_active_view_viewable_impressions_rate = Number(row.viewableRate) || 0;
    }
    return { ...row, metrics, revenueDollars: true };
  });
}

/** Copy warehouse metric values onto the user's original metric ids (Ad Exchange → Total). */
function applyMetricSubstitutionsToRows(rows = [], substitutions = []) {
  if (!substitutions?.length) return rows;
  return (rows || []).map((row) => {
    const metrics = { ...(row.metrics || {}) };
    for (const s of substitutions) {
      const from = String(s.from || '').toLowerCase();
      const to = String(s.to || '').toLowerCase();
      if (!from || !to) continue;
      if (metrics[from] == null && metrics[to] != null) {
        metrics[from] = metrics[to];
      }
    }
    return { ...row, metrics };
  });
}

function metricLabelForId(id) {
  const api = catalogIdToGamEnum(id);
  if (GAM_MET_LABEL[api]) return GAM_MET_LABEL[api];
  return String(id || '')
    .split('_')
    .filter(Boolean)
    .map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(' ');
}

/**
 * Metrics the user asked for that no row actually carries — GAM could not serve them
 * with the requested dimensions. Used to keep the "partial" explanation on cached /
 * warehouse-served rows, where the original warning is no longer attached.
 */
function deriveMissingMetricIds(rows = [], metricIds = []) {
  const ids = [...new Set((metricIds || []).filter(Boolean))];
  if (!ids.length || !rows.length) return [];
  const present = new Set();
  for (const row of rows) {
    const metrics = row?.metrics || {};
    for (const id of ids) {
      if (metrics[id] != null) present.add(id);
    }
    if (present.size === ids.length) return [];
  }
  return ids.filter((id) => !present.has(id));
}

/** Column families GAM accepts alongside almost any inventory dimension. */
const BROAD_COMPAT_METRIC = /^(TOTAL_LINE_ITEM_LEVEL_|TOTAL_INVENTORY_LEVEL_|TOTAL_ACTIVE_VIEW_)/;

/**
 * GAM rejects whole column families for some dimension sets — e.g. TOTAL_AD_REQUESTS
 * with MOBILE_APP_RESOLVED_ID fails with COLUMNS_NOT_SUPPORTED_FOR_REQUESTED_DIMENSIONS.
 * Peel the risky columns off (fewest first) so the user still gets the rest of the
 * report instead of an empty one. Prefix slices alone can't do this: the offending
 * column is usually in the middle of the selection.
 */
function compatMetricFallbacks(metricApis = []) {
  const apis = (metricApis || []).filter(Boolean);
  const risky = apis.filter((m) => !BROAD_COMPAT_METRIC.test(m));
  if (!risky.length) return [];
  const attempts = [];
  const add = (mets) => {
    const list = [...new Set((mets || []).filter(Boolean))];
    if (!list.length) return;
    if (attempts.some((a) => a.join(',') === list.join(','))) return;
    attempts.push(list);
  };
  if (risky.length > 1) {
    for (const drop of risky.slice(0, 3)) add(apis.filter((m) => m !== drop));
  }
  add(apis.filter((m) => BROAD_COMPAT_METRIC.test(m)));
  add(BASE_DETAIL_METRICS);
  return attempts;
}

function buildMetricAttempts(metricApis, opts = {}) {
  const compatOnly = Boolean(opts.compatOnly);
  const attempts = [];
  const seen = new Set();
  const add = (mets) => {
    const list = [...new Set((mets || []).filter(Boolean))];
    if (!list.length) return;
    const key = list.join(',');
    if (seen.has(key)) return;
    seen.add(key);
    attempts.push(list);
  };

  if (metricApis.length) {
    add(metricApis);
    for (const fallback of compatMetricFallbacks(metricApis)) add(fallback);
    for (const n of [10, 8, 6, 4, 2]) {
      if (metricApis.length > n) add(metricApis.slice(0, n));
    }
    const core = metricApis.filter((m) => BASE_DETAIL_METRICS.includes(m));
    if (core.length) add(core);
    for (const m of metricApis.slice(0, 6)) add([m]);
  }
  if (!compatOnly || !metricApis.length) {
    add(DEFAULT_DETAIL_METRICS);
    add(BASE_DETAIL_METRICS);
  }
  return attempts.length ? attempts : [DEFAULT_DETAIL_METRICS, BASE_DETAIL_METRICS];
}

function isGamCompatError(err) {
  const msg = String(err?.message || '');
  return /COLUMNS_NOT_SUPPORTED|INVALID_DIMENSIONS|columns not supported|invalid_dimensions/i.test(msg);
}

function resolveMetricApis(reportMetrics) {
  const custom = asArray(reportMetrics).map(catalogIdToGamEnum).filter(Boolean);
  if (!custom.length) return DEFAULT_DETAIL_METRICS;
  const apis = [...new Set(custom)];
  if (!apis.includes('TOTAL_LINE_ITEM_LEVEL_CPM_AND_CPC_REVENUE')) {
    apis.unshift('TOTAL_LINE_ITEM_LEVEL_CPM_AND_CPC_REVENUE');
  }
  if (!apis.includes('TOTAL_LINE_ITEM_LEVEL_IMPRESSIONS')) {
    apis.unshift('TOTAL_LINE_ITEM_LEVEL_IMPRESSIONS');
  }
  return apis;
}

function rawRowsHaveMetrics(raw = []) {
  if (!raw?.length) return false;
  return raw.some((r) => {
    const imp = parseInt(r['Column.TOTAL_LINE_ITEM_LEVEL_IMPRESSIONS'] || 0, 10);
    const rev = parseFloat(r['Column.TOTAL_LINE_ITEM_LEVEL_CPM_AND_CPC_REVENUE'] || 0);
    const clicks = parseInt(r['Column.TOTAL_LINE_ITEM_LEVEL_CLICKS'] || 0, 10);
    return imp > 0 || rev > 0 || clicks > 0;
  });
}

async function downloadDetailedReport(startDate, endDate, countryFilter, dimensionSets, metricApis, token, opts = {}) {
  let lastErr;
  const fastMode = Boolean(opts.fastMode);
  const compatOnly = Boolean(opts.compatOnly);
  // Always forward poll opts — previously fastMode never reached pollReport.
  const pollOpts = { fastMode };
  // Fast mode still needs the shrink ladder for rejected columns, otherwise one
  // unsupported metric (e.g. Total ad requests + App ID) empties the whole report.
  // Country reports: try several country-safe dim sets (Site×Country, Country-only, …)
  // — slice(0,1) caused Site-only fallback and dropped Country from the UI.
  const hasCountryDim = (dimensionSets || []).some((set) => (
    Array.isArray(set) && set.includes('COUNTRY_NAME')
  ));
  const dimensionCandidates = fastMode
    ? dimensionSets.slice(0, (compatOnly || hasCountryDim) ? Math.max(6, compatOnly ? 3 : 1) : 1)
    : dimensionSets;
  const metricAttempts = fastMode
    ? (metricApis.length
      ? [metricApis, ...compatMetricFallbacks(metricApis)]
      : [DEFAULT_DETAIL_METRICS, BASE_DETAIL_METRICS])
    : buildMetricAttempts(metricApis, { compatOnly });

  for (const dimensions of dimensionCandidates) {
    for (const metrics of metricAttempts) {
      try {
        const xml = buildDetailedReportQuery(startDate, endDate, countryFilter, dimensions, metrics);
        const raw = await runReportAndDownload(xml, token, pollOpts);
        if (!rawRowsHaveMetrics(raw)) {
          logger.warn(`Detailed report dims=[${dimensions.join(', ')}] returned zero metrics, retrying`);
          if (compatOnly) {
            // GAM accepted these columns and reported nothing — other column sets
            // would return the same emptiness, so don't burn more report jobs.
            return {
              raw: [],
              dimensions,
              fetchedMetrics: metrics,
              partial: false,
              fallback: false,
              emptyCompat: true,
            };
          }
          continue;
        }
        const userDimKey = (dimensionSets[0] || []).join(',');
        const userMetKey = metricApis.join(',');
        const partial = dimensions.join(',') !== userDimKey || metrics.join(',') !== userMetKey;
        logger.info(
          `Detailed report OK dims=[${dimensions.join(', ')}] metrics=${metrics.length}${partial ? ' (partial)' : ''}`
        );
        return { raw, dimensions, fetchedMetrics: metrics, partial, fallback: false };
      } catch (err) {
        lastErr = err;
        if (isGamCompatError(err)) {
          logger.warn(
            `GAM incompatible dims=[${dimensions.join(', ')}] mets=${metrics.length}: ${err.message}`
          );
          continue;
        }
        logger.warn(`Detailed report failed for [${dimensions.join(', ')}]: ${err.message}`);
      }
    }
  }

  // Reporting (compatOnly): never substitute unrelated default dims — treat as no data.
  if (compatOnly) {
    logger.info(
      `Detailed report: no GAM-compatible combination for requested dims/metrics (${lastErr?.message || 'exhausted'})`
    );
    return {
      raw: [],
      dimensions: [],
      fetchedMetrics: [],
      partial: false,
      fallback: false,
      emptyCompat: true,
    };
  }

  if (fastMode) {
    logger.info('Fast dashboard report mode enabled; using a shorter fallback path');
  }

  // Never substitute Site-only (or other defaults) when the user asked for Country —
  // that produced "Skipped: Country" while showing incomplete Site rows.
  if (hasCountryDim) {
    logger.info(
      `Detailed report: no Country-compatible GAM set (${lastErr?.message || 'exhausted'}) — not falling back to Site-only`
    );
    return {
      raw: [],
      dimensions: [],
      fetchedMetrics: [],
      partial: false,
      fallback: false,
      emptyCompat: true,
    };
  }

  // Guaranteed fallback for dashboard/lean paths — never 500 for valid GAM credentials.
  const fallbackDims = fastMode ? DETAILED_REPORT_DIMENSIONS.slice(0, 2) : DETAILED_REPORT_DIMENSIONS;
  for (const dimensions of fallbackDims) {
    for (const metrics of [DEFAULT_DETAIL_METRICS, BASE_DETAIL_METRICS]) {
      try {
        const xml = buildDetailedReportQuery(startDate, endDate, countryFilter, dimensions, metrics);
        const raw = await runReportAndDownload(xml, token, pollOpts);
        if (!rawRowsHaveMetrics(raw)) {
          logger.warn(`Detailed fallback dims=[${dimensions.join(', ')}] returned zero metrics, retrying`);
          continue;
        }
        logger.info(`Detailed report fallback OK dims=[${dimensions.join(', ')}]`);
        return {
          raw,
          dimensions,
          fetchedMetrics: metrics,
          partial: true,
          fallback: true,
        };
      } catch (err) {
        lastErr = err;
        logger.warn(`Detailed fallback failed for [${dimensions.join(', ')}]: ${err.message}`);
      }
    }
  }
  throw lastErr || new Error('Failed to run detailed report');
}

// Fetch + parse the real GAM detailed report (used by /detailed and /dashboard)
async function runDetailedReport({
  startDate, endDate, country, domainId, domainName, domain, site,
  reportDimensions, reportMetrics,
}, token, opts = {}) {
  try {
    // Country is filtered SERVER-SIDE via the report statement (by criteria id) so
    // GAM returns only that country's rows — keeping the report small and fast.
    const countryFilter = buildCountryFilter(country);

    const numOr0 = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
    const intOr0 = v => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : 0; };

    const requestedMetricIds = asArray(reportMetrics);
    let dimensionIds = asArray(reportDimensions);
    if (asArray(country).length && !dimensionIds.includes('country_name')) {
      dimensionIds = [...dimensionIds, 'country_name'];
    }
    const {
      metricIds,
      substitutions: adRequestSubstitutions,
    } = rewriteMetricsForAppDimensions(dimensionIds, requestedMetricIds);
    if (adRequestSubstitutions.length) {
      logger.info(
        `App dims present — substituting ${adRequestSubstitutions
          .map((s) => `${s.fromLabel} → ${s.toLabel}`)
          .join(', ')}`
      );
    }
    const metricApis = resolveMetricApis(metricIds);
    const compatOnly = Boolean(opts.compatOnly);
    const invOnly = hasInventoryFilters({ domain, site, domainName, domainId })
      && !dimensionIds.length;
    const dimensionSets = opts.dimensionSets || resolveDimensionSets(dimensionIds, {
      useDomainUserSets: invOnly,
      compatOnly,
    });
    // Overlap inventory SOAP with the (much slower) report job.
    const inventoryPromise = fetchGAMInventoryData(token)
      .catch(() => ({ siteMap: {}, adUnits: [] }));
    const {
      raw,
      dimensions: actualDims,
      fetchedMetrics: actualMetrics,
      partial,
      fallback,
      emptyCompat,
    } = await downloadDetailedReport(
      startDate, endDate, countryFilter, dimensionSets, metricApis, token, {
        fastMode: opts.fastMode,
        compatOnly,
      }
    );

    if (emptyCompat || !Array.isArray(raw) || raw.length === 0) {
      const skippedDims = dimensionIds
        .map((id) => catalogIdToGamEnum(id))
        .filter(Boolean);
      const skippedMets = metricIds
        .map((id) => catalogIdToGamEnum(id))
        .filter(Boolean);
      return {
        rows: [],
        trend: [],
        reportWarning: 'incompatible',
        reportWarningSkipped: [...skippedDims, ...skippedMets],
        reportWarningUsed: [],
        reportWarningUsedIds: [],
        reportWarningUsedMetricIds: [],
        reportWarningSubstitutions: [],
      };
    }

    const inventoryData = await inventoryPromise;
    const adUnitByName = buildAdUnitNameToIdMap(inventoryData.adUnits || []);
    const mergedSiteMap = {
      ...(inventoryData.siteMap || {}),
      ...buildReportSiteMap(raw, adUnitByName),
    };

    let rows = raw.map((r) => {
      // Keep sub-cent precision: rounding thousands of tiny app/country rows to cents
      // adds up to a visibly wrong daily total.
      const revenue = +(numOr0(r['Column.TOTAL_LINE_ITEM_LEVEL_CPM_AND_CPC_REVENUE']) / 1e6).toFixed(6);
      const impression = intOr0(r['Column.TOTAL_LINE_ITEM_LEVEL_IMPRESSIONS']);
      const clicks = intOr0(r['Column.TOTAL_LINE_ITEM_LEVEL_CLICKS']);
      const unfilled = intOr0(r['Column.TOTAL_INVENTORY_LEVEL_UNFILLED_IMPRESSIONS']);
      const ctr = impression > 0 ? +((clicks / impression) * 100).toFixed(2) : 0;
      const fillRate = (impression + unfilled) > 0 ? +((impression / (impression + unfilled)) * 100).toFixed(2) : 0;
      let viewableRate = numOr0(r['Column.TOTAL_ACTIVE_VIEW_VIEWABLE_IMPRESSIONS_RATE']);
      if (viewableRate > 0 && viewableRate <= 1) viewableRate = +(viewableRate * 100).toFixed(2);
      else viewableRate = +viewableRate.toFixed(2);
      const inv = mapGamRowInventory(r, mergedSiteMap, adUnitByName);
      const metrics = parseMetricsFromGamRow(r, [
        ...metricIds,
        'total_active_view_viewable_impressions_rate',
      ]);
      if (viewableRate > 0) {
        metrics.total_active_view_viewable_impressions_rate = viewableRate;
      }
      const dimensions = {
        ...parseAllDimensionsFromGamRow(r),
        ...parseDimensionsFromGamRow(r, dimensionIds),
      };
      return syncLegacyFields(enrichReportRow({
        date: r['Dimension.DATE'] || dimensions.date,
        ...resolveAppFields({ raw: r, dimensions }),
        country: dimensions.country_name || r['Dimension.COUNTRY_NAME'] || '',
        device: dimensions.device_category_name || r['Dimension.DEVICE_CATEGORY_NAME'] || '',
        site: inv.adUnit,
        gamDomain: inv.gamDomain,
        gamSite: inv.gamSite,
        siteUrl: inv.siteUrl || dimensions.url_name || null,
        revenue, impression, clicks, unfilled,
        ectr: ctr, ctr,
        adxMatchRate: fillRate, fillRate,
        viewableRate,
        metrics,
        dimensions,
      }));
    });

    const catalogRows = findCachedInventoryRows(cache);
    if (catalogRows?.length) {
      const catalogCache = cache.get(catalogCacheKey());
      const adUnitsByHost = catalogCache?.adUnitsByHost || findCachedAdUnitsByHost(cache);
      const siteHosts = buildCatalogFilterOptions(catalogRows, catalogCache?.rawHosts || {}).siteHosts || [];
      rows = applyCatalogSiteHosts(rows, catalogRows, adUnitsByHost, siteHosts);
    }

    // Resolve numeric MOBILE_APP_RESOLVED_ID → store package BEFORE filtering by app.
    // Without this, app rows whose resolved id isn't package-like never match the
    // selected App ID and get dropped — which drops whole apps and halves revenue.
    const appPackageMaps = rehydrateAppPackageMaps(cache.get(catalogCacheKey())?.appPackageMaps);
    if (appPackageMaps.byPackage.size || appPackageMaps.byResolvedId.size) {
      rows = enrichRowsWithAppPackages(rows, appPackageMaps);
    }

    rows = attachDimensionsToRows(attachMetricsToRows(rows, metricIds), dimensionIds);
    rows = enrichRowsWithCountryFilter(rows, country);

    let reportWarning = null;
    let reportWarningSkipped = [];   // dims/metrics that could NOT run
    let reportWarningUsed = [];      // dims that DID run (display labels)
    let reportWarningUsedIds = [];   // dims that DID run (catalog ids — reliable for UI columns)
    let reportWarningUsedMetricIds = []; // metrics that DID run (catalog ids)
    let reportWarningSubstitutions = adRequestSubstitutions.map((s) => ({
      from: s.from,
      to: s.to,
      fromLabel: s.fromLabel,
      toLabel: s.toLabel,
    }));

    const userRequestedDims = dimensionIds.length > 0;
    const userRequestedMets = requestedMetricIds.length > 0;

    if ((partial || fallback) && (userRequestedDims || userRequestedMets)) {
      const actualDimSet = new Set((actualDims || []).map(d => d.toUpperCase()));
      const actualMetSet = new Set((actualMetrics || []).map(m => m.toUpperCase()));

      const skippedDims = dimensionIds
        .map(id => catalogIdToGamEnum(id))
        .filter(api => api && !actualDimSet.has(api))
        .map(api => GAM_DIM_LABEL[api] || api);

      // Compare against what the user asked for (pre-substitution), so swapped
      // Total ad requests still shows as skipped / explained.
      const skippedMets = requestedMetricIds
        .map(id => catalogIdToGamEnum(id))
        .filter(api => api && !actualMetSet.has(api))
        .map(api => GAM_MET_LABEL[api] || api);

      // Dims that actually ran and were requested (DATE kept when requested)
      const requestedDimApis = new Set(dimensionIds.map(catalogIdToGamEnum).filter(Boolean));
      const usedApis = [...actualDimSet].filter((api) => {
        if (api === 'DATE') return requestedDimApis.has('DATE') || !requestedDimApis.size;
        return requestedDimApis.has(api) || !requestedDimApis.size;
      });

      reportWarningSkipped = [...skippedDims, ...skippedMets];
      reportWarningUsed = usedApis.map(api => GAM_DIM_LABEL[api] || api);
      // Catalog ids (not GAM enums) so the Reporting UI can keep matching columns.
      reportWarningUsedIds = dimensionIds.filter((id) => {
        const api = catalogIdToGamEnum(id);
        if (!api) return false;
        return actualDimSet.has(api);
      });
      // If GAM added DATE and user asked for it via enum-only path, keep any DATE catalog id.
      if (actualDimSet.has('DATE') && !reportWarningUsedIds.length && dimensionIds.length) {
        reportWarningUsedIds = dimensionIds.filter((id) => {
          const api = catalogIdToGamEnum(id);
          return api && actualDimSet.has(api);
        });
      }
      reportWarningUsedMetricIds = metricIds.filter((id) => {
        const api = catalogIdToGamEnum(id);
        return api && actualMetSet.has(api);
      });
      reportWarning = reportWarningSkipped.length > 0 ? 'partial' : 'fallback';
    }

    // App-dim substitution alone (GAM accepted the rewritten query) still needs a
    // partial warning so the UI swaps the column label and explains the change.
    if (adRequestSubstitutions.length) {
      for (const s of adRequestSubstitutions) {
        const explain = `${s.fromLabel} → ${s.toLabel}`;
        if (!reportWarningSkipped.includes(explain)) {
          reportWarningSkipped = reportWarningSkipped
            .filter((label) => label !== s.fromLabel)
            .concat(explain);
        }
        if (!reportWarningUsedMetricIds.includes(s.to)) {
          reportWarningUsedMetricIds.push(s.to);
        }
      }
      for (const id of metricIds) {
        if (!reportWarningUsedMetricIds.includes(id)) reportWarningUsedMetricIds.push(id);
      }
      if (!reportWarningUsedIds.length && dimensionIds.length) {
        reportWarningUsedIds = [...dimensionIds];
      }
      reportWarning = reportWarning || 'partial';
    }

    const trendMap = {};
    rows.forEach(r => { trendMap[r.date] = (trendMap[r.date] || 0) + r.revenue; });
    const trend = Object.keys(trendMap).sort().map(date => ({ date, earning: +trendMap[date].toFixed(2) }));

    return {
      rows,
      trend,
      reportWarning,
      reportWarningSkipped,
      reportWarningUsed,
      reportWarningUsedIds,
      reportWarningUsedMetricIds,
      reportWarningSubstitutions,
    };
  } catch (err) {
    logger.warn('Detailed report failed; returning empty rows to keep dashboard responsive:', err.message);
    return {
      rows: [],
      trend: [],
      reportWarning: null,
      reportWarningSkipped: [],
      reportWarningUsed: [],
      reportWarningUsedIds: [],
      reportWarningUsedMetricIds: [],
      reportWarningSubstitutions: [],
    };
  }
}

/** Fast inventory catalogue for filter dropdowns — last 30 days, single GAM query. */
async function runCatalogReport(token) {
  const { startDate, endDate } = dateRangeYMDInTZ(30);
  const inventoryData = await fetchGAMInventoryData(token);
  const { siteMap, sites: gamSites } = inventoryData;
  const adUnitByName = buildAdUnitNameToIdMap(inventoryData.adUnits || []);

  let raw;
  let usedDims = CATALOG_REPORT_DIMENSIONS;
  for (const dims of [CATALOG_REPORT_DIMENSIONS, CATALOG_REPORT_DIMENSIONS_FALLBACK]) {
    try {
      raw = await runReportAndDownload(
        buildDetailedReportQuery(startDate, endDate, '', dims, DEFAULT_DETAIL_METRICS),
        token
      );
      usedDims = dims;
      break;
    } catch (err) {
      if (dims === CATALOG_REPORT_DIMENSIONS_FALLBACK) throw err;
      logger.warn(`Catalog report failed for [${dims.join(', ')}]: ${err.message}`);
    }
  }

  let rawUrlScan = [];
  for (const dims of SITE_URL_SCAN_DIMENSIONS_LIST) {
    try {
      const scan = await runReportAndDownload(
        buildDetailedReportQuery(startDate, endDate, '', dims, DEFAULT_DETAIL_METRICS),
        token
      );
      if (scan?.length) {
        rawUrlScan = scan;
        logger.info('[catalog] urlScan dims:', dims.join(','), '| rows:', scan.length);
        break;
      }
    } catch (err) {
      logger.warn(`Site URL scan failed for [${dims.join(', ')}]: ${err.message}`);
    }
  }

  let appPackageMaps = { byPackage: {}, byName: {}, byResolvedId: {} };

  if (inventoryData.mobileApps?.length) {
    const invMaps = buildAppPackageMapsFromMobileApps(inventoryData.mobileApps);
    appPackageMaps = mergeAppPackageMapData(appPackageMaps, mapsToPlain(invMaps));
    logger.info(
      '[catalog] mobileApps service | registered:', inventoryData.mobileApps.length,
      '| packages:', Object.keys(appPackageMaps.byPackage).length,
      '| idMap:', Object.keys(appPackageMaps.byResolvedId || {}).length,
      '| noPackage:', invMaps.missingPackage || 0
    );
  }

  const resolvedIdMap = rehydrateAppPackageMaps(appPackageMaps).byResolvedId;
  const { startDate: appStart, endDate: appEnd } = dateRangeYMDInTZ(APP_PACKAGE_SCAN_DAYS);
  for (const dims of APP_PACKAGE_SCAN_DIMENSIONS_LIST) {
    try {
      const appRaw = await runReportAndDownload(
        buildDetailedReportQuery(appStart, appEnd, '', dims, APP_PACKAGE_SCAN_METRICS),
        token
      );
      if (!appRaw?.length) continue;
      const maps = buildAppPackageMapsFromGamRows(appRaw, resolvedIdMap);
      appPackageMaps = mergeAppPackageMapData(appPackageMaps, mapsToPlain(maps));
      logger.info(
        '[catalog] appScan dims:', dims.join(','),
        '| rows:', appRaw.length,
        '| packages:', Object.keys(appPackageMaps.byPackage).length
      );
      // First scan that returns rows already carries app id + name; the remaining ~30k-row
      // GAM reports only re-download the same apps and made every rebuild ~2x slower.
      break;
    } catch (err) {
      logger.warn(`App package scan failed for [${dims.join(', ')}]: ${err.message}`);
    }
  }

  const appPackages = packageListFromMapData(appPackageMaps);

  const rawHosts = collectHostsFromRawReport([...raw, ...rawUrlScan]);
  const reportSiteMap = {
    ...buildReportSiteMap(raw, adUnitByName),
    ...buildReportSiteMap(rawUrlScan, adUnitByName),
  };
  const mergedSiteMap = { ...siteMap, ...reportSiteMap };
  let rows = dedupeCatalogRows(raw.map((r) => enrichCatalogRow(r, mergedSiteMap, adUnitByName)));
  rows = mergeUrlScanIntoCatalog(rows, rawUrlScan, adUnitByName);
  rows = supplementCatalogWithSites(rows, gamSites || []);
  rows = enrichRowsWithAppPackages(rows, rehydrateAppPackageMaps(appPackageMaps));
  let adUnitsByHost = buildAdUnitsByHost(rows, mergedSiteMap);
  adUnitsByHost = augmentAdUnitsByHost(adUnitsByHost, rows, rawHosts.sitesByDomain || {});
  // Newly created ad units have no traffic yet, so they are absent from the 30-day report rows.
  // Add every ACTIVE ad unit whose parent site is known so it can be picked right away.
  {
    const sets = {};
    for (const [h, names] of Object.entries(adUnitsByHost)) sets[h] = new Set(names);
    const parentIds = new Set((inventoryData.adUnits || []).map((u) => String(u.parentId || '')).filter(Boolean));
    const listed = new Set();
    Object.values(sets).forEach((v) => v.forEach((n) => listed.add(n)));
    for (const u of inventoryData.adUnits || []) {
      const host = mergedSiteMap[u.id];
      const name = String(u.name || '').trim();
      if (!name) continue;
      if (host) {
        (sets[host] = sets[host] || new Set()).add(name);
        listed.add(name);
      } else if (u.parentId && !parentIds.has(String(u.id)) && !listed.has(name)) {
        // App / site-less leaf ad units (e.g. com.pkg_banner_id): no site host to hang them on,
        // so keep them under a catch-all bucket so the ad-unit dropdown still lists them.
        (sets.__app_ad_units__ = sets.__app_ad_units__ || new Set()).add(name);
        listed.add(name);
      }
    }
    adUnitsByHost = Object.fromEntries(
      Object.entries(sets).map(([h, v]) => [h, Array.from(v).sort((x, y) => x.localeCompare(y))])
    );
  }
  // Ad units deleted/archived in GAM still have traffic in the 30-day report window;
  // drop them so the dropdown mirrors the live (ACTIVE) inventory.
  if ((inventoryData.adUnits || []).length) {
    const activeNames = new Set();
    for (const u of inventoryData.adUnits) {
      const n = String(u.name || '').trim();
      if (n) { activeNames.add(n); activeNames.add(n.replace(/\s*\(\d+\)\s*$/, '').trim()); }
    }
    const pruned = {};
    for (const [host, names] of Object.entries(adUnitsByHost)) {
      const keep = names.filter((n) => activeNames.has(n) || activeNames.has(String(n).replace(/\s*\(\d+\)\s*$/, '').trim()));
      if (keep.length) pruned[host] = keep;
    }
    if (Object.keys(pruned).length) adUnitsByHost = pruned;
  }
  // Every ad unit the warehouse has synced (dim_ad_unit) is what report filters match on, so
  // make sure all of them are selectable even when GAM's hierarchy/traffic scan can't place them
  // under a site (app ad units like com.pkg_main_banner).
  try {
    const { requireClientId } = require('../utils/clientContext');
    const { rows: dimUnits } = await require('../db').query(
      `SELECT DISTINCT name FROM dim_ad_unit WHERE client_id = $1 AND name IS NOT NULL AND name <> ''`,
      [requireClientId()]
    );
    const have = new Set();
    Object.values(adUnitsByHost).forEach((v) => v.forEach((n) => have.add(n)));
    const extra = dimUnits.map((r) => String(r.name).trim()).filter((n) => n && !have.has(n));
    if (extra.length) {
      adUnitsByHost.__app_ad_units__ = [...new Set([...(adUnitsByHost.__app_ad_units__ || []), ...extra])]
        .sort((x, y) => x.localeCompare(y));
    }
  } catch (err) {
    logger.warn(`[catalog] dim_ad_unit merge failed: ${err.message}`);
  }
  const adUnitSiteMapFromScan = Object.fromEntries(
    buildAdUnitSiteMapFromUrlScan(rawUrlScan, adUnitByName)
  );
  const withSite = rows.filter((r) => pickSiteHost(r.siteUrl, r.siteName, r.gamSite)).length;
  const withApp = rows.filter((r) => r.appPackage && r.appPackage !== '—').length;
  logger.info(
    '[catalog] dims:', usedDims.join(','),
    '| rows:', rows.length,
    '| siteMap:', Object.keys(mergedSiteMap).length,
    '| withSite:', withSite,
    '| withApp:', withApp,
    '| appPackages:', appPackages.length,
    '| adUnitsByHost:', Object.keys(adUnitsByHost).length,
    '| activeAdUnits:', (inventoryData.adUnits || []).length,
    '| appAdUnits:', (adUnitsByHost.__app_ad_units__ || []).length,
    '| siteService:', (gamSites || []).length,
    '| urlScanRows:', rawUrlScan.length,
    '| subdomains:', rawHosts.siteHosts.length,
    '| domainsWithSites:', Object.keys(rawHosts.sitesByDomain || {}).length
  );
  return { rows, startDate, endDate, rawHosts, adUnitsByHost, appPackages, appPackageMaps, adUnitSiteMapFromScan, generatedAt: Date.now() };
}

// ─── Programmatic channel report (GAM screenshots 1–2) ───────────────────────
// Dimension: PROGRAMMATIC_CHANNEL_NAME
// Metrics: impressions, all revenue, average eCPM, Active View viewable rate

const MOCK_PROGRAMMATIC_CHANNELS = [
  'Open auction',
  'Private auction',
  'Preferred deals',
  'Programmatic guaranteed',
  'Reserved',
  '(Not applicable)',
];

function mockProgrammatic({ startDate, endDate }) {
  const rows = MOCK_PROGRAMMATIC_CHANNELS.map((channel) => {
    const impressions = Math.floor(Math.random() * 800000 + 120000);
    const revenue = +(impressions * (Math.random() * 0.003 + 0.0008)).toFixed(2);
    const ecpm = impressions > 0 ? +((revenue / impressions) * 1000).toFixed(2) : 0;
    const viewableRate = +(Math.random() * 35 + 45).toFixed(2);
    return { channel, impressions, revenue, ecpm, viewableRate };
  });
  return { rows, startDate, endDate, isMock: true };
}

async function runProgrammaticReport({ startDate, endDate, country }, token) {
  const sd = startDate.split('-');
  const ed = endDate.split('-');
  const countryFilter = buildCountryFilter(country);

  const reportQueryXML = `
    <dimensions>PROGRAMMATIC_CHANNEL_NAME</dimensions>
    <columns>TOTAL_LINE_ITEM_LEVEL_IMPRESSIONS</columns>
    <columns>TOTAL_LINE_ITEM_LEVEL_ALL_REVENUE</columns>
    <columns>TOTAL_LINE_ITEM_LEVEL_WITHOUT_CPD_AVERAGE_ECPM</columns>
    <columns>TOTAL_ACTIVE_VIEW_VIEWABLE_IMPRESSIONS_RATE</columns>
    <startDate><year>${sd[0]}</year><month>${+sd[1]}</month><day>${+sd[2]}</day></startDate>
    <endDate><year>${ed[0]}</year><month>${+ed[1]}</month><day>${+ed[2]}</day></endDate>
    <dateRangeType>CUSTOM_DATE</dateRangeType>${countryFilter}`;

  const numOr0 = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
  const intOr0 = v => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : 0; };

  const raw = await runReportAndDownload(reportQueryXML, token);
  const rows = raw.map(r => {
    const impressions = intOr0(r['Column.TOTAL_LINE_ITEM_LEVEL_IMPRESSIONS']);
    const revenue = +(numOr0(r['Column.TOTAL_LINE_ITEM_LEVEL_ALL_REVENUE']) / 1e6).toFixed(2);
    const ecpm = +(numOr0(r['Column.TOTAL_LINE_ITEM_LEVEL_WITHOUT_CPD_AVERAGE_ECPM']) / 1e6).toFixed(2);
    let viewableRate = numOr0(r['Column.TOTAL_ACTIVE_VIEW_VIEWABLE_IMPRESSIONS_RATE']);
    if (viewableRate > 0 && viewableRate <= 1) viewableRate = +(viewableRate * 100).toFixed(2);
    else viewableRate = +viewableRate.toFixed(2);
    return {
      channel: r['Dimension.PROGRAMMATIC_CHANNEL_NAME'] || '—',
      impressions, revenue, ecpm, viewableRate,
    };
  });

  return { rows };
}

function applyProgrammaticVisibility(payload, user, opts = {}) {
  const vis = buildVisibility(user);
  const overviewOnly = opts.overviewOnly === true;
  if (!overviewOnly && (!vis.generate || !vis.programmatic)) {
    payload.rows = [];
    payload.visibility = vis;
    return payload;
  }
  if (!vis.programmatic) {
    payload.rows = [];
    payload.visibility = vis;
    return payload;
  }
  payload.rows = (payload.rows || []).map((r) => ({
    ...r,
    impressions: vis.impressions ? r.impressions : 0,
    revenue: vis.revenue ? r.revenue : 0,
    ecpm: vis.revenue ? r.ecpm : 0,
    viewableRate: vis.impressions ? r.viewableRate : 0,
  }));
  payload.visibility = vis;
  return payload;
}

// Enforce per-resource permissions: redact (zero out) any metric the user is
// not allowed to see so restricted values never leave the server, and attach
// the `visibility` flags the frontend uses to hide the matching widgets.
function applyVisibility(payload, user, opts = {}) {
  const vis = buildVisibility(user);
  const domainUserView = opts.domainUserView === true;

  // No report-generation permission → withhold all data server-side.
  // Domain User page may still show scoped earnings when the user has that page access.
  if (!vis.generate && !domainUserView) {
    payload.rows = [];
    payload.trend = [];
    if (payload.summary) {
      Object.keys(payload.summary).forEach((k) => {
        if (typeof payload.summary[k] === 'number') payload.summary[k] = 0;
      });
    }
    payload.visibility = vis;
    return payload;
  }

  if (!vis.revenue || !vis.impressions || !vis.ctr || !vis.ecpm) {
    payload.rows = (payload.rows || []).map((r) => ({
      ...r,
      revenue: vis.revenue ? r.revenue : 0,
      impression: vis.impressions ? r.impression : 0,
      ctr: vis.ctr ? r.ctr : 0,
      ectr: vis.ctr ? r.ectr : 0,
      clicks: vis.ctr ? r.clicks : 0,
      adxMatchRate: vis.ecpm ? r.adxMatchRate : 0,
      fillRate: vis.ecpm ? r.fillRate : 0,
    }));

    if (Array.isArray(payload.trend) && !vis.revenue) {
      payload.trend = payload.trend.map((t) => ({ ...t, earning: 0 }));
    }

    const s = payload.summary;
    if (s) {
      if (!vis.revenue) {
        ['totalRevenue', 'totalEarning', 'selectRange', 'last7Days'].forEach((k) => {
          if (k in s) s[k] = 0;
        });
      }
      if (!vis.impressions) {
        ['impressions', 'pageViews'].forEach((k) => { if (k in s) s[k] = 0; });
      }
      if (!vis.ctr && 'clicks' in s) s.clicks = 0;
    }
  }

  payload.visibility = vis;
  return attachClientMeta(payload);
}

// GAM Home overview — programmatic channels (impressions, revenue, eCPM, viewability).
function deriveProgrammaticOverviewSummary(rows, currency, isMock) {
  const impressions = rows.reduce((a, r) => a + (r.impressions || 0), 0);
  const revenue = +rows.reduce((a, r) => a + (r.revenue || 0), 0).toFixed(2);
  const impWeight = rows.reduce((a, r) => a + (r.impressions || 0), 0);

  let ecpm = impressions > 0 ? +((revenue / impressions) * 1000).toFixed(2) : 0;
  if (impWeight > 0) {
    const weighted = rows.reduce((a, r) => a + (r.ecpm || 0) * (r.impressions || 0), 0) / impWeight;
    if (weighted > 0) ecpm = +weighted.toFixed(2);
  }

  const viewability = impWeight > 0
    ? +(rows.reduce((a, r) => a + (r.viewableRate || 0) * (r.impressions || 0), 0) / impWeight).toFixed(1)
    : 0;
  const rnd = () => +(Math.random() * 16 - 5).toFixed(1);

  return {
    impressions, impressionsChange: isMock ? rnd() : 0,
    revenue, revenueChange: isMock ? rnd() : 0,
    ecpm, ecpmChange: isMock ? rnd() : 0,
    viewability, viewabilityChange: isMock ? rnd() : 0,
    currency,
  };
}

/** Overview KPIs aligned with Domain User totals (same aggregation path). */
function deriveOverviewSummaryFromPreparedRows(prepared = [], currency, isMock = false) {
  const stats = summarizeDomainUserRows(aggregateDomainUserRows(prepared));
  const impressions = stats.impressions;
  const revenue = stats.totalRevenue;
  const ecpm = impressions > 0 ? +((revenue / impressions) * 1000).toFixed(2) : 0;
  const viewability = impressions > 0
    ? +(prepared.reduce((a, r) => a + (Number(r.viewableRate) || 0) * (Number(r.impression) || 0), 0) / impressions).toFixed(1)
    : 0;
  const rnd = () => +(Math.random() * 16 - 5).toFixed(1);
  return {
    impressions, impressionsChange: isMock ? rnd() : 0,
    revenue, revenueChange: isMock ? rnd() : 0,
    ecpm, ecpmChange: isMock ? rnd() : 0,
    viewability, viewabilityChange: isMock ? rnd() : 0,
    currency,
  };
}

/** Overview KPIs from scoped line-item rows (inventory filters applied). */
function deriveScopedOverviewSummary(rows = [], currency, isMock = false) {
  const impressions = rows.reduce((a, r) => a + (Number(r.impression) || 0), 0);
  const revenue = +rows.reduce((a, r) => a + (Number(r.revenue) || 0), 0).toFixed(2);
  const ecpm = impressions > 0 ? +((revenue / impressions) * 1000).toFixed(2) : 0;
  const viewability = impressions > 0
    ? +(rows.reduce((a, r) => a + (Number(r.viewableRate) || 0) * (Number(r.impression) || 0), 0) / impressions).toFixed(1)
    : 0;
  const rnd = () => +(Math.random() * 16 - 5).toFixed(1);
  return {
    impressions, impressionsChange: isMock ? rnd() : 0,
    revenue, revenueChange: isMock ? rnd() : 0,
    ecpm, ecpmChange: isMock ? rnd() : 0,
    viewability, viewabilityChange: isMock ? rnd() : 0,
    currency,
  };
}

/** Shared cache key for line-item reports (overview + domain user use the same raw rows). */
function sharedDetailedCacheKey(filters) {
  return withTenantCacheKey(`report_domain_user_${filterCacheKey({
    startDate: filters.startDate,
    endDate: filters.endDate,
  })}`);
}

/** Warm filter catalog so scoped users can resolve ad-unit → site host before scope filter. */
async function ensureInventoryCatalog(token) {
  try {
    return await getFilterCatalog(token, { allowStale: true });
  } catch (err) {
    logger.warn('Inventory catalog warmup failed:', err.message);
    return cache.get(catalogCacheKey()) || {};
  }
}

const LEGACY_CATALOG_KEYS = ['filter_catalog_inventory_v27', 'filter_catalog_inventory_v26', 'filter_catalog_inventory_v25'];
let catalogBgRefresh = null;
// The catalog is rebuilt by the 00:05 daily cron (cron/index.js). Page loads only trigger a
// safety-net rebuild if the saved copy is over a day old (e.g. the cron missed a run).
const CATALOG_STALE_MS = 25 * 60 * 60 * 1000;

function catalogIsStale(payload) {
  const t = Number(payload?.generatedAt) || 0;
  // Payloads without a timestamp (older versions) are judged by their Postgres age instead,
  // so they don't trigger a rebuild on every request.
  return t > 0 && (Date.now() - t) > CATALOG_STALE_MS;
}

function scheduleCatalogBackgroundRefresh(token, { ignoreGate = false } = {}) {
  if (!token || catalogBgRefresh) return;
  const { getClient, runWithClient } = require('../utils/clientContext');
  const startedFor = getClient();
  if (!startedFor?.id) return;
  const startedId = startedFor.id;
  catalogBgRefresh = (async () => {
    try {
      try {
        const { isTodayPriorityActive } = require('./syncPriorityGate');
        if (!ignoreGate && await isTodayPriorityActive()) {
          logger.info(
            `Filter catalog: background refresh deferred — today-priority active`
            + ` client=${String(startedId).slice(0, 8)}`
          );
          return;
        }
      } catch (_) { /* gate optional */ }
      logger.info(
        `Filter catalog: background GAM refresh… client=${String(startedId).slice(0, 8)}`
      );
      const fresh = await runCatalogReport(token);
      // Always save under the client that started this refresh (ALS may be gone by then).
      await runWithClient(startedFor, async () => {
        cache.set(catalogCacheKey(), fresh, REPORT_CACHE_TTL);
        await kvSet(CATALOG_CACHE_KEY, fresh);
        const r = getRedis();
        if (r?.redisSet) await r.redisSet(catalogCacheKey(), fresh, r.TTL?.INVENTORY || 3600);
      });
      logger.info(
        `Filter catalog: background refresh saved (${fresh.rows?.length || 0} rows)`
        + ` client=${String(startedId).slice(0, 8)}`
      );
    } catch (err) {
      logger.warn('Filter catalog background refresh failed:', err.message);
    } finally {
      catalogBgRefresh = null;
    }
  })();
}

/**
 * Filter catalog ladder (survives restart without Redis):
 *   memory → Redis → Postgres app_kv_cache → live GAM (then persist)
 */
async function getFilterCatalog(token, { allowStale = true, forceRefresh = false } = {}) {
  if (!forceRefresh) {
    const mem = cache.get(catalogCacheKey());
    if (mem?.rows?.length) {
      if (token && catalogIsStale(mem)) scheduleCatalogBackgroundRefresh(token);
      return mem;
    }

    const r = getRedis();
    if (r?.redisGet) {
      try {
        const redisData = await r.redisGet(catalogCacheKey());
        if (redisData?.rows?.length) {
          cache.set(catalogCacheKey(), redisData, REPORT_CACHE_TTL);
          logger.info(`Filter catalog served from Redis (${redisData.rows.length} rows)`);
          if (token && catalogIsStale(redisData)) scheduleCatalogBackgroundRefresh(token);
          return redisData;
        }
      } catch (_) { /* ignore */ }
    }

    if (allowStale) {
      const db = await kvGet(CATALOG_CACHE_KEY);
      if (db?.payload?.rows?.length) {
        cache.set(catalogCacheKey(), db.payload, REPORT_CACHE_TTL);
        if (r?.redisSet) {
          try { await r.redisSet(catalogCacheKey(), db.payload, r.TTL?.INVENTORY || 3600); } catch (_) { /* ignore */ }
        }
        const ageMs = db.updatedAt ? (Date.now() - new Date(db.updatedAt).getTime()) : 0;
        logger.info(
          `Filter catalog served from PostgreSQL (${db.payload.rows.length} rows`
          + (ageMs ? `, age=${Math.round(ageMs / 1000)}s` : '')
          + ')'
        );
        if (token && (ageMs > CATALOG_STALE_MS || catalogIsStale(db.payload))) scheduleCatalogBackgroundRefresh(token);
        return db.payload;
      }
    }
  }

  // Cold start after a catalog version bump: serve the previous version's copy right away and
  // rebuild in the background, instead of making the first request wait ~80s on GAM.
  if (!forceRefresh && allowStale && token) {
    for (const legacyKey of LEGACY_CATALOG_KEYS) {
      const old = await kvGet(legacyKey);
      if (old?.payload?.rows?.length) {
        cache.set(catalogCacheKey(), old.payload, 300);
        logger.info(`Filter catalog served from previous version ${legacyKey} while rebuilding (${old.payload.rows.length} rows)`);
        scheduleCatalogBackgroundRefresh(token, { ignoreGate: true });
        return old.payload;
      }
    }
  }

  if (!token) return cache.get(catalogCacheKey()) || { rows: [] };

  const fresh = await fetchWithDedup(catalogCacheKey(), () => runCatalogReport(token));
  await kvSet(CATALOG_CACHE_KEY, fresh);
  const r = getRedis();
  if (r?.redisSet) {
    try { await r.redisSet(catalogCacheKey(), fresh, r.TTL?.INVENTORY || 3600); } catch (_) { /* ignore */ }
  }
  logger.info(`Filter catalog fetched from GAM and saved to Postgres (${fresh.rows?.length || 0} rows)`);
  return fresh;
}

const WAREHOUSE_UNIT_TTL_MS = 2 * 60 * 1000;
const warehouseUnitCache = new Map(); // clientId -> { at, names }

/**
 * The saved catalog is rebuilt from GAM once a day, so ad units / apps added since then are missing from the
 * dropdowns. The sync stores every ad unit it receives in dim_ad_unit within minutes, so merge those names in
 * (one small indexed query, cached 2 minutes) without touching GAM. Returns a copy; the saved catalog is unchanged.
 */
async function topUpCatalogFromWarehouse(catalog, token = null) {
  try {
    const { requireClientId } = require('../utils/clientContext');
    const clientId = requireClientId();
    let hit = warehouseUnitCache.get(clientId);
    if (!hit || Date.now() - hit.at > WAREHOUSE_UNIT_TTL_MS) {
      const { rows } = await require('../db').query(
        `SELECT name FROM dim_ad_unit WHERE client_id = $1::uuid AND name IS NOT NULL AND name <> ''`,
        [clientId]
      );
      const names = rows.map((r) => String(r.name).trim()).filter(Boolean);
      // Active ad units straight from GAM's inventory (cached 10 minutes), so a unit created in GAM shows up
      // before it has any traffic and before the daily catalog rebuild. Soft-fails after 8 s; the fetch keeps
      // running and fills the cache for the next request.
      if (token) {
        try {
          const { fetchAdUnitHierarchy } = require('../utils/gamInventoryServices');
          const h = await Promise.race([
            fetchAdUnitHierarchy(token),
            new Promise((_, reject) => setTimeout(() => reject(new Error('GAM inventory timeout')), 8000)),
          ]);
          const parentIds = new Set((h.units || []).map((u) => String(u.parentId || '')).filter(Boolean));
          (h.units || []).forEach((u) => {
            const n = String(u.name || '').trim();
            if (n && u.parentId && !parentIds.has(String(u.id))) names.push(n);
          });
        } catch (err) {
          logger.warn(`[catalog] GAM inventory top-up skipped: ${err.message}`);
        }
      }
      hit = { at: Date.now(), names: [...new Set(names)] };
      warehouseUnitCache.set(clientId, hit);
    }
    const byHost = { ...(catalog?.adUnitsByHost || {}) };
    const have = new Set();
    Object.values(byHost).forEach((v) => (v || []).forEach((n) => have.add(n)));
    const stripId = (n) => n.replace(/\s*\(\d+\)\s*$/, '').trim();
    const extra = hit.names.filter((n) => !have.has(n) && !(stripId(n) !== n && (have.has(stripId(n)) || hit.names.includes(stripId(n)))));
    const pkgRe = /^[a-z][a-z0-9]*(\.[a-z0-9_-]+){2,}$/i;
    const knownPkgs = new Set((catalog?.appPackages || []).map((p) => String(p?.packageName || p?.id || p).toLowerCase()));
    const newPkgs = [...new Set(extra.map((n) => n.split('_')[0]).filter((p) => pkgRe.test(p)))]
      .filter((p) => !knownPkgs.has(p.toLowerCase()));
    if (!extra.length && !newPkgs.length) return catalog;
    logger.info(`[catalog] warehouse top-up: +${extra.length} ad unit(s), +${newPkgs.length} app package(s) not in the saved catalog`);
    if (extra.length) {
      byHost.__app_ad_units__ = [...new Set([...(byHost.__app_ad_units__ || []), ...extra])]
        .sort((a, b) => a.localeCompare(b));
    }
    const first = (catalog?.appPackages || [])[0];
    const appPackages = [
      ...(catalog?.appPackages || []),
      ...newPkgs.map((p) => (first && typeof first === 'object' ? { packageName: p, id: p, name: p } : p)),
    ];
    return { ...catalog, adUnitsByHost: byHost, appPackages };
  } catch (err) {
    logger.warn(`[catalog] warehouse top-up skipped: ${err.message}`);
    return catalog;
  }
}

/** Site-resolution context for scoped child users (catalog + assigned sites). */
function buildScopeSiteContextForUser(user) {
  const catalogPayload = cache.get(catalogCacheKey()) || {};
  const catalogRows = findCachedInventoryRows(cache) || catalogPayload.rows || [];
  const ctx = buildDomainUserSiteContext(catalogPayload);
  const scope = getUserInventoryScope(user);
  const assignedSites = scope?.sites ? [...scope.sites] : [];
  if (assignedSites.length) {
    const merged = new Set([
      ...(ctx.siteHosts || []).map((h) => String(h).toLowerCase()),
      ...assignedSites.map((h) => String(h).toLowerCase()),
    ]);
    ctx.siteHosts = [...merged].sort((a, b) => a.localeCompare(b));
    const assignedMap = buildAssignedAdUnitHostMap(catalogRows, assignedSites);
    assignedMap.forEach((host, adUnit) => {
      if (!ctx.adUnitToHost.has(adUnit)) ctx.adUnitToHost.set(adUnit, host);
    });
  }
  return ctx;
}

/** Catalog enrichment before inventory scope — must match across overview and domain user. */
function enrichRowsForInventoryScope(allRows, user = null) {
  let rows = normalizeReportRows(allRows);
  const catalogCache = cache.get(catalogCacheKey());
  const catalogRows = findCachedInventoryRows(cache);
  const scope = user ? getUserInventoryScope(user) : null;
  const assignedSites = scope?.sites ? [...scope.sites] : [];

  if (catalogRows?.length) {
    const adUnitsByHost = catalogCache?.adUnitsByHost || findCachedAdUnitsByHost(cache);
    const baseSiteHosts = buildCatalogFilterOptions(catalogRows, catalogCache?.rawHosts || {}).siteHosts || [];
    const siteHosts = assignedSites.length
      ? [...new Set([...baseSiteHosts, ...assignedSites])]
      : baseSiteHosts;
    const assignedAdUnitMap = buildAssignedAdUnitHostMap(catalogRows, assignedSites);
    rows = applyCatalogSiteHosts(rows, catalogRows, adUnitsByHost, siteHosts);
    rows = enrichRowsWithCatalogSites(rows, catalogRows, adUnitsByHost, siteHosts);
    rows = fillAssignedSiteHostsForRows(rows, assignedSites, assignedAdUnitMap);
  } else if (assignedSites.length) {
    rows = fillAssignedSiteHostsForRows(rows, assignedSites);
  }
  const appMaps = rehydrateAppPackageMaps(catalogCache?.appPackageMaps);
  if (appMaps.byPackage.size) {
    rows = enrichRowsWithAppPackages(rows, appMaps);
  }
  return sanitizeRowsSiteHosts(rows);
}

/** Normalize, enrich site hosts, apply user scope, then optional inventory narrowing. */
function prepareScopedReportRows(allRows, filters, user) {
  const siteCtx = buildScopeSiteContextForUser(user);
  let rows = enrichRowsForInventoryScope(allRows, user);
  const isScopedChild = user?.role !== 'admin' && userHasAssignedInventory(user);

  if (isScopedChild) {
    rows = scopeRowsToUser(rows, user, siteCtx);
    if (hasInventoryFilters(filters)) {
      const selectedSites = toFilterArray(filters.site);
      let adUnitToHost = null;
      if (selectedSites.length) {
        const catalogPayload = cache.get(catalogCacheKey()) || {};
        const catalogRows = findCachedInventoryRows(cache) || [];
        adUnitToHost = buildFilterAdUnitHostMap({
          catalogRows,
          selectedSites,
          adUnitsByHost: catalogPayload.adUnitsByHost || {},
          urlScanMap: catalogPayload.adUnitSiteMapFromScan || {},
        });
      }
      const scope = getUserInventoryScope(user);
      if (scope?.adUnits?.size) {
        // An assigned ad unit is its own grant: its rows carry no app id / site, so the app
        // filter (the user's assigned app) must not be applied to them — it dropped every
        // ad-unit row and left only the app total. Other rows are filtered as before.
        const isUnit = (r) => rowMatchesAllowedAdUnits(r, scope.adUnits);
        const unitKept = new Set(filterRowsByInventory(
          rows.filter(isUnit), { ...filters, domainId: [] }, { scopedChild: true, adUnitToHost }
        ));
        const otherKept = new Set(filterRowsByInventory(
          rows.filter((r) => !isUnit(r)), filters, { scopedChild: true, adUnitToHost }
        ));
        rows = rows.filter((r) => unitKept.has(r) || otherKept.has(r));
      } else {
        rows = filterRowsByInventory(rows, filters, { scopedChild: true, adUnitToHost });
      }
      if (adUnitToHost?.size) {
        rows = rows.map((row) => {
          const host = lookupCatalogAdUnitHost(row, adUnitToHost);
          if (!host || !adUnitAlignsWithSiteHost(row.site, host)) return row;
          return { ...row, siteUrl: host, gamSite: host, siteName: host };
        });
      }
    }
    return rows;
  }

  if (hasInventoryFilters(filters)) {
    const selectedSites = toFilterArray(filters.site);
    let adUnitToHost = null;
    if (selectedSites.length) {
      const catalogPayload = cache.get(catalogCacheKey()) || {};
      const catalogRows = findCachedInventoryRows(cache) || [];
      adUnitToHost = buildFilterAdUnitHostMap({
        catalogRows,
        selectedSites,
        adUnitsByHost: catalogPayload.adUnitsByHost || {},
        urlScanMap: catalogPayload.adUnitSiteMapFromScan || {},
      });
    }
    rows = filterRowsByInventory(rows, filters, { adUnitToHost });
    if (adUnitToHost?.size) {
      rows = rows.map((row) => {
        const host = lookupCatalogAdUnitHost(row, adUnitToHost);
        if (!host || !adUnitAlignsWithSiteHost(row.site, host)) return row;
        return { ...row, siteUrl: host, gamSite: host, siteName: host };
      });
    }
  }
  return scopeRowsToUser(rows, user, siteCtx);
}

/**
 * SQL rollup/lean paths skip row scoping for speed — but scoped children must NEVER
 * see App IDs / sites outside their assignment. Always enforce scope for them.
 */
function rowsForReportBundle(rows, filters, user, { sqlTrusted = false } = {}) {
  const isScopedChild = user?.role !== 'admin' && userHasAssignedInventory(user);
  if (isScopedChild || !sqlTrusted) {
    return prepareScopedReportRows(rows, filters, user);
  }
  return normalizeReportRows(rows || []);
}

function countAppAndWebsiteDomainsFromRows(rows = []) {
  const keys = new Set();
  for (const r of rows) {
    const domain = String(r.domainName || r.domain || r.gamDomain || '').trim().toLowerCase();
    const app = String(r.appId || r.appPackage || '').trim().toLowerCase();
    if (domain) keys.add(`web:${domain}`);
    if (app) keys.add(`app:${app}`);
  }
  return keys.size;
}

/** Recompute KPI cards from scoped rows (SQL summary may be network-wide). */
function summaryForScopedRows(rows, currency, baseSummary = {}) {
  const derived = deriveDashboardSummary(rows || [], [], currency, false);
  // Rows reaching here already hold dollars in `revenue`. deriveDashboardSummary re-reads revenue through
  // gamMoneyToDollars, which takes a whole-dollar value in 1..999 (e.g. exactly 545.00) for raw micros
  // and counts it as ~0 — so a day could silently drop out of the scoped total.
  if ((rows || []).length && rows.every((r) => Number.isFinite(Number(r.revenue)))) {
    const revenue = +rows.reduce((a, r) => a + Number(r.revenue), 0).toFixed(2);
    derived.revenue = revenue;
    derived.selectRange = revenue;
    derived.totalEarning = revenue;
    derived.ecpm = derived.impressions > 0 ? +((revenue / derived.impressions) * 1000).toFixed(2) : 0;
  }
  return {
    ...baseSummary,
    ...derived,
    totalRevenue: derived.revenue,
    totalDomains: countAppAndWebsiteDomainsFromRows(rows),
    offeredRecords: (rows || []).length,
    currency: currency || baseSummary.currency || derived.currency || 'USD',
  };
}

/** Normalize, enrich site hosts, then apply user inventory scope (domain / site / app). */
function prepareDomainUserRows(allRows, user) {
  const siteCtx = buildScopeSiteContextForUser(user);
  return scopeRowsToUser(enrichRowsForInventoryScope(allRows, user), user, siteCtx);
}

/** Dedupe line-item rows when merging web + app overview slices. */
function mergeReportRowsByLineKey(primary = [], extra = []) {
  const seen = new Set();
  const keyOf = (r) => [
    r.date, r.site, r.appId, r.siteUrl, r.gamSite, r.revenue, r.impression,
  ].join('\0');
  const out = [];
  for (const row of [...primary, ...extra]) {
    const key = keyOf(row);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

/** Scoped user overview KPIs — full assignment (domains ∪ sites ∪ apps), same as empty-filter SQL. */
function prepareScopedOverviewRows(allRows, user) {
  const scope = getUserInventoryScope(user);
  if (!scope) return enrichRowsForInventoryScope(allRows, user);
  // rowMatchesUserScope already ORs web domains/sites and unions apps.
  return prepareDomainUserRows(allRows, user);
}

/** Load raw detailed rows — memory → Redis → PostgreSQL → GAM (shared by overview + domain user). */
async function loadSharedDetailedReportRows(filters, token, user = null) {
  if (user && user.role !== 'admin' && userHasAssignedInventory(user)) {
    await ensureInventoryCatalog(token);
  }
  return loadReportRowsCacheAside(filters, token, {
    cachePrefix: 'report_domain_user_v2',
    dimensionSets: DOMAIN_USER_DIMENSION_SETS,
    fastMode: true,
    persistOnGam: true,
    enqueueSyncOnMiss: true,
    logLabel: 'Shared detailed',
  });
}

/** Dashboard raw rows — same cache/GAM path as /dashboard chart+table (site filter friendly). */
async function loadDashboardRawReportRows(filters, token, user = null) {
  if (user && user.role !== 'admin' && userHasAssignedInventory(user)) {
    await ensureInventoryCatalog(token);
  }
  return loadReportRowsCacheAside(filters, token, {
    cachePrefix: 'report_dashboard_raw_v3',
    fastMode: true,
    persistOnGam: true,
    enqueueSyncOnMiss: true,
    logLabel: 'Dashboard raw',
  });
}

function reportRowsCacheKey(filters, prefix = 'report_rows_v1') {
  return withTenantCacheKey(`${prefix}_${filterCacheKey({
    startDate: filters.startDate,
    endDate: filters.endDate,
    country: filters.country,
    domain: filters.domain,
    site: filters.site,
    domainName: filters.domainName,
    domainId: filters.domainId,
    reportDimensions: filters.reportDimensions,
    reportMetrics: filters.reportMetrics,
  })}`);
}

function rowsToPersistShape(rows, fallbackDate, currency = 'USD') {
  const keepDim = new Set([
    'DATE', 'date', 'COUNTRY_NAME', 'country_name', 'country',
    'DEVICE_CATEGORY_NAME', 'device_category_name', 'device',
    'AD_UNIT_NAME', 'ad_unit_name', 'site',
    'domainName', 'domain', 'siteUrl', 'gamSite', 'siteName', 'site_name',
  ]);
  const keepMetric = new Set([
    'revenue', 'impression', 'clicks', 'viewableRate',
    'TOTAL_LINE_ITEM_LEVEL_IMPRESSIONS', 'TOTAL_LINE_ITEM_LEVEL_CPM_AND_CPC_REVENUE',
    'TOTAL_LINE_ITEM_LEVEL_ALL_REVENUE', 'TOTAL_ACTIVE_VIEW_VIEWABLE_IMPRESSIONS_RATE',
    'total_active_view_viewable_impressions_rate',
  ]);
  return (rows || []).map((row) => {
    const dimensions = {};
    const metrics = {};
    const srcDims = { ...(row.dimensions || {}) };
    const srcMetrics = { ...(row.metrics || {}) };
    for (const [k, v] of Object.entries(row)) {
      if (k === 'dimensions' || k === 'metrics') continue;
      if (keepMetric.has(k) || typeof v === 'number') srcMetrics[k] = v;
      else if (v != null && v !== '' && keepDim.has(k)) srcDims[k] = v;
    }
    for (const [k, v] of Object.entries(srcDims)) {
      if (keepDim.has(k) && v != null && v !== '') dimensions[k] = v;
    }
    for (const [k, v] of Object.entries(srcMetrics)) {
      if (keepMetric.has(k) && v != null && v !== '') metrics[k] = v;
    }
    const country = row.country || dimensions.country_name || dimensions.COUNTRY_NAME || dimensions.country;
    const device = row.device || dimensions.device_category_name || dimensions.DEVICE_CATEGORY_NAME || dimensions.device;
    const adUnit = row.site || dimensions.AD_UNIT_NAME || dimensions.ad_unit_name || dimensions.site;
    if (country) {
      dimensions.country = country;
      dimensions.country_name = country;
      dimensions.COUNTRY_NAME = country;
    }
    if (device) {
      dimensions.device = device;
      dimensions.device_category_name = device;
      dimensions.DEVICE_CATEGORY_NAME = device;
    }
    if (adUnit) {
      dimensions.site = adUnit;
      dimensions.ad_unit_name = adUnit;
      dimensions.AD_UNIT_NAME = adUnit;
    }
    return {
      report_date: row.date || row.report_date || fallbackDate,
      dimensions,
      metrics,
      currency: currency || 'USD',
    };
  });
}

const GAM_PERSIST_MAX_ROWS = Math.max(0, parseInt(process.env.GAM_PERSIST_MAX_ROWS || '5000', 10));
const inflightWarehousePersist = new Map();

function persistReportRowsToStore(rows, syncType, fallbackDate, currency) {
  const svc = getSyncSvc();
  if (!svc?.persistSyncedRows || !rows?.length) return;

  if (GAM_PERSIST_MAX_ROWS > 0 && rows.length > GAM_PERSIST_MAX_ROWS) {
    logger.info(
      `Persist ${syncType} skipped — ${rows.length} rows exceeds GAM_PERSIST_MAX_ROWS=${GAM_PERSIST_MAX_ROWS}`
      + ' (BullMQ sync jobs fill report_grain)'
    );
    return;
  }

  const persistKey = `${syncType}:${fallbackDate || ''}:${rows.length}`;
  if (inflightWarehousePersist.has(persistKey)) return;

  const shaped = rowsToPersistShape(rows, fallbackDate, currency);
  const job = svc.persistSyncedRows(shaped, syncType)
    .catch((e) => logger.warn(`Persist ${syncType} failed:`, e.message))
    .finally(() => inflightWarehousePersist.delete(persistKey));
  inflightWarehousePersist.set(persistKey, job);
}

/** Persist Reporting-page custom queries into report_adhoc (not lean dashboard tables). */
function persistAdhocRowsToStore(rows, filters, syncType = 'report-adhoc') {
  const svc = getSyncSvc();
  if (!svc?.persistAdhocRows || !svc?.buildAdhocQueryHash) return;
  const queryHash = svc.buildAdhocQueryHash(filters);
  const dimKeys = asArray(filters.reportDimensions);
  const metricKeys = asArray(filters.reportMetrics);
  svc.persistAdhocRows(rows || [], {
    queryHash,
    startDate: filters.startDate,
    endDate: filters.endDate,
    dimKeys,
    metricKeys,
    syncType,
  }).catch((e) => logger.warn(`Persist ${syncType} (adhoc) failed:`, e.message));
}

/**
 * Postgres read for Reporting page: report_adhoc by exact query_hash + date range.
 * Returns null on miss; [] when the query was previously fetched and had no rows.
 */
async function tryLoadAdhocRowsFromDb(filters) {
  const svc = getSyncSvc();
  if (!svc?.fetchAdhocFromDB || !svc?.buildAdhocQueryHash || !svc?.hasAdhocCoverage) return null;
  const queryHash = svc.buildAdhocQueryHash(filters);
  const covered = await svc.hasAdhocCoverage(filters.startDate, filters.endDate, queryHash);
  if (!covered) return null;
  const t0 = Date.now();
  const rows = await svc.fetchAdhocFromDB(filters.startDate, filters.endDate, queryHash);
  // No rows / no metrics → miss so Reporting falls through to live GAM.
  if (!rows?.length || !rowsHaveMetrics(rows)) {
    logger.info(
      `Postgres adhoc miss ${filters.startDate}..${filters.endDate}`
      + ` (query=${queryHash.slice(0, 8)}… rows=${rows?.length || 0}) → will call GAM`
    );
    return null;
  }
  logger.info(
    `Postgres adhoc load ${filters.startDate}..${filters.endDate} → ${rows.length} rows in ${Date.now() - t0}ms`
    + ` (query=${queryHash.slice(0, 8)}…)`
  );
  return rows;
}

async function enqueueRangeSync(startDate, endDate) {
  const queue = getQueue();
  if (!queue || isMockClient()) return false;
  if (!isSyncQueueLive()) {
    logger.info('enqueueRangeSync skipped — BullMQ sync queue disabled');
    return false;
  }
  const today = todayInTZ();
  const { getClientId } = require('../utils/clientContext');
  const { shiftYMD } = require('../utils/datetime');
  const clientId = getClientId();
  if (!clientId) {
    logger.warn('enqueueRangeSync skipped — no client context');
    return false;
  }
  const cid = String(clientId).slice(0, 8);
  try {
    if (startDate === today || (startDate <= today && endDate >= today)) {
      const jobId = `sync-today-${cid}-${today}`.slice(0, 120);
      const inFlight = await reuseOrClearJob(queue, jobId);
      if (!inFlight) {
        await queue.add('sync-today', { date: today, includeFull: false, clientId }, {
          jobId,
          priority: 1,
          attempts: 3,
          backoff: { type: 'exponential', delay: 10000 },
        });
        logger.info(`Enqueued ${jobId} → report_grain (today)`);
      }
    }

    const pastEnd = endDate < today ? endDate : shiftYMD(today, -1);
    if (!startDate || startDate > pastEnd) return true;

    const months = listCalendarMonthsNewestFirst(startDate, pastEnd);
    for (let i = 0; i < months.length; i += 1) {
      const { startDate: ms, endDate: me } = months[i];
      const jobId = `sync-month-${cid}-${ms}-${me}`.slice(0, 120);
      const inFlight = await reuseOrClearJob(queue, jobId);
      if (inFlight) continue;
      await queue.add('sync-backfill', {
        startDate: ms,
        endDate: me,
        includeFull: false,
        clientId,
      }, {
        jobId,
        priority: 3 + i,
        attempts: 2,
        backoff: { type: 'fixed', delay: 60000 },
      });
      logger.info(`Enqueued ${jobId} → report_grain (priority=${3 + i})`);
    }
    return true;
  } catch (qErr) {
    logger.warn('BullMQ enqueue failed:', qErr.message);
    return false;
  }
}

/** Grain warehouse fill only — report_full_* is no longer written. */
async function enqueueFullReportSync(startDate, endDate) {
  const ok = await enqueueRangeSync(startDate, endDate);
  return ok ? `sync-month-${startDate}-${endDate}` : null;
}

/**
 * Universal ladder for present + past report queries:
 *   1) memory  2) Redis  3) Postgres (lean tables OR report_adhoc for Reporting)
 *   4) GAM only if missing  5) persist GAM → Postgres + Redis
 *
 * opts.useAdhocStore — Reporting page custom dims/metrics → report_adhoc table
 *   (never writes into report_present / report_daily).
 */
async function loadReportRowsCacheAside(filters, token, opts = {}) {
  const {
    cachePrefix = 'report_rows_v1',
    dimensionSets = null,
    fastMode = true,
    skipDb = false,
    useAdhocStore = false,
    persistOnGam = true,
    enqueueSyncOnMiss = false,
    /** When true, miss → enqueue sync; return building if warehouse has coverage, else live GAM. */
    asyncOnMiss = false,
    /**
     * When false, never block the request on live GAM (dashboard/overview).
     * Empty / filtered SQL misses return immediately so the UI can show a banner.
     */
    allowLiveGam = true,
    logLabel = 'Report',
  } = opts;

  const cacheKey = reportRowsCacheKey(filters, cachePrefix);

  // 1. Memory
  const cached = cache.get(cacheKey);
  if (cached?.rows?.length && rowsHaveMetrics(cached.rows)) {
    return {
      rows: cached.rows,
      cacheKey,
      source: 'memory',
      reportWarning: cached.reportWarning || null,
      reportWarningSkipped: cached.reportWarningSkipped || [],
      reportWarningUsed: cached.reportWarningUsed || [],
      reportWarningUsedIds: cached.reportWarningUsedIds || [],
      reportWarningUsedMetricIds: cached.reportWarningUsedMetricIds || [],
      reportWarningSubstitutions: cached.reportWarningSubstitutions || [],
    };
  }

  // 2. Redis
  const r = getRedis();
  if (r?.redisGet) {
    try {
      const rData = await r.redisGet(cacheKey);
      if (rData?.rows?.length && rowsHaveMetrics(rData.rows)) {
        cache.set(cacheKey, rData, REPORT_CACHE_TTL);
        logger.info(`${logLabel} from Redis (${rData.rows.length} rows)`);
        return {
          rows: rData.rows,
          cacheKey,
          source: 'redis',
          reportWarning: rData.reportWarning || null,
          reportWarningSkipped: rData.reportWarningSkipped || [],
          reportWarningUsed: rData.reportWarningUsed || [],
          reportWarningUsedIds: rData.reportWarningUsedIds || [],
          reportWarningUsedMetricIds: rData.reportWarningUsedMetricIds || [],
          reportWarningSubstitutions: rData.reportWarningSubstitutions || [],
        };
      }
      if (rData?.rows?.length) await r.redisDel(cacheKey);
    } catch (_) { /* ignore */ }
  }

  // 3. Postgres — lean (dashboard) or adhoc (Reporting page)
  if (!skipDb) {
    try {
      let rows = null;
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
          rows = useAdhocStore
            ? await tryLoadAdhocRowsFromDb(filters)
            : await tryLoadReportRowsFromDb(filters.startDate, filters.endDate, filters);
          break;
        } catch (pgAttemptErr) {
          if (attempt === 1 && /timeout|ECONNRESET|terminat/i.test(pgAttemptErr.message)) {
            logger.warn(`${logLabel} Postgres busy, retrying once:`, pgAttemptErr.message);
            await new Promise((r) => setTimeout(r, 750));
            continue;
          }
          throw pgAttemptErr;
        }
      }
      // Adhoc (Reporting): only a real non-empty metric result is a hit.
      // Missing / empty past data must fall through to live GAM.
      // Lean (Dashboard): non-empty rows count as a hit.
      const dbHit = useAdhocStore
        ? Boolean(rows?.length && rowsHaveMetrics(rows))
        : Boolean(rows?.length);
      if (dbHit) {
        const svc = getSyncSvc();
        let coverage = null;
        let complete = true;
        if (!useAdhocStore && typeof svc?.getRangeCoverage === 'function') {
          coverage = await svc.getRangeCoverage(filters.startDate, filters.endDate);
          complete = Boolean(coverage?.complete);
        }
        if (!complete && (enqueueSyncOnMiss || asyncOnMiss)) {
          await enqueueRangeSync(filters.startDate, filters.endDate);
          logger.info(
            `${logLabel} partial Postgres ${filters.startDate}..${filters.endDate}`
            + ` covered=${coverage?.coveredDays || 0}/${coverage?.totalDays || 0} → building`
          );
          return {
            rows: rows || [],
            cacheKey,
            source: 'db',
            status: 'building',
            coverage,
          };
        }
        const payload = { rows: rows || [] };
        cache.set(cacheKey, payload, REPORT_CACHE_TTL);
        if (r?.redisSet && (rows || []).length <= 3000) {
          await r.redisSet(cacheKey, payload, r.TTL?.REPORT || REPORT_CACHE_TTL);
        }
        logger.info(
          `${logLabel} from PostgreSQL${useAdhocStore ? ' (report_adhoc)' : ''} (${(rows || []).length} rows) ${filters.startDate}..${filters.endDate}`
          + (hasInventoryFilters(filters) ? ' (SQL query filter)' : '')
        );
        return { rows: rows || [], cacheKey, source: 'db', coverage };
      }
      logger.info(`${logLabel}: no Postgres data for query ${filters.startDate}..${filters.endDate} → ${asyncOnMiss ? 'async job' : 'GAM'}`);
    } catch (pgErr) {
      logger.warn(`${logLabel} PostgreSQL read failed, falling through to ${asyncOnMiss ? 'async' : 'GAM'}:`, pgErr.message);
    }
  }

  if (enqueueSyncOnMiss || asyncOnMiss) {
    await enqueueRangeSync(filters.startDate, filters.endDate);
  }

  // Async miss: prefer non-blocking building when the warehouse already has
  // some coverage and BullMQ can fill gaps. Cold clients (new user / never
  // synced) and disabled queues must fall through to live GAM or the UI stays empty.
  if (asyncOnMiss) {
    let jobId = null;
    if (useAdhocStore) {
      // A finished job that stored nothing means GAM genuinely has no rows for this
      // dim/metric combo — answer "no data" instead of an endless building poll.
      if (await hasAdhocEmptyMarker(cacheKey)) {
        logger.info(`${logLabel}: background job found no data for ${filters.startDate}..${filters.endDate}`);
        return emptyReportResult(cacheKey);
      }
      const enqueued = await enqueueAdhocReportJob(filters, cacheKey);
      jobId = enqueued.jobId;
      if (enqueued.state === 'completed') {
        logger.info(`${logLabel}: adhoc job already finished with no rows — returning no data`);
        await setAdhocEmptyMarker(cacheKey);
        return emptyReportResult(cacheKey);
      }
      if (enqueued.state === 'failed') {
        // No marker: the failure may be transient (Redis/GAM blip), so the next
        // Apply Filter or Run again should start a fresh job right away.
        logger.warn(`${logLabel}: adhoc job failed for ${filters.startDate}..${filters.endDate} — returning no data`);
        return emptyReportResult(cacheKey, { jobFailed: true });
      }
      if (!jobId) {
        logger.warn(`${logLabel}: async adhoc enqueue failed — falling through to live GAM`);
      } else {
        let coverage = null;
        try {
          const svc = getSyncSvc();
          if (typeof svc?.getRangeCoverage === 'function') {
            coverage = await svc.getRangeCoverage(filters.startDate, filters.endDate);
          }
        } catch (_) { /* ignore */ }
        return {
          rows: [],
          cacheKey,
          source: 'building',
          status: 'building',
          jobId,
          coverage,
          reportWarning: null,
          reportWarningSkipped: [],
          reportWarningUsed: [],
          reportWarningUsedIds: [],
          reportWarningUsedMetricIds: [],
        };
      }
    } else {
      let coverage = null;
      try {
        const svc = getSyncSvc();
        if (typeof svc?.getRangeCoverage === 'function') {
          coverage = await svc.getRangeCoverage(filters.startDate, filters.endDate);
        }
      } catch (_) { /* ignore */ }

      const queueLive = isSyncQueueLive();
      const coveredDays = coverage?.coveredDays || 0;
      const totalDays = coverage?.totalDays || 0;
      const hasAnyCoverage = coveredDays > 0;
      // Fully synced range with no matching rows is a real empty result, not a
      // job still running — reporting "building" here never resolves.
      const coverageComplete = totalDays > 0 && coveredDays >= totalDays;

      if (queueLive && coverageComplete) {
        logger.info(
          `${logLabel}: warehouse fully covered ${filters.startDate}..${filters.endDate}`
          + ' with no matching rows — returning no data'
        );
        return emptyReportResult(cacheKey, { coverage });
      }

      if (queueLive && hasAnyCoverage) {
        return {
          rows: [],
          cacheKey,
          source: 'building',
          status: 'building',
          jobId,
          coverage,
          reportWarning: null,
          reportWarningSkipped: [],
          reportWarningUsed: [],
          reportWarningUsedIds: [],
          reportWarningUsedMetricIds: [],
        };
      }

      if (!allowLiveGam) {
        logger.info(
          `${logLabel}: SQL miss ${filters.startDate}..${filters.endDate}`
          + ` covered=${coverage?.coveredDays || 0}/${coverage?.totalDays || 0}`
          + ' — empty response (no GAM wait)'
        );
        return {
          rows: [],
          cacheKey,
          source: 'building',
          status: 'building',
          jobId,
          coverage,
          reportWarning: hasInventoryFilters(filters) ? 'incompatible' : null,
          reportWarningSkipped: hasInventoryFilters(filters)
            ? inventoryFilterFamilyLabels(filters)
            : ['Warehouse data still loading for this date range'],
          reportWarningUsed: [],
          reportWarningUsedIds: [],
          reportWarningUsedMetricIds: [],
        };
      }

      if (!queueLive) {
        logger.warn(`${logLabel}: sync queue disabled — live GAM fallback for ${filters.startDate}..${filters.endDate}`);
      } else {
        logger.info(
          `${logLabel}: cold warehouse (covered=${coverage?.coveredDays || 0}/${coverage?.totalDays || 0})`
          + ` — live GAM fallback while sync runs`
        );
      }
      // Fall through to live GAM below.
    }
  }

  if (!allowLiveGam) {
    logger.info(
      `${logLabel}: SQL miss ${filters.startDate}..${filters.endDate} — empty response (no GAM wait)`
    );
    return {
      rows: [],
      cacheKey,
      source: 'empty',
      status: hasInventoryFilters(filters) ? 'empty' : 'building',
      reportWarning: hasInventoryFilters(filters) ? 'incompatible' : null,
      reportWarningSkipped: hasInventoryFilters(filters)
        ? inventoryFilterFamilyLabels(filters)
        : ['Warehouse data still loading for this date range'],
      reportWarningUsed: [],
      reportWarningUsedIds: [],
      reportWarningUsedMetricIds: [],
    };
  }

  // 4. GAM last resort (blocking) — also used for asyncOnMiss cold-start /
  //    queue-disabled fallback so new users are not stuck on an empty warehouse.
  if (!token) {
    return { rows: [], cacheKey, source: 'empty' };
  }

  const gamFilters = {
    startDate: filters.startDate,
    endDate: filters.endDate,
    country: filters.country,
    reportDimensions: filters.reportDimensions,
    reportMetrics: filters.reportMetrics,
  };
  const gamOpts = { fastMode, compatOnly: Boolean(useAdhocStore) };
  if (dimensionSets) gamOpts.dimensionSets = dimensionSets;

  const result = await fetchWithDedup(cacheKey, async () => {
    const data = await runDetailedReport(gamFilters, token, gamOpts);
    return {
      rows: data.rows,
      trend: data.trend,
      reportWarning: data.reportWarning,
      reportWarningSkipped: data.reportWarningSkipped,
      reportWarningUsed: data.reportWarningUsed,
      reportWarningUsedIds: data.reportWarningUsedIds,
      reportWarningUsedMetricIds: data.reportWarningUsedMetricIds,
      reportWarningSubstitutions: data.reportWarningSubstitutions,
    };
  });

  if (!rowsHaveMetrics(result.rows)) {
    cache.del(cacheKey);
    logger.warn(`${logLabel}: GAM returned rows without revenue/impressions`);
    // Do NOT persist empty adhoc coverage — that would block future GAM calls
    // for the same past date range ("no data present → call GAM").
  } else {
    const payload = {
      rows: result.rows,
      reportWarning: result.reportWarning || null,
      reportWarningSkipped: result.reportWarningSkipped || [],
      reportWarningUsed: result.reportWarningUsed || [],
      reportWarningUsedIds: result.reportWarningUsedIds || [],
      reportWarningUsedMetricIds: result.reportWarningUsedMetricIds || [],
      reportWarningSubstitutions: result.reportWarningSubstitutions || [],
    };
    cache.set(cacheKey, payload, REPORT_CACHE_TTL);
    if (r?.redisSet && (result.rows || []).length <= 3000) {
      await r.redisSet(cacheKey, payload, r.TTL?.REPORT || REPORT_CACHE_TTL);
    }
    // 5. Store for next request
    let persistedTo = 'Redis';
    if (persistOnGam) {
      const syncType = `${String(logLabel).toLowerCase().replace(/\s+/g, '-')}-gam`;
      if (useAdhocStore) {
        persistAdhocRowsToStore(result.rows, filters, syncType);
        persistedTo = 'report_adhoc/Redis';
      } else if (GAM_PERSIST_MAX_ROWS > 0 && result.rows.length > GAM_PERSIST_MAX_ROWS) {
        persistedTo = 'Redis (warehouse via sync queue)';
      } else {
        persistReportRowsToStore(
          result.rows,
          syncType,
          filters.startDate,
          process.env.GAM_CURRENCY || 'USD'
        );
        persistedTo = 'report_grain/Redis';
      }
    }
    logger.info(`${logLabel} from GAM (${result.rows.length} rows) — persisted to ${persistedTo}`);
  }

  return {
    rows: result.rows || [],
    cacheKey,
    source: 'gam',
    reportWarning: result.reportWarning || null,
    reportWarningSkipped: result.reportWarningSkipped || [],
    reportWarningUsed: result.reportWarningUsed || [],
    reportWarningUsedIds: result.reportWarningUsedIds || [],
    reportWarningUsedMetricIds: result.reportWarningUsedMetricIds || [],
    reportWarningSubstitutions: result.reportWarningSubstitutions || [],
  };
}

/** Rows we know are genuinely empty (job ran, GAM had nothing) — never "building". */
function emptyReportResult(cacheKey, extra = {}) {
  return {
    rows: [],
    cacheKey,
    source: 'empty',
    status: 'empty',
    noData: true,
    reportWarning: null,
    reportWarningSkipped: [],
    reportWarningUsed: [],
    reportWarningUsedIds: [],
    reportWarningUsedMetricIds: [],
    ...extra,
  };
}

const adhocEmptyKey = (cacheKey) => `${cacheKey}:empty`;

async function hasAdhocEmptyMarker(cacheKey) {
  if (cache.get(adhocEmptyKey(cacheKey))) return true;
  try {
    const r = getRedis();
    if (r?.redisGet) {
      const mark = await r.redisGet(adhocEmptyKey(cacheKey));
      if (mark?.empty) return true;
    }
  } catch (_) { /* ignore */ }
  return false;
}

async function setAdhocEmptyMarker(cacheKey) {
  const ttl = getRedis()?.TTL?.REPORT_EMPTY || 300;
  cache.set(adhocEmptyKey(cacheKey), { empty: true }, ttl);
  try {
    const r = getRedis();
    if (r?.redisSet) await r.redisSet(adhocEmptyKey(cacheKey), { empty: true, completedAt: Date.now() }, ttl);
  } catch (_) { /* ignore */ }
}

/**
 * @returns {Promise<{jobId: string|null, state: 'queued'|'running'|'completed'|'failed'|'unavailable'}>}
 *   'completed' / 'failed' mean the job already ran, so the caller must stop polling.
 */
async function enqueueAdhocReportJob(filters, cacheKey) {
  try {
    const { gamReportQueue } = require('../queues/gamSync');
    // A disabled stub queue silently drops jobs — say so, so the caller uses live GAM
    // instead of waiting on a report that will never be built.
    if (!gamReportQueue || gamReportQueue.disabled || !isSyncQueueLive()) {
      return { jobId: null, state: 'unavailable' };
    }
    const hash = (() => {
      try {
        const { buildAdhocQueryHash } = require('./gamSyncService');
        return buildAdhocQueryHash(filters);
      } catch (_) {
        return 'adhoc';
      }
    })();
    const jobId = `adhoc-${String(getClientId() || '').slice(0, 8)}-${hash}-${filters.startDate}-${filters.endDate}`.slice(0, 120);
    const existing = await gamReportQueue.getJob(jobId);
    if (existing && typeof existing.getState === 'function') {
      const state = await existing.getState().catch(() => null);
      if (state === 'active' || state === 'waiting' || state === 'delayed' || state === 'paused') {
        return { jobId, state: 'running' };
      }
      // Completed with nothing persisted, or failed after its retries: terminal either
      // way. Drop the job so the next Apply Filter / Retry runs a fresh one.
      if (state === 'completed' || state === 'failed') {
        try { await existing.remove(); } catch (_) { /* ignore */ }
        return { jobId, state };
      }
      try { await existing.remove(); } catch (_) { /* ignore */ }
    }
    await gamReportQueue.add('adhoc-report', {
      startDate: filters.startDate,
      endDate: filters.endDate,
      reportDimensions: filters.reportDimensions,
      reportMetrics: filters.reportMetrics,
      country: filters.country,
      cacheKey,
      queryHash: hash,
      clientId: getClientId(),
    }, {
      jobId,
      attempts: 2,
      backoff: { type: 'fixed', delay: 15000 },
    });
    logger.info(`Enqueued adhoc-report ${jobId}`);
    return { jobId, state: 'queued' };
  } catch (e) {
    logger.warn('enqueueAdhocReportJob failed:', e.message);
    return { jobId: null, state: 'unavailable' };
  }
}

function attachClientMeta(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  try {
    const { getClient } = require('../utils/clientContext');
    const client = getClient();
    payload._client = {
      id: client?.id || null,
      networkCode: client?.networkCode || null,
      name: client?.name || null,
    };
  } catch (_) { /* ignore */ }
  return payload;
}

function applyOverviewVisibility(payload, user) {
  const vis = buildVisibility(user);
  const s = payload.summary;
  if (s) {
    if (!vis.impressions) {
      s.impressions = 0;
      s.viewability = 0;
    }
    if (!vis.revenue) {
      s.revenue = 0;
      s.ecpm = 0;
    }
  }
  payload.visibility = vis;
  return attachClientMeta(payload);
}

// Derive the dashboard summary cards from detailed rows + daily trend
function deriveDashboardSummary(rows, trend, currency, isMock) {
  const impressions = rows.reduce((a, r) => a + (r.impression || 0), 0);
  const selectRange = +rows.reduce((a, r) => a + pickRowRevenueDollars(r), 0).toFixed(2);
  const clicks = rows.reduce((a, r) => a + (
    typeof r.clicks === 'number' ? r.clicks : Math.round((r.impression || 0) * ((r.ctr || 0) / 100))
  ), 0);
  const avgFill = rows.length ? rows.reduce((a, r) => a + (r.fillRate || 0), 0) / rows.length : 0;
  const pageViews = avgFill > 0 ? Math.round(impressions / (avgFill / 100)) : impressions;
  const last7Days = +trend.slice(-7).reduce((a, t) => a + (t.earning || 0), 0).toFixed(2);
  const totalEarning = selectRange;
  const revenue = selectRange;
  const ecpm = impressions > 0 ? +((revenue / impressions) * 1000).toFixed(2) : 0;
  const impWeight = rows.reduce((a, r) => a + (Number(r.impression) || 0), 0);
  const viewability = impWeight > 0
    ? +(rows.reduce((a, r) => a + (Number(r.viewableRate) || 0) * (Number(r.impression) || 0), 0) / impWeight).toFixed(1)
    : 0;
  const rnd = () => +(Math.random() * 16 - 5).toFixed(1);

  return {
    totalEarning, totalEarningChange: isMock ? rnd() : 0,
    selectRange, selectRangeChange: isMock ? rnd() : 0,
    last7Days, last7DaysChange: isMock ? rnd() : 0,
    pageViews, pageViewsChange: isMock ? rnd() : 0,
    impressions, impressionsChange: isMock ? rnd() : 0,
    clicks, clicksChange: isMock ? rnd() : 0,
    revenue, revenueChange: isMock ? rnd() : 0,
    ecpm, ecpmChange: isMock ? rnd() : 0,
    viewability, viewabilityChange: isMock ? rnd() : 0,
    currency
  };
}

/** Compact chart series from in-memory rows (fallback when SQL bundle is unavailable). */
function buildDashboardChartsFromRows(rows = [], opts = {}) {
  const topN = Math.max(1, Number(opts.topN) || 10);
  const sumBy = (keyFn) => {
    const map = new Map();
    for (const row of rows) {
      const name = keyFn(row);
      if (!name) continue;
      const value = Number(row.revenue) || 0;
      if (value <= 0) continue;
      map.set(name, (map.get(name) || 0) + value);
    }
    return Array.from(map.entries())
      .map(([name, value]) => ({ name, value: +Number(value).toFixed(2) }))
      .sort((a, b) => b.value - a.value);
  };
  const domainOf = (r) => String(r.domain || r.domainName || r.gamDomain || '').trim() || null;
  const countryOf = (r) => String(r.country || r.countryName || r.dimensions?.COUNTRY_NAME || '').trim() || null;
  const deviceOf = (r) => {
    const raw = String(r.device || r.deviceCategory || r.dimensions?.DEVICE_CATEGORY_NAME || '').trim();
    if (!raw) return null;
    const s = raw.toLowerCase();
    if (/tablet|ipad/.test(s)) return 'Tablet';
    if (/smart.?phone|mobile|phone|feature.?phone|android|ios/.test(s)) return 'Mobile';
    if (/desktop|laptop|computer|pc|macintosh|windows/.test(s)) return 'Laptop';
    if (/connected.?tv|smart.?tv|set.?top|tv/.test(s)) return 'TV';
    return raw;
  };
  const adUnitOf = (r) => String(r.site || r.ad_unit_name || r.AD_UNIT_NAME || '').trim() || null;

  const revenue = sumBy(domainOf).slice(0, topN);
  const device = sumBy(deviceOf);
  const country = sumBy(countryOf).slice(0, topN);

  const perfMap = new Map();
  for (const row of rows) {
    const name = adUnitOf(row);
    if (!name) continue;
    const prev = perfMap.get(name) || { name, revenue: 0, impressions: 0 };
    prev.revenue += Number(row.revenue) || 0;
    prev.impressions += Number(row.impression) || 0;
    perfMap.set(name, prev);
  }
  const performance = Array.from(perfMap.values())
    .map((e) => ({
      ...e,
      revenue: +Number(e.revenue).toFixed(2),
      impressions: Math.round(e.impressions),
      ecpm: e.impressions > 0 ? +((e.revenue / e.impressions) * 1000).toFixed(2) : 0,
      ctr: 0,
      viewability: 0,
      score: e.revenue,
    }))
    .filter((e) => e.revenue > 0 || e.impressions > 0)
    .sort((a, b) => b.revenue - a.revenue)
    .slice(0, 6);

  return { revenue, device, country, performance };
}

/** Never ship unbounded grain rows to the browser — caps payload + freezes. */
const MAX_DASHBOARD_CLIENT_ROWS = 15000;

function emptyDashboardCompatPayload(filters, currency) {
  const skipped = inventoryFilterFamilyLabels(filters);
  return {
    summary: {
      impressions: 0,
      revenue: 0,
      ecpm: 0,
      viewability: 0,
      currency: currency || 'USD',
    },
    rows: [],
    trend: [],
    charts: { revenue: [], device: [], country: [], performance: [] },
    isMock: false,
    reportWarning: 'incompatible',
    reportWarningSkipped: skipped,
    reportWarningUsed: [],
    reportWarningUsedIds: [],
    reportWarningUsedMetricIds: [],
  };
}

/**
 * When Domain/Site/Ad Unit + App ID are AND'd, lean SQL often returns nothing (rows rarely
 * match both). Fall back to web-only / app-only subsets — same idea as Reporting's
 * compatible dim/metric subset — and flag what could not be combined.
 */
/**
 * Domain user whose whole assignment is apps + ad units (nothing picked in the request): an ad unit that
 * sits inside an assigned app (name starts with the app id) is already in that app's numbers, so it is
 * dropped from the ad-unit list. Adding both legs counted the same revenue twice.
 */
function dedupeScopedAdUnits(scoped) {
  if (!scoped?.scopeExpanded || !(scoped.apps || []).length || !(scoped.adUnitNames || []).length
    || (scoped.domains || []).length || (scoped.sites || []).length) {
    return scoped?.adUnitNames;
  }
  const appIds = scoped.apps.map((a) => String(a).trim().toLowerCase()).filter(Boolean);
  return scoped.adUnitNames.filter((n) => {
    const u = String(n).trim().toLowerCase();
    return !appIds.some((a) => u.startsWith(a));
  });
}

async function fetchLeanDashboardBundleCompatible(svc, startDate, endDate, baseOpts) {
  let clientKey = 'x';
  try {
    clientKey = require('../utils/clientContext').getClientId() || 'x';
  } catch (_) { /* no tenant */ }
  const flightKey = [
    'dash-bundle',
    clientKey,
    startDate,
    endDate,
    (baseOpts.domains || []).join(','),
    (baseOpts.sites || []).join(','),
    (baseOpts.apps || []).join(','),
    (baseOpts.adUnitNames || []).join(','),
    baseOpts.webInventoryOr ? 'or' : 'and',
    baseOpts.tableGrain || '',
    baseOpts.groupByApp ? '1' : '0',
    baseOpts.groupBySite ? '1' : '0',
  ].join('|');
  return singleflight(flightKey, () => fetchLeanDashboardBundleCompatibleInner(svc, startDate, endDate, baseOpts));
}

async function fetchLeanDashboardBundleCompatibleInner(svc, startDate, endDate, baseOpts) {
  const hasWeb = (baseOpts.domains?.length || 0)
    || (baseOpts.sites?.length || 0)
    || (baseOpts.adUnitNames?.length || 0)
    || Boolean(baseOpts.groupBySite)
    || Boolean(baseOpts.forceWebInventory)
    || baseOpts.tableGrain === 'site'
    || baseOpts.tableGrain === 'domain';
  const hasApp = (baseOpts.apps?.length || 0) > 0 || Boolean(baseOpts.groupByApp);

  // Mixed web+app (filters OR dimensions): never AND on one slice — union like Reporting.
  if (!(hasWeb && hasApp)) {
    const primary = await svc.fetchLeanDashboardBundleFromDB(startDate, endDate, baseOpts);
    if (primary) return { bundle: primary, skipped: [], usedOpts: baseOpts };
    return null;
  }

  const webOpts = {
    ...baseOpts,
    apps: [],
    groupByApp: false,
  };
  // App ID shown only as a COLUMN next to a Site/Domain/Ad-unit filter (no App filter): the app leg would list
  // EVERY app in the network and be added on top of the filtered inventory (5,025 rows / $1.06M instead of the
  // site's $15k). Only the filtered inventory is asked for, so only the web leg is wanted.
  const hasWebFilter = (baseOpts.domains?.length || 0) + (baseOpts.sites?.length || 0) + (baseOpts.adUnitNames?.length || 0) > 0;
  if (!(baseOpts.apps?.length || 0) && hasWebFilter) {
    const webOnly = await svc.fetchLeanDashboardBundleFromDB(startDate, endDate, webOpts);
    if (webOnly) return { bundle: webOnly, skipped: [], usedOpts: webOpts };
    return null;
  }
  const appOpts = {
    ...baseOpts,
    domains: [],
    sites: [],
    adUnitNames: [],
    groupByApp: true,
    groupBySite: false,
    tableGrain: 'app',
  };
  const legT0 = Date.now();
  const legMs = {};
  const timedLeg = (name, o) => svc.fetchLeanDashboardBundleFromDB(startDate, endDate, o)
    .finally(() => { legMs[name] = Date.now() - legT0; });
  const [webBundle, appBundle] = await Promise.all([timedLeg('web', webOpts), timedLeg('app', appOpts)]);
  logger.info(
    `Lean compat ${startDate}..${endDate} web=${legMs.web}ms(${webBundle?.source || 'null'}/${webBundle?.rows?.length ?? '-'})`
    + ` app=${legMs.app}ms(${appBundle?.source || 'null'}/${appBundle?.rows?.length ?? '-'})`
    + ` domains=${(webOpts.domains || []).length} sites=${(webOpts.sites || []).length}`
    + ` apps=${(appOpts.apps || []).length} [${(appOpts.apps || []).slice(0, 3).join('|')}]`
    + ` or=${Boolean(baseOpts.webInventoryOr)} siteCol=${baseOpts.siteDomainColRequested} forceWeb=${Boolean(baseOpts.forceWebInventory)}`
  );

  if (webBundle && !appBundle) {
    return {
      bundle: webBundle,
      skipped: ['App ID'],
      usedOpts: webOpts,
    };
  }
  if (appBundle && !webBundle) {
    // Reporting passes siteDomainColRequested (a Site/Domain COLUMN in the report). A Site/Domain filter alone
    // (groupBySite is switched on by the filter) is not a reason to discard the app rows: when the filtered sites
    // have no data, falling through ran the slow 25k-row lean load (up to minutes) and still found nothing.
    // Even with a Site/Domain COLUMN requested, an empty web leg means those sites have no data: the app rows
    // (site cell blank) are the answer. Falling through ran the 25k-row lean load for minutes and found nothing.
    const wantsSiteOrDomainDims = baseOpts.siteDomainColRequested !== undefined
      ? Boolean(baseOpts.forceWebInventory)
      : Boolean(
        baseOpts.groupBySite
        || baseOpts.tableGrain === 'site'
        || baseOpts.tableGrain === 'domain'
        || baseOpts.forceWebInventory
      );
    // Do not label Domain/Site "incompatible" when those dims were requested —
    // web often fails only because assigned hosts are missing from dim_site.
    if (wantsSiteOrDomainDims) {
      logger.info(
        `lean compat: web empty with Domain/Site dims ${startDate}..${endDate} — falling through`
      );
      return null;
    }
    const skipped = [];
    if (baseOpts.domains?.length) skipped.push('Domain name');
    if (baseOpts.sites?.length) skipped.push('Site');
    if (baseOpts.adUnitNames?.length) skipped.push('Ad Unit');
    return {
      bundle: appBundle,
      skipped,
      usedOpts: appOpts,
    };
  }
  if (!webBundle && !appBundle) return null;

  // Both sides have data — merge like scoped OR (web rows + app rows).
  const webRows = webBundle.rows || [];
  const appRows = appBundle.rows || [];
  const rows = [...webRows, ...appRows].slice(0, MAX_DASHBOARD_CLIENT_ROWS);
  const impressions = (webBundle.summary?.impressions || 0) + (appBundle.summary?.impressions || 0);
  const revenue = +((webBundle.summary?.revenue || 0) + (appBundle.summary?.revenue || 0)).toFixed(2);
  const trendMap = new Map();
  for (const t of [...(webBundle.trend || []), ...(appBundle.trend || [])]) {
    const key = t.date;
    const prev = trendMap.get(key) || { date: key, earning: 0, revenue: 0, impressions: 0 };
    prev.earning = +((prev.earning || prev.revenue || 0) + (t.earning ?? t.revenue ?? 0)).toFixed(2);
    prev.revenue = prev.earning;
    prev.impressions += Math.round(t.impressions || 0);
    trendMap.set(key, prev);
  }
  const trend = [...trendMap.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const charts = buildDashboardChartsFromRows(rows);
  return {
    bundle: {
      summary: {
        impressions,
        revenue,
        ecpm: impressions > 0 ? +((revenue / impressions) * 1000).toFixed(2) : 0,
        viewability: webBundle.summary?.viewability || appBundle.summary?.viewability || 0,
        currency: webBundle.summary?.currency || appBundle.summary?.currency,
      },
      rows,
      trend,
      charts,
      grainCount: (webBundle.grainCount || 0) + (appBundle.grainCount || 0),
      source: 'compat-union',
      pagination: {
        totalRows: rows.length,
        truncated: (webRows.length + appRows.length) > rows.length,
      },
    },
    skipped: ['Domain/Site + App ID (combined)'],
    usedOpts: baseOpts,
    effectiveFilters: {
      domain: baseOpts.domains || [],
      site: baseOpts.sites || [],
      domainName: baseOpts.adUnitNames || [],
      domainId: baseOpts.apps || [],
    },
  };
}

// ─── ROUTES ───────────────────────────────────────────────────────────────────

// GET|POST /api/reports/dashboard/overview — overview KPIs (programmatic or inventory-scoped)

/**
 * Shared set-up for every page that can be viewed in another timezone (X-Report-Tz header or ?tz=).
 *
 * Ad Manager cuts days in the network's own timezone, so another timezone's days are rebuilt from the stored hourly
 * data (rollup_hourly). Admins and domain users both get it; a domain user only ever sees the hours of their assigned
 * inventory, with the same date restriction and metric visibility as the normal page.
 *
 * Returns null when the normal handler should answer (no timezone asked for, the network's own timezone, a filter the
 * hourly data cannot express, or hourly data that does not cover the range). In the last case the normal response
 * says the zone was not applied, so network-timezone figures are never mistaken for the selected zone's days.
 */
async function prepareTimezoneView(req, res, page, {
  startDate: sd, endDate: ed, bailOnFilters = ['country', 'domainName'], hourly = false, coverageKind = 'network',
} = {}) {
  if (req.query._tzDone) return null;
  const hv = require('./hourlyView');
  let tz = String(req.headers['x-report-tz'] || req.query.tz || '').trim();
  if (tz && !hv.isValidTz(tz)) return null;
  if (!tz && !hourly) return null;
  // One line per skipped timezone request, so a view that fell back to the network timezone can be explained from the logs.
  const skip = (reason) => {
    logger.info(`[tz-view] page=${page} tz=${tz || '-'} role=${req.user?.role || '-'} skipped: ${reason}`);
    return null;
  };
  if (req.query.for === 'domain-user' && page === 'dashboard') return null;
  if (!canAccessPage(req.user, page)) return skip('no_page_access');
  const isScoped = req.user?.role !== 'admin';
  if (isScoped && !userHasAssignedInventory(req.user)) return skip('no_assigned_inventory');

  const client = req.client || getClient();
  // Ad Manager cuts days in the network's own timezone; viewing that zone needs no regrouping.
  const srcTz = await require('./networkTimezone').getNetworkTz(client);
  if (!tz) tz = srcTz;
  if (tz === srcTz && !hourly) return null;
  const bailed = bailOnFilters.filter((k) => req.query[k]);
  if (bailed.length) return skip(`unsupported_filter(${bailed.join(',')})`);
  const clientId = getClientId();
  if (!clientId) return skip('no_client');

  const today = todayInTZ(tz); // today in the zone being viewed
  const asked = applyDateRestrictionToFilters(
    { startDate: sd || req.query.startDate || today, endDate: ed || req.query.endDate || today },
    req.user
  );
  const { startDate, endDate } = asked;

  // A domain user's assigned inventory, resolved the way the normal pages resolve it.
  const scope = isScoped
    ? resolveScopedSqlInventoryOpts(req.user, {
      domain: req.query.domain, site: req.query.site, domainId: req.query.domainId, domainName: req.query.domainName,
    })
    : null;

  // A domain user's numbers come from the inventory / app hourly slices, not the network one. A day only counts as
  // covered when EVERY slice the answer is built from has it; otherwise "all sites" (one set of days) and a single
  // site (another set) are cut from different data and disagree.
  const sliceKinds = [coverageKind];
  if (isScoped && scope) {
    if (scope.domains?.length || scope.sites?.length) sliceKinds.push('inventory');
    if (scope.apps?.length) sliceKinds.push('app');
  }
  const loadCoverage = async () => {
    let merged;
    for (const kind of [...new Set(sliceKinds)]) {
      const c = await hv.coverage(clientId, tz, today, srcTz, Date.now(), kind);
      if (!c) return null;
      merged = merged
        ? {
          from: c.from > merged.from ? c.from : merged.from,
          through: c.through < merged.through ? c.through : merged.through,
          partialDay: c.partialDay || merged.partialDay,
        }
        : c;
      if (merged.through < merged.from) return null;
    }
    return merged || null;
  };
  let coverage = await loadCoverage();
  // The range reaches hours the hourly sync has not stored yet (it only runs while the backend is up): fetch the
  // network's latest hours now instead of answering with another timezone's days.
  if ((!coverage || endDate > coverage.through) && endDate >= shiftYMD(today, -2)) {
    const refresh = require('./hourlySyncService').refreshNetworkHours(client);
    const done = await Promise.race([refresh, new Promise((resolve) => setTimeout(() => resolve(false), 30000))]);
    if (done) coverage = await loadCoverage();
  }
  const cov = coverage?.from || null;
  if (!cov || endDate < cov || endDate > coverage.through) {
    const reason = !cov ? 'no_hourly_data' : (endDate > coverage.through ? 'hourly_behind' : 'before_hourly_data');
    markTimezoneNotApplied(res, { tz, srcTz, reason });
    return null;
  }

  const legacyEnd = shiftYMD(cov, -1);
  /** Run a normal handler for the days before the hourly data starts (they stay in the network timezone). */
  const capture = async (fn, extraQuery = {}) => {
    const captured = { status: 200, body: null };
    const fakeRes = {
      headersSent: false, locals: {},
      set() { return this; }, setHeader() { return this; }, header() { return this; },
      get() { return undefined; }, getHeader() { return undefined; },
      status(code) { captured.status = code; return this; },
      json(body) { captured.body = body; return this; },
      send(body) { captured.body = body; return this; },
      end() { return this; },
    };
    const legacyReq = Object.create(req, {
      query: { value: { ...req.query, endDate: legacyEnd, _tzDone: '1', ...extraQuery } },
    });
    await fn(legacyReq, fakeRes);
    return captured.status === 200 ? captured.body : null;
  };

  return {
    hv, tz, srcTz, client, clientId, today, startDate, endDate, coverage, cov, legacyEnd,
    hourlyStart: startDate > cov ? startDate : cov,
    mixed: startDate < cov,
    isScoped, scope,
    meta: (extra = {}) => ({
      tz, networkTz: srcTz, hourlyFrom: cov, mixed: startDate < cov, applied: true, partialDay: coverage.partialDay, ...extra,
    }),
    capture,
  };
}

/** Make the normal handler's response say that the selected timezone could not be applied. */
function markTimezoneNotApplied(res, { tz, srcTz, reason }) {
  logger.info(`[tz-view] not applied tz=${tz} networkTz=${srcTz} reason=${reason}`);
  const send = res.json.bind(res);
  res.json = (body) => send(body && typeof body === 'object' && !Array.isArray(body)
    ? { ...body, timezone: { tz, networkTz: srcTz, applied: false, reason } }
    : body);
}

/** Trend, rows and totals from the hourly data for this request: an admin's filters or a domain user's assignment. */
async function timezoneHourlyView(ctx, req, { rowLimitPerDay = 200 } = {}) {
  const { hv, clientId, hourlyStart, endDate, tz, srcTz } = ctx;
  if (ctx.isScoped) {
    return hv.buildScopedHourlyView({
      clientId, startDate: hourlyStart, endDate, tz, srcTz, scope: ctx.scope, rowLimitPerDay,
    });
  }
  const filters = {
    domains: toFilterArray(req.query.domain),
    sites: toFilterArray(req.query.site),
    apps: toFilterArray(req.query.domainId),
  };
  return hv.buildHourlyView({ clientId, startDate: hourlyStart, endDate, tz, srcTz, filters, rowLimitPerDay });
}

/**
 * Timezone view for the Dashboard (admins and domain users). Days the hourly warehouse covers are rebuilt from
 * rollup_hourly in the selected zone; earlier days come from the normal handler unchanged.
 * Returns true when the response was sent.
 */
async function tryTimezoneView(req, res, kind, handler) {
  try {
    const ctx = await prepareTimezoneView(req, res, 'dashboard');
    if (!ctx) return false;
    const { hv, clientId, startDate, cov } = ctx;
    const unfiltered = !toFilterArray(req.query.domain).length && !toFilterArray(req.query.site).length
      && !toFilterArray(req.query.domainId).length;

    // Days the hourly warehouse does not cover keep the normal numbers. Totals come from the overview handler (the
    // figures the Dashboard cards show); the detail handler only supplies table rows.
    let legacy = null;
    if (ctx.mixed) {
      const overview = await ctx.capture(handleDashboardOverview);
      if (!overview?.summary) return false;
      const detail = kind === 'dashboard' ? await ctx.capture(handleDashboard) : null;
      if (kind === 'dashboard' && !detail) return false;
      let legacyTrend = detail?.trend || [];
      if (!ctx.isScoped && unfiltered) {
        const { rows: nd } = await require('../db').query(
          `SELECT to_char(report_date, 'YYYY-MM-DD') AS date, revenue::float8 AS earning, impressions::float8 AS impressions
           FROM rollup_network_daily WHERE client_id = $1::uuid AND report_date BETWEEN $2::date AND $3::date
           ORDER BY report_date`,
          [clientId, startDate, ctx.legacyEnd]
        );
        if (nd.length) {
          legacyTrend = nd.map((r) => ({
            date: r.date, earning: +Number(r.earning).toFixed(2), impressions: Math.round(Number(r.impressions) || 0), clicks: 0,
          }));
        }
      }
      legacy = { ...(detail || {}), ...overview, summary: overview.summary, trend: legacyTrend, rows: detail?.rows || [] };
    }

    const view = await timezoneHourlyView(ctx, req);
    const currency = legacy?.summary?.currency || process.env.GAM_CURRENCY || 'USD';
    const hSum = hv.summaryFromTrend(view.trend, view.rows, { currency });
    const L = legacy?.summary || {};
    const trend = [...(legacy?.trend || []), ...view.trend];
    const rows = [...(legacy?.rows || []), ...view.rows];
    const revenue = +((Number(L.revenue ?? L.selectRange) || 0) + hSum.revenue).toFixed(2);
    const impressions = Math.round((Number(L.impressions) || 0) + hSum.impressions);
    const clicks = Math.round((Number(L.clicks) || 0) + hSum.clicks);
    const merged = hv.summaryFromTrend(trend, rows, { viewability: Number(L.viewability) || 0, currency });
    const summary = {
      ...merged,
      totalEarning: revenue, selectRange: revenue, revenue,
      pageViews: impressions, impressions, clicks,
      ctr: impressions > 0 ? +((clicks / impressions) * 100).toFixed(4) : 0,
      ecpm: impressions > 0 ? +((revenue / impressions) * 1000).toFixed(2) : 0,
      totalDomains: Math.max(merged.totalDomains, Number(L.totalDomains) || 0),
    };
    const timezone = ctx.meta();

    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    if (kind === 'overview') {
      res.json(applyOverviewVisibility({ ...(legacy || {}), summary, isMock: false, currency, status: 'ready', timezone }, req.user));
      return true;
    }
    res.json(applyVisibility({
      charts: { revenue: [], device: [], country: [], performance: [] },
      ...(legacy || {}),
      summary, trend, rows,
      pagination: { totalRows: rows.length, returnedRows: rows.length, truncated: false, allRows: false, compact: true },
      grainCount: rows.length,
      source: legacy ? `${legacy.source || 'rollup'}+hourly` : 'hourly',
      status: 'ready',
      timezone,
    }, req.user));
    return true;
  } catch (err) {
    logger.warn(`Timezone view failed, using network timezone: ${err.message}`);
    return false;
  }
}

// What the Reporting page can ask for that the hourly data can answer: date, and either domain/site or app, with
// revenue, impressions and clicks. Anything else (country, ad unit, other metrics) stays in the network timezone.
const TZ_REPORT_WEB_DIMS = new Set(['domain', 'site_name', 'url_name']);
const TZ_REPORT_APP_DIMS = new Set(['mobile_app_resolved_id', 'mobile_app_name']);
// Country is answered from the country slices of the hourly data (country × site, country × app, or country alone).
const TZ_REPORT_COUNTRY_DIMS = new Set(['country_name', 'country']);
const TZ_REPORT_METRICS = new Set([
  'total_line_item_level_cpm_and_cpc_revenue', 'total_line_item_level_all_revenue', 'total_line_item_level_impressions',
  'total_line_item_level_clicks', 'total_line_item_level_ctr', 'total_line_item_level_without_cpd_average_ecpm',
]);

/**
 * Reporting page in another timezone. Returns true when the response was sent.
 * `filters` carries the date restriction already applied; the hourly rows are capped like the normal report.
 */
async function tryTimezoneReporting(req, res, { filters, wantAllRows, paginationOpts, maxRows }) {
  try {
    const dims = asArray(filters.reportDimensions).map((d) => String(d).toLowerCase());
    const mets = asArray(filters.reportMetrics).map((m) => String(m).toLowerCase());
    const web = dims.filter((d) => TZ_REPORT_WEB_DIMS.has(d));
    const app = dims.filter((d) => TZ_REPORT_APP_DIMS.has(d));
    const countryDims = dims.filter((d) => TZ_REPORT_COUNTRY_DIMS.has(d));
    const other = dims.filter((d) => d !== 'date' && d !== 'hour' && !TZ_REPORT_WEB_DIMS.has(d) && !TZ_REPORT_APP_DIMS.has(d)
      && !TZ_REPORT_COUNTRY_DIMS.has(d));
    // Hour (with or without Date, and with a domain/site or app column) is answered per local hour of the viewing zone.
    const hourMode = dims.includes('hour');
    const metricsOk = mets.every((m) => TZ_REPORT_METRICS.has(m));
    const countryFilterAsked = toFilterArray(filters.country).length > 0;
    // The filter carries GAM criteria ids; they map to names through the cached country list. A cold cache (restart,
    // another instance) must not silently send the report back to the network timezone, so load the list first.
    if (countryFilterAsked && !cache.get('report_countries') && asArray(filters.country).some((c) => /^\d+$/.test(String(c)))) {
      await Promise.race([loadCountryList().catch(() => null), new Promise((resolve) => setTimeout(resolve, 20000))]);
    }
    const countryNames = countryFilterAsked ? resolveCountryNamesForDb(filters.country) : [];
    const wantsCountry = countryDims.length > 0 || countryFilterAsked;
    const isScopedUser = req.user?.role !== 'admin';
    // A domain user's filters only narrow their own assignment, so a site/domain filter next to an app column, or a
    // report with both site and app columns, is answered from their site hours and app hours together. For an admin
    // those combinations are ambiguous and stay in the network timezone.
    const baseSupported = !other.length && metricsOk
      && (isScopedUser || !(web.length && app.length))
      && (isScopedUser || !(app.length && (toFilterArray(filters.domain).length || toFilterArray(filters.site).length)));
    // Country needs the country slices, which carry no hour-of-day report and no unmapped country ids.
    const countrySupported = !wantsCountry || (!hourMode && !(countryFilterAsked && !countryNames.length));
    if (wantsCountry && !countrySupported) {
      logger.info(`[tz-view] country report not answerable from hourly data: ${hourMode ? 'hour_dimension' : 'country_ids_not_mapped'}`);
    }
    const supported = baseSupported && countrySupported;
    const countryOn = wantsCountry && supported;
    // A domain user only ever sees their assigned inventory, resolved the way the normal pages resolve it.
    const countryScope = countryOn && isScopedUser
      ? resolveScopedSqlInventoryOpts(req.user, {
        domain: filters.domain, site: filters.site, domainId: filters.domainId, domainName: filters.domainName,
      })
      : null;
    const scopeHasWeb = Boolean(countryScope && (countryScope.domains.length || countryScope.sites.length));
    const wantCountryApp = app.length > 0 || (!web.length && toFilterArray(filters.domainId).length > 0);
    let countryKind = 'network';
    if (countryOn) {
      if (countryScope) {
        countryKind = app.length ? 'country_app' : (web.length || scopeHasWeb) ? 'country_site' : 'country_app';
      } else if (wantCountryApp) {
        countryKind = 'country_app';
      } else {
        countryKind = (web.length || toFilterArray(filters.domain).length || toFilterArray(filters.site).length) ? 'country_site' : 'country_net';
      }
    }
    // An Hour report is only answerable from the stored hourly data, so it is built from it in the network's own zone too.
    const ctx = await prepareTimezoneView(req, res, 'reporting', {
      startDate: filters.startDate,
      endDate: filters.endDate,
      hourly: hourMode && supported,
      coverageKind: countryKind,
      // A country the hourly data can answer is not a reason to leave the timezone view.
      ...(countryOn ? { bailOnFilters: ['domainName'] } : {}),
    });
    if (!ctx) return false;
    if (!supported) {
      markTimezoneNotApplied(res, { tz: ctx.tz, srcTz: ctx.srcTz, reason: 'unsupported_report' });
      return false;
    }
    const { hv, clientId, tz, srcTz, hourlyStart, endDate } = ctx;
    const perDay = dims.includes('date') || !dims.length;
    const networkOnly = !web.length && !app.length && !toFilterArray(filters.domain).length
      && !toFilterArray(filters.site).length && !toFilterArray(filters.domainId).length && !ctx.isScoped;

    let hourlyRows;
    let hourlyTrend;
    if (hourMode) {
      // Same slice the other shapes would read (network totals, a filter, or a domain user's assignment), per local hour.
      const wantApp = app.length > 0 || !web.length && (toFilterArray(filters.domainId).length > 0 || (ctx.isScoped && !ctx.scope.domains.length && !ctx.scope.sites.length && ctx.scope.apps.length > 0));
      let kind = 'network';
      let filter = null;
      if (ctx.isScoped || !networkOnly) {
        kind = wantApp ? 'app' : 'inventory';
        if (ctx.isScoped) {
          filter = kind === 'app'
            ? { apps: ctx.scope.apps }
            : { domains: ctx.scope.domains, sites: ctx.scope.sites, scoped: true, webOr: Boolean(ctx.scope.webInventoryOr) };
          if (kind === 'inventory' && !ctx.scope.domains.length && !ctx.scope.sites.length) filter = { domains: ['__none__'], scoped: true };
        } else {
          filter = {
            domains: toFilterArray(filters.domain), sites: toFilterArray(filters.site), apps: toFilterArray(filters.domainId), exactApps: true,
          };
        }
      }
      const base = { clientId, startDate: hourlyStart, endDate, tz, srcTz, kind, filter };
      const [hours, trend] = await Promise.all([
        hv.hourlyByHour({ ...base, perDay: dims.includes('date'), byItem: web.length > 0 || app.length > 0, limit: maxRows }),
        hv.hourlyTrend(base),
      ]);
      hourlyTrend = trend;
      // Domain without a site column: one row per domain, not per site.
      const domainOnly = kind === 'inventory' && web.length > 0 && !web.includes('site_name') && !web.includes('url_name');
      const merged = domainOnly
        ? [...hours.reduce((m, h) => {
          const key = `${h.date}|${h.hour}|${h.dimA}`;
          const g = m.get(key) || { ...h, dimB: '', revenue: 0, impressions: 0, clicks: 0 };
          g.revenue += h.revenue; g.impressions += h.impressions; g.clicks += h.clicks;
          return m.set(key, g);
        }, new Map()).values()].sort((x, y) => (x.date || '').localeCompare(y.date || '') || x.hour - y.hour || y.revenue - x.revenue)
        : hours;
      hourlyRows = merged.map((h) => {
        const item = kind === 'app' ? { appId: h.dimB } : { domain: h.dimA, site: h.dimB };
        const row = hv.rowFor({ date: h.date || '', revenue: h.revenue, impressions: h.impressions, clicks: h.clicks, ...(web.length || app.length ? item : {}) });
        row.hour = h.hour;
        row.dimensions = { ...(h.date ? { date: h.date } : {}), hour: String(h.hour) };
        return row;
      });
    } else if (countryOn) {
      const siteCol = web.includes('site_name') || web.includes('url_name');
      // Admin: one slice with the report's filters. Domain user: their assigned sites and/or apps; with no domain/site
      // or app column both slices are added together (access to either grants the revenue).
      const slices = [];
      if (ctx.isScoped) {
        const sc = ctx.scope;
        const webScope = sc.domains.length > 0 || sc.sites.length > 0;
        if ((app.length || !web.length) && sc.apps.length) {
          slices.push({ kind: 'country_app', filter: { apps: sc.apps, scoped: true } });
        }
        if ((web.length || !app.length) && webScope) {
          slices.push({ kind: 'country_site', filter: { domains: sc.domains, sites: sc.sites, scoped: true, webOr: Boolean(sc.webInventoryOr) } });
        }
      } else {
        slices.push({
          kind: countryKind,
          filter: { domains: toFilterArray(filters.domain), sites: toFilterArray(filters.site), apps: toFilterArray(filters.domainId) },
        });
      }
      const common = { clientId, startDate: hourlyStart, endDate, tz, srcTz, countries: countryNames };
      const pulled = await Promise.all(slices.map(async ({ kind, filter }) => {
        const [rows, trend] = await Promise.all([
          hv.hourlyCountry({
            ...common, kind, filter, perDay, byCountry: countryDims.length > 0, byDomain: kind === 'country_site' && web.length > 0,
            bySite: kind === 'country_site' && siteCol, byApp: kind === 'country_app' && app.length > 0, limit: maxRows,
          }),
          hv.hourlyCountry({ ...common, kind, filter, perDay: true, byCountry: false }),
        ]);
        return { kind, rows, trend };
      }));
      const countryRows = [];
      const rowIndex = new Map();
      const trendByDate = new Map();
      for (const { kind, rows: part, trend } of pulled) {
        for (const r of part) {
          const key = `${r.date}|${r.country}|${r.domain}|${r.item}|${kind === 'country_app' ? 'a' : 'w'}`;
          // Without an item column the two slices describe the same country/day, so they add up.
          const mergeKey = (web.length || app.length) ? key : `${r.date}|${r.country}`;
          const cur = rowIndex.get(mergeKey);
          if (cur) {
            cur.revenue += r.revenue; cur.impressions += r.impressions; cur.clicks += r.clicks;
          } else {
            const copy = { ...r, kind };
            rowIndex.set(mergeKey, copy);
            countryRows.push(copy);
          }
        }
        for (const d of trend) {
          const cur = trendByDate.get(d.date) || { date: d.date, revenue: 0, impressions: 0, clicks: 0 };
          cur.revenue += d.revenue; cur.impressions += d.impressions; cur.clicks += d.clicks;
          trendByDate.set(d.date, cur);
        }
      }
      countryRows.sort((x, y) => (x.date || '').localeCompare(y.date || '') || y.revenue - x.revenue);
      hourlyTrend = [...trendByDate.values()].sort((x, y) => x.date.localeCompare(y.date)).map((d) => ({
        date: d.date, earning: +d.revenue.toFixed(2), impressions: Math.round(d.impressions), clicks: Math.round(d.clicks),
      }));
      // Only a country filter (no Country column): label the rows with the filtered country, as the normal report does.
      const filterLabel = !countryDims.length && countryNames.length ? countryNames.join(', ') : '';
      hourlyRows = countryRows.map((r) => {
        const item = r.kind === 'country_app'
          ? { appId: r.item }
          : { domain: r.domain, site: siteCol ? r.item : '' };
        const row = hv.rowFor({ date: r.date || '', revenue: r.revenue, impressions: r.impressions, clicks: r.clicks, ...(web.length || app.length ? item : {}) });
        const country = r.country || filterLabel;
        if (country) {
          row.country = country;
          row.COUNTRY_NAME = country;
          row.dimensions = { ...(r.date ? { date: r.date } : {}), country_name: country };
        }
        return row;
      });
    } else if (networkOnly) {
      // Date only: the network totals per local day (or one total when there is no date column).
      const t = await hv.hourlyTrend({ clientId, startDate: hourlyStart, endDate, tz, srcTz, kind: 'network' });
      hourlyTrend = t;
      hourlyRows = perDay
        ? t.map((d) => hv.rowFor({ date: d.date, revenue: d.earning, impressions: d.impressions, clicks: d.clicks }))
        : [hv.rowFor({
          date: null,
          revenue: t.reduce((a, d) => a + d.earning, 0),
          impressions: t.reduce((a, d) => a + d.impressions, 0),
          clicks: t.reduce((a, d) => a + d.clicks, 0),
        })];
    } else {
      const wantApp = app.length > 0 || (!web.length && toFilterArray(filters.domainId).length > 0);
      const kind = wantApp ? 'app' : 'inventory';
      let filter;
      if (ctx.isScoped) {
        // Domain user: their assigned sites and apps, as the normal report adds them together (access to either grants
        // the revenue). A site/domain column wants the site hours, an app column the app hours, neither wants both.
        const sc = ctx.scope;
        const slices = [];
        if ((web.length || !app.length) && (sc.domains.length || sc.sites.length)) {
          slices.push({ kind: 'inventory', filter: { domains: sc.domains, sites: sc.sites, scoped: true, webOr: Boolean(sc.webInventoryOr) } });
        }
        if ((app.length || !web.length) && sc.apps.length) slices.push({ kind: 'app', filter: { apps: sc.apps } });
        const pulled = await Promise.all(slices.map(async (s) => {
          const base = { clientId, startDate: hourlyStart, endDate, tz, srcTz, kind: s.kind, filter: s.filter };
          const [rows, trend] = await Promise.all([hv.hourlyRows({ ...base, perDay, limit: maxRows }), hv.hourlyTrend(base)]);
          return { rows, trend };
        }));
        const byDate = new Map();
        for (const { trend } of pulled) {
          for (const d of trend) {
            const cur = byDate.get(d.date) || { date: d.date, earning: 0, impressions: 0, clicks: 0 };
            cur.earning = +(cur.earning + d.earning).toFixed(2);
            cur.impressions += d.impressions;
            cur.clicks += d.clicks;
            byDate.set(d.date, cur);
          }
        }
        hourlyTrend = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
        hourlyRows = pulled.flatMap((p) => p.rows)
          .sort((a, b) => (a.date || '').localeCompare(b.date || '') || b.revenue - a.revenue)
          .slice(0, maxRows);
      } else {
        filter = {
          domains: toFilterArray(filters.domain), sites: toFilterArray(filters.site), apps: toFilterArray(filters.domainId), exactApps: true,
        };
        const base = { clientId, startDate: hourlyStart, endDate, tz, srcTz, kind, filter };
        [hourlyRows, hourlyTrend] = await Promise.all([
          hv.hourlyRows({ ...base, perDay, limit: maxRows }),
          hv.hourlyTrend(base),
        ]);
      }
    }

    let legacy = null;
    // Days before the hourly data starts have no hours to show, so an Hour report covers the hourly days only.
    if (ctx.mixed && !hourMode) {
      legacy = await ctx.capture(handleDetailedReport, { allRows: 'true' });
      if (!legacy?.summary) return false;
    }
    const currency = legacy?.summary?.currency || process.env.GAM_CURRENCY || 'USD';
    const rows = [...(legacy?.rows || []), ...hourlyRows].slice(0, maxRows);
    const trend = [...(legacy?.trend || []).map((t) => ({ ...t })), ...hourlyTrend];
    const hourlyRevenue = hourlyTrend.reduce((a, d) => a + d.earning, 0);
    const totalRevenue = +((Number(legacy?.summary?.totalRevenue) || 0) + hourlyRevenue).toFixed(2);
    const keys = new Set();
    for (const r of rows) {
      const domain = String(r.domainName || r.domain || r.gamDomain || '').trim().toLowerCase();
      const appId = String(r.appId || r.appPackage || '').trim().toLowerCase();
      if (domain) keys.add(`web:${domain}`);
      if (appId) keys.add(`app:${appId}`);
    }
    const summary = { totalRevenue, totalDomains: Math.max(keys.size, Number(legacy?.summary?.totalDomains) || 0), offeredRecords: rows.length, currency };
    const body = { summary, trend, isMock: false, status: 'ready', timezone: ctx.meta({ reportShape: 'hourly' }) };
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    if (wantAllRows) {
      res.json(applyVisibility({ ...body, rows, pagination: { totalRows: rows.length, allRows: true } }, req.user));
    } else {
      const { rows: pageRows, pagination } = paginateRows(rows, { ...paginationOpts, limit: Math.min(paginationOpts.limit || 50, maxRows) });
      res.json(applyVisibility({ ...body, rows: pageRows, pagination: { ...pagination, totalRows: rows.length, truncated: rows.length >= maxRows } }, req.user));
    }
    return true;
  } catch (err) {
    logger.warn(`Timezone reporting failed, using network timezone: ${err.message}`);
    return false;
  }
}

/**
 * Domain User page in another timezone: each domain/site/app added up over the selected local days.
 * Returns true when the response was sent.
 */
async function tryTimezoneDomainUser(req, res, { wantAllRows, paginationOpts, search }) {
  try {
    const ctx = await prepareTimezoneView(req, res, 'domain-user', { bailOnFilters: [] });
    if (!ctx || !ctx.isScoped) return false;
    const { hv, clientId, tz, srcTz, hourlyStart, endDate } = ctx;
    const { rootDomainFromHost } = require('../utils/adUnit');
    const base = { clientId, startDate: hourlyStart, endDate, tz, srcTz, perDay: false, limit: 5000 };
    const sc = ctx.scope;
    const hasWeb = sc.domains.length || sc.sites.length;
    const [webRows, appRows] = await Promise.all([
      hasWeb
        ? hv.hourlyRows({ ...base, kind: 'inventory', filter: { domains: sc.domains, sites: sc.sites, scoped: true, webOr: Boolean(sc.webInventoryOr) } })
        : [],
      sc.apps.length ? hv.hourlyRows({ ...base, kind: 'app', filter: { apps: sc.apps } }) : [],
    ]);
    const shape = (r) => ({
      appId: r.appId || '',
      domainName: (r.siteName && rootDomainFromHost(r.siteName)) || r.domainName || '—',
      siteName: r.siteName || '—',
      siteUrl: r.siteName || '',
      revenue: r.revenue,
      impression: r.impression,
      fillRate: 0,
      ctr: r.ctr,
    });
    let aggregated = [...webRows, ...appRows].map(shape);

    if (ctx.mixed) {
      const legacy = await ctx.capture(handleDomainUserReport, { allRows: 'true' });
      if (!legacy?.rows) return false;
      const merged = new Map();
      for (const r of [...legacy.rows, ...aggregated]) {
        const key = `${r.appId || ''}|${r.domainName || ''}|${r.siteUrl || r.siteName || ''}`;
        const cur = merged.get(key);
        if (cur) {
          cur.revenue = +(cur.revenue + (Number(r.revenue) || 0)).toFixed(2);
          cur.impression += Number(r.impression) || 0;
        } else {
          merged.set(key, { ...r });
        }
      }
      aggregated = [...merged.values()];
    }
    const currency = process.env.GAM_CURRENCY || null;
    aggregated.sort((a, b) => (Number(b.revenue) || 0) - (Number(a.revenue) || 0));
    const shown = wantAllRows ? aggregated : filterDomainUserRows(aggregated, search);
    const stats = summarizeDomainUserRows(shown);
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    const timezone = ctx.meta();
    if (wantAllRows) {
      res.json(applyVisibility({
        summary: { ...stats, currency }, rows: shown, isMock: false, timezone, pagination: { totalRows: shown.length, allRows: true },
      }, req.user, { domainUserView: true }));
    } else {
      const { rows: pageRows, pagination } = paginateRows(shown, paginationOpts);
      res.json(applyVisibility({
        summary: { ...stats, currency }, rows: pageRows, isMock: false, timezone, pagination,
      }, req.user, { domainUserView: true }));
    }
    return true;
  } catch (err) {
    logger.warn(`Timezone domain-user report failed, using network timezone: ${err.message}`);
    return false;
  }
}

async function handleDashboardOverview(req, res) {
  if (await tryTimezoneView(req, res, 'overview', handleDashboardOverview)) return;
  if (!canAccessPage(req.user, 'dashboard')) {
    return res.status(403).json({ error: 'You do not have permission to access the dashboard.' });
  }
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate');

  const today = todayInTZ();
  const startDate = req.query.startDate || today;
  const endDate = req.query.endDate || today;
  const { country, domainId, domainName, domain, site } = req.query;
  const filters = applyDateRestrictionToFilters(
    { startDate, endDate, country, domainId, domainName, domain, site },
    req.user
  );
  const currency = process.env.GAM_CURRENCY || null;
  const isScopedUser = req.user?.role !== 'admin';
  const scopeRows = (rows) => applyProgrammaticVisibility({ rows }, req.user, { overviewOnly: true }).rows || [];
  const invFilterActive = hasInventoryFilters(filters);
  const inventoryFilters = invFilterActive ? filters : {};

  if (isMockClient()) {
    if (!isScopedUser && !invFilterActive) {
      const { rows } = mockProgrammatic(filters);
      const summary = deriveProgrammaticOverviewSummary(scopeRows(rows), 'USD', true);
      return res.json(applyOverviewVisibility({ summary, isMock: true, currency: 'USD' }, req.user));
    }
    const base = mockDetailed(filters);
    if (invFilterActive) {
      const scoped = prepareScopedReportRows(base.rows, inventoryFilters, req.user);
      const trend = trendFromRows(scoped);
      const summary = deriveDashboardSummary(scoped, trend, 'USD', true);
      return res.json(applyOverviewVisibility({ summary, isMock: true, currency: 'USD' }, req.user));
    }
    const prepared = isScopedUser
      ? prepareScopedOverviewRows(base.rows, req.user)
      : enrichRowsForInventoryScope(base.rows);
    const trend = trendFromRows(prepared);
    const summary = deriveDashboardSummary(prepared, trend, 'USD', true);
    return res.json(applyOverviewVisibility({ summary, isMock: true, currency: 'USD' }, req.user));
  }

  // Always: memory → Redis → Postgres (present/past for this query) → GAM
  if (isScopedUser && !userHasAssignedInventory(req.user)) {
    const summary = deriveScopedOverviewSummary([], currency, false);
    return res.json(applyOverviewVisibility({ summary, isMock: false, currency }, req.user));
  }

  try {
    const token = await getToken();

    // Admin / domain-user overview: same fast SQL SUM path (rollups).
    // Domain users pass assigned inventory opts so KPIs stay tenant-scoped without loading grain rows.
    {
      const svc = getSyncSvc();
      if (svc?.fetchLeanOverviewTotalsFromDB) {
        try {
          const t0 = Date.now();
          let overviewOpts = {};
          if (isScopedUser && userHasAssignedInventory(req.user)) {
            const scoped = resolveScopedSqlInventoryOpts(
              req.user,
              invFilterActive ? filters : {}
            );
            overviewOpts = {
              domains: scoped.domains,
              sites: scoped.sites,
              apps: scoped.apps,
              adUnitNames: dedupeScopedAdUnits(scoped),
              webInventoryOr: scoped.webInventoryOr,
              skipAdUnitLike: scoped.skipAdUnitLike,
            };
          } else if (invFilterActive) {
            overviewOpts = {
              domains: toFilterArray(filters.domain),
              sites: toFilterArray(filters.site),
              apps: toFilterArray(filters.domainId),
              adUnitNames: toFilterArray(filters.domainName),
              webInventoryOr: false,
              skipAdUnitLike: true,
            };
          }
          const totals = await svc.fetchLeanOverviewTotalsFromDB(
            filters.startDate,
            filters.endDate,
            overviewOpts
          );
          if (totals) {
            const impressions = totals.impressions || 0;
            const revenue = totals.revenue || 0;
            const ecpm = impressions > 0 ? +((revenue / impressions) * 1000).toFixed(2) : 0;
            let coverage = null;
            if (!invFilterActive && typeof svc.getRangeCoverage === 'function') {
              try {
                coverage = await svc.getRangeCoverage(filters.startDate, filters.endDate);
              } catch (_) { /* ignore */ }
            }
            const summary = {
              totalEarning: revenue,
              totalEarningChange: 0,
              selectRange: revenue,
              selectRangeChange: 0,
              last7Days: revenue,
              last7DaysChange: 0,
              pageViews: impressions,
              pageViewsChange: 0,
              impressions,
              impressionsChange: 0,
              clicks: 0,
              clicksChange: 0,
              revenue,
              revenueChange: 0,
              ecpm,
              ecpmChange: 0,
              viewability: totals.viewability || 0,
              viewabilityChange: 0,
              currency,
            };
            logger.info(
              `Overview from PostgreSQL ${totals.source || 'aggregates'} (${totals.rowCount} rows summed)`
              + ` ${filters.startDate}..${filters.endDate} revenue=${revenue} impressions=${impressions}`
              + (isScopedUser ? ` user=${req.user.username}` : '')
              + (coverage ? ` coverage=${coverage.coveredDays}/${coverage.totalDays}` : '')
              + ` in ${Date.now() - t0}ms`
            );
            return res.json(applyOverviewVisibility({
              summary,
              isMock: false,
              currency,
              coverage,
              status: coverage && !coverage.complete ? 'partial' : 'ready',
            }, req.user));
          }
          // Filtered overview with no SQL hit → zeros immediately (do not wait on live GAM).
          if (invFilterActive) {
            logger.info(
              `Overview filtered SQL miss ${filters.startDate}..${filters.endDate}`
              + ` — empty KPIs (no GAM wait) in ${Date.now() - t0}ms`
            );
            const summary = deriveScopedOverviewSummary([], currency, false);
            return res.json(applyOverviewVisibility({ summary, isMock: false, currency }, req.user));
          }
        } catch (aggErr) {
          logger.warn('Overview SQL aggregate failed, falling through:', aggErr.message);
        }
      }
    }

    // Legacy fallback only if SQL totals miss — avoid for domain users when possible.
    if (isScopedUser && userHasAssignedInventory(req.user)) {
      const svc = getSyncSvc();
      if (typeof svc?.fetchLeanDashboardBundleFromDB === 'function') {
        try {
          const t0 = Date.now();
          const scoped = resolveScopedSqlInventoryOpts(
            req.user,
            invFilterActive ? filters : {}
          );
          const compat = await fetchLeanDashboardBundleCompatible(
            svc,
            filters.startDate,
            filters.endDate,
            {
              domains: scoped.domains,
              sites: scoped.sites,
              apps: scoped.apps,
              adUnitNames: dedupeScopedAdUnits(scoped),
              webInventoryOr: scoped.webInventoryOr,
              skipAdUnitLike: scoped.skipAdUnitLike,
              currency,
              tableLimit: 50,
              selectedDomains: scoped.domains,
            }
          );
          if (compat?.bundle?.summary) {
            const b = compat.bundle.summary;
            const impressions = Math.round(Number(b.impressions) || 0);
            const revenue = +Number(b.revenue || 0).toFixed(2);
            const ecpm = impressions > 0
              ? +((revenue / impressions) * 1000).toFixed(2)
              : (Number(b.ecpm) || 0);
            const summary = {
              totalEarning: revenue,
              totalEarningChange: 0,
              selectRange: revenue,
              selectRangeChange: 0,
              last7Days: revenue,
              last7DaysChange: 0,
              pageViews: impressions,
              pageViewsChange: 0,
              impressions,
              impressionsChange: 0,
              clicks: 0,
              clicksChange: 0,
              revenue,
              revenueChange: 0,
              ecpm,
              ecpmChange: 0,
              viewability: Number(b.viewability) || 0,
              viewabilityChange: 0,
              currency: currency || b.currency,
            };
            logger.info(
              `Overview scoped lean SQL user=${req.user.username}`
              + ` source=${compat.bundle.source || 'lean'}`
              + ` revenue=${revenue} impressions=${impressions}`
              + ` range=${filters.startDate}..${filters.endDate}`
              + ` in ${Date.now() - t0}ms`
            );
            return res.json(applyOverviewVisibility({ summary, isMock: false, currency }, req.user));
          }
        } catch (scopedErr) {
          logger.warn('Overview scoped lean SQL failed, falling through:', scopedErr.message);
        }
      }
    }

    const loaded = await loadReportRowsCacheAside(filters, token, {
      cachePrefix: 'report_overview_v4',
      fastMode: true,
      persistOnGam: true,
      enqueueSyncOnMiss: true,
      asyncOnMiss: true,
      allowLiveGam: false,
      logLabel: 'Overview',
    });
    const rawRows = loaded.rows || [];
    const prepared = invFilterActive
      ? prepareScopedReportRows(rawRows, inventoryFilters, req.user)
      : (isScopedUser
        ? prepareScopedOverviewRows(rawRows, req.user)
        : enrichRowsForInventoryScope(rawRows));
    const trend = trendFromRows(prepared);
    const summary = deriveDashboardSummary(prepared, trend, currency, false);
    if (isScopedUser || invFilterActive) {
      logger.info(
        `Overview user=${req.user.username}${invFilterActive ? ' filtered' : ''}`
        + ` raw=${rawRows.length} prepared=${prepared.length}`
        + ` revenue=${summary.revenue} impressions=${summary.impressions}`
        + ` range=${filters.startDate}..${filters.endDate}`
      );
    }
    const body = applyOverviewVisibility({ summary, isMock: false, currency }, req.user);
    if (loaded.status === 'building' || loaded.source === 'building') {
      body.status = 'building';
      body.coverage = loaded.coverage || null;
    }
    return res.json(body);
  } catch (err) {
    logger.error('Dashboard overview error:', err.message);
    if (/timeout exceeded when trying to connect|Connection terminated|too many clients/i.test(err.message || '')) {
      return res.status(503).json({
        error: 'Database is busy. Please retry in a moment.',
        code: 'PG_POOL_BUSY',
        isMock: false,
      });
    }
    const { classifyGoogleAuthError } = require('../utils/googleAuthErrors');
    const classified = classifyGoogleAuthError(err);
    if (classified) return res.status(classified.status).json(classified);
    res.status(500).json({ error: err.message, isMock: false });
  }
}

// GET|POST /api/reports/dashboard — summary cards + detailed rows + daily trend (realtime)
async function handleDashboard(req, res) {
  if (await tryTimezoneView(req, res, 'dashboard', handleDashboard)) return;
  const forDomainUser = req.query.for === 'domain-user';
  const canDashboard = canAccessPage(req.user, 'dashboard');
  const canDomainUser = canAccessPage(req.user, 'domain-user');
  if (!canDashboard && !(forDomainUser && canDomainUser)) {
    return res.status(403).json({
      error: forDomainUser
        ? 'You do not have permission to access domain user reports.'
        : 'You do not have permission to access the dashboard.',
    });
  }
  const today = todayInTZ();
  const startDate = req.query.startDate || today;
  const endDate = req.query.endDate || today;
  const { country, domainId, domainName, domain, site, cursor, limit, sortColumn, sortDir } = req.query;
  const filters = applyDateRestrictionToFilters(
    { startDate, endDate, country, domainId, domainName, domain, site },
    req.user
  );
  const paginationOpts = parsePaginationQuery({ cursor, limit, sortColumn, sortDir });

  const wantAllRows = false; // Never return full grain dumps — freezes browsers on wide date ranges.

  const visibilityOpts = forDomainUser ? { domainUserView: true } : {};
  const isScopedChild = req.user?.role !== 'admin' && userHasAssignedInventory(req.user);

  // Builds the per-user scoped response from a full (unscoped) rows set.
  const buildScoped = (allRows, currency, isMock) => {
    const rows = prepareScopedReportRows(allRows, filters, req.user);
    if (isScopedChild && hasInventoryFilters(filters)) {
      logger.info(
        `Dashboard scoped filtered user=${req.user.username}`
        + ` raw=${allRows.length} prepared=${rows.length}`
        + ` sites=${toFilterArray(filters.site).length}`
        + ` revenue=${rows.reduce((a, r) => a + (Number(r.revenue) || 0), 0).toFixed(2)}`
      );
    }
    const trend = trendFromRows(rows);
    const summary = deriveDashboardSummary(rows, trend, currency, isMock);
    const charts = buildDashboardChartsFromRows(rows);
    // Cap payload even if a client still sends allRows.
    const capped = rows.length > MAX_DASHBOARD_CLIENT_ROWS
      ? rows.slice(0, MAX_DASHBOARD_CLIENT_ROWS)
      : rows;
    const emptyCompat = hasInventoryFilters(filters)
      && !capped.length
      && !(Number(summary?.impressions) > 0 || Number(summary?.revenue) > 0);
    const warningFields = emptyCompat
      ? {
        reportWarning: 'incompatible',
        reportWarningSkipped: inventoryFilterFamilyLabels(filters),
        reportWarningUsed: [],
        reportWarningUsedIds: [],
        reportWarningUsedMetricIds: [],
      }
      : {
        reportWarning: null,
        reportWarningSkipped: [],
        reportWarningUsed: [],
        reportWarningUsedIds: [],
        reportWarningUsedMetricIds: [],
      };
    if (wantAllRows && rows.length <= MAX_DASHBOARD_CLIENT_ROWS) {
      return applyVisibility({
        summary,
        rows: capped,
        trend,
        charts,
        isMock,
        pagination: { totalRows: rows.length, allRows: true, truncated: false },
        ...warningFields,
      }, req.user, visibilityOpts);
    }
    const { rows: pageRows, pagination } = paginateRows(capped, {
      ...paginationOpts,
      limit: Math.min(paginationOpts.limit || 50, MAX_DASHBOARD_CLIENT_ROWS),
    });
    return applyVisibility({
      summary,
      rows: pageRows,
      trend,
      charts,
      isMock,
      pagination: {
        ...pagination,
        totalRows: rows.length,
        truncated: rows.length > MAX_DASHBOARD_CLIENT_ROWS,
      },
      ...warningFields,
    }, req.user, visibilityOpts);
  };

  if (isMockClient()) {
    logger.info('Mock mode: returning mock dashboard');
    const base = mockDetailed(filters);
    return res.json(buildScoped(base.rows, 'USD', true));
  }

  const currency = process.env.GAM_CURRENCY || null;

  // Compact response cache (fits Redis 10MB) — warm clicks return in ms.
  const cacheGen = await currentCacheGen();
  const dashRespKey = withTenantCacheKey(`report_dashboard_resp_v29_g${cacheGen}_${userCacheScope(req.user)}${forDomainUser ? 'd' : ''}_${filterCacheKey({
    startDate: filters.startDate,
    endDate: filters.endDate,
    country: filters.country,
    domain: filters.domain,
    site: filters.site,
    domainName: filters.domainName,
    domainId: filters.domainId,
  })}`);
  try {
    const hit = cache.get(dashRespKey);
    if (hit?.summary) {
      logger.info(
        `Dashboard from memory response cache ${filters.startDate}..${filters.endDate}`
        + ` revenue=${hit.summary?.revenue ?? hit.summary?.selectRange ?? '?'} rows=${hit.rows?.length ?? 0}`
      );
      return res.json(hit);
    }
    const r = getRedis();
    if (r?.redisGet) {
      const rHit = await r.redisGet(dashRespKey);
      if (rHit?.summary) {
        cache.set(dashRespKey, rHit, REPORT_CACHE_TTL);
        logger.info(
          `Dashboard from Redis response cache ${filters.startDate}..${filters.endDate}`
          + ` revenue=${rHit.summary?.revenue ?? rHit.summary?.selectRange ?? '?'} rows=${rHit.rows?.length ?? 0}`
        );
        return res.json(rHit);
      }
    }
  } catch (_) { /* ignore cache errors */ }

  // Fast path: rollups / SQL aggregates + capped table — avoids loading 100k–700k grain rows.
  try {
    const svc = require('./gamSyncService');
    if (typeof svc.fetchLeanDashboardBundleFromDB === 'function') {
      const t0 = Date.now();
      let domains = toFilterArray(filters.domain);
      let sites = toFilterArray(filters.site);
      let apps = toFilterArray(filters.domainId);
      let webInventoryOr = false;
      // GAM Domain ∩ Site: exact inv_domain / inv_site match (no LIKE '%domain%').
      let skipAdUnitLike = true;
      let dashAdUnitNames = toFilterArray(filters.domainName);
      // Scoped children must never see network-wide SQL aggregates.
      if (isScopedChild) {
        const scoped = resolveScopedSqlInventoryOpts(req.user, filters);
        domains = scoped.domains;
        sites = scoped.sites;
        apps = scoped.apps;
        // Assigned ad units bound the query (empty request → all assigned units).
        dashAdUnitNames = dedupeScopedAdUnits(scoped) || dashAdUnitNames;
        webInventoryOr = !!scoped.webInventoryOr;
        skipAdUnitLike = scoped.skipAdUnitLike !== false;
      }
      const compat = await fetchLeanDashboardBundleCompatible(svc, filters.startDate, filters.endDate, {
        domains,
        sites,
        adUnitNames: dashAdUnitNames,
        apps,
        countryNames: toFilterArray(filters.country).map((c) => String(c)),
        currency,
        tableLimit: MAX_DASHBOARD_CLIENT_ROWS,
        selectedDomains: domains,
        webInventoryOr,
        skipAdUnitLike,
      });
      if (compat?.bundle) {
        const bundle = compat.bundle;
        // SQL already applied inventory scope — skip heavy catalog re-filter (that made domain users slower than admin).
        const rowFilters = bundle.source === 'compat-union'
          ? { ...filters, domain: [], site: [], domainName: [], domainId: [] }
          : {
            ...filters,
            domain: compat.usedOpts?.domains ?? filters.domain,
            site: compat.usedOpts?.sites ?? filters.site,
            domainName: compat.usedOpts?.adUnitNames ?? filters.domainName,
            domainId: compat.usedOpts?.apps ?? filters.domainId,
          };
        // SQL already applied inventory filters — normalize only (do not re-filter).
        // Re-filtering via catalog hosts often wiped domain labels / collapsed table rows.
        const sqlApplied = new Set([
          'rollup',
          'rollup+inventory-core-table',
          'inventory-rollup',
          'reporting-rollup',
          'reporting-rollup+inventory-core',
          'compat-union',
          'lean',
          'grain-app',
          'grain-site',
          'grain-inventory-core',
          'reporting-inventory-core',
          'grain',
          'site-merge',
        ]);
        // SQL filters are best-effort. Scoped children must always be clipped to
        // assigned App IDs / sites — otherwise rollup/compat-union leaks other apps.
        const scopedRows = rowsForReportBundle(bundle.rows, rowFilters, req.user, {
          sqlTrusted: sqlApplied.has(bundle.source),
        });
        const scopedSummary = (req.user?.role !== 'admin' && userHasAssignedInventory(req.user))
          ? summaryForScopedRows(scopedRows, currency, bundle.summary || {})
          : { ...bundle.summary, currency: currency || bundle.summary?.currency };
        logger.info(
          `Dashboard ${bundle.source === 'rollup' ? 'rollup' : (bundle.source || 'lean SQL')} bundle ${filters.startDate}..${filters.endDate}`
          + ` grain≈${bundle.grainCount} table=${scopedRows.length}`
          + ` revenue=${scopedSummary?.revenue ?? scopedSummary?.selectRange ?? '?'}`
          + (isScopedChild ? ` user=${req.user.username}` : '')
          + (compat.skipped?.length ? ` compatSkipped=[${compat.skipped.join(', ')}]` : '')
          + ` in ${Date.now() - t0}ms`
        );
        const warningFields = compat.skipped?.length
          ? {
            reportWarning: 'partial',
            reportWarningSkipped: compat.skipped,
            reportWarningUsed: inventoryFilterFamilyLabels(filters)
              .filter((l) => !compat.skipped.includes(l)),
            reportWarningUsedIds: [],
            reportWarningUsedMetricIds: [],
          }
          : {
            reportWarning: null,
            reportWarningSkipped: [],
            reportWarningUsed: [],
            reportWarningUsedIds: [],
            reportWarningUsedMetricIds: [],
          };
        const payload = applyVisibility({
          summary: scopedSummary,
          rows: scopedRows,
          trend: bundle.trend,
          charts: bundle.charts,
          isMock: false,
          pagination: bundle.pagination,
          ...warningFields,
        }, req.user, visibilityOpts);
        cache.set(dashRespKey, payload, REPORT_CACHE_TTL);
        try {
          const r = getRedis();
          if (r?.redisSet) await r.redisSet(dashRespKey, payload, r.TTL?.REPORT || REPORT_CACHE_TTL);
        } catch (_) { /* ignore */ }
        return res.json(payload);
      }
      // Scoped children: same speed as admin — never block on GAM when rollup SQL misses.
      // Enqueue backfill in the background; return empty KPIs immediately.
      if (isScopedChild) {
        logger.info(
          `Dashboard scoped SQL miss ${filters.startDate}..${filters.endDate}`
          + ` user=${req.user.username} — empty response (no GAM wait) in ${Date.now() - t0}ms`
        );
        enqueueRangeSync(filters.startDate, filters.endDate).catch(() => {});
        const empty = applyVisibility({
          summary: {
            impressions: 0,
            revenue: 0,
            ecpm: 0,
            viewability: 0,
            currency: currency || 'USD',
          },
          rows: [],
          trend: [],
          charts: { revenue: [], device: [], country: [], performance: [] },
          isMock: false,
          pagination: { totalRows: 0, truncated: false },
        }, req.user, visibilityOpts);
        cache.set(dashRespKey, empty, Math.min(60, REPORT_CACHE_TTL));
        return res.json(empty);
      }
      // Any inventory filter with no SQL match → instant empty banner (never live GAM).
      // Live GAM on empty Site∩Domain∩App combos can take minutes and starve the DB pool
      // (which previously caused false session logouts).
      if (hasInventoryFilters({
        domain: domains,
        site: sites,
        domainName: toFilterArray(filters.domainName),
        domainId: apps,
      })) {
        logger.info(
          `Dashboard filtered SQL miss ${filters.startDate}..${filters.endDate}`
          + ` — empty incompatible response (no GAM wait) in ${Date.now() - t0}ms`
        );
        const empty = applyVisibility(
          emptyDashboardCompatPayload(filters, currency),
          req.user,
          visibilityOpts
        );
        cache.set(dashRespKey, empty, Math.min(60, REPORT_CACHE_TTL));
        return res.json(empty);
      }
      // Unfiltered SQL miss: enqueue sync and return empty immediately (no live GAM).
      logger.info(
        `Dashboard SQL miss ${filters.startDate}..${filters.endDate}`
        + ` — returning empty (no GAM wait) in ${Date.now() - t0}ms`
      );
      enqueueRangeSync(filters.startDate, filters.endDate).catch(() => {});
      const empty = applyVisibility({
        summary: {
          impressions: 0,
          revenue: 0,
          ecpm: 0,
          viewability: 0,
          currency: currency || 'USD',
        },
        rows: [],
        trend: [],
        charts: { revenue: [], device: [], country: [], performance: [] },
        isMock: false,
        pagination: { totalRows: 0, truncated: false },
        status: 'building',
        reportWarning: 'partial',
        reportWarningSkipped: ['Warehouse data still loading for this date range'],
      }, req.user, visibilityOpts);
      cache.set(dashRespKey, empty, Math.min(60, REPORT_CACHE_TTL));
      return res.json(empty);
    }
  } catch (bundleErr) {
    logger.warn(`Dashboard lean SQL bundle failed, falling back: ${bundleErr.message}`);
    if (isScopedChild || hasInventoryFilters(filters)) {
      enqueueRangeSync(filters.startDate, filters.endDate).catch(() => {});
      return res.json(applyVisibility(
        hasInventoryFilters(filters)
          ? emptyDashboardCompatPayload(filters, currency)
          : {
            summary: {
              impressions: 0,
              revenue: 0,
              ecpm: 0,
              viewability: 0,
              currency: currency || 'USD',
            },
            rows: [],
            trend: [],
            charts: { revenue: [], device: [], country: [], performance: [] },
            isMock: false,
            pagination: { totalRows: 0, truncated: false },
          },
        req.user,
        visibilityOpts
      ));
    }
  }

  // Final safety: never block the dashboard UI on live GAM.
  enqueueRangeSync(filters.startDate, filters.endDate).catch(() => {});
  return res.json(applyVisibility(
    hasInventoryFilters(filters)
      ? emptyDashboardCompatPayload(filters, currency)
      : {
        summary: {
          impressions: 0,
          revenue: 0,
          ecpm: 0,
          viewability: 0,
          currency: currency || 'USD',
        },
        rows: [],
        trend: [],
        charts: { revenue: [], device: [], country: [], performance: [] },
        isMock: false,
        pagination: { totalRows: 0, truncated: false },
        status: 'building',
        reportWarning: 'partial',
        reportWarningSkipped: ['Warehouse data still loading for this date range'],
      },
    req.user,
    visibilityOpts
  ));
}

// GET|POST /api/reports/domain-user — aggregated domain earnings with cursor pagination
async function handleDomainUserReport(req, res) {
  if (!canAccessPage(req.user, 'domain-user')) {
    return res.status(403).json({ error: 'You do not have permission to access domain user reports.' });
  }

  const today = todayInTZ();
  const startDate = req.query.startDate || today;
  const endDate = req.query.endDate || today;
  const { cursor, limit, sortColumn, sortDir, search } = req.query;
  const filters = applyDateRestrictionToFilters({ startDate, endDate }, req.user);
  const paginationOpts = parsePaginationQuery({ cursor, limit, sortColumn, sortDir });
  // POST JSON sends allRows:true (boolean); GET sends "true" string — accept both.
  const wantAllRows = req.query.allRows === true
    || req.query.allRows === 1
    || req.query.allRows === '1'
    || req.query.allRows === 'true';

  const aggregateForUser = (allRows, siteCtx) => {
    const prepared = req.user?.role === 'admin'
      ? prepareDomainUserRows(allRows, req.user)
      : (userHasAssignedInventory(req.user)
        ? prepareScopedOverviewRows(allRows, req.user)
        : []);
    return aggregateDomainUserRows(prepared, siteCtx);
  };

  const buildResponse = (allRows, currency, isMock, siteCtx = null, preAggregated = null, extra = null) => {
    const full = preAggregated || aggregateForUser(allRows, siteCtx);
    const aggregated = wantAllRows ? full : filterDomainUserRows(full, search);
    const stats = summarizeDomainUserRows(aggregated);
    if (wantAllRows) {
      return applyVisibility({
        summary: { ...stats, currency },
        rows: aggregated,
        isMock,
        pagination: { totalRows: aggregated.length, allRows: true },
        ...(extra || {}),
      }, req.user, { domainUserView: true });
    }
    const { rows: pageRows, pagination } = paginateRows(aggregated, paginationOpts);
    return applyVisibility({
      summary: { ...stats, currency },
      rows: pageRows,
      isMock,
      pagination,
      ...(extra || {}),
    }, req.user, { domainUserView: true });
  };

  if (isMockClient()) {
    const base = mockDetailed(filters);
    return res.json(buildResponse(base.rows, 'USD', true, null));
  }

  // Another timezone selected: each domain, site and app added up over the selected local days.
  if (await tryTimezoneDomainUser(req, res, { wantAllRows, paginationOpts, search })) return;

  const currency = process.env.GAM_CURRENCY || null;

  try {
    // Aggregated, per-user result (before search/paging). Search and paging reuse it, so only the
    // first load of a range pays for raw-row load + catalog enrichment + aggregation.
    const cacheGen = await currentCacheGen();
    const aggKey = withTenantCacheKey(`report_domain_user_agg_v2_g${cacheGen}_${userCacheScope(req.user)}_${filterCacheKey({
      startDate: filters.startDate,
      endDate: filters.endDate,
    })}`);
    const aggHit = cache.get(aggKey);
    if (Array.isArray(aggHit)) {
      return res.json(buildResponse(null, currency, false, null, aggHit));
    }

    // Fast path: group straight from the daily rollups in SQL (seconds). Returns null when it cannot answer exactly
    // (ad-unit grants, or a rollup missing days), and then the raw-row path below runs as before.
    try {
      const isScopedChild = req.user?.role !== 'admin' && userHasAssignedInventory(req.user);
      if (req.user?.role === 'admin' || isScopedChild) {
        const t0 = Date.now();
        const s = isScopedChild ? resolveScopedSqlInventoryOpts(req.user, {}) : null;
        const fromRollup = await require('./gamSyncService').fetchDomainUserRowsFromRollup(
          filters.startDate,
          filters.endDate,
          s
            ? {
              domains: s.domains,
              sites: s.sites,
              apps: s.apps,
              // Units inside an assigned app are already in that app's row.
              adUnitNames: dedupeScopedAdUnits(s) || [],
              webInventoryOr: s.webInventoryOr,
            }
            : { unrestricted: true }
        );
        if (fromRollup && Array.isArray(fromRollup.rows)) {
          const missing = fromRollup.missingDays || [];
          logger.info(
            `Domain user from rollups ${filters.startDate}..${filters.endDate} rows=${fromRollup.rows.length}`
            + (missing.length ? ` missingDays=${missing.join(',')}` : '')
            + ` user=${req.user?.username} in ${Date.now() - t0}ms`
          );
          // Days the warehouse has not synced yet: answer now with the other days, say so, and queue the sync —
          // instead of a minutes-long raw scan that finds nothing for those days either.
          if (missing.length) {
            enqueueRangeSync(filters.startDate, filters.endDate).catch(() => {});
          } else if (fromRollup.rows.length) {
            cache.set(aggKey, fromRollup.rows, 120);
          }
          return res.json(buildResponse(null, currency, false, null, fromRollup.rows, missing.length
            ? {
              reportWarning: 'partial',
              reportWarningSkipped: [`Not synced yet: ${missing.join(', ')}`],
              reportWarningUsed: [],
              reportWarningUsedIds: [],
              reportWarningUsedMetricIds: [],
            }
            : null));
        }
      }
    } catch (rollupErr) {
      logger.warn('Domain user rollup path failed, using raw rows:', rollupErr.message);
    }

    const token = await getToken();
    let catalogPayload = cache.get(catalogCacheKey());
    if (!catalogPayload?.adUnitsByHost || !Object.keys(catalogPayload.adUnitsByHost).length) {
      try {
        catalogPayload = await getFilterCatalog(token, { allowStale: true });
      } catch (catErr) {
        logger.warn('Domain user catalog warmup failed:', catErr.message);
        catalogPayload = catalogPayload || {};
      }
    }
    const siteCtx = buildDomainUserSiteContext(catalogPayload || {});
    const loaded = await loadSharedDetailedReportRows(filters, token, req.user);
    const aggregatedAll = aggregateForUser(loaded.rows, siteCtx);
    // Never cache a partial/building result — it would pin incomplete totals.
    if (loaded.status !== 'building' && aggregatedAll.length) {
      cache.set(aggKey, aggregatedAll, 120);
    }
    return res.json(buildResponse(null, currency, false, siteCtx, aggregatedAll));
  } catch (err) {
    logger.error('Domain user report error:', err.message);
    res.status(500).json({ error: err.message });
  }
}

async function handleFilterCatalog(req, res) {
  if (!canAccessPage(req.user, 'dashboard') && !canAccessPage(req.user, 'reporting')) {
    return res.status(403).json({ error: 'You do not have permission to load filter options.' });
  }
  // Never let the browser reuse another network's catalog after Switch (304 with stale body).
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.set('Pragma', 'no-cache');
  res.set('Vary', 'Authorization');

  // Domain/child users: return granted domain/site/app IDs from user.permissions instantly.
  // Do not wait on the full network GAM/Redis catalog (admin path).
  if (req.user?.role !== 'admin' && userHasAssignedInventory(req.user)) {
    const scope = getUserInventoryScope(req.user);
    const domainRoots = [...(scope?.domains || [])].sort((a, b) => a.localeCompare(b));
    const siteHosts = [...(scope?.sites || [])].sort((a, b) => a.localeCompare(b));
    const appPackages = [...(scope?.appIds || [])]
      .map((v) => String(v || '').trim())
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
    const sitesByDomain = {};
    siteHosts.forEach((host) => {
      const root = rootDomainFromHost(host) || host;
      if (!sitesByDomain[root]) sitesByDomain[root] = [];
      if (!sitesByDomain[root].includes(host)) sitesByDomain[root].push(host);
    });
    const adUnits = [...(scope?.adUnits || [])]
      .map((v) => String(req.user?.permissions?.allowedAdUnits?.find((x) => String(x).toLowerCase().trim() === v) || v))
      .sort((a, b) => a.localeCompare(b));
    return res.json({
      rows: [],
      domainRoots,
      siteHosts,
      sitesByDomain,
      adUnitsByHost: {},
      adUnits,
      appPackages,
      noDomainsAssigned: domainRoots.length === 0 && siteHosts.length === 0 && appPackages.length === 0 && adUnits.length === 0,
      noInventoryAssigned: false,
      fromAssignment: true,
    });
  }

  if (req.user?.role !== 'admin' && !userHasAssignedInventory(req.user)) {
    return res.json({
      rows: [],
      domainRoots: [],
      siteHosts: [],
      sitesByDomain: {},
      adUnitsByHost: {},
      appPackages: [],
      noDomainsAssigned: true,
      noInventoryAssigned: true,
      fromAssignment: true,
    });
  }

  if (isMockClient()) {
    const { startDate, endDate } = dateRangeYMDInTZ(7);
    const base = mockDetailed({ startDate, endDate });
    const rows = scopeRowsToUser(dedupeCatalogRows(base.rows), req.user);
    const scoped = scopeCatalogOptionsForUser(
      { rows, ...buildCatalogFilterOptions(rows) },
      req.user
    );
    return res.json({ ...scoped, isMock: true });
  }

  // Admin: full network catalog (enriched with InventoryService site map).
  try {
    const token = await getToken();
    const wantsRefresh = req.user?.role === 'admin'
      && ['1', 'true'].includes(String(req.query?.refresh || '').toLowerCase());
    const result = await topUpCatalogFromWarehouse(
      await getFilterCatalog(token, { allowStale: true, forceRefresh: wantsRefresh }),
      token
    );
    const scoped = scopeCatalogOptionsForUser(
      {
        rows: result.rows || [],
        adUnitsByHost: result.adUnitsByHost || {},
        appPackages: result.appPackages || [],
        ...buildCatalogFilterOptions(result.rows || [], result.rawHosts || {}),
      },
      req.user
    );
    res.json({
      ...scoped,
      appPackages: result.appPackages || scoped.appPackages || [],
      startDate: result.startDate,
      endDate: result.endDate,
      clientId: req.client?.id || null,
      networkCode: req.client?.networkCode || null,
    });
  } catch (err) {
    logger.error('Filter catalog error:', err.message);
    res.status(500).json({ error: err.message || 'Failed to load filter options' });
  }
}

// GET|POST /api/reports/detailed — full report with filters (date range, country, domain)
async function handleDetailedReport(req, res) {
  if (!canAccessPage(req.user, 'reporting')) {
    return res.status(403).json({ error: 'You do not have permission to access reporting.' });
  }
  const today = todayInTZ();
  const startDate = req.query.startDate || today;
  const endDate = req.query.endDate || today;
  const {
    country, domainId, domainName, domain, site,
    reportDimensions, reportMetrics,
    cursor, limit, sortColumn, sortDir,
  } = req.query;
  const filters = applyDateRestrictionToFilters({
    startDate, endDate, country, domainId, domainName, domain, site,
    reportDimensions: splitIdList(reportDimensions), reportMetrics: splitIdList(reportMetrics),
  }, req.user);
  const paginationOpts = parsePaginationQuery({ cursor, limit, sortColumn, sortDir });

  // One structured line per Reporting request: which source answered, how long, what was asked.
  // Used to find the slow dimension/metric combinations and decide which rollups are worth building.
  const reqStartedAt = Date.now();
  res.on('finish', () => {
    try {
      logger.info(
        `[report-timing] page=reporting ms=${Date.now() - reqStartedAt}`
        + ` status=${res.statusCode} source=${res.locals?.reportSource || 'cache-or-other'}`
        + ` rows=${res.locals?.reportRows ?? '-'} prepMs=${res.locals?.reportPrepMs ?? '-'}`
        + ` days=${inclusiveDayCount(filters.startDate, filters.endDate)}`
        + ` scoped=${req.user?.role !== 'admin' && userHasAssignedInventory(req.user) ? 1 : 0}`
        + ` dims=[${asArray(filters.reportDimensions).join(',')}]`
        + ` mets=[${asArray(filters.reportMetrics).join(',')}]`
        + ` filters=[${[
          toFilterArray(filters.domain).length && 'domain',
          toFilterArray(filters.site).length && 'site',
          toFilterArray(filters.domainId).length && 'app',
          toFilterArray(filters.domainName).length && 'adunit',
          toFilterArray(filters.country).length && 'country',
        ].filter(Boolean).join(',')}]`
      );
    } catch (_) { /* logging must never break a response */ }
  });

  // POST JSON sends allRows:true (boolean); GET sends "true" string — accept both.
  // Without this, multi-filter POSTs paginate to 50 rows ordered by date DESC → "today only".
  let wantAllRows = req.query.allRows === true
    || req.query.allRows === 1
    || req.query.allRows === '1'
    || req.query.allRows === 'true'
    || req.body?.allRows === true
    || req.body?.allRows === 1
    || req.body?.allRows === '1'
    || req.body?.allRows === 'true';
  // CSV / Excel "download all": the page asks again with exportAll to get every row (up to
  // REPORTING_EXPORT_MAX_ROWS) instead of the capped table the screen shows. Never cached.
  const truthyFlag = (v) => v === true || v === 1 || v === '1' || v === 'true';
  const wantsExport = truthyFlag(req.query.exportAll) || truthyFlag(req.body?.exportAll);
  if (wantsExport) wantAllRows = true;
  // Country reports must ship the full breakdown (overview = table).
  const MAX_REPORTING_CLIENT_ROWS = wantsExport
    ? require('./reportGrainStore').EXPORT_ROW_LIMIT
    : 50000;

  // Another timezone selected: rebuild the days from the stored hourly data when the report is one it can answer.
  if (await tryTimezoneReporting(req, res, { filters, wantAllRows, paginationOpts, maxRows: MAX_REPORTING_CLIENT_ROWS })) return;

  const buildScopedFromRows = (
    allRows,
    currency,
    isMock,
    reportWarning = null,
    reportWarningSkipped = [],
    reportWarningUsed = [],
    reportWarningUsedIds = [],
    reportWarningUsedMetricIds = [],
    precomputed = null,
    reportWarningSubstitutions = [],
  ) => {
    const isScopedChild = req.user?.role !== 'admin' && userHasAssignedInventory(req.user);
    // Cap before JS scope when rows came from a large dump — prefer SQL-capped bundles.
    const cappedSource = Array.isArray(allRows) && allRows.length > MAX_REPORTING_CLIENT_ROWS
      ? allRows.slice(0, MAX_REPORTING_CLIENT_ROWS)
      : (allRows || []);
    const rows = (isScopedChild && !hasInventoryFilters(filters))
      ? prepareScopedOverviewRows(cappedSource, req.user)
      : prepareScopedReportRows(cappedSource, filters, req.user);
    const trend = precomputed?.trend || trendFromRows(rows);
    const totalRevenue = precomputed?.summary?.totalRevenue != null
      ? precomputed.summary.totalRevenue
      : +rows.reduce((a, r) => {
        const fromMetric = Number(r.metrics?.total_line_item_level_cpm_and_cpc_revenue);
        const rev = Number.isFinite(fromMetric) && fromMetric > 0
          ? fromMetric
          : (Number(r.revenue) || 0);
        return a + rev;
      }, 0).toFixed(2);
    const offeredRecords = precomputed?.summary?.offeredRecords != null
      ? precomputed.summary.offeredRecords
      : rows.length;
    const totalDomains = precomputed?.summary?.totalDomains != null
      ? precomputed.summary.totalDomains
      : (() => {
        const keys = new Set();
        for (const r of rows) {
          const domain = String(r.domainName || r.domain || r.gamDomain || '').trim().toLowerCase();
          const app = String(r.appId || r.appPackage || '').trim().toLowerCase();
          if (domain) keys.add(`web:${domain}`);
          if (app) keys.add(`app:${app}`);
        }
        return keys.size;
      })();
    const summary = { totalRevenue, totalDomains, offeredRecords, currency };
    const warningFields = {
      reportWarning,
      reportWarningSkipped,
      reportWarningUsed,
      reportWarningUsedIds,
      reportWarningUsedMetricIds,
      reportWarningSubstitutions,
    };
    if (wantAllRows) {
      return applyVisibility({
        summary, rows, trend, isMock, ...warningFields,
        pagination: { totalRows: offeredRecords, allRows: true },
      }, req.user);
    }
    const { rows: pageRows, pagination } = paginateRows(rows, {
      ...paginationOpts,
      limit: Math.min(paginationOpts.limit || 50, MAX_REPORTING_CLIENT_ROWS),
    });
    return applyVisibility({
      summary,
      rows: pageRows,
      trend,
      isMock,
      ...warningFields,
      pagination: {
        ...pagination,
        totalRows: offeredRecords,
        truncated: offeredRecords > rows.length || (precomputed?.pagination?.truncated),
      },
    }, req.user);
  };

  if (isMockClient()) {
    logger.info('Mock mode: returning mock detailed report');
    const base = mockDetailed(filters);
    return res.json(buildScopedFromRows(base.rows, base.summary?.currency || 'USD', true));
  }

  const currency = process.env.GAM_CURRENCY || null;
  const dimIds = asArray(filters.reportDimensions);
  const originalMetIds = asArray(filters.reportMetrics);
  // Compose warehouse-safe metrics for grain dims (Country/Site/App × Ad Exchange, etc.)
  // so Reporting does not hang on adhoc GAM for combos lean grain can already answer.
  const warehouseRewrite = rewriteUnsupportedMetricsToWarehouse(dimIds, originalMetIds);
  const metIds = warehouseRewrite.metricIds.length
    ? warehouseRewrite.metricIds
    : originalMetIds;
  filters.reportMetrics = metIds;
  const dimensionApis = dimIds.map(catalogIdToGamEnum).filter(Boolean);
  const metricApis = metIds.map(catalogIdToGamEnum).filter(Boolean);
  const classified = classifyReportingQuery(dimensionApis, metricApis);
  const wantsCustomShape = Boolean(dimIds.length || metIds.length);
  const useGrainSql = !wantsCustomShape || classified.mode === 'grain';
  if (classified.mode === 'adhoc') {
    filters.reportDimensions = dimIds.filter((id) => classified.usedDims.includes(catalogIdToGamEnum(id)));
    filters.reportMetrics = metIds.filter((id) => classified.usedMetrics.includes(catalogIdToGamEnum(id)));
  }


  const warehouseSubChips = (warehouseRewrite.substitutions || []).map(
    (s) => `${s.fromLabel} → ${s.toLabel}`
  );
  const warehouseSkipChips = [
    ...warehouseSubChips,
    ...(warehouseRewrite.skippedUnmapped || []).map((l) => `${l} (not in warehouse)`),
  ];

  // Compact response cache (final JSON) — warm clicks like Dashboard.
  const pageKey = wantAllRows
    ? 'all'
    : `${paginationOpts.cursor || 0}_${paginationOpts.limit || 50}_${paginationOpts.sortColumn || ''}_${paginationOpts.sortDir || ''}`;
  const cacheGen = await currentCacheGen();
  const detailedRespKey = withTenantCacheKey(`report_detailed_resp_v75_g${cacheGen}_${userCacheScope(req.user)}_${filterCacheKey({
    startDate: filters.startDate,
    endDate: filters.endDate,
    country: filters.country,
    domain: filters.domain,
    site: filters.site,
    domainName: filters.domainName,
    domainId: filters.domainId,
    reportDimensions: filters.reportDimensions,
    reportMetrics: filters.reportMetrics,
    // Include original metrics so Ad Exchange → Total compose gets its own cache entry.
    originalMetrics: originalMetIds,
    allRows: wantAllRows ? '1' : '0',
  })}_${pageKey}`);

  try {
    // An export must not be answered from (or stored in) the capped on-screen response cache.
    const hit = wantsExport ? null : cache.get(detailedRespKey);
    if (hit?.summary && hit?.status !== 'building') {
      logger.info(`Reporting from memory response cache ${filters.startDate}..${filters.endDate}`);
      return res.json(hit);
    }
    const r = wantsExport ? null : getRedis();
    if (r?.redisGet) {
      const rHit = await r.redisGet(detailedRespKey);
      if (rHit?.summary && rHit?.status !== 'building') {
        cache.set(detailedRespKey, rHit, REPORT_CACHE_TTL);
        logger.info(`Reporting from Redis response cache ${filters.startDate}..${filters.endDate}`);
        return res.json(rHit);
      }
    }
  } catch (_) { /* ignore */ }

  const cacheDetailedResponse = async (payload) => {
    if (!payload || payload.status === 'building' || wantsExport) return payload;
    cache.set(detailedRespKey, payload, REPORT_CACHE_TTL);
    try {
      const r = getRedis();
      if (r?.redisSet) await r.redisSet(detailedRespKey, payload, r.TTL?.REPORT || REPORT_CACHE_TTL);
    } catch (_) { /* ignore */ }
    return payload;
  };

  const buildingPayload = (jobId = null) => applyVisibility({
    summary: {
      totalRevenue: 0,
      totalDomains: 0,
      offeredRecords: 0,
      currency: currency || 'USD',
    },
    rows: [],
    trend: [],
    isMock: false,
    status: 'building',
    jobId,
    reportWarning: null,
    reportWarningSkipped: [],
    reportWarningUsed: [],
    reportWarningUsedIds: [],
    reportWarningUsedMetricIds: [],
    pagination: { totalRows: 0, allRows: false },
  }, req.user);

  /** Report finished with nothing to show — terminal, so the UI stops polling. */
  const noDataPayload = (extra = {}) => applyVisibility({
    summary: {
      totalRevenue: 0,
      totalDomains: 0,
      offeredRecords: 0,
      currency: currency || 'USD',
    },
    rows: [],
    trend: [],
    isMock: false,
    status: 'empty',
    noData: true,
    reportWarning: null,
    reportWarningSkipped: [],
    reportWarningUsed: [],
    reportWarningUsedIds: [],
    reportWarningUsedMetricIds: [],
    pagination: { totalRows: 0, allRows: false },
    ...extra,
  }, req.user);

  try {
    const svc = getSyncSvc();
    let domains = toFilterArray(filters.domain);
    let sites = toFilterArray(filters.site);
    let apps = toFilterArray(filters.domainId);
    let adUnitNames = toFilterArray(filters.domainName);
    let webInventoryOr = false;
    let skipAdUnitLike = true;
    let scopeGrantSplit = false;
    const isScopedChild = req.user?.role !== 'admin' && userHasAssignedInventory(req.user);
    if (isScopedChild) {
      const scoped = resolveScopedSqlInventoryOpts(req.user, filters);
      scopeGrantSplit = Boolean(scoped.scopeExpanded);
      domains = scoped.domains;
      sites = scoped.sites;
      apps = scoped.apps;
      // Assigned ad units bound the query (empty request → all assigned units).
      adUnitNames = scoped.adUnitNames || adUnitNames;
      webInventoryOr = !!scoped.webInventoryOr;
      skipAdUnitLike = scoped.skipAdUnitLike !== false;
    }
    const reportDimIds = asArray(filters.reportDimensions).map(String);
    const wantsCountryCol = reportDimIds.some((d) => (
      d === 'country_name' || d === 'country' || d === 'COUNTRY_NAME'
    )) || toFilterArray(filters.country).length > 0;
    if (wantsCountryCol) wantAllRows = true;
    const wantsDeviceCol = reportDimIds.some((d) => (
      d === 'device_category_name'
      || d === 'mobile_device_name'
      || d === 'device'
      || d === 'DEVICE_CATEGORY_NAME'
    ));
    const wantsDomainCol = reportDimIds.some((d) => (
      d === 'domain' || d === 'DOMAIN' || d === 'domain_name'
    ));
    const wantsAppCol = reportDimIds.some((d) => (
      d === 'mobile_app_resolved_id'
      || d === 'mobile_app_name'
      || d === 'MOBILE_APP_RESOLVED_ID'
      || d === 'MOBILE_APP_NAME'
    )) || apps.length > 0;
    // Site column: only when explicitly selected or site filter — not sticky defaults on App-only.
    const wantsSiteCol = reportDimIds.some((d) => (
      d === 'site_name' || d === 'site' || d === 'SITE_NAME' || d === 'url_name'
    )) || sites.length > 0
      || (reportDimIds.length === 0 && !wantsCountryCol && !wantsAppCol);
    let tableLimit = 2000;
    try {
      const { reportingTableLimit } = require('./reportGrainStore');
      tableLimit = reportingTableLimit(filters.startDate, filters.endDate, 2000);
    } catch (_) { /* ignore */ }
    // Country-only (or Country + metrics): DATE×country like pre-AdX GAM dumps.
    const countryOnlyTable = wantsCountryCol && !wantsSiteCol && !wantsDomainCol && !wantsAppCol
      && !domains.length && !sites.length && !apps.length;
    // App×Country (no site/domain filters): stay on app_id slice — never AND with Site.
    const appCountryTable = wantsAppCol && !wantsSiteCol && !domains.length && !sites.length
      && !(toFilterArray(filters.domainName).length);
    // Country × Site/Domain needs room for full country lists (not top-N sites only).
    const countryTableLimit = wantsCountryCol
      ? Math.max(
        tableLimit,
        inclusiveDayCount(filters.startDate, filters.endDate) * 500,
        10000
      )
      : tableLimit;
    const invOpts = {
      needUnfilled: originalMetIds.some((m) => ['total_fill_rate', TARGETED_METRIC_ID, UNFILLED_METRIC_ID].includes(String(m).toLowerCase())),
      needRequests: originalMetIds.some((m) => ['ad_exchange_match_rate', 'ad_exchange_total_requests'].includes(String(m).toLowerCase())),
      domains,
      sites,
      adUnitNames,
      apps,
      countryNames: resolveCountryNamesForDb(filters.country),
      currency,
      tableLimit: wantsExport ? MAX_REPORTING_CLIENT_ROWS : countryTableLimit,
      exportAll: wantsExport,
      selectedDomains: domains,
      webInventoryOr,
      skipAdUnitLike,
      scopeGrantSplit,
      // Site / Domain column asked for in the report (not just a Site/Domain filter).
      siteDomainColRequested: reportDimIds.some((d) => ['site_name', 'site', 'url_name', 'domain', 'domain_name'].includes(String(d).toLowerCase())),
      // Ad Unit column: ad-unit rows already cover the apps' units, so app rows are not added on top.
      wantsAdUnitCol: reportDimIds.some((d) => String(d).toLowerCase() === 'ad_unit_name'),
      groupByCountry: wantsCountryCol,
      groupByDevice: wantsDeviceCol,
      groupBySite: wantsSiteCol && !appCountryTable,
      groupByApp: wantsAppCol,
      tableGrain: appCountryTable
        ? 'app'
        : (wantsAppCol && !wantsSiteCol
          ? 'app'
          : (wantsSiteCol ? 'site' : (countryOnlyTable ? 'country' : 'domain'))),
      // Reporting: skip dashboard chart scans; use lateral day samples for long ranges.
      reportingFast: true,
      skipCharts: true,
    };


    // ── Reporting fast path (rollup or ID-filtered grain — seconds, not minutes) ─
    if (useGrainSql && typeof svc?.fetchReportingBundleFromDB === 'function') {
      const t0 = Date.now();
      try {
        const bundle = await svc.fetchReportingBundleFromDB(
          filters.startDate,
          filters.endDate,
          invOpts
        );
        // Total fill rate: rows from fast rollup paths carry no unfilled — fill them from the
        // app_id slice (indexed lookups) instead of forcing every report onto raw grain.
        if (invOpts.needRequests && bundle?.rows?.length) {
          await require('./requestRollupStore')
            .enrichRequestMetrics(bundle.rows, filters.startDate, filters.endDate)
            .catch((e) => logger.warn('Reporting request-metric enrich failed:', e.message));
        }
        if (invOpts.needUnfilled && bundle?.rows?.length && svc.enrichUnfilledFromAppSlice) {
          await svc.enrichUnfilledFromAppSlice(bundle.rows, filters.startDate, filters.endDate)
            .catch((e) => logger.warn('Reporting fill-rate enrich failed:', e.message));
        }
        const countryOk = !wantsCountryCol
          || (bundle?.rows || []).some((r) => String(r.country || r.COUNTRY_NAME || '').trim());
        if (bundle && countryOk && (bundle.rows?.length || bundle.grainCount)) {
          const rowFilters = {
            ...filters,
            domain: domains,
            site: sites,
            domainName: toFilterArray(filters.domainName),
            domainId: apps,
          };
          const prepT0 = Date.now();
          let scopedRows = stampWarehouseMetricsOnRows(
            rowsForReportBundle(bundle.rows || [], rowFilters, req.user, { sqlTrusted: true })
          );
          res.locals.reportPrepMs = Date.now() - prepT0;
          res.locals.reportRows = scopedRows.length;
          // Default Domain/Site report must not accept DATE-only / unlabeled totals when
          // the Dashboard lean path can still return inventory breakdown rows.
          const needsDomainSiteLabels = wantsSiteCol || wantsDomainCol;
          const hasDomainSiteLabels = scopedRows.some((r) => (
            String(r.domainName || r.domain || r.gamDomain || '').trim()
            || String(r.siteUrl || r.siteName || r.gamSite || '').trim()
          ));
          if (needsDomainSiteLabels && scopedRows.length && !hasDomainSiteLabels) {
            logger.info(
              `Reporting fast skipped — Domain/Site requested but rows lack labels`
              + ` ${filters.startDate}..${filters.endDate} (falling through to lean)`
            );
          } else {
          scopedRows = applyMetricSubstitutionsToRows(
            scopedRows,
            warehouseRewrite.substitutions
          );
          const scopedChild = isScopedChild;
          const scopedSummary = scopedChild
            ? summaryForScopedRows(scopedRows, currency, bundle.summary || {})
            : null;
          const revenue = scopedChild
            ? Number(scopedSummary.totalRevenue) || 0
            : (Number(bundle.summary?.revenue) || 0);
          const totalDomains = scopedChild
            ? Number(scopedSummary.totalDomains) || 0
            : (bundle.summary?.totalDomains != null
              ? Number(bundle.summary.totalDomains) || 0
              : countAppAndWebsiteDomainsFromRows(scopedRows));
          const offeredRecords = scopedChild
            ? scopedRows.length
            : (bundle.grainCount || scopedRows.length);
          const composedPartial = Boolean(
            warehouseSkipChips.length
            || classified.skippedDims?.length
            || classified.skippedMets?.length
            || bundle.partialSkipped?.length
          );
          const body = applyVisibility({
            summary: {
              ...(scopedSummary || bundle.summary || {}),
              totalRevenue: revenue,
              totalDomains,
              offeredRecords,
              currency: currency || bundle.summary?.currency || 'USD',
            },
            rows: wantAllRows
              ? scopedRows
              : paginateRows(scopedRows, {
                ...paginationOpts,
                limit: Math.min(paginationOpts.limit || 50, MAX_REPORTING_CLIENT_ROWS),
              }).rows,
            trend: bundle.trend || [],
            isMock: false,
            reportWarning: composedPartial ? 'partial' : null,
            reportWarningSkipped: [
              ...warehouseSkipChips,
              ...(bundle.partialSkipped || []),
              ...(classified.skippedDims || []),
              ...(classified.skippedMets || []),
            ],
            reportWarningUsed: classified.usedDims || [],
            reportWarningUsedIds: dimIds.filter((id) => {
              const api = catalogIdToGamEnum(id);
              return !api || classified.usedDims.includes(api) || api === 'DATE';
            }),
            reportWarningUsedMetricIds: metricIdsForPage(metIds.filter((id) => {
              const api = catalogIdToGamEnum(id);
              return !api || classified.usedMetrics.includes(api) || isGrainMetric(api);
            }), originalMetIds),
            reportWarningSubstitutions: warehouseRewrite.substitutions || [],
            pagination: wantAllRows
              ? {
                totalRows: scopedRows.length,
                returnedRows: scopedRows.length,
                truncated: Boolean(bundle.pagination?.truncated),
                allRows: true,
                offeredRecords,
              }
              : {
                ...(paginateRows(scopedRows, {
                  ...paginationOpts,
                  limit: Math.min(paginationOpts.limit || 50, MAX_REPORTING_CLIENT_ROWS),
                }).pagination),
                totalRows: scopedRows.length,
                truncated: Boolean(bundle.pagination?.truncated),
                offeredRecords,
              },
          }, req.user);
          if (!wantAllRows && scopedRows.length) {
            const paged = paginateRows(scopedRows, {
              ...paginationOpts,
              limit: Math.min(paginationOpts.limit || 50, MAX_REPORTING_CLIENT_ROWS),
            });
            body.rows = paged.rows;
            body.pagination = {
              ...paged.pagination,
              totalRows: scopedRows.length,
              truncated: Boolean(bundle.pagination?.truncated),
              offeredRecords: bundle.grainCount || scopedRows.length,
            };
          }
          res.locals.reportSource = bundle.source || 'bundle';
          logger.info(
            `Reporting fast ${bundle.source || 'bundle'} ${filters.startDate}..${filters.endDate}`
            + ` grain≈${bundle.grainCount || 0}`
            + `${warehouseRewrite.composed ? ' composed=1' : ''} in ${Date.now() - t0}ms`
          );
          return res.json(await cacheDetailedResponse(body));
          }
        }
      } catch (fastErr) {
        logger.warn('Reporting fast path failed, falling back:', fastErr.message);
      }
    }

    // ── Grain SQL: Dashboard lean/rollup path (including select-all / grain subset) ─
    if (useGrainSql && typeof svc?.fetchLeanDashboardBundleFromDB === 'function') {
      const t0 = Date.now();
      const compat = await fetchLeanDashboardBundleCompatible(
        svc,
        filters.startDate,
        filters.endDate,
        invOpts
      );
      if (compat?.bundle) {
        let bundle = compat.bundle;
        // Lean/rollup rows carry no unfilled: add fill rate / targeted impressions from the stored fill data.
        // Copies: the bundle can be a shared cached object that must not carry one report's fill values.
        if (invOpts.needUnfilled && bundle.rows?.length && svc.enrichUnfilledFromAppSlice) {
          bundle = { ...bundle, rows: bundle.rows.map((r) => ({ ...r })) };
          await svc.enrichUnfilledFromAppSlice(bundle.rows, filters.startDate, filters.endDate)
            .catch((e) => logger.warn('Reporting lean fill enrich failed:', e.message));
        }
        const countryOk = !wantsCountryCol
          || (bundle?.rows || []).some((r) => String(r.country || r.COUNTRY_NAME || '').trim());
        if (!countryOk) {
          logger.info(
            `Reporting lean skipped — country dim requested but rows lack country labels`
            + ` ${filters.startDate}..${filters.endDate} (falling through to GAM/adhoc)`
          );
        } else {
        const rowFilters = bundle.source === 'compat-union'
          ? { ...filters, domain: [], site: [], domainName: [], domainId: [] }
          : {
            ...filters,
            domain: compat.usedOpts?.domains ?? filters.domain,
            site: compat.usedOpts?.sites ?? filters.site,
            domainName: compat.usedOpts?.adUnitNames ?? filters.domainName,
            domainId: compat.usedOpts?.apps ?? filters.domainId,
          };
        const sqlApplied = new Set([
          'rollup',
          'rollup+inventory-core-table',
          'inventory-rollup',
          'reporting-rollup',
          'reporting-rollup+inventory-core',
          'compat-union',
          'lean',
          'grain-app',
          'grain-site',
          'grain-inventory-core',
          'reporting-inventory-core',
          'grain',
          'site-merge',
        ]);
        const prepT0 = Date.now();
        let scopedRows = rowsForReportBundle(bundle.rows || [], rowFilters, req.user, {
          sqlTrusted: sqlApplied.has(bundle.source),
        });
        scopedRows = stampWarehouseMetricsOnRows(scopedRows);
        res.locals.reportPrepMs = Date.now() - prepT0;
        res.locals.reportRows = scopedRows.length;
        scopedRows = applyMetricSubstitutionsToRows(
          scopedRows,
          warehouseRewrite.substitutions
        );
        // Reject app-only / unlabeled totals when Domain or Site columns were requested.
        const needsDomainSiteLabels = wantsSiteCol || wantsDomainCol;
        const hasDomainSiteLabels = scopedRows.some((r) => (
          String(r.domainName || r.domain || r.gamDomain || '').trim()
          || String(r.siteUrl || r.siteName || r.gamSite || '').trim()
        ));
        if (needsDomainSiteLabels && scopedRows.length && !hasDomainSiteLabels) {
          logger.info(
            `Reporting lean skipped — Domain/Site requested but rows lack labels`
            + ` ${filters.startDate}..${filters.endDate} (falling through)`
          );
        } else {
        const scopedChild = isScopedChild;
        const scopedSummary = scopedChild
          ? summaryForScopedRows(scopedRows, currency, bundle.summary || {})
          : null;
        const revenue = scopedChild
          ? Number(scopedSummary.totalRevenue) || 0
          : (Number(bundle.summary?.revenue) || 0);
        const truncated = Boolean(bundle.pagination?.truncated)
          || (Number(bundle.grainCount) || 0) > scopedRows.length;
        const totalDomains = scopedChild
          ? Number(scopedSummary.totalDomains) || 0
          : (bundle.summary?.totalDomains != null
            ? Number(bundle.summary.totalDomains) || 0
            : countAppAndWebsiteDomainsFromRows(scopedRows));
        const offeredRecords = scopedChild
          ? scopedRows.length
          : (bundle.grainCount || scopedRows.length);
        const composedPartial = Boolean(
          warehouseSkipChips.length
          || compat.skipped?.length
          || classified.skippedDims?.length
          || classified.skippedMets?.length
        );
        const body = applyVisibility({
          summary: {
            ...(scopedSummary || bundle.summary || {}),
            totalRevenue: revenue,
            totalDomains,
            offeredRecords,
            currency: currency || bundle.summary?.currency || 'USD',
          },
          rows: wantAllRows
            ? scopedRows
            : paginateRows(scopedRows, {
              ...paginationOpts,
              limit: Math.min(paginationOpts.limit || 50, MAX_REPORTING_CLIENT_ROWS),
            }).rows,
          trend: bundle.trend || [],
          isMock: false,
          reportWarning: composedPartial ? 'partial' : null,
          reportWarningSkipped: [
            ...warehouseSkipChips,
            ...(compat.skipped || []),
            ...(classified.skippedDims || []),
            ...(classified.skippedMets || []),
          ],
          reportWarningUsed: classified.usedDims || [],
          reportWarningUsedIds: dimIds.filter((id) => {
            const api = catalogIdToGamEnum(id);
            return !api || classified.usedDims.includes(api) || api === 'DATE';
          }),
          reportWarningUsedMetricIds: metricIdsForPage(metIds.filter((id) => {
            const api = catalogIdToGamEnum(id);
            return !api || classified.usedMetrics.includes(api) || isGrainMetric(api);
          }), originalMetIds),
          reportWarningSubstitutions: warehouseRewrite.substitutions || [],
          pagination: wantAllRows
            ? {
              totalRows: scopedRows.length,
              returnedRows: scopedRows.length,
              truncated,
              allRows: true,
            }
            : (bundle.pagination || {
              totalRows: bundle.grainCount || scopedRows.length,
              truncated,
            }),
        }, req.user);
        if (!wantAllRows && scopedRows.length) {
          const paged = paginateRows(scopedRows, {
            ...paginationOpts,
            limit: Math.min(paginationOpts.limit || 50, MAX_REPORTING_CLIENT_ROWS),
          });
          body.rows = paged.rows;
          body.pagination = {
            ...paged.pagination,
            totalRows: scopedRows.length,
            truncated: truncated || scopedRows.length > paged.rows.length,
            offeredRecords,
          };
        }
        res.locals.reportSource = `lean:${bundle.source || 'bundle'}`;
        logger.info(
          `Reporting lean/rollup bundle ${filters.startDate}..${filters.endDate}`
          + ` grain≈${bundle.grainCount || 0}`
          + `${warehouseRewrite.composed ? ' composed=1' : ''}`
          + (scopedChild ? ` scoped user=${req.user.username} apps=${scopedRows.length}` : '')
          + ` in ${Date.now() - t0}ms`
        );
        return res.json(await cacheDetailedResponse(body));
        } // hasDomainSiteLabels
        } // countryOk
      }
    }

    // ── Confirmed empty: every fast path answered with nothing AND the rollups hold every day of the range.
    // The raw-row load below would find nothing either (it took 6-8 s, then a live Ad Manager attempt), so say so now.
    // Only for the plain site/domain/app/ad-unit tables the rollups answer (no country/device/fill-rate metrics/export).
    if (
      useGrainSql
      && isScopedChild
      && !wantsCountryCol && !wantsDeviceCol && !wantsExport
      && !invOpts.needUnfilled && !invOpts.needRequests
      && typeof svc?.rollupMissingDays === 'function'
      && (domains.length || sites.length || apps.length || adUnitNames.length)
    ) {
      try {
        const tables = [];
        if (domains.length || sites.length) tables.push('rollup_inventory_kpi_daily');
        if (apps.length || adUnitNames.length) tables.push('rollup_kpi_daily');
        const missing = await Promise.all(tables.map((t) => svc.rollupMissingDays(t, filters.startDate, filters.endDate)));
        if (missing.every((m) => Array.isArray(m) && m.length === 0)) {
          logger.info(
            `Reporting no data ${filters.startDate}..${filters.endDate} (rollups cover the range, nothing matches)`
            + ` user=${req.user?.username}`
          );
          const payload = noDataPayload({});
          cache.set(detailedRespKey, payload, NO_DATA_RESPONSE_TTL);
          return res.json(payload);
        }
      } catch (emptyErr) {
        logger.warn('Reporting empty-check failed, continuing:', emptyErr.message);
      }
    }

    // ── Domain users see STORED data only ───────────────────────────────────────────────────────────────────
    // Every stored path above (rollups, ID-filtered grain, lean) found nothing for this user's assignment. The live
    // Ad Manager ladder below submits one report job after another (~5 s each, minutes in total) and, for a user who
    // only sees a few apps/sites, nearly always ends in "no data" anyway. Answer now; the hourly / daily syncs fill
    // anything that is genuinely missing. Admins keep the live fallback. Set SCOPED_STORED_ONLY=false to restore it.
    if (
      isScopedChild
      && !wantsExport
      && process.env.SCOPED_STORED_ONLY !== 'false'
      && (domains.length || sites.length || apps.length || adUnitNames.length)
    ) {
      logger.info(
        `Reporting no stored data ${filters.startDate}..${filters.endDate}`
        + ` user=${req.user?.username} — returning empty without live GAM`
      );
      const payload = noDataPayload({});
      cache.set(detailedRespKey, payload, NO_DATA_RESPONSE_TTL);
      return res.json(payload);
    }

    // ── Miss: sync grain + for Country use live GAM with country-safe dim sets ─
    // (never Site-only fallback that drops Country from the report).
    const token = await getToken().catch(() => null);
    // Fill rate / targeted impressions are derived from the stored site fill data (enrichUnfilledFromAppSlice), and
    // GAM rejects those columns next to Site/Country: the live fallback asks GAM only for what it can return.
    const derivedFillIds = new Set(['total_fill_rate', TARGETED_METRIC_ID]);
    const liveFilters = invOpts.needUnfilled
      ? {
        ...filters,
        reportMetrics: asArray(filters.reportMetrics).filter((m) => !derivedFillIds.has(String(m).toLowerCase())),
      }
      : filters;
    const loaded = await loadReportRowsCacheAside(liveFilters, token, {
      cachePrefix: (classified.mode === 'adhoc' || wantsCountryCol)
        ? 'report_detailed_custom_v2'
        : 'report_detailed_raw_v3',
      // Country needs the full dim ladder (Site×Country, Country-only, …).
      fastMode: !wantsCountryCol,
      useAdhocStore: classified.mode === 'adhoc' || wantsCountryCol,
      skipDb: false,
      persistOnGam: true,
      enqueueSyncOnMiss: true,
      asyncOnMiss: true,
      logLabel: (classified.mode === 'adhoc' || wantsCountryCol) ? 'Reporting country/adhoc' : 'Reporting',
    });

    if (loaded.status === 'building' || loaded.source === 'building') {
      logger.info(
        `Reporting building ${filters.startDate}..${filters.endDate}`
        + (loaded.jobId ? ` job=${loaded.jobId}` : '')
        + (loaded.coverage ? ` covered=${loaded.coverage.coveredDays}/${loaded.coverage.totalDays}` : '')
      );
      if (loaded.rows?.length) {
        const body = buildScopedFromRows(
          loaded.rows,
          currency,
          false,
          loaded.reportWarning || (classified.skippedDims?.length ? 'partial' : null),
          loaded.reportWarningSkipped?.length
            ? loaded.reportWarningSkipped
            : [...(classified.skippedDims || []), ...(classified.skippedMets || [])],
          loaded.reportWarningUsed,
          loaded.reportWarningUsedIds,
          loaded.reportWarningUsedMetricIds,
          null,
          loaded.reportWarningSubstitutions || [],
        );
        body.status = 'building';
        body.coverage = loaded.coverage || null;
        body.jobId = loaded.jobId || null;
        return res.json(body);
      }
      const payload = buildingPayload(loaded.jobId || null);
      payload.coverage = loaded.coverage || null;
      return res.json(payload);
    }

    // Background job already ran and found nothing for this filter combination.
    if (loaded.status === 'empty' && !loaded.rows?.length) {
      logger.info(
        `Reporting no data ${filters.startDate}..${filters.endDate}`
        + (loaded.jobFailed ? ' (background job failed)' : '')
      );
      const payload = noDataPayload({ coverage: loaded.coverage || null });
      // Short TTL only — new GAM data for the same query may land minutes later.
      // A failed job is never cached so "Run again" retries immediately.
      if (!loaded.jobFailed) cache.set(detailedRespKey, payload, NO_DATA_RESPONSE_TTL);
      return res.json(payload);
    }

    if (loaded.rows?.length && invOpts.needUnfilled && svc.enrichUnfilledFromAppSlice) {
      // Copies: loaded rows can be the shared per-range cache, which must not carry one report's fill values.
      loaded.rows = loaded.rows.map((r) => ({ ...r }));
      await svc.enrichUnfilledFromAppSlice(loaded.rows, filters.startDate, filters.endDate)
        .catch((e) => logger.warn('Reporting live-fallback fill enrich failed:', e.message));
      loaded.rows = stampWarehouseMetricsOnRows(loaded.rows);
    }

    if (loaded.rows?.length) {
      // Cached / warehouse rows arrive without the original GAM warning, so re-derive
      // which requested metrics are simply not in the data. For App ID + Total ad
      // requests, also re-apply the Programmatic eligible substitution so the column
      // still appears under the honest label.
      const {
        metricIds: rewrittenMets,
        substitutions: appSubs,
      } = rewriteMetricsForAppDimensions(dimIds, metIds);
      let warn = loaded.reportWarning || null;
      let skipped = loaded.reportWarningSkipped || [];
      let usedMetIds = loaded.reportWarningUsedMetricIds || [];
      let subs = loaded.reportWarningSubstitutions || [];

      if (appSubs.length) {
        const presentSubs = appSubs.filter(
          (s) => !deriveMissingMetricIds(loaded.rows, [s.to]).length
        );
        if (presentSubs.length) {
          subs = presentSubs;
          for (const s of presentSubs) {
            const explain = `${s.fromLabel} → ${s.toLabel}`;
            if (!skipped.includes(explain)) {
              skipped = skipped.filter((l) => l !== s.fromLabel).concat(explain);
            }
            if (!usedMetIds.includes(s.to)) usedMetIds.push(s.to);
          }
          for (const id of rewrittenMets) {
            if (!usedMetIds.includes(id) && !deriveMissingMetricIds(loaded.rows, [id]).length) {
              usedMetIds.push(id);
            }
          }
          warn = warn || 'partial';
        }
      }

      const missingMetricIds = skipped.length
        ? []
        : deriveMissingMetricIds(loaded.rows, metIds);
      if (!skipped.length && missingMetricIds.length) {
        skipped = missingMetricIds.map(metricLabelForId);
        usedMetIds = metIds.filter((id) => !missingMetricIds.includes(id));
        warn = warn || 'partial';
      }

      const body = buildScopedFromRows(
        loaded.rows,
        currency,
        false,
        warn,
        skipped,
        loaded.reportWarningUsed,
        loaded.reportWarningUsedIds?.length ? loaded.reportWarningUsedIds : dimIds,
        metricIdsForPage(usedMetIds, originalMetIds),
        null,
        subs,
      );
      if (loaded.coverage) body.coverage = loaded.coverage;
      return res.json(await cacheDetailedResponse(body));
    }

    // Every source answered and none had rows — a genuine empty result. Keep the
    // backfill going, but never leave the UI on an endless "building" poll.
    await enqueueRangeSync(filters.startDate, filters.endDate);
    const emptyBody = noDataPayload();
    cache.set(detailedRespKey, emptyBody, NO_DATA_RESPONSE_TTL);
    return res.json(emptyBody);
  } catch (err) {
    logger.error('Detailed report error:', err.message);
    const empty = buildScopedFromRows([], currency, false);
    return res.json(empty);
  }
}


// GET|POST /api/reports/programmatic — programmatic channel totals (GAM report builder)
async function handleProgrammaticReport(req, res) {
  if (!canAccessPage(req.user, 'reporting')) {
    return res.status(403).json({ error: 'You do not have permission to access reporting.' });
  }
  const today = todayInTZ();
  const startDate = req.query.startDate || today;
  const endDate = req.query.endDate || today;
  const { country } = req.query;
  const filters = { startDate, endDate, country };

  if (isMockClient()) {
    const base = mockProgrammatic(filters);
    return res.json(applyProgrammaticVisibility({ ...base, currency: 'USD' }, req.user));
  }

  const cacheKey = withTenantCacheKey(
    `report_programmatic_resp_v1_${startDate}_${endDate}_${asArray(country).slice().sort().join('|') || 'all'}`
  );
  const currency = process.env.GAM_CURRENCY || null;
  const cached = cache.get(cacheKey);
  if (cached?.rows?.length || cached?.status === 'building' || cached?.empty) {
    return res.json(applyProgrammaticVisibility({ ...cached, currency }, req.user));
  }

  const r = getRedis();
  if (r?.redisGet) {
    const rData = await r.redisGet(cacheKey);
    // `empty` means the background job finished with no rows — serve that as a
    // final answer instead of enqueuing again and replying "building" forever.
    if (rData?.rows?.length || rData?.status === 'building' || rData?.empty) {
      cache.set(
        cacheKey,
        rData,
        rData.empty ? NO_DATA_RESPONSE_TTL : REPORT_CACHE_TTL
      );
      return res.json(applyProgrammaticVisibility({ ...rData, currency }, req.user));
    }
  }

  // Miss → enqueue grain months + programmatic job; never block on GAM.
  const jobId = await enqueueFullReportSync(startDate, endDate);
  let jobFinished = false;
  try {
    const { gamReportQueue } = require('../queues/gamSync');
    if (gamReportQueue) {
      const progJobId = `prog-${String(getClientId() || '').slice(0, 8)}-${startDate}-${endDate}`.slice(0, 120);
      const existing = await gamReportQueue.getJob(progJobId);
      const state = existing && typeof existing.getState === 'function'
        ? await existing.getState().catch(() => null)
        : null;
      // Already ran with no cached rows → no data. Drop it so a later request retries.
      if (state === 'completed' || state === 'failed') {
        jobFinished = true;
        try { await existing.remove(); } catch (_) { /* ignore */ }
      } else if (!existing) {
        await gamReportQueue.add('programmatic-report', {
          startDate,
          endDate,
          country,
          cacheKey,
          clientId: getClientId(),
        }, {
          jobId: progJobId,
          attempts: 2,
          backoff: { type: 'fixed', delay: 15000 },
        });
      }
    }
  } catch (e) {
    logger.warn('Programmatic enqueue failed:', e.message);
  }

  if (jobFinished) {
    const noData = {
      rows: [],
      startDate,
      endDate,
      isMock: false,
      status: 'empty',
      empty: true,
      noData: true,
      summary: { totalRevenue: 0, totalDomains: 0, offeredRecords: 0 },
    };
    cache.set(cacheKey, noData, NO_DATA_RESPONSE_TTL);
    return res.json(applyProgrammaticVisibility({ ...noData, currency }, req.user));
  }

  const building = {
    rows: [],
    startDate,
    endDate,
    isMock: false,
    status: 'building',
    jobId: jobId || null,
    summary: { totalRevenue: 0, totalDomains: 0, offeredRecords: 0 },
  };
  cache.set(cacheKey, building, 60);
  return res.json(applyProgrammaticVisibility({ ...building, currency }, req.user));
}

/** Country id → name list (GAM criteria ids), cached for a day. Throws when Ad Manager cannot be reached. */
async function loadCountryList() {
  const cacheKey = 'report_countries';
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  {
    const token = await getToken();
    const { startDate, endDate } = getDateRange(30);
    const reportQueryXML = `
      <dimensions>COUNTRY_NAME</dimensions>
      <dimensions>COUNTRY_CRITERIA_ID</dimensions>
      <columns>TOTAL_LINE_ITEM_LEVEL_IMPRESSIONS</columns>
      <startDate><year>${startDate.year}</year><month>${startDate.month}</month><day>${startDate.day}</day></startDate>
      <endDate><year>${endDate.year}</year><month>${endDate.month}</month><day>${endDate.day}</day></endDate>
      <dateRangeType>CUSTOM_DATE</dateRangeType>`;
    const rows = await runReportAndDownload(reportQueryXML, token);
    const seen = new Set();
    const list = [];
    rows.forEach(r => {
      const id = r['Dimension.COUNTRY_CRITERIA_ID'];
      const name = r['Dimension.COUNTRY_NAME'];
      if (id && name && !seen.has(id)) { seen.add(id); list.push({ id, name }); }
    });
    list.sort((a, b) => a.name.localeCompare(b.name));
    cache.set(cacheKey, list, 86400); // country list barely changes — cache 24h
    return list;
  }
}

async function handleCountries(req, res) {
  if (isMockClient()) {
    const list = Array.from(new Set(MOCK_SITES.map(s => s.country))).sort().map(c => ({ id: c, name: c }));
    return res.json(list);
  }
  try {
    res.json(await loadCountryList());
  } catch (err) {
    logger.error('Countries list error:', err.message);
    res.json([]);
  }
}

async function handleSummary(req, res) {
  if (isMockClient()) {
    logger.info('Mock mode: returning mock summary');
    return res.json(mockSummary());
  }

  const days = req.query.days || 30;
  const cacheKey = withTenantCacheKey(`report_summary_${days}d`);
  const cached = cache.get(cacheKey);
  if (cached) return res.json(cached);

  try {
    const token = await getToken();
    const { startDate, endDate } = getDateRange(days);
    const reportQueryXML = `
      <dimensions>DATE</dimensions>
      <columns>TOTAL_LINE_ITEM_LEVEL_IMPRESSIONS</columns>
      <columns>TOTAL_LINE_ITEM_LEVEL_CLICKS</columns>
      <columns>TOTAL_LINE_ITEM_LEVEL_CTR</columns>
      <columns>TOTAL_LINE_ITEM_LEVEL_CPM_AND_CPC_REVENUE</columns>
      <columns>TOTAL_INVENTORY_LEVEL_UNFILLED_IMPRESSIONS</columns>
      <startDate><year>${startDate.year}</year><month>${startDate.month}</month><day>${startDate.day}</day></startDate>
      <endDate><year>${endDate.year}</year><month>${endDate.month}</month><day>${endDate.day}</day></endDate>
      <dateRangeType>CUSTOM_DATE</dateRangeType>`;

    const rows = await runReportAndDownload(reportQueryXML, token);
    let totalRevMicros = 0, totalImps = 0, totalClicks = 0, totalUnfilled = 0;
    rows.forEach(r => {
      totalRevMicros += parseFloat(r['Column.TOTAL_LINE_ITEM_LEVEL_CPM_AND_CPC_REVENUE'] || 0);
      totalImps += parseInt(r['Column.TOTAL_LINE_ITEM_LEVEL_IMPRESSIONS'] || 0);
      totalClicks += parseInt(r['Column.TOTAL_LINE_ITEM_LEVEL_CLICKS'] || 0);
      totalUnfilled += parseInt(r['Column.TOTAL_INVENTORY_LEVEL_UNFILLED_IMPRESSIONS'] || 0);
    });
    // GAM reports monetary columns in micros (1,000,000 micros = 1 currency unit)
    const totalRev = totalRevMicros / 1e6;
    const fillRate = totalImps > 0 ? ((totalImps / (totalImps + totalUnfilled)) * 100).toFixed(1) : 0;
    const ctr = totalImps > 0 ? ((totalClicks / totalImps) * 100).toFixed(4) : 0;
    const ecpm = totalImps > 0 ? ((totalRev / totalImps) * 1000).toFixed(2) : 0;

    const summary = {
      revenue: totalRev.toFixed(2), impressions: totalImps, clicks: totalClicks,
      ctr: parseFloat(ctr), fillRate: parseFloat(fillRate), ecpm: parseFloat(ecpm)
    };
    cache.set(cacheKey, summary, REPORT_CACHE_TTL);
    res.json(summary);
  } catch (err) {
    logger.error('Summary error:', err.message);
    res.status(500).json({ error: err.message });
  }
}

async function handleTrend(req, res) {
  const days = parseInt(req.query.days) || 30;
  const metric = req.query.metric || 'revenue';

  if (isMockClient()) return res.json(mockTrend(days, metric));

  const cacheKey = withTenantCacheKey(`trend_${days}_${metric}`);
  const cached = cache.get(cacheKey);
  if (cached) return res.json(cached);

  try {
    const token = await getToken();
    const { startDate, endDate } = getDateRange(days);
    const colMap = {
      revenue: 'TOTAL_LINE_ITEM_LEVEL_CPM_AND_CPC_REVENUE',
      impressions: 'TOTAL_LINE_ITEM_LEVEL_IMPRESSIONS',
      ctr: 'TOTAL_LINE_ITEM_LEVEL_CTR'
    };
    const col = colMap[metric] || colMap.revenue;
    const reportQueryXML = `
      <dimensions>DATE</dimensions>
      <columns>${col}</columns>
      <startDate><year>${startDate.year}</year><month>${startDate.month}</month><day>${startDate.day}</day></startDate>
      <endDate><year>${endDate.year}</year><month>${endDate.month}</month><day>${endDate.day}</day></endDate>
      <dateRangeType>CUSTOM_DATE</dateRangeType>`;

    const rows = await runReportAndDownload(reportQueryXML, token);
    const divisor = metric === 'revenue' ? 1e6 : 1;
    const trend = rows.map(r => ({
      date: r['Dimension.DATE'],
      value: parseFloat(r[Object.keys(r).find(k => k !== 'Dimension.DATE')] || 0) / divisor
    }));
    cache.set(cacheKey, trend, REPORT_CACHE_TTL);
    res.json(trend);
  } catch (err) {
    logger.error('Trend error:', err.message);
    res.status(500).json({ error: err.message });
  }
}

async function handleByAdType(req, res) {
  if (isMockClient()) return res.json(mockAdTypes());

  const cacheKey = 'report_by_adtype';
  const cached = cache.get(cacheKey);
  if (cached) return res.json(cached);

  try {
    const token = await getToken();
    const { startDate, endDate } = getDateRange(30);
    const reportQueryXML = `
      <dimensions>AD_UNIT_NAME</dimensions>
      <adUnitView>FLAT</adUnitView>
      <columns>TOTAL_LINE_ITEM_LEVEL_CPM_AND_CPC_REVENUE</columns>
      <columns>TOTAL_LINE_ITEM_LEVEL_IMPRESSIONS</columns>
      <startDate><year>${startDate.year}</year><month>${startDate.month}</month><day>${startDate.day}</day></startDate>
      <endDate><year>${endDate.year}</year><month>${endDate.month}</month><day>${endDate.day}</day></endDate>
      <dateRangeType>CUSTOM_DATE</dateRangeType>`;

    const rows = await runReportAndDownload(reportQueryXML, token);
    const data = rows.map(r => ({
      name: r['Dimension.AD_UNIT_NAME'],
      revenue: parseFloat(r['Column.TOTAL_LINE_ITEM_LEVEL_CPM_AND_CPC_REVENUE'] || 0) / 1e6,
      impressions: parseInt(r['Column.TOTAL_LINE_ITEM_LEVEL_IMPRESSIONS'] || 0)
    })).sort((a, b) => b.revenue - a.revenue);
    cache.set(cacheKey, data, REPORT_CACHE_TTL);
    res.json(data);
  } catch (err) {
    logger.error('By ad type error:', err.message);
    res.status(500).json({ error: err.message });
  }
}

async function handleTopAdvertisers(req, res) {
  if (isMockClient()) return res.json(mockAdvertisers());

  const cacheKey = 'top_advertisers';
  const cached = cache.get(cacheKey);
  if (cached) return res.json(cached);

  try {
    const token = await getToken();
    const { startDate, endDate } = getDateRange(30);
    const reportQueryXML = `
      <dimensions>ADVERTISER_NAME</dimensions>
      <columns>TOTAL_LINE_ITEM_LEVEL_CPM_AND_CPC_REVENUE</columns>
      <columns>TOTAL_LINE_ITEM_LEVEL_IMPRESSIONS</columns>
      <columns>TOTAL_LINE_ITEM_LEVEL_CLICKS</columns>
      <startDate><year>${startDate.year}</year><month>${startDate.month}</month><day>${startDate.day}</day></startDate>
      <endDate><year>${endDate.year}</year><month>${endDate.month}</month><day>${endDate.day}</day></endDate>
      <dateRangeType>CUSTOM_DATE</dateRangeType>`;

    const rows = await runReportAndDownload(reportQueryXML, token);
    const data = rows.map(r => ({
      name: r['Dimension.ADVERTISER_NAME'],
      revenue: parseFloat(r['Column.TOTAL_LINE_ITEM_LEVEL_CPM_AND_CPC_REVENUE'] || 0) / 1e6,
      impressions: parseInt(r['Column.TOTAL_LINE_ITEM_LEVEL_IMPRESSIONS'] || 0),
      clicks: parseInt(r['Column.TOTAL_LINE_ITEM_LEVEL_CLICKS'] || 0)
    })).sort((a, b) => b.revenue - a.revenue).slice(0, 10);
    cache.set(cacheKey, data, REPORT_CACHE_TTL);
    res.json(data);
  } catch (err) {
    logger.error('Top advertisers error:', err.message);
    res.status(500).json({ error: err.message });
  }
}

/** Rebuild + persist the filter catalog for the active client (startup warm-up; non-blocking callers). */
async function warmFilterCatalog() {
  const token = await getToken();
  const fresh = await getFilterCatalog(token, { allowStale: false, forceRefresh: true });
  if (fresh?.rows?.length) cache.set(catalogCacheKey(), fresh, REPORT_CACHE_TTL);
  return fresh;
}

module.exports = {
  warmFilterCatalog,
  runDetailedReport,
  runProgrammaticReport,
  handleRangeReport,
  handleDashboardOverview,
  handleDashboard,
  handleDomainUserReport,
  handleFilterCatalog,
  handleDetailedReport,
  handleProgrammaticReport,
  handleCountries,
  handleSummary,
  handleTrend,
  handleByAdType,
  handleTopAdvertisers,
};
